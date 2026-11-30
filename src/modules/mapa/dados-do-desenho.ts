// Dados do desenho (plano 03-43; MAPA-07, D-22; 03-UI-SPEC §6, itens 3 e 5): junta o layout
// concêntrico (plano 03-34) com as Ligações do corte (plano 03-33) no formato que o componente
// entrega ao Sigma. Função pura: sem sigma, sem graphology. Só passam os campos do contrato (id,
// rótulo, tipo, posição, tamanho): nenhuma data e nenhum grego atravessa (MAPA-11, D-08, D-11).

import type {
  LayoutDoDesenho,
  PosicaoDoNo,
  TipoDeNo,
  TipoDoCentro,
} from "@/modules/mapa/layout-concentrico";

/** O tamanho do nó central (03-UI-SPEC "Cores do desenho"). */
export const TAMANHO_DO_CENTRO = 14;
/** O tamanho dos demais nós (alvo de toque de 44 px com `nodePickingPadding: 12`). */
export const TAMANHO_DO_NO = 10;

/**
 * O quadro do desenho, o mesmo no estado "carregando" e no desenho aberto, para a página não saltar
 * (03-UI-SPEC §6, estado 1): 448 px de altura abaixo de 768 px de tela e 576 px a partir dela, os
 * quadros de referência do layout (312×448 e 704×576), com a borda de 1 px `--rule-strong`.
 */
export const CLASSE_DO_QUADRO_DO_DESENHO =
  "h-[448px] w-full border border-rule-strong md:h-[576px]";

export type OrigemDaAresta = "extraida" | "inferida";

/** Uma Ligação do centro com um vizinho, já cortada e ordenada por prioridade (plano 03-33). */
export type LigacaoDoDesenho = {
  /** O id do vizinho: o mesmo que o layout usa em `posicoes`. */
  id: string;
  rotulo: string;
  tipo: TipoDeNo;
  origem: OrigemDaAresta;
};

export type NoParaODesenho = {
  id: string;
  rotulo: string;
  tipo: TipoDeNo | TipoDoCentro;
  x: number;
  y: number;
  tamanho: number;
};

export type ArestaParaODesenho = { de: string; para: string; origem: OrigemDaAresta };

export type DadosDoDesenho = {
  /** O central primeiro, depois os vizinhos na ordem de entrada. */
  nos: NoParaODesenho[];
  arestas: ArestaParaODesenho[];
  /** Ligações que ficaram de fora por não ter nó no layout (omitidas, ausentes ou do centro com ele mesmo). */
  descartadas: number;
};

/** Inverte o eixo y sem produzir `-0` (o zero negativo reprova `toEqual` e confunde quem lê o dado). */
function inverterY(y: number): number {
  return y === 0 ? 0 : -y;
}

/**
 * Monta nós e arestas. O layout tem y para baixo (pixels de tela); o Sigma tem y para cima, então
 * o y é invertido aqui e o desenho sai como o layout o planejou (primeiro setor no topo, sentido
 * horário). Vizinho repetido vira um nó e uma aresta só (a primeira Ligação, a de maior prioridade,
 * vale): o grafo do Sigma não admite aresta paralela.
 */
export function montarDadosDoDesenho({
  layout,
  ligacoes,
  centroId,
  rotuloDoCentro,
  tipoDoCentro,
}: {
  layout: LayoutDoDesenho;
  ligacoes: readonly LigacaoDoDesenho[];
  centroId: string;
  rotuloDoCentro: string;
  tipoDoCentro: TipoDoCentro;
}): DadosDoDesenho {
  const posicaoPorId = new Map<string, PosicaoDoNo>(layout.posicoes.map((p) => [p.id, p]));
  const centro = posicaoPorId.get(centroId);

  const nos: NoParaODesenho[] = [];
  if (centro) {
    nos.push({
      id: centroId,
      rotulo: rotuloDoCentro,
      tipo: tipoDoCentro,
      x: centro.x,
      y: inverterY(centro.y),
      tamanho: TAMANHO_DO_CENTRO,
    });
  }

  const arestas: ArestaParaODesenho[] = [];
  const vistos = new Set<string>();
  let descartadas = 0;
  for (const ligacao of ligacoes) {
    const posicao = posicaoPorId.get(ligacao.id);
    if (!centro || !posicao || ligacao.id === centroId) {
      descartadas += 1;
      continue;
    }
    if (vistos.has(ligacao.id)) continue;
    vistos.add(ligacao.id);
    nos.push({
      id: ligacao.id,
      rotulo: ligacao.rotulo,
      tipo: ligacao.tipo,
      x: posicao.x,
      y: inverterY(posicao.y),
      tamanho: TAMANHO_DO_NO,
    });
    arestas.push({ de: centroId, para: ligacao.id, origem: ligacao.origem });
  }
  return { nos, arestas, descartadas };
}
