// Teste da transliteração do lema grego (plano 03-12, MAPA-03, D-11, UI-SPEC "Tipografia"): a saída é
// rótulo em ASCII minúsculo, sem macron e sem acento ("agape", "phileo", "logos", "rhema") — o lema
// grego chega ao Estudante só assim, nunca como texto grego. Todo grego entra por escapes \uXXXX
// (arquivo todo ASCII, padrão da fase desde o 03-11) e as formas são os LEMAS REAIS de
// data/mapa-derivados/macula/lemas.tsv (NFC, plano 11), conferidos contra o arquivo. Regras decididas
// aqui e fixadas em teste (o plano manda decidir e documentar):
//  - υἱός → "huios": o espírito rude inicial vira "h" em qualquer vogal (ἅγιος → hagios, ὑπέρ →
//    huper) e o υ INICIAL vira "u" (todo υ inicial do grego leva espírito rude): huios, huper,
//    hudor. No resto, υ vira "y" (κύριος → kyrios, τύπος → typos, Μωϋσῆς → moyses) e "u" depois de
//    α/ε/ο (αὐτός → autos, οὐρανός → ouranos, πραΰς → praus).
//  - γγ vira "ng" (ἄγγελος → angelos, σπόγγος → spongos); γκ, γξ e γχ MANTÊM o g, porque o plano
//    fixa só o γγ (ἀνάγκη → anagke, σάλπιγξ → salpigx, φάραγξ → pharagx, σπλάγχνον → splagchnon).
//  - parênteses de terminação opcional caem: μέχρι(ς) → mechris, οὕτω(ς) → houtos.
//  - ῥ vira "rh" (os 17 lemas com ῥ do dado real são todos iniciais); ᾳ/ῃ/ῳ caem com o iota
//    subscrito (λάθρᾳ → lathra, λῃστής → lestes).
//  - caractere sem regra reprova ALTO, nunca é ignorado em silêncio (ameaça T-03-20).

import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { montarReferencia } from "../../../scripts/mapa/gerar-referencia-transliteracao";
import { transliterar } from "../../../src/modules/mapa/transliteracao";

type Caso = { nome: string; lema: string; rotulo: string };

// A tabela do plano, na ordem do plano; formas reais em NFC. ἀνάστασις: o plano escreve o agudo na
// outra α — o acento cai na transliteração, a saída é a mesma; aqui entra a forma do arquivo real.
const TABELA_DO_PLANO: Caso[] = [
  { nome: "agape", lema: "\u1f00\u03b3\u03ac\u03c0\u03b7", rotulo: "agape" },
  { nome: "agapao", lema: "\u1f00\u03b3\u03b1\u03c0\u03ac\u03c9", rotulo: "agapao" },
  { nome: "phileo", lema: "\u03c6\u03b9\u03bb\u03ad\u03c9", rotulo: "phileo" },
  { nome: "logos", lema: "\u03bb\u03cc\u03b3\u03bf\u03c2", rotulo: "logos" },
  { nome: "rhema", lema: "\u1fe5\u1fc6\u03bc\u03b1", rotulo: "rhema" },
  { nome: "pistis", lema: "\u03c0\u03af\u03c3\u03c4\u03b9\u03c2", rotulo: "pistis" },
  { nome: "pisteuo", lema: "\u03c0\u03b9\u03c3\u03c4\u03b5\u03cd\u03c9", rotulo: "pisteuo" },
  { nome: "hagios", lema: "\u1f05\u03b3\u03b9\u03bf\u03c2", rotulo: "hagios" },
  { nome: "christos", lema: "\u03a7\u03c1\u03b9\u03c3\u03c4\u03cc\u03c2", rotulo: "christos" },
  { nome: "angelos", lema: "\u1f04\u03b3\u03b3\u03b5\u03bb\u03bf\u03c2", rotulo: "angelos" },
  { nome: "huios", lema: "\u03c5\u1f31\u03cc\u03c2", rotulo: "huios" },
  { nome: "iesous", lema: "\u1f38\u03b7\u03c3\u03bf\u1fe6\u03c2", rotulo: "iesous" },
  {
    nome: "euangelion",
    lema: "\u03b5\u1f50\u03b1\u03b3\u03b3\u03ad\u03bb\u03b9\u03bf\u03bd",
    rotulo: "euangelion",
  },
  {
    nome: "anastasis",
    lema: "\u1f00\u03bd\u03ac\u03c3\u03c4\u03b1\u03c3\u03b9\u03c2",
    rotulo: "anastasis",
  },
];

