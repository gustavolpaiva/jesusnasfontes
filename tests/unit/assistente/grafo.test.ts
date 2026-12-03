import { PgDialect } from "drizzle-orm/pg-core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Tx } from "@/db/com-assistente";
import {
  type DepsDoGrafo,
  fabricarRecuperarPorGrafo,
  LIMITE_MAXIMO,
  MAX_PASSAGENS,
  passagensDaPergunta,
  recuperarPorGrafo,
} from "@/modules/assistente/grafo";
import { ErroDeRecuperacao } from "@/modules/assistente/recuperacao";

// O braço por grafo (plano 04-17; ASST-01, ASST-05; T-04-45): as Passagens da pergunta e a costura com a função do banco, com uma porta FALSA. O caminho do
// banco (aprovação, visibilidade, teto, ordem) está provado em tests/integration/assistente/grafo-funcao.test.ts; aqui só a costura e a privacidade.

const CANARIO = "CANARIO-GRAFO-04-17";
const MT_14_13_A_21 = { inicio: 40_014_013, fim: 40_014_021 };

describe("passagensDaPergunta: a Passagem escrita na pergunta", () => {
  it("'O que significa Mt 14:13-21?' produz Mateus 14:13 a 14:21", () => {
    expect(passagensDaPergunta("O que significa Mt 14:13-21?")).toEqual([MT_14_13_A_21]);
  });

  it("'Mateus 14.13-21', 'mt 14,13' e 'Lc 9:10-17' também (ponto e vírgula como separador de versículo, caixa e nome por extenso)", () => {
    expect(passagensDaPergunta("Mateus 14.13-21")).toEqual([MT_14_13_A_21]);
    expect(passagensDaPergunta("mt 14,13")).toEqual([{ inicio: 40_014_013, fim: 40_014_013 }]);
    expect(passagensDaPergunta("Lc 9:10-17")).toEqual([{ inicio: 42_009_010, fim: 42_009_017 }]);
    expect(passagensDaPergunta("MATEUS 14:13-21")).toEqual([MT_14_13_A_21]);
    expect(passagensDaPergunta("Mt. 14 : 13 – 21")).toEqual([MT_14_13_A_21]);
  });

  it("livro com número na frente e fim em outro capítulo", () => {
    expect(passagensDaPergunta("Explique 1 João 3:16")).toEqual([
      { inicio: 62_003_016, fim: 62_003_016 },
    ]);
    expect(passagensDaPergunta("e 1 Co 13:4-7?")).toEqual([
      { inicio: 46_013_004, fim: 46_013_007 },
    ]);
    expect(passagensDaPergunta("Mt 3:13-4:11")).toEqual([{ inicio: 40_003_013, fim: 40_004_011 }]);
    // O livro de um número é outro: "2 Co" não vira "Co", e "1 Jo" não vira "Jo".
    expect(passagensDaPergunta("2 Co 5:17")).toEqual([{ inicio: 47_005_017, fim: 47_005_017 }]);
    expect(passagensDaPergunta("Jo 3:16")).toEqual([{ inicio: 43_003_016, fim: 43_003_016 }]);
  });

  it("o intervalo INTEIRO vai ao interpretador, qualquer que seja o separador: traço, meia-risca, travessão, 'a', 'até' e 'ao', dentro do capítulo e atravessando capítulo", () => {
    const dentro = { inicio: 40_014_013, fim: 40_014_021 };
    for (const texto of [
      "Mt 14:13-21",
      "Mt 14:13–21",
      "Mt 14:13—21",
      "Mt 14:13 - 21",
      "Mt 14:13 a 21",
      "Mt 14:13 A 21",
      "Mt 14:13 até 21",
      "Mt 14:13 ao 21",
    ]) {
      expect(passagensDaPergunta(texto), texto).toEqual([dentro]);
    }
    const atravessa = { inicio: 40_003_013, fim: 40_004_011 };
    for (const texto of [
      "Mt 3:13-4:11",
      "Mt 3:13 a 4:11",
      "Mt 3:13 até 4:11",
      "Mt 3:13 ao 4:11",
      "Mt 3:13 — 4:11",
      "Mt 3:13 a 4 : 11",
      "Mt 3.13 a 4:11",
      "Mt 3.13-4.11",
      "Mt 3,13-4,11",
      "Mateus 3:13 a 4:11?",
    ]) {
      expect(passagensDaPergunta(texto), texto).toEqual([atravessa]);
    }
  });

  it("controle negativo do intervalo: o fim não vira Passagem à parte, e o que não é fim não é consumido como fim", () => {
    // O fim não é Passagem própria: uma só Passagem, a do intervalo (e não duas, nem só o começo).
    expect(passagensDaPergunta("Mt 3:13 a 4:11")).toHaveLength(1);
    expect(passagensDaPergunta("Mt 3:13 a 4:11")[0]?.fim).toBe(40_004_011);
    // "a" sem número depois é a preposição: o começo fica sozinho.
    expect(passagensDaPergunta("Mt 14:13 a multidão comeu")).toEqual([
      { inicio: 40_014_013, fim: 40_014_013 },
    ]);
    // O número depois do "a" que é o algarismo do livro seguinte não é o fim ("2 Co" é livro): as duas Passagens, cada uma inteira.
    expect(passagensDaPergunta("Mt 5:1 a 2 Co 3:4")).toEqual([
      { inicio: 40_005_001, fim: 40_005_001 },
      { inicio: 47_003_004, fim: 47_003_004 },
    ]);
    // Com espaço, vírgula e ponto não separam capítulo de versículo no fim; o ", 22" fica de fora.
    expect(passagensDaPergunta("Mt 14.13-21, 22")).toEqual([
      { inicio: 40_014_013, fim: 40_014_021 },
    ]);
    expect(passagensDaPergunta("Mt 14.13 a 21. 22")).toEqual([
      { inicio: 40_014_013, fim: 40_014_021 },
    ]);
    // Fim fora do domínio ou invertido: a Passagem toda é ignorada, nunca encolhida ao começo.
    expect(passagensDaPergunta("Mt 3:13 a 4:99")).toEqual([]);
    expect(passagensDaPergunta("Mt 4:11 a 3:13")).toEqual([]);
    expect(passagensDaPergunta("Mt 14:21 até 13")).toEqual([]);
    // A leitura continua depois do fim: duas Passagens com intervalo, a segunda com outro livro.
    expect(passagensDaPergunta("Mt 3:13 a 4:11 e Lc 9:10 até 17")).toEqual([
      { inicio: 40_003_013, fim: 40_004_011 },
      { inicio: 42_009_010, fim: 42_009_017 },
    ]);
  });

  it("o algarismo do fim que também é ordinal de livro (1, 2, 3 João, 1 e 2 Co, Pe, Rs...) só vira livro se vier capítulo e versículo que existem NESSE livro", () => {
    const joao = { inicio: 43_001_001, fim: 43_001_003 };
    // Texto depois, sem referência: o 3 é o fim do intervalo, com e sem acento e com formas curtas.
    for (const texto of [
      "Em Jo 1:1-3 João apresenta o Verbo",
      "Jo 1:1 a 3 João apresenta",
      "Jo 1:1-3 Jo é o autor?",
      "Jo 1:1-3 João",
      "Jo 1:1-3 João.",
      "Jo 1:1 até 3 João, quem é?",
    ]) {
      expect(passagensDaPergunta(texto), texto).toEqual([joao]);
    }
    expect(passagensDaPergunta("Jo 1:1-2 Pedro negou")).toEqual([
      { inicio: 43_001_001, fim: 43_001_002 },
    ]);
    expect(passagensDaPergunta("Mt 5:1-2 Co é livro?")).toEqual([
      { inicio: 40_005_001, fim: 40_005_002 },
    ]);
    expect(passagensDaPergunta("Lc 1:1-2 Reis")).toEqual([{ inicio: 42_001_001, fim: 42_001_002 }]);
    // "2 Samuel 3:4" existe: aqui é o livro, e o fim do Salmo some (a ambiguidade real, a leitura literal vence).
    expect(passagensDaPergunta("Sl 1:1-2 Samuel 3:4")).toEqual([
      { inicio: 19_001_001, fim: 19_001_001 },
      { inicio: 10_003_004, fim: 10_003_004 },
    ]);
    // Capítulo ou versículo que não existe no livro do ordinal: o algarismo é o fim e a referência seguinte é outra Passagem.
    expect(passagensDaPergunta("Jo 1:1-3 João 3:16")).toEqual([
      joao,
      { inicio: 43_003_016, fim: 43_003_016 },
    ]);
    // Controle negativo: com capítulo e versículo que existem no livro do ordinal, o algarismo É do livro, e as duas Passagens ficam inteiras.
    expect(passagensDaPergunta("Mt 5:1 a 2 Co 3:4")).toEqual([
      { inicio: 40_005_001, fim: 40_005_001 },
      { inicio: 47_003_004, fim: 47_003_004 },
    ]);
    expect(passagensDaPergunta("Rm 1:1 - 1 Co 13:4-7")).toEqual([
      { inicio: 45_001_001, fim: 45_001_001 },
      { inicio: 46_013_004, fim: 46_013_007 },
    ]);
    // Traço colado ao nome do livro seguinte: "5:1-Jo 3:16" continua com duas Passagens.
    expect(passagensDaPergunta("Mt 5:1-Jo 3:16")).toEqual([
      { inicio: 40_005_001, fim: 40_005_001 },
      { inicio: 43_003_016, fim: 43_003_016 },
    ]);
    // Colado depois do traço, também: "5:1-2 Co 3:4" é Mt 5:1 e 2 Co 3:4.
    expect(passagensDaPergunta("Mt 5:1-2 Co 3:4")).toEqual([
      { inicio: 40_005_001, fim: 40_005_001 },
      { inicio: 47_003_004, fim: 47_003_004 },
    ]);
    expect(passagensDaPergunta("Mt 5:1 a 3 Jo 1:4")).toEqual([
      { inicio: 40_005_001, fim: 40_005_001 },
      { inicio: 64_001_004, fim: 64_001_004 },
    ]);
  });

  it("depois do fim, vírgula e número não viram capítulo ('Mt 14:13-21, 22' é só 14:13-21)", () => {
    expect(passagensDaPergunta("Mt 14:13-21, 22")).toEqual([MT_14_13_A_21]);
  });

  it("texto sem referência produz lista vazia: prosa, hora, número solto, capítulo sem versículo, livro sem número", () => {
    for (const texto of [
      "",
      "   ",
      "Quem foi João Batista?",
      "O encontro é às 14:30",
      "Mateus",
      "Mt 14",
      "versão 3.16",
      "14:13-21",
      "1:1",
      "Os 3 reis magos: 2026:14",
      "Mt 14:1300",
    ]) {
      expect(passagensDaPergunta(texto), JSON.stringify(texto)).toEqual([]);
    }
  });

  it("entrada que não é texto produz lista vazia, sem lançar", () => {
    for (const ruim of [undefined, null, 3, {}, [], ["Mt 14:13"], true]) {
      expect(passagensDaPergunta(ruim)).toEqual([]);
    }
  });

  it("no máximo 3 Passagens por pergunta, na ordem de aparição, sem repetir", () => {
    expect(MAX_PASSAGENS).toBe(3);
    const texto = "Mt 5:1-12, Lc 6:20-23, Mt 5:1-12, Jo 3:16, Mc 1:15 e Rm 8:1";
    expect(passagensDaPergunta(texto)).toEqual([
      { inicio: 40_005_001, fim: 40_005_012 },
      { inicio: 42_006_020, fim: 42_006_023 },
      { inicio: 43_003_016, fim: 43_003_016 },
    ]);
  });

  it("referência fora do domínio é ignorada e não gasta uma das três vagas; as válidas depois dela entram", () => {
    // Mateus tem 28 capítulos; o capítulo 14 de Mateus tem 36 versículos; "Xx" não é livro; 2 João tem um capítulo só.
    const texto = "Mt 99:1 e Mt 14:99 e Xx 1:1 e 2 Jo 3:16 e Lc 9:10-17";
    expect(passagensDaPergunta(texto)).toEqual([{ inicio: 42_009_010, fim: 42_009_017 }]);
    // Intervalo invertido também.
    expect(passagensDaPergunta("Mt 14:21-13")).toEqual([]);
  });

  it("nunca lança, com entradas hostis e grandes, e é rápida", () => {
    const hostis = [
      "\u0000\u0000Mt 14:13",
      "Mt 14:13".repeat(5_000),
      `${"9".repeat(10_000)}:${"9".repeat(10_000)}`,
      "(".repeat(50_000),
      "1:1 ".repeat(50_000),
      "Mt 14:13-".repeat(2_000),
      "💥 Mt 14:13 💥",
      "Mt‮ 14:13",
    ];
    const t0 = Date.now();
    for (const h of hostis) expect(() => passagensDaPergunta(h)).not.toThrow();
    expect(Date.now() - t0).toBeLessThan(2_000);
    // Só o começo do texto é lido: uma Passagem depois do corte não conta, e a de antes do corte conta.
    expect(passagensDaPergunta(`Mt 14:13 ${"x ".repeat(5_000)} Lc 9:10`)).toEqual([
      { inicio: 40_014_013, fim: 40_014_013 },
    ]);
  });
});

