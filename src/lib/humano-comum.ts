// O que a verificação de humano (`humano.ts`) tem de comum com os formulários, que rodam no navegador: os nomes dos dois campos e o texto da
// recusa. Fica sem dependência de servidor (`humano.ts` importa `node:crypto` e o segredo) para o navegador poder importá-lo.

/** Nome do campo-armadilha: nome que robô de formulário costuma preencher; a pessoa nunca o vê. */
export const CAMPO_DA_ARMADILHA = "website";
/** Nome do campo oculto com a ficha de tempo. */
export const CAMPO_DA_FICHA = "ficha_de_tempo";

/** O MESMO texto para qualquer teste que falhou: nunca diz qual foi (nem à pessoa, nem ao robô). */
export const RECUSA_DE_HUMANO =
  "Não conseguimos confirmar o envio. Espere alguns segundos e tente de novo.";
