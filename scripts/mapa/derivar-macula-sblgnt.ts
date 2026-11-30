// Derivador do MACULA Greek (SBLGNT) — pares versículo-lema e tabela de lemas (plano 03-11, D-11,
// MAPA-03, FUND-03, SP-8c, ameaça T-03-19). Lê o cabeçalho REAL do TSV (27 colunas) e localiza por
// NOME as colunas `ref`, `lemma`, `text`, `english` e `gloss` — coluna ausente reprova; entra só
// palavra dos livros 40 a 43 (o resto do NT é corte declarado, não erro); `versiculo_id` sai da
// referência (ex.: `MAT 1:1!1`) pela chave canônica. Todo lema e toda forma passam por
// `normalizarGrego` (NFC): as 32 formas e 101 lemas fora de NFC do bruto (oxia U+1F71/U+1F73) nunca
// chegam ao derivado — sem isso, o agrupamento por lema se parte em silêncio (Pitfall 4). As
// contagens medidas no commit fixado vivem no bloco `esperado` do YAML e a derivação reprova ao
// divergir (número diferente com o mesmo hash é achado); `ausente_<chave>` é a lista fechada dos 11
// versículos ausentes da edição crítica — nenhum pode ter grego (qualquer ausência FORA da lista é
// achada pela carga, plano 17). As glosas `english` e `gloss` (Berean Interlinear e Cherith Glosses,
// crédito a montante) alimentam o dicionário palavra→lema do plano 24 — as etiquetas Strong do WEB
// nunca são usadas (F6). O grego fica nos bastidores (D-11): o Estudante verá o lema transliterado.

import { chave } from "../../src/modules/referencias/chave";
import type { BrutoVerificado, ResultadoDoDerivador } from "./derivar";
import { normalizarGrego } from "./grego";
import { ErroOrigem, lerOrigem } from "./origens";

/** Número de colunas do cabeçalho real do `macula-greek-SBLGNT.tsv` (conferido no commit fixado). */
export const TOTAL_COLUNAS = 27;
/** As colunas que a derivação lê, por NOME (a referência, o lema, a forma e as duas glosas). */
export const COLUNAS_NECESSARIAS = ["ref", "lemma", "text", "english", "gloss"] as const;

/** Códigos de livro da referência → livro da chave canônica BBCCCVVV (só os quatro evangelhos). */
export const LIVROS_EVANGELHOS: Record<string, number> = { MAT: 40, MRK: 41, LUK: 42, JHN: 43 };

/** Formato real da coluna `ref`: `MAT 1:1!1` (livro, capítulo:versículo, índice da palavra). */
const RE_REF = /^([A-Z0-9]{3}) (\d+):(\d+)!(\d+)$/;

/** Glosas por lema: no máximo três de cada, por frequência (empate por ordem alfabética). */
export const MAX_GLOSAS = 3;

export type PalavraMacula = {
  ref: string;
  /** Chave canônica BBCCCVVV do versículo da palavra. */
  versiculo: number;
  lema: string;
  forma: string;
  english: string;
  gloss: string;
};

export type Contagens = {
  palavras: number;
  versiculos: number;
  pares: number;
  lemas: number;
  lemas_fora_de_nfc: number;
  formas_fora_de_nfc: number;
};

type Posicoes = Record<(typeof COLUNAS_NECESSARIAS)[number], number>;

/** Cabeçalho real: exatamente 27 colunas e as cinco necessárias por nome; coluna ausente reprova. */
function lerCabecalho(primeiraLinha: string, contexto: string): Posicoes {
  const colunas = primeiraLinha.split("\t");
  if (colunas.length !== TOTAL_COLUNAS)
    throw new ErroOrigem(
      `${contexto}: cabeçalho com ${colunas.length} colunas (o TSV real tem ${TOTAL_COLUNAS})`,
    );
  const posicoes = {} as Posicoes;
  for (const nome of COLUNAS_NECESSARIAS) {
    const posicao = colunas.indexOf(nome);
    if (posicao === -1) throw new ErroOrigem(`${contexto}: coluna ausente no cabeçalho: ${nome}`);
    posicoes[nome] = posicao;
  }
  return posicoes;
}

