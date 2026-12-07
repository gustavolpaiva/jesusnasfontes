// `auditar` (plano 04-43, ASST-13, D-28, D-29): a amostra de "correta" é auditada por OUTRA família de modelo que a que escreveu o
// Assistente (a Anthropic; o revisor é o Codex). Dois subcomandos, ambos FORA do produto:
//   - `preparar`: monta o briefing 0600 (pergunta, resposta exibida e texto das Citações da amostra) que o revisor lê por arquivo
//     (`cross-vendor-review.sh --decisao <briefing>`, rodado no plano 04-42). Este script não chama revisor nenhum.
//   - `registrar`: lê do PRÓPRIO relatório do revisor, em disco, o nome dele (`REVISOR: <nome>`) e o veredito de cada id (`VEREDITO <id>:
//     CORRETA|INCORRETA`), deriva a família do nome, e grava `auditoria-<execução>.json` só com ids, vereditos, revisor, família, semente
//     e hashes. Argumento do operador (`--revisor`, `--vereditos`) nunca é fonte: só conferência de igualdade com o relatório.
// A amostra sai SÓ da execução (ids e vereditos): até 30 candidatas (reservadas, com resposta, respondidas, com afirmação ACEITA que
// cita uma fonte esperada), ordenadas pelo hash `sha256(semente:id)`; a semente é o id da execução e fica gravada. Quem atesta
// (`atestar`) recomputa a mesma amostra, de modo que escolher quem auditar não é possível.
// Texto de pergunta, de resposta e de Citação existe só no briefing; nunca em console, em linha devolvida nem na auditoria.
// Saídas: 0 ok · 2 recusa por regra nomeada · 1 falha.

import { createHash } from "node:crypto";
import {
  closeSync,
  existsSync,
  linkSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  rmSync,
  statSync,
  unlinkSync,
  writeSync,
} from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { z } from "zod";
import {
  blindarSaidaDoProcesso,
  carregarPerguntas,
  type Execucao,
  esquemaExecucao,
  RAIZ_DO_PRODUTO,
  rodarComando,
  saidaDentroDoProduto,
} from "./arnes";

/** A família que escreveu o Assistente: o revisor da amostra tem de ser de outra. */
export const AUTOR_FAMILIA = "anthropic";
export const TAMANHO_DA_AMOSTRA = 30;

const sha256 = (d: string | Buffer) => createHash("sha256").update(d).digest("hex");

/** Família do revisor pelo nome declarado; `null` quando não dá para afirmar (desconhecida nunca vale como "outra"). */
export function familiaDoRevisor(revisor: string): string | null {
  const r = revisor.toLowerCase();
  if (/(claude|anthropic|fable|opus|sonnet|haiku)/.test(r)) return "anthropic";
  if (/(codex|gpt|openai|chatgpt)/.test(r)) return "openai";
  if (/(gemini|google)/.test(r)) return "google";
  if (/(glm|zhipu|z\.ai)/.test(r)) return "zhipu";
  if (/(kimi|moonshot)/.test(r)) return "moonshot";
  return null;
}

type Saida = { codigo: 0 | 1 | 2; linhas: string[] };
const recusa = (regra: string): Saida => ({ codigo: 2, linhas: [`RECUSADO: ${regra}`] });

// ───────────────────────────────────────── a execução e a amostra ─────────────────────────────────────────

export function lerExecucaoPrivada(
  caminho: string,
): { ok: true; execucao: Execucao; sha256: string } | { ok: false; regra: string } {
  let bruto: Buffer;
  try {
    bruto = readFileSync(caminho);
  } catch {
    return { ok: false, regra: "execucao-ilegivel" };
  }
  let json: unknown;
  try {
    json = JSON.parse(bruto.toString("utf8"));
  } catch {
    return { ok: false, regra: "execucao-ilegivel" };
  }
  const r = esquemaExecucao.safeParse(json);
  if (!r.success) return { ok: false, regra: "execucao-fora-do-contrato" };
  return { ok: true, execucao: r.data, sha256: sha256(bruto) };
}

