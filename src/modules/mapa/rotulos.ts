// Rótulos de origem e estado da Ligação do Mapa (plano 03-03; MAPA-08, D-04, D-16, D-34, D-36).
// Cada texto mora UMA vez aqui e todo componente importa a constante (o padrão provado na Fase 2 pelo
// rótulo da ficha de IA): o teste de unidade conta uma ocorrência por texto em src e reprova qualquer
// cópia. Nenhum rótulo de IA alega conferência humana que não houve: a palavra reservada ao Admin
// humano nunca entra em rótulo de IA (D-04). Sem React: constantes e funções puras.

// O rótulo da Fonte só revisada por IA é o da Fase 2 (D-25), re-exportado sem cópia do texto.
export { ROTULO_REVISADA_POR_IA } from "@/modules/acervo/rotulo-revisada-por-ia";

/** Primeira parte do par de origem (D-16): a Ligação extraída, com o conjunto de dados no fim. */
export const ROTULO_EXTRAIDA = "Extraída · ";

/** Primeira parte do par de origem (D-04): a Ligação inferida, com o método no fim. */
export const ROTULO_INFERIDA_POR_IA = "Inferida por IA · ";

/** Conjuntos de onde vem uma Ligação extraída (lista fechada do contrato de copy). */
export const CONJUNTOS = {
  openBible: "OpenBible",
  theographic: "Theographic",
  citacaoDoEstudo: "Citação do Estudo",
} as const;

/** Métodos pelos quais um modelo propôs uma Ligação (lista fechada do contrato de copy). */
export const METODOS = {
  /** Tema (D-14): só entra quando os dois modelos convergem. */
  tema: "dois modelos concordaram",
  /** Paralela da harmonia transcrita (D-13). */
  harmonia: "Harmonia de Robertson, 1922",
  /** Nome de Pessoa ou Lugar com forma consagrada (D-36). */
  nome: "nome traduzido",
  /** Grupo de lema grego atrás de uma palavra em português (D-12). */
  grupoGrego: "associação de palavra",
} as const;

/** O que a Ligação carrega para dizer de onde veio (a forma do chip de origem, D-16). */
export type OrigemDaLigacao =
  | { origem: "extraida"; conjunto: string }
  | { origem: "inferida"; metodo: string };

/** O rótulo de origem, primeira parte do par visual: contorno sólido ou tracejado. */
export function rotuloDeOrigem(o: OrigemDaLigacao): string {
  return o.origem === "extraida"
    ? `${ROTULO_EXTRAIDA}${o.conjunto}`
    : `${ROTULO_INFERIDA_POR_IA}${o.metodo}`;
}

// Estado de revisão (D-04, D-06): a segunda parte do par, só em Ligação inferida, sem nome de pessoa.
/** Ninguém revisou o que o modelo propôs. */
export const ROTULO_ESTADO_NAO_REVISADA = "Não revisada por pessoa";
/** O Admin confirmou a Ligação; a data é a da revisão, metadado nosso (MAPA-11, D-08). */
export const rotuloDeEstadoRevisada = (data: string) => `Revisada pelo Admin em ${data}`;
/** O Admin trocou o alvo ou o Tema da Ligação. */
export const rotuloDeEstadoCorrigida = (data: string) => `Corrigida pelo Admin em ${data}`;

// Frases de D-04: o que as duas partes do par dizem quando lidas juntas, sem o método.
/** A frase de D-04 para a Ligação inferida que ninguém revisou. */
export const FRASE_D04_NAO_REVISADA = "Inferida por IA, não revisada por pessoa";
/** A frase de D-04 para a Ligação inferida que o Admin confirmou. */
export const fraseD04Revisada = (data: string) => `Inferida, revisada pelo Admin em ${data}`;

// D-34: pares do OpenBible não são harmonia. A palavra da harmonia é só do evento multi-evangelho do
// Theographic (extraída) e da seção da harmonia transcrita (inferida); nenhum rótulo do OpenBible a
// traz, e o rótulo dos pares do OpenBible é o de referência cruzada.
/** Par de referência cruzada do OpenBible: extraído, nunca harmonia. */
export const ROTULO_REFERENCIA_CRUZADA = "Referência cruzada (extraída)";
/** Evento multi-evangelho do Theographic: extraído. */
export const ROTULO_PARALELA_EXTRAIDA = "Paralela (extraída)";
/** Seção da harmonia transcrita: proposta por IA. */
export const ROTULO_PARALELA_INFERIDA = "Paralela (inferida por IA)";

// D-36: nomes do Theographic aparecem em português quando há forma consagrada (tradução de IA, a
// mesma gramática da Fase 2); sem forma consagrada, o nome original fica no título com a meta abaixo.
/** Rótulo do nome em português, no cabeçalho do nó e na lista de exploração do nó aberto. */
export const ROTULO_NOME_EM_PORTUGUES =
  "Nome em português proposto e revisado por IA (dois modelos), não revisado por pessoa";
/** O nome original, na edição de onde o nome veio. */
export const rotuloDeNomeOriginal = (nome: string) => `Nome original (KJV): ${nome}`;
/** Quando não há forma consagrada em português para o nome. */
export const ROTULO_SEM_FORMA_CONSAGRADA =
  "Sem forma consagrada em português; mostramos o nome original.";

/** O sufixo do título de Passagem proposto por IA. */
export const ROTULO_TITULO_PROPOSTO_POR_IA = "(título proposto por IA)";

/** A legenda fixa do desenho: a forma da linha conta a origem, além da cor. */
export const LEGENDA_DO_DESENHO =
  "Linha cheia: ligação extraída. Linha tracejada: ligação inferida por IA.";

/** O gatilho do explicativo que abre e fecha uma vez por tela, nunca por linha. */
export const COMO_LER_GATILHO = "Como ler os rótulos de origem";
/** O explicativo de todos os rótulos de origem (uma vez por tela). */
export const COMO_LER_TEXTO =
  "Extraída: a ligação está escrita num conjunto de dados aberto, como está lá. Inferida por IA: um modelo de IA propôs a ligação e nenhuma pessoa a conferiu, salvo onde o rótulo diz que o Admin a revisou ou corrigiu. Nenhuma ligação é marcada como revisada sem que uma pessoa a tenha revisado. Nomes e títulos em português vêm de tradução feita por IA. “Referência cruzada” não quer dizer que as duas Passagens contam o mesmo episódio; “Paralela” quer.";
