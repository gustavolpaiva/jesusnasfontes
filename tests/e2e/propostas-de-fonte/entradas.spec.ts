import { expect as esperar, type Page, test } from "@playwright/test";
import { ENTRADAS } from "../../../src/modules/propostas-de-fonte/textos";
import { esperarHidratado } from "../../support/hidratacao";
import { convidarParaTeste, emailDeTeste, entrarPorLink } from "../../support/login-e2e";

// As entradas do Estudante para a Fase 5 (plano 05-27; PROP-01, PROP-05; AD5-09, AD-15 da Fase 4; T-05-73): a seção
// "Falta uma Fonte?" no fim da página do Acervo com "Propor uma Fonte" e "Minhas propostas", e a seção "Propostas de
// fonte" da Conta com "Minhas propostas" — tudo por LINK nas páginas onde o Estudante já está, sem item novo na faixa
// de quatro itens nem no Menu de cinco. A seção existe nos DOIS estados da página do Acervo; a prova cobre o estado
// COM Fontes, o que o banco compartilhado da execução permite sem tocar em estado global (o estado vazio depende de
// não haver nenhuma Fonte publicada, e outros testes semeiam e publicam Fontes o tempo todo). Nada é semeado aqui:
// nenhum texto de Proposta existe nesta execução, então nada dele vai a log, erro ou endereço. O nome da seção da
// Conta vem do UI-SPEC da fase ("Propostas de fonte", fora das constantes de textos.ts); todo o resto, de ENTRADAS.
test.describe.configure({ mode: "default", timeout: 120_000 });
const expect = esperar.configure({ timeout: 30000 });

const PROPOR = "/acervo/propor";
const MINHAS = "/acervo/propostas";
// Nome da seção da Conta: fixado pelo UI-SPEC da Fase 5 (não há constante em textos.ts para ela).
const SECAO_DA_CONTA = "Propostas de fonte";

async function entrar(page: Page): Promise<void> {
  const email = emailDeTeste("entradas-05-27");
  await convidarParaTeste(email);
  await entrarPorLink(page, email);
}

const secaoDoAcervo = (page: Page) => page.locator('[data-slot="entradas-de-propostas"]');

test("o Acervo tem a seção no fim, com os dois links de 44 px; cada um leva à sua tela", async ({
  page,
}) => {
  await entrar(page);
  await page.goto("/acervo");
  await expect(page.getByRole("heading", { level: 1, name: "Acervo" })).toBeVisible();

  // A seção existe uma vez, com a frase da constante como título.
  const secao = secaoDoAcervo(page);
  await expect(secao).toHaveCount(1);
  await expect(secao.getByRole("heading", { level: 2, name: ENTRADAS.frase })).toBeVisible();

  // Os links: nome acessível e destino, na ordem (propor antes de minhas). O terceiro é a entrada do retorno (06-24, RET-01).
  const links = secao.getByRole("link");
  await expect(links).toHaveCount(3);
  await expect(links.nth(2)).toHaveAttribute("href", "/retornos/enviar");
  const propor = secao.getByRole("link", { name: ENTRADAS.proporUmaFonte, exact: true });
  const minhas = secao.getByRole("link", { name: ENTRADAS.minhasPropostas, exact: true });
  await expect(propor).toHaveAttribute("href", PROPOR);
  await expect(minhas).toHaveAttribute("href", MINHAS);
  expect((await minhas.boundingBox())?.y ?? 0).toBeGreaterThan(
    (await propor.boundingBox())?.y ?? 0,
  );
  for (const alvo of [propor, minhas]) {
    expect((await alvo.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(44);
  }

  // A seção vem DEPOIS da lista de Fontes (a entrada nasce onde o Estudante sente a falta, no fim da
  // página — nunca antes da lista): ordem lida do DOM desta render, na própria página.
  const depoisDaLista = await page.evaluate(() => {
    const grupos = document.querySelectorAll('[data-slot="grupo-nivel"]');
    const secaoDasEntradas = document.querySelector('[data-slot="entradas-de-propostas"]');
    const ultima = grupos.length > 0 ? grupos[grupos.length - 1] : null;
    if (!secaoDasEntradas || !ultima) return false;
    return Boolean(
      secaoDasEntradas.compareDocumentPosition(ultima) & Node.DOCUMENT_POSITION_PRECEDING,
    );
  });
  expect(depoisDaLista).toBe(true);

  // Cada link leva à sua tela; o item Acervo da faixa segue ativo sob o prefixo /acervo (AD5-09).
  await propor.click();
  await expect(page).toHaveURL(PROPOR);
  await expect(
    page.getByRole("heading", { level: 1, name: ENTRADAS.proporUmaFonte }),
  ).toBeVisible();
  await expect(
    page
      .getByRole("navigation", { name: "Seções" })
      .filter({ visible: true })
      .getByRole("link", { name: "Acervo" }),
  ).toHaveAttribute("aria-current", "page");

  await page.goto("/acervo");
  await secaoDoAcervo(page)
    .getByRole("link", { name: ENTRADAS.minhasPropostas, exact: true })
    .click();
  await expect(page).toHaveURL(MINHAS);
  await expect(
    page.getByRole("heading", { level: 1, name: ENTRADAS.minhasPropostas }),
  ).toBeVisible();
  await expect(
    page
      .getByRole("navigation", { name: "Seções" })
      .filter({ visible: true })
      .getByRole("link", { name: "Acervo" }),
  ).toHaveAttribute("aria-current", "page");
});

test("a Conta tem a seção Propostas de fonte com o link Minhas propostas, que leva à lista", async ({
  page,
}) => {
  await entrar(page);
  await page.goto("/conta");
  await expect(page.getByRole("heading", { level: 1, name: "Conta" })).toBeVisible();

  await expect(page.getByRole("heading", { level: 2, name: SECAO_DA_CONTA })).toBeVisible();
  const minhas = page.getByRole("link", { name: ENTRADAS.minhasPropostas, exact: true });
  await expect(minhas).toHaveCount(1);
  await expect(minhas).toHaveAttribute("href", MINHAS);
  expect((await minhas.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(44);
  await minhas.click();
  await expect(page).toHaveURL(MINHAS);
  await expect(
    page.getByRole("heading", { level: 1, name: ENTRADAS.minhasPropostas }),
  ).toBeVisible();
});

test("nenhum item novo: a faixa segue com quatro e o Menu com seis (os cinco de antes mais Contribuir), sem as entradas da proposta neles", async ({
  page,
}) => {
  await entrar(page);
  await page.setViewportSize({ width: 390, height: 800 });
  await page.goto("/acervo");
  await expect(page.getByRole("heading", { level: 1, name: "Acervo" })).toBeVisible();

  // A faixa de 390 px: exatamente os QUATRO itens de sempre (a Conta saiu para o Menu no plano 03-40).
  const faixa = page.getByRole("navigation", { name: "Seções" }).filter({ visible: true });
  await expect(faixa.getByRole("link")).toHaveText(["Trilhas", "Acervo", "Mapa", "Caderno"]);

  // O Menu: os CINCO destinos de antes mais "Contribuir" (decisão do dono, 10/12/2026: item só da folha do Menu, depois da Conta, nunca na
  // faixa nem no cabeçalho); as entradas da proposta continuam fora dele.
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
  await expect(folha.getByRole("link", { name: ENTRADAS.proporUmaFonte, exact: true })).toHaveCount(
    0,
  );
  await expect(
    folha.getByRole("link", { name: ENTRADAS.minhasPropostas, exact: true }),
  ).toHaveCount(0);
});
