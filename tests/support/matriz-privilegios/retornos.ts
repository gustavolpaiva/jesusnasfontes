import type { EntradaDaMatriz } from "./tipos";

// Plano 06-04 (migração 0058): o Retorno do Estudante (RET-01, RET-02, RET-04, RET-06, RET-08; AD6-01, AD6-08).
// A tabela mora em `privado`, FORA de `acervo`, que é o único esquema que esta matriz descreve; por isso a lista é vazia (o harness
// exige a exportação). A prova de privilégio mora em `tests/integration/retornos/armazenamento.test.ts` (papel por papel, com controle
// positivo e a guarda permanente de que nenhuma tabela de `privado` ou `admin` aparece com privilégio para o Assistente ou a carga) e em
// `migracao-0058.test.ts` (a autoverificação do fim da migração, sabotada).

const matriz: EntradaDaMatriz[] = [];

export default matriz;
