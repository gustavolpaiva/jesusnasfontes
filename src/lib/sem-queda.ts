import { ehSinalDeNavegacao } from "@/app/(admin)/admin/convites/mensagens";

// ATENÇÃO: só para formulário que exige JavaScript (diálogo, painel, `onSubmit` com `preventDefault`: consentimento, apagar conta). NÃO use em
// formulário público que a pessoa pode enviar antes da hidratação ou sem JavaScript (/entrar, /cadastro, segundo fator): o envolto é um fecho de
// cliente, e o navegador deixa de enviar a referência da Server Action no POST nativo (e2e `formulario-sem-hidratar`, plano 02-24). Para esses
// vale `LimiteDeQueda` (`src/components/formulario/limite-de-queda.tsx`, plano 06-51), que mantém a ação como a própria Server Action.
//
// Falha de TRANSPORTE de uma Server Action chamada por `useActionState` (06-47.2, CLASSE da revisão cruzada do diff inteiro). A ação trata no
// servidor tudo o que ela mesma pode recusar; o que ela não vê é a rede que cai ou o 503: a promessa rejeita dentro de `useActionState`, a
// rejeição sobe à fronteira de erro e o formulário desmonta com o que a pessoa digitou. Aqui a rejeição vira o MESMO estado de falha que o
// servidor já devolve, montado por `aoFalhar` (que recebe o estado anterior e os dados enviados, para devolver o texto digitado). O erro em
// si nunca é lido nem registrado: pode carregar o que a pessoa escreveu. Redirecionamento e "não encontrado" do Next seguem subindo.

export function semQueda<E, R = E>(
  acao: (anterior: E, dados: FormData) => Promise<R>,
  aoFalhar: (anterior: E, dados: FormData) => R,
): (anterior: E, dados: FormData) => Promise<R> {
  return async (anterior, dados) => {
    try {
      return await acao(anterior, dados);
    } catch (erro) {
      if (ehSinalDeNavegacao(erro)) throw erro;
      return aoFalhar(anterior, dados);
    }
  };
}

/** O campo de texto do formulário, ou vazio quando falta ou não é texto (arquivo). */
export function textoDe(dados: FormData, campo: string): string {
  const x = dados.get(campo);
  return typeof x === "string" ? x : "";
}
