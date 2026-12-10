import { randomUUID } from "node:crypto";
import pg from "pg";
import { PORTA_BANCO_LOCAL } from "./banco-local";
import { conferirBancoDescartavel } from "./propostas-de-fonte-e2e";
import { criarSessaoDeTeste } from "./sessao-admin-banco";

// Apoio de teste do Cadastro Aberto (plano 06-34; ABRE-04, ABRE-05; regra 17, AD6-44; T-06-64). O cadastro aberto é construído e DESLIGADO
// por padrão: ESTE arquivo é o ÚNICO caminho de teste que liga a chave, e só em banco descartável, sempre desfeito num `finally` e provado
// no banco depois (chave, liberação do texto jurídico e leitura efetiva da função, todas falsas).
//
// A chave é ligada pela função REAL `admin.alterar_cadastro_aberto`, com a sessão de um Admin de teste com segundo fator (a função
// reexige o MFA por dentro). Só a liberação do texto jurídico (`texto_juridico_liberado`) é escrita direto, como dono do banco
// descartável: não existe função para isso por desenho (ela é decisão do dono, fora do produto).
//
// TRAVA: a primeira instrução de toda função exportada é `conferirBancoDescartavel` (a mesma conferência da Fase 5), ANTES de qualquer
// conexão. Nunca Neon, nunca produção, nunca cofre de segredos.
//
// SEMENTES: escrevem como DONO do banco descartável. O gatilho de limite da 0063 e o de moderação da 0062 só atuam nos papéis da
// aplicação (`jnf_app`, `jnf_carga`, `jnf_assistente`), então semear `aberto` como dono não exige ligar a chave. A limpeza apaga só por
// prefixo de e-mail da execução (`starts_with`, sem curinga), só no domínio `.invalid`, só contas de Estudante, com teto de alvos
// conferido ANTES de escrever.

const HOSTS_LOCAIS = new Set(["127.0.0.1", "localhost", "[::1]", "::1"]);
const ERRO_BANCO =
  "Recusado: o apoio do Cadastro Aberto só roda no banco descartável DESTA execução (loopback, porta do contêiner local, nome teste_<pid>_<hex> com o pid deste processo ou de um ancestral).";
const DOMINIO = "@exemplo.invalid";
/** Prefixo de e-mail da execução: minúsculas, dígitos e hífen; 6 a 40 caracteres (curto demais casaria o que não é da execução). */
const PREFIXO_DE_EMAIL = /^[a-z0-9][a-z0-9-]{5,39}$/;
const EMAIL_DE_TESTE = /^[a-z0-9][a-z0-9.-]{2,60}@exemplo\.invalid$/;
/** Teto de alvos: o mesmo número para criar e para apagar (a fila do gatilho 0063 também tem 200). */
export const TETO_DE_CADASTROS = 200;

const CONFIG = "admin.cadastro_aberto_config";

export type ModeracaoSemeada = "aguardando_email" | "aguardando_admin" | "aprovada" | "recusada";

const ESTADO_DO_CONVITE: Record<ModeracaoSemeada, string> = {
  aguardando_email: "pendente",
  aguardando_admin: "aceito",
  aprovada: "aceito",
  recusada: "revogado",
};

export type OpcoesDoApoio = {
  /** Endereço do dono do banco descartável; por padrão, `DATABASE_URL_OWNER`. */
  urlDoDono?: string;
  /** Só para a limpeza de uma lista maior que a fila (200): o teto de alvos apagados sobe até {@link TETO_MAXIMO_DA_LIMPEZA}. */
  teto?: number;
};

export const TETO_MAXIMO_DA_LIMPEZA = 250;

export type ContextoDaChave = {
  /** Sessão e usuário do Admin de teste com segundo fator que ligou a chave (para decidir a fila, se o teste quiser). */
  sessaoAdmin: string | null;
  adminUsuarioId: string | null;
  urlDoDono: string;
};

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

type Estado = { aberto: boolean; liberado: boolean; efetivo: boolean };

