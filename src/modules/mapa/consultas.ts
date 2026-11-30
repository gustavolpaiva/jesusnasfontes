import { and, eq, gte, lte, type SQL, sql } from "drizzle-orm";
import { comAcervo } from "@/db/com-acervo";
import type { Tx } from "@/db/com-estudante";
import {
  type ESTADOS_DE_REVISAO,
  mapaLigacao,
  mapaLigacaoFonte,
  type ORIGENS_DA_LIGACAO,
  type SITUACOES_DA_LIGACAO_DE_FONTE,
} from "@/db/schema/mapa-ligacao";
import { mapaEvento, mapaLugar, mapaPericope, mapaPessoa, mapaTema } from "@/db/schema/mapa-nos";
import { fonte } from "@/db/schema/texto";
import { decompor, LIVROS } from "@/modules/referencias";
import { agruparIntervalos } from "./agrupar-intervalos";
import { ordenarPorPrioridade } from "./entorno";

// Consultas de leitura das telas de Passagem e de nó (plano 03-33; MAPA-05, MAPA-10, D-20, D-22).
// A visibilidade NÃO é refeita aqui: quem decide é a política de linha do banco — o papel do
// aplicativo lê só `exibir` e não `removida` da Ligação, e a visão `mapa_ligacao_fonte`
// (security_invoker) só devolve Citação aprovada ou revisada por IA. Estas funções usam
// `comAcervo` (instantâneo único): nunca carregam sessão de Admin — a leitura é sempre a do
// Estudante, mesmo quando uma sessão de Admin existe. Tema sem Ligação visível não aparece em
// lista, em "Explorar" nem como nó (`null`: a rota responde 404, sem revelar que ele existe).
// Nenhuma linha traz data do Theographic (MAPA-11): `revisadaEm` é o carimbo da revisão do
// Admin, metadado nosso (D-04, D-06), para o chip de estado.

/** As chaves do conjunto de dados da Bíblia: os quatro evangelhos (livros 40 a 43). */
const EVANGELHO_MIN = 40_000_000;
const EVANGELHO_MAX = 43_999_999;

/** Linhas por grupo no painel fechado (as cinco primeiras, 03-UI-SPEC §4). */
const POR_GRUPO_FECHADO = 5;
/** Linhas por página do grupo expandido (`?grupo=`, 40 por vez) e da lista do nó. */
const POR_PAGINA = 40;

/** O último versículo do capítulo no espaço de chaves da tabela de livros (injetada no agrupador). */
function ultimoVersiculoDoCapitulo(livro: number, capitulo: number): number | null {
  const l = LIVROS[livro - 1];
  if (l === undefined || !Number.isInteger(capitulo) || capitulo < 1 || capitulo > l.capitulos) {
    return null;
  }
  return l.ultimoVersiculo[capitulo - 1] ?? null;
}

/** Os livros dos quatro evangelhos, em ordem canônica (Mateus, Marcos, Lucas, João). */
const EVANGELHOS = [40, 41, 42, 43] as const;

// ───────────────────────── tipos das linhas ─────────────────────────

export type OrigemDaLinha = (typeof ORIGENS_DA_LIGACAO)[number];
export type EstadoDeRevisaoDaLinha = (typeof ESTADOS_DE_REVISAO)[number];
export type SituacaoDaFonte = (typeof SITUACOES_DA_LIGACAO_DE_FONTE)[number];

/** O que toda linha de Ligação traz para o chip de origem e estado (D-16, D-04). */
export type LinhaBase = {
  origem: OrigemDaLinha;
  /** A chave do conjunto (extraída) ou do método (inferida), como a carga a gravou. */
  chave: string;
  estadoRevisao: EstadoDeRevisaoDaLinha;
  /** O carimbo da revisão do Admin (nunca quem revisou, D-04); null na não revisada. */
  revisadaEm: Date | null;
};

/** Paralela ou referência cruzada: o alvo é outra Passagem ou uma seção de Robertson. */
export type LinhaDePassagemLigada = LinhaBase & {
  alvo: { tipo: "passagem"; inicio: number; fim: number } | { tipo: "pericope"; id: string };
  /** O título do evento (Theographic) ou da seção (Robertson), pt quando há; null sem título. */
  titulo: string | null;
  votos: number | null;
};

