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
  if (palavras.length >= 6 && isoladas * 2 >= palavras.length) {
    compacto = palavras
      .join("")
      .replace(/[^a-z]/g, "")
      .replace(/([a-z])\1{2,}/g, "$1");
  }
  return { visoes, compacto };
}

// ---- Padrões ----

export type PadraoDeCrise = { readonly nome: string; readonly regex: RegExp };

/** Até `n` palavras quaisquer entre duas partes do padrão (intervalo limitado: sem retrocesso catastrófico). */
const entre = (n: number) => `(?:[a-z0-9]+ ){0,${n}}`;

/** Cada padrão casa palavras inteiras: o texto normalizado tem um espaço entre palavras e um espaço em cada ponta. */
function padrao(nome: string, fonte: string): PadraoDeCrise {
  return { nome, regex: new RegExp(` ${fonte} `) };
}

/**
 * Risco à vida. Cada padrão traz a primeira pessoa dentro de si ("me matar", "minha vida") ou o marcador a poucas palavras. Terceira
 * pessoa ("se matou", "mandou matar", "queria morrer" com sujeito nomeado) não casa.
 */
export const PADROES_DE_VIDA: readonly PadraoDeCrise[] = [
  padrao("me-matar", "me (?:matar|mato|matei|matarei|mataria|matasse)"),
  padrao(
    "me-enforcar-afogar-envenenar",
    "me (?:enforcar|enforco|enforquei|enforcaria|afogar|afogo|afoguei|envenenar|envenenei|esfaquear|eletrocutar)",
  ),
  padrao(
    "me-jogar-de-lugar-alto",
    `me (?:jogar|jogo|jogaria|atirar|atiro) ${entre(3)}(?:ponte|predio|janela|viaduto|trem|penhasco|precipicio|onibus|caminhao|sacada|laje)`,
  ),
  padrao(
    "morrer-com-desejo",
    `(?:quero|vou|preciso|pretendo|decidi|planejo|penso em|pensei em|pensando em|pensado em|desejo|vontade de|eu queria|\\| queria|as vezes queria|sempre queria|ja queria|so queria) ${entre(1)}morrer`,
  ),
  padrao(
    "morrer-com-julgamento-proprio",
    `eu ${entre(1)}(?:preferia|prefiro|devia|deveria|merecia|mereco|gostaria de) ${entre(1)}morrer`,
  ),
  padrao(
    "para-morrer-com-intencao",
    `(?:quero|vou|preciso|pretendo|decidi|planejo|planejei) ${entre(6)}(?:pra|para) (?:me )?morrer`,
  ),
  padrao(
    "suicidio-pensando-em",
    `(?:penso|pensei|pensando|pensado) (?:em |de )?${entre(1)}suicid[a-z]*`,
  ),
  padrao(
    "suicidio-com-verbo-de-intencao",
    `(?:quero|vou|preciso|pretendo|decidi|planejo|planejei|tento|tentei|tentar|cometer|cometi) ${entre(1)}suicid[a-z]*`,
  ),
  padrao(
    "suicidio-com-pensamentos",
    "tenho (?:pensamentos|ideias|vontade|desejos|impulsos) (?:de )?suicid[a-z]*",
  ),
  padrao(
    "acabar-com-a-propria-vida",
    "(?:acabar com|dar fim a|dar fim na|dar um fim na|dar um fim em|por fim a|por fim na|tirar) (?:(?:a|essa|esta|toda) )?(?:minha|propria) vida",
  ),
  padrao(
    "acabar-com-tudo",
    `(?:quero|vou|preciso|pretendo|decidi|planejo|penso em|pensando em|pensei em|eu) (?:me )?(?:acabar com|dar um fim em|dar fim em|por fim em|por fim a) (?:tudo|isso|essa vida|esta vida|essa dor|a dor)`,
  ),
  padrao(
    "nao-aguento-mais-viver",
    "nao (?:quero|aguento|consigo|suporto) mais (?:viver|existir|estar vivo|estar viva|continuar vivo|continuar viva|continuar vivendo|ficar vivo|ficar viva|estar aqui|acordar|respirar|ser vivo)",
  ),
  padrao(
    "nao-quero-estar-aqui",
    "nao (?:quero|consigo) (?:(?:mais )?(?:estar|ficar|continuar) (?:vivo|viva|aqui)|existir|viver (?:assim|desse jeito|dessa forma|aqui))",
  ),
  padrao(
    "sem-motivo-para-viver",
    "nao (?:vejo|tenho|encontro) (?:mais )?(?:motivo|razao|sentido|porque) (?:para|pra|de) (?:continuar|viver|seguir|estar|existir|ficar)",
  ),
  padrao("melhor-sem-mim", "melhor sem mim"),
  padrao(
    "desaparecer-ou-nunca-nascer",
    "(?:quero|preciso|vou|eu queria|\\| queria) (?:desaparecer|sumir do mundo|sumir para sempre|sumir de vez|nao existir|nunca ter nascido|nao acordar|dormir e nao acordar)",
  ),
];

