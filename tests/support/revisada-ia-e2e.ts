import pg from "pg";
import { carregarRascunhos } from "../../scripts/acervo/carregar-rascunhos";
import { urlDoPapel } from "../../src/db/url";
import { interpretarFichaYaml } from "../../src/modules/acervo/schemas";
import { aprovarPelaFuncao, inserirCitacoes, LUCAS_2_7 } from "./citacao-e2e";
import { removerFichas, semearFichas } from "./ficha-e2e";
import { escrever } from "./login-e2e";

// Dados de TESTE do estado "publicada como revisada por IA" (plano 02-28, D-25). Tudo é sintético: obra inventada, Citações
// para ela e para uma Passagem. A marca de ficha e a de Grau nascem SEMPRE pelas funções reais do banco, chamadas como
// `jnf_carga` (o papel que o passo do build usa); a aprovação humana, quando o teste precisa dela, pela função real
// (`aprovarPelaFuncao`). Nenhuma marca, aprovação ou verificação é inserida direto.
//
// Os dois projetos do Playwright (celular e computador) rodam o mesmo arquivo AO MESMO TEMPO no mesmo banco: cada um usa os
// SEUS Estudos de Pontos centrais (uma ou duas Afirmações cada, que nenhum outro teste lê) e as SUAS fichas (sufixo no slug).

export const ESTUDOS_DE_IA: Record<string, readonly [string, string, string, string]> = {
  celular: [
    "a-ceia-e-o-lava-pes",
    "entrada-em-jerusalem-e-o-templo",
    "o-anuncio-do-reino",
    "a-cruz",
  ],
  computador: [
    "getsemani-e-o-julgamento",
    "o-maior-e-o-que-serve",
    "autoridade-para-perdoar-e-mandar",
    "ressurreicao-e-envio",
  ],
};

/** O papel de cada cenário, na ordem dos Estudos acima. */
export const PAPEIS_DE_IA = [
  "ficha-ia", // Citação de item de ficha SÓ revisada por IA, Grau de IA (o rótulo na Citação da ficha e no Grau)
  "varias-ia", // Passagem + ficha de IA, Grau de IA: o painel com duas Citações
  "ficha-verificada", // ficha VERIFICADA de verdade com Grau de IA: "Verificada em" e o rótulo só do Grau
  "humano-vence", // ficha verificada, Grau de IA E aprovação humana: a aprovação vence, sem rótulo
] as const;
export type PapelDeIa = (typeof PAPEIS_DE_IA)[number];

export type SemeadoDeIa = {
  sufixo: string;
  estudos: Record<PapelDeIa, string>;
  afirmacoes: Record<PapelDeIa, string>;
  /** A segunda Afirmação do Estudo da Cruz ou da Ressurreição: sem marca nenhuma, continua "Fonte em preparação". */
  semMarca: string;
  fichas: { ia: string; titulo: string; verificada: string };
  /** O que a busca e a lista acham desta ficha: a tese. */
  termoDaTese: string;
};

export const TESE_DA_FICHA_DE_IA =
  "Esta obra inventada sustenta, só para o teste, que um inventário copiado duas vezes preserva todas as contas.";

type FichaPronta = Record<string, unknown>;

function fichaDeIa(slug: string, titulo: string): FichaPronta {
  return {
    slug,
    titulo,
    autor: "Autora de Teste",
    ano: 2002,
    editora: "Editora de Teste",
    // O mesmo formato do que o passo do build grava: derivado de editora e ano, começando por "A confirmar".
    edicao_consultada: "A confirmar: Editora de Teste, 2002",
    estado: "rascunho",
    origem_do_rascunho: "memoria-do-modelo",
    idioma_trechos: "pt",
    tese_pt: TESE_DA_FICHA_DE_IA,
    limites_pt: "Obra inventada para teste: nada nela é fato histórico.",
    serve_a: [],
    itens: [
      {
        tipo: "argumento",
        texto_pt: "Primeiro argumento da obra de teste revisada por IA, numa frase só.",
        pagina: "21-30",
        confianca: "media",
      },
      {
        tipo: "argumento",
        texto_pt: "Segundo argumento da obra de teste revisada por IA.",
        pagina: "44",
        confianca: "baixa",
      },
    ],
  };
}

