// Textos de apresentação do Retorno do Estudante (RET-01, RET-06; AD6-03, AD6-06; pendências 3 e 4 do dono).
// Constantes puras, sem JSX e sem lógica de negócio: a tela importa daqui e nunca escreve texto de estado no
// próprio corpo. O texto do dono é PROVISÓRIO e marcado: o nome carrega PROVISORIO e entra em PROVISORIOS_DO_DONO
// para o handoff; nada trava por causa dele. Nenhuma mensagem promete aviso por e-mail, tarefa ou demanda (AD6-03,
// AD6-06) e nenhuma repete o que o Estudante ou o Admin digitou: o valor nunca chega a este módulo. As mensagens
// abrem com a palavra de rótulo do StatusMessage ("Aviso.", "Feito.", "Atenção.", "Erro."), como na Fase 5 — a tela
// a arranca no render (semPalavra/semPalavraDeAbertura).
import { MENSAGENS_FICHA } from "@/modules/acervo/painel-fichas";
import { type Alvo, LIMITE_DE_PENDENTES, LIMITES, type Problema, type Tipo } from "./campos";

/** Tela 1 (/retornos/enviar), texto de orientação. PROVISORIO do dono (pendência 3 do CONTEXT): substituído no handoff. */
export const TEXTO_DE_ORIENTACAO_DO_RETORNO_PROVISORIO =
  "Você pode contar o que pode melhorar: um ajuste no que já funciona, uma correção do que está errado ou uma melhoria nova. Escreva o que viu e o que esperava; se couber, cite a Passagem, a ficha ou o trecho do Mapa. Não é possível enviar arquivo. Você acompanha a decisão em Meus retornos.";

/** Tela 1: aviso de que um Admin lê o que o Estudante escrever (o texto é dado pessoal). */
export const AVISO_DE_LEITURA =
  "Aviso. Um Admin lê o que você escrever aqui. Não escreva dados de outras pessoas.";

/** Tela 1: ajuda de cada campo, ligada por aria-describedby (UI-SPEC Tela 1). */
export const AJUDAS = {
  tipo: "Ajuste: algo que funciona mas pode ficar melhor. Correção: algo que está errado. Melhoria: algo novo que ajudaria.",
  alvo: "Escolha o que mais se aproxima.",
  texto: "Escreva o que viu e o que esperava. Só o que o Admin precisa para decidir.",
  referencia: "Nome da Passagem, da ficha ou do trecho do Mapa (texto, não endereço).",
} as const;

/** Rótulo do Tipo na tela: leva o acento; o valor enviado, não (UI-SPEC Tela 1; enums de campos.ts). */
export const ROTULO_DO_TIPO: Record<Tipo, string> = {
  ajuste: "Ajuste",
  correcao: "Correção",
  melhoria: "Melhoria",
};

/** Rótulo do Alvo na tela, no mesmo mapa (UI-SPEC Tela 1). */
export const ROTULO_DO_ALVO: Record<Alvo, string> = {
  site: "O site",
  passagem: "Uma Passagem",
  ficha: "Uma ficha",
  mapa: "O Mapa",
};

/**
 * Estados do envio (Tela 1). O número da pendência é o LIMITE_DE_PENDENTES de campos.ts (PROVISORIO do dono,
 * pendência 4): o aviso só aparece quando o Estudante está no limite, então as pendentes dele são exatamente o limite.
 */
export const MENSAGENS_DO_ENVIO = {
  enviado: "Feito. Um Admin vai ler o seu retorno. Você acompanha a situação em Meus retornos.",
  limite: `Atenção. Você já tem ${LIMITE_DE_PENDENTES} retornos pendentes, que é o limite. Espere uma decisão para enviar outro.`,
  limiteDoDia: "Atenção. Você chegou ao limite de envios de hoje. Tente amanhã.",
  repetido: "Atenção. Você já enviou este retorno. Veja a situação em Meus retornos.",
  falha:
    "Erro. Não foi possível enviar agora. O que você escreveu continua aqui. Tente de novo em instantes.",
} as const;

/** Tela 2 (/retornos): frase de esclarecimento do selo Acatado (AD6-03: acatar só registra a decisão). */
export const FRASE_DO_ACATADO =
  "Acatado quer dizer que o Admin leu e concordou. Não é um prazo nem uma promessa de mudança.";

/** Estados da lista do Estudante (Tela 2: carregando, vazio e erro de leitura). */
export const MENSAGENS_DOS_MEUS = {
  carregando: "Carregando seus retornos…",
  vazioTitulo: "Você ainda não enviou nenhum retorno",
  vazioDescricao: "Se algo no site pode melhorar, conte aqui.",
  erro: "Erro. Não foi possível carregar seus retornos.",
} as const;

/** Estados da fila do Admin (Tela 3: pendentes vazia, filtro vazio e erro de leitura — contagem que falha nunca é zero). */
export const MENSAGENS_DA_FILA = {
  vaziaPendentesTitulo: "Nenhum retorno pendente",
  vaziaPendentesDescricao: "Quando um Estudante enviar um retorno, ele aparece aqui.",
  vaziaAcatados: "Nenhum retorno acatado ainda.",
  vaziaRecusados: "Nenhum retorno recusado ainda.",
  erro: "Erro. Não foi possível carregar os retornos.",
} as const;

