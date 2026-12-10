import { sql } from "drizzle-orm";
import { comAdmin } from "@/db/com-admin";
import { comEstudante, type Tx } from "@/db/com-estudante";

// O crédito opcional a quem propôs a Fonte (pedido do dono, 10/12/2026; migração 0065). O NOME mora só em `privado.credito_de_proposta`
// (ausência de linha = anônimo): o Estudante lê, grava e apaga o PRÓPRIO (RLS `dono_*`), o Admin com segundo fator lê e apaga o pedido de
// qualquer um (`admin_le`, `admin_zera`) e a página pública o lê só pela função `acervo.credito_da_ficha`. O nome é dado pessoal e texto
// de terceiro: atravessa como dado, nunca em log nem em erro; este módulo nunca lê `message` de erro.

type PortaDoEstudante = typeof comEstudante;
type PortaDoAdmin = typeof comAdmin;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** O que a página pública da ficha mostra: `nome` nulo = "um estudante"; a ausência do objeto = ficha que não veio de Proposta. */
export type CreditoDaFicha = { nome: string | null };

/**
 * Lê o crédito da ficha DENTRO da transação de leitura da página (mesmo instantâneo). Devolve `null` quando a ficha não veio de uma
 * Proposta, não está ligada à tarefa de origem ou não está visível; a função do banco decide, a aplicação não repete a regra.
 */
export async function lerCreditoDaFicha(tx: Tx, fonteId: string): Promise<CreditoDaFicha | null> {
  const r = await tx.execute(
    sql`select veio_de_proposta, nome from acervo.credito_da_ficha(${fonteId}::uuid)`,
  );
  const linha = r.rows[0] as { veio_de_proposta?: unknown; nome?: unknown } | undefined;
  if (linha === undefined || linha.veio_de_proposta !== true) return null;
  return { nome: typeof linha.nome === "string" && linha.nome !== "" ? linha.nome : null };
}

export type CreditoDoEstudante = {
  propostaId: string;
  nome: string;
  titulo: string;
  autor: string;
  /** `aprovada`, `recusada` ou `pendente` (derivada: sem decisão = pendente). */
  situacao: "pendente" | "aprovada" | "recusada";
};

type LinhaDoCredito = {
  proposta_id: string;
  nome: string;
  titulo: string;
  autor: string;
  decisao: string | null;
};

/** Itens por página das duas listas (Conta e origem da ficha): a página nunca esconde um item, o "Mostrar mais" leva ao resto. */
export const TAMANHO_DA_PAGINA = 50;

// Cursor estável `(criada_em, id)` no molde da fila de Retornos: o instante vai como TEXTO do banco (microssegundos, sem passar por Date),
// em base64url, e é validado inteiro (forma do instante e uuid) antes de virar parâmetro. Cursor adulterado = primeira página.
const INSTANTE = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(\.\d{1,6})?[+-]\d{2}(:\d{2})?$/;

type Cursor = { quando: string; id: string };

function codificarCursor(quando: string, id: string): string {
  return Buffer.from(`${quando}|${id}`, "utf8").toString("base64url");
}

function lerCursor(bruto: unknown): Cursor | null {
  if (typeof bruto !== "string" || bruto.length === 0 || bruto.length > 120) return null;
  if (!/^[A-Za-z0-9_-]+$/.test(bruto)) return null;
  const texto = Buffer.from(bruto, "base64url").toString("utf8");
  const partes = texto.split("|");
  if (partes.length !== 2) return null;
  const [quando, id] = partes as [string, string];
  if (!INSTANTE.test(quando) || !UUID.test(id)) return null;
  return { quando, id: id.toLowerCase() };
}

export type PaginaDeCreditos = { itens: CreditoDoEstudante[]; proximoCursor: string | null };

/**
 * Os créditos que o Estudante pediu e ainda valem (a mais nova primeiro), em páginas: nenhum fica inalcançável. Só os DELE: a RLS o
 * garante e o filtro é um cinto. Sem `cursor` (ou com cursor inválido) devolve a primeira página.
 */
