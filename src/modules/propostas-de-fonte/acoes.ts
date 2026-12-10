"use server";

import { revalidatePath } from "next/cache";
import { unstable_rethrow } from "next/navigation";
import { CAMPO_DA_ARMADILHA, CAMPO_DA_FICHA, conferirHumano, emitirFicha } from "@/lib/humano";
import { registrarErro } from "@/lib/registro";
import { exigirSessao } from "@/modules/identidade/sessao";
import { enviarProposta, type ResultadoDoEnvio } from "./enviar";

// A Server Action de envio da Proposta de fonte (PROP-01, PROP-02; AD5-05; T-05-29 a T-05-31). Uma Server Action é um endereço que
// qualquer pessoa pode chamar: `exigirSessao()` é a PRIMEIRA coisa (Estudante com consentimento; Admin com segundo fator), o dono da
// Proposta vem SEMPRE da sessão, nunca do corpo, e o corpo (objeto, sem FormData nem arquivo) é validado por `enviarProposta`.
// O que volta ao navegador é um dos cinco resultados fechados. O texto da Proposta é dado pessoal e não confiável: nunca vai a log,
// a erro nem a URL. Num arquivo `'use server'` toda exportação é uma função assíncrona.

/** Separa do objeto os dois campos da verificação de humano (`humano.ts`); o resto segue ao módulo, que é estrito quanto às chaves. */
function separarHumano(dados: unknown): {
  humano: { armadilha: unknown; ficha: unknown };
  resto: unknown;
} {
  if (dados === null || typeof dados !== "object" || Array.isArray(dados)) {
    return { humano: { armadilha: undefined, ficha: undefined }, resto: dados };
  }
  const {
    [CAMPO_DA_ARMADILHA]: armadilha,
    [CAMPO_DA_FICHA]: ficha,
    ...resto
  } = dados as Record<string, unknown>;
  return { humano: { armadilha, ficha }, resto };
}

export async function enviarPropostaAction(dados: unknown): Promise<ResultadoDoEnvio> {
  const { usuario } = await exigirSessao();
  // Verificação de humano: armadilha vazia e ficha de tempo assinada. Recusa genérica, sem dizer qual teste falhou; nada é gravado.
  const { humano, resto } = separarHumano(dados);
  if (!conferirHumano(humano, "proposta").ok)
    return { ok: false, motivo: "humano", fichaNova: emitirFicha("proposta") };
  try {
    const r = await enviarProposta(usuario.id, resto);
    if (r.ok) revalidatePath("/acervo/propostas");
    return r;
  } catch (erro) {
    // Redirecionamento e 404 do Next sobem; o resto é falha sem o texto recebido.
    unstable_rethrow(erro);
    registrarErro("proposta-acao-enviar", erro);
    return { ok: false, motivo: "falha" };
  }
}
