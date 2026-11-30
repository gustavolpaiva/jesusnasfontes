// Teste do derivador do MACULA Greek (SBLGNT) — pares versículo-lema (plano 03-11, D-11, MAPA-03,
// SP-8c, FUND-03). A fixture `macula-amostra.tsv` carrega o CABEÇALHO REAL do TSV (27 colunas) e 30
// palavras (27 dos evangelhos + 3 fora dele, que provam o corte), com valores copiados do bruto
// fixado, INCLUSIVE as duas com lema fora de NFC: θεμέλιος com U+1F73 e πάλιν com U+1F71 (JáN 8:2!3
// é linha real: forma E lema fora de NFC). As saídas esperadas foram conferidas por script
// independente sobre a fixture. O versiculos-com-grego.txt REAL (derivado do bruto de verdade) é
// provado contra a lista fechada de 11 ausentes lida do YAML da origem.

import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  type Contagens,
  conferirEsperado,
  contar,
  derivarDoConjunto,
  lerPalavras,
  montarLemas,
  montarVersiculoLema,
  montarVersiculosComGrego,
  type PalavraMacula,
} from "../../../scripts/mapa/derivar-macula-sblgnt";
import { ehNfc } from "../../../scripts/mapa/grego";
import { ErroOrigem, lerOrigem } from "../../../scripts/mapa/origens";

const RAIZ = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const CAMINHO_FIXTURE = path.join(RAIZ, "tests", "fixtures", "mapa", "macula-amostra.tsv");
const FIXTURE = readFileSync(CAMINHO_FIXTURE, "utf8");
const DERIVADO_REAL = path.join(
  RAIZ,
  "data",
  "mapa-derivados",
  "macula",
  "versiculos-com-grego.txt",
);

// Lemas em NFC (escapes conferidos contra a fixture): a saída nunca carrega a oxia.
const BIBLOS = "\u03b2\u03af\u03b2\u03bb\u03bf\u03c2";
const GENESIS = "\u03b3\u03ad\u03bd\u03b5\u03c3\u03b9\u03c2";
const GENNAO = "\u03b3\u03b5\u03bd\u03bd\u03ac\u03c9";
const DYNAMAI = "\u03b4\u03cd\u03bd\u03b1\u03bc\u03b1\u03b9";
const EIMI = "\u03b5\u1f30\u03bc\u03af";
const THELO = "\u03b8\u03ad\u03bb\u03c9";
const THEMELIOS = "\u03b8\u03b5\u03bc\u03ad\u03bb\u03b9\u03bf\u03c2"; // NFC: έ é U+03AD (a oxia U+1F73 nunca sai)
const KEPHALE = "\u03ba\u03b5\u03c6\u03b1\u03bb\u03ae";
const LOGOS = "\u03bb\u03cc\u03b3\u03bf\u03c2";
const PALIN = "\u03c0\u03ac\u03bb\u03b9\u03bd"; // NFC: ά é U+03AC (a oxia U+1F71 nunca sai)
const PHILEO = "\u03c6\u03b9\u03bb\u03ad\u03c9";
const AGAPAO = "\u1f00\u03b3\u03b1\u03c0\u03ac\u03c9";
const ARCHE = "\u1f00\u03c1\u03c7\u03ae";
const ABRAAM = "\u1f08\u03b2\u03c1\u03b1\u03ac\u03bc";
const IESOUS = "\u1f38\u03b7\u03c3\u03bf\u1fe6\u03c2";
const HOTI = "\u1f45\u03c4\u03b9";

const AUSENTES_DO_YAML = (): number[] => {
  const esperado = lerOrigem("macula-sblgnt").esperado ?? {};
  return Object.keys(esperado)
    .map((chave) => /^ausente_(\d{8})$/.exec(chave))
    .filter((m): m is RegExpExecArray => m !== null)
    .map((m) => Number(m[1]))
    .sort((a, b) => a - b);
};

