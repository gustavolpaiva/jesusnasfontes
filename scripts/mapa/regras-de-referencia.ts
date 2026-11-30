// Regras de borda da carga de referência do Mapa (plano 03-17, D-10, D-11, Pitfalls 5 e 6). Funções PURAS: sem banco, sem
// arquivo, sem rede. A carga (`carregar-referencia.ts`) lê os dados e chama estas funções; o teste de unidade as cobre à parte.

/** Os três estados da fala de Jesus por versículo (D-10). */
export const ESTADOS_DE_FALA = ["jesus", "parcial", "nao"] as const;
export type EstadoDeFala = (typeof ESTADOS_DE_FALA)[number];

/** Erro nosso da carga de referência: a mensagem é só rótulo e chave de versículo, nunca valor de dado. */
export class ErroDeReferencia extends Error {
  constructor(mensagem: string) {
    super(mensagem);
    this.name = "ErroDeReferencia";
  }
}

export const ehEstadoDeFala = (v: unknown): v is EstadoDeFala =>
  (ESTADOS_DE_FALA as readonly unknown[]).includes(v);

function conferirEstado(estado: unknown): asserts estado is EstadoDeFala {
  if (!ehEstadoDeFala(estado)) throw new ErroDeReferencia("estado de fala fora dos três valores");
}

/**
 * O estado de fala do versículo EXIBIDO quando outro versículo mora dentro dele (Mc 5:19 dentro de Mc 5:18 na Bíblia
 * Livre): o texto mostrado é a soma dos dois, então só vale `jesus` se os dois são `jesus` e `nao` se os dois são `nao`;
 * qualquer outra combinação é `parcial`. Sem versículo mesclado, o próprio estado.
 */
export function falaDoVersiculoExibido(
  estadoDaChave: EstadoDeFala,
  estadoDoMesclado?: EstadoDeFala,
): EstadoDeFala {
  conferirEstado(estadoDaChave);
  if (estadoDoMesclado === undefined) return estadoDaChave;
  conferirEstado(estadoDoMesclado);
  return estadoDaChave === estadoDoMesclado ? estadoDaChave : "parcial";
}

export type EntradaDosAusentes = {
  /** Chaves de TODOS os versículos dos quatro evangelhos no texto (`acervo.versiculo`). */
  versiculosDosEvangelhos: Iterable<number>;
  /** Chaves que têm grego no derivado do MACULA. */
  comGrego: Iterable<number>;
  /** A lista fechada dos ausentes da edição crítica (origem fixada). */
  esperados: Iterable<number>;
};

export type ResultadoDosAusentes = {
  /** Verdadeiro só quando o conjunto sem grego é IGUAL à lista esperada e nada está fora do texto. */
  ok: boolean;
  /** Os versículos do texto sem grego (o que vira `mapa_grego_ausente`), ordenados. */
  ausentes: number[];
  /** Sem grego e FORA da lista: reprova (Pitfall 5). */
  inesperados: number[];
  /** Na lista, mas com grego: reprova (a lista diz uma coisa e o derivado outra). */
  esperadosComGrego: number[];
  /** Na lista, mas fora do texto: não haveria onde gravar o ausente. */
  esperadosForaDoTexto: number[];
  /** Com grego, mas fora do texto: o par versículo-lema não teria a quem ligar. */
  comGregoForaDoTexto: number[];
};

const ordenado = (conjunto: Iterable<number>): number[] => [...conjunto].sort((a, b) => a - b);

/**
 * Confere a lista fechada dos ausentes do grego crítico (D-11, Pitfall 5): o conjunto de versículos dos evangelhos sem
 * grego tem de ser IGUAL à lista esperada. Devolve todas as divergências de uma vez, sem esconder uma pela outra.
 */
export function conferirAusentes(entrada: EntradaDosAusentes): ResultadoDosAusentes {
  const texto = new Set(entrada.versiculosDosEvangelhos);
  const grego = new Set(entrada.comGrego);
  const esperados = new Set(entrada.esperados);

  const ausentes = ordenado([...texto].filter((v) => !grego.has(v)));
  const inesperados = ausentes.filter((v) => !esperados.has(v));
  const esperadosComGrego = ordenado([...esperados].filter((v) => grego.has(v)));
  const esperadosForaDoTexto = ordenado([...esperados].filter((v) => !texto.has(v)));
  const comGregoForaDoTexto = ordenado([...grego].filter((v) => !texto.has(v)));
  return {
    ok:
      inesperados.length === 0 &&
      esperadosComGrego.length === 0 &&
      esperadosForaDoTexto.length === 0 &&
      comGregoForaDoTexto.length === 0,
    ausentes,
    inesperados,
    esperadosComGrego,
    esperadosForaDoTexto,
    comGregoForaDoTexto,
  };
}
