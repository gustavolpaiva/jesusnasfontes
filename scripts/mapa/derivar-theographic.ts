// Derivador do Theographic (plano 03-09, D-07, D-08, MAPA-11, T-03-16). A defesa é a LISTA DE
// PERMISSÕES: de cada tabela só entram os campos declarados aqui — Pessoa { id, nome_en }, Lugar
// { id, nome_en, latitude, longitude } (coordenada guardada como atributo, sem exibição), evento
// { id, titulo_en, ordem, versiculos[] } e as ligações versículo-Pessoa/Lugar dos QUATRO
// EVANGELHOS (verseID com livro 40 a 43). Nenhum campo de data, ano, duração, `sortKey`, texto de
// dicionário ou carimbo (`modified`/`createdTime`) atravessa: o que não está na lista não é lido, e
// o `z.strictObject` por tipo reprova campo desconhecido NA SAÍDA. A `ordem` do evento vem do
// `eventID`, NUNCA de data (Pitfall 2). As contagens são conferidas contra o bloco `esperado` do
// YAML da origem (fixado antes da derivação): divergência reprova. Sem rede: o bruto já veio
// conferido do despachante.

import { z } from "zod";
import { decompor } from "../../src/modules/referencias/chave";
import type { BrutoVerificado, ResultadoDoDerivador } from "./derivar";
import { ErroOrigem, lerOrigem } from "./origens";

/** Livros dos quatro evangelhos na ordem canônica (a mesma chave BBCCCVVV do produto). */
const EVANGELHO_MIN = 40;
const EVANGELHO_MAX = 43;

/** Os 14 campos de data/duração (5 tabelas) que NUNCA entram (MAPA-11, D-08, 03-RESEARCH). */
export const CAMPOS_PROIBIDOS = [
  "books.yearWritten",
  "events.startDate",
  "events.duration",
  "events.lag",
  "events.lagType",
  "events.sortKey",
  "events.rangeFlag",
  "people.birthYear",
  "people.deathYear",
  "people.minYear",
  "people.maxYear",
  "places.startYear",
  "places.endYear",
  "verses.yearNum",
] as const;

/** Carimbos e texto de dicionário: não são datas de conteúdo, mas também não entram. */
const CARIMBOS_PROIBIDOS = ["modified", "createdTime", "dictText", "dictionaryText"] as const;

/** Id textual: slug do registro (ou o identificador estável de lookup), minúsculo com _ e -. */
const RE_ID = /^[a-z0-9_-]+$/;
/**
 * Contrato do id calibrado na forma REAL dos slugs do commit fixado (204 pessoas + 62 lugares
 * medidos): segmentos separados por sublinhado, cada um só LETRAS (hífen apenas entre letras, como
 * "country-of-the-gerasenes_1303" — nenhum dígito dentro do segmento, medido nos 266 ids); só o
 * ÚLTIMO segmento pode ser número puro, de 1 a 4 dígitos (o personID/placeID, máximo medido 7400).
 * Id com data na forma reprova (achados ALTA das rodadas 5 e 6: "jesus_0030-04-04",
 * "jesus-0030-04-04_904", "jesus_99999", "jesus_-4003").
 */
const RE_SEGMENTO_SO_LETRAS = /^[a-z]+(-[a-z]+)*$/;
const RE_NUMERO_CURTO = /^\d{1,4}$/;

function conferirId(id: string, contexto: string): void {
  if (!RE_ID.test(id)) return; // a mensagem genérica sai de quem chamou
  if (!/[a-z]/.test(id)) throw new ErroOrigem(`${contexto}: id sem parte textual: ${id}`);
  const segmentos = id.split("_");
  for (const [i, segmento] of segmentos.entries()) {
    const ultimo = i === segmentos.length - 1;
    if (ultimo && RE_NUMERO_CURTO.test(segmento)) continue; // personID/placeID no fim
    if (!RE_SEGMENTO_SO_LETRAS.test(segmento))
      throw new ErroOrigem(`${contexto}: id fora da forma dos slugs: ${id}`);
  }
  // Data por extenso dentro do id (achados ALTA das rodadas 7 e 17: "jesus_april_fourth_thirty_904",
  // "jesus_ano_dezessete", "jesus_thirty_first_year_904"): os padrões de PALAVRA — inclusive a regra
  // compartilhada de ano/idade — valem para o id com os separadores normalizados como espaço; os
  // padrões que dependem de algarismo corrido não valem (o personID do fim é número legítimo).
  const normalizado = normalizarParaGuardaDeData(id);
  for (const padrao of PADROES_DE_DATA_PALAVRA) {
    if (padrao.test(normalizado))
      throw new ErroOrigem(`theographic: id com padrão de data em ${contexto}: ${id}`);
  }
}
/** Coordenada do Theographic: string numérica decimal (o bruto guarda como string). */
const RE_COORDENADA = /^-?\d+(\.\d+)?$/;
const RE_VERSE_ID = /^\d{8}$/;

