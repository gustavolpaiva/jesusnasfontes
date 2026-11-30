import type { EntradaDaMatriz } from "./tipos";

// Plano 03-05 (migração 0042): a Ligação do Mapa, com origem e estado de revisão (D-06, D-16, D-17, D-33). O bootstrap dá por padrão
// `select` ao jnf_app, DML ao jnf_carga e `select` ao jnf_assistente em toda tabela nova do `acervo`; a migração revoga o do Assistente
// (nada do Mapa antes do portão da Fase 4, D-35). O aplicativo só lê, e o que lê é filtrado por política de linha (o Estudante vê
// `exibir and estado_revisao <> 'removida'`; o Admin com segundo fator vê tudo). A escrita do estado de revisão é só da função do
// plano 03-06, nunca do aplicativo (T-03-09). A carga tem DML e nunca TRUNCATE, REFERENCES, TRIGGER nem MAINTAIN.
//
// A visão `acervo.mapa_ligacao_fonte` não entra aqui: o harness compara TABELAS (`relkind` r e p), e a visão tem o seu teste de
// concessões em tests/integration/mapa/ligacao-fonte-visao.test.ts.

const matriz: EntradaDaMatriz[] = [
  { tabela: "mapa_ligacao", app: "leitura", carga: "dml", assistente: "nenhum" },
];

export default matriz;
