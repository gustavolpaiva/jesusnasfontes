import { readFileSync } from "node:fs";

// Apoio aos testes que provam que um texto não aparece na saída do servidor.
// JNF_LOG_SERVIDOR é o caminho do log que o executor de e2e manda o servidor gravar.

export function lerLogServidor(): string {
  const caminho = process.env.JNF_LOG_SERVIDOR;
  if (!caminho) throw new Error("JNF_LOG_SERVIDOR não definido: rode pelo executor de e2e");
  return readFileSync(caminho, "utf8");
}

export function procurarNoLog(texto: string): boolean {
  return lerLogServidor().includes(texto);
}

const normalizarParaBusca = (t: string) =>
  t
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");

/**
 * `marca` aparece em `texto` em QUALQUER forma: literal, sem distinção de caixa, codificada na URL (também sem caixa, `%2f` x `%2F`), ou
 * normalizada (sem acento, sem pontuação). Marca curta demais não é detectável (erro, nunca "não achou").
 */
export function vazaEm(texto: string, marca: string): boolean {
  if (marca.length < 8) throw new Error("marca curta demais para detectar");
  let decodificado = texto;
  try {
    decodificado = decodeURIComponent(texto);
  } catch {
    // texto com `%` solto: segue só com o bruto
  }
  const bruto = `${texto}\n${decodificado}`;
  const codificada = encodeURIComponent(marca);
  return (
    bruto.includes(marca) ||
    bruto.toLowerCase().includes(marca.toLowerCase()) ||
    bruto.toLowerCase().includes(codificada.toLowerCase()) ||
    normalizarParaBusca(bruto).includes(normalizarParaBusca(marca))
  );
}

/** O log do servidor tem `marca` em qualquer forma de `vazaEm` (caixa trocada, codificada, normalizada). */
export function procurarNoLogEmQualquerForma(marca: string): boolean {
  return vazaEm(lerLogServidor(), marca);
}
