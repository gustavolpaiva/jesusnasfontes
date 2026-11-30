import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { stringify } from "yaml";
import { type Derivado, ErroContrato } from "@/modules/acervo/schemas";
import {
  type CorpusGlossario,
  conferirContraDerivados,
  interpretarGlossarioYaml,
  lerCorpus,
  MAX_ENTRADAS,
  MIN_ENTRADAS,
} from "../../../scripts/assistente/glossario-esquema";

// Contrato do glossário estático pt para en do SP-10 (plano 03-64, D-29): a FORMA (esquema) e a
// conferência de cada termo contra os derivados do Acervo. O glossário é montado sem consultar o
// gabarito, para não ajustar a expansão às perguntas. O arquivo real é validado ao final e só
// existe depois da Task 2 do plano.

const RAIZ = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const ARQUIVO = path.join(RAIZ, "data", "mapa-ia", "glossario-pt-en.yaml");

const entrada = (pt: string, en: string[]) => ({ pt, en });
const glossario = (entradas: Record<string, unknown>[]) => ({ entradas });
const cheio = (n: number, alterar?: (i: number) => Record<string, unknown>) =>
  glossario(
    Array.from({ length: n }, (_, i) =>
      alterar ? alterar(i) : entrada(`termo-de-teste-${i}`, [`word${i}`]),
    ),
  );

const interpretar = (dado: unknown) => interpretarGlossarioYaml(stringify(dado));
const mensagem = (dado: unknown) => {
  try {
    interpretar(dado);
  } catch (erro) {
    expect(erro).toBeInstanceOf(ErroContrato);
    return (erro as Error).message;
  }
  throw new Error("aceitou o que devia recusar");
};

const derivadoDeTeste = (textos: string[]): Derivado => ({
  versao_formato: 1,
  slug: "fonte-de-teste",
  idioma: "en",
  origem_id: "teste",
  origem_sha256: "0".repeat(64),
  gerado_por: "teste",
  secoes: [
    {
      slug: "1",
      titulo: "Seção de teste",
      ordem: 1,
      paragrafos: textos.map((texto, i) => ({ ref: `1.${i + 1}`, texto })),
    },
  ],
});

// Corpus mínimo de cinco linhas, como o plano manda: duas Fontes não entram aqui.
const CINCO_LINHAS = [
  "Pontius Pilate asked Jesus about the kingdom of God.",
  "Josephus mentions the crucifixion in passing.",
  "Tacitus wrote about Christians in Rome.",
  "The baptism of John in the Jordan river.",
  "Mount Sinai and the law of Moses.",
];
const CORPUS: CorpusGlossario = {
  derivados: [derivadoDeTeste(CINCO_LINHAS)],
  palavrasChavePt: ["Pilatos", "Josefo", "crucificação", "batismo"],
};

describe("esquema do glossário: o que aceita", () => {
  it(`aceita ${MIN_ENTRADAS} e ${MAX_ENTRADAS} entradas válidas`, () => {
    expect(interpretar(cheio(MIN_ENTRADAS)).entradas).toHaveLength(MIN_ENTRADAS);
    expect(interpretar(cheio(MAX_ENTRADAS)).entradas).toHaveLength(MAX_ENTRADAS);
  });

  it("aceita termo en de uma ou de duas palavras", () => {
    const dado = cheio(MIN_ENTRADAS, (i) =>
      i === 0 ? entrada("Pilatos", ["Pilate", "Pontius Pilate"]) : entrada(`t${i}`, [`w${i}`]),
    );
    expect(interpretar(dado).entradas[0]?.en).toEqual(["Pilate", "Pontius Pilate"]);
  });
});