describe("fixture macula-amostra.tsv", () => {
  it("tem o cabeçalho real (27 colunas) e 30 palavras", () => {
    const linhas = FIXTURE.split("\n").filter((l) => l.length > 0);
    expect(linhas).toHaveLength(31); // cabeçalho + 30
    expect(linhas[0]?.split("\t")).toHaveLength(27);
    expect(linhas[0]?.split("\t")).toContain("lemma");
    for (const linha of linhas.slice(1)) expect(linha.split("\t")).toHaveLength(27);
  });

  it("tem pelo menos uma palavra com lema fora de NFC (oxia, SP-8c)", () => {
    const cab = (FIXTURE.split("\n")[0] ?? "").split("\t");
    const iLema = cab.indexOf("lemma");
    const fora = FIXTURE.split("\n")
      .filter((l) => l.length > 0)
      .slice(1)
      .filter((l) => {
        const lema = l.split("\t")[iLema] ?? "";
        return !ehNfc(lema);
      });
    expect(fora.length).toBeGreaterThanOrEqual(1);
  });
});

describe("lerPalavras (cabeçalho por NOME, corte dos livros 40 a 43)", () => {
  it("lê as 27 palavras dos evangelhos e descarta as 3 de fora", () => {
    const palavras = lerPalavras(FIXTURE, "fixture");
    expect(palavras).toHaveLength(27);
    const por = new Map(palavras.map((p) => [p.ref, p]));
    expect(por.get("MAT 1:1!1")?.versiculo).toBe(40001001);
    expect(por.get("JHN 8:2!3")?.versiculo).toBe(43008002);
    expect(por.get("LUK 14:29!5")?.lema).toBe("\u03b8\u03b5\u03bc\u1f73\u03bb\u03b9\u03bf\u03c2"); // oxia crua
    expect(por.has("ACT 1:1!1")).toBe(false);
    expect(por.has("ROM 1:1!1")).toBe(false);
    expect(por.has("1CO 1:1!1")).toBe(false);
  });

  it("coluna ausente no cabeçalho reprova nomeando a coluna", () => {
    const renomeado = FIXTURE.replace("lemma\t", "lema\t");
    expect(() => lerPalavras(renomeado, "fixture")).toThrow(/lemma/);
  });

  it("cabeçalho fora do número de colunas real (27) reprova", () => {
    const semUltima = FIXTURE.replace("\treferent", "");
    expect(() => lerPalavras(semUltima, "fixture")).toThrow(/27/);
  });

  it("linha com número errado de campos reprova", () => {
    const comQuebrada = `${FIXTURE}n40001005001\tMAT 1:5!1\tnoun\n`;
    expect(() => lerPalavras(comQuebrada, "fixture")).toThrow(/27/);
  });

  it("ref fora do formato reprova (nunca ignora em silêncio)", () => {
    const quebrada = FIXTURE.replace("MAT 1:1!1", "MAT 1:1");
    expect(() => lerPalavras(quebrada, "fixture")).toThrow(/ref/);
  });

  it("quebra de linha CR no bruto reprova", () => {
    expect(() => lerPalavras(FIXTURE.replace("\n", "\r\n"), "fixture")).toThrow(/CR/);
  });

  it("versículo que não gera chave canônica reprova (capítulo 0)", () => {
    const invalida = FIXTURE.replace("MAT 1:1!1", "MAT 0:1!1");
    expect(() => lerPalavras(invalida, "fixture")).toThrow(ErroOrigem);
  });
});

describe("contar (contagens da fixture)", () => {
  const contagens: Contagens = contar(lerPalavras(FIXTURE, "fixture"));

  it("27 palavras, 14 versículos, 25 pares, 16 lemas, 2 lemas e 1 forma fora de NFC", () => {
    expect(contagens).toEqual({
      palavras: 27,
      versiculos: 14,
      pares: 25,
      lemas: 16,
      lemas_fora_de_nfc: 2,
      formas_fora_de_nfc: 1,
    });
  });
});

