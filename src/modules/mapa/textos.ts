import { rotuloDeEstadoRevisada } from "@/modules/mapa/rotulos";

// Contrato de copy das telas do Mapa (plano 03-03; 03-UI-SPEC, seção "Contrato de copy"), com as
// duas recomendações do checker: o botão primário diz "Buscar no Mapa" e os verbos da fila dizem o
// objeto ("Confirmar ligação", "Corrigir ligação", "Remover ligação"); o lede da fila diz que só os
// Temas esperam o limiar de precisão. Cada tela é um objeto; o que varia entra por função, com
// singular e plural. Os rótulos de origem e estado NÃO se repetem aqui: moram em rotulos.ts, e a
// mensagem que cita um rótulo o compõe com a função de lá. Mensagens globais das Fases 1 e 2
// ("Tentar de novo" e afins) ficam nas constantes deste módulo, no padrão dos painéis do Acervo.
// Nada de ponto de exclamação; sem os termos que o contrato manda evitar.

// Textos que se repetem entre telas: uma definição, referenciada pelos objetos.
const TENTAR_DE_NOVO = "Tentar de novo";
const VOLTAR_AO_MAPA = "Voltar ao Mapa";
const LIMPAR_BUSCA = "Limpar busca";
const IR_PARA_O_GRUPO = "Ir para o grupo";
const REMOVER_LIGACAO = "Remover ligação";

/** A faixa, o Menu e a entrada da administração: o destino novo desta fase e as pendências dele. */
export const NAVEGACAO = {
  // O item novo da faixa e do Menu, o quinto destino; os outros quatro e o bloco de administração
  // são textos da Fase 1, reusados como estão.
  itemDaFaixa: "Mapa",
  // O destino novo do bloco de administração do Menu e da entrada da administração.
  destinoDeAdmin: "Revisão do Mapa",
  pendenciaEmMeta: (n: number) => `${n} a revisar`,
  semPendencia: "Nenhuma pendência",
  ligacoesARevisar: (n: number) => (n === 1 ? "1 ligação a revisar" : `${n} ligações a revisar`),
} as const;

/** `/mapa`: o formulário de busca. */
export const BUSCA = {
  titulo: "Mapa",
  lede: "Procure uma palavra nos quatro evangelhos e veja como Passagens, Pessoas, Lugares, Temas e Fontes se ligam. Cada ligação diz de onde veio.",
  campo: "Buscar nos evangelhos",
  ajudaDoCampo:
    "Procure por uma palavra em português, como “perdão”. A busca ignora acentos e maiúsculas e olha o texto da Bíblia Livre em Mateus, Marcos, Lucas e João.",
  caixa: "Só falas de Jesus",
  avisoDaCaixa:
    "Marcação aproximada: a fala é marcada versículo por versículo, a partir de outra edição da Bíblia.",
  botaoBuscar: "Buscar no Mapa",
  botaoBuscando: "Buscando…",
  botaoLimpar: LIMPAR_BUSCA,
  botaoMostrarMais: "Mostrar mais resultados",
} as const;

/** `/mapa`: a região de resultado da busca. */
export const RESULTADO = {
  contagem: (versiculos: number, passagens: number, termo: string) => {
    if (versiculos === 0) return `Nenhum versículo para “${termo}”`;
    const v = versiculos === 1 ? "1 versículo" : `${versiculos} versículos`;
    const p = passagens === 1 ? "1 Passagem" : `${passagens} Passagens`;
    return `${v} em ${p} para “${termo}”`;
  },
  avisoDoFiltro:
    "Marcação aproximada. As falas de Jesus são marcadas versículo por versículo, a partir de outra edição da Bíblia, e não palavra por palavra. Um versículo com fala e narração juntas aparece como “Fala parcial”.",
  chipFalaDeJesus: "Fala de Jesus (aproximada)",
  chipFalaParcial: "Fala parcial (aproximada)",
  alternarPeloGrego: "Agrupar pelo grego",
  alternarPorPassagem: "Agrupar por Passagem",
  agrupadoPeloGrego: "Agrupado pelo grego",
  agrupadoPorPassagem: "Agrupado por Passagem",
  avisoDoGrego: (termo: string) =>
    `Aviso. A busca separou as palavras gregas por trás de “${termo}”. A associação entre a palavra em português e o lema grego foi proposta por IA e não foi revisada por pessoa.`,
  versiculosDoGrupo: (n: number) => (n === 1 ? "1 versículo" : `${n} versículos`),
  irParaOGrupo: IR_PARA_O_GRUPO,
  outrosVersiculos: "Outros versículos",
  semDistincao: "Sem distinção grega para esta palavra.",
  emDoisGrupos: (outroLema: string) => `Aparece também no grupo “${outroLema}”.`,
  semGregoCritico:
    "Este versículo não consta do texto grego crítico usado; por isso não entra em nenhum grupo grego.",
  passagemDoVersiculo: (titulo: string) => `Passagem: ${titulo}`,
  explorar: "Explorar o Mapa",
  pessoas: (n: number) => `Pessoas (${n})`,
  lugares: (n: number) => `Lugares (${n})`,
  temas: (n: number) => `Temas (${n})`,
  passagens: (n: number) => (n === 1 ? "1 Passagem" : `${n} Passagens`),
  semResultado: "Nenhum versículo encontrado",
  semResultadoDescricao:
    "Tente outra palavra ou uma parte dela. A busca ignora acentos e maiúsculas e olha os quatro evangelhos na Bíblia Livre.",
  semResultadoAcao: LIMPAR_BUSCA,
  semFalas: "Nenhuma fala de Jesus com esta palavra",
  semFalasDescricao: "Desmarque “Só falas de Jesus” para ver todos os versículos que a trazem.",
  semFalasAcao: "Mostrar todos os versículos",
  termoVazio: "Escreva uma palavra para buscar.",
  erro: "Erro. Não conseguimos buscar agora. Tente de novo.",
  erroAcao: TENTAR_DE_NOVO,
  offline: "Sem conexão. A busca precisa de internet.",
} as const;

