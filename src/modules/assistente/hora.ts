// A hora de volta, sempre em horário de Brasília (plano 04-18a; ASST-09, ASST-10; T-04-128; UI-SPEC "Hora de volta"). Há dois relógios
// diferentes e a tela diz qual vale: o dia do Estudante é o de São Paulo (reinicia à meia-noite de Brasília) e o do provedor é UTC
// (reinicia à meia-noite UTC, que são 21:00 do dia anterior em Brasília). A formatação é por `Intl.DateTimeFormat` com
// `America/Sao_Paulo` — NUNCA por deslocamento fixo de três horas — e nenhum resultado carrega "UTC" nem "Z": o Estudante não lê
// relógio de servidor. Entrada inválida devolve `null`: quem chama omite a hora em vez de errar.
//
// Função pura, sem dependência: o instante vem do contrato como ISO canônico em UTC (terminando em Z, `instanteIso` do contrato.ts).

/** O fuso do Estudante e da tela: São Paulo (o Brasil não tem horário de verão desde 2019). */
const FUSO_DE_SAO_PAULO = "America/Sao_Paulo";

/** A forma canônica que o contrato produz (`toISOString` e `z.iso.datetime()`): data e hora completas, terminando em Z. */
const INSTANTE_CANONICO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/;

const HORA_EM_SAO_PAULO = new Intl.DateTimeFormat("pt-BR", {
  timeZone: FUSO_DE_SAO_PAULO,
  hour: "2-digit",
  minute: "2-digit",
});
const DIA_EM_SAO_PAULO = new Intl.DateTimeFormat("pt-BR", {
  timeZone: FUSO_DE_SAO_PAULO,
  day: "2-digit",
  month: "2-digit",
});

/** O instante válido, ou `null` para entrada que não é ISO canônico em UTC nem data real (a tela omite a hora em vez de errar). */
function instanteValido(valor: string): Date | null {
  if (typeof valor !== "string") return null;
  const escrito = valor.trim();
  if (!INSTANTE_CANONICO.test(escrito)) return null;
  const data = new Date(escrito);
  if (Number.isNaN(data.getTime())) return null;
  // O V8 aceita data impossível rolando para o mês seguinte ("2026-02-30" vira 02/03): um instante válido representa exatamente
  // o que está escrito, segundo a segundo — a comparação do começo do ISO serializado devolve quem rolou.
  return data.toISOString().slice(0, 19) === escrito.slice(0, 19) ? data : null;
}

/**
 * A hora e o dia da volta em São Paulo, no formato do UI-SPEC: "21:00 de 03/12". O instante do provedor 00:00Z aparece como 21:00 do
 * dia anterior; a meia-noite de São Paulo (03:00Z) aparece como "00:00" do próprio dia. Entrada inválida devolve `null`.
 */
export function formatarVoltaEmBrasilia(instante: string): string | null {
  const data = instanteValido(instante);
  if (data === null) return null;
  return `${HORA_EM_SAO_PAULO.format(data)} de ${DIA_EM_SAO_PAULO.format(data)}`;
}

/**
 * Só a hora da volta em São Paulo ("21:00", "00:00"): o que os textos de estado compõem com "(horário de Brasília)". A hora chega
 * sempre formatada por aqui, nunca escrita à mão nem em UTC. Entrada inválida devolve `null`.
 */
export function horaDeVoltaEmBrasilia(instante: string): string | null {
  const data = instanteValido(instante);
  return data === null ? null : HORA_EM_SAO_PAULO.format(data);
}
