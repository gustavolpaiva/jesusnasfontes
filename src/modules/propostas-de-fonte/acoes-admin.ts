"use server";

import { revalidatePath } from "next/cache";
import { unstable_rethrow } from "next/navigation";
import { MENSAGENS_FICHA, redirecionaParaSegundoFator } from "@/modules/acervo/painel-fichas";
import { exigirAdmin, ROTA_SEGUNDO_FATOR } from "@/modules/identidade/sessao";
import { decidirProposta, type ResultadoDaDecisao } from "./admin-decidir";

// A Server Action do Admin que decide uma Proposta de fonte (PROP-03, PROP-04; T-05-35 a T-05-37). Uma Server Action é um endereço
// que qualquer pessoa pode chamar: a guarda é a PRIMEIRA coisa, e o banco reexige o segundo fator de novo (guarda daqui e guarda do
// banco são independentes). A sessão da decisão é a da guarda, nunca algo do corpo; o corpo é validado por `decidirProposta`
// (`lerDecisao`, estrito). O que volta ao navegador é um resultado fechado: nada do erro do banco nem do motivo digitado.

type Guarda = { ok: true; sessaoId: string } | { ok: false };

export type ResultadoDaAcaoDeDecidir =
  | ResultadoDaDecisao
  | { ok: false; motivo: "segundo-fator"; mensagem: string };

/**
 * `exigirAdmin()` é a primeira coisa. Quem não tem sessão vai à entrada e não-Admin cai na 404 (o desvio sobe). O Admin cuja sessão
 * perdeu o segundo fator NÃO é redirecionado em silêncio: a ação devolve o resultado `segundo-fator` e nenhum estado muda.
 */
async function guardar(): Promise<Guarda> {
  try {
    const sessao = await exigirAdmin();
    return { ok: true, sessaoId: sessao.sessao.id };
  } catch (erro) {
    if (redirecionaParaSegundoFator(erro, ROTA_SEGUNDO_FATOR)) return { ok: false };
    unstable_rethrow(erro);
    throw erro;
  }
}

/** O Admin aprova ou recusa a Proposta, com motivo, uma vez só. O banco decide; esta ação só guarda, entrega e traduz. */
export async function decidirPropostaAction(dados: unknown): Promise<ResultadoDaAcaoDeDecidir> {
  const guarda = await guardar();
  if (!guarda.ok)
    return { ok: false, motivo: "segundo-fator", mensagem: MENSAGENS_FICHA.segundoFatorVencido };
  const r = await decidirProposta(guarda.sessaoId, dados);
  if (r.ok) {
    revalidatePath("/admin/acervo/propostas");
    revalidatePath("/admin");
  }
  return r;
}
