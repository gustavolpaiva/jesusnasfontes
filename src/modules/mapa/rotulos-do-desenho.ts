// Colocação dos rótulos do desenho (plano 03-52; MAPA-07, D-22; 03-UI-SPEC §6, itens 6 e 10: "rótulos mostrados onde cabem, com o nó
// central e o selecionado sempre rotulados; nenhum rótulo corta no meio"). Função pura e determinística: sem Sigma, sem DOM. O
// Sigma 4 escolhe os rótulos por densidade e não sabe de colisão com os outros nós nem da borda do quadro (medido no 03-43 e no
// 03-44: rótulo sobre nó, sobre rótulo e cortado na borda), então a escolha é nossa: do mais importante ao menos, cada nó tenta as
// quatro posições que o Sigma aceita (à direita, à esquerda, acima, abaixo) e fica com a primeira que cabe, sem tocar em nó nem em
// outro rótulo e sem passar da borda. Quem não cabe fica sem rótulo; o nome dele continua na lista dos nós, que é a via garantida.
//
// Tudo em px do interior do quadro (o y cresce para baixo).

export type PosicaoDoRotulo = "right" | "left" | "above" | "below";

export type NoParaRotular = {
  id: string;
  /** O centro do nó no quadro, em px. */
  x: number;
  y: number;
  /** O raio do nó na tela, em px. */
  raio: number;
  /** A largura do texto do rótulo, em px (medida com a fonte do desenho). */
  largura: number;
  /**
   * O nó central: nunca ganha rótulo no desenho (o nome dele vai numa legenda fora do quadro). Medido no 03-52: com o anel interno de
   * 8 nós a 58 px do centro (quadros de 320 e 360 px), nenhuma das quatro posições deixa um rótulo de 13 letras sem tocar num nó,
   * e nome longo de Fonte nunca caberia. Entra aqui só como obstáculo e como origem das arestas.
   */
  central?: boolean;
  /** O nó que tem prioridade (selecionado ou sob o ponteiro): é rotulado antes dos demais. Se não cabe, fica sem rótulo. */
  obrigatorio?: boolean;
};

export type RotuloColocado = {
  id: string;
  posicao: PosicaoDoRotulo;
  x0: number;
  y0: number;
  x1: number;
  y1: number;
};

export type OpcoesDaColocacao = {
  /** O quadro (interior), em px. */
  largura: number;
  altura: number;
  /** A altura do texto, em px. */
  alturaDoTexto: number;
  /** A distância do Sigma entre a borda do nó e o rótulo (`DEFAULT_LABEL_MARGIN`), em px. */
  margem?: number;
  /** A folga de segurança em volta do rótulo (a medida do texto é uma aproximação), em px. */
  folga?: number;
};

const MARGEM_DO_SIGMA_PX = 5;
const FOLGA_PADRAO_PX = 2;
/** O espaço que o rótulo deixa entre ele e a borda de outro nó (soma ao raio), em px. */
const FOLGA_DO_NO_PX = 2;

type Caixa = { x0: number; y0: number; x1: number; y1: number };

function caixaDoRotulo(
  no: NoParaRotular,
  posicao: PosicaoDoRotulo,
  alturaDoTexto: number,
  margem: number,
  folga: number,
): Caixa {
  const inicio = no.raio + margem;
  const largura = no.largura;
  switch (posicao) {
    case "right":
      return {
        x0: no.x + inicio - folga,
        x1: no.x + inicio + largura + folga,
        y0: no.y - alturaDoTexto / 2 - folga,
        y1: no.y + alturaDoTexto / 2 + folga,
      };
    case "left":
      return {
        x0: no.x - inicio - largura - folga,
        x1: no.x - inicio + folga,
        y0: no.y - alturaDoTexto / 2 - folga,
        y1: no.y + alturaDoTexto / 2 + folga,
      };
    case "above":
      return {
        x0: no.x - largura / 2 - folga,
        x1: no.x + largura / 2 + folga,
        y0: no.y - inicio - alturaDoTexto - folga,
        y1: no.y - inicio + folga,
      };
    case "below":
      return {
        x0: no.x - largura / 2 - folga,
        x1: no.x + largura / 2 + folga,
        y0: no.y + inicio - folga,
        y1: no.y + inicio + alturaDoTexto + folga,
      };
  }
}

const seCruzam = (a: Caixa, b: Caixa) => a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1;

function distanciaDoNoACaixa(no: NoParaRotular, c: Caixa): number {
  const dx = Math.max(c.x0 - no.x, 0, no.x - c.x1);
  const dy = Math.max(c.y0 - no.y, 0, no.y - c.y1);
  return Math.hypot(dx, dy);
}

