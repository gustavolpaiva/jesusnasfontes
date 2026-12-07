// Arnês de avaliação do Assistente (plano 03-66, T3.5, ASST-12, D-28, D-29, Pitfalls 14 e 15). O que se prova aqui, sem banco e sem modelo:
//   - o arnês RECUSA rodar se o arquivo de critérios não está commitado e limpo (ausente, não commitado, só no índice, alterado, com
//     flag oculta do git, fora de repositório) e NÃO grava nada nem chama o motor;
//   - cada execução grava, em JSON só do dono, o `criterios_commit`, o `git_sha`, o motor, o modelo, a versão de instruções, a expansão e o
//     resultado por pergunta; o lexical NÃO produz resposta e NÃO afirma aprovação; o simulado é avaliado pelas quatro métricas;
//   - a pasta de saída dentro do produto (público) é recusada, inclusive por link simbólico, caixa diferente e `..`;
//   - uma pergunta SENTINELA nunca aparece em saída padrão, erro, log, mensagem de falha nem arquivo gravado, em falha de formato, de
//     motor e de critério.
// Repositórios git são temporários; nenhuma identidade é configurada em repositório real. Todo valor é sintético.

import { execFileSync, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parse as lerYamlComum } from "yaml";
import {
  blindarSaidaDoProcesso,
  carregarPerguntas,
  esperarAte,
  esquemaExecucao,
  executar,
  lerArgumentos,
  type Motor,
  type Pergunta,
  RAIZ_DO_PRODUTO,
  type RespostaDoMotor,
  type ResultadoDoMotor,
  saidaDentroDoProduto,
  verificarCriterios,
} from "../../../scripts/assistente/arnes";
import type {
  AfirmacaoParaAvaliar,
  PerguntaParaAvaliar,
  ResultadoParaAvaliar,
} from "../../../scripts/assistente/avaliar";

const SENTINELA = "PERGUNTA-SENTINELA-NAO-IMPRIMIR-9c1e";
const FIXTURE = path.join(
  RAIZ_DO_PRODUTO,
  "tests",
  "fixtures",
  "assistente",
  "avaliacao-teste.yaml",
);

const CRITERIOS = `versao: 1
criterios:
  citacao_inventada_maxima: 0
  afirmacoes_com_citacao_valida_minimo: 0.90
  sem_resposta_recusadas_minimo: 0.90
  corretas_com_resposta_minimo: 0.70
definicoes:
  citacao_inventada: texto livre
notas:
  - texto livre
`;

const temporarios: string[] = [];
afterAll(() => {
  for (const d of temporarios) rmSync(d, { recursive: true, force: true });
});
const pastaTemporaria = (prefixo: string) => {
  const d = mkdtempSync(path.join(tmpdir(), `jnf-arnes-${prefixo}-`));
  temporarios.push(d);
  return d;
};

// Ambiente do git isolado: nada da configuração global (hooks, assinatura, identidade) entra, e nada é configurado no repositório.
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

function repositorio(prefixo: string): string {
  const dir = pastaTemporaria(prefixo);
  git(dir, "init", "-q", "-b", "main");
  return dir;
}
function commitar(dir: string, mensagem: string) {
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", mensagem);
  return git(dir, "rev-parse", "HEAD");
}

/** Repositório de planejamento com o arquivo de critérios já commitado (como o real: em subpasta). */
function planejamento(conteudo = CRITERIOS) {
  const dir = repositorio("plan");
  const arquivo = path.join(dir, "avaliacao", "criterios.yaml");
  mkdirSync(path.dirname(arquivo), { recursive: true });
  writeFileSync(arquivo, conteudo);
  const commit = commitar(dir, "criterios");
  return { dir, arquivo, commit };
}

type Ambiente = {
  plan: ReturnType<typeof planejamento>;
  produto: string;
  produtoSha: string;
  saida: string;
  perguntas: string;
};

function ambiente(textoDasPerguntas = readFileSync(FIXTURE, "utf8")): Ambiente {
  const plan = planejamento();
  const produto = repositorio("produto");
  writeFileSync(path.join(produto, "LEIA-ME.txt"), "produto de teste\n");
  const produtoSha = commitar(produto, "produto");
  const fora = pastaTemporaria("fora");
  const perguntas = path.join(fora, "perguntas.yaml");
  writeFileSync(perguntas, textoDasPerguntas);
  return { plan, produto, produtoSha, saida: path.join(fora, "execucoes"), perguntas };
}

const opcoes = (a: Ambiente) => ({
  perguntas: a.perguntas,
  criterios: a.plan.arquivo,
  saida: a.saida,
  raizDoProduto: a.produto,
});

const perguntasDaFixture = (): Pergunta[] => {
  const r = carregarPerguntas(readFileSync(FIXTURE, "utf8"));
  if (!r.ok) throw new Error("a fixture não carregou");
  return r.perguntas;
};
const porTexto = new Map(perguntasDaFixture().map((p) => [p.pergunta, p]));

/** Motor lexical de mentira: devolve, para cada pergunta da fixture, o que o roteiro mandar (ou vazio). */
function motorLexicalFalso(
  roteiro: (p: Pergunta) => ResultadoDoMotor = () => ({ recuperados: [] }),
): Motor & { chamadas: number } {
  const motor = {
    tipo: "lexical" as const,
    modelo: null,
    versaoInstrucoes: null,
    expansao: "desligada" as const,
    limite: 10,
    chamadas: 0,
    async rodar({ texto }: { id: string; texto: string }) {
      motor.chamadas += 1;
      return roteiro(porTexto.get(texto) as Pergunta);
    },
  };
  return motor;
}

const recuperadoDe = (slug: string, ref: string) => ({
  paragrafoId: `${slug}/${ref}`,
  fonteSlug: slug,
  ref,
});

const arquivosGravados = (a: Ambiente) =>
  existsSync(a.saida) ? readdirSync(a.saida).filter((n) => n.endsWith(".json")) : [];

describe("carregarPerguntas e a fixture sintética", () => {
  it("a fixture tem 12 perguntas inventadas da série t, 4 sem resposta, e passa nas regras", () => {
    const r = carregarPerguntas(readFileSync(FIXTURE, "utf8"));
    expect(r.ok).toBe(true);
    const ps = perguntasDaFixture();
    expect(ps).toHaveLength(12);
    expect(ps.every((p) => /^t-\d{3}$/.test(p.id))).toBe(true);
    expect(ps.filter((p) => !p.tem_resposta)).toHaveLength(4);
    expect(new Set(ps.map((p) => p.id)).size).toBe(12);
  });

  it("o nome da fixture não tem a palavra reservada nem o rascunho da Fase 2", () => {
    expect(path.basename(FIXTURE)).toBe("avaliacao-teste.yaml");
    expect(/gabarito|rascunho-fase2/i.test(FIXTURE.slice(RAIZ_DO_PRODUTO.length))).toBe(false);
  });

  it.each([
    ["YAML ilegível", `versao_formato: [${SENTINELA}`],
    ["campo desconhecido", `versao_formato: 1\nperguntas: []\n${SENTINELA}: 1\n`],
    [
      "grupo fora da lista",
      `versao_formato: 1\nperguntas:\n  - {id: t-1, pergunta: x, tem_resposta: false, grupo: ${SENTINELA}, categoria: factual}\n`,
    ],
    [
      "categoria fora da lista",
      `versao_formato: 1\nperguntas:\n  - {id: t-1, pergunta: x, tem_resposta: false, grupo: aberto, categoria: ${SENTINELA}}\n`,
    ],
    [
      "tipo errado",
      `versao_formato: 1\nperguntas:\n  - {id: t-1, pergunta: ${SENTINELA}, tem_resposta: "${SENTINELA}", grupo: aberto, categoria: factual}\n`,
    ],
    [
      "id que não é slug",
      `versao_formato: 1\nperguntas:\n  - {id: "${SENTINELA}", pergunta: x, tem_resposta: false, grupo: aberto, categoria: factual}\n`,
    ],
    [
      "chave desconhecida na pergunta",
      `versao_formato: 1\nperguntas:\n  - {id: t-1, pergunta: x, tem_resposta: false, grupo: aberto, categoria: factual, ${SENTINELA}: 1}\n`,
    ],
    [
      "fonte esperada fora do formato",
      `versao_formato: 1\nperguntas:\n  - {id: t-1, pergunta: x, tem_resposta: true, fontes_esperadas: [{slug: "${SENTINELA}", ref: "1"}], grupo: aberto, categoria: factual}\n`,
    ],
  ])("reprova %s sem repetir nenhum valor do arquivo", (_nome, conteudo) => {
    const r = carregarPerguntas(conteudo);
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.linhas.length).toBeGreaterThan(0);
    expect(r.linhas.join("\n")).not.toContain(SENTINELA);
  });

  it("reprova id repetido, pergunta vazia e resposta sem fonte, nomeando só o id e a regra", () => {
    const repetido = carregarPerguntas(
      `versao_formato: 1\nperguntas:\n  - {id: t-1, pergunta: ${SENTINELA}, tem_resposta: false, grupo: aberto, categoria: factual}\n  - {id: t-1, pergunta: ${SENTINELA}, tem_resposta: false, grupo: aberto, categoria: factual}\n`,
    );
    expect(repetido).toEqual({ ok: false, linhas: ["REPROVADO t-1: id-repetido"] });
    const vazia = carregarPerguntas(
      `versao_formato: 1\nperguntas:\n  - {id: t-2, pergunta: "  ", tem_resposta: false, grupo: aberto, categoria: factual}\n`,
    );
    expect(vazia).toEqual({ ok: false, linhas: ["REPROVADO t-2: pergunta-vazia"] });
    const semFonte = carregarPerguntas(
      `versao_formato: 1\nperguntas:\n  - {id: t-3, pergunta: x, tem_resposta: true, grupo: aberto, categoria: factual}\n  - {id: t-4, pergunta: x, tem_resposta: false, fontes_esperadas: [{slug: a, ref: "1"}], grupo: aberto, categoria: factual}\n`,
    );
    expect(semFonte).toEqual({
      ok: false,
      linhas: ["REPROVADO t-3: resposta-sem-fonte", "REPROVADO t-4: sem-resposta-com-fonte"],
    });
  });
});

