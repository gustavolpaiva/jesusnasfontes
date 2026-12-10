"use server";

import { headers } from "next/headers";
import { notFound } from "next/navigation";
import { conferirHumanoDoFormulario, emitirFicha } from "@/lib/humano";
import { registrarErro } from "@/lib/registro";
import { cadastrar } from "./cadastrar";
import { lerEmailDoCadastro } from "./campos";
import { cadastroAberto } from "./chave";

// A ÚNICA ação pública nova do cadastro aberto (ABRE-01, ABRE-04, ABRE-06; AD6-24, AD6-38). Pública porque quem pede conta ainda não tem
// sessão. O que a protege: (1) a chave, lida AQUI e antes de qualquer `try`: fechada ou ilegível, `notFound()` sem gravar nada (a mesma
// 404 da página; o gatilho 0063 recusa de novo); (2) os limites por rede e por e-mail dentro de `cadastrar`; (3) resposta ÚNICA: qualquer
// caso (e-mail novo, já cadastrado, recusado, teto, fila cheia) devolve o mesmo estado `enviado`, sem eco do e-mail (UI-SPEC, Tela 4).
// Os únicos estados que variam são a forma do que a pessoa digitou e a falha de infraestrutura, a mesma para qualquer causa.

export type EstadoDoCadastro =
  | {
      etapa: "email";
      emailDigitado: string;
      erro?: "vazio" | "malformado" | "falha" | "humano";
      fichaNova?: string;
    }
  | { etapa: "enviado" };

export async function pedirCadastro(
  _anterior: EstadoDoCadastro,
  formData: FormData,
): Promise<EstadoDoCadastro> {
  // Fora de `try`: `notFound()` lança, e um `catch` o engoliria (AD6-38).
  if (!(await cadastroAberto())) notFound();

  const bruto = formData.get("email");
  const digitado = typeof bruto === "string" ? bruto.trim() : "";
  // Verificação de humano (armadilha e ficha de tempo, `humano.ts`): logo depois da chave; recusa genérica, o e-mail digitado fica.
  if (!conferirHumanoDoFormulario(formData, "cadastro").ok) {
    return {
      etapa: "email",
      emailDigitado: digitado,
      erro: "humano",
      fichaNova: emitirFicha("cadastro"),
    };
  }
  const lido = lerEmailDoCadastro(bruto);
  if (!lido.ok) return { etapa: "email", emailDigitado: digitado, erro: lido.erro };
  try {
    await cadastrar(lido.email, await headers());
  } catch (erro) {
    registrarErro("pedir-cadastro", erro);
    return { etapa: "email", emailDigitado: digitado, erro: "falha" };
  }
  return { etapa: "enviado" };
}
