// Derivador do OpenBible — referências cruzadas (plano 03-08, D-07, D-09, D-34). Do zip verificado ao
// recorte dos evangelhos em TSV: só pares com ao menos uma ponta nos evangelhos (livros 40 a 43), votos
// >= `corte.voto_minimo`, no máximo `corte.max_por_passagem` por Passagem de origem, ordem determinística.
// O CORTE é lido do YAML da origem (data/mapa-origens/openbible-referencias.yaml), nunca fixo aqui. O
// derivado é de REFERÊNCIA CRUZADA (D-34). Nome OSIS desconhecido ou linha
// malformada REPROVA a derivação (T-03-15), nunca é ignorado. Sem rede: o bruto já veio conferido do
// despachante.

import { chave } from "../../src/modules/referencias/chave";
import type { BrutoVerificado, ResultadoDoDerivador } from "./derivar";
import { ErroOrigem, lerOrigem } from "./origens";
import { lerEntradaDoZip } from "./zip-seguro";

/** Os 66 nomes OSIS na ordem canônica 1 a 66 (mesmos do `books.json` do Theographic). */
export const NOMES_OSIS = [
  "Gen",
  "Exod",
  "Lev",
  "Num",
  "Deut",
  "Josh",
  "Judg",
  "Ruth",
  "1Sam",
  "2Sam",
  "1Kgs",
  "2Kgs",
  "1Chr",
  "2Chr",
  "Ezra",
  "Neh",
  "Esth",
  "Job",
  "Ps",
  "Prov",
  "Eccl",
  "Song",
  "Isa",
  "Jer",
  "Lam",
  "Ezek",
  "Dan",
  "Hos",
  "Joel",
  "Amos",
  "Obad",
  "Jonah",
  "Mic",
  "Nah",
  "Hab",
  "Zeph",
  "Hag",
  "Zech",
  "Mal",
  "Matt",
  "Mark",
  "Luke",
  "John",
  "Acts",
  "Rom",
  "1Cor",
  "2Cor",
  "Gal",
  "Eph",
  "Phil",
  "Col",
  "1Thess",
  "2Thess",
  "1Tim",
  "2Tim",
  "Titus",
  "Phlm",
  "Heb",
  "Jas",
  "1Pet",
  "2Pet",
  "1John",
  "2John",
  "3John",
  "Jude",
  "Rev",
] as const;

const LIVROS = new Map<string, number>(NOMES_OSIS.map((nome, i) => [nome, i + 1]));

export type CorteOpenBible = { voto_minimo: number; max_por_passagem: number };

type Intervalo = { inicio: number; fim: number };
type Par = { a: Intervalo; b: Intervalo; votos: number };

const RE_REF = /^([A-Za-z0-9]+)\.(\d+)\.(\d+)$/;
const RE_FAIXA = /^([^.]+\.\d+\.\d+)-([^.]+\.\d+\.\d+)$/;
const RE_VOTOS = /^-?\d+$/;

const EVANGELHO_MIN = 40;
const EVANGELHO_MAX = 43;

function refParaChave(texto: string, linha: number): number {
  const m = RE_REF.exec(texto);
  if (!m) throw new ErroOrigem(`openbible: linha ${linha}: referência malformada: ${texto}`);
  const livro = LIVROS.get(m[1] as string);
  if (livro === undefined)
    throw new ErroOrigem(`openbible: linha ${linha}: nome OSIS desconhecido: ${m[1]}`);
  return chave(livro, Number(m[2]), Number(m[3]));
}

function intervaloDe(texto: string, linha: number): Intervalo {
  const faixa = RE_FAIXA.exec(texto);
  if (faixa) {
    const inicio = refParaChave(faixa[1] as string, linha);
    const fim = refParaChave(faixa[2] as string, linha);
    if (fim < inicio)
      throw new ErroOrigem(`openbible: linha ${linha}: faixa com fim antes do início: ${texto}`);
    return { inicio, fim };
  }
  const unica = refParaChave(texto, linha);
  return { inicio: unica, fim: unica };
}

/** Ponta nos evangelhos: o intervalo INTEIRO cai nos livros 40 a 43. */
const nosEvangelhos = (i: Intervalo): boolean => {
  const livro = (k: number) => Math.floor(k / 1_000_000);
  return (
    livro(i.inicio) >= EVANGELHO_MIN &&
    livro(i.inicio) <= EVANGELHO_MAX &&
    livro(i.fim) >= EVANGELHO_MIN &&
    livro(i.fim) <= EVANGELHO_MAX
  );
};

/** Cabeçalho (`From Verse…`) e linhas de comentário (`#…`) são ignorados. */
const ignorada = (linha: string): boolean =>
  linha.length === 0 || linha.startsWith("#") || linha.startsWith("From Verse");

/**
 * Do texto `cross_references.txt` ao TSV do recorte. Devolve cabeçalho + linhas, LF, newline final; duas
 * execuções dão bytes iguais. Linha malformada ou nome OSIS desconhecido reprova (T-03-15).
 */
