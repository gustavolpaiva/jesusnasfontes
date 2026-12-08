import { randomBytes, randomUUID } from "node:crypto";
import { expect as esperar, type Page, test } from "@playwright/test";
import pg from "pg";
import { MENSAGENS_DO_ENVIO } from "../../../src/modules/propostas-de-fonte/textos";
import { lerLogServidor } from "../../support/captura-logs";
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

const TABELA = "privado.proposta_de_fonte";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Quantas Propostas o PRÓPRIO formulário cria nesta execução: 1 no teste do limite, 2 no da duplicata (a repetida não grava). */
const CRIADAS_ESPERADAS = 3;

type Criada = { id: string; dono: string; titulo: string };
const criadas: Criada[] = [];
const registros: { prefixo: string; semeadas: Semeadas }[] = [];

/** Apaga SÓ as Propostas registradas na criação, por ID. Antes de escrever: banco descartável, teto exato do esperado, ID bem formado e
 * leitura prévia conferindo título e dono de cada uma; qualquer divergência aborta sem escrever (a transação desfaz o resto). */
async function apagarRegistradas(
  url: string | undefined,
  registradas: Criada[],
  esperado: number,
): Promise<void> {
  conferirBancoDescartavel(url);
  if (registradas.length === 0) return;
  if (registradas.length > esperado) {
    throw new Error("Recusado: mais Propostas registradas que o esperado; nada foi apagado.");
  }
  if (registradas.some((x) => !UUID.test(x.id))) {
    throw new Error("Recusado: o registro tem ID malformado; nada foi apagado.");
  }
  const ids = registradas.map((x) => x.id);
  const c = new pg.Client({ connectionString: url });
  await c.connect();
  try {
    await c.query("begin");
    try {
      const lidas = await c.query<{ id: string; dono: string; titulo: string }>(
        `select id::text as id, estudante_id::text as dono, titulo from ${TABELA} where id = any($1::uuid[])`,
        [ids],
      );
      const diverge =
        lidas.rows.length !== registradas.length ||
        registradas.some((x) => {
          const l = lidas.rows.find((r) => r.id === x.id);
          return !l || l.dono !== x.dono || l.titulo !== x.titulo;
        });
      if (diverge) throw new Error("Recusado: o registro não bate com o banco; nada foi apagado.");
      const apagou = await c.query(`delete from ${TABELA} where id = any($1::uuid[])`, [ids]);
      if (apagou.rowCount !== registradas.length) {
        throw new Error("Recusado: o delete tocou linhas além do registro; desfeito.");
      }
      await c.query("commit");
    } catch (erro) {
      await c.query("rollback").catch(() => {});
      throw erro;
    }
  } finally {
    await c.end().catch(() => {});
  }
}

test.afterAll(async () => {
  for (const r of registros) await limparPropostasSemeadas(r.prefixo, r.semeadas);
  await apagarRegistradas(process.env.DATABASE_URL_OWNER, criadas, CRIADAS_ESPERADAS);
});

/** Registra, logo após o envio, a Proposta que o formulário criou (busca estrita por dono e título; uma só). */
async function registrarCriada(dono: string, titulo: string): Promise<void> {
  const n = await contar(
    `select count(*) as n from ${TABELA} where estudante_id = $1 and titulo = $2`,
    [dono, titulo],
  );
  expect(n, "a Proposta enviada existe, uma só").toBe(1);
  const id = await lerTexto(
    `select id::text as t from ${TABELA} where estudante_id = $1 and titulo = $2`,
    [dono, titulo],
  );
  criadas.push({ id, dono, titulo });
}

