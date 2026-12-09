import { randomBytes } from "node:crypto";
import { expect as esperar, type Page, test } from "@playwright/test";
import { MENSAGENS_DO_ENVIO } from "../../../src/modules/retornos/textos";
import { procurarNoLogEmQualquerForma, vazaEm } from "../../support/captura-logs";
import { esperarHidratado } from "../../support/hidratacao";
import {
  contar,
  convidarParaTeste,
  emailDeTeste,
  entrarPorLink,
  escrever,
  idDoUsuario,
  lerTexto,
} from "../../support/login-e2e";
import { conferirBancoDescartavel } from "../../support/propostas-de-fonte-e2e";
import {
  decidirParaTeste,
  limparRetornosPorPrefixo,
  type RetornosSemeados,
  semearRetornos,
} from "../../support/retornos-e2e";

// Controle de abuso do Retorno, visto da tela (plano 06-23; RET-03; AD6-04, AD6-05; T-06-38; molde: limite-e-duplicata.spec.ts da
// Proposta). O banco já recusa a sexta pendente (mig. 0060) e o retorno repetido (mig. 0058) e o módulo já traduz (plano 06-08): aqui
// se prova que o Estudante recebe a explicação certa SEM perder o que escreveu, que NADA é gravado nas duas recusas e que a vaga do
// limite libera quando o Admin decide pela função real do banco, `admin.decidir_retorno` — o MESMO caminho da semente, aqui por
// `decidirParaTeste`. O percurso é REAL: página, formulário, Server Action, banco descartável da execução. O que se digita nunca vai
// à URL, ao título da aba nem ao registro do servidor; o aviso da recusa é o texto FIXO, nunca o eco do que foi escrito. Cada
// Estudante é novo na execução (o teto e a duplicata são por Estudante) e toda conferência de banco é SÓ sobre as linhas dele, nunca
// sobre totais da tabela. A limpeza é por prefixo: a semente apaga o que registrou, por ID (`limparRetornosPorPrefixo`), e o que o
// formulário criou vai por Estudante e prefixo (as decisões caem em cascata). Só `--project=computador`: WebKit e aparelho real
// ficam NÃO EXERCIDOS.
test.describe.configure({ mode: "default", timeout: 120_000 });
const expect = esperar.configure({ timeout: 30000 });

const PAGINA = "/retornos/enviar";
const semPalavra = (t: string) => t.replace(/^\S+\.\s+/, "");

const registros: { prefixo: string; semeados: RetornosSemeados }[] = [];
/** O que o FORMULÁRIO pode criar nesta execução, por dono e prefixo: o texto leva o prefixo e as decisões caem em cascata. */
const criados: { dono: string; prefixo: string }[] = [];

test.afterAll(async () => {
  for (const r of registros) await limparRetornosPorPrefixo(r.prefixo, r.semeados);
  conferirBancoDescartavel(process.env.DATABASE_URL_OWNER);
  for (const c of criados) {
    await escrever("delete from privado.retorno where estudante_id = $1 and texto like $2", [
      c.dono,
      `${c.prefixo}%`,
    ]);
  }
});

/** Um Estudante de teste novo, já logado; o id dele entra na limpeza do que o formulário vier a criar. */
async function novoEstudante(page: Page, apelido: string): Promise<string> {
  const email = emailDeTeste(apelido);
  await convidarParaTeste(email);
  await entrarPorLink(page, email);
  return idDoUsuario(email);
}

const marcador = (rotulo: string) => `${rotulo}${randomBytes(6).toString("hex")}`;
const botao = (page: Page) => page.getByRole("button", { name: "Enviar retorno", exact: true });
const campoTexto = (page: Page) => page.getByLabel("O que você quer dizer", { exact: true });
const campoReferencia = (page: Page) => page.getByLabel("Referência (opcional)", { exact: true });
// As três contagens são SEMPRE do Estudante de teste desta execução, nunca totais da tabela.
const contarDe = (id: string) =>
  contar("select count(*) as n from privado.retorno where estudante_id = $1", [id]);