/**
 * Palavras dos QUATRO evangelhos do TSV, com a chave canônica da referência. Linha de outro livro é
 * o corte declarado (não entra); estrutura quebrada REPROVA: campo a menos, ref fora do formato,
 * capítulo/versículo que não gera chave canônica, quebra CR (o TSV real é só LF).
 */
export function lerPalavras(conteudo: string, contexto: string): PalavraMacula[] {
  if (conteudo.includes("\r"))
    throw new ErroOrigem(`${contexto}: quebra de linha CR inesperada (o TSV real é só LF)`);
  const linhas = conteudo.split("\n");
  const posicoes = lerCabecalho(linhas[0] ?? "", contexto);
  const palavras: PalavraMacula[] = [];
  for (const [i, linha] of linhas.slice(1).entries()) {
    if (linha.length === 0) continue; // newline final
    const campos = linha.split("\t");
    if (campos.length !== TOTAL_COLUNAS)
      throw new ErroOrigem(
        `${contexto}: linha ${i + 2} com ${campos.length} campos (o TSV real tem ${TOTAL_COLUNAS})`,
      );
    const ref = campos[posicoes.ref] ?? "";
    const m = RE_REF.exec(ref);
    if (!m) throw new ErroOrigem(`${contexto}: linha ${i + 2}: ref fora do formato: "${ref}"`);
    const livro = LIVROS_EVANGELHOS[m[1] ?? ""];
    if (livro === undefined) continue; // fora dos evangelhos: corte declarado, não erro
    const capitulo = Number(m[2]);
    const versiculo = Number(m[3]);
    let versiculoId: number;
    try {
      versiculoId = chave(livro, capitulo, versiculo);
    } catch (erro) {
      throw new ErroOrigem(
        `${contexto}: linha ${i + 2}: ref ${ref} não gera chave canônica: ${(erro as Error).message}`,
      );
    }
    palavras.push({
      ref,
      versiculo: versiculoId,
      lema: campos[posicoes.lemma] ?? "",
      forma: campos[posicoes.text] ?? "",
      english: campos[posicoes.english] ?? "",
      gloss: campos[posicoes.gloss] ?? "",
    });
  }
  return palavras;
}

/** Lema e forma em NFC (os ARQUIVOS derivados carregam a forma normalizada; o bruto fica para trás). */
const lemaNfc = (p: PalavraMacula): string => normalizarGrego(p.lema);
const formaNfc = (p: PalavraMacula): string => normalizarGrego(p.forma);

/**
 * Contagens do `esperado` do YAML — medidas ANTES da NFC, como a pesquisa mediu no commit fixado
 * ("64.686 palavras, 3.768 versículos, 51.587 pares, 2.991 lemas antes da NFC"): `pares` e `lemas`
 * contam os LEMAS CRUS do bruto, e é isso que confere contra o esperado. Os ARQUIVOS derivados saem
 * em NFC (menos pares e lemas: a NFC funde os duplicados — diferença registrada na medição).
 * `lemas_fora_de_nfc`/`formas_fora_de_nfc` contam PALAVRAS (linhas) com lema/forma fora de NFC
 * (101 e 32 no bruto real, SP-8c).
 */
export function contar(palavras: readonly PalavraMacula[]): Contagens {
  const versiculos = new Set<number>();
  const pares = new Set<string>();
  const lemas = new Set<string>();
  let lemasFora = 0;
  let formasFora = 0;
  for (const p of palavras) {
    versiculos.add(p.versiculo);
    pares.add(`${p.versiculo}\t${p.lema}`);
    lemas.add(p.lema);
    if (p.lema !== lemaNfc(p)) lemasFora += 1;
    if (p.forma !== formaNfc(p)) formasFora += 1;
  }
  return {
    palavras: palavras.length,
    versiculos: versiculos.size,
    pares: pares.size,
    lemas: lemas.size,
    lemas_fora_de_nfc: lemasFora,
    formas_fora_de_nfc: formasFora,
  };
}

