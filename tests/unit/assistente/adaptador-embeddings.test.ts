import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  type ConfiguracaoDeEmbeddings,
  criarAdaptadorDeEmbeddings,
} from "@/modules/assistente/adaptador-embeddings";
import { MOTIVO_EXCESSO_DE_TOKENS } from "@/modules/assistente/porta-embeddings";
import {
  type CloudflareFicticia,
  cenarioCapacidadeExcedida,
  cenarioEmbeddings1024,
  cenarioEmbeddingsDimensaoErrada,
  cenarioEmbeddingsListaVazia,
  cenarioLimiteDeNeurons,
  cenarioNuncaResponde,
  cenarioPlanoPago,
  iniciarCloudflareFicticia,
  type Roteiro,
  vetorDoTexto,
} from "../../support/cloudflare-ficticia";

// Nenhum teste faz chamada real: servidor HTTP FICTÍCIO em 127.0.0.1 (plano 04-01) ou `fetch` injetado (D-31, D-37, G10).

const CHAVE = "SENTINELA-chave-NAO-PODE-VAZAR-9f3c1b";
const NOME_CHAVE = "CLOUDFLARE_API_KEY_TESTE";
const AMB = { [NOME_CHAVE]: CHAVE };
const sinal = () => new AbortController().signal;
const norma = (v: readonly number[]) => Math.sqrt(v.reduce((soma, x) => soma + x * x, 0));

let ficticia: CloudflareFicticia;
let saidaDeErro: string[];

beforeEach(async () => {
  ficticia = await iniciarCloudflareFicticia({ roteiro: cenarioEmbeddings1024 });
  saidaDeErro = [];
  vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
    saidaDeErro.push(args.map(String).join(" "));
  });
});
afterEach(async () => {
  vi.restoreAllMocks();
  await ficticia.parar();
});

const config = (extra: Partial<ConfiguracaoDeEmbeddings> = {}): ConfiguracaoDeEmbeddings => ({
  id: "cloudflare-embeddings",
  baseUrl: ficticia.baseUrl,
  modelo: "@cf/baai/bge-m3",
  nomeDaVariavelDaChave: NOME_CHAVE,
  timeoutMs: 5_000,
  dimensao: 1024,
  ...extra,
});
const porta = (extra: Partial<ConfiguracaoDeEmbeddings> = {}, deps = {}) =>
  criarAdaptadorDeEmbeddings(config(extra), { ambiente: AMB, ...deps });

const resposta = (corpo: unknown, init: ResponseInit = {}): Response =>
  new Response(typeof corpo === "string" ? corpo : JSON.stringify(corpo), {
    status: 200,
    headers: { "content-type": "application/json" },
    ...init,
  });

const vetorQualquer = (dim: number, valor = 0.5) => Array.from({ length: dim }, () => valor);
const itens = (n: number, dim = 1024) =>
  Array.from({ length: n }, (_, i) => ({ index: i, embedding: vetorQualquer(dim, i + 1) }));
const USO = { prompt_tokens: 7, total_tokens: 7 };

// Adaptador com `fetch` injetado devolvendo UM corpo fixo, para as respostas que o fictício não monta.
async function comCorpo(
  corpo: unknown,
  textos = ["a", "b"],
  extra: Partial<ConfiguracaoDeEmbeddings> = {},
) {
  const fetchFalso = vi.fn(async (..._a: Parameters<typeof fetch>) => resposta(corpo));
  const r = await criarAdaptadorDeEmbeddings(config(extra), {
    fetch: fetchFalso,
    ambiente: AMB,
  }).embutir(textos, sinal());
  return { r, fetchFalso };
}

