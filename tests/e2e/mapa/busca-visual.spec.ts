import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { BUSCA, RESULTADO } from "../../../src/modules/mapa/textos";
import { esperarHidratado } from "../../support/hidratacao";
import { convidarParaTeste, emailDeTeste, entrarPorLink } from "../../support/login-e2e";

// Conferência RENDERIZADA da tela `/mapa` (plano 03-38; rule `visual-verification-gate`). Roda só com `VISUAL_DIR`
// (pasta das capturas e das medições):
//   VISUAL_DIR=<pasta> pnpm test:e2e tests/e2e/mapa/busca-visual.spec.ts --project=computador --workers=1
//
// CRITÉRIO (escrito ANTES de olhar; a cópia completa está em `.planning/phases/03-mapa/visual/03-38-criterio.md`):
//  1. sem rolagem horizontal em 320, 360, 390 e 1280 px, em oito estados (ocioso, populado, filtro, vazio, sem-fala,
//     erro, offline, termo-vazio);
//  2. alvos de 44 px medidos (campo, caixa, botão, "Limpar busca", link do grupo, link da referência do versículo);
//  3. `<mark>` legível sem cor: peso maior que o do vizinho, sublinhado de 2 px, fundo transparente;
//  4. chips de fala distintos pela forma: sólido (Fala de Jesus) × tracejado (Fala parcial), cada um com o texto;
//  5. sem texto cortado no `main`;
//  6. foco: abre no campo; Tab percorre campo, caixa, botão, "Limpar busca", link do grupo, link do versículo, com a posição
//     vertical nunca diminuindo e contorno visível em cada parada;
//  7. avisos: o curto a menos de 40 px abaixo da caixa; com o filtro, o longo acima do primeiro grupo e abaixo do botão;
//  8. cada estado mostra o texto do contrato; 9. uma só h1 e `lang="pt-BR"` no texto do versículo.
// A leitura a olho das capturas é do orquestrador (plano 51); aqui só se mede e se grava.

const PASTA = process.env.VISUAL_DIR;
test.skip(!PASTA, "conferência visual só com VISUAL_DIR");
test.describe.configure({ mode: "default" });

const LARGURAS = [320, 360, 390, 1280] as const;

type Linha = { estado: string; largura: number; criterio: string; ok: boolean; medida: string };
const linhas: Linha[] = [];
function registrar(estado: string, largura: number, criterio: string, ok: boolean, medida: string) {
  linhas.push({ estado, largura, criterio, ok, medida });
}

const campo = (page: Page) => page.getByRole("searchbox", { name: BUSCA.campo });
const botao = (page: Page) => page.getByRole("button", { name: BUSCA.botaoBuscar, exact: true });
const caixa = (page: Page) => page.getByRole("checkbox", { name: BUSCA.caixa });

async function abrir(page: Page): Promise<void> {
  await page.goto("/mapa");
  await expect(page.getByRole("heading", { level: 1, name: BUSCA.titulo })).toBeVisible();
  await esperarHidratado(botao(page));
}

async function buscarPor(page: Page, termo: string): Promise<void> {
  await campo(page).fill(termo);
  await botao(page).click();
}

type Estado = {
  nome: string;
  /** Leva a tela ao estado e espera ele aparecer. */
  preparar: (page: Page) => Promise<void>;
  /** Estados com realce e chip também saem em escala de cinza. */
  cinza?: boolean;
};

