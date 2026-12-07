// Instrumento do SP-10 (plano 04-28): recall por braço, controle negativo `vetor-embaralhado`, recusa da metade
// reservada e da regra de decisão não commitada. Gabarito SINTÉTICO em diretório temporário; embeddings simulados;
// nenhum provedor, nenhum arquivo real de gabarito. A pergunta SENTINELA nunca aparece na saída.
// Correção pós-Codex (fatia p0428b): o teto de perguntas devolvido pela guarda (04-37a) corta a amostra ANTES de
// criar os motores e de qualquer chamada; motor espião e porta espiã contam as chamadas — zero quando aborta.
// Correção pós-Codex (fatia p0428d): falha de embeddings INVALIDA a medição — o braço afetado fica INDETERMINADO
// (nunca zero, nunca "recall baixo"), a saída é diferente de zero e a decisão SP-10 não é emitida; e o quantil do
// limiar conta para CIMA (Math.ceil), sem o erro de ponto flutuante de (1−fracao)·n.
// Correção pós-Codex (fatia p0428e): o denominador da calibração é SEMPRE a amostra completa de perguntas com
// resposta esperada — ausência (sem candidato, sem distância) conta como NÃO mantida e nunca sai do denominador;
// se as ausências impedem a fração exigida, a calibração é RECUSADA (INDETERMINADO, código 2, sem decisão SP-10).
// Caso do revisor: 10 perguntas com resposta, 1 com distância, 9 sem candidato, fração 0.9 => recusa, nunca "1/1".

import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import type { Motor, Recuperado } from "../../../scripts/assistente/arnes";
import { MAX_PERGUNTAS_POR_EXECUCAO } from "../../../scripts/assistente/guarda-do-token";
import {
  type Calibracao,
  type CalibracaoIndeterminada,
  calibrarLimiar,
  calibrarPorDistancia,
  conferirTetoDeChamadas,
  interpretarCriterioSp10,
  LIMITE_DE_FALHAS_DE_EMBEDDINGS,
  main,
  medirRecallHibrido,
  recusarGrupoReservado,
  validarMaxPerguntas,
  verificarDecisao,
  wilson95,
} from "../../../scripts/assistente/medir-recall-hibrido";
import {
  criarMotoresDeRecall,
  type MotorDeRecall,
  NOMES_DOS_BRACOS,
  NOMES_DOS_BRACOS_VETORIAIS,
  SEMENTE_DO_EMBARALHAMENTO,
} from "../../../scripts/assistente/motores-de-recall";
import { expandirConsulta } from "../../../src/modules/assistente/expansao";
import {
  criarEmbeddingsSimulado,
  type PortaDeEmbeddings,
} from "../../../src/modules/assistente/porta-embeddings";
import type {
  Candidato,
  PedidoDeRecuperacao,
  TrechoRecuperado,
} from "../../../src/modules/assistente/recuperacao";
import type { CandidatoVetorial } from "../../../src/modules/assistente/recuperar-hibrida";

const SENTINELA = "PERGUNTA-SENTINELA-NAO-IMPRIMIR-9c1e";
const SENTINELA_RESERVADA = "PERGUNTA-RESERVADA-NAO-IMPRIMIR-qzxw";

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

const CRITERIO_SP10 = `---
versao: 1
delta_adotar_pp: 10
delta_grafo_pp: 5
delta_a5_pp: 5
fracao_do_limiar: 0.90
wilson: 0.95
controle_negativo: vetor-embaralhado-menor-que-lexical-expandido
---

# Régua do SP-10 (sintético de teste)

Nenhum texto de pergunta. Números de proposta.
`;

const temporarios: string[] = [];
afterAll(() => {
  for (const d of temporarios) rmSync(d, { recursive: true, force: true });
});
const pastaTemporaria = (prefixo: string) => {
  const d = mkdtempSync(path.join(tmpdir(), `jnf-sp10-${prefixo}-`));
  temporarios.push(d);
  return d;
};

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

function planejamento() {
  const dir = repositorio("plan");
  const criterios = path.join(dir, "avaliacao", "criterios.yaml");
  mkdirSync(path.dirname(criterios), { recursive: true });
  writeFileSync(criterios, CRITERIOS);
  const decisao = path.join(dir, "medicoes", "sp10-decisao.md");
  mkdirSync(path.dirname(decisao), { recursive: true });
  writeFileSync(decisao, CRITERIO_SP10);
  const commit = commitar(dir, "criterios-e-decisao");
  return { dir, criterios, decisao, commit };
}

function produtoRepo() {
  const dir = repositorio("produto");
  writeFileSync(path.join(dir, "LEIA-ME.txt"), "produto de teste\n");
  const sha = commitar(dir, "produto");
  return { dir, sha };
}

function yamlPerguntas(linhas: string[]): string {
  return `versao_formato: 1\nperguntas:\n${linhas.join("\n")}\n`;
}

const perguntaYaml = (o: {
  id: string;
  pergunta: string;
  tem_resposta: boolean;
  grupo: "aberto" | "reservado";
  categoria?: string;
  slug?: string;
  ref?: string;
}) => {
  const fontes = o.tem_resposta
    ? `, fontes_esperadas: [{slug: ${o.slug ?? "fonte-a"}, ref: "${o.ref ?? "1.1"}"}]`
    : "";
  return `  - {id: ${o.id}, pergunta: ${JSON.stringify(o.pergunta)}, tem_resposta: ${o.tem_resposta}, grupo: ${o.grupo}, categoria: ${o.categoria ?? "factual"}${fontes}}`;
};

function trechoDe(o: {
  id: string;
  slug: string;
  ref: string;
  texto: string;
  n?: number;
}): TrechoRecuperado {
  return {
    n: o.n ?? 1,
    paragrafoId: o.id,
    fonteSlug: o.slug,
    fonteTitulo: o.slug,
    secaoId: `${o.slug}/s1`,
    idioma: "en",
    nivel: "primaria",
    tipo: "paragrafo",
    rotuloDeFicha: null,
    texto: o.texto,
    apoioPt: null,
  };
}

function motorFixo(
  nome: MotorDeRecall["nome"],
  roteiro: (id: string) => { recuperados: Recuperado[]; distancia?: number | null },
  expansao: Motor["expansao"] = "desligada",
): MotorDeRecall {
  const distancias = new Map<string, number | null>();
  // motores FIXOS não embutem: nenhuma falha de embeddings a registrar (o limite continua zero)
  const semFalhas = new Set<string>();
  const motor: MotorDeRecall = {
    nome,
    tipo: "lexical",
    modelo: null,
    versaoInstrucoes: null,
    expansao,
    limite: 10,
    distancias: () => distancias,
    falhasDeEmbeddings: () => semFalhas,
    async rodar({ id }) {
      const r = roteiro(id);
      distancias.set(id, r.distancia ?? null);
      return { recuperados: r.recuperados };
    },
  };
  return motor;
}

const seteFixos = (porNome: (nome: MotorDeRecall["nome"]) => MotorDeRecall) => {
  const motores = {} as Record<MotorDeRecall["nome"], MotorDeRecall>;
  for (const nome of NOMES_DOS_BRACOS) motores[nome] = porNome(nome);
  return motores;
};

const acerto = (slug: string, ref: string): Recuperado => ({
  paragrafoId: `${slug}/${ref}`,
  fonteSlug: slug,
  ref,
});

/** O que o motor espião registra: quantas vezes foi criado, que consultas recebeu e quantas chamadas rodou. */
type RegistrosDoEspiao = { criou: number; consultas: string[]; chamadas: number; ids: string[] };

/** Sete motores espiões: contam cada `rodar` (no provedor real, cada rodar de braço vetorial embute a pergunta uma vez). */
function motoresEspioes(registros: RegistrosDoEspiao) {
  return (consultas: readonly string[]) => {
    registros.criou += 1;
    registros.consultas.push(...consultas);
    return seteFixos((nome) =>
      motorFixo(
        nome,
        (id) => {
          registros.chamadas += 1;
          registros.ids.push(id);
          if (nome === "vetor-embaralhado")
            return { recuperados: [acerto("fonte-errada", "0.0")], distancia: 0.9 };
          return {
            recuperados: [
              acerto(id === "aberta-1" ? "fonte-c" : "fonte-a", id === "aberta-1" ? "3.1" : "1.1"),
            ],
            distancia: nome === "vetor" ? 0.05 : undefined,
          };
        },
        nome === "lexical" ? "desligada" : "ligada",
      ),
    );
  };
}

const MARCA_P0428B = "p0428b";
const MARCA_P0428E = "p0428e";

/**
 * Gabarito sintético do caso do revisor (p0428e): perguntas ABERTAS com resposta (fonte esperada própria cada)
 * mais `nSemResposta` sem resposta. Nenhum texto de pergunta sai na saída — a MARCA é o canário.
 */
function arquivoDoRevisor(fora: string, nComResposta = 10, nSemResposta = 0): string {
  const com = Array.from({ length: nComResposta }, (_, i) =>
    perguntaYaml({
      id: `aberta-${i + 1}`,
      pergunta: `pergunta-do-revisor-${i + 1}-${MARCA_P0428E}`,
      tem_resposta: true,
      grupo: "aberto",
      slug: `fonte-${i + 1}`,
      ref: "1.1",
    }),
  );
  const sem = Array.from({ length: nSemResposta }, (_, i) =>
    perguntaYaml({
      id: `sem-resposta-${i + 1}`,
      pergunta: `pergunta-sem-resposta-${i + 1}-${MARCA_P0428E}`,
      tem_resposta: false,
      grupo: "aberto",
      categoria: "fora-do-acervo",
    }),
  );
  const perguntas = path.join(fora, "perguntas.yaml");
  writeFileSync(perguntas, yamlPerguntas([...com, ...sem]));
  return perguntas;
}

/** O acerto da pergunta `aberta-N` (fonte-N, ref 1.1), para os motores fixos do caso do revisor. */
const acertoDa = (id: string): Recuperado => acerto(`fonte-${id.split("-")[1] ?? ""}`, "1.1");

/** Filtra o retorno de `calibrarLimiar` para a RECUSA (p0428e): falha o teste se veio calibração ou nulo. */
function recusaDaCalibracao(r: ReturnType<typeof calibrarLimiar>): CalibracaoIndeterminada {
  if (r === null || !("regra" in r))
    throw new Error("esperava a RECUSA da calibração, veio calibração ou nulo");
  return r;
}