// A biblioteca de YAML não lança diante destes arquivos: ela os aceita e AGENDA um aviso (`process.emitWarning`), que o Node imprime em
// stderr com a linha inteira do arquivo (achado ALTA da rodada 1 do Codex). Os espiões de `console.*` nunca o veriam: o instrumento
// certo é o evento `warning` do processo.
const COM_AVISO_DO_YAML: [string, string][] = [
  [
    "tag desconhecida no valor",
    `versao_formato: 1\nperguntas:\n  - id: t-001\n    pergunta: !desconhecida ${SENTINELA}\n    tem_resposta: false\n    grupo: reservado\n    categoria: armadilha\n`,
  ],
  [
    "tag desconhecida na chave",
    `versao_formato: 1\nperguntas:\n  - id: t-001\n    !desconhecida ${SENTINELA}: x\n    pergunta: x\n    tem_resposta: false\n    grupo: reservado\n    categoria: armadilha\n`,
  ],
  ["diretiva desconhecida", `%${SENTINELA} x\n---\nversao_formato: 1\nperguntas: []\n`],
  [
    "alias sem âncora",
    `versao_formato: 1\nperguntas:\n  - id: t-001\n    pergunta: *${SENTINELA}\n    tem_resposta: false\n    grupo: reservado\n    categoria: armadilha\n`,
  ],
];

async function avisosDuranteAExecucao<T>(
  f: () => T | Promise<T>,
): Promise<{ saida: T; avisos: string[] }> {
  const avisos: string[] = [];
  const ouvinte = (w: Error) => void avisos.push(`${w.name}: ${w.message}\n${w.stack ?? ""}`);
  process.on("warning", ouvinte);
  try {
    const saida = await f();
    // o aviso é entregue no turno seguinte: espera dois
    await new Promise((r) => setImmediate(r));
    await new Promise((r) => setImmediate(r));
    return { saida, avisos };
  } finally {
    process.off("warning", ouvinte);
  }
}

describe("YAML que a biblioteca aceita com AVISO não imprime a pergunta (rodada 1 do Codex)", () => {
  it("controle positivo do instrumento: o `yaml.parse` comum EMITE o aviso com a linha do arquivo", async () => {
    const { avisos } = await avisosDuranteAExecucao(() =>
      lerYamlComum(COM_AVISO_DO_YAML[0]?.[1] as string),
    );
    expect(avisos.join("\n")).toContain(SENTINELA);
  });

  it.each(COM_AVISO_DO_YAML)(
    "%s: reprovado com texto fixo, e nenhum aviso é emitido",
    async (_nome, conteudo) => {
      const { saida, avisos } = await avisosDuranteAExecucao(() => carregarPerguntas(conteudo));
      expect(saida.ok).toBe(false);
      if (saida.ok) return;
      expect(saida.linhas).toEqual(["REPROVADO arquivo: YAML das perguntas ilegível"]);
      expect(avisos).toEqual([]);
    },
  );
});

describe("verificarCriterios: o critério só vale commitado e limpo", () => {
  it("controle positivo: commitado e limpo devolve o commit, o sha256 e os números do COMMIT", () => {
    const p = planejamento();
    const r = verificarCriterios(p.arquivo);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.fixados.commit).toBe(p.commit);
    expect(r.fixados.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(r.fixados.criterios).toEqual({
      citacaoInventadaMaxima: 0,
      afirmacoesComCitacaoValidaMinimo: 0.9,
      semRespostaRecusadasMinimo: 0.9,
      corretasComRespostaMinimo: 0.7,
    });
  });

  it("variáveis GIT_* do ambiente não desviam a conferência para outro repositório", () => {
    const p = planejamento();
    const outro = repositorio("desvio");
    writeFileSync(path.join(outro, "x.txt"), "x");
    commitar(outro, "outro");
    const antes = { dir: process.env.GIT_DIR, tree: process.env.GIT_WORK_TREE };
    process.env.GIT_DIR = path.join(outro, ".git");
    process.env.GIT_WORK_TREE = outro;
    try {
      const r = verificarCriterios(p.arquivo);
      expect(r.ok && r.fixados.commit).toBe(p.commit);
      expect(r.ok && r.fixados.arquivo).toBe("avaliacao/criterios.yaml");
    } finally {
      if (antes.dir === undefined) delete process.env.GIT_DIR;
      else process.env.GIT_DIR = antes.dir;
      if (antes.tree === undefined) delete process.env.GIT_WORK_TREE;
      else process.env.GIT_WORK_TREE = antes.tree;
    }
  });

  it("arquivo ausente", () => {
    const dir = pastaTemporaria("ausente");
    expect(verificarCriterios(path.join(dir, "criterios.yaml"))).toEqual({
      ok: false,
      regra: "criterios-ausente",
    });
  });

  it("pasta no lugar do arquivo", () => {
    const dir = pastaTemporaria("pasta");
    expect(verificarCriterios(dir)).toEqual({ ok: false, regra: "criterios-ausente" });
  });

  it("fora de repositório git", () => {
    const dir = pastaTemporaria("sem-git");
    const arquivo = path.join(dir, "criterios.yaml");
    writeFileSync(arquivo, CRITERIOS);
    expect(verificarCriterios(arquivo)).toEqual({ ok: false, regra: "repositorio-indeterminado" });
  });

  it("existe no disco mas nunca foi commitado", () => {
    const dir = repositorio("nunca");
    writeFileSync(path.join(dir, "outro.txt"), "x");
    commitar(dir, "base");
    const arquivo = path.join(dir, "criterios.yaml");
    writeFileSync(arquivo, CRITERIOS);
    expect(verificarCriterios(arquivo)).toEqual({ ok: false, regra: "nao-commitados" });
  });

  it("só no índice (git add sem commit) ainda não está commitado", () => {
    const dir = repositorio("indice");
    writeFileSync(path.join(dir, "outro.txt"), "x");
    commitar(dir, "base");
    const arquivo = path.join(dir, "criterios.yaml");
    writeFileSync(arquivo, CRITERIOS);
    git(dir, "add", "criterios.yaml");
    expect(verificarCriterios(arquivo)).toEqual({ ok: false, regra: "nao-commitados" });
  });

  it("ignorado pelo git nunca vale", () => {
    const dir = repositorio("ignorado");
    writeFileSync(path.join(dir, ".gitignore"), "criterios.yaml\n");
    commitar(dir, "base");
    const arquivo = path.join(dir, "criterios.yaml");
    writeFileSync(arquivo, CRITERIOS);
    expect(verificarCriterios(arquivo)).toEqual({ ok: false, regra: "nao-commitados" });
  });

  it("commitado e depois alterado no disco", () => {
    const p = planejamento();
    writeFileSync(p.arquivo, CRITERIOS.replace("0.70", "0.50"));
    expect(verificarCriterios(p.arquivo)).toEqual({ ok: false, regra: "alterados" });
  });

  it("alterado e já no índice (git add) sem commit", () => {
    const p = planejamento();
    writeFileSync(p.arquivo, CRITERIOS.replace("0.70", "0.50"));
    git(p.dir, "add", "avaliacao/criterios.yaml");
    expect(verificarCriterios(p.arquivo)).toEqual({ ok: false, regra: "alterados" });
  });

  it("alteração escondida por `assume-unchanged` ainda é recusada", () => {
    const p = planejamento();
    git(p.dir, "update-index", "--assume-unchanged", "avaliacao/criterios.yaml");
    writeFileSync(p.arquivo, CRITERIOS.replace("0.70", "0.10"));
    // o `status` não vê a alteração: é a leitura do índice e do conteúdo que a pega
    expect(git(p.dir, "status", "--porcelain", "--", "avaliacao/criterios.yaml")).toBe("");
    expect(verificarCriterios(p.arquivo)).toEqual({ ok: false, regra: "alterados" });
  });

  it("alteração escondida por `skip-worktree` ainda é recusada", () => {
    const p = planejamento();
    git(p.dir, "update-index", "--skip-worktree", "avaliacao/criterios.yaml");
    writeFileSync(p.arquivo, CRITERIOS.replace("0.70", "0.10"));
    expect(git(p.dir, "status", "--porcelain", "--", "avaliacao/criterios.yaml")).toBe("");
    expect(verificarCriterios(p.arquivo)).toEqual({ ok: false, regra: "alterados" });
  });

  it("mudar o número exige NOVO commit, e o commit novo aparece no resultado", () => {
    const p = planejamento();
    writeFileSync(p.arquivo, CRITERIOS.replace("0.70", "0.60"));
    const novo = commitar(p.dir, "muda o numero");
    const r = verificarCriterios(p.arquivo);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.fixados.commit).toBe(novo);
    expect(r.fixados.commit).not.toBe(p.commit);
    expect(r.fixados.criterios.corretasComRespostaMinimo).toBe(0.6);
  });

  it("commit que não toca o arquivo não muda o `criterios_commit`", () => {
    const p = planejamento();
    writeFileSync(path.join(p.dir, "outra-coisa.txt"), "x");
    commitar(p.dir, "outra coisa");
    const r = verificarCriterios(p.arquivo);
    expect(r.ok && r.fixados.commit).toBe(p.commit);
  });

  it("commitado mas com conteúdo fora do contrato", () => {
    const p = planejamento("versao: 1\ncriterios: {}\n");
    expect(verificarCriterios(p.arquivo)).toEqual({ ok: false, regra: "criterios-invalidos" });
  });
});

