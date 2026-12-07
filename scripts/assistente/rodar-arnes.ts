// O lançador do arnês (plano 04-34, A-7, ASST-13). Uma execução do PORTÃO só vale se vier daqui: o código executado é o do COMMIT
// (conteúdo exportado por `git archive` para uma cópia 0700 fora do repositório), nunca o da árvore de trabalho; o destino de gravação
// é fixado por inteiro antes de começar; e o processo filho recebe só variáveis de ambiente de uma lista fechada, por NOME.
//
//   rodar-arnes --perguntas <arquivo> [--criterios <arquivo>] [--saida <pasta>] [--expansao ...] [--limite N] [--glossario <arquivo>]
//
// Saídas: 0 execução gravada · 1 falha · 2 recusa de integridade (árvore suja, destino inválido, configuração faltando, HEAD mudou).
// Nenhum valor de variável de ambiente é impresso. Nunca lê o gabarito (quem lê é o arnês, que recebe o caminho das perguntas).
//
// Limites declarados: `node_modules` (e `data/raw`, se houver) entram na cópia por elo simbólico para a árvore viva: são dependências,
// não código do produto, e o lançador NÃO prova a identidade delas (o lockfile é rastreado e vai na cópia). O filho `arnes.ts --portao`
// confia no lançador (variável de ambiente e marcador): isto barra o uso acidental fora do snapshot, não uma falsificação deliberada.

