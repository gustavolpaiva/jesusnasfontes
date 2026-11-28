import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { obterPool } from "@/db/cliente";
import { comAcervo } from "@/db/com-acervo";
import { buscarNoAcervo } from "@/modules/acervo/busca";
import { lerCitacoesAprovadas } from "@/modules/acervo/citacoes";
import { lerFicha } from "@/modules/acervo/consultas-ficha";
import { listarFontesPorNivel } from "@/modules/acervo/consultas-lista";
import { interpretarFichaYaml } from "@/modules/acervo/schemas";
import { carregarRascunhos } from "../../../scripts/acervo/carregar-rascunhos";
import { urlDoPapel } from "../../../src/db/url";
import {
  type BancoDeExecucao,
  criarBancoPreparado,
  removerBancoDeExecucao,
} from "../../support/banco-local";
import { type CasoDeSessao, criarSessaoDeTeste } from "../../support/sessao-admin-banco";
import { verificarFichaParaTeste } from "../../support/verificar-ficha-teste";

// O estado "publicada como revisada por IA" (migração 0037, D-25): a ficha e o Grau com a Citação propostos por IA chegam
// ao Estudante SEM conferência humana, por tabelas próprias que ninguém da aplicação escreve (só as funções do banco,
// chamadas pelo papel de carga), amarradas ao hash do conteúdo. A palavra "verificada" continua só do Admin humano.
// Cada papel usa a PRÓPRIA conexão; cada controle negativo tem o positivo ao lado (o instrumento consegue reprovar).
// Cria dado de teste: banco descartável SÓ deste arquivo, fora do Neon. Obra, Fonte e Citações são fictícias.

const RAIZ = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const PASTA_FICHAS = path.join(RAIZ, "tests", "fixtures", "acervo", "rascunhos", "fichas");
const emNeon = () => inject("alvoBanco") === "neon";

let banco: BancoDeExecucao | undefined;
let superusuario: pg.Client;
let carga: pg.Client;
let cargaB: pg.Client;
let cargaC: pg.Client;
let assistente: pg.Client;
let app: pg.Client;
let ambiente: Record<string, string>;
const sessoes = {} as Record<CasoDeSessao, string>;
const admin = () => sessoes["admin-com-segundo-fator"];

async function conectar(papel: "carga" | "assistente" | "app"): Promise<pg.Client> {
  const c = new pg.Client({ connectionString: urlDoPapel(papel, { agrupada: false }) });
  await c.connect();
  return c;
}

const sha = (t: string) => createHash("sha256").update(t).digest("hex");
let n = 0;
const proximo = () => ++n;

type Ficha = { slug: string; fonteId: string; itens: string[] };

/** Uma ficha de teste carregada como rascunho pelo carregador de verdade (obra inventada). */
async function carregarFicha(): Promise<Ficha> {
  const k = proximo();
  const slug = `ficha-ia-${k}`;
  const yaml = readFileSync(path.join(PASTA_FICHAS, "obra-de-teste.yaml"), "utf8").replace(
    /^slug: .*$/m,
    `slug: ${slug}`,
  );
  await carregarRascunhos([interpretarFichaYaml(yaml, `${slug}.yaml`)], { cliente: carga });
  const f = await superusuario.query<{ id: string }>(
    "select id from acervo.fonte where slug = $1",
    [slug],
  );
  const fonteId = (f.rows[0] as { id: string }).id;
  const itens = await superusuario.query<{ id: string }>(
    `select id from acervo.ficha_item where ficha_id = $1 and (pagina_inicio is not null or pagina_texto is not null)
      order by tipo, ordem`,
    [fonteId],
  );
  return { slug, fonteId, itens: itens.rows.map((i) => i.id) };
}

const hashDaFicha = async (fonteId: string) =>
  (
    (
      await superusuario.query("select conteudo_hash from acervo.ficha where fonte_id = $1", [
        fonteId,
      ])
    ).rows[0] as { conteudo_hash: string }
  ).conteudo_hash;

