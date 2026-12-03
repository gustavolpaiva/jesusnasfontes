// Passo de carga que gera os vetores do Acervo (plano 04-19, ASST-04, AD-04, T-04-49 a T-04-51).
// Escreve só em `acervo.assistente_vetor` como `jnf_carga`. Idempotente por (paragrafo_id, modelo) e
// `texto_sha256`. Lotes de no máximo 32, cada um numa transação: falha no meio nunca deixa vetor pela
// metade. Retomável: a próxima execução continua de onde o teto ou o provedor parou.
//
// Limitação (D-26): o consumo NÃO entra no livro de cota — o papel de carga não tem privilégio nele.
// Por isso o teto por execução (padrão 3.000 neurons, cerca de 30% do dia grátis) e a execução fora
// do horário de perguntas. A chave do provedor entra só por NOME no ambiente do processo; este
// arquivo nunca imprime valor de chave, URL de conexão nem texto de parágrafo.

import { createHash } from "node:crypto";
import type pg from "pg";
import { sanitizarErroDeBanco } from "../../src/db/erro-banco";
import { neuronsDe } from "../../src/modules/assistente/neurons";
import {
  DIMENSAO_DO_BGE_M3,
  entradaEstimada,
  MAXIMO_DE_TEXTOS_POR_LOTE,
  type PortaDeEmbeddings,
} from "../../src/modules/assistente/porta-embeddings";

export const TETO_DE_NEURONS_PADRAO = 3_000;
export const TETO_DE_NEURONS_MAXIMO = 10_000;
export const TAMANHO_DO_LOTE_PADRAO = 32;
export const CHAVE_DA_TRAVA = "jnf-carga-assistente-vetor";
/** bge-m3 recusa texto acima de 8.192 tokens; o passo PULA (não trunca) e conta em `pulados`. */
export const LIMITE_DE_TOKENS_DO_MODELO = 8_192;

export type ParouPor = "completo" | "teto" | "provedor";

export type ResultadoDaVetorizacao = {
  considerados: number;
  gravados: number;
  pulados: number;
  neuronsUsados: number;
  restantes: number;
  parouPor: ParouPor;
};

export type OpcoesDeVetorizar = {
  porta: PortaDeEmbeddings;
  modelo: string;
  abrirBanco: () => Promise<pg.Client>;
  tetoDeNeurons?: number;
  tamanhoDoLote?: number;
  estimarNeurons?: (modelo: string, tokensDeEntrada: number) => number;
};

type Elegivel = { id: string; texto: string; fonte_id: string };

const shaDoTexto = (texto: string): string =>
  createHash("sha256").update(texto, "utf8").digest("hex");

function literalDeHalfvec(vetor: readonly number[]): string | null {
  if (vetor.length !== DIMENSAO_DO_BGE_M3) return null;
  let soma = 0;
  const partes: string[] = [];
  for (const x of vetor) {
    if (typeof x !== "number" || !Number.isFinite(x)) return null;
    soma += x * x;
    partes.push(Object.is(x, -0) ? "0" : String(x));
  }
  if (!(soma > 0) || !Number.isFinite(soma)) return null;
  return `[${partes.join(",")}]`;
}

function neuronsDoLote(
  uso: { entrada: number | null; origem: "provedor" | "estimado" },
  textos: readonly string[],
  modelo: string,
  estimar: (modelo: string, tokensDeEntrada: number) => number,
): number {
  const tokens =
    uso.origem === "provedor" && uso.entrada !== null ? uso.entrada : entradaEstimada(textos);
  return estimar(modelo, tokens);
}

async function selecionarElegiveis(cliente: pg.Client, modelo: string): Promise<Elegivel[]> {
  const r = await cliente.query<{
    id: string;
    texto: string;
    fonte_id: string;
    sha_gravado: string | null;
  }>(
    `select p.id, p.texto, f.id::text as fonte_id, v.texto_sha256 as sha_gravado
       from acervo.fonte_paragrafo p
       join acervo.fonte_secao s on s.id = p.secao_id
       join acervo.fonte f on f.id = s.fonte_id
       left join acervo.assistente_vetor v
         on v.paragrafo_id = p.id and v.modelo = $1
      where f.publicada and f.tipo_texto = 'integral'
      order by p.id`,
    [modelo],
  );
  const saida: Elegivel[] = [];
  for (const linha of r.rows) {
    if (linha.sha_gravado !== shaDoTexto(linha.texto)) {
      saida.push({ id: linha.id, texto: linha.texto, fonte_id: linha.fonte_id });
    }
  }
  return saida;
}

