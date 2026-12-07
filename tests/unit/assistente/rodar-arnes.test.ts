import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import {
  esquemaExecucao,
  executar,
  type Motor,
  provarSnapshot,
  RAIZ_DO_PRODUTO,
} from "../../../scripts/assistente/arnes";
import {
  AMBIENTE_BASICO,
  AMBIENTE_DO_MOTOR,
  AMBIENTE_OBRIGATORIO,
  AMBIENTE_OPCIONAL,
  CAMINHOS_DE_ENTRADA,
  conferirArvore,
  conferirDestino,
  criteriosPadraoDe,
  lancar,
  montarAmbienteDoFilho,
} from "../../../scripts/assistente/rodar-arnes";

// O lançador do arnês (plano 04-34, A-7): o código que roda é o do COMMIT, exportado para uma cópia 0700; o filho recebe só variáveis
// de ambiente por NOME, de uma lista fechada; o destino é fixado por inteiro antes de começar. O repositório do produto é temporário
// (criado aqui); o "filho" é um programa fictício que registra o que viu. Nenhum valor é secreto: "valor-de-teste" em tudo.

const temporarios: string[] = [];
afterAll(() => {
  for (const d of temporarios) rmSync(d, { recursive: true, force: true });
});
const pasta = (prefixo: string) => {
  const d = realpathSync.native(mkdtempSync(path.join(tmpdir(), `jnf-lanc-${prefixo}-`)));
  temporarios.push(d);
  return d;
};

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

const gravar = (dir: string, rel: string, conteudo: string) => {
  const alvo = path.join(dir, rel);
  mkdirSync(path.dirname(alvo), { recursive: true });
  writeFileSync(alvo, conteudo);
};

/** Produto temporário: um commit com `src/a.ts`, `scripts/assistente/arnes.ts` (conteúdo "DO-COMMIT"), `.gitignore` e `docs/x.md`. */
function produto() {
  // o produto mora numa pasta-pai própria: o planejamento privado é o irmão `.planning` dele (como no repositório real)
  const pai = pasta("pai");
  const dir = path.join(pai, "produto");
  mkdirSync(dir);
  git(dir, "init", "-q", "-b", "main");
  gravar(dir, ".gitignore", "node_modules/\nsrc/ignorado.ts\n");
  gravar(dir, "src/a.ts", "export const a = 1;\n");
  gravar(dir, "scripts/assistente/arnes.ts", "DO-COMMIT\n");
  gravar(dir, "docs/x.md", "x\n");
  mkdirSync(path.join(dir, "node_modules", "pacote"), { recursive: true });
  writeFileSync(path.join(dir, "node_modules", "pacote", "i.js"), "1");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "inicial");
  return { dir, pai, sha: git(dir, "rev-parse", "HEAD") };
}

/** Arquivos de entrada válidos (perguntas e critérios) numa pasta própria; devolve os argumentos com caminhos absolutos. */
function entradas() {
  const d = pasta("entradas");
  writeFileSync(path.join(d, "perguntas.yaml"), "p\n");
  writeFileSync(path.join(d, "criterios.yaml"), "c\n");
  return [
    "--perguntas",
    path.join(d, "perguntas.yaml"),
    "--criterios",
    path.join(d, "criterios.yaml"),
  ];
}

const AMBIENTE_COMPLETO = {
  PATH: process.env.PATH,
  HOME: process.env.HOME,
  NEON_HOST: "127.0.0.1:1",
  NEON_DATABASE: "banco-de-teste",
  JNF_ASSISTENTE_PASSWORD: "valor-de-teste-do-papel",
  JNF_APP_PASSWORD: "valor-de-teste-do-app",
};

/**
 * Filho fictício: grava em `<destino>/visto.json` o cwd, o ambiente, o conteúdo do arquivo do commit, a existência dos arquivos
 * da árvore viva que NÃO estão no commit e o marcador do snapshot. O comportamento extra vem do primeiro argumento (JSON).
 */
const PROGRAMA_FILHO = `
const fs = require("node:fs");
const path = require("node:path");
const cp = require("node:child_process");
const cfg = JSON.parse(process.argv[2] || "{}");
const destino = process.argv[process.argv.indexOf("--saida") + 1];
const visto = {
  cwd: process.cwd(),
  env: process.env,
  argv: process.argv.slice(3),
  arnes: fs.readFileSync("scripts/assistente/arnes.ts", "utf8"),
  src_a: fs.existsSync("src/a.ts") ? fs.readFileSync("src/a.ts", "utf8") : null,
  ignorado: fs.existsSync("src/ignorado.ts"),
  untracked: fs.existsSync("src/untracked.ts"),
  doc_untracked: fs.existsSync("docs/solto.md"),
  marcador: fs.existsSync(".jnf-snapshot-sha") ? fs.readFileSync(".jnf-snapshot-sha", "utf8") : null,
  modo: (fs.statSync(process.cwd()).mode & 0o777).toString(8),
};
if (cfg.editar) fs.writeFileSync(cfg.editar, "EDITADO-NO-MEIO\\n");
if (cfg.novoCommit) {
  fs.writeFileSync(path.join(cfg.novoCommit, "docs", "y.md"), "y\\n");
  const e = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null", GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "s", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "s" };
  cp.execFileSync("git", ["-C", cfg.novoCommit, "add", "-A"], { env: e });
  cp.execFileSync("git", ["-C", cfg.novoCommit, "commit", "-q", "-m", "novo"], { env: e });
}
const depois = fs.readFileSync("scripts/assistente/arnes.ts", "utf8");
visto.arnes_depois = depois;
const id = process.env.JNF_ARNES_EXECUCAO_ID || "sem-id";
visto.execucao_id = cfg.idNoConteudo || id;
if (!cfg.semArquivo) fs.writeFileSync(path.join(destino, "execucao-" + id + ".json"), JSON.stringify(visto));
process.exit(cfg.codigo ?? 0);
`;

