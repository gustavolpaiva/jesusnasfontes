import { describe, expect, it } from "vitest";
import {
  criarEmbeddingsSimulado,
  DIMENSAO_DO_BGE_M3,
  loteBemFormado,
  MAXIMO_DE_TEXTOS_POR_LOTE,
  MOTIVO_EXCESSO_DE_TOKENS,
  normalizarVetor,
  sinalDeExcessoDeTokensNoErro,
} from "@/modules/assistente/porta-embeddings";

// Nenhum teste toca a rede: o simulado é puro (plano 04-14, T-04-34).

const norma = (v: readonly number[]) => Math.sqrt(v.reduce((soma, x) => soma + x * x, 0));
const sinal = () => new AbortController().signal;

describe("constantes da porta", () => {
  it("lote de no máximo 32 textos e 1.024 dimensões (bge-m3)", () => {
    expect(MAXIMO_DE_TEXTOS_POR_LOTE).toBe(32);
    expect(DIMENSAO_DO_BGE_M3).toBe(1024);
  });
});

describe("loteBemFormado", () => {
  it("1 a 32 textos não vazios passam", () => {
    expect(loteBemFormado(["a"])).toBe(true);
    expect(loteBemFormado(Array.from({ length: 32 }, (_, i) => `texto ${i}`))).toBe(true);
  });

  it("0 ou 33 textos, texto vazio ou só de espaços, e o que não é lista de textos reprovam", () => {
    expect(loteBemFormado([])).toBe(false);
    expect(loteBemFormado(Array.from({ length: 33 }, (_, i) => `texto ${i}`))).toBe(false);
    for (const ruim of [[""], ["ok", ""], ["   "], ["\n\t"], [1], [null], [undefined], [["a"]]]) {
      expect(loteBemFormado(ruim), JSON.stringify(ruim)).toBe(false);
    }
    for (const naoLista of ["texto", null, undefined, 3, { length: 1, 0: "a" }]) {
      expect(loteBemFormado(naoLista)).toBe(false);
    }
  });
});

describe("normalizarVetor", () => {
  it("devolve vetor de norma 1 na mesma direção", () => {
    const n = normalizarVetor([3, 4]);
    expect(n).not.toBeNull();
    expect(n?.[0]).toBeCloseTo(0.6, 12);
    expect(n?.[1]).toBeCloseTo(0.8, 12);
    expect(norma(n ?? [])).toBeCloseTo(1, 12);
  });

  it("vetor nulo, número não finito e vetor vazio dão null (nunca divide por zero)", () => {
    expect(normalizarVetor([0, 0, 0])).toBeNull();
    expect(normalizarVetor([])).toBeNull();
    expect(normalizarVetor([1, Number.NaN])).toBeNull();
    expect(normalizarVetor([1, Number.POSITIVE_INFINITY])).toBeNull();
    expect(normalizarVetor([1e200, 1e200])).toBeNull(); // o quadrado estoura: não se finge um vetor
  });

  it("não altera a entrada", () => {
    const entrada = [3, 4];
    normalizarVetor(entrada);
    expect(entrada).toEqual([3, 4]);
  });
});