/** `versiculo_id<TAB>lema` por linha: pares ÚNICOS ordenados por versículo e lema, em NFC. */
export function montarVersiculoLema(palavras: readonly PalavraMacula[]): string {
  const pares = new Map<string, { versiculo: number; lema: string }>();
  for (const p of palavras) {
    const lema = lemaNfc(p);
    pares.set(`${p.versiculo}\t${lema}`, { versiculo: p.versiculo, lema });
  }
  const ordenados = [...pares.values()].sort(
    (a, b) => a.versiculo - b.versiculo || (a.lema < b.lema ? -1 : a.lema > b.lema ? 1 : 0),
  );
  return ordenados.length > 0
    ? `${ordenados.map((p) => `${p.versiculo}\t${p.lema}`).join("\n")}\n`
    : "";
}

/** Até três glosas por frequência (empate por ordem alfabética): a regra de `lemas.tsv`. */
function topGlosas(contagens: Map<string, number>): string[] {
  return [...contagens.entries()]
    .sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))
    .slice(0, MAX_GLOSAS)
    .map(([glosa]) => glosa);
}

/**
 * `lema<TAB>ocorrencias<TAB>english(3)<TAB>gloss(3)` por linha, ordenado por lema: 8 colunas
 * fixas, campo vazio quando não há glosa. As glosas vazias do bruto não contam (nem english nem
 * gloss): só o que existe entra na tabela.
 */
export function montarLemas(palavras: readonly PalavraMacula[]): string {
  const porLema = new Map<
    string,
    { ocorrencias: number; english: Map<string, number>; gloss: Map<string, number> }
  >();
  for (const p of palavras) {
    const lema = lemaNfc(p);
    const atual = porLema.get(lema) ?? {
      ocorrencias: 0,
      english: new Map<string, number>(),
      gloss: new Map<string, number>(),
    };
    atual.ocorrencias += 1;
    if (p.english.length > 0) atual.english.set(p.english, (atual.english.get(p.english) ?? 0) + 1);
    if (p.gloss.length > 0) atual.gloss.set(p.gloss, (atual.gloss.get(p.gloss) ?? 0) + 1);
    porLema.set(lema, atual);
  }
  const linhas = [...porLema.entries()]
    .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
    .map(([lema, { ocorrencias, english, gloss }]) => {
      const es = topGlosas(english);
      const gs = topGlosas(gloss);
      return [
        lema,
        String(ocorrencias),
        es[0] ?? "",
        es[1] ?? "",
        es[2] ?? "",
        gs[0] ?? "",
        gs[1] ?? "",
        gs[2] ?? "",
      ].join("\t");
    });
  return linhas.length > 0 ? `${linhas.join("\n")}\n` : "";
}

/** Chaves canônica (8 dígitos) que TÊM palavra, uma por linha, ordenadas. */
export function montarVersiculosComGrego(palavras: readonly PalavraMacula[]): string {
  const chaves = [...new Set(palavras.map((p) => p.versiculo))].sort((a, b) => a - b);
  return chaves.length > 0 ? `${chaves.map(String).join("\n")}\n` : "";
}

/** As seis chaves fixas do bloco `esperado` do YAML (as demais são `ausente_<chave de 8 dígitos>`). */
const CHAVES_FIXAS: readonly (keyof Contagens)[] = [
  "palavras",
  "versiculos",
  "pares",
  "lemas",
  "lemas_fora_de_nfc",
  "formas_fora_de_nfc",
];

/**
 * A derivação falha se as contagens divergirem do `esperado` (FUND-03: número diferente com o mesmo
 * hash é achado, nunca corte silencioso). `ausente_<chave>`: versículo da lista fechada que TEM
 * grego reprova; chave que não é fixa nem `ausente_` reprova (contrato fechado).
 */
