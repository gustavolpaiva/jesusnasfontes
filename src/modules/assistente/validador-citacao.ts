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
// Sinal colado a um algarismo, sem letra nem algarismo antes ("-10", "+10", "−10"): "26-36" (intervalo) não conta.
const SINAL_RE = /(^|[^\p{L}\p{N}])([+\-−–—])\s*(?=\p{N})/gu;

function trocarSimbolos(s: string): string {
  return s
    .replace(SINAL_RE, (_t, antes: string, sinal: string) =>
      sinal === "+" ? `${antes} sinalmais ` : `${antes} sinalmenos `,
    )
    .replace(SIMBOLOS_RE, (c) => SIMBOLOS[c] ?? " ")
    .replace(/(?<=\p{N})[.,](?=\p{N})/gu, "dec"); // "1,5" e "1.5" são um número; "1 5" são dois
}

/** NFKD sem marcas e com os símbolos de sentido trocados por palavras; a caixa é preservada. */
function preparar(s: string): string {
  return trocarSimbolos(trocarSimbolos(s).normalize("NFKD").replace(/\p{M}/gu, ""));
}

/** Preparado, minúsculas, tudo que não é letra ou algarismo vira um espaço só. */
export function normalizar(s: string): string {
  return preparar(s)
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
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
  const doTexto = marcadoresDoTexto(a.texto);
  const todos = [...(a.marcadores as readonly unknown[]), ...doTexto];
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

  // (3) cada citação literal é subcadeia, em fronteira de palavra, de algum parágrafo CITADO.
  const citacoes = [...(a.citado as readonly string[]), ...citacoesDoTexto(a.texto)];
  if (citacoes.length > MAX_CITACOES) return RECUSA_DUVIDA;
  const paragrafos = existentes.map((n) => ` ${normalizar((recuperados.get(n) as Trecho).texto)} `);
  const citacoesNorm: string[] = [];
  for (const c of citacoes) {
    const q = normalizar(c);
    if (q === "") return recusa("citacao_forjada");
    if (!paragrafos.some((p) => p.includes(` ${q} `))) return recusa("citacao_forjada");
    citacoesNorm.push(q);
  }

  // (4) cada trecho de afirmação, com os marcadores que o seguem, tem de ser sustentado por aqueles trechos.
  const segmentos = segmentar(a.texto, existentes);
  if (segmentos === null) return recusa("sem_marcador");
  const usados: number[] = [];
  for (const seg of segmentos) {
    const motivo = avaliarSegmento(seg, recuperados, citacoesNorm, limiar);
    if (motivo !== null) return recusa(motivo);
    for (const n of seg.marcadores) if (!usados.includes(n)) usados.push(n);
  }
  return { aceita: true, trechosUsados: usados };
}

// ---------------------------------------------------------------------------------------------------------------
// (4) A afirmação é sustentada pelo trecho? Verificação LÉXICA e estrita: ela ACEITA só o que se encaixa por inteiro no
// trecho citado e DESCARTA o resto, inclusive paráfrase boa (falso descarte é medido e declarado; falso aceite, não).
// O que ela não consegue ver (sinônimo, antônimo, causa, e a RELEVÂNCIA de uma citação em outro idioma para a
// afirmação) fica para a porta semântica da Fase 4. `validar` sozinho NÃO basta para liberar o Assistente (D-25).
// ---------------------------------------------------------------------------------------------------------------

/** O Assistente responde em português; qualquer outro idioma de trecho é "idioma diferente" (falha fechada). */
const IDIOMA_DA_AFIRMACAO = "pt";

/**
 * O limiar de cobertura NÃO aceita nada (cobertura parcial deixaria passar a invenção diluída entre palavras
 * verdadeiras: "governou a Judeia e fundou Cartago"). Ele só separa o motivo do descarte: perto do limiar é `duvida`.
 */
const MARGEM_DE_DUVIDA = 0.1;

/** Palavras de conteúdo mínimas numa citação em outro idioma (cinco palavras vazias não são citação). */
const MIN_CONTEUDO_NA_CITACAO = 2;

