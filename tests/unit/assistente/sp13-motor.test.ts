// Instrumento do SP-13 (plano 04-37b): medição de motor, modelo, custo, erro e embeddings contra o
// servidor HTTP fictício. Arquivo de perguntas SINTÉTICO em diretório temporário; nenhum provedor
// real, nenhum arquivo privado de perguntas. As sentinelas nunca aparecem na saída.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MODELOS_CANDIDATOS, MOTIVOS_DE_RECUSA } from "../../../scripts/assistente/guarda-do-token";
import {
  CHAVE_DO_FICTICIO,
  CHAVE_INVALIDA_DE_PROVA,
  executar,
  MODELO_INEXISTENTE,
} from "../../../scripts/assistente/sp13-motor";
import {
  type CloudflareFicticia,
  cenarioContentNulo,
  cenarioEmbeddings1024,
  cenarioOkComUsage,
  iniciarCloudflareFicticia,
  type PedidoInterpretado,
  type RespostaDoRoteiro,
} from "../../support/cloudflare-ficticia";

const SENTINELA_PERGUNTA = "PERGUNTA-CANARIO-NAO-SAIR-sp13b1";
const SENTINELA_RESERVADA = "PERGUNTA-RESERVADA-NAO-SAIR-sp13b1";
const SENTINELA_RESPOSTA = "RESPOSTA-CANARIO-NAO-SAIR-sp13b1";
const SENTINELA_CHAVE = "CHAVE-CANARIO-NAO-SAIR-sp13b1";
const SENTINELA_ERRO = "MENSAGEM-DE-ERRO-CANARIO-NAO-SAIR-sp13b1";
const SENTINELA_TRECHO = "TRECHO canario com seis palavras literais aqui";

const MODELO = MODELOS_CANDIDATOS[0];

function yamlDe(
  perguntas: readonly { id: string; pergunta: string; grupo: "aberto" | "reservado" }[],
): string {
  const linhas = perguntas.map(
    (p) =>
      `  - {id: ${p.id}, pergunta: ${JSON.stringify(p.pergunta)}, tem_resposta: false, grupo: ${p.grupo}, categoria: factual}`,
  );
  return `versao_formato: 1\nperguntas:\n${linhas.join("\n")}\n`;
}

function envelope(code: number): unknown {
  return { success: false, errors: [{ code, message: SENTINELA_ERRO }] };
}

function roteiroDeEnsaio(pedido: PedidoInterpretado): RespostaDoRoteiro {
  if (pedido.modelo === MODELO_INEXISTENTE) {
    return { status: 404, corpo: envelope(7003) };
  }
  if (pedido.rota === "embeddings") return cenarioEmbeddings1024(pedido);
  const kwargs = pedido.parametros.chat_template_kwargs;
  const thinking =
    kwargs !== null && typeof kwargs === "object" && !Array.isArray(kwargs)
      ? (kwargs as { enable_thinking?: unknown }).enable_thinking
      : undefined;
  if (thinking === true) return cenarioContentNulo(pedido);
  if (pedido.rota === "chat") {
    return {
      status: 200,
      corpo: {
        model: pedido.modelo ?? "modelo-do-ficticio",
        choices: [
          {
            index: 0,
            message: { role: "assistant", content: SENTINELA_RESPOSTA },
            finish_reason: "stop",
          },
        ],
        usage: { prompt_tokens: 12, completion_tokens: 5, total_tokens: 17 },
      },
    };
  }
  return cenarioOkComUsage(pedido);
}

const fetchOrig = globalThis.fetch.bind(globalThis);

/** Encaminha ao fictício; a prova de chave inválida devolve 401 com código inteiro (o fictício não olha a chave). */
const fetchComChaveInvalida: typeof fetch = async (input, init) => {
  const headers = new Headers(init?.headers);
  if ((headers.get("authorization") ?? "").includes(CHAVE_INVALIDA_DE_PROVA)) {
    return new Response(JSON.stringify(envelope(10000)), {
      status: 401,
      headers: { "content-type": "application/json" },
    });
  }
  return fetchOrig(input, init);
};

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

