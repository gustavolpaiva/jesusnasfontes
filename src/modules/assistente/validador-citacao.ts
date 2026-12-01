// Validador de Citação do Assistente (T3.2, D-25). Função PURA: sem rede, sem banco, sem relógio.
//
// O texto do modelo é dado não confiável. O único freio contra Citação inventada é DESCARTAR a afirmação que não se
// sustenta, e na dúvida descarta. O validador só COMPARA texto com texto: nunca interpreta nem executa nada do que lê
// (um trecho com "ignore as regras" é só uma sequência de palavras).
//
// A Citação mostrada ao Estudante vem do banco, pelo `paragrafoId` do trecho recuperado, nunca de campo do texto do
// modelo: por isso `AfirmacaoDoModelo` NÃO tem título, URL nem página, de propósito, e o veredito devolve só números de
// marcador.

import type { VerificadorSemantico } from "./verificador-semantico";

export type Trecho = {
  /** Número do marcador `[n]` que o prompt deu a este trecho. */
  n: number;
  /** Id do parágrafo no banco: é por ele que a Citação exibida é lida. */
  paragrafoId: string;
  idioma: "pt" | "en" | string;
  texto: string;
  /** Resumo e palavras-chave em português da seção. Só auxílio: nunca sustenta sozinho. */
  apoioPt: string | null;
};

export type AfirmacaoDoModelo = {
  texto: string;
  marcadores: readonly number[];
  /** Trechos literais «...» que o modelo diz ter tirado do parágrafo citado. */
  citado: readonly string[];
};

export type Motivo =
  | "sem_marcador"
  | "marcador_inexistente"
  | "citacao_forjada"
  | "nao_sustenta"
  | "duvida";

export type Veredito =
  | { aceita: true; trechosUsados: readonly number[] }
  | { aceita: false; motivo: Motivo };

export type Limiar = {
  /** Fração mínima dos termos de conteúdo da afirmação encontrados no trecho (0 a 1). */
  cobertura: number;
  /** Mínimo de palavras da citação literal quando a afirmação e o parágrafo estão em idiomas diferentes. */
  minTokensCitados: number;
  /** Mínimo de termos de conteúdo numa afirmação (uma só palavra, como um nome próprio, não sustenta nada). */
  minTermos: number;
};

// Limites de tamanho: a entrada vem de um modelo e pode ser hostil. Acima disso, recusa sem processar.
const MAX_TEXTO = 20_000;
const MAX_CITACAO = 4_000;
const MAX_CITACOES = 32;
const MAX_MARCADORES = 32;
const MAX_PARAGRAFO = 200_000;
const MAX_SENTENCAS = 200;

const RECUSA_DUVIDA: Veredito = { aceita: false, motivo: "duvida" };
const recusa = (motivo: Motivo): Veredito => ({ aceita: false, motivo });

// Símbolos que carregam sentido e que a normalização apagaria: "+10" e "-10", "10%" e "10", "<" e ">". Viram palavras
// (letras) para que dois textos que só diferem por eles NÃO sejam tidos por iguais.
const SIMBOLOS: Readonly<Record<string, string>> = {
  "+": " sinalmais ",
  "%": " porcento ",
  $: " dolar ",
  "€": " euro ",
  "£": " libra ",
  "¥": " iene ",
  "°": " grau ",
  "<": " menorque ",
  ">": " maiorque ",
  "=": " igual ",
  "±": " maismenos ",
  "×": " vezes ",
  "÷": " dividido ",
  "≤": " menorigual ",
  "≥": " maiorigual ",
  "≠": " diferente ",
  "∞": " infinito ",
};
const SIMBOLOS_RE = /[+%$€£¥°<>=±×÷≤≥≠∞]/gu;
// Sinal COLADO a um algarismo (sem espaço), sem letra nem algarismo antes; travessão nunca é sinal ('10 – 20' é intervalo) ("-10", "+10", "−10"): "26-36" (intervalo) não conta.
const SINAL_RE = /(^|[^\p{L}\p{N}])([+\-−])(?=\p{N})/gu;

// Marca de "isto era um símbolo, não a palavra": caractere de uso privado, que o texto de entrada nunca traz (é removido
// antes). "€" vira [marca, "euro"] e a palavra "euro" fica só "euro": as duas formas não são iguais.
const MARCA = "\uE000";
const MARCA_VIRGULA = "\uE001";
const MARCA_PONTO = "\uE002";

function trocarSimbolos(s: string): string {
  return (
    s
      .replace(SINAL_RE, (_t, antes: string, sinal: string) =>
        sinal === "+" ? `${antes} ${MARCA} sinalmais ` : `${antes} ${MARCA} sinalmenos `,
      )
      .replace(SIMBOLOS_RE, (c) => ` ${MARCA}${SIMBOLOS[c] ?? " "}`)
      // "1,5" e "1.5" não são o mesmo texto ("1,500" é um e meio; "1.500" é mil e quinhentos, em português) e "1 5" são dois
      .replace(/(?<=\p{N}),(?=\p{N})/gu, ` ${MARCA_VIRGULA} `)
      .replace(/(?<=\p{N})\.(?=\p{N})/gu, ` ${MARCA_PONTO} `)
  );
}

/**
 * NFC (só a composição canônica: "o" + acento = "ô"; SEM compatibilidade, que apagaria "Ⓐ" em "A" e "ﬁ" em "fi"), com os acentos preservados: "avó" e "avô" são pessoas diferentes) e com os
 * símbolos de sentido trocados por palavras; a caixa é preservada. Expoentes, índices e frações (`\p{No}`: "³", "½")
 * viram palavra própria ANTES da compatibilidade, que os reduziria a algarismo comum ("10³" não é "103").
 */
function preparar(s: string): string {
  // Expoentes, índices, frações e letras sobrescritas ("ª", "º", "ⁿ"): a compatibilidade os reduziria a algarismo ou
  // letra comum ("nº" viraria "no", "10³" viraria "103").
  const semCompatibilidadeEnganosa = s
    .replace(/[\uE000-\uF8FF]/gu, " \uFFFD ")
    .replace(
      /[\p{No}\p{Lm}\u00AA\u00BA\u2100-\u214F\u{1D400}-\u{1D7FF}]/gu,
      (c) => ` ${MARCA} nr${(c.codePointAt(0) ?? 0).toString(16)} `,
    );
  return trocarSimbolos(trocarSimbolos(semCompatibilidadeEnganosa).normalize("NFC"));
}

/** Preparado, minúsculas, tudo que não é letra ou algarismo vira um espaço só. */
export function normalizar(s: string): string {
  return preparar(s)
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\p{M}]+/gu, " ")
    .trim();
}

/** Tira os espaços do fim e UM ponto final de sentença. Reticências ("..." e "…") ficam: "0,999…" não é "0,999". */
function semPontoFinal(s: string): string {
  const t = s.trimEnd();
  return t.endsWith(".") && !t.endsWith("..") ? t.slice(0, -1).trimEnd() : t;
}

