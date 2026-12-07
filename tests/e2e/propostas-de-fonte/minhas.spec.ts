import { randomBytes } from "node:crypto";
import { mkdirSync } from "node:fs";
import { expect as esperar, type Page, test } from "@playwright/test";
import {
  convidarParaTeste,
  emailDeTeste,
  entrarPorLink,
  escrever,
  idDoUsuario,
} from "../../support/login-e2e";
import {
  limparPropostasSemeadas,
  type Semeadas,
  semearPropostas,
} from "../../support/propostas-de-fonte-e2e";

// "Minhas propostas" do Estudante (plano 05-17; PROP-05; AD5-06, AD5-07; T-05-49, T-05-50). As Propostas são SINTÉTICAS, semeadas pela
// função real da semente (a decisão passa pela função do banco) no banco descartável da execução. Cada teste acha as SUAS linhas pelo
// prefixo; o dono é o Estudante que entrou por link, e um segundo Estudante sintético tem outro prefixo (nunca pode aparecer).
test.describe.configure({ mode: "default", timeout: 120_000 });
const expect = esperar.configure({ timeout: 30000 });

const PAGINA = "/acervo/propostas";
const MARCACAO = "<b>negrito-de-teste</b>";
const ENDERECO = "https://exemplo.invalid/obra-de-teste";

type Registro = { prefixo: string; semeadas: Semeadas };
const registros: Registro[] = [];

let prefixo = "";
let prefixoDeOutro = "";
let prefixoDaPaginacao = "";
let emailDoDono = "";
let emailDoVazio = "";
let emailDaPaginacao = "";
let dono: Semeadas;
let outro: Semeadas;

const idDe = (s: Semeadas) => s.aprovadas[0]?.id as string;

// biome-ignore lint/correctness/noEmptyPattern: o Playwright exige o padrão de desestruturação no primeiro argumento
test.beforeAll(async ({}, info) => {
  const sufixo = `${info.project.name} ${randomBytes(4).toString("hex")}`;
  prefixo = `Minhas ${sufixo}`;
  prefixoDeOutro = `Alheia ${sufixo}`;
  prefixoDaPaginacao = `Paginada ${sufixo}`;

  emailDoDono = emailDeTeste("dono-das-minhas");
  emailDoVazio = emailDeTeste("sem-proposta");
  const emailDeOutro = emailDeTeste("outro-dono");
  emailDaPaginacao = emailDeTeste("paginacao");
  for (const e of [emailDoDono, emailDoVazio, emailDeOutro, emailDaPaginacao]) {
    await convidarParaTeste(e);
  }
  const donoId = await idDoUsuario(emailDoDono);
  dono = await semearPropostas({
    estudanteId: donoId,
    prefixo,
    pendentes: 1,
    aprovadas: 1,
    recusadas: 1,
  });
  registros.push({ prefixo, semeadas: dono });
  outro = await semearPropostas({
    estudanteId: await idDoUsuario(emailDeOutro),
    prefixo: prefixoDeOutro,
    pendentes: 1,
    aprovadas: 1,
    recusadas: 1,
  });
  registros.push({ prefixo: prefixoDeOutro, semeadas: outro });

  // Datas distintas e conhecidas: a recusada é a mais velha (de outro ano), a aprovada a do meio e a pendente a mais nova. O instante
  // da aprovada, 02:30 UTC de 6 de março, é 23:30 do dia 5 em Brasília: prova o fuso.
  await escrever("update privado.proposta_de_fonte set criada_em = $2::timestamptz where id = $1", [
    dono.recusadas[0]?.id as string,
    "2025-01-10T15:00:00Z",
  ]);
  await escrever("update privado.proposta_de_fonte set criada_em = $2::timestamptz where id = $1", [
    idDe(dono),
    "2025-03-06T02:30:00Z",
  ]);

  // Uma pendente a mais, com endereço e marcação no título: o texto entra só como texto e o endereço nunca vira ligação.
  const titulo = `${prefixo} ${MARCACAO}`;
  await escrever(
    `insert into privado.proposta_de_fonte (estudante_id, autor, titulo, edicao, motivo, endereco)
     values ($1, 'Autor de teste 9', $2, 'Edição de teste 9', 'Motivo de teste 9.', $3)`,
    [donoId, titulo, ENDERECO],
  );
  const { default: pg } = await import("pg");
  const c = new pg.Client({ connectionString: process.env.DATABASE_URL_OWNER });
  await c.connect();
  try {
    const id = (
      await c.query<{ id: string }>("select id from privado.proposta_de_fonte where titulo = $1", [
        titulo,
      ])
    ).rows[0]?.id as string;
    dono.pendentes.push({
      id,
      autor: "Autor de teste 9",
      titulo,
      edicao: "Edição de teste 9",
      motivo: "",
    });
  } finally {
    await c.end();
  }

  // 21 recusadas de um terceiro Estudante: uma página cheia (20) e mais uma.
  const paginada = await semearPropostas({
    estudanteId: await idDoUsuario(emailDaPaginacao),
    prefixo: prefixoDaPaginacao,
    pendentes: 0,
    aprovadas: 0,
    recusadas: 21,
  });
  registros.push({ prefixo: prefixoDaPaginacao, semeadas: paginada });
});

