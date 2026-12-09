import { readdirSync, readFileSync } from "node:fs";
import { join, posix, sep } from "node:path";
import ts from "typescript";

// Varredura estática de PROP-02 e SP-12 (plano 05-03, portão G11).
// Função pura sobre uma raiz (a árvore real ou uma sintética). Lê a SINTAXE do TypeScript: comentário e texto de string
// não disparam. Devolve só caminho e nome da regra, nunca conteúdo.

/** Padrões de caminho (relativos à raiz do produto) dos arquivos da fase. `/**` = qualquer arquivo `.ts` ou `.tsx` abaixo. */
export const ALVOS: string[] = [
  "src/modules/propostas-de-fonte/**",
  "src/app/(estudante)/(leitura)/acervo/propor/**",
  "src/app/(estudante)/(leitura)/acervo/propostas/**",
  "src/app/(admin)/admin/acervo/propostas/**",
  "src/components/propostas-de-fonte/**",
  // Fase 6 (plano 06-19, AD6-08, RET-08): o texto do retorno do Estudante é tão não confiável quanto o da Proposta.
  "src/modules/retornos/**",
  "src/app/(estudante)/retornos/**",
  "src/app/(admin)/admin/retornos/**",
];

/** Única exceção declarada: `new URL(` (análise de sintaxe local, sem rede) neste arquivo. */
const ARQUIVO_COM_URL = "src/modules/propostas-de-fonte/campos.ts";

/**
 * Segunda exceção declarada (plano 06-19): o identificador `FormData` (regra `arquivo/api`) nestes três arquivos do retorno. Eles só
 * LEEM o envelope do formulário de texto (`new FormData(form)` no cliente; `instanceof FormData` nas Server Actions, que recusam valor
 * que não seja texto). Nenhuma outra regra de arquivo é afrouxada neles; em qualquer outro arquivo o `FormData` continua acusado.
 */
const ARQUIVOS_COM_FORMDATA = new Set([
  "src/app/(estudante)/retornos/enviar/formulario-retorno.tsx",
  "src/modules/retornos/acoes.ts",
  "src/modules/retornos/acoes-admin.ts",
]);

// Regras nomeadas, por categoria.
const REDE_FETCH = "rede/fetch";
const REDE_API = "rede/api";
const REDE_MODULO = "rede/modulo";
const REDE_PROCESSO = "rede/processo";
const REDE_URL = "rede/url";
const ARQUIVO_CAMPO = "arquivo/campo";
const ARQUIVO_API = "arquivo/api";
const ARQUIVO_MODULO = "arquivo/modulo";
const HTML_CRU = "html/cru";
const HTML_MODULO = "html/modulo";
const ENDERECO_LIGACAO = "endereco/ligacao";
const ENDERECO_REDIRECIONAMENTO = "endereco/redirecionamento";

export const REGRAS: string[] = [
  REDE_FETCH,
  REDE_API,
  REDE_MODULO,
  REDE_PROCESSO,
  REDE_URL,
  ARQUIVO_CAMPO,
  ARQUIVO_API,
  ARQUIVO_MODULO,
  HTML_CRU,
  HTML_MODULO,
  ENDERECO_LIGACAO,
  ENDERECO_REDIRECIONAMENTO,
];

/** Identificador proibido em qualquer posição de código (chamada, `new`, tipo, propriedade, atributo JSX). */
const IDENTIFICADORES: Record<string, string> = {
  fetch: REDE_FETCH,
  XMLHttpRequest: REDE_API,
  WebSocket: REDE_API,
  EventSource: REDE_API,
  sendBeacon: REDE_API,
  child_process: REDE_PROCESSO,
  FormData: ARQUIVO_API,
  File: ARQUIVO_API,
  Blob: ARQUIVO_API,
  createReadStream: ARQUIVO_API,
  arrayBuffer: ARQUIVO_API,
  dangerouslySetInnerHTML: HTML_CRU,
  innerHTML: HTML_CRU,
  outerHTML: HTML_CRU,
  insertAdjacentHTML: HTML_CRU,
};

/** Módulos proibidos (com ou sem `node:`; subcaminhos incluídos). `prefixo` casa `remark-gfm`, `rehype-raw`, `fs/promises`. */
const MODULOS_DE_REDE = [
  "http",
  "https",
  "http2",
  "net",
  "tls",
  "dns",
  "dgram",
  "undici",
  "axios",
  "got",
  "node-fetch",
];
const MODULOS_DE_PROCESSO = ["child_process"];
const MODULOS_DE_ARQUIVO = ["fs", "busboy", "formidable", "multer"];
const MODULOS_DE_HTML = ["react-markdown", "remark", "rehype", "marked"];