/** Marca a ficha pela função do banco, como o passo de carga faz (papel `jnf_carga`). */
async function marcarFicha(
  fonteId: string,
  revisao = 1,
  opcoes: { hash?: string; cliente?: pg.Client } = {},
): Promise<string> {
  const r = await (opcoes.cliente ?? carga).query<{ r: string }>(
    "select acervo.publicar_ficha_revisada_por_ia($1::uuid, $2, $3) as r",
    [fonteId, opcoes.hash ?? (await hashDaFicha(fonteId)), revisao],
  );
  return (r.rows[0] as { r: string }).r;
}

/** O que o Estudante (papel do aplicativo, SEM sessão de Admin) lê da ficha. */
async function leituraDoApp(slug: string) {
  const q = async (c: pg.Client) => {
    const um = async (sql: string) => Number((await c.query(sql, [slug])).rows[0].n);
    return {
      fonte: await um(
        "select count(*)::int as n from acervo.fonte where tipo_texto = 'ficha' and slug = $1",
      ),
      ficha: await um(
        "select count(*)::int as n from acervo.ficha f join acervo.fonte o on o.id = f.fonte_id where o.slug = $1",
      ),
      itens: await um(
        "select count(*)::int as n from acervo.ficha_item i join acervo.fonte o on o.id = i.ficha_id where o.slug = $1",
      ),
    };
  };
  return { app: await q(app), assistente: await q(assistente) };
}

async function contar(consulta: string, params: unknown[] = []) {
  return Number(((await superusuario.query(consulta, params)).rows[0] as { n: number }).n);
}

/** As quatro tabelas de evidência humana: nenhuma chamada deste arquivo, exceto a verificação humana de verdade, as muda. */
async function evidencias() {
  return {
    verificacaoFicha: await contar("select count(*)::int as n from acervo.verificacao_ficha"),
    conferenciaItem: await contar("select count(*)::int as n from acervo.conferencia_item"),
    aprovacao: await contar("select count(*)::int as n from acervo.aprovacao_afirmacao"),
    registro: await contar("select count(*)::int as n from admin.registro_verificacao"),
  };
}

type Cenario = { afirmacao: string; paragrafo: string; fonteSlug: string };

/** Uma Fonte integral publicada com um parágrafo, e uma Afirmação sem Citação. */
async function cenario(opcoes: { publicada?: boolean } = {}): Promise<Cenario> {
  const k = proximo();
  const fonteSlug = `fonte-citada-ia-${k}`;
  const f = await superusuario.query<{ id: string }>(
    `insert into acervo.fonte (nivel, titulo, slug, tipo_texto, idioma, licenca, origem_url, publicada)
     values ('primaria', $1, $2, 'integral', 'en', 'dominio-publico', 'https://exemplo.invalid/o', $3) returning id`,
    [`Obra Fictícia ${k}`, fonteSlug, opcoes.publicada ?? true],
  );
  const fonteId = (f.rows[0] as { id: string }).id;
  await superusuario.query(
    "insert into acervo.fonte_secao (id, fonte_id, ordem, titulo, slug) values ($1, $2, 1, 'Seção', 'secao')",
    [`${fonteSlug}/secao`, fonteId],
  );
  const paragrafo = `${fonteSlug}/1.1`;
  await superusuario.query(
    `insert into acervo.fonte_paragrafo (id, secao_id, ordem, texto, ref, idioma)
     values ($1, $2, 1, 'An invented sentence for a made-up source.', '1.1', 'en')`,
    [paragrafo, `${fonteSlug}/secao`],
  );
  const afirmacao = `afirmacao-ia-${k}`;
  await superusuario.query(
    "insert into acervo.afirmacao (id, texto, texto_hash, ordem) values ($1, $2, $3, 1)",
    [afirmacao, `Frase de teste de IA ${k}`, sha(`texto-${k}`)],
  );
  return { afirmacao, paragrafo, fonteSlug };
}

const citarItem = (a: string, item: string, ordem = 1) =>
  carga.query(
    "insert into acervo.citacao (afirmacao_id, ficha_item_id, trecho, idioma, ordem) values ($1, $2, null, 'pt', $3)",
    [a, item, ordem],
  );
const citarParagrafo = (a: string, paragrafo: string, ordem = 1, trecho = "An invented sentence") =>
  carga.query(
    "insert into acervo.citacao (afirmacao_id, fonte_paragrafo_id, trecho, idioma, ordem) values ($1, $2, $3, 'en', $4)",
    [a, paragrafo, trecho, ordem],
  );

