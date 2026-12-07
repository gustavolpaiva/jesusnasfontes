// A parada perto do fim do crédito (plano 04-30; ASST-10, releitura AD-11). A camada gratuita da Cloudflare não tem crédito mensal: só os
// neurons do DIA, que reiniciam às 00:00 UTC (21:00 em Brasília). Relido em neurons: quando o que já foi gasto no dia, mais a estimativa do
// pedido, chega a 90% do limite de unidades do dia do provedor (ou a 90% do crédito mensal, havendo), o Assistente PARA de aceitar pergunta
// nova e AVISA, antes do erro do provedor. Função pura, sem E/S: o orquestrador lê o uso do livro e decide ANTES de gastar a cota do
// Estudante e de chamar o roteador.
//
// Fechado por padrão (D-26): limite nulo, zero, negativo ou fracionário, uso ou estimativa ilegível, crédito mensal zero ou ilegível:
// tudo é `perto_do_fim`. Só `creditoMes: null` significa "sem crédito mensal". A conta é inteira (BigInt): `0,9 × limite` em ponto
// flutuante erra a borda exata em números grandes.

/** A fração do limite em que o Assistente para e avisa (ASST-10 relido em neurons, AD-11). */
export const FRACAO_DE_PARADA = 0.9;

// A fração como razão inteira, para a conta exata: `usado + estimativa >= (9/10) × limite` vira `10 × (usado + estimativa) >= 9 × limite`.
const PARADA_NUMERADOR = 9n;
const PARADA_DENOMINADOR = 10n;

export type EntradaDoCredito = {
  usadoDia: number;
  /** `limite_unidades_dia` do provedor; nulo, ausente, zero ou negativo fecha. */
  limiteDia: number | null | undefined;
  usadoMes: number;
  /** Crédito mensal em unidades; `null` = sem crédito mensal. Zero, negativo ou ilegível fecha. */
  creditoMes: number | null;
  /** As unidades que o pedido reservaria. */
  estimativa: number;
  agora: Date;
};

export type DecisaoDeCredito =
  | { estado: "ok" }
  /** `voltaEm`: as 00:00 UTC seguintes quando é o dia; `null` quando é o mês (não volta amanhã) ou o instante é ilegível. */
  | { estado: "perto_do_fim"; voltaEm: Date | null };

const inteiroNaoNegativo = (v: unknown): v is number =>
  Number.isSafeInteger(v) && (v as number) >= 0;
const inteiroPositivo = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) > 0;

/** `usado + estimativa` chegou a 90% do limite? Entrada ilegível chega (fechado). */
function chegouAosNoventa(usado: unknown, estimativa: unknown, limite: unknown): boolean {
  if (!inteiroNaoNegativo(usado) || !inteiroNaoNegativo(estimativa) || !inteiroPositivo(limite))
    return true;
  return (
    (BigInt(usado) + BigInt(estimativa)) * PARADA_DENOMINADOR >= BigInt(limite) * PARADA_NUMERADOR
  );
}

/** As próximas 00:00 UTC, estritamente depois de `agora`; `null` para instante inválido. */
function proximaMeiaNoiteUtc(agora: Date): Date | null {
  const t = agora instanceof Date ? agora.getTime() : Number.NaN;
  if (!Number.isFinite(t)) return null;
  const dia = 24 * 60 * 60 * 1_000;
  return new Date((Math.floor(t / dia) + 1) * dia);
}

export function decidirCredito(entrada: EntradaDoCredito): DecisaoDeCredito {
  const { usadoDia, limiteDia, usadoMes, creditoMes, estimativa, agora } = entrada;
  // O mês vence o dia: se o crédito do mês está no fim, a volta não é amanhã.
  if (creditoMes !== null && chegouAosNoventa(usadoMes, estimativa, creditoMes)) {
    return { estado: "perto_do_fim", voltaEm: null };
  }
  if (chegouAosNoventa(usadoDia, estimativa, limiteDia)) {
    return { estado: "perto_do_fim", voltaEm: proximaMeiaNoiteUtc(agora) };
  }
  return { estado: "ok" };
}
