import { describe, expect, it } from "vitest";
import { lerCoresDoDesenho } from "@/modules/mapa/cores-do-desenho";
import {
  type LigacaoDoDesenho,
  montarDadosDoDesenho,
  TAMANHO_DO_CENTRO,
  TAMANHO_DO_NO,
} from "@/modules/mapa/dados-do-desenho";
import type { LayoutDoDesenho } from "@/modules/mapa/layout-concentrico";
import { suportaWebgl2 } from "@/modules/mapa/webgl";

// Os três auxiliares puros do desenho (plano 03-43; MAPA-07, D-22; 03-UI-SPEC §6 e "Cores do
// desenho"): a detecção de WebGL2 (o comportamento do Sigma sem WebGL2 NÃO foi medido, então a
// detecção é nossa), a leitura das cores dos tokens (o canvas não resolve `var(--token)`) e a
// montagem dos dados que o componente entrega ao Sigma. Sem navegador: `document` e
// `getComputedStyle` entram simulados, e nenhum módulo importa sigma nem graphology.

function docComContexto(devolve: () => unknown) {
  return {
    createElement: (_tag: "canvas") => ({ getContext: (_id: "webgl2") => devolve() }),
  };
}

describe("suportaWebgl2", () => {
  it("devolve true quando o contexto existe", () => {
    expect(suportaWebgl2(docComContexto(() => ({})))).toBe(true);
  });

  it("devolve false quando getContext devolve null (sem WebGL2)", () => {
    expect(suportaWebgl2(docComContexto(() => null))).toBe(false);
  });

  it("devolve false, sem lançar, quando getContext lança", () => {
    const doc = docComContexto(() => {
      throw new Error("contexto bloqueado");
    });
    expect(() => suportaWebgl2(doc)).not.toThrow();
    expect(suportaWebgl2(doc)).toBe(false);
  });

  it("devolve false, sem lançar, quando criar o canvas lança", () => {
    const doc = {
      createElement: (_tag: "canvas"): { getContext(id: "webgl2"): unknown } => {
        throw new Error("sem DOM");
      },
    };
    expect(suportaWebgl2(doc)).toBe(false);
  });

  it("pede exatamente o contexto webgl2", () => {
    const pedidos: string[] = [];
    suportaWebgl2({
      createElement: (_tag: "canvas") => ({
        getContext: (id: "webgl2") => {
          pedidos.push(id);
          return {};
        },
      }),
    });
    expect(pedidos).toEqual(["webgl2"]);
  });
});

function estiloCom(tokens: Record<string, string>) {
  return { getPropertyValue: (nome: string) => tokens[nome] ?? "" };
}

describe("lerCoresDoDesenho", () => {
  it("lê --ink e --rule-strong e devolve nó, aresta e rótulo", () => {
    const cores = lerCoresDoDesenho(estiloCom({ "--ink": "#1B1D22", "--rule-strong": "#7F8085" }));
    expect(cores).toEqual({ no: "#1B1D22", aresta: "#7F8085", rotulo: "#1B1D22" });
  });

  it("apara o espaço que o navegador deixa antes do valor do token", () => {
    const cores = lerCoresDoDesenho(
      estiloCom({ "--ink": " #ECE9E1 ", "--rule-strong": " #7B7D86" }),
    );
    expect(cores).toEqual({ no: "#ECE9E1", aresta: "#7B7D86", rotulo: "#ECE9E1" });
  });

  it("aceita rgb() e rgba()", () => {
    const cores = lerCoresDoDesenho(
      estiloCom({ "--ink": "rgb(27, 29, 34)", "--rule-strong": "rgba(127, 128, 133, 1)" }),
    );
    expect(cores.no).toBe("rgb(27, 29, 34)");
    expect(cores.aresta).toBe("rgba(127, 128, 133, 1)");
  });

  it("token ausente lança erro que nomeia o token", () => {
    expect(() => lerCoresDoDesenho(estiloCom({ "--rule-strong": "#7F8085" }))).toThrowError(
      /--ink/,
    );
    expect(() => lerCoresDoDesenho(estiloCom({ "--ink": "#1B1D22" }))).toThrowError(
      /--rule-strong/,
    );
  });

  it("token vazio ou só com espaço também é ausente", () => {
    expect(() =>
      lerCoresDoDesenho(estiloCom({ "--ink": "  ", "--rule-strong": "#7F8085" })),
    ).toThrowError(/--ink/);
  });

  it("valor que o canvas não entende (var, nome de cor, oklch) lança com o token", () => {
    for (const ruim of ["var(--paper)", "red", "oklch(0.2 0 0)", "#12", "url(x)"]) {
      expect(() =>
        lerCoresDoDesenho(estiloCom({ "--ink": ruim, "--rule-strong": "#7F8085" })),
      ).toThrowError(/--ink/);
    }
  });
});

const LAYOUT: LayoutDoDesenho = {
  posicoes: [
    { id: "c", x: 0, y: 0, anel: 0, pxX: 156, pxY: 224 },
    { id: "a", x: 0, y: -0.5, anel: 1, pxX: 156, pxY: 100 },
    { id: "b", x: 0.8, y: 0.25, anel: 2, pxX: 250, pxY: 300 },
  ],
  omitidos: ["z"],
};