/**
 * MAPA-11 no texto LIVRE (achados ALTA da revisão cruzada, rodadas 1 a 17): `z.strictObject` restringe
 * CHAVES, mas o valor é texto de terceiro — a data também viaja como CONTEÚDO ("Jesus (0030-04-04)",
 * "Josiah (-4003)", "Jesus (30 B.C.)", "Jesus (April 4, 30)", "Jesus (May 4, 30)", "Jesus (04/04/30)",
 * "Jesus (30 Apr)", "Jesus (4 BCE)", "Jesus (30 CE)", "Jesus (April fourth, thirty)", "Jesus (in the
 * year thirty)", "Jesus (in the thirty first year)", "Jesus (ano dezessete)"). A derivação
 * reprova em vez de publicar. Classe coberta: corrida de 3 ou mais dígitos (ano astronômico, data
 * ISO), era como palavra (BCE/BC/CE/AD — "Adam" e "Caesarea" não casam: exigem a borda depois) ou
 * pontuada ("B.C.", "B.C.E.", "A.D.", "C.E.", "A.C.", com ou sem o ponto final), mês colado a número
 * em qualquer ordem (nome completo ou abreviado, inclusive "May", com algarismo OU escrito por
 * extenso: "April fourth"; "Marks" não casa: exige a borda depois), ordinal + "of" + mês ("the
 * fourth of April") e trinca numérica com separador coerente ("4/4/30", "4.4.30", "30-04-04"), e a
 * REGRA COMPARTILHADA DE ANO/IDADE (rodadas 16 e 17): menção de year/years/ano/anos/age/idade junto
 * de número em qualquer forma e em qualquer ordem. Medido no commit fixado: nenhum `name` (204),
 * `kjvName` (62) ou `title` (123) casa — reprovação é achado, não falso positivo (a exceção
 * documentada é o composto de duração "18-year Infirmity", título real, ver a máscara abaixo). O
 * que a guarda NÃO cobre (prosa arbitrária de dicionário num campo da lista) fica atrás da
 * conferência de proveniência: o despachante só entrega bruto com o sha256 registrado, e
 * `derivarDoConjunto` reconfere o sha256 de cada bruto contra o registro.
 */
const MESES =
  "January|February|March|April|May|June|July|August|September|October|November|December|Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec|Nisan|Iyar|Sivan|Tammuz|Av|Elul|Ellul|Tishrei|Tishri|Cheshvan|Marcheshvan|Kislev|Tevet|Shevat|Adar|janeiro|fevereiro|março|abril|maio|junho|julho|agosto|setembro|outubro|novembro|dezembro";
const NUMEROS =
  "one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred|thousand|um|uma|dois|duas|três|tres|quatro|cinco|seis|sete|oito|nove|dez|onze|doze|treze|catorze|quatorze|quinze|dezesseis|dezasseis|dezassete|dezessete|dezoito|dezenove|dezanove|vinte|trinta|quarenta|cinquenta|sessenta|setenta|oitenta|noventa|cem|mil";
const ORDINAIS =
  "first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth|eleventh|twelfth|thirteenth|fourteenth|fifteenth|sixteenth|seventeenth|eighteenth|nineteenth|twentieth|thirtieth|primeiro|primeira|segundo|segunda|terceiro|terceira|quarto|quarta|quinto|quinta|sexto|sexta|sétimo|setimo|sétima|setima|oitavo|oitava|nono|nona|décimo|decimo|décima|decima|vigésimo|vigesimo|trigésimo|trigesimo";
/** Algarismo com sufixo ordinal opcional: "4", "4th". */
const ALGARISMO_ORDINAL = "\\d{1,2}(st|nd|rd|th)?";
/** Conectivos entre o número e o mês: "day of", "de", "do", "the"… (pt e en). */
const CONECTIVOS = "(day|days|month|of|de|do|da|dos|das|the)";
/**
 * REGRA COMPARTILHADA DE ANO/IDADE (raiz da classe das rodadas 16 e 17 do Codex): a data de conteúdo
 * também viaja como MENÇÃO de ano ou idade junto de um número — "in the year thirty" (rodada 16),
 * "in the thirty first year", "ano dezessete" (rodada 17), "30 years", "trinta e um anos", "age 30",
 * "idade de trinta" — em QUALQUER ordem (palavra antes ou depois do número), com o número escrito
 * como algarismo (com ou sem sufixo ordinal), cardinal ou ordinal por extenso (inglês e português,
 * nas duas grafias divergentes: dezessete/dezassete, dezesseis/dezasseis, dezenove/dezanove),
 * simples ou em sequência ("thirty first", "trinta e um"), colado ou separado ("year30", "30year").
 * Vale para texto LIVRE e para o id. Bordas: só a da ESQUERDA da palavra de ano e a da DIREITA do
 * número — a junção número-ano pode vir colada; "Agee", "Hanoch", "Lebanon", "Bethphage" e
 * "Anointed" não casam (medido nos 389 textos e 4.364 slugs do commit fixado: 0 casamentos).
 */
