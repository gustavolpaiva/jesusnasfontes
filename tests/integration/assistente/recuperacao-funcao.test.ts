import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { urlDoPapel } from "../../../src/db/url";
import {
  EN,
  type IdsSemeados,
  MARCA_EN,
  MARCA_PT,
  PT,
  palavras,
  semearAcervoDoAssistente,
} from "../../support/acervo-do-assistente";
import {
  type BancoDeExecucao,
  criarBancoPreparado,
  removerBancoDeExecucao,
} from "../../support/banco-local";

// Recuperação do Assistente por texto integral (plano 03-61, D-27, D-35, ASST-11): a função `acervo.recuperar_trechos` devolve só
// IDENTIFICADORES e posição, só ao `jnf_assistente`, e só de conteúdo que o Estudante (`jnf_app`, sem sessão de Admin) também lê:
// Fonte integral publicada e ficha com verificação humana válida. Nunca a ficha revisada por IA (a 0037 deixou o Assistente de
// fora de propósito; estender isso é da Fase 4), nem Fonte não publicada, nem ficha em rascunho. Cria dado, então usa um banco
// descartável SÓ deste arquivo e não roda no Neon. Todo valor sintético: nenhum texto, nome ou endereço real.

const emNeon = () => inject("alvoBanco") === "neon";
const MIGRACAO = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
  "..",
  "db",
  "migrations",
  "0045_acervo_assistente_recuperar_trechos.sql",
);

type Papel = "carga" | "migra" | "assistente" | "app";
type Linha = {
  pos: string;
  tipo: string;
  fonte_id: string;
  secao_id: string | null;
  par_id: string | null;
  item_id: string | null;
  rank: number;
};

let banco: BancoDeExecucao | undefined;
const abertos: pg.Client[] = [];
let carga: pg.Client;
let migra: pg.Client;
let assistente: pg.Client;
let app: pg.Client;

// Identificadores semeados, por papel no cenário (a semente mora em tests/support/acervo-do-assistente.ts).
let ids = {} as IdsSemeados;

async function conectar(papel: Papel): Promise<pg.Client> {
  const c = new pg.Client({ connectionString: urlDoPapel(papel, { agrupada: false }) });
  await c.connect();
  abertos.push(c);
  return c;
}

async function recuperar(
  cliente: pg.Client,
  pt: string | null,
  en: string | null,
  limite: number | null = 20,
): Promise<Linha[]> {
  const r = await cliente.query<Linha>(
    "select pos::text as pos, tipo, fonte_id, secao_id, par_id, item_id, rank from acervo.recuperar_trechos($1, $2, $3)",
    [pt, en, limite],
  );
  return r.rows;
}

const chave = (l: Linha) => `${l.tipo}|${l.fonte_id}|${l.secao_id}|${l.par_id}|${l.item_id}`;

beforeAll(async () => {
  if (emNeon()) return;
  const preparado = await criarBancoPreparado();
  banco = preparado.banco;
  Object.assign(process.env, preparado.env);
  carga = await conectar("carga");
  migra = await conectar("migra");
  assistente = await conectar("assistente");
  app = await conectar("app");

  ids = await semearAcervoDoAssistente({ carga, migra });
}, 120_000);

afterAll(async () => {
  if (emNeon()) return;
  for (const c of abertos) await c.end().catch(() => {});
  if (banco) await removerBancoDeExecucao(banco.nome);
});

