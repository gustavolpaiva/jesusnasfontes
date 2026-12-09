import type { ProvisorioDoDono } from "@/modules/retornos/textos";
import { LIMITES_DO_CADASTRO } from "./campos";

// Textos do cadastro aberto (D6-04, AD6-15, AD6-36). PROVISÓRIOS e marcados no nome; nenhuma marca na tela. Entram em
// PROVISORIOS_DO_DONO para o handoff (a revisão jurídica é do dono; a chave `texto_juridico_liberado` impede abrir antes).

/** Texto do `/cadastro`, só visível com a chave aberta. Não toca `aviso.ts` nem `VERSAO_AVISO` (regra 20). */
export const TEXTO_DO_CADASTRO_ABERTO_PROVISORIO =
  "Crie uma conta para usar o Jesus nas Fontes. Enviaremos um link para o seu e-mail. Toda conta nova fica em análise até um Admin aprovar.";

/**
 * A resposta ÚNICA ao visitante (AD6-24): a mesma para e-mail novo, já cadastrado, recusado, teto estourado, fila cheia e chave
 * fechada. Nunca diz o que aconteceu de fato: nenhuma palavra que varie com o estado da conta ou dos tetos.
 */
export const MENSAGEM_UNICA_DO_CADASTRO_PROVISORIA =
  "Se o cadastro estiver disponível, enviamos um link para este endereço.";

export const PROVISORIOS_DO_DONO: readonly ProvisorioDoDono[] = [
  {
    constante: "TEXTO_DO_CADASTRO_ABERTO_PROVISORIO",
    itemDoDono: 2,
    tipo: "texto",
    valor: TEXTO_DO_CADASTRO_ABERTO_PROVISORIO,
  },
  {
    constante: "MENSAGEM_UNICA_DO_CADASTRO_PROVISORIA",
    itemDoDono: 2,
    tipo: "texto",
    valor: MENSAGEM_UNICA_DO_CADASTRO_PROVISORIA,
  },
  {
    constante: "LIMITES_DO_CADASTRO.contasPorDia",
    itemDoDono: 2,
    tipo: "parametro",
    valor: LIMITES_DO_CADASTRO.contasPorDia,
  },
];
