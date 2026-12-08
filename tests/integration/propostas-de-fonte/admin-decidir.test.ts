import { randomUUID } from "node:crypto";
import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import { afterAll, afterEach, beforeAll, describe, expect, inject, it, vi } from "vitest";
import { fabricarComAdmin } from "@/db/com-admin";
import { ErroDeBanco } from "@/db/erro-banco";
import { decidirProposta, traduzirErroDeDecisao } from "@/modules/propostas-de-fonte/admin-decidir";
import { urlDoPapel } from "../../../src/db/url";
import {
  type BancoDeExecucao,
  criarBancoPreparado,
  removerBancoDeExecucao,
} from "../../support/banco-local";
import { type CasoDeSessao, criarSessaoDeTeste } from "../../support/sessao-admin-banco";
import { vazou } from "../../support/vazamento-do-texto";

// Plano 05-12 (PROP-03, PROP-04; AD5-02, AD5-03, AD5-06; T-05-35 a T-05-37): `decidirProposta` sobre `comAdmin` e a função do banco
// `admin.decidir_proposta_de_fonte` (migração 0056). Banco descartável SÓ deste arquivo; fora do Neon. Texto de teste genérico.

const emNeon = () => inject("alvoBanco") === "neon";

const CANARIO = "CANARIO-MOTIVO-NAO-PODE-VAZAR";
const MOTIVO = "Motivo de teste genérico.";
const PROPOSTA = "privado.proposta_de_fonte";
const DECISAO = "admin.decisao_de_proposta_de_fonte";
const TAREFA = "admin.tarefa_de_ficha";

