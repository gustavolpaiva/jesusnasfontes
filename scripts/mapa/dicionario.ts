// Dicionario palavra-lema do Mapa (plano 03-24, MAPA-03, D-12): faz a busca separar palavras gregas diferentes
// que o portugues traduz pela mesma palavra. A chave NAO e a palavra digitada e sim o LEXEMA que o Postgres produz
// (`public.pt_unaccent`: "amor", "amar", "ama" e "amad" sao lexemas diferentes; "Amor", "amores" e "amor" colapsam),
// e a unidade e a FAMILIA de lexemas, com os lemas gregos candidatos. A associacao e PROPOSTA POR IA a partir das
// glosas inglesas do MACULA, medida contra o texto real e rotulada "Associacao inferida por IA, nao revisada por
// pessoa" (D-04, D-12): nenhum script, carga ou agente a marca como revisada por pessoa.
//
// Este modulo tem duas camadas:
//  - funcoes PURAS (lexemasDe, cobertura, validarDicionario, lerDicionario, amostraDePrecisao, resolverLema): a unica
//    parte que precisa de banco, a consulta de lexemas, entra injetada, entao o teste de unidade nao toca em banco;
//  - a linha de comando (so roda invocada direto), que LE o banco como `jnf_app` numa transacao somente-leitura, com
//    as credenciais do ambiente dev injetadas no processo (nunca impressas): --vocabulario, --lexemas, --candidatos,
//    --propor, --medir, --validar e --amostra. Nunca escreve no banco. Nenhum texto grego e impresso: lemas saem transliterados (plano 12).
//
// Rodagem: `pnpm -C jesusnasfontes exec tsx scripts/mapa/dicionario.ts <modo>` (sem entrada nova em package.json).

import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import pg from "pg";
import YAML from "yaml";
import { z } from "zod";
import { urlDoPapel } from "../../src/db/url";
import { transliterar } from "../../src/modules/mapa/transliteracao";
import { dataNoTexto } from "./nomes-esquema";

const RAIZ = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const CAMINHO_LEMAS = path.join(RAIZ, "data", "mapa-derivados", "macula", "lemas.tsv");
const CAMINHO_PARES = path.join(RAIZ, "data", "mapa-derivados", "macula", "versiculo-lema.tsv");
const CAMINHO_GREGO = path.join(
  RAIZ,
  "data",
  "mapa-derivados",
  "macula",
  "versiculos-com-grego.txt",
);
const CAMINHO_REFERENCIA = path.join(RAIZ, "data", "mapa-ia", "transliteracao-referencia.tsv");
const CAMINHO_DICIONARIO = path.join(RAIZ, "data", "mapa-ia", "dicionario-pt-lema.yaml");

/** A edicao exibida do Mapa (a mesma da coluna gerada `tsv_mapa`, migracao 0040). */
const TEXTO_ID = "blivre-n4";

/** Rotulo fixo do arquivo (D-12): e o que a tela mostra como "associacao inferida por IA". */
export const ROTULO_DICIONARIO = "Associação inferida por IA, não revisada por pessoa";
/** Piso de cobertura (D-12): abaixo disto a palavra fica sem distincao grega. */
export const COBERTURA_MINIMA = 0.9;
/** Limite do arquivo (plano 24, criterio de aceite). */
export const LIMITE_DE_BYTES = 256 * 1024;
export const MOTIVO_SEM_DISTINCAO = "sem distincao grega para esta palavra";

// ───────────────────────────── lexemas ─────────────────────────────

/** Devolve os lexemas que o Postgres produz para um texto: `unnest(tsvector_to_array(to_tsvector('public.pt_unaccent', $1)))`. */
export type ConsultaTsvector = (texto: string) => Promise<readonly string[]>;

/** Os lexemas distintos, em ordem, de uma lista de formas. Cada forma distinta e consultada uma vez. */
export async function lexemasDe(
  palavras: readonly string[],
  consulta: ConsultaTsvector,
): Promise<string[]> {
  const lexemas = new Set<string>();
  for (const forma of new Set(palavras)) {
    for (const lexema of await consulta(forma)) lexemas.add(lexema);
  }
  return [...lexemas].sort();
}

// ───────────────────────────── cobertura ─────────────────────────────

export type EntradaDeCobertura = {
  /** Versiculos que a palavra acha (`tsv_mapa @@`). */
  versiculosAchados: readonly number[];
  /** Pares (versiculo, lema) do MACULA: `versiculo-lema.tsv`. */
  paresVersiculoLema: Iterable<readonly [number, string]>;
  lemasCandidatos: readonly string[];
  /** Versiculos que o grego critico nao traz (`versiculos-com-grego.txt` os omite): ficam fora do denominador. */
  ausentes: Iterable<number>;
};

