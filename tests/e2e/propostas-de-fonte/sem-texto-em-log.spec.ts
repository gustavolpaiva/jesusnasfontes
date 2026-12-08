import { randomBytes } from "node:crypto";
import { expect as esperar, type Page, test } from "@playwright/test";
import pg from "pg";
import {
  MENSAGENS_DO_ENVIO,
  mensagemDeCampo,
} from "../../../src/modules/propostas-de-fonte/textos";
import { lerLogServidor, procurarNoLog } from "../../support/captura-logs";
import { esperarHidratado } from "../../support/hidratacao";
import { entrarComoAdmin } from "../../support/login-admin-e2e";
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
  limparPropostasSemeadas,
  type Semeadas,
  semearPropostas,
} from "../../support/propostas-de-fonte-e2e";

// PRIV-04 estendido (plano 05-25; PROP-01; T-05-69, T-05-70, T-05-91): o texto da Proposta (autor, título, edição, motivo, endereço) e o
// motivo da decisão do Admin não aparecem na URL, no título da página, no corpo de erro nem no registro do servidor, no caminho feliz e
// nos de falha (validação, caractere recusado, limite e falha REAL do servidor provocada pela revogação do `insert` no banco descartável).
// O detector olha cada campo na forma literal, sem distinção de caixa, codificada e normalizada, e tem controle positivo por campo.
// Só `--project=computador`: WebKit e aparelho real ficam NÃO EXERCIDOS. Asserções só sobre as linhas desta execução (marcadores únicos).
test.describe.configure({ mode: "serial", timeout: 180_000 });
const expect = esperar.configure({ timeout: 30000 });

const PAGINA = "/acervo/propor";
const FILA = "/admin/acervo/propostas";
const TABELA = "privado.proposta_de_fonte";
const semPalavra = (t: string) => t.replace(/^\S+\.\s+/, "");

/** Só letras (a busca e a normalização não partem o marcador), único por execução. */
const marcador = (rotulo: string) =>
  `${rotulo}${randomBytes(10)
    .toString("hex")
    .replace(/[0-9]/g, (d) => "ghijklmnop"[Number(d)] as string)}`;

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

/** Achados "superfície:campo:forma" de cada campo sensível em cada superfície observada. Vazio = nenhum vazamento. */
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

type Criada = { id: string; dono: string; titulo: string };
const donos: string[] = [];
const criadas: Criada[] = [];
const semeadas: { prefixo: string; semeadas: Semeadas }[] = [];

test.afterAll(async () => {
  for (const s of semeadas) await limparPropostasSemeadas(s.prefixo, s.semeadas);
  // Só o que o formulário criou NESTA execução, por ID registrado: teto exato, leitura prévia conferindo dono e título, aborta sem escrever.
  const url = process.env.DATABASE_URL_OWNER;
  conferirBancoDescartavel(url);
  if (criadas.length === 0) return;
  if (criadas.length > 5) throw new Error("Recusado: mais Propostas registradas que o esperado.");
  const c = new pg.Client({ connectionString: url });
  await c.connect();
  try {
    await c.query("begin");
    try {
      const ids = criadas.map((x) => x.id);
      const lidas = await c.query<{ id: string; estudante_id: string; titulo: string }>(
        `select id, estudante_id, titulo from ${TABELA} where id = any($1::uuid[])`,
        [ids],
      );
      const diverge =
        lidas.rows.length !== criadas.length ||
        criadas.some((x) => {
          const l = lidas.rows.find((r) => r.id === x.id);
          return !l || l.estudante_id !== x.dono || l.titulo !== x.titulo;
        });
      if (diverge) throw new Error("Recusado: o registro não bate com o banco; nada foi apagado.");
      await c.query(`delete from ${TABELA} where id = any($1::uuid[])`, [ids]);
      await c.query("commit");
    } catch (erro) {
      await c.query("rollback").catch(() => {});
      throw erro;
    }
  } finally {
    await c.end().catch(() => {});
  }
});

const campo = (page: Page, nome: string) => page.getByLabel(nome, { exact: true });
const botao = (page: Page) => page.getByRole("button", { name: "Enviar proposta", exact: true });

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

