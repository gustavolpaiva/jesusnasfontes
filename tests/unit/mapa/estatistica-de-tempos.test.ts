import { describe, expect, it } from "vitest";
import { mediana, p95, resumir } from "../../support/estatistica-de-tempos";

// O auxiliar de estatística da medição do desenho (plano 03-45; SP-3d, D-22): mediana e p95 pelo
// método de posto mais próximo (nearest rank), para as 10 repetições por taxa de CPU. Sem
// dependência e sem alterar a entrada: a lista que entra é a lista que fica.

describe("mediana", () => {
  it("devolve o elemento do meio em lista ímpar conhecida", () => {
    expect(mediana([5, 1, 3])).toBe(3);
  });

  it("devolve o primeiro dos dois elementos (posto mais próximo)", () => {
    // Posto mais próximo: ceil(0,5 × 2) = 1 → o menor dos dois, nunca a média.
    expect(mediana([10, 20])).toBe(10);
    expect(mediana([20, 10])).toBe(10);
  });

  it("devolve o próprio valor em lista de um elemento", () => {
    expect(mediana([42])).toBe(42);
  });

  it("lança em lista vazia", () => {
    expect(() => mediana([])).toThrow();
  });

  it("não altera a entrada", () => {
    const entrada = [3, 1, 2];
    mediana(entrada);
    expect(entrada).toEqual([3, 1, 2]);
  });
});

describe("p95", () => {
  it("devolve o maior valor em lista de dez (posto mais próximo)", () => {
    // Posto mais próximo: ceil(0,95 × 10) = 10 → o 10º valor ordenado.
    expect(p95([1, 2, 3, 4, 5, 6, 7, 8, 9, 10])).toBe(10);
  });

  it("devolve o penúltimo valor em lista de vinte", () => {
    const vinte = Array.from({ length: 20 }, (_, i) => i + 1);
    expect(p95(vinte)).toBe(19);
  });

  it("devolve o maior dos dois elementos", () => {
    // ceil(0,95 × 2) = 2 → o 2º valor ordenado.
    expect(p95([10, 20])).toBe(20);
  });

  it("devolve o próprio valor em lista de um elemento", () => {
    expect(p95([42])).toBe(42);
  });

  it("lança em lista vazia", () => {
    expect(() => p95([])).toThrow();
  });

  it("não altera a entrada", () => {
    const entrada = [3, 1, 2];
    p95(entrada);
    expect(entrada).toEqual([3, 1, 2]);
  });
});

describe("resumir", () => {
  it("devolve n, mediana, p95, min e max de uma lista conhecida", () => {
    expect(resumir([2, 8, 4])).toEqual({ n: 3, mediana: 4, p95: 8, min: 2, max: 8 });
  });

  it("devolve o resumo de lista de um elemento", () => {
    expect(resumir([42])).toEqual({ n: 1, mediana: 42, p95: 42, min: 42, max: 42 });
  });

  it("devolve o resumo de lista de dois elementos", () => {
    expect(resumir([20, 10])).toEqual({ n: 2, mediana: 10, p95: 20, min: 10, max: 20 });
  });

  it("não altera a entrada", () => {
    const entrada = [3, 1, 2];
    resumir(entrada);
    expect(entrada).toEqual([3, 1, 2]);
  });
});
