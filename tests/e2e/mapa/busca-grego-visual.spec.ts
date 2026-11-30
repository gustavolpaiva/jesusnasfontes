import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { BUSCA, RESULTADO } from "../../../src/modules/mapa/textos";
import { esperarHidratado } from "../../support/hidratacao";
import { convidarParaTeste, emailDeTeste, entrarPorLink } from "../../support/login-e2e";

// Conferência RENDERIZADA do agrupamento pelo grego e do "Explorar" em `/mapa` (plano 03-39; rule
// `visual-verification-gate`). Roda só com `VISUAL_DIR` (pasta das capturas e das medições):
//   VISUAL_DIR=<pasta> pnpm test:e2e tests/e2e/mapa/busca-grego-visual.spec.ts --project=computador --workers=1
//
// CRITÉRIO (escrito ANTES de olhar; cópia completa em `.planning/phases/03-mapa/visual/03-39-criterio.md`):
//  1. sem rolagem horizontal em 360, 390, 768 e 1280 px, em cinco estados (grego, passagem, sem-distincao, explorar,
//     explorar-aberto); 2. alvos de 44 px (gatilhos do Explorar, 56 px); 3. sem texto cortado no `main`;
//  4. o modo marcado se vê pela forma (aria-pressed, ícone de marca, preenchimento diferente); 5. chip de origem do
//     grupo tracejado com o texto do contrato; 6. rótulo do grupo com `lang="grc-Latn"` e `translate="no"` e nenhum
//     caractere grego na página; 7. nota "Aparece também no grupo" em meta e link "Passagem: …" abaixo do texto;
//  8. `nav` "Ir para o grupo" com links de 44 px; 9. Explorar em 1 coluna até 767 px e 2 de 768 px em diante, fechado;
//  10. foco visível nos botões da alternância; 11. uma só h1.
// A leitura a olho das capturas é do orquestrador (plano 51); aqui só se mede e se grava.

const PASTA = process.env.VISUAL_DIR;
test.skip(!PASTA, "conferência visual só com VISUAL_DIR");
test.describe.configure({ mode: "default" });

const LARGURAS = [360, 390, 768, 1280] as const;
const GREGO = /[Ͱ-Ͽἀ-῿]/;

type Linha = { estado: string; largura: number; criterio: string; ok: boolean; medida: string };
const linhas: Linha[] = [];
function registrar(estado: string, largura: number, criterio: string, ok: boolean, medida: string) {
  linhas.push({ estado, largura, criterio, ok, medida });
}

const campo = (page: Page) => page.getByRole("searchbox", { name: BUSCA.campo });
const botao = (page: Page) => page.getByRole("button", { name: BUSCA.botaoBuscar, exact: true });
const peloGrego = (page: Page) =>
  page.getByRole("button", { name: RESULTADO.alternarPeloGrego, exact: true });
const porPassagem = (page: Page) =>
  page.getByRole("button", { name: RESULTADO.alternarPorPassagem, exact: true });
const versiculos = (page: Page) => page.locator('[data-slot="versiculo-achado"]');

async function abrir(page: Page): Promise<void> {
  await page.goto("/mapa");
  await expect(page.getByRole("heading", { level: 1, name: BUSCA.titulo })).toBeVisible();
  await esperarHidratado(botao(page));
}

async function buscarPor(page: Page, termo: string): Promise<void> {
  await campo(page).fill(termo);
  await botao(page).click();
  await expect(page.getByRole("status").filter({ hasText: `para “${termo}”` })).toBeVisible();
}

async function carregarTudo(page: Page): Promise<void> {
  const mais = page.getByRole("button", { name: BUSCA.botaoMostrarMais });
  while (await mais.isVisible()) {
    const antes = await versiculos(page).count();
    await mais.click();
    await expect.poll(() => versiculos(page).count()).toBeGreaterThan(antes);
  }
}

type Estado = { nome: string; preparar: (page: Page) => Promise<void>; cinza?: boolean };