function filhoFicticio(comportamento: Record<string, unknown> = {}) {
  const dir = pasta("filho");
  const script = path.join(dir, "filho.cjs");
  writeFileSync(script, PROGRAMA_FILHO);
  return () => ({
    programa: process.execPath,
    argumentos: [script, JSON.stringify(comportamento)],
  });
}

// o arquivo que o filho fictício gravou (o único com `cwd`): só leitura, nunca decide escrita
const visto = (destino: string) => {
  // o mais recente com `cwd` (só leitura; nunca decide escrita)
  let melhor: { t: number; j: Record<string, unknown> } | undefined;
  for (const n of readdirSync(destino)) {
    if (!/^execucao-.*\.json$/.test(n)) continue;
    const j = JSON.parse(readFileSync(path.join(destino, n), "utf8"));
    const t = statSync(path.join(destino, n)).mtimeMs;
    if (j.cwd !== undefined && (melhor === undefined || t >= melhor.t)) melhor = { t, j };
  }
  if (!melhor) throw new Error("o filho fictício não gravou");
  return melhor.j as ReturnType<typeof JSON.parse>;
};

function cenario(comportamento: Record<string, unknown> = {}) {
  const p = produto();
  const destino = path.join(pasta("saida"), "execucoes");
  const base = pasta("base");
  return {
    ...p,
    destino,
    base,
    opcoes: {
      raizDoProduto: p.dir,
      destino,
      argumentosDoArnes: entradas(),
      ambiente: { ...AMBIENTE_COMPLETO },
      pastaTemporaria: base,
      filho: filhoFicticio(comportamento),
    },
  };
}

describe("lançador: o filho roda de uma cópia do COMMIT, com ambiente fechado", () => {
  it("copia o commit (não a árvore), roda de dentro dela, fixa o destino e apaga a cópia", async () => {
    const c = cenario();
    const r = await lancar(c.opcoes);
    expect(r.codigo, r.linhas.join("\n")).toBe(0);
    const v = visto(c.destino);
    // cwd é uma pasta NOVA, fora do produto, dentro da base temporária, de modo 0700
    expect(v.cwd.startsWith(c.base)).toBe(true);
    expect(v.cwd.startsWith(c.dir)).toBe(false);
    expect(v.modo).toBe("700");
    expect(v.arnes).toBe("DO-COMMIT\n");
    expect(v.src_a).toBe("export const a = 1;\n");
    expect(v.marcador).toBe(`${c.sha}\n`);
    // o filho recebe o destino por inteiro (absoluto, real) e o sha do HEAD por nome
    expect(v.argv).toContain("--portao");
    expect(v.argv[v.argv.indexOf("--saida") + 1]).toBe(c.destino);
    expect(v.env.JNF_ARNES_SNAPSHOT_SHA).toBe(c.sha);
    expect(v.env.JNF_ARNES_DESTINO).toBe(c.destino);
    // a cópia some ao terminar
    expect(readdirSync(c.base)).toEqual([]);
    expect(statSync(c.destino).mode & 0o777).toBe(0o700);
  });

  it("a cópia é a do commit: editar um arquivo rastreado NO MEIO da execução não muda o que o filho executa", async () => {
    const p = produto();
    const destino = path.join(pasta("saida"), "e");
    const base = pasta("base");
    const alvo = path.join(p.dir, "scripts", "assistente", "arnes.ts");
    const r = await lancar({
      raizDoProduto: p.dir,
      destino,
      argumentosDoArnes: entradas(),
      ambiente: { ...AMBIENTE_COMPLETO },
      pastaTemporaria: base,
      filho: filhoFicticio({ editar: alvo }),
    });
    expect(r.codigo, r.linhas.join("\n")).toBe(0);
    expect(readFileSync(alvo, "utf8")).toBe("EDITADO-NO-MEIO\n"); // a árvore viva MUDOU
    const v = visto(destino);
    expect(v.arnes).toBe("DO-COMMIT\n"); // lido antes
    expect(v.arnes_depois).toBe("DO-COMMIT\n"); // e depois: a cópia não é a árvore viva
  });

  it("variável fora da lista fechada NÃO chega ao filho (canário); as da lista chegam por nome", async () => {
    const c = cenario();
    const canario = "CANARIO_QUE_NAO_PODE_PASSAR";
    const r = await lancar({
      ...c.opcoes,
      ambiente: {
        ...AMBIENTE_COMPLETO,
        [canario]: "valor-canario",
        ANTHROPIC_API_KEY: "valor-canario-2",
        NEON_POOLER_HOST: "pool.local",
        VERCEL_ENV: "production",
        GIT_DIR: "/nao",
      },
    });
    expect(r.codigo, r.linhas.join("\n")).toBe(0);
    const v = visto(c.destino);
    expect(Object.keys(v.env)).not.toContain(canario);
    expect(Object.keys(v.env)).not.toContain("ANTHROPIC_API_KEY");
    expect(Object.keys(v.env)).not.toContain("VERCEL_ENV");
    expect(Object.keys(v.env)).not.toContain("GIT_DIR");
    for (const nome of [
      "NEON_HOST",
      "NEON_DATABASE",
      "JNF_ASSISTENTE_PASSWORD",
      "NEON_POOLER_HOST",
    ])
      expect(v.env[nome]).toBeDefined();
    // nenhum valor do ambiente aparece na saída do lançador
    expect(r.linhas.join("\n")).not.toContain("valor-canario");
    expect(r.linhas.join("\n")).not.toContain("valor-de-teste-do-papel");
  });

  it("a lista é fechada e só tem NOMES conhecidos (sem outro papel, sem chave de provedor)", () => {
    const todos = [...AMBIENTE_BASICO, ...AMBIENTE_OBRIGATORIO, ...AMBIENTE_OPCIONAL];
    expect([...todos].sort()).toEqual(
      [
        "HOME",
        "JNF_APP_PASSWORD",
        "JNF_ASSISTENTE_PASSWORD",
        "NEON_DATABASE",
        "NEON_HOST",
        "NEON_POOLER_HOST",
        "PATH",
        "PGSSLMODE",
        "TMPDIR",
      ].sort(),
    );
    for (const proibido of ["JNF_MIGRA_PASSWORD", "JNF_CARGA_PASSWORD"])
      expect(todos).not.toContain(proibido);
    expect(todos.some((n) => /KEY|TOKEN|SECRET|API/i.test(n))).toBe(false);
  });

  it("configuração faltando (por NOME) recusa com 2 antes de criar qualquer cópia, sem imprimir valor", async () => {
    const c = cenario();
    const sem = { ...AMBIENTE_COMPLETO, JNF_ASSISTENTE_PASSWORD: undefined };
    const r = await lancar({ ...c.opcoes, ambiente: sem });
    expect(r.codigo).toBe(2);
    expect(r.linhas.join("\n")).toContain("JNF_ASSISTENTE_PASSWORD");
    expect(r.linhas.join("\n")).not.toContain("valor-de-teste");
    expect(readdirSync(c.base)).toEqual([]);
    expect(existsSync(c.destino)).toBe(false);
    // variável vazia também é ausente
    const vazia = await lancar({
      ...c.opcoes,
      ambiente: { ...AMBIENTE_COMPLETO, NEON_HOST: "" },
    });
    expect(vazia.codigo).toBe(2);
  });

  it("montarAmbienteDoFilho: só nomes da lista, sha do HEAD e destino", () => {
    const r = montarAmbienteDoFilho({ ...AMBIENTE_COMPLETO, OUTRA: "x" }, "a".repeat(40), "/d");
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.env.JNF_ARNES_SNAPSHOT_SHA).toBe("a".repeat(40));
      expect(r.env.JNF_ARNES_DESTINO).toBe("/d");
      expect(Object.keys(r.env)).not.toContain("OUTRA");
    }
  });
});

