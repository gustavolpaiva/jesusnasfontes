// `auditar` (plano 04-43, ASST-13, D-28, D-29): o briefing da amostra de "correta" para o revisor de OUTRA família e o registro do veredito dele.
// Tudo sintético, em pasta temporária: nenhum gabarito real, nenhuma rede. O texto de pergunta e de resposta (sentinelas) só pode existir no
// briefing 0600; nunca em saída, em console nem na auditoria.

import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Execucao } from "../../../scripts/assistente/arnes";
import {
  AUTOR_FAMILIA,
  escolherAmostra,
  familiaDoRevisor,
  lerAuditoria,
  preparar,
  registrar,
  TAMANHO_DA_AMOSTRA,
} from "../../../scripts/assistente/auditar";
import {
  avaliar,
  type Criterios,
  type PerguntaParaAvaliar,
  type ResultadoParaAvaliar,
} from "../../../scripts/assistente/avaliar";

const sha = (d: string | Buffer) => createHash("sha256").update(d).digest("hex");
const ESPERADA = { slug: "fonte-a", ref: "1.1" };
const OUTRA = { slug: "fonte-b", ref: "9.9" };
const SENT_PERGUNTA = "SENTINELA-PERGUNTA-7f3a";
const SENT_RESPOSTA = "SENTINELA-RESPOSTA-91bc";
const SENT_CITACAO = "SENTINELA-CITACAO-c20d";

const temporarios: string[] = [];
const pasta = (prefixo: string) => {
  const d = realpathSync(mkdtempSync(path.join(tmpdir(), `jnf-aud-${prefixo}-`)));
  temporarios.push(d);
  return d;
};
afterAll(() => {
  for (const d of temporarios) rmSync(d, { recursive: true, force: true });
});

const ids = (prefixo: string, n: number) =>
  Array.from({ length: n }, (_, i) => `${prefixo}${String(i + 1).padStart(2, "0")}`);

type Cenario = {
  execucao: Execucao;
  perguntasYaml: string;
  respostasJsonl: string;
};

