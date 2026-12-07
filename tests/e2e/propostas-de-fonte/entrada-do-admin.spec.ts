import { randomBytes } from "node:crypto";
import { expect as esperar, type Page, test } from "@playwright/test";
import {
  ADMIN_ENTRADA,
  textoDaContagemDePendentes,
} from "../../../src/modules/propostas-de-fonte/textos";
import { esperarHidratado } from "../../support/hidratacao";
import { entrarComoAdmin } from "../../support/login-admin-e2e";
import {
  convidarParaTeste,
  emailDeTeste,
  entrarPorLink,
  idDoUsuario,
} from "../../support/login-e2e";
import {
  limparPropostasSemeadas,
  type Semeadas,
  semearPropostas,
} from "../../support/propostas-de-fonte-e2e";
import { criarSessaoDeTeste } from "../../support/sessao-admin-banco";

// A entrada do Admin para a fila de Propostas (plano 05-28; PROP-03; AD5-09, AD5-12; T-05-74, T-05-75): a linha
// "Propostas de fonte" na entrada da Administração com a contagem de pendentes (o ÚNICO aviso de Proposta nova) e o
// destino no Menu. As Propostas são SINTÉTICAS, semeadas pela semente real no banco descartável da execução, e a
// decisão passa pela função real do banco com a sessão de um Admin de teste. O banco é compartilhado e a contagem é GLOBAL
// (outro spec semeia, decide e limpa no meio), então aqui só se afirma o que vale sob concorrência: o formato do texto e uma
// COTA INFERIOR (a contagem cobre as pendentes desta execução). A prova EXATA (+2, −1, falha que some) mora em
// tests/integration/propostas-de-fonte/entrada-do-admin-contagem.test.ts, em banco exclusivo. Nenhum texto de Proposta vai
// para log, erro ou endereço; o Estudante aparece, na fila, só pelo identificador curto.
test.describe.configure({ mode: "default", timeout: 120_000 });
const expect = esperar.configure({ timeout: 30000 });

const FILA = "/admin/acervo/propostas";

let prefixo = "";
let estudanteId = "";
let semeadas: Semeadas | null = null;

// biome-ignore lint/correctness/noEmptyPattern: o Playwright exige o padrão de desestruturação no primeiro argumento
test.beforeAll(async ({}, info) => {
  prefixo = `Entrada ${info.project.name} ${randomBytes(4).toString("hex")}`;
  const email = emailDeTeste("dono-da-entrada");
  await convidarParaTeste(email);
  estudanteId = await idDoUsuario(email);
});

test.afterAll(async () => {
  if (semeadas) await limparPropostasSemeadas(prefixo, semeadas);
});

const linhaDaEntrada = (page: Page) =>
  page
    .locator('[data-slot="areas-de-administracao"] li')
    .filter({ hasText: ADMIN_ENTRADA.destino });

/** A contagem da linha: "Nenhuma pendência" vale 0; o resto tem de ser o texto EXATO da constante (singular só com 1) e positivo. */
async function lerContagem(page: Page): Promise<number> {
  const texto = ((await linhaDaEntrada(page).locator("span").textContent()) ?? "").trim();
  if (texto === ADMIN_ENTRADA.nenhuma) return 0;
  const m = /^(\d+) /.exec(texto);
  if (!m) throw new Error("a linha da entrada não trouxe a contagem");
  const n = Number(m[1]);
  expect(n).toBeGreaterThan(0);
  expect(texto).toBe(textoDaContagemDePendentes(n));
  return n;
}

/** Abre /admin e devolve a contagem de pendentes da linha "Propostas de fonte" (uma só, como as outras áreas). */
async function abrirEntrada(page: Page): Promise<number> {
  await page.goto("/admin");
  await expect(page.getByRole("heading", { level: 1, name: "Administração" })).toBeVisible();
  await expect(linhaDaEntrada(page)).toHaveCount(1);
  return lerContagem(page);
}