test.afterAll(async () => {
  for (const r of registros) await limparPropostasSemeadas(r.prefixo, r.semeadas);
});

const itemDe = (page: Page, titulo: string) =>
  page.locator('[data-slot="proposta-minha"]').filter({ hasText: titulo });

async function entrar(browser: import("@playwright/test").Browser, email: string) {
  const contexto = await browser.newContext();
  const pagina = await contexto.newPage();
  await entrarPorLink(pagina, email);
  return { contexto, pagina };
}

test("anônimo vai à entrada", async ({ page }) => {
  await page.goto(PAGINA);
  await expect(page).toHaveURL(/\/entrar/);
});

test("o Estudante lê as próprias Propostas, mais nova primeiro, com situação em texto e o motivo da decisão", async ({
  browser,
}) => {
  const { contexto, pagina } = await entrar(browser, emailDoDono);
  try {
    const erros: string[] = [];
    pagina.on("pageerror", (e) => erros.push(e.message));
    await pagina.goto(PAGINA);

    await expect(pagina.getByRole("heading", { level: 1, name: "Minhas propostas" })).toBeVisible();
    await expect(pagina.getByRole("link", { name: "Propor uma Fonte" })).toHaveAttribute(
      "href",
      "/acervo/propor",
    );

    const pendente = itemDe(pagina, `${prefixo} obra pendente 1`);
    const aprovada = itemDe(pagina, `${prefixo} obra aprovada 1`);
    const recusada = itemDe(pagina, `${prefixo} obra recusada 1`);
    await expect(pendente).toHaveCount(1);
    await expect(aprovada).toHaveCount(1);
    await expect(recusada).toHaveCount(1);

    // Situação: palavra visível, nunca só o ícone; o leitor de tela lê "Situação: ...".
    await expect(pendente.locator('[data-slot="selo-de-situacao"]')).toContainText("Pendente");
    await expect(aprovada.locator('[data-slot="selo-de-situacao"]')).toContainText("Aprovada");
    await expect(recusada.locator('[data-slot="selo-de-situacao"]')).toContainText("Recusada");
    await expect(aprovada.getByText("Situação: Aprovada")).toHaveCount(1);

    // O motivo da decisão, nas duas decididas; na pendente não há.
    await expect(aprovada).toContainText("Motivo da decisão");
    await expect(aprovada).toContainText(dono.aprovadas[0]?.motivoDaDecisao as string);
    await expect(recusada).toContainText(dono.recusadas[0]?.motivoDaDecisao as string);
    await expect(pendente).not.toContainText("Motivo da decisão");
    // O motivo que o próprio Estudante escreveu não é reexibido.
    await expect(aprovada).not.toContainText(dono.aprovadas[0]?.motivo as string);

    // Autor, edição e a frase da Aprovada (que não promete Fonte no Acervo).
    await expect(aprovada).toContainText("Autor de teste 1 · Edição de teste 1");
    await expect(aprovada).toContainText("vale escrever a ficha");

    // Datas em Brasília: 02:30Z de 6/3/2025 é 5 de março; ano só porque não é o corrente; sem sigla UTC.
    await expect(aprovada).toContainText("Enviada em 5 de março de 2025");
    await expect(recusada).toContainText("Enviada em 10 de janeiro de 2025");
    await expect(aprovada).toContainText(/Decidida em \d{1,2} de \p{L}+/u);
    await expect(pagina.locator("main")).not.toContainText(/UTC|GMT/);

    // Mais nova primeiro: pendente (agora), aprovada (mar/2025), recusada (jan/2025).
    const ordem = await pagina
      .locator('[data-slot="proposta-minha"]')
      .evaluateAll((els) => els.map((e) => e.getAttribute("data-situacao")));
    const meus = ordem.filter((_, i) => i < 4);
    expect(meus.indexOf("aprovada")).toBeLessThan(meus.indexOf("recusada"));
    expect(meus.lastIndexOf("pendente")).toBeLessThan(meus.indexOf("aprovada"));

    // T-05-50: nenhuma menção à tarefa de ficha nem a quem decidiu.
    const html = await pagina.locator("main").innerHTML();
    expect(html).not.toMatch(/tarefa/i);
    expect(html).not.toContain(dono.adminUsuarioId as string);
    expect(html).not.toContain(`href="${ENDERECO}"`);
    // T-05-49: nada do segundo Estudante.
    await expect(pagina.getByText(prefixoDeOutro, { exact: false })).toHaveCount(0);
    await expect(pagina.getByText(outro.pendentes[0]?.titulo as string)).toHaveCount(0);

    // Texto da Proposta é só texto: a marcação aparece literal, sem elemento criado, e o endereço não vira ligação.
    const hostil = itemDe(pagina, MARCACAO);
    await expect(hostil).toHaveCount(1);
    await expect(hostil.locator("b")).toHaveCount(0);
    await expect(pagina.locator('[data-slot="proposta-minha"] a')).toHaveCount(0);
    await expect(pagina.locator(`a[href^="${ENDERECO}"]`)).toHaveCount(0);

    // Critérios de largura (UI-SPEC A), medidos: sem rolagem horizontal e alvo de 44 px nos links. Com CAPTURAS_05_17 (pasta), grava
    // também as capturas em escala de cinza para a leitura visual.
    const pastaDeCapturas = process.env.CAPTURAS_05_17;
    if (pastaDeCapturas) mkdirSync(pastaDeCapturas, { recursive: true });
    for (const largura of [360, 390, 768, 1280]) {
      await pagina.setViewportSize({ width: largura, height: 900 });
      const sobra = await pagina.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      );
      expect(sobra, `rolagem horizontal em ${largura}`).toBeLessThanOrEqual(0);
      const alvo = await pagina.getByRole("link", { name: "Propor uma Fonte" }).boundingBox();
      expect(alvo?.height ?? 0, `alvo em ${largura}`).toBeGreaterThanOrEqual(43.5);
      if (pastaDeCapturas) {
        await pagina.addStyleTag({ content: "html{filter:grayscale(1)}" });
        await pagina.screenshot({
          path: `${pastaDeCapturas}/05-17-minhas-${largura}.png`,
          fullPage: true,
        });
      }
    }

    // Estados que não são o de erro: nenhum `role="alert"` na lista.
    await expect(pagina.locator('main [role="alert"]')).toHaveCount(0);
    expect(erros).toEqual([]);
  } finally {
    await contexto.close();
  }
});