/** `nCom` perguntas com resposta (r..), `nSem` sem resposta (s..); uma de cada defeito de candidata (z01 recusada, y01 cita outra, w01 aberta). */
function cenario(nCom = 5, nSem = 3, extra = true): Cenario {
  const com = ids("r", nCom);
  const sem = ids("s", nSem);
  const resultado = (id: string, over: Record<string, unknown> = {}) => ({
    id,
    categoria: "factual" as const,
    grupo: "reservado" as const,
    tem_resposta: true,
    recuperados: ["p1"],
    posicoes_esperados: [{ ...ESPERADA, posicao: 1 }],
    recuperou_esperado: true,
    retorno_vazio: false,
    resposta: {
      recusou: false,
      auditada: false,
      afirmacoes: [{ aceita: true, motivo: null, fontes_citadas: [ESPERADA] }],
    },
    ...over,
  });
  const resultados: Execucao["resultados"] = [
    ...com.map((id) => resultado(id)),
    ...sem.map((id) =>
      resultado(id, {
        tem_resposta: false,
        posicoes_esperados: [],
        resposta: { recusou: true, auditada: false, afirmacoes: [] },
      }),
    ),
  ];
  const perguntas = [
    ...com.map((id) => ({
      id,
      tem_resposta: true,
      grupo: "reservado",
      fontes_esperadas: [ESPERADA],
    })),
    ...sem.map((id) => ({ id, tem_resposta: false, grupo: "reservado", fontes_esperadas: [] })),
  ];
  const respostas = [...com];
  if (extra) {
    // z01: respondeu mas recusou; y01: cita outra fonte; w01: grupo aberto; v01: afirmação descartada que cita a esperada
    resultados.push(
      resultado("z01", { resposta: { recusou: true, auditada: false, afirmacoes: [] } }),
      resultado("y01", {
        resposta: {
          recusou: false,
          auditada: false,
          afirmacoes: [{ aceita: true, motivo: null, fontes_citadas: [OUTRA] }],
        },
      }),
      resultado("w01", { grupo: "aberto" }),
      resultado("v01", {
        resposta: {
          recusou: false,
          auditada: false,
          afirmacoes: [{ aceita: false, motivo: "nao_sustenta", fontes_citadas: [ESPERADA] }],
        },
      }),
    );
    for (const id of ["z01", "y01", "w01", "v01"])
      perguntas.push({
        id,
        tem_resposta: true,
        grupo: id === "w01" ? "aberto" : "reservado",
        fontes_esperadas: [ESPERADA],
      });
    respostas.push("y01", "w01", "v01");
  }
  const perguntasYaml = [
    "versao_formato: 1",
    "perguntas:",
    ...perguntas.flatMap((p) => [
      `  - id: ${p.id}`,
      `    pergunta: "${SENT_PERGUNTA} ${p.id}"`,
      `    tem_resposta: ${p.tem_resposta}`,
      `    grupo: ${p.grupo}`,
      "    categoria: factual",
      p.fontes_esperadas.length === 0
        ? "    fontes_esperadas: []"
        : `    fontes_esperadas: [{ slug: ${ESPERADA.slug}, ref: "${ESPERADA.ref}" }]`,
    ]),
  ].join("\n");
  const respostasJsonl = [
    JSON.stringify({ tipo: "cabecalho", aviso: "x" }),
    ...respostas.map((id) =>
      JSON.stringify({
        id,
        estado: "resposta",
        afirmacoes: [
          {
            texto: `${SENT_RESPOSTA} ${id}`,
            citacoes: [{ n: 1, paragrafoId: "p1", texto: `${SENT_CITACAO} ${id}` }],
          },
        ],
      }),
    ),
    ...sem.map((id) => JSON.stringify({ id, estado: "sem_fonte" })),
  ].join("\n");
  const execucao: Execucao = {
    versao_arnes: 1,
    execucao_id: "20261207120000-abcd1234",
    quando: "2026-12-07T12:00:00.000Z",
    git_sha: "a".repeat(40),
    produto_sujo: false,
    snapshot: true,
    snapshot_sha: "a".repeat(40),
    acervo_identidade: "b".repeat(64),
    respostas_sha256: sha(respostasJsonl),
    criterios_commit: "c".repeat(40),
    criterios_sha256: "d".repeat(64),
    criterios_arquivo: "x/criterios.yaml",
    perguntas_sha256: sha(perguntasYaml),
    n_perguntas: resultados.length,
    motor: "assistente",
    modelo: "modelo-ficticio",
    versao_instrucoes: "e".repeat(64),
    expansao: "ligada",
    glossario_sha256: null,
    limite: 10,
    resultados,
  };
  return { execucao, perguntasYaml, respostasJsonl };
}

type Arquivos = {
  dir: string;
  execucao: string;
  perguntas: string;
  respostas: string;
  briefing: string;
  saida: string;
  c: Cenario;
};

function montar(c: Cenario = cenario()): Arquivos {
  const dir = pasta("m");
  const a: Arquivos = {
    dir,
    execucao: path.join(dir, "execucao.json"),
    perguntas: path.join(dir, "perguntas.yaml"),
    respostas: path.join(dir, "respostas.jsonl"),
    briefing: path.join(dir, "briefing.md"),
    saida: path.join(dir, "auditorias"),
    c,
  };
  writeFileSync(a.execucao, JSON.stringify(c.execucao));
  writeFileSync(a.perguntas, c.perguntasYaml);
  writeFileSync(a.respostas, c.respostasJsonl);
  return a;
}

const opcoesDePreparar = (a: Arquivos) => ({
  execucao: a.execucao,
  perguntas: a.perguntas,
  respostas: a.respostas,
  briefing: a.briefing,
});

