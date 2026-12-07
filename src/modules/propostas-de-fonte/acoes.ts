"use server";

import { revalidatePath } from "next/cache";
import { unstable_rethrow } from "next/navigation";
import { registrarErro } from "@/lib/registro";
import { exigirSessao } from "@/modules/identidade/sessao";
import { enviarProposta, type ResultadoDoEnvio } from "./enviar";

// A Server Action de envio da Proposta de fonte (PROP-01, PROP-02; AD5-05; T-05-29 a T-05-31). Uma Server Action é um endereço que
// qualquer pessoa pode chamar: `exigirSessao()` é a PRIMEIRA coisa (Estudante com consentimento; Admin com segundo fator), o dono da
// Proposta vem SEMPRE da sessão, nunca do corpo, e o corpo (objeto, sem FormData nem arquivo) é validado por `enviarProposta`.
// O que volta ao navegador é um dos cinco resultados fechados. O texto da Proposta é dado pessoal e não confiável: nunca vai a log,
// a erro nem a URL. Num arquivo `'use server'` toda exportação é uma função assíncrona.

export async function enviarPropostaAction(dados: unknown): Promise<ResultadoDoEnvio> {
  const { usuario } = await exigirSessao();
  try {
    const r = await enviarProposta(usuario.id, dados);
    if (r.ok) revalidatePath("/acervo/propostas");
    return r;
  } catch (erro) {
    // Redirecionamento e 404 do Next sobem; o resto é falha sem o texto recebido.
    unstable_rethrow(erro);
    registrarErro("proposta-acao-enviar", erro);
    return { ok: false, motivo: "falha" };
  }
}
