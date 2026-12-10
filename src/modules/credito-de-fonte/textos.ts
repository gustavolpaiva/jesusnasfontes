// Textos do crédito opcional a quem propôs a Fonte (pedido do dono, 10/12/2026). Constantes puras, sem JSX. O NOME que a pessoa escolheu é
// dado pessoal e texto de terceiro: nenhuma mensagem o repete e ele só entra na tela como texto React.

/** A linha da página pública da ficha. Sem crédito pedido (ou crédito retirado): "um estudante", nunca o e-mail nem o nome da conta. */
export function linhaDeCredito(nome: string | null): string {
  return nome === null
    ? "Fonte proposta por um estudante do Jesus nas Fontes"
    : `Fonte proposta por ${nome}`;
}

/** Tela de envio da Proposta: a caixa e o campo do nome. */
export const CREDITO_NA_PROPOSTA = {
  caixa: "Quero ser creditado(a) no Acervo",
  ajudaDaCaixa:
    "Se a Fonte for aprovada e a ficha entrar no Acervo, a página mostra “Fonte proposta por” e o nome que você escolher abaixo. Sem a caixa marcada, aparece só “um estudante do Jesus nas Fontes”. O seu e-mail nunca aparece. Você pode retirar o crédito depois, em Conta.",
  rotuloDoNome: "Nome para o crédito",
  ajudaDoNome: "Pode ser um apelido. De 2 a 60 caracteres, sem e-mail nem endereço de internet.",
} as const;

/** Conta: o bloco de quem tem crédito pedido. */
export const CREDITO_NA_CONTA = {
  titulo: "Crédito nas Fontes",
  frase:
    "Estas são as Propostas em que você pediu para ser creditado(a) no Acervo. Retirar o crédito deixa a Proposta anônima: a página passa a mostrar “um estudante do Jesus nas Fontes”.",
  retirar: "Retirar o crédito",
  maisCreditos: "Mostrar mais",
  retirado: "Feito. O crédito foi retirado; a Proposta ficou anônima.",
  falha: "Erro. Não foi possível retirar o crédito agora. Tente de novo em instantes.",
  nenhum: "Você não pediu crédito em nenhuma Proposta.",
  situacao: {
    pendente: "Aguardando decisão",
    aprovada: "Aprovada",
    recusada: "Recusada",
  },
} as const;

/** Admin: a linha do crédito pedido na fila de Propostas e o botão de remover. */
export const CREDITO_NO_ADMIN = {
  rotulo: "Crédito pedido",
  anonimo: "Nenhum (anônimo)",
  remover: "Remover o crédito pedido",
  removido: "Feito. O crédito pedido foi removido; a Fonte segue como estava.",
  falha: "Erro. Não foi possível remover o crédito agora. Nada foi alterado.",
  ajuda:
    "Se o nome for inadequado, remova só o crédito: a Proposta continua valendo e a ficha mostra “um estudante”.",
} as const;

/** Admin: o bloco de origem na página da ficha. */
export const ORIGEM_NA_FICHA = {
  titulo: "Origem da ficha",
  frase:
    "Se esta ficha nasceu de uma Proposta aprovada, ligue a tarefa de origem: a página pública passa a mostrar quem propôs a Fonte, só se a pessoa pediu crédito.",
  ligada: "Ligada à tarefa",
  semNome: "Sem crédito pedido (aparece “um estudante do Jesus nas Fontes”).",
  comNome: "Crédito pedido",
  escolha: "Tarefa de origem",
  nenhuma: "Nenhuma tarefa de Proposta aprovada espera ficha.",
  maisTarefas: "Mostrar tarefas mais antigas",
  ligar: "Ligar a tarefa",
  feito: "Feito. A tarefa foi ligada a esta ficha.",
  jaLigada: "Atenção. Esta tarefa, ou esta ficha, já tem ligação. Recarregue a página.",
  falha: "Erro. Não foi possível ligar agora. Nada foi alterado.",
} as const;
