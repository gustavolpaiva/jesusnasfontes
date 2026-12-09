import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it, vi } from "vitest";
import { fabricarComAdmin } from "@/db/com-admin";
import {
  contarRetornosPendentesComSessao,
  contarRetornosPorFiltroComSessao,
  lerFilaComSessao,
} from "@/modules/retornos/admin-leitura";
import { urlDoPapel } from "../../../src/db/url";
import {
  type BancoDeExecucao,
  criarBancoPreparado,
  removerBancoDeExecucao,
} from "../../support/banco-local";
import { type CasoDeSessao, criarSessaoDeTeste } from "../../support/sessao-admin-banco";

vi.mock("server-only", () => ({}));

// Plano 06-09 (RET-04; AD6-03, AD6-06; T-06-18, T-06-19): a fila do Admin por situação e a contagem de pendentes, sobre o banco real
// (migrações 0058 a 0060). Banco descartável SÓ deste arquivo; fora do Neon. Texto de teste genérico, e-mail de domínio reservado.

const emNeon = () => inject("alvoBanco") === "neon";

const RETORNO = "privado.retorno";
const DECISAO = "admin.decisao_de_retorno";
const SEM_DIREITO: CasoDeSessao[] = [
  "admin-sem-segundo-fator",
  "estudante",
  "geracao-antiga",
  "sessao-vencida",
];