const ESTADOS: Estado[] = [
  {
    nome: "grego",
    cinza: true,
    preparar: async (page) => {
      await buscarPor(page, "amor");
      await expect(page.locator('[data-slot="grupo-de-lema"]').first()).toBeVisible();
      await carregarTudo(page);
    },
  },
  {
    nome: "passagem",
    preparar: async (page) => {
      await buscarPor(page, "amor");
      await expect(page.locator('[data-slot="grupo-de-lema"]').first()).toBeVisible();
      await porPassagem(page).click();
      await expect(page.locator('[data-slot="resultado-passagem"]').first()).toBeVisible();
    },
  },
  {
    nome: "sem-distincao",
    preparar: async (page) => {
      await buscarPor(page, "pastor");
      await expect(page.getByText(RESULTADO.semDistincao)).toBeVisible();
    },
  },
  {
    nome: "explorar",
    preparar: async (page) => {
      await expect(page.getByRole("heading", { level: 2, name: RESULTADO.explorar })).toBeVisible();
    },
  },
  {
    nome: "explorar-aberto",
    preparar: async (page) => {
      await page.getByRole("button", { name: /^Pessoas \(\d+\)$/ }).click();
      await expect(page.locator('[data-slot="explorar-no"]').first()).toBeVisible();
      // O chevron gira em 150 ms: medir no meio da transição lê a diagonal do ícone como texto cortado.
      await page.evaluate(() => Promise.all(document.getAnimations().map((a) => a.finished)));
    },
  },
];

async function medirComum(page: Page, estado: string, largura: number): Promise<void> {
  const sobra = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  registrar(estado, largura, "1 sem rolagem horizontal", sobra <= 0, `sobra=${sobra}px`);

  const pequenos = await page.evaluate(() =>
    Array.from(document.querySelectorAll<HTMLElement>("main a, main button, main input"))
      .filter((e) => !e.closest(".sr-only") && getComputedStyle(e).display !== "none")
      .map((e) => {
        const r = e.getBoundingClientRect();
        const minimo =
          e.closest('[data-slot="explorar-grupo"]') && e.tagName === "BUTTON" ? 56 : 44;
        return {
          t: (e.textContent ?? e.getAttribute("aria-label") ?? "").trim().slice(0, 40),
          h: Math.round(r.height),
          w: Math.round(r.width),
          minimo,
        };
      })
      .filter((x) => x.h > 0 && (x.h < x.minimo - 0.5 || x.w < 43.5)),
  );
  registrar(
    estado,
    largura,
    "2 alvos de 44 px (gatilho do Explorar 56)",
    pequenos.length === 0,
    pequenos.length === 0 ? "todos no mínimo" : JSON.stringify(pequenos),
  );

  const cortados = await page.evaluate(() =>
    Array.from(document.querySelectorAll<HTMLElement>("main *"))
      .filter((e) => {
        const css = getComputedStyle(e);
        return (
          e.scrollWidth > e.clientWidth + 1 &&
          css.display !== "inline" &&
          !e.classList.contains("sr-only") &&
          css.overflowX !== "auto" &&
          css.overflowX !== "scroll"
        );
      })
      .map(
        (e) =>
          `${e.tagName.toLowerCase()}[${e.dataset.slot ?? ""}] ${e.scrollWidth}>${e.clientWidth}`,
      ),
  );
  registrar(
    estado,
    largura,
    "3 sem texto cortado",
    cortados.length === 0,
    cortados.length === 0 ? "nenhum" : cortados.join("; "),
  );

  const h1 = await page.getByRole("heading", { level: 1 }).count();
  registrar(estado, largura, "11 uma h1", h1 === 1, `h1=${h1}`);
}

