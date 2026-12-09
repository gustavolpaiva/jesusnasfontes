import pg from "pg";
import { PORTA_BANCO_LOCAL } from "./banco-local";
import { conferirBancoDescartavel } from "./propostas-de-fonte-e2e";
import { criarSessaoDeTeste } from "./sessao-admin-banco";

// Semente de e2e do Retorno do Estudante (plano 06-12; RET-04, RET-06): o estado de partida (pendente, acatado, recusado) das provas de
// tela. O retorno entra PELA PORTA DO ESTUDANTE (papel `jnf_app` com `app.estudante_id`, a mesma RLS de `comEstudante`), e a decisão
// passa SEMPRE pela função real `admin.decidir_retorno`, com a sessão de um Admin de teste com segundo fator: a tela vê o que o produto
// grava. Só frases genéricas escritas para teste; nunca texto de retorno real.
//
// TRAVA (T-06-22): a primeira instrução de toda função exportada que toca o banco é `conferirBancoDescartavel` (a mesma conferência da
// semente das Propostas, reaproveitada, não copiada). Só vale o banco descartável da execução; nunca Neon, nunca produção.

const HOSTS_LOCAIS = new Set(["127.0.0.1", "localhost", "[::1]", "::1"]);
const ERRO_BANCO =
  "Recusado: a semente de Retornos só roda no banco descartável DESTA execução (loopback, porta do contêiner local, nome teste_<pid>_<hex> com o pid deste processo ou de um ancestral).";
const PREFIXO_VALIDO = /^[\p{L}\p{N}][\p{L}\p{N} -]{1,78}[\p{L}\p{N}]$/u;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** UM contrato de tamanho para criar e para limpar: por situação. */
const MAXIMO_POR_SITUACAO = 50;
const TETO_DE_RETORNOS = 3 * MAXIMO_POR_SITUACAO;
const contagemValida = (v: unknown): v is number =>
  typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= MAXIMO_POR_SITUACAO;

/** Confere a URL, conecta e confirma, pelo servidor, o banco e a porta efetivos antes de devolver o cliente. */
async function conectarNoDescartavel(url: string | undefined): Promise<pg.Client> {
  conferirBancoDescartavel(url);
  if (!url || !HOSTS_LOCAIS.has(new URL(url).hostname)) throw new Error(ERRO_BANCO);
  const cliente = new pg.Client({ connectionString: url });
  await cliente.connect();
  try {
    const r = await cliente.query<{ banco: string }>("select current_database() as banco");
    const esperado = decodeURIComponent(new URL(url).pathname.slice(1));
    if (r.rows[0]?.banco !== esperado || cliente.port !== PORTA_BANCO_LOCAL) {
      throw new Error(ERRO_BANCO);
    }
  } catch (erro) {
    await cliente.end().catch(() => {});
    throw erro;
  }
  return cliente;
}

function prefixoOuErro(prefixo: string): string {
  if (typeof prefixo !== "string" || !PREFIXO_VALIDO.test(prefixo)) {
    throw new Error(
      "Recusado: prefixo de 3 a 80 caracteres, só letras, números, espaço e hífen (sem curinga).",
    );
  }
  return prefixo;
}

export type RetornoSemeado = { id: string; texto: string };
export type RetornoDecidido = RetornoSemeado & {
  /** O motivo que a decisão do Admin gravou. */
  motivoDaDecisao: string;
};
export type QuantosRetornos = { pendentes: number; acatados: number; recusados: number };
export type OpcoesDeRetornos = {
  /** Sessão de um Admin com segundo fator já existente; sem ela, a semente cria um Admin de teste (só se houver decisão). */
  sessaoAdmin?: string;
  /** Endereço do dono do banco descartável; por padrão, `DATABASE_URL_OWNER`. */
  urlDoDono?: string;
};
export type RetornosSemeados = {
  pendentes: RetornoSemeado[];
  acatados: RetornoDecidido[];
  recusados: RetornoDecidido[];
  /** Sessão e usuário do Admin que decidiu (nulos se não houve decisão e nenhuma sessão foi dada). */
  sessaoAdmin: string | null;
  adminUsuarioId: string | null;
};

/** A MESMA conferência para semear (o que vai criar) e limpar (o que vai apagar): o que uma aceita, a outra limpa. */
export function conferirTetoDeRetornos(total: number): void {
  if (total > TETO_DE_RETORNOS) {
    throw new Error(
      `Recusado: passa do teto de ${TETO_DE_RETORNOS} retornos; nada foi escrito nem apagado.`,
    );
  }
}

