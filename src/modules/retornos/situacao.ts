// Situação do Retorno do Estudante (RET-01, RET-06; AD6-07): DERIVADA da decisão, nunca gravada no Retorno.
// "pendente" é a ausência de decisão (sem linha em admin.decisao_de_retorno); acatado e recusado vêm da decisão,
// e a situação se calcula de novo a cada leitura. Função pura: sem banco, sem relógio, sem React. Rótulo e ícone
// vivem na tabela ÚNICA SELOS (o nome do ícone lucide, não o componente: o desenho do selo é da tela, planos 06-15
// e 06-14; UI-SPEC Tela 2 — clock, circle-check, circle-x, distinguíveis em escala de cinza).

export type SituacaoDoRetorno = "pendente" | "acatado" | "recusado";

export const SITUACOES: readonly SituacaoDoRetorno[] = ["pendente", "acatado", "recusado"];

/** Selo de situação: rótulo (a palavra sempre visível) e ícone (nome lucide) juntos, numa tabela só (AD6-07). */
export type SeloDaSituacao = { rotulo: string; icone: string };

export const SELOS: Record<SituacaoDoRetorno, SeloDaSituacao> = {
  pendente: { rotulo: "Pendente", icone: "clock" },
  acatado: { rotulo: "Acatado", icone: "circle-check" },
  recusado: { rotulo: "Recusado", icone: "circle-x" },
};

/**
 * A situação de um Retorno vem só da decisão: `null` é pendente; acatado e recusado vêm da linha gravada.
 * Valor fora da lista lança erro de texto FIXO, que não repete o valor recebido (nunca vira pendente em silêncio).
 */
export function situacaoDoRetorno(decisao: "acatado" | "recusado" | null): SituacaoDoRetorno {
  if (decisao === null) return "pendente";
  if (decisao === "acatado") return "acatado";
  if (decisao === "recusado") return "recusado";
  throw new Error("Decisão desconhecida.");
}
