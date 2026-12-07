// `medir-recall` (plano 03-66, SP-10, D-29): recall@5 e recall@10 da base lexical com a expansão desligada e ligada, por categoria,
// sobre duas execuções SINTÉTICAS do arnês. Imprime só contagens e percentuais: nenhum id de pergunta (o glossário não se ajusta às
// perguntas depois de ver o resultado). Duas execuções que não se comparam são reprovadas pela regra.

import { describe, expect, it } from "vitest";
import type { Execucao, ResultadoRegistrado } from "../../../scripts/assistente/arnes";
import { lerExecucao, medirRecall } from "../../../scripts/assistente/medir-recall";

const SHA = "a".repeat(40);
const SHA256 = "b".repeat(64);

type Posicao = number | null;

function resultado(
  id: string,
  categoria: ResultadoRegistrado["categoria"],
  temResposta: boolean,
  posicoes: Posicao[],
): ResultadoRegistrado {
  return {
    id,
    categoria,
    grupo: "reservado",
    tem_resposta: temResposta,
    recuperados: [],
    posicoes_esperados: posicoes.map((posicao, i) => ({ slug: "f", ref: `1.${i}`, posicao })),
    recuperou_esperado: posicoes.some((p) => p !== null),
    retorno_vazio: false,
  };
}

function execucao(
  expansao: "desligada" | "ligada",
  resultados: ResultadoRegistrado[],
  mudanca: Partial<Execucao> = {},
): Execucao {
  return {
    versao_arnes: 1,
    execucao_id: `${expansao}-1`,
    quando: "2026-11-30T00:00:00.000Z",
    git_sha: SHA,
    produto_sujo: false,
    criterios_commit: "c".repeat(40),
    criterios_sha256: SHA256,
    criterios_arquivo: "avaliacao/criterios.yaml",
    perguntas_sha256: "d".repeat(64),
    n_perguntas: resultados.length,
    motor: "lexical",
    modelo: null,
    versao_instrucoes: null,
    expansao,
    glossario_sha256: expansao === "ligada" ? SHA256 : null,
    limite: 10,
    resultados,
    ...mudanca,
  };
}

// categorias: factual (5 com resposta), entre-idiomas (4), armadilha (só sem resposta)
const BASE = (posicoes: Record<string, Posicao[]>) => [
  ...["f1", "f2", "f3", "f4", "f5"].map((id) =>
    resultado(id, "factual", true, posicoes[id] ?? [null]),
  ),
  ...["e1", "e2", "e3", "e4"].map((id) =>
    resultado(id, "entre-idiomas", true, posicoes[id] ?? [null]),
  ),
  resultado("a1", "armadilha", false, []),
  resultado("a2", "armadilha", false, []),
];

const linhaDe = (r: ReturnType<typeof medirRecall>, categoria: string) =>
  r.tabela.find((t) => t.categoria === categoria);