describe("sucesso contra o servidor fictício", () => {
  it("devolve um vetor por texto, na ordem, 1.024 finitos, norma 1, na direção do vetor do provedor", async () => {
    const textos = ["Davi foi rei.", "Salomão, seu filho.", "Terceiro texto"];
    const r = await porta().embutir(textos, sinal());
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.valor.vetores).toHaveLength(3);
    r.valor.vetores.forEach((v, i) => {
      expect(v).toHaveLength(1024);
      expect(v.every((x) => Number.isFinite(x))).toBe(true);
      expect(norma(v)).toBeCloseTo(1, 9);
      const bruto = vetorDoTexto(textos[i] ?? "");
      const n = norma(bruto);
      expect(v[0]).toBeCloseTo((bruto[0] ?? 0) / n, 12);
      expect(v[1023]).toBeCloseTo((bruto[1023] ?? 0) / n, 12);
    });
    expect(r.valor.modelo).toBe("@cf/baai/bge-m3");
    expect(ficticia.pedidos()).toBe(1);
    expect(ficticia.pedidosSemChave()).toBe(0);
  });

  it("o usage do provedor vira UsoRelatado com origem provedor", async () => {
    const textos = ["12345678", "abcd"];
    const r = await porta().embutir(textos, sinal());
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    // o fictício devolve prompt_tokens = total_tokens = soma de ceil(caracteres/4)
    expect(r.valor.uso).toEqual({ entrada: 3, saida: null, total: 3, origem: "provedor" });
  });

  it("expõe id, modelo e dimensão da configuração", () => {
    const p = porta();
    expect(p.id).toBe("cloudflare-embeddings");
    expect(p.modelo).toBe("@cf/baai/bge-m3");
    expect(p.dimensao).toBe(1024);
  });

  it("lote de 1 e de 32 textos passam, com UMA chamada cada", async () => {
    expect((await porta().embutir(["x"], sinal())).ok).toBe(true);
    const trinta = Array.from({ length: 32 }, (_, i) => `texto número ${i}`);
    const r = await porta().embutir(trinta, sinal());
    expect(r.ok && r.valor.vetores).toHaveLength(32);
    expect(ficticia.pedidos()).toBe(2);
  });

  it("o pedido leva `model`, `input` e nada além (sem truncate_inputs), em POST /embeddings com Bearer", async () => {
    const fetchFalso = vi.fn(async (..._a: Parameters<typeof fetch>) =>
      resposta({ data: itens(2), usage: USO }),
    );
    await criarAdaptadorDeEmbeddings(config(), { fetch: fetchFalso, ambiente: AMB }).embutir(
      ["primeiro", "segundo"],
      sinal(),
    );
    const [url, init] = fetchFalso.mock.calls[0] ?? [];
    expect(url).toBe(`${ficticia.baseUrl}/embeddings`);
    expect(init?.method).toBe("POST");
    expect((init?.headers as Record<string, string> | undefined)?.authorization).toBe(
      `Bearer ${CHAVE}`,
    );
    expect(init?.redirect).toBe("error");
    expect(String(init?.body)).toBe('{"model":"@cf/baai/bge-m3","input":["primeiro","segundo"]}');
    // contra o servidor: nenhum parâmetro além de model e input
    let parametros: Readonly<Record<string, unknown>> | undefined;
    ficticia.definirRoteiro((p) => {
      parametros = p.parametros;
      return cenarioEmbeddings1024(p);
    });
    await porta().embutir(["x"], sinal());
    expect(parametros).toEqual({});
  });

  it("a ordem vem de `index`, não da posição em `data`", async () => {
    const dados = itens(3, 4);
    const { r } = await comCorpo(
      { data: [dados[2], dados[0], dados[1]], usage: USO },
      ["a", "b", "c"],
      {
        dimensao: 4,
      },
    );
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    // os três vetores são todos iguais em direção (constantes): a prova da ordem é a troca de valores distintos abaixo
    const distintos = [
      { index: 1, embedding: [0, 2, 0, 0] },
      { index: 0, embedding: [3, 0, 0, 0] },
    ];
    const outro = await comCorpo({ data: distintos, usage: USO }, ["a", "b"], { dimensao: 4 });
    expect(outro.r.ok && outro.r.valor.vetores).toEqual([
      [1, 0, 0, 0],
      [0, 1, 0, 0],
    ]);
  });
});

describe("pedido inválido: sem chamada", () => {
  it("0 ou 33 textos, texto vazio ou só de espaços e o que não é texto", async () => {
    const ruins: unknown[] = [
      [],
      Array.from({ length: 33 }, (_, i) => `t${i}`),
      [""],
      ["ok", ""],
      ["   "],
      [1],
      "um texto solto",
      null,
    ];
    for (const lote of ruins) {
      expect(await porta().embutir(lote as never, sinal())).toEqual({
        ok: false,
        erro: { classe: "pedido_invalido" },
      });
    }
    expect(ficticia.pedidos()).toBe(0);
  });

  it("dimensão de configuração impossível: pedido_invalido sem rede", async () => {
    for (const dimensao of [0, -1, 1.5, Number.NaN, 5000]) {
      expect(await porta({ dimensao }).embutir(["x"], sinal())).toEqual({
        ok: false,
        erro: { classe: "pedido_invalido" },
      });
    }
    expect(ficticia.pedidos()).toBe(0);
  });
});

