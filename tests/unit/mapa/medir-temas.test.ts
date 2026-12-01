// Teste da medição da precisão dos Temas (plano 03-23, MAPA-05, D-15, SP-8d): amostra estratificada
// com semente (mesma semente, mesma amostra), intervalo de Wilson 95% com valores conhecidos,
// compilação do julgamento do revisor (recusa id fora da amostra, id repetido e item sem
// julgamento), universo endurecido, controle positivo do revisor e a trava de critérios: o script
// recusa medir quando `criterios-temas.yaml` não está commitado e limpo (T-03-35).

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  linkSync,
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
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { ErroContrato } from "@/modules/acervo/schemas";
import type { Secao } from "../../../scripts/mapa/conferir-robertson";
import {
  acharTemasNoHistorico,
  amostrar,
  compilar,
  conferirControleDaAmostra,
  conferirCriteriosCommitados,
  construirAmostra,
  esquemaControle,
  exigirControleAprovado,
  exigirForaDoRepositorio,
  exigirRelatorioDoRevisor,
  gerarBriefingDaAmostra,
  gravarGabaritoSemSeguirElo,
  interpretarCriterios,
  lerRelatorio,
  montarControle,
  reexecutarRodada1,
  universoDeConcordam,
  wilson95,
} from "../../../scripts/mapa/medir-temas";
import type { Vocabulario } from "../../../scripts/mapa/temas-esquema";

const RAIZ = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");

type Item = { secao: string; tema: string; grupo: string };

/** Universo sintético: `porGrupo` itens em cada grupo, seções repetidas entre grupos. */
function universo(porGrupo: Record<string, number>): Item[] {
  const itens: Item[] = [];
  let seq = 0;
  for (const [grupo, quantos] of Object.entries(porGrupo))
    for (let i = 0; i < quantos; i++) {
      seq += 1;
      itens.push({
        secao: `rob-${String(seq).padStart(3, "0")}`,
        tema: `t-${grupo}-${i}`,
        grupo,
      });
    }
  return itens;
}

const porGrupo = (item: Item): string => item.grupo;

describe("amostrar", () => {
  const itens = universo({ A: 300, B: 150, C: 40, D: 10 });

  it("devolve exatamente n itens, sem repetição, ordenados por seção e Tema", () => {
    const amostra = amostrar({ itens, n: 100, semente: 20261129, estrato: porGrupo });
    expect(amostra).toHaveLength(100);
    expect(new Set(amostra.map((i) => `${i.secao}/${i.tema}`)).size).toBe(100);
    const chaves = amostra.map((i) => `${i.secao}/${i.tema}`);
    expect([...chaves].sort()).toEqual(chaves);
  });

  it("mesma semente, mesma amostra; outra semente, outra amostra", () => {
    const a = amostrar({ itens, n: 100, semente: 20261129, estrato: porGrupo });
    const b = amostrar({
      itens: [...itens].reverse(),
      n: 100,
      semente: 20261129,
      estrato: porGrupo,
    });
    const c = amostrar({ itens, n: 100, semente: 20261130, estrato: porGrupo });
    expect(b).toEqual(a);
    expect(c).not.toEqual(a);
  });

  it("estratifica proporcionalmente por grupo (maior resto)", () => {
    const amostra = amostrar({ itens, n: 100, semente: 1, estrato: porGrupo });
    const conta = (g: string) => amostra.filter((i) => i.grupo === g).length;
    // 500 itens: A 60%, B 30%, C 8%, D 2%
    expect([conta("A"), conta("B"), conta("C"), conta("D")]).toEqual([60, 30, 8, 2]);
  });

  it("distribui o resto pelo maior resto, empate pelo nome do grupo", () => {
    const pequeno = universo({ X: 7, Y: 7, Z: 6 }); // 20 itens, n=10: cotas 3,5 3,5 3 -> só X ganha o resto (empate pelo nome)
    const amostra = amostrar({ itens: pequeno, n: 10, semente: 3, estrato: porGrupo });
    const conta = (g: string) => amostra.filter((i) => i.grupo === g).length;
    expect([conta("X"), conta("Y"), conta("Z")]).toEqual([4, 3, 3]);
  });

  it("devolve todos quando há menos itens que n", () => {
    const poucos = universo({ A: 3, B: 2 });
    expect(amostrar({ itens: poucos, n: 100, semente: 1, estrato: porGrupo })).toHaveLength(5);
  });
});

describe("wilson95", () => {
  it("85 de 100 dá 0,767 a 0,907", () => {
    const { inferior, superior } = wilson95(85, 100);
    expect(inferior).toBeCloseTo(0.767, 3);
    expect(superior).toBeCloseTo(0.907, 3);
  });

  it("255 de 300 dá 0,805 a 0,886", () => {
    const { inferior, superior } = wilson95(255, 300);
    expect(inferior).toBeCloseTo(0.805, 3);
    expect(superior).toBeCloseTo(0.886, 3);
  });

  it("recusa n inválido ou acerto fora de 0..n", () => {
    expect(() => wilson95(1, 0)).toThrow(ErroContrato);
    expect(() => wilson95(-1, 10)).toThrow(ErroContrato);
    expect(() => wilson95(11, 10)).toThrow(ErroContrato);
  });
});

