import { randomBytes } from "node:crypto";
import { expect as esperar, test } from "@playwright/test";
import { entrarComoAdmin } from "../../support/login-admin-e2e";
import {
  convidarParaTeste,
  emailDeTeste,
  entrarPorLink,
  escrever,
  idDoUsuario,
} from "../../support/login-e2e";
import {
  limparRetornosPorPrefixo,
  type RetornosSemeados,
  semearRetornos,
} from "../../support/retornos-e2e";

// A fila de Retornos do Admin, só leitura (plano 06-14; RET-04; T-06-25, T-06-26). Os Retornos são SINTÉTICOS, semeados pela semente real
// (a decisão passa pela função do banco) no banco descartável da execução. Cada teste acha as SUAS linhas pelo prefixo, nunca pelo total.
test.describe.configure({ mode: "default", timeout: 120_000 });
const expect = esperar.configure({ timeout: 30000 });

const FILA = "/admin/retornos";
const MARCACAO = "<b>negrito-de-teste</b>";

let prefixo = "";
let semeados: RetornosSemeados;
let emailDoEstudante = "";
let idDaMarcacao = "";

// biome-ignore lint/correctness/noEmptyPattern: o Playwright exige o padrão de desestruturação no primeiro argumento
test.beforeAll(async ({}, info) => {
  prefixo = `Fila ${info.project.name} ${randomBytes(4).toString("hex")}`;
  emailDoEstudante = emailDeTeste("dono-de-retorno");
  await convidarParaTeste(emailDoEstudante);
  const estudanteId = await idDoUsuario(emailDoEstudante);
  semeados = await semearRetornos(prefixo, estudanteId, {
    pendentes: 2,
    acatados: 1,
    recusados: 1,
  });
  // Uma pendente a mais, com marcação e referência; inserida como dono e registrada para a limpeza por ID.
  const texto = `${prefixo} retorno com marcação ${MARCACAO} de teste.`;
  await escrever(
    `insert into privado.retorno (estudante_id, tipo, alvo, texto, referencia)
     values ($1, 'correcao', 'passagem', $2, 'Passagem de teste 9')`,
    [estudanteId, texto],
  );
  const { default: pg } = await import("pg");
  const c = new pg.Client({ connectionString: process.env.DATABASE_URL_OWNER });
  await c.connect();
  try {
    idDaMarcacao = (
      await c.query<{ id: string }>("select id from privado.retorno where texto = $1", [texto])
    ).rows[0]?.id as string;
  } finally {
    await c.end();
  }
  semeados.pendentes.push({ id: idDaMarcacao, texto });
});

test.afterAll(async () => {
  if (semeados) await limparRetornosPorPrefixo(prefixo, semeados);
});

const linhaDe = (page: import("@playwright/test").Page, trecho: string) =>
  page.locator('[data-slot="retorno-da-fila"]').filter({ hasText: trecho });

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
    await expect(pagina.locator('[data-slot="retorno-da-fila"]')).toHaveCount(0);
  } finally {
    await contexto.close();
  }
});