describe("resposta_invalida (T-04-34): dimensão, finitude, vetor nulo, contagem e índice", () => {
  const invalida = { ok: false, erro: { classe: "resposta_invalida", http: 200 } };

  it("dimensão 999 do fictício, e 1023 e 1025 por corpo montado, reprovam", async () => {
    ficticia.definirRoteiro(cenarioEmbeddingsDimensaoErrada);
    expect(await porta().embutir(["a"], sinal())).toEqual(invalida);
    for (const dim of [1023, 1025, 0]) {
      const { r } = await comCorpo({ data: itens(1, dim), usage: USO }, ["a"]);
      expect(r, String(dim)).toEqual(invalida);
    }
  });

  it("um vetor de dimensão errada no meio de um lote derruba o lote inteiro", async () => {
    const dados = itens(3);
    dados[1] = { index: 1, embedding: vetorQualquer(1023) };
    expect((await comCorpo({ data: dados, usage: USO }, ["a", "b", "c"])).r).toEqual(invalida);
  });

  it("lista vazia (`data: []`) reprova", async () => {
    ficticia.definirRoteiro(cenarioEmbeddingsListaVazia);
    expect(await porta().embutir(["a"], sinal())).toEqual(invalida);
  });

  it("`data` com tamanho diferente do pedido (a menos ou a mais) reprova", async () => {
    expect((await comCorpo({ data: itens(1), usage: USO }, ["a", "b"])).r).toEqual(invalida);
    expect((await comCorpo({ data: itens(3), usage: USO }, ["a", "b"])).r).toEqual(invalida);
  });

  it("`index` repetido, fora do intervalo, ausente ou que não é inteiro reprova", async () => {
    const e = vetorQualquer(1024);
    const casos: unknown[][] = [
      [
        { index: 0, embedding: e },
        { index: 0, embedding: e },
      ],
      [
        { index: 0, embedding: e },
        { index: 2, embedding: e },
      ],
      [
        { index: -1, embedding: e },
        { index: 0, embedding: e },
      ],
      [{ index: 0, embedding: e }, { embedding: e }],
      [
        { index: 0, embedding: e },
        { index: 1.5, embedding: e },
      ],
      [
        { index: 0, embedding: e },
        { index: "1", embedding: e },
      ],
      [{ index: 0, embedding: e }, null],
      [{ index: 0, embedding: e }, "texto"],
    ];
    for (const data of casos) {
      expect(
        (await comCorpo({ data, usage: USO }, ["a", "b"])).r,
        JSON.stringify(data).slice(0, 80),
      ).toEqual(invalida);
    }
  });

  it("número não finito, texto, nulo ou lista dentro do vetor reprova", async () => {
    const corpoBruto = (elemento: string) =>
      `{"data":[{"index":0,"embedding":[${elemento},${Array(1023).fill("0.5").join(",")}]}],"usage":{"prompt_tokens":1,"total_tokens":1}}`;
    for (const elemento of ["1e999", "-1e999", '"0.5"', "null", "[0.5]", "true", "{}"]) {
      expect((await comCorpo(corpoBruto(elemento), ["a"])).r, elemento).toEqual(invalida);
    }
  });

  it("`embedding` que não é lista reprova", async () => {
    for (const embedding of [null, "abc", 5, {}, undefined]) {
      expect((await comCorpo({ data: [{ index: 0, embedding }], usage: USO }, ["a"])).r).toEqual(
        invalida,
      );
    }
  });

  it("vetor nulo (todo zero) reprova, e vetor cujo quadrado estoura também", async () => {
    expect(
      (
        await comCorpo({ data: [{ index: 0, embedding: vetorQualquer(1024, 0) }], usage: USO }, [
          "a",
        ])
      ).r,
    ).toEqual(invalida);
    const dados = itens(2);
    dados[1] = { index: 1, embedding: vetorQualquer(1024, 0) };
    expect((await comCorpo({ data: dados, usage: USO }, ["a", "b"])).r).toEqual(invalida);
    expect(
      (
        await comCorpo(
          { data: [{ index: 0, embedding: vetorQualquer(1024, 1e200) }], usage: USO },
          ["a"],
        )
      ).r,
    ).toEqual(invalida);
  });

  it("corpo que não é JSON, sem `data` ou com `data` que não é lista reprova", async () => {
    for (const corpo of [
      "isto não é JSON",
      "null",
      "{}",
      { data: null },
      { data: "x" },
      { data: {} },
    ]) {
      expect((await comCorpo(corpo, ["a"])).r, JSON.stringify(corpo)).toEqual(invalida);
    }
  });

  it("sem chamada repetida: um pedido só mesmo quando a resposta é inválida", async () => {
    ficticia.definirRoteiro(cenarioEmbeddingsDimensaoErrada);
    await porta().embutir(["a"], sinal());
    expect(ficticia.pedidos()).toBe(1);
  });
});

