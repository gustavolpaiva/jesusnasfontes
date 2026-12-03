// Fusão de listas ranqueadas por Reciprocal Rank Fusion (plano 04-20, ASST-01; pesquisa 04, Seção B "Estratégia
// híbrida"; indicação do README do pgvector). Função PURA: sem banco, sem rede, sem relógio, sem peso ad hoc — o RRF
// mistura braços que medem coisas diferentes (rank lexical do `ts_rank`, distância de cosseno do vetor, sobreposição
// do grafo) sem precisar calibrar escala entre eles. Cada identificador soma 1/(k + posição) por braço em que
// aparece; k = 60 é a convenção da literatura [ASSUMED, pesquisa A13]: calibrado no SP-10 (plano 04-41).
//
// Determinismo total, declarado: a ordem sai da PONTUAÇÃO; o empate decide pela ordem do braço em que o identificador
// apareceu primeiro e, depois, pelo próprio identificador (comparação binária por código unitário, que não depende da
// configuração de idioma). O desempate não depende da ordem de inserção do Map nem de sorteio: a mesma entrada dá
// sempre a mesma saída.
//
// Identificador repetido NA MESMA lista conta UMA vez, pela primeira posição: a segunda aparição é o mesmo achado do
// mesmo braço, não um segundo voto.

/** k do RRF: a convenção 60; valor proposto, calibrado no SP-10 (plano 04-41). */
export const K_PADRAO = 60;
/** Quantos identificadores fundidos sobem: o teto do contexto que o Assistente entrega (top-8). */
export const LIMITE_PADRAO = 8;

/** A soma 1/(k + posição) de cada identificador, com o braço em que apareceu pela primeira vez. */
type Pontuado = { id: string; pontos: number; primeiroBraco: number };

/**
 * Funde listas de identificadores ranqueadas (uma por braço, a primeira posição é a melhor) numa só lista, pela soma
 * 1/(k + posição). Lista vazia num braço não contribui com nada (os do outro saem na ordem deles); `limite` corta o
 * fim. A ordem: pontuação decrescente, depois o braço do primeiro aparecimento, depois o identificador.
 */
export function fundirRrf(
  listas: readonly (readonly string[])[],
  k: number = K_PADRAO,
  limite: number = LIMITE_PADRAO,
): string[] {
  const porId = new Map<string, Pontuado>();
  for (const [indiceDoBraco, lista] of listas.entries()) {
    const vistosNesteBraco = new Set<string>();
    for (const [indice, id] of lista.entries()) {
      // repetido na mesma lista: a primeira posição já contou
      if (vistosNesteBraco.has(id)) continue;
      vistosNesteBraco.add(id);
      const atual = porId.get(id);
      if (atual === undefined) {
        porId.set(id, { id, pontos: 1 / (k + indice + 1), primeiroBraco: indiceDoBraco });
      } else {
        atual.pontos += 1 / (k + indice + 1);
      }
    }
  }
  const teto = Math.max(0, Math.trunc(limite));
  return [...porId.values()]
    .sort(
      (a, b) =>
        b.pontos - a.pontos ||
        a.primeiroBraco - b.primeiroBraco ||
        (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
    )
    .slice(0, teto)
    .map((p) => p.id);
}
