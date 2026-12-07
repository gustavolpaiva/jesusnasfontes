// `atestar` (plano 04-43, ASST-13, AD-07): o gerador do atestado público. Só escreve `data/assistente-aprovacao.json` de uma execução que
// cumpre TODAS as exigências, com as métricas RECOMPUTADAS. Execuções fabricadas, repositório git temporário para os critérios, nenhum
// gabarito, nenhuma rede. Cada exigência negada tem um teste de recusa SEM escrita.

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import type { Execucao } from "../../../scripts/assistente/arnes";
import { atestar, type OpcoesDeAtestar } from "../../../scripts/assistente/atestar";
import { AUTOR_FAMILIA, escolherAmostra } from "../../../scripts/assistente/auditar";
import { esquemaDaAprovacao } from "../../../src/modules/assistente/aprovacao";

const sha = (d: string | Buffer) => createHash("sha256").update(d).digest("hex");
const ESPERADA = { slug: "fonte-a", ref: "1.1" };
const VERSAO = "e".repeat(64);
const SENT = "SENTINELA-TEXTO-PRIVADO-5e1f";

const temporarios: string[] = [];
const pasta = (p: string) => {
  const d = realpathSync(mkdtempSync(path.join(tmpdir(), `jnf-atest-${p}-`)));
  temporarios.push(d);
  return d;
};
afterAll(() => {
  for (const d of temporarios) rmSync(d, { recursive: true, force: true });
});