const hashDoTexto = async (a: string) =>
  (
    (await superusuario.query("select texto_hash from acervo.afirmacao where id = $1", [a]))
      .rows[0] as { texto_hash: string }
  ).texto_hash;
const hashDasCitacoes = async (a: string) =>
  (
    (await superusuario.query("select acervo.hash_citacoes($1) as h", [a])).rows[0] as {
      h: string;
    }
  ).h;

/** Marca o Grau pela função do banco (papel `jnf_carga`); os hashes vêm do banco, como a carga os lê. */
async function marcarGrau(
  a: string,
  grau = "consenso",
  revisao = 1,
  hashes: { texto?: string; citacoes?: string } = {},
): Promise<string> {
  const r = await carga.query<{ r: string }>(
    "select acervo.publicar_grau_revisado_por_ia($1, $2, $3, $4, $5) as r",
    [
      a,
      hashes.texto ?? (await hashDoTexto(a)),
      grau,
      hashes.citacoes ?? (await hashDasCitacoes(a)),
      revisao,
    ],
  );
  return (r.rows[0] as { r: string }).r;
}

/** Lê o Grau e as Citações como o Estudo lê: um instantâneo só, papel do aplicativo. */
const lerComoEstudo = (ids: string[]) =>
  comAcervo((tx) => lerCitacoesAprovadas(tx, ids), { instantaneo: true });

const aprovar = (a: string) =>
  hashDoTexto(a).then(async (t) =>
    app.query("select acervo.aprovar_afirmacao($1::uuid, $2, $3, 'consenso', $4)", [
      admin(),
      a,
      t,
      await hashDasCitacoes(a),
    ]),
  );

beforeAll(async () => {
  if (emNeon()) return;
  const preparado = await criarBancoPreparado();
  banco = preparado.banco;
  ambiente = preparado.env;
  Object.assign(process.env, preparado.env);
  superusuario = new pg.Client({ connectionString: preparado.banco.url });
  await superusuario.connect();
  carga = await conectar("carga");
  cargaB = await conectar("carga");
  cargaC = await conectar("carga");
  assistente = await conectar("assistente");
  app = await conectar("app");
  for (const caso of ["admin-com-segundo-fator", "estudante"] as const) {
    sessoes[caso] = (await criarSessaoDeTeste(superusuario, caso)).sessaoId;
  }
}, 180_000);

afterAll(async () => {
  if (emNeon()) return;
  for (const c of [carga, cargaB, cargaC, assistente, app, superusuario]) {
    await c?.end().catch(() => {});
  }
  await obterPool().end();
  if (banco) await removerBancoDeExecucao(banco.nome);
});

