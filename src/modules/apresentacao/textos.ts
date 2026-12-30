// Os textos da apresentação pública do site: a página inicial (`/`), o Estudo aberto (`/estudo-aberto`) e "Quem fez"
// (`/sobre`). Ficam num arquivo só para o dono rever de uma vez e para os testes conferirem o que a tela promete contra
// o conteúdo real (`tests/unit/apresentacao/textos.test.ts` compara as Trilhas com `content/trilhas/trilhas.yaml`).
// Só constantes de texto: nada de banco, de sessão nem de ambiente.

/** O Estudo que qualquer pessoa lê sem conta: o primeiro da Base histórica, que explica o método do site. */
export const SLUG_DO_ESTUDO_ABERTO = "o-que-a-historia-consegue-afirmar";

/** A Afirmação desse Estudo que a página inicial mostra com a Citação ("a história pode dizer que Jesus existiu e foi crucificado"). */
export const AFIRMACAO_DA_VITRINE = "bh01-a3";

export const DESCRICAO_DO_SITE =
  "Estude Jesus sabendo de onde vem cada afirmação: textos antigos, pesquisa histórica e tradições cristãs, com a Fonte e o Grau de certeza à vista. Gratuito e de código aberto.";

export const INICIO = {
  eyebrow: "Centro de estudos sobre Jesus",
  titulo: "Estude Jesus sabendo de onde vem cada afirmação.",
  lede: "O Jesus nas Fontes reúne o que os textos antigos, a pesquisa histórica e as tradições cristãs dizem sobre Jesus. Cada frase que afirma um fato histórico mostra a Fonte que a sustenta e o quanto os pesquisadores a aceitam.",
  lerEstudo: "Ler um Estudo agora",
  criarConta: "Criar conta",
  entrar: "Já tenho conta",
  projeto: "Gratuito, sem fins lucrativos e de código aberto.",
} as const;

export const VITRINE = {
  titulo: "Uma afirmação, com a Fonte à vista",
  antes: "Esta frase está no primeiro Estudo. Toque nos selos para ler o trecho que a sustenta.",
  depois:
    "É assim no site inteiro: o que é fato histórico vem com a Fonte, e o que é leitura de fé vem rotulado como leitura de fé.",
} as const;

export const NIVEIS = {
  titulo: "Três tipos de Fonte, sempre nomeados",
  itens: [
    {
      nivel: "primaria",
      texto:
        "Texto antigo que é testemunho direto ou próximo do período: os evangelhos, as cartas de Paulo, Josefo, Tácito, Plínio.",
    },
    {
      nivel: "academica",
      texto:
        "Obra de estudioso que analisa as Fontes primárias com método histórico, seja o autor crente ou cético.",
    },
    {
      nivel: "confessional",
      texto:
        "A interpretação de uma tradição cristã, sempre com a tradição nomeada: católica, ortodoxa ou protestante.",
    },
  ],
  graus:
    "Cada afirmação histórica traz também um Grau de certeza: consenso, posição majoritária ou disputada. Ele diz quanto os pesquisadores aceitam o fato, nunca se o fato é verdadeiro.",
  divergencias:
    "Quando as tradições cristãs leem o mesmo texto de formas diferentes, o site mostra as leituras lado a lado, sem escolher uma.",
} as const;

/** Nome e descrição iguais aos de `content/trilhas/trilhas.yaml`; o teste de unidade reprova se um dos dois mudar sozinho. */
export const TRILHAS = [
  {
    id: "base-historica",
    nome: "Base histórica",
    descricao: "Oito Estudos sobre fontes, datas, manuscritos e os limites do método.",
  },
  {
    id: "pontos-centrais",
    nome: "Pontos centrais",
    descricao: "Trinta Estudos pelas Passagens decisivas dos quatro evangelhos.",
  },
  {
    id: "leitura-continua",
    nome: "Leitura contínua",
    descricao: "Os 89 capítulos em ordem. Ao terminar, comece uma nova volta com outras perguntas.",
  },
] as const;

export const O_QUE_HA = {
  titulo: "O que você encontra",
  trilhas: "Três Trilhas de estudo, com Estudos de cerca de dez minutos:",
  itens: [
    {
      nome: "Acervo",
      texto:
        "As Fontes reunidas e catalogadas, cada uma com o seu tipo à vista. Textos antigos para ler inteiros e fichas das obras de pesquisa.",
    },
    {
      nome: "Mapa de ligações",
      texto:
        "Passagens, Temas, Pessoas, Lugares e Fontes ligados entre si. O que foi atribuído por interpretação aparece marcado como inferido.",
    },
    {
      nome: "Caderno",
      texto: "Suas Anotações sobre cada Estudo. São privadas: só você lê.",
    },
    {
      nome: "Ouvir",
      texto: "O Estudo e o texto bíblico lidos em voz alta, no seu aparelho.",
    },
    {
      nome: "Assistente",
      texto:
        "Em preparação. Vai responder perguntas usando só o Acervo, com Citação em cada afirmação, e dizer quando não tem Fonte.",
    },
  ],
} as const;

