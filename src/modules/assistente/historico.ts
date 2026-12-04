import { type SQL, sql } from "drizzle-orm";
import { comEstudante } from "@/db/com-estudante";
import { ErroDeContaInexistente, exigirConta } from "./conta-existente";
import { esquemaDaResposta, type RespostaDoAssistente } from "./contrato";
import { MAX_CARACTERES_DA_PERGUNTA } from "./instrucoes";

// Histórico do Assistente (plano 04-22, ASST-14; AD-05, AD-16; T-04-61, T-04-62): a pergunta e a resposta JÁ VALIDADA do Estudante em
// `privado.assistente_pergunta`, pelo papel do Estudante (`comEstudante`, RLS forçada, política `dono`). É dado pessoal sensível: o que
// alguém pergunta sobre fé revela crença.
//
//   - O que se grava é o OBJETO do contrato (`esquemaDaResposta`, estrito), nunca o texto cru do modelo: campo extra reprova. O modo vem do
//     ESTADO da resposta (`resposta`, `pessoal` ou `sem_fonte`), não de um argumento que possa discordar dela.
//   - A pergunta de CRISE não tem caminho de gravação (AD-05): `crise` não está no tipo `RespostaGravavel` e, se um valor de fora chegar com
//     esse estado, o runtime recusa. Também não se grava `consentimento`, `desligado`, `cota_do_estudante`, `ocupado` nem `indisponivel`.
//   - A leitura devolve só os últimos 90 dias, filtrados NO SQL (AD-16): o Estudante nunca vê o vencido, mesmo que o cron de purga falhe um
//     dia. A purga em si é do plano 04-21a.
//   - O Estudante apaga o próprio histórico (`apagarHistorico`); a RLS garante que só o dele.
//   - Nenhuma falha carrega a pergunta: o erro é `ErroDoHistorico`, de texto fixo e sem `cause` (o erro de check do Postgres repete a
//     linha no DETAIL; o do Drizzle põe os parâmetros na mensagem). O módulo não escreve em saída alguma.
//
// Este arquivo NÃO é de Server Actions: recebe o id do Estudante e não pode ser chamável pelo navegador. A leitura da tela e o botão de
// apagar são do plano 04-27.

type Porta = typeof comEstudante;

/** Quantos dias o histórico fica visível (e guardado). */
export const DIAS_DE_RETENCAO = 90;
/** O teto de `octet_length(resposta::text)` da tabela (0048). */
export const MAX_BYTES_DA_RESPOSTA = 100_000;
const MAX_METADADO = 200;
const LIMITE_PADRAO = 50;
const LIMITE_MAXIMO = 100;

/** Os três estados que guardam. `crise` e os estados sem texto de modelo ficam de fora de propósito. */
export type RespostaGravavel = Extract<
  RespostaDoAssistente,
  { estado: "resposta" | "pessoal" | "sem_fonte" }
>;

/** Só `resposta`, `pessoal` e `sem_fonte` entram no histórico. Pura. */
export function deveGravar(resposta: RespostaDoAssistente): resposta is RespostaGravavel {
  switch (resposta.estado) {
    case "resposta":
    case "pessoal":
    case "sem_fonte":
      return true;
    default:
      return false;
  }
}

export type MotivoDoErroDoHistorico = "pergunta" | "resposta" | "metadados" | "cursor" | "banco";

const MENSAGENS: Record<MotivoDoErroDoHistorico, string> = {
  pergunta: "historico do assistente: pergunta fora de 1 a 2000 caracteres",
  resposta: "historico do assistente: resposta que nao e gravavel",
  metadados: "historico do assistente: versao de instrucoes ou motor invalido",
  cursor: "historico do assistente: cursor invalido",
  banco: "historico do assistente: falha de banco",
};

/** Erro do histórico: texto fixo (um por motivo), sem `cause`, sem a pergunta e sem a resposta. */
export class ErroDoHistorico extends Error {
  readonly motivo: MotivoDoErroDoHistorico;
  constructor(motivo: MotivoDoErroDoHistorico) {
    super(MENSAGENS[motivo]);
    this.name = "ErroDoHistorico";
    this.motivo = motivo;
  }
}

const bytes = (texto: string) => Buffer.byteLength(texto, "utf8");