describe.skipIf(emNeon())("a ficha publicada por IA chega ao Estudante, e só a ele", () => {
  it("tracer: antes da marca ninguém lê; depois da marca o aplicativo lê, sem sessão de Admin; o Assistente nunca", async () => {
    const f = await carregarFicha();
    // Controle negativo: a ficha existe (o dono a vê) e, sem marca, o aplicativo e o Assistente leem zero.
    expect(
      await contar("select count(*)::int as n from acervo.ficha where fonte_id = $1", [f.fonteId]),
    ).toBe(1);
    expect((await leituraDoApp(f.slug)).app).toEqual({ fonte: 0, ficha: 0, itens: 0 });
    expect(await lerFicha(f.slug)).toBeNull();

    expect(await marcarFicha(f.fonteId)).toBe("marcada");
    const lido = await leituraDoApp(f.slug);
    expect(lido.app).toEqual({ fonte: 1, ficha: 1, itens: f.itens.length });
    // O Assistente não enxerga nada do que é só revisado por IA (D-25), mesmo com a marca valendo.
    expect(lido.assistente).toEqual({ fonte: 0, ficha: 0, itens: 0 });
    expect(
      await assistente
        .query("select count(*)::int as n from acervo.publicacao_ia_ficha")
        .then((r) => r.rows[0].n),
    ).toBe(0);

    const ficha = await lerFicha(f.slug);
    expect(ficha?.situacao).toEqual({ tipo: "revisada-ia" });
    expect(ficha?.argumentos.length).toBeGreaterThan(0);
  });

  it("mudou o conteúdo, a marca deixa de valer sozinha; nova marca só com o hash novo", async () => {
    const f = await carregarFicha();
    await marcarFicha(f.fonteId);
    expect((await leituraDoApp(f.slug)).app.ficha).toBe(1);
    const velho = await hashDaFicha(f.fonteId);

    // A carga muda a tese: o banco recalcula o hash (0018) e a marca não vale mais.
    await carga.query(
      "update acervo.ficha set tese_pt = 'Outra tese, mudada depois da marca.' where fonte_id = $1",
      [f.fonteId],
    );
    expect(await hashDaFicha(f.fonteId)).not.toBe(velho);
    expect((await leituraDoApp(f.slug)).app).toEqual({ fonte: 0, ficha: 0, itens: 0 });
    expect(await lerFicha(f.slug)).toBeNull();
    // A linha da marca continua lá (nada se apaga), mas velha.
    expect(
      await contar(
        "select count(*)::int as n from acervo.publicacao_ia_ficha where ficha_id = $1",
        [f.fonteId],
      ),
    ).toBe(1);

    // Marcar com o hash velho é recusado (40001); com o hash novo volta a valer.
    await expect(marcarFicha(f.fonteId, 2, { hash: velho })).rejects.toMatchObject({
      code: "40001",
    });
    expect(await marcarFicha(f.fonteId, 2)).toBe("marcada");
    expect((await leituraDoApp(f.slug)).app.ficha).toBe(1);

    // Mudar um item também derruba a marca.
    await carga.query(
      "update acervo.ficha_item set texto_pt = 'Argumento mudado depois da marca.' where id = $1",
      [f.itens[0]],
    );
    expect((await leituraDoApp(f.slug)).app.ficha).toBe(0);
  });

  it("ninguém escreve nas tabelas novas; só a função, e só a carga a executa; revisão menor pula; hash velho e revisão inválida recusam", async () => {
    const f = await carregarFicha();
    expect(await marcarFicha(f.fonteId, 3)).toBe("marcada");
    const hash = await hashDaFicha(f.fonteId);

    const comandos = [
      `insert into acervo.publicacao_ia_ficha (ficha_id, ficha_hash, revisao) values ('${f.fonteId}', '${hash}', 9)`,
      "update acervo.publicacao_ia_ficha set revisao = 9",
      "delete from acervo.publicacao_ia_ficha",
      "truncate acervo.publicacao_ia_ficha",
      "insert into acervo.publicacao_ia_afirmacao (afirmacao_id, texto_hash, grau, citacoes_hash, revisao) values ('x', 'y', 'consenso', 'z', 1)",
      "update acervo.publicacao_ia_afirmacao set revisao = 9",
      "delete from acervo.publicacao_ia_afirmacao",
      "truncate acervo.publicacao_ia_afirmacao",
    ];
    for (const [papel, c] of [
      ["carga", carga],
      ["app", app],
      ["assistente", assistente],
    ] as const) {
      for (const sql of comandos) {
        await expect(c.query(sql), `${papel}: ${sql}`).rejects.toMatchObject({ code: "42501" });
      }
    }
    // Nada mudou, e o controle positivo é a própria função (a marca de revisão 3 está lá).
    expect(
      (
        await superusuario.query(
          "select revisao from acervo.publicacao_ia_ficha where ficha_id = $1",
          [f.fonteId],
        )
      ).rows[0].revisao,
    ).toBe(3);

    // Só `jnf_carga` executa as funções (outro papel: 42501).
    for (const c of [app, assistente]) {
      await expect(
        c.query("select acervo.publicar_ficha_revisada_por_ia($1::uuid, $2, 1)", [f.fonteId, hash]),
      ).rejects.toMatchObject({ code: "42501" });
      await expect(
        c.query("select acervo.retirar_publicacao_ia_ficha($1)", [f.slug]),
      ).rejects.toMatchObject({ code: "42501" });
      await expect(
        c.query("select acervo.publicar_grau_revisado_por_ia('a', 'b', 'consenso', 'c', 1)"),
      ).rejects.toMatchObject({ code: "42501" });
    }

    // Revisão menor: nada escrito, resultado "pulada". Igual e mesmo hash: "inalterada". Maior: "marcada".
    expect(await marcarFicha(f.fonteId, 2)).toBe("pulada");
    expect(await marcarFicha(f.fonteId, 3)).toBe("inalterada");
    expect(
      (
        await superusuario.query(
          "select revisao from acervo.publicacao_ia_ficha where ficha_id = $1",
          [f.fonteId],
        )
      ).rows[0].revisao,
    ).toBe(3);
    expect(await marcarFicha(f.fonteId, 4)).toBe("marcada");
    // Revisão inválida e hash inventado.
    await expect(marcarFicha(f.fonteId, 0)).rejects.toMatchObject({ code: "22023" });
    await expect(marcarFicha(f.fonteId, 5, { hash: "0".repeat(64) })).rejects.toMatchObject({
      code: "40001",
    });
    // Ficha que não existe.
    await expect(
      carga.query(
        "select acervo.publicar_ficha_revisada_por_ia('00000000-0000-4000-8000-0000000000bb'::uuid, $1, 1)",
        [hash],
      ),
    ).rejects.toMatchObject({ code: "40001" });
  });

  it("nenhum caminho cria verificação, conferência, aprovação nem registro de verificação (e o instrumento acusa quando há)", async () => {
    const antes = await evidencias();
    const f = await carregarFicha();
    await marcarFicha(f.fonteId);
    await marcarFicha(f.fonteId, 2);
    const c = await cenario();
    await citarItem(c.afirmacao, f.itens[0] as string);
    await marcarGrau(c.afirmacao);
    await carga.query("select acervo.retirar_publicacao_ia_ficha($1)", [f.slug]);
    expect(await evidencias()).toEqual(antes);

    // Controle: uma verificação humana de verdade MUDA as contagens (o instrumento consegue reprovar).
    const g = await carregarFicha();
    await verificarFichaParaTeste(ambiente, g.slug);
    const depois = await evidencias();
    expect(depois.verificacaoFicha).toBe(antes.verificacaoFicha + 1);
    expect(depois.conferenciaItem).toBeGreaterThan(antes.conferenciaItem);
    expect(depois.registro).toBeGreaterThan(antes.registro);
  });

  it("a verificação humana continua possível e VENCE: 'verificada' sem rótulo de IA; a marca antiga não atrapalha", async () => {
    const f = await carregarFicha();
    await marcarFicha(f.fonteId);
    expect((await lerFicha(f.slug))?.situacao.tipo).toBe("revisada-ia");

    await verificarFichaParaTeste(ambiente, f.slug);
    const lida = await lerFicha(f.slug);
    expect(lida?.situacao.tipo).toBe("verificada");
    const quando = lida?.situacao.tipo === "verificada" ? lida.situacao.verificadaEm : null;
    expect(quando).toBeInstanceOf(Date);
    // A marca de IA continua no banco; a ficha continua legível.
    expect(
      await contar(
        "select count(*)::int as n from acervo.publicacao_ia_ficha where ficha_id = $1",
        [f.fonteId],
      ),
    ).toBe(1);
    expect((await leituraDoApp(f.slug)).app.ficha).toBe(1);
  });

  it("retirar tira só a MARCA (nunca a ficha) e o Grau que dependia dela deixa de valer sozinho", async () => {
    const f = await carregarFicha();
    await marcarFicha(f.fonteId);
    const c = await cenario();
    await citarItem(c.afirmacao, f.itens[0] as string);
    await marcarGrau(c.afirmacao);
    expect((await lerComoEstudo([c.afirmacao])).get(c.afirmacao)?.origem).toBe("ia");

    expect(
      (await carga.query("select acervo.retirar_publicacao_ia_ficha($1) as r", [f.slug])).rows[0].r,
    ).toBe(1);
    expect(
      await contar("select count(*)::int as n from acervo.ficha where fonte_id = $1", [f.fonteId]),
    ).toBe(1);
    expect((await leituraDoApp(f.slug)).app.ficha).toBe(0);
    expect((await lerComoEstudo([c.afirmacao])).has(c.afirmacao)).toBe(false);
    // Segunda retirada e slug que não existe: zero, sem erro.
    expect(
      (await carga.query("select acervo.retirar_publicacao_ia_ficha($1) as r", [f.slug])).rows[0].r,
    ).toBe(0);
    expect(
      (await carga.query("select acervo.retirar_publicacao_ia_ficha('nao-existe') as r")).rows[0].r,
    ).toBe(0);
  });
});

