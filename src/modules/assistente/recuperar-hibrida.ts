import { sql } from "drizzle-orm";
import type { Tx } from "@/db/com-assistente";
import { registrarErro } from "@/lib/registro";
import { fundirRrf } from "./fusao";
import type { PortaDeEmbeddings } from "./porta-embeddings";
import {
  type Candidato,
  ErroDeRecuperacao,
  lerTextoDosCandidatos,
  type PedidoDeRecuperacao,
  type TrechoRecuperado,
} from "./recuperacao";

// Recuperação HÍBRIDA do Assistente (plano 04-20, ASST-01, ASST-04; D-35, D-37): junta o braço LEXICAL (0045, já
// existente), o VETORIAL (função 0047, com o vetor da pergunta embutido pela porta de embeddings) e, quando ligado por
// parâmetro, o do GRAFO (plano 04-17), fundidos por Reciprocal Rank Fusion (`fusao.ts`) — sem peso ad hoc, sem
// calibração de escala entre `ts_rank` e cosseno. Módulo novo, AINDA FORA do pipeline: a composição com credencial e
// ambiente é do plano 04-26a; nada aqui lê o ambiente ou conhece chave.
//
// Os identificadores de TODOS os braços vêm de funções `security definer` que filtram a visibilidade por DENTRO
// (0045 e 0047, provadas nos planos 04-15 e 03-61) ou do módulo do grafo (04-17); o TEXTO sai sempre por JUNÇÃO como
// `jnf_assistente`, por `lerTextoDosCandidatos`, com a política de linha valendo de novo: a fusão só reordena quem o
// banco já deixou ver, e um candidato que a política esconde some do resultado (defesa em profundidade, T-04-53).
//
// A pergunta é privada (PRIV-04, D-19): não vai a log, a erro nem a URL. Ao banco vão o vetor (em literal), o modelo,
// o limite e as consultas lexical já tratadas pelo braço lexical. Falha de banco vira `ErroDeRecuperacao`, com texto
// fixo e sem `cause`; o registro leva só o contexto, o código e a classe do erro.
//
// DEGRADAÇÃO DECLARADA (T-04-54): o braço vetorial nunca derruba a recuperação. Porta de embeddings que falha, banco
// sem nenhum vetor ou função fora do ar (extensão ausente) devolvem só o lexical com `vetorIndisponivel` verdadeiro,
// sem lançar — a resposta degrada para o braço que não depende de provedor nenhum. O LEXICAL é o braço de base: sem
// ele não há para onde degradar, então a falha dele é `ErroDeRecuperacao`. Os braços vetor e grafo têm o erro tratado
// dentro de si: nenhum derruba os outros.

type Porta = <T>(fn: (tx: Tx) => Promise<T>) => Promise<T>;

export type Braco = "lexical" | "vetor" | "grafo";

export type BracosDeRecuperacao = { lexical: boolean; vetor: boolean; grafo: boolean };

// Valores PROPOSTOS (pesquisa 04, Seção B, suposição A13): lexical e vetor ligados, grafo desligado (só entra depois
// da medição), K de 20 por braço, top 8 e k 60. Calibrados no SP-10 (plano 04-41), que pode mudá-los.
export const BRACOS_PADRAO: BracosDeRecuperacao = { lexical: true, vetor: true, grafo: false };
export const K_POR_BRACO = 20;
export const TOP_DA_FUSAO = 8;
export const K_DO_RRF = 60;

/** Quanto da pergunta se lê: o banco não a vê e a entrada pode ser hostil (o mesmo teto do braço do grafo). */
const MAX_PERGUNTA = 4_000;

function limpar(texto: unknown): string {
  if (typeof texto !== "string") return "";
  return texto.replaceAll("\u0000", "").trim().slice(0, MAX_PERGUNTA);
}

/** Candidato do braço vetorial com a distância de cosseno que o banco devolveu (menor é mais perto). */
export type CandidatoVetorial = { candidato: Candidato; distancia: number };

export type RecuperacaoHibrida = {
  /** Até `TOP_DA_FUSAO` trechos, renumerados de 1 em diante, sem repetir alvo. */
  trechos: TrechoRecuperado[];
  /**
   * A menor distância vetorial do pedido (a do TOPO, para o limiar de recusa do plano 04-26b): o banco devolve por
   * distância crescente, então é a do primeiro. `null` quando o braço vetorial não respondeu.
   */
  melhorDistancia: number | null;
  /** Os braços que responderam (devolveram pelo menos um candidato). */
  bracosUsados: Braco[];
  /** True quando o braço vetorial foi LIGADO e não respondeu: porta falhou, banco sem vetores ou função fora do ar. */
  vetorIndisponivel: boolean;
};

export type PedidoDeRecuperacaoHibrida = {
  /** A pergunta do Estudante: embutida no braço vetorial e lida pelo do grafo. Privada (PRIV-04, D-19). */
  pergunta: string;
  /** As consultas do braço lexical, como `expandirConsulta` as produz (a expansão é de quem chama). */
  consultaPt: string;
  consultaEn: string;
  /** Cancelamento do pedido de embeddings; ausente segue sem abortar. */
  sinal?: AbortSignal;
};

