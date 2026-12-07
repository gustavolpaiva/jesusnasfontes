import type { EntradaDaMatriz } from "./tipos";

// Plano 05-08a (migração 0056): a função `admin.decidir_proposta_de_fonte` (PROP-03, PROP-04; AD5-02, AD5-03).
// Este plano só traz uma função, e as tabelas dela moram em `privado` e `admin`, FORA de `acervo` (o único esquema que esta matriz descreve);
// por isso a lista é vazia (o harness exige a exportação). A prova mora em `tests/integration/propostas-de-fonte/decisao.test.ts` (a função,
// caso a caso) e em `migracao-0056.test.ts` (idempotência e a autoverificação sabotada).

const matriz: EntradaDaMatriz[] = [];

export default matriz;