/** Filtra o retorno de `calibrarLimiar` para a calibração (p0428e): falha o teste se veio recusa ou nulo. */
function calibracaoOk(r: ReturnType<typeof calibrarLimiar>): Calibracao {
  if (r === null || !("limiar" in r)) throw new Error("esperava a calibração, veio recusa ou nulo");
  return r;
}

/** Gabarito sintético com N perguntas ABERTAS com resposta; a primeira é achável pelo glossário, o resto é canário de corte. */
function arquivoComAbertas(fora: string, n: number): string {
  const perguntas = path.join(fora, "perguntas.yaml");
  writeFileSync(
    perguntas,
    yamlPerguntas(
      Array.from({ length: n }, (_, i) =>
        perguntaYaml({
          id: `aberta-${i + 1}`,
          pergunta:
            i === 0 ? "qual a origem da verdade" : `pergunta-cortada-${i + 1}-${MARCA_P0428B}`,
          tem_resposta: true,
          grupo: "aberto",
          slug: i === 0 ? "fonte-c" : "fonte-a",
          ref: i === 0 ? "3.1" : "1.1",
        }),
      ),
    ),
  );
  return perguntas;
}

/** Glossário sintético no contrato do esquema (mínimo de 150 entradas): a CLI só precisa dele legível. */
function glossarioSintetico(fora: string): string {
  const arquivo = path.join(fora, "glossario-sintetico.yaml");
  const entradas = Array.from(
    { length: 160 },
    (_, i) => `  - {pt: termo-sintetico-${i + 1}, en: [synthetic-term-${i + 1}]}`,
  ).join("\n");
  writeFileSync(arquivo, `entradas:\n${entradas}\n`);
  return arquivo;
}

describe("wilson95", () => {
  it("reproduz o intervalo conhecido de 85/100", () => {
    const { inferior, superior } = wilson95(85, 100);
    expect(inferior).toBeCloseTo(0.767, 3);
    expect(superior).toBeCloseTo(0.907, 3);
  });

  it("n inválido lança: nunca vira zero medido", () => {
    expect(() => wilson95(0, 0)).toThrow();
    expect(() => wilson95(1, 0)).toThrow();
  });
});

describe("interpretarCriterioSp10", () => {
  it("lê os números do frontmatter e recusa arquivo sem o critério fixado", () => {
    const ok = interpretarCriterioSp10(CRITERIO_SP10);
    expect(ok.ok).toBe(true);
    if (!ok.ok) return;
    expect(ok.criterio.delta_adotar_pp).toBe(10);
    expect(ok.criterio.fracao_do_limiar).toBe(0.9);
    const sem = interpretarCriterioSp10("# só prosa, sem números\n");
    expect(sem.ok).toBe(false);
    if (sem.ok) return;
    expect(sem.regra).toBe("criterio-faltando");
  });
});

describe("verificarDecisao: só vale commitada e limpa", () => {
  it("controle positivo: commitada e limpa devolve o commit e o critério do COMMIT", () => {
    const p = planejamento();
    const r = verificarDecisao(p.decisao);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.commit).toBe(p.commit);
    expect(r.criterio.delta_adotar_pp).toBe(10);
  });

  it("ausente, não commitada, alterada ou vazia recusam", () => {
    const dir = pastaTemporaria("ausente");
    expect(verificarDecisao(path.join(dir, "nao-existe.md")).ok).toBe(false);

    const vazio = repositorio("vazio");
    const arquivoVazio = path.join(vazio, "sp10-decisao.md");
    writeFileSync(arquivoVazio, "");
    commitar(vazio, "vazio");
    const rVazio = verificarDecisao(arquivoVazio);
    expect(rVazio.ok).toBe(false);

    const sujo = planejamento();
    writeFileSync(sujo.decisao, `${CRITERIO_SP10}\nextra\n`);
    const rSujo = verificarDecisao(sujo.decisao);
    expect(rSujo.ok).toBe(false);
    if (rSujo.ok) return;
    expect(rSujo.regra).toBe("alterados");

    const nao = repositorio("nao");
    const arquivo = path.join(nao, "sp10-decisao.md");
    writeFileSync(arquivo, CRITERIO_SP10);
    expect(verificarDecisao(arquivo).ok).toBe(false);
  });
});

describe("main: a guarda é a primeira instrução", () => {
  it("recusa --grupo reservado com código 2 e não mede", async () => {
    const codigo = await main(["--grupo", "reservado", "--perguntas", "x.yaml"], {
      ambiente: {},
      criarMotores: () => {
        throw new Error("criarMotores não deveria ser chamado");
      },
    });
    expect(codigo).toBe(2);
  });

  it("sem token e sem fictício recusa com código 2", async () => {
    const codigo = await main(["--perguntas", "x.yaml"], { ambiente: {} });
    expect(codigo).toBe(2);
  });
});

describe("recusarGrupoReservado", () => {
  it("reservado recusa; aberto e ausente passam", () => {
    expect(recusarGrupoReservado("reservado")).toEqual({
      recusar: true,
      regra: "grupo-reservado",
    });
    expect(recusarGrupoReservado("aberto")).toEqual({ recusar: false });
    expect(recusarGrupoReservado(undefined)).toEqual({ recusar: false });
  });
});

describe("calibrarLimiar", () => {
  it("escolhe o valor que mantém a fração exigida das com resposta e conta as sem resposta recusadas", () => {
    const r = calibracaoOk(
      calibrarLimiar({
        similaridadesComResposta: [0.95, 0.92, 0.91, 0.5, 0.4, 0.35, 0.3, 0.2, 0.15, 0.1],
        nComResposta: 10,
        similaridadesSemResposta: [0.05, 0.08, 0.5],
        nSemResposta: 3,
        fracao: 0.9,
      }),
    );
    // ceil(0.9·10) = 9: o limiar é o 9º maior (0.15) e mantém 9 — o arredondamento antigo (para baixo) dava 0.1 e
    // mantinha as 10, aceitando indevidamente negativos entre 0.1 e 0.15 (correção pós-Codex p0428d)
    expect(r.limiar).toBeCloseTo(0.15, 10);
    expect(r.mantidasComResposta).toBe(9);
    expect(r.nComResposta).toBe(10);
    expect(r.recusariaSemResposta).toBe(2);
    expect(r.nSemResposta).toBe(3);
  });

  it("sem perguntas com resposta não há o que calibrar: devolve nulo, nunca inventa zero", () => {
    expect(
      calibrarLimiar({
        similaridadesComResposta: [],
        nComResposta: 0,
        similaridadesSemResposta: [0.1],
        nSemResposta: 1,
        fracao: 0.9,
      }),
    ).toBeNull();
  });
});

describe("calibrarLimiar: o denominador é SEMPRE a amostra completa (correção pós-Codex p0428e)", () => {
  it("RED do achado: 10 com resposta, 1 com similaridade, fração 0.9 → RECUSADA (fracao-do-limiar-inatingivel), nunca '1/1 mantida'", () => {
    const r = recusaDaCalibracao(
      calibrarLimiar({
        similaridadesComResposta: [0.95],
        nComResposta: 10,
        similaridadesSemResposta: [],
        nSemResposta: 0,
        fracao: 0.9,
      }),
    );
    expect(r.regra).toBe("fracao-do-limiar-inatingivel");
    expect(r.fracaoExigida).toBe(0.9);
    expect(r.exigidas).toBe(9); // ceil(0.9·10): a fração é exigida do TOTAL, não das presentes
    expect(r.mantidasMaximas).toBe(1);
    expect(r.nComResposta).toBe(10);
  });

  it("CONTROLE POSITIVO: 10 de 10 com similaridade e 9 mantidas → ACEITA (mantem 9/10)", () => {
    const r = calibracaoOk(
      calibrarLimiar({
        similaridadesComResposta: [0.1, 0.95, 0.96, 0.97, 0.98, 0.99, 1, 0.93, 0.94, 0.92],
        nComResposta: 10,
        similaridadesSemResposta: [0.05],
        nSemResposta: 1,
        fracao: 0.9,
      }),
    );
    expect(r.limiar).toBeCloseTo(0.92, 10);
    expect(r.mantidasComResposta).toBe(9);
    expect(r.nComResposta).toBe(10);
    expect(r.recusariaSemResposta).toBe(1);
    expect(r.nSemResposta).toBe(1);
  });

  it("ausência que NÃO bloqueia: 9 presentes de 10 — a fração é 9/10 sobre o total, nunca 9/9", () => {
    const r = calibracaoOk(
      calibrarLimiar({
        similaridadesComResposta: [0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.85, 0.9, 0.95],
        nComResposta: 10, // uma pergunta com resposta ficou SEM similaridade: conta como NÃO mantida
        similaridadesSemResposta: [],
        nSemResposta: 0,
        fracao: 0.9,
      }),
    );
    // ceil(0.9·10) = 9 exigidas e 9 presentes: o menor valor vira o limiar e a fração reportada é 9/10
    expect(r.limiar).toBeCloseTo(0.3, 10);
    expect(r.mantidasComResposta).toBe(9);
    expect(r.nComResposta).toBe(10);
  });

  it("perguntas com resposta e NENHUMA similaridade → RECUSADA, nunca nulo e nunca 'medi zero'", () => {
    const r = recusaDaCalibracao(
      calibrarLimiar({
        similaridadesComResposta: [],
        nComResposta: 10,
        similaridadesSemResposta: [],
        nSemResposta: 0,
        fracao: 0.9,
      }),
    );
    expect(r.regra).toBe("fracao-do-limiar-inatingivel");
    expect(r.exigidas).toBe(9);
    expect(r.mantidasMaximas).toBe(0);
  });

  it("sem resposta com ausências: a ausência conta como recusada e o denominador é o total (2/2, nunca 1/1 nem 0/0)", () => {
    const r = calibracaoOk(
      calibrarLimiar({
        similaridadesComResposta: [0.95, 0.96, 0.97, 0.98, 0.99, 1, 0.92, 0.93, 0.94, 0.91],
        nComResposta: 10,
        similaridadesSemResposta: [0.05],
        nSemResposta: 2, // uma sem resposta ficou SEM distância: conta como recusada, não sai do denominador
        fracao: 0.9,
      }),
    );
    expect(r.recusariaSemResposta).toBe(2);
    expect(r.nSemResposta).toBe(2);
  });

  it("contrato: total não inteiro, negativo ou menor que a lista de similaridades lança", () => {
    for (const nComResposta of [-1, 2.5, 0.5]) {
      expect(
        () =>
          calibrarLimiar({
            similaridadesComResposta: [0.5, 0.6, 0.7],
            nComResposta,
            similaridadesSemResposta: [],
            nSemResposta: 0,
            fracao: 0.9,
          }),
        `nComResposta=${nComResposta}`,
      ).toThrow();
    }
    expect(() =>
      calibrarLimiar({
        similaridadesComResposta: [0.5],
        nComResposta: 1,
        similaridadesSemResposta: [0.5, 0.6],
        nSemResposta: 1, // 2 similaridades sem resposta para 1 pergunta: impossível
        fracao: 0.9,
      }),
    ).toThrow();
  });
});

