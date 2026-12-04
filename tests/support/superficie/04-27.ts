import type { EntradaDeSuperficie } from "./carregar";

// As telas do dado pessoal do Assistente (plano 04-27; ASST-14, ASST-15): o aviso antes da primeira pergunta e o histórico apagável. A rota
// `/assistente` (`page.tsx`) já está declarada em `04-13b.ts` com a contagem fixa de linhas; ela passou a ler o aceite e a escolher entre o aviso e
// o formulário SEM mudar essa contagem (as três linhas de comentário que citavam o interruptor foram reescritas). `texto` é o número FIXO de
// linhas que contêm a palavra "Assistente" (conferido por contagem).
const entradas: EntradaDeSuperficie[] = [
  {
    arquivo: "src/app/(estudante)/assistente/historico/page.tsx",
    razao:
      "o histórico do Estudante: lê só pelo id da SESSÃO os últimos 90 dias (filtro no SQL) e o cursor da página; nenhum texto de pergunta vai a URL, título ou log",
    texto: 2,
  },
  {
    arquivo: "src/components/assistente/lista-do-historico.tsx",
    razao:
      "mostra os itens já lidos e validados do histórico (só o tipo do item e os textos fixos); pergunta e resposta entram só como texto React escapado",
  },
  {
    arquivo: "src/components/assistente/consentimento-do-assistente.tsx",
    razao:
      "o aviso antes da primeira pergunta: chama a ação de aceite por POST, que leva só a versão mostrada; o texto, a versão e o hash curto vêm do servidor por props",
    texto: 5,
  },
  {
    arquivo: "src/components/assistente/apagar-historico.tsx",
    razao:
      "o botão e o diálogo de apagar o próprio histórico: chama a ação sem argumento algum (o servidor apaga o de quem está na sessão)",
    texto: 3,
  },
];

export default entradas;