describe("transliterar — a tabela do plano", () => {
  it("devolve o rótulo de todos os casos da tabela", () => {
    for (const caso of TABELA_DO_PLANO) {
      expect(transliterar(caso.lema), caso.nome).toBe(caso.rotulo);
    }
  });

  it("todo rótulo da tabela casa ^[a-z]+$ (ASCII minúsculo, sem macron, sem acento)", () => {
    for (const caso of TABELA_DO_PLANO) {
      expect(/^[a-z]+$/.test(transliterar(caso.lema)), caso.nome).toBe(true);
      expect(transliterar(caso.lema).length, caso.nome).toBeGreaterThan(0);
    }
  });

  it("a saída não carrega nenhum caractere grego da entrada (D-11: grego nos bastidores)", () => {
    for (const caso of TABELA_DO_PLANO) {
      for (const caractere of transliterar(caso.lema)) {
        expect(caractere.codePointAt(0), caso.nome).toBeLessThan(0x80);
      }
    }
  });

  it("é idempotente na entrada NFC e na NFD (a mesma saída nas duas formas)", () => {
    for (const caso of TABELA_DO_PLANO) {
      const nfd = caso.lema.normalize("NFD");
      expect(nfd, caso.nome).not.toBe(caso.lema); // controle: a decomposição muda a entrada mesmo
      expect(transliterar(nfd), caso.nome).toBe(caso.rotulo);
      expect(transliterar(nfd), caso.nome).toBe(transliterar(caso.lema));
    }
  });
});

describe("transliterar — sigma final e medial", () => {
  it("σ do meio e ς do fim viram s: ἀπόστολος → apostolos, λόγος e πίστις da tabela", () => {
    // ἀπόστολος tem σ medial E ς final; πίστις idem.
    expect(transliterar("\u1f00\u03c0\u03cc\u03c3\u03c4\u03bf\u03bb\u03bf\u03c2")).toBe(
      "apostolos",
    );
    expect(transliterar("\u03c0\u03af\u03c3\u03c4\u03b9\u03c2")).toBe("pistis");
    expect(transliterar("\u03bb\u03cc\u03b3\u03bf\u03c2")).toBe("logos");
  });
});

describe("transliterar — espírito rude, ῥ e maiúsculas de nome próprio", () => {
  it("espírito rude inicial vira h em qualquer vogal (ἅγιος, ἡμέρα, αἷμα, εὑρίσκω, εἷς, ᾅδης)", () => {
    expect(transliterar("\u1f21\u03bc\u03ad\u03c1\u03b1")).toBe("hemera"); // ἡμέρα
    expect(transliterar("\u03b1\u1f37\u03bc\u03b1")).toBe("haima"); // αἷμα (ditongo inicial rude)
    expect(transliterar("\u03b5\u1f51\u03c1\u03af\u03c3\u03ba\u03c9")).toBe("heurisko"); // εὑρίσκω
    expect(transliterar("\u03b5\u1f37\u03c2")).toBe("heis"); // εἷς
    expect(transliterar("\u1f85\u03b4\u03b7\u03c2")).toBe("hades"); // ᾅδης
  });

  it("espírito SUAVE não vira h: Ἰησοῦς → iesous (a tabela fixa), Αἰνών → ainon", () => {
    expect(transliterar("\u1f38\u03b7\u03c3\u03bf\u1fe6\u03c2")).toBe("iesous"); // Ἰησοῦς: iota inicial suave
    expect(transliterar("\u0391\u1f30\u03bd\u03ce\u03bd")).toBe("ainon"); // Αἰνών: α inicial suave
  });

  it("ῥ vira rh: ῥῆμα (a tabela), ῥίζα; o mesmo com maiúscula (Ῥ minúscula antes)", () => {
    expect(transliterar("\u1fe5\u03af\u03b6\u03b1")).toBe("rhiza"); // ῥίζα
  });

  it("maiúsculas minúsculam antes da transliteração: Χριστός (tabela), Θωμᾶς, Ἱεροσόλυμα, Ἡρῴδης", () => {
    expect(transliterar("\u0398\u03c9\u03bc\u1fb6\u03c2")).toBe("thomas"); // Θωμᾶς
    expect(transliterar("\u1f39\u03b5\u03c1\u03bf\u03c3\u03cc\u03bb\u03c5\u03bc\u03b1")).toBe(
      "hierosolyma",
    ); // Ἱεροσόλυμα (iota rude)
    expect(transliterar("\u1f29\u03c1\u1ff4\u03b4\u03b7\u03c2")).toBe("herodes"); // Ἡρῴδης (η rude + iota subscrito)
  });
});

