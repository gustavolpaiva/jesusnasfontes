// Plano 05-33a (revisão cruzada, módulo r3): detector de vazamento do texto de uma Proposta que NÃO é literal. Um log ou erro que devolve o
// texto em outra caixa ("canario-..." em vez de "CANARIO-...") ou em outra forma Unicode (e + U+0301 em vez de é) é o mesmo vazamento, e a
// comparação literal (`not.toContain`) o deixava passar. Aqui os dois lados vão a NFC e minúsculas antes de comparar.

const forma = (t: string): string => t.normalize("NFC").toLowerCase();

/** `true` se `valor` aparece em `saida` (qualquer coisa serializável) ignorando caixa e a forma Unicode (NFC). */
export function vazou(saida: unknown, valor: string): boolean {
  const texto = typeof saida === "string" ? saida : (JSON.stringify(saida) ?? "");
  // `JSON.stringify` escapa aspas e barras: o valor também passa pelo mesmo escape para a comparação ser justa.
  const escapado = JSON.stringify(valor).slice(1, -1);
  const alvo = forma(texto);
  return alvo.includes(forma(valor)) || alvo.includes(forma(escapado));
}
