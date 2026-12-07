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

const SEPARADOR_DE_ORACAO = /[,;:.!?()—–-]|\s(?:e|and|mas|but|ou|or)\s/;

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
    const palavras = oracao.trim().split(/\s+/).filter(Boolean);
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
