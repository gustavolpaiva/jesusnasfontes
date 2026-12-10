import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, test } from "@playwright/test";
import { esperarHidratado } from "../../support/hidratacao";
import { convidarParaTeste, emailDeTeste, entrarPorLink } from "../../support/login-e2e";
import { ELEMENTOS } from "../../support/mapa-semente";

// O Mapa na navegação (plano 03-40, UI-SPEC "Navegação"): a faixa inferior (até 1023 px) tem quatro itens, Trilhas,
// Acervo, Mapa e Caderno, e nenhum rótulo quebra no meio da palavra de 320 a 390 px; a Conta vive só no Menu até
// 1023 px; de 1024 px em diante o cabeçalho mostra os cinco. O item "Mapa" fica ativo em /mapa, em /passagem e em
// tudo abaixo deles. Roda sobre a semente única do Mapa (`semearMapaDeTeste` em `scripts/dev/e2e.ts`).

async function entrar(page: Page): Promise<void> {
  const email = emailDeTeste("mapa-navegacao");
  await convidarParaTeste(email);
  await entrarPorLink(page, email);
}

const faixaVisivel = (page: Page) =>
  page.getByRole("navigation", { name: "Seções" }).filter({ visible: true });

// Linhas de texto de cada item: um retângulo por linha. Mais de uma linha numa palavra só é quebra no meio dela.
const medirItens = (page: Page) =>
  page.locator("nav[aria-label='Seções']:visible a").evaluateAll((els) =>
    els.map((el) => {
      const r = document.createRange();
      r.selectNodeContents(el);
      return {
        texto: (el.textContent ?? "").trim(),
        linhas: new Set(Array.from(r.getClientRects()).map((c) => Math.round(c.top))).size,
        cortado: el.scrollWidth > el.clientWidth + 1,
        largura: el.getBoundingClientRect().width,
      };
    }),
  );

test("mapa navegacao: a faixa tem quatro colunas e nenhum rótulo quebra de 320 a 390 px", async ({
  page,
}) => {
  await entrar(page);
  for (const largura of [320, 360, 390]) {
    await page.setViewportSize({ width: largura, height: 800 });
    await page.goto("/trilhas");
    await expect(page.getByRole("heading", { level: 1, name: "Trilhas" })).toBeVisible();
    await expect(faixaVisivel(page).getByRole("link")).toHaveText([
      "Trilhas",
      "Acervo",
      "Mapa",
      "Caderno",
    ]);

    const itens = await medirItens(page);
    expect(itens, `largura ${largura}`).toHaveLength(4);
    for (const item of itens) {
      expect(item.linhas, `${item.texto} em ${largura} px`).toBe(1);
      expect(item.cortado, `${item.texto} em ${largura} px`).toBe(false);
      // Quatro colunas iguais, sem folga lateral: cada item mede um quarto da largura.
      expect(Math.abs(item.largura - largura / 4)).toBeLessThanOrEqual(1);
    }

    const sobra = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(sobra, `rolagem horizontal em ${largura} px`).toBeLessThanOrEqual(0);
    const faixa = await faixaVisivel(page).evaluate((el) => el.scrollWidth - el.clientWidth);
    expect(faixa, `a faixa rola em ${largura} px`).toBeLessThanOrEqual(0);
  }
});

test("mapa navegacao: controle positivo, o medidor acusa quebra de palavra numa coluna estreita", async ({
  page,
}) => {
  await entrar(page);
  await page.goto("/trilhas");
  const linhas = await page.evaluate(() => {
    const d = document.createElement("div");
    d.className = "text-label";
    d.style.cssText = "width:24px;overflow-wrap:anywhere;position:absolute;left:0;top:0";
    d.textContent = "Caderno";
    document.body.append(d);
    const r = document.createRange();
    r.selectNodeContents(d);
    const n = new Set(Array.from(r.getClientRects()).map((c) => Math.round(c.top))).size;
    d.remove();
    return n;
  });
  expect(linhas).toBeGreaterThan(1);
});

