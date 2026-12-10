import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, relative, sep } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ALVOS, varrerPropostas } from "../../support/varredura-propostas";

// G13: a guarda estática da Fase 5 aplicada ao CÓDIGO REAL do retorno (plano 06-19, RET-08, AD6-08; gatilho 5: instrumento de medição).
//
// O QUE PROVA: a varredura de `varredura-propostas.ts`, com os ALVOS do retorno acrescidos, leu os arquivos esperados do retorno
//   (conferidos POR NOME, para não passar vazia se um caminho mudar), achou zero violação (rede, arquivo, HTML cru, ligação com
//   texto do Estudante) e nenhum arquivo com `retornos` no caminho existe fora dos ALVOS. Controle positivo: a mesma varredura ACUSA
//   cópia mutilada de arquivos reais, uma por regra relevante; controle negativo: a cópia fiel passa limpa.
// O QUE NÃO PROVA: comportamento em execução (log, erro e URL são do plano 06-20; HTML escapado na tela, do 06-22), nem alias ou chave
//   montada (limites de `sem-rede-nem-arquivo.test.ts`). A regra `endereco/*` vigia o identificador `endereco` (campo da Proposta):
//   o retorno não tem esse campo, então `href={referencia}` com texto do Estudante NÃO é acusado por ela; o que protege o retorno de
//   ligação montada com texto livre é a conferência independente abaixo (href/src/action com referencia ou texto).
// COMO ACHA OS ARQUIVOS: por `ALVOS` mais uma busca independente em `src/` por `retornos` no caminho.

const RAIZ = process.cwd();
const SRC = join(RAIZ, "src");

const ESPERADOS = [
  "src/modules/retornos/campos.ts",
  "src/modules/retornos/situacao.ts",
  "src/modules/retornos/textos.ts",
  "src/modules/retornos/enviar.ts",
  "src/modules/retornos/acoes.ts",
  "src/modules/retornos/meus.ts",
  "src/modules/retornos/admin-leitura.ts",
  "src/modules/retornos/admin-decidir.ts",
  "src/modules/retornos/acoes-admin.ts",
  "src/modules/retornos/marca.ts",
  "src/app/(estudante)/retornos/enviar/sobre.ts",
  "src/app/(estudante)/retornos/page.tsx",
  "src/app/(estudante)/retornos/lista-dos-meus.tsx",
  "src/app/(estudante)/retornos/enviar/page.tsx",
  "src/app/(estudante)/retornos/enviar/formulario-retorno.tsx",
  "src/app/(admin)/admin/retornos/page.tsx",
  "src/app/(admin)/admin/retornos/lista-de-retornos.tsx",
  "src/app/(admin)/admin/retornos/decidir-dialogo.tsx",
];
const MINIMO_DE_ARQUIVOS = ESPERADOS.length;
const ALVOS_DO_RETORNO = [
  "src/modules/retornos/**",
  "src/app/(estudante)/retornos/**",
  "src/app/(admin)/admin/retornos/**",
];

const temporarios: string[] = [];
afterEach(() => {
  // Única escrita destrutiva do arquivo: só diretórios que ESTE teste criou com mkdtemp (registrados), sob o tmpdir e com o prefixo dele.
  for (const t of temporarios.splice(0)) {
    if (dirname(t) === tmpdir() && basename(t).startsWith("varredura-retorno-")) {
      rmSync(t, { recursive: true, force: true });
    }
  }
});

const posix = (p: string) => p.split(sep).join("/");
const ler = (rel: string) => readFileSync(join(RAIZ, ...rel.split("/")), "utf8");

function todosOsArquivos(dir: string): string[] {
  const saida: string[] = [];
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const cheio = join(dir, e.name);
    if (e.isDirectory()) saida.push(...todosOsArquivos(cheio));
    else if (e.isFile() && /\.(ts|tsx)$/.test(e.name)) saida.push(posix(relative(RAIZ, cheio)));
  }
  return saida;
}

/** Cópia numa raiz temporária; `alterar` (opcional) muda o conteúdo de um arquivo pelo caminho. */
function copiar(
  arquivos: { de: string; para: string }[],
  alterar?: { para: string; fn: (t: string) => string },
): string {
  const raiz = mkdtempSync(join(tmpdir(), "varredura-retorno-"));
  temporarios.push(raiz);
  for (const { de, para } of arquivos) {
    const destino = join(raiz, ...para.split("/"));
    mkdirSync(dirname(destino), { recursive: true });
    const texto = ler(de);
    writeFileSync(destino, alterar && alterar.para === para ? alterar.fn(texto) : texto);
  }
  return raiz;
}