/** Pessoa, Lugar ou Tema: o nó nomeado. */
export type LinhaDeNoNomeado = LinhaBase & {
  id: string;
  /** O nome em português quando há (D-36); senão o nome original da edição de origem. */
  nome: string;
  /** O nome original, quando o exibido é o em português; null quando não há tradução. */
  nomeOriginal: string | null;
  votos: number | null;
};

/** Fonte do Acervo que cita a Passagem (da visão sobre as Citações, D-16). */
export type LinhaDeFonte = {
  origem: "extraida";
  chave: "citacao-do-estudo";
  estadoRevisao: "nao_revisada";
  revisadaEm: null;
  fonteSlug: string;
  titulo: string;
  secaoId: string | null;
  secaoTitulo: string | null;
  situacao: SituacaoDaFonte;
};

export type GrupoDeLigacoes<T> = {
  /** Linhas do grupo no total (a contagem do cabeçalho), não só as desta página. */
  total: number;
  linhas: T[];
};

/** A ordem fixa dos grupos do painel (03-UI-SPEC §4): grupo sem ligação não é renderizado. */
export const GRUPOS_DO_PAINEL = [
  "paralelas",
  "referenciasCruzadas",
  "pessoas",
  "lugares",
  "temas",
  "fontes",
] as const;
export type GrupoDoPainel = (typeof GRUPOS_DO_PAINEL)[number];

export type PainelDeLigacoes = {
  /** Ligações da Passagem no total (a contagem do cabeçalho do painel). */
  total: number;
  grupos: Partial<{
    paralelas: GrupoDeLigacoes<LinhaDePassagemLigada>;
    referenciasCruzadas: GrupoDeLigacoes<LinhaDePassagemLigada>;
    pessoas: GrupoDeLigacoes<LinhaDeNoNomeado>;
    lugares: GrupoDeLigacoes<LinhaDeNoNomeado>;
    temas: GrupoDeLigacoes<LinhaDeNoNomeado>;
    fontes: GrupoDeLigacoes<LinhaDeFonte>;
  }>;
};

// ───────────────────────── o painel da Passagem ─────────────────────────

type LinhaBruta = {
  tipo: string;
  aInicio: number;
  aFim: number;
  bTipo: string;
  bId: string | null;
  bInicio: number | null;
  bFim: number | null;
  origem: OrigemDaLinha;
  chave: string;
  votos: number | null;
  estadoRevisao: EstadoDeRevisaoDaLinha;
  revisadaEm: Date | null;
  titulo: string | null;
  nome: string | null;
  nomeOriginal: string | null;
};

function linhaDePassagem(l: LinhaBruta): LinhaDePassagemLigada {
  return {
    origem: l.origem,
    chave: l.chave,
    estadoRevisao: l.estadoRevisao,
    revisadaEm: l.revisadaEm,
    alvo:
      l.bTipo === "passagem"
        ? { tipo: "passagem", inicio: l.bInicio as number, fim: l.bFim as number }
        : { tipo: "pericope", id: l.bId as string },
    titulo: l.titulo,
    votos: l.votos,
  };
}

function linhaDeNo(l: LinhaBruta): LinhaDeNoNomeado {
  return {
    origem: l.origem,
    chave: l.chave,
    estadoRevisao: l.estadoRevisao,
    revisadaEm: l.revisadaEm,
    id: l.bId as string,
    nome: l.nome ?? (l.bId as string),
    nomeOriginal: l.nomeOriginal,
    votos: l.votos,
  };
}

/** A chave de prioridade da linha (o desempate final): a ordem do texto. */
function chaveDePrioridade(l: LinhaBruta): number {
  return l.bTipo === "passagem" ? (l.bInicio ?? l.aInicio) : l.aInicio;
}

/**
 * As Ligações de uma Passagem, por grupo, na ordem fixa (MAPA-10). Por padrão cada grupo traz as
 * cinco primeiras linhas na prioridade (extraídas primeiro, depois votos, depois a ordem do
 * texto); com `grupo` e `ate`, o grupo pedido vem de 40 em 40. Pessoas e Lugares contam uma vez
 * por id, mesmo que a Passagem toque vários versículos do nó. Ligação oculta ou removida não
 * aparece nem na contagem (a política de linha a esconde antes da consulta).
 */
