// Teste do dicionario palavra-lema (plano 03-24, MAPA-03, D-12): lexemas pelo Postgres (consulta injetada),
// cobertura com versiculos ausentes do grego fora do denominador, validacao com os motivos de reprovacao e
// amostra de precisao para a auditoria do plano 25. Todo grego entra por escapes \uXXXX (arquivo todo ASCII,
// padrao da fase desde o 03-11); a familia "amor" da fixture tem agape, agapao e phileo, e os rotulos
// transliterados saem da MESMA funcao `transliterar` do plano 12. Nada aqui chama banco.

import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import YAML from "yaml";
import {
  amostraDePrecisao,
  type ContextoDeValidacao,
  cobertura,
  lerDicionario,
  lexemasDe,
  type MotivoDeReprovacao,
  ROTULO_DICIONARIO,
  resolverLema,
  validarDicionario,
} from "../../../scripts/mapa/dicionario";
import { transliterar } from "../../../src/modules/mapa/transliteracao";

const AGAPE = "\u1f00\u03b3\u03ac\u03c0\u03b7";
const AGAPAO = "\u1f00\u03b3\u03b1\u03c0\u03ac\u03c9";
const PHILEO = "\u03c6\u03b9\u03bb\u03ad\u03c9";
const LOGOS = "\u03bb\u03cc\u03b3\u03bf\u03c2";
const RHEMA = "\u1fe5\u1fc6\u03bc\u03b1";
const AGAPE_OXIA = "\u1f00\u03b3\u1f71\u03c0\u03b7"; // a oxia U+1F71 no lugar do tonos U+03AC: fora de NFC
const INEXISTENTE = "\u03b6\u03b6\u03b6\u03b6";

const TODOS = [AGAPE, AGAPAO, PHILEO, LOGOS, RHEMA];

function contextoBase(): ContextoDeValidacao {
  return {
    lemas: new Set(TODOS),
    transliteracao: new Map(TODOS.map((lema) => [lema, transliterar(lema)])),
  };
}

type FamiliaDeTeste = {
  id: string;
  lexemas: string[];
  lemas: { lema: string; glosa: string }[];
  cobertura: number;
  n_versiculos: number;
  ausentes_do_grego: number;
};

function familiaAmor(): FamiliaDeTeste {
  return {
    id: "amor",
    lexemas: ["ama", "amad", "amar", "amor"],
    lemas: [
      { lema: AGAPE, glosa: "amor" },
      { lema: AGAPAO, glosa: "amar" },
      { lema: PHILEO, glosa: "querer bem" },
    ],
    cobertura: 0.96,
    n_versiculos: 120,
    ausentes_do_grego: 0,
  };
}

function familiaPalavra(): FamiliaDeTeste {
  return {
    id: "palavra",
    lexemas: ["palavr"],
    lemas: [
      { lema: LOGOS, glosa: "palavra" },
      { lema: RHEMA, glosa: "dito" },
    ],
    cobertura: 0.93,
    n_versiculos: 80,
    ausentes_do_grego: 1,
  };
}

function dicionario(parcial: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    rotulo: ROTULO_DICIONARIO,
    familias: [familiaAmor(), familiaPalavra()],
    descartadas: [
      {
        id: "mundo",
        lexemas: ["mund"],
        cobertura: 0.61,
        n_versiculos: 40,
        motivo: "sem distincao grega para esta palavra",
      },
    ],
    ...parcial,
  };
}

function texto(d: Record<string, unknown>): string {
  return YAML.stringify(d);
}

function motivos(d: Record<string, unknown>, contexto = contextoBase()): MotivoDeReprovacao[] {
  return validarDicionario(texto(d), contexto).map((r) => r.motivo);
}

