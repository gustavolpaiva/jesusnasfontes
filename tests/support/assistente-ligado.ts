import pg from "pg";
import { PORTA_BANCO_LOCAL } from "./banco-local";

// Fiação de teste do Assistente (plano 04-13a, ASST-01, AD-02, AD-08, G10; T-04-127). Só para o e2e e os testes de integração; nada daqui é
// importado por código do produto.
//
//   ambienteDoAssistenteParaE2E(baseUrl)   as quatro variáveis que o executor de e2e entrega SÓ ao processo do Next (o filho do Playwright):
//                                          o marcador `JNF_E2E=1` (a porta do loopback http, regra de `motores-do-app.ts`), a conta e a chave de
//                                          teste da Cloudflare e `ASSISTENTE_MOTORES` apontando para o servidor FICTÍCIO em 127.0.0.1.
//   ligarAssistenteDeTeste(env)            liga o Assistente no banco DA EXECUÇÃO, como dono do banco: interruptor, cota diária, crédito
//                                          mensal e o provedor `cloudflare-workers-ai` ativo com limites. É o ato do Admin com segundo fator
//                                          que a Fase 4 NÃO faz em produção (AD-02): aqui só existe para o e2e.
//   desligarAssistenteDeTeste(env)         devolve o banco ao estado de fábrica da migração 0044 (desligado, cota 0, crédito 0, provedor
//                                          inativo e sem limite conhecido).
//
// Segurança: a chave de teste é uma constante FICTÍCIA e fixa, sem forma de segredo de nenhum provedor; o servidor fictício a recebe como
// `Authorization: Bearer` e a descarta. O token REAL nunca entra aqui (G10). As duas funções de banco só aceitam o banco descartável da execução
// (a forma exata `postgres://postgres@127.0.0.1:<porta do harness>/teste_<pid>_<8 hex>`, confirmada no próprio banco) e, ao recusar, a mensagem
// NUNCA traz a URL, o host, a porta nem o nome do banco. Um Postgres local PERSISTENTE (porta 5432) é recusado, embora também seja 127.0.0.1.

/** Chave de teste do e2e: fictícia e fixa (o fictício só confere que o cabeçalho existe). */
export const CHAVE_DE_TESTE_DO_E2E = "chave-de-teste-do-e2e-ficticia";
/** O id da linha do provedor no banco e o id do motor na configuração (o MESMO, é o que o livro de cota lê). */
export const ID_DO_PROVEDOR_DE_TESTE = "cloudflare-workers-ai";
/** Modelo com preço em `TABELA_DE_NEURONS` (sem preço o motor não compõe). */
export const MODELO_DE_TESTE = "@cf/zai-org/glm-4.7-flash";
const PRAZO_DO_MOTOR_DE_TESTE_MS = 10_000;

/**
 * O ambiente do Assistente para o e2e, a partir do `baseUrl` do servidor fictício (`iniciarCloudflareFicticia`). A conta é a que o PRÓPRIO
 * `baseUrl` anuncia no caminho (o fictício só atende essa conta e responde 404 a qualquer outra); no motor ela vai pelo marcador
 * `{CLOUDFLARE_ACCOUNT_ID}`, como na configuração real. Recusa um `baseUrl` que não seja http em loopback com uma conta no caminho.
 */
export function ambienteDoAssistenteParaE2E(baseUrlDoFicticio: string): Record<string, string> {
  let url: URL;
  try {
    url = new URL(baseUrlDoFicticio);
  } catch {
    throw new Error("baseUrl do fictício inválido");
  }
  const conta = /^\/client\/v4\/accounts\/([A-Za-z0-9_-]{1,128})\/ai\/v1$/.exec(url.pathname)?.[1];
  if (url.protocol !== "http:" || url.hostname !== "127.0.0.1" || conta === undefined) {
    throw new Error("baseUrl do fictício inválido");
  }
  const baseUrl = baseUrlDoFicticio.replace(
    `/accounts/${conta}/`,
    "/accounts/{CLOUDFLARE_ACCOUNT_ID}/",
  );
  return {
    JNF_E2E: "1",
    CLOUDFLARE_ACCOUNT_ID: conta,
    CLOUDFLARE_API_TOKEN: CHAVE_DE_TESTE_DO_E2E,
    ASSISTENTE_MOTORES: JSON.stringify([
      {
        id: ID_DO_PROVEDOR_DE_TESTE,
        baseUrl,
        modelo: MODELO_DE_TESTE,
        nomeDaVariavelDaChave: "CLOUDFLARE_API_TOKEN",
        timeoutMs: PRAZO_DO_MOTOR_DE_TESTE_MS,
      },
    ]),
  };
}

type FonteDeEnv = Record<string, string | undefined>;

/** O que o ajudante usa de um cliente de banco (o `pg.Client` serve; os testes de unidade passam um simulado). */
export type ClienteDeTeste = {
  connect(): Promise<unknown>;
  query(texto: string, valores?: unknown[]): Promise<{ rows: Record<string, unknown>[] }>;
  end(): Promise<unknown>;
};
export type OpcoesDoAjudante = { abrirCliente?: (url: string) => ClienteDeTeste };