export async function ligacoesDaPassagem({
  inicio,
  fim,
  grupo,
  ate = 0,
}: {
  inicio: number;
  fim: number;
  grupo?: GrupoDoPainel;
  ate?: number;
}): Promise<PainelDeLigacoes> {
  const grupoValido = grupo !== undefined && GRUPOS_DO_PAINEL.includes(grupo) ? grupo : undefined;
  const desloc = Number.isInteger(ate) && ate > 0 ? ate : 0;
  return comAcervo(
    async (tx) => {
      const brutas = (
        await tx
          .select({
            tipo: mapaLigacao.tipo,
            aInicio: mapaLigacao.aInicio,
            aFim: mapaLigacao.aFim,
            bTipo: mapaLigacao.bTipo,
            bId: mapaLigacao.bId,
            bInicio: mapaLigacao.bInicio,
            bFim: mapaLigacao.bFim,
            origem: mapaLigacao.origem,
            chave: mapaLigacao.conjuntoOuMetodo,
            votos: mapaLigacao.votos,
            estadoRevisao: mapaLigacao.estadoRevisao,
            revisadaEm: mapaLigacao.revisadoEm,
            eventoTituloPt: mapaEvento.tituloPt,
            eventoTituloEn: mapaEvento.tituloEn,
            pericopeTituloPt: mapaPericope.tituloPt,
            pericopeTituloEn: mapaPericope.tituloEn,
            pessoaNomePt: mapaPessoa.nomePt,
            pessoaNomeEn: mapaPessoa.nomeEn,
            lugarNomePt: mapaLugar.nomePt,
            lugarNomeEn: mapaLugar.nomeEn,
            temaNome: mapaTema.nomePt,
          })
          .from(mapaLigacao)
          .leftJoin(mapaEvento, eq(mapaEvento.id, mapaLigacao.eventoId))
          .leftJoin(
            mapaPericope,
            and(eq(mapaPericope.id, mapaLigacao.bId), eq(mapaLigacao.bTipo, "pericope")),
          )
          .leftJoin(
            mapaPessoa,
            and(eq(mapaPessoa.id, mapaLigacao.bId), eq(mapaLigacao.bTipo, "pessoa")),
          )
          .leftJoin(
            mapaLugar,
            and(eq(mapaLugar.id, mapaLigacao.bId), eq(mapaLigacao.bTipo, "lugar")),
          )
          .leftJoin(mapaTema, and(eq(mapaTema.id, mapaLigacao.bId), eq(mapaLigacao.bTipo, "tema")))
          .where(and(lte(mapaLigacao.aInicio, fim), gte(mapaLigacao.aFim, inicio)))
      ).map(
        (l): LinhaBruta => ({
          tipo: l.tipo,
          aInicio: l.aInicio,
          aFim: l.aFim,
          bTipo: l.bTipo,
          bId: l.bId,
          bInicio: l.bInicio,
          bFim: l.bFim,
          origem: l.origem,
          chave: l.chave,
          votos: l.votos,
          estadoRevisao: l.estadoRevisao,
          revisadaEm: l.revisadaEm,
          titulo:
            l.bTipo === "pericope"
              ? (l.pericopeTituloPt ?? l.pericopeTituloEn)
              : (l.eventoTituloPt ?? l.eventoTituloEn),
          nome:
            l.bTipo === "pessoa"
              ? (l.pessoaNomePt ?? l.pessoaNomeEn)
              : l.bTipo === "lugar"
                ? (l.lugarNomePt ?? l.lugarNomeEn)
                : l.bTipo === "tema"
                  ? l.temaNome
                  : null,
          nomeOriginal:
            l.bTipo === "pessoa"
              ? l.pessoaNomePt !== null
                ? l.pessoaNomeEn
                : null
              : l.bTipo === "lugar"
                ? l.lugarNomePt !== null
                  ? l.lugarNomeEn
                  : null
                : null,
        }),
      );

      // A visão das Fontes (D-16): só Citação aprovada ou revisada por IA; a visibilidade da
      // Fonte é a da política de linha dela (a não publicada não passa do `join` interno da
      // visão). Uma linha por Fonte e seção: duas Citações da mesma seção são uma linha, e a
      // aprovação humana vence a marca de IA.
      const fontesBrutas = await tx
        .select({
          fonteSlug: mapaLigacaoFonte.fonteSlug,
          fonteTitulo: mapaLigacaoFonte.fonteTitulo,
          secaoId: mapaLigacaoFonte.secaoId,
          secaoTitulo: mapaLigacaoFonte.secaoTitulo,
          passagemInicio: mapaLigacaoFonte.passagemInicio,
          situacao: mapaLigacaoFonte.situacao,
        })
        .from(mapaLigacaoFonte)
        .where(
          and(lte(mapaLigacaoFonte.passagemInicio, fim), gte(mapaLigacaoFonte.passagemFim, inicio)),
        );
      const porFonte = new Map<string, { linha: LinhaDeFonte; prioridade: number }>();
      for (const f of fontesBrutas) {
        const id = `${f.fonteSlug}${f.secaoId ?? ""}`;
        const atual = porFonte.get(id);
        if (atual !== undefined) {
          // A aprovação humana vence a marca de IA; no empate da situação, fica a menor
          // Passagem (a ordem do texto é a prioridade, e a escolha fica determinística).
          if (atual.linha.situacao === "aprovada" && f.situacao !== "aprovada") continue;
          if (atual.linha.situacao === f.situacao && f.passagemInicio >= atual.prioridade) continue;
        }
        porFonte.set(id, {
          linha: {
            origem: "extraida",
            chave: "citacao-do-estudo",
            estadoRevisao: "nao_revisada",
            revisadaEm: null,
            fonteSlug: f.fonteSlug,
            titulo: f.fonteTitulo,
            secaoId: f.secaoId,
            secaoTitulo: f.secaoTitulo,
            situacao: f.situacao,
          },
          prioridade: f.passagemInicio,
        });
      }
      // Pré-ordenação pelo id (Fonte e seção): a ordenação por prioridade é estável, então o
      // empate total dela mantém esta ordem — o grupo das Fontes é determinístico.
      const fontes = ordenarPorPrioridade(
        [...porFonte.entries()]
          .map(([id, v]) => ({
            id,
            linha: v.linha,
            origem: v.linha.origem,
            votos: null,
            chave: v.prioridade,
          }))
          .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)),
      ).map((p) => p.linha);

      const grupos: PainelDeLigacoes["grupos"] = {};
      let total = 0;
      const pagina = <T>(nome: GrupoDoPainel, linhas: T[]): GrupoDeLigacoes<T> | undefined => {
        if (linhas.length === 0) return undefined;
        total += linhas.length;
        const expandido = grupoValido === nome;
        const inicioDaPagina = expandido ? desloc : 0;
        const limite = expandido ? POR_PAGINA : POR_GRUPO_FECHADO;
        return {
          total: linhas.length,
          linhas: linhas.slice(inicioDaPagina, inicioDaPagina + limite),
        };
      };

      // Distintos por alvo (Passagem) ou por id (nó): a contagem nunca dobra um mesmo destino, e
      // fica a linha de maior prioridade do alvo. Pré-ordenação pelo id do alvo: a ordenação por
      // prioridade é estável, então o empate total mantém esta ordem — determinístico.
      const distintos = (tipo: string): LinhaBruta[] => {
        const pares = brutas
          .filter((b) => b.tipo === tipo)
          .map((b) => ({
            id: b.bTipo === "passagem" ? `p:${b.bInicio}:${b.bFim}` : `n:${b.bId}`,
            bruta: b,
            origem: b.origem,
            votos: b.votos,
            chave: chaveDePrioridade(b),
          }))
          .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
        const vistos = new Set<string>();
        const saida: LinhaBruta[] = [];
        for (const par of ordenarPorPrioridade(pares)) {
          if (vistos.has(par.id)) continue;
          vistos.add(par.id);
          saida.push(par.bruta);
        }
        return saida;
      };

      const paralelas = pagina("paralelas", distintos("paralela").map(linhaDePassagem));
      if (paralelas) grupos.paralelas = paralelas;
      const referencias = pagina(
        "referenciasCruzadas",
        distintos("referencia_cruzada").map(linhaDePassagem),
      );
      if (referencias) grupos.referenciasCruzadas = referencias;
      const pessoas = pagina("pessoas", distintos("pessoa").map(linhaDeNo));
      if (pessoas) grupos.pessoas = pessoas;
      const lugares = pagina("lugares", distintos("lugar").map(linhaDeNo));
      if (lugares) grupos.lugares = lugares;
      const temas = pagina("temas", distintos("tema").map(linhaDeNo));
      if (temas) grupos.temas = temas;
      const grupoFontes = pagina("fontes", fontes);
      if (grupoFontes) grupos.fontes = grupoFontes;

      return { total, grupos };
    },
    { instantaneo: true },
  );
}

