import { sql } from "drizzle-orm";
import { comAssistente, type Tx } from "@/db/com-assistente";
import { registrarErro } from "@/lib/registro";
import type { Nivel } from "@/modules/acervo/schemas";
import type { Trecho } from "./validador-citacao";

// Recuperação do Assistente só por texto integral (plano 03-62, T3.4, D-27, D-35, D-25, ASST-11). Sem grafo, sem modelo, sem
// tela: o módulo devolve os trechos que a Fase 4 poderá pôr no contexto do modelo e que o validador (plano 55) poderá aceitar.
//
// Dois passos, de propósito (achado SP-7 da 0021: sob política de linha o `@@` não usa o índice GIN):
//   1. `acervo.recuperar_trechos` (migração 0045, `security definer`, só o `jnf_assistente` a executa) devolve só IDENTIFICADORES
//      e posição dos candidatos, pelo índice;
//   2. o TEXTO sai depois por JUNÇÃO, como `jnf_assistente`, e a política de linha vale de novo: o que ela esconde some, mesmo que o
//      identificador tenha chegado (defesa em profundidade). A ficha só é legível ao Assistente com verificação HUMANA válida
//      (a 0037 deixou a revisada por IA de fora, D-35), então toda ficha lida aqui é `verificada`.
//
// A Citação mostrada ao Estudante é a que vem do banco por `paragrafoId` (Fonte, seção, idioma, Nível), nunca a do texto do modelo
// (D-25). O texto devolvido é o do PARÁGRAFO, nunca o resumo da seção: o resumo vai em `apoioPt`, só como auxílio.
//
// A consulta é privada (PRIV-04, D-19): não vai a log, a erro nem a tabela. Falha de banco vira `ErroDeRecuperacao`, com texto fixo e
// sem `cause`; o registro leva só o contexto, o código e a classe do erro.

type Porta = <T>(fn: (tx: Tx) => Promise<T>) => Promise<T>;

export type TipoDeTrecho = "paragrafo" | "ficha" | "ficha-item";

export type TrechoRecuperado = {
  /** Marcador `[n]` do prompt: de 1 em diante, na ordem de relevância. */
  n: number;
  /**
   * Id do alvo da Citação no banco, que o validador exige com este nome: o parágrafo (`fonte_paragrafo.id`) em `tipo` "paragrafo";
   * o item (`ficha_item.id`) em "ficha-item"; o id da Fonte da ficha em "ficha" (a tese).
   */
  paragrafoId: string;
  fonteSlug: string;
  fonteTitulo: string;
  /** `null` na ficha, que não tem seção. */
  secaoId: string | null;
  idioma: string;
  nivel: Nivel;
  tipo: TipoDeTrecho;
  /** "verificada" para ficha (só a verificada por humano é legível ao Assistente); `null` para texto de Fonte. */
  rotuloDeFicha: "verificada" | null;
  texto: string;
  /** Resumo e palavras-chave em português da seção. Só auxílio: nunca sustenta sozinho. */
  apoioPt: string | null;
};

export type PedidoDeRecuperacao = {
  consultaPt: string;
  consultaEn: string;
  /** De 0 a 50; ausente vale 20. */
  limite?: number;
};

/** Candidato como a função do banco o devolve: só identificadores. */
export type Candidato = {
  tipo: "secao" | "paragrafo" | "ficha" | "ficha-item";
  fonteId: string;
  secaoId: string | null;
  paragrafoId: string | null;
  itemId: string | null;
};

/** Erro da recuperação: texto fixo, sem `cause`, sem consulta, sem parâmetro. */
export class ErroDeRecuperacao extends Error {
  constructor() {
    super("falha na recuperacao de trechos");
    this.name = "ErroDeRecuperacao";
  }
}

const LIMITE_PADRAO = 20;
const LIMITE_MAXIMO = 50;
/** Teto de tamanho de cada consulta: o banco corta o resto de qualquer forma, e a entrada pode ser hostil. */
const MAX_CONSULTA = 1_000;

function limpar(consulta: unknown): string {
  if (typeof consulta !== "string") return "";
  return consulta.replaceAll("\u0000", "").trim().slice(0, MAX_CONSULTA);
}

