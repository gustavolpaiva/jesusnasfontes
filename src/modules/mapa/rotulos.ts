// Esqueleto do RED do plano 03-03: os nomes do contrato existem, os textos ainda não. O teste de
// unidade reprova nas asserções até a implementação preencher cada constante com o texto exato.

export { ROTULO_REVISADA_POR_IA } from "@/modules/acervo/rotulo-revisada-por-ia";

export const ROTULO_EXTRAIDA = "";
export const ROTULO_INFERIDA_POR_IA = "";

export const CONJUNTOS = {
  openBible: "",
  theographic: "",
  citacaoDoEstudo: "",
} as const;

export const METODOS = {
  tema: "",
  harmonia: "",
  nome: "",
  grupoGrego: "",
} as const;

export type OrigemDaLigacao =
  | { origem: "extraida"; conjunto: string }
  | { origem: "inferida"; metodo: string };

export function rotuloDeOrigem(_o: OrigemDaLigacao): string {
  return "";
}

export const ROTULO_ESTADO_NAO_REVISADA = "";
export const rotuloDeEstadoRevisada = (_data: string) => "";
export const rotuloDeEstadoCorrigida = (_data: string) => "";

export const FRASE_D04_NAO_REVISADA = "";
export const fraseD04Revisada = (_data: string) => "";

export const ROTULO_REFERENCIA_CRUZADA = "";
export const ROTULO_PARALELA_EXTRAIDA = "";
export const ROTULO_PARALELA_INFERIDA = "";

export const ROTULO_NOME_EM_PORTUGUES = "";
export const rotuloDeNomeOriginal = (_nome: string) => "";
export const ROTULO_SEM_FORMA_CONSAGRADA = "";

export const ROTULO_TITULO_PROPOSTO_POR_IA = "";

export const LEGENDA_DO_DESENHO = "";

export const COMO_LER_GATILHO = "";
export const COMO_LER_TEXTO = "";
