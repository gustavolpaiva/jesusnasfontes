import { randomBytes } from "node:crypto";
import { expect as esperar, type Page, test } from "@playwright/test";
import { seguirAteAchar } from "../../support/fila-paginada";
import { entrarComoAdmin } from "../../support/login-admin-e2e";
import {
  convidarParaTeste,
  emailDeTeste,
  entrarPorLink,
  escrever,
  idDoUsuario,
} from "../../support/login-e2e";
import {
  limparPropostasSemeadas,
  type Semeadas,
  semearPropostas,
} from "../../support/propostas-de-fonte-e2e";

// A fila de Propostas do Admin, só leitura (plano 05-16; PROP-03; AD5-04, AD5-07; T-05-45 a T-05-48). As Propostas são SINTÉTICAS,
// semeadas pela função real da semente (a decisão passa pela função do banco) no banco descartável da execução; o Estudante dono é
// sintético. Cada teste acha as SUAS linhas pelo prefixo, nunca afirma o total (o banco é compartilhado entre os testes).
test.describe.configure({ mode: "default", timeout: 120_000 });
const expect = esperar.configure({ timeout: 30000 });

const FILA = "/admin/acervo/propostas";
const ENDERECO = "https://exemplo.invalid/obra";
const MARCACAO = "<b>negrito-de-teste</b>";

let prefixo = "";
let semeadas: Semeadas;
let emailDoEstudante = "";
let tituloLongo = "";

// biome-ignore lint/correctness/noEmptyPattern: o Playwright exige o padrão de desestruturação no primeiro argumento
test.beforeAll(async ({}, info) => {
  prefixo = `Fila ${info.project.name} ${randomBytes(4).toString("hex")}`;
  emailDoEstudante = emailDeTeste("dono-de-proposta");
  await convidarParaTeste(emailDoEstudante);
  const estudanteId = await idDoUsuario(emailDoEstudante);
  semeadas = await semearPropostas({
    estudanteId,
    prefixo,
    pendentes: 1,
    aprovadas: 1,
    recusadas: 1,
  });
  // Uma pendente a mais, com endereço e marcação no motivo (a semente não os grava): inserida como dono e registrada para a limpeza.
  const titulo = `${prefixo} obra pendente 2`;
  await escrever(
    `insert into privado.proposta_de_fonte (estudante_id, autor, titulo, edicao, motivo, endereco)
     values ($1, 'Autor de teste 9', $2, 'Edição de teste 9', $3, $4)`,
    [estudanteId, titulo, `Motivo ${MARCACAO} de teste.`, ENDERECO],
  );
  // Uma terceira, longa: motivo de muitas linhas e endereço de 300 caracteres sem espaço (quebra e recorte).
  tituloLongo = `${prefixo} obra pendente longa`;
  await escrever(
    `insert into privado.proposta_de_fonte (estudante_id, autor, titulo, edicao, motivo, endereco)
     values ($1, 'Autor de teste 8', $2, 'Edição de teste 8', $3, $4)`,
    [
      estudanteId,
      tituloLongo,
      Array.from({ length: 30 }, (_, i) => `Frase ${i + 1} do motivo longo de teste.`).join(" "),
      `https://exemplo.invalid/${"a".repeat(300 - "https://exemplo.invalid/".length)}`,
    ],
  );
  const { default: pg } = await import("pg");
  const c = new pg.Client({ connectionString: process.env.DATABASE_URL_OWNER });
  await c.connect();
  try {
    for (const t of [titulo, tituloLongo]) {
      const id = (
        await c.query<{ id: string }>(
          "select id from privado.proposta_de_fonte where titulo = $1",
          [t],
        )
      ).rows[0]?.id as string;
      semeadas.pendentes.push({ id, autor: "Autor de teste", titulo: t, edicao: "", motivo: "" });
    }
  } finally {
    await c.end();
  }
});

test.afterAll(async () => {
  if (semeadas) await limparPropostasSemeadas(prefixo, semeadas);
});

