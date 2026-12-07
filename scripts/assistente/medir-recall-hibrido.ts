// Medição híbrida do SP-10 (plano 04-28): recall@5 e @10 por braço sobre as perguntas COM resposta da metade ABERTA,
// intervalo de Wilson 95%, calibração do limiar só nessa metade, controle negativo `vetor-embaralhado`. A metade
// reservada é recusada. A regra de decisão (`sp10-decisao.md`) tem de estar commitada e limpa, como o arnês faz com
// os critérios. Nenhum texto de pergunta na saída; JSON de contagens fora do produto.
//
// Códigos: 0 mediu · 1 falha · 2 recusa (grupo, decisão, amostra, integridade, controle negativo, embeddings, calibração).
// A porta real e o gabarito real só entram no plano 04-41; este arquivo é o instrumento.
//
// Orçamento (correção pós-Codex p0428b): todo limite devolvido pela guarda (04-37a) é aplicado ANTES de criar os
// motores e de qualquer chamada ao provedor. A amostra aberta é cortada em `maxPerguntas` e o número total de
// chamadas previsto (perguntas × braços vetoriais) é conferido contra o teto; excedeu = aborta com saída diferente
// de zero, sem chamar provedor — erro de configuração nunca vira "medi zero".
//
// Falha de embeddings (correção pós-Codex p0428d): a porta que ERRA em qualquer braço vetorial ou híbrido INVALIDA
// a medição — o braço afetado é marcado INDETERMINADO no relatório (nunca zero, nunca "recall baixo"), a execução
// sai com código diferente de zero e a decisão SP-10 não é emitida. A conferência vem ANTES do controle negativo:
// um braço indisponível "perde" para o lexical por não ter rodado, e o controle passaria em silêncio, comparando
// indisponibilidade como se fosse qualidade.
//
// Denominador da calibração (correção pós-Codex p0428e): o limiar é calibrado sobre a amostra COMPLETA de perguntas
// com resposta esperada — ausência (sem candidato, sem distância, embedding falho) conta como NÃO mantida e NUNCA
// sai do denominador. Se as ausências impedem atingir a fração exigida, a calibração é RECUSADA (INDETERMINADO,
// código 2, sem decisão SP-10): com 10 perguntas, 1 com distância e 9 sem candidato, a fração 0.9 era declarada
// "1/1 mantida" cobrindo 1/10 da amostra — nunca mais.

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { parse as lerYaml, stringify as yamlStringify } from "yaml";
import { z } from "zod";
import {
  CATEGORIAS,
  CRITERIOS_PADRAO,
  carregarPerguntas,
  type Execucao,
  executar,
  fabricarLerRefs,
  GLOSSARIO_PADRAO,
  RAIZ_DO_PRODUTO,
  saidaDentroDoProduto,
  verificarCriterios,
} from "./arnes";
import { interpretarGlossarioYaml } from "./glossario-esquema";
import { exigirAutorizacaoDeSpike, MAX_PERGUNTAS_POR_EXECUCAO } from "./guarda-do-token";
import { KS } from "./medir-recall";
import {
  criarMotoresDeRecall,
  type MotorDeRecall,
  NOMES_DOS_BRACOS,
  NOMES_DOS_BRACOS_VETORIAIS,
  type NomeDoBraco,
  SEMENTE_DO_EMBARALHAMENTO,
} from "./motores-de-recall";

export const DECISAO_PADRAO = path.resolve(
  RAIZ_DO_PRODUTO,
  "..",
  ".planning",
  "phases",
  "04-assistente",
  "medicoes",
  "sp10-decisao.md",
);

const Z95 = 1.959964;

/** Intervalo de Wilson de 95% para `acertos` em `n`. `n < 1` lança: nunca vira "medi zero". */
export function wilson95(acertos: number, n: number): { inferior: number; superior: number } {
  if (!Number.isInteger(n) || n < 1) throw new Error("wilson95: n deve ser inteiro e ao menos 1");
  if (!Number.isInteger(acertos) || acertos < 0 || acertos > n)
    throw new Error("wilson95: acertos fora de 0..n");
  const p = acertos / n;
  const z2 = Z95 * Z95;
  const denominador = 1 + z2 / n;
  const centro = (p + z2 / (2 * n)) / denominador;
  const meia = (Z95 * Math.sqrt((p * (1 - p)) / n + z2 / (4 * n * n))) / denominador;
  return { inferior: Math.max(0, centro - meia), superior: Math.min(1, centro + meia) };
}

const esquemaCriterio = z.strictObject({
  versao: z.literal(1),
  delta_adotar_pp: z.number().positive(),
  delta_grafo_pp: z.number().positive(),
  delta_a5_pp: z.number().positive(),
  fracao_do_limiar: z.number().gt(0).lte(1),
  wilson: z.literal(0.95),
  controle_negativo: z.literal("vetor-embaralhado-menor-que-lexical-expandido"),
});

export type CriterioSp10 = z.infer<typeof esquemaCriterio>;

export type InterpretacaoDoCriterio =
  | { ok: true; criterio: CriterioSp10 }
  | { ok: false; regra: "criterio-faltando" };

function extrairFrontmatter(conteudo: string): string | null {
  const m = conteudo.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  return m?.[1] ?? null;
}

export function interpretarCriterioSp10(conteudo: string): InterpretacaoDoCriterio {
  const bloco = extrairFrontmatter(conteudo) ?? conteudo;
  let bruto: unknown;
  try {
    bruto = lerYaml(bloco);
  } catch {
    return { ok: false, regra: "criterio-faltando" };
  }
  const r = esquemaCriterio.safeParse(bruto);
  if (!r.success) return { ok: false, regra: "criterio-faltando" };
  return { ok: true, criterio: r.data };
}

export type RegraDeDecisao =
  | "decisao-ausente"
  | "repositorio-indeterminado"
  | "nao-commitados"
  | "alterados"
  | "criterio-faltando";

export type ResultadoDaDecisao =
  | { ok: true; commit: string; sha256: string; criterio: CriterioSp10 }
  | { ok: false; regra: RegraDeDecisao };