async function lerEstado(cliente: pg.Client): Promise<Estado> {
  const r = await cliente.query<{ aberto: boolean; liberado: boolean; efetivo: boolean }>(
    `select c.aberto, c.texto_juridico_liberado as liberado, admin.cadastro_aberto() as efetivo
       from ${CONFIG} c where c.id`,
  );
  const linha = r.rows[0];
  if (!linha || r.rows.length !== 1) {
    throw new Error("Recusado: a configuração do cadastro aberto não tem a linha única esperada.");
  }
  return linha;
}

function referenciaDeTeste(rotulo: string): string {
  return `teste-06-34-${rotulo}-${randomUUID().slice(0, 8)}`;
}

/**
 * Núcleo único: confere o banco, exige o ponto de partida desligado, prepara, roda `fn` e, num `finally`, desfaz e PROVA. Se o desfazer
 * ou a prova falham, o erro sobe (com o de `fn` anexado, se houve): nunca "limpo" sem medir.
 */
async function executar<T>(
  ligarAChave: boolean,
  fn: (contexto: ContextoDaChave) => Promise<T>,
  opcoes: OpcoesDoApoio,
): Promise<T> {
  // A trava (ver o fim do arquivo) vale do ponto de partida desligado até a prova de que voltou a desligada: outro worker não liga nem lê a chave no meio.
  const soltar = await segurarTravaDaChave(opcoes);
  try {
    return await executarComTrava(ligarAChave, fn, opcoes);
  } finally {
    await soltar();
  }
}

async function executarComTrava<T>(
  ligarAChave: boolean,
  fn: (contexto: ContextoDaChave) => Promise<T>,
  opcoes: OpcoesDoApoio,
): Promise<T> {
  const url = opcoes.urlDoDono ?? process.env.DATABASE_URL_OWNER;
  conferirBancoDescartavel(url);
  const urlConferida = url as string;

  let sessaoAdmin: string | null = null;
  let adminUsuarioId: string | null = null;
  const preparo = await conectarNoDescartavel(urlConferida);
  try {
    const antes = await lerEstado(preparo);
    if (antes.aberto || antes.liberado || antes.efetivo) {
      throw new Error(
        "Recusado: a chave ou a liberação do texto já está ligada neste banco; o apoio só parte de tudo desligado (nada foi alterado).",
      );
    }
  } catch (erro) {
    await preparo.end().catch(() => {});
    throw erro;
  }

  let falhaDeFn: { erro: unknown } | null = null;
  let resultado: T | undefined;
  try {
    try {
      await preparo.query(`update ${CONFIG} set texto_juridico_liberado = true where id`);
      if (ligarAChave) {
        const sessao = await criarSessaoDeTeste(preparo, "admin-com-segundo-fator");
        sessaoAdmin = sessao.sessaoId;
        adminUsuarioId = sessao.usuarioId;
        await preparo.query("select admin.alterar_cadastro_aberto($1::uuid, true, $2)", [
          sessaoAdmin,
          referenciaDeTeste("ligar"),
        ]);
        const dentro = await lerEstado(preparo);
        if (!dentro.efetivo) throw new Error("A chave não ficou ligada pela função real.");
      }
    } finally {
      await preparo.end().catch(() => {});
    }
    resultado = await fn({ sessaoAdmin, adminUsuarioId, urlDoDono: urlConferida });
  } catch (erro) {
    falhaDeFn = { erro };
  }

  // Desfazer: SEMPRE, em conexão nova (a de `fn` pode ter caído). Função real primeiro; o dono só como reserva para a chave.
  let falhaAoDesfazer: unknown = null;
  try {
    const fim = await conectarNoDescartavel(urlConferida);
    try {
      const atual = await lerEstado(fim);
      if (atual.aberto) {
        let sessaoDeDesligar = sessaoAdmin;
        try {
          if (sessaoDeDesligar === null) {
            sessaoDeDesligar = (await criarSessaoDeTeste(fim, "admin-com-segundo-fator")).sessaoId;
          }
          await fim.query("select admin.alterar_cadastro_aberto($1::uuid, false, $2)", [
            sessaoDeDesligar,
            referenciaDeTeste("desligar"),
          ]);
        } catch {
          // Reserva: a função real falhou (sessão vencida, por exemplo). O dono desliga, sem histórico, para a chave nunca ficar ligada.
          await fim.query(`update ${CONFIG} set aberto = false where id`);
        }
      }
      await fim.query(`update ${CONFIG} set texto_juridico_liberado = false where id`);
      const depois = await lerEstado(fim);
      if (depois.aberto || depois.liberado || depois.efetivo) {
        throw new Error(
          "FALHA DE SEGURANÇA DO TESTE: depois de desfazer, a chave ou a liberação do texto continua ligada.",
        );
      }
    } finally {
      await fim.end().catch(() => {});
    }
  } catch (erro) {
    falhaAoDesfazer = erro;
  }

  if (falhaAoDesfazer !== null) {
    throw new Error("Não foi possível desfazer e provar a chave desligada.", {
      cause: falhaDeFn ? new AggregateError([falhaAoDesfazer, falhaDeFn.erro]) : falhaAoDesfazer,
    });
  }
  if (falhaDeFn) throw falhaDeFn.erro;
  return resultado as T;
}

