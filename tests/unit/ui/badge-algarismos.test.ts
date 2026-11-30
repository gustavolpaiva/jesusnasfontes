import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { SeloGrau } from "@/components/acervo/selo-grau";
import { SeloNivel } from "@/components/acervo/selo-nivel";
import { Badge } from "@/components/ui/badge";

// Peça `inline-flex gap-1`: cada filho DIRETO vira um item do flex e o `gap` entra entre eles. `Algarismos` parte
// "30/11/2026" em "30", "/", "11"…; sem juntá-los num só elemento, a data saía "30 / 11 / 2026" (e, em 320 px, quebrava
// por pedaço). O que se mede aqui é a MARCAÇÃO: quantos itens o flex enxerga.

/** O miolo da peça (sem a tag de abertura e a de fechamento) e a lista dos seus filhos diretos: "texto" ou a tag. */
function filhosDiretos(marcacao: string): string[] {
  const miolo = marcacao.slice(marcacao.indexOf(">") + 1, marcacao.lastIndexOf("</"));
  const itens: string[] = [];
  let fundo = 0;
  let texto = "";
  for (const m of miolo.matchAll(/<(\/?)([a-z0-9]+)[^>]*>|([^<]+)/g)) {
    if (m[3] !== undefined) {
      if (fundo === 0) texto += m[3];
      continue;
    }
    if (m[1] === "/") {
      fundo -= 1;
      continue;
    }
    if (fundo === 0) {
      if (texto) itens.push("texto");
      texto = "";
      itens.push(m[2] ?? "");
    }
    fundo += 1;
  }
  if (texto) itens.push("texto");
  return itens;
}

const icone = () => createElement("svg", { "data-icone": "1" });

describe("Badge: texto com algarismos é UM item do flex", () => {
  it("'Revisada em 30/11/2026' ao lado do ícone vira dois itens: o ícone e uma peça de texto", () => {
    const marcacao = renderToStaticMarkup(
      createElement(Badge, null, icone(), "Revisada em ", "30/11/2026"),
    );
    expect(filhosDiretos(marcacao)).toEqual(["svg", "span"]);
    expect(marcacao).toContain(
      '<span data-slot="texto-da-peca">Revisada em <span class="algarismos">30</span>/<span class="algarismos">11</span>/<span class="algarismos">2026</span></span>',
    );
  });

  it("sem ícone, o texto com data é um item só (nenhum `gap` dentro da data)", () => {
    const marcacao = renderToStaticMarkup(createElement(Badge, null, "Revisada em 30/11/2026"));
    expect(filhosDiretos(marcacao)).toEqual(["span"]);
  });

  it("texto sem algarismo continua um item só, e o ícone depois do texto também fica de fora dele", () => {
    expect(filhosDiretos(renderToStaticMarkup(createElement(Badge, null, "Aceito")))).toEqual([
      "span",
    ]);
    expect(
      filhosDiretos(renderToStaticMarkup(createElement(Badge, null, "Aceito em 5/1", icone()))),
    ).toEqual(["span", "svg"]);
  });

  it("os selos de Nível e de Grau, também inline-flex com gap, não partem o texto", () => {
    expect(
      filhosDiretos(renderToStaticMarkup(createElement(SeloNivel, { nivel: "primaria" }))),
    ).toEqual(["span"]);
    expect(
      filhosDiretos(renderToStaticMarkup(createElement(SeloGrau, { grau: "consenso" }))),
    ).toEqual(["span", "span"]); // os pontos do Grau + o texto
  });
});
