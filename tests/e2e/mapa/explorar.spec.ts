import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, test } from "@playwright/test";
import { BUSCA, RESULTADO } from "../../../src/modules/mapa/textos";
import { esperarHidratado } from "../../support/hidratacao";
import { convidarParaTeste, emailDeTeste, entrarPorLink } from "../../support/login-e2e";
import { CENARIOS, ELEMENTOS } from "../../support/mapa-semente";

// "Explorar o Mapa" (MAPA-05, D-20; UI-SPEC tela 2): para quem chega sem uma palavra, até três listas fechadas
// (Pessoas, Lugares, Temas) em ordem alfabética em português. Roda sobre a semente única do Mapa (plano 03-35): a tela
// vê também o que outros planos semearam, então cada asserção é sobre os itens da semente (e a coerência entre o número
// do gatilho e a lista aberta), nunca sobre a contagem total.

async function entrar(page: Page): Promise<void> {
  const email = emailDeTeste("mapa-explorar");
  await convidarParaTeste(email);
  await entrarPorLink(page, email);
}

const botao = (page: Page) => page.getByRole("button", { name: BUSCA.botaoBuscar, exact: true });

async function abrirMapa(page: Page): Promise<void> {
  await entrar(page);
  await page.goto("/mapa");
  await expect(page.getByRole("heading", { level: 1, name: BUSCA.titulo })).toBeVisible();
  await esperarHidratado(botao(page));
}

const gatilho = (page: Page, rotulo: RegExp) => page.getByRole("button", { name: rotulo });
const PESSOAS = /^Pessoas \((\d+)\)$/;
const LUGARES = /^Lugares \((\d+)\)$/;
const TEMAS = /^Temas \((\d+)\)$/;

async function numeroDoGatilho(page: Page, rotulo: RegExp): Promise<number> {
  const texto = (await gatilho(page, rotulo).textContent()) ?? "";
  return Number(rotulo.exec(texto.trim())?.[1]);
}

