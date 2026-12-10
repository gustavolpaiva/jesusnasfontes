import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it, vi } from "vitest";
import { fabricarComAdmin } from "@/db/com-admin";
import {
  contarPropostasDeFontePendentes,
  lerFilaComSessao,
} from "@/modules/propostas-de-fonte/admin-leitura";
import { urlDoPapel } from "../../../src/db/url";
import {
  type BancoDeExecucao,
  criarBancoPreparado,
  removerBancoDeExecucao,
} from "../../support/banco-local";
import { type CasoDeSessao, criarSessaoDeTeste } from "../../support/sessao-admin-banco";

vi.mock("server-only", () => ({}));

// Plano 05-11 (PROP-03; AD5-02, AD5-07; T-05-32 a T-05-34): a fila do Admin por situação e a contagem de pendentes, sobre o banco real
// (migrações 0055 e 0056). Banco descartável SÓ deste arquivo; fora do Neon. Texto de teste genérico, e-mail de domínio reservado.

const emNeon = () => inject("alvoBanco") === "neon";

const PROPOSTA = "privado.proposta_de_fonte";
const DECISAO = "admin.decisao_de_proposta_de_fonte";
const TAREFA = "admin.tarefa_de_ficha";
const SEM_DIREITO: CasoDeSessao[] = [
  "admin-sem-segundo-fator",
  "estudante",
  "geracao-antiga",
  "sessao-vencida",
];