/**
 * Roda `fn` com o cadastro aberto LIGADO (`admin.cadastro_aberto()` verdadeiro), pelo caminho real. Ao fim, com `fn` lançando ou não,
 * desliga a chave pela função e volta `texto_juridico_liberado` a falso, e prova no banco. Recusa banco que não seja o descartável antes
 * de qualquer conexão, e recusa partir de chave já ligada.
 */
export function comCadastroAberto<T>(
  fn: (contexto: ContextoDaChave) => Promise<T>,
  opcoes: OpcoesDoApoio = {},
): Promise<T> {
  return executar(true, fn, opcoes);
}

/**
 * Para o percurso em que o Admin liga pela TELA: só `texto_juridico_liberado` vira verdadeiro. Ao fim, se a chave ficou ligada, desliga
 * pela função real; a liberação volta a falso; prova no banco (mesmas garantias de `comCadastroAberto`).
 */
export function comTextoJuridicoLiberado<T>(
  fn: (contexto: ContextoDaChave) => Promise<T>,
  opcoes: OpcoesDoApoio = {},
): Promise<T> {
  return executar(false, fn, opcoes);
}

function prefixoOuErro(prefixo: string): string {
  if (typeof prefixo !== "string" || !PREFIXO_DE_EMAIL.test(prefixo)) {
    throw new Error(
      "Recusado: prefixo de 6 a 40 caracteres, só minúsculas, dígitos e hífen (sem curinga).",
    );
  }
  return prefixo;
}

function emailOuErro(email: string): string {
  if (typeof email !== "string" || !EMAIL_DE_TESTE.test(email)) {
    throw new Error(`Recusado: o e-mail de teste termina em ${DOMINIO} (minúsculas, sem espaço).`);
  }
  return email;
}

export type ContaSemeada = { email: string; usuarioId: string; convite: string };

async function inserirConta(
  cliente: pg.Client,
  email: string,
  moderacao: ModeracaoSemeada,
): Promise<ContaSemeada> {
  const conta = await cliente.query<{ id: string }>(
    `insert into auth."user" (email, email_verified, role) values ($1, $2, 'estudante') returning id`,
    [email, moderacao !== "aguardando_email"],
  );
  const usuarioId = (conta.rows[0] as { id: string }).id;
  const estado = ESTADO_DO_CONVITE[moderacao];
  const convite = await cliente.query<{ id: string }>(
    `insert into admin.convite (email_norm, estado, origem, moderacao, aceito_em, revogado_em)
     values ($1, $2, 'aberto', $3,
             case when $2 = 'aceito' then now() end,
             case when $2 = 'revogado' then now() end)
     returning id`,
    [email, estado, moderacao],
  );
  return { email, usuarioId, convite: (convite.rows[0] as { id: string }).id };
}

