import type { Limiar } from "./validador-citacao";

// Limiar de produção do validador de Citação (plano 04-11, D-25, ASST-03). É o MESMO valor que o teste do validador fixa
// (`tests/unit/assistente/validador-citacao.test.ts`, constante `LIMIAR_INICIAL`): uma só fonte do número, ata por teste.
//
// O valor é uma PROPOSTA. O plano 04-40 (SP-14) o mede com o motor real ANTES de o critério ser congelado; depois de ver a metade
// reservada do conjunto de avaliação, mudar o limiar é proibido (critério congelado, Armadilha 3). Qualquer mudança de valor entra na
// versão de instruções (plano 04-23b) e muda o teste que o afirma, no mesmo diff.
export const LIMIAR_INICIAL: Limiar = Object.freeze({
  cobertura: 0.75,
  minTokensCitados: 5,
  minTermos: 3,
});
