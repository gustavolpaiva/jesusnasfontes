import { afterEach, describe, expect, it, vi } from "vitest";
import { ErroDeBanco } from "@/db/erro-banco";
import { enviarRetorno, traduzirErroDeRetorno } from "@/modules/retornos/enviar";
import { vazou } from "../../support/vazamento-do-texto";

// Plano 06-08 (RET-02, RET-03; AD6-04, AD6-05; T-06-16): o erro do banco vira UMA de quatro palavras, lida só de `code` e `constraint`
// (no erro e na cadeia `cause`), nunca de `message`, `detail` nem `query`. Texto de teste genérico.

const CANARIO = "CANARIO-9f3a-texto-do-retorno";

const erro = (code: string, constraint?: string, extra: Record<string, unknown> = {}) =>
  Object.assign(new Error(CANARIO), { code, ...(constraint ? { constraint } : {}), ...extra });

afterEach(() => {
  vi.restoreAllMocks();
});

describe("traduzirErroDeRetorno", () => {
  it("P0001 com limite_de_pendentes é limite", () => {
    expect(traduzirErroDeRetorno(erro("P0001", "limite_de_pendentes"))).toBe("limite");
  });

  it("P0001 com limite_por_dia (0064) é limite-do-dia, e só com o código P0001", () => {
    expect(traduzirErroDeRetorno(erro("P0001", "limite_por_dia"))).toBe("limite-do-dia");
    expect(traduzirErroDeRetorno(new ErroDeBanco("P0001", "limite_por_dia"))).toBe("limite-do-dia");
    expect(traduzirErroDeRetorno(erro("42501", "limite_por_dia"))).toBe("falha");
    expect(traduzirErroDeRetorno(erro("23514", "limite_por_dia"))).toBe("invalido");
  });

  it("23505 com retorno_duplicado é repetido", () => {
    expect(traduzirErroDeRetorno(erro("23505", "retorno_duplicado"))).toBe("repetido");
  });

  it("23514 é invalido, qualquer que seja a restrição", () => {
    expect(traduzirErroDeRetorno(erro("23514", "retorno_texto_tamanho"))).toBe("invalido");
    expect(traduzirErroDeRetorno(erro("23514"))).toBe("invalido");
  });

  it("aceita o ErroDeBanco sanitizado da camada de banco", () => {
    expect(traduzirErroDeRetorno(new ErroDeBanco("P0001", "limite_de_pendentes"))).toBe("limite");
    expect(traduzirErroDeRetorno(new ErroDeBanco("23505", "retorno_duplicado"))).toBe("repetido");
    expect(traduzirErroDeRetorno(new ErroDeBanco("23514"))).toBe("invalido");
  });

  it("lê a cadeia cause até cinco níveis; o sexto nível é falha (controle)", () => {
    const cru = erro("23505", "retorno_duplicado");
    const n1 = new Error("embrulho", { cause: cru });
    const n3 = new Error("a", { cause: new Error("b", { cause: n1 }) });
    expect(traduzirErroDeRetorno(n1)).toBe("repetido");
    expect(traduzirErroDeRetorno(n3)).toBe("repetido");
    let fundo: unknown = cru;
    for (let i = 0; i < 5; i++) fundo = new Error("n", { cause: fundo });
    expect(traduzirErroDeRetorno(fundo)).toBe("falha");
  });

  it("restrição de outro nome, ou ausente, é falha (não limite nem repetido)", () => {
    expect(traduzirErroDeRetorno(erro("P0001", "outra_coisa"))).toBe("falha");
    expect(traduzirErroDeRetorno(erro("P0001"))).toBe("falha");
    expect(traduzirErroDeRetorno(erro("23505", "retorno_pk"))).toBe("falha");
    expect(traduzirErroDeRetorno(erro("23505"))).toBe("falha");
    // a restrição da Proposta não vale para o retorno
    expect(traduzirErroDeRetorno(erro("23505", "proposta_de_fonte_duplicada"))).toBe("falha");
  });

  it("restrição certa com código errado é falha", () => {
    expect(traduzirErroDeRetorno(erro("42501", "limite_de_pendentes"))).toBe("falha");
    expect(traduzirErroDeRetorno(erro("22023", "retorno_duplicado"))).toBe("falha");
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
      { code: 23505, constraint: "retorno_duplicado" },
    ]) {
      expect(traduzirErroDeRetorno(v)).toBe("falha");
    }
  });

  it("não lê message, detail nem query", () => {
    const lerMensagem = vi.fn(() => CANARIO);
    const espiao = Object.defineProperties(
      { code: "23505", constraint: "retorno_duplicado" },
      {
        message: { get: lerMensagem },
        detail: { get: lerMensagem },
        query: { get: lerMensagem },
        parameters: { get: lerMensagem },
      },
    );
    expect(traduzirErroDeRetorno(espiao)).toBe("repetido");
    expect(lerMensagem).not.toHaveBeenCalled();
  });

  it("erro cuja leitura de campo lança é falha, nunca lança", () => {
    const hostil = Object.defineProperty({}, "code", {
      get() {
        throw new Error(CANARIO);
      },
    });
    expect(traduzirErroDeRetorno(hostil)).toBe("falha");
  });
});

