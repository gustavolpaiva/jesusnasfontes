// O nó da visão das ligações (plano 03-44; MAPA-06, MAPA-07, D-21, D-22; 03-UI-SPEC §6): o que o
// servidor entrega ao cliente de cada vizinho do desenho — o suficiente para desenhá-lo, para listá-lo
// (a via de teclado e de leitor de tela) e para abri-lo. Tipo puro, sem React e sem banco: o desenho e
// a lista leem o MESMO nó, então os dois mostram sempre as mesmas ligações. Nome e título são dado não
// confiável: só viajam e só entram na tela como texto.

import type { OrigemDaLigacaoProps } from "@/components/mapa/origem-da-ligacao";
import type { TipoDeNo as SetorDoDesenho, TipoDoCentro } from "@/modules/mapa/layout-concentrico";

/** Um vizinho do nó central, já com a prioridade que decide se entra no corte do desenho. */
export type NoDaVisao = {
  /** Único na visão: o desenho e a lista se casam por ele. Nunca igual ao id do centro. */
  id: string;
  /** O nome que o desenho rotula e a lista mostra. */
  rotulo: string;
  /** O setor do layout concêntrico (a ordem fixa Paralelas, Referências cruzadas, Pessoas, ...). */
  setor: SetorDoDesenho;
  /** O tipo em palavras, para o detalhe ("Pessoa", "Paralela", "Passagem"). */
  tipoLegivel: string;
  /** O título do grupo da lista dos nós ("Paralelas", "Mateus", ...). */
  grupo: string;
  /** A prioridade do corte (03-33): extraídas primeiro, depois votos, depois `chave`. */
  origem: "extraida" | "inferida";
  votos: number | null;
  chave: number;
  /** Para onde o link "Abrir {nome}" e a linha da lista levam. */
  href: string;
  /** A meta da linha da lista (o título da seção, o evento), quando há. */
  meta?: string;
  /** O par visual de origem da Ligação (D-16), o mesmo da lista de ligações. */
  chip: OrigemDaLigacaoProps;
};

/** O nó central da visão: a Passagem aberta ou o nó de entorno (Pessoa, Lugar, Tema ou Fonte). */
export type CentroDaVisao = {
  id: string;
  rotulo: string;
  tipo: TipoDoCentro;
};

/** O id do nó central: fixo, e nenhum vizinho o usa (os dos vizinhos levam o prefixo do tipo). */
export const ID_DO_CENTRO = "centro";
