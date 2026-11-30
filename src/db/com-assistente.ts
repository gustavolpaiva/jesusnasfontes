import { attachDatabasePool } from "@vercel/functions";
import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import { registrarErro } from "@/lib/registro";
import { conferirAmbiente } from "./ambiente";
import type { obterDb } from "./cliente";
import type { Tx } from "./com-estudante";
import { urlDoPapel } from "./url";

// Porta do papel `jnf_assistente` (plano 03-57, D-26, D-30): o único caminho do código para as tabelas `acervo.assistente_*`
// de escrita (livro de uso, slots, recusas). O papel não alcança `privado`, `admin`, `auth` nem `mapa_*`; aqui só se abre a
// transação.
//
// A transação é de LEITURA E ESCRITA em READ COMMITTED, de propósito: a contagem atômica (`insert ... on conflict do update ...
// where`) e a trava `for update skip locked` dependem de a segunda transação reler a linha que a primeira confirmou. Em
// REPEATABLE READ o Postgres devolveria erro de serialização em vez de recontar.
//
// O ambiente é conferido antes de abrir a transação (o par ambiente × banco é o mesmo de `comAcervo`). A senha
// (`JNF_ASSISTENTE_PASSWORD`) é lida por NOME, só em `urlDoPapel`, e só na primeira consulta: importar este módulo não exige
// variável alguma. O nome da variável entra em erro; o valor nunca.

type Db = ReturnType<typeof obterDb>;

export type { Tx };

// Fábrica da porta: os testes a montam sobre um pool de tamanho escolhido (a corrida usa 20 conexões).
export function fabricarComAssistente(
  banco: () => Pick<Db, "transaction">,
  conferir: () => Promise<unknown> = conferirAmbiente,
) {
  return async function comAssistente<T>(fn: (tx: Tx) => Promise<T>): Promise<T> {
    await conferir();
    return banco().transaction(fn, { accessMode: "read write", isolationLevel: "read committed" });
  };
}

// O cliente do papel nasce na primeira consulta. `max` pequeno: o agrupador do Neon faz o resto.
let compartilhado: Db | undefined;

function obterDbDoAssistente(): Db {
  if (compartilhado) return compartilhado;
  const pool = new pg.Pool({
    connectionString: urlDoPapel("assistente", { agrupada: true }),
    max: 5,
  });
  // Erro de conexão ociosa não pode derrubar o processo nem ir ao registro com texto livre.
  pool.on("error", (erro) => registrarErro("pool-assistente", erro));
  if (process.env.VERCEL) attachDatabasePool(pool);
  // Sem logger: o log do Drizzle imprimiria parâmetros. A sanitização de erro de banco é a de `cliente.ts`, que é carregado
  // por `ambiente.ts` e age no protótipo do Drizzle, valendo para este cliente também.
  compartilhado = drizzle(pool);
  return compartilhado;
}

export const comAssistente = fabricarComAssistente(obterDbDoAssistente);
