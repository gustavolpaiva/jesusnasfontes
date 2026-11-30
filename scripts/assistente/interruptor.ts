// Interruptor de emergência do Assistente (plano 03-60, D-26, T-03-89): o script de operação que DESLIGA o Assistente quando algo sai do
// controle (gasto, vazamento, provedor). Roda como o papel de carga (`jnf_carga`), o único que executa `acervo.assistente_desligar()`, e só
// desliga: ligar é ato do Admin com segundo fator (Fase 4, ASST-10) e não existe aqui. Não há tela do Assistente nesta fase (D-01, D-26).
//
// Uso (a credencial entra pelo ambiente do processo, por NOME; nunca como argumento nem em arquivo):
//   pnpm exec tsx scripts/assistente/interruptor.ts desligar   (com NEON_HOST, NEON_DATABASE e JNF_CARGA_PASSWORD no ambiente do processo)
//
// Saída só com rótulos: nenhuma senha, URL de conexão, host nem nome de banco é impresso. Códigos de saída:
//   0 desligado, ou já estava desligado (idempotente) · 1 falha (ambiente recusado, credencial ausente, banco) · 2 uso (incluindo `ligar`).

import { pathToFileURL } from "node:url";
import pg from "pg";
import { decidirAmbiente } from "../../src/db/ambiente";
import { sanitizarErroDeBanco } from "../../src/db/erro-banco";
import { urlDoPapel } from "../../src/db/url";
import { registrarErro } from "../../src/lib/registro";

export const FRASE_LIGAR =
  "Ligar o Assistente é ato do Admin com segundo fator e não existe nesta fase.";
export const USO = "uso: interruptor desligar";
export const MSG_DESLIGADO = "Assistente desligado.";
export const MSG_JA_DESLIGADO = "O Assistente já estava desligado.";

/** Falha nossa, com texto fixo e seguro para imprimir (nunca dado de conexão). */
export class ErroInterruptor extends Error {
  override name = "ErroInterruptor";
}

export type Saida = { codigo: 0 | 1 | 2; stdout?: string; stderr?: string };

/** Só `desligar` (exato, um argumento) toca o banco; todo o resto recusa sem conectar. */
export function interpretarArgumentos(argv: readonly string[]): "desligar" | "recusar" {
  return argv.length === 1 && argv[0] === "desligar" ? "desligar" : "recusar";
}

/** Conecta como `jnf_carga` pelo host direto. A URL é segredo e nunca sai desta função. */
async function abrirCargaDoInterruptor(): Promise<pg.Client> {
  let url: string;
  try {
    url = urlDoPapel("carga", { agrupada: false });
  } catch (erro) {
    // A mensagem do leitor de ambiente lista só NOMES de variável (e as de host e banco inválidos são constantes).
    throw new ErroInterruptor(erro instanceof Error ? erro.message : "ambiente do banco inválido");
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

/** Desliga o Assistente e devolve se ele estava ligado. A conferência do ambiente vem ANTES de qualquer escrita. */
export async function desligar(
  cliente: pg.Client,
  vercelEnv: string | undefined,
): Promise<boolean> {
  await cliente.query("begin");
  try {
    const amb = await cliente.query<{ nome: string }>("select nome from acervo.ambiente");
    if (amb.rows.length !== 1 || !amb.rows[0])
      throw new ErroInterruptor("marcador de ambiente ausente no banco: rode as migrações");
    decidirAmbiente(amb.rows[0].nome, vercelEnv);
    const r = await cliente.query<{ antes: boolean }>(
      "select acervo.assistente_desligar() as antes",
    );
    const antes = r.rows[0]?.antes;
    if (typeof antes !== "boolean")
      throw new ErroInterruptor("a função de desligar não devolveu o valor anterior");
    await cliente.query("commit");
    return antes;
  } catch (erro) {
    await cliente.query("rollback").catch(() => {});
    throw sanitizarErroDeBanco(erro);
  }
}

export async function executar(
  argv: readonly string[],
  vercelEnv: string | undefined = process.env.VERCEL_ENV,
): Promise<Saida> {
  if (interpretarArgumentos(argv) === "recusar") {
    return { codigo: 2, stderr: `${FRASE_LIGAR}\n${USO}` };
  }
  let cliente: pg.Client | undefined;
  try {
    cliente = await abrirCargaDoInterruptor();
    const estavaLigado = await desligar(cliente, vercelEnv);
    return { codigo: 0, stdout: estavaLigado ? MSG_DESLIGADO : MSG_JA_DESLIGADO };
  } catch (erro) {
    // Só erro nosso ou a recusa de ambiente mostram texto; o resto vai só com código e classe (a URL do banco é segredo).
    if (
      erro instanceof ErroInterruptor ||
      (erro instanceof Error && erro.name === "AmbienteRecusado")
    )
      return { codigo: 1, stderr: erro.message };
    registrarErro("assistente-interruptor", erro);
    return { codigo: 1, stderr: "falha ao desligar o Assistente" };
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
