import pg from "pg";

// Papéis são globais ao cluster (a tabela de papéis é uma só para todos os bancos): dois arquivos de teste em paralelo que mexem no
// MESMO papel ao mesmo tempo reprovam com "tuple concurrently updated" (medido: `alter role jnf_assistente with ...` num arquivo contra
// o bootstrap de papéis de outro). A trava de aviso é POR BANCO, então a conexão que a segura tem de ser a do banco `postgres`, a mesma
// de `prepararBanco`, que serializa o bootstrap entre execuções.
export const CHAVE_DA_TRAVA_DE_PAPEIS = "jnf-bootstrap-teste";

/** Roda `fn` com a trava de papéis do cluster; solta no fim, com sucesso ou erro. */
export async function comTravaDePapeis<T>(urlDeUmBanco: string, fn: () => Promise<T>): Promise<T> {
  const trava = new pg.Client({ connectionString: new URL("/postgres", urlDeUmBanco).toString() });
  await trava.connect();
  try {
    await trava.query("select pg_advisory_lock(hashtext($1))", [CHAVE_DA_TRAVA_DE_PAPEIS]);
    return await fn();
  } finally {
    // Fechar a conexão solta a trava de sessão.
    await trava.end();
  }
}
