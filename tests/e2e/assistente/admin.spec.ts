import { mkdirSync } from "node:fs";
import { join } from "node:path";
import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, test } from "@playwright/test";
import { semearAceiteDoAssistente, semearNoHistorico } from "../../support/assistente-e2e";
import {
  desligarAssistenteDeTeste,
  ligarAssistenteDeTeste,
  soltarOEstadoDoAssistente,
  tomarOEstadoDoAssistente,
} from "../../support/assistente-ligado";
import { esperarHidratado } from "../../support/hidratacao";
import { entrarComoAdmin } from "../../support/login-admin-e2e";
import {
  contar,
  convidarParaTeste,
  emailDeTeste,
  entrarPorLink,
  idDoUsuario,
} from "../../support/login-e2e";

// O percurso do Admin do Assistente, ponta a ponta no navegador (plano 04-31b; ASST-10, ASST-13, ASST-15; AD-02, AD-07; T-04-89, T-04-90, T-04-131):
// entra com segundo fator (Admin SINTÉTICO do harness, TOTP calculado da chave que a tela mostra), vê o estado e as pendências, tenta ligar (o
// botão é indisponível e diz por quê), lê a pergunta semeada só com o identificador curto, DESLIGA e prova, com um Estudante, que a próxima
// pergunta recebe o aviso de desligado. O Assistente nunca é ligado pelo painel aqui: o interruptor é ligado no banco DESCARTÁVEL da execução pelo
// ajudante de teste (que recusa qualquer outro banco). O teste de que o banco recusa ligar sem aprovação é do plano 04-23a; o de que a ação não
// lê campo do navegador é de unidade (`tests/unit/assistente/acoes-admin.test.ts`). Só o projeto `computador`.
// Critérios das capturas: `.planning/phases/04-assistente/visual/04-31b-leitura.md` (escritos antes). Com `JNF_CAPTURAS_DIR` a spec grava `04-31b-*.png`.

const SENTINELA = "SENTINELA-PERGUNTA-DO-PAINEL-04-31B";
const LARGURAS = [390, 768, 1024, 1280] as const;

async function capturar(page: Page, nome: string): Promise<void> {
  const pasta = process.env.JNF_CAPTURAS_DIR;
  if (!pasta) return;
  mkdirSync(pasta, { recursive: true });
  await page.screenshot({ path: join(pasta, `04-31b-${nome}.png`), fullPage: true });
}

const semRolagemHorizontal = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);

const ligarBotao = (page: Page) => page.locator('[data-slot="ligar-assistente"]');
const desligarBotao = (page: Page) => page.locator('[data-slot="desligar-assistente"]');

test.describe.configure({ mode: "serial", timeout: 180_000 });

