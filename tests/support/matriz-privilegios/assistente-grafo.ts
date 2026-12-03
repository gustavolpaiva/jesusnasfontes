import type { EntradaDaMatriz } from "./tipos";

// Plano 04-17 (migração 0049): a recuperação do Assistente por grafo (ASST-01, ASST-05; AD-10, D-35). A migração NÃO cria tabela nem visão: só
// a função `acervo.recuperar_por_grafo`, `security definer`, que sobe da Passagem aos Estudos, às Afirmações com aprovação válida, às Citações de
// parágrafo e à Fonte publicada e integral, e devolve só identificadores. Por isso a matriz não tem entrada nova (a lista vazia é o registro de que
// isto foi decidido, e o harness exige a exportação). O que a migração garante, e o teste de `grafo-funcao.test.ts` confere pelo catálogo:
//   - o Assistente continua sem NENHUM privilégio em `conteudo` (nem uso do esquema) e em `acervo.mapa_*`: a função é a única porta;
//   - execute só do dono e do jnf_assistente; o aplicativo e a carga levam 42501.

const matriz: EntradaDaMatriz[] = [];

export default matriz;