/** Uma conta de Estudante com convite `aberto` na moderação pedida (como dono; sem ligar a chave). */
export async function semearContaEmAnalise(
  email: string,
  moderacao: ModeracaoSemeada,
  opcoes: OpcoesDoApoio = {},
): Promise<ContaSemeada> {
  const url = opcoes.urlDoDono ?? process.env.DATABASE_URL_OWNER;
  conferirBancoDescartavel(url);
  const e = emailOuErro(email);
  if (!(moderacao in ESTADO_DO_CONVITE)) throw new Error("Recusado: moderação desconhecida.");
  const cliente = await conectarNoDescartavel(url);
  try {
    await cliente.query("begin");
    try {
      const conta = await inserirConta(cliente, e, moderacao);
      await cliente.query("commit");
      return conta;
    } catch (erro) {
      await cliente.query("rollback").catch(() => {});
      throw erro;
    }
  } finally {
    await cliente.end().catch(() => {});
  }
}

/** `n` contas em `aguardando_admin` (a fila do Admin), com e-mails `<prefixo>-fila-<i>@exemplo.invalid`, numa transação só. */
export async function semearFilaDeCadastros(
  prefixo: string,
  n: number,
  opcoes: OpcoesDoApoio = {},
): Promise<ContaSemeada[]> {
  const url = opcoes.urlDoDono ?? process.env.DATABASE_URL_OWNER;
  conferirBancoDescartavel(url);
  const p = prefixoOuErro(prefixo);
  if (!Number.isInteger(n) || n < 0 || n > TETO_DE_CADASTROS) {
    throw new Error(`Recusado: a fila tem de ter de 0 a ${TETO_DE_CADASTROS} cadastros.`);
  }
  if (n === 0) return [];
  const cliente = await conectarNoDescartavel(url);
  try {
    await cliente.query("begin");
    try {
      const contas: ContaSemeada[] = [];
      for (let i = 1; i <= n; i++) {
        contas.push(await inserirConta(cliente, `${p}-fila-${i}${DOMINIO}`, "aguardando_admin"));
      }
      await cliente.query("commit");
      return contas;
    } catch (erro) {
      await cliente.query("rollback").catch(() => {});
      throw erro;
    }
  } finally {
    await cliente.end().catch(() => {});
  }
}

/**
 * `n` convites `aberto` já decididos (`aprovada` ou `recusada`), SEM conta de usuário, como dono do descartável (06-47.1: lista maior que uma
 * página). `moderado_em` desce de 1 em 1 minuto a partir de agora: o de número `n` é o MAIS ANTIGO (o último da tela). O e-mail é
 * `<prefixo>-lote-<g>@exemplo.invalid`; devolve o id do convite de cada `g`, na ordem de `g`.
 */
export async function semearDecididasEmLote(
  prefixo: string,
  n: number,
  moderacao: "aprovada" | "recusada",
  opcoes: OpcoesDoApoio = {},
): Promise<string[]> {
  const url = opcoes.urlDoDono ?? process.env.DATABASE_URL_OWNER;
  conferirBancoDescartavel(url);
  const p = prefixoOuErro(prefixo);
  if (!Number.isInteger(n) || n < 1 || n > TETO_MAXIMO_DA_LIMPEZA - 1) {
    throw new Error(`Recusado: o lote tem de ter de 1 a ${TETO_MAXIMO_DA_LIMPEZA - 1} cadastros.`);
  }
  const cliente = await conectarNoDescartavel(url);
  try {
    const r = await cliente.query<{ id: string }>(
      `insert into admin.convite (email_norm, estado, origem, moderacao, aceito_em, revogado_em, moderado_em, motivo_moderacao)
       select $1 || '-lote-' || g || $2, case when $3 = 'recusada' then 'revogado' else 'aceito' end, 'aberto', $3,
              case when $3 = 'aprovada' then now() end, case when $3 = 'recusada' then now() end,
              now() - make_interval(mins => g), 'Lote de teste.'
         from generate_series(1, $4::int) g
       order by g
       returning id`,
      [p, DOMINIO, moderacao, n],
    );
    return r.rows.map((l) => l.id);
  } finally {
    await cliente.end().catch(() => {});
  }
}

