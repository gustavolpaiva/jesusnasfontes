import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// A página Contribuir não cria superfície de entrada: só liga a telas que já existem (e já validam o endereço).
const FONTE = readFileSync(
  join(__dirname, "..", "..", "..", "src", "app", "(estudante)", "contribuir", "page.tsx"),
  "utf8",
);

describe("página Contribuir: sem superfície nova", () => {
  it("não injeta HTML, não tem campo, formulário nem ação de servidor, e não busca endereço", () => {
    expect(FONTE).not.toMatch(/dangerouslySetInnerHTML/);
    expect(FONTE).not.toMatch(/<(input|form|textarea)\b/i);
    expect(FONTE).not.toMatch(/type=["']file["']/);
    expect(FONTE).not.toMatch(/["']use server["']/);
    expect(FONTE).not.toMatch(/\bfetch\(/);
  });

  it("liga exatamente às quatro telas existentes", () => {
    const destinos = [...FONTE.matchAll(/href="([^"]+)"/g)].map((m) => m[1]);
    expect(destinos).toEqual([
      "/acervo/propor",
      "/acervo/propostas",
      "/retornos/enviar",
      "/retornos",
    ]);
  });
});