/** O segmento atravessa a caixa? (Liang–Barsky) */
function segmentoAtravessa(
  de: { x: number; y: number },
  para: { x: number; y: number },
  c: Caixa,
): boolean {
  let t0 = 0;
  let t1 = 1;
  const dx = para.x - de.x;
  const dy = para.y - de.y;
  const lados: [number, number][] = [
    [-dx, de.x - c.x0],
    [dx, c.x1 - de.x],
    [-dy, de.y - c.y0],
    [dy, c.y1 - de.y],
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

/** A ordem em que as posições são tentadas: a que aponta para fora do centro primeiro (o rótulo fica do lado livre). */
function ordemDasPosicoes(no: NoParaRotular, centro: NoParaRotular | undefined): PosicaoDoRotulo[] {
  if (!centro) return ["right", "left", "above", "below"];
  const dx = no.x - centro.x;
  const dy = no.y - centro.y;
  const direcao: Record<PosicaoDoRotulo, [number, number]> = {
    right: [1, 0],
    left: [-1, 0],
    above: [0, -1],
    below: [0, 1],
  };
  const todas: PosicaoDoRotulo[] = ["right", "left", "above", "below"];
  return todas
    .map((p, i) => ({ p, i, d: direcao[p][0] * dx + direcao[p][1] * dy }))
    .sort((a, b) => b.d - a.d || a.i - b.i)
    .map((x) => x.p);
}

/**
 * Decide quais nós ganham rótulo e em que posição. `nos` vem em ordem de prioridade (os `obrigatorio` vão primeiro, depois a
 * ordem de entrada; o central só conta como obstáculo). Devolve só os rótulos mostrados, na ordem em que foram
 * decididos. O desenho é o mesmo para a mesma entrada.
 */
export function colocarRotulos(
  nos: readonly NoParaRotular[],
  opcoes: OpcoesDaColocacao,
): RotuloColocado[] {
  const margem = opcoes.margem ?? MARGEM_DO_SIGMA_PX;
  const folga = opcoes.folga ?? FOLGA_PADRAO_PX;
  const centro = nos.find((n) => n.central);
  const peso = (n: NoParaRotular) => (n.obrigatorio ? 0 : 1);
  const ordenados = nos
    .filter((n) => !n.central)
    .map((n, i) => ({ n, i }))
    .sort((a, b) => peso(a.n) - peso(b.n) || a.i - b.i)
    .map((x) => x.n);

  const arestas = centro
    ? nos.filter((n) => !n.central).map((n) => ({ de: centro, para: n, id: n.id }))
    : [];
  const colocados: RotuloColocado[] = [];

  /** Quantos problemas a caixa tem (0 = cabe); `cruzamentos` é só desempate (rótulo sobre aresta). */
  const avaliar = (dono: NoParaRotular, c: Caixa) => {
    let problemas = 0;
    if (c.x0 < 0) problemas += 1 + Math.ceil(-c.x0 / 10);
    if (c.y0 < 0) problemas += 1 + Math.ceil(-c.y0 / 10);
    if (c.x1 > opcoes.largura) problemas += 1 + Math.ceil((c.x1 - opcoes.largura) / 10);
    if (c.y1 > opcoes.altura) problemas += 1 + Math.ceil((c.y1 - opcoes.altura) / 10);
    for (const outro of nos) {
      if (outro.id === dono.id) continue;
      if (distanciaDoNoACaixa(outro, c) < outro.raio + FOLGA_DO_NO_PX) problemas += 1;
    }
    for (const r of colocados) if (seCruzam(c, r)) problemas += 1;
    let cruzamentos = 0;
    for (const a of arestas) if (segmentoAtravessa(a.de, a.para, c)) cruzamentos += 1;
    return { problemas, cruzamentos };
  };

  for (const no of ordenados) {
    const tentativas = ordemDasPosicoes(no, centro).map((posicao, ordem) => {
      const caixa = caixaDoRotulo(no, posicao, opcoes.alturaDoTexto, margem, folga);
      return { posicao, ordem, caixa, ...avaliar(no, caixa) };
    });
    const cabem = tentativas.filter((t) => t.problemas === 0);
    const escolhida = cabem.sort((a, b) => a.cruzamentos - b.cruzamentos || a.ordem - b.ordem)[0];
    if (!escolhida) continue;
    colocados.push({ id: no.id, posicao: escolhida.posicao, ...escolhida.caixa });
  }
  return colocados;
}
