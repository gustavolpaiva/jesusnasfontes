import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { stringify } from "yaml";
import { ErroContrato } from "@/modules/acervo/schemas";
import {
  interpretarVocabularioYaml,
  MAX_TEMAS,
  MIN_TEMAS,
  TAMANHO_MAX_DESCRICAO,
  TAMANHO_MAX_ID,
  TAMANHO_MAX_NOME,
} from "../../../scripts/mapa/temas-esquema";

// Contrato do vocabulário fechado de Temas (plano 03-19, D-14): a FORMA. Cada regra reprovada tem o
// seu caso; o arquivo real é validado ao final e só existe depois da Task 2 do plano.

const RAIZ = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const ARQUIVO = path.join(RAIZ, "data", "mapa-ia", "temas-vocabulario.yaml");
const PESSOAS = path.join(RAIZ, "data", "mapa-derivados", "theographic", "pessoas.json");
const LUGARES = path.join(RAIZ, "data", "mapa-derivados", "theographic", "lugares.json");

const base = (i: number, extra: Record<string, unknown> = {}) => ({
  id: `tema-de-teste-${i}`,
  nome_pt: `Tema de teste ${i}`,
  descricao_pt: "Descrição sintética de teste.",
  grupo: "grupo de teste",
  ...extra,
});

const vocabulario = (temas: Record<string, unknown>[]) => ({ temas });
const cheio = (n: number, alterar?: (i: number) => Record<string, unknown>) =>
  vocabulario(Array.from({ length: n }, (_, i) => (alterar ? alterar(i) : base(i))));

const interpretar = (dado: unknown) => interpretarVocabularioYaml(stringify(dado));
const mensagem = (dado: unknown) => {
  try {
    interpretar(dado);
  } catch (erro) {
    expect(erro).toBeInstanceOf(ErroContrato);
    return (erro as Error).message;
  }
  throw new Error("aceitou o que devia recusar");
};

describe("esquema do vocabulário: o que aceita", () => {
  it(`aceita ${MIN_TEMAS} Temas válidos e ${MAX_TEMAS} Temas válidos`, () => {
    expect(interpretar(cheio(MIN_TEMAS)).temas).toHaveLength(MIN_TEMAS);
    expect(interpretar(cheio(MAX_TEMAS)).temas).toHaveLength(MAX_TEMAS);
  });
});

describe("esquema do vocabulário: MAPA-11 (sem data nem era por extenso no nome e na descrição)", () => {
  const datados: [string, string][] = [
    ["ano por extenso", "Jesus foi batizado no ano vinte e nove"],
    ["ano um", "Nascimento no ano um"],
    ["numeral composto no fim", "Batismo em vinte e nove"],
    ["mês por extenso", "Ceia em março"],
    ["era", "Fatos antes de Cristo por extenso: quatro mil anos antes de Cristo"],
  ];
  for (const [rotulo, texto] of datados) {
    it(`recusa descricao_pt com ${rotulo}`, () => {
      expect(
        mensagem(cheio(MIN_TEMAS, (i) => base(i, i === 0 ? { descricao_pt: texto } : {}))),
      ).toMatch(/descricao_pt não pode conter data/);
    });
    it(`recusa nome_pt com ${rotulo}`, () => {
      expect(
        mensagem(cheio(MIN_TEMAS, (i) => base(i, i === 0 ? { nome_pt: texto.slice(0, 60) } : {}))),
      ).toMatch(/nome_pt não pode conter/);
    });
  }
  it("controle positivo: duração e contagem seguem aceitas", () => {
    expect(
      interpretar(
        cheio(MIN_TEMAS, (i) =>
          base(
            i,
            i === 0
              ? { descricao_pt: "Cura em vinte e cinco dias, depois de dezoito anos de doença." }
              : {},
          ),
        ),
      ).temas,
    ).toHaveLength(MIN_TEMAS);
  });
});