describe("calibrarLimiar: quantil com contagem para CIMA (correção pós-Codex p0428d)", () => {
  const dez = [0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 1.0];

  it("RED do achado: fracao 0.9 sobre [0.1..1.0] dá limiar 0.2 — o 0.1 do arredondamento antigo mantinha as 10 e aceitava indevidamente negativos entre ambos", () => {
    const r = calibracaoOk(
      calibrarLimiar({
        similaridadesComResposta: dez,
        nComResposta: 10,
        similaridadesSemResposta: [0.15],
        nSemResposta: 1,
        fracao: 0.9,
      }),
    );
    // 0.15 é negativo recusado com limiar 0.2; com o 0.1 antigo ele seria aceito
    expect(r.limiar).toBeCloseTo(0.2, 10);
    expect(r.mantidasComResposta).toBe(9);
    expect(r.nComResposta).toBe(10);
    expect(r.recusariaSemResposta).toBe(1);
    expect(r.fracaoExigida).toBe(0.9);
  });

  it("fracao 1 mantém todas: o limiar é o MENOR valor", () => {
    const r = calibracaoOk(
      calibrarLimiar({
        similaridadesComResposta: dez,
        nComResposta: 10,
        similaridadesSemResposta: [0.05],
        nSemResposta: 1,
        fracao: 1,
      }),
    );
    expect(r.limiar).toBeCloseTo(0.1, 10);
    expect(r.mantidasComResposta).toBe(10);
    expect(r.nComResposta).toBe(10);
  });

  it("fracao próxima de 0: ceil(0.01·10) = 1 — o limiar sobe ao máximo e mantém 1", () => {
    const r = calibracaoOk(
      calibrarLimiar({
        similaridadesComResposta: dez,
        nComResposta: 10,
        similaridadesSemResposta: [0.99],
        nSemResposta: 1,
        fracao: 0.01,
      }),
    );
    expect(r.limiar).toBeCloseTo(1.0, 10);
    expect(r.mantidasComResposta).toBe(1);
    expect(r.nComResposta).toBe(10);
  });

  it("lista de 1 elemento: qualquer fração mantém o único valor", () => {
    const r = calibracaoOk(
      calibrarLimiar({
        similaridadesComResposta: [0.7],
        nComResposta: 1,
        similaridadesSemResposta: [0.69],
        nSemResposta: 1,
        fracao: 0.9,
      }),
    );
    expect(r.limiar).toBeCloseTo(0.7, 10);
    expect(r.mantidasComResposta).toBe(1);
    expect(r.nComResposta).toBe(1);
  });

  it("entrada desordenada é ordenada antes do quantil: a fórmula conta do menor para o maior", () => {
    const r = calibracaoOk(
      calibrarLimiar({
        similaridadesComResposta: [...dez].reverse(),
        nComResposta: 10,
        similaridadesSemResposta: [],
        nSemResposta: 0,
        fracao: 0.9,
      }),
    );
    expect(r.limiar).toBeCloseTo(0.2, 10);
    expect(r.mantidasComResposta).toBe(9);
  });
});

describe("medirRecallHibrido: o arquivo filtrado com texto de gabarito nunca vai a caminho redirecionável (04-38)", () => {
  const privadasAgora = () =>
    new Set(readdirSync(tmpdir()).filter((n) => n.startsWith("hibrido-priv-")));

  it("symlink posto em saida/perguntas-aberto.yaml não leva a pergunta ao produto, e a pasta privada sai ao fim", async () => {
    const p = planejamento();
    const prod = produtoRepo();
    const fora = pastaTemporaria("fora");
    const perguntas = arquivoComAbertas(fora, 3);
    const saida = path.join(fora, "saida");
    mkdirSync(saida, { recursive: true });
    const alvoNoProduto = path.join(prod.dir, "vazou.yaml");
    symlinkSync(alvoNoProduto, path.join(saida, "perguntas-aberto.yaml"));
    const antes = privadasAgora();
    const r = await medirRecallHibrido({
      perguntas,
      criterios: p.criterios,
      decisao: p.decisao,
      saida,
      raizDoProduto: prod.dir,
      maxPerguntas: 10,
      grupo: "aberto",
      criarMotores: () => {
        const m = seteFixos((nome) => motorFixo(nome, () => ({ recuperados: [] })));
        for (const nome of NOMES_DOS_BRACOS) m[nome] = { ...m[nome], limite: 1 };
        return m;
      },
    });
    expect(r.regra).toBe("limite-insuficiente");
    // O texto de pergunta de gabarito não chegou ao produto por elo algum (controle positivo: o elo existia).
    expect(existsSync(alvoNoProduto)).toBe(false);
    expect(readdirSync(prod.dir)).not.toContain("vazou.yaml");
    // A pasta privada nasceu fora do repositório e foi removida.
    expect([...privadasAgora()].filter((n) => !antes.has(n))).toEqual([]);
  });
});

describe("medirRecallHibrido: TMPDIR que é um elo para dentro do produto (04-38)", () => {
  it("recusa pelo caminho FÍSICO e não grava a pergunta no repositório", async () => {
    const p = planejamento();
    const prod = produtoRepo();
    const fora = pastaTemporaria("fora");
    const perguntas = arquivoComAbertas(fora, 3);
    mkdirSync(path.join(prod.dir, "sub"));
    const elo = path.join(fora, "atalho");
    symlinkSync(path.join(prod.dir, "sub"), elo);
    const antes = process.env.TMPDIR;
    process.env.TMPDIR = elo;
    try {
      const r = await medirRecallHibrido({
        perguntas,
        criterios: p.criterios,
        decisao: p.decisao,
        saida: path.join(fora, "saida"),
        raizDoProduto: prod.dir,
        maxPerguntas: 10,
        grupo: "aberto",
        criarMotores: () => seteFixos((nome) => motorFixo(nome, () => ({ recuperados: [] }))),
      });
      expect(r.regra).toBe("pasta-privada-dentro-de-repositorio");
      expect(readdirSync(path.join(prod.dir, "sub"))).toEqual([]);
    } finally {
      if (antes === undefined) delete process.env.TMPDIR;
      else process.env.TMPDIR = antes;
    }
  });
});

describe("medirRecallHibrido: recusas sem tocar o motor", () => {
  it("grupo reservado sai 2 e não chama criarMotores nem o motor", async () => {
    const p = planejamento();
    const prod = produtoRepo();
    const fora = pastaTemporaria("fora");
    const perguntas = path.join(fora, "perguntas.yaml");
    writeFileSync(
      perguntas,
      yamlPerguntas([
        perguntaYaml({
          id: "aberta-1",
          pergunta: "alpha-seed-one",
          tem_resposta: true,
          grupo: "aberto",
        }),
      ]),
    );
    let criou = 0;
    const r = await medirRecallHibrido({
      perguntas,
      criterios: p.criterios,
      decisao: p.decisao,
      saida: path.join(fora, "saida"),
      raizDoProduto: prod.dir,
      maxPerguntas: 10,
      grupo: "reservado",
      criarMotores: () => {
        criou += 1;
        return seteFixos((nome) => motorFixo(nome, () => ({ recuperados: [] })));
      },
    });
    expect(r.codigo).toBe(2);
    expect(r.regra).toBe("grupo-reservado");
    expect(criou).toBe(0);
    expect(r.linhas.join("\n")).not.toContain(SENTINELA);
    expect(existsSync(path.join(fora, "saida"))).toBe(false);
  });

  it("decisão não commitada sai 2 sem chamar o motor", async () => {
    const p = planejamento();
    writeFileSync(p.decisao, `${CRITERIO_SP10}\nalterado\n`);
    const prod = produtoRepo();
    const fora = pastaTemporaria("fora");
    const perguntas = path.join(fora, "perguntas.yaml");
    writeFileSync(
      perguntas,
      yamlPerguntas([
        perguntaYaml({
          id: "aberta-1",
          pergunta: SENTINELA,
          tem_resposta: true,
          grupo: "aberto",
        }),
      ]),
    );
    let criou = 0;
    const r = await medirRecallHibrido({
      perguntas,
      criterios: p.criterios,
      decisao: p.decisao,
      saida: path.join(fora, "saida"),
      raizDoProduto: prod.dir,
      maxPerguntas: 10,
      criarMotores: () => {
        criou += 1;
        return seteFixos((nome) => motorFixo(nome, () => ({ recuperados: [] })));
      },
    });
    expect(r.codigo).toBe(2);
    expect(r.regra).toBe("alterados");
    expect(criou).toBe(0);
    expect(r.linhas.join("\n")).not.toContain(SENTINELA);
  });

  it("amostra aberta sem pergunta com resposta é recusa, nunca 'medi zero'", async () => {
    const p = planejamento();
    const prod = produtoRepo();
    const fora = pastaTemporaria("fora");
    const perguntas = path.join(fora, "perguntas.yaml");
    writeFileSync(
      perguntas,
      yamlPerguntas([
        perguntaYaml({
          id: "aberta-vazia",
          pergunta: SENTINELA,
          tem_resposta: false,
          grupo: "aberto",
          categoria: "fora-do-acervo",
        }),
      ]),
    );
    let criou = 0;
    const r = await medirRecallHibrido({
      perguntas,
      criterios: p.criterios,
      decisao: p.decisao,
      saida: path.join(fora, "saida"),
      raizDoProduto: prod.dir,
      maxPerguntas: 10,
      criarMotores: () => {
        criou += 1;
        return seteFixos((nome) => motorFixo(nome, () => ({ recuperados: [] })));
      },
    });
    expect(r.codigo).toBe(2);
    expect(r.regra).toBe("amostra-vazia");
    expect(criou).toBe(0);
    expect(r.linhas.join("\n")).not.toMatch(/0\/0/);
    expect(r.linhas.join("\n")).not.toContain("0%");
    expect(r.linhas.join("\n")).not.toContain(SENTINELA);
  });
});

