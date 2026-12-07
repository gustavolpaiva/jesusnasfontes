import { execFileSync, spawnSync } from "node:child_process";
import {
  cpSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { esquemaExecucao, RAIZ_DO_PRODUTO } from "../../../scripts/assistente/arnes";
import { lancar } from "../../../scripts/assistente/rodar-arnes";
import { urlDoPapel } from "../../../src/db/url";
import { semearIntegral } from "../../support/acervo-do-assistente";
import {
  type BancoDeExecucao,
  criarBancoPreparado,
  removerBancoDeExecucao,
} from "../../support/banco-local";

// O lançador de verdade (plano 04-34, A-7) sobre o banco descartável: um produto temporário com o código real do arnês commitado,
// o `tsx` do produto, o motor lexical e o papel do Assistente. Prova: a execução sai de uma CÓPIA do commit (editar arquivo
// rastreado no meio não muda o que roda), grava `snapshot: true`, e o HEAD que muda no meio invalida. Cria dado: banco só deste
// arquivo, nunca no Neon. Todo valor é sintético.

const emNeon = () => inject("alvoBanco") === "neon";

const FIXTURE = path.join(
  RAIZ_DO_PRODUTO,
  "tests",
  "fixtures",
  "assistente",
  "avaliacao-teste.yaml",
);
const CRITERIOS = `versao: 1
criterios:
  citacao_inventada_maxima: 0
  afirmacoes_com_citacao_valida_minimo: 0.90
  sem_resposta_recusadas_minimo: 0.90
  corretas_com_resposta_minimo: 0.70
`;
const GIT_ENV = {
  NODE_ENV: "test" as const,
  PATH: process.env.PATH ?? "",
  HOME: process.env.HOME ?? "",
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_SYSTEM: "/dev/null",
  GIT_AUTHOR_NAME: "teste",
  GIT_AUTHOR_EMAIL: "sem-endereco",
  GIT_COMMITTER_NAME: "teste",
  GIT_COMMITTER_EMAIL: "sem-endereco",
};
const git = (dir: string, ...args: string[]) =>
  execFileSync("git", ["-C", dir, ...args], { encoding: "utf8", env: GIT_ENV }).trim();

describe.skipIf(emNeon())("lançador do arnês sobre o banco descartável", () => {
  let banco: BancoDeExecucao | undefined;
  let env: Record<string, string>;
  let carga: pg.Client;
  const temporarios: string[] = [];
  const pasta = (prefixo: string) => {
    const d = realpathSync.native(mkdtempSync(path.join(tmpdir(), `jnf-lanc-int-${prefixo}-`)));
    temporarios.push(d);
    return d;
  };

  beforeAll(async () => {
    const preparado = await criarBancoPreparado();
    banco = preparado.banco;
    env = preparado.env;
    carga = new pg.Client({ connectionString: urlDoPapel("carga", { agrupada: false }, env) });
    await carga.connect();
    await semearIntegral({ carga }, "integral-publicada-a", true, [
      {
        resumo: ["zangarilho", "mirabolante"],
        paragrafos: [["quixotic", "zephyr"], ["lugubrious"]],
      },
    ]);
  }, 120_000);

  afterAll(async () => {
    await carga?.end().catch(() => {});
    if (banco) await removerBancoDeExecucao(banco.nome);
    for (const d of temporarios) rmSync(d, { recursive: true, force: true });
  });

  /** Produto temporário: o código real do arnês e do que ele importa, commitado; `node_modules` do produto real por elo, ignorado. */
  function produtoTemporario() {
    const dir = pasta("produto");
    git(dir, "init", "-q", "-b", "main");
    for (const rel of ["src", "scripts", "db"])
      cpSync(path.join(RAIZ_DO_PRODUTO, rel), path.join(dir, rel), { recursive: true });
    for (const rel of ["tsconfig.json", "package.json"])
      cpSync(path.join(RAIZ_DO_PRODUTO, rel), path.join(dir, rel));
    writeFileSync(path.join(dir, ".gitignore"), "node_modules/\n");
    writeFileSync(path.join(dir, ".git", "info", "exclude"), "node_modules\n");
    symlinkSync(path.join(RAIZ_DO_PRODUTO, "node_modules"), path.join(dir, "node_modules"));
    git(dir, "add", "-A");
    git(dir, "commit", "-q", "-m", "produto");
    const plan = pasta("plan");
    git(plan, "init", "-q", "-b", "main");
    writeFileSync(path.join(plan, "criterios.yaml"), CRITERIOS);
    git(plan, "add", "-A");
    git(plan, "commit", "-q", "-m", "criterios");
    const destino = path.join(pasta("saida"), "execucoes");
    return { dir, sha: git(dir, "rev-parse", "HEAD"), plan, destino };
  }

  const ambiente = () => ({
    ...env,
    NODE_ENV: "test" as const,
    PATH: process.env.PATH ?? "",
    HOME: process.env.HOME ?? "",
  });
  const argumentos = (p: { plan: string }) => [
    "--perguntas",
    FIXTURE,
    "--criterios",
    path.join(p.plan, "criterios.yaml"),
  ];
  const gravadas = (destino: string) =>
    readdirSync(destino).filter((n) => /^execucao-.*\.json$/.test(n));

  // O filho do teste: um invólucro que primeiro roda `antes` (a edição no meio) e só então entrega ao `tsx` com os mesmos argumentos.
  function involucro(p: { dir: string }, antes: string) {
    const arq = path.join(pasta("inv"), "inv.cjs");
    writeFileSync(
      arq,
      `const cp = require("node:child_process");
${antes}
const r = cp.spawnSync(process.argv[2], process.argv.slice(3), { stdio: "inherit", env: process.env });
process.exit(r.status === null ? 1 : r.status);
`,
    );
    return () => ({
      programa: process.execPath,
      argumentos: [
        arq,
        path.join(p.dir, "node_modules", ".bin", "tsx"),
        "scripts/assistente/arnes.ts",
      ],
    });
  }

  it("grava uma execução com snapshot=true, git_sha = HEAD, motor lexical, e apaga a cópia", async () => {
    const p = produtoTemporario();
    const base = pasta("base");
    const r = await lancar({
      raizDoProduto: p.dir,
      destino: p.destino,
      argumentosDoArnes: argumentos(p),
      ambiente: ambiente(),
      pastaTemporaria: base,
    });
    expect(r.codigo, r.linhas.join("\n")).toBe(0);
    const [nome] = gravadas(p.destino);
    expect(gravadas(p.destino)).toHaveLength(1);
    const json = JSON.parse(readFileSync(path.join(p.destino, nome as string), "utf8"));
    expect(esquemaExecucao.safeParse(json).success).toBe(true);
    expect(json).toMatchObject({
      snapshot: true,
      snapshot_sha: p.sha,
      git_sha: p.sha,
      produto_sujo: false,
      motor: "lexical",
      n_perguntas: 12,
    });
    expect(json.acervo_identidade).toMatch(/^[0-9a-f]{64}$/);
    expect(readdirSync(base)).toEqual([]);
    // nenhum valor do ambiente na saída
    expect(r.linhas.join("\n")).not.toContain(env.JNF_ASSISTENTE_PASSWORD as string);
  }, 120_000);

  it("caminhos RELATIVOS (contra o cwd original) chegam ao arnês da cópia como absolutos e a execução é válida", async () => {
    const p = produtoTemporario();
    const r = await lancar({
      raizDoProduto: p.dir,
      destino: p.destino,
      cwd: p.plan,
      argumentosDoArnes: [
        "--perguntas",
        path.relative(p.plan, FIXTURE),
        "--criterios",
        "./criterios.yaml",
      ],
      ambiente: ambiente(),
      pastaTemporaria: pasta("base"),
    });
    expect(r.codigo, r.linhas.join("\n")).toBe(0);
    const json = JSON.parse(
      readFileSync(path.join(p.destino, gravadas(p.destino)[0] as string), "utf8"),
    );
    expect(json).toMatchObject({
      snapshot: true,
      git_sha: p.sha,
      criterios_arquivo: "criterios.yaml",
    });
  }, 120_000);

  it("editar um arquivo de scripts/ na árvore viva DURANTE a execução não muda o que rodou: a execução termina válida", async () => {
    const p = produtoTemporario();
    const alvo = path.join(p.dir, "scripts", "assistente", "interruptor.ts");
    const r = await lancar({
      raizDoProduto: p.dir,
      destino: p.destino,
      argumentosDoArnes: argumentos(p),
      ambiente: ambiente(),
      pastaTemporaria: pasta("base"),
      filho: involucro(
        p,
        `require("node:fs").appendFileSync(${JSON.stringify(
          path.join(p.dir, "scripts", "assistente", "arnes.ts"),
        )}, "\\nthrow new Error('EDITADO-NO-MEIO');\\n");
require("node:fs").appendFileSync(${JSON.stringify(alvo)}, "\\n// editado\\n");`,
      ),
    });
    expect(r.codigo, r.linhas.join("\n")).toBe(0);
    // a árvore viva FOI alterada (o arnês editado explodiria se fosse ele a rodar)...
    expect(readFileSync(path.join(p.dir, "scripts", "assistente", "arnes.ts"), "utf8")).toContain(
      "EDITADO-NO-MEIO",
    );
    // ...e a execução é a do commit
    const json = JSON.parse(
      readFileSync(path.join(p.destino, gravadas(p.destino)[0] as string), "utf8"),
    );
    expect(json).toMatchObject({ snapshot: true, git_sha: p.sha });
  }, 120_000);

  it("um NOVO commit durante a execução invalida: sai 2 e nenhuma execução fica com o nome de válida", async () => {
    const p = produtoTemporario();
    const r = await lancar({
      raizDoProduto: p.dir,
      destino: p.destino,
      argumentosDoArnes: argumentos(p),
      ambiente: ambiente(),
      pastaTemporaria: pasta("base"),
      filho: involucro(
        p,
        `const fs = require("node:fs");
fs.writeFileSync(${JSON.stringify(path.join(p.dir, "novo.txt"))}, "n\\n");
const e = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null", GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "s", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "s" };
cp.execFileSync("git", ["-C", ${JSON.stringify(p.dir)}, "add", "-A"], { env: e });
cp.execFileSync("git", ["-C", ${JSON.stringify(p.dir)}, "commit", "-q", "-m", "novo"], { env: e });`,
      ),
    });
    expect(r.codigo, r.linhas.join("\n")).toBe(2);
    expect(gravadas(p.destino)).toEqual([]);
    expect(readdirSync(p.destino).some((n) => n.endsWith(".invalidada"))).toBe(true);
  }, 120_000);

  it("`arnes.ts --portao` fora do snapshot sai 2 sem tocar o banco nem gravar (sem variável, e com variável sem marcador)", () => {
    const p = produtoTemporario();
    const tsx = path.join(p.dir, "node_modules", ".bin", "tsx");
    const comum = [
      "scripts/assistente/arnes.ts",
      "--portao",
      ...argumentos(p),
      "--saida",
      p.destino,
    ];
    for (const extra of [{}, { JNF_ARNES_SNAPSHOT_SHA: p.sha, JNF_ARNES_DESTINO: p.destino }]) {
      const r = spawnSync(tsx, comum, {
        cwd: p.dir,
        encoding: "utf8",
        env: { ...ambiente(), ...extra },
        timeout: 60_000,
      });
      expect(r.status, `${r.stdout}\n${r.stderr}`).toBe(2);
      expect(r.stderr).toContain("fora do snapshot");
      expect(existsDestino(p.destino)).toBe(false);
    }
  }, 120_000);

  it("controle: sem `--portao`, a execução comum continua válida e grava snapshot=false", () => {
    const p = produtoTemporario();
    const tsx = path.join(p.dir, "node_modules", ".bin", "tsx");
    const r = spawnSync(
      tsx,
      ["scripts/assistente/arnes.ts", ...argumentos(p), "--saida", p.destino],
      {
        cwd: p.dir,
        encoding: "utf8",
        env: ambiente(),
        timeout: 60_000,
      },
    );
    expect(r.status, `${r.stdout}\n${r.stderr}`).toBe(0);
    const json = JSON.parse(
      readFileSync(path.join(p.destino, gravadas(p.destino)[0] as string), "utf8"),
    );
    expect(json).toMatchObject({ snapshot: false, git_sha: p.sha });
  }, 120_000);
});

function existsDestino(destino: string): boolean {
  try {
    return readdirSync(destino).length > 0;
  } catch {
    return false;
  }
}