type Vigia = { urls: string[]; titulos: string[]; corpos: string[]; falhas: { ligada: boolean } };
function vigiar(page: Page): Vigia {
  const vigia: Vigia = { urls: [], titulos: [], corpos: [], falhas: { ligada: false } };
  page.on("request", (r) => vigia.urls.push(r.url()));
  page.on("framenavigated", (f) => vigia.urls.push(f.url()));
  // Corpo de erro: toda resposta de POST (a Server Action) enquanto um caminho de falha roda, e toda resposta com status de erro.
  page.on("response", async (r) => {
    if (!vigia.falhas.ligada && r.status() < 400) return;
    if (r.request().method() !== "POST" && r.status() < 400) return;
    try {
      vigia.corpos.push(await r.text());
    } catch {
      // corpo de fluxo (RSC) que não fecha: a URL e o log seguem observados
    }
  });
  return vigia;
}

async function novoEstudante(page: Page, apelido: string): Promise<string> {
  const email = emailDeTeste(apelido);
  await convidarParaTeste(email);
  await entrarPorLink(page, email);
  const id = await idDoUsuario(email);
  donos.push(id);
  return id;
}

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

/** Coleta o que há de observável agora (log lido do disco, URLs, títulos, corpos de erro) e devolve os vazamentos. */
function varrer(vigias: Vigia[], campos: Campos): string[] {
  const log = lerLogServidor();
  expect(log.length, "o registro do servidor foi lido e não está vazio").toBeGreaterThan(200);
  return achados(
    {
      log,
      url: vigias.flatMap((v) => v.urls).join("\n"),
      titulo: vigias.flatMap((v) => v.titulos).join("\n"),
      erro: vigias.flatMap((v) => v.corpos).join("\n"),
    },
    campos,
  );
}

test("o detector acusa vazamento sintético de CADA campo, com a caixa trocada e codificado, e não acusa o limpo", () => {
  const campos: Campos = {
    autor: marcador("autor"),
    titulo: marcador("titulo"),
    edicao: marcador("edicao"),
    motivo: marcador("motivo"),
    endereco: `https://exemplo.invalid/${marcador("end")}`,
    motivoDaDecisao: marcador("decisao"),
  };
  expect(Object.keys(campos)).toHaveLength(6);
  const limpo = "GET /acervo/propostas 200 in 12ms\n";
  expect(achados({ log: limpo }, campos)).toEqual([]);
  for (const [nome, valor] of Object.entries(campos)) {
    const variantes: [string, string][] = [
      ["literal", `erro ao gravar: ${valor}`],
      ["sem-caixa", `erro ao gravar: ${valor.toUpperCase()}`],
      ["codificada", `GET /x?q=${encodeURIComponent(valor)}`],
      ["normalizada", `erro ao gravar: ${valor.split("").join(" ")}`],
    ];
    for (const [forma, texto] of variantes) {
      const r = achados({ log: texto }, campos).filter((a) => a.startsWith(`log:${nome}:`));
      expect(r.length, `${nome} em ${forma}`).toBeGreaterThan(0);
      // Os outros campos não são acusados por engano (nenhum prefixo compartilhado entre marcadores).
      expect(achados({ log: texto }, campos).every((a) => a.startsWith(`log:${nome}:`))).toBe(true);
    }
  }
});

