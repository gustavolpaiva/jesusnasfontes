// Passo de carga do atestado público do portão do gabarito (plano 04-25, ASST-13, AD-07, T-04-71). Lê `data/assistente-aprovacao.json`
// (uma lista de aprovações, formato fechado do plano 04-23b), valida TUDO com `esquemaDaAprovacao` ANTES de abrir qualquer conexão e
// registra cada aprovação pela função `acervo.assistente_registrar_aprovacao` (migração 0050), como `jnf_carga`, numa transação só:
// todo ou nada. É idempotente: o banco devolve `false` para o triplete (motor, modelo, versão de instruções) que já existe e não escreve
// nada (a primeira aprovação nunca muda), e isso conta como "já carregada", nunca como erro.
//
// Uso (a credencial do banco entra pelo ambiente do processo, por NOME; nunca como argumento nem em arquivo):
//   pnpm exec tsx scripts/assistente/carregar-aprovacao.ts [caminho-do-arquivo]
//
// O arquivo AUSENTE é normal (ainda não houve portão): sai 0 com "nenhuma aprovação a carregar", sem conectar. Lista vazia também.
// O arquivo é PÚBLICO e só tem identificadores, hashes e contagens; mesmo assim a saída traz só rótulos e contagens: nunca o conteúdo
// do arquivo, o caminho, hash, modelo, métrica nem a mensagem do analisador de JSON (que cita pedaços do texto). Um atestado recusado
// é descrito por `descreverRecusa` (caminho e código), nunca pelas "issues" cruas do zod.
//
// Saídas: 0 (carregado, já carregado ou nada a carregar) · 1 (arquivo inválido, ambiente recusado, banco) · 2 (uso).
// Roda no build de produção SEM tolerância (plano 04-25): atestado inválido para o deploy, e a produção segue na versão anterior.
// Não importa nada de `src/app`.

import { readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import pg from "pg";
import { decidirAmbiente } from "../../src/db/ambiente";
import { sanitizarErroDeBanco } from "../../src/db/erro-banco";
import { urlDoPapel } from "../../src/db/url";
import { registrarErro } from "../../src/lib/registro";
import {
  descreverRecusa,
  type EntradaDeAprovacao,
  esquemaDaAprovacao,
} from "../../src/modules/assistente/aprovacao";

const RAIZ = fileURLToPath(new URL("../../", import.meta.url));

export const CAMINHO_PADRAO = path.join(RAIZ, "data", "assistente-aprovacao.json");
/** 64 entradas de uns 700 bytes somam menos de 50 KiB; o teto deixa folga larga e nunca lê um arquivo ilimitado. */
export const MAXIMO_DE_BYTES_DO_ARQUIVO = 256 * 1024;

export const MSG_NENHUMA = "nenhuma aprovação a carregar";
export const MSG_USO = "uso: carregar-aprovacao [caminho-do-arquivo]";
export const MSG_ARQUIVO_ILEGIVEL = "arquivo de aprovação ilegível";
export const MSG_ARQUIVO_GRANDE = "arquivo de aprovação acima do tamanho permitido";
export const MSG_JSON_INVALIDO = "arquivo de aprovação não é JSON válido";
export const MSG_FALHA_DO_BANCO = "falha ao carregar a aprovação";

/** Falha nossa, com texto fixo e seguro para imprimir (nunca conteúdo do arquivo nem dado de conexão). */
export class ErroDeAprovacao extends Error {
  override name = "ErroDeAprovacao";
}

export type Saida = { codigo: 0 | 1 | 2; stdout?: string; stderr?: string };

export type ResultadoDaCarga = { carregadas: number; jaCarregadas: number };

export type DependenciasDaCarga = {
  abrirBanco?: () => Promise<pg.Client>;
  vercelEnv?: string | undefined;
};

const CODIGO_SEGURO = /^[A-Za-z0-9_]{1,32}$/;

/**
 * Lê e valida o arquivo. `null` é "ausente" (ENOENT: normal). Qualquer outra falha de leitura, tamanho, JSON ou formato lança
 * `ErroDeAprovacao` com texto fixo (ou com as linhas de `descreverRecusa`).
 */
export function lerAprovacoes(caminho: string): EntradaDeAprovacao[] | null {
  let tamanho: number;
  try {
    const info = statSync(caminho);
    if (!info.isFile()) throw new ErroDeAprovacao(MSG_ARQUIVO_ILEGIVEL);
    tamanho = info.size;
  } catch (erro) {
    if (erro instanceof ErroDeAprovacao) throw erro;
    if ((erro as NodeJS.ErrnoException | null)?.code === "ENOENT") return null;
    throw new ErroDeAprovacao(MSG_ARQUIVO_ILEGIVEL);
  }
  if (tamanho > MAXIMO_DE_BYTES_DO_ARQUIVO) throw new ErroDeAprovacao(MSG_ARQUIVO_GRANDE);

  let texto: string;
  try {
    texto = readFileSync(caminho, "utf8");
  } catch {
    throw new ErroDeAprovacao(MSG_ARQUIVO_ILEGIVEL);
  }
  // O arquivo pode ter crescido entre a conferência e a leitura: confere de novo, em bytes.
  if (Buffer.byteLength(texto, "utf8") > MAXIMO_DE_BYTES_DO_ARQUIVO)
    throw new ErroDeAprovacao(MSG_ARQUIVO_GRANDE);

  let bruto: unknown;
  try {
    bruto = JSON.parse(texto);
  } catch {
    // A mensagem do analisador cita trechos do texto: nunca é impressa.
    throw new ErroDeAprovacao(MSG_JSON_INVALIDO);
  }
  const lido = esquemaDaAprovacao.safeParse(bruto);
  if (!lido.success) {
    throw new ErroDeAprovacao(
      `arquivo de aprovação recusado:\n${descreverRecusa(lido.error).join("\n")}`,
    );
  }
  return lido.data;
}

/**
 * Registra as aprovações, em ordem, DENTRO da transação que o chamador abriu: a função do banco valida de novo o formato e devolve
 * `true` (gravou) ou `false` (o triplete já existia; nada foi escrito).
 */
export async function carregarAprovacoes(
  cliente: pg.Client,
  entradas: readonly EntradaDeAprovacao[],
): Promise<ResultadoDaCarga> {
  let carregadas = 0;
  let jaCarregadas = 0;
  for (const e of entradas) {
    const r = await cliente.query<{ gravou: boolean | null }>(
      "select acervo.assistente_registrar_aprovacao($1::text, $2::text, $3::text, $4::text, $5::text, $6::text, $7::text, $8::jsonb) as gravou",
      [
        e.motor,
        e.modelo,
        e.versao_instrucoes,
        e.execucao_sha256,
        e.criterios_commit,
        e.criterios_sha256,
        e.acervo_identidade,
        JSON.stringify(e.metricas),
      ],
    );
    const gravou = r.rows[0]?.gravou;
    if (gravou === true) carregadas += 1;
    else if (gravou === false) jaCarregadas += 1;
    else throw new ErroDeAprovacao("a função de registro não devolveu um valor válido");
  }
  return { carregadas, jaCarregadas };
}

/** Conecta como `jnf_carga` pelo host direto. A URL é segredo e nunca sai desta função. */
async function abrirCargaPadrao(): Promise<pg.Client> {
  let url: string;
  try {
    url = urlDoPapel("carga", { agrupada: false });
  } catch (erro) {
    // A mensagem do leitor de ambiente lista só NOMES de variável.
    throw new ErroDeAprovacao(erro instanceof Error ? erro.message : "ambiente do banco inválido");
  }
  const cliente = new pg.Client({ connectionString: url });
  try {
    await cliente.connect();
  } catch (erro) {
    await cliente.end().catch(() => {});
    throw sanitizarErroDeBanco(erro);
  }
  return cliente;
}

export async function executar(
  argv: readonly string[],
  deps: DependenciasDaCarga = {},
): Promise<Saida> {
  if (argv.length > 1 || (argv.length === 1 && (argv[0] === "" || argv[0]?.startsWith("-")))) {
    return { codigo: 2, stderr: MSG_USO };
  }
  const caminho = argv[0] === undefined ? CAMINHO_PADRAO : path.resolve(argv[0]);
  const vercelEnv = "vercelEnv" in deps ? deps.vercelEnv : process.env.VERCEL_ENV;

  let entradas: EntradaDeAprovacao[] | null;
  try {
    entradas = lerAprovacoes(caminho);
  } catch (erro) {
    if (erro instanceof ErroDeAprovacao) return { codigo: 1, stderr: erro.message };
    registrarErro("assistente-carregar-aprovacao", erro);
    return { codigo: 1, stderr: MSG_ARQUIVO_ILEGIVEL };
  }
  if (entradas === null || entradas.length === 0) return { codigo: 0, stdout: MSG_NENHUMA };

  let cliente: pg.Client | undefined;
  let aberta = false;
  try {
    cliente = await (deps.abrirBanco ?? abrirCargaPadrao)();
    await cliente.query("begin");
    aberta = true;
    // O ambiente é conferido ANTES de qualquer escrita: banco de produção só no build de produção, e o contrário.
    const amb = await cliente.query<{ nome: string }>("select nome from acervo.ambiente");
    if (amb.rows.length !== 1 || !amb.rows[0])
      throw new ErroDeAprovacao("marcador de ambiente ausente no banco: rode as migrações");
    decidirAmbiente(amb.rows[0].nome, vercelEnv);
    const r = await carregarAprovacoes(cliente, entradas);
    await cliente.query("commit");
    aberta = false;
    return {
      codigo: 0,
      stdout: `aprovações: carregadas=${r.carregadas} ja_carregadas=${r.jaCarregadas}`,
    };
  } catch (erro) {
    if (aberta && cliente) await cliente.query("rollback").catch(() => {});
    if (erro instanceof ErroDeAprovacao) return { codigo: 1, stderr: erro.message };
    if (erro instanceof Error && erro.name === "AmbienteRecusado")
      return { codigo: 1, stderr: erro.message };
    // O erro do banco ou do driver pode carregar valor: só o contexto, a classe e o SQLSTATE vão adiante.
    const limpo = sanitizarErroDeBanco(erro);
    registrarErro("assistente-carregar-aprovacao", limpo);
    const codigo = (limpo as { code?: unknown } | null)?.code;
    return {
      codigo: 1,
      stderr:
        typeof codigo === "string" && CODIGO_SEGURO.test(codigo)
          ? `${MSG_FALHA_DO_BANCO} (SQLSTATE ${codigo})`
          : MSG_FALHA_DO_BANCO,
    };
  } finally {
    await cliente?.end().catch(() => {});
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  executar(process.argv.slice(2)).then((s) => {
    if (s.stdout) console.log(s.stdout);
    if (s.stderr) console.error(s.stderr);
    process.exit(s.codigo);
  });
}
