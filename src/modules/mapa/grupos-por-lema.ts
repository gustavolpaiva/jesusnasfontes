import { sql } from "drizzle-orm";
import type { Tx } from "@/db/com-estudante";

// Agrupamento do resultado da busca pelo lema grego (plano 03-32; MAPA-03, D-11, D-12). Sem
// alinhamento português-grego, o dicionário (carga do plano 24) diz quais lemas são candidatos para
// a família da palavra; o agrupamento pega, em cada versículo achado, os lemas candidatos que o
// grego dele contém. O grego fica nos BASTIDORES: a saída traz só a transliteração do lema, a glosa
// em português e a chave do método ("associacao-de-palavra", a lista fechada de
// chaves-de-origem.ts) — nunca o lema grego, que é chave interna (D-11; o teste de unidade varre o
// JSON da saída pelos blocos gregos do Unicode).
//
// Um versículo entra em TODO grupo de lema candidato que ele contém (Jo 21:15-17 aparece nos dois e
// diz isso por `tambemEm`). Versículo sem lema candidato vai a "outros"; o ausente do grego crítico
// vai a "outros" com a nota "sem-grego-critico" (a tela escreve o motivo, UI-SPEC). Ninguém some e
// nada é erro. Palavra fora do dicionário (sem candidatos): a tela mostra a lista única com a marca
// `semDistincao`. Função pura e determinística: grupos por contagem decrescente e depois pela
// transliteração (comparação de texto); versículos e "outros" em ordem canônica (a chave BBCCCVVV).

/** Lema candidato à família da palavra buscada, vindo do dicionário. `lema` é INTERNO (grego NFC). */
export type LemaCandidato = {
  /** O lema grego em NFC: chave interna, NUNCA entra na saída (D-11). */
  lema: string;
  /** O que o Estudante vê como rótulo do grupo (SBL simplificada, sem acento). */
  transliteracao: string;
  /** A glosa em português, escrita pelo dicionário (D-12). */
  glosaPt: string | null;
};

/** Versículo dentro de um grupo de lema, com os outros lemas candidatos que ele também contém. */
export type VersiculoNoGrupo = {
  /** Chave canônica BBCCCVVV. */
  chave: number;
  /** Transliterações dos OUTROS lemas candidatos do versículo (a tela: "Aparece também no grupo…"). */
  tambemEm: string[];
};

/** Um grupo de versículos por lema grego. */
export type GrupoDeLema = {
  /**
   * Identificador OPACO do lema: a posição ("l0", "l1", …) do lema na ordem do código dos lemas candidatos DA PALAVRA.
   * É estável entre as páginas da mesma busca (os candidatos saem do mesmo dicionário) e não carrega nada do grego nem
   * dá um valor que se compare a um dicionário (um hash seria recuperável por força bruta, achado da rodada 2 do
   * Codex). A transliteração NÃO identifica o grupo: o banco não a exige única (dois lemas podem perder o acento e
   * coincidir), então a tela soma páginas e escolhe chaves por este id (rodada 1, plano 03-39).
   */
  id: string;
  transliteracao: string;
  glosaPt: string | null;
  /** A chave do método (lista fechada de chaves-de-origem.ts): a associação palavra→lema é inferida. */
  origem: "associacao-de-palavra";
  versiculos: VersiculoNoGrupo[];
};

/** Versículo que casou a palavra mas não entra em grupo: sem candidato, ou ausente do grego crítico. */
export type VersiculoForaDosGrupos = {
  chave: number;
  /** "sem-grego-critico": um dos 11 versículos que a edição crítica não traz (a tela explica). */
  nota?: "sem-grego-critico";
};

export type AgrupamentoPorLema = {
  /** Verdadeiro quando a palavra não está no dicionário: a tela mostra a lista única com a marca. */
  semDistincao: boolean;
  grupos: GrupoDeLema[];
  outros: VersiculoForaDosGrupos[];
};

/**
 * O agrupamento puro. `versiculos` são as chaves achadas (qualquer ordem); `lemasPorVersiculo` são
 * os lemas (internos) de cada versículo; `candidatos` vêm do dicionário; `ausentes` são os versículos
 * que o grego crítico não traz. Sem candidatos: `{ semDistincao: true, grupos: [], outros: [] }`.
 */
export function agruparPorLema({
  versiculos,
  lemasPorVersiculo,
  candidatos,
  ausentes,
}: {
  versiculos: readonly number[];
  lemasPorVersiculo: ReadonlyMap<number, readonly string[]>;
  candidatos: readonly LemaCandidato[];
  ausentes: ReadonlySet<number>;
}): AgrupamentoPorLema {
  if (candidatos.length === 0) return { semDistincao: true, grupos: [], outros: [] };

  const porLema = new Map(candidatos.map((c) => [c.lema, c]));
  // O id é a posição do lema na ordem de código dos candidatos: não depende da ordem em que a consulta os devolveu.
  const ordemDosLemas = [...porLema.keys()].sort();
  const idDoLema = (lema: string) => `l${ordemDosLemas.indexOf(lema)}`;
  const grupos = new Map<string, GrupoDeLema>();
  const outros: VersiculoForaDosGrupos[] = [];

  for (const chave of [...versiculos].sort((a, b) => a - b)) {
    // O ausente do grego crítico não tem lema: vai a "outros" com a nota, mesmo que um dado torto o ligue.
    if (ausentes.has(chave)) {
      outros.push({ chave, nota: "sem-grego-critico" });
      continue;
    }
    const presentes = [...new Set(lemasPorVersiculo.get(chave) ?? [])].flatMap((lema) => {
      const candidato = porLema.get(lema);
      return candidato ? [{ lema, candidato }] : [];
    });
    if (presentes.length === 0) {
      outros.push({ chave });
      continue;
    }
    for (const { lema, candidato } of presentes) {
      let grupo = grupos.get(lema);
      if (!grupo) {
        grupo = {
          id: idDoLema(lema),
          transliteracao: candidato.transliteracao,
          glosaPt: candidato.glosaPt,
          origem: "associacao-de-palavra",
          versiculos: [],
        };
        grupos.set(lema, grupo);
      }
      grupo.versiculos.push({
        chave,
        tambemEm: presentes
          .filter((outro) => outro.lema !== lema)
          .map((outro) => outro.candidato.transliteracao)
          .sort(),
      });
    }
  }

  const ordenados = [...grupos.values()].sort(
    (a, b) =>
      b.versiculos.length - a.versiculos.length ||
      (a.transliteracao < b.transliteracao ? -1 : a.transliteracao > b.transliteracao ? 1 : 0) ||
      (a.id < b.id ? -1 : 1),
  );
  return { semDistincao: false, grupos: ordenados, outros };
}

