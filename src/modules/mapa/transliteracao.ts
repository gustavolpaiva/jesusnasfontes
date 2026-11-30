// Transliteração do lema grego para o rótulo de grupo da busca (plano 03-12, MAPA-03, D-11,
// 03-UI-SPEC "Tipografia"): ASCII minúsculo, sem macron e sem acento — "agape", "phileo", "logos",
// "rhema" — porque as três fontes hospedadas não têm vogais com macron (medido com fontTools no
// UI-SPEC) e o texto grego nunca é exibido ao Estudante (D-11). Função PURA e determinística, sem
// dependência; o mesmo esquema alimenta o arquivo de referência versionado
// (data/mapa-ia/transliteracao-referencia.tsv, gerado por
// scripts/mapa/gerar-referencia-transliteracao.ts) para a auditoria de outro fornecedor (plano 27)
// e como teste de regressão.
//
// Esquema (o popular em português, sem macron e sem acento; grego entra em NFC, saído da
// normalização do plano 03-11, e a saída casa ^[a-z]+$ por construção):
//  - eta e epsilon viram "e"; omega e omicron viram "o"; theta "th"; phi "ph"; chi "ch"; psi "ps";
//    xi "x"; sigma medial e sigma final viram "s"; gamma-gamma vira "ng" (angelos, spongos).
//  - upsilon vira "y", e "u" depois de alpha/epsilon/omicron (autos, euangelion, ouranos — inclusive
//    praus e prouparcho, onde a dialytika não muda a regra) e no INÍCIO da palavra (todo upsilon
//    inicial do grego leva espírito rude): huios, huper, hudor. DECISÃO do plano (υἱός): "huios".
//  - espírito rude (U+0314) no início vira "h" — na primeira vogal OU na segunda vogal do ditongo
//    inicial (huios, houtos, haima, heurisko, heis); espírito suave, acentos, dialytika e iota
//    subscrito (alpha-iota vira "a", eta-iota "e", omega-iota "o") caem. Fora do início, reprova
//    (não existe no grego real).
//  - rho com espírito rude vira "rh" (os 27 lemas do dado real com ῥ são todos iniciais; medido na auditoria do plano 03-27).
//  - maiúsculas de nome próprio minúsculam antes (christos, hierosolyma, herodes, thomas).
//  - DECISÃO documentada (o plano fixa só o gamma-gamma): gamma diante de kappa, xi e chi MANTÉM
//    "g" — anagke, salpigx, pharagx, splagchnon, elegcho — como no padrão das concordâncias.
//  - parênteses de terminação opcional do lema caem: mechris (de "méchri(s)"), houtos (de
//    "hoúto(s)").
//  - caractere sem regra reprova ALTO, nunca é ignorado em silêncio (ameaça T-03-20): por
//    construção a saída é ASCII e nenhum glifo fora das fontes chega à tela.

/** Letras base (após minúsculas e NFD) → transliteração. O restante das regras é contextual. */
const LETRAS: Readonly<Record<string, string>> = {
  "\u03b1": "a", // alpha
  "\u03b2": "b", // beta
  "\u03b3": "g", // gamma (a primeira de gamma-gamma vira "n" na hora)
  "\u03b4": "d", // delta
  "\u03b5": "e", // epsilon
  "\u03b6": "z", // zeta
  "\u03b7": "e", // eta
  "\u03b8": "th", // theta
  "\u03b9": "i", // iota
  "\u03ba": "k", // kappa
  "\u03bb": "l", // lambda
  "\u03bc": "m", // mu
  "\u03bd": "n", // nu
  "\u03be": "x", // xi
  "\u03bf": "o", // omicron
  "\u03c0": "p", // pi
  "\u03c1": "r", // rho (com espírito rude vira "rh")
  "\u03c3": "s", // sigma medial
  "\u03c2": "s", // sigma final
  "\u03c4": "t", // tau
  "\u03c5": "y", // upsilon ("u" no início e depois de alpha/epsilon/omicron)
  "\u03c6": "ph", // phi
  "\u03c7": "ch", // chi
  "\u03c8": "ps", // psi
  "\u03c9": "o", // omega
};

const ALPHA = "\u03b1";
const EPSILON = "\u03b5";
const OMICRON = "\u03bf";

const VOGAIS: ReadonlySet<string> = new Set([
  "\u03b1", // alpha
  "\u03b5", // epsilon
  "\u03b7", // eta
  "\u03b9", // iota
  "\u03bf", // omicron
  "\u03c5", // upsilon
  "\u03c9", // omega
]);

/**
 * Marcas combinantes do grego polytonic. Lidas só para o espírito rude; as demais caem: a saída não
 * tem acento nem macron, e o iota subscrito não vira letra. Marca fora desta lista reprova.
 */
const MARCAS: ReadonlySet<string> = new Set([
  "\u0313", // espírito suave (psili)
  "\u0314", // espírito rude (dasia) — a única lida
  "\u0301", // agudo (oxia/tonos)
  "\u0300", // grave (varia)
  "\u0342", // circunflexo (perispomeni)
  "\u0308", // dialytika
  "\u0345", // iota subscrito (ypogegrammeni)
  "\u0304", // macron
  "\u0306", // breve
]);

