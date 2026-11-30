// Teste do derivador do WEB — fala de Jesus por versículo (plano 03-10, D-10, MAPA-02). A fixture
// inventa só a FORMA USFM do zip fixado (`\w`/`\+w` com strong="G…", notas `\f`, referências `\x`,
// poesia `\q1`/`\q2`, parágrafos `\p`, `\wj` atravessando versículos — tudo como medido no bruto real);
// os valores esperados são calculados à mão a partir dela. O derivado NÃO carrega texto do WEB:
// cada linha é só `versiculo_id<TAB>estado`.

import { readFileSync } from "node:fs";
import path from "node:path";
import { zipSync } from "fflate";
import { describe, expect, it } from "vitest";
import {
  conferirEsperado,
  contar,
  derivarDoConjunto,
  derivarEstadosDoLivro,
  ENTRADAS_EVANGELHOS,
  type Esperado,
  EsperadoWebFalas,
  type Estado,
  montarTsv,
  type VersiculoEstado,
} from "../../../scripts/mapa/derivar-web-fala-de-jesus";
import { ErroOrigem, lerOrigem } from "../../../scripts/mapa/origens";

const FIXTURE = readFileSync(
  path.join(__dirname, "..", "..", "fixtures", "mapa", "web-usfm-amostra.usfm"),
  "utf8",
);

/** Estados calculados à mão: Mc 1:1-8 e Mc 5:18-19 (Mc 5:19 com chave própria, D-10). */
const FIXTURE_MRK: VersiculoEstado[] = [
  { versiculo: 41001001, estado: "nao" }, // narração sem \wj
  { versiculo: 41001002, estado: "parcial" }, // narração com fala no meio
  { versiculo: 41001003, estado: "jesus" }, // \wj cobre todo o texto do versículo
  { versiculo: 41001004, estado: "jesus" }, // só aspas “ ” fora de \wj (pontuação não pesa)
  { versiculo: 41001005, estado: "parcial" }, // narração + \wj aberto no fim (poesia dentro conta)
  { versiculo: 41001006, estado: "parcial" }, // \wj fechado AQUI + narração depois
  { versiculo: 41001007, estado: "parcial" }, // nota \f e referência \x ignoradas, fala no fim
  { versiculo: 41001008, estado: "jesus" }, // fora de \wj só nota e referência (não contam)
  { versiculo: 41005018, estado: "nao" }, // Mc 5:18: narração
  { versiculo: 41005019, estado: "parcial" }, // Mc 5:19: narração + fala
];

const estadosDe = (texto: string, contexto: string, idEsperado?: string) =>
  derivarEstadosDoLivro(texto, contexto, idEsperado);

