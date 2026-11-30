import { describe, expect, it } from "vitest";
import {
  calcularLayout,
  type LayoutDoDesenho,
  type NoDoDesenho,
  ORDEM_DOS_TIPOS,
  type PosicaoDoNo,
} from "@/modules/mapa/layout-concentrico";

// Layout concêntrico do desenho (plano 03-34; MAPA-07, D-22; 03-UI-SPEC §6, itens 3 e 4): função
// pura, sem Sigma, sem graphology, sem aleatoriedade. O teste mede em pixels a menor distância
// entre quaisquer dois centros: ao menos 44 px (UI-01) nos dois cenários de referência (312×448
// com 24 nós; 704×576 com 40 nós) e nas contagens 1, 5, 8, 9 e 20; o centro fica em (0,0); o
// resultado é determinístico e não depende da ordem da entrada dentro do mesmo anel; a entrada
// vazia devolve só o centro; o que não cabe com 44 px de corda vai para `omitidos`, nunca
// sobrepõe.

const CENTRO = { id: "passagem-40003013-17", tipo: "passagem" as const };

function fabricarNos(quantidade: number): NoDoDesenho[] {
  return Array.from({ length: quantidade }, (_, i) => ({
    id: `no-${String(i + 1).padStart(2, "0")}`,
    tipo: ORDEM_DOS_TIPOS[i % ORDEM_DOS_TIPOS.length] ?? "paralela",
  }));
}

function menorDistanciaPx(posicoes: PosicaoDoNo[]): number {
  let menor = Number.POSITIVE_INFINITY;
  for (let i = 0; i < posicoes.length; i++) {
    const a = posicoes[i];
    if (!a) continue;
    for (let j = i + 1; j < posicoes.length; j++) {
      const b = posicoes[j];
      if (!b) continue;
      menor = Math.min(menor, Math.hypot(a.pxX - b.pxX, a.pxY - b.pxY));
    }
  }
  return menor;
}

function porId(layout: LayoutDoDesenho): Map<string, PosicaoDoNo> {
  return new Map(layout.posicoes.map((p) => [p.id, p]));
}

