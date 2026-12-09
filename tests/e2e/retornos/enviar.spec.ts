import { randomBytes } from "node:crypto";
import { expect as esperar, type Page, test } from "@playwright/test";
import { LIMITES } from "../../../src/modules/retornos/campos";
import {
  AVISO_DE_LEITURA,
  MENSAGENS_DO_ENVIO,
  mensagemDeCampo,
  TEXTO_DE_ORIENTACAO_DO_RETORNO_PROVISORIO,
} from "../../../src/modules/retornos/textos";
import { procurarNoLogEmQualquerForma, vazaEm } from "../../support/captura-logs";
import { esperarHidratado } from "../../support/hidratacao";
import {
  contar,
  convidarParaTeste,
  emailDeTeste,
  entrarPorLink,
  escrever,
  idDoUsuario,
} from "../../support/login-e2e";
import { conferirBancoDescartavel } from "../../support/propostas-de-fonte-e2e";

// Envio do Retorno pelo Estudante (plano 06-16; TRACER 1/3 (b); RET-01, RET-02; T-06-28, T-06-29). O percurso é REAL: página, formulário,
// Server Action, banco descartável da execução. O que se digita nunca vai à URL nem ao registro do servidor; não há campo de arquivo.
// Cada teste usa o SEU Estudante (o teto de pendentes é por Estudante). A limpeza apaga só os retornos DESSES Estudantes cujo texto leva o
// prefixo desta execução. Só `--project=computador`: WebKit e aparelho real ficam NÃO EXERCIDOS.
test.describe.configure({ mode: "default", timeout: 120_000 });
const expect = esperar.configure({ timeout: 30000 });

const PAGINA = "/retornos/enviar";
const semPalavra = (t: string) => t.replace(/^\S+\.\s+/, "");

const prefixo = `Enviar ${randomBytes(4).toString("hex")}`;
const donos: string[] = [];

test.afterAll(async () => {
  conferirBancoDescartavel(process.env.DATABASE_URL_OWNER);
  for (const d of donos) {
    await escrever("delete from privado.retorno where estudante_id = $1 and texto like $2", [
      d,
      `${prefixo}%`,
    ]);
  }
});

async function novoEstudante(
  page: Page,
  apelido: string,
  opcoes: { semConsentimento?: boolean } = {},
): Promise<string> {
  const email = emailDeTeste(apelido);
  await convidarParaTeste(email, opcoes);
  await entrarPorLink(page, email, opcoes.semConsentimento ? "Antes de começar" : "Trilhas");
  const id = await idDoUsuario(email);
  donos.push(id);
  return id;
}

const marcador = (rotulo: string) => `${rotulo}${randomBytes(6).toString("hex")}`;
const textoDe = (rotulo: string) => `${prefixo} ${marcador(rotulo)}`;
const botao = (page: Page) => page.getByRole("button", { name: "Enviar retorno", exact: true });
const campoTexto = (page: Page) => page.getByLabel("O que você quer dizer", { exact: true });
const campoReferencia = (page: Page) => page.getByLabel("Referência (opcional)", { exact: true });
const contarDe = (id: string) =>
  contar("select count(*) as n from privado.retorno where estudante_id = $1", [id]);

async function abrir(page: Page) {
  await page.goto(PAGINA);
  await esperarHidratado(botao(page));
}

async function escolher(page: Page, tipo: string, alvo: string) {
  await page.getByRole("radio", { name: tipo, exact: true }).check();
  await page.getByRole("radio", { name: alvo, exact: true }).check();
}

function vigiarUrls(page: Page): string[] {
  const urls: string[] = [];
  page.on("request", (r) => urls.push(r.url()));
  page.on("framenavigated", (f) => urls.push(f.url()));
  return urls;
}