// ───────────────────────── o entorno do nó ─────────────────────────

/** Os tipos de nó com tela de entorno (lista fechada da rota `/mapa/no/[tipo]/[id]`, D-20). */
export const TIPOS_DE_NO = ["pessoa", "lugar", "tema", "fonte"] as const;
export type TipoDeNo = (typeof TIPOS_DE_NO)[number];

/** Um intervalo de versículos ligados ao nó, com a origem e o estado para o chip. */
export type IntervaloDoEntorno = LinhaBase & {
  inicio: number;
  fim: number;
  /** Só nas linhas de Fonte: aprovada por Admin ou revisada por IA. */
  situacao?: SituacaoDaFonte;
};

export type EntornoDoNo = {
  tipo: TipoDeNo;
  id: string;
  nome: string;
  nomeOriginal: string | null;
  /** Intervalos (linhas) no total, em todos os evangelhos. */
  total: number;
  /** Intervalos que faltam depois desta página. */
  restante: number;
  /** O `ate` da próxima página; null na última. */
  proximo: number | null;
  /** Os evangelhos com linhas NESTA página, em ordem canônica, com o total por evangelho. */
  evangelhos: { livro: number; total: number; intervalos: IntervaloDoEntorno[] }[];
};

/** Enumera as chaves de versículo de um intervalo (o entorno junta por versículo). */
function chavesDoIntervalo(inicio: number, fim: number): number[] {
  const chaves: number[] = [];
  const fimPos = decompor(fim);
  let p = decompor(inicio);
  // Teto de segurança: uma Ligação nunca cobre um evangelho inteiro; acima disto é dado quebrado.
  while (chaves.length < 400) {
    chaves.push(p.livro * 1_000_000 + p.capitulo * 1_000 + p.versiculo);
    if (
      p.livro === fimPos.livro &&
      p.capitulo === fimPos.capitulo &&
      p.versiculo === fimPos.versiculo
    ) {
      break;
    }
    const ultimo = ultimoVersiculoDoCapitulo(p.livro, p.capitulo);
    if (ultimo !== null && p.versiculo < ultimo) {
      p = { ...p, versiculo: p.versiculo + 1 };
    } else if (ultimo !== null && p.capitulo < (LIVROS[p.livro - 1]?.capitulos ?? 0)) {
      p = { livro: p.livro, capitulo: p.capitulo + 1, versiculo: 1 };
    } else if (p.livro < fimPos.livro) {
      p = { livro: p.livro + 1, capitulo: 1, versiculo: 1 };
    } else {
      break;
    }
  }
  return chaves;
}

