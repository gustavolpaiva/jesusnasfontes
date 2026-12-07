import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, posix, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { carregarEntradas, type EntradaDeSuperficie } from "../../support/superficie/carregar";
import fase3 from "../../support/superficie/fase3";

// Superfície do Assistente (ASST-16, plano 04-02; supera a D-01 "sem superfície", que terminou na Fase 4).
//
// COMO ACRESCENTAR UM IMPORTADOR: o plano que cria a rota, o componente, a ação ou a ferramenta que importa
// `src/modules/assistente` cria, NO MESMO COMMIT, o SEU `tests/support/superficie/04-NN.ts` com uma entrada
// `{ arquivo, razao }` por arquivo (e `texto: <número fixo de linhas>` se o arquivo escreve "Assistente" em src/app
// ou src/components). Nunca se edita o arquivo de outro plano.
// QUEM APROVA: a revisão cruzada do plano que cria o importador (G8): a mudança da lista aparece no diff.
// O QUE ESTE TESTE NÃO PROVA: que a rota é segura. Ele só garante que nenhum importador, nenhum texto, nenhuma chave e nenhum
// `fetch` aparecem sem entrada e razão escritas; a segurança de cada rota é dos testes do plano que a cria.
//
// Formas de importação contadas (todas): `import x from`, `import type`, `export ... from`, `import "..."`, `import("...")`,
// `require("...")`, por alias `@/` ou caminho relativo. Limite conhecido: a leitura é textual (uma citação em comentário também
// conta, a favor da prova); `import(variavel)` e caminho montado em tempo de execução não são vistos.

const AQUI = dirname(fileURLToPath(import.meta.url));
const RAIZ = join(AQUI, "..", "..", "..");
const PASTA_DE_ENTRADAS = join(RAIZ, "tests", "support", "superficie");
const MODULO = "src/modules/assistente";

type Resultado = { violacoes: string[]; lidos: Record<string, number>; importadores: string[] };

/** Onde a varredura NÃO entra: dependências, produtos de build, dados brutos, conteúdo. */
const SALTAR = (nome: string): boolean =>
  nome.startsWith(".") ||
  ["node_modules", "data", "content", "test-results", "playwright-report", "coverage"].includes(
    nome,
  );

/** Todos os arquivos sob um diretório (não segue links simbólicos; diretório ausente FALHA ALTO, nunca vira "limpo"). */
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

const ARQUIVO_DE_CODIGO = /\.(ts|tsx|mts|cts|js|jsx|mjs|cjs)$/;