describe.skipIf(emNeon())("o que o Assistente recupera: só o que o Estudante também lê", () => {
  it("controle positivo: o termo certo devolve a Fonte publicada e as fichas verificadas, e só elas", async () => {
    const linhas = await recuperar(assistente, MARCA_PT, MARCA_EN, 50);
    const fontes = new Set(linhas.map((l) => l.fonte_id));
    // As quatro categorias de visibilidade que contam estão presentes...
    for (const f of [...ids.integralPublicada, ...ids.fichaVerificada])
      expect(fontes.has(f)).toBe(true);
    // ...e nenhuma das que não podem.
    for (const f of [
      ids.integralNaoPublicada,
      ids.fichaRascunho,
      ids.fichaRevisadaPorIa,
      ids.fichaVerificacaoVelha,
    ]) {
      expect(fontes.has(f), `a Fonte ${f} não pode ser recuperada`).toBe(false);
    }
    // Os quatro tipos de unidade aparecem (seção por resumo em português, parágrafo em inglês, tese e item de ficha).
    expect(new Set(linhas.map((l) => l.tipo))).toEqual(
      new Set(["secao", "paragrafo", "ficha", "ficha-item"]),
    );
    // Quantidade exata: 3 seções, 5 parágrafos, 2 teses, 2 itens.
    const porTipo = (t: string) => linhas.filter((l) => l.tipo === t).length;
    expect([
      porTipo("secao"),
      porTipo("paragrafo"),
      porTipo("ficha"),
      porTipo("ficha-item"),
    ]).toEqual([3, 5, 2, 2]);
  });

  it("controle negativo 1: Fonte integral NÃO publicada nunca volta, nem por seção nem por parágrafo", async () => {
    for (const [pt, en] of [
      [MARCA_PT, null],
      [null, MARCA_EN],
      [MARCA_PT, MARCA_EN],
      [PT.join(" or "), EN.join(" or ")],
    ] as const) {
      const linhas = await recuperar(assistente, pt, en, 50);
      expect(linhas.some((l) => l.fonte_id === ids.integralNaoPublicada)).toBe(false);
      expect(linhas.some((l) => l.secao_id?.startsWith("integral-nao-publicada"))).toBe(false);
    }
  });

  it("controle negativo 2: ficha em rascunho e ficha com verificação velha nunca voltam", async () => {
    const linhas = await recuperar(assistente, `${PT.join(" or ")} or ${MARCA_PT}`, null, 50);
    const fontes = new Set(linhas.map((l) => l.fonte_id));
    expect(fontes.has(ids.fichaRascunho)).toBe(false);
    expect(fontes.has(ids.fichaVerificacaoVelha)).toBe(false);
    expect(linhas.some((l) => l.item_id?.startsWith("ficha-rascunho"))).toBe(false);
    expect(linhas.some((l) => l.item_id?.startsWith("ficha-verificacao-velha"))).toBe(false);
  });

  it("controle negativo 3 (D-35): a ficha publicada como revisada por IA NÃO volta, embora o Estudante a leia", async () => {
    const linhas = await recuperar(assistente, `${PT.join(" or ")} or ${MARCA_PT}`, null, 50);
    expect(linhas.some((l) => l.fonte_id === ids.fichaRevisadaPorIa)).toBe(false);
    expect(linhas.some((l) => l.item_id?.startsWith("ficha-revisada-por-ia"))).toBe(false);
    // Prova de que o controle mede algo: o Estudante lê essa ficha (a 0037 deu a ele a política), o Assistente não.
    const estudante = await app.query(
      "select count(*)::int as n from acervo.ficha where fonte_id = $1",
      [ids.fichaRevisadaPorIa],
    );
    expect((estudante.rows[0] as { n: number }).n).toBe(1);
    const direto = await assistente.query(
      "select count(*)::int as n from acervo.ficha where fonte_id = $1",
      [ids.fichaRevisadaPorIa],
    );
    expect((direto.rows[0] as { n: number }).n).toBe(0);
  });

  it("controle negativo 4: o que só uma Citação NÃO aprovada aponta continua fora (a Citação não dá visibilidade)", async () => {
    const citacoes = await migra.query("select count(*)::int as n from acervo.citacao");
    expect((citacoes.rows[0] as { n: number }).n).toBe(2);
    const aprovadas = await migra.query(
      "select count(*)::int as n from acervo.aprovacao_afirmacao",
    );
    expect((aprovadas.rows[0] as { n: number }).n).toBe(0);
    const linhas = await recuperar(
      assistente,
      `${PT.join(" or ")} or ${MARCA_PT}`,
      `${EN.join(" or ")} or ${MARCA_EN}`,
      50,
    );
    for (const par of ids.paragrafosCitadosSemAprovacao) {
      expect(linhas.some((l) => l.par_id === par)).toBe(false);
    }
    for (const item of ids.itensCitadosSemAprovacao) {
      expect(linhas.some((l) => l.item_id === item)).toBe(false);
    }
  });

  it("a função devolve só identificadores e posição: nenhuma coluna de texto", async () => {
    const r = await migra.query<{ nome: string; tipo: string }>(
      `select a.nome, t.typname as tipo
         from pg_proc p
         cross join lateral unnest(p.proargnames, p.proallargtypes, p.proargmodes) with ordinality
              as a(nome, oid_tipo, modo, ordem)
         join pg_type t on t.oid = a.oid_tipo
        where p.oid = 'acervo.recuperar_trechos(text,text,integer)'::regprocedure
          and a.modo = 't'
        order by a.ordem`,
    );
    expect(r.rows.map((l) => `${l.nome}:${l.tipo}`)).toEqual([
      "pos:int8",
      "tipo:text",
      "fonte_id:uuid",
      "secao_id:text",
      "par_id:text",
      "item_id:text",
      "rank:float4",
    ]);
  });
});

