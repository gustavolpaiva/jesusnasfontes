// Textos de apresentação da fase de Propostas de fonte (PROP-01, PROP-05; AD5-03, AD5-12; itens do dono 1 e 3).
// Constantes puras, sem JSX e sem lógica de negócio (plano 05-05): a tela importa daqui e nunca escreve texto
// de estado no próprio corpo. O texto do dono é PROVISÓRIO e marcado: o nome carrega PROVISORIO e entra em
// PROVISORIOS_DO_DONO para o handoff (plano 05-35); nada trava por causa dele. Nenhuma mensagem promete aviso
// por e-mail (AD5-12) e nenhuma repete o que o Estudante ou o Admin digitou: o valor nunca chega a este módulo.
import { MENSAGENS_FICHA } from "@/modules/acervo/painel-fichas";
import { LIMITE_DE_PENDENTES, LIMITES, type Problema } from "./campos";

/** Tela 1 (/acervo/propor), texto de orientação. PROVISORIO do dono (item 3): substituído pelo dono no handoff. */
export const TEXTO_DE_ORIENTACAO_PROVISORIO =
  "Se o Acervo não tem uma obra que você procura, você pode propô-la. Você envia só a ficha da obra: autor, título, edição e o motivo. Não é possível enviar arquivo. Uma obra protegida por direitos autorais só entra no Acervo em ficha, com citação curta.";

/** Tela 3, diálogo de decisão: o critério de aceite. PROVISORIO do dono (item 1). Vale também para a frase da
 *  situação Aprovada na tela do Estudante (mesma constante, UI-SPEC Tela 2). */
export const CRITERIO_DE_ACEITE_PROVISORIO =
  "Aprovar quer dizer só que vale escrever a ficha da obra. A obra entra no Acervo depois, por ficha (obra protegida só com citação curta) ou, se for de domínio público ou de licença aberta lida na origem, pelo painel de Fontes.";

/** Tela 1: aviso de que um Admin lê o que o Estudante escrever (o motivo é dado pessoal). */
export const AVISO_DE_LEITURA =
  "Aviso. Um Admin lê o que você escrever aqui. Não escreva dados de outras pessoas.";

/** Tela 1, ajuda do campo Endereço: guardado e exibido como texto, nunca aberto (AD5-04). */
export const AJUDA_DO_ENDERECO =
  "Onde a obra pode ser conferida. O sistema o guarda como texto e nunca o abre; quem decide o confere por conta própria.";

/** Tela 1, FaixaDeOrigem (só com ?origem=assistente): sem nenhum texto da pergunta (AD5-10). */
export const FAIXA_DE_ORIGEM =
  "Aviso. O Acervo ainda não tem Fonte sobre o assunto que você perguntou. Se há uma obra que cobriria, proponha-a abaixo. A sua pergunta não é enviada junto.";

/** Estados do envio (Tela 1). O número da pendência é o LIMITE_DE_PENDENTES de campos.ts (PROVISORIO do dono,
 *  item 2): o aviso só aparece quando o Estudante está no limite, então as pendentes dele são exatamente o limite. */
export const MENSAGENS_DO_ENVIO = {
  enviada: "Feito. Um Admin vai ler a sua Proposta. Você acompanha a situação em Minhas propostas.",
  limite: `Atenção. Você já tem ${LIMITE_DE_PENDENTES} Propostas pendentes, que é o limite. Espere uma decisão para enviar outra.`,
  limiteDoDia: "Atenção. Você chegou ao limite de envios de hoje. Tente amanhã.",
  duplicada: "Atenção. Você já propôs esta obra. Veja a situação em Minhas propostas.",
  falha:
    "Erro. Não foi possível enviar agora. O que você escreveu continua aqui. Tente de novo em instantes.",
} as const;

/** Estados da decisão e da fila (Tela 3). O segundo fator vencido é a MESMA frase do painel de fichas. */
export const MENSAGENS_DO_ADMIN = {
  tarefaCriada: "Feito. Tarefa de ficha criada em rascunho. Nada foi publicado para os Estudantes.",
  recusada: "Feito. Proposta recusada. O Estudante vai ver o motivo.",
  jaDecidida: "Atenção. Esta Proposta já foi decidida. Recarregue a fila para ver a decisão.",
  inexistente: "Atenção. Esta Proposta não existe mais. Recarregue a fila.",
  segundoFatorVencido: MENSAGENS_FICHA.segundoFatorVencido,
  falha: "Erro. Não foi possível registrar a decisão. Nada foi alterado. Tente de novo.",
} as const;

/** Entradas por link, sem item novo no Menu (AD5-09; telas dos planos 05-27 e 05-28). */
export const ENTRADAS = {
  /** Seção no fim da página do Acervo que apresenta os dois links. */
  frase: "Falta uma Fonte?",
  proporUmaFonte: "Propor uma Fonte",
  minhasPropostas: "Minhas propostas",
} as const;

/** Destino do Admin no Menu (bloco Administração) e a linha da entrada da Administração (plano 05-28). */
export const ADMIN_ENTRADA = {
  destino: "Propostas de fonte",
  nenhuma: "Nenhuma pendência",
} as const;

