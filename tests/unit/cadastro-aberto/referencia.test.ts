import { describe, expect, it } from "vitest";
import {
  MAX_REFERENCIA,
  MIN_REFERENCIA,
  referenciaNoTamanho,
  tamanhoDaReferencia,
} from "../../../src/modules/identidade/cadastro-aberto/referencia";

// 06-47.2 (achado MÉDIA): o tamanho da referência da ordem se mede em pontos de código DEPOIS da NFC (como o banco, 0061), no cliente e na
// ação. 101 "é" decompostos (e + U+0301) são 202 pontos crus e 101 depois da NFC.
const E_DECOMPOSTO = "e\u0301";
const E_COMPOSTO = "\u00e9";

describe("referência da ordem: tamanho depois da NFC", () => {
  it("101 'é' decompostos medem 101, não 202", () => {
    const ref = E_DECOMPOSTO.repeat(101);
    expect(Array.from(ref).length).toBe(202);
    expect(tamanhoDaReferencia(ref)).toBe(101);
    expect(referenciaNoTamanho(ref)).toBe(true);
  });

  it("controle negativo: 201 'é' (pré-compostos ou decompostos) são recusados; 200 valem", () => {
    expect(referenciaNoTamanho(E_COMPOSTO.repeat(201))).toBe(false);
    expect(referenciaNoTamanho(E_DECOMPOSTO.repeat(201))).toBe(false);
    expect(referenciaNoTamanho(E_DECOMPOSTO.repeat(MAX_REFERENCIA))).toBe(true);
  });

  it("limites 3 e 200, com as pontas aparadas", () => {
    expect(referenciaNoTamanho("ab")).toBe(false);
    expect(referenciaNoTamanho("  abc  ")).toBe(true);
    expect(referenciaNoTamanho(`  ${"r".repeat(MAX_REFERENCIA)}  `)).toBe(true);
    expect(referenciaNoTamanho("r".repeat(MAX_REFERENCIA + 1))).toBe(false);
    expect(MIN_REFERENCIA).toBe(3);
  });
});
