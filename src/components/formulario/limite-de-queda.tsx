"use client";

import { Component, type ReactNode, useRef } from "react";
import { ehSinalDeNavegacao } from "@/app/(admin)/admin/convites/mensagens";

// Queda de rede em formulário PÚBLICO (06-51). A Server Action que cai por transporte (rede, 503) rejeita dentro de `useActionState`; a rejeição
// sobe à fronteira de erro e o formulário desmonta com o que a pessoa digitou. O conserto anterior (06-47.2, `semQueda`) embrulhava a ação num
// fecho de cliente, e o `<form action>` deixava de carregar a referência da Server Action: o envio ANTES da hidratação ou sem JavaScript quebrava
// (e2e `formulario-sem-hidratar`, plano 02-24). Aqui a ação continua sendo a própria Server Action no `<form action>`; este limite local pega a
// rejeição, que é só um sinal de que o transporte caiu, e remonta o formulário com os valores que a pessoa tinha enviado.
//
// O valor de cada campo é lido no `submit` (captura, antes de a ação sair), de todos os formulários dentro do limite, e fica num ref: nada
// vai ao estado do React nem a log. O erro em si nunca é lido nem registrado (pode carregar o texto da pessoa); só se olha o `digest` para
// separar o sinal de navegação do Next (redirecionamento, não encontrado), que sempre sobe.

/** O que a pessoa tinha enviado quando a conexão caiu: o formulário (`data-queda`) e o texto de cada campo, por formulário. */
export type Queda = {
  quem: string | null;
  campos: Record<string, Record<string, string>>;
};

/** O texto que o campo `campo` do formulário `formulario` tinha no envio que caiu, ou vazio. */
export function valorDe(queda: Queda | null, formulario: string, campo: string): string {
  return queda?.campos[formulario]?.[campo] ?? "";
}

type Props = {
  /** Recebe `null` na montagem normal e a `Queda` quando o formulário é remontado depois da rejeição. */
  children: (queda: Queda | null) => ReactNode;
  lerQueda: () => Queda | null;
};
type Estado = { caiu: boolean; sinal: unknown };

export class LimiteBase extends Component<Props, Estado> {
  state: Estado = { caiu: false, sinal: null };

  static getDerivedStateFromError(erro: unknown): Estado {
    return { caiu: true, sinal: ehSinalDeNavegacao(erro) ? erro : null };
  }

  render(): ReactNode {
    // Redirecionamento e "não encontrado" do Next não são queda: sobem à fronteira de cima.
    if (this.state.sinal) throw this.state.sinal;
    return this.props.children(this.state.caiu ? this.props.lerQueda() : null);
  }
}

// `display: contents` não cria caixa: o conteúdo do limite continua filho direto do layout que o envolve.
const SEM_CAIXA = { display: "contents" } as const;

export function LimiteDeQueda({ children }: { children: Props["children"] }) {
  const ultima = useRef<Queda | null>(null);
  return (
    <div
      style={SEM_CAIXA}
      onSubmitCapture={(evento) => {
        const alvo = evento.target;
        if (!(alvo instanceof HTMLFormElement)) return;
        const campos: Queda["campos"] = {};
        evento.currentTarget.querySelectorAll("form").forEach((formulario, i) => {
          const valores: Record<string, string> = {};
          for (const [nome, valor] of new FormData(formulario)) {
            if (typeof valor === "string") valores[nome] = valor;
          }
          campos[formulario.dataset.queda ?? String(i)] = valores;
        });
        ultima.current = { quem: alvo.dataset.queda ?? null, campos };
      }}
    >
      <LimiteBase lerQueda={() => ultima.current}>{children}</LimiteBase>
    </div>
  );
}
