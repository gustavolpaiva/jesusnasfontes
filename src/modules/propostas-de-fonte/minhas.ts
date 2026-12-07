import { sql } from "drizzle-orm";
import { comEstudante } from "@/db/com-estudante";
import { type SituacaoDaProposta, situacaoDaProposta } from "./situacao";

// A leitura das PRÓPRIAS Propostas de fonte, com a decisão (PROP-05; AD5-02, AD5-06, AD5-07; T-05-38, T-05-39).
// Tudo passa por `comEstudante` (RLS forçada): `dono_ve` na Proposta e na decisão; o filtro por Estudante no SQL é só um cinto.
// A situação é DERIVADA (pendente = ausência de decisão), nunca gravada. O SQL lista as colunas uma a uma: nunca `por` (o Admin que
// decidiu) e nunca `admin.tarefa_de_ficha`. O texto da Proposta e o motivo da decisão são dados pessoais e não confiáveis: atravessam
// só como dado, e nenhum erro daqui os carrega. Este módulo não abre rede nem toca arquivo (a guarda estática vigia).

type Porta = typeof comEstudante;

export const POR_PAGINA = 20;

export type { SituacaoDaProposta };

export type DecisaoDaProposta = {
  decisao: "aprovada" | "recusada";
  motivo: string;
  /** ISO, UTC. */
  decididaEm: string;
};

export type PropostaDoEstudante = {
  id: string;
  /** ISO, UTC. */
  criadaEm: string;
  autor: string;
  titulo: string;
  edicao: string;
  motivo: string;
  endereco: string | null;
  origem: string;
  situacao: SituacaoDaProposta;
  decisao: DecisaoDaProposta | null;
};

export type PaginaDeMinhasPropostas = {
  propostas: PropostaDoEstudante[];
  proximoCursor: string | null;
};

// A situação vem de `situacaoDaProposta` (05-05); aqui só se estreita o texto lido do banco ao tipo da decisão.
function situacaoDaDecisao(decisao: string | null): SituacaoDaProposta {
  if (decisao !== null && decisao !== "aprovada" && decisao !== "recusada")
    throw new Error("decisão fora da lista");
  return situacaoDaProposta(decisao);
}

// O cursor é (instante com toda a precisão do banco, id) em base64url; vem do navegador, então é validado ANTES de a porta do banco abrir.
// A validação é por FATO, não só por forma: dia que existe no mês (ano bissexto inclusive), hora 00-23, minuto e segundo 00-59 e deslocamento
// até 15:59 (o limite do `timestamptz` do banco; acima dele o banco recusa a conversão). Tudo o que a própria paginação emite passa.
const FORMATO_DO_INSTANTE =
  /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2})(?:\.\d{1,6})?(?:[+-](\d{2})(?::(\d{2}))?)$/;
const FORMATO_DO_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const FORMATO_BASE64URL = /^[A-Za-z0-9_-]+$/;

function instanteExiste(em: string): boolean {
  const m = FORMATO_DO_INSTANTE.exec(em);
  if (!m) return false;
  const [ano, mes, dia, hora, minuto, segundo, dh, dm] = m
    .slice(1)
    .map((x) => (x === undefined ? 0 : Number(x)));
  if (ano === undefined || mes === undefined || dia === undefined) return false;
  if (ano < 1 || mes < 1 || mes > 12 || dia < 1) return false;
  const diasDoMes = new Date(Date.UTC(2000, mes, 0)).getUTCDate();
  const bissexto = (ano % 4 === 0 && ano % 100 !== 0) || ano % 400 === 0;
  if (dia > (mes === 2 && !bissexto ? 28 : diasDoMes)) return false;
  if ((hora ?? 99) > 23 || (minuto ?? 99) > 59 || (segundo ?? 99) > 59) return false;
  return (dh ?? 99) <= 15 && (dm ?? 99) <= 59;
}

function lerCursor(cursor: string): { em: string; id: string } {
  if (!FORMATO_BASE64URL.test(cursor)) throw new Error("cursor inválido");
  const texto = Buffer.from(cursor, "base64url").toString("utf8");
  const partes = texto.split("|");
  const [em, id] = partes;
  if (
    partes.length !== 2 ||
    em === undefined ||
    id === undefined ||
    !instanteExiste(em) ||
    !FORMATO_DO_ID.test(id)
  )
    throw new Error("cursor inválido");
  return { em, id };
}

type Linha = {
  id: string;
  criada_em_txt: string;
  criada_em_iso: string;
  autor: string;
  titulo: string;
  edicao: string;
  motivo: string;
  endereco: string | null;
  origem: string;
  decisao: string | null;
  decisao_motivo: string | null;
  decidida_em_iso: string | null;
};

/**
 * Uma página das Propostas do Estudante, da mais nova para a mais antiga. `cursor` é o `proximoCursor` da página anterior; cursor
 * adulterado lança "cursor inválido" (texto fixo) antes de qualquer consulta. Erro de banco sobe como erro.
 */
export async function listarMinhasPropostas(
  estudanteId: string,
  cursor?: string | null,
  { porta = comEstudante }: { porta?: Porta } = {},
): Promise<PaginaDeMinhasPropostas> {
  const alvo = cursor ? lerCursor(cursor) : null;
  const depoisDe = alvo
    ? sql`and (p.criada_em, p.id) < (${alvo.em}::timestamptz, ${alvo.id}::uuid)`
    : sql``;

  return porta(
    estudanteId,
    async (tx) => {
      const r = await tx.execute<Linha>(sql`
        select p.id::text as id, p.criada_em::text as criada_em_txt,
               to_char(p.criada_em at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as criada_em_iso,
               p.autor, p.titulo, p.edicao, p.motivo, p.endereco, p.origem,
               d.decisao as decisao, d.motivo as decisao_motivo,
               to_char(d.decidida_em at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as decidida_em_iso
        from privado.proposta_de_fonte p
        left join admin.decisao_de_proposta_de_fonte d on d.proposta_id = p.id
        where p.estudante_id = ${estudanteId}::uuid ${depoisDe}
        order by p.criada_em desc, p.id desc
        limit ${POR_PAGINA + 1}`);
      const linhas = r.rows;
      const haMais = linhas.length > POR_PAGINA;
      const visiveis = haMais ? linhas.slice(0, POR_PAGINA) : linhas;
      const ultima = visiveis[visiveis.length - 1];
      return {
        propostas: visiveis.map((l) => ({
          id: l.id,
          criadaEm: l.criada_em_iso,
          autor: l.autor,
          titulo: l.titulo,
          edicao: l.edicao,
          motivo: l.motivo,
          endereco: l.endereco,
          origem: l.origem,
          situacao: situacaoDaDecisao(l.decisao),
          decisao:
            l.decisao !== null && l.decisao_motivo !== null && l.decidida_em_iso !== null
              ? {
                  decisao: situacaoDaDecisao(l.decisao) as "aprovada" | "recusada",
                  motivo: l.decisao_motivo,
                  decididaEm: l.decidida_em_iso,
                }
              : null,
        })),
        proximoCursor:
          haMais && ultima
            ? Buffer.from(`${ultima.criada_em_txt}|${ultima.id}`, "utf8").toString("base64url")
            : null,
      };
    },
    { instantaneo: true },
  );
}
