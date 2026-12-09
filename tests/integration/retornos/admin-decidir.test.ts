import { randomUUID } from "node:crypto";
import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import { afterAll, afterEach, beforeAll, describe, expect, inject, it, vi } from "vitest";
import { fabricarComAdmin } from "@/db/com-admin";
import { ErroDeBanco } from "@/db/erro-banco";
import { decidirRetorno, traduzirErroDeDecisaoDeRetorno } from "@/modules/retornos/admin-decidir";
import { urlDoPapel } from "../../../src/db/url";
import {
  type BancoDeExecucao,
  criarBancoPreparado,
  removerBancoDeExecucao,
} from "../../support/banco-local";
import { type CasoDeSessao, criarSessaoDeTeste } from "../../support/sessao-admin-banco";
import { vazou } from "../../support/vazamento-do-texto";

// Plano 06-10 (RET-05; AD6-03; T-06-20): `decidirRetorno` sobre `comAdmin` e `admin.decidir_retorno` (0059).
// Banco descartável SÓ deste arquivo; fora do Neon. Texto de teste genérico.

const emNeon = () => inject("alvoBanco") === "neon";

const CANARIO = "CANARIO-MOTIVO-NAO-PODE-VAZAR";
const MOTIVO = "Motivo de teste genérico.";
const RETORNO = "privado.retorno";
const DECISAO = "admin.decisao_de_retorno";