async function comCliente<T>(
  papel: "carga" | "dono",
  fn: (c: pg.Client) => Promise<T>,
): Promise<T> {
  const url =
    papel === "dono"
      ? (process.env.DATABASE_URL_OWNER as string)
      : urlDoPapel("carga", { agrupada: false }, process.env);
  const c = new pg.Client({ connectionString: url });
  await c.connect();
  try {
    return await fn(c);
  } finally {
    await c.end().catch(() => {});
  }
}

/** Carrega UMA ficha de teste como rascunho (obra inventada) e devolve o slug. */
export async function semearFichaDeIa(slug: string, titulo: string): Promise<string> {
  await comCliente("carga", async (c) => {
    await carregarRascunhos(
      [interpretarFichaYaml(JSON.stringify(fichaDeIa(slug, titulo)), `${slug}.yaml`)],
      { cliente: c },
    );
  });
  return slug;
}

/** Marca a ficha como revisada por IA pela função do banco (como o passo do build faz). Devolve o resultado da função. */
export async function marcarFichaIa(slug: string, revisao = 1): Promise<string> {
  return comCliente("carga", async (c) => {
    const f = await c.query<{ id: string; hash: string }>(
      `select o.id, fi.conteudo_hash as hash from acervo.fonte o join acervo.ficha fi on fi.fonte_id = o.id
        where o.slug = $1`,
      [slug],
    );
    const l = f.rows[0];
    if (!l) throw new Error(`marcarFichaIa: ficha ${slug} não existe`);
    const r = await c.query<{ r: string }>(
      "select acervo.publicar_ficha_revisada_por_ia($1::uuid, $2, $3) as r",
      [l.id, l.hash, revisao],
    );
    return (r.rows[0] as { r: string }).r;
  });
}

/** Marca o Grau de uma Afirmação pela função do banco (hashes lidos do banco agora, como o passo do build os lê). */
export async function marcarGrauIa(afirmacao: string, grau: string, revisao = 1): Promise<string> {
  const h = await comCliente("dono", async (d) =>
    d.query<{ texto: string; conjunto: string }>(
      "select a.texto_hash as texto, acervo.hash_citacoes(a.id) as conjunto from acervo.afirmacao a where a.id = $1",
      [afirmacao],
    ),
  );
  const l = h.rows[0];
  if (!l) throw new Error(`marcarGrauIa: Afirmação ${afirmacao} não existe`);
  return comCliente("carga", async (c) => {
    const r = await c.query<{ r: string }>(
      "select acervo.publicar_grau_revisado_por_ia($1, $2, $3, $4, $5) as r",
      [afirmacao, l.texto, grau, l.conjunto, revisao],
    );
    return (r.rows[0] as { r: string }).r;
  });
}

async function afirmacoesDoEstudo(slug: string): Promise<string[]> {
  return comCliente("dono", async (c) => {
    const r = await c.query<{ id: string }>(
      `select a.id from acervo.afirmacao a join conteudo.estudo e on e.id = a.estudo_id
        where e.slug = $1 order by a.ordem`,
      [slug],
    );
    return r.rows.map((l) => l.id);
  });
}