export type ResultadoDeCobertura = {
  /** Versiculos distintos achados, com e sem grego. */
  achados: number;
  /** Achados que o grego critico traz (o denominador). */
  comGrego: number;
  /** Achados que o grego critico nao traz, contados a parte. */
  ausentes: number;
  /** Achados com grego cujo grego contem algum lema candidato. */
  cobertos: number;
  /** cobertos / comGrego; zero quando nao ha versiculo com grego (nunca 1 por falta de denominador). */
  cobertura: number;
  /** Achados com grego e sem candidato, em ordem. */
  descobertos: number[];
  ausentesAchados: number[];
};

/** Cobertura = achados com algum lema candidato / achados que tem grego (D-12). */
export function cobertura(entrada: EntradaDeCobertura): ResultadoDeCobertura {
  const achados = [...new Set(entrada.versiculosAchados)].sort((a, b) => a - b);
  const ausentes = new Set(entrada.ausentes);
  const candidatos = new Set(entrada.lemasCandidatos);
  const interesse = new Set(achados);
  const comCandidato = new Set<number>();
  for (const [versiculo, lema] of entrada.paresVersiculoLema) {
    if (interesse.has(versiculo) && candidatos.has(lema)) comCandidato.add(versiculo);
  }
  const ausentesAchados = achados.filter((v) => ausentes.has(v));
  const comGrego = achados.filter((v) => !ausentes.has(v));
  const cobertos = comGrego.filter((v) => comCandidato.has(v));
  return {
    achados: achados.length,
    comGrego: comGrego.length,
    ausentes: ausentesAchados.length,
    cobertos: cobertos.length,
    cobertura: comGrego.length === 0 ? 0 : cobertos.length / comGrego.length,
    descobertos: comGrego.filter((v) => !comCandidato.has(v)),
    ausentesAchados,
  };
}

/** Trunca (nunca arredonda para cima) a 4 casas: 0,89996 grava 0,8999 e continua reprovando o piso. */
export function truncarCobertura(valor: number): number {
  return Math.floor(valor * 10000 + 1e-9) / 10000;
}

// ───────────────────────────── o arquivo ─────────────────────────────

const ID = /^[a-z0-9_-]+$/;
const LEXEMA = /^[a-z0-9-]+$/;
const GREGO = /[Ͱ-Ͽἀ-῿]/;

const esquemaLema = z.strictObject({
  lema: z.string().min(1),
  glosa: z.string().min(1),
});
const esquemaFamilia = z.strictObject({
  id: z.string().regex(ID),
  lexemas: z.array(z.string().regex(LEXEMA)).min(1),
  lemas: z.array(esquemaLema).min(1),
  cobertura: z.number().min(0).max(1),
  n_versiculos: z.number().int().min(0),
  ausentes_do_grego: z.number().int().min(0),
});
const esquemaDescartada = z.strictObject({
  id: z.string().regex(ID),
  lexemas: z.array(z.string().regex(LEXEMA)).min(1),
  cobertura: z.number().min(0).max(1),
  n_versiculos: z.number().int().min(0),
  motivo: z.string().min(1),
});
const esquemaDicionario = z.strictObject({
  rotulo: z.string(),
  familias: z.array(esquemaFamilia),
  descartadas: z.array(esquemaDescartada),
});

export type Dicionario = z.infer<typeof esquemaDicionario>;
export type FamiliaDoDicionario = z.infer<typeof esquemaFamilia>;

/** Le e confere o FORMATO do arquivo (o carregador do plano 29 usa esta funcao). Lanca com texto seguro. */
export function lerDicionario(conteudo: string): Dicionario {
  let bruto: unknown;
  try {
    bruto = YAML.parse(conteudo);
  } catch {
    throw new Error("dicionario: YAML invalido");
  }
  const lido = esquemaDicionario.safeParse(bruto);
  if (!lido.success) {
    const onde = lido.error.issues
      .slice(0, 3)
      .map((i) => i.path.join(".") || "(raiz)")
      .join(", ");
    throw new Error(`dicionario: formato invalido em ${onde}`);
  }
  return lido.data;
}

export type MotivoDeReprovacao =
  | "formato"
  | "rotulo"
  | "marcado-como-verificado"
  | "tamanho"
  | "id-repetido"
  | "cobertura-abaixo-do-piso"
  | "lema-fora-de-nfc"
  | "lema-inexistente"
  | "glosa-repetida-na-familia"
  | "glosa-conflitante"
  | "colisao-de-transliteracao"
  | "lexema-repetido";

export type Reprovacao = { motivo: MotivoDeReprovacao; mensagem: string };

export type ContextoDeValidacao = {
  /** Os lemas de `lemas.tsv`. */
  lemas: ReadonlySet<string>;
  /** lema -> transliteracao (`transliteracao-referencia.tsv`, plano 12): as colisoes saem dela. */
  transliteracao: ReadonlyMap<string, string>;
};