/** Monta a página do entorno: corta, pagina e agrupa pelos evangelhos em ordem canônica. */
function montarEntorno<T extends IntervaloDoEntorno>(
  base: Omit<EntornoDoNo, "total" | "restante" | "proximo" | "evangelhos">,
  intervalos: T[],
  desloc: number,
): EntornoDoNo {
  const ordenados = [...intervalos].sort((a, b) => a.inicio - b.inicio);
  const pagina = ordenados.slice(desloc, desloc + POR_PAGINA);
  const porEvangelho = new Map<number, T[]>();
  for (const i of pagina) {
    const livro = decompor(i.inicio).livro;
    const lista = porEvangelho.get(livro) ?? [];
    lista.push(i);
    porEvangelho.set(livro, lista);
  }
  return {
    ...base,
    total: ordenados.length,
    restante: Math.max(0, ordenados.length - (desloc + pagina.length)),
    proximo: desloc + pagina.length < ordenados.length ? desloc + pagina.length : null,
    evangelhos: EVANGELHOS.filter((l) => porEvangelho.has(l)).map((l) => ({
      livro: l,
      total: ordenados.filter((i) => decompor(i.inicio).livro === l).length,
      intervalos: porEvangelho.get(l) ?? [],
    })),
  };
}

/**
 * O entorno de um nó (MAPA-05): as Passagens ligadas, com os versículos contíguos da mesma
 * origem (e do mesmo estado de revisão — o chip nunca mistura rótulos) juntos num intervalo,
 * agrupadas por evangelho em ordem canônica, 40 por vez. `null` quando o nó não existe, o tipo
 * está fora da lista fechada, ou é um Tema sem Ligação visível (a rota responde 404 sem revelar
 * que o Tema existe, T-03-48). Pessoa, Lugar ou Fonte sem Ligação visível devolvem o nó com a
 * lista vazia (o estado vazio honesto é da tela).
 */