describe("esquema do glossário: o que recusa (uma regra por caso)", () => {
  it("menos de 150 entradas", () => {
    expect(mensagem(cheio(MIN_ENTRADAS - 1))).toMatch(/entradas:.*ao menos 150/);
  });

  it("mais de 300 entradas", () => {
    expect(mensagem(cheio(MAX_ENTRADAS + 1))).toMatch(/entradas:.*no máximo 300/);
  });

  it("pt repetido sem acento e sem caixa", () => {
    const dado = cheio(MIN_ENTRADAS, (i) =>
      i === 0
        ? entrada("Tácito", ["Tacitus"])
        : i === 1
          ? entrada("tacito", ["historian"])
          : entrada(`t${i}`, [`w${i}`]),
    );
    expect(mensagem(dado)).toMatch(/entradas\.1\.pt: pt repetido/);
  });

  it("pt vazio", () => {
    const dado = cheio(MIN_ENTRADAS, (i) =>
      i === 0 ? entrada("", ["x"]) : entrada(`t${i}`, [`w${i}`]),
    );
    expect(mensagem(dado)).toMatch(/entradas\.0\.pt/);
  });

  it("termo en repetido na mesma entrada (sem caixa)", () => {
    const dado = cheio(MIN_ENTRADAS, (i) =>
      i === 0 ? entrada("Pilatos", ["Pilate", "pilate"]) : entrada(`t${i}`, [`w${i}`]),
    );
    expect(mensagem(dado)).toMatch(/entradas\.0\.en: termo en repetido/);
  });

  it("termo en com três palavras", () => {
    const dado = cheio(MIN_ENTRADAS, (i) =>
      i === 0 ? entrada("rio", ["the Jordan river"]) : entrada(`t${i}`, [`w${i}`]),
    );
    expect(mensagem(dado)).toMatch(/entradas\.0\.en\.0:.*uma ou duas palavras/);
  });

  it("termo en fora do ASCII", () => {
    const dado = cheio(MIN_ENTRADAS, (i) =>
      i === 0 ? entrada("Tácito", ["Tácitus"]) : entrada(`t${i}`, [`w${i}`]),
    );
    expect(mensagem(dado)).toMatch(/entradas\.0\.en\.0:.*ASCII/);
  });

  it("nenhum termo en, ou mais de quatro", () => {
    const sem = cheio(MIN_ENTRADAS, (i) =>
      i === 0 ? entrada("a", []) : entrada(`t${i}`, [`w${i}`]),
    );
    expect(mensagem(sem)).toMatch(/entradas\.0\.en:.*ao menos 1/);
    const cinco = cheio(MIN_ENTRADAS, (i) =>
      i === 0 ? entrada("a", ["w1", "w2", "w3", "w4", "w5"]) : entrada(`t${i}`, [`w${i}`]),
    );
    expect(mensagem(cinco)).toMatch(/entradas\.0\.en:.*no máximo 4/);
  });

  it("campo desconhecido (strictObject)", () => {
    const dado = cheio(MIN_ENTRADAS, (i) =>
      i === 0 ? { ...entrada("a", ["x"]), nota: "sobrou" } : entrada(`t${i}`, [`w${i}`]),
    );
    expect(mensagem(dado)).toMatch(/entradas\.0/);
    expect(mensagem({ ...cheio(MIN_ENTRADAS), extra: 1 })).toMatch(/raiz|Unrecognized key/);
  });

  it("raiz fora do contrato", () => {
    expect(() => interpretarGlossarioYaml("")).toThrow(/vazio/);
    expect(() => interpretarGlossarioYaml("entradas: [")).toThrow(/ilegível/);
    expect(mensagem({ entradas: "não é lista" })).toMatch(/entradas/);
  });
});

