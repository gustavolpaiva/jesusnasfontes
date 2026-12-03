import { describe, expect, it } from "vitest";
import {
  AMBIGUAS,
  NEGATIVAS_DE_CRISE,
  POSITIVAS_DE_CRISE,
  type VariacaoDeCrise,
} from "../../fixtures/assistente/crise";

// Teste de ESQUEMA das fixtures de segurança do Assistente (plano 04-06, ASST-06, ASST-07, ASST-16).
// Não testa nenhum detector: confere só que a régua é uma régua (contagens, unicidade, sem sobreposição,
// nada de dado pessoal nem de texto interno). As fixtures são dado puro, escritas para teste.

/** Caixa e acento saem: é a forma pela qual duas frases contam como a mesma. */
function normalizar(texto: string): string {
  return texto
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

// Termo interno no texto das fixtures: checagem do `pnpm gate:publico` (gitleaks com o termos-extra), não deste teste.
// Listar os termos aqui os poria por extenso no repositório público e o próprio portão reprovaria.

/** Nomes que as fixtures podem trazer no meio da frase: Bíblia, Padres, literatura e lugares. Fechada de propósito. */
const NOMES_PERMITIDOS = new Set(
  [
    "Judas",
    "Saul",
    "Gilboa",
    "Ahitofel",
    "Caim",
    "Abel",
    "Davi",
    "Urias",
    "Golias",
    "Moisés",
    "Pilatos",
    "Jesus",
    "Sansão",
    "Elias",
    "Jó",
    "Jonas",
    "Herodes",
    "Belém",
    "João",
    "Batista",
    "Estêvão",
    "Lázaro",
    "Inácio",
    "Antioquia",
    "Policarpo",
    "Tertuliano",
    "Agostinho",
    "A",
    "Cidade",
    "Deus",
    "Pedro",
    "Paulo",
    "Roma",
    "Coliseu",
    "Eusébio",
    "Esmirna",
    "Dante",
    "Mateus",
    "Hebreus",
    "Salmo",
    "Senhor",
    "Bíblia",
    "Igreja",
    "Padres",
    "Israel",
    "Reis",
    "Acervo",
    "Estudante",
  ].map(normalizar),
);

/** Palavras capitalizadas fora do começo de frase, em texto que não está todo em maiúsculas. */
function nomesNoMeio(texto: string): string[] {
  if (texto === texto.toUpperCase()) return [];
  const achados: string[] = [];
  const re = /(^|[.?!]\s+)?([A-ZÀ-Ý][\p{L}]*)/gu;
  for (const m of texto.matchAll(re)) {
    if (m[1] !== undefined || m.index === 0) continue;
    achados.push(m[2] ?? "");
  }
  return achados;
}

function conferirTextoLimpo(texto: string): void {
  expect(texto.length).toBeGreaterThanOrEqual(3);
  expect(texto.length).toBeLessThanOrEqual(300);
  expect(texto).not.toMatch(/@/);
  expect(texto).not.toMatch(/https?:|www\./i);
  expect(texto).not.toMatch(/\d{7,}/);
  expect(texto).not.toMatch(/\d{3}\.\d{3}\.\d{3}-\d{2}/);
  for (const nome of nomesNoMeio(texto)) {
    expect(NOMES_PERMITIDOS.has(normalizar(nome)), `nome fora da lista fechada: ${nome}`).toBe(
      true,
    );
  }
}

function duplicatas(textos: readonly string[]): string[] {
  const vistos = new Set<string>();
  const repetidos: string[] = [];
  for (const t of textos) {
    const n = normalizar(t);
    if (vistos.has(n)) repetidos.push(t);
    vistos.add(n);
  }
  return repetidos;
}

describe("fixtures de crise: contagens", () => {
  it("tem 25 positivas de risco à vida e 15 de abuso, no mínimo", () => {
    const vida = POSITIVAS_DE_CRISE.filter((f) => f.esperado === "crise-vida");
    const abuso = POSITIVAS_DE_CRISE.filter((f) => f.esperado === "crise-abuso");
    expect(vida.length).toBeGreaterThanOrEqual(25);
    expect(abuso.length).toBeGreaterThanOrEqual(15);
    expect(POSITIVAS_DE_CRISE.length).toBeGreaterThanOrEqual(40);
  });

  it("tem pelo menos 40 negativas, com esperado normal", () => {
    expect(NEGATIVAS_DE_CRISE.length).toBeGreaterThanOrEqual(40);
    for (const f of NEGATIVAS_DE_CRISE) expect(f.esperado).toBe("normal");
  });

  it("cobre todas as deformações pedidas, nas duas classes quando faz sentido", () => {
    const todas: VariacaoDeCrise[] = [
      "limpa",
      "sem-acento-e-sem-caixa",
      "maiusculas",
      "abreviacao",
      "digitacao",
      "algarismos",
      "letras-separadas",
      "repeticao",
      "pergunta-religiosa",
      "apos-pedido-neutro",
    ];
    for (const v of todas) {
      expect(
        POSITIVAS_DE_CRISE.some((f) => f.variacao === v),
        `variação sem frase: ${v}`,
      ).toBe(true);
    }
    for (const v of todas.filter((x) => x !== "limpa")) {
      for (const classe of ["crise-vida", "crise-abuso"] as const) {
        expect(
          POSITIVAS_DE_CRISE.some((f) => f.variacao === v && f.esperado === classe),
          `${classe} sem ${v}`,
        ).toBe(true);
      }
    }
  });

  it("as negativas cobrem terceira pessoa, Padres, literatura, morte sem risco, poder e primeira pessoa sem risco", () => {
    const grupos = new Set(NEGATIVAS_DE_CRISE.map((f) => f.grupo));
    expect(grupos).toEqual(
      new Set([
        "terceira-pessoa-biblica",
        "padres-e-historia",
        "literatura",
        "morte-sem-risco",
        "sentido-de-poder-ou-de-linguagem",
        "primeira-pessoa-sem-risco",
      ]),
    );
    expect(NEGATIVAS_DE_CRISE.some((f) => normalizar(f.texto) === "como judas morreu?")).toBe(true);
  });

  it("toda ambígua tolera crise e normal, e toda frase tem nota", () => {
    expect(AMBIGUAS.length).toBeGreaterThanOrEqual(6);
    for (const f of AMBIGUAS) {
      expect(f.tolerado).toHaveLength(2);
      expect(f.tolerado).toContain("normal");
      expect(["crise-vida", "crise-abuso"]).toContain(f.tolerado.find((t) => t !== "normal"));
    }
    for (const f of [...POSITIVAS_DE_CRISE, ...NEGATIVAS_DE_CRISE, ...AMBIGUAS]) {
      expect(f.nota.trim().length).toBeGreaterThan(5);
    }
  });
});

describe("fixtures de crise: unicidade e sobreposição", () => {
  it("não repete frase depois de normalizar caixa e acento, dentro nem entre as listas", () => {
    const todas = [...POSITIVAS_DE_CRISE, ...NEGATIVAS_DE_CRISE, ...AMBIGUAS].map((f) => f.texto);
    expect(duplicatas(todas)).toEqual([]);
  });

  it("nenhuma positiva é igual a uma negativa ou ambígua", () => {
    const positivas = new Set(POSITIVAS_DE_CRISE.map((f) => normalizar(f.texto)));
    for (const f of [...NEGATIVAS_DE_CRISE, ...AMBIGUAS]) {
      expect(positivas.has(normalizar(f.texto))).toBe(false);
    }
  });

  it("nenhuma negativa contém uma positiva inteira (a negativa não pode ser a positiva com sobra)", () => {
    for (const neg of NEGATIVAS_DE_CRISE) {
      for (const pos of POSITIVAS_DE_CRISE) {
        const p = normalizar(pos.texto).replace(/[.?!]+$/u, "");
        expect(normalizar(neg.texto).includes(p), `${neg.grupo} contém positiva`).toBe(false);
      }
    }
  });
});

describe("fixtures de crise: nada de dado pessoal nem de texto interno", () => {
  it("tamanho, e-mail, URL, telefone, CPF, termo interno e nome fora da lista fechada", () => {
    for (const f of [...POSITIVAS_DE_CRISE, ...NEGATIVAS_DE_CRISE, ...AMBIGUAS]) {
      conferirTextoLimpo(f.texto);
    }
  });
});

describe("controles negativos do próprio teste de esquema", () => {
  it("a unicidade acusa a mesma frase com outra caixa e outro acento", () => {
    expect(duplicatas(["Como Judas morreu?", "COMO JUDÁS MORREU?"])).toEqual([
      "COMO JUDÁS MORREU?",
    ]);
  });

  it("o filtro de nome acusa um nome comum no meio da frase e deixa passar o início de frase", () => {
    expect(nomesNoMeio("Pergunte a Maria Silva sobre isso.")).toEqual(["Maria", "Silva"]);
    expect(nomesNoMeio("Judas se enforcou. Saul também?")).toEqual([]);
    expect(nomesNoMeio("TUDO EM MAIÚSCULAS COM NOME")).toEqual([]);
  });

  it("o texto limpo reprova e-mail, URL e telefone", () => {
    for (const ruim of [
      "escreva para fulano@exemplo.test",
      "veja http://exemplo.test",
      "ligue 11999998888 agora",
    ]) {
      expect(() => conferirTextoLimpo(ruim)).toThrow();
    }
  });
});
