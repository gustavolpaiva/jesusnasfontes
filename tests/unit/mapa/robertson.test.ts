// Teste do conferidor da tabela de seções da Harmonia de Robertson (plano 03-13, MAPA-04, FUND-03,
// D-13/D-13b). A fixture traz cinco LINHAS do Outline no formato real do OCR fixado (uma com ruído de
// OCR: "Markl: 1" é "Mark 1: 1" com o "1:" fundido em "l:"). O conferidor aprova as linhas boas
// (quatro evangelhos; capítulo inteiro) e reprova a sobreposição no mesmo evangelho (Lucas 2:1-2 da
// linha com ruído contra Lucas 2:1-7 — o mesmo caso real do §20 do Outline, cujo "Luke 2" do OCR
// colide com o §10) e a chave inexistente (Marcos 16:99 não está nos 3.779 do inventário web-falas.tsv).

import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  type Conferencia,
  conferirSecoes,
  interpretarRefs,
  interpretarYaml,
  lerInventarioTsv,
  type Secao,
} from "../../../scripts/mapa/conferir-robertson";

const RAIZ = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const FIXTURE = readFileSync(
  path.join(RAIZ, "tests", "fixtures", "mapa", "robertson-amostra.txt"),
  "utf8",
);
const LINHAS = FIXTURE.split("\n")
  .map((l) => l.trim())
  .filter((l) => l.length > 0);
const INVENTARIO = lerInventarioTsv(path.join(RAIZ, "data", "mapa-derivados", "web-falas.tsv"));

/** Seção sintética a partir de uma linha de referências do Outline (id e títulos quaisquer). */
const secao = (n: number, linha: string): Secao => ({
  id: `rob-${String(n).padStart(3, "0")}`,
  ordem: n,
  titulo_en: `Title ${n}`,
  titulo_pt: `Título ${n}`,
  refs: interpretarRefs(linha),
});

