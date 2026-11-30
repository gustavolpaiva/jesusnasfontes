import { describe, expect, it } from "vitest";
import { agruparIntervalos } from "@/modules/mapa/agrupar-intervalos";
import { cortarParaDesenho, limiteDoDesenho, ordenarPorPrioridade } from "@/modules/mapa/entorno";

// Intervalos contíguos, ordem de prioridade e corte do desenho (plano 03-33; MAPA-05, MAPA-07,
// D-22; 03-UI-SPEC §5.6 e §6.4). Funções puras: sem banco e sem dependência de rede. Os casos
// exigidos pelo plano: capítulo cruzado, mudança de origem, empate de votos, nó repetido e os
// dois limites do desenho (24 abaixo de 768 px, 40 de 768 em diante).

// Chaves da fixture (BBCCCVVV): Mateus = 40. Mateus 3 tem 17 versículos na tabela de livros.
const MT_3_13 = 40003013;
const MT_3_14 = 40003014;
const MT_3_15 = 40003015;
const MT_3_16 = 40003016;
const MT_3_17 = 40003017;
const MT_4_1 = 40004001;
const MC_6_32 = 41006032;

/** A função injetada: só Mateus 3 é conhecido (17 versículos); o resto devolve null. */
const ultimoDeTeste = (livro: number, capitulo: number): number | null =>
  livro === 40 && capitulo === 3 ? 17 : null;

describe("agruparIntervalos", () => {
  it("versículos consecutivos do mesmo nó e da mesma origem viram um intervalo", () => {
    const linhas = [MT_3_13, MT_3_14, MT_3_15].map((chave) => ({
      chave,
      origem: "extraida:theographic",
    }));
    expect(agruparIntervalos(linhas, ultimoDeTeste)).toEqual([
      { inicio: MT_3_13, fim: MT_3_15, origem: "extraida:theographic" },
    ]);
  });

  it("um versículo sozinho é um intervalo de uma chave só", () => {
    expect(agruparIntervalos([{ chave: MT_3_13, origem: "a" }], ultimoDeTeste)).toEqual([
      { inicio: MT_3_13, fim: MT_3_13, origem: "a" },
    ]);
  });

  it("salto de versículo quebra o intervalo", () => {
    const linhas = [MT_3_13, MT_3_15].map((chave) => ({ chave, origem: "a" }));
    expect(agruparIntervalos(linhas, ultimoDeTeste)).toEqual([
      { inicio: MT_3_13, fim: MT_3_13, origem: "a" },
      { inicio: MT_3_15, fim: MT_3_15, origem: "a" },
    ]);
  });

  it("mudança de origem quebra o intervalo, mesmo em versículos colados", () => {
    const linhas = [
      { chave: MT_3_13, origem: "extraida:theographic" },
      { chave: MT_3_14, origem: "inferida:tema-dois-modelos" },
      { chave: MT_3_15, origem: "inferida:tema-dois-modelos" },
    ];
    expect(agruparIntervalos(linhas, ultimoDeTeste)).toEqual([
      { inicio: MT_3_13, fim: MT_3_13, origem: "extraida:theographic" },
      { inicio: MT_3_14, fim: MT_3_15, origem: "inferida:tema-dois-modelos" },
    ]);
  });

  it("capítulo cruzado JUNTA quando o versículo é o último do capítulo e o primeiro do seguinte", () => {
    const linhas = [MT_3_16, MT_3_17, MT_4_1].map((chave) => ({ chave, origem: "a" }));
    expect(agruparIntervalos(linhas, ultimoDeTeste)).toEqual([
      { inicio: MT_3_16, fim: MT_4_1, origem: "a" },
    ]);
  });

  it("capítulo cruzado QUEBRA quando o versículo não é o último do capítulo", () => {
    // Mt 3:15 não é o último (o capítulo tem 17): 3:15 e 4:1 não podem juntar.
    const linhas = [MT_3_15, MT_4_1].map((chave) => ({ chave, origem: "a" }));
    expect(agruparIntervalos(linhas, ultimoDeTeste)).toEqual([
      { inicio: MT_3_15, fim: MT_3_15, origem: "a" },
      { inicio: MT_4_1, fim: MT_4_1, origem: "a" },
    ]);
  });

  it("capítulo cruzado QUEBRA quando a função injetada não conhece o capítulo (null)", () => {
    // Sem o último versículo declarado, nada atravessa capítulo (lado seguro).
    const linhas = [MT_3_17, MT_4_1].map((chave) => ({ chave, origem: "a" }));
    const desconhece = () => null;
    expect(agruparIntervalos(linhas, desconhece)).toEqual([
      { inicio: MT_3_17, fim: MT_3_17, origem: "a" },
      { inicio: MT_4_1, fim: MT_4_1, origem: "a" },
    ]);
  });

  it("livro diferente nunca junta", () => {
    const linhas = [MT_4_1, MC_6_32].map((chave) => ({ chave, origem: "a" }));
    expect(agruparIntervalos(linhas, ultimoDeTeste)).toEqual([
      { inicio: MT_4_1, fim: MT_4_1, origem: "a" },
      { inicio: MC_6_32, fim: MC_6_32, origem: "a" },
    ]);
  });

  it("ordena a entrada, ignora versículo repetido na mesma origem e não muda a entrada", () => {
    const linhas = [
      { chave: MT_3_15, origem: "a" },
      { chave: MT_3_13, origem: "a" },
      { chave: MT_3_14, origem: "a" },
      { chave: MT_3_14, origem: "a" }, // duplicado: a ligação pode tocar o versículo duas vezes
    ];
    const copia = [...linhas];
    expect(agruparIntervalos(linhas, ultimoDeTeste)).toEqual([
      { inicio: MT_3_13, fim: MT_3_15, origem: "a" },
    ]);
    expect(linhas).toEqual(copia);
  });

  it("lista vazia devolve lista vazia", () => {
    expect(agruparIntervalos([], ultimoDeTeste)).toEqual([]);
  });
});