describe("layout concêntrico do desenho (MAPA-07, D-22)", () => {
  it("cenário de referência do celular: 312×448 com 24 nós (8 e 16), 44 px entre centros", () => {
    const layout = calcularLayout({
      centro: CENTRO,
      nos: fabricarNos(24),
      larguraPx: 312,
      alturaPx: 448,
    });
    expect(layout.posicoes).toHaveLength(25);
    expect(layout.omitidos).toEqual([]);
    expect(layout.posicoes.filter((p) => p.anel === 1)).toHaveLength(8);
    expect(layout.posicoes.filter((p) => p.anel === 2)).toHaveLength(16);
    expect(menorDistanciaPx(layout.posicoes)).toBeGreaterThanOrEqual(44);
  });

  it("cenário de referência do computador: 704×576 com 40 nós (14 e 26), 44 px entre centros", () => {
    const layout = calcularLayout({
      centro: CENTRO,
      nos: fabricarNos(40),
      larguraPx: 704,
      alturaPx: 576,
    });
    expect(layout.posicoes).toHaveLength(41);
    expect(layout.omitidos).toEqual([]);
    expect(layout.posicoes.filter((p) => p.anel === 1)).toHaveLength(14);
    expect(layout.posicoes.filter((p) => p.anel === 2)).toHaveLength(26);
    expect(menorDistanciaPx(layout.posicoes)).toBeGreaterThanOrEqual(44);
  });

  it.each([1, 5, 8, 9, 20])(
    "%i nós em 312×448: ao menos 44 px entre quaisquer dois centros",
    (quantidade) => {
      const layout = calcularLayout({
        centro: CENTRO,
        nos: fabricarNos(quantidade),
        larguraPx: 312,
        alturaPx: 448,
      });
      expect(layout.posicoes).toHaveLength(quantidade + 1);
      expect(layout.omitidos).toEqual([]);
      expect(menorDistanciaPx(layout.posicoes)).toBeGreaterThanOrEqual(44);
    },
  );

  it("o centro fica em (0,0) no grafo e no meio do quadro em px, anel 0", () => {
    const layout = calcularLayout({
      centro: CENTRO,
      nos: fabricarNos(24),
      larguraPx: 312,
      alturaPx: 448,
    });
    const centro = layout.posicoes.find((p) => p.id === CENTRO.id);
    expect(centro).toMatchObject({ x: 0, y: 0, anel: 0, pxX: 156, pxY: 224 });
  });

  it("o anel interno recebe os primeiros por prioridade; o externo, os demais", () => {
    const layout = calcularLayout({
      centro: CENTRO,
      nos: fabricarNos(24),
      larguraPx: 312,
      alturaPx: 448,
    });
    const posicoes = porId(layout);
    for (let i = 0; i < 8; i++)
      expect(posicoes.get(`no-${String(i + 1).padStart(2, "0")}`)?.anel).toBe(1);
    for (let i = 8; i < 24; i++)
      expect(posicoes.get(`no-${String(i + 1).padStart(2, "0")}`)?.anel).toBe(2);
  });

  it("dentro do anel: setores na ordem fixa dos tipos, depois id, de -90° no sentido horário", () => {
    const nos: NoDoDesenho[] = [
      { id: "pessoa-b", tipo: "pessoa" },
      { id: "tema-a", tipo: "tema" },
      { id: "pessoa-a", tipo: "pessoa" },
      { id: "paralela-a", tipo: "paralela" },
    ];
    const layout = calcularLayout({ centro: CENTRO, nos, larguraPx: 312, alturaPx: 448 });
    const posicoes = porId(layout);
    const cx = 156;
    const cy = 224;
    const angulo = (id: string) => {
      const p = posicoes.get(id);
      if (!p) throw new Error(`nó ausente: ${id}`);
      return Math.atan2(p.pxY - cy, p.pxX - cx);
    };
    // Setor primeiro: a paralela abre o anel em -90° (topo); horário em tela = ângulo crescente.
    expect(angulo("paralela-a")).toBeCloseTo(-Math.PI / 2, 10);
    // Dentro do setor Pessoas, id estável: pessoa-a antes de pessoa-b; Temas depois de Pessoas.
    expect(angulo("pessoa-a")).toBeGreaterThan(-Math.PI / 2);
    expect(angulo("pessoa-b")).toBeGreaterThan(angulo("pessoa-a"));
    expect(angulo("tema-a")).toBeGreaterThan(angulo("pessoa-b"));
  });

  it("as coordenadas do grafo são os px divididos pelo raio externo (centro em (0,0))", () => {
    const layout = calcularLayout({
      centro: CENTRO,
      nos: fabricarNos(24),
      larguraPx: 312,
      alturaPx: 448,
    });
    const raioExterno = Math.min(312, 448) / 2 - 24;
    for (const p of layout.posicoes) {
      expect(p.x).toBeCloseTo((p.pxX - 156) / raioExterno, 10);
      expect(p.y).toBeCloseTo((p.pxY - 224) / raioExterno, 10);
    }
    for (const p of layout.posicoes.filter((p) => p.anel === 2)) {
      expect(Math.hypot(p.x, p.y)).toBeCloseTo(1, 10);
    }
  });

  it("determinismo: duas chamadas dão resultado idêntico", () => {
    const entrada = { centro: CENTRO, nos: fabricarNos(40), larguraPx: 704, alturaPx: 576 };
    expect(calcularLayout(entrada)).toEqual(calcularLayout(entrada));
  });

  it("a ordem da entrada dentro do mesmo anel não muda o desenho (setores e id mandam)", () => {
    const nos = fabricarNos(24);
    const embaralhada = [...nos.slice(0, 8).reverse(), ...nos.slice(8).reverse()];
    const original = porId(calcularLayout({ centro: CENTRO, nos, larguraPx: 312, alturaPx: 448 }));
    const outra = porId(
      calcularLayout({ centro: CENTRO, nos: embaralhada, larguraPx: 312, alturaPx: 448 }),
    );
    expect(outra).toEqual(original);
  });

  it("entrada vazia devolve só o centro", () => {
    const layout = calcularLayout({ centro: CENTRO, nos: [], larguraPx: 312, alturaPx: 448 });
    expect(layout.posicoes).toEqual([{ id: CENTRO.id, x: 0, y: 0, anel: 0, pxX: 156, pxY: 224 }]);
    expect(layout.omitidos).toEqual([]);
  });

  it("o que não cabe com 44 px de corda no anel externo vai para `omitidos` (nunca sobrepõe)", () => {
    // Raio externo de 106 px: cabem 15 no externo (corda ≈ 44,08), o 16º fica de fora.
    const layout = calcularLayout({
      centro: CENTRO,
      nos: fabricarNos(24),
      larguraPx: 260,
      alturaPx: 260,
    });
    expect(layout.posicoes.filter((p) => p.anel === 2)).toHaveLength(15);
    expect(layout.omitidos).toEqual(["no-24"]);
    expect(menorDistanciaPx(layout.posicoes)).toBeGreaterThanOrEqual(44);
  });

  it("o corte interno é de 40 nós: o excedente vai para `omitidos` (T-03-49)", () => {
    const layout = calcularLayout({
      centro: CENTRO,
      nos: fabricarNos(45),
      larguraPx: 704,
      alturaPx: 576,
    });
    expect(layout.posicoes).toHaveLength(41);
    expect(layout.omitidos).toEqual(["no-41", "no-42", "no-43", "no-44", "no-45"]);
    expect(menorDistanciaPx(layout.posicoes)).toBeGreaterThanOrEqual(44);
  });

  it("quadro degenerado (raio externo não positivo): só o centro, todos omitidos", () => {
    const layout = calcularLayout({
      centro: CENTRO,
      nos: fabricarNos(3),
      larguraPx: 40,
      alturaPx: 40,
    });
    expect(layout.posicoes).toHaveLength(1);
    expect(layout.omitidos).toEqual(["no-01", "no-02", "no-03"]);
  });

  it("nenhum nó fica fora do quadro: centro ± raio externo cabe na largura e na altura", () => {
    for (const [larguraPx, alturaPx, quantidade] of [
      [312, 448, 24],
      [704, 576, 40],
    ] as const) {
      const layout = calcularLayout({
        centro: CENTRO,
        nos: fabricarNos(quantidade),
        larguraPx,
        alturaPx,
      });
      for (const p of layout.posicoes) {
        expect(p.pxX).toBeGreaterThanOrEqual(0);
        expect(p.pxX).toBeLessThanOrEqual(larguraPx);
        expect(p.pxY).toBeGreaterThanOrEqual(0);
        expect(p.pxY).toBeLessThanOrEqual(alturaPx);
      }
    }
  });
});
