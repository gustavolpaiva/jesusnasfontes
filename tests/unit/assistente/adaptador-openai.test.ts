import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  baseUrlPermitida,
  type ConfiguracaoDoAdaptador,
  criarAdaptadorOpenAi,
  marcadoresSeguros,
} from "@/modules/assistente/adaptador-openai";
import { neuronsDe } from "@/modules/assistente/neurons";
import type { PedidoGerar } from "@/modules/assistente/porta";
import {
  type CloudflareFicticia,
  cenarioCapacidadeExcedida,
  cenarioContentNulo,
  cenarioLimiteDeNeurons,
  cenarioModeloAposentado,
  cenarioOkComUsage,
  cenarioPlanoPago,
  iniciarCloudflareFicticia,
  type Roteiro,
} from "../../support/cloudflare-ficticia";

// Nenhum teste faz chamada real: `fetch` injetado ou servidor HTTP em 127.0.0.1 (D-31, D-37).

// Valores montados em tempo de execução: nenhuma sequência com cara de chave no texto versionado (portão público).
const SEG_A = ["SEGREDO", "FICTICIO", "123"].join("_");
const SEG_B = ["FICTICIO", "123456"].join("_");
const SEG_C = ["SENTINELA", "chave", "FICTICIA", "9f3c1b"].join("-");
const CHAVE = "SENTINELA-chave-NAO-PODE-VAZAR-9f3c1b";
const NOME_CHAVE = "CLOUDFLARE_API_KEY_TESTE";
const BASE = "https://api.cloudflare.com/client/v4/accounts/{CLOUDFLARE_ACCOUNT_ID}/ai/v1";
const AMBIENTE = { [NOME_CHAVE]: CHAVE, CLOUDFLARE_ACCOUNT_ID: "conta123" };

const CONFIG: ConfiguracaoDoAdaptador = {
  id: "cloudflare",
  baseUrl: BASE,
  modelo: "modelo-de-teste",
  nomeDaVariavelDaChave: NOME_CHAVE,
  timeoutMs: 5_000,
};

function pedido(sobre: Partial<PedidoGerar> = {}): PedidoGerar {
  return {
    mensagens: [
      { papel: "system", conteudo: "Responda em português." },
      { papel: "user", conteudo: "Quem foi Davi?" },
    ],
    maxTokens: 256,
    temperatura: 0.2,
    sinal: new AbortController().signal,
    ...sobre,
  };
}

function resposta(corpo: unknown, init: ResponseInit = {}): Response {
  return new Response(typeof corpo === "string" ? corpo : JSON.stringify(corpo), {
    status: 200,
    headers: { "content-type": "application/json" },
    ...init,
  });
}

const CORPO_OK = {
  model: "modelo-de-teste",
  choices: [
    { index: 0, message: { role: "assistant", content: "Davi foi rei." }, finish_reason: "stop" },
  ],
  usage: { prompt_tokens: 12, completion_tokens: 5, total_tokens: 17 },
};

let saidaDeErro: string[];
beforeEach(() => {
  saidaDeErro = [];
  vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
    saidaDeErro.push(args.map(String).join(" "));
  });
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe("sucesso", () => {
  it("faz UM POST em /chat/completions com Bearer, corpo exato e sem response_format", async () => {
    const fetchFalso = vi.fn(async (..._a: Parameters<typeof fetch>) => resposta(CORPO_OK));
    const porta = criarAdaptadorOpenAi(CONFIG, { fetch: fetchFalso, ambiente: AMBIENTE });
    const r = await porta.gerar(pedido({ semente: 7 }));
    expect(fetchFalso).toHaveBeenCalledTimes(1);
    const [url, init] = fetchFalso.mock.calls[0] ?? [];
    expect(url).toBe(
      "https://api.cloudflare.com/client/v4/accounts/conta123/ai/v1/chat/completions",
    );
    expect(init?.method).toBe("POST");
    expect((init?.headers as Record<string, string> | undefined)?.authorization).toBe(
      `Bearer ${CHAVE}`,
    );
    expect(init?.redirect).toBe("error");
    const corpo = JSON.parse(String(init?.body));
    expect(corpo).toEqual({
      model: "modelo-de-teste",
      messages: [
        { role: "system", content: "Responda em português." },
        { role: "user", content: "Quem foi Davi?" },
      ],
      max_tokens: 256,
      temperature: 0.2,
      seed: 7,
      stream: false,
    });
    expect(corpo).not.toHaveProperty("response_format");
    expect(r).toEqual({
      ok: true,
      valor: {
        texto: "Davi foi rei.",
        fim: "stop",
        uso: { entrada: 12, saida: 5, total: 17, origem: "provedor", unidades: null },
        modelo: "modelo-de-teste",
      },
    });
    expect(porta.id).toBe("cloudflare");
  });

  it("sem semente o corpo não leva seed", async () => {
    const fetchFalso = vi.fn(async (..._a: Parameters<typeof fetch>) => resposta(CORPO_OK));
    await criarAdaptadorOpenAi(CONFIG, { fetch: fetchFalso, ambiente: AMBIENTE }).gerar(pedido());
    expect(JSON.parse(String(fetchFalso.mock.calls[0]?.[1]?.body))).not.toHaveProperty("seed");
  });

  it("sem usage o uso é estimado (caracteres/4), marcado e nunca do provedor", async () => {
    const { usage: _u, ...semUso } = CORPO_OK;
    const porta = criarAdaptadorOpenAi(CONFIG, {
      fetch: async () => resposta(semUso),
      ambiente: AMBIENTE,
    });
    const r = await porta.gerar(pedido());
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const entrada = Math.ceil(("Responda em português." + "Quem foi Davi?").length / 4);
    const saida = Math.ceil("Davi foi rei.".length / 4);
    expect(r.valor.uso).toEqual({ entrada, saida, total: entrada + saida, origem: "estimado" });
  });

  it("o uso do provedor traz as UNIDADES do livro (neurons) à parte dos tokens; modelo sem preço ou uso parcial: null (04-38)", async () => {
    const modelo = "@cf/zai-org/glm-4.7-flash";
    const grande = {
      ...CORPO_OK,
      usage: { prompt_tokens: 1000, completion_tokens: 100, total_tokens: 1100 },
    };
    const comPreco = criarAdaptadorOpenAi(
      { ...CONFIG, modelo },
      { fetch: async () => resposta(grande), ambiente: AMBIENTE },
    );
    const r = await comPreco.gerar(pedido());
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    // Tokens seguem tokens (a detecção de truncamento os lê); as unidades são o preço da tabela, nunca o total de tokens.
    expect(r.valor.uso.entrada).toBe(1000);
    expect(r.valor.uso.saida).toBe(100);
    expect(r.valor.uso.total).toBe(1100);
    expect(r.valor.uso.unidades).toBe(Math.max(1, neuronsDe(modelo, 1000, 100)));
    expect(r.valor.uso.unidades).not.toBe(1100);
    // Controle: o modelo de teste não está na tabela (sem preço): nada a converter, nunca o total de tokens.
    const semPreco = await criarAdaptadorOpenAi(CONFIG, {
      fetch: async () => resposta(grande),
      ambiente: AMBIENTE,
    }).gerar(pedido());
    expect(semPreco.ok && semPreco.valor.uso.unidades).toBeNull();
    // Uso parcial (só o total): também null.
    const parcial = await criarAdaptadorOpenAi(
      { ...CONFIG, modelo },
      {
        fetch: async () => resposta({ ...CORPO_OK, usage: { total_tokens: 1100 } }),
        ambiente: AMBIENTE,
      },
    ).gerar(pedido());
    expect(parcial.ok && parcial.valor.uso.unidades).toBeNull();
  });

  it("usage malformado também vira estimado", async () => {
    const porta = criarAdaptadorOpenAi(CONFIG, {
      fetch: async () => resposta({ ...CORPO_OK, usage: { prompt_tokens: "x" } }),
      ambiente: AMBIENTE,
    });
    const r = await porta.gerar(pedido());
    expect(r.ok && r.valor.uso.origem).toBe("estimado");
  });

  it("finish_reason: length e outro", async () => {
    for (const [bruto, esperado] of [
      ["length", "length"],
      ["content_filter", "outro"],
      [null, "outro"],
    ] as const) {
      const corpo = {
        ...CORPO_OK,
        choices: [{ message: { content: "x" }, finish_reason: bruto }],
      };
      const r = await criarAdaptadorOpenAi(CONFIG, {
        fetch: async () => resposta(corpo),
        ambiente: AMBIENTE,
      }).gerar(pedido());
      expect(r.ok && r.valor.fim).toBe(esperado);
    }
  });
});

