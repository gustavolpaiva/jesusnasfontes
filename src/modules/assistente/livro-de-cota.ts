import { sql } from "drizzle-orm";
import { z } from "zod";
import { comAssistente, type Tx } from "@/db/com-assistente";
import { exigirConta } from "./conta-existente";
import { idDeProvedor } from "./id-de-provedor";

// Livro de uso e de cota e trava de concorrência do Assistente (plano 03-57, T3.3, D-26; base de ASST-09 e ASST-10).
//
// A Vercel roda várias instâncias: limite em memória some (STACK.md). TODA contagem mora no banco, e é o banco que decide:
//   - `consumir` e `consumirDoEstudante` usam `insert ... on conflict do update ... where usado + n <= limite`: o Postgres
//     garante resultado atômico mesmo sob alta concorrência, e a linha que não satisfaz o `where` não volta no `returning`
//     (zero linhas é "estourou"). O limite 0 ou nulo nunca passa.
//   - `adquirirSlot` usa `for update skip locked` sobre slots FIXOS (a trava de concorrência por provedor): quem não acha
//     slot livre volta `null` e fica REGISTRADO em `assistente_recusa`. Slot de função que morreu expira pelo TTL.
//   - As duas escritas que guardam o id de uma conta (`consumirDoEstudante` e a recusa de `adquirirSlot`) tomam, no começo da transação, a
//     trava da REMOÇÃO da conta e recusam conta inexistente (`exigirConta`, ./conta-existente): sem chave estrangeira, o livro não pode
//     ganhar linha de quem já apagou a conta (PRIV-03). Um gatilho do banco (0053) é a rede de proteção do mesmo princípio.
//   - O relógio é SEMPRE o do banco (`now()`), nunca o da Vercel. As janelas seguem o provedor: minuto, dia e mês em UTC
//     (o dia da Cloudflare reinicia às 00:00 UTC); o dia do Estudante é a data de São Paulo.
//
// O módulo não conhece provedor concreto nem texto de pergunta: guarda só `uuid`, nome de provedor e contagem (T-03-85, V8).
// O limite vem do chamador (que o leu com `lerProvedor`/`lerConfiguracao`); aqui ele só é lido como número seguro.

export const JANELAS = ["minuto", "dia", "mes"] as const;
export type Janela = (typeof JANELAS)[number];
export const DIMENSOES = ["pedidos", "unidades"] as const;
export type Dimensao = (typeof DIMENSOES)[number];

type Porta = <T>(fn: (tx: Tx) => Promise<T>) => Promise<T>;

const INT4_MAX = 2_147_483_647;
const INT2_MAX = 32_767;
const TTL_MAXIMO_SEGUNDOS = 86_400;

const textoDoProvedor = idDeProvedor();
const janela = z.enum(JANELAS);
const dimensao = z.enum(DIMENSOES);
const inteiroSeguro = z.number().int();
const uuid = z.uuid();

/** Limite lido do banco ou do chamador: só inteiro seguro e positivo vale. Nulo, ausente, negativo ou NaN é 0 (nada passa). */
function limiteSeguro(limite: number | null | undefined, teto = Number.MAX_SAFE_INTEGER): number {
  if (limite === null || limite === undefined || !Number.isSafeInteger(limite) || limite <= 0)
    return 0;
  return Math.min(limite, teto);
}

/** Início da janela, calculado NO BANCO: o relógio da Vercel nunca entra. */
const inicioDaJanela = (j: Janela) =>
  sql`(case ${j}::text
         when 'minuto' then date_trunc('minute', now(), 'UTC')
         when 'dia' then date_trunc('day', now(), 'UTC')
         else date_trunc('month', now(), 'UTC')
       end)`;

const DATA_UTC = "\\d{4}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\\d|3[01])";
/** O começo exato de cada janela, na forma que `consumirComJanela` devolve: nada de hora quebrada nem fuso. */
const inicioAlinhado = {
  minuto: z.string().regex(new RegExp(`^${DATA_UTC}T(?:[01]\\d|2[0-3]):[0-5]\\d:00Z$`)),
  dia: z.string().regex(new RegExp(`^${DATA_UTC}T00:00:00Z$`)),
  mes: z.string().regex(/^\d{4}-(?:0[1-9]|1[0-2])-01T00:00:00Z$/),
} satisfies Record<Janela, z.ZodType<string>>;

function numero(valor: unknown, campo: string): number {
  const n = typeof valor === "string" ? Number(valor) : valor;
  if (typeof n !== "number" || !Number.isSafeInteger(n))
    throw new Error(`valor ilegível no livro de cota (${campo})`);
  return n;
}

