import { randomBytes } from "node:crypto";
import { expect as esperar, type Page, test } from "@playwright/test";
import { MENSAGENS_DO_ENVIO } from "../../../src/modules/propostas-de-fonte/textos";
import { procurarNoLog } from "../../support/captura-logs";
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
import {
  conferirBancoDescartavel,
  conferirTetosDaSemente,
  limparPropostasSemeadas,
  type Semeadas,
  semearPropostas,
} from "../../support/propostas-de-fonte-e2e";

// Controle de abuso do formulário, visto da tela (plano 05-20; PROP-01; AD5-08; item do dono 2;
// T-05-56 e T-05-57). O banco já recusa a sexta pendente e a obra repetida (mig. 0055 e 0057) e o
// módulo já traduz (plano 05-09): aqui se prova que o Estudante recebe a explicação certa SEM perder
// o que escreveu, que NADA é gravado nas duas recusas e que a vaga do limite libera quando o Admin
// decide pela função real do banco, `admin.decidir_proposta_de_fonte` (o MESMO caminho da semente).
// O percurso é REAL: página, formulário, Server Action, banco descartável da execução. O que se
// digita nunca vai à URL, ao título da aba nem ao registro do servidor. Cada Estudante é novo na
// execução (o teto e a duplicata são por Estudante) e toda conferência de banco é SÓ sobre as linhas
// dele, nunca sobre totais da tabela. Só `--project=computador`: WebKit e aparelho real ficam NÃO
// EXERCIDOS. JNF_TIMEOUT_DO_TESTE encurta o prazo só para provas de RED sem esperar 2 min por teste.
const PRAZO = Number(process.env.JNF_TIMEOUT_DO_TESTE ?? 120_000);
test.describe.configure({ mode: "default", timeout: PRAZO });
const expect = esperar.configure({ timeout: PRAZO < 120_000 ? 5000 : 30000 });

const PAGINA = "/acervo/propor";
const semPalavra = (t: string) => t.replace(/^\S+\.\s+/, "");

const donos: string[] = [];
const registros: { prefixo: string; semeadas: Semeadas }[] = [];

