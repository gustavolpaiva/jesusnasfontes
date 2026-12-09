import { randomBytes } from "node:crypto";
import { mkdirSync } from "node:fs";
import { expect as esperar, type Page, test } from "@playwright/test";
import { LIMITES } from "../../../src/modules/propostas-de-fonte/campos";
import {
  AVISO_DE_LEITURA,
  FAIXA_DE_ORIGEM,
  MENSAGENS_DO_ENVIO,
  mensagemDeCampo,
  TEXTO_DE_ORIENTACAO_PROVISORIO,
} from "../../../src/modules/propostas-de-fonte/textos";
import { procurarNoLog, procurarNoLogEmQualquerForma, vazaEm } from "../../support/captura-logs";
import { esperarHidratado } from "../../support/hidratacao";
import {
  contar,
  convidarParaTeste,
  emailDeTeste,
  entrarPorLink,
  idDoUsuario,
  lerTexto,
} from "../../support/login-e2e";
import {
  conferirBancoDescartavel,
  limparPropostasRegistradas,
  limparPropostasSemeadas,
  type PropostasRegistradas,
  registrarPropostasDoDono,
  type Semeadas,
  semearPropostas,
} from "../../support/propostas-de-fonte-e2e";

// Envio da Proposta de fonte pelo Estudante (plano 05-15; TRACER 1/3 (b); PROP-01, PROP-02; AD5-05, AD5-10; T-05-42 a T-05-44).
// O percurso é REAL: página, formulário, Server Action, banco descartável da execução. O que se digita nunca vai à URL, ao título da aba
// nem ao registro do servidor; não há campo de arquivo; a Proposta fica `pendente`, do Estudante, com os textos digitados.
// Cada teste usa o SEU Estudante (o teto de pendentes é por Estudante) e afirma só sobre as Propostas dele.
// Só `--project=computador`: WebKit e aparelho real ficam NÃO EXERCIDOS.
// JNF_TIMEOUT_DO_TESTE encurta o prazo só para provar o RED sem esperar 2 min por teste.
const PRAZO = Number(process.env.JNF_TIMEOUT_DO_TESTE ?? 120_000);
test.describe.configure({ mode: "default", timeout: PRAZO });
const expect = esperar.configure({ timeout: PRAZO < 120_000 ? 5000 : 30000 });

const PAGINA = "/acervo/propor";
const semPalavra = (t: string) => t.replace(/^\S+\.\s+/, "");

const donos: string[] = [];
const registros: { prefixo: string; semeadas: Semeadas }[] = [];

// Propostas que o formulário criou: o teste as afirma por `registrarCriadas` (conta exata + IDs). A limpeza apaga só esses IDs; uma a mais, aborta.
const registro: PropostasRegistradas = new Map();
const registrarCriadas = (id: string, n: number, semeadas: readonly string[] = []) =>
  registrarPropostasDoDono(registro, id, n, semeadas, 0);

test.afterAll(async () => {
  for (const r of registros) await limparPropostasSemeadas(r.prefixo, r.semeadas);
  conferirBancoDescartavel(process.env.DATABASE_URL_OWNER);
  await limparPropostasRegistradas(registro, donos);
});

/** Um Estudante de teste novo, já logado numa página nova; o id dele entra na limpeza. */
async function novoEstudante(page: Page, apelido: string): Promise<string> {
  const email = emailDeTeste(apelido);
  await convidarParaTeste(email);
  await entrarPorLink(page, email);
  const id = await idDoUsuario(email);
  donos.push(id);
  return id;
}

const marcador = (rotulo: string) => `${rotulo}${randomBytes(6).toString("hex")}`;
const campo = (page: Page, nome: string) => page.getByLabel(nome, { exact: true });
const botao = (page: Page) => page.getByRole("button", { name: "Enviar proposta", exact: true });
const contarDe = (id: string) =>
  contar("select count(*) as n from privado.proposta_de_fonte where estudante_id = $1", [id]);

async function abrir(page: Page, url = PAGINA) {
  await page.goto(url);
  await esperarHidratado(botao(page));
}

async function preencher(
  page: Page,
  v: { autor?: string; titulo?: string; edicao?: string; motivo?: string; endereco?: string },
) {
  if (v.autor !== undefined) await campo(page, "Autor").fill(v.autor);
  if (v.titulo !== undefined) await campo(page, "Título").fill(v.titulo);
  if (v.edicao !== undefined) await campo(page, "Edição").fill(v.edicao);
  if (v.motivo !== undefined) await campo(page, "Motivo").fill(v.motivo);
  if (v.endereco !== undefined) await campo(page, "Endereço (opcional)").fill(v.endereco);
}

const valido = (rotulo: string) => ({
  autor: marcador(`autor${rotulo}`),
  titulo: marcador(`titulo${rotulo}`),
  edicao: marcador(`edicao${rotulo}`),
  motivo: marcador(`motivo${rotulo}`),
});

