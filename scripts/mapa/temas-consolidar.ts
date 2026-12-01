// Consolidação por concordância de dois modelos (plano 03-21, MAPA-05, D-14/D-15): monta
// data/mapa-ia/temas.json a partir das saídas validadas de DOIS modelos de famílias diferentes. Um
// Tema é `concordam` quando os dois o propuseram na mesma seção (posições guardadas); o que só um
// propôs é `discordam` (quem propôs é guardado) e vai para a fila do Admin sem aparecer ao
// Estudante. Seção sem saída de um dos dois é LISTADA e fica sem Tema. Saída determinística (bytes
// iguais em duas execuções, canônica: pastas em qualquer ordem dão o mesmo arquivo). O modo
// endurecido (topN, uso do plano 23) só mantém como `concordam` o Tema nas primeiras posições de
// AMBOS; o rebaixado vira `discordam`. O campo de estado é SÓ `concordam` ou `discordam`: nenhum
// rótulo de verificação humana no arquivo. Nada aqui chama API nem grava no banco.
//
// Uso (plano 22; valida antes de consolidar, reusando validarSaida por lerSaidasDaPasta):
//   pnpm exec tsx scripts/mapa/temas-consolidar.ts --consolidar <pastaA> <pastaB> [--endurecido]

import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { ErroContrato } from "../../src/modules/acervo/schemas";
import { interpretarYaml } from "./conferir-robertson";
import { interpretarVocabularioYaml } from "./temas-esquema";
import { lerSaidasDaPasta, type SaidaDeModelo } from "./temas-lote";

export type ItemConcordam = {
  secao: string;
  tema: string;
  estado: "concordam";
  /** Posição do Tema na saída de cada modelo (0 = primeira). */
  posicoes: Record<string, number>;
};

export type ItemDiscordam = {
  secao: string;
  tema: string;
  estado: "discordam";
  /** Modelos que propuseram o Tema (um só, na discordância comum; os dois, no rebaixado do modo endurecido). */
  proposto_por: string[];
};

export type ItemConciliado = ItemConcordam | ItemDiscordam;

export type SecaoSemSaida = { secao: string; modelo: string };

export type Totais = {
  secoes: number;
  itens: number;
  concordam: number;
  discordam: number;
  secoes_sem_saida: number;
};

export type Consolidacao = {
  vocabulario_sha256: string;
  modelos: [string, string];
  modo: "completo" | "endurecido";
  /** Presente só no modo endurecido. */
  top_n?: number;
  itens: ItemConciliado[];
  secoes_sem_saida: SecaoSemSaida[];
  totais: Totais;
};

export type OpcoesConsolidacao = {
  /** sha256 do vocabulário fechado (o arquivo data/mapa-ia/temas-vocabulario.yaml). */
  vocabularioSha256: string;
  /** Corte endurecido: só concordam o Tema nas primeiras `topN` posições de AMBOS (plano 23). */
  endurecido?: { topN: number };
};

// ================================ consolidação ================================

/**
 * A FAMÍLIA de cada modelo, por tabela controlada (revisão cruzada da Fase 3, plano 03-69): dois nomes diferentes de uma mesma família
 * (`claude-sonnet` e `claude-opus`) não são dois lados independentes, e a concordância deles não prova nada. O primeiro termo do
 * identificador (antes do primeiro hífen) escolhe a família; termo fora da tabela é recusa, nunca palpite: modelo novo entra aqui por decisão.
 */
const FAMILIA_DO_PRIMEIRO_TERMO: Readonly<Record<string, string>> = {
  glm: "zhipu",
  kimi: "moonshot",
  claude: "anthropic",
  gpt: "openai",
  codex: "openai",
  o3: "openai",
  gemini: "google",
  grok: "xai",
  deepseek: "deepseek",
  qwen: "alibaba",
  llama: "meta",
  mistral: "mistral",
};

export function familiaDoModelo(modelo: string): string {
  const termo =
    modelo
      .trim()
      .toLowerCase()
      .split(/[-_\s.]/u)[0] ?? "";
  const familia = Object.hasOwn(FAMILIA_DO_PRIMEIRO_TERMO, termo)
    ? FAMILIA_DO_PRIMEIRO_TERMO[termo]
    : undefined;
  if (familia === undefined)
    throw new ErroContrato(
      `modelo sem família conhecida: ${modelo} — a consolidação só aceita modelos da tabela de famílias`,
    );
  return familia;
}