test.describe("mapa explorar", () => {
  test("a tela vazia oferece Pessoas, Lugares e Temas fechados, cada gatilho com 56 px", async ({
    page,
  }) => {
    await abrirMapa(page);
    await expect(page.getByRole("heading", { level: 2, name: RESULTADO.explorar })).toBeVisible();
    for (const rotulo of [PESSOAS, LUGARES, TEMAS]) {
      const g = gatilho(page, rotulo);
      await expect(g).toBeVisible();
      await expect(g).toHaveAttribute("aria-expanded", "false");
      expect((await g.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(56);
    }
    // Fechados: nenhum nó listado.
    await expect(page.locator('[data-slot="explorar-no"]')).toHaveCount(0);
  });

  test("Pessoas: abre a lista alfabética em português, com o nome como link de 44 px e '{n} Passagens' em meta", async ({
    page,
  }) => {
    await abrirMapa(page);
    const total = await numeroDoGatilho(page, PESSOAS);
    await gatilho(page, PESSOAS).click();
    await expect(gatilho(page, PESSOAS)).toHaveAttribute("aria-expanded", "true");
    const lista = page.locator('[data-slot="explorar-grupo"][data-tipo="pessoa"]');
    const itens = lista.locator('[data-slot="explorar-no"]');
    // O número do gatilho é a lista que abre.
    await expect(itens).toHaveCount(total);
    const nomes = await itens.locator("a").allTextContents();
    expect(nomes).toContain(ELEMENTOS.pessoas.jesus.nome);
    expect(nomes).toContain(ELEMENTOS.pessoas.andre.nome);
    // Ordem alfabética em português, conferida com o mesmo comparador (André vem antes de Jesus).
    expect(nomes).toEqual([...nomes].sort((a, b) => a.localeCompare(b, "pt-BR")));
    expect(nomes.indexOf(ELEMENTOS.pessoas.andre.nome)).toBeLessThan(
      nomes.indexOf(ELEMENTOS.pessoas.jesus.nome),
    );
    // O nome é um link para o nó do tipo, de 44 px; a meta diz quantas Passagens.
    const jesus = itens.filter({
      has: page.getByRole("link", { name: ELEMENTOS.pessoas.jesus.nome, exact: true }),
    });
    await expect(jesus.getByRole("link")).toHaveAttribute(
      "href",
      `/mapa/no/pessoa/${ELEMENTOS.pessoas.jesus.id}`,
    );
    for (const h of await itens
      .locator("a")
      .evaluateAll((as) => as.map((a) => a.getBoundingClientRect().height))) {
      expect(h).toBeGreaterThanOrEqual(44);
    }
    for (const meta of await itens.locator("span.text-meta").allTextContents()) {
      expect(meta).toMatch(/^\d+ (Passagem|Passagens)$/);
    }
    // Sem datas nem coordenadas na lista.
    expect(await lista.textContent()).not.toMatch(/\b(1[0-9]{3}|20[0-9]{2})\b|°/);
  });

  test("Lugares abre e lista Betsaida; um grupo aberto não abre os outros", async ({ page }) => {
    await abrirMapa(page);
    const total = await numeroDoGatilho(page, LUGARES);
    await gatilho(page, LUGARES).click();
    const lista = page.locator('[data-slot="explorar-grupo"][data-tipo="lugar"]');
    await expect(lista.locator('[data-slot="explorar-no"]')).toHaveCount(total);
    await expect(
      lista.getByRole("link", { name: ELEMENTOS.lugares.betsaida.nome, exact: true }),
    ).toHaveAttribute("href", `/mapa/no/lugar/${ELEMENTOS.lugares.betsaida.id}`);
    await expect(gatilho(page, PESSOAS)).toHaveAttribute("aria-expanded", "false");
    await expect(
      page.locator('[data-slot="explorar-grupo"][data-tipo="pessoa"] [data-slot="explorar-no"]'),
    ).toHaveCount(0);
  });

  test("Temas: só os com Ligação visível; o Tema escondido nunca aparece", async ({ page }) => {
    await abrirMapa(page);
    const total = await numeroDoGatilho(page, TEMAS);
    await gatilho(page, TEMAS).click();
    const lista = page.locator('[data-slot="explorar-grupo"][data-tipo="tema"]');
    const itens = lista.locator('[data-slot="explorar-no"]');
    await expect(itens).toHaveCount(total);
    const nomes = await itens.locator("a").allTextContents();
    expect(nomes).toContain(ELEMENTOS.temas.providencia.nome);
    expect(nomes).toContain(ELEMENTOS.temas.confianca.nome);
    expect(nomes).not.toContain(CENARIOS.temaEscondido.nome);
    expect(nomes).toEqual([...nomes].sort((a, b) => a.localeCompare(b, "pt-BR")));
    await expect(
      lista.getByRole("link", { name: ELEMENTOS.temas.providencia.nome, exact: true }),
    ).toHaveAttribute("href", `/mapa/no/tema/${ELEMENTOS.temas.providencia.id}`);
  });

  test("uma coluna até 767 px e duas de 768 px em diante", async ({ page }) => {
    await abrirMapa(page);
    await gatilho(page, PESSOAS).click();
    const ul = page.locator('[data-slot="explorar-grupo"][data-tipo="pessoa"] ul');
    await expect(ul).toBeVisible();
    const colunas = () =>
      ul.evaluate((e) => getComputedStyle(e).gridTemplateColumns.split(" ").length);
    await page.setViewportSize({ width: 767, height: 900 });
    await expect.poll(colunas).toBe(1);
    await page.setViewportSize({ width: 768, height: 900 });
    await expect.poll(colunas).toBe(2);
    // Sem rolagem horizontal nas duas larguras.
    for (const largura of [360, 768]) {
      await page.setViewportSize({ width: largura, height: 900 });
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= document.documentElement.clientWidth,
        ),
      ).toBe(true);
    }
  });

  test("com um resultado na tela o Explorar some; 'Limpar busca' o traz de volta", async ({
    page,
  }) => {
    await abrirMapa(page);
    await expect(page.getByRole("heading", { level: 2, name: RESULTADO.explorar })).toBeVisible();
    await page
      .getByRole("searchbox", { name: BUSCA.campo })
      .fill(CENARIOS.palavraForaDoDicionario.termo);
    await botao(page).click();
    await expect(page.getByRole("status").filter({ hasText: /para “pastor”/ })).toBeVisible();
    await expect(page.getByRole("heading", { level: 2, name: RESULTADO.explorar })).toHaveCount(0);
    await page.getByRole("button", { name: BUSCA.botaoLimpar }).first().click();
    await expect(page.getByRole("heading", { level: 2, name: RESULTADO.explorar })).toBeVisible();
  });

  test("axe zerado com um grupo aberto", async ({ page }) => {
    await abrirMapa(page);
    await gatilho(page, PESSOAS).click();
    await expect(page.locator('[data-slot="explorar-no"]').first()).toBeVisible();
    expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
  });
});
