import type { EntradaDeSuperficie } from "./carregar";

// O item "Assistente" do Menu condicionado ao interruptor (plano 04-24a; ASST-10, AD-15). `texto` é o número FIXO de linhas que contêm a
// palavra "Assistente" (conferido por contagem, em src/app e src/components).
const entradas: EntradaDeSuperficie[] = [
  {
    arquivo: "src/app/(estudante)/layout.tsx",
    razao:
      "a casca do Estudante: lê o interruptor UMA vez por requisição, no servidor e fechado por padrão (`assistenteLigado`), e passa à casca só a lista de itens do Menu (dado puro); não é componente de cliente",
    texto: 1,
  },
  {
    arquivo: "src/components/shell/itens-da-faixa.ts",
    razao:
      "o item do Assistente (rótulo e rota) que `itensDoMenu({ assistente })` acrescenta ao Menu e ao cabeçalho de 1024 px em diante; a faixa de quatro itens não o recebe; não importa o módulo",
    texto: 3,
  },
];

export default entradas;
