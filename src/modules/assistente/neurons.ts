// Tabela versionada de neurons do Assistente (plano 04-08, ASST-10, AD-11).
//
// A Cloudflare limita em neurons por dia; o livro de cota reserva `unidadesEstimadas` ANTES da
// chamada. Preços da página Cloudflare de 18/11/2026 (`VERSAO_DA_TABELA`). A tabela e a página
// mudam sem aviso: o plano 04-40 (SP-13) confere com o `usage` real, e preço e catálogo se
// releem no dia de ligar. Nenhuma leitura de ambiente, nenhuma rede. Modelo sem linha lança:
// um motor configurado sem preço não funciona em silêncio (pesquisa, ajuste 6).
//
// `qwen3-30b-a3b-fp8` NÃO entra: a página do modelo diz "Deprecated 11/20/2026"; a ausência é
// de propósito.

/** Data da página de preços da Cloudflare de onde veio esta tabela. */
export const VERSAO_DA_TABELA = "2026-11-18";

/**
 * Estimativa conservadora para o português do prompt (caracteres por token).
 * Corrigir pela medição SP-13; até lá o erro cai para o lado do custo.
 */
export const CARACTERES_POR_TOKEN_NA_ESTIMATIVA = 3;

export type LinhaDeNeurons = {
  readonly entradaPorMilhao: number;
  readonly saidaPorMilhao: number;
};

function linha(entradaPorMilhao: number, saidaPorMilhao: number): LinhaDeNeurons {
  return Object.freeze({ entradaPorMilhao, saidaPorMilhao });
}

export const TABELA_DE_NEURONS: Readonly<Record<string, LinhaDeNeurons>> = Object.freeze({
  "@cf/zai-org/glm-4.7-flash": linha(5500, 36400),
  "@cf/google/gemma-4-26b-a4b-it": linha(9091, 27273),
  "@cf/mistralai/mistral-small-3.1-24b-instruct": linha(31876, 50488),
  "@cf/openai/gpt-oss-20b": linha(18182, 27273),
  "@cf/baai/bge-m3": linha(1075, 0),
});

/** Motor configurado sem linha na tabela: falha alta, nunca em silêncio. */
export class ModeloSemPrecoError extends Error {
  constructor() {
    super("modelo sem preço na tabela de neurons");
    this.name = "ModeloSemPrecoError";
  }
}

function inteiroNaoNegativo(n: number): boolean {
  return Number.isInteger(n) && n >= 0;
}

function exigirTokens(tokensDeEntrada: number, tokensDeSaida: number): void {
  if (!inteiroNaoNegativo(tokensDeEntrada) || !inteiroNaoNegativo(tokensDeSaida)) {
    throw new Error("tokens de entrada e de saída têm de ser inteiros finitos ≥ 0");
  }
}

export function neuronsDe(modelo: string, tokensDeEntrada: number, tokensDeSaida: number): number {
  exigirTokens(tokensDeEntrada, tokensDeSaida);
  const precos = Object.hasOwn(TABELA_DE_NEURONS, modelo) ? TABELA_DE_NEURONS[modelo] : undefined;
  if (precos === undefined) throw new ModeloSemPrecoError();
  const bruto =
    (tokensDeEntrada * precos.entradaPorMilhao + tokensDeSaida * precos.saidaPorMilhao) / 1_000_000;
  return Math.ceil(bruto);
}

export function estimarUnidades(pedido: {
  modelo: string;
  caracteresDeEntrada: number;
  maxTokens: number;
}): number {
  if (!inteiroNaoNegativo(pedido.caracteresDeEntrada) || !inteiroNaoNegativo(pedido.maxTokens)) {
    throw new Error("caracteres de entrada e maxTokens têm de ser inteiros finitos ≥ 0");
  }
  const tokensDeEntrada = Math.ceil(
    pedido.caracteresDeEntrada / CARACTERES_POR_TOKEN_NA_ESTIMATIVA,
  );
  return Math.max(1, neuronsDe(pedido.modelo, tokensDeEntrada, pedido.maxTokens));
}
