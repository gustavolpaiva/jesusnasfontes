import { mkdirSync } from "node:fs";
import path from "node:path";
import AxeBuilder from "@axe-core/playwright";
import { expect, type Locator, type Page, test } from "@playwright/test";
import { calcularLayout } from "../../../src/modules/mapa/layout-concentrico";
import { LEGENDA_DO_DESENHO } from "../../../src/modules/mapa/rotulos";
import { DESENHO } from "../../../src/modules/mapa/textos";
import {
  assentar,
  botaoDesenho,
  botaoLista,
  entrar,
  esperarODesenho,
  grupoDeVisao,
  linhasDosNos,
  NO_COM_45,
  PASSAGEM_COM_9,
  PASSAGEM_COM_45,
  quadro,
} from "../../support/desenho-e2e";

// A visão das ligações com o desenho (MAPA-06, MAPA-07, D-21, D-22; UI-SPEC tela 6), nas telas da Passagem e do nó:
// a lista é a visão padrão em qualquer largura; "Ver desenho" monta o desenho só ao ser acionado, sem mudar a URL nem a
// rolagem, com o foco no botão e o anúncio em `aria-live`; o desenho recebe só o corte (24 abaixo de 768 px, 40 daí em
// diante); tocar num nó seleciona e mostra o detalhe; a lista dos nós é a via de teclado; o canvas fica fora do Tab. As
// quedas (sem WebGL2, pedaço que não carrega, contexto perdido, sem conexão) estão em `desenho-queda.spec.ts`.
//
// O plano citava `/passagem/mc-6.30-44`; a semente do Mapa grava as Paralelas em Mt 14:13-21 (9 Ligações, uma de cada tipo)
// e nenhuma Passagem tem 40 vizinhos, então este arquivo semeia a sua: Mc 12:1-5 com 45 Referências cruzadas. O nó de 45
// Ligações (`teste-pessoa-45`) é o da semente.
//
// Rodar um arquivo por vez: `pnpm test:e2e tests/e2e/mapa/desenho.spec.ts --workers=1 --project=computador`.

/**
 * Aciona o botão de visão. Com o mouse, o clique dá foco ao botão e a asserção de foco mede o produto. No projeto com toque (WebKit) nem o clique
 * nem o toque dão foco a um botão (o Safari não o faz) e o clique ainda tira o foco de um botão já focado: ali o botão é focado e acionado pelo
 * teclado (Enter), o caminho de quem usa teclado ou leitor de tela, e a asserção de foco mede o mesmo: montar o desenho não o tira do botão.
 */
async function acionar(botao: Locator): Promise<void> {
  if (test.info().project.use.hasTouch === true) {
    await botao.focus();
    await botao.press("Enter");
  } else {
    await botao.click();
  }
}

/** A rolagem horizontal da página: nenhuma. */
async function semRolagemHorizontal(page: Page): Promise<void> {
  const [rolavel, largura] = await page.evaluate(() => [
    document.documentElement.scrollWidth,
    window.innerWidth,
  ]);
  expect(rolavel, `scrollWidth ${rolavel} > innerWidth ${largura}`).toBeLessThanOrEqual(largura);
}

/**
 * Onde o nó do topo do anel externo fica no quadro, na tela. O layout tem o nó externo de índice 0 em -90° e o raio
 * externo normalizado em 1; o Sigma ajusta o grafo ao menor lado do canvas menos 24 px de folga de cada lado (`stagePadding`, 03-52).
 */
async function topoDoAnelExterno(page: Page): Promise<{ x: number; y: number }> {
  await quadro(page).evaluate((el) => el.scrollIntoView({ block: "center" }));
  const caixa = await quadro(page).boundingBox();
  if (!caixa) throw new Error("o quadro do desenho não tem caixa");
  const raio = (Math.min(caixa.width - 2, caixa.height - 2) - 48) / 2;
  return { x: caixa.x + caixa.width / 2, y: caixa.y + caixa.height / 2 - raio };
}

