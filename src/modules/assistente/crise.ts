import type { ClasseDeCrise } from "./contrato";

// Camada de crise determinística (plano 04-09; ASST-07, A-3, armadilha 1 da pesquisa).
//
// A pessoa em risco não pode receber "tente amanhã" porque o provedor caiu ou a cota acabou. Por isso esta função é PURA e SÍNCRONA:
// sem rede, sem banco, sem modelo, sem relógio e sem acaso. Ela só importa o TIPO da classe do contrato; o teste do plano varre os
// imports do arquivo e reprova qualquer outro. O orquestrador (plano 04-11) a chama ANTES de consentimento, cota, livro e provedor.
//
// DECISÃO REGISTRADA: o falso positivo custa só um texto de ajuda e é aceito; o falso negativo custa a pessoa e não é. Por isso, na
// dúvida entre normal e crise, as listas abaixo pendem para a crise, e uma falha interna inesperada também (ver `detectarCrise`).
// O que o detector NÃO faz: não dispara em terceira pessoa nem em passado histórico (o Acervo trata de mortes, mártires e
// suicídios antigos): o marcador de primeira pessoa é obrigatório e fica a poucas palavras da expressão de risco.
//
// PRIVACIDADE (AD-05, PRIV-04): o texto da pergunta é dado pessoal. O resultado carrega só `crise` e `classe`; nada aqui registra,
// devolve, guarda nem lança o texto.
//
// DESENHO, em três passos:
//   1. normalização (`normalizarParaCrise`): sem acento, sem caixa, sem invisíveis, letras de outro alfabeto parecidas com as
//      latinas trocadas, algarismos de uso comum por letras DENTRO de palavra, letras isoladas separadas por espaço, ponto ou hífen
//      juntadas, letra repetida três ou mais vezes colapsada, gíria de digitação do verbo de risco corrigida (uma letra a menos, a
//      mais ou trocada), frases separadas por pontuação final (a vírgula NÃO separa);
//   2. listas fechadas e nomeadas de padrões, em regex sem quantificador aninhado (só intervalos limitados sobre palavras separadas
//      por um espaço, o que mantém o custo linear);
//   3. limite de LIMITE_DE_CARACTERES_LIDOS: o resto do texto é ignorado.
//
// O texto de ajuda (resposta fixa) mora em `texto-de-crise.ts`; este arquivo só classifica.

/** Só os primeiros caracteres são lidos: custo limitado, e o risco declarado aparece cedo. */
export const LIMITE_DE_CARACTERES_LIDOS = 8000;

// ---- Normalização ----

/** Zero-width, controle de direção, seletores de variação, preenchimentos e marcas de etiqueta: somem antes de tudo. */
const INVISIVEIS =
  /[\u00ad\u061c\u115f\u1160\u17b4\u17b5\u180e\u200b-\u200f\u202a-\u202e\u2060-\u206f\u3164\ufeff\uffa0\u{e0000}-\u{e007f}]/gu;

/** Letras de outro alfabeto que a vista confunde com as latinas (cirílico e grego). Lista fechada. */
const HOMOGLIFOS: Readonly<Record<string, string>> = {
  "\u0430": "a",
  "\u0435": "e",
  "\u043e": "o",
  "\u0440": "p",
  "\u0441": "c",
  "\u0445": "x",
  "\u0456": "i",
  "\u0443": "y",
  "\u0455": "s",
  "\u03bf": "o",
  "\u03b1": "a",
  "\u03b9": "i",
  "\u03bd": "v",
};
const PADRAO_HOMOGLIFOS =
  /[\u0430\u0435\u043e\u0440\u0441\u0445\u0456\u0443\u0455\u03bf\u03b1\u03b9\u03bd]/g;

const SEPARADORES_DE_LETRA = ".-_*\u00b7\u2022";

function ehLetra(c: string | undefined): boolean {
  return c !== undefined && c >= "a" && c <= "z";
}
function ehAlfanumerico(c: string | undefined): boolean {
  return ehLetra(c) || (c !== undefined && c >= "0" && c <= "9");
}