const corpo = (extra: Record<string, unknown> = {}) => ({
  tipo: "ajuste",
  alvo: "site",
  texto: "Texto de teste genérico.",
  ...extra,
});

const portaQueLanca = (e: unknown) =>
  (async () => {
    throw e;
  }) as never;

describe("enviarRetorno (porta trocada)", () => {
  it("inválido não chama a porta e devolve só o campo e a classe", async () => {
    const porta = vi.fn();
    const r = await enviarRetorno(
      "00000000-0000-4000-8000-000000000000",
      corpo({ texto: `${CANARIO}\u0007` }),
      { porta: porta as never },
    );
    expect(r).toEqual({ ok: false, motivo: "invalido", campo: "texto", problema: "caractere" });
    expect(porta).not.toHaveBeenCalled();
    expect(vazou(JSON.stringify(r), CANARIO)).toBe(false);
  });

  it("23514 vindo do banco vira invalido sem o texto e sem registrar", async () => {
    const console_ = vi.spyOn(console, "error").mockImplementation(() => {});
    const r = await enviarRetorno(
      "00000000-0000-4000-8000-000000000000",
      corpo({ texto: CANARIO }),
      {
        porta: portaQueLanca(erro("23514", "retorno_texto_tamanho")),
      },
    );
    expect(r).toEqual({ ok: false, motivo: "invalido", campo: "forma", problema: "forma" });
    expect(vazou(JSON.stringify([r, console_.mock.calls]), CANARIO)).toBe(false);
    expect(console_).not.toHaveBeenCalled();
  });

  it("limite e repetido vêm do nome da restrição", async () => {
    const id = "00000000-0000-4000-8000-000000000000";
    expect(
      await enviarRetorno(id, corpo(), {
        porta: portaQueLanca(erro("P0001", "limite_de_pendentes")),
      }),
    ).toEqual({ ok: false, motivo: "limite" });
    expect(
      await enviarRetorno(id, corpo(), {
        porta: portaQueLanca(erro("23505", "retorno_duplicado")),
      }),
    ).toEqual({ ok: false, motivo: "repetido" });
  });

  it("erro desconhecido vira falha e registrarErro recebe só rótulo e classe (marcador do texto ausente)", async () => {
    const console_ = vi.spyOn(console, "error").mockImplementation(() => {});
    const e = Object.assign(new Error(`${CANARIO} detalhe`), { code: "XX000", detail: CANARIO });
    const r = await enviarRetorno(
      "00000000-0000-4000-8000-000000000000",
      corpo({ texto: CANARIO, referencia: CANARIO }),
      { porta: portaQueLanca(e) },
    );
    expect(r).toEqual({ ok: false, motivo: "falha" });
    // controle positivo: o registro existiu
    expect(console_).toHaveBeenCalledTimes(1);
    expect(JSON.parse(String(console_.mock.calls[0]?.[0]))).toEqual({
      contexto: "retorno-enviar",
      codigo: "XX000",
      nome: "Error",
    });
    expect(vazou(JSON.stringify([r, console_.mock.calls]), CANARIO)).toBe(false);
  });
});