describe("lexemasDe", () => {
  const TABELA: Record<string, string[]> = {
    amor: ["amor"],
    Amor: ["amor"],
    Amôr: ["amor"],
    amores: ["amor"],
    amar: ["amar"],
    amado: ["amad"],
    de: [],
  };
  const consulta = async (forma: string): Promise<string[]> => TABELA[forma] ?? [];

  it("junta os lexemas distintos, em ordem, e as formas que colapsam viram um so", async () => {
    expect(await lexemasDe(["Amor", "Amôr", "amores", "amar", "amado"], consulta)).toEqual([
      "amad",
      "amar",
      "amor",
    ]);
  });

  it("palavra vazia de sentido (stopword) nao contribui e lista vazia devolve vazio", async () => {
    expect(await lexemasDe(["de"], consulta)).toEqual([]);
    expect(await lexemasDe([], consulta)).toEqual([]);
  });

  it("chama a consulta uma vez por forma distinta, com a forma como veio", async () => {
    const vistas: string[] = [];
    await lexemasDe(["amor", "amor", "amar"], async (forma) => {
      vistas.push(forma);
      return [forma];
    });
    expect(vistas).toEqual(["amor", "amar"]);
  });
});

describe("cobertura", () => {
  const pares: [number, string][] = [
    [1, AGAPE],
    [1, LOGOS],
    [2, AGAPAO],
    [3, PHILEO],
    [4, LOGOS],
    [5, AGAPE],
    [6, RHEMA],
  ];

  it("achados com algum lema candidato sobre os achados que tem grego; ausentes ficam fora e sao contados", () => {
    const r = cobertura({
      versiculosAchados: [1, 2, 3, 4, 5, 9],
      paresVersiculoLema: pares,
      lemasCandidatos: [AGAPE, AGAPAO, PHILEO],
      ausentes: [9],
    });
    // 9 e ausente do grego: sai do denominador. Dos 5 com grego, 1, 2, 3 e 5 tem candidato; 4 (so logos) nao.
    expect(r.achados).toBe(6);
    expect(r.ausentes).toBe(1);
    expect(r.comGrego).toBe(5);
    expect(r.cobertos).toBe(4);
    expect(r.cobertura).toBeCloseTo(0.8, 10);
    expect(r.descobertos).toEqual([4]);
    expect(r.ausentesAchados).toEqual([9]);
  });

  it("versiculo repetido na entrada conta uma vez e candidato duplicado nao muda nada", () => {
    const r = cobertura({
      versiculosAchados: [1, 1, 2, 2],
      paresVersiculoLema: pares,
      lemasCandidatos: [AGAPE, AGAPE, AGAPAO],
      ausentes: [],
    });
    expect(r.achados).toBe(2);
    expect(r.cobertura).toBe(1);
  });

  it("sem versiculo com grego a cobertura e zero (nunca 1 por falta de denominador)", () => {
    const r = cobertura({
      versiculosAchados: [9],
      paresVersiculoLema: pares,
      lemasCandidatos: [AGAPE],
      ausentes: [9],
    });
    expect(r.comGrego).toBe(0);
    expect(r.cobertura).toBe(0);
    expect(
      cobertura({
        versiculosAchados: [],
        paresVersiculoLema: pares,
        lemasCandidatos: [AGAPE],
        ausentes: [],
      }).cobertura,
    ).toBe(0);
  });
});

