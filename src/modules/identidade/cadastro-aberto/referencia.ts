// O tamanho da referência da ordem escrita do dono (ABRE-02; AD6-25), numa conta só para a tela e para a ação. Pontos de código DEPOIS da
// NFC e de aparar as pontas: é assim que o banco mede (`admin.alterar_cadastro_aberto`, 0061, `normalize(..., nfc)` antes de `char_length`).
// Contar cru recusaria o que o banco aceita: 101 "é" decompostos (e + U+0301) são 202 pontos crus e 101 depois da NFC (06-47.2).

export const MIN_REFERENCIA = 3;
export const MAX_REFERENCIA = 200;

export function tamanhoDaReferencia(bruta: string): number {
  return Array.from(bruta.normalize("NFC").trim()).length;
}

export function referenciaNoTamanho(bruta: string): boolean {
  const n = tamanhoDaReferencia(bruta);
  return n >= MIN_REFERENCIA && n <= MAX_REFERENCIA;
}