function limiteSeguro(limite: number | undefined): number {
  if (limite === undefined) return LIMITE_PADRAO;
  if (!Number.isFinite(limite)) return LIMITE_PADRAO;
  return Math.min(Math.max(Math.trunc(limite), 0), LIMITE_MAXIMO);
}

type LinhaCandidata = {
  tipo: Candidato["tipo"];
  fonte_id: string;
  secao_id: string | null;
  par_id: string | null;
  item_id: string | null;
};

type LinhaDeTexto = {
  alvo: string;
  origem: string;
  fonte_slug: string;
  fonte_titulo: string;
  nivel: string;
  secao_id: string | null;
  idioma: string | null;
  texto: string;
  apoio_pt: string | null;
};

const lista = (valores: readonly string[]) =>
  sql.join(
    valores.map((v) => sql`${v}`),
    sql`, `,
  );

const APOIO_DA_SECAO = sql`nullif(concat_ws(E'\n',
  nullif(s.resumo_pt, ''),
  case when cardinality(s.palavras_chave_pt) > 0 then 'Palavras-chave: ' || array_to_string(s.palavras_chave_pt, ', ') end), '')`;

/**
 * Lê, numa transação do `jnf_assistente`, o texto e a Citação dos candidatos, NA ORDEM em que vieram. Candidato que a política de
 * linha esconde (Fonte não publicada, ficha em rascunho, revisada por IA ou com verificação velha) não volta. Seção achada pelo
 * resumo entrega o seu primeiro parágrafo; o mesmo alvo achado duas vezes volta uma vez só. `n` é o da posição final, de 1 em diante.
 */
export async function lerTextoDosCandidatos(
  tx: Tx,
  candidatos: readonly Candidato[],
): Promise<TrechoRecuperado[]> {
  const paragrafos = [
    ...new Set(
      candidatos.flatMap((c) => (c.tipo === "paragrafo" && c.paragrafoId ? [c.paragrafoId] : [])),
    ),
  ];
  const secoes = [
    ...new Set(candidatos.flatMap((c) => (c.tipo === "secao" && c.secaoId ? [c.secaoId] : []))),
  ];
  const itens = [
    ...new Set(candidatos.flatMap((c) => (c.tipo === "ficha-item" && c.itemId ? [c.itemId] : []))),
  ];
  const fichas = [...new Set(candidatos.flatMap((c) => (c.tipo === "ficha" ? [c.fonteId] : [])))];

  const textoDeParagrafo = new Map<string, LinhaDeTexto>();
  if (paragrafos.length > 0) {
    const r = await tx.execute<LinhaDeTexto>(sql`
      select p.id as alvo, p.id as origem, f.slug as fonte_slug, f.titulo as fonte_titulo, f.nivel,
             s.id as secao_id, coalesce(p.idioma, f.idioma) as idioma, p.texto, ${APOIO_DA_SECAO} as apoio_pt
        from acervo.fonte_paragrafo p
        join acervo.fonte_secao s on s.id = p.secao_id
        join acervo.fonte f on f.id = s.fonte_id
       where p.id in (${lista(paragrafos)})`);
    for (const l of r.rows) textoDeParagrafo.set(l.origem, l);
  }
  // Seção achada pelo resumo em português: o texto é o do primeiro parágrafo dela (o resumo vai à parte, em `apoioPt`).
  const primeiroDaSecao = new Map<string, LinhaDeTexto>();
  if (secoes.length > 0) {
    const r = await tx.execute<LinhaDeTexto>(sql`
      select distinct on (s.id) p.id as alvo, s.id as origem, f.slug as fonte_slug, f.titulo as fonte_titulo, f.nivel,
             s.id as secao_id, coalesce(p.idioma, f.idioma) as idioma, p.texto, ${APOIO_DA_SECAO} as apoio_pt
        from acervo.fonte_secao s
        join acervo.fonte f on f.id = s.fonte_id
        join acervo.fonte_paragrafo p on p.secao_id = s.id
       where s.id in (${lista(secoes)})
       order by s.id, p.ordem, p.id`);
    for (const l of r.rows) primeiroDaSecao.set(l.origem, l);
  }
  const textoDeItem = new Map<string, LinhaDeTexto>();
  if (itens.length > 0) {
    const r = await tx.execute<LinhaDeTexto>(sql`
      select i.id as alvo, i.id as origem, f.slug as fonte_slug, f.titulo as fonte_titulo, f.nivel,
             null::text as secao_id, 'pt' as idioma, i.texto_pt as texto, null::text as apoio_pt
        from acervo.ficha_item i
        join acervo.ficha fi on fi.fonte_id = i.ficha_id
        join acervo.fonte f on f.id = fi.fonte_id
       where i.id in (${lista(itens)})`);
    for (const l of r.rows) textoDeItem.set(l.origem, l);
  }
  const textoDeFicha = new Map<string, LinhaDeTexto>();
  if (fichas.length > 0) {
    const r = await tx.execute<LinhaDeTexto>(sql`
      select f.id::text as alvo, f.id::text as origem, f.slug as fonte_slug, f.titulo as fonte_titulo, f.nivel,
             null::text as secao_id, 'pt' as idioma, fi.tese_pt as texto, null::text as apoio_pt
        from acervo.ficha fi
        join acervo.fonte f on f.id = fi.fonte_id
       where f.id::text in (${lista(fichas)})`);
    for (const l of r.rows) textoDeFicha.set(l.origem, l);
  }

  const saida: TrechoRecuperado[] = [];
  const vistos = new Set<string>();
  for (const c of candidatos) {
    let tipo: TipoDeTrecho;
    let linha: LinhaDeTexto | undefined;
    if (c.tipo === "paragrafo") {
      tipo = "paragrafo";
      linha = c.paragrafoId ? textoDeParagrafo.get(c.paragrafoId) : undefined;
    } else if (c.tipo === "secao") {
      tipo = "paragrafo";
      linha = c.secaoId ? primeiroDaSecao.get(c.secaoId) : undefined;
    } else if (c.tipo === "ficha-item") {
      tipo = "ficha-item";
      linha = c.itemId ? textoDeItem.get(c.itemId) : undefined;
    } else {
      tipo = "ficha";
      linha = textoDeFicha.get(c.fonteId);
    }
    if (!linha || linha.texto === "") continue;
    const chave = `${tipo}|${linha.alvo}`;
    if (vistos.has(chave)) continue;
    vistos.add(chave);
    saida.push({
      n: saida.length + 1,
      paragrafoId: linha.alvo,
      fonteSlug: linha.fonte_slug,
      fonteTitulo: linha.fonte_titulo,
      secaoId: linha.secao_id,
      idioma: linha.idioma ?? "en",
      nivel: linha.nivel as Nivel,
      tipo,
      rotuloDeFicha: tipo === "paragrafo" ? null : "verificada",
      texto: linha.texto,
      apoioPt: linha.apoio_pt,
    });
  }
  return saida;
}