describe("lerRelatorio", () => {
  const ids = ["T001", "T002", "T003"];

  it("lê a tabela `id | SIM/NAO | motivo` (NÃO com acento vale NAO)", () => {
    const texto = [
      "texto antes",
      "| id | veredito | motivo |",
      "|---|---|---|",
      "| T001 | SIM | trata do perdão |",
      "| T002 | NAO | só menciona o nome |",
      "T003 | NÃO | fora do assunto",
      "VEREDITO: APROVADO",
    ].join("\n");
    expect(lerRelatorio(texto, ids).map((j) => [j.id, j.veredito])).toEqual([
      ["T001", "SIM"],
      ["T002", "NAO"],
      ["T003", "NAO"],
    ]);
  });

  it("é INDETERMINADO quando falta um id, repete um id ou traz id fora da amostra", () => {
    expect(() => lerRelatorio("| T001 | SIM | a |\n| T002 | SIM | b |", ids)).toThrow(
      /INDETERMINADO/,
    );
    expect(() =>
      lerRelatorio(
        "| T001 | SIM | a |\n| T001 | NAO | b |\n| T002 | SIM | c |\n| T003 | SIM | d |",
        ids,
      ),
    ).toThrow(/INDETERMINADO/);
    expect(() =>
      lerRelatorio(
        "| T001 | SIM | a |\n| T002 | SIM | b |\n| T003 | SIM | c |\n| T099 | SIM | d |",
        ids,
      ),
    ).toThrow(/INDETERMINADO/);
  });
});

describe("compilar", () => {
  const ids = Array.from({ length: 100 }, (_, i) => `T${String(i + 1).padStart(3, "0")}`);
  const criterios = interpretarCriterios(
    readFileSync(path.join(RAIZ, "data", "mapa-ia", "criterios-temas.yaml"), "utf8"),
  );
  const julgar = (acertos: number) =>
    ids.map((id, i) => ({
      id,
      veredito: i < acertos ? ("SIM" as const) : ("NAO" as const),
      motivo: "m",
    }));

  it("85 de 100 aprova (a precisão pontual é o critério); 84 reprova", () => {
    const ok = compilar(julgar(85), ids, criterios);
    expect(ok).toMatchObject({ precisao: 0.85, acertos: 85, amostra_n: 100, aprovado: true });
    expect(ok.wilson95.inferior).toBeCloseTo(0.767, 3);
    const ruim = compilar(julgar(84), ids, criterios);
    expect(ruim).toMatchObject({ precisao: 0.84, aprovado: false });
  });

  it("recusa julgamento com id fora da amostra, repetido ou item sem julgamento", () => {
    const base = julgar(90);
    expect(() =>
      compilar([...base, { id: "T500", veredito: "SIM", motivo: "m" }], ids, criterios),
    ).toThrow(ErroContrato);
    expect(() => compilar([...base, base[0] as (typeof base)[number]], ids, criterios)).toThrow(
      ErroContrato,
    );
    expect(() => compilar(base.slice(1), ids, criterios)).toThrow(ErroContrato);
  });
});

describe("interpretarCriterios", () => {
  it("lê o arquivo de critérios do produto", () => {
    const criterios = interpretarCriterios(
      readFileSync(path.join(RAIZ, "data", "mapa-ia", "criterios-temas.yaml"), "utf8"),
    );
    expect(criterios).toMatchObject({
      limiar: 0.85,
      amostra: 100,
      estrato: "grupo_do_tema",
      semente: 20261129,
      rodadas_maximas: 2,
      endurecimento: { top_n: 3, so_concordam: true, secao_inteira: true, semente: 20261130 },
    });
    expect(criterios.julgamento).toContain("estimativa por IA, não por pessoa");
  });

  it("recusa campo desconhecido e limiar fora de 0..1", () => {
    expect(() => interpretarCriterios("limiar: 2\n")).toThrow(ErroContrato);
    expect(() => interpretarCriterios("qualquer: 1\n")).toThrow(ErroContrato);
  });
});

describe("conferirCriteriosCommitados (T-03-35)", () => {
  const pastas: string[] = [];
  afterEach(() => {
    for (const pasta of pastas.splice(0)) rmSync(pasta, { recursive: true, force: true });
  });

  const identidade = {
    GIT_AUTHOR_NAME: "teste",
    GIT_COMMITTER_NAME: "teste",
    GIT_AUTHOR_EMAIL: ["teste", "exemplo.invalid"].join("@"),
    GIT_COMMITTER_EMAIL: ["teste", "exemplo.invalid"].join("@"),
  };
  const git = (pasta: string, ...args: string[]) =>
    execFileSync("git", ["-C", pasta, ...args], {
      encoding: "utf8",
      env: {
        ...process.env,
        ...identidade,
        GIT_CONFIG_GLOBAL: "/dev/null",
        GIT_CONFIG_SYSTEM: "/dev/null",
      },
    }).trim();

  function repositorio(): string {
    const pasta = mkdtempSync(path.join(tmpdir(), "medir-temas-"));
    pastas.push(pasta);
    git(pasta, "init", "-q");
    mkdirSync(path.join(pasta, "data"));
    return pasta;
  }
  const ARQUIVO = "data/criterios.yaml";

  it("recusa arquivo que nunca foi commitado", () => {
    const pasta = repositorio();
    writeFileSync(path.join(pasta, ARQUIVO), "limiar: 0.85\n");
    expect(() => conferirCriteriosCommitados(pasta, ARQUIVO)).toThrow(/commit/);
    git(pasta, "add", ARQUIVO); // preparado no índice também não basta
    expect(() => conferirCriteriosCommitados(pasta, ARQUIVO)).toThrow(/commit/);
  });

  it("devolve o sha do commit quando está commitado e limpo", () => {
    const pasta = repositorio();
    writeFileSync(path.join(pasta, ARQUIVO), "limiar: 0.85\n");
    git(pasta, "add", ARQUIVO);
    git(pasta, "commit", "-q", "-m", "criterios");
    const sha = git(pasta, "rev-parse", "HEAD");
    expect(conferirCriteriosCommitados(pasta, ARQUIVO)).toBe(sha);
  });

  it("recusa arquivo commitado e depois alterado (não commitado)", () => {
    const pasta = repositorio();
    writeFileSync(path.join(pasta, ARQUIVO), "limiar: 0.85\n");
    git(pasta, "add", ARQUIVO);
    git(pasta, "commit", "-q", "-m", "criterios");
    writeFileSync(path.join(pasta, ARQUIVO), "limiar: 0.80\n");
    expect(() => conferirCriteriosCommitados(pasta, ARQUIVO)).toThrow(/alteração não commitada/);
  });
});

