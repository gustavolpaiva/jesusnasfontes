// Derivador do WEB — estado por versículo da fala de Jesus (plano 03-10, D-10, MAPA-02, FUND-03).
// Máquina de estados USFM sobre o fluxo contínuo (sem cortar por linha): `\wj` aberto numa linha
// vale até o `\wj*`, mesmo fechado em OUTRO versículo (vale para os dois); notas (`\f … \f*`,
// `\x … \x*`) e ATRIBUTOS de etiqueta (o que vem depois do `|` de `\w`/`\+w`) são descartados,
// nunca usados (03-RESEARCH F6: as etiquetas strong do WEB não são alinhamento). Regra do estado
// [AUTO-DECISION do plano]: contam só as LETRAS (`\p{L}`) do texto do versículo — `jesus` se nenhuma
// letra está fora de `\wj`, `nao` se nenhuma está dentro, `parcial` nos demais (pontuação e aspas
// fora de `\wj` não pesam). Só as QUATRO entradas dos evangelhos do zip fixado são infladas
// (sha256 registrado na origem); versículo fora dos livros 40 a 43 não entra. A saída é
// `versiculo_id<TAB>estado`, SEM texto do WEB. Marcadores calibrados na forma REAL do zip fixado:
// marcador desconhecido REPROVA (falha alto, nunca conta em silêncio). Sem rede: o bruto já veio
// conferido do despachante.

import { z } from "zod";
import { chave } from "../../src/modules/referencias/chave";
import type { BrutoVerificado, ResultadoDoDerivador } from "./derivar";
import { ErroOrigem, lerOrigem } from "./origens";
import { lerEntradaDoZip } from "./zip-seguro";

/** Estados por versículo (D-10): fala cobre o versículo, fala mista, sem fala. */
export const ESTADOS = ["jesus", "parcial", "nao"] as const;
export type Estado = (typeof ESTADOS)[number];

const EVANGELHO_MIN = 40;
const EVANGELHO_MAX = 43;

/** Códigos `\id` dos quatro evangelhos (a chave canônica BBCCCVVV usa livro 40 a 43). */
const LIVROS: Record<string, number> = { MAT: 40, MRK: 41, LUK: 42, JHN: 43 };

/**
 * As QUATRO entradas do zip que importam (as de `\id MAT`, `\id MRK`, `\id LUK`, `\id JHN`), com o
 * código esperado no `\id` de cada arquivo — nomes conferidos dentro do zip fixado; o resto do zip
 * NÃO é inflado. Registradas nos comentários do YAML da origem e na medição do plano.
 */
export const ENTRADAS_EVANGELHOS = [
  { entrada: "70-MATeng-web.usfm", livro: "MAT" },
  { entrada: "71-MRKeng-web.usfm", livro: "MRK" },
  { entrada: "72-LUKeng-web.usfm", livro: "LUK" },
  { entrada: "73-JHNeng-web.usfm", livro: "JHN" },
] as const;

/**
 * Marcadores estruturais (forma real do zip fixado): o texto que vem depois é TEXTO DE VERSÍCULO
 * (`\p`, `\q1`/`\q2` da poesia, `\m`, `\b`, `\nb`) — não mudam o estado.
 */
const ESTRUTURAIS = new Set(["p", "q1", "q2", "m", "b", "nb"]);
/** Marcadores de cabeçalho: o conteúdo até o fim da LINHA é meta-texto, nunca texto de versículo. */
const CABECALHO = new Set(["ide", "h", "toc1", "toc2", "toc3", "mt1", "mt2"]);

const RE_MARCADOR = /\\(\+?[a-zA-Z0-9]+)(\*)?/g;
const RE_LETRA = /\p{L}/u;

export type VersiculoEstado = { versiculo: number; estado: Estado };

/** [AUTO-DECISION] contam só as letras: `nao` sem letra dentro de `\wj`; `jesus` sem letra fora. */
function estadoDe(dentro: number, fora: number): Estado {
  if (dentro === 0) return "nao";
  if (fora === 0) return "jesus";
  return "parcial";
}

/**
 * Deriva os estados de UM livro USFM, pelo fluxo contínuo de caracteres entre marcadores. `\wj`
 * aberto atravessa linhas e versículos (vale para os dois); notas e atributos não contam; versículo
 * de livro fora de 40 a 43 não entra. Estrutura quebrada REPROVA: `\wj*`/`\w*` sem aberto,
 * marcador desconhecido, `\v` antes de `\c`, `\v` repetido, capítulo sem número, `\id` ausente
 * (quando a entrada declara o esperado) ou `\id` que difere do esperado.
 */