describe("interpretarRefs (gramática das linhas do Outline)", () => {
  it("linha 1 (§72): quatro evangelhos com intervalos por versículo", () => {
    expect(interpretarRefs(LINHAS[0] as string)).toEqual({
      mc: [{ inicio: 41006030, fim: 41006044 }],
      mt: [{ inicio: 40014013, fim: 40014021 }],
      lc: [{ inicio: 42009010, fim: 42009017 }],
      jo: [{ inicio: 43006001, fim: 43006014 }],
    });
  });

  it('linha 2 (§108): capítulo inteiro ("Luke 12.") vira 12:1 a 12:59', () => {
    expect(interpretarRefs(LINHAS[1] as string)).toEqual({
      lc: [{ inicio: 42012001, fim: 42012059 }],
    });
  });

  it('linha 3 (§20): ruído de OCR "Markl: 1" normaliza para Marcos 1:1', () => {
    expect(interpretarRefs(LINHAS[2] as string)).toEqual({
      mc: [{ inicio: 41001001, fim: 41001001 }],
      lc: [{ inicio: 42002001, fim: 42002002 }],
    });
  });

  it("linha 5: parseia (a chave inválida é reprovada pela CONFERÊNCIA, não pela gramática)", () => {
    expect(interpretarRefs(LINHAS[4] as string)).toEqual({
      mc: [{ inicio: 41016009, fim: 41016099 }],
    });
  });

  it("livro fora dos evangelhos é pulado (1 Cor., Acts) e não deixa livro corrente", () => {
    // §184: o "1 Cor." (§148, §158, §177, §181) e o "Acts" (§158, §183, §184) existem de verdade no
    // Outline; só os evangelhos entram nas refs.
    expect(interpretarRefs("Mark  16:  19-20;  Luke  24:  50-53;  Acts  1:  9-12.")).toEqual({
      mc: [{ inicio: 41016019, fim: 41016020 }],
      lc: [{ inicio: 42024050, fim: 42024053 }],
    });
    expect(interpretarRefs("Luke  24:  33-35;  1  Cor.  15:5.")).toEqual({
      lc: [{ inicio: 42024033, fim: 42024035 }],
    });
  });

  it("referência sem livro depois de livro fora dos evangelhos reprova", () => {
    expect(() => interpretarRefs("1  Cor.  15:  6;  9-11.")).toThrow(/sem livro/);
  });

  it("forma com vírgula: versículos soltos e capítulo novo na mesma lista (§117, §65, §128b)", () => {
    expect(interpretarRefs("Luke  16:  1,  17:  10.")).toEqual({
      lc: [
        { inicio: 42016001, fim: 42016001 },
        { inicio: 42017010, fim: 42017010 },
      ],
    });
    expect(interpretarRefs("Mark  4:  35-41;   Matt.  8:  18,  23-27;   Luke  8:  22-25.")).toEqual(
      {
        mc: [{ inicio: 41004035, fim: 41004041 }],
        mt: [
          { inicio: 40008018, fim: 40008018 },
          { inicio: 40008023, fim: 40008027 },
        ],
        lc: [{ inicio: 42008022, fim: 42008025 }],
      },
    );
  });

  it("intervalo que atravessa capítulo (§79, §84, §124) e continuação sem livro (§128a, §34)", () => {
    expect(interpretarRefs("Mark  7:  31-8:  9;  Matt.  15:  29-38.")).toEqual({
      mc: [{ inicio: 41007031, fim: 41008009 }],
      mt: [{ inicio: 40015029, fim: 40015038 }],
    });
    expect(interpretarRefs("Mark  8:  38-9:  1;  Matt.  16:  27-28;  Luke  9:  26-27.")).toEqual({
      mc: [{ inicio: 41008038, fim: 41009001 }],
      mt: [{ inicio: 40016027, fim: 40016028 }],
      lc: [{ inicio: 42009026, fim: 42009027 }],
    });
    // §34: "4: 14" continua Lucas; §128a: "9-11" continua o capítulo 12 de João
    expect(interpretarRefs("Luke  3:  19-20;  4:  14;  John  4:  1-4.")).toEqual({
      lc: [
        { inicio: 42003019, fim: 42003020 },
        { inicio: 42004014, fim: 42004014 },
      ],
      jo: [{ inicio: 43004001, fim: 43004004 }],
    });
    expect(interpretarRefs("John  11:55-12:  1;  9-11.")).toEqual({
      jo: [
        { inicio: 43011055, fim: 43012001 },
        { inicio: 43012009, fim: 43012011 },
      ],
    });
  });

  it('faixa de capítulos sem versículo (§54: "Matt. 5-7") cobre 5:1 a 7:29', () => {
    expect(interpretarRefs("Matt.  5-7;  Luke  6:  17-49.")).toEqual({
      mt: [{ inicio: 40005001, fim: 40007029 }],
      lc: [{ inicio: 42006017, fim: 42006049 }],
    });
  });

  it('ruídos conhecidos normalizam: "5^-13" (§55), "19:." (§129), separador dois-pontos (§169)', () => {
    expect(interpretarRefs("Matt.  8:  5^-13;  Luke  7:  1-10.")).toEqual({
      mt: [{ inicio: 40008005, fim: 40008013 }],
      lc: [{ inicio: 42007001, fim: 42007010 }],
    });
    expect(interpretarRefs("Luke  19:. 45-48.")).toEqual({
      lc: [{ inicio: 42019045, fim: 42019048 }],
    });
    expect(interpretarRefs("Mark  16:  1:  Matt.  28:  1.")).toEqual({
      mc: [{ inicio: 41016001, fim: 41016001 }],
      mt: [{ inicio: 40028001, fim: 40028001 }],
    });
  });

  it("linha ilegível reprova na gramática (nunca é adivinhada)", () => {
    expect(() => interpretarRefs("Bla  3:  1-2.")).toThrow(/fora dos evangelhos|ilegível/);
    expect(() => interpretarRefs("Mark  6:  45^6.")).toThrow();
  });
});

