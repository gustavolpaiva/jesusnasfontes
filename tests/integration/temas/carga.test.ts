import { readFile } from "node:fs/promises";
import path from "node:path";
import pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from "vitest";
import { parse } from "yaml";
import { carregarTemas } from "../../../scripts/temas/carregar";
import { type DadosTemas, RAIZ_PADRAO } from "../../../scripts/temas/validar";
import { urlDoPapel } from "../../../src/db/url";
import {
  esquemaNotasDoTema,
  esquemaTemas,
  hashDaNota,
  hashDoGlossario,
  type NotaDoArquivo,
} from "../../../src/modules/temas/esquema";
import {
  type BancoDeExecucao,
  criarBancoPreparado,
  removerBancoDeExecucao,
} from "../../support/banco-local";

// Banco descartável exclusivo deste arquivo. A carga usa jnf_carga, como o comando real.
const emNeon = () => inject("alvoBanco") === "neon";
let banco: BancoDeExecucao | undefined;
let dono: pg.Client;
let carga: pg.Client;
let linhas: string[];
const HASH = "0".repeat(64);

function item<T>(lista: readonly T[], indice: number): T {
  const valor = lista[indice];
  if (valor === undefined) throw new Error("fixture incompleta");
  return valor;
}

async function fixture() {
  const pasta = path.join(RAIZ_PADRAO, "tests/fixtures/temas");
  const temas = esquemaTemas.parse(parse(await readFile(path.join(pasta, "temas.yaml"), "utf8")));
  const arquivo = esquemaNotasDoTema.parse(
    parse(await readFile(path.join(pasta, "tema-de-teste.yaml"), "utf8")),
  );
  item(temas, 0).id = "sermao-do-monte";
  item(temas, 0).nome = "Sermão do Monte";
  arquivo.tema = "sermao-do-monte";
  // Ficha e texto integral pertencem a Fontes diferentes no banco.
  for (const n of arquivo.notas) {
    for (const c of n.citacoes) if (c.alvo === "paragrafo") c.fonte = "obra-integral-teste";
    if (n.conferencia) n.conferencia.hash = hashDaNota(n);
  }
  if (arquivo.glossario?.conferencia)
    arquivo.glossario.conferencia.hash = hashDoGlossario(arquivo.glossario.termos);
  return { temas, arquivos: [arquivo] };
}

const carregar = (dados: DadosTemas) =>
  carregarTemas(dados, { cliente: carga, escrever: (l) => linhas.push(l) });
const carimbar = (n: NotaDoArquivo) => {
  if (!n.conferencia) throw new Error("nota da fixture sem conferência");
  n.conferencia.hash = hashDaNota(n);
};

async function estado() {
  const resultado: Record<string, unknown> = {};
  for (const tabela of ["tema", "tema_estudo", "tema_termo", "nota", "nota_citacao"])
    resultado[tabela] = (await dono.query(`select * from conteudo.${tabela} order by 1, 2`)).rows;
  return resultado;
}

async function semearAlvos() {
  await dono.query(
    `insert into acervo.ficha_item
    (id, ficha_id, tipo, ordem, texto_pt, pagina_inicio, pagina_fim, confianca, conteudo_hash)
    select 'obra-de-teste/trecho-1', id, 'trecho', 1, 'Item sintético', 1, 1, 'alta', $1
    from acervo.fonte where slug = 'obra-de-teste' on conflict do nothing`,
    [HASH],
  );
  await dono.query(`insert into acervo.fonte_paragrafo (id, secao_id, ordem, texto, ref, idioma)
    values ('obra-integral-teste/p-1', 'obra-integral-teste/secao', 1,
    'texto literal do paragrafo de teste', 'p-1', 'en') on conflict do nothing`);
}

