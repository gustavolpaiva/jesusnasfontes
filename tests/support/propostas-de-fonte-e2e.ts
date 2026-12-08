import { execFileSync } from "node:child_process";
import pg from "pg";
import { PORTA_BANCO_LOCAL } from "./banco-local";
import { criarSessaoDeTeste } from "./sessao-admin-banco";

// Semente de e2e das Propostas de fonte (plano 05-14; PROP-03, PROP-05): o estado de partida (pendente, aprovada, recusada) das
// provas de tela. As Propostas entram como DONO do banco, mas a decisão passa SEMPRE pela função real do produto,
// `admin.decidir_proposta_de_fonte`, com a sessão de um Admin de teste com segundo fator: a tela vê o que o produto grava (a aprovação
// cria a tarefa de ficha em rascunho pelo mesmo caminho). Só frases genéricas escritas para teste; nunca texto de Proposta real.
//
// TRAVA (T-05-40): a primeira instrução de toda função exportada que toca o banco é `conferirBancoDescartavel`. Só vale o banco
// descartável da execução, de loopback e com o nome `teste_<pid>_<8 hex>` que `criarBancoDeExecucao` dá; o contêiner local é
// compartilhado, então outro banco dele (inclusive o `postgres`) também é recusado. Nunca Neon, nunca produção.

const ERRO_BANCO =
  "Recusado: a semente de Propostas só roda no banco descartável DESTA execução (loopback, porta do contêiner local, nome teste_<pid>_<hex> com o pid deste processo ou de um ancestral).";
const HOSTS_LOCAIS = new Set(["127.0.0.1", "localhost", "[::1]", "::1"]);
const BANCO_DA_EXECUCAO = /^\/teste_(\d+)_[0-9a-f]{8}$/;
const PREFIXO_VALIDO = /^[\p{L}\p{N}][\p{L}\p{N} -]{1,78}[\p{L}\p{N}]$/u;

/** Este processo e os ancestrais dele (quem sobe o banco do e2e é o processo-pai do que roda o teste). */
function pidsDestaExecucao(): Set<number> {
  const pids = new Set<number>([process.pid]);
  let atual = process.ppid;
  for (let i = 0; i < 8 && atual > 1 && !pids.has(atual); i++) {
    pids.add(atual);
    try {
      atual = Number(
        execFileSync("ps", ["-o", "ppid=", "-p", String(atual)], { encoding: "utf8" }).trim(),
      );
    } catch {
      break;
    }
    if (!Number.isInteger(atual)) break;
  }
  return pids;
}

/**
 * Lança um erro de texto fixo (sem repetir o endereço) se `url` não é o banco descartável da execução. O formato do nome NÃO prova a
 * posse (o contêiner é compartilhado e guarda bancos de outras execuções): vale só quem leva o pid deste processo ou de um ancestral,
 * e a porta tem de ser a do contêiner local. Depois de conectar, `conectarNoDescartavel` confere a porta efetiva do driver e o `current_database()` do servidor.
 */
