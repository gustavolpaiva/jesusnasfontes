import { expect, type Page, type Route, test } from "@playwright/test";
import { ultimoEmailPara } from "../../support/caixa-de-email";
import { esperarHidratado } from "../../support/hidratacao";
import { convidarParaTeste, emailDeTeste, isolarIp, pedirAcesso } from "../../support/login-e2e";

// 06-51: a conexão que cai (POST da Server Action abortado) nos formulários PÚBLICOS de /entrar não desmonta o formulário nem apaga o que a
// pessoa digitou, e o `<form action>` segue sendo a própria Server Action (o envio antes da hidratação está em `formulario-sem-hidratar`).
// Controle positivo em cada caso: religada a rede, o MESMO formulário envia e o efeito aparece (e-mail enviado / sessão aberta).

const FALHA_DO_PEDIDO = "Não conseguimos enviar agora.";

// O `unroute` casa o tratador pela MESMA função de endereço: a que `derrubarPosts` registra é a que `religar` tira.
const derrubadas = new WeakMap<Page, (url: URL) => boolean>();

async function derrubarPosts(page: Page, caminho: string): Promise<void> {
  const casa = (url: URL) => url.pathname === caminho;
  derrubadas.set(page, casa);
  await page.route(casa, (rota: Route) =>
    rota.request().method() === "POST" ? rota.abort("failed") : rota.continue(),
  );
}

async function religar(page: Page): Promise<void> {
  const casa = derrubadas.get(page);
  if (casa) await page.unroute(casa);
}

test("/entrar: conexão que cai no pedido de acesso mantém o formulário e o e-mail; religada, o mesmo formulário envia", async ({
  page,
}) => {
  const endereco = emailDeTeste();
  await convidarParaTeste(endereco);
  await isolarIp(page);
  await page.goto("/entrar");
  const campo = page.getByLabel("E-mail");
  await esperarHidratado(campo);
  await campo.fill(endereco);
  await derrubarPosts(page, "/entrar");
  await page.getByRole("button", { name: "Enviar acesso" }).click();
  await expect(page.getByRole("alert").filter({ hasText: FALHA_DO_PEDIDO })).toBeVisible();
  await expect(page.getByLabel("E-mail")).toHaveValue(endereco);
  // Segunda queda seguida: o limite remonta de novo e o texto continua lá.
  await page.getByRole("button", { name: "Enviar acesso" }).click();
  await expect(page.getByRole("alert").filter({ hasText: FALHA_DO_PEDIDO })).toBeVisible();
  await expect(page.getByLabel("E-mail")).toHaveValue(endereco);
  await religar(page);
  await page.getByRole("button", { name: "Enviar acesso" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Verifique seu e-mail" })).toBeVisible();
  const { link } = await ultimoEmailPara(endereco);
  expect(link).not.toBeNull();
});

test("/entrar: conexão que cai ao enviar o código mantém o código e só essa seção; religada, o mesmo formulário entra", async ({
  page,
}) => {
  const endereco = emailDeTeste();
  await convidarParaTeste(endereco);
  await isolarIp(page);
  await pedirAcesso(page, endereco);
  const { codigo } = await ultimoEmailPara(endereco);
  expect(codigo).toMatch(/^\d{6}$/);
  const campo = page.getByLabel("Código de 6 dígitos");
  await esperarHidratado(campo);
  await campo.fill(codigo as string);
  await derrubarPosts(page, "/entrar");
  await page.getByRole("button", { name: "Entrar com o código" }).click();
  await expect(
    page.getByRole("alert").filter({ hasText: "Não conseguimos entrar agora." }),
  ).toBeVisible();
  await expect(page.getByLabel("Código de 6 dígitos")).toHaveValue(codigo as string);
  // O passo de cima (a tela "Verifique seu e-mail") não se perdeu.
  await expect(page.getByRole("heading", { level: 1, name: "Verifique seu e-mail" })).toBeVisible();
  await religar(page);
  await page.getByRole("button", { name: "Entrar com o código" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Trilhas" })).toBeVisible();
});

test("/entrar: conexão que cai no reenvio mantém o código digitado e deixa reenviar de novo; religada, reenvia", async ({
  page,
}) => {
  const endereco = emailDeTeste();
  await convidarParaTeste(endereco);
  await page.clock.install();
  await isolarIp(page);
  await pedirAcesso(page, endereco);
  const reenviar = page.getByRole("button", { name: /^Enviar de novo/ });
  await page.clock.runFor(61_000);
  await expect(reenviar).toBeEnabled();
  await esperarHidratado(page.getByLabel("Código de 6 dígitos"));
  await page.getByLabel("Código de 6 dígitos").fill("123456");
  await derrubarPosts(page, "/entrar");
  await reenviar.click();
  await expect(page.getByRole("alert").filter({ hasText: FALHA_DO_PEDIDO })).toBeVisible();
  await expect(page.getByLabel("Código de 6 dígitos")).toHaveValue("123456");
  await expect(page.getByRole("button", { name: "Enviar de novo", exact: true })).toBeEnabled();
  await religar(page);
  await page.getByRole("button", { name: "Enviar de novo", exact: true }).click();
  await expect(
    page.getByText("Se este e-mail foi convidado, enviamos o acesso de novo."),
  ).toBeVisible();
  const segundo = await ultimoEmailPara(endereco, { depoisDe: 1 });
  expect(segundo.codigo).toMatch(/^\d{6}$/);
});