// ---------------------------------------------------------------------------------------------
// universo, controle positivo e briefing

const VOCABULARIO: Vocabulario = {
  temas: [
    { id: "perdao", nome_pt: "Perdão", descricao_pt: "Sobre perdoar.", grupo: "Ensino" },
    { id: "oracao", nome_pt: "Oração", descricao_pt: "Sobre orar.", grupo: "Vida de oração" },
    { id: "curas", nome_pt: "Curas", descricao_pt: "Sobre curar.", grupo: "Cura" },
    { id: "paixao", nome_pt: "Paixão", descricao_pt: "Sobre a paixão.", grupo: "Paixão e morte" },
    {
      id: "riqueza",
      nome_pt: "Riqueza",
      descricao_pt: "Sobre riqueza.",
      grupo: "Riqueza e pobreza",
    },
  ],
};

const TEMAS = {
  modo: "completo" as const,
  itens: [
    { secao: "rob-001", tema: "perdao", estado: "concordam" as const, posicoes: { a: 0, b: 0 } },
    { secao: "rob-001", tema: "oracao", estado: "concordam" as const, posicoes: { a: 3, b: 1 } },
    { secao: "rob-001", tema: "curas", estado: "discordam" as const, proposto_por: ["a"] },
    { secao: "rob-002", tema: "oracao", estado: "concordam" as const, posicoes: { a: 2, b: 2 } },
  ],
};

describe("universoDeConcordam", () => {
  it("só entra Ligação concordam, com o grupo do Tema, menos as excluídas", () => {
    const u = universoDeConcordam(TEMAS.itens, VOCABULARIO);
    expect(u.map((i) => `${i.secao}/${i.tema}/${i.grupo}`)).toEqual([
      "rob-001/perdao/Ensino",
      "rob-001/oracao/Vida de oração",
      "rob-002/oracao/Vida de oração",
    ]);
    const sem = universoDeConcordam(TEMAS.itens, VOCABULARIO, new Set(["rob-001/perdao"]));
    expect(sem).toHaveLength(2);
  });

  it("recusa Tema fora do vocabulário", () => {
    expect(() =>
      universoDeConcordam(
        [{ secao: "rob-9", tema: "inventado", estado: "concordam", posicoes: {} }],
        VOCABULARIO,
      ),
    ).toThrow(ErroContrato);
  });
});

describe("montarControle", () => {
  const itens = Array.from({ length: 12 }, (_, i) => ({
    id: `T${String(i + 1).padStart(3, "0")}`,
    secao: "rob-001",
    tema: i % 2 === 0 ? "perdao" : "oracao",
    grupo: i % 2 === 0 ? "Ensino" : "Vida de oração",
  }));
  const propostos = new Map<string, Set<string>>([["rob-001", new Set(["perdao", "oracao"])]]);

  it("planta exatamente `plantados` itens com Tema de outro grupo, fora do que os modelos propuseram, de modo determinístico", () => {
    const a = montarControle({
      itens,
      quantos: 8,
      plantados: 3,
      semente: 7,
      vocabulario: VOCABULARIO,
      propostosPorSecao: propostos,
    });
    const b = montarControle({
      itens,
      quantos: 8,
      plantados: 3,
      semente: 7,
      vocabulario: VOCABULARIO,
      propostosPorSecao: propostos,
    });
    expect(a).toEqual(b);
    expect(a.itens).toHaveLength(8);
    const plantados = a.itens.filter((i) => i.plantado);
    expect(plantados).toHaveLength(3);
    for (const p of plantados) {
      const original = itens.find((i) => i.id === p.id);
      expect(original).toBeDefined();
      expect(p.tema).not.toBe(original?.tema);
      expect(propostos.get(p.secao)?.has(p.tema)).toBe(false);
      const grupoNovo = VOCABULARIO.temas.find((t) => t.id === p.tema)?.grupo;
      expect(grupoNovo).not.toBe(original?.grupo);
    }
    // os não plantados ficam idênticos aos da amostra
    for (const r of a.itens.filter((i) => !i.plantado))
      expect(r.tema).toBe(itens.find((i) => i.id === r.id)?.tema);
  });

  it("recusa mais plantados que itens", () => {
    expect(() =>
      montarControle({
        itens,
        quantos: 2,
        plantados: 3,
        semente: 1,
        vocabulario: VOCABULARIO,
        propostosPorSecao: propostos,
      }),
    ).toThrow(ErroContrato);
  });
});