export function conferirBancoDescartavel(url: string | undefined): void {
  if (!url || /[?#]/.test(url)) throw new Error(ERRO_BANCO);
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    throw new Error(ERRO_BANCO);
  }
  if (u.protocol !== "postgres:" && u.protocol !== "postgresql:") throw new Error(ERRO_BANCO);
  if (!HOSTS_LOCAIS.has(u.hostname)) throw new Error(ERRO_BANCO);
  if (u.port !== String(PORTA_BANCO_LOCAL)) throw new Error(ERRO_BANCO);
  const nome = BANCO_DA_EXECUCAO.exec(u.pathname);
  if (!nome) throw new Error(ERRO_BANCO);
  if (!pidsDestaExecucao().has(Number(nome[1]))) throw new Error(ERRO_BANCO);
}

/** Confere a URL, conecta e confirma, pelo servidor, o banco e a porta efetivos antes de devolver o cliente. */
async function conectarNoDescartavel(url: string | undefined): Promise<pg.Client> {
  conferirBancoDescartavel(url);
  const cliente = new pg.Client({ connectionString: url });
  await cliente.connect();
  try {
    const r = await cliente.query<{ banco: string }>("select current_database() as banco");
    const esperado = decodeURIComponent(new URL(url as string).pathname.slice(1));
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

export type PropostaSemeada = {
  id: string;
  autor: string;
  titulo: string;
  edicao: string;
  motivo: string;
};
export type PropostaDecidida = PropostaSemeada & {
  /** O motivo que a decisão do Admin gravou. */
  motivoDaDecisao: string;
  /** Só na aprovada: o id da tarefa de ficha criada pela função do banco. */
  tarefaId: string | null;
};

export type OpcoesDaSemente = {
  estudanteId: string;
  /** Todo título semeado começa por ele; é o que o e2e procura na tela e o que a limpeza usa. */
  prefixo: string;
  pendentes: number;
  aprovadas: number;
  recusadas: number;
  /** Sessão de um Admin com segundo fator já existente; sem ela, a semente cria um Admin de teste (só se houver decisão). */
  sessaoAdmin?: string;
  /** Endereço do dono do banco descartável; por padrão, `DATABASE_URL_OWNER`. */
  urlDoDono?: string;
};
export type Semeadas = {
  pendentes: PropostaSemeada[];
  aprovadas: PropostaDecidida[];
  recusadas: PropostaDecidida[];
  /** Sessão e usuário do Admin que decidiu (nulos se não houve decisão e nenhuma sessão foi dada). */
  sessaoAdmin: string | null;
  adminUsuarioId: string | null;
};

/** UM contrato de tamanho para criar e para limpar: por situação, e daí os tetos de Propostas (3 situações) e de tarefas (só as aprovadas). */
const MAXIMO_POR_SITUACAO = 50;
const TETO_DE_PROPOSTAS = 3 * MAXIMO_POR_SITUACAO;
const TETO_DE_TAREFAS = MAXIMO_POR_SITUACAO;
const contagemValida = (v: number) => Number.isInteger(v) && v >= 0 && v <= MAXIMO_POR_SITUACAO;

/** A MESMA conferência para `semearPropostas` (o que vai criar) e `limparPropostasSemeadas` (o que vai apagar): o que uma aceita, a outra limpa. */
export function conferirTetosDaSemente(propostas: number, tarefas: number): void {
  if (propostas > TETO_DE_PROPOSTAS || tarefas > TETO_DE_TAREFAS) {
    throw new Error(
      `Recusado: passa do teto de ${TETO_DE_PROPOSTAS} Propostas e ${TETO_DE_TAREFAS} tarefas; nada foi escrito nem apagado.`,
    );
  }
}

/**
 * Cria as Propostas pedidas para o Estudante, tudo numa transação (falha no meio não deixa meia semente). O teto de pendentes por
 * Estudante é o do BANCO (0057): a soma das já existentes com as pedidas é conferida ANTES de qualquer escrita, e o gatilho do banco
 * segue valendo por baixo. As decididas entram e são decididas na hora, então só as pendentes pedidas contam no fim.
 */
export async function semearPropostas(opcoes: OpcoesDaSemente): Promise<Semeadas> {
  const url = opcoes.urlDoDono ?? process.env.DATABASE_URL_OWNER;
  conferirBancoDescartavel(url);
  const prefixo = prefixoOuErro(opcoes.prefixo);
  for (const v of [opcoes.pendentes, opcoes.aprovadas, opcoes.recusadas]) {
    if (!contagemValida(v)) {
      throw new Error(`Recusado: contagem de Propostas fora de 0 a ${MAXIMO_POR_SITUACAO}.`);
    }
  }
  conferirTetosDaSemente(opcoes.pendentes + opcoes.aprovadas + opcoes.recusadas, opcoes.aprovadas);

  const cliente = await conectarNoDescartavel(url);
  try {
    await cliente.query("begin");
    try {
      const limite = (
        await cliente.query<{ l: number }>("select privado.limite_de_propostas_pendentes() as l")
      ).rows[0]?.l;
      const existentes = (
        await cliente.query<{ n: number }>(
          `select count(*)::int as n from privado.proposta_de_fonte p
            where p.estudante_id = $1
              and not exists (select 1 from admin.decisao_de_proposta_de_fonte d where d.proposta_id = p.id)`,
          [opcoes.estudanteId],
        )
      ).rows[0]?.n;
      if (limite === undefined || existentes === undefined) {
        throw new Error("Recusado: não foi possível medir o limite de pendentes do banco.");
      }
      if (existentes + opcoes.pendentes > limite) {
        throw new Error(
          `Recusado: passaria do limite de ${limite} pendentes por Estudante (já há ${existentes}, pedidas ${opcoes.pendentes}).`,
        );
      }

      const precisaDecidir = opcoes.aprovadas + opcoes.recusadas > 0;
      // As decididas entram pendentes e só depois são decididas: o gatilho do banco precisa de UMA vaga livre para inserir cada uma.
      if (precisaDecidir && existentes >= limite) {
        throw new Error(
          `Recusado: sem vaga temporária para inserir as Propostas a decidir (já há ${existentes} pendentes, limite ${limite}).`,
        );
      }
      let sessaoAdmin: string | null = opcoes.sessaoAdmin ?? null;
      let adminUsuarioId: string | null = null;
      if (sessaoAdmin === null && precisaDecidir) {
        const criada = await criarSessaoDeTeste(cliente, "admin-com-segundo-fator");
        sessaoAdmin = criada.sessaoId;
        adminUsuarioId = criada.usuarioId;
      } else if (sessaoAdmin !== null) {
        const r = await cliente.query<{ user_id: string }>(
          "select user_id from auth.session where id = $1",
          [sessaoAdmin],
        );
        adminUsuarioId = r.rows[0]?.user_id ?? null;
      }

      const gravar = async (situacao: string, numero: number): Promise<PropostaSemeada> => {
        const campos = {
          autor: `Autor de teste ${numero}`,
          titulo: `${prefixo} obra ${situacao} ${numero}`,
          edicao: `Edição de teste ${numero}`,
          motivo: `Motivo de teste do Estudante para a obra ${situacao} ${numero}.`,
        };
        const r = await cliente.query<{ id: string }>(
          `insert into privado.proposta_de_fonte (estudante_id, autor, titulo, edicao, motivo)
           values ($1, $2, $3, $4, $5) returning id`,
          [opcoes.estudanteId, campos.autor, campos.titulo, campos.edicao, campos.motivo],
        );
        return { id: (r.rows[0] as { id: string }).id, ...campos };
      };
      const decidir = async (
        base: PropostaSemeada,
        decisao: "aprovada" | "recusada",
        numero: number,
      ): Promise<PropostaDecidida> => {
        const motivoDaDecisao = `Motivo de teste do Admin para a obra ${decisao} ${numero}.`;
        const r = await cliente.query<{ tarefa: string | null }>(
          "select admin.decidir_proposta_de_fonte($1, $2, $3, $4) as tarefa",
          [sessaoAdmin, base.id, decisao, motivoDaDecisao],
        );
        return { ...base, motivoDaDecisao, tarefaId: r.rows[0]?.tarefa ?? null };
      };

      const aprovadas: PropostaDecidida[] = [];
      for (let i = 1; i <= opcoes.aprovadas; i++) {
        aprovadas.push(await decidir(await gravar("aprovada", i), "aprovada", i));
      }
      const recusadas: PropostaDecidida[] = [];
      for (let i = 1; i <= opcoes.recusadas; i++) {
        recusadas.push(await decidir(await gravar("recusada", i), "recusada", i));
      }
      const pendentes: PropostaSemeada[] = [];
      for (let i = 1; i <= opcoes.pendentes; i++) pendentes.push(await gravar("pendente", i));

      await cliente.query("commit");
      return { pendentes, aprovadas, recusadas, sessaoAdmin, adminUsuarioId };
    } catch (erro) {
      await cliente.query("rollback").catch(() => {});
      throw erro;
    }
  } finally {
    await cliente.end().catch(() => {});
  }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * Apaga só o que a semente REGISTROU, por ID (nunca por texto): as Propostas listadas em `semeadas` (as decisões vão por cascata) e as
 * tarefas de ficha que a aprovação criou (`tarefaId`). Antes de escrever, lê os alvos e aborta sem escrever se o registro passa do teto,
 * tem ID malformado ou aponta para linha cujo título não leva o prefixo. Uma tarefa ou Proposta com o mesmo prefixo, mas fora do
 * registro, nunca é tocada. O Admin de teste criado não é apagado (e-mail de domínio reservado; o banco é descartável).
 */
export async function limparPropostasSemeadas(
  prefixo: string,
  semeadas: Semeadas,
  urlDoDono?: string,
): Promise<void> {
  const url = urlDoDono ?? process.env.DATABASE_URL_OWNER;
  conferirBancoDescartavel(url);
  const p = prefixoOuErro(prefixo);
  const decididas = [...semeadas.aprovadas, ...semeadas.recusadas];
  const propostas = [...semeadas.pendentes, ...decididas].map((x) => x.id);
  const tarefas = semeadas.aprovadas.flatMap((x) => (x.tarefaId ? [x.tarefaId] : []));
  conferirTetosDaSemente(propostas.length, tarefas.length);
  if ([...propostas, ...tarefas].some((id) => !UUID.test(id))) {
    throw new Error("Recusado: o registro tem ID malformado; nada foi apagado.");
  }
  if (propostas.length + tarefas.length === 0) return;

  const cliente = await conectarNoDescartavel(url);
  try {
    await cliente.query("begin");
    try {
      const lidas = await cliente.query<{ titulo: string }>(
        "select titulo from privado.proposta_de_fonte where id = any($1::uuid[])",
        [propostas],
      );
      const lidasT = await cliente.query<{ titulo: string }>(
        "select titulo from admin.tarefa_de_ficha where id = any($1::uuid[])",
        [tarefas],
      );
      const foraDoPrefixo = [...lidas.rows, ...lidasT.rows].some((r) => !r.titulo.startsWith(p));
      if (
        lidas.rows.length > propostas.length ||
        lidasT.rows.length > tarefas.length ||
        foraDoPrefixo
      ) {
        throw new Error("Recusado: o registro não bate com o prefixo; nada foi apagado.");
      }
      // Toda tarefa de ficha VINCULADA às Propostas a apagar tem de estar no registro: uma aprovação que o teste não anotou (a asserção caiu
      // antes) deixaria a tarefa órfã e sem o vínculo da evidência. Fora do registro, aborta sem apagar nada.
      if (propostas.length > 0) {
        const vinculadas = await cliente.query<{ id: string }>(
          "select id::text as id from admin.tarefa_de_ficha where proposta_id = any($1::uuid[])",
          [propostas],
        );
        if (vinculadas.rows.some((r) => !tarefas.includes(r.id))) {
          throw new Error(
            "Recusado: há tarefa de ficha vinculada às Propostas fora do registro; nada foi apagado.",
          );
        }
      }
      await cliente.query("delete from admin.tarefa_de_ficha where id = any($1::uuid[])", [
        tarefas,
      ]);
      await cliente.query("delete from privado.proposta_de_fonte where id = any($1::uuid[])", [
        propostas,
      ]);
      await cliente.query("commit");
    } catch (erro) {
      await cliente.query("rollback").catch(() => {});
      throw erro;
    }
  } finally {
    await cliente.end().catch(() => {});
  }
}

/** Dono -> IDs das Propostas e das tarefas de ficha que o TESTE criou e afirmou (o teto exato da limpeza é o tamanho deste registro). */
export type PropostasRegistradas = Map<string, { propostas: Set<string>; tarefas: Set<string> }>;

async function idsDoDono(cliente: pg.Client, dono: string): Promise<string[]> {
  const r = await cliente.query<{ id: string }>(
    "select id::text as id from privado.proposta_de_fonte where estudante_id = $1::uuid order by id",
    [dono],
  );
  return r.rows.map((x) => x.id);
}

async function tarefasDe(cliente: pg.Client, propostas: readonly string[]): Promise<string[]> {
  const r = await cliente.query<{ id: string }>(
    "select id::text as id from admin.tarefa_de_ficha where proposta_id = any($1::uuid[]) order by id",
    [propostas],
  );
  return r.rows.map((x) => x.id);
}

/**
 * Lê as Propostas do dono, exige que sejam EXATAMENTE `esperadas` e que as tarefas de ficha delas sejam EXATAMENTE `tarefasEsperadas`
 * (0 se omitido: só a aprovação cria tarefa), e registra os IDs de ambas para a limpeza. As de `excluir` (as da semente, limpas por
 * `limparPropostasSemeadas`) contam na afirmação mas não entram no registro. Chamar de novo troca o registro do dono.
 */
export async function registrarPropostasDoDono(
  registro: PropostasRegistradas,
  dono: string,
  esperadas: number,
  excluir: readonly string[] = [],
  tarefasEsperadas = 0,
  urlDoDono?: string,
): Promise<void> {
  const url = urlDoDono ?? process.env.DATABASE_URL_OWNER;
  conferirBancoDescartavel(url);
  if (!UUID.test(dono)) throw new Error("Recusado: dono malformado.");
  const cliente = await conectarNoDescartavel(url);
  try {
    const ids = await idsDoDono(cliente, dono);
    if (ids.length !== esperadas) {
      throw new Error(
        `A Proposta do teste não bate: ${ids.length} no banco, ${esperadas} afirmadas.`,
      );
    }
    const meus = ids.filter((id) => !excluir.includes(id));
    if (meus.length !== esperadas - excluir.length) {
      throw new Error("As Propostas semeadas não estão todas entre as do dono.");
    }
    const tarefas = await tarefasDe(cliente, meus);
    if (tarefas.length !== tarefasEsperadas) {
      throw new Error(
        `A tarefa de ficha do teste não bate: ${tarefas.length} no banco, ${tarefasEsperadas} afirmadas.`,
      );
    }
    registro.set(dono, { propostas: new Set(meus), tarefas: new Set(tarefas) });
  } finally {
    await cliente.end().catch(() => {});
  }
}

/**
 * Limpeza por IDs REGISTRADOS, com teto exato: o dono de `donos` sem registro vale zero. Se o banco tem QUALQUER Proposta do dono, ou
 * tarefa de ficha delas, fora do registro (uma criada por engano, uma a mais), aborta SEM apagar nada, para a evidência da regressão não
 * sumir com a limpeza. Apaga exclusivamente os IDs registrados.
 */
export async function limparPropostasRegistradas(
  registro: PropostasRegistradas,
  donos: readonly string[],
  urlDoDono?: string,
): Promise<void> {
  const url = urlDoDono ?? process.env.DATABASE_URL_OWNER;
  conferirBancoDescartavel(url);
  const todos = new Set([...donos, ...registro.keys()]);
  const cliente = await conectarNoDescartavel(url);
  try {
    const propostas: string[] = [];
    const tarefas: string[] = [];
    for (const dono of todos) {
      if (!UUID.test(dono)) throw new Error("Recusado: dono malformado; nada foi apagado.");
      const registrado = registro.get(dono) ?? {
        propostas: new Set<string>(),
        tarefas: new Set<string>(),
      };
      const atuais = await idsDoDono(cliente, dono);
      const extras = atuais.filter((id) => !registrado.propostas.has(id));
      if (extras.length > 0) {
        throw new Error(
          `Limpeza abortada: ${extras.length} Proposta(s) do dono além das registradas; nada foi apagado.`,
        );
      }
      const tarefasAtuais = await tarefasDe(cliente, atuais);
      const tarefasExtras = tarefasAtuais.filter((id) => !registrado.tarefas.has(id));
      if (tarefasExtras.length > 0) {
        throw new Error(
          `Limpeza abortada: ${tarefasExtras.length} tarefa(s) de ficha além das registradas; nada foi apagado.`,
        );
      }
      propostas.push(...atuais);
      tarefas.push(...tarefasAtuais);
    }
    conferirTetosDaSemente(propostas.length, tarefas.length);
    if (propostas.length === 0) return;
    await cliente.query("begin");
    try {
      const t = await cliente.query(
        "delete from admin.tarefa_de_ficha where id = any($1::uuid[])",
        [tarefas],
      );
      const p = await cliente.query(
        "delete from privado.proposta_de_fonte where id = any($1::uuid[])",
        [propostas],
      );
      if (t.rowCount !== tarefas.length || p.rowCount !== propostas.length) {
        throw new Error("Limpeza abortada: a contagem apagada não bate com o registro.");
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

/**
 * Vence o segundo fator de UM Admin de teste: lê (e trava) as linhas de `admin.sessao_mfa` das sessões dele, exige de 1 a `maximo`, e apaga
 * EXCLUSIVAMENTE esses IDs lidos, na mesma transação, conferindo a quantidade apagada. Uma sessão nova da mesma conta criada depois da
 * leitura não é tocada. Devolve quantas linhas venceram.
 */
export async function vencerSegundoFatorDe(
  email: string,
  maximo = 5,
  urlDoDono?: string,
): Promise<number> {
  const url = urlDoDono ?? process.env.DATABASE_URL_OWNER;
  conferirBancoDescartavel(url);
  if (!Number.isInteger(maximo) || maximo < 1 || maximo > 5) {
    throw new Error("Recusado: teto de sessões fora de 1 a 5.");
  }
  const cliente = await conectarNoDescartavel(url);
  try {
    await cliente.query("begin");
    try {
      const lidas = await cliente.query<{ id: string }>(
        `select m.session_id::text as id from admin.sessao_mfa m
           join auth.session s on s.id = m.session_id
           join auth."user" u on u.id = s.user_id
          where u.email = $1 order by m.session_id for update of m`,
        [email.toLowerCase()],
      );
      const ids = lidas.rows.map((r) => r.id);
      if (ids.length < 1 || ids.length > maximo) {
        throw new Error(
          `Recusado: ${ids.length} sessão(ões) de segundo fator do Admin; esperadas de 1 a ${maximo}; nada foi apagado.`,
        );
      }
      const apagadas = await cliente.query(
        "delete from admin.sessao_mfa where session_id = any($1::uuid[])",
        [ids],
      );
      if (apagadas.rowCount !== ids.length) {
        throw new Error("Recusado: a contagem apagada não bate com a lida; nada foi apagado.");
      }
      await cliente.query("commit");
      return ids.length;
    } catch (erro) {
      await cliente.query("rollback").catch(() => {});
      throw erro;
    }
  } finally {
    await cliente.end().catch(() => {});
  }
}
