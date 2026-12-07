import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, posix, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { afterEach, describe, expect, it } from "vitest";

// Plano 05-26 (PROP-01; ASST-16, ASST-08, AD5-13; T-05-71): nenhum caminho de CÓDIGO entre o Assistente e as Propostas, nos dois sentidos.
//   - Lado do Assistente: `src/modules/assistente/**`, `src/components/assistente/**` e todo arquivo de `src/app` cujo caminho tem um
//     segmento com "assistente" (as rotas do estudante, do Admin e o cron). Nenhum deles importa o módulo das Propostas nem cita, em
//     cadeia de caracteres ou modelo de SQL, as tabelas `proposta_de_fonte`, `decisao_de_proposta_de_fonte` e `tarefa_de_ficha`.
//   - Lado das Propostas: `src/modules/propostas-de-fonte/**` e as páginas da fase em `src/app` (segmento `propostas` ou `propor`).
//     Nenhum importa o módulo do Assistente. Importar um COMPONENTE do Assistente só é aceito pela lista fechada abaixo (exceção medida).
//   - A única ligação permitida é o link por TEXTO `/acervo/propor?origem=assistente` (não é import nem nome de tabela).
// Imports são lidos pelo compilador TypeScript (não por expressão regular sobre o texto cru): comentário que cita o nome não conta.
// O QUE ESTE TESTE NÃO PROVA: ligação por caminho montado em tempo de execução, nem o comportamento do pipeline (isso é o teste de
// integração `assistente-isolado`). Mensagens trazem `regra: caminho`, nunca conteúdo. Guarda estática: prova nos dois sentidos
// (violações sintéticas reprovam; a árvore real passa) e com contagem mínima de arquivos lidos, para não passar vazia.

const AQUI = dirname(fileURLToPath(import.meta.url));
const RAIZ = join(AQUI, "..", "..", "..");

const MODULO_ASSISTENTE = "src/modules/assistente";
const COMPONENTES_ASSISTENTE = "src/components/assistente";
const MODULO_PROPOSTAS = "src/modules/propostas-de-fonte";
const TABELAS_DAS_PROPOSTAS = [
  "proposta_de_fonte",
  "decisao_de_proposta_de_fonte",
  "tarefa_de_ficha",
] as const;

/**
 * Exceção MEDIDA do lado das Propostas: arquivo da fase 5 que importa um COMPONENTE (nunca o módulo) do Assistente. Lista fechada: um
 * segundo arquivo, ou este deixando de importar, reprova. Quem a alarga declara a razão aqui e passa pela revisão do plano.
 */
const EXCECOES_DE_COMPONENTE = new Map<string, string>([
  [
    "src/app/(admin)/admin/acervo/propostas/decidir-dialogo.tsx",
    "reusa o selo visual `MarcaProvisoria` (texto provisório do dono); só apresentação, sem dado, sem módulo e sem rede",
  ],
]);

type Resultado = { violacoes: string[]; lidos: Record<string, number> };

const normalizado = (caminho: string): string => caminho.split(sep).join("/");
const sob = (caminho: string, pasta: string): boolean =>
  caminho === pasta || caminho.startsWith(`${pasta}/`);

/** Todos os arquivos sob um diretório; diretório ausente FALHA ALTO (nunca vira "limpo"). */
function arquivosEm(diretorio: string): string[] {
  const achados: string[] = [];
  const visitar = (caminho: string): void => {
    for (const entrada of readdirSync(caminho, { withFileTypes: true })) {
      const cheio = join(caminho, entrada.name);
      if (entrada.isDirectory()) visitar(cheio);
      else if (entrada.isFile()) achados.push(cheio);
    }
  };
  visitar(diretorio);
  return achados;
}

const ARQUIVO_DE_CODIGO = /\.(ts|tsx|mts|cts)$/;

