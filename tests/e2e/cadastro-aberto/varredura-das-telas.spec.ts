import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import AxeBuilder from "@axe-core/playwright";
import { expect, type Page } from "@playwright/test";
import {
  andarAte,
  exigirFocoVisivel,
  exigirOrdemVisual,
  type Foco,
  foco,
} from "../../support/teclado-e2e";
import {
  exigirSemReflow,
  injetarLarguraDe400,
  medirReflow,
} from "../../support/varredura-de-reflow";
import {
  limparCadastroAbertoDaVarredura,
  limparRetornosDaVarredura,
  prepararTela,
  TELAS,
  test,
} from "../fase/telas";

// Varredura das telas de retorno e cadastro aberto no projeto `computador` (plano 06-42): axe WCAG
// 2.1 AA, sem rolagem horizontal, reflow em 320 px no passo 5 e teclado. Reusa `TELAS` e as funções
// de medição do repositório. Sem a marca `@varredura` — senão o `computador` ignora este spec.
// WebKit e aparelho real ficam NÃO EXERCIDOS. A chave do cadastro aberto só liga dentro de
// `comCadastroAberto` (regra 17), no `abrir` de `cadastro-publico`.

test.describe.configure({ mode: "serial", timeout: 600_000 });

const IDS_DA_FASE = [
  "retornos-formulario",
  "retornos-formulario-com-erros",
  "retornos-meus-vazio",
  "retornos-meus-cheio",
  "retornos-admin-pendentes",
  "retornos-admin-acatados",
  "retornos-admin-recusados",
  "retornos-admin-dialogo",
  "cadastro-publico",
  "cadastro-em-analise",
  "cadastro-admin-chave",
  "cadastro-admin-fila",
  "cadastro-admin-dialogo",
] as const;

const COM_DIALOGO = new Set<string>(["retornos-admin-dialogo", "cadastro-admin-dialogo"]);
const LARGURAS = [360, 390, 768, 1280] as const;
const MINIMO_DE_TELAS = IDS_DA_FASE.length;
const medidas = new Set<string>();

function telasDaFase() {
  return TELAS.filter((t) => t.id.startsWith("retornos-") || t.id.startsWith("cadastro-"));
}

async function medirRolagem(page: Page): Promise<{ scrollWidth: number; clientWidth: number }> {
  return page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    clientWidth: document.documentElement.clientWidth,
  }));
}

/** Espera as animações finitas (lição do 05-33b): lido no meio delas, o contraste é medido falso. */
async function esperarAnimacoesFinitas(page: Page): Promise<void> {
  await page.evaluate(() =>
    Promise.all(
      document
        .getAnimations()
        .filter((a) => a.effect?.getComputedTiming().iterations !== Number.POSITIVE_INFINITY)
        .map((a) => a.finished.catch(() => undefined)),
    ),
  );
}

// Cada `abrir` já espera o texto do estado e reprova se não chegou; aqui só se confere o que a tela mostra de comum.
async function conferirTelaCarregou(page: Page, id: string): Promise<void> {
  if (COM_DIALOGO.has(id)) {
    await expect(page.getByRole("alertdialog")).toBeVisible();
    return;
  }
  await expect(page.getByRole("heading", { level: 1 }).first()).toBeVisible();
}

async function percorrerTeclado(page: Page, dialogo: boolean): Promise<Foco[]> {
  if (!dialogo) {
    await page.evaluate(() => {
      window.scrollTo(0, 0);
      const marca = document.createElement("span");
      marca.tabIndex = -1;
      document.body.prepend(marca);
      marca.focus();
      marca.remove();
    });
  }
  const passos: Foco[] = [];
  // Sem engolir o erro de esgotamento: se o Tab não fecha o ciclo em 100 passos, a varredura reprova.
  await andarAte(
    page,
    (atual) => {
      if (atual.tag === "body") return true;
      if (atual.tag === "nextjs-portal") return false;
      const anterior = passos.at(-1);
      // Sem armadilha: cada Tab leva a OUTRO elemento.
      expect(
        `${atual.tag}:${atual.nome}:${atual.x}:${atual.y}`,
        `Tab ${passos.length + 1} ficou no mesmo elemento (${atual.nome})`,
      ).not.toBe(anterior && `${anterior.tag}:${anterior.nome}:${anterior.x}:${anterior.y}`);
      if (passos.length > 2 && atual.tag === passos[0]?.tag && atual.nome === passos[0]?.nome) {
        return true;
      }
      passos.push(atual);
      exigirFocoVisivel(atual);
      return false;
    },
    { max: 100 },
  );
  expect(passos.length, "o Tab percorreu algum elemento").toBeGreaterThan(0);
  const agora = await foco(page);
  if (agora.tag !== "nextjs-portal" && agora.tag !== "body") exigirFocoVisivel(agora);
  if (dialogo) {
    for (const p of passos) {
      expect(p.noDialogo, `foco fora do diálogo em ${p.nome}`).toBe(true);
    }
  } else {
    expect(passos[0]?.nome).toContain("Pular para o conteúdo");
  }
  // Diálogo: o foco cicla de propósito (começa em Cancelar e volta ao primeiro campo); ordem visual vale só para a página.
  if (!dialogo) exigirOrdemVisual(passos);
  return passos;
}