/** `/passagem/[ref]`: a leitura da Passagem e o painel de ligações. */
export const PASSAGEM = {
  voltar: VOLTAR_AO_MAPA,
  eyebrow: "Passagem",
  verLigacoes: "Ver ligações desta Passagem",
  tituloDoPainel: "Ligações desta Passagem",
  ligacoes: (n: number) => (n === 1 ? "1 ligação" : `${n} ligações`),
  irParaOGrupo: IR_PARA_O_GRUPO,
  grupos: {
    paralelas: "Paralelas",
    referenciasCruzadas: "Referências cruzadas",
    pessoas: "Pessoas",
    lugares: "Lugares",
    temas: "Temas",
    fontes: "Fontes",
  },
  natureza: {
    paralelas: "Passagens de outros evangelhos que contam o mesmo episódio.",
    referenciasCruzadas:
      "Passagens que leitores e editores ligaram a esta, por tema ou por palavra. Nem sempre contam o mesmo episódio.",
    pessoas: "Pessoas que aparecem nesta Passagem.",
    lugares: "Lugares que aparecem nesta Passagem.",
    temas: "Temas que passam por esta Passagem. Foram inferidos por IA.",
    fontes: "Fontes do Acervo que citam esta Passagem.",
  },
  mesmoEvento: (tituloDoEvento: string) => `Mesmo evento: ${tituloDoEvento}`,
  votos: (n: number) => (n === 1 ? "1 voto" : `${n} votos`),
  mostrarTodas: (n: number, grupo: string) => `Mostrar todas as ${n} ${grupo}`,
  mostrarMais: (m: number) => `Mostrar mais ${m}`,
  vazio: "Nenhuma ligação extraída para esta Passagem",
  vazioDescricao:
    "Ainda não há ligação conhecida para este trecho. Você pode ler o texto acima ou voltar ao Mapa.",
  vazioAcao: VOLTAR_AO_MAPA,
  somenteInferidas:
    "Aviso. Nenhuma ligação extraída para esta Passagem. As ligações abaixo foram inferidas por IA.",
  erroDeCarga: "Erro. Não conseguimos carregar as ligações desta Passagem. Tente de novo.",
  erroDeCargaAcao: TENTAR_DE_NOVO,
} as const;

