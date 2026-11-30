// Endereço canônico de Passagem (plano 03-30; D-20 e 03-UI-SPEC "Rotas e papéis").
// A rota /passagem/[ref] recebe {livro}-{capítulo}.{versículo} com intervalo por traço:
// mt-14.13-21, mt-3.13-4.11 (cruza capítulo: depois do traço, um ponto marca "capítulo.versículo"),
// mt-14 (capítulo inteiro) e mt-14.13 (versículo único). Sem espaço, dois-pontos nem acento:
// nada a codificar na URL. Módulo puro, sem banco: o limite de 150 versículos e a existência do
// TEXTO (versículo que falta na edição) são conferidos pela rota (plano 41). Aqui valem só os
// limites que a tabela de livros declara: a quantidade de capítulos e o maior versículo de cada
// capítulo — o espaço de chaves, o mesmo critério do parser de referências.
//
// A abreviatura de cada livro vem da tabela que o parser usa (LIVROS), nunca de lista digitada:
// a primeira abreviatura e, quando o livro não tem (só Jó), o nome sem acento. Como o endereço
// não pode ter acento, "jó" e "jo" colidiriam; a tabela resolve isso na ordem em que está:
// Jó (18) fica com "jo" e João (43) cede a forma curta e fica com "joao", o seu nome sem acento.
// As 66 formas são únicas (o teste confere) e a tela mostra o livro por extenso, então nenhuma
// leitura é silenciosa.

import { chave, decompor, LIVROS, type Livro, type Posicao } from "@/modules/referencias";

/** O endereço resolvido: o intervalo de chaves e a forma canônica (para o 308 da rota). */
export type Endereco = { inicio: number; fim: number; canonico: string };

function semAcentoEMinusculas(texto: string): string {
  return texto
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .normalize("NFC")
    .toLowerCase()
    .replace(/[\s.]/g, "");
}

// A forma canônica de cada livro na URL, e a volta: livro.numero ⇄ forma. A alocação é por ordem
// de tabela: cada livro fica com o primeiro candidato livre entre abreviaturas e nome.
const ABREVIATURA_DO_LIVRO = new Map<number, string>();
const LIVRO_DA_ABREVIATURA = new Map<string, Livro>();
(() => {
  const usadas = new Set<string>();
  for (const livro of LIVROS) {
    for (const candidato of [...livro.abreviacoes, livro.nome]) {
      const forma = semAcentoEMinusculas(candidato);
      if (forma === "" || usadas.has(forma)) continue;
      usadas.add(forma);
      ABREVIATURA_DO_LIVRO.set(livro.numero, forma);
      LIVRO_DA_ABREVIATURA.set(forma, livro);
      break;
    }
  }
})();

/** O maior versículo do capítulo no espaço de chaves da tabela, ou null se o capítulo não existe. */
function maiorVersiculo(livro: Livro, capitulo: number): number | null {
  if (!Number.isInteger(capitulo) || capitulo < 1 || capitulo > livro.capitulos) return null;
  return livro.ultimoVersiculo[capitulo - 1] ?? null;
}

/**
 * A forma canônica de um intervalo já resolvido em posições: o escritor de endereço.
 * null quando o intervalo não pode virar endereço: cruza livro, fim antes do início, ou alguma
 * ponta sai do espaço de chaves que a tabela declara para o seu capítulo.
 */
function escrever(inicio: Posicao, fim: Posicao): string | null {
  if (inicio.livro !== fim.livro) return null;
  const livro = LIVROS[inicio.livro - 1];
  const abreviatura = livro !== undefined ? ABREVIATURA_DO_LIVRO.get(inicio.livro) : undefined;
  if (livro === undefined || abreviatura === undefined) return null;
  const fimDoInicio = maiorVersiculo(livro, inicio.capitulo);
  const fimDoFim = maiorVersiculo(livro, fim.capitulo);
  if (fimDoInicio === null || fimDoFim === null) return null;
  if (inicio.versiculo > fimDoInicio || fim.versiculo > fimDoFim) return null;
  if (
    fim.capitulo < inicio.capitulo ||
    (fim.capitulo === inicio.capitulo && fim.versiculo < inicio.versiculo)
  ) {
    return null;
  }
  if (inicio.capitulo === fim.capitulo) {
    if (inicio.versiculo === fim.versiculo)
      return `${abreviatura}-${inicio.capitulo}.${inicio.versiculo}`;
    if (inicio.versiculo === 1 && fim.versiculo === fimDoInicio)
      return `${abreviatura}-${inicio.capitulo}`;
    return `${abreviatura}-${inicio.capitulo}.${inicio.versiculo}-${fim.versiculo}`;
  }
  return `${abreviatura}-${inicio.capitulo}.${inicio.versiculo}-${fim.capitulo}.${fim.versiculo}`;
}