/** Especificadores de import estático (`from "..."`: cobre `import type` e `export ... from`), de efeito colateral (`import "..."`), dinâmico e `require`. */
function especificadores(conteudo: string): string[] {
  const achados: string[] = [];
  for (const re of [
    /\bfrom\s*["']([^"']+)["']/g,
    /\bimport\s*["']([^"']+)["']/g,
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
  if (especificador.startsWith("@/")) return posix.normalize(`src/${especificador.slice(2)}`);
  if (especificador.startsWith("."))
    return posix.normalize(posix.join(posix.dirname(doArquivo), especificador));
  return null;
}

/** O especificador aponta para dentro de `src/modules/assistente` (alias, caminho relativo ou com o módulo por extenso)? */
function importaAssistente(doArquivo: string, especificador: string): boolean {
  if (especificador.includes("modules/assistente")) return true;
  const alvo = resolvidoPor(doArquivo, especificador);
  return alvo !== null && (alvo === MODULO || alvo.startsWith(`${MODULO}/`));
}

const SDK_PROIBIDO = (pacote: string): boolean =>
  ["openai", "ollama", "ai"].includes(pacote) ||
  ["@ai-sdk/", "@anthropic-ai/", "@cloudflare/"].some((prefixo) => pacote.startsWith(prefixo));

/** Quem pode citar o nome da chave do provedor e quem pode chamar `fetch` dentro do módulo (nomes relativos ao módulo). */
// `admin-estado.ts` (plano 04-31a) só confere a EXISTÊNCIA da variável do token, pelo nome, para o painel do Admin: nunca lê nem devolve o valor
// (o teste dele prende isso).
const LE_A_CHAVE = new Set([
  "adaptador-openai.ts",
  "adaptador-embeddings.ts",
  "motores-do-app.ts",
  "admin-estado.ts",
]);
const CHAMA_FETCH = new Set(["adaptador-openai.ts", "adaptador-embeddings.ts"]);
const NOME_DA_CHAVE_DO_PROVEDOR = /CLOUDFLARE_API_TOKEN/;
const NOME_DE_CHAVE_DE_API = /\b[A-Z0-9_]*API_KEY\b/;

const normalizado = (caminho: string): string => caminho.split(sep).join("/");
const sob = (caminho: string, pasta: string): boolean =>
  caminho === pasta || caminho.startsWith(`${pasta}/`);

/** A varredura inteira, pura: recebe a raiz (a árvore real ou uma sintética) e as entradas permitidas. Mensagens: `regra: caminho`, nunca conteúdo. */
function varrer(raiz: string, entradas: EntradaDeSuperficie[]): Resultado {
  const violacoes: string[] = [];
  const lidos: Record<string, number> = {};
  const importadores: string[] = [];
  const linhasDeTexto = new Map<string, number>();
  const porArquivo = new Map<string, EntradaDeSuperficie>();
  for (const entrada of entradas)
    if (!porArquivo.has(entrada.arquivo)) porArquivo.set(entrada.arquivo, entrada);
  const textoDeclarado = (arquivo: string): number | null => {
    const texto = porArquivo.get(arquivo)?.texto;
    const naArea = sob(arquivo, "src/app") || sob(arquivo, "src/components");
    return texto !== undefined && Number.isInteger(texto) && texto > 0 && naArea ? texto : null;
  };

  // `src` é varrido sem saltar nada (como antes); o resto, com a regra de pastas saltadas
  const arquivos = [
    ...new Set(
      [...arquivosEm(raiz), ...arquivosEm(join(raiz, "src"), () => false)].map((c) =>
        normalizado(relative(raiz, c)),
      ),
    ),
  ].sort();

  for (const caminho of arquivos) {
    for (const area of ["src/app", "src/components", MODULO, "scripts"]) {
      if (sob(caminho, area)) lidos[area] = (lidos[area] ?? 0) + 1;
    }
    const noModulo = sob(caminho, MODULO);
    const emTeste = sob(caminho, "tests");
    const conteudo = emTeste ? "" : readFileSync(join(raiz, caminho), "utf8");

    // (c) a palavra "Assistente" em src/app e src/components, por contagem fixa de linhas
    if (sob(caminho, "src/app") || sob(caminho, "src/components")) {
      const quantas = conteudo.split("\n").filter((linha) => linha.includes("Assistente")).length;
      if (quantas > 0) {
        linhasDeTexto.set(caminho, quantas);
        if (textoDeclarado(caminho) === null) violacoes.push(`texto-fora-da-lista: ${caminho}`);
      }
    }
    if (!ARQUIVO_DE_CODIGO.test(caminho)) continue;

    // (a) importador do módulo fora do módulo e dos testes só com entrada
    if (
      !emTeste &&
      !noModulo &&
      especificadores(conteudo).some((e) => importaAssistente(caminho, e))
    ) {
      importadores.push(caminho);
      if (!porArquivo.has(caminho)) violacoes.push(`importador-fora-da-lista: ${caminho}`);
    }
    // (g) nada em src/ importa scripts/
    if (
      sob(caminho, "src") &&
      especificadores(conteudo).some((e) => {
        const alvo = resolvidoPor(caminho, e);
        return alvo !== null && sob(alvo, "scripts");
      })
    ) {
      violacoes.push(`src-importa-scripts: ${caminho}`);
    }
    // (e) o nome da chave do provedor só nos arquivos que a leem; `*_API_KEY` só vale dentro do módulo
    const nomeNoModulo = noModulo ? caminho.slice(MODULO.length + 1) : "";
    if (sob(caminho, "src") && !(noModulo && LE_A_CHAVE.has(nomeNoModulo))) {
      if (
        NOME_DA_CHAVE_DO_PROVEDOR.test(conteudo) ||
        (noModulo && NOME_DE_CHAVE_DE_API.test(conteudo))
      ) {
        violacoes.push(`chave-fora-do-lugar: ${caminho}`);
      }
    }
    // (f) `fetch` no módulo só nos dois adaptadores
    if (noModulo && !CHAMA_FETCH.has(nomeNoModulo) && /\bfetch\b/.test(conteudo)) {
      violacoes.push(`fetch-fora-do-adaptador: ${caminho}`);
    }
  }

  // a própria lista: nos dois sentidos (importador sem entrada, acima; entrada sem importador, aqui)
  const vistas = new Set<string>();
  for (const entrada of entradas) {
    const { arquivo } = entrada;
    if (arquivo.startsWith("/") || arquivo.includes("\\") || arquivo.split("/").includes("..")) {
      violacoes.push(`entrada-invalida: ${arquivo}`);
      continue;
    }
    if (entrada.razao.trim() === "") violacoes.push(`entrada-sem-razao: ${arquivo}`);
    if (vistas.has(arquivo)) violacoes.push(`entrada-duplicada: ${arquivo}`);
    vistas.add(arquivo);
    if (sob(arquivo, "tests") || sob(arquivo, MODULO)) {
      violacoes.push(`entrada-em-area-isenta: ${arquivo}`);
      continue;
    }
    const declarado = textoDeclarado(arquivo);
    if (entrada.texto !== undefined && declarado === null)
      violacoes.push(`entrada-com-texto-invalido: ${arquivo}`);
    if (declarado !== null && (linhasDeTexto.get(arquivo) ?? 0) !== declarado) {
      violacoes.push(`texto-contagem-diferente: ${arquivo}`);
    }
    if (declarado === null && !importadores.includes(arquivo))
      violacoes.push(`entrada-sem-importador: ${arquivo}`);
  }

  // (d) package.json sem SDK de provedor
  let pacotes: string[] = [];
  try {
    const pkg = JSON.parse(readFileSync(join(raiz, "package.json"), "utf8")) as Record<
      string,
      unknown
    >;
    for (const campo of [
      "dependencies",
      "devDependencies",
      "optionalDependencies",
      "peerDependencies",
    ]) {
      const bloco = pkg[campo];
      if (typeof bloco === "object" && bloco !== null) pacotes = pacotes.concat(Object.keys(bloco));
    }
  } catch {
    violacoes.push("package-json-ilegivel: package.json");
  }
  for (const pacote of pacotes.sort()) {
    if (SDK_PROIBIDO(pacote)) violacoes.push(`sdk-de-provedor: package.json (${pacote})`);
  }

  return { violacoes, lidos, importadores };
}

// ---------------------------------------------------------------------------------------------------------------------------------
// árvore sintética

const temporarios: string[] = [];
afterEach(() => {
  for (const pasta of temporarios.splice(0)) rmSync(pasta, { recursive: true, force: true });
});

/** Cria uma raiz de produto mínima em diretório temporário e grava os arquivos dados (caminho relativo → conteúdo). */
function arvore(arquivos: Record<string, string> = {}): string {
  const raiz = mkdtempSync(join(tmpdir(), "superficie-"));
  temporarios.push(raiz);
  for (const pasta of ["src/app", "src/components", "src/lib", MODULO, "scripts", "tests"]) {
    mkdirSync(join(raiz, pasta), { recursive: true });
  }
  writeFileSync(
    join(raiz, "package.json"),
    JSON.stringify({ dependencies: { next: "1" }, devDependencies: {} }),
  );
  for (const [caminho, conteudo] of Object.entries(arquivos)) {
    mkdirSync(join(raiz, dirname(caminho)), { recursive: true });
    writeFileSync(join(raiz, caminho), conteudo);
  }
  return raiz;
}

const IMPORTA =
  'import { perguntar } from "@/modules/assistente/orquestrador";\nexport const x = perguntar;\n';

describe("superficie do Assistente: allowlist por arquivo, com razão", () => {
  it("árvore limpa passa e lê arquivos de cada área (controle positivo da varredura)", () => {
    const raiz = arvore({
      "src/components/a.tsx": "export const a = 1;\n",
      [`${MODULO}/x.ts`]: "export const x = 1;\n",
    });
    const r = varrer(raiz, []);
    expect(r.violacoes).toEqual([]);
    expect(r.lidos["src/components"]).toBe(1);
    expect(r.lidos[MODULO]).toBe(1);
  });

  it("importador fora da lista reprova e a mensagem cita só caminho e regra", () => {
    const raiz = arvore({
      "src/components/chat.tsx": `${IMPORTA}const SEGREDO_FICTICIO = "valor-sentinela";\n`,
    });
    const r = varrer(raiz, []);
    expect(r.violacoes).toEqual(["importador-fora-da-lista: src/components/chat.tsx"]);
    expect(r.violacoes.join("\n")).not.toContain("valor-sentinela");
    expect(r.violacoes.join("\n")).not.toContain("orquestrador");
  });

  it("o mesmo importador na lista, com razão, passa", () => {
    const raiz = arvore({ "src/components/chat.tsx": IMPORTA });
    const r = varrer(raiz, [
      { arquivo: "src/components/chat.tsx", razao: "tela de pergunta do Estudante" },
    ]);
    expect(r.violacoes).toEqual([]);
    expect(r.importadores).toEqual(["src/components/chat.tsx"]);
  });

  it("lista com entrada que não importa de fato reprova (a lista não acumula lixo)", () => {
    const raiz = arvore({ "src/components/limpo.tsx": "export const l = 1;\n" });
    const r = varrer(raiz, [
      { arquivo: "src/components/limpo.tsx", razao: "sobrou de um plano antigo" },
    ]);
    expect(r.violacoes).toEqual(["entrada-sem-importador: src/components/limpo.tsx"]);
  });

  it("entrada para arquivo que não existe reprova", () => {
    const r = varrer(arvore(), [{ arquivo: "src/components/sumiu.tsx", razao: "apagado" }]);
    expect(r.violacoes).toEqual(["entrada-sem-importador: src/components/sumiu.tsx"]);
  });

  it("entrada sem razão, duplicada, de teste ou de dentro do módulo reprova", () => {
    const raiz = arvore({ "src/components/chat.tsx": IMPORTA });
    const r = varrer(raiz, [
      { arquivo: "src/components/chat.tsx", razao: "   " },
      { arquivo: "src/components/chat.tsx", razao: "de novo" },
      { arquivo: "tests/unit/x.test.ts", razao: "teste já é isento" },
      { arquivo: `${MODULO}/orquestrador.ts`, razao: "é o próprio módulo" },
    ]);
    expect(r.violacoes).toEqual([
      "entrada-sem-razao: src/components/chat.tsx",
      "entrada-duplicada: src/components/chat.tsx",
      "entrada-em-area-isenta: tests/unit/x.test.ts",
      `entrada-em-area-isenta: ${MODULO}/orquestrador.ts`,
    ]);
  });

  it("arquivo de teste e arquivo do próprio módulo podem importar o módulo sem entrada", () => {
    const raiz = arvore({
      "tests/unit/a.test.ts": IMPORTA,
      [`${MODULO}/b.ts`]: 'import { c } from "./c";\nexport const b = c;\n',
    });
    expect(varrer(raiz, []).violacoes).toEqual([]);
  });
});

describe("superficie do Assistente: o texto 'Assistente' em src/app e src/components", () => {
  const TEXTO = 'export const t = "Assistente";\n';

  it("palavra em arquivo sem a contagem declarada reprova", () => {
    const raiz = arvore({ "src/components/menu.tsx": TEXTO });
    expect(varrer(raiz, []).violacoes).toEqual(["texto-fora-da-lista: src/components/menu.tsx"]);
  });

  it("contagem declarada igual passa, mesmo sem importar o módulo", () => {
    const raiz = arvore({ "src/components/menu.tsx": TEXTO });
    const r = varrer(raiz, [
      { arquivo: "src/components/menu.tsx", razao: "item do Menu", texto: 1 },
    ]);
    expect(r.violacoes).toEqual([]);
  });

  it("contagem declarada diferente da medida reprova nos dois sentidos", () => {
    const raiz = arvore({ "src/components/menu.tsx": `${TEXTO}${TEXTO}` });
    expect(
      varrer(raiz, [{ arquivo: "src/components/menu.tsx", razao: "x", texto: 1 }]).violacoes,
    ).toEqual(["texto-contagem-diferente: src/components/menu.tsx"]);
    expect(
      varrer(raiz, [{ arquivo: "src/components/menu.tsx", razao: "x", texto: 3 }]).violacoes,
    ).toEqual(["texto-contagem-diferente: src/components/menu.tsx"]);
  });

  it("`texto` zero, negativo, fracionário ou fora de src/app e src/components reprova", () => {
    const raiz = arvore({ "src/components/menu.tsx": TEXTO, "scripts/x.ts": TEXTO });
    const r = varrer(raiz, [
      { arquivo: "src/components/menu.tsx", razao: "x", texto: 0 },
      { arquivo: "scripts/x.ts", razao: "x", texto: 1 },
    ]);
    expect(r.violacoes).toContain("entrada-com-texto-invalido: src/components/menu.tsx");
    expect(r.violacoes).toContain("entrada-com-texto-invalido: scripts/x.ts");
  });
});

describe("superficie do Assistente: proibições que continuam", () => {
  it("package.json com SDK de provedor reprova, um achado por pacote", () => {
    const raiz = arvore();
    writeFileSync(
      join(raiz, "package.json"),
      JSON.stringify({
        dependencies: { openai: "4", "@anthropic-ai/sdk": "1", "@ai-sdk/openai": "1", ai: "4" },
        devDependencies: { "@cloudflare/workers-types": "4", ollama: "1" },
      }),
    );
    expect(varrer(raiz, []).violacoes).toEqual([
      "sdk-de-provedor: package.json (@ai-sdk/openai)",
      "sdk-de-provedor: package.json (@anthropic-ai/sdk)",
      "sdk-de-provedor: package.json (@cloudflare/workers-types)",
      "sdk-de-provedor: package.json (ai)",
      "sdk-de-provedor: package.json (ollama)",
      "sdk-de-provedor: package.json (openai)",
    ]);
  });

  it("o nome da chave do provedor fora do adaptador e da composição reprova", () => {
    const raiz = arvore({
      "src/components/x.ts": "const n = 'CLOUDFLARE_API_TOKEN';\n",
      [`${MODULO}/outro.ts`]: "const n = 'CLOUDFLARE_API_TOKEN';\n",
      [`${MODULO}/roteador.ts`]: "const n = 'OUTRO_PROVEDOR_API_KEY';\n",
    });
    expect(varrer(raiz, []).violacoes).toEqual([
      "chave-fora-do-lugar: src/components/x.ts",
      `chave-fora-do-lugar: ${MODULO}/outro.ts`,
      `chave-fora-do-lugar: ${MODULO}/roteador.ts`,
    ]);
  });

  it("o nome da chave nos três arquivos permitidos passa; `*_API_KEY` fora do módulo passa (controle negativo)", () => {
    const raiz = arvore({
      [`${MODULO}/adaptador-openai.ts`]: "const n = 'CLOUDFLARE_API_TOKEN';\n",
      [`${MODULO}/adaptador-embeddings.ts`]: "const n = 'CLOUDFLARE_API_TOKEN';\n",
      [`${MODULO}/motores-do-app.ts`]: "const n = 'CLOUDFLARE_API_TOKEN'; const m = 'X_API_KEY';\n",
      "src/lib/email.ts": "const n = 'RESEND_API_KEY';\n",
    });
    expect(varrer(raiz, []).violacoes).toEqual([]);
  });

  it("`fetch` no módulo fora dos dois adaptadores reprova; dentro deles, e fora do módulo, passa", () => {
    const raiz = arvore({
      [`${MODULO}/solto.ts`]: "export const r = fetch('http://x.invalid');\n",
      [`${MODULO}/adaptador-openai.ts`]:
        "export const r = (deps.fetch ?? fetch)('http://x.invalid');\n",
      [`${MODULO}/adaptador-embeddings.ts`]: "export const r = fetch('http://x.invalid');\n",
      "src/components/cliente.tsx": "export const r = fetch('/api');\n",
    });
    expect(varrer(raiz, []).violacoes).toEqual([`fetch-fora-do-adaptador: ${MODULO}/solto.ts`]);
  });

  it("arquivo de src/ que importa de scripts/ reprova (relativo e alias)", () => {
    const raiz = arvore({
      "src/lib/a.ts": 'import { x } from "../../scripts/ferramenta";\nexport const a = x;\n',
      "src/lib/b.ts": 'import { x } from "@/../scripts/ferramenta";\nexport const b = x;\n',
      "scripts/ferramenta.ts": "export const x = 1;\n",
    });
    expect(varrer(raiz, []).violacoes).toEqual([
      "src-importa-scripts: src/lib/a.ts",
      "src-importa-scripts: src/lib/b.ts",
    ]);
  });
});

describe("superficie do Assistente: as formas de importação são todas pegas", () => {
  const FORMAS: Record<string, string> = {
    "import de valor com alias":
      'import { perguntar } from "@/modules/assistente/orquestrador";\nexport const x = perguntar;\n',
    "import só de tipo (ainda é dependência de superfície)":
      'import type { Resposta } from "@/modules/assistente/porta";\nexport type X = Resposta;\n',
    "import só de tipo em linha de especificador":
      'import { type Resposta } from "@/modules/assistente/porta";\nexport type X = Resposta;\n',
    "caminho relativo":
      'import { perguntar } from "__REL__/orquestrador";\nexport const x = perguntar;\n',
    "relativo com subida e descida":
      'import { perguntar } from "__DESVIO__/orquestrador";\nexport const x = perguntar;\n',
    "reexportação nomeada": 'export { perguntar } from "@/modules/assistente/orquestrador";\n',
    "reexportação total": 'export * from "@/modules/assistente/orquestrador";\n',
    "reexportação só de tipo": 'export type { Resposta } from "@/modules/assistente/porta";\n',
    "import em várias linhas":
      'import {\n  perguntar,\n  outra,\n} from "@/modules/assistente/orquestrador";\nexport const x = [perguntar, outra];\n',
    "import de efeito colateral": 'import "@/modules/assistente/registrar";\n',
    "import dinâmico":
      'export const carregar = () => import("@/modules/assistente/orquestrador");\n',
    require: 'const m = require("__REL__/orquestrador");\nexport { m };\n',
    "raiz do módulo sem arquivo": 'import { x } from "@/modules/assistente";\nexport { x };\n',
  };

  for (const [forma, modelo] of Object.entries(FORMAS)) {
    it(`${forma}: fora da lista reprova; na lista passa`, () => {
      // um componente e um módulo irmão (a lista vale também para `src/modules/*`)
      for (const caminho of ["src/components/chat.tsx", "src/modules/outro/ponte.ts"]) {
        const rel = posix.relative(posix.dirname(caminho), MODULO);
        const fonte = modelo
          .replaceAll("__DESVIO__", `./desvio/../${rel}`)
          .replaceAll("__REL__", rel);
        const raiz = arvore({ [caminho]: fonte });
        expect(varrer(raiz, []).violacoes, `${forma} (${caminho})`).toEqual([
          `importador-fora-da-lista: ${caminho}`,
        ]);
        expect(
          varrer(raiz, [{ arquivo: caminho, razao: "provado pelo teste" }]).violacoes,
          caminho,
        ).toEqual([]);
      }
    });
  }

  it("controle negativo: módulo de nome parecido e pacote externo NÃO contam como o Assistente", () => {
    const raiz = arvore({
      "src/components/a.tsx":
        'import { a } from "@/modules/mapa/recuperacao";\nimport { b } from "react";\nexport const x = [a, b];\n',
    });
    const r = varrer(raiz, []);
    expect(r.violacoes).toEqual([]);
    expect(r.importadores).toEqual([]);
  });
});

describe("superficie do Assistente: custo da varredura", () => {
  it("a árvore real é varrida em menos de 3 s (arquivo por arquivo, sem rede), com as entradas declaradas", async () => {
    const entradas = [...fase3, ...(await carregarEntradas(PASTA_DE_ENTRADAS))];
    const inicio = performance.now();
    const r = varrer(RAIZ, entradas);
    const gasto = performance.now() - inicio;
    expect(r.violacoes).toEqual([]);
    expect(gasto).toBeLessThan(3000);
  });
});

describe("superficie do Assistente: carregador das entradas por plano", () => {
  it("lê por glob os 04-NN.ts e ignora carregar.ts e fase3.ts", async () => {
    const pasta = arvore({
      "tests/support/superficie/carregar.ts": "export {};\n",
      "tests/support/superficie/fase3.ts": "export default [];\n",
      "tests/support/superficie/04-13b.ts":
        'export default [{ arquivo: "src/app/a.tsx", razao: "pagina" }];\n',
      "tests/support/superficie/04-24.ts":
        'export default [{ arquivo: "src/components/m.tsx", razao: "menu", texto: 1 }];\n',
    });
    const entradas = await carregarEntradas(join(pasta, "tests/support/superficie"));
    expect(entradas).toEqual([
      { arquivo: "src/app/a.tsx", razao: "pagina" },
      { arquivo: "src/components/m.tsx", razao: "menu", texto: 1 },
    ]);
  });

  it("arquivo com nome inesperado, sem lista ou com item malformado FALHA ALTO (nada é ignorado em silêncio)", async () => {
    for (const [nome, conteudo] of [
      ["04-1.ts", "export default [];\n"],
      ["notas.md", "x\n"],
      ["04-05.ts", "export default { arquivo: 'x', razao: 'y' };\n"],
      ["04-06.ts", 'export default [{ arquivo: "x", razao: "y", extra: 1 }];\n'],
      ["04-07.ts", 'export default [{ arquivo: "x" }];\n'],
    ] as const) {
      const pasta = arvore({ [`tests/support/superficie/${nome}`]: conteudo });
      await expect(carregarEntradas(join(pasta, "tests/support/superficie")), nome).rejects.toThrow(
        /superficie:/,
      );
    }
  });
});

describe("superficie do Assistente: acrescentar um plano 04-NN", () => {
  it("um 04-NN.ts válido com o importador declarado NÃO reprova; sem a declaração, reprova (mutação)", async () => {
    const importador = "src/components/chat.tsx";
    const raiz = arvore({
      [importador]: IMPORTA,
      "tests/support/superficie/04-99.ts": `export default [{ arquivo: "${importador}", razao: "tela do plano 99" }];\n`,
    });
    const entradas = await carregarEntradas(join(raiz, "tests/support/superficie"));
    const r = varrer(raiz, entradas);
    expect(r.violacoes).toEqual([]);
    expect(r.importadores).toEqual([importador]);
    // mutação: sem a declaração, o mesmo importador reprova
    expect(varrer(raiz, []).violacoes).toEqual([`importador-fora-da-lista: ${importador}`]);
  });
});

describe("superficie do Assistente: o HEAD real", () => {
  /** Arquivos da lista que de fato importam o módulo (lidos do disco; o texto-só não conta). */
  const queImportam = (entradas: EntradaDeSuperficie[]): string[] =>
    entradas
      .map((e) => e.arquivo)
      .filter((arquivo) =>
        especificadores(readFileSync(join(RAIZ, arquivo), "utf8")).some((e) =>
          importaAssistente(arquivo, e),
        ),
      )
      .sort();

  it("todo 04-NN.ts da pasta é válido e foi carregado (nome e forma conferidos pelo carregador)", async () => {
    const nomes = readdirSync(PASTA_DE_ENTRADAS).filter((nome) => /^04-/.test(nome));
    for (const nome of nomes) expect(nome, nome).toMatch(/^04-\d{2}[a-z]?\.ts$/);
    // o carregador falha alto em nome inesperado, sem lista ou item malformado
    await expect(carregarEntradas(PASTA_DE_ENTRADAS)).resolves.toBeInstanceOf(Array);
  });

  it("a árvore real passa e os importadores são exatamente os declarados que importam (mais as duas ferramentas da Fase 3)", async () => {
    const entradas = [...fase3, ...(await carregarEntradas(PASTA_DE_ENTRADAS))];
    const r = varrer(RAIZ, entradas);
    expect(r.violacoes).toEqual([]);
    const esperados = queImportam(entradas);
    expect(esperados).toEqual(
      expect.arrayContaining(["scripts/assistente/arnes.ts", "scripts/assistente/avaliar.ts"]),
    );
    expect([...r.importadores].sort()).toEqual(esperados);
    // controle positivo: a varredura leu de fato cada área (diretório renomeado não pode virar "limpo")
    for (const area of ["src/app", "src/components", MODULO, "scripts"]) {
      expect(r.lidos[area], area).toBeGreaterThan(0);
    }
  });
});