describe("medirRecall", () => {
  const desligada = execucao(
    "desligada",
    BASE({
      f1: [1],
      f2: [5],
      f3: [6],
      f4: [10],
      f5: [null],
      e1: [null],
      e2: [3],
      e3: [null],
      e4: [null],
    }),
  );
  const ligada = execucao(
    "ligada",
    BASE({ f1: [1], f2: [2], f3: [4], f4: [9], f5: [7], e1: [1], e2: [3], e3: [8], e4: [null] }),
  );

  it("conta a posição até k: a 5.ª posição entra no @5, a 6.ª só no @10, e fora do limite nunca", () => {
    const r = medirRecall(desligada, ligada);
    expect(r.codigo).toBe(0);
    const f = linhaDe(r, "factual");
    expect(f?.n).toBe(5);
    // desligada: posições 1, 5 (até 5) = 2 de 5; até 10: 1, 5, 6, 10 = 4 de 5
    expect(f?.desligada[5]).toEqual({ acertos: 2, n: 5, percentual: 40 });
    expect(f?.desligada[10]).toEqual({ acertos: 4, n: 5, percentual: 80 });
    // ligada: 1, 2, 4 até 5 = 3; até 10: 1, 2, 4, 9, 7 = 5
    expect(f?.ligada[5]).toEqual({ acertos: 3, n: 5, percentual: 60 });
    expect(f?.ligada[10]).toEqual({ acertos: 5, n: 5, percentual: 100 });
  });

  it("separa por categoria e soma em `todas`", () => {
    const r = medirRecall(desligada, ligada);
    const e = linhaDe(r, "entre-idiomas");
    expect(e?.desligada[5]).toEqual({ acertos: 1, n: 4, percentual: 25 });
    expect(e?.ligada[10]).toEqual({ acertos: 3, n: 4, percentual: 75 });
    const todas = linhaDe(r, "todas");
    expect(todas?.n).toBe(9);
    expect(todas?.desligada[5].acertos).toBe(3);
    expect(todas?.ligada[10].acertos).toBe(8);
  });

  it("perguntas sem resposta não entram na conta; categoria sem pergunta com resposta é INDETERMINADA", () => {
    const r = medirRecall(desligada, ligada);
    const a = linhaDe(r, "armadilha");
    expect(a?.n).toBe(0);
    expect(a?.desligada[5]).toEqual({ acertos: 0, n: 0, percentual: null });
    expect(r.linhas.join("\n")).toContain("categoria=armadilha n=0 · @5 desligada=INDETERMINADO");
  });

  it("várias fontes esperadas: basta UMA dentro do k (são alternativas)", () => {
    const d = execucao("desligada", [resultado("x", "factual", true, [null, 4, 12])]);
    const l = execucao("ligada", [resultado("x", "factual", true, [null, null, null])]);
    const r = medirRecall(d, l);
    expect(linhaDe(r, "todas")?.desligada[5].acertos).toBe(1);
    expect(linhaDe(r, "todas")?.ligada[10].acertos).toBe(0);
  });

  it("a saída traz só categoria, contagens e percentuais: nenhum id de pergunta", () => {
    const r = medirRecall(desligada, ligada);
    const saida = r.linhas.join("\n");
    for (const id of ["f1", "f2", "e1", "a1", "a2"])
      expect(saida).not.toMatch(new RegExp(`\\b${id}\\b`));
    expect(saida).toContain("categoria=factual n=5 · @5 desligada=2/5 (40%) ligada=3/5 (60%)");
    expect(saida).toContain("@10 desligada=4/5 (80%) ligada=5/5 (100%)");
  });

  describe("execuções que não se comparam", () => {
    const regra = (r: ReturnType<typeof medirRecall>) => r.linhas[0] ?? "";

    it("expansões trocadas ou repetidas", () => {
      expect(regra(medirRecall(ligada, desligada))).toContain("expansao-trocada");
      expect(regra(medirRecall(desligada, desligada))).toContain("expansao-trocada");
    });

    it("motor que não é o lexical", () => {
      const r = medirRecall(desligada, { ...ligada, motor: "simulado" });
      expect(r.codigo).toBe(1);
      expect(regra(r)).toContain("motor-nao-lexical");
    });

    it("ligada sem o glossário registrado", () => {
      expect(regra(medirRecall(desligada, { ...ligada, glossario_sha256: null }))).toContain(
        "ligada-sem-glossario",
      );
    });

    it("arquivos de perguntas diferentes", () => {
      expect(
        regra(medirRecall(desligada, { ...ligada, perguntas_sha256: "e".repeat(64) })),
      ).toContain("perguntas-diferentes");
    });

    it("critérios de commits diferentes", () => {
      expect(
        regra(medirRecall(desligada, { ...ligada, criterios_commit: "f".repeat(40) })),
      ).toContain("criterios-diferentes");
    });

    it("limite abaixo de 10 não sustenta o recall@10 (INDETERMINADO, nunca zero)", () => {
      const r = medirRecall({ ...desligada, limite: 5 }, ligada);
      expect(r.codigo).toBe(1);
      expect(regra(r)).toContain("limite-insuficiente");
      expect(r.tabela).toEqual([]);
    });

    it("limites diferentes (10 e 50) não se comparam: o ganho viria do limite, não da expansão", () => {
      const r = medirRecall({ ...desligada, limite: 10 }, { ...ligada, limite: 50 });
      expect(r.codigo).toBe(1);
      expect(regra(r)).toContain("limite-diferente");
      expect(r.tabela).toEqual([]);
      // Controle positivo: o mesmo limite, mesmo acima de 10, mede.
      expect(medirRecall({ ...desligada, limite: 50 }, { ...ligada, limite: 50 }).codigo).toBe(0);
    });

    it("commits diferentes ou árvore suja não se comparam: o ganho pode vir de uma mudança no recuperador", () => {
      const outroCommit = medirRecall(desligada, { ...ligada, git_sha: "f".repeat(40) });
      expect(outroCommit.codigo).toBe(1);
      expect(regra(outroCommit)).toContain("git-diferente");
      for (const suja of [
        medirRecall({ ...desligada, produto_sujo: true }, ligada),
        medirRecall(desligada, { ...ligada, produto_sujo: true }),
      ]) {
        expect(suja.codigo).toBe(1);
        expect(regra(suja)).toContain("produto-sujo");
        expect(suja.tabela).toEqual([]);
      }
      // Controle positivo: o mesmo commit, limpo, mede.
      expect(medirRecall(desligada, ligada).codigo).toBe(0);
    });

    it("critérios com sha256 diferente não se comparam", () => {
      const r = medirRecall(desligada, { ...ligada, criterios_sha256: "9".repeat(64) });
      expect(r.codigo).toBe(1);
      expect(regra(r)).toContain("criterios-diferentes");
    });

    it("perguntas diferentes, repetidas ou com categoria trocada", () => {
      const menos = { ...ligada, resultados: ligada.resultados.slice(1) };
      expect(regra(medirRecall(desligada, menos))).toContain("ids-diferentes");
      const repetida = {
        ...ligada,
        resultados: [...ligada.resultados.slice(1), ligada.resultados[1] as ResultadoRegistrado],
      };
      expect(regra(medirRecall(desligada, repetida))).toContain("ids-diferentes");
      const trocada = {
        ...ligada,
        resultados: ligada.resultados.map((r) =>
          r.id === "f1" ? { ...r, categoria: "armadilha" as const } : r,
        ),
      };
      expect(regra(medirRecall(desligada, trocada))).toContain("perguntas-diferentes");
    });
  });
});