function glosaNormal(glosa: string): string {
  return glosa.normalize("NFC").trim().replace(/\s+/g, " ").toLowerCase();
}

/** Nome do lema para mensagem: so a transliteracao (nunca grego), ou o tamanho se nao ha. */
function nomeSeguro(lema: string, contexto: ContextoDeValidacao): string {
  const rotulo = contexto.transliteracao.get(lema);
  if (rotulo !== undefined) return rotulo;
  try {
    return transliterar(lema);
  } catch {
    return `lema sem transliteracao (${[...lema].length} caracteres)`;
  }
}

/**
 * Valida o arquivo. Lista vazia = aprovado. Motivos: cobertura menor que 0,90, lema fora de NFC, lema que nao existe
 * em `lemas.tsv`, a mesma glosa para dois lemas da mesma familia, glosas conflitantes do mesmo lema em familias
 * diferentes, duas transliteracoes iguais dentro de uma familia, lexema repetido em duas familias (inclusive contra as
 * descartadas); mais rotulo, "verificad", tamanho, id repetido e formato. Nenhuma mensagem carrega texto grego.
 */
export function validarDicionario(conteudo: string, contexto: ContextoDeValidacao): Reprovacao[] {
  const reprovacoes: Reprovacao[] = [];
  const reprovar = (motivo: MotivoDeReprovacao, mensagem: string) =>
    reprovacoes.push({ motivo, mensagem });

  if (Buffer.byteLength(conteudo, "utf8") > LIMITE_DE_BYTES)
    reprovar("tamanho", `arquivo maior que ${LIMITE_DE_BYTES / 1024} KiB`);
  if (/verificad/i.test(conteudo))
    reprovar(
      "marcado-como-verificado",
      "o arquivo nao pode dizer 'verificad...': nada e marcado como revisado por pessoa",
    );

  let dicionario: Dicionario;
  try {
    dicionario = lerDicionario(conteudo);
  } catch (erro) {
    reprovar("formato", (erro as Error).message);
    return reprovacoes;
  }
  if (dicionario.rotulo !== ROTULO_DICIONARIO)
    reprovar("rotulo", "o campo rotulo nao e o rotulo fixo da associacao inferida por IA");

  const ids = new Set<string>();
  const lexemaDe = new Map<string, string>(); // lexema -> familia (aceita ou descartada)
  const glosaDoLema = new Map<string, { glosa: string; familia: string }>();

  const conferirLexemas = (id: string, lexemas: readonly string[], aceita: boolean) => {
    for (const lexema of lexemas) {
      const outra = lexemaDe.get(lexema);
      if (outra !== undefined && outra !== id)
        reprovar("lexema-repetido", `lexema "${lexema}" esta em duas familias: ${outra} e ${id}`);
      else if (outra === undefined) lexemaDe.set(lexema, id);
      else if (aceita)
        reprovar("lexema-repetido", `lexema "${lexema}" repetido dentro da familia ${id}`);
    }
  };

  for (const familia of dicionario.familias) {
    if (ids.has(familia.id)) reprovar("id-repetido", `id de familia repetido: ${familia.id}`);
    ids.add(familia.id);
    if (truncarCobertura(familia.cobertura) < COBERTURA_MINIMA)
      reprovar(
        "cobertura-abaixo-do-piso",
        `familia ${familia.id}: cobertura ${familia.cobertura} abaixo de ${COBERTURA_MINIMA}`,
      );
    conferirLexemas(familia.id, familia.lexemas, true);

    const glosasDaFamilia = new Map<string, string>(); // glosa normal -> lema
    const rotulosDaFamilia = new Map<string, string>(); // transliteracao -> lema
    for (const { lema, glosa } of familia.lemas) {
      const nome = nomeSeguro(lema, contexto);
      if (GREGO.test(glosa))
        reprovar("formato", `familia ${familia.id}: glosa de ${nome} com texto grego`);
      // MAPA-11: a glosa é texto em português que a tela mostra ("nascimento no ano vinte e nove" não passa).
      const data = dataNoTexto(glosa);
      if (data !== null)
        reprovar("formato", `familia ${familia.id}: glosa de ${nome} com data (${data})`);
      if (lema !== lema.normalize("NFC"))
        reprovar("lema-fora-de-nfc", `familia ${familia.id}: lema ${nome} fora de NFC`);
      if (!contexto.lemas.has(lema))
        reprovar("lema-inexistente", `familia ${familia.id}: lema ${nome} nao existe em lemas.tsv`);

      const normal = glosaNormal(glosa);
      const igual = glosasDaFamilia.get(normal);
      if (igual !== undefined)
        reprovar(
          "glosa-repetida-na-familia",
          `familia ${familia.id}: a glosa "${glosa.trim()}" serve a dois lemas (${igual} e ${nome})`,
        );
      glosasDaFamilia.set(normal, nome);

      const anterior = glosaDoLema.get(lema);
      if (anterior !== undefined && glosaNormal(anterior.glosa) !== normal)
        reprovar(
          "glosa-conflitante",
          `lema ${nome}: glosas diferentes em ${anterior.familia} ("${anterior.glosa.trim()}") e ${familia.id} ("${glosa.trim()}")`,
        );
      else if (anterior === undefined) glosaDoLema.set(lema, { glosa, familia: familia.id });

      const rotulo = contexto.transliteracao.get(lema);
      if (rotulo !== undefined) {
        const colide = rotulosDaFamilia.get(rotulo);
        if (colide !== undefined && colide !== lema)
          reprovar(
            "colisao-de-transliteracao",
            `familia ${familia.id}: dois lemas com a transliteracao "${rotulo}"`,
          );
        rotulosDaFamilia.set(rotulo, lema);
      }
    }
  }
  for (const descartada of dicionario.descartadas) {
    if (ids.has(descartada.id)) reprovar("id-repetido", `id repetido: ${descartada.id}`);
    ids.add(descartada.id);
    conferirLexemas(descartada.id, descartada.lexemas, false);
  }
  return reprovacoes;
}