function ambienteDoGit(): NodeJS.ProcessEnv {
  const limpo = {} as NodeJS.ProcessEnv;
  for (const [nome, valor] of Object.entries(process.env))
    if (!nome.toUpperCase().startsWith("GIT_")) limpo[nome] = valor;
  limpo.GIT_OPTIONAL_LOCKS = "0";
  return limpo;
}

function git(dir: string, argumentos: readonly string[]): string | null {
  try {
    return execFileSync("git", ["-C", dir, "-c", "core.fsmonitor=false", ...argumentos], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      env: ambienteDoGit(),
      timeout: 30_000,
      maxBuffer: 16 * 1024 * 1024,
    });
  } catch {
    return null;
  }
}

const sha256 = (dado: string | Buffer) => createHash("sha256").update(dado).digest("hex");

/** O arquivo da decisão só vale commitado e limpo; os números são os do COMMIT. */
export function verificarDecisao(caminho: string): ResultadoDaDecisao {
  let real: string;
  try {
    if (!statSync(caminho).isFile()) return { ok: false, regra: "decisao-ausente" };
    if (statSync(caminho).size === 0) return { ok: false, regra: "criterio-faltando" };
    real = realpathSync.native(caminho);
  } catch {
    return { ok: false, regra: "decisao-ausente" };
  }
  const topoBruto = git(path.dirname(real), ["rev-parse", "--show-toplevel"]);
  if (topoBruto === null || topoBruto.trim() === "")
    return { ok: false, regra: "repositorio-indeterminado" };
  let topo: string;
  try {
    topo = realpathSync.native(topoBruto.trim());
  } catch {
    return { ok: false, regra: "repositorio-indeterminado" };
  }
  const relativo = path.relative(topo, real).split(path.sep).join("/");
  if (relativo === "" || relativo.startsWith(".."))
    return { ok: false, regra: "repositorio-indeterminado" };

  const commit = git(topo, ["log", "-1", "--format=%H", "--", relativo]);
  if (commit === null) return { ok: false, regra: "repositorio-indeterminado" };
  if (!/^[0-9a-f]{40,64}$/.test(commit.trim())) return { ok: false, regra: "nao-commitados" };

  const status = git(topo, ["status", "--porcelain", "--", relativo]);
  if (status === null) return { ok: false, regra: "repositorio-indeterminado" };
  if (status !== "") return { ok: false, regra: "alterados" };

  const doCommit = git(topo, ["show", `${commit.trim()}:${relativo}`]);
  if (doCommit === null) return { ok: false, regra: "alterados" };
  let doDisco: string;
  try {
    doDisco = readFileSync(real, "utf8");
  } catch {
    return { ok: false, regra: "decisao-ausente" };
  }
  if (doDisco !== doCommit) return { ok: false, regra: "alterados" };

  const interpretado = interpretarCriterioSp10(doCommit);
  if (!interpretado.ok) return { ok: false, regra: interpretado.regra };
  return {
    ok: true,
    commit: commit.trim(),
    sha256: sha256(doCommit),
    criterio: interpretado.criterio,
  };
}

export function recusarGrupoReservado(
  grupo: "aberto" | "reservado" | undefined,
): { recusar: true; regra: "grupo-reservado" } | { recusar: false } {
  if (grupo === "reservado") return { recusar: true, regra: "grupo-reservado" };
  return { recusar: false };
}

/**
 * O teto de perguntas devolvido pela guarda (04-37a) é inteiro de 1 a `MAX_PERGUNTAS_POR_EXECUCAO`. Fora disso é erro de
 * configuração: a execução aborta (código 2) ANTES de criar motores — nunca corta a amostra no nada e "media zero".
 */
export function validarMaxPerguntas(
  maxPerguntas: number,
): { ok: true } | { ok: false; regra: "max-perguntas-invalido" } {
  if (
    !Number.isInteger(maxPerguntas) ||
    maxPerguntas < 1 ||
    maxPerguntas > MAX_PERGUNTAS_POR_EXECUCAO
  )
    return { ok: false, regra: "max-perguntas-invalido" };
  return { ok: true };
}

/**
 * Falhas de embeddings toleradas por braço antes de a medição ser invalidada. ZERO é deliberado (correção pós-Codex
 * p0428d, achado 1): QUALQUER chamada que erra — nos braços vetoriais E nos híbridos — marca o braço como
 * INDETERMINADO, a execução sai com código diferente de zero e a decisão SP-10 não é emitida; indisponibilidade do
 * provedor nunca vira "recall baixo". O limite é DECLARADO (não enterrado numa comparação solta) para que a regra
 * seja auditável: com zero, "falha parcial acima do limite" é qualquer falha — de 1 chamada a todas.
 */
export const LIMITE_DE_FALHAS_DE_EMBEDDINGS = 0;

export type OrcamentoDeChamadas =
  | { ok: true; chamadasPrevistas: number; tetoDeChamadas: number }
  | {
      ok: false;
      regra: "chamadas-acima-do-teto";
      chamadasPrevistas: number;
      tetoDeChamadas: number;
    };

/**
 * O número total de chamadas previsto (perguntas da amostra × braços vetoriais) conferido contra o teto autorizado
 * (maxPerguntas × braços vetoriais). Excedeu é erro de configuração: a execução aborta sem chamar provedor, com saída
 * diferente de zero. O corte da amostra mantém as chamadas dentro do teto; esta conferência é a trava que enxerga o
 * corte rompido — sem ela, a amostra inteira correria nos braços vetoriais e o limite autorizado seria ultrapassado
 * em silêncio.
 */
export function conferirTetoDeChamadas(entrada: {
  perguntasDaAmostra: number;
  maxPerguntas: number;
  bracosVetoriais: number;
}): OrcamentoDeChamadas {
  const chamadasPrevistas = entrada.perguntasDaAmostra * entrada.bracosVetoriais;
  const tetoDeChamadas = entrada.maxPerguntas * entrada.bracosVetoriais;
  if (chamadasPrevistas > tetoDeChamadas)
    return { ok: false, regra: "chamadas-acima-do-teto", chamadasPrevistas, tetoDeChamadas };
  return { ok: true, chamadasPrevistas, tetoDeChamadas };
}