// Lista FECHADA de palavras vazias do português (artigos, preposições, pronomes, auxiliares e conectivos comuns).
// Inclui as palavras de negação: a negação é conferida à parte (polaridade), não conta como termo de conteúdo.
const PALAVRAS_VAZIAS: ReadonlySet<string> = new Set(
  (
    "uma uns umas que com por para dos das nos nas aos ante apos ate desde entre sob sobre sem " +
    "como mas mais menos muito muita muitos muitas pouco poucos tambem ainda ja so apenas " +
    "ele ela eles elas seu sua seus suas meu minha nosso nossa isso isto aquilo esse essa esses essas " +
    "este esta estes estas aquele aquela quem qual quais quando onde porque pois assim entao " +
    "foi era eram sao ser sido estava estao tem tinha tinham ter havia haver ficou fez fazer " +
    "nao nunca jamais nem nenhum nenhuma nenhuns nenhumas ninguem nada tampouco " +
    "diz disse segundo conforme texto trecho passagem afirma"
  ).split(" "),
);

const VAZIAS_EN: ReadonlySet<string> = new Set(
  (
    "the and for are was were been being have has had does did not but nor yet its his her their them they " +
    "she him who whom whose which what when where why how this that these those with from into onto upon over " +
    "under than then there here also only just very can could would should shall will may might must our your " +
    "you one all any some such each both either neither"
  ).split(" "),
);

const NEGACAO_PT: ReadonlySet<string> = new Set(
  "nao nunca jamais nem nenhum nenhuma nenhuns nenhumas ninguem nada tampouco sem".split(" "),
);
const NEGACAO_EN: ReadonlySet<string> = new Set(
  "not no never nor neither none nobody nothing nowhere without cannot".split(" "),
);

// Números por extenso (português e inglês) viram o mesmo token dos algarismos: "dez", "ten" e "10" são uma âncora só.
// Fora de propósito: "um"/"uma" (artigo) e os ordinais (são palavras de conteúdo comuns, conferidas como palavras).
const NUMEROS: ReadonlyMap<string, number> = new Map(
  (
    "dois:2 duas:2 tres:3 quatro:4 cinco:5 seis:6 sete:7 oito:8 nove:9 dez:10 onze:11 doze:12 treze:13 " +
    "catorze:14 quatorze:14 quinze:15 dezesseis:16 dezessete:17 dezoito:18 dezenove:19 vinte:20 trinta:30 " +
    "quarenta:40 cinquenta:50 sessenta:60 setenta:70 oitenta:80 noventa:90 cem:100 cento:100 mil:1000 " +
    "one:1 two:2 three:3 four:4 five:5 six:6 seven:7 eight:8 nine:9 ten:10 eleven:11 twelve:12 thirteen:13 " +
    "fourteen:14 fifteen:15 sixteen:16 seventeen:17 eighteen:18 nineteen:19 twenty:20 thirty:30 forty:40 " +
    "fifty:50 sixty:60 seventy:70 eighty:80 ninety:90 hundred:100 thousand:1000"
  )
    .split(" ")
    .map((par) => {
      const [palavra, valor] = par.split(":");
      return [palavra as string, Number(valor)] as const;
    }),
);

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

/**
 * Projeção de um texto em fichas comparáveis: palavras de conteúdo (3 letras ou mais, fora da lista de vazias) e
 * ÂNCORAS, que começam com "#": algarismos, números por extenso e numerais romanos (maiúsculos), todos no mesmo valor.
 */
function projetar(s: string): string[] {
  const fichas: string[] = [];
  for (const cru of preparar(s).split(/[^\p{L}\p{N}]+/u)) {
    if (cru === "") continue;
    if (ROMANO_RE.test(cru)) {
      fichas.push(`#${valorRomano(cru)}`);
      continue;
    }
    const w = cru.toLowerCase();
    if (/\d/u.test(w)) {
      fichas.push(`#${/^\d+$/u.test(w) ? w.replace(/^0+(?=\d)/u, "") : w}`);
      continue;
    }
    const numero = NUMEROS.get(w);
    if (numero !== undefined) {
      fichas.push(`#${numero}`);
      continue;
    }
    if (/^\p{L}{3,}$/u.test(w) && !PALAVRAS_VAZIAS.has(w)) fichas.push(w);
  }
  return fichas;
}

