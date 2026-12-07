// Situação da Proposta de fonte (PROP-05; AD5-02): DERIVADA da decisão, nunca gravada na Proposta.
// "pendente" é a ausência de decisão (sem linha em admin.decisao_de_proposta_de_fonte); aprovada e recusada
// vêm da decisão, e a situação se calcula de novo a cada leitura. O nome é de propósito diferente do
// EstadoDaProposta do Acervo (proposta de Grau, outro assunto). Função pura: sem banco, sem relógio, sem
// React (o ícone e o desenho do selo são da tela, plano 05-17).

export type SituacaoDaProposta = "pendente" | "aprovada" | "recusada";

export const SITUACOES: readonly SituacaoDaProposta[] = ["pendente", "aprovada", "recusada"];

export const ROTULO_DA_SITUACAO: Record<SituacaoDaProposta, string> = {
  pendente: "Pendente",
  aprovada: "Aprovada",
  recusada: "Recusada",
};

/**
 * A situação de uma Proposta vem só da decisão: `null` é pendente; aprovada e recusada vêm da linha gravada.
 * Valor fora da lista lança erro de texto FIXO, que não repete o valor recebido (nunca uma situação inventada).
 */
export function situacaoDaProposta(decisao: "aprovada" | "recusada" | null): SituacaoDaProposta {
  if (decisao === null) return "pendente";
  if (decisao === "aprovada") return "aprovada";
  if (decisao === "recusada") return "recusada";
  throw new Error("Decisão desconhecida.");
}