async function medirAlternancia(page: Page, estado: string, largura: number): Promise<void> {
  const botoes = await page.evaluate(() =>
    Array.from(
      document.querySelectorAll<HTMLElement>('[data-slot="alternar-agrupamento"] button'),
    ).map((b) => ({
      pressionado: b.getAttribute("aria-pressed"),
      marca: b.querySelector("svg") !== null,
      fundo: getComputedStyle(b).backgroundColor,
    })),
  );
  const marcados = botoes.filter((b) => b.pressionado === "true");
  const ok =
    botoes.length === 2 &&
    marcados.length === 1 &&
    marcados[0]?.marca === true &&
    botoes.filter((b) => b.marca).length === 1 &&
    botoes[0]?.fundo !== botoes[1]?.fundo;
  registrar(estado, largura, "4 modo marcado pela forma", ok, JSON.stringify(botoes));

  // 10. Foco visível nos dois botões.
  const contornos: boolean[] = [];
  for (const b of [peloGrego(page), porPassagem(page)]) {
    // Foco por teclado (Shift+Tab e Tab de volta): `focus()` sozinho, depois de um clique, não casa `:focus-visible`.
    await b.focus();
    await page.keyboard.press("Shift+Tab");
    await page.keyboard.press("Tab");
    contornos.push(
      await b.evaluate((e) => {
        const c = getComputedStyle(e);
        return c.outlineStyle !== "none" && Number.parseFloat(c.outlineWidth) > 0;
      }),
    );
  }
  registrar(
    estado,
    largura,
    "10 foco visível na alternância",
    contornos.every(Boolean),
    JSON.stringify(contornos),
  );
}

async function medirGrego(page: Page, estado: string, largura: number): Promise<void> {
  const chips = await page.evaluate(() =>
    Array.from(document.querySelectorAll<HTMLElement>('[data-slot="grupo-de-lema"]')).map((g) => ({
      forma: g.querySelector<HTMLElement>('[data-slot="parte-origem"]')
        ? getComputedStyle(
            g.querySelector<HTMLElement>('[data-slot="parte-origem"]') as HTMLElement,
          ).borderTopStyle
        : "",
      texto: g.querySelector('[data-slot="parte-origem"]')?.textContent ?? "",
      estado: g.querySelector('[data-slot="parte-estado"]')?.textContent ?? "",
    })),
  );
  registrar(
    estado,
    largura,
    "5 chip de origem tracejado com o texto do contrato",
    chips.length >= 2 &&
      chips.every(
        (c) =>
          c.forma === "dashed" &&
          c.texto === "Inferida por IA · associação de palavra" &&
          c.estado === "Não revisada por pessoa",
      ),
    JSON.stringify(chips),
  );

  const rotulos = await page.evaluate(() =>
    Array.from(document.querySelectorAll('[data-slot="grupo-de-lema"] h2')).map((h) => {
      const s = h.querySelector("[lang]");
      return { lang: s?.getAttribute("lang") ?? "", translate: s?.getAttribute("translate") ?? "" };
    }),
  );
  const texto = await page.evaluate(() => {
    const copia = document.body.cloneNode(true) as HTMLElement;
    for (const e of copia.querySelectorAll("script,style,noscript,template")) e.remove();
    return copia.textContent ?? "";
  });
  registrar(
    estado,
    largura,
    "6 rótulo com lang e translate, sem caractere grego",
    rotulos.length >= 2 &&
      rotulos.every((r) => r.lang === "grc-Latn" && r.translate === "no") &&
      !GREGO.test(texto),
    JSON.stringify(rotulos),
  );

  const nota = await page.evaluate(() => {
    const li = Array.from(
      document.querySelectorAll<HTMLElement>(
        '[data-slot="grupo-de-lema"] [data-slot="versiculo-achado"]',
      ),
    ).find((e) => (e.textContent ?? "").includes("Aparece também no grupo"));
    if (!li) return null;
    const texto = li.querySelector<HTMLElement>('[data-slot="texto-do-versiculo"]');
    const notas = li.querySelector<HTMLElement>('[data-slot="notas-do-grego"]');
    const link = notas?.querySelector<HTMLElement>("a");
    if (!(texto && notas && link)) return null;
    return {
      corDaNota: getComputedStyle(notas).color,
      corDoTexto: getComputedStyle(texto).color,
      notaAbaixo: notas.getBoundingClientRect().top >= texto.getBoundingClientRect().bottom - 1,
      linkAbaixo: link.getBoundingClientRect().top >= texto.getBoundingClientRect().bottom - 1,
    };
  });
  registrar(
    estado,
    largura,
    "7 nota em meta e link da Passagem abaixo do texto",
    nota?.notaAbaixo === true && nota.linkAbaixo && nota.corDaNota !== nota.corDoTexto,
    JSON.stringify(nota),
  );

  const salto = await page.evaluate(() =>
    Array.from(document.querySelectorAll<HTMLElement>('[data-slot="ir-para-o-grupo"] a')).map(
      (a) => ({
        h: Math.round(a.getBoundingClientRect().height),
        href: a.getAttribute("href"),
      }),
    ),
  );
  registrar(
    estado,
    largura,
    "8 salto com links de 44 px na ordem dos grupos",
    salto.length >= 3 &&
      salto.every((s) => s.h >= 44) &&
      JSON.stringify(salto.map((s) => s.href)) ===
        JSON.stringify([...salto.map((s) => s.href)].sort()),
    JSON.stringify(salto),
  );
}