const ESTADOS: Estado[] = [
  { nome: "ocioso", preparar: async () => {} },
  {
    nome: "populado",
    cinza: true,
    preparar: async (page) => {
      await buscarPor(page, "amor");
      await expect(page.locator('[data-slot="versiculo-achado"]').first()).toBeVisible();
    },
  },
  {
    nome: "filtro",
    cinza: true,
    preparar: async (page) => {
      await caixa(page).click();
      await buscarPor(page, "amor");
      await expect(page.getByText(RESULTADO.avisoDoFiltro)).toBeVisible();
      await expect(page.locator('[data-slot="versiculo-achado"]').first()).toBeVisible();
    },
  },
  {
    nome: "vazio",
    preparar: async (page) => {
      await buscarPor(page, "zzxqwvbn");
      await expect(page.getByText(RESULTADO.semResultado)).toBeVisible();
    },
  },
  {
    nome: "sem-fala",
    preparar: async (page) => {
      await caixa(page).click();
      await buscarPor(page, "crítico");
      await expect(page.getByText(RESULTADO.semFalas)).toBeVisible();
    },
  },
  {
    nome: "erro",
    preparar: async (page) => {
      await page.route("**/mapa", (rota) => {
        const r = rota.request();
        if (r.method() === "POST" && r.headers()["next-action"] !== undefined) {
          return rota.abort("failed");
        }
        return rota.continue();
      });
      await buscarPor(page, "pastor");
      await expect(page.getByRole("button", { name: RESULTADO.erroAcao })).toBeVisible();
    },
  },
  {
    nome: "offline",
    preparar: async (page) => {
      await campo(page).fill("pastor");
      await page.context().setOffline(true);
      await botao(page).click();
      await expect(page.getByText(RESULTADO.offline)).toBeVisible();
    },
  },
  {
    nome: "termo-vazio",
    preparar: async (page) => {
      await botao(page).click();
      await expect(page.getByText(RESULTADO.termoVazio)).toBeVisible();
    },
  },
];

async function medir(page: Page, estado: string, largura: number): Promise<void> {
  // 1. Sem rolagem horizontal.
  const sobra = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  registrar(estado, largura, "1 sem rolagem horizontal", sobra <= 0, `sobra=${sobra}px`);

  // 2. Alvos de 44 px.
  const pequenos = await page.evaluate(() =>
    Array.from(
      document.querySelectorAll<HTMLElement>(
        "main a, main button, main input, main [role=checkbox]",
      ),
    )
      .filter((e) => !e.closest(".sr-only") && getComputedStyle(e).display !== "none")
      .map((e) => {
        const r = e.getBoundingClientRect();
        return {
          t: (e.textContent ?? e.getAttribute("aria-label") ?? "").trim().slice(0, 40),
          h: r.height,
          w: r.width,
        };
      })
      .filter((x) => x.h > 0 && (x.h < 43.5 || x.w < 43.5)),
  );
  registrar(
    estado,
    largura,
    "2 alvos de 44 px",
    pequenos.length === 0,
    pequenos.length === 0 ? "todos >= 44" : JSON.stringify(pequenos),
  );

  // 5. Sem texto cortado.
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
    "5 sem texto cortado",
    cortados.length === 0,
    cortados.length === 0 ? "nenhum" : cortados.join("; "),
  );

  // 9. Uma só h1; o texto do versículo em pt-BR.
  const h1 = await page.getByRole("heading", { level: 1 }).count();
  const semLang = await page
    .locator('[data-slot="texto-do-versiculo"]:not([lang="pt-BR"])')
    .count();
  registrar(
    estado,
    largura,
    "9 uma h1 e lang pt-BR",
    h1 === 1 && semLang === 0,
    `h1=${h1} semLang=${semLang}`,
  );
}

