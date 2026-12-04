import { sql } from "drizzle-orm";
import type { Tx } from "@/db/com-estudante";

// A porta de toda escrita do Assistente que carrega o id de uma conta (correção pós-Codex dos planos 04-21a, 04-21b e 04-22; ASST-14,
// PRIV-03). O livro de uso e de recusa (`acervo.assistente_*`) não tem chave estrangeira para a conta (0044), então uma pergunta que
// pausou antes de gravar podia, depois de a conta ser removida, RECRIAR a linha de uso (rastro de quem já apagou a conta) ou recusar com
// o UUID apagado. A regra, por classe: toda escrita por conta, no começo da PRÓPRIA transação, chama `exigirConta`, que
//   1. toma a MESMA trava da remoção (a de progresso do Estudante: `jnf-progresso:<id>`, a que `removerConta` pede primeiro) e a mantém até
//      o fim da transação de quem escreve: a remoção espera esta escrita terminar (e depois leva a linha junto, na limpeza do livro) e uma
//      escrita que chega depois da remoção enxerga a conta já apagada;
//   2. confere que a conta existe e recusa se não existe.
// O erro é tipado e de texto fixo: nunca carrega o id nem a pergunta. As duas tabelas do livro que guardam o id (uso por Estudante e
// recusa) ainda têm um gatilho no banco que chama a mesma função (migração 0053), para que um caminho novo que esqueça esta chamada não
// consiga criar linha órfã; esta função é o caminho normal e o que dá o erro tipado.

export const CODIGO_CONTA_INEXISTENTE = "JN404";

export class ErroDeContaInexistente extends Error {
  constructor() {
    super("conta inexistente");
    this.name = "ErroDeContaInexistente";
  }
}

/** O SQLSTATE do erro (já saneado pela camada de banco), olhando a cadeia de causas; nunca lê mensagem. */
function codigoDe(erro: unknown): string | undefined {
  let atual: unknown = erro;
  for (let i = 0; i < 5 && atual && typeof atual === "object"; i++) {
    const codigo = (atual as { code?: unknown }).code;
    if (typeof codigo === "string") return codigo;
    atual = (atual as { cause?: unknown }).cause;
  }
  return undefined;
}

/** Vale para a falha da conferência vinda do banco (ou do gatilho): é a conta que não existe, não uma falha qualquer. */
export function ehContaInexistente(erro: unknown): boolean {
  return erro instanceof ErroDeContaInexistente || codigoDe(erro) === CODIGO_CONTA_INEXISTENTE;
}

/**
 * Trava a conta (a mesma trava da remoção) até o fim da transação e recusa, com `ErroDeContaInexistente`, se ela não existe. Tem de ser a
 * PRIMEIRA coisa da transação de quem escreve por id de conta. Qualquer outra falha do banco sobe como veio (já saneada pela camada de banco).
 */
export async function exigirConta(tx: Pick<Tx, "execute">, estudanteId: string): Promise<void> {
  try {
    await tx.execute(sql`select acervo.assistente_exigir_conta(${estudanteId}::uuid)`);
  } catch (erro) {
    if (codigoDe(erro) === CODIGO_CONTA_INEXISTENTE) throw new ErroDeContaInexistente();
    throw erro;
  }
}
