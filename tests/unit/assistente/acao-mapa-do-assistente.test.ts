import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { EntornoDoNo } from "@/modules/mapa/consultas";

// `lerMapaDaFonte` (plano 04-13a, ASST-05; T-04-30): o Mapa ao lado da resposta lê o entorno de UMA Fonte pelo slug que a Citação traz. A
// sessão é a primeira instrução; o slug é validado por expressão FECHADA antes de qualquer consulta; o que volta é o entorno serializável
// da consulta que o Mapa já usa (`entornoDoNo`, leitura pela política do Estudante), ou `null` (slug inexistente, inválido ou falha).
// A sessão, a consulta e o registro são dublês: o que se prova é a fiação, a ordem e o que NÃO chega à consulta.

const mocks = vi.hoisted(() => ({
  exigirSessao: vi.fn(async () => ({ usuario: { id: "u1" } })),
  entornoDoNo: vi.fn(),
  registrarErro: vi.fn(),
}));

vi.mock("@/modules/identidade/sessao", () => ({ exigirSessao: mocks.exigirSessao }));
vi.mock("@/modules/mapa/consultas", () => ({ entornoDoNo: mocks.entornoDoNo }));
vi.mock("@/lib/registro", () => ({ registrarErro: mocks.registrarErro }));

import { lerMapaDaFonte } from "@/modules/assistente/acao-mapa-do-assistente";

const ENTORNO: EntornoDoNo = {
  tipo: "fonte",
  id: "guerra-dos-judeus",
  nome: "A Guerra dos Judeus",
  nomeOriginal: null,
  total: 1,
  restante: 0,
  proximo: null,
  evangelhos: [
    {
      livro: 40,
      total: 1,
      intervalos: [
        {
          inicio: 40027011,
          fim: 40027011,
          origem: "extraida",
          chave: "citacao-do-estudo",
          estadoRevisao: "nao_revisada",
          revisadaEm: null,
          situacao: "aprovada",
        } as never,
      ],
    },
  ],
};

beforeEach(() => {
  mocks.exigirSessao.mockReset().mockResolvedValue({ usuario: { id: "u1" } });
  mocks.entornoDoNo.mockReset().mockResolvedValue(ENTORNO);
  mocks.registrarErro.mockReset();
});

describe("lerMapaDaFonte", () => {
  it("exige sessão ANTES de validar ou consultar: sem sessão a falha sobe e nada é consultado", async () => {
    mocks.exigirSessao.mockRejectedValueOnce(new Error("sem-sessao"));
    await expect(lerMapaDaFonte("guerra-dos-judeus")).rejects.toThrow("sem-sessao");
    expect(mocks.entornoDoNo).not.toHaveBeenCalled();
    // até com slug inválido a sessão vem primeiro
    mocks.exigirSessao.mockRejectedValueOnce(new Error("sem-sessao"));
    await expect(lerMapaDaFonte("../x")).rejects.toThrow("sem-sessao");
  });

  it("slug válido: consulta o entorno da Fonte (tipo fixo `fonte`, primeira página) e devolve o resultado serializável", async () => {
    const r = await lerMapaDaFonte("guerra-dos-judeus");
    expect(mocks.entornoDoNo).toHaveBeenCalledTimes(1);
    expect(mocks.entornoDoNo).toHaveBeenCalledWith({
      tipo: "fonte",
      id: "guerra-dos-judeus",
      ate: 0,
    });
    expect(r).toEqual(ENTORNO);
    expect(JSON.parse(JSON.stringify(r))).toEqual(r);
  });

  it("slug inexistente (a consulta devolve null) devolve null", async () => {
    mocks.entornoDoNo.mockResolvedValueOnce(null);
    expect(await lerMapaDaFonte("nao-existe")).toBeNull();
    expect(mocks.entornoDoNo).toHaveBeenCalledTimes(1);
  });

  it("aceita os limites da expressão fechada (1 e 80 caracteres, dígitos e hífen)", async () => {
    for (const slug of ["a", "0", "a-b-1", "x".repeat(80), "-"]) {
      mocks.entornoDoNo.mockClear();
      await lerMapaDaFonte(slug);
      expect(mocks.entornoDoNo, slug).toHaveBeenCalledTimes(1);
    }
  });

  it("slug fora da expressão fechada devolve null SEM consultar (T-04-30)", async () => {
    const ruins: unknown[] = [
      "",
      "x".repeat(81),
      "Guerra",
      "a_b",
      "a b",
      "a.b",
      "../x",
      "a/b",
      "a%2fb",
      "a\n",
      "a\nb",
      "\na",
      "ação",
      "a;b",
      "a'--",
      "%",
      "a\u0000",
      null,
      undefined,
      42,
      {},
      ["a"],
    ];
    for (const slug of ruins) {
      expect(await lerMapaDaFonte(slug as string), String(slug)).toBeNull();
    }
    expect(mocks.entornoDoNo).not.toHaveBeenCalled();
  });

  it("falha da consulta devolve null e registra só o contexto e a classe, nunca a mensagem (canário no erro)", async () => {
    const canario = "canario-do-erro-zq9";
    mocks.entornoDoNo.mockRejectedValueOnce(new Error(canario));
    expect(await lerMapaDaFonte("guerra-dos-judeus")).toBeNull();
    expect(mocks.registrarErro).toHaveBeenCalledTimes(1);
    expect(mocks.registrarErro.mock.calls[0]?.[0]).toBe("assistente-mapa-da-fonte");
  });

  it("a fonte do arquivo: `use server` na primeira instrução, uma só função exportada, expressão fechada ancorada", () => {
    const fonte = readFileSync(
      join(
        __dirname,
        "..",
        "..",
        "..",
        "src",
        "modules",
        "assistente",
        "acao-mapa-do-assistente.ts",
      ),
      "utf8",
    );
    expect(fonte.trimStart().startsWith('"use server"')).toBe(true);
    expect([...fonte.matchAll(/^export\s+/gm)].length).toBe(1);
    expect(fonte).toContain("export async function lerMapaDaFonte");
    expect(fonte).toContain("/^[a-z0-9-]{1,80}$/");
    // a sessão vem antes de qualquer outra instrução da função
    const corpo = fonte.slice(fonte.indexOf("export async function lerMapaDaFonte"));
    expect(corpo.indexOf("exigirSessao()")).toBeGreaterThan(-1);
    expect(corpo.indexOf("exigirSessao()")).toBeLessThan(corpo.indexOf("entornoDoNo("));
  });
});
