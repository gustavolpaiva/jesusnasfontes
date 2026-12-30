import { and, asc, eq } from "drizzle-orm";
import { comAcervo } from "@/db/com-acervo";
import { ficha, fichaItem, publicacaoIaFicha, verificacaoFicha } from "@/db/schema/acervo-ficha";
import { fonte } from "@/db/schema/texto";
import { registrarErro } from "@/lib/registro";
import { type CreditoDaFicha, lerCreditoDaFicha } from "@/modules/credito-de-fonte/credito";
import type { Idioma, Localizador, Nivel } from "./schemas";

// Leitura da ficha de uma obra da Pesquisa acadêmica pelo Estudante (ACER-03, ACER-07, D-02, D-05, D-25). Quem decide a
// visibilidade é a POLÍTICA DE LINHA do banco: o papel do aplicativo só vê a ficha cuja verificação tem o hash do
// conteúdo atual OU cuja marca de "revisada por IA" tem o hash do conteúdo atual. A verificação humana VENCE: com as duas,
// a situação é "verificada". Rascunho, ficha inexistente e ficha alterada depois de verificada ou marcada dão o mesmo
// `null` (a tela mostra "Página não encontrada", sem revelar que um rascunho existe). A consulta não tem coluna de
// pessoa: o nome de quem verificou mora só em `admin.registro_verificacao`, que o Estudante nunca lê (D-05).

export type PaginaDoItem = {
  inicio: number | null;
  fim: number | null;
  texto: string | null;
  localizador?: Localizador;
};

export type ItemLido = {
  id: string;
  textoPt: string;
  pagina: PaginaDoItem;
  trechoOriginal: string | null;
  idiomaTrecho: Idioma | null;
};

/** Verificada por um Admin humano (com data), ou só revisada por IA (sem data, sem a palavra "verificada"). */
export type SituacaoDaFicha = { tipo: "verificada"; verificadaEm: Date } | { tipo: "revisada-ia" };

export type FichaLida = {
  nivel?: Nivel;
  slug: string;
  titulo: string;
  autor: string | null;
  ano: number | null;
  editora: string | null;
  edicaoConsultada: string;
  tesePt: string;
  limitesPt: string | null;
  idiomaTrechos: Idioma;
  /** Nunca por quem (D-05). */
  situacao: SituacaoDaFicha;
  argumentos: ItemLido[];
  trechos: ItemLido[];
  /**
   * Quem propôs a Fonte (migração 0065): `null` = a ficha não veio de uma Proposta; `{ nome: null }` = veio e a pessoa não pediu crédito
   * ("um estudante"); `{ nome }` = o nome que a pessoa ESCOLHEU. Nunca o e-mail nem o id de quem propôs.
   */
  credito: CreditoDaFicha | null;
};

/**
 * Ficha, verificação e itens são lidos no MESMO instantâneo (REPEATABLE READ, só leitura). Em READ COMMITTED, uma
 * alteração de item confirmada entre a leitura da verificação e a dos itens faria a política de linha esconder os
 * itens e a função devolver a ficha anterior como verificada, com seções sumidas: no instantâneo só existem a versão
 * verificada inteira ou nenhuma.
 *
 * `entreLeituras` é só para o teste de corrida: roda depois da leitura da verificação e antes da dos itens.
 */