const LIGACOES: LigacaoDoDesenho[] = [
  { id: "a", rotulo: "Pilatos", tipo: "pessoa", origem: "extraida" },
  { id: "b", rotulo: "Jerusalém", tipo: "lugar", origem: "inferida" },
];

describe("montarDadosDoDesenho", () => {
  const entrada = {
    layout: LAYOUT,
    ligacoes: LIGACOES,
    centroId: "c",
    rotuloDoCentro: "João 18:28",
    tipoDoCentro: "passagem" as const,
  };

  it("monta nós com tamanho 14 no central e 10 nos demais", () => {
    const { nos } = montarDadosDoDesenho(entrada);
    expect(TAMANHO_DO_CENTRO).toBe(14);
    expect(TAMANHO_DO_NO).toBe(10);
    expect(nos.map((n) => [n.id, n.tamanho])).toEqual([
      ["c", 14],
      ["a", 10],
      ["b", 10],
    ]);
  });

  it("o central vem primeiro, com o rótulo e o tipo que o chamador deu", () => {
    const [central] = montarDadosDoDesenho(entrada).nos;
    expect(central).toEqual({
      id: "c",
      rotulo: "João 18:28",
      tipo: "passagem",
      x: 0,
      y: 0,
      tamanho: 14,
    });
  });

  it("inverte o eixo y: o layout tem y para baixo e o Sigma tem y para cima", () => {
    const { nos } = montarDadosDoDesenho(entrada);
    const a = nos.find((n) => n.id === "a");
    const b = nos.find((n) => n.id === "b");
    expect(a?.y).toBe(0.5);
    expect(a?.x).toBe(0);
    expect(b?.y).toBe(-0.25);
    expect(b?.x).toBe(0.8);
  });

  it("liga o central a cada vizinho com a origem da Ligação", () => {
    const { arestas } = montarDadosDoDesenho(entrada);
    expect(arestas).toEqual([
      { de: "c", para: "a", origem: "extraida" },
      { de: "c", para: "b", origem: "inferida" },
    ]);
  });

  it("descarta e conta a Ligação sem nó no layout (omitido ou ausente)", () => {
    const resultado = montarDadosDoDesenho({
      ...entrada,
      ligacoes: [
        ...LIGACOES,
        { id: "z", rotulo: "Omitido", tipo: "tema", origem: "inferida" },
        { id: "w", rotulo: "Ausente", tipo: "fonte", origem: "extraida" },
      ],
    });
    expect(resultado.descartadas).toBe(2);
    expect(resultado.nos.map((n) => n.id)).toEqual(["c", "a", "b"]);
    expect(resultado.arestas).toHaveLength(2);
  });

  it("não cria aresta nem nó para uma Ligação do centro com ele mesmo", () => {
    const resultado = montarDadosDoDesenho({
      ...entrada,
      ligacoes: [...LIGACOES, { id: "c", rotulo: "Eu", tipo: "pessoa", origem: "extraida" }],
    });
    expect(resultado.descartadas).toBe(1);
    expect(resultado.nos.filter((n) => n.id === "c")).toHaveLength(1);
  });

  it("dois vizinhos iguais viram um nó e uma aresta (a primeira, de maior prioridade, vale)", () => {
    const resultado = montarDadosDoDesenho({
      ...entrada,
      ligacoes: [...LIGACOES, { id: "a", rotulo: "Pilatos", tipo: "pessoa", origem: "inferida" }],
    });
    expect(resultado.nos).toHaveLength(3);
    expect(resultado.arestas.filter((e) => e.para === "a")).toEqual([
      { de: "c", para: "a", origem: "extraida" },
    ]);
  });

  it("só expõe os campos do contrato: nenhuma data, nenhum grego, nenhum campo extra", () => {
    const suja = {
      id: "a",
      rotulo: "Pilatos",
      tipo: "pessoa" as const,
      origem: "extraida" as const,
      data: "0030",
      grego: "Πιλᾶτος",
    };
    const { nos, arestas } = montarDadosDoDesenho({ ...entrada, ligacoes: [suja] });
    for (const no of nos) {
      expect(Object.keys(no).sort()).toEqual(["id", "rotulo", "tamanho", "tipo", "x", "y"]);
    }
    for (const aresta of arestas) {
      expect(Object.keys(aresta).sort()).toEqual(["de", "origem", "para"]);
    }
    expect(JSON.stringify({ nos, arestas })).not.toMatch(/0030|Πιλᾶτος/);
  });

  it("sem ligações, só o centro", () => {
    const resultado = montarDadosDoDesenho({
      ...entrada,
      ligacoes: [],
      layout: { posicoes: LAYOUT.posicoes.slice(0, 1), omitidos: [] },
    });
    expect(resultado.nos).toHaveLength(1);
    expect(resultado.arestas).toEqual([]);
    expect(resultado.descartadas).toBe(0);
  });

  it("não altera a entrada", () => {
    const antes = JSON.stringify(entrada);
    montarDadosDoDesenho(entrada);
    expect(JSON.stringify(entrada)).toBe(antes);
  });
});