const ESPIRITO_RUDE = "\u0314";
const RHO = "\u03c1";
const GAMA = "\u03b3";
const UPSILON = "\u03c5";
const PARENTESE_ESQUERDO = "(";
const PARENTESE_DIREITO = ")";
/** Faixa dos Diacritical Marks combinantes (aqui, as marcas do grego). */
const INICIO_MARCAS = 0x0300;
const FIM_MARCAS = 0x036f;

/** Uma letra base e as marcas combinantes que a seguem (NFD). */
type Unidade = { base: string; marcas: string[] };

const hex = (caractere: string): string =>
  `U+${(caractere.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, "0")}`;

/** Minúscula, NFD e agrupada em unidades (base + marcas): idêntica na entrada NFC e na NFD. */
function decompor(lema: string): Unidade[] {
  const unidades: Unidade[] = [];
  for (const caractere of lema.toLowerCase().normalize("NFD")) {
    const ponto = caractere.codePointAt(0) ?? 0;
    if (ponto >= INICIO_MARCAS && ponto <= FIM_MARCAS) {
      const atual = unidades[unidades.length - 1];
      if (atual === undefined) throw new Error(`transliteracao: marca sem base: ${hex(caractere)}`);
      atual.marcas.push(caractere);
    } else {
      unidades.push({ base: caractere, marcas: [] });
    }
  }
  return unidades;
}

/** Próxima letra base a partir da posição (ignora parênteses), para a regra do gamma-gamma. */
function proximaLetra(unidades: readonly Unidade[], aPartirDe: number): string | undefined {
  for (let j = aPartirDe + 1; j < unidades.length; j++) {
    const base = unidades[j]?.base;
    if (base === undefined) break;
    if (base !== PARENTESE_ESQUERDO && base !== PARENTESE_DIREITO) return base;
  }
  return undefined;
}

const ehParentese = (base: string): boolean =>
  base === PARENTESE_ESQUERDO || base === PARENTESE_DIREITO;

/**
 * Translitera o lema grego (NFC de `normalizarGrego`, plano 03-11; NFD também serve — a função
 * decompõe a entrada) para o rótulo de grupo: ASCII minúsculo, sem macron e sem acento. Pura e
 * determinística. Caractere sem regra reprova alto; nunca devolve texto grego (D-11).
 */
export function transliterar(lema: string): string {
  if (lema.length === 0) throw new Error("transliteracao: lema vazio");
  const unidades = decompor(lema);

  for (const { base, marcas } of unidades) {
    if (ehParentese(base)) continue;
    if (LETRAS[base] === undefined)
      throw new Error(`transliteracao: caractere sem regra: ${hex(base)}`);
    for (const marca of marcas) {
      if (!MARCAS.has(marca)) throw new Error(`transliteracao: marca sem regra: ${hex(marca)}`);
    }
  }

  // O espírito rude só existe no início: na primeira vogal, ou na segunda vogal do ditongo inicial
  // (o upsilon-iota de "huios" e o omicron-upsilon de "houtos" carregam a marca). Em rho, o "rh"
  // sai na passagem abaixo. Espírito rude fora do início reprova: não existe no grego real.
  let comHInicial = false;
  for (const [i, unidade] of unidades.entries()) {
    if (!unidade.marcas.includes(ESPIRITO_RUDE)) continue;
    if (unidade.base === RHO) continue;
    const primeira = unidades[0];
    const noInicio =
      i === 0 ||
      (i === 1 && primeira !== undefined && VOGAIS.has(primeira.base) && VOGAIS.has(unidade.base));
    if (!noInicio) throw new Error("transliteracao: espirito rude fora do inicio da palavra");
    comHInicial = true;
  }

  let saida = comHInicial ? "h" : "";
  let primeiraLetra = true;
  let letraAnterior: string | null = null;
  for (const [i, { base, marcas }] of unidades.entries()) {
    if (ehParentese(base)) continue; // terminação opcional do lema: "mechri(s)", "hoto(s)"
    if (base === RHO && marcas.includes(ESPIRITO_RUDE)) {
      saida += "rh";
    } else if (base === GAMA && proximaLetra(unidades, i) === GAMA) {
      saida += "n"; // primeira gamma de gamma-gamma: angelos, euangelion, spongos
    } else if (base === UPSILON) {
      const viraU =
        primeiraLetra ||
        letraAnterior === ALPHA ||
        letraAnterior === EPSILON ||
        letraAnterior === OMICRON;
      saida += viraU ? "u" : "y";
    } else {
      const letra = LETRAS[base];
      if (letra === undefined) throw new Error(`transliteracao: caractere sem regra: ${hex(base)}`);
      saida += letra;
    }
    primeiraLetra = false;
    letraAnterior = base;
  }
  if (saida.length === 0) throw new Error("transliteracao: saida vazia (lema sem letras mapeadas)");
  return saida;
}
