import { describe, expect, it } from "vitest";
import {
  CARACTERES_POR_TOKEN_NA_ESTIMATIVA,
  estimarUnidades,
  ModeloSemPrecoError,
  neuronsDe,
  TABELA_DE_NEURONS,
  VERSAO_DA_TABELA,
} from "@/modules/assistente/neurons";

// Tabela versionada de neurons (plano 04-08, ASST-10, AD-11): a aritmética 31 e 39 é a da pesquisa
// (entrada 3.200 + saída 350; preços da página Cloudflare de 18/11/2026). O modelo descontinuado
// não tem linha de propósito. Nenhum texto de pergunta entra aqui.

const GLM = "@cf/zai-org/glm-4.7-flash";
const GEMMA = "@cf/google/gemma-4-26b-a4b-it";
const MISTRAL = "@cf/mistralai/mistral-small-3.1-24b-instruct";
const GPT_OSS = "@cf/openai/gpt-oss-20b";
const BGE = "@cf/baai/bge-m3";
const QWEN_DESCONTINUADO = "@cf/qwen/qwen3-30b-a3b-fp8";

describe("neuronsDe: aritmética da pesquisa", () => {
  it("entrada 3.200 e saída 350 no glm-4.7-flash dá 31", () => {
    expect(neuronsDe(GLM, 3200, 350)).toBe(31);
  });

  it("entrada 3.200 e saída 350 no gemma-4-26b-a4b-it dá 39", () => {
    expect(neuronsDe(GEMMA, 3200, 350)).toBe(39);
  });

  it("bge-m3 tem linha só de entrada (1.075) e saída 0", () => {
    expect(TABELA_DE_NEURONS[BGE]).toEqual({ entradaPorMilhao: 1075, saidaPorMilhao: 0 });
    expect(neuronsDe(BGE, 1_000_000, 999)).toBe(1075);
  });
});

describe("neuronsDe: modelo sem preço", () => {
  it("modelo ausente lança ModeloSemPrecoError com texto fixo", () => {
    expect(() => neuronsDe("modelo-que-nao-existe", 1, 1)).toThrow(ModeloSemPrecoError);
    expect(() => neuronsDe("modelo-que-nao-existe", 1, 1)).toThrow(
      "modelo sem preço na tabela de neurons",
    );
  });

  it("o modelo descontinuado qwen3-30b-a3b-fp8 não tem linha e lança", () => {
    expect(TABELA_DE_NEURONS[QWEN_DESCONTINUADO]).toBeUndefined();
    expect(() => neuronsDe(QWEN_DESCONTINUADO, 3200, 350)).toThrow(ModeloSemPrecoError);
  });

  it("nome herdado do objeto (toString, constructor, __proto__) lança ModeloSemPrecoError", () => {
    expect(() => neuronsDe("toString", 1, 1)).toThrow(ModeloSemPrecoError);
    expect(() => neuronsDe("constructor", 1, 1)).toThrow(ModeloSemPrecoError);
    expect(() => neuronsDe("__proto__", 1, 1)).toThrow(ModeloSemPrecoError);
  });
});

describe("neuronsDe: entrada inválida", () => {
  it("entrada ou saída negativa, fracionária ou não finita lança", () => {
    const invalidos: [number, number][] = [
      [-1, 0],
      [0, -1],
      [1.5, 0],
      [0, 1.5],
      [Number.NaN, 0],
      [0, Number.NaN],
      [Number.POSITIVE_INFINITY, 0],
      [0, Number.NEGATIVE_INFINITY],
    ];
    for (const [entrada, saida] of invalidos) {
      expect(() => neuronsDe(GLM, entrada, saida)).toThrow();
    }
  });
});

describe("estimarUnidades", () => {
  it("usa caracteres/3 (para cima) como tokens de entrada e maxTokens como saída", () => {
    expect(CARACTERES_POR_TOKEN_NA_ESTIMATIVA).toBe(3);
    expect(estimarUnidades({ modelo: GLM, caracteresDeEntrada: 9600, maxTokens: 350 })).toBe(31);
  });

  it("nunca devolve menos de 1", () => {
    expect(estimarUnidades({ modelo: BGE, caracteresDeEntrada: 0, maxTokens: 0 })).toBe(1);
  });

  it("arredonda caracteres para cima, não para baixo (conservador)", () => {
    // 543/3 = 181 → 181 × 5.500 / 1e6 = 0,9955 → 1; 544/3 = 181,333 → 182 × 5.500 / 1e6 = 1,001 → 2
    expect(estimarUnidades({ modelo: GLM, caracteresDeEntrada: 543, maxTokens: 0 })).toBe(1);
    expect(estimarUnidades({ modelo: GLM, caracteresDeEntrada: 544, maxTokens: 0 })).toBe(2);
  });

  it("caracteres ou maxTokens negativos, fracionários ou não finitos lançam", () => {
    const invalidos = [-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY];
    for (const n of invalidos) {
      expect(() =>
        estimarUnidades({ modelo: GLM, caracteresDeEntrada: n, maxTokens: 0 }),
      ).toThrow();
      expect(() =>
        estimarUnidades({ modelo: GLM, caracteresDeEntrada: 0, maxTokens: n }),
      ).toThrow();
    }
  });

  it("modelo ausente lança ModeloSemPrecoError", () => {
    expect(() =>
      estimarUnidades({ modelo: QWEN_DESCONTINUADO, caracteresDeEntrada: 10, maxTokens: 10 }),
    ).toThrow(ModeloSemPrecoError);
  });
});

describe("TABELA_DE_NEURONS: versão e congelamento", () => {
  it("VERSAO_DA_TABELA é a data da página de preços (2026-11-18)", () => {
    expect(VERSAO_DA_TABELA).toBe("2026-11-18");
  });

  it("traz as cinco linhas da pesquisa e nenhuma a mais", () => {
    expect(Object.keys(TABELA_DE_NEURONS).sort()).toEqual(
      [BGE, GEMMA, MISTRAL, GPT_OSS, GLM].sort(),
    );
    expect(TABELA_DE_NEURONS[GLM]).toEqual({ entradaPorMilhao: 5500, saidaPorMilhao: 36400 });
    expect(TABELA_DE_NEURONS[GEMMA]).toEqual({ entradaPorMilhao: 9091, saidaPorMilhao: 27273 });
    expect(TABELA_DE_NEURONS[MISTRAL]).toEqual({ entradaPorMilhao: 31876, saidaPorMilhao: 50488 });
    expect(TABELA_DE_NEURONS[GPT_OSS]).toEqual({ entradaPorMilhao: 18182, saidaPorMilhao: 27273 });
  });

  it("a tabela é congelada: alterar em tempo de execução lança", () => {
    expect(Object.isFrozen(TABELA_DE_NEURONS)).toBe(true);
    const linha = TABELA_DE_NEURONS[GLM];
    expect(linha).toBeDefined();
    expect(Object.isFrozen(linha)).toBe(true);
    expect(() => {
      (TABELA_DE_NEURONS as Record<string, unknown>).intruso = {
        entradaPorMilhao: 1,
        saidaPorMilhao: 1,
      };
    }).toThrow(TypeError);
    expect(() => {
      (linha as { entradaPorMilhao: number }).entradaPorMilhao = 0;
    }).toThrow(TypeError);
  });
});
