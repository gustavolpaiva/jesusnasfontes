import { randomBytes } from "node:crypto";
import { mkdirSync } from "node:fs";
import { expect as esperar, type Locator, type Page, test } from "@playwright/test";
import { removerFichas, semearFichas } from "../../support/ficha-e2e";
import { esperarHidratado } from "../../support/hidratacao";
import {
  convidarParaTeste,
  emailDeTeste,
  entrarPorLink,
  escrever,
  idDoUsuario,
  lerTexto,
} from "../../support/login-e2e";
import { conferirBancoDescartavel } from "../../support/propostas-de-fonte-e2e";

// Crédito opcional a quem propôs a Fonte (migração 0065; pedido do dono, 10/12/2026), percurso REAL no navegador: o Estudante propõe com e
// sem crédito, a Proposta é aprovada e ligada a uma ficha verificada, a ficha mostra o nome escolhido (ou "um estudante"), e a retirada em
// Conta faz o nome sumir. A aprovação e a ligação entram por SQL do dono: a decisão do Admin e o painel têm seus próprios testes; aqui o
// que se prova é o que o Estudante vê. Só `--project=computador`.
// Critério das capturas (declarado ANTES de olhar): a caixa aparece desmarcada e, marcada, mostra o campo do nome com o contador; a linha
// "Fonte proposta por" aparece sob a edição consultada, legível e sem estourar a largura; o bloco de Conta lista a Proposta com o botão.
const PRAZO = Number(process.env.JNF_TIMEOUT_DO_TESTE ?? 120_000);
test.describe.configure({ mode: "default", timeout: PRAZO });
const expect = esperar.configure({ timeout: 30000 });

const PASTA_DAS_CAPTURAS =
  "/Users/gustavolopespaiva/dev/Jesus/.planning/phases/06-retorno-e-abertura/visual";
const NOME = "Maria de Teste";
const sufixo = randomBytes(4).toString("hex");

const propostas: string[] = [];
const tarefas: string[] = [];
let estudante = "";

test.afterAll(async () => {
  conferirBancoDescartavel(process.env.DATABASE_URL_OWNER);
  if (tarefas.length > 0) {
    await escrever("delete from admin.tarefa_de_ficha where id = any($1::uuid[])", [
      `{${tarefas.join(",")}}`,
    ]);
  }
  if (propostas.length > 0) {
    await escrever("delete from privado.proposta_de_fonte where id = any($1::uuid[])", [
      `{${propostas.join(",")}}`,
    ]);
  }
  await removerFichas(sufixo);
});

const campo = (page: Page, nome: string) => page.getByLabel(nome, { exact: true });
const botao = (page: Page) => page.getByRole("button", { name: "Enviar proposta", exact: true });

async function captura(page: Page, nome: string, esperar: Locator) {
  mkdirSync(PASTA_DAS_CAPTURAS, { recursive: true });
  for (const largura of [390, 1280]) {
    await page.setViewportSize({ width: largura, height: 900 });
    // Depois de redimensionar, a página pode reaparecer em carregamento: só se captura com o conteúdo de volta.
    await expect(esperar).toBeVisible();
    await expect(page.locator('[data-slot="skeleton"], [aria-busy="true"]')).toHaveCount(0);
    await page.waitForTimeout(500);
    await page.screenshot({
      path: `${PASTA_DAS_CAPTURAS}/credito-${nome}-${largura}.png`,
      fullPage: true,
    });
  }
}

async function propor(page: Page, titulo: string, creditoNome?: string) {
  await page.goto("/acervo/propor");
  await esperarHidratado(botao(page));
  await campo(page, "Autor").fill("Autor de teste");
  await campo(page, "Título").fill(titulo);
  await campo(page, "Edição").fill("Edição de teste");
  await campo(page, "Motivo").fill("Motivo de teste.");
  const caixa = page.getByRole("checkbox", { name: "Quero ser creditado(a) no Acervo" });
  await expect(caixa).not.toBeChecked();
  if (creditoNome !== undefined) {
    await caixa.check();
    await campo(page, "Nome para o crédito").fill(creditoNome);
    await captura(page, "formulario-marcado", campo(page, "Nome para o crédito"));
  }
  await botao(page).click();
  await expect(page.getByRole("heading", { name: "Proposta enviada" })).toBeVisible();
  const id = await lerTexto(
    "select id::text as t from privado.proposta_de_fonte where titulo = $1",
    [titulo],
  );
  propostas.push(id);
  return id;
}