describe("gerarBriefingDaAmostra", () => {
  const secao: Secao = {
    id: "rob-001",
    ordem: 1,
    titulo_en: "X",
    titulo_pt: "Título da seção",
    refs: { mt: [{ inicio: 40005001, fim: 40005002 }], lc: [{ inicio: 42006020, fim: 42006020 }] },
  } as Secao;

  it("traz o texto uma vez por seção, os itens por id e a pergunta, sem citar o limiar", async () => {
    const chamadas: number[] = [];
    const texto = await gerarBriefingDaAmostra({
      itens: [
        { id: "T001", secao: "rob-001", tema: "perdao" },
        { id: "T002", secao: "rob-001", tema: "oracao" },
      ],
      secoes: [secao],
      vocabulario: VOCABULARIO,
      textoDoIntervalo: async (intervalo) => {
        chamadas.push(intervalo.inicio);
        return `texto ${intervalo.inicio}`;
      },
    });
    expect(chamadas).toHaveLength(2); // um por intervalo, nunca um por item
    expect(texto).toContain("T001");
    expect(texto).toContain("T002");
    expect(texto).toContain("Perdão");
    expect(texto).toContain("estimativa por IA, não por pessoa");
    expect(texto).toContain("SIM");
    expect(texto).not.toMatch(/85|limiar/i);
    expect(texto.match(/texto 40005001/g)).toHaveLength(1);
  });

  it("recusa item de seção que não existe", async () => {
    await expect(
      gerarBriefingDaAmostra({
        itens: [{ id: "T001", secao: "rob-777", tema: "perdao" }],
        secoes: [secao],
        vocabulario: VOCABULARIO,
        textoDoIntervalo: async () => "x",
      }),
    ).rejects.toThrow(ErroContrato);
  });
});

describe("controle do revisor amarrado à amostra e à compilação", () => {
  const amostra = {
    rodada: 1 as const,
    itens: [
      { id: "T001", secao: "rob-001", tema: "perdao", grupo: "Ensino" },
      { id: "T002", secao: "rob-001", tema: "oracao", grupo: "Vida de oração" },
      { id: "T003", secao: "rob-002", tema: "oracao", grupo: "Vida de oração" },
      { id: "T004", secao: "rob-002", tema: "curas", grupo: "Cura" },
    ],
  };
  const SHA = "a".repeat(64);
  const controle = {
    rodada: 1 as const,
    amostra_sha256: SHA,
    itens: [
      { id: "T001", secao: "rob-001", tema: "perdao", plantado: false },
      { id: "T002", secao: "rob-001", tema: "paixao", plantado: true, tema_original: "oracao" },
      { id: "T003", secao: "rob-002", tema: "riqueza", plantado: true, tema_original: "oracao" },
      { id: "T004", secao: "rob-002", tema: "curas", plantado: false },
    ],
  };
  const exigencias = {
    itens: 4,
    plantados: 2,
    exige_reprovar_plantados: 2,
    exige_aprovar_reais: 2,
  };
  const relatorio = (v: Record<string, "SIM" | "NAO">) =>
    Object.entries(v)
      .map(([id, veredito]) => `| ${id} | ${veredito} | m |`)
      .join("\n");

  it("aceita o controle da mesma amostra e rodada", () => {
    expect(() => conferirControleDaAmostra(controle, amostra, SHA)).not.toThrow();
  });

  it("recusa controle de outra amostra, outra rodada, item inexistente ou Tema que não bate", () => {
    expect(() => conferirControleDaAmostra(controle, amostra, "b".repeat(64))).toThrow(
      ErroContrato,
    );
    expect(() => conferirControleDaAmostra({ ...controle, rodada: 2 }, amostra, SHA)).toThrow(
      ErroContrato,
    );
    expect(() =>
      conferirControleDaAmostra(
        { ...controle, itens: [{ id: "T099", secao: "rob-001", tema: "perdao", plantado: false }] },
        amostra,
        SHA,
      ),
    ).toThrow(ErroContrato);
    expect(() =>
      conferirControleDaAmostra(
        { ...controle, itens: [{ id: "T001", secao: "rob-001", tema: "curas", plantado: false }] },
        amostra,
        SHA,
      ),
    ).toThrow(ErroContrato);
  });

  it("recusa controle com id repetido (cópias de um mesmo item não fazem 50 itens distintos)", () => {
    const plantado = controle.itens[1] as (typeof controle.itens)[number];
    const real = controle.itens[0] as (typeof controle.itens)[number];
    const inflado = { ...controle, itens: [plantado, plantado, real, real] };
    expect(() => conferirControleDaAmostra(inflado, amostra, SHA)).toThrow(/repetido/);
    expect(() =>
      exigirControleAprovado({
        controle: inflado,
        textoDoRelatorio: relatorio({ T002: "NAO", T001: "SIM" }),
        amostra,
        amostraSha256: SHA,
        exigencias,
      }),
    ).toThrow(/repetido/);
  });

  it("só devolve a avaliação quando o revisor reprova os plantados e aprova os reais", () => {
    const bom = exigirControleAprovado({
      controle,
      textoDoRelatorio: relatorio({ T001: "SIM", T002: "NAO", T003: "NAO", T004: "SIM" }),
      amostra,
      amostraSha256: SHA,
      exigencias,
    });
    expect(bom).toMatchObject({ passou: true, plantadosReprovados: 2, reaisAprovados: 2 });
  });

  it("recusa compilar com controle reprovado (revisor que aprova tudo) ou relatório incompleto", () => {
    const aprovaTudo = relatorio({ T001: "SIM", T002: "SIM", T003: "SIM", T004: "SIM" });
    expect(() =>
      exigirControleAprovado({
        controle,
        textoDoRelatorio: aprovaTudo,
        amostra,
        amostraSha256: SHA,
        exigencias,
      }),
    ).toThrow(/não passou/);
    expect(() =>
      exigirControleAprovado({
        controle,
        textoDoRelatorio: relatorio({ T001: "SIM", T002: "NAO" }),
        amostra,
        amostraSha256: SHA,
        exigencias,
      }),
    ).toThrow(/INDETERMINADO/);
  });

  it("recusa controle menor ou com menos plantados do que os critérios fixaram", () => {
    expect(() =>
      exigirControleAprovado({
        controle,
        textoDoRelatorio: relatorio({ T001: "SIM", T002: "NAO", T003: "NAO", T004: "SIM" }),
        amostra,
        amostraSha256: SHA,
        exigencias: { ...exigencias, itens: 50, plantados: 10 },
      }),
    ).toThrow(/tamanho/);
  });
});

