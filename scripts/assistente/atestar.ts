// `atestar` (plano 04-43, ASST-13, AD-07, D-28, D-29): o gerador do atestado PÚBLICO `data/assistente-aprovacao.json`. Só escreve a
// partir de uma execução do portão que cumpre TODAS as exigências abaixo; qualquer falha recusa com a regra nomeada (exit 2) e não
// escreve nada. O que o arquivo afirma é RECOMPUTADO aqui por `avaliar` (resultados da execução + auditoria + critérios do commit
// limpo): nunca se lê o veredito que o JSON da execução traz.
//
// Exigências, na ordem: caminhos privados fora do produto; execução legível e atestável (`execucaoAtestavel`: motor `assistente`,
// `modelo` não nulo, `snapshot`, produto limpo, identidade do Acervo, versão de 64 hex); as 40 perguntas da metade RESERVADA;
// critérios commitados e limpos, iguais aos da execução (commit e hash); `git_sha` = HEAD limpo do produto; `versao_instrucoes` =
// a calculada pelo código deste commit; auditoria presente, da MESMA execução, de revisor de outra família que a do autor, com o
// relatório dele em disco (hash igual) e a amostra exatamente a que `escolherAmostra` recomputa; as quatro métricas aprovadas.
// O arquivo público traz só ids, hashes e contagens (esquema estrito do 04-23b); o caminho e o texto da execução nunca entram.
// Saídas: 0 escrito ou já igual · 2 recusa (regra) · 1 falha.

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  writeSync,
} from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import {
  chaveDaAprovacao,
  type EntradaDeAprovacao,
  esquemaDaAprovacao,
} from "../../src/modules/assistente/aprovacao";
import {
  blindarSaidaDoProcesso,
  CRITERIOS_PADRAO,
  esquemaExecucao,
  execucaoAtestavel,
  RAIZ_DO_PRODUTO,
  rodarComando,
  saidaDentroDoProduto,
  verificarCriterios,
} from "./arnes";
import {
  AUTOR_FAMILIA,
  escolherAmostra,
  familiaDoRevisor,
  hashDoRelatorio,
  lerAuditoria,
  lerExecucaoPrivada,
} from "./auditar";
import {
  type AfirmacaoParaAvaliar,
  avaliar,
  type PerguntaParaAvaliar,
  type ResultadoParaAvaliar,
} from "./avaliar";

/** O tamanho da metade reservada do gabarito (D-28). */
export const PERGUNTAS_RESERVADAS = 40;
export const SAIDA_PADRAO_DO_ATESTADO = path.join(
  RAIZ_DO_PRODUTO,
  "data",
  "assistente-aprovacao.json",
);

export type OpcoesDeAtestar = {
  /** JSON da execução (privado). */
  execucao: string;
  /** `auditoria-<execução>.json` (privado). */
  auditoria: string;
  /** O relatório do revisor de outra família, em disco. */
  relatorio: string;
  /** Arquivo de critérios (commitado e limpo). */
  criterios: string;
  /** O atestado público a escrever/mesclar. */
  saida: string;
  raizDoProduto?: string;
  /** A versão de instruções calculada pelo código deste commit (padrão: `versaoDeInstrucoesDoApp()`). */
  versaoDeInstrucoes?: () => string | Promise<string>;
  /** O HEAD do produto, ou `null` se sujo/indeterminado (padrão: git). */
  headDoProduto?: () => string | null;
};

type Saida = { codigo: 0 | 1 | 2; linhas: string[] };
const recusa = (regra: string): Saida => ({ codigo: 2, linhas: [`RECUSADO: ${regra}`] });
const sha256 = (d: string | Buffer) => createHash("sha256").update(d).digest("hex");

function headLimpoDoProduto(raiz: string): string | null {
  const env = {} as NodeJS.ProcessEnv;
  for (const [k, v] of Object.entries(process.env))
    if (!k.toUpperCase().startsWith("GIT_")) env[k] = v;
  env.GIT_OPTIONAL_LOCKS = "0";
  const rodar = (a: string[]): string | null => {
    try {
      return execFileSync("git", ["-C", raiz, "-c", "core.fsmonitor=false", ...a], {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
        env,
        timeout: 30_000,
      });
    } catch {
      return null;
    }
  };
  const head = rodar(["rev-parse", "HEAD"])?.trim();
  const status = rodar(["status", "--porcelain"]);
  const flags = rodar(["ls-files", "-v"]);
  if (head === undefined || !/^[0-9a-f]{40,64}$/.test(head) || status === null || flags === null)
    return null;
  if (status !== "" || /^[a-zS] /m.test(flags)) return null;
  return head;
}

async function versaoPadrao(): Promise<string> {
  const { versaoDeInstrucoesDoApp } = await import("../../src/modules/assistente/perguntar-do-app");
  return versaoDeInstrucoesDoApp();
}