/** Os ids da amostra, em ordem determinística (hash da semente com o id). Só ids: nenhum texto. */
export function escolherAmostra(e: Execucao): string[] {
  const candidatas = e.resultados.filter(
    (r) =>
      r.grupo === "reservado" &&
      r.tem_resposta &&
      r.resposta !== undefined &&
      !r.resposta.recusou &&
      r.resposta.afirmacoes.some(
        (a) =>
          a.aceita &&
          a.fontes_citadas.some((c) =>
            r.posicoes_esperados.some((x) => x.slug === c.slug && x.ref === c.ref),
          ),
      ),
  );
  return candidatas
    .map((r) => ({ id: r.id, chave: sha256(`${e.execucao_id}:${r.id}`) }))
    .sort((a, b) => (a.chave < b.chave ? -1 : a.chave > b.chave ? 1 : 0))
    .slice(0, TAMANHO_DA_AMOSTRA)
    .map((x) => x.id);
}

// ───────────────────────────────────────── caminhos privados ─────────────────────────────────────────

function temElo(absoluto: string): boolean {
  let atual: string = path.sep;
  for (const parte of absoluto.split(path.sep).filter((p) => p !== "")) {
    atual = path.join(atual, parte);
    try {
      if (lstatSync(atual).isSymbolicLink()) return true;
    } catch {
      return false;
    }
  }
  return false;
}

function dentroDeRepositorio(absoluto: string): boolean {
  let pasta = path.dirname(absoluto);
  for (;;) {
    if (existsSync(path.join(pasta, ".git"))) return true;
    const pai = path.dirname(pasta);
    if (pai === pasta) return false;
    pasta = pai;
  }
}

/** Regra de recusa do destino privado (nunca o caminho), ou `null` se serve. `repositorio`: recusa também dentro de repositório git. */
function recusaDoDestino(destino: string, raiz: string, repositorio: boolean): string | null {
  if (!path.isAbsolute(destino)) return "caminho-relativo";
  if (destino.split(/[\\/]/u).includes("..")) return "caminho-com-ponto-ponto";
  const abs = path.resolve(destino);
  if (saidaDentroDoProduto(abs, raiz) || saidaDentroDoProduto(abs, RAIZ_DO_PRODUTO))
    return "dentro-do-produto";
  if (temElo(abs)) return "elo-simbolico";
  if (repositorio && dentroDeRepositorio(abs)) return "dentro-de-repositorio";
  try {
    lstatSync(abs);
    return "arquivo-existente";
  } catch {
    return null;
  }
}

/** Grava arquivo NOVO 0600: temporário `wx` e `link` (nunca sobrescreve). */
function gravarNovo(destino: string, conteudo: string): void {
  mkdirSync(path.dirname(destino), { recursive: true, mode: 0o700 });
  if (temElo(path.dirname(destino))) throw new Error("elo");
  const parcial = `${destino}.${sha256(`${Date.now()}${Math.random()}`).slice(0, 12)}.parcial`;
  const fd = openSync(parcial, "wx", 0o600);
  try {
    writeSync(fd, conteudo);
  } finally {
    closeSync(fd);
  }
  try {
    linkSync(parcial, destino);
  } finally {
    unlinkSync(parcial);
  }
}

// ───────────────────────────────────────── preparar ─────────────────────────────────────────

export type OpcoesDePreparar = {
  execucao: string;
  /** O arquivo de perguntas (privado): só o texto da pergunta da amostra é lido dele. */
  perguntas: string;
  /** O arquivo privado de respostas (plano 04-36). */
  respostas: string;
  /** Destino NOVO do briefing: fora do produto e de qualquer repositório. */
  briefing: string;
  raizDoProduto?: string;
};

type LinhaDeResposta = {
  id: string;
  afirmacoes?: { texto: string; citacoes: { n: number; texto: string }[] }[];
};