export async function entornoDoNo({
  tipo,
  id,
  ate = 0,
}: {
  tipo: string;
  id: string;
  ate?: number;
}): Promise<EntornoDoNo | null> {
  if (!(TIPOS_DE_NO as readonly string[]).includes(tipo)) return null;
  const tipoValido = tipo as TipoDeNo;
  const desloc = Number.isInteger(ate) && ate > 0 ? ate : 0;
  return comAcervo(
    async (tx) => {
      if (tipoValido === "fonte") {
        const achada = (
          await tx.select({ titulo: fonte.titulo }).from(fonte).where(eq(fonte.slug, id))
        )[0];
        if (!achada) return null;
        const linhas = await tx
          .select({
            inicio: mapaLigacaoFonte.passagemInicio,
            fim: mapaLigacaoFonte.passagemFim,
            situacao: mapaLigacaoFonte.situacao,
          })
          .from(mapaLigacaoFonte)
          .where(eq(mapaLigacaoFonte.fonteSlug, id));
        // Uma linha por Passagem: duas Citações na mesma Passagem são uma linha (a aprovada vence).
        const porPassagem = new Map<string, IntervaloDoEntorno>();
        for (const l of linhas) {
          const chaveDaPassagem = `${l.inicio}:${l.fim}`;
          const atual = porPassagem.get(chaveDaPassagem);
          if (atual !== undefined && atual.situacao === "aprovada") continue;
          porPassagem.set(chaveDaPassagem, {
            inicio: l.inicio,
            fim: l.fim,
            origem: "extraida",
            chave: "citacao-do-estudo",
            estadoRevisao: "nao_revisada",
            revisadaEm: null,
            situacao: l.situacao,
          });
        }
        return montarEntorno(
          { tipo: tipoValido, id, nome: achada.titulo, nomeOriginal: null },
          [...porPassagem.values()],
          desloc,
        );
      }

      const tabela =
        tipoValido === "pessoa" ? mapaPessoa : tipoValido === "lugar" ? mapaLugar : null;
      let nome: string;
      let nomeOriginal: string | null;
      if (tabela !== null) {
        const achado = (
          await tx
            .select({ nomePt: tabela.nomePt, nomeEn: tabela.nomeEn })
            .from(tabela)
            .where(eq(tabela.id, id))
        )[0];
        if (!achado) return null;
        nome = achado.nomePt ?? achado.nomeEn;
        nomeOriginal = achado.nomePt !== null ? achado.nomeEn : null;
      } else {
        const achado = (
          await tx.select({ nomePt: mapaTema.nomePt }).from(mapaTema).where(eq(mapaTema.id, id))
        )[0];
        if (!achado) return null;
        nome = achado.nomePt;
        nomeOriginal = null;
      }

      const ligacoes = await tx
        .select({
          aInicio: mapaLigacao.aInicio,
          aFim: mapaLigacao.aFim,
          origem: mapaLigacao.origem,
          chave: mapaLigacao.conjuntoOuMetodo,
          estadoRevisao: mapaLigacao.estadoRevisao,
          revisadaEm: mapaLigacao.revisadoEm,
        })
        .from(mapaLigacao)
        .where(
          and(
            eq(mapaLigacao.bTipo, tipoValido),
            eq(mapaLigacao.bId, id),
            gte(mapaLigacao.aInicio, EVANGELHO_MIN),
            lte(mapaLigacao.aInicio, EVANGELHO_MAX),
          ),
        );
      // Tema sem Ligação visível: null (404), sem revelar a existência (T-03-48).
      if (tipoValido === "tema" && ligacoes.length === 0) return null;

      // O discriminante do intervalo: origem, conjunto/método, estado e carimbo — duas linhas só
      // se juntam quando diriam exatamente o mesmo chip (D-16).
      const atributos = new Map<string, LinhaBase>();
      const versiculos = ligacoes.flatMap((l) => {
        const discriminante = `${l.origem}|${l.chave}|${l.estadoRevisao}|${l.revisadaEm?.toISOString() ?? ""}`;
        atributos.set(discriminante, {
          origem: l.origem,
          chave: l.chave,
          estadoRevisao: l.estadoRevisao,
          revisadaEm: l.revisadaEm,
        });
        return chavesDoIntervalo(l.aInicio, l.aFim).map((chave) => ({
          chave,
          origem: discriminante,
        }));
      });
      const intervalos = agruparIntervalos(versiculos, ultimoVersiculoDoCapitulo).map((i) => ({
        inicio: i.inicio,
        fim: i.fim,
        ...(atributos.get(i.origem) as LinhaBase),
      }));
      return montarEntorno({ tipo: tipoValido, id, nome, nomeOriginal }, intervalos, desloc);
    },
    { instantaneo: true },
  );
}

