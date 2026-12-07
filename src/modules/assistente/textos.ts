// Os textos de apresentação do Assistente (plano 04-18a; ASST-04, ASST-06, ASST-07, ASST-09, ASST-10; AD-01, AD-03; UI-SPEC "Estados
// do contrato"). Todo texto que a tela do Assistente escreve mora em constantes DAQUI — uma ocorrência de cada frase em `src`, como
// o Mapa faz em `modules/mapa/textos.ts` —, no tom do 03-UI-SPEC: português do Brasil, curto, sem ponto de exclamação, sem promessa.
//
// Os textos PROVISÓRIOS do dono NÃO são duplicados aqui: vêm das suas origens, e a marca de provisório de cada um continua presa à
// constante `*_CONFIRMADO_PELO_DONO` da origem. O da CRISE (plano 04-09) é REEXPORTADO de `texto-de-crise` (puro, vai ao cliente). O
// do CONSENTIMENTO (plano 04-18b) NÃO passa por aqui: a origem `texto-de-consentimento` calcula o hash com node:crypto e é território
// de servidor — este arquivo é importado por componentes "use client" e nenhum módulo do grafo do cliente pode alcançar node:*
// (correção pos-Codex da ALTA do 04-18a; tests/unit/assistente/sem-node-no-cliente.test.ts prende a classe). Quem precisa do
// texto/versão/hash do consentimento importa a origem direto (`consentimento-assistente`, `perguntar-do-app`). Nenhum texto de
// estado cita provedor, endereço de internet nem e-mail: o Estudante não vê quem é o motor (a exceção é o texto do consentimento,
// que nomeia o provedor por obrigação de transparência e é do plano 04-18b).
//
// O que varia entra por função (singular e plural, contagens, a hora formatada em Brasília). Sem JSX neste arquivo.

export {
  NUMEROS_DO_TEXTO_DE_CRISE,
  TEXTO_DE_CRISE_CONFIRMADO_PELO_DONO,
  TEXTO_DE_CRISE_PROVISORIO,
  VERSAO_DO_TEXTO_DE_CRISE,
} from "./texto-de-crise";

/** O gancho "Propor uma Fonte" (ASST-04): ligado na Fase 5 (plano 05-29), com a rota do formulário existindo. */
export const OFERTA_DE_PROPOSTA_ATIVA = true;

/** O destino do convite: texto FIXO, origem fechada; nada da pergunta do Estudante entra no endereço (PRIV-04). */
export const ROTA_DA_PROPOSTA = "/acervo/propor?origem=assistente";

/** O rótulo de IA do UI-SPEC: contorno tracejado, sem a palavra "verificada" (uma ocorrência em `src`). */
export const ROTULO_DE_IA = "Escrito por IA e conferido contra o trecho citado.";

/** O texto de "Ler o aviso" e o destino dele (a tela do aviso é do plano 04-27). */
export const CONSENTIMENTO = {
  titulo: "Antes da primeira pergunta",
  frase:
    "O Assistente guarda suas perguntas por 90 dias, e o Admin pode lê-las. Leia o aviso e aceite para continuar.",
  /** Quando a versão aceita é outra: dito pela tela do aviso (plano 04-27), não pelo estado. */
  versaoNova: "O aviso mudou. Leia de novo para continuar.",
  acao: "Ler o aviso",
} as const;

/** O bloco de ajuda da crise (ASST-07): o texto em si é o PROVISÓRIO do dono, reexportado acima; aqui só a moldura. */
export const CRISE = {
  titulo: "Você não está sozinho",
  naoGuardada: "Esta mensagem não foi guardada.",
  marcaProvisoria: "Texto provisório, aguardando o dono",
} as const;

export const DESLIGADO = {
  titulo: "O Assistente está desligado",
  frase:
    "Ele só fica disponível depois de passar por um teste de qualidade, e pode ser desligado a qualquer momento. Enquanto isso, procure nas Fontes pelo Acervo e pelo Mapa.",
  abrirAcervo: "Abrir o Acervo",
  abrirMapa: "Abrir o Mapa",
} as const;

