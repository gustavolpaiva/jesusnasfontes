import { describe, expect, it } from "vitest";
import {
  calcularLayout,
  type NoDoDesenho,
  ORDEM_DOS_TIPOS,
} from "@/modules/mapa/layout-concentrico";
import { colocarRotulos, type NoParaRotular } from "@/modules/mapa/rotulos-do-desenho";
import { conferirRotulos, type GeometriaDoDesenho } from "../../support/geometria-do-desenho";

// A colocação dos rótulos do desenho (plano 03-52; critérios R-01 a R-04). O cenário reproduz o do Sigma: o layout concêntrico
// normalizado pelo raio externo, o grafo ajustado ao menor lado do quadro menos 30 px de folga (`stagePadding` padrão), o nó
// do centro no meio. O conferidor é o mesmo do e2e (`tests/support/geometria-do-desenho.ts`) e tem os controles positivos abaixo.

const FOLGA_DO_SIGMA_PX = 30;
const ALTURA_DO_TEXTO = 19;
const PX_POR_LETRA = 7.4;

/** Quadros do desenho como o `/passagem` os mede: interior de 242 a 484 px de largura (tela de 320 a 1280 px). */
const QUADROS = [
  { tela: 320, largura: 272, altura: 446 },
  { tela: 360, largura: 312, altura: 446 },
  { tela: 390, largura: 342, altura: 446 },
  { tela: 1280, largura: 484, altura: 574 },
] as const;

function nome(i: number): string {
  return `João ${5 + Math.floor(i / 3)}:${10 + i}`;
}

function cenario(tela: number, quadro: { largura: number; altura: number }, quantos: number) {
  const largo = tela >= 768;
  const nos: NoDoDesenho[] = Array.from({ length: quantos }, (_, i) => ({
    id: `no-${String(i).padStart(2, "0")}`,
    tipo: ORDEM_DOS_TIPOS[i % 2 === 0 ? 1 : 2] as NoDoDesenho["tipo"],
  }));
  const layout = calcularLayout({
    centro: { id: "centro", tipo: "passagem" },
    nos,
    larguraPx: largo ? Math.max(quadro.largura, 704) : quadro.largura,
    alturaPx: largo ? 576 : 448,
  });
  const raio = Math.min(quadro.largura, quadro.altura) / 2 - FOLGA_DO_SIGMA_PX;
  const cx = quadro.largura / 2;
  const cy = quadro.altura / 2;
  const rotulos = new Map<string, string>([["centro", "Marcos 12:1-5"]]);
  for (const [i, n] of nos.entries()) rotulos.set(n.id, nome(i));
  const paraRotular: NoParaRotular[] = layout.posicoes.map((p) => ({
    id: p.id,
    x: cx + p.x * raio,
    y: cy + p.y * raio,
    raio: p.id === "centro" ? 14 : 10,
    largura: (rotulos.get(p.id) ?? "").length * PX_POR_LETRA,
    central: p.id === "centro",
  }));
  return { paraRotular, quadro };
}

function geometriaDe(
  nos: NoParaRotular[],
  colocados: ReturnType<typeof colocarRotulos>,
  quadro: { largura: number; altura: number },
  selecionado: string | null = null,
): GeometriaDoDesenho {
  return {
    largura: quadro.largura,
    altura: quadro.altura,
    selecionado,
    nos: nos.map((n) => ({ id: n.id, x: n.x, y: n.y, raio: n.raio, central: n.central === true })),
    rotulos: colocados,
  };
}

