import { randomBytes } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { parse } from "yaml";

// Fumaça contra a PRODUÇÃO, sem login e sem banco: nada aqui lê ou grava o banco de produção daqui.
//
//   PRODUCAO_URL=https://jesusnasfontes.com.br pnpm exec playwright test tests/e2e/producao
//
// O único pedido de acesso usa um endereço sob example.test, que nunca tem convite: a resposta é a etapa
// neutra e nenhum e-mail sai (o envio só existe para quem tem convite).

const endereco = () => `fumaca-${randomBytes(5).toString("hex")}@fumaca.example.test`;

test("o ambiente da produção é producao", async ({ request }) => {
  const r = await request.get("/api/ambiente");
  expect(r.status()).toBe(200);
  expect(await r.text()).toBe('{"ambiente":"producao"}');
});

test("/entrar responde 200 com CSP, HSTS e Referrer-Policy", async ({ page }) => {
  const r = await page.goto("/entrar");
  expect(r?.status()).toBe(200);
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  const h = r?.headers() ?? {};
  expect(h["content-security-policy"] ?? "").toContain("frame-ancestors 'none'");
  expect(h["strict-transport-security"] ?? "").toContain("max-age=");
  expect(h["referrer-policy"]).toBe("same-origin");
});

test("endereço não convidado recebe a etapa neutra", async ({ page }) => {
  await page.goto("/entrar");
  await page.getByLabel("E-mail").fill(endereco());
  await page.getByRole("button", { name: "Enviar acesso" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Verifique seu e-mail" })).toBeVisible();
  await expect(page.getByText("Se este e-mail foi convidado, enviamos o acesso.")).toBeVisible();
});

for (const rota of ["/api/auth/sign-in/magic-link", "/api/auth/email-otp/send-verification-otp"]) {
  test(`a rota crua ${rota} responde 404`, async ({ request, baseURL }) => {
    const r = await request.post(rota, {
      data: { email: endereco() },
      headers: { origin: baseURL ?? "" },
    });
    expect(r.status()).toBe(404);
  });
}

test("/creditos abre sem sessão", async ({ page }) => {
  const r = await page.goto("/creditos");
  expect(r?.status()).toBe(200);
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  expect(new URL(page.url()).pathname).toBe("/creditos");
});

test("/trilhas sem sessão leva a /entrar", async ({ page }) => {
  await page.goto("/trilhas");
  await expect(page).toHaveURL(/\/entrar(\?|$)/);
});

// ───────────────────────── Fase 2 (Acervo), sem login e sem banco ─────────────────────────

for (const rota of ["/acervo", "/acervo/busca", "/acervo/carta-de-neutralidade"]) {
  test(`${rota} sem sessão leva a /entrar`, async ({ page }) => {
    await page.goto(rota);
    await expect(page).toHaveURL(/\/entrar(\?|$)/);
  });
}

// As entradas dos créditos do Acervo vêm do registro de origens e dos YAMLs das Fontes publicadas (os mesmos arquivos de que o
// build de produção carrega o banco): a produção tem de mostrar uma entrada de cada família, com o nome do registro.
type Origem = { nome: string; arquivos: { slug: string }[] };
const origens = parse(readFileSync("data/acervo-origens.yaml", "utf8")) as Record<string, Origem>;
type FonteYaml = { slug: string; publicada: boolean; tipo_texto: string };
const publicadas = new Set(
  readdirSync(join("content", "acervo", "fontes"))
    .filter((nome) => nome.endsWith(".yaml"))
    .map(
      (nome) => parse(readFileSync(join("content", "acervo", "fontes", nome), "utf8")) as FonteYaml,
    )
    .filter((f) => f.publicada && f.tipo_texto === "integral")
    .map((f) => f.slug),
);

test("/creditos mostra Textos do Acervo e uma entrada de cada família (Perseus, CCEL, Gutenberg, gospels.net)", async ({
  page,
}) => {
  const r = await page.goto("/creditos");
  expect(r?.status()).toBe(200);
  await expect(page.getByRole("heading", { level: 2, name: "Textos do Acervo" })).toBeVisible();
  const titulos = await page.getByRole("heading", { level: 3 }).allInnerTexts();
  for (const familia of ["perseus", "ccel", "gutenberg", "gospels"]) {
    const nomes = Object.entries(origens)
      .filter(
        ([chave, o]) => chave.startsWith(familia) && o.arquivos.some((a) => publicadas.has(a.slug)),
      )
      .map(([, o]) => o.nome);
    expect(
      nomes.length,
      `a família ${familia} tem origem com derivado no registro`,
    ).toBeGreaterThan(0);
    expect(
      titulos.some((t) => nomes.includes(t)),
      `uma entrada da família ${familia} nos créditos`,
    ).toBe(true);
  }
});

// O painel do Admin: sem sessão, as rotas novas do Acervo respondem exatamente como a rota de Admin da Fase 1 (`/admin/convites`): levam a `/entrar`,
// sem página, sem texto e sem diferença que revele o que há por trás. (O plano supunha "como rota inexistente" (404); a produção, desde a Fase 1, manda
// toda rota de Admin existente à entrada e só a inexistente dá 404: medido em 28/11/2026 e o critério passou a ser a igualdade com a rota da Fase 1.)
test("/admin/acervo/fontes e /admin/acervo/fichas sem sessão respondem como /admin/convites: levam a /entrar", async ({
  page,
}) => {
  await page.goto("/admin/convites");
  const baseUrl = new URL(page.url());
  const tituloBase = await page.getByRole("heading", { level: 1 }).first().innerText();
  for (const rota of ["/admin/acervo/fontes", "/admin/acervo/fichas"]) {
    const r = await page.goto(rota);
    const url = new URL(page.url());
    expect(url.pathname, rota).toBe(baseUrl.pathname);
    expect(url.search, rota).toBe(baseUrl.search);
    expect(r?.status(), rota).toBe(200);
    await expect(page.getByRole("heading", { level: 1 }).first(), rota).toHaveText(tituloBase);
  }
});

// ───────────────────────── Fase 3 (Mapa), plano 03-71: sem sessão, na produção ─────────────────────────

// Sem sessão, as telas do Mapa levam à entrada (o mesmo contrato do Acervo). O endereço da Passagem é o canônico de
// Mt 14:13-21; o nó de Pessoa é um id qualquer: nada é lido do banco para decidir a entrada.
for (const rota of ["/mapa", "/passagem/mt-14.13-21", "/mapa/no/pessoa/qualquer-coisa"]) {
  test(`${rota} sem sessão leva a /entrar`, async ({ page }) => {
    await page.goto(rota);
    await expect(page).toHaveURL(/\/entrar(\?|$)/);
  });
}

// A fila de revisão sem sessão responde como a rota de Admin da Fase 1 (`/admin/convites`): mesma entrada, mesmo
// título, sem nada que revele o que há por trás.
test("/admin/mapa/revisao sem sessão responde como /admin/convites: leva a /entrar", async ({
  page,
}) => {
  await page.goto("/admin/convites");
  const base = new URL(page.url());
  const tituloBase = await page.getByRole("heading", { level: 1 }).first().innerText();
  const r = await page.goto("/admin/mapa/revisao");
  const url = new URL(page.url());
  expect(url.pathname, "/admin/mapa/revisao").toBe(base.pathname);
  expect(url.search, "/admin/mapa/revisao").toBe(base.search);
  expect(r?.status(), "/admin/mapa/revisao").toBe(200);
  await expect(page.getByRole("heading", { level: 1 }).first(), "/admin/mapa/revisao").toHaveText(
    tituloBase,
  );
});

// A página de créditos é pública e traz a seção "Dados do Mapa" (ACER-12), com uma entrada por conjunto do Mapa e a dos
// textos escritos por IA.
test("/creditos mostra a seção Dados do Mapa com as seis entradas", async ({ page }) => {
  const r = await page.goto("/creditos");
  expect(r?.status()).toBe(200);
  const secao = page.getByRole("heading", { level: 2, name: "Dados do Mapa" });
  await expect(secao).toBeVisible();
  // Seis entradas: os cinco conjuntos do Mapa mais a dos textos escritos por IA (a mesma contagem de `tests/e2e/mapa/creditos.spec.ts`).
  await expect(page.locator("[data-slot='creditos-do-mapa'] > ul > li")).toHaveCount(6);
});

// O Assistente é da Fase 4: até ela ir ao ar, nenhuma rota `/assistente` existe (404), em produção.
test("/assistente não existe ainda: 404", async ({ request }) => {
  const r = await request.get("/assistente");
  expect(r.status()).toBe(404);
});