export function preparar(op: OpcoesDePreparar): Saida {
  const raiz = op.raizDoProduto ?? RAIZ_DO_PRODUTO;
  const alvo = recusaDoDestino(op.briefing, raiz, true);
  if (alvo !== null) return recusa(`briefing: ${alvo}`);
  const lida = lerExecucaoPrivada(op.execucao);
  if (!lida.ok) return recusa(lida.regra);
  const e = lida.execucao;
  if (e.motor === "lexical") return recusa("motor-sem-resposta");
  if (e.respostas_sha256 === undefined) return recusa("execucao-sem-respostas");
  const amostra = escolherAmostra(e);
  if (amostra.length === 0) return recusa("amostra-vazia");

  let bytesPerguntas: Buffer;
  let bytesRespostas: Buffer;
  try {
    bytesPerguntas = readFileSync(op.perguntas);
    bytesRespostas = readFileSync(op.respostas);
  } catch {
    return recusa("entrada-ilegivel");
  }
  if (sha256(bytesPerguntas) !== e.perguntas_sha256)
    return recusa("perguntas-diferentes-da-execucao");
  if (sha256(bytesRespostas) !== e.respostas_sha256)
    return recusa("respostas-diferentes-da-execucao");
  const perguntas = carregarPerguntas(bytesPerguntas.toString("utf8"));
  if (!perguntas.ok) return recusa("perguntas-fora-do-contrato");
  const textoDa = new Map(perguntas.perguntas.map((p) => [p.id, p.pergunta]));

  const respostas = new Map<string, LinhaDeResposta>();
  for (const linha of bytesRespostas.toString("utf8").split("\n")) {
    if (linha.trim() === "") continue;
    try {
      const j = JSON.parse(linha) as Record<string, unknown>;
      if (typeof j.id === "string") respostas.set(j.id, j as unknown as LinhaDeResposta);
    } catch {
      return recusa("respostas-ilegiveis");
    }
  }

  const blocos: string[] = [];
  for (const id of amostra) {
    const r = respostas.get(id);
    const afirmacoes = r?.afirmacoes;
    const pergunta = textoDa.get(id);
    if (afirmacoes === undefined || afirmacoes.length === 0 || pergunta === undefined)
      return recusa("resposta-ausente-no-arquivo");
    blocos.push(
      [
        `## ${id}`,
        "",
        "Pergunta:",
        pergunta,
        "",
        "Resposta exibida:",
        ...afirmacoes.map((a) => `- ${a.texto}`),
        "",
        "Citações exibidas:",
        ...afirmacoes.flatMap((a) => (a.citacoes ?? []).map((c) => `- [${c.n}] ${c.texto}`)),
        "",
      ].join("\n"),
    );
  }
  const cabecalho = [
    "# Auditoria da amostra de respostas do Assistente",
    "",
    "DADO PRIVADO: não copie este texto para repositório, log ou relatório.",
    "",
    "Para cada id abaixo, julgue a resposta exibida contra a pergunta e as Citações exibidas.",
    "Diga CORRETA somente se a resposta responde à pergunta sem afirmar nada que as Citações não sustentem.",
    "Na dúvida, INCORRETA.",
    "",
    "Formato FIXO do relatório (o veredito é lido dele, nunca de outro lugar): uma linha `REVISOR: <seu nome>` e uma linha por id,",
    "exatamente `VEREDITO <id>: CORRETA` ou `VEREDITO <id>: INCORRETA`.",
    "",
  ].join("\n");
  try {
    gravarNovo(op.briefing, `${cabecalho}\n${blocos.join("\n")}`);
  } catch {
    return { codigo: 1, linhas: ["FALHA: o briefing não pôde ser gravado (detalhe omitido)"] };
  }
  return { codigo: 0, linhas: [`OK: briefing gravado (${amostra.length} respostas na amostra)`] };
}

// ───────────────────────────────────────── a auditoria ─────────────────────────────────────────

const SLUG = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const hex64 = z.string().regex(/^[0-9a-f]{64}$/);
const esquemaDaAuditoria = z.strictObject({
  versao: z.literal(1),
  execucao_id: z.string().min(1),
  execucao_sha256: hex64,
  semente: z.string().min(1),
  revisor: z.string().regex(/^[A-Za-z0-9._ -]{1,80}$/),
  familia_do_revisor: z.string().min(1),
  relatorio_sha256: hex64,
  vereditos: z
    .array(
      z.strictObject({ id: z.string().regex(SLUG), veredito: z.enum(["CORRETA", "INCORRETA"]) }),
    )
    .min(1),
});
export type Auditoria = z.infer<typeof esquemaDaAuditoria>;

export function lerAuditoria(conteudo: string): { ok: true; auditoria: Auditoria } | { ok: false } {
  let json: unknown;
  try {
    json = JSON.parse(conteudo);
  } catch {
    return { ok: false };
  }
  const r = esquemaDaAuditoria.safeParse(json);
  return r.success ? { ok: true, auditoria: r.data } : { ok: false };
}

