import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { paraEndereco } from "../../../src/modules/mapa/endereco-da-passagem";
import {
  botaoDesenho,
  entrar,
  esperarODesenho,
  NO_COM_45,
  PASSAGEM_COM_45,
  quadro,
} from "../../support/desenho-e2e";
import { conferirRotulos, type GeometriaDoDesenho } from "../../support/geometria-do-desenho";
import { escrever } from "../../support/login-e2e";

// Rótulos do desenho (plano 03-52; critérios R-01 a R-04 e Q-01 a Q-03 de `visual/03-52-criterios.md`): nenhum rótulo sobre outro
// rótulo, nenhum sobre um nó que não é o dono dele, nenhum cortado pela borda do quadro, o central e o selecionado sempre rotulados,
// o canvas dentro da largura interna do quadro e o desenho no centro com poucos vizinhos. A medida sai do que o componente entrega ao
// Sigma (`data-rotulos` no quadro, em px do quadro) e é conferida por código DESTE arquivo (`geometria-do-desenho.ts`), com controles
// positivos no teste unitário do conferidor.
//
// Capturas: com `VISUAL_DIR`, grava o recorte do quadro em `03-52-rotulos-<fase>-...png`; `ROTULOS_FASE=antes` marca o estado de partida
// (sem `data-rotulos`; só captura, não mede), qualquer outro valor (ou nenhum) é o estado final.
//   VISUAL_DIR=<pasta> ROTULOS_FASE=depois pnpm test:e2e tests/e2e/mapa/desenho-rotulos.spec.ts --workers=1 --project=computador

const PASTA = process.env.VISUAL_DIR;
const FASE = process.env.ROTULOS_FASE ?? "depois";
const ANTES = FASE === "antes";
const LARGURAS = [320, 360, 390, 1280] as const;

test.describe.configure({ mode: "default", timeout: 240_000 });

const caixaDoQuadro = (page: Page) => quadro(page).first();

async function geometria(page: Page): Promise<GeometriaDoDesenho> {
  const bruto = await caixaDoQuadro(page).getAttribute("data-rotulos");
  if (!bruto) throw new Error("o quadro não tem data-rotulos");
  return JSON.parse(bruto) as GeometriaDoDesenho;
}

/** Espera o componente publicar a geometria de depois do último movimento da câmera. */
async function geometriaAssentada(page: Page): Promise<GeometriaDoDesenho> {
  await page.waitForTimeout(500);
  return geometria(page);
}

async function capturar(page: Page, nome: string): Promise<void> {
  if (!PASTA) return;
  mkdirSync(PASTA, { recursive: true });
  await caixaDoQuadro(page).evaluate((el) => el.scrollIntoView({ block: "center" }));
  await page.waitForTimeout(300);
  await caixaDoQuadro(page).screenshot({
    path: path.join(PASTA, `03-52-rotulos-${FASE}-${nome}.png`),
  });
}

/** O ponto da tela de um nó do anel externo: pela geometria publicada, ou (antes) pela conta do 03-44 com o raio do Sigma. */
async function pontoDoNo(page: Page, indice: number): Promise<{ x: number; y: number }> {
  await caixaDoQuadro(page).evaluate((el) => el.scrollIntoView({ block: "center" }));
  const caixa = await caixaDoQuadro(page).boundingBox();
  if (!caixa) throw new Error("o quadro não tem caixa");
  if (ANTES) {
    const raio = (Math.min(caixa.width - 2, caixa.height - 2) - 60) / 2;
    return { x: caixa.x + caixa.width / 2, y: caixa.y + caixa.height / 2 - raio };
  }
  const g = await geometria(page);
  const vizinhos = g.nos.filter((n) => !n.central);
  const no = vizinhos[indice];
  if (!no) throw new Error("sem nó");
  // O quadro tem borda de 1 px; as coordenadas da geometria são do interior.
  return { x: caixa.x + 1 + no.x, y: caixa.y + 1 + no.y };
}

const tela = (page: Page) => page.locator('[data-slot="detalhe-do-no"]');

async function abrirODesenho(page: Page, endereco: string): Promise<void> {
  await page.goto(endereco);
  await expect(botaoDesenho(page)).toBeVisible();
  await botaoDesenho(page).click();
  await esperarODesenho(page);
}

