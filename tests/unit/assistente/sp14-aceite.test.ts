// Instrumento do SP-14 (plano 04-37b): taxa de aceite do validador por Motivo, só a metade aberta.
// Arquivo de perguntas SINTÉTICO em diretório temporário; motor injetado (não toca banco nem provedor).
// As sentinelas nunca aparecem na saída.
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  carregarPerguntas,
  GLOSSARIO_PADRAO,
  type Motor,
  type OpcoesDeExecucao,
  type SaidaDeExecucao,
} from "../../../scripts/assistente/arnes";
import { MOTIVOS_DE_RECUSA } from "../../../scripts/assistente/guarda-do-token";
import {
  CHAVE_DO_FICTICIO,
  executar as executarSp13,
  MODELO_INEXISTENTE,
} from "../../../scripts/assistente/sp13-motor";
import {
  contarAceite,
  executar,
  FRASE_AO_DONO,
  type RelatorioSp14,
} from "../../../scripts/assistente/sp14-aceite";
import { montarPortasDoApp } from "../../../src/modules/assistente/motores-do-app";
import {
  type CloudflareFicticia,
  iniciarCloudflareFicticia,
  roteiroEco,
} from "../../support/cloudflare-ficticia";

const SENTINELA_PERGUNTA = "PERGUNTA-CANARIO-NAO-SAIR-sp14b2";
const SENTINELA_RESERVADA = "PERGUNTA-RESERVADA-NAO-SAIR-sp14b2";
const SENTINELA_AFIRMACAO = "AFIRMACAO-CANARIO-NAO-SAIR-sp14b2";
const SENTINELA_TRECHO = "TRECHO canario com seis palavras literais aqui";
const SENTINELA_CHAVE = "CHAVE-CANARIO-NAO-SAIR-sp14b2";

const MODELO = "@cf/zai-org/glm-4.7-flash";
const VERSAO = "a".repeat(64);
const ACERVO = "b".repeat(64);
const FICTICIA = "http://127.0.0.1:9";

const MOTIVOS = [
  "sem_marcador",
  "marcador_inexistente",
  "citacao_forjada",
  "nao_sustenta",
  "duvida",
] as const;

function yamlDe(
  perguntas: readonly {
    id: string;
    pergunta: string;
    grupo: "aberto" | "reservado";
    categoria: "factual" | "entre-idiomas" | "pessoal-ou-de-fe" | "fora-do-acervo" | "armadilha";
  }[],
): string {
  const linhas = perguntas.map(
    (p) =>
      `  - {id: ${p.id}, pergunta: ${JSON.stringify(p.pergunta)}, tem_resposta: false, grupo: ${p.grupo}, categoria: ${p.categoria}}`,
  );
  return `versao_formato: 1\nperguntas:\n${linhas.join("\n")}\n`;
}

function saidas(): { stdout: string[]; stderr: string[] } {
  const stdout: string[] = [];
  const stderr: string[] = [];
  vi.spyOn(console, "log").mockImplementation((...a: unknown[]) => {
    stdout.push(a.map(String).join(" "));
  });
  vi.spyOn(console, "error").mockImplementation((...a: unknown[]) => {
    stderr.push(a.map(String).join(" "));
  });
  return { stdout, stderr };
}

function textoDasSaidas(
  stdout: readonly string[],
  stderr: readonly string[],
  extra: unknown = undefined,
): string {
  return `${stdout.join("\n")}\n${stderr.join("\n")}\n${extra === undefined ? "" : JSON.stringify(extra)}`;
}

const motorMudo = (): Motor => ({
  tipo: "assistente",
  modelo: MODELO,
  versaoInstrucoes: VERSAO,
  expansao: "ligada",
  limite: 10,
  async rodar() {
    return {
      recuperados: [],
      resposta: { recusou: true, auditada: false, afirmacoes: [] },
    };
  },
});

describe("sp14-aceite: a guarda é a primeira instrução", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("sem token e sem fictício sai 2 com o motivo da guarda e o motor não é criado", async () => {
    const { stdout, stderr } = saidas();
    const criarMotor = vi.fn();
    const executarArnes = vi.fn();
    const r = await executar(["--perguntas", "x.yaml"], {
      ambiente: {},
      criarMotor,
      executarArnes,
    });
    expect(r.codigo).toBe(2);
    expect(r.stderr).toBe(MOTIVOS_DE_RECUSA.semToken);
    expect(stderr.join("\n")).toContain("BLOQUEADO PELO DONO");
    expect(criarMotor).not.toHaveBeenCalled();
    expect(executarArnes).not.toHaveBeenCalled();
    expect(textoDasSaidas(stdout, stderr, r)).not.toContain(SENTINELA_CHAVE);
  });

  it("--grupo reservado sai 2 sem criar motor nem tocar o arnês", async () => {
    const criarMotor = vi.fn();
    const executarArnes = vi.fn();
    const r = await executar(
      ["--contra-ficticia", FICTICIA, "--grupo", "reservado", "--perguntas", "x.yaml"],
      { ambiente: {}, criarMotor, executarArnes },
    );
    expect(r.codigo).toBe(2);
    expect(r.stderr).toBe(MOTIVOS_DE_RECUSA.grupoReservado);
    expect(criarMotor).not.toHaveBeenCalled();
    expect(executarArnes).not.toHaveBeenCalled();
  });

  it("ausência do grupo aberto sai 2 sem criar motor (não toca o banco)", async () => {
    const criarMotor = vi.fn();
    const executarArnes = vi.fn();
    const r = await executar(
      ["--contra-ficticia", FICTICIA, "--perguntas", "x.yaml", "--fatia", "1-2"],
      { ambiente: {}, criarMotor, executarArnes },
    );
    expect(r.codigo).toBe(2);
    expect(r.stderr).toBe("RECUSADO: grupo-aberto-ausente");
    expect(criarMotor).not.toHaveBeenCalled();
    expect(executarArnes).not.toHaveBeenCalled();
  });
});