test("mapa navegacao: o item Mapa da faixa abre /mapa", async ({ page }) => {
  await entrar(page);
  await page.setViewportSize({ width: 390, height: 800 });
  await page.goto("/trilhas");
  await faixaVisivel(page).getByRole("link", { name: "Mapa" }).click();
  await expect(page).toHaveURL(/\/mapa$/);
  await expect(faixaVisivel(page).getByRole("link", { name: "Mapa" })).toHaveAttribute(
    "aria-current",
    "page",
  );
});

test("mapa navegacao: o Mapa fica ativo em /mapa, em /passagem e abaixo deles, e só ele", async ({
  page,
}) => {
  await entrar(page);
  await page.setViewportSize({ width: 390, height: 800 });
  const caminhos = [
    "/mapa",
    "/passagem/mt-14.13-21",
    `/mapa/no/pessoa/${ELEMENTOS.pessoas.jesus.id}`,
  ];
  for (const caminho of caminhos) {
    await page.goto(caminho);
    await expect(page.locator("main")).toBeVisible();
    const faixa = faixaVisivel(page);
    await expect(faixa.getByRole("link", { name: "Mapa" }), caminho).toHaveAttribute(
      "aria-current",
      "page",
    );
    await expect(faixa.locator("[aria-current='page']"), caminho).toHaveCount(1);
  }
  // Controle negativo: em /acervo o ativo é o Acervo, não o Mapa.
  await page.goto("/acervo");
  const faixa = faixaVisivel(page);
  await expect(faixa.getByRole("link", { name: "Acervo" })).toHaveAttribute("aria-current", "page");
  await expect(faixa.getByRole("link", { name: "Mapa" })).not.toHaveAttribute("aria-current");
});

test("mapa navegacao: a Conta está no Menu (cinco destinos) e fora da faixa de 390 px", async ({
  page,
}) => {
  await entrar(page);
  await page.setViewportSize({ width: 390, height: 800 });
  await page.goto("/trilhas");
  await expect(faixaVisivel(page).getByRole("link", { name: "Conta" })).toHaveCount(0);

  const botao = page.getByRole("button", { name: "Abrir menu" });
  await esperarHidratado(botao);
  await botao.click();
  const folha = page.getByRole("dialog", { name: "Menu" });
  const destinos = folha.getByRole("navigation", { name: "Navegação do menu" });
  await expect(destinos.getByRole("link")).toHaveText([
    "Trilhas",
    "Acervo",
    "Mapa",
    "Caderno",
    "Conta",
    "Contribuir",
  ]);
  const conta = destinos.getByRole("link", { name: "Conta" });
  await expect(conta).toHaveAttribute("href", "/conta");
  expect((await conta.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(44);
  await conta.click();
  await expect(page.getByRole("heading", { level: 1, name: "Conta" })).toBeVisible();
});

test("mapa navegacao: de 1024 px em diante o cabeçalho mostra os cinco e a Conta fica ativa na sua tela", async ({
  page,
}) => {
  await entrar(page);
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/mapa");
  const cabecalho = faixaVisivel(page);
  await expect(cabecalho.getByRole("link")).toHaveText([
    "Trilhas",
    "Acervo",
    "Mapa",
    "Caderno",
    "Conta",
  ]);
  await expect(cabecalho.getByRole("link", { name: "Mapa" })).toHaveAttribute(
    "aria-current",
    "page",
  );
  // O filete inferior de 2 px no ativo (a cor é a da rubrica, igual à do texto ativo).
  const filete = await cabecalho
    .getByRole("link", { name: "Mapa" })
    .evaluate((el) => getComputedStyle(el).borderBottomWidth);
  expect(filete).toBe("2px");

  await cabecalho.getByRole("link", { name: "Conta" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Conta" })).toBeVisible();
  await expect(faixaVisivel(page).getByRole("link", { name: "Conta" })).toHaveAttribute(
    "aria-current",
    "page",
  );
});

test("mapa navegacao: o axe não acusa nada com a faixa de quatro itens e com o cabeçalho de cinco", async ({
  page,
}) => {
  await entrar(page);
  await page.setViewportSize({ width: 320, height: 800 });
  await page.goto("/mapa");
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  await expect(faixaVisivel(page).getByRole("link", { name: "Mapa" })).toBeVisible();
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);

  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/mapa");
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  await expect(faixaVisivel(page).getByRole("link", { name: "Conta" })).toBeVisible();
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
});