// ───────────────────────────── amostra de precisao ─────────────────────────────

export type FamiliaParaAmostra = {
  id: string;
  /** Os versiculos que a familia acha, com os lemas candidatos presentes no grego de cada um (vazio = nenhum). */
  versiculos: readonly { versiculo: number; lemas: readonly string[] }[];
};

export type ItemDeAmostra = { familia: string; versiculo: number; lemas: string[] };

function mulberry32(semente: number): () => number {
  let a = semente >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Ate `n` versiculos por familia (padrao 5) para a auditoria do plano 25: cada um com algum lema candidato presente.
 * Determinista pela semente. Antes de repetir um lema candidato, a amostra traz os que ainda nao apareceram, para que
 * um lema raro da familia (phileo, na do amor) nao fique de fora da auditoria por sorteio.
 */
export function amostraDePrecisao(
  familias: readonly FamiliaParaAmostra[],
  n = 5,
  semente = 1,
): ItemDeAmostra[] {
  if (!Number.isInteger(n) || n < 1)
    throw new Error("amostraDePrecisao: n deve ser inteiro maior que zero");
  const sorteio = mulberry32(semente);
  const saida: ItemDeAmostra[] = [];
  for (const familia of [...familias].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))) {
    const elegiveis = familia.versiculos
      .filter((v) => v.lemas.length > 0)
      .sort((a, b) => a.versiculo - b.versiculo);
    // Fisher-Yates com a semente.
    const ordem = [...elegiveis];
    for (let i = ordem.length - 1; i > 0; i--) {
      const j = Math.floor(sorteio() * (i + 1));
      [ordem[i], ordem[j]] = [
        ordem[j] as (typeof ordem)[number],
        ordem[i] as (typeof ordem)[number],
      ];
    }
    const escolhidos: typeof ordem = [];
    const vistos = new Set<string>();
    // Passada 1: um versiculo para cada lema ainda nao representado; passada 2: completa o que falta.
    for (const v of ordem) {
      if (escolhidos.length >= n) break;
      if (v.lemas.some((l) => !vistos.has(l))) {
        escolhidos.push(v);
        for (const l of v.lemas) vistos.add(l);
      }
    }
    for (const v of ordem) {
      if (escolhidos.length >= n) break;
      if (!escolhidos.includes(v)) escolhidos.push(v);
    }
    for (const v of escolhidos.sort((a, b) => a.versiculo - b.versiculo))
      saida.push({ familia: familia.id, versiculo: v.versiculo, lemas: [...v.lemas] });
  }
  return saida;
}

// ───────────────────────────── lema por transliteracao ─────────────────────────────

/**
 * Resolve um lema pela transliteracao nas linhas `lema<TAB>transliteracao` da referencia (plano 12). Para as 26
 * colisoes, `rotulo#2` escolhe o segundo lema na ordem do arquivo. Ambiguo ou desconhecido lanca.
 */
export function resolverLema(rotulo: string, linhasDaReferencia: readonly string[]): string {
  const [base = "", indice] = rotulo.split("#");
  const lemas = linhasDaReferencia
    .map((linha) => linha.split("\t") as [string, string])
    .filter(([, t]) => t === base)
    .map(([lema]) => lema);
  if (lemas.length === 0) throw new Error(`transliteracao desconhecida: ${base}`);
  if (indice === undefined) {
    if (lemas.length > 1)
      throw new Error(`transliteracao ambigua: ${base} (${lemas.length} lemas; use ${base}#N)`);
    return lemas[0] as string;
  }
  const posicao = Number(indice);
  const lema = Number.isInteger(posicao) ? lemas[posicao - 1] : undefined;
  if (lema === undefined)
    throw new Error(`transliteracao ${base}#${indice}: indice fora de 1..${lemas.length}`);
  return lema;
}