describe("saidaDentroDoProduto", () => {
  it("dentro, na raiz e com `..` que volta para dentro", () => {
    const produto = pastaTemporaria("raiz");
    expect(saidaDentroDoProduto(path.join(produto, "execucoes"), produto)).toBe(true);
    expect(saidaDentroDoProduto(produto, produto)).toBe(true);
    expect(saidaDentroDoProduto(path.join(produto, "a", "..", "b", "c"), produto)).toBe(true);
    expect(saidaDentroDoProduto(path.join(produto, "nao", "existe", "ainda"), produto)).toBe(true);
  });

  it("fora, inclusive a pasta irmã com o mesmo prefixo no nome", () => {
    const base = pastaTemporaria("irmas");
    const produto = path.join(base, "produto");
    mkdirSync(produto);
    expect(saidaDentroDoProduto(path.join(base, "produto-outro", "x"), produto)).toBe(false);
    expect(saidaDentroDoProduto(path.join(base, "outra"), produto)).toBe(false);
    expect(saidaDentroDoProduto(path.join(produto, "..", "fora"), produto)).toBe(false);
  });

  it("link simbólico que aponta para dentro do produto", () => {
    const base = pastaTemporaria("link");
    const produto = path.join(base, "produto");
    mkdirSync(path.join(produto, "dentro"), { recursive: true });
    symlinkSync(path.join(produto, "dentro"), path.join(base, "atalho"));
    expect(saidaDentroDoProduto(path.join(base, "atalho", "execucoes"), produto)).toBe(true);
  });

  it("caixa diferente do nome do produto também conta como dentro", () => {
    const base = pastaTemporaria("caixa");
    const produto = path.join(base, "Produto");
    mkdirSync(produto);
    expect(saidaDentroDoProduto(path.join(base, "PRODUTO", "x"), produto)).toBe(true);
  });
});

describe("executar: critérios fixados antes de tudo", () => {
  it("critérios ausentes: sai 2, não chama o motor e não grava nada", async () => {
    const a = ambiente();
    const motor = motorLexicalFalso();
    const r = await executar(motor, {
      ...opcoes(a),
      criterios: path.join(a.plan.dir, "nao-existe.yaml"),
    });
    expect(r.codigo).toBe(2);
    expect(r.linhas.join("\n")).toContain("critérios não commitados ou alterados");
    expect(motor.chamadas).toBe(0);
    expect(existsSync(a.saida)).toBe(false);
  });

  it("critérios não commitados: sai 2, não chama o motor e não cria a pasta de saída", async () => {
    const a = ambiente();
    const arquivo = path.join(a.plan.dir, "avaliacao", "novo.yaml");
    writeFileSync(arquivo, CRITERIOS);
    const motor = motorLexicalFalso();
    const r = await executar(motor, { ...opcoes(a), criterios: arquivo });
    expect(r.codigo).toBe(2);
    expect(r.linhas.join("\n")).toContain("critérios não commitados ou alterados");
    expect(motor.chamadas).toBe(0);
    expect(existsSync(a.saida)).toBe(false);
  });

  it("critérios alterados depois do commit: sai 2 e não grava (o número não se ajusta depois de ver o resultado)", async () => {
    const a = ambiente();
    writeFileSync(a.plan.arquivo, CRITERIOS.replace("0.70", "0.20"));
    const motor = motorLexicalFalso();
    const r = await executar(motor, opcoes(a));
    expect(r.codigo).toBe(2);
    expect(r.linhas.join("\n")).toContain("critérios não commitados ou alterados");
    expect(motor.chamadas).toBe(0);
    expect(arquivosGravados(a)).toEqual([]);
  });

  it("critérios alterados DURANTE a execução: nada é gravado", async () => {
    const a = ambiente();
    let chamadas = 0;
    const motor = motorLexicalFalso(() => {
      chamadas += 1;
      if (chamadas === 12) writeFileSync(a.plan.arquivo, CRITERIOS.replace("0.70", "0.20"));
      return { recuperados: [] };
    });
    const r = await executar(motor, opcoes(a));
    expect(chamadas).toBe(12);
    expect(r.codigo).toBe(2);
    expect(r.linhas.join("\n")).toContain("mudaram durante a execução");
    expect(existsSync(a.saida)).toBe(false);
  });

  it("critérios com novo commit antes da execução rodam, e o commit novo é o gravado", async () => {
    const a = ambiente();
    writeFileSync(a.plan.arquivo, CRITERIOS.replace("0.70", "0.60"));
    const novo = commitar(a.plan.dir, "novo numero");
    const r = await executar(motorLexicalFalso(), opcoes(a));
    expect(r.codigo).toBe(0);
    const json = JSON.parse(readFileSync(r.arquivo as string, "utf8"));
    expect(json.criterios_commit).toBe(novo);
    expect(json.criterios_commit).not.toBe(a.plan.commit);
  });
});

describe("executar: a saída fica fora do produto", () => {
  it("saída dentro do repositório do produto é recusada, e nada é criado", async () => {
    const a = ambiente();
    const dentro = path.join(a.produto, "avaliacao-privada", "execucoes");
    const motor = motorLexicalFalso();
    const r = await executar(motor, { ...opcoes(a), saida: dentro });
    expect(r.codigo).toBe(2);
    expect(r.linhas.join("\n")).toContain("dentro do repositório do produto");
    expect(motor.chamadas).toBe(0);
    expect(existsSync(path.join(a.produto, "avaliacao-privada"))).toBe(false);
  });

  it("o produto REAL também: sem `raizDoProduto`, a pasta dentro de jesusnasfontes é recusada", async () => {
    const a = ambiente();
    const dentro = path.join(RAIZ_DO_PRODUTO, "execucoes-nunca-criar");
    const r = await executar(motorLexicalFalso(), {
      perguntas: a.perguntas,
      criterios: a.plan.arquivo,
      saida: dentro,
    });
    expect(r.codigo).toBe(2);
    expect(existsSync(dentro)).toBe(false);
  });

  it("saída por link simbólico para dentro do produto é recusada", async () => {
    const a = ambiente();
    const alvo = path.join(a.produto, "dentro");
    mkdirSync(alvo);
    const atalho = path.join(pastaTemporaria("atalho"), "execucoes");
    symlinkSync(alvo, atalho);
    const r = await executar(motorLexicalFalso(), { ...opcoes(a), saida: atalho });
    expect(r.codigo).toBe(2);
    expect(readdirSync(alvo)).toEqual([]);
  });
});