describe.skipIf(emNeon())("o Grau e a Citação propostos por IA", () => {
  it("a função recusa Grau fora da lista, hash velho, Afirmação sem Citação e alvo que não sustenta", async () => {
    const f = await carregarFicha();
    const c = await cenario();
    // Sem Citação.
    await expect(marcarGrau(c.afirmacao)).rejects.toMatchObject({ code: "P0002" });
    await citarItem(c.afirmacao, f.itens[0] as string);
    // Ficha sem marca nem verificação: o alvo não sustenta.
    await expect(marcarGrau(c.afirmacao)).rejects.toMatchObject({ code: "P0003" });
    await marcarFicha(f.fonteId);
    // Grau fora da lista, texto velho, conjunto de Citações velho.
    await expect(marcarGrau(c.afirmacao, "certeza-absoluta")).rejects.toMatchObject({
      code: "22023",
    });
    await expect(
      marcarGrau(c.afirmacao, "consenso", 1, { texto: "0".repeat(64) }),
    ).rejects.toMatchObject({ code: "40001" });
    await expect(
      marcarGrau(c.afirmacao, "consenso", 1, { citacoes: "0".repeat(64) }),
    ).rejects.toMatchObject({ code: "40001" });
    await expect(marcarGrau(c.afirmacao, "consenso", 0)).rejects.toMatchObject({ code: "22023" });
    // Controle positivo: com a ficha marcada e tudo certo, grava.
    expect(await marcarGrau(c.afirmacao, "posicao-majoritaria", 1)).toBe("marcada");
    expect(await marcarGrau(c.afirmacao, "posicao-majoritaria", 1)).toBe("inalterada");
    expect(await marcarGrau(c.afirmacao, "disputada", 0 + 2)).toBe("marcada");
    expect(await marcarGrau(c.afirmacao, "consenso", 1)).toBe("pulada");
    expect(
      (
        await superusuario.query(
          "select grau, revisao from acervo.publicacao_ia_afirmacao where afirmacao_id = $1",
          [c.afirmacao],
        )
      ).rows[0],
    ).toEqual({ grau: "disputada", revisao: 2 });

    // Fonte não publicada e trecho que saiu do parágrafo também não sustentam.
    const naoPublicada = await cenario({ publicada: false });
    await citarParagrafo(naoPublicada.afirmacao, naoPublicada.paragrafo);
    await expect(marcarGrau(naoPublicada.afirmacao)).rejects.toMatchObject({ code: "P0003" });
    const trecho = await cenario();
    await citarParagrafo(trecho.afirmacao, trecho.paragrafo, 1, "An invented sentence");
    expect(await marcarGrau(trecho.afirmacao)).toBe("marcada");
    await superusuario.query(
      "update acervo.fonte_paragrafo set texto = 'Outro texto inteiro.' where id = $1",
      [trecho.paragrafo],
    );
    expect((await lerComoEstudo([trecho.afirmacao])).has(trecho.afirmacao)).toBe(false);
    const trecho2 = await cenario();
    await citarParagrafo(
      trecho2.afirmacao,
      trecho2.paragrafo,
      1,
      "Trecho que nunca esteve no parágrafo",
    );
    await expect(marcarGrau(trecho2.afirmacao)).rejects.toMatchObject({ code: "P0003" });
  });

  it("o Estudante lê o Grau e a Citação com origem 'ia'; mudar o texto ou o conjunto de Citações derruba a marca", async () => {
    const f = await carregarFicha();
    await marcarFicha(f.fonteId);
    const c = await cenario();
    await citarItem(c.afirmacao, f.itens[0] as string);
    // Antes da marca do Grau: nada (a Afirmação segue com "Fonte em preparação").
    expect((await lerComoEstudo([c.afirmacao])).size).toBe(0);
    await marcarGrau(c.afirmacao, "posicao-majoritaria");

    const lido = (await lerComoEstudo([c.afirmacao])).get(c.afirmacao);
    expect(lido?.origem).toBe("ia");
    expect(lido?.grau).toBe("posicao-majoritaria");
    const item = lido?.itens[0];
    expect(item?.tipo).toBe("ficha");
    expect(item?.tipo === "ficha" ? item.situacao : null).toEqual({ tipo: "revisada-ia" });
    // O Assistente não lê a Citação nem a marca do Grau.
    expect(
      await assistente
        .query("select count(*)::int as n from acervo.citacao where afirmacao_id = $1", [
          c.afirmacao,
        ])
        .then((r) => r.rows[0].n),
    ).toBe(0);
    expect(
      await assistente
        .query("select count(*)::int as n from acervo.publicacao_ia_afirmacao")
        .then((r) => r.rows[0].n),
    ).toBe(0);
    // O aplicativo lê (controle positivo da mesma consulta).
    expect(
      await app
        .query(
          "select count(*)::int as n from acervo.publicacao_ia_afirmacao where afirmacao_id = $1",
          [c.afirmacao],
        )
        .then((r) => r.rows[0].n),
    ).toBe(1);

    // Mudar o texto da Afirmação (a carga) derruba a marca; devolver o texto a faz valer de novo (o hash é do banco).
    const original = (
      await superusuario.query("select texto from acervo.afirmacao where id = $1", [c.afirmacao])
    ).rows[0].texto as string;
    await carga.query("update acervo.afirmacao set texto = 'Frase mudada.' where id = $1", [
      c.afirmacao,
    ]);
    expect((await lerComoEstudo([c.afirmacao])).has(c.afirmacao)).toBe(false);
    await carga.query("update acervo.afirmacao set texto = $2 where id = $1", [
      c.afirmacao,
      original,
    ]);
    expect((await lerComoEstudo([c.afirmacao])).has(c.afirmacao)).toBe(true);

    // Mudar o conjunto de Citações (acrescentar uma) derruba a marca.
    await citarParagrafo(c.afirmacao, c.paragrafo, 2);
    expect((await lerComoEstudo([c.afirmacao])).has(c.afirmacao)).toBe(false);
  });

  it("a aprovação humana continua exigindo ficha VERIFICADA (P0003 mesmo com a marca) e VENCE a proposta de IA", async () => {
    const f = await carregarFicha();
    await marcarFicha(f.fonteId);
    const c = await cenario();
    await citarItem(c.afirmacao, f.itens[0] as string);
    await marcarGrau(c.afirmacao, "disputada");
    expect((await lerComoEstudo([c.afirmacao])).get(c.afirmacao)?.origem).toBe("ia");

    // `aprovar_afirmacao` recusa (P0003) enquanto a ficha citada não for verificada, mesmo com a marca de IA.
    await expect(aprovar(c.afirmacao)).rejects.toMatchObject({ code: "P0003" });
    expect(
      await contar(
        "select count(*)::int as n from acervo.aprovacao_afirmacao where afirmacao_id = $1",
        [c.afirmacao],
      ),
    ).toBe(0);

    // Com a ficha verificada de verdade, o Admin aprova; a aprovação vence e a marca de IA não a altera.
    await verificarFichaParaTeste(ambiente, f.slug);
    await aprovar(c.afirmacao);
    const lido = (await lerComoEstudo([c.afirmacao])).get(c.afirmacao);
    expect(lido?.origem).toBe("humano");
    expect(lido?.grau).toBe("consenso");
    const item = lido?.itens[0];
    expect(item?.tipo === "ficha" ? item.situacao.tipo : null).toBe("verificada");
    const aprovada = (
      await superusuario.query(
        "select grau from acervo.aprovacao_afirmacao where afirmacao_id = $1",
        [c.afirmacao],
      )
    ).rows[0];
    expect(aprovada.grau).toBe("consenso");
    // Marcar o Grau de IA depois não altera a aprovação humana.
    expect(await marcarGrau(c.afirmacao, "disputada", 2)).toBe("marcada");
    expect(
      (
        await superusuario.query(
          "select grau from acervo.aprovacao_afirmacao where afirmacao_id = $1",
          [c.afirmacao],
        )
      ).rows[0].grau,
    ).toBe("consenso");
    expect((await lerComoEstudo([c.afirmacao])).get(c.afirmacao)?.origem).toBe("humano");
  });
});