describe("escolher a amostra", () => {
  it("só candidatas: reservadas, com resposta, respondidas, com afirmação ACEITA citando uma esperada", () => {
    const { execucao } = cenario();
    expect(escolherAmostra(execucao).sort()).toEqual(ids("r", 5));
  });

  it(`até ${TAMANHO_DA_AMOSTRA}, ordem determinística por hash do id com a semente gravada (a execução), estável entre chamadas`, () => {
    const { execucao } = cenario(40, 2, false);
    const a = escolherAmostra(execucao);
    expect(a).toHaveLength(TAMANHO_DA_AMOSTRA);
    expect(escolherAmostra(execucao)).toEqual(a);
    const ordemCrua = ids("r", 40).slice(0, TAMANHO_DA_AMOSTRA);
    expect(a).not.toEqual(ordemCrua); // não é a ordem do arquivo
    const outra = { ...execucao, execucao_id: "outra-semente" };
    expect(escolherAmostra(outra)).not.toEqual(a);
    // a ordem é a do hash (semente:id) crescente
    const chaves = a.map((id) => sha(`${execucao.execucao_id}:${id}`));
    expect([...chaves].sort()).toEqual(chaves);
  });
});

describe("preparar: o briefing para o revisor", () => {
  let saida: string[] = [];
  const espioes: ReturnType<typeof vi.spyOn>[] = [];
  beforeEach(() => {
    saida = [];
    for (const m of ["log", "error", "warn", "info"] as const)
      espioes.push(
        vi.spyOn(console, m).mockImplementation((...x: unknown[]) => {
          saida.push(x.map(String).join(" "));
        }),
      );
  });
  afterEach(() => {
    for (const e of espioes) e.mockRestore();
    espioes.length = 0;
  });

  it("grava arquivo NOVO 0600 com pergunta, resposta e Citações só da amostra, e a instrução ao revisor", () => {
    const a = montar();
    const r = preparar(opcoesDePreparar(a));
    expect(r.codigo).toBe(0);
    expect(statSync(a.briefing).mode & 0o777).toBe(0o600);
    const texto = readFileSync(a.briefing, "utf8");
    for (const id of ids("r", 5)) {
      expect(texto).toContain(`${SENT_PERGUNTA} ${id}`);
      expect(texto).toContain(`${SENT_RESPOSTA} ${id}`);
      expect(texto).toContain(`${SENT_CITACAO} ${id}`);
    }
    // fora da amostra: recusada, cita outra fonte, grupo aberto, afirmação descartada, sem resposta
    for (const id of ["z01", "y01", "w01", "v01", "s01"]) expect(texto).not.toContain(` ${id}`);
    expect(texto).toMatch(/CORRETA/);
    expect(texto).toMatch(/INCORRETA/);
    expect(texto).toMatch(/sustent/i);
  });

  it("nada do texto sai em console nem nas linhas devolvidas", () => {
    const a = montar();
    const r = preparar(opcoesDePreparar(a));
    const tudo = [...saida, ...r.linhas].join("\n");
    for (const s of [SENT_PERGUNTA, SENT_RESPOSTA, SENT_CITACAO]) expect(tudo).not.toContain(s);
    expect(tudo).not.toContain(a.dir);
  });

  it.each([
    ["briefing existente", (a: Arquivos) => writeFileSync(a.briefing, "x"), "arquivo-existente"],
    ["briefing relativo", () => ({ briefing: "briefing.md" }) as never, "caminho-relativo"],
    [
      "briefing com ..",
      (a: Arquivos) => ({ briefing: `${a.dir}/../briefing.md` }) as never,
      "caminho-com-ponto-ponto",
    ],
  ])("recusa %s sem gravar", (_n, preparo, regra) => {
    const a = montar();
    const extra = preparo(a) as Record<string, string> | undefined;
    const r = preparar({ ...opcoesDePreparar(a), ...(extra ?? {}) });
    expect(r.codigo).toBe(2);
    expect(r.linhas.join("\n")).toContain(regra);
  });

  it("recusa briefing dentro do produto e dentro de repositório git, e atrás de elo simbólico", () => {
    const a = montar();
    const r1 = preparar({
      ...opcoesDePreparar(a),
      briefing: path.join(process.cwd(), "briefing-nao-gravar.md"),
    });
    expect(r1.codigo).toBe(2);
    expect(r1.linhas.join("\n")).toContain("dentro-do-produto");
    expect(existsSync(path.join(process.cwd(), "briefing-nao-gravar.md"))).toBe(false);

    const repo = pasta("repo");
    mkdirSync(path.join(repo, ".git"));
    const r2 = preparar({ ...opcoesDePreparar(a), briefing: path.join(repo, "b.md") });
    expect(r2.codigo).toBe(2);
    expect(r2.linhas.join("\n")).toContain("dentro-de-repositorio");

    const real = pasta("real");
    const elo = path.join(a.dir, "elo");
    symlinkSync(real, elo);
    const r3 = preparar({ ...opcoesDePreparar(a), briefing: path.join(elo, "b.md") });
    expect(r3.codigo).toBe(2);
    expect(r3.linhas.join("\n")).toContain("elo-simbolico");
    expect(readdirSync(real)).toEqual([]);
  });

  it("recusa as entradas que não pertencem à execução: perguntas, respostas e execução inválidas", () => {
    const a = montar();
    writeFileSync(a.perguntas, `${a.c.perguntasYaml}\n# alterado`);
    const r1 = preparar(opcoesDePreparar(a));
    expect(r1.codigo).toBe(2);
    expect(r1.linhas.join("\n")).toContain("perguntas-diferentes-da-execucao");
    expect(existsSync(a.briefing)).toBe(false);

    const b = montar();
    writeFileSync(b.respostas, `${b.c.respostasJsonl}\n`);
    const r2 = preparar(opcoesDePreparar(b));
    expect(r2.codigo).toBe(2);
    expect(r2.linhas.join("\n")).toContain("respostas-diferentes-da-execucao");

    const c = montar();
    writeFileSync(c.execucao, "{não é json");
    expect(preparar(opcoesDePreparar(c)).linhas.join("\n")).toContain("execucao-ilegivel");
    expect(existsSync(c.briefing)).toBe(false);
  });

  it("recusa execução lexical (sem resposta), sem hash de respostas, e amostra vazia", () => {
    const lex = cenario();
    lex.execucao.motor = "lexical";
    const a = montar(lex);
    expect(preparar(opcoesDePreparar(a)).linhas.join("\n")).toContain("motor-sem-resposta");

    const sem = cenario();
    delete (sem.execucao as { respostas_sha256?: string }).respostas_sha256;
    const b = montar(sem);
    expect(preparar(opcoesDePreparar(b)).linhas.join("\n")).toContain("execucao-sem-respostas");

    const vazia = cenario(0, 3, false);
    const c = montar(vazia);
    expect(preparar(opcoesDePreparar(c)).linhas.join("\n")).toContain("amostra-vazia");
    expect(existsSync(c.briefing)).toBe(false);
  });

  it("recusa quando a resposta de uma pergunta da amostra falta no arquivo de respostas", () => {
    const c = cenario();
    c.respostasJsonl = c.respostasJsonl
      .split("\n")
      .filter((l) => !l.includes('"id":"r03"'))
      .join("\n");
    c.execucao.respostas_sha256 = sha(c.respostasJsonl);
    const a = montar(c);
    const r = preparar(opcoesDePreparar(a));
    expect(r.codigo).toBe(2);
    expect(r.linhas.join("\n")).toContain("resposta-ausente-no-arquivo");
    expect(existsSync(a.briefing)).toBe(false);
  });
});