beforeAll(async () => {
  if (emNeon()) return;
  const preparado = await criarBancoPreparado();
  banco = preparado.banco;
  dono = new pg.Client({ connectionString: banco.url });
  await dono.connect();
  carga = new pg.Client({
    connectionString: urlDoPapel("carga", { agrupada: false }, preparado.env),
  });
  await carga.connect();
  await dono.query(
    "insert into acervo.livro (numero, nome, abreviacao, capitulos) values (40, 'Mateus', 'Mt', 28) on conflict do nothing",
  );
  for (const [id, capitulo, numero] of [
    [40005003, 5, 3],
    [40005022, 5, 22],
    [40006009, 6, 9],
  ])
    await dono.query(
      "insert into acervo.versiculo (id, livro, capitulo, numero) values ($1, 40, $2, $3) on conflict do nothing",
      [id, capitulo, numero],
    );
  await dono.query(
    "insert into conteudo.trilha (id, nome, ordem, descricao) values ('trilha-teste', 'Trilha de teste', 1, 'Teste')",
  );
  for (const [i, slug] of ["estudo-um", "estudo-dois"].entries())
    await dono.query(
      `insert into conteudo.estudo (slug, trilha_id, ordem, titulo, recorte, corpo_md, conteudo_hash)
      values ($1, 'trilha-teste', $2, 'Estudo sintético', 'devocional', 'Corpo de teste', $3)`,
      [slug, i + 1, HASH],
    );
  await dono.query(`insert into acervo.fonte (slug, nivel, titulo, tipo_texto, obra_protegida)
    values ('obra-de-teste', 'academica', 'Ficha sintética', 'ficha', true)`);
  await dono.query(
    `insert into acervo.ficha (fonte_id, edicao_consultada, tese_pt, conteudo_hash)
    select id, 'Edição de teste', 'Tese de teste', $1 from acervo.fonte where slug = 'obra-de-teste'`,
    [HASH],
  );
  await dono.query(`insert into acervo.fonte (slug, nivel, titulo, tipo_texto, licenca, origem_url)
    values ('obra-integral-teste', 'primaria', 'Texto sintético', 'integral', 'dominio-publico', 'https://example.invalid/fonte')`);
  await dono.query(`insert into acervo.fonte_secao (id, fonte_id, ordem, titulo, slug)
    select 'obra-integral-teste/secao', id, 1, 'Seção de teste', 'secao'
    from acervo.fonte where slug = 'obra-integral-teste'`);
}, 120_000);

beforeEach(async () => {
  if (emNeon()) return;
  linhas = [];
  await dono.query("delete from conteudo.tema");
  await semearAlvos();
});

afterAll(async () => {
  await carga?.end();
  await dono?.end();
  if (banco) await removerBancoDeExecucao(banco.nome);
});