export type Calibracao = {
  limiar: number;
  fracaoExigida: number;
  mantidasComResposta: number;
  nComResposta: number;
  recusariaSemResposta: number;
  nSemResposta: number;
};

/**
 * A calibração RECUSADA (correção pós-Codex p0428e): as ausências — perguntas com resposta SEM candidato, SEM
 * distância ou com embedding falho — impedem atingir a fração exigida. A calibração fica INDETERMINADA; quem chama
 * não decide SP-10 com ela: saída diferente de zero, sem recomendação. Nunca "1/1 mantida" cobrindo 1/10 da amostra.
 */
export type CalibracaoIndeterminada = {
  regra: "fracao-do-limiar-inatingivel";
  fracaoExigida: number;
  /** ceil(fracao · nComResposta): quantas mantidas a fração exige do TOTAL. */
  exigidas: number;
  /** Máximo de mantidas possível: as perguntas com resposta que TÊM similaridade. */
  mantidasMaximas: number;
  nComResposta: number;
};

/**
 * O maior limiar de similaridade que ainda mantém `fracao` das perguntas com resposta acima dele
 * (o quantil 1−fração). Sem perguntas com resposta, `null`: nunca inventa zero.
 *
 * Conserto do quantil (correção pós-Codex p0428d, achado 2): manter a fração é exigir `ceil(fracao·n)` dos `n`
 * valores ORDENADOS CRESCENTES — o limiar é `com[n − ceil(fracao·n)]`. O arredondamento antigo, `floor((1 −
 * fracao)·n)`, perdia a fração exigida por erro de ponto flutuante: com os 10 valores [0.1..1.0] e fração 0.9,
 * `(1 − 0.9)·10 = 0.999…` dava índice 0, limiar 0.1 e as 10 mantidas (100%), quando 0.2 mantém exatamente os 90%
 * exigidos — aceitando indevidamente negativos entre ambos.
 *
 * Conserto do DENOMINADOR (correção pós-Codex p0428e): o denominador é SEMPRE `nComResposta`, a amostra completa de
 * perguntas com resposta esperada — a ausência (sem candidato, sem distância, embedding falho) conta como NÃO
 * mantida e NUNCA sai do denominador. As similaridades recebidas são as PRESENTES; as ausentes são
 * `nComResposta − com.length`. Se nem com o MENOR limiar as presentes alcançam `ceil(fracao·nComResposta)`, a
 * calibração é RECUSADA (`CalibracaoIndeterminada`) — fração fora do contrato (>1) também recusa, em vez de calibrar
 * no chute: o caso do revisor (10 perguntas, 1 com distância, 9 sem candidato, fração 0.9) saía "1/1 mantida".
 *
 * Inventário p0428e — TODA conta de fração/quantil do arquivo e o seu denominador:
 * - ESTA função (quantil do limiar e `mantidasComResposta/nComResposta`): denominador = total com resposta
 *   (presentes + ausências); ausência = NÃO mantida;
 * - `recusariaSemResposta/nSemResposta` (aqui): denominador = total sem resposta; ausência = recusada;
 * - `contar` (recall@5/@10) e o `percentual`/`wilson95` dele: denominador = todas as com resposta do recorte —
 *   ausência de candidatos conta como ERRO e não sai do `n` (nenhum filtro antes);
 * - `vaziasSemResposta`: denominador = todas as sem resposta do recorte (nenhum filtro antes);
 * - deltas de `recomendar`: proporções de exibição sobre os `n` do recall, sem decisão de corte dependente delas.
 * O filtro de `montar` que fica ANTES daqui (`distanciasComResposta`) seleciona as distâncias PRESENTES para a
 * LISTA — a ausência sai da lista, mas o total declarado (`nComResposta`) mantém o denominador honesto.
 */
export function calibrarLimiar(entrada: {
  similaridadesComResposta: readonly number[];
  /** Total de perguntas com resposta esperada — o denominador SEMPRE (presentes + ausências). */
  nComResposta: number;
  similaridadesSemResposta: readonly number[];
  /** Total de perguntas sem resposta — o denominador SEMPRE. */
  nSemResposta: number;
  fracao: number;
}): Calibracao | CalibracaoIndeterminada | null {
  if (
    !Number.isInteger(entrada.nComResposta) ||
    entrada.nComResposta < 0 ||
    entrada.similaridadesComResposta.length > entrada.nComResposta
  )
    throw new Error(
      "calibrarLimiar: nComResposta deve ser inteiro, não negativo e não menor que as similaridades",
    );
  if (
    !Number.isInteger(entrada.nSemResposta) ||
    entrada.nSemResposta < 0 ||
    entrada.similaridadesSemResposta.length > entrada.nSemResposta
  )
    throw new Error(
      "calibrarLimiar: nSemResposta deve ser inteiro, não negativo e não menor que as similaridades",
    );
  const com = [...entrada.similaridadesComResposta].sort((a, b) => a - b);
  if (entrada.nComResposta === 0) return null; // nada a calibrar: nunca inventa zero
  // o piso de 1 defende fracao fora do contrato (≤0): exigir zero mantidas não é calibrar nada
  const exigidas = Math.max(1, Math.ceil(entrada.fracao * entrada.nComResposta));
  // ausência = NÃO mantida: se nem o MENOR limiar das presentes alcança a fração exigida do TOTAL, RECUSA
  if (exigidas > com.length)
    return {
      regra: "fracao-do-limiar-inatingivel",
      fracaoExigida: entrada.fracao,
      exigidas,
      mantidasMaximas: com.length,
      nComResposta: entrada.nComResposta,
    };
  // exigidas ∈ [1, com.length]: o índice fica em [0, com.length−1] sem clamp
  const indice = com.length - exigidas;
  const limiar = com[indice] as number;
  const mantidasComResposta = com.filter((s) => s >= limiar).length;
  const ausentesSemResposta = entrada.nSemResposta - entrada.similaridadesSemResposta.length;
  const recusariaSemResposta =
    entrada.similaridadesSemResposta.filter((s) => s < limiar).length + ausentesSemResposta;
  return {
    limiar,
    fracaoExigida: entrada.fracao,
    mantidasComResposta,
    nComResposta: entrada.nComResposta,
    recusariaSemResposta,
    nSemResposta: entrada.nSemResposta,
  };
}

