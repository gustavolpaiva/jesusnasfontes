// Tipos da matriz de privilégios das tabelas do Mapa (fase 03). Cada arquivo irmão `*.ts` desta pasta exporta
// `default: EntradaDaMatriz[]`; o harness (tests/integration/mapa/privilegios.test.ts) lê todos. Um arquivo por plano de
// migração, para planos da mesma onda estenderem a matriz sem editar o mesmo arquivo.

/**
 * O que um papel pode fazer numa tabela.
 * - `nenhum`: nenhum privilégio, nem em coluna.
 * - `leitura`: só `select`, na tabela inteira.
 * - `dml`: `select`, `insert`, `update` e `delete` (nunca `truncate`).
 * - `escrita`: `select`, `insert` e `update`, sem `delete` nem `truncate` (livros que só acumulam, como o do uso do Assistente).
 * - `colunas`: sem privilégio na tabela; só `select` nas colunas de `lidas` (as de `negadas` ficam fechadas).
 */
export type Nivel = "nenhum" | "leitura" | "escrita" | "dml" | "colunas";

export type ColunasDoApp = { lidas: readonly string[]; negadas: readonly string[] };

export type EntradaDaMatriz = {
  /** Nome da tabela, sem o esquema (`acervo`). */
  tabela: string;
  app: Nivel;
  carga: Nivel;
  assistente: Nivel;
  /** Obrigatório quando `app` é `colunas`: toda coluna da tabela precisa estar em `lidas` ou em `negadas`. */
  colunasDoApp?: ColunasDoApp;
};
