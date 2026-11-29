import type { EntradaDaMatriz } from "./tipos";

// Plano 03-02 (migração 0039): os nós do Mapa e o registro de carga. O bootstrap dá por padrão `select` ao
// jnf_app, DML ao jnf_carga e `select` ao jnf_assistente em toda tabela nova do `acervo`; a migração revoga o que
// aqui está como `nenhum` ou `colunas` (D-33, D-35). A coordenada do Lugar fica guardada e nunca lida pelo aplicativo (D-08).

const lida = { app: "leitura", carga: "dml", assistente: "nenhum" } as const;

const matriz: EntradaDaMatriz[] = [
  { tabela: "mapa_pessoa", ...lida },
  {
    tabela: "mapa_lugar",
    app: "colunas",
    carga: "dml",
    assistente: "nenhum",
    colunasDoApp: {
      lidas: ["id", "nome_en", "nome_pt", "tem_forma_consagrada"],
      negadas: ["latitude", "longitude"],
    },
  },
  { tabela: "mapa_evento", ...lida },
  { tabela: "mapa_evento_versiculo", ...lida },
  { tabela: "mapa_tema", ...lida },
  { tabela: "mapa_pericope", ...lida },
  { tabela: "mapa_pericope_trecho", ...lida },
  // O registro de carga é da carga: o aplicativo nem o lê (T-03-05).
  { tabela: "mapa_carga_registro", app: "nenhum", carga: "dml", assistente: "nenhum" },
];

export default matriz;