function regraDoModulo(especificador: string): string | null {
  const nome = especificador.startsWith("node:") ? especificador.slice(5) : especificador;
  const casa = (lista: string[], prefixo: boolean): boolean =>
    lista.some(
      (m) => nome === m || nome.startsWith(`${m}/`) || (prefixo && nome.startsWith(`${m}-`)),
    );
  if (casa(MODULOS_DE_PROCESSO, false)) return REDE_PROCESSO;
  if (casa(MODULOS_DE_REDE, false)) return REDE_MODULO;
  if (casa(MODULOS_DE_ARQUIVO, false)) return ARQUIVO_MODULO;
  if (casa(MODULOS_DE_HTML, true)) return HTML_MODULO;
  return null;
}

const ATRIBUTOS_DE_LIGACAO = new Set([
  "href",
  "src",
  "action",
  "formaction",
  "srcset",
  "poster",
  "data",
]);
const FUNCOES_DE_SAIDA = new Set(["redirect", "permanentRedirect"]);

/** O nó contém (ele mesmo ou um descendente) o campo `endereco`, como identificador ou como chave de texto? */
function mencionaEndereco(no: ts.Node): boolean {
  let achou = false;
  const visitar = (n: ts.Node): void => {
    if (achou) return;
    if (ts.isIdentifier(n) && /endereco/i.test(n.text)) achou = true;
    else if (
      (ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n)) &&
      /^endereco$/i.test(n.text)
    )
      achou = true;
    else ts.forEachChild(n, visitar);
  };
  visitar(no);
  return achou;
}

/** O nó (ele mesmo ou um descendente) é o identificador `location`? */
function mencionaLocation(no: ts.Node): boolean {
  let achou = false;
  const visitar = (n: ts.Node): void => {
    if (achou) return;
    if (ts.isIdentifier(n) && n.text === "location") achou = true;
    else ts.forEachChild(n, visitar);
  };
  visitar(no);
  return achou;
}

function textoDoValor(no: ts.Node | undefined): string | null {
  if (no === undefined) return null;
  if (ts.isStringLiteral(no) || ts.isNoSubstitutionTemplateLiteral(no)) return no.text;
  if (ts.isJsxExpression(no) && no.expression !== undefined) return textoDoValor(no.expression);
  return null;
}

function nomeDaPropriedade(nome: ts.PropertyName | ts.JsxAttributeName): string | null {
  if (ts.isIdentifier(nome) || ts.isStringLiteral(nome)) return nome.text;
  if (ts.isJsxNamespacedName(nome)) return nome.name.text;
  return null;
}

function nomeDaChamada(expr: ts.Expression): { nome: string; completo: string } | null {
  if (ts.isIdentifier(expr)) return { nome: expr.text, completo: expr.text };
  if (ts.isPropertyAccessExpression(expr) && ts.isIdentifier(expr.name)) {
    const base = ts.isIdentifier(expr.expression) ? expr.expression.text : "";
    return {
      nome: expr.name.text,
      completo: base === "" ? expr.name.text : `${base}.${expr.name.text}`,
    };
  }
  return null;
}

