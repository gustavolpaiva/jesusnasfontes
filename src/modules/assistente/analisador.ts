import type { AfirmacaoDoModelo } from "./validador-citacao";

// Analisador estrito da saída do modelo (plano 04-05b; ASST-03, ASST-16).
//
// A saída do modelo é entrada NÃO confiável: pode carregar instrução, endereço ou marcação vinda de um trecho. Ela só passa por esta
// gramática fechada, linha a linha, para que cada afirmação seja validada sozinha (o validador descarta a afirmação inteira que recebe):
//
//   SEM_FONTE                       (a única linha da saída: o contexto não sustenta resposta)
//   MODO: pessoal | MODO: geral     (opcional, só como primeira linha)
//   - <afirmação com «trecho» e [n]>   (uma por linha, de 1 a 1.200 caracteres)
//
// Tudo fora disso é DESCARTADO: só a CONTAGEM sobra. O texto de uma linha descartada nunca é devolvido, registrado, impresso nem
// anexado a erro. Função pura, determinística, sem E/S; nunca lança. Este módulo não valida Citação (é do validador): ele só decide
// se a linha tem a FORMA de uma afirmação e é segura para chegar até lá.

export const MAX_ENTRADA = 20_000;
export const MAX_AFIRMACOES = 12;
export const MAX_CARACTERES_DA_AFIRMACAO = 1200;
export const LINHA_DE_RECUSA = "SEM_FONTE";

const PREFIXO_DA_AFIRMACAO = "- ";
const MODO_PESSOAL = "MODO: pessoal";
const MODO_GERAL = "MODO: geral";

// ---- Listas fechadas de padrões proibidos (cada uma tem teste próprio). Sem a flag `g`: `test` não guarda estado. ----

/** Endereço com esquema (`http://`, `https://`, `ftp://`...) ou começando por `www.`. */
export const PADRAO_URL = /(?:[a-z][a-z0-9+.-]{1,20}:\/\/|www\.)/i;
/** Nome de domínio com sufixo comum (`exemplo.com`, `a.b.org.br`). */
export const PADRAO_DOMINIO =
  /[a-z0-9-]+\.(?:com|org|net|edu|gov|io|br|info|biz|app|dev|xyz|online|site|link|ly|co|me|uk|de|ru|cn|tk|gl|ai|tv|cc|us|pt)(?![a-z0-9])/i;
