import { asc, eq } from "drizzle-orm";
import { comAcervo } from "@/db/com-acervo";
import type { Tx } from "@/db/com-estudante";
import { estudo } from "@/db/schema/conteudo";
import { divergencia, divergenciaLeitura } from "@/db/schema/divergencia";
import type { DivergenciaExibida, Tradicao } from "./contrato";

// Divergências AUTORADAS para a pergunta pessoal (plano 04-29; ASST-06, D-35). O Acervo tem só Nível primária e não tem Leitura
// confessional: o que cada tradição entende é conteúdo escrito por nós (`conteudo.divergencia` e `divergencia_leitura`, dos Estudos),
// lido aqui como papel do APLICATIVO (`comAcervo`). O papel do Assistente não alcança `conteudo` e continua sem alcançar; nada aqui
// pergunta ao modelo. O texto devolvido é exatamente o autorado, na ordem fixa católica, ortodoxa, protestante.
//
// LIMITAÇÃO CONHECIDA: só 4 Estudos têm Divergência autorada (17, 19, 21 e 26; 11 leituras) e a correspondência é por palavras de
// conteúdo do TEMA iguais às da pergunta (sem radical: "perdoar" não casa "perdão"). Sem coincidência a lista é vazia e a tela diz a
// frase honesta de que o Acervo ainda não tem Leitura confessional. Pura onde pode: a pontuação é função pura e testada.
//
// Privacidade (PRIV-04): a pergunta é dado pessoal. Nada aqui a registra; erro de banco sobe sem ela (ela nem entra na consulta).

/** No máximo estas Divergências por pergunta. */
export const MAX_DIVERGENCIAS = 2;

/** Ordem fixa das tradições (a mesma da tela do Estudo): nunca sugere preferência. */
export const ORDEM_DAS_TRADICOES: readonly Tradicao[] = ["catolica", "ortodoxa", "protestante"];

/** Lista mínima e fechada: palavras de função, de primeira pessoa e as genéricas que todo tema de Divergência repete. */
const PALAVRAS_SEM_CONTEUDO: ReadonlySet<string> = new Set([
  "como",
  "para",
  "pelo",
  "pela",
  "pelos",
  "pelas",
  "com",
  "sem",
  "sob",
  "sobre",
  "entre",
  "uma",
  "umas",
  "uns",
  "dos",
  "das",
  "nos",
  "nas",
  "que",
  "quem",
  "qual",
  "quais",
  "quando",
  "onde",
  "porque",
  "por",
  "mais",
  "muito",
  "mesmo",
  "mesma",
  "seu",
  "sua",
  "seus",
  "suas",
  "este",
  "esta",
  "esse",
  "essa",
  "isso",
  "isto",
  "aquilo",
  "ser",
  "estar",
  "ter",
  "tem",
  "tenho",
  "devo",
  "devemos",
  "posso",
  "podemos",
  "pode",
  "podem",
  "preciso",
  "precisamos",
  "deve",
  "devem",
  "meu",
  "meus",
  "minha",
  "minhas",
  "nosso",
  "nossa",
  "nossos",
  "nossas",
  "mim",
  "sera",
  "esta",
  "estao",
  "fazer",
  "faco",
  "ainda",
  "tambem",
  "todo",
  "toda",
  "todos",
  "todas",
  "igreja",
  "igrejas",
  "tradicao",
  "tradicoes",
  "divergem",
  "divergir",
  "divergencia",
  "diferem",
  "mas",
  "ordem",
  "celebram",
]);

function semAcento(texto: string): string {
  return texto.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase();
}

/** Palavras de conteúdo: sem acento e sem caixa, só letras, de 4 letras em diante e fora da lista fechada. Sem repetição. */
export function palavrasDeConteudo(texto: string): Set<string> {
  const saida = new Set<string>();
  for (const palavra of semAcento(texto).split(/[^a-z]+/)) {
    if (palavra.length >= 4 && !PALAVRAS_SEM_CONTEUDO.has(palavra)) saida.add(palavra);
  }
  return saida;
}

export type DivergenciaCandidata = DivergenciaExibida;

/**
 * As Divergências cujo tema compartilha ao menos uma palavra de conteúdo com a pergunta, da que mais compartilha para a que menos
 * (empate: a ordem de entrada, que é a do banco); no máximo 2; as leituras na ordem fixa das tradições. Sem coincidência, vazio.
 * Devolve cópias: nunca altera a entrada nem devolve texto que não seja o autorado.
 */
export function escolherDivergencias(
  pergunta: string,
  candidatas: readonly DivergenciaCandidata[],
): DivergenciaExibida[] {
  const dela = palavrasDeConteudo(pergunta);
  if (dela.size === 0) return [];
  const pontuadas = candidatas.map((c, i) => {
    let comum = 0;
    for (const p of palavrasDeConteudo(c.tema)) if (dela.has(p)) comum++;
    return { c, comum, i };
  });
  return pontuadas
    .filter((x) => x.comum > 0)
    .sort((a, b) => b.comum - a.comum || a.i - b.i)
    .slice(0, MAX_DIVERGENCIAS)
    .map(({ c }) => ({
      estudoId: c.estudoId,
      tema: c.tema,
      leituras: ORDEM_DAS_TRADICOES.flatMap((t) =>
        c.leituras
          .filter((l) => l.tradicao === t)
          .map((l) => ({ tradicao: l.tradicao, resumo: l.resumo })),
      ),
    }));
}

/** Porta de leitura só de leitura do papel do aplicativo (`comAcervo`); os testes a montam sobre um pool do papel `jnf_app`. */
export type PortaDeLeitura = <T>(fn: (tx: Tx) => Promise<T>) => Promise<T>;

function eTradicao(valor: string): valor is Tradicao {
  return (ORDEM_DAS_TRADICOES as readonly string[]).includes(valor);
}

export function fabricarLerDivergencias(porta: PortaDeLeitura) {
  return async function lerDivergenciasDaPergunta(pergunta: string): Promise<DivergenciaExibida[]> {
    // Sem palavra de conteúdo nada pode casar: poupa a ida ao banco.
    if (palavrasDeConteudo(pergunta).size === 0) return [];
    const linhas = await porta((tx) =>
      tx
        .select({
          divergenciaId: divergencia.id,
          estudoId: divergencia.estudoId,
          tema: divergencia.tema,
          tradicao: divergenciaLeitura.tradicao,
          resumo: divergenciaLeitura.resumo,
        })
        .from(divergencia)
        .innerJoin(estudo, eq(estudo.id, divergencia.estudoId))
        .innerJoin(divergenciaLeitura, eq(divergenciaLeitura.divergenciaId, divergencia.id))
        .orderBy(asc(estudo.trilhaId), asc(estudo.ordem), asc(divergencia.ordem)),
    );
    const porId = new Map<string, DivergenciaCandidata>();
    for (const l of linhas) {
      // Tradição fora da lista fechada é dado corrompido: falha alta, nunca omitida em silêncio.
      if (!eTradicao(l.tradicao)) throw new Error("divergencia com tradicao fora da lista fechada");
      const atual = porId.get(l.divergenciaId) ?? {
        estudoId: l.estudoId,
        tema: l.tema,
        leituras: [],
      };
      atual.leituras.push({ tradicao: l.tradicao, resumo: l.resumo });
      porId.set(l.divergenciaId, atual);
    }
    return escolherDivergencias(pergunta, [...porId.values()]);
  };
}

/** A leitura de produção: o papel do aplicativo, transação só de leitura. */
export const lerDivergenciasDaPergunta = fabricarLerDivergencias((fn) => comAcervo(fn));