function vigiarUrls(page: Page): string[] {
  const urls: string[] = [];
  page.on("request", (r) => urls.push(r.url()));
  page.on("framenavigated", (f) => urls.push(f.url()));
  return urls;
}

function semMarcadores(urls: string[], titulos: string[], marcas: string[]) {
  for (const m of marcas) {
    // Em QUALQUER forma (caixa trocada, codificada, normalizada), em log, URL e título; o controle positivo está no teste do instrumento.
    expect(procurarNoLogEmQualquerForma(m), `log: ${m}`).toBe(false);
    expect(vazaEm(urls.join("\n"), m), `url: ${m}`).toBe(false);
    expect(vazaEm(titulos.join("\n"), m), `título: ${m}`).toBe(false);
  }
}

test("sem sessão leva à entrada; com sessão a tela existe, sem campo de arquivo", async ({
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

  await novoEstudante(page, "propor-tela");
  await abrir(page);
  await expect(page.getByRole("heading", { level: 1, name: "Propor uma Fonte" })).toBeVisible();
  await expect(page.getByText(TEXTO_DE_ORIENTACAO_PROVISORIO)).toBeVisible();
  await expect(page.getByText(semPalavra(AVISO_DE_LEITURA))).toBeVisible();
  for (const nome of ["Autor", "Título", "Edição", "Motivo", "Endereço (opcional)"]) {
    await expect(campo(page, nome)).toBeVisible();
  }
  // PROP-02: nenhum campo de arquivo, nenhuma zona de soltar; o endereço é texto (nunca `type=url`).
  await expect(page.locator('input[type="file"]')).toHaveCount(0);
  await expect(page.locator('[class*="dropzone"], [data-dropzone], [ondrop]')).toHaveCount(0);
  await expect(campo(page, "Endereço (opcional)")).toHaveAttribute("type", "text");
  await expect(page.locator("form")).toHaveAttribute("method", /post/i);
  // Sem a origem, nenhuma faixa; o link de volta existe.
  await expect(page.getByText(semPalavra(FAIXA_DE_ORIGEM))).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Minhas propostas" })).toHaveAttribute(
    "href",
    "/acervo/propostas",
  );
});

test("o Estudante propõe: a Proposta fica pendente, dele, com os textos digitados, e nada vai à URL", async ({
  page,
}) => {
  const id = await novoEstudante(page, "propor-feliz");
  const urls = vigiarUrls(page);
  const v = { ...valido("a"), endereco: `https://exemplo.invalid/${marcador("end")}` };
  expect(await contarDe(id)).toBe(0);

  await abrir(page);
  await preencher(page, v);
  await botao(page).click();

  await expect(page.getByRole("heading", { level: 2, name: "Proposta enviada" })).toBeVisible();
  await expect(page.getByText(semPalavra(MENSAGENS_DO_ENVIO.enviada))).toBeVisible();
  await expect(page.getByRole("link", { name: "Ver minhas propostas" })).toHaveAttribute(
    "href",
    "/acervo/propostas",
  );
  // O formulário saiu e os campos foram limpos (nada do texto fica na tela).
  await expect(page.locator("form")).toHaveCount(0);
  await expect(page.getByText(v.motivo)).toHaveCount(0);

  // O banco: UMA Proposta deste Estudante, pendente, com os textos exatos e origem `formulario`.
  await registrarCriadas(id, 1);
  const lido = (coluna: string) =>
    lerTexto(`select ${coluna} as t from privado.proposta_de_fonte where estudante_id = $1`, [id]);
  expect(await lido("autor")).toBe(v.autor);
  expect(await lido("titulo")).toBe(v.titulo);
  expect(await lido("edicao")).toBe(v.edicao);
  expect(await lido("motivo")).toBe(v.motivo);
  expect(await lido("endereco")).toBe(v.endereco);
  expect(await lido("origem")).toBe("formulario");
  expect(
    await contar(
      `select count(*) as n from admin.decisao_de_proposta_de_fonte d
         join privado.proposta_de_fonte p on p.id = d.proposta_id where p.estudante_id = $1`,
      [id],
    ),
  ).toBe(0);

  // Nada digitado na URL, no título da aba nem no registro do servidor (e o link leva à lista, que a mostra pendente).
  semMarcadores(urls, [await page.title()], [v.autor, v.titulo, v.edicao, v.motivo, v.endereco]);
  expect(new URL(page.url()).search).toBe("");
  expect(urls.length).toBeGreaterThan(3);
  await page.getByRole("link", { name: "Ver minhas propostas" }).click();
  await expect(page).toHaveURL(/\/acervo\/propostas$/);
  await expect(page.getByText(v.titulo)).toBeVisible();
});

test("o instrumento enxerga o que não deve: um texto numa URL APARECE no registro (controle positivo)", async ({
  page,
}) => {
  await novoEstudante(page, "propor-controle");
  const m = marcador("controleurl");
  await page.goto(`${PAGINA}?controle=${m}`);
  await expect.poll(() => procurarNoLog(m)).toBe(true);
  // O detector que vale nos outros testes enxerga o mesmo controle com a caixa trocada, e não acusa o que não está no registro.
  expect(procurarNoLogEmQualquerForma(m.toUpperCase())).toBe(true);
  expect(procurarNoLogEmQualquerForma(`${m}zzzz`)).toBe(false);
  expect(vazaEm(`GET ${PAGINA}?controle=${m.toUpperCase()}`, m)).toBe(true);
});