const PALAVRAS_DE_ANO_OU_IDADE = "years?|anos?|ages?|idades?";
/** Número em qualquer forma: algarismo com sufixo ordinal opcional, cardinal ou ordinal por extenso. */
const NUMERO_DE_QUALQUER_FORMA = `(?:${ALGARISMO_ORDINAL}|${NUMEROS}|${ORDINAIS})`;
/** Sequência de números ("thirty first", "trinta e um" — com "and"/"e" opcional entre eles). */
const SEQUENCIA_NUMERICA = `${NUMERO_DE_QUALQUER_FORMA}(?:\\s+(?:and|e)?\\s+${NUMERO_DE_QUALQUER_FORMA})*`;
/** Conectivos entre a palavra de ano/idade e o número ("year of 30", "no ano de 30"). */
const CONECTIVOS_DE_ANO = "of|de|do|da|dos|das";
const REGRAS_DE_ANO_OU_IDADE = [
  // ano/idade ANTES do número (rodada 16): "in the year thirty", "ano dezessete", "year30"
  new RegExp(
    `\\b(${PALAVRAS_DE_ANO_OU_IDADE})(\\s+(?:${CONECTIVOS_DE_ANO}))?\\s*(?:the\\s+)?(${SEQUENCIA_NUMERICA})\\b`,
    "i",
  ),
  // número ANTES do ano/idade (rodada 17): "in the thirty first year", "30 years", "30year"
  new RegExp(
    `\\b(${SEQUENCIA_NUMERICA})(\\s+(?:${CONECTIVOS_DE_ANO}))?\\s*(${PALAVRAS_DE_ANO_OU_IDADE})\\b`,
    "i",
  ),
];
/**
 * Composto de DURAÇÃO (inglês): algarismo colado a year/anos por hífen MODIFICANDO o substantivo que
 * o segue — "Healing Woman With 18-year Infirmity" (título REAL do commit fixado, Lucas 13),
 * "7-year reign". Duração não é data (rodada 16: "contagem e duração, não data"): o hífen colado do
 * composto é mascarado antes da normalização, e a regra de ano/idade não enxerga a junção. Já
 * "18-year-old" e "18-year" no fim são IDADE, não duração — o marcador de idade na frente (`old`,
 * `velho`, `velha`, `idade`) ou a falta de substantivo seguinte deixam a junção exposta à guarda.
 */
const MASCARA_COMPOSTO_DE_DURACAO =
  /(\d)-(years?|anos?)(?=[\s,;:/_–—()[\]-]+(?!old\b|velh[oa]\b|idade\b)\w+)/i;
const mascararCompostoDeDuracao = (texto: string): string =>
  texto.replace(MASCARA_COMPOSTO_DE_DURACAO, "$1§$2");
/**
 * Padrões de PALAVRA: valem para texto livre e para o id, SEMPRE sobre o texto com separadores
 * normalizados (espaço, vírgula, dois-pontos, ponto-e-vírgula, sublinhado, hífen, traço, barra e
 * parênteses/colchetes viram espaço — o ponto fica, para as eras pontuadas). Mês exige borda dos
 * dois lados ("Augustus" e "Marker" não casam); o artigo "the" é opcional dos dois lados; o número
 * pode ser algarismo, algarismo ordinal ou escrito por extenso; conectivos (en e pt) entre o dia e o
 * mês ("the fourteenth day of Nisan", "14 de Nisan"). Meses hebraicos incluídos (cronologia bíblica
 * usa "Nisan 14").
 */
const PADROES_DE_DATA_PALAVRA = [
  /\b(BCE|BC|CE|AD)\b/i,
  /\bB\.C(\.E)?\.?|\bA\.D\.?|\bC\.E\.?|\bA\.C\.?|\bD\.C\.?/i,
  new RegExp(
    `\\b(${MESES})\\b(\\s+(of|de|do|da))*[.\\s]*(the\\s+)?(${ALGARISMO_ORDINAL}|${NUMEROS}|${ORDINAIS})\\b`,
    "i",
  ),
  new RegExp(
    `\\b(the\\s+)?(${ALGARISMO_ORDINAL}|${NUMEROS}|${ORDINAIS})(\\s+${CONECTIVOS})*\\s+(${MESES})\\b`,
    "i",
  ),
  // regra compartilhada de ano/idade (rodadas 16 e 17), nas duas ordens:
  ...REGRAS_DE_ANO_OU_IDADE,
];
/** Estes valem só para o texto livre, no BRUTO (o id tem número legítimo no fim): corrida de 3 ou
 * mais dígitos e trinca numérica com separador coerente, com espaço tolerado ao redor ("4/4/30",
 * "4.4.30", "4 / 4 / 30", "30-04-04"). */
const RE_CORRIDA_DE_DIGITOS = /\d{3,}/;
const RE_TRINCA_NUMERICA = /\b\d{1,2}\s*([/.-])\s*\d{1,2}\s*\1\s*\d{2,4}\b/;
const separadoresViramEspaco = (texto: string): string => texto.replace(/[\s,;:/_–—()[\]-]+/g, " ");
/**
 * Normalização ÚNICA das guardas de palavra — texto livre e id passam pela MESMA regra de
 * ano/idade: o composto de duração é mascarado ANTES (o hífen colado do composto não é separador),
 * e os separadores viram espaço.
 */
const normalizarParaGuardaDeData = (texto: string): string =>
  separadoresViramEspaco(mascararCompostoDeDuracao(texto));

function conferirTextoSemData(texto: string, contexto: string): void {
  const mensagem = `theographic: texto com padrão de data em ${contexto}: ${texto}`;
  if (RE_CORRIDA_DE_DIGITOS.test(texto) || RE_TRINCA_NUMERICA.test(texto))
    throw new ErroOrigem(mensagem);
  const normalizado = normalizarParaGuardaDeData(texto);
  for (const padrao of PADROES_DE_DATA_PALAVRA) {
    if (padrao.test(normalizado)) throw new ErroOrigem(mensagem);
  }
}

export type RegistroTheographic = {
  id: string;
  createdTime?: unknown;
  fields: Record<string, unknown>;
};

export type TabelasTheographic = {
  verses: RegistroTheographic[];
  people: RegistroTheographic[];
  places: RegistroTheographic[];
  events: RegistroTheographic[];
  books: RegistroTheographic[];
};