/** A calibração no domínio em que o PRODUTO decide: a DISTÂNCIA (o orquestrador recusa quando `melhorDistancia` passa do limiar). */
export type CalibracaoPorDistancia = Omit<Calibracao, "limiar"> & {
  /** A maior distância que ainda mantém a fração exigida; `LIMIAR_DE_SIMILARIDADE` recebe ESTE valor, com a precisão inteira. */
  distanciaMaxima: number;
};

/**
 * Calibra DIRETO nas distâncias (04-38, Codex MEDIA planejamento r3/r4): converter para similaridade (`1 − d`, com clamp e
 * `toFixed`) perdia o domínio (distância de cosseno vai a 2) e a precisão do valor transferido, e o limiar publicado
 * mantinha menos do que o relatório declarava. A negação é exata em ponto flutuante e inverte a ordem sem perda: o quantil e as
 * contagens saem das MESMAS distâncias, com `<=` para mantida e `>` para recusada, a regra do produto.
 */
export function calibrarPorDistancia(entrada: {
  distanciasComResposta: readonly number[];
  nComResposta: number;
  distanciasSemResposta: readonly number[];
  nSemResposta: number;
  fracao: number;
}): CalibracaoPorDistancia | CalibracaoIndeterminada | null {
  const r = calibrarLimiar({
    similaridadesComResposta: entrada.distanciasComResposta.map((d) => -d),
    nComResposta: entrada.nComResposta,
    similaridadesSemResposta: entrada.distanciasSemResposta.map((d) => -d),
    nSemResposta: entrada.nSemResposta,
    fracao: entrada.fracao,
  });
  if (r === null || "regra" in r) return r;
  const { limiar, ...resto } = r;
  return { ...resto, distanciaMaxima: -limiar + 0 };
}

export type ContagemComWilson = {
  acertos: number;
  n: number;
  percentual: number | null;
  wilson: { inferior: number; superior: number } | null;
};

export type LinhaDoBraco = {
  /** Denominador SEMPRE (p0428e): total de perguntas com resposta do recorte — ausência de distância NÃO remove daqui. */
  nComResposta: number;
  recall5: ContagemComWilson;
  recall10: ContagemComWilson;
  vaziasSemResposta: { vazias: number; n: number };
  /** Distâncias do top-1 PRESENTES (finitas); as ausentes saem da LISTA, mas contam no `nComResposta` (p0428e). */
  distanciasComResposta: number[];
  distanciasSemResposta: number[];
  /** Denominador SEMPRE (p0428e): total de perguntas sem resposta do recorte. */
  nSemResposta: number;
};

export type RelatorioHibrido = {
  bracos: Record<NomeDoBraco, Record<string, LinhaDoBraco>>;
  sementeDoEmbaralhamento: number;
};

export type SaidaDaMedicaoHibrida = {
  codigo: 0 | 1 | 2;
  regra?: string;
  linhas: string[];
  relatorio?: RelatorioHibrido;
  calibracao: CalibracaoPorDistancia | null;
  recomendacao: NomeDoBraco | null;
};

export type OpcoesDaMedicaoHibrida = {
  perguntas: string;
  criterios: string;
  decisao: string;
  saida: string;
  raizDoProduto: string;
  /**
   * Teto de perguntas da execução, devolvido pela guarda (04-37a): a amostra aberta é cortada nele e o total de
   * chamadas previsto (perguntas × braços vetoriais) é conferido contra o teto — tudo ANTES de criar os motores.
   */
  maxPerguntas: number;
  grupo?: "aberto" | "reservado";
  glossarioSha256?: string;
  criarMotores: (
    consultasAbertas: readonly string[],
  ) => Record<NomeDoBraco, MotorDeRecall> | Promise<Record<NomeDoBraco, MotorDeRecall>>;
};

const recusa = (regra: string, extra: string[] = []): SaidaDaMedicaoHibrida => ({
  codigo: 2,
  regra,
  linhas: [`RECUSADO: ${regra}`, ...extra],
  calibracao: null,
  recomendacao: null,
});

const acertou = (r: Execucao["resultados"][number], k: number): boolean =>
  r.posicoes_esperados.some((p) => p.posicao !== null && p.posicao <= k);

function contar(resultados: Execucao["resultados"], k: number): ContagemComWilson {
  const n = resultados.length;
  if (n === 0) return { acertos: 0, n: 0, percentual: null, wilson: null };
  const acertos = resultados.filter((r) => acertou(r, k)).length;
  return {
    acertos,
    n,
    percentual: Math.round((acertos / n) * 1000) / 10,
    wilson: wilson95(acertos, n),
  };
}

function pontos(c: ContagemComWilson): number {
  return c.n === 0 || c.percentual === null ? 0 : c.percentual;
}

const CUSTO: Record<NomeDoBraco, number> = {
  lexical: 0,
  "lexical-expandido": 1,
  "lexical-expandido-ingles": 2,
  vetor: 3,
  hibrido: 4,
  "hibrido-grafo": 5,
  "vetor-embaralhado": 99,
};

function todasDo(relatorio: RelatorioHibrido, nome: NomeDoBraco): LinhaDoBraco {
  const l = relatorio.bracos[nome]?.todas;
  if (l === undefined) throw new Error("relatorio-incompleto");
  return l;
}