/**
 * O tamanho que o banco mede (`octet_length(resposta::text)`): o `jsonb` imprime um espaço depois de cada ':' e de cada ',' estruturais, o que
 * `JSON.stringify` não faz. Medir só o `stringify` deixaria passar uma resposta que o check do banco recusa (23514). Pura; só para valor JSON.
 */
export function tamanhoComoJsonb(valor: unknown): number {
  if (valor === null || typeof valor !== "object") return bytes(JSON.stringify(valor));
  if (Array.isArray(valor)) {
    if (valor.length === 0) return 2;
    // `[` + itens separados por ", " + `]`
    return (
      2 + valor.reduce((soma: number, v) => soma + tamanhoComoJsonb(v), 0) + 2 * (valor.length - 1)
    );
  }
  const chaves = Object.keys(valor);
  if (chaves.length === 0) return 2;
  const registro = valor as Record<string, unknown>;
  // `{` + `"chave": valor` separados por ", " + `}`
  return (
    2 +
    chaves.reduce(
      (soma, k) => soma + bytes(JSON.stringify(k)) + 2 + tamanhoComoJsonb(registro[k]),
      0,
    ) +
    2 * (chaves.length - 1)
  );
}

export type EntradaDoHistorico = {
  pergunta: string;
  resposta: RespostaGravavel;
  versaoInstrucoes: string;
  motor: string | null;
};

const metadadoValido = (v: unknown): v is string =>
  typeof v === "string" && v.length >= 1 && v.length <= MAX_METADADO;

/**
 * Grava a pergunta e a resposta validada do Estudante. Valida tudo ANTES do banco (pergunta de 1 a 2.000 caracteres depois de aparada, estado
 * gravável, objeto estrito do contrato, teto de bytes, metadados) e lança `ErroDoHistorico` de texto fixo em qualquer falha.
 */
export async function gravarNoHistorico(
  estudanteId: string,
  entrada: EntradaDoHistorico,
  porta: Porta = comEstudante,
): Promise<void> {
  const pergunta = typeof entrada?.pergunta === "string" ? entrada.pergunta.trim() : "";
  if (pergunta.length < 1 || pergunta.length > MAX_CARACTERES_DA_PERGUNTA) {
    throw new ErroDoHistorico("pergunta");
  }
  // O estado é conferido ANTES do esquema: `crise` (e os estados sem texto de modelo) nunca chegam ao banco.
  const estado = (entrada.resposta as { estado?: unknown } | null | undefined)?.estado;
  if (typeof estado !== "string" || !deveGravar({ estado } as RespostaDoAssistente)) {
    throw new ErroDoHistorico("resposta");
  }
  const lida = esquemaDaResposta.safeParse(entrada.resposta);
  if (!lida.success || !deveGravar(lida.data)) throw new ErroDoHistorico("resposta");
  const objeto = lida.data;
  if (tamanhoComoJsonb(objeto) > MAX_BYTES_DA_RESPOSTA) throw new ErroDoHistorico("resposta");
  if (!metadadoValido(entrada.versaoInstrucoes)) throw new ErroDoHistorico("metadados");
  if (entrada.motor !== null && !metadadoValido(entrada.motor)) {
    throw new ErroDoHistorico("metadados");
  }

  try {
    await porta(estudanteId, async (tx) => {
      // A trava da remoção da conta primeiro; conta já removida lança `ErroDeContaInexistente` (texto fixo, sem o id) e nada é gravado.
      await exigirConta(tx, estudanteId);
      await tx.execute(sql`
        insert into privado.assistente_pergunta
          (estudante_id, modo, pergunta, resposta, versao_instrucoes, motor)
        values
          (${estudanteId}::uuid, ${objeto.estado}, ${pergunta}, ${JSON.stringify(objeto)}::jsonb,
           ${entrada.versaoInstrucoes}, ${entrada.motor})`);
    });
  } catch (erro) {
    // Conta removida no meio do caminho: erro tipado e de texto fixo, que quem chama distingue de falha de banco.
    if (erro instanceof ErroDeContaInexistente) throw erro;
    // O erro pode carregar a pergunta (parâmetros do Drizzle, DETAIL do check): descarta sem ler.
    throw new ErroDoHistorico("banco");
  }
}

