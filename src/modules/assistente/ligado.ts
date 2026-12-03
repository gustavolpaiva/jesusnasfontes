import { registrarErro } from "@/lib/registro";
import { lerConfiguracao } from "./livro-de-cota";

// Leitura do interruptor para a casca do Estudante (plano 04-24a, ASST-10, AD-15, T-04-67).
//
// Ela roda a cada requisição de todo Estudante, então não pode derrubar nem atrasar a navegação: FECHADA POR PADRÃO. Só a
// configuração que diz `ligado === true` abre; erro de banco, configuração ausente, resposta de forma estranha e leitura que
// passa de 1 s devolvem falso, e a função NUNCA lança. O registro de falha leva só contexto fixo e a classe do erro (via
// `registrarErro`), nunca o texto do erro.
//
// Só SERVIDOR: importa o livro de cota (que abre o papel do banco). Nenhum componente "use client" pode importá-lo, direta nem
// transitivamente; quem entrega o resultado à casca é o layout do Estudante, que passa só a lista de itens (dado puro).
//
// Limite conhecido: o prazo solta a casca, não cancela a consulta (o driver não aceita sinal de cancelamento aqui); a consulta
// atrasada termina sozinha e o resultado dela é descartado. Chame no máximo UMA vez por requisição.

export const PRAZO_DA_LEITURA_MS = 1000;

/** Classe do erro registrado quando a leitura passa do prazo (o nome é o que `registrarErro` grava). */
class PrazoDaLeituraEsgotado extends Error {}

type Dependencias = {
  ler: () => Promise<{ ligado: unknown }>;
  prazoMs: number;
  registrar: (contexto: string, erro: unknown) => void;
};

const ESGOTOU = Symbol("esgotou");

export function fabricarAssistenteLigado(dependencias: Dependencias): () => Promise<boolean> {
  const avisar = (contexto: string, erro: unknown): void => {
    try {
      dependencias.registrar(contexto, erro);
    } catch {
      // o registro nunca derruba a casca
    }
  };

  return async function assistenteLigado(): Promise<boolean> {
    let temporizador: ReturnType<typeof setTimeout> | undefined;
    try {
      const leitura = Promise.resolve().then(() => dependencias.ler());
      const prazo = new Promise<typeof ESGOTOU>((resolver) => {
        temporizador = setTimeout(() => resolver(ESGOTOU), dependencias.prazoMs);
      });
      const resultado = await Promise.race([leitura, prazo]);
      if (resultado === ESGOTOU) {
        avisar("assistente-ligado-prazo", new PrazoDaLeituraEsgotado());
        return false;
      }
      return (resultado as { ligado?: unknown } | null | undefined)?.ligado === true;
    } catch (erro) {
      avisar("assistente-ligado", erro);
      return false;
    } finally {
      clearTimeout(temporizador);
    }
  };
}

export const assistenteLigado = fabricarAssistenteLigado({
  ler: lerConfiguracao,
  prazoMs: PRAZO_DA_LEITURA_MS,
  registrar: registrarErro,
});
