import "server-only";
import { type SQL, sql } from "drizzle-orm";
import { comAdmin } from "@/db/com-admin";
import { exigirAdmin } from "@/modules/identidade/sessao";
import type { Origem } from "./campos";

// A leitura do Admin sobre as Propostas de fonte (PROP-03; AD5-02, AD5-07): a fila por situação e a contagem de pendentes.
//
// A Proposta é texto de terceiro e dado pessoal. O banco só a entrega a uma sessão de Admin com segundo fator (política `admin_le`,
// 0055); a pública daqui confere `exigirAdmin()` ANTES de qualquer consulta, e a consulta com a sessão (`lerFilaComSessao`) existe
// à parte para os testes provarem os cinco casos de sessão sem direito. O Estudante aparece só pelo identificador curto (8 primeiros
// caracteres hexadecimais do id): nenhuma junção com `auth."user"`, nunca e-mail nem o id completo.
//
// A situação é DERIVADA (sem decisão = pendente), nunca gravada. O texto da Proposta e o motivo atravessam como dado: nenhuma
// formatação, nenhum HTML, nunca em log nem em erro (este módulo não lê `message` de erro nenhum).

export const FILTROS = ["pendentes", "aprovadas", "recusadas"] as const;
export type Filtro = (typeof FILTROS)[number];

export type Situacao = "pendente" | "aprovada" | "recusada";

export const POR_PAGINA = 20;

export type PropostaNaFila = {
  id: string;
  /** 8 primeiros caracteres hexadecimais do id de quem propôs: o Admin distingue, não identifica. */
  idCurto: string;
  criadaEm: string;
  autor: string;
  titulo: string;
  edicao: string;
  motivo: string;
  endereco: string | null;
  origem: Origem;
  situacao: Situacao;
  decisao: { decisao: "aprovada" | "recusada"; motivo: string; decididaEm: string } | null;
  /** Só a aprovada gera o rascunho de ficha. */
  tarefaDeFicha: boolean;
  /** O nome que a pessoa pediu para o crédito público (0065), ou `null` (anônimo). O Admin o lê ANTES de aprovar para poder removê-lo. */
  creditoNome: string | null;
};

export type PaginaDaFila = { itens: PropostaNaFila[]; proximoCursor: string | null };

type Porta = typeof comAdmin;

const VAZIA: PaginaDaFila = { itens: [], proximoCursor: null };

/** Filtro vindo da URL (`?filtro=`): só a lista fechada vale; o resto é `pendentes`. */
export function lerFiltro(bruto: unknown): Filtro {
  return (FILTROS as readonly unknown[]).includes(bruto) ? (bruto as Filtro) : "pendentes";
}

// ───────────────────────── cursor ─────────────────────────
// (instante, id) em base64url. O instante é o texto do banco, com toda a precisão (o `Date` perderia os microssegundos). Vem do
// navegador: é validado inteiro (forma, calendário e uuid) antes de ir ao banco, e vai por parâmetro, nunca montado em SQL.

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
  criada_em: string;
  autor: string;
  titulo: string;
  edicao: string;
  motivo: string;
  endereco: string | null;
  origem: Origem;
  decisao: "aprovada" | "recusada" | null;
  decisao_motivo: string | null;
  decidida_em: string | null;
  tem_tarefa: boolean;
  credito_nome: string | null;
  chave: string;
};

function paraItem(l: Linha): PropostaNaFila {
  const decisao =
    l.decisao !== null && l.decisao_motivo !== null && l.decidida_em !== null
      ? { decisao: l.decisao, motivo: l.decisao_motivo, decididaEm: l.decidida_em }
      : null;
  return {
    id: l.id,
    idCurto: l.id_curto,
    criadaEm: l.criada_em,
    autor: l.autor,
    titulo: l.titulo,
    edicao: l.edicao,
    motivo: l.motivo,
    endereco: l.endereco,
    origem: l.origem,
    situacao: l.decisao ?? "pendente",
    decisao,
    tarefaDeFicha: l.decisao === "aprovada" && l.tem_tarefa,
    creditoNome: l.credito_nome ?? null,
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
  // Pendentes: da mais antiga para a mais nova. Decididas: da decisão mais recente para a mais antiga. Desempate pelo id.
  const situacao: SQL =
    filtro === "pendentes"
      ? sql`d.proposta_id is null`
      : filtro === "aprovadas"
        ? sql`d.decisao = 'aprovada'`
        : sql`d.decisao = 'recusada'`;
  const depois: SQL =
    alvo === null
      ? sql`true`
      : pendentes
        ? sql`(p.criada_em, p.id) > (${alvo.instante}::timestamptz, ${alvo.id}::uuid)`
        : sql`(d.decidida_em, p.id) < (${alvo.instante}::timestamptz, ${alvo.id}::uuid)`;
  const ordem: SQL = pendentes
    ? sql`p.criada_em asc, p.id asc`
    : sql`d.decidida_em desc, p.id desc`;
  const chave: SQL = pendentes ? sql`p.criada_em::text` : sql`d.decidida_em::text`;

  const linhas = await porta(
    sessaoId,
    async (tx) => {
      const r = await tx.execute(sql`
        select p.id::text as id,
               substr(p.estudante_id::text, 1, 8) as id_curto,
               p.criada_em::text as criada_em,
               p.autor, p.titulo, p.edicao, p.motivo, p.endereco, p.origem,
               d.decisao, d.motivo as decisao_motivo, d.decidida_em::text as decidida_em,
               (t.id is not null) as tem_tarefa,
               c.nome as credito_nome,
               ${chave} as chave
          from privado.proposta_de_fonte p
          left join admin.decisao_de_proposta_de_fonte d on d.proposta_id = p.id
          left join admin.tarefa_de_ficha t on t.proposta_id = p.id
          left join privado.credito_de_proposta c on c.proposta_id = p.id
         where ${situacao} and ${depois}
         order by ${ordem}
         limit ${POR_PAGINA + 1}`);
      return r.rows as Linha[];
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
export async function listarPropostasDoAdmin(
  filtro: Filtro,
  cursor: string | null,
): Promise<PaginaDaFila> {
  const sessao = await exigirAdmin();
  return lerFilaComSessao(sessao.sessao.id, filtro, cursor);
}

// ───────────────────────── contagem ─────────────────────────

/** Quantas Propostas esperam decisão. Sem Admin com segundo fator a política devolve zero linhas, então a contagem é 0. */
export async function contarPropostasDeFontePendentes(
  sessaoId: string,
  { porta = comAdmin }: { porta?: Porta } = {},
): Promise<number> {
  return porta(
    sessaoId,
    async (tx) => {
      const r = await tx.execute(sql`
        select count(*)::int as n
          from privado.proposta_de_fonte p
          left join admin.decisao_de_proposta_de_fonte d on d.proposta_id = p.id
         where d.proposta_id is null`);
      return (r.rows[0] as { n: number } | undefined)?.n ?? 0;
    },
    { instantaneo: true },
  );
}

/** A contagem da entrada da Administração: a guarda vem antes de qualquer consulta. */
export async function contarPropostasDeFontePendentesDoAdmin(): Promise<number> {
  const sessao = await exigirAdmin();
  return contarPropostasDeFontePendentes(sessao.sessao.id);
}
