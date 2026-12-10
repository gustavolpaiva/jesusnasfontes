import { randomBytes } from "node:crypto";
import { expect as esperar, type Page, test } from "@playwright/test";
import {
  limparCadastroAberto,
  segurarTravaDaChave,
  semearContaEmAnalise,
} from "../../support/cadastro-aberto-e2e";
import { entrarPorLink, escrever } from "../../support/login-e2e";
import { conferirBancoDescartavel } from "../../support/propostas-de-fonte-e2e";

// A tela de espera da conta em análise (plano 06-35; ABRE-04, ABRE-05; AD6-28; T-06-65). A conta é semeada como dono do banco
// descartável: a chave do cadastro aberto NUNCA é ligada aqui (o `afterAll` prova no banco que segue fechada).
test.describe.configure({ mode: "default", timeout: 120_000 });
const expect = esperar.configure({ timeout: 30000 });

const PREFIXO = `e2e0635-${randomBytes(4).toString("hex")}`;
const TITULO = "Sua conta está em análise";
const ROTAS_DO_APP = ["/trilhas", "/acervo", "/retornos", "/conta", "/caderno"];

let soltarChave: (() => Promise<void>) | null = null;
let n = 0;
const novoEmail = () => `${PREFIXO}-c${++n}@exemplo.invalid`;

// biome-ignore lint/correctness/noEmptyPattern: o Playwright exige o padrão de desestruturação no primeiro argumento
test.beforeAll(async ({}) => {
  conferirBancoDescartavel(process.env.DATABASE_URL_OWNER);
  // A chave é global no banco da execução: a trava a mantém desligada para este arquivo (ver `segurarTravaDaChave`).
  soltarChave = await segurarTravaDaChave();
});

test.afterAll(async () => {
  try {
    await limparCadastroAberto(PREFIXO);
    const { default: pg } = await import("pg");
    const c = new pg.Client({ connectionString: process.env.DATABASE_URL_OWNER });
    await c.connect();
    try {
      const r = await c.query<{ aberto: boolean; efetivo: boolean }>(
        "select aberto, admin.cadastro_aberto() as efetivo from admin.cadastro_aberto_config where id",
      );
      expect(r.rows[0]?.aberto).toBe(false);
      expect(r.rows[0]?.efetivo).toBe(false);
    } finally {
      await c.end();
    }
  } finally {
    await soltarChave?.();
  }
});

async function entrarEmAnalise(page: Page, email: string) {
  await semearContaEmAnalise(email, "aguardando_admin");
  await entrarPorLink(page, email, TITULO);
  await expect(page).toHaveURL(/\/conta\/em-analise$/);
}

test("conta aguardando o Admin entra por link e cai na espera, sem menu, e-mail ou nome", async ({
  page,
}) => {
  const email = novoEmail();
  await entrarEmAnalise(page, email);
  await expect(page.getByRole("heading", { level: 1, name: TITULO })).toBeVisible();
  await expect(page.getByText(/Um Admin precisa aprová-lo/)).toBeVisible();
  await expect(page.getByRole("button", { name: "Sair", exact: true })).toHaveCount(1);
  // Nenhum dado da conta e nenhuma navegação do app.
  await expect(page.getByText(email)).toHaveCount(0);
  await expect(page.getByText(PREFIXO)).toHaveCount(0);
  await expect(page.getByRole("navigation")).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Acervo" })).toHaveCount(0);
});

test("as rotas do Estudante levam de volta à espera, sem conteúdo do app", async ({ page }) => {
  await entrarEmAnalise(page, novoEmail());
  for (const rota of ROTAS_DO_APP) {
    await page.goto(rota);
    await expect(page).toHaveURL(/\/conta\/em-analise$/);
    await expect(page.getByRole("heading", { level: 1, name: TITULO })).toBeVisible();
    await expect(page.getByRole("navigation")).toHaveCount(0);
  }
});

test("Sair encerra a sessão e leva à entrada; a espera deixa de abrir", async ({ page }) => {
  await entrarEmAnalise(page, novoEmail());
  await page.getByRole("button", { name: "Sair", exact: true }).click();
  await expect(page).toHaveURL(/\/entrar/);
  await page.goto("/conta/em-analise");
  await expect(page).toHaveURL(/\/entrar/);
});

test("sem sessão, /conta/em-analise vai à entrada (controle negativo)", async ({ page }) => {
  await page.goto("/conta/em-analise");
  await expect(page).toHaveURL(/\/entrar/);
  await expect(page.getByRole("heading", { level: 1, name: TITULO })).toHaveCount(0);
});

test("aprovada no banco: recarregar leva ao consentimento, e a espera não abre mais", async ({
  page,
}) => {
  const email = novoEmail();
  await entrarEmAnalise(page, email);
  await escrever(
    `update admin.convite set moderacao = 'aprovada', moderado_em = now() where email_norm = $1`,
    [email],
  );
  await page.reload();
  await expect(page).toHaveURL(/\/privacidade\/aceitar$/);
  await expect(page.getByRole("heading", { level: 1, name: "Antes de começar" })).toBeVisible();
  await page.goto("/conta/em-analise");
  await expect(page).not.toHaveURL(/\/conta\/em-analise/);
  await expect(page.getByRole("heading", { level: 1, name: TITULO })).toHaveCount(0);
});

test("recusada no banco: a sessão deixa de valer e a próxima navegação vai à entrada", async ({
  page,
}) => {
  const email = novoEmail();
  await entrarEmAnalise(page, email);
  await escrever(
    `update admin.convite set moderacao = 'recusada', estado = 'revogado', revogado_em = now(), moderado_em = now()
      where email_norm = $1`,
    [email],
  );
  await page.goto("/conta/em-analise");
  await expect(page).toHaveURL(/\/entrar/);
  await page.goto("/trilhas");
  await expect(page).toHaveURL(/\/entrar/);
});
