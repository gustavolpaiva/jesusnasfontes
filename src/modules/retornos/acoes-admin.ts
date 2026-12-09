"use server";

import { revalidatePath } from "next/cache";
import { unstable_rethrow } from "next/navigation";
import { MENSAGENS_FICHA, redirecionaParaSegundoFator } from "@/modules/acervo/painel-fichas";
import { exigirAdmin, ROTA_SEGUNDO_FATOR } from "@/modules/identidade/sessao";
import { decidirRetorno, type ResultadoDaDecisaoDeRetorno } from "./admin-decidir";

// A Server Action do Admin que decide um Retorno (RET-05; T-06-20). Uma Server Action é um endereço que qualquer pessoa pode
// chamar: a guarda é a PRIMEIRA coisa, e o banco reexige o segundo fator de novo (guarda daqui e guarda do banco são
// independentes). A sessão da decisão é a da guarda, nunca algo do corpo; o corpo é validado por `decidirRetorno`
// (`lerDecisaoDeRetorno`, estrito). O que volta ao navegador é um resultado fechado: nada do erro do banco nem do motivo digitado.

type Guarda = { ok: true; sessaoId: string } | { ok: false };

export type ResultadoDaAcaoDeDecidirRetorno =
  | ResultadoDaDecisaoDeRetorno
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

/**
 * Do `FormData` ao objeto simples: só valor de texto e chave única. Arquivo ou chave repetida viram `null`, que o módulo
 * recusa como inválido; chave a mais passa e o módulo a recusa também.
 */
function corpoDe(dados: unknown): unknown {
  if (!(dados instanceof FormData)) return dados;
  const objeto: Record<string, string> = {};
  for (const [chave, valor] of dados.entries()) {
    if (typeof valor !== "string" || Object.hasOwn(objeto, chave)) return null;
    objeto[chave] = valor;
  }
  return objeto;
}

/** O Admin acata ou recusa o Retorno, com motivo, uma vez só. O banco decide; esta ação só guarda, entrega e traduz. */
export async function decidirRetornoAcao(
  retornoId: unknown,
  dados: unknown,
): Promise<ResultadoDaAcaoDeDecidirRetorno> {
  const guarda = await guardar();
  if (!guarda.ok)
    return { ok: false, motivo: "segundo-fator", mensagem: MENSAGENS_FICHA.segundoFatorVencido };
  const r = await decidirRetorno(guarda.sessaoId, retornoId, corpoDe(dados));
  if (r.ok) revalidatePath("/admin/retornos");
  return r;
}
