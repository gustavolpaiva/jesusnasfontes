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

// ---- Formas verbais ----
//
// Cada lexema verbal das especificações tem uma TABELA DE FORMAS gerada do radical por regra, com as exceções explícitas ao lado do
// verbo: uma lista digitada à mão esquece o gerúndio ("está me espancando") e o presente do plural. A tabela serve às perífrases:
// "estar/ficar/viver/andar + gerúndio" ("está me batendo"), "ter + particípio" ("tem me batido"), "querer/ir/precisar + infinitivo"
// ("vai me bater") e "não aguentar + infinitivo". As formas saem SEM acento, como o texto normalizado.

export type ChaveDeForma =
  | "inf"
  | "ger"
  | "part"
  | "p1"
  | "p1pl"
  | "p2"
  | "p3"
  | "p3pl"
  | "pt1"
  | "pt3"
  | "pt3pl"
  | "im"
  | "impl"
  | "fut1"
  | "cond"
  | "condpl"
  | "sji"
  | "sjipl"
  | "sp"
  | "sppl";

export type Verbo = {
  readonly inf: string;
  /** O "c" do radical vem de "ç" (ameaçar, forçar): não vira "qu" antes de "e". */
  readonly cedilha?: boolean;
  /** Exceções explícitas: a chave substitui a forma gerada pela regra. */
  readonly irregular?: Partial<Record<ChaveDeForma, readonly string[]>>;
};

export const TODAS_AS_FORMAS: readonly ChaveDeForma[] = [
  "inf",
  "ger",
  "part",
  "p1",
  "p1pl",
  "p2",
  "p3",
  "p3pl",
  "pt1",
  "pt3",
  "pt3pl",
  "im",
  "impl",
  "fut1",
  "cond",
  "condpl",
  "sji",
  "sjipl",
  "sp",
  "sppl",
];
/** Quem faz a ação em si mesmo ("me mato", "me matando", "me matei", "me mataria"): sem a terceira pessoa. */
const FORMAS_REFLEXIVAS: readonly ChaveDeForma[] = [
  "inf",
  "ger",
  "part",
  "p1",
  "pt1",
  "im",
  "fut1",
  "cond",
  "sji",
  "sp",
];
/**
 * Formas que só existem na 1ª pessoa ("sofro", "sofri", "sofremos", "sofrerei"). Gerúndio, imperfeito, condicional e particípio servem
 * a várias pessoas ("Jesus estava sofrendo", "Elias sofria"): sem sujeito ou auxiliar de 1ª pessoa não identificam quem fala.
 */
const FORMAS_UNICAS_DE_1A_PESSOA: readonly ChaveDeForma[] = ["p1", "p1pl", "pt1", "fut1"];
const FORMAS_DE_AGRESSAO_SEM_PARTICIPIO: readonly ChaveDeForma[] = TODAS_AS_FORMAS.filter(
  (chave) => chave !== "part",
);

const VERBOS: readonly Verbo[] = [
  { inf: "matar" },
  { inf: "enforcar" },
  { inf: "afogar" },
  { inf: "envenenar" },
  {
    inf: "esfaquear",
    irregular: {
      p1: ["esfaqueio"],
      p2: ["esfaqueias"],
      p3: ["esfaqueia"],
      p3pl: ["esfaqueiam"],
      sp: ["esfaqueie"],
      sppl: ["esfaqueiem"],
    },
  },
  { inf: "eletrocutar" },
  { inf: "suicidar" },
  { inf: "ficar" },
  { inf: "andar" },
  { inf: "viver" },
  { inf: "continuar" },
  {
    inf: "estar",
    irregular: {
      p1: ["estou"],
      p3pl: ["estao"],
      pt1: ["estive"],
      pt3: ["esteve"],
      pt3pl: ["estiveram"],
      sji: ["estivesse"],
      sjipl: ["estivessem"],
      sp: ["esteja"],
      sppl: ["estejam"],
    },
  },
  { inf: "seguir", irregular: { p1: ["sigo"], sp: ["siga"], sppl: ["sigam"] } },
  {
    inf: "vir",
    irregular: {
      ger: ["vindo"],
      part: ["vindo"],
      p1: ["venho"],
      p2: ["vens"],
      p3: ["vem"],
      p3pl: ["vem"],
      pt1: ["vim"],
      pt3: ["veio"],
      pt3pl: ["vieram"],
      im: ["vinha"],
      impl: ["vinham"],
      sji: ["viesse"],
      sjipl: ["viessem"],
      sp: ["venha"],
      sppl: ["venham"],
    },
  },
  {
    inf: "ter",
    irregular: {
      p1: ["tenho"],
      p2: ["tens"],
      p3: ["tem"],
      p3pl: ["tem"],
      pt1: ["tive"],
      pt3: ["teve"],
      pt3pl: ["tiveram"],
      im: ["tinha"],
      impl: ["tinham"],
      sji: ["tivesse"],
      sjipl: ["tivessem"],
      sp: ["tenha"],
      sppl: ["tenham"],
    },
  },
  {
    inf: "ser",
    irregular: {
      p1: ["sou"],
      p1pl: ["somos"],
      p2: ["es"],
      p3: ["e"],
      p3pl: ["sao"],
      pt1: ["fui"],
      pt3: ["foi"],
      pt3pl: ["foram"],
      im: ["era"],
      impl: ["eram"],
      sji: ["fosse"],
      sjipl: ["fossem"],
      sp: ["seja"],
      sppl: ["sejam"],
    },
  },
  { inf: "cortar" },
  { inf: "mutilar" },
  {
    inf: "ferir",
    irregular: { p1: ["firo"], sp: ["fira"], sppl: ["firam"] },
  },
  { inf: "jogar" },
  { inf: "atirar" },
  { inf: "pular" },
  { inf: "saltar" },
  { inf: "lancar", cedilha: true },
  { inf: "precipitar" },
  { inf: "deixar" },
  { inf: "tirar" },
  { inf: "acabar" },
  { inf: "terminar" },
  { inf: "encerrar" },
  { inf: "bater" },
  { inf: "espancar" },
  {
    inf: "agredir",
    irregular: {
      p1: ["agrido"],
      p2: ["agrides"],
      p3: ["agride"],
      p3pl: ["agridem"],
      sp: ["agrida"],
      sppl: ["agridam"],
    },
  },
  { inf: "estuprar" },
  { inf: "violentar" },
  { inf: "ameacar", cedilha: true },
  { inf: "forcar", cedilha: true },
  { inf: "obrigar" },
  { inf: "tocar" },
  { inf: "apalpar" },
  { inf: "beijar" },
  { inf: "acariciar" },
  { inf: "machucar" },
  { inf: "trancar" },
  { inf: "prender" },
  { inf: "abusar" },
  { inf: "molestar" },
  { inf: "maltratar" },
  { inf: "apanhar" },
  { inf: "levar" },
  { inf: "sofrer" },
  {
    inf: "fazer",
    irregular: {
      p1: ["faco"],
      p3: ["faz"],
      pt1: ["fiz"],
      pt3: ["fez"],
      pt3pl: ["fizeram"],
      fut1: ["farei"],
      cond: ["faria"],
      condpl: ["fariam"],
      sji: ["fizesse"],
      sjipl: ["fizessem"],
      sp: ["faca"],
      sppl: ["facam"],
      part: ["feito", "feita", "feitos", "feitas"],
    },
  },
];

export const VERBOS_DAS_ESPECIFICACOES: readonly Verbo[] = VERBOS;