test.afterAll(async () => {
  for (const r of registros) await limparPropostasSemeadas(r.prefixo, r.semeadas);
  // As Propostas que o próprio formulário criou: só as dos Estudantes de teste desta execução, por ID de dono.
  // O mesmo padrão da semente: só o banco descartável desta execução e o teto de alvos do helper; passou do teto, aborta sem apagar.
  conferirBancoDescartavel(process.env.DATABASE_URL_OWNER);
  for (const id of donos) {
    const alvos = await contar(
      "select count(*) as n from privado.proposta_de_fonte where estudante_id = $1",
      [id],
    );
    conferirTetosDaSemente(alvos, 0);
    await escrever("delete from privado.proposta_de_fonte where estudante_id = $1", [id]);
  }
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

/** A sessão de um Admin de teste com segundo fator, colhida da própria semente (a recusada pede
 * decisão, e é a decisão que cria a sessão): o Estudante da colheita só existe no banco, sem
 * navegador, e as linhas dele entram no registro pela limpeza por ID. */
async function colherSessaoDeAdmin(): Promise<string> {
  const email = emailDeTeste("limite-colheita");
  await convidarParaTeste(email);
  const prefixo = `Colheita ${randomBytes(4).toString("hex")}`;
  const semeadas = await semearPropostas({
    estudanteId: await idDoUsuario(email),
    prefixo,
    pendentes: 0,
    aprovadas: 0,
    recusadas: 1,
  });
  registros.push({ prefixo, semeadas });
  if (semeadas.sessaoAdmin === null) throw new Error("A semente não devolveu a sessão do Admin.");
  return semeadas.sessaoAdmin;
}

/** Decide UMA Proposta PELA FUNÇÃO REAL do banco, `admin.decidir_proposta_de_fonte`, com a sessão de
 * Admin colhida acima — o mesmo caminho da semente, nunca um update direto de situação. `recusada`
 * não cria tarefa: a decisão acompanha a Proposta na limpeza por ID. */
async function decidirPelaFuncaoReal(sessao: string, propostaId: string): Promise<void> {
  await escrever("select admin.decidir_proposta_de_fonte($1, $2, 'recusada', $3)", [
    sessao,
    propostaId,
    "Motivo de teste do Admin que libera a vaga do limite.",
  ]);
}

const marcador = (rotulo: string) => `${rotulo}${randomBytes(6).toString("hex")}`;
const campo = (page: Page, nome: string) => page.getByLabel(nome, { exact: true });
const botao = (page: Page) => page.getByRole("button", { name: "Enviar proposta", exact: true });
// As três contagens são SEMPRE do Estudante de teste desta execução, nunca totais da tabela.
const contarDe = (id: string) =>
  contar("select count(*) as n from privado.proposta_de_fonte where estudante_id = $1", [id]);
const pendentesDe = (id: string) =>
  contar(
    `select count(*) as n from privado.proposta_de_fonte p
       where p.estudante_id = $1
         and not exists (select 1 from admin.decisao_de_proposta_de_fonte d where d.proposta_id = p.id)`,
    [id],
  );
const decididasDe = (id: string) =>
  contar(
    `select count(*) as n from admin.decisao_de_proposta_de_fonte d
       join privado.proposta_de_fonte p on p.id = d.proposta_id where p.estudante_id = $1`,
    [id],
  );

async function abrir(page: Page) {
  await page.goto(PAGINA);
  await esperarHidratado(botao(page));
}

async function preencher(
  page: Page,
  v: { autor?: string; titulo?: string; edicao?: string; motivo?: string },
) {
  if (v.autor !== undefined) await campo(page, "Autor").fill(v.autor);
  if (v.titulo !== undefined) await campo(page, "Título").fill(v.titulo);
  if (v.edicao !== undefined) await campo(page, "Edição").fill(v.edicao);
  if (v.motivo !== undefined) await campo(page, "Motivo").fill(v.motivo);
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
    expect(procurarNoLog(m), `log: ${m}`).toBe(false);
    expect(procurarNoLog(encodeURIComponent(m)), `log codificado: ${m}`).toBe(false);
    expect(
      urls.map((u) => decodeURIComponent(u)).some((u) => u.includes(m)),
      `url: ${m}`,
    ).toBe(false);
    expect(
      titulos.some((t) => t.includes(m)),
      `título: ${m}`,
    ).toBe(false);
  }
}

test("limite de 5 pendentes: a sexta é recusada com a mensagem fixa (com o 5), o texto fica, nada grava; a decisão do Admin libera a vaga", async ({
  page,
}) => {
  const id = await novoEstudante(page, "limite");
  const prefixo = `Limite ${randomBytes(4).toString("hex")}`;
  // O cenário é o do dono (item 2): o número do banco e o número da mensagem são o MESMO 5.
  const limite = Number(
    await lerTexto("select privado.limite_de_propostas_pendentes()::text as t"),
  );
  expect(limite).toBe(5);

  const semeadas = await semearPropostas({
    estudanteId: id,
    prefixo,
    pendentes: 5,
    aprovadas: 0,
    recusadas: 0,
  });
  registros.push({ prefixo, semeadas });
  expect(await contarDe(id)).toBe(5);
  expect(await pendentesDe(id)).toBe(5);

  // A sexta obra: recusada com o aviso fixo do limite, SEM perder o que foi escrito e SEM gravar nada.
  const urls = vigiarUrls(page);
  const v = valido("a");
  await abrir(page);
  await preencher(page, v);
  await botao(page).click();
  const aviso = page.getByRole("status").filter({ hasText: semPalavra(MENSAGENS_DO_ENVIO.limite) });
  await expect(aviso).toBeVisible();
  await expect(aviso).toContainText("5 Propostas pendentes");
  await expect(aviso.getByRole("link", { name: "Ver minhas propostas" })).toBeVisible();
  const escritos: Record<string, string> = {
    Autor: v.autor,
    Título: v.titulo,
    Edição: v.edicao,
    Motivo: v.motivo,
  };
  for (const [nome, valor] of Object.entries(escritos)) {
    await expect(campo(page, nome)).toHaveValue(valor);
  }
  await expect(botao(page)).toBeEnabled();
  expect(await contarDe(id)).toBe(5);
  expect(await pendentesDe(id)).toBe(5);

  // Uma das cinco é decidida PELA FUNÇÃO REAL: sobra uma vaga e o MESMO envio passa.
  const primeira = semeadas.pendentes[0];
  if (!primeira) throw new Error("A semente não devolveu as cinco pendentes.");
  await decidirPelaFuncaoReal(await colherSessaoDeAdmin(), primeira.id);
  expect(await pendentesDe(id)).toBe(4);

  await botao(page).click();
  await expect(page.getByRole("heading", { level: 2, name: "Proposta enviada" })).toBeVisible();
  await expect(page.getByText(semPalavra(MENSAGENS_DO_ENVIO.enviada))).toBeVisible();
  // 6 linhas do Estudante: 5 pendentes (a vaga liberada foi usada) e 1 decidida.
  expect(await contarDe(id)).toBe(6);
  expect(await pendentesDe(id)).toBe(5);
  expect(await decididasDe(id)).toBe(1);

  // Nada do que se digitou foi à URL, ao título da aba nem ao registro do servidor.
  semMarcadores(urls, [await page.title()], [v.autor, v.titulo, v.edicao, v.motivo]);
});

test("obra repetida: a mesma obra com outra caixa e espaços é recusada para quem já a propôs, o texto fica, nada grava; outro Estudante pode propô-la", async ({
  page,
  browser,
}) => {
  const id = await novoEstudante(page, "duplicata");
  const urls = vigiarUrls(page);

  // A obra A, enviada uma vez.
  const v = valido("b");
  await abrir(page);
  await preencher(page, v);
  await botao(page).click();
  await expect(page.getByRole("heading", { level: 2, name: "Proposta enviada" })).toBeVisible();
  expect(await contarDe(id)).toBe(1);

  // A MESMA obra de novo, com outra caixa e espaços a mais no autor e no título: o banco normaliza
  // (caixa e espaço colapsado) e reconhece a repetição. Recusada com o aviso fixo, o texto fica e
  // nada é gravado.
  await page.getByRole("button", { name: "Propor outra" }).click();
  await expect(campo(page, "Autor")).toHaveValue("");
  const repetida = {
    autor: `  ${v.autor.toUpperCase()} `,
    titulo: `${v.titulo.toUpperCase()}  `,
    edicao: marcador("edicaorepetida"),
    motivo: v.motivo,
  };
  await preencher(page, repetida);
  await botao(page).click();
  const dup = page
    .getByRole("status")
    .filter({ hasText: semPalavra(MENSAGENS_DO_ENVIO.duplicada) });
  await expect(dup).toBeVisible();
  await expect(dup.getByRole("link", { name: "Ver minhas propostas" })).toBeVisible();
  const escritos: Record<string, string> = {
    Autor: repetida.autor,
    Título: repetida.titulo,
    Edição: repetida.edicao,
    Motivo: repetida.motivo,
  };
  for (const [nome, valor] of Object.entries(escritos)) {
    await expect(campo(page, nome)).toHaveValue(valor);
  }
  await expect(botao(page)).toBeEnabled();
  expect(await contarDe(id)).toBe(1);

  // Um SEGUNDO Estudante, em OUTRA sessão, propõe a MESMA obra e é aceito.
  const segundo = await browser.newContext();
  try {
    const p2 = await segundo.newPage();
    const id2 = await novoEstudante(p2, "duplicata-par");
    await abrir(p2);
    await preencher(p2, v);
    await botao(p2).click();
    await expect(p2.getByRole("heading", { level: 2, name: "Proposta enviada" })).toBeVisible();
    expect(await contarDe(id2)).toBe(1);
  } finally {
    await segundo.close();
  }

  semMarcadores(urls, [await page.title()], [v.autor, v.titulo, v.edicao, v.motivo]);
});