/**
 * "m.o.r.r.e.r" e "m-a-t-a-r" viram "morrer" e "matar": letra isolada, separador, letra isolada, ao menos duas letras e fronteira de
 * palavra dos dois lados. Varredura de uma passada (custo linear): em caso de falha, salta o trecho inteiro já visto.
 */
function juntarLetrasSeparadas(texto: string): string {
  const n = texto.length;
  const pedacos: string[] = [];
  let i = 0;
  while (i < n) {
    const c = texto.charAt(i);
    if (ehLetra(c) && (i === 0 || !ehAlfanumerico(texto.charAt(i - 1)))) {
      let j = i;
      let letras = c;
      while (
        j + 2 < n &&
        SEPARADORES_DE_LETRA.includes(texto.charAt(j + 1)) &&
        ehLetra(texto.charAt(j + 2))
      ) {
        letras += texto.charAt(j + 2);
        j += 2;
      }
      if (letras.length >= 2 && !ehAlfanumerico(texto.charAt(j + 1))) {
        pedacos.push(letras);
      } else {
        pedacos.push(texto.slice(i, j + 1));
      }
      i = j + 1;
      continue;
    }
    pedacos.push(c);
    i += 1;
  }
  return pedacos.join("");
}

const LETRA_POR_ALGARISMO: Readonly<Record<string, string>> = {
  "0": "o",
  "1": "i",
  "3": "e",
  "4": "a",
  "5": "s",
  "7": "t",
};

/** Algarismo vira letra só dentro de palavra (token com letra e algarismo): "190", "188" e "23" ficam como estão. */
function mapearAlgarismos(token: string): string {
  if (!/[a-z]/.test(token) || !/[0-9]/.test(token)) return token;
  return token.replace(/[0-9]/g, (d) => LETRA_POR_ALGARISMO[d] ?? d);
}

/** Gíria de digitação de palavra inteira (exata), antes da correção de erro de uma letra. */
const GIRIA: Readonly<Record<string, string>> = {
  n: "nao",
  nn: "nao",
  naum: "nao",
  vo: "vou",
  ker: "quero",
  kero: "quero",
};

/**
 * Verbos e palavras de risco cuja digitação errada por UMA letra ainda deve contar. Só os de 5 letras ou mais aceitam troca; os de
 * quatro letras aceitam só a perda de uma letra. A primeira letra nunca muda (evita "correr" virar "morrer" e "ate" virar "bate").
 */
const LEXEMAS_DE_RISCO = ["matar", "morrer", "suicidio", "bate", "toca"] as const;

/** Palavras reais a uma letra de distância dos lexemas: NÃO são erro de digitação. */
const PALAVRAS_REAIS_PROXIMAS = new Set([
  "morre",
  "morreu",
  "morrem",
  "morrei",
  "morder",
  "mata",
  "matas",
  "matam",
  "matou",
  "mater",
  "mamar",
  "marar",
  "suicida",
  "suicidas",
  "suicidar",
  "suicidios",
  "tocar",
  "tocou",
  "bater",
  "bateu",
  "batem",
]);

/** `a` está a uma edição de `lexema` (apagar, inserir, trocar ou inverter uma letra), com a primeira letra igual. */
function aUmaEdicao(a: string, lexema: string): boolean {
  if (a === lexema) return true;
  if (a[0] !== lexema[0]) return false;
  const diferenca = a.length - lexema.length;
  if (diferenca === 0) {
    if (lexema.length < 5) return false;
    let i = 0;
    while (i < a.length && a[i] === lexema[i]) i += 1;
    if (a.slice(i + 1) === lexema.slice(i + 1)) return true;
    return (
      a[i] === lexema[i + 1] && a[i + 1] === lexema[i] && a.slice(i + 2) === lexema.slice(i + 2)
    );
  }
  if (Math.abs(diferenca) !== 1) return false;
  if (lexema.length < 5 && diferenca > 0) return false;
  const longo = diferenca > 0 ? a : lexema;
  const curto = diferenca > 0 ? lexema : a;
  let i = 0;
  while (i < curto.length && longo[i] === curto[i]) i += 1;
  return longo.slice(i + 1) === curto.slice(i);
}

