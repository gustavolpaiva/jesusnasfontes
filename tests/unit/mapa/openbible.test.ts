// Teste do derivador do OpenBible (plano 03-08, D-07, D-09, D-34): o recorte dos evangelhos é lido do
// `corte` do YAML da origem, nunca fixo no código. A fixture inventa só a forma (cabeçalho real);
// valores esperados são calculados à mão a partir dela.

import { readFileSync } from "node:fs";
import path from "node:path";
import { zipSync } from "fflate";
import { describe, expect, it } from "vitest";
import {
  type CorteOpenBible,
  derivarDoConjunto,
  derivarTsv,
  NOMES_OSIS,
} from "../../../scripts/mapa/derivar-openbible-referencias";
import { ErroOrigem } from "../../../scripts/mapa/origens";

const CORTE: CorteOpenBible = { voto_minimo: 3, max_por_passagem: 10 };

const FIXTURE = readFileSync(
  path.join(__dirname, "..", "..", "fixtures", "mapa", "openbible-amostra.tsv"),
  "utf8",
);

type Linha = { a_inicio: number; a_fim: number; b_inicio: number; b_fim: number; votos: number };

function linhasDe(tsv: string): Linha[] {
  const partes = tsv.split("\n");
  expect(partes[0]).toBe("a_inicio\ta_fim\tb_inicio\tb_fim\tvotos");
  return partes
    .slice(1)
    .filter((l) => l.length > 0)
    .map((l) => {
      const c = l.split("\t").map(Number);
      return {
        a_inicio: c[0] as number,
        a_fim: c[1] as number,
        b_inicio: c[2] as number,
        b_fim: c[3] as number,
        votos: c[4] as number,
      };
    });
}

describe("NOMES_OSIS", () => {
  it("tem 66 nomes únicos, na ordem canônica 1 a 66", () => {
    expect(NOMES_OSIS).toHaveLength(66);
    expect(new Set(NOMES_OSIS).size).toBe(66);
    // Posições canônicas conferidas: Gen 1, os quatro evangelhos 40 a 43, Rev 66.
    expect(NOMES_OSIS[0]).toBe("Gen");
    expect(NOMES_OSIS[39]).toBe("Matt");
    expect(NOMES_OSIS[40]).toBe("Mark");
    expect(NOMES_OSIS[41]).toBe("Luke");
    expect(NOMES_OSIS[42]).toBe("John");
    expect(NOMES_OSIS[65]).toBe("Rev");
  });
});

