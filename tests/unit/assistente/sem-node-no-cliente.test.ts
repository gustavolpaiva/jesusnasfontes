import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterAll, describe, expect, it } from "vitest";

// Correção pos-Codex da ALTA do plano 04-18a: nenhum módulo alcançável (direta ou transitivamente) por um componente
// "use client" de src/components/assistente pode importar node:* — foi assim que o node:crypto do hash do consentimento
// chegou ao bundle do navegador (resposta-do-assistente → textos.ts → texto-de-consentimento.ts → node:crypto). O
// empacotador segue o grafo de imports de VALOR; este teste percorre o MESMO grafo sobre os arquivos reais (resolvendo
// @/ para src/, com .ts, .tsx e index) e reprova qualquer node:* no caminho, com a cadeia inteira no erro.
//
// As fronteiras da travessia são as do empacotador:
//   - módulo "use server" TERMINA o ramo: Server Action importada por cliente vira referência de RPC, o corpo nunca
//     entra no bundle do navegador (acao-perguntar.ts, acao-mapa-do-assistente.ts);
//   - `import type` / `export type` é apagado na compilação: não atravessa (consultas.ts, do painel do Mapa, chega ao
//     assistente só como tipo);
//   - especificador de pacote (react, next/link, lucide-react) não é código nosso: não atravessa.
//
// Controles com arquivos SINTÉTICOS em diretório temporário provam que o instrumento enxerga: um cliente puro passa, um
// cliente que alcança node:crypto (por reexportação, o formato do erro real) é apontado, "use server" não conta e
// `import type` não atravessa. Sem os controles, uma varredura que achasse zero componentes passaria no vazio.

const RAIZ = join(__dirname, "..", "..", "..");
const SRC = join(RAIZ, "src");
const PASTA_DOS_COMPONENTES = join(SRC, "components", "assistente");

/** A diretiva ("use client" / "use server") vale só no topo: antes dela, apenas comentários e linhas vazias. */
function temDiretriz(conteudo: string, diretriz: string): boolean {
  for (const linha of conteudo.split("\n")) {
    const limpa = linha.trim();
    if (limpa === "" || limpa.startsWith("//") || limpa.startsWith("/*") || limpa.startsWith("*"))
      continue;
    const semPontoEVirgula = limpa.replace(/;$/, "");
    return semPontoEVirgula === `"${diretriz}"` || semPontoEVirgula === `'${diretriz}'`;
  }
  return false;
}

/**
 * Os especificadores importados por VALOR: `import ... from`, `export ... from` (reexportação, o formato do erro real),
 * `export * from`, `import "efeito"` e `import("...")` dinâmico. `import type` / `export type` fica DE FORA (apagado na
 * compilação). `import { type A, b }` entra: sobra valor nele, a declaração sobrevive ao compilador.
 */