function recomendar(relatorio: RelatorioHibrido, criterio: CriterioSp10): NomeDoBraco {
  const todas = (nome: NomeDoBraco) => todasDo(relatorio, nome);
  const base = todas("lexical-expandido").recall5;
  const candidatos: NomeDoBraco[] = [];
  for (const nome of NOMES_DOS_BRACOS) {
    if (nome === "vetor-embaralhado" || nome === "lexical-expandido") continue;
    const r5 = todas(nome).recall5;
    if (pontos(r5) - pontos(base) < criterio.delta_adotar_pp) continue;
    if (nome === "hibrido-grafo") {
      const h = todas("hibrido").recall5;
      if (pontos(r5) - pontos(h) < criterio.delta_grafo_pp) continue;
    }
    if (nome === "lexical-expandido-ingles") {
      if (pontos(r5) - pontos(base) < criterio.delta_a5_pp) continue;
    }
    candidatos.push(nome);
  }
  if (candidatos.length === 0) return "lexical-expandido";
  candidatos.sort((a, b) => {
    const d10 = pontos(todas(b).recall10) - pontos(todas(a).recall10);
    if (d10 !== 0) return d10;
    return CUSTO[a] - CUSTO[b];
  });
  return candidatos[0] as NomeDoBraco;
}

function yamlSoAberto(
  perguntas: {
    id: string;
    pergunta: string;
    tem_resposta: boolean;
    fontes_esperadas: { slug: string; ref: string }[];
    grupo: string;
    categoria: string;
  }[],
): string {
  return yamlStringify({
    versao_formato: 1,
    perguntas: perguntas.map((p) => ({
      id: p.id,
      pergunta: p.pergunta,
      tem_resposta: p.tem_resposta,
      grupo: "aberto",
      categoria: p.categoria,
      ...(p.fontes_esperadas.length > 0 ? { fontes_esperadas: p.fontes_esperadas } : {}),
    })),
  });
}

/** A pasta (ou um ancestral) é um repositório Git: o texto de pergunta de gabarito nunca fica ali. */
function dentroDeRepositorio(absoluto: string): boolean {
  let pasta = absoluto;
  for (;;) {
    if (existsSync(path.join(pasta, ".git"))) return true;
    const pai = path.dirname(pasta);
    if (pai === pasta) return false;
    pasta = pai;
  }
}

/**
 * O arquivo filtrado só com as perguntas abertas (TEXTO de gabarito privado) vive numa pasta NOVA 0700 do sistema, fora de repositório,
 * e é criado de forma exclusiva (`wx`, 0600): um symlink ou hard link já posto no caminho de saída nunca o redireciona para dentro do
 * produto (04-38, Codex ALTA). Sai em `finally`, com sucesso, recusa ou exceção.
 */
export async function medirRecallHibrido(
  opcoes: OpcoesDaMedicaoHibrida,
): Promise<SaidaDaMedicaoHibrida> {
  const pasta: { privada: string | null } = { privada: null };
  try {
    return await medirRecallHibridoComPasta(opcoes, pasta);
  } finally {
    if (pasta.privada !== null) rmSync(pasta.privada, { recursive: true, force: true });
  }
}