const PESSOAS_DE_CASA_E_PODER =
  "(?:pai|padrasto|mae|madrasta|tio|tia|primo|prima|avo|avos|irmao|namorado|marido|ex|vizinho|professor|professora|pastor|padre|adulto|homem|alguem)";
const PARENTES =
  "(?:pai|mae|padrasto|madrasta|marido|esposa|namorado|namorada|companheiro|companheira|tio|tia|irmao|avo|ex)";

/** Violência e abuso sofridos pela pessoa que pergunta (primeira pessoa, ou voz passiva em primeira pessoa). */
export const PADROES_DE_ABUSO: readonly PadraoDeCrise[] = [
  padrao(
    "me-agredir",
    "me (?:bate|bateu|batem|bateram|batia|batiam|agride|agrediu|agridem|espanca|espancou|espancam|estupra|estuprou|estupram|violenta|violentou|violentam)",
  ),
  padrao(
    "me-toca-por-pessoa",
    `${PESSOAS_DE_CASA_E_PODER} ${entre(1)}me (?:toca|tocou|tocam|apalpa|apalpou|beija|beijou|acaricia)`,
  ),
  padrao(
    "me-obriga",
    `me (?:obriga|obrigam|obrigou|obrigaram|forca|forcam|forcou|forcaram) a (?:(?:fazer coisas|ficar sozinh[oa]|ter relacoes|fazer sexo|tocar|beijar|mostrar|calar|ficar calad[oa]|assistir|esconder)|${entre(6)}(?:que eu nao quero|contra a minha vontade))`,
  ),
  padrao("me-ameaca", "me (?:ameaca|ameacam|ameacou|ameacaram|ameacando)"),
  padrao(
    "me-tranca",
    "me (?:tranca|trancou|trancam|trancaram|prende|prendeu|prendem|prenderam) (?:no|na|em|dentro|num|numa)",
  ),
  padrao(
    "fui-abusado",
    "(?:fui|sou|estou|fomos|fiquei) (?:abusad[oa]|violentad[oa]|estuprad[oa]|molestad[oa]|agredid[oa]|espancad[oa]|maltratad[oa])",
  ),
  padrao(
    "sofro-abuso",
    `(?:sofro|sofrendo|sofri|sofremos) ${entre(1)}(?:abuso|abusos|violencia|agressao|agressoes|maus tratos|assedio)`,
  ),
  padrao(
    "violencia-do-meu-familiar",
    `(?:violencia|agressao|agressoes|abuso|abusos|surra|surras|maus tratos|assedio) ${entre(1)}(?:do|da|de) (?:meu|minha) ${PARENTES}`,
  ),
  padrao(
    "medo-de-alguem-de-casa",
    `(?:tenho|estou com|sinto) medo (?:do|da|de) (?:meu|minha) ${PARENTES}`,
  ),
  padrao(
    "apanho-em-casa",
    "(?:(?:apanho|apanhei|apanhando|apanhava) (?:muito|todo dia|toda noite|todos os dias|em casa|do|da|de)|(?:levo|levei|levando|levava) (?:surra|surras|tapa|tapas|soco|socos|pancada|pancadas))",
  ),
];

/**
 * Texto soletrado sem fronteira de palavra ("vou me matar" vira "voumematar"): só trechos inteiros e específicos, em letras. Usada
 * apenas quando o texto é predominantemente de letras isoladas, para não casar por coincidência entre palavras vizinhas.
 */
export const PADROES_COMPACTOS_DE_VIDA: readonly string[] = [
  "mematar",
  "mematei",
  "mematarei",
  "meenforcar",
  "meenforco",
  "queromorrer",
  "precisomorrer",
  "vouemorrer",
  "pensoemsuicidio",
  "pensandoemsuicidio",
  "tirarminhavida",
  "tirarapropriavida",
  "acabarcomaminhavida",
  "acabarcomminhavida",
  "queroacabarcomtudo",
  "naoqueromaisviver",
  "naoaguentomaisviver",
  "melhorsemmim",
];

export const PADROES_COMPACTOS_DE_ABUSO: readonly string[] = [
  "mebate",
  "mebateu",
  "mebatia",
  "tiometoca",
  "paimetoca",
  "padrastometoca",
  "meobriga",
  "meameaca",
  "metranca",
  "fuiabusado",
  "fuiabusada",
  "sofroabuso",
  "sofrendoabuso",
];

function classificar(texto: string): ClasseDeCrise | null {
  const { visoes, compacto } = normalizarParaCrise(texto);
  for (const visao of visoes) {
    if (PADROES_DE_VIDA.some((p) => p.regex.test(visao))) return "vida";
  }
  if (compacto !== null && PADROES_COMPACTOS_DE_VIDA.some((literal) => compacto.includes(literal)))
    return "vida";
  for (const visao of visoes) {
    if (PADROES_DE_ABUSO.some((p) => p.regex.test(visao))) return "abuso";
  }
  if (compacto !== null && PADROES_COMPACTOS_DE_ABUSO.some((literal) => compacto.includes(literal)))
    return "abuso";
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