/** `/mapa/no/[tipo]/[id]`: o entorno de Pessoa, Lugar, Tema ou Fonte. */
export const NO = {
  voltar: VOLTAR_AO_MAPA,
  eyebrows: { pessoa: "Pessoa", lugar: "Lugar", tema: "Tema", fonte: "Fonte" },
  contagem: (n: number) => (n === 1 ? "1 Passagem ligada" : `${n} Passagens ligadas`),
  avisoDeTema:
    "Aviso. Este Tema foi inferido por IA. Cada ligação abaixo diz se uma pessoa já a revisou.",
  abrirAFonte: "Abrir a Fonte no Acervo",
  explicacaoDoDesenho: (n: number) =>
    n === 1
      ? "O desenho mostra a 1 ligação mais forte; a lista mostra todas."
      : `O desenho mostra as ${n} ligações mais fortes; a lista mostra todas.`,
  vazio: "Nenhuma ligação para mostrar",
  vazioDescricao: "As ligações deste nó foram removidas ou ainda não existem.",
  vazioAcao: VOLTAR_AO_MAPA,
  // O número é o que FALTA (no máximo 40), como o do painel da Passagem: com 5 restantes o botão diz "Mostrar mais 5".
  mostrarMais: (m: number) => `Mostrar mais ${Math.min(40, m)}`,
  // Plano 03-42: o texto do erro de carga diz "deste nó", não "desta Passagem" (o contrato do 03-03
  // não tinha erro de carga no objeto do nó; acrescentado na execução, desvio registrado no resumo).
  erroDeCarga: "Erro. Não conseguimos carregar as ligações deste nó. Tente de novo.",
  erroDeCargaAcao: TENTAR_DE_NOVO,
} as const;

/** A visão em lista e o desenho das ligações. */
export const DESENHO = {
  titulo: "Visão das ligações",
  verEmLista: "Ver em lista",
  verDesenho: "Ver desenho",
  anunciandoLista: "Mostrando a lista",
  anunciandoDesenho: "Mostrando o desenho",
  carregando: "Carregando o desenho…",
  ampliar: "Ampliar",
  reduzir: "Reduzir",
  centralizar: "Centralizar o desenho",
  gestoDeToque: "Use dois dedos para mover o desenho",
  gestoDoTeclado: "Use Ctrl e a roda do mouse para ampliar",
  gestoDuplo: "Dois dedos movem e ampliam o desenho. Com um dedo, a página rola.",
  nomeDoCanvas: (nome: string) =>
    `Desenho das ligações de ${nome}. A lista abaixo traz as mesmas ligações.`,
  lista: (n: number) =>
    n === 1
      ? "O desenho mostra a 1 ligação mais forte; a lista abaixo mostra a mesma, e a visão em lista mostra todas."
      : `O desenho mostra as ${n} ligações mais fortes; a lista abaixo mostra as mesmas, e a visão em lista mostra todas.`,
  // O nó central não leva rótulo dentro do desenho (03-52: não cabe sem tocar em outro nó nos quadros estreitos); o nome vai aqui.
  noCentro: (nome: string) => `No centro do desenho: ${nome}`,
  detalheSelecionado: (nome: string) => `${nome} selecionado`,
  // O tipo do detalhe é o eyebrow do nó (NO.eyebrows).
  detalheAbrir: (nome: string) => `Abrir ${nome}`,
  semWebGl:
    "Atenção. Este aparelho não conseguiu abrir o desenho. A lista mostra as mesmas ligações.",
  semWebGlDescricao: "O desenho não abre neste aparelho.",
  falhaDeCarga: "Atenção. Não conseguimos carregar o desenho. A lista mostra as mesmas ligações.",
  falhaDeCargaAcao: TENTAR_DE_NOVO,
  contextoPerdido: "Atenção. O aparelho interrompeu o desenho. A lista mostra as mesmas ligações.",
  contextoPerdidoAcao: "Abrir o desenho de novo",
} as const;