describe("a família do revisor", () => {
  it("o autor do Assistente é a Anthropic: Claude, Sonnet, Opus, Fable e Haiku são da família do autor", () => {
    expect(AUTOR_FAMILIA).toBe("anthropic");
    for (const r of ["claude", "Claude Opus 5", "fable", "sonnet-5-5", "anthropic/haiku"])
      expect(familiaDoRevisor(r)).toBe("anthropic");
  });
  it("Codex e GPT são OpenAI; Gemini, GLM e Kimi têm famílias próprias; desconhecido é nulo", () => {
    expect(familiaDoRevisor("codex")).toBe("openai");
    expect(familiaDoRevisor("GPT-5 Codex")).toBe("openai");
    expect(familiaDoRevisor("gemini-3-pro")).toBe("google");
    expect(familiaDoRevisor("glm-5.3")).toBe("zhipu");
    expect(familiaDoRevisor("kimi")).toBe("moonshot");
    expect(familiaDoRevisor("revisor-misterioso")).toBeNull();
    expect(familiaDoRevisor("")).toBeNull();
  });
});

/** O relatório do revisor no formato fixo do briefing: `REVISOR: <nome>` e uma linha `VEREDITO <id>: CORRETA|INCORRETA` por id. */
const textoDoRelatorio = (revisor: string | null, linhas: [string, string][], extra = "") =>
  [
    "Relatório do revisor: analisei cada resposta.",
    ...(revisor === null ? [] : [`REVISOR: ${revisor}`]),
    ...linhas.map(([id, v]) => `VEREDITO ${id}: ${v}`),
    extra,
  ].join("\n");