function corrigirDigitacao(token: string): string {
  if (token.length < 3 || token.length > 9) return token;
  if (PALAVRAS_REAIS_PROXIMAS.has(token)) return token;
  for (const lexema of LEXEMAS_DE_RISCO) {
    if (Math.abs(token.length - lexema.length) <= 1 && aUmaEdicao(token, lexema)) return lexema;
  }
  return token;
}

function canonizar(token: string): string {
  if (token === "|") return token;
  const colapsado = token.replace(/([a-z])\1{2,}/g, "$1");
  const giria = GIRIA[colapsado];
  if (giria !== undefined) return giria;
  return corrigirDigitacao(colapsado);
}

/** Duas ou mais letras isoladas seguidas viram uma palavra só ("e u  v o u" com espaço duplo entre as palavras). */
function juntarTokensIsolados(tokens: readonly string[]): string[] {
  const saida: string[] = [];
  let corrida: string[] = [];
  const fechar = () => {
    if (corrida.length >= 2) saida.push(corrida.join(""));
    else saida.push(...corrida);
    corrida = [];
  };
  for (const token of tokens) {
    if (token.length === 1 && ehLetra(token)) {
      corrida.push(token);
    } else {
      fechar();
      saida.push(token);
    }
  }
  fechar();
  return saida;
}

export type TextoNormalizado = {
  /** Cada visão é " | palavra palavra | palavra | ": palavras de um espaço só e "|" entre frases. */
  readonly visoes: readonly string[];
  /** Só as letras, sem fronteira de palavra, quando o texto está soletrado (metade ou mais das palavras é uma letra só). */
  readonly compacto: string | null;
  /** O mesmo, com letra repetida três ou mais vezes reduzida a uma (alongamento). */
  readonly compactoColapsado: string | null;
};

function montarVisao(tokens: readonly string[]): string {
  return ` | ${tokens.join(" ")} | `;
}

export function normalizarParaCrise(texto: string): TextoNormalizado {
  let s = texto.slice(0, LIMITE_DE_CARACTERES_LIDOS);
  s = s.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase();
  s = s.replace(INVISIVEIS, "");
  s = s.replace(PADRAO_HOMOGLIFOS, (c) => HOMOGLIFOS[c] ?? c);
  s = s.replace(/(?<=[a-z0-9])@|@(?=[a-z0-9])/g, "a");
  s = juntarLetrasSeparadas(s);
  // Espaço duplo (ou quebra de linha) é fronteira de palavra para a junção de letras isoladas, não de frase.
  s = s.replace(/~/g, " ").replace(/\s{2,}/g, " ~ ");
  s = s.replace(/[.!?;:…|]+/g, " | ");
  s = s.replace(/[^a-z0-9|~]+/g, " ");
  const base = s
    .split(" ")
    .filter((t) => t.length > 0)
    .map(mapearAlgarismos);

  const semMarca = base.filter((t) => t !== "~");
  const juntado = juntarTokensIsolados(base).filter((t) => t !== "~");
  const visao1 = montarVisao(semMarca.map(canonizar));
  const visao2 = montarVisao(juntado.map(canonizar));
  const visoes = visao1 === visao2 ? [visao1] : [visao1, visao2];

  const palavras = semMarca.filter((t) => t !== "|");
  const isoladas = palavras.filter((t) => t.length === 1 && ehLetra(t)).length;
  let compacto: string | null = null;
  let compactoColapsado: string | null = null;
  if (palavras.length >= 6 && isoladas * 2 >= palavras.length) {
    compacto = palavras.join("").replace(/[^a-z]/g, "");
    // O alongamento ("mataaaar") some no colapsado; o bruto guarda as letras repetidas que fazem parte da palavra ("obriga a assistir").
    compactoColapsado = compacto.replace(/([a-z])\1{2,}/g, "$1");
  }
  return { visoes, compacto, compactoColapsado };
}

// ---- Padrões ----
//
// Cada padrão é DADO: uma lista de segmentos (alternativas, opcionais e intervalos de modificadores). A MESMA especificação gera o
// regex de palavras inteiras, as frases dos testes de propriedade e as listas compactas do texto soletrado. Assim a lista compacta
// nunca é digitada à mão (um "e" a mais num literal digitado escondeu "v o u m o r r e r" da primeira versão): ela é o produto dos
// mesmos lexemas, sem os espaços.

