// O rótulo do que foi proposto e revisado por IA e publicado sem conferência humana. UMA definição, importada por
// todo componente que o mostra (a ficha, a Citação da ficha e do Grau, a lista e a busca): o teste de unidade conta
// uma só ocorrência do texto em `src`. A palavra "verificada" é reservada ao Admin humano e nunca entra aqui.

export const ROTULO_REVISADA_POR_IA =
  "Proposto e revisado por IA (dois modelos), não conferido no livro";

/** O que o rótulo não cobre: a edição e as páginas citadas nunca foram abertas por uma pessoa. */
export const AVISO_EDICAO_E_PAGINAS =
  "A edição consultada e as páginas citadas não foram conferidas no livro: use-as para saber onde procurar, não como prova.";

/** Frase do resumo recolhido do Estudo quando alguma Citação é só revisada por IA; traz o rótulo exato. */
export const FRASE_DO_RESUMO_DE_IA = `Neste Estudo, o Grau de certeza e as Citações de algumas frases foram propostos por IA e não foram conferidos no livro (${ROTULO_REVISADA_POR_IA}).`;

/** Texto de Admin (não é o rótulo do Estudante): a ficha ou o Grau já está publicado ao Estudante como revisado por IA. */
export const MARCA_DO_ADMIN_PUBLICADA_POR_IA = "Publicada ao Estudante como revisada por IA";
export const MARCA_DO_ADMIN_GRAU_PUBLICADO_POR_IA =
  "Grau publicado ao Estudante como revisado por IA";

/** Sufixo só para leitor de tela no botão fechado da Citação: o estado precisa ser percebido sem abrir o painel. */
export const SUFIXO_DO_BOTAO_DE_IA = "Proposto por IA, não conferido no livro.";