// ───────────────────────────── linha de comando ─────────────────────────────

type DadosDoGrego = {
  pares: [number, string][];
  lemasDoVersiculo: Map<number, string[]>;
  comGrego: Set<number>;
  lemas: Map<string, { frequencia: number; en: string[]; glosas: string[] }>;
  linhasDaReferencia: string[];
  transliteracao: Map<string, string>;
};

function lerLinhas(caminho: string): string[] {
  return readFileSync(caminho, "utf8")
    .split("\n")
    .filter((l) => l.length > 0);
}

function carregarGrego(): DadosDoGrego {
  const pares: [number, string][] = [];
  const lemasDoVersiculo = new Map<number, string[]>();
  for (const linha of lerLinhas(CAMINHO_PARES)) {
    const [v, lema] = linha.split("\t") as [string, string];
    const id = Number(v);
    pares.push([id, lema]);
    const lista = lemasDoVersiculo.get(id) ?? [];
    lista.push(lema);
    lemasDoVersiculo.set(id, lista);
  }
  const comGrego = new Set(lerLinhas(CAMINHO_GREGO).map(Number));
  const lemas = new Map<string, { frequencia: number; en: string[]; glosas: string[] }>();
  for (const linha of lerLinhas(CAMINHO_LEMAS)) {
    const c = linha.split("\t");
    lemas.set(c[0] as string, {
      frequencia: Number(c[1]),
      en: [c[2], c[3], c[4]].filter((x): x is string => !!x),
      glosas: [c[5], c[6], c[7]].filter((x): x is string => !!x),
    });
  }
  const linhasDaReferencia = lerLinhas(CAMINHO_REFERENCIA);
  const transliteracao = new Map(linhasDaReferencia.map((l) => l.split("\t") as [string, string]));
  return { pares, lemasDoVersiculo, comGrego, lemas, linhasDaReferencia, transliteracao };
}

async function comBanco<T>(fn: (c: pg.Client) => Promise<T>): Promise<T> {
  const cliente = new pg.Client({ connectionString: urlDoPapel("app", { agrupada: false }) });
  await cliente.connect();
  try {
    await cliente.query("begin read only");
    return await fn(cliente);
  } finally {
    await cliente.query("rollback").catch(() => undefined);
    await cliente.end();
  }
}

function consultaReal(cliente: pg.Client): ConsultaTsvector {
  return async (texto) => {
    const r = await cliente.query<{ l: string }>(
      "select unnest(tsvector_to_array(to_tsvector('public.pt_unaccent', $1))) as l",
      [texto],
    );
    return r.rows.map((x) => x.l);
  };
}

function tsquery(lexemas: readonly string[]): string {
  for (const l of lexemas) if (!LEXEMA.test(l)) throw new Error("lexema fora do formato");
  return lexemas.map((l) => `'${l}'`).join(" | ");
}

async function achadosDe(cliente: pg.Client, lexemas: readonly string[]): Promise<number[]> {
  const r = await cliente.query<{ versiculo_id: number }>(
    "select versiculo_id from acervo.texto_versiculo where texto_id = $1 and tsv_mapa @@ $2::tsquery order by 1",
    [TEXTO_ID, tsquery(lexemas)],
  );
  return r.rows.map((x) => Number(x.versiculo_id));
}

const esquemaRascunho = z.strictObject({
  familias: z.array(
    z.strictObject({
      id: z.string().regex(ID),
      formas: z.array(z.string()).optional(),
      lexemas: z.array(z.string().regex(LEXEMA)).optional(),
      /** So para --propor: palavras inglesas das glosas do MACULA que sugerem os lemas candidatos. */
      ingles: z.array(z.string()).optional(),
      lemas: z.array(z.strictObject({ t: z.string().min(1), glosa: z.string().min(1) })).optional(),
    }),
  ),
});

type Medida = {
  id: string;
  lexemas: string[];
  lemas: { lema: string; glosa: string }[];
  resultado: ResultadoDeCobertura;
  porLema: { rotulo: string; versiculos: number }[];
  vizinhos: { rotulo: string; en: string; n: number }[];
};

