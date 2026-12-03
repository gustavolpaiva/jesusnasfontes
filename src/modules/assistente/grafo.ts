import { sql } from "drizzle-orm";
import { comAssistente, type Tx } from "@/db/com-assistente";
import { registrarErro } from "@/lib/registro";
import { buscarLivro, type Intervalo, parsearItens } from "@/modules/referencias";
import { type Candidato, ErroDeRecuperacao } from "./recuperacao";

// O braço de recuperação por GRAFO do Assistente (plano 04-17, ASST-01, ASST-05; AD-10, D-35). Da Passagem citada na pergunta ("Mt 14:13-21") sobe-se,
// no banco, aos Estudos que a cobrem, às Citações das Afirmações com APROVAÇÃO VÁLIDA do Admin e aos parágrafos de Fonte `publicada` e `integral` que
// elas citam: o mesmo grafo que o Mapa mostra ao lado, agora também usado para recuperar. Nada inferido ou só revisado por IA entra.
//
// O módulo faz duas coisas: (1) acha as Passagens no texto da pergunta, com o interpretador de referências que o produto já tem (nunca inventa
// parser) e (2) chama `acervo.recuperar_por_grafo` (migração 0049, `security definer`, só o `jnf_assistente` a executa), que devolve só identificadores.
// Devolve `Candidato[]` do tipo `paragrafo`, prontos para `lerTextoDosCandidatos` (o texto sai depois, por junção como `jnf_assistente`, com a política de
// linha valendo de novo) e para a fusão do plano 04-20. É mais UMA lista de candidatos: se o braço ajuda ou não é medida do plano 04-28, não suposição.
//
// A pergunta é privada (PRIV-04, D-19): não vai a log, a erro nem ao banco. Ao banco vão só números (as chaves de versículo e o teto). Falha de banco vira
// `ErroDeRecuperacao`, com texto fixo e sem `cause`; o registro leva só o contexto, o código e a classe do erro. O interpretador de referências lança
// erro que cita o texto da referência: aqui toda exceção dele é engolida na hora, nunca registrada nem propagada.
//
// O que NÃO se reconhece, de propósito: capítulo sem versículo ("Mt 14"), livro de um capítulo só sem capítulo ("Jd 5"), "versículo 13 de Mateus 14" e
// referência por extenso ("capítulo catorze"). Sem capítulo e versículo escritos a Passagem seria larga demais e o braço devolveria o Estudo de tudo; o
// custo é perder essas perguntas neste braço, que é só um dos braços da fusão.

type Porta = <T>(fn: (tx: Tx) => Promise<T>) => Promise<T>;

/** No máximo três Passagens por pergunta: mais que isso é lista de leitura, não pergunta, e cada Passagem é uma consulta. */
export const MAX_PASSAGENS = 3;
/** Teto de candidatos devolvidos (o mesmo da função do banco). */
export const LIMITE_MAXIMO = 20;
/** Quanto do texto é lido: o banco não vê a pergunta, e a entrada pode ser hostil. */
const MAX_TEXTO = 4_000;
/** Teto de tentativas de interpretar: texto cheio de "1:1" não custa mais que isto. */
const MAX_TENTATIVAS = 40;
/** Quantos caracteres antes do número se olham para achar o nome do livro (o maior nome tem menos de 30). */
const ALCANCE_DO_NOME = 48;
/** Palavras do nome do livro: "Cantares de Salomão", "1 João". */
const MAX_PALAVRAS_DO_NOME = 4;

// Começo da Passagem: capítulo, separador (dois-pontos, ponto ou vírgula) e versículo. Número de mais de três algarismos não conta ("14:1300").
const RE_INICIO = /(\d{1,3})\s*([:.,])\s*(\d{1,3})(?!\d)/gu;
// Fim do intervalo, logo depois do começo: traço (hífen, meia-risca ou travessão) ou "a", "até", "ao" entre espaços; só o número do versículo (ou do capítulo).
const RE_FIM = /(?:\s*[-–—]\s*|\s+(?:a|até|ao)\s+)(\d{1,3})(?!\d)/iuy;
// Versículo do fim quando o fim atravessa capítulo ("4:11"): dois-pontos (com ou sem espaço) ou o MESMO separador do começo, colado ("Mt 3.13-4.11"). Com
// espaço, ponto e vírgula não separam capítulo de versículo, para "Mt 14.13-21, 22" não virar "até o capítulo 21".
const RE_FIM_VERSICULO: Record<string, RegExp> = {
  ":": /\s*:\s*(\d{1,3})(?!\d)/uy,
  ".": /(?:\s*:\s*|\.)(\d{1,3})(?!\d)/uy,
  ",": /(?:\s*:\s*|,)(\d{1,3})(?!\d)/uy,
};