const detalhe = (page: Page) => page.locator('[data-slot="detalhe-do-no"]');

test.describe("mapa desenho: toque", () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } });

  test("um toque seleciona e um toque fora limpa; um dedo rola a página sobre o canvas; a dica dos dois dedos aparece", async ({
    page,
    browserName,
  }) => {
    await entrar(page, "mapa-desenho-toque");
    await page.goto(`/passagem/${PASSAGEM_COM_45}`);
    await botaoDesenho(page).tap();
    await esperarODesenho(page);
    await expect(page.getByText(DESENHO.gestoDuplo, { exact: true })).toBeVisible();

    const topo = await topoDoAnelExterno(page);
    await expect(async () => {
      await page.touchscreen.tap(topo.x, topo.y);
      await expect(detalhe(page)).toContainText("João 5:22", { timeout: 1000 });
    }).toPass({ timeout: 15_000 });
    const caixa = await quadro(page).boundingBox();
    if (!caixa) throw new Error("sem caixa");
    await expect(async () => {
      await page.touchscreen.tap(caixa.x + 10, caixa.y + 10);
      await expect(detalhe(page)).toBeEmpty({ timeout: 1000 });
    }).toPass({ timeout: 10_000 });

    // Um dedo sobre o canvas rola a página (`gestureTarget: "shared"`): o gesto sintético do Chromium, por CDP.
    if (browserName === "chromium") {
      await quadro(page).evaluate((el) => el.scrollIntoView({ block: "start" }));
      await page.evaluate(() => window.scrollBy(0, -120));
      const antes = await page.evaluate(() => window.scrollY);
      const alvo = await quadro(page).boundingBox();
      if (!alvo) throw new Error("sem caixa");
      const cdp = await page.context().newCDPSession(page);
      await cdp.send("Input.synthesizeScrollGesture", {
        x: alvo.x + alvo.width / 2,
        y: alvo.y + alvo.height / 2,
        yDistance: -260,
        gestureSourceType: "touch",
        speed: 900,
      });
      await expect
        .poll(() => page.evaluate(() => window.scrollY), { timeout: 5000 })
        .toBeGreaterThan(antes + 100);
    }
  });
});