describe("derivarEstadosDoLivro (máquina de estados USFM)", () => {
  it("derivou os dez versículos da fixture com os estados esperados", () => {
    expect(estadosDe(FIXTURE, "fixture", "MRK")).toEqual(FIXTURE_MRK);
  });

  it("\\wj aberto num versículo e fechado noutro vale para os dois", () => {
    const por = new Map(estadosDe(FIXTURE, "fixture", "MRK").map((e) => [e.versiculo, e.estado]));
    // v5 abre \wj no fim da linha; a poesia de \q1 conta DENTRO de v5;
    // v6 começa dentro do \wj aberto: "closed in another verse" conta dentro, não fora.
    expect(por.get(41001005)).toBe("parcial");
    expect(por.get(41001006)).toBe("parcial");
    // Sem a travessia, v6 teria só letras fora ("Narration after the speech") → nao.
  });

  it("só pontuação ou aspas fora de \\wj continua jesus (v4: “ ” fora)", () => {
    const por = new Map(estadosDe(FIXTURE, "fixture", "MRK").map((e) => [e.versiculo, e.estado]));
    expect(por.get(41001004)).toBe("jesus");
  });

  it("notas \\f e referências \\x são ignoradas: v8 é jesus apesar das letras da nota", () => {
    // v8 tem "These note letters do not count." (nota \f) e "Isaiah 1:2" (referência \x) fora de
    // \wj: se contassem, o versículo seria parcial; ignoradas, é jesus.
    const por = new Map(estadosDe(FIXTURE, "fixture", "MRK").map((e) => [e.versiculo, e.estado]));
    expect(por.get(41001008)).toBe("jesus");
  });

  it("poesia \\q e parágrafos \\p não mudam o estado (v5: poesia dentro da fala conta dentro)", () => {
    const por = new Map(estadosDe(FIXTURE, "fixture", "MRK").map((e) => [e.versiculo, e.estado]));
    expect(por.get(41001005)).toBe("parcial"); // poesia + narração, mesmo com \q1 no meio
  });

  it("versículo fora dos livros 40 a 43 não entra (Gênesis: lista vazia)", () => {
    const genesse =
      "\\id GEN 02-GENeng-web.usfm amostra\n\\c 1\n\\p\n\\v 1 \\wj fala\\wj* e narração.\n";
    expect(estadosDe(genesse, "genese")).toEqual([]);
  });

  it("atributo strong da etiqueta de palavra é descartado (só a palavra conta)", () => {
    // O texto fora de \wj é SÓ uma etiqueta com atributo: sem o descarte, "atributo com letras"
    // tornaria o versículo parcial; com o descarte, é jesus.
    const texto =
      '\\id MRK\n\\c 1\n\\p\n\\v 1 \\wj fala\\wj* \\w |strong="atributo com letras"\\w*\n';
    expect(estadosDe(texto, "mrk", "MRK")).toEqual([{ versiculo: 41001001, estado: "jesus" }]);
  });

  it("\\wj* sem \\wj aberto reprova", () => {
    expect(() => estadosDe("\\id MRK\n\\c 1\n\\v 1 \\wj* fecha sem abrir\n", "mrk", "MRK")).toThrow(
      ErroOrigem,
    );
  });

  it("marcador desconhecido reprova (nunca é ignorado em silêncio)", () => {
    expect(() => estadosDe("\\id MRK\n\\c 1\n\\v 1 \\z desconhecido\n", "mrk", "MRK")).toThrow(
      /marcador desconhecido/,
    );
  });

  it("\\v antes de qualquer \\c reprova", () => {
    expect(() => estadosDe("\\id MRK\n\\v 1 texto\n", "mrk", "MRK")).toThrow(/antes de qualquer/);
  });

  it("\\id ausente reprova quando a entrada declara o livro esperado", () => {
    expect(() => estadosDe("\\c 1\n\\v 1 texto\n", "mrk", "MRK")).toThrow(/sem \\id/);
  });

  it("versículo repetido no mesmo capítulo reprova", () => {
    expect(() => estadosDe("\\id MRK\n\\c 1\n\\v 1 um\n\\v 1 dois\n", "mrk", "MRK")).toThrow(
      /repetido/,
    );
  });

  it("\\id que difere do esperado da entrada reprova", () => {
    expect(() => estadosDe("\\id LUK amostra\n\\c 1\n\\v 1 x\n", "mrk", "MRK")).toThrow(/difere/);
  });

  it("capítulo não numérico reprova", () => {
    expect(() => estadosDe("\\id MRK\n\\c um\n\\v 1 x\n", "mrk", "MRK")).toThrow(/não é número/);
  });
});

describe("montarTsv (saída versiculo_id<TAB>estado)", () => {
  it("ordenada por chave, com newline final, sem cabeçalho e SEM texto do WEB", () => {
    const tsv = montarTsv([
      { versiculo: 41005019, estado: "parcial" },
      { versiculo: 40001001, estado: "jesus" },
      { versiculo: 41001001, estado: "nao" },
    ]);
    expect(tsv).toBe("40001001\tjesus\n41001001\tnao\n41005019\tparcial\n");
    // Cada linha é só 8 dígitos + TAB + um dos três estados: nenhum texto do WEB atravessa.
    for (const linha of tsv.split("\n").filter((l) => l.length > 0))
      expect(linha).toMatch(/^\d{8}\t(jesus|parcial|nao)$/);
  });

  it("duas execuções dão bytes iguais (determinismo)", () => {
    expect(montarTsv(FIXTURE_MRK)).toBe(montarTsv(FIXTURE_MRK));
  });

  it("estado fora do trio reprova (qualquer estado calculado fora reprova)", () => {
    expect(() => montarTsv([{ versiculo: 41001001, estado: "outro" as Estado }])).toThrow(
      ErroOrigem,
    );
  });
});