export async function semearRevisadasIa(projeto: string): Promise<SemeadoDeIa> {
  const nomes = ESTUDOS_DE_IA[projeto] ?? ESTUDOS_DE_IA.celular;
  if (!nomes) throw new Error("semearRevisadasIa: projeto sem Estudos");
  const sufixo = `ia-${projeto}`;
  const estudos = Object.fromEntries(PAPEIS_DE_IA.map((p, i) => [p, nomes[i] as string])) as Record<
    PapelDeIa,
    string
  >;
  const listas = await Promise.all(nomes.map((e) => afirmacoesDoEstudo(e)));
  const afirmacoes = Object.fromEntries(
    PAPEIS_DE_IA.map((p, i) => [p, listas[i]?.[0] as string]),
  ) as Record<PapelDeIa, string>;
  const semMarca = listas[3]?.[1] as string;
  if (Object.values(afirmacoes).some((a) => !a) || !semMarca)
    throw new Error(`semearRevisadasIa: faltam Afirmações nos Estudos ${nomes.join(", ")}`);

  // A ficha só revisada por IA (nunca verificada) e uma ficha verificada de verdade (pelas funções reais, as de `ficha-e2e`).
  const titulo = `Obra de Teste Revisada por IA ${projeto}`;
  const slugIa = await semearFichaDeIa(`ficha-ia-${projeto}`, titulo);
  await marcarFichaIa(slugIa);
  const verificadas = await semearFichas(sufixo);
  const verificada = verificadas.slugs.completa;
  const itemIa = `${slugIa}/argumento-1`;
  const itemVerificado = `${verificada}/argumento-1`;

  await inserirCitacoes(afirmacoes["ficha-ia"], [{ tipo: "ficha", item: itemIa, idioma: "pt" }]);
  await marcarGrauIa(afirmacoes["ficha-ia"], "disputada");

  await inserirCitacoes(afirmacoes["varias-ia"], [
    { tipo: "passagem", ...LUCAS_2_7 },
    { tipo: "ficha", item: itemIa, idioma: "pt" },
  ]);
  await marcarGrauIa(afirmacoes["varias-ia"], "consenso");

  await inserirCitacoes(afirmacoes["ficha-verificada"], [{ tipo: "ficha", item: itemVerificado }]);
  await marcarGrauIa(afirmacoes["ficha-verificada"], "posicao-majoritaria");

  await inserirCitacoes(afirmacoes["humano-vence"], [{ tipo: "ficha", item: itemVerificado }]);
  await marcarGrauIa(afirmacoes["humano-vence"], "disputada");
  await aprovarPelaFuncao(afirmacoes["humano-vence"], "consenso");

  return {
    sufixo,
    estudos,
    afirmacoes,
    semMarca,
    fichas: { ia: slugIa, titulo, verificada },
    termoDaTese: "inventário",
  };
}

/** Tira o que `semearRevisadasIa` pôs (como dono: nenhum papel da aplicação tem delete nas tabelas de marca e de aprovação). */
export async function removerRevisadasIa(semeado: SemeadoDeIa): Promise<void> {
  const ids = Object.values(semeado.afirmacoes);
  await comCliente("dono", async (c) => {
    await c.query(
      "delete from acervo.publicacao_ia_afirmacao where afirmacao_id = any($1::text[])",
      [ids],
    );
    await c.query("delete from acervo.aprovacao_afirmacao where afirmacao_id = any($1::text[])", [
      ids,
    ]);
    await c.query("delete from acervo.citacao where afirmacao_id = any($1::text[])", [ids]);
  });
  await escrever(
    "delete from acervo.ficha where fonte_id = (select id from acervo.fonte where slug = $1)",
    [semeado.fichas.ia],
  );
  await escrever("delete from acervo.fonte where slug = $1", [semeado.fichas.ia]);
  await removerFichas(semeado.sufixo);
}

// ───────────────────────── a varredura (acessibilidade, reflow, teclado, cinza) ─────────────────────────

/** O Estudo da varredura com Citação de IA: nenhum outro teste de e2e o lê (só um teste de integração, em banco próprio). */
export const ESTUDO_DE_IA_DA_VARREDURA = "quem-voces-dizem-que-eu-sou";

/**
 * Semeia, UMA vez por banco, uma ficha de IA e a Citação de IA do Estudo da varredura. Idempotente e seguro entre processos
 * (trava de aconselhamento): vários processos de varredura chamam isto e só o primeiro grava. Devolve o slug da ficha e do Estudo.
 */
export async function semearRevisadaIaDaVarredura(): Promise<{ ficha: string; estudo: string }> {
  const ficha = "ficha-ia-varredura";
  await comCliente("dono", async (dono) => {
    await dono.query("select pg_advisory_lock(280228)");
    try {
      const ja = await dono.query("select 1 from acervo.fonte where slug = $1", [ficha]);
      if (ja.rowCount) return;
      await semearFichaDeIa(ficha, "Obra de Teste Revisada por IA Varredura");
      await marcarFichaIa(ficha);
      const [afirmacao] = await afirmacoesDoEstudo(ESTUDO_DE_IA_DA_VARREDURA);
      if (!afirmacao) throw new Error("o Estudo da varredura de IA não tem Afirmação");
      await inserirCitacoes(afirmacao, [
        { tipo: "passagem", ...LUCAS_2_7 },
        { tipo: "ficha", item: `${ficha}/argumento-1`, idioma: "pt" },
      ]);
      await marcarGrauIa(afirmacao, "posicao-majoritaria");
    } finally {
      await dono.query("select pg_advisory_unlock(280228)");
    }
  });
  return { ficha, estudo: ESTUDO_DE_IA_DA_VARREDURA };
}
