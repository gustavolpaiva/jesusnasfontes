import { createHash } from "node:crypto";

// ============================================================================================================================
// TEXTO PROVISORIO. A REDACAO FINAL E DO DONO (AD-01, AD-05, AD-09, ASST-15, plano 04-18b).
// ============================================================================================================================
//
// Este é o aviso que o Estudante lê e aceita antes da primeira pergunta ao Assistente (a tela de aceite é do plano 04-27;
// os textos de estado são do 04-18a). O aceite vale para a versão exata do texto: a versão e o hash são gravados junto do
// aceite e provam o que a pessoa leu (a mesma disciplina do aviso global, `modules/privacidade/aviso.ts`: mudar uma
// palavra exige subir a versão).
//
// O painel do Admin lê `CONSENTIMENTO_CONFIRMADO_PELO_DONO` e não liga o Assistente enquanto ela for falsa (plano 04-31b).
// Quando o dono trocar o texto, ele sobe a versão e muda a constante para `true` no mesmo diff: a decisão fica visível.
//
// Regras do texto (conferidas por teste em tests/unit/assistente/texto-de-consentimento.test.ts): cobre o que o Admin lê,
// o envio das perguntas à Cloudflare (nomeada: a transparência exige o nome), o histórico de 90 dias, a pergunta de crise
// que não é guardada (AD-05), apagar o histórico e a conta, e o serviço gratuito que o provedor pode encerrar; sem endereço
// de internet, sem e-mail e sem telefone.
//
// TERRITÓRIO DE SERVIDOR: o hash exige node:crypto e este módulo NÃO pode ser importado (direta ou transitivamente) por
// componente "use client" — quem o fizer puxa o Node para o bundle do navegador (tests/unit/assistente/sem-node-no-cliente.test.ts).
// Por isso modules/assistente/textos.ts, que os componentes importam, NÃO o reexporta.

/** Versão do texto provisório; o dono a troca junto com o texto. */
export const VERSAO_DO_CONSENTIMENTO = "provisorio-1";

/** `false` enquanto o texto for o provisório. O painel do Admin não liga o Assistente com ela falsa (plano 04-31b). */
export const CONSENTIMENTO_CONFIRMADO_PELO_DONO = false;

/** As frases do aviso, na ordem em que aparecem; a concatenação com uma linha vazia entre elas é o texto canônico. */
const SECOES: readonly string[] = [
  "O Admin do centro pode ler as perguntas que você faz ao Assistente e as respostas que você recebe.",
  "Para responder, o texto da sua pergunta é enviado à Cloudflare, o serviço externo de inteligência artificial " +
    "que o centro usa para gerar a resposta.",
  "Guardamos as suas perguntas e as suas respostas por 90 dias. Depois disso, elas são apagadas.",
  "Se a sua pergunta indicar risco à vida ou abuso, o Assistente mostra um texto de ajuda e não guarda nada " +
    "dessa pergunta.",
  "Você pode ver e apagar o seu histórico e apagar a sua conta quando quiser.",
  "O serviço de inteligência artificial é gratuito e pode ser encerrado ou limitado pela Cloudflare a qualquer " +
    "momento. Se isso acontecer, o Assistente para de responder.",
];

/** O texto corrido do aviso, exatamente como é mostrado: a concatenação canônica das seções (base do hash). */
export const TEXTO_DE_CONSENTIMENTO_PROVISORIO = SECOES.join("\n\n");

/** sha256 do texto exato, gravado junto do aceite: prova do que a pessoa leu. */
export const HASH_DO_CONSENTIMENTO = createHash("sha256")
  .update(TEXTO_DE_CONSENTIMENTO_PROVISORIO, "utf8")
  .digest("hex");
