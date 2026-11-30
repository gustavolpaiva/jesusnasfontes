import { sql } from "drizzle-orm";
import { z } from "zod";
import { comAdmin } from "@/db/com-admin";
import { ErroDeBanco } from "@/db/erro-banco";
import { registrarErro } from "@/lib/registro";
import { decompor, LIVROS } from "@/modules/referencias";

// A porta de aplicação da revisão da Ligação inferida do Mapa (MAPA-09, D-06; plano 03-37). A ÚNICA função que ela chama é
// `acervo.mapa_revisar_ligacao` (migração 0043), por `comAdmin`: o banco reexige o Admin com segundo fator, trava a Ligação,
// confere o hash que o Admin LEU e grava confirmar, corrigir ou remover como estado da linha. Esta camada só traduz o resultado
// e o código do erro. NÃO há diretiva de Server Action aqui de propósito: nada daqui pode ser chamado pelo navegador; as ações
// (`acoes-revisao.ts`) é que a importam, depois de provar o Admin pela sessão.
//
// O que sai daqui é só um código fechado (`CodigoDeRevisao`). O erro do banco nunca sobe com texto, e nada do que identifica a
// Ligação (id, hash, alvo) nem a sessão vai ao registro: a única linha de log é o rótulo da operação, o código e a classe do erro
// (`registrarErro`).
//
// Sobre a dica `ligacao_mudou` da função: a camada de banco a descarta de propósito (`ErroDeBanco` só carrega o SQLSTATE e o nome
// da restrição), então o código vem do SQLSTATE. A função só levanta 40001 com essa dica, e em READ COMMITTED o Postgres não
// produz 40001 por conta própria: 40001 aqui é sempre "a Ligação mudou depois que o Admin a abriu".

export type AcaoDeRevisao = "confirmar" | "corrigir" | "remover";

/** O alvo novo de uma correção: o id textual de um Tema, ou o intervalo de chaves (BBCCCVVV) de uma Passagem. */
export type AlvoNovo = { b_id: string } | { b_inicio: number; b_fim: number };

export type PedidoDeRevisao = {
  id: string;
  acao: AcaoDeRevisao;
  /** O hash da Ligação que o navegador LEU: o banco o confere com a linha travada. */
  hash: string;
  /** Só em `corrigir`; nas outras ações o banco o recusa. */
  novoAlvo?: AlvoNovo;
};

export type CodigoDeRevisao =
  | "segundo_fator"
  | "mudou"
  | "revisao_mais_recente"
  | "invalido"
  | "falha";

export type EstadoDeRevisao = "nao_revisada" | "confirmada" | "corrigida" | "removida";

export type ValorAnterior = { b_id: string } | { b_inicio: number; b_fim: number };

export type ResultadoDeRevisao =
  | {
      ok: true;
      estado: EstadoDeRevisao;
      revisadoEm: Date;
      /** A PRIMEIRA inferência do método, quando a Ligação já foi corrigida; senão `null`. */
      valorAnterior: ValorAnterior | null;
      /** O valor anterior em palavras para a tela ("Antes: ..."): nome do Tema ou a Passagem por extenso. */
      rotuloAnterior: string | null;
      /** O hash NOVO da Ligação, calculado pelo banco. */
      hash: string;
    }
  | { ok: false; codigo: CodigoDeRevisao };

/** SQLSTATE → código que a tela sabe explicar. O que não é conhecido é `falha`. */
export function codigoDoErroDeRevisao(erro: unknown): CodigoDeRevisao {
  if (!(erro instanceof ErroDeBanco)) return "falha";
  switch (erro.code) {
    case "42501":
      return "segundo_fator";
    case "40001":
      return "mudou";
    case "22023":
      return "invalido";
    // A ordem de trava da função (Tema antes da Ligação) evita o deadlock com a carga. Se um escapar, outra transação ganhou
    // a Ligação e esta foi abortada sem escrever: há uma revisão mais recente.
    case "40P01":
      return "revisao_mais_recente";
    default:
      return "falha";
  }
}

const saidaDaFuncao = z.object({
  estado_revisao: z.enum(["nao_revisada", "confirmada", "corrigida", "removida"]),
  revisado_em: z.string().min(1),
  valor_anterior: z
    .union([
      z.object({ b_id: z.string() }).strict(),
      z.object({ b_inicio: z.number().int(), b_fim: z.number().int() }).strict(),
    ])
    .nullable(),
  conteudo_hash: z.string().min(1),
});