export type DepsDaRecuperacaoHibrida = {
  /** A porta de embeddings: embute a pergunta em UMA chamada por pedido. */
  embutir: PortaDeEmbeddings;
  /** O braço lexical, já montado (`fabricarRecuperar`). */
  recuperarLexical: (pedido: PedidoDeRecuperacao) => Promise<TrechoRecuperado[]>;
  /** O braço vetorial de banco (`fabricarRecuperarVetor`). */
  recuperarVetor: (vetor: readonly number[], modelo: string, limite: number) => Promise<CandidatoVetorial[]>;
  /** O braço do grafo (plano 04-17), quando ligado. */
  recuperarGrafo?: (pergunta: string, limite?: number) => Promise<Candidato[]>;
  /** A porta do papel `jnf_assistente`, para ler o texto dos candidatos que só os braços novos acharam. */
  porta: Porta;
  /** Sobreposição de `BRACOS_PADRAO`; ausente vale `BRACOS_PADRAO`. */
  bracos?: BracosDeRecuperacao;
};

type LinhaDoVetor = { paragrafo_id: string; fonte_id: string; distancia: number };

/**
 * O braço vetorial de banco: chama `acervo.recuperar_vetor` (migração 0047, `security definer`, que filtra a
 * visibilidade por dentro e devolve só identificadores e distância) com o vetor em LITERAL de `halfvec` e o modelo
 * configurado. Devolve candidatos com a distância, NA ORDEM do banco (distância crescente). Erro de banco sobe para
 * quem chamou: o braço vetorial da híbrida o trata (degrada sem lançar).
 */
export function fabricarRecuperarVetor(porta: Porta) {
  return async function recuperarVetor(
    vetor: readonly number[],
    modelo: string,
    limite: number,
  ): Promise<CandidatoVetorial[]> {
    if (vetor.length === 0) return [];
    const literal = `[${vetor.join(",")}]`;
    const linhas = await porta(async (tx) => {
      const r = await tx.execute<LinhaDoVetor>(sql`
        select paragrafo_id, fonte_id::text as fonte_id, distancia
          from acervo.recuperar_vetor(${literal}::halfvec, ${modelo}, ${limite}::integer)
         order by pos`);
      return r.rows;
    });
    return linhas.map((l) => ({
      candidato: {
        tipo: "paragrafo",
        fonteId: l.fonte_id,
        secaoId: null,
        paragrafoId: l.paragrafo_id,
        itemId: null,
      },
      distancia: l.distancia,
    }));
  };
}

/** O identificador de fusão do trecho lido: tipo e alvo (parágrafo, ficha ou item) — injetivo por alvo. */
const idDoTrecho = (t: TrechoRecuperado): string => `${t.tipo}:${t.paragrafoId}`;

/** O identificador de fusão do candidato: `paragrafo:X`, `ficha:F`, `ficha-item:I`, `secao:S` — o mesmo alvo, o mesmo id. */
function idDoCandidato(c: Candidato): string {
  const alvo =
    c.tipo === "ficha"
      ? c.fonteId
      : c.tipo === "ficha-item"
        ? (c.itemId ?? c.fonteId)
        : c.tipo === "secao"
          ? (c.secaoId ?? c.fonteId)
          : (c.paragrafoId ?? c.fonteId);
  return `${c.tipo}:${alvo}`;
}

/**
 * A recuperação híbrida. Os braços lexical, vetor e grafo rodam em PARALELO, cada um com o seu erro tratado dentro de
 * si: a falha do vetor (porta, banco sem vetor, função fora do ar) e a do grafo degradam sem derrubar ninguém; a do
 * lexical (braço de base) é `ErroDeRecuperacao`. A fusão (`fundirRrf`) corre sobre os identificadores; o trecho lido
 * do lexical é reaproveitado e o dos candidatos só dos braços novos sai por `lerTextoDosCandidatos` (junção como
 * `jnf_assistente`); o que a política de linha esconde some. A numeração final é de 1 em diante.
 */