export function conferirEsperado(
  contagens: Contagens,
  versiculos: ReadonlySet<number>,
  esperado: Record<string, number>,
): void {
  const divergencias: string[] = [];
  for (const chaveFixa of CHAVES_FIXAS) {
    const gravado = esperado[chaveFixa];
    if (gravado === undefined)
      throw new ErroOrigem(`macula-sblgnt: esperado sem a chave ${chaveFixa}`);
    if (contagens[chaveFixa] !== gravado)
      divergencias.push(`${chaveFixa}: esperado ${gravado}, derivado ${contagens[chaveFixa]}`);
  }
  for (const chave of Object.keys(esperado)) {
    if ((CHAVES_FIXAS as readonly string[]).includes(chave)) continue;
    const m = /^ausente_(\d{8})$/.exec(chave);
    if (!m) throw new ErroOrigem(`macula-sblgnt: chave desconhecida no esperado: ${chave}`);
    const ausente = Number(m[1]);
    if (versiculos.has(ausente))
      divergencias.push(`ausente_${ausente}: versículo ${ausente} TEM grego (devia estar ausente)`);
  }
  if (divergencias.length > 0)
    throw new ErroOrigem(
      `macula-sblgnt: contagens divergem do esperado — ${divergencias.join("; ")}`,
    );
}

function lerEsperado(): Record<string, number> {
  const origem = lerOrigem("macula-sblgnt");
  if (!origem.esperado)
    throw new ErroOrigem("macula-sblgnt: bloco `esperado` ausente no YAML da origem");
  return origem.esperado;
}

/**
 * Contrato do despachante (`scripts/mapa/derivar.ts`): recebe o TSV já conferido por sha256,
 * reconfere o nome e o sha256 contra o registro (o que trava a versão é o hash), deriva os pares e
 * a tabela de lemas com o grego em NFC, confere o `esperado` do YAML (injetável só nos testes) e
 * devolve os três arquivos com a proveniência do bruto.
 */
export function derivarDoConjunto(
  brutos: readonly BrutoVerificado[],
  opcoes: { esperado?: Record<string, number> } = {},
): ResultadoDoDerivador {
  const origem = lerOrigem("macula-sblgnt");
  const arquivo = origem.arquivos[0];
  if (!arquivo) throw new ErroOrigem("macula-sblgnt: registro sem arquivo");
  if (origem.arquivos.length !== 1)
    throw new ErroOrigem("macula-sblgnt: registro com mais de um arquivo (o conjunto é um TSV só)");
  const bruto = brutos[0];
  if (!bruto) throw new ErroOrigem("macula-sblgnt: nenhum bruto entregue pelo despachante");
  if (bruto.nome !== arquivo.nome)
    throw new ErroOrigem(
      `macula-sblgnt: bruto ${bruto.nome} difere do registrado (${arquivo.nome})`,
    );
  if (arquivo.sha256 !== bruto.sha256)
    throw new ErroOrigem(
      `macula-sblgnt: bruto fora da versão registrada (registro ${String(arquivo.sha256)}, entregue ${bruto.sha256})`,
    );

  let texto: string;
  try {
    texto = new TextDecoder("utf-8", { fatal: true }).decode(bruto.conteudo);
  } catch {
    throw new ErroOrigem("macula-sblgnt: o TSV não decodifica como utf-8");
  }

  const palavras = lerPalavras(texto, arquivo.nome);
  const contagens = contar(palavras);
  const versiculos = new Set(palavras.map((p) => p.versiculo));
  conferirEsperado(contagens, versiculos, opcoes.esperado ?? lerEsperado());
  console.log(
    `CONTADO macula-sblgnt palavras=${contagens.palavras} versiculos=${contagens.versiculos} pares=${contagens.pares} lemas=${contagens.lemas} lemas_fora_de_nfc=${contagens.lemas_fora_de_nfc} formas_fora_de_nfc=${contagens.formas_fora_de_nfc}`,
  );

  return {
    alvo: "derivados",
    arquivos: [
      {
        caminho: "macula/versiculo-lema.tsv",
        conteudo: montarVersiculoLema(palavras),
        bruto_sha256: bruto.sha256,
      },
      { caminho: "macula/lemas.tsv", conteudo: montarLemas(palavras), bruto_sha256: bruto.sha256 },
      {
        caminho: "macula/versiculos-com-grego.txt",
        conteudo: montarVersiculosComGrego(palavras),
        bruto_sha256: bruto.sha256,
      },
    ],
  };
}