function violacoesDe(arquivo: string, fonte: string): Set<string> {
  const regras = new Set<string>();
  const tipo = arquivo.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const sf = ts.createSourceFile(arquivo, fonte, ts.ScriptTarget.Latest, true, tipo);

  const modulo = (especificador: string): void => {
    const regra = regraDoModulo(especificador);
    if (regra !== null) regras.add(regra);
  };

  const visitar = (no: ts.Node): void => {
    // exceção declarada (06-19): `FormData` nos três arquivos de fronteira do retorno; `File`, `Blob`, type="file" etc. seguem acusados
    if (ts.isIdentifier(no) && no.text === "FormData" && ARQUIVOS_COM_FORMDATA.has(arquivo)) return;
    // identificadores proibidos (propriedade, chamada, `new`, tipo, nome de atributo JSX)
    if (ts.isIdentifier(no)) {
      const regra = IDENTIFICADORES[no.text];
      if (regra !== undefined && Object.hasOwn(IDENTIFICADORES, no.text)) regras.add(regra);
    }
    // imports e reexportações estáticas
    if (
      (ts.isImportDeclaration(no) || ts.isExportDeclaration(no)) &&
      no.moduleSpecifier !== undefined &&
      ts.isStringLiteral(no.moduleSpecifier)
    )
      modulo(no.moduleSpecifier.text);
    if (
      ts.isImportEqualsDeclaration(no) &&
      ts.isExternalModuleReference(no.moduleReference) &&
      ts.isStringLiteral(no.moduleReference.expression)
    )
      modulo(no.moduleReference.expression.text);
    if (ts.isCallExpression(no)) {
      const primeiro = no.arguments[0];
      const dinamico = no.expression.kind === ts.SyntaxKind.ImportKeyword;
      const requer = ts.isIdentifier(no.expression) && no.expression.text === "require";
      if (
        (dinamico || requer) &&
        primeiro !== undefined &&
        (ts.isStringLiteral(primeiro) || ts.isNoSubstitutionTemplateLiteral(primeiro))
      )
        modulo(primeiro.text);
      const chamada = nomeDaChamada(no.expression);
      if (chamada !== null) {
        const ehSaida = FUNCOES_DE_SAIDA.has(chamada.nome) || chamada.completo === "window.open";
        if (ehSaida && no.arguments.some(mencionaEndereco)) regras.add(ENDERECO_REDIRECIONAMENTO);
        if (
          ["assign", "replace"].includes(chamada.nome) &&
          mencionaLocation(no.expression) &&
          no.arguments.some(mencionaEndereco)
        )
          regras.add(ENDERECO_REDIRECIONAMENTO);
      }
    }
    // atribuição a `location` (window.location.href = endereco; location = endereco)
    if (
      ts.isBinaryExpression(no) &&
      no.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      mencionaLocation(no.left) &&
      mencionaEndereco(no.right)
    )
      regras.add(ENDERECO_REDIRECIONAMENTO);
    // new URL( só em campos.ts
    if (
      ts.isNewExpression(no) &&
      ts.isIdentifier(no.expression) &&
      no.expression.text === "URL" &&
      arquivo !== ARQUIVO_COM_URL
    )
      regras.add(REDE_URL);
    // atributos JSX
    if (ts.isJsxAttribute(no)) {
      const nome = nomeDaPropriedade(no.name);
      if (nome !== null) {
        const minusculo = nome.toLowerCase();
        const texto = textoDoValor(no.initializer);
        if (minusculo === "type" && texto?.toLowerCase() === "file") regras.add(ARQUIVO_CAMPO);
        if (minusculo === "enctype" && texto?.toLowerCase().startsWith("multipart"))
          regras.add(ARQUIVO_CAMPO);
        if (
          ATRIBUTOS_DE_LIGACAO.has(minusculo) &&
          no.initializer !== undefined &&
          mencionaEndereco(no.initializer)
        )
          regras.add(ENDERECO_LIGACAO);
      }
    }
    // objeto com chave de ligação ou `type: "file"` (React.createElement, props montadas)
    if (ts.isPropertyAssignment(no)) {
      const nome = nomeDaPropriedade(no.name);
      if (nome !== null) {
        const minusculo = nome.toLowerCase();
        const texto = textoDoValor(no.initializer);
        if (minusculo === "type" && texto?.toLowerCase() === "file") regras.add(ARQUIVO_CAMPO);
        if (minusculo === "enctype" && texto?.toLowerCase().startsWith("multipart"))
          regras.add(ARQUIVO_CAMPO);
        if (ATRIBUTOS_DE_LIGACAO.has(minusculo) && mencionaEndereco(no.initializer))
          regras.add(ENDERECO_LIGACAO);
      }
    }
    // tipo de conteúdo multipart em texto (cabeçalho, opção de requisição)
    if (
      (ts.isStringLiteral(no) || ts.isNoSubstitutionTemplateLiteral(no)) &&
      /^multipart\//i.test(no.text)
    )
      regras.add(ARQUIVO_CAMPO);
    ts.forEachChild(no, visitar);
  };
  visitar(sf);
  return regras;
}

const normalizado = (caminho: string): string => caminho.split(sep).join("/");

/** Todos os arquivos `.ts` e `.tsx` sob o diretório (sem seguir links simbólicos; diretório ausente = nenhum arquivo). */
function arquivosEm(diretorio: string): string[] {
  const achados: string[] = [];
  const visitar = (caminho: string): void => {
    let entradas: import("node:fs").Dirent[];
    try {
      entradas = readdirSync(caminho, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entrada of entradas) {
      const cheio = join(caminho, entrada.name);
      if (entrada.isDirectory()) visitar(cheio);
      else if (entrada.isFile() && /\.(ts|tsx)$/.test(entrada.name)) achados.push(cheio);
    }
  };
  visitar(diretorio);
  return achados;
}

export function varrerPropostas(raiz: string): {
  arquivos: string[];
  violacoes: { arquivo: string; regra: string }[];
} {
  const arquivos = new Set<string>();
  const violacoes: { arquivo: string; regra: string }[] = [];
  for (const alvo of ALVOS) {
    const base = alvo.replace(/\/\*\*$/, "");
    for (const cheio of arquivosEm(join(raiz, ...base.split("/")))) {
      arquivos.add(
        posix.join(
          base,
          normalizado(cheio).slice(normalizado(join(raiz, ...base.split("/"))).length + 1),
        ),
      );
    }
  }
  const lidos = [...arquivos].sort();
  for (const arquivo of lidos) {
    const fonte = readFileSync(join(raiz, ...arquivo.split("/")), "utf8");
    for (const regra of [...violacoesDe(arquivo, fonte)].sort()) violacoes.push({ arquivo, regra });
  }
  return { arquivos: lidos, violacoes };
}