async function gravarLote(
  cliente: pg.Client,
  modelo: string,
  itens: readonly Elegivel[],
  vetores: readonly number[][],
): Promise<boolean> {
  if (itens.length !== vetores.length) return false;
  const literais: string[] = [];
  for (const vetor of vetores) {
    const literal = literalDeHalfvec(vetor);
    if (literal === null) return false;
    literais.push(literal);
  }
  await cliente.query("begin");
  try {
    await cliente.query("set local lock_timeout = '120s'");
    await cliente.query("select pg_advisory_xact_lock(hashtext($1))", [CHAVE_DA_TRAVA]);
    await cliente.query("set local lock_timeout = 0");
    for (const [i, item] of itens.entries()) {
      await cliente.query(
        `insert into acervo.assistente_vetor
           (paragrafo_id, fonte_id, modelo, dim, texto_sha256, v)
         values ($1, $2::uuid, $3, $4, $5, $6::public.halfvec)
         on conflict (paragrafo_id, modelo) do update
           set fonte_id = excluded.fonte_id,
               dim = excluded.dim,
               texto_sha256 = excluded.texto_sha256,
               v = excluded.v,
               atualizado_em = now()
         where acervo.assistente_vetor.texto_sha256 is distinct from excluded.texto_sha256`,
        [item.id, item.fonte_id, modelo, DIMENSAO_DO_BGE_M3, shaDoTexto(item.texto), literais[i]],
      );
    }
    await cliente.query("commit");
    return true;
  } catch (erro) {
    await cliente.query("rollback").catch(() => {});
    throw sanitizarErroDeBanco(erro);
  }
}

export async function vetorizarAcervo(opcoes: OpcoesDeVetorizar): Promise<ResultadoDaVetorizacao> {
  const teto = opcoes.tetoDeNeurons ?? TETO_DE_NEURONS_PADRAO;
  const tamanhoDoLote = Math.min(
    MAXIMO_DE_TEXTOS_POR_LOTE,
    Math.max(1, opcoes.tamanhoDoLote ?? TAMANHO_DO_LOTE_PADRAO),
  );
  const estimar = opcoes.estimarNeurons ?? ((modelo, tokens) => neuronsDe(modelo, tokens, 0));
  const cliente = await opcoes.abrirBanco();
  let gravados = 0;
  let pulados = 0;
  let neuronsUsados = 0;
  let parouPor: ParouPor = "completo";
  let considerados = 0;
  try {
    const elegiveis = await selecionarElegiveis(cliente, opcoes.modelo);
    considerados = elegiveis.length;
    const fila: Elegivel[] = [];
    for (const item of elegiveis) {
      if (entradaEstimada([item.texto]) > LIMITE_DE_TOKENS_DO_MODELO) pulados += 1;
      else fila.push(item);
    }
    const sinal = new AbortController().signal;
    for (let i = 0; i < fila.length; i += tamanhoDoLote) {
      if (neuronsUsados >= teto) {
        parouPor = "teto";
        break;
      }
      const lote = fila.slice(i, i + tamanhoDoLote);
      const embutido = await opcoes.porta.embutir(
        lote.map((item) => item.texto),
        sinal,
      );
      if (!embutido.ok) {
        parouPor = "provedor";
        break;
      }
      const gravou = await gravarLote(cliente, opcoes.modelo, lote, embutido.valor.vetores);
      if (!gravou) {
        parouPor = "provedor";
        break;
      }
      gravados += lote.length;
      neuronsUsados += neuronsDoLote(
        embutido.valor.uso,
        lote.map((item) => item.texto),
        opcoes.modelo,
        estimar,
      );
      if (neuronsUsados >= teto && i + tamanhoDoLote < fila.length) {
        parouPor = "teto";
        break;
      }
    }
    return {
      considerados,
      gravados,
      pulados,
      neuronsUsados,
      restantes: considerados - gravados - pulados,
      parouPor,
    };
  } finally {
    await cliente.end().catch(() => {});
  }
}
