import { type SQL, sql } from "drizzle-orm";
import { comAcervo } from "@/db/com-acervo";
import { MARCA_FIM, MARCA_INICIO } from "@/modules/caderno/marcas";
import { CONJUNTO_DA_BIBLIA, EDICAO_PADRAO } from "@/modules/texto/passagem";

// Busca por palavra do Mapa (MAPA-01, D-19, D-10, plano 03-31), sobre a coluna gerada `tsv_mapa` da migração
// 0040: só os versículos da edição exibida dos quatro evangelhos guardam vetor, então a restrição aos evangelhos
// e à edição é da própria coluna — uma palavra de Atos ou da outra edição nunca casa. A edição consultada é a
// exibida (`conjunto_dados.edicao_exibida`); se a coluna não tem vetor nenhum para ela, a edição foi trocada sem
// a migração nova e a função lança o erro de rótulo (nunca devolve lista vazia em silêncio).
//
// O resultado agrupa por Passagem: a seção da Harmonia de Robertson (`mapa_pericope_trecho`, uma por evangelho) quando o versículo
// cai em uma, senão o capítulo; a ordem é a canônica (a primeira chave do grupo) e a página é de 20 GRUPOS
// (D-19), com a contagem de versículos e de Passagens para a tela. O filtro "só falas de Jesus" inclui os
// estados `jesus` e `parcial` de `mapa_fala` (D-10) e cada versículo traz o seu estado.
//
// O versículo vai INTEIRO, realçado por `ts_headline` com `HighlightAll=true` e as marcas SENTINELA do Caderno,
// retiradas do texto de origem antes (o componente divide o trecho nelas e põe `<mark>` só em pedaços de texto;
// o texto bíblico nunca vira HTML).
//
// O termo e tudo o mais vão ao banco POR PARÂMETRO; nada é concatenado em texto de SQL. O termo é privado (o
// que alguém procura nos evangelhos pode revelar crença): este módulo não o põe em log, em erro nem em URL.
// `lexemasExtras` são lexemas simples do dicionário palavra→lema (D-12), ligados por OU à consulta — nunca
// texto livre do Estudante (a expansão pela família do dicionário é do plano 32).

export const POR_PAGINA_BUSCA_MAPA = 20;
/** Teto do deslocamento (em GRUPOS): ninguém pagina além disto; a Server Action recusa acima dele. */
const DESLOCAMENTO_MAX = 10_000;

/**
 * A edição exibida não tem vetor nenhum na coluna gerada: ela foi trocada sem a migração que refaz a coluna
 * (0040). Erro de RÓTULO — a mensagem é uma constante, nunca carrega o termo nem dado do banco.
 */
export class ErroMapaBuscaSemVetor extends Error {
  constructor() {
    super("MAPA_BUSCA_SEM_VETOR_DA_EDICAO_EXIBIDA");
    this.name = "ErroMapaBuscaSemVetor";
  }
}

/** Estado da fala de Jesus no versículo (D-10); versículo sem linha em `mapa_fala` conta como "nao". */
export type FalaDoVersiculo = "jesus" | "parcial" | "nao";

export type VersiculoAchadoNoMapa = {
  /** Chave canônica BBCCCVVV. */
  chave: number;
  /** O versículo INTEIRO, com `MARCA_INICIO`/`MARCA_FIM` em volta de cada achado; dividir com `dividirTrecho`. */
  texto: string;
  fala: FalaDoVersiculo;
};

/** Um grupo de versículos: a seção de Robertson, ou o capítulo quando o versículo não cai em seção nenhuma. */
export type PassagemDaBusca = {
  /** Id da seção de Robertson (`mapa_pericope.id`); `null` no grupo de capítulo. */
  pericopeId: string | null;
  /** Título da seção (em português, senão o original em inglês); `null` no grupo de capítulo. */
  titulo: string | null;
  /** O título da seção vem da harmonia transcrita por IA (D-34): a tela o marca com o rótulo próprio. */
  tituloPropostoPorIa: boolean;
  /** Primeira e última chave do grupo: a referência ("João 2", "Mateus 14:13-21") é composta pela tela. */
  inicio: number;
  fim: number;
  versiculos: VersiculoAchadoNoMapa[];
};

