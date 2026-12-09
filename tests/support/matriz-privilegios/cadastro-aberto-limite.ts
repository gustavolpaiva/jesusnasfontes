import type { EntradaDaMatriz } from "./tipos";

// Plano 06-28 (migração 0063): o gatilho `admin.limite_do_cadastro_aberto` em `admin.convite` (ABRE-01, ABRE-07; AD6-23, AD6-24).
// Tudo mora em `admin`, FORA de `acervo`, que é o único esquema que esta matriz descreve; por isso a lista é vazia (o harness exige a exportação).
// A prova mora em `tests/integration/cadastro-aberto/limite-banco.test.ts` (recusas, tetos e corrida) e em `migracao-0063.test.ts`
// (idempotência e a autoverificação sabotada).

const matriz: EntradaDaMatriz[] = [];

export default matriz;
