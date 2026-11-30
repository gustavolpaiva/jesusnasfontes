// Ordem de prioridade das Ligações e o corte do desenho (plano 03-33; MAPA-05, MAPA-07, D-22;
// 03-UI-SPEC §4 "as cinco primeiras", §5 AUTO-DECISION e §6.4). A prioridade decide QUAIS
// ligações o desenho recebe e quais abrem cada grupo do painel: extraídas primeiro, depois por
// votos (nulos por último), depois a ordem canônica do texto. A LISTA do nó usa a ordem canônica
// por evangelho (outra finalidade, ver o AUTO-DECISION da UI-SPEC); esta prioridade é a do corte.
// Módulo puro: sem banco, sem dependência, estável e determinístico — mesmo conjunto, mesmo corte,
// sempre (a conferência visual compara capturas).

/** O que a prioridade lê de uma Ligação. `chave` é o desempate final: a ordem do texto. */
export type LigacaoDePrioridade = {
  origem: "extraida" | "inferida";
  votos: number | null;
  chave: number;
};

/**
 * Extraídas antes de inferidas; dentro da mesma origem, votos decrescentes com nulos por último;
 * empate resolve pela chave canônica (ordem do texto). Não altera a entrada; a ordenação é
 * estável, então o empate total mantém a ordem de entrada.
 */
export function ordenarPorPrioridade<T extends LigacaoDePrioridade>(ligacoes: readonly T[]): T[] {
  return [...ligacoes].sort((a, b) => {
    if (a.origem !== b.origem) return a.origem === "extraida" ? -1 : 1;
    if (a.votos !== null && b.votos !== null && a.votos !== b.votos) return b.votos - a.votos;
    if (a.votos === null && b.votos !== null) return 1; // nulos por último
    if (b.votos === null && a.votos !== null) return -1;
    return a.chave - b.chave;
  });
}

/** O resultado do corte: os nós que o desenho recebe e as contagens da frase da tela. */
export type CorteDoDesenho<T> = {
  /** Os nós do desenho, na ordem de prioridade; cada nó uma vez (o hub entra uma vez). */
  nos: T[];
  /** Nós distintos no total (antes do corte). */
  total: number;
  /** Nós no corte: o {n} de "O desenho mostra as {n} ligações mais fortes". */
  mostrados: number;
};

/**
 * O corte de D-22: os `limite` nós de maior prioridade, cada nó UMA vez (duas ligações ao mesmo
 * nó contam uma; fica a de maior prioridade, e a repetição não consome vaga). `limite` inválido
 * (não inteiro ou menor que 1) corta tudo: o desenho fica vazio e a lista segue completa.
 */
export function cortarParaDesenho<T extends LigacaoDePrioridade & { id: string }>(
  ligacoes: readonly T[],
  limite: number,
): CorteDoDesenho<T> {
  const teto = Number.isInteger(limite) && limite > 0 ? limite : 0;
  const vistos = new Set<string>();
  const distintos: T[] = [];
  for (const ligacao of ordenarPorPrioridade(ligacoes)) {
    if (vistos.has(ligacao.id)) continue;
    vistos.add(ligacao.id);
    distintos.push(ligacao);
  }
  const nos = distintos.slice(0, teto);
  return { nos, total: distintos.length, mostrados: nos.length };
}

/** A quebra de largura da TELA (03-UI-SPEC §6.4): abaixo de 768 px o desenho é o do celular. */
export const LARGURA_DA_QUEBRA_DO_DESENHO_PX = 768;
/** O teto do desenho no celular (24: 8 no anel interno, 16 no externo — o alvo de 44 px cabe). */
export const LIMITE_DO_DESENHO_ESTREITO = 24;
/** O teto do desenho em 768 px ou mais (40: 14 e 26; D-22). */
export const LIMITE_DO_DESENHO_LARGO = 40;

/**
 * Quantos nós o desenho recebe na largura da tela: 24 abaixo de 768 px, 40 de 768 px em diante.
 * Largura inválida (não finita ou negativa) cai no limite do celular: o desenho menor é o lado
 * seguro, e a lista (visão padrão) nunca é tocada.
 */
export function limiteDoDesenho(larguraPx: number): number {
  if (!Number.isFinite(larguraPx) || larguraPx < LARGURA_DA_QUEBRA_DO_DESENHO_PX) {
    return LIMITE_DO_DESENHO_ESTREITO;
  }
  return LIMITE_DO_DESENHO_LARGO;
}