export type PaginaDaBuscaDoMapa = {
  passagens: PassagemDaBusca[];
  /** Versículos que casam com o termo e o filtro, no total (não só nesta página). */
  totalVersiculos: number;
  /** Passagens (grupos) que casam, no total: a paginação é de grupos. */
  totalPassagens: number;
  /** Quantas Passagens ainda faltam depois desta página. */
  restante: number;
  /** O `deslocamento` da próxima página; `null` na última. */
  proximo: number | null;
};

export type PedidoDaBuscaDoMapa = {
  termo: string;
  /** Quando verdadeiro, só versículos com fala `jesus` ou `parcial` (D-10). */
  somenteFalas?: boolean;
  /** Deslocamento em GRUPOS (Passagens), não em versículos. */
  deslocamento?: number;
  /** Lexemas simples do dicionário (D-12), ligados por OU à consulta; nunca texto do Estudante. */
  lexemasExtras?: readonly string[];
};

const VAZIA: PaginaDaBuscaDoMapa = {
  passagens: [],
  totalVersiculos: 0,
  totalPassagens: 0,
  restante: 0,
  proximo: null,
};

// O versículo inteiro realçado: `HighlightAll=true` devolve o documento todo com cada achado marcado (sem janela
// de palavras — o versículo é a unidade da lista).
const OPCOES_DO_REALCE = `StartSel=${MARCA_INICIO}, StopSel=${MARCA_FIM}, HighlightAll=true`;
const MARCAS = `${MARCA_INICIO}${MARCA_FIM}`;

type Linha = {
  total_grupos: string | number;
  total_versiculos: string | number;
  grupo: string;
  pericope_id: string | null;
  pericope_titulo: string | null;
  versiculo_id: number;
  fala: string | null;
  texto: string | null;
};

/**
 * A consulta inteira, sem executar. Separada para o teste ler o SQL da MESMA consulta que roda no banco e provar
 * que o termo vai só por parâmetro. `termo` já vem limpo; `lexemasExtras` já vêm do dicionário.
 */
export function consultaDaBuscaDoMapa({
  termo,
  textoId,
  somenteFalas,
  deslocamento,
  lexemasExtras,
}: {
  termo: string;
  textoId: string;
  somenteFalas: boolean;
  deslocamento: number;
  lexemasExtras?: readonly string[];
}): SQL {
  const extras = (lexemasExtras ?? []).map((l) => l.trim()).filter((l) => l !== "");
  const consulta =
    extras.length > 0
      ? sql`websearch_to_tsquery('public.pt_unaccent', ${termo}) || to_tsquery('public.pt_unaccent', ${extras.join(" | ")})`
      : sql`websearch_to_tsquery('public.pt_unaccent', ${termo})`;
  const filtroFalas = somenteFalas ? sql`and mf.estado in ('jesus', 'parcial')` : sql``;
  // A seção do versículo: dos trechos que o cobrem (em prática disjuntos), o mais curto — o mais específico.
  // O grupo é a seção DENTRO de um evangelho (`id:BB`: a mesma seção de Robertson reúne trechos paralelos de vários evangelhos, e
  // um grupo que cruza livro não tem endereço de Passagem, achado do Codex no plano 03-38), senão `capitulo:BB:CCC`. O realce (`ts_headline`) roda só sobre as linhas da
  // página final, depois do `limit` dos grupos. A chave é inteira: a divisão e o resto são exatos.
  return sql`
    with q as (
      select ${consulta} as consulta
    ),
    achados as (
      select tv.versiculo_id,
             translate(tv.conteudo, ${MARCAS}, '') as texto_limpo,
             mf.estado as fala,
             mp.id as pericope_id,
             coalesce(mp.titulo_pt, mp.titulo_en) as pericope_titulo,
             coalesce(mp.id || ':' || (tv.versiculo_id / 1000000)::text,
                      'capitulo:' || (tv.versiculo_id / 1000000)::text
                                  || ':' || ((tv.versiculo_id / 1000) % 1000)::text) as grupo
        from acervo.texto_versiculo tv
        cross join q
        left join lateral (
          select mpt.pericope_id
            from acervo.mapa_pericope_trecho mpt
           where mpt.evangelho = tv.versiculo_id / 1000000
             and tv.versiculo_id between mpt.inicio and mpt.fim
           order by mpt.fim - mpt.inicio
           limit 1
        ) pt on true
        left join acervo.mapa_pericope mp on mp.id = pt.pericope_id
        left join acervo.mapa_fala mf on mf.versiculo_id = tv.versiculo_id
       where tv.texto_id = ${textoId}
         and tv.tsv_mapa @@ q.consulta
         ${filtroFalas}
    ),
    grupos as (
      select grupo, min(versiculo_id) as pos
        from achados
       group by grupo
    ),
    pagina as (
      select g.grupo, g.pos,
             (select count(*) from grupos)::int as total_grupos,
             (select count(*) from achados)::int as total_versiculos
        from grupos g
       order by g.pos
       limit ${POR_PAGINA_BUSCA_MAPA} offset ${deslocamento}
    )
    select p.total_grupos, p.total_versiculos,
           a.grupo, a.pericope_id, a.pericope_titulo, a.versiculo_id, a.fala,
           ts_headline('public.pt_unaccent', a.texto_limpo, q.consulta, ${OPCOES_DO_REALCE}) as texto
      from pagina p
      join achados a on a.grupo = p.grupo
      cross join q
     order by p.pos, a.versiculo_id`;
}