// ───────────────────────── a leitura no banco (Task 2) ─────────────────────────
//
// As três leituras rodam como jnf_app (o papel do aplicativo só lê, D-33) dentro da transação que o
// chamador abre — a ação as reúne em `comAcervo({ instantaneo: true })`, no mesmo instantâneo. O
// termo e os identificadores vão SÓ por parâmetro; nada é concatenado. O termo nunca vai a log.

/** A expansão de uma palavra coberta pelo dicionário: os lexemas da família e os lemas candidatos. */
export type ExpansaoDaFamilia = {
  /** Lexemas simples (a-z, 0-9 e hífen, garantidos pela restrição da tabela): viram `lexemasExtras`. */
  lexemas: string[];
  candidatos: LemaCandidato[];
};

type LinhaFamilia = {
  lexema: string;
  lema: string;
  transliteracao: string;
  glosa_pt: string | null;
};

/**
 * Os lexemas do termo são os que `to_tsvector('public.pt_unaccent', ...)` produz (a chave do
 * dicionário, D-12: "Amor", "amores" e "amôr" colapsam). Se algum lexema do termo está em
 * `mapa_dicionario`, devolve a UNIÃO dos lexemas das famílias encontradas e os lemas candidatos
 * (com transliteração e glosa); senão `null` (palavra fora do dicionário: lista única, D-12).
 */
export async function expandirPelaFamilia(
  tx: Tx,
  termo: string,
): Promise<ExpansaoDaFamilia | null> {
  const linhas = (
    await tx.execute<LinhaFamilia>(sql`
      with lexemas_do_termo as (
        select unnest(tsvector_to_array(to_tsvector('public.pt_unaccent', ${termo}))) as lexema
      ),
      familias as (
        select distinct d.familia_id
          from acervo.mapa_dicionario d
          join lexemas_do_termo lt on lt.lexema = d.lexema
      )
      select d.lexema, d.lema_id as lema, l.transliteracao, l.glosa_pt
        from acervo.mapa_dicionario d
        join familias f on f.familia_id = d.familia_id
        join acervo.mapa_lema l on l.id = d.lema_id
       order by d.lexema, d.lema_id`)
  ).rows;
  if (linhas.length === 0) return null;
  const lexemas = [...new Set(linhas.map((l) => l.lexema))].sort();
  const porLema = new Map<string, LemaCandidato>();
  for (const l of linhas) {
    if (!porLema.has(l.lema)) {
      porLema.set(l.lema, {
        lema: l.lema,
        transliteracao: l.transliteracao,
        glosaPt: l.glosa_pt,
      });
    }
  }
  return { lexemas, candidatos: [...porLema.values()] };
}

/**
 * Os lemas CANDIDATOS que o grego de cada versículo contém (mapa_versiculo_lema, do MACULA).
 * Versículo sem linha ou sem candidato não entra no mapa (vai a "outros" no agrupamento).
 */
export async function lemasDosVersiculos(
  tx: Tx,
  ids: readonly number[],
  candidatos: readonly LemaCandidato[],
): Promise<ReadonlyMap<number, readonly string[]>> {
  const mapa = new Map<number, string[]>();
  const lemas = [...new Set(candidatos.map((c) => c.lema))];
  if (ids.length === 0 || lemas.length === 0) return mapa;
  const listaIds = sql`array[${sql.join(
    ids.map((id) => sql`${id}`),
    sql`, `,
  )}]::int[]`;
  const listaLemas = sql`array[${sql.join(
    lemas.map((lema) => sql`${lema}`),
    sql`, `,
  )}]::text[]`;
  const linhas = (
    await tx.execute<{ versiculo_id: number; lema_id: string }>(sql`
      select versiculo_id, lema_id
        from acervo.mapa_versiculo_lema
       where versiculo_id = any(${listaIds})
         and lema_id = any(${listaLemas})
       order by versiculo_id, lema_id`)
  ).rows;
  for (const l of linhas) {
    const lista = mapa.get(l.versiculo_id) ?? [];
    lista.push(l.lema_id);
    mapa.set(l.versiculo_id, lista);
  }
  return mapa;
}

/** Os versículos (dentre `ids`) que o grego crítico não traz (mapa_grego_ausente, os 11). */
export async function ausentesDoGrego(
  tx: Tx,
  ids: readonly number[],
): Promise<ReadonlySet<number>> {
  if (ids.length === 0) return new Set();
  const listaIds = sql`array[${sql.join(
    ids.map((id) => sql`${id}`),
    sql`, `,
  )}]::int[]`;
  const linhas = (
    await tx.execute<{ versiculo_id: number }>(sql`
      select versiculo_id
        from acervo.mapa_grego_ausente
       where versiculo_id = any(${listaIds})`)
  ).rows;
  return new Set(linhas.map((l) => l.versiculo_id));
}