describe.skipIf(emNeon())("a leitura do Admin sobre as Propostas (plano 05-11)", () => {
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
  /** Semeia uma Proposta; `minutos` dá a data de criação (instante fixo mais N minutos). */
  const usos = new Map<string, number>();
  /** IDs das Propostas criadas por ESTE caso (a limpeza apaga só estes, com teto exato; nunca "tudo que há no banco"). */
  const semeadas: string[] = [];
  const semear = async (estudanteId: string, minutos: number, titulo?: string) => {
    seq += 1;
    // O banco limita as pendentes por Estudante (0057): depois de 4, a Proposta sai em nome de outro Estudante.
    const n = usos.get(estudanteId) ?? 0;
    usos.set(estudanteId, n + 1);
    if (n >= 4) estudanteId = (await novoEstudante()).id;
    const r = await dono.query<{ id: string }>(
      `insert into ${PROPOSTA} (estudante_id, criada_em, autor, titulo, edicao, motivo, endereco, origem)
       values ($1, timestamptz '2026-01-01 00:00:00+00' + ($2 || ' minutes')::interval,
               'Autor de teste', $3, 'Edição de teste', 'Motivo do Estudante.', 'https://exemplo.invalid/obra', 'assistente')
       returning id`,
      [estudanteId, String(minutos), titulo ?? `Título ${seq}`],
    );
    const id = (r.rows[0] as { id: string }).id;
    semeadas.push(id);
    return id;
  };
  const decidir = async (
    id: string,
    decisao: "aprovada" | "recusada",
    minutos: number,
    motivo = "Motivo da decisão de teste.",
  ) => {
    await dono.query(
      `insert into ${DECISAO} (proposta_id, decisao, motivo, decidida_em)
       values ($1, $2, $3, timestamptz '2026-02-01 00:00:00+00' + ($4 || ' minutes')::interval)`,
      [id, decisao, motivo, String(minutos)],
    );
    if (decisao === "aprovada") {
      await dono.query(
        `insert into ${TAREFA} (proposta_id, autor, titulo, edicao)
         select id, autor, titulo, edicao from ${PROPOSTA} where id = $1`,
        [id],
      );
    }
  };
  const limpar = async () => {
    usos.clear();
    const ids = semeadas.splice(0);
    if (ids.length === 0) return;
    await dono.query(`delete from ${TAREFA} where proposta_id = any($1::uuid[])`, [ids]);
    const apagadas = await dono.query(`delete from ${PROPOSTA} where id = any($1::uuid[])`, [ids]);
    // Teto exato: apagou as que registrou, nem mais nem menos (a decisão sai em cascata junto).
    expect(apagadas.rowCount).toBe(ids.length);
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
    it("pendentes: só as sem decisão, da mais antiga para a mais nova", async () => {
      const e = await novoEstudante();
      const a = await semear(e.id, 30);
      const b = await semear(e.id, 10);
      const c = await semear(e.id, 20);
      const aprovada = await semear(e.id, 5);
      const recusada = await semear(e.id, 6);
      await decidir(aprovada, "aprovada", 1);
      await decidir(recusada, "recusada", 2);
      const p = await lerFilaComSessao(admin, "pendentes", null, { porta });
      expect(p.itens.map((i) => i.id)).toEqual([b, c, a]);
      expect(p.itens.every((i) => i.situacao === "pendente" && i.decisao === null)).toBe(true);
      expect(p.proximoCursor).toBeNull();
    });

    it("aprovadas e recusadas: da decisão mais recente para a mais antiga, cada uma na sua fila", async () => {
      const e = await novoEstudante();
      const a1 = await semear(e.id, 1);
      const a2 = await semear(e.id, 2);
      const a3 = await semear(e.id, 3);
      const r1 = await semear(e.id, 4);
      const r2 = await semear(e.id, 5);
      await semear(e.id, 6);
      await decidir(a1, "aprovada", 10);
      await decidir(a2, "aprovada", 30);
      await decidir(a3, "aprovada", 20);
      await decidir(r1, "recusada", 50);
      await decidir(r2, "recusada", 40);
      const ap = await lerFilaComSessao(admin, "aprovadas", null, { porta });
      expect(ap.itens.map((i) => i.id)).toEqual([a2, a3, a1]);
      expect(ap.itens.every((i) => i.situacao === "aprovada")).toBe(true);
      const re = await lerFilaComSessao(admin, "recusadas", null, { porta });
      expect(re.itens.map((i) => i.id)).toEqual([r1, r2]);
      expect(re.itens.every((i) => i.situacao === "recusada")).toBe(true);
    });

    it("a decisão traz motivo e data; a tarefa de ficha só existe na aprovada", async () => {
      const e = await novoEstudante();
      const a = await semear(e.id, 1);
      const r = await semear(e.id, 2);
      await decidir(a, "aprovada", 3, "Motivo de aprovação.");
      await decidir(r, "recusada", 4, "Motivo de recusa.");
      const ap = (await lerFilaComSessao(admin, "aprovadas", null, { porta })).itens[0];
      expect(ap?.decisao).toEqual({
        decisao: "aprovada",
        motivo: "Motivo de aprovação.",
        decididaEm: expect.any(String),
      });
      expect(ap?.tarefaDeFicha).toBe(true);
      const re = (await lerFilaComSessao(admin, "recusadas", null, { porta })).itens[0];
      expect(re?.decisao?.motivo).toBe("Motivo de recusa.");
      expect(re?.tarefaDeFicha).toBe(false);
      const pe = await semear(e.id, 9);
      const pend = (await lerFilaComSessao(admin, "pendentes", null, { porta })).itens[0];
      expect(pend?.id).toBe(pe);
      expect(pend?.tarefaDeFicha).toBe(false);
    });
  });

  describe("a página e o cursor", () => {
    it("20 por página, sem repetir nem pular, e proximoCursor nulo na última (pendentes)", async () => {
      const e = await novoEstudante();
      const ids: string[] = [];
      for (let i = 0; i < 45; i++) ids.push(await semear(e.id, i, `Obra ${i}`));
      const vistos: string[] = [];
      let cursor: string | null = null;
      const tamanhos: number[] = [];
      for (let volta = 0; volta < 5; volta++) {
        const p = await lerFilaComSessao(admin, "pendentes", cursor, { porta });
        tamanhos.push(p.itens.length);
        vistos.push(...p.itens.map((i) => i.id));
        cursor = p.proximoCursor;
        if (cursor === null) break;
      }
      expect(tamanhos).toEqual([20, 20, 5]);
      expect(vistos).toEqual(ids);
    });

    it("20 por página também nas decididas (mais recente primeiro), empates de data pelo id", async () => {
      const e = await novoEstudante();
      const ids: string[] = [];
      for (let i = 0; i < 25; i++) ids.push(await semear(e.id, i, `Obra ${i}`));
      // Cinco decisões no MESMO instante: o desempate é pelo id e nada se perde entre páginas.
      for (let i = 0; i < 25; i++) await decidir(ids[i] as string, "recusada", i < 5 ? 100 : i);
      const vistos: string[] = [];
      let cursor: string | null = null;
      for (let volta = 0; volta < 4; volta++) {
        const p = await lerFilaComSessao(admin, "recusadas", cursor, { porta });
        vistos.push(...p.itens.map((i) => i.id));
        cursor = p.proximoCursor;
        if (cursor === null) break;
      }
      expect(vistos).toHaveLength(25);
      expect(new Set(vistos).size).toBe(25);
      expect(vistos.slice(0, 5).sort()).toEqual(ids.slice(0, 5).sort());
      expect(vistos.slice(5)).toEqual(ids.slice(5).reverse());
    });

    it("cursor adulterado é recusado SEM consulta (página vazia, banco intocado)", async () => {
      const e = await novoEstudante();
      for (let i = 0; i < 21; i++) await semear(e.id, i, `Obra ${i}`);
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
        b64(`'; drop table ${PROPOSTA}; --|${uuid}`),
        b64(`2026-01-01 10:00:00+00|${uuid}'; --`),
        // A classe: cada parte vale por FATO, não por formato.
        b64(`2026-01-01 10:00:00+99:99|${uuid}`),
        b64(`2026-01-01 10:00:00+16:00|${uuid}`),
        b64(`2026-01-01 10:00:00-24:00|${uuid}`),
        b64(`2026-01-01 10:00:00+05:60|${uuid}`),
        b64(`2026-01-01 25:00:00+00|${uuid}`),
        b64(`2026-01-01 10:60:00+00|${uuid}`),
        b64(`2026-01-01 10:00:60+00|${uuid}`),
        b64(`2026-02-31 10:00:00+00|${uuid}`),
        b64(`2026-02-29 10:00:00+00|${uuid}`),
        b64(`2026-00-10 10:00:00+00|${uuid}`),
        b64(`2026-01-00 10:00:00+00|${uuid}`),
        b64(`0000-01-01 10:00:00+00|${uuid}`),
        b64(`2026-01-01 10:00:00.1234567+00|${uuid}`),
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
      // Controle positivo: a porta ABRE num cursor válido (bissexto, fração, deslocamentos reais), então o espião não é cego.
      const validos = [
        `2024-02-29 10:00:00+00|${uuid}`,
        `2026-01-01 10:00:00.123456+00|${uuid}`,
        `2026-01-01 23:59:59-03|${uuid}`,
        `2026-01-01 10:00:00+05:30|${uuid}`,
        `2026-01-01 10:00:00+15:59|${uuid}`,
        `2026-01-01 10:00:00-15:59|${uuid}`,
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
        `select count(*)::int as n from ${PROPOSTA} where id = any($1::uuid[])`,
        [semeadas],
      );
      expect(n.rows[0]?.n).toBe(21);
    });

    it("o cursor que a própria página emite é aceito de volta (ida e volta), em pendentes e em decididas", async () => {
      const e = await novoEstudante();
      const ids: string[] = [];
      for (let i = 0; i < 25; i++) ids.push(await semear(e.id, i, `Obra ${i}`));
      const p1 = await lerFilaComSessao(admin, "pendentes", null, { porta });
      expect(p1.proximoCursor).not.toBeNull();
      const p2 = await lerFilaComSessao(admin, "pendentes", p1.proximoCursor, { porta });
      expect(p2.itens.map((i) => i.id)).toEqual(ids.slice(20));
      for (let i = 0; i < 25; i++) await decidir(ids[i] as string, "aprovada", i);
      const d1 = await lerFilaComSessao(admin, "aprovadas", null, { porta });
      const d2 = await lerFilaComSessao(admin, "aprovadas", d1.proximoCursor, { porta });
      expect(d2.itens).toHaveLength(5);
    });

    it("a página usa UM instantâneo e UMA consulta (nenhuma linha pendente e decidida na mesma página)", async () => {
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

  describe("o que cada item revela (AD5-07, T-05-33)", () => {
    it("traz exatamente os campos do contrato, com o identificador curto e sem e-mail nem id completo", async () => {
      const e = await novoEstudante();
      const id = await semear(e.id, 1, "Obra do canário");
      const p = await lerFilaComSessao(admin, "pendentes", null, { porta });
      const item = p.itens[0];
      expect(item).toBeDefined();
      expect(Object.keys(item ?? {}).sort()).toEqual(
        [
          "autor",
          "creditoNome",
          "criadaEm",
          "decisao",
          "edicao",
          "endereco",
          "id",
          "idCurto",
          "motivo",
          "origem",
          "situacao",
          "tarefaDeFicha",
          "titulo",
        ].sort(),
      );
      expect(item).toMatchObject({
        id,
        idCurto: e.id.replace(/-/g, "").slice(0, 8),
        autor: "Autor de teste",
        titulo: "Obra do canário",
        edicao: "Edição de teste",
        motivo: "Motivo do Estudante.",
        endereco: "https://exemplo.invalid/obra",
        origem: "assistente",
        situacao: "pendente",
        decisao: null,
        tarefaDeFicha: false,
      });
      expect(item?.idCurto).toMatch(/^[0-9a-f]{8}$/);
      expect(typeof item?.criadaEm).toBe("string");
      // O canário: nem o e-mail semeado, nem o id completo do Estudante, nem a parte local dele, em nenhum lugar do retorno.
      const json = JSON.stringify(p);
      expect(json).not.toContain(e.email);
      expect(json).not.toContain("exemplo.invalid/e-");
      expect(json).not.toContain("@");
      expect(json).not.toContain(e.id);
    });

    it("o retorno das decididas também não carrega e-mail nem id completo", async () => {
      const e = await novoEstudante();
      const id = await semear(e.id, 1);
      await decidir(id, "aprovada", 1);
      const json = JSON.stringify(await lerFilaComSessao(admin, "aprovadas", null, { porta }));
      expect(json).not.toContain(e.email);
      expect(json).not.toContain(e.id);
    });

    it("endereço ausente vem nulo", async () => {
      const e = await novoEstudante();
      const sem = await dono.query<{ id: string }>(
        `insert into ${PROPOSTA} (estudante_id, autor, titulo, edicao, motivo)
         values ($1, 'A', 'T', 'E', 'M') returning id`,
        [e.id],
      );
      semeadas.push((sem.rows[0] as { id: string }).id);
      const p = await lerFilaComSessao(admin, "pendentes", null, { porta });
      expect(p.itens[0]?.endereco).toBeNull();
      expect(p.itens[0]?.origem).toBe("formulario");
    });
  });

  describe("sem direito o banco devolve zero (T-05-32)", () => {
    it.each(SEM_DIREITO)(
      "sessão %s lê fila vazia nas três situações e conta zero",
      async (caso) => {
        const e = await novoEstudante();
        const a = await semear(e.id, 1);
        const b = await semear(e.id, 2);
        const c = await semear(e.id, 3);
        await decidir(b, "aprovada", 1);
        await decidir(c, "recusada", 2);
        expect(a).toBeDefined();
        const sessao = sessoes[caso].sessaoId;
        for (const f of ["pendentes", "aprovadas", "recusadas"] as const) {
          const r = await lerFilaComSessao(sessao, f, null, { porta });
          expect(r).toEqual({ itens: [], proximoCursor: null });
        }
        expect(await contarPropostasDeFontePendentes(sessao, { porta })).toBe(0);
        // Controle positivo: o Admin com segundo fator, no mesmo banco, lê o que há.
        expect(await contarPropostasDeFontePendentes(admin, { porta })).toBe(1);
        expect((await lerFilaComSessao(admin, "aprovadas", null, { porta })).itens).toHaveLength(1);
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
      expect(await contarPropostasDeFontePendentes(fantasma, { porta })).toBe(0);
    });

    it("um id que não é uuid falha antes de qualquer SQL", async () => {
      await expect(lerFilaComSessao("nao-e-uuid", "pendentes", null, { porta })).rejects.toThrow();
    });
  });

  describe("a contagem de pendentes", () => {
    it("conta só as sem decisão, cresce com a nova Proposta e decresce com a decisão do banco", async () => {
      const e = await novoEstudante();
      expect(await contarPropostasDeFontePendentes(admin, { porta })).toBe(0);
      const a = await semear(e.id, 1);
      const b = await semear(e.id, 2);
      const c = await semear(e.id, 3);
      expect(await contarPropostasDeFontePendentes(admin, { porta })).toBe(3);
      // A função de decisão do plano 05-08a (0056).
      await comAdmin(admin, (tx) =>
        tx.execute(
          sql`select admin.decidir_proposta_de_fonte(${admin}::uuid, ${a}::uuid, 'aprovada', 'Motivo de teste genérico.')`,
        ),
      );
      expect(await contarPropostasDeFontePendentes(admin, { porta })).toBe(2);
      await comAdmin(admin, (tx) =>
        tx.execute(
          sql`select admin.decidir_proposta_de_fonte(${admin}::uuid, ${b}::uuid, 'recusada', 'Motivo de teste genérico.')`,
        ),
      );
      expect(await contarPropostasDeFontePendentes(admin, { porta })).toBe(1);
      await semear(e.id, 4);
      expect(await contarPropostasDeFontePendentes(admin, { porta })).toBe(2);
      expect(c).toBeDefined();
    });
  });
});