/** O modelo de um lado: todas as saídas do lado têm que trazer o mesmo. */
function modeloDoLado(saidas: readonly SaidaDeModelo[], lado: string): string {
  const modelos = [...new Set(saidas.map((saida) => saida.modelo))];
  if (modelos.length === 0) throw new ErroContrato(`${lado} sem saída alguma — nada a consolidar`);
  if (modelos.length > 1)
    throw new ErroContrato(`${lado} traz modelos diferentes: ${modelos.sort().join(", ")}`);
  return modelos[0] as string;
}

function conferirSecoesUnicas(saidas: readonly SaidaDeModelo[], lado: string): void {
  const vistos = new Set<string>();
  for (const saida of saidas) {
    if (vistos.has(saida.secao_id))
      throw new ErroContrato(`${lado} traz a seção ${saida.secao_id} mais de uma vez`);
    vistos.add(saida.secao_id);
  }
}

const posicaoDoTema = (saida: SaidaDeModelo, id: string): number =>
  saida.temas.findIndex((tema) => tema.id === id);

/**
 * Consolida as saídas já VALIDADAS de dois lados. Exige modelos diferentes (um modelo só por lado,
 * nenhum repetido) e seções únicas por lado; seção sem saída de um dos lados é listada em
 * `secoes_sem_saida` e fica sem Tema. Os itens são ordenados por seção e Tema; a saída é canônica:
 * a ordem dos lados e a ordem interna das entradas não mudam os bytes.
 */
export function consolidar(
  saidasA: readonly SaidaDeModelo[],
  saidasB: readonly SaidaDeModelo[],
  opcoes: OpcoesConsolidacao,
): Consolidacao {
  const modeloA = modeloDoLado(saidasA, "lado A");
  const modeloB = modeloDoLado(saidasB, "lado B");
  if (modeloA === modeloB)
    throw new ErroContrato(
      `os dois lados trazem o mesmo modelo: ${modeloA} — a consolidação exige dois modelos de famílias diferentes`,
    );
  if (familiaDoModelo(modeloA) === familiaDoModelo(modeloB))
    throw new ErroContrato(
      `os dois lados trazem modelos da mesma família (${modeloA} e ${modeloB}) — a consolidação exige famílias diferentes`,
    );
  conferirSecoesUnicas(saidasA, "lado A");
  conferirSecoesUnicas(saidasB, "lado B");

  const topN = opcoes.endurecido?.topN;
  if (topN !== undefined && (!Number.isInteger(topN) || topN < 1))
    throw new ErroContrato("endurecido.topN deve ser inteiro e ao menos 1");

  // Ordem canônica dos dois modelos em todo o arquivo (modelos, posicoes, proposto_por).
  const modelos = [modeloA, modeloB].sort() as [string, string];

  const porSecaoA = new Map(saidasA.map((saida) => [saida.secao_id, saida]));
  const porSecaoB = new Map(saidasB.map((saida) => [saida.secao_id, saida]));
  const secoes = [...new Set([...porSecaoA.keys(), ...porSecaoB.keys()])].sort();

  const itens: ItemConciliado[] = [];
  const semSaida: SecaoSemSaida[] = [];

  for (const secao of secoes) {
    const a = porSecaoA.get(secao);
    const b = porSecaoB.get(secao);
    if (a === undefined || b === undefined) {
      // falta um dos dois modelos: a seção fica SEM Tema e é listada com quem falta
      semSaida.push({ secao, modelo: a === undefined ? modeloA : modeloB });
      continue;
    }
    const temas = [...new Set([...a.temas.map((t) => t.id), ...b.temas.map((t) => t.id)])].sort();
    for (const tema of temas) {
      const posA = posicaoDoTema(a, tema);
      const posB = posicaoDoTema(b, tema);
      const emAmbos = posA >= 0 && posB >= 0;
      const noTopo = emAmbos && (topN === undefined || (posA < topN && posB < topN));
      if (noTopo) {
        const posicoes: Record<string, number> = {};
        for (const modelo of modelos) posicoes[modelo] = modelo === modeloA ? posA : posB;
        itens.push({ secao, tema, estado: "concordam", posicoes });
      } else {
        const proposto_por: string[] = [];
        if (posA >= 0) proposto_por.push(modeloA);
        if (posB >= 0) proposto_por.push(modeloB);
        // rebaixado do modo endurecido: os dois propuseram, fora do topo
        itens.push({ secao, tema, estado: "discordam", proposto_por: proposto_por.sort() });
      }
    }
  }

  const totais: Totais = {
    secoes: secoes.filter((secao) => porSecaoA.has(secao) && porSecaoB.has(secao)).length,
    itens: itens.length,
    concordam: itens.filter((item) => item.estado === "concordam").length,
    discordam: itens.filter((item) => item.estado === "discordam").length,
    secoes_sem_saida: semSaida.length,
  };

  return {
    vocabulario_sha256: opcoes.vocabularioSha256,
    modelos,
    modo: topN === undefined ? "completo" : "endurecido",
    ...(topN !== undefined ? { top_n: topN } : {}),
    itens,
    secoes_sem_saida: semSaida,
    totais,
  };
}