test("campo obrigatório vazio: erro do campo, o resto preservado, nada gravado; completo, grava", async ({
  page,
}) => {
  const id = await novoEstudante(page, "propor-vazio");
  const v = valido("b");
  await abrir(page);
  await preencher(page, { autor: v.autor, titulo: v.titulo, edicao: v.edicao });
  await botao(page).click();

  const erro = mensagemDeCampo("motivo", "vazio");
  await expect(page.getByText(erro)).toBeVisible();
  await expect(campo(page, "Motivo")).toHaveAttribute("aria-invalid", "true");
  expect(await campo(page, "Motivo").getAttribute("aria-describedby")).toContain("erro");
  await expect(campo(page, "Motivo")).toBeFocused();
  // Preservado.
  await expect(campo(page, "Autor")).toHaveValue(v.autor);
  await expect(campo(page, "Título")).toHaveValue(v.titulo);
  await expect(campo(page, "Edição")).toHaveValue(v.edicao);
  expect(await contarDe(id)).toBe(0);

  // Controle positivo: com o motivo, o MESMO formulário grava, e o erro some.
  await campo(page, "Motivo").fill(v.motivo);
  await botao(page).click();
  await expect(page.getByRole("heading", { level: 2, name: "Proposta enviada" })).toBeVisible();
  await registrarCriadas(id, 1);
});

test("vários campos vazios: resumo de erros com o foco, um link por campo, nada gravado", async ({
  page,
}) => {
  const id = await novoEstudante(page, "propor-resumo");
  await abrir(page);
  await botao(page).click();
  const resumo = page.locator('[data-slot="resumo-de-erros"]');
  await expect(resumo.getByRole("alert")).toContainText("Corrija 4 campos antes de enviar.");
  await expect(resumo).toBeFocused();
  await expect(resumo.getByRole("link")).toHaveCount(4);
  for (const nome of ["Autor", "Título", "Edição", "Motivo"]) {
    await expect(campo(page, nome)).toHaveAttribute("aria-invalid", "true");
  }
  await expect(campo(page, "Endereço (opcional)")).not.toHaveAttribute("aria-invalid", "true");
  expect(await contarDe(id)).toBe(0);
  // O link leva o foco ao campo, sem pôr nada na URL.
  await resumo.getByRole("link", { name: "Título" }).click();
  await expect(campo(page, "Título")).toBeFocused();
  expect(new URL(page.url()).search).toBe("");
});

// Plano 06-46.2: mesmo defeito do formulário do retorno (06-46.1, D3). A lista de links do resumo de erros ficava dentro do `<p>` do StatusMessage:
// HTML inválido ("<ul> cannot be a descendant of <p>"), erro de hidratação no console. O teste exige zero erro de console e nenhum <ul> dentro de <p>.
test("o resumo de erros não aninha lista em parágrafo e não gera erro de console", async ({
  page,
}) => {
  const erros: string[] = [];
  page.on("console", (m) => {
    if (m.type() === "error") erros.push(m.text().slice(0, 200));
  });
  page.on("pageerror", (e) => erros.push(e.message.slice(0, 200)));
  await novoEstudante(page, "propor-resumo-console");
  await abrir(page);
  await botao(page).click();
  const resumo = page.locator('[data-slot="resumo-de-erros"]');
  await expect(resumo.getByRole("link")).toHaveCount(4);
  // Controle positivo: o resumo existe e tem a lista; só ela não pode estar dentro de um parágrafo.
  await expect(resumo.locator("ul")).toHaveCount(1);
  await expect(resumo.locator("p ul")).toHaveCount(0);
  await page.waitForTimeout(1000);
  expect(erros).toEqual([]);
});

test("recusa do servidor por campo (caractere proibido, endereço inválido): erro no campo certo, texto preservado, nada gravado", async ({
  page,
}) => {
  const id = await novoEstudante(page, "propor-invalida");
  const v = valido("c");
  await abrir(page);
  // Largura zero no autor: o navegador aceita, o servidor recusa.
  await preencher(page, { ...v, autor: `${v.autor}​` });
  await botao(page).click();
  await expect(page.getByText(mensagemDeCampo("autor", "caractere")).first()).toBeVisible();
  await expect(campo(page, "Autor")).toHaveAttribute("aria-invalid", "true");
  await expect(campo(page, "Autor")).toBeFocused();
  await expect(campo(page, "Motivo")).toHaveValue(v.motivo);
  expect(await contarDe(id)).toBe(0);

  // Endereço fora de http/https.
  await campo(page, "Autor").fill(v.autor);
  await campo(page, "Endereço (opcional)").fill("ftp://exemplo.invalid/obra");
  await botao(page).click();
  await expect(page.getByText(mensagemDeCampo("endereco", "endereco"))).toBeVisible();
  await expect(campo(page, "Endereço (opcional)")).toHaveAttribute("aria-invalid", "true");
  await expect(campo(page, "Autor")).not.toHaveAttribute("aria-invalid", "true");
  expect(await contarDe(id)).toBe(0);

  // Controle positivo: sem o endereço (opcional), grava.
  await campo(page, "Endereço (opcional)").fill("");
  await botao(page).click();
  await expect(page.getByRole("heading", { level: 2, name: "Proposta enviada" })).toBeVisible();
  await registrarCriadas(id, 1);
  expect(
    await lerTexto(
      "select coalesce(endereco, 'NULO') as t from privado.proposta_de_fonte where estudante_id = $1",
      [id],
    ),
  ).toBe("NULO");
});

