// Consolidação por concordância de dois modelos (plano 03-21, MAPA-05, D-14/D-15): monta
// data/mapa-ia/temas.json a partir das saídas validadas de DOIS modelos de famílias diferentes. Um
// Tema é `concordam` quando os dois o propuseram na mesma seção (posições guardadas); o que só um
// propôs é `discordam` (quem propôs é guardado) e vai para a fila do Admin sem aparecer ao
// Estudante. Seção sem saída de um dos dois é LISTADA e fica sem Tema. Saída determinística (bytes
// iguais em duas execuções). O modo endurecido (topN, uso do plano 23) só mantém como `concordam` o
// Tema nas primeiras posições de AMBOS; o rebaixado vira `discordam`. O campo de estado é SÓ
// `concordam` ou `discordam`: nenhum rótulo de verificação humana no arquivo.
//
// STUB do RED (TDD): assinaturas finais, corpos vazios — os testes falham nas asserções alvo. A
// implementação e o CLI (--consolidar <pastaA> <pastaB> [--endurecido]) vêm no commit feat(03-21).

import type { SaidaDeModelo } from "./temas-lote";

export type ItemConcordam = {
  secao: string;
  tema: string;
  estado: "concordam";
  /** Posição do Tema na saída de cada modelo (0 = primeira). */
  posicoes: Record<string, number>;
};

export type ItemDiscordam = {
  secao: string;
  tema: string;
  estado: "discordam";
  /** Modelos que propuseram o Tema (um só, na discordância comum; os dois, no rebaixado do modo endurecido). */
  proposto_por: string[];
};

export type ItemConciliado = ItemConcordam | ItemDiscordam;

export type SecaoSemSaida = { secao: string; modelo: string };

export type Totais = {
  secoes: number;
  itens: number;
  concordam: number;
  discordam: number;
  secoes_sem_saida: number;
};

export type Consolidacao = {
  vocabulario_sha256: string;
  modelos: [string, string];
  modo: "completo" | "endurecido";
  /** Presente só no modo endurecido. */
  top_n?: number;
  itens: ItemConciliado[];
  secoes_sem_saida: SecaoSemSaida[];
  totais: Totais;
};

export type OpcoesConsolidacao = {
  /** sha256 do vocabulário fechado (o arquivo data/mapa-ia/temas-vocabulario.yaml). */
  vocabularioSha256: string;
  /** Corte endurecido: só concordam o Tema nas primeiras `topN` posições de AMBOS (plano 23). */
  endurecido?: { topN: number };
};

// STUB — ver cabeçalho.
export function consolidar(
  saidasA: readonly SaidaDeModelo[],
  saidasB: readonly SaidaDeModelo[],
  opcoes: OpcoesConsolidacao,
): Consolidacao {
  void saidasA;
  void saidasB;
  void opcoes;
  return {
    vocabulario_sha256: "",
    modelos: ["", ""],
    modo: "completo",
    itens: [],
    secoes_sem_saida: [],
    totais: { secoes: 0, itens: 0, concordam: 0, discordam: 0, secoes_sem_saida: 0 },
  };
}

// STUB — ver cabeçalho.
export function serializar(consolidacao: Consolidacao): string {
  void consolidacao;
  return "";
}
