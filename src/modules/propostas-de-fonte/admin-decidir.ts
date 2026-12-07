import { sql } from "drizzle-orm";
import { comAdmin } from "@/db/com-admin";
import { registrarErro } from "@/lib/registro";
import { lerDecisao } from "./campos";

// O ato de decidir uma Proposta de fonte (PROP-03, PROP-04; AD5-02, AD5-03, AD5-06). A garantia está no banco
// (`admin.decidir_proposta_de_fonte`, migração 0056): ela reexige o Admin com segundo fator, grava a decisão uma vez só e, na
// aprovação, o rascunho da tarefa de ficha. Esta camada valida o corpo (`lerDecisao`), chama essa função, a ÚNICA porta, e
// traduz o código do erro num resultado fechado. NÃO há diretiva de Server Action aqui de propósito: o que o navegador pode
// chamar é `acoes-admin.ts`, depois de provar o Admin pela sessão.
//
// O motivo digitado e o texto da Proposta são dado não confiável e pessoal: nunca em log, erro, URL nem retorno. Este módulo
// nunca lê `message` de erro; só o código (SQLSTATE).

export type ResultadoDaDecisao =
  | { ok: true; decisao: "aprovada" | "recusada"; tarefaId: string | null }
  | {
      ok: false;
      motivo: "segundo-fator" | "invalida" | "ja-decidida" | "inexistente" | "falha";
    };

type MotivoDeRecusa = Extract<ResultadoDaDecisao, { ok: false }>["motivo"];

const CODIGO = /^[A-Za-z0-9_]{1,32}$/;

/** Primeiro código (SQLSTATE) legível no erro ou na cadeia de causas; nunca lê `message`. */
function codigoDe(erro: unknown): string | undefined {
  let atual: unknown = erro;
  for (let i = 0; i < 5 && atual !== null && typeof atual === "object"; i++) {
    const c = (atual as { code?: unknown }).code;
    if (typeof c === "string" && CODIGO.test(c)) return c;
    atual = (atual as { cause?: unknown }).cause;
  }
  return undefined;
}

/** Traduz o SQLSTATE da função de decisão. Pura; nunca lança; código desconhecido é `falha`. */
export function traduzirErroDeDecisao(erro: unknown): MotivoDeRecusa {
  try {
    switch (codigoDe(erro)) {
      case "42501":
        return "segundo-fator";
      case "22023":
        return "invalida";
      case "40001":
        return "ja-decidida";
      case "P0002":
      case "23503":
        return "inexistente";
      default:
        return "falha";
    }
  } catch {
    return "falha";
  }
}

/** `porta` é injetável para os testes provarem que a entrada inválida não chega ao banco. */
export async function decidirProposta(
  sessaoId: string,
  bruto: unknown,
  { porta = comAdmin }: { porta?: typeof comAdmin } = {},
): Promise<ResultadoDaDecisao> {
  const lido = lerDecisao(bruto);
  if (!lido.ok) return { ok: false, motivo: "invalida" };
  const { propostaId, decisao, motivo } = lido.valor;
  try {
    const tarefaId = await porta(sessaoId, async (tx) => {
      const r = await tx.execute(
        sql`select admin.decidir_proposta_de_fonte(${sessaoId}::uuid, ${propostaId}::uuid, ${decisao}, ${motivo}) as tarefa`,
      );
      const linha = r.rows[0] as { tarefa: string | null } | undefined;
      return linha?.tarefa ?? null;
    });
    return { ok: true, decisao, tarefaId: decisao === "aprovada" ? tarefaId : null };
  } catch (erro) {
    const recusa = traduzirErroDeDecisao(erro);
    if (recusa === "falha") registrarErro("proposta-decidir", erro);
    return { ok: false, motivo: recusa };
  }
}
