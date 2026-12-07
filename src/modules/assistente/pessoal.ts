// Detector da pergunta pessoal ou de fé (plano 04-29; ASST-06). Função PURA, sem E/S, sem ambiente, sem registro: a pergunta é dado
// pessoal e nunca sai daqui. É UMA das duas vias que acionam o modo `pessoal`; a outra é o rótulo `MODO: pessoal` que o modelo devolve
// na primeira linha (analisador). Cada via basta sozinha: o erro de classificação custa pouco, porque a resposta continua com Citação e
// passa pelo mesmo validador, e nada do que o modo mostra vem do modelo além das afirmações já aceitas.
//
// Critério: primeira pessoa (eu, me, mim, meu, minha, nosso...) ou verbo normativo de primeira pessoa (devo, posso, preciso...). Medido
// contra as fixtures independentes do plano 04-06 (`PERGUNTAS_PESSOAIS`/`PERGUNTAS_NEUTRAS`): 100% e 0%.
//
// RESIDUAIS CONHECIDOS (falso positivo, aceitos): "Pode me explicar quem escreveu Marcos?" (o "me" aciona) e "Posso ver a data do
// Concílio?" (verbo normativo sem dilema). O custo é mostrar o aviso e as Divergências numa pergunta factual, nunca perder a Citação.
// Falso negativo: pergunta pessoal em terceira pessoa sem pronome ("O batismo de bebê é obrigatório?") cai no modo geral, salvo se o
// modelo rotular `MODO: pessoal`.

const PADRAO_PESSOAL =
  /(?<![a-z])(?:eu|me|mim|meu|meus|minha|minhas|nosso|nossa|nossos|nossas|devo|devemos|posso|podemos|preciso|precisamos)(?![a-z])/;

function normalizar(texto: string): string {
  return texto.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase();
}

/** Verdadeiro quando a pergunta pede uma decisão pessoal ou de fé. Entrada que não é texto devolve falso. */
export function ehPerguntaPessoal(pergunta: unknown): boolean {
  if (typeof pergunta !== "string") return false;
  return PADRAO_PESSOAL.test(normalizar(pergunta));
}

// ---- Leitor de recomendação (pós-Codex do plano 04-29) -------------------------------------------------------------------------
// No modo pessoal o Assistente NÃO decide nem aconselha: só descreve o que a Fonte diz (atribuído) e mostra as Divergências autoradas.
// Uma afirmação com citação VÁLIDA e confirmada pelo verificador ainda pode ser conselho ("Perdoe os pecados dos irmãos «Forgive…»"):
// o validador prova que o trecho diz aquilo, não que a frase NÃO é uma ordem a quem perguntou. Por isso o orquestrador roda este leitor
// ANTES de validar, só no modo pessoal. Função pura. FALHA SEGURA: na dúvida (entrada ruim, frase vazia, só citação) devolve verdadeiro,
// e verdadeiro descarta; nunca exibe.
//
// Lê a frase do modelo SEM as citações «...» (o que a fonte diz, inclusive imperativo dela, não é conselho do Assistente) e sem [n].
// Três sinais, em português e inglês, sem acento e sem caixa:
//   1. verbo normativo ou fórmula de conselho (deve, precisa, é preciso, vale a pena, recomendo, should, must...);
//   2. dirigir-se ao Estudante em 2ª pessoa (você, tu, teu, you, your);
//   3. imperativo: a frase ou uma oração dela (após pontuação, "e", "mas", "ou") ABRE com verbo no imperativo (lista fechada), também
//      depois de "não"/"do not".
// LIMITES CONHECIDOS: a lista de imperativos é fechada (um verbo fora dela, como "Abstenha-se", passa); a mitigação é que o prompt
// manda não recomendar e que as DUAS vias de saída (validador e este leitor) têm de falhar juntas. Falso positivo (descarta descrição
// legítima, p. ex. "Paulo ordena que perdoem") é aceito: o modo pessoal é de baixo volume e o custo de descartar é zero afirmações.

