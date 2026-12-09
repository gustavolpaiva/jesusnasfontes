import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

// Guarda estática G14 (plano 06-43; ABRE-04; AD6-12, AD6-28, AD6-39; risco 1 do CONTEXT). A análise da conta do cadastro aberto mora
// na guarda (`exigirSessao`, `exigirAdmin`, `exigirPrimeiroFatorDeAdmin`, `exigirSessaoEmAnalise`). Uma página que lê a sessão por fora
// dela, hoje ou amanhã, é a porta que sobra. Três regras, todas por LISTA FECHADA (nunca de proibidos):
//   1. todo `page.tsx`, `layout.tsx` e `route.ts` de `src/app` chama uma guarda, ou está em `ROTAS_PUBLICAS` com a razão escrita;
//   2. arquivo de rota sem guarda própria só vale se um layout ANCESTRAL chama a guarda E o arquivo não importa módulo de dado fora
//      de `MODULOS_PERMITIDOS` (a página roda em paralelo ao layout: o módulo importado é o que ela poderia entregar);
//   3. chamador de `lerSessao`/`getSession` está em `CHAMADORES_DE_SESSAO`, e cada um só importa o que a lista permite.

const RAIZ = join(process.cwd(), "src");
const APP = join(RAIZ, "app");

const GUARDAS = new Set([
  "exigirSessao",
  "exigirAdmin",
  "exigirPrimeiroFatorDeAdmin",
  "exigirSessaoEmAnalise",
]);
const LEITORES_CRUS = new Set(["lerSessao", "getSession"]);

/** Rotas SEM guarda própria nem de layout: a razão de cada uma é o que as autoriza. Lista fechada. */
const ROTAS_PUBLICAS = new Map<string, string>([
  ["app/layout.tsx", "layout raiz: só estrutura, tema e nonce; nenhum dado"],
  [
    "app/page.tsx",
    "só redireciona (lerSessao decide /trilhas ou /entrar; as Trilhas têm a guarda)",
  ],
  ["app/(publico)/layout.tsx", "casca das telas públicas; nenhum dado"],
  ["app/(publico)/entrar/page.tsx", "entrada; lerSessao só decide se limpa rascunhos locais"],
  [
    "app/(publico)/entrar/confirmar/page.tsx",
    "tela do botão; nunca consulta o banco (o POST consome o link)",
  ],
  ["app/(publico)/privacidade/page.tsx", "aviso público: texto puro do aviso"],
  ["app/(publico)/creditos/page.tsx", "créditos públicos; só os slugs das Fontes publicadas"],
  ["app/(cadastro-publico)/layout.tsx", "casca do cadastro aberto; nenhum dado"],
  [
    "app/(cadastro-publico)/cadastro/page.tsx",
    "cadastro aberto: notFound() com a chave fechada (06-36)",
  ],
  ["app/casca-teste/page.tsx", "só desenvolvimento e teste; notFound() em produção"],
  ["app/api/ambiente/route.ts", "devolve só o rótulo do ambiente do banco"],
  ["app/api/cron/purga-assistente/route.ts", "cron: exige Bearer CRON_SECRET (503 sem segredo)"],
  [
    "app/api/auth/[...all]/route.ts",
    "biblioteca de autenticação: só get-session e sign-out passam",
  ],
]);

/** Módulos que uma rota sem guarda própria (protegida só por layout) pode importar. Qualquer outro de `@/modules/**` reprova. */
const MODULOS_PERMITIDOS = new Set(["identidade", "privacidade"]);

/**
 * Arquivos de módulo que uma rota sob layout guardado pode importar por EXATIDÃO (não o módulo inteiro):
 *  - "guarda": a função de leitura que a rota chama confere `exigirAdmin()` por dentro (a guarda mora na camada de dados);
 *    o teste exige que o arquivo CHAME uma guarda;
 *  - "texto": só constantes de texto; o teste exige que o arquivo não importe nada de `@/db`.
 */
