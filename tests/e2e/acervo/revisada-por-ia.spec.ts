import { expect, type Page, test } from "@playwright/test";
import { esperarEstudoAssentado, usarVozImediata } from "../../support/estudo-assentado";
import { esperarHidratado } from "../../support/hidratacao";
import { convidarParaTeste, emailDeTeste, entrarPorLink } from "../../support/login-e2e";
import {
  removerRevisadasIa,
  type SemeadoDeIa,
  semearRevisadasIa,
} from "../../support/revisada-ia-e2e";

// O estado "publicada como revisada por IA" (plano 02-28, D-25), de ponta a ponta: a ficha, a Citação (da ficha e do Grau), a
// lista e a busca mostram o rótulo EXATO, e a palavra "Verificada em" só existe quando um Admin humano verificou. Os dados são
// SINTÉTICOS e as marcas nascem pelas funções reais do banco, chamadas como o passo do build as chama. Cada projeto (celular e
// computador) usa os SEUS Estudos e as SUAS fichas, porque os dois rodam este arquivo ao mesmo tempo no mesmo banco.

const ROTULO = "Proposto e revisado por IA (dois modelos), não conferido no livro";

test.skip(
  !!process.env.E2E_CONTEUDO_DIR?.includes("conteudo-minimo"),
  "usa o conteúdo real: rode sem E2E_CONTEUDO_DIR",
);
test.describe.configure({ mode: "default" });

let semeado: SemeadoDeIa;

// biome-ignore lint/correctness/noEmptyPattern: o Playwright exige o padrão de desestruturação no primeiro argumento
test.beforeAll(async ({}, info) => {
  semeado = await semearRevisadasIa(info.project.name);
});

test.afterAll(async () => {
  if (semeado) await removerRevisadasIa(semeado);
});

const RUIDO_DO_CADERNO = /anotacao-campo/;
const NAO_PODE_APARECER =
  /hydrat|validateDOMNesting|cannot be a descendant|cannot contain|did not match/i;

function vigiarConsole(page: Page): string[] {
  const avisos: string[] = [];
  page.on("console", (m) => {
    if (NAO_PODE_APARECER.test(m.text()) && !RUIDO_DO_CADERNO.test(m.text())) avisos.push(m.text());
  });
  page.on("pageerror", (e) => {
    if (NAO_PODE_APARECER.test(e.message) && !RUIDO_DO_CADERNO.test(e.message))
      avisos.push(e.message);
  });
  return avisos;
}

async function entrar(page: Page): Promise<void> {
  await usarVozImediata(page);
  const email = emailDeTeste("acervo-ia");
  await convidarParaTeste(email);
  await entrarPorLink(page, email);
}

async function abrirEstudo(page: Page, slug: string): Promise<void> {
  await entrar(page);
  await page.goto(`/estudos/${slug}`);
  await esperarEstudoAssentado(page);
}

const citacaoDe = (page: Page, a: string) =>
  page.locator(`[data-slot="citacao"][data-citacao-de="${a}"]`);
const botaoDe = (page: Page, a: string) =>
  citacaoDe(page, a).locator('[data-slot="citacao-botao"]');
const painelDe = (page: Page, a: string) =>
  citacaoDe(page, a).locator('[data-slot="citacao-painel"]');

async function abrir(page: Page, a: string) {
  const botao = botaoDe(page, a);
  await esperarHidratado(botao);
  await botao.click();
  await expect(botao).toHaveAttribute("aria-expanded", "true");
  const painel = painelDe(page, a);
  await expect(painel).toBeVisible();
  return { botao, painel };
}