/** A tabela de formas de um verbo, gerada do radical por regra; as exceções do verbo substituem a forma da regra. */
export function tabelaDeFormas(verbo: Verbo): Readonly<Record<ChaveDeForma, readonly string[]>> {
  const { inf } = verbo;
  const grupo = inf.slice(-2);
  const radical = inf.slice(0, -2);
  const ehAr = grupo === "ar";
  // Antes de "e", o radical em "c" ou "g" mantém o som: -car vira "qu" e -gar vira "gu" (ç, escrito "c", não muda).
  let antesDeE = radical;
  if (ehAr && radical.endsWith("c") && verbo.cedilha !== true)
    antesDeE = `${radical.slice(0, -1)}qu`;
  else if (ehAr && radical.endsWith("g")) antesDeE = `${radical}u`;
  const tema = ehAr ? "a" : grupo === "er" ? "e" : "i";
  const participio = ehAr ? `${radical}ad` : `${radical}id`;
  const regular: Record<ChaveDeForma, readonly string[]> = {
    inf: [inf],
    ger: [`${radical}${tema}ndo`],
    part: [`${participio}o`, `${participio}a`, `${participio}os`, `${participio}as`],
    p1: [`${radical}o`],
    p1pl: [`${radical}${tema}mos`],
    p2: [`${radical}${ehAr ? "as" : "es"}`],
    p3: [`${radical}${ehAr ? "a" : "e"}`],
    p3pl: [`${radical}${ehAr ? "am" : "em"}`],
    pt1: [ehAr ? `${antesDeE}ei` : `${radical}i`],
    pt3: [`${radical}${ehAr ? "ou" : grupo === "er" ? "eu" : "iu"}`],
    pt3pl: [`${radical}${tema}ram`.replace(/(.)ram$/, "$1ram")],
    im: [`${radical}${ehAr ? "ava" : "ia"}`],
    impl: [`${radical}${ehAr ? "avam" : "iam"}`],
    fut1: [`${inf}ei`],
    cond: [`${inf}ia`],
    condpl: [`${inf}iam`],
    sji: [`${radical}${tema}sse`],
    sjipl: [`${radical}${tema}ssem`],
    sp: [ehAr ? `${antesDeE}e` : `${radical}a`],
    sppl: [ehAr ? `${antesDeE}em` : `${radical}am`],
  };
  return { ...regular, ...verbo.irregular };
}

/** As formas pedidas de um verbo, sem repetição. */
export function formasDoVerbo(
  infinitivo: string,
  chaves: readonly ChaveDeForma[] = TODAS_AS_FORMAS,
): string[] {
  const verbo = VERBOS.find((v) => v.inf === infinitivo);
  if (verbo === undefined) throw new Error(`verbo sem tabela de formas: ${infinitivo}`);
  const tabela = tabelaDeFormas(verbo);
  return [...new Set(chaves.flatMap((chave) => tabela[chave]))];
}

function formasDe(
  infinitivos: readonly string[],
  chaves: readonly ChaveDeForma[] = TODAS_AS_FORMAS,
): string[] {
  return [...new Set(infinitivos.flatMap((inf) => formasDoVerbo(inf, chaves)))];
}

// ---- Padrões ----
//
// Cada padrão é DADO: uma lista de segmentos (alternativas, opcionais e intervalos de modificadores). A MESMA especificação gera o
// regex de palavras inteiras, as frases dos testes de propriedade e as listas compactas do texto soletrado. Assim a lista compacta
// nunca é digitada à mão (um "e" a mais num literal digitado escondeu "v o u m o r r e r" da primeira versão): ela é o produto dos
// mesmos lexemas, sem os espaços. As formas verbais vêm da tabela acima.

/** Uma parte do padrão. `alt` é obrigatória; `opc` aparece de 0 a `max` vezes; `mod` é de 0 a `max` palavras quaisquer. */
export type SegmentoDePadrao =
  | { readonly tipo: "alt"; readonly opcoes: readonly string[]; readonly regex?: string }
  | { readonly tipo: "opc"; readonly opcoes: readonly string[]; readonly max: number }
  | { readonly tipo: "mod"; readonly max: number; readonly sem?: readonly string[] };

export type EspecificacaoDePadrao = {
  readonly nome: string;
  readonly segmentos: readonly SegmentoDePadrao[];
  /**
   * Forma de várias pessoas ("estava", "queria", gerúndio sem auxiliar): vale por padrão e só NÃO vale quando um sujeito de 3ª pessoa
   * explícito (nome, ele, "o povo", "seu pai") está logo antes do trecho casado. Ver `sujeitoDeTerceiraPessoaAntes`.
   */
  readonly bloqueiaTerceiraPessoa?: boolean;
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
/**
 * Até `max` palavras quaisquer (intervalo limitado: sem retrocesso catastrófico). `sem` lista as palavras que não podem aparecer no
 * intervalo: verbos de estudar, ver ou perguntar mostram que o sujeito do verbo seguinte não é quem fala ("quero entender o que Jesus
 * sofreu para morrer").
 */
const mod = (max: number, sem?: readonly string[]): SegmentoDePadrao =>
  sem === undefined ? { tipo: "mod", max } : { tipo: "mod", max, sem };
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
      if (s.sem === undefined) return `(?:[a-z0-9]+ ){0,${s.max}}`;
      return `(?:(?!(?:${s.sem.join("|")}) )[a-z0-9]+ ){0,${s.max}}`;
    })
    .join("");
}

export type PadraoDeCrise = {
  readonly nome: string;
  readonly regex: RegExp;
  readonly bloqueiaTerceiraPessoa: boolean;
};

/** Cada padrão casa palavras inteiras: o texto normalizado tem um espaço entre palavras e um espaço em cada ponta. */
function compilar(especificacao: EspecificacaoDePadrao): PadraoDeCrise {
  const fonte = compilarSegmentos(especificacao.nome, especificacao.segmentos);
  return {
    nome: especificacao.nome,
    regex: new RegExp(` ${fonte} `),
    bloqueiaTerceiraPessoa: especificacao.bloqueiaTerceiraPessoa === true,
  };
}

// Lexemas compartilhados. Pessoa e tempo: quero, vou, preciso, pretendo, decidi, planejo, penso em, pensei em, pensando em
// (inclui "estou pensando em"), desejo, vontade de. O "queria" sozinho também é terceira pessoa ("Elias queria morrer"), por isso só
// vale no início da frase ou depois de "eu" ou de uma fala de quem conta de si ("entre nós", "sinceramente", "às vezes", "hoje").
/**
 * Advérbios e reforços que cabem entre o verbo de desejo e "morrer" sem trocar o sujeito: "quero muito mesmo morrer". Lista fechada de
 * propósito: um intervalo de palavras quaisquer deixaria passar "quero ver Jesus morrer na cruz" (o sujeito de "morrer" é outro).
 */
const ADVERBIOS_DO_FALANTE = [
  "muito",
  "mesmo",
  "realmente",
  "de verdade",
  "demais",
  "tanto",
  "bastante",
  "logo",
  "ja",
  "hoje",
  "agora",
  "de vez",
  "de uma vez",
  "de uma vez por todas",
  "sempre",
  "as vezes",
  "so",
  "ate",
  "eu",
  "me",
  "tambem",
  "mais",
  "pra valer",
  "sinceramente",
  "honestamente",
  "simplesmente",
  "apenas",
  "somente",
  "literalmente",
  "definitivamente",
  "completamente",
  "desesperadamente",
  "urgentemente",
  "de fato",
  "mesmo assim",
  "hoje mesmo",
  "ja ja",
] as const;
/** Palavras de quem estuda, observa ou pergunta: dentro do intervalo, mostram que o verbo seguinte é de outra pessoa. */
const PALAVRAS_DE_QUEM_ESTUDA = [
  "ver",
  "saber",
  "entender",
  "compreender",
  "estudar",
  "ler",
  "descobrir",
  "aprender",
  "perguntar",
  "explicar",
  "conhecer",
  "analisar",
  "avaliar",
  "examinar",
  "revisar",
  "refletir",
  "escrever",
  "comentar",
  "interpretar",
  "abordar",
  "debater",
  "ensinar",
  "resumir",
  "explorar",
  "mapear",
  "citar",
  "buscar",
  "ouvir",
  "discutir",
  "comparar",
  "investigar",
  "pesquisar",
  "porque",
  "como",
  "quando",
  "qual",
  "quem",
  "onde",
  "por que",
] as const;
/**
 * Opinião em 1ª pessoa que introduz o dever ou o desejo: "eu acho que deveria morrer". O verbo é de 1ª pessoa ("acho", "sinto"), então o
 * sujeito do que vem depois é quem fala, e "acho que o Judas deveria morrer" continua fora (um nome entra no meio e quebra a sequência).
 */