const ARQUIVOS_PERMITIDOS = new Map<string, "guarda" | "texto">([
  ["propostas-de-fonte/admin-leitura", "guarda"],
  ["retornos/admin-leitura", "guarda"],
  ["retornos/textos", "texto"],
]);

/** Chamadores diretos de `lerSessao`/`getSession`: arquivo → módulos de dado que ele pode importar além de `identidade/sessao`. */
const CHAMADORES_DE_SESSAO = new Map<string, Set<string>>([
  ["modules/identidade/sessao.ts", new Set()],
  ["app/page.tsx", new Set()],
  // Só limpa rascunhos locais do navegador; não lê dado de conta.
  ["app/(publico)/entrar/page.tsx", new Set(["caderno/limpar-rascunhos"])],
]);

const normal = (caminho: string) => caminho.split(sep).join("/");

function arquivosDe(raiz: string, aceita: (nome: string) => boolean): string[] {
  const achados: string[] = [];
  const andar = (dir: string) => {
    for (const nome of readdirSync(dir)) {
      const caminho = join(dir, nome);
      if (statSync(caminho).isDirectory()) andar(caminho);
      else if (aceita(nome)) achados.push(normal(relative(RAIZ, caminho)));
    }
  };
  andar(raiz);
  return achados.sort();
}

const arquivosDeRota = () =>
  arquivosDe(APP, (n) => n === "page.tsx" || n === "layout.tsx" || n === "route.ts").map(
    (c) => `${c}`,
  );
const todoOSrc = () => arquivosDe(RAIZ, (n) => /\.tsx?$/.test(n));
const lerFonte = (caminho: string) => readFileSync(join(RAIZ, caminho), "utf8");