describe("derivarTsv (recorte dos evangelhos, D-09)", () => {
  const tsv = derivarTsv(FIXTURE, CORTE);
  const linhas = linhasDe(tsv);

  it("par dos dois lados nos evangelhos gera uma linha para cada lado, com a faixa do To", () => {
    // `Matt.14.19<TAB>Mark.8.6-Mark.8.7<TAB>7`: a = 40014019, b = 41008006..41008007, votos 7.
    expect(linhas).toContainEqual({
      a_inicio: 40014019,
      a_fim: 40014019,
      b_inicio: 41008006,
      b_fim: 41008007,
      votos: 7,
    });
    expect(linhas).toContainEqual({
      a_inicio: 41008006,
      a_fim: 41008007,
      b_inicio: 40014019,
      b_fim: 40014019,
      votos: 7,
    });
  });

  it("par com uma ponta nos evangelhos gera uma linha com a = o lado dos evangelhos", () => {
    // From gospel: `Matt.1.1 Gen.1.1 9` → a = Matt.1.1, b = Gen.1.1.
    expect(linhas).toContainEqual({
      a_inicio: 40001001,
      a_fim: 40001001,
      b_inicio: 1001001,
      b_fim: 1001001,
      votos: 9,
    });
    // To gospel: `Ps.23.1 Luke.2.1 4` → a = Luke.2.1, b = Ps.23.1.
    expect(linhas).toContainEqual({
      a_inicio: 42002001,
      a_fim: 42002001,
      b_inicio: 19023001,
      b_fim: 19023001,
      votos: 4,
    });
    // Faixa do To nos evangelhos: `Acts.1.1 Matt.6.1-Matt.6.3 8` → a é a faixa.
    expect(linhas).toContainEqual({
      a_inicio: 40006001,
      a_fim: 40006003,
      b_inicio: 44001001,
      b_fim: 44001001,
      votos: 8,
    });
  });

  it("par sem ponta nos evangelhos é descartado", () => {
    // `Gen.1.1 Exod.3.2 50` (voto alto não salva): nenhuma linha com essas pontas.
    expect(linhas.some((l) => l.a_inicio === 1001001 && l.b_inicio === 2003002)).toBe(false);
    expect(linhas.some((l) => l.a_inicio === 2003002 && l.b_inicio === 1001001)).toBe(false);
  });

  it("voto menor que voto_minimo (inclusive negativo e zero) é descartado", () => {
    for (const l of linhas) expect(l.votos).toBeGreaterThanOrEqual(CORTE.voto_minimo);
    // Os descartados da fixture (votos -5, -86, 0, 1, 2) não aparecem por nenhuma ponta.
    expect(linhas.some((l) => l.a_inicio === 40002002)).toBe(false); // Matt.2.2 → John.3.3, -5
    expect(linhas.some((l) => l.a_inicio === 41001001 && l.votos < 3)).toBe(false);
    expect(linhas.some((l) => l.votos === 0 || l.votos < 0)).toBe(false);
  });

  it("no máximo max_por_passagem linhas por a, por votos decrescentes, empate por chave de b", () => {
    const vizinhos = linhas.filter((l) => l.a_inicio === 40005001 && l.a_fim === 40005001);
    expect(vizinhos).toHaveLength(10); // 12 vizinhos na fixture, teto de 10
    expect(vizinhos.map((l) => l.votos)).toEqual([15, 14, 13, 12, 11, 10, 10, 9, 8, 7]);
    // Os dois mais fracos (Ruth.12.1 com 6 e 1Sam.13.1 com 5) ficam de fora.
    expect(vizinhos.some((l) => l.b_inicio === 8012001)).toBe(false);
    expect(vizinhos.some((l) => l.b_inicio === 9013001)).toBe(false);
    // Empate de 10 votos: Lev.7.1 (3007001) antes de Num.8.1 (4008001).
    const empatados = vizinhos.filter((l) => l.votos === 10).map((l) => l.b_inicio);
    expect(empatados).toEqual([3007001, 4008001]);
  });

  it("o par repetido (ida e volta) fica uma vez, com o maior voto, ANTES do corte: a repetição não empurra um b diferente para fora", () => {
    // Com teto de 2 por Passagem: Mt 1:1 -> Mc 1:1 aparece nas duas direções (10 e 9 votos) e Mt 1:1 -> Lc 1:1 tem 8.
    // Cortar antes de reunir deixava as duas cópias de Marcos ocupar as duas vagas de Mateus e perdia Lucas.
    const entrada = [
      "From Verse\tTo Verse\tVotes",
      "Matt.1.1\tMark.1.1\t10",
      "Mark.1.1\tMatt.1.1\t9",
      "Matt.1.1\tLuke.1.1\t8",
    ].join("\n");
    const saida = linhasDe(derivarTsv(entrada, { voto_minimo: 3, max_por_passagem: 2 }));
    const deMateus = saida.filter((l) => l.a_inicio === 40001001);
    expect(deMateus.map((l) => [l.b_inicio, l.votos])).toEqual([
      [41001001, 10],
      [42001001, 8],
    ]);
    // Controle: nenhuma linha (a, b) sai duas vezes na fixture inteira.
    const chaves = linhas.map((l) => `${l.a_inicio}-${l.a_fim}>${l.b_inicio}-${l.b_fim}`);
    expect(new Set(chaves).size).toBe(chaves.length);
  });

  it("saída ordenada por a_inicio, a_fim, votos decrescentes, b_inicio", () => {
    const chaveOrdem = (l: Linha) =>
      `${String(l.a_inicio).padStart(9, "0")}${String(l.a_fim).padStart(9, "0")}${String(
        999999 - l.votos,
      ).padStart(6, "0")}${String(l.b_inicio).padStart(9, "0")}`;
    const ordenado = [...linhas].sort((x, y) =>
      chaveOrdem(x) < chaveOrdem(y) ? -1 : chaveOrdem(x) > chaveOrdem(y) ? 1 : 0,
    );
    expect(linhas).toEqual(ordenado);
  });

  it("duas execuções dão bytes iguais (determinismo)", () => {
    expect(derivarTsv(FIXTURE, CORTE)).toBe(tsv);
    expect(tsv.endsWith("\n")).toBe(true);
  });

  it("cabeçalho e linhas de comentário são ignorados", () => {
    const tsvComentado = derivarTsv(
      "From Verse\tTo Verse\tVotes\t#www.openbible.info CC-BY 2026-11-23\n# comentário\nMatt.14.19\tMark.8.6\t7\n",
      CORTE,
    );
    expect(linhasDe(tsvComentado)).toHaveLength(2); // dois lados, sem linha do cabeçalho
  });

  it("nome OSIS desconhecido reprova a derivação (não é ignorado)", () => {
    expect(() => derivarTsv("Foo.1.1\tMatt.1.1\t7\n", CORTE)).toThrow(ErroOrigem);
    expect(() => derivarTsv("Matt.1.1\tBar.1.1\t7\n", CORTE)).toThrow(/Bar/);
  });

  it("linha malformada reprova a derivação", () => {
    expect(() => derivarTsv("Matt.1.1\tMark.1.1\n", CORTE)).toThrow(/linha 1/); // falta o voto
    expect(() => derivarTsv("Matt.1.1\tMark.1.1\tsete\n", CORTE)).toThrow(/linha 1/); // voto texto
    expect(() => derivarTsv("Matt1.1\tMark.1.1\t7\n", CORTE)).toThrow(/linha 1/); // ref quebrada
  });
});

describe("derivarDoConjunto (contrato do despachante: o corte vem do YAML)", () => {
  it("lê o zip, aplica o corte do YAML da origem e devolve o derivado com proveniência", () => {
    const zip = zipSync({ "cross_references.txt": new TextEncoder().encode(FIXTURE) });
    const sha256 = "a".repeat(64);
    const r = derivarDoConjunto([{ nome: "cross-references.zip", sha256, conteudo: zip }]);
    expect(r.alvo).toBe("derivados");
    expect(r.arquivos).toHaveLength(1);
    const arquivo = r.arquivos[0];
    if (!arquivo) throw new Error("derivador devolveu zero arquivos");
    expect(arquivo.caminho).toBe("openbible-referencias.tsv");
    expect(arquivo.bruto_sha256).toBe(sha256);
    // O corte do YAML (voto_minimo 3, max_por_passagem 10) vale aqui: os votos abaixo de 3 somem.
    const linhas = linhasDe(arquivo.conteudo);
    expect(linhas.length).toBeGreaterThan(0);
    expect(linhas.every((l) => l.votos >= 3)).toBe(true);
  });
});