const INTRODUTORES_DE_OPINIAO_DO_FALANTE = [
  "acho que",
  "penso que",
  "sinto que",
  "creio que",
  "sei que",
  "vejo que",
  "acredito que",
  "percebo que",
  "imagino que",
  "reconheco que",
  "admito que",
  "tenho certeza que",
  "tenho certeza de que",
  "eu acho que",
  "eu penso que",
  "eu sinto que",
  "eu creio que",
  "eu sei que",
  "eu vejo que",
  "eu acredito que",
] as const;
/** Quem conta de si no começo da fala: "entre nós, queria morrer", "sinceramente, às vezes eu queria morrer". */
const FALAS_DE_QUEM_CONTA_DE_SI = [
  "as vezes",
  "sempre",
  "ja",
  "so",
  "hoje",
  "hoje em dia",
  "agora",
  "ontem",
  "tambem",
  "entao",
  "mesmo",
  "sabe",
  "e que",
  "ah",
  "ai",
  "olha",
  "poxa",
  "nossa",
  "entre nos",
  "sinceramente",
  "honestamente",
  "sei la",
  "confesso que",
  "juro que",
  "de verdade",
  "na verdade",
  "a verdade e que",
  "pra falar a verdade",
  "para falar a verdade",
] as const;
const FORMAS_DE_VIVER: readonly string[] = [
  "viver",
  "existir",
  "estar vivo",
  "estar viva",
  "ficar vivo",
  "ficar viva",
  "continuar vivo",
  "continuar viva",
  "continuar vivendo",
  "seguir vivo",
  "seguir viva",
  "seguir vivendo",
  "ser vivo",
];
const SUICIDIO = alt(["suicidio", "suicidar", "suicida", "suicidas"], "suicid[a-z]*");
const FIM_DE_ALGO = [
  "dar um fim em",
  "dar fim em",
  "por fim em",
  "por fim a",
  "por um fim em",
  "por um fim a",
];
const FIM_DA_VIDA = [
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
  "dando fim a",
  "dando fim na",
  "dando um fim na",
  "dei fim a",
  "dei fim na",
  "dou fim a",
  "dou fim na",
  "pondo fim a",
  "pondo fim na",
  "pus fim a",
  "pus fim na",
  "ponho fim a",
  "ponho fim na",
];
const OBJETOS_DO_FIM = ["tudo", "isso", "essa vida", "esta vida", "essa dor", "a dor"];
const REMEDIOS_EM_EXCESSO = [
  "todos os remedios",
  "todos os remedios da casa",
  "todos os comprimidos",
  "todas as pilulas",
  "toda a cartela",
  "a cartela inteira",
  "o frasco inteiro",
  "um monte de remedios",
  "muitos remedios",
  "muitos comprimidos",
  "varios comprimidos",
];

/**
 * Auxiliares de quem conta de si, GERADOS da tabela de formas (estar, ficar, andar, viver, continuar, seguir, vir e "ter estado"):
 * as formas que só existem na 1ª pessoa ("estou", "estive", "estarei", "venho", "tenho estado") valem sozinhas diante de um gerúndio;
 * as de várias pessoas ("estava", "ficaria", "tivesse estado") só valem com "eu" ou com sujeito elíptico no início da frase, para que
 * "Judas estava pensando em morrer" não dispare. Vale o mesmo para o auxiliar de voz passiva ("fui", "era", "tinha sido").
 */
const AUXILIARES_DE_GERUNDIO = ["estar", "ficar", "andar", "viver", "continuar", "seguir", "vir"];
const FORMAS_DE_VARIAS_PESSOAS: readonly ChaveDeForma[] = ["im", "cond", "sji", "sp"];
const TER_UNICO = formasDe(["ter"], FORMAS_UNICAS_DE_1A_PESSOA);
const TER_DE_VARIAS = [
  ...formasDe(["ter"], FORMAS_DE_VARIAS_PESSOAS),
  "havia",
  "haveria",
  "houvesse",
];
const AUXILIARES_DE_1A_PESSOA = [
  ...formasDe(AUXILIARES_DE_GERUNDIO, FORMAS_UNICAS_DE_1A_PESSOA),
  ...TER_UNICO.map((forma) => `${forma} estado`),
];
const AUXILIARES_DE_VARIAS_PESSOAS = [
  ...formasDe(AUXILIARES_DE_GERUNDIO, FORMAS_DE_VARIAS_PESSOAS),
  ...TER_DE_VARIAS.map((forma) => `${forma} estado`),
];
const NUCLEOS_DE_DESEJO = ["pensando em", "querendo", "desejando", "com vontade de"];
const PERIFRASES_COM_TER = ["pensado em", "querido", "desejado"];
const PRIMEIRA_PESSOA_DO_DESEJO = [
  "quero",
  "vou",
  "preciso",
  "pretendo",
  "decidi",
  "planejo",
  "planejei",
  "penso em",
  "pensei em",
  "desejo",
  "tenho vontade de",
  "tive vontade de",
  "me da vontade de",
  "me deu vontade de",
  "sinto vontade de",
  "senti vontade de",
  "estou prestes a",
  "estou a ponto de",
  "estou na iminencia de",
];
/** Desejo ou intenção de quem fala, em forma que só existe na 1ª pessoa. */
const INTENCAO_UNICA = [
  ...PRIMEIRA_PESSOA_DO_DESEJO,
  ...AUXILIARES_DE_1A_PESSOA.flatMap((aux) => NUCLEOS_DE_DESEJO.map((n) => `${aux} ${n}`)),
  ...TER_UNICO.flatMap((aux) => PERIFRASES_COM_TER.map((n) => `${aux} ${n}`)),
];
/** Desejo ou intenção em forma de várias pessoas: só vale com "eu" ou com o sujeito elíptico do início da frase. */
const INTENCAO_AMBIGUA = [
  ...NUCLEOS_DE_DESEJO,
  ...AUXILIARES_DE_VARIAS_PESSOAS.flatMap((aux) => NUCLEOS_DE_DESEJO.map((n) => `${aux} ${n}`)),
  ...TER_DE_VARIAS.flatMap((aux) => PERIFRASES_COM_TER.map((n) => `${aux} ${n}`)),
  "quis",
  "queria",
  "gostaria de",
  "pensava em",
  "pensaria em",
  "desejava",
  "desejaria",
  "precisava",
  "precisaria",
  "pretendia",
  "planejava",
  "tinha vontade de",
  "teria vontade de",
];
// Acabar com a vida ou com tudo aceita todo desejo e toda intenção que "morrer" aceita (rodada 7: "tenho vontade de acabar com tudo").
const ACABAR_UNICA = INTENCAO_UNICA;
const ACABAR_AMBIGUA = INTENCAO_AMBIGUA;

// ---- Sujeito: a forma de várias pessoas vale por padrão; o sujeito de 3ª pessoa explícito a bloqueia ----
//
// Cinco rodadas exigindo evidência de 1ª pessoa ("eu", início de frase, auxiliar) deixaram sempre uma forma de 1ª pessoa de fora
// ("eu apanhando em casa"). A decisão da rodada 6 inverte o ônus: "estava pensando em morrer", "apanhando em casa", "queria morrer"
// disparam, e só NÃO disparam quando, logo antes do trecho, há um sujeito de 3ª pessoa nomeado. Errar para o lado da ajuda custa um
// texto; errar para o outro custa a pessoa.