test("contadores: o teto vem de LIMITES, sem maxlength em UTF-16, e o aviso aos 90% e aos 100%", async ({
  page,
}) => {
  await novoEstudante(page, "propor-contador");
  await abrir(page);
  const tetos = {
    Autor: LIMITES.autor,
    Título: LIMITES.titulo,
    Edição: LIMITES.edicao,
    Motivo: LIMITES.motivo,
    "Endereço (opcional)": LIMITES.endereco,
  };
  for (const [nome, teto] of Object.entries(tetos)) {
    // Sem `maxlength` nativo: ele conta unidades UTF-16 e divergiria do contador e do servidor (pontos de código).
    await expect(campo(page, nome)).not.toHaveAttribute("maxlength");
    expect(teto).toBeGreaterThan(0);
  }
  await campo(page, "Autor").fill("a".repeat(5));
  await expect(page.getByText(`5 de ${LIMITES.autor} caracteres`)).toBeVisible();
  // Abaixo de 90%: nenhum aviso vivo.
  await expect(page.getByRole("status").filter({ hasText: "Faltam" })).toHaveCount(0);
  await campo(page, "Autor").fill("a".repeat(Math.ceil(LIMITES.autor * 0.9)));
  await expect(
    page
      .getByRole("status")
      .filter({ hasText: `Faltam ${LIMITES.autor - Math.ceil(LIMITES.autor * 0.9)} caracteres` }),
  ).toBeVisible();
  await campo(page, "Autor").fill("a".repeat(LIMITES.autor));
  await campo(page, "Autor").fill("a".repeat(LIMITES.autor + 20));
  // A alteração que passaria do teto é rejeitada inteira: o valor anterior fica.
  await expect(campo(page, "Autor")).toHaveValue("a".repeat(LIMITES.autor));
  await expect(
    page.getByRole("status").filter({ hasText: "Limite de caracteres atingido" }),
  ).toBeVisible();
});

// 06-47.2 (mesma CLASSE do achado da referência): o servidor mede depois da NFC; o contador e a barreira da tela também.
test("autor no teto com letras decompostas (e + U+0301): conta depois da NFC, aceita inteiro; um ponto a mais depois da NFC é barrado", async ({
  page,
}) => {
  await novoEstudante(page, "propor-nfd");
  await abrir(page);
  const decomposto = "e\u0301";
  await campo(page, "Autor").fill(decomposto.repeat(LIMITES.autor));
  await expect(page.locator("#propor-autor-contador")).toHaveText(
    `${LIMITES.autor} de ${LIMITES.autor} caracteres`,
  );
  expect(await campo(page, "Autor").inputValue()).toBe(decomposto.repeat(LIMITES.autor));
  await campo(page, "Autor").fill(decomposto.repeat(LIMITES.autor + 1));
  await expect(campo(page, "Autor")).toHaveValue(decomposto.repeat(LIMITES.autor));
});

// A MESMA unidade em tudo: o servidor (`lerProposta`) conta PONTOS DE CÓDIGO (`Array.from`); o contador, o aviso de 90% e 100% e o limite
// que a tela impõe contam igual, com o mesmo `LIMITES`. Caractere suplementar vale 1 (2 em UTF-16) e emoji com tom de pele vale 2.
const SUPLEMENTAR = "\u{10400}";
const EMOJI_COM_TOM = "\u{1F44D}\u{1F3FD}";
const pontos = (t: string) => Array.from(t).length;
const CAMPOS_COM_TETO = [
  { nome: "Autor", id: "propor-autor", teto: LIMITES.autor },
  { nome: "Título", id: "propor-titulo", teto: LIMITES.titulo },
  { nome: "Edição", id: "propor-edicao", teto: LIMITES.edicao },
  { nome: "Motivo", id: "propor-motivo", teto: LIMITES.motivo },
  { nome: "Endereço (opcional)", id: "propor-endereco", teto: LIMITES.endereco },
];

