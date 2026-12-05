// Sete motores do SP-10 (plano 04-28): cada um implementa `Motor` e devolve só `Recuperado[]` (id, slug, ref), sem
// resposta. Dependências por injeção: porta de embeddings, recuperação, glossário. Nada aqui lê o ambiente, toca a
// rede ou conhece chave. O `vetor-embaralhado` embrulha a porta com `embaralharConsultas` (plano 04-20).
//
// A porta real só entra no plano 04-41. Aqui o instrumento é provado com embeddings simulados.
//
// Falha de embeddings (correção pós-Codex p0428d): a porta que ERRA — ou responde sem o vetor prometido — não é
// "não achou nada": o braço fica INDETERMINADO para a pergunta e a MEDIÇÃO é invalidada lá no medidor. A falha é
// contada AQUI, por braço, no `falhasDeEmbeddings()`, no mesmo padrão de `distancias()`.

import { embaralharConsultas } from "../../src/modules/assistente/embeddings-embaralhados";
import { expandirConsulta, type Glossario } from "../../src/modules/assistente/expansao";
import { fundirRrf, K_PADRAO } from "../../src/modules/assistente/fusao";
import type { PortaDeEmbeddings } from "../../src/modules/assistente/porta-embeddings";
import type {
  Candidato,
  PedidoDeRecuperacao,
  TrechoRecuperado,
} from "../../src/modules/assistente/recuperacao";
import type { CandidatoVetorial } from "../../src/modules/assistente/recuperar-hibrida";
import { K_POR_BRACO } from "../../src/modules/assistente/recuperar-hibrida";
import { criarMotorLexical, type Motor, type Recuperado } from "./arnes";

export const NOMES_DOS_BRACOS = [
  "lexical",
  "lexical-expandido",
  "lexical-expandido-ingles",
  "vetor",
  "hibrido",
  "hibrido-grafo",
  "vetor-embaralhado",
] as const;

export type NomeDoBraco = (typeof NOMES_DOS_BRACOS)[number];

/**
 * Braços que chamam a porta de embeddings — uma chamada por pergunta em cada. O orçamento de uma execução do SP-10 é
 * `perguntas × este número`: é contra ele que o teto devolvido pela guarda (04-37a) é conferido ANTES de qualquer
 * chamada ao provedor. Braço novo que embuta consultas entra AQUI no mesmo commit, senão o teto conta chamadas a menos.
 */
export const NOMES_DOS_BRACOS_VETORIAIS = [
  "vetor",
  "hibrido",
  "hibrido-grafo",
  "vetor-embaralhado",
] as const satisfies readonly NomeDoBraco[];

/** Semente fixa do controle negativo; o relatório a registra. */
export const SEMENTE_DO_EMBARALHAMENTO = 20261203;

export type MotorDeRecall = Motor & {
  readonly nome: NomeDoBraco;
  distancias(): ReadonlyMap<string, number | null>;
  /**
   * Ids das perguntas cuja chamada de embeddings ERROU (porta devolveu erro, ou resposta sem o vetor prometido).
   * O braço não mediu nada para elas: é INDETERMINADO, e quem invalida a medição é o medidor — a indisponibilidade
   * do provedor nunca vira "recall baixo" (correção pós-Codex p0428d).
   */
  falhasDeEmbeddings(): ReadonlySet<string>;
};

export type DepsDosMotoresDeRecall = {
  recuperarLexical: (pedido: PedidoDeRecuperacao) => Promise<TrechoRecuperado[]>;
  recuperarVetor: (
    vetor: readonly number[],
    modelo: string,
    limite: number,
  ) => Promise<CandidatoVetorial[]>;
  recuperarGrafo?: (pergunta: string, limite?: number) => Promise<Candidato[]>;
  lerTrechos: (candidatos: readonly Candidato[]) => Promise<TrechoRecuperado[]>;
  lerRefs: (ids: readonly string[]) => Promise<ReadonlyMap<string, string>>;
  embutir: PortaDeEmbeddings;
  glossario?: Glossario | null;
  limite?: number;
  sementeDoEmbaralhamento?: number;
  consultasDoEmbaralhamento: readonly string[];
};

const LIMITE_PADRAO = 10;

const idDoTrecho = (t: TrechoRecuperado): string => `${t.tipo}:${t.paragrafoId}`;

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

async function paraRecuperados(
  trechos: readonly TrechoRecuperado[],
  lerRefs: DepsDosMotoresDeRecall["lerRefs"],
): Promise<Recuperado[]> {
  const refs = await lerRefs(
    trechos.filter((t) => t.tipo === "paragrafo").map((t) => t.paragrafoId),
  );
  return trechos.map((t) => ({
    paragrafoId: t.paragrafoId,
    fonteSlug: t.fonteSlug,
    ref: t.tipo === "paragrafo" ? (refs.get(t.paragrafoId) ?? null) : null,
  }));
}