describe("medirRecallHibrido: metade reservada e canário", () => {
  it("pergunta reservada nunca chega ao motor; a SENTINELA não sai", async () => {
    const p = planejamento();
    const prod = produtoRepo();
    const fora = pastaTemporaria("fora");
    const perguntas = path.join(fora, "perguntas.yaml");
    writeFileSync(
      perguntas,
      yamlPerguntas([
        perguntaYaml({
          id: "aberta-1",
          pergunta: "alpha-seed-one",
          tem_resposta: true,
          grupo: "aberto",
          slug: "fonte-a",
          ref: "1.1",
        }),
        perguntaYaml({
          id: "reservada-1",
          pergunta: SENTINELA_RESERVADA,
          tem_resposta: true,
          grupo: "reservado",
          slug: "fonte-z",
          ref: "9.9",
        }),
      ]),
    );
    const idsVistos: string[] = [];
    const textosVistos: string[] = [];
    const r = await medirRecallHibrido({
      perguntas,
      criterios: p.criterios,
      decisao: p.decisao,
      saida: path.join(fora, "saida"),
      raizDoProduto: prod.dir,
      maxPerguntas: 10,
      criarMotores: () =>
        seteFixos((nome) => {
          const distancias = new Map<string, number | null>();
          const semFalhas = new Set<string>();
          const motor: MotorDeRecall = {
            nome,
            tipo: "lexical",
            modelo: null,
            versaoInstrucoes: null,
            expansao: nome === "lexical" ? "desligada" : "ligada",
            limite: 10,
            distancias: () => distancias,
            falhasDeEmbeddings: () => semFalhas,
            async rodar({ id, texto }) {
              idsVistos.push(id);
              textosVistos.push(texto);
              distancias.set(
                id,
                nome === "vetor" ? 0.1 : nome === "vetor-embaralhado" ? 0.9 : null,
              );
              if (nome === "vetor-embaralhado") return { recuperados: [] };
              const hit =
                id === "aberta-1" ? [{ paragrafoId: "p1", fonteSlug: "fonte-a", ref: "1.1" }] : [];
              return { recuperados: hit };
            },
          };
          return motor;
        }),
    });
    expect(idsVistos).not.toContain("reservada-1");
    expect(textosVistos).not.toContain(SENTINELA_RESERVADA);
    expect(r.codigo).toBe(0);
    const pastaSaida = path.join(fora, "saida");
    const dumped = existsSync(pastaSaida)
      ? readdirSync(pastaSaida)
          .map((n) => readFileSync(path.join(pastaSaida, n), "utf8"))
          .join("\n")
      : "";
    const saida = `${r.linhas.join("\n")}\n${dumped}`;
    expect(saida).not.toContain(SENTINELA_RESERVADA);
    expect(saida).not.toContain(SENTINELA);
  });
});

describe("medirRecallHibrido: controle negativo", () => {
  function ambienteComUmaAberta() {
    const p = planejamento();
    const prod = produtoRepo();
    const fora = pastaTemporaria("fora");
    const perguntas = path.join(fora, "perguntas.yaml");
    writeFileSync(
      perguntas,
      yamlPerguntas([
        perguntaYaml({
          id: "aberta-1",
          pergunta: "alpha-seed-one",
          tem_resposta: true,
          grupo: "aberto",
          slug: "fonte-a",
          ref: "1.1",
        }),
        perguntaYaml({
          id: "aberta-2",
          pergunta: "beta-seed-two",
          tem_resposta: true,
          grupo: "aberto",
          slug: "fonte-b",
          ref: "2.1",
        }),
      ]),
    );
    return { p, prod, fora, perguntas };
  }

  const hit = (slug: string, ref: string): Recuperado => ({
    paragrafoId: `${slug}/${ref}`,
    fonteSlug: slug,
    ref,
  });

  it("quando o embaralhado perde para o lexical-expandido, mede, calibra e grava contagens", async () => {
    const { p, prod, fora, perguntas } = ambienteComUmaAberta();
    const r = await medirRecallHibrido({
      perguntas,
      criterios: p.criterios,
      decisao: p.decisao,
      saida: path.join(fora, "saida"),
      raizDoProduto: prod.dir,
      maxPerguntas: 10,
      criarMotores: () =>
        seteFixos((nome) =>
          motorFixo(
            nome,
            (id) => {
              if (nome === "vetor-embaralhado")
                return { recuperados: [hit("fonte-errada", "0.0")], distancia: 0.9 };
              if (nome === "vetor")
                return {
                  recuperados: [
                    hit(
                      id === "aberta-1" ? "fonte-a" : "fonte-b",
                      id === "aberta-1" ? "1.1" : "2.1",
                    ),
                  ],
                  distancia: 0.05,
                };
              if (nome === "lexical") return { recuperados: [] };
              return {
                recuperados: [
                  hit(id === "aberta-1" ? "fonte-a" : "fonte-b", id === "aberta-1" ? "1.1" : "2.1"),
                ],
              };
            },
            nome === "lexical" ? "desligada" : "ligada",
          ),
        ),
    });
    expect(r.codigo).toBe(0);
    expect(r.regra).toBeUndefined();
    expect(r.calibracao).not.toBeNull();
    const expandido = r.relatorio?.bracos["lexical-expandido"]?.todas?.recall5;
    const embaralhado = r.relatorio?.bracos["vetor-embaralhado"]?.todas?.recall5;
    expect(expandido?.acertos).toBe(2);
    expect(embaralhado?.acertos).toBe(0);
    expect(embaralhado?.n).toBe(2);
    expect(r.linhas.join("\n")).toContain("@5");
    expect(r.linhas.join("\n")).not.toContain("alpha-seed-one");
    const jsons = readdirSync(path.join(fora, "saida")).filter((n) => n.endsWith(".json"));
    expect(jsons.some((n) => n.startsWith("contagens-"))).toBe(true);
  });

  it("quando o embaralhado ganha, sai 2 com controle-negativo-falhou, sem calibração nem braço", async () => {
    const { p, prod, fora, perguntas } = ambienteComUmaAberta();
    const r = await medirRecallHibrido({
      perguntas,
      criterios: p.criterios,
      decisao: p.decisao,
      saida: path.join(fora, "saida"),
      raizDoProduto: prod.dir,
      maxPerguntas: 10,
      criarMotores: () =>
        seteFixos((nome) =>
          motorFixo(
            nome,
            (id) => {
              if (nome === "vetor-embaralhado" || nome === "vetor")
                return {
                  recuperados: [
                    hit(
                      id === "aberta-1" ? "fonte-a" : "fonte-b",
                      id === "aberta-1" ? "1.1" : "2.1",
                    ),
                  ],
                  distancia: 0.05,
                };
              if (nome === "lexical-expandido") return { recuperados: [] };
              return { recuperados: [] };
            },
            nome === "lexical" ? "desligada" : "ligada",
          ),
        ),
    });
    expect(r.codigo).toBe(2);
    expect(r.regra).toBe("controle-negativo-falhou");
    expect(r.calibracao).toBeNull();
    expect(r.recomendacao).toBeNull();
    expect(r.linhas.join("\n")).not.toContain("alpha-seed-one");
  });
});

describe("validarMaxPerguntas: o teto devolvido pela guarda é inteiro de 1 ao máximo", () => {
  it("1 e o máximo passam; 0, acima do máximo, decimal e não inteiro são erro de configuração", () => {
    expect(validarMaxPerguntas(1)).toEqual({ ok: true });
    expect(validarMaxPerguntas(MAX_PERGUNTAS_POR_EXECUCAO)).toEqual({ ok: true });
    for (const invalido of [0, MAX_PERGUNTAS_POR_EXECUCAO + 1, 2.5, Number.NaN]) {
      expect(validarMaxPerguntas(invalido), `maxPerguntas=${invalido}`).toEqual({
        ok: false,
        regra: "max-perguntas-invalido",
      });
    }
  });
});

describe("conferirTetoDeChamadas: perguntas × braços vetoriais contra o teto autorizado", () => {
  it("CONTROLE POSITIVO: dentro do limite roda — 2 perguntas, teto 2, 4 braços: 8 chamadas ≤ 8", () => {
    expect(
      conferirTetoDeChamadas({ perguntasDaAmostra: 2, maxPerguntas: 2, bracosVetoriais: 4 }),
    ).toEqual({ ok: true, chamadasPrevistas: 8, tetoDeChamadas: 8 });
  });

  it("na fronteira: 10 perguntas × 4 braços = 40 é o máximo, não excede", () => {
    expect(
      conferirTetoDeChamadas({
        perguntasDaAmostra: MAX_PERGUNTAS_POR_EXECUCAO,
        maxPerguntas: MAX_PERGUNTAS_POR_EXECUCAO,
        bracosVetoriais: 4,
      }),
    ).toEqual({ ok: true, chamadasPrevistas: 40, tetoDeChamadas: 40 });
  });

  it("CONTROLE NEGATIVO: acima aborta — 30 perguntas com teto 1: 120 chamadas > 4", () => {
    expect(
      conferirTetoDeChamadas({ perguntasDaAmostra: 30, maxPerguntas: 1, bracosVetoriais: 4 }),
    ).toEqual({
      ok: false,
      regra: "chamadas-acima-do-teto",
      chamadasPrevistas: 120,
      tetoDeChamadas: 4,
    });
  });

  it("o teto acompanha os braços vetoriais: 2 perguntas com teto 1 excedem (8 > 4)", () => {
    expect(
      conferirTetoDeChamadas({ perguntasDaAmostra: 2, maxPerguntas: 1, bracosVetoriais: 4 }).ok,
    ).toBe(false);
  });
});