export async function listarMeusCreditos(
  estudanteId: string,
  {
    porta = comEstudante,
    cursor = null,
  }: { porta?: PortaDoEstudante; cursor?: string | null } = {},
): Promise<PaginaDeCreditos> {
  const c = lerCursor(cursor);
  return porta(
    estudanteId,
    async (tx) => {
      const r = await tx.execute(sql`
        select c.proposta_id::text as proposta_id, c.nome, p.titulo, p.autor, d.decisao,
               p.criada_em::text as quando
          from privado.credito_de_proposta c
          join privado.proposta_de_fonte p on p.id = c.proposta_id
          left join admin.decisao_de_proposta_de_fonte d on d.proposta_id = p.id
         where c.estudante_id = ${estudanteId}::uuid
           and (${c === null}::boolean
                or (p.criada_em, p.id) < (${c?.quando ?? "1970-01-01 00:00:00+00"}::timestamptz, ${c?.id ?? "00000000-0000-0000-0000-000000000000"}::uuid))
         order by p.criada_em desc, p.id desc
         limit ${TAMANHO_DA_PAGINA + 1}`);
      const linhas = r.rows as (LinhaDoCredito & { quando: string })[];
      const pagina = linhas.slice(0, TAMANHO_DA_PAGINA);
      const ultima = pagina[pagina.length - 1];
      return {
        itens: pagina.map((l) => ({
          propostaId: l.proposta_id,
          nome: l.nome,
          titulo: l.titulo,
          autor: l.autor,
          situacao: l.decisao === "aprovada" || l.decisao === "recusada" ? l.decisao : "pendente",
        })),
        proximoCursor:
          linhas.length > TAMANHO_DA_PAGINA && ultima !== undefined
            ? codificarCursor(ultima.quando, ultima.proposta_id)
            : null,
      };
    },
    { instantaneo: true },
  );
}

export type ResultadoDaRetirada = { ok: true; havia: boolean } | { ok: false; motivo: "invalida" };

/**
 * Retira o crédito de UMA Proposta do Estudante (a Proposta passa a ser anônima). Idempotente: sem crédito, `havia: false`. O `delete`
 * é filtrado pela política `dono_retira`: o id de outra pessoa apaga zero linhas, sem erro e sem revelar que existe.
 */
export async function retirarMeuCredito(
  estudanteId: string,
  propostaId: unknown,
  { porta = comEstudante }: { porta?: PortaDoEstudante } = {},
): Promise<ResultadoDaRetirada> {
  if (typeof propostaId !== "string" || !UUID.test(propostaId)) {
    return { ok: false, motivo: "invalida" };
  }
  const havia = await porta(estudanteId, async (tx) => {
    const r = await tx.execute(
      sql`delete from privado.credito_de_proposta where proposta_id = ${propostaId.toLowerCase()}::uuid returning proposta_id`,
    );
    return r.rows.length > 0;
  });
  return { ok: true, havia };
}

/**
 * O Admin recusa só o crédito pedido (nome inadequado), sem recusar a Fonte: apaga a linha pela política `admin_zera` (exige o segundo
 * fator na sessão). Idempotente.
 */
export async function zerarCreditoPedido(
  sessaoId: string,
  propostaId: unknown,
  { porta = comAdmin }: { porta?: PortaDoAdmin } = {},
): Promise<ResultadoDaRetirada> {
  if (typeof propostaId !== "string" || !UUID.test(propostaId)) {
    return { ok: false, motivo: "invalida" };
  }
  const havia = await porta(sessaoId, async (tx) => {
    const r = await tx.execute(
      sql`delete from privado.credito_de_proposta where proposta_id = ${propostaId.toLowerCase()}::uuid returning proposta_id`,
    );
    return r.rows.length > 0;
  });
  return { ok: true, havia };
}

export type TarefaParaLigar = {
  id: string;
  titulo: string;
  autor: string;
  edicao: string;
  /** O nome pedido para o crédito, ou `null` (anônimo). */
  creditoNome: string | null;
};

export type OrigemDaFicha = {
  /** A tarefa já ligada a esta ficha, se houver. */
  ligada: (TarefaParaLigar & { deProposta: boolean }) | null;
  /**
   * As tarefas de Proposta aprovada ainda sem ficha, para o Admin escolher (a mais nova primeiro), UMA PÁGINA por vez. Com a ficha já
   * ligada vem vazia: a tela não oferece ligação nova, que sempre falharia.
   */
  disponiveis: TarefaParaLigar[];
  /** Cursor da próxima página das disponíveis, ou `null` quando acabaram. */
  proximoCursor: string | null;
};

type LinhaDaTarefa = {
  id: string;
  titulo: string;
  autor: string;
  edicao: string;
  credito_nome: string | null;
  de_proposta: boolean;
  fonte_id: string | null;
  quando: string;
};

/**
 * Lê a origem de uma ficha para o Admin: a tarefa ligada (consultada À PARTE, sempre mostrada) e, só quando não há ligada, as que esperam
 * ficha, em páginas por cursor. Sem segundo fator, a política devolve zero linhas.
 */
