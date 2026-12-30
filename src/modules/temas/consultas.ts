import "server-only";
import { and, asc, eq, gte, inArray, lte, or, type SQL, sql } from "drizzle-orm";
import { unstable_cache } from "next/cache";
import { comAcervo } from "@/db/com-acervo";
import type { Tx } from "@/db/com-estudante";
import { estudo, estudoPassagem, trilha } from "@/db/schema/conteudo";
import { nota, notaCitacao, tema, temaEstudo, temaTermo } from "@/db/schema/tema";
import { referenciaDaPassagem } from "@/modules/acervo/citacoes";
import { transliterar } from "@/modules/mapa/transliteracao";
import { decompor } from "@/modules/referencias";
import { type IntervaloDeChave, lerPassagem } from "@/modules/texto/passagem";
import { compararEdicoes } from "./comparacao";
import { ehTemaPublico, type IdDeTemaPublico } from "./publicos";
import type { CitacaoDaNota, EstudoDoTema, FonteDoTema, NotaLida, TemaPublico } from "./tipos";

export const VALIDADE_DO_TEMA_S = 300;

/** Ficha localizada por versículo guarda a chave numérica (40005022): o leitor vê a referência, não a chave. */
function localizadorLegivel(localizador: string): string {
  const m = /^versículo ([0-9]{8})$/.exec(localizador);
  if (!m) return localizador;
  try {
    const chave = Number(m[1]);
    return referenciaDaPassagem(chave, chave);
  } catch {
    return localizador;
  }
}

// Um único intervalo garante a comparação de TODO Mt 5–7, mesmo sem Estudos ou notas para algum versículo.
const INTERVALOS_DA_COMPARACAO = [{ inicio: 40005001, fim: 40007029 }] as const;

type CitacaoLida = CitacaoDaNota & {
  notaId: string;
  edicaoConsultada: string | null;
  inicio: number | null;
  fim: number | null;
};

