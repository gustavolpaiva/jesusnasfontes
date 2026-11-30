// Layout concêntrico do desenho das ligações (plano 03-34; MAPA-07, D-22; 03-UI-SPEC §6, itens 3
// e 4). Função pura e determinística: sem Sigma, sem graphology, sem animação, sem física e sem
// aleatoriedade — a pesquisa rejeitou força dirigida para 40 nós (não determinística, ponto inicial
// obrigatório) e o concêntrico dá a garantia de 44 px entre centros (UI-01) por conta, não por
// esperança. O nó central fica em (0,0); os vizinhos vão para o anel interno (os primeiros por
// prioridade) e para o externo (os demais), setores por tipo na ordem fixa Paralelas, Referências
// cruzadas, Pessoas, Lugares, Temas e Fontes e, dentro do setor, ordem estável por id, começando
// em -90° (topo) no sentido horário. O que não cabe com 44 px de corda no anel externo vai para
// `omitidos` (a tela mostra a nota; nunca sobrepõe). Mesmo conjunto de nós, mesmo desenho, sempre:
// a conferência visual compara capturas.

/** O alvo de toque (UI-01): a menor distância admitida entre os centros de dois nós, em px. */
export const ALVO_DE_TOQUE_PX = 44;

/** A ordem fixa dos setores de tipo dentro de cada anel (D-22; 03-UI-SPEC §6.3). */
export const ORDEM_DOS_TIPOS = [
  "paralela",
  "referenciaCruzada",
  "pessoa",
  "lugar",
  "tema",
  "fonte",
] as const;

/** O tipo de um nó vizinho do desenho (a lista fechada dos setores). */
export type TipoDeNo = (typeof ORDEM_DOS_TIPOS)[number];

/** O centro pode ser a Passagem aberta ou um nó de entorno (Pessoa, Lugar, Tema ou Fonte). */
export type TipoDoCentro = TipoDeNo | "passagem";

/** Um nó vizinho, já cortado e ordenado por prioridade por quem chama (plano 03-33). */
export type NoDoDesenho = { id: string; tipo: TipoDeNo };

/** O nó central do desenho. */
export type CentroDoDesenho = { id: string; tipo: TipoDoCentro };

/**
 * A posição calculada de um nó: `anel` 0 é o centro, 1 o interno, 2 o externo; `pxX`/`pxY` são os
 * pixels no quadro; `x`/`y` são as coordenadas do grafo (os px em relação ao centro do quadro,
 * divididos pelo raio externo), o formato que o Sigma espera.
 */
export type PosicaoDoNo = {
  id: string;
  x: number;
  y: number;
  anel: 0 | 1 | 2;
  pxX: number;
  pxY: number;
};

/** O desenho calculado e os ids que não couberam com a garantia de 44 px (a tela mostra a nota). */
export type LayoutDoDesenho = { posicoes: PosicaoDoNo[]; omitidos: string[] };

/** O teto de nós do desenho (D-22): a função recebe só o corte, mas limita internamente (T-03-49). */
const LIMITE_DO_DESENHO = 40;

// A quebra de 768 px da UI-SPEC é da LARGURA DA TELA; a função recebe o quadro do desenho. No
// cenário de referência do plano a tela de 768 px dá o quadro de 704 px (o recheio lateral da
// página), então a quebra aqui é de 704 px do quadro: abaixo, 8 e 16 nós e margem 24; nela e
// acima, 14 e 26 e margem 32 (03-UI-SPEC §6.4 e o AUTO-DECISION do quadro de 312 px).
const LARGURA_DA_QUEBRA_PX = 704;
const ANEL_INTERNO_PEQUENO = 8;
const ANEL_EXTERNO_PEQUENO = 16;
const ANEL_INTERNO_GRANDE = 14;
const ANEL_EXTERNO_GRANDE = 26;
const MARGEM_PEQUENA_PX = 24;
const MARGEM_GRANDE_PX = 32;

/** A fração do raio externo em que o anel interno fica, no mínimo (D-22). */
const FRACAO_DO_ANEL_INTERNO = 0.55;

/** O menor raio em que `quantidade` nós igualmente espaçados ficam a ao menos 44 px de corda. */
function raioMinimoPara44(quantidade: number): number {
  if (quantidade < 2) return 0;
  return ALVO_DE_TOQUE_PX / 2 / Math.sin(Math.PI / quantidade);
}

