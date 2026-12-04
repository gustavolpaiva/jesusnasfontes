import type { EntradaDeSuperficie } from "./carregar";

const entradas: EntradaDeSuperficie[] = [
  {
    arquivo: "src/app/api/cron/purga-assistente/route.ts",
    razao:
      "a rota de cron diário importa a purga do módulo: só GET, fechada por segredo (503 sem CRON_SECRET, 401 com cabeçalho errado), corpo só com contagens; a pergunta nunca passa por ela",
  },
  {
    arquivo: "src/modules/privacidade/remover-conta.ts",
    razao:
      "a rota de cron e a remoção da conta importam a purga do módulo: a remoção limpa o livro de uso e de recusa do Estudante apagado, na mesma transação, só com o id da conta removida",
  },
];

export default entradas;