test("o limite é em pontos de código nos cinco campos: contador, aviso e barreira batem, com suplementar, emoji e texto comum", async ({
  page,
}) => {
  await novoEstudante(page, "propor-pontos");
  await abrir(page);
  for (const { nome, id, teto } of CAMPOS_COM_TETO) {
    const contador = page.locator(`#${id}-contador`);
    const limite = page.getByRole("status").filter({ hasText: "Limite de caracteres atingido" });
    // Texto suplementar no teto: aceito inteiro, contador "teto de teto" (em UTF-16 seriam 2x).
    await campo(page, nome).fill(SUPLEMENTAR.repeat(teto));
    expect(pontos(await campo(page, nome).inputValue()), `${nome}: suplementar no teto`).toBe(teto);
    await expect(contador).toHaveText(`${teto} de ${teto} caracteres`);
    await expect(limite).toHaveCount(1);
    // Um acima do teto: barrado, sem cortar um par no meio (nenhum substituto solto).
    await campo(page, nome).fill(SUPLEMENTAR.repeat(teto + 1));
    const barrado = await campo(page, nome).inputValue();
    expect(pontos(barrado), `${nome}: suplementar acima do teto`).toBe(teto);
    expect(barrado).toBe(SUPLEMENTAR.repeat(teto));
    // Controle positivo: texto comum (BMP) no teto e um acima.
    await campo(page, nome).fill("a".repeat(teto));
    await expect(contador).toHaveText(`${teto} de ${teto} caracteres`);
    await campo(page, nome).fill("a".repeat(teto + 1));
    expect(pontos(await campo(page, nome).inputValue()), `${nome}: comum acima do teto`).toBe(teto);
    // Emoji com tom de pele (2 pontos de código, 4 unidades): metade do teto enche o campo; um a mais é barrado sem partir o emoji.
    const metade = Math.floor(teto / 2);
    await campo(page, nome).fill(EMOJI_COM_TOM.repeat(metade));
    await expect(contador).toHaveText(`${metade * 2} de ${teto} caracteres`);
    await campo(page, nome).fill(EMOJI_COM_TOM.repeat(metade + 1));
    const emoji = await campo(page, nome).inputValue();
    expect(pontos(emoji), `${nome}: emoji acima do teto`).toBe(metade * 2 + (teto % 2));
    expect(/\p{Surrogate}/u.test(emoji), `${nome}: substituto solto`).toBe(false);
    await campo(page, nome).fill("");
  }
});

/** Põe o cursor na posição (em unidades UTF-16, como o navegador) e insere o texto como uma colagem/digitação única. */
async function inserirEm(page: Page, nome: string, posicao: number, texto: string) {
  const el = campo(page, nome);
  await el.focus();
  await el.evaluate((n, p) => (n as HTMLInputElement).setSelectionRange(p, p), posicao);
  await page.keyboard.insertText(texto);
}

