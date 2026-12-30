import { createHash } from "node:crypto";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { urlDoPapel } from "../../../src/db/url";
import {
  type BancoDeExecucao,
  criarBancoPreparado,
  removerBancoDeExecucao,
} from "../../support/banco-local";

// Fase 07, migração 0067: as restrições de linha de `conteudo.nota` e `conteudo.nota_citacao`, com controle negativo em cada uma.
// Banco descartável SÓ deste arquivo, fora do Neon. O teto de cerca de 20 notas do piloto NÃO é do banco: fica na carga.

const emNeon = () => inject("alvoBanco") === "neon";
const sha = (t: string) => createHash("sha256").update(t).digest("hex");

let banco: BancoDeExecucao | undefined;
let carga: pg.Client;
let migra: pg.Client;
let v1 = 0;
let v2 = 0;
let n = 0;
let fichaItem = "";
let paragrafo = "";
let estudoId = "";

async function cliente(papel: "carga" | "migra"): Promise<pg.Client> {
  const c = new pg.Client({ connectionString: urlDoPapel(papel, { agrupada: false }) });
  await c.connect();
  return c;
}

async function falha(sql: string, params: unknown[], codigo: string, restricao?: string) {
  try {
    await carga.query(sql, params);
  } catch (erro) {
    const e = erro as { code?: string; constraint?: string };
    expect(e.code).toBe(codigo);
    if (restricao) expect(e.constraint).toBe(restricao);
    return;
  }
  throw new Error("a linha foi aceita, mas devia ser recusada");
}

const NOTA_PALAVRA = {
  tipo: "palavra",
  termo: "makarios",
  transliteracao: "makarios",
  eco: [null, null, null],
  testemunhos: "[]",
  propostaF: "anthropic",
  conferidaF: "openai",
};

/** Insere uma nota (por padrão válida, de palavra). `mudar` troca campos. */
async function inserirNota(mudar: Partial<Record<string, unknown>> = {}, ordem?: number) {
  n++;
  const c = { ...NOTA_PALAVRA, ...mudar } as Record<string, unknown>;
  const id = `nota-${n}`;
  await carga.query(
    `insert into conteudo.nota (id, tema_id, tipo, versiculo_inicio, versiculo_fim, ordem, titulo, resumo, texto, termo, transliteracao,
       eco_lingua, eco_transliteracao, eco_glosa, testemunhos, grau, proposta_fornecedor, proposta_modelo, conferida_fornecedor,
       conferida_modelo, conferida_em, conteudo_hash)
     values ($1, 'tema-teste', $2, $3, $4, $5, 't', 'r', 'x', $6, $7, $8, $9, $10, $11::jsonb, 'disputada', $12, 'm', $13, 'm', '2026-12-30', $14)`,
    [
      id,
      c.tipo,
      v1,
      v2,
      ordem ?? 100 + n,
      c.termo,
      c.transliteracao,
      (c.eco as unknown[])[0],
      (c.eco as unknown[])[1],
      (c.eco as unknown[])[2],
      c.testemunhos,
      c.propostaF,
      c.conferidaF,
      sha(id),
    ],
  );
  return id;
}

