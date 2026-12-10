// Contrato dos campos do Retorno do Estudante (RET-02; AD6-02, AD6-32, AD6-35).
// Módulo puro: o texto é dado não confiável e pode revelar crença. A recusa devolve só o NOME do campo e a CLASSE do
// problema, nunca o conteúdo; nada aqui lança, abre rede ou lê arquivo. O banco repete as mesmas regras (plano 06-04).

export const TIPOS = ["ajuste", "correcao", "melhoria"] as const;
export const ALVOS = ["site", "passagem", "ficha", "mapa"] as const;
export const ORIGENS = ["formulario"] as const;
export type Tipo = (typeof TIPOS)[number];
export type Alvo = (typeof ALVOS)[number];
export type Origem = (typeof ORIGENS)[number];

/** Tetos em pontos de código. O banco repete os mesmos números em restrições (plano 06-04). */
export const LIMITES = Object.freeze({
  texto: 1500,
  referencia: 200,
  motivoDaDecisaoMin: 3,
  motivoDaDecisaoMax: 1000,
});

/**
 * PROVISORIO (D6-04, decisão do dono): 5 retornos pendentes por Estudante ao mesmo tempo. O número vive também na
 * migração 0060 (função SQL): mudá-lo exige NOVA migração.
 */
export const LIMITE_DE_PENDENTES = 5;

/**
 * PROVISORIO (pedido do dono, 10/12/2026): 10 retornos por Estudante em 24 horas, contados todos (inclusive os já decididos), contra envio em
 * massa por quem tem conta. O número vive também na migração 0064 (função SQL): mudá-lo exige NOVA migração.
 */
export const LIMITE_POR_DIA = 10;

export type Problema = "vazio" | "longo" | "caractere" | "forma";
export type Recusa = { ok: false; campo: string; problema: Problema };
export type Resultado<T> = { ok: true; valor: T } | Recusa;

export type RetornoLido = {
  tipo: Tipo;
  alvo: Alvo;
  texto: string;
  referencia: string | null;
  origem: Origem;
};

export type DecisaoDeRetornoLida = {
  decisao: "acatado" | "recusado";
  motivo: string;
};

/**
 * MESMA expressão da Proposta (`propostas-de-fonte/campos.ts`, T-05-62; classes Cc, Cf, Zl, Zp, Co, Cn, Cs, preenchimentos
 * e Default_Ignorable_Code_Point). Copiada porque o original não é exportado e a Fase 5 não se edita; o teste de paridade
 * compara o texto das duas e o corpus hostil inteiro.
 */
const CARACTERE_PROIBIDO =
  /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Co}\p{Cn}\p{Cs}\p{Default_Ignorable_Code_Point}\u115F\u1160\u17B4\u17B5\u180E\u2800\u3164\uFFA0]|\u034F/u;

const recusar = (campo: string, problema: Problema): Recusa => ({ ok: false, campo, problema });

const contar = (s: string): number => Array.from(s).length;

function objetoSimples(v: unknown): v is Record<string, unknown> {
  if (typeof v !== "object" || v === null || Array.isArray(v)) return false;
  const p = Object.getPrototypeOf(v);
  return p === Object.prototype || p === null;
}

/**
 * Normaliza (NFC, espaço, quebras) e confere classes proibidas. Exportado (AD6-35): o contador do diálogo conta o
 * texto DEPOIS do colapso de espaços, com a mesma função que a validação usa. Não confere teto.
 */
export function normalizarTexto(
  bruto: string,
  umaLinha = false,
): { ok: true; texto: string } | { ok: false; problema: "vazio" | "caractere" } {
  let t = bruto.normalize("NFC");
  if (!umaLinha) t = t.replace(/\r\n?/g, "\n");
  if (CARACTERE_PROIBIDO.test(umaLinha ? t : t.replace(/\n/g, ""))) {
    return { ok: false, problema: "caractere" };
  }
  if (umaLinha) {
    t = t.replace(/\s+/g, " ").trim();
  } else {
    t = t
      .replace(/[^\S\n]+/g, " ")
      .replace(/ ?\n ?/g, "\n")
      .replace(/\n{3,}/g, "\n\n")
      .trim();
  }
  if (t === "") return { ok: false, problema: "vazio" };
  return { ok: true, texto: t };
}

