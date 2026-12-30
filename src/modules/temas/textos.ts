import type { NotaLida, Testemunho, TipoDeNota } from "./tipos";

// Textos de interface do Tema (fonte única). A marca de IA é própria da nota: o rótulo da Citação revisada por IA
// descreve "não conferido no livro" e é protegido por um teste de ocorrência única, então não serve aqui.

export const ROTULO_DA_NOTA =
  "Proposta por IA e conferida por IA de outro fornecedor. Não conferida por pessoa.";

export const CHIP_PROPOSTA_POR_IA = "Proposta por IA";

export const CAMINHO_DO_TEMA = "/temas/sermao-do-monte";

export const ROTULO_DO_TIPO: Record<TipoDeNota, string> = {
  palavra: "Nota de palavra",
  variante: "Nota de variante",
};

export const TEXTOS_DA_NOTA = {
  naBibliaLivre: "Na Bíblia Livre: ",
  oQueMuda: "O que muda",
  verAsEdicoes: "Ver as duas edições",
  verAsEdicoesNoTema: "Ver as duas edições no Tema",
  oQueCadaTestemunhoTraz: "O que cada testemunho traz",
  fonte: "Fonte",
  grauDeCerteza: "Grau de certeza",
  grauDaVariante:
    "O Grau vale para o que cada testemunho traz, não para qual leitura é a original.",
  grauDaPalavra: "O Grau vale para o que a Fonte diz sobre o termo, não para um sentido original.",
  trechoEmIngles: "Trecho em inglês, como está no Acervo.",
  trechoEmGrego: "Trecho em grego, como está na Fonte.",
  trechoEmGregoTransliterado: "Trecho em grego, transliterado.",
  acervoPedeConta: "Os Estudos e o Acervo pedem conta.",
  estimativa: "estimativa",
  outraLeitura: "outra leitura",
} as const;

export const ESTADO_DO_TESTEMUNHO: Record<Testemunho["leitura"], string> = {
  traz: "traz",
  omite: "omite",
  outra: TEXTOS_DA_NOTA.outraLeitura,
};

const NUMERO_POR_EXTENSO = [
  "zero",
  "um",
  "dois",
  "três",
  "quatro",
  "cinco",
  "seis",
  "sete",
  "oito",
  "nove",
];

/** Testemunho que o piloto não leu: aparece na lista, mas não conta como lido. */
export function testemunhoNaoLido(t: Testemunho): boolean {
  return t.leitura === "outra" && (t.detalhe ?? "").trim().toLowerCase().startsWith("não lido");
}

/** A frase de limite conta só os testemunhos lidos; o número vem do conjunto, nunca digitado. */
export function fraseDeLimite(testemunhos: readonly Testemunho[]): string {
  const lidos = testemunhos.filter((t) => !testemunhoNaoLido(t)).length;
  const numero = NUMERO_POR_EXTENSO[lidos] ?? String(lidos);
  const lemos = lidos === 1 ? `Lemos ${numero} testemunho.` : `Lemos ${numero} testemunhos.`;
  return `${lemos} Esta nota não diz qual leitura é a original.`;
}

export const COMO_LER = {
  titulo: "Como ler estas notas",
  avisos: [
    "Testemunho é um manuscrito antigo. Edição é um texto grego impresso, montado por estudiosos a partir de vários manuscritos. São coisas diferentes.",
    "Lemos poucos testemunhos e dizemos quais. Há muitos outros que não lemos.",
    "As notas foram propostas por IA e conferidas por outra IA contra a Fonte. Nenhuma foi conferida por pessoa ainda.",
  ],
} as const;

export const NOTAS_DO_TEMA = { titulo: "Notas sobre o texto" } as const;

export const NOTAS_NO_ESTUDO = {
  titulo: "Notas sobre o texto",
  separacao: "Aparato sobre o texto bíblico, separado do Estudo.",
  verOTema: "Ver o Tema Sermão do Monte",
} as const;

export const COMPARACAO = {
  titulo: "As duas edições, lado a lado",
  frase:
    "Mesma equipe de tradução, duas bases gregas. A diferença abaixo é de texto-base, não de estilo de tradução.",
  sinais: "Os sinais « » marcam partes ausentes dos manuscritos mais antigos.",
  colunaCritica: "Bíblia Livre · texto crítico (Nestle 1904)",
  colunaRecebida: "Bíblia Livre TR · Texto Recebido",
  mesmoTexto: "As duas edições trazem o mesmo texto aqui.",
  duvidosoNaCritica:
    "Na edição crítica este versículo está marcado como ausente dos manuscritos mais antigos.",
  semVersiculo: "Esta edição não traz este versículo.",
  verANota: "Ver a nota",
  creditos: "Créditos",
} as const;

export const GLOSSARIO = {
  titulo: "Glossário",
  palavras: "Palavras",
  testemunhosEEdicoes: "Testemunhos e edições",
  verANota: "Ver a nota",
} as const;

export const FONTES_DO_TEMA = {
  titulo: "Fontes deste Tema",
  edicaoConsultada: "Edição consultada: ",
  ficha: "As Fontes têm ficha completa no Acervo, para quem tem conta.",
} as const;

export const ESTUDOS_DO_TEMA = {
  titulo: "Os Estudos",
  aviso: "Os Estudos pedem conta. As notas desta página, não.",
} as const;

/** Meta do cabeçalho do Tema. Sem nota, a parte das notas some (nunca "0 notas"). */
export function metaDoTema(estudos: number, notas: readonly NotaLida[]): string {
  const partes = ["Mateus 5 a 7", estudos === 1 ? "1 Estudo" : `${estudos} Estudos`];
  if (notas.length > 0) {
    partes.push(
      notas.length === 1 ? "1 nota sobre o texto" : `${notas.length} notas sobre o texto`,
    );
  }
  return partes.join(" · ");
}

export const PAGINA_DO_TEMA = {
  eyebrow: "Tema",
  comecar: "Começar",
  carregando: "Carregando o Tema.",
  erro: "Não foi possível abrir o Tema agora. Tente de novo.",
  tentarDeNovo: "Tentar de novo",
  menu: "Temas",
} as const;