export async function lerFicha(
  slug: string,
  teste: { entreLeituras?: () => Promise<void> } = {},
): Promise<FichaLida | null> {
  return comAcervo(
    async (tx) => {
      const achada = (
        await tx
          .select({
            slug: fonte.slug,
            titulo: fonte.titulo,
            autor: fonte.autor,
            limitesPt: fonte.limitesPt,
            fonteId: fonte.id,
            ano: ficha.ano,
            editora: ficha.editora,
            edicaoConsultada: ficha.edicaoConsultada,
            tesePt: ficha.tesePt,
            idiomaTrechos: ficha.idiomaTrechos,
            localizador: ficha.localizador,
            nivel: fonte.nivel,
            conteudoHash: ficha.conteudoHash,
          })
          .from(fonte)
          .innerJoin(ficha, eq(ficha.fonteId, fonte.id))
          .where(and(eq(fonte.slug, slug), eq(fonte.tipoTexto, "ficha")))
      )[0];
      if (!achada) return null;

      // A política já exigiu a verificação (ou a marca de IA) do hash atual; conferir de novo aqui é a segunda trava, e dá
      // a data. A verificação humana vence a marca de IA.
      const verificacao = (
        await tx
          .select({
            verificadaEm: verificacaoFicha.verificadaEm,
            fichaHash: verificacaoFicha.fichaHash,
          })
          .from(verificacaoFicha)
          .where(eq(verificacaoFicha.fichaId, achada.fonteId))
      )[0];
      const verificada = verificacao !== undefined && verificacao.fichaHash === achada.conteudoHash;
      let situacao: SituacaoDaFicha;
      if (verificada) {
        situacao = { tipo: "verificada", verificadaEm: verificacao.verificadaEm };
      } else {
        const marca = (
          await tx
            .select({ fichaHash: publicacaoIaFicha.fichaHash })
            .from(publicacaoIaFicha)
            .where(eq(publicacaoIaFicha.fichaId, achada.fonteId))
        )[0];
        if (!marca || marca.fichaHash !== achada.conteudoHash) return null;
        situacao = { tipo: "revisada-ia" };
      }
      await teste.entreLeituras?.();

      const itens = await tx
        .select({
          id: fichaItem.id,
          tipo: fichaItem.tipo,
          textoPt: fichaItem.textoPt,
          paginaInicio: fichaItem.paginaInicio,
          paginaFim: fichaItem.paginaFim,
          paginaTexto: fichaItem.paginaTexto,
          trechoOriginal: fichaItem.trechoOriginal,
          idiomaTrecho: fichaItem.idiomaTrecho,
        })
        .from(fichaItem)
        .where(eq(fichaItem.fichaId, achada.fonteId))
        .orderBy(asc(fichaItem.tipo), asc(fichaItem.ordem));

      const lidos = itens
        // Toda afirmação de ficha mostra a página: item sem página não é renderizado (a carga já o recusa).
        .filter((i) => i.paginaInicio !== null || (i.paginaTexto ?? "") !== "")
        .map((i) => ({
          tipo: i.tipo,
          item: {
            id: i.id,
            textoPt: i.textoPt,
            pagina: {
              inicio: i.paginaInicio,
              fim: i.paginaFim,
              texto: i.paginaTexto,
              localizador: achada.localizador,
            },
            trechoOriginal: i.trechoOriginal,
            idiomaTrecho: (i.idiomaTrecho ?? null) as Idioma | null,
          } satisfies ItemLido,
        }));

      // O crédito é acessório: lido em ponto de salvamento, para que uma falha dele (ou um banco ainda sem a 0065) nunca derrube a ficha.
      let credito: CreditoDaFicha | null = null;
      try {
        credito = await tx.transaction((sub) => lerCreditoDaFicha(sub, achada.fonteId));
      } catch (erro) {
        registrarErro("acervo-ficha-credito", erro);
      }

      return {
        nivel: achada.nivel as Nivel,
        slug: achada.slug,
        titulo: achada.titulo,
        autor: achada.autor,
        ano: achada.ano,
        editora: achada.editora,
        edicaoConsultada: achada.edicaoConsultada,
        tesePt: achada.tesePt,
        limitesPt: achada.limitesPt,
        idiomaTrechos: achada.idiomaTrechos as Idioma,
        situacao,
        argumentos: lidos.filter((l) => l.tipo === "argumento").map((l) => l.item),
        trechos: lidos.filter((l) => l.tipo === "trecho").map((l) => l.item),
        credito,
      };
    },
    { instantaneo: true },
  );
}