describe("contar e conferirEsperado", () => {
  it("conta por evangelho e por estado", () => {
    const c = contar(FIXTURE_MRK);
    expect(c.versiculos_40).toBe(0);
    expect(c.versiculos_41).toBe(10);
    expect(c.versiculos_42).toBe(0);
    expect(c.versiculos_43).toBe(0);
    expect(c.versiculos_total).toBe(10);
    expect(c.estados).toEqual({ jesus: 3, parcial: 5, nao: 2 });
  });

  it("versículo fora dos evangelhos reprova a contagem", () => {
    expect(() => contar([{ versiculo: 1001001, estado: "nao" satisfies Estado }])).toThrow(
      /fora dos evangelhos/,
    );
  });

  it("divergência do esperado reprova nomeando a chave", () => {
    const c = contar(FIXTURE_MRK);
    const esperado: Esperado = {
      versiculos_40: 0,
      versiculos_41: 9,
      versiculos_42: 0,
      versiculos_43: 0,
      versiculos_total: 10,
    };
    expect(() => conferirEsperado(c, esperado)).toThrow(/versiculos_41/);
  });

  it("esperado com chave desconhecida reprova (strictObject)", () => {
    expect(() =>
      EsperadoWebFalas.parse({
        versiculos_40: 1,
        versiculos_41: 1,
        versiculos_42: 1,
        versiculos_43: 1,
        versiculos_total: 4,
        chaves: 4,
      }),
    ).toThrow();
  });

  it("o YAML da origem real registra 1.071/678/1.151/879 (total 3.779)", () => {
    const origem = lerOrigem("web-fala-de-jesus");
    const r = EsperadoWebFalas.safeParse(origem.esperado);
    expect(r.success).toBe(true);
    if (r.success) {
      expect(r.data.versiculos_40).toBe(1071);
      expect(r.data.versiculos_41).toBe(678);
      expect(r.data.versiculos_42).toBe(1151);
      expect(r.data.versiculos_43).toBe(879);
      expect(r.data.versiculos_total).toBe(3779);
    }
  });
});