function medirFamilia(
  achados: readonly number[],
  dados: DadosDoGrego,
  id: string,
  lexemas: string[],
  lemas: { lema: string; glosa: string }[],
): Medida {
  const candidatos = lemas.map((l) => l.lema);
  const resultado = cobertura({
    versiculosAchados: achados,
    paresVersiculoLema: dados.pares,
    lemasCandidatos: candidatos,
    // Ausente do grego critico = achado que `versiculos-com-grego.txt` nao traz (a lista fechada de 11, plano 11).
    ausentes: achados.filter((v) => !dados.comGrego.has(v)),
  });
  const porLema = lemas.map(({ lema }) => ({
    rotulo: dados.transliteracao.get(lema) ?? "?",
    versiculos: achados.filter((v) => dados.lemasDoVersiculo.get(v)?.includes(lema)).length,
  }));
  const contagem = new Map<string, number>();
  for (const v of resultado.descobertos)
    for (const lema of dados.lemasDoVersiculo.get(v) ?? [])
      contagem.set(lema, (contagem.get(lema) ?? 0) + 1);
  const vizinhos = [...contagem.entries()]
    .sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))
    .slice(0, 8)
    .map(([lema, n]) => ({
      rotulo: dados.transliteracao.get(lema) ?? "?",
      en: dados.lemas.get(lema)?.en[0] ?? "",
      n,
    }));
  return { id, lexemas, lemas, resultado, porLema, vizinhos };
}

function emitirDicionario(medidas: readonly Medida[]): string {
  const familias: FamiliaDoDicionario[] = [];
  const descartadas: Dicionario["descartadas"] = [];
  for (const m of [...medidas].sort((a, b) => (a.id < b.id ? -1 : 1))) {
    const c = truncarCobertura(m.resultado.cobertura);
    if (c >= COBERTURA_MINIMA)
      familias.push({
        id: m.id,
        lexemas: m.lexemas,
        lemas: m.lemas,
        cobertura: c,
        n_versiculos: m.resultado.comGrego,
        ausentes_do_grego: m.resultado.ausentes,
      });
    else
      descartadas.push({
        id: m.id,
        lexemas: m.lexemas,
        cobertura: c,
        n_versiculos: m.resultado.comGrego,
        motivo: MOTIVO_SEM_DISTINCAO,
      });
  }
  const corpo = YAML.stringify(
    { rotulo: ROTULO_DICIONARIO, familias, descartadas },
    { lineWidth: 0 },
  );
  const cabecalho = [
    "# Dicionario palavra-lema do Mapa (plano 03-24, MAPA-03, D-12).",
    `# ${ROTULO_DICIONARIO}: proposto por IA a partir das glosas inglesas do MACULA e medido contra o texto real.`,
    "# A chave e o LEXEMA que o Postgres produz (public.pt_unaccent), nao a palavra digitada. Cobertura = achados com algum",
    "# lema candidato / achados que tem grego; familia abaixo de 0,90 vai para `descartadas`. A precisao e auditada por",
    "# outro fornecedor de IA no plano 25. Gerado por scripts/mapa/dicionario.ts --medir --gravar; nao editar a mao.",
    "",
  ].join("\n");
  return `${cabecalho}${corpo}`;
}

function carregarContextoDeValidacao(dados: DadosDoGrego): ContextoDeValidacao {
  return { lemas: new Set(dados.lemas.keys()), transliteracao: dados.transliteracao };
}

function argumento(args: readonly string[], nome: string): string | undefined {
  const i = args.indexOf(nome);
  return i >= 0 ? args[i + 1] : undefined;
}