test("cursor adulterado volta à primeira página; a paginação traz a 21ª Proposta", async ({
  browser,
}) => {
  const { contexto, pagina } = await entrar(browser, emailDoDono);
  try {
    await pagina.goto(`${PAGINA}?cursor=isto-nao-e-um-cursor`);
    await expect(pagina.getByRole("heading", { level: 1, name: "Minhas propostas" })).toBeVisible();
    await expect(itemDe(pagina, `${prefixo} obra pendente 1`)).toHaveCount(1);
  } finally {
    await contexto.close();
  }

  const { contexto: c2, pagina: p2 } = await entrar(browser, emailDaPaginacao);
  try {
    await p2.goto(PAGINA);
    const todos = p2.locator('[data-slot="proposta-minha"]');
    await expect(todos).toHaveCount(20);
    const mais = p2.getByRole("link", { name: "Mostrar mais" });
    await expect(mais).toHaveCount(1);
    await mais.click();
    await expect(todos).toHaveCount(1);
    await expect(p2.getByRole("link", { name: "Mostrar mais" })).toHaveCount(0);
  } finally {
    await c2.close();
  }
});

test("sem nenhuma Proposta: estado vazio com o caminho para propor", async ({ browser }) => {
  const { contexto, pagina } = await entrar(browser, emailDoVazio);
  try {
    await pagina.goto(PAGINA);
    await expect(pagina.getByText("Você ainda não propôs nenhuma Fonte")).toBeVisible();
    await expect(
      pagina.getByText("Se falta uma obra no Acervo, você pode propô-la."),
    ).toBeVisible();
    const links = pagina.getByRole("link", { name: "Propor uma Fonte" });
    await expect(links.first()).toHaveAttribute("href", "/acervo/propor");
    await expect(pagina.locator('[data-slot="proposta-minha"]')).toHaveCount(0);
    await expect(pagina.locator('main [role="alert"]')).toHaveCount(0);
  } finally {
    await contexto.close();
  }
});
