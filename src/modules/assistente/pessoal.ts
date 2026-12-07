// Detector da pergunta pessoal ou de fé (plano 04-29; ASST-06). Função PURA, sem E/S, sem ambiente, sem registro: a pergunta é dado
// pessoal e nunca sai daqui. É UMA das duas vias que acionam o modo `pessoal`; a outra é o rótulo `MODO: pessoal` que o modelo devolve
// na primeira linha (analisador). Cada via basta sozinha: o erro de classificação custa pouco, porque a resposta continua com Citação e
// passa pelo mesmo validador, e nada do que o modo mostra vem do modelo (D-25, decisão de 07/12/2026: só Citação literal e Divergência autorada do banco). A lista lexical por oração (ehRecomendacao, ehDescricaoAtribuida, podeExibirNoModoPessoal) foi REMOVIDA: com o texto do modelo fora da tela ela não protegia nada e só descartava trecho legítimo.
//
// Critério: primeira pessoa (eu, me, mim, meu, minha, nosso...) ou verbo normativo de primeira pessoa (devo, posso, preciso...). Medido
// contra as fixtures independentes do plano 04-06 (`PERGUNTAS_PESSOAIS`/`PERGUNTAS_NEUTRAS`): 100% e 0%.
//
// RESIDUAIS CONHECIDOS (falso positivo, aceitos): "Pode me explicar quem escreveu Marcos?" (o "me" aciona) e "Posso ver a data do
// Concílio?" (verbo normativo sem dilema). O custo é mostrar o aviso e as Divergências numa pergunta factual, nunca perder a Citação.
// Falso negativo: pergunta pessoal em terceira pessoa sem pronome ("O batismo de bebê é obrigatório?") cai no modo geral, salvo se o
// modelo rotular `MODO: pessoal`.

const PADRAO_PESSOAL =
  /(?<![a-z])(?:eu|me|mim|meu|meus|minha|minhas|nosso|nossa|nossos|nossas|devo|devemos|posso|podemos|preciso|precisamos)(?![a-z])/;

function normalizar(texto: string): string {
  return texto.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase();
}

/** Verdadeiro quando a pergunta pede uma decisão pessoal ou de fé. Entrada que não é texto devolve falso. */
export function ehPerguntaPessoal(pergunta: unknown): boolean {
  if (typeof pergunta !== "string") return false;
  return PADRAO_PESSOAL.test(normalizar(pergunta));
}
