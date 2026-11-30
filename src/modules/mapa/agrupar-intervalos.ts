import { decompor } from "@/modules/referencias";

// Intervalos de versículos contíguos do entorno de um nó (plano 03-33; MAPA-05; 03-UI-SPEC §5.6):
// versículos consecutivos do mesmo nó e da mesma origem viram UM intervalo ("Mateus 3:13-17"),
// nunca uma linha por versículo. Salto de versículo ou mudança de origem quebra. Atravessar
// capítulo só junta quando o versículo é o último do capítulo e o primeiro do seguinte — por
// isso a função recebe `ultimoVersiculoDoCapitulo` injetada (o espaço de chaves da tabela de
// livros, o mesmo critério do endereço da Passagem): sem o último versículo declarado, nada
// atravessa capítulo (lado seguro). Módulo puro: sem banco, sem dependência, determinístico.

/** O último versículo do capítulo no espaço de chaves, ou null quando o capítulo não é conhecido. */
export type UltimoVersiculoDoCapitulo = (livro: number, capitulo: number) => number | null;

/** Um versículo ligado ao nó, com a identidade da origem (quem chama compõe o discriminante). */
export type VersiculoDeOrigem<T> = { chave: number; origem: T };

/** Um intervalo de versículos contíguos de uma mesma origem. */
export type IntervaloDeOrigem<T> = { inicio: number; fim: number; origem: T };

/** O próximo versículo continua o intervalo que termina em `fim`? */
function contiguo(fim: number, proximo: number, ultimo: UltimoVersiculoDoCapitulo): boolean {
  if (proximo <= fim) return proximo === fim; // repetido na mesma origem junta; fora de ordem, não
  const a = decompor(fim);
  const b = decompor(proximo);
  if (a.livro !== b.livro) return false;
  if (a.capitulo === b.capitulo) return b.versiculo === a.versiculo + 1;
  // Cruzar capítulo: só o último versículo de um capítulo cola no primeiro do seguinte.
  if (b.capitulo !== a.capitulo + 1 || b.versiculo !== 1) return false;
  return ultimo(a.livro, a.capitulo) === a.versiculo;
}

/**
 * Agrupa os versículos por origem e contiguidade. A entrada é ordenada por chave (a ordem de
 * saída é a canônica) e não é alterada; versículo repetido na mesma origem entra uma vez. A
 * origem é comparada por identidade (`Object.is`): quem chama decide o que conta como "a mesma
 * origem" (a consulta do entorno inclui o estado de revisão, para o chip nunca misturar rótulos).
 */
export function agruparIntervalos<T>(
  linhas: readonly VersiculoDeOrigem<T>[],
  ultimoVersiculoDoCapitulo: UltimoVersiculoDoCapitulo,
): IntervaloDeOrigem<T>[] {
  const ordenadas = [...linhas].sort((x, y) => x.chave - y.chave);
  const intervalos: IntervaloDeOrigem<T>[] = [];
  for (const linha of ordenadas) {
    const atual = intervalos[intervalos.length - 1];
    if (
      atual !== undefined &&
      Object.is(atual.origem, linha.origem) &&
      contiguo(atual.fim, linha.chave, ultimoVersiculoDoCapitulo)
    ) {
      if (linha.chave > atual.fim) atual.fim = linha.chave;
      continue;
    }
    intervalos.push({ inicio: linha.chave, fim: linha.chave, origem: linha.origem });
  }
  return intervalos;
}