test.describe("painel do Admin do Assistente", () => {
  test.skip(
    ({ browserName, isMobile }) => browserName !== "chromium" || isMobile,
    "Só o projeto computador: o WebKit é NÃO EXERCIDO e dois projetos religariam o mesmo interruptor.",
  );

  test.beforeAll(async () => {
    // A vez do interruptor global (os arquivos do Assistente o ligam e desligam; os workers rodam em paralelo) e a conferência do banco, antes de semear.
    test.setTimeout(1_500_000);
    await tomarOEstadoDoAssistente();
    await ligarAssistenteDeTeste();
  });
  test.afterAll(async () => {
    try {
      await desligarAssistenteDeTeste();
    } finally {
      await soltarOEstadoDoAssistente();
    }
  });

  test("Estudante comum recebe a resposta de rota inexistente em /admin/assistente", async ({
    page,
  }) => {
    const email = emailDeTeste("assistente-admin-estudante");
    await convidarParaTeste(email);
    await entrarPorLink(page, email);
    const resposta = await page.goto("/admin/assistente");
    expect(resposta?.status()).toBe(404);
    await expect(
      page.getByRole("heading", { level: 1, name: "Página não encontrada" }),
    ).toBeVisible();
    await expect(page.locator('[data-slot="painel-do-admin"]')).toHaveCount(0);
  });

  test("Admin: pendências, Ligar indisponível com o motivo, leitura da pergunta e Desligar (a próxima pergunta recebe o aviso)", async ({
    page,
    browser,
    baseURL,
  }) => {
    await page.emulateMedia({ colorScheme: "light" });
    await page.setViewportSize({ width: 1280, height: 900 });
    const admin = await entrarComoAdmin(page, "assistente-admin");
    const adminId = await idDoUsuario(admin.endereco);
    await semearNoHistorico(adminId, { prefixo: SENTINELA, diasAtras: 0, quantas: 2 });

    // A entrada da administração tem a área e o estado.
    await page.goto("/admin");
    const linha = page.getByRole("listitem").filter({ hasText: "Assistente" });
    await expect(linha.getByRole("link", { name: "Assistente" })).toBeVisible();
    await expect(linha).toContainText("Ligado");

    await page.goto("/admin/assistente");
    await expect(page.getByRole("heading", { level: 1, name: "Assistente" })).toBeVisible();
    const estado = page.locator('[data-slot="estado-do-assistente"]');
    await expect(estado).toHaveAttribute("data-estado", "ligado");

    // As oito pendências: faltam exatamente as três que dependem do dono e do gabarito; o resto está pronto (controle positivo).
    const itens = page.locator('[data-slot="pendencias-para-ligar"] > li');
    await expect(itens).toHaveCount(8);
    for (const codigo of ["crise-provisoria", "consentimento-provisorio", "sem-aprovacao"]) {
      await expect(page.locator(`li[data-codigo="${codigo}"]`)).toHaveAttribute(
        "data-situacao",
        "falta",
      );
    }
    for (const codigo of [
      "sem-token",
      "sem-motor",
      "provedor-fechado",
      "sem-cota",
      "sem-credito-mensal",
    ]) {
      await expect(page.locator(`li[data-codigo="${codigo}"]`)).toHaveAttribute(
        "data-situacao",
        "pronto",
      );
    }
    await expect(page.locator('li[data-codigo="crise-provisoria"]')).toContainText(
      "O texto de crise ainda é PROVISÓRIO.",
    );

    // Ligar: indisponível, focável, com o motivo escrito e ligado por aria-describedby; clicar não abre diálogo.
    const ligar = ligarBotao(page);
    await esperarHidratado(ligar);
    await expect(ligar).toHaveAttribute("aria-disabled", "true");
    // O Playwright conta aria-disabled como desabilitado: o atributo `disabled` real é que não pode existir (o botão continua focável).
    expect(await ligar.evaluate((e) => (e as HTMLButtonElement).disabled)).toBe(false);
    const motivo = page.locator('[data-slot="motivo-de-nao-ligar"]');
    await expect(motivo).toHaveText("Faltam 3 itens para ligar.");
    await expect(ligar).toHaveAttribute(
      "aria-describedby",
      (await motivo.getAttribute("id")) ?? "x",
    );
    await ligar.focus();
    await expect(ligar).toBeFocused();
    await ligar.click({ force: true });
    await expect(page.getByRole("alertdialog")).toHaveCount(0);
    expect(
      await contar("select count(*) as n from acervo.assistente_configuracao where ligado"),
    ).toBe(1);

    // A leitura: as duas perguntas semeadas, só com o identificador curto e sem e-mail.
    // A leitura do Admin é GLOBAL: perguntas semeadas por outros arquivos do Assistente (mesmo banco da execução) aparecem também. Por isso a
    // contagem é só a das nossas (pela sentinela) e as nossas nascem com idade 0, para caberem na primeira página da leitura.
    const lista = page
      .locator('[data-slot="item-da-leitura-do-admin"]')
      .filter({ hasText: SENTINELA });
    await expect(lista).toHaveCount(2);
    await expect(lista.first().locator('[data-slot="pergunta-da-leitura"]')).toContainText(
      SENTINELA,
    );
    await expect(lista.first().locator('[data-slot="estudante-curto"]')).toHaveText(
      `Estudante ${adminId.slice(0, 8)}`,
    );
    await expect(page.locator("body")).not.toContainText(admin.endereco);
    expect(page.url()).not.toContain(SENTINELA);
    await lista.first().getByRole("button").click();
    await capturar(page, "painel-ligado-1280");
    for (const largura of LARGURAS) {
      await page.setViewportSize({ width: largura, height: 900 });
      expect(await semRolagemHorizontal(page)).toBe(true);
      await capturar(page, `painel-ligado-${largura}`);
    }
    await page.setViewportSize({ width: 1280, height: 900 });
    const { violations } = await new AxeBuilder({ page }).analyze();
    expect(violations.filter((v) => v.impact === "serious" || v.impact === "critical")).toEqual([]);

    // Desligar: sem diálogo, sempre disponível; o resultado vem em role=status e o estado muda.
    const desligar = desligarBotao(page);
    await expect(desligar).not.toHaveAttribute("aria-disabled", "true");
    await desligar.click();
    await expect(
      page
        .getByRole("status")
        .filter({ hasText: "O Assistente está desligado. A próxima pergunta" }),
    ).toBeVisible();
    await expect(estado).toHaveAttribute("data-estado", "desligado");
    expect(
      await contar("select count(*) as n from acervo.assistente_configuracao where ligado"),
    ).toBe(0);
    for (const largura of LARGURAS) {
      await page.setViewportSize({ width: largura, height: 900 });
      expect(await semRolagemHorizontal(page)).toBe(true);
      await capturar(page, `painel-desligado-${largura}`);
    }

    // A pergunta seguinte de um Estudante recebe o aviso de desligado.
    const estudante = await browser.newPage({ baseURL });
    try {
      const emailDoEstudante = emailDeTeste("assistente-admin-aluno");
      await convidarParaTeste(emailDoEstudante);
      await semearAceiteDoAssistente(emailDoEstudante);
      await entrarPorLink(estudante, emailDoEstudante);
      await estudante.goto("/assistente");
      const campo = estudante.getByLabel("Sua pergunta");
      await esperarHidratado(campo);
      await campo.fill("Pergunta genérica depois de desligar?");
      await estudante.getByRole("button", { name: "Perguntar" }).click();
      await expect(estudante.getByText("O Assistente está desligado")).toBeVisible();
    } finally {
      await estudante.close();
    }
  });
});
