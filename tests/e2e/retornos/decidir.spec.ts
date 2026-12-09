import { randomBytes } from "node:crypto";
import { expect as esperar, type Locator, type Page, test } from "@playwright/test";
import { esperarHidratado } from "../../support/hidratacao";
import { entrarComoAdmin } from "../../support/login-admin-e2e";
import {
  contar,
  convidarParaTeste,
  emailDeTeste,
  idDoUsuario,
  lerTexto,
} from "../../support/login-e2e";
import { vencerSegundoFatorDe } from "../../support/propostas-de-fonte-e2e";
import {
  limparRetornosPorPrefixo,
  type RetornosSemeados,
  semearRetornos,
} from "../../support/retornos-e2e";
import { confirmarSegundoFator } from "../../support/segundo-fator-e2e";

// A decisão do Retorno pelo painel do Admin (plano 06-17; RET-05; AD6-03, AD6-35; T-06-30, T-06-31). Os Retornos são SINTÉTICOS, semeados
// pela semente real no banco descartável da execução (5 pendentes de um só Estudante: o teto do banco). Cada teste usa a SUA linha,
// achada pelo prefixo; a limpeza apaga só o que foi semeado, por ID.
test.describe.configure({ mode: "default", timeout: 120_000 });
const expect = esperar.configure({ timeout: 30000 });

const FILA = "/admin/retornos";
const MOTIVO_OK = "Vale registrar: o relato é claro e procede.";
const AVISO_ACATADO = "Retorno acatado. O Estudante vai ver o motivo.";
const AVISO_RECUSADO = "Retorno recusado. O Estudante vai ver o motivo.";

let prefixo = "";
let semeados: RetornosSemeados;

// biome-ignore lint/correctness/noEmptyPattern: o Playwright exige o padrão de desestruturação no primeiro argumento
test.beforeAll(async ({}, info) => {
  prefixo = `Decide ${info.project.name} ${randomBytes(4).toString("hex")}`;
  const email = emailDeTeste("dono-decide-retorno");
  await convidarParaTeste(email);
  const estudanteId = await idDoUsuario(email);
  semeados = await semearRetornos(prefixo, estudanteId, {
    pendentes: 5,
    acatados: 0,
    recusados: 0,
  });
});

test.afterAll(async () => {
  if (semeados) await limparRetornosPorPrefixo(prefixo, semeados);
});

const textoDe = (n: number) => {
  const p = semeados.pendentes[n - 1];
  if (!p) throw new Error(`Retorno ${n} não semeado`);
  return p;
};
const linhaDe = (page: Page, trecho: string) =>
  page.locator('[data-slot="retorno-da-fila"]').filter({ hasText: trecho });
const dialogo = (page: Page) => page.getByRole("alertdialog");

async function abrir(page: Page, trecho: string, verbo: "Acatar" | "Recusar"): Promise<Locator> {
  const botao = linhaDe(page, trecho).getByRole("button", { name: verbo, exact: true });
  await esperarHidratado(botao);
  await expect(botao).toBeEnabled();
  await botao.click();
  await expect(dialogo(page)).toBeVisible();
  return botao;
}

const decisaoNoBanco = (id: string) =>
  lerTexto(
    "select coalesce((select decisao || '|' || motivo from admin.decisao_de_retorno where retorno_id = $1), 'nenhuma') as t",
    [id],
  );
const decisoes = (id: string) =>
  contar("select count(*) as n from admin.decisao_de_retorno where retorno_id = $1", [id]);

test("acatar com motivo grava uma decisão e o retorno vai a Acatados", async ({ page }) => {
  await entrarComoAdmin(page, "admin-decide-acata");
  const r = textoDe(1);
  expect(await decisoes(r.id)).toBe(0);
  await page.goto(FILA);
  await abrir(page, r.texto, "Acatar");
  const d = dialogo(page);
  await expect(d.getByRole("heading", { name: "Acatar o retorno?" })).toBeVisible();
  await expect(d.getByRole("button", { name: "Cancelar" })).toBeFocused();
  await d.getByLabel("Motivo da decisão").fill(MOTIVO_OK);
  await d.getByRole("button", { name: "Acatar", exact: true }).click();

  await expect(page.getByRole("status").filter({ hasText: AVISO_ACATADO })).toBeVisible();
  await expect(dialogo(page)).toHaveCount(0);
  await expect(linhaDe(page, r.texto)).toHaveCount(0);
  expect(await decisaoNoBanco(r.id)).toBe(`acatado|${MOTIVO_OK}`);

  await page.goto(`${FILA}?filtro=acatados`);
  const la = linhaDe(page, r.texto);
  await expect(la).toHaveCount(1);
  await expect(la).toContainText(MOTIVO_OK);
  // Controle negativo: decidido não mostra botões de decisão.
  await expect(la.getByRole("button", { name: /Acatar|Recusar/ })).toHaveCount(0);
});

test("recusar com motivo grava uma decisão e o retorno vai a Recusados", async ({ page }) => {
  await entrarComoAdmin(page, "admin-decide-recusa");
  const r = textoDe(2);
  await page.goto(FILA);
  await abrir(page, r.texto, "Recusar");
  const d = dialogo(page);
  await expect(d.getByRole("heading", { name: "Recusar o retorno?" })).toBeVisible();
  await d.getByLabel("Motivo da decisão").fill("Já está previsto para outra fase do site.");
  await d.getByRole("button", { name: "Recusar", exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: AVISO_RECUSADO })).toBeVisible();
  expect(await decisaoNoBanco(r.id)).toBe("recusado|Já está previsto para outra fase do site.");
  await page.goto(`${FILA}?filtro=recusados`);
  await expect(linhaDe(page, r.texto)).toHaveCount(1);
});