export type ModeracaoLida = {
  estado: string;
  moderacao: string;
  origem: string;
  moderadoEm: Date | null;
  moderadoPor: string | null;
  motivo: string | null;
  papelDaConta: string | null;
};

/** Lê (só leitura) o convite e a conta de um e-mail; `null` se não há convite. */
export async function lerModeracao(
  email: string,
  opcoes: OpcoesDoApoio = {},
): Promise<ModeracaoLida | null> {
  const url = opcoes.urlDoDono ?? process.env.DATABASE_URL_OWNER;
  conferirBancoDescartavel(url);
  const e = emailOuErro(email);
  const cliente = await conectarNoDescartavel(url);
  try {
    const r = await cliente.query<{
      estado: string;
      moderacao: string;
      origem: string;
      moderado_em: Date | null;
      moderado_por: string | null;
      motivo_moderacao: string | null;
      papel: string | null;
    }>(
      `select c.estado, c.moderacao, c.origem, c.moderado_em, c.moderado_por, c.motivo_moderacao, u.role as papel
         from admin.convite c left join auth."user" u on u.email = c.email_norm
        where c.email_norm = $1`,
      [e],
    );
    const l = r.rows[0];
    if (!l) return null;
    return {
      estado: l.estado,
      moderacao: l.moderacao,
      origem: l.origem,
      moderadoEm: l.moderado_em,
      moderadoPor: l.moderado_por,
      motivo: l.motivo_moderacao,
      papelDaConta: l.papel,
    };
  } finally {
    await cliente.end().catch(() => {});
  }
}

/**
 * Apaga SÓ o que leva o prefixo da execução: convites, contas de Estudante (com sessões e contas ligadas por cascata) e verificações
 * dessas contas. Antes de escrever, conta os alvos e aborta sem escrever se passa do teto; nenhum curinga (`starts_with`), só o domínio
 * `.invalid`, nunca conta de Admin. Devolve o que apagou.
 */
export async function limparCadastroAberto(
  prefixo: string,
  opcoes: OpcoesDoApoio = {},
): Promise<{ convites: number; usuarios: number; verificacoes: number }> {
  const url = opcoes.urlDoDono ?? process.env.DATABASE_URL_OWNER;
  conferirBancoDescartavel(url);
  const p = prefixoOuErro(prefixo);
  const cliente = await conectarNoDescartavel(url);
  try {
    await cliente.query("begin");
    try {
      const contas = await cliente.query<{ id: string; email: string }>(
        `select id, email from auth."user"
          where starts_with(email, $1) and right(email, ${DOMINIO.length}) = $2 and role = 'estudante'`,
        [p, DOMINIO],
      );
      const convites = await cliente.query<{ id: string }>(
        // Convite de endereço que tem conta de Admin nunca é desta execução (06-47): fica, como a própria conta.
        `select c.id from admin.convite c
          where starts_with(c.email_norm, $1) and right(c.email_norm, ${DOMINIO.length}) = $2
            and not exists (select 1 from auth."user" u where u.email = c.email_norm and u.role <> 'estudante')`,
        [p, DOMINIO],
      );
      const teto = Math.min(opcoes.teto ?? TETO_DE_CADASTROS, TETO_MAXIMO_DA_LIMPEZA);
      if (contas.rows.length > teto || convites.rows.length > teto) {
        throw new Error(`Recusado: passa do teto de ${teto} alvos; nada foi apagado.`);
      }
      const emails = contas.rows.map((c) => c.email);
      const idsDeContas = contas.rows.map((c) => c.id);
      const idsDeConvites = convites.rows.map((c) => c.id);

      let verificacoes = 0;
      if (emails.length > 0) {
        // O identificador da verificação carrega o e-mail (`<tipo>-otp-<e-mail>`, ou o próprio e-mail): casa só os da lista lida.
        const v = await cliente.query(
          `delete from auth.verification v
            where exists (select 1 from unnest($1::text[]) e
                           where v.identifier = e or v.identifier like '%-otp-' || e)`,
          [emails],
        );
        verificacoes = v.rowCount ?? 0;
      }
      let nConvites = 0;
      if (idsDeConvites.length > 0) {
        const c = await cliente.query("delete from admin.convite where id = any($1::uuid[])", [
          idsDeConvites,
        ]);
        nConvites = c.rowCount ?? 0;
        if (nConvites !== idsDeConvites.length) {
          throw new Error("Limpeza abortada: a contagem de convites apagados não bate com a lida.");
        }
      }
      let nUsuarios = 0;
      if (idsDeContas.length > 0) {
        const u = await cliente.query(
          `delete from auth."user" where id = any($1::uuid[]) and role = 'estudante'`,
          [idsDeContas],
        );
        nUsuarios = u.rowCount ?? 0;
        if (nUsuarios !== idsDeContas.length) {
          throw new Error("Limpeza abortada: a contagem de contas apagadas não bate com a lida.");
        }
      }
      await cliente.query("commit");
      return { convites: nConvites, usuarios: nUsuarios, verificacoes };
    } catch (erro) {
      await cliente.query("rollback").catch(() => {});
      throw erro;
    }
  } finally {
    await cliente.end().catch(() => {});
  }
}