// REGRA do limite (sem inferir onde foi a edição): a alteração que faria o valor passar do teto é REJEITADA INTEIRA e o valor anterior
// permanece; a que cabe entra como veio; apagar sempre entra. Vale para digitar e colar, no começo, no meio e no fim.
test("o limite rejeita a alteração inteira que passaria do teto, nunca apaga texto já digitado e aceita o que cabe", async ({
  page,
}) => {
  await novoEstudante(page, "propor-preserva");
  await abrir(page);
  for (const { nome, id, teto } of CAMPOS_COM_TETO) {
    const rotulo = (t: string) => `${nome}: ${t}`;
    const aviso = page.locator(`#${id}-limite`);

    // O cenário da 3ª rodada do Codex: "ab" + "c"... + "Z" a 2 pontos do teto; colar "abXY" no começo (passa do teto) fica inalterado.
    const base = `ab${"c".repeat(teto - 5)}Z`;
    await campo(page, nome).fill(base);
    await expect(aviso).toHaveCount(0);
    await inserirEm(page, nome, 0, "abXY");
    await expect(campo(page, nome), rotulo("colar abXY no começo")).toHaveValue(base);
    await expect(aviso, rotulo("aviso fixo do limite")).toContainText("limite");
    // No meio e no fim, igual.
    await inserirEm(page, nome, Math.floor(base.length / 2), "abXY");
    await expect(campo(page, nome), rotulo("colar no meio")).toHaveValue(base);
    await inserirEm(page, nome, base.length, "abXY");
    await expect(campo(page, nome), rotulo("colar no fim")).toHaveValue(base);

    // O cenário da 2ª rodada: campo CHEIO terminando em Z; inserir B no começo fica inalterado (o Z continua lá).
    const cheio = `${"a".repeat(teto - 1)}Z`;
    await campo(page, nome).fill(cheio);
    await inserirEm(page, nome, 0, "B");
    await expect(campo(page, nome), rotulo("B no começo de campo cheio")).toHaveValue(cheio);
    await inserirEm(page, nome, Math.floor(teto / 2), "B".repeat(30));
    await expect(campo(page, nome), rotulo("colar longo no meio de campo cheio")).toHaveValue(
      cheio,
    );

    // Controle positivo: a colagem que CABE é aceita como veio (sem aviso), no começo, no meio e no fim.
    await campo(page, nome).fill(base);
    await expect(aviso).toHaveCount(0);
    await inserirEm(page, nome, 0, "XY");
    await expect(campo(page, nome), rotulo("cabe, começo")).toHaveValue(`XY${base}`);
    await expect(aviso).toHaveCount(0);
    await campo(page, nome).fill(base);
    const meio = Math.floor(base.length / 2);
    await inserirEm(page, nome, meio, "XY");
    await expect(campo(page, nome), rotulo("cabe, meio")).toHaveValue(
      `${base.slice(0, meio)}XY${base.slice(meio)}`,
    );
    await campo(page, nome).fill(base);
    await inserirEm(page, nome, base.length, "XY");
    await expect(campo(page, nome), rotulo("cabe, fim")).toHaveValue(`${base}XY`);

    // Campo no teto: apagar é aceito e digitar de novo também.
    await campo(page, nome).fill("a".repeat(teto));
    await campo(page, nome).press("Backspace");
    await expect(campo(page, nome), rotulo("apagar no teto")).toHaveValue("a".repeat(teto - 1));
    await page.keyboard.type("b");
    await expect(campo(page, nome), rotulo("digitar de novo")).toHaveValue(
      `${"a".repeat(teto - 1)}b`,
    );
    await page.keyboard.type("c");
    await expect(campo(page, nome), rotulo("digitar além do teto")).toHaveValue(
      `${"a".repeat(teto - 1)}b`,
    );

    // Suplementar (contagem em pontos de código): cheio + inserção suplementar é rejeitada; a que cabe entra.
    const sup = `${SUPLEMENTAR.repeat(teto - 1)}Z`;
    await campo(page, nome).fill(sup);
    await inserirEm(page, nome, 0, SUPLEMENTAR);
    await expect(campo(page, nome), rotulo("suplementar no começo")).toHaveValue(sup);
    await inserirEm(page, nome, 2 * Math.floor(teto / 2), SUPLEMENTAR.repeat(5));
    await expect(campo(page, nome), rotulo("suplementar no meio")).toHaveValue(sup);
    const supFolga = `${SUPLEMENTAR.repeat(teto - 4)}Z`;
    await campo(page, nome).fill(supFolga);
    await inserirEm(page, nome, 0, SUPLEMENTAR.repeat(10));
    await expect(campo(page, nome), rotulo("suplementar passa do teto")).toHaveValue(supFolga);
    await inserirEm(page, nome, 0, SUPLEMENTAR.repeat(3));
    await expect(campo(page, nome), rotulo("suplementar que cabe")).toHaveValue(
      `${SUPLEMENTAR.repeat(3)}${supFolga}`,
    );
    await campo(page, nome).fill("");
  }
});

test('"Propor outra" reinicia TODO o estado: nenhum aviso, erro ou contador da edição anterior sobrevive', async ({
  page,
}) => {
  const id = await novoEstudante(page, "propor-reinicio");
  await abrir(page);
  const v = valido("j");
  const aviso = page.locator("#propor-autor-limite");
  // Preenche uma Proposta válida e, DEPOIS, barra uma alteração (passa do teto): o aviso aparece e o valor fica.
  await preencher(page, v);
  await inserirEm(page, "Autor", v.autor.length, "a".repeat(LIMITES.autor + 1));
  await expect(campo(page, "Autor")).toHaveValue(v.autor);
  await expect(aviso).toBeVisible();
  // Envia e reinicia.
  await botao(page).click();
  await expect(page.getByRole("heading", { level: 2, name: "Proposta enviada" })).toBeVisible();
  await registrarCriadas(id, 1);
  await page.getByRole("button", { name: "Propor outra" }).click();
  // Tudo vazio e sem resíduo: sem aviso de limite, sem erro, contadores em zero, sem aviso de envio, botão pronto.
  for (const { nome, id: campoId, teto } of CAMPOS_COM_TETO) {
    await expect(campo(page, nome)).toHaveValue("");
    await expect(campo(page, nome)).not.toHaveAttribute("aria-invalid", "true");
    await expect(page.locator(`#${campoId}-contador`)).toHaveText(`0 de ${teto} caracteres`);
    await expect(page.locator(`#${campoId}-limite`)).toHaveCount(0);
  }
  await expect(page.getByRole("status").filter({ hasText: "Limite de caracteres" })).toHaveCount(0);
  await expect(page.locator('[data-tipo="erro"]')).toHaveCount(0);
  await expect(botao(page)).toBeEnabled();
  // Controle positivo: barrar de novo depois do reinício mostra o aviso de novo.
  await campo(page, "Autor").fill("a".repeat(LIMITES.autor));
  await campo(page, "Autor").fill("a".repeat(LIMITES.autor + 1));
  await expect(aviso).toBeVisible();
});

