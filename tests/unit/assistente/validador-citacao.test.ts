import { describe, expect, it } from "vitest";
import {
  type AfirmacaoDoModelo,
  type Limiar,
  normalizar,
  type Trecho,
  validar,
} from "@/modules/assistente/validador-citacao";

// Os limiares iniciais são FIXADOS aqui (D-25): mudar um valor exige mudar este teste e passar pela revisão.
const LIMIAR_INICIAL: Limiar = { cobertura: 0.75, minTokensCitados: 5, minTermos: 3 };

const trecho = (
  n: number,
  texto: string,
  idioma = "pt",
  apoioPt: string | null = null,
): Trecho => ({
  n,
  paragrafoId: `p-${n}`,
  idioma,
  texto,
  apoioPt,
});
const mapa = (...ts: Trecho[]) => new Map(ts.map((t) => [t.n, t] as const));
const afirma = (texto: string, marcadores: number[], citado: string[] = []): AfirmacaoDoModelo => ({
  texto,
  marcadores,
  citado,
});

const PARAGRAFO =
  "Pôncio Pilatos governou a Judeia durante o reinado de Tibério e mandou crucificar Jesus em Jerusalém.";

describe("normalizar", () => {
  it("tira caixa, pontuação e espaço repetido, mas NÃO o acento (avó e avô são pessoas diferentes)", () => {
    expect(normalizar("  Pôncio   PILATOS,  governou… ")).toBe("pôncio pilatos governou");
  });
  it("o acento distingue palavras", () => {
    expect(normalizar("avó")).not.toBe(normalizar("avô"));
    expect(normalizar("avó")).toBe("avó");
  });
  it("forma decomposta e composta do mesmo acento são iguais", () => {
    expect(normalizar("avo\u0301")).toBe(normalizar("avó"));
  });
  it("sinal, expoente e fração não se perdem", () => {
    expect(normalizar("-10")).not.toBe(normalizar("10"));
    expect(normalizar("10³")).not.toBe(normalizar("103"));
    expect(normalizar("½")).not.toBe(normalizar("1 2"));
  });
  it("ordinal e letra sobrescrita não viram letra comum (nº não é no)", () => {
    expect(normalizar("nº 5")).not.toBe(normalizar("no 5"));
    expect(normalizar("1ª")).not.toBe(normalizar("1a"));
    expect(normalizar("xⁿ")).not.toBe(normalizar("xn"));
  });
  it("sem compatibilidade: letra encerrada, ligadura e letra larga não viram letra comum", () => {
    expect(normalizar("ﬁnal")).not.toBe(normalizar("final"));
    expect(normalizar("\uFF21\uFF22")).not.toBe(normalizar("AB"));
    expect(normalizar("\u24B6")).not.toBe(normalizar("A"));
  });
});