// ───────────────────────── a trava da chave (um toggle por vez no banco da execução) ─────────────────────────
//
// A chave do cadastro aberto, o histórico dela e as contagens de `privado.*` são GLOBAIS no banco descartável da execução, e o Playwright roda
// vários arquivos ao mesmo tempo (3 workers, `fullyParallel`). Quem liga a chave (`comCadastroAberto`, `comTextoJuridicoLiberado`) ou AFIRMA a partida
// desligada (`chave.spec`, `sem-email-em-log`, ...) disputava o mesmo estado: o spec que esperava "fechada" lia "aberta" no meio do teste de outro worker.
//
// A trava é consultiva do Postgres (`pg_advisory_lock`), de SESSÃO, numa conexão própria por processo de teste, com chave fixa: quem liga e quem afirma
// "desligada" entram um de cada vez. Solta ao desfazer; se o processo morre, o servidor solta sozinho ao fechar a conexão. É REENTRANTE por processo
// (contador): um arquivo que a segura de `beforeAll` a `afterAll` pode chamar `comCadastroAberto` dentro dos testes sem se travar. O tempo esperando a
// trava NÃO conta no prazo do teste (o prazo sobe pelo tempo esperado), para o teste curto que espera um arquivo longo não estourar por causa da fila.
const CHAVE_DA_TRAVA = "jnf-e2e-chave-do-cadastro-aberto";
/** Quanto uma execução espera a trava antes de desistir com erro (nunca espera para sempre). */
export const ESPERA_MAXIMA_DA_TRAVA_MS = 25 * 60_000;
const PASSO_DA_TRAVA_MS = 250;

let trava: { cliente: pg.Client; usos: number } | null = null;
let obtendo: Promise<void> | null = null;

/**
 * Prazo do teste (ou do gancho) que fica parado enquanto espera: lê o prazo UMA vez e a cada chamada fixa `base + total esperado`. Somar ao
 * `info.timeout` lido de novo não funciona (medido: num gancho ele devolve sempre o prazo-base, e o gancho estourava em 125 s).
 */
async function criarRelogioParado(): Promise<(esperadoMs: number) => void> {
  try {
    const { test } = await import("@playwright/test");
    const info = test.info();
    const base = info.timeout;
    let total = 0;
    return (esperadoMs) => {
      total += esperadoMs;
      info.setTimeout(base + total);
    };
  } catch {
    // Fora do Playwright (teste de integração do vitest) não há prazo a estender.
    return () => {};
  }
}