/** Estados da decisão e da fila (Tela 3 e diálogo). O segundo fator vencido é a MESMA frase do painel de fichas. */
export const MENSAGENS_DO_ADMIN = {
  acatado: "Feito. Retorno acatado. O Estudante vai ver o motivo.",
  recusado: "Feito. Retorno recusado. O Estudante vai ver o motivo.",
  jaDecidido: "Atenção. Este retorno já foi decidido. Recarregue a fila para ver a decisão.",
  inexistente: "Atenção. Este retorno não existe mais. Recarregue a fila.",
  segundoFatorVencido: MENSAGENS_FICHA.segundoFatorVencido,
  falha: "Erro. Não foi possível registrar a decisão. Nada foi alterado. Tente de novo.",
} as const;

/** Mensagem por campo e problema (Tela 1 e diálogo da Tela 3). Só o NOME do campo e a CLASSE do problema:
 *  o valor digitado nunca chega aqui e nenhuma destas frases o repete. */
const VAZIO_POR_CAMPO: Record<string, string> = {
  tipo: "Escolha o tipo do retorno.",
  alvo: "Escolha sobre o que é o retorno.",
  texto: "Escreva o seu retorno.",
  // A referência é opcional: vazio é válido e vira nulo em lerRetorno; esta frase nunca aparece para ela.
};
/** Onde a mensagem aparece: o envio do Retorno (lerRetorno) ou a decisão do Admin (lerDecisaoDeRetorno). */
export type ContextoDaMensagem = "retorno" | "decisao";

const MENSAGEM_DE_CARACTERE =
  "Este campo tem caracteres que não podem ser usados. Remova-os e tente de novo.";
const MENSAGEM_DE_FORMA =
  "Este campo não pôde ser lido como texto. Reescreva o valor e tente de novo.";
const MENSAGEM_DE_OUTRO_CAMPO =
  "O valor deste campo não pôde ser aceito. Revise-o e tente de novo.";

/** Teto e mínimo de cada campo por contexto, lidos de LIMITES (a mesma constante que o validador usa). */
function limitesDe(
  campo: string,
  contexto: ContextoDaMensagem,
): { teto: number | undefined; minimo: number | undefined } {
  if (contexto === "decisao") {
    return campo === "motivo"
      ? { teto: LIMITES.motivoDaDecisaoMax, minimo: LIMITES.motivoDaDecisaoMin }
      : { teto: undefined, minimo: undefined };
  }
  const tetos: Record<string, number> = {
    texto: LIMITES.texto,
    referencia: LIMITES.referencia,
  };
  return { teto: tetos[campo], minimo: undefined };
}

export function mensagemDeCampo(
  campo: string,
  problema: Problema,
  contexto: ContextoDaMensagem = "retorno",
): string {
  const { teto, minimo } = limitesDe(campo, contexto);
  if (problema === "vazio") {
    // Na decisão, "vazio" também cobre o motivo abaixo do mínimo (lerDecisaoDeRetorno): a frase cita esse mínimo.
    if (contexto === "decisao" && campo === "motivo" && minimo !== undefined) {
      return `Escreva o motivo, com pelo menos ${minimo} caracteres.`;
    }
    return VAZIO_POR_CAMPO[campo] ?? "Preencha este campo.";
  }
  if (problema === "longo") {
    if (contexto === "decisao" && campo === "motivo" && teto !== undefined) {
      return `Use no máximo ${teto} caracteres.`;
    }
    if (campo === "referencia" && teto !== undefined) {
      return `Use no máximo ${teto} caracteres na referência.`;
    }
    return teto === undefined
      ? "O texto ficou longo demais para este campo."
      : `Use no máximo ${teto} caracteres neste campo.`;
  }
  if (problema === "caractere") return MENSAGEM_DE_CARACTERE;
  if (problema === "forma") {
    // Tipo e alvo são listas fechadas: valor fora da lista (forma) manda escolher de novo (UI-SPEC Tela 1).
    if (campo === "tipo" || campo === "alvo") return VAZIO_POR_CAMPO[campo] ?? MENSAGEM_DE_FORMA;
    return MENSAGEM_DE_FORMA;
  }
  return MENSAGEM_DE_OUTRO_CAMPO;
}

/** O provisório do dono, para o handoff: o que é provisório, de quem é e onde está (mesmo mecanismo da Fase 5). */
export type ProvisorioDoDono = {
  /** O nome da constante exportada (textos aqui; parâmetros vivem em campos.ts). */
  constante: string;
  /** A pendência do dono no CONTEXT da fase a que o provisório pertence. */
  itemDoDono: number;
  /** Texto: o dono pode reescrever. Parâmetro: mudar exige código novo (o limite, nova migração). */
  tipo: "texto" | "parametro";
  valor: string | number;
};

/** Lista fechada dos provisórios do dono: o texto de nome *_PROVISORIO e, como PARÂMETRO, o limite de pendentes. */
export const PROVISORIOS_DO_DONO: readonly ProvisorioDoDono[] = [
  {
    constante: "TEXTO_DE_ORIENTACAO_DO_RETORNO_PROVISORIO",
    itemDoDono: 3,
    tipo: "texto",
    valor: TEXTO_DE_ORIENTACAO_DO_RETORNO_PROVISORIO,
  },
  {
    constante: "LIMITE_DE_PENDENTES",
    itemDoDono: 4,
    tipo: "parametro",
    valor: LIMITE_DE_PENDENTES,
  },
];
