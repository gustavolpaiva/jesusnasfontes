import { expect, type Page } from "@playwright/test";

// Varredura de reflow do passo 5 do texto em 320 px (plano 03-52; critérios W-01 a W-03 de `03-52-criterios.md`; lição do 02-28:
// a largura estourou num chip da fila na primeira rodada). Apoio dos specs `varredura-de-reflow` e `conferencia-transversal`.

/** O passo 5 do texto (`--escala-texto` 1,5) e 320 px: o pior caso de largura da fase. */
export const LARGURA_DO_REFLOW = 320;
export const PASSO_DO_REFLOW = 5;

export type Estouro = {
  /** Tag, `data-slot` e as primeiras classes: o suficiente para achar o elemento. */
  caminho: string;
  /** Por que entrou: passa da borda direita da janela, ou o conteúdo é maior que a caixa e fica cortado. */
  motivo: "alem-da-borda" | "cortado";
  medida: string;
};

export type ResultadoDoReflow = {
  /** `scrollWidth - clientWidth` da página: positivo = rolagem horizontal. */
  sobraDaPagina: number;
  estouros: Estouro[];
};

/** Mede a página aberta: a rolagem horizontal e a lista dos elementos que estouram. */
export async function medirReflow(page: Page): Promise<ResultadoDoReflow> {
  return page.evaluate(() => {
    const doc = document.documentElement;
    const largura = doc.clientWidth;
    const estouros: { caminho: string; motivo: "alem-da-borda" | "cortado"; medida: string }[] = [];
    const nome = (e: Element) =>
      `${e.tagName.toLowerCase()}[${(e as HTMLElement).dataset?.slot ?? ""}|${(e.getAttribute("class") ?? "").slice(0, 36)}]`;
    const emRolagemPropria = (e: Element) => {
      for (let p: Element | null = e.parentElement; p; p = p.parentElement) {
        const css = getComputedStyle(p);
        if (css.overflowX === "auto" || css.overflowX === "scroll") return true;
      }
      return false;
    };
    for (const e of Array.from(document.body.querySelectorAll("*"))) {
      if (e.closest(".sr-only") || e.closest("nextjs-portal")) continue;
      const css = getComputedStyle(e);
      if (css.display === "none" || css.visibility === "hidden") continue;
      const r = e.getBoundingClientRect();
      if (r.width === 0 && r.height === 0) continue;
      if (emRolagemPropria(e)) continue;
      if (r.right > largura + 0.5) {
        estouros.push({
          caminho: nome(e),
          motivo: "alem-da-borda",
          medida: `direita=${Math.round(r.right)} > ${largura}`,
        });
        continue;
      }
      const h = e as HTMLElement;
      if (
        h.scrollWidth > h.clientWidth + 1 &&
        css.display !== "inline" &&
        css.overflowX !== "auto" &&
        css.overflowX !== "scroll" &&
        e.tagName !== "CANVAS" &&
        e.tagName !== "SVG"
      ) {
        estouros.push({
          caminho: nome(e),
          motivo: "cortado",
          medida: `${h.scrollWidth}>${h.clientWidth}`,
        });
      }
    }
    return { sobraDaPagina: doc.scrollWidth - doc.clientWidth, estouros: estouros.slice(0, 20) };
  });
}

/** A mesma conferência como asserção: falha com a lista dos elementos que estouram. */
export async function exigirSemReflow(page: Page, tela: string): Promise<ResultadoDoReflow> {
  const r = await medirReflow(page);
  expect(
    r.sobraDaPagina <= 0 && r.estouros.length === 0,
    `${tela}: sobra ${r.sobraDaPagina}px; estouram: ${JSON.stringify(r.estouros, null, 1)}`,
  ).toBe(true);
  return r;
}

/** Controle positivo: injeta um elemento de 400 px de largura na página (o que a varredura TEM de enxergar). */
export async function injetarLarguraDe400(page: Page): Promise<void> {
  await page.evaluate(() => {
    const div = document.createElement("div");
    div.setAttribute("data-slot", "controle-de-400");
    div.style.cssText = "width:400px;height:8px;background:#c00";
    (document.querySelector("main") ?? document.body).appendChild(div);
  });
}