import { execFileSync, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  existsSync,
  linkSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { RAIZ_DO_PRODUTO, SAIDA_PADRAO, saidaDentroDoProduto } from "./arnes";

/** Nomes (nunca valores) que o filho recebe. Qualquer outra variável do ambiente do lançador NÃO passa. */
export const AMBIENTE_BASICO = ["PATH", "HOME", "TMPDIR"] as const;
export const AMBIENTE_OBRIGATORIO = [
  "NEON_HOST",
  "NEON_DATABASE",
  "JNF_ASSISTENTE_PASSWORD",
  // o conferidor de ambiente do arnês (`conferirAmbiente`, src/db/ambiente.ts) abre o pool do papel `app` só para ler o marcador de
  // ambiente: sem esta senha o arnês não roda. Mínimo do código atual; retirar exige o conferidor ler o marcador pelo papel do Assistente.
  "JNF_APP_PASSWORD",
] as const;
export const AMBIENTE_OPCIONAL = ["NEON_POOLER_HOST", "PGSSLMODE"] as const;
/**
 * Só com `--motor assistente` (plano 04-36): o que o caminho do motor lê do ambiente, por NOME. `ASSISTENTE_MOTORES` (a configuração),
 * `CLOUDFLARE_API_TOKEN` (a chave do provedor, a única que `motores-do-app` aceita em `nomeDaVariavelDaChave`) e `CLOUDFLARE_ACCOUNT_ID`
 * (o marcador de conta do `baseUrl`). Ausente no ambiente do lançador, não passa; o filho do motor falha por conta própria. Fora do
 * motor assistente (lexical), nenhuma delas chega ao filho: a credencial do provedor só sai para quem vai usá-la.
 */
export const AMBIENTE_DO_MOTOR = [
  "ASSISTENTE_MOTORES",
  "CLOUDFLARE_API_TOKEN",
  "CLOUDFLARE_ACCOUNT_ID",
] as const;

export const NOME_DO_MARCADOR = ".jnf-snapshot-sha";
const SHA = /^[0-9a-f]{40,64}$/;
const PASTAS_DO_CODIGO = ["src/", "scripts/", "db/"];

type Fonte = Record<string, string | undefined>;

function ambienteDoGit(): NodeJS.ProcessEnv {
  const limpo = {} as NodeJS.ProcessEnv;
  for (const [n, v] of Object.entries(process.env))
    if (!n.toUpperCase().startsWith("GIT_")) limpo[n] = v;
  limpo.GIT_OPTIONAL_LOCKS = "0";
  return limpo;
}

/** `git` sem shell, sem repetir o erro: `null` em qualquer falha. */
function git(
  dir: string,
  argumentos: readonly string[],
  opcoes: { input?: Buffer } = {},
): string | null {
  try {
    return execFileSync("git", ["-C", dir, "-c", "core.fsmonitor=false", ...argumentos], {
      encoding: "utf8",
      stdio: ["pipe", "pipe", "ignore"],
      env: ambienteDoGit(),
      timeout: 120_000,
      maxBuffer: 256 * 1024 * 1024,
      ...(opcoes.input ? { input: opcoes.input } : {}),
    });
  } catch {
    return null;
  }
}

export type MontagemDoAmbiente =
  | { ok: true; env: Record<string, string> }
  | { ok: false; faltando: string[] };

/** Monta o ambiente do filho por NOME. Obrigatória ausente ou vazia: `faltando` lista só nomes. */
export function montarAmbienteDoFilho(
  fonte: Fonte,
  sha: string,
  destino: string,
  execucaoId?: string,
  comMotor = false,
): MontagemDoAmbiente {
  const faltando = AMBIENTE_OBRIGATORIO.filter((n) => !fonte[n]);
  if (faltando.length > 0) return { ok: false, faltando: [...faltando] };
  const env: Record<string, string> = {};
  const nomes = [
    ...AMBIENTE_BASICO,
    ...AMBIENTE_OBRIGATORIO,
    ...AMBIENTE_OPCIONAL,
    ...(comMotor ? AMBIENTE_DO_MOTOR : []),
  ];
  for (const n of nomes) {
    const v = fonte[n];
    if (v !== undefined && v !== "") env[n] = v;
  }
  env.JNF_ARNES_SNAPSHOT_SHA = sha;
  env.JNF_ARNES_DESTINO = destino;
  if (execucaoId !== undefined) env.JNF_ARNES_EXECUCAO_ID = execucaoId;
  return { ok: true, env };
}

/**
 * A árvore só serve se o commit a descreve por inteiro: nenhuma alteração rastreada (staged ou não, incluindo remoções), nenhuma
 * flag oculta do índice (`skip-worktree` `S`, `assume-unchanged` minúscula) e nenhum arquivo não rastreado onde mora o código
 * (`src/`, `scripts/`, `db/`). Devolve a regra violada, ou `null` se serve. Falha ao ler o estado é recusa, nunca "limpo".
 */
export function conferirArvore(raiz: string): string | null {
  const status = git(raiz, ["status", "--porcelain", "--untracked-files=all"]);
  const flags = git(raiz, ["ls-files", "-v"]);
  if (status === null || flags === null) return "estado-indeterminado";
  if (/^[a-zS] /m.test(flags)) return "flag-oculta-no-indice";
  for (const linha of status.split("\n")) {
    if (linha === "") continue;
    const caminho = linha.slice(3);
    if (linha.startsWith("??")) {
      if (PASTAS_DO_CODIGO.some((p) => caminho.startsWith(p))) return "nao-rastreado-no-codigo";
      continue;
    }
    return "arvore-alterada";
  }
  return null;
}

export type ResultadoDoDestino = { ok: true; destino: string } | { ok: false; regra: string };

/**
 * Destino absoluto, sem `..`, que não é elo simbólico e cujo caminho REAL fica fora do produto. Cria a pasta (0700) se faltar. Devolve
 * o caminho real: é ele que passa a ser o destino fixo (se um elo for trocado depois, o arnês vê outro caminho real e recusa).
 */
export function conferirDestino(destino: string, raizDoProduto: string): ResultadoDoDestino {
  if (!path.isAbsolute(destino)) return { ok: false, regra: "destino-relativo" };
  if (destino.split(/[\\/]/).includes("..")) return { ok: false, regra: "destino-com-ponto-ponto" };
  try {
    if (existsSync(destino) && lstatSync(destino).isSymbolicLink())
      return { ok: false, regra: "destino-elo-simbolico" };
  } catch {
    return { ok: false, regra: "destino-indeterminado" };
  }
  // dentro do produto por qualquer caminho resolvido (inclusive elo no meio): checa ANTES de criar qualquer coisa
  if (saidaDentroDoProduto(destino, raizDoProduto))
    return { ok: false, regra: "destino-dentro-do-produto" };
  try {
    mkdirSync(destino, { recursive: true, mode: 0o700 });
    const real = realpathSync.native(destino);
    if (saidaDentroDoProduto(real, raizDoProduto))
      return { ok: false, regra: "destino-dentro-do-produto" };
    return { ok: true, destino: real };
  } catch {
    return { ok: false, regra: "destino-indeterminado" };
  }
}

/**
 * Todo caminho de ENTRADA que `arnes.ts` lê (`lerArgumentos` + `main`/`executar`): as perguntas, o arquivo de critérios e o glossário.
 * O arnês os resolve com `path.resolve` contra o cwd DELE, que no snapshot é a cópia: por isso o lançador os resolve ANTES, contra o cwd
 * e o produto ORIGINAIS, e repassa sempre absolutos e reais. (`--saida` é do lançador, `conferirDestino`.) Nenhum default do filho
 * pode depender de onde a cópia está.
 */
export const CAMINHOS_DE_ENTRADA = ["--perguntas", "--criterios", "--glossario"] as const;

/** O que o arnês usaria rodando no lugar, a partir do produto ORIGINAL (o planejamento privado é o irmão `.planning` do produto). */
export function criteriosPadraoDe(raizDoProduto: string): string {
  return path.join(
    path.resolve(raizDoProduto, ".."),
    ".planning",
    "phases",
    "03-mapa",
    "avaliacao",
    "criterios.yaml",
  );
}
const GLOSSARIO_NO_PRODUTO = path.join("data", "mapa-ia", "glossario-pt-en.yaml");

export type EntradasResolvidas =
  | { ok: true; argumentos: string[]; glossarioPadrao: boolean }
  | { ok: false; linhas: string[] };

/**
 * Resolve cada caminho de entrada contra `cwd` (original) e o devolve real, existente e arquivo. Ausente (ou ilegível) recusa citando
 * só o NOME da flag. `--perguntas` é obrigatório; `--criterios` ausente usa o padrão do produto original. `--glossario` ausente fica
 * ausente aqui (o lançador o põe depois, apontando a cópia, só se a expansão estiver ligada).
 */
export function resolverEntradas(
  argumentos: readonly string[],
  cwd: string,
  raizDoProduto: string,
): EntradasResolvidas {
  const resto: string[] = [];
  const dadas = new Map<string, string>();
  for (let i = 0; i < argumentos.length; i += 2) {
    const flag = argumentos[i];
    const valor = argumentos[i + 1];
    if (
      flag === undefined ||
      valor === undefined ||
      !flag.startsWith("--") ||
      flag === "--saida" ||
      flag === "--portao"
    )
      return { ok: false, linhas: ["RECUSADO: argumentos do arnês inválidos"] };
    if ((CAMINHOS_DE_ENTRADA as readonly string[]).includes(flag)) {
      if (dadas.has(flag)) return { ok: false, linhas: [`RECUSADO: ${flag} repetido`] };
      dadas.set(flag, valor);
    } else resto.push(flag, valor);
  }
  if (!dadas.has("--perguntas")) return { ok: false, linhas: ["RECUSADO: --perguntas ausente"] };
  const saida: string[] = [...resto];
  for (const flag of CAMINHOS_DE_ENTRADA) {
    const dado = dadas.get(flag);
    const bruto = dado ?? (flag === "--criterios" ? criteriosPadraoDe(raizDoProduto) : undefined);
    if (bruto === undefined) continue;
    try {
      const real = realpathSync.native(path.resolve(cwd, bruto));
      if (!statSync(real).isFile()) throw new Error("nao-arquivo");
      saida.push(flag, real);
    } catch {
      return {
        ok: false,
        linhas: [
          `RECUSADO: caminho de entrada ausente ou ilegível (${flag}${dado === undefined ? ", padrão" : ""})`,
        ],
      };
    }
  }
  return { ok: true, argumentos: saida, glossarioPadrao: !dadas.has("--glossario") };
}

export type OpcoesDoLancador = {
  /** Id da execução (`AAAAMMDDHHMMSS-16hex`); o lançador gera um se faltar. Existe para teste. */
  idDaExecucao?: string;
  /** Diretório contra o qual os caminhos relativos de entrada são resolvidos (padrão: o cwd do lançador). */
  cwd?: string;
  raizDoProduto?: string;
  destino: string;
  /** Argumentos do arnês SEM `--saida` (o lançador a põe) e sem `--portao`. */
  argumentosDoArnes: readonly string[];
  ambiente?: Fonte;
  pastaTemporaria?: string;
  /** O processo filho; o padrão é o `tsx` do produto rodando `scripts/assistente/arnes.ts` da cópia. */
  filho?: (copia: string, destino: string) => { programa: string; argumentos: string[] };
  prazoMs?: number;
};

export type SaidaDoLancador = { codigo: 0 | 1 | 2; linhas: string[] };

const recusa = (regra: string): SaidaDoLancador => ({
  codigo: 2,
  linhas: [`RECUSADO: ${regra}`],
});

const ID_DA_EXECUCAO = /^\d{14}-[0-9a-f]{16}$/;

/**
 * Invalida a execução gravada, e SÓ ela: o alvo é o caminho exato `execucao-<id>.json` que o filho criou com o id desta execução (o
 * arnês o cria com `wx`); nada é descoberto por listagem de pasta (a pasta é compartilhada). Confere a marca (o JSON traz o mesmo
 * `execucao_id`), é um arquivo comum (não elo) e NUNCA sobrescreve: `link` falha se o destino existe, e só então o original sai.
 * Devolve `nada` se o alvo não existe (o filho não gravou), `invalidada` ou a regra que abortou sem escrever.
 */
export function invalidarExecucao(
  destino: string,
  id: string,
): { estado: "invalidada" | "nada" } | { estado: "abortou"; regra: string } {
  const alvo = path.join(destino, `execucao-${id}.json`);
  const invalida = `${alvo}.invalidada`;
  let st: ReturnType<typeof lstatSync>;
  try {
    st = lstatSync(alvo);
  } catch {
    return { estado: "nada" };
  }
  try {
    if (!st.isFile()) return { estado: "abortou", regra: "alvo-nao-e-arquivo-comum" };
    const marca = (JSON.parse(readFileSync(alvo, "utf8")) as { execucao_id?: unknown }).execucao_id;
    if (marca !== id) return { estado: "abortou", regra: "alvo-sem-a-marca-da-execucao" };
    linkSync(alvo, invalida); // EEXIST se já existe: nunca sobrescreve
    unlinkSync(alvo);
    return { estado: "invalidada" };
  } catch {
    return { estado: "abortou", regra: "destino-da-invalidacao-existente-ou-ilegivel" };
  }
}

export async function lancar(opcoes: OpcoesDoLancador): Promise<SaidaDoLancador> {
  const raizBruta = opcoes.raizDoProduto ?? RAIZ_DO_PRODUTO;
  const fonte = opcoes.ambiente ?? process.env;

  // 1. destino lexical (nada é criado ainda)
  if (!path.isAbsolute(opcoes.destino) || opcoes.destino.split(/[\\/]/).includes(".."))
    return recusa(
      `destino inválido (regra: ${path.isAbsolute(opcoes.destino) ? "destino-com-ponto-ponto" : "destino-relativo"})`,
    );

  // 2. configuração por nome, antes de qualquer cópia
  const comMotor = opcoes.argumentosDoArnes.some(
    (x, i, v) => x === "--motor" && v[i + 1] === "assistente",
  );
  const provisorio = montarAmbienteDoFilho(
    fonte,
    "0".repeat(40),
    opcoes.destino,
    undefined,
    comMotor,
  );
  if (!provisorio.ok)
    return recusa(`configuração ausente no ambiente (nomes: ${provisorio.faltando.join(", ")})`);

  // 3. o repositório e a árvore
  let raiz: string;
  try {
    raiz = realpathSync.native(raizBruta);
  } catch {
    return recusa("produto ilegível");
  }
  // 2b. os caminhos de entrada, contra o cwd e o produto ORIGINAIS, antes de qualquer cópia
  const entradas = resolverEntradas(opcoes.argumentosDoArnes, opcoes.cwd ?? process.cwd(), raiz);
  if (!entradas.ok) return { codigo: 2, linhas: entradas.linhas };
  const expansaoLigada = entradas.argumentos.some(
    (x, i, v) => x === "--expansao" && v[i + 1] === "ligada",
  );
  const topo = git(raiz, ["rev-parse", "--show-toplevel"]);
  if (topo === null || realpathSync.native(topo.trim()) !== raiz)
    return recusa("o produto não é a raiz de um repositório git");
  const regraDaArvore = conferirArvore(raiz);
  if (regraDaArvore !== null) return recusa(`árvore não serve (regra: ${regraDaArvore})`);
  const sha = (git(raiz, ["rev-parse", "HEAD"]) ?? "").trim();
  if (!SHA.test(sha)) return recusa("HEAD indeterminado");

  // 4. o destino
  const d = conferirDestino(opcoes.destino, raiz);
  if (!d.ok) return recusa(`destino inválido (regra: ${d.regra})`);
  const destino = d.destino;
  const id =
    opcoes.idDaExecucao ??
    `${new Date().toISOString().replace(/\D/g, "").slice(0, 14)}-${randomBytes(8).toString("hex")}`;
  if (!ID_DA_EXECUCAO.test(id)) return recusa("id da execução inválido");
  const montagem = montarAmbienteDoFilho(fonte, sha, destino, id, comMotor);
  if (!montagem.ok) return recusa("configuração ausente no ambiente");

  // 5. a cópia: pasta nova, 0700, fora do produto e de qualquer pasta que o contenha
  let pai: string | null = null;
  try {
    pai = realpathSync.native(
      mkdtempSync(path.join(opcoes.pastaTemporaria ?? tmpdir(), "jnf-arnes-snap-")),
    );
    const copia = path.join(pai, "copia");
    mkdirSync(copia, { mode: 0o700 });
    if (saidaDentroDoProduto(pai, raiz) || saidaDentroDoProduto(raiz, pai))
      return recusa("a cópia ficaria dentro do produto, ou o produto dentro dela");
    if (saidaDentroDoProduto(destino, copia)) return recusa("o destino ficaria dentro da cópia");

    const tar = path.join(pai, "commit.tar");
    if (git(raiz, ["archive", "--format=tar", "-o", tar, "HEAD"]) === null)
      return recusa("não foi possível exportar o commit");
    execFileSync("tar", ["-x", "-f", tar, "-C", copia], { stdio: "ignore" });
    rmSync(tar);
    // o que o commit tem TEM de estar na cópia (`export-ignore` em `.gitattributes` tiraria arquivo sem aviso)
    const rastreados = (git(raiz, ["ls-tree", "-r", "-z", "--name-only", "HEAD"]) ?? "")
      .split("\0")
      .filter((n) => n !== "");
    for (const n of rastreados)
      try {
        lstatSync(path.join(copia, n));
      } catch {
        return recusa("a cópia não contém todo arquivo do commit");
      }
    for (const dep of ["node_modules", path.join("data", "raw")]) {
      const origem = path.join(raiz, dep);
      if (existsSync(origem) && !existsSync(path.join(copia, dep))) {
        mkdirSync(path.dirname(path.join(copia, dep)), { recursive: true });
        symlinkSync(origem, path.join(copia, dep));
      }
    }
    // glossário sem caminho dado: o do COMMIT (o arquivo da cópia), passado absoluto; só importa com a expansão ligada
    const argumentosDoFilho = [...entradas.argumentos];
    if (entradas.glossarioPadrao && expansaoLigada) {
      const g = path.join(copia, GLOSSARIO_NO_PRODUTO);
      if (!existsSync(g)) return recusa("glossário padrão ausente no commit");
      argumentosDoFilho.push("--glossario", g);
    }
    writeFileSync(path.join(copia, NOME_DO_MARCADOR), `${sha}\n`, { mode: 0o600 });

    // 6. o filho
    const f = opcoes.filho
      ? opcoes.filho(copia, destino)
      : {
          programa: path.join(raiz, "node_modules", ".bin", "tsx"),
          argumentos: ["scripts/assistente/arnes.ts"],
        };
    const r = spawnSync(
      f.programa,
      [...f.argumentos, "--portao", ...argumentosDoFilho, "--saida", destino],
      {
        cwd: copia,
        env: montagem.env as NodeJS.ProcessEnv,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
        timeout: opcoes.prazoMs ?? 900_000,
        maxBuffer: 16 * 1024 * 1024,
      },
    );
    const linhas = [r.stdout ?? "", r.stderr ?? ""]
      .join("\n")
      .split("\n")
      .filter((l) => l !== "");

    // 7. o HEAD não pode ter mudado: se mudou, o que correu não é mais "o commit atual" e a execução gravada é invalidada
    const depois = (git(raiz, ["rev-parse", "HEAD"]) ?? "").trim();
    if (depois !== sha) {
      const inv = invalidarExecucao(destino, id);
      if (inv.estado === "abortou")
        linhas.push(
          `FALHA: invalidação da execução não gravada (regra: ${inv.regra}); a execução ${id} NÃO vale`,
        );
      return {
        codigo: 2,
        linhas: [
          ...linhas,
          "RECUSADO: o HEAD do produto mudou durante a execução (execução invalidada)",
        ],
      };
    }
    if (r.error || r.status === null)
      return { codigo: 1, linhas: [...linhas, "FALHA: o filho não terminou"] };
    const codigo = r.status === 0 ? 0 : r.status === 2 ? 2 : 1;
    return { codigo, linhas };
  } catch {
    return { codigo: 1, linhas: ["FALHA: o lançador não concluiu (detalhe omitido de propósito)"] };
  } finally {
    if (pai !== null) rmSync(pai, { recursive: true, force: true });
  }
}

/** Separa `--saida` (o lançador a fixa) e recusa `--portao` vindo de fora. */
export function lerArgumentosDoLancador(
  argumentos: readonly string[],
): { destino: string; resto: string[] } | null {
  const resto: string[] = [];
  let destino: string | undefined;
  for (let i = 0; i < argumentos.length; i += 2) {
    const flag = argumentos[i];
    const valor = argumentos[i + 1];
    if (flag === undefined || !flag.startsWith("--") || flag === "--portao" || valor === undefined)
      return null;
    if (flag === "--saida") {
      if (destino !== undefined) return null;
      destino = valor;
    } else resto.push(flag, valor);
  }
  return { destino: path.resolve(destino ?? SAIDA_PADRAO), resto };
}

export async function main(argumentos: readonly string[]): Promise<number> {
  const a = lerArgumentosDoLancador(argumentos);
  if (a === null) {
    console.error(
      "uso: rodar-arnes --perguntas <arquivo> [--criterios ...] [--saida <pasta>] [--expansao ...] [--limite N] [--glossario ...]",
    );
    return 2;
  }
  const r = await lancar({ destino: a.destino, argumentosDoArnes: a.resto });
  for (const l of r.linhas) (r.codigo === 0 ? console.log : console.error)(l);
  return r.codigo;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).then(
    (c) => {
      process.exitCode = c;
    },
    () => {
      console.error("FALHA: erro inesperado do lançador (detalhe omitido de propósito)");
      process.exitCode = 1;
    },
  );
}
