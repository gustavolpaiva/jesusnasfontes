// Estatística das medições de tempo (plano 03-45; SP-3d, D-22): mediana e p95 pelo método de posto
// mais próximo (nearest rank), o mesmo do `scripts/acervo/medir-busca.ts`. Sem dependência, sem
// arredondamento (o resultado é sempre um elemento da entrada) e sem alterar a entrada: a lista que
// entra é a lista que fica. Lista vazia lança: medir nada não é medir zero.

/** O valor do posto `q` (0 a 1) na lista ordenada: ceil(q × n)-ésimo valor, sempre um elemento real. */
function postoMaisProximo(numeros: readonly number[], q: number): number {
  if (numeros.length === 0) throw new Error("estatística de lista vazia");
  const ordenados = [...numeros].sort((a, b) => a - b);
  const posto = Math.ceil(q * ordenados.length);
  return ordenados[Math.min(ordenados.length - 1, posto - 1)] as number;
}

/** A mediana pelo posto mais próximo: em lista par é o menor dos dois do meio, nunca a média. */
export function mediana(numeros: readonly number[]): number {
  return postoMaisProximo(numeros, 0.5);
}

/** O 95º percentil pelo posto mais próximo: com 10 repetições é o maior valor medido. */
export function p95(numeros: readonly number[]): number {
  return postoMaisProximo(numeros, 0.95);
}

/** O resumo de uma medição: quantas, mediana, p95, mínimo e máximo. */
export function resumir(medidas: readonly number[]): {
  n: number;
  mediana: number;
  p95: number;
  min: number;
  max: number;
} {
  return {
    n: medidas.length,
    mediana: mediana(medidas),
    p95: p95(medidas),
    min: Math.min(...medidas),
    max: Math.max(...medidas),
  };
}