async function medirRecallHibridoComPasta(
  opcoes: OpcoesDaMedicaoHibrida,
  pasta: { privada: string | null },
): Promise<SaidaDaMedicaoHibrida> {
  // o limite devolvido pela guarda é aplicado ANTES de criar os motores e de qualquer chamada ao provedor:
  // teto fora do contrato é erro de configuração, nunca uma medição vazia
  const tetoValido = validarMaxPerguntas(opcoes.maxPerguntas);
  if (!tetoValido.ok) return recusa(tetoValido.regra);

  const grupo = recusarGrupoReservado(opcoes.grupo);
  if (grupo.recusar) return recusa(grupo.regra);

  const decisao = verificarDecisao(opcoes.decisao);
  if (!decisao.ok) return recusa(decisao.regra);

  const criterios = verificarCriterios(opcoes.criterios);
  if (!criterios.ok) return recusa(criterios.regra);

  if (saidaDentroDoProduto(opcoes.saida, opcoes.raizDoProduto)) return recusa("saida-no-produto");

  let bytes: Buffer;
  try {
    bytes = readFileSync(opcoes.perguntas);
  } catch {
    return {
      codigo: 1,
      linhas: ["REPROVADO arquivo: as perguntas não puderam ser lidas"],
      calibracao: null,
      recomendacao: null,
    };
  }
  const lidas = carregarPerguntas(bytes.toString("utf8"));
  if (!lidas.ok) return { codigo: 1, linhas: lidas.linhas, calibracao: null, recomendacao: null };

  const abertas = lidas.perguntas.filter((p) => p.grupo === "aberto");
  // a amostra é cortada no teto devolvido pela guarda: as primeiras `maxPerguntas` perguntas abertas (corte determinístico)
  const amostra = abertas.slice(0, opcoes.maxPerguntas);
  const comResposta = amostra.filter((p) => p.tem_resposta);
  if (comResposta.length === 0) return recusa("amostra-vazia");

  // o número total de chamadas previsto (perguntas × braços vetoriais) é conferido contra o teto autorizado;
  // excedeu = aborta sem chamar provedor, com saída diferente de zero — erro de configuração nunca vira "medi zero"
  const orcamento = conferirTetoDeChamadas({
    perguntasDaAmostra: amostra.length,
    maxPerguntas: opcoes.maxPerguntas,
    bracosVetoriais: NOMES_DOS_BRACOS_VETORIAIS.length,
  });
  if (!orcamento.ok) return recusa(orcamento.regra);

  mkdirSync(opcoes.saida, { recursive: true, mode: 0o700 });
  // Caminho FÍSICO (`TMPDIR` pode ser um elo para dentro do produto): a conferência de ancestrais e a gravação usam o resolvido.
  pasta.privada = realpathSync.native(mkdtempSync(path.join(tmpdir(), "hibrido-priv-")));
  if (dentroDeRepositorio(pasta.privada)) return recusa("pasta-privada-dentro-de-repositorio");
  const filtrado = path.join(pasta.privada, "perguntas-aberto.yaml");
  writeFileSync(filtrado, yamlSoAberto(amostra), { mode: 0o600, flag: "wx" });

  const motores = await opcoes.criarMotores(amostra.map((p) => p.pergunta));
  const execucoes = new Map<NomeDoBraco, Execucao>();
  const arquivos: string[] = [];

  for (const nome of NOMES_DOS_BRACOS) {
    const motor = motores[nome];
    if (motor.limite < Math.max(...KS)) return recusa("limite-insuficiente");
    const saida = await executar(motor, {
      perguntas: filtrado,
      criterios: opcoes.criterios,
      saida: opcoes.saida,
      raizDoProduto: opcoes.raizDoProduto,
      glossarioSha256:
        motor.expansao === "ligada" ? (opcoes.glossarioSha256 ?? "0".repeat(64)) : null,
    });
    if (saida.codigo !== 0)
      return {
        codigo: saida.codigo,
        regra: saida.linhas[0],
        linhas: saida.linhas,
        calibracao: null,
        recomendacao: null,
      };
    if (saida.arquivo === undefined) return recusa("execucao-sem-arquivo");
    arquivos.push(saida.arquivo);
    const bruto = JSON.parse(readFileSync(saida.arquivo, "utf8")) as Execucao;
    execucoes.set(nome, bruto);
  }

  const primeira = execucoes.get("lexical") as Execucao;
  for (const nome of NOMES_DOS_BRACOS) {
    const e = execucoes.get(nome) as Execucao;
    if (e.limite !== primeira.limite) return recusa("limite-diferente");
    if (e.git_sha !== primeira.git_sha) return recusa("git-diferente");
    if (e.produto_sujo || primeira.produto_sujo) return recusa("produto-sujo");
    if (e.criterios_commit !== primeira.criterios_commit) return recusa("criterios-diferentes");
  }

  // falha de embeddings INVALIDA a medição (p0428d): o braço afetado fica INDETERMINADO — nunca zero, nunca "recall
  // baixo" — e a decisão SP-10 não é emitida. ANTES do controle negativo: um braço indisponível "perde" para o
  // lexical por não ter rodado, o controle passaria em silêncio e a indisponibilidade viraria qualidade. Acima do
  // LIMITE declarado (zero) vale de UMA chamada a todas: parcial e total são o mesmo defeito de classe.
  const bracosIndeterminados = NOMES_DOS_BRACOS.filter(
    (nome) => motores[nome].falhasDeEmbeddings().size > LIMITE_DE_FALHAS_DE_EMBEDDINGS,
  );
  if (bracosIndeterminados.length > 0) {
    return {
      codigo: 2,
      regra: "embeddings-falharam",
      linhas: [
        "RECUSADO: embeddings-falharam",
        "braços com chamada de embeddings que errou ficam INDETERMINADOS: indisponibilidade do provedor não é qualidade",
        ...bracosIndeterminados.map(
          (nome) =>
            `braco=${nome} · @5 INDETERMINADO · @10 INDETERMINADO · falhas-de-embeddings=${motores[nome].falhasDeEmbeddings().size}/${amostra.length}`,
        ),
      ],
      calibracao: null,
      recomendacao: null,
    };
  }

  const relatorio: RelatorioHibrido = {
    bracos: {} as RelatorioHibrido["bracos"],
    sementeDoEmbaralhamento: SEMENTE_DO_EMBARALHAMENTO,
  };

  for (const nome of NOMES_DOS_BRACOS) {
    const e = execucoes.get(nome) as Execucao;
    const dist = motores[nome].distancias();
    const porCat: Record<string, LinhaDoBraco> = {};
    const montar = (_categoria: string, filtro: (c: string) => boolean): LinhaDoBraco => {
      const doFiltro = e.resultados.filter((r) => filtro(r.categoria));
      const com = doFiltro.filter((r) => r.tem_resposta);
      const sem = doFiltro.filter((r) => !r.tem_resposta);
      return {
        // p0428e: os TOTAIS são o denominador — a pergunta sem distância não sai daqui; só sai da LISTA abaixo
        nComResposta: com.length,
        recall5: contar(com, 5),
        recall10: contar(com, 10),
        vaziasSemResposta: { vazias: sem.filter((r) => r.retorno_vazio).length, n: sem.length },
        distanciasComResposta: com
          .map((r) => dist.get(r.id))
          .filter((d): d is number => typeof d === "number" && Number.isFinite(d)),
        distanciasSemResposta: sem
          .map((r) => dist.get(r.id))
          .filter((d): d is number => typeof d === "number" && Number.isFinite(d)),
        nSemResposta: sem.length,
      };
    };
    for (const c of CATEGORIAS) porCat[c] = montar(c, (x) => x === c);
    porCat.todas = montar("todas", () => true);
    relatorio.bracos[nome] = porCat;
  }

  const r5embaralhado = todasDo(relatorio, "vetor-embaralhado").recall5;
  const r5expandido = todasDo(relatorio, "lexical-expandido").recall5;
  if (!(pontos(r5embaralhado) < pontos(r5expandido)))
    return recusa("controle-negativo-falhou", [
      "o braço vetor-embaralhado não perdeu para o lexical-expandido; a medição é inválida",
    ]);

  const vetor = todasDo(relatorio, "vetor");
  const calibracao = calibrarPorDistancia({
    // p0428e: o denominador é o TOTAL de com resposta — a ausência (sem candidato, sem distância) entra como
    // NÃO mantida, nunca sai do denominador; a fração é exigida da amostra completa, não das presentes
    distanciasComResposta: vetor.distanciasComResposta,
    nComResposta: vetor.nComResposta,
    distanciasSemResposta: vetor.distanciasSemResposta,
    nSemResposta: vetor.nSemResposta,
    fracao: decisao.criterio.fracao_do_limiar,
  });
  if (calibracao !== null && "regra" in calibracao) {
    // as ausências impediram a fração exigida: calibração INDETERMINADA, código 2, SEM decisão SP-10 — o caso do
    // revisor (10 perguntas, 1 com distância, 9 sem candidato) declarava "1/1 mantida" para fração 0.9
    return recusa(calibracao.regra, [
      "calibração do limiar INDETERMINADA: ausência (sem candidato, sem distância) conta como NÃO mantida e nunca sai do denominador",
      `fracao-exigida=${calibracao.fracaoExigida} · mantidas-exigidas=${calibracao.exigidas} · mantidas-máximas=${calibracao.mantidasMaximas} · com-resposta=${calibracao.nComResposta} · braco=vetor`,
    ]);
  }

  const recomendacao = recomendar(relatorio, decisao.criterio);

  const texto = (c: ContagemComWilson) =>
    c.percentual === null
      ? "INDETERMINADO"
      : `${c.acertos}/${c.n} (${c.percentual}%) wilson=[${c.wilson?.inferior.toFixed(3)}, ${c.wilson?.superior.toFixed(3)}]`;

  const linhas = [
    `RECALL hibrido SP-10 · grupo=aberto · semente=${SEMENTE_DO_EMBARALHAMENTO} · decisao=${decisao.commit.slice(0, 12)}`,
    `amostra=${amostra.length}/${abertas.length} · teto-perguntas=${opcoes.maxPerguntas} · chamadas-previstas=${orcamento.chamadasPrevistas}/${orcamento.tetoDeChamadas}`,
    `controle-negativo: vetor-embaralhado @5=${texto(r5embaralhado)} < lexical-expandido @5=${texto(r5expandido)}`,
  ];
  for (const nome of NOMES_DOS_BRACOS) {
    const t = todasDo(relatorio, nome);
    linhas.push(
      `braco=${nome} · @5 ${texto(t.recall5)} · @10 ${texto(t.recall10)} · vazias-sem-resposta=${t.vaziasSemResposta.vazias}/${t.vaziasSemResposta.n}`,
    );
    for (const c of CATEGORIAS) {
      const l = relatorio.bracos[nome]?.[c];
      if (l === undefined) continue;
      linhas.push(
        `  categoria=${c} n=${l.recall5.n} · @5 ${texto(l.recall5)} · @10 ${texto(l.recall10)}`,
      );
    }
  }
  if (calibracao)
    linhas.push(
      // `LIMIAR_DE_SIMILARIDADE` é uma DISTÂNCIA (o orquestrador recusa quando `melhorDistancia` o passa): este é o valor a copiar, inteiro.
      `limiar-distancia=${String(calibracao.distanciaMaxima)} (alimenta LIMIAR_DE_SIMILARIDADE: mantida se distancia <= valor) mantem=${calibracao.mantidasComResposta}/${calibracao.nComResposta} recusaria-sem-resposta=${calibracao.recusariaSemResposta}/${calibracao.nSemResposta}`,
    );
  linhas.push(`recomendacao=${recomendacao} (proposta; o dono confirma antes do 04-41)`);

  const json = {
    decisao_commit: decisao.commit,
    semente: SEMENTE_DO_EMBARALHAMENTO,
    bracos: Object.fromEntries(
      NOMES_DOS_BRACOS.map((nome) => [
        nome,
        Object.fromEntries(
          ["todas", ...CATEGORIAS].map((cat) => {
            const l = relatorio.bracos[nome][cat];
            if (l === undefined) return [cat, null];
            return [
              cat,
              {
                recall5: l.recall5,
                recall10: l.recall10,
                vaziasSemResposta: l.vaziasSemResposta,
                nComResposta: l.nComResposta,
                nDistanciasComResposta: l.distanciasComResposta.length,
                nSemResposta: l.nSemResposta,
                nDistanciasSemResposta: l.distanciasSemResposta.length,
              },
            ];
          }),
        ),
      ]),
    ),
    calibracao,
    recomendacao,
  };
  const destino = path.join(opcoes.saida, `contagens-${Date.now()}.json`);
  writeFileSync(destino, `${JSON.stringify(json, null, 2)}\n`, { mode: 0o600 });
  linhas.push(`arquivo=${destino}`);

  return { codigo: 0, linhas, relatorio, calibracao, recomendacao };
}

