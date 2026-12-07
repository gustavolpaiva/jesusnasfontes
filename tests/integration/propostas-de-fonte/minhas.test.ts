import { randomUUID } from "node:crypto";
import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { fabricarComEstudante } from "@/db/com-estudante";
import { listarMinhasPropostas, POR_PAGINA } from "@/modules/propostas-de-fonte/minhas";
import { urlDoPapel } from "../../../src/db/url";
import {
  type BancoDeExecucao,
  criarBancoPreparado,
  removerBancoDeExecucao,
} from "../../support/banco-local";
import { type CasoDeSessao, criarSessaoDeTeste } from "../../support/sessao-admin-banco";

// Plano 05-13 (PROP-05; AD5-02, AD5-06, AD5-07; T-05-38, T-05-39): `listarMinhasPropostas` sobre `comEstudante` e o banco real.
// Isolamento entre Estudantes, as três situações derivadas, ordem, paginação por cursor, forma exata do item (nada do Admin que decidiu,
// nada da tarefa de ficha) e cursor adulterado recusado sem consulta. Banco descartável SÓ deste arquivo; fora do Neon. Texto de teste
// genérico, nunca de Proposta real.

const emNeon = () => inject("alvoBanco") === "neon";
const PROPOSTA = "privado.proposta_de_fonte";
const DECISAO = "admin.decisao_de_proposta_de_fonte";
const CANARIO = "CANARIO-CURSOR-5e9a";

const CHAVES_DO_ITEM = [
  "autor",
  "criadaEm",
  "decisao",
  "edicao",
  "endereco",
  "id",
  "motivo",
  "origem",
  "situacao",
  "titulo",
];

