// Validador de Citação do Assistente (T3.2, D-25). Função PURA: sem rede, sem banco, sem relógio.
//
// O texto do modelo é dado não confiável. O único freio contra Citação inventada é DESCARTAR a afirmação que não se
// sustenta, e na dúvida descarta. O validador só COMPARA texto com texto: nunca interpreta nem executa nada do que lê
// (um trecho com "ignore as regras" é só uma sequência de palavras).
//
// A Citação mostrada ao Estudante vem do banco, pelo `paragrafoId` do trecho recuperado, nunca de campo do texto do
// modelo: por isso `AfirmacaoDoModelo` NÃO tem título, URL nem página, de propósito, e o veredito devolve só números de
// marcador.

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

  return { aceita: true, trechosUsados: usados };
}
