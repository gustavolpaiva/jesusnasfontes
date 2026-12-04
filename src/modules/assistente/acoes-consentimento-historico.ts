"use server";

import { registrarErro } from "@/lib/registro";
import { exigirSessao } from "@/modules/identidade/sessao";
import { registrarConsentimento } from "./consentimento-assistente";
import { apagarHistorico } from "./historico";
import { VERSAO_DO_CONSENTIMENTO } from "./texto-de-consentimento";

// As duas Server Actions das telas do dado pessoal do Assistente (plano 04-27; ASST-14, ASST-15; T-04-75, T-04-76): aceitar o aviso e
// apagar o próprio histórico. Num arquivo `'use server'` toda função exportada é uma ação: este exporta só estas duas.
//
// Quem decide o quê (T-04-75): o id do Estudante vem SÓ da sessão (`exigirSessao`, a primeira instrução, antes de ler o formulário). Nenhuma
// ação lê id, e-mail ou filtro do formulário; do aceite lê-se UM campo, a `versao` do texto que a tela mostrou. Por baixo, a RLS do banco
// (`comEstudante`) repete a trava: mesmo uma chamada com id errado só alcançaria linhas do dono da sessão.
//
// Aceitar (T-04-76): só vale para a versão ATUAL do texto (`VERSAO_DO_CONSENTIMENTO`). Se a tela mostrou o texto de ontem e o servidor já
// tem outro, nada é gravado e a tela manda reler. A versão e o HASH do texto exato são gravados pelo módulo de consentimento, lidos aqui
// do servidor e nunca do navegador. A guarda da sessão é a COMPLETA: o aviso da plataforma vem antes do aceite do Assistente.
//
// Apagar: autentica sem exigir o aviso da plataforma, como apagar a conta (decisão do dono, 20/11/2026 — quem ainda não aceitou a versão
// atual também apaga o que é seu). Apaga o que o Estudante da sessão guardou (inclusive linhas já vencidas) e devolve a contagem; NÃO
// devolve a cota do dia (o livro de uso é outro).
//
// Falhas viram retorno de texto fixo; `registrarErro` só com contexto e classe (um erro do banco pode carregar a pergunta no DETAIL).

export type ResultadoDoAceite = { ok: true } | { ok: false; erro: "aviso-mudou" | "falha" };
export type ResultadoDeApagar = { ok: true; apagadas: number } | { ok: false; erro: "servidor" };

/** Aceita o aviso do Assistente. Lê do formulário só a `versao`; recusa qualquer versão que não seja a atual. */
export async function aceitarConsentimentoDoAssistente(
  dados: FormData,
): Promise<ResultadoDoAceite> {
  const sessao = await exigirSessao();
  if (!(dados instanceof FormData)) return { ok: false, erro: "falha" };
  const versao = dados.get("versao");
  if (typeof versao !== "string" || versao !== VERSAO_DO_CONSENTIMENTO) {
    return { ok: false, erro: "aviso-mudou" };
  }
  try {
    await registrarConsentimento(sessao.usuario.id);
  } catch (erro) {
    registrarErro("assistente-consentimento-aceitar", erro);
    return { ok: false, erro: "falha" };
  }
  return { ok: true };
}

/** Apaga TODO o histórico do Estudante da sessão. Sem argumento: não há id para forjar. */
export async function apagarHistoricoDoAssistente(): Promise<ResultadoDeApagar> {
  const sessao = await exigirSessao({ exigirConsentimento: false });
  try {
    return { ok: true, apagadas: await apagarHistorico(sessao.usuario.id) };
  } catch (erro) {
    registrarErro("assistente-historico-apagar", erro);
    return { ok: false, erro: "servidor" };
  }
}
