import { readFileSync } from "node:fs";
import { join } from "node:path";
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import { comAdmin } from "@/db/com-admin";
import type { Tx } from "@/db/com-estudante";
import { mapaLigacao } from "@/db/schema/mapa-ligacao";
import { mapaPericope, mapaPericopeTrecho, mapaTema } from "@/db/schema/mapa-nos";
import { conjuntoDados, textoVersiculo } from "@/db/schema/texto";
import { FILA } from "@/modules/mapa/textos";
import { decompor, LIVROS } from "@/modules/referencias";
import { CONJUNTO_DA_BIBLIA, EDICAO_PADRAO } from "@/modules/texto/passagem";

// A leitura da fila de revisão do Mapa (MAPA-09, D-05, D-06; plano 03-46; T-03-65). Só LEITURA: os três verbos chegam com o plano 47.
// Tudo passa por `comAdmin`: a política `admin_ve` do banco é que mostra a Ligação escondida (`exibir = false`) e a removida, e só a
// sessão de Admin com segundo fator a abre. Além disso, cada leitura pergunta primeiro `acervo.exigir_admin_mfa`: sem Admin com segundo
// fator a resposta é VAZIA, e não "as visíveis ao Estudante" (a política do Estudante também deixaria passar as Ligações visíveis).
// A página confere `exigirAdmin()` antes; esta camada nunca confia em quem a chamou.
//
// A fila lista só Ligação INFERIDA de Tema e de Paralela. Nada aqui grava, e nenhum texto de Passagem ou de Tema vai a registro.

export const POR_VEZ_DA_FILA = 20;

export const ESTADOS_DO_FILTRO = [
  "pendentes",
  "confirmadas",
  "corrigidas",
  "removidas",
  "todas",
] as const;
export type EstadoDoFiltro = (typeof ESTADOS_DO_FILTRO)[number];

export const TIPOS_DO_FILTRO = ["todos", "temas", "paralelas"] as const;
export type TipoDoFiltro = (typeof TIPOS_DO_FILTRO)[number];

export type FiltroDaFila = {
  estado: EstadoDoFiltro;
  tipo: TipoDoFiltro;
  /** Quantas ligações devolver (20, 40, 60...): "Mostrar mais ligações" soma 20. */
  ate: number;
};

const primeiro = (valor: unknown): unknown => (Array.isArray(valor) ? valor[0] : valor);

/** `?estado=` do endereço; o que não é conhecido volta a "Pendentes". */
export function lerEstadoDoFiltro(valor: unknown): EstadoDoFiltro {
  const v = primeiro(valor);
  return ESTADOS_DO_FILTRO.find((e) => e === v) ?? "pendentes";
}

/** `?tipo=` do endereço; o que não é conhecido volta a "Todos". */
export function lerTipoDoFiltro(valor: unknown): TipoDoFiltro {
  const v = primeiro(valor);
  return TIPOS_DO_FILTRO.find((t) => t === v) ?? "todos";
}

/** `?ate=` do endereço: um múltiplo de 20 a partir de 20; qualquer outra coisa vale 20. */
export function lerLimiteDaFila(valor: unknown): number {
  const v = primeiro(valor);
  if (typeof v !== "string" || !/^[0-9]{1,6}$/.test(v)) return POR_VEZ_DA_FILA;
  const n = Number(v);
  return n >= POR_VEZ_DA_FILA && n % POR_VEZ_DA_FILA === 0 ? n : POR_VEZ_DA_FILA;
}

// ───────────────────────── tipos ─────────────────────────

export type EstadoDeRevisaoDaFila = "nao_revisada" | "confirmada" | "corrigida" | "removida";

/** Os primeiros versículos de uma Passagem (até três) e se há mais. */
export type TextoCurto = {
  versiculos: { numero: number; texto: string }[];
  temMais: boolean;
};

export type AlvoDaLigacao =
  | { tipo: "tema"; id: string; nome: string }
  | {
      tipo: "passagem";
      inicio: number;
      fim: number;
      referencia: string;
      /** Sem título: a Passagem do alvo não é uma seção nomeada. */
      titulo: string | null;
      texto: TextoCurto;
    }
  | {
      tipo: "secao";
      id: string;
      titulo: string;
      /** As Passagens da seção em OUTROS evangelhos que não a de origem; null se a seção só tem a de origem. */
      referencia: string | null;
      texto: TextoCurto;
    };

