import { ehSinalDeNavegacao } from "@/app/(admin)/admin/convites/mensagens";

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