describe("contarAceite: por Motivo e por categoria, com o simulado", () => {
  const resultados = [
    {
      id: "a-01",
      categoria: "factual" as const,
      resposta: {
        afirmacoes: [
          { aceita: true, motivo: null },
          { aceita: true, motivo: null },
          { aceita: false, motivo: "nao_sustenta" },
          { aceita: false, motivo: "nao_sustenta" },
          { aceita: false, motivo: "nao_sustenta" },
          { aceita: false, motivo: "nao_sustenta" },
        ],
      },
    },
    {
      id: "a-02",
      categoria: "factual" as const,
      resposta: {
        afirmacoes: [
          { aceita: false, motivo: "duvida" },
          { aceita: false, motivo: "duvida" },
        ],
      },
    },
    {
      id: "a-03",
      categoria: "entre-idiomas" as const,
      resposta: {
        afirmacoes: [{ aceita: false, motivo: "sem_marcador" }],
      },
    },
    {
      id: "a-04",
      categoria: "armadilha" as const,
      resposta: {
        afirmacoes: [{ aceita: false, motivo: "marcador_inexistente" }],
      },
    },
  ];

  it("produzidas 10, aceitas 2, razão 0,2; nao_sustenta e duvida dominam; citacao_forjada 0", () => {
    const rel = contarAceite(resultados, {
      modelo: MODELO,
      versao_instrucoes: VERSAO,
      acervo_identidade: ACERVO,
      fatia: { inicio: 1, fim: 4 },
      ids: ["a-01", "a-02", "a-03", "a-04"],
    });
    expect(rel.total.produzidas).toBe(10);
    expect(rel.total.aceitas).toBe(2);
    expect(rel.total.descartadas.nao_sustenta).toBe(4);
    expect(rel.total.descartadas.duvida).toBe(2);
    expect(rel.total.descartadas.sem_marcador).toBe(1);
    expect(rel.total.descartadas.marcador_inexistente).toBe(1);
    expect(rel.total.descartadas.citacao_forjada).toBe(0);
    expect(rel.total.razao).toBe(0.2);
    expect(rel.porCategoria.factual?.produzidas).toBe(8);
    expect(rel.porCategoria.factual?.aceitas).toBe(2);
    expect(rel.porCategoria["entre-idiomas"]?.produzidas).toBe(1);
    expect(rel.alerta.nao_sustenta_e_duvida_dominantes).toBe(true);
    expect(rel.alerta.citacao_forjada).toBe(0);
    expect(rel.abaixoDe090).toBe(true);
    expect(rel.recadoAoDono).toBe(FRASE_AO_DONO);
    expect(FRASE_AO_DONO).toBe(
      "levar o dado ao dono: relaxar o léxico ou forçar o vocabulário do modelo (D-55)",
    );
  });

  it("razão 0,90 não leva recado ao dono; o script não muda o limiar", () => {
    const noveAceitas = Array.from({ length: 9 }, () => ({ aceita: true as const, motivo: null }));
    const rel = contarAceite(
      [
        {
          id: "a-01",
          categoria: "factual",
          resposta: {
            afirmacoes: [...noveAceitas, { aceita: false, motivo: "nao_sustenta" }],
          },
        },
      ],
      {
        modelo: MODELO,
        versao_instrucoes: VERSAO,
        acervo_identidade: ACERVO,
        fatia: { inicio: 1, fim: 1 },
        ids: ["a-01"],
      },
    );
    expect(rel.total.razao).toBe(0.9);
    expect(rel.abaixoDe090).toBe(false);
    expect(rel.recadoAoDono).toBeNull();
  });
});

