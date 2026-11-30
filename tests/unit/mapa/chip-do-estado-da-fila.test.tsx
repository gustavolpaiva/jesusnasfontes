import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { ChipDoEstado } from "@/components/mapa/item-da-fila";
import type { ItemDaFila } from "@/modules/mapa/consultas-revisao";

// O módulo da fila importa a consulta do banco, que é `server-only`: aqui só se renderiza o chip.
vi.mock("server-only", () => ({}));

// Defeito da conferência visual do plano 48 (30/11/2026): o chip é um flex com `gap-1`, e a data soltava cada pedaço ("30", "/", "11",
// "/", "2026") como um item próprio. Resultado: "30 / 11 / 2026" em 1280 px e uma data quebrada caractere por caractere em 320 px.
// A frase do estado tem de ser UM item só, com a data contígua no texto.

function chip(estado: ItemDaFila["estado"]): string {
  const item = { estado, revisadoEm: new Date("2026-11-30T15:00:00Z") } as unknown as ItemDaFila;
  return renderToStaticMarkup(createElement(ChipDoEstado, { item }));
}

const SEM_TAGS = (html: string) => html.replace(/<[^>]*>/g, "");

describe("chip de estado da fila: a data é uma peça só", () => {
  it.each([
    ["confirmada", "Confirmada em 30/11/2026"],
    ["corrigida", "Corrigida em 30/11/2026"],
    ["removida", "Removida em 30/11/2026"],
  ] as const)("%s: a frase inteira está num único item do chip", (estado, frase) => {
    const html = chip(estado);
    const trechos = [
      ...html.matchAll(
        /<span data-slot="texto-do-estado"[^>]*>(.*?)<\/span><\/span>(?=<\/span>|$)/g,
      ),
    ];
    expect(trechos).toHaveLength(1);
    expect(SEM_TAGS(trechos[0]?.[0] ?? "")).toBe(frase);
  });

  it("nenhum `.algarismos` é filho direto do chip (cada um viraria um item do flex, com o gap)", () => {
    for (const estado of ["confirmada", "corrigida", "removida"] as const) {
      const html = chip(estado);
      expect(html).not.toMatch(
        /<span data-slot="chip-estado"[^>]*>(?:(?!<span data-slot="texto-do-estado").)*<span class="algarismos">/,
      );
    }
  });

  it("o item da frase não herda o `overflow-wrap:anywhere` do chip (a quebra cai nos espaços, antes da data)", () => {
    expect(chip("confirmada")).toContain("[overflow-wrap:normal]");
  });
});
