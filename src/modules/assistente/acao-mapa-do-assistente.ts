"use server";

import { registrarErro } from "@/lib/registro";
import { exigirSessao } from "@/modules/identidade/sessao";
import { type EntornoDoNo, entornoDoNo } from "@/modules/mapa/consultas";

// Server Action que dá ao Assistente o Mapa ao lado da resposta (plano 04-13a, TRACER 3 de 3, ASST-05; T-04-30). A Citação traz o slug de uma
// Fonte; esta ação devolve o entorno dessa Fonte (as Passagens ligadas, por evangelho) pela MESMA consulta que a tela do Mapa usa
// (`entornoDoNo`, leitura pela política de linha do Estudante): o Assistente não abre caminho novo ao banco.
//
// Quem decide o quê: a sessão é a PRIMEIRA instrução (sem sessão a falha sobe e nada é validado nem consultado); o slug é validado por expressão
// FECHADA antes de qualquer consulta (um slug fora do formato nunca chega ao banco, então a ação não serve para sondar o Acervo com texto
// arbitrário); o tipo do nó é fixo (`fonte`), nunca vem do chamador. Slug inexistente, inválido ou falha de leitura devolvem `null` (a falha
// registra só o contexto e a classe, nunca o texto do erro): quem chama mostra a resposta sem o Mapa e não distingue os três casos.
// Num arquivo `'use server'` toda função exportada é uma ação: este arquivo exporta uma só.

const SLUG_DA_FONTE = /^[a-z0-9-]{1,80}$/;

export async function lerMapaDaFonte(slug: string): Promise<EntornoDoNo | null> {
  await exigirSessao();
  if (typeof slug !== "string" || !SLUG_DA_FONTE.test(slug)) return null;
  try {
    return await entornoDoNo({ tipo: "fonte", id: slug, ate: 0 });
  } catch (erro) {
    registrarErro("assistente-mapa-da-fonte", erro);
    return null;
  }
}