/** Lê `re` (pegajosa) exatamente em `posicao`; nunca mexe no estado de quem chama. */
function lerEm(re: RegExp, texto: string, posicao: number): RegExpExecArray | null {
  re.lastIndex = posicao;
  return re.exec(texto);
}

/**
 * O número que acabou de ser lido como fim é, na verdade, o algarismo de um livro que COMEÇA a próxima referência ("Mt 5:1 a 2 Co 3:4")? Só é quando o que
 * vem depois é o nome de um livro com esse ordinal (1, 2 ou 3), seguido de capítulo e versículo que existem NESSE livro. "Jo 1:1-3 João apresenta o Verbo"
 * não é: depois de "3 João" não vem capítulo e versículo, então o 3 é o fim do intervalo. "Jo 1:1-3 João 3:16" também não: 3 João só tem um capítulo, então
 * o 3 é o fim e "João 3:16" é outra Passagem. Resta a ambiguidade real, "Jo 1:1-2 Jo 1:3" (2 João 1:3 existe), que fica com o livro, como a leitura mais literal.
 */
function ehNumeroDeLivro(texto: string, numero: string, depois: number): boolean {
  const seguinte = /^\s*(\p{L}[\p{L}.]*)\s*(\d{1,3})\s*[:.,]\s*(\d{1,3})(?!\d)/u.exec(
    texto.slice(depois, depois + 60),
  );
  if (seguinte === null) return false;
  const [, nome, capitulo, versiculo] = seguinte;
  try {
    return parsearItens(`${numero} ${nome} ${capitulo}:${versiculo}`).length === 1;
  } catch {
    return false;
  }
}

/** O nome do livro escrito logo antes do número: o sufixo mais longo (até quatro palavras) que a tabela de livros conhece. */
function nomeDoLivroAntes(antes: string): string | null {
  const palavras = antes
    .trimEnd()
    .split(/\s+/u)
    .filter((p) => p !== "")
    .map((p) => p.replace(/^[^\p{L}\p{N}]+/u, ""))
    .filter((p) => p !== "");
  for (let k = Math.min(MAX_PALAVRAS_DO_NOME, palavras.length); k >= 1; k--) {
    const candidato = palavras.slice(-k).join(" ");
    if (buscarLivro(candidato) !== undefined) return candidato;
  }
  return null;
}

/**
 * As Passagens escritas na pergunta, em ordem de aparição, sem repetir, no máximo três. Referência com livro, capítulo ou versículo fora do domínio é
 * ignorada; nunca lança.
 */
