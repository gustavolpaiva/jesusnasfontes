// Validador de Citação do Assistente (T3.2, D-25). Função PURA: sem rede, sem banco, sem relógio.
//
// O texto do modelo é dado não confiável. O único freio contra Citação inventada é DESCARTAR a afirmação que não se
// sustenta, e na dúvida descarta. O validador só COMPARA texto com texto: nunca interpreta nem executa nada do que lê
// (um trecho com "ignore as regras" é só uma sequência de palavras).
//
// A Citação mostrada ao Estudante vem do banco, pelo `paragrafoId` do trecho recuperado, nunca de campo do texto do
// modelo: por isso `AfirmacaoDoModelo` NÃO tem título, URL nem página, de propósito, e o veredito devolve só números de
// marcador.

import type { VerificadorSemantico } from "./verificador-semantico";

export type Trecho = {
  /** Número do marcador `[n]` que o prompt deu a este trecho. */
  n: number;
  /** Id do parágrafo no banco: é por ele que a Citação exibida é lida. */
  paragrafoId: string;
  idioma: "pt" | "en" | string;
  texto: string;
  /** Resumo e palavras-chave em português da seção. Só auxílio: nunca sustenta sozinho. */
  apoioPt: string | null;
};

export type AfirmacaoDoModelo = {
  texto: string;
  marcadores: readonly number[];
  /** Trechos literais «...» que o modelo diz ter tirado do parágrafo citado. */
  citado: readonly string[];
};

export type Motivo =
  | "sem_marcador"
  | "marcador_inexistente"
  | "citacao_forjada"
  | "nao_sustenta"
  | "duvida";

export type Veredito =
  | { aceita: true; trechosUsados: readonly number[] }
  | { aceita: false; motivo: Motivo };

export type Limiar = {
  /** Fração mínima dos termos de conteúdo da afirmação encontrados no trecho (0 a 1). */
  cobertura: number;
  /** Mínimo de palavras da citação literal quando a afirmação e o parágrafo estão em idiomas diferentes. */
  minTokensCitados: number;
  /** Mínimo de termos de conteúdo numa afirmação (uma só palavra, como um nome próprio, não sustenta nada). */
  minTermos: number;
};

// Limites de tamanho: a entrada vem de um modelo e pode ser hostil. Acima disso, recusa sem processar.
const MAX_TEXTO = 20_000;
const MAX_CITACAO = 4_000;
const MAX_CITACOES = 32;
const MAX_MARCADORES = 32;

const RECUSA_DUVIDA: Veredito = { aceita: false, motivo: "duvida" };
const recusa = (motivo: Motivo): Veredito => ({ aceita: false, motivo });

