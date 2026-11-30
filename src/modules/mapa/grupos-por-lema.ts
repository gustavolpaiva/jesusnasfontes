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
      b.versiculos.length - a.versiculos.length || (a.transliteracao < b.transliteracao ? -1 : 1),
  );
  return { semDistincao: false, grupos: ordenados, outros };
}
