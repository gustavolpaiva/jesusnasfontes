import "server-only";
import { sql } from "drizzle-orm";
import { comAdmin } from "@/db/com-admin";
import { exigirAdmin } from "@/modules/identidade/sessao";

// A LEITURA da moderação do cadastro aberto (ABRE-05; AD6-27, AD6-34, AD6-45). A fila nunca leva o e-mail: só o id do convite, o id curto
// (8 primeiros hex), as datas e o motivo da decisão. O endereço sai por PEDIDO, de UMA linha (`lerEmailDoCadastro`), só com segundo fator.
//
// A guarda é DENTRO da consulta: `acervo.exigir_admin_mfa(sessao)` é nulo para quem não é Admin com segundo fator na geração atual, e a
// consulta devolve zero linhas. A leitura da tela chama `exigirAdmin()` antes (ver `contarCadastrosAguardando`). Este módulo nunca lê `message` de
// erro nem registra o endereço.

export const FILTROS = ["aguardando", "aprovadas", "recusadas"] as const;
export type Filtro = (typeof FILTROS)[number];

/** Teto da lista: o mesmo da fila (AD6-14, 200). */
export const LIMITE_DA_LISTA = 200;

export type CadastroNaFila = {
  /** Id do convite: é o que a tela devolve para decidir ou pedir o e-mail. */
  id: string;
  /** 8 primeiros caracteres hexadecimais do id: o Admin distingue, não identifica. */
  idCurto: string;
  criadoEm: string;
  moderadoEm: string | null;
  motivo: string | null;
};

type Porta = typeof comAdmin;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** Filtro vindo da URL (`?filtro=`): só a lista fechada vale; o resto é `aguardando`. */
export function lerFiltro(bruto: unknown): Filtro {
  return (FILTROS as readonly unknown[]).includes(bruto) ? (bruto as Filtro) : "aguardando";
}

type Linha = {
  id: string;
  id_curto: string;
  criado_em: string;
  moderado_em: string | null;
  motivo: string | null;
  chave: string;
};

// ───────────────────────── cursor ─────────────────────────
// (instante, id) em base64url, no molde da fila de Retornos (`retornos/admin-leitura.ts`). O instante é o texto do banco com toda a precisão
// (o `Date` perderia os microssegundos). Vem do navegador: é validado inteiro (forma, calendário e uuid) antes de ir ao banco, e vai por
// parâmetro, nunca montado em SQL. O instante é `moderado_em` nas decididas e `criado_em` em Aguardando (`coalesce` com `criado_em` guarda a
// ordem contra um `moderado_em` nulo, que o banco não proíbe).
// debt: terceira cópia do cursor (propostas, retornos, aqui). Extrair para um módulo comum fora do território da 06-47.1.

const INSTANTE =
  /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2})(?:\.\d{1,6})?([+-])(\d{2})(?::(\d{2}))?$/;
const BASE64URL = /^[A-Za-z0-9_-]{1,200}$/;

type Cursor = { instante: string; id: string };

/** Cada parte vale por FATO (calendário com bissexto, relógio, deslocamento na faixa do PostgreSQL), não pela forma. */
function calendarioValido(instante: string): boolean {
  const m = INSTANTE.exec(instante);
  if (!m) return false;
  const [ano, mes, dia, hora, min, seg, , dh, dm] = [
    ...m.slice(1, 7).map(Number),
    m[7],
    Number(m[8]),
    m[9] === undefined ? 0 : Number(m[9]),
  ] as [number, number, number, number, number, number, string, number, number];
  if (ano < 1 || hora > 23 || min > 59 || seg > 59) return false;
  if (dh > 15 || dm > 59) return false;
  const d = new Date(0);
  d.setUTCFullYear(ano, mes - 1, dia);
  return d.getUTCFullYear() === ano && d.getUTCMonth() === mes - 1 && d.getUTCDate() === dia;
}

function codificarCursor(c: Cursor): string {
  return Buffer.from(`${c.instante}|${c.id}`, "utf8").toString("base64url");
}

function decodificarCursor(bruto: string): Cursor | null {
  try {
    if (!BASE64URL.test(bruto)) return null;
    const partes = Buffer.from(bruto, "base64url").toString("utf8").split("|");
    if (partes.length !== 2) return null;
    const [instante, id] = partes as [string, string];
    if (!calendarioValido(instante) || !UUID.test(id)) return null;
    return { instante, id };
  } catch {
    return null;
  }
}

export type PaginaDaFilaDeCadastros = { itens: CadastroNaFila[]; proximoCursor: string | null };

/**
 * Uma página da fila com o id de uma sessão de Admin; sem segundo fator verificado, página vazia. Cursor adulterado volta à PRIMEIRA página
 * (nunca erro, nunca sinal). Uma consulta só, em instantâneo único. `porPagina` só desce abaixo do teto (os testes).
 */