describe("criarEmbeddingsSimulado", () => {
  it("expõe id, modelo e dimensão", () => {
    const porta = criarEmbeddingsSimulado({ id: "sim-a", dimensao: 1024 });
    expect(porta.id).toBe("sim-a");
    expect(porta.dimensao).toBe(1024);
    expect(typeof porta.modelo).toBe("string");
    expect(porta.modelo).not.toBe("");
    expect(criarEmbeddingsSimulado({ id: "x", dimensao: 8, modelo: "modelo-b" }).modelo).toBe(
      "modelo-b",
    );
  });

  it("devolve um vetor por texto, na ordem, com 1.024 números finitos e norma 1", async () => {
    const porta = criarEmbeddingsSimulado({ id: "sim", dimensao: 1024 });
    const r = await porta.embutir(["Davi foi rei.", "Salomão, seu filho.", "Outro texto"], sinal());
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.valor.vetores).toHaveLength(3);
    for (const v of r.valor.vetores) {
      expect(v).toHaveLength(1024);
      expect(v.every((x) => Number.isFinite(x))).toBe(true);
      expect(norma(v)).toBeCloseTo(1, 9);
    }
    expect(r.valor.modelo).toBe(porta.modelo);
  });

  it("é determinístico: o mesmo texto dá sempre o mesmo vetor, em portas e chamadas diferentes", async () => {
    const a = await criarEmbeddingsSimulado({ id: "a", dimensao: 1024 }).embutir(
      ["Davi foi rei.", "Outro"],
      sinal(),
    );
    const b = await criarEmbeddingsSimulado({ id: "b", dimensao: 1024 }).embutir(
      ["Davi foi rei."],
      sinal(),
    );
    const c = await criarEmbeddingsSimulado({ id: "a", dimensao: 1024 }).embutir(
      ["Outro", "Davi foi rei."],
      sinal(),
    );
    expect(a.ok && b.ok && c.ok).toBe(true);
    if (!(a.ok && b.ok && c.ok)) return;
    expect(a.valor.vetores[0]).toEqual(b.valor.vetores[0]);
    expect(a.valor.vetores[0]).toEqual(c.valor.vetores[1]);
    expect(a.valor.vetores[1]).toEqual(c.valor.vetores[0]);
  });

  it("textos diferentes dão vetores diferentes, e um texto só difere de outro por um caractere", async () => {
    const r = await criarEmbeddingsSimulado({ id: "s", dimensao: 1024 }).embutir(
      ["Davi foi rei.", "Davi foi rei", "davi foi rei."],
      sinal(),
    );
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const [a, b, c] = r.valor.vetores;
    expect(a).not.toEqual(b);
    expect(a).not.toEqual(c);
    expect(b).not.toEqual(c);
  });

  it("valor fixado: o vetor do texto não muda entre versões (a busca híbrida dos testes depende disto)", async () => {
    const r = await criarEmbeddingsSimulado({ id: "s", dimensao: 1024 }).embutir(
      ["Davi foi rei."],
      sinal(),
    );
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const v = r.valor.vetores[0] ?? [];
    expect(v[0]).toBeCloseTo(VALOR_FIXO[0], 12);
    expect(v[1]).toBeCloseTo(VALOR_FIXO[1], 12);
    expect(v[1023]).toBeCloseTo(VALOR_FIXO[2], 12);
  });

  it("respeita a dimensão configurada", async () => {
    const r = await criarEmbeddingsSimulado({ id: "s", dimensao: 12 }).embutir(["x"], sinal());
    expect(r.ok && r.valor.vetores[0]).toHaveLength(12);
    const um = await criarEmbeddingsSimulado({ id: "s", dimensao: 1 }).embutir(["x"], sinal());
    expect(um.ok && Math.abs(um.valor.vetores[0]?.[0] ?? 0)).toBeCloseTo(1, 12);
  });

  it("uso estimado (nunca se apresenta como do provedor): caracteres/4 na entrada", async () => {
    const r = await criarEmbeddingsSimulado({ id: "s", dimensao: 8 }).embutir(
      ["12345678", "123"],
      sinal(),
    );
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.valor.uso).toEqual({ entrada: 3, saida: null, total: 3, origem: "estimado" });
  });

  it("0 ou 33 textos e texto vazio são pedido_invalido; dimensão inválida também", async () => {
    const porta = criarEmbeddingsSimulado({ id: "s", dimensao: 8 });
    for (const lote of [[], Array.from({ length: 33 }, (_, i) => `t${i}`), [""], ["ok", "  "]]) {
      expect(await porta.embutir(lote, sinal())).toEqual({
        ok: false,
        erro: { classe: "pedido_invalido" },
      });
    }
    for (const dimensao of [0, -3, 1.5, Number.NaN, 5000]) {
      expect(await criarEmbeddingsSimulado({ id: "s", dimensao }).embutir(["x"], sinal())).toEqual({
        ok: false,
        erro: { classe: "pedido_invalido" },
      });
    }
  });

  it("sinal já cancelado é indisponivel, sem vetor", async () => {
    const controle = new AbortController();
    controle.abort();
    expect(
      await criarEmbeddingsSimulado({ id: "s", dimensao: 8 }).embutir(["x"], controle.signal),
    ).toEqual({ ok: false, erro: { classe: "indisponivel" } });
  });

  it("conta as chamadas (inclusive as que erraram) e nunca toca a rede", async () => {
    const porta = criarEmbeddingsSimulado({ id: "s", dimensao: 8 });
    expect(porta.chamadas()).toBe(0);
    await porta.embutir(["a"], sinal());
    await porta.embutir([], sinal());
    await porta.embutir(["b", "c"], sinal());
    expect(porta.chamadas()).toBe(3);
  });
});

describe("sinalDeExcessoDeTokensNoErro (classe estreita, envelope [ASSUMED])", () => {
  it("envelope Cloudflare com mensagem de contexto/tokens: verdadeiro", () => {
    expect(
      sinalDeExcessoDeTokensNoErro({
        success: false,
        errors: [{ code: 4001, message: "input exceeds maximum context length of 8192 tokens" }],
      }),
    ).toBe(true);
    expect(
      sinalDeExcessoDeTokensNoErro({
        errors: [{ message: "too many tokens in the input" }],
      }),
    ).toBe(true);
  });

  it("envelope OpenAI-compativel com code context_length_exceeded: verdadeiro", () => {
    expect(
      sinalDeExcessoDeTokensNoErro({
        error: { code: "context_length_exceeded", message: "x" },
      }),
    ).toBe(true);
  });

  it("400 de configuracao, request too large e codigo numerico sozinho: falso", () => {
    expect(
      sinalDeExcessoDeTokensNoErro({
        success: false,
        errors: [{ code: 5007, message: "invalid model" }],
      }),
    ).toBe(false);
    expect(
      sinalDeExcessoDeTokensNoErro({
        errors: [{ code: 3006, message: "Request too large" }],
      }),
    ).toBe(false);
    expect(sinalDeExcessoDeTokensNoErro({ errors: [{ code: 4001 }] })).toBe(false);
    expect(sinalDeExcessoDeTokensNoErro({ error: { message: "malformed request" } })).toBe(false);
    expect(
      sinalDeExcessoDeTokensNoErro({
        errors: [{ message: "you exceeded your quota of tokens for the day" }],
      }),
    ).toBe(false);
    expect(sinalDeExcessoDeTokensNoErro(null)).toBe(false);
    expect(sinalDeExcessoDeTokensNoErro("too many tokens")).toBe(false);
  });

  it("nao devolve o texto: so boolean, constante fechada", () => {
    const corpo = {
      errors: [{ message: "CANARIO-corpo-de-erro-nao-sair context length exceeded" }],
    };
    expect(sinalDeExcessoDeTokensNoErro(corpo)).toBe(true);
    expect(MOTIVO_EXCESSO_DE_TOKENS).toBe("excesso_de_tokens");
  });
});

// Calculado uma vez com a implementação e fixado aqui: a mudança do algoritmo do simulado reprova este teste de propósito.
const VALOR_FIXO: [number, number, number] = [
  -0.026159221793958697, -0.03156456404287479, 0.04669630019229461,
];