/** "Marcos 6:32-44": a Passagem por extenso, só do que o intervalo de chaves diz (nenhum texto de Passagem). */
function passagemPorExtenso(inicio: number, fim: number): string | null {
  try {
    const a = decompor(inicio);
    const b = decompor(fim);
    const livro = LIVROS[a.livro - 1];
    if (livro === undefined || a.livro !== b.livro) return null;
    if (a.capitulo === b.capitulo && a.versiculo === b.versiculo)
      return `${livro.nome} ${a.capitulo}:${a.versiculo}`;
    if (a.capitulo === b.capitulo)
      return `${livro.nome} ${a.capitulo}:${a.versiculo}-${b.versiculo}`;
    return `${livro.nome} ${a.capitulo}:${a.versiculo} a ${b.capitulo}:${b.versiculo}`;
  } catch {
    return null;
  }
}

/** Chama a função do banco numa transação do Admin e, na MESMA transação, dá nome ao valor anterior. */
async function chamar(sessaoId: string, pedido: PedidoDeRevisao): Promise<ResultadoDeRevisao> {
  const alvo = pedido.novoAlvo === undefined ? null : JSON.stringify(pedido.novoAlvo);
  return comAdmin(sessaoId, async (tx) => {
    const r = await tx.execute(
      sql`select acervo.mapa_revisar_ligacao(${sessaoId}::uuid, ${pedido.id}::uuid, ${pedido.acao}, ${pedido.hash}, ${alvo}::jsonb) as r`,
    );
    const lida = saidaDaFuncao.parse((r.rows[0] as { r?: unknown } | undefined)?.r);
    const anterior = lida.valor_anterior;
    let rotuloAnterior: string | null = null;
    if (anterior !== null && "b_id" in anterior) {
      const t = await tx.execute(
        sql`select nome_pt from acervo.mapa_tema where id = ${anterior.b_id}`,
      );
      const nome = (t.rows[0] as { nome_pt?: unknown } | undefined)?.nome_pt;
      // Tema que sumiu do vocabulário: o id textual (lista fechada, nada de pessoa) diz o que era.
      rotuloAnterior = typeof nome === "string" && nome !== "" ? nome : anterior.b_id;
    } else if (anterior !== null) {
      rotuloAnterior = passagemPorExtenso(anterior.b_inicio, anterior.b_fim);
    }
    const revisadoEm = new Date(lida.revisado_em);
    if (Number.isNaN(revisadoEm.getTime())) throw new Error("data de revisão ilegível");
    return {
      ok: true,
      estado: lida.estado_revisao,
      revisadoEm,
      valorAnterior: anterior,
      rotuloAnterior,
      hash: lida.conteudo_hash,
    } satisfies ResultadoDeRevisao;
  });
}

/**
 * O Admin confirmou, corrigiu ou removeu UMA Ligação inferida, para o hash que ele viu. O banco decide; aqui só se traduz.
 * Nunca lança por erro de banco: devolve `{ ok: false, codigo }`.
 */
export async function revisarLigacao(
  sessaoId: string,
  pedido: PedidoDeRevisao,
): Promise<ResultadoDeRevisao> {
  try {
    return await chamar(sessaoId, pedido);
  } catch (erro) {
    const codigo = codigoDoErroDeRevisao(erro);
    // Só o que não é conhecido vai ao registro, e só com o rótulo da operação (nunca id, hash, alvo nem sessão).
    if (codigo === "falha") registrarErro("mapa-revisar-ligacao", erro);
    return { ok: false, codigo };
  }
}

// Revisões em andamento NESTE processo, por (sessão, Ligação, hash). Não substitui o banco (que serializa por `for update` e recusa o
// hash velho, e é quem vale entre processos e abas): evita que dois cliques no mesmo quadro cheguem juntos ao banco e que o
// segundo gaste uma transação e uma espera de trava à toa.
const emAndamento = new Set<string>();

/**
 * Como `revisarLigacao`, mas o mesmo (sessão, Ligação, hash) não roda duas vezes AO MESMO TEMPO neste processo: a segunda chamada
 * devolve `mudou` sem tocar o banco (a primeira, se vencer, troca o hash; a Ligação que o Admin viu já não é a mesma). A chave sai
 * quando a primeira termina, com sucesso ou erro. Este é o ponto de entrada das Server Actions.
 */
export async function revisarLigacaoUmaVez(
  sessaoId: string,
  pedido: PedidoDeRevisao,
): Promise<ResultadoDeRevisao> {
  const chave = `${sessaoId}|${pedido.id}|${pedido.hash}`;
  if (emAndamento.has(chave)) return { ok: false, codigo: "mudou" };
  emAndamento.add(chave);
  try {
    return await revisarLigacao(sessaoId, pedido);
  } finally {
    emAndamento.delete(chave);
  }
}
