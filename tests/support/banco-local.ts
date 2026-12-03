import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import pg from "pg";
import { semearEstudoDeTeste } from "./estudo-de-teste";
import { prepararBanco } from "./preparar-banco";

// Postgres 17 local e descartável. Cada execução cria um banco próprio dentro do mesmo contêiner,
// para que execuções simultâneas (de planos diferentes) não compartilhem estado.

const CONTEINER = "jnf-pg17";
// Imagem com a extensão pgvector (plano 04-01, armadilha 9: sem ela os testes de vetor falham por
// motivo alheio). Existem `linux/amd64` e `linux/arm64` (conferido no planejamento e no `docker manifest`).
const IMAGEM = "pgvector/pgvector:pg17";
// Porta única do Postgres local de teste (a 54329 costuma estar ocupada por encaminhamento de portas).
export const PORTA_BANCO_LOCAL = 54331;
const PORTA = PORTA_BANCO_LOCAL;
// Conexão administrativa montada como OBJETO, nunca derivada de texto: o destino é fixo e não
// pode ser alterado por parâmetro de URL nem por PGHOST/PGPORT (campos explícitos vencem o ambiente).
const ADMIN_CONFIG = { host: "127.0.0.1", port: PORTA, user: "postgres", database: "postgres" };

function docker(...args: string[]): string {
  return execFileSync("docker", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
}

function estadoDoConteiner(): "ausente" | "rodando" | "parado" {
  try {
    const saida = docker("inspect", "-f", "{{.State.Running}}", CONTEINER).trim();
    return saida === "true" ? "rodando" : "parado";
  } catch {
    return "ausente";
  }
}

// Nome da imagem com que o contêiner foi criado (como foi passado ao `docker run`); null se não deu para ler.
function imagemDoConteiner(): string | null {
  try {
    const saida = docker("inspect", "-f", "{{.Config.Image}}", CONTEINER).trim();
    return saida === "" ? null : saida;
  } catch {
    return null;
  }
}

// Conexões de cliente de OUTRAS execuções. O plano pede `datname like 'jnf%'`, mas os bancos deste
// arquivo se chamam `teste_*`: a trava conta TODO cliente de qualquer banco (superconjunto conservador,
// cobre também banco de outra sessão que não use este nome). A própria medição (psql) e os processos de
// fundo do Postgres (autovacuum etc.) não contam. O RESULTADO nunca vai a mensagem: só decide se recria.
const CONEXOES_DE_CLIENTE =
  "select count(*) from pg_stat_activity where pid <> pg_backend_pid() and backend_type = 'client backend'";

function conexoesDeCliente(): number | null {
  try {
    const n = Number(
      docker("exec", CONTEINER, "psql", "-U", "postgres", "-tAc", CONEXOES_DE_CLIENTE).trim(),
    );
    return Number.isInteger(n) && n >= 0 ? n : null;
  } catch {
    return null;
  }
}

// Trava de ociosidade do contêiner COMPARTILHADO (plano 04-01, T-04-01): trocar a imagem recria o
// `jnf-pg17` e isso NUNCA acontece por cima de teste de outra sessão. Com conexões ativas, espera e
// mede de novo; ao fim do prazo, desiste e a troca fica pendente para a próxima execução.
async function ociosoParaTrocarImagem(prazoMs = 60_000): Promise<boolean> {
  const limite = Date.now() + prazoMs;
  for (;;) {
    const ativas = conexoesDeCliente();
    if (ativas === 0) return true;
    // Não mediu: só recria se o contêiner não está mais rodando (parado não tem conexão).
    if (ativas === null) return estadoDoConteiner() !== "rodando";
    if (Date.now() >= limite) return false;
    await dormir(1_000);
  }
}

function criarConteiner(): void {
  try {
    docker(
      "run",
      "-d",
      "--name",
      CONTEINER,
      "-p",
      `127.0.0.1:${PORTA}:5432`,
      "-e",
      "POSTGRES_HOST_AUTH_METHOD=trust",
      IMAGEM,
    );
  } catch (erro) {
    // Outra execução pode ter criado o contêiner no mesmo instante: então basta reaproveitá-lo.
    if (estadoDoConteiner() === "ausente") throw erro;
  }
}

export async function garantirConteiner(): Promise<void> {
  const estado = estadoDoConteiner();
  if (estado === "ausente") {
    criarConteiner();
  } else {
    const imagem = imagemDoConteiner();
    if (imagem !== null && imagem !== IMAGEM) {
      // Contêiner antigo (sem pgvector): recriar SÓ com zero conexões de cliente de outras execuções.
      if (!(await ociosoParaTrocarImagem())) {
        throw new Error(
          `Contêiner local de teste em uso por outra execução; a troca da imagem (${imagem} → ${IMAGEM}) ficou pendente. Rode de novo com as outras execuções terminadas.`,
        );
      }
      try {
        docker("rm", "-f", CONTEINER);
      } catch (erro) {
        // Alguém removeu no mesmo instante: segue para recriar.
        if (estadoDoConteiner() !== "ausente") throw erro;
      }
      criarConteiner();
      // Mensagem do que aconteceu, sem dado de conexão.
      console.log(
        `Contêiner de teste ${CONTEINER} recriado com a imagem ${IMAGEM} (antes: ${imagem}); bancos descartáveis anteriores foram descartados com ele.`,
      );
    } else if (estado === "parado") {
      docker("start", CONTEINER);
    }
  }
  await aguardarPronto();
}

const dormir = (ms: number) => new Promise((resolver) => setTimeout(resolver, ms));

async function aguardarPronto(limiteMs = 90_000): Promise<void> {
  const inicio = Date.now();
  let ultimoErro = "";
  while (Date.now() - inicio < limiteMs) {
    const cliente = clienteAdmin();
    try {
      await cliente.connect();
      await cliente.query("select 1");
      await cliente.end();
      return;
    } catch (erro) {
      ultimoErro = erro instanceof Error ? erro.message : String(erro);
      await cliente.end().catch(() => {});
      await dormir(500);
    }
  }
  throw new Error(`Postgres local não respondeu em ${limiteMs} ms: ${ultimoErro}`);
}

export type BancoDeExecucao = { nome: string; url: string };

// Nomes de banco criados POR ESTE processo. Só eles podem ser removidos.
const criadosNestaExecucao = new Set<string>();

// Destino EFETIVO de um cliente, como o próprio driver o interpretou (sem conectar).
function destinoEfetivo(cliente: pg.Client) {
  const params = (cliente as unknown as { connectionParameters?: { isDomainSocket?: boolean } })
    .connectionParameters;
  return {
    host: String((cliente as unknown as { host?: unknown }).host),
    port: Number((cliente as unknown as { port?: unknown }).port),
    socket: params?.isDomainSocket === true,
  };
}

// Trava de profundidade: recusa se o destino efetivo do cliente não é o contêiner local.
function assegurarClienteLocal(cliente: pg.Client): void {
  const d = destinoEfetivo(cliente);
  const hostLocal = d.host === "127.0.0.1" || d.host === "localhost";
  if (d.socket || !hostLocal || d.port !== PORTA_BANCO_LOCAL) {
    throw new Error("Recusado: operação destrutiva apenas no contêiner local de teste.");
  }
}

// Cliente administrativo do contêiner local. O destino sai do objeto fixo e é conferido de novo
// no próprio cliente, antes de qualquer conexão.
function clienteAdmin(): pg.Client {
  const cliente = new pg.Client({ ...ADMIN_CONFIG });
  assegurarClienteLocal(cliente);
  return cliente;
}

// Valida um texto de conexão com o MESMO interpretador do driver (pg), sem conectar. Recusa
// query string e fragmento (host, port, hostaddr, service etc.) e qualquer destino efetivo não local.
export function assegurarConexaoLocal(urlAdmin: string): void {
  if (/[?#]/.test(urlAdmin)) {
    throw new Error("Recusado: conexão administrativa não aceita parâmetros na URL.");
  }
  let sonda: pg.Client;
  try {
    sonda = new pg.Client({ connectionString: urlAdmin });
  } catch {
    throw new Error("Recusado: conexão administrativa ilegível; só o contêiner local é aceito.");
  }
  assegurarClienteLocal(sonda);
}

export async function criarBancoDeExecucao(): Promise<BancoDeExecucao> {
  await garantirConteiner();
  const nome = `teste_${process.pid}_${randomBytes(4).toString("hex")}`;
  const admin = clienteAdmin();
  await admin.connect();
  try {
    await admin.query(`create database "${nome}"`);
    criadosNestaExecucao.add(nome);
  } finally {
    await admin.end();
  }
  return { nome, url: `postgres://postgres@127.0.0.1:${PORTA}/${nome}` };
}

export async function removerBancoDeExecucao(nome: string, urlAdmin?: string): Promise<void> {
  // O texto só é validado (quando dado); a conexão sai sempre do objeto fixo.
  if (urlAdmin !== undefined) assegurarConexaoLocal(urlAdmin);
  if (!/^teste_\d+_[0-9a-f]{8}$/.test(nome) || !criadosNestaExecucao.has(nome)) {
    throw new Error(
      "Recusado: só se remove banco criado por esta execução de criarBancoDeExecucao",
    );
  }
  const admin = clienteAdmin();
  await admin.connect();
  try {
    await admin.query(`drop database if exists "${nome}" with (force)`);
    criadosNestaExecucao.delete(nome);
  } finally {
    await admin.end();
  }
}

// Cria e prepara o banco da execução. Se a preparação falhar, o banco recém-criado é removido
// antes de propagar o erro: nenhum banco teste_* órfão.
export async function criarBancoPreparado(
  preparar: (banco: BancoDeExecucao) => Promise<Record<string, string>> = prepararBanco,
): Promise<{ banco: BancoDeExecucao; env: Record<string, string> }> {
  const banco = await criarBancoDeExecucao();
  try {
    return { banco, env: await preparar(banco) };
  } catch (erro) {
    await removerBancoDeExecucao(banco.nome).catch(() => {});
    throw erro;
  }
}

// Ponto de entrada do globalSetup do Vitest (projeto de integração).
export async function setup(projeto: {
  provide: (chave: "urlBancoExecucao" | "alvoBanco" | "envBancoExecucao", valor: string) => void;
}) {
  const alvo = process.env.ALVO_BANCO === "neon" ? "neon" : "local";
  projeto.provide("alvoBanco", alvo);
  if (alvo === "neon") {
    projeto.provide("urlBancoExecucao", "");
    projeto.provide("envBancoExecucao", "{}");
    return;
  }
  const { banco, env } = await criarBancoPreparado();
  nomeCriado = banco.nome;
  // O Estudo fixo das contas de teste que gravam Anotação no banco compartilhado (ver o arquivo).
  await semearEstudoDeTeste(env);
  projeto.provide("urlBancoExecucao", banco.url);
  projeto.provide("envBancoExecucao", JSON.stringify(env));
}

let nomeCriado: string | undefined;

export async function teardown() {
  if (nomeCriado) await removerBancoDeExecucao(nomeCriado);
}

declare module "vitest" {
  export interface ProvidedContext {
    urlBancoExecucao: string;
    envBancoExecucao: string;
    alvoBanco: "local" | "neon";
  }
}
