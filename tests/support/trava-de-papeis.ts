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

/**
 * Sabotagem de pertinência de papel (`grant <papel> to <papel>`): a pertinência é GLOBAL ao cluster e uma migração de OUTRO banco
 * (rodando em paralelo) a enxerga enquanto ela existe e reprova com 42501. Por isso a sabotagem roda numa transação que NUNCA confirma,
 * sob a trava de papéis, e a transação volta no fim (o papel não muda para ninguém). Devolve o erro de `consulta`, ou undefined se passou.
 */
export async function comPapelSabotado(
  urlDoBanco: string,
  sabotagem: string,
  consulta: string,
): Promise<{ code?: string; message?: string } | undefined> {
  return comTravaDePapeis(urlDoBanco, async () => {
    const c = new pg.Client({ connectionString: urlDoBanco });
    await c.connect();
    try {
      await c.query("begin");
      await c.query(sabotagem);
      return await c.query(consulta).then(
        () => undefined,
        (e: unknown) => e as { code?: string; message?: string },
      );
    } finally {
      await c.query("rollback").catch(() => {});
      await c.end();
    }
  });
}