export type ItemDaFila = {
  id: string;
  /** A versão do conteúdo que o Admin lê: as ações do plano 47 a devolvem e o banco confere. */
  hash: string;
  tipo: "tema" | "paralela";
  aInicio: number;
  aFim: number;
  /** A Passagem de origem por extenso. */
  origemRef: string;
  textoDeOrigem: TextoCurto;
  alvo: AlvoDaLigacao;
  /** O Estudante vê esta Ligação? (`exibir` e não removida: a regra da política `estudante_ve`.) */
  aparece: boolean;
  estado: EstadoDeRevisaoDaFila;
  revisadoEm: Date | null;
  /** A chave de `conjunto_ou_metodo`, como a carga a gravou. */
  chave: string;
  versaoDoDado: string;
  /**
   * O que cada modelo propôs, no Tema em que os dois discordaram. O banco NÃO guarda isso (a Ligação tem um alvo só) e a carga da IA
   * (plano 29) ainda não existe: fica `null` até ela definir onde gravar. ADIADO, registrado no resumo do plano 46.
   */
  discordancia: { modeloA: string; modeloB: string } | null;
};

export type ResultadoDaFila = { itens: ItemDaFila[]; total: number; restantes: number };

export type ContagensPorEstado = Record<EstadoDoFiltro, number>;
export type ResumoDaFila = {
  inferidas: number;
  revisadas: number;
  soNaFila: number;
  pendentes: number;
};
export type ContagensDaFila = { porEstado: ContagensPorEstado; resumo: ResumoDaFila };

export type PainelDaFila = ResultadoDaFila & { contagens: ContagensDaFila };

// ───────────────────────── pedaços puros ─────────────────────────

/** "Mateus 14:13-21": a Passagem por extenso, só do que o intervalo de chaves diz. Chave fora da tabela volta como número. */
export function referenciaDaPassagem(inicio: number, fim: number): string {
  try {
    const a = decompor(inicio);
    const b = decompor(fim);
    const livro = LIVROS[a.livro - 1];
    if (livro === undefined || a.livro !== b.livro) return String(inicio);
    if (a.capitulo === b.capitulo && a.versiculo === b.versiculo)
      return `${livro.nome} ${a.capitulo}:${a.versiculo}`;
    if (a.capitulo === b.capitulo)
      return `${livro.nome} ${a.capitulo}:${a.versiculo}-${b.versiculo}`;
    return `${livro.nome} ${a.capitulo}:${a.versiculo} a ${b.capitulo}:${b.versiculo}`;
  } catch {
    return String(inicio);
  }
}

/** "Modelo A propôs: {Tema}. Modelo B propôs: {Tema}." (as frases moram em `FILA.conteudo`). */
export function fraseDaDiscordancia(d: { modeloA: string; modeloB: string }): string {
  return `${FILA.conteudo.modeloAPropos(d.modeloA)} ${FILA.conteudo.modeloBPropos(d.modeloB)}`;
}

// ───────────────────────── a precisão dos Temas ─────────────────────────

const CAMINHO_DA_PRECISAO = join(process.cwd(), "data", "mapa-ia", "precisao-temas.json");

const esquemaDaPrecisao = z.object({
  aprovado: z.boolean(),
  precisao: z.number().min(0).max(1),
  amostra_n: z.number().int().min(1),
});

export type PrecisaoDosTemas =
  | { medida: false }
  | {
      medida: true;
      aprovado: boolean;
      /** Pontos inteiros, arredondados para BAIXO: 84,6% nunca aparece como 85%. */
      pontos: number;
      amostra: number;
    };

/**
 * Lê `data/mapa-ia/precisao-temas.json` (gerado pela medição do plano 23; D-15): a tela nunca escreve o número à mão. Sem o arquivo a
 * precisão ainda não foi medida (`medida: false`); arquivo que existe mas não tem o formato esperado FALHA ALTO, nunca vira um número.
 */