describe("as oito classes de erro", () => {
  async function erroPara(resp: () => Response | Promise<Response>) {
    const fetchFalso = vi.fn(async (..._a: Parameters<typeof fetch>) => resp());
    const r = await criarAdaptadorOpenAi(CONFIG, { fetch: fetchFalso, ambiente: AMBIENTE }).gerar(
      pedido(),
    );
    expect(fetchFalso).toHaveBeenCalledTimes(1); // sem retry interno
    expect(r.ok).toBe(false);
    return r.ok ? null : r.erro;
  }

  it("401 e 403 são autenticacao", async () => {
    expect(await erroPara(() => resposta("{}", { status: 401 }))).toEqual({
      classe: "autenticacao",
      http: 401,
    });
    expect(await erroPara(() => resposta("{}", { status: 403 }))).toEqual({
      classe: "autenticacao",
      http: 403,
    });
  });

  it("429 é limite_de_taxa e lê Retry-After em segundos", async () => {
    expect(
      await erroPara(() => resposta("{}", { status: 429, headers: { "retry-after": "12" } })),
    ).toEqual({
      classe: "limite_de_taxa",
      http: 429,
      retryAposMs: 12_000,
    });
    // sem cabeçalho ou ilegível: sem retryAposMs
    expect(await erroPara(() => resposta("{}", { status: 429 }))).toEqual({
      classe: "limite_de_taxa",
      http: 429,
    });
    expect(
      await erroPara(() => resposta("{}", { status: 429, headers: { "retry-after": "amanhã" } })),
    ).toEqual({
      classe: "limite_de_taxa",
      http: 429,
    });
  });

  it("5xx é indisponivel", async () => {
    expect(await erroPara(() => resposta("{}", { status: 503 }))).toEqual({
      classe: "indisponivel",
      http: 503,
    });
    expect(await erroPara(() => resposta("{}", { status: 500 }))).toEqual({
      classe: "indisponivel",
      http: 500,
    });
  });

  it("falha de rede é indisponivel, e o erro original não vaza", async () => {
    const erro = await erroPara(() => {
      throw new TypeError(`fetch failed ${CHAVE}`);
    });
    expect(erro).toEqual({ classe: "indisponivel" });
  });

  it("timeout (AbortSignal.timeout) é timeout", async () => {
    const lento: typeof fetch = (_url, init) =>
      new Promise((_resolve, rejeita) => {
        init?.signal?.addEventListener("abort", () => rejeita(init.signal?.reason));
      });
    const porta = criarAdaptadorOpenAi(
      { ...CONFIG, timeoutMs: 30 },
      { fetch: lento, ambiente: AMBIENTE },
    );
    expect(await porta.gerar(pedido())).toEqual({ ok: false, erro: { classe: "timeout" } });
  });

  it("404 e 410 são modelo_aposentado", async () => {
    expect(await erroPara(() => resposta("{}", { status: 404 }))).toEqual({
      classe: "modelo_aposentado",
      http: 404,
    });
    expect(await erroPara(() => resposta("{}", { status: 410 }))).toEqual({
      classe: "modelo_aposentado",
      http: 410,
    });
  });

  it("400 e 422 (e demais 4xx) são pedido_invalido", async () => {
    expect(await erroPara(() => resposta("{}", { status: 400 }))).toEqual({
      classe: "pedido_invalido",
      http: 400,
    });
    expect(await erroPara(() => resposta("{}", { status: 422 }))).toEqual({
      classe: "pedido_invalido",
      http: 422,
    });
    expect(await erroPara(() => resposta("{}", { status: 413 }))).toEqual({
      classe: "pedido_invalido",
      http: 413,
    });
  });

  it("corpo sem choices[0].message.content é resposta_invalida", async () => {
    const invalidos: unknown[] = [
      {},
      { choices: [] },
      { choices: [{ message: {} }] },
      { choices: [{ message: { content: null } }] },
      { choices: [{ message: { content: 42 } }] },
      { success: false, errors: [{ code: 1 }] },
      "isto não é JSON",
      "null",
    ];
    for (const corpo of invalidos) {
      expect(await erroPara(() => resposta(corpo))).toEqual({
        classe: "resposta_invalida",
        http: 200,
      });
    }
  });

  it("cota_esgotada nunca sai do adaptador (é do livro de cota local)", async () => {
    const classes = new Set<string>();
    for (const status of [400, 401, 403, 404, 410, 422, 429, 500, 502, 503, 402, 408, 451]) {
      const e = await erroPara(() => resposta("{}", { status }));
      if (e) classes.add(e.classe);
    }
    expect(classes.has("cota_esgotada")).toBe(false);
  });
});