// Plano 04-36, pós-Codex (ALTA): o filho do `--motor assistente` precisa da configuração e da credencial do motor, e SÓ delas.
// O filho aqui é um processo REAL (tsx) que usa o código de produção do motor com o ambiente que recebeu: monta as portas, resolve o
// destino com a chave e o marcador de conta (`prepararDestino`) e grava o que viu. Valores sentinela falsos; nenhuma rede (`gerar` não roda).
const SENTINELA_TOKEN = "sentinela-falsa-do-token-0123456789";
const SENTINELA_CONTA = "sentinela-falsa-da-conta-0123";
const MOTORES_DE_TESTE = JSON.stringify([
  {
    id: "cloudflare-workers-ai",
    baseUrl: "https://api.cloudflare.com/client/v4/accounts/{CLOUDFLARE_ACCOUNT_ID}/ai/v1",
    modelo: "@cf/zai-org/glm-4.7-flash",
    nomeDaVariavelDaChave: "CLOUDFLARE_API_TOKEN",
    timeoutMs: 10_000,
  },
]);
const AMBIENTE_DO_ASSISTENTE = {
  ASSISTENTE_MOTORES: MOTORES_DE_TESTE,
  CLOUDFLARE_API_TOKEN: SENTINELA_TOKEN,
  CLOUDFLARE_ACCOUNT_ID: SENTINELA_CONTA,
};
function argumentosDoMotor(): string[] {
  const glossario = path.join(pasta("glossario"), "glossario.yaml");
  writeFileSync(glossario, "g\n");
  return ["--motor", "assistente", "--expansao", "ligada", "--glossario", glossario];
}

function filhoDoMotor() {
  const dir = pasta("filho-motor");
  const script = path.join(dir, "filho-motor.mts");
  const raiz = RAIZ_DO_PRODUTO;
  writeFileSync(
    script,
    `import { writeFileSync } from "node:fs";
import path from "node:path";
const destino = process.argv[process.argv.indexOf("--saida") + 1];
const { montarPerguntarDeMedicaoDoProcesso } = await import(${JSON.stringify(path.join(raiz, "src/modules/assistente/perguntar-de-medicao.ts"))});
const { prepararDestino } = await import(${JSON.stringify(path.join(raiz, "src/modules/assistente/adaptador-openai.ts"))});
const { lerMotores } = await import(${JSON.stringify(path.join(raiz, "src/modules/assistente/motores.ts"))});
const porta = {};
const glossario = {};
const m = montarPerguntarDeMedicaoDoProcesso({ porta, glossario });
const config = lerMotores(process.env)[0];
const alvo = prepararDestino(config, "/chat/completions", process.env);
const id = process.env.JNF_ARNES_EXECUCAO_ID || "sem-id";
writeFileSync(path.join(destino, "execucao-" + id + ".json"), JSON.stringify({
  cwd: process.cwd(), modelo: m.modelo, chave_chegou: alvo.ok && alvo.valor.chave === process.env.CLOUDFLARE_API_TOKEN,
  conta_no_destino: alvo.ok && alvo.valor.destino.includes(process.env.CLOUDFLARE_ACCOUNT_ID),
  env: Object.keys(process.env),
}));
`,
  );
  return () => ({
    programa: process.execPath,
    argumentos: [
      path.join(RAIZ_DO_PRODUTO, "node_modules/tsx/dist/cli.mjs"),
      "--tsconfig",
      path.join(RAIZ_DO_PRODUTO, "tsconfig.json"),
      script,
    ],
  });
}

