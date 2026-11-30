import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, test } from "@playwright/test";
import { paraEndereco } from "../../../src/modules/mapa/endereco-da-passagem";
import { BUSCA, FILA, RESULTADO } from "../../../src/modules/mapa/textos";
import {
  assentar,
  botaoDesenho,
  botaoLista,
  entrar,
  esperarODesenho,
  NO_COM_45,
  PASSAGEM_COM_9,
  PASSAGEM_COM_45,
} from "../../support/desenho-e2e";
import { semearLigacaoDaFila } from "../../support/fila-semente-e2e";
import { esperarHidratado } from "../../support/hidratacao";
import { entrarComoAdmin } from "../../support/login-admin-e2e";
import { CENARIOS, ELEMENTOS } from "../../support/mapa-semente";
import {
  exigirSemReflow,
  injetarLarguraDe400,
  LARGURA_DO_REFLOW,
  medirReflow,
  PASSO_DO_REFLOW,
} from "../../support/varredura-de-reflow";

// Varredura de reflow do passo 5 do texto em 320 px, de TODA tela da fase (plano 03-52; W-01 a W-03 e A-01 de
// `.planning/phases/03-mapa/visual/03-52-criterios.md`; UI-SPEC §10 "Escala de texto no passo 5, 320 px"). A lição do 02-28: a largura
// estourou num chip da fila na primeira rodada, porque a varredura só rodava na suíte inteira. Aqui ela é um spec próprio, que roda sempre.
// Em cada tela: sem rolagem horizontal, nenhum elemento além da borda ou cortado (a falha lista quais) e axe sem violações; as telas com
// desenho são medidas com o desenho fechado e aberto. Um controle positivo (largura de 400 px injetada) prova que a varredura enxerga.
// Um arquivo por vez: `pnpm test:e2e tests/e2e/mapa/varredura-de-reflow.spec.ts --workers=1 --project=computador`.

test.describe.configure({ mode: "default", timeout: 420_000 });

type Tema = "claro" | "escuro";
const TEMAS: readonly Tema[] = ["claro", "escuro"];
const PASTA = process.env.VISUAL_DIR;

const endereco = (inicio: number, fim: number): string => {
  const e = paraEndereco(inicio, fim);
  if (!e) throw new Error("sem endereço");
  return e;
};
const PASSAGEM_SO_INFERIDAS = endereco(
  CENARIOS.passagemSoComInferidas.inicio,
  CENARIOS.passagemSoComInferidas.fim,
);
const PASSAGEM_VAZIA = endereco(
  CENARIOS.passagemSemLigacao.inicio,
  CENARIOS.passagemSemLigacao.fim,
);

const campo = (page: Page) => page.getByRole("searchbox", { name: BUSCA.campo });
const botaoBuscar = (page: Page) =>
  page.getByRole("button", { name: BUSCA.botaoBuscar, exact: true });

async function abrirBusca(page: Page): Promise<void> {
  await page.goto("/mapa");
  await expect(page.getByRole("heading", { level: 1, name: BUSCA.titulo })).toBeVisible();
  await esperarHidratado(botaoBuscar(page));
}
async function buscarPor(page: Page, termo: string): Promise<void> {
  await campo(page).fill(termo);
  await botaoBuscar(page).click();
  await expect(page.locator('[data-slot="versiculo-achado"]').first()).toBeVisible();
}

async function pedirOPasso(page: Page, tema: Tema, baseURL: string): Promise<void> {
  await page.context().addCookies([
    { name: "tema", value: tema, url: baseURL },
    { name: "escala-texto", value: String(PASSO_DO_REFLOW), url: baseURL },
  ]);
  await page.emulateMedia({ colorScheme: tema === "escuro" ? "dark" : "light" });
  await page.setViewportSize({ width: LARGURA_DO_REFLOW, height: 800 });
}

type Tela = { id: string; preparar: (page: Page) => Promise<void> };

async function abrirODesenho(page: Page): Promise<void> {
  await botaoDesenho(page).click();
  await esperarODesenho(page);
}