describe("transliterar — υ: u no início e depois de α/ε/ο; y no resto", () => {
  it("υ inicial vira u (o υ inicial do grego leva espírito rude): ὑπέρ → huper, ὕδωρ → hudor, υἱός → huios", () => {
    expect(transliterar("\u1f51\u03c0\u03ad\u03c1")).toBe("huper"); // ὑπέρ
    expect(transliterar("\u1f55\u03b4\u03c9\u03c1")).toBe("hudor"); // ὕδωρ
    expect(transliterar("\u03c5\u1f31\u03cc\u03c2")).toBe("huios"); // υἱός
  });

  it("υ depois de α/ε/ο vira u (αυ, ευ, ου): αὐτός, οὐρανός, πιστεύω (tabela), πραΰς, προϋπάρχω", () => {
    expect(transliterar("\u03b1\u1f50\u03c4\u03cc\u03c2")).toBe("autos"); // αὐτός
    expect(transliterar("\u03bf\u1f50\u03c1\u03b1\u03bd\u03cc\u03c2")).toBe("ouranos"); // οὐρανός
    expect(transliterar("\u03c0\u03c1\u03b1\u03b0\u03c2")).toBe("praus"); // πραΰς (dialytika não muda a regra)
    expect(transliterar("\u03c0\u03c1\u03bf\u03cb\u03c0\u03ac\u03c1\u03c7\u03c9")).toBe(
      "prouparcho",
    ); // προϋπάρχω
  });

  it("υ no resto vira y: κύριος, τύπος, διϋλίζω, Μωϋσῆς", () => {
    expect(transliterar("\u03ba\u03cd\u03c1\u03b9\u03bf\u03c2")).toBe("kyrios"); // κύριος
    expect(transliterar("\u03c4\u03cd\u03c0\u03bf\u03c2")).toBe("typos"); // τύπος
    expect(transliterar("\u03b4\u03b9\u03cb\u03bb\u03af\u03b6\u03c9")).toBe("diylizo"); // διϋλίζω
    expect(transliterar("\u039c\u03c9\u03cb\u03c3\u1fc6\u03c2")).toBe("moyses"); // Μωϋσῆς
  });
});