describe("derivarDoConjunto (contrato do despachante)", () => {
  // o bruto de teste carrega o sha256 REGISTRADO no YAML da origem (o derivador reconfere o
  // nome → sha256 contra o registro; a conferência dos BYTES é do despachante, plano 03-07)
  const shasRegistrados = new Map(
    lerOrigem("web-fala-de-jesus").arquivos.map((a) => [a.nome, a.sha256]),
  );
  const shaDoZip = shasRegistrados.get("eng-web_usfm.zip") ?? "";

  // Os outros três evangelhos, mínimos, na mesma forma USFM (a fixture é o Marcos)
  const MAT =
    '\\id MAT 70-MATeng-web.usfm amostra\n\\c 1\n\\p\n\\v 1 \\wj “\\+w One|strong="G1520"\\+w*.”\\wj*\n';
  const LUK =
    '\\id LUK 72-LUKeng-web.usfm amostra\n\\c 1\n\\p\n\\v 1 \\w Narration|strong="G3588"\\w* \\w only|strong="G3441"\\w*.\n';
  const JHN =
    '\\id JHN 73-JHNeng-web.usfm amostra\n\\c 1\n\\p\n\\v 1 \\w The|strong="G3588"\\w* \\w Word|strong="G3056"\\w*.\n\\v 2 \\wj “\\+w Grace|strong="G5485"\\+w*.”\\wj*\n';

  const zip = zipSync({
    "70-MATeng-web.usfm": new TextEncoder().encode(MAT),
    "71-MRKeng-web.usfm": new TextEncoder().encode(FIXTURE),
    "72-LUKeng-web.usfm": new TextEncoder().encode(LUK),
    "73-JHNeng-web.usfm": new TextEncoder().encode(JHN),
  });
  const bruto = { nome: "eng-web_usfm.zip", sha256: shaDoZip, conteudo: zip };
  const esperadoDaFixture: Esperado = {
    versiculos_40: 1,
    versiculos_41: 10,
    versiculos_42: 1,
    versiculos_43: 2,
    versiculos_total: 14,
  };

  it("infla as quatro entradas, confere o esperado e devolve o TSV com a proveniência do zip", () => {
    const r = derivarDoConjunto([bruto], { esperado: esperadoDaFixture });
    expect(r.alvo).toBe("derivados");
    expect(r.arquivos).toHaveLength(1);
    const arquivo = r.arquivos[0];
    if (!arquivo) throw new Error("derivador devolveu zero arquivos");
    expect(arquivo.caminho).toBe("web-falas.tsv");
    expect(arquivo.bruto_sha256).toBe(shaDoZip);
    const linhas = arquivo.conteudo.split("\n").filter((l) => l.length > 0);
    expect(linhas).toHaveLength(14);
    expect(linhas[0]).toBe("40001001\tjesus");
    expect(linhas[13]).toBe("43001002\tjesus");
    // Mc 5:19 presente com chave própria (a Bíblia Livre o junta em 5:18; o carregador trata, plano 17)
    expect(linhas).toContain("41005019\tparcial");
    // contagens por estado da fixture: 5 jesus, 5 parcial, 4 nao
    const estados = linhas.map((l) => l.split("\t")[1] ?? "");
    expect(estados.filter((e) => e === "jesus")).toHaveLength(5);
    expect(estados.filter((e) => e === "parcial")).toHaveLength(5);
    expect(estados.filter((e) => e === "nao")).toHaveLength(4);
  });

  it("SEM esperado injetado, lê o YAML real (3.779) e reprova a fixture (14)", () => {
    expect(() => derivarDoConjunto([bruto])).toThrow(/versiculos_41/);
  });

  it("bruto com sha256 fora do registro reprova (mutação de bruto não deriva)", () => {
    expect(() =>
      derivarDoConjunto([{ ...bruto, sha256: "f".repeat(64) }], { esperado: esperadoDaFixture }),
    ).toThrow(/versão registrada/);
  });

  it("bruto com nome que difere do registrado reprova", () => {
    expect(() =>
      derivarDoConjunto([{ ...bruto, nome: "outro.zip" }], { esperado: esperadoDaFixture }),
    ).toThrow(/difere do registrado/);
  });

  it("a entrada do zip que não existe reprova (nome conferido dentro do zip)", () => {
    const zipSemMarcos = zipSync({
      "70-MATeng-web.usfm": new TextEncoder().encode(MAT),
      "72-LUKeng-web.usfm": new TextEncoder().encode(LUK),
      "73-JHNeng-web.usfm": new TextEncoder().encode(JHN),
    });
    expect(() =>
      derivarDoConjunto([{ nome: "eng-web_usfm.zip", sha256: shaDoZip, conteudo: zipSemMarcos }], {
        esperado: esperadoDaFixture,
      }),
    ).toThrow(/71-MRKeng-web.usfm/);
  });
});

describe("ENTRADAS_EVANGELHOS", () => {
  it("são as quatro entradas dos evangelhos do zip fixado, sem repetição", () => {
    expect(ENTRADAS_EVANGELHOS.map((e) => e.entrada)).toEqual([
      "70-MATeng-web.usfm",
      "71-MRKeng-web.usfm",
      "72-LUKeng-web.usfm",
      "73-JHNeng-web.usfm",
    ]);
    expect(new Set(ENTRADAS_EVANGELHOS.map((e) => e.livro)).size).toBe(4);
  });
});
