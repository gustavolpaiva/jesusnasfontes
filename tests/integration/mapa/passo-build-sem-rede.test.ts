import { spawnSync } from "node:child_process";
import {
  appendFileSync,
  cpSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from "vitest";
import { parse, stringify } from "yaml";
import {
  type BancoDeExecucao,
  criarBancoPreparado,
  removerBancoDeExecucao,
} from "../../support/banco-local";
import { type CargaDeFixture, montarCarga } from "../../support/mapa-carga";

// O passo do Mapa do build de produção (plano 03-16), provado de ponta a ponta em PROCESSO NOVO, com a rede bloqueada
// por um módulo carregado antes (tests/support/bloquear-rede.ts): o script que o build abre (`scripts/mapa/carregar.ts`)
// roda sobre uma CÓPIA dos derivados versionados de verdade (o lock e as pastas), do registro de conjuntos de verdade e de
// um alvo de IA de fixture (o de verdade só nasce no plano 28). Cada processo escreve, ao sair, o relatório das tentativas
// de rede: o teste confere a lista VAZIA e, quando o passo deve falhar antes de conectar, ZERO conexões abertas.
// Só banco descartável local; nenhum arquivo versionado é tocado.

const RAIZ = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const BLOQUEIO = pathToFileURL(path.join(RAIZ, "tests", "support", "bloquear-rede.ts")).href;
const CARREGADOR = "scripts/mapa/carregar.ts";
const emNeon = () => inject("alvoBanco") === "neon";

const CONJUNTOS_REAIS = [
  "harmonia-robertson",
  "macula-sblgnt",
  "openbible-referencias",
  "theographic",
  "web-fala-de-jesus",
];

const temporarios: CargaDeFixture[] = [];
let pastaDosRelatorios = "";
let banco: BancoDeExecucao | undefined;
let env: Record<string, string> = {};
let dono: pg.Client;

type Relatorio = { programa: string; bloqueados: string[]; permitidas: number };
type Resultado = { codigo: number | null; stdout: string; stderr: string; relatorios: Relatorio[] };

/** O ambiente do filho: só o indispensável e as credenciais DO BANCO DESCARTÁVEL desta execução. */
function ambienteDoFilho(extra: Record<string, string | undefined>): NodeJS.ProcessEnv {
  const filho: Record<string, string> = {};
  for (const nome of ["PATH", "HOME", "TMPDIR", "LANG"]) {
    const valor = process.env[nome];
    if (valor !== undefined) filho[nome] = valor;
  }
  Object.assign(filho, env);
  for (const [nome, valor] of Object.entries(extra)) {
    if (valor === undefined) delete filho[nome];
    else filho[nome] = valor;
  }
  return filho as NodeJS.ProcessEnv;
}

function rodar(argumentos: string[], ambiente: Record<string, string | undefined> = {}): Resultado {
  const antes = new Set(readdirSync(pastaDosRelatorios));
  const r = spawnSync(
    process.execPath,
    ["--import", "tsx", "--import", BLOQUEIO, CARREGADOR, ...argumentos],
    {
      cwd: RAIZ,
      encoding: "utf8",
      timeout: 300_000,
      maxBuffer: 64 * 1024 * 1024,
      env: ambienteDoFilho({
        NODE_OPTIONS: `--import tsx --import ${BLOQUEIO}`,
        JNF_REDE_RELATORIO_DIR: pastaDosRelatorios,
        ...ambiente,
      }),
    },
  );
  const relatorios = readdirSync(pastaDosRelatorios)
    .filter((nome) => !antes.has(nome))
    .sort()
    .map(
      (nome) => JSON.parse(readFileSync(path.join(pastaDosRelatorios, nome), "utf8")) as Relatorio,
    );
  return { codigo: r.status, stdout: r.stdout ?? "", stderr: r.stderr ?? "", relatorios };
}

/** Derivados, lock e registro VERSIONADOS copiados para um diretório temporário; o alvo de IA é de fixture. */
function copiaDosVersionados(): CargaDeFixture {
  const c = montarCarga({
    derivados: [{ caminho: "provisorio.tsv", conteudo: "x\n", origemId: "theographic" }],
    ia: [
      {
        caminho: "robertson-secoes.yaml",
        conteudo: "secoes: []\n",
        origemId: "harmonia-robertson",
      },
    ],
    registros: [{ id: "harmonia-robertson" }],
  });
  temporarios.push(c);
  rmSync(c.pastaDerivados, { recursive: true, force: true });
  cpSync(path.join(RAIZ, "data", "mapa-derivados"), c.pastaDerivados, { recursive: true });
  cpSync(path.join(RAIZ, "data", "mapa-derivados.lock.json"), c.lockDerivados);
  cpSync(path.join(RAIZ, "data", "datasets.yaml"), c.datasetsYaml);
  return c;
}

const contar = async (sql: string): Promise<number> =>
  Number((await dono.query(sql)).rows[0]?.n ?? -1);

/** Uma execução bem-sucedida não abre a rede e abre a conexão local do banco. */
const semTentativa = (r: Resultado, conexoes: "alguma" | "nenhuma"): void => {
  expect(r.relatorios).toHaveLength(1);
  expect(r.relatorios[0]?.programa).toBe("carregar.ts");
  expect(r.relatorios[0]?.bloqueados).toEqual([]);
  if (conexoes === "nenhuma") expect(r.relatorios[0]?.permitidas).toBe(0);
  else expect(r.relatorios[0]?.permitidas).toBeGreaterThanOrEqual(1);
};

beforeAll(async () => {
  if (emNeon()) return;
  pastaDosRelatorios = mkdtempSync(path.join(tmpdir(), "jnf-rede-mapa-"));
  const preparado = await criarBancoPreparado();
  banco = preparado.banco;
  env = preparado.env;
  dono = new pg.Client({ connectionString: banco.url });
  await dono.connect();
}, 180_000);

afterAll(async () => {
  if (emNeon()) return;
  await dono?.end().catch(() => {});
  if (banco) await removerBancoDeExecucao(banco.nome);
  for (const c of temporarios.splice(0)) c.limpar();
  if (pastaDosRelatorios) rmSync(pastaDosRelatorios, { recursive: true, force: true });
});

beforeEach(async () => {
  if (emNeon()) return;
  await dono.query("delete from acervo.mapa_carga_registro");
  await dono.query("delete from acervo.conjunto_dados");
});

describe.skipIf(emNeon())("o passo do Mapa do build sem rede", () => {
  it("termina com saída 0 duas vezes, sem nenhuma tentativa de rede; a segunda não insere nem atualiza nada", async () => {
    const c = copiaDosVersionados();
    const primeira = rodar(c.argumentos);
    expect(primeira.codigo, `${primeira.stdout}\n${primeira.stderr}`).toBe(0);
    semTentativa(primeira, "alguma");
    expect(primeira.stdout).toContain("alvo derivados: geração");
    expect(primeira.stdout).toContain("passo conjuntos: inseridos=5 atualizados=0");

    const ids = (
      await dono.query<{ id: string }>("select id from acervo.conjunto_dados order by id")
    ).rows.map((l) => l.id);
    expect(ids).toEqual(CONJUNTOS_REAIS);
    const lockReal = JSON.parse(readFileSync(c.lockDerivados, "utf8")) as { geracao: number };
    const reg = await dono.query<{ conjunto: string; geracao: number }>(
      "select conjunto, geracao from acervo.mapa_carga_registro order by conjunto",
    );
    // As duas gerações dos alvos e a revisão do crédito de cada um dos cinco conjuntos.
    expect(reg.rows).toEqual([
      ...CONJUNTOS_REAIS.map((id) => ({ conjunto: `credito:${id}`, geracao: 1 })),
      { conjunto: "derivados", geracao: lockReal.geracao },
      { conjunto: "ia", geracao: 1 },
    ]);
    const antes = await dono.query("select * from acervo.conjunto_dados order by id");

    const segunda = rodar(c.argumentos);
    expect(segunda.codigo, `${segunda.stdout}\n${segunda.stderr}`).toBe(0);
    semTentativa(segunda, "alguma");
    expect(segunda.stdout).toContain("passo conjuntos: inseridos=0 atualizados=0");
    expect((await dono.query("select * from acervo.conjunto_dados order by id")).rows).toEqual(
      antes.rows,
    );
    // O que o build imprime não carrega valor de dado: nenhuma linha traz texto de crédito, licença ou endereço.
    expect(primeira.stdout + segunda.stdout).not.toMatch(/https?:\/\/|Creative Commons|Biblica/);
  });

  it.each([
    {
      forma: "um byte a mais num derivado",
      aviso: "tamanho diferente do lock",
      adulterar: (c: CargaDeFixture) =>
        appendFileSync(path.join(c.pastaDerivados, "web-falas.tsv"), "\n"),
    },
    {
      forma: "um arquivo de IA fora do lock",
      aviso: "fora do lock",
      adulterar: (c: CargaDeFixture) => writeFileSync(path.join(c.pastaIa, "solto.yaml"), "x: 1\n"),
    },
    {
      forma: "o lock de IA ausente",
      aviso: "lock do alvo ia ausente ou ilegível",
      adulterar: (c: CargaDeFixture) => rmSync(c.lockIa),
    },
    {
      forma: "o conjunto sem crédito no registro",
      aviso: "credito ausente: theographic",
      adulterar: (c: CargaDeFixture) => {
        const registro = parse(readFileSync(c.datasetsYaml, "utf8")) as Record<string, unknown>;
        delete registro.theographic;
        writeFileSync(c.datasetsYaml, stringify(registro));
      },
    },
  ])(
    "com $forma termina com saída 1, sem abrir conexão nem escrever",
    async ({ aviso, adulterar }) => {
      const c = copiaDosVersionados();
      adulterar(c);
      const r = rodar(c.argumentos);
      expect(r.codigo).toBe(1);
      expect(r.stderr).toContain(aviso);
      semTentativa(r, "nenhuma");
      expect(await contar("select count(*)::int as n from acervo.conjunto_dados")).toBe(0);
      expect(await contar("select count(*)::int as n from acervo.mapa_carga_registro")).toBe(0);
    },
  );

  it("o par ambiente × banco que não casa é recusado antes de gravar (produção contra o banco `dev`)", async () => {
    const c = copiaDosVersionados();
    const r = rodar(c.argumentos, { VERCEL_ENV: "production" });
    expect(r.codigo).toBe(1);
    // Só texto de erro nosso é impresso; o resto vai como código e classe.
    expect(r.stderr).toContain('"nome":"AmbienteRecusado"');
    expect(await contar("select count(*)::int as n from acervo.conjunto_dados")).toBe(0);
    expect(await contar("select count(*)::int as n from acervo.mapa_carga_registro")).toBe(0);
  });

  it("opção desconhecida sai com 1 e mostra o uso, sem abrir conexão", () => {
    const r = rodar(["--remover", "x"]);
    expect(r.codigo).toBe(1);
    expect(r.stderr).toContain("Uso: mapa:carregar");
    semTentativa(r, "nenhuma");
  });
});
