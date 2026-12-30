import { expect, test } from "@playwright/test";
import { CAMINHO_DO_TEMA, ROTULO_DA_NOTA } from "../../../src/modules/temas/textos";
import { esperarHidratado } from "../../support/hidratacao";
import { convidarParaTeste, emailDeTeste, entrarPorLink } from "../../support/login-e2e";
import { amostrasDosCorposDoTema } from "../../support/temas-e2e";

test("o Tema abre sem conta, com notas, comparação própria e metadados", async ({ page }) => {
  const resposta = await page.goto(CAMINHO_DO_TEMA);
  expect(resposta?.status()).toBe(200);
  await expect(page).toHaveURL(new RegExp(`${CAMINHO_DO_TEMA}$`));
  const tema = page.locator('[data-slot="tema"]');
  await expect(tema.getByRole("heading", { level: 1 })).toHaveText("Sermão do Monte");
  await expect(tema.locator('[data-slot="estudo-do-tema"]')).toHaveCount(5);
  await expect(tema.locator('[data-slot="como-ler"] p')).toHaveCount(3);
  await expect(tema).toContainText(ROTULO_DA_NOTA);
  await expect(tema.locator('[data-slot="nota"]').first()).toBeVisible();
  await expect(tema.locator('[data-slot="comparacao-linha"]')).toHaveCount(19);
  await expect(
    tema
      .locator('[data-slot="comparacao-linha"]')
      .filter({ hasNot: page.locator('[data-slot="o-que-muda"]') })
      .first(),
  ).toBeVisible();
  await expect(page.locator('link[rel="canonical"]')).toHaveAttribute(
    "href",
    new RegExp(`${CAMINHO_DO_TEMA}$`),
  );
  await expect(page.locator('meta[name="description"]')).toHaveAttribute("content", /.+/);
});

test("um id fora da lista pública dá 404", async ({ page }) => {
  const resposta = await page.goto("/temas/qualquer-coisa");
  expect(resposta?.status()).toBe(404);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Página não encontrada");
});

test("nenhum corpo de Estudo chega ao DOM ou à resposta do Tema", async ({ page }) => {
  const amostras = await amostrasDosCorposDoTema();
  expect(amostras).toHaveLength(5);
  const resposta = await page.goto(CAMINHO_DO_TEMA);
  expect(resposta?.status()).toBe(200);
  const html = await resposta?.text();
  expect(html).toBeTruthy();
  await expect(page.locator('[data-corpo-estudo], [data-slot="anotacao-editor"]')).toHaveCount(0);
  for (const amostra of amostras) {
    await expect(page.locator("main")).not.toContainText(amostra);
    expect(html).not.toContain(amostra);
    expect(html).not.toContain(JSON.stringify(amostra).slice(1, -1));
  }
});

test("o link de Estudo leva o visitante sem conta à entrada", async ({ page }) => {
  await page.goto(CAMINHO_DO_TEMA);
  const link = page.locator('[data-slot="estudo-do-tema"]').first();
  await expect(link).toHaveAttribute("href", "/estudos/as-bem-aventurancas");
  await link.click();
  await expect(page).toHaveURL(/\/entrar(?:\?|$)/);
  await expect(page.locator("[data-corpo-estudo]")).toHaveCount(0);
});

test("a apresentação e o sitemap apontam para o Tema público", async ({ page, request }) => {
  await page.goto("/");
  await expect(
    page
      .locator('[data-slot="apresentacao"]')
      .getByRole("link", { name: "Conhecer o Tema Sermão do Monte" }),
  ).toHaveAttribute("href", CAMINHO_DO_TEMA);
  const mapa = await request.get("/sitemap.xml");
  expect(mapa.status()).toBe(200);
  expect(await mapa.text()).toContain(`${CAMINHO_DO_TEMA}</loc>`);
});

test("o Estudo mantém as notas recolhidas entre a Passagem e o corpo, com caminho para o Tema", async ({
  page,
}) => {
  const email = emailDeTeste("temas");
  await convidarParaTeste(email);
  await entrarPorLink(page, email);
  await page.goto("/estudos/as-bem-aventurancas");
  const bloco = page.locator('[data-slot="notas-da-passagem"]');
  const gatilho = bloco.getByRole("button", { name: /^Notas sobre o texto/ });
  await esperarHidratado(gatilho);
  await expect(gatilho).toHaveAttribute("aria-expanded", "false");
  await expect(page.locator('[data-slot="eyebrow-tema"]')).toHaveCount(0);
  await gatilho.click();
  await expect(bloco.locator('[data-slot="nota"]').first()).toBeVisible();
  await expect(bloco.getByRole("link", { name: "Ver o Tema Sermão do Monte" })).toHaveAttribute(
    "href",
    CAMINHO_DO_TEMA,
  );
  await expect(page.locator("[data-corpo-estudo]")).toBeVisible();
  expect(
    await bloco.evaluate((n) =>
      Boolean(
        n.compareDocumentPosition(document.querySelector("[data-corpo-estudo]") as Node) &
          Node.DOCUMENT_POSITION_FOLLOWING,
      ),
    ),
  ).toBe(true);
});
