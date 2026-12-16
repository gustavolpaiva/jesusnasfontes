import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { convidarParaTeste, emailDeTeste, entrarPorLink } from "../../support/login-e2e";

// Demanda 30830d96: quem está dentro vê COM QUAL conta entrou, no Menu ("Entrou como …") e na Conta.

// Capturas para a leitura visual: fora do repositório quando a variável aponta; senão, junto dos artefatos do Playwright.
const CAPTURAS =
  process.env.JNF_CAPTURAS_CONTA_LOGADA ?? join("test-results", "capturas-conta-logada");

test("a conta logada aparece no Menu e na página Conta", async ({ page }, info) => {
  const email = emailDeTeste("conta-logada");
  await convidarParaTeste(email);
  await entrarPorLink(page, email);

  await page.goto("/conta");
  await expect(page.getByTestId("conta-email")).toHaveText(email);

  const abrir = page.getByRole("button", { name: "Abrir menu" });
  await expect(async () => {
    await abrir.click();
    await expect(page.getByRole("dialog")).toBeVisible({ timeout: 1000 });
  }).toPass();
  const rotulo = page.getByRole("dialog").getByTestId("menu-conta-rotulo");
  await expect(page.getByRole("dialog")).toContainText("Entrou como");
  // Conta sem nome: o e-mail inteiro, sem corte.
  await expect(rotulo).toHaveText(email);
  await expect(rotulo).toBeInViewport();
  // O papel da conta, ao lado do e-mail: convite comum entra como Estudante.
  await expect(page.getByRole("dialog").getByTestId("menu-conta-papel")).toHaveText("Estudante");
  // A folha desliza da direita: só depois de assentar a medição vale (dentro da janela, sem corte).
  const largura = page.viewportSize()?.width ?? 0;
  await expect(async () => {
    const caixa = await rotulo.boundingBox();
    expect(caixa).not.toBeNull();
    expect((caixa?.x ?? -1) >= 0 && (caixa?.x ?? 0) + (caixa?.width ?? 0) <= largura).toBe(true);
  }).toPass({ timeout: 5000 });

  mkdirSync(CAPTURAS, { recursive: true });
  await page.screenshot({
    path: join(CAPTURAS, `conta-logada-menu-${info.project.name}.png`),
    fullPage: true,
  });
  await page.keyboard.press("Escape");
  await page.screenshot({
    path: join(CAPTURAS, `conta-logada-${info.project.name}.png`),
    fullPage: true,
  });
});

// As guardas de privacidade das filas e da ficha exigem que nenhum e-mail saia no HTML das telas (a página, o payload do
// servidor, o cache de quem estiver no meio). Por isso o e-mail do Menu NÃO vem do layout: só chega quando a pessoa abre o
// Menu, pela ação de servidor da própria sessão. Reprovava quando o layout entregava `conta={usuario.email}`.
test("com o Menu fechado, o e-mail da própria conta não está no HTML da tela", async ({ page }) => {
  const email = emailDeTeste("conta-fora-do-html");
  await convidarParaTeste(email);
  await entrarPorLink(page, email);
  await page.goto("/trilhas");
  await expect(page.getByRole("button", { name: "Abrir menu" })).toBeVisible();
  expect(await page.content()).not.toContain(email);
});

// Revisão cruzada (Codex, MÉDIA): o rótulo ficava guardado da primeira abertura. Aba 1 abre o Menu com A; na aba 2 (mesmo navegador,
// mesmo cookie) entra B; a aba 1 reabre o Menu e tem de mostrar B, não A.
test("cada abertura do Menu relê a conta: troca de conta em outra aba aparece", async ({
  page,
  context,
}) => {
  const emailA = emailDeTeste("conta-aba-a");
  const emailB = emailDeTeste("conta-aba-b");
  await convidarParaTeste(emailA);
  await convidarParaTeste(emailB);
  await entrarPorLink(page, emailA);
  await page.goto("/trilhas");

  const abrirMenu = async () => {
    const abrir = page.getByRole("button", { name: "Abrir menu" });
    await expect(async () => {
      await abrir.click();
      await expect(page.getByRole("dialog")).toBeVisible({ timeout: 1000 });
    }).toPass();
    return page.getByRole("dialog").getByTestId("menu-conta-rotulo");
  };
  await expect(await abrirMenu()).toHaveText(emailA);
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);

  const outraAba = await context.newPage();
  await entrarPorLink(outraAba, emailB);
  await outraAba.close();

  await expect(await abrirMenu()).toHaveText(emailB);
});

test("fora da sessão, nenhuma página pública mostra a conta", async ({ page }) => {
  await page.goto("/entrar");
  await expect(page.getByText("Entrou como")).toHaveCount(0);
});
