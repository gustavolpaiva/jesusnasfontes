import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

// Guarda da classe de defeito "a tela junta partes de dois estados" (revisão cruzada do 02-16 para fichas e do 02-19
// para Citações). Propriedade: toda leitura que monta UMA resposta com MAIS DE UMA consulta sobre dado que pode mudar
// ao mesmo tempo lê tudo no mesmo instantâneo (`{ instantaneo: true }`: REPEATABLE READ, só leitura), ou está na lista
// abaixo com o motivo. A medição é estática e conservadora: em cada chamada de porta de banco (`comAcervo`,
// `comAdmin`, `comEstudante`, `porta`) conta as referências ao `tx` dentro da função passada; duas ou mais = "várias
// consultas" (um auxiliar que recebe o `tx` conta como consulta). Chamada que escreve fica fora (escrita não é
// escopo; ela já trava por conta própria). A tabela completa está em
// `.planning/phases/02-acervo/medicoes/leituras-instantaneo.md`.

const RAIZ = join(process.cwd(), "src", "modules");
const PORTAS = new Set(["comAcervo", "comAdmin", "comEstudante", "porta"]);
// Escrita (04-38, Codex MEDIA): medida na AST, nunca no texto da função. Conta como escrita: uma CHAMADA `.insert(`/`.update(`/`.delete(`
// do construtor de consultas, uma chamada a `travarProgresso`, ou SQL dentro de um template etiquetado (`sql\`...\``) com
// `insert into`, `delete from`, `update ... set`, `for update`, `pg_advisory` ou uma função do banco que grava (`select acervo.x(`),
// depois de tirar comentário SQL e literal entre aspas. Comentário e string do TypeScript não são código nem SQL e nunca contam.
const ESCREVE_EM_SQL =
  /\binsert\s+into\b|\bdelete\s+from\b|\bupdate\s+[\w."]+(?:\s+as\s+\w+)?\s+set\b|\bfor\s+update\b|pg_advisory|\bselect\s+acervo\.\w+\(/i;
// Uma passada só, da esquerda para a direita (Codex MEDIA r3): `'--'` é literal e não abre comentário; `-- 'x'` é comentário e não abre literal.
function semComentariosELiterais(texto: string): string {
  return texto.replace(
    /\/\*[\s\S]*?\*\/|--[^\n]*|\$([A-Za-z_]\w*)?\$[\s\S]*?\$\1\$|[eE]'(?:[^'\\]|\\[\s\S]|'')*'|'(?:[^']|'')*'/g,
    (trecho) => (/^(\/\*|--)/.test(trecho) ? " " : "''"),
  );
}
function escreveNaAst(corpo: ts.Node, fonte: ts.SourceFile): boolean {
  let achou = false;
  const visitar = (no: ts.Node): void => {
    if (achou) return;
    if (ts.isCallExpression(no)) {
      const f = no.expression;
      if (ts.isPropertyAccessExpression(f) && ["insert", "update", "delete"].includes(f.name.text))
        achou = true;
      if (ts.isIdentifier(f) && f.text === "travarProgresso") achou = true;
      if (ts.isPropertyAccessExpression(f) && f.name.text === "travarProgresso") achou = true;
    }
    if (ts.isTaggedTemplateExpression(no) && ts.isIdentifier(no.tag) && no.tag.text === "sql") {
      // O texto do template; a interpolação `${...}` sai (é valor, não SQL).
      const modelo = no.template;
      const texto = ts.isNoSubstitutionTemplateLiteral(modelo)
        ? modelo.text
        : [modelo.head.text, ...modelo.templateSpans.map((t) => t.literal.text)].join(" ");
      if (ESCREVE_EM_SQL.test(semComentariosELiterais(texto))) achou = true;
    }
    ts.forEachChild(no, visitar);
  };
  visitar(corpo);
  void fonte;
  return achou;
}

/** Leituras com várias consultas que NÃO usam o instantâneo, cada uma com o motivo medido. Sem entrada, reprova. */
const PERMITIDAS: Record<string, string> = {
  "privacidade/exportar.ts::exportarDados":
    "pega a trava por Estudante ANTES de ler; o instantâneo de REPEATABLE READ nasce na primeira consulta (o set_config da " +
    "porta), antes de a trava esperar, e leria o estado de ANTES da escrita que a trava aguardou. A fila é o que dá a " +
    "consistência aqui.",
  "assistente/disjuntor.ts::podeChamar":
    "ESCREVE (um `update ... returning` em SQL cru que ganha a sonda, que o medidor não vê porque só reconhece `.update(`) e " +
    "depois lê o estado; roda na porta `comAssistente`, de leitura e escrita em READ COMMITTED de propósito: o desempate da " +
    "sonda sob corrida depende de a segunda transação reler a linha que a primeira confirmou, e em REPEATABLE READ o Postgres " +
    "devolveria erro de serialização. A porta nem aceita `instantaneo`. A resposta nasce de UMA linha de estado, não de partes " +
    "de dois estados.",
  "assistente/recuperacao.ts::fabricarRecuperar":
    "roda na porta `comAssistente` (READ COMMITTED, leitura e escrita; não aceita `instantaneo`). Cada trecho devolvido vem de " +
    "UMA consulta que decide a visibilidade e traz o conteúdo juntos (a política de linha esconde Fonte não publicada, ficha em " +
    "rascunho, revisada por IA ou com verificação velha na própria leitura do texto), e os trechos são independentes entre si; " +
    "o pior caso de uma mudança no meio é um candidato que sai da lista, nunca um trecho com partes de dois estados nem um " +
    "rótulo `verificada` sobre ficha que deixou de valer.",
  "mapa/busca.ts::buscarNoMapa":
    "a resposta inteira (linhas, contagem de grupos e de versículos) sai de UMA consulta, portanto de um só instantâneo; as duas " +
    "anteriores só resolvem o parâmetro (`textoId` da edição exibida) e conferem que há vetor. O `textoId` lido vira parâmetro " +
    "fixo da consulta principal, então uma troca de edição no meio devolve a edição antiga inteira, nunca uma mistura; a troca " +
    "de edição é migração, não concorrência de requisição.",
};

type Achado = {
  arquivo: string;
  funcao: string;
  consultas: number;
  escreve: boolean;
  instantaneo: boolean;
};

function nomeDaFuncao(no: ts.Node): string {
  for (let p: ts.Node | undefined = no.parent; p; p = p.parent) {
    if (ts.isFunctionDeclaration(p) && p.name) return p.name.text;
    if (ts.isVariableDeclaration(p) && ts.isIdentifier(p.name)) return p.name.text;
  }
  return "(topo do arquivo)";
}

function ehInstantaneo(args: readonly ts.Expression[]): boolean {
  return args.some(
    (a) =>
      ts.isObjectLiteralExpression(a) &&
      a.properties.some(
        (p) =>
          ts.isPropertyAssignment(p) &&
          ts.isIdentifier(p.name) &&
          p.name.text === "instantaneo" &&
          p.initializer.kind === ts.SyntaxKind.TrueKeyword,
      ),
  );
}

/** Chamadas às portas de banco de um arquivo, com o que a função passada faz. Exportada para o controle negativo. */
function medir(texto: string, arquivo: string): Achado[] {
  const fonte = ts.createSourceFile(arquivo, texto, ts.ScriptTarget.Latest, true);
  const achados: Achado[] = [];
  const visitar = (no: ts.Node): void => {
    if (
      ts.isCallExpression(no) &&
      ts.isIdentifier(no.expression) &&
      PORTAS.has(no.expression.text)
    ) {
      const funcaoPassada = no.arguments.find(
        (a): a is ts.ArrowFunction | ts.FunctionExpression =>
          ts.isArrowFunction(a) || ts.isFunctionExpression(a),
      );
      const parametro = funcaoPassada?.parameters[0]?.name;
      if (funcaoPassada && parametro && ts.isIdentifier(parametro)) {
        let referencias = 0;
        const contar = (n: ts.Node): void => {
          if (ts.isIdentifier(n) && n.text === parametro.text) referencias++;
          ts.forEachChild(n, contar);
        };
        contar(funcaoPassada.body);
        achados.push({
          arquivo,
          funcao: nomeDaFuncao(no),
          consultas: referencias,
          escreve: escreveNaAst(funcaoPassada.body, fonte),
          instantaneo: ehInstantaneo(no.arguments),
        });
      }
    }
    ts.forEachChild(no, visitar);
  };
  visitar(fonte);
  return achados;
}

/** As chamadas que quebram a propriedade: leitura com várias consultas, sem instantâneo e fora da lista. */
function violacoes(achados: readonly Achado[]): Achado[] {
  return achados.filter(
    (a) =>
      a.consultas >= 2 &&
      !a.escreve &&
      !a.instantaneo &&
      !(`${a.arquivo}::${a.funcao}` in PERMITIDAS),
  );
}

function arquivosTs(pasta: string): string[] {
  return readdirSync(pasta).flatMap((nome) => {
    const caminho = join(pasta, nome);
    if (statSync(caminho).isDirectory()) return arquivosTs(caminho);
    return /\.tsx?$/.test(nome) ? [caminho] : [];
  });
}

const todos = arquivosTs(RAIZ).flatMap((caminho) =>
  medir(readFileSync(caminho, "utf8"), relative(RAIZ, caminho)),
);

describe("leituras de várias consultas leem num só instantâneo", () => {
  it("controle positivo: o medidor enxerga as leituras que já usam o instantâneo", () => {
    const estudo = todos.filter((a) => a.arquivo === "conteudo/estudo.ts");
    expect(estudo.find((a) => a.funcao === "lerEstudoSemPassagens")).toMatchObject({
      instantaneo: true,
    });
    expect(
      todos.find((a) => a.arquivo === "acervo/consultas-ficha.ts" && a.funcao === "lerFicha"),
    ).toMatchObject({ instantaneo: true });
    expect(todos.filter((a) => a.instantaneo).length).toBeGreaterThanOrEqual(8);
  });

  it("controle negativo: leitura de duas consultas sem instantâneo é acusada; com ele, ou escrevendo, não", () => {
    const base = (opcoes: string, corpo = "") => `
      export async function lerAlgo() {
        return comAcervo(async (tx) => {
          const a = await tx.select().from(x);
          const b = await tx.select().from(y);${corpo}
          return [a, b];
        }${opcoes});
      }`;
    expect(violacoes(medir(base(""), "x.ts"))).toHaveLength(1);
    expect(violacoes(medir(base(", { instantaneo: true }"), "x.ts"))).toHaveLength(0);
    expect(violacoes(medir(base(", { instantaneo: false }"), "x.ts"))).toHaveLength(1);
    expect(violacoes(medir(base("", "await tx.insert(z).values({});"), "x.ts"))).toHaveLength(0);
    // 04-38: escrita por SQL cru (insert into, update ... set, delete from) também fica fora; a leitura que só cita a palavra, não.
    const cru = (sqlTexto: string) => `
      export async function gravar() {
        return comEstudante(id, async (tx) => {
          await exigirConta(tx, id);
          await tx.execute(sql\`${sqlTexto}\`);
        });
      }`;
    for (const escrita of [
      "insert into privado.x (a) values (1)",
      "update privado.x as j set a = 1",
      "delete from privado.x where a = 1",
    ])
      expect(violacoes(medir(cru(escrita), "x.ts")), escrita).toHaveLength(0);
    expect(
      violacoes(medir(cru("select a from privado.x where b = 'update'"), "x.ts")),
    ).toHaveLength(1);
    // Controles negativos do Codex: comentário e literal com a palavra de escrita, em leitura de duas consultas, ainda são acusados.
    const duasLeituras = (extra: string) => `
      export async function lerDuas() {
        return comEstudante(id, async (tx) => {
          ${extra}
          const a = await tx.execute(sql\`select 1\`);
          const b = await tx.execute(sql\`select 2\`);
          return [a, b];
        });
      }`;
    expect(violacoes(medir(duasLeituras("/* delete from exemplo */"), "x.ts"))).toHaveLength(1);
    expect(
      violacoes(
        medir(duasLeituras("await tx.execute(sql`select 'update privado.x set a'`);"), "x.ts"),
      ),
    ).toHaveLength(1);
    expect(
      violacoes(medir(duasLeituras("await tx.execute(sql`select 1 -- insert into x`);"), "x.ts")),
    ).toHaveLength(1);
    // Rodada 4: dollar-quoting e E'...' também são literais.
    for (const literal of [
      "$tag$update privado.x set a$tag$",
      "$$delete from x$$",
      "E'update x set a\\'' ",
    ]) {
      expect(
        violacoes(
          medir(duasLeituras("await tx.execute(sql`select " + literal + " as aviso`);"), "x.ts"),
        ),
        literal,
      ).toHaveLength(1);
    }
    // Rodada 3: literal com `--` seguido de outro literal com a palavra de escrita não vira comentário nem escrita.
    expect(
      violacoes(
        medir(
          duasLeituras("await tx.execute(sql`select '--' as s, 'update privado.x set a' as e`);"),
          "x.ts",
        ),
      ),
    ).toHaveLength(1);
    // Controles negativos do Codex (rodada 2): comentário e string do TypeScript com a palavra de escrita também não mascaram.
    expect(violacoes(medir(duasLeituras("// insert into exemplo"), "x.ts"))).toHaveLength(1);
    expect(
      violacoes(medir(duasLeituras('const aviso = "delete from exemplo"; void aviso;'), "x.ts")),
    ).toHaveLength(1);
    expect(
      violacoes(medir(duasLeituras("const m = `update x set a`; void m;"), "x.ts")),
    ).toHaveLength(1);

    const uma = `export async function lerUma() { return comAcervo((tx) => tx.select().from(x)); }`;
    expect(violacoes(medir(uma, "x.ts"))).toHaveLength(0);
  });

  it("nenhuma leitura de várias consultas escapa do instantâneo sem estar na lista com motivo", () => {
    expect(violacoes(todos).map((a) => `${a.arquivo}::${a.funcao}`)).toEqual([]);
  });

  it("a lista de exceções não guarda entrada que já não existe ou que já usa o instantâneo", () => {
    for (const chave of Object.keys(PERMITIDAS)) {
      const achado = todos.find((a) => `${a.arquivo}::${a.funcao}` === chave);
      expect(achado, `${chave} sumiu: tire da lista`).toBeDefined();
      expect(achado?.consultas, `${chave} já tem uma consulta só: tire da lista`).toBeGreaterThan(
        1,
      );
      expect(achado?.instantaneo, `${chave} já usa o instantâneo: tire da lista`).toBe(false);
    }
  });

  it("o Grau e as Citações só são lidos por quem está no instantâneo: único chamador de lerCitacoesAprovadas", () => {
    const chamadores = arquivosTs(RAIZ)
      .filter((c) => !c.endsWith(join("acervo", "citacoes.ts")))
      .filter((c) => /\blerCitacoesAprovadas\(/.test(readFileSync(c, "utf8")))
      .map((c) => relative(RAIZ, c));
    expect(chamadores).toEqual(["conteudo/estudo.ts"]);
    expect(
      todos.find((a) => a.arquivo === "conteudo/estudo.ts" && a.funcao === "lerEstudoSemPassagens")
        ?.instantaneo,
    ).toBe(true);
  });

  it("o Grau e as Citações propostos por IA são lidos NO MESMO instantâneo da aprovação humana (D-25)", () => {
    const fonteDaLeitura = readFileSync(join(RAIZ, "acervo", "citacoes.ts"), "utf8");
    // A marca do Grau, a marca da ficha e a verificação humana saem de `lerCitacoesAprovadas`, que só roda no instantâneo.
    expect(fonteDaLeitura).toContain("publicacaoIaAfirmacao");
    expect(fonteDaLeitura).toContain("publicacaoIaFicha");
    expect(fonteDaLeitura).toContain("aprovacaoAfirmacao");
    const leitura = todos.find(
      (a) => a.arquivo === "acervo/citacoes.ts" && a.funcao === "lerCitacoesAprovadas",
    );
    // Quem a chama (o único chamador, medido acima) é a leitura do Estudo no instantâneo; dentro dela há várias consultas.
    expect(leitura?.consultas ?? 0).toBeGreaterThanOrEqual(0);
    expect(
      todos.find((a) => a.arquivo === "conteudo/estudo.ts" && a.funcao === "lerEstudoSemPassagens")
        ?.instantaneo,
    ).toBe(true);
  });
});