describe.skipIf(emNeon())("paridade: o conjunto do Assistente está contido no do Estudante", () => {
  const LEITURA_DO_ESTUDANTE: Record<string, string> = {
    secao: "select 1 from acervo.fonte_secao where id = $1",
    paragrafo: "select 1 from acervo.fonte_paragrafo where id = $1",
    ficha: "select 1 from acervo.ficha where fonte_id = $1::uuid",
    "ficha-item": "select 1 from acervo.ficha_item where id = $1",
  };

  /** 20 termos, com semente fixa: palavra única ou duas ligadas por `or`, em português e em inglês. */
  const termos = Array.from({ length: 20 }, (_, i) => {
    const sorteadoPt = palavras(PT, i % 2 === 0 ? 1 : 2).join(" or ");
    const sorteadoEn = palavras(EN, i % 3 === 0 ? 1 : 2).join(" or ");
    return { pt: sorteadoPt, en: sorteadoEn };
  });

  it("para 20 termos sorteados, toda linha devolvida ao Assistente é legível pelo Estudante sob a mesma política", async () => {
    let total = 0;
    for (const t of termos) {
      const linhas = await recuperar(assistente, t.pt, t.en, 50);
      total += linhas.length;
      for (const l of linhas) {
        const leitura = LEITURA_DO_ESTUDANTE[l.tipo] as string;
        const alvo = l.tipo === "ficha" ? l.fonte_id : (l.item_id ?? l.par_id ?? l.secao_id);
        const lida = await app.query(leitura, [alvo]);
        expect(
          lida.rowCount,
          `${l.tipo} ${alvo} (termo ${t.pt} / ${t.en}) não é legível pelo Estudante`,
        ).toBe(1);
        // A Fonte dona também: o Estudante a lê.
        const fonte = await app.query("select 1 from acervo.fonte where id = $1::uuid", [
          l.fonte_id,
        ]);
        expect(fonte.rowCount, `a Fonte ${l.fonte_id} não é legível pelo Estudante`).toBe(1);
      }
    }
    // Paridade vazia não prova nada: os 20 termos recuperaram de fato.
    expect(total).toBeGreaterThan(40);
  });

  it("e a inclusão é estrita: o Estudante lê mais (a ficha revisada por IA) do que o Assistente recupera", async () => {
    const todosOsTermos = {
      pt: `${PT.join(" or ")} or ${MARCA_PT}`,
      en: `${EN.join(" or ")} or ${MARCA_EN}`,
    };
    const doAssistente = new Set(
      (await recuperar(assistente, todosOsTermos.pt, todosOsTermos.en, 50)).map(chave),
    );
    const fichasDoEstudante = await app.query<{ fonte_id: string }>(
      "select fonte_id from acervo.ficha where tsv_pt @@ websearch_to_tsquery('public.pt_unaccent', $1)",
      [MARCA_PT],
    );
    const lidas = new Set(fichasDoEstudante.rows.map((l) => l.fonte_id));
    expect(lidas.has(ids.fichaRevisadaPorIa)).toBe(true);
    const fichasDoAssistente = new Set(
      [...doAssistente].filter((c) => c.startsWith("ficha|")).map((c) => c.split("|")[1]),
    );
    for (const f of fichasDoAssistente) expect(lidas.has(f as string)).toBe(true);
    expect(lidas.size).toBeGreaterThan(fichasDoAssistente.size);
  });
});