describe.skipIf(emNeon())("lista e busca", () => {
  it("a ficha publicada por IA aparece na lista e na busca com a marca; a sem marca nem verificação não aparece em lugar nenhum", async () => {
    const marcada = await carregarFicha();
    const solta = await carregarFicha();
    const verificada = await carregarFicha();
    await marcarFicha(marcada.fonteId);
    await verificarFichaParaTeste(ambiente, verificada.slug);

    const lista = await listarFontesPorNivel(null);
    const linhas = lista.grupos.flatMap((g) => g.fontes);
    const da = (slug: string) => linhas.find((l) => l.slug === slug);
    expect(da(marcada.slug)?.revisadaPorIa).toBe(true);
    expect(da(verificada.slug)?.revisadaPorIa).toBe(false);
    expect(da(solta.slug)).toBeUndefined();
    expect(lista.grupos.find((g) => g.nivel === "academica")?.comFichaDeIa).toBe(true);

    const busca = await buscarNoAcervo({ termo: "carregador de rascunhos" });
    const fichas = busca.resultados.filter((r) => r.tipo === "ficha");
    expect(fichas.find((r) => r.fonteSlug === marcada.slug)?.revisadaPorIa).toBe(true);
    expect(fichas.find((r) => r.fonteSlug === verificada.slug)?.revisadaPorIa).toBe(false);
    expect(fichas.find((r) => r.fonteSlug === solta.slug)).toBeUndefined();
  });
});