const NORMATIVOS = new RegExp(
  `(?<![a-z])(?:${[
    "deve",
    "deves",
    "devem",
    "devemos",
    "deveria",
    "deveriam",
    "deveriamos",
    "precisa",
    "precisam",
    "precisas",
    "precisamos",
    "preciso",
    "tem de",
    "tem que",
    "tens que",
    "tens de",
    "tenha que",
    "e preciso",
    "e necessario",
    "e obrigatorio",
    "convem",
    "aconselho",
    "aconselhamos",
    "recomendo",
    "recomendamos",
    "sugiro",
    "sugerimos",
    "vale a pena",
    "o melhor e",
    "voce",
    "voces",
    "tu",
    "teu",
    "tua",
    "teus",
    "tuas",
    "contigo",
    "should",
    "shouldn t",
    "must",
    "ought",
    "need to",
    "needs to",
    "have to",
    "had better",
    "you",
    "your",
    "yours",
    "i recommend",
    "i advise",
    "we recommend",
  ].join("|")})(?![a-z])`,
);

/** Imperativos (2ª pessoa e formas de cortesia) que abrem uma oração de conselho. Lista fechada, sem acento. */
const IMPERATIVOS = new Set([
  // português
  "perdoe",
  "perdoa",
  "perdoai",
  "perdoem",
  "faca",
  "faze",
  "fazei",
  "facam",
  "ame",
  "ama",
  "amai",
  "amem",
  "ore",
  "orai",
  "oram",
  "va",
  "vai",
  "ide",
  "vao",
  "venha",
  "vinde",
  "siga",
  "segue",
  "sigam",
  "creia",
  "cre",
  "creiam",
  "acredite",
  "acredita",
  "confie",
  "confia",
  "guarde",
  "pague",
  "participe",
  "participa",
  "comungue",
  "comunga",
  "confesse",
  "confessa",
  "batize",
  "batiza",
  "aceite",
  "aceita",
  "deixe",
  "deixa",
  "evite",
  "evita",
  "procure",
  "busque",
  "lembre",
  "lembra",
  "pense",
  "pensa",
  "considere",
  "considera",
  "escolha",
  "escolhe",
  "decida",
  "decide",
  "tenha",
  "tenham",
  "seja",
  "sejam",
  "permita",
  "permite",
  "fique",
  "ouca",
  "ouve",
  "leia",
  "le",
  "pratique",
  "pratica",
  "jejue",
  "jejua",
  "reze",
  "reza",
  "abandone",
  "abandona",
  "mude",
  "volte",
  "arrependa",
  "arrepende",
  "arrependam",
  "obedeca",
  "obedece",
  "honre",
  "honra",
  "respeite",
  "respeita",
  "ajude",
  "cuide",
  "submeta",
  "submete",
  "entregue",
  "peca",
  "mantenha",
  "mantem",
  "continue",
  "continua",
  "comece",
  "comeca",
  "pare",
  "espere",
  "espera",
  "aguarde",
  "aguarda",
  "saiba",
  "entenda",
  "entende",
  "veja",
  "note",
  "observe",
  "observa",
  "esqueca",
  "esquece",
  "aproveite",
  "aproveita",
  "compartilhe",
  "compartilha",
  "ofereca",
  "oferece",
  "converse",
  "conversa",
  "consulte",
  "consulta",
  "tome",
  "toma",
  "use",
  "doe",
  "doa",
  "viva",
  "vive",
  "trabalhe",
  "trabalha",
  "sirva",
  "agradeca",
  "agradece",
  "louve",
  "louva",
  "adore",
  "adora",
  "jure",
  "jura",
  "cumpra",
  "cumpre",
  "renuncie",
  "renuncia",
  "tente",
  "tenta",
  "experimente",
  "experimenta",
  "lembrese",
  "preocupe",
  "preocupa",
  "descanse",
  "descansa",
  "medite",
  "medita",
  "estude",
  "estuda",
  "leia",
  "pergunte",
  "fale",
  "diga",
  "escreva", // inglês
  "forgive",
  "forgives",
  "dont",
  "don",
  "go",
  "come",
  "be",
  "take",
  "pray",
  "love",
  "confess",
  "repent",
  "follow",
  "obey",
  "keep",
  "avoid",
  "seek",
  "let",
  "trust",
  "believe",
  "remember",
  "pay",
  "give",
  "choose",
  "decide",
  "stop",
  "start",
  "make",
  "ask",
  "read",
  "honor",
  "honour",
  "respect",
  "help",
  "care",
  "submit",
  "continue",
  "begin",
  "wait",
  "know",
  "understand",
  "see",
  "note",
  "observe",
  "forget",
  "accept",
  "join",
  "attend",
  "baptize",
  "fast",
  "worship",
  "thank",
  "praise",
  "swear",
  "fulfill",
  "renounce",
  "try",
  "consider",
  "think",
  "use",
  "talk",
  "speak",
  "tell",
  "write",
  "call",
  "stay",
  "leave",
  "turn",
  "return",
  "refuse",
  "reject",
  "ignore",
]);

