import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { paraEndereco } from "../../../src/modules/mapa/endereco-da-passagem";
import { convidarParaTeste, emailDeTeste, entrarPorLink } from "../../support/login-e2e";
import { CENARIOS, ELEMENTOS } from "../../support/mapa-semente";

// Conferência RENDERIZADA da tela `/passagem/[ref]` (plano 03-41; rule `visual-verification-gate`). Roda só com
// `VISUAL_DIR` (pasta das capturas e das medições). O critério está escrito ANTES de olhar em
// `.planning/phases/03-mapa/visual/03-41-criterio.md`; este arquivo só o mede e grava as capturas.
//   VISUAL_DIR=<pasta> pnpm test:e2e tests/e2e/mapa/passagem-visual.spec.ts --project=computador

const PASTA = process.env.VISUAL_DIR;
test.skip(!PASTA, "conferência visual só com VISUAL_DIR");
test.describe.configure({ mode: "default" });

const LARGURAS = [320, 360, 390, 1280] as const;

const endereco = (inicio: number, fim: number): string => {
  const e = paraEndereco(inicio, fim);
  if (!e) throw new Error("sem endereço");
  return e;
};

const TELAS = [
  {
    nome: "completa",
    ref: endereco(ELEMENTOS.passagemCompleta.inicio, ELEMENTOS.passagemCompleta.fim),
  },
  {
    nome: "so-inferidas",
    ref: endereco(CENARIOS.passagemSoComInferidas.inicio, CENARIOS.passagemSoComInferidas.fim),
  },
  {
    nome: "vazio",
    ref: endereco(CENARIOS.passagemSemLigacao.inicio, CENARIOS.passagemSemLigacao.fim),
  },
] as const;

type Linha = { tela: string; largura: number; criterio: string; ok: boolean; medida: string };
const linhas: Linha[] = [];

function registrar(tela: string, largura: number, criterio: string, ok: boolean, medida: string) {
  linhas.push({ tela, largura, criterio, ok, medida });
}

async function medir(page: Page, tela: string, largura: number): Promise<void> {
  // 1. Sem rolagem horizontal.
  const sobra = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  registrar(tela, largura, "1 sem rolagem horizontal", sobra <= 0, `sobra=${sobra}px`);

  // 2. Alvos de 44 px.
  const pequenos = await page.evaluate(() =>
    Array.from(document.querySelectorAll<HTMLElement>("main a, main button"))
      .filter((e) => !e.closest(".sr-only") && getComputedStyle(e).display !== "none")
      .map((e) => {
        const r = e.getBoundingClientRect();
        return { t: (e.textContent ?? "").trim().slice(0, 40), h: r.height, w: r.width };
      })
      .filter((x) => x.h > 0 && (x.h < 43.5 || x.w < 43.5)),
  );
  registrar(
    tela,
    largura,
    "2 alvos de 44 px",
    pequenos.length === 0,
    pequenos.length === 0 ? "todos >= 44" : JSON.stringify(pequenos),
  );

  // 3. Chips pela forma.
  const chips = await page.evaluate(() => ({
    extraidas: Array.from(document.querySelectorAll<HTMLElement>('[data-slot="parte-origem"]')).map(
      (e) => ({
        forma: getComputedStyle(e).borderTopStyle,
        texto: e.textContent ?? "",
      }),
    ),
    estados: Array.from(document.querySelectorAll<HTMLElement>('[data-slot="parte-estado"]')).map(
      (e) => getComputedStyle(e).backgroundColor,
    ),
  }));
  const formaCerta = chips.extraidas.every((c) =>
    c.texto.startsWith("Extraída") ? c.forma === "solid" : c.forma === "dashed",
  );
  const estadoCheio = chips.estados.every((c) => c !== "rgba(0, 0, 0, 0)");
  registrar(
    tela,
    largura,
    "3 chips distintos pela forma",
    formaCerta && estadoCheio,
    `origem=${chips.extraidas.length} estado=${chips.estados.length}`,
  );

  // 4. Sem texto cortado.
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
    tela,
    largura,
    "4 sem texto cortado",
    cortados.length === 0,
    cortados.length === 0 ? "nenhum" : cortados.join("; "),
  );
}

test("medições e capturas da tela da Passagem", async ({ page }, info) => {
  test.setTimeout(240_000);
  const email = emailDeTeste("mapa-passagem-visual");
  await convidarParaTeste(email);
  await entrarPorLink(page, email);
  mkdirSync(PASTA as string, { recursive: true });

  for (const largura of LARGURAS) {
    await page.setViewportSize({ width: largura, height: 900 });
    for (const tela of TELAS) {
      await page.goto(`/passagem/${tela.ref}`);
      await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
      await expect(page.locator('[data-slot="painel-de-ligacoes"]')).toBeVisible();
      await medir(page, tela.nome, largura);
      await page.screenshot({
        path: path.join(PASTA as string, `03-41-${tela.nome}-${largura}.png`),
        fullPage: true,
      });
      if (tela.nome === "completa" || tela.nome === "so-inferidas") {
        // Escala de cinza: a separação entre os casos de chip tem de se ler sem cor.
        await page.addStyleTag({ content: "html{filter:grayscale(1)}" });
        await page.screenshot({
          path: path.join(PASTA as string, `03-41-${tela.nome}-${largura}-cinza.png`),
          fullPage: true,
        });
        await page.reload();
      }
    }
  }

  // 5. Ordem dos grupos no DOM e 6. versículo-alvo, na tela completa em 1280.
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto(`/passagem/${TELAS[0].ref}#v-19`);
  const titulos = (
    await page.locator('[data-slot="grupo-de-ligacoes"] > h2').allTextContents()
  ).map((t) => t.replace(/\s+\(\d+\)\s*$/, "").trim());
  registrar(
    "completa",
    1280,
    "5 ordem dos grupos",
    JSON.stringify(titulos) ===
      JSON.stringify(["Paralelas", "Referências cruzadas", "Pessoas", "Lugares", "Temas"]),
    titulos.join(" > "),
  );
  const alvo = await page.locator("#v-19").evaluate((e) => {
    const c = getComputedStyle(e);
    return { sombra: c.boxShadow, fundo: c.backgroundColor };
  });
  const vizinho = await page.locator("#v-20").evaluate((e) => {
    const c = getComputedStyle(e);
    return { sombra: c.boxShadow, fundo: c.backgroundColor };
  });
  registrar(
    "completa",
    1280,
    "6 versículo-alvo por forma",
    /inset/.test(alvo.sombra) &&
      /2px 0px 0px/.test(alvo.sombra) &&
      alvo.fundo !== "rgba(0, 0, 0, 0)" &&
      vizinho.sombra === "none" &&
      vizinho.fundo === "rgba(0, 0, 0, 0)",
    `alvo=${alvo.sombra} | vizinho=${vizinho.sombra}`,
  );
  await page.screenshot({
    path: path.join(PASTA as string, "03-41-versiculo-alvo-1280.png"),
    fullPage: false,
  });

  writeFileSync(
    path.join(PASTA as string, "03-41-medicoes.json"),
    `${JSON.stringify(linhas, null, 2)}\n`,
  );
  const falhas = linhas.filter((l) => !l.ok);
  expect(falhas, JSON.stringify(falhas, null, 2)).toEqual([]);
  info.annotations.push({ type: "medidas", description: `${linhas.length} medições` });
});
