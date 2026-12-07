import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, relative, sep } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ALVOS, varrerPropostas } from "../../support/varredura-propostas";

// A guarda estática lê o CÓDIGO REAL da Fase 5 (plano 05-21, PROP-02, portão G11; gatilho 5: instrumento de medição).
//
// O QUE PROVA: a varredura do plano 05-03, aplicada à árvore real, leu os arquivos esperados da fase (conferidos POR NOME, para não passar
//   vazia se um caminho mudar), achou zero violação, e nenhum arquivo lido tem campo de arquivo nem multipart (conferência independente
//   da varredura, por busca simples no texto). Controle positivo: a mesma varredura ACUSA cópia mutilada de arquivos reais; controle
//   negativo: a cópia fiel passa. O `exportar.ts` da privacidade (fora dos ALVOS) é varrido numa cópia sob o caminho do módulo.
// O QUE NÃO PROVA: que o endereço nunca é acessado em execução (isso é o e2e `sem-acesso-ao-endereco.spec.ts`), nem alias/chave montada
//   (limites declarados em `sem-rede-nem-arquivo.test.ts`).
// COMO ACHA OS ARQUIVOS: por `ALVOS` (padrão de caminho) mais uma busca independente em `src/` por nomes de caminho da fase; arquivo
//   novo da fase fora dos ALVOS reprova aqui. Nenhuma lista de arquivos é copiada: só os 14 nomes mínimos esperados e a contagem.

const RAIZ = process.cwd();
const SRC = join(RAIZ, "src");

const ESPERADOS = [
  "src/modules/propostas-de-fonte/campos.ts",
  "src/modules/propostas-de-fonte/enviar.ts",
  "src/modules/propostas-de-fonte/acoes.ts",
  "src/modules/propostas-de-fonte/minhas.ts",
  "src/modules/propostas-de-fonte/admin-leitura.ts",
  "src/modules/propostas-de-fonte/admin-decidir.ts",
  "src/modules/propostas-de-fonte/acoes-admin.ts",
  "src/app/(estudante)/(leitura)/acervo/propor/page.tsx",
  "src/app/(estudante)/(leitura)/acervo/propor/formulario-proposta.tsx",
  "src/app/(estudante)/(leitura)/acervo/propostas/page.tsx",
  "src/app/(estudante)/(leitura)/acervo/propostas/lista-das-minhas.tsx",
  "src/app/(admin)/admin/acervo/propostas/page.tsx",
  "src/app/(admin)/admin/acervo/propostas/lista-de-propostas.tsx",
  "src/app/(admin)/admin/acervo/propostas/decidir-dialogo.tsx",
];
const MINIMO_DE_ARQUIVOS = ESPERADOS.length;