describe("medirRecallHibrido: o teto da guarda corta a amostra ANTES dos motores e das chamadas", () => {
  function ambienteDoTeto() {
    const p = planejamento();
    const prod = produtoRepo();
    const fora = pastaTemporaria("teto");
    const perguntas = arquivoComAbertas(fora, 30);
    return { p, prod, fora, perguntas };
  }

  it("CONTROLE POSITIVO: 30 abertas com teto 1 — só a primeira chega ao motor (7 chamadas) e a medição acontece", async () => {
    const { p, prod, fora, perguntas } = ambienteDoTeto();
    const registros: RegistrosDoEspiao = { criou: 0, consultas: [], chamadas: 0, ids: [] };
    const r = await medirRecallHibrido({
      perguntas,
      criterios: p.criterios,
      decisao: p.decisao,
      saida: path.join(fora, "saida"),
      raizDoProduto: prod.dir,
      maxPerguntas: 1,
      criarMotores: motoresEspioes(registros),
    });
    expect(r.codigo).toBe(0);
    expect(r.regra).toBeUndefined();
    expect(registros.criou).toBe(1);
    expect(registros.consultas).toEqual(["qual a origem da verdade"]);
    expect(registros.chamadas).toBe(7); // 1 pergunta × 7 braços
    expect(registros.ids.filter((id) => id !== "aberta-1")).toEqual([]);
    const texto = r.linhas.join("\n");
    expect(texto).toContain("amostra=1/30");
    expect(texto).not.toContain(MARCA_P0428B); // as 29 cortadas não chegam à saída
  });

  it("CONTROLE NEGATIVO: teto fora de 1 a 10 é erro de configuração — aborta com ZERO chamadas, nunca 'medi zero'", async () => {
    for (const maxPerguntas of [0, MAX_PERGUNTAS_POR_EXECUCAO + 1, 2.5, Number.NaN]) {
      const { p, prod, fora, perguntas } = ambienteDoTeto();
      const registros: RegistrosDoEspiao = { criou: 0, consultas: [], chamadas: 0, ids: [] };
      const r = await medirRecallHibrido({
        perguntas,
        criterios: p.criterios,
        decisao: p.decisao,
        saida: path.join(fora, "saida"),
        raizDoProduto: prod.dir,
        maxPerguntas,
        criarMotores: motoresEspioes(registros),
      });
      expect(r.codigo, `maxPerguntas=${maxPerguntas}`).toBe(2);
      expect(r.regra, `maxPerguntas=${maxPerguntas}`).toBe("max-perguntas-invalido");
      expect(registros.criou, `maxPerguntas=${maxPerguntas}`).toBe(0);
      expect(registros.chamadas, `maxPerguntas=${maxPerguntas}`).toBe(0);
      const texto = r.linhas.join("\n");
      expect(texto, `maxPerguntas=${maxPerguntas}`).not.toMatch(/0\/0/);
      expect(texto, `maxPerguntas=${maxPerguntas}`).not.toContain("0%");
    }
  });
});

describe("main: a autorização inteira chega ao medidor, nenhum campo ignorado", () => {
  function ambienteDaCli() {
    const p = planejamento();
    const prod = produtoRepo();
    const fora = pastaTemporaria("cli");
    const perguntas = arquivoComAbertas(fora, 30);
    const glossario = glossarioSintetico(fora);
    return { p, prod, fora, perguntas, glossario };
  }

  it("--max-perguntas 1 com 30 abertas: a guarda limita, a CLI repassa e só 1 pergunta roda (7 chamadas)", async () => {
    const { p, prod, fora, perguntas, glossario } = ambienteDaCli();
    const registros: RegistrosDoEspiao = { criou: 0, consultas: [], chamadas: 0, ids: [] };
    const codigo = await main(
      [
        "--perguntas",
        perguntas,
        "--criterios",
        p.criterios,
        "--decisao",
        p.decisao,
        "--saida",
        path.join(fora, "saida"),
        "--glossario",
        glossario,
        "--grupo",
        "aberto",
        "--max-perguntas",
        "1",
        "--contra-ficticia",
        "http://127.0.0.1:9/v1",
      ],
      {
        ambiente: {},
        raizDoProduto: prod.dir,
        criarMotores: motoresEspioes(registros),
      },
    );
    expect(codigo).toBe(0);
    expect(registros.criou).toBe(1);
    expect(registros.consultas).toEqual(["qual a origem da verdade"]);
    expect(registros.chamadas).toBe(7); // 1 pergunta × 7 braços: sem o corte seriam 210
  });

  it("--modelo não se aplica a este instrumento: recusa 2 antes de qualquer motor", async () => {
    const { p, prod, fora, perguntas, glossario } = ambienteDaCli();
    let criou = 0;
    const codigo = await main(
      [
        "--perguntas",
        perguntas,
        "--criterios",
        p.criterios,
        "--decisao",
        p.decisao,
        "--saida",
        path.join(fora, "saida"),
        "--glossario",
        glossario,
        "--modelo",
        "@cf/zai-org/glm-4.7-flash",
        "--contra-ficticia",
        "http://127.0.0.1:9/v1",
      ],
      {
        ambiente: {},
        raizDoProduto: prod.dir,
        criarMotores: () => {
          criou += 1;
          throw new Error("criarMotores não deveria ser chamado com --modelo");
        },
      },
    );
    expect(codigo).toBe(2);
    expect(criou).toBe(0);
  });
});

describe("medirRecallHibrido com motores reais: a porta espiã conta perguntas × braços vetoriais", () => {
  const paragrafos = [
    { id: "p-a", slug: "fonte-a", ref: "1.1", texto: "alpha-seed-one" },
    { id: "p-b", slug: "fonte-b", ref: "2.1", texto: "beta-seed-two" },
    { id: "p-c", slug: "fonte-c", ref: "3.1", texto: "the origin of truth in the source" },
  ];
  const refs = new Map(paragrafos.map((par) => [par.id, par.ref]));
  const glossario = new Map<string, string | readonly string[]>([
    ["origem", "origin"],
    ["verdade", "truth"],
  ]);

  it("CONTROLE POSITIVO: 3 abertas com teto 1 → 4 chamadas de embeddings (1 pergunta × 4 braços vetoriais)", async () => {
    const p = planejamento();
    const prod = produtoRepo();
    const fora = pastaTemporaria("espia");
    const perguntas = path.join(fora, "perguntas.yaml");
    writeFileSync(
      perguntas,
      yamlPerguntas([
        perguntaYaml({
          id: "aberta-1",
          pergunta: "qual a origem da verdade",
          tem_resposta: true,
          grupo: "aberto",
          slug: "fonte-c",
          ref: "3.1",
        }),
        perguntaYaml({
          id: "cortada-2",
          pergunta: `pergunta-cortada-2-${MARCA_P0428B}`,
          tem_resposta: true,
          grupo: "aberto",
          slug: "fonte-a",
          ref: "1.1",
        }),
        perguntaYaml({
          id: "cortada-3",
          pergunta: `pergunta-cortada-3-${MARCA_P0428B}`,
          tem_resposta: true,
          grupo: "aberto",
          slug: "fonte-b",
          ref: "2.1",
        }),
      ]),
    );

    // a porta espiã conta as chamadas do medidor; a semeadura dos parágrafos usa porta PRÓPRIA (vetores determinísticos iguais)
    const espia = criarEmbeddingsSimulado({ id: "espia-sp10", dimensao: 8 });
    const semeadura = criarEmbeddingsSimulado({ id: "semeadura-sp10", dimensao: 8 });
    const vetores = new Map<string, number[]>();
    for (const par of paragrafos) {
      const r = await semeadura.embutir([par.texto], new AbortController().signal);
      if (r.ok && r.valor.vetores[0] !== undefined) vetores.set(par.id, r.valor.vetores[0]);
    }

    let consultas: readonly string[] = [];
    const r = await medirRecallHibrido({
      perguntas,
      criterios: p.criterios,
      decisao: p.decisao,
      saida: path.join(fora, "saida"),
      raizDoProduto: prod.dir,
      maxPerguntas: 1,
      glossarioSha256: "a".repeat(64),
      criarMotores: (cs) => {
        consultas = cs;
        return criarMotoresDeRecall({
          glossario,
          limite: 10,
          sementeDoEmbaralhamento: SEMENTE_DO_EMBARALHAMENTO,
          embutir: espia,
          consultasDoEmbaralhamento: cs,
          lerRefs: async (ids) => {
            const m = new Map<string, string>();
            for (const id of ids) {
              const ref = refs.get(id);
              if (ref !== undefined) m.set(id, ref);
            }
            return m;
          },
          recuperarLexical: async (pedido) => {
            const termos = pedido.consultaEn
              .split(/\s+OR\s+/i)
              .map((t) => t.trim().toLowerCase())
              .filter((t) => t !== "");
            const achados = paragrafos.filter((par) => {
              const t = par.texto.toLowerCase();
              if (t.includes(pedido.consultaEn.toLowerCase()) && pedido.consultaEn.trim() !== "")
                return true;
              return termos.length > 0 && termos.some((termo) => t.includes(termo));
            });
            return achados.map((par, i) => trechoDe({ ...par, n: i + 1 }));
          },
          recuperarVetor: async (vetor: readonly number[], _modelo: string, _limite: number) => {
            const pontuados = paragrafos
              .map((par) => {
                const v = vetores.get(par.id);
                let dot = 0;
                if (v !== undefined)
                  for (let i = 0; i < v.length; i++) dot += (v[i] ?? 0) * (vetor[i] ?? 0);
                return { par, distancia: 1 - dot };
              })
              .sort((a, b) => a.distancia - b.distancia);
            // os DOIS melhores: com três parágrafos, devolver todos poria a fonte certa no top-5 do
            // embaralhado por acidente — com dois, o braço certo acerta e o embaralhado não
            return pontuados.slice(0, 2).map((s) => ({
              candidato: {
                tipo: "paragrafo" as const,
                fonteId: s.par.slug,
                secaoId: `${s.par.slug}/s1`,
                paragrafoId: s.par.id,
                itemId: null,
              },
              distancia: s.distancia,
            }));
          },
          lerTrechos: async (candidatos) => {
            const trechos: TrechoRecuperado[] = [];
            for (const [i, c] of candidatos.entries()) {
              const par = paragrafos.find((x) => x.id === c.paragrafoId);
              if (par !== undefined) trechos.push(trechoDe({ ...par, n: i + 1 }));
            }
            return trechos;
          },
          recuperarGrafo: async () => [] as Candidato[],
        });
      },
    });

    expect(r.codigo, r.linhas.join(" | ")).toBe(0);
    expect(consultas).toEqual(["qual a origem da verdade"]);
    expect(espia.chamadas()).toBe(4); // 1 pergunta × 4 braços vetoriais
    expect(r.relatorio?.bracos.lexical?.todas?.recall5?.n).toBe(1);
    const texto = r.linhas.join("\n");
    expect(texto).toContain("amostra=1/3");
    // 04-38 (Codex MEDIA): o valor a copiar para LIMIAR_DE_SIMILARIDADE é a DISTÂNCIA, por extenso.
    expect(texto).toMatch(
      /limiar-distancia=[\d.e-]+ \(alimenta LIMIAR_DE_SIMILARIDADE: mantida se distancia <= valor\)/,
    );
    expect(texto).not.toContain(`pergunta-cortada-2-${MARCA_P0428B}`);
    expect(texto).not.toContain(`pergunta-cortada-3-${MARCA_P0428B}`);
  });

  it("o inventário dos braços vetoriais é exato: cada braço da lista embute 1 vez por pergunta; os lexicais, nenhuma", async () => {
    for (const nome of NOMES_DOS_BRACOS) {
      const espia = criarEmbeddingsSimulado({ id: `espia-${nome}`, dimensao: 8 });
      const motores = criarMotoresDeRecall({
        glossario,
        limite: 10,
        embutir: espia,
        consultasDoEmbaralhamento: ["alpha-seed-one", "beta-seed-two"],
        lerRefs: async () => new Map<string, string>(),
        recuperarLexical: async () => [] as TrechoRecuperado[],
        recuperarVetor: async () => [],
        lerTrechos: async () => [] as TrechoRecuperado[],
        recuperarGrafo: async () => [] as Candidato[],
      });
      await motores[nome].rodar({ id: "q1", texto: "alpha-seed-one" });
      const esperado = (NOMES_DOS_BRACOS_VETORIAIS as readonly string[]).includes(nome) ? 1 : 0;
      expect(espia.chamadas(), `braco=${nome}`).toBe(esperado);
    }
  });
});