const pendentesDe = (id: string) =>
  contar(
    `select count(*) as n from privado.retorno r
       where r.estudante_id = $1
         and not exists (select 1 from admin.decisao_de_retorno d where d.retorno_id = r.id)`,
    [id],
  );
const decididasDe = (id: string) =>
  contar(
    `select count(*) as n from admin.decisao_de_retorno d
       join privado.retorno r on r.id = d.retorno_id where r.estudante_id = $1`,
    [id],
  );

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

test("limite de 5 pendentes: o sexto é recusado com o aviso fixo (com o 5) e o link para /retornos, o texto fica, nada grava; a decisão do Admin libera a vaga", async ({
  page,
}) => {
  const id = await novoEstudante(page, "limite");
  const prefixo = `Limite ${randomBytes(4).toString("hex")}`;
  // O cenário é o do dono (item 4): o número do banco e o número do aviso são o MESMO 5.
  const limite = Number(await lerTexto("select privado.limite_de_retornos_pendentes()::text as t"));
  expect(limite).toBe(5);

  const semeados = await semearRetornos(prefixo, id, { pendentes: 5, acatados: 0, recusados: 0 });
  registros.push({ prefixo, semeados });
  criados.push({ dono: id, prefixo });
  expect(await contarDe(id)).toBe(5);
  expect(await pendentesDe(id)).toBe(5);

  // O sexto retorno: recusado com o aviso fixo do limite, SEM perder o que foi escrito e SEM gravar nada.
  const urls = vigiarUrls(page);
  const texto = `${prefixo} ${marcador("sexto")}: um ajuste que não cabe, o teto de pendentes já foi atingido.`;
  const referencia = marcador("refsexto");
  await abrir(page);
  await escolher(page, "Ajuste", "O site");
  await campoTexto(page).fill(texto);
  await campoReferencia(page).fill(referencia);
  await botao(page).click();
  const aviso = page.getByRole("status").filter({ hasText: semPalavra(MENSAGENS_DO_ENVIO.limite) });
  await expect(aviso).toBeVisible();
  const telaRecusada = (await aviso.textContent()) ?? "";
  await expect(aviso).toContainText("5 retornos pendentes");
  await expect(aviso.getByRole("link", { name: "Ver meus retornos" })).toHaveAttribute(
    "href",
    "/retornos",
  );
  await expect(campoTexto(page)).toHaveValue(texto);
  await expect(campoReferencia(page)).toHaveValue(referencia);
  await expect(page.getByRole("radio", { name: "Ajuste", exact: true })).toBeChecked();
  await expect(page.getByRole("radio", { name: "O site", exact: true })).toBeChecked();
  await expect(botao(page)).toBeEnabled();
  expect(await contarDe(id)).toBe(5);
  expect(await pendentesDe(id)).toBe(5);

  // Uma das cinco é decidida PELA FUNÇÃO REAL (`admin.decidir_retorno`, via `decidirParaTeste`): sobra uma vaga e o MESMO envio passa.
  const primeira = semeados.pendentes[0];
  if (!primeira) throw new Error("A semente não devolveu as cinco pendentes.");
  await decidirParaTeste(
    primeira.id,
    "recusado",
    "Motivo de teste do Admin que libera a vaga do limite.",
  );
  expect(await pendentesDe(id)).toBe(4);

  await botao(page).click();
  await expect(page.getByRole("heading", { level: 2, name: "Retorno enviado" })).toBeVisible();
  await expect(page.getByText(semPalavra(MENSAGENS_DO_ENVIO.enviado))).toBeVisible();
  await expect(page.getByRole("link", { name: "Ver meus retornos" })).toHaveAttribute(
    "href",
    "/retornos",
  );
  await expect(page.locator("form")).toHaveCount(0);
  // 6 linhas do Estudante: 5 pendentes (a vaga liberada foi usada) e 1 decidida.
  expect(await contarDe(id)).toBe(6);
  expect(await pendentesDe(id)).toBe(5);
  expect(await decididasDe(id)).toBe(1);

  // Nada do que se digitou foi à URL, ao título da aba nem ao registro do servidor; o aviso é o texto fixo, sem eco.
  for (const m of [texto, referencia]) {
    expect(procurarNoLogEmQualquerForma(m), `log: ${m}`).toBe(false);
    expect(vazaEm(urls.join("\n"), m), `url: ${m}`).toBe(false);
    expect(vazaEm(await page.title(), m), `título: ${m}`).toBe(false);
    expect(vazaEm(telaRecusada, m), `tela: ${m}`).toBe(false);
  }
  expect(new URL(page.url()).search).toBe("");
});