/** Grava UM retorno pela porta do Estudante (papel da aplicação sob a RLS do dono), dentro da transação aberta. */
async function gravarComoEstudante(
  cliente: pg.Client,
  estudanteId: string,
  texto: string,
): Promise<string> {
  // `local` vale só até o fim da transação: nada vaza para o resto da conexão.
  await cliente.query("set local role jnf_app");
  try {
    await cliente.query("select set_config('app.estudante_id', $1, true)", [estudanteId]);
    const r = await cliente.query<{ id: string }>(
      `insert into privado.retorno (estudante_id, tipo, alvo, texto)
       values ($1::uuid, 'ajuste', 'site', $2) returning id`,
      [estudanteId, texto],
    );
    return (r.rows[0] as { id: string }).id;
  } finally {
    await cliente.query("reset role");
  }
}

async function sessaoDoAdmin(
  cliente: pg.Client,
  dada: string | undefined,
): Promise<{ sessaoId: string; usuarioId: string | null }> {
  if (dada !== undefined) {
    const r = await cliente.query<{ user_id: string }>(
      "select user_id from auth.session where id = $1",
      [dada],
    );
    return { sessaoId: dada, usuarioId: r.rows[0]?.user_id ?? null };
  }
  return criarSessaoDeTeste(cliente, "admin-com-segundo-fator");
}

/**
 * Cria os retornos pedidos para o Estudante, tudo numa transação (falha no meio não deixa meia semente). O teto de pendentes é o do BANCO
 * (0060): a soma das pendentes existentes com as pedidas é conferida ANTES de qualquer escrita, e o gatilho segue valendo por baixo. As
 * decididas entram e são decididas na hora (precisam de UMA vaga livre), e só as pendentes pedidas contam no fim.
 */
export async function semearRetornos(
  prefixo: string,
  estudanteId: string,
  quantos: QuantosRetornos,
  opcoes: OpcoesDeRetornos = {},
): Promise<RetornosSemeados> {
  const url = opcoes.urlDoDono ?? process.env.DATABASE_URL_OWNER;
  conferirBancoDescartavel(url);
  const p = prefixoOuErro(prefixo);
  if (!UUID.test(estudanteId)) throw new Error("Recusado: Estudante malformado.");
  for (const v of [quantos.pendentes, quantos.acatados, quantos.recusados]) {
    if (!contagemValida(v)) {
      throw new Error(`Recusado: contagem de retornos fora de 0 a ${MAXIMO_POR_SITUACAO}.`);
    }
  }
  conferirTetoDeRetornos(quantos.pendentes + quantos.acatados + quantos.recusados);

  const cliente = await conectarNoDescartavel(url);
  try {
    await cliente.query("begin");
    try {
      const limite = (
        await cliente.query<{ l: number }>("select privado.limite_de_retornos_pendentes() as l")
      ).rows[0]?.l;
      const existentes = (
        await cliente.query<{ n: number }>(
          `select count(*)::int as n from privado.retorno r
            where r.estudante_id = $1
              and not exists (select 1 from admin.decisao_de_retorno d where d.retorno_id = r.id)`,
          [estudanteId],
        )
      ).rows[0]?.n;
      if (limite === undefined || existentes === undefined) {
        throw new Error("Recusado: não foi possível medir o limite de pendentes do banco.");
      }
      if (existentes + quantos.pendentes > limite) {
        throw new Error(
          `Recusado: passaria do limite de ${limite} pendentes por Estudante (já há ${existentes}, pedidas ${quantos.pendentes}).`,
        );
      }
      const precisaDecidir = quantos.acatados + quantos.recusados > 0;
      if (precisaDecidir && existentes >= limite) {
        throw new Error(
          `Recusado: sem vaga temporária para inserir os retornos a decidir (já há ${existentes} pendentes, limite ${limite}).`,
        );
      }
      let sessao: { sessaoId: string; usuarioId: string | null } | null = null;
      if (precisaDecidir || opcoes.sessaoAdmin !== undefined) {
        sessao = await sessaoDoAdmin(cliente, opcoes.sessaoAdmin);
      }

      const gravar = async (situacao: string, numero: number): Promise<RetornoSemeado> => {
        const texto = `${p} retorno ${situacao} ${numero}: texto genérico de teste.`;
        return { id: await gravarComoEstudante(cliente, estudanteId, texto), texto };
      };
      const decidir = async (
        base: RetornoSemeado,
        decisao: "acatado" | "recusado",
        numero: number,
      ): Promise<RetornoDecidido> => {
        const motivoDaDecisao = `Motivo de teste do Admin (${p}) para o retorno ${decisao} ${numero}.`;
        await cliente.query("select admin.decidir_retorno($1, $2, $3, $4)", [
          sessao?.sessaoId,
          base.id,
          decisao,
          motivoDaDecisao,
        ]);
        return { ...base, motivoDaDecisao };
      };

      const acatados: RetornoDecidido[] = [];
      for (let i = 1; i <= quantos.acatados; i++) {
        acatados.push(await decidir(await gravar("acatado", i), "acatado", i));
      }
      const recusados: RetornoDecidido[] = [];
      for (let i = 1; i <= quantos.recusados; i++) {
        recusados.push(await decidir(await gravar("recusado", i), "recusado", i));
      }
      const pendentes: RetornoSemeado[] = [];
      for (let i = 1; i <= quantos.pendentes; i++) pendentes.push(await gravar("pendente", i));

      await cliente.query("commit");
      return {
        pendentes,
        acatados,
        recusados,
        sessaoAdmin: sessao?.sessaoId ?? null,
        adminUsuarioId: sessao?.usuarioId ?? null,
      };
    } catch (erro) {
      await cliente.query("rollback").catch(() => {});
      throw erro;
    }
  } finally {
    await cliente.end().catch(() => {});
  }
}

