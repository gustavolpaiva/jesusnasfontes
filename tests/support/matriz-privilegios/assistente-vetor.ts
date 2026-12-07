import type { EntradaDaMatriz } from "./tipos";

// Plano 04-15 (migração 0047; a função `recuperar_vetor` foi redefinida pela 0054 com o filtro de vetor obsoleto, privilégios repetidos e iguais): os vetores do Acervo para a busca semântica do Assistente (ASST-01, ASST-04; D-35, D-37).
// `acervo.assistente_vetor` guarda um `halfvec(1024)` por (parágrafo, modelo). O bootstrap dá por padrão `select` ao jnf_app, DML ao jnf_carga e
// `select` ao jnf_assistente em TODA tabela nova do `acervo`; a migração revoga tudo dos três e devolve à carga só `select, insert, update`
// (nível `escrita`: o vetor velho se reescreve, nunca se apaga pelo papel; a remoção de parágrafo pela carga leva o vetor junto por cascata).
//   - app: nenhum: o Estudante nunca lê vetor;
//   - assistente: nenhum: só chega ao vetor pela função `acervo.recuperar_vetor`, `security definer`, que devolve identificadores e distância.
// Nenhum papel recebe TRUNCATE, REFERENCES, TRIGGER nem MAINTAIN.

const matriz: EntradaDaMatriz[] = [
  { tabela: "assistente_vetor", app: "nenhum", carga: "escrita", assistente: "nenhum" },
];

export default matriz;