describe("transliterar — γγ, γκ, γξ, γχ e parênteses de terminação opcional", () => {
  it("γγ vira ng: ἄγγελος e εὐαγγέλιον (tabela), σπόγγος", () => {
    expect(transliterar("\u1f04\u03b3\u03b3\u03b5\u03bb\u03bf\u03c2")).toBe("angelos");
    expect(transliterar("\u03b5\u1f50\u03b1\u03b3\u03b3\u03ad\u03bb\u03b9\u03bf\u03bd")).toBe(
      "euangelion",
    );
    expect(transliterar("\u03c3\u03c0\u03cc\u03b3\u03b3\u03bf\u03c2")).toBe("spongos"); // σπόγγος
  });

  it("γκ, γξ, γχ mantêm g (o plano fixa só o γγ): ἀνάγκη, σάλπιγξ, φάραγξ, σπλάγχνον, ἐλέγχω", () => {
    expect(transliterar("\u1f00\u03bd\u03ac\u03b3\u03ba\u03b7")).toBe("anagke"); // ἀνάγκη
    expect(transliterar("\u03c3\u03ac\u03bb\u03c0\u03b9\u03b3\u03be")).toBe("salpigx"); // σάλπιγξ
    expect(transliterar("\u03c6\u03ac\u03c1\u03b1\u03b3\u03be")).toBe("pharagx"); // φάραγξ
    expect(transliterar("\u03c3\u03c0\u03bb\u03ac\u03b3\u03c7\u03bd\u03bf\u03bd")).toBe(
      "splagchnon",
    ); // σπλάγχνον
    expect(transliterar("\u1f10\u03bb\u03ad\u03b3\u03c7\u03c9")).toBe("elegcho"); // ἐλέγχω
  });

  it("parênteses de terminação opcional caem: μέχρι(ς) → mechris, οὕτω(ς) → houtos", () => {
    expect(transliterar("\u03bc\u03ad\u03c7\u03c1\u03b9\u0028\u03c2\u0029")).toBe("mechris"); // μέχρι(ς)
    expect(transliterar("\u03bf\u1f55\u03c4\u03c9\u0028\u03c2\u0029")).toBe("houtos"); // οὕτω(ς): ditongo inicial rude
  });
});

describe("transliterar — iota subscrito (ᾳ, ῃ, ῳ) e dialytika", () => {
  it("ᾳ vira a: λάθρᾳ → lathra e o caractere ᾳ sozinho → a", () => {
    expect(transliterar("\u03bb\u03ac\u03b8\u03c1\u1fb3")).toBe("lathra"); // λάθρᾳ
    expect(transliterar("\u1fb3")).toBe("a"); // ᾳ
  });

  it("ῃ vira e e ῳ vira o: λῃστής → lestes, κύκλῳ → kyklo, ἀθῷος → athoos", () => {
    expect(transliterar("\u03bb\u1fc3\u03c3\u03c4\u03ae\u03c2")).toBe("lestes"); // λῃστής
    expect(transliterar("\u03ba\u03cd\u03ba\u03bb\u1ff3")).toBe("kyklo"); // κύκλῳ
    expect(transliterar("\u1f00\u03b8\u1ff7\u03bf\u03c2")).toBe("athoos"); // ἀθῷος
  });
});

describe("transliterar — reprovado alto, nunca silêncio", () => {
  it("caractere grego sem regra lança (digamma U+03DD)", () => {
    expect(() => transliterar("\u03dd")).toThrow();
    expect(() => transliterar("\u03bb\u03cc\u03b3\u03bf\u03c2\u03dd")).toThrow();
  });

  it("caractere fora do grego lança (latino, espaço)", () => {
    expect(() => transliterar("logos")).toThrow();
    expect(() => transliterar("\u03bb\u03cc\u03b3\u03bf\u03c2 ")).toThrow();
  });

  it("marca combinante desconhecida lança (U+0328, fora do grego polytonic)", () => {
    expect(() => transliterar("\u03bb\u03cc\u03b3\u03bf\u03c2\u0328")).toThrow();
  });

  it("espírito rude fora do início da palavra lança (não existe no grego real)", () => {
    expect(() => transliterar("\u03bb\u1f31\u03b3\u03bf\u03c2")).toThrow(); // dasia em vogal depois de consoante
    expect(() => transliterar("\u03b1\u03b3\u1f05\u03b3\u03b5\u03bb\u03bf\u03c2")).toThrow(); // dasia no meio
  });

  it("lema vazio lança e saída vazia lança (só parênteses)", () => {
    expect(() => transliterar("")).toThrow();
    expect(() => transliterar("()")).toThrow();
  });
});