describe("montarVersiculoLema (pares únicos ordenados, em NFC)", () => {
  const palavras: PalavraMacula[] = lerPalavras(FIXTURE, "fixture");
  const tsv = montarVersiculoLema(palavras);
  const linhas = tsv.split("\n").filter((l) => l.length > 0);

  it("25 pares únicos ordenados por versículo e lema, com newline final", () => {
    expect(linhas).toHaveLength(25);
    expect(tsv.endsWith("\n")).toBe(true);
    const esperado: [number, string][] = [
      [40001001, BIBLOS],
      [40001001, GENESIS],
      [40001001, IESOUS],
      [40001002, BIBLOS],
      [40001002, ABRAAM],
      [40001003, GENNAO],
      [40001004, GENNAO],
      [41002001, KEPHALE],
      [41004002, EIMI],
      [41004002, LOGOS],
      [41004002, HOTI],
      [42010027, AGAPAO],
      [42014029, DYNAMAI],
      [42014029, THELO],
      [42014029, THEMELIOS],
      [43001001, LOGOS],
      [43001001, ARCHE],
      [43001014, LOGOS],
      [43008002, PALIN],
      [43021015, PHILEO],
      [43021015, AGAPAO],
      [43021016, PHILEO],
      [43021016, AGAPAO],
      [43021017, PHILEO],
      [43021017, AGAPAO],
    ];
    expect(linhas).toEqual(esperado.map(([v, l]) => `${v}\t${l}`));
  });

  it("o lema fora de NFC entra normalizado: a oxia U+1F73/U+1F71 nunca sai, o tonos sim", () => {
    expect(tsv.includes(THEMELIOS)).toBe(true);
    expect(tsv.includes(PALIN)).toBe(true);
    expect(tsv.includes("\u1f73")).toBe(false);
    expect(tsv.includes("\u1f71")).toBe(false);
  });

  it("todo lema do derivado satisfaz ehNfc (aceitação da Tarefa 2)", () => {
    for (const linha of linhas) {
      const lema = linha.split("\t")[1] ?? "";
      expect(ehNfc(lema), linha).toBe(true);
    }
  });

  it("duas execuções dão bytes iguais (determinismo)", () => {
    expect(montarVersiculoLema(palavras)).toBe(tsv);
  });
});

describe("montarLemas (lema, ocorrências, até 3 english por frequência e até 3 gloss)", () => {
  const palavras: PalavraMacula[] = lerPalavras(FIXTURE, "fixture");
  const tsv = montarLemas(palavras);
  const linhas = tsv.split("\n").filter((l) => l.length > 0);
  const porLema = new Map(linhas.map((l) => [l.split("\t")[0] ?? "", l]));

  it("16 lemas, 8 colunas por linha, ordenados, com newline final", () => {
    expect(linhas).toHaveLength(16);
    expect(tsv.endsWith("\n")).toBe(true);
    for (const linha of linhas) expect(linha.split("\t")).toHaveLength(8);
    const lemas = linhas.map((l) => l.split("\t")[0] ?? "");
    expect([...lemas].sort()).toEqual(lemas); // já está em ordem
  });

  it("agapao: 5 ocorrências, 4 english distintos TRUNCADOS em 3 (loving cai), glosas em 3", () => {
    expect(porLema.get(AGAPAO)).toBe(
      `${AGAPAO}\t5\tlove\tloved\tloves\tlove\tyou love\tyou shall love`,
    );
  });

  it("logos: english por frequência (word=2, saying=1) e empate de glosas resolvido por ordem", () => {
    expect(porLema.get(LOGOS)).toBe(`${LOGOS}\t3\tword\tsaying\t\tWord\tby word\tword`);
  });

  it("phileo com só 2 glosas; eimí sem glosa nenhuma; hoti sem english", () => {
    expect(porLema.get(PHILEO)).toBe(`${PHILEO}\t3\tlove\tkiss\t\tI dearly love\tdo you love\t`);
    expect(porLema.get(EIMI)).toBe(`${EIMI}\t1\twas\t\t\t\t\t`);
    expect(porLema.get(HOTI)).toBe(`${HOTI}\t1\t\t\t\tthat\t\t`);
  });

  it("todo lema satisfaz ehNfc; o lema oxia sai normalizado com o glosa da linha real", () => {
    expect(porLema.get(THEMELIOS)).toBe(`${THEMELIOS}\t1\tfoundation\t\t\ta foundation\t\t`);
    expect(porLema.get(PALIN)).toBe(`${PALIN}\t1\tagain\t\t\tagain\t\t`);
    for (const linha of linhas) {
      const lema = linha.split("\t")[0] ?? "";
      expect(ehNfc(lema), linha).toBe(true);
    }
  });

  it("duas execuções dão bytes iguais (determinismo)", () => {
    expect(montarLemas(palavras)).toBe(tsv);
  });
});