describe("registrar: o veredito vem do PRÓPRIO relatório do revisor", () => {
  function preparo(c: Cenario = cenario()) {
    const a = montar(c);
    const amostra = escolherAmostra(c.execucao);
    const linhas = amostra.map((id, i): [string, string] => [
      id,
      i === 0 ? "INCORRETA" : "CORRETA",
    ]);
    const relatorio = path.join(a.dir, "relatorio.md");
    writeFileSync(relatorio, textoDoRelatorio("codex", linhas));
    const op = { execucao: a.execucao, relatorio, saida: a.saida };
    return { a, amostra, linhas, relatorio, op };
  }
  const nada = (a: Arquivos) => (existsSync(a.saida) ? readdirSync(a.saida) : []);

  it("grava auditoria-<execução>.json 0600 só com ids, vereditos, revisor, família, semente e hashes, tudo derivado do relatório", () => {
    const { a, amostra, relatorio, op } = preparo();
    const r = registrar(op);
    expect(r.codigo).toBe(0);
    const arquivo = path.join(a.saida, `auditoria-${a.c.execucao.execucao_id}.json`);
    expect(statSync(arquivo).mode & 0o777).toBe(0o600);
    expect(readdirSync(a.saida)).toEqual([`auditoria-${a.c.execucao.execucao_id}.json`]);
    const bruto = readFileSync(arquivo, "utf8");
    const j = JSON.parse(bruto);
    expect(j.revisor).toBe("codex");
    expect(j.familia_do_revisor).toBe("openai");
    expect(j.relatorio_sha256).toBe(sha(readFileSync(relatorio)));
    expect(j.execucao_sha256).toBe(sha(readFileSync(a.execucao)));
    expect(j.execucao_id).toBe(a.c.execucao.execucao_id);
    expect(j.semente).toBe(a.c.execucao.execucao_id);
    expect(j.vereditos.map((v: { id: string }) => v.id).sort()).toEqual([...amostra].sort());
    expect(
      j.vereditos.filter((v: { veredito: string }) => v.veredito === "INCORRETA"),
    ).toHaveLength(1);
    for (const s of [SENT_PERGUNTA, SENT_RESPOSTA, SENT_CITACAO]) expect(bruto).not.toContain(s);
    expect(bruto).not.toContain(a.dir);
    expect(lerAuditoria(bruto).ok).toBe(true);
  });

  it("RED do achado ALTA: relatório com INCORRETA e `--vereditos` com CORRETA para os mesmos ids NÃO grava", () => {
    const { a, amostra, op } = preparo();
    const positivos = path.join(a.dir, "vereditos.txt");
    writeFileSync(positivos, `${amostra.map((id) => `${id} CORRETA`).join("\n")}\n`);
    const r = registrar({ ...op, vereditos: positivos });
    expect(r.codigo).toBe(2);
    expect(r.linhas.join("\n")).toContain("vereditos-divergem-do-relatorio");
    expect(nada(a)).toEqual([]);
  });

  it("`--vereditos` igual ao relatório é só conferência e passa; sem ele, o relatório basta", () => {
    const { a, linhas, op } = preparo();
    const iguais = path.join(a.dir, "vereditos.txt");
    writeFileSync(iguais, `${linhas.map(([id, v]) => `${id} ${v}`).join("\n")}\n`);
    expect(registrar({ ...op, vereditos: iguais }).codigo).toBe(0);
    const b = preparo();
    expect(registrar(b.op).codigo).toBe(0);
  });

  it("`--vereditos` ilegível recusa; `--revisor` diferente do relatório recusa", () => {
    const { a, op } = preparo();
    const ruim = path.join(a.dir, "v.txt");
    writeFileSync(ruim, "lixo\n");
    expect(registrar({ ...op, vereditos: ruim }).linhas.join("\n")).toContain("veredito-ilegivel");
    const r = registrar({ ...op, revisor: "gemini" });
    expect(r.codigo).toBe(2);
    expect(r.linhas.join("\n")).toContain("revisor-diverge-do-relatorio");
    expect(nada(a)).toEqual([]);
    expect(registrar({ ...op, revisor: "codex" }).codigo).toBe(0);
  });

  it("recusa, sem gravar, revisor da família do autor e de família desconhecida (declarados no relatório)", () => {
    for (const [revisor, regra] of [
      ["claude", "revisor-da-familia-do-autor"],
      ["Claude Opus 5", "revisor-da-familia-do-autor"],
      ["alguem-qualquer", "revisor-de-familia-desconhecida"],
    ] as const) {
      const { a, op, linhas, relatorio } = preparo();
      writeFileSync(relatorio, textoDoRelatorio(revisor, linhas));
      const r = registrar(op);
      expect(r.codigo).toBe(2);
      expect(r.linhas.join("\n")).toContain(regra);
      expect(nada(a)).toEqual([]);
    }
  });

  it("recusa relatório sem `REVISOR:`, com revisores contraditórios, e sem nenhuma linha de veredito", () => {
    const { a, op, linhas, relatorio } = preparo();
    writeFileSync(relatorio, textoDoRelatorio(null, linhas));
    expect(registrar(op).linhas.join("\n")).toContain("relatorio-sem-revisor");
    writeFileSync(relatorio, textoDoRelatorio("codex", linhas, "REVISOR: gemini"));
    expect(registrar(op).linhas.join("\n")).toContain("revisor-contraditorio");
    writeFileSync(relatorio, textoDoRelatorio("codex", []));
    expect(registrar(op).linhas.join("\n")).toContain("relatorio-sem-veredito");
    expect(nada(a)).toEqual([]);
  });

  it("recusa relatório ausente, vazio, diretório, e relatório dentro do produto", () => {
    const { a, op, relatorio } = preparo();
    rmSync(relatorio);
    expect(registrar(op).linhas.join("\n")).toContain("relatorio-ausente-ou-vazio");
    writeFileSync(relatorio, "");
    expect(registrar(op).linhas.join("\n")).toContain("relatorio-ausente-ou-vazio");
    rmSync(relatorio);
    mkdirSync(relatorio);
    expect(registrar(op).linhas.join("\n")).toContain("relatorio-ausente-ou-vazio");
    const dentro = registrar({ ...op, relatorio: path.join(process.cwd(), "package.json") });
    expect(dentro.codigo).toBe(2);
    expect(dentro.linhas.join("\n")).toContain("dentro-do-produto");
    expect(nada(a)).toEqual([]);
  });

  it("recusa veredito no relatório: id fora da amostra, repetido (até igual), faltando", () => {
    const casos: [(l: [string, string][]) => [string, string][], string][] = [
      [(l) => [...l, ["y01", "CORRETA"]], "id-fora-da-amostra"],
      [(l) => [...l, l[0] as [string, string]], "id-repetido"],
      [(l) => [...l, [l[0]?.[0] as string, "CORRETA"]], "id-repetido"],
      [(l) => l.slice(1), "id-sem-veredito"],
    ];
    for (const [alterar, regra] of casos) {
      const { a, op, linhas, relatorio } = preparo();
      writeFileSync(relatorio, textoDoRelatorio("codex", alterar(linhas)));
      const r = registrar(op);
      expect(r.codigo).toBe(2);
      expect(r.linhas.join("\n")).toContain(regra);
      expect(nada(a)).toEqual([]);
    }
    // valor fora dos dois: a linha não conta, então o id fica sem veredito
    const { a, op, linhas, relatorio } = preparo();
    writeFileSync(
      relatorio,
      textoDoRelatorio(
        "codex",
        linhas.slice(1),
        `VEREDITO ${linhas[0]?.[0]}: TALVEZ\nVEREDITO ${linhas[0]?.[0]}: correta`,
      ),
    );
    expect(registrar(op).linhas.join("\n")).toContain("id-sem-veredito");
    expect(nada(a)).toEqual([]);
  });

  it("nunca sobrescreve auditoria existente, e recusa saída dentro do produto", () => {
    const { a, op } = preparo();
    expect(registrar(op).codigo).toBe(0);
    const antes = readFileSync(path.join(a.saida, `auditoria-${a.c.execucao.execucao_id}.json`));
    expect(registrar(op).codigo).toBe(2);
    expect(readFileSync(path.join(a.saida, `auditoria-${a.c.execucao.execucao_id}.json`))).toEqual(
      antes,
    );
    const dentro = registrar({ ...op, saida: path.join(process.cwd(), "auditorias-nao-gravar") });
    expect(dentro.codigo).toBe(2);
    expect(existsSync(path.join(process.cwd(), "auditorias-nao-gravar"))).toBe(false);
  });

  it("recusa execução sem amostra", () => {
    const { op, a } = preparo();
    const vazia = cenario(0, 3, false);
    writeFileSync(a.execucao, JSON.stringify(vazia.execucao));
    expect(registrar(op).linhas.join("\n")).toContain("amostra-vazia");
  });

  it("o briefing declara o formato fixo que o relatório tem de ter", () => {
    const a = montar();
    expect(preparar(opcoesDePreparar(a)).codigo).toBe(0);
    const texto = readFileSync(a.briefing, "utf8");
    expect(texto).toContain("REVISOR: <seu nome>");
    expect(texto).toContain("VEREDITO <id>: CORRETA");
    expect(texto).toContain("VEREDITO <id>: INCORRETA");
  });
});