export function passagensDaPergunta(texto: unknown): Intervalo[] {
  if (typeof texto !== "string") return [];
  const lido = texto.slice(0, MAX_TEXTO);
  const achadas: Intervalo[] = [];
  let tentativas = 0;
  // Até onde o texto já foi lido como Passagem: o nome do livro da próxima não pode começar antes (o fim de um intervalo não é ordinal do livro seguinte).
  let lidoAte = 0;
  const inicios = new RegExp(RE_INICIO.source, RE_INICIO.flags);
  for (let m = inicios.exec(lido); m !== null; m = inicios.exec(lido)) {
    if (achadas.length >= MAX_PASSAGENS || tentativas >= MAX_TENTATIVAS) break;
    tentativas++;
    const [comeco, capitulo, separador, versiculo] = m;
    // O intervalo INTEIRO: o fim (traço, "a", "até" ou "ao") e, se atravessa capítulo, o versículo do fim. A leitura continua depois dele.
    let ate = m.index + comeco.length;
    let fim = "";
    const f = lerEm(RE_FIM, lido, ate);
    if (f?.[1] !== undefined && !ehNumeroDeLivro(lido, f[1], ate + f[0].length)) {
      ate += f[0].length;
      fim = `-${f[1]}`;
      const v = lerEm(RE_FIM_VERSICULO[separador as string] as RegExp, lido, ate);
      if (v?.[1] !== undefined) {
        ate += v[0].length;
        fim += `:${v[1]}`;
      }
    }
    inicios.lastIndex = ate;
    const comecoDoNome = Math.max(lidoAte, m.index - ALCANCE_DO_NOME);
    lidoAte = ate;
    try {
      const nome = nomeDoLivroAntes(lido.slice(comecoDoNome, m.index));
      if (nome === null) continue;
      const itens = parsearItens(`${nome} ${capitulo}:${versiculo}${fim}`);
      const intervalo = itens[0]?.intervalo;
      if (itens.length !== 1 || intervalo === undefined) continue;
      if (achadas.some((a) => a.inicio === intervalo.inicio && a.fim === intervalo.fim)) continue;
      achadas.push({ inicio: intervalo.inicio, fim: intervalo.fim });
    } catch {
      // Referência fora do domínio (livro, capítulo ou versículo que não existe): ignorada, sem registro.
    }
  }
  return achadas;
}

export type DepsDoGrafo = {
  /** A porta do papel `jnf_assistente`; os testes a trocam por uma sobre banco descartável ou por uma falsa. */
  porta: Porta;
  /** De 0 a 20; ausente vale 20. */
  limite?: number;
};

type LinhaDoGrafo = { paragrafo_id: string; fonte_id: string };

function limiteSeguro(limite: number | undefined): number {
  if (limite === undefined || !Number.isFinite(limite)) return LIMITE_MAXIMO;
  return Math.min(Math.max(Math.trunc(limite), 0), LIMITE_MAXIMO);
}

/**
 * Candidatos por grafo para a pergunta: um por parágrafo de Fonte que um Estudo aprovado liga a uma Passagem dela. Sem Passagem na pergunta, ou
 * sem Estudo aprovado, devolve vazio sem erro (sem Passagem, nem consulta o banco). Mais de uma Passagem: as listas entram intercaladas (o melhor de
 * cada Passagem primeiro), sem repetir parágrafo, até o limite.
 */
export async function recuperarPorGrafo(
  pergunta: string,
  deps: DepsDoGrafo = { porta: comAssistente },
): Promise<Candidato[]> {
  const limite = limiteSeguro(deps.limite);
  const passagens = passagensDaPergunta(pergunta);
  if (passagens.length === 0 || limite === 0) return [];
  let listas: LinhaDoGrafo[][];
  try {
    listas = await deps.porta(async (tx) => {
      const lidas: LinhaDoGrafo[][] = [];
      for (const p of passagens) {
        const r = await tx.execute<LinhaDoGrafo>(sql`
          select paragrafo_id, fonte_id::text as fonte_id
            from acervo.recuperar_por_grafo(${p.inicio}::integer, ${p.fim}::integer, ${limite}::integer)
           order by pos`);
        lidas.push(r.rows);
      }
      return lidas;
    });
  } catch (erro) {
    registrarErro("assistente-recuperar-grafo", erro);
    throw new ErroDeRecuperacao();
  }
  const saida: Candidato[] = [];
  const vistos = new Set<string>();
  const maior = Math.max(...listas.map((l) => l.length));
  for (let i = 0; i < maior && saida.length < limite; i++) {
    for (const lista of listas) {
      const linha = lista[i];
      if (linha === undefined || vistos.has(linha.paragrafo_id)) continue;
      vistos.add(linha.paragrafo_id);
      saida.push({
        tipo: "paragrafo",
        fonteId: linha.fonte_id,
        secaoId: null,
        paragrafoId: linha.paragrafo_id,
        itemId: null,
      });
      if (saida.length >= limite) break;
    }
  }
  return saida;
}

/** Fábrica sobre a porta do papel, no molde de `fabricarRecuperar`: os testes a montam sobre um pool de um banco descartável. */
export function fabricarRecuperarPorGrafo(porta: Porta) {
  return (pergunta: string, limite?: number): Promise<Candidato[]> =>
    recuperarPorGrafo(pergunta, limite === undefined ? { porta } : { porta, limite });
}
