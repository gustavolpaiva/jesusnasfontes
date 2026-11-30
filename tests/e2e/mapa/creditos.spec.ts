import { mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import AxeBuilder from "@axe-core/playwright";
import { expect, type Locator, type Page, test } from "@playwright/test";
import { parse } from "yaml";

// Créditos do Mapa (ACER-12, D-07, plano 03-49, UI-SPEC tela 8): a seção "Dados do Mapa" é gerada do registro
// `data/datasets.yaml` (campo `usado_em`), uma entrada por conjunto, mais a entrada dos textos escritos por IA de
// `data/creditos-proprios.yaml`. Nada é fixo aqui: nomes, licenças, endereços e atribuições literais são lidos dos
// registros. As entradas das Fases 1 e 2 seguem provadas em `tests/e2e/creditos/creditos.spec.ts`.

type Dataset = {
  nome: string;
  licenca: string;
  url_licenca: string;
  fonte: string;
  commit: string;
  data_versao: string;
  credito_literal?: string;
  alteracoes: string;
  usado_em?: string[];
};
type Proprios = {
  licencas: Record<string, string>;
  entradas: { nome: string; licenca: string; alteracoes: string; usado_em?: string[] }[];
};

const datasets = parse(readFileSync("data/datasets.yaml", "utf8")) as Record<string, Dataset>;
const proprios = parse(readFileSync("data/creditos-proprios.yaml", "utf8")) as Proprios;

const conjuntos = Object.entries(datasets).filter(([, d]) => d.usado_em?.includes("mapa"));
const deIa = proprios.entradas.filter((e) => e.usado_em?.includes("mapa"));
const NOMES = [...conjuntos.map(([, d]) => d.nome), ...deIa.map((e) => e.nome)];
const SEM_COMMIT = ["openbible-referencias", "web-fala-de-jesus", "harmonia-robertson"];
const ROTULOS = [
  "Autores",
  "Licença",
  "Versão ou data",
  "Alterações feitas por nós",
  "Usado em · Mapa",
];
const FRASE_DO_MACULA =
  "MACULA Greek Linguistic Datasets, available at https://github.com/Clear-Bible/macula-greek/";

const secao = (page: Page) => page.locator('[data-slot="creditos-do-mapa"]');
async function abrir(page: Page) {
  const resposta = await page.goto("/creditos");
  await expect(page.getByRole("heading", { level: 1, name: "Créditos" })).toBeVisible();
  await expect(secao(page)).toBeVisible();
  return resposta;
}
/** A entrada (`li`) da seção do Mapa cujo título de nível 3 é este nome. */
const entrada = (page: Page, nome: string) =>
  secao(page)
    .locator("li")
    .filter({ has: page.getByRole("heading", { level: 3, name: nome, exact: true }) });
/** A linha (`dd`) de um rótulo, dentro de uma entrada. */
const linha = (daEntrada: Locator, rotulo: string) =>
  daEntrada
    .locator("dl > div")
    .filter({ has: daEntrada.page().locator("dt").getByText(rotulo, { exact: true }) })
    .locator("dd");
const junto = (t: string | null) => (t ?? "").replace(/\s+/g, " ").trim();

test.describe.configure({ timeout: 60_000 });

test("o registro tem seis entradas do Mapa: cinco conjuntos mais os textos de IA", () => {
  expect(conjuntos.map(([id]) => id)).toEqual([
    "theographic",
    "openbible-referencias",
    "web-fala-de-jesus",
    "macula-sblgnt",
    "harmonia-robertson",
  ]);
  expect(deIa).toHaveLength(1);
  expect(NOMES).toHaveLength(6);
});

test("a seção 'Dados do Mapa' lista as seis entradas, na ordem do registro, sem acordeão", async ({
  page,
}) => {
  const resposta = await abrir(page);
  expect(resposta?.status()).toBe(200);
  await expect(secao(page).getByRole("heading", { level: 2, name: "Dados do Mapa" })).toBeVisible();
  expect(await secao(page).getByRole("heading", { level: 3 }).allInnerTexts()).toEqual(NOMES);
  await expect(secao(page).locator(":scope > ul > li")).toHaveCount(NOMES.length);

  // Sem tabela, sem botão e sem nada que abra e feche: tudo à vista sem tocar em nada.
  await expect(page.locator("main table")).toHaveCount(0);
  await expect(page.locator("main button")).toHaveCount(0);
  await expect(page.locator("main [data-slot='accordion'], main [aria-expanded]")).toHaveCount(0);
});

test("cada entrada do Mapa traz os cinco rótulos e o 'Usado em · Mapa' leva a /mapa", async ({
  page,
}) => {
  await abrir(page);
  for (const nome of NOMES) {
    const e = entrada(page, nome);
    await expect(e, nome).toHaveCount(1);
    for (const rotulo of ROTULOS)
      await expect(
        e.locator("dt").getByText(rotulo, { exact: true }),
        `${nome}: ${rotulo}`,
      ).toHaveCount(1);
    const link = linha(e, "Usado em · Mapa").locator("a");
    await expect(link, nome).toHaveCount(1);
    await expect(link, nome).toHaveAttribute("href", "/mapa");
    await expect(link, nome).toBeVisible();
  }
  // O rótulo do Acervo ("Usado em") não se mistura com o do Mapa.
  await expect(secao(page).getByText("Usado em", { exact: true })).toHaveCount(0);
});

test("licença, versão e endereço de cada conjunto vêm do registro; sem commit, nada de 'commit' nem de /tree/", async ({
  page,
}) => {
  await abrir(page);
  for (const [id, d] of conjuntos) {
    const e = entrada(page, d.nome);
    await expect(linha(e, "Licença").locator("a"), id).toHaveAttribute("href", d.url_licenca);
    await expect(linha(e, "Licença"), id).toContainText(d.licenca);
    const versao = linha(e, "Versão ou data");
    const link = versao.locator("a");
    const data = d.data_versao.split("-").reverse().join("/");
    await expect(versao, id).toContainText(data);
    if (SEM_COMMIT.includes(id)) {
      await expect(link, id).toHaveAttribute("href", d.fonte);
      expect(await link.getAttribute("href"), id).not.toContain("/tree/");
      expect(junto(await versao.textContent()), id).not.toMatch(/commit/);
    } else {
      await expect(link, id).toHaveAttribute("href", `${d.fonte}/tree/${d.commit}`);
      await expect(versao, id).toContainText(`commit ${d.commit.slice(0, 7)}`);
    }
    await expect(linha(e, "Alterações feitas por nós"), id).toHaveText(junto(d.alteracoes));
  }
  // A versão do World English Bible é o início do sha256 do arquivo, dito assim.
  const web = datasets["web-fala-de-jesus"] as Dataset;
  await expect(linha(entrada(page, web.nome), "Versão ou data")).toContainText(
    `sha256 ${web.commit} do arquivo`,
  );
});

test("a atribuição literal de cada licença entra inteira, e a do MACULA traz a frase que ela exige", async ({
  page,
}) => {
  await abrir(page);
  const corpo = junto((await secao(page).textContent()) ?? "");
  const comLiteral = conjuntos.filter(([, d]) => d.credito_literal);
  // Controle positivo: os quatro conjuntos com licença que pede atribuição trazem o texto; o de Robertson (domínio público) não.
  expect(comLiteral.map(([id]) => id)).toEqual([
    "theographic",
    "openbible-referencias",
    "web-fala-de-jesus",
    "macula-sblgnt",
  ]);
  for (const [id, d] of comLiteral) expect(corpo, id).toContain(junto(d.credito_literal ?? ""));
  expect(corpo).toContain(FRASE_DO_MACULA);
  // "World English Bible" é marca da eBible.org: o crédito literal do registro diz isso.
  expect(corpo).toMatch(/"World English Bible" é marca da eBible\.org/);
});

test("os textos escritos por IA têm entrada própria, sob a licença do conteúdo do projeto", async ({
  page,
}) => {
  await abrir(page);
  const ia = deIa[0];
  const e = entrada(page, ia?.nome ?? "");
  await expect(e).toHaveCount(1);
  await expect(linha(e, "Licença").locator("a")).toHaveAttribute(
    "href",
    proprios.licencas[ia?.licenca ?? ""] ?? "",
  );
  const texto = junto(await linha(e, "Alterações feitas por nós").textContent()).toLowerCase();
  for (const parte of [
    "temas",
    "dicionário de palavras",
    "nomes e títulos em português",
    "seções",
    "glossário",
  ])
    expect(texto, parte).toContain(parte);
  expect(texto).toMatch(/não foram revisados por pessoa/);
});

test("em 320 px, no passo 5 do texto: atribuição sem corte, sem rolagem horizontal e axe zerado", async ({
  page,
  context,
  baseURL,
}) => {
  await context.addCookies([{ name: "escala-texto", value: "5", url: baseURL as string }]);
  await page.setViewportSize({ width: 320, height: 640 });
  await abrir(page);
  expect(
    await page.evaluate(() => document.documentElement.style.getPropertyValue("--escala-texto")),
  ).toBe("1.5");
  // A página inteira não rola de lado.
  const estouro = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(estouro).toBeLessThanOrEqual(0);

  // Nenhum bloco da seção corta texto: o que escreve a atribuição (parágrafo do crédito literal e linhas de `dd`) quebra em
  // qualquer ponto e cabe na coluna (`scrollWidth <= clientWidth`), e nenhum descendente passa da borda da seção.
  const medida = await secao(page).evaluate((raiz) => {
    const caixa = raiz.getBoundingClientRect();
    const blocos = Array.from(raiz.querySelectorAll<HTMLElement>("li p, li dd"));
    return {
      total: blocos.length,
      semQuebra: blocos.filter((b) => getComputedStyle(b).overflowWrap !== "anywhere").length,
      cortados: blocos.filter((b) => b.scrollWidth > b.clientWidth + 1).length,
      alemDaBorda: Array.from(raiz.querySelectorAll<HTMLElement>("*")).filter(
        (e) => e.getBoundingClientRect().right > caixa.right + 1,
      ).length,
    };
  });
  expect(medida.total).toBeGreaterThanOrEqual(NOMES.length * 4);
  expect(medida.semQuebra).toBe(0);
  expect(medida.cortados).toBe(0);
  expect(medida.alemDaBorda).toBe(0);

  // Controle negativo do medidor: um bloco que NÃO quebra e passa da coluna é contado como cortado.
  const controle = await secao(page).evaluate((raiz) => {
    const p = document.createElement("p");
    p.textContent = "x".repeat(300);
    p.style.cssText = "overflow:hidden;white-space:nowrap;width:100px";
    raiz.append(p);
    const cortado = p.scrollWidth > p.clientWidth + 1;
    p.remove();
    return cortado;
  });
  expect(controle).toBe(true);

  const resultado = await new AxeBuilder({ page }).analyze();
  expect(resultado.violations.map((v) => v.id)).toEqual([]);
});

// Capturas da conferência visual (G7): só com VISUAL_DIR. O critério está escrito ANTES de olhar, em
// `.planning/phases/03-mapa/visual/49-creditos-mapa-criterio.md`; este teste só captura, esperando as animações.
test("capturas da seção Dados do Mapa @visual", async ({ page, context, baseURL }) => {
  const pasta = process.env.VISUAL_DIR;
  test.skip(!pasta, "capturas só com VISUAL_DIR");
  mkdirSync(pasta as string, { recursive: true });
  const casos: { nome: string; largura: number; altura: number; passo: string }[] = [
    { nome: "320-claro-passo5", largura: 320, altura: 640, passo: "5" },
    { nome: "390-claro-passo1", largura: 390, altura: 844, passo: "1" },
    { nome: "1280-claro-passo1", largura: 1280, altura: 800, passo: "1" },
  ];
  for (const c of casos) {
    await context.addCookies([{ name: "escala-texto", value: c.passo, url: baseURL as string }]);
    await page.setViewportSize({ width: c.largura, height: c.altura });
    await page.emulateMedia({ colorScheme: "light", reducedMotion: "reduce" });
    await abrir(page);
    await secao(page).scrollIntoViewIfNeeded();
    // Espera as animações e as fontes: nada se move nem carrega na hora da captura.
    await page.evaluate(async () => {
      await document.fonts.ready;
      await Promise.all(document.getAnimations().map((a) => a.finished.catch(() => undefined)));
    });
    await page.waitForTimeout(500);
    await secao(page).screenshot({
      path: path.join(pasta as string, `49-creditos-mapa-${c.nome}.png`),
    });
  }
});