test("sem sessão leva à entrada; sem consentimento leva ao consentimento; com sessão a tela existe, sem campo de arquivo", async ({
  page,
  browser,
}) => {
  const anonimo = await browser.newContext();
  try {
    const p = await anonimo.newPage();
    await p.goto(PAGINA);
    await expect(p).toHaveURL(/\/entrar/);
  } finally {
    await anonimo.close();
  }

  const outro = await browser.newContext();
  try {
    const p = await outro.newPage();
    await novoEstudante(p, "enviar-sem-aceite", { semConsentimento: true });
    await p.goto(PAGINA);
    await expect(p).toHaveURL(/\/privacidade\/aceitar/);
  } finally {
    await outro.close();
  }

  await novoEstudante(page, "enviar-tela");
  await abrir(page);
  await expect(page).toHaveTitle(/Enviar um retorno/);
  await expect(page.getByRole("heading", { level: 1, name: "Enviar um retorno" })).toBeVisible();
  await expect(page.getByText(TEXTO_DE_ORIENTACAO_DO_RETORNO_PROVISORIO)).toBeVisible();
  await expect(page.getByText(semPalavra(AVISO_DE_LEITURA))).toBeVisible();
  // Dois grupos fechados, nenhum valor marcado; os três e os quatro rótulos da UI-SPEC.
  await expect(page.getByRole("radio")).toHaveCount(7);
  await expect(page.getByRole("radio", { checked: true })).toHaveCount(0);
  for (const nome of [
    "Ajuste",
    "Correção",
    "Melhoria",
    "O site",
    "Uma Passagem",
    "Uma ficha",
    "O Mapa",
  ]) {
    await expect(page.getByRole("radio", { name: nome, exact: true })).toBeVisible();
  }
  // RET-02: nenhum campo de arquivo; referência é texto (nunca `type=url`); o formulário é urlencoded.
  await expect(page.locator('input[type="file"]')).toHaveCount(0);
  await expect(campoReferencia(page)).toHaveAttribute("type", "text");
  expect(await page.locator("form").evaluate((f) => (f as HTMLFormElement).enctype)).toBe(
    "application/x-www-form-urlencoded",
  );
  await expect(page.getByRole("link", { name: "Meus retornos" })).toHaveAttribute(
    "href",
    "/retornos",
  );
});

test("o Estudante envia cada tipo e cada alvo: o retorno fica pendente em /retornos, nada vai à URL nem ao registro", async ({
  page,
}) => {
  const id = await novoEstudante(page, "enviar-feliz");
  const urls = vigiarUrls(page);
  const tipos = ["Ajuste", "Correção", "Melhoria", "Ajuste"];
  const alvos = ["O site", "Uma Passagem", "Uma ficha", "O Mapa"];
  const textos: string[] = [];
  const referencias: string[] = [];
  const tiposDaRede: string[] = [];
  const corposDaRede: string[] = [];
  page.on("request", (r) => {
    if (r.method() === "POST" && r.url().includes(PAGINA)) {
      tiposDaRede.push(r.headers()["content-type"] ?? "");
      corposDaRede.push(r.postData() ?? "");
    }
  });

  for (let i = 0; i < alvos.length; i++) {
    const texto = textoDe(`t${i}`);
    const referencia = marcador(`ref${i}`);
    textos.push(texto);
    referencias.push(referencia);
    await abrir(page);
    await escolher(page, tipos[i] as string, alvos[i] as string);
    await campoTexto(page).fill(texto);
    await campoReferencia(page).fill(referencia);
    await botao(page).click();

    await expect(page.getByRole("heading", { level: 2, name: "Retorno enviado" })).toBeVisible();
    await expect(page.getByText(semPalavra(MENSAGENS_DO_ENVIO.enviado))).toBeVisible();
    await expect(page.getByRole("link", { name: "Ver meus retornos" })).toHaveAttribute(
      "href",
      "/retornos",
    );
    // O formulário saiu e os campos foram limpos: o texto não fica na tela.
    await expect(page.locator("form")).toHaveCount(0);
    await expect(page.getByText(texto)).toHaveCount(0);
    expect(await contarDe(id)).toBe(i + 1);
  }

  // O banco guarda cada tipo e cada alvo escolhido, todos pendentes (sem decisão).
  const tiposGravados = await contar(
    "select count(distinct tipo) as n from privado.retorno where estudante_id = $1",
    [id],
  );
  const alvosGravados = await contar(
    "select count(distinct alvo) as n from privado.retorno where estudante_id = $1",
    [id],
  );
  expect(tiposGravados).toBe(3);
  expect(alvosGravados).toBe(4);
  expect(
    await contar(
      `select count(*) as n from admin.decisao_de_retorno d
         join privado.retorno r on r.id = d.retorno_id where r.estudante_id = $1`,
      [id],
    ),
  ).toBe(0);

  // Nada digitado na URL, no título da aba nem no registro do servidor.
  for (const m of [...textos, ...referencias]) {
    expect(procurarNoLogEmQualquerForma(m), `log: ${m}`).toBe(false);
    expect(vazaEm(urls.join("\n"), m), `url: ${m}`).toBe(false);
    expect(vazaEm(await page.title(), m), `título: ${m}`).toBe(false);
  }
  expect(new URL(page.url()).search).toBe("");
  // Nenhum corpo de arquivo na rede (RET-02); o tipo de conteúdo medido fica registrado no relatório do teste.
  expect(tiposDaRede.length).toBeGreaterThan(0);
  for (const corpo of corposDaRede) expect(corpo).not.toContain("filename=");
  test.info().annotations.push({ type: "content-type", description: tiposDaRede[0] ?? "" });

  // Depois de recarregar, /retornos mostra cada um como Pendente (a referência é o que o Estudante lê de volta).
  await page.goto("/retornos");
  for (const ref of referencias) {
    const item = page.locator('[data-slot="retorno-meu"]').filter({ hasText: ref });
    await expect(item).toHaveCount(1);
    await expect(item).toHaveAttribute("data-situacao", "pendente");
    await expect(item).toContainText("Pendente");
  }
});

