/**
 * PENDENTE-REVISAO-JURIDICA (pedido do dono, 10/12/2026): a frase do crédito público opcional a quem propôs uma Fonte. NÃO está em
 * `secoesDoAviso()` e NÃO é lida por nenhuma tela: o consentimento grava o `texto_hash` do aviso (`hashDoAviso`), então publicar esta frase
 * muda o texto, exige subir `VERSAO_AVISO` e acrescentar a mudança em `MUDANCAS_DO_AVISO`, e faz TODA pessoa consentir de novo. O dono decide o
 * texto (e a hora) antes. Para publicar: acrescentar como parágrafo da seção "guardamos" (ou "direitos") em `aviso.ts`, subir a versão e a data.
 *
 * Vive em arquivo PRÓPRIO de propósito: `aviso.ts` tem o sha256 fixado por `tests/integration/cadastro-aberto/sem-dado-novo.test.ts` (regra 20),
 * e uma constante pendente ali mudaria o arquivo sem mudar o texto publicado.
 */
export const FRASE_DO_CREDITO_PENDENTE_REVISAO_JURIDICA =
  "Se você marcar a opção de crédito ao propor uma Fonte, o nome que você escolher aparece publicamente na página da obra, como quem a propôs, depois que a Fonte for aprovada. Isso só acontece por escolha sua: sem a marca, a página diz apenas que um estudante propôs. Seu e-mail nunca aparece. Você pode retirar o crédito a qualquer momento, em Conta, e apagar a conta também retira o seu nome.";
