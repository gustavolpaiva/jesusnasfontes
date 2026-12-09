"use server";

import { revalidatePath } from "next/cache";
import { unstable_rethrow } from "next/navigation";
import { redirecionaParaSegundoFator } from "@/modules/acervo/painel-fichas";
import { exigirAdmin, ROTA_SEGUNDO_FATOR } from "@/modules/identidade/sessao";
import { alterarCadastroAberto } from "./alterar-chave";

// A Server Action que muda a chave do cadastro aberto (ABRE-02, ABRE-03; AD6-10, AD6-25; T-06-57). Uma Server Action é um endereço que
// qualquer pessoa pode chamar: `exigirAdmin()` é a PRIMEIRA coisa, e o banco reexige o segundo fator e a liberação jurídica (guarda
// daqui e guarda do banco são independentes). Esta ação NUNCA liga a chave por conta própria: só repassa o que o Admin pediu, e a
// liberação do texto jurídico não existe aqui (é do dono, fora da aplicação). O que volta ao navegador é um resultado fechado:
// nada do erro do banco nem da referência digitada.

export type ResultadoDaAcaoDaChave =
  | { ok: true; aberto: boolean }
  | {
      ok: false;
      motivo: "segundo-fator" | "texto-juridico" | "referencia" | "falha";
    };

const MIN_REFERENCIA = 3;
const MAX_REFERENCIA = 200;

/** `FormData` de chave única e valor de texto, ou objeto simples; qualquer outra forma vira `null` (recusada). */
function corpoDe(dados: unknown): Record<string, unknown> | null {
  if (dados instanceof FormData) {
    const objeto: Record<string, unknown> = {};
    for (const [chave, valor] of dados.entries()) {
      if (typeof valor !== "string" || Object.hasOwn(objeto, chave)) return null;
      objeto[chave] = valor;
    }
    return objeto;
  }
  if (dados !== null && typeof dados === "object" && !Array.isArray(dados))
    return dados as Record<string, unknown>;
  return null;
}

function lerAberto(v: unknown): boolean | null {
  if (v === true || v === "true") return true;
  if (v === false || v === "false") return false;
  return null;
}

/**
 * `exigirAdmin()` antes de tudo. Quem não tem sessão vai à entrada e não-Admin cai na 404 (o desvio sobe). O Admin cuja sessão perdeu o
 * segundo fator NÃO é redirecionado em silêncio: a ação devolve `segundo-fator` e a chave não muda.
 */
export async function alterarChave(dados: unknown): Promise<ResultadoDaAcaoDaChave> {
  let sessaoId: string;
  try {
    sessaoId = (await exigirAdmin()).sessao.id;
  } catch (erro) {
    if (redirecionaParaSegundoFator(erro, ROTA_SEGUNDO_FATOR))
      return { ok: false, motivo: "segundo-fator" };
    unstable_rethrow(erro);
    throw erro;
  }
  const corpo = corpoDe(dados);
  const aberto = corpo ? lerAberto(corpo.aberto) : null;
  if (corpo === null || aberto === null) return { ok: false, motivo: "falha" };
  const referencia = corpo.referencia ?? null;
  if (referencia !== null && typeof referencia !== "string")
    return { ok: false, motivo: "referencia" };
  // Ligar exige a referência (3 a 200 caracteres); desligar aceita nenhuma (AD6-25). O banco confere de novo; aqui só se evita a ida.
  if (aberto) {
    const n = Array.from((referencia ?? "").trim()).length;
    if (n < MIN_REFERENCIA || n > MAX_REFERENCIA) return { ok: false, motivo: "referencia" };
  }
  const r = await alterarCadastroAberto(sessaoId, aberto, referencia);
  if ("ok" in r) {
    revalidatePath("/admin/cadastro-aberto");
    return { ok: true, aberto };
  }
  switch (r.erro) {
    case "sem_segundo_fator":
      return { ok: false, motivo: "segundo-fator" };
    case "texto_juridico_nao_liberado":
      return { ok: false, motivo: "texto-juridico" };
    case "referencia_invalida":
      return { ok: false, motivo: "referencia" };
    default:
      return { ok: false, motivo: "falha" };
  }
}
