import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { stringify as escreverYaml } from "yaml";
import {
  acharVazamentos,
  descreverVazamento,
  gerarSaidas,
  linhasReservadas,
  montarLock,
  prepararPublicacaoIa,
} from "../../../scripts/acervo/preparar-publicacao-ia";
import { PASTA_IA } from "../../../scripts/acervo/publicacao-ia";

// O que cruza do planejamento privado para o repositório PÚBLICO (plano 02-28, D-26, T-02-77): o preparador recusa, sem escrever,
// comentário de rascunho, termo interno, linha de arquivo reservado e edição que não começa por "A confirmar", e as mensagens nomeiam
// só arquivo, linha e regra. O controle negativo prova que o detector acusa cada categoria.

const RAIZ = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const FIXTURES = path.join(RAIZ, "tests", "fixtures", "acervo", "rascunhos");
const temporarios: string[] = [];
afterAll(() => {
  for (const d of temporarios) rmSync(d, { recursive: true, force: true });
});

const lerDados = (): { nome: string; texto: string }[] => {
  const fichas = readdirSync(path.join(PASTA_IA, "fichas")).map((n) => ({
    nome: `fichas/${n}`,
    texto: readFileSync(path.join(PASTA_IA, "fichas", n), "utf8"),
  }));
  return [
    ...fichas,
    { nome: "graus.yaml", texto: readFileSync(path.join(PASTA_IA, "graus.yaml"), "utf8") },
  ];
};

const FICHA_OK =
  'slug: x\nedicao_consultada: "A confirmar: Editora, 2001"\ntese_pt: uma tese qualquer\n';

describe("o detector de vazamento", () => {
  it("os arquivos versionados de verdade não têm vazamento nenhum", () => {
    const dados = lerDados();
    expect(dados.length).toBeGreaterThan(2);
    expect(acharVazamentos(dados)).toEqual([]);
  });

  it("controle negativo: acusa cada categoria, nomeando arquivo, linha e regra e nunca o texto", () => {
    const casos: [string, string, string][] = [
      ["comentario-de-rascunho", "fichas/x.yaml", `# RASCUNHO\n${FICHA_OK}`],
      ["termo-de-processo", "fichas/x.yaml", `${FICHA_OK}limites_pt: o dono decide\n`],
      ["decisao-numerada", "fichas/x.yaml", `${FICHA_OK}limites_pt: ver D-20\n`],
      ["plano-ou-fase", "fichas/x.yaml", `${FICHA_OK}limites_pt: no plano 02 foi feito\n`],
      ["ferramenta-de-ia", "fichas/x.yaml", `${FICHA_OK}limites_pt: escrito pelo GLM\n`],
      ["ferramenta-de-ia", "graus.yaml", "- justificativa: revisto pelo Codex\n"],
      ["pessoa", "fichas/x.yaml", `${FICHA_OK}limites_pt: nota do Gustavo\n`],
      ["sinalizacao-de-rascunho", "graus.yaml", "- justificativa: TEXTO A CORRIGIR\n"],
      [
        "edicao-nao-comeca-por-a-confirmar",
        "fichas/x.yaml",
        "slug: x\nedicao_consultada: Primeira edição, 2001\n",
      ],
    ];
    for (const [regra, nome, texto] of casos) {
      const v = acharVazamentos([{ nome, texto }]);
      expect(
        v.map((x) => x.regra),
        `${regra} em ${nome}`,
      ).toContain(regra);
      for (const x of v) expect(descreverVazamento(x)).not.toContain("uma tese qualquer");
    }
    // O nome de um códice não é a ferramenta (o detector não dá falso alarme, e a ficha de Ehrman o usa).
    expect(
      acharVazamentos([
        {
          nome: "fichas/x.yaml",
          texto: `${FICHA_OK}limites_pt: o Codex Sinaiticus e o Codex Vaticanus\n`,
        },
      ]),
    ).toEqual([]);
    // Controle positivo do instrumento: texto limpo passa.
    expect(acharVazamentos([{ nome: "fichas/x.yaml", texto: FICHA_OK }])).toEqual([]);
  });

  it("linha de arquivo reservado (60 caracteres ou mais) na saída é acusada, com o número do arquivo e da linha, sem o texto", () => {
    const reservado =
      "curta\nEsta é uma linha longa de um texto reservado de avaliação, com bem mais de sessenta caracteres.\nfim\n";
    expect(linhasReservadas(reservado)).toHaveLength(1);
    const saida = {
      nome: "graus.yaml",
      texto:
        "- justificativa: >-\n    Esta é uma linha longa de um texto reservado de avaliação,\n    com bem mais de sessenta caracteres.\n",
    };
    const v = acharVazamentos([saida], [{ numero: 2, texto: reservado }]);
    expect(v.map((x) => x.regra)).toEqual(["linha-reservada(arquivo 2, linha 2)"]);
    expect(descreverVazamento(v[0] as (typeof v)[number])).not.toContain("linha longa");
    // Sem o texto reservado na saída, nada é acusado.
    expect(
      acharVazamentos(
        [{ nome: "graus.yaml", texto: "- afirmacao: a\n" }],
        [{ numero: 1, texto: reservado }],
      ),
    ).toEqual([]);
  });

  it("linha reservada com barra invertida ou aspas, que o YAML ESCAPA na saída, também é acusada (compara o valor decodificado)", () => {
    const linhas = [
      "Arquivo: C:\\privado\\avaliacao.txt contém uma observação interna sobre a classificação das respostas.",
      'Na pergunta 7 a resposta "esperada" não pode aparecer em nenhum texto que o Estudante leia ou veja.',
      "Há ainda o caso da linha com um acento ou caractere \u0001 de controle dentro dela, bem acima dos sessenta.",
    ];
    for (const [i, linha] of linhas.entries()) {
      const reservado = `curta\n${linha}\n`;
      const texto = escreverYaml(
        [{ afirmacao: "bh01-a1", texto: "x", grau_proposto: "consenso", justificativa: linha }],
        { lineWidth: 110, defaultStringType: "PLAIN", defaultKeyType: "PLAIN" },
      );
      // Controle do INSTRUMENTO: com barra invertida ou caractere de controle o texto serializado NÃO contém a linha crua (é isto que
      // fazia a comparação por texto falhar); a linha só com aspas o YAML deixa como está, e também tem de ser acusada.
      if (i !== 1) expect(texto.replace(/\s+/g, " ")).not.toContain(linha.slice(0, 60));
      const v = acharVazamentos([{ nome: "graus.yaml", texto }], [{ numero: 3, texto: reservado }]);
      expect(
        v.map((x) => x.regra),
        `linha ${i}`,
      ).toEqual(["linha-reservada(arquivo 3, linha 2)"]);
      // Sem a linha na saída, nada é acusado.
      expect(
        acharVazamentos(
          [{ nome: "graus.yaml", texto: escreverYaml([{ afirmacao: "bh01-a1", texto: "x" }]) }],
          [{ numero: 3, texto: reservado }],
        ),
      ).toEqual([]);
    }
  });
});

