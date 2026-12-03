import pg from "pg";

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
// `Authorization: Bearer` e a descarta. O token REAL nunca entra aqui (G10). As duas funções de banco só aceitam o banco descartável LOCAL
// (host 127.0.0.1 ou localhost, sem parâmetros na URL) e, ao recusar, a mensagem NUNCA traz a URL, o host nem o nome do banco.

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

/** Abre o cliente do DONO do banco da execução, recusando tudo que não seja o descartável local. */
async function comDono<T>(env: FonteDeEnv, fn: (c: pg.Client) => Promise<T>): Promise<T> {
  const url = env.DATABASE_URL_OWNER;
  let alvoLocal = false;
  if (typeof url === "string" && url !== "" && !/[?#]/.test(url)) {
    try {
      alvoLocal = ["127.0.0.1", "localhost"].includes(new URL(url).hostname);
    } catch {
      alvoLocal = false;
    }
  }
  if (!alvoLocal || url === undefined) {
    throw new Error(
      "Recusado: o Assistente de teste só liga e desliga no banco descartável local.",
    );
  }
  const cliente = new pg.Client({ connectionString: url });
  await cliente.connect();
  try {
    return await fn(cliente);
  } finally {
    await cliente.end().catch(() => {});
  }
}

/** Liga o Assistente no banco da execução (interruptor, cota 20 por dia, crédito 300000 unidades, provedor ativo com limites). */
export async function ligarAssistenteDeTeste(env: FonteDeEnv = process.env): Promise<void> {
  await comDono(env, async (c) => {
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
export async function desligarAssistenteDeTeste(env: FonteDeEnv = process.env): Promise<void> {
  await comDono(env, async (c) => {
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