test("o percurso inteiro (enviar, ler, decidir, ler a decisão) e os caminhos de falha não deixam o texto em URL, título, corpo de erro nem log", async ({
  page,
  browser,
}) => {
  const dono = await novoEstudante(page, "sem-texto-a");
  const v = {
    autor: marcador("autor"),
    titulo: marcador("titulo"),
    edicao: marcador("edicao"),
    motivo: marcador("motivo"),
    endereco: `https://exemplo.invalid/${marcador("end")}`,
  };
  const motivoDaDecisao = marcador("decisao");
  const campos: Campos = {
    autor: v.autor,
    titulo: v.titulo,
    edicao: v.edicao,
    motivo: v.motivo,
    endereco: v.endereco,
    motivoDaDecisao,
  };
  const vigia = vigiar(page);
  const contexto = await browser.newContext();
  try {
    const paginaAdmin = await contexto.newPage();
    const vigiaAdmin = vigiar(paginaAdmin);

    // Controle positivo: o marcador numa URL APARECE no registro do servidor (o instrumento enxerga URL), no trecho desta execução.
    const controle = marcador("controleurl");
    const antesDoControle = lerLogServidor().length;
    await page.goto(`${PAGINA}?controle=${controle}`);
    await expect.poll(() => lerLogServidor().slice(antesDoControle).includes(controle)).toBe(true);
    expect(procurarNoLog(controle)).toBe(true);
    vigia.urls.length = 0; // a URL do controle não conta como URL do percurso

    // 1. Caminho feliz: enviar.
    await abrir(page);
    await preencher(page, v);
    await botao(page).click();
    await expect(page.getByRole("heading", { level: 2, name: "Proposta enviada" })).toBeVisible();
    vigia.titulos.push(await page.title());
    await registrarCriada(dono, v.titulo);

    // 2. Ler em "Minhas propostas" (a tela mostra o texto; URL, título e registro não).
    await page.getByRole("link", { name: "Ver minhas propostas" }).click();
    await expect(page).toHaveURL(/\/acervo\/propostas$/);
    await expect(page.getByText(v.titulo)).toBeVisible();
    vigia.titulos.push(await page.title());

    // 3. O Admin lê a fila e decide (recusa, com o motivo marcado).
    await entrarComoAdmin(paginaAdmin, "admin-sem-texto");
    await paginaAdmin.goto(FILA);
    vigiaAdmin.titulos.push(await paginaAdmin.title());
    const linha = paginaAdmin
      .locator('[data-slot="proposta-da-fila"]')
      .filter({ hasText: v.titulo });
    await expect(linha).toHaveCount(1);
    const recusar = linha.getByRole("button", { name: "Recusar", exact: true });
    await esperarHidratado(recusar);
    await recusar.click();
    const dialogo = paginaAdmin.getByRole("alertdialog");
    await expect(dialogo).toBeVisible();
    await dialogo.getByLabel("Motivo da decisão").fill(motivoDaDecisao);
    await dialogo.getByRole("button", { name: "Recusar", exact: true }).click();
    await expect(dialogo).toHaveCount(0);
    vigiaAdmin.titulos.push(await paginaAdmin.title());
    expect(
      await lerTexto(
        `select d.motivo as t from admin.decisao_de_proposta_de_fonte d join ${TABELA} p on p.id = d.proposta_id where p.estudante_id = $1 and p.titulo = $2`,
        [dono, v.titulo],
      ),
    ).toBe(motivoDaDecisao);

    // 4. O Estudante lê a decisão (o motivo aparece na tela, não na URL, no título nem no registro).
    await page.goto("/acervo/propostas");
    await expect(page.getByText(motivoDaDecisao)).toBeVisible();
    vigia.titulos.push(await page.title());

    // O percurso feliz: nenhum vazamento em nenhuma superfície, e o instrumento viu tráfego de verdade.
    expect(vigia.urls.length).toBeGreaterThan(5);
    expect(vigiaAdmin.urls.length).toBeGreaterThan(5);
    expect(vigia.titulos.length).toBeGreaterThanOrEqual(3);
    expect(vigiaAdmin.titulos.length).toBeGreaterThanOrEqual(2);
    expect(varrer([vigia, vigiaAdmin], campos), "percurso feliz").toEqual([]);

    // 5. Caminhos de falha: erro de validação (campo vazio), caractere recusado (bidirecional, por escape) e limite.
    vigia.falhas.ligada = true;
    const f1 = {
      autor: marcador("autorv"),
      titulo: marcador("titulov"),
      edicao: marcador("edicaov"),
    };
    await abrir(page);
    await preencher(page, f1);
    await botao(page).click();
    await expect(page.getByText(mensagemDeCampo("motivo", "vazio"))).toBeVisible();
    vigia.titulos.push(await page.title());

    const f2 = {
      autor: `${marcador("autorb")}\u202e`,
      titulo: marcador("titulob"),
      edicao: marcador("edicaob"),
      motivo: marcador("motivob"),
      endereco: `https://exemplo.invalid/${marcador("endb")}`,
    };
    await abrir(page);
    await preencher(page, f2);
    await botao(page).click();
    await expect(page.getByText(mensagemDeCampo("autor", "caractere"))).toBeVisible();
    vigia.titulos.push(await page.title());

    const prefixo = `SemTexto ${randomBytes(4).toString("hex")}`;
    const s = await semearPropostas({
      estudanteId: dono,
      prefixo,
      pendentes: 5,
      aprovadas: 0,
      recusadas: 0,
    });
    semeadas.push({ prefixo, semeadas: s });
    const f3 = {
      autor: marcador("autorl"),
      titulo: marcador("titulol"),
      edicao: marcador("edicaol"),
      motivo: marcador("motivol"),
      endereco: `https://exemplo.invalid/${marcador("endl")}`,
    };
    await abrir(page);
    await preencher(page, f3);
    await botao(page).click();
    await expect(
      page.getByRole("status").filter({ hasText: semPalavra(MENSAGENS_DO_ENVIO.limite) }),
    ).toBeVisible();
    vigia.titulos.push(await page.title());
    expect(
      await contar(`select count(*) as n from ${TABELA} where estudante_id = $1 and titulo = $2`, [
        dono,
        f3.titulo,
      ]),
    ).toBe(0);

    const camposFalha: Campos = {
      ...campos,
      ...Object.fromEntries(
        [f1, f2, f3].flatMap((f, i) =>
          Object.entries(f).map(([k, valor]) => [`${k}-falha${i + 1}`, valor]),
        ),
      ),
    };
    expect(
      vigia.corpos.length,
      "o corpo das respostas de falha foi coletado",
    ).toBeGreaterThanOrEqual(2); // o campo vazio é barrado na própria tela (sem POST); caractere e limite vão ao servidor
    expect(varrer([vigia, vigiaAdmin], camposFalha), "caminhos de falha").toEqual([]);
  } finally {
    await contexto.close();
  }
});

