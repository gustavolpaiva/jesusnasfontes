import { and, asc, eq } from "drizzle-orm";
import { comAcervo } from "@/db/com-acervo";
import { mapaPericope, mapaPericopeTrecho } from "@/db/schema/mapa-nos";
import { registrarErro } from "@/lib/registro";
import { passagemParaFala } from "@/modules/audio/texto-para-fala";
import { dividirEmTrechos } from "@/modules/audio/trechos";
import { LIVROS, referenciaParaFala } from "@/modules/referencias";
import { lerPassagem } from "@/modules/texto";
import type { PassagemParaTela } from "@/modules/trilhas/passagem-biblica";

// A leitura da Passagem e o que se confere antes de ela abrir (MAPA-10; T-03-58): a contagem de versículos pelo
// espaço de chaves (sem banco), o título da seção de Robertson e o texto pronto para a tela.

/** O teto de versículos de uma Passagem na rota (T-03-58). */
export const TETO_DE_VERSICULOS = 150;

const NOME_DA_EDICAO: Record<string, string> = {
  n4: "texto crítico, Nestle 1904",
  tr: "Textus Receptus",
};

/** Quantos versículos o intervalo cobre, pelo espaço de chaves da tabela de livros (sem consultar o banco). */
export function contarVersiculos(inicio: number, fim: number): number {
  const livro = Math.floor(inicio / 1_000_000);
  const capIni = Math.floor((inicio % 1_000_000) / 1_000);
  const verIni = inicio % 1_000;
  const capFim = Math.floor((fim % 1_000_000) / 1_000);
  const verFim = fim % 1_000;
  const l = LIVROS[livro - 1];
  if (!l) return Number.POSITIVE_INFINITY;
  if (capIni === capFim) return verFim - verIni + 1;
  let total = (l.ultimoVersiculo[capIni - 1] ?? 0) - verIni + 1;
  for (let c = capIni + 1; c < capFim; c += 1) total += l.ultimoVersiculo[c - 1] ?? 0;
  return total + verFim;
}

/** A regra do teto num lugar só: a página da Passagem e a marca do "Informar um erro" (`retornos/disponibilidade.ts`) perguntam aqui. */
export function dentroDoTeto(inicio: number, fim: number): boolean {
  return contarVersiculos(inicio, fim) <= TETO_DE_VERSICULOS;
}

const nomeDoLivro = (numero: number) => LIVROS.find((l) => l.numero === numero)?.nome ?? "";

function referenciaFalada(texto: string): string {
  try {
    return referenciaParaFala(texto);
  } catch {
    return "";
  }
}

/** O título da seção de Robertson cujo trecho coincide com a Passagem (proposto por IA), ou null. */
export async function tituloDaSecao(inicio: number, fim: number): Promise<string | null> {
  try {
    const linhas = await comAcervo(async (tx) =>
      tx
        .select({ pt: mapaPericope.tituloPt, en: mapaPericope.tituloEn })
        .from(mapaPericopeTrecho)
        .innerJoin(mapaPericope, eq(mapaPericope.id, mapaPericopeTrecho.pericopeId))
        .where(and(eq(mapaPericopeTrecho.inicio, inicio), eq(mapaPericopeTrecho.fim, fim)))
        .orderBy(asc(mapaPericope.ordem))
        .limit(1),
    );
    const achada = linhas[0];
    return achada ? (achada.pt ?? achada.en) : null;
  } catch (erro) {
    // O título é um adorno: a falha é registrada e a Passagem abre sem ele.
    registrarErro("passagem-titulo", erro);
    return null;
  }
}

/** O texto da Passagem pronto para a tela, `"vazio"` quando o texto não a traz e `"erro"` quando a leitura falhou. */
export async function lerTexto(
  inicio: number,
  fim: number,
  referencia: string,
): Promise<PassagemParaTela | "vazio" | "erro"> {
  try {
    const lida = await lerPassagem([{ inicio, fim }]);
    const trecho = lida.trechos[0];
    if (!trecho || trecho.capitulos.every((c) => c.versiculos.length === 0)) return "vazio";
    const varios = trecho.capitulos.length > 1;
    const subtitulo = (livro: number, capitulo: number) =>
      varios ? `${nomeDoLivro(livro)} ${capitulo}` : null;
    return {
      trechosParaOuvir: dividirEmTrechos(
        passagemParaFala([
          {
            referenciaFalada: referenciaFalada(referencia),
            capitulos: trecho.capitulos.map((c) => ({
              subtitulo: subtitulo(c.livro, c.capitulo),
              versiculos: c.versiculos.map((v) => ({ conteudo: v.conteudo })),
            })),
          },
        ]),
      ),
      edicao: NOME_DA_EDICAO[lida.edicao] ?? lida.edicao,
      trechos: [
        {
          referencia,
          capitulos: trecho.capitulos.map((c) => ({
            subtitulo: subtitulo(c.livro, c.capitulo),
            versiculos: c.versiculos.map((v) => ({
              chave: v.chave,
              numero: v.numero,
              conteudo: v.conteudo,
            })),
          })),
          mesclados: trecho.mesclados.map((m) => m.chave % 1_000),
        },
      ],
    };
  } catch (erro) {
    registrarErro("passagem-leitura", erro);
    return "erro";
  }
}
