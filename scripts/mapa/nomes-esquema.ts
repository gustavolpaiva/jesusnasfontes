// Nomes em português do Theographic (MAPA-05, D-36, MAPA-11, plano 03-26): cada Pessoa, Lugar e
// evento do derivado do plano 03-09 tem uma entrada com o nome (ou título) em português; o que não
// tem forma consagrada mostra o nome original, marcado. O esquema é reutilizado pela carga (plano
// 29). Só interpreta texto em memória e lê o derivado local; nunca abre conexão nem rede. O erro
// nomeia o campo e a regra, nunca carrega o arquivo inteiro.
//
// Uso: `pnpm exec tsx scripts/mapa/nomes-esquema.ts --conferir` (exit 0 completo, 1 reprovado).

import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parse as lerYaml } from "yaml";
import { z } from "zod";
import { ErroContrato } from "../../src/modules/acervo/schemas";

export const TAMANHO_MAX_NOME = 80;
const ID = /^[a-z0-9_-]+$/;

// MAPA-11: nenhum algarismo de ano (3 a 4 dígitos), sinal de época ou mês por extenso em nome ou
// título. Fronteira por letra Unicode, para "Adão" ou "Bacia" não casarem com "AD" ou "BC".
const ANO = /\d{3,4}/;
const EPOCA_SIGLA = /(?<![\p{L}\d])(?:BCE|BC|AD|CE)(?![\p{L}\d])/u;
const EPOCA_PONTUADA = /(?<![\p{L}\d])[ad]\.\s?C\.?/iu;
const MES =
  /(?<![\p{L}])(?:janeiro|fevereiro|marco|março|abril|maio|junho|julho|agosto|setembro|outubro|novembro|dezembro)(?![\p{L}])/iu;

// Era e ano ESCRITOS POR EXTENSO (rodada 1 da revisão cruzada do plano 03-50): "quatro mil e três anos antes de Cristo" não tem
// algarismo nem sigla. A duração ("dezoito anos") e a contagem ("cinco mil") não são data e seguem aceitas, como no derivador.
const NUMERAL_POR_EXTENSO =
  "um|uma|dois|duas|três|tres|quatro|cinco|seis|sete|oito|nove|dez|onze|doze|treze|quatorze|catorze|quinze|dezesseis|dezessete|dezoito|dezenove|vinte|trinta|quarenta|cinquenta|sessenta|setenta|oitenta|noventa|cem|cento|duzentos|trezentos|quatrocentos|quinhentos|seiscentos|setecentos|oitocentos|novecentos|mil";
const NUMERAL_SEM_ARTIGO = NUMERAL_POR_EXTENSO.replace("um|uma|", "");
const ORDINAL_POR_EXTENSO =
  "primeiro|segundo|terceiro|quarto|quinto|sexto|s[ée]timo|oitavo|nono|d[ée]cimo|vig[ée]simo|trig[ée]simo|quadrag[ée]simo|quinquag[ée]simo";
const SEQUENCIA = (palavras: string) => `(?:${palavras})(?:\\s+(?:e\\s+)?(?:${palavras}))*`;
const ALTERNATIVAS_DE_ERA = [
  // antes/depois de Cristo, da nossa era, da era comum; a era e o ano de reinado ("décimo quinto ano do reinado de Tibério")
  "(?:antes|depois)\\s+d[aoe]s?\\s+(?:Cristo|nossa\\s+era|era\\s+(?:comum|crist[ãa]))",
  "nossa\\s+era|era\\s+(?:comum|crist[ãa])",
  // "quinze anos após a morte de Herodes": localização relativa; "um ano de graça" e "permanece um ano" (duração) seguem aceitos
  `(?:${SEQUENCIA(NUMERAL_POR_EXTENSO)}|\\d+)\\s+anos?\\s+(?:antes|depois|ap[óo]s)\\b`,
  "anos?\\s+(?:antes|depois|ap[óo]s)\\s+d[eao]",
  // ordinal + ano ("décimo quinto ano do reinado") e ano + ordinal ou numeral ("ano décimo quinto de Tibério", "ano seiscentos")
  `${SEQUENCIA(ORDINAL_POR_EXTENSO)}\\s+ano\\b`,
  // "ano de uma nova oportunidade" (tema) não é data: depois de `ano` o artigo um/uma não conta como numeral; romano em maiúsculas conta ("ano XV")
  `ano\\s+(?:d[eao]\\s+)?(?:${SEQUENCIA(`${ORDINAL_POR_EXTENSO}|${NUMERAL_SEM_ARTIGO}`)}|(?-i:[IVXLC]+\\b)|\\d)`,
  `h[áa]\\s+${SEQUENCIA(NUMERAL_POR_EXTENSO)}\\s+anos`,
  // "no ano um" (o `um` sem artigo de substantivo, que a alternativa acima exclui para "ano de uma nova oportunidade") e o ano dito só
  // pelo numeral: "Batismo em vinte e nove". Só conta quando o numeral FECHA a expressão (fim, pontuação ou "de"): "em vinte e cinco dias"
  // é duração e segue aceito.
  "ano\\s+um(?![\\p{L}])",
  `em\\s+(?:vinte|trinta|quarenta|cinquenta|sessenta|setenta|oitenta|noventa|cem|cento|duzentos|trezentos|quatrocentos|quinhentos|seiscentos|setecentos|oitocentos|novecentos|mil)(?:\\s+e\\s+(?:${NUMERAL_POR_EXTENSO}))+(?![\\p{L}])(?=\\s*(?:$|[,.;:!?)]|\\s+d[eao]s?(?![\\p{L}])))`,
  // século com número: "primeiro século", "século dois", "século XII"; "deste século" (mundo) não é data
  `(?:${SEQUENCIA(`${ORDINAL_POR_EXTENSO}|${NUMERAL_POR_EXTENSO}`)})\\s+s[ée]culo`,
  `s[ée]culo\\s+(?:${SEQUENCIA(`${ORDINAL_POR_EXTENSO}|${NUMERAL_POR_EXTENSO}`)}|(?-i:[IVXLC]+\\b)|\\d)`,
].map((alternativa) => `(?<![\\p{L}])(?:${alternativa})`);
// A fronteira final vale para TODAS as alternativas (o grupo), não só para a última.
const ERA_POR_EXTENSO = new RegExp(`(?:${ALTERNATIVAS_DE_ERA.join("|")})(?![\\p{L}])`, "iu");