function contagens(a: ReturnType<typeof avaliar>, auditadas: number): Record<string, number> {
  return {
    citacao_inventada: a.citacaoInventada.contagem,
    afirmacoes: a.afirmacoesComCitacaoValida.denominador,
    afirmacoes_validas: a.afirmacoesComCitacaoValida.numerador,
    sem_resposta: a.recusasDasSemResposta.denominador,
    sem_resposta_recusadas: a.recusasDasSemResposta.numerador,
    com_resposta: a.corretasNasComResposta.denominador,
    corretas: a.corretasNasComResposta.numerador,
    amostra_auditada: auditadas,
  };
}

export async function atestar(op: OpcoesDeAtestar): Promise<Saida> {
  const raiz = op.raizDoProduto ?? RAIZ_DO_PRODUTO;

  // 1. nada privado dentro do produto público
  for (const c of [op.execucao, op.auditoria, op.relatorio])
    if (
      saidaDentroDoProduto(path.resolve(c), raiz) ||
      saidaDentroDoProduto(path.resolve(c), RAIZ_DO_PRODUTO)
    )
      return recusa("caminho-privado-dentro-do-produto");

  // 2. a execução, atestável
  const lida = lerExecucaoPrivada(op.execucao);
  if (!lida.ok) return recusa(lida.regra);
  const e = esquemaExecucao.parse(lida.execucao);
  const atestavel = execucaoAtestavel(e);
  if (!atestavel.ok) return recusa(atestavel.regra);
  if (e.modelo === null || e.versao_instrucoes === null || e.acervo_identidade === undefined)
    return recusa("execucao-incompleta");

  // 3. as 40 da metade reservada
  if (e.resultados.some((r) => r.grupo !== "reservado")) return recusa("grupo-nao-reservado");
  if (e.resultados.length !== PERGUNTAS_RESERVADAS || e.n_perguntas !== PERGUNTAS_RESERVADAS)
    return recusa("reservado-incompleto");

  // 4. critérios commitados e limpos, os mesmos da execução
  const criterios = verificarCriterios(op.criterios);
  if (!criterios.ok) return recusa(`criterios-${criterios.regra}`);
  if (criterios.fixados.commit !== e.criterios_commit) return recusa("criterios-commit-diferente");
  if (criterios.fixados.sha256 !== e.criterios_sha256) return recusa("criterios-hash-diferente");

  // 5. o código é o desta execução
  const head = (op.headDoProduto ?? (() => headLimpoDoProduto(raiz)))();
  if (head === null) return recusa("head-indeterminado");
  if (head !== e.git_sha) return recusa("git-sha-diferente-do-head");
  let versao: string;
  try {
    versao = await (op.versaoDeInstrucoes ?? versaoPadrao)();
  } catch {
    return recusa("versao-de-instrucoes-indisponivel");
  }
  if (versao !== e.versao_instrucoes) return recusa("versao-de-instrucoes-diferente");

  // 6. a auditoria por outra família
  let textoAuditoria: string;
  try {
    textoAuditoria = readFileSync(op.auditoria, "utf8");
  } catch {
    return recusa("auditoria-ausente");
  }
  const au = lerAuditoria(textoAuditoria);
  if (!au.ok) return recusa("auditoria-invalida");
  const a = au.auditoria;
  if (a.execucao_id !== e.execucao_id || a.execucao_sha256 !== lida.sha256)
    return recusa("auditoria-de-outra-execucao");
  const familia = familiaDoRevisor(a.revisor);
  if (familia === null) return recusa("revisor-de-familia-desconhecida");
  if (familia === AUTOR_FAMILIA) return recusa("revisor-da-familia-do-autor");
  const hashRelatorio = hashDoRelatorio(op.relatorio);
  if (hashRelatorio === null) return recusa("relatorio-ausente-ou-vazio");
  if (hashRelatorio !== a.relatorio_sha256) return recusa("relatorio-diferente");
  const esperada = escolherAmostra(e);
  const ids = a.vereditos.map((v) => v.id);
  if (
    a.semente !== e.execucao_id ||
    esperada.length === 0 ||
    ids.length !== esperada.length ||
    new Set(ids).size !== ids.length ||
    esperada.some((id) => !ids.includes(id))
  )
    return recusa("amostra-diferente");

  // 7. as métricas, RECOMPUTADAS
  const perguntas: PerguntaParaAvaliar[] = e.resultados.map((r) => ({
    id: r.id,
    tem_resposta: r.tem_resposta,
    fontes_esperadas: r.posicoes_esperados.map((x) => ({ slug: x.slug, ref: x.ref })),
    categoria: r.categoria,
  }));
  const resultados: ResultadoParaAvaliar[] = e.resultados.flatMap((r) =>
    r.resposta === undefined
      ? []
      : [
          {
            id: r.id,
            recusou: r.resposta.recusou,
            auditada: false,
            ...(r.resposta.tratadaComoPessoal !== undefined
              ? { tratadaComoPessoal: r.resposta.tratadaComoPessoal }
              : {}),
            ...(r.resposta.avisoFixo !== undefined ? { avisoFixo: r.resposta.avisoFixo } : {}),
            afirmacoes: r.resposta.afirmacoes.map(
              (x): AfirmacaoParaAvaliar => ({
                veredito: x.aceita
                  ? { aceita: true, trechosUsados: [] }
                  : ({ aceita: false, motivo: x.motivo ?? "duvida" } as never),
                fontesCitadas: x.fontes_citadas,
              }),
            ),
          },
        ],
  );
  const avaliacao = avaliar({
    resultados,
    perguntas,
    criterios: criterios.fixados.criterios,
    auditoria: new Map(a.vereditos.map((v) => [v.id, v.veredito] as const)),
    exigirAuditoria: true,
  });
  if (avaliacao.problemas.length > 0) return recusa("problema-de-resultado");
  const falhas: [string, string][] = [
    ["citacao_inventada", avaliacao.citacaoInventada.estado],
    ["afirmacoes", avaliacao.afirmacoesComCitacaoValida.estado],
    ["recusas", avaliacao.recusasDasSemResposta.estado],
    ["corretas", avaliacao.corretasNasComResposta.estado],
  ];
  for (const [nome, estado] of falhas) {
    if (estado === "REPROVA") return recusa(`metrica-reprova: ${nome}`);
    if (estado !== "CUMPRE") return recusa(`metrica-indeterminada: ${nome}`);
  }

  // 8. a entrada pública e a mescla
  const entrada: EntradaDeAprovacao = {
    motor: e.motor,
    modelo: e.modelo,
    versao_instrucoes: e.versao_instrucoes,
    execucao_sha256: lida.sha256,
    criterios_commit: criterios.fixados.commit,
    criterios_sha256: criterios.fixados.sha256,
    acervo_identidade: e.acervo_identidade,
    aprovado: true,
    metricas: contagens(avaliacao, ids.length),
  };
  let existentes: EntradaDeAprovacao[] = [];
  let bytesAntes: string | null = null;
  if (existsSync(op.saida)) {
    try {
      bytesAntes = readFileSync(op.saida, "utf8");
      const r = esquemaDaAprovacao.safeParse(JSON.parse(bytesAntes));
      if (!r.success) return recusa("arquivo-existente-invalido");
      existentes = r.data;
    } catch {
      return recusa("arquivo-existente-invalido");
    }
  }
  const chave = chaveDaAprovacao(entrada);
  const indice = existentes.findIndex((x) => chaveDaAprovacao(x) === chave);
  const mesclado =
    indice < 0 ? [...existentes, entrada] : existentes.map((x, i) => (i === indice ? entrada : x));
  const validado = esquemaDaAprovacao.safeParse(mesclado);
  if (!validado.success) return recusa("atestado-fora-do-esquema");
  const conteudo = `${JSON.stringify(validado.data, null, 2)}\n`;
  if (bytesAntes === conteudo)
    return { codigo: 0, linhas: ["OK: atestado ja-igual (nada escrito)"] };

  const temporario = `${op.saida}.${sha256(`${Date.now()}${Math.random()}`).slice(0, 12)}.tmp`;
  try {
    mkdirSync(path.dirname(op.saida), { recursive: true });
    const fd = openSync(temporario, "wx", 0o644);
    try {
      writeSync(fd, conteudo);
    } finally {
      closeSync(fd);
    }
    renameSync(temporario, op.saida);
  } catch {
    rmSync(temporario, { force: true });
    return { codigo: 1, linhas: ["FALHA: o atestado não pôde ser escrito (detalhe omitido)"] };
  }
  return {
    codigo: 0,
    linhas: [`OK: atestado escrito (${validado.data.length} aprovações no arquivo)`],
  };
}