describe("lançador: o filho do motor assistente recebe a configuração e a credencial, só por nome", () => {
  const rodar = (
    ambiente: Record<string, string | undefined>,
    extra: readonly string[] = argumentosDoMotor(),
  ) => {
    const c = cenario();
    return lancar({
      ...c.opcoes,
      argumentosDoArnes: [...c.opcoes.argumentosDoArnes, ...extra],
      ambiente,
      filho: filhoDoMotor(),
    }).then((r) => ({ r, c }));
  };

  it("com `--motor assistente` o filho monta o motor e resolve a chave e a conta (processo real)", async () => {
    const { r, c } = await rodar({ ...AMBIENTE_COMPLETO, ...AMBIENTE_DO_ASSISTENTE });
    expect(r.codigo, r.linhas.join("\n")).toBe(0);
    const v = visto(c.destino);
    expect(v.modelo).toBe("@cf/zai-org/glm-4.7-flash");
    expect(v.chave_chegou).toBe(true);
    expect(v.conta_no_destino).toBe(true);
    const texto = r.linhas.join("\n");
    for (const s of [SENTINELA_TOKEN, SENTINELA_CONTA]) expect(texto).not.toContain(s);
  });

  it("a lista do motor é exatamente estas três, e fora do `--motor assistente` nada dela passa", async () => {
    expect([...AMBIENTE_DO_MOTOR].sort()).toEqual(
      ["ASSISTENTE_MOTORES", "CLOUDFLARE_ACCOUNT_ID", "CLOUDFLARE_API_TOKEN"].sort(),
    );
    const c = cenario();
    const r = await lancar({
      ...c.opcoes,
      ambiente: { ...AMBIENTE_COMPLETO, ...AMBIENTE_DO_ASSISTENTE },
    });
    expect(r.codigo, r.linhas.join("\n")).toBe(0);
    for (const n of AMBIENTE_DO_MOTOR) expect(Object.keys(visto(c.destino).env)).not.toContain(n);
  });

  it("com o motor, o resto continua fora (canário) e cada variável do motor chega por nome", async () => {
    const { r, c } = await rodar({
      ...AMBIENTE_COMPLETO,
      ...AMBIENTE_DO_ASSISTENTE,
      ANTHROPIC_API_KEY: "valor-canario",
      JNF_E2E: "1",
      VERCEL_ENV: "production",
    });
    expect(r.codigo, r.linhas.join("\n")).toBe(0);
    const nomes = visto(c.destino).env as string[];
    for (const n of AMBIENTE_DO_MOTOR) expect(nomes).toContain(n);
    for (const n of ["ANTHROPIC_API_KEY", "JNF_E2E", "VERCEL_ENV"]) expect(nomes).not.toContain(n);
  });

  it("sem a credencial, a conta ou a configuração o filho real não as tem (controle negativo)", async () => {
    for (const faltando of ["CLOUDFLARE_API_TOKEN", "CLOUDFLARE_ACCOUNT_ID"]) {
      const { r, c } = await rodar({
        ...AMBIENTE_COMPLETO,
        ...AMBIENTE_DO_ASSISTENTE,
        [faltando]: undefined,
      });
      expect(r.codigo, faltando).toBe(0);
      const v = visto(c.destino);
      expect(v.chave_chegou && v.conta_no_destino, faltando).toBe(false);
    }
    const { r } = await rodar({
      ...AMBIENTE_COMPLETO,
      ...AMBIENTE_DO_ASSISTENTE,
      ASSISTENTE_MOTORES: undefined,
    });
    expect(r.codigo).not.toBe(0);
  });
});