export function lerPrecisaoDosTemas(caminho: string = CAMINHO_DA_PRECISAO): PrecisaoDosTemas {
  let corpo: string;
  try {
    corpo = readFileSync(caminho, "utf8");
  } catch (erro) {
    if ((erro as NodeJS.ErrnoException).code === "ENOENT") return { medida: false };
    throw erro;
  }
  const lido = esquemaDaPrecisao.parse(JSON.parse(corpo));
  return {
    medida: true,
    aprovado: lido.aprovado,
    pontos: Math.floor(lido.precisao * 100 + 1e-9),
    amostra: lido.amostra_n,
  };
}

// ───────────────────────── as leituras ─────────────────────────

const SO_INFERIDAS_DE_TEMA_E_PARALELA = and(
  eq(mapaLigacao.origem, "inferida"),
  inArray(mapaLigacao.tipo, ["tema", "paralela"]),
);

/** O Estudante vê a Ligação? É a regra `estudante_ve` do banco: `exibir` e não removida. */
const APARECE = sql<boolean>`(${mapaLigacao.exibir} and ${mapaLigacao.estadoRevisao} <> 'removida')`;

function condicoes(f: Pick<FiltroDaFila, "estado" | "tipo">) {
  const estado = {
    pendentes: eq(mapaLigacao.estadoRevisao, "nao_revisada"),
    confirmadas: eq(mapaLigacao.estadoRevisao, "confirmada"),
    corrigidas: eq(mapaLigacao.estadoRevisao, "corrigida"),
    removidas: eq(mapaLigacao.estadoRevisao, "removida"),
    todas: undefined,
  }[f.estado];
  const tipo =
    f.tipo === "temas"
      ? eq(mapaLigacao.tipo, "tema")
      : f.tipo === "paralelas"
        ? eq(mapaLigacao.tipo, "paralela")
        : undefined;
  return and(SO_INFERIDAS_DE_TEMA_E_PARALELA, estado, tipo);
}

/** A sessão é de Admin com segundo fator? Sem isto a fila nem sai do banco (a política do Estudante deixaria passar as visíveis). */
async function ehAdminComSegundoFator(tx: Tx, sessaoId: string): Promise<boolean> {
  const r = await tx.execute(sql`select acervo.exigir_admin_mfa(${sessaoId}::uuid) as admin`);
  return (r.rows[0] as { admin?: unknown } | undefined)?.admin != null;
}

const VAZIA: ResultadoDaFila = { itens: [], total: 0, restantes: 0 };
const SEM_CONTAGENS: ContagensDaFila = {
  porEstado: { pendentes: 0, confirmadas: 0, corrigidas: 0, removidas: 0, todas: 0 },
  resumo: { inferidas: 0, revisadas: 0, soNaFila: 0, pendentes: 0 },
};

const VERSICULOS_DO_TEXTO = 3;

async function edicaoExibida(tx: Tx): Promise<string> {
  const r = await tx
    .select({ edicao: conjuntoDados.edicaoExibida })
    .from(conjuntoDados)
    .where(eq(conjuntoDados.id, CONJUNTO_DA_BIBLIA));
  return `blivre-${r[0]?.edicao ?? EDICAO_PADRAO}`;
}

/** Os até três primeiros versículos do intervalo, na edição exibida (o texto vem do banco, como o das telas de leitura). */
async function textoCurto(
  tx: Tx,
  textoId: string,
  inicio: number,
  fim: number,
): Promise<TextoCurto> {
  const linhas = await tx
    .select({ id: textoVersiculo.versiculoId, conteudo: textoVersiculo.conteudo })
    .from(textoVersiculo)
    .where(
      and(
        eq(textoVersiculo.textoId, textoId),
        sql`${textoVersiculo.versiculoId} between ${inicio} and ${fim}`,
      ),
    )
    .orderBy(asc(textoVersiculo.versiculoId))
    .limit(VERSICULOS_DO_TEXTO + 1);
  return {
    versiculos: linhas.slice(0, VERSICULOS_DO_TEXTO).map((l) => ({
      numero: decompor(l.id).versiculo,
      texto: l.conteudo,
    })),
    temMais: linhas.length > VERSICULOS_DO_TEXTO,
  };
}