async function medirExplorar(page: Page, estado: string, largura: number): Promise<void> {
  if (estado === "explorar") {
    const gatilhos = await page.evaluate(() =>
      Array.from(
        document.querySelectorAll<HTMLElement>('[data-slot="explorar-grupo"] > button'),
      ).map((b) => b.getAttribute("aria-expanded")),
    );
    registrar(
      estado,
      largura,
      "9 gatilhos do Explorar fechados",
      gatilhos.length >= 2 && gatilhos.every((a) => a === "false"),
      JSON.stringify(gatilhos),
    );
    return;
  }
  const colunas = await page.evaluate(
    () =>
      getComputedStyle(
        document.querySelector('[data-slot="explorar-grupo"] ul') as HTMLElement,
      ).gridTemplateColumns.split(" ").length,
  );
  const esperado = largura >= 768 ? 2 : 1;
  registrar(
    estado,
    largura,
    "9 colunas do Explorar (1 até 767 px, 2 de 768 px)",
    colunas === esperado,
    `colunas=${colunas} esperado=${esperado}`,
  );
}

test.describe("mapa busca grego visual", () => {
  test.afterAll(() => {
    if (!PASTA) return;
    mkdirSync(PASTA, { recursive: true });
    writeFileSync(path.join(PASTA, "03-39-medicoes.json"), `${JSON.stringify(linhas, null, 2)}\n`);
    const falhas = linhas.filter((l) => !l.ok);
    console.log(`03-39 visual: ${linhas.length} medições, ${falhas.length} falhas`);
    for (const f of falhas)
      console.log(`  FALHA ${f.estado}@${f.largura} ${f.criterio}: ${f.medida}`);
  });

  test("medições e capturas em quatro larguras", async ({ page }) => {
    test.setTimeout(900_000);
    if (!PASTA) return;
    mkdirSync(PASTA, { recursive: true });
    const email = emailDeTeste("mapa-grego-visual");
    await convidarParaTeste(email);
    await entrarPorLink(page, email);
    for (const largura of LARGURAS) {
      for (const estado of ESTADOS) {
        await page.setViewportSize({ width: largura, height: 900 });
        await abrir(page);
        await estado.preparar(page);
        await medirComum(page, estado.nome, largura);
        if (estado.nome === "grego") {
          await medirAlternancia(page, estado.nome, largura);
          await medirGrego(page, estado.nome, largura);
        }
        if (estado.nome === "passagem") await medirAlternancia(page, estado.nome, largura);
        if (estado.nome.startsWith("explorar")) await medirExplorar(page, estado.nome, largura);
        await page.evaluate(() => window.scrollTo(0, 0));
        await page.screenshot({
          path: path.join(PASTA, `03-39-${estado.nome}-${largura}.png`),
          fullPage: true,
        });
        if (estado.cinza) {
          await page.addStyleTag({ content: "html{filter:grayscale(1)}" });
          await page.screenshot({
            path: path.join(PASTA, `03-39-${estado.nome}-${largura}-cinza.png`),
            fullPage: true,
          });
        }
      }
    }
    expect(linhas.length).toBeGreaterThan(0);
  });
});