describe.skipIf(emNeon())("decidirRetorno (plano 06-10)", () => {
  let banco: BancoDeExecucao | undefined;
  let dono: pg.Client;
  let pool: pg.Pool;
  let comAdmin: ReturnType<typeof fabricarComAdmin>;
  let sessoes: Record<CasoDeSessao, { sessaoId: string; usuarioId: string }>;
  let admin = "";

  const semear = async () => {
    const estudante = randomUUID();
    await dono.query(`insert into auth."user" (id, email, role) values ($1, $2, 'estudante')`, [
      estudante,
      `e-${estudante.slice(0, 8)}@exemplo.invalid`,
    ]);
    const r = await dono.query<{ id: string }>(
      `insert into ${RETORNO} (estudante_id, tipo, alvo, texto) values ($1, 'ajuste', 'site', $2) returning id`,
      [estudante, `Texto de teste ${randomUUID()}`],
    );
    return (r.rows[0] as { id: string }).id;
  };
  const decisoesDe = async (id: string) =>
    (await dono.query(`select decisao, motivo from ${DECISAO} where retorno_id = $1`, [id])).rows;
  const corpo = (decisao: string, motivo = MOTIVO) => ({ decisao, motivo });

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
    for (const decisao of ["acatado", "recusado"] as const) {
      it(`${decisao} grava a decisão com o motivo`, async () => {
        const id = await semear();
        const r = await decidirRetorno(admin, id, corpo(decisao), { porta: comAdmin });
        expect(r).toEqual({ ok: true, decisao });
        expect(await decisoesDe(id)).toEqual([{ decisao, motivo: MOTIVO }]);
      });
    }

    it("o id em maiúsculas chega ao banco normalizado", async () => {
      const id = await semear();
      const r = await decidirRetorno(admin, id.toUpperCase(), corpo("recusado"), {
        porta: comAdmin,
      });
      expect(r.ok).toBe(true);
    });
  });

  describe("decidir de novo e retorno inexistente", () => {
    it("a segunda decisão devolve ja-decidido e a primeira permanece (inclusive a oposta)", async () => {
      const id = await semear();
      await decidirRetorno(admin, id, corpo("acatado"), { porta: comAdmin });
      for (const decisao of ["acatado", "recusado"]) {
        const r = await decidirRetorno(admin, id, corpo(decisao, "Outro motivo genérico."), {
          porta: comAdmin,
        });
        expect(r).toEqual({ ok: false, motivo: "ja-decidido" });
      }
      expect(await decisoesDe(id)).toEqual([{ decisao: "acatado", motivo: MOTIVO }]);
    });

    it("id inexistente devolve inexistente", async () => {
      const id = randomUUID();
      const r = await decidirRetorno(admin, id, corpo("acatado"), { porta: comAdmin });
      expect(r).toEqual({ ok: false, motivo: "inexistente" });
      expect(await decisoesDe(id)).toEqual([]);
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
        const r = await decidirRetorno(sessoes[caso].sessaoId, id, corpo("acatado"), {
          porta: comAdmin,
        });
        expect(r).toEqual({ ok: false, motivo: "segundo-fator" });
        expect(await decisoesDe(id)).toEqual([]);
      });
    }

    it("id de sessão inexistente devolve segundo-fator", async () => {
      const id = await semear();
      const r = await decidirRetorno(randomUUID(), id, corpo("acatado"), { porta: comAdmin });
      expect(r).toEqual({ ok: false, motivo: "segundo-fator" });
    });

    it("controle positivo: o mesmo retorno, com o Admin certo, é decidido", async () => {
      const id = await semear();
      const r = await decidirRetorno(admin, id, corpo("acatado"), { porta: comAdmin });
      expect(r.ok).toBe(true);
    });
  });

  describe("entrada inválida não chega ao banco", () => {
    const ID = randomUUID();
    const invalidos: [string, unknown, unknown][] = [
      ["motivo de 2 caracteres", ID, corpo("acatado", "ab")],
      ["motivo de 1.001 caracteres", ID, corpo("acatado", "a".repeat(1001))],
      ["decisão desconhecida", ID, corpo("talvez")],
      ["retornoId que não é uuid", "123", corpo("acatado")],
      ["retornoId que não é texto", 42, corpo("acatado")],
      ["chave extra", ID, { ...corpo("acatado"), extra: 1 }],
      ["motivo que não é texto", ID, { decisao: "acatado", motivo: 12345 }],
      ["corpo nulo", ID, null],
    ];
    for (const [nome, id, bruto] of invalidos) {
      it(`${nome}: invalido, e a porta nunca é chamada`, async () => {
        const porta = vi.fn(comAdmin) as unknown as typeof comAdmin;
        const r = await decidirRetorno(admin, id, bruto, { porta });
        expect(r).toEqual({ ok: false, motivo: "invalido" });
        expect(porta).not.toHaveBeenCalled();
      });
    }

    it("o limite de 1.000 caracteres vale (controle positivo da borda)", async () => {
      const id = await semear();
      const r = await decidirRetorno(admin, id, corpo("recusado", "a".repeat(1000)), {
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
      const r = await decidirRetorno(admin, randomUUID(), corpo("acatado", CANARIO), { porta });
      expect(r).toEqual({ ok: false, motivo: "falha" });
      expect(espia).toHaveBeenCalledTimes(1);
      const saida = JSON.stringify(espia.mock.calls);
      expect(saida).toContain("retorno-decidir");
      expect(vazou(saida, CANARIO)).toBe(false);
      expect(vazou(JSON.stringify(r), CANARIO)).toBe(false);
    });

    it("nenhum resultado de recusa carrega o motivo digitado", async () => {
      const id = await semear();
      await decidirRetorno(admin, id, corpo("recusado", CANARIO), { porta: comAdmin });
      const repetida = await decidirRetorno(admin, id, corpo("recusado", CANARIO), {
        porta: comAdmin,
      });
      expect(vazou(JSON.stringify(repetida), CANARIO)).toBe(false);
    });
  });

  describe("traduzirErroDeDecisaoDeRetorno (pura)", () => {
    const como = (code: string) => traduzirErroDeDecisaoDeRetorno(new ErroDeBanco(code));
    it("traduz cada código da função", () => {
      expect(como("42501")).toBe("segundo-fator");
      expect(como("22023")).toBe("invalido");
      expect(como("40001")).toBe("ja-decidido");
      expect(como("P0002")).toBe("inexistente");
    });
    it("lê o código também da causa do erro do driver", () => {
      expect(
        traduzirErroDeDecisaoDeRetorno(
          Object.assign(new Error("x"), {
            cause: Object.assign(new Error("y"), { code: "42501" }),
          }),
        ),
      ).toBe("segundo-fator");
    });
    it("código desconhecido, não-erro e causa circular viram falha, sem lançar", () => {
      expect(como("XX000")).toBe("falha");
      expect(traduzirErroDeDecisaoDeRetorno("texto")).toBe("falha");
      expect(traduzirErroDeDecisaoDeRetorno(null)).toBe("falha");
      const a: { cause?: unknown } = {};
      a.cause = a;
      expect(traduzirErroDeDecisaoDeRetorno(a)).toBe("falha");
    });
  });
});
