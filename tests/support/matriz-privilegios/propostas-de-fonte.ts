import type { EntradaDaMatriz } from "./tipos";

// Plano 05-06 (migração 0055): a Proposta de fonte, a decisão e a tarefa de ficha (PROP-01, PROP-03, PROP-04; AD5-01, AD5-02, AD5-03, AD5-13).
// As três tabelas moram em `privado` e `admin`, FORA de `acervo`, que é o único esquema que esta matriz descreve; por isso a lista é vazia (o harness
// exige a exportação). A prova de privilégio mora em `tests/integration/propostas-de-fonte/armazenamento.test.ts` (papel por papel, com controle
// positivo e a guarda permanente de que nenhuma tabela de `privado` ou `admin` aparece com privilégio para o Assistente ou a carga) e em
// `migracao-0055.test.ts` (a autoverificação do fim da migração, sabotada).

const matriz: EntradaDaMatriz[] = [];

export default matriz;