describe("lançador: a identidade do código é do commit — classe, não instância", () => {
  // Cada alteração do que NÃO é o commit: ou a árvore é recusada (2, sem cópia) ou a cópia comprovadamente não a contém.
  const recusadas: [string, (dir: string) => void][] = [
    ["arquivo rastreado modificado", (d) => writeFileSync(path.join(d, "src/a.ts"), "MUDOU\n")],
    [
      "alteração em stage",
      (d) => {
        writeFileSync(path.join(d, "src/a.ts"), "NO-STAGE\n");
        git(d, "add", "src/a.ts");
      },
    ],
    ["arquivo rastreado removido", (d) => rmSync(path.join(d, "src/a.ts"))],
    ["arquivo não rastreado em src/", (d) => gravar(d, "src/untracked.ts", "x\n")],
    ["arquivo não rastreado em scripts/", (d) => gravar(d, "scripts/solto.ts", "x\n")],
    ["arquivo não rastreado em db/", (d) => gravar(d, "db/solto.sql", "x\n")],
    [
      "skip-worktree",
      (d) => {
        git(d, "update-index", "--skip-worktree", "src/a.ts");
        writeFileSync(path.join(d, "src/a.ts"), "ESCONDIDO\n");
      },
    ],
    [
      "assume-unchanged",
      (d) => {
        git(d, "update-index", "--assume-unchanged", "src/a.ts");
        writeFileSync(path.join(d, "src/a.ts"), "ESCONDIDO\n");
      },
    ],
  ];
  for (const [nome, mexer] of recusadas) {
    it(`recusa (2) sem criar cópia nem destino: ${nome}`, async () => {
      const c = cenario();
      mexer(c.dir);
      const r = await lancar(c.opcoes);
      expect(r.codigo, r.linhas.join("\n")).toBe(2);
      expect(readdirSync(c.base)).toEqual([]);
      expect(existsSync(c.destino)).toBe(false);
      expect(conferirArvore(c.dir)).not.toBeNull();
    });
  }

  it("arquivo IGNORADO e arquivo não rastreado fora de src/scripts/db passam, mas NUNCA entram na cópia", async () => {
    const c = cenario();
    gravar(c.dir, "src/ignorado.ts", "IGNORADO\n");
    gravar(c.dir, "docs/solto.md", "solto\n");
    expect(conferirArvore(c.dir)).toBeNull();
    const r = await lancar(c.opcoes);
    expect(r.codigo, r.linhas.join("\n")).toBe(0);
    const v = visto(c.destino);
    expect(v.ignorado).toBe(false);
    expect(v.doc_untracked).toBe(false);
    expect(v.untracked).toBe(false);
  });

  it("repositório sem HEAD (ou que não é git) recusa com 2", async () => {
    const vazio = pasta("vazio");
    const base = pasta("base");
    const destino = path.join(pasta("saida"), "e");
    const r = await lancar({
      raizDoProduto: vazio,
      destino,
      argumentosDoArnes: entradas(),
      ambiente: { ...AMBIENTE_COMPLETO },
      pastaTemporaria: base,
      filho: filhoFicticio(),
    });
    expect(r.codigo).toBe(2);
    expect(readdirSync(base)).toEqual([]);
  });

  it("HEAD que muda DURANTE a execução invalida: sai 2 e a execução gravada não fica com o nome de válida", async () => {
    const p = produto();
    const destino = path.join(pasta("saida"), "e");
    const base = pasta("base");
    const r = await lancar({
      raizDoProduto: p.dir,
      destino,
      argumentosDoArnes: entradas(),
      ambiente: { ...AMBIENTE_COMPLETO },
      pastaTemporaria: base,
      filho: filhoFicticio({ novoCommit: p.dir }),
    });
    expect(r.codigo, r.linhas.join("\n")).toBe(2);
    expect(r.linhas.join("\n")).toContain("HEAD");
    expect(readdirSync(destino).filter((n) => /^execucao-.*\.json$/.test(n))).toEqual([]);
    expect(readdirSync(destino).some((n) => n.endsWith(".invalidada"))).toBe(true);
    expect(readdirSync(base)).toEqual([]);
  });

  it("a cópia é apagada também quando o filho falha; códigos do filho: 1 vira 1, 2 vira 2, outro vira 1", async () => {
    for (const [codigo, esperado] of [
      [1, 1],
      [2, 2],
      [7, 1],
    ] as const) {
      const c = cenario({ codigo });
      const r = await lancar(c.opcoes);
      expect(r.codigo, r.linhas.join("\n")).toBe(esperado);
      expect(readdirSync(c.base)).toEqual([]);
    }
  });

  it("filho que não existe (falha ao iniciar) sai 1 e apaga a cópia", async () => {
    const c = cenario();
    const r = await lancar({
      ...c.opcoes,
      filho: () => ({ programa: "/nao/existe/mesmo", argumentos: [] }),
    });
    expect(r.codigo).toBe(1);
    expect(readdirSync(c.base)).toEqual([]);
  });
});

describe("lançador: o destino é fixado por inteiro", () => {
  it("recusa destino relativo, com `..`, dentro do produto e por elo simbólico para dentro do produto", async () => {
    const c = cenario();
    const dentro = path.join(c.dir, "docs", "saida");
    const elo = path.join(pasta("elo"), "atalho");
    symlinkSync(path.join(c.dir, "docs"), elo);
    const alvos = [
      "relativo/execucoes",
      `${path.dirname(c.destino)}/../fora/execucoes`,
      dentro,
      elo,
      path.join(elo, "x"),
      c.dir,
    ];
    for (const destino of alvos) {
      const r = await lancar({ ...c.opcoes, destino });
      expect(r.codigo, destino).toBe(2);
    }
    expect(readdirSync(c.base)).toEqual([]);
    expect(existsSync(dentro)).toBe(false);
    expect(readdirSync(path.join(c.dir, "docs"))).toEqual(["x.md"]);
  });

  it("conferirDestino: elo simbólico no fim do caminho é recusado; caminho limpo passa", () => {
    const c = cenario();
    const real = pasta("real");
    const elo = path.join(pasta("elo"), "e");
    symlinkSync(real, elo);
    expect(conferirDestino(elo, c.dir)).toEqual({ ok: false, regra: "destino-elo-simbolico" });
    const bom = conferirDestino(path.join(real, "novo"), c.dir);
    expect(bom.ok).toBe(true);
  });

  it("a pasta de saída é criada com modo 0700", async () => {
    const c = cenario();
    const r = await lancar(c.opcoes);
    expect(r.codigo).toBe(0);
    expect(statSync(c.destino).mode & 0o777).toBe(0o700);
  });
});

// ───────────────────────────── a trava do arnês (Task 2): `--portao` só dentro do snapshot ─────────────────────────────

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
const motorVazio = (): Motor => ({
  tipo: "lexical",
  modelo: null,
  versaoInstrucoes: null,
  expansao: "desligada",
  limite: 10,
  async rodar() {
    return { recuperados: [] };
  },
});

function ambienteDoArnes() {
  const plan = pasta("plan");
  git(plan, "init", "-q", "-b", "main");
  gravar(plan, "avaliacao/criterios.yaml", CRITERIOS);
  git(plan, "add", "-A");
  git(plan, "commit", "-q", "-m", "c");
  const copia = pasta("copia-sem-git");
  const fora = pasta("fora");
  const destino = path.join(fora, "execucoes");
  mkdirSync(destino);
  return {
    copia,
    destino,
    base: {
      perguntas: FIXTURE,
      criterios: path.join(plan, "avaliacao", "criterios.yaml"),
      saida: destino,
      raizDoProduto: copia,
    },
  };
}
const SHA_X = "c".repeat(40);
const ID_X = "20261207120000-0123456789abcdef";

