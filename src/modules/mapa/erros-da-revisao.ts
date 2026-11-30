import { ehSinalDeNavegacao } from "@/app/(admin)/admin/convites/mensagens";
import type { ResultadoDaAcaoDeRevisao } from "@/modules/mapa/acoes-revisao";
import { parsearReferencia } from "@/modules/referencias";
import { FILA } from "./textos";

// Os erros de ato da fila de revisão do Mapa (plano 03-47; UI-SPEC tela 7, "Erros de ato"): cada código que as Server Actions
// do plano 37 devolvem, mais o offline (que só o navegador sabe), vira a mensagem e a ação do contrato. Nenhum deles muda
// estado: quem mostra a mensagem não altera a lista. As frases moram em `textos.ts` (`FILA`); este arquivo só escolhe qual.
// Fica fora dos componentes para ser provado sem navegador, e vai ao navegador: nada daqui importa servidor, banco nem sessão.

/** Os cinco códigos do plano 37 (`mudou`, `revisao_mais_recente` e os demais) mais o `offline`, que é do navegador. */
export type CodigoDoErro =
  | "segundo_fator"
  | "mudou"
  | "revisao_mais_recente"
  | "falha"
  | "invalido"
  | "offline";

export type MensagemDoErro = {
  /** `aviso` é "Atenção." (nada foi alterado, recarregue); `erro` é "Erro.". */
  tipo: "erro" | "aviso";
  /** A frase do contrato inteira, com a palavra de abertura ("Erro. …"). */
  texto: string;
  /** A mesma frase sem a palavra de abertura: o `StatusMessage` já a escreve pelo tipo. */
  corpo: string;
  /** O rótulo do botão de recuperação, ou `null` quando o contrato não manda ação (offline). */
  acao: string | null;
};

/** UI-SPEC tela 7, linha "Offline": a mesma frase de todos os painéis de administração. */
const SEM_CONEXAO = "Sem conexão. Tente de novo quando a conexão voltar.";

const PALAVRA_DE_ABERTURA = /^(?:Erro|Atenção|Feito)\.\s+/;

/** Tira a palavra de abertura que o `StatusMessage` escreve sozinho ("Erro.", "Atenção.", "Feito."). */
export function semPalavraDeAbertura(texto: string): string {
  return texto.replace(PALAVRA_DE_ABERTURA, "");
}

function montar(tipo: MensagemDoErro["tipo"], texto: string, acao: string | null): MensagemDoErro {
  return { tipo, texto, corpo: semPalavraDeAbertura(texto), acao };
}

export function mensagemDoErro(codigo: CodigoDoErro): MensagemDoErro {
  switch (codigo) {
    case "segundo_fator":
      return montar("erro", FILA.segundoFatorVencido, FILA.segundoFatorAcao);
    case "mudou":
      return montar("aviso", FILA.mudouDepoisDeAberta, FILA.mudouDepoisDeAbertaAcao);
    case "revisao_mais_recente":
      return montar("aviso", FILA.revisaoMaisRecente, FILA.revisaoMaisRecenteAcao);
    // `invalido` é pedido que o servidor recusou por forma: a pessoa não tem o que corrigir, e o contrato não pede frase própria.
    case "invalido":
    case "falha":
      return montar("erro", FILA.erroDeServidor, FILA.erroDeServidorAcao);
    case "offline":
      return montar("erro", SEM_CONEXAO, null);
  }
}

type MotivoDaAcao = Extract<ResultadoDaAcaoDeRevisao, { ok: false }>["motivo"];

/** O motivo que a Server Action devolve (com hífen) vira o código da mensagem. */
export function codigoDoMotivo(motivo: MotivoDaAcao): CodigoDoErro {
  switch (motivo) {
    case "segundo-fator":
      return "segundo_fator";
    case "mudou":
      return "mudou";
    case "revisao-mais-recente":
      return "revisao_mais_recente";
    case "invalido":
      return "invalido";
    case "servidor":
      return "falha";
  }
}

/**
 * A chamada da ação nem voltou (sem rede, ou falha de transporte). Sem conexão é `offline`; com conexão é `falha`; e o sinal de
 * navegação do Next (redirecionamento, "não encontrado") é `null`, porque precisa subir e não vira mensagem.
 */
export function classificarFalhaDeChamada(erro: unknown, online: boolean): CodigoDoErro | null {
  if (!online) return "offline";
  if (ehSinalDeNavegacao(erro)) return null;
  return "falha";
}

// ───────────────────────── a Passagem de destino da correção ─────────────────────────

// Os quatro evangelhos vão de Mateus 1:1 a João 21:25 (BBCCCVVV); o banco confere de novo (`mapa_revisar_ligacao`).
const PRIMEIRA_DOS_EVANGELHOS = 40_001_001;
const ULTIMA_DOS_EVANGELHOS = 43_021_025;
// Uma referência de verdade cabe em bem menos; o limite barra texto colado antes de chegar ao interpretador.
const MAXIMO_DE_CARACTERES = 60;

export type PassagemDeDestino =
  | { ok: true; inicio: number; fim: number }
  | { ok: false; erro: string };

/**
 * Valida o campo "Passagem de destino" pelo MESMO interpretador de referências do produto (`parsearReferencia`): uma só Passagem
 * (um intervalo), dentro dos quatro evangelhos. O erro é a frase do contrato; o que a pessoa digitou nunca volta na mensagem.
 */
export function lerPassagemDeDestino(texto: string): PassagemDeDestino {
  const dica = { ok: false, erro: FILA.correcao.dicaDePassagem } as const;
  const limpo = texto.trim();
  if (limpo.length === 0 || limpo.length > MAXIMO_DE_CARACTERES) return dica;
  let intervalos: ReturnType<typeof parsearReferencia>;
  try {
    intervalos = parsearReferencia(limpo);
  } catch {
    return dica;
  }
  const unico = intervalos[0];
  if (intervalos.length !== 1 || !unico) return dica;
  if (unico.inicio < PRIMEIRA_DOS_EVANGELHOS || unico.fim > ULTIMA_DOS_EVANGELHOS) {
    return { ok: false, erro: FILA.correcao.foraDosEvangelhos };
  }
  return { ok: true, inicio: unico.inicio, fim: unico.fim };
}
