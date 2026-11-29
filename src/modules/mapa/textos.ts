import { rotuloDeEstadoRevisada } from "@/modules/mapa/rotulos";

// Esqueleto do RED do plano 03-03: os nomes do contrato existem, os textos ainda não. O teste de
// unidade reprova nas asserções até a implementação copiar cada seção do contrato de copy.

const TENTAR_DE_NOVO = "";
const VOLTAR_AO_MAPA = "";
const LIMPAR_BUSCA = "";
const IR_PARA_O_GRUPO = "";
const REMOVER_LIGACAO = "";

export const NAVEGACAO = {
  itemDaFaixa: "",
  destinoDeAdmin: "",
  pendenciaEmMeta: (_n: number) => "",
  semPendencia: "",
  ligacoesARevisar: (_n: number) => "",
} as const;

export const BUSCA = {
  titulo: "",
  lede: "",
  campo: "",
  ajudaDoCampo: "",
  caixa: "",
  avisoDaCaixa: "",
  botaoBuscar: "",
  botaoBuscando: "",
  botaoLimpar: LIMPAR_BUSCA,
  botaoMostrarMais: "",
} as const;

export const RESULTADO = {
  contagem: (_versiculos: number, _passagens: number, _termo: string) => "",
  avisoDoFiltro: "",
  chipFalaDeJesus: "",
  chipFalaParcial: "",
  alternarPeloGrego: "",
  alternarPorPassagem: "",
  agrupadoPeloGrego: "",
  agrupadoPorPassagem: "",
  avisoDoGrego: (_termo: string) => "",
  versiculosDoGrupo: (_n: number) => "",
  irParaOGrupo: "",
  outrosVersiculos: "",
  semDistincao: "",
  emDoisGrupos: (_outroLema: string) => "",
  semGregoCritico: "",
  passagemDoVersiculo: (_titulo: string) => "",
  explorar: "",
  pessoas: (_n: number) => "",
  lugares: (_n: number) => "",
  temas: (_n: number) => "",
  passagens: (_n: number) => "",
  semResultado: "",
  semResultadoDescricao: "",
  semResultadoAcao: LIMPAR_BUSCA,
  semFalas: "",
  semFalasDescricao: "",
  semFalasAcao: "",
  termoVazio: "",
  erro: "",
  erroAcao: "",
  offline: "",
} as const;

export const PASSAGEM = {
  voltar: VOLTAR_AO_MAPA,
  eyebrow: "",
  verLigacoes: "",
  tituloDoPainel: "",
  ligacoes: (_n: number) => "",
  irParaOGrupo: IR_PARA_O_GRUPO,
  grupos: {
    paralelas: "",
    referenciasCruzadas: "",
    pessoas: "",
    lugares: "",
    temas: "",
    fontes: "",
  },
  natureza: {
    paralelas: "",
    referenciasCruzadas: "",
    pessoas: "",
    lugares: "",
    temas: "",
    fontes: "",
  },
  mesmoEvento: (_tituloDoEvento: string) => "",
  votos: (_n: number) => "",
  mostrarTodas: (_n: number, _grupo: string) => "",
  mostrarMais: (_m: number) => "",
  vazio: "",
  vazioDescricao: "",
  vazioAcao: VOLTAR_AO_MAPA,
  somenteInferidas: "",
  erroDeCarga: "",
  erroDeCargaAcao: TENTAR_DE_NOVO,
} as const;

export const NO = {
  eyebrows: { pessoa: "", lugar: "", tema: "", fonte: "" },
  contagem: (_n: number) => "",
  avisoDeTema: "",
  abrirAFonte: "",
  explicacaoDoDesenho: (_n: number) => "",
  vazio: "",
  vazioDescricao: "",
  vazioAcao: VOLTAR_AO_MAPA,
  mostrarMais: "",
} as const;

export const DESENHO = {
  titulo: "",
  verEmLista: "",
  verDesenho: "",
  anunciandoLista: "",
  anunciandoDesenho: "",
  carregando: "",
  ampliar: "",
  reduzir: "",
  centralizar: "",
  gestoDeToque: "",
  gestoDoTeclado: "",
  gestoDuplo: "",
  nomeDoCanvas: (_nome: string) => "",
  lista: (_n: number) => "",
  detalheSelecionado: (_nome: string) => "",
  detalheAbrir: (_nome: string) => "",
  semWebGl: "",
  semWebGlDescricao: "",
  falhaDeCarga: "",
  falhaDeCargaAcao: TENTAR_DE_NOVO,
  contextoPerdido: "",
  contextoPerdidoAcao: "",
} as const;

export const FILA = {
  titulo: "",
  lede: "",
  indicador: {
    inferidas: (_n: number) => "",
    revisadas: (_m: number) => "",
    soNaFila: (_k: number) => "",
  },
  precisaoDosTemas: {
    visiveis: (_x: number, _n: number) => "",
    ocultos: (_x: number) => "",
  },
  filtros: {
    estadoDaRevisao: "",
    pendentes: (_n: number) => "",
    confirmadas: (_n: number) => "",
    corrigidas: (_n: number) => "",
    removidas: (_n: number) => "",
    todas: (_n: number) => "",
    tipoDeLigacao: "",
    todos: "",
    temas: "",
    paralelas: "",
  },
  visibilidade: { aparece: "", soNaFila: "" },
  estados: {
    pendente: "",
    confirmadaEm: (_data: string) => "",
    corrigidaEm: (_data: string) => "",
    removidaEm: (_data: string) => "",
  },
  conteudo: {
    passagemDeOrigem: "",
    abrirAPassagem: "",
    temaProposto: (_tema: string) => "",
    passagemParalelaProposta: (_referencia: string) => "",
    modeloAPropos: (_tema: string) => "",
    modeloBPropos: (_tema: string) => "",
  },
  acoes: {
    confirmar: "",
    corrigir: "",
    remover: REMOVER_LIGACAO,
    salvarCorrecao: "",
    cancelarCorrecao: "",
    mostrarMais: "",
  },
  correcao: {
    buscarTema: "",
    novoTema: "",
    nenhumEncontrado: (_texto: string) => "",
    passagemDeDestino: "",
    dicaDePassagem: "",
    foraDosEvangelhos: "",
  },
  sucesso: {
    confirmada: (data: string) => `Feito. ${rotuloDeEstadoRevisada(data)}`,
    corrigida: (_valorAnterior: string) => "",
    removida: "",
  },
  dialogoDeRemocao: {
    titulo: "",
    corpo: "",
    remover: REMOVER_LIGACAO,
    cancelar: "",
  },
  segundoFatorVencido: "",
  segundoFatorAcao: "",
  mudouDepoisDeAberta: "",
  mudouDepoisDeAbertaAcao: "",
  revisaoMaisRecente: "",
  revisaoMaisRecenteAcao: "",
  erroDeServidor: "",
  erroDeServidorAcao: TENTAR_DE_NOVO,
  vazio: "",
  vazioDescricao: "",
  filtroSemResultado: "",
  erroDeCarga: "",
} as const;

export const CREDITOS = {
  secao: "",
  usadoEm: "",
} as const;