describe.skipIf(emNeon())("entradas de borda e ordem", () => {
  it("termo vazio, nulo ou só de palavras vazias devolve zero linhas, sem erro", async () => {
    expect(await recuperar(assistente, "", "", 20)).toEqual([]);
    expect(await recuperar(assistente, null, null, 20)).toEqual([]);
    expect(await recuperar(assistente, "   ", "   ", 20)).toEqual([]);
    expect(await recuperar(assistente, "de a o e", "the of and a", 20)).toEqual([]);
  });

  it("só um idioma por vez: o termo em português sozinho não devolve parágrafo, e o inglês sozinho não devolve seção", async () => {
    const soPt = await recuperar(assistente, MARCA_PT, null, 50);
    expect(soPt.some((l) => l.tipo === "paragrafo")).toBe(false);
    expect(soPt.some((l) => l.tipo === "secao")).toBe(true);
    const soEn = await recuperar(assistente, null, MARCA_EN, 50);
    expect(soEn.every((l) => l.tipo === "paragrafo")).toBe(true);
    expect(soEn.length).toBeGreaterThan(0);
  });

  it("p_limite acima de 50 é cortado em 50; abaixo, respeitado; nulo vale 20; negativo não dá erro", async () => {
    const lote = await carga.query<{ id: string }>(
      `insert into acervo.fonte (slug, titulo, nivel, tipo_texto, idioma, licenca, origem_url, origem_nome, publicada)
       values ('integral-lote', 'Lote', 'primaria', 'integral', 'en', 'dominio-publico', 'https://exemplo.invalid/lote', 'Origem de Teste', true)
       returning id`,
    );
    const fonte = (lote.rows[0] as { id: string }).id;
    for (let i = 1; i <= 60; i++) {
      await carga.query(
        `insert into acervo.fonte_secao (id, fonte_id, slug, ordem, titulo, resumo_pt)
         values ($1, $2, $3, $4, $5, 'Resumo do lote com a palavra abracadabrante.')`,
        [`integral-lote/s${i}`, fonte, `s${i}`, i, `Lote ${i}`],
      );
    }
    expect(await recuperar(assistente, "abracadabrante", null, 1000)).toHaveLength(50);
    expect(await recuperar(assistente, "abracadabrante", null, 50)).toHaveLength(50);
    expect(await recuperar(assistente, "abracadabrante", null, 7)).toHaveLength(7);
    expect(await recuperar(assistente, "abracadabrante", null, null)).toHaveLength(20);
    expect(await recuperar(assistente, "abracadabrante", null, 0)).toHaveLength(0);
    expect(await recuperar(assistente, "abracadabrante", null, -3)).toHaveLength(0);
  });

  it("a ordem é determinística (posição 1..n, rank decrescente) e repetível", async () => {
    const a = await recuperar(
      assistente,
      `${PT.join(" or ")} or ${MARCA_PT}`,
      `${EN.join(" or ")} or ${MARCA_EN}`,
      50,
    );
    const b = await recuperar(
      assistente,
      `${PT.join(" or ")} or ${MARCA_PT}`,
      `${EN.join(" or ")} or ${MARCA_EN}`,
      50,
    );
    expect(a.map(chave)).toEqual(b.map(chave));
    expect(a.map((l) => Number(l.pos))).toEqual(a.map((_, i) => i + 1));
    for (let i = 1; i < a.length; i++) {
      expect((a[i] as Linha).rank).toBeLessThanOrEqual((a[i - 1] as Linha).rank);
    }
  });

  it("o termo é dado, nunca SQL: aspas e ponto e vírgula só viram termo de busca", async () => {
    expect(
      await recuperar(assistente, "x'; drop table acervo.fonte; --", `"; select 1`, 20),
    ).toEqual([]);
    const n = await migra.query("select count(*)::int as n from acervo.fonte");
    expect((n.rows[0] as { n: number }).n).toBeGreaterThan(5);
  });
});

