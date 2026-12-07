import { describe, expect, it } from "vitest";
import { decidirCredito, FRACAO_DE_PARADA, tetoDeReserva } from "@/modules/assistente/credito";

// Plano 04-30 (ASST-10, AD-11): a regra pura da parada a 90%. O crédito da camada gratuita é o dia da Cloudflare (reinicia às 00:00 UTC);
// havendo crédito mensal, ele vale também. Fechado por padrão (D-26): limite nulo, zero, negativo ou ilegível para o pedido. Todo valor é sintético.

const AGORA = new Date("2026-12-03T17:00:00.000Z");
const base = {
  usadoDia: 0,
  limiteDia: 10_000,
  usadoMes: 0,
  creditoMes: null,
  estimativa: 150,
  agora: AGORA,
};

describe("decidirCredito (ASST-10)", () => {
  it("a fração de parada é 90%", () => {
    expect(FRACAO_DE_PARADA).toBe(0.9);
  });

  it("controle positivo: com folga o pedido passa", () => {
    expect(decidirCredito(base)).toEqual({ estado: "ok" });
    expect(decidirCredito({ ...base, usadoDia: 8_000 })).toEqual({ estado: "ok" });
  });

  it("a borda de 90% EXATA cai em perto_do_fim; um neuron antes passa", () => {
    // 8.850 + 150 = 9.000 = 90% de 10.000
    expect(decidirCredito({ ...base, usadoDia: 8_850 })).toEqual({
      estado: "perto_do_fim",
      voltaEm: new Date("2026-12-04T00:00:00.000Z"),
    });
    expect(decidirCredito({ ...base, usadoDia: 8_849 })).toEqual({ estado: "ok" });
  });

  it("o caso do plano: 8.900 de 10.000 com estimativa 150 para e avisa", () => {
    expect(decidirCredito({ ...base, usadoDia: 8_900 }).estado).toBe("perto_do_fim");
  });

  it("a hora de volta do dia é a PRÓXIMA 00:00 UTC, estritamente depois de agora (em ponto vale a do dia seguinte)", () => {
    const r = decidirCredito({
      ...base,
      usadoDia: 9_999,
      agora: new Date("2026-12-04T00:00:00.000Z"),
    });
    expect(r).toEqual({ estado: "perto_do_fim", voltaEm: new Date("2026-12-05T00:00:00.000Z") });
    const r2 = decidirCredito({
      ...base,
      usadoDia: 9_999,
      agora: new Date("2026-12-03T23:59:59.999Z"),
    });
    expect(r2).toEqual({ estado: "perto_do_fim", voltaEm: new Date("2026-12-04T00:00:00.000Z") });
  });

  it("limite do dia nulo, zero, negativo ou ilegível é perto_do_fim (fechado por padrão)", () => {
    for (const limiteDia of [null, undefined, 0, -1, Number.NaN, Number.POSITIVE_INFINITY, 1.5]) {
      const r = decidirCredito({ ...base, limiteDia: limiteDia as number });
      expect(r.estado, String(limiteDia)).toBe("perto_do_fim");
    }
  });

  it("uso ou estimativa ilegível (NaN, negativo, infinito) é perto_do_fim: nunca passa por dúvida", () => {
    for (const campo of ["usadoDia", "estimativa"] as const) {
      for (const v of [Number.NaN, -1, Number.POSITIVE_INFINITY]) {
        expect(decidirCredito({ ...base, [campo]: v }).estado, `${campo}=${v}`).toBe(
          "perto_do_fim",
        );
      }
    }
  });

  it("crédito mensal: passa abaixo de 90%, para na borda e a volta do mês é nula", () => {
    const comMes = { ...base, creditoMes: 100_000 };
    expect(decidirCredito({ ...comMes, usadoMes: 50_000 })).toEqual({ estado: "ok" });
    expect(decidirCredito({ ...comMes, usadoMes: 89_849 })).toEqual({ estado: "ok" });
    expect(decidirCredito({ ...comMes, usadoMes: 89_850 })).toEqual({
      estado: "perto_do_fim",
      voltaEm: null,
    });
  });

  it("dia e mês juntos: o mês vence (a volta não é amanhã)", () => {
    const r = decidirCredito({ ...base, creditoMes: 100_000, usadoDia: 9_999, usadoMes: 95_000 });
    expect(r).toEqual({ estado: "perto_do_fim", voltaEm: null });
  });

  it("crédito mensal zero, negativo ou ilegível é perto_do_fim; só `null` significa sem crédito mensal", () => {
    for (const creditoMes of [0, -5, Number.NaN, 2.5]) {
      expect(decidirCredito({ ...base, creditoMes }).estado, String(creditoMes)).toBe(
        "perto_do_fim",
      );
    }
    expect(decidirCredito({ ...base, creditoMes: null }).estado).toBe("ok");
  });

  it("o uso do mês ilegível, havendo crédito mensal, é perto_do_fim", () => {
    expect(decidirCredito({ ...base, creditoMes: 100_000, usadoMes: Number.NaN }).estado).toBe(
      "perto_do_fim",
    );
  });

  it("instante inválido nunca vira hora de volta inventada: perto_do_fim com volta nula", () => {
    const r = decidirCredito({ ...base, usadoDia: 9_999, agora: new Date("invalida") });
    expect(r).toEqual({ estado: "perto_do_fim", voltaEm: null });
  });

  it("números grandes não perdem a borda (aritmética inteira, sem 0,9 em ponto flutuante)", () => {
    const limiteDia = 9_007_199_254_740_000;
    const r = decidirCredito({ ...base, limiteDia, usadoDia: 8_106_479_329_266_000 - 150 });
    expect(r.estado).toBe("perto_do_fim");
  });

  describe("tetoDeReserva: o limite que a reserva atômica recebe (pós-Codex)", () => {
    it("é o maior total ESTRITAMENTE abaixo de 90%", () => {
      expect(tetoDeReserva(10_000)).toBe(8_999);
      expect(tetoDeReserva(10)).toBe(8);
      expect(tetoDeReserva(1)).toBe(0);
      expect(tetoDeReserva(100_000)).toBe(89_999);
    });
    it("limite nulo, zero, negativo, fracionário ou ilegível: 0 (nada passa)", () => {
      for (const v of [null, undefined, 0, -3, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
        expect(tetoDeReserva(v as number), String(v)).toBe(0);
      }
    });
    it("é o complemento exato de decidirCredito: o teto passa e um a mais para, para qualquer limite", () => {
      for (const limiteDia of [2, 7, 10, 99, 100, 10_000, 9_007_199_254_740_000]) {
        const teto = tetoDeReserva(limiteDia);
        const mais = (usado: number) =>
          decidirCredito({ ...base, limiteDia, usadoDia: usado, estimativa: 0 }).estado;
        if (teto > 0) expect(mais(teto), `L=${limiteDia} no teto`).toBe("ok");
        expect(mais(teto + 1), `L=${limiteDia} acima`).toBe("perto_do_fim");
      }
    });
  });
});