export async function lerOrigemDaFicha(
  sessaoId: string,
  fonteId: string,
  { porta = comAdmin, cursor = null }: { porta?: PortaDoAdmin; cursor?: string | null } = {},
): Promise<OrigemDaFicha> {
  const c = lerCursor(cursor);
  return porta(
    sessaoId,
    async (tx) => {
      const paraTarefa = (l: LinhaDaTarefa): TarefaParaLigar => ({
        id: l.id,
        titulo: l.titulo,
        autor: l.autor,
        edicao: l.edicao,
        creditoNome: l.credito_nome,
      });
      const achada = await tx.execute(sql`
        select t.id::text as id, t.titulo, t.autor, t.edicao, c.nome as credito_nome, t.de_proposta,
               t.fonte_id::text as fonte_id, t.criada_em::text as quando
          from admin.tarefa_de_ficha t
          left join privado.credito_de_proposta c on c.proposta_id = t.proposta_id
         where t.fonte_id = ${fonteId}::uuid
         limit 1`);
      const ligada = (achada.rows as LinhaDaTarefa[])[0];
      if (ligada !== undefined) {
        return {
          ligada: { ...paraTarefa(ligada), deProposta: ligada.de_proposta },
          disponiveis: [],
          proximoCursor: null,
        };
      }
      const r = await tx.execute(sql`
        select t.id::text as id, t.titulo, t.autor, t.edicao, c.nome as credito_nome, t.de_proposta,
               t.fonte_id::text as fonte_id, t.criada_em::text as quando
          from admin.tarefa_de_ficha t
          left join privado.credito_de_proposta c on c.proposta_id = t.proposta_id
         where t.fonte_id is null and t.de_proposta
           and (${c === null}::boolean
                or (t.criada_em, t.id) < (${c?.quando ?? "1970-01-01 00:00:00+00"}::timestamptz, ${c?.id ?? "00000000-0000-0000-0000-000000000000"}::uuid))
         order by t.criada_em desc, t.id desc
         limit ${TAMANHO_DA_PAGINA + 1}`);
      const linhas = r.rows as LinhaDaTarefa[];
      const pagina = linhas.slice(0, TAMANHO_DA_PAGINA);
      const ultima = pagina[pagina.length - 1];
      return {
        ligada: null,
        disponiveis: pagina.map(paraTarefa),
        proximoCursor:
          linhas.length > TAMANHO_DA_PAGINA && ultima !== undefined
            ? codificarCursor(ultima.quando, ultima.id)
            : null,
      };
    },
    { instantaneo: true },
  );
}

export type ResultadoDaLigacao =
  | { ok: true }
  | { ok: false; motivo: "segundo-fator" | "invalida" | "ja-ligada" | "inexistente" | "falha" };

const CODIGO = /^[A-Za-z0-9_]{1,32}$/;

function codigoDe(erro: unknown): string | undefined {
  let atual: unknown = erro;
  for (let i = 0; i < 5 && atual !== null && typeof atual === "object"; i++) {
    const c = (atual as { code?: unknown }).code;
    if (typeof c === "string" && CODIGO.test(c)) return c;
    atual = (atual as { cause?: unknown }).cause;
  }
  return undefined;
}

/** Liga a tarefa de ficha à ficha publicada (a ÚNICA porta é `admin.ligar_tarefa_de_ficha`). Traduz só o SQLSTATE. */
export async function ligarTarefaAFicha(
  sessaoId: string,
  tarefaId: unknown,
  fonteId: unknown,
  { porta = comAdmin }: { porta?: PortaDoAdmin } = {},
): Promise<ResultadoDaLigacao> {
  if (
    typeof tarefaId !== "string" ||
    typeof fonteId !== "string" ||
    !UUID.test(tarefaId) ||
    !UUID.test(fonteId)
  ) {
    return { ok: false, motivo: "invalida" };
  }
  try {
    await porta(sessaoId, async (tx) => {
      await tx.execute(
        sql`select admin.ligar_tarefa_de_ficha(${sessaoId}::uuid, ${tarefaId.toLowerCase()}::uuid, ${fonteId.toLowerCase()}::uuid)`,
      );
    });
    return { ok: true };
  } catch (erro) {
    switch (codigoDe(erro)) {
      case "42501":
        return { ok: false, motivo: "segundo-fator" };
      case "40001":
      case "23505":
        return { ok: false, motivo: "ja-ligada" };
      case "P0002":
        return { ok: false, motivo: "inexistente" };
      default:
        return { ok: false, motivo: "falha" };
    }
  }
}