test.describe("mapa desenho rotulos", () => {
  test("mapa desenho rotulos: Passagem de 45 ligações, sem seleção e com nó selecionado, em 320, 360, 390 e 1280 px", async ({
    page,
  }, info) => {
    await entrar(page, `mapa-rotulos-passagem-${info.project.name}`);
    const relatorio: Record<string, unknown>[] = [];
    for (const largura of LARGURAS) {
      await page.setViewportSize({ width: largura, height: 900 });
      await abrirODesenho(page, `/passagem/${PASSAGEM_COM_45}`);
      await capturar(page, `passagem-${largura}`);
      if (!ANTES) {
        const g = await geometriaAssentada(page);
        const r = conferirRotulos(g);
        relatorio.push({ largura, tela: "passagem", ...r.resumo });
        expect(r.falhas, `${largura}px sem seleção: ${JSON.stringify(r.falhas)}`).toEqual([]);
        // Q-01
        const encaixe = await caixaDoQuadro(page).evaluate((el) => ({
          interna: el.clientWidth,
          filho: (el.firstElementChild as HTMLElement | null)?.scrollWidth ?? 0,
          canvas: el.querySelector("canvas")?.getBoundingClientRect().width ?? 0,
        }));
        expect(encaixe.filho, `Q-01 filho ${JSON.stringify(encaixe)}`).toBeLessThanOrEqual(
          encaixe.interna,
        );
        expect(encaixe.canvas, `Q-01 canvas ${JSON.stringify(encaixe)}`).toBeLessThanOrEqual(
          encaixe.interna,
        );
        // Q-03
        expect(r.resumo.menorCordaPx, `Q-03 corda em ${largura}px`).toBeGreaterThanOrEqual(43.9);
      }
      // Com um nó selecionado (o do topo do anel externo).
      const ponto = await pontoDoNo(page, ANTES ? 0 : 9);
      await expect(async () => {
        await page.mouse.click(ponto.x, ponto.y);
        await expect(tela(page)).not.toBeEmpty({ timeout: 1500 });
      }).toPass({ timeout: 15_000 });
      await page.mouse.move(2, 2);
      await page.waitForTimeout(600);
      await capturar(page, `passagem-${largura}-selecionado`);
      if (!ANTES) {
        const g = await geometriaAssentada(page);
        const r = conferirRotulos(g);
        relatorio.push({ largura, tela: "passagem-selecionado", ...r.resumo });
        expect(r.falhas, `${largura}px com seleção: ${JSON.stringify(r.falhas)}`).toEqual([]);
        expect(g.selecionado, "o selecionado tem rótulo").not.toBeNull();
        // Onde cabe (a partir de 390 px), o selecionado ganha rótulo; em 320 e 360 px o detalhe sob o quadro é o canal garantido.
        if (largura >= 390) expect(r.resumo.selecionadoRotulado).toBe(true);
      }
    }
    if (PASTA && !ANTES) {
      writeFileSync(
        path.join(PASTA, `03-52-rotulos-${info.project.name}-passagem.json`),
        `${JSON.stringify(relatorio, null, 2)}\n`,
      );
    }
  });

  test("mapa desenho rotulos: nó de 45 ligações, em 320, 390 e 1280 px", async ({ page }, info) => {
    await entrar(page, `mapa-rotulos-no-${info.project.name}`);
    const relatorio: Record<string, unknown>[] = [];
    for (const largura of [320, 390, 1280] as const) {
      await page.setViewportSize({ width: largura, height: 900 });
      await abrirODesenho(page, NO_COM_45);
      await capturar(page, `no-${largura}`);
      if (!ANTES) {
        const g = await geometriaAssentada(page);
        const r = conferirRotulos(g);
        relatorio.push({ largura, tela: "no", ...r.resumo });
        expect(r.falhas, `${largura}px: ${JSON.stringify(r.falhas)}`).toEqual([]);
        expect(r.resumo.menorCordaPx, `Q-03 corda em ${largura}px`).toBeGreaterThanOrEqual(43.9);
      }
    }
    if (PASTA && !ANTES) {
      writeFileSync(
        path.join(PASTA, `03-52-rotulos-${info.project.name}-no.json`),
        `${JSON.stringify(relatorio, null, 2)}\n`,
      );
    }
  });

  // Q-02: o desenho fica no centro do quadro mesmo com poucos vizinhos (hipótese do 03-44: o Sigma ajustava o grafo à caixa dos nós).
  for (const vizinhos of [1, 3] as const) {
    test(`mapa desenho rotulos: com ${vizinhos} vizinho${vizinhos === 1 ? "" : "s"} o nó central fica no centro do quadro`, async ({
      page,
    }, info) => {
      const inicio = 41013000 + vizinhos * 10 + (info.project.name === "celular" ? 5 : 0);
      const fim = inicio + 2;
      const endereco = paraEndereco(inicio, fim);
      if (!endereco) throw new Error("sem endereço");
      await escrever(
        `insert into acervo.mapa_ligacao
           (tipo, a_inicio, a_fim, b_tipo, b_inicio, b_fim, origem, conjunto_ou_metodo, versao_do_dado, votos,
            estado_revisao, exibir, chave_natural)
         select 'referencia_cruzada', $1::int, $2::int, 'passagem', 43006000 + g, 43006000 + g, 'extraida',
                'openbible-referencias', 'teste', g, 'nao_revisada', true, 'e2e-rotulos-poucos-' || $1 || '-' || g
           from generate_series(1, $3::int) g
         on conflict (chave_natural) do nothing`,
        [String(inicio), String(fim), String(vizinhos)],
      );
      await entrar(page, `mapa-rotulos-poucos-${vizinhos}-${info.project.name}`);
      const medidas: Record<string, unknown>[] = [];
      for (const largura of LARGURAS) {
        await page.setViewportSize({ width: largura, height: 900 });
        await abrirODesenho(page, `/passagem/${endereco}`);
        await capturar(page, `poucos-${vizinhos}-${largura}`);
        if (ANTES) continue;
        const g = await geometriaAssentada(page);
        const centro = g.nos.find((n) => n.central);
        if (!centro) throw new Error("sem nó central");
        const desvio = Math.hypot(centro.x - g.largura / 2, centro.y - g.altura / 2);
        medidas.push({
          largura,
          vizinhos: g.nos.length - 1,
          desvioDoCentroPx: Math.round(desvio * 10) / 10,
        });
        expect(g.nos.length - 1, "vizinhos no desenho").toBe(vizinhos);
        expect.soft(desvio, `Q-02 ${vizinhos} vizinho(s) em ${largura}px`).toBeLessThanOrEqual(2);
        expect(conferirRotulos(g).falhas).toEqual([]);
      }
      if (PASTA && !ANTES) {
        writeFileSync(
          path.join(PASTA, `03-52-rotulos-${info.project.name}-poucos-${vizinhos}.json`),
          `${JSON.stringify(medidas, null, 2)}\n`,
        );
      }
    });
  }
});