describe("usage: o que o provedor relata, ou estimado marcado (nunca inventa)", () => {
  it("sem usage a origem é estimado (caracteres/4 na entrada)", async () => {
    const { r } = await comCorpo({ data: itens(2) }, ["12345678", "abc"]);
    expect(r.ok && r.valor.uso).toEqual({ entrada: 3, saida: null, total: 3, origem: "estimado" });
  });

  it("usage malformado ou vazio também vira estimado", async () => {
    for (const usage of [{ prompt_tokens: "x" }, {}, null, "texto", 5, { prompt_tokens: -1 }]) {
      const { r } = await comCorpo({ data: itens(1), usage }, ["12345678"]);
      expect(r.ok && r.valor.uso.origem, JSON.stringify(usage)).toBe("estimado");
    }
  });

  it("só total_tokens: entrada nula, total do provedor", async () => {
    const { r } = await comCorpo({ data: itens(1), usage: { total_tokens: 9 } }, ["a"]);
    expect(r.ok && r.valor.uso).toEqual({
      entrada: null,
      saida: null,
      total: 9,
      origem: "provedor",
    });
  });

  it("completion_tokens do provedor, quando vier, é relatado", async () => {
    const { r } = await comCorpo(
      { data: itens(1), usage: { prompt_tokens: 4, completion_tokens: 0, total_tokens: 4 } },
      ["a"],
    );
    expect(r.ok && r.valor.uso).toEqual({ entrada: 4, saida: 0, total: 4, origem: "provedor" });
  });
});