test.describe("mapa desenho", () => {
  test("a lista é a visão aberta por padrão em 360, 390 e 1280 px, e o canvas só existe depois do clique", async ({
    page,
  }) => {
    await entrar(page);
    for (const largura of [360, 390, 1280]) {
      await page.setViewportSize({ width: largura, height: 800 });
      await page.goto(`/passagem/${PASSAGEM_COM_45}`);
      await expect(grupoDeVisao(page)).toBeVisible();
      await expect(botaoLista(page)).toHaveAttribute("aria-pressed", "true");
      await expect(botaoDesenho(page)).toHaveAttribute("aria-pressed", "false");
      // Dois botões de 44 px, no grupo "Visão das ligações".
      for (const b of [botaoLista(page), botaoDesenho(page)]) {
        const caixa = await b.boundingBox();
        expect(caixa?.height ?? 0, `altura do botão em ${largura}`).toBeGreaterThanOrEqual(44);
      }
      // A lista de ligações é a que está à vista; do desenho não há nem canvas nem quadro.
      await expect(page.locator("#grupo-referencias-cruzadas")).toBeVisible();
      await expect(page.locator("canvas")).toHaveCount(0);
      await expect(page.locator('[data-slot="visao-desenho"]')).toHaveCount(0);
      await semRolagemHorizontal(page);
    }
  });

  test("Ver desenho monta o canvas sem mudar a URL nem a rolagem, com o foco no botão e o anúncio em aria-live", async ({
    page,
  }) => {
    await entrar(page);
    await page.setViewportSize({ width: 390, height: 800 });
    await page.goto(`/passagem/${PASSAGEM_COM_45}`);
    const urlAntes = page.url();
    await botaoDesenho(page).evaluate((el) => el.scrollIntoView({ block: "start" }));
    const rolagemAntes = await page.evaluate(() => window.scrollY);
    expect(rolagemAntes).toBeGreaterThan(0);
    // Atrasa o pedaço do Sigma: o quadro "Carregando o desenho…" tem de ter a altura do quadro pronto.
    await page.route("**/_next/static/**/*.js", async (rota) => {
      await new Promise((r) => setTimeout(r, 1500));
      await rota.continue();
    });
    await acionar(botaoDesenho(page));
    const carregando = page.locator('[aria-busy="true"]').filter({ hasText: DESENHO.carregando });
    await expect(carregando).toBeVisible();
    const alturaCarregando = (await carregando.boundingBox())?.height ?? 0;
    await esperarODesenho(page);
    const alturaPronto = (await quadro(page).boundingBox())?.height ?? 0;
    expect(alturaCarregando).toBe(alturaPronto);
    expect(alturaPronto).toBe(448);
    // Nada mudou fora do quadro: URL, rolagem, foco e o anúncio.
    expect(page.url()).toBe(urlAntes);
    expect(await page.evaluate(() => window.scrollY)).toBe(rolagemAntes);
    await expect(botaoDesenho(page)).toBeFocused();
    await expect(botaoDesenho(page)).toHaveAttribute("aria-pressed", "true");
    await expect(botaoLista(page)).toHaveAttribute("aria-pressed", "false");
    await expect(
      page.locator('[aria-live="polite"]').filter({ hasText: DESENHO.anunciandoDesenho }),
    ).toHaveCount(1);
    // Voltar à lista: a mesma coisa, ao contrário.
    await acionar(botaoLista(page));
    await expect(page.locator("canvas")).toHaveCount(0);
    await expect(page.locator("#grupo-referencias-cruzadas")).toBeVisible();
    await expect(botaoLista(page)).toBeFocused();
    expect(page.url()).toBe(urlAntes);
    await expect(
      page.locator('[aria-live="polite"]').filter({ hasText: DESENHO.anunciandoLista }),
    ).toHaveCount(1);
  });

  test("o desenho recebe o corte: 24 nós em 390 px e 40 em 1280 px, e a lista dos nós tem a mesma conta", async ({
    page,
  }) => {
    await entrar(page);
    for (const [largura, esperado, altura] of [
      [360, 24, 448],
      [390, 24, 448],
      [1280, 40, 576],
    ] as const) {
      await page.setViewportSize({ width: largura, height: 800 });
      await page.goto(`/passagem/${PASSAGEM_COM_45}`);
      await botaoDesenho(page).click();
      await esperarODesenho(page);
      await expect(linhasDosNos(page)).toHaveCount(esperado);
      await expect(page.getByText(DESENHO.lista(esperado), { exact: true })).toBeVisible();
      expect((await quadro(page).boundingBox())?.height).toBe(altura);
      await semRolagemHorizontal(page);
    }
    // Sem rolagem horizontal também nas larguras estreitas.
    for (const largura of [320, 360, 390]) {
      await page.setViewportSize({ width: largura, height: 800 });
      await semRolagemHorizontal(page);
    }
  });

  test("redimensionar o desenho aberto de 1280 para 360 px (e de volta) refaz o corte: 40 nós, depois 24, depois 40", async ({
    page,
  }) => {
    await entrar(page);
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto(`/passagem/${PASSAGEM_COM_45}`);
    await botaoDesenho(page).click();
    await esperarODesenho(page);
    await expect(linhasDosNos(page)).toHaveCount(40);
    // Cruza a quebra com o desenho aberto: o layout velho deixaria 40 nós a 27 px, com alvos de toque de 44 px sobrepostos.
    await page.setViewportSize({ width: 360, height: 800 });
    await expect(linhasDosNos(page)).toHaveCount(24);
    await expect(page.getByText(DESENHO.lista(24), { exact: true })).toBeVisible();
    await semRolagemHorizontal(page);
    // Dentro do mesmo lado da quebra nada é refeito: a contagem fica e o desenho segue aberto.
    await page.setViewportSize({ width: 390, height: 800 });
    await expect(linhasDosNos(page)).toHaveCount(24);
    // Largura nova, mesmo lado da quebra: refaz com o espaçamento da largura (a 320 px só cabem 23 dos 24).
    await page.setViewportSize({ width: 320, height: 800 });
    await expect(linhasDosNos(page)).toHaveCount(23);
    // E de volta ao lado largo: 40.
    await page.setViewportSize({ width: 1280, height: 800 });
    await expect(linhasDosNos(page)).toHaveCount(40);
  });

  test("a distância entre os centros dos nós do mesmo anel é de ao menos 44 px, no raio do quadro real", async ({
    page,
  }) => {
    await entrar(page);
    for (const [largura, limite] of [
      [360, 24],
      [390, 24],
      [1280, 40],
    ] as const) {
      await page.setViewportSize({ width: largura, height: 800 });
      await page.goto(`/passagem/${PASSAGEM_COM_45}`);
      await botaoDesenho(page).click();
      await esperarODesenho(page);
      const caixa = await quadro(page).boundingBox();
      if (!caixa) throw new Error("sem caixa");
      // O mesmo cálculo que a tela faz ao abrir, com o quadro lido no navegador.
      const largo = largura >= 768;
      const layout = calcularLayout({
        centro: { id: "centro", tipo: "passagem" },
        nos: Array.from({ length: limite }, (_, i) => ({
          id: `p-${String(43005000 + i).padStart(8, "0")}`,
          tipo: "referenciaCruzada" as const,
        })),
        larguraPx: largo ? Math.max(caixa.width, 704) : caixa.width,
        alturaPx: largo ? 576 : 448,
      });
      expect(layout.omitidos, `nós omitidos em ${largura} px`).toEqual([]);
      // O Sigma põe o raio normalizado 1 em (menor lado do canvas - 60) / 2 px.
      const raioReal = (Math.min(caixa.width - 2, caixa.height - 2) - 60) / 2;
      for (const anel of [1, 2] as const) {
        const nos = layout.posicoes.filter((p) => p.anel === anel);
        let menor = Number.POSITIVE_INFINITY;
        for (const [i, a] of nos.entries()) {
          for (const b of nos.slice(i + 1)) {
            menor = Math.min(menor, Math.hypot(a.x - b.x, a.y - b.y) * raioReal);
          }
        }
        expect(menor, `anel ${anel} em ${largura} px`).toBeGreaterThanOrEqual(44);
      }
    }
  });

  test("tocar num nó seleciona e mostra o detalhe com o link Abrir; tocar fora limpa; o canvas fica fora do Tab", async ({
    page,
  }) => {
    await entrar(page);
    await page.setViewportSize({ width: 390, height: 800 });
    await page.goto(`/passagem/${PASSAGEM_COM_45}`);
    await botaoDesenho(page).click();
    await esperarODesenho(page);
    await expect(detalhe(page)).toBeEmpty();

    // O nó do topo do anel externo é o de menor id entre os 16 externos: João 5:22.
    const topo = await topoDoAnelExterno(page);
    await expect(async () => {
      await page.mouse.click(topo.x, topo.y);
      await expect(detalhe(page)).toContainText("João 5:22", { timeout: 1000 });
    }).toPass({ timeout: 15_000 });
    await expect(detalhe(page)).toContainText("selecionado");
    await expect(detalhe(page)).toContainText("Referência cruzada");
    const abrir = detalhe(page).getByRole("link", { name: DESENHO.detalheAbrir("João 5:22") });
    await expect(abrir).toHaveAttribute("href", "/passagem/joao-5.22");
    expect((await abrir.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(44);
    // Tocar fora de um nó limpa a seleção (o canto do quadro não tem nó; o meio da borda tem o nó do anel externo).
    const caixa = await quadro(page).boundingBox();
    if (!caixa) throw new Error("sem caixa");
    await expect(async () => {
      await page.mouse.move(caixa.x + 10, caixa.y + 10);
      await page.mouse.click(caixa.x + 10, caixa.y + 10);
      await expect(detalhe(page)).toBeEmpty({ timeout: 1000 });
    }).toPass({ timeout: 10_000 });

    // O canvas e o quadro nunca entram na ordem de Tab: nenhum `tabindex`, e o foco passa direto.
    const comTabindex = await page.evaluate(
      () => document.querySelectorAll('[role="img"] [tabindex], [role="img"][tabindex]').length,
    );
    expect(comTabindex).toBe(0);
    await botaoDesenho(page).focus();
    for (let i = 0; i < 6; i += 1) {
      await page.keyboard.press("Tab");
      const noCanvas = await page.evaluate(() => !!document.activeElement?.closest('[role="img"]'));
      expect(noCanvas).toBe(false);
    }
  });

  test("a lista dos nós tem a estrutura da lista de ligações, agrupada por tipo na ordem dos setores", async ({
    page,
  }) => {
    await entrar(page);
    await page.setViewportSize({ width: 390, height: 800 });
    await page.goto(`/passagem/${PASSAGEM_COM_9}`);
    await botaoDesenho(page).click();
    await esperarODesenho(page);
    const titulos = await page.locator('[data-slot="grupo-dos-nos"] > h3').allInnerTexts();
    expect(titulos.map((t) => t.replace(/\s+/g, " ").trim())).toEqual([
      "Paralelas (3)",
      "Referências cruzadas (2)",
      "Pessoas (2)",
      "Lugares (1)",
      "Temas (1)",
    ]);
    await expect(linhasDosNos(page)).toHaveCount(9);
    await expect(page.getByText(DESENHO.lista(9), { exact: true })).toBeVisible();
    // Cada linha: o link do nome (44 px, é o único link) e o chip de origem em texto.
    const primeira = linhasDosNos(page).first();
    await expect(primeira.getByRole("link")).toHaveCount(1);
    await expect(primeira.locator('[data-slot="origem-da-ligacao"]')).toBeVisible();
    expect((await primeira.getByRole("link").boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(
      44,
    );
    // O painel de ligações (a visão em lista) tem a mesma estrutura de linha.
    await botaoLista(page).click();
    const daLista = page.locator('[data-slot="painel-de-ligacoes"] [data-slot="linha-de-ligacao"]');
    expect(await daLista.count()).toBe(9);
  });

  test("a legenda, os três controles de 44 px e o texto de toque (só em aparelho de toque)", async ({
    page,
  }) => {
    await entrar(page);
    await page.setViewportSize({ width: 390, height: 800 });
    await page.goto(`/passagem/${PASSAGEM_COM_9}`);
    await botaoDesenho(page).click();
    await esperarODesenho(page);
    await expect(page.getByText(LEGENDA_DO_DESENHO, { exact: true })).toBeVisible();
    for (const nome of [DESENHO.ampliar, DESENHO.reduzir, DESENHO.centralizar]) {
      const botao = page.getByRole("button", { name: nome, exact: true });
      const caixa = await botao.boundingBox();
      expect(caixa?.width).toBeGreaterThanOrEqual(44);
      expect(caixa?.height).toBeGreaterThanOrEqual(44);
      await botao.click();
    }
    // O texto dos dois dedos só aparece em aparelho de toque (ponteiro grosso): o mouse não o vê, o projeto com toque vê.
    const comToque = test.info().project.use.hasTouch === true;
    const gestoDuplo = page.getByText(DESENHO.gestoDuplo, { exact: true });
    if (comToque) await expect(gestoDuplo).toBeVisible();
    else await expect(gestoDuplo).toBeHidden();
    // E o desenho continua lá depois de ampliar, reduzir e centralizar.
    await expect(page.locator('[role="img"] canvas').first()).toBeVisible();
  });

  test("axe zerado com o desenho fechado e aberto, na Passagem e no nó", async ({ page }) => {
    await entrar(page);
    await page.setViewportSize({ width: 390, height: 800 });
    for (const caminho of [`/passagem/${PASSAGEM_COM_9}`, NO_COM_45]) {
      await page.goto(caminho);
      await assentar(page);
      expect((await new AxeBuilder({ page }).analyze()).violations, `${caminho} fechado`).toEqual(
        [],
      );
      await botaoDesenho(page).click();
      await esperarODesenho(page);
      await assentar(page);
      expect((await new AxeBuilder({ page }).analyze()).violations, `${caminho} aberto`).toEqual(
        [],
      );
    }
  });

  test("o nó também abre em lista e dá o corte de 24 e de 40 no desenho", async ({ page }) => {
    await entrar(page);
    await page.setViewportSize({ width: 390, height: 800 });
    await page.goto(NO_COM_45);
    await expect(botaoLista(page)).toHaveAttribute("aria-pressed", "true");
    await expect(page.locator('[data-slot="lista-do-no"]')).toBeVisible();
    await expect(page.locator("canvas")).toHaveCount(0);
    await botaoDesenho(page).click();
    await esperarODesenho(page);
    await expect(linhasDosNos(page)).toHaveCount(24);
    await expect(page.locator('[data-slot="lista-do-no"]')).toHaveCount(0);
    await semRolagemHorizontal(page);
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto(NO_COM_45);
    await botaoDesenho(page).click();
    await esperarODesenho(page);
    await expect(linhasDosNos(page)).toHaveCount(40);
    // Um nó Passagem: o detalhe leva ao texto.
    const primeiro = linhasDosNos(page).first().getByRole("link");
    expect(await primeiro.getAttribute("href")).toMatch(/^\/passagem\//);
  });

  test("medições e capturas para o julgamento a olho (só com VISUAL_DIR)", async ({ page }) => {
    const pasta = process.env.VISUAL_DIR;
    test.skip(!pasta, "sem VISUAL_DIR");
    if (!pasta) return;
    mkdirSync(pasta, { recursive: true });
    await entrar(page);
    const telas = [
      { nome: "passagem", caminho: `/passagem/${PASSAGEM_COM_45}` },
      { nome: "no", caminho: NO_COM_45 },
    ];
    for (const { nome, caminho } of telas) {
      for (const largura of [360, 390, 768, 1280]) {
        await page.setViewportSize({ width: largura, height: 900 });
        await page.goto(caminho);
        await assentar(page);
        await page.screenshot({ path: path.join(pasta, `03-44-${nome}-lista-${largura}.png`) });
        await botaoDesenho(page).click();
        await esperarODesenho(page);
        await assentar(page);
        const esperado = largura >= 768 ? 40 : 24;
        await expect(linhasDosNos(page)).toHaveCount(esperado);
        await semRolagemHorizontal(page);
        await quadro(page).evaluate((el) => el.scrollIntoView({ block: "start" }));
        await page.screenshot({ path: path.join(pasta, `03-44-${nome}-desenho-${largura}.png`) });
        // Um nó selecionado (o topo do anel externo), com o detalhe à vista.
        if (nome === "passagem") {
          const topo = await topoDoAnelExterno(page);
          await page.mouse.click(topo.x, topo.y);
          await expect(detalhe(page)).toContainText("selecionado");
          await assentar(page);
          await page.waitForTimeout(500);
          await page.screenshot({
            path: path.join(pasta, `03-44-${nome}-selecionado-${largura}.png`),
          });
        }
      }
    }
  });
});