export function derivarEstadosDoLivro(
  texto: string,
  contexto: string,
  idEsperado?: string,
): VersiculoEstado[] {
  let emWJ = false;
  let nota = 0;
  let emPalavra = false; // dentro de \w ou \+w (a PALAVRA conta, o atributo não)
  let emAtributo = false; // depois do | dentro da etiqueta de palavra
  let livro: number | null = null;
  let capitulo: number | null = null;
  let chaveAtual: number | null = null;
  let pularLinha = false; // conteúdo até o fim da linha é meta-texto (cabeçalho)
  let esperarCodigo = false; // \id: o primeiro token é o código do livro
  let esperarNumero: "c" | "v" | null = null;
  let viuId = false;
  const porChave = new Map<number, { dentro: number; fora: number }>();

  const contarLetras = (trecho: string): void => {
    if (chaveAtual === null) return;
    const acc = porChave.get(chaveAtual);
    if (!acc) return;
    for (const letra of trecho) {
      if (!RE_LETRA.test(letra)) continue;
      if (emWJ) acc.dentro += 1;
      else acc.fora += 1;
    }
  };

  const lidarComTexto = (trecho: string): void => {
    let i = 0;
    while (i < trecho.length) {
      if (esperarCodigo) {
        const m = /^\s*([^\s]+)([^\n]*)\n?/.exec(trecho.slice(i));
        if (!m) {
          i = trecho.length; // só espaço: o código vem no próximo texto
          continue;
        }
        esperarCodigo = false;
        i += m[0]?.length ?? 0;
        const codigo = m[1] ?? "";
        if (idEsperado !== undefined && codigo !== idEsperado)
          throw new ErroOrigem(
            `${contexto}: \\id ${codigo} difere do esperado para a entrada (${idEsperado})`,
          );
        livro = LIVROS[codigo] ?? null;
        capitulo = null;
        chaveAtual = null;
        continue;
      }
      if (pularLinha) {
        const fim = trecho.indexOf("\n", i);
        if (fim === -1) {
          i = trecho.length;
          continue;
        }
        i = fim + 1;
        pularLinha = false;
        continue;
      }
      if (esperarNumero) {
        const m = /^\s*([^\s]+)/.exec(trecho.slice(i));
        if (!m) {
          i = trecho.length;
          continue;
        }
        const argumento = m[1] ?? "";
        const numero = Number(argumento);
        if (!Number.isInteger(numero) || numero < 1)
          throw new ErroOrigem(
            `${contexto}: argumento de \\${esperarNumero} não é número: ${argumento}`,
          );
        if (esperarNumero === "c") {
          capitulo = numero;
          chaveAtual = null; // texto entre \c e \v não é de versículo
        } else if (livro === null) {
          chaveAtual = null; // livro fora dos evangelhos: o versículo não entra
        } else {
          if (capitulo === null)
            throw new ErroOrigem(`${contexto}: \\v ${numero} antes de qualquer \\c`);
          let nova: number;
          try {
            nova = chave(livro, capitulo, numero);
          } catch (erro) {
            throw new ErroOrigem(
              `${contexto}: \\v ${numero} não gera chave canônica: ${(erro as Error).message}`,
            );
          }
          if (porChave.has(nova)) throw new ErroOrigem(`${contexto}: versículo repetido: ${nova}`);
          porChave.set(nova, { dentro: 0, fora: 0 });
          chaveAtual = nova;
        }
        esperarNumero = null;
        i += m[0]?.length ?? 0;
        continue;
      }
      if (nota > 0) return; // conteúdo de nota não conta (vale até o marcador que a fecha)
      if (emPalavra && emAtributo) return; // atributo de etiqueta não conta (vale até \w* ou \+w*)
      if (emPalavra) {
        // etiqueta de palavra: o texto antes do | é a palavra (conta); depois do | é atributo
        const barra = trecho.indexOf("|", i);
        if (barra === -1) {
          contarLetras(trecho.slice(i));
          return;
        }
        contarLetras(trecho.slice(i, barra));
        emAtributo = true;
        i = barra + 1;
        continue;
      }
      contarLetras(trecho.slice(i));
      return;
    }
  };

  const lidarComMarcador = (nome: string, fecha: boolean): void => {
    if (nota > 0) {
      // dentro de nota NADA mais importa (nem \wj: o da nota não é o do texto)
      if ((nome === "f" || nome === "x") && !fecha)
        nota += 1; // nota aninhada (defesa)
      else if ((nome === "f" || nome === "x") && fecha) nota -= 1;
      return;
    }
    if (nome === "id") {
      viuId = true;
      esperarCodigo = true;
      emWJ = false;
      emPalavra = false;
      emAtributo = false;
      capitulo = null;
      chaveAtual = null;
      return;
    }
    if (nome === "c") {
      capitulo = null;
      chaveAtual = null;
      esperarNumero = "c";
      return;
    }
    if (nome === "v") {
      esperarNumero = "v";
      return;
    }
    if (nome === "wj") {
      if (fecha) {
        if (!emWJ) throw new ErroOrigem(`${contexto}: \\wj* sem \\wj aberto`);
        emWJ = false;
      } else emWJ = true;
      return;
    }
    if (nome === "w" || nome === "+w") {
      if (fecha) {
        if (!emPalavra) throw new ErroOrigem(`${contexto}: \\${nome}* sem \\${nome} aberto`);
        emPalavra = false;
        emAtributo = false;
      } else {
        if (emPalavra)
          throw new ErroOrigem(`${contexto}: \\${nome} aninhado em etiqueta de palavra aberta`);
        emPalavra = true;
        emAtributo = false;
      }
      return;
    }
    if (nome === "f" || nome === "x") {
      if (fecha) throw new ErroOrigem(`${contexto}: \\${nome}* sem \\${nome} aberto`);
      nota = 1;
      return;
    }
    if (CABECALHO.has(nome)) {
      pularLinha = true;
      return;
    }
    if (ESTRUTURAIS.has(nome)) return; // o texto seguinte é texto de versículo
    throw new ErroOrigem(`${contexto}: marcador desconhecido: \\${nome}${fecha ? "*" : ""}`);
  };

  let posicao = 0;
  RE_MARCADOR.lastIndex = 0;
  for (const m of texto.matchAll(RE_MARCADOR)) {
    const inicio = m.index ?? 0;
    lidarComTexto(texto.slice(posicao, inicio));
    posicao = inicio + (m[0]?.length ?? 0);
    lidarComMarcador(m[1] ?? "", m[2] === "*");
  }
  lidarComTexto(texto.slice(posicao));

  if (idEsperado !== undefined && !viuId)
    throw new ErroOrigem(`${contexto}: sem \\id (esperado ${idEsperado})`);

  return [...porChave.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([versiculo, { dentro, fora }]) => ({ versiculo, estado: estadoDe(dentro, fora) }));
}