/** Especificadores de import (estático, `export ... from`, `import x = require`, dinâmico, `require`, tipo) e as cadeias de caracteres. */
function lerArquivo(fonte: string, nome: string): { imports: string[]; textos: string[] } {
  const arquivo = ts.createSourceFile(nome, fonte, ts.ScriptTarget.Latest, true);
  const imports: string[] = [];
  const textos: string[] = [];
  const visitar = (no: ts.Node): void => {
    if (ts.isImportDeclaration(no) && ts.isStringLiteralLike(no.moduleSpecifier)) {
      imports.push(no.moduleSpecifier.text);
    } else if (
      ts.isExportDeclaration(no) &&
      no.moduleSpecifier !== undefined &&
      ts.isStringLiteralLike(no.moduleSpecifier)
    ) {
      imports.push(no.moduleSpecifier.text);
    } else if (
      ts.isImportEqualsDeclaration(no) &&
      ts.isExternalModuleReference(no.moduleReference) &&
      ts.isStringLiteralLike(no.moduleReference.expression)
    ) {
      imports.push(no.moduleReference.expression.text);
    } else if (ts.isCallExpression(no)) {
      const primeiro = no.arguments[0];
      const chama =
        no.expression.kind === ts.SyntaxKind.ImportKeyword ||
        (ts.isIdentifier(no.expression) && no.expression.text === "require");
      if (chama && primeiro !== undefined && ts.isStringLiteralLike(primeiro)) {
        imports.push(primeiro.text);
      }
    } else if (
      ts.isImportTypeNode(no) &&
      ts.isLiteralTypeNode(no.argument) &&
      ts.isStringLiteral(no.argument.literal)
    ) {
      imports.push(no.argument.literal.text);
    }
    if (
      ts.isStringLiteral(no) ||
      ts.isNoSubstitutionTemplateLiteral(no) ||
      ts.isTemplateHead(no) ||
      ts.isTemplateMiddle(no) ||
      ts.isTemplateTail(no)
    ) {
      textos.push(no.text);
    }
    ts.forEachChild(no, visitar);
  };
  visitar(arquivo);
  return { imports, textos };
}

/** Caminho (relativo à raiz do produto, com `/`) a que o especificador aponta, ou `null` se for pacote. */
function resolvidoPor(doArquivo: string, especificador: string): string | null {
  if (especificador.startsWith("@/")) return posix.normalize(`src/${especificador.slice(2)}`);
  if (especificador.startsWith("."))
    return posix.normalize(posix.join(posix.dirname(doArquivo), especificador));
  return null;
}
const aponta = (doArquivo: string, especificador: string, pasta: string): boolean => {
  const alvo = resolvidoPor(doArquivo, especificador);
  return alvo !== null && sob(alvo, pasta);
};

const temSegmentoAssistente = (caminho: string): boolean =>
  caminho.split("/").some((segmento) => segmento.toLowerCase().includes("assistente"));
const temSegmentoDePropostas = (caminho: string): boolean =>
  caminho.split("/").some((segmento) => segmento === "propostas" || segmento === "propor");

const ladoDoAssistente = (c: string): boolean =>
  sob(c, MODULO_ASSISTENTE) ||
  sob(c, COMPONENTES_ASSISTENTE) ||
  (sob(c, "src/app") && temSegmentoAssistente(c));
const ladoDasPropostas = (c: string): boolean =>
  sob(c, MODULO_PROPOSTAS) || (sob(c, "src/app") && temSegmentoDePropostas(c));