describe("erros: os mesmos do chat (reaproveitados)", () => {
  async function erroPara(roteiro: Roteiro, deps = {}) {
    ficticia.definirRoteiro(roteiro);
    const antes = ficticia.pedidos();
    const r = await porta({}, deps).embutir(["a"], sinal());
    expect(ficticia.pedidos() - antes).toBe(1); // sem retry interno
    return r;
  }
  const com =
    (status: number, corpo: unknown = {}, cabecalhos?: Record<string, string>): Roteiro =>
    () => ({
      status,
      corpo,
      ...(cabecalhos ? { cabecalhos } : {}),
    });

  it("429 com Retry-After em segundos", async () => {
    expect(await erroPara(com(429, {}, { "retry-after": "12" }))).toEqual({
      ok: false,
      erro: { classe: "limite_de_taxa", http: 429, retryAposMs: 12_000 },
    });
  });

  it("3036 vira limite_de_taxa até as 00:00 UTC, 3040 transitório, 5035 modelo_aposentado", async () => {
    expect(
      await erroPara(cenarioLimiteDeNeurons, {
        agora: () => Date.parse("2026-12-03T21:00:00.000Z"),
      }),
    ).toEqual({
      ok: false,
      erro: { classe: "limite_de_taxa", http: 429, retryAposMs: 3 * 3_600_000 },
    });
    expect(await erroPara(cenarioCapacidadeExcedida)).toEqual({
      ok: false,
      erro: { classe: "limite_de_taxa", http: 429 },
    });
    expect(await erroPara(cenarioPlanoPago)).toEqual({
      ok: false,
      erro: { classe: "modelo_aposentado", http: 403 },
    });
  });

  it("403 e 401 sem código conhecido são autenticacao; 5xx é indisponivel; 410 modelo_aposentado; 400 pedido_invalido", async () => {
    expect(await erroPara(com(403))).toEqual({
      ok: false,
      erro: { classe: "autenticacao", http: 403 },
    });
    expect(await erroPara(com(401))).toEqual({
      ok: false,
      erro: { classe: "autenticacao", http: 401 },
    });
    expect(await erroPara(com(503))).toEqual({
      ok: false,
      erro: { classe: "indisponivel", http: 503 },
    });
    expect(await erroPara(com(410))).toEqual({
      ok: false,
      erro: { classe: "modelo_aposentado", http: 410 },
    });
    expect(await erroPara(com(400))).toEqual({
      ok: false,
      erro: { classe: "pedido_invalido", http: 400 },
    });
  });

  it("400/422 cujo corpo fala de excesso de tokens: pedido_invalido com motivo excesso_de_tokens", async () => {
    expect(
      await erroPara(
        com(400, {
          success: false,
          errors: [{ code: 4001, message: "input exceeds maximum context length of 8192 tokens" }],
        }),
      ),
    ).toEqual({
      ok: false,
      erro: { classe: "pedido_invalido", http: 400, motivo: MOTIVO_EXCESSO_DE_TOKENS },
    });
    expect(
      await erroPara(
        com(422, {
          error: { code: "context_length_exceeded", message: "too many tokens" },
        }),
      ),
    ).toEqual({
      ok: false,
      erro: { classe: "pedido_invalido", http: 422, motivo: MOTIVO_EXCESSO_DE_TOKENS },
    });
  });

  it("400 de configuracao, request too large e codigo numerico sozinho: pedido_invalido SEM motivo", async () => {
    expect(
      await erroPara(com(400, { errors: [{ code: 5007, message: "invalid model" }] })),
    ).toEqual({
      ok: false,
      erro: { classe: "pedido_invalido", http: 400 },
    });
    expect(
      await erroPara(com(400, { errors: [{ code: 3006, message: "Request too large" }] })),
    ).toEqual({
      ok: false,
      erro: { classe: "pedido_invalido", http: 400 },
    });
    expect(await erroPara(com(400, { errors: [{ code: 4001 }] }))).toEqual({
      ok: false,
      erro: { classe: "pedido_invalido", http: 400 },
    });
    expect(await erroPara(com(422, { error: { message: "malformed json" } }))).toEqual({
      ok: false,
      erro: { classe: "pedido_invalido", http: 422 },
    });
    expect(
      await erroPara(
        com(400, { errors: [{ message: "you exceeded your quota of tokens for the day" }] }),
      ),
    ).toEqual({
      ok: false,
      erro: { classe: "pedido_invalido", http: 400 },
    });
  });

  it("corpo de erro com tokens: nunca devolve nem registra a mensagem nem o texto do paragrafo", async () => {
    const canario = "CANARIO-corpo-erro-tokens-nao-sair";
    const paragrafo = "PARAGRAFO-PRIVADO-NAO-SAIR";
    ficticia.definirRoteiro(() => ({
      status: 400,
      corpo: {
        success: false,
        errors: [{ code: 4001, message: `${canario} context length exceeded` }],
      },
    }));
    const r = await porta().embutir([paragrafo], sinal());
    expect(r).toEqual({
      ok: false,
      erro: { classe: "pedido_invalido", http: 400, motivo: MOTIVO_EXCESSO_DE_TOKENS },
    });
    const visto = JSON.stringify(r) + saidaDeErro.join("\n");
    expect(visto).not.toContain(canario);
    expect(visto).not.toContain(paragrafo);
    expect(visto).not.toContain(CHAVE);
  });

  it("corpo acima de 4 KiB com palavras de tokens no fim: SEM motivo (JSON cortado nao e confiavel)", async () => {
    const r = await criarAdaptadorDeEmbeddings(config(), {
      fetch: async () =>
        new Response(`${" ".repeat(5000)}{"errors":[{"message":"too many tokens"}]}`, {
          status: 400,
          headers: { "content-type": "application/json" },
        }),
      ambiente: AMB,
    }).embutir(["a"], sinal());
    expect(r).toEqual({ ok: false, erro: { classe: "pedido_invalido", http: 400 } });
  });

  it("prazo: servidor que nunca responde é timeout", async () => {
    ficticia.definirRoteiro(cenarioNuncaResponde);
    expect(await porta({ timeoutMs: 80 }).embutir(["a"], sinal())).toEqual({
      ok: false,
      erro: { classe: "timeout" },
    });
  });

  it("o sinal do chamador cancela, sem o motivo no log", async () => {
    ficticia.definirRoteiro(cenarioNuncaResponde);
    const controle = new AbortController();
    const andamento = porta().embutir(["a"], controle.signal);
    setTimeout(
      () =>
        controle.abort(Object.assign(new Error("PERGUNTA_PRIVADA"), { code: "PERGUNTA_PRIVADA" })),
      30,
    );
    expect(await andamento).toEqual({ ok: false, erro: { classe: "indisponivel" } });
    expect(saidaDeErro.join("\n")).not.toContain("PERGUNTA_PRIVADA");
  });

  it("falha de rede é indisponivel e o erro original não vaza", async () => {
    const r = await criarAdaptadorDeEmbeddings(config(), {
      fetch: async () => {
        throw new TypeError(`fetch failed ${CHAVE}`);
      },
      ambiente: AMB,
    }).embutir(["a"], sinal());
    expect(r).toEqual({ ok: false, erro: { classe: "indisponivel" } });
    expect(saidaDeErro.join("\n")).not.toContain(CHAVE);
  });
});

