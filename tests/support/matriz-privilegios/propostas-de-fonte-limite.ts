import type { EntradaDaMatriz } from "./tipos";

// Plano 05-08b (migração 0057; PROP-01; AD5-08): o limite de Propostas pendentes por Estudante. Este plano só traz funções e um gatilho em
// `privado`, FORA de `acervo`, que é o único esquema que esta matriz descreve; por isso a lista é vazia (o harness exige a exportação).
// A prova mora em `tests/integration/propostas-de-fonte/limite.test.ts` (sequencial e em corrida) e em `migracao-0057.test.ts`
// (idempotência e a autoverificação do fim da migração, sabotada).

const matriz: EntradaDaMatriz[] = [];

export default matriz;