/** A varredura inteira, pura: recebe a raiz (a árvore real ou uma sintética) e a lista de exceções de componente. */
function varrer(raiz: string, excecoes: ReadonlyMap<string, string>): Resultado {
  const violacoes: string[] = [];
  const lidos: Record<string, number> = {
    assistente: 0,
    "assistente-modulo": 0,
    "assistente-componentes": 0,
    "assistente-rotas": 0,
    propostas: 0,
    "propostas-modulo": 0,
    "propostas-paginas": 0,
  };
  const usadas = new Set<string>();
  const arquivos = arquivosEm(join(raiz, "src"))
    .map((c) => normalizado(relative(raiz, c)))
    .filter((c) => ARQUIVO_DE_CODIGO.test(c))
    .sort();

  for (const caminho of arquivos) {
    const doAssistente = ladoDoAssistente(caminho);
    const dasPropostas = ladoDasPropostas(caminho);
    if (!doAssistente && !dasPropostas) continue;
    const { imports, textos } = lerArquivo(readFileSync(join(raiz, caminho), "utf8"), caminho);

    if (doAssistente) {
      lidos.assistente = (lidos.assistente ?? 0) + 1;
      const chave = sob(caminho, MODULO_ASSISTENTE)
        ? "assistente-modulo"
        : sob(caminho, COMPONENTES_ASSISTENTE)
          ? "assistente-componentes"
          : "assistente-rotas";
      lidos[chave] = (lidos[chave] ?? 0) + 1;
      if (imports.some((i) => aponta(caminho, i, MODULO_PROPOSTAS))) {
        violacoes.push(`assistente-importa-propostas: ${caminho}`);
      }
      if (textos.some((t) => TABELAS_DAS_PROPOSTAS.some((tabela) => t.includes(tabela)))) {
        violacoes.push(`assistente-cita-tabela-das-propostas: ${caminho}`);
      }
    }

    if (dasPropostas) {
      lidos.propostas = (lidos.propostas ?? 0) + 1;
      const chave = sob(caminho, MODULO_PROPOSTAS) ? "propostas-modulo" : "propostas-paginas";
      lidos[chave] = (lidos[chave] ?? 0) + 1;
      if (imports.some((i) => aponta(caminho, i, MODULO_ASSISTENTE))) {
        violacoes.push(`propostas-importa-modulo-do-assistente: ${caminho}`);
      }
      if (imports.some((i) => aponta(caminho, i, COMPONENTES_ASSISTENTE))) {
        if (excecoes.has(caminho)) usadas.add(caminho);
        else violacoes.push(`propostas-importa-componente-do-assistente: ${caminho}`);
      }
    }
  }
  for (const caminho of excecoes.keys()) {
    if (!usadas.has(caminho)) violacoes.push(`excecao-sem-uso: ${caminho}`);
  }
  return { violacoes, lidos };
}

// ---------------------------------------------------------------------------------------------------------------------------------
// Árvore sintética: arquivos mínimos num diretório temporário do teste.

const temporarios: string[] = [];
afterEach(() => {
  for (const pasta of temporarios.splice(0)) rmSync(pasta, { recursive: true, force: true });
});
function arvore(arquivos: Record<string, string>): string {
  const raiz = mkdtempSync(join(tmpdir(), "jnf-sem-acoplamento-"));
  temporarios.push(raiz);
  for (const [caminho, conteudo] of Object.entries(arquivos)) {
    mkdirSync(join(raiz, dirname(caminho)), { recursive: true });
    writeFileSync(join(raiz, caminho), conteudo);
  }
  return raiz;
}
const SEM_EXCECAO: ReadonlyMap<string, string> = new Map();

/** Base limpa: um arquivo de cada categoria, sem violação. */
const LIMPA: Record<string, string> = {
  "src/modules/assistente/orquestrador.ts": `export const x = 1;\n`,
  "src/components/assistente/estados.tsx": `export const y = 2;\n`,
  "src/app/(estudante)/assistente/page.tsx": `export default function P() { return null; }\n`,
  "src/modules/propostas-de-fonte/minhas.ts": `export const z = 3;\n`,
  "src/app/(estudante)/(leitura)/acervo/propor/page.tsx": `export default function P() { return null; }\n`,
};