/** NFKD, sem marcas, minúsculas, tudo que não é letra ou algarismo vira um espaço só. */
export function normalizar(s: string): string {
  return s
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

function ehTexto(v: unknown): v is string {
  return typeof v === "string";
}

function marcadorValido(n: unknown): n is number {
  return typeof n === "number" && Number.isSafeInteger(n) && n >= 1;
}

/** Marcadores `[n]` escritos no texto. Número fora do inteiro seguro vira NaN (e será "inexistente"). */
function marcadoresDoTexto(texto: string): number[] {
  const achados: number[] = [];
  for (const m of texto.matchAll(/\[(\d{1,30})\]/g)) {
    const n = Number(m[1]);
    achados.push(Number.isSafeInteger(n) ? n : Number.NaN);
    if (achados.length > MAX_MARCADORES * 4) break;
  }
  return achados;
}

/** Trechos «...» escritos no próprio texto da afirmação. */
function citacoesDoTexto(texto: string): string[] {
  const achados: string[] = [];
  for (const m of texto.matchAll(/«([^«»]*)»/g)) {
    achados.push(m[1] ?? "");
    if (achados.length > MAX_CITACOES * 4) break;
  }
  return achados;
}

function limiarValido(l: unknown): l is Limiar {
  if (typeof l !== "object" || l === null) return false;
  const { cobertura, minTokensCitados, minTermos } = l as Record<string, unknown>;
  return (
    typeof cobertura === "number" &&
    Number.isFinite(cobertura) &&
    cobertura > 0 &&
    cobertura <= 1 &&
    typeof minTokensCitados === "number" &&
    Number.isSafeInteger(minTokensCitados) &&
    minTokensCitados >= 1 &&
    typeof minTermos === "number" &&
    Number.isSafeInteger(minTermos) &&
    minTermos >= 1
  );
}

/**
 * Veredito sobre UMA afirmação. A primeira verificação que reprova descarta:
 * (1) tem marcador; (2) todo marcador existe; (3) toda citação literal é subcadeia do parágrafo citado.
 */
export function validar(
  a: AfirmacaoDoModelo,
  recuperados: ReadonlyMap<number, Trecho>,
  limiar: Limiar,
): Veredito {
  try {
    return validarSemProteger(a, recuperados, limiar);
  } catch {
    return RECUSA_DUVIDA;
  }
}

function validarSemProteger(
  a: AfirmacaoDoModelo,
  recuperados: ReadonlyMap<number, Trecho>,
  limiar: Limiar,
): Veredito {
  if (!limiarValido(limiar)) return RECUSA_DUVIDA;
  if (typeof a !== "object" || a === null) return RECUSA_DUVIDA;
  if (!ehTexto(a.texto) || !Array.isArray(a.marcadores) || !Array.isArray(a.citado)) {
    return RECUSA_DUVIDA;
  }
  if (!(recuperados instanceof Map)) return RECUSA_DUVIDA;
  if (a.texto.length > MAX_TEXTO) return RECUSA_DUVIDA;
  if (a.citado.length > MAX_CITACOES || a.marcadores.length > MAX_MARCADORES) return RECUSA_DUVIDA;
  for (const c of a.citado) {
    if (!ehTexto(c) || c.length > MAX_CITACAO) return RECUSA_DUVIDA;
  }

  // (1) marcador: o declarado e o escrito no texto contam juntos.
  const todos = [...(a.marcadores as readonly unknown[]), ...marcadoresDoTexto(a.texto)];
  if (todos.length === 0) return recusa("sem_marcador");

  // (2) todo marcador existe e o trecho confere com a própria chave (mapa torto = marcador não confiável).
  const usados: number[] = [];
  for (const n of todos) {
    if (!marcadorValido(n)) return recusa("marcador_inexistente");
    const t = recuperados.get(n);
    if (
      t === undefined ||
      typeof t !== "object" ||
      t === null ||
      t.n !== n ||
      !ehTexto(t.texto) ||
      !ehTexto(t.paragrafoId) ||
      !ehTexto(t.idioma)
    ) {
      return recusa("marcador_inexistente");
    }
    if (!usados.includes(n)) usados.push(n);
  }
  if (usados.length > MAX_MARCADORES) return RECUSA_DUVIDA;

  // (3) cada citação literal é subcadeia, em fronteira de palavra, de algum parágrafo CITADO.
  const citacoes = [...(a.citado as readonly string[]), ...citacoesDoTexto(a.texto)];
  if (citacoes.length > MAX_CITACOES) return RECUSA_DUVIDA;
  const paragrafos = usados.map((n) => ` ${normalizar((recuperados.get(n) as Trecho).texto)} `);
  for (const c of citacoes) {
    const q = normalizar(c);
    if (q === "") return recusa("citacao_forjada");
    if (!paragrafos.some((p) => p.includes(` ${q} `))) return recusa("citacao_forjada");
  }

  return sustentacao(a.texto, usados, recuperados, citacoes, limiar);
}

// ---------------------------------------------------------------------------------------------------------------
// (4) A afirmação é sustentada pelo trecho? Verificação LÉXICA e conservadora: o que ela não consegue ver (sentido,
// antônimo, causa) fica para a porta semântica da Fase 4, que descarta tudo o que não confirmar.
// ---------------------------------------------------------------------------------------------------------------

/** O Assistente responde em português; qualquer outro idioma de trecho é "idioma diferente" (falha fechada). */
const IDIOMA_DA_AFIRMACAO = "pt";

/** Faixa abaixo do limiar de cobertura em que o motivo é `duvida` em vez de `nao_sustenta` (os dois descartam). */
const MARGEM_DE_DUVIDA = 0.1;

// Lista FECHADA de palavras vazias do português (artigos, preposições, pronomes, auxiliares e conectivos comuns).
// Inclui as palavras de negação: a negação é conferida à parte (polaridade), não conta como termo de conteúdo.
const PALAVRAS_VAZIAS: ReadonlySet<string> = new Set(
  (
    "uma uns umas que com por para dos das nos nas aos ante apos ate desde entre sob sobre sem " +
    "como mas mais menos muito muita muitos muitas pouco poucos tambem ainda ja so apenas " +
    "ele ela eles elas seu sua seus suas meu minha nosso nossa isso isto aquilo esse essa esses essas " +
    "este esta estes estas aquele aquela quem qual quais quando onde porque pois assim entao " +
    "foi era eram sao ser sido estava estao tem tinha tinham ter havia haver ficou fez fazer " +
    "nao nunca jamais nem nenhum nenhuma nenhuns nenhumas ninguem nada tampouco " +
    "diz disse segundo conforme texto trecho passagem afirma"
  ).split(" "),
);

const NEGACAO_PT: ReadonlySet<string> = new Set(
  "nao nunca jamais nem nenhum nenhuma nenhuns nenhumas ninguem nada tampouco sem".split(" "),
);
const NEGACAO_EN: ReadonlySet<string> = new Set(
  "not no never nor neither none nobody nothing nowhere without cannot cant wont dont doesnt didnt isnt wasnt".split(
    " ",
  ),
);

function palavras(normalizado: string): string[] {
  return normalizado === "" ? [] : normalizado.split(" ");
}

function termosDeConteudo(normalizado: string): Set<string> {
  const termos = new Set<string>();
  for (const p of palavras(normalizado)) {
    if (/^\p{L}{3,}$/u.test(p) && !PALAVRAS_VAZIAS.has(p)) termos.add(p);
  }
  return termos;
}

/** Algarismos e anos (sequências de dígitos) do texto normalizado. */
function ancoras(normalizado: string): Set<string> {
  const achadas = new Set<string>();
  for (const m of normalizado.matchAll(/\p{N}+/gu)) achadas.add(m[0]);
  return achadas;
}

function temNegacao(normalizado: string, lista: ReadonlySet<string>): boolean {
  const ps = palavras(normalizado);
  if (ps.some((p) => lista.has(p))) return true;
  // contração do inglês ("don't" vira "don t" depois da normalização)
  return lista === NEGACAO_EN && /(^| )\p{L}*n t( |$)/u.test(normalizado);
}

function sustentacao(
  texto: string,
  usados: readonly number[],
  recuperados: ReadonlyMap<number, Trecho>,
  citacoes: readonly string[],
  limiar: Limiar,
): Veredito {
  // O corpo da afirmação é o que o modelo AFIRMA: sem marcador e sem o que está entre «», que é literal e por isso
  // verdadeiro por construção (deixá-lo contar inflaria a cobertura: "X nunca existiu «frase verdadeira»").
  const corpo = normalizar(texto.replace(/\[\d{1,30}\]/g, " ").replace(/«[^«»]*»/g, " "));
  const termos = termosDeConteudo(corpo);
  // Sem termos de conteúdo (ou poucos: uma palavra só, como o nome próprio do trecho, não afirma nada): dúvida.
  if (termos.size < limiar.minTermos) return recusa("duvida");

  const trechos = usados.map((n) => recuperados.get(n) as Trecho);
  const citacoesNorm = citacoes.map(normalizar);
  const cobertos = new Set<string>();
  const ancorasPermitidas = new Set<string>();
  const evidenciaPt: string[] = []; // textos em português que sustentam (parágrafos)
  const evidenciaEn: string[] = []; // citações literais de parágrafos em outro idioma

  for (const t of trechos) {
    const paragrafo = ` ${normalizar(t.texto)} `;
    let coberto: Set<string>;
    if (t.idioma === IDIOMA_DA_AFIRMACAO) {
      const vistos = new Set(palavras(paragrafo.trim()));
      coberto = new Set([...termos].filter((x) => vistos.has(x)));
      for (const x of ancoras(paragrafo)) ancorasPermitidas.add(x);
      evidenciaPt.push(paragrafo);
    } else {
      // Idioma diferente: cobertura lexical entre línguas não faz sentido. Exige citação literal (já conferida como
      // subcadeia no passo 3) com `minTokensCitados` palavras ou mais DESTE parágrafo, e usa o resumo em português só
      // como piso de plausibilidade. Sem resumo não há piso a conferir: dúvida.
      const dele = citacoesNorm.filter(
        (q) => palavras(q).length >= limiar.minTokensCitados && paragrafo.includes(` ${q} `),
      );
      if (dele.length === 0) return recusa("nao_sustenta");
      if (t.apoioPt === null || !ehTexto(t.apoioPt) || normalizar(t.apoioPt) === "") {
        return recusa("duvida");
      }
      for (const q of dele) {
        for (const x of ancoras(q)) ancorasPermitidas.add(x);
        evidenciaEn.push(q);
      }
      const apoio = new Set(palavras(normalizar(t.apoioPt)));
      coberto = new Set([...termos].filter((x) => apoio.has(x)));
    }
    // Cada marcador citado tem de contribuir com algo: marcador pendurado num trecho de outro assunto é atribuição falsa.
    if (coberto.size === 0) return recusa("nao_sustenta");
    for (const x of coberto) cobertos.add(x);
  }

  // Algarismos e anos da afirmação precisam existir na evidência (parágrafo em português ou citação literal).
  for (const x of ancoras(corpo)) {
    if (!ancorasPermitidas.has(x)) return recusa("nao_sustenta");
  }

  const cobertura = cobertos.size / termos.size;
  if (cobertura < limiar.cobertura) {
    return recusa(cobertura >= limiar.cobertura - MARGEM_DE_DUVIDA ? "duvida" : "nao_sustenta");
  }

  // Polaridade: negação na afirmação e não na evidência (ou o contrário) é o jeito mais barato de inverter o sentido.
  const negaAfirmacao = temNegacao(corpo, NEGACAO_PT);
  const negaEvidencia =
    evidenciaPt.some((p) => temNegacao(p, NEGACAO_PT)) ||
    evidenciaEn.some((q) => temNegacao(q, NEGACAO_EN));
  if (negaAfirmacao !== negaEvidencia) return recusa("duvida");

  return { aceita: true, trechosUsados: usados };
}

/**
 * Léxico primeiro, semântico depois. Só chama o verificador quando o filtro léxico aceitou, e só mantém a afirmação
 * se o verificador confirmar com `true` em TODO trecho usado. `false`, "incerto", erro ou resposta estranha descartam.
 */
export async function validarComSemantico(
  a: AfirmacaoDoModelo,
  recuperados: ReadonlyMap<number, Trecho>,
  limiar: Limiar,
  verificador: VerificadorSemantico,
): Promise<Veredito> {
  const lexico = validar(a, recuperados, limiar);
  if (!lexico.aceita) return lexico;
  try {
    for (const n of lexico.trechosUsados) {
      const resposta: unknown = await verificador.sustenta(a, recuperados.get(n) as Trecho);
      if (resposta === true) continue;
      return recusa(resposta === false ? "nao_sustenta" : "duvida");
    }
  } catch {
    return RECUSA_DUVIDA;
  }
  return lexico;
}