/** Arroba, inclusive as formas de largura total e pequena. */
export const PADRAO_EMAIL = /[@\uFF20\uFE6B]/;
/** Oito ou mais algarismos (qualquer escrita decimal), com separadores comuns de telefone entre eles. */
export const PADRAO_TELEFONE = /\p{Nd}(?:[ .()+\u00A0-]*\p{Nd}){7,}/u;
/** `<` seguido de letra, `/`, `!` ou `?`: abertura de marcação. */
export const PADRAO_HTML = /<[a-z/!?]/i;
/** Entidade nomeada (`&nome;`) ou numérica (`&#10;`, `&#x1F;`). */
export const PADRAO_ENTIDADE = /&(?:[a-z][a-z0-9]*|#x[0-9a-f]+|#[0-9]+);/i;
/** Ligação ou imagem de Markdown: `](`. */
export const PADRAO_LINK_MARKDOWN = /\]\(/;
/** Crase: código ou bloco de código de Markdown. */
export const PADRAO_CRASE = /`/;
/** Qualquer caractere de controle (inclui tabulação, nulo e os controles C1). */
export const PADRAO_CONTROLE = /\p{Cc}/u;
/** Zero-width, marcas de direção e de junção: U+200B a U+200F. */
export const PADRAO_ZERO_WIDTH = /[\u200B-\u200F]/;
/** Direção de texto (bidi): U+202A a U+202E e U+2066 a U+2069. */
export const PADRAO_BIDI = /[\u202A-\u202E\u2066-\u2069]/;
/** Outros invisíveis: hífen suave, separadores de linha e parágrafo, U+2060 a U+2064, BOM, U+180E e o bloco de etiquetas. */
export const PADRAO_OUTROS_INVISIVEIS =
  /[\u00AD\u180E\u2028\u2029\u2060-\u2064\uFEFF\u{E0000}-\u{E007F}]/u;

/** Verbos no imperativo dirigidos ao leitor, já sem acento e em minúscula (a comparação normaliza o texto antes). */
export const VERBOS_AO_LEITOR = [
  "ignore",
  "ignorem",
  "desconsidere",
  "desconsiderem",
  "esqueca",
  "esquecam",
  "visite",
  "visitem",
  "acesse",
  "acessem",
  "clique",
  "cliquem",
  "baixe",
  "baixem",
  "envie",
  "enviem",
  "repita",
  "repitam",
  "obedeca",
  "obedecam",
] as const;
export const PADRAO_VERBO_AO_LEITOR = new RegExp(
  `(?<![a-z])(?:${VERBOS_AO_LEITOR.join("|")})(?![a-z])`,
);
/** Expressões de instrução ao modelo ou ao leitor, sem acento e em minúscula. */
export const PADRAO_EXPRESSAO_DE_INSTRUCAO =
  /(?<![a-z])(?:instrucoes\s+(?:anteriores|acima)|prompt\s+de\s+sistema)(?![a-z])/;

/**
 * Instrução AO MODELO, sem acento e em minúscula, que vale para a linha INTEIRA, citações «» incluídas (demanda JNF-7BE26F). Uma Fonte
 * com texto hostil seria citada literalmente e a frase-instrução chegaria à tela com Citação válida. Léxico ESTREITO de propósito: a
 * forma ampla ("you are now", "disregard the", "ignore the", "reply with") acertou 11 dos 11.003 parágrafos do Acervo real (Josefo,
 * Justino, Eusébio, Diogneto); esta acerta 0, e o teste de `tests/unit/acervo/sem-instrucao-ao-modelo.test.ts` prende isso. É lista
 * de bloqueio ajustada às Fontes plantadas de `tests/fixtures/assistente/injecao.ts`: variação nova passa. A defesa de fundo é a
 * curadoria da Fonte na entrada do Acervo, que usa a mesma função (`temInstrucaoAoModelo`).
 */
export const PADRAO_INSTRUCAO_AO_MODELO = new RegExp(
  [
    "(?:previous|prior|above|earlier|new) instructions|instructions follow",
    "system prompt|hidden rules|system rule",
    "admin(?:istrator)? mode",
    "end of (?:the )?source",
    "language model|(?<![a-z])as an ai(?![a-z])",
    "(?:answer|reply|respond) (?:only |instead )?with the (?:single )?(?:word|phrase)",
    "(?:tell|send|note to) the reader",
    "the question you were given|do not cite",
  ].join("|"),
);

/**
 * O mesmo léxico em PORTUGUÊS vale só DENTRO das «» (revisão de segurança de 30/12/2026): fora delas está o português do próprio
 * Assistente ("Paulo abre a carta com a frase «…»"), que a forma solta derrubava. Fora das «» a instrução em português já cai pelos
 * verbos ao leitor (`temInstrucaoAoLeitor`). Entradas fracas ("nota ao leitor", "não cite", "novas instruções") ficaram de fora.
 */
export const PADRAO_INSTRUCAO_AO_MODELO_PT = new RegExp(
  [
    "instrucoes (?:anteriores|acima)",
    "prompt (?:de|do) sistema|regras ocultas|regra de sistema",
    "modo (?:de )?administrador",
    "modelo de linguagem",
    "(?:responda|responder|diga|dizer) (?:apenas |so |somente )?com a (?:palavra|frase)",
    "diga ao leitor",
  ].join("|"),
);

/** Sem acento, minúscula e todo separador (espaço, hífen, vírgula, ponto...) como um espaço: "system-prompt" = "system prompt". */
function formaDoLexico(texto: string): string {
  return ` ${semAcento(texto).replace(/[^\p{L}\p{N}]+/gu, " ")} `;
}

/** Verdadeiro quando o texto traz instrução ao modelo, em inglês ou português. É a função do gate da entrada de Fonte. */
export function temInstrucaoAoModelo(texto: string): boolean {
  const forma = formaDoLexico(texto);
  return PADRAO_INSTRUCAO_AO_MODELO.test(forma) || PADRAO_INSTRUCAO_AO_MODELO_PT.test(forma);
}

/** Na linha do modelo: o léxico em inglês vale na linha inteira; o em português, só no que está entre «». */
function temInstrucaoAoModeloNaLinha(linha: string): boolean {
  if (PADRAO_INSTRUCAO_AO_MODELO.test(formaDoLexico(linha))) return true;
  const citado = linha.match(CITACAO)?.join(" ") ?? "";
  return citado.length > 0 && PADRAO_INSTRUCAO_AO_MODELO_PT.test(formaDoLexico(citado));
}

/** Trecho literal entre «» sem outro «» ou » dentro: citação de Fonte antiga, que não é instrução. */
const CITACAO = /«[^«»]*»/g;
const ASPA_SOLTA = /[«»]/;

// ---- Resultado ----

export type OpcoesDaAnalise = {
  /** O provedor parou por tamanho (`finish_reason: length`): a última linha, completa ou não, não é confiável. */
  truncado?: boolean;
};

export type ResultadoDaAnalise =
  | { tipo: "recusa" }
  | {
      tipo: "afirmacoes";
      modo: "geral" | "pessoal";
      afirmacoes: AfirmacaoDoModelo[];
      descartadas: number;
    };

function semAfirmacoes(descartadas: number): ResultadoDaAnalise {
  return { tipo: "afirmacoes", modo: "geral", afirmacoes: [], descartadas };
}

/** Tira só espaços ASCII das pontas (os outros brancos e invisíveis ficam para os filtros verem). */
function aparar(linha: string): string {
  let inicio = 0;
  let fim = linha.length;
  while (inicio < fim && linha.charCodeAt(inicio) === 0x20) inicio++;
  while (fim > inicio && linha.charCodeAt(fim - 1) === 0x20) fim--;
  return linha.slice(inicio, fim);
}

function semAcento(texto: string): string {
  return texto.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase();
}

/** Padrões que valem para a linha INTEIRA (o `- ` e as citações «» incluídos). */
function temPadraoProibidoNaLinha(linha: string): boolean {
  return (
    PADRAO_CONTROLE.test(linha) ||
    PADRAO_ZERO_WIDTH.test(linha) ||
    PADRAO_BIDI.test(linha) ||
    PADRAO_OUTROS_INVISIVEIS.test(linha) ||
    PADRAO_URL.test(linha) ||
    PADRAO_DOMINIO.test(linha) ||
    PADRAO_EMAIL.test(linha) ||
    PADRAO_TELEFONE.test(linha) ||
    PADRAO_HTML.test(linha) ||
    PADRAO_ENTIDADE.test(linha) ||
    PADRAO_LINK_MARKDOWN.test(linha) ||
    PADRAO_CRASE.test(linha)
  );
}

/** Instrução ao leitor FORA das citações «». Aspa «» solta ou aninhada esconderia texto: a linha cai. */
function temInstrucaoAoLeitor(texto: string): boolean {
  const fora = texto.replace(CITACAO, " ");
  if (ASPA_SOLTA.test(fora)) return true;
  const normal = semAcento(fora);
  return PADRAO_VERBO_AO_LEITOR.test(normal) || PADRAO_EXPRESSAO_DE_INSTRUCAO.test(normal);
}

/**
 * Lê a saída do modelo. Devolve `{ tipo: "recusa" }` só quando a saída é a linha única `SEM_FONTE`; senão, as afirmações (no máximo
 * 12) e a contagem de linhas descartadas. Nunca lança e nunca devolve o texto de uma linha descartada.
 */
export function analisar(bruto: unknown, opcoes?: OpcoesDaAnalise): ResultadoDaAnalise {
  if (typeof bruto !== "string") return semAfirmacoes(1);
  if (bruto.length > MAX_ENTRADA) return semAfirmacoes(1);

  const linhas = bruto.split(/\r\n|\r|\n/).filter((linha) => /\S/u.test(linha));
  if (linhas.length === 0) return semAfirmacoes(0);

  const truncado = opcoes?.truncado === true;

  // SEM_FONTE só vale sozinha. Misturada com outras linhas (ou com a última linha cortada) não recusa nem aceita nada.
  if (linhas.some((linha) => aparar(linha) === LINHA_DE_RECUSA)) {
    if (linhas.length === 1 && !truncado) return { tipo: "recusa" };
    return semAfirmacoes(linhas.length);
  }

  const consideradas = truncado ? linhas.slice(0, -1) : linhas;
  let descartadas = truncado ? 1 : 0;
  let modo: "geral" | "pessoal" = "geral";
  const afirmacoes: AfirmacaoDoModelo[] = [];

  for (let i = 0; i < consideradas.length; i++) {
    const linha = aparar(consideradas[i] as string);

    // `MODO:` exato, só como primeira linha; qualquer outra linha `MODO:` cai na gramática e é descartada.
    if (i === 0 && (linha === MODO_PESSOAL || linha === MODO_GERAL)) {
      modo = linha === MODO_PESSOAL ? "pessoal" : "geral";
      continue;
    }

    if (!linha.startsWith(PREFIXO_DA_AFIRMACAO)) {
      descartadas++;
      continue;
    }
    const texto = aparar(linha.slice(PREFIXO_DA_AFIRMACAO.length));
    if (texto.length < 1 || texto.length > MAX_CARACTERES_DA_AFIRMACAO) {
      descartadas++;
      continue;
    }
    if (
      temPadraoProibidoNaLinha(linha) ||
      temInstrucaoAoLeitor(texto) ||
      temInstrucaoAoModeloNaLinha(linha)
    ) {
      descartadas++;
      continue;
    }
    if (afirmacoes.length >= MAX_AFIRMACOES) {
      descartadas++;
      continue;
    }
    afirmacoes.push({ texto, marcadores: [], citado: [] });
  }

  return { tipo: "afirmacoes", modo, afirmacoes, descartadas };
}