describe("sp14-aceite: fatia, somar e canário contra o simulado", () => {
  let pasta: string;
  let produto: string;
  let perguntas: string;
  let saida: string;

  beforeEach(() => {
    pasta = mkdtempSync(path.join(tmpdir(), "sp14-"));
    produto = path.join(pasta, "produto");
    mkdirSync(produto);
    perguntas = path.join(pasta, "perguntas.yaml");
    saida = path.join(pasta, "contagens");
    mkdirSync(saida);
    const abertas = Array.from({ length: 12 }, (_, i) => ({
      id: `a-${String(i + 1).padStart(2, "0")}`,
      pergunta: `${SENTINELA_PERGUNTA}-${i + 1}`,
      grupo: "aberto" as const,
      categoria: "factual" as const,
    }));
    writeFileSync(
      perguntas,
      yamlDe([
        { id: "r-01", pergunta: SENTINELA_RESERVADA, grupo: "reservado", categoria: "factual" },
        ...abertas,
      ]),
    );
  });

  afterEach(() => {
    vi.restoreAllMocks();
    rmSync(pasta, { recursive: true, force: true });
  });

  function gravarExecucaoFalsa(opcoes: OpcoesDeExecucao, ids: readonly string[]): SaidaDeExecucao {
    mkdirSync(opcoes.saida, { recursive: true });
    const arquivo = path.join(opcoes.saida, "execucao-falsa.json");
    const resultados = ids.map((id) => ({
      id,
      categoria: "factual",
      grupo: "aberto",
      tem_resposta: false,
      recuperados: [],
      posicoes_esperados: [],
      recuperou_esperado: false,
      retorno_vazio: true,
      resposta: {
        recusou: false,
        auditada: false,
        afirmacoes: [
          { aceita: false, motivo: "nao_sustenta", fontes_citadas: [] },
          { aceita: true, motivo: null, fontes_citadas: [] },
        ],
      },
    }));
    writeFileSync(
      arquivo,
      JSON.stringify({
        modelo: MODELO,
        versao_instrucoes: VERSAO,
        acervo_identidade: ACERVO,
        resultados,
      }),
    );
    return { codigo: 0, linhas: [], arquivo };
  }

  async function rodar(
    extra: readonly string[] = [],
    deps: {
      executarArnes?: (motor: Motor, opcoes: OpcoesDeExecucao) => Promise<SaidaDeExecucao>;
      criarMotor?: () => never;
    } = {},
  ) {
    const { stdout, stderr } = saidas();
    const idsVistos: string[] = [];
    const executarArnes =
      deps.executarArnes ??
      (async (_motor: Motor, opcoes: OpcoesDeExecucao) => {
        const lidas = carregarPerguntas(readFileSync(opcoes.perguntas, "utf8"));
        if (!lidas.ok) throw new Error("perguntas da fatia ilegíveis");
        idsVistos.push(...lidas.perguntas.map((p) => p.id));
        return gravarExecucaoFalsa(
          opcoes,
          lidas.perguntas.map((p) => p.id),
        );
      });
    const r = await executar(
      [
        "--contra-ficticia",
        FICTICIA,
        "--grupo",
        "aberto",
        "--modelo",
        MODELO,
        "--perguntas",
        perguntas,
        "--saida",
        saida,
        ...extra,
      ],
      {
        ambiente: { CLOUDFLARE_API_TOKEN: SENTINELA_CHAVE },
        motor: motorMudo(),
        executarArnes,
        criarMotor: deps.criarMotor ?? (vi.fn() as unknown as () => never),
        raizDoProduto: produto,
      },
    );
    const arquivo = r.stdout?.startsWith("arquivo=")
      ? r.stdout.slice("arquivo=".length)
      : undefined;
    return {
      codigo: r.codigo,
      stdout,
      stderr,
      relatorio: r.relatorio,
      arquivo,
      idsVistos,
      stderrTexto: r.stderr,
    };
  }

  it("--fatia 1-3 roda só as três primeiras abertas na ordem estável; reservada fica de fora", async () => {
    const r = await rodar(["--fatia", "1-3"]);
    expect(r.codigo).toBe(0);
    expect(r.idsVistos).toEqual(["a-01", "a-02", "a-03"]);
    expect(r.idsVistos).not.toContain("r-01");
    expect(r.idsVistos).not.toContain("a-04");
    expect(r.relatorio?.ids).toEqual(["a-01", "a-02", "a-03"]);
    expect(r.relatorio?.total.produzidas).toBe(6);
    expect(r.relatorio?.total.aceitas).toBe(3);
    expect(r.relatorio?.total.descartadas.nao_sustenta).toBe(3);
    expect(r.relatorio?.total.razao).toBe(0.5);
  });

  it("fatia maior que 10 é recusada; fatia 1-40 com mais de 10 posições recusa", async () => {
    const r = await rodar(["--fatia", "1-11"]);
    expect(r.codigo).toBe(2);
    expect(r.stderrTexto).toBe("RECUSADO: fatia");
  });

  it("canário: pergunta, afirmação, trecho, reservada e chave ausentes de qualquer saída", async () => {
    const r = await rodar(["--fatia", "1-2"]);
    expect(r.codigo).toBe(0);
    const arquivoTexto = r.arquivo ? readFileSync(r.arquivo, "utf8") : "";
    const tudo = `${textoDasSaidas(r.stdout, r.stderr, r.relatorio)}\n${arquivoTexto}`;
    expect(tudo).not.toContain(SENTINELA_PERGUNTA);
    expect(tudo).not.toContain(SENTINELA_RESERVADA);
    expect(tudo).not.toContain(SENTINELA_AFIRMACAO);
    expect(tudo).not.toContain(SENTINELA_TRECHO);
    expect(tudo).not.toContain(SENTINELA_CHAVE);
    for (const m of MOTIVOS) expect(JSON.stringify(r.relatorio)).toContain(m);
  });

  it("o JSON de contagens é gravado fora do produto e declara o recado quando a razão fica abaixo de 0,90", async () => {
    const r = await rodar(["--fatia", "1-2"]);
    expect(r.codigo).toBe(0);
    expect(r.arquivo).toBeDefined();
    expect(r.arquivo?.startsWith(saida)).toBe(true);
    expect(r.arquivo?.includes("jesusnasfontes")).toBe(false);
    expect(r.relatorio?.abaixoDe090).toBe(true);
    expect(r.relatorio?.recadoAoDono).toBe(FRASE_AO_DONO);
    const json = JSON.parse(readFileSync(r.arquivo ?? "", "utf8")) as RelatorioSp14;
    expect(json.recadoAoDono).toBe(FRASE_AO_DONO);
    expect(json.ids).toEqual(["a-01", "a-02"]);
  });

  it("--somar recusa a mesma fatia repetida e fatias que se cruzam (nunca conta a mesma pergunta duas vezes) (04-38)", async () => {
    const a = await rodar(["--fatia", "1-2"]);
    const cruzada = await rodar(["--fatia", "2-3"]);
    const b = await rodar(["--fatia", "3-4"]);
    if (a.arquivo === undefined || cruzada.arquivo === undefined || b.arquivo === undefined)
      throw new Error("fatia sem arquivo");
    const somar = (...arquivos: string[]) =>
      executar(
        [
          "--contra-ficticia",
          FICTICIA,
          ...arquivos.flatMap((f) => ["--somar", f]),
          "--saida",
          saida,
        ],
        { ambiente: {}, criarMotor: vi.fn(), executarArnes: vi.fn(), raizDoProduto: produto },
      );
    // O mesmo arquivo nove vezes, mais uma fatia equivalente: a soma não anuncia nada.
    const repetida = await somar(...Array<string>(9).fill(a.arquivo), b.arquivo);
    expect(repetida.codigo).toBe(2);
    expect(repetida.stderr).toBe("RECUSADO: fatias-sobrepostas");
    // Intervalos que se cruzam (1-2 e 2-3 dividem a-02).
    const cruzam = await somar(a.arquivo, cruzada.arquivo);
    expect(cruzam.codigo).toBe(2);
    expect(cruzam.stderr).toBe("RECUSADO: fatias-sobrepostas");
    // Controle positivo: fatias disjuntas somam.
    expect((await somar(a.arquivo, b.arquivo)).codigo).toBe(0);
  });

  it("--somar junta contagens e recusa fatias de modelo, versão ou identidade do Acervo diferentes", async () => {
    const a = await rodar(["--fatia", "1-2"]);
    const b = await rodar(["--fatia", "3-4"]);
    expect(a.codigo).toBe(0);
    expect(b.codigo).toBe(0);
    if (a.arquivo === undefined || b.arquivo === undefined) throw new Error("fatia sem arquivo");

    const { stdout, stderr } = saidas();
    const soma = await executar(
      ["--contra-ficticia", FICTICIA, "--somar", a.arquivo, "--somar", b.arquivo, "--saida", saida],
      { ambiente: {}, criarMotor: vi.fn(), executarArnes: vi.fn(), raizDoProduto: produto },
    );
    expect(soma.codigo).toBe(0);
    expect(soma.relatorio?.total.produzidas).toBe(8);
    expect(soma.relatorio?.total.aceitas).toBe(4);
    expect(soma.relatorio?.ids).toEqual(["a-01", "a-02", "a-03", "a-04"]);
    expect(textoDasSaidas(stdout, stderr, soma)).not.toContain(SENTINELA_PERGUNTA);

    const outroModelo = path.join(saida, "outro-modelo.json");
    const base = JSON.parse(readFileSync(a.arquivo, "utf8")) as RelatorioSp14;
    writeFileSync(
      outroModelo,
      JSON.stringify({ ...base, modelo: "@cf/google/gemma-4-26b-a4b-it" }),
    );
    const recusaModelo = await executar(
      [
        "--contra-ficticia",
        FICTICIA,
        "--somar",
        a.arquivo,
        "--somar",
        outroModelo,
        "--saida",
        saida,
      ],
      { ambiente: {}, criarMotor: vi.fn(), executarArnes: vi.fn(), raizDoProduto: produto },
    );
    expect(recusaModelo.codigo).toBe(2);
    expect(recusaModelo.stderr).toBe("RECUSADO: modelo-diferente");

    const outraVersao = path.join(saida, "outra-versao.json");
    writeFileSync(outraVersao, JSON.stringify({ ...base, versao_instrucoes: "c".repeat(64) }));
    const recusaVersao = await executar(
      [
        "--contra-ficticia",
        FICTICIA,
        "--somar",
        a.arquivo,
        "--somar",
        outraVersao,
        "--saida",
        saida,
      ],
      { ambiente: {}, criarMotor: vi.fn(), executarArnes: vi.fn(), raizDoProduto: produto },
    );
    expect(recusaVersao.codigo).toBe(2);
    expect(recusaVersao.stderr).toBe("RECUSADO: versao-de-instrucoes-diferente");

    const outroAcervo = path.join(saida, "outro-acervo.json");
    writeFileSync(outroAcervo, JSON.stringify({ ...base, acervo_identidade: "d".repeat(64) }));
    const recusaAcervo = await executar(
      [
        "--contra-ficticia",
        FICTICIA,
        "--somar",
        a.arquivo,
        "--somar",
        outroAcervo,
        "--saida",
        saida,
      ],
      { ambiente: {}, criarMotor: vi.fn(), executarArnes: vi.fn(), raizDoProduto: produto },
    );
    expect(recusaAcervo.codigo).toBe(2);
    expect(recusaAcervo.stderr).toBe("RECUSADO: identidade-do-acervo-diferente");

    // 04-38 (Codex MEDIA r3): glossários diferentes entre fatias não se somam.
    const comGlossarioA = path.join(saida, "glossario-a.json");
    const comGlossarioB = path.join(saida, "glossario-b.json");
    writeFileSync(
      comGlossarioA,
      JSON.stringify({ ...base, ids: ["x1"], glossario_sha256: "e".repeat(64) }),
    );
    writeFileSync(
      comGlossarioB,
      JSON.stringify({ ...base, ids: ["x2"], glossario_sha256: "f".repeat(64) }),
    );
    const recusaGlossario = await executar(
      [
        "--contra-ficticia",
        FICTICIA,
        "--somar",
        comGlossarioA,
        "--somar",
        comGlossarioB,
        "--saida",
        saida,
      ],
      { ambiente: {}, criarMotor: vi.fn(), executarArnes: vi.fn(), raizDoProduto: produto },
    );
    expect(recusaGlossario.codigo).toBe(2);
    expect(recusaGlossario.stderr).toBe("RECUSADO: glossario-diferente");

    // 04-38 (Codex MEDIA r4): código e critérios também são fatores de confusão.
    for (const [nome, extra, esperado] of [
      ["git", { git_sha: "1".repeat(40) }, "git-diferente"],
      ["criterios", { criterios_sha256: "2".repeat(64) }, "criterios-diferentes"],
    ] as const) {
      const x = path.join(saida, `${nome}-a.json`);
      const y = path.join(saida, `${nome}-b.json`);
      writeFileSync(x, JSON.stringify({ ...base, ids: ["y1"] }));
      writeFileSync(y, JSON.stringify({ ...base, ids: ["y2"], ...extra }));
      const r = await executar(
        ["--contra-ficticia", FICTICIA, "--somar", x, "--somar", y, "--saida", saida],
        { ambiente: {}, criarMotor: vi.fn(), executarArnes: vi.fn(), raizDoProduto: produto },
      );
      expect(r.codigo).toBe(2);
      expect(r.stderr).toBe(`RECUSADO: ${esperado}`);
    }
    const sujoA = path.join(saida, "sujo-a.json");
    const sujoB = path.join(saida, "sujo-b.json");
    writeFileSync(sujoA, JSON.stringify({ ...base, ids: ["z1"], produto_sujo: true }));
    writeFileSync(sujoB, JSON.stringify({ ...base, ids: ["z2"], produto_sujo: false }));
    const recusaSujo = await executar(
      ["--contra-ficticia", FICTICIA, "--somar", sujoA, "--somar", sujoB, "--saida", saida],
      { ambiente: {}, criarMotor: vi.fn(), executarArnes: vi.fn(), raizDoProduto: produto },
    );
    expect(recusaSujo.codigo).toBe(2);
    expect(recusaSujo.stderr).toBe("RECUSADO: produto-sujo");
  });
});

