import type { EntradaDeSuperficie } from "./carregar";

// Os componentes de estado do Assistente (plano 04-18a; ASST-04, ASST-06, ASST-07, ASST-09, ASST-10): o arquivo novo que importa os
// textos, a hora de Brasília e os provisórios do dono reexportados por textos.ts, e o componente da resposta, que JÁ estava na
// lista do 04-13b e só foi reescrito para trocar o aviso neutro pelo switch exaustivo — a contagem de linhas com "Assistente" dele
// continua declarada lá. O `texto` abaixo é o número FIXO de linhas com a palavra "Assistente" no arquivo novo.
const entradas: EntradaDeSuperficie[] = [
  {
    arquivo: "src/components/assistente/estados-do-assistente.tsx",
    razao:
      "um componente de apresentação por estado do contrato: importa os textos, a hora de Brasília e os provisórios do dono reexportados por textos.ts; só texto React, sem ação e sem rede",
    texto: 4,
  },
];

export default entradas;