function falaDe(estado: string | null): FalaDoVersiculo {
  return estado === "jesus" || estado === "parcial" ? estado : "nao";
}

/**
 * Uma página da busca do Mapa. `termo` vazio, só de palavras vazias ("de") ou que nada casa devolve a página
 * vazia (nunca erro). Erro de banco sobe como erro: o chamador registra só o contexto. Erro de rótulo quando a
 * edição exibida não tem vetor na coluna gerada (troca de edição sem migração).
 */
export async function buscarNoMapa({
  termo: bruto,
  somenteFalas = false,
  deslocamento = 0,
  lexemasExtras,
}: PedidoDaBuscaDoMapa): Promise<PaginaDaBuscaDoMapa> {
  const termo = bruto.replaceAll("\u0000", "").trim();
  if (termo === "") return VAZIA;
  const desloc = Number.isInteger(deslocamento)
    ? Math.min(Math.max(deslocamento, 0), DESLOCAMENTO_MAX)
    : 0;

  return comAcervo(async (tx) => {
    const lida = (
      await tx.execute<{ edicao: string | null }>(
        sql`select edicao_exibida as edicao from acervo.conjunto_dados where id = ${CONJUNTO_DA_BIBLIA}`,
      )
    ).rows[0]?.edicao;
    const textoId = `blivre-${lida ?? EDICAO_PADRAO}`;
    const temVetor =
      (
        await tx.execute<{ existe: boolean }>(
          sql`select exists(
                select 1 from acervo.texto_versiculo
                 where texto_id = ${textoId} and tsv_mapa <> ''::tsvector
              ) as existe`,
        )
      ).rows[0]?.existe === true;
    if (!temVetor) throw new ErroMapaBuscaSemVetor();

    const linhas = (
      await tx.execute<Linha>(
        consultaDaBuscaDoMapa({
          termo,
          textoId,
          somenteFalas,
          deslocamento: desloc,
          lexemasExtras,
        }),
      )
    ).rows;

    const passagens: PassagemDaBusca[] = [];
    const porGrupo = new Map<string, PassagemDaBusca>();
    let totalPassagens = 0;
    let totalVersiculos = 0;
    for (const l of linhas) {
      totalPassagens = Number(l.total_grupos);
      totalVersiculos = Number(l.total_versiculos);
      let grupo = porGrupo.get(l.grupo);
      if (grupo === undefined) {
        grupo = {
          pericopeId: l.pericope_id,
          titulo: l.pericope_titulo,
          tituloPropostoPorIa: l.pericope_id !== null && l.pericope_titulo !== null,
          inicio: l.versiculo_id,
          fim: l.versiculo_id,
          versiculos: [],
        };
        porGrupo.set(l.grupo, grupo);
        passagens.push(grupo);
      }
      grupo.fim = l.versiculo_id;
      grupo.versiculos.push({
        chave: l.versiculo_id,
        texto: l.texto ?? "",
        fala: falaDe(l.fala),
      });
    }
    const depois = desloc + passagens.length;
    return {
      passagens,
      totalVersiculos,
      totalPassagens,
      restante: Math.max(0, totalPassagens - depois),
      proximo: depois < totalPassagens ? depois : null,
    };
  });
}