describe("o preparador", () => {
  const privadas = () => ({
    fichas: path.join(FIXTURES, "fichas"),
    propostas: path.join(FIXTURES, "propostas"),
  });

  it("é determinístico e deriva a edição de editora e ano, sempre começando por 'A confirmar'", () => {
    const a = gerarSaidas(privadas());
    const b = gerarSaidas(privadas());
    expect([...a.entries()]).toEqual([...b.entries()]);
    const ficha = a.get("fichas/obra-de-teste.yaml") ?? "";
    expect(ficha).toContain("A confirmar: Editora de Teste, 2001");
    expect(ficha).not.toContain("Primeira edição de teste");
    expect(a.has("graus.yaml")).toBe(true);
    expect(ficha.startsWith("#")).toBe(false);
    expect(ficha).not.toMatch(/^\s*#/m);
  });

  it("recusa, sem escrever, a saída com vazamento; com --verificar não escreve e reprova a diferença", () => {
    const saida = mkdtempSync(path.join(tmpdir(), "jnf-prep-"));
    temporarios.push(saida);
    const lock = path.join(saida, "lock.json");
    const base = {
      ...privadas(),
      reservados: [] as string[],
      saida,
      lock,
      verificar: false,
      travar: true,
    };
    // Texto reservado com uma linha da saída: recusa e não escreve nada.
    const reservado = path.join(saida, "reservado.txt");
    writeFileSync(
      reservado,
      `${(gerarSaidas(privadas()).get("graus.yaml") ?? "").split("\n").find((l) => l.length > 70) ?? ""}\n`,
    );
    expect(() => prepararPublicacaoIa({ ...base, reservados: [reservado] })).toThrow(
      /vazamento\(s\) e nada foi escrito/,
    );
    expect(readdirSync(saida)).toEqual(["reservado.txt"]);

    // Sem reservado: escreve, grava o lock; o segundo passo é idêntico (bytes) e --verificar sai limpo.
    const linhas = prepararPublicacaoIa(base);
    expect(linhas.join("\n")).toContain("lock gravado");
    const antes = readFileSync(path.join(saida, "fichas", "obra-de-teste.yaml"), "utf8");
    prepararPublicacaoIa(base);
    expect(readFileSync(path.join(saida, "fichas", "obra-de-teste.yaml"), "utf8")).toBe(antes);
    expect(prepararPublicacaoIa({ ...base, verificar: true, travar: false })[0]).toContain("OK");
    // Mexer no produto: --verificar reprova, nomeando o arquivo, sem escrever.
    mkdirSync(path.join(saida, "fichas"), { recursive: true });
    writeFileSync(path.join(saida, "fichas", "obra-de-teste.yaml"), `${antes}tese_extra: x\n`);
    expect(() => prepararPublicacaoIa({ ...base, verificar: true, travar: false })).toThrow(
      /difere do que as pastas privadas gerariam.*obra-de-teste/,
    );
  });

  it("o lock sobe a revisão só do arquivo que mudou", () => {
    const um = montarLock(gerarSaidas(privadas()), null);
    const dois = montarLock(gerarSaidas(privadas()), um);
    expect(JSON.stringify(dois.arquivos)).toBe(JSON.stringify(um.arquivos));
  });
});