export async function lerFilaDeCadastros(
  sessaoId: string,
  filtro: Filtro,
  {
    porta = comAdmin,
    cursor = null,
    porPagina = LIMITE_DA_LISTA,
  }: { porta?: Porta; cursor?: string | null; porPagina?: number } = {},
): Promise<PaginaDaFilaDeCadastros> {
  const tamanho = Math.min(Math.max(Math.trunc(porPagina) || LIMITE_DA_LISTA, 1), LIMITE_DA_LISTA);
  const alvo = cursor === null ? null : decodificarCursor(cursor);
  const crescente = filtro === "aguardando";
  const situacao =
    filtro === "aguardando"
      ? sql`c.moderacao = 'aguardando_admin' and c.estado in ('pendente', 'aceito')`
      : filtro === "aprovadas"
        ? sql`c.moderacao = 'aprovada'`
        : sql`c.moderacao = 'recusada'`;
  const chave = crescente ? sql`c.criado_em` : sql`coalesce(c.moderado_em, c.criado_em)`;
  const ordem = crescente ? sql`${chave} asc, c.id asc` : sql`${chave} desc, c.id desc`;
  const depois =
    alvo === null
      ? sql`true`
      : crescente
        ? sql`(${chave}, c.id) > (${alvo.instante}::timestamptz, ${alvo.id}::uuid)`
        : sql`(${chave}, c.id) < (${alvo.instante}::timestamptz, ${alvo.id}::uuid)`;
  const linhas = await porta(
    sessaoId,
    async (tx) => {
      const r = await tx.execute(sql`
        select c.id::text as id,
               substr(c.id::text, 1, 8) as id_curto,
               c.criado_em::text as criado_em,
               c.moderado_em::text as moderado_em,
               c.motivo_moderacao as motivo,
               ${chave}::text as chave
          from admin.convite c
         where acervo.exigir_admin_mfa(${sessaoId}::uuid) is not null
           and c.origem = 'aberto'
           and ${situacao}
           and ${depois}
         order by ${ordem}
         limit ${tamanho + 1}`);
      return r.rows as Linha[];
    },
    { instantaneo: true },
  );
  const haMais = linhas.length > tamanho;
  const visiveis = haMais ? linhas.slice(0, tamanho) : linhas;
  const ultima = visiveis[visiveis.length - 1];
  return {
    itens: visiveis.map((l) => ({
      id: l.id,
      idCurto: l.id_curto,
      criadoEm: l.criado_em,
      moderadoEm: l.moderado_em,
      motivo: l.motivo,
    })),
    proximoCursor:
      haMais && ultima !== undefined
        ? codificarCursor({ instante: ultima.chave, id: ultima.id })
        : null,
  };
}

/** A fila para a tela: a guarda (Admin com segundo fator) vem ANTES de qualquer consulta. */
export async function listarCadastrosDoAdmin(
  filtro: Filtro,
  cursor: string | null = null,
): Promise<PaginaDaFilaDeCadastros> {
  const sessao = await exigirAdmin();
  return lerFilaDeCadastros(sessao.sessao.id, filtro, { cursor });
}

/** Quantos cadastros esperam o Admin (AD6-34); sem segundo fator é 0. */
export async function contarCadastrosAguardandoComSessao(
  sessaoId: string,
  { porta = comAdmin }: { porta?: Porta } = {},
): Promise<number> {
  return porta(
    sessaoId,
    async (tx) => {
      const r = await tx.execute(sql`
        select count(*)::int as n
          from admin.convite c
         where acervo.exigir_admin_mfa(${sessaoId}::uuid) is not null
           and c.origem = 'aberto'
           and c.moderacao = 'aguardando_admin'
           and c.estado in ('pendente', 'aceito')`);
      return (r.rows[0] as { n: number } | undefined)?.n ?? 0;
    },
    { instantaneo: true },
  );
}

export type ContagemPorFiltro = Record<Filtro, number>;

/** As três contagens dos filtros da fila (UI-SPEC tela 7), numa consulta só; mesmos critérios das listas. Sem segundo fator: zero. */
export async function contarCadastrosPorFiltroComSessao(
  sessaoId: string,
  { porta = comAdmin }: { porta?: Porta } = {},
): Promise<ContagemPorFiltro> {
  return porta(
    sessaoId,
    async (tx) => {
      const r = await tx.execute(sql`
        select count(*) filter (where c.moderacao = 'aguardando_admin' and c.estado in ('pendente', 'aceito'))::int as aguardando,
               count(*) filter (where c.moderacao = 'aprovada')::int as aprovadas,
               count(*) filter (where c.moderacao = 'recusada')::int as recusadas
          from admin.convite c
         where acervo.exigir_admin_mfa(${sessaoId}::uuid) is not null
           and c.origem = 'aberto'`);
      const l = r.rows[0] as Partial<ContagemPorFiltro> | undefined;
      return {
        aguardando: l?.aguardando ?? 0,
        aprovadas: l?.aprovadas ?? 0,
        recusadas: l?.recusadas ?? 0,
      };
    },
    { instantaneo: true },
  );
}

/** A contagem da entrada da Administração: a guarda vem antes de qualquer consulta. */
export async function contarCadastrosAguardando(): Promise<number> {
  const sessao = await exigirAdmin();
  return contarCadastrosAguardandoComSessao(sessao.sessao.id);
}

/**
 * O e-mail de UMA linha do cadastro aberto, por pedido. `null` para id que não é uuid, convite `admin`, id inexistente ou sessão sem
 * segundo fator (nunca distingue os casos). O chamador (`?ver=<id>`) é quem decide mostrar.
 */
export async function lerEmailDoCadastro(
  sessaoId: string,
  conviteId: string,
  { porta = comAdmin }: { porta?: Porta } = {},
): Promise<string | null> {
  const id = typeof conviteId === "string" ? conviteId.toLowerCase() : "";
  if (!UUID.test(id)) return null;
  return porta(
    sessaoId,
    async (tx) => {
      const r = await tx.execute(sql`
        select c.email_norm
          from admin.convite c
         where acervo.exigir_admin_mfa(${sessaoId}::uuid) is not null
           and c.id = ${id}::uuid
           and c.origem = 'aberto'`);
      return (r.rows[0] as { email_norm: string } | undefined)?.email_norm ?? null;
    },
    { instantaneo: true },
  );
}