describe("chave e marcador: sem chamada de rede", () => {
  it("variável da chave ausente ou vazia: autenticacao sem rede", async () => {
    for (const ambiente of [
      { CLOUDFLARE_ACCOUNT_ID: "conta123" },
      { ...AMBIENTE, [NOME_CHAVE]: "" },
    ]) {
      const fetchFalso = vi.fn(async () => resposta(CORPO_OK));
      const r = await criarAdaptadorOpenAi(CONFIG, { fetch: fetchFalso, ambiente }).gerar(pedido());
      expect(r).toEqual({ ok: false, erro: { classe: "autenticacao" } });
      expect(fetchFalso).not.toHaveBeenCalled();
    }
  });

  it("chave com caractere de controle ou não ASCII: autenticacao sem rede", async () => {
    for (const chave of ["abc\r\nX-Injetado: 1", "chave com espaço", "chavé"]) {
      const fetchFalso = vi.fn(async () => resposta(CORPO_OK));
      const r = await criarAdaptadorOpenAi(CONFIG, {
        fetch: fetchFalso,
        ambiente: { ...AMBIENTE, [NOME_CHAVE]: chave },
      }).gerar(pedido());
      expect(r).toEqual({ ok: false, erro: { classe: "autenticacao" } });
      expect(fetchFalso).not.toHaveBeenCalled();
    }
  });

  it("marcador {VAR} da URL base sem variável: pedido_invalido sem rede", async () => {
    const fetchFalso = vi.fn(async () => resposta(CORPO_OK));
    const r = await criarAdaptadorOpenAi(CONFIG, {
      fetch: fetchFalso,
      ambiente: { [NOME_CHAVE]: CHAVE },
    }).gerar(pedido());
    expect(r).toEqual({ ok: false, erro: { classe: "pedido_invalido" } });
    expect(fetchFalso).not.toHaveBeenCalled();
  });

  it("valor do marcador forjado (barra, ponto e vírgula, @) é recusado sem rede", async () => {
    for (const valor of ["a/../../b", `x${"@"}evil.example`, "a?b=1", "a#b", "a b", ""]) {
      const fetchFalso = vi.fn(async () => resposta(CORPO_OK));
      const r = await criarAdaptadorOpenAi(CONFIG, {
        fetch: fetchFalso,
        ambiente: { ...AMBIENTE, CLOUDFLARE_ACCOUNT_ID: valor },
      }).gerar(pedido());
      expect(r).toEqual({ ok: false, erro: { classe: "pedido_invalido" } });
      expect(fetchFalso).not.toHaveBeenCalled();
    }
  });

  it("marcador no host ou base que não é https (fora do loopback): pedido_invalido sem rede", async () => {
    for (const baseUrl of [
      "https://{CLOUDFLARE_ACCOUNT_ID}.evil.example/v1",
      "http://api.cloudflare.com/v1",
      `https://usuario:senha${"@"}api.cloudflare.com/v1`,
      "https://api.cloudflare.com/v1?x=1",
      "ftp://api.cloudflare.com/v1",
      "nao-e-url",
    ]) {
      const fetchFalso = vi.fn(async () => resposta(CORPO_OK));
      const r = await criarAdaptadorOpenAi(
        { ...CONFIG, baseUrl },
        { fetch: fetchFalso, ambiente: AMBIENTE },
      ).gerar(pedido());
      expect(r, baseUrl).toEqual({ ok: false, erro: { classe: "pedido_invalido" } });
      expect(fetchFalso).not.toHaveBeenCalled();
    }
  });

  it("pedido malformado (papel developer, maxTokens inválido, temperatura NaN) não chega à rede", async () => {
    const fetchFalso = vi.fn(async () => resposta(CORPO_OK));
    const porta = criarAdaptadorOpenAi(CONFIG, { fetch: fetchFalso, ambiente: AMBIENTE });
    const ruins = [
      pedido({ mensagens: [{ papel: "developer" as never, conteudo: "x" }] }),
      pedido({ mensagens: [] }),
      pedido({ maxTokens: 0 }),
      pedido({ maxTokens: 1.5 }),
      pedido({ temperatura: Number.NaN }),
    ];
    for (const p of ruins) {
      expect(await porta.gerar(p)).toEqual({ ok: false, erro: { classe: "pedido_invalido" } });
    }
    expect(fetchFalso).not.toHaveBeenCalled();
  });

  it("baseUrlPermitida: https sempre; http só em loopback", () => {
    expect(baseUrlPermitida("https://api.cloudflare.com/client/v4/accounts/{ID}/ai/v1")).toBe(true);
    expect(baseUrlPermitida("http://127.0.0.1:8080/v1")).toBe(true);
    expect(baseUrlPermitida("http://localhost:8080/v1")).toBe(true);
    expect(baseUrlPermitida("http://exemplo.com/v1")).toBe(false);
    expect(baseUrlPermitida("https://{ID}.exemplo.com/v1")).toBe(false);
  });
});

describe("a chave sentinela não aparece em nenhum caminho", () => {
  it("retorno, console.error e URL em sucesso e em todas as falhas", async () => {
    const respostas: Array<() => Response | Promise<Response>> = [
      () => resposta(CORPO_OK),
      () => resposta({ error: { message: `chave ${CHAVE} inválida` } }, { status: 401 }),
      () => resposta(`eco ${CHAVE}`, { status: 429, headers: { "retry-after": "3" } }),
      () => resposta({ detail: CHAVE }, { status: 400 }),
      () => resposta(`{"choices":[{"message":{"content":5}}],"eco":"${CHAVE}"}`),
      () => resposta(`${CHAVE} não é JSON`),
      () => {
        throw new TypeError(`falha ${CHAVE}`);
      },
      () => {
        const e = new Error(`erro ${CHAVE}`);
        e.name = "AbortError";
        throw e;
      },
    ];
    const vistos: string[] = [];
    for (const fazer of respostas) {
      const r = await criarAdaptadorOpenAi(CONFIG, {
        fetch: async () => fazer(),
        ambiente: AMBIENTE,
      }).gerar(pedido());
      vistos.push(JSON.stringify(r));
    }
    // sem chave / sem rede
    vistos.push(
      JSON.stringify(
        await criarAdaptadorOpenAi(CONFIG, {
          fetch: async () => resposta(CORPO_OK),
          ambiente: {},
        }).gerar(pedido()),
      ),
    );
    expect(vistos.join("\n")).not.toContain(CHAVE);
    expect(saidaDeErro.join("\n")).not.toContain(CHAVE);
    expect(saidaDeErro.join("\n")).not.toContain("conta123");
  });

  it("o texto do Estudante não vai a console.error", async () => {
    const r = await criarAdaptadorOpenAi(CONFIG, {
      fetch: async () => {
        throw new TypeError("rede");
      },
      ambiente: AMBIENTE,
    }).gerar(pedido({ mensagens: [{ papel: "user", conteudo: "PERGUNTA-PRIVADA-DO-ESTUDANTE" }] }));
    expect(r.ok).toBe(false);
    expect(saidaDeErro.join("\n")).not.toContain("PERGUNTA-PRIVADA-DO-ESTUDANTE");
  });
});