function ler(fonte: string): ts.SourceFile {
  return ts.createSourceFile("x.tsx", fonte, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
}

function percorrer(no: ts.Node, visita: (n: ts.Node) => void): void {
  visita(no);
  ts.forEachChild(no, (f) => percorrer(f, visita));
}

/** A fonte CHAMA (não só cita em comentário ou texto) uma das guardas. */
function chamaGuarda(fonte: string): boolean {
  let achou = false;
  percorrer(ler(fonte), (n) => {
    if (ts.isCallExpression(n) && ts.isIdentifier(n.expression) && GUARDAS.has(n.expression.text)) {
      achou = true;
    }
  });
  return achou;
}

/** A fonte usa `lerSessao`/`getSession` como identificador (chamada, import ou referência; comentário não conta). */
function usaLeitorCru(fonte: string): boolean {
  let achou = false;
  percorrer(ler(fonte), (n) => {
    if (ts.isIdentifier(n) && LEITORES_CRUS.has(n.text)) achou = true;
  });
  return achou;
}

/** Módulos de `@/modules/<modulo>/<arquivo>` importados, na forma `modulo/arquivo`. */
function modulosImportados(fonte: string): string[] {
  const achados: string[] = [];
  percorrer(ler(fonte), (n) => {
    if (ts.isImportDeclaration(n) && ts.isStringLiteral(n.moduleSpecifier)) {
      const m = /^@\/modules\/(.+)$/.exec(n.moduleSpecifier.text);
      if (m) achados.push(m[1] as string);
    }
  });
  return achados;
}

/** O arquivo importa algo de `@/db` ou `drizzle-orm` (então não é só texto). */
function importaOBanco(fonte: string): boolean {
  let achou = false;
  percorrer(ler(fonte), (n) => {
    if (ts.isImportDeclaration(n) && ts.isStringLiteral(n.moduleSpecifier)) {
      const t = n.moduleSpecifier.text;
      if (t.startsWith("@/db") || t.startsWith("drizzle-orm")) achou = true;
    }
  });
  return achou;
}

const modulo = (importado: string) => importado.split("/")[0] as string;

/** Layouts ancestrais de um arquivo de rota (do mais perto ao `app/layout.tsx`), pelos caminhos relativos a `src`. */
function layoutsAncestrais(caminho: string, todas: string[]): string[] {
  const partes = caminho.split("/");
  const achados: string[] = [];
  for (let i = partes.length - 1; i >= 1; i--) {
    const candidato = `${partes.slice(0, i).join("/")}/layout.tsx`;
    if (candidato !== caminho && todas.includes(candidato)) achados.push(candidato);
  }
  return achados;
}

type Fontes = Map<string, string>;

/** O núcleo da regra 1 e 2: devolve os problemas (vazio = limpo). Recebe o mapa caminho → fonte para poder ser testado com texto montado. */
function problemasDeRotas(
  fontes: Fontes,
  publicas: Map<string, string>,
  fonteDoModulo: (importado: string) => string = (m) => lerFonte(`modules/${m}.ts`),
): string[] {
  const problemas: string[] = [];
  const caminhos = [...fontes.keys()];
  for (const [caminho, fonte] of fontes) {
    if (chamaGuarda(fonte)) continue;
    if (publicas.has(caminho)) continue;
    const guardados = layoutsAncestrais(caminho, caminhos).filter((l) =>
      chamaGuarda(fontes.get(l) ?? ""),
    );
    if (guardados.length === 0) {
      problemas.push(`${caminho}: sem guarda própria, sem layout guardado e fora da lista pública`);
      continue;
    }
    for (const importado of modulosImportados(fonte)) {
      const exato = ARQUIVOS_PERMITIDOS.get(importado);
      if (exato === "guarda") {
        if (!chamaGuarda(fonteDoModulo(importado))) {
          problemas.push(`${caminho}: ${importado} está na lista "guarda" mas não chama guarda`);
        }
      } else if (exato === "texto") {
        if (importaOBanco(fonteDoModulo(importado))) {
          problemas.push(`${caminho}: ${importado} está na lista "texto" mas importa o banco`);
        }
      } else if (!MODULOS_PERMITIDOS.has(modulo(importado))) {
        problemas.push(
          `${caminho}: só o layout guarda e a rota importa módulo de dado fora da lista (${importado})`,
        );
      }
    }
  }
  for (const caminho of publicas.keys()) {
    if (!fontes.has(caminho))
      problemas.push(`${caminho}: está na lista pública mas não existe mais`);
  }
  return problemas;
}

/** A regra 3 sobre um conjunto de arquivos: quem usa o leitor cru fora da lista, e quem na lista importa demais ou nem usa mais. */
function problemasDeChamadores(fontes: Fontes, permitidos: Map<string, Set<string>>): string[] {
  const problemas: string[] = [];
  for (const [caminho, fonte] of fontes) {
    const usa = usaLeitorCru(fonte);
    const permitidosDoArquivo = permitidos.get(caminho);
    if (usa && !permitidosDoArquivo) {
      problemas.push(`${caminho}: chama lerSessao/getSession fora da lista fechada`);
      continue;
    }
    if (!permitidosDoArquivo) continue;
    if (!usa) problemas.push(`${caminho}: está na lista de chamadores mas não chama mais`);
    if (caminho === "modules/identidade/sessao.ts") continue;
    for (const importado of modulosImportados(fonte)) {
      if (importado === "identidade/sessao") continue;
      if (!permitidosDoArquivo.has(importado)) {
        problemas.push(`${caminho}: chamador cru importa ${importado} fora da lista`);
      }
    }
  }
  return problemas;
}

function fontesDasRotas(): Fontes {
  return new Map(arquivosDeRota().map((c) => [c, lerFonte(c)]));
}

const UMA_GUARDA = `import { exigirSessao } from "@/modules/identidade/sessao";
export default async function P() { await exigirSessao(); return null; }`;
const LAYOUT_GUARDADO = `import { exigirSessao } from "@/modules/identidade/sessao";
export default async function L({ children }) { await exigirSessao(); return children; }`;

describe("guarda estática de rotas e chamadores de sessão (G14)", () => {
  describe("controles do instrumento (texto montado)", () => {
    it("página nova sem guarda e fora da lista reprova; com guarda própria passa", () => {
      const sem = new Map([
        ["app/(estudante)/nova/page.tsx", "export default function P() { return null; }"],
      ]);
      expect(problemasDeRotas(sem, new Map())).toHaveLength(1);
      const com = new Map([["app/(estudante)/nova/page.tsx", UMA_GUARDA]]);
      expect(problemasDeRotas(com, new Map())).toEqual([]);
    });

    it("citar a guarda em comentário ou texto NÃO conta como chamá-la", () => {
      const comentario = new Map([
        [
          "app/(estudante)/nova/page.tsx",
          `// exigirSessao() está no layout\nconst x = "exigirSessao()";\nexport default function P() { return null; }`,
        ],
      ]);
      expect(problemasDeRotas(comentario, new Map())).toHaveLength(1);
    });

    it("route.ts novo sem guarda reprova", () => {
      const sem = new Map([
        ["app/api/novo/route.ts", "export async function GET() { return new Response('x'); }"],
      ]);
      expect(problemasDeRotas(sem, new Map())).toHaveLength(1);
    });

    it("rota sob layout guardado passa se não importa módulo de dado; módulo de dado (ou novo, não listado) reprova", () => {
      const base = (corpo: string) =>
        new Map([
          ["app/(estudante)/layout.tsx", LAYOUT_GUARDADO],
          ["app/(estudante)/nova/page.tsx", corpo],
        ]);
      expect(
        problemasDeRotas(base("export default function P() { return null; }"), new Map()),
      ).toEqual([]);
      const comPrivacidade = `import { x } from "@/modules/privacidade/texto";\nexport default function P() { return x; }`;
      expect(problemasDeRotas(base(comPrivacidade), new Map())).toEqual([]);
      const comDado = `import { ler } from "@/modules/caderno/consultas";\nexport default function P() { return ler; }`;
      expect(problemasDeRotas(base(comDado), new Map())).toHaveLength(1);
      const comNovo = `import { ler } from "@/modules/modulo-que-nao-existe-ainda/x";\nexport default function P() { return ler; }`;
      expect(problemasDeRotas(base(comNovo), new Map())).toHaveLength(1);
    });

    it("arquivo da lista 'guarda' que deixa de chamar guarda reprova; 'texto' que passa a importar o banco reprova", () => {
      const fontes = new Map([
        ["app/(admin)/layout.tsx", LAYOUT_GUARDADO],
        [
          "app/(admin)/x/page.tsx",
          `import { a } from "@/modules/retornos/admin-leitura";\nimport { t } from "@/modules/retornos/textos";\nexport default function P() { return [a, t]; }`,
        ],
      ]);
      const sem = (m: string) =>
        m === "retornos/admin-leitura" ? "export const a = 1;" : "export const t = 1;";
      expect(problemasDeRotas(fontes, new Map(), sem)).toHaveLength(1);
      const comDb = (m: string) =>
        m === "retornos/admin-leitura"
          ? UMA_GUARDA
          : `import { db } from "@/db/cliente";\nexport const t = db;`;
      expect(problemasDeRotas(fontes, new Map(), comDb)).toHaveLength(1);
      const ok = (m: string) =>
        m === "retornos/admin-leitura" ? UMA_GUARDA : "export const t = 1;";
      expect(problemasDeRotas(fontes, new Map(), ok)).toEqual([]);
    });

    it("layout sem guarda não protege a rota abaixo dele", () => {
      const fontes = new Map([
        ["app/(grupo)/layout.tsx", "export default function L({ children }) { return children; }"],
        ["app/(grupo)/nova/page.tsx", "export default function P() { return null; }"],
      ]);
      expect(problemasDeRotas(fontes, new Map())).toHaveLength(2);
    });

    it("entrada da lista pública que sumiu do disco reprova (lista não apodrece)", () => {
      const publicas = new Map([["app/some/page.tsx", "razão"]]);
      expect(problemasDeRotas(new Map(), publicas)).toHaveLength(1);
    });

    it("chamador novo de lerSessao ou de getSession fora da lista reprova", () => {
      const novo = new Map([
        [
          "app/(estudante)/outra/page.tsx",
          `import { lerSessao } from "@/modules/identidade/sessao";\nexport default async function P() { return (await lerSessao())?.usuario.email; }`,
        ],
      ]);
      expect(problemasDeChamadores(novo, CHAMADORES_DE_SESSAO)).toHaveLength(1);
      const getSession = new Map([
        ["lib/outro.ts", `export const f = () => obterAuth().api.getSession({ headers });`],
      ]);
      expect(problemasDeChamadores(getSession, CHAMADORES_DE_SESSAO)).toHaveLength(1);
    });

    it("chamador da lista que passa a importar módulo de dado reprova; o nome só em comentário não é chamador", () => {
      const dado = new Map([
        [
          "app/page.tsx",
          `import { lerSessao } from "@/modules/identidade/sessao";\nimport { d } from "@/modules/caderno/consultas";\nexport default async function P() { await lerSessao(); return d; }`,
        ],
      ]);
      expect(problemasDeChamadores(dado, CHAMADORES_DE_SESSAO)).toHaveLength(1);
      const comentario = new Map([
        ["app/(estudante)/x/page.tsx", "// lerSessao() é proibido aqui\nexport const a = 1;"],
      ]);
      expect(problemasDeChamadores(comentario, CHAMADORES_DE_SESSAO)).toEqual([]);
    });

    it("lerSessaoAberta (a sessão de ESTUDO) não é o leitor cru", () => {
      const estudo = new Map([
        [
          "modules/sessao/consultas.ts",
          "async function lerSessaoAberta() { return 1; }\nexport const a = lerSessaoAberta;",
        ],
      ]);
      expect(problemasDeChamadores(estudo, CHAMADORES_DE_SESSAO)).toEqual([]);
    });
  });

  describe("o código real", () => {
    it("o instrumento enxerga rotas (contagem de sanidade, não teto)", () => {
      const rotas = arquivosDeRota();
      expect(
        rotas.filter((c) => c.endsWith("/page.tsx") || c === "app/page.tsx").length,
      ).toBeGreaterThan(30);
      expect(rotas.filter((c) => c.endsWith("/layout.tsx")).length).toBeGreaterThan(5);
      expect(rotas.filter((c) => c.endsWith("/route.ts")).length).toBeGreaterThanOrEqual(4);
    });

    it("toda página, layout e route.ts de src/app tem guarda, layout guardado sem módulo de dado, ou consta da lista pública", () => {
      expect(problemasDeRotas(fontesDasRotas(), ROTAS_PUBLICAS)).toEqual([]);
    });

    it("nenhuma rota pública da lista chama guarda sem precisar (a lista descreve o que é)", () => {
      // Se uma rota da lista passou a chamar guarda, ela saiu do que a lista descreve: tire-a da lista.
      const fontes = fontesDasRotas();
      const sobrando = [...ROTAS_PUBLICAS.keys()].filter((c) => chamaGuarda(fontes.get(c) ?? ""));
      expect(sobrando).toEqual([]);
    });

    it("os chamadores de lerSessao/getSession em todo src são a lista fechada, e cada um só importa o que ela permite", () => {
      const fontes: Fontes = new Map(todoOSrc().map((c) => [c, lerFonte(c)]));
      expect(fontes.size).toBeGreaterThan(100);
      expect(problemasDeChamadores(fontes, CHAMADORES_DE_SESSAO)).toEqual([]);
    });

    it("a leitura de 'sessão' de estudo (modules/sessao/consultas.ts) não é o leitor da conta: classificada, sem lerSessao", () => {
      const fonte = lerFonte("modules/sessao/consultas.ts");
      expect(usaLeitorCru(fonte)).toBe(false);
      expect(/\blerSessaoAberta\b/.test(fonte)).toBe(true);
    });

    it("as guardas reais tratam emAnalise como falha fechada (só `=== false` libera)", () => {
      const fonte = lerFonte("modules/identidade/sessao.ts");
      expect(fonte).toContain("sessao.emAnalise !== false) redirect(ROTA_EM_ANALISE)");
      expect(fonte).toContain('sessao.usuario.papel !== "admin" || sessao.emAnalise !== false');
      expect(fonte).toContain('sessao.emAnalise === false) redirect("/trilhas")');
    });
  });
});