function lerChaves(
  bruto: unknown,
  permitidas: readonly string[],
): Resultado<Record<string, unknown>> {
  if (!objetoSimples(bruto)) return recusar("forma", "forma");
  const copia: Record<string, unknown> = Object.create(null);
  for (const k of Object.keys(bruto)) {
    if (!permitidas.includes(k)) return recusar("forma", "forma");
    // Só propriedade de dado: um acessor executaria código do chamador ao ser lido.
    const d = Object.getOwnPropertyDescriptor(bruto, k);
    if (d === undefined || !("value" in d)) return recusar("forma", "forma");
    copia[k] = d.value;
  }
  return { ok: true, valor: copia };
}

function textoDe(
  c: Record<string, unknown>,
  campo: string,
  teto: number,
  umaLinha: boolean,
): Resultado<string> {
  const v = c[campo];
  if (v === undefined) return recusar(campo, "vazio");
  if (typeof v !== "string") return recusar(campo, "forma");
  const r = normalizarTexto(v, umaLinha);
  if (!r.ok) return recusar(campo, r.problema);
  if (contar(r.texto) > teto) return recusar(campo, "longo");
  return { ok: true, valor: r.texto };
}

function daLista<T extends string>(
  c: Record<string, unknown>,
  campo: string,
  lista: readonly T[],
): Resultado<T> {
  const v = c[campo];
  if (v === undefined) return recusar(campo, "vazio");
  if (typeof v !== "string" || !(lista as readonly string[]).includes(v)) {
    return recusar(campo, "forma");
  }
  return { ok: true, valor: v as T };
}

const CHAVES_DO_RETORNO = ["tipo", "alvo", "texto", "referencia", "origem"] as const;

export function lerRetorno(bruto: unknown): Resultado<RetornoLido> {
  try {
    const c = lerChaves(bruto, CHAVES_DO_RETORNO);
    if (!c.ok) return c;
    const chaves = c.valor;
    const tipo = daLista(chaves, "tipo", TIPOS);
    if (!tipo.ok) return tipo;
    const alvo = daLista(chaves, "alvo", ALVOS);
    if (!alvo.ok) return alvo;
    const texto = textoDe(chaves, "texto", LIMITES.texto, false);
    if (!texto.ok) return texto;

    let referencia: string | null = null;
    const r = chaves.referencia;
    if (r !== undefined) {
      if (typeof r !== "string") return recusar("referencia", "forma");
      const n = normalizarTexto(r, true);
      if (n.ok) {
        if (contar(n.texto) > LIMITES.referencia) return recusar("referencia", "longo");
        referencia = n.texto;
      } else if (n.problema !== "vazio") {
        return recusar("referencia", n.problema);
      }
    }

    let origem: Origem = "formulario";
    if (chaves.origem !== undefined) {
      const o = daLista(chaves, "origem", ORIGENS);
      if (!o.ok) return o;
      origem = o.valor;
    }
    return {
      ok: true,
      valor: { tipo: tipo.valor, alvo: alvo.valor, texto: texto.valor, referencia, origem },
    };
  } catch {
    return recusar("forma", "forma");
  }
}

const CHAVES_DA_DECISAO = ["decisao", "motivo"] as const;
const DECISOES = ["acatado", "recusado"] as const;

export function lerDecisaoDeRetorno(bruto: unknown): Resultado<DecisaoDeRetornoLida> {
  try {
    const c = lerChaves(bruto, CHAVES_DA_DECISAO);
    if (!c.ok) return c;
    const decisao = daLista(c.valor, "decisao", DECISOES);
    if (!decisao.ok) return decisao;
    const motivo = textoDe(c.valor, "motivo", LIMITES.motivoDaDecisaoMax, false);
    if (!motivo.ok) return motivo;
    // Abaixo do mínimo conta como "vazio" (a lista de problemas é fechada: a tela pede um motivo de verdade).
    if (contar(motivo.valor) < LIMITES.motivoDaDecisaoMin) return recusar("motivo", "vazio");
    return { ok: true, valor: { decisao: decisao.valor, motivo: motivo.valor } };
  } catch {
    return recusar("forma", "forma");
  }
}