describe("leitura preguiçosa do ambiente", () => {
  it("criar o adaptador não lê a chave; o ambiente é consultado dentro de gerar", async () => {
    const lidas: string[] = [];
    const ambiente = new Proxy({} as Record<string, string | undefined>, {
      get(_alvo, nome) {
        lidas.push(String(nome));
        return nome === NOME_CHAVE ? CHAVE : "conta123";
      },
    });
    const porta = criarAdaptadorOpenAi(CONFIG, { fetch: async () => resposta(CORPO_OK), ambiente });
    expect(lidas).toEqual([]);
    await porta.gerar(pedido());
    expect(lidas).toContain(NOME_CHAVE);
  });

  it("sem ambiente injetado, lê process.env no momento da chamada", async () => {
    const fetchFalso = vi.fn(async (..._a: Parameters<typeof fetch>) => resposta(CORPO_OK));
    const porta = criarAdaptadorOpenAi(CONFIG, { fetch: fetchFalso });
    vi.stubEnv(NOME_CHAVE, CHAVE);
    vi.stubEnv("CLOUDFLARE_ACCOUNT_ID", "conta123");
    try {
      expect((await porta.gerar(pedido())).ok).toBe(true);
    } finally {
      vi.unstubAllEnvs();
    }
    expect(await porta.gerar(pedido())).toEqual({ ok: false, erro: { classe: "autenticacao" } });
  });
});