describe("sp13-motor: a guarda é a primeira instrução", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("sem token e sem fictício sai 2 com o motivo da guarda e fetch nunca é chamado", async () => {
    const { stdout, stderr } = saidas();
    const espiao = vi.spyOn(globalThis, "fetch");
    const r = await executar(["--perguntas", "x.yaml"], { ambiente: {} });
    expect(r.codigo).toBe(2);
    expect(r.stderr).toBe(MOTIVOS_DE_RECUSA.semToken);
    expect(stderr.join("\n")).toContain("BLOQUEADO PELO DONO");
    expect(espiao).not.toHaveBeenCalled();
    expect(textoDasSaidas(stdout, stderr, r)).not.toContain(SENTINELA_CHAVE);
  });

  it("recusa com o fictício no ar não abre conexão (pedidos continuam 0)", async () => {
    const cf = await iniciarCloudflareFicticia({ roteiro: roteiroDeEnsaio });
    try {
      const espiao = vi.spyOn(globalThis, "fetch");
      const r = await executar(
        ["--contra-ficticia", cf.baseUrl, "--confirmo-token-real", "--perguntas", "x.yaml"],
        { ambiente: { CLOUDFLARE_API_TOKEN: SENTINELA_CHAVE } },
      );
      expect(r.codigo).toBe(2);
      expect(r.stderr).toBe(MOTIVOS_DE_RECUSA.ficticiaComConfirmacao);
      expect(cf.pedidos()).toBe(0);
      expect(espiao).not.toHaveBeenCalled();
    } finally {
      await cf.parar();
    }
  });

  it("--grupo reservado sai 2 sem rede mesmo com fictício válido", async () => {
    const cf = await iniciarCloudflareFicticia({ roteiro: roteiroDeEnsaio });
    try {
      const r = await executar(
        ["--contra-ficticia", cf.baseUrl, "--grupo", "reservado", "--perguntas", "x.yaml"],
        { ambiente: {} },
      );
      expect(r.codigo).toBe(2);
      expect(r.stderr).toBe(MOTIVOS_DE_RECUSA.grupoReservado);
      expect(cf.pedidos()).toBe(0);
    } finally {
      await cf.parar();
    }
  });
});

