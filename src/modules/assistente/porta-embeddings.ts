// Porta de embeddings do Assistente (plano 04-14, ASST-01, D-37, T-04-34): vetorizar o Acervo e a pergunta pela MESMA Cloudflare
// do chat, por uma porta separada (`porta.ts` só tem `gerar`). Só tipos, regras puras e a versão simulada determinística: nenhuma
// rota importa este módulo (D-01), nada aqui lê o ambiente, toca a rede ou conhece chave.
//
// Contrato do vetor (a busca por similaridade depende dele): exatamente `dimensao` números FINITOS e norma 1. O normalizador é
// NOSSO (a Cloudflare não declara se os vetores vêm normalizados, pesquisa Seção B): vetor nulo ou com número não finito nunca vira
// resultado. `bge-m3` tem 1.024 dimensões; qualquer outra dimensão é falha alta, nunca vetor truncado ou preenchido.

import { createHash } from "node:crypto";
import type { ErroDaPorta, UsoRelatado } from "./porta";

/** Sinal estreito: o serviço recusou a entrada por excesso de tokens/contexto, não por configuração. */
export const MOTIVO_EXCESSO_DE_TOKENS = "excesso_de_tokens" as const;
export type MotivoDeEmbeddings = typeof MOTIVO_EXCESSO_DE_TOKENS;

export type ErroDeEmbeddings = ErroDaPorta & { motivo?: MotivoDeEmbeddings };

export type ResultadoDeEmbutir =
  | { ok: true; valor: ResultadoDeEmbeddings }
  | { ok: false; erro: ErroDeEmbeddings };

export const MAXIMO_DE_TEXTOS_POR_LOTE = 32;
export const DIMENSAO_DO_BGE_M3 = 1024;
// Teto de sanidade da dimensão configurável (`halfvec` vai a 4.000 no pgvector): configuração fora disto é erro nosso.
export const DIMENSAO_MAXIMA = 4096;

export type ResultadoDeEmbeddings = {
  /** Um vetor por texto, NA ORDEM do pedido, cada um com `dimensao` números finitos e norma 1. */
  vetores: number[][];
  uso: UsoRelatado;
  modelo: string;
};

export interface PortaDeEmbeddings {
  readonly id: string;
  readonly modelo: string;
  readonly dimensao: number;
  embutir(textos: readonly string[], sinal: AbortSignal): Promise<ResultadoDeEmbutir>;
}

export function dimensaoValida(dimensao: unknown): dimensao is number {
  return (
    Number.isInteger(dimensao) &&
    (dimensao as number) >= 1 &&
    (dimensao as number) <= DIMENSAO_MAXIMA
  );
}

// 1 a 32 textos, cada um com algum caractere além de espaço. Vazio nunca é vetorizado (o provedor o recusaria e gastaria a chamada).
export function loteBemFormado(textos: unknown): textos is readonly string[] {
  if (!Array.isArray(textos)) return false;
  if (textos.length < 1 || textos.length > MAXIMO_DE_TEXTOS_POR_LOTE) return false;
  return textos.every((t) => typeof t === "string" && t.trim() !== "");
}

// Divide pelo comprimento euclidiano. `null` quando o vetor não serve: vazio, número não finito, norma zero ou norma que estoura.
export function normalizarVetor(vetor: readonly number[]): number[] | null {
  if (vetor.length === 0) return null;
  let soma = 0;
  for (const x of vetor) {
    if (typeof x !== "number" || !Number.isFinite(x)) return null;
    soma += x * x;
  }
  const norma = Math.sqrt(soma);
  if (!Number.isFinite(norma) || norma === 0) return null;
  return vetor.map((x) => x / norma);
}

/** Estimativa de entrada por caracteres/4, a mesma do chat quando o provedor não relata `usage`. */
export function entradaEstimada(textos: readonly string[]): number {
  return Math.ceil(textos.reduce((soma, t) => soma + t.length, 0) / 4);
}

const CODIGOS_TEXTO_DE_EXCESSO = new Set(["context_length_exceeded", "max_tokens_exceeded"]);

function textoCurto(v: unknown): string | null {
  return typeof v === "string" && v.length > 0 && v.length <= 4096 ? v : null;
}

