import type { EntradaDaMatriz } from "./tipos";

// Plano 06-06 (migração 0060; RET-03; AD6-04): o limite de retornos pendentes por Estudante. Só traz funções e um gatilho em `privado`, FORA de
// `acervo`, que é o único esquema que esta matriz descreve; por isso a lista é vazia (o harness exige a exportação). A prova mora em
// `tests/integration/retornos/limite.test.ts` (sequencial, isolamento e trava própria) e em `migracao-0060.test.ts` (idempotência e a
// autoverificação do fim da migração, sabotada).

const matriz: EntradaDaMatriz[] = [];

export default matriz;
