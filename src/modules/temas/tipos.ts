import type { GrauProposto, Nivel } from "@/modules/acervo/schemas";

// Tipos puros do que a página pública do Tema lê. Sem importar banco e serializáveis em JSON: o cache da leitura
// serializa o resultado, então nada de Date nem de classe.

export type TipoDeNota = "palavra" | "variante";
export type IdiomaDoTrecho = "pt" | "en" | "grc";

export type Testemunho = {
  /** "01", "03", "05", "032", "P64". */
  sigla: string;
  /** "Sinaítico". */
  nome: string;
  leitura: "traz" | "omite" | "outra";
  detalhe: string | null;
  datacao: string | null;
};

export type FonteCitada = { slug: string; titulo: string; autor: string | null; nivel: Nivel };

export type CitacaoDaNota = {
  ordem: number;
  alvo: "ficha" | "paragrafo" | "passagem";
  /** Nulo só no alvo "passagem". */
  fonte: FonteCitada | null;
  /** Título da Fonte, ou "Bíblia Livre" / "Bíblia Livre TR". */
  nomeDaFonte: string;
  /** O alvo "passagem" sai "primaria". */
  nivel: Nivel;
  /** "verbete G3107", "p. 39", "testemunho 05", "Mateus 5:22". */
  localizador: string;
  trecho: string | null;
  idioma: IdiomaDoTrecho | null;
};

export type NotaLida = {
  id: string;
  tipo: TipoDeNota;
  /** Chave BBCCCVVV. */
  inicio: number;
  fim: number;
  /** "Mateus 5:22", por formatarReferencia. */
  referencia: string;
  titulo: string;
  resumo: string;
  texto: string;
  palavra: {
    termo: string;
    transliteracao: string;
    eco: { lingua: "he" | "arc"; transliteracao: string; glosa: string } | null;
  } | null;
  testemunhos: Testemunho[];
  grau: GrauProposto;
  /** Data em AAAA-MM-DD. */
  conferencia: { propostaPor: string; conferidaPor: string; conferidaEm: string };
  /** Nunca vazio. */
  citacoes: CitacaoDaNota[];
};

export type EstudoDoTema = {
  slug: string;
  titulo: string;
  ordem: number;
  minutos: number | null;
  trilha: { id: string; nome: string };
  passagens: { referenciaTexto: string; inicio: number; fim: number }[];
};

export type LinhaDeComparacao = {
  chave: number;
  referencia: string;
  /** Texto da edição exibida (blivre-n4). */
  exibida: string;
  /** Texto da edição recebida (blivre-tr). */
  recebida: string;
  duvidosoNaExibida: boolean;
  /** Nota de variante que cobre o versículo; o "o que muda" é o resumo dela. */
  notaId: string | null;
};

export type EntradaDoGlossario = {
  termo: string;
  transliteracao: string | null;
  definicao: string;
  notaId: string | null;
};

export type FonteDoTema = FonteCitada & { edicaoConsultada: string | null };

export type TemaPublico = {
  id: string;
  nome: string;
  resumo: string;
  estudos: EstudoDoTema[];
  notas: NotaLida[];
  glossario: EntradaDoGlossario[];
  comparacao: LinhaDeComparacao[];
  fontes: FonteDoTema[];
};
