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
// roda sobre uma CÓPIA dos derivados versionados de verdade (o lock e as pastas), do registro de conjuntos de verdade e dos
// dados de IA versionados de verdade (o lock de IA nasceu no plano 28). Cada processo escreve, ao sair, o relatório das tentativas
// de rede: o teste confere a lista VAZIA e, quando o passo deve falhar antes de conectar, ZERO conexões abertas.
// Só banco descartável local; nenhum arquivo versionado é tocado.

const RAIZ = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const BLOQUEIO = pathToFileURL(path.join(RAIZ, "tests", "support", "bloquear-rede.ts")).href;
const CARREGADOR = "scripts/mapa/carregar.ts";
const emNeon = () => inject("alvoBanco") === "neon";

const CONJUNTOS_REAIS = [
  "macula-sblgnt",
  "openbible-referencias",
  "textos-ia-mapa",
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

/** Derivados, dados de IA, os dois locks e o registro VERSIONADOS copiados para um diretório temporário. */
function copiaDosVersionados(): CargaDeFixture {
  const c = montarCarga({
    derivados: [{ caminho: "provisorio.tsv", conteudo: "x\n", origemId: "theographic" }],
    ia: [{ caminho: "provisorio.yaml", conteudo: "x: 1\n", origemId: "textos-ia-mapa" }],
    registros: [{ id: "textos-ia-mapa" }],
  });
  temporarios.push(c);
  for (const pasta of [c.pastaDerivados, c.pastaIa])
    rmSync(pasta, { recursive: true, force: true });
  cpSync(path.join(RAIZ, "data", "mapa-derivados"), c.pastaDerivados, { recursive: true });
  cpSync(path.join(RAIZ, "data", "mapa-derivados.lock.json"), c.lockDerivados);
  // Os dados de IA são os REAIS (plano 03-28 os travou): os passos de IA do plano 03-29 rodam sobre eles.
  cpSync(path.join(RAIZ, "data", "mapa-ia"), c.pastaIa, { recursive: true });
  cpSync(path.join(RAIZ, "data", "mapa-ia.lock.json"), c.lockIa);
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
  await dono.query(
    "truncate acervo.mapa_ligacao, acervo.mapa_pessoa, acervo.mapa_lugar, acervo.mapa_evento, acervo.mapa_lema, acervo.mapa_fala, acervo.mapa_grego_ausente cascade",
  );
  await dono.query("delete from acervo.mapa_carga_registro");
  await dono.query("delete from acervo.correspondencia_versificacao");
  await dono.query("delete from acervo.conjunto_dados");
});

/**
 * O texto dos evangelhos que os passos de referência exigem (todo versículo tem fala, o grego dos que têm, os ausentes da
 * lista fechada): as chaves vêm do derivado de falas VERSIONADO (3.779 versículos) e a Bíblia Livre registra Mc 5:19 dentro
 * de Mc 5:18, como o carregador da Bíblia faz. Só chaves, sem texto bíblico.
 */
async function semearTextoDosEvangelhos(): Promise<void> {
  const chaves = readFileSync(path.join(RAIZ, "data", "mapa-derivados", "web-falas.tsv"), "utf8")
    .split("\n")
    .filter((l) => l.length > 0)
    .map((l) => Number(l.split("\t")[0]));
  for (const livro of [40, 41, 42, 43])
    await dono.query(
      "insert into acervo.livro (numero, nome, abreviacao, capitulos) values ($1, $2, $3, 50) on conflict do nothing",
      [livro, `Livro ${livro}`, `L${livro}`],
    );
  await dono.query(
    `insert into acervo.versiculo (id, livro, capitulo, numero)
     select id, id / 1000000, (id % 1000000) / 1000, id % 1000 from unnest($1::int[]) as id
     on conflict do nothing`,
    [chaves],
  );
  await dono.query(
    `insert into acervo.conjunto_dados (id, nome, versao, commit, licenca, url_licenca, sha256_lock)
     values ('biblia-livre', 'Bíblia Livre', 'v', 'c', 'CC BY 3.0 BR', 'https://exemplo.org', $1)
     on conflict do nothing`,
    ["0".repeat(64)],
  );
  await dono.query(
    `insert into acervo.correspondencia_versificacao (conjunto_id, ref_externa, versiculo_id, observacao)
     values ('biblia-livre', 'Mc.5.18', 41005018, null), ('biblia-livre', 'Mc.5.19', 41005019, 'texto dentro de Mc.5.18')`,
  );
}

