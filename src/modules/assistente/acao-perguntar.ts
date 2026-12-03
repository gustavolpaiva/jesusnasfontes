"use server";

import { z } from "zod";
import { registrarErro } from "@/lib/registro";
import { exigirSessao } from "@/modules/identidade/sessao";
import { esquemaDaResposta, type MetaDoPedido, type RespostaDoAssistente } from "./contrato";
import { LIMITE_DE_CARACTERES_LIDOS } from "./crise";
import { deveGravar, gravarNoHistorico } from "./historico";
import {
  ConsentimentoDaPlataformaPendenteError,
  ErroDoAssistente,
  PerguntaInvalidaError,
} from "./orquestrador";
import { perguntarDoApp } from "./perguntar-do-app";

// Server Action do Assistente (plano 04-12b, TRACER 2 de 3; ASST-01, ASST-02, PRIV-04; T-04-24, T-04-25). A pergunta é um formulário que
// chega aqui por POST: ela viaja no corpo da requisição e NUNCA na URL, e não vai a log, a erro, a retorno de falha nem a diagnóstico.
// O único registro de falha é o contexto e a classe (`registrarErro`); o teste de canário prova que até um erro que carrega a pergunta
// na mensagem não a deixa chegar a console, stdout, stderr, registro nem retorno.
//
// Quem decide o quê (T-04-24): o id do Estudante vem SÓ da sessão (`exigirSessao`, a primeira instrução, antes de ler o formulário);
// motor, modelo, cota e qualquer outro campo do formulário são ignorados: só `pergunta` é lida, e o orquestrador monta o pedido ao
// roteador com a composição do servidor. Num arquivo `'use server'` toda função exportada é uma ação: a composição mora em
// `perguntar-do-app.ts`.
//
// Sessão primeiro, consentimento DEPOIS da crise (plano 04-22, T-04-59, T-04-60): a primeira chamada é `exigirSessao({ exigirConsentimento:
// false })`, que autentica sem mandar quem ainda não aceitou o aviso da plataforma para a tela de aceite. Quem decide a ordem é o
// orquestrador: ele decide a crise ANTES de qualquer consentimento e só então confere o da plataforma (sem ele lança
// `ConsentimentoDaPlataformaPendenteError`, e a ação chama `exigirSessao()` com a guarda completa, que leva à tela de aceite) e o do
// Assistente (devolve `consentimento`). Assim sessão válida + pergunta de crise recebe a ajuda mesmo com o aviso desatualizado, e a pergunta
// comum continua sem passar sem o aceite.
//
// Histórico (ASST-14): depois da resposta VALIDADA, grava-se o objeto do contrato (nunca o texto do modelo) só para `resposta`, `pessoal` e
// `sem_fonte`; crise, consentimento, desligado, cota, ocupado e indisponível não gravam. Falha ao gravar NÃO muda a resposta: registra só
// contexto e classe.
//
// O tamanho de 1 a 2.000 caracteres é decidido pelo orquestrador DEPOIS da crise (plano 04-11: uma pergunta longa que declara risco
// recebe a ajuda, não um erro de formulário). A ação só limita o que entra ao que a crise lê (`LIMITE_DE_CARACTERES_LIDOS`), o que
// também poda um corpo gigante antes do pipeline.

export type ResultadoDaPergunta =
  | { ok: true; resposta: RespostaDoAssistente }
  | { ok: false; erro: "pergunta-invalida" | "falha" };

const perguntaDoFormulario = z
  .string()
  .transform((texto) => texto.slice(0, LIMITE_DE_CARACTERES_LIDOS));

const ETAPAS = new Set([
  "consentimento",
  "recuperacao",
  "mensagens",
  "roteador",
  "validacao",
  "inesperada",
]);

/** Contexto do registro: fixo, ou com a etapa do erro do orquestrador (conjunto fechado, nunca texto livre). */
function contextoDe(erro: unknown): string {
  if (erro instanceof ErroDoAssistente && ETAPAS.has(erro.etapa)) {
    return `assistente-perguntar-${erro.etapa}`;
  }
  return "assistente-perguntar";
}

/** Grava a resposta já validada no histórico do Estudante. Nunca lança: a resposta que já saiu não pode depender disto. */
async function guardarNoHistorico(
  estudanteId: string,
  textoDaPergunta: string,
  resposta: RespostaDoAssistente,
  meta: MetaDoPedido,
): Promise<void> {
  if (!deveGravar(resposta)) return;
  try {
    await gravarNoHistorico(estudanteId, {
      pergunta: textoDaPergunta,
      resposta,
      versaoInstrucoes: meta.versaoInstrucoes,
      motor: meta.motor,
    });
  } catch (erro) {
    registrarErro("assistente-historico", erro);
  }
}

/** `estadoAnterior` é o primeiro argumento do `useActionState` e nunca é lido: o servidor não confia em estado que veio do cliente. */
export async function perguntarAoAssistente(
  _estadoAnterior: unknown,
  dados: FormData,
): Promise<ResultadoDaPergunta> {
  const sessao = await exigirSessao({ exigirConsentimento: false });
  if (!(dados instanceof FormData)) return { ok: false, erro: "pergunta-invalida" };
  const lida = perguntaDoFormulario.safeParse(dados.get("pergunta"));
  if (!lida.success) return { ok: false, erro: "pergunta-invalida" };

  try {
    const saida = await perguntarDoApp({ estudanteId: sessao.usuario.id, pergunta: lida.data });
    const resposta = esquemaDaResposta.safeParse(saida.resposta);
    if (!resposta.success) {
      registrarErro("assistente-resposta-invalida", resposta.error);
      return { ok: false, erro: "falha" };
    }
    await guardarNoHistorico(sessao.usuario.id, lida.data, resposta.data, saida.meta);
    return { ok: true, resposta: resposta.data };
  } catch (erro) {
    if (erro instanceof PerguntaInvalidaError) return { ok: false, erro: "pergunta-invalida" };
    if (erro instanceof ConsentimentoDaPlataformaPendenteError) {
      // A crise já foi decidida (e não era crise): agora vale a guarda completa, que leva à tela de aceite e não devolve. Se devolver
      // (o aceite chegou no meio), fecha por segurança: nenhuma pergunta sai nesta chamada.
      await exigirSessao();
      return { ok: false, erro: "falha" };
    }
    registrarErro(contextoDe(erro), erro);
    return { ok: false, erro: "falha" };
  }
}