async function principal(args: readonly string[]): Promise<number> {
  const modo = args[0];
  if (modo === "--validar") {
    const dados = carregarGrego();
    const conteudo = readFileSync(CAMINHO_DICIONARIO, "utf8");
    const reprovacoes = validarDicionario(conteudo, carregarContextoDeValidacao(dados));
    for (const r of reprovacoes) console.log(`REPROVADO ${r.motivo}: ${r.mensagem}`);
    const lido = reprovacoes.length === 0 ? lerDicionario(conteudo) : undefined;
    console.log(
      reprovacoes.length === 0
        ? `OK dicionario familias=${lido?.familias.length} descartadas=${lido?.descartadas.length} bytes=${Buffer.byteLength(conteudo)}`
        : `FALHOU dicionario reprovacoes=${reprovacoes.length}`,
    );
    return reprovacoes.length === 0 ? 0 : 1;
  }
  if (modo === "--candidatos") {
    // Lemas cuja glosa inglesa contem a palavra: a proposta de candidatos parte das glosas do MACULA.
    const dados = carregarGrego();
    const porLema = new Map<string, number>();
    for (const [, lema] of dados.pares) porLema.set(lema, (porLema.get(lema) ?? 0) + 1);
    for (const palavra of (args[1] ?? "").split(",").filter(Boolean)) {
      const re = new RegExp(`\\b${palavra.replace(/[^a-zA-Z' -]/g, "")}\\b`, "i");
      console.log(`# ${palavra}`);
      const achados = [...dados.lemas.entries()]
        .filter(([, d]) => d.en.some((e) => re.test(e)) || d.glosas.some((g) => re.test(g)))
        .sort((a, b) => b[1].frequencia - a[1].frequencia);
      for (const [lema, d] of achados.slice(0, 25)) {
        const rotulo = dados.transliteracao.get(lema) ?? "?";
        const colisoes = dados.linhasDaReferencia.filter((l) => l.endsWith(`\t${rotulo}`)).length;
        console.log(
          `${rotulo}${colisoes > 1 ? "#?" : ""}\tn=${d.frequencia}\t${d.en.join("/")}\t${d.glosas.slice(0, 2).join("/")}`,
        );
      }
    }
    return 0;
  }
  if (modo === "--vocabulario") {
    // Todos os lexemas da edicao exibida, com o numero de versiculos: de onde se escolhe a familia.
    const linhas = await comBanco(async (c) => {
      const r = await c.query<{ word: string; ndoc: number }>(
        "select word, ndoc from ts_stat($q$select tsv_mapa from acervo.texto_versiculo where texto_id = 'blivre-n4' and tsv_mapa <> ''::tsvector$q$) order by word",
      );
      return r.rows.map((x) => `${x.word}\t${x.ndoc}`);
    });
    const saida = argumento(args, "--saida");
    if (saida !== undefined) writeFileSync(saida, `${linhas.join("\n")}\n`, "utf8");
    console.log(`VOCABULARIO lexemas=${linhas.length}${saida !== undefined ? " gravado" : ""}`);
    if (saida === undefined) for (const l of linhas) console.log(l);
    return 0;
  }
  if (modo === "--lexemas") {
    const formas = (args[1] ?? "").split(",").filter(Boolean);
    const lexemas = await comBanco((c) => lexemasDe(formas, consultaReal(c)));
    console.log(lexemas.join(" "));
    return 0;
  }
  if (modo === "--medir") {
    const arquivo = args[1];
    if (arquivo === undefined) throw new Error("uso: --medir <rascunho.yaml> [--gravar]");
    const rascunho = esquemaRascunho.parse(YAML.parse(readFileSync(arquivo, "utf8")));
    const dados = carregarGrego();
    const medidas = await comBanco(async (c) => {
      const consulta = consultaReal(c);
      const saida: Medida[] = [];
      for (const f of rascunho.familias) {
        const lexemas = [
          ...new Set([...(f.lexemas ?? []), ...(await lexemasDe(f.formas ?? [], consulta))]),
        ].sort();
        if (lexemas.length === 0) throw new Error(`familia ${f.id}: sem lexemas`);
        if ((f.lemas ?? []).length === 0) throw new Error(`familia ${f.id}: sem lemas`);
        const lemas = (f.lemas ?? []).map((l) => ({
          lema: resolverLema(l.t, dados.linhasDaReferencia),
          glosa: l.glosa,
        }));
        const achados = await achadosDe(c, lexemas);
        saida.push(medirFamilia(achados, dados, f.id, lexemas, lemas));
      }
      return saida;
    });
    for (const m of medidas) {
      const r = m.resultado;
      console.log(
        `${m.id}\tcobertura=${truncarCobertura(r.cobertura)}\tcom_grego=${r.comGrego}\tausentes=${r.ausentes}\tlexemas=${m.lexemas.join(",")}\tlemas=${m.porLema.map((p) => `${p.rotulo}:${p.versiculos}`).join(",")}`,
      );
      if (r.cobertura < COBERTURA_MINIMA)
        console.log(
          `  descobertos: ${r.descobertos.length}; vizinhos: ${m.vizinhos.map((v) => `${v.rotulo}(${v.en})x${v.n}`).join(" ")}`,
        );
    }
    if (args.includes("--gravar")) {
      const texto = emitirDicionario(medidas);
      const reprovacoes = validarDicionario(texto, carregarContextoDeValidacao(dados));
      for (const r of reprovacoes) console.log(`REPROVADO ${r.motivo}: ${r.mensagem}`);
      if (reprovacoes.length > 0) return 1;
      writeFileSync(CAMINHO_DICIONARIO, texto, "utf8");
      console.log(`GRAVADO dicionario-pt-lema.yaml bytes=${Buffer.byteLength(texto)}`);
    }
    return 0;
  }
  if (modo === "--propor") {
    // Para cada familia do rascunho: os lemas cuja glosa inglesa casa com as palavras de `ingles`, ordenados pelo numero
    // de versiculos achados pela familia que os contem. E a proposta de candidatos pela glosa (plano 24); a escolha
    // final e do autor da proposta.
    const arquivo = args[1];
    if (arquivo === undefined) throw new Error("uso: --propor <rascunho.yaml>");
    const rascunho = esquemaRascunho.parse(YAML.parse(readFileSync(arquivo, "utf8")));
    const dados = carregarGrego();
    await comBanco(async (c) => {
      const consulta = consultaReal(c);
      for (const f of rascunho.familias) {
        const lexemas = [
          ...new Set([...(f.lexemas ?? []), ...(await lexemasDe(f.formas ?? [], consulta))]),
        ].sort();
        const achados = (await achadosDe(c, lexemas)).filter((v) => dados.comGrego.has(v));
        const contagem = new Map<string, number>();
        for (const v of achados)
          for (const l of new Set(dados.lemasDoVersiculo.get(v) ?? []))
            contagem.set(l, (contagem.get(l) ?? 0) + 1);
        const res = (f.ingles ?? []).map(
          (w) => new RegExp(`\\b${w.replace(/[^a-zA-Z' -]/g, "")}`, "i"),
        );
        const candidatos = [...contagem.entries()]
          .filter(([lema]) => {
            const d = dados.lemas.get(lema);
            return (
              d !== undefined &&
              res.some((re) => d.en.some((e) => re.test(e)) || d.glosas.some((g) => re.test(g)))
            );
          })
          .sort((a, b) => b[1] - a[1])
          .slice(0, 12);
        console.log(`## ${f.id} lexemas=${lexemas.join(",")} com_grego=${achados.length}`);
        for (const [lema, n] of candidatos) {
          const rotulo = dados.transliteracao.get(lema) ?? "?";
          const dup = dados.linhasDaReferencia.filter((l) => l.endsWith(`\t${rotulo}`)).length > 1;
          console.log(
            `  ${rotulo}${dup ? "#?" : ""}\tn=${n}\t${dados.lemas.get(lema)?.en.join("/")}`,
          );
        }
      }
    });
    return 0;
  }
  if (modo === "--amostra") {
    // Amostra para a auditoria do plano 25: 5 versiculos por familia, semente fixa, com o texto em portugues. O texto
    // vem do banco; o grego sai so transliterado.
    const semente = Number(argumento(args, "--semente") ?? "20261130");
    const dados = carregarGrego();
    const dicionario = lerDicionario(readFileSync(CAMINHO_DICIONARIO, "utf8"));
    const linhas = await comBanco(async (c) => {
      const familias: FamiliaParaAmostra[] = [];
      for (const f of dicionario.familias) {
        const achados = await achadosDe(c, f.lexemas);
        const candidatos = new Set(f.lemas.map((l) => l.lema));
        familias.push({
          id: f.id,
          versiculos: achados.map((v) => ({
            versiculo: v,
            lemas: (dados.lemasDoVersiculo.get(v) ?? []).filter((l) => candidatos.has(l)),
          })),
        });
      }
      const amostra = amostraDePrecisao(familias, 5, semente);
      const ids = amostra.map((a) => a.versiculo);
      const textos = await c.query<{ versiculo_id: number; conteudo: string }>(
        "select versiculo_id, conteudo from acervo.texto_versiculo where texto_id = $1 and versiculo_id = any($2::int[])",
        [TEXTO_ID, ids],
      );
      const textoDe = new Map(
        textos.rows.map((t) => [Number(t.versiculo_id), t.conteudo.replace(/[]/g, "")]),
      );
      return amostra.map((a, i) => {
        const f = dicionario.familias.find((x) => x.id === a.familia);
        const candidatosPresentes = a.lemas.map((l) => {
          const glosa = f?.lemas.find((x) => x.lema === l)?.glosa ?? "";
          return `${dados.transliteracao.get(l) ?? "?"} (${dados.lemas.get(l)?.en[0] ?? ""}; "${glosa}")`;
        });
        const todos = (dados.lemasDoVersiculo.get(a.versiculo) ?? [])
          .map((l) => dados.transliteracao.get(l) ?? "?")
          .join(" ");
        return `${i + 1} | ${a.versiculo} | ${a.familia} | ${candidatosPresentes.join(" ; ")} | ${(textoDe.get(a.versiculo) ?? "").replace(/\s+/g, " ")} | ${todos}`;
      });
    });
    console.log(`AMOSTRA semente=${semente} itens=${linhas.length}`);
    for (const l of linhas) console.log(l);
    return 0;
  }
  console.error(
    "uso: dicionario.ts --validar | --vocabulario | --lexemas <formas> | --candidatos <ingles,...> | --propor <rascunho> | --medir <rascunho> [--gravar] | --amostra",
  );
  return 2;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  principal(process.argv.slice(2)).then(
    (codigo) => process.exit(codigo),
    (erro) => {
      // Texto seguro: nunca a URL do banco nem parametros; so a mensagem do proprio script.
      const mensagem = erro instanceof Error && erro.constructor === Error ? erro.message : "falha";
      console.error(`dicionario falhou: ${mensagem}`);
      process.exit(1);
    },
  );
}