const SEPARADOR_DE_ORACAO =
  /[,;:.!?()—–-]|\s(?:e|and|mas|but|ou|or|que|that|pois|porque|because)\s/;

/**
 * Cortesia, vocativo, conectivo e advérbio que ABREM uma oração de conselho sem ser o verbo ("por favor perdoe", "please forgive", "então
 * perdoe", "irmão, perdoe"). Saem do começo da oração ANTES de checar o imperativo: cortesia nunca esconde o verbo. Lista de defesa em
 * profundidade (a barreira principal é a lista de permissão, que não depende de enumerar nada disto).
 */
const CORTESIAS = new Set([
  "por",
  "favor",
  "gentileza",
  "please",
  "kindly",
  "entao",
  "primeiro",
  "depois",
  "agora",
  "ainda",
  "tambem",
  "logo",
  "ja",
  "sempre",
  "simplesmente",
  "humildemente",
  "sinceramente",
  "calmamente",
  "irmao",
  "irma",
  "irmaos",
  "irmas",
  "amigo",
  "amiga",
  "senhor",
  "senhora",
  "filho",
  "filha",
  "brother",
  "sister",
  "friend",
  "now",
  "then",
  "first",
  "also",
  "always",
  "just",
  "gladly",
  "quietly",
  "so",
  "apenas",
  "ora",
  "pois",
  "bem",
  "olha",
  "look",
  "well",
  "so",
  "and",
]);

function semCortesia(palavras: readonly string[]): string[] {
  let i = 0;
  while (i < palavras.length && CORTESIAS.has(palavras[i] as string)) i++;
  return palavras.slice(i);
}