test("falha REAL do servidor (o banco recusa o insert): mensagem fixa e o texto não vai ao registro; o privilégio volta", async ({
  page,
}) => {
  const dono = await novoEstudante(page, "sem-texto-b");
  const v = {
    autor: marcador("autorf"),
    titulo: marcador("titulof"),
    edicao: marcador("edicaof"),
    motivo: marcador("motivof"),
    endereco: `https://exemplo.invalid/${marcador("endf")}`,
  };
  const vigia = vigiar(page);
  await abrir(page);
  await preencher(page, v);

  const url = process.env.DATABASE_URL_OWNER;
  conferirBancoDescartavel(url); // aborta SEM revogar se não é o banco descartável desta execução
  const privilegios = async (c: pg.Client) =>
    (
      await c.query<{ p: string }>(
        `select string_agg(priv, ',' order by priv) as p from unnest(array['select','insert','update','delete']) priv
          where has_table_privilege('jnf_app', '${TABELA}', priv)`,
      )
    ).rows[0]?.p ?? "";
  const c = new pg.Client({ connectionString: url });
  await c.connect();
  let revogou = false;
  const antesDoLog = lerLogServidor().length;
  try {
    const original = await privilegios(c);
    expect(original, "partida: select e insert, nada além").toBe("insert,select");
    vigia.falhas.ligada = true;
    await c.query(`revoke insert on ${TABELA} from jnf_app`);
    revogou = true;
    expect(await privilegios(c), "o insert foi revogado").toBe("select");

    await botao(page).click();
    await expect(
      page.getByRole("alert").filter({ hasText: semPalavra(MENSAGENS_DO_ENVIO.falha) }),
    ).toBeVisible();
    vigia.titulos.push(await page.title());
  } finally {
    if (revogou) await c.query(`grant insert on ${TABELA} to jnf_app`);
    const depois = await privilegios(c);
    await c.end().catch(() => {});
    // O teste falha se o privilégio não voltou.
    expect(depois, "o privilégio voltou ao estado de partida").toBe("insert,select");
  }

  // Nada foi gravado, e a falha ficou registrada só com contexto, código e classe (prova de que o log foi lido E de que a falha foi real).
  expect(await contar(`select count(*) as n from ${TABELA} where estudante_id = $1`, [dono])).toBe(
    0,
  );
  const trecho = lerLogServidor().slice(antesDoLog);
  expect(trecho).toContain('"contexto":"proposta-enviar"');
  expect(trecho).toContain('"codigo":"42501"');
  expect(vigia.corpos.length, "o corpo da resposta de falha foi coletado").toBeGreaterThanOrEqual(
    1,
  );
  expect(varrer([vigia], v), "falha real").toEqual([]);
});
