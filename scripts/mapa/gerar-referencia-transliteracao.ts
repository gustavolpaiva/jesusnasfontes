// Gerador do arquivo de referência de transliteração (plano 03-12, MAPA-03, D-11): lê
// data/mapa-derivados/macula/lemas.tsv (os lemas em NFC do plano 03-11, ordenados por lema), aplica
// `transliterar` a cada lema e grava data/mapa-ia/transliteracao-referencia.tsv —
// `lema<TAB>transliteracao`, um por linha, na MESMA ORDEM de lemas.tsv (logo, ordenado por lema),
// LF e determinístico: mesma entrada, mesmo arquivo (provado pelo teste de regressão, que reproduz
// o arquivo inteiro com a função). RODAGEM: `pnpm -C jesusnasfontes exec tsx
// scripts/mapa/gerar-referencia-transliteracao.ts` — sem entrada nova no package.json (regra 7 do
// contrato comum da fase).
//
// O arquivo é GERADO POR FUNÇÃO e fica PENDENTE DE AUDITORIA por outro fornecedor (plano 27):
// nunca é rotulado de verificado e nada aqui marca "revisado por pessoa". As colisões (dois lemas
// com a mesma transliteração) são contadas e impressas no stdout — entrada do plano 24 (uma família
// do dicionário não pode conter duas colisões) e do plano 27 (auditoria), e gravadas na medição
// .planning/phases/03-mapa/medicoes/transliteracao.md (repositório privado).

import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { transliterar } from "../../src/modules/mapa/transliteracao";

const RAIZ = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const ENTRADA = path.join(RAIZ, "data", "mapa-derivados", "macula", "lemas.tsv");
const SAIDA = path.join(RAIZ, "data", "mapa-ia", "transliteracao-referencia.tsv");

/** Lemas da primeira coluna de lemas.tsv, na ordem do arquivo (ordenado por lema). */
export function lerLemas(conteudoLemas: string): string[] {
  if (conteudoLemas.includes("\r"))
    throw new Error("gerar-referencia-transliteracao: lemas.tsv com quebra de linha CR inesperada");
  return conteudoLemas
    .split("\n")
    .filter((linha) => linha.length > 0)
    .map((linha) => linha.split("\t")[0] ?? "");
}

/** `lema<TAB>transliteracao` por linha, na ordem de entrada, LF no fim. Pura e determinística. */
export function montarReferencia(conteudoLemas: string): string {
  const linhas = lerLemas(conteudoLemas).map((lema) => `${lema}\t${transliterar(lema)}`);
  return linhas.length > 0 ? `${linhas.join("\n")}\n` : "";
}

export type Colisao = { transliteracao: string; lemas: string[] };

/** Colisões: dois lemas com a mesma transliteração (entrada dos planos 24 e 27). */
export function colisoes(referencia: string): Colisao[] {
  const porRotulo = new Map<string, string[]>();
  for (const linha of referencia.split("\n").filter((linha) => linha.length > 0)) {
    const [lema, rotulo] = linha.split("\t");
    const lemas = porRotulo.get(rotulo ?? "") ?? [];
    lemas.push(lema ?? "");
    porRotulo.set(rotulo ?? "", lemas);
  }
  return [...porRotulo.entries()]
    .filter(([, lemas]) => lemas.length > 1)
    .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
    .map(([transliteracao, lemas]) => ({ transliteracao, lemas }));
}

function principal(): number {
  const conteudo = readFileSync(ENTRADA, "utf8");
  const lemas = lerLemas(conteudo);
  const referencia = montarReferencia(conteudo);
  writeFileSync(SAIDA, referencia, "utf8");
  const rotulos = new Set(
    referencia
      .split("\n")
      .filter((linha) => linha.length > 0)
      .map((linha) => linha.split("\t")[1] ?? ""),
  );
  const grupos = colisoes(referencia);
  console.log(
    `GERADO transliteracao-referencia.tsv lemas=${lemas.length} transliteracoes_distintas=${rotulos.size} colisoes=${grupos.length} bytes=${Buffer.byteLength(referencia)}`,
  );
  for (const grupo of grupos)
    console.log(`COLISAO ${grupo.transliteracao}: ${grupo.lemas.join(" | ")}`);
  return 0;
}

// Só roda quando invocado direto (tsx scripts/mapa/gerar-referencia-transliteracao.ts); importado
// pelo teste, é só módulo.
if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try {
    process.exit(principal());
  } catch (erro) {
    console.error(`gerar-referencia-transliteracao falhou: ${(erro as Error).message}`);
    process.exit(1);
  }
}
