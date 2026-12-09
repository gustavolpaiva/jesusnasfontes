import { sql } from "drizzle-orm";
import { comEstudante } from "@/db/com-estudante";
import { type SituacaoDoRetorno, situacaoDoRetorno } from "./situacao";

// A leitura dos PRÓPRIOS Retornos, com a decisão e o motivo (RET-06; AD6-03; T-06-21). Molde de `propostas-de-fonte/minhas.ts`.
// Tudo passa por `comEstudante` (RLS forçada): `dono_ve` no Retorno e na decisão; o filtro por Estudante no SQL é só um cinto.
// A situação é DERIVADA (pendente = ausência de decisão), nunca gravada. O SQL lista as colunas uma a uma: nunca `por` (o Admin que
// decidiu). O texto do Retorno e o motivo da decisão são dados pessoais e não confiáveis: atravessam só como dado, e nenhum erro daqui
// os carrega. Datas saem como `Date` (a formatação em horário de Brasília é da tela, plano 06-15). Sem rede, sem arquivo.

type Porta = typeof comEstudante;

export const POR_PAGINA = 20;

export type { SituacaoDoRetorno };

export type DecisaoDoRetornoDoEstudante = {
  decisao: "acatado" | "recusado";
  motivo: string;
  decididoEm: Date;
};

export type RetornoDoEstudante = {
  id: string;
  criadoEm: Date;
  tipo: string;
  alvo: string;
  texto: string;
  referencia: string | null;
  origem: string;
  situacao: SituacaoDoRetorno;
  decisao: DecisaoDoRetornoDoEstudante | null;
};

export type PaginaDeMeusRetornos = {
  retornos: RetornoDoEstudante[];
  proximoCursor: string | null;
};

// A situação vem de `situacaoDoRetorno`; aqui só se estreita o texto lido do banco ao tipo da decisão.
function decisaoLida(decisao: string | null): "acatado" | "recusado" | null {
  if (decisao === null || decisao === "acatado" || decisao === "recusado") return decisao;
  throw new Error("decisão fora da lista");
}

// O cursor é (instante com toda a precisão do banco, id) em base64url; vem do navegador, então é validado ANTES de a porta do banco abrir.
// A validação é por FATO, não só por forma: dia que existe no mês (ano bissexto inclusive), hora 00-23, minuto e segundo 00-59 e deslocamento
// até 15:59 (o limite do `timestamptz` do banco; acima dele o banco recusa a conversão). Tudo o que a própria paginação emite passa.
// debt: cópia do validador de `propostas-de-fonte/minhas.ts` (não exportado; a Fase 5 não se edita): extrair para um módulo comum quando houver 3º uso.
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
  criado_em_txt: string;
  criado_em_iso: string;
  tipo: string;
  alvo: string;
  texto: string;
  referencia: string | null;
  origem: string;
  decisao: string | null;
  decisao_motivo: string | null;
  decidido_em_iso: string | null;
};

/**
 * Uma página dos Retornos do Estudante, do mais novo para o mais antigo. `cursor` é o `proximoCursor` da página anterior; cursor
 * adulterado lança "cursor inválido" (texto fixo) antes de qualquer consulta. Erro de banco sobe como erro.
 */
export async function listarMeusRetornos(
  estudanteId: string,
  cursor?: string | null,
  { porta = comEstudante }: { porta?: Porta } = {},
): Promise<PaginaDeMeusRetornos> {
  const alvo = cursor ? lerCursor(cursor) : null;
  const depoisDe = alvo
    ? sql`and (r.criado_em, r.id) < (${alvo.em}::timestamptz, ${alvo.id}::uuid)`
    : sql``;

  return porta(
    estudanteId,
    async (tx) => {
      const r = await tx.execute<Linha>(sql`
        select r.id::text as id, r.criado_em::text as criado_em_txt,
               to_char(r.criado_em at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as criado_em_iso,
               r.tipo, r.alvo, r.texto, r.referencia, r.origem,
               d.decisao as decisao, d.motivo as decisao_motivo,
               to_char(d.decidido_em at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as decidido_em_iso
        from privado.retorno r
        left join admin.decisao_de_retorno d on d.retorno_id = r.id
        where r.estudante_id = ${estudanteId}::uuid ${depoisDe}
        order by r.criado_em desc, r.id desc
        limit ${POR_PAGINA + 1}`);
      const linhas = r.rows;
      const haMais = linhas.length > POR_PAGINA;
      const visiveis = haMais ? linhas.slice(0, POR_PAGINA) : linhas;
      const ultima = visiveis[visiveis.length - 1];
      return {
        retornos: visiveis.map((l) => {
          const decisao = decisaoLida(l.decisao);
          return {
            id: l.id,
            criadoEm: new Date(l.criado_em_iso),
            tipo: l.tipo,
            alvo: l.alvo,
            texto: l.texto,
            referencia: l.referencia,
            origem: l.origem,
            situacao: situacaoDoRetorno(decisao),
            decisao:
              decisao !== null && l.decisao_motivo !== null && l.decidido_em_iso !== null
                ? {
                    decisao,
                    motivo: l.decisao_motivo,
                    decididoEm: new Date(l.decidido_em_iso),
                  }
                : null,
          };
        }),
        proximoCursor:
          haMais && ultima
            ? Buffer.from(`${ultima.criado_em_txt}|${ultima.id}`, "utf8").toString("base64url")
            : null,
      };
    },
    { instantaneo: true },
  );
}