// biome-ignore lint/correctness/noEmptyPattern: o Playwright exige o padrão de desestruturação no primeiro argumento
test.beforeEach(({}, info) => {
  test.skip(
    info.project.name !== "computador",
    "NÃO EXERCIDO: a varredura da Fase 6 roda só no projeto computador",
  );
});

test("as treze telas retornos- e cadastro- estao na lista unica", () => {
  const ids = telasDaFase().map((t) => t.id);
  expect(ids.length, `ids na lista: ${ids.join(",") || "(nenhuma)"}`).toBeGreaterThanOrEqual(
    MINIMO_DE_TELAS,
  );
  for (const id of IDS_DA_FASE) {
    expect(ids, `tela ${id} ausente de TELAS`).toContain(id);
  }
  expect(new Set(ids).size, "ids repetidos").toBe(ids.length);
});

for (const id of IDS_DA_FASE) {
  test(`axe, rolagem, reflow e teclado: ${id}`, async ({ page, context, baseURL }) => {
    const tela = telasDaFase().find((t) => t.id === id);
    expect(tela, `tela ${id} ausente de TELAS`).toBeDefined();
    if (!tela) return;
    const url = baseURL ?? "http://localhost";
    for (const largura of LARGURAS) {
      await page.setViewportSize({ width: largura, height: 800 });
      await prepararTela(page, tela);
      await conferirTelaCarregou(page, tela.id);
      await esperarAnimacoesFinitas(page);
      const resultado = await new AxeBuilder({ page }).analyze();
      expect(
        resultado.passes.length,
        `${tela.id} @${largura}: axe nao rodou regras de verdade`,
      ).toBeGreaterThan(10);
      expect(
        resultado.violations.map(
          (v) =>
            `${v.id}: ${v.nodes.length} (${v.nodes
              .slice(0, 3)
              .map((n) => n.target.join(" "))
              .join(" | ")})`,
        ),
        `${tela.id} @${largura}: violacoes axe`,
      ).toEqual([]);
      const rolagem = await medirRolagem(page);
      expect(
        rolagem.scrollWidth,
        `${tela.id} @${largura}: rolagem horizontal ${rolagem.scrollWidth}>${rolagem.clientWidth}`,
      ).toBeLessThanOrEqual(rolagem.clientWidth);
    }
    await context.addCookies([{ name: "escala-texto", value: "5", url }]);
    await page.setViewportSize({ width: 320, height: 800 });
    await prepararTela(page, tela);
    await conferirTelaCarregou(page, tela.id);
    await exigirSemReflow(page, tela.id);
    await page.setViewportSize({ width: 1280, height: 800 });
    await prepararTela(page, tela);
    await conferirTelaCarregou(page, tela.id);
    const dialogo = COM_DIALOGO.has(tela.id);
    await percorrerTeclado(page, dialogo);
    if (dialogo) {
      await page.keyboard.press("Escape");
      await expect(page.getByRole("alertdialog")).toHaveCount(0);
      const slot = tela.id === "cadastro-admin-dialogo" ? "cadastro-da-fila" : "retorno-da-fila";
      const devolveu = await page.evaluate((s) => {
        const a = document.activeElement;
        return {
          botao: a?.tagName === "BUTTON" && (a.textContent ?? "").trim() === "Recusar",
          naFila: !!a?.closest(`[data-slot="${s}"]`),
        };
      }, slot);
      expect(devolveu, "Esc devolve o foco ao botao Recusar da fila").toEqual({
        botao: true,
        naFila: true,
      });
    }
    medidas.add(tela.id);
  });
}