/** LISTA DE PERMISSÕES por tipo de saída: campo desconhecido reprova (z.strictObject, T-03-16). */
export const EsquemaPessoa = z.strictObject({
  id: z.string().regex(RE_ID),
  nome_en: z.string().min(1),
});

export const EsquemaLugar = z.strictObject({
  id: z.string().regex(RE_ID),
  nome_en: z.string().min(1),
  latitude: z.string().regex(RE_COORDENADA),
  longitude: z.string().regex(RE_COORDENADA),
});

export const EsquemaEvento = z.strictObject({
  id: z.string().regex(RE_ID),
  titulo_en: z.string().min(1),
  /** Ordem do texto, derivada do eventID — nunca de data, sortKey ou ano. */
  ordem: z.number().int().min(1),
  versiculos: z.array(z.number().int()).min(1),
});

export const EsquemaParalela = z.strictObject({
  id: z.string().regex(RE_ID),
  /** Intervalos contíguos por evangelho (chaves BBCCCVVV consecutivas; virada de capítulo quebra). */
  intervalos: z
    .array(
      z.strictObject({
        livro: z.number().int().min(EVANGELHO_MIN).max(EVANGELHO_MAX),
        inicio: z.number().int(),
        fim: z.number().int(),
      }),
    )
    .min(1),
});

export const EsperadoTheographic = z.strictObject({
  pessoas: z.number().int().min(0),
  lugares: z.number().int().min(0),
  ligacoes_versiculo_pessoa: z.number().int().min(0),
  ligacoes_versiculo_lugar: z.number().int().min(0),
  eventos: z.number().int().min(0),
  eventos_multi_evangelho: z.number().int().min(0),
});

export type Esperado = z.infer<typeof EsperadoTheographic>;
export type Contagens = Esperado;

/** Contagem de valores descartados por campo proibido (para a medição; os valores nunca são copiados). */
export type Descartados = Record<string, number>;

export type ResultadoTipos = {
  arquivos: { caminho: string; conteudo: string }[];
  contagens: Contagens;
  descartados: Descartados;
};

type Intervalo = { livro: number; inicio: number; fim: number };

// ── leitura do bruto ──────────────────────────────────────────────────────────

const TABELAS_EXIGIDAS = ["verses.json", "people.json", "places.json", "events.json", "books.json"];

const EsquemaTabela = z.array(
  z.object({
    id: z.string().min(1),
    createdTime: z.unknown(),
    fields: z.record(z.string(), z.unknown()),
  }),
);

const chaveDeTabela = (nome: string): keyof TabelasTheographic =>
  nome.slice(0, -".json".length) as keyof TabelasTheographic;

function resumir(erro: z.ZodError): string {
  return erro.issues
    .slice(0, 4)
    .map((i) => `${i.path.map(String).join(".") || "(raiz)"}: ${i.message}`)
    .join("; ");
}

/** Decodifica estrito, faz JSON.parse e confere a forma (id, fields) de cada registro. */
export function lerTabelas(brutos: readonly BrutoVerificado[]): TabelasTheographic {
  const porNome = new Map(brutos.map((b) => [b.nome, b.conteudo]));
  const saida: Partial<TabelasTheographic> = {};
  for (const nome of TABELAS_EXIGIDAS) {
    const bruto = porNome.get(nome);
    if (bruto === undefined) throw new ErroOrigem(`theographic: bruto ausente: ${nome}`);
    let texto: string;
    try {
      texto = new TextDecoder("utf-8", { fatal: true }).decode(bruto);
    } catch {
      throw new ErroOrigem(`theographic: ${nome} não decodifica como utf-8`);
    }
    let valor: unknown;
    try {
      valor = JSON.parse(texto);
    } catch {
      throw new ErroOrigem(`theographic: ${nome} não é JSON válido`);
    }
    const r = EsquemaTabela.safeParse(valor);
    if (!r.success)
      throw new ErroOrigem(
        `theographic: ${nome} fora da forma (id, createdTime, fields): ${resumir(r.error)}`,
      );
    saida[chaveDeTabela(nome)] = r.data;
  }
  const tabelas = saida as TabelasTheographic;
  for (const nome of TABELAS_EXIGIDAS) {
    const registros = tabelas[chaveDeTabela(nome)];
    if (registros === undefined) throw new ErroOrigem(`theographic: tabela não lida: ${nome}`);
  }
  return tabelas;
}

// ── derivação por lista de permissões ─────────────────────────────────────────

const eEvangelho = (verseID: string): boolean => {
  const livro = Number(verseID.slice(0, 2));
  return livro >= EVANGELHO_MIN && livro <= EVANGELHO_MAX;
};

function listaDeIds(valor: unknown, contexto: string): string[] {
  if (valor === undefined) return [];
  if (!Array.isArray(valor) || valor.some((x) => typeof x !== "string"))
    throw new ErroOrigem(`${contexto}: esperado lista de ids de registro`);
  return valor;
}

type Entrada = { id: string; registro: RegistroTheographic };