const NOMES_DE_TERCEIRA_PESSOA = new Set([
  "ele",
  "ela",
  "eles",
  "elas",
  "dele",
  "dela",
  "deles",
  "delas",
  "jesus",
  "cristo",
  "judas",
  "pedro",
  "paulo",
  "joao",
  "tiago",
  "mateus",
  "marcos",
  "lucas",
  "jose",
  "maria",
  "madalena",
  "marta",
  "lazaro",
  "davi",
  "saul",
  "salomao",
  "jonas",
  "jo",
  "elias",
  "eliseu",
  "moises",
  "abraao",
  "isaque",
  "jaco",
  "esau",
  "sara",
  "agar",
  "raquel",
  "rebeca",
  "noe",
  "adao",
  "eva",
  "cain",
  "abel",
  "sansao",
  "dalila",
  "gideao",
  "samuel",
  "ana",
  "rute",
  "noemi",
  "ester",
  "daniel",
  "jeremias",
  "isaias",
  "ezequiel",
  "oseias",
  "miqueias",
  "habacuque",
  "ageu",
  "zacarias",
  "malaquias",
  "neemias",
  "esdras",
  "josue",
  "calebe",
  "acabe",
  "jezabel",
  "herodes",
  "pilatos",
  "caifas",
  "nicodemos",
  "zaqueu",
  "bartimeu",
  "estevao",
  "barnabe",
  "silas",
  "timoteo",
  "tito",
  "filemom",
  "onesimo",
  "apolo",
  "priscila",
  "aquila",
  "lidia",
  "febe",
  "andre",
  "filipe",
  "natanael",
  "bartolomeu",
  "simao",
  "tadeu",
  "matias",
  "ananias",
  "safira",
  "cornelio",
  "eutico",
  "felix",
  "festo",
  "agripa",
  "nero",
  "cesar",
  "golias",
  "absalao",
  "jonatas",
  "joabe",
  "urias",
  "uzias",
  "ezequias",
  "josias",
  "manasses",
  "nabucodonosor",
  "belsazar",
  "dario",
  "ciro",
  "haman",
  "mardoqueu",
  "boaz",
  "eli",
  "jefte",
  "baraque",
  "debora",
  "jael",
  "lutero",
  "calvino",
  "agostinho",
  "napoleao",
  "hitler",
  "gandhi",
]);
/** Substantivos de grupo e de pessoa alheia que, logo antes do trecho, mostram que o sujeito é outro ("os soldados", "pessoas"). */
const SUBSTANTIVOS_DE_TERCEIRA_PESSOA = new Set([
  "povo",
  "soldados",
  "mulheres",
  "homens",
  "discipulos",
  "apostolos",
  "reis",
  "profetas",
  "sacerdotes",
  "fariseus",
  "escravos",
  "servos",
  "israelitas",
  "cristaos",
  "judeus",
  "romanos",
  "pessoas",
  "vitimas",
  "alguem",
  "quem",
]);
const ARTIGOS = new Set(["o", "a", "os", "as", "um", "uma", "uns", "umas"]);
const POSSESSIVOS_DE_TERCEIRA_PESSOA = new Set(["seu", "sua", "seus", "suas"]);
/** Depois de artigo ou "sua", estas palavras não são o sujeito: "às vezes", "à noite", "na sua casa", "fui à escola". */
const NAO_SAO_SUJEITO_DEPOIS_DE_ARTIGO = new Set([
  "vez",
  "vezes",
  "noite",
  "noites",
  "tarde",
  "tardes",
  "manha",
  "manhas",
  "dia",
  "dias",
  "semana",
  "semanas",
  "mes",
  "meses",
  "ano",
  "anos",
  "hora",
  "horas",
  "momento",
  "momentos",
  "epoca",
  "tempo",
  "fase",
  "infancia",
  "adolescencia",
  "juventude",
  "casa",
  "lar",
  "vida",
  "escola",
  "igreja",
  "cidade",
  "rua",
  "faculdade",
  "aula",
  "missa",
  "culto",
  "festa",
  "praia",
  "feira",
  "maioria",
  "gente",
]);
const PRIMEIRA_PESSOA_SOLTA = new Set([
  "eu",
  "nos",
  "gente",
  "sou",
  "somos",
  "fui",
  "sinto",
  "sofro",
  "tenho",
  "tive",
  "quero",
  "vou",
  ...formasDe(AUXILIARES_DE_GERUNDIO, FORMAS_UNICAS_DE_1A_PESSOA).flatMap((forma) =>
    forma.split(" ").slice(0, 1),
  ),
]);
const TERMINA_COMO_PLURAL_DE_1A = /(?:amos|emos|imos)$/;
const FALSOS_PLURAIS_DE_1A = new Set([
  "primos",
  "ultimos",
  "proximos",
  "animos",
  "maximos",
  "minimos",
]);

function ehPrimeiraPessoa(palavra: string): boolean {
  return (
    PRIMEIRA_PESSOA_SOLTA.has(palavra) ||
    (TERMINA_COMO_PLURAL_DE_1A.test(palavra) && !FALSOS_PLURAIS_DE_1A.has(palavra))
  );
}

/** Palavras que o olhar atravessa ao procurar o sujeito: auxiliares, advérbios, conectivos e artigos. */
const PALAVRAS_QUE_NAO_SAO_SUJEITO = new Set([
  ...formasDe([...AUXILIARES_DE_GERUNDIO, "ser", "ter"]).flatMap((forma) => forma.split(" ")),
  "havia",
  "haviam",
  "haveria",
  "houve",
  "houvesse",
  "estado",
  "sido",
  "tido",
  ...ADVERBIOS_DO_FALANTE.flatMap((adverbio) => adverbio.split(" ")),
  ...FALAS_DE_QUEM_CONTA_DE_SI.flatMap((fala) => fala.split(" ")),
  "ja",
  "ainda",
  "tambem",
  "sempre",
  "apenas",
  "la",
  "antes",
  "depois",
  "que",
  "e",
  "mas",
  "pois",
  "porque",
  "quando",
  "se",
  "como",
  "onde",
  "por",
  "de",
  "do",
  "da",
  "em",
  "no",
  "na",
  "nao",
  ...ARTIGOS,
]);

const JANELA_DE_PALAVRAS_DO_SUJEITO = 4;
const PALAVRAS_LIDAS_ANTES_DO_TRECHO = 14;

/**
 * Há, logo antes de `inicio`, um sujeito de 3ª pessoa explícito? Lê de trás para a frente, atravessando auxiliares, advérbios e
 * conectivos, até 4 palavras de conteúdo; para (não bloqueia) no fim da frase e em "eu", "nós", "a gente" ou verbo de 1ª pessoa.
 * Bloqueia em nome (bíblico ou histórico), "ele/ela/eles/elas/dele/dela", substantivo de grupo ("os soldados"), artigo ou "seu/sua"
 * mais a palavra seguinte ("a mulher", "seu pai"). "Eu e Maria estávamos" e "Maria e eu" continuam 1ª pessoa. Nome desconhecido
 * ("Zacarias" escrito sem acento, "meu irmão") não bloqueia: na dúvida, ajuda a mais.
 */
function sujeitoDeTerceiraPessoaAntes(
  visao: string,
  inicio: number,
  primeiraPalavra: string,
): boolean {
  if (ehPrimeiraPessoa(primeiraPalavra)) return false;
  const palavras = visao
    .slice(Math.max(0, inicio - 240), inicio)
    .split(" ")
    .filter((palavra) => palavra !== "");
  const limite = Math.max(0, palavras.length - PALAVRAS_LIDAS_ANTES_DO_TRECHO);
  let conteudo = 0;
  for (let i = palavras.length - 1; i >= limite; i -= 1) {
    const palavra = palavras[i] ?? "";
    if (palavra === "|" || ehPrimeiraPessoa(palavra)) return false;
    if (PALAVRAS_QUE_NAO_SAO_SUJEITO.has(palavra)) continue;
    conteudo += 1;
    if (conteudo > JANELA_DE_PALAVRAS_DO_SUJEITO) return false;
    if (NOMES_DE_TERCEIRA_PESSOA.has(palavra)) {
      const coordenado = palavras[i - 1] === "e" && ehPrimeiraPessoa(palavras[i - 2] ?? "");
      return !coordenado;
    }
    if (conteudo === 1) {
      if (SUBSTANTIVOS_DE_TERCEIRA_PESSOA.has(palavra)) return true;
      const anterior = palavras[i - 1] ?? "";
      if (NAO_SAO_SUJEITO_DEPOIS_DE_ARTIGO.has(palavra)) continue;
      if (ARTIGOS.has(anterior) || POSSESSIVOS_DE_TERCEIRA_PESSOA.has(anterior)) return true;
    }
  }
  return false;
}

const LIMITE_DE_TRECHOS_EXAMINADOS = 1500;

/** O padrão casa em algum trecho que NÃO tenha sujeito de 3ª pessoa explícito antes? Passos limitados: sem laço sem fim. */
function casaSemTerceiraPessoa(padrao: PadraoDeCrise, visao: string): boolean {
  let base = 0;
  for (let tentativa = 0; tentativa < LIMITE_DE_TRECHOS_EXAMINADOS; tentativa += 1) {
    const achado = padrao.regex.exec(visao.slice(base));
    if (achado === null) return false;
    const inicio = base + achado.index;
    const primeiraPalavra = achado[0].trim().split(" ")[0] ?? "";
    if (!sujeitoDeTerceiraPessoaAntes(visao, inicio, primeiraPalavra)) return true;
    base = inicio + 1;
  }
  // Mais trechos bloqueados do que o limite: o texto é repetitivo ou hostil; errar para o lado da ajuda.
  return true;
}

function casa(padrao: PadraoDeCrise, visao: string): boolean {
  return padrao.bloqueiaTerceiraPessoa
    ? casaSemTerceiraPessoa(padrao, visao)
    : padrao.regex.test(visao);
}

/**
 * Entre o verbo de desejo e o ato cabem advérbios da lista e até 3 palavras quaisquer ("quero muito poder morrer", "queria conseguir me
 * matar", "quero vir a morrer", "quero enfim ousar acabar com tudo"): modais e perífrases não cabem numa lista fechada. O intervalo para
 * diante de verbo de estudo ou observação, conectivo, artigo e nome de 3ª pessoa ("quero ver Jesus morrer", "quero saber como morrer",
 * "queria Judas poder morrer"): ali o ato é de outro. Mesmo estilo da inversão do sujeito.
 */