function semAcentoELimpo(texto: string): string {
  return texto
    .replace(/«[^«»]*»/g, " ")
    .replace(/\[\d+\]/g, " ")
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/['’]/g, " ");
}

/**
 * Verdadeiro quando a afirmação do modelo é conselho, ordem ou recomendação ao Estudante (e deve ser descartada no modo pessoal).
 * Falha segura: entrada que não é texto, vazia ou só citação devolve verdadeiro.
 */
export function ehRecomendacao(afirmacao: unknown): boolean {
  if (typeof afirmacao !== "string") return true;
  const limpo = semAcentoELimpo(afirmacao).replace(/\s+/g, " ").trim();
  if (limpo === "") return true;
  if (NORMATIVOS.test(limpo)) return true;
  for (const oracao of limpo.split(SEPARADOR_DE_ORACAO)) {
    const palavras = semCortesia(oracao.trim().split(/\s+/).filter(Boolean));
    let primeira = palavras[0];
    if (primeira === undefined) continue;
    // "não perdoe", "nunca faça", "do not forgive": a negação não tira o imperativo.
    if (["nao", "nunca", "jamais", "never"].includes(primeira) && palavras[1] !== undefined)
      primeira = palavras[1];
    if (primeira === "do" && palavras[1] === "not" && palavras[2] !== undefined)
      primeira = palavras[2];
    if (IMPERATIVOS.has(primeira)) return true;
  }
  return false;
}

// ---- Lista de PERMISSÃO (pós-Codex, rodada 2) -----------------------------------------------------------------------------------
// A lista de bloqueio acima é frágil por construção: sempre existe a próxima abertura de conselho ("por favor", "please", "então",
// "primeiro", advérbio, vocativo, verbo fora da lista). Por isso a polaridade do modo pessoal é INVERTIDA: só é exibida a afirmação que
// (a) já passou no validador, (b) é reconhecida aqui como DESCRIÇÃO ATRIBUÍDA, isto é, ABRE com atribuição explícita à Fonte ou ao autor,
// e (c) não traz sinal normativo (`ehRecomendacao`, mantida como segunda trava: defesa em profundidade). O que não é reconhecido é
// descartado, sem chamar o verificador. Falha segura: dúvida descarta.
//
// Aberturas aceitas (sem acento, sem caixa; só a frase, sem as citações «» nem [n]):
//   A. preposição de fonte + fonte: "Segundo|De acordo com|Conforme X", "Para|Em|No|Na X", "Do ponto de vista de X", "According to X", "In X";
//      X é nome próprio (maiúscula na frase original) ou artigo + fonte (texto, trecho, autor, livro...) ou fonte direta;
//   B. sujeito + verbo de relato em até 5 palavras sem pontuação no meio: "O texto diz que...", "Paulo escreve...", "A Didaqué
//      menciona...", "The text says...". O sujeito abre com artigo ou nome próprio e NÃO contém imperativo.
// FALSO POSITIVO ACEITO E DECLARADO: descrição legítima que não abre atribuída ("O agricultor semeou cevada", "Perdoar é soltar a dívida
// segundo o texto", "Se o irmão peca, o texto manda...") é DESCARTADA. O prompt ensina o modelo a abrir assim. Tudo descartado ainda é
// `pessoal`, com o aviso fixo e as Divergências autoradas.

const ARTIGOS = new Set(["o", "a", "os", "as", "um", "uma", "the", "this", "these", "an"]);
const ARTIGOS_DE_FONTE = new Set(["o", "a", "os", "as", "do", "da", "dos", "das", "the", "of"]);
const SUBSTANTIVOS_DE_FONTE = new Set([
  "texto",
  "trecho",
  "passagem",
  "fonte",
  "autor",
  "autora",
  "escritor",
  "livro",
  "carta",
  "evangelho",
  "evangelhos",
  "documento",
  "escrito",
  "manuscrito",
  "obra",
  "narrativa",
  "relato",
  "didaque",
  "text",
  "passage",
  "source",
  "author",
  "book",
  "letter",
  "gospel",
  "gospels",
  "document",
  "writer",
]);
const VERBOS_DE_RELATO = new Set([
  "diz",
  "dizem",
  "disse",
  "afirma",
  "afirmam",
  "afirmou",
  "ensina",
  "ensinam",
  "ensinou",
  "escreve",
  "escrevem",
  "escreveu",
  "narra",
  "narram",
  "narrou",
  "relata",
  "relatam",
  "relatou",
  "registra",
  "registram",
  "registrou",
  "menciona",
  "mencionam",
  "mencionou",
  "descreve",
  "descrevem",
  "descreveu",
  "conta",
  "contam",
  "contou",
  "declara",
  "declaram",
  "declarou",
  "explica",
  "explicam",
  "explicou",
  "apresenta",
  "apresentam",
  "apresentou",
  "mostra",
  "mostram",
  "mostrou",
  "fala",
  "falam",
  "falou",
  "aponta",
  "apontam",
  "apontou",
  "indica",
  "indicam",
  "indicou",
  "define",
  "definiu",
  "cita",
  "citou",
  "trata",
  "tratam",
  "aborda",
  "abordam",
  "manda",
  "mandam",
  "ordena",
  "ordenam",
  "recomenda",
  "recomendam",
  "atribui",
  "says",
  "said",
  "states",
  "stated",
  "wrote",
  "writes",
  "teaches",
  "taught",
  "describes",
  "described",
  "tells",
  "told",
  "reports",
  "reported",
  "records",
  "recorded",
  "mentions",
  "mentioned",
  "notes",
  "noted",
  "narrates",
  "narrated",
  "explains",
  "explained",
  "declares",
  "declared",
  "shows",
  "showed",
  "speaks",
  "spoke",
  "refers",
  "cites",
  "cited",
  "commands",
  "commanded",
  "affirms",
  "affirmed",
]);
const OPENERS_DE_FONTE: readonly (readonly string[])[] = [
  ["segundo"],
  ["de", "acordo", "com"],
  ["conforme"],
  ["consoante"],
  ["para"],
  ["em"],
  ["no"],
  ["na"],
  ["nos"],
  ["nas"],
  ["do", "ponto", "de", "vista", "de"],
  ["do", "ponto", "de", "vista", "do"],
  ["do", "ponto", "de", "vista", "da"],
  ["according", "to"],
  ["in"],
];

const tok = (w: string): string => semAcentoELimpo(w).replace(/[^a-z]/g, "");
const abreComMaiuscula = (w: string): boolean => /^\p{Lu}/u.test(w);
const fechaOracao = (w: string): boolean => /[,;:.!?()—–]$/.test(w);

function semCitacoes(texto: string): string {
  return texto
    .replace(/«[^«»]*»/g, " ")
    .replace(/\[\d+\]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function algumImperativo(palavras: readonly string[]): boolean {
  return palavras.some((w) => IMPERATIVOS.has(tok(w)));
}

/** Depois do opener de fonte: nome próprio, ou artigo + (nome próprio | substantivo de fonte), ou substantivo de fonte. Devolve quantas palavras consumiu (0 = não reconhece). */
function fonteReconhecida(resto: readonly string[]): number {
  const [r0, r1] = resto;
  if (r0 === undefined) return 0;
  if (algumImperativo(resto.slice(0, 2))) return 0;
  if (abreComMaiuscula(r0)) return 1;
  if (SUBSTANTIVOS_DE_FONTE.has(tok(r0))) return 1;
  if (
    ARTIGOS_DE_FONTE.has(tok(r0)) &&
    r1 !== undefined &&
    (abreComMaiuscula(r1) || SUBSTANTIVOS_DE_FONTE.has(tok(r1)))
  )
    return 2;
  return 0;
}

// Começos de oração aceitos no CONTEÚDO atribuído (lista de permissão por oração, pós-Codex rodada 3). A atribuição só autoriza a
// ABERTURA; cada oração do que vem depois tem de COMEÇAR por algo que não é verbo no imperativo nem cortesia: artigo, demonstrativo,
// possessivo, pronome de 3ª pessoa, quantificador, preposição de objeto, nome próprio de uma lista fechada ou infinitivo (sujeito
// nominal: "perdoar é..."). Nada aqui enumera imperativos: um verbo inventado simplesmente não abre uma oração aceita.
const COMECOS_DE_ORACAO = new Set([
  "o",
  "a",
  "os",
  "as",
  "um",
  "uma",
  "uns",
  "umas",
  "este",
  "esta",
  "esse",
  "essa",
  "isto",
  "isso",
  "aquele",
  "aquela",
  "aquilo",
  "estes",
  "estas",
  "esses",
  "essas",
  "seu",
  "sua",
  "seus",
  "suas",
  "ele",
  "ela",
  "eles",
  "elas",
  "todo",
  "toda",
  "todos",
  "todas",
  "cada",
  "nenhum",
  "nenhuma",
  "ninguem",
  "tudo",
  "nada",
  "quem",
  "ao",
  "aos",
  "as",
  "a",
  "de",
  "do",
  "da",
  "dos",
  "das",
  "no",
  "na",
  "nos",
  "nas",
  "sobre",
  "com",
  "em",
  "entre",
  "pelo",
  "pela",
  "pelos",
  "pelas",
  "num",
  "numa",
  "acerca",
  "diante",
  "perante",
  "the",
  "this",
  "that",
  "these",
  "those",
  "he",
  "she",
  "it",
  "they",
  "his",
  "her",
  "its",
  "their",
  "each",
  "all",
  "every",
  "no",
  "about",
  "of",
  "on",
  "to",
  "in",
  "with",
  "for",
  "from",
  "by",
  "an",
  "a",
]);
const NOMES_PROPRIOS = new Set([
  "deus",
  "jesus",
  "cristo",
  "senhor",
  "paulo",
  "pedro",
  "joao",
  "tiago",
  "mateus",
  "marcos",
  "lucas",
  "moises",
  "davi",
  "abraao",
  "isaac",
  "jaco",
  "maria",
  "jose",
  "estevao",
  "barnabe",
  "timoteo",
  "tito",
  "silas",
  "policarpo",
  "clemente",
  "inacio",
  "irineu",
  "justino",
  "orígenes",
  "origenes",
  "tertuliano",
  "agostinho",
  "igreja",
  "espirito",
  "pai",
  "filho",
  "evangelho",
  "didaque",
  "israel",
  "jerusalem",
  "roma",
  "corinto",
  "galacia",
  "efeso",
  "god",
  "jesus",
  "christ",
  "lord",
  "paul",
  "peter",
  "john",
  "james",
  "matthew",
  "mark",
  "luke",
  "moses",
  "david",
  "abraham",
  "mary",
  "joseph",
  "stephen",
  "spirit",
  "father",
  "son",
  "church",
  "gospel",
]);

/** Verdadeiro quando uma oração do conteúdo atribuído abre com um começo aceito. `coordenada` = veio depois de "e/and/ou/or/mas/but". */
function comecoDeOracaoAceito(palavras: readonly string[], coordenada: boolean): boolean {
  const primeira = palavras[0];
  if (primeira === undefined) return true;
  const t = tok(primeira);
  if (t === "" || IMPERATIVOS.has(t) || CORTESIAS.has(t)) return false;
  if (COMECOS_DE_ORACAO.has(t)) return true;
  if (abreComMaiuscula(primeira) && NOMES_PROPRIOS.has(t)) return true;
  // infinitivo como sujeito nominal ("perdoar é soltar a dívida"); imperativo de -ar/-er/-ir nunca termina assim
  if (/(?:ar|er|ir)$/.test(t) && t.length >= 5) return true;
  // coordenado de um substantivo no plural ("às quartas e sextas"): imperativo em PT e EN nunca termina em "s"
  if (coordenada && /s$/.test(t) && t.length >= 4) return true;
  // substantivo abstrato por sufixo ("forgiveness", "perdoamento"): imperativo não termina assim
  if (
    /(?:ness|tion|sion|ment|ity|ship|hood|ism|ance|ence|cao|sao|dade|mento|ismo|agem)$/.test(t) &&
    t.length >= 6
  )
    return true;
  return false;
}

/** Divide o conteúdo em orações por pontuação e conjunção; devolve cada uma com o tipo de ligação. */
function oracoesDe(palavras: readonly string[]): { palavras: string[]; coordenada: boolean }[] {
  const saida: { palavras: string[]; coordenada: boolean }[] = [];
  let atual: string[] = [];
  let coordenada = false;
  const fechar = (proxima: boolean) => {
    if (atual.length > 0) saida.push({ palavras: atual, coordenada });
    atual = [];
    coordenada = proxima;
  };
  for (const bruto of palavras) {
    if (/^[—–-]+$/.test(bruto)) {
      fechar(false);
      continue;
    }
    const t = tok(bruto);
    // Conjunção pela palavra CRUA em minúscula: "é" (verbo) normaliza para "e" e não pode virar conjunção.
    if (["e", "and", "ou", "or", "mas", "but"].includes(bruto.toLowerCase())) {
      fechar(true);
      continue;
    }
    if (["que", "that", "pois", "porque", "because"].includes(t)) {
      fechar(false);
      continue;
    }
    atual.push(bruto);
    if (/[,;:.!?)]$/.test(bruto)) fechar(false);
  }
  fechar(false);
  return saida;
}

/**
 * Verdadeiro quando a frase ABRE com atribuição explícita à Fonte ou ao autor (aberturas A e B) E o CONTEÚDO atribuído, oração por
 * oração, só abre com começos aceitos (lista de permissão). A atribuição não "lava" o que vem depois: "O texto diz: por favor perdoe..."
 * cai porque a oração "por favor perdoe..." não abre com começo aceito. O conteúdo normativo é da segunda trava (`ehRecomendacao`).
 * Falha segura: entrada ruim, vazia ou sem conteúdo devolve falso.
 */
export function ehDescricaoAtribuida(afirmacao: unknown): boolean {
  if (typeof afirmacao !== "string") return false;
  const palavras = semCitacoes(afirmacao).split(" ").filter(Boolean);
  if (palavras.length < 2) return false;
  const normais = palavras.map(tok);

  // A. preposição de fonte + fonte; o resto é conteúdo atribuído.
  for (const opener of OPENERS_DE_FONTE) {
    if (!opener.every((p, i) => normais[i] === p)) continue;
    const consumidas = fonteReconhecida(palavras.slice(opener.length));
    if (consumidas > 0) {
      const conteudo = palavras.slice(opener.length + consumidas);
      if (
        conteudo.length > 0 &&
        oracoesDe(conteudo).every((o) => comecoDeOracaoAceito(o.palavras, o.coordenada))
      )
        return true;
    }
  }

  // B. sujeito + verbo de relato, em até 5 palavras sem pontuação no meio; o resto é conteúdo atribuído.
  const inicio = normais[0] as string;
  if (!ARTIGOS.has(inicio) && !abreComMaiuscula(palavras[0] as string)) return false;
  for (let i = 1; i <= 5 && i < palavras.length; i++) {
    if (fechaOracao(palavras[i - 1] as string)) return false;
    if (VERBOS_DE_RELATO.has(normais[i] as string)) {
      if (algumImperativo(palavras.slice(0, i))) return false;
      // "diz:" ou "diz," já é o fim da abertura; "diz que/that" tira o complementizador; "escreve aos coríntios" segue como objeto.
      const conteudo = palavras.slice(i + 1);
      if (conteudo.length === 0) return false;
      return oracoesDe(conteudo).every((o) => comecoDeOracaoAceito(o.palavras, o.coordenada));
    }
  }
  return false;
}

/**
 * A ÚNICA porta de exibição de afirmação no modo pessoal: abre atribuída E não traz sinal normativo. Falha segura (dúvida, entrada ruim,
 * frase vazia ou só citação: falso, e falso descarta).
 */
export function podeExibirNoModoPessoal(afirmacao: unknown): boolean {
  return ehDescricaoAtribuida(afirmacao) && !ehRecomendacao(afirmacao);
}
