import type {
  EntradaDoGlossario,
  EstudoDoTema,
  FonteDoTema,
  LinhaDeComparacao,
  NotaLida,
} from "@/modules/temas/tipos";

// Dados sintéticos no formato que a leitura do Tema devolve (espelham as fixtures de `tests/fixtures/temas`).

const CONFERENCIA = {
  propostaPor: "Claude Fable 5",
  conferidaPor: "GPT-5 Codex",
  conferidaEm: "2026-12-31",
};

export const NOTA_DE_PALAVRA: NotaLida = {
  id: "nota-palavra-teste",
  tipo: "palavra",
  inicio: 40005003,
  fim: 40005003,
  referencia: "Mateus 5:3",
  titulo: "Palavra sintética",
  resumo: "Resumo sintético da nota de palavra.",
  texto: "Texto sintético que explica o termo sem ir além da Fonte citada.",
  palavra: {
    termo: "μακάριος",
    transliteracao: "makarios",
    eco: { lingua: "he", transliteracao: "ashre", glosa: "feliz, afortunado" },
  },
  testemunhos: [],
  grau: "consenso",
  conferencia: CONFERENCIA,
  citacoes: [
    {
      ordem: 1,
      alvo: "ficha",
      fonte: {
        slug: "obra-de-teste",
        titulo: "Obra de teste",
        autor: "Autora Teste",
        nivel: "academica",
      },
      nomeDaFonte: "Obra de teste",
      nivel: "academica",
      localizador: "verbete G3107",
      trecho: "μακάριος",
      idioma: "grc",
    },
    {
      ordem: 2,
      alvo: "passagem",
      fonte: null,
      nomeDaFonte: "Bíblia Livre",
      nivel: "primaria",
      localizador: "Mateus 5:3",
      trecho: "Felizes",
      idioma: "pt",
    },
  ],
};

export const NOTA_DE_VARIANTE: NotaLida = {
  id: "nota-variante-teste",
  tipo: "variante",
  inicio: 40005022,
  fim: 40005022,
  referencia: "Mateus 5:22",
  titulo: "Variante sintética",
  resumo: "Resumo sintético da nota de variante.",
  texto: "Texto sintético que descreve a diferença entre as leituras.",
  palavra: null,
  testemunhos: [
    {
      sigla: "01",
      nome: "Testemunho um",
      leitura: "omite",
      detalhe: "primeira mão",
      datacao: "século IV",
    },
    { sigla: "05", nome: "Testemunho dois", leitura: "traz", detalhe: null, datacao: null },
    {
      sigla: "032",
      nome: "Testemunho três",
      leitura: "outra",
      detalhe: "acrescentado por corretor",
      datacao: null,
    },
    {
      sigla: "P64",
      nome: "Testemunho quatro",
      leitura: "outra",
      detalhe: "não lido",
      datacao: null,
    },
  ],
  grau: "posicao-majoritaria",
  conferencia: CONFERENCIA,
  citacoes: [
    {
      ordem: 1,
      alvo: "paragrafo",
      fonte: { slug: "obra-de-teste", titulo: "Obra de teste", autor: null, nivel: "academica" },
      nomeDaFonte: "Obra de teste",
      nivel: "academica",
      localizador: "p-1",
      trecho: "texto literal do paragrafo de teste",
      idioma: "en",
    },
    {
      ordem: 2,
      alvo: "ficha",
      fonte: { slug: "ntvmr", titulo: "NTVMR", autor: null, nivel: "primaria" },
      nomeDaFonte: "NTVMR",
      nivel: "primaria",
      localizador: "testemunho 05",
      trecho: "εἰκῆ ὀργιζόμενος",
      idioma: "grc",
    },
  ],
};

export const LINHAS: LinhaDeComparacao[] = [
  {
    chave: 40005022,
    referencia: "Mateus 5:22",
    exibida: "Texto da edição crítica.",
    recebida: "Texto da edição recebida, com palavra a mais.",
    duvidosoNaExibida: false,
    notaId: NOTA_DE_VARIANTE.id,
  },
  {
    chave: 40005044,
    referencia: "Mateus 5:44",
    exibida: "Outro texto crítico.",
    recebida: "Outro texto recebido.",
    duvidosoNaExibida: false,
    notaId: null,
  },
  {
    chave: 40006013,
    referencia: "Mateus 6:13",
    exibida: "",
    recebida: "Versículo só na edição recebida.",
    duvidosoNaExibida: false,
    notaId: null,
  },
];

export const GLOSSARIO_DE_TESTE: EntradaDoGlossario[] = [
  {
    termo: "μακάριος",
    transliteracao: "makarios",
    definicao: "Definição sintética.",
    notaId: NOTA_DE_PALAVRA.id,
  },
  { termo: "Sinaítico", transliteracao: null, definicao: "Manuscrito sintético.", notaId: null },
];

export const FONTES: FonteDoTema[] = [
  {
    slug: "obra-de-teste",
    titulo: "Obra de teste",
    autor: "Autora Teste",
    nivel: "academica",
    edicaoConsultada: "2ª edição",
  },
];

export const ESTUDOS: EstudoDoTema[] = [
  {
    slug: "as-bem-aventurancas",
    titulo: "As bem-aventuranças",
    ordem: 1,
    minutos: 10,
    trilha: { id: "t", nome: "Trilha" },
    passagens: [{ referenciaTexto: "Mateus 5:3-12", inicio: 40005003, fim: 40005012 }],
  },
];