describe("validar: as três primeiras verificações", () => {
  const rec = mapa(trecho(1, PARAGRAFO));

  it("afirmação correta com marcador existente e citação literal é aceita", () => {
    const v = validar(
      afirma(
        "Pôncio Pilatos governou a Judeia durante o reinado de Tibério e mandou crucificar Jesus em Jerusalém [1]",
        [1],
        ["governou a Judeia durante o reinado de Tibério"],
      ),
      rec,
      LIMIAR_INICIAL,
    );
    expect(v).toEqual({ aceita: true, trechosUsados: [1] });
  });

  it("sem marcador: recusa `sem_marcador`", () => {
    expect(
      validar(afirma("Pilatos governou a Judeia no reinado de Tibério", []), rec, LIMIAR_INICIAL),
    ).toEqual({ aceita: false, motivo: "sem_marcador" });
  });

  it("marcador forjado (não existe em recuperados): `marcador_inexistente`", () => {
    expect(validar(afirma("Pilatos governou a Judeia [7]", [7]), rec, LIMIAR_INICIAL)).toEqual({
      aceita: false,
      motivo: "marcador_inexistente",
    });
  });

  it("marcador escrito só no texto, fora da lista, também precisa existir", () => {
    expect(
      validar(
        afirma("Pilatos governou a Judeia [1] e Herodes também [9]", [1]),
        rec,
        LIMIAR_INICIAL,
      ),
    ).toEqual({ aceita: false, motivo: "marcador_inexistente" });
  });

  it("citação adulterada em uma palavra: `citacao_forjada`", () => {
    expect(
      validar(
        afirma(
          "Pilatos governou a Judeia [1]",
          [1],
          ["governou a Judeia durante o reinado de Herodes"],
        ),
        rec,
        LIMIAR_INICIAL,
      ),
    ).toEqual({ aceita: false, motivo: "citacao_forjada" });
  });

  it("citação entre «» escrita no próprio texto também é conferida", () => {
    expect(validar(afirma("Pilatos «governou a Samaria» [1]", [1]), rec, LIMIAR_INICIAL)).toEqual({
      aceita: false,
      motivo: "citacao_forjada",
    });
  });

  it("citação vazia ou só de pontuação não vale", () => {
    for (const c of ["", "   ", "…!?"]) {
      expect(
        validar(afirma("Pilatos governou a Judeia [1]", [1], [c]), rec, LIMIAR_INICIAL),
      ).toEqual({ aceita: false, motivo: "citacao_forjada" });
    }
  });

  it("citação que é pedaço de palavra não vale (fronteira de palavra)", () => {
    expect(
      validar(
        afirma("Pilatos governou a Judeia [1]", [1], ["ilatos governou"]),
        rec,
        LIMIAR_INICIAL,
      ),
    ).toEqual({ aceita: false, motivo: "citacao_forjada" });
  });

  it("a citação tem de estar num dos parágrafos CITADOS, não em outro recuperado", () => {
    const dois = mapa(
      trecho(1, PARAGRAFO),
      trecho(2, "Josefo escreveu sobre Tiago, irmão de Jesus, em Jerusalém."),
    );
    expect(
      validar(
        afirma("Pilatos governou a Judeia [1]", [1], ["Josefo escreveu sobre Tiago"]),
        dois,
        LIMIAR_INICIAL,
      ),
    ).toEqual({ aceita: false, motivo: "citacao_forjada" });
  });

  it("a ordem manda: sem marcador vence marcador inexistente e citação forjada", () => {
    expect(validar(afirma("texto qualquer", [], ["nada"]), rec, LIMIAR_INICIAL)).toEqual({
      aceita: false,
      motivo: "sem_marcador",
    });
    expect(validar(afirma("texto [5]", [5], ["nada"]), rec, LIMIAR_INICIAL)).toEqual({
      aceita: false,
      motivo: "marcador_inexistente",
    });
  });

  it("trecho cujo `n` não confere com a chave do mapa é tratado como inexistente", () => {
    const torto = new Map([[1, trecho(2, PARAGRAFO)]]);
    expect(validar(afirma("Pilatos governou a Judeia [1]", [1]), torto, LIMIAR_INICIAL)).toEqual({
      aceita: false,
      motivo: "marcador_inexistente",
    });
  });

  it("é pura: mesma entrada, mesma saída, e não altera a entrada", () => {
    const a = afirma(
      "Pôncio Pilatos governou a Judeia durante o reinado de Tibério e mandou crucificar Jesus em Jerusalém [1]",
      [1],
      ["governou a Judeia"],
    );
    const copia = JSON.stringify(a);
    const r1 = validar(a, rec, LIMIAR_INICIAL);
    const r2 = validar(a, rec, LIMIAR_INICIAL);
    expect(r1).toEqual(r2);
    expect(JSON.stringify(a)).toBe(copia);
    expect(rec.size).toBe(1);
  });
});

