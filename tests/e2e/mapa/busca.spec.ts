import { randomUUID } from "node:crypto";
import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, test } from "@playwright/test";
import { BUSCA, RESULTADO } from "../../../src/modules/mapa/textos";
import { procurarNoLog } from "../../support/captura-logs";
import { esperarHidratado } from "../../support/hidratacao";
import { convidarParaTeste, emailDeTeste, entrarPorLink } from "../../support/login-e2e";
import { CENARIOS } from "../../support/mapa-semente";

// A busca do Mapa por Passagem (MAPA-01, MAPA-02, D-19, T-03-55; UI-SPEC telas 2 e 3, parte "por Passagem"). Roda sobre
// a semente única do Mapa (plano 03-35, `semearMapaDeTeste` em `scripts/dev/e2e.ts`), que reescreve o texto de poucos
// versículos com o prefixo "[teste]". Com a semente no banco, a busca de uma palavra acha TAMBÉM versículos reais da
// Bíblia Livre: cada asserção é sobre os versículos do catálogo da semente, nunca sobre a contagem total.
//
// O plano cita o cenário "perdão"; a semente não traz esse cenário (os cenários nomeados são "amor" e "pastor"). A
// palavra de controle aqui é "pastor" (Jo 10:11, `palavraForaDoDicionario`, fala de Jesus) e "amor" onde o teste
// precisa de fala parcial (Jo 21:15, `falaParcial`).

const PASTOR = CENARIOS.palavraForaDoDicionario; // Jo 10:11, "[teste] Eu sou o bom pastor; ..."
const FRASE_DO_PASTOR = "[teste] Eu sou o bom pastor";

async function entrar(page: Page): Promise<void> {
  const email = emailDeTeste("mapa-busca");
  await convidarParaTeste(email);
  await entrarPorLink(page, email);
}

const campo = (page: Page) => page.getByRole("searchbox", { name: BUSCA.campo });
const botao = (page: Page) => page.getByRole("button", { name: BUSCA.botaoBuscar, exact: true });
const doPastor = (page: Page) =>
  page.locator('[data-slot="versiculo-achado"]').filter({ hasText: FRASE_DO_PASTOR });

async function abrirMapa(page: Page): Promise<void> {
  await page.goto("/mapa");
  await expect(page.getByRole("heading", { level: 1, name: BUSCA.titulo })).toBeVisible();
  await esperarHidratado(botao(page));
}