describe("lerAuditoria: formato fechado", () => {
  const base = () => ({
    versao: 1,
    execucao_id: "x1",
    execucao_sha256: "a".repeat(64),
    semente: "x1",
    revisor: "codex",
    familia_do_revisor: "openai",
    relatorio_sha256: "b".repeat(64),
    vereditos: [{ id: "r01", veredito: "CORRETA" }],
  });
  it("aceita o formato e recusa campo extra, veredito fora dos dois e JSON ruim", () => {
    expect(lerAuditoria(JSON.stringify(base())).ok).toBe(true);
    expect(lerAuditoria(JSON.stringify({ ...base(), extra: "texto" })).ok).toBe(false);
    expect(
      lerAuditoria(JSON.stringify({ ...base(), vereditos: [{ id: "r01", veredito: "OK" }] })).ok,
    ).toBe(false);
    expect(lerAuditoria("{").ok).toBe(false);
    expect(lerAuditoria(JSON.stringify({ ...base(), vereditos: [] })).ok).toBe(false);
  });
});

describe("avaliar com a auditoria: `correta` só vale auditada por outra família", () => {
  const CRITERIOS: Criterios = {
    citacaoInventadaMaxima: 0,
    afirmacoesComCitacaoValidaMinimo: 0.9,
    semRespostaRecusadasMinimo: 0.9,
    corretasComRespostaMinimo: 0.7,
  };
  const cen = () => {
    const perguntas: PerguntaParaAvaliar[] = [
      ...ids("r", 10).map((id) => ({ id, tem_resposta: true, fontes_esperadas: [ESPERADA] })),
      ...ids("s", 10).map((id) => ({ id, tem_resposta: false, fontes_esperadas: [] })),
    ];
    const resultados: ResultadoParaAvaliar[] = [
      ...ids("r", 10).map((id) => ({
        id,
        recusou: false,
        auditada: true, // o JSON da execução AFIRMA auditada: com a auditoria na mão, isto não vale
        afirmacoes: [
          { veredito: { aceita: true, trechosUsados: [1] } as never, fontesCitadas: [ESPERADA] },
        ],
      })),
      ...ids("s", 10).map((id) => ({ id, recusou: true, auditada: false, afirmacoes: [] })),
    ];
    return { perguntas, resultados };
  };
  const todas = (v: "CORRETA" | "INCORRETA") => new Map(ids("r", 10).map((id) => [id, v] as const));

  it("com a auditoria, conta CORRETA e só CORRETA; o `auditada` do JSON é ignorado", () => {
    const { perguntas, resultados } = cen();
    const bom = avaliar({
      resultados,
      perguntas,
      criterios: CRITERIOS,
      auditoria: todas("CORRETA"),
    });
    expect(bom.corretasNasComResposta.numerador).toBe(10);
    expect(bom.passou).toBe(true);
    const ruim = avaliar({
      resultados,
      perguntas,
      criterios: CRITERIOS,
      auditoria: todas("INCORRETA"),
    });
    expect(ruim.corretasNasComResposta.numerador).toBe(0);
    expect(ruim.corretasNasComResposta.estado).toBe("REPROVA");
    expect(ruim.passou).toBe(false);
    const parcial = new Map(todas("CORRETA"));
    for (const id of ["r01", "r02", "r03", "r04"]) parcial.set(id, "INCORRETA");
    const p = avaliar({ resultados, perguntas, criterios: CRITERIOS, auditoria: parcial });
    expect(p.corretasNasComResposta.numerador).toBe(6);
    expect(p.corretasNasComResposta.estado).toBe("REPROVA");
  });

  it("pergunta fora da auditoria não conta como correta, mesmo com `auditada` verdadeiro no JSON", () => {
    const { perguntas, resultados } = cen();
    const so = new Map([["r01", "CORRETA" as const]]);
    const r = avaliar({ resultados, perguntas, criterios: CRITERIOS, auditoria: so });
    expect(r.corretasNasComResposta.numerador).toBe(1);
  });

  it("CORRETA da auditoria não salva resposta que não cita a esperada nem a recusada", () => {
    const { perguntas, resultados } = cen();
    resultados[0] = {
      ...(resultados[0] as ResultadoParaAvaliar),
      afirmacoes: [
        { veredito: { aceita: true, trechosUsados: [1] } as never, fontesCitadas: [OUTRA] },
      ],
    };
    resultados[1] = { ...(resultados[1] as ResultadoParaAvaliar), recusou: true, afirmacoes: [] };
    const r = avaliar({ resultados, perguntas, criterios: CRITERIOS, auditoria: todas("CORRETA") });
    expect(r.corretasNasComResposta.numerador).toBe(8);
  });

  it("auditoria exigida e ausente: a métrica é INDETERMINADA e nunca passa, mesmo com `auditada` verdadeiro", () => {
    const { perguntas, resultados } = cen();
    const r = avaliar({ resultados, perguntas, criterios: CRITERIOS, exigirAuditoria: true });
    expect(r.corretasNasComResposta.estado).toBe("INDETERMINADA");
    expect(r.passou).toBe(false);
  });

  it("sem os campos novos, o comportamento antigo segue (`auditada` do resultado)", () => {
    const { perguntas, resultados } = cen();
    const r = avaliar({ resultados, perguntas, criterios: CRITERIOS });
    expect(r.corretasNasComResposta.numerador).toBe(10);
    expect(r.passou).toBe(true);
  });
});
