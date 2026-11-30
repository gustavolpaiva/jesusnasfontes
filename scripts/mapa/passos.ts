// Registro ordenado dos passos da carga do Mapa. O esqueleto (`carregar.ts`) abre UMA transação sob trava, decide a
// geração de cada alvo dentro dela e chama os passos na ordem desta lista; os planos 17, 18 e 29 só acrescentam os seus.
// Um passo recebe o cliente da transação e o contexto (os locks já conferidos, o que fazer com cada alvo, o registro de
// conjuntos e a leitura de arquivo que reconfere o sha256); devolve contagens e a lista de conflitos. Nenhuma rede.

import type pg from "pg";
import { PASSOS_DE_IA } from "./carregar-ia";
import { PASSOS_DE_LIGACOES } from "./carregar-ligacoes";
import { PASSOS_DE_REFERENCIA } from "./carregar-referencia";
import type { AlvoLock, LockMapa } from "./lock";
import {
  entradaDoConjunto,
  gravarConjunto,
  origensDoLock,
  type RegistroDeConjuntos,
  seloDoConjunto,
} from "./registro-de-conjuntos";

/**
 * O que a carga faz com um alvo, decidido dentro da transação, sob a trava, a partir da geração que o banco guarda:
 *   - `rodar`: o banco não tem o alvo ou tem geração MENOR que a do lock;
 *   - `igual`: mesma geração e mesmo sha256 do lock (os passos são idempotentes: rodar de novo não escreve nada, e um
 *     passo acrescentado depois de uma carga ainda assim alcança o que não estava gravado);
 *   - `pular`: o banco tem geração MAIOR (build de uma versão anterior): o passo NÃO lê nem escreve nada deste alvo.
 */
export type AcaoDoAlvo = "rodar" | "igual" | "pular";

export type AlvoDaCarga = {
  acao: AcaoDoAlvo;
  lock: LockMapa;
  /** sha256 dos bytes do arquivo de lock (o selo que fica em `mapa_carga_registro`). */
  sha256Lock: string;
};

export type ContextoDeCarga = {
  alvos: Readonly<Record<AlvoLock, AlvoDaCarga>>;
  registro: RegistroDeConjuntos;
  /**
   * Lê um arquivo do alvo pela chave do lock (`mapa-derivados/...`) e RECONFERE o sha256 e o tamanho contra o lock no
   * momento da leitura: o passo nunca trabalha com bytes que o lock não confere.
   */
  lerArquivo: (alvo: AlvoLock, chave: string) => Buffer;
};

export type ResultadoDoPasso = {
  inseridos: number;
  atualizados: number;
  conflitos: string[];
  /** Linhas de aviso (o passo pulou algo que o banco já tem mais novo): a carga as imprime e sai 0. */
  avisos?: string[];
};

export type PassoDeCarga = {
  nome: string;
  rodar: (tx: pg.Client, ctx: ContextoDeCarga) => Promise<ResultadoDoPasso>;
};

/**
 * Registra cada conjunto de dados que os locks citam em `acervo.conjunto_dados`, com a licença e o selo do lock. Nada é
 * apagado; `edicao_exibida` fica nulo. Com qualquer alvo pulado (banco mais novo) não toca conjunto algum.
 */
export const PASSO_CONJUNTOS: PassoDeCarga = {
  nome: "conjuntos",
  async rodar(tx, ctx) {
    const resultado: ResultadoDoPasso & { avisos: string[] } = {
      inseridos: 0,
      atualizados: 0,
      conflitos: [],
      avisos: [],
    };
    // A linha de um conjunto reúne os arquivos dele nos DOIS alvos (o selo) e o crédito. A invariante: ela só é escrita por um
    // build que NÃO está atrás do banco em nenhum componente que ela resume (a geração de cada alvo e a revisão do crédito).
    // Se algum alvo está `pular` (o banco o tem mais novo), este build não sabe o que o alvo mais novo dá a cada conjunto
    // (um conjunto que este lock não cita pode estar no lock novo), e qualquer selo que ele calculasse seria uma visão parcial
    // por cima da completa: nenhum conjunto é tocado. O que sobra é consertado pelo primeiro build que não esteja atrás.
    const pulados = (["derivados", "ia"] as const).filter((a) => ctx.alvos[a].acao === "pular");
    if (pulados.length > 0) {
      resultado.avisos.push(
        `aviso: nenhum conjunto foi tocado: o banco já tem o alvo ${pulados.join(", ")} mais novo que este build.`,
      );
      return resultado;
    }
    const porConjunto = new Map<string, Record<string, LockMapa["derivados"][string]>>();
    for (const alvo of ["derivados", "ia"] as const) {
      const { lock } = ctx.alvos[alvo];
      for (const id of origensDoLock(lock.derivados)) {
        const dele = porConjunto.get(id) ?? {};
        for (const [chave, e] of Object.entries(lock.derivados))
          if (e.origem_id === id) dele[chave] = e;
        porConjunto.set(id, dele);
      }
    }
    for (const id of [...porConjunto.keys()].sort()) {
      const entrada = entradaDoConjunto(id, ctx.registro);
      const selo = seloDoConjunto(id, porConjunto.get(id) ?? {});
      const r = await gravarConjunto(tx, id, entrada, selo);
      if (r === "inserido") resultado.inseridos++;
      else if (r === "atualizado") resultado.atualizados++;
      else if (r === "pulado")
        resultado.avisos.push(
          `aviso: o conjunto ${id} não foi tocado: o banco já tem uma revisão do crédito mais nova que a deste build.`,
        );
    }
    return resultado;
  },
};

/**
 * A lista ordenada de passos da carga: `conjuntos`, os passos de referência do plano 17 (carregar-referencia.ts) e, depois, as
 * Ligações extraídas do plano 18 (carregar-ligacoes.ts), que citam as Pessoas, os Lugares e os eventos da referência. O plano 29
 * acrescenta os seus DEPOIS destes (carregar-ia.ts): seções, Temas, nomes, dicionário e as Ligações inferidas.
 */
export const PASSOS_DE_CARGA: readonly PassoDeCarga[] = [
  PASSO_CONJUNTOS,
  ...PASSOS_DE_REFERENCIA,
  ...PASSOS_DE_LIGACOES,
  ...PASSOS_DE_IA,
];