describe("arnês: snapshot e destino fixado", () => {
  it("execução de snapshot grava snapshot=true e snapshot_sha = git_sha, sem consultar o git da cópia", async () => {
    const a = ambienteDoArnes();
    const r = await executar(motorVazio(), {
      ...a.base,
      snapshotSha: SHA_X,
      destinoFixado: a.destino,
    });
    expect(r.codigo, r.linhas.join("\n")).toBe(0);
    const json = JSON.parse(readFileSync(r.arquivo as string, "utf8"));
    expect(esquemaExecucao.safeParse(json).success).toBe(true);
    expect(json).toMatchObject({
      snapshot: true,
      snapshot_sha: SHA_X,
      git_sha: SHA_X,
      produto_sujo: false,
    });
  });

  it("execução comum grava snapshot=false (e a cópia sem git continua recusada sem snapshotSha)", async () => {
    const a = ambienteDoArnes();
    const sem = await executar(motorVazio(), a.base);
    expect(sem.codigo).toBe(2); // não é repositório: git_sha indeterminado
    const p = produto();
    const r = await executar(motorVazio(), { ...a.base, raizDoProduto: p.dir });
    expect(r.codigo, r.linhas.join("\n")).toBe(0);
    const json = JSON.parse(readFileSync(r.arquivo as string, "utf8"));
    expect(json.snapshot).toBe(false);
    expect(json.snapshot_sha).toBeUndefined();
  });

  it("recusa gravar fora do destino fixado (sai 2, nada gravado)", async () => {
    const a = ambienteDoArnes();
    const outro = path.join(pasta("outro"), "x");
    const r = await executar(motorVazio(), {
      ...a.base,
      saida: outro,
      snapshotSha: SHA_X,
      destinoFixado: a.destino,
    });
    expect(r.codigo).toBe(2);
    expect(existsSync(outro)).toBe(false);
    expect(readdirSync(a.destino)).toEqual([]);
  });

  it("recusa destino trocado por elo simbólico depois de fixado", async () => {
    const a = ambienteDoArnes();
    const alvo = pasta("alvo");
    const elo = path.join(pasta("elo"), "e");
    symlinkSync(alvo, elo);
    const r = await executar(motorVazio(), {
      ...a.base,
      saida: elo,
      snapshotSha: SHA_X,
      destinoFixado: a.destino,
    });
    expect(r.codigo).toBe(2);
    expect(readdirSync(alvo)).toEqual([]);
  });

  describe("provarSnapshot (o que `--portao` exige)", () => {
    const monta = () => {
      const raiz = pasta("raiz-snap");
      const destino = pasta("dest");
      writeFileSync(path.join(raiz, ".jnf-snapshot-sha"), `${SHA_X}\n`);
      return {
        raiz,
        destino,
        env: {
          JNF_ARNES_SNAPSHOT_SHA: SHA_X,
          JNF_ARNES_DESTINO: destino,
          JNF_ARNES_EXECUCAO_ID: ID_X,
        },
      };
    };
    it("com tudo certo, prova; cada falta recusa com a regra nomeada", () => {
      const m = monta();
      expect(provarSnapshot(m.env, m.destino, m.raiz)).toEqual({
        ok: true,
        sha: SHA_X,
        destino: m.destino,
        execucaoId: ID_X,
      });
      expect(
        provarSnapshot({ ...m.env, JNF_ARNES_SNAPSHOT_SHA: undefined }, m.destino, m.raiz),
      ).toEqual({ ok: false, regra: "sha-ausente" });
      expect(
        provarSnapshot({ ...m.env, JNF_ARNES_SNAPSHOT_SHA: "d".repeat(40) }, m.destino, m.raiz),
      ).toEqual({ ok: false, regra: "marcador-diferente" });
      expect(provarSnapshot({ ...m.env, JNF_ARNES_DESTINO: undefined }, m.destino, m.raiz)).toEqual(
        { ok: false, regra: "destino-ausente" },
      );
      expect(provarSnapshot(m.env, path.join(m.destino, "outro"), m.raiz)).toEqual({
        ok: false,
        regra: "destino-diferente",
      });
      const semMarcador = pasta("sem-marcador");
      expect(provarSnapshot(m.env, m.destino, semMarcador)).toEqual({
        ok: false,
        regra: "marcador-ausente",
      });
      mkdirSync(path.join(m.raiz, ".git"));
      expect(provarSnapshot(m.env, m.destino, m.raiz)).toEqual({
        ok: false,
        regra: "copia-e-repositorio",
      });
    });
  });
});

// ───────────────────────── os caminhos de entrada são do lançador, não da cópia (pós-Codex, P2) ─────────────────────────

