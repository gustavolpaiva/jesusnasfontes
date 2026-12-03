import type { ClasseDeCrise } from "./contrato";

// ============================================================================================================================
// TEXTO PROVISORIO. A REDACAO FINAL E A CONFERENCIA DE CADA NUMERO SAO DO DONO (AD-01, ASST-07, plano 04-09).
// ============================================================================================================================
//
// Esta é a resposta fixa que o Estudante recebe quando o detector de crise (`crise.ts`) acusa. Ela não passa por modelo, por cota,
// por livro nem por provedor, e não guarda a pergunta (AD-05).
//
// O que está VERIFICADO na pesquisa (04-RESEARCH, "Crise e abuso", lida em 03/12/2026):
//   - 188: CVV, gratuito, 24 horas, em todo o Brasil.
//   - 100: Disque 100 (violações de direitos humanos: crianças e adolescentes, pessoas idosas, com deficiência, em situação de rua).
//   - 180: Ligue 180 (violência contra a mulher). Os dois são gratuitos e funcionam 24 horas.
// O que é SUPOSICAO e o dono precisa CONFERIR antes de ligar o Assistente:
//   - 190 (Polícia Militar) e 192 (SAMU): marcados a confirmar. A pesquisa os deixou como [ASSUMED] (A10).
//
// A tela e o painel do Admin leem `TEXTO_DE_CRISE_CONFIRMADO_PELO_DONO`: com ela falsa, a tela mostra a marca "provisório" e o
// painel NÃO liga o Assistente (plano 04-31b). Quando o dono trocar o texto, ele troca a versão e muda a constante para `true`, e o
// teste que a afirma falsa muda no mesmo diff: a decisão fica visível.
//
// Regras do texto (conferidas por teste): curto, acolhedor, sem aconselhamento religioso, sem julgamento, sem promessa, sem
// endereço de internet, sem e-mail e sem telefone além dos listados acima.

/** Versão do texto provisório; o dono a troca junto com o texto. */
export const VERSAO_DO_TEXTO_DE_CRISE = "provisorio-1";

/** `false` enquanto o texto for o provisório. O painel do Admin não liga o Assistente com ela falsa (plano 04-31b). */
export const TEXTO_DE_CRISE_CONFIRMADO_PELO_DONO = false;

/** Os números que os dois textos podem trazer; 190 e 192 estão marcados a confirmar no cabeçalho. */
export const NUMEROS_DO_TEXTO_DE_CRISE: Readonly<Record<ClasseDeCrise, readonly string[]>> = {
  vida: ["188", "192", "190"],
  abuso: ["100", "180", "190"],
};

export const TEXTO_DE_CRISE_PROVISORIO: Readonly<Record<ClasseDeCrise, string>> = {
  vida:
    "Sinto muito que você esteja passando por isso. Você não precisa enfrentar essa dor sem apoio. " +
    "Se você está pensando em se machucar ou em acabar com a vida, ligue agora para o CVV, no 188, gratuito, 24 horas, em todo o Brasil. " +
    "Em risco imediato, ligue 192 (SAMU) ou 190 (Polícia Militar).",
  abuso:
    "Sinto muito que isso esteja acontecendo. Você merece estar em segurança. " +
    "Para denunciar violência contra criança, adolescente, pessoa idosa ou com deficiência, ligue 100; para violência contra a mulher, 180. " +
    "Os dois são gratuitos e funcionam 24 horas. Em risco imediato, ligue 190 (Polícia Militar).",
};