describe.skipIf(emNeon())("carga dos Temas como papel de carga", () => {
  it("é idempotente: duas cargas mantêm todas as linhas, inclusive o carimbo do Tema", async () => {
    const dados = await fixture();
    expect(await carregar(dados)).toBe(0);
    const antes = await estado();
    expect(await carregar(dados)).toBe(0);
    expect(await estado()).toEqual(antes);
    expect(
      (await dono.query("select transliteracao from conteudo.nota where id = 'nota-palavra-teste'"))
        .rows,
    ).toEqual([{ transliteracao: "makarios" }]);
    expect(
      (await dono.query("select count(*)::integer as n from conteudo.nota_citacao")).rows,
    ).toEqual([{ n: 3 }]);
  });

  it("revisão menor pula sem mudar linhas, mesmo com hash antigo divergente", async () => {
    const dados = await fixture();
    item(dados.arquivos, 0).revisao = 2;
    expect(await carregar(dados)).toBe(0);
    const antes = await estado();
    item(dados.arquivos, 0).revisao = 1;
    item(item(dados.arquivos, 0).notas, 0).texto = "Texto alterado depois da conferência.";
    expect(await carregar(dados)).toBe(0);
    expect(linhas).toContain("pulado: sermao-do-monte: revisão menor que a do banco");
    expect(await estado()).toEqual(antes);
  });

  it("sem arquivo de notas carrega só o Tema e os Estudos", async () => {
    const dados = await fixture();
    dados.arquivos = [];
    expect(await carregar(dados)).toBe(0);
    expect(
      (await dono.query("select count(*)::integer as n from conteudo.tema_estudo")).rows,
    ).toEqual([{ n: 2 }]);
    expect((await dono.query("select * from conteudo.nota")).rows).toEqual([]);
  });

  it("sem conferência ou nao-sustenta imprime pendente e sai 0; retira a versão antiga", async () => {
    const dados = await fixture();
    expect(await carregar(dados)).toBe(0);
    const n = item(item(dados.arquivos, 0).notas, 0);
    if (!n.conferencia) throw new Error("fixture sem conferência");
    n.conferencia.veredito = "nao-sustenta";
    expect(await carregar(dados)).toBe(0);
    expect(linhas).toContain("pendente: nota-palavra-teste");
    expect(linhas).toContain("pendente: nota-pendente-teste");
    expect((await dono.query("select id from conteudo.nota order by id")).rows).toEqual([
      { id: "nota-variante-teste" },
    ]);
  });

  it("hash divergente sai 1 e desfaz todo o Tema sem imprimir texto da nota", async () => {
    const dados = await fixture();
    expect(await carregar(dados)).toBe(0);
    const antes = await estado();
    const n = item(item(dados.arquivos, 0).notas, 1);
    n.texto = "Texto alterado depois da conferência.";
    expect(await carregar(dados)).toBe(1);
    expect(linhas).toContain(`o texto mudou depois da conferência: ${n.id}`);
    expect(linhas.join("\n")).not.toContain(n.texto);
    expect(await estado()).toEqual(antes);
  });

  it.each(["ficha", "paragrafo"])("alvo %s ausente sai 3 e recusa a nota inteira", async (alvo) => {
    const dados = await fixture();
    expect(await carregar(dados)).toBe(0);
    if (alvo === "ficha")
      await dono.query("delete from acervo.ficha_item where id = 'obra-de-teste/trecho-1'");
    else
      await dono.query("delete from acervo.fonte_paragrafo where id = 'obra-integral-teste/p-1'");
    expect(await carregar(dados)).toBe(3);
    const id = alvo === "ficha" ? "nota-palavra-teste" : "nota-variante-teste";
    expect(linhas).toContain(`recusada: ${id}: alvo ausente`);
    expect((await dono.query("select id from conteudo.nota where id = $1", [id])).rowCount).toBe(0);
  });

  it("nota retirada some só do seu Tema; reordenar notas não viola unicidade", async () => {
    const dados = await fixture();
    expect(await carregar(dados)).toBe(0);
    await dono.query(
      "insert into conteudo.tema (id, nome, resumo, revisao) values ('outro-tema', 'Outro Tema', 'Teste', 1)",
    );
    await dono.query(`insert into conteudo.nota select
      'nota-outro-tema', 'outro-tema', tipo, versiculo_inicio, versiculo_fim, ordem, titulo, resumo, texto,
      termo, transliteracao, eco_lingua, eco_transliteracao, eco_glosa, testemunhos, grau,
      proposta_fornecedor, proposta_modelo, conferida_fornecedor, conferida_modelo, conferida_em, conteudo_hash
      from conteudo.nota where id = 'nota-palavra-teste'`);
    item(dados.arquivos, 0).notas.reverse();
    expect(await carregar(dados)).toBe(0);
    item(dados.arquivos, 0).notas = item(dados.arquivos, 0).notas.filter(
      (n) => n.id !== "nota-palavra-teste",
    );
    expect(await carregar(dados)).toBe(0);
    expect((await dono.query("select id from conteudo.nota order by id")).rows).toEqual([
      { id: "nota-outro-tema" },
      { id: "nota-variante-teste" },
    ]);
    expect(
      (await dono.query("select * from conteudo.nota_citacao where nota_id = 'nota-palavra-teste'"))
        .rows,
    ).toEqual([]);
  });

  it("21 notas sai 1 sem mutação no banco", async () => {
    const dados = await fixture();
    expect(await carregar(dados)).toBe(0);
    const antes = await estado();
    const a = item(dados.arquivos, 0);
    a.notas = Array.from({ length: 21 }, (_, i) => ({ ...item(a.notas, 2), id: `nota-${i}` }));
    expect(await carregar(dados)).toBe(1);
    expect(await estado()).toEqual(antes);
  });

  it("Estudo ausente no banco sai 1 e desfaz a transação", async () => {
    const dados = await fixture();
    item(dados.temas, 0).estudos.push("estudo-inexistente");
    expect(await carregar(dados)).toBe(1);
    expect((await dono.query("select * from conteudo.tema")).rows).toEqual([]);
  });

  it("glossário com hash divergente sai 1; pendente não publica termos", async () => {
    const dados = await fixture();
    const g = item(dados.arquivos, 0).glossario;
    if (!g?.conferencia) throw new Error("fixture sem glossário");
    g.conferencia.hash = HASH;
    expect(await carregar(dados)).toBe(1);
    expect((await dono.query("select * from conteudo.tema")).rows).toEqual([]);
    g.conferencia = null;
    expect(await carregar(dados)).toBe(0);
    expect(linhas).toContain("pendente: sermao-do-monte: glossário");
    expect((await dono.query("select * from conteudo.tema_termo")).rows).toEqual([]);
  });

  it("colisão de id com outro Tema sai 1 sem transferir nem apagar a nota", async () => {
    const dados = await fixture();
    expect(await carregar(dados)).toBe(0);
    await dono.query(
      "insert into conteudo.tema (id, nome, resumo, revisao) values ('outro-tema', 'Outro Tema', 'Teste', 1)",
    );
    await dono.query(
      "update conteudo.nota set tema_id = 'outro-tema' where id = 'nota-palavra-teste'",
    );
    const antes = await estado();
    carimbar(item(item(dados.arquivos, 0).notas, 0));
    expect(await carregar(dados)).toBe(1);
    expect(linhas).toContain("id de nota já pertence a outro Tema");
    expect(await estado()).toEqual(antes);
  });
});