export const USO =
  "uso: medir-recall-hibrido --perguntas <arquivo> [--criterios <arquivo>] [--decisao <arquivo>] [--saida <pasta>] [--grupo aberto] [--contra-ficticia <url>]";

const SAIDA_SP10_PADRAO = path.resolve(
  RAIZ_DO_PRODUTO,
  "..",
  ".planning",
  "phases",
  "04-assistente",
  "medicoes",
  "execucoes",
);

// As flags de valor da GUARDA (--grupo, --contra-ficticia, --max-perguntas, --modelo) não estão aqui de propósito:
// o leitor delas é a guarda (04-37a) e os valores que valem são os que ELA devolve — dois leitores podem discordar.
const FLAGS_DA_CLI = [
  "--perguntas",
  "--criterios",
  "--decisao",
  "--saida",
  "--glossario",
  "--limite",
] as const;

function lerFlags(argumentos: readonly string[]): Map<string, string> | null {
  const valores = new Map<string, string>();
  for (let i = 0; i < argumentos.length; i++) {
    const flag = argumentos[i];
    if (flag === undefined || !flag.startsWith("--")) continue;
    if (flag === "--confirmo-token-real") continue;
    const nome = flag.includes("=") ? flag.slice(0, flag.indexOf("=")) : flag;
    if (!(FLAGS_DA_CLI as readonly string[]).includes(nome)) continue;
    const valor = flag.includes("=") ? flag.slice(flag.indexOf("=") + 1) : argumentos[i + 1];
    if (valor === undefined || valor.startsWith("--")) return null;
    if (!flag.includes("=")) i += 1;
    if (valores.has(nome)) return null;
    valores.set(nome, valor);
  }
  return valores;
}

