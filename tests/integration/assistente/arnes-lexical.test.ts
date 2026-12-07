import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import { afterAll, afterEach, beforeAll, describe, expect, inject, it, vi } from "vitest";
import { fabricarComAssistente } from "@/db/com-assistente";
import { expandirConsulta } from "@/modules/assistente/expansao";
import { fabricarRecuperar } from "@/modules/assistente/recuperacao";
import {
  criarMotorLexical,
  esquemaExecucao,
  executar,
  fabricarLerRefs,
  identidadeDoAcervo,
  main,
  RAIZ_DO_PRODUTO,
} from "../../../scripts/assistente/arnes";
import { lerExecucao, medirRecall } from "../../../scripts/assistente/medir-recall";
import { urlDoPapel } from "../../../src/db/url";
import { semearIntegral } from "../../support/acervo-do-assistente";
import {
  type BancoDeExecucao,
  criarBancoPreparado,
  removerBancoDeExecucao,
} from "../../support/banco-local";

// O arnês em execução LEXICAL sobre o banco de verdade (plano 03-66, T3.5, D-29, SP-10): a fixture sintética de perguntas inventadas, o
// Acervo semeado com as funções do Assistente (`semearIntegral`) e o motor lexical real (`recuperar` do plano 62 como `jnf_assistente`,
// sob a política de linha), sem modelo. Prova: a execução grava ids e posições de verdade; a expansão estática muda o recall como o
// plano 62 a define; `medir-recall` lê as duas execuções; e uma falha REAL de banco não deixa a pergunta sentinela sair.
// Cria dado: banco descartável SÓ deste arquivo, e não roda no Neon. Todo valor é sintético.

const emNeon = () => inject("alvoBanco") === "neon";

const FIXTURE = path.join(
  RAIZ_DO_PRODUTO,
  "tests",
  "fixtures",
  "assistente",
  "avaliacao-teste.yaml",
);
const SENTINELA = "PERGUNTA-SENTINELA-NAO-IMPRIMIR-77ab";

const CRITERIOS = `versao: 1
criterios:
  citacao_inventada_maxima: 0
  afirmacoes_com_citacao_valida_minimo: 0.90
  sem_resposta_recusadas_minimo: 0.90
  corretas_com_resposta_minimo: 0.70
`;

// "mirabolante" e "xexelento" levam ao parágrafo SEGUINTE ao primeiro da seção: sem a expansão a busca só acha o resumo da seção (e dá o
// primeiro parágrafo dela); com a expansão acha também o parágrafo pelo termo em inglês.
const GLOSSARIO = new Map<string, string[]>([
  ["mirabolante", ["lugubrious"]],
  ["xexelento", ["mellifluous"]],
]);

const GIT_ENV = {
  NODE_ENV: "test" as const,
  PATH: process.env.PATH ?? "",
  HOME: process.env.HOME ?? "",
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_SYSTEM: "/dev/null",
  GIT_AUTHOR_NAME: "teste",
  GIT_AUTHOR_EMAIL: "sem-endereco",
  GIT_COMMITTER_NAME: "teste",
  GIT_COMMITTER_EMAIL: "sem-endereco",
};
const git = (dir: string, ...args: string[]) =>
  execFileSync("git", ["-C", dir, ...args], { encoding: "utf8", env: GIT_ENV }).trim();