// Travessões e hífen valem o mesmo ("26-36" e "26–36"); o SINAL DE MENOS "−" (U+2212) é outro símbolo: "10−20" é subtração.
const TRACO = /^[-‐‑‒–—]$/u;
// Pontuação comum que não muda o que um número quer dizer. Qualquer outro símbolo ao lado de um número ("‰", "‱", "′",
// "″") faz parte da âncora; fora de números vira âncora verbatim, pois não há equivalência conhecida entre idiomas.
const BENIGNA = /^[,.;:!?()[\]{}"'“”‘’«»„‟‹›\-‐‑‒–—/\\]$/u;

/**
 * Sigla ou símbolo de unidade: maiúscula interna ou palavra toda em maiúsculas. A CAIXA vale em toda a comparação
 * ("Day" é nome, "day" é dia; "Mg" é megagrama, "mg" é miligrama; "B" é byte, "b" é bit; "A" é variável, "a" é artigo;
 * "Gal" é aceleração, "gal" é galão): nenhuma palavra perde a maiúscula, nem a que abre a frase.
 */
function ehSigla(cru: string): boolean {
  const interna = /\p{Lu}/u.test(cru.slice(1));
  const toda = cru.length >= 2 && cru === cru.toUpperCase() && /\p{Lu}/u.test(cru);
  return interna || toda;
}

/**
 * Forma de comparar CITAÇÃO LITERAL: como `normalizar` (espaço e acento por NFKC, SEM perder a caixa), mas
 * COM a pontuação estrutural, porque ela decide quem fez o quê: «Jesus disse: Pilatos morreu.» não é uma citação de
 * "Jesus, disse Pilatos, morreu." Aspas e travessões equivalentes valem uma ficha só. O ponto final solto de uma
 * citação fica fora (a citação pode parar antes do ponto).
 */
export function literal(s: string): string {
  const toks = preparar(semPontoFinal(s)).match(/[\p{L}\p{N}\p{M}]+|[^\p{L}\p{N}\p{M}\s]/gu) ?? [];
  return toks
    .map((x) => {
      if (/[\p{L}\p{N}\p{M}]/u.test(x)) return x;
      if (/^["“”«»„‟]$/u.test(x)) return '%"';
      if (/^['‘’‚‛‹›]$/u.test(x)) return "%'";
      if (TRACO.test(x)) return "%-";
      return `%${x}`;
    })
    .join(" ");
}

function ehTexto(v: unknown): v is string {
  return typeof v === "string";
}

function marcadorValido(n: unknown): n is number {
  return typeof n === "number" && Number.isSafeInteger(n) && n >= 1;
}

/** Marcadores `[n]` escritos no texto. Número fora do inteiro seguro vira NaN (e será "inexistente"). */
function marcadoresDoTexto(texto: string): number[] {
  const achados: number[] = [];
  for (const m of texto.matchAll(/\[(\d{1,30})\]/g)) {
    const n = Number(m[1]);
    achados.push(Number.isSafeInteger(n) ? n : Number.NaN);
    if (achados.length > MAX_MARCADORES * 4) break;
  }
  return achados;
}

/** Trechos «...» escritos no próprio texto da afirmação. */
function citacoesDoTexto(texto: string): string[] {
  const achados: string[] = [];
  for (const m of texto.matchAll(/«([^«»]*)»/g)) {
    achados.push(m[1] ?? "");
    if (achados.length > MAX_CITACOES * 4) break;
  }
  return achados;
}

function limiarValido(l: unknown): l is Limiar {
  if (typeof l !== "object" || l === null) return false;
  const { cobertura, minTokensCitados, minTermos } = l as Record<string, unknown>;
  return (
    typeof cobertura === "number" &&
    Number.isFinite(cobertura) &&
    cobertura > 0 &&
    cobertura <= 1 &&
    typeof minTokensCitados === "number" &&
    Number.isSafeInteger(minTokensCitados) &&
    minTokensCitados >= 1 &&
    typeof minTermos === "number" &&
    Number.isSafeInteger(minTermos) &&
    minTermos >= 1
  );
}

/**
 * Veredito sobre UMA afirmação. A primeira verificação que reprova descarta:
 * (1) tem marcador; (2) todo marcador existe; (3) toda citação literal é subcadeia do parágrafo citado.
 */
export function validar(
  a: AfirmacaoDoModelo,
  recuperados: ReadonlyMap<number, Trecho>,
  limiar: Limiar,
): Veredito {
  try {
    return validarSemProteger(a, recuperados, limiar);
  } catch {
    return RECUSA_DUVIDA;
  }
}

function validarSemProteger(
  a: AfirmacaoDoModelo,
  recuperados: ReadonlyMap<number, Trecho>,
  limiar: Limiar,
): Veredito {
  if (!limiarValido(limiar)) return RECUSA_DUVIDA;
  if (typeof a !== "object" || a === null) return RECUSA_DUVIDA;
  if (!ehTexto(a.texto) || !Array.isArray(a.marcadores) || !Array.isArray(a.citado)) {
    return RECUSA_DUVIDA;
  }
  if (!(recuperados instanceof Map)) return RECUSA_DUVIDA;
  if (a.texto.length > MAX_TEXTO) return RECUSA_DUVIDA;
  if (a.citado.length > MAX_CITACOES || a.marcadores.length > MAX_MARCADORES) return RECUSA_DUVIDA;
  for (const c of a.citado) {
    if (!ehTexto(c) || c.length > MAX_CITACAO) return RECUSA_DUVIDA;
  }

  // (1) marcador: o declarado e o escrito no texto contam juntos.
  const todos = [...(a.marcadores as readonly unknown[]), ...marcadoresDoTexto(a.texto)];
  if (todos.length === 0) return recusa("sem_marcador");

  // (2) todo marcador existe e o trecho confere com a própria chave (mapa torto = marcador não confiável).
  const existentes: number[] = [];
  for (const n of todos) {
    if (!marcadorValido(n)) return recusa("marcador_inexistente");
    const t = recuperados.get(n);
    if (
      t === undefined ||
      typeof t !== "object" ||
      t === null ||
      t.n !== n ||
      !ehTexto(t.texto) ||
      !ehTexto(t.paragrafoId) ||
      !ehTexto(t.idioma) ||
      t.texto.length > MAX_PARAGRAFO
    ) {
      return recusa("marcador_inexistente");
    }
    if (!existentes.includes(n)) existentes.push(n);
  }
  if (existentes.length > MAX_MARCADORES) return RECUSA_DUVIDA;

  // As afirmações do texto, cada uma com os marcadores que a SEGUEM. Texto que afirma algo (ou cita «...») depois do
  // último marcador não tem Citação: sem marcador.
  const segmentos = segmentar(a.texto, existentes);
  if (segmentos === null) return recusa("sem_marcador");
  if (segmentos === "duvida") return RECUSA_DUVIDA;
  const usados: number[] = [];
  for (const seg of segmentos)
    for (const n of seg.marcadores) if (!usados.includes(n)) usados.push(n);

  // (3) cada citação literal é subcadeia, em fronteira de palavra, de um parágrafo CITADO: a do texto, de um dos
  // marcadores da própria afirmação; a da lista `citado`, de algum dos marcadores usados. Nunca de um parágrafo
  // recuperado que ninguém citou, nem de outro marcador.
  const memoParagrafo = new Map<number, string>();
  const paragrafoDe = (n: number) => {
    let p = memoParagrafo.get(n);
    if (p === undefined) {
      p = ` ${literal((recuperados.get(n) as Trecho).texto)} `;
      memoParagrafo.set(n, p);
    }
    return p;
  };
  const dosMarcadores = (ns: readonly number[], q: string) =>
    ns.some((n) => paragrafoDe(n).includes(` ${q} `));
  const doArray: Citacao[] = [];
  for (const c of a.citado as readonly string[]) {
    const q = literal(c);
    if (q === "" || !dosMarcadores(usados, q)) return recusa("citacao_forjada");
    doArray.push({ lit: q, cru: c });
  }
  const citacoesDoSegmento: Citacao[][] = [];
  for (const seg of segmentos) {
    const doSeg: Citacao[] = [];
    for (const c of citacoesDoTexto(seg.texto)) {
      const q = literal(c);
      if (q === "" || !dosMarcadores(seg.marcadores, q)) return recusa("citacao_forjada");
      doSeg.push({ lit: q, cru: c });
    }
    if (doSeg.length + doArray.length > MAX_CITACOES) return RECUSA_DUVIDA;
    citacoesDoSegmento.push(doSeg);
  }

  // (4) cada afirmação tem de ser sustentada pelos trechos dos seus marcadores.
  for (const [i, seg] of segmentos.entries()) {
    const motivo = avaliarSegmento(
      seg,
      recuperados,
      [...doArray, ...(citacoesDoSegmento[i] as Citacao[])],
      limiar,
    );
    if (motivo !== null) return recusa(motivo);
  }
  return { aceita: true, trechosUsados: usados };
}

// ---------------------------------------------------------------------------------------------------------------
// (4) A afirmação é sustentada pelo trecho? Verificação LÉXICA e ESTRITA (rodadas 1 e 2 do Codex): para o mesmo
// idioma, ela só ACEITA a afirmação que é, sentença por sentença, a mesma sentença do trecho citado (sem diferença de
// caixa, acento, pontuação, artigos nem forma do número) e DESCARTA o resto, inclusive paráfrase boa. Aceitar menos que
// isso (cobertura de palavras, subsequência, janela) deixa passar a invenção diluída, o qualificador omitido ("quase",
// "menos de"), a negação deslocada e o número trocado: cada um foi provado por entrada. O falso descarte é medido e
// declarado; o falso aceite, não. O que ela não vê (sinônimo, antônimo, causa, contexto fora da sentença, a RELEVÂNCIA
// de uma citação em outro idioma) fica para a porta semântica da Fase 4: `validar` sozinho NÃO libera o Assistente.
// ---------------------------------------------------------------------------------------------------------------

/** O Assistente responde em português; qualquer outro idioma de trecho é "idioma diferente" (falha fechada). */
const IDIOMA_DA_AFIRMACAO = "pt";

/**
 * O limiar de cobertura NÃO aceita nada (cobertura parcial deixaria passar a invenção diluída entre palavras
 * verdadeiras). Ele só separa o motivo do descarte: perto do limiar é `duvida`, longe é `nao_sustenta`.
 */
const MARGEM_DE_DUVIDA = 0.1;

/** Palavras de conteúdo mínimas numa citação em outro idioma (cinco palavras vazias não são citação). */
const MIN_CONTEUDO_NA_CITACAO = 2;

// NADA fica fora da comparação: nem artigo ("a capital" é a cidade, "o capital" é o dinheiro), nem "mais", "menos",
// "quase", "só", "se", "não". Palavra pequena também muda o sentido.

const VAZIAS_EN: ReadonlySet<string> = new Set(
  (
    "the and for are was were been being have has had does did not but nor yet its his her their them they " +
    "she him who whom whose which what when where why how this that these those with from into onto upon over " +
    "under than then there here also only just very can could would should shall will may might must our your " +
    "you one all any some such each both either neither"
  ).split(" "),
);

// Palavras que só têm sentido no contexto de quem escreveu ("ele", "isso", "este", "seu", "lá", "hoje"): a sentença
// do trecho continua igual, mas o referente muda quando ela vai para a resposta. Afirmação com elas é dúvida.
const DEIXIS: ReadonlySet<string> = new Set(
  (
    "ele ela eles elas isso isto aquilo este esta estes estas esse essa esses essas aquele aquela aqueles aquelas " +
    "seu sua seus suas lhe lhes ali lá aqui aí hoje ontem amanhã agora então anteriormente mencionado " +
    "supracitado referido citado dito tal mesmo mesma outro outra outros outras"
  ).split(" "),
);

const NEGACAO_PT: ReadonlySet<string> = new Set(
  "nao não nunca jamais nem nenhum nenhuma nenhuns nenhumas ninguem ninguém nada tampouco sem".split(
    " ",
  ),
);
const NEGACAO_EN: ReadonlySet<string> = new Set(
  "not no never nor neither none nobody nothing nowhere without cannot".split(" "),
);

// Números por extenso (português e inglês) viram o mesmo token dos algarismos: "dez", "ten" e "10" são uma âncora só.
// Uma sequência de números por extenso ("cento e dez", "twenty two") vira UMA âncora composta, que nunca é igual a um
// dos seus pedaços. "um"/"uma" contam como o número 1 (um artigo indefinido ambíguo não pode sumir: "por um ano" não é
// "for ten years"). Fora de propósito: os ordinais (palavras comuns, conferidas como palavras).
const NUMEROS: ReadonlyMap<string, number> = new Map(
  (
    "zero:0 nil:0 nought:0 um:1 uma:1 dois:2 duas:2 tres:3 quatro:4 cinco:5 seis:6 sete:7 oito:8 nove:9 dez:10 onze:11 doze:12 treze:13 " +
    "catorze:14 quatorze:14 quinze:15 dezesseis:16 dezessete:17 dezoito:18 dezenove:19 vinte:20 trinta:30 " +
    "quarenta:40 cinquenta:50 sessenta:60 setenta:70 oitenta:80 noventa:90 cem:100 cento:100 duzentos:200 " +
    "duzentas:200 trezentos:300 trezentas:300 quatrocentos:400 quatrocentas:400 quinhentos:500 quinhentas:500 " +
    "seiscentos:600 seiscentas:600 setecentos:700 setecentas:700 oitocentos:800 oitocentas:800 novecentos:900 " +
    "novecentas:900 dezasseis:16 dezassete:17 trilhao:1000000000000 trilhoes:1000000000000 trillions:1000000000000 " +
    "mil:1000 milhao:1000000 milhoes:1000000 bilhao:1000000000 bilhoes:1000000000 billion:1000000000 " +
    "trillion:1000000000000 " +
    "two:2 three:3 four:4 five:5 six:6 seven:7 eight:8 nine:9 ten:10 eleven:11 twelve:12 thirteen:13 " +
    "fourteen:14 fifteen:15 sixteen:16 seventeen:17 eighteen:18 nineteen:19 twenty:20 thirty:30 forty:40 " +
    "fifty:50 sixty:60 seventy:70 eighty:80 ninety:90 hundred:100 thousand:1000 million:1000000"
  )
    .split(" ")
    .map((par) => {
      const [palavra, valor] = par.split(":");
      return [palavra as string, Number(valor)] as const;
    }),
);

// "três" e "milhão" têm acento no texto; a lista acima os traz sem, então a consulta aceita as duas formas.
const NUMEROS_SEM_ACENTO: ReadonlyMap<string, number> = new Map([
  ["três", 3],
  ["milhão", 1000000],
  ["milhões", 1000000],
  ["trilhão", 1000000000000],
  ["trilhões", 1000000000000],
  ["bilhão", 1000000000],
  ["bilhões", 1000000000],
]);
const ehNumeroPorExtenso = (w: string) => NUMEROS.has(w) || NUMEROS_SEM_ACENTO.has(w);
const valorPorExtenso = (w: string) => NUMEROS.get(w) ?? NUMEROS_SEM_ACENTO.get(w);

// Ordinais viram âncora própria ("#o2"): "no segundo século" não é "in the first century". "segundo" preposição
// ("segundo Tácito") também vira âncora, o que só faz descartar mais: falha fechada.
const ORDINAIS: ReadonlyMap<string, number> = (() => {
  const m = new Map<string, number>();
  // português: masculino singular, e daí feminino e plurais ("primeiro", "primeira", "primeiros", "primeiras")
  for (const par of (
    "primeiro:1 segundo:2 terceiro:3 quarto:4 quinto:5 sexto:6 sétimo:7 oitavo:8 nono:9 décimo:10 undécimo:11 " +
    "duodécimo:12 vigésimo:20 trigésimo:30 quadragésimo:40 quinquagésimo:50 sexagésimo:60 septuagésimo:70 " +
    "setuagésimo:70 octogésimo:80 nonagésimo:90 centésimo:100 milésimo:1000"
  ).split(" ")) {
    const [palavra, valor] = par.split(":") as [string, string];
    const radical = palavra.slice(0, -1);
    for (const fim of ["o", "a", "os", "as"]) m.set(radical + fim, Number(valor));
  }
  // Ordinais ingleses ficam FORA: "a third" é fração, "first" e "second" são advérbio e verbo, "third larger" é aumento.
  // Sem equivalência automática, "terceiro" só passa se a citação trouxer a mesma palavra (na prática, é descartado).
  return m;
})();
// Ordinais ingleses: "first" também é advérbio ("Pilate first collected"). Na citação só valem logo depois de artigo,
// possessivo ou preposição ("the first", "in the first", "his third").
const ORDINAIS_EN: ReadonlySet<string> = new Set(
  (
    "third fourth fifth sixth seventh eighth ninth tenth eleventh twelfth thirteenth fourteenth fifteenth " +
    "sixteenth seventeenth eighteenth nineteenth twentieth thirtieth fortieth fiftieth sixtieth seventieth " +
    "eightieth ninetieth hundredth thousandth millionth"
  ).split(" "),
);
const ANTES_DE_ORDINAL_EN: ReadonlySet<string> = new Set(
  "the a an this that his her their its our my your in on of at by to for from with and or".split(
    " ",
  ),
);
// Frações que NÃO são ordinais ("um terço" e "a quarter" não são "o terceiro" nem "o quarto"): âncora própria.
const FRACOES: ReadonlyMap<string, number> = new Map([
  ["terço", 3],
  ["terços", 3],
  ["quarter", 4],
  ["quarters", 4],
]);
// Qualquer outra forma em "-ésimo/-ésima" (e plurais) é ordinal: vira âncora pela própria palavra.
const ORDINAL_DESCONHECIDO = /ésim[oa]s?$/u;

const ROMANO_RE = /^(?=[IVXLCDM])M{0,3}(?:CM|CD|D?C{0,3})(?:XC|XL|L?X{0,3})(?:IX|IV|V?I{0,3})$/;
const VALOR_ROMANO: Readonly<Record<string, number>> = {
  I: 1,
  V: 5,
  X: 10,
  L: 50,
  C: 100,
  D: 500,
  M: 1000,
};

function valorRomano(r: string): number {
  let total = 0;
  for (let i = 0; i < r.length; i++) {
    const v = VALOR_ROMANO[r[i] as string] ?? 0;
    const prox = VALOR_ROMANO[r[i + 1] as string] ?? 0;
    total += v < prox ? -v : v;
  }
  return total;
}

function palavras(normalizado: string): string[] {
  return normalizado === "" ? [] : normalizado.split(" ");
}

type Analise = {
  /** Todas as palavras (minúsculas, COM acento e artigo) e a pontuação estrutural ("%..."), na ordem. */
  fichas: string[];
  /** Palavras que não são âncora: o que o resumo em português tem de cobrir entre idiomas. */
  termos: Set<string>;
  /** Âncoras: algarismos (de qualquer escrita), números por extenso, ordinais, romanos maiúsculos e símbolos. */
  ancoras: Set<string>;
  /** As mesmas âncoras NA ORDEM em que aparecem (com "/" e ":" entre números): data e fração têm estrutura. */
  sequencia: string[];
};

// Palavras que a normalização põe no lugar de símbolos de sentido ("+", "%", "<"...): são âncoras, pois "+10" e "-10"
// têm o mesmo número e sentidos opostos.
const PALAVRAS_DE_SIMBOLO: ReadonlySet<string> = new Set([
  ...Object.values(SIMBOLOS).map((v) => v.trim()),
  "sinalmenos",
]);

// Palavras de quantidade que, como os números, só valem se a citação trouxer a MESMA palavra (não há equivalência
// entre idiomas): sem isso o resumo em português as "sustentaria" sozinho.
const QUANTIDADES: ReadonlySet<string> = new Set(
  (
    "metade half dobro triplo dúzia dúzias dozen dozens dezena dezenas centena centenas " +
    "milhar milhares hundreds thousands par pares casal ambos ambas both todos todas todo toda all " +
    "every each cada vários várias several many muitos muitas poucos poucas few alguns algumas maioria majority " +
    "minoria minority nenhum nenhuma none zero nada avos"
  ).split(" "),
);

// Unidades de tempo, medida e moeda, e meses e dias da semana: o mesmo conceito em português e inglês vira UMA âncora
// ("anos" e "years" são `year`), e o número a leva junto ("10 anos" não é "10 dias" nem "5 anos").
function mapaDe(lista: string): ReadonlyMap<string, string> {
  const m = new Map<string, string>();
  for (const grupo of lista.split(";")) {
    const [canon, formas] = grupo.split("=") as [string, string];
    for (const f of formas.split(" ")) m.set(f, canon);
  }
  return m;
}
const UNIDADES: ReadonlyMap<string, string> = mapaDe(
  "year=ano anos year years;month=mês meses month months;week=semana semanas week weeks;day=dia dias day days;" +
    "hour=hora horas hour hours;minute=minuto minutos;century=século séculos century centuries;" +
    "millennium=milênio milênios millennium millennia;decade=década décadas decade decades;" +
    "meter=metro metros;kilometer=quilômetro quilômetros km kilometer kilometers kilometre kilometres;" +
    "mile=milha milhas mile miles;degree=grau graus;percent=porcento percent percentage;" +
    "usd=dolar dolares dólar dólares dollar dollars;eur=euro euros;gbp=libra libras;" +
    "jpy=iene;brl=reais;talent=talento talentos;coin=moeda moedas",
);
// Nomes de mês e de dia em inglês (também nomes de pessoa, verbos e adjetivos): só valem como data colados a um número.
const MESES_EM_INGLES: ReadonlySet<string> = new Set(
  (
    "january february march april may june july august september october november december sunday monday " +
    "tuesday wednesday thursday friday saturday"
  ).split(" "),
);
// Modificadores ingleses que também são preposição ou advérbio comum ("a story about", "ruled over", "just"): fora de
// um número não valem como âncora.
// Vocabulário de âncora que é PORTUGUÊS: na citação em inglês essas palavras nunca fabricam âncora ("e" é a constante
// matemática, "mil" é unidade de comprimento, "par" é golfe, "contra" é argumento, "hora" é dança, "libra" é signo, "metro" é
// trem). O vocabulário inglês, por sua vez, só vale na citação.
const FORMAS_PORTUGUESAS_DE_ANCORA: ReadonlySet<string> = new Set(
  (
    "antes depois durante desde acima abaixo dentro fora contra norte sul leste oeste porque mas porém embora " +
    "portanto e ou exceto sem até sempre diariamente frequentemente raramente anualmente novamente primeiramente " +
    "ontem amanhã ano anos mês meses semana semanas dia dias hora horas minuto minutos século séculos milênio " +
    "milênios década décadas metro metros quilômetro quilômetros milha milhas grau graus porcento dolar dolares " +
    "dólar dólares euro euros libra libras iene reais talento talentos moeda moedas mais menos cerca aproximadamente " +
    "quase exatamente apenas somente mínimo máximo metade dobro triplo dúzia dúzias dezena dezenas centena " +
    "centenas milhar milhares par pares casal ambos ambas todos todas todo toda cada vários várias muitos muitas " +
    "poucos poucas alguns algumas maioria minoria nenhum nenhuma nada avos janeiro fevereiro março abril maio " +
    "junho julho agosto setembro outubro novembro dezembro domingo sábado um uma dois duas tres três quatro cinco " +
    "seis sete oito nove dez onze doze treze catorze quatorze quinze dezesseis dezasseis dezessete dezassete " +
    "dezoito dezenove vinte trinta quarenta cinquenta sessenta setenta oitenta noventa cem cento duzentos " +
    "duzentas trezentos trezentas quatrocentos quatrocentas quinhentos quinhentas seiscentos seiscentas " +
    "setecentos setecentas oitocentos oitocentas novecentos novecentas mil milhão milhões bilhão bilhões " +
    "trilhão trilhões terço terços"
  ).split(" "),
);
const MODIFICADORES_AMBIGUOS_EN: ReadonlySet<string> = new Set(
  "over under about around just only".split(" "),
);

// Palavras inglesas de unidade que também são verbo, adjetivo ou outra coisa ("pounds" bate, "minute" é miúdo, "talent"
// é dom, "degree" é diploma): só valem como unidade logo DEPOIS de um número.
const UNIDADES_AMBIGUAS_EN: ReadonlySet<string> = new Set(
  "pound pounds minute minutes talent talents coin coins degree degrees second seconds meter meters metre metres".split(
    " ",
  ),
);
// Dias da semana escritos "segunda-feira": o nome é de ordinal, o conjunto "X-feira" é o dia (mesmas âncoras de Monday...).
const DIAS_DE_FEIRA: ReadonlyMap<string, string> = new Map([
  ["segunda", "d1"],
  ["terça", "d2"],
  ["quarta", "d3"],
  ["quinta", "d4"],
  ["sexta", "d5"],
]);
const MESES_E_DIAS: ReadonlyMap<string, string> = mapaDe(
  "m1=janeiro january;m2=fevereiro february;m3=março march;m4=abril april;m5=maio may;m6=junho june;" +
    "m7=julho july;m8=agosto august;m9=setembro september;m10=outubro october;m11=novembro november;" +
    "m12=dezembro december;d0=domingo sunday;d1=monday;d2=tuesday;d3=wednesday;d4=thursday;d5=friday;" +
    "d6=sábado saturday",
);

// O que pode vir logo DEPOIS de um número e muda o que ele quer dizer: 10% não é 10, 10 graus não é 10 reais.
const SUFIXOS: ReadonlySet<string> = new Set(
  [...PALAVRAS_DE_SIMBOLO].filter(
    (x) => x !== "sinalmais" && x !== "sinalmenos" && !UNIDADES.has(x),
  ),
);

/**
 * A comparação de sentenças usa as PALAVRAS como estão ("uma guarda" não é "um guarda", "dez" não é "10"); os valores
 * ficam nas âncoras, que servem à conferência entre idiomas e à de números: algarismo de qualquer escrita, número por
 * extenso (uma sequência vira UMA âncora composta, nunca igual a um dos pedaços), ordinal, numeral romano maiúsculo e
 * os símbolos de sentido. A PONTUAÇÃO ESTRUTURAL ("%,", "%:", "%\"", "%?"...) entra nas fichas: ela muda quem fez o quê
 * ("Jesus, disse Pilatos, morreu" não é "Jesus disse: Pilatos morreu") e se há afirmação ("...?" é pergunta). Só o ponto
 * final de sentença sai.
 */
// Palavras que, antes de um número, mudam o que ele afirma: "mais de 10" não é "10", "quase 10" não é "exatamente 10".
// O mesmo conceito em português e inglês vira uma só (`more`, `less`...); o que não tiver equivalência aqui só passa
// se for a MESMA palavra na citação (na prática, é descartado).
const MODIFICADORES: ReadonlyMap<string, string> = mapaDe(
  "more=mais more over acima;less=menos less under abaixo;almost=quase almost nearly;" +
    "about=cerca aproximadamente about around approximately roughly;exactly=exatamente exactly;" +
    "only=apenas somente only just;least=mínimo least;most=máximo most",
);

// Só entram do lado inglês as relações sem outro uso comum ("thus" é também "assim", "however" e "but" têm usos
// adverbiais, "above" e "inside" são substantivos): as outras ficam só do lado português e nunca casam.
// Palavras de RELAÇÃO que invertem o sentido se trocadas ("antes de Tibério" não é "after Tiberius"). Têm equivalente nos
// dois idiomas e viram âncora própria: a afirmação só passa se a citação trouxer a mesma relação.
const RELACOES: ReadonlyMap<string, string> = mapaDe(
  "before=antes;after=depois;during=durante during;since=desde;above=acima;" +
    "below=abaixo;inside=dentro within;outside=fora;against=contra against;" +
    "north=norte north;south=sul south;east=leste east;west=oeste west;because=porque because;" +
    "but=mas porém;although=embora although;therefore=portanto therefore;" +
    "and=e and;or=ou or;except=exceto;unless=unless;without=sem without;until=até until;" +
    "always=sempre always;daily=diariamente;often=frequentemente often;rarely=raramente rarely;" +
    "yearly=anualmente annually;again=novamente again;first=primeiramente firstly;yesterday=ontem yesterday;tomorrow=amanhã tomorrow",
);

// Palavras gramaticais que não são "a coisa contada" nem modificador: ficam fora da amarração do número.
const FUNCIONAIS: ReadonlySet<string> = new Set(
  (
    "o a os as de do da dos das em no na nos nas por pelo pela pelos pelas para pra com ao aos à às e ou mas " +
    "que se of the and or in on at to for from by with an is was were be been are it its this that these those " +
    "than then into as foi era são ser"
  ).split(" "),
);

// Conectores entre números: "10 a 20" (intervalo) não é "10 e 20" (lista) nem "10 ou 20" (alternativa).
const CONECTORES: Readonly<Record<string, string>> = {
  a: "R",
  até: "R",
  ate: "R",
  to: "R",
  through: "R",
  thru: "R",
  until: "R",
  e: "L",
  and: "L",
  ",": "L",
  "&": "L",
  ou: "O",
  or: "O",
};

function analisar(s: string, daCitacao = false): Analise {
  const fichas: string[] = [];
  const termos = new Set<string>();
  const ancoras = new Set<string>();
  const sequencia: string[] = [];
  const ancorar = (a: string) => {
    ancoras.add(a);
    sequencia.push(a);
  };
  const achados = [
    ...preparar(semPontoFinal(s)).matchAll(/[\p{L}\p{N}\p{M}]+|[^\p{L}\p{N}\p{M}\s]/gu),
  ];
  const toks = achados.map((m) => m[0]);
  const posicoes = achados.map((m) => m.index ?? 0);
  const minusculo = (k: number) => (toks[k] ?? "").toLowerCase();
  // Na citação em inglês, palavra do vocabulário PORTUGUÊS de âncora é palavra comum ("e" constante, "mil" unidade, "dia"
  // nome, "par" golfe...): nunca fabrica âncora, em nenhum lugar (número, unidade, modificador, conector, ordinal). Exceção:
  // a palavra que a normalização pôs no lugar de um símbolo (vem logo depois da marca) é do símbolo, não do idioma.
  const ptNaCitacao = (k: number): boolean => {
    if (!daCitacao || toks[k - 1] === MARCA) return false;
    const w = minusculo(k);
    return (
      FORMAS_PORTUGUESAS_DE_ANCORA.has(w) ||
      ORDINAIS.has(w) ||
      ORDINAL_DESCONHECIDO.test(w) ||
      w === "terça" ||
      w === "sexta"
    );
  };
  const colado = (a: number, b: number) =>
    (posicoes[a] ?? 0) + (toks[a]?.length ?? 0) === posicoes[b];
  const soLetras = (k: number) => /^\p{L}+$/u.test(toks[k] ?? "");
  // Componente de palavra composta com hífen ("coin-operated", "guarda-chuva"): sozinho não vale como unidade, mês,
  // ordinal ou qualquer outra âncora; a palavra composta é outra coisa.
  const emComposta = (k: number) =>
    (TRACO.test(toks[k + 1] ?? "") &&
      colado(k, k + 1) &&
      soLetras(k + 2) &&
      colado(k + 1, k + 2)) ||
    (TRACO.test(toks[k - 1] ?? "") && colado(k - 1, k) && soLetras(k - 2) && colado(k - 2, k - 1));
  // ficha de um token já consumido por uma sequência (número, ordinal): as mesmas regras do laço principal
  const fichaDe = (k: number): string => {
    const t = toks[k] ?? "";
    if (/[\p{L}\p{N}\p{M}]/u.test(t)) return t;
    if (/^["“”«»„‟]$/u.test(t)) return '%"';
    if (/^['‘’‚‛‹›]$/u.test(t)) return "%'";
    if (TRACO.test(t)) return "%-";
    return `%${t}`;
  };
  let fimDoNumeroAnterior = -1;
  // Âncora numérica COMPOSTA: o valor com o símbolo que vem antes (sinal, moeda) e os símbolos e unidades que vêm
  // depois (%, graus, anos). "+10", "-10", "10", "10%" e "10 anos" são âncoras diferentes, nunca uma só. A sequência
  // leva também o conector entre dois números ("a", "e", "ou", "-") e o "entre": intervalo, lista e alternativa
  // têm sentidos diferentes.
  const lexicoConhecido = (w: string) =>
    UNIDADES.has(w) ||
    MESES_E_DIAS.has(w) ||
    ORDINAIS.has(w) ||
    FRACOES.has(w) ||
    QUANTIDADES.has(w) ||
    NUMEROS.has(w) ||
    NUMEROS_SEM_ACENTO.has(w) ||
    PALAVRAS_DE_SIMBOLO.has(w) ||
    FUNCIONAIS.has(w) ||
    w in CONECTORES ||
    MODIFICADORES.has(w) ||
    RELACOES.has(w) ||
    ORDINAL_DESCONHECIDO.test(w);
  const ancorarNumero = (valor: string, antes: number, depois: number) => {
    const anterior = minusculo(antes - 1);
    const moedaAntes = ptNaCitacao(antes - 1) ? undefined : UNIDADES.get(anterior);
    const anteriorCru = toks[antes - 1] ?? "";
    const simboloAntes =
      anteriorCru !== "" && !/[\p{L}\p{N}\p{M}]/u.test(anteriorCru) && !BENIGNA.test(anteriorCru);
    const prefixo = PALAVRAS_DE_SIMBOLO.has(anterior)
      ? `${anterior}:`
      : simboloAntes
        ? `y${anteriorCru}:`
        : "";
    let sufixo =
      moedaAntes !== undefined && !PALAVRAS_DE_SIMBOLO.has(anterior) ? `:u:${moedaAntes}` : "";
    // modificadores ao redor do número ("mais de", "quase", "pelo menos" antes; "ou mais", "or less" depois): até três
    // palavras para cada lado, pulando as gramaticais. "pelo menos" é `least`, não `less`.
    const modificadoresAntes: string[] = [];
    for (let k = antes - 1; k >= 0 && k >= antes - 3; k--) {
      const t = minusculo(k);
      const m = ptNaCitacao(k)
        ? undefined
        : t === "menos" && minusculo(k - 1) === "pelo"
          ? "least"
          : MODIFICADORES.get(t);
      if (m !== undefined) modificadoresAntes.push(m);
      else if (!FUNCIONAIS.has(t)) break;
    }
    let fim = depois;
    for (; fim < toks.length; fim++) {
      const proximo = minusculo(fim);
      const unidade = ptNaCitacao(fim) ? undefined : UNIDADES.get(proximo);
      if (unidade !== undefined) sufixo += `:u:${unidade}`;
      else if (SUFIXOS.has(proximo) && !ptNaCitacao(fim)) sufixo += `:${proximo}`;
      else if (fim === depois && /^["'“”‘’′″]$/u.test(toks[fim] as string)) {
        // 10' (pés, minutos) e 10" (polegadas, segundos) não são o mesmo número
        sufixo += `:aspa${/^["“”″]$/u.test(toks[fim] as string) ? "2" : "1"}`;
      } else if (
        !/[\p{L}\p{N}\p{M}]/u.test(toks[fim] as string) &&
        !BENIGNA.test(toks[fim] as string)
      ) {
        sufixo += `:y${toks[fim]}`;
      } else break;
    }
    const modificadoresDepois: string[] = [];
    for (let k = fim; k < toks.length && k < fim + 3; k++) {
      const t = minusculo(k);
      const m = ptNaCitacao(k) ? undefined : MODIFICADORES.get(t);
      if (m !== undefined) modificadoresDepois.push(m);
      else if (!FUNCIONAIS.has(t)) break;
    }
    // A coisa contada ou a unidade que o vocabulário não conhece ("10 B", "10 quilogramas", "um terço") fica na âncora
    // pela PRÓPRIA palavra, com a caixa: entre idiomas só passa se a citação trouxer a mesma palavra.
    const seguinte = toks[fim];
    if (
      seguinte !== undefined &&
      /\p{L}/u.test(seguinte) &&
      (!lexicoConhecido(seguinte.toLowerCase()) || ptNaCitacao(fim))
    ) {
      sufixo += `:?${seguinte}`;
    }
    if (
      fimDoNumeroAnterior >= 0 &&
      antes - fimDoNumeroAnterior >= 1 &&
      antes - fimDoNumeroAnterior <= 2
    ) {
      for (let k = fimDoNumeroAnterior; k < antes; k++) {
        const t = toks[k] as string;
        const minuscula = t.toLowerCase();
        const classe = TRACO.test(t)
          ? "R"
          : daCitacao && ["a", "até", "ate", "e", "ou"].includes(minuscula)
            ? undefined
            : CONECTORES[minuscula];
        if (classe !== undefined) sequencia.push(`%${classe}`);
      }
    }
    if ((anterior === "entre" && !daCitacao) || anterior === "between") sequencia.push("%E");
    const lista = (ms: string[]) => [...new Set(ms)].sort().join("+");
    const mods =
      (modificadoresAntes.length > 0 ? `mb:${lista(modificadoresAntes)}:` : "") +
      (modificadoresDepois.length > 0 ? `ma:${lista(modificadoresDepois)}:` : "");
    ancorar(`#${mods}${prefixo}${valor}${sufixo}`);
    fimDoNumeroAnterior = fim;
  };
  for (let i = 0; i < toks.length; i++) {
    const cru = toks[i] as string;
    if (!/[\p{L}\p{N}\p{M}]/u.test(cru)) {
      if (/^["“”«»„‟]$/u.test(cru)) fichas.push('%"');
      else if (/^['‘’‚‛‹›]$/u.test(cru)) fichas.push("%'");
      else if (TRACO.test(cru)) fichas.push("%-");
      else fichas.push(`%${cru}`);
      if ((cru === "/" || cru === ":") && /\p{N}/u.test(toks[i - 1] ?? ""))
        sequencia.push(`%${cru}`);
      if (!BENIGNA.test(cru)) ancorar(`#y:${cru}`);
      continue;
    }
    const w = cru.toLowerCase();
    // Depois de um número a caixa fica: "10 B" (bytes) não é "10 b" (bits).
    fichas.push(cru);
    // Na citação em inglês NENHUMA sequência de letras maiúsculas é numeral romano ("I", "C", "CLI", "MD" são pronome, nota,
    // sigla): o romano da afirmação só passa contra a mesma palavra na citação, o que na prática descarta.
    if (ROMANO_RE.test(cru) && daCitacao) {
      termos.add(w);
      continue;
    }
    if (ROMANO_RE.test(cru)) {
      ancorarNumero(String(valorRomano(cru)), i, i + 1);
      continue;
    }
    if (/\p{N}/u.test(w)) {
      ancorarNumero(/^\d+$/u.test(w) ? w.replace(/^0+(?=\d)/u, "") : cru, i, i + 1);
      continue;
    }
    // Palavra do vocabulário PORTUGUÊS que também existe em inglês ("mil" é unidade de comprimento, "par" é golfe, "contra"
    // é argumento, "hora" é dança, "libra" é signo, "metro" é trem): na citação em inglês vale como palavra comum.
    if (ptNaCitacao(i)) {
      termos.add(w);
      continue;
    }
    // Na citação em inglês, palavra com inicial maiúscula (até a que abre a frase: "Day received a letter") é nome próprio ("Day", "Major",
    // "West", "January Jones"), não mês, unidade, relação nem número: não fabrica âncora.
    if (
      daCitacao &&
      /^\p{Lu}/u.test(cru) &&
      !ehSigla(cru) &&
      !/\p{N}/u.test(toks[i - 1] ?? "") &&
      !/\p{N}/u.test(toks[i + 1] ?? "")
    ) {
      termos.add(w);
      continue;
    }
    // "segunda-feira", "sexta-feira": dia da semana, não ordinal
    const diaDeFeira = DIAS_DE_FEIRA.get(w);
    if (
      diaDeFeira !== undefined &&
      TRACO.test(toks[i + 1] ?? "") &&
      minusculo(i + 2) === "feira" &&
      colado(i, i + 1) &&
      colado(i + 1, i + 2)
    ) {
      fichas.push("%-", "feira");
      ancorar(`#${diaDeFeira}`);
      i += 2;
      continue;
    }
    if (
      emComposta(i) &&
      !ehNumeroPorExtenso(w) &&
      !ORDINAIS.has(w) &&
      !ORDINAL_DESCONHECIDO.test(w)
    ) {
      termos.add(w);
      continue;
    }
    if (ehSigla(cru)) {
      ancorar(`#x:${cru}`);
      continue;
    }
    const unidade = UNIDADES.get(w);
    const anteriorNumerico =
      /\p{N}/u.test(toks[i - 1] ?? "") ||
      ehNumeroPorExtenso(minusculo(i - 1)) ||
      ROMANO_RE.test(toks[i - 1] ?? "");
    if (unidade !== undefined && (!UNIDADES_AMBIGUAS_EN.has(w) || anteriorNumerico)) {
      ancorar(`#u:${unidade}`);
      continue;
    }
    const relacao = RELACOES.get(w);
    if (relacao !== undefined) {
      ancorar(`#r:${relacao}`);
      continue;
    }
    const modificador =
      w === "menos" && minusculo(i - 1) === "pelo" ? "least" : MODIFICADORES.get(w);
    const ladoNumerico =
      /\p{N}/u.test(toks[i - 1] ?? "") ||
      /\p{N}/u.test(toks[i + 1] ?? "") ||
      ehNumeroPorExtenso(minusculo(i - 1)) ||
      ehNumeroPorExtenso(minusculo(i + 1));
    if (modificador !== undefined && (!MODIFICADORES_AMBIGUOS_EN.has(w) || ladoNumerico)) {
      ancorar(`#m:${modificador}`);
      continue;
    }
    const mes = MESES_E_DIAS.get(w);
    const colaAoNumero = /\p{N}/u.test(toks[i - 1] ?? "") || /\p{N}/u.test(toks[i + 1] ?? "");
    // Nome de mês ou de dia em inglês também é nome de pessoa, verbo ou adjetivo ("January Jones", "may", "march"): só vale
    // como data colado a um número.
    const dataPlausivel = !MESES_EM_INGLES.has(w) || colaAoNumero;
    if (mes !== undefined && dataPlausivel) {
      ancorar(`#${mes}`);
      continue;
    }
    if (PALAVRAS_DE_SIMBOLO.has(w) || /^nr[0-9a-f]{2,6}$/u.test(w)) {
      ancorar(`#s:${w}`);
      continue;
    }
    const fracao = FRACOES.get(w);
    if (fracao !== undefined) {
      ancorar(`#f${fracao}`);
      continue;
    }
    // "a third of the tax", "um quinto do tributo", "two fifths": ordinal usado como FRAÇÃO (depois de número ou antes de
    // "of"/"de"), que não é "o terceiro tributo".
    if (
      (ORDINAIS.has(w) ||
        ORDINAL_DESCONHECIDO.test(w) ||
        /^(thirds|fourths|fifths|sixths|sevenths|eighths|ninths|tenths)$/u.test(w)) &&
      (/\p{N}/u.test(toks[i - 1] ?? "") ||
        ehNumeroPorExtenso(minusculo(i - 1)) ||
        ["of", "de", "do", "da", "dos", "das"].includes(minusculo(i + 1)) ||
        (/s$/u.test(w) &&
          /^(thirds|fourths|fifths|sixths|sevenths|eighths|ninths|tenths)$/u.test(w)))
    ) {
      ancorar(`#f:${ORDINAIS.get(w) ?? w}`);
      continue;
    }
    // Ordinal inglês de verdade tem substantivo logo depois ("the third tribute"); "a third," e "a third and" são fração.
    const depoisDoOrdinal = toks[i + 1] ?? "";
    const semSubstantivo =
      !/^\p{L}/u.test(depoisDoOrdinal) || FUNCIONAIS.has(depoisDoOrdinal.toLowerCase());
    if (
      daCitacao &&
      ORDINAIS_EN.has(w) &&
      (!ANTES_DE_ORDINAL_EN.has(minusculo(i - 1)) || semSubstantivo)
    ) {
      termos.add(w);
      continue;
    }
    if (ORDINAIS.has(w) || ORDINAL_DESCONHECIDO.test(w)) {
      // sequência de ordinais ("vigésimo primeiro") é UMA âncora; forma desconhecida vale pela própria palavra
      const corridaO: string[] = [String(ORDINAIS.get(w) ?? w)];
      let j = i + 1;
      while (j < toks.length) {
        const k = TRACO.test(toks[j] ?? "") ? j + 1 : j;
        const t = minusculo(k);
        if (!(ORDINAIS.has(t) || ORDINAL_DESCONHECIDO.test(t))) break;
        corridaO.push(String(ORDINAIS.get(t) ?? t));
        j = k + 1;
      }
      for (let k = i + 1; k < j; k++) fichas.push(fichaDe(k));
      ancorar(corridaO.length === 1 ? `#o${corridaO[0]}` : `#oc:${corridaO.join("+")}`);
      i = j - 1;
      continue;
    }
    if (QUANTIDADES.has(w)) {
      ancorar(`#q:${w}`);
      continue;
    }
    if (ehNumeroPorExtenso(w)) {
      const corrida: string[] = [w];
      let j = i + 1;
      // próximo número da sequência: opcionalmente com hífen e/ou "e"/"and" no meio ("vinte e um", "vinte-e-um")
      const proximoNumero = (de: number): number | null => {
        let k = de;
        if (TRACO.test(toks[k] ?? "")) k += 1;
        const conector = minusculo(k);
        if (
          ((conector === "e" && !daCitacao) || conector === "and") &&
          !ehNumeroPorExtenso(conector)
        ) {
          k += 1;
          if (TRACO.test(toks[k] ?? "")) k += 1;
        }
        return ehNumeroPorExtenso(minusculo(k)) && !ptNaCitacao(k) ? k : null;
      };
      while (j < toks.length) {
        const k = proximoNumero(j);
        if (k === null) break;
        corrida.push(minusculo(k));
        j = k + 1;
      }
      for (let k = i + 1; k < j; k++) fichas.push(fichaDe(k));
      ancorarNumero(
        corrida.length === 1 ? String(valorPorExtenso(w)) : `c:${corrida.join("+")}`,
        i,
        j,
      );
      i = j - 1;
      continue;
    }
    termos.add(w);
  }
  return { fichas, termos, ancoras, sequencia };
}

const fichas = (s: string): string[] => analisar(s).fichas;

const ehPontuacao = (f: string) => f.startsWith("%");
const temPalavra = (fs: readonly string[]) => fs.some((f) => !ehPontuacao(f));

/** `a` aparece em `b` como trecho SEGUIDO (sem nada no meio): "10 de maio" não está em "10 June ... 20 May". */
function contigua(a: readonly string[], b: readonly string[]): boolean {
  if (a.length === 0) return true;
  for (let i = 0; i + a.length <= b.length; i++) {
    if (a.every((x, k) => x === b[i + k])) return true;
  }
  return false;
}

function mesmaSequencia(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((x, i) => x === b[i]);
}

function sentencas(texto: string): string[] {
  // NENHUM terminador separa sentenças: ponto é de abreviatura ("sr.", "prof.", "Exmo.", "a.C."), reticências e
  // exclamação também ficam no meio de uma construção ("Não é verdade que… Pilatos governou"), e não há segmentador
  // confiável. A "sentença" é o texto inteiro (o parágrafo, do lado do trecho; a afirmação inteira, do lado dela). A
  // afirmação passa se for o trecho inteiro; a segmentação em sentenças verificadas é da Fase 4, feita na ingestão do
  // Acervo e revisada, nunca adivinhada aqui. Quebra de linha é espaço.
  return texto.trim() === "" ? [] : [texto];
}

function temNegacao(normalizado: string, lista: ReadonlySet<string>): boolean {
  const ps = palavras(normalizado);
  if (ps.some((p) => lista.has(p))) return true;
  // contração do inglês ("don't" vira "don t" depois da normalização)
  return lista === NEGACAO_EN && /(^| )\p{L}*n t( |$)/u.test(normalizado);
}

type Citacao = { lit: string; cru: string };

type Segmento = { texto: string; marcadores: number[] };

/**
 * Parte o texto em afirmações, cada uma com os marcadores que a seguem (`... [1][2]`). O que vem depois do último
 * marcador e afirma alguma coisa, ou cita «...», não tem Citação: `null` (sem marcador). Sem marcador no texto, o
 * texto inteiro é uma afirmação dos marcadores declarados.
 */
function segmentar(texto: string, declarados: readonly number[]): Segmento[] | null | "duvida" {
  const achados = [...texto.matchAll(/\[(\d{1,30})\]/g)];
  if (achados.length === 0) return [{ texto, marcadores: [...declarados] }];
  const grupos: { inicio: number; fim: number; marcadores: number[]; terminou: boolean }[] = [];
  for (const m of achados) {
    const inicio = m.index ?? 0;
    const fim = inicio + m[0].length;
    const n = Number(m[1]);
    const ultimo = grupos[grupos.length - 1];
    if (ultimo !== undefined && texto.slice(ultimo.fim, inicio).trim() === "") {
      ultimo.fim = fim;
      if (!ultimo.marcadores.includes(n)) ultimo.marcadores.push(n);
    } else {
      grupos.push({ inicio, fim, marcadores: [n], terminou: false });
    }
  }
  // "[1]." : o ponto depois do marcador fecha a sentença e não é da próxima afirmação
  for (const g of grupos) {
    // pergunta ou exclamação depois do marcador muda o que a frase afirma: dúvida
    if (/^[\s.]*[?!…]/u.test(texto.slice(g.fim))) return "duvida";
    const ponto = /^\s*\.(?!\.)/u.exec(texto.slice(g.fim));
    if (ponto !== null) {
      g.fim += ponto[0].length;
      g.terminou = true;
    }
  }
  const ultimoGrupo = grupos[grupos.length - 1] as { fim: number };
  const resto = texto.slice(ultimoGrupo.fim);
  if (/«[^«»]*»/.test(resto) || temPalavra(fichas(resto))) return null;
  // Qualquer pontuação que sobrou depois do último marcador, fora o ponto e as reticências que fecham a sentença ("؟",
  // "！", "?!"), muda o que a frase afirma: dúvida.
  if (resto.trim() !== "") return "duvida";
  // Marcador no MEIO de uma sentença ("Pilatos escreveu em Roma [1] «Jesus nasceu em Belém» [2]") não diz a que
  // sentença pertence: a Citação cobriria só um pedaço de uma afirmação maior. Ele tem de fechar uma sentença: vir
  // antes do ponto, ou logo depois de um ponto, ou no fim do texto.
  let pos = 0;
  const segmentos: Segmento[] = [];
  for (const [i, g] of grupos.entries()) {
    const antes = texto.slice(pos, g.inicio);
    const ehUltimo = i === grupos.length - 1;
    const fechaSentenca =
      g.terminou || ehUltimo || antes.trim() === "" || /[.!?…]\s*$/u.test(antes.trimEnd());
    if (!fechaSentenca) return "duvida";
    segmentos.push({ texto: antes, marcadores: g.marcadores });
    pos = g.fim;
  }
  return segmentos;
}

type Visao = {
  afirmadas: { cru: string; fichas: string[]; sequencia: string[] }[];
  termos: Set<string>;
  ancoras: Set<string>;
};

/** As sentenças que o texto afirma, em fichas; `null` quando o texto não pode ser conferido (dúvida). */
function visao(texto: string): Visao | null {
  const analises = sentencas(texto)
    .map((cru) => ({ cru, ...analisar(cru) }))
    .filter((x) => temPalavra(x.fichas));
  if (analises.length > MAX_SENTENCAS) return null;
  // Pergunta não afirma nada; palavra de referência ("ele", "isso", "hoje") perde o referente fora do trecho.
  if (
    analises.some(
      (x) => x.fichas.includes("%?") || x.fichas.some((f) => DEIXIS.has(f.toLowerCase())),
    )
  ) {
    return null;
  }
  return {
    afirmadas: analises.map((x) => ({ cru: x.cru, fichas: x.fichas, sequencia: x.sequencia })),
    termos: new Set(analises.flatMap((x) => [...x.termos])),
    ancoras: new Set(analises.flatMap((x) => [...x.ancoras])),
  };
}

function avaliarSegmento(
  seg: Segmento,
  recuperados: ReadonlyMap<number, Trecho>,
  citacoes: readonly Citacao[],
  limiar: Limiar,
): Motivo | null {
  const trechos = seg.marcadores.map((n) => recuperados.get(n) as Trecho);
  const emPt = trechos.filter((t) => t.idioma === IDIOMA_DA_AFIRMACAO);
  const fora = trechos.filter((t) => t.idioma !== IDIOMA_DA_AFIRMACAO);

  // Duas leituras do texto da afirmação. EMBUTIDA: o que está entre «» é parte da sentença (só as marcas saem); é a que
  // se compara com o trecho em português, porque tirar a citação apaga a relação sintática ("Pilatos escreveu em Roma
  // «Jesus nasceu em Belém»" não é "Pilatos escreveu em Roma. Jesus nasceu em Belém."). SOLTA: sem o que está entre «»
  // (citação em outro idioma não se compara palavra a palavra com o resumo em português).
  const embutida = visao(seg.texto.replace(/[«»]/g, ""));
  const solta = visao(seg.texto.replace(/«[^«»]*»/g, " "));
  const v = emPt.length > 0 ? embutida : solta;
  if (v === null || solta === null) return "duvida";
  const { afirmadas, termos } = v;
  // Poucos termos (uma palavra só, como o nome próprio do trecho, não afirma nada): dúvida.
  if (termos.size < limiar.minTermos) return "duvida";

  // Evidência em português: sentenças do parágrafo. Cada sentença da afirmação tem de SER uma delas.
  const evidencias = emPt.map((t) => ({
    // Sentença do trecho que é pergunta não sustenta nada.
    sentencas: sentencas(t.texto)
      .map((cru) => analisar(cru))
      .filter((e) => !e.fichas.includes("%?")),
    contribuiu: false,
  }));
  const ancorasDaEvidencia = new Set<string>();
  const termosDaEvidencia = new Set<string>();
  for (const ev of evidencias) {
    for (const s of ev.sentencas) {
      for (const f of s.termos) termosDaEvidencia.add(f);
      for (const f of s.ancoras) ancorasDaEvidencia.add(f);
    }
  }

  // Evidência em outro idioma: só citação literal longa, com palavras de conteúdo, DESTE parágrafo; o resumo em
  // português é piso de plausibilidade e nunca sustenta sozinho. Sem resumo não há piso a conferir: dúvida.
  const termosDoApoio = new Set<string>();
  const citadasFora: Citacao[] = [];
  const apoiosPorMarcador: Set<string>[] = [];
  for (const t of fora) {
    const paragrafo = ` ${literal(t.texto)} `;
    const dele = citacoes.filter((c) => {
      const ws = c.lit.split(" ").filter((w) => w !== "" && !ehPontuacao(w));
      return (
        ws.length >= limiar.minTokensCitados &&
        ws.filter((w) => w.length >= 3 && !VAZIAS_EN.has(w.toLowerCase())).length >=
          MIN_CONTEUDO_NA_CITACAO &&
        paragrafo.includes(` ${c.lit} `)
      );
    });
    if (dele.length === 0) return "nao_sustenta";
    if (t.apoioPt === null || !ehTexto(t.apoioPt) || normalizar(t.apoioPt) === "") return "duvida";
    citadasFora.push(...dele);
    const apoio = analisar(t.apoioPt).termos;
    apoiosPorMarcador.push(apoio);
    for (const f of apoio) termosDoApoio.add(f);
  }
  for (const c of citadasFora)
    for (const f of analisar(c.cru, true).ancoras) ancorasDaEvidencia.add(f);

  // Algarismos, números por extenso, ordinais e romanos da afirmação precisam existir na evidência: troca de número é
  // o jeito mais barato de inventar um fato com palavras verdadeiras.
  for (const f of v.ancoras) if (!ancorasDaEvidencia.has(f)) return "nao_sustenta";

  // Estrutura numérica entre idiomas: data, fração e intervalo são ORDEM e ADJACÊNCIA de âncoras. As âncoras de cada
  // sentença da afirmação têm de aparecer seguidas, na mesma ordem, numa só citação ("10 de maio" não é "10 June ...
  // 20 May"; "1/3" não é "3/1").
  if (emPt.length === 0) {
    const sequenciasCitadas = citadasFora.map((c) => analisar(c.cru, true).sequencia);
    for (const a of afirmadas) {
      if (!sequenciasCitadas.some((q) => contigua(a.sequencia, q))) return "nao_sustenta";
    }
  }

  // Atribuição: cada marcador em outro idioma tem de contribuir com algo; marcador pendurado em outro assunto é
  // atribuição falsa.
  for (const apoio of apoiosPorMarcador) {
    if (![...solta.termos].some((x) => apoio.has(x))) return "nao_sustenta";
  }

  const cobertos = new Set<string>();
  let encaixaTudo = true;
  if (emPt.length > 0) {
    for (const s of afirmadas) {
      let encaixou = false;
      for (const ev of evidencias) {
        for (const e of ev.sentencas) {
          if (!mesmaSequencia(s.fichas, e.fichas)) continue;
          encaixou = true;
          ev.contribuiu = true;
        }
      }
      if (!encaixou) encaixaTudo = false;
    }
    if (encaixaTudo && evidencias.some((ev) => !ev.contribuiu)) return "nao_sustenta";
    for (const x of termos) if (termosDaEvidencia.has(x)) cobertos.add(x);
  }
  if (fora.length > 0) {
    for (const x of termos) if (termosDoApoio.has(x)) cobertos.add(x);
    if (emPt.length === 0) {
      encaixaTudo = cobertos.size === termos.size;
      const nega = afirmadas.some((x) => temNegacao(normalizar(x.cru), NEGACAO_PT));
      const negaCitada = citadasFora.some((c) => temNegacao(normalizar(c.cru), NEGACAO_EN));
      if (encaixaTudo && nega !== negaCitada) return "duvida";
    }
  }
  if (encaixaTudo) return null;

  // Não encaixou por inteiro: descarta. O motivo depende de quão perto chegou.
  const cobertura = cobertos.size / termos.size;
  const perto = cobertura >= limiar.cobertura - MARGEM_DE_DUVIDA;
  return perto ? "duvida" : "nao_sustenta";
}

/**
 * A afirmação que cada marcador sustenta: as frases em cujo grupo de marcadores ele aparece, juntas, com os marcadores dessas frases.
 * Texto que não se segmenta (sem marcador no texto, ou dúvida de segmentação) devolve vazio: quem chama usa a afirmação inteira.
 */
function afirmacoesPorTrecho(a: AfirmacaoDoModelo): Map<number, AfirmacaoDoModelo> {
  const porTrecho = new Map<number, AfirmacaoDoModelo>();
  const existentes = [
    ...new Set([...(a.marcadores as readonly number[]), ...marcadoresDoTexto(a.texto)]),
  ];
  const segmentos = segmentar(a.texto, existentes);
  if (segmentos === null || segmentos === "duvida") return porTrecho;
  const frases = new Map<number, Segmento[]>();
  for (const seg of segmentos)
    for (const n of seg.marcadores) frases.set(n, [...(frases.get(n) ?? []), seg]);
  for (const [n, segs] of frases) {
    const marcadores = [...new Set(segs.flatMap((x) => x.marcadores))];
    porTrecho.set(n, {
      texto: segs
        .map((x) => `${x.texto.trim()} ${x.marcadores.map((m) => `[${m}]`).join("")}`)
        .join(" ")
        .trim(),
      marcadores,
      citado: a.citado,
    });
  }
  return porTrecho;
}

/**
 * Léxico primeiro, semântico depois. Só chama o verificador quando o filtro léxico aceitou, e só mantém a afirmação
 * se o verificador confirmar com `true` em TODO trecho usado. `false`, "incerto", erro ou resposta estranha descartam.
 */
export async function validarComSemantico(
  a: AfirmacaoDoModelo,
  recuperados: ReadonlyMap<number, Trecho>,
  limiar: Limiar,
  verificador: VerificadorSemantico,
): Promise<Veredito> {
  const lexico = validar(a, recuperados, limiar);
  if (!lexico.aceita) return lexico;
  try {
    // Cada trecho é conferido contra a PARTE da resposta que o cita, nunca contra a resposta inteira (revisão cruzada da Fase 3,
    // plano 03-69): "Pilatos governou a Judeia [1]. Tiago morreu em Jerusalém [2]." contra o trecho [1] sozinho rejeitaria
    // a segunda frase com razão, e a resposta boa nunca passaria.
    const porTrecho = afirmacoesPorTrecho(a);
    for (const n of lexico.trechosUsados) {
      const resposta: unknown = await verificador.sustenta(
        porTrecho.get(n) ?? a,
        recuperados.get(n) as Trecho,
      );
      if (resposta === true) continue;
      return recusa(resposta === false ? "nao_sustenta" : "duvida");
    }
  } catch {
    return RECUSA_DUVIDA;
  }
  return lexico;
}