function importacoesDeValor(conteudo: string): string[] {
  const especificadores: string[] = [];
  for (const m of conteudo.matchAll(
    /^\s*(?:import|export)\s+(type\b)?[^;'"=]*?\bfrom\s+["']([^"']+)["']/gm,
  )) {
    if (m[1] === undefined) especificadores.push(m[2] as string);
  }
  for (const m of conteudo.matchAll(/^\s*import\s+["']([^"']+)["']/gm)) {
    especificadores.push(m[1] as string);
  }
  for (const m of conteudo.matchAll(/\bimport\s*\(\s*["']([^"']+)["']\s*\)/g)) {
    especificadores.push(m[1] as string);
  }
  return especificadores;
}

/** O caminho interno que o especificador resolve (./, ../ e @/ para src/), ou null se for pacote externo. */
function caminhoInterno(especificador: string, arquivoQueImporta: string): string | null {
  if (especificador.startsWith("@/")) return join(SRC, especificador.slice(2));
  if (especificador.startsWith("./") || especificador.startsWith("../"))
    return resolve(dirname(arquivoQueImporta), especificador);
  return null;
}

/** O caminho exato, depois .ts, .tsx e index: o arquivo que existe de verdade, ou null. */
function arquivoExiste(base: string): string | null {
  const candidatos = [
    base,
    `${base}.ts`,
    `${base}.tsx`,
    join(base, "index.ts"),
    join(base, "index.tsx"),
  ];
  for (const candidato of candidatos) {
    try {
      if (statSync(candidato).isFile()) return candidato;
    } catch {
      // não existe: tenta o próximo candidato
    }
  }
  return null;
}

/** Lê o arquivo que o caminho resolve (com extensão), ou null se não é arquivo nosso alcançável. */
function lerDoDisco(caminho: string): string | null {
  const real = arquivoExiste(caminho);
  return real === null ? null : readFileSync(real, "utf8");
}

/** Uma violação: o arquivo do grafo do cliente que importa node:*, o especificador e a cadeia até a entrada. */
type Violacao = { arquivo: string; especificador: string; cadeia: string[] };

/**
 * Percorre o grafo de imports de VALOR a partir de um componente "use client" e devolve todo node:* alcançável, com a
 * cadeia em caminhos reais. Para em módulo "use server" (o corpo vira referência de RPC, não bundle) e em especificador
 * de pacote; `import type` já ficou de fora na extração.
 */
function violacoesDeNode(entrada: string): Violacao[] {
  const violacoes: Violacao[] = [];
  const visitados = new Set<string>();
  const pilha: { arquivo: string; cadeia: string[] }[] = [{ arquivo: entrada, cadeia: [entrada] }];
  while (pilha.length > 0) {
    const atual = pilha.pop();
    if (atual === undefined) continue;
    if (visitados.has(atual.arquivo)) continue;
    visitados.add(atual.arquivo);
    const conteudo = lerDoDisco(atual.arquivo);
    if (conteudo === null) continue;
    if (temDiretriz(conteudo, "use server")) continue;
    for (const especificador of importacoesDeValor(conteudo)) {
      if (especificador.startsWith("node:")) {
        violacoes.push({ arquivo: atual.arquivo, especificador, cadeia: atual.cadeia });
        continue;
      }
      const base = caminhoInterno(especificador, atual.arquivo);
      if (base === null) continue;
      const real = arquivoExiste(base);
      if (real === null || visitados.has(real)) continue;
      pilha.push({ arquivo: real, cadeia: [...atual.cadeia, real] });
    }
  }
  return violacoes;
}

/** Todos os .ts e .tsx de uma pasta, em profundidade. */
function arquivosDaPasta(pasta: string): string[] {
  return readdirSync(pasta).flatMap((nome) => {
    const caminho = join(pasta, nome);
    if (statSync(caminho).isDirectory()) return arquivosDaPasta(caminho);
    return /\.tsx?$/.test(nome) ? [caminho] : [];
  });
}

const componentesCliente = arquivosDaPasta(PASTA_DOS_COMPONENTES)
  .map((caminho) => ({ caminho, conteudo: readFileSync(caminho, "utf8") }))
  .filter(({ conteudo }) => temDiretriz(conteudo, "use client"));

describe('sem node:* no cliente: o grafo de imports dos componentes "use client" do Assistente', () => {
  it('a varredura achou os componentes "use client" conhecidos (o teste não passa no vazio)', () => {
    const nomes = componentesCliente.map(({ caminho }) => caminho.slice(SRC.length + 1));
    for (const esperado of [
      join("components", "assistente", "resposta-do-assistente.tsx"),
      join("components", "assistente", "formulario-de-pergunta.tsx"),
      join("components", "assistente", "painel-do-mapa-do-assistente.tsx"),
    ]) {
      expect(nomes, `componente esperado e não varrido: ${esperado}`).toContain(esperado);
    }
  });

  it('nenhum módulo alcançável por um "use client" importa node:* (o navegador não tem Node)', () => {
    const violacoes = componentesCliente.flatMap(({ caminho }) => violacoesDeNode(caminho));
    const relatorio = violacoes
      .map(
        (v) =>
          `${v.cadeia.map((c) => c.slice(RAIZ.length + 1)).join(" → ")} importa "${v.especificador}"`,
      )
      .join("\n");
    expect(relatorio, `node:* alcançável pelo bundle do cliente:\n${relatorio}`).toBe("");
  });
});

// ======================================================================================================================
// Controles do instrumento com arquivos SINTÉTICOS (diretório temporário, apagado no fim): provam que a travessia
// enxerga o erro do formato real — um intermediário que REEXPORTA de um módulo com node:* — e que as fronteiras
// ("use server", `import type`) têm a semântica declarada, não a semântica que faz o teste passar.
// ======================================================================================================================

const PASTA_SINTETICA = mkdtempSync(join(tmpdir(), "sem-node-no-cliente-"));

function sintetico(nome: string, conteudo: string): string {
  const caminho = join(PASTA_SINTETICA, nome);
  writeFileSync(caminho, `${conteudo}\n`);
  return caminho;
}

afterAll(() => {
  rmSync(PASTA_SINTETICA, { recursive: true, force: true });
});

describe("sem node:* no cliente: controles com arquivos sintéticos", () => {
  it("cliente que importa módulo puro: nenhuma violação (a travessia não falsifica)", () => {
    const cliente = sintetico("cliente-puro.tsx", '"use client";\nimport { valor } from "./puro";');
    sintetico("puro.ts", "export const valor = 1;");
    expect(violacoesDeNode(cliente)).toEqual([]);
  });

  it("controle negativo: cliente cujo intermediário reexporta de módulo com node:crypto é APONTADO, com a cadeia", () => {
    const cliente = sintetico(
      "cliente-impuro.tsx",
      '"use client";\nimport { h } from "./intermediario";',
    );
    const intermediario = sintetico("intermediario.ts", 'export { h } from "./impuro";');
    const impuro = sintetico(
      "impuro.ts",
      'import { createHash } from "node:crypto";\nexport const h = createHash("sha256").digest("hex");',
    );
    const violacoes = violacoesDeNode(cliente);
    expect(violacoes).toHaveLength(1);
    expect(violacoes[0]?.especificador).toBe("node:crypto");
    expect(violacoes[0]?.arquivo).toBe(impuro);
    expect(violacoes[0]?.cadeia).toEqual([cliente, intermediario, impuro]);
  });

  it('módulo "use server" termina o ramo: o corpo da Server Action não vai ao bundle do cliente', () => {
    const cliente = sintetico(
      "cliente-acao.tsx",
      '"use client";\nimport { ler } from "./acao-sintetica";',
    );
    sintetico(
      "acao-sintetica.ts",
      '"use server";\nimport { readFileSync } from "node:fs";\nexport async function ler() { return readFileSync("/dev/null", "utf8"); }',
    );
    expect(violacoesDeNode(cliente)).toEqual([]);
  });

  it("`import type` é apagado na compilação: não atravessa o grafo", () => {
    const cliente = sintetico(
      "cliente-tipo.tsx",
      '"use client";\nimport type { Coisa } from "./impuro";',
    );
    expect(violacoesDeNode(cliente)).toEqual([]);
  });
});