/** Indexa a tabela pelo id do registro; o id textual é o slug, senão o lookup. Id repetido reprova. */
function indexar(
  registros: readonly RegistroTheographic[],
  tabela: string,
  campoSlug: string,
  campoLookup: string,
): { porRec: Map<string, Entrada>; porId: Map<string, Entrada> } {
  const porRec = new Map<string, Entrada>();
  const porId = new Map<string, Entrada>();
  const idsDeRegistro = new Set<string>();
  for (const registro of registros) {
    // id de REGISTRO repetido sobrescreveria o índice em silêncio e moveria ligações (achado ALTA
    // da revisão cruzada, rodada 1): reprova antes de preencher qualquer mapa.
    if (idsDeRegistro.has(registro.id))
      throw new ErroOrigem(`${tabela}: id de registro repetido: ${registro.id}`);
    idsDeRegistro.add(registro.id);
    const bruto = registro.fields[campoSlug] ?? registro.fields[campoLookup];
    if (typeof bruto !== "string" || bruto.length === 0)
      throw new ErroOrigem(`${tabela}/${registro.id}: sem ${campoSlug} nem ${campoLookup}`);
    if (!RE_ID.test(bruto))
      throw new ErroOrigem(`${tabela}/${registro.id}: id fora do padrão ^[a-z0-9_-]+$: ${bruto}`);
    conferirId(bruto, `${tabela}/${registro.id}`);
    if (porId.has(bruto)) throw new ErroOrigem(`${tabela}: id repetido: ${bruto}`);
    const entrada = { id: bruto, registro };
    porRec.set(registro.id, entrada);
    porId.set(bruto, entrada);
  }
  return { porRec, porId };
}

/** Indexa os versículos pelo id do registro, validando o formato e a unicidade do verseID. */
function indexarVersiculos(registros: readonly RegistroTheographic[]): Map<string, string> {
  const porRec = new Map<string, string>();
  const idsDeRegistro = new Set<string>();
  const verseIDs = new Set<string>();
  for (const registro of registros) {
    if (idsDeRegistro.has(registro.id))
      throw new ErroOrigem(`verses: id de registro repetido: ${registro.id}`);
    idsDeRegistro.add(registro.id);
    const verseID = registro.fields.verseID;
    if (typeof verseID !== "string" || !RE_VERSE_ID.test(verseID))
      throw new ErroOrigem(
        `verses/${registro.id}: verseID ausente ou fora do formato BBCCCVVV: ${String(verseID)}`,
      );
    if (verseIDs.has(verseID)) throw new ErroOrigem(`verses: verseID repetido: ${verseID}`);
    verseIDs.add(verseID);
    porRec.set(registro.id, verseID);
  }
  return porRec;
}

/** O filtro "livro 40 a 43" é conferido contra o books.json: gospel com bookOrder trocado reprova. */
function conferirEvangelhos(books: readonly RegistroTheographic[]): void {
  const esperados: [string, number][] = [
    ["Matt", 40],
    ["Mark", 41],
    ["Luke", 42],
    ["John", 43],
  ];
  const ordem = new Map<string, number>();
  for (const livro of books) {
    const osis = livro.fields.osisName;
    const bookOrder = livro.fields.bookOrder;
    if (typeof osis === "string" && typeof bookOrder === "number" && Number.isInteger(bookOrder))
      ordem.set(osis, bookOrder);
  }
  for (const [nome, esperado] of esperados) {
    const obtido = ordem.get(nome);
    if (obtido !== esperado)
      throw new ErroOrigem(
        `theographic: gospel ${nome} com bookOrder ${obtido ?? "ausente"}, esperado ${esperado} (o filtro de verseID 40-43 depende disso)`,
      );
  }
}

/** Intervalos contíguos por evangelho: chaves BBCCCVVV consecutivas dentro do mesmo livro. */
function intervalosContiguos(versiculos: readonly number[]): Intervalo[] {
  const porLivro = new Map<number, number[]>();
  for (const chave of versiculos) {
    const livro = Math.floor(chave / 1_000_000);
    const lista = porLivro.get(livro);
    if (lista) lista.push(chave);
    else porLivro.set(livro, [chave]);
  }
  const saida: Intervalo[] = [];
  for (const livro of [...porLivro.keys()].sort((a, b) => a - b)) {
    const chaves = (porLivro.get(livro) ?? []).sort((a, b) => a - b);
    let inicio = chaves[0] ?? 0;
    let fim = inicio;
    for (const chave of chaves.slice(1)) {
      if (chave === fim + 1) fim = chave;
      else {
        saida.push({ livro, inicio, fim });
        inicio = chave;
        fim = chave;
      }
    }
    saida.push({ livro, inicio, fim });
  }
  return saida;
}

function contarDescartados(tabelas: TabelasTheographic): Descartados {
  const porTabela: Record<string, readonly RegistroTheographic[]> = {
    books: tabelas.books,
    events: tabelas.events,
    people: tabelas.people,
    places: tabelas.places,
    verses: tabelas.verses,
  };
  const descartados: Descartados = {};
  for (const campo of CAMPOS_PROIBIDOS) {
    const [tabela, nome] = campo.split(".");
    if (tabela === undefined || nome === undefined)
      throw new ErroOrigem(`theographic: CAMPOS_PROIBIDOS mal formado: ${campo}`);
    descartados[campo] = (porTabela[tabela] ?? []).filter(
      (r) => r.fields[nome] !== undefined,
    ).length;
  }
  for (const [tabela, registros] of Object.entries(porTabela)) {
    descartados[`${tabela}.createdTime`] = registros.filter(
      (r) => r.createdTime !== undefined,
    ).length;
    for (const carimbo of CARIMBOS_PROIBIDOS) {
      if (carimbo === "createdTime") continue;
      descartados[`${tabela}.${carimbo}`] = registros.filter(
        (r) => r.fields[carimbo] !== undefined,
      ).length;
    }
  }
  return descartados;
}