const linhaDe = (page: Page, titulo: string) =>
  page.locator('[data-slot="proposta-da-fila"]').filter({ hasText: titulo });

test("anônimo vai à entrada e Estudante comum recebe a 404 sem sinal da área", async ({
  browser,
  page,
}) => {
  await page.goto(FILA);
  await expect(page).toHaveURL(/\/entrar/);

  const estudante = emailDeTeste("estudante-comum");
  await convidarParaTeste(estudante);
  const contexto = await browser.newContext();
  const pagina = await contexto.newPage();
  try {
    await entrarPorLink(pagina, estudante);
    const resposta = await pagina.goto(FILA);
    expect(resposta?.status()).toBe(404);
    await expect(
      pagina.getByRole("heading", { level: 1, name: "Página não encontrada" }),
    ).toBeVisible();
    await expect(pagina.getByText("Propostas de fonte")).toHaveCount(0);
    await expect(pagina.locator('[data-slot="proposta-da-fila"]')).toHaveCount(0);
  } finally {
    await contexto.close();
  }
});

test("o Admin lê pendentes, aprovadas e recusadas, sem e-mail, sem link e com a marcação literal", async ({
  page,
}) => {
  const admin = await entrarComoAdmin(page, "admin-fila");
  const semProblema: string[] = [];
  page.on("pageerror", (e) => semProblema.push(e.message));

  // Pendentes, o padrão (também com ?filtro= desconhecido).
  for (const url of [FILA, `${FILA}?filtro=qualquer`]) {
    await page.goto(url);
    await expect(page.getByRole("heading", { level: 1, name: "Propostas de fonte" })).toBeVisible();
    await expect(page.getByRole("link", { name: /^Pendentes/ })).toHaveAttribute(
      "aria-current",
      "true",
    );
    // Pendentes saem da mais antiga para a mais nova e a página seguinte SUBSTITUI a anterior (cursor): pendentes deixadas por outros
    // testes em paralelo empurram as desta execução para depois da primeira página (medido: 0 linhas, rodada completa de 14/12).
    await seguirAteAchar(page, linhaDe(page, `${prefixo} obra pendente 1`));
    await expect(linhaDe(page, `${prefixo} obra pendente 1`)).toHaveCount(1);
  }
  // Controle positivo: a linha sem endereço diz que não há (lida aqui, enquanto a pendente 1 está na página).
  await expect(linhaDe(page, `${prefixo} obra pendente 1`)).toContainText(
    "Nenhum endereço informado.",
  );

  // Todas as pendentes pelo prefixo: sem e-mail do Estudante nem do Admin, identificador de 8 hexadecimais.
  const linha = linhaDe(page, `${prefixo} obra pendente 2`);
  // A pendente 2 é mais nova que a 1: está na mesma página ou numa seguinte.
  await seguirAteAchar(page, linha);
  await expect(linha).toHaveCount(1);
  await expect(linha.locator("code").first()).toHaveText(/^[0-9a-f]{8}$/);
  const corpo = ((await page.locator("body").textContent()) ?? "").toLowerCase();
  expect(corpo).not.toContain(emailDoEstudante.toLowerCase());
  expect(corpo).not.toContain(admin.endereco.toLowerCase());
  expect(corpo).not.toMatch(/@convite\.example|@exemplo\.invalid/);
  await expect(linhaDe(page, `${prefixo} obra aprovada`)).toHaveCount(0);

  // O endereço é texto, rotulado, sem ligação; a marcação do motivo sai literal.
  await expect(linha.getByText("Endereço informado (o sistema não o abre)")).toBeVisible();
  await expect(linha.locator('[data-slot="endereco"]')).toHaveText(ENDERECO);
  await expect(page.locator('a[href*="exemplo.invalid"]')).toHaveCount(0);
  await expect(linha.locator("a")).toHaveCount(0);
  await expect(linha.locator("b")).toHaveCount(0);
  await expect(linha.locator('[data-slot="motivo-da-proposta"]')).toContainText(MARCACAO);

  // Aprovadas: selo da tarefa de ficha e o motivo da decisão.
  const aprovada = semeadas.aprovadas[0];
  const recusada = semeadas.recusadas[0];
  if (!aprovada || !recusada) throw new Error("semente sem decididas");
  await page.goto(`${FILA}?filtro=aprovadas`);
  await expect(page.getByRole("link", { name: /^Aprovadas/ })).toHaveAttribute(
    "aria-current",
    "true",
  );
  const la = linhaDe(page, aprovada.titulo);
  await seguirAteAchar(page, la);
  await expect(la).toHaveCount(1);
  await expect(la.getByText("Tarefa de ficha em rascunho")).toBeVisible();
  await expect(la).toContainText(aprovada.motivoDaDecisao);
  await expect(la).toContainText("Aprovada");
  await expect(linhaDe(page, recusada.titulo)).toHaveCount(0);

  // Recusadas: o motivo da decisão e nenhum selo de tarefa.
  await page.goto(`${FILA}?filtro=recusadas`);
  const lr = linhaDe(page, recusada.titulo);
  await seguirAteAchar(page, lr);
  await expect(lr).toHaveCount(1);
  await expect(lr).toContainText(recusada.motivoDaDecisao);
  await expect(lr).toContainText("Recusada");
  await expect(lr.getByText("Tarefa de ficha em rascunho")).toHaveCount(0);
  await expect(page.getByRole("button", { name: /Aprovar|Recusar/ })).toHaveCount(0);

  expect(semProblema).toEqual([]);
});