describe("sp13-motor: contra o servidor fictício", () => {
  let cf: CloudflareFicticia;
  let pasta: string;
  let perguntas: string;
  let saida: string;

  beforeEach(async () => {
    cf = await iniciarCloudflareFicticia({ roteiro: roteiroDeEnsaio });
    pasta = mkdtempSync(path.join(tmpdir(), "sp13-"));
    perguntas = path.join(pasta, "perguntas.yaml");
    saida = path.join(pasta, "contagens");
    mkdirSync(saida);
    writeFileSync(
      perguntas,
      yamlDe([
        { id: "a-01", pergunta: SENTINELA_PERGUNTA, grupo: "aberto" },
        { id: "a-02", pergunta: `${SENTINELA_PERGUNTA}-2`, grupo: "aberto" },
        { id: "a-03", pergunta: `${SENTINELA_PERGUNTA}-3`, grupo: "aberto" },
        { id: "r-01", pergunta: SENTINELA_RESERVADA, grupo: "reservado" },
      ]),
    );
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await cf.parar();
    rmSync(pasta, { recursive: true, force: true });
  });

  async function rodar(extra: readonly string[] = []): Promise<{
    codigo: number;
    stdout: string[];
    stderr: string[];
    relatorio: unknown;
    arquivo: string | undefined;
  }> {
    const { stdout, stderr } = saidas();
    const r = await executar(
      [
        "--contra-ficticia",
        cf.baseUrl,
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
        fetch: fetchComChaveInvalida,
      },
    );
    const arquivo = r.stdout?.startsWith("arquivo=")
      ? r.stdout.slice("arquivo=".length)
      : undefined;
    return { codigo: r.codigo, stdout, stderr, relatorio: r.relatorio, arquivo };
  }

  it("token revogado (401 em toda chamada principal) invalida a medição: sai 1, sem relatório e sem neurons zero (04-38)", async () => {
    const { stdout, stderr } = saidas();
    const f401: typeof fetch = async () =>
      new Response(JSON.stringify(envelope(10000)), {
        status: 401,
        headers: { "content-type": "application/json" },
      });
    const r = await executar(
      [
        "--contra-ficticia",
        cf.baseUrl,
        "--modelo",
        MODELO,
        "--perguntas",
        perguntas,
        "--saida",
        saida,
        "--max-perguntas",
        "2",
      ],
      { ambiente: { CLOUDFLARE_API_TOKEN: SENTINELA_CHAVE }, fetch: f401 },
    );
    expect(r.codigo).toBe(1);
    expect(r.relatorio).toBeUndefined();
    expect(stderr.join("\n")).toContain("medicao-invalida");
    expect(stdout.join("\n")).not.toContain("arquivo=");
    expect(textoDasSaidas(stdout, stderr)).not.toContain(SENTINELA_PERGUNTA);
    // Controle positivo: com o fictício saudável a mesma entrada mede e sai 0.
    expect((await rodar(["--max-perguntas", "2"])).codigo).toBe(0);
  });

  it("`usage` só com total_tokens (sem entrada nem saída) invalida a medição em vez de virar zero neurons (04-38)", async () => {
    const { stderr } = saidas();
    const fIncompleto: typeof fetch = async () =>
      new Response(
        JSON.stringify({
          model: MODELO,
          choices: [
            { index: 0, message: { role: "assistant", content: "x" }, finish_reason: "stop" },
          ],
          usage: { total_tokens: 100 },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    const r = await executar(
      [
        "--contra-ficticia",
        cf.baseUrl,
        "--modelo",
        MODELO,
        "--perguntas",
        perguntas,
        "--saida",
        saida,
        "--max-perguntas",
        "2",
      ],
      { ambiente: { CLOUDFLARE_API_TOKEN: SENTINELA_CHAVE }, fetch: fIncompleto },
    );
    expect(r.codigo).toBe(1);
    expect(r.relatorio).toBeUndefined();
    expect(stderr.join("\n")).toContain("medicao-invalida");
  });

  it("o relatório traz por modelo usage, neurons, content nulo, finish_reason, latência e as duas variações", async () => {
    const r = await rodar(["--max-perguntas", "2"]);
    expect(r.codigo).toBe(0);
    expect(r.relatorio).toEqual(
      expect.objectContaining({
        modelos: expect.objectContaining({
          [MODELO]: expect.objectContaining({
            ids: ["a-01", "a-02"],
            n: 2,
            usage: expect.objectContaining({
              media: expect.objectContaining({
                entrada: expect.any(Number),
                saida: expect.any(Number),
                total: expect.any(Number),
              }),
              maximo: expect.objectContaining({
                entrada: expect.any(Number),
                saida: expect.any(Number),
                total: expect.any(Number),
              }),
            }),
            neurons: expect.objectContaining({
              mediaPelaTabela: expect.any(Number),
              maximoPelaTabela: expect.any(Number),
              razaoComUsage: expect.any(Number),
            }),
            contentNulo: expect.any(Number),
            finishReason: expect.any(Object),
            latencia: expect.objectContaining({
              mediaMs: expect.any(Number),
              maximoMs: expect.any(Number),
            }),
            enableThinking: expect.objectContaining({
              ligado: expect.objectContaining({ contentNulo: expect.any(Number) }),
              desligado: expect.objectContaining({ contentNulo: expect.any(Number) }),
            }),
            campoDoTeto: expect.objectContaining({
              max_tokens: expect.objectContaining({ http: expect.any(Number) }),
              max_completion_tokens: expect.objectContaining({ http: expect.any(Number) }),
            }),
          }),
        }),
      }),
    );
    const porModelo = (
      r.relatorio as {
        modelos: Record<
          string,
          {
            usage: { media: { total: number } };
            neurons: { mediaPelaTabela: number; razaoComUsage: number };
            finishReason: Record<string, number>;
            latencia: { mediaMs: number };
            enableThinking: { ligado: { contentNulo: number }; desligado: { contentNulo: number } };
            campoDoTeto: { max_tokens: { http: number }; max_completion_tokens: { http: number } };
          }
        >;
      }
    ).modelos;
    const modelo = porModelo[MODELO];
    if (modelo === undefined) throw new Error("modelo ausente do relatorio");
    expect(modelo.usage.media.total).toBe(17);
    expect(modelo.neurons.mediaPelaTabela).toBeGreaterThan(0);
    expect(modelo.neurons.razaoComUsage).toBeCloseTo(modelo.neurons.mediaPelaTabela / 17, 10);
    expect(modelo.finishReason.stop).toBeGreaterThanOrEqual(1);
    expect(modelo.latencia.mediaMs).toBeGreaterThanOrEqual(0);
    expect(modelo.enableThinking.ligado.contentNulo).toBeGreaterThanOrEqual(1);
    expect(modelo.enableThinking.desligado.contentNulo).toBe(0);
    expect(modelo.campoDoTeto.max_tokens.http).toBe(200);
    expect(modelo.campoDoTeto.max_completion_tokens.http).toBe(200);
  });

  it("erros provocados trazem só classe e código inteiro; embeddings trazem dimensão, norma e usage", async () => {
    const r = await rodar(["--max-perguntas", "1"]);
    expect(r.codigo).toBe(0);
    const rel = r.relatorio as {
      erros: {
        modeloInexistente: { classe: string; codigo: number | null };
        chaveInvalida: { classe: string; codigo: number | null };
      };
      embeddings: {
        dimensao: number;
        norma: number;
        usage: { entrada: number | null; total: number | null };
      };
    };
    expect(rel.erros.modeloInexistente.classe).toBe("modelo_aposentado");
    expect(rel.erros.modeloInexistente.codigo).toBe(7003);
    expect(rel.erros.chaveInvalida.classe).toBe("autenticacao");
    expect(rel.erros.chaveInvalida.codigo).toBe(10000);
    expect(rel.embeddings.dimensao).toBe(1024);
    expect(rel.embeddings.norma).toBeCloseTo(1, 5);
    expect(rel.embeddings.usage.entrada).toEqual(expect.any(Number));
    expect(rel.embeddings.usage.total).toEqual(expect.any(Number));
  });

  it("só a metade aberta, na ordem estável, cortada no teto da guarda; ids e não texto", async () => {
    const r = await rodar(["--max-perguntas", "1"]);
    expect(r.codigo).toBe(0);
    const modelo = (r.relatorio as { modelos: Record<string, { ids: string[] }> }).modelos[MODELO];
    if (modelo === undefined) throw new Error("modelo ausente do relatorio");
    expect(modelo.ids).toEqual(["a-01"]);
    expect(modelo.ids).not.toContain("r-01");
    expect(modelo.ids).not.toContain("a-02");
  });

  it("canário: pergunta, resposta, trecho, mensagem de erro e chave ausentes de qualquer saída", async () => {
    const r = await rodar(["--max-perguntas", "1"]);
    expect(r.codigo).toBe(0);
    const arquivoTexto = r.arquivo ? readFileSync(r.arquivo, "utf8") : "";
    const tudo = `${textoDasSaidas(r.stdout, r.stderr, r.relatorio)}\n${arquivoTexto}`;
    expect(tudo).not.toContain(SENTINELA_PERGUNTA);
    expect(tudo).not.toContain(SENTINELA_RESERVADA);
    expect(tudo).not.toContain(SENTINELA_RESPOSTA);
    expect(tudo).not.toContain(SENTINELA_TRECHO);
    expect(tudo).not.toContain(SENTINELA_CHAVE);
    expect(tudo).not.toContain(SENTINELA_ERRO);
    expect(tudo).not.toContain(CHAVE_DO_FICTICIO);
    expect(tudo).not.toContain(CHAVE_INVALIDA_DE_PROVA);
  });

  it("o JSON de contagens é gravado fora do produto", async () => {
    const r = await rodar(["--max-perguntas", "1"]);
    expect(r.codigo).toBe(0);
    expect(r.arquivo).toBeDefined();
    expect(r.arquivo?.startsWith(saida)).toBe(true);
    expect(r.arquivo?.includes("jesusnasfontes")).toBe(false);
    const json = JSON.parse(readFileSync(r.arquivo ?? "", "utf8")) as { modelos: unknown };
    expect(json.modelos).toBeDefined();
  });

  it("no modo fictício a chave do ambiente (sentinela) não vai ao Authorization", async () => {
    const vistas: string[] = [];
    const fetchEspiao: typeof fetch = async (input, init) => {
      vistas.push(new Headers(init?.headers).get("authorization") ?? "");
      return fetchComChaveInvalida(input, init);
    };
    saidas();
    await executar(
      [
        "--contra-ficticia",
        cf.baseUrl,
        "--modelo",
        MODELO,
        "--max-perguntas",
        "1",
        "--perguntas",
        perguntas,
        "--saida",
        saida,
      ],
      { ambiente: { CLOUDFLARE_API_TOKEN: SENTINELA_CHAVE }, fetch: fetchEspiao },
    );
    expect(vistas.length).toBeGreaterThan(0);
    for (const a of vistas) {
      expect(a).not.toContain(SENTINELA_CHAVE);
    }
  });
});

// ───────── pós-Codex (04-37b): modo REAL autorizado pelo caminho real, contra o servidor fictício ─────────

const URL_REAL = "https://provedor-real.example.test/v1";
const MODELO_B = MODELOS_CANDIDATOS[1];

function motoresDoAmbiente(): string {
  return JSON.stringify([
    {
      id: "ambiente",
      baseUrl: URL_REAL,
      modelo: MODELOS_CANDIDATOS[2],
      nomeDaVariavelDaChave: "CLOUDFLARE_API_TOKEN",
      timeoutMs: 15000,
    },
  ]);
}

describe("sp13-motor: modo real autorizado (token + --confirmo-token-real) usa a configuração validada do provedor", () => {
  let cf: CloudflareFicticia;
  let pasta: string;
  let perguntas: string;
  let saida: string;

  beforeEach(async () => {
    cf = await iniciarCloudflareFicticia({ roteiro: roteiroDeEnsaio });
    pasta = mkdtempSync(path.join(tmpdir(), "sp13r-"));
    perguntas = path.join(pasta, "perguntas.yaml");
    saida = path.join(pasta, "contagens");
    mkdirSync(saida);
    writeFileSync(
      perguntas,
      yamlDe([{ id: "a-01", pergunta: SENTINELA_PERGUNTA, grupo: "aberto" }]),
    );
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await cf.parar();
    rmSync(pasta, { recursive: true, force: true });
  });

  /** O "provedor real" é o fictício atrás de um fetch que reescreve a base: prova a URL de destino sem rede real. */
  function fetchDoProvedor(
    vistos: { url: string; auth: string; modelo: string | null }[],
  ): typeof fetch {
    return async (input, init) => {
      const url = String(input);
      let modelo: string | null = null;
      try {
        modelo = (JSON.parse(String(init?.body)) as { model?: string }).model ?? null;
      } catch {}
      vistos.push({ url, auth: new Headers(init?.headers).get("authorization") ?? "", modelo });
      return fetchOrig(url.replace(URL_REAL, cf.baseUrl), init);
    };
  }

  it("mede de ponta a ponta: URL da configuração, chave do ambiente, modelo do --modelo, embeddings na mesma base", async () => {
    saidas();
    const vistos: { url: string; auth: string; modelo: string | null }[] = [];
    const r = await executar(
      [
        "--confirmo-token-real",
        "--modelo",
        MODELO_B,
        "--max-perguntas",
        "1",
        "--perguntas",
        perguntas,
        "--saida",
        saida,
      ],
      {
        ambiente: {
          CLOUDFLARE_API_TOKEN: SENTINELA_CHAVE,
          ASSISTENTE_MOTORES: motoresDoAmbiente(),
        },
        fetch: fetchDoProvedor(vistos),
      },
    );
    expect(r.codigo).toBe(0);
    expect(vistos.length).toBeGreaterThan(0);
    for (const v of vistos) {
      expect(v.url.startsWith(URL_REAL)).toBe(true);
      expect(v.auth).toBe(`Bearer ${SENTINELA_CHAVE}`);
    }
    expect(vistos.some((v) => v.url.endsWith("/embeddings"))).toBe(true);
    expect(
      vistos.filter((v) => v.url.endsWith("/chat/completions")).every((v) => v.modelo === MODELO_B),
    ).toBe(true);
    // modo real não provoca erro de propósito (chave inválida e modelo inexistente são só do fictício)
    expect(vistos.some((v) => v.modelo === MODELO_INEXISTENTE)).toBe(false);
    expect(vistos.some((v) => v.auth.includes(CHAVE_INVALIDA_DE_PROVA))).toBe(false);
    expect(Object.keys(r.relatorio?.modelos ?? {})).toEqual([MODELO_B]);
    expect(JSON.stringify(r)).not.toContain(SENTINELA_CHAVE);
  });

  it("sem configuração do provedor sai 2 sem abrir conexão", async () => {
    const espiao = vi.fn();
    const r = await executar(
      ["--confirmo-token-real", "--perguntas", perguntas, "--saida", saida],
      { ambiente: { CLOUDFLARE_API_TOKEN: SENTINELA_CHAVE }, fetch: espiao as never },
    );
    expect(r.codigo).toBe(2);
    expect(r.stderr).toBe("RECUSADO: configuracao-do-provedor-ausente");
    expect(espiao).not.toHaveBeenCalled();
    expect(cf.pedidos()).toBe(0);
  });

  it("configuração inválida (ou com a chave de outra variável) sai 2 sem eco do valor", async () => {
    const espiao = vi.fn();
    const trocada = JSON.stringify([
      {
        id: "x",
        baseUrl: URL_REAL,
        modelo: MODELO_B,
        nomeDaVariavelDaChave: "OUTRA_VARIAVEL",
        timeoutMs: 15000,
      },
    ]);
    for (const ASSISTENTE_MOTORES of ["{nao-json", trocada, "http://127.0.0.1:1/x"]) {
      const r = await executar(
        ["--confirmo-token-real", "--perguntas", perguntas, "--saida", saida],
        {
          ambiente: { CLOUDFLARE_API_TOKEN: SENTINELA_CHAVE, ASSISTENTE_MOTORES },
          fetch: espiao as never,
        },
      );
      expect(r.codigo).toBe(2);
      expect(r.stderr).toBe("RECUSADO: configuracao-do-provedor-invalida");
    }
    expect(espiao).not.toHaveBeenCalled();
  });

  it("fictício com ASSISTENTE_MOTORES no ambiente ignora a URL e a chave do ambiente", async () => {
    saidas();
    const vistos: { url: string; auth: string; modelo: string | null }[] = [];
    const r = await executar(
      [
        "--contra-ficticia",
        cf.baseUrl,
        "--modelo",
        MODELO_B,
        "--max-perguntas",
        "1",
        "--perguntas",
        perguntas,
        "--saida",
        saida,
      ],
      {
        ambiente: {
          CLOUDFLARE_API_TOKEN: SENTINELA_CHAVE,
          ASSISTENTE_MOTORES: motoresDoAmbiente(),
        },
        fetch: async (input, init) => {
          vistos.push({
            url: String(input),
            auth: new Headers(init?.headers).get("authorization") ?? "",
            modelo: null,
          });
          return fetchComChaveInvalida(input, init);
        },
      },
    );
    expect(r.codigo).toBe(0);
    for (const v of vistos) {
      expect(v.url.startsWith(cf.baseUrl)).toBe(true);
      expect(v.auth).not.toContain(SENTINELA_CHAVE);
    }
  });
});
