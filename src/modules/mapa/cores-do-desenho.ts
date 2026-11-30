// Cores do desenho lidas dos tokens (plano 03-43; MAPA-07; 03-UI-SPEC "Cores do desenho (WebGL
// não lê CSS)"): o canvas não resolve `var(--token)`, então o componente lê `--ink` e
// `--rule-strong` com `getComputedStyle(document.documentElement)` no `mount` e de novo ao trocar
// de tema. Esta função só interpreta o que o estilo devolve; o `getComputedStyle` fica no
// componente. Sem sigma, sem graphology, sem DOM.

/** O mínimo que a leitura usa de um `CSSStyleDeclaration`. */
export type EstiloLegivel = { getPropertyValue(nome: string): string };

/** As cores que o canvas entende (hex ou `rgb()`), uma por elemento do desenho. */
export type CoresDoDesenho = {
  /** O nó, de todos os tipos (`--ink`). */
  no: string;
  /** A aresta, extraída ou inferida (`--rule-strong`); o traço, não a cor, diz qual é qual. */
  aresta: string;
  /** O rótulo do nó (`--ink`). */
  rotulo: string;
};

// O Sigma entende hex de 3, 4, 6 e 8 dígitos e rgb()/rgba(). Qualquer outra forma (var(),
// oklch(), nome de cor) o canvas não resolve de forma confiável: erro cedo, com o token no texto.
const HEX = /^#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;
const RGB = /^rgba?\(\s*[\d.]+%?\s*[, ]\s*[\d.]+%?\s*[, ]\s*[\d.]+%?\s*(?:[,/]\s*[\d.]+%?\s*)?\)$/i;

function lerToken(estilo: EstiloLegivel, token: string): string {
  const valor = estilo.getPropertyValue(token).trim();
  if (valor === "") {
    throw new Error(`Token de cor ausente: ${token}`);
  }
  if (!HEX.test(valor) && !RGB.test(valor)) {
    throw new Error(`O token ${token} não é uma cor que o canvas entende (hex ou rgb())`);
  }
  return valor;
}

/** Lê `--ink` e `--rule-strong`. Token ausente ou em forma que o canvas não entende lança. */
export function lerCoresDoDesenho(estilo: EstiloLegivel): CoresDoDesenho {
  const tinta = lerToken(estilo, "--ink");
  const filete = lerToken(estilo, "--rule-strong");
  return { no: tinta, aresta: filete, rotulo: tinta };
}