describe.skipIf(emNeon())("arnês: execução lexical sobre o Acervo semeado", () => {
  let banco: BancoDeExecucao | undefined;
  let env: Record<string, string>;
  let carga: pg.Client;
  let poolAssistente: pg.Pool;
  let poolApp: pg.Pool;
  const temporarios: string[] = [];
  const escritas: string[] = [];
  const espioes = [
    vi.spyOn(console, "log").mockImplementation((...a) => void escritas.push(JSON.stringify(a))),
    vi.spyOn(console, "error").mockImplementation((...a) => void escritas.push(JSON.stringify(a))),
    vi.spyOn(console, "warn").mockImplementation((...a) => void escritas.push(JSON.stringify(a))),
    vi.spyOn(console, "info").mockImplementation((...a) => void escritas.push(JSON.stringify(a))),
    vi.spyOn(console, "debug").mockImplementation((...a) => void escritas.push(JSON.stringify(a))),
  ];

  const porta = (pool: pg.Pool) =>
    fabricarComAssistente(
      () => drizzle(pool),
      async () => undefined,
    );

  const pasta = (prefixo: string) => {
    const d = mkdtempSync(path.join(tmpdir(), `jnf-arnes-int-${prefixo}-`));
    temporarios.push(d);
    return d;
  };

  /** Planejamento com os critérios commitados, produto com um commit e uma pasta de saída fora dos dois. */
  function ambiente(textoDasPerguntas = readFileSync(FIXTURE, "utf8")) {
    const plan = pasta("plan");
    git(plan, "init", "-q", "-b", "main");
    const criterios = path.join(plan, "criterios.yaml");
    writeFileSync(criterios, CRITERIOS);
    git(plan, "add", "-A");
    git(plan, "commit", "-q", "-m", "criterios");
    const produto = pasta("produto");
    git(produto, "init", "-q", "-b", "main");
    writeFileSync(path.join(produto, "LEIA-ME.txt"), "x\n");
    git(produto, "add", "-A");
    git(produto, "commit", "-q", "-m", "produto");
    const fora = pasta("fora");
    const perguntas = path.join(fora, "perguntas.yaml");
    writeFileSync(perguntas, textoDasPerguntas);
    return {
      criterios,
      criteriosCommit: git(plan, "rev-parse", "HEAD"),
      produto,
      produtoSha: git(produto, "rev-parse", "HEAD"),
      perguntas,
      saida: path.join(fora, "execucoes"),
    };
  }

  const motorReal = (expansao: "desligada" | "ligada", pool = poolAssistente) =>
    criarMotorLexical({
      recuperar: fabricarRecuperar(porta(pool)),
      lerRefs: fabricarLerRefs(porta(pool)),
      expansao,
      glossario: expansao === "ligada" ? GLOSSARIO : undefined,
    });

  const lerJson = (arquivo: string | undefined) => {
    const e = lerExecucao(readFileSync(arquivo as string, "utf8"));
    if (!e) throw new Error("execução fora do esquema");
    return e;
  };
  const resultadoDe = (e: ReturnType<typeof lerJson>, id: string) => {
    const r = e.resultados.find((x) => x.id === id);
    if (!r) throw new Error("pergunta ausente");
    return r;
  };

  beforeAll(async () => {
    const preparado = await criarBancoPreparado();
    banco = preparado.banco;
    env = preparado.env;
    const conectar = async (papel: "carga" | "migra") => {
      const c = new pg.Client({ connectionString: urlDoPapel(papel, { agrupada: false }, env) });
      await c.connect();
      return c;
    };
    carga = await conectar("carga");
    const migra = await conectar("migra");
    try {
      // Duas Fontes integrais publicadas; palavras sem sentido, escolhidas à mão (nada sorteado). O resumo da seção é em português e o
      // parágrafo, em inglês.
      await semearIntegral({ carga }, "integral-publicada-a", true, [
        {
          resumo: ["zangarilho", "mirabolante"],
          paragrafos: [
            ["quixotic", "zephyr"],
            ["lugubrious", "nefarious"],
          ],
        },
        { resumo: ["pindaiba"], paragrafos: [["pernicious", "sesquipedalian"]] },
      ]);
      await semearIntegral({ carga }, "integral-publicada-b", true, [
        {
          resumo: ["xexelento", "bajulador"],
          paragrafos: [["tenebrous", "obsequious"], ["mellifluous"]],
        },
        { resumo: ["quebranto"], paragrafos: [["perspicacious"]] },
      ]);
    } finally {
      await migra.end().catch(() => {});
    }
    poolAssistente = new pg.Pool({
      connectionString: urlDoPapel("assistente", { agrupada: false }, env),
      max: 4,
    });
    // O banco descartável é apagado no fim com `force` e `pool.end()` não espera o socket fechar: uma conexão ociosa pode receber o
    // corte (57P01) depois de tudo verde, e o pool a repassa como evento `error` que, sem ouvinte, derruba o processo de teste.
    poolAssistente.on("error", () => {});
    poolApp = new pg.Pool({
      connectionString: urlDoPapel("app", { agrupada: false }, env),
      max: 2,
    });
    // O banco descartável é apagado no fim com `force` e `pool.end()` não espera o socket fechar: uma conexão ociosa pode receber o
    // corte (57P01) depois de tudo verde, e o pool a repassa como evento `error` que, sem ouvinte, derruba o processo de teste.
    poolApp.on("error", () => {});
  }, 120_000);

  afterEach(() => {
    escritas.length = 0;
    for (const e of espioes) e.mockClear();
  });

  afterAll(async () => {
    for (const e of espioes) e.mockRestore();
    await poolAssistente?.end().catch(() => {});
    await poolApp?.end().catch(() => {});
    await carga?.end().catch(() => {});
    if (banco) await removerBancoDeExecucao(banco.nome);
    for (const d of temporarios) rmSync(d, { recursive: true, force: true });
  });

  it("controle positivo: o motor lexical real recupera o parágrafo e a `ref` vem do banco como o papel do Assistente", async () => {
    const lerRefs = fabricarLerRefs(porta(poolAssistente));
    const refs = await lerRefs([
      "integral-publicada-a/s1/p2",
      "integral-publicada-b/s2/p1",
      "nao-existe",
    ]);
    expect(Object.fromEntries(refs)).toEqual({
      "integral-publicada-a/s1/p2": "1.2",
      "integral-publicada-b/s2/p1": "2.1",
    });
    expect((await lerRefs([])).size).toBe(0);

    const r = await motorReal("desligada").rodar({ id: "x", texto: "Who was the zephyr?" });
    expect(r.recuperados).toEqual([
      { paragrafoId: "integral-publicada-a/s1/p1", fonteSlug: "integral-publicada-a", ref: "1.1" },
    ]);
    expect(r.resposta).toBeUndefined();
  });

  it("expansão DESLIGADA sobre a fixture: grava ids, posições e os dois booleanos; sem resposta e sem aprovação", async () => {
    const a = ambiente();
    const r = await executar(motorReal("desligada"), {
      perguntas: a.perguntas,
      criterios: a.criterios,
      saida: a.saida,
      raizDoProduto: a.produto,
    });
    expect(r.codigo).toBe(0);
    const e = lerJson(r.arquivo);
    expect(esquemaExecucao.safeParse(e).success).toBe(true);
    expect(e).toMatchObject({
      git_sha: a.produtoSha,
      criterios_commit: a.criteriosCommit,
      motor: "lexical",
      modelo: null,
      versao_instrucoes: null,
      expansao: "desligada",
      glossario_sha256: null,
      n_perguntas: 12,
    });
    expect(e.avaliacao).toBeUndefined();

    // com resposta: 5 de 8 (o 1.º parágrafo da seção sai do resumo; o 2.º só com a expansão; "gatuno" não existe; o inglês entra direto)
    expect(resultadoDe(e, "t-001")).toMatchObject({
      recuperados: ["integral-publicada-a/s1/p1"],
      posicoes_esperados: [{ slug: "integral-publicada-a", ref: "1.1", posicao: 1 }],
      recuperou_esperado: true,
      retorno_vazio: false,
    });
    for (const id of ["t-001", "t-002", "t-003", "t-005", "t-008"])
      expect(resultadoDe(e, id).recuperou_esperado).toBe(true);
    for (const id of ["t-004", "t-006", "t-007"])
      expect(resultadoDe(e, id).recuperou_esperado).toBe(false);
    expect(resultadoDe(e, "t-004").recuperados).toEqual(["integral-publicada-a/s1/p1"]);
    expect(resultadoDe(e, "t-007")).toMatchObject({ recuperados: [], retorno_vazio: true });
    // sem resposta: 3 de 4 voltaram vazias (a "armadilha" com palavra do Acervo volta com trecho)
    expect(e.resultados.filter((x) => !x.tem_resposta && x.retorno_vazio).map((x) => x.id)).toEqual(
      ["t-009", "t-011", "t-012"],
    );
    expect(resultadoDe(e, "t-010").retorno_vazio).toBe(false);
    expect(r.linhas.join("\n")).toContain("recuperou_esperado=5/8");
    expect(r.linhas.join("\n")).toContain("retorno_vazio=3/4");
    expect(r.linhas.join("\n")).toContain("aprovação NÃO afirmada");
  });

  it("expansão LIGADA: o parágrafo seguinte entra pelo termo em inglês; a consulta em inglês digitada se perde (como o plano 62 a define)", async () => {
    // a consulta que o motor monta é a do plano 62: só os termos do glossário vão à busca em inglês
    expect(expandirConsulta("Who was the zephyr?", GLOSSARIO).consultaEn).toBe("");
    const a = ambiente();
    const r = await executar(motorReal("ligada"), {
      perguntas: a.perguntas,
      criterios: a.criterios,
      saida: a.saida,
      raizDoProduto: a.produto,
      glossarioSha256: "9".repeat(64),
    });
    expect(r.codigo).toBe(0);
    const e = lerJson(r.arquivo);
    expect(e).toMatchObject({ expansao: "ligada", glossario_sha256: "9".repeat(64) });
    for (const id of ["t-001", "t-002", "t-003", "t-004", "t-005", "t-006"])
      expect(resultadoDe(e, id).recuperou_esperado).toBe(true);
    for (const id of ["t-007", "t-008"]) expect(resultadoDe(e, id).recuperou_esperado).toBe(false);
    expect(resultadoDe(e, "t-004").recuperados).toContain("integral-publicada-a/s1/p2");
    expect(resultadoDe(e, "t-006").recuperados).toContain("integral-publicada-b/s1/p2");
    expect(r.linhas.join("\n")).toContain("recuperou_esperado=6/8");
    // a pergunta sem resposta que cita "xexelento" deixa de voltar vazia: o termo em inglês acha o parágrafo
    expect(resultadoDe(e, "t-012").retorno_vazio).toBe(false);
    expect(r.linhas.join("\n")).toContain("retorno_vazio=2/4");
  });

  it("`medir-recall` lê as duas execuções e mede o ganho e a perda da expansão por categoria", async () => {
    const a = ambiente();
    const base = {
      perguntas: a.perguntas,
      criterios: a.criterios,
      saida: a.saida,
      raizDoProduto: a.produto,
    };
    const desligada = lerJson((await executar(motorReal("desligada"), base)).arquivo);
    const ligada = lerJson(
      (await executar(motorReal("ligada"), { ...base, glossarioSha256: "9".repeat(64) })).arquivo,
    );
    const m = medirRecall(desligada, ligada);
    expect(m.codigo).toBe(0);
    const linha = (categoria: string) => m.tabela.find((t) => t.categoria === categoria);
    expect(linha("todas")?.desligada[5]).toEqual({ acertos: 5, n: 8, percentual: 62.5 });
    expect(linha("todas")?.ligada[5]).toEqual({ acertos: 6, n: 8, percentual: 75 });
    expect(linha("todas")?.desligada[10]).toEqual({ acertos: 5, n: 8, percentual: 62.5 });
    expect(linha("todas")?.ligada[10]).toEqual({ acertos: 6, n: 8, percentual: 75 });
    // entre-idiomas = t-004 (ganha), t-006 (ganha) e t-008 (perde)
    expect(linha("entre-idiomas")?.desligada[10]).toEqual({ acertos: 1, n: 3, percentual: 33.3 });
    expect(linha("entre-idiomas")?.ligada[10]).toEqual({ acertos: 2, n: 3, percentual: 66.7 });
    expect(linha("armadilha")?.n).toBe(0);
    // nenhum id de pergunta na saída
    expect(m.linhas.join("\n")).not.toMatch(/t-\d{3}/);
  });

  it("falha REAL de banco (o papel do aplicativo não executa a função): só o id e a regra saem, nada da pergunta", async () => {
    // controle positivo: a falha é real e a pergunta CHEGA ao motor
    const recuperarComoApp = fabricarRecuperar(porta(poolApp));
    await expect(
      recuperarComoApp({ consultaPt: SENTINELA, consultaEn: SENTINELA }),
    ).rejects.toMatchObject({ name: "ErroDeRecuperacao" });
    escritas.length = 0;

    const a = ambiente(
      `versao_formato: 1
perguntas:
  - id: t-001
    pergunta: ${SENTINELA} Quem era o zangarilho?
    tem_resposta: true
    fontes_esperadas:
      - {slug: integral-publicada-a, ref: "1.1"}
    grupo: reservado
    categoria: factual
`,
    );
    const r = await executar(motorReal("desligada", poolApp), {
      perguntas: a.perguntas,
      criterios: a.criterios,
      saida: a.saida,
      raizDoProduto: a.produto,
    });
    expect(r).toEqual({
      codigo: 1,
      linhas: ["FALHA t-001: o motor falhou (detalhe omitido de propósito)"],
    });
    expect(escritas.join("\n")).not.toContain(SENTINELA);
    expect(existsSync(a.saida)).toBe(false);
  });

  it("execução que funciona com a pergunta sentinela: nem a saída, nem o log, nem o arquivo a têm", async () => {
    const a = ambiente(
      `versao_formato: 1
perguntas:
  - id: t-001
    pergunta: ${SENTINELA} Quem era o zangarilho?
    tem_resposta: true
    fontes_esperadas:
      - {slug: integral-publicada-a, ref: "1.1"}
    grupo: reservado
    categoria: factual
  - id: t-002
    pergunta: ${SENTINELA} zephyr
    tem_resposta: false
    grupo: reservado
    categoria: armadilha
`,
    );
    const r = await executar(motorReal("desligada"), {
      perguntas: a.perguntas,
      criterios: a.criterios,
      saida: a.saida,
      raizDoProduto: a.produto,
    });
    expect(r.codigo).toBe(0);
    expect(r.linhas.join("\n")).not.toContain(SENTINELA);
    expect(escritas.join("\n")).not.toContain(SENTINELA);
    expect(readFileSync(r.arquivo as string, "utf8")).not.toContain(SENTINELA);
  });

  it("o COMANDO de verdade sobre o banco: grava a execução, fecha os pools e termina sozinho com 0", () => {
    const a = ambiente();
    const t0 = Date.now();
    const r = spawnSync(
      path.join(RAIZ_DO_PRODUTO, "node_modules", ".bin", "tsx"),
      [
        "scripts/assistente/arnes.ts",
        "--perguntas",
        a.perguntas,
        "--criterios",
        a.criterios,
        "--saida",
        a.saida,
      ],
      {
        cwd: RAIZ_DO_PRODUTO,
        encoding: "utf8",
        env: {
          NODE_ENV: "test",
          PATH: process.env.PATH ?? "",
          HOME: process.env.HOME ?? "",
          ...env,
        },
        timeout: 60_000,
      },
    );
    // sem o vigia (30 s): os pools foram fechados e o Node terminou por conta própria
    expect(Date.now() - t0).toBeLessThan(25_000);
    expect(r.status, `${r.stdout}\n${r.stderr}`).toBe(0);
    expect(r.stdout).toContain("motor=lexical expansao=desligada");
    expect(r.stdout).toContain("recuperou_esperado=5/8");
    expect(r.stderr).not.toContain("não encerrou sozinho");
    const gravadas = readdirSync(a.saida).filter((n) => n.endsWith(".json"));
    expect(gravadas).toHaveLength(1);
  });

  it("`main` de verdade: com o fechamento do pool PENDENTE passando do prazo, o comando devolve 1 e não 0 (rodada 5 do Codex)", async () => {
    const a = ambiente();
    const argumentos = ["--perguntas", a.perguntas, "--criterios", a.criterios, "--saida", a.saida];
    const guardado: Record<string, string | undefined> = {};
    for (const [k, v] of Object.entries(env)) {
      guardado[k] = process.env[k];
      process.env[k] = v;
    }
    const fecharOriginal = pg.Pool.prototype.end;
    const abertos: pg.Pool[] = [];
    try {
      // controle positivo: com o fechamento normal o mesmo `main` devolve 0
      expect(await main(argumentos, { prazoDeFecharMs: 5_000 })).toBe(0);
      escritas.length = 0;

      // o fechamento que nunca resolve (o pool continua aberto por baixo)
      pg.Pool.prototype.end = function (this: pg.Pool) {
        abertos.push(this);
        return new Promise(() => {}) as never;
      };
      const t0 = Date.now();
      expect(await main(argumentos, { prazoDeFecharMs: 300 })).toBe(1);
      expect(Date.now() - t0).toBeLessThan(15_000);
      expect(abertos.length).toBeGreaterThan(0);
      expect(escritas.join("\n")).toContain("a conexão com o banco não fechou no prazo");
      // a execução foi gravada de qualquer jeito: o aviso fala disso
      expect(readdirSync(a.saida).filter((n) => n.endsWith(".json"))).toHaveLength(2);
    } finally {
      pg.Pool.prototype.end = fecharOriginal;
      for (const pool of abertos)
        await (fecharOriginal as unknown as () => Promise<void>).call(pool).catch(() => {});
      for (const [k, v] of Object.entries(guardado)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    }
  }, 60_000);

  it("`main` de verdade: com o fechamento do pool que REJEITA (os dois pools), o comando devolve 1, nunca 0 (revisão cruzada da Fase 3)", async () => {
    const a = ambiente();
    const argumentos = ["--perguntas", a.perguntas, "--criterios", a.criterios, "--saida", a.saida];
    const guardado: Record<string, string | undefined> = {};
    for (const [k, v] of Object.entries(env)) {
      guardado[k] = process.env[k];
      process.env[k] = v;
    }
    const fecharOriginal = pg.Pool.prototype.end;
    const abertos: pg.Pool[] = [];
    try {
      pg.Pool.prototype.end = function (this: pg.Pool) {
        abertos.push(this);
        return Promise.reject(new Error("falha ao fechar")) as never;
      };
      expect(await main(argumentos, { prazoDeFecharMs: 5_000 })).toBe(1);
      expect(abertos.length).toBeGreaterThan(0);
    } finally {
      pg.Pool.prototype.end = fecharOriginal;
      for (const pool of abertos)
        await (fecharOriginal as unknown as () => Promise<void>).call(pool).catch(() => {});
      for (const [k, v] of Object.entries(guardado)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    }
  }, 60_000);

  it("a expansão ligada sem glossário nem chega a montar o motor", () => {
    expect(() =>
      criarMotorLexical({
        recuperar: fabricarRecuperar(porta(poolAssistente)),
        lerRefs: fabricarLerRefs(porta(poolAssistente)),
        expansao: "ligada",
      }),
    ).toThrow();
  });

  it("o critério alterado recusa a execução lexical sobre o banco e não grava", async () => {
    const a = ambiente();
    writeFileSync(a.criterios, CRITERIOS.replace("0.70", "0.10"));
    const r = await executar(motorReal("desligada"), {
      perguntas: a.perguntas,
      criterios: a.criterios,
      saida: a.saida,
      raizDoProduto: a.produto,
    });
    expect(r.codigo).toBe(2);
    expect(existsSync(a.saida)).toBe(false);
  });

  // ─────────── a identidade do Acervo (plano 04-33, A-6 da revisão cruzada da Fase 3) ───────────

  it("identidadeDoAcervo: o mesmo banco dá o mesmo valor; publicar, despublicar e mudar um parágrafo mudam o valor", async () => {
    const ler = () => identidadeDoAcervo(porta(poolAssistente));
    const antes = await ler();
    expect(antes).toMatch(/^[0-9a-f]{64}$/);
    expect(await ler()).toBe(antes);
    let textoOriginal: string | undefined;
    let publicada = false;
    try {
      await semearIntegral({ carga }, "integral-identidade-a", false, [
        { resumo: ["flibbertigibbet"], paragrafos: [["gobbledygook"]] },
      ]);
      // NÃO publicada: o papel do Assistente não a lê, a identidade não muda
      expect(await ler()).toBe(antes);
      await carga.query("update acervo.fonte set publicada = true where slug = $1", [
        "integral-identidade-a",
      ]);
      publicada = true;
      const publicadaValor = await ler();
      expect(publicadaValor).not.toBe(antes);
      const original = await carga.query<{ texto: string }>(
        "select texto from acervo.fonte_paragrafo where id = $1",
        ["integral-identidade-a/s1/p1"],
      );
      textoOriginal = original.rows[0]?.texto;
      await carga.query(
        "update acervo.fonte_paragrafo set texto = texto || ' mais um trecho' where id = $1",
        ["integral-identidade-a/s1/p1"],
      );
      expect(await ler()).not.toBe(publicadaValor);
      await carga.query("update acervo.fonte set publicada = false where slug = $1", [
        "integral-identidade-a",
      ]);
      publicada = false;
      expect(await ler()).not.toBe(publicadaValor);
      // o texto de volta: a identidade volta ao valor de antes (a restauração fica provada)
      await carga.query("update acervo.fonte_paragrafo set texto = $1 where id = $2", [
        textoOriginal,
        "integral-identidade-a/s1/p1",
      ]);
      expect(await ler()).toBe(antes);
    } finally {
      if (publicada)
        await carga
          .query("update acervo.fonte set publicada = false where slug = $1", [
            "integral-identidade-a",
          ])
          .catch(() => {});
      if (textoOriginal !== undefined)
        await carga
          .query("update acervo.fonte_paragrafo set texto = $1 where id = $2", [
            textoOriginal,
            "integral-identidade-a/s1/p1",
          ])
          .catch(() => {});
    }
  });

  it("a execução lexical grava `acervo_identidade`, o sha256 do Acervo que o papel do Assistente lê", async () => {
    const a = ambiente();
    const esperada = await identidadeDoAcervo(porta(poolAssistente));
    const r = await executar(motorReal("desligada"), {
      perguntas: a.perguntas,
      criterios: a.criterios,
      saida: a.saida,
      raizDoProduto: a.produto,
      acervoIdentidade: () => identidadeDoAcervo(porta(poolAssistente)),
    });
    expect(r.codigo).toBe(0);
    const e = lerJson(r.arquivo);
    expect(e.acervo_identidade).toBe(esperada);
    expect(r.linhas.join("\n")).toContain("acervo_identidade=");
  });

  it("publicar uma Fonte ENTRE duas execuções: `medirRecall` recusa com acervo-diferente; despublicada, mede de novo", async () => {
    const a = ambiente();
    const base = {
      perguntas: a.perguntas,
      criterios: a.criterios,
      saida: a.saida,
      raizDoProduto: a.produto,
      acervoIdentidade: () => identidadeDoAcervo(porta(poolAssistente)),
    };
    const desligada = lerJson((await executar(motorReal("desligada"), base)).arquivo);
    let publicada = false;
    try {
      await semearIntegral({ carga }, "integral-entre-execucoes", true, [
        { resumo: ["catastrivento"], paragrafos: [["empirenho"]] },
      ]);
      publicada = true;
      const ligada = lerJson(
        (await executar(motorReal("ligada"), { ...base, glossarioSha256: "9".repeat(64) })).arquivo,
      );
      expect(ligada.acervo_identidade).not.toBe(desligada.acervo_identidade);
      const m = medirRecall(desligada, ligada);
      expect(m.codigo).toBe(1);
      expect(m.linhas[0]).toContain("acervo-diferente");
      expect(m.tabela).toEqual([]);
      // despublicada de volta, o Acervo é o mesmo de antes: a comparação segue
      await carga.query("update acervo.fonte set publicada = false where slug = $1", [
        "integral-entre-execucoes",
      ]);
      publicada = false;
      const ligadaDeVolta = lerJson(
        (await executar(motorReal("ligada"), { ...base, glossarioSha256: "9".repeat(64) })).arquivo,
      );
      expect(medirRecall(desligada, ligadaDeVolta).codigo).toBe(0);
    } finally {
      if (publicada)
        await carga
          .query("update acervo.fonte set publicada = false where slug = $1", [
            "integral-entre-execucoes",
          ])
          .catch(() => {});
    }
  });
});
