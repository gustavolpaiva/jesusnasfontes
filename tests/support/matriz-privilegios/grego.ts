import type { EntradaDaMatriz } from "./tipos";

// Plano 03-04 (migração 0041): o grego nos bastidores, as falas e o dicionário palavra→lema (D-10, D-11, D-12). O bootstrap dá por
// padrão `select` ao jnf_app, DML ao jnf_carga e `select` ao jnf_assistente em toda tabela nova do `acervo`; a migração revoga o do
// Assistente (D-33, D-35: nada do Mapa antes do portão da Fase 4). O aplicativo só lê; a carga tem DML e nunca TRUNCATE, REFERENCES,
// TRIGGER nem MAINTAIN. Nenhuma tabela daqui guarda coordenada nem data, então não há concessão por coluna.

const lida = { app: "leitura", carga: "dml", assistente: "nenhum" } as const;

const matriz: EntradaDaMatriz[] = [
  { tabela: "mapa_lema", ...lida },
  { tabela: "mapa_versiculo_lema", ...lida },
  { tabela: "mapa_fala", ...lida },
  { tabela: "mapa_dicionario", ...lida },
  { tabela: "mapa_grego_ausente", ...lida },
];

export default matriz;