async function medirRealceEChips(page: Page, estado: string, largura: number): Promise<void> {
  // 3. `<mark>` por forma, não por cor.
  const marcas = await page.evaluate(() =>
    Array.from(document.querySelectorAll<HTMLElement>('[data-slot="versiculo-achado"] mark')).map(
      (m) => {
        const c = getComputedStyle(m);
        const vizinho = m.parentElement ? getComputedStyle(m.parentElement) : c;
        return {
          peso: Number(c.fontWeight),
          pesoDoTexto: Number(vizinho.fontWeight),
          linha: c.textDecorationLine,
          espessura: c.textDecorationThickness,
          fundo: c.backgroundColor,
        };
      },
    ),
  );
  const marcasOk =
    marcas.length > 0 &&
    marcas.every(
      (m) =>
        m.peso >= 600 &&
        m.peso > m.pesoDoTexto &&
        m.linha.includes("underline") &&
        m.espessura === "2px" &&
        m.fundo === "rgba(0, 0, 0, 0)",
    );
  registrar(
    estado,
    largura,
    "3 mark legível sem cor",
    marcasOk,
    `marcas=${marcas.length} ${JSON.stringify(marcas[0] ?? null)}`,
  );

  // 4. Chips pela forma.
  const chips = await page.evaluate(() =>
    Array.from(document.querySelectorAll<HTMLElement>('[data-slot="chip-de-fala"]')).map((c) => ({
      fala: c.dataset.fala ?? "",
      forma: getComputedStyle(c).borderTopStyle,
      texto: c.textContent ?? "",
    })),
  );
  const chipsOk =
    chips.length > 0 &&
    chips.every((c) =>
      c.fala === "jesus"
        ? c.forma === "solid" && c.texto === RESULTADO.chipFalaDeJesus
        : c.forma === "dashed" && c.texto === RESULTADO.chipFalaParcial,
    ) &&
    new Set(chips.map((c) => c.forma)).size === new Set(chips.map((c) => c.fala)).size;
  registrar(
    estado,
    largura,
    "4 chips distintos pela forma",
    chipsOk,
    JSON.stringify(chips.slice(0, 3)),
  );
}

async function medirAvisos(page: Page, estado: string, largura: number, comFiltro: boolean) {
  const longo = page.getByText(RESULTADO.avisoDoFiltro);
  if (!comFiltro) {
    registrar(
      estado,
      largura,
      "7 aviso longo ausente sem filtro",
      (await longo.count()) === 0,
      "count=0",
    );
    return;
  }
  const box = async (l: ReturnType<Page["locator"]>) =>
    (await l.boundingBox()) ?? { x: 0, y: 0, width: 0, height: 0 };
  const cx = await box(caixa(page));
  const curto = await box(page.getByText(BUSCA.avisoDaCaixa));
  const bt = await box(botao(page));
  const lg = await box(longo);
  // Desde o plano 03-39 o agrupamento padrão de "amor" é pelo grego (grupo de lema); o primeiro grupo de qualquer um dos dois modos.
  const g1 = await box(
    page.locator('[data-slot="resultado-passagem"], [data-slot="grupo-de-lema"]').first(),
  );
  const colado = curto.y >= cx.y + cx.height - 1 && curto.y - (cx.y + cx.height) < 40;
  const acima = lg.y + lg.height <= g1.y && lg.y >= bt.y + bt.height;
  registrar(
    estado,
    largura,
    "7 avisos junto da caixa e acima da lista",
    colado && acima,
    `caixaFim=${Math.round(cx.y + cx.height)} curtoY=${Math.round(curto.y)} botaoFim=${Math.round(bt.y + bt.height)} longoY=${Math.round(lg.y)}-${Math.round(lg.y + lg.height)} grupoY=${Math.round(g1.y)}`,
  );
}

