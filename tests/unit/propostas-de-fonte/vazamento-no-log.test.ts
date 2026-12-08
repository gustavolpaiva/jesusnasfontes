import { describe, expect, it } from "vitest";
import { vazaEm } from "../../support/captura-logs";

// Instrumento (plano 05-33a, Codex MEDIA instrumentos r2): o detector de vazamento em log cobre caixa, codificação e normalização,
// e CADA forma tem controle positivo (o detector acusa o sintético) e negativo (não acusa o limpo).
const marca = "perguntaoferta Çãoabcdef";

describe("vazaEm", () => {
  it("não acusa texto limpo", () => {
    expect(vazaEm("GET /assistente 200 sem nada de especial", marca)).toBe(false);
  });
  it.each([
    ["literal", `x ${marca} y`],
    ["caixa trocada", `x ${marca.toUpperCase()} y`],
    ["codificada em maiúsculas", `GET /?q=${encodeURIComponent(marca).toUpperCase()}`],
    ["codificada em minúsculas", `GET /?q=${encodeURIComponent(marca).toLowerCase()}`],
    ["normalizada (sem acento nem pontuação)", "x perguntaoferta-caoabcdef y"],
  ])("acusa a forma %s", (_nome, texto) => {
    expect(vazaEm(texto, marca)).toBe(true);
  });
  it("marca curta demais é erro, nunca 'não achou'", () => {
    expect(() => vazaEm("qualquer", "curta")).toThrow(/curta/);
  });
  it("texto com % solto não derruba o detector", () => {
    expect(vazaEm(`100% ${marca}`, marca)).toBe(true);
    expect(vazaEm("100% limpo", marca)).toBe(false);
  });
});
