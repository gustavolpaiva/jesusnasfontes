import { createHash, timingSafeEqual } from "node:crypto";
import { sql } from "drizzle-orm";
import { obterDb } from "@/db/cliente";
import type { Tx } from "@/db/com-estudante";
import { registrarErro } from "@/lib/registro";

// Purga de retenção do Assistente (plano 04-21b; ASST-14, PRIV-03; AD-16; T-04-55, T-04-57, T-04-58), sobre as três funções do
// plano 04-21a (migração 0051). A retenção só vale se rodar sozinha e só é segura se a rota que a dispara não puder ser chamada
// por qualquer um:
//
//   - A ROTA do cron diário (`src/app/api/cron/purga-assistente/route.ts`) é fechada por segredo: o cabeçalho `Authorization:
//     Bearer <CRON_SECRET>` é comparado em tempo constante (resumos SHA-256 de mesmo tamanho); sem segredo configurado (ausente,
//     vazio ou fraco demais) a rota FECHA com 503, nunca abre. Cabeçalho ausente, de outro esquema ou errado: 401, sem corpo.
//   - A resposta e o registro de falha NUNCA carregam texto de pergunta: o corpo traz só contagens; a falha vai ao registro por
//     `registrarErro`, só com contexto fixo e classe. As funções do banco não recebem nem devolvem texto de pergunta.
//   - A pergunta do Estudante nunca passa por aqui: a rota não lê corpo, URL nem formulário.
//   - As duas retenções rodam em transações PRÓPRIAS e curtas, independentes: a falha de uma não impede a outra.
//   - `apagarLivroDoEstudante` é o único caminho para limpar o livro de uma conta apagada (o livro não tem chave estrangeira para a
//     conta); quem chama passa SÓ o id da conta que está removendo, na mesma transação da remoção.
//
// Só SERVIDOR (importa `node:crypto` e o banco): nenhum componente "use client" pode importá-lo.

type Db = ReturnType<typeof obterDb>;
type Executor = Pick<Tx, "execute">;

/** O corpo da resposta 200: só contagens (o driver devolve `bigint` como texto; aqui já é número). */
export type ContagensDoLivro = {
  usoEstudanteDia: number;
  recusa: number;
  janelaMinuto: number;
  janelaDia: number;
  janelaMes: number;
};

export type ResultadoDaPurga = {
  /** Linhas do histórico apagadas, ou `null` se esta parte falhou. */
  historico: number | null;
  /** Linhas do livro apagadas, ou `null` se esta parte falhou. */
  livro: ContagensDoLivro | null;
};

export type PortaDaPurga = {
  apagarPerguntasVencidas: () => Promise<number>;
  apagarLivroVencido: () => Promise<ContagensDoLivro>;
};

/** Contagem do banco: texto ou número, inteiro seguro e não negativo; qualquer outra forma é erro (sem repetir o valor). */
function contagem(valor: unknown): number {
  const n = typeof valor === "string" ? Number(valor) : valor;
  if (typeof n !== "number" || !Number.isSafeInteger(n) || n < 0)
    throw new Error("purga do assistente: contagem ilegivel");
  return n;
}

type Linhas = { rows: Record<string, unknown>[] };

function primeiraLinha(resultado: unknown): Record<string, unknown> {
  const linha = (resultado as Linhas).rows[0];
  if (!linha) throw new Error("purga do assistente: resposta vazia");
  return linha;
}

/** Histórico com mais de 90 dias de TODO Estudante (`privado.apagar_perguntas_vencidas`); transação própria e curta. */
export async function apagarPerguntasVencidas(db: Db = obterDb()): Promise<number> {
  return db.transaction(async (tx) => {
    const r = await tx.execute(sql`select privado.apagar_perguntas_vencidas() as n`);
    return contagem(primeiraLinha(r).n);
  });
}

/** Uso e recusa com mais de 90 dias e as janelas do livro (`acervo.assistente_apagar_vencidos`); transação própria e curta. */
export async function apagarLivroVencido(db: Db = obterDb()): Promise<ContagensDoLivro> {
  return db.transaction(async (tx) => {
    const r = await tx.execute(sql`select * from acervo.assistente_apagar_vencidos()`);
    const linha = primeiraLinha(r);
    return {
      usoEstudanteDia: contagem(linha.uso_estudante_dia),
      recusa: contagem(linha.recusa),
      janelaMinuto: contagem(linha.janela_minuto),
      janelaDia: contagem(linha.janela_dia),
      janelaMes: contagem(linha.janela_mes),
    };
  });
}

/**
 * O livro de uso e de recusa de UMA conta (`acervo.assistente_apagar_do_estudante`), dentro da transação de quem a recebe. O id é
 * SEMPRE o da conta que está sendo removida (a função aceita qualquer uuid de quem tem `execute`). O erro, se vier, é o do banco já
 * saneado; nada aqui o enriquece com o id.
 */