/** Quantos dos `maximo` nós cabem no anel de `raio` com a corda de 44 px garantida. */
function quantosCabemNoAnel(raio: number, maximo: number): number {
  let cabem = maximo;
  while (cabem > 0 && raio < raioMinimoPara44(cabem)) cabem--;
  return cabem;
}

/** Ordem estável dentro do anel: setor de tipo na ordem fixa, depois id (D-22). */
function compararDentroDoAnel(a: NoDoDesenho, b: NoDoDesenho): number {
  const setorA = ORDEM_DOS_TIPOS.indexOf(a.tipo);
  const setorB = ORDEM_DOS_TIPOS.indexOf(b.tipo);
  if (setorA !== setorB) return setorA - setorB;
  if (a.id < b.id) return -1;
  if (a.id > b.id) return 1;
  return 0;
}

/**
 * Calcula o desenho uma vez, sem animação e sem física (D-22). `nos` já vem cortado e ordenado por
 * prioridade (extraídas primeiro, depois votos); a função só distribui: os primeiros `nInterno`
 * para o anel interno, os demais para o externo, reduzindo o externo (e devolvendo `omitidos`)
 * quando o raio não comporta 44 px de corda.
 */
export function calcularLayout({
  centro,
  nos,
  larguraPx,
  alturaPx,
}: {
  centro: CentroDoDesenho;
  nos: NoDoDesenho[];
  larguraPx: number;
  alturaPx: number;
}): LayoutDoDesenho {
  const pequeno = larguraPx < LARGURA_DA_QUEBRA_PX;
  const nInterno = pequeno ? ANEL_INTERNO_PEQUENO : ANEL_INTERNO_GRANDE;
  const nExterno = pequeno ? ANEL_EXTERNO_PEQUENO : ANEL_EXTERNO_GRANDE;
  const margem = pequeno ? MARGEM_PEQUENA_PX : MARGEM_GRANDE_PX;
  const raioExterno = Math.min(larguraPx, alturaPx) / 2 - margem;
  const centroX = larguraPx / 2;
  const centroY = alturaPx / 2;
  const posicaoDoCentro: PosicaoDoNo = {
    id: centro.id,
    x: 0,
    y: 0,
    anel: 0,
    pxX: centroX,
    pxY: centroY,
  };

  // Quadro degenerado: não há raio para nenhum anel; só o centro, tudo omitido (nunca sobrepõe).
  if (raioExterno <= 0) {
    return { posicoes: [posicaoDoCentro], omitidos: nos.map((no) => no.id) };
  }

  const considerados = nos.slice(0, LIMITE_DO_DESENHO);
  const alemDoLimite = nos.slice(LIMITE_DO_DESENHO).map((no) => no.id);
  const internos = considerados.slice(0, nInterno);
  const candidatosExternos = considerados.slice(nInterno, nInterno + nExterno);
  const alemDoAnel = considerados.slice(nInterno + nExterno).map((no) => no.id);

  // Se o raio externo não comporta 44 px de corda, o anel encolhe em nós, nunca em distância.
  const cabemNoExterno = quantosCabemNoAnel(raioExterno, candidatosExternos.length);
  const externos = candidatosExternos.slice(0, cabemNoExterno);
  const naoCouberam = candidatosExternos.slice(cabemNoExterno).map((no) => no.id);

  const raioInterno = Math.max(
    FRACAO_DO_ANEL_INTERNO * raioExterno,
    raioMinimoPara44(internos.length),
  );

  const posicoes: PosicaoDoNo[] = [posicaoDoCentro];
  const colocar = (lista: NoDoDesenho[], raio: number, anel: 1 | 2) => {
    const ordenados = [...lista].sort(compararDentroDoAnel);
    for (const [i, no] of ordenados.entries()) {
      // -90° é o topo; em tela (y para baixo), ângulo crescente é o sentido horário.
      const angulo = -Math.PI / 2 + (i * 2 * Math.PI) / ordenados.length;
      const pxX = centroX + raio * Math.cos(angulo);
      const pxY = centroY + raio * Math.sin(angulo);
      posicoes.push({
        id: no.id,
        x: (pxX - centroX) / raioExterno,
        y: (pxY - centroY) / raioExterno,
        anel,
        pxX,
        pxY,
      });
    }
  };
  colocar(internos, raioInterno, 1);
  colocar(externos, raioExterno, 2);

  return { posicoes, omitidos: [...alemDoLimite, ...alemDoAnel, ...naoCouberam] };
}
