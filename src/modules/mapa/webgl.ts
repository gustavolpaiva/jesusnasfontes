// Detecção de WebGL2 do desenho (plano 03-43; MAPA-07, D-22; 03-UI-SPEC §6 "Quedas para a lista").
// O Sigma 4.0.6 tem 19 dias e o que ele faz sem WebGL2 NÃO foi medido; por isso a detecção é nossa
// e acontece ANTES de construí-lo: sem contexto, o desenho nem tenta e a tela cai para a lista com
// o motivo `sem-webgl2`. Função pura (o `document` entra injetado), sem sigma e sem graphology.

/** O mínimo que a detecção usa de um `document`: criar um canvas e pedir o contexto `webgl2`. */
export type DocumentoComCanvas = {
  createElement(tag: "canvas"): { getContext(contexto: "webgl2"): unknown };
};

/**
 * Diz se o aparelho abre um contexto WebGL2. Nunca lança: contexto nulo, `getContext` que lança
 * (política do navegador, GPU em lista negra) e `createElement` que lança valem todos `false`.
 */
export function suportaWebgl2(doc: DocumentoComCanvas): boolean {
  try {
    return doc.createElement("canvas").getContext("webgl2") != null;
  } catch {
    return false;
  }
}

/**
 * Por que o desenho cai para a lista (03-UI-SPEC §6 "Quedas para a lista"): `sem-webgl2` (o aparelho
 * não abre o contexto), `falha-de-carga` (o pedaço do Sigma não carregou), `erro` (o construtor ou
 * a montagem do grafo lançou) e `contexto-perdido` (o aparelho tomou o contexto de volta).
 */
export type MotivoDaFalha = "sem-webgl2" | "falha-de-carga" | "erro" | "contexto-perdido";