async function medirFoco(page: Page, estado: string, largura: number) {
  await campo(page).focus();
  const paradas: { papel: string; nome: string; y: number; contorno: boolean }[] = [];
  for (let i = 0; i < 6; i += 1) {
    await page.keyboard.press("Tab");
    paradas.push(
      await page.evaluate(() => {
        const e = document.activeElement as HTMLElement;
        const c = getComputedStyle(e);
        return {
          papel: e.getAttribute("role") ?? (e.tagName === "A" ? "link" : e.tagName.toLowerCase()),
          nome: (e.textContent ?? "").trim().slice(0, 30),
          y: e.getBoundingClientRect().top + window.scrollY,
          contorno: c.outlineStyle !== "none" && Number.parseFloat(c.outlineWidth) > 0,
        };
      }),
    );
  }
  const papeis = paradas.map((p) => p.papel).slice(0, 5);
  const ordem =
    // Desde o plano 03-39 os dois botões de agrupamento vêm entre "Limpar busca" e o primeiro grupo.
    JSON.stringify(papeis) ===
      JSON.stringify(["checkbox", "button", "button", "button", "button"]) &&
    paradas[1]?.nome === BUSCA.botaoBuscar &&
    paradas[2]?.nome === BUSCA.botaoLimpar &&
    paradas[3]?.nome === RESULTADO.alternarPeloGrego &&
    paradas[4]?.nome === RESULTADO.alternarPorPassagem;
  const visual = paradas.every((p, i) => i === 0 || p.y >= (paradas[i - 1]?.y ?? 0) - 1);
  const contorno = paradas.every((p) => p.contorno);
  registrar(
    estado,
    largura,
    "6 ordem do foco",
    ordem,
    JSON.stringify(paradas.map((p) => `${p.papel}:${p.nome}`)),
  );
  registrar(
    estado,
    largura,
    "6 ordem do foco é a visual",
    visual,
    JSON.stringify(paradas.map((p) => Math.round(p.y))),
  );
  registrar(
    estado,
    largura,
    "6 contorno de foco visível",
    contorno,
    JSON.stringify(paradas.map((p) => p.contorno)),
  );
}

test("medições e capturas da tela do Mapa", async ({ page, context }, info) => {
  test.setTimeout(600_000);
  const email = emailDeTeste("mapa-busca-visual");
  await convidarParaTeste(email);
  await entrarPorLink(page, email);
  mkdirSync(PASTA as string, { recursive: true });

  for (const largura of LARGURAS) {
    await page.setViewportSize({ width: largura, height: 900 });
    for (const estado of ESTADOS) {
      await context.setOffline(false);
      await page.unroute("**/mapa");
      await abrir(page);
      // 6. Ao abrir, o foco está no campo.
      if (estado.nome === "ocioso") {
        registrar(
          estado.nome,
          largura,
          "6 foco inicial no campo",
          await campo(page).evaluate((e) => e === document.activeElement),
          "searchbox focado",
        );
      }
      await estado.preparar(page);
      await medir(page, estado.nome, largura);
      if (estado.nome === "populado" || estado.nome === "filtro") {
        await medirRealceEChips(page, estado.nome, largura);
        await medirAvisos(page, estado.nome, largura, estado.nome === "filtro");
      }
      if (estado.nome === "filtro") await medirFoco(page, estado.nome, largura);
      if (estado.nome === "termo-vazio") {
        registrar(
          estado.nome,
          largura,
          "8 campo inválido e foco",
          (await campo(page).getAttribute("aria-invalid")) === "true" &&
            (await campo(page).evaluate((e) => e === document.activeElement)),
          "aria-invalid e foco",
        );
      }
      await page.screenshot({
        path: path.join(PASTA as string, `03-38-${estado.nome}-${largura}.png`),
        fullPage: true,
      });
      if (estado.cinza) {
        // Escala de cinza: o realce e os chips têm de se ler sem cor.
        await page.addStyleTag({ content: "html{filter:grayscale(1)}" });
        await page.screenshot({
          path: path.join(PASTA as string, `03-38-${estado.nome}-${largura}-cinza.png`),
          fullPage: true,
        });
      }
      await context.setOffline(false);
    }
  }

  writeFileSync(
    path.join(PASTA as string, "03-38-medicoes.json"),
    `${JSON.stringify(linhas, null, 2)}\n`,
  );
  const falhas = linhas.filter((l) => !l.ok);
  expect(falhas, JSON.stringify(falhas, null, 2)).toEqual([]);
  info.annotations.push({ type: "medidas", description: `${linhas.length} medições` });
});