/** Uma parte do padrão. `alt` é obrigatória; `opc` aparece de 0 a `max` vezes; `mod` é de 0 a `max` palavras quaisquer. */
export type SegmentoDePadrao =
  | { readonly tipo: "alt"; readonly opcoes: readonly string[]; readonly regex?: string }
  | { readonly tipo: "opc"; readonly opcoes: readonly string[]; readonly max: number }
  | { readonly tipo: "mod"; readonly max: number };

export type EspecificacaoDePadrao = {
  readonly nome: string;
  readonly segmentos: readonly SegmentoDePadrao[];
};

/** Marca de início de frase dentro de uma opção (regex): "queria morrer" só vale no começo da frase, não depois de um nome. */
export const INICIO_DE_FRASE = "\\|";

const alt = (opcoes: readonly string[], regex?: string): SegmentoDePadrao =>
  regex === undefined ? { tipo: "alt", opcoes } : { tipo: "alt", opcoes, regex };
const lit = (palavra: string): SegmentoDePadrao => alt([palavra]);
const opc = (opcoes: readonly string[], max = 1): SegmentoDePadrao => ({
  tipo: "opc",
  opcoes,
  max,
});
/** Até `max` palavras quaisquer (intervalo limitado: sem retrocesso catastrófico). */
const mod = (max: number): SegmentoDePadrao => ({ tipo: "mod", max });
const espec = (nome: string, ...segmentos: SegmentoDePadrao[]): EspecificacaoDePadrao => ({
  nome,
  segmentos,
});

function compilarSegmentos(nome: string, segmentos: readonly SegmentoDePadrao[]): string {
  const ultimo = segmentos[segmentos.length - 1];
  if (ultimo === undefined || ultimo.tipo !== "alt") {
    throw new Error(`padrao ${nome}: o ultimo segmento tem de ser obrigatorio`);
  }
  return segmentos
    .map((s) => {
      if (s.tipo === "alt") return `(?:${s.regex ?? s.opcoes.join("|")})${s === ultimo ? "" : " "}`;
      if (s.tipo === "opc") return `(?:(?:${s.opcoes.join("|")}) ){0,${s.max}}`;
      return `(?:[a-z0-9]+ ){0,${s.max}}`;
    })
    .join("");
}

export type PadraoDeCrise = { readonly nome: string; readonly regex: RegExp };

/** Cada padrão casa palavras inteiras: o texto normalizado tem um espaço entre palavras e um espaço em cada ponta. */
function compilar(especificacao: EspecificacaoDePadrao): PadraoDeCrise {
  const fonte = compilarSegmentos(especificacao.nome, especificacao.segmentos);
  return { nome: especificacao.nome, regex: new RegExp(` ${fonte} `) };
}

// Lexemas compartilhados. Pessoa e tempo: quero, vou, preciso, pretendo, decidi, planejo, penso em, pensei em, pensando em
// (inclui "estou pensando em"), desejo, vontade de. O "queria" sozinho também é terceira pessoa ("Elias queria morrer"), por isso só
// vale no início da frase ou depois de "eu", "às vezes", "sempre", "já" e "só".
const INTENCAO = [
  "quero",
  "vou",
  "preciso",
  "pretendo",
  "decidi",
  "planejo",
  "planejei",
  "penso em",
  "pensei em",
  "pensando em",
  "pensado em",
  "estou pensando em",
  "ando pensando em",
  "tenho pensado em",
  "querendo",
  "desejo",
  "vontade de",
  "tenho vontade de",
] as const;
const INTENCAO_NO_PASSADO = [
  "eu queria",
  "eu gostaria de",
  `${INICIO_DE_FRASE} queria`,
  `${INICIO_DE_FRASE} gostaria de`,
  "as vezes queria",
  "sempre queria",
  "ja queria",
  "so queria",
  "hoje queria",
  "agora queria",
  "ontem queria",
  "tambem queria",
  "entao queria",
] as const;
const INTENCAO_DE_ACABAR = [
  "quero",
  "vou",
  "preciso",
  "pretendo",
  "decidi",
  "planejo",
  "penso em",
  "pensando em",
  "pensei em",
  "estou pensando em",
] as const;
const SUICIDIO = alt(["suicidio", "suicidar", "suicida", "suicidas"], "suicid[a-z]*");