async function adquirirTrava(url: string): Promise<void> {
  const inicio = Date.now();
  const estender = await criarRelogioParado();

  const cliente = await conectarNoDescartavel(url);
  cliente.on("error", () => {});
  try {
    // O prazo do teste (ou do gancho `beforeAll`) fica PARADO enquanto espera: a cada 5 s sobe o que passou. Estender só depois de obter a trava
    // não basta, o gancho estoura antes (medido: "beforeAll hook timeout of 60000ms exceeded").
    let ultimaExtensao = inicio;
    for (;;) {
      const r = await cliente.query<{ ok: boolean }>(
        "select pg_try_advisory_lock(hashtext($1)) as ok",
        [CHAVE_DA_TRAVA],
      );
      if (r.rows[0]?.ok) break;
      if (Date.now() - ultimaExtensao >= 5000) {
        const agora = Date.now();
        estender(agora - ultimaExtensao);
        ultimaExtensao = agora;
      }
      if (Date.now() - inicio > ESPERA_MAXIMA_DA_TRAVA_MS) {
        throw new Error(
          `A trava da chave do cadastro aberto não ficou livre em ${ESPERA_MAXIMA_DA_TRAVA_MS / 60_000} min (outro arquivo a segura).`,
        );
      }
      await new Promise((resolver) => setTimeout(resolver, PASSO_DA_TRAVA_MS));
    }
  } catch (erro) {
    await cliente.end().catch(() => {});
    throw erro;
  }
  trava = { cliente, usos: 1 };
}

/**
 * Segura a trava da chave até o `soltar` devolvido. Reentrante por processo. Confere o banco descartável antes de qualquer conexão.
 * Quem afirma "a chave está desligada" lê o estado SÓ com a trava na mão: ninguém liga a chave enquanto ela dura.
 */
export async function segurarTravaDaChave(
  opcoes: OpcoesDoApoio = {},
): Promise<() => Promise<void>> {
  const url = opcoes.urlDoDono ?? process.env.DATABASE_URL_OWNER;
  conferirBancoDescartavel(url);
  while (obtendo) await obtendo.catch(() => {});
  if (trava) {
    trava.usos += 1;
  } else {
    obtendo = adquirirTrava(url as string);
    try {
      await obtendo;
    } finally {
      obtendo = null;
    }
  }
  let solta = false;
  return async () => {
    if (solta) return;
    solta = true;
    const atual = trava;
    if (!atual) return;
    atual.usos -= 1;
    if (atual.usos > 0) return;
    trava = null;
    try {
      await atual.cliente.query("select pg_advisory_unlock_all()");
    } finally {
      await atual.cliente.end().catch(() => {});
    }
  };
}

/**
 * Roda `fn` com a trava da chave na mão, SEM ligar nada: para o teste que AFIRMA a partida desligada (`aberto = false`, 404 do cadastro, texto de
 * entrada do grupo fechado) e não pode ler a chave no meio do teste de outro worker. Solta no `finally`.
 */
export async function comChaveDesligadaGarantida<T>(
  fn: () => Promise<T>,
  opcoes: OpcoesDoApoio = {},
): Promise<T> {
  const soltar = await segurarTravaDaChave(opcoes);
  try {
    return await fn();
  } finally {
    await soltar();
  }
}

/**
 * Segura a trava da chave no arquivo INTEIRO (de `beforeAll` a `afterAll`): para o spec sem `beforeAll`/`afterAll` próprios que tem teste dependente da
 * chave desligada fora dos `comCadastroAberto`. Quem já tem esses ganchos chama `segurarTravaDaChave` neles, para soltar DEPOIS das provas.
 * Uso: `travarChaveNoArquivo(test)` logo depois dos imports do spec.
 */
export function travarChaveNoArquivo(t: {
  beforeAll: (fn: () => Promise<void>) => void;
  afterAll: (fn: () => Promise<void>) => void;
}): void {
  let soltar: (() => Promise<void>) | null = null;
  t.beforeAll(async () => {
    soltar = await segurarTravaDaChave();
  });
  t.afterAll(async () => {
    await soltar?.();
    soltar = null;
  });
}