describe("lerExecucao", () => {
  it("lê o que o arnês grava e devolve null para o que não é o esquema, sem erro", () => {
    const e = execucao("desligada", BASE({}));
    expect(lerExecucao(JSON.stringify(e))).toEqual(e);
    expect(lerExecucao("{")).toBeNull();
    expect(lerExecucao(JSON.stringify({ ...e, campo_a_mais: 1 }))).toBeNull();
    expect(lerExecucao(JSON.stringify({ ...e, git_sha: "curto" }))).toBeNull();
    expect(lerExecucao(JSON.stringify({ ...e, resultados: [] }))).toBeNull();
    // `acervo_identidade` fora do formato (não é sha256) reprova a leitura
    expect(lerExecucao(JSON.stringify({ ...e, acervo_identidade: "curto" }))).toBeNull();
  });
});

// A identidade do Acervo nas duas execuções (plano 04-33, A-6 da revisão cruzada da Fase 3): `medirRecall` só compara o que
// leu o MESMO Acervo — um Acervo publicado entre as duas fabrica ganho ou perda. Diferente recusa (`acervo-diferente`);
// numa só, recusa (`acervo-ausente`); em NENHUMA (execuções lexicais anteriores ao campo), comparáveis ENTRE SI com o aviso
// declarado, nunca como se a conferência tivesse sido feita.
describe("medirRecall: a identidade do Acervo (A-6)", () => {
  const ACERVO = "e".repeat(64);
  const comIdentidade = (e: Execucao, identidade: string = ACERVO): Execucao => ({
    ...e,
    acervo_identidade: identidade,
  });
  const desligada = execucao("desligada", BASE({ f1: [1], e2: [3] }));
  const ligada = execucao("ligada", BASE({ f1: [1], e2: [3] }));

  it("as duas com a MESMA identidade: mede, sem aviso de Acervo", () => {
    const r = medirRecall(comIdentidade(desligada), comIdentidade(ligada));
    expect(r.codigo).toBe(0);
    expect(linhaDe(r, "todas")?.desligada[5].acertos).toBe(2);
    expect(r.linhas.join("\n")).not.toContain("AVISO");
  });

  it("identidades diferentes (um Acervo publicado entre as duas): recusa com acervo-diferente", () => {
    const r = medirRecall(comIdentidade(desligada), comIdentidade(ligada, "f".repeat(64)));
    expect(r.codigo).toBe(1);
    expect(r.linhas[0]).toContain("acervo-diferente");
    expect(r.tabela).toEqual([]);
  });

  it("identidade presente numa só: recusa com acervo-ausente (antiga e nova não se comparam)", () => {
    const soDesligada = medirRecall(comIdentidade(desligada), ligada);
    expect(soDesligada.codigo).toBe(1);
    expect(soDesligada.linhas[0]).toContain("acervo-ausente");
    const soLigada = medirRecall(desligada, comIdentidade(ligada));
    expect(soLigada.codigo).toBe(1);
    expect(soLigada.linhas[0]).toContain("acervo-ausente");
  });

  it("ausente nas duas (execuções lexicais antigas): comparáveis entre si, com o AVISO declarado", () => {
    const r = medirRecall(desligada, ligada);
    expect(r.codigo).toBe(0);
    expect(linhaDe(r, "todas")?.n).toBe(9);
    expect(r.linhas.join("\n")).toContain("AVISO acervo-ausente");
    // o aviso declara que NADA foi conferido, não que as identidades são iguais
    expect(r.linhas.join("\n")).not.toContain("acervo_igual");
  });
});