async function criarMotoresDeProducao(entrada: {
  consultasAbertas: readonly string[];
  glossario: Map<string, string[]>;
  limite: number;
  modo: "real" | "ficticio";
  ambiente: Readonly<Record<string, string | undefined>>;
}): Promise<Record<NomeDoBraco, MotorDeRecall>> {
  const pg = await import("pg");
  const [{ drizzle }, { urlDoPapel }, { fabricarComAssistente }, { conferirAmbiente }] =
    await Promise.all([
      import("drizzle-orm/node-postgres"),
      import("../../src/db/url"),
      import("../../src/db/com-assistente"),
      import("../../src/db/ambiente"),
    ]);
  const { fabricarRecuperar, lerTextoDosCandidatos } = await import(
    "../../src/modules/assistente/recuperacao"
  );
  const { fabricarRecuperarVetor } = await import("../../src/modules/assistente/recuperar-hibrida");
  const { fabricarRecuperarPorGrafo } = await import("../../src/modules/assistente/grafo");
  const { criarEmbeddingsSimulado, DIMENSAO_DO_BGE_M3 } = await import(
    "../../src/modules/assistente/porta-embeddings"
  );

  let embutir: import("../../src/modules/assistente/porta-embeddings").PortaDeEmbeddings;
  if (entrada.modo === "ficticio") {
    embutir = criarEmbeddingsSimulado({ id: "sim-sp10", dimensao: DIMENSAO_DO_BGE_M3 });
  } else {
    const { criarAdaptadorDeEmbeddings } = await import(
      "../../src/modules/assistente/adaptador-embeddings"
    );
    const { lerMotores } = await import("../../src/modules/assistente/motores");
    const motores = lerMotores(entrada.ambiente);
    const motor = motores[0];
    if (motor === undefined) throw new Error("ASSISTENTE_MOTORES ausente");
    embutir = criarAdaptadorDeEmbeddings(
      {
        id: "embeddings-sp10",
        baseUrl: motor.baseUrl,
        modelo: "@cf/baai/bge-m3",
        nomeDaVariavelDaChave: motor.nomeDaVariavelDaChave,
        timeoutMs: motor.timeoutMs,
        dimensao: DIMENSAO_DO_BGE_M3,
      },
      { ambiente: entrada.ambiente },
    );
  }

  const Pool = pg.default.Pool;
  const pool = new Pool({
    connectionString: urlDoPapel("assistente", { agrupada: true }),
    max: 2,
  });
  pool.on("error", () => {});
  const porta = fabricarComAssistente(() => drizzle(pool), conferirAmbiente);
  const recuperarVetor = fabricarRecuperarVetor(porta);
  return criarMotoresDeRecall({
    recuperarLexical: fabricarRecuperar(porta),
    recuperarVetor,
    recuperarGrafo: fabricarRecuperarPorGrafo(porta),
    lerTrechos: (candidatos) => porta((tx) => lerTextoDosCandidatos(tx, [...candidatos])),
    lerRefs: fabricarLerRefs(porta),
    embutir,
    glossario: entrada.glossario,
    limite: entrada.limite,
    consultasDoEmbaralhamento: entrada.consultasAbertas,
  });
}

export async function main(
  argumentos: readonly string[],
  opcoes: {
    ambiente?: Readonly<Record<string, string | undefined>>;
    criarMotores?: OpcoesDaMedicaoHibrida["criarMotores"];
    /** Raiz do produto para os testes; o padrão é a raiz real deste repositório. */
    raizDoProduto?: string;
  } = {},
): Promise<number> {
  const ambiente = opcoes.ambiente ?? process.env;
  const autorizacao = exigirAutorizacaoDeSpike({ ambiente, argumentos });
  if (!autorizacao.ok) {
    console.error(autorizacao.motivo);
    return autorizacao.codigo;
  }

  // Inventário da autorização (contrato do 04-37a, item 2: os valores que valem são os da guarda) — nenhum campo é
  // ignorado em silêncio:
  // - maxPerguntas: corta a amostra e define o teto de chamadas, aplicado ANTES de criar os motores (medirRecallHibrido);
  // - grupo: o valor da GUARDA é o que segue; a CLI não relê --grupo com leitor próprio;
  // - modo: escolhe o adaptador em criarMotoresDeProducao (real ou fictício);
  // - urlFicticia: o modo fictício deste instrumento usa embeddings simulados, sem rede — o endereço fica com o ensaio
  //   de loopback dos scripts de chat (04-37b);
  // - modelo: este instrumento mede braços de RECUPERAÇÃO, não candidatos de conversa; a restrição não cabe aqui e
  //   recusa em vez de passar com o seletor ignorado.
  if (autorizacao.modelo !== null) {
    console.error(
      "RECUSADO: --modelo não se aplica a este instrumento (mede braços de recuperação, não modelos de conversa). Nenhuma chamada foi feita.",
    );
    return 2;
  }

  const valores = lerFlags(argumentos);
  if (valores === null) {
    console.error(USO);
    return 2;
  }
  const perguntas = valores.get("--perguntas");
  if (!perguntas) {
    console.error(USO);
    return 2;
  }
  const grupo = autorizacao.grupo ?? undefined;
  const glossarioPath = path.resolve(valores.get("--glossario") ?? GLOSSARIO_PADRAO);
  let glossarioSha256: string | undefined;
  let glossario = new Map<string, string[]>();
  try {
    const texto = readFileSync(glossarioPath, "utf8");
    glossarioSha256 = sha256(texto);
    glossario = new Map(
      interpretarGlossarioYaml(texto).entradas.map((e) => [e.pt, [...e.en]] as const),
    );
  } catch {
    console.error("REPROVADO glossário: ilegível ou fora do contrato");
    return 1;
  }

  const r = await medirRecallHibrido({
    perguntas: path.resolve(perguntas),
    criterios: path.resolve(valores.get("--criterios") ?? CRITERIOS_PADRAO),
    decisao: path.resolve(valores.get("--decisao") ?? DECISAO_PADRAO),
    saida: path.resolve(valores.get("--saida") ?? SAIDA_SP10_PADRAO),
    raizDoProduto: opcoes.raizDoProduto ?? RAIZ_DO_PRODUTO,
    maxPerguntas: autorizacao.maxPerguntas,
    grupo,
    glossarioSha256,
    criarMotores:
      opcoes.criarMotores ??
      ((consultas) =>
        criarMotoresDeProducao({
          consultasAbertas: consultas,
          glossario,
          limite: Number(valores.get("--limite") ?? 10),
          modo: autorizacao.modo,
          ambiente,
        })),
  });
  for (const l of r.linhas) (r.codigo === 0 ? console.log : console.error)(l);
  return r.codigo;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).then(
    (codigo) => {
      process.exitCode = codigo;
    },
    () => {
      console.error("FALHA: erro inesperado da medição (detalhe omitido de propósito)");
      process.exitCode = 1;
    },
  );
}