describe("montarVersiculosComGrego (chaves que têm palavra)", () => {
  const palavras: PalavraMacula[] = lerPalavras(FIXTURE, "fixture");

  it("14 chaves de 8 dígitos, uma por linha, ordenadas, com newline final", () => {
    const saida = montarVersiculosComGrego(palavras);
    expect(saida).toBe(
      [
        "40001001",
        "40001002",
        "40001003",
        "40001004",
        "41002001",
        "41004002",
        "42010027",
        "42014029",
        "43001001",
        "43001014",
        "43008002",
        "43021015",
        "43021016",
        "43021017",
        "",
      ].join("\n"),
    );
  });
});

describe("conferirEsperado (bloco esperado do YAML)", () => {
  const palavras: PalavraMacula[] = lerPalavras(FIXTURE, "fixture");
  const contagens = contar(palavras);
  const versiculos = new Set(palavras.map((p) => p.versiculo));
  const esperadoDaFixture: Record<string, number> = {
    palavras: 27,
    versiculos: 14,
    pares: 25,
    lemas: 16,
    lemas_fora_de_nfc: 2,
    formas_fora_de_nfc: 1,
    ausente_40017021: 0,
    ausente_40018011: 0,
    ausente_40023014: 0,
    ausente_41007016: 0,
    ausente_41009044: 0,
    ausente_41009046: 0,
    ausente_41011026: 0,
    ausente_41015028: 0,
    ausente_42017036: 0,
    ausente_42023017: 0,
    ausente_43005004: 0,
  };

  it("passa quando as contagens batem e nenhum ausente tem grego", () => {
    expect(() => conferirEsperado(contagens, versiculos, esperadoDaFixture)).not.toThrow();
  });

  it("divergência de contagem reprova nomeando a chave", () => {
    expect(() =>
      conferirEsperado(contagens, versiculos, { ...esperadoDaFixture, palavras: 26 }),
    ).toThrow(/palavras/);
  });

  it("ausente que TEM grego reprova (a lista fechada é checada)", () => {
    expect(() =>
      conferirEsperado(contagens, versiculos, { ...esperadoDaFixture, ausente_40001001: 0 }),
    ).toThrow(/40001001/);
  });

  it("chave desconhecida no esperado reprova", () => {
    expect(() =>
      conferirEsperado(contagens, versiculos, { ...esperadoDaFixture, chaves: 14 }),
    ).toThrow(/desconhecida/);
  });

  it("esperado sem uma das chaves fixas reprova", () => {
    const semPares = { ...esperadoDaFixture } as Record<string, number>;
    delete semPares.pares;
    expect(() => conferirEsperado(contagens, versiculos, semPares)).toThrow(/pares/);
  });
});