describe("construirAmostra e formato do controle", () => {
  const criterios = interpretarCriterios(
    readFileSync(path.join(RAIZ, "data", "mapa-ia", "criterios-temas.yaml"), "utf8"),
  );
  const COMMIT = "c".repeat(40);
  const SHA = "d".repeat(64);
  const grupos = ["Ensino", "Vida de oração", "Cura", "Paixão e morte", "Riqueza e pobreza"];
  const temasDoVocabulario = VOCABULARIO.temas;
  const itensConcordam = Array.from({ length: 150 }, (_, i) => ({
    secao: `rob-${String(i + 1).padStart(3, "0")}`,
    tema: (temasDoVocabulario[i % temasDoVocabulario.length] as { id: string }).id,
    estado: "concordam" as const,
    posicoes: { a: 0, b: 0 },
  }));

  it("a rodada 1 usa a semente dos critérios e o modo completo; a mesma entrada dá a mesma amostra", () => {
    const entrada = {
      rodada: 1 as const,
      temas: { modo: "completo" as const, itens: itensConcordam },
      temasSha256: SHA,
      vocabulario: VOCABULARIO,
      criterios,
      criteriosCommit: COMMIT,
    };
    const a = construirAmostra(entrada);
    const b = construirAmostra(entrada);
    expect(a).toEqual(b);
    expect(a.amostra.semente).toBe(20261129);
    expect(a.amostra.itens).toHaveLength(100);
    expect(a.amostra.itens[0]?.id).toBe("T001");
    expect(grupos.length).toBe(5);
  });

  it("a amostra fica vinculada às seções de Robertson: outras seções dão outra amostra (a refeita não bate com a em disco)", () => {
    const entrada = (secoesSha256?: string) => ({
      rodada: 1 as const,
      temas: { modo: "completo" as const, itens: itensConcordam },
      temasSha256: SHA,
      ...(secoesSha256 === undefined ? {} : { secoesSha256 }),
      vocabulario: VOCABULARIO,
      criterios,
      criteriosCommit: COMMIT,
    });
    const a = construirAmostra(entrada("e".repeat(64))).amostra;
    expect(a.secoes_sha256).toBe("e".repeat(64));
    const outra = construirAmostra(entrada("f".repeat(64))).amostra;
    expect(JSON.stringify(outra)).not.toBe(JSON.stringify(a));
    // Controle: as mesmas seções refazem a mesma amostra, byte a byte; sem o sha (só os testes puros) o campo não existe.
    expect(JSON.stringify(construirAmostra(entrada("e".repeat(64))).amostra)).toBe(
      JSON.stringify(a),
    );
    expect(construirAmostra(entrada()).amostra.secoes_sha256).toBeUndefined();
  });

  it("recusa a rodada 1 com temas.json endurecido e a rodada 2 sem endurecido, sem exclusões ou com top_n errado", () => {
    const base = { temasSha256: SHA, vocabulario: VOCABULARIO, criterios, criteriosCommit: COMMIT };
    expect(() =>
      construirAmostra({
        ...base,
        rodada: 1,
        temas: { modo: "endurecido", top_n: 3, itens: itensConcordam },
      }),
    ).toThrow(ErroContrato);
    expect(() =>
      construirAmostra({
        ...base,
        rodada: 2,
        temas: { modo: "completo", itens: itensConcordam },
        excluir: new Set(["x/y"]),
      }),
    ).toThrow(ErroContrato);
    expect(() =>
      construirAmostra({
        ...base,
        rodada: 2,
        temas: { modo: "endurecido", top_n: 3, itens: itensConcordam },
      }),
    ).toThrow(/exclui|exige/);
    expect(() =>
      construirAmostra({
        ...base,
        rodada: 2,
        temas: { modo: "endurecido", top_n: 2, itens: itensConcordam },
        excluir: new Set(["x/y"]),
      }),
    ).toThrow(/top_n/);
  });

  it("a rodada 2 usa a semente do endurecimento e não repete Ligação já julgada", () => {
    const primeira = construirAmostra({
      rodada: 1,
      temas: { modo: "completo", itens: itensConcordam },
      temasSha256: SHA,
      vocabulario: VOCABULARIO,
      criterios,
      criteriosCommit: COMMIT,
    }).amostra;
    const excluir = new Set(primeira.itens.map((i) => `${i.secao}/${i.tema}`));
    const segunda = construirAmostra({
      rodada: 2,
      temas: { modo: "endurecido", top_n: 3, itens: itensConcordam },
      temasSha256: SHA,
      vocabulario: VOCABULARIO,
      criterios,
      criteriosCommit: COMMIT,
      excluir,
    }).amostra;
    expect(segunda.semente).toBe(20261130);
    expect(segunda.itens).toHaveLength(50); // 150 do universo menos as 100 já julgadas
    for (const i of segunda.itens) expect(excluir.has(`${i.secao}/${i.tema}`)).toBe(false);
  });

  it("o controle em disco recusa plantado sem Tema original e real com Tema original", () => {
    const ok = {
      rodada: 1,
      amostra_sha256: SHA,
      itens: [{ id: "T001", secao: "rob-001", tema: "perdao", plantado: false }],
    };
    expect(esquemaControle.safeParse(ok).success).toBe(true);
    const semOriginal = {
      ...ok,
      itens: [{ id: "T001", secao: "rob-001", tema: "perdao", plantado: true }],
    };
    expect(esquemaControle.safeParse(semOriginal).success).toBe(false);
    const realComOriginal = {
      ...ok,
      itens: [
        { id: "T001", secao: "rob-001", tema: "perdao", plantado: false, tema_original: "oracao" },
      ],
    };
    expect(esquemaControle.safeParse(realComOriginal).success).toBe(false);
    expect(esquemaControle.safeParse({ ...ok, extra: 1 }).success).toBe(false);
  });
});

