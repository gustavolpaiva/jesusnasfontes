import type { ItemDeNavegacao } from "./navegacao";

// A faixa de navegação (até 1023 px) tem quatro itens para todos: com cinco, a palavra "Caderno" em versalete
// não cabe na coluna de 320 px sem quebrar no meio. A Conta, a tela mais rara, vive só no Menu (e no
// cabeçalho a partir de 1024 px); os destinos de administração também vão para o Menu.
// O Mapa fica ativo também em /passagem e abaixo (a leitura de uma Passagem faz parte do Mapa).
const TRILHAS: ItemDeNavegacao = { href: "/trilhas", rotulo: "Trilhas" };
const ACERVO: ItemDeNavegacao = { href: "/acervo", rotulo: "Acervo" };
const MAPA: ItemDeNavegacao = { href: "/mapa", rotulo: "Mapa", prefixosExtras: ["/passagem"] };
const CADERNO: ItemDeNavegacao = { href: "/caderno", rotulo: "Caderno" };
const CONTA: ItemDeNavegacao = { href: "/conta", rotulo: "Conta" };

export const ITENS_DA_FAIXA: readonly ItemDeNavegacao[] = [TRILHAS, ACERVO, MAPA, CADERNO];

// O Menu (qualquer largura) e o cabeçalho de 1024 px em diante: os quatro da faixa mais a Conta.
export const ITENS_DO_MENU: readonly ItemDeNavegacao[] = [...ITENS_DA_FAIXA, CONTA];

// No cabeçalho (a partir de 1024 px) o Admin ganha um link para a entrada da Administração.
export const ENTRADA_DA_ADMINISTRACAO: ItemDeNavegacao = {
  href: "/admin",
  rotulo: "Administração",
};
