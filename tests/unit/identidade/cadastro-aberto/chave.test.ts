import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { cadastroAberto } from "@/modules/identidade/cadastro-aberto/chave";

// Plano 06-27 (ABRE-01; AD6-09; T-06-48): a leitura da chave falha FECHADA na aplicação. Só `rows = [{ v: true }]` abre.

const leitorDe = (rows: unknown) => () => ({
  execute: async () => ({ rows }) as { rows: unknown[] },
});
const leitorQueLanca = (erro: unknown) => () => ({
  execute: async () => {
    throw erro;
  },
});

afterEach(() => vi.restoreAllMocks());

describe("cadastroAberto: falha fechada", () => {
  it("controle positivo: verdadeiro só quando o banco devolve uma linha com true", async () => {
    expect(await cadastroAberto({ leitor: leitorDe([{ v: true }]) })).toBe(true);
  });

  it.each([
    ["false", [{ v: false }]],
    ["null", [{ v: null }]],
    ["nenhuma linha", []],
    ["duas linhas (a segunda verdadeira)", [{ v: false }, { v: true }]],
    ["duas linhas verdadeiras", [{ v: true }, { v: true }]],
    ["texto 't'", [{ v: "t" }]],
    ["texto 'true'", [{ v: "true" }]],
    ["número 1", [{ v: 1 }]],
    ["coluna ausente", [{}]],
    ["linha nula", [null]],
    ["rows que não é lista", { v: true }],
    ["rows ausente", undefined],
  ])("%s é FECHADO", async (_n, rows) => {
    expect(await cadastroAberto({ leitor: leitorDe(rows) })).toBe(false);
  });

  it("resultado inteiro ausente é fechado", async () => {
    expect(
      await cadastroAberto({ leitor: () => ({ execute: async () => undefined as never }) }),
    ).toBe(false);
  });

  it.each([
    ["conexão", Object.assign(new Error("ECONNREFUSED 10.0.0.1"), { code: "ECONNREFUSED" })],
    ["permissão 42501", Object.assign(new Error("permission denied"), { code: "42501" })],
    ["tempo", Object.assign(new Error("timeout"), { code: "57014" })],
    ["valor que não é Error", "texto solto"],
  ])("erro de %s é FECHADO e só o código vai ao registro", async (_n, erro) => {
    const saida = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await cadastroAberto({ leitor: leitorQueLanca(erro) })).toBe(false);
    const dito = JSON.stringify(saida.mock.calls);
    expect(saida).toHaveBeenCalledTimes(1);
    expect(dito).not.toMatch(/10\.0\.0\.1|permission denied|timeout|texto solto/);
  });

  it("o leitor que lança antes de devolver o objeto também é fechado", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const leitor = () => {
      throw new Error("sem cliente");
    };
    expect(await cadastroAberto({ leitor })).toBe(false);
  });

  it("controle negativo: uma versão com `true` no catch faria o caso 'lança' reprovar", async () => {
    // A mesma leitura, errada de propósito: prova que o caso acima mede o que diz medir.
    async function leituraErrada(leitor: ReturnType<typeof leitorQueLanca>): Promise<boolean> {
      try {
        const r = await leitor().execute();
        return (r as unknown as { rows: { v?: unknown }[] }).rows[0]?.v === true;
      } catch {
        return true;
      }
    }
    expect(await leituraErrada(leitorQueLanca(new Error("x")))).toBe(true);
    expect(await cadastroAberto({ leitor: leitorQueLanca(new Error("x")) })).toBe(false);
  });
});