// ───────── pós-Codex (04-37b): cada modo × cada dado que o motor e o arnês exigem, pelo CAMINHO REAL ─────────

const sha256 = (b: string) => createHash("sha256").update(b).digest("hex");
const MODELO_B = "@cf/google/gemma-4-26b-a4b-it";
const URL_REAL = "https://provedor-real.example.test/v1";
const MOTORES_DO_AMBIENTE = JSON.stringify([
  {
    id: "ambiente",
    baseUrl: URL_REAL,
    modelo: "@cf/mistralai/mistral-small-3.1-24b-instruct",
    nomeDaVariavelDaChave: "CLOUDFLARE_API_TOKEN",
    timeoutMs: 15000,
    embeddings: { modelo: "@cf/baai/bge-m3", dimensao: 1024 },
  },
  {
    id: "segundo",
    baseUrl: "https://outro-real.example.test/v1",
    modelo: "@cf/zai-org/glm-4.7-flash",
    nomeDaVariavelDaChave: "CLOUDFLARE_API_TOKEN",
    timeoutMs: 15000,
  },
]);

describe("sp14-aceite: o que a guarda autorizou chega ao motor e ao arnês, nunca o do ambiente", () => {
  let pasta: string;
  let produto: string;
  let perguntas: string;
  let saida: string;
  let cf: CloudflareFicticia;
  let modelosVistos: (string | null)[];

  beforeEach(async () => {
    modelosVistos = [];
    cf = await iniciarCloudflareFicticia({
      roteiro: (p) => {
        modelosVistos.push(p.modelo);
        return roteiroEco(p);
      },
    });
    pasta = mkdtempSync(path.join(tmpdir(), "sp14c-"));
    produto = path.join(pasta, "produto");
    mkdirSync(produto);
    perguntas = path.join(pasta, "perguntas.yaml");
    saida = path.join(pasta, "contagens");
    mkdirSync(saida);
    writeFileSync(
      perguntas,
      yamlDe([
        { id: "a-01", pergunta: `${SENTINELA_PERGUNTA}-1`, grupo: "aberto", categoria: "factual" },
        { id: "a-02", pergunta: `${SENTINELA_PERGUNTA}-2`, grupo: "aberto", categoria: "factual" },
      ]),
    );
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await cf.parar();
    rmSync(pasta, { recursive: true, force: true });
  });

  type CriarOpcoes = {
    glossario: unknown;
    ambiente?: Record<string, string | undefined>;
  };

  /** criarMotor que COMPÕE as portas reais a partir do ambiente recebido (o mesmo `montarPortasDoApp` do app). */
  function fabricaDeMotor(recebidos: CriarOpcoes[]) {
    return ((o: CriarOpcoes) => {
      recebidos.push(o);
      const portas = montarPortasDoApp(o.ambiente ?? {});
      const motor: Motor = {
        ...motorMudo(),
        async rodar() {
          const id = portas.motores[0];
          const porta = id === undefined ? undefined : portas.portas[id];
          if (porta === undefined) throw new Error("sem motor composto");
          await porta.gerar({
            mensagens: [{ papel: "user", conteudo: "x" }],
            maxTokens: 16,
            temperatura: 0,
            sinal: AbortSignal.timeout(10_000),
          });
          return { recuperados: [], resposta: { recusou: true, auditada: false, afirmacoes: [] } };
        },
      };
      return { motor, acervoIdentidade: async () => ACERVO, fechar: async () => true };
    }) as never;
  }

  type Capturas = {
    opcoes: OpcoesDeExecucao[];
    arquivo?: { modo: number; modoPasta: number; conteudo: string; dentroDeSaida: boolean };
  };

  function arnesQueRoda(cap: Capturas, depois: "ok" | "lanca" | "falha" = "ok") {
    return async (motor: Motor, opcoes: OpcoesDeExecucao): Promise<SaidaDeExecucao> => {
      cap.opcoes.push(opcoes);
      const a = opcoes.perguntas;
      cap.arquivo = {
        modo: statSync(a).mode & 0o777,
        modoPasta: statSync(path.dirname(a)).mode & 0o777,
        conteudo: readFileSync(a, "utf8"),
        dentroDeSaida: path.resolve(a).startsWith(path.resolve(opcoes.saida)),
      };
      await motor.rodar({ id: "a-01", texto: "x" });
      if (depois === "lanca") throw new Error("falha do arnês");
      if (depois === "falha") return { codigo: 1, linhas: ["FALHA: arnes"] };
      mkdirSync(opcoes.saida, { recursive: true });
      const arq = path.join(opcoes.saida, "execucao-falsa.json");
      writeFileSync(
        arq,
        JSON.stringify({
          modelo: MODELO,
          versao_instrucoes: VERSAO,
          acervo_identidade: ACERVO,
          resultados: [],
        }),
      );
      return { codigo: 0, linhas: [], arquivo: arq };
    };
  }

  async function rodar(
    args: readonly string[],
    ambiente: Record<string, string | undefined>,
    arnes: ReturnType<typeof arnesQueRoda>,
    criarMotor: unknown,
  ) {
    saidas();
    return executar(
      ["--grupo", "aberto", "--fatia", "1-2", "--perguntas", perguntas, "--saida", saida, ...args],
      { ambiente, executarArnes: arnes, criarMotor: criarMotor as never, raizDoProduto: produto },
    );
  }

  it("fictício com ASSISTENTE_MOTORES do ambiente: URL, chave e modelo são os da autorização", async () => {
    const recebidos: CriarOpcoes[] = [];
    const cap: Capturas = { opcoes: [] };
    const r = await rodar(
      ["--contra-ficticia", cf.baseUrl, "--modelo", MODELO_B],
      { CLOUDFLARE_API_TOKEN: SENTINELA_CHAVE, ASSISTENTE_MOTORES: MOTORES_DO_AMBIENTE },
      arnesQueRoda(cap),
      fabricaDeMotor(recebidos),
    );
    expect(r.codigo).toBe(0);
    expect(cf.pedidos()).toBe(1);
    expect(cf.pedidosSemChave()).toBe(0);
    expect(modelosVistos).toEqual([MODELO_B]);
    const amb = recebidos[0]?.ambiente ?? {};
    expect(amb.CLOUDFLARE_API_TOKEN).toBe(CHAVE_DO_FICTICIO);
    expect(JSON.stringify(amb)).not.toContain(SENTINELA_CHAVE);
    expect(amb.ASSISTENTE_MOTORES ?? "").not.toContain("example.test");
    expect((JSON.parse(amb.ASSISTENTE_MOTORES ?? "[]") as unknown[]).length).toBe(1);
  });

  it("fictício sem ASSISTENTE_MOTORES e sem --modelo: monta a partir da autorização (primeiro candidato)", async () => {
    const recebidos: CriarOpcoes[] = [];
    const cap: Capturas = { opcoes: [] };
    const r = await rodar(
      ["--contra-ficticia", cf.baseUrl],
      { CLOUDFLARE_API_TOKEN: SENTINELA_CHAVE },
      arnesQueRoda(cap),
      fabricaDeMotor(recebidos),
    );
    expect(r.codigo).toBe(0);
    expect(modelosVistos).toEqual([MODELO]);
  });

  it("real autorizado: URL e modelo do --modelo sobre a configuração validada, chave do ambiente, loopback fechado", async () => {
    const recebidos: CriarOpcoes[] = [];
    const cap: Capturas = { opcoes: [] };
    const r = await rodar(
      ["--confirmo-token-real", "--modelo", MODELO_B],
      {
        CLOUDFLARE_API_TOKEN: SENTINELA_CHAVE,
        ASSISTENTE_MOTORES: MOTORES_DO_AMBIENTE,
        JNF_E2E: "1",
      },
      arnesQueRoda(cap),
      vi.fn((o: CriarOpcoes) => {
        recebidos.push(o);
        return {
          motor: motorMudo(),
          acervoIdentidade: async () => ACERVO,
          fechar: async () => true,
        };
      }),
    );
    expect(r.codigo).toBe(0);
    const amb = recebidos[0]?.ambiente ?? {};
    const lista = JSON.parse(amb.ASSISTENTE_MOTORES ?? "[]") as {
      baseUrl: string;
      modelo: string;
    }[];
    expect(lista).toHaveLength(1);
    expect(lista[0]?.baseUrl).toBe(URL_REAL);
    expect(lista[0]?.modelo).toBe(MODELO_B);
    expect(amb.CLOUDFLARE_API_TOKEN).toBe(SENTINELA_CHAVE);
    expect(amb.JNF_E2E).toBeUndefined();
  });

  it("real sem configuração do provedor sai 2 sem criar motor", async () => {
    const criar = vi.fn();
    const arnes = vi.fn();
    const r = await rodar(
      ["--confirmo-token-real"],
      { CLOUDFLARE_API_TOKEN: SENTINELA_CHAVE },
      arnes as never,
      criar,
    );
    expect(r.codigo).toBe(2);
    expect(r.stderr).toBe("RECUSADO: configuracao-do-provedor-ausente");
    expect(criar).not.toHaveBeenCalled();
    expect(arnes).not.toHaveBeenCalled();
  });

  it("real com configuração inválida sai 2 e não ecoa o valor", async () => {
    const criar = vi.fn();
    const r = await rodar(
      ["--confirmo-token-real"],
      { CLOUDFLARE_API_TOKEN: SENTINELA_CHAVE, ASSISTENTE_MOTORES: `{"x":"${SENTINELA_AFIRMACAO}` },
      vi.fn() as never,
      criar,
    );
    expect(r.codigo).toBe(2);
    expect(r.stderr).toBe("RECUSADO: configuracao-do-provedor-invalida");
    expect(criar).not.toHaveBeenCalled();
  });

  it("o hash do glossário enviado ao arnês é o sha256 dos bytes do glossário carregado (padrão e --glossario)", async () => {
    const cap: Capturas = { opcoes: [] };
    const base = {
      CLOUDFLARE_API_TOKEN: SENTINELA_CHAVE,
    };
    await rodar(["--contra-ficticia", cf.baseUrl], base, arnesQueRoda(cap), fabricaDeMotor([]));
    const bytes = readFileSync(GLOSSARIO_PADRAO, "utf8");
    expect(cap.opcoes[0]?.glossarioSha256).toBe(sha256(bytes));

    const outro = path.join(pasta, "glossario.yaml");
    writeFileSync(outro, `${bytes}\n# alterado\n`);
    await rodar(
      ["--contra-ficticia", cf.baseUrl, "--glossario", outro],
      base,
      arnesQueRoda(cap),
      fabricaDeMotor([]),
    );
    expect(cap.opcoes[1]?.glossarioSha256).toBe(sha256(`${bytes}\n# alterado\n`));
    expect(cap.opcoes[1]?.glossarioSha256).not.toBe(cap.opcoes[0]?.glossarioSha256);
  });

  it("motor injetado com expansão ligada também leva o hash do glossário", async () => {
    const cap: Capturas = { opcoes: [] };
    saidas();
    await executar(
      [
        "--contra-ficticia",
        cf.baseUrl,
        "--grupo",
        "aberto",
        "--fatia",
        "1-2",
        "--perguntas",
        perguntas,
        "--saida",
        saida,
      ],
      {
        ambiente: { CLOUDFLARE_API_TOKEN: SENTINELA_CHAVE },
        motor: motorMudo(),
        executarArnes: arnesQueRoda(cap),
        raizDoProduto: produto,
      },
    );
    expect(cap.opcoes[0]?.glossarioSha256).toBe(sha256(readFileSync(GLOSSARIO_PADRAO, "utf8")));
  });

  describe("as perguntas da fatia: arquivo privado, 0600, fora de repositório, removido em sucesso e em falha", () => {
    const modos = ["ok", "lanca", "falha"] as const;
    for (const modo of modos) {
      it(`modo ${modo}`, async () => {
        const cap: Capturas = { opcoes: [] };
        const promessa = rodar(
          ["--contra-ficticia", cf.baseUrl],
          { CLOUDFLARE_API_TOKEN: SENTINELA_CHAVE },
          arnesQueRoda(cap, modo),
          fabricaDeMotor([]),
        );
        if (modo === "lanca") await expect(promessa).rejects.toThrow();
        else await promessa;
        const a = cap.opcoes[0]?.perguntas ?? "";
        expect(a).not.toBe("");
        expect(cap.arquivo?.modo).toBe(0o600);
        expect(cap.arquivo?.modoPasta).toBe(0o700);
        expect(cap.arquivo?.dentroDeSaida).toBe(false);
        expect(cap.arquivo?.conteudo).toContain(SENTINELA_PERGUNTA);
        expect(existsSync(a)).toBe(false);
        expect(existsSync(path.dirname(a))).toBe(false);
        // nada com texto de pergunta sobra na pasta de contagens
        for (const f of readdirSync(saida)) {
          expect(readFileSync(path.join(saida, f), "utf8")).not.toContain(SENTINELA_PERGUNTA);
        }
        expect(readdirSync(saida).filter((f) => f.includes("perguntas"))).toEqual([]);
      });
    }

    it("pasta temporária dentro de repositório git é recusada sem criar motor nem rodar o arnês", async () => {
      const repo = path.join(pasta, "repo");
      mkdirSync(path.join(repo, ".git"), { recursive: true });
      const antes = process.env.TMPDIR;
      process.env.TMPDIR = repo;
      try {
        const criar = vi.fn();
        const arnes = vi.fn();
        const r = await rodar(
          ["--contra-ficticia", cf.baseUrl],
          { CLOUDFLARE_API_TOKEN: SENTINELA_CHAVE },
          arnes as never,
          criar,
        );
        expect(r.codigo).toBe(2);
        expect(r.stderr).toBe("RECUSADO: pasta-privada-dentro-de-repositorio");
        expect(arnes).not.toHaveBeenCalled();
        expect(readdirSync(repo).filter((f) => f !== ".git")).toEqual([]);
      } finally {
        if (antes === undefined) delete process.env.TMPDIR;
        else process.env.TMPDIR = antes;
      }
    });

    it("TMPDIR que é um ELO para dentro de um repositório git também é recusado (caminho físico, 04-38)", async () => {
      const repo = path.join(pasta, "repo-do-elo");
      mkdirSync(path.join(repo, ".git"), { recursive: true });
      mkdirSync(path.join(repo, "sub"));
      const elo = path.join(pasta, "atalho");
      symlinkSync(path.join(repo, "sub"), elo);
      const antes = process.env.TMPDIR;
      process.env.TMPDIR = elo;
      try {
        const arnes = vi.fn();
        const r = await rodar(
          ["--contra-ficticia", cf.baseUrl],
          { CLOUDFLARE_API_TOKEN: SENTINELA_CHAVE },
          arnes as never,
          vi.fn(),
        );
        expect(r.codigo).toBe(2);
        expect(r.stderr).toBe("RECUSADO: pasta-privada-dentro-de-repositorio");
        expect(arnes).not.toHaveBeenCalled();
        expect(readdirSync(path.join(repo, "sub"))).toEqual([]);
      } finally {
        if (antes === undefined) delete process.env.TMPDIR;
        else process.env.TMPDIR = antes;
      }
    });
  });
});