/** Um Estudante de teste novo, já logado numa página nova; o id dele entra na limpeza. */
async function novoEstudante(page: Page, apelido: string): Promise<string> {
  const email = emailDeTeste(apelido);
  await convidarParaTeste(email);
  await entrarPorLink(page, email);
  return idDoUsuario(email);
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

type Campos = Record<string, string>;
const normalizar = (t: string) =>
  t
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");

function decodificar(t: string): string {
  try {
    return decodeURIComponent(t);
  } catch {
    return t;
  }
}

/** Achados "superfície:campo:forma" de cada campo recusado em cada superfície observada. Vazio = nenhum vazamento. */
function achados(superficies: Campos, campos: Campos): string[] {
  const saida: string[] = [];
  for (const [s, bruta] of Object.entries(superficies)) {
    const texto = `${bruta}\n${decodificar(bruta)}`;
    for (const [c, v] of Object.entries(campos)) {
      if (v.length < 8) throw new Error(`campo curto demais para detectar: ${c}`);
      const cod = encodeURIComponent(v);
      if (texto.includes(v)) saida.push(`${s}:${c}:literal`);
      if (texto.toLowerCase().includes(v.toLowerCase())) saida.push(`${s}:${c}:sem-caixa`);
      if (texto.includes(cod) || texto.toLowerCase().includes(cod.toLowerCase())) {
        saida.push(`${s}:${c}:codificada`);
      }
      if (normalizar(texto).includes(normalizar(v))) saida.push(`${s}:${c}:normalizada`);
    }
  }
  return saida;
}

/** Varre o que o teste observa (registro do servidor, URLs, títulos de aba, mensagem na tela) em busca de TODOS os campos recusados. */
function varrer(urls: string[], titulos: string[], tela: string[], campos: Campos): string[] {
  expect(Object.keys(campos).length, "campos cobertos pelo detector").toBeGreaterThanOrEqual(5);
  const log = lerLogServidor();
  expect(log.length, "o registro do servidor foi lido e não está vazio").toBeGreaterThan(200);
  expect(urls.length, "o instrumento viu tráfego de verdade").toBeGreaterThan(2);
  expect(tela.length, "a mensagem da tela foi lida").toBeGreaterThan(0);
  return achados(
    { log, url: urls.join("\n"), titulo: titulos.join("\n"), tela: tela.join("\n") },
    campos,
  );
}

const enderecoDe = (rotulo: string) => `https://exemplo.invalid/${marcador(rotulo)}`;

test("o detector acusa vazamento sintético de CADA campo, com a caixa trocada, e não acusa o limpo", () => {
  const campos: Campos = {
    autor: marcador("autor"),
    titulo: marcador("titulo"),
    edicao: marcador("edicao"),
    motivo: marcador("motivo"),
    endereco: enderecoDe("end"),
    autorRepetido: marcador("autorrep"),
  };
  expect(Object.keys(campos).length).toBeGreaterThanOrEqual(5);
  const limpo = "GET /acervo/propor 200 in 12ms\n";
  expect(achados({ log: limpo }, campos)).toEqual([]);
  for (const [nome, valor] of Object.entries(campos)) {
    const variantes: [string, string][] = [
      ["literal", `erro ao gravar: ${valor}`],
      ["sem-caixa", `erro ao gravar: ${valor.toUpperCase()}`],
      ["codificada", `GET /x?q=${encodeURIComponent(valor)}`],
      ["normalizada", `erro ao gravar: ${valor.split("").join(" ")}`],
    ];
    for (const [forma, texto] of variantes) {
      for (const superficie of ["log", "url", "titulo", "tela"]) {
        const r = achados({ [superficie]: texto }, campos);
        expect(
          r.filter((a) => a.startsWith(`${superficie}:${nome}:`)).length,
          `${nome} em ${forma} na superfície ${superficie}`,
        ).toBeGreaterThan(0);
        expect(r.every((a) => a.startsWith(`${superficie}:${nome}:`))).toBe(true);
      }
    }
  }
});

test("a limpeza por ID registrado aborta sem escrever se ID, título, dono ou teto divergem, e a linha sobrevive", async ({
  page,
}) => {
  const id = await novoEstudante(page, "limpeza-controle");
  const prefixo = `Limpeza ${randomBytes(4).toString("hex")}`;
  const semeadas = await semearPropostas({
    estudanteId: id,
    prefixo,
    pendentes: 1,
    aprovadas: 0,
    recusadas: 0,
  });
  registros.push({ prefixo, semeadas });
  const p = semeadas.pendentes[0];
  if (!p) throw new Error("A semente não devolveu a pendente.");
  const certa: Criada = { id: p.id, dono: id, titulo: p.titulo };
  const url = process.env.DATABASE_URL_OWNER;
  expect(await contarDe(id)).toBe(1);

  const trocadas: [string, Criada, number][] = [
    ["ID trocado", { ...certa, id: randomUUID() }, 1],
    ["título trocado", { ...certa, titulo: `${certa.titulo} outro` }, 1],
    ["dono trocado", { ...certa, dono: randomUUID() }, 1],
    ["ID malformado", { ...certa, id: "nao-e-uuid" }, 1],
    ["acima do teto esperado", certa, 0],
  ];
  for (const [rotulo, registrada, esperado] of trocadas) {
    await expect(apagarRegistradas(url, [registrada], esperado), rotulo).rejects.toThrow(
      /Recusado/,
    );
    expect(await contarDe(id), `a linha sobrevive: ${rotulo}`).toBe(1);
  }
  // Uma registrada certa junto de outra trocada: nada é apagado, nem a certa.
  await expect(apagarRegistradas(url, [certa, { ...certa, id: randomUUID() }], 2)).rejects.toThrow(
    /Recusado/,
  );
  expect(await contarDe(id), "a certa sobrevive ao lote com divergência").toBe(1);

  // Controle positivo da limpeza: o registro certo, no teto exato, apaga a linha.
  await apagarRegistradas(url, [certa], 1);
  expect(await contarDe(id)).toBe(0);
});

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
  const v = { ...valido("a"), endereco: enderecoDe("enda") };
  await abrir(page);
  await preencher(page, v);
  await botao(page).click();
  const aviso = page.getByRole("status").filter({ hasText: semPalavra(MENSAGENS_DO_ENVIO.limite) });
  await expect(aviso).toBeVisible();
  const telaRecusada = (await aviso.textContent()) ?? "";
  await expect(aviso).toContainText("5 Propostas pendentes");
  await expect(aviso.getByRole("link", { name: "Ver minhas propostas" })).toBeVisible();
  const escritos: Record<string, string> = {
    Autor: v.autor,
    Título: v.titulo,
    Edição: v.edicao,
    Motivo: v.motivo,
    "Endereço (opcional)": v.endereco,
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
  await registrarCriada(id, v.titulo);
  // 6 linhas do Estudante: 5 pendentes (a vaga liberada foi usada) e 1 decidida.
  expect(await contarDe(id)).toBe(6);
  expect(await pendentesDe(id)).toBe(5);
  expect(await decididasDe(id)).toBe(1);

  // Nada do que se digitou foi à URL, ao título da aba nem ao registro do servidor.
  expect(
    varrer(urls, [await page.title()], [telaRecusada], {
      autor: v.autor,
      titulo: v.titulo,
      edicao: v.edicao,
      motivo: v.motivo,
      endereco: v.endereco,
    }),
    "o texto recusado não é repetido nem registrado",
  ).toEqual([]);
});