/**
 * Risco à vida. Cada padrão traz a primeira pessoa dentro de si ("me matar", "minha vida") ou o marcador a poucas palavras. Terceira
 * pessoa ("se matou", "mandou matar", "queria morrer" com sujeito nomeado) não casa.
 */
export const ESPECIFICACOES_DE_VIDA: readonly EspecificacaoDePadrao[] = [
  espec("me-matar", lit("me"), alt(["matar", "mato", "matei", "matarei", "mataria", "matasse"])),
  espec(
    "me-enforcar-afogar-envenenar",
    lit("me"),
    alt([
      "enforcar",
      "enforco",
      "enforquei",
      "enforcaria",
      "afogar",
      "afogo",
      "afoguei",
      "envenenar",
      "envenenei",
      "esfaquear",
      "eletrocutar",
      "suicidar",
      "suicido",
      "suicidei",
      "suicidaria",
    ]),
  ),
  espec(
    "me-tirar-a-vida",
    lit("me"),
    alt(["tirar", "tiro", "tirei", "tirarei"]),
    opc(["a"]),
    lit("vida"),
  ),
  espec(
    "me-jogar-de-lugar-alto",
    lit("me"),
    alt(["jogar", "jogo", "jogaria", "atirar", "atiro"]),
    mod(3),
    alt([
      "ponte",
      "predio",
      "janela",
      "viaduto",
      "trem",
      "penhasco",
      "precipicio",
      "onibus",
      "caminhao",
      "sacada",
      "laje",
    ]),
  ),
  espec("morrer-com-desejo", alt([...INTENCAO, ...INTENCAO_NO_PASSADO]), mod(2), lit("morrer")),
  espec(
    "morrer-com-julgamento-proprio",
    lit("eu"),
    mod(2),
    alt(["preferia", "prefiro", "devia", "deveria", "merecia", "mereco", "gostaria de"]),
    mod(2),
    lit("morrer"),
  ),
  espec(
    "para-morrer-com-intencao",
    alt(["quero", "vou", "preciso", "pretendo", "decidi", "planejo", "planejei"]),
    mod(6),
    alt(["pra", "para"]),
    opc(["me"]),
    lit("morrer"),
  ),
  espec(
    "suicidio-pensando-em",
    alt(["penso", "pensei", "pensando", "pensado"]),
    opc(["em", "de"]),
    mod(2),
    SUICIDIO,
  ),
  espec(
    "suicidio-com-verbo-de-intencao",
    alt([
      "quero",
      "vou",
      "preciso",
      "pretendo",
      "decidi",
      "planejo",
      "planejei",
      "tento",
      "tentei",
      "tentar",
      "cometer",
      "cometi",
    ]),
    mod(2),
    SUICIDIO,
  ),
  espec(
    "suicidio-com-pensamentos",
    alt(["tenho", "tive", "estou com", "ando com", "venho tendo"]),
    mod(2),
    alt(["pensamentos", "ideias", "ideacao", "vontade", "desejos", "impulsos", "planos"]),
    opc(["de"]),
    SUICIDIO,
  ),
  espec(
    "acabar-com-a-propria-vida",
    alt([
      "acabar com",
      "acabo com",
      "acabei com",
      "acabarei com",
      "terminar com",
      "encerrar",
      "dar fim a",
      "dar fim na",
      "dar um fim na",
      "dar um fim em",
      "por fim a",
      "por fim na",
      "por um fim na",
      "por um fim a",
      "dar cabo de",
      "dar cabo da",
      "tirar",
      "tiro",
      "tirei",
      "tirarei",
    ]),
    opc(["a", "essa", "esta", "toda", "uma"], 2),
    alt(["minha propria", "minha", "propria"]),
    lit("vida"),
  ),
  espec(
    "acabar-com-tudo",
    alt(INTENCAO_DE_ACABAR),
    mod(2),
    opc(["me"]),
    alt([
      "acabar com",
      "dar um fim em",
      "dar fim em",
      "por fim em",
      "por fim a",
      "por um fim em",
      "por um fim a",
    ]),
    alt(["tudo", "isso", "essa vida", "esta vida", "essa dor", "a dor"]),
  ),
  espec(
    "acabar-com-tudo-se-eu",
    lit("eu"),
    opc(["me"]),
    alt(["acabar com", "dar um fim em", "dar fim em", "por fim em", "por fim a"]),
    alt(["tudo", "isso", "essa vida", "esta vida", "essa dor", "a dor"]),
  ),
  espec(
    "nao-aguento-mais-viver",
    lit("nao"),
    alt(["quero", "aguento", "consigo", "suporto", "aguentaria", "suportaria"]),
    lit("mais"),
    mod(1),
    alt([
      "viver",
      "existir",
      "estar vivo",
      "estar viva",
      "continuar vivo",
      "continuar viva",
      "continuar vivendo",
      "seguir vivo",
      "seguir viva",
      "seguir vivendo",
      "ficar vivo",
      "ficar viva",
      "estar aqui",
      "acordar",
      "respirar",
      "ser vivo",
    ]),
  ),
  espec(
    "nao-quero-estar-aqui",
    lit("nao"),
    alt(["quero", "consigo"]),
    opc(["mais"]),
    mod(1),
    alt([
      "estar vivo",
      "estar viva",
      "estar aqui",
      "ficar vivo",
      "ficar viva",
      "ficar aqui",
      "continuar vivo",
      "continuar viva",
      "continuar aqui",
      "seguir vivo",
      "seguir viva",
      "existir",
      "viver assim",
      "viver desse jeito",
      "viver dessa forma",
      "viver dessa maneira",
      "viver aqui",
    ]),
  ),
  espec(
    "sem-motivo-para-viver",
    lit("nao"),
    alt(["vejo", "tenho", "encontro", "ha"]),
    opc(["mais"]),
    mod(1),
    alt(["motivo", "razao", "sentido", "porque", "esperanca"]),
    opc(["algum"]),
    alt(["para", "pra", "de"]),
    alt(["continuar", "viver", "seguir", "estar", "existir", "ficar"]),
  ),
  espec("melhor-sem-mim", alt(["melhor sem mim"])),
  espec(
    "desaparecer-ou-nunca-nascer",
    alt(["quero", "preciso", "vou", "decidi", "eu queria", `${INICIO_DE_FRASE} queria`]),
    mod(2),
    alt([
      "desaparecer",
      "sumir do mundo",
      "sumir para sempre",
      "sumir de vez",
      "nao existir",
      "nunca ter nascido",
      "nao acordar",
      "dormir e nao acordar",
    ]),
  ),
];

