import { beforeEach, describe, expect, it, vi } from "vitest";
import { compararEdicoes } from "@/modules/temas/comparacao";
import type { Passagem, VersiculoLido } from "@/modules/texto/passagem";

const portas = vi.hoisted(() => ({
  banco: vi.fn(async () => null),
  cache: vi.fn((fn: () => Promise<unknown>, _chave: string[], _opcoes: object) => fn),
}));
vi.mock("server-only", () => ({}));
vi.mock("@/db/com-acervo", () => ({ comAcervo: portas.banco }));
vi.mock("next/cache", () => ({ unstable_cache: portas.cache }));

import { lerNotasDosIntervalos, lerTema, lerTemaPublico } from "@/modules/temas/consultas";
import type { IdDeTemaPublico } from "@/modules/temas/publicos";

function versiculo(chave: number, conteudo: string, duvidoso = false): VersiculoLido {
  return {
    chave,
    livro: 40,
    capitulo: 5,
    numero: chave % 1000,
    conteudo,
    duvidoso,
    titulo: null,
    adicionados: [],
    notas: [],
  };
}
function passagem(versiculos: VersiculoLido[]): Passagem {
  return {
    textoId: "teste",
    edicao: "teste",
    trechos: [
      {
        inicio: 40005001,
        fim: 40007029,
        capitulos: [{ livro: 40, capitulo: 5, versiculos }],
        mesclados: [],
      },
    ],
  };
}

describe("compararEdicoes", () => {
  it("ignora diferenças apenas de espaços e preserva o texto original nas linhas diferentes", () => {
    expect(
      compararEdicoes(
        passagem([versiculo(40005003, "  texto\n igual  "), versiculo(40005004, "Texto A. ")]),
        passagem([versiculo(40005003, "texto igual"), versiculo(40005004, "Texto B.")]),
      ),
    ).toEqual([
      { chave: 40005004, exibida: "Texto A. ", recebida: "Texto B.", duvidosoNaExibida: false },
    ]);
  });
  it("inclui mudança apenas de duvidoso nas duas direções", () => {
    expect(
      compararEdicoes(
        passagem([versiculo(40005003, "igual", true), versiculo(40005004, "igual")]),
        passagem([versiculo(40005003, "igual"), versiculo(40005004, "igual", true)]),
      ).map((l) => [l.chave, l.duvidosoNaExibida]),
    ).toEqual([
      [40005003, true],
      [40005004, false],
    ]);
  });
  it("alinha por chave, ordena, deduplica trechos sobrepostos e inclui omissões de qualquer edição", () => {
    const a = passagem([versiculo(40005005, "somente A"), versiculo(40005003, "igual")]);
    a.trechos.push(...a.trechos);
    const b = passagem([versiculo(40005004, "somente B"), versiculo(40005003, "igual")]);
    expect(compararEdicoes(a, b)).toEqual([
      { chave: 40005004, exibida: "", recebida: "somente B", duvidosoNaExibida: false },
      { chave: 40005005, exibida: "somente A", recebida: "", duvidosoNaExibida: false },
    ]);
  });
  it("devolve vazio para passagens vazias ou idênticas", () => {
    expect(compararEdicoes(passagem([]), passagem([]))).toEqual([]);
    const p = passagem([versiculo(40005003, "igual", true)]);
    expect(compararEdicoes(p, p)).toEqual([]);
  });
});

describe("guardas e cache da leitura", () => {
  beforeEach(() => vi.clearAllMocks());
  it("id fora da lista não toca banco nem cache, mesmo em chamada sem validação de tipos", async () => {
    for (const id of ["inexistente", "", "sermao-do-monte' or true --"]) {
      expect(await lerTema(id)).toBeNull();
      expect(await lerTemaPublico(id as IdDeTemaPublico)).toBeNull();
    }
    expect(portas.banco).not.toHaveBeenCalled();
    expect(portas.cache).not.toHaveBeenCalled();
  });
  it("usa chave fechada e validade de 300 segundos e propaga falhas de leitura", async () => {
    expect(await lerTemaPublico("sermao-do-monte")).toBeNull();
    expect(portas.cache).toHaveBeenCalledWith(
      expect.any(Function),
      ["tema-publico", "sermao-do-monte"],
      { revalidate: 300 },
    );
    portas.banco.mockRejectedValueOnce(new Error("falha de leitura"));
    await expect(lerTemaPublico("sermao-do-monte")).rejects.toThrow("falha de leitura");
  });
  it("intervalos vazios ou inválidos não consultam o banco", async () => {
    expect(await lerNotasDosIntervalos([])).toEqual([]);
    await expect(lerNotasDosIntervalos([{ inicio: 40005004, fim: 40005003 }])).rejects.toThrow(
      RangeError,
    );
    await expect(lerNotasDosIntervalos([{ inicio: 0, fim: 40005003 }])).rejects.toThrow(RangeError);
    expect(portas.banco).not.toHaveBeenCalled();
  });
});