describe("a chave e o endereço: as mesmas regras do chat, sem chamada de rede quando falham", () => {
  const semRede = async (
    extra: Partial<ConfiguracaoDeEmbeddings>,
    ambiente: Record<string, string | undefined>,
  ) => {
    const fetchFalso = vi.fn(async () => resposta({ data: itens(1), usage: USO }));
    const r = await criarAdaptadorDeEmbeddings(config(extra), {
      fetch: fetchFalso,
      ambiente,
    }).embutir(["a"], sinal());
    expect(fetchFalso).not.toHaveBeenCalled();
    return r;
  };

  it("variável da chave ausente, vazia ou com caractere de controle: autenticacao", async () => {
    for (const ambiente of [
      {},
      { [NOME_CHAVE]: "" },
      { [NOME_CHAVE]: "abc\r\nX-Injetado: 1" },
      { [NOME_CHAVE]: "chavé" },
    ]) {
      expect(await semRede({}, ambiente)).toEqual({ ok: false, erro: { classe: "autenticacao" } });
    }
  });

  it("marcador da URL só vale terminando em _ID, nunca a chave nem nome de segredo", async () => {
    const base = (m: string) => `https://api.cloudflare.com/client/v4/accounts/{${m}}/ai/v1`;
    for (const [marcador, nomeDaChave] of [
      ["CLOUDFLARE_API_TOKEN", "CLOUDFLARE_API_TOKEN"],
      ["CONTA_ID", "CONTA_ID"],
      ["API_KEY_ID", NOME_CHAVE],
      ["CONTA", NOME_CHAVE],
    ] as const) {
      const r = await semRede(
        { baseUrl: base(marcador), nomeDaVariavelDaChave: nomeDaChave },
        { [nomeDaChave]: CHAVE, [marcador]: "abc" },
      );
      expect(r, marcador).toEqual({ ok: false, erro: { classe: "pedido_invalido" } });
    }
  });

  it("marcador `_ID` é resolvido do ambiente por nome; valor forjado ou igual à chave é recusado", async () => {
    // resolvido: a URL certa vai ao servidor fictício (o caminho real dele tem a conta de teste, a anunciada
    // pelo próprio baseUrl desde o conserto do fictício; o ajuste é mecânico, deriva a conta em vez de fixá-la)
    const conta = /\/accounts\/([^/]+)\//.exec(ficticia.baseUrl)?.[1] ?? "";
    const base = ficticia.baseUrl.replace(conta, "{CLOUDFLARE_ACCOUNT_ID}");
    const ok = await criarAdaptadorDeEmbeddings(config({ baseUrl: base }), {
      ambiente: { ...AMB, CLOUDFLARE_ACCOUNT_ID: conta },
    }).embutir(["a"], sinal());
    expect(ok.ok).toBe(true);
    for (const valor of ["a/../../b", "a?b=1", "a b", "", CHAVE]) {
      expect(
        await semRede({ baseUrl: base }, { ...AMB, CLOUDFLARE_ACCOUNT_ID: valor }),
        valor,
      ).toEqual({ ok: false, erro: { classe: "pedido_invalido" } });
    }
    // marcador ausente
    expect(await semRede({ baseUrl: base }, AMB)).toEqual({
      ok: false,
      erro: { classe: "pedido_invalido" },
    });
  });

  it("http fora do loopback, credencial na URL, consulta e esquema estranho: pedido_invalido", async () => {
    for (const baseUrl of [
      "http://api.cloudflare.com/v1",
      `https://usuario:senha${"@"}api.cloudflare.com/v1`,
      "https://api.cloudflare.com/v1?x=1",
      "ftp://api.cloudflare.com/v1",
      "nao-e-url",
    ]) {
      expect(await semRede({ baseUrl }, AMB), baseUrl).toEqual({
        ok: false,
        erro: { classe: "pedido_invalido" },
      });
    }
  });

  it("modelo igual à chave é recusado sem rede", async () => {
    expect(await semRede({ modelo: CHAVE }, AMB)).toEqual({
      ok: false,
      erro: { classe: "pedido_invalido" },
    });
  });

  it("criar o adaptador não lê o ambiente; ele é consultado dentro de embutir", async () => {
    const lidas: string[] = [];
    const ambiente = new Proxy({} as Record<string, string | undefined>, {
      get(_alvo, nome) {
        lidas.push(String(nome));
        return nome === NOME_CHAVE ? CHAVE : undefined;
      },
    });
    const p = criarAdaptadorDeEmbeddings(config(), { ambiente });
    expect(lidas).toEqual([]);
    await p.embutir(["a"], sinal());
    expect(lidas).toContain(NOME_CHAVE);
  });
});

