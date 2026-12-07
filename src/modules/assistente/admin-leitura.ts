import { sql } from "drizzle-orm";
import { z } from "zod";
import { comAdmin } from "@/db/com-admin";
import { esquemaDaResposta } from "./contrato";
import { DIAS_DE_RETENCAO, deveGravar, type RespostaGravavel } from "./historico";

// A leitura das perguntas e respostas dos Estudantes pelo Admin (plano 04-31a; ASST-15; AD-01, AD-02; T-04-87, T-04-88). É dado pessoal de
// terceiros: o que alguém pergunta sobre fé revela crença. Por isso:
//
//   - SÓ LEITURA e SÓ pela porta do Admin (`comAdmin`) chamando a função `acervo.assistente_admin_ler_perguntas` (migração 0052), que prova o
//     segundo fator ANTES de ler qualquer linha e falha fechada (42501) sem ele. Esta camada não confia em quem a chamou: sem Admin com
//     segundo fator a saída é o erro `sessao`, nunca uma lista vazia que pareça "ninguém perguntou". Nada aqui escreve nem apaga.
//   - Os últimos 90 dias, filtrados NO SQL (intervalo fixo na função: quem chama não o escolhe), do mais novo ao mais antigo, em páginas (padrão
//     20, teto 100). A pessoa aparece só por um identificador curto (8 hexadecimais) e a data: nunca e-mail nem nome.
//   - NENHUMA busca por texto livre: o único parâmetro de paginação é o cursor (instante e id da última linha), que nunca carrega pergunta.
//   - Nenhuma falha carrega a pergunta nem a resposta: o erro é `ErroDaLeituraDoAdmin`, de texto fixo e sem `cause` (o erro de banco e o do
//     Drizzle repetem parâmetros e linha). O módulo não escreve em saída alguma, e quem chama registra só o contexto fixo e a classe.
//
// Este arquivo NÃO é de Server Actions: recebe o id da SESSÃO do Admin e não pode ser chamável pelo navegador. A página é do plano 04-31b.

type Porta = typeof comAdmin;

/** Quantas linhas por página quando quem chama não diz. */
export const POR_PAGINA_DO_ADMIN = 20;
const LIMITE_MAXIMO = 100;
/** A janela de leitura (a mesma da retenção; o número que vale é o da função do banco). */
export const DIAS_LIDOS_PELO_ADMIN = DIAS_DE_RETENCAO;

export type MotivoDoErroDaLeituraDoAdmin = "sessao" | "cursor" | "limite" | "banco";

const MENSAGENS: Record<MotivoDoErroDaLeituraDoAdmin, string> = {
  sessao: "leitura do admin: sessao sem segundo fator",
  cursor: "leitura do admin: cursor invalido",
  limite: "leitura do admin: limite invalido",
  banco: "leitura do admin: falha de banco",
};

/** Erro da leitura do Admin: texto fixo (um por motivo), sem `cause`, sem a pergunta e sem a resposta. */
export class ErroDaLeituraDoAdmin extends Error {
  readonly motivo: MotivoDoErroDaLeituraDoAdmin;
  constructor(motivo: MotivoDoErroDaLeituraDoAdmin) {
    super(MENSAGENS[motivo]);
    this.name = "ErroDaLeituraDoAdmin";
    this.motivo = motivo;
  }
}

export type ItemDaLeituraDoAdmin = {
  /** Id da linha (a chave do cursor): não identifica a pessoa. */
  id: string;
  /** Os 8 primeiros hexadecimais do id do Estudante. Nunca e-mail nem nome. */
  estudante: string;
  criadaEm: Date;
  modo: "resposta" | "pessoal" | "sem_fonte";
  pergunta: string;
  resposta: RespostaGravavel;
};

export type PaginaDaLeituraDoAdmin = {
  itens: ItemDaLeituraDoAdmin[];
  /** Cursor da página seguinte (instante com microssegundos, `|` e o id da última linha), ou `null` no fim. Passar como `antes`. */
  proximo: string | null;
};

const CURSOR =
  /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z)\|([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/;
const ID_CURTO = /^[0-9a-f]{8}$/;

type LinhaLida = {
  id: string;
  estudante_curto: string;
  instante: string;
  modo: string;
  pergunta: string;
  resposta: unknown;
};

const ehSessaoRecusada = (erro: unknown): boolean => {
  // `ErroDeBanco` (já sanitizado) ou o erro do driver: só o SQLSTATE importa, nunca a mensagem.
  for (let atual: unknown = erro, i = 0; i < 5 && atual && typeof atual === "object"; i++) {
    if ((atual as { code?: unknown }).code === "42501") return true;
    atual = (atual as { cause?: unknown }).cause;
  }
  return false;
};

/**
 * Uma página das perguntas e respostas dos Estudantes (últimos 90 dias). `sessaoId` é o id da sessão de Admin. `antes` é o `proximo` da página
 * anterior; `limite` fica entre 1 e 100 (padrão 20). Linha cuja resposta já não cumpre o contrato é omitida da lista, e a leitura não cai.
 */
export async function lerPerguntasDoAdmin(
  sessaoId: string,
  opcoes: { limite?: number; antes?: string } = {},
  porta: Porta = comAdmin,
): Promise<PaginaDaLeituraDoAdmin> {
  // Sessão que nem é um uuid não abre nada (e o valor nunca entra em erro).
  if (!z.uuid().safeParse(sessaoId).success) throw new ErroDaLeituraDoAdmin("sessao");
  const antes = opcoes.antes;
  const corte = antes === undefined ? null : typeof antes === "string" ? CURSOR.exec(antes) : null;
  if (antes !== undefined && corte === null) throw new ErroDaLeituraDoAdmin("cursor");
  const pedido = opcoes.limite ?? POR_PAGINA_DO_ADMIN;
  if (!Number.isInteger(pedido) || pedido < 1 || pedido > LIMITE_MAXIMO) {
    throw new ErroDaLeituraDoAdmin("limite");
  }
  const limite = pedido;

  let linhas: LinhaLida[];
  try {
    const r = await porta(sessaoId, (tx) =>
      tx.execute<LinhaLida>(sql`
        select id::text as id, estudante_curto, instante, modo, pergunta, resposta
          from acervo.assistente_admin_ler_perguntas(
            ${sessaoId}::uuid,
            ${corte ? corte[1] : null}::timestamptz,
            ${corte ? corte[2] : null}::uuid,
            ${limite}::integer)`),
    );
    linhas = r.rows;
  } catch (erro) {
    // O erro pode carregar a pergunta (parâmetros do Drizzle, DETAIL do banco) e o id da sessão: descarta sem ler, guardando só a classe.
    throw new ErroDaLeituraDoAdmin(ehSessaoRecusada(erro) ? "sessao" : "banco");
  }

  const itens: ItemDaLeituraDoAdmin[] = [];
  for (const l of linhas) {
    const resposta = esquemaDaResposta.safeParse(l.resposta);
    if (!resposta.success || !deveGravar(resposta.data) || !ID_CURTO.test(l.estudante_curto)) {
      continue;
    }
    itens.push({
      id: l.id,
      estudante: l.estudante_curto,
      // `Date` guarda milissegundos: os três primeiros dígitos da fração; o cursor guarda os seis.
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
