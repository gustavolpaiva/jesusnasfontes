// Conferidor da geometria que o desenho publica em `data-rotulos` (plano 03-52; critérios R-01 a R-04, R-07 e Q-03 de
// `.planning/phases/03-mapa/visual/03-52-criterios.md`). Código INDEPENDENTE do módulo que decide a colocação dos rótulos: confere o
// resultado, não repete o raciocínio. Tudo em px do interior do quadro.

export type NoDaGeometria = { id: string; x: number; y: number; raio: number; central: boolean };
export type RotuloDaGeometria = {
  id: string;
  posicao: string;
  x0: number;
  y0: number;
  x1: number;
  y1: number;
};
export type GeometriaDoDesenho = {
  largura: number;
  altura: number;
  selecionado: string | null;
  nos: NoDaGeometria[];
  rotulos: RotuloDaGeometria[];
};

/** A folga mínima entre o rótulo e um nó que não é o dono dele, em px. */
export const FOLGA_DO_NO_PX = 2;

export type ResultadoDaConferencia = {
  falhas: string[];
  resumo: {
    nos: number;
    rotulos: number;
    cruzamentosComAresta: number;
    menorCordaPx: number;
    /** O nó selecionado ganhou rótulo no desenho? (`null` sem seleção.) Informativo: o detalhe sob o quadro sempre traz o nome. */
    selecionadoRotulado: boolean | null;
  };
};

function retangulosSeCruzam(a: RotuloDaGeometria, b: RotuloDaGeometria): boolean {
  return a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1;
}

/** Distância do centro do nó ao retângulo (0 se estiver dentro). */
function distanciaDoNoAoRetangulo(no: NoDaGeometria, r: RotuloDaGeometria): number {
  const dx = Math.max(r.x0 - no.x, 0, no.x - r.x1);
  const dy = Math.max(r.y0 - no.y, 0, no.y - r.y1);
  return Math.hypot(dx, dy);
}

/** O segmento (de, para) atravessa o retângulo? (Liang–Barsky) */
function segmentoAtravessa(
  de: { x: number; y: number },
  para: { x: number; y: number },
  r: RotuloDaGeometria,
): boolean {
  let t0 = 0;
  let t1 = 1;
  const dx = para.x - de.x;
  const dy = para.y - de.y;
  const lados: [number, number][] = [
    [-dx, de.x - r.x0],
    [dx, r.x1 - de.x],
    [-dy, de.y - r.y0],
    [dy, r.y1 - de.y],
  ];
  for (const [p, q] of lados) {
    if (p === 0) {
      if (q < 0) return false;
    } else {
      const t = q / p;
      if (p < 0) {
        if (t > t1) return false;
        if (t > t0) t0 = t;
      } else {
        if (t < t0) return false;
        if (t < t1) t1 = t;
      }
    }
  }
  return true;
}

export function conferirRotulos(g: GeometriaDoDesenho): ResultadoDaConferencia {
  const falhas: string[] = [];
  const centro = g.nos.find((n) => n.central);

  // R-01: rótulo sobre rótulo.
  for (let i = 0; i < g.rotulos.length; i += 1) {
    for (let j = i + 1; j < g.rotulos.length; j += 1) {
      const a = g.rotulos[i];
      const b = g.rotulos[j];
      if (a && b && retangulosSeCruzam(a, b)) falhas.push(`R-01 ${a.id} x ${b.id}`);
    }
  }
  for (const r of g.rotulos) {
    // R-02: rótulo sobre nó que não é o dono dele.
    for (const no of g.nos) {
      if (no.id === r.id) continue;
      if (distanciaDoNoAoRetangulo(no, r) < no.raio + FOLGA_DO_NO_PX) {
        falhas.push(`R-02 rótulo ${r.id} sobre o nó ${no.id}`);
      }
    }
    // R-03: rótulo cortado pela borda do quadro.
    if (r.x0 < 0 || r.y0 < 0 || r.x1 > g.largura || r.y1 > g.altura) {
      falhas.push(
        `R-03 ${r.id} fora do quadro [${r.x0.toFixed(1)},${r.y0.toFixed(1)},${r.x1.toFixed(1)},${r.y1.toFixed(1)}] em ${g.largura}x${g.altura}`,
      );
    }
  }
  // R-04 (emendado no 03-52): o central NUNCA é rotulado no desenho (o nome vai na legenda fora do quadro).
  if (centro && g.rotulos.some((r) => r.id === centro.id)) falhas.push("R-04 o central com rótulo");

  // R-07 (informativo): rótulos que cruzam uma aresta (centro a cada vizinho).
  let cruzamentosComAresta = 0;
  if (centro) {
    for (const r of g.rotulos) {
      const atravessa = g.nos.some(
        (no) => !no.central && no.id !== r.id && segmentoAtravessa(centro, no, r),
      );
      if (atravessa) cruzamentosComAresta += 1;
    }
  }

  // Q-03: a menor corda entre dois nós do mesmo anel (distâncias ao centro parecidas).
  let menorCordaPx = Number.POSITIVE_INFINITY;
  if (centro) {
    const vizinhos = g.nos.filter((n) => !n.central);
    const raioDe = (n: NoDaGeometria) => Math.hypot(n.x - centro.x, n.y - centro.y);
    for (let i = 0; i < vizinhos.length; i += 1) {
      for (let j = i + 1; j < vizinhos.length; j += 1) {
        const a = vizinhos[i];
        const b = vizinhos[j];
        if (!a || !b) continue;
        const ra = raioDe(a);
        const rb = raioDe(b);
        if (Math.abs(ra - rb) > 0.15 * Math.max(ra, rb)) continue;
        menorCordaPx = Math.min(menorCordaPx, Math.hypot(a.x - b.x, a.y - b.y));
      }
    }
  }

  return {
    falhas,
    resumo: {
      nos: g.nos.length,
      rotulos: g.rotulos.length,
      cruzamentosComAresta,
      menorCordaPx: Number.isFinite(menorCordaPx) ? Math.round(menorCordaPx * 10) / 10 : 999,
      selecionadoRotulado: g.selecionado ? g.rotulos.some((r) => r.id === g.selecionado) : null,
    },
  };
}