test("tracer: a ficha só revisada por IA mostra o rótulo exato e o aviso, nunca 'Verificada em'; a verificada de verdade, o contrário", async ({
  page,
}) => {
  const console_ = vigiarConsole(page);
  await entrar(page);

  const resposta = await page.goto(`/acervo/${semeado.fichas.ia}`);
  expect(resposta?.status()).toBe(200);
  await expect(page.getByRole("heading", { level: 1, name: semeado.fichas.titulo })).toBeVisible();
  const situacao = page.locator('[data-slot="situacao-da-ficha"]');
  await expect(situacao).toBeVisible();
  await expect(situacao.locator('[data-slot="rotulo-revisada-por-ia"]')).toHaveText(ROTULO);
  await expect(situacao.locator('[data-slot="aviso-edicao-e-paginas"]')).toContainText(
    "A edição consultada e as páginas citadas não foram conferidas no livro",
  );
  // Nada da gramática da verificada: nem o bloco, nem a data, nem a frase do Admin.
  await expect(page.locator('[data-slot="verificacao"]')).toHaveCount(0);
  await expect(page.locator("main")).not.toContainText("Verificada em");
  await expect(page.locator("main")).not.toContainText("conferida no livro por um Admin");
  // A edição vem dos campos estruturados e começa por "A confirmar".
  await expect(page.locator('[data-slot="edicao-consultada"] dd')).toHaveText(
    "A confirmar: Editora de Teste, 2002",
  );
  // Todo item mostra a página.
  await expect(page.locator('[data-slot="pagina-do-item"]').first()).toBeVisible();

  // Controle positivo: a ficha verificada por um Admin mostra "Verificada em" e NENHUM rótulo de IA.
  await page.goto(`/acervo/${semeado.fichas.verificada}`);
  await expect(page.locator('[data-slot="verificacao"]')).toContainText(/Verificada em \d/);
  await expect(page.locator('[data-slot="rotulo-revisada-por-ia"]')).toHaveCount(0);
  await expect(page.locator("main")).not.toContainText(ROTULO);
  expect(console_).toEqual([]);
});

test("a lista mostra o rótulo no cabeçalho do grupo da Pesquisa acadêmica e a ficha de IA como linha", async ({
  page,
}) => {
  await entrar(page);
  await page.goto("/acervo");
  await expect(page.getByRole("heading", { level: 1, name: "Acervo" })).toBeVisible();
  const grupo = page.locator('[data-slot="grupo-nivel"][data-nivel="academica"]');
  await expect(grupo).toBeVisible();
  const aviso = grupo.locator('[data-slot="aviso-ia-do-grupo"]');
  await expect(aviso.locator('[data-slot="rotulo-revisada-por-ia"]')).toHaveText(ROTULO);
  // A ficha de IA é uma linha do grupo, com link para a ficha.
  await expect(grupo.locator(`a[href="/acervo/${semeado.fichas.ia}"]`)).toBeVisible();
  // Os grupos que não têm ficha de IA não levam o aviso (controle): só a Pesquisa acadêmica e a Fonte primária,
  // que recebe as fichas das transcrições citadas pelas notas do Tema.
  await expect(grupo.locator('[data-slot="aviso-ia-do-grupo"]')).toHaveCount(1);
  await expect(
    page.locator(
      '[data-slot="grupo-nivel"][data-nivel="confessional"] [data-slot="aviso-ia-do-grupo"]',
    ),
  ).toHaveCount(0);
  // O link da carta de neutralidade continua oculto (a carta não foi publicada).
  await expect(page.locator('[data-slot="link-da-carta"]')).toHaveCount(0);
});

test("a busca acha a ficha de IA pela tese e mostra o rótulo no resultado; a verificada não leva rótulo", async ({
  page,
}) => {
  await entrar(page);
  await page.goto("/acervo/busca");
  const buscar = page.getByRole("button", { name: "Buscar", exact: true });
  await esperarHidratado(buscar);
  await page.getByRole("searchbox", { name: "Buscar no Acervo" }).fill(semeado.termoDaTese);
  await buscar.click();
  const achado = page
    .locator('[data-slot="resultado-busca"]')
    .filter({ has: page.locator(`a[href="/acervo/${semeado.fichas.ia}"]`) });
  await expect(achado).toBeVisible();
  await expect(achado.locator('[data-slot="meta-revisada-por-ia"]')).toContainText(ROTULO);
  await expect(achado).toContainText("Encontrado na ficha");

  // Controle: o termo da ficha verificada acha a verificada, sem rótulo de IA.
  const campo = page.getByRole("searchbox", { name: "Buscar no Acervo" });
  await campo.fill("livro-caixa");
  await buscar.click();
  const verificado = page
    .locator('[data-slot="resultado-busca"]')
    .filter({ has: page.locator(`a[href="/acervo/${semeado.fichas.verificada}"]`) });
  await expect(verificado).toBeVisible();
  await expect(verificado.locator('[data-slot="meta-revisada-por-ia"]')).toHaveCount(0);
});