const textoVazio: TextoCurto = { versiculos: [], temMais: false };

async function lerItens(tx: Tx, sessaoId: string, filtro: FiltroDaFila): Promise<ResultadoDaFila> {
  if (!(await ehAdminComSegundoFator(tx, sessaoId))) return VAZIA;
  const onde = condicoes(filtro);
  const limite = Math.max(1, Math.min(Math.trunc(filtro.ate), 100_000));

  const total =
    (await tx.select({ n: sql<number>`count(*)::int` }).from(mapaLigacao).where(onde))[0]?.n ?? 0;

  const linhas = await tx
    .select({
      id: mapaLigacao.id,
      hash: mapaLigacao.conteudoHash,
      tipo: mapaLigacao.tipo,
      aInicio: mapaLigacao.aInicio,
      aFim: mapaLigacao.aFim,
      bTipo: mapaLigacao.bTipo,
      bId: mapaLigacao.bId,
      bInicio: mapaLigacao.bInicio,
      bFim: mapaLigacao.bFim,
      chave: mapaLigacao.conjuntoOuMetodo,
      versaoDoDado: mapaLigacao.versaoDoDado,
      estado: mapaLigacao.estadoRevisao,
      revisadoEm: mapaLigacao.revisadoEm,
      aparece: APARECE,
      temaNome: mapaTema.nomePt,
      secaoTituloPt: mapaPericope.tituloPt,
      secaoTituloEn: mapaPericope.tituloEn,
    })
    .from(mapaLigacao)
    .leftJoin(mapaTema, and(eq(mapaTema.id, mapaLigacao.bId), eq(mapaLigacao.bTipo, "tema")))
    .leftJoin(
      mapaPericope,
      and(eq(mapaPericope.id, mapaLigacao.bId), eq(mapaLigacao.bTipo, "pericope")),
    )
    .where(onde)
    .orderBy(
      APARECE,
      asc(mapaLigacao.aInicio),
      asc(mapaLigacao.aFim),
      asc(mapaLigacao.chaveNatural),
    )
    .limit(limite);

  // As Passagens de cada seção da página, de uma vez só.
  const idsDeSecao = [
    ...new Set(linhas.filter((l) => l.bTipo === "pericope" && l.bId).map((l) => l.bId as string)),
  ];
  const trechos =
    idsDeSecao.length === 0
      ? []
      : await tx
          .select({
            secao: mapaPericopeTrecho.pericopeId,
            inicio: mapaPericopeTrecho.inicio,
            fim: mapaPericopeTrecho.fim,
          })
          .from(mapaPericopeTrecho)
          .where(inArray(mapaPericopeTrecho.pericopeId, idsDeSecao))
          .orderBy(asc(mapaPericopeTrecho.inicio));

  const textoId = await edicaoExibida(tx);
  const itens: ItemDaFila[] = [];
  for (const l of linhas) {
    const textoDeOrigem = await textoCurto(tx, textoId, l.aInicio, l.aFim);
    let alvo: AlvoDaLigacao;
    if (l.bTipo === "tema") {
      alvo = { tipo: "tema", id: l.bId as string, nome: l.temaNome ?? (l.bId as string) };
    } else if (l.bTipo === "pericope") {
      const doutros = trechos.filter(
        (t) => t.secao === l.bId && !(t.inicio <= l.aFim && t.fim >= l.aInicio),
      );
      const primeiroTrecho = doutros[0];
      alvo = {
        tipo: "secao",
        id: l.bId as string,
        titulo: l.secaoTituloPt ?? l.secaoTituloEn ?? (l.bId as string),
        referencia:
          doutros.length === 0
            ? null
            : doutros.map((t) => referenciaDaPassagem(t.inicio, t.fim)).join("; "),
        texto: primeiroTrecho
          ? await textoCurto(tx, textoId, primeiroTrecho.inicio, primeiroTrecho.fim)
          : textoVazio,
      };
    } else {
      const inicio = l.bInicio as number;
      const fim = l.bFim as number;
      alvo = {
        tipo: "passagem",
        inicio,
        fim,
        referencia: referenciaDaPassagem(inicio, fim),
        titulo: null,
        texto: await textoCurto(tx, textoId, inicio, fim),
      };
    }
    itens.push({
      id: l.id,
      hash: l.hash ?? "",
      tipo: l.tipo === "tema" ? "tema" : "paralela",
      aInicio: l.aInicio,
      aFim: l.aFim,
      origemRef: referenciaDaPassagem(l.aInicio, l.aFim),
      textoDeOrigem,
      alvo,
      aparece: l.aparece,
      estado: l.estado,
      revisadoEm: l.revisadoEm,
      chave: l.chave,
      versaoDoDado: l.versaoDoDado,
      discordancia: null,
    });
  }
  return { itens, total, restantes: Math.max(0, total - itens.length) };
}