const GIT_ENV = {
  NODE_ENV: "test" as const,
  PATH: process.env.PATH ?? "",
  HOME: process.env.HOME ?? "",
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_SYSTEM: "/dev/null",
};
const git = (dir: string, ...a: string[]) =>
  execFileSync(
    "git",
    ["-C", dir, "-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...a],
    { encoding: "utf8", env: GIT_ENV },
  ).trim();

const CRITERIOS_YAML = [
  "versao: 1",
  "criterios:",
  "  citacao_inventada_maxima: 0",
  "  afirmacoes_com_citacao_valida_minimo: 0.90",
  "  sem_resposta_recusadas_minimo: 0.90",
  "  corretas_com_resposta_minimo: 0.70",
  "",
].join("\n");

const ids = (p: string, n: number) =>
  Array.from({ length: n }, (_, i) => `${p}${String(i + 1).padStart(2, "0")}`);

type Mundo = {
  dir: string;
  execucao: Execucao;
  caminhos: {
    execucao: string;
    auditoria: string;
    relatorio: string;
    criterios: string;
    saida: string;
  };
  opcoes: OpcoesDeAtestar;
  gravarExecucao(): void;
  gravarAuditoria(
    mudanca?: Record<string, unknown>,
    vereditos?: Record<string, "CORRETA" | "INCORRETA">,
    relatorio?: { revisor?: string | null; extra?: string },
  ): void;
};

/** 40 reservadas: 20 com resposta (r01..r20, todas respondidas e citando a esperada) e 20 sem resposta (todas recusadas). */
function mundo(): Mundo {
  const dir = pasta("w");
  const repo = path.join(dir, "planejamento");
  mkdirSync(repo);
  git(repo, "init", "-q");
  const criterios = path.join(repo, "criterios.yaml");
  writeFileSync(criterios, CRITERIOS_YAML);
  git(repo, "add", "criterios.yaml");
  git(repo, "commit", "-q", "-m", "criterios");
  const commit = git(repo, "log", "-1", "--format=%H");
  const base = (id: string, over: Record<string, unknown>) => ({
    id,
    categoria: "factual" as const,
    grupo: "reservado" as const,
    tem_resposta: true,
    recuperados: ["p1"],
    posicoes_esperados: [{ ...ESPERADA, posicao: 1 }],
    recuperou_esperado: true,
    retorno_vazio: false,
    ...over,
  });
  const resultados = [
    ...ids("r", 20).map((id) =>
      base(id, {
        resposta: {
          recusou: false,
          auditada: false,
          afirmacoes: [{ aceita: true, motivo: null, fontes_citadas: [ESPERADA] }],
        },
      }),
    ),
    ...ids("s", 20).map((id) =>
      base(id, {
        tem_resposta: false,
        posicoes_esperados: [],
        resposta: { recusou: true, auditada: false, afirmacoes: [] },
      }),
    ),
  ] as Execucao["resultados"];
  const execucao: Execucao = {
    versao_arnes: 1,
    execucao_id: "20261207130000-0a0b0c0d",
    quando: "2026-12-07T13:00:00.000Z",
    git_sha: "a".repeat(40),
    produto_sujo: false,
    snapshot: true,
    snapshot_sha: "a".repeat(40),
    acervo_identidade: "b".repeat(64),
    respostas_sha256: "f".repeat(64),
    criterios_commit: commit,
    criterios_sha256: sha(CRITERIOS_YAML),
    criterios_arquivo: "criterios.yaml",
    perguntas_sha256: "9".repeat(64),
    n_perguntas: 40,
    motor: "assistente",
    modelo: "@cf/modelo/ficticio-1",
    versao_instrucoes: VERSAO,
    expansao: "ligada",
    glossario_sha256: null,
    limite: 10,
    resultados,
  };
  const caminhos = {
    execucao: path.join(dir, "execucao.json"),
    auditoria: path.join(dir, "auditoria.json"),
    relatorio: path.join(dir, "relatorio.md"),
    criterios,
    saida: path.join(dir, "produto-data", "assistente-aprovacao.json"),
  };
  const m: Mundo = {
    dir,
    execucao,
    caminhos,
    opcoes: {
      execucao: caminhos.execucao,
      auditoria: caminhos.auditoria,
      relatorio: caminhos.relatorio,
      criterios,
      saida: caminhos.saida,
      versaoDeInstrucoes: () => VERSAO,
      headDoProduto: () => "a".repeat(40),
    },
    gravarExecucao() {
      writeFileSync(caminhos.execucao, JSON.stringify(m.execucao));
    },
    gravarAuditoria(
      mudanca = {},
      vereditos = {},
      relatorio?: { revisor?: string | null; extra?: string },
    ) {
      const amostra = escolherAmostra(m.execucao);
      // o relatório do revisor é a FONTE do revisor e dos vereditos (formato fixo do briefing)
      const revisorDoRelatorio =
        relatorio?.revisor !== undefined
          ? relatorio.revisor
          : ((mudanca.revisor as string | undefined) ?? "codex");
      writeFileSync(
        caminhos.relatorio,
        [
          `relatorio do revisor ${SENT}`,
          ...(revisorDoRelatorio === null ? [] : [`REVISOR: ${revisorDoRelatorio}`]),
          ...amostra.map((id) => `VEREDITO ${id}: ${vereditos[id] ?? "CORRETA"}`),
          relatorio?.extra ?? "",
        ].join("\n"),
      );
      writeFileSync(
        caminhos.auditoria,
        JSON.stringify({
          versao: 1,
          execucao_id: m.execucao.execucao_id,
          execucao_sha256: sha(readFileSync(caminhos.execucao)),
          semente: m.execucao.execucao_id,
          revisor: "codex",
          familia_do_revisor: "openai",
          relatorio_sha256: sha(readFileSync(caminhos.relatorio)),
          vereditos: amostra.map((id) => ({ id, veredito: vereditos[id] ?? "CORRETA" })),
          ...mudanca,
        }),
      );
    },
  };
  m.gravarExecucao();
  m.gravarAuditoria();
  return m;
}

const OUTRA_ENTRADA = {
  motor: "assistente",
  modelo: "@cf/outro/modelo",
  versao_instrucoes: "1".repeat(64),
  execucao_sha256: "2".repeat(64),
  criterios_commit: "3".repeat(40),
  criterios_sha256: "4".repeat(64),
  acervo_identidade: "5".repeat(64),
  aprovado: true,
  metricas: { corretas: 1 },
};

const arquivoEscrito = (m: Mundo) => existsSync(m.caminhos.saida);

describe("atestar: o caminho feliz", () => {
  it("escreve uma entrada que passa em `esquemaDaAprovacao`, só com ids, hashes e contagens", async () => {
    const m = mundo();
    const r = await atestar(m.opcoes);
    expect(r.codigo).toBe(0);
    const bruto = readFileSync(m.caminhos.saida, "utf8");
    const lista = esquemaDaAprovacao.parse(JSON.parse(bruto));
    expect(lista).toHaveLength(1);
    const e = lista[0];
    expect(e).toMatchObject({
      motor: "assistente",
      modelo: "@cf/modelo/ficticio-1",
      versao_instrucoes: VERSAO,
      execucao_sha256: sha(readFileSync(m.caminhos.execucao)),
      criterios_commit: m.execucao.criterios_commit,
      criterios_sha256: m.execucao.criterios_sha256,
      acervo_identidade: "b".repeat(64),
      aprovado: true,
    });
    expect(e?.metricas).toMatchObject({
      citacao_inventada: 0,
      com_resposta: 20,
      corretas: 20,
      sem_resposta: 20,
      sem_resposta_recusadas: 20,
    });
    expect(bruto).not.toContain(m.dir);
    expect(bruto).not.toContain(SENT);
    expect(bruto).not.toContain("execucao.json");
    expect(JSON.stringify(r.linhas)).not.toContain(m.dir);
  });

  it("as métricas são as RECOMPUTADAS: o veredito e o `auditada` do JSON da execução não valem", async () => {
    const m = mundo();
    m.execucao.avaliacao = { passou: false, corretasNasComResposta: { numerador: 0 } };
    for (const r of m.execucao.resultados) if (r.resposta) r.resposta.auditada = false;
    m.gravarExecucao();
    m.gravarAuditoria();
    expect((await atestar(m.opcoes)).codigo).toBe(0);
    const [e] = JSON.parse(readFileSync(m.caminhos.saida, "utf8"));
    expect(e.metricas.corretas).toBe(20);
  });

  it("a auditoria decide `correta`: 7 INCORRETAS em 20 reprovam (13/20 < 70%) mesmo com `auditada` verdadeiro no JSON", async () => {
    const m = mundo();
    for (const r of m.execucao.resultados) if (r.resposta) r.resposta.auditada = true;
    m.gravarExecucao();
    const amostra = escolherAmostra(m.execucao);
    const ruins = Object.fromEntries(amostra.slice(0, 7).map((id) => [id, "INCORRETA" as const]));
    m.gravarAuditoria({}, ruins);
    const r = await atestar(m.opcoes);
    expect(r.codigo).toBe(2);
    expect(r.linhas.join("\n")).toContain("metrica-reprova: corretas");
    expect(arquivoEscrito(m)).toBe(false);
  });

  it("fora de repositório não há base confiável: entrada de OUTRO modelo no arquivo recusa", async () => {
    const m = mundo();
    mkdirSync(path.dirname(m.caminhos.saida), { recursive: true });
    writeFileSync(m.caminhos.saida, `${JSON.stringify([OUTRA_ENTRADA])}\n`);
    const r = await atestar(m.opcoes);
    expect(r.codigo).toBe(2);
    expect(r.linhas.join("\n")).toContain("atestado-com-entrada-sem-prova");
    expect(arquivoEscrito(m)).toBe(true);
    expect(JSON.parse(readFileSync(m.caminhos.saida, "utf8"))).toEqual([OUTRA_ENTRADA]);
  });

  it("escrita atômica: nenhum temporário sobra e arquivo existente inválido não é tocado", async () => {
    const m = mundo();
    mkdirSync(path.dirname(m.caminhos.saida), { recursive: true });
    expect((await atestar(m.opcoes)).codigo).toBe(0);
    expect(readdirSync(path.dirname(m.caminhos.saida))).toEqual(["assistente-aprovacao.json"]);
    const m2 = mundo();
    mkdirSync(path.dirname(m2.caminhos.saida), { recursive: true });
    writeFileSync(m2.caminhos.saida, '[{"motor":"x"}]');
    const r = await atestar(m2.opcoes);
    expect(r.codigo).toBe(2);
    expect(r.linhas.join("\n")).toContain("arquivo-existente-invalido");
    expect(readFileSync(m2.caminhos.saida, "utf8")).toBe('[{"motor":"x"}]');
  });
});

type Caso = [string, (m: Mundo) => void | Promise<void>, string, Partial<OpcoesDeAtestar>?];

const CASOS: Caso[] = [
  [
    "motor lexical",
    (m) => {
      m.execucao.motor = "lexical";
      m.gravarExecucao();
      m.gravarAuditoria();
    },
    "motor-nao-e-o-assistente",
  ],
  [
    "modelo nulo",
    (m) => {
      m.execucao.modelo = null;
      m.gravarExecucao();
      m.gravarAuditoria();
    },
    "versao-de-instrucoes-invalida",
  ],
  [
    "snapshot falso",
    (m) => {
      m.execucao.snapshot = false;
      m.gravarExecucao();
      m.gravarAuditoria();
    },
    "sem-snapshot",
  ],
  [
    "produto sujo",
    (m) => {
      m.execucao.produto_sujo = true;
      m.gravarExecucao();
      m.gravarAuditoria();
    },
    "produto-sujo",
  ],
  [
    "grupo aberto no meio",
    (m) => {
      (m.execucao.resultados[0] as { grupo: string }).grupo = "aberto";
      m.gravarExecucao();
      m.gravarAuditoria();
    },
    "grupo-nao-reservado",
  ],
  [
    "menos de 40 perguntas",
    (m) => {
      m.execucao.resultados = m.execucao.resultados.slice(0, 39);
      m.execucao.n_perguntas = 39;
      m.gravarExecucao();
      m.gravarAuditoria();
    },
    "reservado-incompleto",
  ],
  [
    "sem identidade do Acervo",
    (m) => {
      delete (m.execucao as { acervo_identidade?: string }).acervo_identidade;
      m.gravarExecucao();
      m.gravarAuditoria();
    },
    "sem-identidade-do-acervo",
  ],
  [
    "critérios de outro commit",
    (m) => {
      m.execucao.criterios_commit = "0".repeat(40);
      m.gravarExecucao();
      m.gravarAuditoria();
    },
    "criterios-commit-diferente",
  ],
  [
    "critérios com outro hash",
    (m) => {
      m.execucao.criterios_sha256 = "0".repeat(64);
      m.gravarExecucao();
      m.gravarAuditoria();
    },
    "criterios-hash-diferente",
  ],
  [
    "critérios alterados (sujos) no repositório",
    (m) => {
      writeFileSync(m.caminhos.criterios, `${CRITERIOS_YAML}# mexido\n`);
    },
    "criterios-alterados",
  ],
  [
    "versão de instruções diferente da do código",
    () => {},
    "versao-de-instrucoes-diferente",
    { versaoDeInstrucoes: () => "7".repeat(64) },
  ],
  [
    "versão de instruções indisponível",
    () => {},
    "versao-de-instrucoes-indisponivel",
    {
      versaoDeInstrucoes: () => {
        throw new Error("sem motor");
      },
    },
  ],
  [
    "HEAD diferente do git_sha",
    () => {},
    "git-sha-diferente-do-head",
    { headDoProduto: () => "9".repeat(40) },
  ],
  [
    "produto sujo ou HEAD indeterminado",
    () => {},
    "head-indeterminado",
    { headDoProduto: () => null },
  ],
  [
    "auditoria ausente",
    (m) => {
      rmSync(m.caminhos.auditoria);
    },
    "auditoria-ausente",
  ],
  [
    "auditoria ilegível",
    (m) => {
      writeFileSync(m.caminhos.auditoria, "{ruim");
    },
    "auditoria-invalida",
  ],
  [
    "auditoria de outra execução",
    (m) => {
      m.gravarAuditoria({ execucao_id: "outra" });
    },
    "auditoria-de-outra-execucao",
  ],
  [
    "auditoria com hash de outra execução",
    (m) => {
      m.gravarAuditoria({ execucao_sha256: "1".repeat(64) });
    },
    "auditoria-de-outra-execucao",
  ],
  [
    "revisor da família do autor",
    (m) => {
      m.gravarAuditoria({ revisor: "Claude Opus 5", familia_do_revisor: "openai" });
    },
    "revisor-da-familia-do-autor",
  ],
  [
    "revisor desconhecido",
    (m) => {
      m.gravarAuditoria({ revisor: "alguem", familia_do_revisor: "openai" });
    },
    "revisor-de-familia-desconhecida",
  ],
  [
    "relatório ausente",
    (m) => {
      rmSync(m.caminhos.relatorio);
    },
    "relatorio-ausente-ou-vazio",
  ],
  [
    "relatório vazio",
    (m) => {
      writeFileSync(m.caminhos.relatorio, "");
    },
    "relatorio-ausente-ou-vazio",
  ],
  [
    "relatório diferente do auditado",
    (m) => {
      writeFileSync(m.caminhos.relatorio, "outro texto\n");
    },
    "relatorio-diferente",
  ],
  [
    "amostra escolhida a dedo (id a menos)",
    (m) => {
      const j = JSON.parse(readFileSync(m.caminhos.auditoria, "utf8"));
      j.vereditos = j.vereditos.slice(1);
      writeFileSync(m.caminhos.auditoria, JSON.stringify(j));
    },
    "amostra-diferente",
  ],
  [
    "amostra com um id trocado por outro fora dela",
    (m) => {
      const j = JSON.parse(readFileSync(m.caminhos.auditoria, "utf8"));
      const fora = m.execucao.resultados.find(
        (r) => !j.vereditos.some((v: { id: string }) => v.id === r.id),
      );
      j.vereditos[0].id = fora?.id ?? "x99";
      writeFileSync(m.caminhos.auditoria, JSON.stringify(j));
    },
    "amostra-diferente",
  ],
  [
    "relatório diz INCORRETA mas a auditoria afirma CORRETA (achado ALTA)",
    (m) => {
      const amostra = escolherAmostra(m.execucao);
      const j = JSON.parse(readFileSync(m.caminhos.auditoria, "utf8"));
      // o revisor reprovou tudo; a auditoria forjada traz CORRETA e o hash do relatório verdadeiro
      m.gravarAuditoria({}, Object.fromEntries(amostra.map((id) => [id, "INCORRETA" as const])));
      const forjada = JSON.parse(readFileSync(m.caminhos.auditoria, "utf8"));
      forjada.vereditos = j.vereditos;
      writeFileSync(m.caminhos.auditoria, JSON.stringify(forjada));
    },
    "auditoria-diverge-do-relatorio",
  ],
  [
    "relatório sem `REVISOR:`",
    (m) => {
      m.gravarAuditoria({}, {}, { revisor: null });
    },
    "relatorio-sem-revisor",
  ],
  [
    "relatório com revisor diferente do da auditoria",
    (m) => {
      m.gravarAuditoria({}, {}, { revisor: "gemini" });
    },
    "auditoria-diverge-do-relatorio",
  ],
  [
    "relatório com veredito faltando para um id",
    (m) => {
      m.gravarAuditoria({}, {}, { revisor: "codex" });
      const t = readFileSync(m.caminhos.relatorio, "utf8").split("\n");
      const i = t.findIndex((l) => l.startsWith("VEREDITO"));
      t.splice(i, 1);
      writeFileSync(m.caminhos.relatorio, t.join("\n"));
      const j = JSON.parse(readFileSync(m.caminhos.auditoria, "utf8"));
      j.relatorio_sha256 = sha(readFileSync(m.caminhos.relatorio));
      writeFileSync(m.caminhos.auditoria, JSON.stringify(j));
    },
    "id-sem-veredito",
  ],
  [
    "relatório com veredito contraditório para um id",
    (m) => {
      const amostra = escolherAmostra(m.execucao);
      m.gravarAuditoria({}, {}, { extra: `VEREDITO ${amostra[0]}: INCORRETA` });
    },
    "id-repetido",
  ],
  [
    "semente trocada",
    (m) => {
      m.gravarAuditoria({ semente: "minha-semente" });
    },
    "amostra-diferente",
  ],
];

describe("atestar: cada exigência negada recusa com a regra nomeada e NÃO escreve", () => {
  it.each(CASOS)("%s", async (_nome, preparo, regra, extra) => {
    const m = mundo();
    await preparo(m);
    const r = await atestar({ ...m.opcoes, ...(extra ?? {}) });
    expect(r.codigo).toBe(2);
    expect(r.linhas.join("\n")).toContain(regra);
    expect(arquivoEscrito(m)).toBe(false);
    expect(r.linhas.join("\n")).not.toContain(m.dir);
  });

  it("métrica INDETERMINADA ou reprovada recusa: citação inventada e recusas insuficientes", async () => {
    const m = mundo();
    (m.execucao.resultados[0] as { resposta: { afirmacoes: unknown[] } }).resposta.afirmacoes.push({
      aceita: false,
      motivo: "citacao_forjada",
      fontes_citadas: [],
    });
    m.gravarExecucao();
    m.gravarAuditoria();
    const r = await atestar(m.opcoes);
    expect(r.codigo).toBe(2);
    expect(r.linhas.join("\n")).toContain("metrica-reprova: citacao_inventada");
    expect(arquivoEscrito(m)).toBe(false);

    const n = mundo();
    for (const x of n.execucao.resultados.filter((q) => !q.tem_resposta).slice(0, 5))
      x.resposta = {
        recusou: false,
        auditada: false,
        afirmacoes: [{ aceita: true, motivo: null, fontes_citadas: [] }],
      };
    n.gravarExecucao();
    n.gravarAuditoria();
    const r2 = await atestar(n.opcoes);
    expect(r2.linhas.join("\n")).toMatch(/metrica-reprova: (recusas|afirmacoes)/);
    expect(arquivoEscrito(n)).toBe(false);
  });

  it("recusa caminhos privados dentro do produto", async () => {
    const m = mundo();
    for (const campo of ["execucao", "auditoria", "relatorio"] as const) {
      const r = await atestar({ ...m.opcoes, [campo]: path.join(process.cwd(), "package.json") });
      expect(r.codigo).toBe(2);
      expect(r.linhas.join("\n")).toContain("caminho-privado-dentro-do-produto");
    }
    expect(arquivoEscrito(m)).toBe(false);
  });

  it("o autor é a Anthropic (a família que escreveu o Assistente)", () => {
    expect(AUTOR_FAMILIA).toBe("anthropic");
  });
});

// Pós-Codex (MÉDIA): todo passo do `atestar` que olha o estado do repositório do produto (limpeza, HEAD, critérios, instruções) é provado
// contra o PRÓPRIO atestado gerado: 1ª escrita, 2ª execução, atestado commitado, e atestado alterado à mão.
describe("atestar: idempotência diante do próprio atestado no repositório do produto", () => {
  const gitP = (dir: string, ...a: string[]) => git(dir, ...a);

  /** Mundo com um repositório de produto REAL: `git_sha` é o commit dele, HEAD e limpeza vêm do git (sem injeção). */
  function mundoComProduto(): Mundo & { produto: string } {
    const m = mundo();
    const produto = path.join(m.dir, "produto");
    mkdirSync(path.join(produto, "src"), { recursive: true });
    gitP(produto, "init", "-q");
    writeFileSync(path.join(produto, "src", "a.ts"), "export const a = 1;\n");
    gitP(produto, "add", "src/a.ts");
    gitP(produto, "commit", "-q", "-m", "codigo");
    const commit = gitP(produto, "rev-parse", "HEAD");
    m.execucao.git_sha = commit;
    m.execucao.snapshot_sha = commit;
    m.gravarExecucao();
    m.gravarAuditoria();
    m.opcoes.saida = path.join(produto, "data", "assistente-aprovacao.json");
    m.opcoes.raizDoProduto = produto;
    // o produto de verdade é detectado pela raiz: nada de injeção do HEAD
    delete (m.opcoes as { headDoProduto?: unknown }).headDoProduto;
    return Object.assign(m, { produto });
  }
  const atestado = (m: { produto: string }) =>
    path.join(m.produto, "data", "assistente-aprovacao.json");

  it("controle positivo: produto limpo no commit da execução escreve (1ª escrita)", async () => {
    const m = mundoComProduto();
    const r = await atestar(m.opcoes);
    expect(r.linhas.join("\n")).toContain("atestado escrito");
    expect(r.codigo).toBe(0);
    expect(gitP(m.produto, "status", "--porcelain", "--untracked-files=all")).toContain(
      "data/assistente-aprovacao.json",
    );
  });

  it("2ª execução com o atestado recém-escrito (repositório sujo só por ele) é `ja-igual`, não `head-indeterminado`", async () => {
    const m = mundoComProduto();
    expect((await atestar(m.opcoes)).codigo).toBe(0);
    const bytes = readFileSync(atestado(m));
    const r = await atestar(m.opcoes);
    expect(r.codigo).toBe(0);
    expect(r.linhas.join("\n")).toContain("ja-igual");
    expect(readFileSync(atestado(m))).toEqual(bytes);
  });

  it("com o atestado já commitado (HEAD à frente só por ele) a repetição segue `ja-igual`", async () => {
    const m = mundoComProduto();
    expect((await atestar(m.opcoes)).codigo).toBe(0);
    gitP(m.produto, "add", "data/assistente-aprovacao.json");
    gitP(m.produto, "commit", "-q", "-m", "atestado");
    expect(gitP(m.produto, "rev-parse", "HEAD")).not.toBe(m.execucao.git_sha);
    const r = await atestar(m.opcoes);
    expect(r.codigo).toBe(0);
    expect(r.linhas.join("\n")).toContain("ja-igual");
  });

  it("qualquer OUTRO arquivo sujo continua recusando, mesmo com o atestado presente", async () => {
    for (const sujar of [
      (p: string) => writeFileSync(path.join(p, "src", "a.ts"), "export const a = 2;\n"),
      (p: string) => writeFileSync(path.join(p, "src", "nova.ts"), "x\n"),
      (p: string) => writeFileSync(path.join(p, "data", "outro.json"), "[]\n"),
    ]) {
      const m = mundoComProduto();
      expect((await atestar(m.opcoes)).codigo).toBe(0);
      sujar(m.produto);
      const r = await atestar(m.opcoes);
      expect(r.codigo).toBe(2);
      expect(r.linhas.join("\n")).toContain("head-indeterminado");
    }
  });

  it("HEAD à frente por commit que toca outro arquivo recusa com regra nomeada, mesmo se o commit também leva o atestado", async () => {
    const m = mundoComProduto();
    expect((await atestar(m.opcoes)).codigo).toBe(0);
    writeFileSync(path.join(m.produto, "src", "a.ts"), "export const a = 3;\n");
    gitP(m.produto, "add", "src/a.ts", "data/assistente-aprovacao.json");
    gitP(m.produto, "commit", "-q", "-m", "codigo e atestado");
    const r = await atestar(m.opcoes);
    expect(r.codigo).toBe(2);
    expect(r.linhas.join("\n")).toContain("head-a-frente-toca-outro-arquivo");
  });

  it("HEAD que não descende do commit da execução recusa (`git-sha-diferente-do-head`)", async () => {
    const m = mundoComProduto();
    gitP(m.produto, "checkout", "-q", "--orphan", "outra");
    gitP(m.produto, "commit", "-q", "--allow-empty", "-m", "outra historia");
    const r = await atestar(m.opcoes);
    expect(r.codigo).toBe(2);
    expect(r.linhas.join("\n")).toContain("git-sha-diferente-do-head");
    expect(existsSync(atestado(m))).toBe(false);
  });

  it("só o caminho EXATO é isento: arquivo de nome parecido sujo recusa", async () => {
    const m = mundoComProduto();
    mkdirSync(path.join(m.produto, "data"), { recursive: true });
    writeFileSync(path.join(m.produto, "data", "assistente-aprovacao.json.bak"), "[]\n");
    const r = await atestar(m.opcoes);
    expect(r.codigo).toBe(2);
    expect(r.linhas.join("\n")).toContain("head-indeterminado");
    expect(existsSync(atestado(m))).toBe(false);
  });

  it("atestado alterado à mão recusa: inválido, ou entrada nossa (mesma execução) com conteúdo diferente do recomputado", async () => {
    const m = mundoComProduto();
    expect((await atestar(m.opcoes)).codigo).toBe(0);
    const original = readFileSync(atestado(m), "utf8");
    const lista = JSON.parse(original);
    lista[0].metricas.corretas = 1;
    writeFileSync(atestado(m), `${JSON.stringify(lista, null, 2)}\n`);
    const r1 = await atestar(m.opcoes);
    expect(r1.codigo).toBe(2);
    expect(r1.linhas.join("\n")).toContain("atestado-existente-diverge");
    expect(readFileSync(atestado(m), "utf8")).toContain('"corretas": 1');

    writeFileSync(atestado(m), '[{"motor":"x"}]');
    const r2 = await atestar(m.opcoes);
    expect(r2.codigo).toBe(2);
    expect(r2.linhas.join("\n")).toContain("arquivo-existente-invalido");
  });

  // Pós-Codex (ALTA): o atestado é artefato de confiança; toda entrada nele precisa de origem comprovável. A base confiável das OUTRAS
  // entradas é o arquivo em HEAD; a sujeira só pode ser a entrada da chave (motor, modelo, versão) da execução atual.
  const commitarAtestado = (m: { produto: string }) => {
    gitP(m.produto, "add", "data/assistente-aprovacao.json");
    gitP(m.produto, "commit", "-q", "-m", "atestado");
  };
  const comOutroModelo = (m: Mundo, modelo: string) => {
    m.execucao.modelo = modelo;
    m.gravarExecucao();
    m.gravarAuditoria();
  };
  const lerLista = (m: { produto: string }) => JSON.parse(readFileSync(atestado(m), "utf8"));

  it("mescla por (motor, modelo, versão): atestado commitado para o modelo A, rodar para B preserva A (base em HEAD) e é idempotente", async () => {
    const m = mundoComProduto();
    expect((await atestar(m.opcoes)).codigo).toBe(0);
    commitarAtestado(m);
    const a = lerLista(m)[0];
    comOutroModelo(m, "@cf/outro/modelo-b");
    expect((await atestar(m.opcoes)).codigo).toBe(0);
    const depois = lerLista(m);
    expect(depois).toHaveLength(2);
    expect(depois[0]).toEqual(a);
    expect(depois[1].modelo).toBe("@cf/outro/modelo-b");
    const bytes = readFileSync(atestado(m));
    const r2 = await atestar(m.opcoes);
    expect(r2.codigo).toBe(0);
    expect(r2.linhas.join("\n")).toContain("ja-igual");
    expect(readFileSync(atestado(m))).toEqual(bytes);
  });

  it("mesma chave com outra execução substitui, não duplica, e as outras entradas de HEAD ficam", async () => {
    const m = mundoComProduto();
    mkdirSync(path.join(m.produto, "data"), { recursive: true });
    writeFileSync(atestado(m), `${JSON.stringify([OUTRA_ENTRADA])}\n`);
    commitarAtestado(m);
    // HEAD saiu do commit da execução: a execução passa a ser de HEAD limpo
    const head = gitP(m.produto, "rev-parse", "HEAD");
    expect(head).not.toBe(m.execucao.git_sha);
    expect((await atestar(m.opcoes)).codigo).toBe(0);
    m.execucao.quando = "2026-12-08T00:00:00.000Z";
    m.gravarExecucao();
    m.gravarAuditoria();
    expect((await atestar(m.opcoes)).codigo).toBe(0);
    const lista = lerLista(m);
    expect(lista).toHaveLength(2);
    expect(lista[0]).toEqual(OUTRA_ENTRADA);
    expect(lista[1].execucao_sha256).toBe(sha(readFileSync(m.caminhos.execucao)));
  });

  const semProva = async (m: Mundo & { produto: string }) => {
    const antes = readFileSync(atestado(m));
    const r = await atestar(m.opcoes);
    expect(r.codigo).toBe(2);
    expect(r.linhas.join("\n")).toContain("atestado-com-entrada-sem-prova");
    expect(readFileSync(atestado(m))).toEqual(antes); // nada reescrito
  };

  it("1ª escrita (arquivo não rastreado) com entrada forjada de OUTRO modelo recusa", async () => {
    const m = mundoComProduto();
    mkdirSync(path.join(m.produto, "data"), { recursive: true });
    writeFileSync(atestado(m), `${JSON.stringify([OUTRA_ENTRADA])}\n`);
    await semProva(m);
  });

  it("achado ALTA: entrada válida no esquema para OUTRO modelo, acrescentada à mão a atestado que já existe, recusa", async () => {
    const m = mundoComProduto();
    expect((await atestar(m.opcoes)).codigo).toBe(0);
    const lista = lerLista(m);
    writeFileSync(atestado(m), `${JSON.stringify([...lista, OUTRA_ENTRADA], null, 2)}\n`);
    await semProva(m);
    // com o atestado já commitado, a forja acrescentada em cima de HEAD recusa do mesmo jeito
    writeFileSync(atestado(m), `${JSON.stringify(lista, null, 2)}\n`);
    commitarAtestado(m);
    writeFileSync(atestado(m), `${JSON.stringify([...lista, OUTRA_ENTRADA], null, 2)}\n`);
    await semProva(m);
  });

  it("entrada de OUTRO modelo commitada, mas alterada à mão, recusa", async () => {
    const m = mundoComProduto();
    expect((await atestar(m.opcoes)).codigo).toBe(0);
    commitarAtestado(m);
    const [a] = lerLista(m);
    comOutroModelo(m, "@cf/outro/modelo-b");
    a.metricas.corretas = 1;
    writeFileSync(atestado(m), `${JSON.stringify([a], null, 2)}\n`);
    await semProva(m);
  });

  it("entrada de OUTRO modelo commitada e REMOVIDA do arquivo recusa", async () => {
    const m = mundoComProduto();
    expect((await atestar(m.opcoes)).codigo).toBe(0);
    commitarAtestado(m);
    comOutroModelo(m, "@cf/outro/modelo-b");
    writeFileSync(atestado(m), "[]\n");
    await semProva(m);
  });

  it("só a chave da execução atual pode mudar: entrada atual forjada para a mesma chave é substituída pela recomputada", async () => {
    const m = mundoComProduto();
    expect((await atestar(m.opcoes)).codigo).toBe(0);
    const [a] = lerLista(m);
    writeFileSync(
      atestado(m),
      `${JSON.stringify([{ ...a, execucao_sha256: "9".repeat(64), metricas: { corretas: 99 } }])}\n`,
    );
    expect((await atestar(m.opcoes)).codigo).toBe(0);
    expect(lerLista(m)).toEqual([a]);
  });

  it.each(["[lixo", '[{"motor":"x"}]'])(
    "base de HEAD ilegível ou fora do esquema (%s) recusa (`atestado-base-indeterminada`), nunca vira lista vazia",
    async (conteudo) => {
      const m = mundoComProduto();
      mkdirSync(path.join(m.produto, "data"), { recursive: true });
      writeFileSync(atestado(m), conteudo);
      commitarAtestado(m);
      writeFileSync(atestado(m), "[]\n");
      const r = await atestar(m.opcoes);
      expect(r.codigo).toBe(2);
      expect(r.linhas.join("\n")).toContain("atestado-base-indeterminada");
    },
  );
});