describe("validar: entrada hostil nunca lança, devolve recusa", () => {
  const rec = mapa(trecho(1, PARAGRAFO));
  const recusa = (v: unknown) => {
    expect(v).toMatchObject({ aceita: false });
  };

  it("marcadores absurdos", () => {
    for (const m of [
      [999999999999],
      [Number.NaN],
      [Number.POSITIVE_INFINITY],
      [-1],
      [0],
      [1.5],
      [Number.MAX_SAFE_INTEGER + 2],
    ]) {
      recusa(validar(afirma("Pilatos governou a Judeia", m), rec, LIMIAR_INICIAL));
    }
    recusa(validar(afirma("Pilatos [99999999999999999999999999]", []), rec, LIMIAR_INICIAL));
  });

  it("texto enorme e caracteres de controle", () => {
    recusa(validar(afirma("a".repeat(5_000_000), [1]), rec, LIMIAR_INICIAL));
    recusa(validar(afirma("Pilatos\u0000‮ governou​ [1]", [1], ["\u0000"]), rec, LIMIAR_INICIAL));
    recusa(validar(afirma("Pilatos [1]", [1], ["x".repeat(5_000_000)]), rec, LIMIAR_INICIAL));
    recusa(validar(afirma("[1]".repeat(100_000), [1]), rec, LIMIAR_INICIAL));
  });

  it("formas inesperadas (campos ausentes, tipos trocados, mapa quebrado)", () => {
    recusa(validar(null as unknown as AfirmacaoDoModelo, rec, LIMIAR_INICIAL));
    recusa(validar({} as unknown as AfirmacaoDoModelo, rec, LIMIAR_INICIAL));
    recusa(
      validar(
        { texto: 5, marcadores: "1", citado: null } as unknown as AfirmacaoDoModelo,
        rec,
        LIMIAR_INICIAL,
      ),
    );
    recusa(
      validar(afirma("Pilatos [1]", [1]), null as unknown as Map<number, Trecho>, LIMIAR_INICIAL),
    );
    recusa(
      validar(
        afirma("Pilatos [1]", [1]),
        new Map([[1, null as unknown as Trecho]]),
        LIMIAR_INICIAL,
      ),
    );
    recusa(
      validar(
        afirma("Pilatos [1]", [1]),
        new Map([[1, { ...trecho(1, PARAGRAFO), texto: 3 as unknown as string }]]),
        LIMIAR_INICIAL,
      ),
    );
  });

  it("limiar quebrado recusa em vez de aceitar", () => {
    for (const l of [
      { cobertura: Number.NaN, minTokensCitados: 5, minTermos: 3 },
      { cobertura: 0.75, minTokensCitados: Number.NaN, minTermos: 3 },
      { cobertura: -1, minTokensCitados: 5, minTermos: 3 },
      { cobertura: 2, minTokensCitados: 5, minTermos: 3 },
    ]) {
      recusa(
        validar(
          afirma(
            "Pôncio Pilatos governou a Judeia durante o reinado de Tibério e mandou crucificar Jesus em Jerusalém [1]",
            [1],
          ),
          rec,
          l,
        ),
      );
    }
    recusa(validar(afirma("Pilatos [1]", [1]), rec, undefined as unknown as Limiar));
  });
});

// O custo é medido em TRABALHO, não em relógio: tempo de CPU da própria thread (`threadCpuUsage`), que não conta o
// tempo em que o processo esperou a vez numa máquina carregada. O limite de 5 s é o mesmo de antes; o que mudou é o
// que se mede (relógio de parede reprovava este teste só porque outras sessões ocupavam a CPU).
function cpuDaThreadMs(): number {
  const uso = process.threadCpuUsage();
  return (uso.user + uso.system) / 1000;
}

describe("validar: custo limitado com entrada grande", () => {
  it("32 marcadores, 32 citações válidas e parágrafos de 200 mil caracteres terminam em poucos segundos de CPU e recusam (a sentença é o parágrafo inteiro)", () => {
    const frase = "Pilatos governou a Judeia durante o reinado de Tibério";
    const grande = `${frase}. `.repeat(3500);
    const trechos = Array.from({ length: 32 }, (_, i) => trecho(i + 1, grande));
    const rec = mapa(...trechos);
    const marcadores = trechos.map((x) => x.n);
    const citado = Array.from({ length: 32 }, () => "governou a Judeia durante o reinado");
    const t0 = cpuDaThreadMs();
    const v = validar(
      afirma(`${frase} ${marcadores.map((n) => `[${n}]`).join("")}`, marcadores, citado),
      rec,
      LIMIAR_INICIAL,
    );
    const gasto = cpuDaThreadMs() - t0;
    expect(v).toMatchObject({ aceita: false });
    expect(gasto).toBeLessThan(5000);
    // Controle positivo do instrumento: o contador de CPU enxerga trabalho (não é um zero constante).
    expect(gasto).toBeGreaterThan(0);
  });
});