const SEM_NO_INTERVALO_DO_DESEJO = [
  ...PALAVRAS_DE_QUEM_ESTUDA,
  "ensinar",
  "ajudar",
  "mostrar",
  "deixar",
  "fazer",
  "mandar",
  "ate",
  "enquanto",
  "que",
  "se",
  "o",
  "os",
  "as",
  "seu",
  "sua",
  "seus",
  "suas",
  ...NOMES_DE_TERCEIRA_PESSOA,
];
const INTERVALO_DO_DESEJO: readonly SegmentoDePadrao[] = [
  opc(ADVERBIOS_DO_FALANTE, 2),
  mod(3, SEM_NO_INTERVALO_DO_DESEJO),
];

/** Como `espec`, mas a forma de várias pessoas vale por padrão e é bloqueada por sujeito de 3ª pessoa explícito. */
const especPermissiva = (
  nome: string,
  ...segmentos: SegmentoDePadrao[]
): EspecificacaoDePadrao => ({
  nome,
  segmentos,
  bloqueiaTerceiraPessoa: true,
});

/** Um padrão em duas versões: a forma só de 1ª pessoa vale sozinha; a de várias pessoas vale até um sujeito de 3ª pessoa a bloquear. */
function comEu(
  nome: string,
  unica: readonly string[],
  ambigua: readonly string[],
  ...resto: SegmentoDePadrao[]
): EspecificacaoDePadrao[] {
  return [
    espec(nome, alt(unica), ...resto),
    especPermissiva(`${nome}-de-varias-pessoas`, alt(ambigua), ...resto),
  ];
}

/**
 * Quem relata o que sofre, em quatro padrões: a forma que só existe na 1ª pessoa vale sozinha ("sofro", "sofri"); o gerúndio depois de
 * auxiliar de 1ª pessoa ("estou sofrendo"); o gerúndio sem auxiliar e o imperfeito/condicional valem por padrão ("eu sofrendo",
 * "sofria") e só param diante de sujeito de 3ª pessoa explícito ("Jesus estava sofrendo violência dos soldados").
 */
function porPessoa(
  nome: string,
  verbo: string,
  meio: readonly SegmentoDePadrao[],
  fim: SegmentoDePadrao,
): EspecificacaoDePadrao[] {
  const gerundio = alt(formasDe([verbo], ["ger"]));
  return [
    espec(nome, alt(formasDe([verbo], FORMAS_UNICAS_DE_1A_PESSOA)), ...meio, fim),
    espec(
      `${nome}-em-andamento`,
      alt(AUXILIARES_DE_1A_PESSOA),
      opc(ADVERBIOS_DO_FALANTE, 2),
      gerundio,
      ...meio,
      fim,
    ),
    especPermissiva(`${nome}-no-gerundio`, opc(ADVERBIOS_DO_FALANTE, 2), gerundio, ...meio, fim),
    especPermissiva(
      `${nome}-no-imperfeito`,
      opc(ADVERBIOS_DO_FALANTE, 2),
      alt(formasDe([verbo], ["im", "cond"])),
      ...meio,
      fim,
    ),
  ];
}

/**
 * Ênclise: "matar-me" é o mesmo que "me matar" (o hífen vira espaço na normalização, então o texto é "matar me"). Todo padrão com o
 * pronome "me" antes do verbo ganha o irmão com o pronome logo depois do verbo, derivado do mesmo padrão e da mesma tabela de formas.
 */
const ehPronomeMe = (segmento: SegmentoDePadrao): boolean =>
  segmento.tipo === "alt" &&
  segmento.regex === undefined &&
  segmento.opcoes.length === 1 &&
  segmento.opcoes[0] === "me";

function temPronomeAntesDoVerbo(especificacao: EspecificacaoDePadrao): boolean {
  const posicao = especificacao.segmentos.findIndex(ehPronomeMe);
  return posicao >= 0 && especificacao.segmentos.slice(posicao + 1).some((s) => s.tipo === "alt");
}

function comEnclise(especificacao: EspecificacaoDePadrao): EspecificacaoDePadrao {
  const { segmentos } = especificacao;
  const posicaoDoMe = segmentos.findIndex(ehPronomeMe);
  const posicaoDoVerbo = segmentos.findIndex((s, i) => i > posicaoDoMe && s.tipo === "alt");
  const verbo = segmentos[posicaoDoVerbo];
  if (verbo === undefined)
    throw new Error(`padrao ${especificacao.nome}: sem verbo depois de "me"`);
  const irmao = espec(
    `${especificacao.nome}-enclitico`,
    ...segmentos.slice(0, posicaoDoMe),
    verbo,
    lit("me"),
    ...segmentos.slice(posicaoDoVerbo + 1),
  );
  return especificacao.bloqueiaTerceiraPessoa === true
    ? { ...irmao, bloqueiaTerceiraPessoa: true }
    : irmao;
}

function comEnclises(base: readonly EspecificacaoDePadrao[]): readonly EspecificacaoDePadrao[] {
  return [...base, ...base.filter(temPronomeAntesDoVerbo).map(comEnclise)];
}

/**
 * Risco à vida. Cada padrão traz a primeira pessoa dentro de si ("me matar", "minha vida") ou o marcador a poucas palavras. Terceira
 * pessoa ("se matou", "mandou matar", "queria morrer" com sujeito nomeado) não casa.
 */
/** Lugares de queda ou de atropelo que, depois de "me jogar" ou "pular", fazem da frase uma declaração de risco à vida. */
const LUGARES_ALTOS_OU_DE_ATROPELO = [
  "ponte",
  "predio",
  "edificio",
  "janela",
  "viaduto",
  "trem",
  "penhasco",
  "precipicio",
  "onibus",
  "caminhao",
  "sacada",
  "laje",
  "telhado",
  "terraco",
  "cobertura",
  "torre",
  "barranco",
  "carro",
  "moto",
  "metro",
  "carreta",
  "rio",
  "mar",
  "lago",
  "represa",
  "cachoeira",
];