const ehAncora = (f: string) => f.startsWith("#");

/** `a` aparece em `b` na mesma ordem (não necessariamente seguidas). */
function subsequencia(a: readonly string[], b: readonly string[]): boolean {
  let i = 0;
  for (const f of b) {
    if (i < a.length && f === a[i]) i++;
  }
  return i === a.length;
}

function sentencas(texto: string): string[] {
  return texto.split(/(?<=[.!?;:…])\s+|[\r\n]+/u).filter((x) => x.trim() !== "");
}

function temNegacao(normalizado: string, lista: ReadonlySet<string>): boolean {
  const ps = palavras(normalizado);
  if (ps.some((p) => lista.has(p))) return true;
  // contração do inglês ("don't" vira "don t" depois da normalização)
  return lista === NEGACAO_EN && /(^| )\p{L}*n t( |$)/u.test(normalizado);
}

type Segmento = { texto: string; marcadores: number[] };

/**
 * Parte o texto em afirmações, cada uma com os marcadores que a seguem (`... [1][2]`). O que vem depois do último
 * marcador e afirma alguma coisa não tem Citação: `null` (sem marcador). Sem marcador no texto, o texto inteiro é uma
 * afirmação dos marcadores declarados.
 */
function segmentar(texto: string, declarados: readonly number[]): Segmento[] | null {
  const achados = [...texto.matchAll(/\[(\d{1,30})\]/g)];
  if (achados.length === 0) return [{ texto, marcadores: [...declarados] }];
  const grupos: { inicio: number; fim: number; marcadores: number[] }[] = [];
  for (const m of achados) {
    const inicio = m.index ?? 0;
    const fim = inicio + m[0].length;
    const n = Number(m[1]);
    const ultimo = grupos[grupos.length - 1];
    if (ultimo !== undefined && texto.slice(ultimo.fim, inicio).trim() === "") {
      ultimo.fim = fim;
      if (!ultimo.marcadores.includes(n)) ultimo.marcadores.push(n);
    } else {
      grupos.push({ inicio, fim, marcadores: [n] });
    }
  }
  const segmentos: Segmento[] = [];
  let pos = 0;
  for (const g of grupos) {
    segmentos.push({ texto: texto.slice(pos, g.inicio), marcadores: g.marcadores });
    pos = g.fim;
  }
  const resto = texto.slice(pos).replace(/«[^«»]*»/g, " ");
  if (projetar(resto).length > 0) return null;
  return segmentos;
}

