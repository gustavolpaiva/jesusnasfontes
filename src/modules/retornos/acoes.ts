"use server";

import { revalidatePath } from "next/cache";
import { unstable_rethrow } from "next/navigation";
import {
  CAMPO_DA_ARMADILHA,
  CAMPO_DA_FICHA,
  conferirHumanoDoFormulario,
  emitirFicha,
} from "@/lib/humano";
import { registrarErro } from "@/lib/registro";
import { exigirSessao } from "@/modules/identidade/sessao";
import type { Problema } from "./campos";
import { tituloSeAbre } from "./disponibilidade";
import { enviarRetorno } from "./enviar";
import { CAMPO_DA_MARCA, lerMarca, tokenDaMarca } from "./marca";

// A Server Action de envio do Retorno do Estudante (RET-01; AD6-04; T-06-23, T-06-24). Uma Server Action é um endereço que qualquer
// pessoa pode chamar: `exigirSessao()` é a PRIMEIRA coisa (antes de ler o `FormData`), o dono do Retorno vem SEMPRE da sessão, e o corpo
// vira um objeto ESTRITO de textos (arquivo, chave repetida ou chave a mais recusam sem chamar `enviarRetorno`). O texto é dado pessoal
// e pode revelar crença: nunca vai a log, a URL nem a `redirect`. Ele só volta ao navegador, no estado, quando o envio FALHOU, para a
// pessoa não perder o que escreveu. Num arquivo `'use server'` toda exportação de valor é uma função assíncrona (tipos são apagados).

export type ValoresDoRetorno = {
  tipo: string;
  alvo: string;
  texto: string;
  referencia: string;
};

export type EstadoDoRetorno =
  | { situacao: "inicial" }
  | { situacao: "ok"; id: string }
  | {
      situacao: "erro";
      motivo: "invalido" | "limite" | "limite-do-dia" | "repetido" | "falha" | "humano";
      campo?: string;
      problema?: Problema;
      valores?: ValoresDoRetorno;
      /** Só na recusa `humano`: uma ficha de tempo NOVA, para o reenvio não repetir a vencida. */
      fichaNova?: string;
    };

const CHAVES = ["tipo", "alvo", "texto", "referencia"] as const;

/** Do `FormData` ao objeto de textos: só valor de texto e chave única; o resto é `null` (o módulo recusa). */
function corpoDe(dados: unknown): Record<string, string> | null {
  if (!(dados instanceof FormData)) return null;
  const objeto: Record<string, string> = {};
  for (const [chave, valor] of dados.entries()) {
    // O React acrescenta chaves `$ACTION_*` ao formulário de uma ação; não são campos da pessoa.
    if (chave.startsWith("$ACTION_")) continue;
    // Os dois campos da verificação de humano (`humano.ts`) não são da pessoa: conferidos à parte, não entram no corpo.
    if (chave === CAMPO_DA_ARMADILHA || chave === CAMPO_DA_FICHA) continue;
    if (typeof valor !== "string" || Object.hasOwn(objeto, chave)) return null;
    objeto[chave] = valor;
  }
  return objeto;
}

/**
 * A marca de conteúdo ("Informar um erro") chega num campo `marca` ESCONDIDO, emitido pelo servidor. Aqui ela é conferida DE NOVO pela
 * mesma porta de `marca.ts`: token válido vira a `referencia`; token adulterado é ignorado (referência vazia), nunca texto livre nem link.
 * Se a pessoa também mandou uma `referencia`, a dela vale e a marca é descartada. O campo `marca` nunca segue adiante no corpo.
 * A marca só vale se o `alvo` enviado BATE com o tipo dela (passagem, ficha, mapa); se não bater (a pessoa trocou o alvo, com ou sem
 * JavaScript), é descartada e o retorno segue com o alvo escolhido, sem referência: classificação e conteúdo nunca ficam incoerentes.
 */
async function aplicarMarca(corpo: Record<string, string>): Promise<void> {
  const bruto = corpo[CAMPO_DA_MARCA];
  delete corpo[CAMPO_DA_MARCA];
  if (bruto === undefined || corpo.referencia !== undefined) return;
  const marca = lerMarca(bruto);
  if (!marca || marca.alvo !== corpo.alvo) return;
  // Só vale se a rota que ela gera abre de verdade (teto de versículos, texto, ficha publicada, nó visível): `disponibilidade.ts`.
  if ((await tituloSeAbre(marca)) === null) return;
  corpo.referencia = tokenDaMarca(marca);
}

function valoresDe(corpo: Record<string, string>): ValoresDoRetorno {
  const v = (k: (typeof CHAVES)[number]) => corpo[k] ?? "";
  return { tipo: v("tipo"), alvo: v("alvo"), texto: v("texto"), referencia: v("referencia") };
}

export async function enviarRetornoAcao(
  _estado: EstadoDoRetorno,
  dados: FormData,
): Promise<EstadoDoRetorno> {
  const { usuario } = await exigirSessao();
  const corpo = corpoDe(dados);
  // Verificação de humano: armadilha vazia e ficha de tempo assinada. Recusa genérica; o texto digitado volta, como em todo erro.
  if (!(dados instanceof FormData) || !conferirHumanoDoFormulario(dados, "retorno").ok) {
    return {
      situacao: "erro",
      motivo: "humano",
      fichaNova: emitirFicha("retorno"),
      ...(corpo ? { valores: valoresDe(corpo) } : {}),
    };
  }
  if (corpo === null) {
    return { situacao: "erro", motivo: "invalido", campo: "forma", problema: "forma" };
  }
  // Depois da verificação de humano: robô não faz o servidor ler conteúdo.
  await aplicarMarca(corpo);
  const valores = valoresDe(corpo);
  try {
    if (Object.keys(corpo).some((k) => !(CHAVES as readonly string[]).includes(k))) {
      return { situacao: "erro", motivo: "invalido", campo: "forma", problema: "forma", valores };
    }
    const r = await enviarRetorno(usuario.id, corpo);
    if (r.ok) {
      revalidatePath("/retornos");
      return { situacao: "ok", id: r.id };
    }
    if (r.motivo === "invalido") {
      return {
        situacao: "erro",
        motivo: "invalido",
        campo: r.campo,
        problema: r.problema,
        valores,
      };
    }
    return { situacao: "erro", motivo: r.motivo, valores };
  } catch (erro) {
    // Redirecionamento e 404 do Next sobem; o resto é falha sem o texto recebido no registro.
    unstable_rethrow(erro);
    registrarErro("retorno-acao-enviar", erro);
    return { situacao: "erro", motivo: "falha", valores };
  }
}
