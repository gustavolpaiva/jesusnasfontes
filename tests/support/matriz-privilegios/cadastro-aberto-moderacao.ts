import type { EntradaDaMatriz } from "./tipos";

// Plano 06-26 (migração 0062): origem e moderação em `admin.convite` e `admin.moderar_cadastro` (ABRE-04, ABRE-05, ABRE-08, ABRE-09; AD6-26, AD6-40).
// Tudo mora em `admin`, FORA de `acervo`, que é o único esquema que esta matriz descreve; por isso a lista é vazia (o harness exige a exportação).
// A prova mora em `tests/integration/cadastro-aberto/moderacao-banco.test.ts` (transições, função e privilégios por papel) e em
// `migracao-0062.test.ts` (idempotência e a autoverificação sabotada).

const matriz: EntradaDaMatriz[] = [];

export default matriz;
