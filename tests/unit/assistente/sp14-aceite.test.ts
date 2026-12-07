// Instrumento do SP-14 (plano 04-37b): taxa de aceite do validador por Motivo, só a metade aberta.
// Arquivo de perguntas SINTÉTICO em diretório temporário; motor injetado (não toca banco nem provedor).
// As sentinelas nunca aparecem na saída.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  carregarPerguntas,
  type Motor,
  type OpcoesDeExecucao,
  type SaidaDeExecucao,
} from "../../../scripts/assistente/arnes";
import { MOTIVOS_DE_RECUSA } from "../../../scripts/assistente/guarda-do-token";
import {
  contarAceite,
  executar,
  FRASE_AO_DONO,
  type RelatorioSp14,
} from "../../../scripts/assistente/sp14-aceite";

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
  });
});
