// Stub RED do plano 04-08: exporta os nomes para o teste carregar; a aritmética devolve 0 de propósito.

export const VERSAO_DA_TABELA = "";
export const CARACTERES_POR_TOKEN_NA_ESTIMATIVA = 3;

export const TABELA_DE_NEURONS: Readonly<
  Record<string, { readonly entradaPorMilhao: number; readonly saidaPorMilhao: number }>
> = Object.freeze({});

export class ModeloSemPrecoError extends Error {
  constructor() {
    super("modelo sem preço na tabela de neurons");
    this.name = "ModeloSemPrecoError";
  }
}

export function neuronsDe(
  _modelo: string,
  _tokensDeEntrada: number,
  _tokensDeSaida: number,
): number {
  return 0;
}

export function estimarUnidades(_pedido: {
  modelo: string;
  caracteresDeEntrada: number;
  maxTokens: number;
}): number {
  return 0;
}
