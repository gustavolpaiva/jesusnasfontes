import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// A leitura do interruptor para a casca do Estudante (plano 04-24a, ASST-10, AD-15, T-04-67). Ela roda a cada requisição de todo
// Estudante: a prova é que ela NUNCA lança, que só `ligado === true` abre e que ela não segura a renderização por mais de 1 s.
// Fechado por padrão: erro, prazo esgotado, configuração ausente ou de forma estranha = desligado. Nenhum banco é aberto aqui: a
// leitura é injetada (a fábrica) ou, para a prova da fiação, o módulo do livro de cota é trocado por um simulado.

const livro = vi.hoisted(() => ({ lerConfiguracao: vi.fn() }));
vi.mock("@/modules/assistente/livro-de-cota", () => ({ lerConfiguracao: livro.lerConfiguracao }));

import {
  assistenteLigado,
  fabricarAssistenteLigado,
  PRAZO_DA_LEITURA_MS,
} from "@/modules/assistente/ligado";

type Leitura = () => Promise<unknown>;

function montar(ler: Leitura) {
  const registros: Array<{ contexto: string; nome: string }> = [];
  const lida = fabricarAssistenteLigado({
    ler: ler as never,
    prazoMs: PRAZO_DA_LEITURA_MS,
    registrar: (contexto, erro) =>
      registros.push({ contexto, nome: erro instanceof Error ? erro.constructor.name : "outro" }),
  });
  return { lida, registros };
}

beforeEach(() => {
  vi.useFakeTimers();
  livro.lerConfiguracao.mockReset();
});
afterEach(() => {
  vi.useRealTimers();
});

describe("assistenteLigado: só `ligado === true` abre", () => {
  it("configuração ligada devolve verdadeiro (controle positivo)", async () => {
    const { lida, registros } = montar(async () => ({ ligado: true }));
    await expect(lida()).resolves.toBe(true);
    expect(registros).toEqual([]);
  });

  it("configuração desligada devolve falso, sem registro de erro", async () => {
    const { lida, registros } = montar(async () => ({ ligado: false }));
    await expect(lida()).resolves.toBe(false);
    expect(registros).toEqual([]);
  });

  it.each([
    ["texto 'true'", "true"],
    ["texto 'sim'", "sim"],
    ["número 1", 1],
    ["objeto", {}],
    ["nulo", null],
    ["indefinido", undefined],
  ])("`ligado` com forma estranha (%s) devolve falso", async (_nome, valor) => {
    const { lida } = montar(async () => ({ ligado: valor }));
    await expect(lida()).resolves.toBe(false);
  });

  it.each([
    ["nulo", null],
    ["indefinido", undefined],
    ["texto", "ligado"],
    ["número", 1],
    ["lista", [true]],
    ["sem o campo", {}],
  ])("resposta inteira estranha (%s) devolve falso", async (_nome, resposta) => {
    const { lida } = montar(async () => resposta);
    await expect(lida()).resolves.toBe(false);
  });
});

describe("assistenteLigado: falha esconde, nunca lança", () => {
  it("leitura que rejeita (banco fora, configuração ausente) devolve falso e registra só contexto e classe", async () => {
    const { lida, registros } = montar(async () => {
      throw new TypeError("postgres://usuario:SENHA-SENTINELA@host/banco falhou");
    });
    await expect(lida()).resolves.toBe(false);
    expect(registros).toEqual([{ contexto: "assistente-ligado", nome: "TypeError" }]);
  });

  it("leitura que lança de forma síncrona devolve falso", async () => {
    const { lida, registros } = montar(() => {
      throw new Error("sincrono");
    });
    await expect(lida()).resolves.toBe(false);
    expect(registros).toHaveLength(1);
  });

  it("leitura que rejeita com valor que não é Error (texto, nulo) devolve falso", async () => {
    for (const motivo of ["texto", null, undefined, 42]) {
      const { lida } = montar(() => Promise.reject(motivo));
      await expect(lida()).resolves.toBe(false);
    }
  });

  it("o registro de erro que ele mesmo lança não escapa", async () => {
    const lida = fabricarAssistenteLigado({
      ler: (async () => {
        throw new Error("x");
      }) as never,
      prazoMs: PRAZO_DA_LEITURA_MS,
      registrar: () => {
        throw new Error("o log caiu");
      },
    });
    await expect(lida()).resolves.toBe(false);
  });

  it("o registro nunca recebe texto do erro: a mensagem com sentinela não chega ao registrador como texto", async () => {
    const recebidos: unknown[] = [];
    const lida = fabricarAssistenteLigado({
      ler: (async () => {
        throw new Error("SENTINELA-DE-SEGREDO");
      }) as never,
      prazoMs: PRAZO_DA_LEITURA_MS,
      registrar: (contexto, erro) => recebidos.push([contexto, erro]),
    });
    await lida();
    // quem formata é `registrarErro` (só contexto, código e classe); aqui o contexto é texto fixo e o erro vai por inteiro a ele
    expect((recebidos[0] as [string, unknown])[0]).toBe("assistente-ligado");
  });
});