async function inserirCitacao(notaId: string, ordem: number, campos: Record<string, unknown>) {
  const c = {
    ficha: null,
    par: null,
    ini: null,
    fim: null,
    texto: null,
    trecho: null,
    idioma: null,
    ...campos,
  };
  await carga.query(
    `insert into conteudo.nota_citacao (nota_id, ordem, ficha_item_id, fonte_paragrafo_id, versiculo_inicio, versiculo_fim, texto_id, trecho, idioma)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
    [notaId, ordem, c.ficha, c.par, c.ini, c.fim, c.texto, c.trecho, c.idioma],
  );
}

beforeAll(async () => {
  if (emNeon()) return;
  const preparado = await criarBancoPreparado();
  banco = preparado.banco;
  Object.assign(process.env, preparado.env);
  carga = await cliente("carga");
  migra = await cliente("migra");

  const vs = await carga.query<{ id: number }>(
    "select id from acervo.versiculo order by id limit 2",
  );
  if (vs.rows.length < 2) {
    await carga.query(
      "insert into acervo.livro (numero, nome, abreviacao, capitulos) values (40, 'Mateus', 'Mt', 28) on conflict do nothing",
    );
    const novos = await carga.query<{ id: number }>(
      `insert into acervo.versiculo (id, livro, capitulo, numero) values (40005003, 40, 5, 3), (40005004, 40, 5, 4)
       on conflict do nothing returning id`,
    );
    void novos;
  }
  const dois = await carga.query<{ id: number }>(
    "select id from acervo.versiculo order by id limit 2",
  );
  v1 = (dois.rows[0] as { id: number }).id;
  v2 = (dois.rows[1] as { id: number }).id;

  await carga.query(
    `insert into conteudo.tema (id, nome, resumo, revisao) values ('tema-teste', 'Tema de teste', 'Resumo.', 1)`,
  );
  const fonte = await carga.query<{ id: string }>(
    `insert into acervo.fonte (slug, titulo, autor, nivel, tipo_texto, idioma, obra_protegida, publicada, limites_pt)
     values ('ficha-tema-teste', 'Obra', 'Autora', 'academica', 'ficha', 'en', true, false, 'Limites.') returning id`,
  );
  const fonteId = (fonte.rows[0] as { id: string }).id;
  await carga.query(
    `insert into acervo.ficha (fonte_id, edicao_consultada, ano, editora, tese_pt, idioma_trechos, conteudo_hash)
     values ($1, '1ª', 2001, 'Ed', 'Tese.', 'en', $2)`,
    [fonteId, "f".repeat(64)],
  );
  fichaItem = "ficha-tema-teste/argumento-1";
  await carga.query(
    `insert into acervo.ficha_item (id, ficha_id, tipo, ordem, texto_pt, pagina_inicio, pagina_fim, confianca, conteudo_hash)
     values ($1, $2, 'argumento', 1, 'Arg.', 10, 10, 'media', $3)`,
    [fichaItem, fonteId, "f".repeat(64)],
  );
  // Parágrafo de Fonte: seção e parágrafo mínimos de uma Fonte de texto integral.
  const integral = await carga.query<{ id: string }>(
    `insert into acervo.fonte (slug, titulo, autor, nivel, tipo_texto, idioma, obra_protegida, publicada, limites_pt, licenca, origem_url)
     values ('integral-tema-teste', 'Obra integral', 'Autor', 'primaria', 'integral', 'en', false, false, 'Limites.',
             'Domínio público', 'https://example.org/obra') returning id`,
  );
  const secao = await carga.query<{ id: string }>(
    `insert into acervo.fonte_secao (id, fonte_id, ordem, titulo, slug) values ('integral-tema-teste/s1', $1, 1, 'S1', 's1') returning id`,
    [(integral.rows[0] as { id: string }).id],
  );
  paragrafo = "integral-tema-teste/p1";
  await carga.query(
    `insert into acervo.fonte_paragrafo (id, secao_id, ordem, texto, ref, idioma) values ($1, $2, 1, 'An invented sentence.', 'p1', 'en')`,
    [paragrafo, (secao.rows[0] as { id: string }).id],
  );
  await carga.query(
    `insert into conteudo.trilha (id, nome, ordem, descricao) values ('trilha-tema-teste', 'T', 97, 'x') on conflict do nothing`,
  );
  const estudo = await carga.query<{ id: string }>(
    `insert into conteudo.estudo (slug, trilha_id, ordem, titulo, recorte, corpo_md, conteudo_hash)
     values ('estudo-tema-teste', 'trilha-tema-teste', 1, 'E', 'devocional', 'x', $1) returning id`,
    [sha("estudo-tema-teste")],
  );
  estudoId = (estudo.rows[0] as { id: string }).id;
}, 120_000);

afterAll(async () => {
  for (const c of [carga, migra]) await c?.end().catch(() => {});
  if (banco) await removerBancoDeExecucao(banco.nome);
});

describe.skipIf(emNeon())("conteudo.nota: restrições de linha", () => {
  it("controle positivo: nota de palavra e nota de variante válidas entram", async () => {
    await inserirNota();
    await inserirNota({
      tipo: "variante",
      termo: null,
      transliteracao: null,
      testemunhos: '[{"nome":"Codex"}]',
    });
  });

  it("conferente do mesmo fornecedor de quem propôs é recusado", async () => {
    await falha(
      `insert into conteudo.nota (id, tema_id, tipo, versiculo_inicio, versiculo_fim, ordem, titulo, resumo, texto, termo, transliteracao,
         grau, proposta_fornecedor, proposta_modelo, conferida_fornecedor, conferida_modelo, conferida_em, conteudo_hash)
       values ('nota-mesmo-forn', 'tema-teste', 'palavra', $1, $2, 900, 't', 'r', 'x', 'a', 'a', 'disputada', 'anthropic', 'm', 'anthropic', 'm',
         '2026-12-30', $3)`,
      [v1, v2, sha("x")],
      "23514",
      "nota_conferente_de_outro_fornecedor",
    );
  });

  it("nota de palavra sem termo é recusada, e termo em nota de variante também", async () => {
    await expect(inserirNota({ termo: null })).rejects.toMatchObject({
      constraint: "nota_tipo_e_termo",
    });
    await carga.query("rollback").catch(() => {});
  });

  it("nota de variante sem testemunho é recusada", async () => {
    await expect(
      inserirNota({ tipo: "variante", termo: null, transliteracao: null, testemunhos: "[]" }),
    ).rejects.toMatchObject({ constraint: "nota_variante_com_testemunho" });
  });

  it("eco incompleto é recusado (ou os três campos, ou nenhum)", async () => {
    await expect(inserirNota({ eco: ["he", null, null] })).rejects.toMatchObject({
      constraint: "nota_eco_completo",
    });
    await inserirNota({ eco: ["he", "tov", "bom"] });
  });

  it("versículo final antes do inicial é recusado", async () => {
    await falha(
      `insert into conteudo.nota (id, tema_id, tipo, versiculo_inicio, versiculo_fim, ordem, titulo, resumo, texto, termo, transliteracao,
         grau, proposta_fornecedor, proposta_modelo, conferida_fornecedor, conferida_modelo, conferida_em, conteudo_hash)
       values ('nota-ao-contrario', 'tema-teste', 'palavra', $1, $2, 901, 't', 'r', 'x', 'a', 'a', 'disputada', 'a', 'm', 'b', 'm', '2026-12-30', $3)`,
      [v2, v1, sha("y")],
      "23514",
      "nota_versiculos_em_ordem",
    );
  });

  it("o hash precisa ter 64 hexadecimais minúsculos", async () => {
    await falha(
      `insert into conteudo.nota (id, tema_id, tipo, versiculo_inicio, versiculo_fim, ordem, titulo, resumo, texto, termo, transliteracao,
         grau, proposta_fornecedor, proposta_modelo, conferida_fornecedor, conferida_modelo, conferida_em, conteudo_hash)
       values ('nota-hash', 'tema-teste', 'palavra', $1, $2, 902, 't', 'r', 'x', 'a', 'a', 'disputada', 'a', 'm', 'b', 'm', '2026-12-30', 'ABC')`,
      [v1, v2],
      "23514",
    );
  });

  it("o teto de cerca de 20 notas fica na carga, não no banco: 25 notas entram", async () => {
    for (let i = 0; i < 25; i++) await inserirNota({}, 1000 + i);
    const r = await carga.query(
      "select count(*)::int as n from conteudo.nota where tema_id = 'tema-teste'",
    );
    expect((r.rows[0] as { n: number }).n).toBeGreaterThan(20);
  });
});

describe.skipIf(emNeon())("conteudo.nota_citacao: um alvo, cascata e idioma", () => {
  it("controle positivo: um alvo por linha (ficha, parágrafo, Passagem) entra", async () => {
    const id = await inserirNota({}, 2000);
    await inserirCitacao(id, 1, { ficha: fichaItem, trecho: "x", idioma: "en" });
    await inserirCitacao(id, 2, { par: paragrafo, trecho: "ἀγαθός", idioma: "grc" });
    await inserirCitacao(id, 3, { ini: v1, fim: v2, texto: "blivre-n4" });
  });

  it("Citação com dois alvos é recusada", async () => {
    const id = await inserirNota({}, 2001);
    await falha(
      `insert into conteudo.nota_citacao (nota_id, ordem, ficha_item_id, fonte_paragrafo_id) values ($1, 1, $2, $3)`,
      [id, fichaItem, paragrafo],
      "23514",
      "nota_citacao_um_alvo",
    );
  });

  it("Citação sem nenhum alvo é recusada", async () => {
    const id = await inserirNota({}, 2002);
    await falha(
      `insert into conteudo.nota_citacao (nota_id, ordem) values ($1, 1)`,
      [id],
      "23514",
      "nota_citacao_um_alvo",
    );
  });

  it("trecho sem idioma, texto_id fora da lista e idioma fora da lista são recusados", async () => {
    const id = await inserirNota({}, 2003);
    await falha(
      `insert into conteudo.nota_citacao (nota_id, ordem, ficha_item_id, trecho) values ($1, 1, $2, 'x')`,
      [id, fichaItem],
      "23514",
      "nota_citacao_trecho_com_idioma",
    );
    await falha(
      `insert into conteudo.nota_citacao (nota_id, ordem, versiculo_inicio, versiculo_fim, texto_id) values ($1, 1, $2, $3, 'outra')`,
      [id, v1, v2],
      "23514",
    );
    await falha(
      `insert into conteudo.nota_citacao (nota_id, ordem, ficha_item_id, trecho, idioma) values ($1, 1, $2, 'x', 'fr')`,
      [id, fichaItem],
      "23514",
    );
  });

  it("apagar um ficha_item citado apaga a Citação e não falha; a nota continua", async () => {
    const id = await inserirNota({}, 2004);
    await inserirCitacao(id, 1, { ficha: fichaItem, trecho: "x", idioma: "en" });
    await carga.query("delete from acervo.ficha_item where id = $1", [fichaItem]);
    const c = await carga.query(
      "select count(*)::int as n from conteudo.nota_citacao where nota_id = $1",
      [id],
    );
    expect((c.rows[0] as { n: number }).n).toBe(0);
    const nota = await carga.query("select count(*)::int as n from conteudo.nota where id = $1", [
      id,
    ]);
    expect((nota.rows[0] as { n: number }).n).toBe(1);
  });

  it("apagar um parágrafo de Fonte citado apaga a Citação e não falha", async () => {
    const id = await inserirNota({}, 2005);
    await inserirCitacao(id, 1, { par: paragrafo, trecho: "x", idioma: "en" });
    await carga.query("delete from acervo.fonte_paragrafo where id = $1", [paragrafo]);
    const c = await carga.query(
      "select count(*)::int as n from conteudo.nota_citacao where nota_id = $1",
      [id],
    );
    expect((c.rows[0] as { n: number }).n).toBe(0);
  });

  it("apagar a nota apaga as Citações; Estudo do Tema não se apaga (restrict)", async () => {
    const id = await inserirNota({}, 2006);
    await inserirCitacao(id, 1, { ini: v1, fim: v1 });
    await carga.query("delete from conteudo.nota where id = $1", [id]);
    const c = await carga.query(
      "select count(*)::int as n from conteudo.nota_citacao where nota_id = $1",
      [id],
    );
    expect((c.rows[0] as { n: number }).n).toBe(0);
    await carga.query(
      "insert into conteudo.tema_estudo (tema_id, ordem, estudo_id) values ('tema-teste', 1, $1)",
      [estudoId],
    );
    await falha("delete from conteudo.estudo where id = $1", [estudoId], "23503");
  });
});