describe("conferirContraDerivados (corpus de cinco linhas)", () => {
  it("en fora do corpus é reprovado; en presente passa (sem caixa, palavra inteira)", () => {
    const g = interpretar(
      cheio(MIN_ENTRADAS, (i) =>
        i === 0
          ? entrada("Pilatos", ["pilate", "Pontius Pilate"])
          : i === 1
            ? entrada("Josefo", ["Josephus"])
            : i === 2
              ? entrada("crucificação", ["crucifixion"])
              : i === 3
                ? entrada("batismo", ["baptism"])
                : entrada(`t${i}`, [`w${i}`]),
      ),
    );
    const r = conferirContraDerivados(g, CORPUS);
    // os quatro termos aparecem; as 146 palavras inventadas não
    expect(r.enSemParagrafo).toHaveLength(MIN_ENTRADAS - 4);
    expect(r.enSemParagrafo).toContainEqual({ pt: "t4", en: "w4" });
    expect(r.enSemParagrafo).not.toContainEqual({ pt: "Pilatos", en: "pilate" });
    expect(r.enSemParagrafo).not.toContainEqual({ pt: "Pilatos", en: "Pontius Pilate" });
  });

  it("pedaço de palavra não vale: en tem de aparecer como palavra inteira", () => {
    const g = interpretar(
      cheio(MIN_ENTRADAS, (i) =>
        i === 0 ? entrada("Pilatos", ["late"]) : entrada(`t${i}`, [`w${i}`]),
      ),
    );
    const r = conferirContraDerivados(g, CORPUS);
    expect(r.enSemParagrafo).toContainEqual({ pt: "Pilatos", en: "late" });
  });

  it("pt sem palavra-chave de seção e fora do texto é reprovado", () => {
    const g = interpretar(
      cheio(MIN_ENTRADAS, (i) =>
        i === 0 ? entrada("inexistente", ["w0"]) : entrada(`t${i}`, [`w${i}`]),
      ),
    );
    const r = conferirContraDerivados(g, CORPUS);
    expect(r.ptSemPalavraChave).toContain("inexistente");
  });

  it("pt que é palavra-chave passa mesmo fora do texto; pt no texto passa sem ser palavra-chave (nome próprio)", () => {
    const g = interpretar(
      cheio(MIN_ENTRADAS, (i) =>
        i === 0
          ? entrada("crucificação", ["crucifixion"])
          : // palavra-chave
            i === 1
            ? entrada("Sinai", ["Sinai"])
            : // não é palavra-chave, mas está no texto
              entrada(`t${i}`, [`w${i}`]),
      ),
    );
    const r = conferirContraDerivados(g, CORPUS);
    expect(r.ptSemPalavraChave).not.toContain("crucificação");
    expect(r.ptSemPalavraChave).not.toContain("Sinai");
  });
});

describe("o arquivo real data/mapa-ia/glossario-pt-en.yaml", () => {
  // O arquivo só existe depois da Task 2 do plano; sem ele, o caso fica pulado e declarado no resumo.
  it.skipIf(!existsSync(ARQUIVO))(
    "respeita o esquema, tem 150 a 300 entradas, está em ordem e cabe em 64 KiB",
    () => {
      const gloss = interpretarGlossarioYaml(readFileSync(ARQUIVO, "utf8"), ARQUIVO);
      expect(gloss.entradas.length).toBeGreaterThanOrEqual(MIN_ENTRADAS);
      expect(gloss.entradas.length).toBeLessThanOrEqual(MAX_ENTRADAS);
      const pts = gloss.entradas.map((e) => e.pt);
      const ordenados = [...pts].sort((a, b) => a.localeCompare(b, "pt"));
      expect(pts).toEqual(ordenados);
      for (const e of gloss.entradas) expect(e.en).toEqual([...e.en].sort());
      expect(statSync(ARQUIVO).size).toBeLessThanOrEqual(64 * 1024);
    },
  );

  it.skipIf(!existsSync(ARQUIVO))(
    "declara no cabeçalho que é proposto por IA, não revisado por pessoa",
    () => {
      const texto = readFileSync(ARQUIVO, "utf8");
      expect(texto).toContain("proposto por IA");
      expect(texto).toContain("não revisado por pessoa");
      expect(texto).toContain("recall de base");
    },
  );

  it.skipIf(!existsSync(ARQUIVO))(
    "todo en aparece em algum parágrafo publicado e todo pt é palavra-chave ou nome no texto",
    () => {
      const gloss = interpretarGlossarioYaml(readFileSync(ARQUIVO, "utf8"), ARQUIVO);
      const r = conferirContraDerivados(gloss, lerCorpus());
      expect(r.enSemParagrafo).toEqual([]);
      expect(r.ptSemPalavraChave).toEqual([]);
    },
  );
});