export const COMO_E_FEITO = {
  titulo: "Como o site é feito",
  paragrafos: [
    "O projeto é filantrópico: gratuito e sem fins lucrativos. O código é aberto (licença MIT) e o conteúdo dos Estudos também (CC BY-SA 4.0).",
    "Parte das fichas, das Citações e dos Graus de certeza foi proposta e revisada por IA e ainda não foi conferida por uma pessoa no livro. Onde isso acontece, a tela diz, em cada frase.",
    "O site não fala em nome de nenhuma igreja ou tradição.",
  ],
  creditos: "Créditos e licenças",
  privacidade: "Aviso de privacidade",
} as const;

export const QUEM_FEZ = {
  titulo: "Quem fez",
  nome: "Gustavo Lopes Paiva",
  /** A versão curta, na página inicial. */
  resumo: [
    "Meu nome é Gustavo Lopes Paiva. Sou cristão, faço parte da União do Vegetal (UDV), sou casado, padrasto de uma menina e pai de dois meninos.",
    "Acredito em Jesus Cristo. Criei este site porque quero que a palavra e os verdadeiros ensinos dele estejam cada vez mais disponíveis a todos que se interessarem em conhecê-lo melhor.",
  ],
  lerMais: "Ler mais sobre quem fez",
} as const;

/** A página "Quem fez" (`/sobre`), em primeira pessoa. */
export const SOBRE = {
  eyebrow: "Quem fez",
  titulo: "Gustavo Lopes Paiva",
  secoes: [
    {
      titulo: "Quem sou",
      paragrafos: [
        "Escrevo isto aos 40 anos. Sou cristão e faço parte da União do Vegetal (UDV). Sou casado, padrasto de uma menina e pai de dois meninos.",
        "Acredito em Jesus Cristo. Quero que a palavra e os verdadeiros ensinos dele estejam cada vez mais disponíveis a todos que se interessarem em conhecê-lo melhor. O Jesus nas Fontes é a minha parte nisso.",
      ],
    },
    {
      titulo: "De onde venho",
      paragrafos: [
        "Empreendo desde os 12 anos, quando montei uma lavagem e borracharia no interior do Rio Grande do Sul. Aos 17 fui para Porto Alegre. Em 2009 fundei uma empresa de identidade digital, que dirigi por dezesseis anos e onde hoje cuido da tecnologia. Trabalho com tecnologia há mais de vinte anos.",
        "Minha formação é em tecnologia e negócios: Gestão de TI na Unisul, um curso de negócios na Nova SBE, em Portugal, e uma especialização no MIT em inteligência artificial e inovação. Sigo estudando. Para mim, estudar só faz sentido quando o aprendizado chega à prática.",
      ],
    },
    {
      titulo: "Por que o site é assim",
      paragrafos: [
        "Sobre Jesus, muita coisa é dita sem que se diga de onde vem. Eu queria um lugar onde a pessoa pudesse ler o texto, ver o que a pesquisa histórica consegue afirmar, ver como cada tradição cristã lê, e separar uma coisa da outra.",
        "Por isso o site não pede que você confie em mim. Cada frase que afirma um fato histórico mostra a Fonte e o Grau de certeza, para você conferir. O site não fala em nome de nenhuma igreja ou tradição, nem da minha.",
        "O projeto é filantrópico, gratuito e de código aberto. Parte do conteúdo foi proposta e revisada por IA e está marcada assim na tela. Se você encontrar um erro, quem tem conta pode informá-lo na própria página e recebe resposta.",
      ],
    },
  ],
  voltar: "O que é o Jesus nas Fontes",
  lerEstudo: "Ler um Estudo agora",
} as const;

export const ESTUDO_ABERTO = {
  eyebrow: "Estudo aberto",
  aviso:
    "Este é o primeiro Estudo do site, aberto para qualquer pessoa ler. Os outros pedem uma conta, que é gratuita.",
  continuar: {
    titulo: "Continue o estudo",
    texto:
      "Com uma conta você segue pelas três Trilhas, lê as Fontes inteiras no Acervo, explora o Mapa de ligações e guarda Anotações privadas no seu Caderno.",
  },
} as const;

/** O convite do fim das páginas: muda com a chave do cadastro aberto. */
export const CONVITE = {
  aberto: {
    texto:
      "A conta é gratuita. Enviamos um link para o seu e-mail, e toda conta nova fica em análise até um Admin aprovar.",
    acao: "Criar conta",
  },
  fechado: {
    texto: "No momento o site recebe novas contas só por convite.",
  },
  entrar: "Já tenho conta",
} as const;

export const TEMA_NA_APRESENTACAO = {
  texto:
    "Um Tema reúne Estudos, notas sobre o texto e Fontes. As notas do Sermão do Monte são abertas, sem conta.",
  link: "Conhecer o Tema Sermão do Monte",
} as const;
