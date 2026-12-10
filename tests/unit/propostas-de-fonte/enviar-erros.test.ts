import { describe, expect, it, vi } from "vitest";
import { ErroDeBanco } from "@/db/erro-banco";
import { traduzirErroDeEnvio } from "@/modules/propostas-de-fonte/enviar";
import { vazou } from "../../support/vazamento-do-texto";

// Plano 05-09, tarefa 1 (PROP-01; AD5-01, AD5-08; T-05-27): o erro do banco vira UMA de quatro palavras, lida só de `code` e
// `constraint` (no erro e na cadeia `cause`). A tradução nunca lê `message`, `detail` nem `query`. Texto de teste genérico.

const CANARIO = "CANARIO-9f3a-texto-da-proposta";

const erro = (code: string, constraint?: string, extra: Record<string, unknown> = {}) =>
  Object.assign(new Error(CANARIO), { code, ...(constraint ? { constraint } : {}), ...extra });

describe("traduzirErroDeEnvio", () => {
  it("P0001 com limite_de_pendentes é limite", () => {
    expect(traduzirErroDeEnvio(erro("P0001", "limite_de_pendentes"))).toBe("limite");
  });

  it("P0001 com limite_por_dia (0064) é limite-do-dia, e só com o código P0001", () => {
    expect(traduzirErroDeEnvio(erro("P0001", "limite_por_dia"))).toBe("limite-do-dia");
    expect(traduzirErroDeEnvio(new ErroDeBanco("P0001", "limite_por_dia"))).toBe("limite-do-dia");
    expect(traduzirErroDeEnvio(erro("42501", "limite_por_dia"))).toBe("falha");
    expect(traduzirErroDeEnvio(erro("23514", "limite_por_dia"))).toBe("invalida");
  });

  it("23505 com proposta_de_fonte_duplicada é duplicada", () => {
    expect(traduzirErroDeEnvio(erro("23505", "proposta_de_fonte_duplicada"))).toBe("duplicada");
  });

  it("23514 é invalida, qualquer que seja a restrição", () => {
    expect(traduzirErroDeEnvio(erro("23514", "proposta_de_fonte_motivo_tamanho"))).toBe("invalida");
    expect(traduzirErroDeEnvio(erro("23514"))).toBe("invalida");
  });

  it("aceita o ErroDeBanco sanitizado da camada de banco", () => {
    expect(traduzirErroDeEnvio(new ErroDeBanco("P0001", "limite_de_pendentes"))).toBe("limite");
    expect(traduzirErroDeEnvio(new ErroDeBanco("23505", "proposta_de_fonte_duplicada"))).toBe(
      "duplicada",
    );
    expect(traduzirErroDeEnvio(new ErroDeBanco("23514"))).toBe("invalida");
  });

  it("lê a cadeia cause (erro cru do driver embrulhado), até cinco níveis", () => {
    const cru = erro("23505", "proposta_de_fonte_duplicada");
    const n1 = new Error("embrulho", { cause: cru });
    const n3 = new Error("a", { cause: new Error("b", { cause: n1 }) });
    expect(traduzirErroDeEnvio(n1)).toBe("duplicada");
    expect(traduzirErroDeEnvio(n3)).toBe("duplicada");
    // sexto nível: fora do alcance, vira falha (controle do limite da cadeia)
    let fundo: unknown = cru;
    for (let i = 0; i < 5; i++) fundo = new Error("n", { cause: fundo });
    expect(traduzirErroDeEnvio(fundo)).toBe("falha");
  });

  it("P0001 com outra restrição, ou sem restrição, é falha (não limite)", () => {
    expect(traduzirErroDeEnvio(erro("P0001", "outra_coisa"))).toBe("falha");
    expect(traduzirErroDeEnvio(erro("P0001"))).toBe("falha");
  });

  it("23505 de outra restrição (a chave primária) ou sem restrição é falha (não duplicada)", () => {
    expect(traduzirErroDeEnvio(erro("23505", "proposta_de_fonte_pk"))).toBe("falha");
    expect(traduzirErroDeEnvio(erro("23505"))).toBe("falha");
  });

  it("restrição certa com código errado é falha", () => {
    expect(traduzirErroDeEnvio(erro("23514", "limite_de_pendentes"))).toBe("invalida");
    expect(traduzirErroDeEnvio(erro("42501", "limite_de_pendentes"))).toBe("falha");
    expect(traduzirErroDeEnvio(erro("22023", "proposta_de_fonte_duplicada"))).toBe("falha");
  });

  it("qualquer outro código, erro sem código e valor que não é erro são falha", () => {
    for (const v of [
      erro("40001"),
      erro("42501"),
      new Error(CANARIO),
      undefined,
      null,
      "texto",
      42,
      {},
      { code: 23505, constraint: "proposta_de_fonte_duplicada" },
    ]) {
      expect(traduzirErroDeEnvio(v)).toBe("falha");
    }
  });

  it("não lê message, detail nem query: o canário na mensagem não muda nada e não é devolvido", () => {
    const lerMensagem = vi.fn(() => CANARIO);
    const espiao = Object.defineProperties(
      { code: "23505", constraint: "proposta_de_fonte_duplicada" },
      {
        message: { get: lerMensagem },
        detail: { get: lerMensagem },
        query: { get: lerMensagem },
        parameters: { get: lerMensagem },
      },
    );
    const r = traduzirErroDeEnvio(espiao);
    expect(r).toBe("duplicada");
    expect(lerMensagem).not.toHaveBeenCalled();
    for (const v of [
      erro("P0001", "limite_de_pendentes", { detail: CANARIO }),
      erro("23514"),
      erro("99999"),
      new Error(CANARIO),
    ]) {
      expect(vazou(String(traduzirErroDeEnvio(v)), CANARIO)).toBe(false);
    }
    expect(["limite", "duplicada", "invalida", "falha"]).toContain(r);
  });

  it("erro cuja leitura de campo lança é falha, nunca lança", () => {
    const hostil = Object.defineProperty({}, "code", {
      get() {
        throw new Error(CANARIO);
      },
    });
    expect(traduzirErroDeEnvio(hostil)).toBe("falha");
  });
});