test("Citação de ficha só revisada por IA: o botão fechado diz que é de IA e o painel traz o rótulo, o aviso e o Grau, sem 'Verificada em'", async ({
  page,
}) => {
  const console_ = vigiarConsole(page);
  await abrirEstudo(page, semeado.estudos["ficha-ia"]);
  const a = semeado.afirmacoes["ficha-ia"];
  const botao = botaoDe(page, a);
  await expect(botao).toBeVisible();
  // O estado se percebe SEM abrir: o selo do Grau tem contorno tracejado e o nome acessível diz "proposto por IA".
  await expect(botao.locator('[data-slot="selo-grau"]')).toHaveAttribute("data-origem", "ia");
  await expect(botao.locator('[data-slot="selo-grau"]')).toHaveCSS("border-top-style", "dashed");
  await expect(botao).toHaveAccessibleName(/Proposto por IA, não conferido no livro/);
  expect((await botao.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(44);

  const { painel } = await abrir(page, a);
  await expect(painel.locator('[data-slot="rotulo-revisada-por-ia"]')).toHaveCount(1);
  await expect(painel.locator('[data-slot="rotulo-revisada-por-ia"]')).toHaveText(ROTULO);
  await expect(painel.locator('[data-slot="aviso-edicao-e-paginas"]')).toBeVisible();
  await expect(painel).toContainText("Grau de certeza: Disputada");
  await expect(painel).not.toContainText("Verificada em");
  // O painel só tem elementos válidos dentro de um `<p>`.
  await expect(painel.locator("p, div, ul, li, blockquote")).toHaveCount(0);
  expect(console_, "avisos de hidratação ou de elemento inválido").toEqual([]);
});

test("duas Citações (Passagem e ficha de IA): o painel lista as duas, com o rótulo; o resumo dos dois selos diz que há Grau proposto por IA", async ({
  page,
}) => {
  await abrirEstudo(page, semeado.estudos["varias-ia"]);
  const a = semeado.afirmacoes["varias-ia"];
  const { painel } = await abrir(page, a);
  await expect(painel).toContainText("Citações (2)");
  await expect(painel.locator('[data-slot="citacao-item"]')).toHaveCount(2);
  await expect(painel.locator('[data-slot="rotulo-revisada-por-ia"]').first()).toHaveText(ROTULO);

  const resumo = page.locator('[data-slot="resumo-citacao"]');
  await expect(resumo).toHaveCount(1);
  const gatilho = resumo.getByRole("button", { name: "O que são os dois selos?" });
  await esperarHidratado(gatilho);
  await gatilho.click();
  await expect(resumo.locator('[data-slot="resumo-citacao-ia"]')).toContainText(ROTULO);
  await expect(resumo.locator('[data-slot="resumo-citacao-ia"]')).toContainText(
    "propostos por IA e não foram conferidos no livro",
  );
});

test("ficha VERIFICADA com Grau proposto por IA: a Citação diz 'Verificada em' e o rótulo é só do Grau", async ({
  page,
}) => {
  await abrirEstudo(page, semeado.estudos["ficha-verificada"]);
  const a = semeado.afirmacoes["ficha-verificada"];
  const { painel } = await abrir(page, a);
  await expect(painel).toContainText(/Verificada em \d/);
  await expect(painel.locator('[data-slot="rotulo-revisada-por-ia"]')).toHaveCount(1);
  // O aviso de edição e páginas é da ficha de IA: a verificada não o leva.
  await expect(painel.locator('[data-slot="aviso-edicao-e-paginas"]')).toHaveCount(0);
  await expect(painel).toContainText("Grau de certeza: Posição majoritária");
});

test("a aprovação humana VENCE a proposta de IA: sem rótulo, selo sem contorno tracejado, Grau do Admin", async ({
  page,
}) => {
  await abrirEstudo(page, semeado.estudos["humano-vence"]);
  const a = semeado.afirmacoes["humano-vence"];
  const botao = botaoDe(page, a);
  await expect(botao.locator('[data-slot="selo-grau"]')).toHaveAttribute("data-origem", "humano");
  await expect(botao.locator('[data-slot="selo-grau"]')).toHaveCSS("border-top-width", "0px");
  await expect(botao).not.toHaveAccessibleName(/Proposto por IA/);
  const { painel } = await abrir(page, a);
  await expect(painel).toContainText("Grau de certeza: Consenso");
  await expect(painel.locator('[data-slot="rotulo-revisada-por-ia"]')).toHaveCount(0);
  await expect(painel).toContainText(/Verificada em \d/);
});

test("a Afirmação sem marca e sem aprovação continua com 'Fonte em preparação' (D-12)", async ({
  page,
}) => {
  // A Afirmação sem marca é a segunda do Estudo do quarto papel (Cruz ou Ressurreição), onde a primeira tem a aprovação humana.
  await abrirEstudo(page, semeado.estudos["humano-vence"]);
  await expect(citacaoDe(page, semeado.semMarca)).toHaveCount(0);
  await expect(page.locator('[data-slot="chip-fonte"]').first()).toContainText(
    "Fonte em preparação",
  );
});