test("texto vazio e de 1.501 caracteres: erro no campo, o texto fica, nada gravado; corrigido, grava", async ({
  page,
}) => {
  const id = await novoEstudante(page, "enviar-erro");
  await abrir(page);

  // Só o texto vazio (tipo e alvo escolhidos): um erro, no campo, com foco.
  await escolher(page, "Melhoria", "O Mapa");
  await botao(page).click();
  await expect(page.getByText(mensagemDeCampo("texto", "vazio"))).toBeVisible();
  await expect(campoTexto(page)).toHaveAttribute("aria-invalid", "true");
  expect(await campoTexto(page).getAttribute("aria-describedby")).toContain("erro");
  await expect(campoTexto(page)).toBeFocused();
  await expect(page.getByRole("radio", { name: "Melhoria", exact: true })).toBeChecked();
  expect(await contarDe(id)).toBe(0);

  // 1.501 caracteres: o servidor recusa, o erro é do campo e o texto digitado continua lá.
  const longo = `${prefixo} ${"a".repeat(LIMITES.texto + 1 - prefixo.length - 1)}`;
  expect(Array.from(longo).length).toBe(LIMITES.texto + 1);
  await campoTexto(page).fill(longo);
  await campoReferencia(page).fill(marcador("refvalida"));
  await botao(page).click();
  await expect(
    page.getByText(`Use no máximo ${LIMITES.texto} caracteres neste campo.`),
  ).toBeVisible();
  await expect(campoTexto(page)).toHaveAttribute("aria-invalid", "true");
  await expect(campoTexto(page)).toHaveValue(longo);
  await expect(campoReferencia(page)).not.toHaveValue("");
  await expect(page.getByRole("radio", { name: "O Mapa", exact: true })).toBeChecked();
  expect(await contarDe(id)).toBe(0);

  // Controle positivo: com 1.500 caracteres, o MESMO formulário grava (o teto é inclusivo).
  await campoTexto(page).fill(longo.slice(0, -1));
  await botao(page).click();
  await expect(page.getByRole("heading", { level: 2, name: "Retorno enviado" })).toBeVisible();
  expect(await contarDe(id)).toBe(1);
});