test("retorno repetido: o mesmo texto (outra caixa e espaços) no mesmo tipo e alvo é recusado, o texto fica, nada grava; outro Estudante pode enviá-lo", async ({
  page,
  browser,
}) => {
  const id = await novoEstudante(page, "repetido");
  const prefixo = `Repetido ${randomBytes(4).toString("hex")}`;
  const semeados = await semearRetornos(prefixo, id, { pendentes: 1, acatados: 0, recusados: 0 });
  registros.push({ prefixo, semeados });
  criados.push({ dono: id, prefixo });
  const pendente = semeados.pendentes[0];
  if (!pendente) throw new Error("A semente não devolveu a pendente.");
  expect(await contarDe(id)).toBe(1);
  expect(await pendentesDe(id)).toBe(1);

  // O MESMO texto de novo, com outra caixa e espaços a mais (e outra referência: ela não entra na chave de duplicata): o banco
  // normaliza (caixa e espaço colapsado, como a Proposta) e reconhece a repetição. Recusado com o aviso fixo, o texto fica e
  // nada é gravado.
  const urls = vigiarUrls(page);
  const repetido = `  ${pendente.texto.toUpperCase()}  `;
  const referencia = marcador("refrepetida");
  await abrir(page);
  await escolher(page, "Ajuste", "O site");
  await campoTexto(page).fill(repetido);
  await campoReferencia(page).fill(referencia);
  await botao(page).click();
  const dup = page.getByRole("status").filter({ hasText: semPalavra(MENSAGENS_DO_ENVIO.repetido) });
  await expect(dup).toBeVisible();
  const telaRecusada = (await dup.textContent()) ?? "";
  await expect(dup.getByRole("link", { name: "Ver meus retornos" })).toHaveAttribute(
    "href",
    "/retornos",
  );
  await expect(campoTexto(page)).toHaveValue(repetido);
  await expect(campoReferencia(page)).toHaveValue(referencia);
  await expect(page.getByRole("radio", { name: "Ajuste", exact: true })).toBeChecked();
  await expect(page.getByRole("radio", { name: "O site", exact: true })).toBeChecked();
  await expect(botao(page)).toBeEnabled();
  expect(await contarDe(id)).toBe(1);
  expect(await pendentesDe(id)).toBe(1);

  // Um SEGUNDO Estudante, em OUTRA sessão, envia o MESMO texto (caixa original) e é aceito: a duplicata é por Estudante.
  const segundo = await browser.newContext();
  try {
    const p2 = await segundo.newPage();
    const id2 = await novoEstudante(p2, "repetido-par");
    criados.push({ dono: id2, prefixo });
    await abrir(p2);
    await escolher(p2, "Ajuste", "O site");
    await campoTexto(p2).fill(pendente.texto);
    await botao(p2).click();
    await expect(p2.getByRole("heading", { level: 2, name: "Retorno enviado" })).toBeVisible();
    expect(await contarDe(id2)).toBe(1);
    expect(await pendentesDe(id2)).toBe(1);
  } finally {
    await segundo.close();
  }

  // TODOS os campos do que foi recusado (o repetido) e o texto original, em toda superfície observada.
  for (const m of [repetido.trim(), pendente.texto, referencia]) {
    expect(procurarNoLogEmQualquerForma(m), `log: ${m}`).toBe(false);
    expect(vazaEm(urls.join("\n"), m), `url: ${m}`).toBe(false);
    expect(vazaEm(await page.title(), m), `título: ${m}`).toBe(false);
    expect(vazaEm(telaRecusada, m), `tela: ${m}`).toBe(false);
  }
  expect(new URL(page.url()).search).toBe("");
});
