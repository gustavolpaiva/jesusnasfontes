import { describe, expect, it } from "vitest";
import type { PedidoGerar, PortaDeProvedor, UsoRelatado } from "@/modules/assistente/porta";
import { criarSimulado } from "@/modules/assistente/simulado";

// Adaptador simulado EM PROCESSO (plano 03-54): comportamento programável e contador de chamadas para
// os testes do livro de cota (03-57), do disjuntor e do roteador (03-59). Nunca toca a rede.

const USO: UsoRelatado = { entrada: 10, saida: 4, total: 14, origem: "provedor" };

function pedido(): PedidoGerar {
  return {
    mensagens: [{ papel: "user", conteudo: "Quem foi Davi?" }],
    maxTokens: 64,
    temperatura: 0.1,
    sinal: new AbortController().signal,
  };
}

describe("criarSimulado", () => {
  it("implementa PortaDeProvedor: id e gerar", () => {
    const porta: PortaDeProvedor = criarSimulado({ id: "sim", respostas: [] });
    expect(porta.id).toBe("sim");
    expect(typeof porta.gerar).toBe("function");
  });

  it("consome as respostas em ordem: a primeira chamada recebe a primeira", async () => {
    const simulado = criarSimulado({
      id: "sim",
      respostas: [
        { ok: true, texto: "primeira resposta", uso: USO },
        { ok: true, texto: "segunda resposta", uso: USO },
      ],
    });
    const primeira = await simulado.gerar(pedido());
    const segunda = await simulado.gerar(pedido());
    expect(primeira).toEqual({
      ok: true,
      valor: { texto: "primeira resposta", fim: "stop", uso: USO, modelo: "sim" },
    });
    expect(segunda).toEqual({
      ok: true,
      valor: { texto: "segunda resposta", fim: "stop", uso: USO, modelo: "sim" },
    });
  });

  it("erro programado devolve a classe (e os opcionais http e retryAposMs)", async () => {
    const simulado = criarSimulado({
      id: "sim",
      respostas: [
        { ok: false, classe: "limite_de_taxa", http: 429, retryAposMs: 2_000 },
        { ok: false, classe: "indisponivel" },
      ],
    });
    expect(await simulado.gerar(pedido())).toEqual({
      ok: false,
      erro: { classe: "limite_de_taxa", http: 429, retryAposMs: 2_000 },
    });
    expect(await simulado.gerar(pedido())).toEqual({
      ok: false,
      erro: { classe: "indisponivel" },
    });
  });

  it("sem resposta restante devolve indisponivel (nunca inventa texto)", async () => {
    const simulado = criarSimulado({
      id: "sim",
      respostas: [{ ok: true, texto: "única", uso: USO }],
    });
    expect(await simulado.gerar(pedido())).toEqual({
      ok: true,
      valor: { texto: "única", fim: "stop", uso: USO, modelo: "sim" },
    });
    expect(await simulado.gerar(pedido())).toEqual({
      ok: false,
      erro: { classe: "indisponivel" },
    });
    expect(await simulado.gerar(pedido())).toEqual({
      ok: false,
      erro: { classe: "indisponivel" },
    });
  });

  it("chamadas conta todo gerar, inclusive o que devolveu erro e o que esgotou a fila", async () => {
    const simulado = criarSimulado({ id: "sim", respostas: [] });
    expect(simulado.chamadas()).toBe(0);
    await simulado.gerar(pedido());
    await simulado.gerar(pedido());
    expect(simulado.chamadas()).toBe(2);
  });

  it("a fila é de cada instância: dois simulados não dividem respostas nem contagem", async () => {
    const a = criarSimulado({ id: "a", respostas: [{ ok: true, texto: "de a", uso: USO }] });
    const b = criarSimulado({ id: "b", respostas: [] });
    expect(await a.gerar(pedido())).toEqual({
      ok: true,
      valor: { texto: "de a", fim: "stop", uso: USO, modelo: "a" },
    });
    expect(await b.gerar(pedido())).toEqual({ ok: false, erro: { classe: "indisponivel" } });
    expect(a.chamadas()).toBe(1);
    expect(b.chamadas()).toBe(1);
  });
});