describe("validarDicionario", () => {
  it("o dicionario de fixture e aprovado (controle positivo)", () => {
    expect(validarDicionario(texto(dicionario()), contextoBase())).toEqual([]);
  });

  it("1. familia com cobertura menor que 0,90 reprova; 0,90 exato passa", () => {
    const d = dicionario();
    (d.familias as FamiliaDeTeste[])[0]!.cobertura = 0.8999;
    expect(motivos(d)).toContain("cobertura-abaixo-do-piso");
    (d.familias as FamiliaDeTeste[])[0]!.cobertura = 0.9;
    expect(motivos(d)).toEqual([]);
  });

  it("2. lema fora de NFC reprova", () => {
    const contexto = contextoBase();
    contexto.lemas = new Set([...contexto.lemas, AGAPE_OXIA]);
    contexto.transliteracao = new Map(contexto.transliteracao).set(AGAPE_OXIA, "agapex");
    const d = dicionario();
    (d.familias as FamiliaDeTeste[])[0]!.lemas[0] = { lema: AGAPE_OXIA, glosa: "amor" };
    expect(motivos(d, contexto)).toContain("lema-fora-de-nfc");
  });

  it("3. lema que nao existe em lemas.tsv reprova", () => {
    const d = dicionario();
    (d.familias as FamiliaDeTeste[])[0]!.lemas[2] = { lema: INEXISTENTE, glosa: "querer bem" };
    expect(motivos(d)).toContain("lema-inexistente");
  });

  it("4. mesma glosa em portugues para dois lemas da mesma familia reprova (caixa e espaco nao disfarcam)", () => {
    const d = dicionario();
    (d.familias as FamiliaDeTeste[])[0]!.lemas[1] = { lema: AGAPAO, glosa: "  Amor " };
    expect(motivos(d)).toContain("glosa-repetida-na-familia");
  });

  it("4b. glosa em portugues com data, era ou ano por extenso reprova (MAPA-11); duracao e contagem passam", () => {
    for (const glosa of [
      "nascimento no ano vinte e nove",
      "batismo em vinte e nove",
      "no ano um",
    ]) {
      const d = dicionario();
      (d.familias as FamiliaDeTeste[])[0]!.lemas[1] = { lema: AGAPAO, glosa };
      expect(motivos(d), glosa).toContain("formato");
    }
    const bom = dicionario();
    (bom.familias as FamiliaDeTeste[])[0]!.lemas[1] = {
      lema: AGAPAO,
      glosa: "demorar vinte e cinco dias",
    };
    expect(motivos(bom)).toEqual([]);
  });

  it("5. o mesmo lema com glosas diferentes em familias diferentes reprova; a mesma glosa passa", () => {
    const d = dicionario();
    const familias = d.familias as FamiliaDeTeste[];
    familias.push({
      id: "estima",
      lexemas: ["estim"],
      lemas: [{ lema: AGAPE, glosa: "estima" }],
      cobertura: 0.95,
      n_versiculos: 10,
      ausentes_do_grego: 0,
    });
    expect(motivos(d)).toContain("glosa-conflitante");
    familias[2]!.lemas[0] = { lema: AGAPE, glosa: "amor" };
    expect(motivos(d)).toEqual([]);
  });

  it("6. duas transliteracoes iguais dentro de uma familia reprovam (colisao do plano 12)", () => {
    const contexto = contextoBase();
    contexto.transliteracao = new Map(contexto.transliteracao).set(RHEMA, "logos");
    expect(motivos(dicionario(), contexto)).toContain("colisao-de-transliteracao");
    // a colisao so importa DENTRO da familia: logos e rhema em familias separadas passam
    const d = dicionario();
    const familias = d.familias as FamiliaDeTeste[];
    familias[1] = { ...familiaPalavra(), lemas: [{ lema: LOGOS, glosa: "palavra" }] };
    familias.push({
      id: "dito",
      lexemas: ["dit"],
      lemas: [{ lema: RHEMA, glosa: "dito" }],
      cobertura: 0.95,
      n_versiculos: 5,
      ausentes_do_grego: 0,
    });
    expect(motivos(d, contexto)).toEqual([]);
  });

  it("7. lexema repetido em duas familias reprova, tambem contra uma descartada", () => {
    const d = dicionario();
    (d.familias as FamiliaDeTeste[])[1]!.lexemas = ["palavr", "amor"];
    expect(motivos(d)).toContain("lexema-repetido");
    const e = dicionario();
    (e.descartadas as { lexemas: string[] }[])[0]!.lexemas = ["mund", "palavr"];
    expect(motivos(e)).toContain("lexema-repetido");
  });

  it("o rotulo fixo e obrigatorio e a palavra 'verificad...' nunca aparece (nada e marcado como revisado por pessoa)", () => {
    expect(motivos(dicionario({ rotulo: "Associacao verificada" }))).toContain("rotulo");
    const d = dicionario();
    (d.familias as FamiliaDeTeste[])[0]!.lemas[2] = { lema: PHILEO, glosa: "Verificado" };
    expect(motivos(d)).toContain("marcado-como-verificado");
  });

  it("formato: id, lexema e cobertura invalidos, grego na glosa e familia sem lema reprovam; YAML quebrado tambem", () => {
    const d = dicionario();
    const familias = d.familias as FamiliaDeTeste[];
    familias[0]!.id = "Amor!";
    familias[1]!.lexemas = ["Palavra"];
    expect(motivos(d)).toContain("formato");
    const e = dicionario();
    (e.familias as FamiliaDeTeste[])[0]!.lemas[0] = { lema: AGAPE, glosa: "amor \u03b1" };
    expect(motivos(e)).toContain("formato");
    const f = dicionario();
    (f.familias as FamiliaDeTeste[])[0]!.lemas = [];
    expect(motivos(f)).toContain("formato");
    const g = dicionario();
    (g.familias as FamiliaDeTeste[])[0]!.cobertura = 1.2;
    expect(motivos(g)).toContain("formato");
    expect(validarDicionario("familias: [", contextoBase())[0]?.motivo).toBe("formato");
  });

  it("id repetido entre familias reprova e o limite de 256 KiB tambem", () => {
    const d = dicionario();
    (d.familias as FamiliaDeTeste[])[1]!.id = "amor";
    expect(motivos(d)).toContain("id-repetido");
    const grande = `${texto(dicionario())}# ${"x".repeat(256 * 1024)}\n`;
    expect(validarDicionario(grande, contextoBase()).map((r) => r.motivo)).toContain("tamanho");
  });

  it("a mensagem de reprovacao nunca carrega texto grego", () => {
    const d = dicionario();
    (d.familias as FamiliaDeTeste[])[0]!.lemas[2] = { lema: INEXISTENTE, glosa: "querer bem" };
    (d.familias as FamiliaDeTeste[])[0]!.cobertura = 0.5;
    const mensagens = validarDicionario(texto(d), contextoBase())
      .map((r) => r.mensagem)
      .join("\n");
    expect(mensagens.length).toBeGreaterThan(0);
    expect(/[\u0370-\u03ff\u1f00-\u1fff]/.test(mensagens)).toBe(false);
  });
});

