import "server-only";
import { type SQL, sql } from "drizzle-orm";
import { comAdmin } from "@/db/com-admin";
import { exigirAdmin } from "@/modules/identidade/sessao";
import type { Alvo, Origem, Tipo } from "./campos";

// A leitura do Admin sobre os Retornos dos Estudantes (RET-04; AD6-03, AD6-06): a fila por situação e a contagem de pendentes.
//
// O Retorno é texto de terceiro e dado pessoal. O banco só o entrega a uma sessão de Admin com segundo fator (política `admin_le`,
// 0058); a pública daqui confere `exigirAdmin()` ANTES de qualquer consulta, e a consulta com a sessão (`lerFilaComSessao`) existe
// à parte para os testes provarem os casos de sessão sem direito. O Estudante aparece só pelo identificador curto (8 primeiros
// caracteres hexadecimais do id): nenhuma junção com `auth."user"`, nunca e-mail nem o id completo.
//
// A situação é DERIVADA (sem decisão = pendente), nunca gravada. O texto do Retorno e o motivo atravessam como dado: nenhuma
// formatação, nenhum HTML, nunca em log nem em erro (este módulo não lê `message` de erro nenhum).

export const FILTROS = ["pendentes", "acatados", "recusados"] as const;
export type Filtro = (typeof FILTROS)[number];

export type Situacao = "pendente" | "acatado" | "recusado";

export const POR_PAGINA = 20;

export type RetornoNaFila = {
  id: string;
  /** 8 primeiros caracteres hexadecimais do id de quem enviou: o Admin distingue, não identifica. */
  idCurto: string;
  criadoEm: string;
  tipo: Tipo;
  alvo: Alvo;
  texto: string;
  referencia: string | null;
  origem: Origem;
  situacao: Situacao;
  decisao: { decisao: "acatado" | "recusado"; motivo: string; decididoEm: string } | null;
};

export type PaginaDaFila = { itens: RetornoNaFila[]; proximoCursor: string | null };

type Porta = typeof comAdmin;

const VAZIA: PaginaDaFila = { itens: [], proximoCursor: null };

/** Filtro vindo da URL (`?filtro=`): só a lista fechada vale; o resto é `pendentes`. */
export function lerFiltro(bruto: unknown): Filtro {
  return (FILTROS as readonly unknown[]).includes(bruto) ? (bruto as Filtro) : "pendentes";
}

// ───────────────────────── cursor ─────────────────────────
// (instante, id) em base64url. O instante é o texto do banco, com toda a precisão (o `Date` perderia os microssegundos). Vem do
// navegador: é validado inteiro (forma, calendário e uuid) antes de ir ao banco, e vai por parâmetro, nunca montado em SQL.
// debt: o cursor é cópia do de `propostas-de-fonte/admin-leitura.ts` (não exportado; a Fase 5 não se edita). Extrair para um
// módulo comum quando uma terceira fila precisar dele (abstração só com 3 usos).

const INSTANTE =
  /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2})(?:\.\d{1,6})?([+-])(\d{2})(?::(\d{2}))?$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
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
  // O PostgreSQL aceita deslocamento de até 15:59 para cada lado.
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
    const texto = Buffer.from(bruto, "base64url").toString("utf8");
    const partes = texto.split("|");
    if (partes.length !== 2) return null;
    const [instante, id] = partes as [string, string];
    if (!calendarioValido(instante) || !UUID.test(id)) return null;
    return { instante, id };
  } catch {
    return null;
  }
}

// ───────────────────────── a fila ─────────────────────────

type Linha = {
  id: string;
  id_curto: string;
  criado_em: string;
  tipo: Tipo;
  alvo: Alvo;
  texto: string;
  referencia: string | null;
  origem: Origem;
  decisao: "acatado" | "recusado" | null;
  decisao_motivo: string | null;
  decidido_em: string | null;
  chave: string;
};

function paraItem(l: Linha): RetornoNaFila {
  const decisao =
    l.decisao !== null && l.decisao_motivo !== null && l.decidido_em !== null
      ? { decisao: l.decisao, motivo: l.decisao_motivo, decididoEm: l.decidido_em }
      : null;
  return {
    id: l.id,
    idCurto: l.id_curto,
    criadoEm: l.criado_em,
    tipo: l.tipo,
    alvo: l.alvo,
    texto: l.texto,
    referencia: l.referencia,
    origem: l.origem,
    situacao: l.decisao ?? "pendente",
    decisao,
  };
}

/**
 * Uma página da fila com o id de uma sessão de Admin. Sem Admin com segundo fator o banco devolve zero linhas (a política
 * `admin_le`). Cursor adulterado devolve a página vazia SEM consulta. Uma consulta só, em instantâneo único.
 * `porta` é injetável para os testes.
 */