function embrulharLexical(
  nome: NomeDoBraco,
  motor: Motor,
  distancias: Map<string, number | null>,
): MotorDeRecall {
  // braço LEXICAL não embute: nenhuma falha de embeddings a registrar (o Set fica vazio para sempre)
  const semFalhas = new Set<string>();
  return {
    ...motor,
    nome,
    distancias: () => distancias,
    falhasDeEmbeddings: () => semFalhas,
    async rodar(pedido) {
      distancias.set(pedido.id, null);
      return motor.rodar(pedido);
    },
  };
}

async function braçoVetor(
  pergunta: string,
  embutir: PortaDeEmbeddings,
  deps: DepsDosMotoresDeRecall,
  limite: number,
): Promise<{
  trechos: TrechoRecuperado[];
  melhorDistancia: number | null;
  embutiuFalhou: boolean;
}> {
  const sinal = new AbortController().signal;
  const embutido = await embutir.embutir([pergunta], sinal);
  // porta que ERROU, ou respondeu sem o vetor que o contrato promete (um por texto): falha de embeddings — não
  // "não achou nada". Devolver vazio em silêncio aqui fazia o braço virar recall zero e o controle passar (p0428d).
  if (!embutido.ok) return { trechos: [], melhorDistancia: null, embutiuFalhou: true };
  const vetor = embutido.valor.vetores[0];
  if (vetor === undefined) return { trechos: [], melhorDistancia: null, embutiuFalhou: true };
  const achados = await deps.recuperarVetor(vetor, embutir.modelo, limite);
  const trechos = await deps.lerTrechos(achados.map((a) => a.candidato));
  return {
    trechos,
    melhorDistancia: achados[0] !== undefined ? achados[0].distancia : null,
    embutiuFalhou: false,
  };
}

async function fundir(
  lexical: TrechoRecuperado[],
  vetor: CandidatoVetorial[],
  grafo: Candidato[],
  deps: DepsDosMotoresDeRecall,
  limite: number,
): Promise<TrechoRecuperado[]> {
  const doLexical = new Map(lexical.map((t) => [idDoTrecho(t), t] as const));
  const fora = new Map<string, Candidato>();
  for (const { candidato } of vetor) fora.set(idDoCandidato(candidato), candidato);
  for (const c of grafo) if (!fora.has(idDoCandidato(c))) fora.set(idDoCandidato(c), c);
  const fundidos = fundirRrf(
    [
      lexical.map(idDoTrecho),
      vetor.map(({ candidato }) => idDoCandidato(candidato)),
      grafo.map(idDoCandidato),
    ],
    K_PADRAO,
    limite,
  );
  const aLer: Candidato[] = [];
  for (const id of fundidos) {
    if (doLexical.get(id) === undefined) {
      const c = fora.get(id);
      if (c !== undefined) aLer.push(c);
    }
  }
  const lidos = aLer.length > 0 ? await deps.lerTrechos(aLer) : [];
  const lidosPorId = new Map(lidos.map((t) => [idDoTrecho(t), t] as const));
  const trechos: TrechoRecuperado[] = [];
  const alvos = new Set<string>();
  for (const id of fundidos) {
    const trecho = doLexical.get(id) ?? lidosPorId.get(id);
    if (trecho === undefined) continue;
    const alvo = idDoTrecho(trecho);
    if (alvos.has(alvo)) continue;
    alvos.add(alvo);
    trechos.push({ ...trecho, n: trechos.length + 1 });
  }
  return trechos;
}

function criarMotorVetorial(
  nome: NomeDoBraco,
  deps: DepsDosMotoresDeRecall,
  embutir: PortaDeEmbeddings,
  limite: number,
): MotorDeRecall {
  const distancias = new Map<string, number | null>();
  const falhas = new Set<string>();
  return {
    nome,
    tipo: "lexical",
    modelo: null,
    versaoInstrucoes: null,
    expansao: "desligada",
    limite,
    distancias: () => distancias,
    falhasDeEmbeddings: () => falhas,
    async rodar({ id, texto }) {
      const r = await braçoVetor(texto, embutir, deps, Math.max(limite, K_POR_BRACO));
      if (r.embutiuFalhou) falhas.add(id);
      distancias.set(id, r.melhorDistancia);
      return { recuperados: await paraRecuperados(r.trechos.slice(0, limite), deps.lerRefs) };
    },
  };
}