function casaMensagemDeExcesso(mensagem: string): boolean {
  const t = mensagem.toLowerCase();
  // Cota/taxa também citam "tokens"; não são excesso de entrada.
  if (/\b(quota|allocation|rate limit|neurons used)\b/.test(t)) return false;
  if (
    t.includes("context length") ||
    t.includes("context_length") ||
    t.includes("context window")
  ) {
    return true;
  }
  if (t.includes("too many tokens") || t.includes("token limit")) return true;
  if (t.includes("input too long") || t.includes("sequence length")) return true;
  if (t.includes("prompt too long") || t.includes("prompt is too long")) return true;
  if (/\bmax(?:imum)?(?:\s+\w+){0,3}\s+tokens\b/.test(t)) return true;
  if (/exceeds?(?:\s+\w+){0,6}\s+(?:the\s+)?(?:maximum\s+)?(?:context|tokens?\b)/.test(t)) {
    return true;
  }
  return /\btokens?\b/.test(t) && /(?:limit|exceed|too\s+(?:long|many)|maximum)/.test(t);
}

function casaCodigoOuMensagem(codigo: unknown, mensagem: unknown): boolean {
  if (typeof codigo === "string" && CODIGOS_TEXTO_DE_EXCESSO.has(codigo.toLowerCase())) return true;
  const msg = textoCurto(mensagem);
  return msg !== null && casaMensagemDeExcesso(msg);
}

/**
 * O corpo de erro do `/embeddings` é [ASSUMED]: envelope Cloudflare
 * `{ success: false, errors: [{ code, message }] }` (o mesmo do fictício) ou o de OpenAI
 * `{ error: { code, message } }`. Confirmação pendente na primeira medição real (SP-13 / 04-40).
 * Nunca devolve o texto: só boolean.
 */
export function sinalDeExcessoDeTokensNoErro(json: unknown): boolean {
  if (json === null || typeof json !== "object") return false;
  const obj = json as Record<string, unknown>;
  const erros = obj.errors;
  const primeiro = Array.isArray(erros) ? erros[0] : undefined;
  if (primeiro !== null && typeof primeiro === "object") {
    const p = primeiro as Record<string, unknown>;
    if (casaCodigoOuMensagem(p.code, p.message)) return true;
  }
  const erro = obj.error;
  if (erro !== null && typeof erro === "object") {
    const e = erro as Record<string, unknown>;
    if (casaCodigoOuMensagem(e.code, e.message)) return true;
  }
  return false;
}

// Vetor determinístico de `dimensao` componentes para um texto: blocos de 8 inteiros de 32 bits do `sha256` de `bloco:texto`,
// mapeados para (-1, 1) sem nunca dar zero, e normalizados. Puro e sem estado: o mesmo texto dá sempre o mesmo vetor.
function vetorSimulado(texto: string, dimensao: number): number[] | null {
  const bruto: number[] = [];
  for (let bloco = 0; bruto.length < dimensao; bloco++) {
    const digest = createHash("sha256").update(`${bloco}:`).update(texto, "utf8").digest();
    for (let i = 0; i < 8 && bruto.length < dimensao; i++) {
      bruto.push(((digest.readUInt32BE(i * 4) + 0.5) / 4294967296) * 2 - 1);
    }
  }
  return normalizarVetor(bruto);
}

export type EmbeddingsSimulado = PortaDeEmbeddings & {
  /** Quantas vezes `embutir` foi chamado, inclusive as que erraram. */
  chamadas(): number;
};

// Versão simulada para os testes: nunca toca a rede, nunca lê chave. O `uso` é SEMPRE estimado (nunca se apresenta como do provedor).
export function criarEmbeddingsSimulado(config: {
  id: string;
  dimensao: number;
  modelo?: string;
}): EmbeddingsSimulado {
  const modelo = config.modelo ?? "embeddings-simulado";
  let total = 0;
  return {
    id: config.id,
    modelo,
    dimensao: config.dimensao,
    async embutir(textos, sinal) {
      total += 1;
      if (!loteBemFormado(textos) || !dimensaoValida(config.dimensao)) {
        return { ok: false, erro: { classe: "pedido_invalido" } };
      }
      if (sinal.aborted) return { ok: false, erro: { classe: "indisponivel" } };
      const vetores: number[][] = [];
      for (const texto of textos) {
        const vetor = vetorSimulado(texto, config.dimensao);
        if (vetor === null) return { ok: false, erro: { classe: "resposta_invalida" } };
        vetores.push(vetor);
      }
      const entrada = entradaEstimada(textos);
      return {
        ok: true,
        valor: {
          vetores,
          uso: { entrada, saida: null, total: entrada, origem: "estimado" },
          modelo,
        },
      };
    },
    chamadas: () => total,
  };
}