describe("reexecutarRodada1 (a rodada 2 não aceita exclusões nem reprovação lidas de registro)", () => {
  const criterios = interpretarCriterios(
    readFileSync(path.join(RAIZ, "data", "mapa-ia", "criterios-temas.yaml"), "utf8"),
  );
  const COMMIT = "e".repeat(40);
  const RODAPE = "\nVEREDITO: APROVADO\n\n<!-- executor-xvendor-achados: 0 -->\n";
  const itens = Array.from({ length: 150 }, (_, i) => ({
    secao: `rob-${String(i + 1).padStart(3, "0")}`,
    tema: (VOCABULARIO.temas[i % VOCABULARIO.temas.length] as { id: string }).id,
    estado: "concordam" as const,
    posicoes: { a: 0, b: 0 },
  }));

  function provas(simNaAmostra: number) {
    const temasBytes = `${JSON.stringify({ modo: "completo", itens }, null, 2)}\n`;
    const temasSha256 = createHash("sha256").update(temasBytes).digest("hex");
    const { amostra } = construirAmostra({
      rodada: 1,
      temas: { modo: "completo", itens },
      temasSha256,
      vocabulario: VOCABULARIO,
      criterios,
      criteriosCommit: COMMIT,
    });
    const amostraBytes = `${JSON.stringify(amostra, null, 2)}\n`;
    const amostraSha = createHash("sha256").update(amostraBytes).digest("hex");
    const propostosPorSecao = new Map<string, Set<string>>();
    for (const item of itens)
      propostosPorSecao.set(
        item.secao,
        (propostosPorSecao.get(item.secao) ?? new Set()).add(item.tema),
      );
    const controle = montarControle({
      itens: amostra.itens,
      quantos: criterios.controle_do_revisor.itens,
      plantados: criterios.controle_do_revisor.plantados,
      semente: criterios.semente + 1,
      vocabulario: VOCABULARIO,
      propostosPorSecao,
    });
    const linhas = (pares: [string, string][]) =>
      `${pares.map(([id, v]) => `| ${id} | ${v} | m |`).join("\n")}\n${RODAPE}`;
    return {
      amostraBytes,
      temasBytes,
      vocabulario: VOCABULARIO,
      criterios,
      criteriosCommit: COMMIT,
      temasExistiuNoHistorico: () => true,
      relatorio: linhas(
        amostra.itens.map((item, i) => [item.id, i < simNaAmostra ? "SIM" : "NAO"]),
      ),
      controleRelatorio: linhas(
        controle.itens.map((item) => [item.id, item.plantado ? "NAO" : "SIM"]),
      ),
      controleJson: JSON.stringify({
        rodada: 1,
        amostra_sha256: amostraSha,
        itens: controle.itens,
      }),
    };
  }

  it("refaz a rodada 1 reprovada e devolve as 100 Ligações já julgadas como exclusões", () => {
    const r = reexecutarRodada1(provas(80));
    expect(r.excluir.size).toBe(100);
    expect(r.resumo).toMatchObject({ rodada: 1, acertos: 80, amostra_n: 100, aprovado: false });
  });

  it("recusa temas.json histórico que nunca existiu no histórico commitado (achado da rodada 5)", () => {
    expect(() =>
      reexecutarRodada1({ ...provas(80), temasExistiuNoHistorico: () => false }),
    ).toThrow(/histórico commitado/);
  });

  it("recusa quando a rodada 1 foi aprovada (não há rodada 2)", () => {
    expect(() => reexecutarRodada1(provas(90))).toThrow(/aprovada/);
  });

  it("recusa temas.json histórico diferente, amostra adulterada e amostra da rodada 2", () => {
    const base = provas(80);
    expect(() => reexecutarRodada1({ ...base, temasBytes: `${base.temasBytes} ` })).toThrow(
      /sha256/,
    );
    const adulterada = JSON.parse(base.amostraBytes);
    adulterada.itens[0].tema = "curas";
    expect(() => reexecutarRodada1({ ...base, amostraBytes: JSON.stringify(adulterada) })).toThrow(
      /semente/,
    );
    const rodada2 = { ...JSON.parse(base.amostraBytes), rodada: 2 };
    expect(() => reexecutarRodada1({ ...base, amostraBytes: JSON.stringify(rodada2) })).toThrow(
      /rodada 1/,
    );
  });

  it("recusa critérios de outro commit e controle do revisor que não passou", () => {
    const base = provas(80);
    expect(() => reexecutarRodada1({ ...base, criteriosCommit: "f".repeat(40) })).toThrow(
      /critérios/,
    );
    const aprovaTudo = base.controleRelatorio.replace(/\| NAO \|/g, "| SIM |");
    expect(() => reexecutarRodada1({ ...base, controleRelatorio: aprovaTudo })).toThrow(
      /não passou/,
    );
  });
});

