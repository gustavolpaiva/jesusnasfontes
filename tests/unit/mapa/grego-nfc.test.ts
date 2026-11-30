// Teste da normalização de grego (plano 03-11, D-11, SP-8c): NFC nativo, sem tabela de acentos própria.
// A fixture `grego-nfc.json` é toda em escapes \uXXXX (não depende do editor) e cobre a lista do SP-8c
// medida no bruto fixado do MACULA/SBLGNT (03-RESEARCH.md: 32 formas e 101 lemas fora de NFC, oxia
// U+1F71/U+1F73 em vez de tonos U+03AC/U+03AD; ex.: πάλιν e θεμέλιος). O agrupamento por lema sem
// normalizar se parte em silêncio (Pitfall 4, T-03-19): todo lema e toda forma passam por
// `normalizarGrego` na derivação, e `ehNfc` é o controle positivo — detecta o que está fora de NFC.

import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { ehNfc, normalizarGrego } from "../../../scripts/mapa/grego";

type Caso = {
  id: string;
  nome: string;
  categoria: string;
  papel: string;
  /** Code points (cada um, um caractere) que têm de sobreviver à normalização sem perda. */
  conserva?: string[];
  entrada: string;
  esperado: string;
};

const CAMINHO_FIXTURE = path.join(__dirname, "..", "..", "fixtures", "mapa", "grego-nfc.json");
const TEXTO_FIXTURE = readFileSync(CAMINHO_FIXTURE, "utf8");
const casos: Caso[] = JSON.parse(TEXTO_FIXTURE).casos;

/** A lista do SP-8c (03-RESEARCH.md): a fixture tem de ter ao menos um caso de cada (aceitação). */
const CATEGORIAS_SP_8C = [
  "oxia-tonos",
  "sigma-final",
  "acento-agudo",
  "acento-grave",
  "acento-circunflexo",
  "espirito-rude",
  "espirito-suave",
  "iota-subscrito",
] as const;

describe("fixture grego-nfc.json", () => {
  it("é toda ASCII com escapes \\uXXXX (não depende do editor)", () => {
    // Se algum caractere não-ASCII aparecesse escrito cru, o arquivo passaria a depender do editor.
    for (const caractere of TEXTO_FIXTURE) {
      expect(caractere.charCodeAt(0)).toBeLessThanOrEqual(0x7f);
    }
  });

  it("tem ao menos um caso por item da lista do SP-8c", () => {
    const categorias = new Set(casos.map((c) => c.categoria));
    for (const exigida of CATEGORIAS_SP_8C) {
      expect(categorias.has(exigida), `categoria sem caso na fixture: ${exigida}`).toBe(true);
    }
  });

  it("todo caso traz entrada e esperado não vazios", () => {
    for (const caso of casos) {
      expect(caso.entrada.length, caso.id).toBeGreaterThan(0);
      expect(caso.esperado.length, caso.id).toBeGreaterThan(0);
    }
  });
});

describe("normalizarGrego (NFC nativo)", () => {
  it("devolve o esperado em todos os casos da fixture", () => {
    for (const caso of casos) {
      expect(normalizarGrego(caso.entrada), caso.id).toBe(caso.esperado);
    }
  });

  it("oxia U+1F71/U+1F73 vira tonos U+03AC/U+03AD (os casos reais do SP-8c)", () => {
    // πάλιν com U+1F71 devolve a forma com U+03AC; θεμέλιος com U+1F73, com U+03AD.
    const palin = normalizarGrego("\u03c0\u1f71\u03bb\u03b9\u03bd");
    expect(palin.includes("\u03ac")).toBe(true);
    expect(palin.includes("\u1f71")).toBe(false);
    const themelios = normalizarGrego("\u03b8\u03b5\u03bc\u1f73\u03bb\u03b9\u03bf\u03c2");
    expect(themelios.includes("\u03ad")).toBe(true);
    expect(themelios.includes("\u1f73")).toBe(false);
  });

  it('resultado sempre igual a s.normalize("NFC") (sem tabela de acentos própria)', () => {
    const alemDaFixture = [
      "",
      "logos",
      "ἀ\u03b3\u03ac\u03c0\u03b7",
      "cafe\u0301",
      "\u03b1\u0301\u03b2",
    ];
    for (const s of [...casos.map((c) => c.entrada), ...alemDaFixture]) {
      expect(normalizarGrego(s)).toBe(s.normalize("NFC"));
    }
  });

  it("é idempotente (normalizar de novo não muda nada)", () => {
    for (const caso of casos) {
      const uma = normalizarGrego(caso.entrada);
      expect(normalizarGrego(uma), caso.id).toBe(uma);
    }
  });

  it("sigma final U+03C2 fica U+03C2 no fim de forma e de lema; U+03C3 do meio não vira final", () => {
    // Toda entrada que termina em ς continua terminando em ς (a fixture tem forma E lema).
    const comFinal = casos.filter((c) => c.entrada.endsWith("\u03c2"));
    expect(comFinal.length).toBeGreaterThanOrEqual(2);
    for (const caso of comFinal) {
      expect(normalizarGrego(caso.entrada).endsWith("\u03c2"), caso.id).toBe(true);
    }
    // O σ medial continua medial: só a ÚLTIMA posição pode ser ς.
    const apostolos = casos.find((c) => c.id === "sigma-medial-final-apostolos");
    expect(apostolos).toBeDefined();
    if (!apostolos) throw new Error("caso sigma-medial-final-apostolos ausente da fixture");
    const saida = normalizarGrego(apostolos.entrada);
    expect(saida.includes("\u03c3")).toBe(true);
    expect(saida.indexOf("\u03c2")).toBe(saida.length - 1);
  });

  it("acentos grave e circunflexo, espíritos rude e suave e iota subscrito sobrevivem sem perda", () => {
    const exigemConserva = new Set([
      "acento-grave",
      "acento-circunflexo",
      "espirito-rude",
      "espirito-suave",
      "iota-subscrito",
    ]);
    for (const caso of casos.filter((c) => exigemConserva.has(c.categoria))) {
      expect(
        (caso.conserva ?? []).length,
        `${caso.id}: sem conserva para provar a sobrevivência`,
      ).toBeGreaterThan(0);
      for (const codePoint of caso.conserva ?? []) {
        expect(
          normalizarGrego(caso.entrada).includes(codePoint),
          `${caso.id}: perdeu ${codePoint.charCodeAt(0).toString(16)}`,
        ).toBe(true);
      }
    }
  });
});

describe("ehNfc (controle positivo)", () => {
  it("detecta forma fora de NFC: a oxia U+1F71 e o decomposto U+03B1+U+0301", () => {
    expect(ehNfc("\u03c0\u1f71\u03bb\u03b9\u03bd")).toBe(false);
    expect(ehNfc("\u03b1\u0301")).toBe(false);
    expect(ehNfc("\u03b7\u0345")).toBe(false);
  });

  it("aceita o que já está em NFC: vazio, ASCII e o tonos U+03AC", () => {
    expect(ehNfc("")).toBe(true);
    expect(ehNfc("logos")).toBe(true);
    expect(ehNfc("\u03ac")).toBe(true);
  });

  it("concorda com a fixture: entrada fora de NFC é detectada; o esperado nunca é", () => {
    // entrada === esperado implica NFC (o esperado É o NFC da entrada); diferente implica fora.
    for (const caso of casos) {
      expect(ehNfc(caso.entrada), caso.id).toBe(caso.entrada === caso.esperado);
      expect(ehNfc(caso.esperado), caso.id).toBe(true);
    }
  });
});
