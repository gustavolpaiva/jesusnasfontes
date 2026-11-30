// Leitura SEGURA de uma entrada de zip de terceiro (T-03-13), em memória: teto de bytes descompactados, só a
// entrada pedida é inflada e nome com `..` ou absoluto é recusado. O tamanho DECLARADO no diretório central é
// conferido no filtro do `fflate`, ANTES de qualquer inflação — é isso que recusa o zip bomb sem inflar (o
// `fflate` aloca o buffer de saída pelo tamanho declarado, então recusar antes é o que protege) — e o tamanho
// REAL do conteúdo é conferido de novo depois, porque cabeçalho de terceiro não é prova. Sem disco, sem rede.

import { type UnzipFileFilter, unzipSync } from "fflate";

export class ErroZip extends Error {
  constructor(mensagem: string) {
    super(mensagem);
    this.name = "ErroZip";
  }
}

/**
 * Teto de bytes descompactados no TOTAL: como só a entrada pedida é inflada, a entrada pedida é o total. O
 * maior bruto da fase (verses.json do Theographic, 37 MB) cabe com folga.
 */
export const TETO_ZIP_BYTES = 64 * 1024 * 1024;

/** Nome de entrada seguro: sem `..`, não absoluto (Unix ou Windows), sem caractere nulo, não vazio. */
function nomeSeguro(entrada: string): boolean {
  if (entrada.length === 0) return false;
  if (entrada.includes("..")) return false;
  if (entrada.startsWith("/") || entrada.startsWith("\\")) return false;
  if (/^[A-Za-z]:/.test(entrada)) return false;
  if (entrada.includes("\0")) return false;
  return true;
}

export type OpcoesZip = {
  /** Teto de bytes descompactados desta leitura (o padrão é `TETO_ZIP_BYTES`). */
  teto?: number;
};

/**
 * Devolve o conteúdo inflado da ÚNICA entrada pedida. Recusa, na ordem: nome de entrada perigoso, tamanho
 * declarado acima do teto (sem inflar), entrada ausente e tamanho real acima do teto (depois de inflar).
 */
export function lerEntradaDoZip(
  zip: Uint8Array,
  entrada: string,
  opcoes: OpcoesZip = {},
): Uint8Array {
  const teto = opcoes.teto ?? TETO_ZIP_BYTES;
  if (teto < 1) throw new ErroZip("teto de bytes descompactados deve ser positivo");
  if (!nomeSeguro(entrada))
    throw new ErroZip(`nome de entrada recusado: ${entrada} (caminho com .. ou absoluto)`);

  let achou = false;
  // O filtro roda antes de qualquer inflação: devolve false para tudo que não é a entrada pedida (essas
  // entradas nunca são infladas) e lança pela declaração de tamanho da entrada pedida.
  const filtro: UnzipFileFilter = (arquivo) => {
    if (arquivo.name !== entrada) return false;
    achou = true;
    if (arquivo.originalSize > teto)
      throw new ErroZip(
        `entrada ${entrada}: declara ${arquivo.originalSize} bytes, acima do teto de ${teto} bytes`,
      );
    return true;
  };
  const saida = unzipSync(zip, { filter: filtro });
  if (!achou) throw new ErroZip(`entrada ${entrada} não está no zip`);
  const conteudo = saida[entrada];
  if (!conteudo) throw new ErroZip(`entrada ${entrada} não veio do zip`);
  // Cabeçalho não é prova: o tamanho real é conferido de novo, depois de inflar.
  if (conteudo.byteLength > teto)
    throw new ErroZip(
      `entrada ${entrada}: inflou ${conteudo.byteLength} bytes, acima do teto de ${teto} bytes`,
    );
  return conteudo;
}