describe("exigirRelatorioDoRevisor", () => {
  const completo =
    "| T001 | SIM | m |\n\nVEREDITO: APROVADO\n\n<!-- executor-xvendor-achados: 0 -->\n";

  it("aceita o relatório com a forma do executor do revisor", () => {
    expect(exigirRelatorioDoRevisor(completo)).toBe(completo);
  });

  it("recusa tabela solta, sem veredito próprio ou sem marcador de achados", () => {
    expect(() => exigirRelatorioDoRevisor("| T001 | SIM | m |\n")).toThrow(/INDETERMINADO/);
    expect(() => exigirRelatorioDoRevisor("| T001 | SIM | m |\nVEREDITO: APROVADO\n")).toThrow(
      /INDETERMINADO/,
    );
    expect(() =>
      exigirRelatorioDoRevisor("| T001 | SIM | m |\n<!-- executor-xvendor-achados: 0 -->\n"),
    ).toThrow(/INDETERMINADO/);
    expect(() =>
      exigirRelatorioDoRevisor(
        "O revisor disse VEREDITO: APROVADO no meio\n<!-- executor-xvendor-achados: 0 -->\n",
      ),
    ).toThrow(/INDETERMINADO/);
  });
});

describe("acharTemasNoHistorico", () => {
  const pastas: string[] = [];
  afterEach(() => {
    for (const pasta of pastas.splice(0)) rmSync(pasta, { recursive: true, force: true });
  });
  const identidade = {
    GIT_AUTHOR_NAME: "teste",
    GIT_COMMITTER_NAME: "teste",
    GIT_AUTHOR_EMAIL: ["teste", "exemplo.invalid"].join("@"),
    GIT_COMMITTER_EMAIL: ["teste", "exemplo.invalid"].join("@"),
  };
  const git = (pasta: string, ...args: string[]) =>
    execFileSync("git", ["-C", pasta, ...args], {
      encoding: "utf8",
      env: {
        ...process.env,
        ...identidade,
        GIT_CONFIG_GLOBAL: "/dev/null",
        GIT_CONFIG_SYSTEM: "/dev/null",
      },
    }).trim();
  const sha = (texto: string) => createHash("sha256").update(texto).digest("hex");
  const ARQUIVO = "data/temas.json";

  it("acha o commit que tinha o conteúdo, mesmo depois de o arquivo mudar, e recusa conteúdo que nunca existiu", () => {
    const pasta = mkdtempSync(path.join(tmpdir(), "medir-temas-hist-"));
    pastas.push(pasta);
    git(pasta, "init", "-q");
    mkdirSync(path.join(pasta, "data"));
    writeFileSync(path.join(pasta, ARQUIVO), "versao um\n");
    git(pasta, "add", ARQUIVO);
    git(pasta, "commit", "-q", "-m", "um");
    const primeiro = git(pasta, "rev-parse", "HEAD");
    writeFileSync(path.join(pasta, ARQUIVO), "versao dois\n");
    git(pasta, "add", ARQUIVO);
    git(pasta, "commit", "-q", "-m", "dois");
    expect(acharTemasNoHistorico(pasta, ARQUIVO, sha("versao um\n"))).toBe(primeiro);
    expect(acharTemasNoHistorico(pasta, ARQUIVO, sha("versao dois\n"))).toBe(
      git(pasta, "rev-parse", "HEAD"),
    );
    expect(acharTemasNoHistorico(pasta, ARQUIVO, sha("versao inventada\n"))).toBeNull();
  });
});