test("motivo de 2 e de 1.001 caracteres desabilita o botão e nada é gravado; 3 e 1.000 valem (controle positivo)", async ({
  page,
}) => {
  await entrarComoAdmin(page, "admin-decide-curto-retorno");
  const r = textoDe(3);
  await page.goto(FILA);
  const gatilho = await abrir(page, r.texto, "Recusar");
  const d = dialogo(page);
  const campo = d.getByLabel("Motivo da decisão");
  const confirmar = d.getByRole("button", { name: "Recusar", exact: true });

  await campo.fill("ab");
  await expect(d.getByText("Escreva o motivo, com pelo menos 3 caracteres.")).toBeVisible();
  await expect(confirmar).toBeDisabled();
  await campo.fill("x".repeat(1001));
  await expect(d.getByText("1.001 de 1.000 caracteres")).toBeVisible();
  await expect(confirmar).toBeDisabled();
  // AD6-35: o contador mede depois do colapso de espaços; "   a " vale 1 caractere útil e é recusado.
  await campo.fill("   a      b   ");
  await expect(d.getByText("3 de 1.000 caracteres")).toBeVisible();
  await expect(confirmar).toBeEnabled();
  await campo.fill("   a   ");
  await expect(d.getByText("1 de 1.000 caracteres")).toBeVisible();
  await expect(confirmar).toBeDisabled();
  expect(await decisoes(r.id)).toBe(0);

  await page.keyboard.press("Escape");
  await expect(dialogo(page)).toHaveCount(0);
  await expect(gatilho).toBeFocused();
  expect(await decisoes(r.id)).toBe(0);

  await abrir(page, r.texto, "Recusar");
  await dialogo(page).getByLabel("Motivo da decisão").fill("m".repeat(1000));
  await dialogo(page).getByRole("button", { name: "Recusar", exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: AVISO_RECUSADO })).toBeVisible();
  expect(await decisoes(r.id)).toBe(1);
});

test("duas abas: uma decide, a outra vê já decidido e o banco tem uma decisão só", async ({
  context,
  page,
}) => {
  await entrarComoAdmin(page, "admin-decide-abas-retorno");
  const r = textoDe(4);
  const outraAba = await context.newPage();
  await page.goto(FILA);
  await outraAba.goto(FILA);
  await abrir(page, r.texto, "Acatar");
  await abrir(outraAba, r.texto, "Recusar");
  await dialogo(page).getByLabel("Motivo da decisão").fill("Primeira aba acata este retorno.");
  await dialogo(outraAba).getByLabel("Motivo da decisão").fill("Segunda aba recusa este retorno.");
  await dialogo(page).getByRole("button", { name: "Acatar", exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: AVISO_ACATADO })).toBeVisible();

  await dialogo(outraAba).getByRole("button", { name: "Recusar", exact: true }).click();
  await expect(dialogo(outraAba)).toContainText(
    "Este retorno já foi decidido. Recarregue a fila para ver a decisão.",
  );
  await expect(dialogo(outraAba).getByLabel("Motivo da decisão")).toHaveValue(
    "Segunda aba recusa este retorno.",
  );
  expect(await decisoes(r.id)).toBe(1);
  expect(await decisaoNoBanco(r.id)).toBe("acatado|Primeira aba acata este retorno.");

  await dialogo(outraAba).getByRole("button", { name: "Recarregar a fila" }).click();
  await expect(dialogo(outraAba)).toHaveCount(0);
  await expect(linhaDe(outraAba, r.texto)).toHaveCount(0);
});

test("segundo fator vencido: leva à tela do segundo fator, volta a /admin/retornos e a mesma decisão vale", async ({
  page,
}) => {
  const a = await entrarComoAdmin(page, "admin-decide-mfa-retorno");
  const r = textoDe(5);
  await page.goto(FILA);
  await abrir(page, r.texto, "Acatar");
  const d = dialogo(page);
  await d.getByLabel("Motivo da decisão").fill("Vale acatar, mesmo com a sessão vencida.");
  const email = a.endereco.toLowerCase();
  // Controle positivo: vence ao menos uma linha de segundo fator, só deste Admin.
  expect(await vencerSegundoFatorDe(email, 5)).toBeGreaterThanOrEqual(1);
  await d.getByRole("button", { name: "Acatar", exact: true }).click();
  const erro = dialogo(page)
    .getByRole("alert")
    .filter({ hasText: "Sua verificação em duas etapas venceu." });
  await expect(erro).toBeVisible();
  const ligacao = erro.getByRole("link", { name: "Confirmar o segundo fator" });
  await expect(ligacao).toHaveAttribute(
    "href",
    `/admin/segundo-fator?retorno=${encodeURIComponent("/admin/retornos")}`,
  );
  await expect(dialogo(page).getByLabel("Motivo da decisão")).toHaveValue(
    "Vale acatar, mesmo com a sessão vencida.",
  );
  expect(await decisoes(r.id)).toBe(0);

  await ligacao.click();
  await expect(page).toHaveURL(/\/admin\/segundo-fator/);
  await confirmarSegundoFator(page, a.chave);
  // A volta é à fila (lista fechada), não à administração.
  await expect(page).toHaveURL(/\/admin\/retornos$/);
  await abrir(page, r.texto, "Acatar");
  await dialogo(page).getByLabel("Motivo da decisão").fill("Agora com o segundo fator em dia.");
  await dialogo(page).getByRole("button", { name: "Acatar", exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: AVISO_ACATADO })).toBeVisible();
  expect(await decisaoNoBanco(r.id)).toBe("acatado|Agora com o segundo fator em dia.");
});