test("o servidor aceita o teto em pontos de código que a tela deixa digitar", async ({ page }) => {
  const id = await novoEstudante(page, "propor-teto-servidor");
  await abrir(page);
  const endereco = `https://exemplo.invalid/${"b".repeat(LIMITES.endereco - "https://exemplo.invalid/".length)}`;
  await preencher(page, {
    autor: SUPLEMENTAR.repeat(LIMITES.autor),
    titulo: SUPLEMENTAR.repeat(LIMITES.titulo),
    edicao: SUPLEMENTAR.repeat(LIMITES.edicao),
    motivo: SUPLEMENTAR.repeat(LIMITES.motivo),
    endereco,
  });
  await botao(page).click();
  await expect(page.getByRole("heading", { level: 2, name: "Proposta enviada" })).toBeVisible();
  await registrarCriadas(id, 1);
  expect(
    await lerTexto(
      "select char_length(autor)::text as t from privado.proposta_de_fonte where estudante_id = $1",
      [id],
    ),
  ).toBe(String(LIMITES.autor));
  expect(
    await lerTexto(
      "select char_length(motivo)::text as t from privado.proposta_de_fonte where estudante_id = $1",
      [id],
    ),
  ).toBe(String(LIMITES.motivo));
});

test("?origem=assistente: faixa sem a pergunta, a Proposta grava `assistente`; outro valor não tem faixa", async ({
  page,
}) => {
  const id = await novoEstudante(page, "propor-origem");
  const urls = vigiarUrls(page);

  // Controles negativos: valor desconhecido e ausência não mostram a faixa.
  for (const q of ["?origem=qualquercoisa", "?origem=ASSISTENTE", "?outro=qualquercoisa", ""]) {
    await page.goto(`${PAGINA}${q}`);
    await esperarHidratado(botao(page));
    await expect(page.getByText(semPalavra(FAIXA_DE_ORIGEM))).toHaveCount(0);
  }

  await abrir(page, `${PAGINA}?origem=assistente`);
  const faixa = page.getByRole("status").filter({ hasText: semPalavra(FAIXA_DE_ORIGEM) });
  await expect(faixa).toBeVisible();
  // A faixa é exatamente o texto fixo (nenhum texto de pergunta entra) e nenhum campo vem preenchido.
  await expect(faixa).toHaveText(`Aviso.${semPalavra(FAIXA_DE_ORIGEM)}`);
  for (const nome of ["Autor", "Título", "Edição", "Motivo", "Endereço (opcional)"]) {
    await expect(campo(page, nome)).toHaveValue("");
  }
  const v = valido("d");
  await preencher(page, v);
  await botao(page).click();
  await expect(page.getByRole("heading", { level: 2, name: "Proposta enviada" })).toBeVisible();
  await registrarCriadas(id, 1);
  expect(
    await lerTexto("select origem as t from privado.proposta_de_fonte where estudante_id = $1", [
      id,
    ]),
  ).toBe("assistente");
  semMarcadores(urls, [await page.title()], [v.autor, v.titulo, v.motivo]);
});

test("os resultados da ação: duplicada e limite mostram a mensagem fixa, mantêm o texto e o link; só então um envio válido passa", async ({
  page,
}) => {
  const id = await novoEstudante(page, "propor-resultados");
  const v = valido("e");
  await abrir(page);

  // Controle positivo do primeiro envio (ok).
  await preencher(page, v);
  await botao(page).click();
  await expect(page.getByRole("heading", { level: 2, name: "Proposta enviada" })).toBeVisible();
  await registrarCriadas(id, 1);

  // "Propor outra" volta ao formulário vazio; a MESMA obra (autor e título) é duplicada.
  await page.getByRole("button", { name: "Propor outra" }).click();
  await expect(campo(page, "Autor")).toHaveValue("");
  const outraEdicao = marcador("edicaoduplicada");
  await preencher(page, {
    autor: v.autor,
    titulo: v.titulo,
    edicao: outraEdicao,
    motivo: v.motivo,
  });
  await botao(page).click();
  const dup = page
    .getByRole("status")
    .filter({ hasText: semPalavra(MENSAGENS_DO_ENVIO.duplicada) });
  await expect(dup).toBeVisible();
  await expect(dup.getByRole("link", { name: "Ver minhas propostas" })).toHaveAttribute(
    "href",
    "/acervo/propostas",
  );
  await expect(campo(page, "Edição")).toHaveValue(outraEdicao);
  await expect(botao(page)).toBeEnabled();
  await registrarCriadas(id, 1);

  // Controle positivo da duplicada: outro título passa.
  await campo(page, "Título").fill(marcador("titulooutro"));
  await botao(page).click();
  await expect(page.getByRole("heading", { level: 2, name: "Proposta enviada" })).toBeVisible();
  await registrarCriadas(id, 2);
});

