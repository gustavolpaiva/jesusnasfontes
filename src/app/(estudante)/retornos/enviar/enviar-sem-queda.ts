import { ehSinalDeNavegacao } from "@/app/(admin)/admin/convites/mensagens";
import type { enviarRetornoAcao, ValoresDoRetorno } from "@/modules/retornos/acoes";

// Envio do Retorno no cliente (06-47, revisao cruzada da fatia telas-retorno). A Server Action trata no servidor tudo o que ela mesma
// pode recusar; o que ela não vê é a falha de TRANSPORTE (rede que cai, 503): a promessa rejeita dentro de `useActionState`, a rejeição
// sobe à fronteira de erro e o formulário desmonta com o texto da pessoa. Aqui a falha vira o MESMO estado de erro `falha` do servidor,
// com o que foi digitado de volta; redirecionamento e "não encontrado" do Next seguem subindo.

type Acao = typeof enviarRetornoAcao;

const CHAVES = ["tipo", "alvo", "texto", "referencia"] as const;

function valoresDe(dados: Parameters<Acao>[1]): ValoresDoRetorno {
  const v = (k: (typeof CHAVES)[number]) => {
    const x = dados.get(k);
    return typeof x === "string" ? x : "";
  };
  return { tipo: v("tipo"), alvo: v("alvo"), texto: v("texto"), referencia: v("referencia") };
}

export function semQuedaDeTransporte(acao: Acao): Acao {
  return async (estado, dados) => {
    try {
      return await acao(estado, dados);
    } catch (erro) {
      if (ehSinalDeNavegacao(erro)) throw erro;
      return { situacao: "erro", motivo: "falha", valores: valoresDe(dados) };
    }
  };
}
