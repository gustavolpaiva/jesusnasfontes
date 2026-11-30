import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// D-01 (T-03-77): o Assistente NÃO tem superfície. Esta varredura transforma a decisão em fato
// mecânico: nenhum texto, diretório, importador, variável de ambiente ou SDK de provedor do Assistente
// chega ao Estudante (`src/app`, `src/components`) nem ao `package.json`.
//
// A lista de exceções do texto é a medida do HEAD de 30/11/2026
// (`grep -rn "Assistente" src/app src/components`: NENHUMA ocorrência) e o teste FIXA o número:
// crescer (ou encolher) em silêncio reprova.

const AQUI = dirname(fileURLToPath(import.meta.url));
const RAIZ = join(AQUI, "..", "..", "..");
const MODULO = "src/modules/assistente";

type Excecao = { arquivo: string; linha: number; razao: string };

// Medido no HEAD em 30/11/2026: NENHUMA ocorrência de "Assistente" em `src/app` e `src/components`.
// Para acrescentar uma exceção (por exemplo, texto de fase anterior citando o Assistente na política
// de privacidade), registre aqui arquivo, linha e a razão: o número é fixo e a revisão vê a mudança.
const EXCECOES: Excecao[] = [];

// Ferramentas de linha de comando do Assistente que importam o módulo (plano 03-66, T3.5, ASST-12): o arnês de avaliação roda a base
// lexical do plano 62 e o `avaliar` lê o tipo de veredito do validador. Rodam por `tsx` na máquina do operador, fora do build do
// Estudante: a exceção NÃO abre superfície (D-01 proíbe o que chega a `src/app`, `src/components` e ao `package.json`). A lista é
// FIXA e por arquivo: o teste (b2) exige que cada exceção importe o módulo de fato e que nada em `src/` importe `scripts/`.
const FERRAMENTAS_QUE_IMPORTAM: { arquivo: string; razao: string }[] = [
  {
    arquivo: "scripts/assistente/arnes.ts",
    razao: "arnês de avaliação: motor lexical sobre a recuperação e a expansão do plano 62",
  },
  {
    arquivo: "scripts/assistente/avaliar.ts",
    razao: "as quatro métricas: lê o tipo do veredito do validador de Citação (só tipo)",
  },
];

/** Onde a varredura de importadores NÃO entra: dependências, produtos de build, dados brutos, conteúdo. */
const SALTAR = (nome: string): boolean =>
  nome.startsWith(".") ||
  ["node_modules", "data", "content", "test-results", "playwright-report", "coverage"].includes(
    nome,
  );

/** Todos os arquivos sob um diretório (não segue links simbólicos, não entra nos nomes saltados). */
function arquivosEm(diretorio: string, saltar: (nome: string) => boolean = SALTAR): string[] {
  const achados: string[] = [];
  const visitar = (caminho: string): void => {
    for (const entrada of readdirSync(caminho, { withFileTypes: true })) {
      if (saltar(entrada.name)) continue;
      const cheio = join(caminho, entrada.name);
      if (entrada.isDirectory()) visitar(cheio);
      else if (entrada.isFile()) achados.push(cheio);
    }
  };
  visitar(diretorio);
  return achados;
}

function relativo(caminho: string): string {
  return relative(RAIZ, caminho);
}

/** Especificadores de import estático (`from "..."`), dinâmico (`import("...")`) e `require("...")`. */
function especificadores(conteudo: string): string[] {
  const achados: string[] = [];
  for (const re of [
    /\bfrom\s*["']([^"']+)["']/g,
    /\bimport\s*\(\s*["']([^"']+)["']\s*\)/g,
    /\brequire\s*\(\s*["']([^"']+)["']\s*\)/g,
  ]) {
    for (const achado of conteudo.matchAll(re)) {
      const especificador = achado[1];
      if (especificador !== undefined) achados.push(especificador);
    }
  }
  return achados;
}

/** Caminho normalizado (segmentos `.` e `..` resolvidos) do especificador relativo ou do alias `@/`. */
function resolvidoPor(doArquivo: string, especificador: string): string | null {
  let base: string | null = null;
  if (especificador.startsWith("@/")) base = `src/${especificador.slice(2)}`;
  else if (especificador.startsWith(".")) base = join(dirname(doArquivo), especificador);
  if (base === null) return null;
  const partes: string[] = [];
  for (const parte of base.split("/")) {
    if (parte === "" || parte === ".") continue;
    if (parte === "..") {
      partes.pop();
      continue;
    }
    partes.push(parte);
  }
  return partes.join("/");
}

/** O especificador aponta para dentro de `src/modules/assistente` (alias, caminho relativo ou com módulo por extenso)? */
function importaAssistente(doArquivo: string, especificador: string): boolean {
  if (especificador.includes("modules/assistente")) return true;
  const alvo = resolvidoPor(doArquivo, especificador);
  return alvo !== null && (alvo === MODULO || alvo.startsWith(`${MODULO}/`));
}

