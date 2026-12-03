"use server";

import { z } from "zod";
import { registrarErro } from "@/lib/registro";
import { exigirSessao } from "@/modules/identidade/sessao";
import { esquemaDaResposta, type RespostaDoAssistente } from "./contrato";
import { LIMITE_DE_CARACTERES_LIDOS } from "./crise";
import { ErroDoAssistente, PerguntaInvalidaError } from "./orquestrador";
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
// O tamanho de 1 a 2.000 caracteres é decidido pelo orquestrador DEPOIS da crise (plano 04-11: uma pergunta longa que declara risco
// recebe a ajuda, não um erro de formulário). A ação só limita o que entra ao que a crise lê (`LIMITE_DE_CARACTERES_LIDOS`), o que
// também poda um corpo gigante antes do pipeline.

export type ResultadoDaPergunta =
  | { ok: true; resposta: RespostaDoAssistente }
  | { ok: false; erro: "pergunta-invalida" | "falha" };

const perguntaDoFormulario = z
  .string()
  .transform((texto) => texto.slice(0, LIMITE_DE_CARACTERES_LIDOS));

const ETAPAS = new Set(["recuperacao", "mensagens", "roteador", "validacao", "inesperada"]);

/** Contexto do registro: fixo, ou com a etapa do erro do orquestrador (conjunto fechado, nunca texto livre). */
function contextoDe(erro: unknown): string {
  if (erro instanceof ErroDoAssistente && ETAPAS.has(erro.etapa)) {
    return `assistente-perguntar-${erro.etapa}`;
  }
  return "assistente-perguntar";
}

/** `estadoAnterior` é o primeiro argumento do `useActionState` e nunca é lido: o servidor não confia em estado que veio do cliente. */
export async function perguntarAoAssistente(
  _estadoAnterior: unknown,
  dados: FormData,
): Promise<ResultadoDaPergunta> {
  const sessao = await exigirSessao();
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
    return { ok: true, resposta: resposta.data };
  } catch (erro) {
    if (erro instanceof PerguntaInvalidaError) return { ok: false, erro: "pergunta-invalida" };
    registrarErro(contextoDe(erro), erro);
    return { ok: false, erro: "falha" };
  }
}