describe("lançador: caminhos de entrada resolvidos contra o cwd e o produto ORIGINAIS", () => {
  const argDe = (v: string[], flag: string): string => v[v.indexOf(flag) + 1] as string;

  function comPlanejamento() {
    const c = cenario();
    const padrao = criteriosPadraoDe(c.dir);
    mkdirSync(path.dirname(padrao), { recursive: true });
    writeFileSync(padrao, "padrao\n");
    const cwd = pasta("cwd");
    writeFileSync(path.join(cwd, "p.yaml"), "p\n");
    writeFileSync(path.join(cwd, "c.yaml"), "c\n");
    return { c, padrao: realpathSync.native(padrao), cwd: realpathSync.native(cwd) };
  }

  it("a lista de caminhos de entrada é a do arnês", () => {
    expect([...CAMINHOS_DE_ENTRADA]).toEqual(["--perguntas", "--criterios", "--glossario"]);
  });

  it("critérios OMITIDO: o filho recebe o padrão do produto ORIGINAL, absoluto, nunca algo dentro da cópia", async () => {
    const { c, padrao, cwd } = comPlanejamento();
    const r = await lancar({ ...c.opcoes, cwd, argumentosDoArnes: ["--perguntas", "p.yaml"] });
    expect(r.codigo, r.linhas.join("\n")).toBe(0);
    const v = visto(c.destino);
    expect(argDe(v.argv, "--criterios")).toBe(padrao);
    expect(argDe(v.argv, "--perguntas")).toBe(path.join(cwd, "p.yaml"));
    expect(argDe(v.argv, "--criterios").startsWith(v.cwd)).toBe(false);
  });

  it("caminho RELATIVO explícito resolve contra o cwd do lançador; ABSOLUTO passa igual (real)", async () => {
    const { c, cwd } = comPlanejamento();
    const rel = await lancar({
      ...c.opcoes,
      cwd,
      argumentosDoArnes: ["--perguntas", "./p.yaml", "--criterios", "c.yaml"],
    });
    expect(rel.codigo, rel.linhas.join("\n")).toBe(0);
    let v = visto(c.destino);
    expect(argDe(v.argv, "--perguntas")).toBe(path.join(cwd, "p.yaml"));
    expect(argDe(v.argv, "--criterios")).toBe(path.join(cwd, "c.yaml"));
    const abs = await lancar({
      ...c.opcoes,
      cwd: "/",
      argumentosDoArnes: [
        "--perguntas",
        path.join(cwd, "p.yaml"),
        "--criterios",
        path.join(cwd, "c.yaml"),
      ],
    });
    expect(abs.codigo, abs.linhas.join("\n")).toBe(0);
    v = visto(c.destino);
    expect(argDe(v.argv, "--perguntas")).toBe(path.join(cwd, "p.yaml"));
  });

  it("elo simbólico na entrada é resolvido para o caminho real", async () => {
    const { c, cwd } = comPlanejamento();
    symlinkSync(path.join(cwd, "p.yaml"), path.join(cwd, "elo.yaml"));
    const r = await lancar({
      ...c.opcoes,
      cwd,
      argumentosDoArnes: ["--perguntas", "elo.yaml", "--criterios", "c.yaml"],
    });
    expect(r.codigo, r.linhas.join("\n")).toBe(0);
    expect(argDe(visto(c.destino).argv, "--perguntas")).toBe(path.join(cwd, "p.yaml"));
  });

  it("glossário: explícito vai absoluto; omitido com expansão ligada aponta o do COMMIT (absoluto, na cópia); desligada não passa", async () => {
    const { c, cwd } = comPlanejamento();
    writeFileSync(path.join(cwd, "g.yaml"), "g\n");
    const base = ["--perguntas", "p.yaml", "--criterios", "c.yaml"];
    const exp = await lancar({
      ...c.opcoes,
      cwd,
      argumentosDoArnes: [...base, "--glossario", "g.yaml"],
    });
    expect(exp.codigo, exp.linhas.join("\n")).toBe(0);
    expect(argDe(visto(c.destino).argv, "--glossario")).toBe(path.join(cwd, "g.yaml"));
    // omitido, ligada, e o commit sem o arquivo: recusa 2
    const sem = await lancar({
      ...c.opcoes,
      cwd,
      argumentosDoArnes: [...base, "--expansao", "ligada"],
    });
    expect(sem.codigo).toBe(2);
    expect(readdirSync(c.base)).toEqual([]);
    // omitido, desligada: não passa --glossario
    const des = await lancar({ ...c.opcoes, cwd, argumentosDoArnes: base });
    expect(des.codigo, des.linhas.join("\n")).toBe(0);
    expect(visto(c.destino).argv).not.toContain("--glossario");
  });

  it("glossário padrão do commit existente: passa absoluto dentro da cópia", async () => {
    const p = produto();
    gravar(p.dir, "data/mapa-ia/glossario-pt-en.yaml", "g\n");
    git(p.dir, "add", "-A");
    git(p.dir, "commit", "-q", "-m", "glossario");
    const destino = path.join(pasta("saida"), "g");
    const cwd = pasta("cwd");
    writeFileSync(path.join(cwd, "p.yaml"), "p\n");
    writeFileSync(path.join(cwd, "c.yaml"), "c\n");
    const r = await lancar({
      raizDoProduto: p.dir,
      destino,
      cwd,
      argumentosDoArnes: ["--perguntas", "p.yaml", "--criterios", "c.yaml", "--expansao", "ligada"],
      ambiente: { ...AMBIENTE_COMPLETO },
      pastaTemporaria: pasta("base"),
      filho: filhoFicticio(),
    });
    expect(r.codigo, r.linhas.join("\n")).toBe(0);
    const v = visto(destino);
    expect(argDe(v.argv, "--glossario")).toBe(
      path.join(v.cwd, "data/mapa-ia/glossario-pt-en.yaml"),
    );
  });

  it("controle negativo: entrada inexistente, diretório ou ausente recusa 2 sem criar cópia nem destino, citando só o NOME da flag", async () => {
    const { c, cwd } = comPlanejamento();
    const casos: string[][] = [
      ["--perguntas", "nao-existe.yaml", "--criterios", "c.yaml"],
      ["--perguntas", "p.yaml", "--criterios", "nao-existe.yaml"],
      ["--perguntas", cwd, "--criterios", "c.yaml"],
      ["--criterios", "c.yaml"],
      ["--perguntas", "p.yaml", "--criterios", "c.yaml", "--glossario", "nao-existe.yaml"],
    ];
    for (const argumentosDoArnes of casos) {
      const r = await lancar({ ...c.opcoes, cwd, argumentosDoArnes });
      expect(r.codigo, argumentosDoArnes.join(" ")).toBe(2);
      expect(r.linhas.join("\n")).not.toContain("nao-existe");
    }
    // padrão do critério ausente (sem planejamento irmão)
    const outro = cenario();
    const r = await lancar({ ...outro.opcoes, cwd, argumentosDoArnes: ["--perguntas", "p.yaml"] });
    expect(r.codigo).toBe(2);
    expect(r.linhas.join("\n")).toContain("--criterios");
    for (const x of [c, outro]) {
      expect(readdirSync(x.base)).toEqual([]);
      expect(existsSync(x.destino)).toBe(false);
    }
  });
});