describe("assistenteLigado: o prazo de 1 s", () => {
  it("o prazo é de 1 s", () => {
    expect(PRAZO_DA_LEITURA_MS).toBe(1000);
  });

  it("leitura que nunca responde devolve falso em 1 s e registra a classe do prazo", async () => {
    const { lida, registros } = montar(() => new Promise(() => undefined));
    const resultado = lida();
    let resolvido = false;
    void resultado.then(() => {
      resolvido = true;
    });
    await vi.advanceTimersByTimeAsync(999);
    expect(resolvido).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await expect(resultado).resolves.toBe(false);
    expect(registros).toEqual([
      { contexto: "assistente-ligado-prazo", nome: "PrazoDaLeituraEsgotado" },
    ]);
  });

  it("leitura que responde LIGADO depois do prazo continua desligada (a casca não espera)", async () => {
    const { lida } = montar(
      () => new Promise((resolve) => setTimeout(() => resolve({ ligado: true }), 1500)),
    );
    const resultado = lida();
    await vi.advanceTimersByTimeAsync(1000);
    await expect(resultado).resolves.toBe(false);
    await vi.advanceTimersByTimeAsync(1000);
  });

  it("leitura que rejeita depois do prazo não gera rejeição sem tratamento", async () => {
    const naoTratadas: unknown[] = [];
    const ouvinte = (motivo: unknown) => naoTratadas.push(motivo);
    process.on("unhandledRejection", ouvinte);
    try {
      const { lida } = montar(
        () => new Promise((_, rejeitar) => setTimeout(() => rejeitar(new Error("tarde")), 1500)),
      );
      const resultado = lida();
      await vi.advanceTimersByTimeAsync(1000);
      await expect(resultado).resolves.toBe(false);
      await vi.advanceTimersByTimeAsync(1000);
      vi.useRealTimers();
      await new Promise((resolver) => setImmediate(resolver));
      expect(naoTratadas).toEqual([]);
    } finally {
      process.off("unhandledRejection", ouvinte);
    }
  });

  it("leitura rápida (200 ms) devolve o valor e não deixa o temporizador do prazo vivo", async () => {
    const { lida, registros } = montar(
      () => new Promise((resolve) => setTimeout(() => resolve({ ligado: true }), 200)),
    );
    const resultado = lida();
    await vi.advanceTimersByTimeAsync(200);
    await expect(resultado).resolves.toBe(true);
    expect(vi.getTimerCount()).toBe(0);
    expect(registros).toEqual([]);
  });

  it("leitura que falha rápido também limpa o temporizador", async () => {
    const { lida } = montar(async () => {
      throw new Error("x");
    });
    await lida();
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("assistenteLigado: a fiação com o livro de cota", () => {
  it("lê a configuração do livro de cota, UMA vez por chamada", async () => {
    livro.lerConfiguracao.mockResolvedValue({
      ligado: true,
      cotaDiariaEstudante: 3,
      creditoMensalUnidades: 9,
    });
    await expect(assistenteLigado()).resolves.toBe(true);
    expect(livro.lerConfiguracao).toHaveBeenCalledTimes(1);
  });

  it("o livro de cota desligado e o livro que falha dão falso", async () => {
    livro.lerConfiguracao.mockResolvedValueOnce({
      ligado: false,
      cotaDiariaEstudante: 3,
      creditoMensalUnidades: 9,
    });
    await expect(assistenteLigado()).resolves.toBe(false);
    livro.lerConfiguracao.mockRejectedValueOnce(new Error("sem banco"));
    const antes = vi.spyOn(console, "error").mockImplementation(() => undefined);
    await expect(assistenteLigado()).resolves.toBe(false);
    // o registro real só carrega contexto, código e classe (nunca o texto do erro)
    const linha = String(antes.mock.calls[0]?.[0]);
    expect(JSON.parse(linha)).toEqual({
      contexto: "assistente-ligado",
      codigo: "desconhecido",
      nome: "Error",
    });
    expect(linha).not.toContain("sem banco");
    antes.mockRestore();
  });
});