/**
 * Tira de um título as remissões a seções ("cf. §§ 49-51 e 114", "§ 107"): o número ali é posição no Outline, não ano. Só isto sai;
 * qualquer outro número de 3 a 4 dígitos continua sendo achado por `dataNoTexto`.
 */
export function semRemissoesDeSecao(texto: string): string {
  return texto.replace(/§§?\s*\d+(?:\s*(?:[-–]|e|,|a)\s*\d+)*/gu, " ");
}

/**
 * O que, num texto livre em português que a tela mostra, é data (MAPA-11): algarismo de ano, sinal de época, mês por extenso, era ou
 * ano por extenso. Devolve o rótulo do que achou, ou `null`. É a MESMA guarda dos nomes do Theographic, exportada para os outros
 * textos escritos por IA que chegam à tela (títulos de Robertson, nome e descrição de Tema), porque a classe "data por extenso em
 * texto livre" não se fecha campo a campo (revisão cruzada da Fase 3, plano 03-69).
 */
export function dataNoTexto(texto: string): string | null {
  if (ANO.test(texto)) return "algarismo de ano";
  if (EPOCA_SIGLA.test(texto) || EPOCA_PONTUADA.test(texto))
    return "sinal de época (BC, AD, a.C., d.C.)";
  if (MES.test(texto)) return "mês por extenso (data)";
  if (ERA_POR_EXTENSO.test(texto)) return "era ou ano por extenso";
  return null;
}

const textoSemData = (campo: string) =>
  z
    .string()
    .min(1, `${campo} não pode ser vazio`)
    .max(TAMANHO_MAX_NOME, `${campo} deve ter até ${TAMANHO_MAX_NOME} caracteres`)
    .refine((t) => t.trim() === t && t.length > 0, `${campo} não pode ter espaço nas pontas`)
    .refine((t) => !ANO.test(t), `${campo} não pode conter algarismo de ano`)
    .refine(
      (t) => !EPOCA_SIGLA.test(t) && !EPOCA_PONTUADA.test(t),
      `${campo} não pode conter sinal de época (BC, AD, a.C., d.C.)`,
    )
    .refine((t) => !MES.test(t), `${campo} não pode conter mês por extenso (data)`)
    .refine(
      (t) => !ERA_POR_EXTENSO.test(t),
      `${campo} não pode conter era ou ano por extenso (antes de Cristo, nossa era, ano e numeral, século com número)`,
    );

const id = z.string().regex(ID, "id deve usar só letras minúsculas, números, hífen ou sublinhado");

export const esquemaNomeDePessoaOuLugar = z.strictObject({
  id,
  nome_pt: textoSemData("nome_pt"),
  /** true: não há forma consagrada; `nome_pt` repete o nome original e a tela o mostra com a nota. */
  sem_forma_consagrada: z.boolean(),
});

export const esquemaTituloDeEvento = z.strictObject({
  id,
  titulo_pt: textoSemData("titulo_pt"),
});

export const esquemaNomes = z.strictObject({
  pessoas: z.array(esquemaNomeDePessoaOuLugar),
  lugares: z.array(esquemaNomeDePessoaOuLugar),
  eventos: z.array(esquemaTituloDeEvento),
});

