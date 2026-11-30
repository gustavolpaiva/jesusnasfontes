import type { AfirmacaoDoModelo, Trecho } from "./validador-citacao";

// Segunda porta do validador de Citação (D-25). A verificação léxica não vê sentido: uma afirmação pode usar as
// palavras do trecho e dizer o contrário. A Fase 4 pluga aqui um modelo que responde se o trecho sustenta a afirmação.
// Nesta fase NÃO existe implementação com modelo: só esta interface e a versão simulada, que nunca confirma.
//
// Contrato: `true` é a única resposta que mantém a afirmação. `false`, "incerto", erro e qualquer outro valor a
// descartam (na dúvida, descarta).

export interface VerificadorSemantico {
  sustenta(afirmacao: AfirmacaoDoModelo, trecho: Trecho): Promise<boolean | "incerto">;
}

/** Versão simulada: sempre "incerto", ou seja, descarta tudo o que passar do filtro léxico. Sem rede, sem modelo. */
export function criarVerificadorSimulado(): VerificadorSemantico {
  return {
    async sustenta(): Promise<"incerto"> {
      return "incerto";
    },
  };
}
