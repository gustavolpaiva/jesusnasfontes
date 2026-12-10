// Contrato dos campos da Proposta de fonte (PROP-01, PROP-02; AD5-04, AD5-05, AD5-06).
// Módulo puro: tudo o que o Estudante e o Admin digitam passa por UMA porta de validação antes de chegar ao banco.
// O texto é dado não confiável e dado pessoal: a recusa devolve só o NOME do campo e a CLASSE do problema, nunca o
// conteúdo recusado, e nenhuma função daqui lança, abre rede ou lê arquivo.

/** Tetos em pontos de código. O banco repete os mesmos números em restrições (o plano 05-06 prova a igualdade). */
export const LIMITES = Object.freeze({
  autor: 200,
  titulo: 300,
  edicao: 200,
  motivo: 1500,
  endereco: 300,
  /** O nome do crédito público opcional (pedido do dono, 10/12/2026): de 2 a 60 pontos de código; o banco (0065) repete os números. */
  creditoNomeMin: 2,
  creditoNomeMax: 60,
  motivoDaDecisaoMin: 3,
  motivoDaDecisaoMax: 1000,
});

/**
 * PROVISORIO (item do dono 2): 5 pendentes por Estudante ao mesmo tempo. O banco repete o número numa função SQL,
 * então mudá-lo exige NOVA migração (plano 05-08b).
 */
export const LIMITE_DE_PENDENTES = 5;

/**
 * PROVISORIO (pedido do dono, 10/12/2026): 10 Propostas por Estudante em 24 horas, contadas todas (inclusive as já decididas), contra envio em
 * massa por quem tem conta. O número vive também na migração 0064 (função SQL): mudá-lo exige NOVA migração.
 */
export const LIMITE_POR_DIA = 10;

export const ORIGENS = ["formulario", "assistente"] as const;
export type Origem = (typeof ORIGENS)[number];

export type Problema = "vazio" | "longo" | "caractere" | "forma" | "endereco" | "inadequado";
export type Recusa = { ok: false; campo: string; problema: Problema };
export type Resultado<T> = { ok: true; valor: T } | Recusa;

export type PropostaLida = {
  autor: string;
  titulo: string;
  edicao: string;
  motivo: string;
  endereco: string | null;
  origem: Origem;
  /** O nome que a pessoa escolheu para o crédito público; nulo = anônimo (o padrão). Nunca o e-mail da conta. */
  creditoNome: string | null;
};

export type DecisaoLida = {
  propostaId: string;
  decisao: "aprovada" | "recusada";
  motivo: string;
};

/**
 * Recusado (não limpa em silêncio) por CLASSE Unicode, não por faixas escritas à mão: uma lista fechada deixa escapar
 * cada invisível novo (T-05-62, o Admin leria um texto que esconde o que está escrito). Classes: Cc (controles C0, DEL e
 * C1; a quebra de linha é tratada à parte, no motivo), Cf (formato: hífen condicional, largura zero, marcas
 * direcionais, bidirecionais, junta-palavras, BOM, marcas de etiqueta), Zl e Zp (separadores de linha e parágrafo), Co
 * (uso privado), Cn (não atribuído, inclui não-caracteres) e Cs (substituto solto, UTF-16 inválido). Mais os
 * preenchimentos que são letra ou marca mas não desenham nada: U+034F, U+115F, U+1160, U+17B4, U+17B5, U+180E, U+2800
 * (braille em branco), U+3164 e U+FFA0. Mais a propriedade `Default_Ignorable_Code_Point`, que o Unicode define para "não desenha
 * nada" e que inclui os seletores de variação (U+FE00 a U+FE0F, U+E0100 a U+E01EF; categoria Mn, fora das classes acima: um deles
 * sozinho passava como texto e dois títulos visualmente iguais geravam chaves de duplicata diferentes; 05-33a, módulo r1). Espaços
 * comuns (Zs) não entram: são colapsados em U+0020 adiante.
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

type Regime = { teto: number; umaLinha: boolean };

/** Normaliza (NFC, espaço, quebras) e confere o texto. Devolve o texto limpo ou a classe do problema. */
function normalizar(
  bruto: string,
  { teto, umaLinha }: Regime,
): { ok: true; texto: string } | { ok: false; problema: Problema } {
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
  if (contar(t) > teto) return { ok: false, problema: "longo" };
  return { ok: true, texto: t };
}