test("o Admin lê pendentes, acatados e recusados, sem e-mail, sem link e com a marcação literal", async ({
  page,
}) => {
  const admin = await entrarComoAdmin(page, "admin-fila-retornos");
  const semProblema: string[] = [];
  page.on("pageerror", (e) => semProblema.push(e.message));

  // Pendentes, o padrão (também com ?filtro= desconhecido).
  for (const url of [FILA, `${FILA}?filtro=qualquer`]) {
    await page.goto(url);
    await expect(page.getByRole("heading", { level: 1, name: "Retornos" })).toBeVisible();
    await expect(page.getByRole("link", { name: /^Pendentes/ })).toHaveAttribute(
      "aria-current",
      "true",
    );
    await expect(linhaDe(page, `${prefixo} retorno pendente 1`)).toHaveCount(1);
  }

  // Id curto de 8 hexadecimais; nenhum e-mail do Estudante nem do Admin; nenhum "@" de e-mail.
  const marcada = linhaDe(page, `${prefixo} retorno com marcação`);
  await expect(marcada).toHaveCount(1);
  await expect(marcada.locator("code").first()).toHaveText(/^[0-9a-f]{8}$/);
  const corpo = ((await page.locator("body").textContent()) ?? "").toLowerCase();
  expect(corpo).not.toContain(emailDoEstudante.toLowerCase());
  expect(corpo).not.toContain(admin.endereco.toLowerCase());
  expect(corpo).not.toMatch(/@convite\.example|@exemplo\.invalid/);
  await expect(linhaDe(page, `${prefixo} retorno acatado`)).toHaveCount(0);

  // A referência é texto, rotulada, sem ligação; a marcação do texto sai literal.
  await expect(marcada.getByText("Referência informada (texto)")).toBeVisible();
  await expect(marcada.locator('[data-slot="referencia"]')).toHaveText("Passagem de teste 9");
  await expect(marcada.locator("a")).toHaveCount(0);
  await expect(marcada.locator("b")).toHaveCount(0);
  await expect(marcada.locator('[data-slot="texto-do-retorno"]')).toContainText(MARCACAO);
  await expect(marcada).toContainText("Correção · Uma Passagem");
  // Controle positivo: a linha sem referência diz que não há.
  await expect(linhaDe(page, `${prefixo} retorno pendente 1`)).toContainText(
    "Nenhuma referência informada.",
  );

  // Acatados e recusados: selo, motivo da decisão e nenhum botão de decisão.
  const acatado = semeados.acatados[0];
  const recusado = semeados.recusados[0];
  if (!acatado || !recusado) throw new Error("semente sem decididos");
  await page.goto(`${FILA}?filtro=acatados`);
  await expect(page.getByRole("link", { name: /^Acatados/ })).toHaveAttribute(
    "aria-current",
    "true",
  );
  const la = linhaDe(page, acatado.texto);
  await expect(la).toHaveCount(1);
  await expect(la).toContainText(acatado.motivoDaDecisao);
  await expect(la.locator('[data-slot="selo-de-situacao"]')).toContainText("Acatado");
  await expect(linhaDe(page, recusado.texto)).toHaveCount(0);

  await page.goto(`${FILA}?filtro=recusados`);
  const lr = linhaDe(page, recusado.texto);
  await expect(lr).toHaveCount(1);
  await expect(lr).toContainText(recusado.motivoDaDecisao);
  await expect(lr.locator('[data-slot="selo-de-situacao"]')).toContainText("Recusado");
  await expect(page.getByRole("button", { name: /Acatar|Recusar/ })).toHaveCount(0);

  expect(semProblema).toEqual([]);
});

// Plano 06-46.1 (D2): os TRÊS filtros mostram a contagem (UI-SPEC tela 3). O banco é compartilhado, então a contagem é global: vale o
// formato exato "Rótulo (n)" e a cota inferior do que esta execução semeou (2 pendentes + 1 com marcação, 1 acatado, 1 recusado).
test("os três filtros da fila mostram a contagem", async ({ page }) => {
  await entrarComoAdmin(page, "admin-fila-retornos-contagem");
  await page.goto(FILA);
  const cotas: [string, number][] = [
    ["Pendentes", 3],
    ["Acatados", 1],
    ["Recusados", 1],
  ];
  for (const [rotulo, minimo] of cotas) {
    const texto = (
      (await page
        .getByRole("navigation", { name: "Filtro dos retornos" })
        .getByRole("link", { name: new RegExp(`^${rotulo}`) })
        .textContent()) ?? ""
    ).trim();
    const m = new RegExp(`^${rotulo} \\((\\d+)\\)$`).exec(texto);
    expect(m, `o filtro "${rotulo}" sem contagem: "${texto}"`).not.toBeNull();
    expect(Number(m?.[1])).toBeGreaterThanOrEqual(minimo);
  }
});