// ───────────────────────── Explorar ─────────────────────────

/** Os tipos de nó da lista "Explorar" (Fonte tem a própria tela do Acervo). */
export const TIPOS_DE_EXPLORAR = ["pessoa", "lugar", "tema"] as const;
export type TipoDeExplorar = (typeof TIPOS_DE_EXPLORAR)[number];

export type NoParaExplorar = {
  id: string;
  nome: string;
  nomeOriginal: string | null;
  /** Passagens (intervalos de Ligação distintos) ligadas ao nó; a Ligação oculta não conta. */
  passagens: number;
};

type LinhaDeExplorar = {
  id: string;
  nome_pt: string | null;
  nome_en: string | null;
  passagens: number;
};

/**
 * A lista "Explorar" de um tipo de nó: ordem alfabética pt-BR, com a contagem de Passagens por
 * nó. Tema só entra com ao menos uma Ligação visível (T-03-48); Pessoa e Lugar entram todos (o
 * estado vazio é honesto). O tipo é validado pela lista fechada ANTES de escolher a consulta —
 * nunca interpolado em SQL. `null` para tipo fora da lista (a rota responde 404).
 */
export async function listarNosParaExplorar(tipo: string): Promise<NoParaExplorar[] | null> {
  if (!(TIPOS_DE_EXPLORAR as readonly string[]).includes(tipo)) return null;
  const tipoValido = tipo as TipoDeExplorar;
  return comAcervo(
    async (tx: Tx) => {
      // A contagem é por par de chaves distinto; a política de linha esconde a Ligação oculta
      // antes da junção, então ela não aparece nem na contagem.
      const consultaPorTipo: Record<TipoDeExplorar, SQL> = {
        pessoa: sql`
          select p.id, p.nome_pt, p.nome_en,
                 count(distinct (l.a_inicio, l.a_fim)) filter (where l.id is not null)::int as passagens
            from acervo.mapa_pessoa p
            left join acervo.mapa_ligacao l on l.b_tipo = 'pessoa' and l.b_id = p.id
           group by p.id, p.nome_pt, p.nome_en`,
        lugar: sql`
          select g.id, g.nome_pt, g.nome_en,
                 count(distinct (l.a_inicio, l.a_fim)) filter (where l.id is not null)::int as passagens
            from acervo.mapa_lugar g
            left join acervo.mapa_ligacao l on l.b_tipo = 'lugar' and l.b_id = g.id
           group by g.id, g.nome_pt, g.nome_en`,
        tema: sql`
          select t.id, t.nome_pt, null::text as nome_en,
                 count(distinct (l.a_inicio, l.a_fim))::int as passagens
            from acervo.mapa_tema t
            join acervo.mapa_ligacao l on l.b_tipo = 'tema' and l.b_id = t.id
           group by t.id, t.nome_pt`,
      };
      const linhas = (await tx.execute(consultaPorTipo[tipoValido]))
        .rows as unknown as LinhaDeExplorar[];
      return linhas
        .map((l) => ({
          id: l.id,
          nome: l.nome_pt ?? l.nome_en ?? l.id,
          nomeOriginal: l.nome_pt !== null ? l.nome_en : null,
          passagens: Number(l.passagens),
        }))
        .sort((a, b) => a.nome.localeCompare(b.nome, "pt-BR"));
    },
    { instantaneo: true },
  );
}
