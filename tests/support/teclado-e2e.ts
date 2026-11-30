import { expect, type Page } from "@playwright/test";

// Apoio do percurso por teclado (plano 03-52; critérios K-01 a K-08 de `03-52-criterios.md`): lê o que tem o foco, anda por Tab e
// confere a ordem visual, o contorno do foco e que o canvas do desenho nunca o recebe.

export type Foco = {
  tag: string;
  papel: string;
  nome: string;
  href: string;
  slot: string;
  x: number;
  y: number;
  largura: number;
  altura: number;
  /** A largura do contorno do foco em px (0 se não há contorno nem sombra de foco). */
  contornoPx: number;
  /** O foco está dentro do quadro do desenho, ou é um canvas. */
  noDesenho: boolean;
  /** `aria-expanded` e `aria-checked` do elemento ("" se não tem). */
  expandido: string;
  marcado: string;
  noDialogo: boolean;
  naListaDosNos: boolean;
};

export async function foco(page: Page): Promise<Foco> {
  return page.evaluate(() => {
    const e = document.activeElement as HTMLElement | null;
    if (!e || e === document.body) {
      return {
        tag: "body",
        papel: "",
        nome: "",
        href: "",
        slot: "",
        x: 0,
        y: 0,
        largura: 0,
        altura: 0,
        contornoPx: 0,
        noDesenho: false,
        expandido: "",
        marcado: "",
        noDialogo: false,
        naListaDosNos: false,
      };
    }
    const r = e.getBoundingClientRect();
    const css = getComputedStyle(e);
    const nome =
      e.getAttribute("aria-label") ??
      (e as HTMLInputElement).labels?.[0]?.textContent ??
      e.textContent ??
      "";
    const contorno = css.outlineStyle !== "none" ? Number.parseFloat(css.outlineWidth) : 0;
    return {
      tag: e.tagName.toLowerCase(),
      papel: e.getAttribute("role") ?? "",
      nome: nome.replace(/\s+/g, " ").trim().slice(0, 80),
      href: e.getAttribute("href") ?? "",
      slot: e.dataset.slot ?? "",
      x: Math.round(r.x),
      y: Math.round(r.y + window.scrollY),
      largura: Math.round(r.width),
      altura: Math.round(r.height),
      contornoPx: contorno > 0 ? contorno : css.boxShadow !== "none" ? 2 : 0,
      noDesenho: e.tagName === "CANVAS" || e.closest('[role="img"]') !== null,
      expandido: e.getAttribute("aria-expanded") ?? "",
      marcado: e.getAttribute("aria-checked") ?? "",
      noDialogo: e.closest('[role="alertdialog"]') !== null,
      naListaDosNos: e.closest('[data-slot="lista-dos-nos"]') !== null,
    };
  });
}

/** Aperta a tecla até o predicado aceitar o foco; devolve tudo por onde passou (o último é o aceito). */
export async function andarAte(
  page: Page,
  aceita: (f: Foco) => boolean,
  { tecla = "Tab", max = 80 }: { tecla?: string; max?: number } = {},
): Promise<Foco[]> {
  const visitados: Foco[] = [];
  for (let i = 0; i < max; i += 1) {
    await page.keyboard.press(tecla);
    const f = await foco(page);
    visitados.push(f);
    if (aceita(f)) return visitados;
  }
  throw new Error(
    `o foco não chegou onde se esperava em ${max} ${tecla}; passou por: ${visitados
      .map((f) => `${f.tag}:${f.nome}`)
      .join(" > ")}`,
  );
}

/** O foco é visível: contorno de pelo menos 2 px (K-03). */
export function exigirFocoVisivel(f: Foco): void {
  expect(f.contornoPx, `foco sem contorno de 2 px em ${f.tag} "${f.nome}"`).toBeGreaterThanOrEqual(
    2,
  );
}

/** A ordem visual: de cima para baixo e, na mesma linha, da esquerda para a direita (K-02). */
export function exigirOrdemVisual(passos: Foco[]): void {
  for (let i = 1; i < passos.length; i += 1) {
    const a = passos[i - 1] as Foco;
    const b = passos[i] as Foco;
    const mesmaLinha = Math.abs(a.y - b.y) < Math.min(a.altura, b.altura) / 2;
    const ok = mesmaLinha ? b.x >= a.x : b.y >= a.y;
    expect(
      ok,
      `fora da ordem visual: "${a.nome}" (${a.x},${a.y}) antes de "${b.nome}" (${b.x},${b.y})`,
    ).toBe(true);
  }
}