const real = varrerPropostas(RAIZ);
const doRetorno = real.arquivos.filter((a) => /retornos/.test(a));

describe("a varredura sobre a árvore real do retorno", () => {
  it("os ALVOS do retorno estão declarados", () => {
    for (const alvo of ALVOS_DO_RETORNO) expect(ALVOS, `ALVOS sem ${alvo}`).toContain(alvo);
  });

  it("leu pelo menos os arquivos esperados, por nome (não passa vazia)", () => {
    const faltando = ESPERADOS.filter((e) => !real.arquivos.includes(e));
    expect(faltando, `arquivos esperados que a varredura não leu: ${faltando.join(", ")}`).toEqual(
      [],
    );
    expect(doRetorno.length).toBeGreaterThanOrEqual(MINIMO_DE_ARQUIVOS);
  });

  it("não achou nenhuma violação (rede, arquivo, HTML cru, ligação)", () => {
    expect(real.violacoes).toEqual([]);
    expect(real.violacoes.filter((v) => /retornos/.test(v.arquivo))).toEqual([]);
  });

  it("nenhum arquivo do retorno existe fora dos ALVOS (a varredura não deixa o módulo crescer sem ver)", () => {
    const lidos = new Set(real.arquivos);
    const fase = todosOsArquivos(SRC).filter((a) => /retornos/.test(a));
    expect(fase.length).toBeGreaterThanOrEqual(MINIMO_DE_ARQUIVOS);
    const fora = fase.filter((a) => !lidos.has(a));
    expect(fora, `arquivos do retorno que a varredura não lê: ${fora.join(", ")}`).toEqual([]);
  });

  it("cada ALVO do retorno tem arquivo na árvore (nenhum padrão aponta para o vazio)", () => {
    for (const alvo of ALVOS_DO_RETORNO) {
      const base = alvo.replace(/\/\*\*$/, "");
      const dentro = real.arquivos.filter((a) => a.startsWith(`${base}/`));
      expect(dentro.length, `alvo sem arquivo: ${base}`).toBeGreaterThan(0);
    }
  });

  it('conferência independente: nenhum arquivo do retorno tem type="file", multipart nem HTML cru (busca simples no texto)', () => {
    for (const arquivo of doRetorno) {
      const t = ler(arquivo);
      expect(/type\s*[=:]\s*["'{`]*\s*["'`]?file/i.test(t), `campo de arquivo em ${arquivo}`).toBe(
        false,
      );
      expect(/multipart/i.test(t), `multipart em ${arquivo}`).toBe(false);
      expect(/dangerouslySetInnerHTML|innerHTML/.test(t), `HTML cru em ${arquivo}`).toBe(false);
    }
  });

  it("conferência independente: nenhum href/src/action do retorno recebe o texto ou a referência do Estudante", () => {
    for (const arquivo of doRetorno.filter((a) => a.endsWith(".tsx"))) {
      const t = ler(arquivo);
      const ligacao = /\b(href|src|action|formAction)\s*=\s*\{[^}]*\b(texto|referencia)\b/i;
      expect(ligacao.test(t), `ligação com texto do Estudante em ${arquivo}`).toBe(false);
    }
  });
});

describe("controle do instrumento: a varredura enxerga a presença sobre os arquivos reais do retorno", () => {
  const todosReais = () => doRetorno.map((a) => ({ de: a, para: a }));

  it("controle negativo: a cópia fiel dos arquivos reais do retorno passa limpa e lê os mesmos arquivos", () => {
    const r = varrerPropostas(copiar(todosReais()));
    expect(r.violacoes).toEqual([]);
    expect(r.arquivos).toEqual(doRetorno);
  });

  const MUTILACOES: { nome: string; arquivo: string; regra: string; fn: (t: string) => string }[] =
    [
      {
        nome: "fetch no módulo",
        arquivo: "src/modules/retornos/enviar.ts",
        regra: "rede/fetch",
        fn: (t) => `${t}\nexport const _x = () => fetch("http://127.0.0.1:1/");\n`,
      },
      {
        nome: "módulo de rede na Server Action",
        arquivo: "src/modules/retornos/acoes.ts",
        regra: "rede/modulo",
        fn: (t) => `import "node:http";\n${t}`,
      },
      {
        nome: "leitura de arquivo (readFile) na leitura do Admin",
        arquivo: "src/modules/retornos/admin-leitura.ts",
        regra: "arquivo/modulo",
        fn: (t) =>
          `import { readFileSync } from "node:fs";\n${t}\nexport const _f = () => readFileSync("/etc/hosts", "utf8");\n`,
      },
      {
        nome: "campo de arquivo no formulário",
        arquivo: "src/app/(estudante)/retornos/enviar/formulario-retorno.tsx",
        regra: "arquivo/campo",
        fn: (t) => `${t}\nexport const _c = <input type="file" />;\n`,
      },
      {
        nome: "ligação montada em href na lista do Estudante",
        arquivo: "src/app/(estudante)/retornos/lista-dos-meus.tsx",
        regra: "endereco/ligacao",
        fn: (t) => `${t}\nexport const _a = (endereco: string) => <a href={endereco}>x</a>;\n`,
      },
      {
        nome: "ligação montada em href na fila do Admin",
        arquivo: "src/app/(admin)/admin/retornos/lista-de-retornos.tsx",
        regra: "endereco/ligacao",
        fn: (t) => `${t}\nexport const _a = (endereco: string) => <a href={endereco}>x</a>;\n`,
      },
      {
        nome: "redirect montado na decisão",
        arquivo: "src/modules/retornos/admin-decidir.ts",
        regra: "endereco/redirecionamento",
        fn: (t) => `${t}\nexport const _r = (endereco: string) => redirect(endereco);\n`,
      },
      {
        nome: "HTML cru no diálogo",
        arquivo: "src/app/(admin)/admin/retornos/decidir-dialogo.tsx",
        regra: "html/cru",
        fn: (t) =>
          `${t}\nexport const _h = (s: string) => <p dangerouslySetInnerHTML={{ __html: s }} />;\n`,
      },
      {
        nome: "FormData fora dos três arquivos de fronteira (exceção não vaza)",
        arquivo: "src/modules/retornos/enviar.ts",
        regra: "arquivo/api",
        fn: (t) => `${t}\nexport const _d = () => new FormData();\n`,
      },
      {
        nome: "File na Server Action que tem a exceção de FormData",
        arquivo: "src/modules/retornos/acoes.ts",
        regra: "arquivo/api",
        fn: (t) => `${t}\nexport const _g = (x: unknown) => x instanceof File;\n`,
      },
      {
        nome: "new URL no módulo",
        arquivo: "src/modules/retornos/meus.ts",
        regra: "rede/url",
        fn: (t) => `${t}\nexport const _u = new URL("http://127.0.0.1:1/");\n`,
      },
    ];

  for (const m of MUTILACOES) {
    it(`controle positivo: acusa ${m.nome} (${m.regra}) e só nesse arquivo`, () => {
      const raiz = copiar(todosReais(), { para: m.arquivo, fn: m.fn });
      const r = varrerPropostas(raiz);
      expect(r.violacoes).toContainEqual({ arquivo: m.arquivo, regra: m.regra });
      expect(r.violacoes.every((v) => v.arquivo === m.arquivo)).toBe(true);
    });
  }

  it("controle: arquivo do retorno ausente some da leitura e a conferência por nome o acusaria", () => {
    const alvo = ESPERADOS[0] as string;
    const raiz = copiar(doRetorno.filter((x) => x !== alvo).map((a) => ({ de: a, para: a })));
    const r = varrerPropostas(raiz);
    expect(ESPERADOS.filter((e) => !r.arquivos.includes(e))).toEqual([alvo]);
  });

  it("controle: arquivo novo do retorno fora dos ALVOS seria visto pela busca independente e não pela varredura", () => {
    const raiz = copiar(todosReais());
    const intruso = join(raiz, "src", "components", "retornos", "novo.ts");
    mkdirSync(dirname(intruso), { recursive: true });
    writeFileSync(intruso, 'export const _x = () => fetch("http://127.0.0.1:1/");\n');
    const r = varrerPropostas(raiz);
    const fora = todosOsArquivos(join(raiz, "src")).map((a) => posix(a));
    expect(r.arquivos.some((a) => a.includes("components/retornos"))).toBe(false);
    expect(fora.some((a) => /components\/retornos\/novo\.ts$/.test(a))).toBe(true);
  });
});