function sintaxeDeEndereco(t: string): boolean {
  if (/\s/u.test(t)) return false;
  // Exige o host logo depois das duas barras: `https:///caminho` o analisador aceitaria, a Proposta não.
  if (!/^https?:\/\/[^/?#\\]/i.test(t)) return false;
  let u: URL;
  try {
    u = new URL(t); // só sintaxe: nenhuma rede acontece aqui
  } catch {
    return false;
  }
  return (
    (u.protocol === "http:" || u.protocol === "https:") &&
    u.username === "" &&
    u.password === "" &&
    u.hostname !== ""
  );
}

/** Confere que a entrada é objeto simples só com as chaves permitidas e copia os valores (uma leitura por chave). */
function lerChaves(
  bruto: unknown,
  permitidas: readonly string[],
): Resultado<Record<string, unknown>> {
  if (!objetoSimples(bruto)) return recusar("forma", "forma");
  const copia: Record<string, unknown> = Object.create(null);
  for (const k of Object.keys(bruto)) {
    if (!permitidas.includes(k)) return recusar("forma", "forma");
    // Só propriedade de dado: um acessor (`get`) executaria código do chamador ao ser lido (05-33a, módulo r1).
    const d = Object.getOwnPropertyDescriptor(bruto, k);
    if (d === undefined || !("value" in d)) return recusar("forma", "forma");
    copia[k] = d.value;
  }
  return { ok: true, valor: copia };
}

function textoDe(c: Record<string, unknown>, campo: string, regime: Regime): Resultado<string> {
  const v = c[campo];
  if (v === undefined) return recusar(campo, "vazio");
  if (typeof v !== "string") return recusar(campo, "forma");
  const r = normalizar(v, regime);
  return r.ok ? { ok: true, valor: r.texto } : recusar(campo, r.problema);
}

const CHAVES_DA_PROPOSTA = [
  "autor",
  "titulo",
  "edicao",
  "motivo",
  "endereco",
  "origem",
  "creditoNome",
] as const;

/**
 * O nome do crédito: uma linha, de 2 a 60 pontos de código, pela MESMA normalização dos outros campos (NFC, espaço colapsado, invisíveis e
 * controles recusados). Nome, não canal: sem `@` (e-mail) e sem endereço (`://`, `www.`), para o crédito não virar contato nem propaganda.
 * Abaixo do mínimo conta como `vazio` (a lista de problemas é fechada: a tela pede um nome de verdade); o resto recusado é `inadequado`.
 */
export function lerNomeDoCredito(bruto: unknown): Resultado<string> {
  const campo = "creditoNome";
  if (typeof bruto !== "string") return recusar(campo, "forma");
  const n = normalizar(bruto, { teto: LIMITES.creditoNomeMax, umaLinha: true });
  if (!n.ok) return recusar(campo, n.problema);
  if (contar(n.texto) < LIMITES.creditoNomeMin) return recusar(campo, "vazio");
  if (n.texto.includes("@") || /:\/\/|www\./i.test(n.texto)) return recusar(campo, "inadequado");
  return { ok: true, valor: n.texto };
}

export function lerProposta(bruto: unknown): Resultado<PropostaLida> {
  try {
    const c = lerChaves(bruto, CHAVES_DA_PROPOSTA);
    if (!c.ok) return c;
    const chaves = c.valor;
    const autor = textoDe(chaves, "autor", { teto: LIMITES.autor, umaLinha: true });
    if (!autor.ok) return autor;
    const titulo = textoDe(chaves, "titulo", { teto: LIMITES.titulo, umaLinha: true });
    if (!titulo.ok) return titulo;
    const edicao = textoDe(chaves, "edicao", { teto: LIMITES.edicao, umaLinha: true });
    if (!edicao.ok) return edicao;
    const motivo = textoDe(chaves, "motivo", { teto: LIMITES.motivo, umaLinha: false });
    if (!motivo.ok) return motivo;

    let endereco: string | null = null;
    const e = chaves.endereco;
    if (e !== undefined) {
      if (typeof e !== "string") return recusar("endereco", "forma");
      const n = normalizar(e, { teto: LIMITES.endereco, umaLinha: true });
      if (n.ok) {
        if (!sintaxeDeEndereco(n.texto)) return recusar("endereco", "endereco");
        endereco = n.texto;
      } else if (n.problema !== "vazio") {
        return recusar("endereco", n.problema);
      }
    }

    let origem: Origem = "formulario";
    const o = chaves.origem;
    if (o !== undefined) {
      if (typeof o !== "string" || !(ORIGENS as readonly string[]).includes(o)) {
        return recusar("origem", "forma");
      }
      origem = o as Origem;
    }

    // Ausente = anônimo. Presente (mesmo vazio) é um pedido de crédito e passa pela mesma porta; só a pessoa o pede.
    let creditoNome: string | null = null;
    if (chaves.creditoNome !== undefined) {
      const lido = lerNomeDoCredito(chaves.creditoNome);
      if (!lido.ok) return lido;
      creditoNome = lido.valor;
    }
    return {
      ok: true,
      valor: {
        autor: autor.valor,
        titulo: titulo.valor,
        edicao: edicao.valor,
        motivo: motivo.valor,
        endereco,
        origem,
        creditoNome,
      },
    };
  } catch {
    return recusar("forma", "forma");
  }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CHAVES_DA_DECISAO = ["propostaId", "decisao", "motivo"] as const;

export function lerDecisao(bruto: unknown): Resultado<DecisaoLida> {
  try {
    const c = lerChaves(bruto, CHAVES_DA_DECISAO);
    if (!c.ok) return c;
    const chaves = c.valor;

    const id = chaves.propostaId;
    if (id === undefined) return recusar("propostaId", "vazio");
    if (typeof id !== "string" || !UUID.test(id)) return recusar("propostaId", "forma");

    const d = chaves.decisao;
    if (d === undefined) return recusar("decisao", "vazio");
    if (d !== "aprovada" && d !== "recusada") return recusar("decisao", "forma");

    const motivo = textoDe(chaves, "motivo", { teto: LIMITES.motivoDaDecisaoMax, umaLinha: false });
    if (!motivo.ok) return motivo;
    // Abaixo do mínimo conta como "vazio" (a lista de problemas é fechada: a tela pede um motivo de verdade).
    if (contar(motivo.valor) < LIMITES.motivoDaDecisaoMin) return recusar("motivo", "vazio");

    return { ok: true, valor: { propostaId: id.toLowerCase(), decisao: d, motivo: motivo.valor } };
  } catch {
    return recusar("forma", "forma");
  }
}

/** Origem vinda da URL (`?origem=`): só o texto exato `assistente` vale; o resto é `formulario`. */
export function lerOrigemDoParametro(bruto: unknown): Origem {
  const v = Array.isArray(bruto) ? (bruto.length === 1 ? bruto[0] : undefined) : bruto;
  return v === "assistente" ? "assistente" : "formulario";
}