const TELAS_DO_ESTUDANTE: Tela[] = [
  { id: "busca-ocioso", preparar: abrirBusca },
  {
    id: "busca-explorar-aberto",
    preparar: async (page) => {
      await abrirBusca(page);
      for (const gatilho of await page.locator('[data-slot="explorar-grupo"] button').all()) {
        await gatilho.click();
      }
      await expect(page.locator('[data-slot="explorar-no"]').first()).toBeVisible();
    },
  },
  {
    id: "busca-resultado-pelo-grego",
    preparar: async (page) => {
      await abrirBusca(page);
      await buscarPor(page, "amor");
      await expect(
        page.getByRole("button", { name: RESULTADO.alternarPeloGrego, exact: true }),
      ).toBeVisible();
    },
  },
  {
    id: "busca-resultado-por-passagem",
    preparar: async (page) => {
      await abrirBusca(page);
      await buscarPor(page, "amor");
      await page.getByRole("button", { name: RESULTADO.alternarPorPassagem, exact: true }).click();
      await expect(page.locator('[data-slot="resultado-passagem"]').first()).toBeVisible();
    },
  },
  {
    id: "busca-resultado-so-falas",
    preparar: async (page) => {
      await abrirBusca(page);
      await page.getByRole("checkbox", { name: BUSCA.caixa }).check();
      await buscarPor(page, "amor");
    },
  },
  {
    id: "passagem-lista",
    preparar: async (page) => {
      await page.goto(`/passagem/${PASSAGEM_COM_9}`);
      await expect(page.locator('[data-slot="painel-de-ligacoes"]')).toBeVisible();
    },
  },
  {
    id: "passagem-so-inferidas",
    preparar: async (page) => {
      await page.goto(`/passagem/${PASSAGEM_SO_INFERIDAS}`);
      await expect(page.locator('[data-slot="painel-de-ligacoes"]')).toBeVisible();
    },
  },
  {
    id: "passagem-vazia",
    preparar: async (page) => {
      await page.goto(`/passagem/${PASSAGEM_VAZIA}`);
      await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    },
  },
  {
    id: "passagem-45-lista",
    preparar: async (page) => {
      await page.goto(`/passagem/${PASSAGEM_COM_45}`);
      await expect(botaoLista(page)).toBeVisible();
    },
  },
  {
    id: "passagem-45-desenho-aberto",
    preparar: async (page) => {
      await page.goto(`/passagem/${PASSAGEM_COM_45}`);
      await abrirODesenho(page);
    },
  },
  {
    id: "passagem-9-desenho-aberto",
    preparar: async (page) => {
      await page.goto(`/passagem/${PASSAGEM_COM_9}`);
      await abrirODesenho(page);
      await expect(page.locator('[data-slot="lista-dos-nos"]')).toBeVisible();
    },
  },
  {
    id: "no-pessoa-45-lista",
    preparar: async (page) => {
      await page.goto(NO_COM_45);
      await expect(botaoLista(page)).toBeVisible();
    },
  },
  {
    id: "no-pessoa-45-desenho-aberto",
    preparar: async (page) => {
      await page.goto(NO_COM_45);
      await abrirODesenho(page);
    },
  },
  {
    id: "no-tema",
    preparar: async (page) => {
      await page.goto(`/mapa/no/tema/${ELEMENTOS.temas.providencia.id}`);
      await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    },
  },
  {
    id: "no-lugar",
    preparar: async (page) => {
      await page.goto(`/mapa/no/lugar/${ELEMENTOS.lugares.betsaida.id}`);
      await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    },
  },
  {
    id: "creditos",
    preparar: async (page) => {
      await page.goto("/creditos");
      await expect(page.locator('[data-slot="creditos-do-mapa"]')).toBeVisible();
    },
  },
];

type Falha = { tela: string; tema: Tema; problema: string };

/** Mede reflow e axe da tela já preparada; devolve o que falhou (não interrompe a varredura). */
async function medirATela(page: Page, tela: string, tema: Tema, falhas: Falha[]): Promise<void> {
  await assentar(page);
  if (PASTA && page.viewportSize()?.width === LARGURA_DO_REFLOW) {
    mkdirSync(PASTA, { recursive: true });
    await page.screenshot({
      path: path.join(PASTA, `03-52-reflow-${tela}-320-p5-${tema}.png`),
      fullPage: true,
    });
  }
  const r = await medirReflow(page);
  if (r.sobraDaPagina > 0 || r.estouros.length > 0) {
    falhas.push({
      tela,
      tema,
      problema: `reflow: sobra ${r.sobraDaPagina}px; ${JSON.stringify(r.estouros)}`,
    });
  }
  const axe = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
    .analyze();
  if (axe.violations.length > 0) {
    falhas.push({
      tela,
      tema,
      problema: `axe: ${axe.violations.map((v) => `${v.id} (${v.nodes.length}) ${v.nodes[0]?.target.join(" ")}`).join("; ")}`,
    });
  }
}