describe("achados do Codex (rodada 2)", () => {
  it("marcador que aponta para a variável da chave ou para nome de segredo é recusado sem rede", async () => {
    const casos: Array<[string, string, Record<string, string>]> = [
      ["https://api.cloudflare.com/{TOKEN}/v1", "TOKEN", { TOKEN: "SENTINELA_FICTICIA" }],
      ["https://api.cloudflare.com/{CONTA_ID}/v1", "CONTA_ID", { CONTA_ID: "SENTINELA_FICTICIA" }],
      ["https://api.cloudflare.com/{API_KEY_ID}/v1", "OUTRA", { OUTRA: "x", API_KEY_ID: "abc" }],
      ["https://api.cloudflare.com/{CONTA}/v1", "OUTRA", { OUTRA: "x", CONTA: "abc" }],
    ];
    for (const [baseUrl, nomeChave, amb] of casos) {
      const fetchFalso = vi.fn(async () => resposta(CORPO_OK));
      const r = await criarAdaptadorOpenAi(
        { ...CONFIG, baseUrl, nomeDaVariavelDaChave: nomeChave },
        { fetch: fetchFalso, ambiente: { [nomeChave]: CHAVE, ...amb } },
      ).gerar(pedido());
      expect(r, baseUrl).toEqual({ ok: false, erro: { classe: "pedido_invalido" } });
      expect(fetchFalso).not.toHaveBeenCalled();
    }
    expect(marcadoresSeguros(BASE, NOME_CHAVE)).toBe(true);
    expect(marcadoresSeguros("https://x.com/v1", NOME_CHAVE)).toBe(true);
  });

  it("valor do marcador igual à chave (ou que a contém) é recusado sem rede", async () => {
    for (const valor of [SEG_A, `prefixo-${SEG_A}-sufixo`]) {
      const fetchFalso = vi.fn(async () => resposta(CORPO_OK));
      const r = await criarAdaptadorOpenAi(
        {
          ...CONFIG,
          baseUrl: "https://api.cloudflare.com/{ACCOUNT_ID}/v1",
          nomeDaVariavelDaChave: "CF_TOKEN",
        },
        { fetch: fetchFalso, ambiente: { CF_TOKEN: SEG_A, ACCOUNT_ID: valor } },
      ).gerar(pedido());
      expect(r, valor).toEqual({ ok: false, erro: { classe: "pedido_invalido" } });
      expect(fetchFalso).not.toHaveBeenCalled();
    }
  });

  it("marcadores adjacentes que juntam a chave na URL final são recusados sem rede", async () => {
    const fetchFalso = vi.fn(async () => resposta(CORPO_OK));
    const r = await criarAdaptadorOpenAi(
      {
        ...CONFIG,
        baseUrl: "https://api.cloudflare.com/{ACCOUNT_ID}{REGION_ID}/v1",
        nomeDaVariavelDaChave: "CF_TOKEN",
      },
      {
        fetch: fetchFalso,
        ambiente: { CF_TOKEN: SEG_B, ACCOUNT_ID: "FICTICIO_", REGION_ID: "123456" },
      },
    ).gerar(pedido());
    expect(r).toEqual({ ok: false, erro: { classe: "pedido_invalido" } });
    expect(fetchFalso).not.toHaveBeenCalled();
  });

  it("escape percentual e marcador colado a texto ou a outro marcador reprovam sem rede", async () => {
    for (const baseUrl of [
      "https://api.cloudflare.com/{ACCOUNT_ID}%31{REGION_ID}/v1",
      "https://api.cloudflare.com/%46{ACCOUNT_ID}/v1",
      "https://api.cloudflare.com/x{ACCOUNT_ID}/v1",
      "https://api.cloudflare.com/{ACCOUNT_ID}x/v1",
      "https://api.cloudflare.com/{ACCOUNT_ID}/{REGION_ID}{REGION_ID}/v1",
    ]) {
      expect(baseUrlPermitida(baseUrl), baseUrl).toBe(false);
      const fetchFalso = vi.fn(async () => resposta(CORPO_OK));
      const r = await criarAdaptadorOpenAi(
        { ...CONFIG, baseUrl, nomeDaVariavelDaChave: "CF_TOKEN" },
        {
          fetch: fetchFalso,
          ambiente: { CF_TOKEN: SEG_B, ACCOUNT_ID: "FICTICIO_", REGION_ID: "23456" },
        },
      ).gerar(pedido());
      expect(r, baseUrl).toEqual({ ok: false, erro: { classe: "pedido_invalido" } });
      expect(fetchFalso).not.toHaveBeenCalled();
    }
    expect(
      baseUrlPermitida(
        "https://api.cloudflare.com/client/v4/accounts/{CLOUDFLARE_ACCOUNT_ID}/ai/v1",
      ),
    ).toBe(true);
  });

  it("chave com `/` ou `%` é recusada; segmento `.` ou `..` na base reprova; a chave não completa o sufixo da URL", async () => {
    const chamar = async (baseUrl: string, chave: string, amb: Record<string, string>) => {
      const fetchFalso = vi.fn(async () => resposta(CORPO_OK));
      const r = await criarAdaptadorOpenAi(
        { ...CONFIG, baseUrl, nomeDaVariavelDaChave: "CF_TOKEN" },
        { fetch: fetchFalso, ambiente: { CF_TOKEN: chave, ...amb } },
      ).gerar(pedido());
      return { r, fetchFalso };
    };
    const casos: Array<[string, string, Record<string, string>, string]> = [
      [
        "https://api.cloudflare.com/{ACCOUNT_ID}/x/../{REGION_ID}",
        "FICTICIO/123456",
        { ACCOUNT_ID: "FICTICIO", REGION_ID: "123456" },
        "autenticacao",
      ],
      [
        "https://api.cloudflare.com/{ACCOUNT_ID}",
        "FICTICIO/chat/completions",
        { ACCOUNT_ID: "FICTICIO" },
        "autenticacao",
      ],
      [
        "https://api.cloudflare.com/a/./b/{ACCOUNT_ID}",
        "FICTICIO",
        { ACCOUNT_ID: "outro" },
        "pedido_invalido",
      ],
      [
        "https://api.cloudflare.com/x/../{ACCOUNT_ID}",
        "FICTICIO",
        { ACCOUNT_ID: "outro" },
        "pedido_invalido",
      ],
      [
        "https://api.cloudflare.com/{ACCOUNT_ID}/v1",
        "FICTICIO%31",
        { ACCOUNT_ID: "outro" },
        "autenticacao",
      ],
    ];
    for (const [baseUrl, chave, amb, classe] of casos) {
      const { r, fetchFalso } = await chamar(baseUrl, chave, amb);
      expect(r, baseUrl).toEqual({ ok: false, erro: { classe } });
      expect(fetchFalso).not.toHaveBeenCalled();
    }
    // chave comum ainda passa e a URL enviada é a normalizada
    const { r, fetchFalso } = await chamar(
      "https://api.cloudflare.com/c/{ACCOUNT_ID}/v1",
      "abc.DEF-123_x=",
      { ACCOUNT_ID: "conta1" },
    );
    expect(r.ok).toBe(true);
    expect(fetchFalso.mock.calls[0]).toBeDefined();
  });

  it("resposta de sucesso que ecoa a chave é descartada como resposta_invalida", async () => {
    const r = await criarAdaptadorOpenAi(CONFIG, {
      fetch: async () => resposta({ choices: [{ message: { content: `Bearer ${CHAVE}` } }] }),
      ambiente: AMBIENTE,
    }).gerar(pedido());
    expect(r).toEqual({ ok: false, erro: { classe: "resposta_invalida", http: 200 } });
    expect(JSON.stringify(r)).not.toContain(CHAVE);
    expect(saidaDeErro.join("\n")).not.toContain(CHAVE);
  });

  it("modelo igual à chave é recusado sem rede; usage numérico igual à chave é descartado", async () => {
    const fetchFalso = vi.fn(async () => resposta(CORPO_OK));
    const r1 = await criarAdaptadorOpenAi(
      { ...CONFIG, modelo: SEG_C, nomeDaVariavelDaChave: "CF_TOKEN" },
      { fetch: fetchFalso, ambiente: { ...AMBIENTE, CF_TOKEN: SEG_C } },
    ).gerar(pedido());
    expect(r1).toEqual({ ok: false, erro: { classe: "pedido_invalido" } });
    expect(fetchFalso).not.toHaveBeenCalled();
    const r2 = await criarAdaptadorOpenAi(
      { ...CONFIG, nomeDaVariavelDaChave: "CF_TOKEN" },
      {
        fetch: async () =>
          resposta({
            ...CORPO_OK,
            usage: { prompt_tokens: 123456789012345, completion_tokens: 1, total_tokens: 2 },
          }),
        ambiente: { ...AMBIENTE, CF_TOKEN: String(123456789012345) },
      },
    ).gerar(pedido());
    expect(r2).toEqual({ ok: false, erro: { classe: "resposta_invalida", http: 200 } });
  });

  it("cancelamento do chamador com motivo carregando dado privado não vai ao log", async () => {
    const controle = new AbortController();
    const lento: typeof fetch = (_url, init) =>
      new Promise((_ok, rejeita) => {
        init?.signal?.addEventListener("abort", () => rejeita(init.signal?.reason));
      });
    const andamento = criarAdaptadorOpenAi(CONFIG, { fetch: lento, ambiente: AMBIENTE }).gerar(
      pedido({ sinal: controle.signal }),
    );
    controle.abort(Object.assign(new Error("PERGUNTA_PRIVADA"), { code: "PERGUNTA_PRIVADA" }));
    const r = await andamento;
    expect(r).toEqual({ ok: false, erro: { classe: "indisponivel" } });
    expect(saidaDeErro.join("\n")).not.toContain("PERGUNTA_PRIVADA");
  });

  it("falha de rede só loga código de lista fechada; código desconhecido vira 'desconhecido'", async () => {
    for (const [code, esperado] of [
      ["ECONNREFUSED", "ECONNREFUSED"],
      ["PERGUNTA_PRIVADA", "desconhecido"],
    ] as const) {
      saidaDeErro.length = 0;
      const r = await criarAdaptadorOpenAi(CONFIG, {
        fetch: async () => {
          throw Object.assign(new TypeError("fetch failed"), { cause: { code } });
        },
        ambiente: AMBIENTE,
      }).gerar(pedido());
      expect(r).toEqual({ ok: false, erro: { classe: "indisponivel" } });
      expect(saidaDeErro.join("\n")).toContain(`"codigo":"${esperado}"`);
      if (code === "PERGUNTA_PRIVADA") expect(saidaDeErro.join("\n")).not.toContain(code);
    }
  });

  it("Retry-After em data HTTP futura vira milissegundos restantes; passada ou inválida, nada", async () => {
    const chamar = (cab: string) =>
      criarAdaptadorOpenAi(CONFIG, {
        fetch: async () => resposta("{}", { status: 429, headers: { "retry-after": cab } }),
        ambiente: AMBIENTE,
      }).gerar(pedido());
    const futura = new Date(Date.now() + 60_000).toUTCString();
    const r = await chamar(futura);
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.erro.classe).toBe("limite_de_taxa");
      expect(r.erro.retryAposMs).toBeGreaterThan(50_000);
      expect(r.erro.retryAposMs).toBeLessThanOrEqual(60_000);
    }
    for (const cab of [
      new Date(Date.now() - 60_000).toUTCString(),
      "quando puder",
      "Tue, 99 Foo 2026 25:00:00 GMT",
    ]) {
      expect(await chamar(cab)).toEqual({
        ok: false,
        erro: { classe: "limite_de_taxa", http: 429 },
      });
    }
  });
});

// ---- Plano 04-14, tarefa 1: parâmetros extras de lista fechada, `content: null` e código numérico do erro (AD-06) ----

