"use server";

import { z } from "zod";
import { comAcervo } from "@/db/com-acervo";
import { registrarErro } from "@/lib/registro";
import { TERMO_DA_BUSCA_MAX } from "@/modules/acervo/busca-limites";
import { exigirSessao } from "@/modules/identidade/sessao";
import { buscarNoMapa, type PaginaDaBuscaDoMapa } from "./busca";
import {
  agruparPorLema,
  ausentesDoGrego,
  expandirPelaFamilia,
  type GrupoDeLema,
  lemasDosVersiculos,
  type VersiculoForaDosGrupos,
} from "./grupos-por-lema";

// Server Action da busca do Mapa (MAPA-01, MAPA-03, D-12, D-19, PRIV-04, T-03-45). A busca é um
// formulário que chega aqui por POST: o termo viaja no corpo da requisição e NUNCA na URL (a URL
// aparece nos registros da hospedagem, e o que alguém procura nos evangelhos pode revelar crença
// religiosa). O único registro de falha é o contexto e o código do erro (`registrarErro`), nunca o
// termo nem o resultado — o teste de unidade prova com um termo sentinela que até um erro que o
// carrega na mensagem não o deixa chegar à linha de log. Num arquivo `'use server'` toda função
// exportada é uma ação: a consulta mora em `busca.ts` e o limite do termo é o do Acervo
// (`busca-limites.ts`).
//
// O agrupamento pelo grego (plano 03-32, MAPA-03, D-12): ANTES da busca, `expandirPelaFamilia` lê o
// dicionário palavra→lema; palavra coberta expande a consulta (`lexemasExtras`, que acha também as
// outras formas da família) e, DEPOIS da busca, `agruparPorLema` separa os versículos por lema. A
// resposta é UMA só: a lista por Passagem (sempre) e o agrupamento pelo grego (quando há expansão);
// palavra fora do dicionário vem com `grego: null` e a marca `semDistincao`. Cada etapa de leitura
// roda no mesmo instantâneo (leitura repetível): a expansão numa, os lemas da página noutra; o
// dicionário e os lemas são dados versionados de carga, estáveis entre as duas.

/** O agrupamento pelo grego do resultado; `null` quando a palavra não está no dicionário (D-12). */
export type GregoDaBuscaDoMapa = {
  grupos: GrupoDeLema[];
  outros: VersiculoForaDosGrupos[];
};

export type ResultadoDaAcaoDeBuscaDoMapa =
  | ({
      ok: true;
      termo: string;
      somenteFalas: boolean;
      deslocamento: number;
      grego: GregoDaBuscaDoMapa | null;
      /** Verdadeiro quando a palavra não tem distinção grega (fora do dicionário): lista única. */
      semDistincao: boolean;
    } & PaginaDaBuscaDoMapa)
  | { ok: false; erro: "termo_vazio" | "invalida" | "falha" };

const termoDaBusca = z.string().max(TERMO_DA_BUSCA_MAX);
const deslocamentoDaBusca = z.coerce.number().int().min(0).max(10_000);
/** Valores de caixa de seleção marcada em formulário HTML. */
const FALAS_MARCADAS = new Set(["on", "true", "1"]);

/**
 * O termo é aparado e o byte nulo removido; vazio devolve o erro de campo `termo_vazio` sem consultar o banco.
 * `deslocamento` é a página de GRUPOS já exibida (0 na primeira). `somenteFalas` é a caixa "só falas de Jesus".
 */
export async function buscarNoMapaAction(dados: FormData): Promise<ResultadoDaAcaoDeBuscaDoMapa> {
  await exigirSessao();
  const bruto = dados.get("termo");
  const brutoFalas = dados.get("somenteFalas");
  const brutoDesloc = dados.get("deslocamento");
  // Um valor que não é texto (um arquivo, por exemplo) não é termo nem marcação.
  if (
    (bruto !== null && typeof bruto !== "string") ||
    (brutoFalas !== null && typeof brutoFalas !== "string") ||
    (brutoDesloc !== null && typeof brutoDesloc !== "string")
  ) {
    return { ok: false, erro: "invalida" };
  }
  const lido = termoDaBusca.safeParse(bruto ?? "");
  if (!lido.success) return { ok: false, erro: "invalida" };
  if (brutoFalas !== null && brutoFalas !== "" && !FALAS_MARCADAS.has(brutoFalas)) {
    return { ok: false, erro: "invalida" };
  }
  const desloc = deslocamentoDaBusca.safeParse(
    brutoDesloc === null || brutoDesloc === "" ? 0 : brutoDesloc,
  );
  if (!desloc.success) return { ok: false, erro: "invalida" };

  const termo = lido.data.replaceAll("\u0000", "").trim();
  if (termo === "") return { ok: false, erro: "termo_vazio" };
  const somenteFalas = brutoFalas !== null && FALAS_MARCADAS.has(brutoFalas);
  try {
    // A expansão vem ANTES da busca (os lexemas da família entram na consulta) e o agrupamento
    // DEPOIS (sobre os versículos da página); as leituras novas rodam em leitura repetível.
    const expansao = await comAcervo((tx) => expandirPelaFamilia(tx, termo), {
      instantaneo: true,
    });
    const pagina = await buscarNoMapa({
      termo,
      somenteFalas,
      deslocamento: desloc.data,
      lexemasExtras: expansao?.lexemas,
    });
    let grego: GregoDaBuscaDoMapa | null = null;
    if (expansao !== null) {
      grego = await comAcervo(
        async (tx) => {
          const ids = pagina.passagens.flatMap((p) => p.versiculos.map((v) => v.chave));
          const { grupos, outros } = agruparPorLema({
            versiculos: ids,
            lemasPorVersiculo: await lemasDosVersiculos(tx, ids, expansao.candidatos),
            candidatos: expansao.candidatos,
            ausentes: await ausentesDoGrego(tx, ids),
          });
          return { grupos, outros };
        },
        { instantaneo: true },
      );
    }
    return {
      ok: true,
      termo,
      somenteFalas,
      deslocamento: desloc.data,
      ...pagina,
      grego,
      semDistincao: expansao === null,
    };
  } catch (erro) {
    registrarErro("mapa-buscar", erro);
    return { ok: false, erro: "falha" };
  }
}