describe("lerDicionario e resolverLema", () => {
  it("lerDicionario devolve as familias tipadas e reprova o que nao tem o formato", () => {
    const lido = lerDicionario(texto(dicionario()));
    expect(lido.familias.map((f) => f.id)).toEqual(["amor", "palavra"]);
    expect(lido.descartadas[0]?.motivo).toContain("sem distincao grega");
    expect(() => lerDicionario("familias: nada")).toThrow();
  });

  it("resolverLema acha o lema pela transliteracao e recusa a ambiguidade e o desconhecido", () => {
    const referencia = [
      `${AGAPE}\tagape`,
      `${PHILEO}\tphileo`,
      "\u1f04\u03c1\u03b1\tara",
      "\u1f06\u03c1\u03b1\tara",
    ];
    expect(resolverLema("agape", referencia)).toBe(AGAPE);
    expect(resolverLema("ara#2", referencia)).toBe("\u1f06\u03c1\u03b1");
    expect(() => resolverLema("ara", referencia)).toThrow(/ambigu/);
    expect(() => resolverLema("nada", referencia)).toThrow(/desconhecid/);
  });
});

describe("amostraDePrecisao", () => {
  const versiculosAmor = Array.from({ length: 30 }, (_, i) => ({
    versiculo: 43003016 + i,
    lemas: i % 10 === 0 ? [PHILEO] : i % 2 === 0 ? [AGAPAO] : [AGAPE],
  }));
  const familias = [
    { id: "amor", versiculos: versiculosAmor },
    {
      id: "palavra",
      versiculos: [
        { versiculo: 43001001, lemas: [LOGOS] },
        { versiculo: 43001014, lemas: [LOGOS] },
        { versiculo: 43001015, lemas: [] }, // sem candidato: nunca entra na amostra
      ],
    },
  ];

  it("5 versiculos por familia, ou todos quando ha menos, cada um com candidato presente e em ordem", () => {
    const amostra = amostraDePrecisao(familias, 5, 7);
    const amor = amostra.filter((a) => a.familia === "amor");
    const palavra = amostra.filter((a) => a.familia === "palavra");
    expect(amor).toHaveLength(5);
    expect(palavra.map((a) => a.versiculo)).toEqual([43001001, 43001014]);
    expect(amostra.every((a) => a.lemas.length > 0)).toBe(true);
    expect(new Set(amor.map((a) => a.versiculo)).size).toBe(5);
    expect(amor.map((a) => a.versiculo)).toEqual(
      [...amor.map((a) => a.versiculo)].sort((a, b) => a - b),
    );
  });

  it("e determinista pela semente, muda com outra semente e o padrao de n e 5", () => {
    expect(amostraDePrecisao(familias, 5, 7)).toEqual(amostraDePrecisao(familias, 5, 7));
    expect(amostraDePrecisao(familias, 5, 7)).not.toEqual(amostraDePrecisao(familias, 5, 8));
    expect(
      amostraDePrecisao(familias, undefined, 7).filter((a) => a.familia === "amor"),
    ).toHaveLength(5);
  });

  it("a amostra de uma familia traz cada lema candidato que aparece nos achados antes de repetir um", () => {
    for (const semente of [1, 2, 3, 4, 5, 6, 7, 8]) {
      const amor = amostraDePrecisao(familias, 5, semente).filter((a) => a.familia === "amor");
      const vistos = new Set(amor.flatMap((a) => a.lemas));
      expect(vistos.has(PHILEO) && vistos.has(AGAPE) && vistos.has(AGAPAO)).toBe(true);
    }
  });

  it("n invalido reprova", () => {
    expect(() => amostraDePrecisao(familias, 0, 1)).toThrow();
  });
});

