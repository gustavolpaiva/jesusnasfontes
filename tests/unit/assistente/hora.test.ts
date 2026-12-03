import { describe, expect, it } from "vitest";
import { formatarVoltaEmBrasilia, horaDeVoltaEmBrasilia } from "@/modules/assistente/hora";

// A hora de volta em horário de Brasília (plano 04-18a, ASST-09, ASST-10; T-04-128; UI-SPEC "Hora de volta"): toda hora que chega ao
// Estudante sai em horário de São Paulo, por `Intl.DateTimeFormat` com `America/Sao_Paulo` — NUNCA por deslocamento fixo de três
// horas — e nenhum resultado carrega "UTC" nem "Z" (o Estudante não lê relógio de servidor). Entrada inválida devolve `null`: a
// tela omite a hora em vez de errar. O dia do provedor vira à meia-noite UTC, que são 21:00 do dia anterior em Brasília.

describe("formatarVoltaEmBrasilia", () => {
  it("00:00 UTC aparece como 21:00 do dia anterior em São Paulo (o dia do provedor)", () => {
    expect(formatarVoltaEmBrasilia("2026-12-04T00:00:00Z")).toBe("21:00 de 03/12");
  });

  it("um instante do dia seguinte produz o dia seguinte", () => {
    expect(formatarVoltaEmBrasilia("2026-12-05T00:00:00Z")).toBe("21:00 de 04/12");
  });

  it("a meia-noite de São Paulo (03:00Z) aparece como 00:00 do próprio dia (o dia do Estudante)", () => {
    expect(formatarVoltaEmBrasilia("2026-12-04T03:00:00Z")).toBe("00:00 de 04/12");
  });

  it("o formato é sempre 'HH:mm de dd/MM', com hora e dia de dois dígitos", () => {
    expect(formatarVoltaEmBrasilia("2026-12-04T21:37:11Z")).toMatch(
      /^\d{2}:\d{2} de \d{2}\/\d{2}$/,
    );
    expect(formatarVoltaEmBrasilia("2026-12-04T21:37:11Z")).toBe("18:37 de 04/12");
  });

  it("nenhum resultado contém 'UTC' nem 'Z' (não importa o instante)", () => {
    for (const iso of [
      "2026-12-04T00:00:00Z",
      "2026-12-04T03:00:00Z",
      "2026-12-04T21:37:11Z",
      "2027-01-01T00:00:00Z",
      "2026-06-15T12:00:00Z",
    ]) {
      const texto = formatarVoltaEmBrasilia(iso);
      expect(texto, iso).not.toBeNull();
      expect(texto, iso).not.toMatch(/UTC|Z/);
    }
  });

  it("entrada inválida devolve null: a tela omite a hora em vez de errar", () => {
    expect(formatarVoltaEmBrasilia("não é um instante")).toBeNull();
    expect(formatarVoltaEmBrasilia("")).toBeNull();
    expect(formatarVoltaEmBrasilia("   ")).toBeNull();
    expect(formatarVoltaEmBrasilia("2026-02-30T00:00:00Z")).toBeNull();
    expect(formatarVoltaEmBrasilia("2026-12-04")).toBeNull();
    expect(formatarVoltaEmBrasilia(42 as unknown as string)).toBeNull();
    expect(formatarVoltaEmBrasilia(null as unknown as string)).toBeNull();
  });
});

describe("horaDeVoltaEmBrasilia", () => {
  it("só a hora, em São Paulo: 00:00 UTC vira 21:00 do dia anterior", () => {
    expect(horaDeVoltaEmBrasilia("2026-12-04T00:00:00Z")).toBe("21:00");
  });

  it("a meia-noite de São Paulo vira 00:00 (a volta da cota do Estudante)", () => {
    expect(horaDeVoltaEmBrasilia("2026-12-04T03:00:00Z")).toBe("00:00");
  });

  it("nenhum resultado contém 'UTC' nem 'Z'", () => {
    for (const iso of ["2026-12-04T00:00:00Z", "2026-12-04T09:05:00Z"]) {
      const texto = horaDeVoltaEmBrasilia(iso);
      expect(texto, iso).not.toBeNull();
      expect(texto, iso).toMatch(/^\d{2}:\d{2}$/);
    }
  });

  it("entrada inválida devolve null", () => {
    expect(horaDeVoltaEmBrasilia("não é um instante")).toBeNull();
    expect(horaDeVoltaEmBrasilia("")).toBeNull();
    expect(horaDeVoltaEmBrasilia("2026-02-30T00:00:00Z")).toBeNull();
  });
});