test.describe("mapa varredura de reflow", () => {
  test("mapa varredura de reflow: telas do Estudante no passo 5 em 320 px, sem rolagem horizontal e com axe zerado", async ({
    page,
    baseURL,
  }, info) => {
    await entrar(page, `mapa-reflow-${info.project.name}`);
    const falhas: Falha[] = [];
    let medidas = 0;
    for (const tema of TEMAS) {
      for (const tela of TELAS_DO_ESTUDANTE) {
        await pedirOPasso(page, tema, baseURL ?? "http://localhost");
        await tela.preparar(page);
        await medirATela(page, tela.id, tema, falhas);
        medidas += 1;
      }
    }
    info.annotations.push({
      type: "medidas",
      description: `${medidas} telas, ${falhas.length} falhas`,
    });
    if (PASTA) {
      mkdirSync(PASTA, { recursive: true });
      writeFileSync(
        path.join(PASTA, `03-52-reflow-${info.project.name}-estudante.json`),
        `${JSON.stringify({ medidas, falhas }, null, 2)}\n`,
      );
    }
    expect(falhas, JSON.stringify(falhas, null, 1)).toEqual([]);
  });

  test("mapa varredura de reflow: fila do Admin com item aberto, formulário de correção e diálogo de remoção, no passo 5 em 320 px", async ({
    page,
    baseURL,
  }, info) => {
    const id = await semearLigacaoDaFila(info.project.name, "reflow");
    await entrarComoAdmin(page, `mapa-reflow-admin-${info.project.name}`);
    const falhas: Falha[] = [];
    const item = page.locator(`[data-ligacao="${id}"]`);
    for (const tema of TEMAS) {
      await pedirOPasso(page, tema, baseURL ?? "http://localhost");
      await page.goto("/admin/mapa/revisao?estado=todas&ate=200");
      await expect(page.getByRole("heading", { level: 1, name: FILA.titulo })).toBeVisible();
      await expect(item).toHaveCount(1);
      await medirATela(page, "fila-fechada", tema, falhas);

      await item.locator('[data-slot="fila-gatilho"]').click();
      await expect(item.locator('[data-slot="fila-conteudo"]')).toBeVisible();
      await page.waitForTimeout(500);
      await medirATela(page, "fila-item-aberto", tema, falhas);

      await item.getByRole("button", { name: FILA.acoes.corrigir, exact: true }).click();
      await expect(page.getByRole("button", { name: FILA.acoes.salvarCorrecao })).toBeVisible();
      await page.waitForTimeout(400);
      await medirATela(page, "fila-formulario-de-correcao-aberto", tema, falhas);
      await page.getByRole("button", { name: FILA.acoes.cancelarCorrecao }).click();

      await item.getByRole("button", { name: FILA.acoes.remover, exact: true }).click();
      await expect(page.getByRole("alertdialog")).toBeVisible();
      await page.waitForTimeout(400);
      await medirATela(page, "fila-dialogo-de-remocao", tema, falhas);
      await page.keyboard.press("Escape");
      await expect(page.getByRole("alertdialog")).toHaveCount(0);
    }
    if (PASTA) {
      mkdirSync(PASTA, { recursive: true });
      writeFileSync(
        path.join(PASTA, `03-52-reflow-${info.project.name}-admin.json`),
        `${JSON.stringify({ falhas }, null, 2)}\n`,
      );
    }
    expect(falhas, JSON.stringify(falhas, null, 1)).toEqual([]);
  });

  // Controle positivo (W-03): com uma largura de 400 px injetada a MESMA conferência tem de reprovar. `test.fail()` inverte o
  // resultado: o teste só passa se a asserção abaixo reprovar, isto é, se a varredura enxerga o estouro.
  test("mapa varredura de reflow: controle positivo, uma largura de 400 px injetada tem de ser reprovada", async ({
    page,
    baseURL,
  }, info) => {
    test.fail();
    await entrar(page, `mapa-reflow-controle-${info.project.name}`);
    await pedirOPasso(page, "claro", baseURL ?? "http://localhost");
    await page.goto("/mapa");
    await expect(page.getByRole("heading", { level: 1, name: BUSCA.titulo })).toBeVisible();
    await injetarLarguraDe400(page);
    await exigirSemReflow(page, "controle de 400 px");
  });

  test("mapa varredura de reflow: o controle positivo reprova pelo motivo certo (lista o elemento de 400 px)", async ({
    page,
    baseURL,
  }, info) => {
    await entrar(page, `mapa-reflow-controle2-${info.project.name}`);
    await pedirOPasso(page, "claro", baseURL ?? "http://localhost");
    await page.goto("/mapa");
    await expect(page.getByRole("heading", { level: 1, name: BUSCA.titulo })).toBeVisible();
    const limpa = await medirReflow(page);
    expect(limpa.estouros).toEqual([]);
    await injetarLarguraDe400(page);
    const r = await medirReflow(page);
    expect(r.sobraDaPagina).toBeGreaterThan(0);
    expect(r.estouros.some((e) => e.caminho.includes("controle-de-400"))).toBe(true);
  });
});