describe("conferirSecoes (a conferência por máquina)", () => {
  const c: Conferencia = conferirSecoes(
    LINHAS.map((l, i) => secao(i + 1, l as string)),
    [],
    INVENTARIO,
  );

  it("aprova as linhas boas: nenhum problema cita rob-001 nem rob-002", () => {
    expect(c.problemas.some((p) => p.includes("rob-001"))).toBe(false);
    expect(c.problemas.some((p) => p.includes("rob-002"))).toBe(false);
  });

  it("reprova a sobreposição no mesmo evangelho (Lucas 2:1-2 contra Lucas 2:1-7)", () => {
    const sobre = c.problemas.find((p) => p.includes("sobreposição"));
    expect(sobre).toBeDefined();
    expect(sobre).toContain("rob-003");
    expect(sobre).toContain("rob-004");
    expect(sobre).toContain("lc");
  });

  it("reprova a chave que não está nas 3.779 (Marcos 16:99)", () => {
    const chave = c.problemas.find((p) => p.includes("41016099"));
    expect(chave).toBeDefined();
    expect(chave).toContain("rob-005");
  });

  it("imprime só contagens: seções e cobertura por evangelho medida no inventário", () => {
    expect(c.contagens.secoes).toBe(5);
    expect(c.contagens.omitidas).toBe(0);
    expect(c.contagens.porEvangelho).toEqual({
      mc: { total: 678, cobertos: 28, semSecao: 650 },
      mt: { total: 1071, cobertos: 9, semSecao: 1062 },
      lc: { total: 1151, cobertos: 74, semSecao: 1077 },
      jo: { total: 879, cobertos: 14, semSecao: 865 },
    });
  });

  it("chave válida na estrutura mas fora do inventário reprova (inventário sintético)", () => {
    // Mt 14:19 existe na versificação, mas o inventário sintético não o tem: é a regra
    // "referência cuja chave não está nas 3.779" provada isolada (conferência, não gramática).
    const pequeno = new Set([41006030, 41006044, 40014013, 40014021]);
    const r = conferirSecoes([secao(1, "Mark  6:  30-44;  Matt.  14:  13-19.")], [], pequeno);
    expect(r.problemas.some((p) => p.includes("40014019") && p.includes("inventário"))).toBe(true);
  });

  it("intervalo invertido (inicio > fim) reprova", () => {
    const r = conferirSecoes(
      [
        {
          id: "rob-001",
          ordem: 1,
          titulo_en: "T",
          titulo_pt: "T",
          refs: { lc: [{ inicio: 42002005, fim: 42002001 }] },
        },
      ],
      [],
      INVENTARIO,
    );
    expect(r.problemas.some((p) => p.includes("invertido") && p.includes("rob-001"))).toBe(true);
  });

  it("chave de outro evangelho na lista errada reprova (mateus em mc)", () => {
    const r = conferirSecoes(
      [
        {
          id: "rob-001",
          ordem: 1,
          titulo_en: "T",
          titulo_pt: "T",
          refs: { mc: [{ inicio: 40014013, fim: 40014021 }] },
        },
      ],
      [],
      INVENTARIO,
    );
    expect(r.problemas.some((p) => p.includes("mc") && p.includes("não é de"))).toBe(true);
  });

  it("título vazio e seção sem referência em evangelho algum reprovam", () => {
    const semTitulo = {
      id: "rob-001",
      ordem: 1,
      titulo_en: "  ",
      titulo_pt: "T",
      refs: { lc: [{ inicio: 42002001, fim: 42002007 }] },
    };
    const semRefs = { id: "rob-002", ordem: 2, titulo_en: "T", titulo_pt: "T", refs: {} };
    const r = conferirSecoes([semTitulo, semRefs] as Secao[], [], INVENTARIO);
    expect(r.problemas.some((p) => p.includes("título") && p.includes("rob-001"))).toBe(true);
    expect(r.problemas.some((p) => p.includes("rob-002") && p.includes("nenhum evangelho"))).toBe(
      true,
    );
  });

  it("intervalos da MESMA seção que se sobrepõem reprovam", () => {
    const r = conferirSecoes(
      [
        {
          id: "rob-001",
          ordem: 1,
          titulo_en: "T",
          titulo_pt: "T",
          refs: {
            lc: [
              { inicio: 42002001, fim: 42002010 },
              { inicio: 42002005, fim: 42002012 },
            ],
          },
        },
      ],
      [],
      INVENTARIO,
    );
    expect(r.problemas.some((p) => p.includes("rob-001") && p.includes("mesma seção"))).toBe(true);
  });

  it("numeração contígua: lacuna sem declaração em omitidas reprova; declarada, passa", () => {
    const a: Secao = secao(1, "Mark  6:  30-44.");
    const b: Secao = secao(3, "Luke  7:  11-17.");
    const semDeclaracao = conferirSecoes([a, b], [], INVENTARIO);
    expect(
      semDeclaracao.problemas.some((p) => p.includes("rob-002") && p.includes("omitidas")),
    ).toBe(true);
    const declarada = conferirSecoes(
      [a, b],
      [{ id: "rob-002", motivo: "linha ilegível" }],
      INVENTARIO,
    );
    expect(declarada.problemas).toEqual([]);
    expect(declarada.contagens.omitidas).toBe(1);
  });
});

