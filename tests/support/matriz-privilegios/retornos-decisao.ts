import type { EntradaDaMatriz } from "./tipos";

// Plano 06-05 (migração 0059): a função `admin.decidir_retorno` e a tabela `admin.decisao_de_retorno` (RET-05, RET-06, RET-08; AD6-01, AD6-03).
// Tudo mora em `admin` e `privado`, FORA de `acervo`, que é o único esquema que esta matriz descreve; por isso a lista é vazia (o harness
// exige a exportação). A prova mora em `tests/integration/retornos/decisao.test.ts` (a função, caso a caso) e em `migracao-0059.test.ts`
// (idempotência e a autoverificação sabotada).

const matriz: EntradaDaMatriz[] = [];

export default matriz;