type Linha = { paragrafo_id: string; fonte_id: string };

/** Uma porta falsa: cada chamada de `execute` devolve a lista seguinte; guarda o SQL e os parâmetros que o banco veria. */
function portaFalsa(respostas: Linha[][] | Error) {
  const dialeto = new PgDialect();
  const consultas: { texto: string; params: unknown[] }[] = [];
  let i = 0;
  const execute = vi.fn(async (consulta: Parameters<PgDialect["sqlToQuery"]>[0]) => {
    const { sql: texto, params } = dialeto.sqlToQuery(consulta);
    consultas.push({ texto, params });
    if (respostas instanceof Error) throw respostas;
    return { rows: respostas[i++] ?? [] };
  });
  const aberturas = vi.fn();
  const porta = ((fn: (tx: Tx) => Promise<unknown>) => {
    aberturas();
    return fn({ execute } as unknown as Tx);
  }) as DepsDoGrafo["porta"];
  return { porta, aberturas, execute, consultas };
}

const L = (n: number): Linha => ({
  paragrafo_id: `fonte-${n}/secao/1.${n}`,
  fonte_id: `00000000-0000-4000-8000-00000000000${n}`,
});

describe("recuperarPorGrafo: a costura com a função do banco", () => {
  let avisos: unknown[][];
  beforeEach(() => {
    avisos = [];
    vi.spyOn(console, "error").mockImplementation((...a: unknown[]) => {
      avisos.push(a);
    });
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("sem Passagem na pergunta devolve vazio SEM consultar o banco (nem abrir a porta)", async () => {
    const { porta, aberturas, execute } = portaFalsa([[L(1)]]);
    expect(await recuperarPorGrafo("Quem foi João Batista?", { porta })).toEqual([]);
    expect(await recuperarPorGrafo("", { porta })).toEqual([]);
    expect(aberturas).not.toHaveBeenCalled();
    expect(execute).not.toHaveBeenCalled();
  });

  it("limite 0 devolve vazio sem consultar; negativo e não finito se comportam (0 e 20)", async () => {
    const { porta, aberturas, consultas } = portaFalsa([[L(1)], [L(1)]]);
    expect(await recuperarPorGrafo("Mt 14:13", { porta, limite: 0 })).toEqual([]);
    expect(await recuperarPorGrafo("Mt 14:13", { porta, limite: -4 })).toEqual([]);
    expect(aberturas).not.toHaveBeenCalled();
    await recuperarPorGrafo("Mt 14:13", { porta, limite: Number.NaN });
    expect(consultas[0]?.params).toEqual([40_014_013, 40_014_013, 20]);
  });

  it("uma Passagem: devolve candidatos do tipo parágrafo, na ordem do banco, com a Fonte e sem seção nem item", async () => {
    const { porta, consultas } = portaFalsa([[L(1), L(2), L(3)]]);
    const saida = await recuperarPorGrafo("O que significa Mt 14:13-21?", { porta });
    expect(saida).toEqual([
      {
        tipo: "paragrafo",
        fonteId: L(1).fonte_id,
        secaoId: null,
        paragrafoId: L(1).paragrafo_id,
        itemId: null,
      },
      {
        tipo: "paragrafo",
        fonteId: L(2).fonte_id,
        secaoId: null,
        paragrafoId: L(2).paragrafo_id,
        itemId: null,
      },
      {
        tipo: "paragrafo",
        fonteId: L(3).fonte_id,
        secaoId: null,
        paragrafoId: L(3).paragrafo_id,
        itemId: null,
      },
    ]);
    // Uma consulta, só números: a função, as duas chaves e o teto. A pergunta não chega ao banco.
    expect(consultas).toHaveLength(1);
    expect(consultas[0]?.texto).toContain("acervo.recuperar_por_grafo");
    expect(consultas[0]?.params).toEqual([40_014_013, 40_014_021, 20]);
  });

  it("o banco devolve vazio (nenhum Estudo aprovado cobre a Passagem): lista vazia, sem erro", async () => {
    const { porta } = portaFalsa([[]]);
    expect(await recuperarPorGrafo("Mt 14:13-21", { porta })).toEqual([]);
  });

  it("duas Passagens: as listas entram intercaladas, o parágrafo repetido entra uma vez, e o teto vale para o total", async () => {
    const a = [L(1), L(2), L(3)];
    const b = [L(2), L(4), L(5)];
    const { porta, consultas } = portaFalsa([a, b]);
    const saida = await recuperarPorGrafo("Mt 5:1-12 e Lc 6:20-23", { porta });
    expect(saida.map((c) => c.paragrafoId)).toEqual(
      [L(1), L(2), L(4), L(3), L(5)].map((l) => l.paragrafo_id),
    );
    expect(consultas).toHaveLength(2);
    expect(consultas[1]?.params).toEqual([42_006_020, 42_006_023, 20]);
    const { porta: p2 } = portaFalsa([a, b]);
    const cortada = await recuperarPorGrafo("Mt 5:1-12 e Lc 6:20-23", { porta: p2, limite: 3 });
    expect(cortada.map((c) => c.paragrafoId)).toEqual(
      [L(1), L(2), L(4)].map((l) => l.paragrafo_id),
    );
  });

  it("o limite pedido vai ao banco, nunca acima de 20; e o resultado nunca passa de 20 mesmo que o banco devolva mais", async () => {
    expect(LIMITE_MAXIMO).toBe(20);
    const muitas = Array.from({ length: 30 }, (_, i) => ({
      paragrafo_id: `f/s/1.${i}`,
      fonte_id: "00000000-0000-4000-8000-000000000001",
    }));
    const { porta, consultas } = portaFalsa([muitas]);
    const saida = await recuperarPorGrafo("Mt 14:13", { porta, limite: 1_000 });
    expect(consultas[0]?.params).toEqual([40_014_013, 40_014_013, 20]);
    expect(saida).toHaveLength(20);
    const { porta: p2, consultas: c2 } = portaFalsa([muitas]);
    await recuperarPorGrafo("Mt 14:13", { porta: p2, limite: 7.9 });
    expect(c2[0]?.params).toEqual([40_014_013, 40_014_013, 7]);
  });

  it("fabricarRecuperarPorGrafo monta a mesma recuperação sobre a porta dada", async () => {
    const { porta } = portaFalsa([[L(1)]]);
    const recuperar = fabricarRecuperarPorGrafo(porta);
    expect((await recuperar("Mt 14:13-21")).map((c) => c.paragrafoId)).toEqual([L(1).paragrafo_id]);
  });

  it("falha de banco vira ErroDeRecuperacao de texto fixo, sem cause, sem a pergunta; o registro leva só contexto, código e classe", async () => {
    const erro = Object.assign(new Error(`falha com ${CANARIO}`), {
      code: "XX000",
      cause: CANARIO,
    });
    const { porta } = portaFalsa(erro);
    const pergunta = `${CANARIO}: o que significa Mt 14:13-21?`;
    const falhou = await recuperarPorGrafo(pergunta, { porta }).then(
      () => null,
      (e: unknown) => e,
    );
    expect(falhou).toBeInstanceOf(ErroDeRecuperacao);
    const e = falhou as ErroDeRecuperacao;
    expect(e.message).toBe("falha na recuperacao de trechos");
    expect("cause" in e && e.cause !== undefined).toBe(false);
    expect(avisos).toHaveLength(1);
    const linha = String(avisos[0]?.[0]);
    expect(JSON.parse(linha)).toEqual({
      contexto: "assistente-recuperar-grafo",
      codigo: "XX000",
      nome: "Error",
    });
    // O canário não aparece em nenhuma saída: erro, registro, nem o que a porta viu.
    expect(JSON.stringify([e.message, e.stack, linha])).not.toContain(CANARIO);
  });

  it("a pergunta-canário não aparece em nenhuma consulta nem em nenhuma saída, no caminho feliz", async () => {
    const { porta, consultas } = portaFalsa([[L(1)]]);
    const saida = await recuperarPorGrafo(`${CANARIO} explique Mt 14:13-21`, { porta });
    expect(saida).toHaveLength(1);
    expect(JSON.stringify([consultas, saida, avisos])).not.toContain(CANARIO);
  });

  it("uma falha em qualquer das consultas (aqui a segunda) falha a recuperação inteira, sem resultado parcial", async () => {
    const dialeto = new PgDialect();
    let n = 0;
    const execute = vi.fn(async (consulta: Parameters<PgDialect["sqlToQuery"]>[0]) => {
      dialeto.sqlToQuery(consulta);
      if (++n === 2) throw new Error("segunda consulta caiu");
      return { rows: [L(1)] };
    });
    const porta = ((fn: (tx: Tx) => Promise<unknown>) =>
      fn({ execute } as unknown as Tx)) as DepsDoGrafo["porta"];
    await expect(recuperarPorGrafo("Mt 5:1-12 e Lc 6:20-23", { porta })).rejects.toBeInstanceOf(
      ErroDeRecuperacao,
    );
  });
});