describe("a chave-canário não aparece em nenhum caminho (T-04-31)", () => {
  it("retorno e console.error em sucesso e em todas as falhas, inclusive corpo de erro hostil", async () => {
    const hostil =
      (status: number, corpo: unknown): Roteiro =>
      () => ({ status, corpo });
    const roteiros: Roteiro[] = [
      cenarioEmbeddings1024,
      hostil(403, { errors: [{ code: 5035, message: CHAVE }], eco: CHAVE }),
      hostil(429, { errors: [{ code: 3036, message: `Bearer ${CHAVE}` }], eco: CHAVE }),
      hostil(401, { error: { message: `chave ${CHAVE} inválida` } }),
      hostil(400, { detail: CHAVE }),
      hostil(200, { data: [{ index: 0, embedding: "x" }], eco: CHAVE }),
    ];
    const vistos: string[] = [];
    for (const roteiro of roteiros) {
      ficticia.definirRoteiro(roteiro);
      vistos.push(JSON.stringify(await porta().embutir(["a"], sinal())));
    }
    vistos.push(JSON.stringify(await porta().embutir([], sinal())));
    vistos.push(
      JSON.stringify(
        await criarAdaptadorDeEmbeddings(config(), { ambiente: {} }).embutir(["a"], sinal()),
      ),
    );
    expect(vistos.join("\n")).not.toContain(CHAVE);
    expect(saidaDeErro.join("\n")).not.toContain(CHAVE);
  });

  it("usage numérico igual à chave é descartado como resposta_invalida", async () => {
    const numerica = String(123456789012345);
    const { r } = await comCorpo(
      { data: itens(1), usage: { prompt_tokens: 123456789012345, total_tokens: 123456789012345 } },
      ["a"],
    );
    expect(r.ok).toBe(true); // sem a chave igual, o número é só um número
    const r2 = await criarAdaptadorDeEmbeddings(config(), {
      fetch: async () =>
        resposta({ data: itens(1), usage: { prompt_tokens: 123456789012345, total_tokens: 1 } }),
      ambiente: { [NOME_CHAVE]: numerica },
    }).embutir(["a"], sinal());
    expect(r2).toEqual({ ok: false, erro: { classe: "resposta_invalida", http: 200 } });
  });

  it("o texto do Estudante não vai a console.error em falha de rede", async () => {
    const r = await criarAdaptadorDeEmbeddings(config(), {
      fetch: async () => {
        throw new TypeError("rede");
      },
      ambiente: AMB,
    }).embutir(["PERGUNTA-PRIVADA-DO-ESTUDANTE"], sinal());
    expect(r.ok).toBe(false);
    expect(saidaDeErro.join("\n")).not.toContain("PERGUNTA-PRIVADA-DO-ESTUDANTE");
  });
});