async function lerContagens(
  tx: Tx,
  sessaoId: string,
  tipo: TipoDoFiltro,
): Promise<ContagensDaFila> {
  if (!(await ehAdminComSegundoFator(tx, sessaoId))) return SEM_CONTAGENS;
  const n = (filtroSql: ReturnType<typeof sql>) =>
    sql<number>`(count(*) filter (where ${filtroSql}))::int`;
  const porEstado = (
    await tx
      .select({
        pendentes: n(sql`${mapaLigacao.estadoRevisao} = 'nao_revisada'`),
        confirmadas: n(sql`${mapaLigacao.estadoRevisao} = 'confirmada'`),
        corrigidas: n(sql`${mapaLigacao.estadoRevisao} = 'corrigida'`),
        removidas: n(sql`${mapaLigacao.estadoRevisao} = 'removida'`),
        todas: sql<number>`count(*)::int`,
      })
      .from(mapaLigacao)
      .where(condicoes({ estado: "todas", tipo }))
  )[0] ?? { pendentes: 0, confirmadas: 0, corrigidas: 0, removidas: 0, todas: 0 };
  // O indicador é sempre da fila inteira, qualquer que seja o filtro de tipo.
  const r = (
    await tx
      .select({
        inferidas: sql<number>`count(*)::int`,
        revisadas: n(sql`${mapaLigacao.estadoRevisao} <> 'nao_revisada'`),
        soNaFila: n(sql`not ${APARECE} and ${mapaLigacao.estadoRevisao} <> 'removida'`),
        pendentes: n(sql`${mapaLigacao.estadoRevisao} = 'nao_revisada'`),
      })
      .from(mapaLigacao)
      .where(SO_INFERIDAS_DE_TEMA_E_PARALELA)
  )[0] ?? { inferidas: 0, revisadas: 0, soNaFila: 0, pendentes: 0 };
  return { porEstado, resumo: r };
}

/** A fila: as Ligações inferidas, "só na fila" primeiro e depois a ordem canônica da Passagem de origem, 20 por vez. */
export async function filaDeRevisao(
  sessaoId: string,
  filtro: FiltroDaFila,
): Promise<ResultadoDaFila> {
  return comAdmin(sessaoId, (tx) => lerItens(tx, sessaoId, filtro), { instantaneo: true });
}

/** Os totais por estado (para os filtros, no tipo escolhido) e o indicador da fila inteira (e a pendência do Menu). */
export async function contagensDaFila(
  sessaoId: string,
  tipo: TipoDoFiltro = "todos",
): Promise<ContagensDaFila> {
  return comAdmin(sessaoId, (tx) => lerContagens(tx, sessaoId, tipo), { instantaneo: true });
}

/** A lista, os totais e o indicador numa só leitura (um instantâneo): a tela nunca mostra contagem de um momento e lista de outro. */
export async function painelDaFila(sessaoId: string, filtro: FiltroDaFila): Promise<PainelDaFila> {
  return comAdmin(
    sessaoId,
    async (tx) => ({
      ...(await lerItens(tx, sessaoId, filtro)),
      contagens: await lerContagens(tx, sessaoId, filtro.tipo),
    }),
    { instantaneo: true },
  );
}
