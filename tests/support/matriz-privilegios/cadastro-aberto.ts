import type { EntradaDaMatriz } from "./tipos";

// Plano 06-25 (migração 0061): `admin.cadastro_aberto_config`, `admin.cadastro_aberto_historico` e as funções `admin.cadastro_aberto` e
// `admin.alterar_cadastro_aberto` (ABRE-01, ABRE-02, ABRE-03; AD6-09, AD6-10, AD6-11).
// Tudo mora em `admin`, FORA de `acervo`, que é o único esquema que esta matriz descreve; por isso a lista é vazia (o harness exige a exportação).
// A prova mora em `tests/integration/cadastro-aberto/chave.test.ts` (a chave, caso a caso, e os privilégios por papel) e em `migracao-0061.test.ts`
// (idempotência e a autoverificação sabotada).

const matriz: EntradaDaMatriz[] = [];

export default matriz;