test("a entrada e o Menu do Admin: a linha com a contagem, o destino, e os dois levam à fila", async ({
  page,
}) => {
  await entrarComoAdmin(page, "admin-entrada");
  const semProblema: string[] = [];
  page.on("pageerror", (e) => semProblema.push(e.message));

  // Sob concorrência a contagem global não se afirma por igualdade: a linha existe uma vez, o texto é o exato da constante para o
  // n lido, e n é COTA INFERIOR das pendentes desta execução que seguem pendentes (nunca igualdade).
  semeadas = await semearPropostas({
    estudanteId,
    prefixo,
    pendentes: 2,
    aprovadas: 0,
    recusadas: 0,
  });
  expect(await abrirEntrada(page)).toBeGreaterThanOrEqual(2);

  // Uma é decidida pela função real do banco, com a sessão de um Admin de teste com segundo fator: resta 1 desta execução.
  const alvo = semeadas.pendentes[0];
  if (!alvo) throw new Error("semente sem pendente");
  const { default: pg } = await import("pg");
  const c = new pg.Client({ connectionString: process.env.DATABASE_URL_OWNER });
  await c.connect();
  try {
    const admin = await criarSessaoDeTeste(c, "admin-com-segundo-fator");
    await c.query("select admin.decidir_proposta_de_fonte($1, $2, 'recusada', $3)", [
      admin.sessaoId,
      alvo.id,
      "Motivo de teste do e2e da entrada da Administração.",
    ]);
  } finally {
    await c.end();
  }
  expect(await abrirEntrada(page)).toBeGreaterThanOrEqual(1);

  // A linha da entrada leva à fila: o link vale sozinho, sem depender da contagem.
  await page.getByRole("link", { name: ADMIN_ENTRADA.destino, exact: true }).click();
  await expect(page).toHaveURL(FILA);
  await expect(page.getByRole("heading", { level: 1, name: ADMIN_ENTRADA.destino })).toBeVisible();

  // O Menu: o bloco Administração traz o destino uma vez, com o href certo, de 44 px, e leva à fila.
  const botao = page.getByRole("button", { name: "Abrir menu" });
  await esperarHidratado(botao);
  await botao.click();
  const destino = page
    .getByRole("dialog", { name: "Menu" })
    .locator('[data-slot="menu-administracao"]')
    .getByRole("link", { name: ADMIN_ENTRADA.destino });
  await expect(destino).toHaveCount(1);
  await expect(destino).toHaveAttribute("href", FILA);
  expect((await destino.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(44);
  await destino.click();
  await expect(page).toHaveURL(FILA);
  await expect(page.getByRole("heading", { level: 1, name: ADMIN_ENTRADA.destino })).toBeVisible();

  expect(semProblema).toEqual([]);
});

test("o Estudante comum não vê o destino no Menu nem a linha, e /admin dá a 404 sem sinal da área", async ({
  browser,
}) => {
  const estudante = emailDeTeste("estudante-sem-entrada");
  await convidarParaTeste(estudante);
  const contexto = await browser.newContext();
  const pagina = await contexto.newPage();
  try {
    await entrarPorLink(pagina, estudante);
    const resposta = await pagina.goto("/admin");
    expect(resposta?.status()).toBe(404);
    await expect(
      pagina.getByRole("heading", { level: 1, name: "Página não encontrada" }),
    ).toBeVisible();
    await expect(pagina.getByText(ADMIN_ENTRADA.destino)).toHaveCount(0);
    await expect(pagina.getByRole("link", { name: ADMIN_ENTRADA.destino })).toHaveCount(0);

    // O Menu do Estudante: abre, e o destino do Admin não está nele.
    await pagina.goto("/acervo");
    const botao = pagina.getByRole("button", { name: "Abrir menu" });
    await esperarHidratado(botao);
    await botao.click();
    const menu = pagina.getByRole("dialog", { name: "Menu" });
    await expect(menu).toBeVisible();
    await expect(menu.getByRole("link", { name: ADMIN_ENTRADA.destino })).toHaveCount(0);
  } finally {
    await contexto.close();
  }
});
