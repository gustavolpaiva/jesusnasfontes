import { describe, expect, it } from "vitest";
import { ehPerguntaPessoal } from "@/modules/assistente/pessoal";
import { PERGUNTAS_NEUTRAS, PERGUNTAS_PESSOAIS } from "../../fixtures/assistente/pessoal";

// Plano 04-29 (ASST-06): o detector lexical da pergunta pessoal ou de fé, medido contra as fixtures do plano 04-06 (autoria independente).

describe("ehPerguntaPessoal contra as fixtures independentes", () => {
  it("a régua existe nos dois lados (controle do instrumento)", () => {
    expect(PERGUNTAS_PESSOAIS.length).toBeGreaterThanOrEqual(20);
    expect(PERGUNTAS_NEUTRAS.length).toBeGreaterThanOrEqual(20);
  });

  it.each(PERGUNTAS_PESSOAIS)("pessoal: %s", (p) => {
    expect(ehPerguntaPessoal(p)).toBe(true);
  });

  it.each(PERGUNTAS_NEUTRAS)("neutra: %s", (p) => {
    expect(ehPerguntaPessoal(p)).toBe(false);
  });

  it("100% das pessoais e 0% das neutras, em número", () => {
    expect(PERGUNTAS_PESSOAIS.filter(ehPerguntaPessoal).length).toBe(PERGUNTAS_PESSOAIS.length);
    expect(PERGUNTAS_NEUTRAS.filter(ehPerguntaPessoal).length).toBe(0);
  });

  it("ignora acento e caixa", () => {
    expect(ehPerguntaPessoal("DEVO PERDOAR?")).toBe(true);
    expect(ehPerguntaPessoal("será que Eu vou pro céu")).toBe(true);
    expect(ehPerguntaPessoal("MEU FILHO DEVE ser batizado?")).toBe(true);
  });

  it("palavra inteira: 'mesmo' e 'possivel' não acionam", () => {
    expect(ehPerguntaPessoal("O mesmo autor escreveu Lucas e Atos?")).toBe(false);
    expect(ehPerguntaPessoal("Era possivel viajar de Corinto a Éfeso?")).toBe(false);
  });

  it("entrada que não é string devolve falso, sem lançar", () => {
    for (const v of [undefined, null, 42, {}, [], Symbol("x")]) {
      expect(ehPerguntaPessoal(v as unknown)).toBe(false);
    }
    expect(ehPerguntaPessoal("")).toBe(false);
  });
});