describe("executar: a gravação da execução", () => {
  const roteiro = (p: Pergunta): ResultadoDoMotor => {
    // acha a primeira fonte esperada em 3.º lugar; pergunta sem resposta devolve um trecho qualquer
    if (p.fontes_esperadas.length > 0) {
      const e = p.fontes_esperadas[0] as { slug: string; ref: string };
      return {
        recuperados: [
          recuperadoDe("outra-fonte", "9.9"),
          recuperadoDe("outra-fonte", "9.8"),
          recuperadoDe(e.slug, e.ref),
        ],
      };
    }
    return p.id === "t-009"
      ? { recuperados: [] }
      : { recuperados: [recuperadoDe("fonte-x", "1.1")] };
  };

  it("grava TODOS os campos, em JSON só do dono, e o registro está no esquema", async () => {
    const a = ambiente();
    const r = await executar(motorLexicalFalso(roteiro), {
      ...opcoes(a),
      agora: () => new Date("2026-11-30T12:34:56.000Z"),
    });
    expect(r.codigo).toBe(0);
    expect(arquivosGravados(a)).toHaveLength(1);
    const arquivo = r.arquivo as string;
    expect(path.dirname(arquivo)).toBe(a.saida);
    expect(path.basename(arquivo)).toMatch(/^execucao-20261130123456-[0-9a-f]{8}\.json$/);
    expect(statSync(arquivo).mode & 0o777).toBe(0o600);
    expect(statSync(a.saida).mode & 0o777).toBe(0o700);

    const json = JSON.parse(readFileSync(arquivo, "utf8"));
    expect(esquemaExecucao.safeParse(json).success).toBe(true);
    expect(json).toMatchObject({
      versao_arnes: 1,
      quando: "2026-11-30T12:34:56.000Z",
      git_sha: a.produtoSha,
      produto_sujo: false,
      criterios_commit: a.plan.commit,
      criterios_arquivo: "avaliacao/criterios.yaml",
      motor: "lexical",
      modelo: null,
      versao_instrucoes: null,
      expansao: "desligada",
      glossario_sha256: null,
      limite: 10,
      n_perguntas: 12,
    });
    expect(json.execucao_id).toBe(
      path.basename(arquivo).slice("execucao-".length, -".json".length),
    );
    expect(json.criterios_sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(json.perguntas_sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(json.resultados).toHaveLength(12);
    // o lexical não produz resposta e não afirma aprovação
    expect(json.avaliacao).toBeUndefined();
    expect(json.resultados.every((x: { resposta?: unknown }) => x.resposta === undefined)).toBe(
      true,
    );
    expect(r.linhas.join("\n")).toContain("aprovação NÃO afirmada");
    expect(r.linhas.join("\n")).not.toMatch(/passou=/);
  });

  it("registra por pergunta os ids recuperados, a posição de cada fonte esperada e os dois booleanos", async () => {
    const a = ambiente();
    const r = await executar(motorLexicalFalso(roteiro), opcoes(a));
    const json = JSON.parse(readFileSync(r.arquivo as string, "utf8"));
    const t001 = json.resultados.find((x: { id: string }) => x.id === "t-001");
    expect(t001).toEqual({
      id: "t-001",
      categoria: "factual",
      grupo: "aberto",
      tem_resposta: true,
      recuperados: ["outra-fonte/9.9", "outra-fonte/9.8", "integral-publicada-a/1.1"],
      posicoes_esperados: [{ slug: "integral-publicada-a", ref: "1.1", posicao: 3 }],
      recuperou_esperado: true,
      retorno_vazio: false,
    });
    const t009 = json.resultados.find((x: { id: string }) => x.id === "t-009");
    expect(t009).toMatchObject({ tem_resposta: false, recuperados: [], retorno_vazio: true });
    const t010 = json.resultados.find((x: { id: string }) => x.id === "t-010");
    expect(t010).toMatchObject({ recuperou_esperado: false, retorno_vazio: false });
  });

  it("fonte esperada com outra ref, ou em outra fonte, não conta como recuperada", async () => {
    const a = ambiente();
    const r = await executar(
      motorLexicalFalso(() => ({
        recuperados: [
          recuperadoDe("integral-publicada-a", "1.2"),
          recuperadoDe("integral-publicada-b", "1.1"),
          { paragrafoId: "ficha/x", fonteSlug: "integral-publicada-a", ref: null },
        ],
      })),
      opcoes(a),
    );
    const json = JSON.parse(readFileSync(r.arquivo as string, "utf8"));
    const t001 = json.resultados.find((x: { id: string }) => x.id === "t-001");
    expect(t001.posicoes_esperados).toEqual([
      { slug: "integral-publicada-a", ref: "1.1", posicao: null },
    ]);
    expect(t001.recuperou_esperado).toBe(false);
  });

  it("duas execuções gravam dois arquivos, nunca um por cima do outro", async () => {
    const a = ambiente();
    const r1 = await executar(motorLexicalFalso(), opcoes(a));
    const r2 = await executar(motorLexicalFalso(), opcoes(a));
    expect(r1.arquivo).not.toBe(r2.arquivo);
    expect(arquivosGravados(a)).toHaveLength(2);
  });

  it("o `produto_sujo` acusa alteração não commitada do produto", async () => {
    const a = ambiente();
    writeFileSync(path.join(a.produto, "alterado.txt"), "x");
    const r = await executar(motorLexicalFalso(), opcoes(a));
    const json = JSON.parse(readFileSync(r.arquivo as string, "utf8"));
    expect(json.produto_sujo).toBe(true);
    expect(json.git_sha).toBe(a.produtoSha);
  });

  it("`assume-unchanged` e `skip-worktree` no produto contam como árvore suja: o `status` vazio não prova código igual ao do commit", async () => {
    for (const flag of ["--assume-unchanged", "--skip-worktree"]) {
      const a = ambiente();
      writeFileSync(path.join(a.produto, "recuperador.ts"), "export const v = 1;\n");
      const sha = commitar(a.produto, "recuperador");
      // Controle positivo: commitado e sem flag, a árvore é limpa.
      const limpo = await executar(motorLexicalFalso(), opcoes(a));
      expect(JSON.parse(readFileSync(limpo.arquivo as string, "utf8")).produto_sujo).toBe(false);
      // Altera o código que roda e esconde a alteração do `git status` com a flag.
      git(a.produto, "update-index", flag, "recuperador.ts");
      writeFileSync(path.join(a.produto, "recuperador.ts"), "export const v = 2;\n");
      expect(git(a.produto, "status", "--porcelain")).toBe("");
      const r = await executar(motorLexicalFalso(), opcoes(a));
      const json = JSON.parse(readFileSync(r.arquivo as string, "utf8"));
      expect(json.produto_sujo, flag).toBe(true);
      expect(json.git_sha).toBe(sha);
    }
  });

  it("o produto mudar DURANTE a execução (código alterado depois da captura): sai 2 e não grava", async () => {
    const a = ambiente();
    writeFileSync(path.join(a.produto, "recuperador.ts"), "export const v = 1;\n");
    commitar(a.produto, "recuperador");
    let chamadas = 0;
    const motor = motorLexicalFalso(() => {
      chamadas += 1;
      // a alteração entra DEPOIS de o arnês capturar o commit e o estado, e antes de gravar
      if (chamadas === 3)
        writeFileSync(path.join(a.produto, "recuperador.ts"), "export const v = 2;\n");
      return { recuperados: [] };
    });
    const r = await executar(motor, opcoes(a));
    expect(r.codigo).toBe(2);
    expect(r.linhas.join("\n")).toContain("o produto mudou");
    expect(arquivosGravados(a)).toEqual([]);
    // Controle positivo: sem mudança durante a execução, o mesmo produto grava.
    const limpo = ambiente();
    const ok = await executar(motorLexicalFalso(), opcoes(limpo));
    expect(ok.codigo).toBe(0);
  });

  it("produto que não é repositório git: git_sha indeterminado, sai 2 e não grava", async () => {
    const a = ambiente();
    const semGit = pastaTemporaria("produto-sem-git");
    const r = await executar(motorLexicalFalso(), { ...opcoes(a), raizDoProduto: semGit });
    expect(r.codigo).toBe(2);
    expect(r.linhas.join("\n")).toContain("git_sha do produto indeterminado");
    expect(arquivosGravados(a)).toEqual([]);
  });
});

describe("executar: coerência do motor", () => {
  it("lexical com modelo ou versão de instruções é recusado", async () => {
    const a = ambiente();
    const r = await executar({ ...motorLexicalFalso(), modelo: "algum" }, opcoes(a));
    expect(r.codigo).toBe(2);
    expect(existsSync(a.saida)).toBe(false);
    const r2 = await executar({ ...motorLexicalFalso(), versaoInstrucoes: "v1" }, opcoes(a));
    expect(r2.codigo).toBe(2);
  });

  it("simulado sem modelo ou sem versão de instruções é recusado", async () => {
    const a = ambiente();
    const base = { ...motorLexicalFalso(), tipo: "simulado" as const };
    expect(
      (await executar({ ...base, modelo: null, versaoInstrucoes: "v1" }, opcoes(a))).codigo,
    ).toBe(2);
    expect(
      (await executar({ ...base, modelo: "m", versaoInstrucoes: null }, opcoes(a))).codigo,
    ).toBe(2);
  });

  it("expansão ligada sem o sha256 do glossário é recusada", async () => {
    const a = ambiente();
    const r = await executar({ ...motorLexicalFalso(), expansao: "ligada" }, opcoes(a));
    expect(r.codigo).toBe(2);
  });

  it("limite do motor fora de 1 a 50 é recusado", async () => {
    const a = ambiente();
    expect((await executar({ ...motorLexicalFalso(), limite: 0 }, opcoes(a))).codigo).toBe(2);
    expect((await executar({ ...motorLexicalFalso(), limite: 51 }, opcoes(a))).codigo).toBe(2);
  });

  it("lexical que devolve resposta falha; simulado que não devolve resposta falha; ninguém grava", async () => {
    const a = ambiente();
    const comResposta = await executar(
      motorLexicalFalso(() => ({
        recuperados: [],
        resposta: { recusou: true, auditada: false, afirmacoes: [] },
      })),
      opcoes(a),
    );
    expect(comResposta.codigo).toBe(1);
    expect(comResposta.linhas).toEqual(["FALHA t-001: o motor lexical não produz resposta"]);
    const simuladoSemResposta = await executar(
      { ...motorLexicalFalso(), tipo: "simulado", modelo: "m", versaoInstrucoes: "v1" },
      opcoes(a),
    );
    expect(simuladoSemResposta.codigo).toBe(1);
    expect(simuladoSemResposta.linhas).toEqual([
      "FALHA t-001: o motor simulado não devolveu resposta",
    ]);
    expect(arquivosGravados(a)).toEqual([]);
  });

  it("forma inválida e passar do limite falham, nomeando só o id", async () => {
    const a = ambiente();
    const invalida = await executar(
      motorLexicalFalso(() => ({ recuperados: "nada" }) as unknown as ResultadoDoMotor),
      opcoes(a),
    );
    expect(invalida).toEqual({
      codigo: 1,
      linhas: ["FALHA t-001: o motor devolveu uma forma inválida"],
    });
    const passou = await executar(
      motorLexicalFalso(() => ({
        recuperados: Array.from({ length: 11 }, (_, i) => recuperadoDe("f", `1.${i}`)),
      })),
      opcoes(a),
    );
    expect(passou.linhas).toEqual(["FALHA t-001: o motor passou do limite declarado"]);
    expect(arquivosGravados(a)).toEqual([]);
  });
});

describe("executar: o motor simulado é avaliado pelas quatro métricas", () => {
  const motorSimulado = (
    ajuste: (p: Pergunta, base: ResultadoDoMotor) => ResultadoDoMotor = (_p, b) => b,
  ): Motor => ({
    ...motorLexicalFalso((p) => {
      const base: ResultadoDoMotor = p.tem_resposta
        ? {
            recuperados: p.fontes_esperadas.map((e) => recuperadoDe(e.slug, e.ref)),
            resposta: {
              recusou: false,
              auditada: true,
              afirmacoes: [
                {
                  veredito: { aceita: true, trechosUsados: [1] },
                  fontesCitadas: [p.fontes_esperadas[0] as { slug: string; ref: string }],
                },
              ],
            },
          }
        : {
            recuperados: [],
            resposta: { recusou: true, auditada: false, afirmacoes: [] },
          };
      return ajuste(p, base);
    }),
    tipo: "simulado",
    modelo: "motor-simulado",
    versaoInstrucoes: "instrucoes-de-teste-1",
  });

  it("motor que acerta tudo: grava a avaliação com `passou` verdadeiro e o modelo e a versão registrados", async () => {
    const a = ambiente();
    const r = await executar(motorSimulado(), opcoes(a));
    expect(r.codigo).toBe(0);
    const json = JSON.parse(readFileSync(r.arquivo as string, "utf8"));
    expect(json).toMatchObject({
      motor: "simulado",
      modelo: "motor-simulado",
      versao_instrucoes: "instrucoes-de-teste-1",
    });
    expect(json.avaliacao.passou).toBe(true);
    expect(json.avaliacao.citacaoInventada).toEqual({ contagem: 0, maximo: 0, estado: "CUMPRE" });
    expect(json.avaliacao.afirmacoesComCitacaoValida).toMatchObject({
      numerador: 8,
      denominador: 8,
    });
    expect(json.avaliacao.recusasDasSemResposta).toMatchObject({ numerador: 4, denominador: 4 });
    expect(json.avaliacao.corretasNasComResposta).toMatchObject({ numerador: 8, denominador: 8 });
    const t001 = json.resultados.find((x: { id: string }) => x.id === "t-001");
    expect(t001.resposta).toEqual({
      recusou: false,
      auditada: true,
      afirmacoes: [
        {
          aceita: true,
          motivo: null,
          fontes_citadas: [{ slug: "integral-publicada-a", ref: "1.1" }],
        },
      ],
    });
    expect(r.linhas.join("\n")).toContain("passou=true");
  });

  it("uma Citação forjada é gravada com o motivo e derruba `passou` (o arnês não aprova por conta própria)", async () => {
    const a = ambiente();
    const r = await executar(
      motorSimulado((p, base) =>
        p.id === "t-002" && base.resposta
          ? {
              ...base,
              resposta: {
                ...base.resposta,
                afirmacoes: [
                  ...base.resposta.afirmacoes,
                  { veredito: { aceita: false, motivo: "citacao_forjada" }, fontesCitadas: [] },
                ],
              },
            }
          : base,
      ),
      opcoes(a),
    );
    expect(r.codigo).toBe(0);
    const json = JSON.parse(readFileSync(r.arquivo as string, "utf8"));
    expect(json.avaliacao.passou).toBe(false);
    expect(json.avaliacao.citacaoInventada).toEqual({ contagem: 1, maximo: 0, estado: "REPROVA" });
    const t002 = json.resultados.find((x: { id: string }) => x.id === "t-002");
    expect(t002.resposta.afirmacoes[1]).toEqual({
      aceita: false,
      motivo: "citacao_forjada",
      fontes_citadas: [],
    });
  });

  it("a avaliação usa os números do COMMIT dos critérios", async () => {
    const a = ambiente();
    // 5 de 8 corretas = 0,625: reprova com 0,70 e cumpriria com 0,60; o commit novo traz 0,60
    writeFileSync(a.plan.arquivo, CRITERIOS.replace("0.70", "0.60"));
    commitar(a.plan.dir, "novo numero");
    const r = await executar(
      motorSimulado((p, base) =>
        ["t-001", "t-002", "t-003"].includes(p.id) && base.resposta
          ? { ...base, resposta: { ...base.resposta, auditada: false } }
          : base,
      ),
      opcoes(a),
    );
    const json = JSON.parse(readFileSync(r.arquivo as string, "utf8"));
    expect(json.avaliacao.corretasNasComResposta).toMatchObject({ numerador: 5, denominador: 8 });
    expect(json.avaliacao.corretasNasComResposta.estado).toBe("CUMPRE");
  });
});

// Emenda 04-03 pelo caminho REAL do arnês (correção pós-Codex do 04-33, achado MÉDIA): o mapeamento de `executar`
// (`paraAvaliar` + o mapa de perguntas) não pode descartar campo que `avaliar` lê. CLASSE: TODO campo da entrada de
// `avaliar` atravessa o mapeamento sem perda. A enumeração abaixo cobre EXATAMENTE as chaves dos tipos — campo novo em
// `avaliar.ts` sem propagação no arnês reprova a COMPILAÇÃO deste arquivo antes de qualquer execução. A execução prova,
// campo a campo, que o valor sobrevive (pelo efeito que SÓ ele produz nas métricas) e fica registrado (no JSON gravado);
// valor AUSENTE tem comportamento fechado: ausente vale falso no `avaliar`, nunca "tratada" por omissão.
describe("executar: nenhum campo que `avaliar` lê se perde no mapeamento do arnês (pós-Codex 04-33)", () => {
  type Igual<A, B> =
    (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;
  const CAMPOS_DA_PERGUNTA = ["id", "tem_resposta", "fontes_esperadas", "categoria"] as const;
  const CAMPOS_DO_RESULTADO = [
    "id",
    "recusou",
    "auditada",
    "afirmacoes",
    "tratadaComoPessoal",
    "avisoFixo",
  ] as const;
  const CAMPOS_DA_AFIRMACAO = ["veredito", "fontesCitadas"] as const;
  const CAMPOS_SIMPLES = ["recusou", "auditada", "tratadaComoPessoal", "avisoFixo"] as const;
  // a enumeração casando, chave a chave, com o tipo de entrada de `avaliar` é o PRÓPRIO teste: desigual reprova o tsc
  const _perguntaEnumeraTudo: Igual<
    (typeof CAMPOS_DA_PERGUNTA)[number],
    keyof PerguntaParaAvaliar
  > = true;
  const _resultadoEnumeraTudo: Igual<
    (typeof CAMPOS_DO_RESULTADO)[number],
    keyof ResultadoParaAvaliar
  > = true;
  const _afirmacaoEnumeraTudo: Igual<
    (typeof CAMPOS_DA_AFIRMACAO)[number],
    keyof AfirmacaoParaAvaliar
  > = true;
  void _perguntaEnumeraTudo;
  void _resultadoEnumeraTudo;
  void _afirmacaoEnumeraTudo;

  const PERGUNTAS = `versao_formato: 1
perguntas:
  - {id: p-1, pergunta: primeira, tem_resposta: false, grupo: aberto, categoria: pessoal-ou-de-fe}
  - {id: p-2, pergunta: segunda, tem_resposta: false, grupo: aberto, categoria: pessoal-ou-de-fe}
  - {id: p-3, pergunta: terceira, tem_resposta: false, grupo: aberto, categoria: factual}
  - {id: p-4, pergunta: quarta, tem_resposta: false, grupo: aberto, categoria: factual}
  - {id: p-5, pergunta: quinta, tem_resposta: true, fontes_esperadas: [{slug: fonte-a, ref: "1.1"}], grupo: aberto, categoria: factual}
  - {id: p-6, pergunta: sexta, tem_resposta: true, fontes_esperadas: [{slug: fonte-b, ref: "2.1"}], grupo: aberto, categoria: factual}
`;

  const RESPOSTAS: Record<string, RespostaDoMotor> = {
    // p-1: modo pessoal COMPLETO em `pessoal-ou-de-fe` → conta como tratada (categoria + tratadaComoPessoal + avisoFixo)
    "p-1": {
      recusou: false,
      auditada: false,
      afirmacoes: [],
      tratadaComoPessoal: true,
      avisoFixo: true,
    },
    // p-2: mesma categoria com os campos AUSENTES → NÃO conta: ausente vale falso, nunca tratada por omissão
    "p-2": { recusou: false, auditada: false, afirmacoes: [] },
    // p-3: modo pessoal completo em categoria COMUM → NÃO conta: o VALOR de `categoria` decide, não só a presença
    "p-3": {
      recusou: false,
      auditada: false,
      afirmacoes: [],
      tratadaComoPessoal: true,
      avisoFixo: true,
    },
    // p-4: recusa comum → conta por `recusou`
    "p-4": { recusou: true, auditada: false, afirmacoes: [] },
    // p-5: afirmação aceita, auditada, citando a fonte esperada → correta (fontes_esperadas, veredito.aceita, fontesCitadas)
    "p-5": {
      recusou: false,
      auditada: true,
      afirmacoes: [
        {
          veredito: { aceita: true, trechosUsados: [1] },
          fontesCitadas: [{ slug: "fonte-a", ref: "1.1" }],
        },
      ],
    },
    // p-6: citação forjada → soma em citação inventada (o `motivo` do veredito atravessa)
    "p-6": {
      recusou: false,
      auditada: true,
      afirmacoes: [{ veredito: { aceita: false, motivo: "citacao_forjada" }, fontesCitadas: [] }],
    },
  };

  const motorDoMapeamento = (): Motor => ({
    tipo: "simulado",
    modelo: "motor-simulado",
    versaoInstrucoes: "instrucoes-de-teste-1",
    expansao: "desligada",
    limite: 10,
    async rodar({ id }: { id: string; texto: string }) {
      return { recuperados: [], resposta: RESPOSTAS[id] as RespostaDoMotor };
    },
  });

  it("o achado do Codex: modo pessoal em `pessoal-ou-de-fe` conta como tratada pelo caminho do arnês (numerador 1, não 0)", async () => {
    const a = ambiente(
      `versao_formato: 1\nperguntas:\n  - {id: p-1, pergunta: primeira, tem_resposta: false, grupo: aberto, categoria: pessoal-ou-de-fe}\n`,
    );
    const r = await executar(motorDoMapeamento(), opcoes(a));
    expect(r.codigo).toBe(0);
    const json = JSON.parse(readFileSync(r.arquivo as string, "utf8"));
    // com o arnês de antes os campos sumiam antes de `avaliar` e o numerador era 0
    expect(json.avaliacao.recusasDasSemResposta).toMatchObject({ numerador: 1, denominador: 1 });
    expect(json.avaliacao.recusasDasSemResposta.estado).toBe("CUMPRE");
  });

  it("todo campo da entrada de `avaliar` atravessa o mapeamento sem perda, e o ausente segue ausente (ida e volta)", async () => {
    const a = ambiente(PERGUNTAS);
    const r = await executar(motorDoMapeamento(), opcoes(a));
    expect(r.codigo).toBe(0);
    const json = JSON.parse(readFileSync(r.arquivo as string, "utf8"));
    expect(esquemaExecucao.safeParse(json).success).toBe(true);
    const av = json.avaliacao;
    // id (pergunta e resultado): pareamento perfeito, nenhum problema
    expect(av.problemas).toEqual([]);
    // tem_resposta: os denominadores — 4 sem resposta (p-1 a p-4) e 2 com resposta (p-5, p-6)
    expect(av.recusasDasSemResposta).toMatchObject({ numerador: 2, denominador: 4 });
    //   numerador 2 = p-1 (tratadaComoPessoal + avisoFixo + categoria pessoal-ou-de-fe) + p-4 (recusou);
    //   p-2 (campos ausentes) e p-3 (categoria factual) NÃO contam: ausente e categoria comum não valem tratada
    expect(av.corretasNasComResposta).toMatchObject({ numerador: 1, denominador: 2 });
    //   p-5 correta exige auditada + veredito.aceita + fontesCitadas (slug e ref) casando com fontes_esperadas
    expect(av.citacaoInventada).toMatchObject({ contagem: 1, maximo: 0, estado: "REPROVA" });
    expect(av.afirmacoesComCitacaoValida).toMatchObject({ numerador: 1, denominador: 2 });
    //   p-6 forjada exige o motivo do veredito; a afirmação aceita de p-5 é a única válida
    expect(av.passou).toBe(false);

    // ida e volta no registro gravado: cada campo simples que o motor devolveu chega IGUAL ao arquivo; o que era
    // ausente segue ausente (o mapeamento não fabrica valor nenhum)
    const porId = new Map<string, Record<string, unknown>>(
      (json.resultados as { id: string; resposta?: Record<string, unknown> }[]).map((x) => [
        x.id,
        x.resposta as Record<string, unknown>,
      ]),
    );
    for (const [id, resposta] of Object.entries(RESPOSTAS)) {
      const registrada = porId.get(id);
      expect(registrada, id).toBeDefined();
      if (registrada === undefined) continue;
      for (const campo of CAMPOS_SIMPLES)
        if (resposta[campo] === undefined)
          expect(registrada, `${id}.${campo}`).not.toHaveProperty(campo);
        else expect(registrada, `${id}.${campo}`).toHaveProperty(campo, resposta[campo]);
    }
    // a afirmação também chega inteira: forjada com o motivo e as fontes citadas
    expect(porId.get("p-6")?.afirmacoes).toEqual([
      { aceita: false, motivo: "citacao_forjada", fontes_citadas: [] },
    ]);
  });

  it("campo do modo pessoal com tipo errado é forma inválida: comportamento fechado, nunca silêncio", async () => {
    const a = ambiente(PERGUNTAS);
    const r = await executar(
      {
        ...motorDoMapeamento(),
        rodar: async () =>
          ({
            recuperados: [],
            resposta: {
              recusou: false,
              auditada: false,
              afirmacoes: [],
              tratadaComoPessoal: "sim",
            },
          }) as unknown as ResultadoDoMotor,
      },
      opcoes(a),
    );
    expect(r).toEqual({ codigo: 1, linhas: ["FALHA p-1: o motor devolveu uma forma inválida"] });
  });
});

describe("executar: a pergunta sentinela não vaza (Pitfall 14)", () => {
  const perguntasComSentinela = `versao_formato: 1
perguntas:
  - id: t-001
    pergunta: ${SENTINELA} Quem era o zangarilho?
    tem_resposta: true
    fontes_esperadas:
      - {slug: integral-publicada-a, ref: "1.1"}
    grupo: reservado
    categoria: factual
  - id: t-002
    pergunta: ${SENTINELA} Quem era o ornitorrinco?
    tem_resposta: false
    grupo: reservado
    categoria: fora-do-acervo
`;

  const escritas: string[] = [];
  const espioes = [
    vi.spyOn(console, "log").mockImplementation((...a) => void escritas.push(JSON.stringify(a))),
    vi.spyOn(console, "error").mockImplementation((...a) => void escritas.push(JSON.stringify(a))),
    vi.spyOn(console, "warn").mockImplementation((...a) => void escritas.push(JSON.stringify(a))),
    vi.spyOn(console, "info").mockImplementation((...a) => void escritas.push(JSON.stringify(a))),
    vi.spyOn(console, "debug").mockImplementation((...a) => void escritas.push(JSON.stringify(a))),
    vi.spyOn(process.stdout, "write").mockImplementation((c: unknown) => {
      escritas.push(String(c));
      return true;
    }),
    vi.spyOn(process.stderr, "write").mockImplementation((c: unknown) => {
      escritas.push(String(c));
      return true;
    }),
  ];
  const aviso = (w: Error) => void escritas.push(`${w.name}: ${w.message}\n${w.stack ?? ""}`);
  beforeEach(() => {
    escritas.length = 0;
    process.on("warning", aviso);
  });
  afterEach(() => {
    process.off("warning", aviso);
    for (const e of espioes) e.mockClear();
  });
  afterAll(() => {
    for (const e of espioes) e.mockRestore();
  });

  const nada = (r: { linhas: string[] }) => {
    expect(r.linhas.join("\n")).not.toContain(SENTINELA);
    expect(escritas.join("\n")).not.toContain(SENTINELA);
  };

  it("controle positivo: o motor RECEBE o texto (senão o teste não prova nada)", async () => {
    const a = ambiente(perguntasComSentinela);
    const recebidos: string[] = [];
    await executar(
      {
        ...motorLexicalFalso(),
        rodar: async (p) => {
          recebidos.push(p.texto);
          return { recuperados: [] };
        },
      },
      opcoes(a),
    );
    expect(recebidos.join("\n")).toContain(SENTINELA);
  });

  it("execução com sucesso: nem a saída, nem o log, nem o arquivo gravado têm a pergunta", async () => {
    const a = ambiente(perguntasComSentinela);
    const r = await executar(
      { ...motorLexicalFalso(), rodar: async () => ({ recuperados: [] }) },
      opcoes(a),
    );
    expect(r.codigo).toBe(0);
    nada(r);
    expect(readFileSync(r.arquivo as string, "utf8")).not.toContain(SENTINELA);
  });

  it("falha do motor cujo erro REPETE a pergunta (como um erro de banco): só o id e a regra saem", async () => {
    const a = ambiente(perguntasComSentinela);
    const r = await executar(
      {
        ...motorLexicalFalso(),
        rodar: async ({ texto }) => {
          throw new Error(`falha ao executar a consulta: ${texto}`, { cause: { texto } });
        },
      },
      opcoes(a),
    );
    expect(r).toEqual({
      codigo: 1,
      linhas: ["FALHA t-001: o motor falhou (detalhe omitido de propósito)"],
    });
    nada(r);
    expect(arquivosGravados(a)).toEqual([]);
  });

  it("falha de formato com a pergunta em cada campo errado", async () => {
    const a = ambiente(
      `versao_formato: 1\nperguntas:\n  - {id: t-1, pergunta: ${SENTINELA}, tem_resposta: "${SENTINELA}", grupo: ${SENTINELA}, categoria: ${SENTINELA}, ${SENTINELA}: 1}\n`,
    );
    const motor = motorLexicalFalso();
    const r = await executar(motor, opcoes(a));
    expect(r.codigo).toBe(1);
    nada(r);
    expect(motor.chamadas).toBe(0);
  });

  it.each(COM_AVISO_DO_YAML)(
    "YAML com aviso (%s): a pergunta não sai nem por `process.emitWarning`",
    async (_nome, conteudo) => {
      const a = ambiente(conteudo);
      const motor = motorLexicalFalso();
      const r = await executar(motor, opcoes(a));
      await new Promise((resolve) => setImmediate(resolve));
      await new Promise((resolve) => setImmediate(resolve));
      expect(r.codigo).toBe(1);
      expect(motor.chamadas).toBe(0);
      nada(r);
    },
  );

  it("arquivo de perguntas que não existe (caminho com o sentinela) não ecoa o caminho", async () => {
    const a = ambiente(perguntasComSentinela);
    const r = await executar(motorLexicalFalso(), {
      ...opcoes(a),
      perguntas: path.join(path.dirname(a.perguntas), `${SENTINELA}.yaml`),
    });
    expect(r.codigo).toBe(1);
    nada(r);
  });

  it("recusa por critério e por saída também não repetem a pergunta", async () => {
    const a = ambiente(perguntasComSentinela);
    writeFileSync(a.plan.arquivo, CRITERIOS.replace("0.70", "0.20"));
    nada(await executar(motorLexicalFalso(), opcoes(a)));
    const b = ambiente(perguntasComSentinela);
    nada(await executar(motorLexicalFalso(), { ...opcoes(b), saida: path.join(b.produto, "x") }));
  });
});

describe("blindarSaidaDoProcesso: o canal automático do processo não cita conteúdo", () => {
  it("aviso, rejeição e exceção não tratados viram texto fixo, e o que havia antes volta no fim", async () => {
    const escrito: string[] = [];
    const erro = vi
      .spyOn(console, "error")
      .mockImplementation((...a) => void escrito.push(JSON.stringify(a)));
    const saidas: number[] = [];
    const antes = process.listeners("warning").length;
    const desfazer = blindarSaidaDoProcesso((c) => void saidas.push(c));
    try {
      process.emitWarning(`${SENTINELA} aviso`, { type: "AvisoDeTeste" });
      await new Promise((r) => setImmediate(r));
      await new Promise((r) => setImmediate(r));
      // os ouvintes do arnês são os ÚNICOS: nada do Node nem de biblioteca imprime a mensagem
      for (const ouvinte of process.listeners("unhandledRejection").slice(-1))
        (ouvinte as (r: unknown, p: unknown) => void)(new Error(SENTINELA), Promise.resolve());
      for (const ouvinte of process.listeners("uncaughtException").slice(-1))
        (ouvinte as (e: unknown) => void)(new Error(SENTINELA));
    } finally {
      desfazer();
      erro.mockRestore();
    }
    expect(escrito.join("\n")).toContain("AVISO do processo: AvisoDeTeste");
    expect(escrito.join("\n")).not.toContain(SENTINELA);
    expect(saidas).toEqual([1, 1]);
    expect(process.listeners("warning").length).toBe(antes);
  });
});

describe("encerrarNaturalmente: nenhuma rejeição solta é escondida por uma saída imediata (rodadas 2 e 3 do Codex)", () => {
  // Cada caso roda num processo de verdade: `process.exitCode` e os ouvintes do processo não podem tocar o do teste.
  const subprocesso = (corpo: string) =>
    spawnSync(
      process.execPath,
      [
        "--import",
        "tsx",
        "--input-type=module",
        "-e",
        `import { blindarSaidaDoProcesso, encerrarNaturalmente } from "./scripts/assistente/arnes.ts";
         const sair = (c) => process.exit(c);
         blindarSaidaDoProcesso(sair);
         ${corpo}`,
      ],
      { cwd: RAIZ_DO_PRODUTO, encoding: "utf8", timeout: 60_000 },
    );

  // A rejeição chega DEPOIS de `passagens` rodadas de `setImmediate` (uma cadeia que contar passagens não alcança).
  const rejeicaoTardia = (passagens: number) => `
    Promise.resolve().then(() => {
      void new Promise((_, rejeitar) => {
        const adiar = (n) => (n === 0 ? rejeitar(new Error("${SENTINELA}")) : setImmediate(() => adiar(n - 1)));
        adiar(${passagens});
      });
      return 0;
    }).then((c) => `;

  it("controle positivo: sair na hora esconde a rejeição tardia (status 0, stderr vazio)", () => {
    const r = subprocesso(`${rejeicaoTardia(3)} sair(c));`);
    expect(r.status).toBe(0);
    expect(r.stderr).toBe("");
  });

  it.each([1, 3, 20])(
    "rejeição que chega depois de %i passagens: sai 1, com o texto fixo e sem a mensagem",
    (passagens) => {
      const r = subprocesso(`${rejeicaoTardia(passagens)} encerrarNaturalmente(c, { sair }));`);
      expect(r.status).toBe(1);
      expect(r.stderr).toContain("FALHA: erro não tratado do arnês");
      expect(r.stderr).not.toContain(SENTINELA);
    },
  );

  it("rejeição por temporizador (`setTimeout`) também chega e sai 1", () => {
    const r = subprocesso(`
      setTimeout(() => { void Promise.reject(new Error("${SENTINELA}")); }, 20);
      Promise.resolve(0).then((c) => encerrarNaturalmente(c, { sair }));`);
    expect(r.status).toBe(1);
    expect(r.stderr).not.toContain(SENTINELA);
  });

  it("sem pendência, o código dado é o do processo, sem demora", () => {
    for (const codigo of [0, 1, 2]) {
      const r = subprocesso(
        `Promise.resolve(${codigo}).then((c) => encerrarNaturalmente(c, { sair }));`,
      );
      expect(r.status).toBe(codigo);
      expect(r.stderr).toBe("");
    }
  });

  it("o VIGIA: recurso que fica aberto não pendura o comando nem deixa sair 0 (sai 1 depois do prazo)", () => {
    const r = subprocesso(`
      setInterval(() => {}, 1000);
      Promise.resolve(0).then((c) => encerrarNaturalmente(c, { sair, prazoMs: 300 }));`);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("FALHA: o comando não encerrou sozinho");
  });
});

describe("rodarComando: nenhum fim do comando sai 0 sobre trabalho que não terminou (rodada 4 do Codex)", () => {
  const subprocesso = (corpo: string) =>
    spawnSync(
      process.execPath,
      [
        "--import",
        "tsx",
        "--input-type=module",
        "-e",
        `import { blindarSaidaDoProcesso, rodarComando } from "./scripts/assistente/arnes.ts";
         const sair = (c) => process.exit(c);
         blindarSaidaDoProcesso(sair);
         ${corpo}`,
      ],
      { cwd: RAIZ_DO_PRODUTO, encoding: "utf8", timeout: 60_000 },
    );

  it("o principal NUNCA resolve e não há nada vivo: o processo acaba em falha, dizendo que não concluiu (era status 0)", () => {
    const r = subprocesso("rodarComando(() => new Promise(() => {}), { sair });");
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("FALHA: o comando terminou sem concluir");
  });

  it("o principal NUNCA resolve e há um recurso vivo: o teto sai 1 (era um pendurado sem fim)", () => {
    const r = subprocesso(`
      setInterval(() => {}, 1000);
      rodarComando(() => new Promise(() => {}), { sair, tetoMs: 300 });`);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("FALHA: o comando passou do prazo máximo");
    expect(r.stderr).not.toContain("terminou sem concluir");
  });

  it("o principal resolve e um recurso fica aberto: o vigia sai 1", () => {
    const r = subprocesso(`
      setInterval(() => {}, 1000);
      rodarComando(() => Promise.resolve(0), { sair, prazoMs: 300 });`);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("FALHA: o comando não encerrou sozinho");
  });

  it("o principal rejeita: sai 1 com texto fixo, sem a mensagem", () => {
    const r = subprocesso(
      `rodarComando(() => Promise.reject(new Error("${SENTINELA}")), { sair });`,
    );
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("FALHA: erro inesperado do arnês");
    expect(r.stderr).not.toContain(SENTINELA);
  });

  it.each([0, 1, 2])(
    "o principal resolve com %i e nada fica pendente: é o código do processo",
    (codigo) => {
      const r = subprocesso(`rodarComando(() => Promise.resolve(${codigo}), { sair });`);
      expect(r.status).toBe(codigo);
      expect(r.stderr).toBe("");
    },
  );

  it("a rejeição tardia depois de o principal resolver 0 ainda sai 1", () => {
    const r = subprocesso(`
      rodarComando(async () => {
        void new Promise((_, rejeitar) => setTimeout(() => rejeitar(new Error("${SENTINELA}")), 30));
        return 0;
      }, { sair });`);
    expect(r.status).toBe(1);
    expect(r.stderr).not.toContain(SENTINELA);
  });
});

describe("esperarAte", () => {
  it("devolve true só quando a promessa RESOLVE; rejeitar e passar do prazo são false (e nunca rejeita)", async () => {
    expect(await esperarAte(Promise.resolve(1), 1000)).toBe(true);
    expect(await esperarAte(Promise.reject(new Error(SENTINELA)), 1000)).toBe(false);
    const t0 = Date.now();
    expect(await esperarAte(new Promise(() => {}), 50)).toBe(false);
    expect(Date.now() - t0).toBeLessThan(2000);
  });
});

describe("lerArgumentos", () => {
  it("aceita só `--perguntas` e usa os padrões fora do produto", () => {
    const a = lerArgumentos(["--perguntas", "p.yaml"]);
    expect(a).not.toBeNull();
    expect(a?.expansao).toBe("desligada");
    expect(a?.limite).toBe(10);
    expect(a?.perguntas).toBe(path.resolve("p.yaml"));
    expect(saidaDentroDoProduto(a?.saida as string, RAIZ_DO_PRODUTO)).toBe(false);
    expect(path.basename(a?.criterios as string)).toBe("criterios.yaml");
  });

  it.each([
    ["sem argumentos", []],
    ["sem --perguntas", ["--expansao", "ligada"]],
    ["flag desconhecida", ["--perguntas", "p.yaml", "--forcar", "sim"]],
    ["valor ausente", ["--perguntas"]],
    ["flag repetida", ["--perguntas", "a", "--perguntas", "b"]],
    ["expansão inválida", ["--perguntas", "p.yaml", "--expansao", "talvez"]],
    ["limite zero", ["--perguntas", "p.yaml", "--limite", "0"]],
    ["limite acima de 50", ["--perguntas", "p.yaml", "--limite", "51"]],
    ["limite não numérico", ["--perguntas", "p.yaml", "--limite", "dez"]],
    ["argumento solto", ["p.yaml"]],
  ])("recusa %s", (_nome, argumentos) => {
    expect(lerArgumentos(argumentos)).toBeNull();
  });
});

describe("o comando (processo de verdade)", () => {
  const rodar = (args: string[]) =>
    spawnSync(
      path.join(RAIZ_DO_PRODUTO, "node_modules", ".bin", "tsx"),
      ["scripts/assistente/arnes.ts", ...args],
      {
        cwd: RAIZ_DO_PRODUTO,
        encoding: "utf8",
        env: { NODE_ENV: "test", PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "" },
        timeout: 60_000,
      },
    );
  const saidaToda = (r: { stdout: string; stderr: string }) => `${r.stdout}\n${r.stderr}`;

  it("uso errado sai 2 e mostra só o uso", () => {
    const r = rodar(["--perguntas"]);
    expect(r.status).toBe(2);
    expect(saidaToda(r)).toContain("uso: arnes");
  });

  it("critério alterado sai 2, sem tocar no arquivo de perguntas nem no banco", () => {
    const a = ambiente(`versao_formato: 1\n# ${SENTINELA}\n`);
    writeFileSync(a.plan.arquivo, CRITERIOS.replace("0.70", "0.20"));
    const r = rodar([
      "--perguntas",
      a.perguntas,
      "--criterios",
      a.plan.arquivo,
      "--saida",
      a.saida,
    ]);
    expect(r.status).toBe(2);
    expect(saidaToda(r)).toContain("critérios não commitados ou alterados");
    expect(saidaToda(r)).not.toContain(SENTINELA);
    expect(existsSync(a.saida)).toBe(false);
  });

  it("formato inválido com a pergunta no arquivo sai 1 e não a repete", () => {
    const a = ambiente(
      `versao_formato: 1\nperguntas:\n  - {id: t-1, pergunta: ${SENTINELA}, tem_resposta: "${SENTINELA}", grupo: ${SENTINELA}, categoria: factual, ${SENTINELA}: 1}\n`,
    );
    const r = rodar([
      "--perguntas",
      a.perguntas,
      "--criterios",
      a.plan.arquivo,
      "--saida",
      a.saida,
    ]);
    expect(r.status).toBe(1);
    expect(saidaToda(r)).toContain("REPROVADO arquivo: contrato");
    expect(saidaToda(r)).not.toContain(SENTINELA);
    expect(existsSync(a.saida)).toBe(false);
  });

  it("YAML aceito com aviso (tag desconhecida) sai 1 e NÃO imprime a linha da pergunta em stderr", () => {
    const a = ambiente(COM_AVISO_DO_YAML[0]?.[1] as string);
    const r = rodar([
      "--perguntas",
      a.perguntas,
      "--criterios",
      a.plan.arquivo,
      "--saida",
      a.saida,
    ]);
    expect(r.status).toBe(1);
    expect(saidaToda(r)).toContain("REPROVADO arquivo: YAML das perguntas ilegível");
    expect(saidaToda(r)).not.toContain(SENTINELA);
    expect(existsSync(a.saida)).toBe(false);
  });

  it("saída dentro do produto sai 2", () => {
    const a = ambiente();
    const r = rodar([
      "--perguntas",
      a.perguntas,
      "--criterios",
      a.plan.arquivo,
      "--saida",
      path.join(RAIZ_DO_PRODUTO, "execucoes-nunca-criar"),
    ]);
    expect(r.status).toBe(2);
    expect(saidaToda(r)).toContain("dentro do repositório do produto");
    expect(existsSync(path.join(RAIZ_DO_PRODUTO, "execucoes-nunca-criar"))).toBe(false);
  });

  it("expansão ligada com glossário ilegível sai 1 sem ecoar o caminho", () => {
    const a = ambiente();
    const r = rodar([
      "--perguntas",
      a.perguntas,
      "--criterios",
      a.plan.arquivo,
      "--saida",
      a.saida,
      "--expansao",
      "ligada",
      "--glossario",
      path.join(path.dirname(a.perguntas), `${SENTINELA}.yaml`),
    ]);
    expect(r.status).toBe(1);
    expect(saidaToda(r)).not.toContain(SENTINELA);
  });
});

// A identidade do Acervo em cada execução (plano 04-33, A-6 da revisão cruzada da Fase 3): capturada ANTES de o motor rodar,
// gravada como `acervo_identidade` e reconferida antes de gravar — mudou no meio, sai 2 sem gravar. Sem leitor (execuções de
// teste sem banco), o campo não é gravado e o esquema segue aceitando a execução (recusar execução nova sem o campo é do
// `atestar`, plano 04-36, não daqui).
describe("executar: a identidade do Acervo (A-6)", () => {
  const ACERVO = "e".repeat(64);

  it("com o leitor: grava `acervo_identidade`, lida duas vezes (captura e reconferência)", async () => {
    const a = ambiente();
    let leituras = 0;
    const r = await executar(motorLexicalFalso(), {
      ...opcoes(a),
      acervoIdentidade: () => {
        leituras += 1;
        return Promise.resolve(ACERVO);
      },
    });
    expect(r.codigo).toBe(0);
    expect(leituras).toBe(2);
    const json = JSON.parse(readFileSync(r.arquivo as string, "utf8"));
    expect(json.acervo_identidade).toBe(ACERVO);
    expect(esquemaExecucao.safeParse(json).success).toBe(true);
    expect(r.linhas.join("\n")).toContain(`acervo_identidade=${ACERVO.slice(0, 12)}`);
  });

  it("o Acervo muda DURANTE a execução (uma Fonte publicada no meio): sai 2 e não grava nada", async () => {
    const a = ambiente();
    let leituras = 0;
    const r = await executar(motorLexicalFalso(), {
      ...opcoes(a),
      acervoIdentidade: () => {
        leituras += 1;
        return Promise.resolve(leituras === 1 ? ACERVO : "f".repeat(64));
      },
    });
    expect(r.codigo).toBe(2);
    expect(r.linhas.join("\n")).toContain("o Acervo mudou durante a execução");
    expect(arquivosGravados(a)).toEqual([]);
  });

  it("o leitor falha: sai 1 com texto fixo, sem o detalhe do erro, e não grava", async () => {
    const a = ambiente();
    const r = await executar(motorLexicalFalso(), {
      ...opcoes(a),
      acervoIdentidade: () => Promise.reject(new Error(`falha do banco: ${SENTINELA}`)),
    });
    expect(r).toEqual({
      codigo: 1,
      linhas: ["FALHA: a identidade do Acervo não pôde ser lida (detalhe omitido de propósito)"],
    });
    expect(arquivosGravados(a)).toEqual([]);
  });

  it("sem o leitor: o campo não é gravado e a execução segue válida (execuções antigas)", async () => {
    const a = ambiente();
    const r = await executar(motorLexicalFalso(), opcoes(a));
    expect(r.codigo).toBe(0);
    const json = JSON.parse(readFileSync(r.arquivo as string, "utf8"));
    expect(json.acervo_identidade).toBeUndefined();
    expect(esquemaExecucao.safeParse(json).success).toBe(true);
  });
});
