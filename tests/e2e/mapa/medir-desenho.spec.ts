import { execSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { DESENHO } from "../../../src/modules/mapa/textos";
import {
  botaoDesenho,
  botaoLista,
  entrar,
  esperarODesenho,
  PASSAGEM_COM_45,
  quadro,
} from "../../support/desenho-e2e";
import { resumir } from "../../support/estatistica-de-tempos";
import { esperarHidratado } from "../../support/hidratacao";

// MEDIÇÃO do desenho sob CPU emulada (plano 03-45; SP-3d, D-22; MAPA-07) — NÃO é portão: falhar a
// referência é relato, não reprovação.
//
// REFERÊNCIA DECLARADA ANTES DE MEDIR (nenhum número existia quando estas linhas foram escritas; o
// plano 03-45 as fixa e o relatório `sp3d-desenho.md` as repete):
//   · abrir o desenho (clique em "Ver desenho" até o canvas visível e o primeiro quadro): até
//     3.000 ms na mediana, com CPU 6×;
//   · tocar num nó até a seleção aparecer (o DetalheDoNo mudar): até 300 ms na mediana, com CPU 6×.
// Nenhum aparelho real foi medido: o número serve de alarme para o fechamento, não de veredito.
//
// O que esta medição NÃO prova (declarado com todas as letras):
//   · o Chromium sem cabeça renderiza por SOFTWARE (SwiftShader/ANGLE por CPU): os tempos são um
//     PISO do custo de CPU, não uma medida de GPU nem de aparelho real (A13 da pesquisa da fase);
//   · Android de gama média real e iPhone real ficam NÃO EXERCIDO (o aparelho é do dono, D-22).
//
// O plano citava `/passagem/mc-6.30-44`; a semente do Mapa não dá a essa Passagem vizinhos para o
// corte de 24 nós do celular, então mede-se na que o 03-44 semeou para este fim: Mc 12:1-5, com 45
// Referências cruzadas (o desenho de celular mostra as 24 primeiras). A Passagem muda o número de
// nós, não o caminho medido (layout, import do Sigma, primeiro quadro, seleção).
//
// Toques do emulador: a síntese de clique do Chromium sem cabeça às vezes ENGOLE um toque, e toques
// que vieram DEPOIS de outra interação no canvas foram sistematicamente engolidos nas tentativas
// desta medição (o 03-44 embrulha os próprios toques em `toPass` pela mesma razão, e nunca toca num
// nó DEPOIS de limpar). Por isso cada toque medido é o PRIMEIRO toque num desenho RECADÉM-ABERTO —
// o cenário do Estudante que abre o desenho e toca num nó —, despachado com NADA pendente: o
// cronômetro mora na página (pointerdown de toque até o DetalheDoNo mudar, por observadores
// instalados antes do toque) e a leitura vem depois. O clique de mouse nunca toca o canvas. Um
// toque engolido (15 s sem seleção) é DESCARTADO com o motivo no JSON (`descartesToque`), nunca
// medido como zero.
//
// RODAR (medição isolada, um worker, máquina quieta — G9):
//   JNF_MEDIR_TEMPO=1 JNF_MEDIR_DESENHO=1 \
//     JNF_MEDIR_DESENHO_ARQUIVO=<caminho absoluto do json> \
//     pnpm test:e2e tests/e2e/mapa/medir-desenho.spec.ts --workers=1 --project=medicao-tempo
// Sem `JNF_MEDIR_TEMPO=1` o projeto `medicao-tempo` não existe e os projetos comuns (grepInvert de
// `@medicao-tempo`) nem enxergam este arquivo; sem `JNF_MEDIR_DESENHO=1` o teste é PULADO.
//
// O JSON bruto vai para `JNF_MEDIR_DESENHO_ARQUIVO` (padrão `test-results/sp3d-desenho.json`); o
// relatório com a tabela, a referência e as linhas NÃO EXERCIDO é escrito à mão em
// `.planning/phases/03-mapa/medicoes/sp3d-desenho.md`.

/** As taxas de CPU pedidas pelo plano (1× de base, 4× e 6× de D-22). */
const TAXAS = [1, 4, 6] as const;
/** As repetições por taxa. */
const REPETICOES = 10;
/** Toques (ou aberturas) engolidos além disto: a medição desiste com erro alto. */
const MAXIMO_DESCARTES = 8;
/** Para onde vai o JSON bruto. */
const ARQUIVO = path.resolve(
  process.env.JNF_MEDIR_DESENHO_ARQUIVO ?? "test-results/sp3d-desenho.json",
);

const detalhe = (page: Page) => page.locator('[data-slot="detalhe-do-no"]');

/** O cronômetro do toque que mora na página: marcado no pointerdown de toque, fechado no detalhe. */
type MedidaDoToque = { tocou: boolean; inicio: number; fim: number };

function gravar(dados: unknown): void {
  mkdirSync(path.dirname(ARQUIVO), { recursive: true });
  writeFileSync(ARQUIVO, `${JSON.stringify(dados, null, 2)}\n`);
}

const uptime = (): string => execSync("uptime").toString().trim();

/**
 * A duração, medida DENTRO da página (sem a latência do protocolo), do clique em "Ver desenho" até
 * o canvas existir e passar por dois `requestAnimationFrame`: o primeiro quadro. O relógio começa
 * no evento de clique do botão (o que o plano chama de "do clique") e o observador de mutação vê o
 * canvas do Sigma entrar na árvore. O vigia devolve `null` (clicou e nada abriu) para a repetição
 * ser descartada, não contada como zero.
 */
function cronometrarAbertura(page: Page): Promise<number | null> {
  return page.evaluate((nome: string) => {
    return new Promise<number | null>((resolver, rejeitar) => {
      const botao = Array.from(document.querySelectorAll("button")).find(
        (b) => (b.textContent ?? "").trim() === nome,
      );
      if (!botao) {
        rejeitar(new Error("o botão 'Ver desenho' não foi encontrado"));
        return;
      }
      let inicio = 0;
      let concluida = false;
      const aoClicar = () => {
        inicio = performance.now();
      };
      const olhar = new MutationObserver(() => {
        if (inicio > 0 && document.querySelector('[data-slot="visao-desenho"] canvas')) {
          // O primeiro quadro: dois requestAnimationFrame depois do canvas existir.
          requestAnimationFrame(() =>
            requestAnimationFrame(() => {
              const duracao = performance.now() - inicio;
              concluir(() => resolver(duracao));
            }),
          );
        }
      });
      const vigia = setTimeout(() => concluir(() => resolver(null)), 20_000);
      const concluir = (encerrar: () => void) => {
        if (concluida) return;
        concluida = true;
        clearTimeout(vigia);
        botao.removeEventListener("click", aoClicar);
        olhar.disconnect();
        encerrar();
      };
      botao.addEventListener("click", aoClicar, { once: true });
      olhar.observe(document.body, { childList: true, subtree: true });
    });
  }, DESENHO.verDesenho);
}

/**
 * Prepara, na página, o cronômetro de um toque: um `pointerdown` de dedo marca o início (o momento
 * em que o dedo encosta, o que o plano chama de "do toque") e o observador de mutação do
 * DetalheDoNo marca o fim quando a seleção aparece. Chama-se com o desenho já aberto — o elemento
 * do detalhe é recriado a cada abertura, então o observador é refeito; o ouvinte de `pointerdown`
 * fica no documento e só se instala uma vez. A leitura vem DEPOIS do toque: nenhum `evaluate` fica
 * pendente durante a entrada.
 */
async function prepararCronometroDoToque(page: Page): Promise<void> {
  await page.evaluate(() => {
    const janela = window as unknown as {
      __medidaDoToque?: MedidaDoToque;
      __medidaOuvePointerdown?: boolean;
    };
    janela.__medidaDoToque = { tocou: false, inicio: 0, fim: 0 };
    if (!janela.__medidaOuvePointerdown) {
      janela.__medidaOuvePointerdown = true;
      document.addEventListener(
        "pointerdown",
        (e: PointerEvent) => {
          const m = (window as unknown as { __medidaDoToque?: MedidaDoToque }).__medidaDoToque;
          if (!m || e.pointerType !== "touch" || m.tocou) return;
          m.tocou = true;
          m.inicio = performance.now();
        },
        { capture: true },
      );
    }
    const medida = janela.__medidaDoToque;
    const alvo = document.querySelector('[data-slot="detalhe-do-no"]');
    const olhar = new MutationObserver(() => {
      medida.fim = (alvo?.textContent ?? "").trim() !== "" ? performance.now() : 0;
    });
    if (alvo) olhar.observe(alvo, { childList: true, subtree: true, characterData: true });
  });
}

/** O estado do cronômetro na página e o que há no ponto tocado, para diagnosticar um engolido. */
function estadoDoCronometro(
  page: Page,
  x: number,
  y: number,
): Promise<{
  tocou: boolean;
  tocouAgora: boolean;
  selecaoApareceu: boolean;
  scrollY: number;
  elementoNoPonto: string | null;
  dentroDoQuadro: boolean;
}> {
  return page.evaluate(
    ([x, y]: [number, number]) => {
      const medida = (window as unknown as { __medidaDoToque?: MedidaDoToque }).__medidaDoToque ?? {
        tocou: false,
        inicio: 0,
        fim: 0,
      };
      const elemento = document.elementFromPoint(x, y);
      return {
        tocou: medida.tocou,
        tocouAgora: medida.inicio > 0,
        selecaoApareceu: medida.fim > 0,
        scrollY: Math.round(window.scrollY),
        elementoNoPonto: elemento ? elemento.tagName : null,
        dentroDoQuadro: elemento?.closest('[role="img"]') !== null,
      };
    },
    [x, y] as [number, number],
  );
}

/** O renderizador WebGL de verdade (WEBGL_debug_renderer_info): diz se o desenho rodou por software. */
function lerRenderizador(page: Page): Promise<{
  temWebgl: boolean;
  fornecedor: string;
  renderizador: string;
  pareceSoftware: boolean;
}> {
  return page.evaluate(() => {
    const c = document.createElement("canvas");
    const gl = c.getContext("webgl2") ?? c.getContext("webgl");
    if (!gl) return { temWebgl: false, fornecedor: "", renderizador: "", pareceSoftware: false };
    const depurar = gl.getExtension("WEBGL_debug_renderer_info");
    const fornecedor = String(gl.getParameter(depurar ? depurar.UNMASKED_VENDOR_WEBGL : gl.VENDOR));
    const renderizador = String(
      gl.getParameter(depurar ? depurar.UNMASKED_RENDERER_WEBGL : gl.RENDERER),
    );
    return {
      temWebgl: true,
      fornecedor,
      renderizador,
      pareceSoftware: /swiftshader|software/i.test(`${fornecedor} ${renderizador}`),
    };
  });
}

/**
 * O centro e o topo do anel externo do desenho nas coordenadas da janela (o mesmo cálculo do
 * `desenho.spec.ts`: o Sigma põe o raio normalizado 1 em (menor lado do canvas − 60) / 2 px).
 */
async function topoDoAnelExterno(page: Page): Promise<{
  x: number;
  y: number;
  caixa: { x: number; y: number; width: number; height: number };
}> {
  await quadro(page).evaluate((el) => el.scrollIntoView({ block: "center" }));
  const caixa = await quadro(page).boundingBox();
  if (!caixa) throw new Error("o quadro do desenho não tem caixa");
  const raio = (Math.min(caixa.width - 2, caixa.height - 2) - 60) / 2;
  return { x: caixa.x + caixa.width / 2, y: caixa.y + caixa.height / 2 - raio, caixa };
}

/** Fecha o desenho sem contar nada: a visão volta à lista e o quadro sai da árvore. */
async function fecharODesenho(page: Page): Promise<void> {
  await botaoLista(page).click();
  await expect(page.locator('[data-slot="visao-desenho"]')).toHaveCount(0);
}

/** O que uma taxa de CPU mediu: os valores brutos, os descartes e os resumos. */
type TaxaMedida = {
  taxaDeCpu: number;
  abrirMs: number[];
  tocarMs: number[];
  descartadosAbertura: number;
  descartesToque: Array<{
    tocou: boolean;
    tocouAgora: boolean;
    selecaoApareceu: boolean;
    scrollY: number;
    elementoNoPonto: string | null;
    dentroDoQuadro: boolean;
  }>;
  abrir: ReturnType<typeof resumir> | null;
  tocar: ReturnType<typeof resumir> | null;
};

test.describe("mapa medir desenho", () => {
  test.use({ isMobile: true, hasTouch: true, viewport: { width: 360, height: 800 } });

  test("abrir o desenho e tocar num nó, com CPU emulada de 1×, 4× e 6×", {
    tag: "@medicao-tempo",
  }, async ({ page }) => {
    test.skip(!process.env.JNF_MEDIR_DESENHO, "medição do SP-3d: só com JNF_MEDIR_DESENHO=1");
    test.setTimeout(900_000);

    const resultado = {
      plano: "03-45",
      sp: "SP-3d",
      data: new Date().toISOString(),
      referencia: {
        abrirMs: 3000,
        tocarMs: 300,
        estatistica: "mediana",
        taxaDeCpu: 6,
      },
      contexto: {
        navegador: "chromium sem cabeça",
        larguraPx: 360,
        alturaPx: 800,
        toque: true,
        repeticoes: REPETICOES,
        passagem: PASSAGEM_COM_45,
        observacao:
          "a primeira abertura de cada série paga o import() do pedaço do Sigma; as outras nove usam o módulo já avaliado. Cada toque medido é o primeiro toque num desenho recém-aberto (o emulador engole toques que vêm depois de outra interação no canvas); o cronômetro do toque mora na página (pointerdown de toque até o DetalheDoNo mudar), lido depois do toque. Toque engolido é descartado com o motivo (descartesToque), nunca medido como zero",
      },
      renderizador: null as Awaited<ReturnType<typeof lerRenderizador>> | null,
      uptimeAntes: uptime(),
      uptimeDepois: "",
      taxas: [] as TaxaMedida[],
    };
    // Grava o começo antes de medir: se algo falhar, o que já correu fica registrado.
    gravar(resultado);

    await entrar(page, "mapa-medir-desenho");
    const cdp = await page.context().newCDPSession(page);

    for (const taxaDeCpu of TAXAS) {
      await cdp.send("Emulation.setCPUThrottlingRate", { rate: taxaDeCpu });
      await page.goto(`/passagem/${PASSAGEM_COM_45}`);
      // A navegação troca o documento: a taxa é reafirmada depois dela.
      await cdp.send("Emulation.setCPUThrottlingRate", { rate: taxaDeCpu });
      await esperarHidratado(botaoDesenho(page));
      resultado.renderizador ??= await lerRenderizador(page);

      const taxa: TaxaMedida = {
        taxaDeCpu,
        abrirMs: [],
        tocarMs: [],
        descartadosAbertura: 0,
        descartesToque: [],
        abrir: null,
        tocar: null,
      };
      resultado.taxas.push(taxa);
      gravar(resultado);

      // (a) Abrir o desenho: clique em "Ver desenho" até o canvas e o primeiro quadro.
      while (taxa.abrirMs.length < REPETICOES) {
        const medido = cronometrarAbertura(page);
        await botaoDesenho(page).tap();
        const valor = await medido;
        if (valor === null) {
          taxa.descartadosAbertura += 1;
          if (taxa.descartadosAbertura > MAXIMO_DESCARTES) {
            throw new Error(
              `${taxa.descartadosAbertura} aberturas sem canvas na taxa ${taxaDeCpu}×`,
            );
          }
          // O clique pode ter chegado tarde e aberto mesmo assim: volta à lista antes de tentar.
          if ((await page.locator('[data-slot="visao-desenho"]').count()) > 0) {
            await fecharODesenho(page);
          }
          continue;
        }
        taxa.abrirMs.push(valor);
        gravar(resultado);
        // Fecha sem contar, para a próxima abertura começar da lista (como o Estudante encontra).
        await fecharODesenho(page);
      }
      taxa.abrir = resumir(taxa.abrirMs);
      gravar(resultado);

      // Aquecimento fora da conta: um ciclo inteiro (abrir, tocar, conferir, fechar).
      await botaoDesenho(page).click();
      await esperarODesenho(page);
      const topoQuente = await topoDoAnelExterno(page);
      await expect(async () => {
        await page.touchscreen.tap(topoQuente.x, topoQuente.y);
        await expect(detalhe(page)).not.toBeEmpty({ timeout: 1000 });
      }).toPass({ timeout: 15_000 });
      await fecharODesenho(page);

      // (b) Tocar num nó: do toque até o DetalheDoNo mudar (a seleção aparecer). Cada toque é o
      // primeiro de um desenho recém-aberto e assentado: abre sem contar, toca, lê, fecha.
      while (taxa.tocarMs.length < REPETICOES) {
        await botaoDesenho(page).click();
        await esperarODesenho(page);
        // Assentar o primeiro quadro sob a CPU emulada antes de tocar (fora da conta).
        await page.waitForTimeout(1000);
        const topo = await topoDoAnelExterno(page);
        await prepararCronometroDoToque(page);
        await page.waitForTimeout(400);
        // O toque sai com NADA pendente; a leitura vem depois dele.
        await page.touchscreen.tap(topo.x, topo.y);
        let valor: number | null = null;
        try {
          valor = await page
            .waitForFunction(
              () => {
                const medida = (window as unknown as { __medidaDoToque: MedidaDoToque })
                  .__medidaDoToque;
                return medida.tocou && medida.fim > 0 ? medida.fim - medida.inicio : null;
              },
              null,
              { timeout: 15_000 },
            )
            .then((alca) => alca.jsonValue() as Promise<number>);
        } catch {
          // Toque engolido: o motivo fica no JSON, e a repetição é descartada, nunca zerada.
          taxa.descartesToque.push(await estadoDoCronometro(page, topo.x, topo.y));
          gravar(resultado);
        }
        if (valor !== null) {
          taxa.tocarMs.push(valor);
          gravar(resultado);
        } else if (taxa.descartesToque.length > MAXIMO_DESCARTES) {
          const ultimo = taxa.descartesToque[taxa.descartesToque.length - 1];
          throw new Error(
            `${taxa.descartesToque.length} toques sem seleção na taxa ${taxaDeCpu}×; último diagnóstico: ${JSON.stringify(ultimo)}`,
          );
        }
        await fecharODesenho(page);
      }
      taxa.tocar = resumir(taxa.tocarMs);
      gravar(resultado);
    }

    resultado.uptimeDepois = uptime();
    gravar(resultado);
  });
});