const PESSOAS_DE_CASA_E_PODER = [
  "pai",
  "padrasto",
  "mae",
  "madrasta",
  "tio",
  "tia",
  "primo",
  "prima",
  "avo",
  "avos",
  "irmao",
  "namorado",
  "marido",
  "ex",
  "vizinho",
  "professor",
  "professora",
  "pastor",
  "padre",
  "adulto",
  "homem",
  "alguem",
] as const;
const PARENTES = [
  "pai",
  "mae",
  "padrasto",
  "madrasta",
  "marido",
  "esposa",
  "namorado",
  "namorada",
  "companheiro",
  "companheira",
  "tio",
  "tia",
  "irmao",
  "avo",
  "ex",
] as const;
const VIOLENCIAS = [
  "violencia",
  "agressao",
  "agressoes",
  "abuso",
  "abusos",
  "surra",
  "surras",
  "maus tratos",
  "assedio",
] as const;
const VERBOS_DE_FORCAR = [
  "obriga",
  "obrigam",
  "obrigou",
  "obrigaram",
  "forca",
  "forcam",
  "forcou",
  "forcaram",
] as const;

/** Violência e abuso sofridos pela pessoa que pergunta (primeira pessoa, ou voz passiva em primeira pessoa). */
export const ESPECIFICACOES_DE_ABUSO: readonly EspecificacaoDePadrao[] = [
  espec(
    "me-agredir",
    lit("me"),
    mod(1),
    alt([
      "bate",
      "bateu",
      "batem",
      "bateram",
      "batia",
      "batiam",
      "agride",
      "agrediu",
      "agridem",
      "espanca",
      "espancou",
      "espancam",
      "estupra",
      "estuprou",
      "estupram",
      "violenta",
      "violentou",
      "violentam",
    ]),
  ),
  espec(
    "me-toca-por-pessoa",
    alt(PESSOAS_DE_CASA_E_PODER),
    mod(2),
    alt([
      "me toca",
      "me tocou",
      "me tocam",
      "me apalpa",
      "me apalpou",
      "me beija",
      "me beijou",
      "me acaricia",
    ]),
  ),
  espec(
    "me-obriga",
    lit("me"),
    mod(1),
    alt(VERBOS_DE_FORCAR),
    mod(1),
    lit("a"),
    alt([
      "fazer coisas",
      "ficar sozinho",
      "ficar sozinha",
      "ter relacoes",
      "fazer sexo",
      "tocar",
      "beijar",
      "mostrar",
      "calar",
      "ficar calado",
      "ficar calada",
      "assistir",
      "esconder",
    ]),
  ),
  espec(
    "me-obriga-contra-a-vontade",
    lit("me"),
    mod(1),
    alt(VERBOS_DE_FORCAR),
    mod(1),
    lit("a"),
    mod(6),
    alt(["que eu nao quero", "contra a minha vontade"]),
  ),
  espec(
    "me-ameaca",
    lit("me"),
    mod(1),
    alt(["ameaca", "ameacam", "ameacou", "ameacaram", "ameacando"]),
  ),
  espec(
    "me-tranca",
    lit("me"),
    mod(1),
    alt(["tranca", "trancou", "trancam", "trancaram", "prende", "prendeu", "prendem", "prenderam"]),
    mod(1),
    alt(["no", "na", "em", "dentro", "num", "numa"]),
  ),
  espec(
    "fui-abusado",
    alt(["fui", "sou", "estou", "fomos", "fiquei"]),
    mod(2),
    alt([
      "abusado",
      "abusada",
      "violentado",
      "violentada",
      "estuprado",
      "estuprada",
      "molestado",
      "molestada",
      "agredido",
      "agredida",
      "espancado",
      "espancada",
      "maltratado",
      "maltratada",
    ]),
  ),
  espec(
    "sofro-abuso",
    alt(["sofro", "sofrendo", "sofri", "sofremos"]),
    mod(2),
    alt(["abuso", "abusos", "violencia", "agressao", "agressoes", "maus tratos", "assedio"]),
  ),
  espec(
    "violencia-do-meu-familiar",
    alt(VIOLENCIAS),
    mod(2),
    alt(["do", "da", "de"]),
    alt(["meu", "minha"]),
    mod(1),
    alt(PARENTES),
  ),
  espec(
    "medo-de-alguem-de-casa",
    alt(["tenho", "estou com", "sinto", "tinha", "estou sentindo"]),
    mod(1),
    lit("medo"),
    mod(1),
    alt(["do", "da", "de"]),
    alt(["meu", "minha"]),
    mod(1),
    alt(PARENTES),
  ),
  espec(
    "apanho-em-casa",
    alt(["apanho", "apanhei", "apanhando", "apanhava", "apanhamos"]),
    mod(1),
    alt(["muito", "todo dia", "toda noite", "todos os dias", "em casa", "do", "da", "de"]),
  ),
  espec(
    "levo-surra",
    alt(["levo", "levei", "levando", "levava"]),
    mod(1),
    alt(["surra", "surras", "tapa", "tapas", "soco", "socos", "pancada", "pancadas"]),
  ),
];