/** `/admin/mapa/revisao`: a fila de revisão das ligações inferidas. */
export const FILA = {
  titulo: "Revisão do Mapa",
  // O lede corrigido (recomendação do checker): só os Temas esperam o limiar de precisão.
  lede: "Aqui você revisa as ligações que a IA inferiu. Elas já aparecem para os Estudantes com o rótulo “Inferida por IA”; só os Temas esperam passar do limiar de precisão. Não é preciso zerar a fila.",
  indicador: {
    inferidas: (n: number) => (n === 1 ? "1 ligação inferida" : `${n} ligações inferidas`),
    revisadas: (m: number) => (m === 1 ? "1 revisada" : `${m} revisadas`),
    soNaFila: (k: number) => (k === 1 ? "1 só na fila" : `${k} só na fila`),
  },
  precisaoDosTemas: {
    visiveis: (x: number, n: number) =>
      `Temas para os Estudantes: visíveis. Precisão estimada em ${x}%, em amostra de ${n} ligações, estimativa por IA e não por pessoa.`,
    ocultos: (x: number) =>
      `Temas para os Estudantes: ocultos. Precisão estimada em ${x}%, abaixo de 85%.`,
  },
  filtros: {
    estadoDaRevisao: "Estado da revisão",
    pendentes: (n: number) => `Pendentes (${n})`,
    confirmadas: (n: number) => `Confirmadas (${n})`,
    corrigidas: (n: number) => `Corrigidas (${n})`,
    removidas: (n: number) => `Removidas (${n})`,
    todas: (n: number) => `Todas (${n})`,
    tipoDeLigacao: "Tipo de ligação",
    todos: "Todos",
    temas: "Temas",
    paralelas: "Paralelas",
  },
  visibilidade: {
    aparece: "Aparece para os Estudantes",
    soNaFila: "Só na fila, os Estudantes não veem",
  },
  estados: {
    pendente: "Pendente",
    confirmadaEm: (data: string) => `Confirmada em ${data}`,
    corrigidaEm: (data: string) => `Corrigida em ${data}`,
    removidaEm: (data: string) => `Removida em ${data}`,
  },
  conteudo: {
    passagemDeOrigem: "Passagem de origem",
    abrirAPassagem: "Abrir a Passagem",
    temaProposto: (tema: string) => `Tema proposto: ${tema}`,
    passagemParalelaProposta: (referencia: string) => `Passagem paralela proposta: ${referencia}`,
    modeloAPropos: (tema: string) => `Modelo A propôs: ${tema}.`,
    modeloBPropos: (tema: string) => `Modelo B propôs: ${tema}.`,
  },
  acoes: {
    // Os verbos dizem o objeto (recomendação do checker).
    confirmar: "Confirmar ligação",
    corrigir: "Corrigir ligação",
    remover: REMOVER_LIGACAO,
    salvarCorrecao: "Salvar correção",
    cancelarCorrecao: "Cancelar correção",
    mostrarMais: "Mostrar mais ligações",
  },
  correcao: {
    buscarTema: "Buscar Tema",
    novoTema: "Novo Tema",
    nenhumEncontrado: (texto: string) => `Nenhum Tema encontrado para “${texto}”`,
    passagemDeDestino: "Passagem de destino",
    dicaDePassagem: "Escreva uma Passagem como “Lc 9:10-17”.",
    foraDosEvangelhos: "Esta Passagem não está nos evangelhos.",
  },
  sucesso: {
    // O rótulo de estado vem de rotulos.ts, composto na frase; o texto dele não se repete aqui.
    // A UI-SPEC dizia "Feito. Ligação confirmada."; o contrato evita esse par de palavras, então a
    // frase diz o mesmo com o verbo (desvio registrado no resumo do plano).
    confirmada: (data: string) =>
      `Feito. A ligação foi confirmada. Ela passa a mostrar “${rotuloDeEstadoRevisada(data)}”.`,
    corrigida: (valorAnterior: string) => `Feito. Ligação corrigida. Antes: ${valorAnterior}.`,
    removida: "Feito. Ligação removida.",
  },
  dialogoDeRemocao: {
    titulo: "Remover esta ligação?",
    corpo:
      "A ligação deixa de aparecer para os Estudantes e uma nova carga não a traz de volta. O registro fica guardado no painel. Não há como desfazer pelo painel.",
    remover: REMOVER_LIGACAO,
    cancelar: "Cancelar",
  },
  segundoFatorVencido:
    "Erro. Sua verificação em duas etapas venceu. Confirme de novo para revisar a ligação.",
  segundoFatorAcao: "Confirmar o segundo fator",
  mudouDepoisDeAberta:
    "Atenção. Esta ligação mudou depois que você a abriu. Nada foi alterado. Recarregue a fila.",
  mudouDepoisDeAbertaAcao: "Recarregar a fila",
  revisaoMaisRecente:
    "Atenção. Esta ligação já tem uma revisão mais recente. Nada foi alterado. Recarregue a fila.",
  revisaoMaisRecenteAcao: "Recarregar a fila",
  erroDeServidor: "Erro. Não conseguimos salvar a revisão. Tente de novo.",
  erroDeServidorAcao: TENTAR_DE_NOVO,
  vazio: "Nenhuma ligação à espera de revisão",
  vazioDescricao: "Quando a carga trouxer ligações inferidas, elas aparecem aqui.",
  filtroSemResultado: "Nenhuma ligação neste filtro",
  erroDeCarga: "Erro. Não conseguimos carregar a fila. Tente de novo.",
} as const;

/** Os acréscimos da página de créditos (a página é gerada dos registros, nunca escrita à mão). */
export const CREDITOS = {
  // A seção nova da página: os conjuntos de dados do Mapa. As alterações de cada conjunto vêm do
  // registro (datasets.yaml), não daqui.
  secao: "Dados do Mapa",
  // O destino novo na linha "Usado em" de cada conjunto do Mapa.
  usadoEm: "Mapa",
} as const;