describe("ordenarPorPrioridade", () => {
  const ligacao = (
    origem: "extraida" | "inferida",
    votos: number | null,
    chave: number,
    rotulo = `${origem}:${String(votos)}:${chave}`,
  ) => ({ origem, votos, chave, rotulo });

  it("extraídas antes de inferidas, mesmo com menos votos", () => {
    const inferidaForte = ligacao("inferida", 999, MT_3_13, "inferida-forte");
    const extraidaFraca = ligacao("extraida", 1, MT_3_14, "extraida-fraca");
    const extraidaSemVotos = ligacao("extraida", null, MT_3_15, "extraida-sem-votos");
    expect(ordenarPorPrioridade([inferidaForte, extraidaSemVotos, extraidaFraca])).toEqual([
      extraidaFraca,
      extraidaSemVotos,
      inferidaForte,
    ]);
  });

  it("dentro da mesma origem, votos decrescentes e nulos por último", () => {
    const dez = ligacao("extraida", 10, MT_3_13, "dez");
    const dois = ligacao("extraida", 2, MT_3_14, "dois");
    const nulo = ligacao("extraida", null, MT_3_15, "nulo");
    expect(ordenarPorPrioridade([nulo, dois, dez])).toEqual([dez, dois, nulo]);
  });

  it("empate de votos: ordem canônica (a chave menor primeiro)", () => {
    const depois = ligacao("extraida", 42, MT_3_15, "depois");
    const antes = ligacao("extraida", 42, MT_3_13, "antes");
    expect(ordenarPorPrioridade([depois, antes])).toEqual([antes, depois]);
  });

  it("é estável e determinística: empate total mantém a ordem de entrada e não muda a entrada", () => {
    const a = ligacao("inferida", null, MT_3_13, "a");
    const b = ligacao("inferida", null, MT_3_13, "b");
    const c = ligacao("inferida", null, MT_3_13, "c");
    const entrada = [c, a, b];
    const copia = [...entrada];
    expect(ordenarPorPrioridade(entrada)).toEqual([c, a, b]);
    expect(ordenarPorPrioridade(entrada)).toEqual(ordenarPorPrioridade(entrada));
    expect(entrada).toEqual(copia);
  });
});

describe("cortarParaDesenho", () => {
  const ligacao = (
    id: string,
    origem: "extraida" | "inferida",
    votos: number | null,
    chave: number,
  ) => ({ id, origem, votos, chave });

  it("pega os `limite` primeiros pela prioridade e devolve total e mostrados", () => {
    const ligacoes = [
      ligacao("no-1", "extraida", 10, MT_3_13),
      ligacao("no-2", "extraida", 20, MT_3_14),
      ligacao("no-3", "extraida", 30, MT_3_15),
      ligacao("no-4", "inferida", 999, MT_3_16),
      ligacao("no-5", "inferida", 1, MT_3_17),
    ];
    const corte = cortarParaDesenho(ligacoes, 3);
    expect(corte.total).toBe(5);
    expect(corte.mostrados).toBe(3);
    expect(corte.nos.map((n) => n.id)).toEqual(["no-3", "no-2", "no-1"]);
  });

  it("cada nó entra uma vez: o hub repetido fica com a ocorrência de maior prioridade", () => {
    const hubFraco = ligacao("hub", "inferida", 1, MT_3_15);
    const hubForte = ligacao("hub", "extraida", 5, MT_3_13);
    const outro = ligacao("outro", "extraida", 3, MT_3_14);
    const corte = cortarParaDesenho([hubFraco, outro, hubForte], 10);
    // Três ligações, dois nós distintos: o total conta nós, não ligações.
    expect(corte.total).toBe(2);
    expect(corte.mostrados).toBe(2);
    expect(corte.nos).toEqual([hubForte, outro]);
  });

  it("nó repetido além do limite não empurra outro para fora do corte", () => {
    const ligacoes = [
      ligacao("hub", "extraida", 50, MT_3_13),
      ligacao("hub", "extraida", 49, MT_3_14), // repetição do hub: não consome vaga
      ligacao("vizinho", "extraida", 1, MT_3_15),
    ];
    const corte = cortarParaDesenho(ligacoes, 2);
    expect(corte.nos.map((n) => n.id)).toEqual(["hub", "vizinho"]);
    expect(corte.total).toBe(2);
    expect(corte.mostrados).toBe(2);
  });

  it("limite maior que o total mostra tudo; lista vazia dá corte vazio", () => {
    const unica = ligacao("no-1", "extraida", null, MT_3_13);
    expect(cortarParaDesenho([unica], 40)).toEqual({ nos: [unica], total: 1, mostrados: 1 });
    expect(cortarParaDesenho([], 24)).toEqual({ nos: [], total: 0, mostrados: 0 });
  });
});

describe("limiteDoDesenho (D-22; 03-UI-SPEC §6.4)", () => {
  it("abaixo de 768 px o desenho recebe no máximo 24 nós; de 768 em diante, 40", () => {
    expect(limiteDoDesenho(360)).toBe(24);
    expect(limiteDoDesenho(767)).toBe(24);
    expect(limiteDoDesenho(768)).toBe(40);
    expect(limiteDoDesenho(1280)).toBe(40);
  });

  it("largura inválida cai no limite seguro do celular", () => {
    expect(limiteDoDesenho(Number.NaN)).toBe(24);
    expect(limiteDoDesenho(-1)).toBe(24);
  });
});
