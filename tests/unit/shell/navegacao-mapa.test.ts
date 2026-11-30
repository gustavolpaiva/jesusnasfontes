import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ITENS_DA_FAIXA, ITENS_DO_MENU } from "@/components/shell/itens-da-faixa";
import { Navegacao } from "@/components/shell/navegacao";

// O Mapa entra na navegação (plano 03-40, UI-SPEC "Navegação"): a faixa tem quatro itens (Conta sai e vive só
// no Menu), o Menu tem cinco, e o item "Mapa" fica ativo em /mapa, em /passagem e em tudo abaixo deles.

const caminho = vi.hoisted(() => ({ atual: "/" }));
vi.mock("next/navigation", () => ({ usePathname: () => caminho.atual }));

function ativos(onde: string, posicao: "rodape" | "cabecalho" = "rodape"): string[] {
  caminho.atual = onde;
  const html = renderToStaticMarkup(createElement(Navegacao, { itens: ITENS_DA_FAIXA, posicao }));
  return [...html.matchAll(/<a [^>]*aria-current="page"[^>]*>([^<]*)<\/a>/g)].map(
    (m) => m[1] ?? "",
  );
}

describe("listas de itens", () => {
  it("a faixa tem Trilhas, Acervo, Mapa e Caderno, nessa ordem", () => {
    expect(ITENS_DA_FAIXA.map((i) => i.rotulo)).toEqual(["Trilhas", "Acervo", "Mapa", "Caderno"]);
    expect(ITENS_DA_FAIXA.map((i) => i.href)).toEqual(["/trilhas", "/acervo", "/mapa", "/caderno"]);
  });

  it("a Conta não está na faixa", () => {
    expect(ITENS_DA_FAIXA.some((i) => i.href === "/conta")).toBe(false);
  });

  it("o Menu tem os mesmos quatro mais Conta, nessa ordem", () => {
    expect(ITENS_DO_MENU.map((i) => i.rotulo)).toEqual([
      "Trilhas",
      "Acervo",
      "Mapa",
      "Caderno",
      "Conta",
    ]);
    expect(ITENS_DO_MENU.find((i) => i.href === "/conta")).toBeDefined();
  });

  it("o Mapa traz /passagem como prefixo extra e os outros itens não trazem", () => {
    const mapa = ITENS_DA_FAIXA.find((i) => i.href === "/mapa");
    expect(mapa?.prefixosExtras).toEqual(["/passagem"]);
    for (const item of ITENS_DA_FAIXA.filter((i) => i.href !== "/mapa")) {
      expect(item.prefixosExtras ?? []).toEqual([]);
    }
  });
});

describe("item ativo", () => {
  beforeEach(() => {
    caminho.atual = "/";
  });

  it.each([["/mapa"], ["/mapa/no/pessoa/x"], ["/passagem"], ["/passagem/mt-14.13-21"]])(
    "%s deixa só o Mapa ativo",
    (onde) => {
      expect(ativos(onde)).toEqual(["Mapa"]);
    },
  );

  it("vale na faixa e no cabeçalho", () => {
    expect(ativos("/passagem/mt-14", "cabecalho")).toEqual(["Mapa"]);
  });

  it("/acervo deixa só o Acervo ativo, não o Mapa", () => {
    expect(ativos("/acervo")).toEqual(["Acervo"]);
    expect(ativos("/acervo/josefo-antiguidades")).toEqual(["Acervo"]);
  });

  it("o prefixo é de segmento inteiro: /mapas e /passagens não ativam o Mapa", () => {
    expect(ativos("/mapas")).toEqual([]);
    expect(ativos("/passagens")).toEqual([]);
  });

  it("a Conta fica ativa no cabeçalho quando os itens do Menu são usados", () => {
    caminho.atual = "/conta";
    const html = renderToStaticMarkup(
      createElement(Navegacao, { itens: ITENS_DO_MENU, posicao: "cabecalho" }),
    );
    expect(html).toMatch(/<a [^>]*aria-current="page"[^>]*>Conta<\/a>/);
  });
});
