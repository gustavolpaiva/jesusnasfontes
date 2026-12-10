import { expect as esperar, type Page, test } from "@playwright/test";
import { ENTRADAS } from "../../../src/modules/propostas-de-fonte/textos";
import { esperarHidratado } from "../../support/hidratacao";
import { convidarParaTeste, emailDeTeste, entrarPorLink } from "../../support/login-e2e";

// As entradas do Estudante para o retorno (plano 06-24; RET-01, RET-06; AD6-21; T-06-39): o TERCEIRO link
// "Enviar um retorno" na seção "Falta uma Fonte?" do fim da página do Acervo, e a seção "Retornos" da Conta
// com "Enviar um retorno" e "Meus retornos" — tudo por LINK nas páginas onde o Estudante já está, sem item
// novo na faixa de quatro itens nem no Menu de cinco (as entradas das Propostas seguem provadas pela spec
// da Fase 5, no mesmo comando de verificação). Como lá, a seção do Acervo é provada no estado COM Fontes (o
// vazio depende de não haver nenhuma Fonte publicada, e outros testes semeiam e publicam Fontes o tempo
// todo) e nada é semeado aqui: nenhum texto de Retorno existe nesta execução, então nada dele vai a log,
// erro ou endereço. O nome da seção da Conta e os textos dos links vêm do UI-SPEC 06 (AD6-21): não há
// constantes de entrada em textos.ts do retorno (o módulo é território de outros planos), como na Fase 5 o
// nome da seção da Conta vinha do UI-SPEC e não das constantes.
test.describe.configure({ mode: "default", timeout: 120_000 });
const expect = esperar.configure({ timeout: 30000 });

const ENVIAR = "/retornos/enviar";
const MEUS = "/retornos";
// Textos fixados pelo UI-SPEC da Fase 6 (fora das constantes de textos.ts, como o nome da seção da Conta na Fase 5).
const ENVIAR_UM_RETORNO = "Enviar um retorno";
const MEUS_RETORNOS = "Meus retornos";
const SECAO_DA_CONTA = "Retornos";

async function entrar(page: Page): Promise<void> {
  const email = emailDeTeste("entradas-06-24");
  await convidarParaTeste(email);
  await entrarPorLink(page, email);
}

const secaoDoAcervo = (page: Page) => page.locator('[data-slot="entradas-de-propostas"]');

test("o Acervo tem o terceiro link Enviar um retorno, de 44 px, que abre o formulário", async ({
  page,
}) => {
  await entrar(page);
  await page.goto("/acervo");
  await expect(page.getByRole("heading", { level: 1, name: "Acervo" })).toBeVisible();

  // A seção das Propostas segue uma vez, com a frase da constante como título; agora com TRÊS links.
  const secao = secaoDoAcervo(page);
  await expect(secao).toHaveCount(1);
  await expect(secao.getByRole("heading", { level: 2, name: ENTRADAS.frase })).toBeVisible();
  await expect(secao.getByRole("link")).toHaveCount(3);

  // O link do retorno: nome acessível, destino, alvo de 44 px e TERCEIRO (depois do último das Propostas).
  const enviar = secao.getByRole("link", { name: ENVIAR_UM_RETORNO, exact: true });
  const minhas = secao.getByRole("link", { name: ENTRADAS.minhasPropostas, exact: true });
  await expect(enviar).toHaveAttribute("href", ENVIAR);
  expect((await enviar.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(44);
  expect((await enviar.boundingBox())?.y ?? 0).toBeGreaterThan(
    (await minhas.boundingBox())?.y ?? 0,
  );

  // O link leva ao formulário (a tela de destino existe desde 06-16; fora do prefixo /acervo, a faixa não
  // tem item ativo a afirmar aqui).
  await enviar.click();
  await expect(page).toHaveURL(ENVIAR);
  await expect(page.getByRole("heading", { level: 1, name: ENVIAR_UM_RETORNO })).toBeVisible();
});

test("a Conta tem a seção Retornos com os dois links; cada um leva à sua tela", async ({
  page,
}) => {
  await entrar(page);
  await page.goto("/conta");
  await expect(page.getByRole("heading", { level: 1, name: "Conta" })).toBeVisible();

  await expect(page.getByRole("heading", { level: 2, name: SECAO_DA_CONTA })).toBeVisible();
  const enviar = page.getByRole("link", { name: ENVIAR_UM_RETORNO, exact: true });
  const meus = page.getByRole("link", { name: MEUS_RETORNOS, exact: true });
  await expect(enviar).toHaveCount(1);
  await expect(meus).toHaveCount(1);
  await expect(enviar).toHaveAttribute("href", ENVIAR);
  await expect(meus).toHaveAttribute("href", MEUS);
  expect((await enviar.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(44);
  expect((await meus.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(44);

  // "Enviar um retorno" abre o formulário.
  await enviar.click();
  await expect(page).toHaveURL(ENVIAR);
  await expect(page.getByRole("heading", { level: 1, name: ENVIAR_UM_RETORNO })).toBeVisible();

  // "Meus retornos" abre a lista (vazia para este Estudante: nada foi semeado nesta execução).
  await page.goto("/conta");
  await page.getByRole("link", { name: MEUS_RETORNOS, exact: true }).click();
  await expect(page).toHaveURL(MEUS);
  await expect(page.getByRole("heading", { level: 1, name: MEUS_RETORNOS })).toBeVisible();
});

test("nenhum item novo: a faixa segue com quatro e o Menu com seis (os cinco de antes mais Contribuir), sem as entradas do retorno neles", async ({
  page,
}) => {
  await entrar(page);
  await page.setViewportSize({ width: 390, height: 800 });
  await page.goto("/acervo");
  await expect(page.getByRole("heading", { level: 1, name: "Acervo" })).toBeVisible();

  // A faixa de 390 px: exatamente os QUATRO itens de sempre.
  const faixa = page.getByRole("navigation", { name: "Seções" }).filter({ visible: true });
  await expect(faixa.getByRole("link")).toHaveText(["Trilhas", "Acervo", "Mapa", "Caderno"]);

  // O Menu: os CINCO destinos de antes mais "Contribuir" (decisão do dono, 10/12/2026: item só da folha do Menu, depois da Conta, nunca na
  // faixa nem no cabeçalho); as entradas do retorno continuam fora dele.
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
  await expect(folha.getByRole("link", { name: ENVIAR_UM_RETORNO, exact: true })).toHaveCount(0);
  await expect(folha.getByRole("link", { name: MEUS_RETORNOS, exact: true })).toHaveCount(0);
});