/** A política de linha decide os alvos visíveis; só notas com ao menos uma Citação sobrevivem. */
async function notasVisiveis(
  tx: Tx,
  condicao: SQL,
): Promise<{ notas: NotaLida[]; fontes: FonteDoTema[] }> {
  const linhas = await tx
    .select()
    .from(nota)
    .where(condicao)
    .orderBy(asc(nota.versiculoInicio), asc(nota.versiculoFim), asc(nota.ordem), asc(nota.id));
  if (linhas.length === 0) return { notas: [], fontes: [] };
  const ids = linhas.map((n) => n.id);
  // As três junções são em lote. A junção interna com ficha/ seção/ Fonte preserva a visibilidade dos alvos.
  const citacoes = (
    await tx.execute<CitacaoLida & Record<string, unknown>>(sql`
    with c as (select * from conteudo.nota_citacao where ${inArray(notaCitacao.notaId, ids)})
    select c.nota_id as "notaId", c.ordem, 'ficha' as alvo,
      jsonb_build_object('slug', f.slug, 'titulo', f.titulo, 'autor', f.autor, 'nivel', f.nivel) as fonte,
      f.titulo as "nomeDaFonte", f.nivel,
      case when h.localizador = 'pagina' then
        case when i.pagina_texto is not null then i.pagina_texto
          when i.pagina_inicio = i.pagina_fim or i.pagina_fim is null then 'p. ' || i.pagina_inicio
          else 'pp. ' || i.pagina_inicio || '–' || i.pagina_fim end
        else replace(h.localizador, 'versiculo', 'versículo') || ' ' || coalesce(i.pagina_texto, i.pagina_inicio::text, '') end as localizador,
      c.trecho, c.idioma, h.edicao_consultada as "edicaoConsultada", null::integer as inicio, null::integer as fim
    from c join acervo.ficha_item i on i.id = c.ficha_item_id
      join acervo.ficha h on h.fonte_id = i.ficha_id join acervo.fonte f on f.id = h.fonte_id
    union all
    select c.nota_id, c.ordem, 'paragrafo',
      jsonb_build_object('slug', f.slug, 'titulo', f.titulo, 'autor', f.autor, 'nivel', f.nivel),
      f.titulo, f.nivel, p.ref, c.trecho, c.idioma, f.edicao, null::integer, null::integer
    from c join acervo.fonte_paragrafo p on p.id = c.fonte_paragrafo_id
      join acervo.fonte_secao s on s.id = p.secao_id join acervo.fonte f on f.id = s.fonte_id
    union all
    select c.nota_id, c.ordem, 'passagem', null::jsonb,
      case when c.texto_id = ${"blivre-tr"} then 'Bíblia Livre TR' else 'Bíblia Livre' end,
      'primaria', '', c.trecho, c.idioma, null::text, c.versiculo_inicio, c.versiculo_fim
    from c join acervo.versiculo v on v.id = c.versiculo_inicio
      join acervo.versiculo z on z.id = c.versiculo_fim
    order by "notaId", ordem
  `)
  ).rows;
  const porNota = new Map<string, CitacaoDaNota[]>();
  const fontes = new Map<string, FonteDoTema>();
  for (const c of citacoes) {
    const lista = porNota.get(c.notaId) ?? [];
    lista.push({
      ordem: c.ordem,
      alvo: c.alvo,
      fonte: c.fonte,
      nomeDaFonte: c.nomeDaFonte,
      nivel: c.nivel,
      trecho: c.trecho,
      idioma: c.idioma,
      localizador:
        c.inicio !== null && c.fim !== null
          ? referenciaDaPassagem(c.inicio, c.fim)
          : localizadorLegivel(c.localizador),
    });
    porNota.set(c.notaId, lista);
    if (c.fonte) fontes.set(c.fonte.slug, { ...c.fonte, edicaoConsultada: c.edicaoConsultada });
  }
  const notas: NotaLida[] = linhas.flatMap((n) => {
    const citacoes = porNota.get(n.id);
    if (!citacoes?.length) return [];
    return [
      {
        id: n.id,
        tipo: n.tipo as NotaLida["tipo"],
        inicio: n.versiculoInicio,
        fim: n.versiculoFim,
        referencia: referenciaDaPassagem(n.versiculoInicio, n.versiculoFim),
        titulo: n.titulo,
        resumo: n.resumo,
        texto: n.texto,
        palavra:
          n.tipo === "palavra" && n.termo !== null
            ? {
                termo: n.termo,
                transliteracao: transliterar(n.termo),
                eco:
                  n.ecoLingua !== null && n.ecoTransliteracao !== null && n.ecoGlosa !== null
                    ? {
                        lingua: n.ecoLingua as "he" | "arc",
                        transliteracao: n.ecoTransliteracao,
                        glosa: n.ecoGlosa,
                      }
                    : null,
              }
            : null,
        testemunhos: n.testemunhos as NotaLida["testemunhos"],
        grau: n.grau as NotaLida["grau"],
        conferencia: {
          propostaPor: `${n.propostaFornecedor}, ${n.propostaModelo}`,
          conferidaPor: `${n.conferidaFornecedor}, ${n.conferidaModelo}`,
          conferidaEm: n.conferidaEm,
        },
        citacoes,
      },
    ];
  });
  return { notas, fontes: [...fontes.values()].sort((a, b) => a.slug.localeCompare(b.slug)) };
}

