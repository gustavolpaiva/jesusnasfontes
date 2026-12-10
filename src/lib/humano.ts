import { createHmac, timingSafeEqual } from "node:crypto";
import { envAuth } from "./env";
import { CAMPO_DA_ARMADILHA, CAMPO_DA_FICHA } from "./humano-comum";

export { CAMPO_DA_ARMADILHA, CAMPO_DA_FICHA, RECUSA_DE_HUMANO } from "./humano-comum";

// Verificação de humano sem JavaScript e sem terceiro (pedido do dono, 10/12/2026): dificulta robô e automação, não é CAPTCHA. Sem Turnstile nem
// reCAPTCHA de propósito: eles exigem JavaScript (quebrariam o envio antes da hidratação, e2e `formulario-sem-hidratar`) e mandariam dado da pessoa a
// um terceiro. Dois testes, os dois no servidor, no mesmo POST:
//   1. ARMADILHA (honeypot): um campo de texto que a pessoa não vê nem alcança; quem o preenche é script que preenche tudo.
//   2. FICHA DE TEMPO: valor oculto gerado NO SERVIDOR ao renderizar o formulário, com o instante e a assinatura HMAC-SHA256 (chave: o segredo do servidor
//      que a entrada já usa, `BETTER_AUTH_SECRET`; nada novo no ambiente). No envio: assinatura inválida ou ficha ausente, mais nova que o mínimo (3 s;
//      ninguém lê e preenche um formulário em menos) ou mais velha que o máximo (2 h) recusam. O escopo (qual formulário) entra na assinatura: a ficha de
//      um formulário não vale em outro.
// A razão da recusa existe só para os testes: ninguém, nem a tela nem o registro, diz à pessoa (ou ao robô) qual teste falhou. Nada aqui lê, loga nem
// devolve a chave ou a ficha. Módulo puro: relógio, segredo e ambiente entram por argumento (padrão: o servidor).

/** Mínimo entre a ficha e o envio. Só o e2e o reduz (`esperaMinimaMs`). */
export const ESPERA_MINIMA_MS = 3_000;
/** Validade da ficha: uma página aberta há mais que isto precisa de nova carga. */
export const VALIDADE_MAXIMA_MS = 2 * 60 * 60 * 1000;

export type RazaoDaRecusa = "armadilha" | "sem-ficha" | "forjada" | "cedo" | "vencida";
export type Conferencia = { ok: true } | { ok: false; razao: RazaoDaRecusa };

type Ambiente = Record<string, string | undefined>;
type Opcoes = { agora?: number; segredo?: string; minimoMs?: number };

/**
 * O mínimo de espera em vigor. Em produção é sempre `ESPERA_MINIMA_MS`. Só reduz quando TODAS valem: o marcador do executor de e2e
 * (`JNF_E2E=1`, o mesmo do loopback do Assistente), sem Vercel e fora de `NODE_ENV=production`, e a variável traz um inteiro sem sinal. Nunca sobe
 * acima do padrão.
 */
export function esperaMinimaMs(env: Ambiente = process.env): number {
  const emTeste =
    env.JNF_E2E === "1" &&
    env.VERCEL === undefined &&
    env.VERCEL_ENV === undefined &&
    env.NODE_ENV !== "production";
  const pedido = env.JNF_E2E_ESPERA_MINIMA_MS;
  if (!emTeste || pedido === undefined || !/^\d{1,9}$/.test(pedido)) return ESPERA_MINIMA_MS;
  return Math.min(Number(pedido), ESPERA_MINIMA_MS);
}

function assinar(escopo: string, instante: string, segredo: string): string {
  return createHmac("sha256", segredo).update(`humano.v1|${escopo}|${instante}`).digest("hex");
}

const segredoDoServidor = () => envAuth().BETTER_AUTH_SECRET;

/** A ficha de tempo do formulário `escopo`: `<instante em ms>.<assinatura hex>`. */
export function emitirFicha(escopo: string, { agora = Date.now(), segredo }: Opcoes = {}): string {
  const instante = String(agora);
  return `${instante}.${assinar(escopo, instante, segredo ?? segredoDoServidor())}`;
}

function iguais(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

/** Confere os dois testes. `armadilha` e `ficha` são o que veio do navegador, sem confiança nenhuma. */
export function conferirHumano(
  entrada: { armadilha: unknown; ficha: unknown },
  escopo: string,
  { agora = Date.now(), segredo, minimoMs }: Opcoes = {},
): Conferencia {
  const { armadilha, ficha } = entrada;
  // Ausente é o normal (campo não enviado); qualquer valor que não seja texto vazio é preenchimento.
  if (armadilha !== undefined && armadilha !== null && armadilha !== "") {
    return { ok: false, razao: "armadilha" };
  }
  if (typeof ficha !== "string" || ficha === "") return { ok: false, razao: "sem-ficha" };
  const partes = ficha.split(".");
  const instante = partes[0];
  const assinatura = partes[1];
  if (partes.length !== 2 || !instante || !assinatura || !/^\d{1,15}$/.test(instante)) {
    return { ok: false, razao: "forjada" };
  }
  if (!iguais(assinatura, assinar(escopo, instante, segredo ?? segredoDoServidor()))) {
    return { ok: false, razao: "forjada" };
  }
  const idade = agora - Number(instante);
  if (idade < (minimoMs ?? esperaMinimaMs())) return { ok: false, razao: "cedo" };
  if (idade > VALIDADE_MAXIMA_MS) return { ok: false, razao: "vencida" };
  return { ok: true };
}

/** O mesmo, lendo os dois campos de um `FormData`. */
export function conferirHumanoDoFormulario(
  dados: FormData,
  escopo: string,
  opcoes: Opcoes = {},
): Conferencia {
  return conferirHumano(
    { armadilha: dados.get(CAMPO_DA_ARMADILHA), ficha: dados.get(CAMPO_DA_FICHA) },
    escopo,
    opcoes,
  );
}
