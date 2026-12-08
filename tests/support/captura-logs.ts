import { readFileSync } from "node:fs";
import { vazou } from "./vazamento-do-texto";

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

/**
 * `marca` aparece em `texto` em QUALQUER forma de `vazou` (literal, caixa, Unicode, codificada na URL, esqueleto alfanumérico).
 * Marca curta demais não é detectável (erro, nunca "não achou").
 */
export function vazaEm(texto: string, marca: string): boolean {
  if (marca.length < 8) throw new Error("marca curta demais para detectar");
  return vazou(texto, marca);
}

/** O log do servidor tem `marca` em qualquer forma de `vazaEm` (caixa trocada, codificada, normalizada). */
export function procurarNoLogEmQualquerForma(marca: string): boolean {
  return vazaEm(lerLogServidor(), marca);
}