describe("motores de recall com embeddings simulados e Acervo semeado", () => {
  const paragrafos = [
    { id: "p-alpha", slug: "fonte-a", ref: "1.1", texto: "alpha-seed-one" },
    { id: "p-beta", slug: "fonte-b", ref: "2.1", texto: "beta-seed-two" },
    { id: "p-en", slug: "fonte-c", ref: "3.1", texto: "the origin of truth in the source" },
  ];
  const refs = new Map(paragrafos.map((p) => [p.id, p.ref]));
  const glossario = new Map<string, string | readonly string[]>([
    ["origem", "origin"],
    ["verdade", "truth"],
  ]);

  function depsSemeadas(embutir = criarEmbeddingsSimulado({ id: "sim-sp10", dimensao: 8 })) {
    const vetores = new Map<string, number[]>();
    return {
      glossario,
      limite: 10,
      sementeDoEmbaralhamento: SEMENTE_DO_EMBARALHAMENTO,
      embutir,
      lerRefs: async (ids: readonly string[]) => {
        const m = new Map<string, string>();
        for (const id of ids) {
          const r = refs.get(id);
          if (r !== undefined) m.set(id, r);
        }
        return m;
      },
      recuperarLexical: async (pedido: PedidoDeRecuperacao) => {
        const termos = pedido.consultaEn
          .split(/\s+OR\s+/i)
          .map((t) => t.trim().toLowerCase())
          .filter((t) => t !== "");
        const achados = paragrafos.filter((p) => {
          const t = p.texto.toLowerCase();
          if (t.includes(pedido.consultaEn.toLowerCase()) && pedido.consultaEn.trim() !== "")
            return true;
          return termos.length > 0 && termos.some((termo) => t.includes(termo));
        });
        return achados.map((p, i) => trechoDe({ ...p, n: i + 1 }));
      },
      recuperarVetor: async (vetor: readonly number[], _modelo: string, limite: number) => {
        if (vetores.size === 0) {
          for (const p of paragrafos) {
            const r = await embutir.embutir([p.texto], new AbortController().signal);
            if (!r.ok || r.valor.vetores[0] === undefined) continue;
            vetores.set(p.id, r.valor.vetores[0]);
          }
        }
        const scored: CandidatoVetorial[] = [];
        for (const p of paragrafos) {
          const v = vetores.get(p.id);
          if (v === undefined) continue;
          let dot = 0;
          for (let i = 0; i < v.length; i++) dot += (v[i] ?? 0) * (vetor[i] ?? 0);
          scored.push({
            candidato: {
              tipo: "paragrafo",
              fonteId: p.slug,
              secaoId: `${p.slug}/s1`,
              paragrafoId: p.id,
              itemId: null,
            },
            distancia: 1 - dot,
          });
        }
        scored.sort((a, b) => a.distancia - b.distancia);
        return scored.slice(0, limite);
      },
      lerTrechos: async (candidatos: readonly Candidato[]) => {
        const saida: TrechoRecuperado[] = [];
        for (const [i, c] of candidatos.entries()) {
          const p = paragrafos.find((x) => x.id === c.paragrafoId);
          if (p === undefined) continue;
          saida.push(trechoDe({ ...p, n: i + 1 }));
        }
        return saida;
      },
      recuperarGrafo: async () => [] as Candidato[],
    };
  }

  it("os sete nomes existem e devolvem só Recuperado[], sem resposta", async () => {
    const motores = criarMotoresDeRecall({
      ...depsSemeadas(),
      consultasDoEmbaralhamento: ["alpha-seed-one", "beta-seed-two"],
    });
    expect(Object.keys(motores).sort()).toEqual([...NOMES_DOS_BRACOS].sort());
    for (const nome of NOMES_DOS_BRACOS) {
      const m = motores[nome];
      expect(m.tipo).toBe("lexical");
      expect(m.modelo).toBeNull();
      const r = await m.rodar({ id: "aberta-1", texto: "alpha-seed-one" });
      expect(r.resposta).toBeUndefined();
      expect(Array.isArray(r.recuperados)).toBe(true);
      for (const rec of r.recuperados) {
        expect(typeof rec.paragrafoId).toBe("string");
        expect(typeof rec.fonteSlug).toBe("string");
      }
    }
  });

  it("CONTROLE POSITIVO: parágrafo igual à pergunta é o primeiro no braço vetorial", async () => {
    const motores = criarMotoresDeRecall({
      ...depsSemeadas(),
      consultasDoEmbaralhamento: ["alpha-seed-one", "beta-seed-two"],
    });
    const r = await motores.vetor.rodar({ id: "aberta-1", texto: "alpha-seed-one" });
    expect(r.recuperados[0]?.fonteSlug).toBe("fonte-a");
    expect(r.recuperados[0]?.ref).toBe("1.1");
    expect(motores.vetor.distancias().get("aberta-1")).toBeCloseTo(0, 5);
  });

  it("lexical sem expansão: pergunta em português não casa o parágrafo inglês (esperado zero)", async () => {
    const motores = criarMotoresDeRecall({
      ...depsSemeadas(),
      consultasDoEmbaralhamento: ["qual a origem da verdade", "alpha-seed-one"],
    });
    const r = await motores.lexical.rodar({
      id: "pt-1",
      texto: "qual a origem da verdade",
    });
    expect(r.recuperados).toEqual([]);
  });

  it("lexical com expansão acha o parágrafo inglês pelo glossário", async () => {
    const motores = criarMotoresDeRecall({
      ...depsSemeadas(),
      consultasDoEmbaralhamento: ["qual a origem da verdade", "alpha-seed-one"],
    });
    const r = await motores["lexical-expandido"].rodar({
      id: "pt-1",
      texto: "qual a origem da verdade",
    });
    expect(r.recuperados[0]?.fonteSlug).toBe("fonte-c");
  });

  it("A-5: lexical-expandido-ingles preserva o termo inglês da pergunta", async () => {
    const vistos: string[] = [];
    const base = depsSemeadas();
    const motores = criarMotoresDeRecall({
      ...base,
      consultasDoEmbaralhamento: ["origem Gospel", "alpha-seed-one"],
      recuperarLexical: async (pedido) => {
        vistos.push(pedido.consultaEn);
        return base.recuperarLexical(pedido);
      },
    });
    await motores["lexical-expandido-ingles"].rodar({ id: "a5", texto: "origem Gospel" });
    expect(vistos[0]?.toLowerCase()).toContain("gospel");
    const semA5 = expandirConsulta("origem Gospel", glossario);
    expect(semA5.consultaEn.toLowerCase()).not.toContain("gospel");
  });

  it("CONTROLE NEGATIVO do motor: embaralhado NÃO devolve o parágrafo da própria pergunta no topo", async () => {
    const motores = criarMotoresDeRecall({
      ...depsSemeadas(),
      consultasDoEmbaralhamento: ["alpha-seed-one", "beta-seed-two"],
    });
    const certo = await motores.vetor.rodar({ id: "a", texto: "alpha-seed-one" });
    const errado = await motores["vetor-embaralhado"].rodar({ id: "a", texto: "alpha-seed-one" });
    expect(certo.recuperados[0]?.fonteSlug).toBe("fonte-a");
    expect(errado.recuperados[0]?.fonteSlug).not.toBe("fonte-a");
  });
});