describe.skipIf(emNeon())("a leitura do Admin sobre os Retornos (plano 06-09)", () => {
  let banco: BancoDeExecucao | undefined;
  let dono: pg.Client;
  let pool: pg.Pool;
  let comAdmin: ReturnType<typeof fabricarComAdmin>;
  let sessoes: Record<CasoDeSessao, { sessaoId: string; usuarioId: string }>;
  let admin = "";
  const porta: typeof comAdmin = (id, fn, o) => comAdmin(id, fn, o);

  let seq = 0;
  const estudantes: { id: string; email: string }[] = [];
  const novoEstudante = async () => {
    const id = randomUUID();
    const email = `e-${id}@exemplo.invalid`;
    await dono.query(`insert into auth."user" (id, email, role) values ($1, $2, 'estudante')`, [
      id,
      email,
    ]);
    estudantes.push({ id, email });
    return { id, email };
  };
  const usos = new Map<string, number>();
  /** IDs dos Retornos criados por ESTE caso (a limpeza apaga só estes, com teto exato; nunca "tudo que há no banco"). */
  const semeados: string[] = [];
  /** Semeia um Retorno; `minutos` dá a data de criação (instante fixo mais N minutos). */
  const semear = async (
    estudanteId: string,
    minutos: number,
    extra: { texto?: string; referencia?: string | null } = {},
  ) => {
    seq += 1;
    // O banco limita os pendentes por Estudante (0060): depois de 4, o Retorno sai em nome de outro Estudante.
    const n = usos.get(estudanteId) ?? 0;
    usos.set(estudanteId, n + 1);
    if (n >= 4) estudanteId = (await novoEstudante()).id;
    const r = await dono.query<{ id: string }>(
      `insert into ${RETORNO} (estudante_id, criado_em, tipo, alvo, texto, referencia)
       values ($1, timestamptz '2026-01-01 00:00:00+00' + ($2 || ' minutes')::interval,
               'ajuste', 'site', $3, $4)
       returning id`,
      [
        estudanteId,
        String(minutos),
        extra.texto ?? `Texto de teste ${seq}`,
        extra.referencia ?? null,
      ],
    );
    const id = (r.rows[0] as { id: string }).id;
    semeados.push(id);
    return id;
  };
  const decidir = async (
    id: string,
    decisao: "acatado" | "recusado",
    minutos: number,
    motivo = "Motivo da decisão de teste.",
  ) => {
    await dono.query(
      `insert into ${DECISAO} (retorno_id, decisao, motivo, decidido_em)
       values ($1, $2, $3, timestamptz '2026-02-01 00:00:00+00' + ($4 || ' minutes')::interval)`,
      [id, decisao, motivo, String(minutos)],
    );
  };
  const limpar = async () => {
    usos.clear();
    const ids = semeados.splice(0);
    if (ids.length === 0) return;
    const apagados = await dono.query(`delete from ${RETORNO} where id = any($1::uuid[])`, [ids]);
    // Teto exato: apagou os que registrou, nem mais nem menos (a decisão sai em cascata junto).
    expect(apagados.rowCount).toBe(ids.length);
  };

  beforeAll(async () => {
    const preparado = await criarBancoPreparado();
    banco = preparado.banco;
    dono = new pg.Client({ connectionString: banco.url });
    await dono.connect();
    pool = new pg.Pool({
      connectionString: urlDoPapel("app", { agrupada: false }, preparado.env),
      max: 4,
    });
    pool.on("error", () => {});
    comAdmin = fabricarComAdmin(
      () => drizzle(pool),
      async () => undefined,
    );
    const casos: CasoDeSessao[] = ["admin-com-segundo-fator", ...SEM_DIREITO];
    const lidas = await Promise.all(casos.map((c) => criarSessaoDeTeste(dono, c)));
    sessoes = Object.fromEntries(casos.map((c, i) => [c, lidas[i]])) as typeof sessoes;
    admin = sessoes["admin-com-segundo-fator"].sessaoId;
  }, 120_000);

  afterAll(async () => {
    await pool?.end().catch(() => {});
    await dono?.end().catch(() => {});
    if (banco) await removerBancoDeExecucao(banco.nome);
  });

  beforeEach(async () => {
    await limpar();
  });

  describe("as três situações e a ordem", () => {
    it("pendentes: só os sem decisão, do mais antigo para o mais novo", async () => {
      const e = await novoEstudante();
      const a = await semear(e.id, 30);
      const b = await semear(e.id, 10);
      const c = await semear(e.id, 20);
      const acatado = await semear(e.id, 5);
      const recusado = await semear(e.id, 6);
      await decidir(acatado, "acatado", 1);
      await decidir(recusado, "recusado", 2);
      const p = await lerFilaComSessao(admin, "pendentes", null, { porta });
      expect(p.itens.map((i) => i.id)).toEqual([b, c, a]);
      expect(p.itens.every((i) => i.situacao === "pendente" && i.decisao === null)).toBe(true);
      expect(p.proximoCursor).toBeNull();
    });

    it("pendentes de A e de B aparecem juntos (leitura global)", async () => {
      const ea = await novoEstudante();
      const eb = await novoEstudante();
      const a = await semear(ea.id, 1);
      const b = await semear(eb.id, 2);
      const p = await lerFilaComSessao(admin, "pendentes", null, { porta });
      expect(p.itens.map((i) => i.id)).toEqual([a, b]);
      expect(p.itens[0]?.idCurto).not.toBe(p.itens[1]?.idCurto);
    });

    it("acatados e recusados: da decisão mais recente para a mais antiga, cada um na sua fila", async () => {
      const e = await novoEstudante();
      const a1 = await semear(e.id, 1);
      const a2 = await semear(e.id, 2);
      const a3 = await semear(e.id, 3);
      const r1 = await semear(e.id, 4);
      const r2 = await semear(e.id, 5);
      await semear(e.id, 6);
      await decidir(a1, "acatado", 10);
      await decidir(a2, "acatado", 30);
      await decidir(a3, "acatado", 20);
      await decidir(r1, "recusado", 50);
      await decidir(r2, "recusado", 40);
      const ac = await lerFilaComSessao(admin, "acatados", null, { porta });
      expect(ac.itens.map((i) => i.id)).toEqual([a2, a3, a1]);
      expect(ac.itens.every((i) => i.situacao === "acatado")).toBe(true);
      const re = await lerFilaComSessao(admin, "recusados", null, { porta });
      expect(re.itens.map((i) => i.id)).toEqual([r1, r2]);
      expect(re.itens.every((i) => i.situacao === "recusado")).toBe(true);
    });

    it("a decisão traz motivo e data; o pendente não traz decisão", async () => {
      const e = await novoEstudante();
      const a = await semear(e.id, 1);
      const r = await semear(e.id, 2);
      await decidir(a, "acatado", 3, "Motivo de acatamento.");
      await decidir(r, "recusado", 4, "Motivo de recusa.");
      const ac = (await lerFilaComSessao(admin, "acatados", null, { porta })).itens[0];
      expect(ac?.decisao).toEqual({
        decisao: "acatado",
        motivo: "Motivo de acatamento.",
        decididoEm: expect.any(String),
      });
      const re = (await lerFilaComSessao(admin, "recusados", null, { porta })).itens[0];
      expect(re?.decisao?.motivo).toBe("Motivo de recusa.");
      const pe = await semear(e.id, 9);
      const pend = (await lerFilaComSessao(admin, "pendentes", null, { porta })).itens[0];
      expect(pend?.id).toBe(pe);
      expect(pend?.decisao).toBeNull();
    });
  });

  describe("a página e o cursor", () => {
    it("21 pendentes: 20 com cursor, depois 1 sem cursor; sem repetir nem pular", async () => {
      const e = await novoEstudante();
      const ids: string[] = [];
      for (let i = 0; i < 21; i++) ids.push(await semear(e.id, i));
      const p1 = await lerFilaComSessao(admin, "pendentes", null, { porta });
      expect(p1.itens).toHaveLength(20);
      expect(p1.proximoCursor).not.toBeNull();
      const p2 = await lerFilaComSessao(admin, "pendentes", p1.proximoCursor, { porta });
      expect(p2.itens).toHaveLength(1);
      expect(p2.proximoCursor).toBeNull();
      expect([...p1.itens, ...p2.itens].map((i) => i.id)).toEqual(ids);
    });

    it("20 por página também nos decididos (mais recente primeiro), empates de data pelo id", async () => {
      const e = await novoEstudante();
      const ids: string[] = [];
      for (let i = 0; i < 25; i++) ids.push(await semear(e.id, i));
      // Cinco decisões no MESMO instante: o desempate é pelo id e nada se perde entre páginas.
      for (let i = 0; i < 25; i++) await decidir(ids[i] as string, "recusado", i < 5 ? 100 : i);
      const vistos: string[] = [];
      let cursor: string | null = null;
      for (let volta = 0; volta < 4; volta++) {
        const p = await lerFilaComSessao(admin, "recusados", cursor, { porta });
        vistos.push(...p.itens.map((i) => i.id));
        cursor = p.proximoCursor;
        if (cursor === null) break;
      }
      expect(vistos).toHaveLength(25);
      expect(new Set(vistos).size).toBe(25);
      expect(vistos.slice(0, 5).sort()).toEqual(ids.slice(0, 5).sort());
      expect(vistos.slice(5)).toEqual(ids.slice(5).reverse());
    });

    it("cursor adulterado volta à página vazia SEM consulta; o válido abre a porta (controle positivo)", async () => {
      const e = await novoEstudante();
      for (let i = 0; i < 21; i++) await semear(e.id, i);
      const primeira = await lerFilaComSessao(admin, "pendentes", null, { porta });
      const valido = primeira.proximoCursor as string;
      expect(valido).toEqual(expect.any(String));
      const b64 = (s: string) => Buffer.from(s).toString("base64url");
      const uuid = randomUUID();
      const adulterados = [
        "texto qualquer",
        "",
        `${valido}x`,
        `${valido}%`,
        b64("sem separador"),
        b64(`2026-13-45 10:00:00+00|${uuid}`),
        b64(`2026-02-30 10:00:00+00|${uuid}`),
        b64(`2026-01-01 10:00:00+00|nao-e-uuid`),
        b64(`2026-01-01 10:00:00+00|${uuid}|extra`),
        b64(`'; drop table ${RETORNO}; --|${uuid}`),
        b64(`2026-01-01 10:00:00+00|${uuid}'; --`),
        b64(`2026-01-01 10:00:00+99:99|${uuid}`),
        b64(`2026-01-01 25:00:00+00|${uuid}`),
        b64(`2026-02-29 10:00:00+00|${uuid}`),
        b64(`0000-01-01 10:00:00+00|${uuid}`),
        b64(`2026-01-01 10:00:00+00|${uuid.toUpperCase()}`),
      ];
      for (const c of adulterados) {
        let chamadas = 0;
        const espia: typeof comAdmin = (i, f, o) => {
          chamadas += 1;
          return porta(i, f, o);
        };
        const r = await lerFilaComSessao(admin, "pendentes", c, { porta: espia });
        expect(r).toEqual({ itens: [], proximoCursor: null });
        expect(chamadas).toBe(0);
      }
      const validos = [
        `2024-02-29 10:00:00+00|${uuid}`,
        `2026-01-01 10:00:00.123456+00|${uuid}`,
        `2026-01-01 23:59:59-03|${uuid}`,
        `2026-01-01 10:00:00+05:30|${uuid}`,
      ];
      for (const v of validos) {
        let chamadas = 0;
        const espia: typeof comAdmin = (i, f, o) => {
          chamadas += 1;
          return porta(i, f, o);
        };
        const r = await lerFilaComSessao(admin, "pendentes", b64(v), { porta: espia });
        expect(chamadas).toBe(1);
        expect(Array.isArray(r.itens)).toBe(true);
      }
      // A tabela segue de pé.
      const n = await dono.query<{ n: number }>(
        `select count(*)::int as n from ${RETORNO} where id = any($1::uuid[])`,
        [semeados],
      );
      expect(n.rows[0]?.n).toBe(21);
    });

    it("o cursor que a própria página emite é aceito de volta, em pendentes e em decididos", async () => {
      const e = await novoEstudante();
      const ids: string[] = [];
      for (let i = 0; i < 25; i++) ids.push(await semear(e.id, i));
      const p1 = await lerFilaComSessao(admin, "pendentes", null, { porta });
      const p2 = await lerFilaComSessao(admin, "pendentes", p1.proximoCursor, { porta });
      expect(p2.itens.map((i) => i.id)).toEqual(ids.slice(20));
      for (let i = 0; i < 25; i++) await decidir(ids[i] as string, "acatado", i);
      const d1 = await lerFilaComSessao(admin, "acatados", null, { porta });
      const d2 = await lerFilaComSessao(admin, "acatados", d1.proximoCursor, { porta });
      expect(d2.itens).toHaveLength(5);
    });

    it("a página usa UM instantâneo e UMA consulta de dados", async () => {
      const e = await novoEstudante();
      await semear(e.id, 1);
      await semear(e.id, 2);
      let opcoes: unknown;
      let consultas = 0;
      const espia: typeof comAdmin = (id, fn, o) => {
        opcoes = o;
        return comAdmin(
          id,
          (tx) => {
            const original = tx.execute.bind(tx);
            tx.execute = ((...a: Parameters<typeof original>) => {
              consultas += 1;
              return original(...a);
            }) as typeof tx.execute;
            return fn(tx);
          },
          o,
        );
      };
      const p = await lerFilaComSessao(admin, "pendentes", null, { porta: espia });
      expect(p.itens).toHaveLength(2);
      expect(opcoes).toEqual({ instantaneo: true });
      // Duas execuções: o `set_config` da própria porta e UMA consulta de dados.
      expect(consultas).toBe(2);
    });
  });

  describe("o que cada item revela (AD6-03, T-06-18)", () => {
    it("traz exatamente os campos do contrato, com o identificador curto e sem e-mail nem id completo", async () => {
      const e = await novoEstudante();
      const id = await semear(e.id, 1, { texto: "Texto do canário", referencia: "Ref de teste" });
      const p = await lerFilaComSessao(admin, "pendentes", null, { porta });
      const item = p.itens[0];
      expect(item).toBeDefined();
      expect(Object.keys(item ?? {}).sort()).toEqual(
        [
          "alvo",
          "criadoEm",
          "decisao",
          "id",
          "idCurto",
          "origem",
          "referencia",
          "situacao",
          "texto",
          "tipo",
        ].sort(),
      );
      expect(item).toMatchObject({
        id,
        idCurto: e.id.replace(/-/g, "").slice(0, 8),
        tipo: "ajuste",
        alvo: "site",
        texto: "Texto do canário",
        referencia: "Ref de teste",
        origem: "formulario",
        situacao: "pendente",
        decisao: null,
      });
      expect(item?.idCurto).toMatch(/^[0-9a-f]{8}$/);
      expect(typeof item?.criadoEm).toBe("string");
      const json = JSON.stringify(p);
      expect(json).not.toContain(e.email);
      expect(json).not.toContain("exemplo.invalid/e-");
      expect(json).not.toContain("@");
      expect(json).not.toContain(e.id);
    });

    it("o retorno dos decididos também não carrega e-mail nem id completo", async () => {
      const e = await novoEstudante();
      const id = await semear(e.id, 1);
      await decidir(id, "acatado", 1);
      const json = JSON.stringify(await lerFilaComSessao(admin, "acatados", null, { porta }));
      expect(json).toContain("Motivo da decisão de teste.");
      expect(json).not.toContain(e.email);
      expect(json).not.toContain(e.id);
    });

    it("referência ausente vem nula", async () => {
      const e = await novoEstudante();
      await semear(e.id, 1);
      const p = await lerFilaComSessao(admin, "pendentes", null, { porta });
      expect(p.itens[0]?.referencia).toBeNull();
    });
  });

  describe("sem direito o banco devolve zero (T-06-19)", () => {
    it.each(SEM_DIREITO)(
      "sessão %s lê fila vazia nas três situações e conta zero",
      async (caso) => {
        const e = await novoEstudante();
        await semear(e.id, 1);
        const b = await semear(e.id, 2);
        const c = await semear(e.id, 3);
        await decidir(b, "acatado", 1);
        await decidir(c, "recusado", 2);
        const sessao = sessoes[caso].sessaoId;
        for (const f of ["pendentes", "acatados", "recusados"] as const) {
          const r = await lerFilaComSessao(sessao, f, null, { porta });
          expect(r).toEqual({ itens: [], proximoCursor: null });
        }
        expect(await contarRetornosPendentesComSessao(sessao, { porta })).toBe(0);
        // Controle positivo: o Admin com segundo fator, no mesmo banco, lê o que há.
        expect(await contarRetornosPendentesComSessao(admin, { porta })).toBe(1);
        expect((await lerFilaComSessao(admin, "acatados", null, { porta })).itens).toHaveLength(1);
      },
    );

    it("id de sessão inexistente lê zero", async () => {
      const e = await novoEstudante();
      await semear(e.id, 1);
      const fantasma = randomUUID();
      expect(await lerFilaComSessao(fantasma, "pendentes", null, { porta })).toEqual({
        itens: [],
        proximoCursor: null,
      });
      expect(await contarRetornosPendentesComSessao(fantasma, { porta })).toBe(0);
    });

    it("um id que não é uuid falha antes de qualquer SQL", async () => {
      await expect(lerFilaComSessao("nao-e-uuid", "pendentes", null, { porta })).rejects.toThrow();
    });
  });

  describe("a contagem de pendentes", () => {
    it("conta só os sem decisão, cresce com o novo Retorno e decresce com a decisão do banco", async () => {
      const e = await novoEstudante();
      expect(await contarRetornosPendentesComSessao(admin, { porta })).toBe(0);
      const a = await semear(e.id, 1);
      const b = await semear(e.id, 2);
      await semear(e.id, 3);
      expect(await contarRetornosPendentesComSessao(admin, { porta })).toBe(3);
      // A função de decisão do plano 06-05 (0059).
      await comAdmin(admin, (tx) =>
        tx.execute(
          sql`select admin.decidir_retorno(${admin}::uuid, ${a}::uuid, 'acatado', 'Motivo de teste genérico.')`,
        ),
      );
      expect(await contarRetornosPendentesComSessao(admin, { porta })).toBe(2);
      await comAdmin(admin, (tx) =>
        tx.execute(
          sql`select admin.decidir_retorno(${admin}::uuid, ${b}::uuid, 'recusado', 'Motivo de teste genérico.')`,
        ),
      );
      expect(await contarRetornosPendentesComSessao(admin, { porta })).toBe(1);
      await semear(e.id, 4);
      expect(await contarRetornosPendentesComSessao(admin, { porta })).toBe(2);
    });
  });

  describe("a contagem dos três filtros (06-46.1, D2)", () => {
    it("conta pendentes, acatados e recusados no mesmo instantâneo; sem direito dá zero nos três", async () => {
      const e = await novoEstudante();
      const antes = await contarRetornosPorFiltroComSessao(admin, { porta });
      const a = await semear(e.id, 1);
      const b = await semear(e.id, 2);
      const c = await semear(e.id, 3);
      await semear(e.id, 4);
      await decidir(a, "acatado", 1);
      await decidir(b, "recusado", 2);
      await decidir(c, "recusado", 3);
      const depois = await contarRetornosPorFiltroComSessao(admin, { porta });
      expect(depois.pendentes - antes.pendentes).toBe(1);
      expect(depois.acatados - antes.acatados).toBe(1);
      expect(depois.recusados - antes.recusados).toBe(2);
      // Cada contagem bate com o tamanho da lista do mesmo filtro (controle cruzado).
      expect(depois.pendentes).toBe(
        (await contarRetornosPendentesComSessao(admin, { porta })) as number,
      );
      for (const caso of SEM_DIREITO) {
        expect(await contarRetornosPorFiltroComSessao(sessoes[caso].sessaoId, { porta })).toEqual({
          pendentes: 0,
          acatados: 0,
          recusados: 0,
        });
      }
    });
  });
});