const abrirClienteReal = (url: string): ClienteDeTeste =>
  new pg.Client({ connectionString: url }) as unknown as ClienteDeTeste;

const RECUSA =
  "Recusado: o Assistente de teste só liga e desliga no banco descartável da execução do e2e.";

// A forma EXATA que `criarBancoDeExecucao` (tests/support/banco-local.ts) devolve: `postgres://postgres@127.0.0.1:<porta do descartável>/teste_<pid>_<8 hex>`.
// Casa a URL inteira (âncoras, sem consulta, fragmento, senha, host por nome nem porta outra): a porta 5432 e qualquer banco de desenvolvimento
// local, que TAMBÉM são 127.0.0.1, ficam de fora. Mensagem de recusa fixa: nunca a URL, o host, a porta nem o banco.
const URL_DO_DESCARTAVEL = new RegExp(
  `^postgres://postgres@127\\.0\\.0\\.1:${PORTA_BANCO_LOCAL}/(teste_[0-9]+_[0-9a-f]{8})$`,
);

/** O nome do banco da URL do descartável, ou lança a recusa. */
function bancoDoDescartavel(url: string | undefined): string {
  const nome = typeof url === "string" ? URL_DO_DESCARTAVEL.exec(url)?.[1] : undefined;
  if (nome === undefined) throw new Error(RECUSA);
  return nome;
}

/**
 * Abre o cliente do DONO do banco da execução. Duas barreiras, nesta ordem: (1) a URL tem de ser a forma exata do descartável (nenhum cliente é
 * aberto antes); (2) já conectado, o PRÓPRIO banco confirma o nome (`current_database()`) e o marcador de ambiente (`acervo.ambiente` = `dev`)
 * ANTES de qualquer escrita; falha ao conferir é recusa. Limite conhecido: o conjunto de bancos criados é do processo do executor, que o spec
 * não enxerga; por isso a identidade é a forma do nome, a porta exclusiva do harness e a conferência no banco, não um registro em memória.
 */
async function comDono<T>(
  env: FonteDeEnv,
  opcoes: OpcoesDoAjudante,
  fn: (c: ClienteDeTeste) => Promise<T>,
): Promise<T> {
  const nome = bancoDoDescartavel(env.DATABASE_URL_OWNER);
  const cliente = (opcoes.abrirCliente ?? abrirClienteReal)(env.DATABASE_URL_OWNER as string);
  await cliente.connect();
  try {
    let confere = false;
    try {
      const banco = await cliente.query("select current_database() as banco");
      const ambiente = await cliente.query("select nome from acervo.ambiente");
      confere = banco.rows[0]?.banco === nome && ambiente.rows[0]?.nome === "dev";
    } catch {
      confere = false;
    }
    if (!confere) throw new Error(RECUSA);
    return await fn(cliente);
  } finally {
    await cliente.end().catch(() => {});
  }
}

/** Liga o Assistente no banco da execução (interruptor, cota 20 por dia, crédito 300000 unidades, provedor ativo com limites). */
export async function ligarAssistenteDeTeste(
  env: FonteDeEnv = process.env,
  opcoes: OpcoesDoAjudante = {},
): Promise<void> {
  await comDono(env, opcoes, async (c) => {
    await c.query("begin");
    try {
      await c.query(
        `update acervo.assistente_configuracao
            set ligado = true, cota_diaria_estudante = 20, credito_mensal_unidades = 300000`,
      );
      await c.query(
        `insert into acervo.assistente_provedor
           (id, ativo, limite_rpm, limite_rpd, limite_unidades_dia, limite_concorrencia)
         values ($1, true, 60, 1000, 10000, 3)
         on conflict (id) do update
           set ativo = true, limite_rpm = 60, limite_rpd = 1000,
               limite_unidades_dia = 10000, limite_concorrencia = 3`,
        [ID_DO_PROVEDOR_DE_TESTE],
      );
      await c.query("commit");
    } catch (erro) {
      await c.query("rollback").catch(() => {});
      throw erro;
    }
  });
}

/** Desliga o Assistente no banco da execução e o devolve ao estado de fábrica da migração. */
export async function desligarAssistenteDeTeste(
  env: FonteDeEnv = process.env,
  opcoes: OpcoesDoAjudante = {},
): Promise<void> {
  await comDono(env, opcoes, async (c) => {
    await c.query("begin");
    try {
      await c.query(
        `update acervo.assistente_configuracao
            set ligado = false, cota_diaria_estudante = 0, credito_mensal_unidades = 0`,
      );
      await c.query(
        `update acervo.assistente_provedor
            set ativo = false, limite_rpm = null, limite_rpd = null,
                limite_unidades_dia = null, limite_concorrencia = 3
          where id = $1`,
        [ID_DO_PROVEDOR_DE_TESTE],
      );
      await c.query("commit");
    } catch (erro) {
      await c.query("rollback").catch(() => {});
      throw erro;
    }
  });
}