export async function apagarLivroDoEstudante(
  tx: Executor,
  estudanteId: string,
): Promise<{ usoEstudanteDia: number; recusa: number }> {
  const r = await tx.execute(
    sql`select uso_estudante_dia, recusa from acervo.assistente_apagar_do_estudante(${estudanteId}::uuid)`,
  );
  const linha = primeiraLinha(r);
  return { usoEstudanteDia: contagem(linha.uso_estudante_dia), recusa: contagem(linha.recusa) };
}

/** A porta de produção: o papel da aplicação (`jnf_app`), o único que executa as funções. */
export function portaDoBanco(db: () => Db = obterDb): PortaDaPurga {
  return {
    apagarPerguntasVencidas: () => apagarPerguntasVencidas(db()),
    apagarLivroVencido: () => apagarLivroVencido(db()),
  };
}

/**
 * Roda as duas retenções, cada uma por conta própria (a falha de uma não impede a outra) e devolve SÓ contagens. A parte que falhou
 * volta `null` e vai ao registro com contexto fixo e classe; o erro nunca sobe nem entra no retorno.
 */
export async function executarPurga(
  porta: PortaDaPurga,
  registrar: (contexto: string, erro: unknown) => void = registrarErro,
): Promise<ResultadoDaPurga> {
  const avisar = (contexto: string, erro: unknown): void => {
    try {
      registrar(contexto, erro);
    } catch {
      // o registro nunca derruba a purga
    }
  };
  let historico: number | null = null;
  let livro: ContagensDoLivro | null = null;
  try {
    historico = await porta.apagarPerguntasVencidas();
  } catch (erro) {
    avisar("purga-assistente-historico", erro);
  }
  try {
    livro = await porta.apagarLivroVencido();
  } catch (erro) {
    avisar("purga-assistente-livro", erro);
  }
  return { historico, livro };
}

// ---------------------------------------------------------------------------------------------------------------------------------
// a rota do cron

const SEM_CACHE = { "Cache-Control": "no-store" };

/** O segredo mínimo aceito (a Vercel gera o seu com mais que isto): segredo curto fecha a rota em vez de abri-la a um palpite. */
export const TAMANHO_MINIMO_DO_SEGREDO = 16;

const resumo = (texto: string): Buffer => createHash("sha256").update(texto, "utf8").digest();

/** `Authorization` igual a `Bearer <segredo>`, em tempo constante (resumos de mesmo tamanho). Sem cabeçalho: falso. */
export function cabecalhoConfere(cabecalho: string | null, segredo: string): boolean {
  if (cabecalho === null) return false;
  return timingSafeEqual(resumo(cabecalho), resumo(`Bearer ${segredo}`));
}

type DependenciasDaRota = {
  /** O segredo do ambiente; ausente, vazio ou fraco demais devolve `undefined` ou LANÇA (as duas formas fecham a rota). */
  lerSegredo: () => string | undefined;
  executar: () => Promise<ResultadoDaPurga>;
  registrar?: (contexto: string, erro: unknown) => void;
};

/**
 * O manipulador GET da rota. Ordem fixa: (1) sem segredo configurado, 503 (falha fechada, mesmo com cabeçalho); (2) cabeçalho que não
 * confere, 401; (3) purga, 200 com contagens (500 se alguma parte falhou, também só com contagens). Nenhuma resposta tem texto de
 * pergunta, de erro nem o segredo.
 */
export function fabricarRotaDePurga(dependencias: DependenciasDaRota) {
  const registrar = dependencias.registrar ?? registrarErro;
  return async function manipulador(requisicao: Request): Promise<Response> {
    let segredo: string | undefined;
    try {
      segredo = dependencias.lerSegredo();
    } catch (erro) {
      try {
        registrar("cron-purga-assistente-segredo", erro);
      } catch {
        // o registro nunca muda a decisão de fechar
      }
      segredo = undefined;
    }
    if (typeof segredo !== "string" || segredo.length < TAMANHO_MINIMO_DO_SEGREDO)
      return new Response(null, { status: 503, headers: SEM_CACHE });

    if (!cabecalhoConfere(requisicao.headers.get("authorization"), segredo))
      return new Response(null, { status: 401, headers: SEM_CACHE });

    try {
      const resultado = await dependencias.executar();
      const completo = resultado.historico !== null && resultado.livro !== null;
      return Response.json(resultado, { status: completo ? 200 : 500, headers: SEM_CACHE });
    } catch (erro) {
      try {
        registrar("cron-purga-assistente", erro);
      } catch {
        // idem
      }
      return Response.json({ historico: null, livro: null }, { status: 500, headers: SEM_CACHE });
    }
  };
}