/** Leitura sem cache, também usada pela integração. A lista fechada precede qualquer acesso ao banco. */
export async function lerTema(id: string): Promise<TemaPublico | null> {
  if (!ehTemaPublico(id)) return null;
  const lido = await comAcervo(
    async (tx) => {
      const cabecalho = (
        await tx
          .select({ id: tema.id, nome: tema.nome, resumo: tema.resumo })
          .from(tema)
          .where(eq(tema.id, id))
      )[0];
      if (!cabecalho) return null;
      const metadados = await tx
        .select({
          id: estudo.id,
          slug: estudo.slug,
          titulo: estudo.titulo,
          minutos: estudo.minutos,
          ordem: temaEstudo.ordem,
          trilha: { id: trilha.id, nome: trilha.nome },
        })
        .from(temaEstudo)
        .innerJoin(estudo, eq(estudo.id, temaEstudo.estudoId))
        .innerJoin(trilha, eq(trilha.id, estudo.trilhaId))
        .where(eq(temaEstudo.temaId, id))
        .orderBy(asc(temaEstudo.ordem));
      const passagens =
        metadados.length === 0
          ? []
          : await tx
              .select()
              .from(estudoPassagem)
              .where(
                inArray(
                  estudoPassagem.estudoId,
                  metadados.map((e) => e.id),
                ),
              )
              .orderBy(asc(estudoPassagem.ordem));
      const porEstudo = new Map<string, EstudoDoTema["passagens"]>();
      for (const p of passagens) {
        const lista = porEstudo.get(p.estudoId) ?? [];
        lista.push({
          referenciaTexto: p.referenciaTexto,
          inicio: p.versiculoInicio,
          fim: p.versiculoFim,
        });
        porEstudo.set(p.estudoId, lista);
      }
      const estudos = metadados.map(({ id, ...e }) => ({
        ...e,
        passagens: porEstudo.get(id) ?? [],
      }));
      const { notas, fontes } = await notasVisiveis(tx, eq(nota.temaId, id));
      const termos = await tx
        .select({ termo: temaTermo.termo, definicao: temaTermo.definicao })
        .from(temaTermo)
        .where(eq(temaTermo.temaId, id))
        .orderBy(asc(temaTermo.ordem));
      const glossario = [
        ...notas.flatMap((n) =>
          n.palavra
            ? [
                {
                  termo: n.palavra.termo,
                  transliteracao: n.palavra.transliteracao,
                  definicao: n.resumo,
                  notaId: n.id,
                },
              ]
            : [],
        ),
        ...termos.map((t) => ({ ...t, transliteracao: null, notaId: null })),
      ];
      return { ...cabecalho, estudos, notas, fontes, glossario };
    },
    { instantaneo: true },
  );
  if (!lido) return null;
  const [exibida, recebida] = await Promise.all([
    lerPassagem(INTERVALOS_DA_COMPARACAO, "blivre-n4"),
    lerPassagem(INTERVALOS_DA_COMPARACAO, "blivre-tr"),
  ]);
  const variantes = lido.notas.filter((n) => n.tipo === "variante");
  return {
    ...lido,
    comparacao: compararEdicoes(exibida, recebida).map((l) => ({
      ...l,
      referencia: referenciaDaPassagem(l.chave, l.chave),
      notaId: variantes.find((n) => n.inicio <= l.chave && n.fim >= l.chave)?.id ?? null,
    })),
  };
}

/** Sem cache: as notas pertencem ao versículo, independentemente do Tema do Estudo. */
export async function lerNotasDosIntervalos(
  intervalos: readonly IntervaloDeChave[],
): Promise<NotaLida[]> {
  if (intervalos.length === 0) return [];
  for (const i of intervalos) {
    decompor(i.inicio);
    decompor(i.fim);
    if (i.inicio > i.fim) throw new RangeError("Intervalo de versículos invertido.");
  }
  const condicao = or(
    ...intervalos.map((i) =>
      and(lte(nota.versiculoInicio, i.fim), gte(nota.versiculoFim, i.inicio)),
    ),
  );
  if (!condicao) return [];
  return comAcervo(async (tx) => (await notasVisiveis(tx, condicao)).notas, { instantaneo: true });
}

/** Somente ids públicos podem se tornar chaves de cache, mesmo em chamadas JavaScript sem tipos. */
export async function lerTemaPublico(id: IdDeTemaPublico): Promise<TemaPublico | null> {
  if (!ehTemaPublico(id)) return null;
  return unstable_cache(() => lerTema(id), ["tema-publico", id], {
    revalidate: VALIDADE_DO_TEMA_S,
  })();
}
