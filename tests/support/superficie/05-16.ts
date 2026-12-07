import type { EntradaDeSuperficie } from "./carregar";

// A fila de Propostas do Admin (plano 05-16; PROP-05): o texto "Pela oferta do Assistente" é o rótulo de origem da Proposta, vindo do
// UI-SPEC da fase 5. O arquivo NÃO importa `src/modules/assistente`; só escreve a palavra, por isso a entrada traz `texto`: o número
// FIXO de linhas com "Assistente" nele (hoje 1, a do rótulo). Mudou a contagem, a entrada muda no mesmo commit.
const entradas: EntradaDeSuperficie[] = [
  {
    arquivo: "src/app/(admin)/admin/acervo/propostas/lista-de-propostas.tsx",
    razao:
      "fila do Admin, só leitura: o rótulo de origem 'Pela oferta do Assistente' é texto de tela fixo; sem importar o módulo do Assistente, sem ação e sem rede",
    texto: 1,
  },
];

export default entradas;
