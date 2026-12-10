"use client";

import { useActionState } from "react";
import { LimiteDeQueda, type Queda, valorDe } from "@/components/formulario/limite-de-queda";
import { ativarSegundoFator, type ResultadoSegundoFator } from "@/modules/identidade/segundo-fator";
import { Cadastro } from "./cadastro";
import { CodigosRecuperacao } from "./codigos-recuperacao";
import { Verificacao } from "./verificacao";

const INICIAL: ResultadoSegundoFator = {};

export type Modo = "cadastro" | "verificacao" | "verificado";

// O estado da ativação mora aqui, no topo, para continuar vivo depois do recarregamento que a ação
// provoca (a sessão passa a verificada e a página muda de modo, mas esta árvore é a mesma).
type Props = {
  modo: Modo;
  material: { uri: string; chave: string } | null;
  /** Caminho já validado no servidor (lista fechada); `null` = a administração. */
  retorno?: string | null;
};

// A conexão que cai na ativação (06-51) remonta o fluxo com o código digitado e o `falha` do servidor; a ação do `<form>` segue sendo a própria
// Server Action, para o envio antes da hidratação continuar valendo. A verificação tem o limite dela, por dentro.
export function FluxoSegundoFator(props: Props) {
  return <LimiteDeQueda>{(queda) => <Fluxo {...props} queda={queda} />}</LimiteDeQueda>;
}

function Fluxo({ modo, material, retorno = null, queda }: Props & { queda: Queda | null }) {
  const [ativacao, ativar, ativando] = useActionState(
    ativarSegundoFator,
    queda ? ({ resultado: "falha" } as ResultadoSegundoFator) : INICIAL,
  );
  if (ativacao.codigos) return <CodigosRecuperacao codigos={ativacao.codigos} />;
  if (modo === "cadastro") {
    return (
      <Cadastro
        material={material}
        estado={ativacao}
        acao={ativar}
        pendente={ativando}
        codigoInicial={valorDe(queda, "ativar", "codigo")}
      />
    );
  }
  if (modo === "verificacao") return <Verificacao retorno={retorno} />;
  return (
    <div className="coluna-leitura flex flex-col gap-4">
      <h1 className="text-display">Segundo fator</h1>
      <p className="text-leitura">Você já confirmou o segundo fator nesta sessão.</p>
      <a href={retorno ?? "/admin"} className="text-ui min-h-11 self-start underline">
        {retorno ? "Voltar à ficha" : "Ir para a administração"}
      </a>
    </div>
  );
}