test("nada escolhido e nada escrito: resumo de erros com foco e um link por campo; nada gravado", async ({
  page,
}) => {
  const id = await novoEstudante(page, "enviar-resumo");
  await abrir(page);
  await botao(page).click();
  const resumo = page.locator('[data-slot="resumo-de-erros"]');
  await expect(resumo.getByRole("alert")).toContainText("Corrija 3 campos antes de enviar.");
  await expect(resumo).toBeFocused();
  await expect(resumo.getByRole("link")).toHaveCount(3);
  await expect(page.getByText(mensagemDeCampo("tipo", "vazio"))).toBeVisible();
  await expect(page.getByText(mensagemDeCampo("alvo", "vazio"))).toBeVisible();
  await expect(page.getByText(mensagemDeCampo("texto", "vazio"))).toBeVisible();
  expect(await contarDe(id)).toBe(0);
  await resumo.getByRole("link", { name: "O que você quer dizer" }).click();
  await expect(campoTexto(page)).toBeFocused();
  expect(new URL(page.url()).search).toBe("");

  // Controle positivo: preenchido, o mesmo formulário envia.
  await escolher(page, "Correção", "Uma ficha");
  await campoTexto(page).fill(textoDe("resumo"));
  await botao(page).click();
  await expect(page.getByRole("heading", { level: 2, name: "Retorno enviado" })).toBeVisible();
  expect(await contarDe(id)).toBe(1);
});

// Plano 06-46.1, D3: no estado de erros o `next dev` mostrava "2 Issues": dois `console.error` de aninhamento inválido de HTML ("<ul> cannot be a
// descendant of <p>", erro de hidratação), porque a lista de links do resumo ficava dentro do `<p>` do StatusMessage. É defeito real, não aviso de
// desenvolvimento. O teste escuta o console durante o percurso até o resumo de erros e exige zero erro de console e nenhum <ul> dentro de <p>.
test("o resumo de erros não aninha lista em parágrafo e não gera erro de console", async ({
  page,
}) => {
  const erros: string[] = [];
  page.on("console", (m) => {
    if (m.type() === "error") erros.push(m.text().slice(0, 200));
  });
  page.on("pageerror", (e) => erros.push(e.message.slice(0, 200)));
  await novoEstudante(page, "enviar-resumo-console");
  await abrir(page);
  await botao(page).click();
  const resumo = page.locator('[data-slot="resumo-de-erros"]');
  await expect(resumo.getByRole("link")).toHaveCount(3);
  // Controle positivo: o resumo existe e tem a lista; só ela não pode estar dentro de um parágrafo.
  await expect(resumo.locator("ul")).toHaveCount(1);
  await expect(resumo.locator("p ul")).toHaveCount(0);
  await page.waitForTimeout(1000);
  expect(erros).toEqual([]);
});

test("conexao que cai no envio: o formulario fica, o texto fica, aviso de falha; religada, o MESMO formulario grava (06-47)", async ({
  page,
}) => {
  const id = await novoEstudante(page, "enviar-rede");
  await abrir(page);
  await escolher(page, "Ajuste", "O site");
  const texto = textoDe("rede");
  await campoTexto(page).fill(texto);
  await campoReferencia(page).fill(marcador("refrede"));

  // O POST da Server Action nunca chega ao servidor: a rejeicao nao pode subir a fronteira de erro e desmontar o formulario.
  await page.route(`**${PAGINA}`, (rota) =>
    rota.request().method() === "POST" ? rota.abort("failed") : rota.continue(),
  );
  await botao(page).click();
  await expect(
    page.getByRole("alert").filter({ hasText: semPalavra(MENSAGENS_DO_ENVIO.falha) }),
  ).toBeVisible();
  await expect(campoTexto(page)).toHaveValue(texto);
  await expect(campoReferencia(page)).not.toHaveValue("");
  await expect(page.getByRole("radio", { name: "O site", exact: true })).toBeChecked();
  expect(await contarDe(id)).toBe(0);

  // Controle positivo: religada a rede, o mesmo formulario envia.
  await page.unroute(`**${PAGINA}`);
  await botao(page).click();
  await expect(page.getByRole("heading", { level: 2, name: "Retorno enviado" })).toBeVisible();
  expect(await contarDe(id)).toBe(1);
});