describe("correção pós-Codex p0428d: falha de embeddings é contada por braço e invalida a medição", () => {
  const paragrafosFalha = [
    { id: "p-a", slug: "fonte-a", ref: "1.1", texto: "alpha-seed-one" },
    { id: "p-b", slug: "fonte-b", ref: "2.1", texto: "beta-seed-two" },
  ];
  const refsFalha = new Map(paragrafosFalha.map((p) => [p.id, p.ref]));

  /** O cenário do achado: porta que erra TODA chamada de embeddings (provedor devolve erro em todas). */
  const portaQueSempreFalha = (): PortaDeEmbeddings => ({
    id: "porta-sempre-falha",
    modelo: "modelo-de-teste",
    dimensao: 8,
    async embutir() {
      return { ok: false, erro: { classe: "indisponivel" } };
    },
  });

  /** Falha parcial: erra as `quantas` PRIMEIRAS chamadas e acerta o resto. */
  function portaQueFalhaAsNPrimeiras(quantas: number): PortaDeEmbeddings {
    const boa = criarEmbeddingsSimulado({ id: "porta-parcial", dimensao: 8 });
    let chamadas = 0;
    return {
      id: boa.id,
      modelo: boa.modelo,
      dimensao: boa.dimensao,
      async embutir(textos, sinal) {
        chamadas += 1;
        if (chamadas <= quantas) return { ok: false, erro: { classe: "indisponivel" } };
        return boa.embutir(textos, sinal);
      },
    };
  }

  /** Porta que responde ok SEM o vetor prometido (o contrato é um vetor por texto). */
  const portaSemVetor = (): PortaDeEmbeddings => ({
    id: "porta-sem-vetor",
    modelo: "modelo-de-teste",
    dimensao: 8,
    async embutir() {
      return {
        ok: true,
        valor: {
          vetores: [],
          uso: { entrada: 1, saida: null, total: 1, origem: "estimado" },
          modelo: "modelo-de-teste",
        },
      };
    },
  });

  function depsComPorta(embutir: PortaDeEmbeddings) {
    return {
      glossario: new Map<string, string[]>(),
      limite: 10,
      sementeDoEmbaralhamento: SEMENTE_DO_EMBARALHAMENTO,
      embutir,
      lerRefs: async (ids: readonly string[]) => {
        const m = new Map<string, string>();
        for (const id of ids) {
          const r = refsFalha.get(id);
          if (r !== undefined) m.set(id, r);
        }
        return m;
      },
      recuperarLexical: async (pedido: PedidoDeRecuperacao) => {
        const achados = paragrafosFalha.filter((p) =>
          p.texto.toLowerCase().includes(pedido.consultaPt.toLowerCase()),
        );
        return achados.map((p, i) => trechoDe({ ...p, n: i + 1 }));
      },
      recuperarVetor: async () => [] as CandidatoVetorial[],
      lerTrechos: async (candidatos: readonly Candidato[]) => {
        const saida: TrechoRecuperado[] = [];
        for (const [i, c] of candidatos.entries()) {
          const p = paragrafosFalha.find((x) => x.id === c.paragrafoId);
          if (p !== undefined) saida.push(trechoDe({ ...p, n: i + 1 }));
        }
        return saida;
      },
      recuperarGrafo: async () => [] as Candidato[],
    };
  }

  function ambienteDeDuasAbertas() {
    const p = planejamento();
    const prod = produtoRepo();
    const fora = pastaTemporaria("p0428d");
    const perguntas = path.join(fora, "perguntas.yaml");
    writeFileSync(
      perguntas,
      yamlPerguntas([
        perguntaYaml({
          id: "aberta-1",
          pergunta: "alpha-seed-one",
          tem_resposta: true,
          grupo: "aberto",
          slug: "fonte-a",
          ref: "1.1",
        }),
        perguntaYaml({
          id: "aberta-2",
          pergunta: "beta-seed-two",
          tem_resposta: true,
          grupo: "aberto",
          slug: "fonte-b",
          ref: "2.1",
        }),
      ]),
    );
    return { p, prod, fora, perguntas };
  }

  const contagensNaSaida = (fora: string) =>
    readdirSync(path.join(fora, "saida")).filter((n) => n.startsWith("contagens-"));

  it("unit: porta que erra TODA chamada — cada braço vetorial e híbrido registra a falha por pergunta; os lexicais, nenhuma", async () => {
    const motores = criarMotoresDeRecall({
      ...depsComPorta(portaQueSempreFalha()),
      consultasDoEmbaralhamento: ["alpha-seed-one", "beta-seed-two"],
    });
    for (const nome of NOMES_DOS_BRACOS) {
      await motores[nome].rodar({ id: "q-falha", texto: "alpha-seed-one" });
      const esperado = (NOMES_DOS_BRACOS_VETORIAIS as readonly string[]).includes(nome) ? 1 : 0;
      expect(motores[nome].falhasDeEmbeddings().size, `braco=${nome}`).toBe(esperado);
      if (esperado === 1) {
        expect(motores[nome].falhasDeEmbeddings().has("q-falha"), `braco=${nome}`).toBe(true);
      }
    }
  });

  it("unit: resposta ok SEM o vetor prometido também é falha — a porta promete um vetor por texto", async () => {
    const motores = criarMotoresDeRecall({
      ...depsComPorta(portaSemVetor()),
      consultasDoEmbaralhamento: ["alpha-seed-one", "beta-seed-two"],
    });
    await motores.vetor.rodar({ id: "q-sem-vetor", texto: "alpha-seed-one" });
    expect(motores.vetor.falhasDeEmbeddings().has("q-sem-vetor")).toBe(true);
    await motores.hibrido.rodar({ id: "q-sem-vetor", texto: "alpha-seed-one" });
    expect(motores.hibrido.falhasDeEmbeddings().has("q-sem-vetor")).toBe(true);
  });

  it("unit: porta que acosta não registra falha em NENHUM braço — igual a hoje", async () => {
    const motores = criarMotoresDeRecall({
      ...depsComPorta(criarEmbeddingsSimulado({ id: "porta-boa", dimensao: 8 })),
      consultasDoEmbaralhamento: ["alpha-seed-one", "beta-seed-two"],
    });
    for (const nome of NOMES_DOS_BRACOS) {
      await motores[nome].rodar({ id: "q-boa", texto: "alpha-seed-one" });
      expect(motores[nome].falhasDeEmbeddings().size, `braco=${nome}`).toBe(0);
    }
  });

  it("CONTROLE NEGATIVO do achado: provedor 100% falho com o lexical acertando sai 2, braço INDETERMINADO sem número, sem decisão SP-10", async () => {
    const { p, prod, fora, perguntas } = ambienteDeDuasAbertas();
    const r = await medirRecallHibrido({
      perguntas,
      criterios: p.criterios,
      decisao: p.decisao,
      saida: path.join(fora, "saida"),
      raizDoProduto: prod.dir,
      maxPerguntas: 10,
      criarMotores: (cs) =>
        criarMotoresDeRecall({
          ...depsComPorta(portaQueSempreFalha()),
          consultasDoEmbaralhamento: cs,
        }),
    });
    expect(r.codigo).toBe(2);
    // a conferência de falhas vem ANTES do controle negativo: um braço indisponível "perderia" para o lexical
    // por não ter rodado, e o controle passaria em silêncio — a indisponibilidade não é qualidade
    expect(r.regra).toBe("embeddings-falharam");
    expect(r.calibracao).toBeNull();
    expect(r.recomendacao).toBeNull();
    const texto = r.linhas.join("\n");
    for (const nome of NOMES_DOS_BRACOS_VETORIAIS) {
      // nenhum número de recall para os braços afetados: INDETERMINADO, nunca zero, nunca "recall baixo"
      expect(texto).toContain(`braco=${nome} · @5 INDETERMINADO · @10 INDETERMINADO`);
    }
    expect(texto).not.toMatch(/@5 0\/2/);
    expect(texto).not.toMatch(/\(0%\)/);
    // o JSON de contagens (números de recall) não é gravado para uma medição inválida
    expect(contagensNaSaida(fora)).toEqual([]);
    expect(texto).not.toContain("alpha-seed-one");
  });

  it("CONTROLE da falha parcial: UMA chamada que erra já está acima do limite declarado (zero) — idem ao provedor todo falho", async () => {
    const { p, prod, fora, perguntas } = ambienteDeDuasAbertas();
    // o limite é DECLARADO e é zero: qualquer chamada que erra (parcial ou total) invalida a medição
    expect(LIMITE_DE_FALHAS_DE_EMBEDDINGS).toBe(0);
    const r = await medirRecallHibrido({
      perguntas,
      criterios: p.criterios,
      decisao: p.decisao,
      saida: path.join(fora, "saida"),
      raizDoProduto: prod.dir,
      maxPerguntas: 10,
      // o braço `vetor` é o primeiro vetorial a rodar: só a primeira chamada erra (1 de 2 perguntas)
      criarMotores: (cs) =>
        criarMotoresDeRecall({
          ...depsComPorta(portaQueFalhaAsNPrimeiras(1)),
          consultasDoEmbaralhamento: cs,
        }),
    });
    expect(r.codigo).toBe(2);
    expect(r.regra).toBe("embeddings-falharam");
    expect(r.calibracao).toBeNull();
    expect(r.recomendacao).toBeNull();
    const texto = r.linhas.join("\n");
    expect(texto).toContain(
      "braco=vetor · @5 INDETERMINADO · @10 INDETERMINADO · falhas-de-embeddings=1/2",
    );
    // braço NÃO afetado não ganha número nem INDETERMINADO: a medição inválida não exibe recall de ninguém
    expect(texto).not.toContain("braco=hibrido");
    expect(contagensNaSaida(fora)).toEqual([]);
  });

  it("inventário p0428d: o percentual de acertos arredonda a UMA casa (1/3 → 33.3) — proporção de exibição, sem quantil", async () => {
    const p = planejamento();
    const prod = produtoRepo();
    const fora = pastaTemporaria("frac");
    const perguntas = path.join(fora, "perguntas.yaml");
    writeFileSync(
      perguntas,
      yamlPerguntas([
        perguntaYaml({
          id: "aberta-1",
          pergunta: "alpha-seed-one",
          tem_resposta: true,
          grupo: "aberto",
          slug: "fonte-a",
          ref: "1.1",
        }),
        perguntaYaml({
          id: "aberta-2",
          pergunta: "beta-seed-two",
          tem_resposta: true,
          grupo: "aberto",
          slug: "fonte-b",
          ref: "2.1",
        }),
        perguntaYaml({
          id: "aberta-3",
          pergunta: "gamma-seed-three",
          tem_resposta: true,
          grupo: "aberto",
          slug: "fonte-c",
          ref: "3.1",
        }),
      ]),
    );
    const r = await medirRecallHibrido({
      perguntas,
      criterios: p.criterios,
      decisao: p.decisao,
      saida: path.join(fora, "saida"),
      raizDoProduto: prod.dir,
      maxPerguntas: 10,
      criarMotores: () =>
        seteFixos((nome) =>
          motorFixo(
            nome,
            (id) => {
              if (nome === "vetor-embaralhado")
                return { recuperados: [acerto("fonte-errada", "0.0")], distancia: 0.9 };
              return {
                recuperados: id === "aberta-1" ? [acerto("fonte-a", "1.1")] : [],
                distancia: nome === "vetor" ? 0.05 : undefined,
              };
            },
            nome === "lexical" ? "desligada" : "ligada",
          ),
        ),
    });
    expect(r.codigo).toBe(0);
    const r5 = r.relatorio?.bracos["lexical-expandido"]?.todas?.recall5;
    expect(r5?.acertos).toBe(1);
    expect(r5?.n).toBe(3);
    expect(r5?.percentual).toBe(33.3);
  });
});