test("teto de pendentes: com o Estudante no limite o aviso aparece e nada grava; com uma vaga a menos, grava", async ({
  page,
}) => {
  const id = await novoEstudante(page, "propor-limite");
  const prefixo = `Limite ${randomBytes(4).toString("hex")}`;
  const limite = Number(
    await lerTexto("select privado.limite_de_propostas_pendentes()::text as t"),
  );
  expect(limite).toBeGreaterThan(1);

  // Controle positivo do instrumento: com `limite - 1` pendentes, um envio ainda passa.
  const quase = await semearPropostas({
    estudanteId: id,
    prefixo,
    pendentes: limite - 1,
    aprovadas: 0,
    recusadas: 0,
  });
  registros.push({ prefixo, semeadas: quase });
  const idsDaSemente = quase.pendentes.map((x) => x.id);
  await abrir(page);
  const ultimo = valido("f");
  await preencher(page, ultimo);
  await botao(page).click();
  await expect(page.getByRole("heading", { level: 2, name: "Proposta enviada" })).toBeVisible();
  await registrarCriadas(id, limite, idsDaSemente);

  // Agora no limite: o próximo é recusado com o aviso fixo, o texto fica e o botão volta.
  await page.getByRole("button", { name: "Propor outra" }).click();
  const v = valido("g");
  await preencher(page, v);
  await botao(page).click();
  const aviso = page.getByRole("status").filter({ hasText: semPalavra(MENSAGENS_DO_ENVIO.limite) });
  await expect(aviso).toBeVisible();
  await expect(aviso.getByRole("link", { name: "Ver minhas propostas" })).toBeVisible();
  await expect(campo(page, "Motivo")).toHaveValue(v.motivo);
  await expect(botao(page)).toBeEnabled();
  await registrarCriadas(id, limite, idsDaSemente);
});

test("erro de rede no envio: mensagem fixa de falha, texto preservado, botão volta; nada gravado", async ({
  page,
}) => {
  const id = await novoEstudante(page, "propor-falha");
  const v = valido("h");
  await abrir(page);
  await preencher(page, v);
  // Derruba só o POST da Server Action (o controle positivo vem logo abaixo, sem a rota).
  await page.route("**/acervo/propor", (rota) =>
    rota.request().method() === "POST" ? rota.abort("failed") : rota.continue(),
  );
  await botao(page).click();
  const erro = page.getByRole("alert").filter({ hasText: semPalavra(MENSAGENS_DO_ENVIO.falha) });
  await expect(erro).toBeVisible();
  await expect(campo(page, "Motivo")).toHaveValue(v.motivo);
  await expect(botao(page)).toBeEnabled();
  expect(await contarDe(id)).toBe(0);

  await page.unroute("**/acervo/propor");
  await botao(page).click();
  await expect(page.getByRole("heading", { level: 2, name: "Proposta enviada" })).toBeVisible();
  await registrarCriadas(id, 1);
});

test("enviar antes de hidratar não põe o texto na URL: o botão vale só depois; Enter num campo não envia", async ({
  page,
  browser,
}) => {
  const id = await novoEstudante(page, "propor-hidrata");
  const urls = vigiarUrls(page);
  const v = valido("i");
  await abrir(page);
  // Enter no campo de uma linha não envia (evita envio no meio do preenchimento).
  await preencher(page, v);
  await campo(page, "Título").press("Enter");
  await expect(page.getByRole("heading", { level: 2, name: "Proposta enviada" })).toHaveCount(0);
  expect(await contarDe(id)).toBe(0);
  expect(new URL(page.url()).search).toBe("");

  // A página como ela chega ANTES de hidratar (os pacotes de JavaScript não carregam; o HTML do servidor, sim): o botão vem desabilitado
  // e o formulário é POST, então nada vai à URL.
  const semJs = await browser.newContext({ storageState: await page.context().storageState() });
  try {
    await semJs.route("**/_next/static/**/*.js", (r) => r.abort());
    const p2 = await semJs.newPage();
    await p2.goto(PAGINA);
    await expect(botao(p2)).toBeDisabled();
    await expect(p2.locator("form")).toHaveAttribute("method", /post/i);
    expect(await contarDe(id)).toBe(0);
  } finally {
    await semJs.close();
  }
  semMarcadores(urls, [], [v.autor, v.titulo, v.motivo]);
});

test("larguras 360, 390, 768 e 1280: sem rolagem horizontal, alvos de 44 px (e capturas com CAPTURAS_05_15)", async ({
  page,
}) => {
  await novoEstudante(page, "propor-largura");
  const pasta = process.env.CAPTURAS_05_15;
  if (pasta) mkdirSync(pasta, { recursive: true });
  await abrir(page, `${PAGINA}?origem=assistente`);
  for (const largura of [360, 390, 768, 1280]) {
    await page.setViewportSize({ width: largura, height: 900 });
    const sobra = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(sobra, `rolagem horizontal em ${largura}`).toBeLessThanOrEqual(0);
    const alturas = await Promise.all([
      campo(page, "Autor").boundingBox(),
      campo(page, "Endereço (opcional)").boundingBox(),
      botao(page).boundingBox(),
      page.getByRole("link", { name: "Minhas propostas" }).boundingBox(),
    ]);
    for (const caixa of alturas) expect(caixa?.height ?? 0).toBeGreaterThanOrEqual(44);
    if (pasta)
      await page.screenshot({ path: `${pasta}/05-15-propor-${largura}.png`, fullPage: true });
  }
});