/** A aprovação e a ligação à ficha, como dono do banco (o Admin tem os próprios testes). */
async function aprovarELigar(propostaId: string, slug: string) {
  await escrever(
    `insert into admin.decisao_de_proposta_de_fonte (proposta_id, decisao, motivo) values ($1, 'aprovada', 'Vale a ficha.')`,
    [propostaId],
  );
  await escrever(
    `insert into admin.tarefa_de_ficha (proposta_id, autor, titulo, edicao, de_proposta, fonte_id)
     select p.id, p.autor, p.titulo, p.edicao, true, (select id from acervo.fonte where slug = $2)
       from privado.proposta_de_fonte p where p.id = $1`,
    [propostaId, slug],
  );
  tarefas.push(
    await lerTexto("select id::text as t from admin.tarefa_de_ficha where proposta_id = $1", [
      propostaId,
    ]),
  );
}

test("propor com crédito, aprovar, ver o nome na ficha, retirar em Conta e ver sair", async ({
  page,
}) => {
  const fichas = await semearFichas(sufixo);
  const email = emailDeTeste("credito");
  await convidarParaTeste(email);
  await entrarPorLink(page, email);
  estudante = await idDoUsuario(email);

  const tituloCom = `Obra com crédito ${sufixo}`;
  const tituloSem = `Obra sem crédito ${sufixo}`;
  const com = await propor(page, tituloCom, NOME);
  const sem = await propor(page, tituloSem);

  // O banco guardou o nome só da que pediu; o e-mail da conta não está em lugar nenhum do crédito.
  expect(
    await lerTexto("select nome as t from privado.credito_de_proposta where proposta_id = $1", [
      com,
    ]),
  ).toBe(NOME);
  expect(
    await lerTexto(
      "select count(*)::text as t from privado.credito_de_proposta where proposta_id = $1",
      [sem],
    ),
  ).toBe("0");

  await aprovarELigar(com, fichas.slugs.completa);
  await aprovarELigar(sem, fichas.slugs.enxuta);

  // A ficha com crédito mostra o nome escolhido, como texto.
  await page.goto(`/acervo/${fichas.slugs.completa}`);
  const linha = page.locator('[data-slot="credito-da-ficha"]');
  await expect(linha).toHaveText(`Fonte proposta por ${NOME}`);
  expect(await page.content()).not.toContain(email);
  await captura(page, "ficha-com-credito", linha);

  // A ficha da Proposta sem crédito mostra "um estudante".
  await page.goto(`/acervo/${fichas.slugs.enxuta}`);
  await expect(page.locator('[data-slot="credito-da-ficha"]')).toHaveText(
    "Fonte proposta por um estudante do Jesus nas Fontes",
  );
  // Uma ficha que não veio de Proposta não tem a linha.
  await page.goto(`/acervo/${fichas.slugs.alterada}`);
  await expect(page.locator('[data-slot="credito-da-ficha"]')).toHaveCount(0);

  // Conta: o bloco lista só a Proposta com crédito; retirar o faz sumir.
  await page.goto("/conta");
  const bloco = page.locator('[data-slot="creditos-da-conta"]');
  await expect(bloco).toContainText(tituloCom);
  await expect(bloco).not.toContainText(tituloSem);
  await captura(page, "conta", bloco);
  await bloco.getByRole("button", { name: "Retirar o crédito" }).click();
  await expect(page.locator('[data-slot="creditos-da-conta"]')).toHaveCount(0);
  expect(
    await lerTexto(
      "select count(*)::text as t from privado.credito_de_proposta where proposta_id = $1",
      [com],
    ),
  ).toBe("0");

  // E a ficha passa a mostrar `um estudante`.
  await page.goto(`/acervo/${fichas.slugs.completa}`);
  await expect(page.locator('[data-slot="credito-da-ficha"]')).toHaveText(
    "Fonte proposta por um estudante do Jesus nas Fontes",
  );
  expect(estudante).not.toBe("");
});

test("a caixa de crédito marcada sem nome recusa o envio e aponta o campo; nada é gravado", async ({
  page,
}) => {
  const email = emailDeTeste("credito-vazio");
  await convidarParaTeste(email);
  await entrarPorLink(page, email);
  await page.goto("/acervo/propor");
  await esperarHidratado(botao(page));
  const titulo = `Obra sem nome ${sufixo}`;
  await campo(page, "Autor").fill("Autor de teste");
  await campo(page, "Título").fill(titulo);
  await campo(page, "Edição").fill("Edição de teste");
  await campo(page, "Motivo").fill("Motivo de teste.");
  await page.getByRole("checkbox", { name: "Quero ser creditado(a) no Acervo" }).check();
  await botao(page).click();
  await expect(page.getByText("Escreva o nome para o crédito")).toBeVisible();
  await campo(page, "Nome para o crédito").fill("a@b.com");
  await botao(page).click();
  await expect(page.getByText("sem e-mail nem endereço de internet").first()).toBeVisible();
  expect(
    await lerTexto("select count(*)::text as t from privado.proposta_de_fonte where titulo = $1", [
      titulo,
    ]),
  ).toBe("0");
});