/** JSON determinístico (2 espaços, LF no fim, campos em ordem fixa). */
export function serializar(consolidacao: Consolidacao): string {
  return `${JSON.stringify(consolidacao, null, 2)}\n`;
}

// ================================ principal ================================

const RAIZ = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const ARQUIVO_VOCABULARIO = path.join(RAIZ, "data", "mapa-ia", "temas-vocabulario.yaml");
const ARQUIVO_SECOES = path.join(RAIZ, "data", "mapa-ia", "robertson-secoes.yaml");
const ARQUIVO_SAIDA = path.join(RAIZ, "data", "mapa-ia", "temas.json");

const TOP_N_PADRAO = 3; // o endurecimento do plano 23 (critérios-temas.yaml, top_n: 3)

function modoConsolidar(pastaA: string, pastaB: string, topN?: number): number {
  const vocabulario = interpretarVocabularioYaml(readFileSync(ARQUIVO_VOCABULARIO, "utf8"));
  const { secoes } = interpretarYaml(readFileSync(ARQUIVO_SECOES, "utf8"));
  const conhecidas = new Set(secoes.map((secao) => secao.id));

  // valida ANTES de consolidar (reusa validarSaida por lerSaidasDaPasta); rejeitado não entra
  const ladoA = lerSaidasDaPasta(pastaA, vocabulario, conhecidas);
  const ladoB = lerSaidasDaPasta(pastaB, vocabulario, conhecidas);
  for (const rejeitada of [...ladoA.rejeitadas, ...ladoB.rejeitadas])
    console.error(`REPROVADO ${rejeitada.arquivo}: ${rejeitada.erros.join("; ")}`);
  if (ladoA.rejeitadas.length > 0 || ladoB.rejeitadas.length > 0) {
    console.log(
      `${pastaA}: ${ladoA.rejeitadas.length} rejeitados · ${pastaB}: ${ladoB.rejeitadas.length} rejeitados — nada consolidado`,
    );
    return 1;
  }

  const sha256 = createHash("sha256").update(readFileSync(ARQUIVO_VOCABULARIO)).digest("hex");
  const consolidacao = consolidar(ladoA.validas, ladoB.validas, {
    vocabularioSha256: sha256,
    ...(topN !== undefined ? { endurecido: { topN } } : {}),
  });
  writeFileSync(ARQUIVO_SAIDA, serializar(consolidacao), "utf8");
  console.log(
    `${path.basename(pastaA)} x ${path.basename(pastaB)}: ${consolidacao.totais.secoes} seções, ` +
      `${consolidacao.totais.concordam} concordam, ${consolidacao.totais.discordam} discordam, ` +
      `${consolidacao.totais.secoes_sem_saida} seções sem saída → ${ARQUIVO_SAIDA}`,
  );
  return 0;
}

// Só roda quando invocado direto (tsx scripts/mapa/temas-consolidar.ts); importado pelo teste e
// pelo plano 23 (medir-temas), é só módulo.
if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const args = process.argv.slice(2);
  const executar = (): number => {
    if (args[0] === "--consolidar" && (args.length === 3 || args.length === 4)) {
      const topN = args[3] === "--endurecido" ? TOP_N_PADRAO : undefined;
      if (args.length === 4 && args[3] !== "--endurecido") return 2;
      return modoConsolidar(path.resolve(args[1] ?? ""), path.resolve(args[2] ?? ""), topN);
    }
    return 2;
  };
  try {
    const codigo = executar();
    if (codigo === 2)
      console.error(
        "uso: pnpm exec tsx scripts/mapa/temas-consolidar.ts --consolidar <pastaA> <pastaB> [--endurecido]",
      );
    process.exit(codigo);
  } catch (erro) {
    console.error(`temas-consolidar falhou: ${(erro as Error).message}`);
    process.exit(1);
  }
}