/** Saída `versiculo_id<TAB>estado`, ordenada por chave, determinística, SEM texto do WEB. */
export function montarTsv(estados: readonly VersiculoEstado[]): string {
  const linhas: string[] = [];
  for (const { versiculo, estado } of [...estados].sort((a, b) => a.versiculo - b.versiculo)) {
    if (!(ESTADOS as readonly string[]).includes(estado))
      throw new ErroOrigem(`web-fala-de-jesus: estado fora do trio (${String(estado)})`);
    linhas.push(`${versiculo}\t${estado}`);
  }
  return linhas.length > 0 ? `${linhas.join("\n")}\n` : "";
}

export const EsperadoWebFalas = z.strictObject({
  versiculos_40: z.number().int().min(0),
  versiculos_41: z.number().int().min(0),
  versiculos_42: z.number().int().min(0),
  versiculos_43: z.number().int().min(0),
  versiculos_total: z.number().int().min(0),
});
export type Esperado = z.infer<typeof EsperadoWebFalas>;

/** Contagens por evangelho (conferidas contra o `esperado`) e por estado (medição). */
export type Contagens = Esperado & { estados: Record<Estado, number> };

export function contar(estados: readonly VersiculoEstado[]): Contagens {
  const porLivro = new Map<number, number>([
    [40, 0],
    [41, 0],
    [42, 0],
    [43, 0],
  ]);
  const porEstado: Record<Estado, number> = { jesus: 0, parcial: 0, nao: 0 };
  for (const { versiculo, estado } of estados) {
    const livro = Math.floor(versiculo / 1_000_000);
    if (livro < EVANGELHO_MIN || livro > EVANGELHO_MAX)
      throw new ErroOrigem(`web-fala-de-jesus: versículo fora dos evangelhos: ${versiculo}`);
    const atual = porLivro.get(livro);
    if (atual === undefined)
      throw new ErroOrigem(`web-fala-de-jesus: livro inesperado na contagem: ${livro}`);
    porLivro.set(livro, atual + 1);
    if (!(ESTADOS as readonly string[]).includes(estado))
      throw new ErroOrigem(`web-fala-de-jesus: estado fora do trio (${String(estado)})`);
    porEstado[estado] += 1;
  }
  return {
    versiculos_40: porLivro.get(40) ?? 0,
    versiculos_41: porLivro.get(41) ?? 0,
    versiculos_42: porLivro.get(42) ?? 0,
    versiculos_43: porLivro.get(43) ?? 0,
    versiculos_total: estados.length,
    estados: porEstado,
  };
}

