import type { PortaDeEmbeddings } from "./porta-embeddings";

// O CONTROLE NEGATIVO de embeddings (plano 04-20, ASST-04): `embaralharConsultas` embrulha a porta de embeddings e
// responde à consulta i com o vetor da consulta π(i), numa permutação SEM ponto fixo e com semente fixa — quem usa o
// braço vetorial com ela acha parágrafos ERRADOS. É o instrumento que dá à medição do SP-10 (planos 04-28 e 04-41)
// poder de recusa: sem ele, uma medição que aprovasse qualquer braço passaria sem ninguém notar.
//
// NUNCA usado em produção: só testes e o script do SP-10 o importam. Nada aqui lê o ambiente, toca a rede ou conhece
// chave: tudo passa pela porta embrulhada. A pergunta não é registrada (PRIV-04, D-19) nem sai deste módulo.

/** Texto fixo e fora da lista quando não há permutação possível nem texto a escolher: nunca o vetor da própria consulta. */
const TEXTO_DESCONHECIDO = "controle negativo de embaralhamento";

/** Gerador determinístico (mulberry32): a semente fixa torna a permutação reproduzível. */
function sorteio(semente: number): () => number {
  let s = semente >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Permutação SEM PONTO FIXO, semeada: a conjugação de uma rotação (um n-ciclo) por um embaralhamento de
 * Fisher-Yates. π(i) = σ((σ⁻¹(i) + 1) mod n) nunca devolve i para n ≥ 2 — não depende de sorte para isso.
 */
function permutacaoSemPontoFixo(n: number, aleatorio: () => number): number[] {
  const sigma = Array.from({ length: n }, (_, i) => i);
  for (let i = n - 1; i > 0; i--) {
    const j = Math.floor(aleatorio() * (i + 1));
    const troca = sigma[i];
    sigma[i] = sigma[j] as number;
    sigma[j] = troca as number;
  }
  const inverso = Array.from({ length: n }, () => 0);
  for (let i = 0; i < n; i++) inverso[sigma[i] as number] = i;
  return Array.from({ length: n }, (_, i) => {
    const posicao = (inverso[i] as number) + 1;
    return sigma[posicao % n] as number;
  });
}

/**
 * A porta embrulhada: `embutir` troca cada texto da chamada pelo texto da consulta com que ele foi embaralhado, numa
 * CHAMADA só à porta de baixo (os vetores voltam na ordem do pedido, cada um o vetor de OUTRA consulta).
 *
 * - consultas com texto REPETIDO são DEDUPLICADAS antes da permutação (correção pós-Codex, achado 3): a lista
 *   ["Pilatos", "Pilatos"] tem UMA consulta distinta — permutar índices mandaria o próprio texto e devolveria o
 *   vetor CORRETO com cara de embaralhado, anulando o controle negativo;
 * - consulta CONHECIDA (está na lista deduplicada, com duas ou mais distintas): o vetor da consulta π(i), sempre
 *   OUTRA — o derangement é garantido pela construção (permutação sem ponto fixo sobre textos distintos) e uma
 *   guarda de defesa cai no fallback se a construção um dia quebrar;
 * - consulta DESCONHECIDA: o vetor de um texto AO ACASO da lista (ela não está na lista, nunca é o vetor dela);
 * - menos de DUAS consultas distintas: sem derangement possível, todo mundo cai no fallback declarado
 *   `TEXTO_DESCONHECIDO` — nunca o vetor da própria consulta.
 */
export function embaralharConsultas(
  porta: PortaDeEmbeddings,
  consultas: readonly string[],
  semente: number,
): PortaDeEmbeddings {
  const distintos = [...new Set(consultas)];
  const m = distintos.length;
  const permutacao = m >= 2 ? permutacaoSemPontoFixo(m, sorteio(semente)) : [];

  const embaralhado = (texto: string): string => {
    const i = distintos.indexOf(texto);
    if (i < 0) {
      // consulta desconhecida: um texto ao acaso da lista — nunca o vetor dela (ela não está na lista)
      return m <= 1 ? TEXTO_DESCONHECIDO : (distintos[Math.floor(Math.random() * m)] as string);
    }
    if (m <= 1) return TEXTO_DESCONHECIDO;
    const alvo = distintos[permutacao[i] as number] as string;
    // derangement garantido: π(i) ≠ i sobre textos distintos; a guarda é defesa em profundidade
    return alvo !== texto ? alvo : TEXTO_DESCONHECIDO;
  };

  return {
    id: porta.id,
    modelo: porta.modelo,
    dimensao: porta.dimensao,
    async embutir(textos, sinal) {
      return porta.embutir(
        textos.map(embaralhado),
        sinal,
      );
    },
  };
}