// ───────────────────────────────────────── linha de comando ─────────────────────────────────────────

const USO =
  "uso: atestar --execucao <json> --auditoria <json> --relatorio <md> [--criterios <yaml>] [--saida <json>]";

export async function main(argumentos: readonly string[]): Promise<number> {
  const o: Record<string, string> = {};
  for (let i = 0; i < argumentos.length; i += 2) {
    const k = argumentos[i];
    const v = argumentos[i + 1];
    if (k === undefined || !k.startsWith("--") || v === undefined) {
      console.log(USO);
      return 2;
    }
    o[k.slice(2)] = v;
  }
  if (!o.execucao || !o.auditoria || !o.relatorio) {
    console.log(USO);
    return 2;
  }
  const r = await atestar({
    execucao: path.resolve(o.execucao),
    auditoria: path.resolve(o.auditoria),
    relatorio: path.resolve(o.relatorio),
    criterios: o.criterios ? path.resolve(o.criterios) : CRITERIOS_PADRAO,
    saida: o.saida ? path.resolve(o.saida) : SAIDA_PADRAO_DO_ATESTADO,
  });
  for (const l of r.linhas) console.log(l);
  return r.codigo;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const sair = (codigo: number) => process.exit(codigo);
  blindarSaidaDoProcesso(sair);
  rodarComando(() => main(process.argv.slice(2)), { sair });
}