/** O relatório existe, é arquivo comum e não está vazio (`test -s`); devolve o texto e o hash dos MESMOS bytes lidos. */
export function lerRelatorio(caminho: string): { texto: string; sha256: string } | null {
  try {
    const st = statSync(caminho);
    if (!st.isFile() || st.size === 0) return null;
    const bytes = readFileSync(caminho);
    return { texto: bytes.toString("utf8"), sha256: sha256(bytes) };
  } catch {
    return null;
  }
}

const LINHA_DE_REVISOR = /^[\s>*-]*REVISOR: ([A-Za-z0-9._ -]{1,80}?)[\s*]*$/;
const LINHA_DE_VEREDITO = /^[\s>*-]*VEREDITO ([^\s:]+): (CORRETA|INCORRETA)[\s*]*$/;

export type DoRelatorio =
  | { ok: true; revisor: string; vereditos: Map<string, "CORRETA" | "INCORRETA"> }
  | { ok: false; regra: string };

/**
 * O revisor e os vereditos, extraídos do TEXTO do relatório pelo formato fixo do briefing. Recusa por regra nomeada: sem `REVISOR:`,
 * revisores contraditórios, nenhuma linha de veredito, id repetido (inclusive contraditório), id fora da amostra, id da amostra sem veredito.
 */
export function extrairDoRelatorio(texto: string, amostra: readonly string[]): DoRelatorio {
  const revisores = new Set<string>();
  const vereditos = new Map<string, "CORRETA" | "INCORRETA">();
  let linhasDeVeredito = 0;
  for (const linha of texto.split("\n")) {
    const r = LINHA_DE_REVISOR.exec(linha);
    if (r !== null) {
      revisores.add((r[1] as string).trim());
      continue;
    }
    const v = LINHA_DE_VEREDITO.exec(linha);
    if (v === null) continue;
    linhasDeVeredito += 1;
    const id = v[1] as string;
    if (vereditos.has(id)) return { ok: false, regra: "id-repetido" };
    if (!amostra.includes(id)) return { ok: false, regra: "id-fora-da-amostra" };
    vereditos.set(id, v[2] as "CORRETA" | "INCORRETA");
  }
  if (revisores.size === 0) return { ok: false, regra: "relatorio-sem-revisor" };
  if (revisores.size > 1) return { ok: false, regra: "revisor-contraditorio" };
  if (linhasDeVeredito === 0) return { ok: false, regra: "relatorio-sem-veredito" };
  if (amostra.some((id) => !vereditos.has(id))) return { ok: false, regra: "id-sem-veredito" };
  return { ok: true, revisor: [...revisores][0] as string, vereditos };
}

// ───────────────────────────────────────── registrar ─────────────────────────────────────────

export type OpcoesDeRegistrar = {
  execucao: string;
  /** O relatório do revisor, em disco e não vazio: a ÚNICA fonte do revisor e dos vereditos. */
  relatorio: string;
  /** Conferência opcional (nunca fonte): arquivo `<id> CORRETA|INCORRETA` que tem de ser IGUAL ao veredito do relatório. */
  vereditos?: string;
  /** Conferência opcional (nunca fonte): o nome do revisor tem de ser IGUAL ao declarado no relatório. */
  revisor?: string;
  /** Pasta (fora do produto) onde nasce `auditoria-<execução>.json`. */
  saida: string;
  raizDoProduto?: string;
};