describe("corpo do pedido: parâmetros extras de lista fechada e campo do teto (04-14)", () => {
  async function corpoEnviado(config: ConfiguracaoDoAdaptador, p: PedidoGerar = pedido()) {
    const fetchFalso = vi.fn(async (..._a: Parameters<typeof fetch>) => resposta(CORPO_OK));
    const r = await criarAdaptadorOpenAi(config, { fetch: fetchFalso, ambiente: AMBIENTE }).gerar(
      p,
    );
    expect(r.ok).toBe(true);
    return String(fetchFalso.mock.calls[0]?.[1]?.body);
  }

  it("sem a configuração nova o corpo é BYTE A BYTE o de antes", async () => {
    expect(await corpoEnviado(CONFIG)).toBe(
      '{"model":"modelo-de-teste","messages":[{"role":"system","content":"Responda em português."},{"role":"user","content":"Quem foi Davi?"}],"max_tokens":256,"temperature":0.2,"stream":false}',
    );
    expect(await corpoEnviado(CONFIG, pedido({ semente: 7 }))).toBe(
      '{"model":"modelo-de-teste","messages":[{"role":"system","content":"Responda em português."},{"role":"user","content":"Quem foi Davi?"}],"max_tokens":256,"temperature":0.2,"seed":7,"stream":false}',
    );
    // configuração presente mas vazia também não muda nada
    expect(await corpoEnviado({ ...CONFIG, parametrosExtras: {} })).toBe(
      await corpoEnviado(CONFIG),
    );
  });

  it("enableThinking vira chat_template_kwargs.enable_thinking (false e true)", async () => {
    for (const valor of [false, true]) {
      const corpo = JSON.parse(
        await corpoEnviado({ ...CONFIG, parametrosExtras: { enableThinking: valor } }),
      );
      expect(corpo.chat_template_kwargs).toEqual({ enable_thinking: valor });
      expect(corpo).not.toHaveProperty("options");
      expect(corpo.max_tokens).toBe(256);
    }
  });

  it("rejectIfBusy: true vira options.rejectIfBusy; false não manda nada (é o padrão do provedor)", async () => {
    const com = JSON.parse(
      await corpoEnviado({ ...CONFIG, parametrosExtras: { rejectIfBusy: true } }),
    );
    expect(com.options).toEqual({ rejectIfBusy: true });
    expect(com).not.toHaveProperty("chat_template_kwargs");
    const sem = JSON.parse(
      await corpoEnviado({ ...CONFIG, parametrosExtras: { rejectIfBusy: false } }),
    );
    expect(sem).not.toHaveProperty("options");
  });

  it("os dois juntos, e nada além da lista fechada: chave desconhecida e valor que não é booleano não saem", async () => {
    const ambos = JSON.parse(
      await corpoEnviado({
        ...CONFIG,
        parametrosExtras: { enableThinking: false, rejectIfBusy: true },
      }),
    );
    expect(Object.keys(ambos).sort()).toEqual(
      [
        "chat_template_kwargs",
        "max_tokens",
        "messages",
        "model",
        "options",
        "stream",
        "temperature",
      ].sort(),
    );
    // construído por código (sem passar por lerMotores): o adaptador também só repassa a lista fechada
    const hostil = JSON.parse(
      await corpoEnviado({
        ...CONFIG,
        parametrosExtras: {
          enableThinking: "sim",
          rejectIfBusy: 1,
          tools: [{ nome: "x" }],
          model: "outro",
        } as never,
      }),
    );
    expect(hostil).toEqual(JSON.parse(await corpoEnviado(CONFIG)));
  });

  it("campoDeMaxTokens: o teto vai no campo configurado e NÃO no outro", async () => {
    const novo = JSON.parse(
      await corpoEnviado({ ...CONFIG, campoDeMaxTokens: "max_completion_tokens" }),
    );
    expect(novo.max_completion_tokens).toBe(256);
    expect(novo).not.toHaveProperty("max_tokens");
    const antigo = JSON.parse(await corpoEnviado({ ...CONFIG, campoDeMaxTokens: "max_tokens" }));
    expect(antigo.max_tokens).toBe(256);
    expect(antigo).not.toHaveProperty("max_completion_tokens");
    // nome fora da união: cai no padrão, nunca vira campo arbitrário
    const estranho = JSON.parse(
      await corpoEnviado({ ...CONFIG, campoDeMaxTokens: "seed" as never }),
    );
    expect(estranho.max_tokens).toBe(256);
    expect(estranho).not.toHaveProperty("seed");
  });
});