/**
 * Serialização determinística no formato que o `biome` confere (G2 varre `data/`): objetos e arrays de
 * objetos expandidos a 2 espaços, e array de PRIMITIVOS colapsado numa linha quando cabe nas 100
 * colunas — senão expandido com preenchimento guloso linha a linha (mesma medida do biome). Duas
 * execuções dão bytes iguais; o lock e o `biome check` do derivado são a prova de paridade.
 */
type Json = null | boolean | number | string | Json[] | { [chave: string]: Json };

const LARGURA_LINHA = 100;
const ePrimitivo = (valor: Json): boolean => valor === null || typeof valor !== "object";
const primitivo = (valor: Json): string => JSON.stringify(valor);
const recuar = (texto: string, recuo: number): string =>
  texto
    .split("\n")
    .map((linha, i) => (i === 0 ? linha : `${" ".repeat(recuo)}${linha}`))
    .join("\n");

/** `[a, b, c]` numa linha se cabe; senão quebras gulosas de no máximo LARGURA_LINHA colunas. */
function arrayDePrimitivos(itens: readonly string[], recuo: number, prefixo: string): string {
  const inline = `[${itens.join(", ")}]`;
  if (prefixo.length + inline.length <= LARGURA_LINHA) return `${prefixo}${inline}`;
  const recuoItem = recuo + 2;
  const linhas: string[] = [];
  let atual = itens[0] ?? "";
  for (const item of itens.slice(1)) {
    if (recuoItem + `${atual}, ${item}`.length <= LARGURA_LINHA) atual = `${atual}, ${item}`;
    else {
      linhas.push(`${atual},`);
      atual = item;
    }
  }
  linhas.push(atual);
  const corpo = linhas.map((linha) => `${" ".repeat(recuoItem)}${linha}`).join("\n");
  return `${prefixo}[\n${corpo}\n${" ".repeat(recuo)}]`;
}

function campoJson(recuo: number, chave: string, valor: Json): string {
  const prefixo = `${" ".repeat(recuo)}${JSON.stringify(chave)}: `;
  if (Array.isArray(valor) && valor.length > 0 && valor.every(ePrimitivo))
    return arrayDePrimitivos(valor.map(primitivo), recuo, prefixo);
  return `${prefixo}${recuar(JSON.stringify(valor, null, 2), recuo)}`;
}

function serializarBiome(valor: Json, recuo: number): string {
  if (Array.isArray(valor)) {
    if (valor.length === 0) return "[]";
    if (valor.every(ePrimitivo))
      return arrayDePrimitivos(valor.map(primitivo), recuo, " ".repeat(recuo));
    const blocos = valor.map((item) => serializarBiome(item, recuo + 2));
    return `${" ".repeat(recuo)}[\n${blocos.join(",\n")}\n${" ".repeat(recuo)}]`;
  }
  if (valor !== null && typeof valor === "object") {
    const campos = Object.entries(valor)
      .filter(([, v]) => v !== undefined)
      .map(([chave, v]) => campoJson(recuo + 2, chave, v as Json));
    return `${" ".repeat(recuo)}{\n${campos.join(",\n")}\n${" ".repeat(recuo)}}`;
  }
  return primitivo(valor);
}

export { serializarBiome };