export type ItemDoHistorico = {
  id: string;
  criadaEm: Date;
  modo: "resposta" | "pessoal" | "sem_fonte";
  pergunta: string;
  resposta: RespostaGravavel;
};

export type PaginaDoHistorico = {
  itens: ItemDoHistorico[];
  /** Cursor (data em UTC com microssegundos, `|` e o id da última linha) da página seguinte, ou `null` no fim. Passar como `antes`. */
  proximo: string | null;
};

// O cursor é a chave COMPLETA da ordenação: (data, id). Só a data não basta: linhas gravadas na mesma transação têm o mesmo `criada_em`, e um
// corte por `<` na data sozinha excluiria todas as irmãs da última linha da página (as não vistas ficariam inalcançáveis).
const CURSOR =
  /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z)\|([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/;

type LinhaLida = {
  id: string;
  modo: string;
  pergunta: string;
  resposta: unknown;
  instante: string;
};

/**
 * Os últimos 90 dias do Estudante, do mais novo ao mais antigo, filtrados no SQL (a linha vencida nunca sai, mesmo que a purga falhe).
 * `antes` é o `proximo` da página anterior (data com microssegundos e id: a chave inteira da ordenação, para não repetir nem pular linha, nem
 * com datas iguais); `limite` fica entre 1 e 100 (padrão 50).
 * Linha cuja resposta já não cumpre o contrato (o esquema evoluiu) é omitida da lista, e a leitura não cai.
 */
export async function lerHistorico(
  estudanteId: string,
  opcoes: { limite?: number; antes?: string } = {},
  porta: Porta = comEstudante,
): Promise<PaginaDoHistorico> {
  const antes = opcoes.antes;
  const corteLido =
    antes === undefined ? null : typeof antes === "string" ? CURSOR.exec(antes) : null;
  if (antes !== undefined && corteLido === null) throw new ErroDoHistorico("cursor");
  const pedido = Number.isInteger(opcoes.limite) ? (opcoes.limite as number) : LIMITE_PADRAO;
  const limite = Math.min(LIMITE_MAXIMO, Math.max(1, pedido));
  // Mesma ordenação do `order by` (data e id, decrescentes): a linha seguinte é a que vem DEPOIS do par inteiro.
  const corteDeCursor: SQL = corteLido
    ? sql`and (criada_em, id) < (${corteLido[1]}::timestamptz, ${corteLido[2]}::uuid)`
    : sql``;

  let linhas: LinhaLida[];
  try {
    const r = await porta(estudanteId, (tx) =>
      tx.execute<LinhaLida>(sql`
        select id::text as id, modo, pergunta, resposta,
               to_char(criada_em at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as instante
          from privado.assistente_pergunta
         where estudante_id = ${estudanteId}::uuid
           and criada_em > now() - make_interval(days => ${DIAS_DE_RETENCAO})
           ${corteDeCursor}
         order by criada_em desc, id desc
         limit ${limite}`),
    );
    linhas = r.rows;
  } catch {
    throw new ErroDoHistorico("banco");
  }

  const itens: ItemDoHistorico[] = [];
  for (const l of linhas) {
    const resposta = esquemaDaResposta.safeParse(l.resposta);
    if (!resposta.success || !deveGravar(resposta.data)) continue;
    itens.push({
      id: l.id,
      // `Date` guarda milissegundos: os três primeiros dígitos da fração; o cursor da página guarda os seis.
      criadaEm: new Date(`${l.instante.slice(0, 23)}Z`),
      modo: resposta.data.estado,
      pergunta: l.pergunta,
      resposta: resposta.data,
    });
  }
  const ultima = linhas.at(-1);
  return {
    itens,
    proximo: linhas.length === limite && ultima ? `${ultima.instante}|${ultima.id}` : null,
  };
}

/** Apaga TODAS as linhas do Estudante (inclusive as vencidas) e só as dele (RLS); devolve quantas apagou. */
export async function apagarHistorico(
  estudanteId: string,
  porta: Porta = comEstudante,
): Promise<number> {
  try {
    const r = await porta(estudanteId, (tx) =>
      tx.execute(sql`
        delete from privado.assistente_pergunta
         where estudante_id = ${estudanteId}::uuid
        returning 1`),
    );
    return r.rows.length;
  } catch {
    throw new ErroDoHistorico("banco");
  }
}