/** Diretórios chamados `assistente` em qualquer nível sob um diretório. */
function diretoriosAssistente(diretorio: string): string[] {
  const achados: string[] = [];
  const visitar = (caminho: string): void => {
    for (const entrada of readdirSync(caminho, { withFileTypes: true })) {
      if (!entrada.isDirectory()) continue;
      const cheio = join(caminho, entrada.name);
      if (entrada.name === "assistente") achados.push(cheio);
      visitar(cheio);
    }
  };
  visitar(diretorio);
  return achados;
}

describe("ausência de superfície do Assistente (D-01)", () => {
  it("(a) nenhum texto de src/app e src/components cita 'Assistente' fora da lista fixa de exceções", () => {
    const achados: string[] = [];
    for (const raiz of ["src/app", "src/components"]) {
      for (const arquivo of arquivosEm(join(RAIZ, raiz), () => false)) {
        const linhas = readFileSync(arquivo, "utf8").split("\n");
        for (const [i, linha] of linhas.entries()) {
          if (linha.includes("Assistente")) achados.push(`${relativo(arquivo)}:${i + 1}`);
        }
      }
    }
    // o número de exceções é FIXO: sem esta igualdade, a lista cresceu (ou encolheu) em silêncio
    expect(achados).toHaveLength(EXCECOES.length);
    expect(achados).toEqual(EXCECOES.map((excecao) => `${excecao.arquivo}:${excecao.linha}`));
  });

  it("(b) nenhum arquivo fora de src/modules/assistente, dos testes e das ferramentas listadas importa o módulo", () => {
    const violadores: string[] = [];
    for (const arquivo of arquivosEm(RAIZ)) {
      const caminho = relativo(arquivo);
      if (!/\.(ts|tsx|mts|cts|js|jsx|mjs)$/.test(caminho)) continue;
      // testes PODEM importar o módulo; o módulo pode importar a si mesmo
      if (caminho.startsWith("tests/") || caminho === MODULO || caminho.startsWith(`${MODULO}/`))
        continue;
      if (FERRAMENTAS_QUE_IMPORTAM.some((ferramenta) => ferramenta.arquivo === caminho)) continue;
      const conteudo = readFileSync(arquivo, "utf8");
      for (const especificador of especificadores(conteudo)) {
        if (importaAssistente(caminho, especificador))
          violadores.push(`${caminho}: ${especificador}`);
      }
    }
    expect(violadores).toEqual([]);
  });

  it("(b2) as ferramentas listadas importam o módulo de verdade, e nada em src/ importa scripts/", () => {
    for (const ferramenta of FERRAMENTAS_QUE_IMPORTAM) {
      const conteudo = readFileSync(join(RAIZ, ferramenta.arquivo), "utf8");
      expect(
        especificadores(conteudo).some((especificador) =>
          importaAssistente(ferramenta.arquivo, especificador),
        ),
        ferramenta.arquivo,
      ).toBe(true);
    }
    const importadoresDeScripts: string[] = [];
    for (const arquivo of arquivosEm(join(RAIZ, "src"), () => false)) {
      const caminho = relativo(arquivo);
      if (!/\.(ts|tsx|mts|cts|js|jsx|mjs)$/.test(caminho)) continue;
      for (const especificador of especificadores(readFileSync(arquivo, "utf8"))) {
        const alvo = resolvidoPor(caminho, especificador);
        if (alvo !== null && (alvo === "scripts" || alvo.startsWith("scripts/")))
          importadoresDeScripts.push(`${caminho}: ${especificador}`);
      }
    }
    expect(importadoresDeScripts).toEqual([]);
  });

  it("(c) não existe diretório assistente em src/app", () => {
    expect(diretoriosAssistente(join(RAIZ, "src/app")).map(relativo)).toEqual([]);
  });

  it("(d) src/lib/env.ts não cita ASSISTENTE_MOTORES nem variável de provedor", () => {
    const fonte = readFileSync(join(RAIZ, "src/lib/env.ts"), "utf8");
    expect(fonte).not.toContain("ASSISTENTE_MOTORES");
    const minusculas = fonte.toLowerCase();
    for (const provedor of ["cloudflare", "nvidia", "ollama", "anthropic"]) {
      expect(minusculas, provedor).not.toContain(provedor);
    }
  });

  it("(e) package.json sem SDK de provedor (openai, ollama, ai, @ai-sdk/*, @anthropic-ai/*)", () => {
    const pkg = JSON.parse(readFileSync(join(RAIZ, "package.json"), "utf8")) as {
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
    };
    const pacotes = [
      ...Object.keys(pkg.dependencies ?? {}),
      ...Object.keys(pkg.devDependencies ?? {}),
    ];
    for (const proibido of ["openai", "ollama", "ai"]) {
      expect(pacotes, proibido).not.toContain(proibido);
    }
    expect(pacotes.filter((pacote) => pacote.startsWith("@ai-sdk/"))).toEqual([]);
    expect(pacotes.filter((pacote) => pacote.startsWith("@anthropic-ai/"))).toEqual([]);
  });
});