function criarMotorHibrido(
  nome: "hibrido" | "hibrido-grafo",
  deps: DepsDosMotoresDeRecall,
  limite: number,
  comGrafo: boolean,
  a5: boolean,
): MotorDeRecall {
  const distancias = new Map<string, number | null>();
  const falhas = new Set<string>();
  return {
    nome,
    tipo: "lexical",
    modelo: null,
    versaoInstrucoes: null,
    expansao: "ligada",
    limite,
    distancias: () => distancias,
    falhasDeEmbeddings: () => falhas,
    async rodar({ id, texto }) {
      const { consultaPt, consultaEn } = expandirConsulta(
        texto,
        deps.glossario,
        a5 ? { preservarTermosIngleses: true } : undefined,
      );
      const k = Math.max(limite, K_POR_BRACO);
      const lexical = await deps.recuperarLexical({ consultaPt, consultaEn, limite: k });
      const sinal = new AbortController().signal;
      const embutido = await deps.embutir.embutir([texto], sinal);
      let vetoriais: CandidatoVetorial[] = [];
      let melhorDistancia: number | null = null;
      if (embutido.ok && embutido.valor.vetores[0] !== undefined) {
        vetoriais = await deps.recuperarVetor(embutido.valor.vetores[0], deps.embutir.modelo, k);
        melhorDistancia = vetoriais[0] !== undefined ? vetoriais[0].distancia : null;
      } else {
        // a porta ERROU (ou respondeu sem o vetor prometido): o lado vetorial do híbrido é INDETERMINADO — o braço
        // segue devolvendo o lado lexical, mas a falha é registrada e a MEDIÇÃO será invalidada (p0428d)
        falhas.add(id);
      }
      const grafo =
        comGrafo && deps.recuperarGrafo !== undefined ? await deps.recuperarGrafo(texto, k) : [];
      const trechos = await fundir(lexical, vetoriais, grafo, deps, limite);
      distancias.set(id, melhorDistancia);
      return { recuperados: await paraRecuperados(trechos, deps.lerRefs) };
    },
  };
}

/**
 * As sete fábricas. `consultasDoEmbaralhamento` é a lista de textos do grupo ABERTO (a permutação sem ponto
 * fixo); a metade reservada nunca entra aqui.
 */
export function criarMotoresDeRecall(
  deps: DepsDosMotoresDeRecall,
): Record<NomeDoBraco, MotorDeRecall> {
  const limite = deps.limite ?? LIMITE_PADRAO;
  const semente = deps.sementeDoEmbaralhamento ?? SEMENTE_DO_EMBARALHAMENTO;
  const lexicalVazio = new Map<string, number | null>();
  const expandidoVazio = new Map<string, number | null>();
  const a5Vazio = new Map<string, number | null>();
  // os três braços lexicais não embutem: nenhuma falha de embeddings a registrar
  const a5SemFalhas = new Set<string>();

  const lexical = embrulharLexical(
    "lexical",
    criarMotorLexical({
      recuperar: deps.recuperarLexical,
      lerRefs: deps.lerRefs,
      expansao: "desligada",
      limite,
    }),
    lexicalVazio,
  );

  const expandido = embrulharLexical(
    "lexical-expandido",
    criarMotorLexical({
      recuperar: deps.recuperarLexical,
      lerRefs: deps.lerRefs,
      expansao: "ligada",
      glossario: deps.glossario ?? new Map(),
      limite,
    }),
    expandidoVazio,
  );

  const a5: MotorDeRecall = {
    nome: "lexical-expandido-ingles",
    tipo: "lexical",
    modelo: null,
    versaoInstrucoes: null,
    expansao: "ligada",
    limite,
    distancias: () => a5Vazio,
    falhasDeEmbeddings: () => a5SemFalhas,
    async rodar({ id, texto }) {
      a5Vazio.set(id, null);
      const { consultaPt, consultaEn } = expandirConsulta(texto, deps.glossario, {
        preservarTermosIngleses: true,
      });
      const trechos = await deps.recuperarLexical({ consultaPt, consultaEn, limite });
      return { recuperados: await paraRecuperados(trechos, deps.lerRefs) };
    },
  };

  const vetor = criarMotorVetorial("vetor", deps, deps.embutir, limite);
  const embaralhado = criarMotorVetorial(
    "vetor-embaralhado",
    deps,
    embaralharConsultas(deps.embutir, deps.consultasDoEmbaralhamento, semente),
    limite,
  );
  const hibrido = criarMotorHibrido("hibrido", deps, limite, false, false);
  const hibridoGrafo = criarMotorHibrido("hibrido-grafo", deps, limite, true, false);

  return {
    lexical,
    "lexical-expandido": expandido,
    "lexical-expandido-ingles": a5,
    vetor,
    hibrido,
    "hibrido-grafo": hibridoGrafo,
    "vetor-embaralhado": embaralhado,
  };
}