describe("a varredura em árvore sintética (as duas direções, com controle negativo)", () => {
  it("controle negativo: a árvore limpa passa e lê os arquivos de cada lado", () => {
    const r = varrer(arvore(LIMPA), SEM_EXCECAO);
    expect(r.violacoes).toEqual([]);
    expect(r.lidos["assistente-modulo"]).toBe(1);
    expect(r.lidos["assistente-componentes"]).toBe(1);
    expect(r.lidos["assistente-rotas"]).toBe(1);
    expect(r.lidos["propostas-modulo"]).toBe(1);
    expect(r.lidos["propostas-paginas"]).toBe(1);
  });

  it("Assistente que importa o módulo das Propostas por alias reprova, citando só a regra e o caminho", () => {
    const raiz = arvore({
      ...LIMPA,
      "src/modules/assistente/recuperacao.ts": `import { listar } from "@/modules/propostas-de-fonte/minhas";\nexport const a = listar;\n`,
    });
    expect(varrer(raiz, SEM_EXCECAO).violacoes).toEqual([
      "assistente-importa-propostas: src/modules/assistente/recuperacao.ts",
    ]);
  });

  it("importa por caminho relativo, por reexportação e por import dinâmico: todas reprovam", () => {
    const raiz = arvore({
      ...LIMPA,
      "src/components/assistente/a.tsx": `import { f } from "../../modules/propostas-de-fonte/minhas";\nexport const a = f;\n`,
      "src/modules/assistente/b.ts": `export { g } from "@/modules/propostas-de-fonte/situacao";\n`,
      "src/app/(estudante)/assistente/c.ts": `export const c = () => import("@/modules/propostas-de-fonte/enviar");\n`,
    });
    expect(varrer(raiz, SEM_EXCECAO).violacoes).toEqual([
      "assistente-importa-propostas: src/app/(estudante)/assistente/c.ts",
      "assistente-importa-propostas: src/components/assistente/a.tsx",
      "assistente-importa-propostas: src/modules/assistente/b.ts",
    ]);
  });

  it("Assistente que cita `privado.proposta_de_fonte` num SQL reprova (cadeia e modelo), e as outras duas tabelas também", () => {
    const raiz = arvore({
      ...LIMPA,
      "src/modules/assistente/sql1.ts":
        'export const q = "select 1 from privado.proposta_de_fonte";\n',
      "src/modules/assistente/sql2.ts":
        // biome-ignore lint/suspicious/noTemplateCurlyInString: o texto é o código-fonte sintético de um modelo de SQL
        "export const q = (n: number) => `select ${n} from admin.tarefa_de_ficha`;\n",
      "src/modules/assistente/sql3.ts":
        // biome-ignore lint/suspicious/noTemplateCurlyInString: o texto é o código-fonte sintético de um modelo de SQL
        "export const q = (n: number) => `select ${n} from admin.decisao_de_proposta_de_fonte where x = ${n}`;\n",
    });
    expect(varrer(raiz, SEM_EXCECAO).violacoes).toEqual([
      "assistente-cita-tabela-das-propostas: src/modules/assistente/sql1.ts",
      "assistente-cita-tabela-das-propostas: src/modules/assistente/sql2.ts",
      "assistente-cita-tabela-das-propostas: src/modules/assistente/sql3.ts",
    ]);
  });

  it("arquivo das Propostas que importa o módulo do Assistente reprova (módulo e página)", () => {
    const raiz = arvore({
      ...LIMPA,
      "src/modules/propostas-de-fonte/acoplada.ts": `import { fabricarPerguntar } from "@/modules/assistente/orquestrador";\nexport const p = fabricarPerguntar;\n`,
      "src/app/(estudante)/(leitura)/acervo/propostas/lista.tsx": `import { t } from "../../../../../modules/assistente/textos";\nexport const l = t;\n`,
    });
    expect(varrer(raiz, SEM_EXCECAO).violacoes).toEqual([
      "propostas-importa-modulo-do-assistente: src/app/(estudante)/(leitura)/acervo/propostas/lista.tsx",
      "propostas-importa-modulo-do-assistente: src/modules/propostas-de-fonte/acoplada.ts",
    ]);
  });

  it("componente do Assistente importado do lado das Propostas reprova, salvo a exceção declarada; exceção sem uso reprova", () => {
    const arquivo = "src/app/(admin)/admin/acervo/propostas/dialogo.tsx";
    const raiz = arvore({
      ...LIMPA,
      [arquivo]: `import { Marca } from "@/components/assistente/estados";\nexport const d = Marca;\n`,
    });
    expect(varrer(raiz, SEM_EXCECAO).violacoes).toEqual([
      `propostas-importa-componente-do-assistente: ${arquivo}`,
    ]);
    expect(varrer(raiz, new Map([[arquivo, "razão de teste"]])).violacoes).toEqual([]);
    expect(varrer(arvore(LIMPA), new Map([[arquivo, "razão de teste"]])).violacoes).toEqual([
      `excecao-sem-uso: ${arquivo}`,
    ]);
  });

  it("comentário que cita o nome, o link por texto `/acervo/propor` e a palavra Assistente no lado das Propostas NÃO reprovam", () => {
    const raiz = arvore({
      ...LIMPA,
      "src/modules/assistente/textos.ts": `// não lê privado.proposta_de_fonte nem importa @/modules/propostas-de-fonte/minhas\n/* tarefa_de_ficha */\nexport const ROTA = "/acervo/propor?origem=assistente";\n`,
      "src/modules/propostas-de-fonte/rotulo.ts": `// Pela oferta do Assistente: import { x } from "@/modules/assistente/textos"\nexport const R = "Pela oferta do Assistente";\n`,
    });
    expect(varrer(raiz, SEM_EXCECAO).violacoes).toEqual([]);
  });

  it("arquivo fora dos dois lados que importa os dois módulos não é do escopo (a costura admin existe e não é acoplamento)", () => {
    const raiz = arvore({
      ...LIMPA,
      "src/app/(admin)/admin/page.tsx": `import { a } from "@/modules/assistente/orquestrador";\nimport { b } from "@/modules/propostas-de-fonte/minhas";\nexport const p = [a, b];\n`,
    });
    expect(varrer(raiz, SEM_EXCECAO).violacoes).toEqual([]);
  });

  it("diretório ausente falha alto, nunca vira árvore limpa", () => {
    expect(() => varrer(join(tmpdir(), "jnf-nao-existe-05-26"), SEM_EXCECAO)).toThrow();
  });
});

