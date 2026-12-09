import { randomUUID } from "node:crypto";
import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { fabricarComEstudante } from "@/db/com-estudante";
import { listarMeusRetornos, POR_PAGINA } from "@/modules/retornos/meus";
import { urlDoPapel } from "../../../src/db/url";
import {
  type BancoDeExecucao,
  criarBancoPreparado,
  removerBancoDeExecucao,
} from "../../support/banco-local";
import { type CasoDeSessao, criarSessaoDeTeste } from "../../support/sessao-admin-banco";
import { vazou } from "../../support/vazamento-do-texto";

// Plano 06-11 (RET-06; AD6-03; T-06-21): `listarMeusRetornos` sobre `comEstudante` e o banco real (0058 a 0060).
// Isolamento entre Estudantes (inclusive com o filtro do SQL removido: só a RLS), as três situações derivadas, ordem, paginação por
// cursor, forma exata do item (nada do Admin que decidiu) e cursor adulterado recusado sem consulta. Banco descartável SÓ deste
// arquivo; fora do Neon. Texto de teste genérico.

const emNeon = () => inject("alvoBanco") === "neon";
const RETORNO = "privado.retorno";
const DECISAO = "admin.decisao_de_retorno";
const CANARIO = "CANARIO-CURSOR-6b1e";

const CHAVES_DO_ITEM = [
  "alvo",
  "criadoEm",
  "decisao",
  "id",
  "origem",
  "referencia",
  "situacao",
  "texto",
  "tipo",
];