describe.skipIf(emNeon())("decidirProposta (plano 05-12)", () => {
  let banco: BancoDeExecucao | undefined;
  let dono: pg.Client;
  let pool: pg.Pool;
  let comAdmin: ReturnType<typeof fabricarComAdmin>;
  let sessoes: Record<CasoDeSessao, { sessaoId: string; usuarioId: string }>;
  let admin = "";

  const semear = async (titulo = `Título ${randomUUID()}`) => {
    const estudante = randomUUID();
    await dono.query(`insert into auth."user" (id, email, role) values ($1, $2, 'estudante')`, [
      estudante,
      `e-${estudante.slice(0, 8)}@exemplo.invalid`,
    ]);
    const r = await dono.query<{ id: string }>(
      `insert into ${PROPOSTA} (estudante_id, autor, titulo, edicao, motivo)
       values ($1, 'Autor de teste', $2, 'Edição de teste', 'Motivo do Estudante.') returning id`,
      [estudante, titulo],
    );
    return (r.rows[0] as { id: string }).id;
  };
  const contar = async (tabela: string) =>
    (await dono.query<{ n: number }>(`select count(*)::int as n from ${tabela}`)).rows[0]?.n ?? -1;
  const corpo = (propostaId: string, decisao: string, motivo = MOTIVO) => ({
    propostaId,
    decisao,
    motivo,
  });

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
    const casos: CasoDeSessao[] = [
      "admin-com-segundo-fator",
      "admin-sem-segundo-fator",
      "estudante",
      "geracao-antiga",
      "sessao-vencida",
    ];
    const lidas = await Promise.all(casos.map((c) => criarSessaoDeTeste(dono, c)));
    sessoes = Object.fromEntries(casos.map((c, i) => [c, lidas[i]])) as typeof sessoes;
    admin = sessoes["admin-com-segundo-fator"].sessaoId;
  }, 120_000);

  afterAll(async () => {
    await pool?.end().catch(() => {});
    await dono?.end().catch(() => {});
    if (banco) await removerBancoDeExecucao(banco.nome);
  });

  afterEach(() => vi.restoreAllMocks());

  describe("o caminho feliz sobre o banco real", () => {
    it("aprovar devolve ok com o id da tarefa de ficha, que existe em rascunho", async () => {
      const id = await semear("Obra aprovada");
      const r = await decidirProposta(admin, corpo(id, "aprovada"), { porta: comAdmin });
      expect(r.ok).toBe(true);
      if (!r.ok) return;
      expect(r.decisao).toBe("aprovada");
      expect(r.tarefaId).toMatch(/^[0-9a-f-]{36}$/);
      const t = await dono.query(`select * from ${TAREFA} where id = $1`, [r.tarefaId]);
      expect(t.rows).toHaveLength(1);
      expect(t.rows[0]).toMatchObject({ estado: "rascunho", proposta_id: id });
    });

    it("recusar devolve ok com tarefaId nulo e nenhuma tarefa nasce", async () => {
      const id = await semear();
      const antes = await contar(TAREFA);
      const r = await decidirProposta(admin, corpo(id, "recusada"), { porta: comAdmin });
      expect(r).toEqual({ ok: true, decisao: "recusada", tarefaId: null });
      expect(await contar(TAREFA)).toBe(antes);
    });

    it("o id da Proposta em maiúsculas chega ao banco normalizado", async () => {
      const id = await semear();
      const r = await decidirProposta(admin, corpo(id.toUpperCase(), "recusada"), {
        porta: comAdmin,
      });
      expect(r.ok).toBe(true);
    });
  });

  describe("decidir de novo e Proposta inexistente", () => {
    it("a segunda decisão devolve ja-decidida e a primeira permanece (inclusive a oposta)", async () => {
      const id = await semear();
      await decidirProposta(admin, corpo(id, "aprovada"), { porta: comAdmin });
      const tarefas = await contar(TAREFA);
      for (const decisao of ["aprovada", "recusada"]) {
        const r = await decidirProposta(admin, corpo(id, decisao, "Outro motivo genérico."), {
          porta: comAdmin,
        });
        expect(r).toEqual({ ok: false, motivo: "ja-decidida" });
      }
      const d = await dono.query(`select decisao, motivo from ${DECISAO} where proposta_id = $1`, [
        id,
      ]);
      expect(d.rows).toEqual([{ decisao: "aprovada", motivo: MOTIVO }]);
      expect(await contar(TAREFA)).toBe(tarefas);
    });

    it("Proposta inexistente devolve inexistente", async () => {
      const antes = await contar(DECISAO);
      const r = await decidirProposta(admin, corpo(randomUUID(), "aprovada"), { porta: comAdmin });
      expect(r).toEqual({ ok: false, motivo: "inexistente" });
      expect(await contar(DECISAO)).toBe(antes);
    });
  });

  describe("sem segundo fator: nada é gravado", () => {
    const casos: CasoDeSessao[] = [
      "admin-sem-segundo-fator",
      "estudante",
      "geracao-antiga",
      "sessao-vencida",
    ];
    for (const caso of casos) {
      it(`${caso} devolve segundo-fator`, async () => {
        const id = await semear();
        const r = await decidirProposta(sessoes[caso].sessaoId, corpo(id, "aprovada"), {
          porta: comAdmin,
        });
        expect(r).toEqual({ ok: false, motivo: "segundo-fator" });
        expect(await contar(`${DECISAO} where proposta_id = '${id}'`)).toBe(0);
        expect(await contar(`${TAREFA} where proposta_id = '${id}'`)).toBe(0);
      });
    }

    it("id de sessão inexistente devolve segundo-fator", async () => {
      const id = await semear();
      const r = await decidirProposta(randomUUID(), corpo(id, "aprovada"), { porta: comAdmin });
      expect(r).toEqual({ ok: false, motivo: "segundo-fator" });
    });

    it("controle positivo: a mesma Proposta, com o Admin certo, é decidida", async () => {
      const id = await semear();
      const r = await decidirProposta(admin, corpo(id, "aprovada"), { porta: comAdmin });
      expect(r.ok).toBe(true);
    });
  });

  describe("entrada inválida não chega ao banco", () => {
    const ID = randomUUID();
    const invalidos: [string, unknown][] = [
      ["motivo de 2 caracteres", { propostaId: ID, decisao: "aprovada", motivo: "ab" }],
      [
        "motivo de 1.001 caracteres",
        { propostaId: ID, decisao: "aprovada", motivo: "a".repeat(1001) },
      ],
      ["decisão desconhecida", { propostaId: ID, decisao: "talvez", motivo: MOTIVO }],
      ["propostaId que não é uuid", { propostaId: "123", decisao: "aprovada", motivo: MOTIVO }],
      ["chave extra", { propostaId: ID, decisao: "aprovada", motivo: MOTIVO, extra: 1 }],
      ["motivo que não é texto", { propostaId: ID, decisao: "aprovada", motivo: 12345 }],
      ["corpo nulo", null],
    ];
    for (const [nome, bruto] of invalidos) {
      it(`${nome}: invalida, e a porta nunca é chamada`, async () => {
        const porta = vi.fn(comAdmin) as unknown as typeof comAdmin;
        const r = await decidirProposta(admin, bruto, { porta });
        expect(r).toEqual({ ok: false, motivo: "invalida" });
        expect(porta).not.toHaveBeenCalled();
      });
    }

    it("o limite de 1.000 caracteres vale (controle positivo da borda)", async () => {
      const id = await semear();
      const r = await decidirProposta(admin, corpo(id, "recusada", "a".repeat(1000)), {
        porta: comAdmin,
      });
      expect(r.ok).toBe(true);
    });
  });

  describe("o erro do banco vira resultado tipado e o motivo nunca vaza", () => {
    it("erro inesperado devolve falha; nem o resultado nem console.error carregam o motivo", async () => {
      const espia = vi.spyOn(console, "error").mockImplementation(() => {});
      const porta = (async () => {
        throw Object.assign(new Error(`falha com ${CANARIO}`), {
          code: "XX000",
          query: CANARIO,
          params: [CANARIO],
        });
      }) as unknown as typeof comAdmin;
      const r = await decidirProposta(admin, corpo(randomUUID(), "aprovada", CANARIO), { porta });
      expect(r).toEqual({ ok: false, motivo: "falha" });
      expect(espia).toHaveBeenCalledTimes(1);
      const saida = JSON.stringify(espia.mock.calls);
      expect(saida).toContain("proposta-decidir");
      expect(vazou(saida, CANARIO)).toBe(false);
      expect(vazou(JSON.stringify(r), CANARIO)).toBe(false);
    });

    it("nenhum resultado de recusa carrega o motivo digitado", async () => {
      const id = await semear();
      await decidirProposta(admin, corpo(id, "recusada", CANARIO), { porta: comAdmin });
      const repetida = await decidirProposta(admin, corpo(id, "recusada", CANARIO), {
        porta: comAdmin,
      });
      expect(vazou(JSON.stringify(repetida), CANARIO)).toBe(false);
    });

    it("falha de chave estrangeira (23503) devolve inexistente", async () => {
      const porta = (async () => {
        throw new ErroDeBanco("23503", "decisao_de_proposta_de_fonte_proposta_id_fkey");
      }) as unknown as typeof comAdmin;
      const r = await decidirProposta(admin, corpo(randomUUID(), "aprovada"), { porta });
      expect(r).toEqual({ ok: false, motivo: "inexistente" });
    });
  });

  describe("traduzirErroDeDecisao (pura)", () => {
    const como = (code: string) => traduzirErroDeDecisao(new ErroDeBanco(code));
    it("traduz cada código da função", () => {
      expect(como("42501")).toBe("segundo-fator");
      expect(como("22023")).toBe("invalida");
      expect(como("40001")).toBe("ja-decidida");
      expect(como("P0002")).toBe("inexistente");
      expect(como("23503")).toBe("inexistente");
    });
    it("lê o código também de um erro do driver e da causa dele", () => {
      expect(traduzirErroDeDecisao(Object.assign(new Error("x"), { code: "40001" }))).toBe(
        "ja-decidida",
      );
      expect(
        traduzirErroDeDecisao(
          Object.assign(new Error("x"), {
            cause: Object.assign(new Error("y"), { code: "42501" }),
          }),
        ),
      ).toBe("segundo-fator");
    });
    it("código desconhecido, não-erro e causa circular viram falha, sem lançar", () => {
      expect(como("XX000")).toBe("falha");
      expect(traduzirErroDeDecisao("texto")).toBe("falha");
      expect(traduzirErroDeDecisao(null)).toBe("falha");
      const a: { cause?: unknown } = {};
      a.cause = a;
      expect(traduzirErroDeDecisao(a)).toBe("falha");
    });
  });
});