/** A contagem de pendentes na entrada da Administração: singular só com 1 (AD5-12). */
export function textoDaContagemDePendentes(n: number): string {
  return n === 1 ? "1 Proposta de fonte pendente" : `${n} Propostas de fonte pendentes`;
}

/** Mensagem por campo e problema (Tela 1 e diálogo da Tela 3). Só o NOME do campo e a CLASSE do problema:
 *  o valor digitado nunca chega aqui e nenhuma destas frases o repete (T-05-13). */
const VAZIO_POR_CAMPO: Record<string, string> = {
  autor: "Escreva o autor.",
  titulo: "Escreva o título.",
  edicao: "Escreva a edição.",
  motivo: "Escreva o motivo.",
  // O endereço é opcional: vazio é válido; esta frase cobre a combinação sem mentir sobre o campo.
  endereco: "Deixe o campo em branco ou escreva o endereço por completo.",
  creditoNome: `Escreva o nome para o crédito, com pelo menos ${LIMITES.creditoNomeMin} caracteres, ou desmarque a caixa.`,
};
/** Onde a mensagem aparece: o envio da Proposta (lerProposta) ou a decisão do Admin (lerDecisao). O limite de um
 *  campo depende do contexto (o motivo tem teto e mínimo diferentes), então a mensagem nunca é por campo só. */
export type ContextoDaMensagem = "proposta" | "decisao";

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
    autor: LIMITES.autor,
    titulo: LIMITES.titulo,
    edicao: LIMITES.edicao,
    motivo: LIMITES.motivo,
    endereco: LIMITES.endereco,
    creditoNome: LIMITES.creditoNomeMax,
  };
  return { teto: tetos[campo], minimo: undefined };
}
const MENSAGEM_DE_CARACTERE =
  "Este campo tem caracteres que não podem ser usados. Remova-os e tente de novo.";
const MENSAGEM_DE_FORMA =
  "Este campo não pôde ser lido como texto. Reescreva o valor e tente de novo.";
const MENSAGEM_DE_ENDERECO =
  "Use um endereço que comece com http:// ou https://, sem usuário nem senha. Ou deixe o campo em branco.";
const MENSAGEM_DE_NOME_INADEQUADO =
  "Use só um nome ou apelido, sem e-mail nem endereço de internet. Ou desmarque a caixa para ficar anônimo.";
const MENSAGEM_DE_OUTRO_CAMPO =
  "O valor deste campo não pôde ser aceito. Revise-o e tente de novo.";

export function mensagemDeCampo(
  campo: string,
  problema: Problema,
  contexto: ContextoDaMensagem = "proposta",
): string {
  const { teto, minimo } = limitesDe(campo, contexto);
  if (problema === "vazio") {
    // Na decisão, "vazio" também cobre o motivo abaixo do mínimo (lerDecisao): a frase cita esse mínimo.
    if (contexto === "decisao" && campo === "motivo" && minimo !== undefined) {
      return `Escreva o motivo, com pelo menos ${minimo} caracteres.`;
    }
    return VAZIO_POR_CAMPO[campo] ?? "Preencha este campo.";
  }
  if (problema === "longo") {
    return teto === undefined
      ? "O texto ficou longo demais para este campo."
      : `Use no máximo ${teto} caracteres neste campo.`;
  }
  if (problema === "caractere") return MENSAGEM_DE_CARACTERE;
  if (problema === "forma") return MENSAGEM_DE_FORMA;
  if (problema === "inadequado") return MENSAGEM_DE_NOME_INADEQUADO;
  return campo === "endereco" ? MENSAGEM_DE_ENDERECO : MENSAGEM_DE_OUTRO_CAMPO;
}

/** O provisório do dono, para o handoff (plano 05-35): o que é provisório, de quem é e onde está. */
export type ProvisorioDoDono = {
  /** O nome da constante exportada (textos aqui; parâmetros vivem em campos.ts). */
  constante: string;
  /** O item de "Dúvidas para o dono" do contrato da fase a que o provisório pertence. */
  itemDoDono: number;
  /** Texto: o dono pode reescrever. Parâmetro: mudar exige código novo (o limite, nova migração). */
  tipo: "texto" | "parametro";
  valor: string | number;
};

/** Lista fechada dos provisórios do dono: os textos de nome *_PROVISORIO e, como PARÂMETRO, o limite de pendentes. */
export const PROVISORIOS_DO_DONO: readonly ProvisorioDoDono[] = [
  {
    constante: "TEXTO_DE_ORIENTACAO_PROVISORIO",
    itemDoDono: 3,
    tipo: "texto",
    valor: TEXTO_DE_ORIENTACAO_PROVISORIO,
  },
  {
    constante: "CRITERIO_DE_ACEITE_PROVISORIO",
    itemDoDono: 1,
    tipo: "texto",
    valor: CRITERIO_DE_ACEITE_PROVISORIO,
  },
  {
    constante: "LIMITE_DE_PENDENTES",
    itemDoDono: 2,
    tipo: "parametro",
    valor: LIMITE_DE_PENDENTES,
  },
];
