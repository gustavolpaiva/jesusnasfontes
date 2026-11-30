import { expect, type Page, test } from "@playwright/test";
import { DESENHO } from "../../../src/modules/mapa/textos";
import {
  botaoDesenho,
  botaoLista,
  entrar,
  esperarODesenho,
  PASSAGEM_COM_9,
  quadro,
} from "../../support/desenho-e2e";

// As quedas do desenho para a lista (MAPA-07, D-22; UI-SPEC tela 6, "Quedas para a lista"; T-03-63): cada falha é FORÇADA
// no navegador e prova que a lista volta, que o aviso e a ação são os do contrato e que a tela nunca fica sem a lista.
//   (a) sem WebGL: `getContext` devolve `null`;  (b) o pedaço do Sigma não carrega: o pedido é abortado;
//   (c) perda de contexto: `WEBGL_lose_context.loseContext()` com o desenho aberto;  (d) sem conexão ao abrir.
// O Chromium sem cabeça deste ambiente tem WebGL2 (o desenho abre de verdade em (b) depois de "Tentar de novo" e em (c)).
//
// Rodar um arquivo por vez: `pnpm test:e2e tests/e2e/mapa/desenho-queda.spec.ts --workers=1 --project=computador`.

/** A lista de ligações do painel: a prova de que a tela nunca fica vazia. */
const listaDoPainel = (page: Page) =>
  page.locator('[data-slot="painel-de-ligacoes"] [data-slot="linha-de-ligacao"]');

async function garantirALista(page: Page): Promise<void> {
  await expect(botaoLista(page)).toHaveAttribute("aria-pressed", "true");
  await expect(botaoDesenho(page)).toHaveAttribute("aria-pressed", "false");
  await expect(listaDoPainel(page)).toHaveCount(9);
  await expect(page.locator("canvas")).toHaveCount(0);
}

async function abrirAPassagem(page: Page): Promise<void> {
  await entrar(page, "mapa-desenho-queda");
  await page.setViewportSize({ width: 390, height: 800 });
  await page.goto(`/passagem/${PASSAGEM_COM_9}`);
  await expect(botaoDesenho(page)).toBeVisible();
}

test.describe("mapa desenho: quedas", () => {
  test("sem WebGL (getContext nulo): volta para a lista com o aviso e o botão fica aria-disabled e focável", async ({
    page,
  }) => {
    await page.addInitScript(() => {
      const original = HTMLCanvasElement.prototype.getContext;
      HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, tipo: string) {
        if (tipo === "webgl2" || tipo === "webgl" || tipo === "experimental-webgl") return null;
        // biome-ignore lint/complexity/noArguments: repassa os argumentos do método original sem mudar a sobrecarga
        return original.apply(this, arguments as unknown as Parameters<typeof original>);
      } as typeof original;
    });
    await abrirAPassagem(page);
    await botaoDesenho(page).click();
    await expect(page.getByText(DESENHO.semWebGl.replace(/^Atenção\. /, ""))).toBeVisible();
    await expect(page.getByText("Atenção.", { exact: true })).toBeVisible();
    await garantirALista(page);
    // "Ver desenho" fica aria-disabled (não `disabled`), focável, com a razão em texto ligada por aria-describedby.
    const botao = botaoDesenho(page);
    await expect(botao).toHaveAttribute("aria-disabled", "true");
    await expect(botao).not.toHaveAttribute("disabled");
    await botao.focus();
    await expect(botao).toBeFocused();
    await expect(page.getByText(DESENHO.semWebGlDescricao, { exact: true })).toBeVisible();
    await expect(botao).toHaveAccessibleDescription(DESENHO.semWebGlDescricao);
    // Acionar o botão desativado não abre nada: a lista segue ali (`force`: o Playwright trata aria-disabled como desativado).
    await botao.click({ force: true });
    await garantirALista(page);
  });

  test("o pedaço do Sigma não carrega: aviso com Tentar de novo, que repete o import() e abre o desenho", async ({
    page,
  }) => {
    await abrirAPassagem(page);
    // Tudo o que a página já carregou segue; qualquer pedaço de script NOVO (o do desenho) é abortado.
    const vistos = new Set<string>();
    page.on("request", (r) => vistos.add(r.url()));
    await page.waitForTimeout(500);
    const antes = new Set(vistos);
    const pedacos = /\/_next\/static\/.*\.js(\?.*)?$/;
    await page.route(pedacos, async (rota) => {
      if (antes.has(rota.request().url())) await rota.continue();
      else await rota.abort("failed");
    });
    await botaoDesenho(page).click();
    await expect(page.getByText(DESENHO.falhaDeCarga.replace(/^Atenção\. /, ""))).toBeVisible();
    await garantirALista(page);
    // O botão NÃO fica desativado (a falha de rede é passageira): "Ver desenho" segue acionável.
    await expect(botaoDesenho(page)).not.toHaveAttribute("aria-disabled", "true");
    // Tentar de novo: a rede volta e o import() é refeito.
    await page.unroute(pedacos);
    await page.getByRole("button", { name: DESENHO.falhaDeCargaAcao, exact: true }).click();
    await esperarODesenho(page);
    await expect(quadro(page)).toBeVisible();
    await expect(page.getByText(DESENHO.falhaDeCarga.replace(/^Atenção\. /, ""))).toHaveCount(0);
  });

  test("perda de contexto com o desenho aberto: volta para a lista com Abrir o desenho de novo", async ({
    page,
  }) => {
    await abrirAPassagem(page);
    await botaoDesenho(page).click();
    await esperarODesenho(page);
    const perdeu = await page.evaluate(() => {
      for (const canvas of document.querySelectorAll<HTMLCanvasElement>('[role="img"] canvas')) {
        const gl = canvas.getContext("webgl2");
        const extensao = gl?.getExtension("WEBGL_lose_context");
        if (extensao) {
          extensao.loseContext();
          return true;
        }
      }
      return false;
    });
    expect(perdeu, "nenhum canvas WebGL2 achado para perder o contexto").toBe(true);
    await expect(page.getByText(DESENHO.contextoPerdido.replace(/^Atenção\. /, ""))).toBeVisible();
    await garantirALista(page);
    await page.getByRole("button", { name: DESENHO.contextoPerdidoAcao, exact: true }).click();
    await esperarODesenho(page);
    await expect(quadro(page)).toBeVisible();
    await expect(botaoDesenho(page)).toHaveAttribute("aria-pressed", "true");
  });

  test("sem conexão ao abrir: a mensagem de conexão e a lista continua", async ({
    page,
    context,
  }) => {
    await abrirAPassagem(page);
    await context.setOffline(true);
    try {
      await botaoDesenho(page).click();
      await expect(
        page.getByText("Sem conexão. Tente de novo quando a conexão voltar."),
      ).toBeVisible();
      await garantirALista(page);
    } finally {
      await context.setOffline(false);
    }
  });
});