describe("colocarRotulos: zero colisão e zero corte em 24 e em 40 nós, nas quatro larguras", () => {
  for (const q of QUADROS) {
    const quantos = q.tela < 768 ? 24 : 40;
    it(`${q.tela} px, ${quantos} nós: o conferidor independente não acha falha e o central fica sem rótulo`, () => {
      const { paraRotular, quadro } = cenario(q.tela, q, quantos);
      const colocados = colocarRotulos(paraRotular, {
        largura: quadro.largura,
        altura: quadro.altura,
        alturaDoTexto: ALTURA_DO_TEXTO,
      });
      const r = conferirRotulos(geometriaDe(paraRotular, colocados, quadro));
      expect(r.falhas).toEqual([]);
      expect(colocados.some((c) => c.id === "centro")).toBe(false);
      // Mostra pelo menos alguns vizinhos além do central (não é "tudo escondido").
      expect(colocados.length).toBeGreaterThanOrEqual(4);
    });

    it(`${q.tela} px: determinístico (a mesma entrada dá o mesmo desenho)`, () => {
      const { paraRotular, quadro } = cenario(q.tela, q, quantos);
      const o = { largura: quadro.largura, altura: quadro.altura, alturaDoTexto: ALTURA_DO_TEXTO };
      expect(colocarRotulos(paraRotular, o)).toEqual(colocarRotulos(paraRotular, o));
    });

    it(`${q.tela} px: cada nó selecionado recebe rótulo onde cabe, sem falha; conta os casos em que não cabe`, () => {
      const { paraRotular, quadro } = cenario(q.tela, q, quantos);
      let semFalha = 0;
      let total = 0;
      for (const alvo of paraRotular.filter((n) => !n.central)) {
        const nos = paraRotular.map((n) => ({ ...n, obrigatorio: n.id === alvo.id }));
        const colocados = colocarRotulos(nos, {
          largura: quadro.largura,
          altura: quadro.altura,
          alturaDoTexto: ALTURA_DO_TEXTO,
        });
        const r = conferirRotulos(geometriaDe(nos, colocados, quadro, alvo.id));
        // Nunca há falha (a função só põe rótulo que cabe); o que varia é se o selecionado ganhou o dele.
        expect(r.falhas).toEqual([]);
        total += 1;
        if (r.resumo.selecionadoRotulado) semFalha += 1;
      }
      // Limite medido e declarado: o nome do selecionado sempre está no detalhe sob o quadro.
      console.info(`rotulos: ${q.tela}px selecionado rotulado em ${semFalha} de ${total} nós`);
      expect(semFalha).toBeGreaterThan(0);
    });
  }
});

describe("conferirRotulos: controles positivos (enxerga o defeito)", () => {
  const base: GeometriaDoDesenho = {
    largura: 300,
    altura: 300,
    selecionado: null,
    nos: [
      { id: "c", x: 150, y: 150, raio: 14, central: true },
      { id: "a", x: 250, y: 150, raio: 10, central: false },
      { id: "b", x: 150, y: 50, raio: 10, central: false },
    ],
    rotulos: [{ id: "c", posicao: "below", x0: 110, y0: 169, x1: 190, y1: 188 }],
  };
  it("limpo: nada a reprovar", () => {
    expect(conferirRotulos({ ...base, rotulos: [] }).falhas).toEqual([]);
  });
  it("rótulo sobre rótulo", () => {
    const g = {
      ...base,
      rotulos: [...base.rotulos, { id: "b", posicao: "right", x0: 160, y0: 175, x1: 230, y1: 195 }],
    };
    expect(conferirRotulos(g).falhas.some((f) => f.startsWith("R-01"))).toBe(true);
  });
  it("rótulo sobre um nó que não é o dono", () => {
    const g = {
      ...base,
      rotulos: [{ id: "c", posicao: "right", x0: 160, y0: 140, x1: 260, y1: 160 }],
    };
    expect(conferirRotulos(g).falhas.some((f) => f.startsWith("R-02"))).toBe(true);
  });
  it("rótulo cortado pela borda", () => {
    const g = {
      ...base,
      rotulos: [...base.rotulos, { id: "a", posicao: "right", x0: 265, y0: 140, x1: 330, y1: 160 }],
    };
    expect(conferirRotulos(g).falhas.some((f) => f.startsWith("R-03"))).toBe(true);
  });
  it("o central com rótulo reprova (R-04 emendado) e o selecionado sem rótulo é só informado", () => {
    const comCentro = conferirRotulos(base);
    expect(comCentro.falhas.some((f) => f.startsWith("R-04"))).toBe(true);
    const sem = conferirRotulos({ ...base, rotulos: [], selecionado: "a" });
    expect(sem.falhas).toEqual([]);
    expect(sem.resumo.selecionadoRotulado).toBe(false);
  });
});