export type Nomes = z.infer<typeof esquemaNomes>;

/** O que a conferência lê do derivado do Theographic (plano 03-09). */
export type DerivadoNomes = {
  pessoas: { id: string; nome_en: string }[];
  lugares: { id: string; nome_en: string }[];
  eventos: { id: string; titulo_en: string }[];
};

export type ContagemNomes = { pessoas: number; lugares: number; eventos: number };

/** Interpreta o YAML dos nomes; falha com ErroContrato nomeando campo e regra. */
export function interpretarNomesYaml(texto: string, arquivo = "nomes-pt.yaml"): Nomes {
  let dado: unknown;
  try {
    dado = lerYaml(texto);
  } catch {
    throw new ErroContrato(`${arquivo}: YAML ilegível`);
  }
  if (dado == null) throw new ErroContrato(`${arquivo}: arquivo vazio`);
  const resultado = esquemaNomes.safeParse(dado);
  if (!resultado.success) {
    const mensagens = resultado.error.issues.map(
      (issue) => `${issue.path.join(".") || "raiz"}: ${issue.message}`,
    );
    throw new ErroContrato(`${arquivo}: ${mensagens.join("; ")}`);
  }
  return resultado.data;
}

type EntradaComId = { id: string; nome_pt?: string; sem_forma_consagrada?: boolean };

function conferirTipo(
  tipo: string,
  entradas: readonly EntradaComId[],
  originais: ReadonlyMap<string, string>,
  problemas: string[],
): void {
  const vistos = new Set<string>();
  for (const entrada of entradas) {
    if (vistos.has(entrada.id)) {
      problemas.push(`${tipo}: id ${entrada.id} repetido`);
      continue;
    }
    vistos.add(entrada.id);
    const original = originais.get(entrada.id);
    if (original === undefined) {
      problemas.push(`${tipo}: id ${entrada.id} não existe no derivado`);
      continue;
    }
    if (entrada.sem_forma_consagrada === true && entrada.nome_pt !== original)
      problemas.push(
        `${tipo}: id ${entrada.id} marcado sem forma consagrada, mas nome_pt difere do nome original`,
      );
  }
  for (const idDoDerivado of originais.keys()) {
    if (!vistos.has(idDoDerivado)) problemas.push(`${tipo}: id ${idDoDerivado} sem entrada`);
  }
}

/**
 * Todo id do derivado tem entrada e nenhuma entrada sobra nem se repete; `sem_forma_consagrada`
 * exige o nome original. Reprova com ErroContrato listando TODOS os problemas; devolve as contagens.
 */
export function conferirCompletude(nomes: Nomes, derivado: DerivadoNomes): ContagemNomes {
  const problemas: string[] = [];
  conferirTipo(
    "pessoas",
    nomes.pessoas,
    new Map(derivado.pessoas.map((p) => [p.id, p.nome_en])),
    problemas,
  );
  conferirTipo(
    "lugares",
    nomes.lugares,
    new Map(derivado.lugares.map((l) => [l.id, l.nome_en])),
    problemas,
  );
  conferirTipo(
    "eventos",
    nomes.eventos,
    new Map(derivado.eventos.map((e) => [e.id, e.titulo_en])),
    problemas,
  );
  if (problemas.length > 0) throw new ErroContrato(`nomes-pt: ${problemas.join("; ")}`);
  return {
    pessoas: nomes.pessoas.length,
    lugares: nomes.lugares.length,
    eventos: nomes.eventos.length,
  };
}

const RAIZ = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const ARQUIVO_NOMES = path.join(RAIZ, "data", "mapa-ia", "nomes-pt.yaml");
const DIR_DERIVADO = path.join(RAIZ, "data", "mapa-derivados", "theographic");

function lerDerivado(): DerivadoNomes {
  const ler = (nome: string) =>
    JSON.parse(readFileSync(path.join(DIR_DERIVADO, `${nome}.json`), "utf8"));
  return { pessoas: ler("pessoas"), lugares: ler("lugares"), eventos: ler("eventos") };
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  if (!process.argv.slice(2).includes("--conferir")) {
    console.error("uso: tsx scripts/mapa/nomes-esquema.ts --conferir");
    process.exit(2);
  }
  try {
    const nomes = interpretarNomesYaml(readFileSync(ARQUIVO_NOMES, "utf8"), "nomes-pt.yaml");
    const c = conferirCompletude(nomes, lerDerivado());
    console.log(
      `nomes-pt: completo (pessoas ${c.pessoas}, lugares ${c.lugares}, eventos ${c.eventos})`,
    );
    process.exit(0);
  } catch (erro) {
    console.error(erro instanceof Error ? erro.message : "nomes-pt: falha desconhecida");
    process.exit(1);
  }
}
