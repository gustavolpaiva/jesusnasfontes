"use server";

import { revalidatePath } from "next/cache";
import { unstable_rethrow } from "next/navigation";
import { redirecionaParaSegundoFator } from "@/modules/acervo/painel-fichas";
import { exigirAdmin, ROTA_SEGUNDO_FATOR } from "@/modules/identidade/sessao";
import { moderarCadastro } from "./moderar";

// A Server Action que decide um cadastro aberto (ABRE-05; AD6-19, AD6-27; T-06-70). Uma Server Action é um endereço que qualquer pessoa
// pode chamar: `exigirAdmin()` é a PRIMEIRA coisa, e o banco reexige o segundo fator em `admin.moderar_cadastro` (guarda daqui e guarda
// do banco são independentes). O e-mail nunca vem do navegador: só o id do convite, e `moderarCadastro` o resolve no servidor. O que
// volta ao navegador é um resultado fechado: nada do erro do banco, do motivo digitado nem do endereço. A decisão é só o que a tela
// pediu: a ação nunca decide por conta própria.

export type ResultadoDaDecisaoDeCadastro =
  | { ok: true; decisao: "aprovada" | "recusada" }
  | {
      ok: false;
      motivo:
        | "segundo-fator"
        | "ja-decidido"
        | "inexistente"
        | "papel-invalido"
        | "motivo"
        | "falha";
    };

/** O estado anterior do `useActionState`: a primeira chamada não tem resultado. */
export type EstadoDaDecisaoDeCadastro = ResultadoDaDecisaoDeCadastro | null;

/**
 * `exigirAdmin()` antes de tudo. Quem não tem sessão vai à entrada e não-Admin cai na 404 (o desvio sobe). O Admin cuja sessão perdeu o
 * segundo fator NÃO é redirecionado em silêncio: a ação devolve `segundo-fator` e nada muda.
 */
export async function decidirCadastro(
  _anterior: EstadoDaDecisaoDeCadastro,
  dados: FormData,
): Promise<ResultadoDaDecisaoDeCadastro> {
  let sessaoId: string;
  try {
    sessaoId = (await exigirAdmin()).sessao.id;
  } catch (erro) {
    if (redirecionaParaSegundoFator(erro, ROTA_SEGUNDO_FATOR))
      return { ok: false, motivo: "segundo-fator" };
    unstable_rethrow(erro);
    throw erro;
  }
  if (!(dados instanceof FormData)) return { ok: false, motivo: "falha" };
  const id = dados.get("id");
  const bruta = dados.get("decisao");
  const motivo = dados.get("motivo");
  // Valor que não é texto, ou chave repetida, nunca chega ao banco.
  if (typeof id !== "string" || typeof bruta !== "string" || typeof motivo !== "string")
    return { ok: false, motivo: "falha" };
  if (dados.getAll("id").length !== 1 || dados.getAll("decisao").length !== 1)
    return { ok: false, motivo: "falha" };
  if (bruta !== "aprovar" && bruta !== "recusar") return { ok: false, motivo: "falha" };
  const decisao = bruta === "aprovar" ? "aprovada" : "recusada";

  const r = await moderarCadastro(sessaoId, id, decisao, motivo);
  if ("ok" in r) {
    revalidatePath("/admin/cadastros");
    return { ok: true, decisao };
  }
  switch (r.erro) {
    case "sem_segundo_fator":
      return { ok: false, motivo: "segundo-fator" };
    case "ja_moderado":
      return { ok: false, motivo: "ja-decidido" };
    case "inexistente":
      return { ok: false, motivo: "inexistente" };
    case "papel_invalido":
      return { ok: false, motivo: "papel-invalido" };
    case "motivo_invalido":
      return { ok: false, motivo: "motivo" };
    default:
      return { ok: false, motivo: "falha" };
  }
}
