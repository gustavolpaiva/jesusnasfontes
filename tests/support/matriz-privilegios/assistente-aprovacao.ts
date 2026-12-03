import type { EntradaDaMatriz } from "./tipos";

// Plano 04-23a (migração 0050): as aprovações do gabarito que o portão do banco confere antes de LIGAR o Assistente (ASST-13; AD-07).
// `acervo.assistente_aprovacao` guarda só identificadores, hashes e contagens (nenhum texto de pergunta). O bootstrap dá por padrão `select`
// ao jnf_app, DML ao jnf_carga e `select` ao jnf_assistente em TODA tabela nova do `acervo`; a migração revoga tudo dos três, e a tabela
// só é escrita pela função `acervo.assistente_registrar_aprovacao` (security definer, executável só pela carga) e só é lida pela função do
// interruptor (security definer, executável só pelo aplicativo). Nenhum papel da aplicação a toca direto:
//   - app: nenhum (o servidor informa o triplete e o banco confere; o servidor não lê nem escreve aprovação);
//   - carga: nenhum direto (registra pela função, que valida o formato e nunca altera a primeira aprovação do triplete);
//   - assistente: nenhum (o Assistente em execução não decide se pode ligar).
// Nenhum papel recebe TRUNCATE, REFERENCES, TRIGGER nem MAINTAIN.

const matriz: EntradaDaMatriz[] = [
  { tabela: "assistente_aprovacao", app: "nenhum", carga: "nenhum", assistente: "nenhum" },
];

export default matriz;