const temporarios: string[] = [];
afterEach(() => {
  // Única escrita destrutiva do arquivo: só diretórios que ESTE teste criou com mkdtemp (registrados), sob o tmpdir e com o prefixo dele.
  for (const t of temporarios.splice(0)) {
    if (dirname(t) === tmpdir() && basename(t).startsWith("varredura-real-")) {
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
  const raiz = mkdtempSync(join(tmpdir(), "varredura-real-"));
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

describe("a varredura sobre a árvore real da fase", () => {
  it("leu pelo menos os arquivos esperados, por nome (não passa vazia)", () => {
    const faltando = ESPERADOS.filter((e) => !real.arquivos.includes(e));
    expect(faltando, `arquivos esperados que a varredura não leu: ${faltando.join(", ")}`).toEqual(
      [],
    );
    expect(real.arquivos.length).toBeGreaterThanOrEqual(MINIMO_DE_ARQUIVOS);
  });

  it("não achou nenhuma violação", () => {
    expect(real.violacoes).toEqual([]);
  });

  it("nenhum arquivo da fase existe fora dos ALVOS (a varredura não deixa a fase crescer sem ver)", () => {
    const lidos = new Set(real.arquivos);
    const fase = todosOsArquivos(SRC).filter((a) =>
      /propostas-de-fonte|\/acervo\/propostas\/|\/acervo\/propor\//.test(a),
    );
    expect(fase.length).toBeGreaterThanOrEqual(MINIMO_DE_ARQUIVOS);
    const fora = fase.filter((a) => !lidos.has(a));
    expect(fora, `arquivos da fase que a varredura não lê: ${fora.join(", ")}`).toEqual([]);
  });

  it("os ALVOS ainda existem na árvore (nenhum padrão aponta para o vazio)", () => {
    for (const alvo of ALVOS) {
      const base = alvo.replace(/\/\*\*$/, "");
      const dentro = real.arquivos.filter((a) => a.startsWith(`${base}/`));
      // `src/components/propostas-de-fonte` pode não existir; o resto da fase tem de ter arquivo.
      if (base !== "src/components/propostas-de-fonte") {
        expect(dentro.length, `alvo sem arquivo: ${base}`).toBeGreaterThan(0);
      }
    }
  });

  it('conferência independente: nenhum arquivo lido tem type="file" nem multipart (busca simples no texto)', () => {
    for (const arquivo of real.arquivos) {
      const t = ler(arquivo);
      expect(/type\s*[=:]\s*["'{`]*\s*["'`]?file/i.test(t), `campo de arquivo em ${arquivo}`).toBe(
        false,
      );
      expect(/multipart/i.test(t), `multipart em ${arquivo}`).toBe(false);
      expect(/<input[^>]*type=["']file/i.test(t), `input file em ${arquivo}`).toBe(false);
    }
  });

  it("a exportação da privacidade, varrida sob o caminho do módulo, também não abre rede nem arquivo", () => {
    const raiz = copiar([
      {
        de: "src/modules/privacidade/exportar.ts",
        para: "src/modules/propostas-de-fonte/exportar-privacidade.ts",
      },
    ]);
    const r = varrerPropostas(raiz);
    expect(r.arquivos).toEqual(["src/modules/propostas-de-fonte/exportar-privacidade.ts"]);
    expect(r.violacoes).toEqual([]);
  });
});

describe("controle do instrumento: a varredura enxerga a presença sobre os arquivos reais", () => {
  const todosReais = () => real.arquivos.map((a) => ({ de: a, para: a }));

  it("controle negativo: a cópia fiel da árvore real passa limpa e lê os mesmos arquivos", () => {
    const r = varrerPropostas(copiar(todosReais()));
    expect(r.violacoes).toEqual([]);
    expect(r.arquivos).toEqual(real.arquivos);
  });

  const MUTILACOES: { nome: string; arquivo: string; regra: string; fn: (t: string) => string }[] =
    [
      {
        nome: "fetch no módulo",
        arquivo: "src/modules/propostas-de-fonte/enviar.ts",
        regra: "rede/fetch",
        fn: (t) => `${t}\nexport const _x = () => fetch("http://127.0.0.1:1/");\n`,
      },
      {
        nome: "módulo de rede na Server Action",
        arquivo: "src/modules/propostas-de-fonte/acoes.ts",
        regra: "rede/modulo",
        fn: (t) => `import "node:http";\n${t}`,
      },
      {
        nome: "campo de arquivo no formulário",
        arquivo: "src/app/(estudante)/(leitura)/acervo/propor/formulario-proposta.tsx",
        regra: "arquivo/campo",
        fn: (t) => `${t}\nexport const _c = <input type="file" />;\n`,
      },
      {
        nome: "endereço em href na lista do Estudante",
        arquivo: "src/app/(estudante)/(leitura)/acervo/propostas/lista-das-minhas.tsx",
        regra: "endereco/ligacao",
        fn: (t) => `${t}\nexport const _a = (endereco: string) => <a href={endereco}>x</a>;\n`,
      },
      {
        nome: "endereço em href na fila do Admin",
        arquivo: "src/app/(admin)/admin/acervo/propostas/lista-de-propostas.tsx",
        regra: "endereco/ligacao",
        fn: (t) => `${t}\nexport const _a = (endereco: string) => <a href={endereco}>x</a>;\n`,
      },
      {
        nome: "redirect para o endereço na decisão",
        arquivo: "src/modules/propostas-de-fonte/admin-decidir.ts",
        regra: "endereco/redirecionamento",
        fn: (t) => `${t}\nexport const _r = (endereco: string) => redirect(endereco);\n`,
      },
      {
        nome: "HTML cru no diálogo",
        arquivo: "src/app/(admin)/admin/acervo/propostas/decidir-dialogo.tsx",
        regra: "html/cru",
        fn: (t) =>
          `${t}\nexport const _h = (s: string) => <p dangerouslySetInnerHTML={{ __html: s }} />;\n`,
      },
      {
        nome: "new URL fora de campos.ts",
        arquivo: "src/modules/propostas-de-fonte/minhas.ts",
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

  it("controle: arquivo real truncado a nada some da leitura e a conferência por nome o acusaria", () => {
    const alvo = ESPERADOS[0] as string;
    const raiz = mkdtempSync(join(tmpdir(), "varredura-real-"));
    temporarios.push(raiz);
    for (const a of real.arquivos.filter((x) => x !== alvo)) {
      const destino = join(raiz, ...a.split("/"));
      mkdirSync(dirname(destino), { recursive: true });
      writeFileSync(destino, ler(a));
    }
    const r = varrerPropostas(raiz);
    expect(ESPERADOS.filter((e) => !r.arquivos.includes(e))).toEqual([alvo]);
  });
});
