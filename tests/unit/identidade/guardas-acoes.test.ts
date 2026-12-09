import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

// Toda Server Action chamável pelo navegador passa pela mesma guarda (`exigirSessao`,
// `exigirAdmin` ou `exigirPrimeiroFatorDeAdmin`), direto ou por uma função local que ela chama.
// Só as ações de ENTRADA (quem ainda não tem sessão) e `sair` ficam de fora, por nome, e a lista é
// fechada: uma ação nova sem guarda faz este teste falhar.

const GUARDAS = /\b(exigirSessao|exigirAdmin|exigirPrimeiroFatorDeAdmin)\s*\(/;
const PUBLICAS = new Map([
  // Preferência de aparência: só grava um cookie do próprio navegador, sem dado de conta.
  ["modules/aparencia/acoes.ts", new Set(["definirTema", "definirPasso"])],
  [
    "modules/identidade/entrada.ts",
    new Set(["pedirEntrada", "reenviarAcesso", "entrarComCodigo", "confirmarEntrada", "sair"]),
  ],
  // Cadastro aberto (06-36): pública porque quem pede conta ainda não tem sessão. Protegida pela chave (`notFound()` antes de tudo
  // quando fechada), pelos limites por rede e por e-mail em `cadastrar`, pelo gatilho 0063 no banco e pela resposta única (sem
  // oráculo de enumeração). Nenhuma outra ação do módulo é pública: uma segunda exportação sem guarda reprova o teste.
  ["modules/identidade/cadastro-aberto/acoes.ts", new Set(["pedirCadastro"])],
]);

// 06-47 (achados do Codex, instrumentos r1): (ALTA) a varredura só via `export function`; `export const x = async () => ...`, `export { x }`,
// `export default` e reexportação passavam sem guarda. (MEDIA) qualquer das três guardas valia para qualquer ação: trocar `exigirAdmin()`
// por `exigirSessao()` numa ação do Admin passava. Agora toda forma de exportação é coletada e cada arquivo `use server` declara a guarda
// que exige (`GUARDA_DO_ARQUIVO`, lista fechada: arquivo novo sem entrada reprova).
const ESTUDANTE = /\bexigirSessao\s*\(/;
const ADMIN = /\b(exigirAdmin|exigirPrimeiroFatorDeAdmin)\s*\(/;
const GUARDA_DO_ARQUIVO = new Map<string, RegExp>([
  ["modules/mapa/acoes-busca.ts", ESTUDANTE],
  ["modules/mapa/acoes-revisao.ts", ADMIN],
  ["modules/caderno/anotacao.ts", ESTUDANTE],
  ["modules/caderno/acoes-caderno.ts", ESTUDANTE],
  ["modules/convites/acoes.ts", ADMIN],
  ["modules/retornos/acoes.ts", ESTUDANTE],
  ["modules/retornos/acoes-admin.ts", ADMIN],
  ["modules/privacidade/apagar.ts", ESTUDANTE],
  ["modules/privacidade/acoes-consentimento.ts", ESTUDANTE],
  ["modules/acervo/acoes-busca.ts", ESTUDANTE],
  ["modules/acervo/acoes-ficha.ts", ADMIN],
  ["modules/acervo/acoes-graus.ts", ADMIN],
  ["modules/acervo/acoes-fonte.ts", ADMIN],
  ["modules/propostas-de-fonte/acoes.ts", ESTUDANTE],
  ["modules/propostas-de-fonte/acoes-admin.ts", ADMIN],
  ["modules/identidade/segundo-fator.ts", ADMIN],
  ["modules/identidade/cadastro-aberto/acoes-moderacao.ts", ADMIN],
  ["modules/identidade/cadastro-aberto/acoes-chave.ts", ADMIN],
  ["modules/assistente/acao-perguntar.ts", ESTUDANTE],
  ["modules/assistente/acao-mapa-do-assistente.ts", ESTUDANTE],
  ["modules/assistente/acoes-consentimento-historico.ts", ESTUDANTE],
  ["modules/assistente/acoes-admin.ts", ADMIN],
  ["modules/sessao/acoes.ts", ESTUDANTE],
  ["modules/trilhas/progresso.ts", ESTUDANTE],
]);

const temExport = (no: ts.Node) =>
  ts.canHaveModifiers(no) &&
  ts.getModifiers(no)?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword) === true;

function acoesSemGuarda(
  fonte: string,
  publicas: Set<string> = new Set(),
  guarda: RegExp = GUARDAS,
): string[] {
  const arquivo = ts.createSourceFile("x.ts", fonte, ts.ScriptTarget.Latest, true);
  const corpos = new Map<string, string>();
  const exportadas: string[] = [];
  const naoResolvidas: string[] = [];
  const corpoDe = (e: ts.Expression | undefined): string | undefined => {
    let atual = e;
    while (atual && (ts.isParenthesizedExpression(atual) || ts.isAsExpression(atual))) {
      atual = atual.expression;
    }
    if (atual && (ts.isArrowFunction(atual) || ts.isFunctionExpression(atual))) {
      return atual.getText();
    }
    return undefined;
  };
  arquivo.forEachChild((no) => {
    if (ts.isFunctionDeclaration(no) && no.body) {
      const nome = no.name?.text ?? "default";
      corpos.set(nome, no.body.getText());
      if (temExport(no)) exportadas.push(temExportDefault(no) ? "default" : nome);
    } else if (ts.isVariableStatement(no)) {
      for (const d of no.declarationList.declarations) {
        if (!ts.isIdentifier(d.name)) continue;
        const corpo = corpoDe(d.initializer);
        corpos.set(d.name.text, corpo ?? d.initializer?.getText() ?? "");
        if (temExport(no)) exportadas.push(d.name.text);
      }
    } else if (ts.isExportAssignment(no)) {
      const alvo = ts.isIdentifier(no.expression) ? no.expression.text : "default";
      const corpo = corpoDe(no.expression);
      if (corpo !== undefined) corpos.set("default", corpo);
      exportadas.push(corpo === undefined && alvo !== "default" ? alvo : "default");
    } else if (ts.isExportDeclaration(no) && !no.isTypeOnly) {
      if (no.moduleSpecifier) {
        // Reexportação de outro arquivo: a ação mora lá e a guarda não é visível aqui. Reprova, a menos que esteja na lista pública.
        if (no.exportClause && ts.isNamedExports(no.exportClause)) {
          for (const e of no.exportClause.elements)
            if (!e.isTypeOnly) naoResolvidas.push(e.name.text);
        } else naoResolvidas.push("*");
      } else if (no.exportClause && ts.isNamedExports(no.exportClause)) {
        for (const e of no.exportClause.elements) {
          if (e.isTypeOnly) continue;
          // `export { local as fora }`: a ação é `fora`, o corpo é o de `local`.
          const local = (e.propertyName ?? e.name).text;
          if (local !== e.name.text) corpos.set(e.name.text, `@@${local}`);
          exportadas.push(e.name.text);
        }
      }
    }
  });
  const corpoResolvido = (nome: string): string => {
    const c = corpos.get(nome) ?? "";
    return c.startsWith("@@") ? (corpos.get(c.slice(2)) ?? "") : c;
  };
  const semGuarda = [...new Set(exportadas)].filter((nome) => {
    if (publicas.has(nome)) return false;
    const corpo = corpoResolvido(nome);
    if (guarda.test(corpo)) return false;
    // Uma volta: função local chamada pelo corpo que contém a guarda.
    return !Array.from(corpos).some(
      ([outra, c]) =>
        outra !== nome &&
        /^[A-Za-z_$][\w$]*$/.test(outra) &&
        new RegExp(`\\b${outra}\\s*\\(`).test(corpo) &&
        guarda.test(c),
    );
  });
  return [...semGuarda, ...naoResolvidas.filter((n) => !publicas.has(n))];
}

function temExportDefault(no: ts.Node): boolean {
  return (
    ts.canHaveModifiers(no) &&
    ts.getModifiers(no)?.some((m) => m.kind === ts.SyntaxKind.DefaultKeyword) === true
  );
}

function arquivosUseServer(): string[] {
  const raiz = join(process.cwd(), "src");
  const achados: string[] = [];
  const andar = (dir: string) => {
    for (const nome of readdirSync(dir)) {
      const caminho = join(dir, nome);
      if (statSync(caminho).isDirectory()) andar(caminho);
      else if (/\.tsx?$/.test(nome) && /^\s*["']use server["']/.test(readFileSync(caminho, "utf8")))
        achados.push(caminho.slice(raiz.length + 1));
    }
  };
  andar(raiz);
  return achados;
}

describe("guarda das Server Actions", () => {
  it("controle do instrumento: a varredura acusa ação sem guarda e aceita a guardada", () => {
    const sem = `"use server";\nexport async function apagar() { return 1; }`;
    const com = `"use server";\nexport async function apagar() { await exigirSessao(); return 1; }`;
    const indireta = `"use server";\nexport async function a() { return b(); }\nasync function b() { await exigirAdmin(); }`;
    expect(acoesSemGuarda(sem)).toEqual(["apagar"]);
    expect(acoesSemGuarda(com)).toEqual([]);
    expect(acoesSemGuarda(indireta)).toEqual([]);
    expect(acoesSemGuarda(sem, new Set(["apagar"]))).toEqual([]);
  });

  it("cadastro aberto: só pedirCadastro é pública; uma segunda ação sem guarda no mesmo arquivo reprova (controle positivo)", () => {
    const real = readFileSync(
      join(process.cwd(), "src/modules/identidade/cadastro-aberto/acoes.ts"),
      "utf8",
    );
    const publicas = PUBLICAS.get("modules/identidade/cadastro-aberto/acoes.ts") ?? new Set();
    expect([...publicas]).toEqual(["pedirCadastro"]);
    expect(acoesSemGuarda(real, publicas)).toEqual([]);
    const comSegunda = `${real}\nexport async function apagarTudo() { return 1; }\n`;
    expect(acoesSemGuarda(comSegunda, publicas)).toEqual(["apagarTudo"]);
  });

  it("toda ação exportada de todo arquivo 'use server' tem guarda ou está na lista fechada de entrada", () => {
    const arquivos = arquivosUseServer();
    expect(arquivos).toEqual(
      expect.arrayContaining([
        "modules/identidade/entrada.ts",
        "modules/identidade/segundo-fator.ts",
      ]),
    );
    for (const a of arquivos) {
      const sem = acoesSemGuarda(
        readFileSync(join(process.cwd(), "src", a), "utf8"),
        PUBLICAS.get(a) ?? new Set(),
      );
      expect(sem, `${a}: ação sem guarda`).toEqual([]);
    }
  });

  it("06-47: toda forma de exportação é uma ação (const, lista, default, reexportação) e a guarda tem de ser a da categoria", () => {
    const base = `"use server";\n`;
    const constSem = `${base}export const apagarTudo = async () => { return 1; };`;
    expect(acoesSemGuarda(constSem)).toEqual(["apagarTudo"]);
    const constCom = `${base}export const ok = async () => { await exigirSessao(); };`;
    expect(acoesSemGuarda(constCom)).toEqual([]);
    const funcaoExpr = `${base}export const f = async function () { return 1; };`;
    expect(acoesSemGuarda(funcaoExpr)).toEqual(["f"]);
    const lista = `${base}async function a() { return 1; }\nasync function b() { await exigirAdmin(); }\nexport { a, b };`;
    expect(acoesSemGuarda(lista)).toEqual(["a"]);
    const renomeada = `${base}async function a() { return 1; }\nexport { a as publico };`;
    expect(acoesSemGuarda(renomeada)).toEqual(["publico"]);
    const padrao = `${base}export default async function () { return 1; }`;
    expect(acoesSemGuarda(padrao)).toEqual(["default"]);
    const padraoConst = `${base}const x = async () => 1;\nexport default x;`;
    expect(acoesSemGuarda(padraoConst)).toEqual(["x"]);
    const reexporta = `${base}export { sair } from "./outro";`;
    expect(acoesSemGuarda(reexporta)).toEqual(["sair"]);
    expect(acoesSemGuarda(`${base}export * from "./outro";`)).toEqual(["*"]);
    // Tipos não são ações.
    expect(acoesSemGuarda(`${base}export type T = string;`)).toEqual([]);
    // Categoria: `exigirSessao()` numa ação do Admin reprova; `exigirAdmin()` passa.
    const acaoDoAdmin = (g: string) => `${base}export async function decidir() { await ${g}(); }`;
    expect(acoesSemGuarda(acaoDoAdmin("exigirSessao"), new Set(), ADMIN)).toEqual(["decidir"]);
    expect(acoesSemGuarda(acaoDoAdmin("exigirAdmin"), new Set(), ADMIN)).toEqual([]);
    expect(acoesSemGuarda(acaoDoAdmin("exigirPrimeiroFatorDeAdmin"), new Set(), ADMIN)).toEqual([]);
  });

  it("06-47: todo arquivo 'use server' declara a guarda da sua categoria (lista fechada) e a cumpre", () => {
    const arquivos = arquivosUseServer();
    const publicos = new Set(PUBLICAS.keys());
    // Lista fechada nos dois sentidos: arquivo novo sem categoria reprova, e categoria de arquivo que sumiu também.
    const semCategoria = arquivos.filter((a) => !publicos.has(a) && !GUARDA_DO_ARQUIVO.has(a));
    expect(semCategoria, "arquivo 'use server' sem categoria de guarda").toEqual([]);
    const sobrando = [...GUARDA_DO_ARQUIVO.keys()].filter((a) => !arquivos.includes(a));
    expect(sobrando, "categoria de arquivo que não existe mais").toEqual([]);
    for (const a of arquivos) {
      const categoria = GUARDA_DO_ARQUIVO.get(a);
      if (!categoria) continue;
      const sem = acoesSemGuarda(
        readFileSync(join(process.cwd(), "src", a), "utf8"),
        PUBLICAS.get(a) ?? new Set(),
        categoria,
      );
      expect(sem, `${a}: ação sem a guarda da categoria`).toEqual([]);
    }
  });
});