test.describe("mapa busca", () => {
  test("do campo ao versículo da semente, com o termo fora da URL, do título e do log", async ({
    page,
  }) => {
    await entrar(page);
    await abrirMapa(page);
    await expect(campo(page)).toBeFocused();
    await campo(page).fill(PASTOR.termo);
    await botao(page).click();

    // A contagem em `role=status` e o versículo da semente, inteiro, com o realce só em `<mark>`.
    await expect(
      page.getByRole("status").filter({ hasText: /versículos? em \d+ Passagens? para “pastor”/ }),
    ).toBeVisible();
    const achado = doPastor(page);
    await expect(achado).toBeVisible();
    await expect(achado.locator("p[lang='pt-BR']")).toContainText(
      "Eu sou o bom pastor; o bom pastor dá a vida pelas ovelhas.",
    );
    expect(await achado.locator("mark").count()).toBeGreaterThanOrEqual(1);
    for (const m of await achado.locator("mark").allTextContents()) {
      expect(m.toLowerCase()).toBe("pastor");
    }

    // A URL continua exatamente `/mapa`: sem termo, sem consulta.
    expect(new URL(page.url()).pathname).toBe("/mapa");
    expect(new URL(page.url()).search).toBe("");
    expect(page.url().toLowerCase()).not.toContain("pastor");
    expect((await page.title()).toLowerCase()).not.toContain("pastor");
    await expect(campo(page)).toHaveValue("pastor");
  });

  test("o termo-sentinela não vai à URL, ao título nem ao registro do servidor (T-03-55)", async ({
    page,
  }) => {
    // Só letras: a busca por palavra não parte o termo (um uuid viraria várias palavras).
    const letras = (n: number) =>
      randomUUID()
        .replaceAll(/[^a-f]/g, "")
        .padEnd(n, "x")
        .slice(0, n);
    const sentinela = `marcadormapa${letras(18)}`;
    const controle = `controlemapa${letras(18)}`;
    const urls: string[] = [];
    page.on("request", (r) => urls.push(r.url()));
    page.on("framenavigated", (f) => urls.push(f.url()));

    await entrar(page);
    // Controle do instrumento: uma URL com um termo APARECE no registro do servidor. É por isso que a busca é POST.
    await page.goto(`/mapa?controle=${controle}`);
    await expect.poll(() => procurarNoLog(controle)).toBe(true);

    await abrirMapa(page);
    await campo(page).fill(sentinela);
    await botao(page).click();
    await expect(
      page.getByRole("status").filter({ hasText: `Nenhum versículo para “${sentinela}”` }),
    ).toBeVisible();
    const titulo = await page.title();
    expect(new URL(page.url()).search).toBe("");

    expect(procurarNoLog(sentinela)).toBe(false);
    expect(procurarNoLog(encodeURIComponent(sentinela))).toBe(false);
    expect(urls.map((u) => decodeURIComponent(u)).some((u) => u.includes(sentinela))).toBe(false);
    expect(titulo.includes(sentinela)).toBe(false);
    expect(urls.length).toBeGreaterThan(3);
  });

  test("o botão só vale depois de hidratar: antes disso ele é aria-disabled e desabilitado", async ({
    page,
  }) => {
    await entrar(page);
    // Sem os pacotes de script da página, ela nunca hidrata: é o estado "antes de hidratar", observado de verdade.
    await page.route(/\/_next\/static\/.*\.js(\?.*)?$/, (r) => r.abort());
    await page.goto("/mapa");
    const b = botao(page);
    await expect(b).toBeVisible();
    await expect(b).toBeDisabled();
    await expect(b).toHaveAttribute("aria-disabled", "true");
    // O formulário é POST: mesmo um envio nativo não leva o termo à URL.
    await expect(page.locator("search form")).toHaveAttribute("method", "post");
  });

  test("termo vazio ou só espaço: o erro de campo, o foco no campo e nenhuma consulta", async ({
    page,
  }) => {
    await entrar(page);
    await abrirMapa(page);
    const pedidos: string[] = [];
    page.on("request", (r) => {
      if (r.method() === "POST" && r.headers()["next-action"] !== undefined) pedidos.push(r.url());
    });
    await botao(page).click();
    await expect(page.getByText(RESULTADO.termoVazio)).toBeVisible();
    await expect(campo(page)).toBeFocused();
    await expect(campo(page)).toHaveAttribute("aria-invalid", "true");

    await campo(page).fill("   ");
    await botao(page).click();
    await expect(page.getByText(RESULTADO.termoVazio)).toBeVisible();
    await expect(campo(page)).toBeFocused();
    expect(pedidos).toEqual([]);
    // Voltar a digitar apaga o erro.
    await campo(page).fill("pastor");
    await expect(page.getByText(RESULTADO.termoVazio)).toHaveCount(0);
  });

  test("sem resultado: o estado vazio com a dica, e 'Limpar busca' apaga o campo e devolve o foco", async ({
    page,
  }) => {
    await entrar(page);
    await abrirMapa(page);
    await campo(page).fill("zzxqwvbn");
    await botao(page).click();
    await expect(
      page.getByRole("status").filter({ hasText: "Nenhum versículo para “zzxqwvbn”" }),
    ).toBeVisible();
    await expect(page.getByText(RESULTADO.semResultado)).toBeVisible();
    await expect(page.getByText(RESULTADO.semResultadoDescricao)).toBeVisible();
    await expect(page.locator('[data-slot="versiculo-achado"]')).toHaveCount(0);
    await page.getByRole("button", { name: BUSCA.botaoLimpar }).last().click();
    await expect(campo(page)).toHaveValue("");
    await expect(page.getByText(RESULTADO.semResultado)).toHaveCount(0);
    await expect(campo(page)).toBeFocused();
  });

  test("offline: a mensagem de falta de conexão, sem apagar a página", async ({
    page,
    context,
  }) => {
    await entrar(page);
    await abrirMapa(page);
    await campo(page).fill("pastor");
    await context.setOffline(true);
    try {
      await botao(page).click();
      await expect(page.getByText(RESULTADO.offline)).toBeVisible();
      await expect(page.getByRole("heading", { level: 1, name: BUSCA.titulo })).toBeVisible();
      await expect(campo(page)).toHaveValue("pastor");
    } finally {
      await context.setOffline(false);
    }
  });

  test("axe zerado na tela ociosa e com o resultado", async ({ page }) => {
    await entrar(page);
    await abrirMapa(page);
    expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
    await campo(page).fill("pastor");
    await botao(page).click();
    await expect(doPastor(page)).toBeVisible();
    expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
  });
});