describe.skipIf(emNeon())("listarMinhasPropostas contra o banco descartável (0055 a 0057)", () => {
  let banco: BancoDeExecucao | undefined;
  let env: Record<string, string>;
  let dono: pg.Client;
  let app: pg.Client;
  let pool: pg.Pool;
  let porta: ReturnType<typeof fabricarComEstudante>;
  let admin = "";
  let adminUsuario = "";
  let contagemDePortas = 0;

  const novoEstudante = async () => {
    const id = randomUUID();
    await dono.query(`insert into auth."user" (id, email, role) values ($1, $2, 'estudante')`, [
      id,
      `e-${id.slice(0, 8)}@exemplo.invalid`,
    ]);
    return id;
  };

  /** Semeia pelo dono do banco (a data é fixada para a ordem ser exata); `decisao` grava a decisão do Admin de teste. */
  const semear = async (
    estudante: string,
    opcoes: {
      titulo?: string;
      criadaEm?: string;
      decisao?: "aprovada" | "recusada";
      motivoDaDecisao?: string;
      origem?: string;
      endereco?: string | null;
    } = {},
  ) => {
    const r = await dono.query<{ id: string }>(
      `insert into ${PROPOSTA} (estudante_id, autor, titulo, edicao, motivo, endereco, origem, criada_em)
       values ($1, 'Autor de teste', $2, 'Edição de teste', 'Motivo do Estudante.', $3, $4, coalesce($5::timestamptz, now()))
       returning id`,
      [
        estudante,
        opcoes.titulo ?? `Título ${randomUUID()}`,
        opcoes.endereco ?? null,
        opcoes.origem ?? "formulario",
        opcoes.criadaEm ?? null,
      ],
    );
    const id = (r.rows[0] as { id: string }).id;
    if (opcoes.decisao) {
      await dono.query(
        `insert into ${DECISAO} (proposta_id, decisao, motivo, por) values ($1, $2, $3, $4)`,
        [id, opcoes.decisao, opcoes.motivoDaDecisao ?? "Motivo do Admin de teste.", adminUsuario],
      );
    }
    return id;
  };

  const listar = (estudante: string, cursor?: string | null) =>
    listarMinhasPropostas(estudante, cursor, { porta });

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
        return drizzle(pool);
      },
      async () => undefined,
    );
    const sessao = await criarSessaoDeTeste(dono, "admin-com-segundo-fator" satisfies CasoDeSessao);
    admin = sessao.sessaoId;
    adminUsuario = sessao.usuarioId;
  }, 120_000);

  afterAll(async () => {
    await pool?.end().catch(() => {});
    for (const c of [dono, app]) await c?.end().catch(() => {});
    if (banco) await removerBancoDeExecucao(banco.nome);
  });

  describe("situação derivada e forma do item", () => {
    it("pendente: situacao pendente e decisao nula", async () => {
      const a = await novoEstudante();
      const id = await semear(a);
      const { propostas } = await listar(a);
      expect(propostas).toHaveLength(1);
      expect(propostas[0]).toMatchObject({ id, situacao: "pendente", decisao: null });
    });

    it("aprovada e recusada trazem o motivo do Admin e a data da decisão", async () => {
      const a = await novoEstudante();
      const aprovada = await semear(a, {
        criadaEm: "2026-01-02T10:00:00Z",
        decisao: "aprovada",
        motivoDaDecisao: "Obra de domínio público, ficha aberta.",
      });
      const recusada = await semear(a, {
        criadaEm: "2026-01-03T10:00:00Z",
        decisao: "recusada",
        motivoDaDecisao: "Edição sem fonte verificável.",
      });
      const { propostas } = await listar(a);
      const porId = new Map(propostas.map((p) => [p.id, p]));
      const ap = porId.get(aprovada);
      const re = porId.get(recusada);
      expect(ap?.situacao).toBe("aprovada");
      expect(ap?.decisao).toMatchObject({
        decisao: "aprovada",
        motivo: "Obra de domínio público, ficha aberta.",
      });
      expect(re?.situacao).toBe("recusada");
      expect(re?.decisao).toMatchObject({
        decisao: "recusada",
        motivo: "Edição sem fonte verificável.",
      });
      const noBanco = await dono.query<{ iso: string }>(
        `select to_char(decidida_em at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as iso from ${DECISAO} where proposta_id = $1`,
        [aprovada],
      );
      expect(ap?.decisao?.decididaEm).toBe(noBanco.rows[0]?.iso);
    });

    it("a decisão feita pela função do Admin (segundo fator) aparece ao dono da Proposta", async () => {
      const a = await novoEstudante();
      const id = await semear(a);
      await app.query("begin");
      try {
        await app.query("select admin.decidir_proposta_de_fonte($1, $2, $3, $4)", [
          admin,
          id,
          "aprovada",
          "Motivo de teste genérico.",
        ]);
        await app.query("commit");
      } catch (erro) {
        await app.query("rollback");
        throw erro;
      }
      const { propostas } = await listar(a);
      expect(propostas[0]).toMatchObject({
        id,
        situacao: "aprovada",
        decisao: { decisao: "aprovada", motivo: "Motivo de teste genérico." },
      });
    });

    it("a forma é EXATAMENTE a prevista: nada do Admin que decidiu, nada da tarefa de ficha (T-05-39)", async () => {
      const a = await novoEstudante();
      await semear(a, { decisao: "aprovada", endereco: "https://exemplo.invalid/obra" });
      await semear(a, { origem: "assistente" });
      const { propostas } = await listar(a);
      expect(propostas).toHaveLength(2);
      for (const p of propostas) {
        expect(Object.keys(p).sort()).toEqual(CHAVES_DO_ITEM);
        if (p.decisao) {
          expect(Object.keys(p.decisao).sort()).toEqual(["decididaEm", "decisao", "motivo"].sort());
        }
      }
      const texto = JSON.stringify(propostas);
      expect(texto).not.toContain(adminUsuario);
      expect(texto).not.toMatch(/"(por|tarefa|estudante_id|estudanteId)"/);
      // controle positivo: o endereço e a origem existiam e atravessaram
      expect(propostas.find((p) => p.endereco !== null)?.endereco).toBe(
        "https://exemplo.invalid/obra",
      );
      expect(propostas.some((p) => p.origem === "assistente")).toBe(true);
    });
  });

  describe("isolamento entre Estudantes (T-05-38)", () => {
    it("A não vê Proposta nem decisão de B, e B não vê as de A", async () => {
      const a = await novoEstudante();
      const b = await novoEstudante();
      const deA = await semear(a, { decisao: "recusada", motivoDaDecisao: "Motivo só de A." });
      const deB = await semear(b, { decisao: "aprovada", motivoDaDecisao: "Motivo só de B." });
      const listaA = (await listar(a)).propostas;
      const listaB = (await listar(b)).propostas;
      expect(listaA.map((p) => p.id)).toEqual([deA]);
      expect(listaB.map((p) => p.id)).toEqual([deB]);
      expect(JSON.stringify(listaA)).not.toContain("Motivo só de B.");
      expect(JSON.stringify(listaB)).not.toContain("Motivo só de A.");
    });

    it("só a RLS isola: sem o filtro do SQL, o contexto de A ainda não lê nada de B", async () => {
      const a = await novoEstudante();
      const b = await novoEstudante();
      await semear(b, { decisao: "aprovada" });
      await app.query("begin");
      try {
        await app.query("select set_config('app.estudante_id', $1, true)", [a]);
        const p = await app.query(`select id from ${PROPOSTA}`);
        const d = await app.query(`select proposta_id from ${DECISAO}`);
        expect(p.rows).toHaveLength(0);
        expect(d.rows).toHaveLength(0);
      } finally {
        await app.query("rollback");
      }
    });

    it("sem contexto de Estudante a leitura devolve zero linhas, mesmo existindo Propostas e decisões", async () => {
      const b = await novoEstudante();
      await semear(b, { decisao: "recusada" });
      await app.query("begin");
      try {
        const p = await app.query(`select id from ${PROPOSTA}`);
        const d = await app.query(`select proposta_id from ${DECISAO}`);
        expect(p.rows).toHaveLength(0);
        expect(d.rows).toHaveLength(0);
      } finally {
        await app.query("rollback");
      }
    });

    it("Estudante sem Propostas recebe lista vazia e cursor nulo, sem erro", async () => {
      const a = await novoEstudante();
      expect(await listar(a)).toEqual({ propostas: [], proximoCursor: null });
    });

    it("id que não é uuid falha antes de qualquer SQL", async () => {
      const antes = contagemDePortas;
      await expect(listar("nao-e-uuid")).rejects.toThrow();
      expect(contagemDePortas).toBe(antes);
    });
  });

  describe("ordem e paginação", () => {
    it("da mais nova para a mais antiga; 20 por página; última página com cursor nulo; sem repetir nem pular", async () => {
      const a = await novoEstudante();
      const ids: string[] = [];
      // O limite de pendentes (5) vale no banco: decide-se tudo menos as 3 últimas, que ficam pendentes.
      for (let i = 0; i < 45; i++) {
        const dia = String(1 + Math.floor(i / 24)).padStart(2, "0");
        const hora = String(i % 24).padStart(2, "0");
        ids.push(
          await semear(a, {
            criadaEm: `2026-02-${dia}T${hora}:00:00Z`,
            decisao: i < 42 ? "recusada" : undefined,
          }),
        );
      }
      const esperado = [...ids].reverse();
      const p1 = await listar(a);
      expect(p1.propostas).toHaveLength(POR_PAGINA);
      expect(p1.proximoCursor).not.toBeNull();
      const p2 = await listar(a, p1.proximoCursor);
      expect(p2.propostas).toHaveLength(POR_PAGINA);
      expect(p2.proximoCursor).not.toBeNull();
      const p3 = await listar(a, p2.proximoCursor);
      expect(p3.propostas).toHaveLength(5);
      expect(p3.proximoCursor).toBeNull();
      const todas = [...p1.propostas, ...p2.propostas, ...p3.propostas].map((p) => p.id);
      expect(todas).toEqual(esperado);
      expect(new Set(todas).size).toBe(45);
    });

    it("mesma data: o desempate é por id, sem repetir nem pular entre páginas", async () => {
      const a = await novoEstudante();
      const ids: string[] = [];
      for (let i = 0; i < 21; i++) {
        ids.push(
          await semear(a, {
            criadaEm: "2026-03-01T12:00:00Z",
            decisao: i < 16 ? "recusada" : undefined,
          }),
        );
      }
      const p1 = await listar(a);
      const p2 = await listar(a, p1.proximoCursor);
      const todas = [...p1.propostas, ...p2.propostas].map((p) => p.id);
      expect(todas).toHaveLength(21);
      expect(new Set(todas)).toEqual(new Set(ids));
      expect(todas).toEqual([...todas].sort().reverse());
      expect(p2.proximoCursor).toBeNull();
    });

    it("o cursor de A usado por B não vaza nada de A (cada contexto lê só as suas)", async () => {
      const a = await novoEstudante();
      const b = await novoEstudante();
      for (let i = 0; i < 21; i++) {
        await semear(a, {
          criadaEm: `2026-04-01T${String(i).padStart(2, "0")}:00:00Z`,
          decisao: i < 16 ? "recusada" : undefined,
        });
      }
      const p1 = await listar(a);
      expect(p1.proximoCursor).not.toBeNull();
      const deB = await semear(b, { criadaEm: "2025-01-01T00:00:00Z" });
      const r = await listar(b, p1.proximoCursor);
      expect(r.propostas.map((p) => p.id)).toEqual([deB]);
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
        expect(String((erro as Error).message)).not.toContain(CANARIO);
        // a recusa acontece antes de a porta do banco ser pedida
        expect(contagemDePortas).toBe(antes);
      });
    }

    it("controle positivo: um cursor bem formado é aceito", async () => {
      const a = await novoEstudante();
      await expect(listar(a, ok())).resolves.toEqual({ propostas: [], proximoCursor: null });
    });
  });
});
