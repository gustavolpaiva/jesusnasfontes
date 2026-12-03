import type { EntradaDeSuperficie } from "./carregar";

// A rota `/assistente` e os quatro componentes dela (plano 04-13b, TRACER 3 de 3; ASST-01, ASST-02, ASST-05). Cada arquivo que importa o módulo
// do Assistente (ou só escreve a palavra "Assistente" na tela) aparece aqui com a razão; `texto` é o número FIXO de linhas que a contêm.
const entradas: EntradaDeSuperficie[] = [
  {
    arquivo: "src/app/(estudante)/assistente/page.tsx",
    razao:
      "a rota do Estudante: exige sessão e lê só o limite de tamanho da pergunta, que passa ao formulário",
    texto: 6,
  },
  {
    arquivo: "src/app/(estudante)/assistente/loading.tsx",
    razao: "o esqueleto da rota; não importa o módulo, só cita a palavra no comentário",
    texto: 1,
  },
  {
    arquivo: "src/components/assistente/formulario-de-pergunta.tsx",
    razao:
      "o formulário cliente: chama a Server Action por POST e lê só o tipo da resposta; a pergunta nunca vai à URL",
    texto: 11,
  },
  {
    arquivo: "src/components/assistente/resposta-do-assistente.tsx",
    razao:
      "mostra a resposta já validada pelo servidor e a resposta fixa de crise (texto provisório marcado); só texto React",
    texto: 11,
  },
  {
    arquivo: "src/components/assistente/citacao-do-assistente.tsx",
    razao:
      "a Citação do banco sob a afirmação: lê só o tipo da Citação exibida; texto de Fonte só como texto React",
    texto: 1,
  },
  {
    arquivo: "src/components/assistente/painel-do-mapa-do-assistente.tsx",
    razao:
      "o Mapa ao lado: chama a ação de leitura do Mapa por Fonte (a mesma consulta do Mapa, pela política de linha do Estudante)",
    texto: 1,
  },
];

export default entradas;