describe("o dicionario gravado (plano 03-24, tarefa 2)", () => {
  const RAIZ = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
  const CAMINHO = path.join(RAIZ, "data", "mapa-ia", "dicionario-pt-lema.yaml");
  const existe = existsSync(CAMINHO);

  it.skipIf(!existe)(
    "passa na validacao completa contra lemas.tsv e a referencia de transliteracao",
    () => {
      const lemas = new Set(
        readFileSync(path.join(RAIZ, "data", "mapa-derivados", "macula", "lemas.tsv"), "utf8")
          .split("\n")
          .filter((l) => l.length > 0)
          .map((l) => l.split("\t")[0] ?? ""),
      );
      const transliteracao = new Map(
        readFileSync(path.join(RAIZ, "data", "mapa-ia", "transliteracao-referencia.tsv"), "utf8")
          .split("\n")
          .filter((l) => l.length > 0)
          .map((l) => l.split("\t") as [string, string]),
      );
      const conteudo = readFileSync(CAMINHO, "utf8");
      expect(validarDicionario(conteudo, { lemas, transliteracao })).toEqual([]);
      const lido = lerDicionario(conteudo);
      expect(lido.familias.length).toBeGreaterThan(0);
      for (const f of lido.familias) expect(f.cobertura).toBeGreaterThanOrEqual(0.9);
    },
  );

  it.skipIf(!existe)(
    "cabe em 256 KiB, nao diz 'verificad' em lugar nenhum e a familia amor separa agape e agapao de phileo",
    () => {
      expect(statSync(CAMINHO).size).toBeLessThanOrEqual(256 * 1024);
      const conteudo = readFileSync(CAMINHO, "utf8");
      expect(/verificad/i.test(conteudo)).toBe(false);
      expect(conteudo).toContain("Associação inferida por IA, não revisada por pessoa");
      const amor = lerDicionario(conteudo).familias.find((f) => f.id === "amor");
      expect(amor).toBeDefined();
      const rotulos = (amor?.lemas ?? []).map((l) => transliterar(l.lema));
      expect(rotulos).toEqual(expect.arrayContaining(["agape", "agapao", "phileo"]));
    },
  );
});