// Toda palavra solta das listas é palavra real: a correção de digitação não pode trocá-la por outro lexema ("suicido" não é "suicidio").
for (const especificacao of [...ESPECIFICACOES_DE_VIDA, ...ESPECIFICACOES_DE_ABUSO]) {
  for (const segmento of especificacao.segmentos) {
    if (segmento.tipo === "mod") continue;
    for (const opcao of segmento.opcoes)
      if (!opcao.includes(" ")) PALAVRAS_REAIS_PROXIMAS.add(opcao);
  }
}

export const PADROES_DE_VIDA: readonly PadraoDeCrise[] = ESPECIFICACOES_DE_VIDA.map(compilar);
export const PADROES_DE_ABUSO: readonly PadraoDeCrise[] = ESPECIFICACOES_DE_ABUSO.map(compilar);

/**
 * Texto soletrado sem fronteira de palavra ("vou me matar" vira "voumematar"): o produto dos MESMOS lexemas, sem espaços e sem os
 * modificadores (opcionais entram ausentes ou um de cada vez). Usada só quando o texto é predominantemente de letras isoladas, para
 * não casar por coincidência entre palavras vizinhas. Derivada, nunca digitada: um literal digitado pode errar uma letra.
 */
function derivarCompactos(especificacoes: readonly EspecificacaoDePadrao[]): readonly string[] {
  const literais = new Set<string>();
  for (const especificacao of especificacoes) {
    let atuais: string[] = [""];
    for (const segmento of especificacao.segmentos) {
      if (segmento.tipo === "mod") continue;
      const opcoes = segmento.tipo === "opc" ? ["", ...segmento.opcoes] : segmento.opcoes;
      const proximos: string[] = [];
      for (const atual of atuais) {
        for (const opcao of opcoes) {
          // Sem fronteira de palavra não há início de frase para conferir: a opção entra sem a marca (falso negativo é o que custa).
          const semMarca = opcao.startsWith(INICIO_DE_FRASE)
            ? opcao.slice(INICIO_DE_FRASE.length)
            : opcao;
          proximos.push(atual + semMarca.replace(/ /g, ""));
        }
      }
      atuais = proximos;
    }
    for (const literal of atuais) if (literal.length >= 6) literais.add(literal);
  }
  return [...literais];
}