describe("medirRecallHibrido: o denominador da calibração é a amostra completa (correção pós-Codex p0428e)", () => {
  const contagensDaSaida = (fora: string) =>
    readdirSync(path.join(fora, "saida")).filter((n) => n.startsWith("contagens-"));

  function ambienteDoRevisor(nComResposta = 10, nSemResposta = 0) {
    const p = planejamento();
    const prod = produtoRepo();
    // o prefixo da pasta NÃO pode carregar a MARCA: o caminho sai na linha `arquivo=` da saída
    const fora = pastaTemporaria("revisor");
    const perguntas = arquivoDoRevisor(fora, nComResposta, nSemResposta);
    return { p, prod, fora, perguntas };
  }

  /** O caso do revisor: o braço `vetor` só acha candidato (e distância) para a PRIMEIRA pergunta. */
  const motoresDoCasoDoRevisor = () =>
    seteFixos((nome) =>
      motorFixo(
        nome,
        (id) => {
          if (nome === "vetor-embaralhado")
            return { recuperados: [acerto("fonte-errada", "0.0")], distancia: 0.9 };
          if (nome === "vetor") {
            if (id === "aberta-1") return { recuperados: [acertoDa(id)], distancia: 0.05 };
            return { recuperados: [] }; // sem candidato: a distância fica null — a AUSÊNCIA do achado
          }
          return { recuperados: [acertoDa(id)] };
        },
        nome === "lexical" ? "desligada" : "ligada",
      ),
    );

  it("RED do caso do revisor: 10 perguntas com resposta, 1 com distância, 9 sem candidato, fração 0.9 → RECUSA (código 2, sem decisão SP-10)", async () => {
    const { p, prod, fora, perguntas } = ambienteDoRevisor();
    const r = await medirRecallHibrido({
      perguntas,
      criterios: p.criterios,
      decisao: p.decisao,
      saida: path.join(fora, "saida"),
      raizDoProduto: prod.dir,
      maxPerguntas: 10,
      criarMotores: motoresDoCasoDoRevisor,
    });
    expect(r.codigo).toBe(2);
    expect(r.regra).toBe("fracao-do-limiar-inatingivel");
    // sem decisão SP-10: nem recomendação, nem calibração, nem JSON de contagens
    expect(r.recomendacao).toBeNull();
    expect(r.calibracao).toBeNull();
    expect(contagensDaSaida(fora)).toEqual([]);
    const texto = r.linhas.join("\n");
    expect(texto).toContain("RECUSADO: fracao-do-limiar-inatingivel");
    expect(texto).toContain("INDETERMINADA");
    // os números do achado: 9 mantidas exigidas de 10 com resposta, no máximo 1 possível
    expect(texto).toContain("mantidas-exigidas=9");
    expect(texto).toContain("mantidas-máximas=1");
    expect(texto).toContain("com-resposta=10");
    // o defeito literal do achado — declarar "1/1 mantida" cobrindo 1/10 da amostra — nunca mais sai
    expect(texto).not.toContain("mantem=1/1");
    expect(texto).not.toMatch(/0\/0/);
    expect(texto).not.toContain(MARCA_P0428E);
  });

  it("CONTROLE POSITIVO: 10 de 10 com distância e 9 mantidas → ACEITA (código 0, mantem=9/10)", async () => {
    const { p, prod, fora, perguntas } = ambienteDoRevisor();
    const r = await medirRecallHibrido({
      perguntas,
      criterios: p.criterios,
      decisao: p.decisao,
      saida: path.join(fora, "saida"),
      raizDoProduto: prod.dir,
      maxPerguntas: 10,
      criarMotores: () =>
        seteFixos((nome) =>
          motorFixo(
            nome,
            (id) => {
              if (nome === "vetor-embaralhado")
                return { recuperados: [acerto("fonte-errada", "0.0")], distancia: 0.9 };
              if (nome === "vetor") {
                // 10 de 10 com candidato e distância: nove perto (0.05) e uma longe (0.9) — 9 mantidas de 10
                return { recuperados: [acertoDa(id)], distancia: id === "aberta-10" ? 0.9 : 0.05 };
              }
              return { recuperados: [acertoDa(id)] };
            },
            nome === "lexical" ? "desligada" : "ligada",
          ),
        ),
    });
    expect(r.codigo).toBe(0);
    expect(r.regra).toBeUndefined();
    expect(r.calibracao).not.toBeNull();
    if (r.calibracao === null) return;
    expect(r.calibracao.distanciaMaxima).toBeCloseTo(0.05, 10);
    expect(r.calibracao.mantidasComResposta).toBe(9);
    expect(r.calibracao.nComResposta).toBe(10);
    const texto = r.linhas.join("\n");
    expect(texto).toContain("mantem=9/10");
    expect(texto).not.toContain("mantem=9/9");
    expect(contagensDaSaida(fora).length).toBe(1);
    expect(texto).not.toContain(MARCA_P0428E);
  });

  it("denominadores com ausências: recall n=8 com 7 sem candidatos no lexical; vazias 2/2; recusaria-sem-resposta 2/2 com 2 sem distância", async () => {
    // 8 com resposta + 2 sem resposta: o teto de 10 perguntas da guarda mantém as duas sem resposta na amostra
    const { p, prod, fora, perguntas } = ambienteDoRevisor(8, 2);
    const r = await medirRecallHibrido({
      perguntas,
      criterios: p.criterios,
      decisao: p.decisao,
      saida: path.join(fora, "saida"),
      raizDoProduto: prod.dir,
      maxPerguntas: 10,
      criarMotores: () =>
        seteFixos((nome) =>
          motorFixo(
            nome,
            (id) => {
              if (nome === "vetor-embaralhado")
                return { recuperados: [acerto("fonte-errada", "0.0")], distancia: 0.9 };
              if (nome === "vetor") {
                // as 8 com resposta têm candidato e distância; as 2 sem resposta não acham NADA (ausência)
                if (id.startsWith("sem-resposta-")) return { recuperados: [] };
                return { recuperados: [acertoDa(id)], distancia: 0.05 };
              }
              if (nome === "lexical") {
                // só a primeira acha: as outras 7 com resposta ficam SEM candidato — e CONTAM no denominador do recall
                if (id === "aberta-1") return { recuperados: [acertoDa(id)] };
                return { recuperados: [] };
              }
              if (id.startsWith("sem-resposta-")) return { recuperados: [] };
              return { recuperados: [acertoDa(id)] };
            },
            nome === "lexical" ? "desligada" : "ligada",
          ),
        ),
    });
    expect(r.codigo).toBe(0);
    // recall: a ausência de candidato conta como ERRO e NÃO sai do denominador (n=8, não n=1)
    const r5 = r.relatorio?.bracos.lexical?.todas?.recall5;
    expect(r5?.acertos).toBe(1);
    expect(r5?.n).toBe(8);
    // o recorte do braço vetor declara o total e as distâncias presentes
    const vetor = r.relatorio?.bracos.vetor?.todas;
    expect(vetor?.nComResposta).toBe(8);
    expect(vetor?.distanciasComResposta.length).toBe(8);
    expect(vetor?.nSemResposta).toBe(2);
    expect(vetor?.distanciasSemResposta.length).toBe(0);
    // vazias-sem-resposta: denominador é o total (2), sem filtro antes
    expect(r.relatorio?.bracos.lexical?.todas?.vaziasSemResposta).toEqual({ vazias: 2, n: 2 });
    expect(r.calibracao).not.toBeNull();
    if (r.calibracao === null) return;
    // recusaria-sem-resposta: as 2 ausências contam como recusadas — 2/2, nunca 0/0
    expect(r.calibracao.recusariaSemResposta).toBe(2);
    expect(r.calibracao.nSemResposta).toBe(2);
    expect(r.calibracao.mantidasComResposta).toBe(8);
    expect(r.calibracao.nComResposta).toBe(8);
    const texto = r.linhas.join("\n");
    expect(texto).toContain("recusaria-sem-resposta=2/2");
    expect(texto).toContain("vazias-sem-resposta=2/2");
    expect(texto).not.toContain("recusaria-sem-resposta=0/0");
    expect(texto).not.toContain(MARCA_P0428E);
  });
});

// ───────── 04-38 (Codex MEDIA planejamento r3/r4): a calibração publica a DISTÂNCIA que o produto usa, sem perda ─────────

describe("calibrarPorDistancia: o valor transferido mantém no PRODUTO o que o relatório declara", () => {
  // A regra do produto (orquestrador): recusa quando a distância do topo é MAIOR que o limiar.
  const mantidasNoProduto = (ds: readonly number[], limiar: number) =>
    ds.filter((d) => !(d > limiar)).length;

  it("oito distâncias 0,2 e duas acima de 1: o domínio de cosseno vai a 2, sem clamp", () => {
    const ds = [0.2, 0.2, 0.2, 0.2, 0.2, 0.2, 0.2, 0.2, 1.4, 1.8];
    const r = calibrarPorDistancia({
      distanciasComResposta: ds,
      nComResposta: 10,
      distanciasSemResposta: [],
      nSemResposta: 0,
      fracao: 0.9,
    });
    if (r === null || "regra" in r) throw new Error("esperava calibração");
    expect(r.mantidasComResposta).toBe(9);
    expect(mantidasNoProduto(ds, r.distanciaMaxima)).toBe(r.mantidasComResposta);
  });

  it("nove distâncias 0,23454 e uma 0,9: o valor publicado tem a precisão inteira e mantém as nove", () => {
    const ds = [...Array.from({ length: 9 }, () => 0.23454), 0.9];
    const r = calibrarPorDistancia({
      distanciasComResposta: ds,
      nComResposta: 10,
      distanciasSemResposta: [0.5, 0.1],
      nSemResposta: 2,
      fracao: 0.9,
    });
    if (r === null || "regra" in r) throw new Error("esperava calibração");
    expect(r.distanciaMaxima).toBe(0.23454);
    expect(mantidasNoProduto(ds, Number(String(r.distanciaMaxima)))).toBe(9);
    expect(r.recusariaSemResposta).toBe(1);
  });

  it("controle negativo: sem perguntas com resposta continua nulo e a fração inatingível continua recusada", () => {
    expect(
      calibrarPorDistancia({
        distanciasComResposta: [],
        nComResposta: 0,
        distanciasSemResposta: [],
        nSemResposta: 0,
        fracao: 0.9,
      }),
    ).toBeNull();
    const r = calibrarPorDistancia({
      distanciasComResposta: [0.1],
      nComResposta: 10,
      distanciasSemResposta: [],
      nSemResposta: 0,
      fracao: 0.9,
    });
    expect(r !== null && "regra" in r && r.regra).toBe("fracao-do-limiar-inatingivel");
  });
});