/** Derivação pura: das tabelas lidas aos seis arquivos, contagens e descartados. Sem disco, sem rede. */
export function derivarTipos(tabelas: TabelasTheographic): ResultadoTipos {
  conferirEvangelhos(tabelas.books);

  const pessoas = indexar(tabelas.people, "people", "slug", "personLookup");
  const lugares = indexar(tabelas.places, "places", "slug", "placeLookup");
  const verseIDPorRec = indexarVersiculos(tabelas.verses);

  // Ligações versículo-Pessoa/Lugar: só versículos dos quatro evangelhos (verseID 40 a 43).
  const pessoasPorVersiculo = new Map<number, Set<string>>();
  const lugaresPorVersiculo = new Map<number, Set<string>>();
  const adicionar = (mapa: Map<number, Set<string>>, chave: number, id: string) => {
    const lista = mapa.get(chave);
    if (lista) lista.add(id);
    else mapa.set(chave, new Set([id]));
  };
  for (const versiculo of tabelas.verses) {
    const verseID = verseIDPorRec.get(versiculo.id);
    if (verseID === undefined || !eEvangelho(verseID)) continue;
    const chave = Number(verseID);
    try {
      decompor(chave); // porta de mão única: a chave derivada é uma chave canônica válida
    } catch {
      throw new ErroOrigem(
        `verses/${versiculo.id}: verseID ${verseID} não é chave canônica BBCCCVVV válida`,
      );
    }
    for (const rec of listaDeIds(versiculo.fields.people, `verses/${versiculo.id}.people`)) {
      const pessoa = pessoas.porRec.get(rec);
      if (!pessoa)
        throw new ErroOrigem(`verses/${versiculo.id}: pessoa fora da tabela people: ${rec}`);
      adicionar(pessoasPorVersiculo, chave, pessoa.id);
    }
    for (const rec of listaDeIds(versiculo.fields.places, `verses/${versiculo.id}.places`)) {
      const lugar = lugares.porRec.get(rec);
      if (!lugar)
        throw new ErroOrigem(`verses/${versiculo.id}: lugar fora da tabela places: ${rec}`);
      adicionar(lugaresPorVersiculo, chave, lugar.id);
    }
  }

  // Pessoas e Lugares: só os ligados a versículo dos evangelhos; valida só o que entra.
  const idsPessoas = [
    ...new Set([...pessoasPorVersiculo.values()].flatMap((ids) => [...ids])),
  ].sort();
  const pessoasSaida = idsPessoas.map((id) => {
    const entrada = pessoas.porId.get(id);
    const nome = entrada?.registro.fields.name;
    if (!entrada || typeof nome !== "string" || nome.length === 0)
      throw new ErroOrigem(`people: campo name ausente ou vazio para ${id}`);
    conferirTextoSemData(nome, `people/${id}.name`);
    const pessoa = { id, nome_en: nome };
    const r = EsquemaPessoa.safeParse(pessoa);
    if (!r.success)
      throw new ErroOrigem(
        `theographic: pessoa derivada fora do contrato (${id}): ${resumir(r.error)}`,
      );
    return pessoa;
  });

  const idsLugares = [
    ...new Set([...lugaresPorVersiculo.values()].flatMap((ids) => [...ids])),
  ].sort();
  const lugaresSaida = idsLugares.map((id) => {
    const entrada = lugares.porId.get(id);
    const nome = entrada?.registro.fields.kjvName;
    const latitude = entrada?.registro.fields.latitude;
    const longitude = entrada?.registro.fields.longitude;
    if (!entrada || typeof nome !== "string" || nome.length === 0)
      throw new ErroOrigem(`places: campo kjvName ausente ou vazio para ${id}`);
    conferirTextoSemData(nome, `places/${id}.kjvName`);
    if (typeof latitude !== "string" || !RE_COORDENADA.test(latitude))
      throw new ErroOrigem(`places/${id}: latitude ausente ou fora do padrão: ${String(latitude)}`);
    if (typeof longitude !== "string" || !RE_COORDENADA.test(longitude))
      throw new ErroOrigem(
        `places/${id}: longitude ausente ou fora do padrão: ${String(longitude)}`,
      );
    const lugar = { id, nome_en: nome, latitude, longitude };
    const r = EsquemaLugar.safeParse(lugar);
    if (!r.success)
      throw new ErroOrigem(
        `theographic: lugar derivado fora do contrato (${id}): ${resumir(r.error)}`,
      );
    return lugar;
  });

  // Eventos: entram só os que tocam os evangelhos; a ordem vem do eventID, nunca de data.
  type EventoSaida = { id: string; titulo_en: string; ordem: number; versiculos: number[] };
  const eventos: EventoSaida[] = [];
  const paralelas: { id: string; intervalos: Intervalo[] }[] = [];
  const eventIDsvistos = new Set<string>();
  for (const evento of tabelas.events) {
    const chaves: number[] = [];
    for (const rec of listaDeIds(evento.fields.verses, `events/${evento.id}.verses`)) {
      const verseID = verseIDPorRec.get(rec);
      if (verseID === undefined)
        throw new ErroOrigem(`events/${evento.id}: versículo fora da tabela verses: ${rec}`);
      if (!eEvangelho(verseID)) continue;
      chaves.push(Number(verseID));
    }
    if (chaves.length === 0) continue; // evento que não toca os evangelhos não entra, não valida
    const eventID = evento.fields.eventID;
    if (typeof eventID !== "number" || !Number.isInteger(eventID))
      throw new ErroOrigem(`events/${evento.id}: eventID ausente ou não inteiro`);
    const titulo = evento.fields.title;
    if (typeof titulo !== "string" || titulo.length === 0)
      throw new ErroOrigem(`events/${evento.id}: title ausente ou vazio`);
    conferirTextoSemData(titulo, `events/${evento.id}.title`);
    const id = String(eventID);
    if (eventIDsvistos.has(id)) throw new ErroOrigem(`events: eventID repetido: ${id}`);
    eventIDsvistos.add(id);
    const versiculos = [...new Set(chaves)].sort((a, b) => a - b);
    for (const chave of versiculos) {
      try {
        decompor(chave);
      } catch {
        throw new ErroOrigem(
          `events/${evento.id}: verseID derivado não é chave canônica: ${chave}`,
        );
      }
    }
    const livros = new Set(versiculos.map((c) => Math.floor(c / 1_000_000)));
    if (livros.size > 1) {
      const paralela = { id, intervalos: intervalosContiguos(versiculos) };
      const r = EsquemaParalela.safeParse(paralela);
      if (!r.success)
        throw new ErroOrigem(`theographic: paralela fora do contrato (${id}): ${resumir(r.error)}`);
      paralelas.push(paralela);
    }
    eventos.push({ id, titulo_en: titulo, ordem: 0, versiculos });
  }
  eventos.sort((a, b) => Number(a.id) - Number(b.id));
  for (const [i, evento] of eventos.entries()) evento.ordem = i + 1;
  for (const evento of eventos) {
    const r = EsquemaEvento.safeParse(evento);
    if (!r.success)
      throw new ErroOrigem(
        `theographic: evento derivado fora do contrato (${evento.id}): ${resumir(r.error)}`,
      );
  }

  const ligacoesPessoa: { versiculo: number; id: string }[] = [];
  for (const [versiculo, ids] of [...pessoasPorVersiculo.entries()].sort((a, b) => a[0] - b[0]))
    for (const id of [...ids].sort()) ligacoesPessoa.push({ versiculo, id });
  const ligacoesLugar: { versiculo: number; id: string }[] = [];
  for (const [versiculo, ids] of [...lugaresPorVersiculo.entries()].sort((a, b) => a[0] - b[0]))
    for (const id of [...ids].sort()) ligacoesLugar.push({ versiculo, id });

  const tsv = (cabecalho: string, linhas: readonly { versiculo: number; id: string }[]): string =>
    `${cabecalho}\n${linhas.map((l) => `${l.versiculo}\t${l.id}`).join("\n")}${linhas.length > 0 ? "\n" : ""}`;
  const json = (valor: Json): string => `${serializarBiome(valor, 0)}\n`;

  return {
    arquivos: [
      { caminho: "theographic/pessoas.json", conteudo: json(pessoasSaida) },
      { caminho: "theographic/lugares.json", conteudo: json(lugaresSaida) },
      { caminho: "theographic/eventos.json", conteudo: json(eventos) },
      { caminho: "theographic/paralelas-eventos.json", conteudo: json(paralelas) },
      {
        caminho: "theographic/versiculo-pessoa.tsv",
        conteudo: tsv("versiculo_id\tpessoa_id", ligacoesPessoa),
      },
      {
        caminho: "theographic/versiculo-lugar.tsv",
        conteudo: tsv("versiculo_id\tlugar_id", ligacoesLugar),
      },
    ],
    contagens: {
      pessoas: pessoasSaida.length,
      lugares: lugaresSaida.length,
      ligacoes_versiculo_pessoa: ligacoesPessoa.length,
      ligacoes_versiculo_lugar: ligacoesLugar.length,
      eventos: eventos.length,
      eventos_multi_evangelho: paralelas.length,
    },
    descartados: contarDescartados(tabelas),
  };
}