describe("derivarDoConjunto (contrato do despachante)", () => {
  // o bruto de teste carrega o sha256 REGISTRADO no YAML da origem (o derivador reconfere o
  // nome → sha256 contra o registro; a conferência dos BYTES é do despachante, plano 03-07)
  const shasRegistrados = new Map(
    lerOrigem("macula-sblgnt").arquivos.map((a) => [a.nome, a.sha256]),
  );
  const shaDoTsv = shasRegistrados.get("macula-greek-SBLGNT.tsv") ?? "";
  const bruto = {
    nome: "macula-greek-SBLGNT.tsv",
    sha256: shaDoTsv,
    conteudo: new TextEncoder().encode(FIXTURE),
  };
  const esperadoDaFixture: Record<string, number> = {
    palavras: 27,
    versiculos: 14,
    pares: 25,
    lemas: 16,
    lemas_fora_de_nfc: 2,
    formas_fora_de_nfc: 1,
    ausente_40017021: 0,
    ausente_40018011: 0,
    ausente_40023014: 0,
    ausente_41007016: 0,
    ausente_41009044: 0,
    ausente_41009046: 0,
    ausente_41011026: 0,
    ausente_41015028: 0,
    ausente_42017036: 0,
    ausente_42023017: 0,
    ausente_43005004: 0,
  };

  it("devolve os três derivados com a proveniência do bruto", () => {
    const r = derivarDoConjunto([bruto], { esperado: esperadoDaFixture });
    expect(r.alvo).toBe("derivados");
    expect(r.arquivos).toHaveLength(3);
    const caminhos = r.arquivos.map((a) => a.caminho);
    expect(caminhos).toEqual([
      "macula/versiculo-lema.tsv",
      "macula/lemas.tsv",
      "macula/versiculos-com-grego.txt",
    ]);
    for (const arquivo of r.arquivos) {
      expect(arquivo.bruto_sha256).toBe(shaDoTsv);
      expect(arquivo.conteudo.length).toBeGreaterThan(0);
    }
    // o conteúdo é o mesmo das funções puras sobre a fixture
    const palavras = lerPalavras(FIXTURE, "fixture");
    expect(r.arquivos[0]?.conteudo).toBe(montarVersiculoLema(palavras));
    expect(r.arquivos[1]?.conteudo).toBe(montarLemas(palavras));
    expect(r.arquivos[2]?.conteudo).toBe(montarVersiculosComGrego(palavras));
  });

  it("SEM esperado injetado, lê o YAML real (64.686 palavras) e reprova a fixture (27)", () => {
    expect(() => derivarDoConjunto([bruto])).toThrow(/palavras/);
  });

  it("bruto com nome diferente do registrado reprova", () => {
    expect(() =>
      derivarDoConjunto([{ ...bruto, nome: "outro.tsv" }], { esperado: esperadoDaFixture }),
    ).toThrow(/outro.tsv/);
  });

  it("bruto com sha256 diferente do registrado reprova (nunca deriva bruto desconhecido)", () => {
    expect(() =>
      derivarDoConjunto([{ ...bruto, sha256: "0".repeat(64) }], { esperado: esperadoDaFixture }),
    ).toThrow(/vers/);
  });

  it("sem bruto entregue reprova", () => {
    expect(() => derivarDoConjunto([], { esperado: esperadoDaFixture })).toThrow(ErroOrigem);
  });
});

describe("o versiculos-com-grego.txt REAL contra a lista fechada de ausentes", () => {
  it("o YAML da origem registra exatamente os 11 ausentes da edição crítica", () => {
    const ausentes = AUSENTES_DO_YAML();
    expect(ausentes).toEqual([
      40017021, 40018011, 40023014, 41007016, 41009044, 41009046, 41011026, 41015028, 42017036,
      42023017, 43005004,
    ]);
  });

  it("NENHUM dos 11 ausentes está no versiculos-com-grego.txt derivado do bruto real", () => {
    expect(
      existsSync(DERIVADO_REAL),
      "derivado ausente: rode pnpm mapa:derivar macula-sblgnt",
    ).toBe(true);
    const chaves = new Set(
      readFileSync(DERIVADO_REAL, "utf8")
        .split("\n")
        .filter((l) => l.length > 0),
    );
    for (const ausente of AUSENTES_DO_YAML()) {
      expect(chaves.has(String(ausente)), `versículo ${ausente} não devia ter grego`).toBe(false);
    }
  });
});