export function registrar(op: OpcoesDeRegistrar): Saida {
  const raiz = op.raizDoProduto ?? RAIZ_DO_PRODUTO;
  if (!path.isAbsolute(op.saida)) return recusa("saida: caminho-relativo");
  if (saidaDentroDoProduto(path.resolve(op.saida), raiz)) return recusa("saida: dentro-do-produto");
  if (saidaDentroDoProduto(path.resolve(op.relatorio), raiz))
    return recusa("relatorio: dentro-do-produto");
  const lida = lerExecucaoPrivada(op.execucao);
  if (!lida.ok) return recusa(lida.regra);
  const e = lida.execucao;
  const amostra = escolherAmostra(e);
  if (amostra.length === 0) return recusa("amostra-vazia");
  const relatorio = lerRelatorio(op.relatorio);
  if (relatorio === null) return recusa("relatorio-ausente-ou-vazio");
  const extraido = extrairDoRelatorio(relatorio.texto, amostra);
  if (!extraido.ok) return recusa(extraido.regra);
  const familia = familiaDoRevisor(extraido.revisor);
  if (familia === null) return recusa("revisor-de-familia-desconhecida");
  if (familia === AUTOR_FAMILIA) return recusa("revisor-da-familia-do-autor");
  if (op.revisor !== undefined && op.revisor !== extraido.revisor)
    return recusa("revisor-diverge-do-relatorio");
  const hashRelatorio = relatorio.sha256;
  const vereditos = extraido.vereditos;

  if (op.vereditos !== undefined) {
    let texto: string;
    try {
      texto = readFileSync(op.vereditos, "utf8");
    } catch {
      return recusa("veredito-ilegivel");
    }
    const conferidos = new Map<string, string>();
    for (const l of texto.split("\n").filter((x) => x.trim() !== "")) {
      const m = /^(\S+) (CORRETA|INCORRETA)$/.exec(l.trim());
      if (m === null || conferidos.has(m[1] as string)) return recusa("veredito-ilegivel");
      conferidos.set(m[1] as string, m[2] as string);
    }
    if (
      conferidos.size !== vereditos.size ||
      [...vereditos].some(([id, v]) => conferidos.get(id) !== v)
    )
      return recusa("vereditos-divergem-do-relatorio");
  }

  const auditoria: Auditoria = {
    versao: 1,
    execucao_id: e.execucao_id,
    execucao_sha256: lida.sha256,
    semente: e.execucao_id,
    revisor: extraido.revisor,
    familia_do_revisor: familia,
    relatorio_sha256: hashRelatorio,
    vereditos: amostra.map((id) => ({
      id,
      veredito: vereditos.get(id) as "CORRETA" | "INCORRETA",
    })),
  };
  const destino = path.join(op.saida, `auditoria-${e.execucao_id}.json`);
  const alvo = recusaDoDestino(destino, raiz, false);
  if (alvo !== null) return recusa(`auditoria: ${alvo}`);
  try {
    gravarNovo(destino, `${JSON.stringify(auditoria, null, 2)}\n`);
  } catch {
    rmSync(`${destino}.parcial`, { force: true });
    return { codigo: 1, linhas: ["FALHA: a auditoria não pôde ser gravada (detalhe omitido)"] };
  }
  return {
    codigo: 0,
    linhas: [`OK: auditoria gravada (${amostra.length} ids; revisor de família ${familia})`],
  };
}

// ───────────────────────────────────────── linha de comando ─────────────────────────────────────────

const USO =
  "uso: auditar preparar --execucao <json> --perguntas <yaml> --respostas <jsonl> --briefing <novo.md>\n" +
  "     auditar registrar --execucao <json> --relatorio <md> --saida <pasta> [--vereditos <txt>] [--revisor <nome>]";

function opcoes(args: readonly string[]): Record<string, string> | null {
  const r: Record<string, string> = {};
  for (let i = 0; i < args.length; i += 2) {
    const k = args[i];
    const v = args[i + 1];
    if (k === undefined || !k.startsWith("--") || v === undefined) return null;
    r[k.slice(2)] = v;
  }
  return r;
}

export async function main(argumentos: readonly string[]): Promise<number> {
  const [cmd, ...resto] = argumentos;
  const o = opcoes(resto);
  let saida: Saida;
  if (o === null) saida = { codigo: 2, linhas: [USO] };
  else if (cmd === "preparar" && o.execucao && o.perguntas && o.respostas && o.briefing)
    saida = preparar({
      execucao: o.execucao,
      perguntas: o.perguntas,
      respostas: o.respostas,
      briefing: o.briefing,
    });
  else if (cmd === "registrar" && o.execucao && o.relatorio && o.saida)
    saida = registrar({
      execucao: o.execucao,
      relatorio: o.relatorio,
      saida: o.saida,
      ...(o.vereditos ? { vereditos: o.vereditos } : {}),
      ...(o.revisor ? { revisor: o.revisor } : {}),
    });
  else saida = { codigo: 2, linhas: [USO] };
  for (const l of saida.linhas) console.log(l);
  return saida.codigo;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const sair = (codigo: number) => process.exit(codigo);
  blindarSaidaDoProcesso(sair);
  rodarComando(() => main(process.argv.slice(2)), { sair });
}