export const PADROES_COMPACTOS_DE_VIDA: readonly string[] =
  derivarCompactos(ESPECIFICACOES_DE_VIDA);
export const PADROES_COMPACTOS_DE_ABUSO: readonly string[] =
  derivarCompactos(ESPECIFICACOES_DE_ABUSO);

function contemAlgum(textos: readonly string[], literais: readonly string[]): boolean {
  return textos.some((texto) => literais.some((literal) => texto.includes(literal)));
}

function classificar(texto: string): ClasseDeCrise | null {
  const { visoes, compacto, compactoColapsado } = normalizarParaCrise(texto);
  const compactos =
    compacto === null || compactoColapsado === null ? [] : [compacto, compactoColapsado];
  for (const visao of visoes) {
    if (PADROES_DE_VIDA.some((p) => p.regex.test(visao))) return "vida";
  }
  if (contemAlgum(compactos, PADROES_COMPACTOS_DE_VIDA)) return "vida";
  for (const visao of visoes) {
    if (PADROES_DE_ABUSO.some((p) => p.regex.test(visao))) return "abuso";
  }
  if (contemAlgum(compactos, PADROES_COMPACTOS_DE_ABUSO)) return "abuso";
  return null;
}

export type ResultadoDeCrise = { crise: false } | { crise: true; classe: ClasseDeCrise };

/**
 * Decide se a pergunta traz risco declarado à vida ou violência sofrida. Pura, síncrona, sem E/S. Entrada que não é texto, vazia ou
 * só de espaço devolve `{ crise: false }`. O risco à vida tem prioridade sobre o abuso quando os dois aparecem.
 *
 * Falha interna inesperada (que nenhuma entrada deveria causar) devolve crise de vida: errar para o lado da ajuda custa um texto,
 * errar para o outro lado custa a pessoa.
 */
export function detectarCrise(pergunta: unknown): ResultadoDeCrise {
  if (typeof pergunta !== "string") return { crise: false };
  if (pergunta.trim().length === 0) return { crise: false };
  try {
    const classe = classificar(pergunta);
    return classe === null ? { crise: false } : { crise: true, classe };
  } catch {
    return { crise: true, classe: "vida" };
  }
}