describe("contra o servidor fictício da Cloudflare (04-14)", () => {
  let ficticia: CloudflareFicticia;
  beforeEach(async () => {
    ficticia = await iniciarCloudflareFicticia();
  });
  afterEach(async () => {
    await ficticia.parar();
  });

  const AMB = { [NOME_CHAVE]: CHAVE };
  const configFicticia = (
    extra: Partial<ConfiguracaoDoAdaptador> = {},
  ): ConfiguracaoDoAdaptador => ({
    ...CONFIG,
    baseUrl: ficticia.baseUrl,
    timeoutMs: 5_000,
    ...extra,
  });
  const gerarContra = (
    extra: Partial<ConfiguracaoDoAdaptador> = {},
    deps: { agora?: () => number } = {},
  ) => criarAdaptadorOpenAi(configFicticia(extra), { ambiente: AMB, ...deps }).gerar(pedido());

  const erro =
    (corpo: unknown, status: number, cabecalhos?: Record<string, string>): Roteiro =>
    () => ({
      status,
      corpo,
      ...(cabecalhos ? { cabecalhos } : {}),
    });
  const envelope = (code: unknown, message = "fictício") => ({
    success: false,
    errors: [{ code, message }],
  });

  it("os parâmetros extras e o campo do teto chegam ao provedor como configurados", async () => {
    let visto: Readonly<Record<string, unknown>> = {};
    ficticia.definirRoteiro((p) => {
      visto = p.parametros;
      return cenarioOkComUsage(p);
    });
    const r = await gerarContra({
      parametrosExtras: { enableThinking: false, rejectIfBusy: true },
      campoDeMaxTokens: "max_completion_tokens",
    });
    expect(r.ok).toBe(true);
    expect(visto.chat_template_kwargs).toEqual({ enable_thinking: false });
    expect(visto.options).toEqual({ rejectIfBusy: true });
    expect(visto.max_completion_tokens).toBe(256);
    expect(visto).not.toHaveProperty("max_tokens");
  });

  it("`content: null` (finish_reason length) é resposta_invalida e NÃO repete: um pedido só", async () => {
    ficticia.definirRoteiro(cenarioContentNulo);
    expect(await gerarContra()).toEqual({
      ok: false,
      erro: { classe: "resposta_invalida", http: 200 },
    });
    expect(ficticia.pedidos()).toBe(1);
    // com o raciocínio desligado o desfecho é o mesmo
    expect(await gerarContra({ parametrosExtras: { enableThinking: false } })).toEqual({
      ok: false,
      erro: { classe: "resposta_invalida", http: 200 },
    });
    expect(ficticia.pedidos()).toBe(2);
  });

  it("3036 (neurons do dia) é limite_de_taxa com retryAposMs até as 00:00 UTC seguintes", async () => {
    ficticia.definirRoteiro(cenarioLimiteDeNeurons);
    const casos: Array<[string, number]> = [
      ["2026-12-03T18:30:00.000Z", 5.5 * 3_600_000],
      ["2026-12-03T23:59:59.500Z", 500],
      ["2026-12-03T00:00:00.000Z", 86_400_000], // o teto é o do disjuntor: nunca passa de 24 h
      ["2026-12-31T23:00:00.000Z", 3_600_000], // virada de ano
      ["2028-02-28T12:00:00.000Z", 12 * 3_600_000], // ano bissexto: 29/02 existe
      ["2028-02-29T12:00:00.000Z", 12 * 3_600_000],
    ];
    for (const [instante, esperado] of casos) {
      const r = await gerarContra({}, { agora: () => Date.parse(instante) });
      expect(r, instante).toEqual({
        ok: false,
        erro: { classe: "limite_de_taxa", http: 429, retryAposMs: esperado },
      });
    }
  });

  it("3036 ignora o Retry-After do cabeçalho (o dia do provedor reinicia às 00:00 UTC)", async () => {
    ficticia.definirRoteiro(erro(envelope(3036), 429, { "retry-after": "5" }));
    const r = await gerarContra({}, { agora: () => Date.parse("2026-12-03T22:00:00.000Z") });
    expect(r).toEqual({
      ok: false,
      erro: { classe: "limite_de_taxa", http: 429, retryAposMs: 2 * 3_600_000 },
    });
  });

  it("3040 é limite_de_taxa transitório, SEM retryAposMs fixo (e com Retry-After, respeita o do provedor)", async () => {
    ficticia.definirRoteiro(cenarioCapacidadeExcedida);
    expect(await gerarContra()).toEqual({
      ok: false,
      erro: { classe: "limite_de_taxa", http: 429 },
    });
    ficticia.definirRoteiro(erro(envelope(3040), 429, { "retry-after": "7" }));
    expect(await gerarContra()).toEqual({
      ok: false,
      erro: { classe: "limite_de_taxa", http: 429, retryAposMs: 7_000 },
    });
  });

  it("5035 (403, exige plano pago) é modelo_aposentado, NÃO autenticacao; 5028 (410) também", async () => {
    ficticia.definirRoteiro(cenarioPlanoPago);
    expect(await gerarContra()).toEqual({
      ok: false,
      erro: { classe: "modelo_aposentado", http: 403 },
    });
    ficticia.definirRoteiro(cenarioModeloAposentado);
    expect(await gerarContra()).toEqual({
      ok: false,
      erro: { classe: "modelo_aposentado", http: 410 },
    });
    ficticia.definirRoteiro(erro(envelope(5028), 404));
    expect(await gerarContra()).toEqual({
      ok: false,
      erro: { classe: "modelo_aposentado", http: 404 },
    });
  });

  it("403 sem código, com código desconhecido ou ilegível continua autenticacao", async () => {
    const corposDe403: unknown[] = [
      {},
      "texto solto",
      { success: false },
      { success: false, errors: [] },
      envelope(9999),
      envelope("5035"), // texto, não inteiro
      envelope(5035.5),
      envelope(null),
      envelope([5035]),
      { errors: { code: 5035 } }, // forma errada: `errors` não é lista
      { errors: [5035] },
    ];
    for (const corpo of corposDe403) {
      ficticia.definirRoteiro(erro(corpo, 403));
      expect(await gerarContra(), JSON.stringify(corpo)).toEqual({
        ok: false,
        erro: { classe: "autenticacao", http: 403 },
      });
    }
  });

  it("o código só REFINA: nunca cria classe para status que já tem classe de segurança", async () => {
    const casos: Array<[number, number, string]> = [
      [401, 5035, "autenticacao"], // 5035 num 401 não vira modelo_aposentado
      [401, 3036, "autenticacao"],
      [403, 3036, "autenticacao"],
      [403, 3040, "autenticacao"],
      [429, 5035, "limite_de_taxa"], // 5035 num 429 segue 429
      [500, 3036, "indisponivel"],
      [503, 5035, "indisponivel"],
      [400, 3036, "pedido_invalido"],
      [400, 5035, "pedido_invalido"],
    ];
    for (const [status, code, classe] of casos) {
      ficticia.definirRoteiro(erro(envelope(code), status));
      const r = await gerarContra();
      expect(r, `${status}/${code}`).toEqual({ ok: false, erro: { classe, http: status } });
    }
  });

  it("corpo de erro hostil que ecoa a chave: só o inteiro é lido, e a chave não aparece em retorno nem em log", async () => {
    ficticia.definirRoteiro(
      erro(
        {
          success: false,
          errors: [{ code: 3036, message: `chave ${CHAVE}`, detail: CHAVE }],
          eco: CHAVE,
          messages: [`Bearer ${CHAVE}`],
        },
        429,
      ),
    );
    const r = await gerarContra({}, { agora: () => Date.parse("2026-12-03T20:00:00.000Z") });
    expect(r).toEqual({
      ok: false,
      erro: { classe: "limite_de_taxa", http: 429, retryAposMs: 4 * 3_600_000 },
    });
    expect(JSON.stringify(r)).not.toContain(CHAVE);
    ficticia.definirRoteiro(erro({ errors: [{ code: 5035, message: CHAVE }], eco: CHAVE }, 403));
    const r2 = await gerarContra();
    expect(r2).toEqual({ ok: false, erro: { classe: "modelo_aposentado", http: 403 } });
    expect(JSON.stringify(r2)).not.toContain(CHAVE);
    expect(saidaDeErro.join("\n")).not.toContain(CHAVE);
  });

  it("corpo de erro com mais de 4 KiB é ignorado (o código não é lido) e o resultado é o do status", async () => {
    ficticia.definirRoteiro(
      erro({ success: false, errors: [{ code: 3036, message: "x".repeat(10_000) }] }, 429),
    );
    expect(await gerarContra({}, { agora: () => Date.parse("2026-12-03T20:00:00.000Z") })).toEqual({
      ok: false,
      erro: { classe: "limite_de_taxa", http: 429 },
    });
    ficticia.definirRoteiro(
      erro({ success: false, errors: [{ code: 5035, message: "x".repeat(10_000) }] }, 403),
    );
    expect(await gerarContra()).toEqual({ ok: false, erro: { classe: "autenticacao", http: 403 } });
  });
});