describe("esquema do vocabulário: o que recusa (uma regra por caso)", () => {
  it("menos de 60 Temas", () => {
    expect(mensagem(cheio(MIN_TEMAS - 1))).toMatch(/temas:.*ao menos 60/);
  });

  it("mais de 100 Temas", () => {
    expect(mensagem(cheio(MAX_TEMAS + 1))).toMatch(/temas:.*no máximo 100/);
  });

  it("id repetido", () => {
    const dado = cheio(MIN_TEMAS, (i) => base(i, i === 1 ? { id: base(0).id } : {}));
    expect(mensagem(dado)).toMatch(/temas\.1\.id: id repetido/);
  });

  it("nome repetido sem acento e sem caixa", () => {
    const dado = cheio(MIN_TEMAS, (i) =>
      base(i, i === 1 ? { nome_pt: "perdao" } : i === 2 ? { nome_pt: "Perdão" } : {}),
    );
    expect(mensagem(dado)).toMatch(/temas\.2\.nome_pt: nome_pt repetido/);
  });

  it("id fora do formato", () => {
    expect(mensagem(cheio(MIN_TEMAS, (i) => base(i, i === 0 ? { id: "TemaRuim" } : {})))).toMatch(
      /temas\.0\.id:.*letras minúsculas/,
    );
    expect(mensagem(cheio(MIN_TEMAS, (i) => base(i, i === 0 ? { id: "com espaço" } : {})))).toMatch(
      /temas\.0\.id:/,
    );
  });

  it("id com mais de 40 caracteres", () => {
    const id = `t${"e".repeat(TAMANHO_MAX_ID)}`;
    expect(mensagem(cheio(MIN_TEMAS, (i) => base(i, i === 0 ? { id } : {})))).toMatch(
      /temas\.0\.id:.*40/,
    );
  });

  it("nome com menos de 2 ou mais de 60 caracteres", () => {
    expect(mensagem(cheio(MIN_TEMAS, (i) => base(i, i === 0 ? { nome_pt: "A" } : {})))).toMatch(
      /temas\.0\.nome_pt:.*2 caracteres/,
    );
    const nome = `T${"e".repeat(TAMANHO_MAX_NOME)}`;
    expect(mensagem(cheio(MIN_TEMAS, (i) => base(i, i === 0 ? { nome_pt: nome } : {})))).toMatch(
      /temas\.0\.nome_pt:.*60/,
    );
  });

  it("nome com os termos que a interface evita (tópico, assunto, tag)", () => {
    for (const nome_pt of ["Um tópico qualquer", "Assunto geral", "Minha tag favorita"])
      expect(mensagem(cheio(MIN_TEMAS, (i) => base(i, i === 0 ? { nome_pt } : {})))).toMatch(
        /temas\.0\.nome_pt:.*tópico, assunto ou tag/,
      );
  });

  it("nome com algarismo de ano de 3 a 4 dígitos", () => {
    for (const nome_pt of ["Guerra de 70 anos depois de 1000", "O ano 70.586 marca"])
      expect(mensagem(cheio(MIN_TEMAS, (i) => base(i, i === 0 ? { nome_pt } : {})))).toMatch(
        /temas\.0\.nome_pt:.*algarismo de ano/,
      );
  });

  it("descrição vazia, com ponto de exclamação ou longa demais", () => {
    expect(mensagem(cheio(MIN_TEMAS, (i) => base(i, i === 0 ? { descricao_pt: "" } : {})))).toMatch(
      /temas\.0\.descricao_pt:.*vazia/,
    );
    expect(
      mensagem(cheio(MIN_TEMAS, (i) => base(i, i === 0 ? { descricao_pt: "Frase!" } : {}))),
    ).toMatch(/temas\.0\.descricao_pt:.*exclamação/);
    const longa = "d".repeat(TAMANHO_MAX_DESCRICAO + 1);
    expect(
      mensagem(cheio(MIN_TEMAS, (i) => base(i, i === 0 ? { descricao_pt: longa } : {}))),
    ).toMatch(/temas\.0\.descricao_pt:.*160/);
  });

  it("campo desconhecido (strictObject)", () => {
    expect(mensagem(cheio(MIN_TEMAS, (i) => base(i, i === 0 ? { nota: "sobrou" } : {})))).toMatch(
      /temas\.0/,
    );
    expect(mensagem({ ...cheio(MIN_TEMAS), extra: 1 })).toMatch(/raiz|Unrecognized key/);
  });

  it("raiz fora do contrato", () => {
    expect(() => interpretarVocabularioYaml("")).toThrow(/vazio/);
    expect(() => interpretarVocabularioYaml("temas: [")).toThrow(/ilegível/);
    expect(mensagem({ temas: "não é lista" })).toMatch(/temas/);
  });
});

describe("o arquivo real data/mapa-ia/temas-vocabulario.yaml", () => {
  it("respeita o esquema, tem 60 a 100 Temas e cabe em 64 KiB", () => {
    const texto = readFileSync(ARQUIVO, "utf8");
    const vocab = interpretarVocabularioYaml(texto, ARQUIVO);
    expect(vocab.temas.length).toBeGreaterThanOrEqual(MIN_TEMAS);
    expect(vocab.temas.length).toBeLessThanOrEqual(MAX_TEMAS);
    expect(statSync(ARQUIVO).size).toBeLessThanOrEqual(64 * 1024);
  });

  it("declara no cabeçalho que é proposto por IA, não revisado por pessoa", () => {
    const texto = readFileSync(ARQUIVO, "utf8");
    expect(texto).toContain("proposto por IA");
    expect(texto).toContain("não revisado por pessoa");
    expect(texto).toContain("inferência dos dois modelos");
    expect(texto).toContain("não afirma que seja verdade");
  });

  // A conferência contra Pessoas e Lugares só roda quando os derivados do Theographic existirem
  // (planos 08 e 09). Sem eles, o caso fica pulado e declarado NÃO EXERCIDO no resumo do plano.
  it.skipIf(!existsSync(PESSOAS) || !existsSync(LUGARES))(
    "nenhum nome é de Pessoa ou de Lugar (coincidência exata)",
    () => {
      const vocab = interpretarVocabularioYaml(readFileSync(ARQUIVO, "utf8"), ARQUIVO);
      const nomes = new Set(vocab.temas.map((t) => t.nome_pt));
      const nomesDe = (arquivo: string): string[] => {
        const dados = JSON.parse(readFileSync(arquivo, "utf8")) as Record<string, unknown>[];
        return dados
          .flatMap((d) => [d.nome, d.nome_pt, d.name, d.title])
          .filter((n): n is string => typeof n === "string");
      };
      for (const nome of [...nomesDe(PESSOAS), ...nomesDe(LUGARES)])
        expect(nomes.has(nome)).toBe(false);
    },
  );
});