export const COTA = {
  titulo: "Você usou todas as perguntas de hoje",
  usadas: (usadas: number, limite: number) => `Você usou ${usadas} de ${limite} perguntas hoje.`,
  /**
   * A frase de cota esgotada SEM números: entra quando o contrato ainda não trouxe uso e limite REAIS (o
   * orquestrador devolve zeros PROVISÓRIOS até o plano 04-26a) — contagem que não é dado real não aparece
   * na tela (correção pos-Codex 2 do 04-18a).
   */
  esgotada: "Não é possível perguntar mais hoje.",
  /** A hora entre as duas partes entra formatada em horário de Brasília (`horaDeVoltaEmBrasilia`) dentro de `<time>`. */
  reinicioAntes: "Volta amanhã, a partir de",
  reinicioDepois: "(horário de Brasília).",
  rotuloDaBarra: "Perguntas usadas hoje",
  abrirAcervo: "Abrir o Acervo",
  abrirMapa: "Abrir o Mapa",
  historico: "Histórico",
} as const;

export const OCUPADO = {
  frase: "O Assistente está atendendo outras perguntas. Tente de novo em instantes.",
} as const;

export const INDISPONIVEL = {
  /** Sem hora: nunca promete hora (queda do motor, disjuntor, modelo aposentado, crédito do mês). */
  semHora:
    "O Assistente está indisponível agora. Tente mais tarde. As Fontes continuam no Acervo e no Mapa.",
  /** Com hora (limite do dia do provedor): a hora entra formatada em horário de Brasília, nunca em UTC. */
  comHora: (hora: string) =>
    `O Assistente chegou ao limite de uso de hoje e volta às ${hora} (horário de Brasília).`,
  abrirAcervo: "Abrir o Acervo",
  abrirMapa: "Abrir o Mapa",
} as const;

export const SEM_FONTE = {
  titulo: "O Acervo ainda não tem Fonte para isso",
  frase:
    "O Assistente só responde com o que está nas Fontes, e nenhuma delas sustenta uma resposta a esta pergunta.",
  /** A contagem das afirmações retiradas: só o número, nunca o texto delas. */
  retiradas: (n: number) =>
    n === 1 ? "1 afirmação proposta foi retirada." : `${n} afirmações propostas foram retiradas.`,
  buscarAcervo: "Buscar no Acervo",
  buscarMapa: "Buscar no Mapa",
} as const;

export const PESSOAL = {
  aviso:
    "Esta é uma pergunta pessoal. O Assistente mostra o que as Fontes dizem e onde as tradições divergem, mas a decisão é sua, não do Assistente.",
  divergencias: "Onde as tradições divergem",
  divergenciasMeta: "Conteúdo escrito pelo centro, não pelo Assistente",
  semLeitura: "O Acervo ainda não tem Leitura confessional sobre isso.",
  decisao: "A decisão é sua.",
  /** O texto fixo de cada trecho no modo pessoal: o aplicativo o escreve; o do modelo nunca é exibido nesse modo (D-25). */
  rotuloDoTrecho: "Trecho da Fonte, na íntegra:",
  /** O rótulo de cada tradição, na ordem em que aparecem (católica, ortodoxa, protestante). */
  tradicoes: { catolica: "Católica", ortodoxa: "Ortodoxa", protestante: "Protestante" } as const,
} as const;

export const RESPOSTA = {
  titulo: "Resposta",
  /** A contagem das afirmações retiradas da resposta: só o número, nunca o texto delas. */
  parcial: (n: number) =>
    n === 1
      ? "1 afirmação proposta foi retirada porque nenhuma Fonte do Acervo a sustentou."
      : `${n} afirmações propostas foram retiradas porque nenhuma Fonte do Acervo as sustentou.`,
} as const;

/** O gancho da Fase 5 (ASST-04): o texto do convite; o destino é `ROTA_DA_PROPOSTA`. */
export const GANCHO_DE_PROPOSTA = {
  texto: "Propor uma Fonte",
} as const;

/**
 * O texto de uma afirmação como ele é exibido (plano 04-13b): os marcadores `[n]` do protocolo e as aspas «» saem ANTES de a
 * afirmação chegar ao Estudante — o texto da Fonte vai na Citação, não na afirmação. Aqui desde o plano 04-18a: os componentes de
 * estado e a resposta o compartilham sem se importarem um do outro.
 */
export function textoParaExibir(texto: string): string {
  const limpo = texto
    .replace(/\s*\[\d+\]/g, "")
    .replace(/[«»]/g, "")
    .replace(/\s{2,}/g, " ")
    .trim();
  return limpo === "" ? texto : limpo;
}
