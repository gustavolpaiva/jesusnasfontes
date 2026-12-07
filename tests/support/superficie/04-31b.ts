import type { EntradaDeSuperficie } from "./carregar";

// O painel do Admin do Assistente (plano 04-31b; ASST-10, ASST-13, ASST-15; AD-01, AD-02). `texto` é o número FIXO de linhas que contêm a palavra
// "Assistente" (conferido por contagem, em src/app e src/components). A entrada da administração (`admin/page.tsx`) só lê o estado para mostrar
// "Ligado" ou "Desligado" e o rótulo da área; as ações (ligar e desligar) moram em `src/modules/assistente/acoes-admin.ts` (dentro do módulo).
const entradas: EntradaDeSuperficie[] = [
  {
    arquivo: "src/app/(admin)/admin/assistente/page.tsx",
    razao:
      "o painel do Admin: lê o estado e as pendências (04-31a), o limite do provedor e a página de perguntas dos Estudantes pela porta do Admin com segundo fator; só lê (GET nunca liga); o único parâmetro da URL é o cursor de data, nunca texto de pergunta",
    texto: 5,
  },
  {
    arquivo: "src/app/(admin)/admin/page.tsx",
    razao:
      'a entrada da administração: o rótulo da área e a meta "Ligado"/"Desligado" a partir do estado do painel; leitura que falha deixa a linha sem meta',
    texto: 3,
  },
  {
    arquivo: "src/components/assistente/painel-do-admin.tsx",
    razao:
      "o estado, as pendências e o controle de ligar e desligar: chama as duas Server Actions sem argumento algum (o servidor decide o valor e o triplete); recebe só dado já lido e serializável; importa o estado do módulo só como tipo",
    texto: 8,
  },
  {
    arquivo: "src/components/assistente/perguntas-do-admin.tsx",
    razao:
      "a lista das perguntas e respostas dos Estudantes já lidas e validadas pela porta do Admin; só texto React escapado, identificador curto da pessoa e nada na URL",
  },
];

export default entradas;