test("controle positivo: largura de 400 px numa tela real e acusada pela rolagem e pelo reflow", async ({
  page,
}) => {
  const tela = telasDaFase().find((t) => t.id === "retornos-formulario");
  expect(tela, "retornos-formulario na lista").toBeDefined();
  if (!tela) return;
  await page.setViewportSize({ width: 360, height: 800 });
  await prepararTela(page, tela);
  await conferirTelaCarregou(page, tela.id);
  const limpa = await medirRolagem(page);
  expect(limpa.scrollWidth, "antes do defeito: sem rolagem").toBeLessThanOrEqual(limpa.clientWidth);
  await injetarLarguraDe400(page);
  const suja = await medirRolagem(page);
  expect(suja.scrollWidth, "o defeito sintetico gera rolagem horizontal").toBeGreaterThan(
    suja.clientWidth,
  );
  expect((await medirReflow(page)).sobraDaPagina, "o reflow mede a sobra").toBeGreaterThan(0);
  await expect(exigirSemReflow(page, "defeito-sintetico")).rejects.toThrow();
});

test("controle negativo: page.setContent com overflow e acusado pela rolagem", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 800 });
  await page.setContent(
    '<!doctype html><html lang="pt-BR"><head><title>x</title></head><body><div style="width:900px;height:8px;background:#c00">largo</div></body></html>',
  );
  const suja = await medirRolagem(page);
  expect(suja.scrollWidth, "o defeito sintetico gera rolagem horizontal").toBeGreaterThan(
    suja.clientWidth,
  );
});

test("controle positivo: o axe acusa uma pagina com defeito sintetico", async ({ page }) => {
  await page.setContent(
    '<!doctype html><html lang="pt-BR"><head><title>x</title></head><body><main><img src="data:image/gif;base64,R0lGODlhAQABAAAAACw="><button></button><p style="color:#ccc;background:#fff">cinza claro</p></main></body></html>',
  );
  const r = await new AxeBuilder({ page }).analyze();
  const ids = r.violations.map((v) => v.id);
  expect(ids, "o axe tem de acusar imagem sem alt, botao sem nome e contraste").toEqual(
    expect.arrayContaining(["image-alt", "button-name", "color-contrast"]),
  );
  expect(r.passes.length, "o axe rodou regras de verdade").toBeGreaterThan(10);
});

test("todo consumidor de TELAS usa o test com teardown das sementes", () => {
  const dir = path.resolve("tests/e2e/fase");
  const consumidores = readdirSync(dir).filter((f) => f.endsWith(".spec.ts"));
  const deTelas = consumidores.filter((f) =>
    /\bTELAS\b/.test(readFileSync(path.join(dir, f), "utf8")),
  );
  expect(deTelas.length, "consumidores de TELAS encontrados").toBeGreaterThanOrEqual(5);
  for (const f of deTelas) {
    const fonte = readFileSync(path.join(dir, f), "utf8");
    expect(fonte, `${f} importa test de @playwright/test (sem teardown)`).not.toMatch(
      /import\s*\{[^}]*\btest\b[^}]*\}\s*from\s*"@playwright\/test"/,
    );
    expect(fonte, `${f} nao importa test de ./telas`).toMatch(
      /import\s*\{[^}]*\btest\b[^}]*\}\s*from\s*"\.\/telas"/,
    );
  }
});

test("a varredura mediu cada tela e a limpeza apagou so o registrado", async () => {
  expect([...medidas].sort(), "telas medidas ate aqui").toEqual([...IDS_DA_FASE].sort());
  const limpas = await limparRetornosDaVarredura();
  expect(limpas, "semeaduras de retornos registradas e apagadas por ID").toBeGreaterThanOrEqual(1);
  const cadastros = await limparCadastroAbertoDaVarredura();
  expect(
    cadastros.convites + cadastros.usuarios,
    "cadastros da varredura apagados",
  ).toBeGreaterThanOrEqual(1);
});

test.afterAll(async () => {
  await limparRetornosDaVarredura();
  await limparCadastroAbertoDaVarredura();
});
