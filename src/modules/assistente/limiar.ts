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

// Limiar de SIMILARIDADE da recuperação (plano 04-26a; usado pela recusa em camadas do plano 04-26b): a distância do topo do braço
// vetorial acima da qual a pergunta é tratada como sem fonte, para poupar a chamada de geração.
//
// NÃO CALIBRADO: nasce `null` (sem limiar) e SÓ o SP-10 (plano 04-41), medido na metade ABERTA do conjunto de avaliação, o define. Mudar o
// valor depois de ver a metade reservada é proibido (critério congelado). Ele entra na configuração de recuperação que alimenta a versão de
// instruções (`versaoDeInstrucoesDoApp`): trocar o valor troca a versão e invalida o atestado do portão, que é o desenho.
export const LIMIAR_DE_SIMILARIDADE: number | null = null;