export async function lerFilaComSessao(
  sessaoId: string,
  filtro: Filtro,
  cursor: string | null,
  { porta = comAdmin }: { porta?: Porta } = {},
): Promise<PaginaDaFila> {
  let alvo: Cursor | null = null;
  if (cursor !== null) {
    alvo = decodificarCursor(cursor);
    if (alvo === null) return VAZIA;
  }
  const pendentes = filtro === "pendentes";
  // Pendentes: do mais antigo para o mais novo. Decididos: da decisão mais recente para a mais antiga. Desempate pelo id.
  const situacao: SQL =
    filtro === "pendentes"
      ? sql`d.retorno_id is null`
      : filtro === "acatados"
        ? sql`d.decisao = 'acatado'`
        : sql`d.decisao = 'recusado'`;
  const depois: SQL =
    alvo === null
      ? sql`true`
      : pendentes
        ? sql`(r.criado_em, r.id) > (${alvo.instante}::timestamptz, ${alvo.id}::uuid)`
        : sql`(d.decidido_em, r.id) < (${alvo.instante}::timestamptz, ${alvo.id}::uuid)`;
  const ordem: SQL = pendentes
    ? sql`r.criado_em asc, r.id asc`
    : sql`d.decidido_em desc, r.id desc`;
  const chave: SQL = pendentes ? sql`r.criado_em::text` : sql`d.decidido_em::text`;

  const linhas = await porta(
    sessaoId,
    async (tx) => {
      const res = await tx.execute(sql`
        select r.id::text as id,
               substr(r.estudante_id::text, 1, 8) as id_curto,
               r.criado_em::text as criado_em,
               r.tipo, r.alvo, r.texto, r.referencia, r.origem,
               d.decisao, d.motivo as decisao_motivo, d.decidido_em::text as decidido_em,
               ${chave} as chave
          from privado.retorno r
          left join admin.decisao_de_retorno d on d.retorno_id = r.id
         where ${situacao} and ${depois}
         order by ${ordem}
         limit ${POR_PAGINA + 1}`);
      return res.rows as Linha[];
    },
    { instantaneo: true },
  );

  const haMais = linhas.length > POR_PAGINA;
  const visiveis = haMais ? linhas.slice(0, POR_PAGINA) : linhas;
  const ultima = visiveis[visiveis.length - 1];
  return {
    itens: visiveis.map(paraItem),
    proximoCursor:
      haMais && ultima !== undefined
        ? codificarCursor({ instante: ultima.chave, id: ultima.id })
        : null,
  };
}

/** A fila para a tela do Admin: a guarda (Admin com segundo fator) vem ANTES de qualquer consulta. */
export async function listarRetornosDoAdmin(
  filtro: Filtro,
  cursor: string | null,
): Promise<PaginaDaFila> {
  const sessao = await exigirAdmin();
  return lerFilaComSessao(sessao.sessao.id, filtro, cursor);
}

// ───────────────────────── contagem ─────────────────────────

/** Quantos Retornos esperam decisão. Sem Admin com segundo fator a política devolve zero linhas, então a contagem é 0. */
export async function contarRetornosPendentesComSessao(
  sessaoId: string,
  { porta = comAdmin }: { porta?: Porta } = {},
): Promise<number> {
  return porta(
    sessaoId,
    async (tx) => {
      const res = await tx.execute(sql`
        select count(*)::int as n
          from privado.retorno r
          left join admin.decisao_de_retorno d on d.retorno_id = r.id
         where d.retorno_id is null`);
      return (res.rows[0] as { n: number } | undefined)?.n ?? 0;
    },
    { instantaneo: true },
  );
}

export type ContagemPorFiltro = Record<Filtro, number>;

/** As três contagens dos filtros da fila (UI-SPEC tela 3), numa consulta só e no mesmo instantâneo. Sem direito: zero nos três. */
export async function contarRetornosPorFiltroComSessao(
  sessaoId: string,
  { porta = comAdmin }: { porta?: Porta } = {},
): Promise<ContagemPorFiltro> {
  return porta(
    sessaoId,
    async (tx) => {
      const res = await tx.execute(sql`
        select count(*) filter (where d.retorno_id is null)::int as pendentes,
               count(*) filter (where d.decisao = 'acatado')::int as acatados,
               count(*) filter (where d.decisao = 'recusado')::int as recusados
          from privado.retorno r
          left join admin.decisao_de_retorno d on d.retorno_id = r.id`);
      const l = res.rows[0] as Partial<ContagemPorFiltro> | undefined;
      return {
        pendentes: l?.pendentes ?? 0,
        acatados: l?.acatados ?? 0,
        recusados: l?.recusados ?? 0,
      };
    },
    { instantaneo: true },
  );
}

/** As três contagens para a tela do Admin: a guarda vem antes de qualquer consulta. */
export async function contarRetornosPorFiltro(): Promise<ContagemPorFiltro> {
  const sessao = await exigirAdmin();
  return contarRetornosPorFiltroComSessao(sessao.sessao.id);
}

/** A contagem da entrada da Administração: a guarda vem antes de qualquer consulta. */
export async function contarRetornosPendentes(): Promise<number> {
  const sessao = await exigirAdmin();
  return contarRetornosPendentesComSessao(sessao.sessao.id);
}