export function fabricarRecuperarHibrida(deps: DepsDaRecuperacaoHibrida) {
  const bracos: BracosDeRecuperacao = { ...BRACOS_PADRAO, ...deps.bracos };
  return async function recuperarHibrida(
    pedido: PedidoDeRecuperacaoHibrida,
  ): Promise<RecuperacaoHibrida> {
    const pergunta = limpar(pedido.pergunta);
    const sinal = pedido.sinal ?? new AbortController().signal;

    // ── braço lexical (base): falha dele é a falha da recuperação ─────────────────────────────────────────────
    const lexicalPromise = (async (): Promise<TrechoRecuperado[]> => {
      if (!bracos.lexical) return [];
      try {
        return await deps.recuperarLexical({
          consultaPt: pedido.consultaPt,
          consultaEn: pedido.consultaEn,
          limite: K_POR_BRACO,
        });
      } catch (erro) {
        // a fábrica lexical já registrou e já embrulhou em ErroDeRecuperacao; erro crú é embrulhado aqui
        if (erro instanceof ErroDeRecuperacao) throw erro;
        registrarErro("assistente-recuperar-hibrido", erro);
        throw new ErroDeRecuperacao();
      }
    })();

    // ── braço vetorial: embute a pergunta (UMA chamada) e busca os vizinhos; nunca derruba ninguém ─────────────
    const vetorPromise = (async (): Promise<{ achados: CandidatoVetorial[]; indisponivel: boolean }> => {
      if (!bracos.vetor) return { achados: [], indisponivel: false };
      const embutido = await deps.embutir.embutir([pergunta], sinal);
      if (!embutido.ok) return { achados: [], indisponivel: true };
      const vetor = embutido.valor.vetores[0];
      if (vetor === undefined) return { achados: [], indisponivel: true };
      try {
        const achados = await deps.recuperarVetor(vetor, deps.embutir.modelo, K_POR_BRACO);
        // banco sem NENHUM vetor para o modelo também é indisponibilidade declarada
        return { achados, indisponivel: achados.length === 0 };
      } catch (erro) {
        // função fora do ar (extensão ausente), dimensão errada, banco fora: degrada sem lançar
        registrarErro("assistente-recuperar-hibrido-vetor", erro);
        return { achados: [], indisponivel: true };
      }
    })();

    // ── braço do grafo: só quando ligado; o erro dele degrada em silêncio (o braço é opcional por desenho) ─────
    const grafoPromise = (async (): Promise<Candidato[]> => {
      if (!bracos.grafo || deps.recuperarGrafo === undefined) return [];
      try {
        return await deps.recuperarGrafo(pergunta, K_POR_BRACO);
      } catch (erro) {
        if (erro instanceof ErroDeRecuperacao) return []; // já registrado pelo braço (grafo.ts)
        registrarErro("assistente-recuperar-hibrido-grafo", erro);
        return [];
      }
    })();

    const [lexical, vetor, grafo] = await Promise.all([lexicalPromise, vetorPromise, grafoPromise]);

    // ── fusão sobre os identificadores: parágrafo achado por braços diferentes soma e sobe ─────────────────────
    const doLexical = new Map(lexical.map((t) => [idDoTrecho(t), t] as const));
    const foraDoLexical = new Map<string, Candidato>();
    for (const { candidato } of vetor.achados) foraDoLexical.set(idDoCandidato(candidato), candidato);
    for (const c of grafo) {
      if (!foraDoLexical.has(idDoCandidato(c))) foraDoLexical.set(idDoCandidato(c), c);
    }
    const fundidos = fundirRrf(
      [
        lexical.map(idDoTrecho),
        vetor.achados.map(({ candidato }) => idDoCandidato(candidato)),
        grafo.map(idDoCandidato),
      ],
      K_DO_RRF,
      TOP_DA_FUSAO,
    );

    // ── o texto: o do lexical já veio lido; o dos candidatos só dos braços novos sai por junção ────────────────
    const aLer: Candidato[] = [];
    const vagas: { id: string; trecho: TrechoRecuperado | undefined }[] = [];
    for (const id of fundidos) {
      const trecho = doLexical.get(id);
      vagas.push({ id, trecho });
      if (trecho === undefined) {
        const candidato = foraDoLexical.get(id);
        if (candidato !== undefined) aLer.push(candidato);
      }
    }
    let lidos: TrechoRecuperado[] = [];
    if (aLer.length > 0) {
      try {
        lidos = await deps.porta((tx) => lerTextoDosCandidatos(tx, aLer));
      } catch (erro) {
        registrarErro("assistente-recuperar-hibrido", erro);
        throw new ErroDeRecuperacao();
      }
    }
    const lidosPorId = new Map(lidos.map((t) => [idDoTrecho(t), t] as const));
    const trechos: TrechoRecuperado[] = [];
    for (const vaga of vagas) {
      const trecho = vaga.trecho ?? lidosPorId.get(vaga.id);
      // candidato que a política de linha esconde não vira trecho (defesa em profundidade, T-04-53)
      if (trecho === undefined) continue;
      trechos.push({ ...trecho, n: trechos.length + 1 });
    }

    const bracosUsados: Braco[] = [];
    if (bracos.lexical && lexical.length > 0) bracosUsados.push("lexical");
    if (bracos.vetor && vetor.achados.length > 0) bracosUsados.push("vetor");
    if (bracos.grafo && grafo.length > 0) bracosUsados.push("grafo");

    return {
      trechos,
      melhorDistancia: vetor.achados.length > 0 ? (vetor.achados[0] as CandidatoVetorial).distancia : null,
      bracosUsados,
      vetorIndisponivel: bracos.vetor && vetor.indisponivel,
    };
  };
}