export type PedidoDeConsumo = {
  provedor: string;
  dimensao: Dimensao;
  janela: Janela;
  /** Padrão 1. Inteiro seguro e positivo. */
  quantidade?: number;
  /** Limite da janela; nulo, ausente, 0 ou negativo nunca deixa passar. */
  limite: number | null | undefined;
};

export type PedidoDoEstudante = {
  estudanteId: string;
  /** Cota diária; nula, ausente, 0 ou negativa nunca deixa passar. */
  cota: number | null | undefined;
  quantidade?: number;
};

export type PedidoDeSlot = {
  provedor: string;
  ttlSegundos: number;
  /** Quem ocupa a vaga (uuid da chamada): só ele a libera. */
  por: string;
  /** Opcional: vai à recusa só como uuid, nunca texto. */
  estudanteId?: string;
};

export type Configuracao = {
  ligado: boolean;
  cotaDiariaEstudante: number;
  creditoMensalUnidades: number;
};
export type Provedor = {
  id: string;
  ativo: boolean;
  limiteRpm: number;
  limiteRpd: number;
  limiteUnidadesDia: number;
  limiteConcorrencia: number;
};

export function fabricarLivroDeCota(porta: Porta) {
  /**
   * Consome `quantidade` da janela do provedor e devolve a CHAVE da janela em que consumiu (`inicio`, UTC, no formato
   * `AAAA-MM-DDTHH:MM:SSZ`), ou `null` se estouraria (nada é gravado). A chave existe para o ajuste: a resposta do provedor pode
   * chegar depois da virada da janela, e o ajuste tem de corrigir a MESMA janela que o consumo gastou, nunca a de agora.
   */
  async function consumirComJanela(pedido: PedidoDeConsumo): Promise<{ inicio: string } | null> {
    const provedor = textoDoProvedor.parse(pedido.provedor);
    const dim = dimensao.parse(pedido.dimensao);
    const jan = janela.parse(pedido.janela);
    const quantidade = inteiroSeguro.min(1).parse(pedido.quantidade ?? 1);
    const limite = limiteSeguro(pedido.limite);
    return porta(async (tx) => {
      const r = await tx.execute<{ inicio: string }>(sql`
        insert into acervo.assistente_uso_janela as j (provedor, dimensao, janela, inicio, usado)
        select ${provedor}::text, ${dim}::text, ${jan}::text, ${inicioDaJanela(jan)}, ${quantidade}::bigint
         where ${limite}::bigint >= ${quantidade}::bigint
        on conflict (provedor, dimensao, janela, inicio)
        do update set usado = j.usado + ${quantidade}::bigint
         where j.usado + ${quantidade}::bigint <= ${limite}::bigint
        returning to_char(j.inicio at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') as inicio`);
      const linha = r.rows[0];
      return linha ? { inicio: String(linha.inicio) } : null;
    });
  }

  /** Consome `quantidade` da janela do provedor; `true` se coube, `false` se estouraria (nada é gravado). */
  async function consumir(pedido: PedidoDeConsumo): Promise<boolean> {
    return (await consumirComJanela(pedido)) !== null;
  }

  /** Consome da cota do Estudante no dia de São Paulo; `true` se coube. */
  async function consumirDoEstudante(pedido: PedidoDoEstudante): Promise<boolean> {
    const estudante = uuid.parse(pedido.estudanteId);
    const quantidade = inteiroSeguro
      .min(1)
      .max(INT4_MAX)
      .parse(pedido.quantidade ?? 1);
    const cota = limiteSeguro(pedido.cota, INT4_MAX);
    return porta(async (tx) => {
      // Primeira coisa da transação: a trava da remoção da conta e a recusa de conta inexistente (`ErroDeContaInexistente`, sem linha).
      await exigirConta(tx, estudante);
      const r = await tx.execute(sql`
        insert into acervo.assistente_uso_estudante_dia as e (estudante_id, dia, usado)
        select ${estudante}::uuid, (now() at time zone 'America/Sao_Paulo')::date, ${quantidade}::integer
         where ${cota}::bigint >= ${quantidade}::bigint
        on conflict (estudante_id, dia)
        do update set usado = e.usado + ${quantidade}::integer
         where e.usado::bigint + ${quantidade}::bigint <= ${cota}::bigint
        returning e.usado`);
      return r.rows.length > 0;
    });
  }

  /**
   * As perguntas que o Estudante já usou HOJE (dia de São Paulo, relógio do banco; plano 04-30, ASST-09). SÓ LEITURA: não cria linha, não
   * toma a trava da conta e não altera nada; quem nunca perguntou hoje lê 0. A leitura é do id da sessão (parâmetro do orquestrador,
   * nunca do formulário): cada chamada vê só a linha daquele Estudante. Valor ilegível lança (nunca vira 0: "0 usadas" abriria a tela).
   */
  async function lerUsoDoEstudante(estudanteId: string): Promise<number> {
    const estudante = uuid.parse(estudanteId);
    return porta(async (tx) => {
      const r = await tx.execute<{ usado: number | string }>(sql`
        select e.usado
          from acervo.assistente_uso_estudante_dia e
         where e.estudante_id = ${estudante}::uuid
           and e.dia = (now() at time zone 'America/Sao_Paulo')::date`);
      const linha = r.rows[0];
      return linha ? numero(linha.usado, "uso do estudante") : 0;
    });
  }

  /**
   * O usado na janela CORRENTE do provedor (minuto, dia ou mês em UTC, relógio do banco; plano 04-30, ASST-10), na mesma chave que
   * `consumirComJanela` grava. SÓ LEITURA: sem linha é 0 e nada é criado.
   */
  async function lerUsoDaJanela(pedido: {
    provedor: string;
    dimensao: Dimensao;
    janela: Janela;
  }): Promise<number> {
    const provedor = textoDoProvedor.parse(pedido.provedor);
    const dim = dimensao.parse(pedido.dimensao);
    const jan = janela.parse(pedido.janela);
    return porta(async (tx) => {
      const r = await tx.execute<{ usado: number | string }>(sql`
        select j.usado
          from acervo.assistente_uso_janela j
         where j.provedor = ${provedor}::text and j.dimensao = ${dim}::text and j.janela = ${jan}::text
           and j.inicio = ${inicioDaJanela(jan)}`);
      const linha = r.rows[0];
      return linha ? numero(linha.usado, "uso da janela") : 0;
    });
  }

  /**
   * Ocupa um slot livre do provedor por `ttlSegundos` e devolve o número dele; `null` se todos estão ocupados, e nesse caso a
   * recusa é registrada NA MESMA transação (o excedente de concorrência fica contado, D-26). Só entram os slots até
   * `limite_concorrencia` do provedor. Slot sem hora (nunca usado) ou vencido está livre.
   */
  async function adquirirSlot(pedido: PedidoDeSlot): Promise<number | null> {
    const provedor = textoDoProvedor.parse(pedido.provedor);
    const ttl = inteiroSeguro.min(1).max(TTL_MAXIMO_SEGUNDOS).parse(pedido.ttlSegundos);
    const por = uuid.parse(pedido.por);
    const estudante = pedido.estudanteId === undefined ? null : uuid.parse(pedido.estudanteId);
    return porta(async (tx) => {
      const r = await tx.execute<{ n: number }>(sql`
        update acervo.assistente_slot s
           set ocupado_ate = now() + make_interval(secs => ${ttl}::double precision), por = ${por}::uuid
         where (s.provedor, s.n) = (
           select l.provedor, l.n
             from acervo.assistente_slot l
            where l.provedor = ${provedor}::text
              and (l.ocupado_ate is null or l.ocupado_ate <= now())
              and l.n <= (select p.limite_concorrencia from acervo.assistente_provedor p where p.id = l.provedor)
            order by l.n
              for update of l skip locked
            limit 1)
        returning s.n`);
      const linha = r.rows[0];
      if (linha) return numero(linha.n, "slot");
      // A recusa guarda o id da conta: só de conta que existe, sob a trava da remoção (sem Estudante, nada a conferir).
      if (estudante !== null) await exigirConta(tx, estudante);
      await tx.execute(sql`
        insert into acervo.assistente_recusa (provedor, motivo, estudante_id)
        values (${provedor}::text, 'ocupado', ${estudante}::uuid)`);
      return null;
    });
  }

  /** Devolve a vaga. Só quem a ocupa (`por`) a libera: um slot que expirou e foi retomado por outra chamada não é derrubado. */
  async function liberarSlot(pedido: {
    provedor: string;
    n: number;
    por: string;
  }): Promise<boolean> {
    const provedor = textoDoProvedor.parse(pedido.provedor);
    const n = inteiroSeguro.min(1).max(INT2_MAX).parse(pedido.n);
    const por = uuid.parse(pedido.por);
    return porta(async (tx) => {
      const r = await tx.execute(sql`
        update acervo.assistente_slot
           set ocupado_ate = null, por = null
         where provedor = ${provedor}::text and n = ${n}::smallint and por = ${por}::uuid
        returning n`);
      return r.rows.length > 0;
    });
  }

  /**
   * Corrige as unidades de UMA janela DEPOIS da resposta (o provedor relata tokens, não neurons): soma `delta` (pode ser
   * negativo), nunca deixa o contador abaixo de 0 e NÃO consulta limite. É contabilidade, não um pedido novo: o próximo
   * `consumir` é que vê o limite já gasto. `inicio` é a chave devolvida por `consumirComJanela` e é OBRIGATÓRIA: sem ela o ajuste
   * cairia na janela de agora, e um consumo de antes da virada (23:59:59Z) corrigiria a janela nova (00:00:00Z), liberando
   * unidades que já foram gastas nela. A chave tem de ser o começo exato de uma janela (minuto, dia ou mês em UTC).
   */
  async function ajustarUnidades(pedido: {
    provedor: string;
    janela: Janela;
    inicio: string;
    delta: number;
  }): Promise<void> {
    const provedor = textoDoProvedor.parse(pedido.provedor);
    const jan = janela.parse(pedido.janela);
    const inicio = inicioAlinhado[jan].parse(pedido.inicio);
    const delta = inteiroSeguro.parse(pedido.delta);
    if (delta === 0) return;
    await porta(async (tx) => {
      await tx.execute(sql`
        insert into acervo.assistente_uso_janela as j (provedor, dimensao, janela, inicio, usado)
        values (${provedor}::text, 'unidades', ${jan}::text, ${inicio}::timestamptz, greatest(${delta}::bigint, 0))
        on conflict (provedor, dimensao, janela, inicio)
        do update set usado = greatest(j.usado + ${delta}::bigint, 0)`);
    });
  }

  /** A configuração do Assistente (D-26): interruptor, cota diária por Estudante e crédito mensal. */
  async function lerConfiguracao(): Promise<Configuracao> {
    return porta(async (tx) => {
      const r = await tx.execute<{
        ligado: boolean;
        cota: number | string;
        credito: number | string;
      }>(sql`
        select c.ligado, c.cota_diaria_estudante as cota, c.credito_mensal_unidades as credito
          from acervo.assistente_configuracao c where c.id = true`);
      const linha = r.rows[0];
      if (!linha) throw new Error("a configuração do Assistente não existe");
      return {
        ligado: linha.ligado === true,
        cotaDiariaEstudante: numero(linha.cota, "cota"),
        creditoMensalUnidades: numero(linha.credito, "credito"),
      };
    });
  }

  /** Um provedor e seus limites. Limite nulo (provedor sem limite lido na documentação) é 0: não roda. Inexistente: `null`. */
  async function lerProvedor(id: string): Promise<Provedor | null> {
    const provedor = textoDoProvedor.parse(id);
    return porta(async (tx) => {
      const r = await tx.execute<{
        id: string;
        ativo: boolean;
        rpm: number | null;
        rpd: number | null;
        unidades: number | string | null;
        concorrencia: number;
      }>(sql`
        select p.id, p.ativo, p.limite_rpm as rpm, p.limite_rpd as rpd, p.limite_unidades_dia as unidades,
               p.limite_concorrencia as concorrencia
          from acervo.assistente_provedor p where p.id = ${provedor}::text`);
      const linha = r.rows[0];
      if (!linha) return null;
      const ou0 = (v: number | string | null, campo: string) => (v === null ? 0 : numero(v, campo));
      return {
        id: linha.id,
        ativo: linha.ativo === true,
        limiteRpm: ou0(linha.rpm, "rpm"),
        limiteRpd: ou0(linha.rpd, "rpd"),
        limiteUnidadesDia: ou0(linha.unidades, "unidades"),
        limiteConcorrencia: numero(linha.concorrencia, "concorrencia"),
      };
    });
  }

  return {
    consumir,
    consumirComJanela,
    consumirDoEstudante,
    lerUsoDoEstudante,
    lerUsoDaJanela,
    adquirirSlot,
    liberarSlot,
    ajustarUnidades,
    lerConfiguracao,
    lerProvedor,
  };
}

export const {
  consumir,
  consumirComJanela,
  consumirDoEstudante,
  lerUsoDoEstudante,
  lerUsoDaJanela,
  adquirirSlot,
  liberarSlot,
  ajustarUnidades,
  lerConfiguracao,
  lerProvedor,
} = fabricarLivroDeCota(comAssistente);
