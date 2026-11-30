import type { EntradaDaMatriz } from "./tipos";

// Plano 03-56 (migração 0044): o livro de uso, de cota e do disjuntor do Assistente (D-26, base de ASST-09 e ASST-10), sem esquema novo
// (D-33: `acervo`, prefixo `assistente_`). O bootstrap dá por padrão `select` ao jnf_app, DML ao jnf_carga e `select` ao jnf_assistente em toda
// tabela nova do `acervo`; a migração revoga o do aplicativo e o da carga (nenhum privilégio nestas tabelas) e deixa ao Assistente só o necessário:
//   - configuração e provedor são LIDOS pelo Assistente e mudam só pelas funções do interruptor (e pelo dono do banco);
//   - as demais acumulam uso: `select, insert, update`, nunca `delete` (a limpeza das janelas é da retenção da Fase 4, PRIV-03).
// Nenhum papel recebe TRUNCATE, REFERENCES, TRIGGER nem MAINTAIN.

const leituraDoAssistente = ["assistente_configuracao", "assistente_provedor"] as const;
const escritaDoAssistente = [
  "assistente_provedor_estado",
  "assistente_uso_janela",
  "assistente_uso_estudante_dia",
  "assistente_slot",
  "assistente_recusa",
] as const;

const matriz: EntradaDaMatriz[] = [
  ...leituraDoAssistente.map(
    (tabela): EntradaDaMatriz => ({
      tabela,
      app: "nenhum",
      carga: "nenhum",
      assistente: "leitura",
    }),
  ),
  ...escritaDoAssistente.map(
    (tabela): EntradaDaMatriz => ({
      tabela,
      app: "nenhum",
      carga: "nenhum",
      assistente: "escrita",
    }),
  ),
];

export default matriz;
