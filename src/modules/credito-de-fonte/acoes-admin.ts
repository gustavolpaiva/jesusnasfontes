"use server";

import { revalidatePath } from "next/cache";
import { unstable_rethrow } from "next/navigation";
import { registrarErro } from "@/lib/registro";
import { MENSAGENS_FICHA, redirecionaParaSegundoFator } from "@/modules/acervo/painel-fichas";
import { exigirAdmin, ROTA_SEGUNDO_FATOR } from "@/modules/identidade/sessao";
import { ligarTarefaAFicha, type ResultadoDaLigacao, zerarCreditoPedido } from "./credito";

// As Server Actions do ADMIN sobre o crédito (migração 0065). A guarda (`exigirAdmin`) é a PRIMEIRA coisa e o banco reexige o segundo fator
// (guarda daqui e guarda do banco são independentes). A sessão vem da guarda, nunca do corpo, que é só identificadores validados por forma.
// O que volta ao navegador é um resultado fechado: nada do erro do banco nem do nome do crédito. Molde: `propostas-de-fonte/acoes-admin.ts`.

export type ResultadoDaAcaoDoAdmin =
  | { ok: true }
  | { ok: false; motivo: "invalida" | "falha" | "segundo-fator"; mensagem?: string };

type Guarda = { ok: true; sessaoId: string } | { ok: false };

async function guardarAdmin(): Promise<Guarda> {
  try {
    const sessao = await exigirAdmin();
    return { ok: true, sessaoId: sessao.sessao.id };
  } catch (erro) {
    if (redirecionaParaSegundoFator(erro, ROTA_SEGUNDO_FATOR)) return { ok: false };
    unstable_rethrow(erro);
    throw erro;
  }
}

/** O Admin remove só o crédito pedido de uma Proposta (nome inadequado), sem recusar a Fonte. */
export async function zerarCreditoAction(propostaId: unknown): Promise<ResultadoDaAcaoDoAdmin> {
  const guarda = await guardarAdmin();
  if (!guarda.ok) {
    return { ok: false, motivo: "segundo-fator", mensagem: MENSAGENS_FICHA.segundoFatorVencido };
  }
  try {
    const r = await zerarCreditoPedido(guarda.sessaoId, propostaId);
    if (!r.ok) return { ok: false, motivo: "invalida" };
    revalidatePath("/admin/acervo/propostas");
    return { ok: true };
  } catch (erro) {
    unstable_rethrow(erro);
    registrarErro("credito-zerar", erro);
    return { ok: false, motivo: "falha" };
  }
}

/** O Admin liga a tarefa de ficha (de uma Proposta aprovada) à ficha publicada. O banco reexige o segundo fator. */
export async function ligarTarefaAction(
  tarefaId: unknown,
  fonteId: unknown,
  slug: unknown,
): Promise<ResultadoDaLigacao | { ok: false; motivo: "segundo-fator"; mensagem: string }> {
  const guarda = await guardarAdmin();
  if (!guarda.ok) {
    return { ok: false, motivo: "segundo-fator", mensagem: MENSAGENS_FICHA.segundoFatorVencido };
  }
  try {
    const r = await ligarTarefaAFicha(guarda.sessaoId, tarefaId, fonteId);
    if (r.ok) {
      if (typeof slug === "string" && /^[a-z0-9][a-z0-9-]{0,200}$/.test(slug)) {
        revalidatePath(`/admin/acervo/fichas/${slug}`);
        revalidatePath(`/acervo/${slug}`);
      }
    } else if (r.motivo === "falha") {
      registrarErro("credito-ligar", new Error("falha ao ligar a tarefa"));
    }
    return r;
  } catch (erro) {
    unstable_rethrow(erro);
    registrarErro("credito-ligar", erro);
    return { ok: false, motivo: "falha" };
  }
}
