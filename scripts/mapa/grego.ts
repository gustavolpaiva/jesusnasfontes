// Normalização de grego do MACULA/SBLGNT (plano 03-11, D-11, SP-8c, MAPA-03, ameaça T-03-19): NFC
// NATIVO do JavaScript, sem tabela de acentos própria. Medido no bruto fixado (03-RESEARCH.md): 32
// formas e 101 lemas NÃO estão em NFC — oxia U+1F71/U+1F73 em vez de tonos U+03AC/U+03AD, ex.: πάλιν
// e θεμέλιος — e quem agrupa por lema sem normalizar parte o agrupamento em silêncio (Pitfall 4).
// O NFC nativo também compõe o que veio decomposto (alfa + U+0301 vira U+03AC) e preserva sem perda
// sigma final, acentos grave e circunflexo, espíritos rude e suave e iota subscrito (fixtures
// SP-8c). A MESMA função vale para a derivação (todo lema e toda forma passam por ela) e para a
// futura consulta em grego, quando ela existir: uma normalização só, nunca duas versões que divergem.

/** Normaliza texto grego para NFC. Idempotente: normalizar de novo não muda nada. */
export function normalizarGrego(s: string): string {
  return s.normalize("NFC");
}

/**
 * Controle de NFC: o texto JÁ está na forma normalizada? A derivação usa para provar a saída (todo
 * lema do derivado satisfaz `ehNfc`), a fixture SP-8c usa como controle positivo — a oxia U+1F71 e o
 * alfa+acento decomposto U+03B1+U+0301 são detectados como fora de NFC.
 */
export function ehNfc(s: string): boolean {
  return s === s.normalize("NFC");
}