function avaliarSegmento(
  seg: Segmento,
  recuperados: ReadonlyMap<number, Trecho>,
  citacoesNorm: readonly string[],
  limiar: Limiar,
): Motivo | null {
  // O corpo é o que o modelo AFIRMA: sem o que está entre «», que é literal e por isso verdadeiro por construção
  // (deixá-lo contar inflaria a cobertura: "X nunca existiu «frase verdadeira»").
  const corpo = seg.texto.replace(/«[^«»]*»/g, " ");
  const afirmadas = sentencas(corpo)
    .map((cru) => ({ cru, fichas: projetar(cru) }))
    .filter((x) => x.fichas.length > 0);
  if (afirmadas.length > MAX_SENTENCAS) return "duvida";
  const todasAsFichas = afirmadas.flatMap((x) => x.fichas);
  const termos = new Set(todasAsFichas.filter((f) => !ehAncora(f)));
  const ancorasAfirmadas = new Set(todasAsFichas.filter(ehAncora));
  // Poucos termos (uma palavra só, como o nome próprio do trecho, não afirma nada): dúvida.
  if (termos.size < limiar.minTermos) return "duvida";

  const trechos = seg.marcadores.map((n) => recuperados.get(n) as Trecho);
  const emPt = trechos.filter((t) => t.idioma === IDIOMA_DA_AFIRMACAO);
  const fora = trechos.filter((t) => t.idioma !== IDIOMA_DA_AFIRMACAO);

  // Evidência em português: sentenças do parágrafo (a afirmação tem de caber INTEIRA numa só, na mesma ordem).
  const evidencias = emPt.map((t) => ({
    sentencas: sentencas(t.texto).map((cru) => ({
      fichas: projetar(cru),
      nega: temNegacao(normalizar(cru), NEGACAO_PT),
    })),
    contribuiu: false,
  }));
  const ancorasDaEvidencia = new Set<string>();
  const termosDaEvidencia = new Set<string>();
  for (const ev of evidencias) {
    for (const s of ev.sentencas) {
      for (const f of s.fichas) (ehAncora(f) ? ancorasDaEvidencia : termosDaEvidencia).add(f);
    }
  }

  // Evidência em outro idioma: só citação literal longa, com palavras de conteúdo, DESTE parágrafo; o resumo em
  // português é piso de plausibilidade e nunca sustenta sozinho. Sem resumo não há piso a conferir: dúvida.
  const termosDoApoio = new Set<string>();
  const citadasFora: string[] = [];
  const apoiosPorMarcador: Set<string>[] = [];
  for (const t of fora) {
    const paragrafo = ` ${normalizar(t.texto)} `;
    const dele = citacoesNorm.filter(
      (q) =>
        palavras(q).length >= limiar.minTokensCitados &&
        palavras(q).filter((w) => w.length >= 3 && !VAZIAS_EN.has(w)).length >=
          MIN_CONTEUDO_NA_CITACAO &&
        paragrafo.includes(` ${q} `),
    );
    if (dele.length === 0) return "nao_sustenta";
    if (t.apoioPt === null || !ehTexto(t.apoioPt) || normalizar(t.apoioPt) === "") return "duvida";
    citadasFora.push(...dele);
    const apoio = new Set(projetar(t.apoioPt).filter((f) => !ehAncora(f)));
    apoiosPorMarcador.push(apoio);
    for (const f of apoio) termosDoApoio.add(f);
  }
  for (const q of citadasFora)
    for (const f of projetar(q)) if (ehAncora(f)) ancorasDaEvidencia.add(f);

  // Algarismos, números por extenso e romanos da afirmação precisam existir na evidência: troca de número é o jeito
  // mais barato de inventar um fato com palavras verdadeiras.
  for (const f of ancorasAfirmadas) if (!ancorasDaEvidencia.has(f)) return "nao_sustenta";

  // Atribuição: cada marcador citado tem de contribuir com algo; marcador pendurado em outro assunto é atribuição falsa.
  for (const apoio of apoiosPorMarcador) {
    if (![...termos].some((x) => apoio.has(x))) return "nao_sustenta";
  }

  const cobertos = new Set<string>();
  let encaixaTudo = true;
  if (emPt.length > 0) {
    for (const s of afirmadas) {
      const nega = temNegacao(normalizar(s.cru), NEGACAO_PT);
      let encaixou = false;
      let polaridadeTorta = false;
      for (const ev of evidencias) {
        for (const e of ev.sentencas) {
          if (!subsequencia(s.fichas, e.fichas)) continue;
          if (e.nega !== nega) {
            polaridadeTorta = true;
            continue;
          }
          encaixou = true;
          ev.contribuiu = true;
        }
      }
      if (!encaixou) {
        // Polaridade invertida (nega o que o trecho afirma, ou o contrário) é o jeito mais barato de inverter o sentido.
        if (polaridadeTorta) return "duvida";
        encaixaTudo = false;
      }
    }
    if (encaixaTudo && evidencias.some((ev) => !ev.contribuiu)) return "nao_sustenta";
    for (const x of termos) if (termosDaEvidencia.has(x)) cobertos.add(x);
  }
  if (fora.length > 0) {
    for (const x of termos) if (termosDoApoio.has(x)) cobertos.add(x);
    if (emPt.length === 0) {
      encaixaTudo = cobertos.size === termos.size;
      const nega = afirmadas.some((x) => temNegacao(normalizar(x.cru), NEGACAO_PT));
      const negaCitada = citadasFora.some((q) => temNegacao(q, NEGACAO_EN));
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
    for (const n of lexico.trechosUsados) {
      const resposta: unknown = await verificador.sustenta(a, recuperados.get(n) as Trecho);
      if (resposta === true) continue;
      return recusa(resposta === false ? "nao_sustenta" : "duvida");
    }
  } catch {
    return RECUSA_DUVIDA;
  }
  return lexico;
}