// ── conferência contra o esperado do YAML ─────────────────────────────────────

/** A derivação falha se as contagens divergirem do `esperado` do YAML (FUND-03, MAPA-11). */
export function conferirEsperado(contagens: Contagens, esperado: Esperado): void {
  const divergencias: string[] = [];
  for (const chave of Object.keys(EsperadoTheographic.shape) as (keyof Esperado)[]) {
    if (contagens[chave] !== esperado[chave])
      divergencias.push(`${chave}: esperado ${esperado[chave]}, derivado ${contagens[chave]}`);
  }
  if (divergencias.length > 0)
    throw new ErroOrigem(
      `theographic: contagens divergem do esperado — ${divergencias.join("; ")}`,
    );
}

function lerEsperado(): Esperado {
  const origem = lerOrigem("theographic");
  if (!origem.esperado)
    throw new ErroOrigem("theographic: bloco `esperado` ausente no YAML da origem");
  const r = EsperadoTheographic.safeParse(origem.esperado);
  if (!r.success)
    throw new ErroOrigem(`theographic: bloco 'esperado' fora do contrato: ${resumir(r.error)}`);
  return r.data;
}

// ── contrato do despachante (scripts/mapa/derivar.ts) ─────────────────────────

const BRUTO_DE = {
  "theographic/pessoas.json": "people.json",
  "theographic/lugares.json": "places.json",
  "theographic/eventos.json": "events.json",
  "theographic/paralelas-eventos.json": "events.json",
  "theographic/versiculo-pessoa.tsv": "verses.json",
  "theographic/versiculo-lugar.tsv": "verses.json",
} as const;

/**
 * Contrato do despachante: recebe os cinco brutos já conferidos por sha256, deriva, confere o
 * `esperado` do YAML da origem (padrão; injetável só nos testes) e devolve os seis arquivos com a
 * proveniência do bruto de origem de cada um.
 */
export function derivarDoConjunto(
  brutos: readonly BrutoVerificado[],
  opcoes: { esperado?: Esperado } = {},
): ResultadoDoDerivador {
  // Proveniência reconfirmada aqui (o despachante já confere os bytes; o derivador confere de novo o
  // NOME → sha256 contra o registro): mutação de bruto qualquer que não seja a versão registrada da
  // origem reprova antes de derivar (achado ALTA da rodada 5: texto de dicionário injetado no bruto).
  const origem = lerOrigem("theographic");
  const shaPorNome = new Map(brutos.map((b) => [b.nome, b.sha256]));
  for (const arquivo of origem.arquivos) {
    const sha = shaPorNome.get(arquivo.nome);
    if (sha === undefined) throw new ErroOrigem(`theographic: bruto ausente: ${arquivo.nome}`);
    if (arquivo.sha256 !== sha)
      throw new ErroOrigem(
        `theographic: bruto ${arquivo.nome} fora da versão registrada (registro ${arquivo.sha256}, entregue ${sha})`,
      );
  }
  const tabelas = lerTabelas(brutos);
  const resultado = derivarTipos(tabelas);
  const esperado = opcoes.esperado ?? lerEsperado();
  conferirEsperado(resultado.contagens, esperado);

  for (const [campo, n] of Object.entries(resultado.descartados).sort())
    console.log(`DESCARTADO theographic ${campo}=${n}`);

  return {
    alvo: "derivados",
    arquivos: resultado.arquivos.map((arquivo) => {
      const nome = BRUTO_DE[arquivo.caminho as keyof typeof BRUTO_DE];
      const sha = nome === undefined ? undefined : shaPorNome.get(nome);
      if (sha === undefined)
        throw new ErroOrigem(`theographic: proveniência ausente para ${arquivo.caminho}`);
      return { caminho: arquivo.caminho, conteudo: arquivo.conteudo, bruto_sha256: sha };
    }),
  };
}