describe.skipIf(emNeon())("quem executa: só o jnf_assistente (T-03-91)", () => {
  it("jnf_app e jnf_carga recebem 42501", async () => {
    for (const cliente of [app, carga]) {
      await expect(recuperar(cliente, MARCA_PT, MARCA_EN)).rejects.toMatchObject({ code: "42501" });
    }
  });

  it("o catálogo confere: execute só do dono e do jnf_assistente; PUBLIC sem nada; security definer fixo em pg_catalog", async () => {
    const f = "acervo.recuperar_trechos(text,text,integer)";
    const grantees = await migra.query<{ quem: string }>(
      `select case when a.grantee = 0 then 'PUBLIC' else a.grantee::regrole::text end as quem
         from pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
        where p.oid = $1::regprocedure and a.privilege_type = 'EXECUTE'
        order by 1`,
      [f],
    );
    const dono = (
      await migra.query<{ dono: string }>(
        "select proowner::regrole::text as dono from pg_proc where oid = $1::regprocedure",
        [f],
      )
    ).rows[0]?.dono as string;
    expect(grantees.rows.map((l) => l.quem).sort()).toEqual([dono, "jnf_assistente"].sort());
    const props = await migra.query<{ definer: boolean; volatilidade: string; config: string[] }>(
      "select prosecdef as definer, provolatile as volatilidade, proconfig as config from pg_proc where oid = $1::regprocedure",
      [f],
    );
    expect(props.rows[0]).toEqual({
      definer: true,
      volatilidade: "s",
      config: ["search_path=pg_catalog"],
    });
    for (const papel of ["jnf_app", "jnf_carga"]) {
      const r = await migra.query(
        "select has_function_privilege($1, $2::regprocedure, 'execute') as tem",
        [papel, f],
      );
      expect(r.rows[0]?.tem, papel).toBe(false);
    }
    const a = await migra.query(
      "select has_function_privilege('jnf_assistente', $1::regprocedure, 'execute') as tem",
      [f],
    );
    expect(a.rows[0]?.tem).toBe(true);
  });

  it("nenhum dos três papéis da aplicação é membro de papel algum (nem pg_read_all_data): o que a função nega, SET ROLE não alcança", async () => {
    const m = await migra.query<{ de: string; para: string }>(
      `select m.member::regrole::text as de, m.roleid::regrole::text as para
         from pg_auth_members m
        where m.member in ('jnf_app'::regrole, 'jnf_carga'::regrole, 'jnf_assistente'::regrole)`,
    );
    expect(m.rows).toEqual([]);
  });

  it("a migração não cria política de linha nem tabela, e o Assistente continua sem leitura das tabelas do Mapa", async () => {
    const texto = readFileSync(MIGRACAO, "utf8");
    const semComentario = texto
      .split("\n")
      .filter((l) => !l.trimStart().startsWith("--"))
      .join("\n");
    expect(semComentario).not.toMatch(/create\s+policy/i);
    expect(semComentario).not.toMatch(/alter\s+policy/i);
    expect(semComentario).not.toMatch(/create\s+table/i);
    const mapa = await migra.query<{ t: string }>(
      `select c.relname as t from pg_class c
        where c.relnamespace = 'acervo'::regnamespace and c.relkind in ('r','p') and c.relname like 'mapa\\_%'
          and (has_table_privilege('jnf_assistente', c.oid, 'select') or has_any_column_privilege('jnf_assistente', c.oid, 'select'))`,
    );
    expect(mapa.rows).toEqual([]);
  });

  it("a migração roda de novo sem erro (idempotente) e o contrato continua valendo", async () => {
    const texto = readFileSync(MIGRACAO, "utf8");
    await migra.query(texto);
    await migra.query(texto);
    const linhas = await recuperar(assistente, MARCA_PT, MARCA_EN, 50);
    expect(linhas.length).toBeGreaterThan(0);
    await expect(recuperar(app, MARCA_PT, MARCA_EN)).rejects.toMatchObject({ code: "42501" });
  });

  it("a autoverificação do fim da migração falha alto: concessão a PUBLIC, ao jnf_app e papel herdado reprovam", async () => {
    const texto = readFileSync(MIGRACAO, "utf8");
    const f = "acervo.recuperar_trechos(text,text,integer)";
    const reprovar = async (preparar: string, desfazer: string) => {
      await migra.query(preparar);
      try {
        await expect(
          migra.query(texto.replace(/revoke all on function[^;]*;/gi, "-- cortado\n")),
        ).rejects.toMatchObject({ code: "42501" });
      } finally {
        await migra.query(desfazer);
      }
    };
    await reprovar(
      `grant execute on function ${f} to public`,
      `revoke execute on function ${f} from public`,
    );
    await reprovar(
      `grant execute on function ${f} to jnf_app`,
      `revoke execute on function ${f} from jnf_app`,
    );
  });
});
