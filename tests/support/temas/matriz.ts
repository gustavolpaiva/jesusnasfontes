import type { EntradaDaMatriz } from "../matriz-privilegios/tipos";

// Fase 07 (migração 0067): as cinco tabelas do Tema, no esquema `conteudo`. O aplicativo só lê, a carga tem DML (nunca truncate,
// references nem trigger) e o Assistente não tem nada (nem uso do esquema).
//
// Fica fora de `tests/support/matriz-privilegios/` de propósito: o teste do Mapa lê todo arquivo daquela pasta e presume o esquema
// `acervo`; estas tabelas são do esquema `conteudo` e têm teste próprio.

const lida = { app: "leitura", carga: "dml", assistente: "nenhum" } as const;

export const matrizDoTema: EntradaDaMatriz[] = [
  { tabela: "tema", ...lida },
  { tabela: "tema_estudo", ...lida },
  { tabela: "tema_termo", ...lida },
  { tabela: "nota", ...lida },
  { tabela: "nota_citacao", ...lida },
];