/**
 * A forma canônica do endereço de um intervalo de chaves: `paraEndereco(40014013, 40014021)`
 * devolve "mt-14.13-21". É a inversa de deEndereco. null quando o intervalo não tem endereço:
 * chave fora da forma BBCCCVVV, intervalo que cruza livro, fim antes do início, ou ponta fora
 * do espaço de chaves do capítulo.
 */
export function paraEndereco(inicio: number, fim: number): string | null {
  if (!Number.isInteger(inicio) || !Number.isInteger(fim)) return null;
  let pInicio: Posicao | null = null;
  let pFim: Posicao | null = null;
  try {
    pInicio = decompor(inicio);
    pFim = decompor(fim);
  } catch {
    return null; // chave fora da forma BBCCCVVV: capítulo ou versículo zero, por exemplo
  }
  if (pInicio === null || pFim === null) return null;
  return escrever(pInicio, pFim);
}

const RE_ENDERECO = /^[a-z0-9.-]+$/;
const RE_PONTO = /^(\d+)(?:\.(\d+))?$/;

/**
 * Resolve o parâmetro `[ref]` da rota: `deEndereco("mt-14.13-21")` devolve
 * `{ inicio: 40014013, fim: 40014021, canonico: "mt-14.13-21" }`. Entrada válida mas não
 * canônica ("Mt-14.13-21", "mt-14.13-021") devolve o intervalo e a forma canônica, para a
 * rota responder 308. Endereço inválido devolve null, sem ecoar o parâmetro: livro
 * desconhecido, capítulo ou versículo zero (ou fora do espaço de chaves do livro), fim antes
 * do início, traço sem fim, caractere fora de [a-z0-9.-] depois de minúsculas, ou mais de 200
 * caracteres. Os números só viram chave depois de validados.
 */
export function deEndereco(ref: string): Endereco | null {
  if (typeof ref !== "string" || ref.length === 0 || ref.length > 200) return null;
  const minusculas = ref.toLowerCase();
  if (!RE_ENDERECO.test(minusculas)) return null;
  const partes = minusculas.split("-");
  if (partes.length !== 2 && partes.length !== 3) return null;
  const livro = LIVRO_DA_ABREVIATURA.get(partes[0] ?? "");
  if (livro === undefined) return null;

  const mInicio = RE_PONTO.exec(partes[1] ?? "");
  if (mInicio === null || mInicio[1] === undefined) return null;
  const cap1 = Number(mInicio[1]);
  const ver1 = mInicio[2] === undefined ? undefined : Number(mInicio[2]);

  let cap2: number | undefined;
  let ver2: number | undefined;
  if (partes.length === 3) {
    const textoFim = partes[2] ?? "";
    if (textoFim === "") return null; // traço sem fim
    const mFim = RE_PONTO.exec(textoFim);
    if (mFim === null || mFim[1] === undefined) return null;
    if (mFim[2] === undefined) {
      // depois do traço, número sem ponto é versículo do capítulo de início
      ver2 = Number(mFim[1]);
    } else {
      cap2 = Number(mFim[1]);
      ver2 = Number(mFim[2]);
    }
  }

  const fimDoCap1 = maiorVersiculo(livro, cap1);
  if (fimDoCap1 === null) return null; // capítulo zero ou além dos capítulos do livro
  if (ver1 !== undefined && ver1 < 1) return null; // versículo zero
  if (ver2 !== undefined && ver2 < 1) return null; // versículo zero
  const capFim = cap2 ?? cap1;
  const fimDoCapFim = capFim === cap1 ? fimDoCap1 : maiorVersiculo(livro, capFim);
  if (fimDoCapFim === null) return null;
  if (ver2 !== undefined && ver2 > fimDoCapFim) return null;

  // sem versículo escrito, o endereço começa no versículo 1; sozinho, o capítulo é inteiro e o
  // versículo único tem início e fim iguais
  const versiculoInicio = ver1 ?? 1;
  if (versiculoInicio > fimDoCap1) return null;
  let versiculoFim: number;
  if (partes.length === 3) {
    if (ver2 === undefined) return null;
    versiculoFim = ver2;
  } else {
    versiculoFim = ver1 ?? fimDoCap1;
  }

  const inicio = chave(livro.numero, cap1, versiculoInicio);
  const fim = chave(livro.numero, capFim, versiculoFim);
  if (fim < inicio) return null; // o fim vem antes do início

  const canonico = escrever(
    { livro: livro.numero, capitulo: cap1, versiculo: versiculoInicio },
    { livro: livro.numero, capitulo: capFim, versiculo: versiculoFim },
  );
  if (canonico === null) return null;
  return { inicio, fim, canonico };
}

/**
 * A forma canônica de um endereço qualquer: `formaCanonica("Mt-14.13-21")` devolve
 * "mt-14.13-21". null para endereço inválido (o mesmo critério de deEndereco).
 */
export function formaCanonica(ref: string): string | null {
  const resolvido = deEndereco(ref);
  return resolvido === null ? null : resolvido.canonico;
}
