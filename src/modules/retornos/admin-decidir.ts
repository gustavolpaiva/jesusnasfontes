import { sql } from "drizzle-orm";
import { comAdmin } from "@/db/com-admin";
import { registrarErro } from "@/lib/registro";
import { lerDecisaoDeRetorno } from "./campos";

// O ato de decidir um Retorno (RET-05; AD6-03). A garantia está no banco (`admin.decidir_retorno`, migração 0059): ela reexige o
// Admin com segundo fator e grava a decisão uma vez só. Esta camada valida o corpo (`lerDecisaoDeRetorno`) e o id, chama essa
// função, a ÚNICA porta, e traduz o código do erro num resultado fechado. NÃO há diretiva de Server Action aqui de propósito: o
// que o navegador pode chamar é `acoes-admin.ts`, depois de provar o Admin pela sessão.
//
// O motivo digitado e o texto do retorno são dado não confiável e pessoal: nunca em log, erro, URL nem retorno. Este módulo
// nunca lê `message` de erro; só o código (SQLSTATE).

export type ResultadoDaDecisaoDeRetorno =
  | { ok: true; decisao: "acatado" | "recusado" }
  | {
      ok: false;
      motivo: "segundo-fator" | "invalido" | "ja-decidido" | "inexistente" | "falha";
    };

type MotivoDeRecusa = Extract<ResultadoDaDecisaoDeRetorno, { ok: false }>["motivo"];

const CODIGO = /^[A-Za-z0-9_]{1,32}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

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
export function traduzirErroDeDecisaoDeRetorno(erro: unknown): MotivoDeRecusa {
  try {
    switch (codigoDe(erro)) {
      case "42501":
        return "segundo-fator";
      case "22023":
        return "invalido";
      case "40001":
        return "ja-decidido";
      case "P0002":
        return "inexistente";
      default:
        return "falha";
    }
  } catch {
    return "falha";
  }
}

/** `porta` é injetável para os testes provarem que a entrada inválida não chega ao banco. */
export async function decidirRetorno(
  sessaoId: string,
  retornoId: unknown,
  bruto: unknown,
  { porta = comAdmin }: { porta?: typeof comAdmin } = {},
): Promise<ResultadoDaDecisaoDeRetorno> {
  if (typeof retornoId !== "string" || !UUID.test(retornoId)) {
    return { ok: false, motivo: "invalido" };
  }
  const lido = lerDecisaoDeRetorno(bruto);
  if (!lido.ok) return { ok: false, motivo: "invalido" };
  const { decisao, motivo } = lido.valor;
  const id = retornoId.toLowerCase();
  try {
    await porta(sessaoId, async (tx) => {
      await tx.execute(
        sql`select admin.decidir_retorno(${sessaoId}::uuid, ${id}::uuid, ${decisao}, ${motivo})`,
      );
    });
    return { ok: true, decisao };
  } catch (erro) {
    const recusa = traduzirErroDeDecisaoDeRetorno(erro);
    if (recusa === "falha") registrarErro("retorno-decidir", erro);
    return { ok: false, motivo: recusa };
  }
}
