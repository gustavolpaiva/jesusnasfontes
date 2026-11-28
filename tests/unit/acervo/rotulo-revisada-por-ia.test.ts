import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { RotuloRevisadaPorIa } from "@/components/acervo/rotulo-revisada-por-ia";
import { SeloGrau } from "@/components/acervo/selo-grau";
import {
  AVISO_EDICAO_E_PAGINAS,
  FRASE_DO_RESUMO_DE_IA,
  ROTULO_REVISADA_POR_IA,
} from "@/modules/acervo/rotulo-revisada-por-ia";

// O rótulo do que foi proposto e revisado por IA e publicado sem conferência humana (D-25): o texto é exato, mora em UMA
// constante e nunca se confunde com a palavra "verificada".

const SRC = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "src");
const TEXTO_EXATO = "Proposto e revisado por IA (dois modelos), não conferido no livro";

function arquivos(pasta: string): string[] {
  return readdirSync(pasta).flatMap((nome) => {
    const caminho = join(pasta, nome);
    return statSync(caminho).isDirectory() ? arquivos(caminho) : [caminho];
  });
}

describe("rótulo de revisada por IA", () => {
  it("o texto é exatamente o decidido", () => {
    expect(ROTULO_REVISADA_POR_IA).toBe(TEXTO_EXATO);
    // O aviso diz que a edição e as páginas não foram conferidas.
    expect(AVISO_EDICAO_E_PAGINAS).toMatch(/edição/);
    expect(AVISO_EDICAO_E_PAGINAS).toMatch(/páginas/);
    expect(AVISO_EDICAO_E_PAGINAS).toMatch(/não foram conferidas/);
    // A frase do resumo traz o rótulo exato.
    expect(FRASE_DO_RESUMO_DE_IA).toContain(TEXTO_EXATO);
  });

  it("a definição existe uma só vez em src (os demais arquivos importam a constante)", () => {
    const comOTexto = arquivos(SRC).filter((c) => readFileSync(c, "utf8").includes(TEXTO_EXATO));
    expect(comOTexto.map((c) => c.slice(SRC.length + 1))).toEqual([
      join("modules", "acervo", "rotulo-revisada-por-ia.ts"),
    ]);
    // Controle negativo: o detector enxerga um arquivo que tenha o texto (a si mesmo, ao ler o próprio teste).
    expect(readFileSync(fileURLToPath(import.meta.url), "utf8").includes(TEXTO_EXATO)).toBe(true);
  });

  it("o componente mostra o rótulo exato, o aviso só quando pedido, e nunca a palavra 'verificada'", () => {
    const sem = renderToStaticMarkup(createElement(RotuloRevisadaPorIa));
    expect(sem).toContain(TEXTO_EXATO);
    expect(sem).not.toContain("aviso-edicao-e-paginas");
    expect(sem.toLowerCase()).not.toContain("verificad");
    // Só `span`: o rótulo vive dentro de um parágrafo (HTML inválido vira erro de hidratação).
    expect(sem).not.toMatch(/<(p|div|ul|li)[ >]/);
    const com = renderToStaticMarkup(createElement(RotuloRevisadaPorIa, { aviso: true }));
    expect(com).toContain(TEXTO_EXATO);
    expect(com).toContain("aviso-edicao-e-paginas");
    expect(com.toLowerCase()).not.toContain("verificad");
    // Contorno tracejado (gramática de "ainda não confirmado"), nunca o ícone de check.
    expect(com).toContain("border-dashed");
    expect(com).not.toContain("lucide-check");
  });

  it("o selo de Grau proposto por IA tem contorno tracejado; o aprovado, não (controle)", () => {
    const ia = renderToStaticMarkup(createElement(SeloGrau, { grau: "consenso", ia: true }));
    const humano = renderToStaticMarkup(createElement(SeloGrau, { grau: "consenso" }));
    expect(ia).toContain('data-origem="ia"');
    expect(ia).toContain("border-dashed");
    expect(humano).toContain('data-origem="humano"');
    expect(humano).not.toContain("border-dashed");
  });
});
