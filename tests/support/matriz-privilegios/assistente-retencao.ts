import type { EntradaDaMatriz } from "./tipos";

// Plano 04-21a (migração 0051): a retenção de 90 dias do dado pessoal do Assistente (ASST-14, PRIV-03; AD-16). A migração NÃO cria tabela nem
// visão: só três funções `security definer` (`privado.apagar_perguntas_vencidas`, `acervo.assistente_apagar_vencidos` e
// `acervo.assistente_apagar_do_estudante`), executáveis só pelo `jnf_app`. Por isso a matriz não tem entrada nova (a lista vazia é o registro de
// que isto foi decidido, e o harness exige a exportação). O que a migração garante, e `retencao.test.ts` confere pelo catálogo:
//   - nenhum papel da aplicação (Assistente, aplicativo, carga) tem `delete` nem `truncate` em tabela `acervo.assistente_*`: o ADIADO da 0044
//     (o papel do Assistente continua sem `delete`) é cumprido pela função, não por privilégio de tabela;
//   - o Assistente e a carga não executam nenhuma das três funções.

const matriz: EntradaDaMatriz[] = [];

export default matriz;