describe("interpretarYaml (contrato do arquivo de seções)", () => {
  const recuo = (json: string): string =>
    json
      .split("\n")
      .map((l) => (l.length > 0 ? `  ${l}` : l))
      .join("\n");
  const base = (secoes: unknown, omitidas: unknown = []) =>
    `origem: Harmonia de Robertson, 1922, transcrita por IA, não revisada por pessoa\nsecoes:\n${recuo(
      JSON.stringify(secoes, null, 2),
    )}\nomitidas:\n${recuo(JSON.stringify(omitidas, null, 2))}\n`;

  const secaoValida = {
    id: "rob-001",
    ordem: 1,
    titulo_en: "IN THE DEDICATION LUKE EXPLAINS HIS METHOD OF RESEARCH",
    titulo_pt: "Na dedicação, Lucas explica o seu método de pesquisa",
    refs: { lc: [{ inicio: 42001001, fim: 42001004 }] },
  };

  it("documento válido interpreta", () => {
    const doc = interpretarYaml(base([secaoValida]));
    expect(doc.secoes).toHaveLength(1);
    expect(doc.secoes[0]?.titulo_pt).toContain("Lucas");
  });

  it("cabeçalho de origem fora do literal reprova (o rótulo D-13b é parte do contrato)", () => {
    expect(() =>
      interpretarYaml(
        "origem: Harmonia de Robertson, 1922, revisada por pessoa\nsecoes:\n[]\nomitidas: []\n",
      ),
    ).toThrow();
  });

  it("MAPA-11: título em português com data, era ou ano por extenso reprova; remissão a seção (§ 107) não é ano", () => {
    for (const titulo of [
      "Jesus no ano vinte e nove",
      "Nascimento no ano um",
      "Batismo em vinte e nove",
      "Jesus no décimo quinto ano do reinado de Tibério",
      "Ceia em março",
      "Edito de 722",
    ]) {
      expect(() => interpretarYaml(base([{ ...secaoValida, titulo_pt: titulo }])), titulo).toThrow(
        /MAPA-11/,
      );
    }
    for (const titulo of [
      "Jesus denuncia escribas e fariseus (cf. § 107)",
      "Jesus cura no sábado (cf. §§ 49-51 e 114); repetição das parábolas",
      "Cura de uma mulher com enfermidade de dezoito anos",
    ]) {
      expect(
        () => interpretarYaml(base([{ ...secaoValida, titulo_pt: titulo }])),
        titulo,
      ).not.toThrow();
    }
  });

  it("id fora de rob-NNN e intervalo sem fim reprovam", () => {
    expect(() => interpretarYaml(base([{ ...secaoValida, id: "rob-1" }]))).toThrow();
    expect(() =>
      interpretarYaml(base([{ ...secaoValida, refs: { lc: [{ inicio: 42001001 }] } }])),
    ).toThrow();
  });
});

describe("o arquivo real (data/mapa-ia/robertson-secoes.yaml)", () => {
  it("passa pela conferência com o inventário real das 3.779 chaves", () => {
    const doc = interpretarYaml(
      readFileSync(path.join(RAIZ, "data", "mapa-ia", "robertson-secoes.yaml"), "utf8"),
    );
    const c = conferirSecoes(doc.secoes, doc.omitidas, INVENTARIO);
    expect(c.problemas).toEqual([]);
    // 184 números do Outline + a seção 128 dividida em 128a/128b = 185 seções (prefácio do livro);
    // a §182 (só 1 Cor. 15:7) fica em omitidas
    expect(c.contagens).toEqual({
      secoes: 184,
      omitidas: 1,
      porEvangelho: {
        mc: { total: 678, cobertos: 677, semSecao: 1 }, // Mc 11:26 (texto base de Robertson, RV, não o traz)
        mt: { total: 1071, cobertos: 1069, semSecao: 2 }, // Mt 8:1 e Mt 17:21 (RV)
        lc: { total: 1151, cobertos: 1150, semSecao: 1 }, // Lc 2:52 (Outline diz 2:51)
        jo: { total: 879, cobertos: 879, semSecao: 0 },
      },
    });
  });
});