export type DecisaoDeTeste = {
  retornoId: string;
  sessaoAdmin: string;
  adminUsuarioId: string | null;
};

/**
 * Decide UM retorno pela função REAL do banco (`admin.decidir_retorno`) com a sessão de Admin com segundo fator: a dada, ou uma criada
 * agora. Quem decide não é o dono do banco: é a função, que reexige o segundo fator por dentro. Devolve a sessão para reaproveitar.
 */
export async function decidirParaTeste(
  retornoId: string,
  decisao: "acatado" | "recusado",
  motivo: string,
  opcoes: OpcoesDeRetornos = {},
): Promise<DecisaoDeTeste> {
  const url = opcoes.urlDoDono ?? process.env.DATABASE_URL_OWNER;
  conferirBancoDescartavel(url);
  if (!UUID.test(retornoId)) throw new Error("Recusado: retorno malformado.");
  const cliente = await conectarNoDescartavel(url);
  try {
    await cliente.query("begin");
    try {
      const sessao = await sessaoDoAdmin(cliente, opcoes.sessaoAdmin);
      await cliente.query("select admin.decidir_retorno($1, $2, $3, $4)", [
        sessao.sessaoId,
        retornoId,
        decisao,
        motivo,
      ]);
      await cliente.query("commit");
      return {
        retornoId,
        sessaoAdmin: sessao.sessaoId,
        adminUsuarioId: sessao.usuarioId,
      };
    } catch (erro) {
      await cliente.query("rollback").catch(() => {});
      throw erro;
    }
  } finally {
    await cliente.end().catch(() => {});
  }
}

/**
 * Apaga só o que a semente REGISTROU, por ID (nunca por texto): os retornos listados em `semeados` (as decisões vão por cascata). Antes de
 * escrever, lê os alvos e aborta sem escrever se o registro passa do teto, tem ID malformado ou aponta para linha cujo texto não leva o
 * prefixo. Um retorno com o mesmo prefixo, mas fora do registro, nunca é tocado. O Admin de teste criado não é apagado (e-mail de domínio
 * reservado; o banco é descartável).
 */
export async function limparRetornosPorPrefixo(
  prefixo: string,
  semeados: RetornosSemeados,
  urlDoDono?: string,
): Promise<void> {
  const url = urlDoDono ?? process.env.DATABASE_URL_OWNER;
  conferirBancoDescartavel(url);
  const p = prefixoOuErro(prefixo);
  const ids = [...semeados.pendentes, ...semeados.acatados, ...semeados.recusados].map((x) => x.id);
  conferirTetoDeRetornos(ids.length);
  if (ids.some((id) => !UUID.test(id))) {
    throw new Error("Recusado: o registro tem ID malformado; nada foi apagado.");
  }
  if (ids.length === 0) return;

  const cliente = await conectarNoDescartavel(url);
  try {
    await cliente.query("begin");
    try {
      const lidos = await cliente.query<{ texto: string }>(
        "select texto from privado.retorno where id = any($1::uuid[])",
        [ids],
      );
      if (lidos.rows.length > ids.length || lidos.rows.some((r) => !r.texto.startsWith(p))) {
        throw new Error("Recusado: o registro não bate com o prefixo; nada foi apagado.");
      }
      const apagados = await cliente.query(
        "delete from privado.retorno where id = any($1::uuid[])",
        [ids],
      );
      if ((apagados.rowCount ?? 0) !== lidos.rows.length) {
        throw new Error("Limpeza abortada: a contagem apagada não bate com a lida.");
      }
      await cliente.query("commit");
    } catch (erro) {
      await cliente.query("rollback").catch(() => {});
      throw erro;
    }
  } finally {
    await cliente.end().catch(() => {});
  }
}