export function derivarTsv(conteudo: string, corte: CorteOpenBible): string {
  const pares: Par[] = [];
  const linhasBrutas = conteudo.split("\n");
  for (const [i, bruta] of linhasBrutas.entries()) {
    const numero = i + 1;
    const linha = bruta.endsWith("\r") ? bruta.slice(0, -1) : bruta;
    if (ignorada(linha)) continue;
    const campos = linha.split("\t");
    if (campos.length < 3 || !RE_VOTOS.test(campos[2] as string))
      throw new ErroOrigem(
        `openbible: linha ${numero}: malformada (esperado From<TAB>To<TAB>Votes)`,
      );
    const votos = Number(campos[2]);
    // Voto menor que voto_minimo (inclusive negativo e zero) é descartado.
    if (votos < corte.voto_minimo) continue;
    const de = intervaloDe(campos[0] as string, numero);
    const para = intervaloDe(campos[1] as string, numero);
    const deEvangelho = nosEvangelhos(de);
    const paraEvangelho = nosEvangelhos(para);
    // Par sem ponta nos evangelhos é descartado.
    if (!deEvangelho && !paraEvangelho) continue;
    if (deEvangelho) pares.push({ a: de, b: para, votos });
    // Duas pontas nos evangelhos: uma linha para cada lado; uma ponta: a é o lado dos evangelhos.
    if (paraEvangelho) pares.push({ a: para, b: de, votos });
  }

  // Um par (a, b) repetido (a ida e a volta de duas Passagens dos evangelhos geram a mesma linha) fica uma vez só, com o MAIOR voto,
  // ANTES do corte: se o corte viesse antes, as duas cópias de um mesmo b ocupariam duas das max_por_passagem vagas de a e empurrariam
  // para fora um b diferente que o corte devia manter (revisão cruzada da Fase 3, plano 03-69).
  const unicos = new Map<string, Par>();
  for (const par of pares) {
    const chave = `${par.a.inicio}-${par.a.fim}>${par.b.inicio}-${par.b.fim}`;
    const antes = unicos.get(chave);
    if (!antes || par.votos > antes.votos) unicos.set(chave, par);
  }

  // No máximo max_por_passagem linhas por a, por votos decrescentes, empate por chave de b.
  const porA = new Map<string, Par[]>();
  for (const par of unicos.values()) {
    const id = `${par.a.inicio}-${par.a.fim}`;
    const lista = porA.get(id);
    if (lista) lista.push(par);
    else porA.set(id, [par]);
  }
  const cortados: Par[] = [];
  for (const id of [...porA.keys()].sort()) {
    const lista = porA.get(id) as Par[];
    lista.sort((x, y) => y.votos - x.votos || x.b.inicio - y.b.inicio || x.b.fim - y.b.fim);
    cortados.push(...lista.slice(0, corte.max_por_passagem));
  }

  // Saída ordenada por a_inicio, a_fim, votos decrescentes, b_inicio (b_fim desempata, determinismo total).
  cortados.sort(
    (x, y) =>
      x.a.inicio - y.a.inicio ||
      x.a.fim - y.a.fim ||
      y.votos - x.votos ||
      x.b.inicio - y.b.inicio ||
      x.b.fim - y.b.fim,
  );
  const corpo = cortados
    .map((p) => `${p.a.inicio}\t${p.a.fim}\t${p.b.inicio}\t${p.b.fim}\t${p.votos}`)
    .join("\n");
  return `a_inicio\ta_fim\tb_inicio\tb_fim\tvotos\n${corpo === "" ? "" : `${corpo}\n`}`;
}

/**
 * Contrato do despachante (`scripts/mapa/derivar.ts`): recebe o zip já conferido, infla só a entrada
 * registrada (`zip_entrada`, com teto), aplica o corte LIDO DO YAML e devolve o derivado com a
 * proveniência do bruto.
 */
export function derivarDoConjunto(brutos: readonly BrutoVerificado[]): ResultadoDoDerivador {
  const origem = lerOrigem("openbible-referencias");
  if (!origem.corte)
    throw new ErroOrigem("openbible-referencias: bloco `corte` ausente no YAML da origem (D-09)");
  const arquivo = origem.arquivos[0];
  if (!arquivo || !arquivo.zip_entrada)
    throw new ErroOrigem("openbible-referencias: registro sem arquivo com zip_entrada");
  const bruto = brutos[0];
  if (!bruto) throw new ErroOrigem("openbible-referencias: nenhum bruto entregue pelo despachante");
  const entrada = lerEntradaDoZip(bruto.conteudo, arquivo.zip_entrada);
  let texto: string;
  try {
    texto = new TextDecoder("utf-8", { fatal: true }).decode(entrada);
  } catch {
    throw new ErroOrigem("openbible-referencias: a entrada do zip não decodifica como utf-8");
  }
  const conteudo = derivarTsv(texto, origem.corte);
  return {
    alvo: "derivados",
    arquivos: [{ caminho: "openbible-referencias.tsv", conteudo, bruto_sha256: bruto.sha256 }],
  };
}
