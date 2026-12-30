import { CAMINHO_DO_TEMA, PAGINA_DO_TEMA } from "@/modules/temas/textos";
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
// O Assistente nunca entra na faixa: só no Menu e no cabeçalho de 1024 px em diante, e só com o interruptor ligado (AD-15).
const ASSISTENTE: ItemDeNavegacao = {
  href: "/assistente",
  rotulo: "Assistente",
  prefixosExtras: ["/assistente"],
};

export const ITENS_DA_FAIXA: readonly ItemDeNavegacao[] = [TRILHAS, ACERVO, MAPA, CADERNO];

// O Menu (qualquer largura) e o cabeçalho de 1024 px em diante: os quatro da faixa mais a Conta.
export const ITENS_DO_MENU: readonly ItemDeNavegacao[] = [...ITENS_DA_FAIXA, CONTA];

// Itens que vivem SÓ na folha do Menu, depois dos de `itensDoMenu`, e nunca no cabeçalho de 1024 px: medido no plano da página
// Contribuir, "Contribuir" (133 px) no cabeçalho do Admin quebra os rótulos em duas linhas a 1024 e a 1100 px (sem ele, uma linha
// com 46 px de folga a 1024 px), e com o sétimo item do interruptor ligado quebra também para o Estudante a 1024 px.
export const ITEM_DO_TEMA: ItemDeNavegacao = {
  href: CAMINHO_DO_TEMA,
  rotulo: PAGINA_DO_TEMA.menu,
  prefixosExtras: ["/temas"],
};

export const ITENS_SO_NO_MENU: readonly ItemDeNavegacao[] = [
  ITEM_DO_TEMA,
  { href: "/contribuir", rotulo: "Contribuir" },
];

// Os mesmos itens do Menu, com o Assistente entre o Caderno e a Conta SÓ quando `assistente` é verdadeiro (quem decide é a
// leitura fechada por padrão do interruptor, no servidor). Sem o parâmetro verdadeiro, é exatamente `ITENS_DO_MENU`.
export function itensDoMenu({ assistente }: { assistente: boolean }): readonly ItemDeNavegacao[] {
  return assistente ? [...ITENS_DA_FAIXA, ASSISTENTE, CONTA] : ITENS_DO_MENU;
}

// No cabeçalho (a partir de 1024 px) o Admin ganha um link para a entrada da Administração.
export const ENTRADA_DA_ADMINISTRACAO: ItemDeNavegacao = {
  href: "/admin",
  rotulo: "Administração",
};