// Conferência visual (G7, visual-verification-gate): critério declarado ANTES de olhar. Em 320, 390, 768 e 1280: sem rolagem horizontal; um
// só h1; filtros com 44 px de altura; selo de situação com palavra; endereço longo quebrado dentro da coluna; o motivo longo recortado
// e aberto por UM clique em "Ler o motivo completo". Capturas só se `JNF_CAPTURAS_DIR` existir (o e2e comum não grava imagem).
for (const largura of [320, 390, 768, 1280]) {
  test(`a fila cabe em ${largura} px e o motivo longo abre com um clique`, async ({ page }) => {
    await entrarComoAdmin(page, `admin-fila-${largura}`);
    await page.setViewportSize({ width: largura, height: 900 });
    await page.goto(FILA);
    const longa = linhaDe(page, tituloLongo);
    // A mesma fila paginada por cursor: a linha desta execução pode estar depois da primeira página.
    await seguirAteAchar(page, longa);
    await expect(longa).toHaveCount(1);
    expect(await page.locator("h1").count()).toBe(1);
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    ).toBe(true);
    for (const f of await page.locator('[data-slot="filtro-propostas-item"]').all()) {
      await expect(f).toBeVisible();
      await expect
        .poll(async () => (await f.boundingBox())?.height ?? 0)
        .toBeGreaterThanOrEqual(44);
    }
    await expect(longa.locator('[data-slot="selo-de-situacao"]')).toContainText("Pendente");
    const endereco = longa.locator('[data-slot="endereco"]');
    const caixa = await endereco.boundingBox();
    expect(caixa).not.toBeNull();
    expect((caixa?.x ?? 0) + (caixa?.width ?? 0)).toBeLessThanOrEqual(largura);

    // Controle positivo: recortado ANTES do clique (mediu a altura do que devia), maior DEPOIS.
    const motivo = longa.locator('[data-slot="motivo-da-proposta"] p');
    const antes = (await motivo.boundingBox())?.height ?? 0;
    expect(antes).toBeGreaterThan(0);
    const gatilho = longa.getByText("Ler o motivo completo");
    await expect(gatilho).toBeVisible();
    await gatilho.click();
    await expect.poll(async () => (await motivo.boundingBox())?.height ?? 0).toBeGreaterThan(antes);
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    ).toBe(true);

    const dir = process.env.JNF_CAPTURAS_DIR;
    if (dir) await page.screenshot({ path: `${dir}/05-16-fila-${largura}.png`, fullPage: true });
  });
}
