import type { EntradaDeSuperficie } from "./carregar";

// Ferramentas de linha de comando do Assistente que importam o módulo (plano 03-66, T3.5, ASST-12): o arnês de avaliação roda a base
// lexical do plano 62 e o `avaliar` lê o tipo de veredito do validador. Rodam por `tsx` na máquina do operador, fora do build do
// Estudante. Plano novo de ferramenta que importe o módulo cria o SEU `04-NN.ts` com a razão; este arquivo não cresce.
const fase3: EntradaDeSuperficie[] = [
  {
    arquivo: "scripts/assistente/arnes.ts",
    razao: "arnês de avaliação: motor lexical sobre a recuperação e a expansão do plano 62",
  },
  {
    arquivo: "scripts/assistente/avaliar.ts",
    razao: "as quatro métricas: lê o tipo do veredito do validador de Citação (só tipo)",
  },
];

export default fase3;