/** A derivação falha se as contagens por evangelho divergirem do `esperado` (FUND-03, D-07). */
export function conferirEsperado(contagens: Contagens, esperado: Esperado): void {
  const divergencias: string[] = [];
  for (const chave of Object.keys(EsperadoWebFalas.shape) as (keyof Esperado)[]) {
    if (contagens[chave] !== esperado[chave])
      divergencias.push(`${chave}: esperado ${esperado[chave]}, derivado ${contagens[chave]}`);
  }
  if (divergencias.length > 0)
    throw new ErroOrigem(
      `web-fala-de-jesus: contagens divergem do esperado — ${divergencias.join("; ")}`,
    );
}

function resumir(erro: z.ZodError): string {
  return erro.issues
    .slice(0, 4)
    .map((i) => `${i.path.map(String).join(".") || "(raiz)"}: ${i.message}`)
    .join("; ");
}

function lerEsperado(): Esperado {
  const origem = lerOrigem("web-fala-de-jesus");
  if (!origem.esperado)
    throw new ErroOrigem("web-fala-de-jesus: bloco `esperado` ausente no YAML da origem");
  const r = EsperadoWebFalas.safeParse(origem.esperado);
  if (!r.success)
    throw new ErroOrigem(
      `web-fala-de-jesus: bloco 'esperado' fora do contrato: ${resumir(r.error)}`,
    );
  return r.data;
}

/**
 * Contrato do despachante (`scripts/mapa/derivar.ts`): recebe o zip já conferido por sha256,
 * reconfere a versão registrada (padrão theographic), infla SÓ as quatro entradas dos evangelhos
 * (com teto), deriva os estados, confere o `esperado` do YAML da origem (injetável só nos testes) e
 * devolve o TSV com a proveniência do bruto. Nenhum texto do WEB atravessa.
 */
export function derivarDoConjunto(
  brutos: readonly BrutoVerificado[],
  opcoes: { esperado?: Esperado } = {},
): ResultadoDoDerivador {
  const origem = lerOrigem("web-fala-de-jesus");
  const arquivo = origem.arquivos[0];
  if (!arquivo) throw new ErroOrigem("web-fala-de-jesus: registro sem arquivo");
  const bruto = brutos[0];
  if (!bruto) throw new ErroOrigem("web-fala-de-jesus: nenhum bruto entregue pelo despachante");
  if (bruto.nome !== arquivo.nome)
    throw new ErroOrigem(
      `web-fala-de-jesus: bruto ${bruto.nome} difere do registrado (${arquivo.nome})`,
    );
  if (arquivo.sha256 !== bruto.sha256)
    throw new ErroOrigem(
      `web-fala-de-jesus: bruto fora da versão registrada (registro ${String(arquivo.sha256)}, entregue ${bruto.sha256})`,
    );

  const estados: VersiculoEstado[] = [];
  for (const { entrada, livro } of ENTRADAS_EVANGELHOS) {
    const conteudo = lerEntradaDoZip(bruto.conteudo, entrada);
    let texto: string;
    try {
      texto = new TextDecoder("utf-8", { fatal: true }).decode(conteudo);
    } catch {
      throw new ErroOrigem(`web-fala-de-jesus: a entrada ${entrada} não decodifica como utf-8`);
    }
    estados.push(...derivarEstadosDoLivro(texto, entrada, livro));
  }

  const contagens = contar(estados);
  conferirEsperado(contagens, opcoes.esperado ?? lerEsperado());
  console.log(
    `CONTADO web-fala-de-jesus jesus=${contagens.estados.jesus} parcial=${contagens.estados.parcial} nao=${contagens.estados.nao}`,
  );

  return {
    alvo: "derivados",
    arquivos: [
      { caminho: "web-falas.tsv", conteudo: montarTsv(estados), bruto_sha256: bruto.sha256 },
    ],
  };
}