describe.skipIf(emNeon())("listarMeusRetornos contra o banco descartável (0058 a 0060)", () => {
  let banco: BancoDeExecucao | undefined;
  let env: Record<string, string>;
  let dono: pg.Client;
  let app: pg.Client;
  let pool: pg.Pool;
  let porta: ReturnType<typeof fabricarComEstudante>;
  let adminUsuario = "";
  let contagemDePortas = 0;
  const consultas: string[] = [];

  const novoEstudante = async () => {
    const id = randomUUID();
    await dono.query(`insert into auth."user" (id, email, role) values ($1, $2, 'estudante')`, [
      id,
      `m-${id.slice(0, 8)}@exemplo.invalid`,
    ]);
    return id;
  };

  /** Semeia pelo dono do banco (data fixada para a ordem ser exata); `decisao` grava a decisão do Admin de teste. */
  const semear = async (
    estudante: string,
    opcoes: {
      texto?: string;
      criadoEm?: string;
      decisao?: "acatado" | "recusado";
      motivoDaDecisao?: string;
      referencia?: string | null;
    } = {},
  ) => {
    const r = await dono.query<{ id: string }>(
      `insert into ${RETORNO} (estudante_id, tipo, alvo, texto, referencia, criado_em)
       values ($1, 'ajuste', 'site', $2, $3, coalesce($4::timestamptz, now()))
       returning id`,
      [
        estudante,
        opcoes.texto ?? `Texto de teste ${randomUUID()}`,
        opcoes.referencia ?? null,
        opcoes.criadoEm ?? null,
      ],
    );
    const id = (r.rows[0] as { id: string }).id;
    if (opcoes.decisao) {
      await dono.query(
        `insert into ${DECISAO} (retorno_id, decisao, motivo, por) values ($1, $2, $3, $4)`,
        [id, opcoes.decisao, opcoes.motivoDaDecisao ?? "Motivo do Admin de teste.", adminUsuario],
      );
    }
    return id;
  };

  const listar = (estudante: string, cursor?: string | null) =>
    listarMeusRetornos(estudante, cursor, { porta });

  beforeAll(async () => {
    const preparado = await criarBancoPreparado();
    banco = preparado.banco;
    env = preparado.env;
    dono = new pg.Client({ connectionString: banco.url });
    await dono.connect();
    app = new pg.Client({ connectionString: urlDoPapel("app", { agrupada: false }, env) });
    await app.connect();
    pool = new pg.Pool({ connectionString: urlDoPapel("app", { agrupada: false }, env), max: 4 });
    pool.on("error", () => {});
    porta = fabricarComEstudante(
      () => {
        contagemDePortas += 1;
        return drizzle(pool, { logger: { logQuery: (q) => void consultas.push(q) } });
      },
      async () => undefined,
    );
    const sessao = await criarSessaoDeTeste(dono, "admin-com-segundo-fator" satisfies CasoDeSessao);
    adminUsuario = sessao.usuarioId;
  }, 120_000);

  afterAll(async () => {
    await pool?.end().catch(() => {});
    for (const c of [dono, app]) await c?.end().catch(() => {});
    if (banco) await removerBancoDeExecucao(banco.nome);
  });

  describe("situação derivada e forma do item", () => {
    it("pendente, acatado e recusado, do mais novo ao mais antigo, com motivo e data da decisão", async () => {
      const a = await novoEstudante();
      const acatado = await semear(a, {
        criadoEm: "2026-01-02T10:00:00Z",
        decisao: "acatado",
        motivoDaDecisao: "Ajuste já feito na tela.",
      });
      const recusado = await semear(a, {
        criadoEm: "2026-01-03T10:00:00Z",
        decisao: "recusado",
        motivoDaDecisao: "Fora do escopo do site.",
      });
      const pendente = await semear(a, { criadoEm: "2026-01-04T10:00:00Z" });
      const { retornos } = await listar(a);
      expect(retornos.map((r) => r.id)).toEqual([pendente, recusado, acatado]);
      expect(retornos[0]).toMatchObject({ situacao: "pendente", decisao: null });
      expect(retornos[1]).toMatchObject({
        situacao: "recusado",
        decisao: { decisao: "recusado", motivo: "Fora do escopo do site." },
      });
      expect(retornos[2]).toMatchObject({
        situacao: "acatado",
        decisao: { decisao: "acatado", motivo: "Ajuste já feito na tela." },
      });
      const noBanco = await dono.query<{ iso: string }>(
        `select to_char(decidido_em at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as iso from ${DECISAO} where retorno_id = $1`,
        [acatado],
      );
      expect(retornos[2]?.decisao?.decididoEm).toBeInstanceOf(Date);
      expect(retornos[2]?.decisao?.decididoEm.toISOString()).toBe(noBanco.rows[0]?.iso);
      expect(retornos[2]?.criadoEm.toISOString()).toBe("2026-01-02T10:00:00.000Z");
    });

    it("a decisão feita pela função do Admin (segundo fator) aparece ao dono do Retorno", async () => {
      const a = await novoEstudante();
      const id = await semear(a);
      const sessao = await criarSessaoDeTeste(
        dono,
        "admin-com-segundo-fator" satisfies CasoDeSessao,
      );
      await app.query("begin");
      try {
        await app.query("select admin.decidir_retorno($1, $2, $3, $4)", [
          sessao.sessaoId,
          id,
          "acatado",
          "Motivo de teste genérico.",
        ]);
        await app.query("commit");
      } catch (erro) {
        await app.query("rollback");
        throw erro;
      }
      const { retornos } = await listar(a);
      expect(retornos[0]).toMatchObject({
        id,
        situacao: "acatado",
        decisao: { decisao: "acatado", motivo: "Motivo de teste genérico." },
      });
    });

    it("a forma é EXATAMENTE a prevista e o SQL emitido nunca cita `por` (T-06-21)", async () => {
      const a = await novoEstudante();
      await semear(a, { decisao: "acatado", referencia: "/mapa" });
      await semear(a);
      consultas.length = 0;
      const { retornos } = await listar(a);
      expect(retornos).toHaveLength(2);
      for (const r of retornos) {
        expect(Object.keys(r).sort()).toEqual(CHAVES_DO_ITEM);
        if (r.decisao) {
          expect(Object.keys(r.decisao).sort()).toEqual(["decididoEm", "decisao", "motivo"]);
        }
      }
      const texto = JSON.stringify(retornos);
      expect(texto).not.toContain(adminUsuario);
      expect(texto).not.toMatch(/"(por|estudante_id|estudanteId)"/);
      // controle positivo: a referência atravessou e a consulta foi mesmo capturada
      expect(retornos.find((r) => r.referencia !== null)?.referencia).toBe("/mapa");
      const sqlEmitido = consultas.join("\n");
      expect(sqlEmitido).toContain("privado.retorno");
      expect(sqlEmitido).toContain("admin.decisao_de_retorno");
      expect(sqlEmitido).not.toMatch(/\bpor\b/i);
      expect(sqlEmitido).not.toMatch(/\bd\.\*|\br\.\*|select\s+\*/i);
    });
  });

  describe("isolamento entre Estudantes (T-06-21)", () => {
    it("A não vê Retorno nem decisão de B, e B não vê os de A", async () => {
      const a = await novoEstudante();
      const b = await novoEstudante();
      const deA = await semear(a, { decisao: "recusado", motivoDaDecisao: "Motivo só de A." });
      const deB = await semear(b, { decisao: "acatado", motivoDaDecisao: "Motivo só de B." });
      const listaA = (await listar(a)).retornos;
      const listaB = (await listar(b)).retornos;
      expect(listaA.map((r) => r.id)).toEqual([deA]);
      expect(listaB.map((r) => r.id)).toEqual([deB]);
      expect(JSON.stringify(listaA)).not.toContain("Motivo só de B.");
      expect(JSON.stringify(listaB)).not.toContain("Motivo só de A.");
    });

    it("mutante: sem o filtro de estudante_id no SQL, o contexto de A ainda não lê nada de B (só a RLS isola)", async () => {
      const a = await novoEstudante();
      const b = await novoEstudante();
      await semear(b, { decisao: "acatado" });
      await app.query("begin");
      try {
        await app.query("select set_config('app.estudante_id', $1, true)", [a]);
        const r = await app.query(
          `select r.id from ${RETORNO} r left join ${DECISAO} d on d.retorno_id = r.id`,
        );
        const d = await app.query(`select retorno_id from ${DECISAO}`);
        expect(r.rows).toHaveLength(0);
        expect(d.rows).toHaveLength(0);
      } finally {
        await app.query("rollback");
      }
    });

    it("controle positivo do mutante: o mesmo SQL sem filtro, no contexto de B, lê o dele", async () => {
      const b = await novoEstudante();
      await semear(b, { decisao: "acatado" });
      await app.query("begin");
      try {
        await app.query("select set_config('app.estudante_id', $1, true)", [b]);
        const r = await app.query(
          `select r.id from ${RETORNO} r left join ${DECISAO} d on d.retorno_id = r.id`,
        );
        expect(r.rows).toHaveLength(1);
      } finally {
        await app.query("rollback");
      }
    });

    it("sem contexto de Estudante a leitura devolve zero linhas, mesmo existindo Retornos e decisões", async () => {
      const b = await novoEstudante();
      await semear(b, { decisao: "recusado" });
      await app.query("begin");
      try {
        expect((await app.query(`select id from ${RETORNO}`)).rows).toHaveLength(0);
        expect((await app.query(`select retorno_id from ${DECISAO}`)).rows).toHaveLength(0);
      } finally {
        await app.query("rollback");
      }
    });

    it("Estudante sem Retornos recebe lista vazia e cursor nulo, sem erro", async () => {
      const a = await novoEstudante();
      expect(await listar(a)).toEqual({ retornos: [], proximoCursor: null });
    });

    it("id que não é uuid falha antes de qualquer SQL", async () => {
      const antes = contagemDePortas;
      await expect(listar("nao-e-uuid")).rejects.toThrow();
      expect(contagemDePortas).toBe(antes);
    });
  });

  describe("ordem e paginação (20 mais 1)", () => {
    it("do mais novo para o mais antigo; 20 por página; última com cursor nulo; sem repetir nem pular", async () => {
      const a = await novoEstudante();
      const ids: string[] = [];
      // O limite de pendentes (5) vale no banco: decide-se tudo menos os 3 últimos.
      for (let i = 0; i < 45; i++) {
        const dia = String(1 + Math.floor(i / 24)).padStart(2, "0");
        const hora = String(i % 24).padStart(2, "0");
        ids.push(
          await semear(a, {
            criadoEm: `2026-02-${dia}T${hora}:00:00Z`,
            decisao: i < 42 ? "recusado" : undefined,
          }),
        );
      }
      const p1 = await listar(a);
      expect(p1.retornos).toHaveLength(POR_PAGINA);
      expect(p1.proximoCursor).not.toBeNull();
      const p2 = await listar(a, p1.proximoCursor);
      expect(p2.retornos).toHaveLength(POR_PAGINA);
      const p3 = await listar(a, p2.proximoCursor);
      expect(p3.retornos).toHaveLength(5);
      expect(p3.proximoCursor).toBeNull();
      const todos = [...p1.retornos, ...p2.retornos, ...p3.retornos].map((r) => r.id);
      expect(todos).toEqual([...ids].reverse());
      expect(new Set(todos).size).toBe(45);
    });

    it("mesma data: o desempate é por id, sem repetir nem pular entre páginas", async () => {
      const a = await novoEstudante();
      const ids: string[] = [];
      for (let i = 0; i < 21; i++) {
        ids.push(
          await semear(a, {
            criadoEm: "2026-03-01T12:00:00Z",
            decisao: i < 16 ? "recusado" : undefined,
          }),
        );
      }
      const p1 = await listar(a);
      const p2 = await listar(a, p1.proximoCursor);
      const todos = [...p1.retornos, ...p2.retornos].map((r) => r.id);
      expect(todos).toHaveLength(21);
      expect(new Set(todos)).toEqual(new Set(ids));
      expect(todos).toEqual([...todos].sort().reverse());
      expect(p2.proximoCursor).toBeNull();
    });

    it("o cursor de A usado por B não vaza nada de A", async () => {
      const a = await novoEstudante();
      const b = await novoEstudante();
      for (let i = 0; i < 21; i++) {
        await semear(a, {
          criadoEm: `2026-04-01T${String(i).padStart(2, "0")}:00:00Z`,
          decisao: i < 16 ? "recusado" : undefined,
        });
      }
      const p1 = await listar(a);
      expect(p1.proximoCursor).not.toBeNull();
      const deB = await semear(b, { criadoEm: "2025-01-01T00:00:00Z" });
      const r = await listar(b, p1.proximoCursor);
      expect(r.retornos.map((x) => x.id)).toEqual([deB]);
    });

    it("ida e volta: o cursor que a página 1 emite (29/02 e microssegundos) é aceito na página 2", async () => {
      const a = await novoEstudante();
      const ids: string[] = [];
      for (let i = 0; i < 21; i++) {
        ids.push(
          await semear(a, {
            criadoEm: `2028-02-29T12:00:00.${String(100000 + i * 7919).padStart(6, "0")}Z`,
            decisao: i < 16 ? "recusado" : undefined,
          }),
        );
      }
      const p1 = await listar(a);
      const p2 = await listar(a, p1.proximoCursor);
      expect([...p1.retornos, ...p2.retornos].map((r) => r.id)).toEqual([...ids].reverse());
      expect(p2.proximoCursor).toBeNull();
    });
  });

  describe("cursor adulterado é recusado sem consulta", () => {
    const base64url = (s: string) => Buffer.from(s, "utf8").toString("base64url");
    const ok = () => base64url(`2026-02-01 10:00:00+00|${randomUUID()}`);
    const casos: Array<[string, string]> = [
      ["texto qualquer", `${CANARIO}-nada-a-ver`],
      ["base64url de texto sem barra", base64url("sem-barra")],
      ["data inválida", base64url(`ontem-de-manha|${randomUUID()}`)],
      ["mês 13", base64url(`2026-13-01 10:00:00+00|${randomUUID()}`)],
      ["uuid inválido", base64url("2026-02-01 10:00:00+00|nao-e-um-uuid")],
      ["dia 31 em fevereiro", base64url(`2026-02-31 10:00:00+00|${randomUUID()}`)],
      ["29/02 em ano não bissexto", base64url(`2027-02-29 10:00:00+00|${randomUUID()}`)],
      ["hora 24", base64url(`2026-02-01 24:00:00+00|${randomUUID()}`)],
      [
        "deslocamento de 16 horas (o banco recusa acima de 15:59)",
        base64url(`2026-02-01 10:00:00+16:00|${randomUUID()}`),
      ],
      ["injeção", base64url(`2026-02-01 10:00:00+00'; drop table x; --|${randomUUID()}`)],
      ["cursor vazio de conteúdo", base64url("|")],
      ["alfabeto que não é base64url", `${ok()}=`],
    ];
    for (const [nome, cursor] of casos) {
      it(`${nome}: lança erro de texto fixo, sem abrir a porta do banco`, async () => {
        const antes = contagemDePortas;
        const a = await novoEstudante();
        const erro = await listar(a, cursor).then(
          () => null,
          (e: unknown) => e,
        );
        expect(erro).toBeInstanceOf(Error);
        expect((erro as Error).message).toBe("cursor inválido");
        expect(vazou(String((erro as Error).message), CANARIO)).toBe(false);
        expect(contagemDePortas).toBe(antes);
      });
    }

    it("controle positivo: um cursor bem formado é aceito e a porta do banco ABRE", async () => {
      const a = await novoEstudante();
      const antes = contagemDePortas;
      await expect(listar(a, ok())).resolves.toEqual({ retornos: [], proximoCursor: null });
      expect(contagemDePortas).toBe(antes + 1);
    });
  });
});