describe.skipIf(emNeon())("o passo do Mapa do build sem rede", () => {
  // O trabalho do teste é carregar os dados REAIS do Mapa (cerca de 90 mil linhas) duas vezes num processo filho: leva 11 a 18 s
  // sozinho e passa de 30 s sob carga de máquina (medido: 40 s a carga 49). Nada aqui afirma latência, então o prazo acompanha o
  // `beforeAll` do arquivo (180 s) em vez do padrão de 30 s; cada asserção sobre a carga continua igual.
  it("termina com saída 0 duas vezes, sem nenhuma tentativa de rede; a segunda não insere nem atualiza nada", {
    timeout: 180_000,
  }, async () => {
    const c = copiaDosVersionados();
    await semearTextoDosEvangelhos();
    const primeira = rodar(c.argumentos);
    expect(primeira.codigo, `${primeira.stdout}\n${primeira.stderr}`).toBe(0);
    semTentativa(primeira, "alguma");
    expect(primeira.stdout).toContain("alvo derivados: geração");
    expect(primeira.stdout).toContain("passo conjuntos: inseridos=5 atualizados=0");
    // Os sete passos de referência (plano 03-17) sobre os derivados REAIS: as contagens do que o build deixa no banco.
    expect(primeira.stdout).toContain("passo pessoas: inseridos=204 atualizados=0");
    expect(primeira.stdout).toContain("passo lugares: inseridos=62 atualizados=0");
    expect(primeira.stdout).toContain("passo falas: inseridos=3779 atualizados=0");
    expect(primeira.stdout).toContain("passo lemas: inseridos=2942 atualizados=0");
    expect(primeira.stdout).toContain("passo pares: inseridos=51585 atualizados=0");
    expect(primeira.stdout).toContain("passo ausentes: inseridos=11 atualizados=0");
    // As Ligações extraídas (plano 03-18) sobre os derivados REAIS: 35.345 linhas do OpenBible (o derivado reune o par repetido, ida e volta, ANTES do corte por Passagem: o corte
    // antigo perdia 1.540 pares; plano 03-69), 898 Paralelas por evento (16 pares repetidos entre eventos e 7 intervalos acima do teto de 6).
    expect(primeira.stdout).toContain("passo ligacoes-openbible: inseridos=35345 atualizados=0");
    expect(primeira.stdout).toContain("passo ligacoes-pessoa: inseridos=2397 atualizados=0");
    expect(primeira.stdout).toContain("passo ligacoes-lugar: inseridos=353 atualizados=0");
    expect(primeira.stdout).toContain(
      "passo ligacoes-paralelas-evento: inseridos=898 atualizados=0",
    );
    // Os dados de IA REAIS (plano 03-29): 184 seções com 382 trechos, 98 Temas, 389 nomes, o dicionário (730 linhas e 302 glosas),
    // 1.681 Ligações de Tema (1.133 à mostra, as do `concordam`, pela medição aprovada; 548 só na fila) e 642 Paralelas de Robertson.
    expect(primeira.stdout).toContain("passo pericopes: inseridos=566 atualizados=0");
    expect(primeira.stdout).toContain("passo temas: inseridos=98 atualizados=0");
    expect(primeira.stdout).toContain("passo nomes: inseridos=0 atualizados=389");
    expect(primeira.stdout).toContain("passo dicionario: inseridos=730 atualizados=302");
    expect(primeira.stdout).toContain("passo ligacoes-temas: inseridos=1681 atualizados=0");
    expect(primeira.stdout).toContain(
      "aviso: ligacoes-temas: 1133 à mostra, 548 só na fila do Admin.",
    );
    expect(primeira.stdout).toContain(
      "passo ligacoes-paralelas-robertson: inseridos=642 atualizados=0",
    );
    expect(await contar("select count(*)::int as n from acervo.mapa_ligacao")).toBe(
      35345 + 2397 + 353 + 898 + 1681 + 642,
    );
    expect(
      await contar(
        "select count(*)::int as n from acervo.mapa_ligacao where estado_revisao <> 'nao_revisada'",
      ),
    ).toBe(0);
    expect(
      await contar(
        "select count(*)::int as n from acervo.mapa_ligacao where origem = 'extraida' and (conjunto_ou_metodo in ('tema-dois-modelos', 'robertson-1922'))",
      ),
    ).toBe(0);
    expect(
      await contar(
        "select count(*)::int as n from acervo.mapa_ligacao where tipo = 'tema' and exibir",
      ),
    ).toBe(1133);
    expect(
      await contar(
        "select count(*)::int as n from acervo.mapa_ligacao where tipo = 'tema' and not exibir",
      ),
    ).toBe(548);
    expect(await contar("select count(*)::int as n from acervo.mapa_grego_ausente")).toBe(11);

    const ids = (
      await dono.query<{ id: string }>(
        "select id from acervo.conjunto_dados where id <> 'biblia-livre' order by id",
      )
    ).rows.map((l) => l.id);
    expect(ids).toEqual(CONJUNTOS_REAIS);
    const lockReal = JSON.parse(readFileSync(c.lockDerivados, "utf8")) as { geracao: number };
    const lockIaReal = JSON.parse(readFileSync(c.lockIa, "utf8")) as { geracao: number };
    const reg = await dono.query<{ conjunto: string; geracao: number }>(
      "select conjunto, geracao from acervo.mapa_carga_registro order by conjunto",
    );
    // As duas gerações dos alvos e a revisão do crédito de cada um dos cinco conjuntos (a do registro versionado: ausente vale 1).
    const registroReal = parse(readFileSync(c.datasetsYaml, "utf8")) as Record<
      string,
      { revisao?: number }
    >;
    expect(reg.rows).toEqual([
      ...CONJUNTOS_REAIS.map((id) => ({
        conjunto: `credito:${id}`,
        geracao: registroReal[id]?.revisao ?? 1,
      })),
      { conjunto: "derivados", geracao: lockReal.geracao },
      { conjunto: "ia", geracao: lockIaReal.geracao },
    ]);
    const antes = await dono.query(
      "select * from acervo.conjunto_dados where id <> 'biblia-livre' order by id",
    );

    const segunda = rodar(c.argumentos);
    expect(segunda.codigo, `${segunda.stdout}\n${segunda.stderr}`).toBe(0);
    semTentativa(segunda, "alguma");
    expect(segunda.stdout).toContain("passo conjuntos: inseridos=0 atualizados=0");
    for (const nome of [
      "pessoas",
      "lugares",
      "eventos",
      "falas",
      "lemas",
      "pares",
      "ausentes",
      "ligacoes-openbible",
      "ligacoes-pessoa",
      "ligacoes-lugar",
      "ligacoes-paralelas-evento",
      "pericopes",
      "temas",
      "nomes",
      "dicionario",
      "ligacoes-temas",
      "ligacoes-paralelas-robertson",
    ])
      expect(segunda.stdout).toContain(`passo ${nome}: inseridos=0 atualizados=0`);
    expect(
      (
        await dono.query(
          "select * from acervo.conjunto_dados where id <> 'biblia-livre' order by id",
        )
      ).rows,
    ).toEqual(antes.rows);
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