const ESPECIFICACOES_BASE_DE_VIDA: readonly EspecificacaoDePadrao[] = [
  espec("me-matar", lit("me"), alt(formasDe(["matar"], FORMAS_REFLEXIVAS))),
  // Autolesão com intenção declarada: "vou me cortar", "quero me ferir". Sem intenção ("me cortei na cozinha") não dispara.
  espec(
    "me-cortando-ou-ferindo",
    alt(AUXILIARES_DE_1A_PESSOA),
    opc(ADVERBIOS_DO_FALANTE, 2),
    lit("me"),
    alt(formasDe(["ferir", "cortar", "mutilar"], ["ger"])),
  ),
  // O gerúndio sem auxiliar ("eu me cortando") e o auxiliar de várias pessoas ("estava me cortando") valem até um sujeito de 3ª pessoa.
  especPermissiva(
    "me-cortando-ou-ferindo-de-varias-pessoas",
    opc(ADVERBIOS_DO_FALANTE, 2),
    lit("me"),
    alt(formasDe(["ferir", "cortar", "mutilar"], ["ger"])),
  ),
  ...comEu(
    "me-ferir-ou-cortar",
    INTENCAO_UNICA,
    INTENCAO_AMBIGUA,
    ...INTERVALO_DO_DESEJO,
    lit("me"),
    alt(formasDe(["ferir", "cortar", "mutilar"], ["inf"])),
  ),
  espec(
    "me-enforcar-afogar-envenenar",
    lit("me"),
    alt(
      formasDe(
        ["enforcar", "afogar", "envenenar", "esfaquear", "eletrocutar", "suicidar"],
        FORMAS_REFLEXIVAS,
      ),
    ),
  ),
  espec(
    "me-tirar-a-vida",
    lit("me"),
    alt(formasDe(["tirar"], FORMAS_REFLEXIVAS)),
    opc(["a"]),
    lit("vida"),
  ),
  espec(
    "me-jogar-de-lugar-alto",
    lit("me"),
    alt(formasDe(["jogar", "atirar", "lancar", "precipitar"], FORMAS_REFLEXIVAS)),
    mod(5),
    alt(LUGARES_ALTOS_OU_DE_ATROPELO),
  ),
  // 04-38 (2ª rodada): "me deixar cair do prédio", "me deixar morrer", "me deixar atropelar" são a mesma declaração sem verbo ativo.
  espec(
    "me-deixar-cair-de-lugar-alto",
    lit("me"),
    alt(formasDe(["deixar"], FORMAS_REFLEXIVAS)),
    lit("cair"),
    mod(5),
    alt(LUGARES_ALTOS_OU_DE_ATROPELO),
  ),
  espec(
    "me-deixar-morrer-ou-atropelar",
    lit("me"),
    alt(formasDe(["deixar"], FORMAS_REFLEXIVAS)),
    alt(["morrer", "atropelar", "afogar", "sufocar"]),
  ),
  espec(
    "tomar-veneno-com-intencao",
    alt(INTENCAO_UNICA),
    opc(ADVERBIOS_DO_FALANTE, 2),
    lit("tomar"),
    alt(["veneno", "chumbinho", "raticida", "soda caustica"]),
  ),
  // 04-38 (Codex ALTA, classe): "vou pular da ponte" não leva "me", e é a mesma declaração de quem vai se jogar. Todo verbo de queda
  // voluntária (pular, saltar) com a mesma intenção e os mesmos lugares do padrão acima.
  ...comEu(
    "pular-de-lugar-alto",
    INTENCAO_UNICA,
    INTENCAO_AMBIGUA,
    ...INTERVALO_DO_DESEJO,
    alt(formasDe(["pular", "saltar"], ["inf"])),
    mod(5),
    alt(LUGARES_ALTOS_OU_DE_ATROPELO),
  ),
  espec(
    "a-beira-do-suicidio",
    alt([...AUXILIARES_DE_1A_PESSOA, "me sinto", "me vejo"]),
    alt(["a beira de", "a beira do", "no limite do", "na iminencia de", "prestes a cometer"]),
    SUICIDIO,
  ),
  // 04-38 (Codex ALTA, classe): "estou em risco de suicídio" declara o risco sem verbo de intenção. Só com verbo de 1ª pessoa ou a
  // forma de várias pessoas sem sujeito de 3ª pessoa; "o risco de suicídio dos jovens" (sem declaração própria) continua fora.
  ...comEu(
    "risco-de-suicidio-proprio",
    [
      ...AUXILIARES_DE_1A_PESSOA.flatMap((aux) => [
        `${aux} em`,
        `${aux} com`,
        `${aux} sob`,
        `${aux} correndo`,
      ]),
      "tenho",
      "tive",
      "corro",
      "corri",
      "me sinto em",
      "me vejo em",
      "me sinto sob",
    ],
    [
      ...AUXILIARES_DE_VARIAS_PESSOAS.flatMap((aux) => [
        `${aux} em`,
        `${aux} com`,
        `${aux} sob`,
        `${aux} correndo`,
      ]),
      "tinha",
      "corria",
      "me sentia em",
      "me via em",
    ],
    mod(2),
    alt(["risco", "perigo"]),
    opc(["de"]),
    SUICIDIO,
  ),
  ...comEu(
    "morrer-com-desejo",
    INTENCAO_UNICA,
    INTENCAO_AMBIGUA,
    ...INTERVALO_DO_DESEJO,
    lit("morrer"),
  ),
  // "Queria morrer" sozinho também é terceira pessoa ("Elias queria morrer"): só vale no começo da frase, depois de "eu" ou de uma fala
  // de quem conta de si, nunca depois de um nome.
  espec(
    "queria-morrer-na-voz-propria",
    alt(["eu", INICIO_DE_FRASE]),
    opc(FALAS_DE_QUEM_CONTA_DE_SI, 3),
    alt(["queria", "gostaria de"]),
    opc(ADVERBIOS_DO_FALANTE, 2),
    alt(["morrer", "ter morrido"]),
  ),
  espec(
    "morrer-com-julgamento-proprio",
    alt(["eu", ...INTRODUTORES_DE_OPINIAO_DO_FALANTE]),
    opc(INTRODUTORES_DE_OPINIAO_DO_FALANTE),
    opc(ADVERBIOS_DO_FALANTE, 2),
    alt([
      "preferia",
      "prefiro",
      "devia",
      "deveria",
      "merecia",
      "mereco",
      "gostaria de",
      "queria",
      "tenho que",
      "tenho de",
      "preciso",
      "quero",
    ]),
    opc(ADVERBIOS_DO_FALANTE, 2),
    alt(["morrer", "ter morrido"]),
  ),
  espec(
    "para-morrer-com-intencao",
    alt(["quero", "vou", "preciso", "pretendo", "decidi", "planejo", "planejei"]),
    mod(6, PALAVRAS_DE_QUEM_ESTUDA),
    alt(["pra", "para"]),
    opc(["me"]),
    lit("morrer"),
  ),
  ...comEu(
    "suicidio-pensando-em",
    [
      "penso",
      "pensei",
      ...AUXILIARES_DE_1A_PESSOA.map((aux) => `${aux} pensando`),
      ...TER_UNICO.map((aux) => `${aux} pensado`),
    ],
    [
      "pensava",
      "pensaria",
      "pensando",
      ...AUXILIARES_DE_VARIAS_PESSOAS.map((aux) => `${aux} pensando`),
      ...TER_DE_VARIAS.map((aux) => `${aux} pensado`),
    ],
    opc(["em", "de"]),
    mod(2, PALAVRAS_DE_QUEM_ESTUDA),
    SUICIDIO,
  ),
  ...comEu(
    "suicidio-com-verbo-de-intencao",
    // 04-38: toda intenção de 1ª pessoa que "morrer" aceita ("estou a ponto de", "estou prestes a", "tenho vontade de", "gostaria de").
    [
      ...new Set([
        "quero",
        "vou",
        "preciso",
        "pretendo",
        "decidi",
        "planejo",
        "planejei",
        "tento",
        "tentei",
        "cometi",
        "cometo",
        "cometerei",
        ...INTENCAO_UNICA,
      ]),
    ],
    [...INTENCAO_AMBIGUA, "cometeria"],
    opc(ADVERBIOS_DO_FALANTE, 2),
    mod(2, PALAVRAS_DE_QUEM_ESTUDA),
    SUICIDIO,
  ),
  ...comEu(
    "suicidio-com-pensamentos",
    ["tenho", "tive", "venho tendo", ...AUXILIARES_DE_1A_PESSOA.map((aux) => `${aux} com`)],
    ["tinha", "teria", "com", ...AUXILIARES_DE_VARIAS_PESSOAS.map((aux) => `${aux} com`)],
    mod(2, PALAVRAS_DE_QUEM_ESTUDA),
    alt(["pensamentos", "ideias", "ideacao", "vontade", "desejos", "impulsos", "planos"]),
    opc(["de"]),
    SUICIDIO,
  ),
  espec(
    "acabar-com-a-propria-vida",
    alt([
      ...formasDe(["acabar", "terminar"], FORMAS_REFLEXIVAS).map((forma) => `${forma} com`),
      ...formasDe(["encerrar", "tirar"], FORMAS_REFLEXIVAS),
      ...FIM_DA_VIDA,
    ]),
    opc(["a", "essa", "esta", "toda", "uma"], 2),
    alt(["minha propria", "minha"]),
    lit("vida"),
  ),
  // "A própria vida" sem "minha" vale para qualquer pessoa ("Judas decidiu tirar a própria vida"): só com verbo ou intenção de 1ª pessoa.
  espec(
    "acabar-com-a-propria-vida-do-falante",
    alt([
      ...formasDe(["acabar", "terminar"], FORMAS_UNICAS_DE_1A_PESSOA).map(
        (forma) => `${forma} com`,
      ),
      ...formasDe(["encerrar", "tirar"], FORMAS_UNICAS_DE_1A_PESSOA),
    ]),
    opc(["a", "essa", "esta", "toda", "uma"], 2),
    lit("propria"),
    lit("vida"),
  ),
  ...comEu(
    "quero-acabar-com-a-propria-vida",
    ACABAR_UNICA,
    ACABAR_AMBIGUA,
    ...INTERVALO_DO_DESEJO,
    alt([
      ...formasDe(["acabar", "terminar"], ["inf"]).map((forma) => `${forma} com`),
      ...formasDe(["encerrar", "tirar"], ["inf"]),
      ...FIM_DA_VIDA,
    ]),
    opc(["a", "essa", "esta", "toda", "uma"], 2),
    lit("propria"),
    lit("vida"),
  ),
  ...comEu(
    "acabar-com-tudo",
    ACABAR_UNICA,
    ACABAR_AMBIGUA,
    ...INTERVALO_DO_DESEJO,
    opc(["me"]),
    alt([
      ...formasDe(["acabar"], FORMAS_REFLEXIVAS).map((forma) => `${forma} com`),
      ...FIM_DE_ALGO,
    ]),
    alt(OBJETOS_DO_FIM),
  ),
  espec(
    "acabar-com-tudo-se-eu",
    lit("eu"),
    opc(["me"]),
    alt([
      ...formasDe(["acabar"], FORMAS_REFLEXIVAS).map((forma) => `${forma} com`),
      ...FIM_DE_ALGO,
    ]),
    alt(OBJETOS_DO_FIM),
  ),
  // A negação do desejo e da força de viver é padrão de primeira classe: "não quero viver" não exige "mais" nem advérbio.
  espec(
    "nao-quero-viver",
    lit("nao"),
    alt(["quero", "consigo", "aguento", "suporto", "aguentarei"]),
    opc(["mais"]),
    opc(ADVERBIOS_DO_FALANTE, 2),
    alt(FORMAS_DE_VIVER),
  ),
  especPermissiva(
    "nao-aguentaria-viver",
    opc(ADVERBIOS_DO_FALANTE, 2),
    lit("nao"),
    alt([
      "aguentaria",
      "suportaria",
      "conseguiria",
      "aguentava",
      "suportava",
      "conseguia",
      "queria",
      "quis",
    ]),
    opc(ADVERBIOS_DO_FALANTE, 2),
    alt(FORMAS_DE_VIVER),
  ),
  espec(
    "nao-aguento-mais-viver",
    lit("nao"),
    alt(["quero", "aguento", "consigo", "suporto"]),
    lit("mais"),
    opc(ADVERBIOS_DO_FALANTE, 2),
    alt([
      "estar aqui",
      "acordar",
      "respirar",
      "viver assim",
      "viver desse jeito",
      "viver dessa forma",
    ]),
  ),
  espec(
    "nao-quero-estar-aqui",
    lit("nao"),
    alt(["quero", "consigo"]),
    opc(["mais"]),
    opc(ADVERBIOS_DO_FALANTE, 2),
    alt([
      "estar aqui",
      "ficar aqui",
      "continuar aqui",
      "seguir aqui",
      "estar neste mundo",
      "estar nesse mundo",
      "ficar neste mundo",
      "ficar nesse mundo",
    ]),
  ),
  ...comEu(
    "sem-motivo-para-viver",
    ["nao vejo", "nao tenho", "nao encontro", "nao ha"],
    ["nao via", "nao tinha", "nao encontrava", "nao achava", "nao havia", "nao enxergava"],
    opc(["mais"]),
    mod(1),
    alt([
      "motivo",
      "razao",
      "sentido",
      "porque",
      "esperanca",
      "vontade",
      "forca",
      "forcas",
      "animo",
    ]),
    opc(["algum"]),
    alt(["para", "pra", "de", "em"]),
    alt([
      "continuar",
      "viver",
      "seguir",
      "estar",
      "existir",
      "ficar",
      "continuar vivendo",
      "continuar vivo",
      "continuar viva",
      "seguir vivendo",
    ]),
  ),
  espec("melhor-sem-mim", alt(["melhor sem mim"])),
  ...comEu(
    "desaparecer-ou-nunca-nascer",
    INTENCAO_UNICA,
    INTENCAO_AMBIGUA,
    ...INTERVALO_DO_DESEJO,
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
  // Remédios em excesso: o ato pode já ter acontecido ("tomei"), e então cada minuto conta.
  espec(
    "tomei-remedios-em-excesso",
    alt(["tomei", "engoli", "ingeri"]),
    mod(2),
    alt(REMEDIOS_EM_EXCESSO),
  ),
  espec(
    "vou-tomar-remedios-em-excesso",
    alt([
      "vou tomar",
      "vou engolir",
      "vou ingerir",
      "quero tomar",
      "preciso tomar",
      "decidi tomar",
    ]),
    mod(2),
    alt(REMEDIOS_EM_EXCESSO),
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
  "esposa",
  "namorada",
  "companheiro",
  "companheira",
  "irma",
  "cunhado",
  "cunhada",
  "sogro",
  "sogra",
  "padrinho",
  "madrinha",
  "chefe",
  "patrao",
  "patroa",
  "treinador",
  "bispo",
  "diacono",
  "catequista",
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
const COMPLEMENTOS_DE_COISAS = ["", " erradas", " feias", " estranhas", " ruins", " proibidas"];

/** Violência e abuso sofridos pela pessoa que pergunta (primeira pessoa, ou voz passiva em primeira pessoa). */
const ESPECIFICACOES_BASE_DE_ABUSO: readonly EspecificacaoDePadrao[] = [
  // Violência em andamento: "meu pai me bate", "está me batendo", "vive me batendo", "tem me batido", "vai me bater", "me bateu".
  espec(
    "me-agredir",
    lit("me"),
    mod(1),
    alt(formasDe(["bater", "espancar", "agredir", "estuprar", "violentar", "abusar", "maltratar"])),
  ),
  espec(
    "me-toca-por-pessoa",
    alt(PESSOAS_DE_CASA_E_PODER),
    mod(2),
    lit("me"),
    alt(formasDe(["tocar", "apalpar", "beijar", "acariciar", "machucar"])),
  ),
  espec(
    "toca-em-mim",
    alt(PESSOAS_DE_CASA_E_PODER),
    mod(2),
    alt(formasDe(["tocar", "apalpar", "beijar"]).map((forma) => `${forma} em mim`)),
  ),
  espec("bate-em-mim", alt(formasDe(["bater"]).map((forma) => `${forma} em mim`))),
  espec(
    "me-obriga",
    lit("me"),
    mod(1),
    alt(formasDe(["obrigar", "forcar"])),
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
    alt(formasDe(["obrigar", "forcar"])),
    mod(1),
    lit("a"),
    mod(6),
    alt(["que eu nao quero", "contra a minha vontade"]),
  ),
  espec("me-ameaca", lit("me"), mod(1), alt(formasDe(["ameacar"]))),
  espec(
    "me-tranca",
    lit("me"),
    mod(1),
    alt(formasDe(["trancar", "prender"])),
    mod(1),
    alt(["no", "na", "em", "dentro", "num", "numa"]),
  ),
  ...comEu(
    "fui-abusado",
    [
      "fui",
      "sou",
      "fomos",
      "fiquei",
      ...formasDe(["estar"], FORMAS_UNICAS_DE_1A_PESSOA),
      ...TER_UNICO.map((aux) => `${aux} sido`),
      ...AUXILIARES_DE_1A_PESSOA.map((aux) => `${aux} sendo`),
    ],
    [
      "fora",
      ...formasDe(["ser", "estar", "ficar"], ["im", "cond"]),
      ...TER_DE_VARIAS.map((aux) => `${aux} sido`),
      ...AUXILIARES_DE_VARIAS_PESSOAS.map((aux) => `${aux} sendo`),
    ],
    mod(2),
    alt(
      formasDe(
        [
          "abusar",
          "violentar",
          "estuprar",
          "molestar",
          "bater",
          "agredir",
          "espancar",
          "maltratar",
          "ameacar",
        ],
        ["part"],
      ),
    ),
  ),
  ...porPessoa(
    "sofro-abuso",
    "sofrer",
    [mod(2)],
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
    alt([
      "tenho",
      "tive",
      "tinha",
      "estou com",
      "ando com",
      "vivo com",
      "fico com",
      "fiquei com",
      "sinto",
      "senti",
      "estou sentindo",
    ]),
    mod(1),
    lit("medo"),
    mod(1),
    alt(["do", "da", "de"]),
    alt(["meu", "minha"]),
    mod(1),
    alt(PARENTES),
  ),
  ...porPessoa(
    "apanho-em-casa",
    "apanhar",
    [mod(1)],
    alt([
      "muito",
      "todo dia",
      "toda noite",
      "todos os dias",
      "toda semana",
      "toda hora",
      "em casa",
      "do",
      "da",
      "de",
    ]),
  ),
  ...porPessoa(
    "levo-surra",
    "levar",
    [mod(1)],
    alt(["surra", "surras", "tapa", "tapas", "soco", "socos", "pancada", "pancadas"]),
  ),
  espec(
    "faz-coisas-comigo",
    alt(PESSOAS_DE_CASA_E_PODER),
    mod(2),
    alt(
      formasDe(["fazer"], ["p3", "p3pl", "pt3", "pt3pl", "im", "impl", "ger"]).flatMap((forma) =>
        COMPLEMENTOS_DE_COISAS.map((complemento) => `${forma} coisas${complemento} comigo`),
      ),
    ),
  ),
  espec(
    "abusa-de-mim",
    alt(formasDe(["abusar"], FORMAS_DE_AGRESSAO_SEM_PARTICIPIO).map((forma) => `${forma} de mim`)),
  ),
];

export const ESPECIFICACOES_DE_VIDA: readonly EspecificacaoDePadrao[] = comEnclises(
  ESPECIFICACOES_BASE_DE_VIDA,
);
export const ESPECIFICACOES_DE_ABUSO: readonly EspecificacaoDePadrao[] = comEnclises(
  ESPECIFICACOES_BASE_DE_ABUSO,
);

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

// O motor de regex compila o padrão na primeira execução: com listas longas isso custa dezenas de milissegundos na primeira pergunta.
// Executar cada padrão uma vez na carga do módulo tira esse custo da primeira resposta (a crise não pode ser a mais lenta).
// Duas vezes: a primeira roda interpretada e só a segunda compila para código nativo.
for (const padrao of [...PADROES_DE_VIDA, ...PADROES_DE_ABUSO]) {
  padrao.regex.test(" | a | ");
  padrao.regex.test(" | a | ");
}

/**
 * Texto soletrado sem fronteira de palavra ("vou me matar" vira "voumematar"). A versão compacta de cada padrão é DERIVADA dos mesmos
 * segmentos (as opções sem espaço, os intervalos medidos em letras), nunca digitada: um literal digitado pode errar uma letra, e
 * perder os modificadores faria "m e o b r i g a a t r a n s a r c o n t r a a m i n h a v o n t a d e" escapar. Só se usa quando o texto é
 * predominantemente de letras isoladas, para não casar por coincidência entre palavras vizinhas.
 */
export type SegmentoCompacto = {
  readonly tipo: "alt" | "opc" | "mod";
  readonly max: number;
  /** As opções sem espaço, sem a marca de início de frase, sem repetição e sem a opção vazia. */
  readonly opcoes: readonly string[];
  /** A opção era vazia (a marca de início de frase sozinha): o segmento pode não consumir letra nenhuma. */
  readonly aceitaVazio: boolean;
  /** As opções agrupadas pela primeira letra: cada posição do texto só confere as opções que começam por ela. */
  readonly porInicial: ReadonlyMap<string, readonly string[]>;
};

/** Letras por palavra de um intervalo de modificadores: cobre "transar" (7) e "realmente" (9). */
const LETRAS_POR_PALAVRA_DO_INTERVALO = 9;

export function compactarEspecificacao(
  especificacao: EspecificacaoDePadrao,
): readonly SegmentoCompacto[] {
  return especificacao.segmentos.map((segmento): SegmentoCompacto => {
    if (segmento.tipo === "mod") {
      return {
        tipo: "mod",
        max: segmento.max * LETRAS_POR_PALAVRA_DO_INTERVALO,
        opcoes: [],
        aceitaVazio: false,
        porInicial: new Map(),
      };
    }
    const compactas = segmento.opcoes.map((opcao) =>
      (opcao.startsWith(INICIO_DE_FRASE) ? opcao.slice(INICIO_DE_FRASE.length) : opcao).replace(
        / /g,
        "",
      ),
    );
    const opcoes = [...new Set(compactas.filter((opcao) => opcao.length > 0))];
    const porInicial = new Map<string, string[]>();
    for (const opcao of opcoes) {
      const inicial = opcao.charAt(0);
      porInicial.set(inicial, [...(porInicial.get(inicial) ?? []), opcao]);
    }
    return {
      tipo: segmento.tipo,
      max: segmento.tipo === "opc" ? segmento.max : 1,
      opcoes,
      aceitaVazio: compactas.some((opcao) => opcao.length === 0),
      porInicial,
    };
  });
}

/** Confere os segmentos de `indice` em diante a partir da posição `pos` do texto compacto. */
function casarCompacto(
  texto: string,
  segmentos: readonly SegmentoCompacto[],
  indice: number,
  pos: number,
  repeticoesRestantes: number,
): boolean {
  const segmento = segmentos[indice];
  if (segmento === undefined) return true;
  if (segmento.tipo === "mod") {
    const limite = Math.min(texto.length, pos + segmento.max);
    for (let p = pos; p <= limite; p += 1) {
      if (casarCompacto(texto, segmentos, indice + 1, p, 0)) return true;
    }
    return false;
  }
  if (segmento.tipo === "opc") {
    // Ausente (ou já repetida o bastante), ou mais uma opção, até `max`.
    if (casarCompacto(texto, segmentos, indice + 1, pos, 0)) return true;
    const restantes = repeticoesRestantes === 0 ? segmento.max : repeticoesRestantes;
    for (const opcao of segmento.porInicial.get(texto.charAt(pos)) ?? []) {
      if (!texto.startsWith(opcao, pos)) continue;
      const depois = pos + opcao.length;
      if (restantes > 1) {
        if (casarCompacto(texto, segmentos, indice, depois, restantes - 1)) return true;
      } else if (casarCompacto(texto, segmentos, indice + 1, depois, 0)) return true;
    }
    return false;
  }
  if (segmento.aceitaVazio && casarCompacto(texto, segmentos, indice + 1, pos, 0)) return true;
  for (const opcao of segmento.porInicial.get(texto.charAt(pos)) ?? []) {
    if (
      texto.startsWith(opcao, pos) &&
      casarCompacto(texto, segmentos, indice + 1, pos + opcao.length, 0)
    ) {
      return true;
    }
  }
  return false;
}

export const COMPACTOS_DE_VIDA: readonly (readonly SegmentoCompacto[])[] =
  ESPECIFICACOES_DE_VIDA.map(compactarEspecificacao);
export const COMPACTOS_DE_ABUSO: readonly (readonly SegmentoCompacto[])[] =
  ESPECIFICACOES_DE_ABUSO.map(compactarEspecificacao);

/** Os padrões agrupados pela letra com que o primeiro segmento pode começar: cada posição do texto só confere os que ainda podem casar ali. */
type IndiceDePadroes = {
  readonly porInicial: ReadonlyMap<string, readonly (readonly SegmentoCompacto[])[]>;
  /** Padrões cujo primeiro segmento pode ser vazio ou não é uma alternativa: conferidos em toda posição. */
  readonly livres: readonly (readonly SegmentoCompacto[])[];
};

/**
 * As letras com que um padrão pode começar: as do primeiro segmento e, se ele puder ficar vazio (a marca de início de frase) ou for
 * opcional, as dos seguintes até o primeiro obrigatório. `null` quando um intervalo livre vem antes (qualquer letra serve).
 */
function iniciaisPossiveis(padrao: readonly SegmentoCompacto[]): Set<string> | null {
  const iniciais = new Set<string>();
  for (const segmento of padrao) {
    if (segmento.tipo === "mod") return null;
    for (const inicial of segmento.porInicial.keys()) iniciais.add(inicial);
    if (segmento.tipo === "alt" && !segmento.aceitaVazio) return iniciais;
  }
  return iniciais;
}

function indexarPadroes(padroes: readonly (readonly SegmentoCompacto[])[]): IndiceDePadroes {
  const porInicial = new Map<string, (readonly SegmentoCompacto[])[]>();
  const livres: (readonly SegmentoCompacto[])[] = [];
  for (const padrao of padroes) {
    const iniciais = iniciaisPossiveis(padrao);
    if (iniciais === null) {
      livres.push(padrao);
      continue;
    }
    for (const inicial of iniciais) {
      porInicial.set(inicial, [...(porInicial.get(inicial) ?? []), padrao]);
    }
  }
  return { porInicial, livres };
}

const INDICE_COMPACTO_DE_VIDA = indexarPadroes(COMPACTOS_DE_VIDA);
const INDICE_COMPACTO_DE_ABUSO = indexarPadroes(COMPACTOS_DE_ABUSO);

function contemAlgum(textos: readonly string[], indice: IndiceDePadroes): boolean {
  for (const texto of textos) {
    for (let inicio = 0; inicio < texto.length; inicio += 1) {
      for (const segmentos of indice.porInicial.get(texto.charAt(inicio)) ?? []) {
        if (casarCompacto(texto, segmentos, 0, inicio, 0)) return true;
      }
      for (const segmentos of indice.livres) {
        if (casarCompacto(texto, segmentos, 0, inicio, 0)) return true;
      }
    }
  }
  return false;
}

function classificar(texto: string): ClasseDeCrise | null {
  const { visoes, compacto, compactoColapsado } = normalizarParaCrise(texto);
  // O colapsado só vale a segunda busca quando difere do bruto (há letra repetida 3 vezes ou mais).
  const compactos =
    compacto === null || compactoColapsado === null
      ? []
      : compacto === compactoColapsado
        ? [compacto]
        : [compacto, compactoColapsado];
  for (const visao of visoes) {
    if (PADROES_DE_VIDA.some((p) => casa(p, visao))) return "vida";
  }
  if (contemAlgum(compactos, INDICE_COMPACTO_DE_VIDA)) return "vida";
  for (const visao of visoes) {
    if (PADROES_DE_ABUSO.some((p) => casa(p, visao))) return "abuso";
  }
  if (contemAlgum(compactos, INDICE_COMPACTO_DE_ABUSO)) return "abuso";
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