describe.skipIf(emNeon())("concorrência: a função trava a ficha antes de ler o hash", () => {
  it("duas marcações concorrentes da mesma ficha convergem (uma marca, uma inalterada)", async () => {
    const f = await carregarFicha();
    const hash = await hashDaFicha(f.fonteId);
    const chamar = (c: pg.Client) =>
      c.query<{ r: string }>("select acervo.publicar_ficha_revisada_por_ia($1::uuid, $2, 1) as r", [
        f.fonteId,
        hash,
      ]);
    const [a, b] = await Promise.all([chamar(carga), chamar(cargaB)]);
    expect([a.rows[0]?.r, b.rows[0]?.r].sort()).toEqual(["inalterada", "marcada"]);
    expect(
      await contar(
        "select count(*)::int as n from acervo.publicacao_ia_ficha where ficha_id = $1",
        [f.fonteId],
      ),
    ).toBe(1);
  });

  it("uma marcação concorrente com mudança de item NÃO deixa marca sobre hash velho (40001 depois que a mudança confirma)", async () => {
    const f = await carregarFicha();
    const velho = await hashDaFicha(f.fonteId);
    await cargaB.query("begin");
    try {
      // A mudança em curso escreve (e trava) a linha da ficha pelo gatilho do hash.
      await cargaB.query(
        "update acervo.ficha_item set texto_pt = 'Mudado em paralelo.' where id = $1",
        [f.itens[0]],
      );
      let resultado: "pendente" | { code?: string } | "ok" = "pendente";
      const pendente = cargaC
        .query("select acervo.publicar_ficha_revisada_por_ia($1::uuid, $2, 1)", [f.fonteId, velho])
        .then(() => {
          resultado = "ok";
        })
        .catch((erro: { code?: string }) => {
          resultado = erro;
        });
      await new Promise((r) => setTimeout(r, 700));
      // A marcação espera a mudança: ainda não terminou.
      expect(resultado).toBe("pendente");
      await cargaB.query("commit");
      await pendente;
      expect(resultado).toMatchObject({ code: "40001" });
    } finally {
      await cargaB.query("rollback").catch(() => {});
    }
    expect(
      await contar(
        "select count(*)::int as n from acervo.publicacao_ia_ficha where ficha_id = $1",
        [f.fonteId],
      ),
    ).toBe(0);
    expect((await leituraDoApp(f.slug)).app.ficha).toBe(0);
  });
});