// ───────────────── invalidação só do alvo da PRÓPRIA execução, nunca por listagem (pós-Codex rodada 2, MÉDIA) ─────────────────

describe("lançador: a invalidação atua só no arquivo que a própria execução criou", () => {
  const ID_PROPRIO = "20261207130000-aaaaaaaaaaaaaaaa";
  const mudaHead = (p: { dir: string }, extra: Record<string, unknown> = {}) =>
    filhoFicticio({ novoCommit: p.dir, ...extra });

  function emPastaCompartilhada() {
    const p = produto();
    const destino = path.join(pasta("saida"), "e");
    mkdirSync(destino);
    const outro = path.join(destino, "execucao-20261207125959-bbbbbbbbbbbbbbbb.json");
    writeFileSync(outro, '{"execucao_id":"20261207125959-bbbbbbbbbbbbbbbb","de":"outra execucao"}');
    const antiga = path.join(destino, "execucao-20261201000000-cccccccccccccccc.json.invalidada");
    writeFileSync(antiga, "antiga-invalidada");
    return { p, destino, outro, antiga };
  }
  const opcoesDe = (
    p: { dir: string },
    destino: string,
    filho: ReturnType<typeof filhoFicticio>,
  ) => ({
    raizDoProduto: p.dir,
    destino,
    argumentosDoArnes: entradas(),
    ambiente: { ...AMBIENTE_COMPLETO },
    pastaTemporaria: pasta("base"),
    idDaExecucao: ID_PROPRIO,
    filho,
  });

  it("o filho recebe o id da execução por NOME e o grava no arquivo; o lançador o conhece sem listar", async () => {
    const c = cenario();
    const r = await lancar({ ...c.opcoes, idDaExecucao: ID_PROPRIO });
    expect(r.codigo, r.linhas.join("\n")).toBe(0);
    expect(visto(c.destino).env.JNF_ARNES_EXECUCAO_ID).toBe(ID_PROPRIO);
    expect(readdirSync(c.destino)).toContain(`execucao-${ID_PROPRIO}.json`);
    // sem id injetado, o lançador gera um (data-hora + 16 hex) e ele chega ao filho
    const gerado = await lancar({ ...c.opcoes });
    expect(gerado.codigo).toBe(0);
    expect(visto(c.destino).env.JNF_ARNES_EXECUCAO_ID ?? "").toMatch(/^\d{14}-[0-9a-f]{16}$/);
  });

  it("controle positivo: execução única com HEAD mudado invalida o ARQUIVO DELA, com nome único", async () => {
    const p = produto();
    const destino = path.join(pasta("saida"), "e");
    const r = await lancar(opcoesDe(p, destino, mudaHead(p)));
    expect(r.codigo, r.linhas.join("\n")).toBe(2);
    expect(readdirSync(destino).sort()).toEqual([`execucao-${ID_PROPRIO}.json.invalidada`]);
  });

  it("duas execuções na MESMA saída, HEAD mudou só numa: o arquivo da outra e a `.invalidada` antiga ficam intocados", async () => {
    const { p, destino, outro, antiga } = emPastaCompartilhada();
    const antesOutro = readFileSync(outro, "utf8");
    const r = await lancar(opcoesDe(p, destino, mudaHead(p)));
    expect(r.codigo, r.linhas.join("\n")).toBe(2);
    expect(readFileSync(outro, "utf8")).toBe(antesOutro);
    expect(readFileSync(antiga, "utf8")).toBe("antiga-invalidada");
    expect(readdirSync(destino).sort()).toEqual(
      [
        path.basename(outro),
        path.basename(antiga),
        `execucao-${ID_PROPRIO}.json.invalidada`,
      ].sort(),
    );
  });

  it("um destino de invalidação PREEXISTENTE nunca é sobrescrito: aborta sem escrever, sai 2 e diz", async () => {
    const p = produto();
    const destino = path.join(pasta("saida"), "e");
    mkdirSync(destino);
    const ocupado = path.join(destino, `execucao-${ID_PROPRIO}.json.invalidada`);
    writeFileSync(ocupado, "de-outra-pessoa");
    const r = await lancar(opcoesDe(p, destino, mudaHead(p)));
    expect(r.codigo).toBe(2);
    expect(readFileSync(ocupado, "utf8")).toBe("de-outra-pessoa");
    expect(r.linhas.join("\n")).toContain("invalidação");
  });

  it("alvo sem a marca da execução (conteúdo com outro id) não é tocado: aborta sem escrever", async () => {
    const p = produto();
    const destino = path.join(pasta("saida"), "e");
    const r = await lancar(
      opcoesDe(p, destino, mudaHead(p, { idNoConteudo: "20990101000000-dddddddddddddddd" })),
    );
    expect(r.codigo).toBe(2);
    expect(readdirSync(destino)).toEqual([`execucao-${ID_PROPRIO}.json`]);
    expect(r.linhas.join("\n")).toContain("invalidação");
  });

  it("alvo que não existe (o filho não gravou) não é criado nem procurado em outro lugar", async () => {
    const p = produto();
    const destino = path.join(pasta("saida"), "e");
    mkdirSync(destino);
    const outro = path.join(destino, "execucao-20261207125959-bbbbbbbbbbbbbbbb.json");
    writeFileSync(outro, "{}");
    const r = await lancar(opcoesDe(p, destino, mudaHead(p, { semArquivo: true })));
    expect(r.codigo).toBe(2);
    expect(readFileSync(outro, "utf8")).toBe("{}");
    expect(readdirSync(destino)).toEqual([path.basename(outro)]);
  });
});