// Tarefa 2: o arquivo de referência versionado (data/mapa-ia/transliteracao-referencia.tsv), gerado
// pela função em scripts/mapa/gerar-referencia-transliteracao.ts. Ele é GERADO POR FUNÇÃO e fica
// pendente de auditoria por outro fornecedor (plano 27) — nunca é rotulado de verificado; por isso
// o teste prova a REGRESSÃO (a função reproduz o arquivo) e não a correção do conteúdo.
const RAIZ = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const ARQUIVO_LEMAS = path.join(RAIZ, "data", "mapa-derivados", "macula", "lemas.tsv");
const ARQUIVO_REFERENCIA = path.join(RAIZ, "data", "mapa-ia", "transliteracao-referencia.tsv");

const lerLinhas = (caminho: string): string[] => {
  if (!existsSync(caminho)) throw new Error(`arquivo ausente: ${path.relative(RAIZ, caminho)}`);
  return readFileSync(caminho, "utf8")
    .split("\n")
    .filter((linha) => linha.length > 0);
};

describe("arquivo de referência transliteracao-referencia.tsv (Tarefa 2)", () => {
  it("existe e não é vazio (test -s)", () => {
    expect(
      existsSync(ARQUIVO_REFERENCIA),
      "data/mapa-ia/transliteracao-referencia.tsv ausente",
    ).toBe(true);
    expect(readFileSync(ARQUIVO_REFERENCIA, "utf8").length).toBeGreaterThan(0);
  });

  it("tem o mesmo número de linhas que lemas.tsv, sem cabeçalho, na mesma ordem", () => {
    expect(existsSync(ARQUIVO_REFERENCIA), "arquivo de referência ausente").toBe(true);
    const lemas = lerLinhas(ARQUIVO_LEMAS).map((linha) => linha.split("\t")[0] ?? "");
    const linhas = lerLinhas(ARQUIVO_REFERENCIA);
    expect(linhas).toHaveLength(lemas.length);
    for (const [i, linha] of linhas.entries()) {
      expect(linha.split("\t")[0], `linha ${i + 1}`).toBe(lemas[i]);
    }
  });

  it("cada linha é lema<TAB>transliteração com a transliteração não vazia e casando ^[a-z]+$", () => {
    expect(existsSync(ARQUIVO_REFERENCIA), "arquivo de referência ausente").toBe(true);
    for (const [i, linha] of lerLinhas(ARQUIVO_REFERENCIA).entries()) {
      const campos = linha.split("\t");
      expect(campos, `linha ${i + 1}`).toHaveLength(2);
      const rotulo = campos[1] ?? "";
      expect(rotulo.length, `linha ${i + 1}`).toBeGreaterThan(0);
      expect(/^[a-z]+$/.test(rotulo), `linha ${i + 1}: "${rotulo}"`).toBe(true);
    }
  });

  it("a função reproduz o arquivo inteiro (regressão: transliterar do lema devolve a coluna 2)", () => {
    expect(existsSync(ARQUIVO_REFERENCIA), "arquivo de referência ausente").toBe(true);
    for (const [i, linha] of lerLinhas(ARQUIVO_REFERENCIA).entries()) {
      const [lema, rotulo] = linha.split("\t");
      expect(transliterar(lema ?? ""), `linha ${i + 1}`).toBe(rotulo);
    }
  });

  it("é determinístico: montarReferencia sobre lemas.tsv devolve o arquivo exato (LF, sem CR)", () => {
    expect(existsSync(ARQUIVO_REFERENCIA), "arquivo de referência ausente").toBe(true);
    const real = readFileSync(ARQUIVO_REFERENCIA, "utf8");
    expect(real.includes("\r")).toBe(false);
    expect(real.endsWith("\n")).toBe(true);
    expect(montarReferencia(readFileSync(ARQUIVO_LEMAS, "utf8"))).toBe(real);
  });
});