describe("a árvore real do produto", () => {
  it("nenhum caminho de código entre o Assistente e as Propostas, com contagem mínima de arquivos lidos", () => {
    const r = varrer(RAIZ, EXCECOES_DE_COMPONENTE);
    expect(r.violacoes).toEqual([]);
    // laços com contagem mínima: a varredura não pode passar vazia
    expect(r.lidos["assistente-modulo"]).toBeGreaterThanOrEqual(30);
    expect(r.lidos["assistente-componentes"]).toBeGreaterThanOrEqual(8);
    expect(r.lidos["assistente-rotas"]).toBeGreaterThanOrEqual(5);
    expect(r.lidos["propostas-modulo"]).toBeGreaterThanOrEqual(6);
    expect(r.lidos["propostas-paginas"]).toBeGreaterThanOrEqual(6);
  });

  it("a ligação por texto existe e é a única: o Assistente cita `/acervo/propor?origem=assistente` sem importar as Propostas", () => {
    const textos = readFileSync(join(RAIZ, MODULO_ASSISTENTE, "textos.ts"), "utf8");
    expect(textos).toContain("/acervo/propor?origem=assistente");
    const { imports } = lerArquivo(textos, "textos.ts");
    expect(
      imports.some((i) => aponta("src/modules/assistente/textos.ts", i, MODULO_PROPOSTAS)),
    ).toBe(false);
  });

  it("controle positivo na árvore real: a leitura enxerga os imports reais (o Assistente importa o próprio módulo; a exceção é achada)", () => {
    const orq = "src/modules/assistente/orquestrador.ts";
    const { imports } = lerArquivo(readFileSync(join(RAIZ, orq), "utf8"), orq);
    expect(imports.length).toBeGreaterThanOrEqual(3);
    const dialogo = "src/app/(admin)/admin/acervo/propostas/decidir-dialogo.tsx";
    const lido = lerArquivo(readFileSync(join(RAIZ, dialogo), "utf8"), dialogo);
    expect(lido.imports.some((i) => aponta(dialogo, i, COMPONENTES_ASSISTENTE))).toBe(true);
    expect(lido.imports.some((i) => aponta(dialogo, i, MODULO_ASSISTENTE))).toBe(false);
  });
});