describe("corpo de erro: leitura limitada e descartada (04-14, T-04-31)", () => {
  const chamar = (resp: () => Response, agora?: () => number) =>
    criarAdaptadorOpenAi(CONFIG, {
      fetch: async () => resp(),
      ambiente: AMBIENTE,
      ...(agora ? { agora } : {}),
    }).gerar(pedido());

  it("corpo que nunca termina: lê no máximo ~4 KiB, cancela o resto e devolve a classe do status", async () => {
    let puxados = 0;
    let cancelado = false;
    const corpo = new ReadableStream<Uint8Array>({
      pull(controle) {
        puxados += 1;
        controle.enqueue(new TextEncoder().encode("x".repeat(1024)));
        // finito de propósito (200 KiB): um adaptador sem o teto leria tudo e reprovaria a contagem, em vez de travar o teste
        if (puxados >= 200) controle.close();
      },
      cancel() {
        cancelado = true;
      },
    });
    const r = await chamar(() => new Response(corpo, { status: 429 }));
    expect(r).toEqual({ ok: false, erro: { classe: "limite_de_taxa", http: 429 } });
    expect(cancelado).toBe(true);
    expect(puxados).toBeLessThanOrEqual(8);
  });

  it("corpo que não é JSON, ecoa a chave ou tem `code` não inteiro: classe do status, sem vazamento", async () => {
    const corpos = [
      `eco ${CHAVE}`,
      "",
      "null",
      "[3036]",
      `{"errors":[{"code":"3036","message":"${CHAVE}"}]}`,
      `{"errors":[{"code":3036.5,"message":"${CHAVE}"}]}`,
      `{"errors":[{"code":1e999}]}`,
      `{"errors":[{"code":3036`, // JSON cortado
    ];
    for (const texto of corpos) {
      const r = await chamar(() => resposta(texto, { status: 429 }));
      expect(r, texto).toEqual({ ok: false, erro: { classe: "limite_de_taxa", http: 429 } });
      expect(JSON.stringify(r)).not.toContain(CHAVE);
    }
    expect(saidaDeErro.join("\n")).not.toContain(CHAVE);
  });

  it("falha na leitura do corpo (conexão cai no meio) mantém a classe do status", async () => {
    const corpo = new ReadableStream<Uint8Array>({
      pull(controle) {
        controle.error(new TypeError(`queda ${CHAVE}`));
      },
    });
    const r = await chamar(() => new Response(corpo, { status: 403 }));
    expect(r).toEqual({ ok: false, erro: { classe: "autenticacao", http: 403 } });
    expect(JSON.stringify(r)).not.toContain(CHAVE);
    expect(saidaDeErro.join("\n")).not.toContain(CHAVE);
  });
});

// Contrato contra servidores HTTP locais que imitam o formato (T3.1): a MESMA chamada, trocando só a configuração.
describe("contrato contra servidor HTTP local em 127.0.0.1", () => {
  const servidores: Server[] = [];
  const recebidos: { url?: string; auth?: string; corpo?: string }[] = [];

  async function subir(
    tratar: (req: IncomingMessage, res: ServerResponse) => void,
  ): Promise<string> {
    const servidor = createServer((req, res) => {
      const partes: Buffer[] = [];
      req.on("data", (p: Buffer) => partes.push(p));
      req.on("end", () => {
        recebidos.push({
          url: req.url,
          auth: req.headers.authorization,
          corpo: Buffer.concat(partes).toString("utf8"),
        });
        tratar(req, res);
      });
    });
    servidores.push(servidor);
    await new Promise<void>((ok) => servidor.listen(0, "127.0.0.1", ok));
    return `http://127.0.0.1:${(servidor.address() as AddressInfo).port}/v1`;
  }

  afterEach(async () => {
    recebidos.length = 0;
    await Promise.all(
      servidores.splice(0).map(
        (s) =>
          new Promise<void>((ok) => {
            s.closeAllConnections();
            s.close(() => ok());
          }),
      ),
    );
  });

  function json(
    res: ServerResponse,
    status: number,
    corpo: unknown,
    cab: Record<string, string> = {},
  ) {
    res.writeHead(status, { "content-type": "application/json", ...cab });
    res.end(JSON.stringify(corpo));
  }

  const ambienteLocal = { [NOME_CHAVE]: CHAVE };
  const configLocal = (baseUrl: string): ConfiguracaoDoAdaptador => ({
    ...CONFIG,
    baseUrl,
    timeoutMs: 2_000,
  });

  it("com usage, sem usage, 429 com Retry-After, 503 e 410", async () => {
    const comUso = await subir((_q, res) => json(res, 200, CORPO_OK));
    const { usage: _u, ...semUso } = CORPO_OK;
    const semUsage = await subir((_q, res) => json(res, 200, semUso));
    const limite = await subir((_q, res) => json(res, 429, { error: "x" }, { "retry-after": "2" }));
    const fora = await subir((_q, res) => json(res, 503, { error: "x" }));
    const aposentado = await subir((_q, res) => json(res, 410, { error: "x" }));

    const chamar = (base: string) =>
      criarAdaptadorOpenAi(configLocal(base), { ambiente: ambienteLocal }).gerar(pedido());

    const a = await chamar(comUso);
    expect(a.ok && a.valor.uso.origem).toBe("provedor");
    const b = await chamar(semUsage);
    expect(b.ok && b.valor.uso.origem).toBe("estimado");
    expect(await chamar(limite)).toEqual({
      ok: false,
      erro: { classe: "limite_de_taxa", http: 429, retryAposMs: 2_000 },
    });
    expect(await chamar(fora)).toEqual({ ok: false, erro: { classe: "indisponivel", http: 503 } });
    expect(await chamar(aposentado)).toEqual({
      ok: false,
      erro: { classe: "modelo_aposentado", http: 410 },
    });

    // formato de fio visto pelo servidor
    expect(recebidos[0]?.url).toBe("/v1/chat/completions");
    expect(recebidos[0]?.auth).toBe(`Bearer ${CHAVE}`);
    expect(JSON.parse(recebidos[0]?.corpo ?? "{}").stream).toBe(false);
  });

  it("servidor que nunca responde: timeout", async () => {
    const mudo = await subir(() => {
      /* nunca responde */
    });
    const r = await criarAdaptadorOpenAi(
      { ...configLocal(mudo), timeoutMs: 80 },
      { ambiente: ambienteLocal },
    ).gerar(pedido());
    expect(r).toEqual({ ok: false, erro: { classe: "timeout" } });
  });

  it("redirecionamento não é seguido (a chave não vai a outro destino)", async () => {
    const alvo = await subir((_q, res) => json(res, 200, CORPO_OK));
    const redireciona = await subir((_q, res) => {
      res.writeHead(307, { location: `${alvo}/chat/completions` });
      res.end();
    });
    const r = await criarAdaptadorOpenAi(configLocal(redireciona), {
      ambiente: ambienteLocal,
    }).gerar(pedido());
    expect(r.ok).toBe(false);
    // só o servidor que redireciona recebeu o pedido; o alvo nunca
    expect(recebidos).toHaveLength(1);
  });

  it("o sinal do chamador aborta a chamada", async () => {
    const mudo = await subir(() => {
      /* nunca responde */
    });
    const controle = new AbortController();
    const porta = criarAdaptadorOpenAi(configLocal(mudo), { ambiente: ambienteLocal });
    const andamento = porta.gerar(pedido({ sinal: controle.signal }));
    setTimeout(() => controle.abort(), 30);
    const r = await andamento;
    expect(r.ok).toBe(false);
    if (!r.ok) expect(["indisponivel", "timeout"]).toContain(r.erro.classe);
  });
});