test("obra repetida: a mesma obra com outra caixa e espaços é recusada para quem já a propôs, o texto fica, nada grava; outro Estudante pode propô-la", async ({
  page,
  browser,
}) => {
  const id = await novoEstudante(page, "duplicata");
  const urls = vigiarUrls(page);

  // A obra A, enviada uma vez.
  const v = { ...valido("b"), endereco: enderecoDe("endb") };
  await abrir(page);
  await preencher(page, v);
  await botao(page).click();
  await expect(page.getByRole("heading", { level: 2, name: "Proposta enviada" })).toBeVisible();
  await registrarCriada(id, v.titulo);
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
    endereco: enderecoDe("endrepetida"),
  };
  await preencher(page, repetida);
  await botao(page).click();
  const dup = page
    .getByRole("status")
    .filter({ hasText: semPalavra(MENSAGENS_DO_ENVIO.duplicada) });
  await expect(dup).toBeVisible();
  const telaRecusada = (await dup.textContent()) ?? "";
  await expect(dup.getByRole("link", { name: "Ver minhas propostas" })).toBeVisible();
  const escritos: Record<string, string> = {
    Autor: repetida.autor,
    Título: repetida.titulo,
    Edição: repetida.edicao,
    Motivo: repetida.motivo,
    "Endereço (opcional)": repetida.endereco,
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
    await registrarCriada(id2, v.titulo);
    expect(await contarDe(id2)).toBe(1);
  } finally {
    await segundo.close();
  }

  // TODOS os campos do que foi recusado (a repetida) e os da obra original, em toda superfície observada.
  expect(
    varrer(urls, [await page.title()], [telaRecusada], {
      repetidaAutor: repetida.autor.trim(),
      repetidaTitulo: repetida.titulo.trim(),
      repetidaEdicao: repetida.edicao,
      repetidaMotivo: repetida.motivo,
      repetidaEndereco: repetida.endereco,
      autor: v.autor,
      titulo: v.titulo,
      edicao: v.edicao,
      endereco: v.endereco,
    }),
    "o texto recusado não é repetido nem registrado",
  ).toEqual([]);
});