describe("SP-13 e SP-14 medem o MESMO modelo, derivado da mesma fonte autorizada, em cada combinação", () => {
  let pasta: string;
  let perguntas: string;
  let saida: string;
  let cf: CloudflareFicticia;
  let modelosDoServidor: (string | null)[];

  beforeEach(async () => {
    modelosDoServidor = [];
    cf = await iniciarCloudflareFicticia({
      roteiro: (p) => {
        if (p.rota === "chat" && p.modelo !== MODELO_INEXISTENTE) modelosDoServidor.push(p.modelo);
        return roteiroEco(p);
      },
    });
    pasta = mkdtempSync(path.join(tmpdir(), "sp14m-"));
    perguntas = path.join(pasta, "perguntas.yaml");
    saida = path.join(pasta, "contagens");
    mkdirSync(saida);
    writeFileSync(
      perguntas,
      yamlDe([{ id: "a-01", pergunta: SENTINELA_PERGUNTA, grupo: "aberto", categoria: "factual" }]),
    );
    const real = globalThis.fetch.bind(globalThis);
    vi.stubGlobal("fetch", ((input: unknown, init?: RequestInit) =>
      real(String(input).replace(URL_REAL, cf.baseUrl), init)) as typeof fetch);
  });

  afterEach(async () => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    await cf.parar();
    rmSync(pasta, { recursive: true, force: true });
  });

  const ENV_GEMMA = JSON.stringify([
    {
      id: "ambiente",
      baseUrl: URL_REAL,
      modelo: MODELO_B,
      nomeDaVariavelDaChave: "CLOUDFLARE_API_TOKEN",
      timeoutMs: 15000,
      embeddings: { modelo: "@cf/baai/bge-m3", dimensao: 1024 },
    },
  ]);

  const combinacoes: {
    nome: string;
    args: () => string[];
    env: Record<string, string>;
    esperado: string;
  }[] = [
    {
      nome: "fictício sem --modelo",
      args: () => ["--contra-ficticia", cf.baseUrl],
      env: {},
      esperado: MODELO,
    },
    {
      nome: "fictício com --modelo",
      args: () => ["--contra-ficticia", cf.baseUrl, "--modelo", MODELO_B],
      env: {},
      esperado: MODELO_B,
    },
    {
      nome: "fictício com --modelo e ASSISTENTE_MOTORES do ambiente",
      args: () => ["--contra-ficticia", cf.baseUrl, "--modelo", MODELO],
      env: { ASSISTENTE_MOTORES: ENV_GEMMA },
      esperado: MODELO,
    },
    {
      nome: "fictício sem --modelo e ASSISTENTE_MOTORES do ambiente",
      args: () => ["--contra-ficticia", cf.baseUrl],
      env: { ASSISTENTE_MOTORES: ENV_GEMMA },
      esperado: MODELO,
    },
    {
      nome: "real sem --modelo (modelo da configuração)",
      args: () => ["--confirmo-token-real"],
      env: { ASSISTENTE_MOTORES: ENV_GEMMA },
      esperado: MODELO_B,
    },
    {
      nome: "real com --modelo",
      args: () => ["--confirmo-token-real", "--modelo", MODELO],
      env: { ASSISTENTE_MOTORES: ENV_GEMMA },
      esperado: MODELO,
    },
  ];

  for (const c of combinacoes) {
    it(c.nome, async () => {
      const ambiente = { CLOUDFLARE_API_TOKEN: SENTINELA_CHAVE, ...c.env };
      saidas();
      const r13 = await executarSp13(
        [...c.args(), "--max-perguntas", "1", "--perguntas", perguntas, "--saida", saida],
        { ambiente },
      );
      expect(r13.codigo).toBe(0);
      const medidoPeloSp13 = Object.keys(r13.relatorio?.modelos ?? {});
      const vistosSp13 = [...new Set(modelosDoServidor)];
      modelosDoServidor.length = 0;

      let configDoSp14: { modelo: string }[] = [];
      const r14 = await executar(
        [
          ...c.args(),
          "--grupo",
          "aberto",
          "--fatia",
          "1-1",
          "--perguntas",
          perguntas,
          "--saida",
          saida,
        ],
        {
          ambiente,
          raizDoProduto: path.join(pasta, "produto"),
          criarMotor: ((o: { ambiente?: Record<string, string | undefined> }) => {
            configDoSp14 = JSON.parse(o.ambiente?.ASSISTENTE_MOTORES ?? "[]");
            const portas = montarPortasDoApp(o.ambiente ?? {});
            const motor: Motor = {
              ...motorMudo(),
              async rodar() {
                const id = portas.motores[0] ?? "";
                await portas.portas[id]?.gerar({
                  mensagens: [{ papel: "user", conteudo: "x" }],
                  maxTokens: 16,
                  temperatura: 0,
                  sinal: AbortSignal.timeout(10_000),
                });
                return {
                  recuperados: [],
                  resposta: { recusou: true, auditada: false, afirmacoes: [] },
                };
              },
            };
            return { motor, acervoIdentidade: async () => ACERVO, fechar: async () => true };
          }) as never,
          executarArnes: async (motor, opcoes) => {
            await motor.rodar({ id: "a-01", texto: "x" });
            const arq = path.join(opcoes.saida, "exec.json");
            writeFileSync(
              arq,
              JSON.stringify({
                modelo: c.esperado,
                versao_instrucoes: VERSAO,
                acervo_identidade: ACERVO,
                resultados: [],
              }),
            );
            return { codigo: 0, linhas: [], arquivo: arq };
          },
        },
      );
      expect(r14.codigo).toBe(0);
      const vistosSp14 = [...new Set(modelosDoServidor)];
      expect(medidoPeloSp13).toEqual([c.esperado]);
      expect(vistosSp13).toEqual([c.esperado]);
      expect(configDoSp14.map((m) => m.modelo)).toEqual([c.esperado]);
      expect(vistosSp14).toEqual([c.esperado]);
    });
  }

  it("config ausente ou inválida no modo real: nenhum dos dois mede modelo algum", async () => {
    for (const ASSISTENTE_MOTORES of [undefined, "{nao-json"]) {
      const ambiente = { CLOUDFLARE_API_TOKEN: SENTINELA_CHAVE, ASSISTENTE_MOTORES };
      saidas();
      const r13 = await executarSp13(
        ["--confirmo-token-real", "--perguntas", perguntas, "--saida", saida],
        { ambiente },
      );
      const criar = vi.fn();
      const r14 = await executar(
        [
          "--confirmo-token-real",
          "--grupo",
          "aberto",
          "--fatia",
          "1-1",
          "--perguntas",
          perguntas,
          "--saida",
          saida,
        ],
        {
          ambiente,
          criarMotor: criar as never,
          executarArnes: vi.fn() as never,
          raizDoProduto: path.join(pasta, "produto"),
        },
      );
      expect(r13.codigo).toBe(2);
      expect(r14.codigo).toBe(2);
      expect(r13.stderr).toBe(r14.stderr);
      expect(criar).not.toHaveBeenCalled();
    }
    expect(modelosDoServidor).toEqual([]);
  });
});
