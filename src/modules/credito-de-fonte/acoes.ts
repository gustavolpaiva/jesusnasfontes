"use server";

import { revalidatePath } from "next/cache";
import { unstable_rethrow } from "next/navigation";
import { registrarErro } from "@/lib/registro";
import { exigirSessao } from "@/modules/identidade/sessao";
import { retirarMeuCredito } from "./credito";

// A Server Action do ESTUDANTE sobre o crédito (migração 0065): retirar o crédito de uma das PRÓPRIAS Propostas. Uma Server Action é um
// endereço que qualquer pessoa pode chamar: `exigirSessao()` é a PRIMEIRA coisa, o dono vem SEMPRE da sessão e o corpo é só um
// identificador, validado por forma antes do banco. Nada do nome do crédito vai a log, a erro nem ao navegador. As ações do Admin ficam em
// `acoes-admin.ts`. Num arquivo `'use server'` toda exportação é uma função assíncrona.

export type ResultadoDaAcaoDeCredito = { ok: true } | { ok: false; motivo: "invalida" | "falha" };

/** O Estudante retira o crédito de uma das PRÓPRIAS Propostas (a Proposta passa a ser anônima). */
export async function retirarCreditoAction(propostaId: unknown): Promise<ResultadoDaAcaoDeCredito> {
  const { usuario } = await exigirSessao();
  try {
    const r = await retirarMeuCredito(usuario.id, propostaId);
    if (!r.ok) return { ok: false, motivo: "invalida" };
    revalidatePath("/conta");
    return { ok: true };
  } catch (erro) {
    unstable_rethrow(erro);
    registrarErro("credito-retirar", erro);
    return { ok: false, motivo: "falha" };
  }
}

/** O estado do formulário de retirar: vazio = nada a dizer (feito ou ainda não enviado); `erro` = o nome AINDA está publicado. */
export type EstadoDaRetirada = { erro?: "falha" | "invalida" };

/**
 * A mesma retirada, como ação de `<form>` para `useActionState` (funciona sem JavaScript: o botão é um envio nativo e a página volta já
 * sem o crédito). O identificador vem do campo `propostaId`; o dono é sempre o da sessão. A falha NUNCA é engolida: o estado devolvido
 * leva `erro` e a tela o mostra, porque o nome continua publicado até a retirada dar certo.
 */
export async function retirarCreditoDoFormulario(
  _anterior: EstadoDaRetirada,
  formData: FormData,
): Promise<EstadoDaRetirada> {
  const r = await retirarCreditoAction(formData.get("propostaId"));
  return r.ok ? {} : { erro: r.motivo };
}