describe("exigirForaDoRepositorio (o gabarito do controle nunca vai ao repositório público)", () => {
  const limpar: string[] = [];
  const pasta = (): string => {
    const p = mkdtempSync(path.join(tmpdir(), "jnf-gabarito-"));
    limpar.push(p);
    return p;
  };
  afterEach(() => {
    for (const p of limpar.splice(0)) rmSync(p, { recursive: true, force: true });
  });

  it("controle positivo: um destino fora da raiz passa", () => {
    const raiz = pasta();
    const fora = pasta();
    expect(exigirForaDoRepositorio(path.join(fora, "controle.json"), raiz)).toMatch(
      /controle\.json$/,
    );
  });

  it("destino dentro da raiz (data/mapa-ia/controle.json, o caso do achado) reprova", () => {
    const raiz = pasta();
    mkdirSync(path.join(raiz, "data", "mapa-ia"), { recursive: true });
    expect(() =>
      exigirForaDoRepositorio(path.join(raiz, "data", "mapa-ia", "controle.json"), raiz),
    ).toThrow(ErroContrato);
  });

  it("destino com `..` no caminho reprova, mesmo quando por texto cairia fora: o elo simbólico muda o que `..` significa", () => {
    const raiz = pasta();
    const fora = pasta();
    mkdirSync(path.join(raiz, "dados"), { recursive: true });
    const disfarcado = path.join(fora, "..", path.basename(raiz), "dados", "controle.json");
    expect(() => exigirForaDoRepositorio(disfarcado, raiz)).toThrow(ErroContrato);
    // O caso do achado: `/fora/elo/../controle.json` com `elo` apontando para `<raiz>/dados` gravaria em `<raiz>/controle.json`.
    symlinkSync(path.join(raiz, "dados"), path.join(fora, "elo"));
    expect(() => exigirForaDoRepositorio(`${fora}/elo/../controle.json`, raiz)).toThrow(
      ErroContrato,
    );
  });

  it("cadeia de 41 elos simbólicos terminando dentro do produto reprova (o limite recusa, não aceita o último elo)", () => {
    const raiz = pasta();
    const fora = pasta();
    mkdirSync(path.join(raiz, "dados"), { recursive: true });
    symlinkSync(path.join(raiz, "dados", "controle.json"), path.join(fora, "elo40"));
    for (let i = 39; i >= 0; i--)
      symlinkSync(path.join(fora, `elo${i + 1}`), path.join(fora, `elo${i}`));
    expect(() => exigirForaDoRepositorio(path.join(fora, "elo0"), raiz)).toThrow(ErroContrato);
    // Controle positivo: uma cadeia curta que termina fora passa.
    const outra = pasta();
    symlinkSync(path.join(outra, "g.json"), path.join(fora, "b"));
    symlinkSync(path.join(fora, "b"), path.join(fora, "a"));
    expect(() => exigirForaDoRepositorio(path.join(fora, "a"), raiz)).not.toThrow();
  });

  it("uma pasta chamada `..privado` DENTRO do produto continua dentro (o prefixo `..` do nome não é saída)", () => {
    const raiz = pasta();
    mkdirSync(path.join(raiz, "..privado"), { recursive: true });
    expect(() =>
      exigirForaDoRepositorio(path.join(raiz, "..privado", "controle.json"), raiz),
    ).toThrow(ErroContrato);
  });

  it("o gabarito é gravado por rename: um hard link para dentro do produto NÃO recebe o conteúdo", () => {
    const raiz = pasta();
    const fora = pasta();
    writeFileSync(path.join(raiz, "g.json"), "ORIGINAL");
    linkSync(path.join(raiz, "g.json"), path.join(fora, "g.json"));
    gravarGabaritoSemSeguirElo(path.join(fora, "g.json"), "GABARITO");
    expect(readFileSync(path.join(fora, "g.json"), "utf8")).toBe("GABARITO");
    expect(readFileSync(path.join(raiz, "g.json"), "utf8")).toBe("ORIGINAL");
    // Sem destino anterior também grava, e não deixa o temporário para trás.
    gravarGabaritoSemSeguirElo(path.join(fora, "novo.json"), "X");
    expect(readFileSync(path.join(fora, "novo.json"), "utf8")).toBe("X");
    expect(readdirSync(fora).filter((n) => n.endsWith(".tmp"))).toEqual([]);
  });

  it("devolve o caminho canônico validado (é nele que se grava)", () => {
    const raiz = pasta();
    const fora = pasta();
    const real = exigirForaDoRepositorio(path.join(fora, "controle.json"), raiz);
    expect(real.endsWith("controle.json")).toBe(true);
    expect(path.isAbsolute(real)).toBe(true);
  });

  it("elo simbólico PENDENTE (o alvo ainda não existe) que aponta para dentro da raiz reprova", () => {
    const raiz = pasta();
    const fora = pasta();
    mkdirSync(path.join(raiz, "dados"), { recursive: true });
    // O destino do elo não existe: `existsSync` do próprio elo diz falso e a escrita criaria o gabarito dentro do produto.
    symlinkSync(path.join(raiz, "dados", "controle.json"), path.join(fora, "controle.json"));
    expect(() => exigirForaDoRepositorio(path.join(fora, "controle.json"), raiz)).toThrow(
      ErroContrato,
    );
    // Controle positivo: o mesmo elo pendente apontando para outra pasta de fora passa.
    const outra = pasta();
    symlinkSync(path.join(outra, "gab.json"), path.join(fora, "gab.json"));
    expect(() => exigirForaDoRepositorio(path.join(fora, "gab.json"), raiz)).not.toThrow();
  });

  it("pasta de fora que é elo simbólico para dentro da raiz reprova", () => {
    const raiz = pasta();
    const fora = pasta();
    mkdirSync(path.join(raiz, "dados"), { recursive: true });
    symlinkSync(path.join(raiz, "dados"), path.join(fora, "elo"));
    expect(() => exigirForaDoRepositorio(path.join(fora, "elo", "controle.json"), raiz)).toThrow(
      ErroContrato,
    );
  });
});