/** Fábrica sobre a porta do papel: os testes a montam sobre um pool de um banco descartável. */
export function fabricarRecuperar(porta: Porta) {
  return async function recuperar(pedido: PedidoDeRecuperacao): Promise<TrechoRecuperado[]> {
    const pt = limpar(pedido.consultaPt);
    const en = limpar(pedido.consultaEn);
    const limite = limiteSeguro(pedido.limite);
    if ((pt === "" && en === "") || limite === 0) return [];
    try {
      return await porta(async (tx) => {
        const r = await tx.execute<LinhaCandidata>(sql`
          select tipo, fonte_id::text as fonte_id, secao_id, par_id, item_id
            from acervo.recuperar_trechos(${pt}::text, ${en}::text, ${limite}::integer)
           order by pos`);
        const candidatos: Candidato[] = r.rows.map((l) => ({
          tipo: l.tipo,
          fonteId: l.fonte_id,
          secaoId: l.secao_id,
          paragrafoId: l.par_id,
          itemId: l.item_id,
        }));
        return lerTextoDosCandidatos(tx, candidatos);
      });
    } catch (erro) {
      registrarErro("assistente-recuperar", erro);
      throw new ErroDeRecuperacao();
    }
  };
}

export const recuperar = fabricarRecuperar(comAssistente);

/** O mapa que o validador (plano 55) recebe: só o que ele exige, sem título, URL nem Nível. */
export function paraTrechosDoValidador(
  recuperados: readonly TrechoRecuperado[],
): ReadonlyMap<number, Trecho> {
  return new Map(
    recuperados.map((t) => [
      t.n,
      { n: t.n, paragrafoId: t.paragrafoId, idioma: t.idioma, texto: t.texto, apoioPt: t.apoioPt },
    ]),
  );
}
