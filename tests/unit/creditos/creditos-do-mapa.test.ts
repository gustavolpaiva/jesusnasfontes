import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { parse, stringify } from "yaml";
import { montarCreditos } from "@/modules/creditos/creditos";

// Créditos do Mapa (ACER-12, D-07, plano 03-49): a seção "Dados do Mapa" nasce do registro `data/datasets.yaml`
// (campo `usado_em`), nunca escrita à mão, e a entrada dos textos escritos por IA nasce de
// `data/creditos-proprios.yaml`. Nenhuma licença, autor ou endereço é redigitado aqui: tudo o que o teste compara
// vem do registro lido.

type Dataset = {
  nome: string;
  autores: string[];
  licenca: string;
  url_licenca: string;
  fonte: string;
  commit: string;
  data_versao: string;
  credito_literal?: string;
  alteracoes: string;
  usado_em?: string[];
  revisao?: number;
};
type Proprios = {
  licencas: Record<string, string>;
  entradas: {
    nome: string;
    autores: string[];
    licenca: string;
    versao: string;
    alteracoes: string;
    usado_em?: string[];
  }[];
};

const registro = (arquivo: string) => parse(readFileSync(join("data", arquivo), "utf8"));
const datasets = registro("datasets.yaml") as Record<string, Dataset>;
const proprios = registro("creditos-proprios.yaml") as Proprios;

// A ordem fixa da seção (UI-SPEC tela 8): os ids do registro, na ordem em que a página os mostra.
const ORDEM_DO_MAPA = [
  "theographic",
  "openbible-referencias",
  "web-fala-de-jesus",
  "macula-sblgnt",
  "harmonia-robertson",
];
const NOME_DA_ENTRADA_DE_IA = "Textos escritos por IA no Mapa";

const dataBrasileira = (iso: string) => iso.split("-").reverse().join("/");

const pastas: string[] = [];
afterEach(() => {
  for (const p of pastas.splice(0)) rmSync(p, { recursive: true, force: true });
});
function copiaDosRegistros(): string {
  const pasta = mkdtempSync(join(tmpdir(), "jnf-creditos-mapa-"));
  pastas.push(pasta);
  for (const a of [
    "datasets.yaml",
    "tipografia.yaml",
    "creditos-proprios.yaml",
    "acervo-origens.yaml",
  ])
    cpSync(join("data", a), join(pasta, a));
  return pasta;
}
/** Regrava o `datasets.yaml` da cópia depois de o teste adulterar o registro. */
function adulterarDatasets(pasta: string, mexer: (d: Record<string, Dataset>) => void) {
  const d = parse(readFileSync(join(pasta, "datasets.yaml"), "utf8")) as Record<string, Dataset>;
  mexer(d);
  writeFileSync(join(pasta, "datasets.yaml"), stringify(d));
}

const entradas = montarCreditos();
const doMapa = entradas.filter((e) => e.grupo === "mapa");
const deIa = entradas.filter((e) => e.grupo === "mapa-ia");
const porNome = (nome: string) => entradas.find((e) => e.nome === nome);
const doConjunto = (id: string) => porNome((datasets[id] as Dataset).nome);

describe("a seção Dados do Mapa nasce do campo usado_em do registro", () => {
  it("o registro marca exatamente os cinco conjuntos do Mapa, e só eles, com `usado_em: [mapa]`", () => {
    const marcados = Object.entries(datasets)
      .filter(([, d]) => d.usado_em?.includes("mapa"))
      .map(([id]) => id);
    expect(marcados).toEqual(ORDEM_DO_MAPA);
    // A Bíblia Livre é do texto bíblico, não do Mapa.
    expect(datasets["biblia-livre"]?.usado_em?.includes("mapa") ?? false).toBe(false);
  });

  it("devolve exatamente os cinco, nesta ordem: Theographic, OpenBible, World English Bible, MACULA e SBLGNT, Harmonia de Robertson", () => {
    expect(doMapa.map((e) => e.nome)).toEqual(ORDEM_DO_MAPA.map((id) => datasets[id]?.nome));
    expect(doMapa).toHaveLength(5);
    // Nomes conferidos pela lista do plano, para a ordem não depender só do arquivo lido.
    expect(doMapa.map((e) => e.nome.split(/[ —,(]/)[0])).toEqual([
      "Theographic",
      "OpenBible",
      "World",
      "MACULA",
      "A",
    ]);
  });

  it("a Bíblia Livre segue entre as entradas gerais, com o link da árvore do commit como sempre", () => {
    const biblia = datasets["biblia-livre"] as Dataset;
    const e = porNome(biblia.nome);
    expect(e?.grupo).toBe("geral");
    expect(e?.versao).toBe(
      `Edição n4, commit ${biblia.commit.slice(0, 7)}, de ${dataBrasileira(biblia.data_versao)}`,
    );
    expect(e?.urlOrigem).toBe(`${biblia.fonte}/tree/${biblia.commit}`);
  });

  it("a ordem na página: gerais, Textos do Acervo, Dados do Mapa e, por último, os textos de IA do Mapa", () => {
    const grupos = entradas.map((e) => e.grupo);
    const ultimo = (g: string) => grupos.lastIndexOf(g as (typeof grupos)[number]);
    const primeiro = (g: string) => grupos.indexOf(g as (typeof grupos)[number]);
    expect(ultimo("geral")).toBeLessThan(primeiro("acervo"));
    expect(ultimo("acervo")).toBeLessThan(primeiro("mapa"));
    expect(ultimo("mapa")).toBeLessThan(primeiro("mapa-ia"));
    expect(entradas.at(-1)?.nome).toBe(NOME_DA_ENTRADA_DE_IA);
  });

  it("autores, licença, endereço da licença, alterações e crédito literal vêm do registro, sem retoque", () => {
    for (const id of ORDEM_DO_MAPA) {
      const d = datasets[id] as Dataset;
      const e = doConjunto(id);
      expect(e, id).toBeDefined();
      expect(e?.autores.join(" "), id).toContain(d.autores[0]);
      expect(e?.licenca, id).toBe(d.licenca);
      expect(e?.urlLicenca, id).toBe(d.url_licenca);
      expect(e?.alteracoes, id).toBe(d.alteracoes);
      expect(e?.creditoLiteral, id).toBe(d.credito_literal ?? null);
      expect(e?.usadoEm, id).toEqual([]);
    }
  });

  it("o crédito literal do MACULA aparece inteiro, com a frase que a licença exige", () => {
    const d = datasets["macula-sblgnt"] as Dataset;
    const e = doConjunto("macula-sblgnt");
    expect(e?.creditoLiteral).toBe(d.credito_literal);
    expect(e?.creditoLiteral).toContain(
      "MACULA Greek Linguistic Datasets, available at https://github.com/Clear-Bible/macula-greek/",
    );
  });

  it("o World English Bible usa o crédito literal do registro, que diz que o nome é marca da eBible.org", () => {
    const e = doConjunto("web-fala-de-jesus");
    expect(e?.creditoLiteral).toBe((datasets["web-fala-de-jesus"] as Dataset).credito_literal);
    expect(e?.creditoLiteral).toMatch(/marca da eBible\.org/);
  });
});

describe("versão e endereço do conjunto que tem commit e dos que não têm", () => {
  it("Theographic e MACULA têm commit do GitHub: 'commit <7>, de <data>' e o link da árvore do commit", () => {
    for (const id of ["theographic", "macula-sblgnt"]) {
      const d = datasets[id] as Dataset;
      const e = doConjunto(id);
      expect(e?.versao, id).toBe(
        `commit ${d.commit.slice(0, 7)}, de ${dataBrasileira(d.data_versao)}`,
      );
      expect(e?.urlOrigem, id).toBe(`${d.fonte}/tree/${d.commit}`);
    }
  });

  it("OpenBible e Robertson não têm commit: a versão é a data e o link é o endereço da origem, sem /tree/", () => {
    for (const id of ["openbible-referencias", "harmonia-robertson"]) {
      const d = datasets[id] as Dataset;
      const e = doConjunto(id);
      expect(e?.versao, id).toBe(dataBrasileira(d.data_versao));
      expect(e?.versao, id).not.toMatch(/commit/);
      expect(e?.urlOrigem, id).toBe(d.fonte);
      expect(e?.urlOrigem, id).not.toContain("/tree/");
    }
    // A data que o registro guarda é a que a página mostra.
    expect(doConjunto("openbible-referencias")?.versao).toBe("23/11/2026");
    expect(doConjunto("harmonia-robertson")?.versao).toBe("12/11/2023");
  });

  it("o World English Bible guarda o início do sha256 do arquivo: 'sha256 <12 hex> do arquivo, de <data>' e o endereço da origem", () => {
    const d = datasets["web-fala-de-jesus"] as Dataset;
    const e = doConjunto("web-fala-de-jesus");
    expect(d.commit).toMatch(/^[0-9a-f]{12}$/);
    expect(e?.versao).toBe(`sha256 ${d.commit} do arquivo, de ${dataBrasileira(d.data_versao)}`);
    expect(e?.versao).not.toMatch(/commit/);
    expect(e?.urlOrigem).toBe(d.fonte);
    expect(e?.urlOrigem).not.toContain("/tree/");
  });
});

describe("os textos escritos por IA no Mapa têm entrada própria, sob a licença do conteúdo do projeto", () => {
  it("uma entrada, marcada `usado_em: [mapa]` em creditos-proprios.yaml, sob CC BY-SA 4.0 com o endereço da licença", () => {
    const doRegistro = proprios.entradas.filter((p) => p.usado_em?.includes("mapa"));
    expect(doRegistro.map((p) => p.nome)).toEqual([NOME_DA_ENTRADA_DE_IA]);
    expect(deIa).toHaveLength(1);
    const [e] = deIa;
    const conteudo = proprios.entradas.find((p) => p.nome === "Conteúdo dos Estudos");
    // A mesma licença do conteúdo do projeto (content/LICENSE), não uma nova.
    expect(e?.licenca).toBe(conteudo?.licenca);
    expect(e?.licenca).toBe("CC BY-SA 4.0");
    expect(e?.urlLicenca).toBe(proprios.licencas["CC BY-SA 4.0"]);
    expect(readFileSync("content/LICENSE", "utf8")).toContain(
      "Attribution-ShareAlike 4.0 International",
    );
    expect(e?.usadoEm).toEqual([]);
  });

  it("diz o que são (Temas, dicionário de palavras, nomes e títulos em português, seções transcritas, glossário) e que nenhum foi revisado por pessoa", () => {
    const e = deIa[0];
    const texto = `${e?.alteracoes ?? ""}`.toLowerCase();
    for (const parte of [
      "temas",
      "dicionário de palavras",
      "nomes e títulos em português",
      "seções",
      "glossário",
      "ia",
    ])
      expect(texto, parte).toContain(parte);
    expect(texto).toMatch(/não (foram|é|são) revisad/);
    expect(e?.autores.join(" ")).not.toMatch(/@/);
  });
});

describe("o registro do Mapa fora do contrato derruba a geração (o build)", () => {
  it("controle positivo: a cópia intacta dos registros gera as mesmas entradas", () => {
    const pasta = copiaDosRegistros();
    expect(montarCreditos({ diretorio: pasta })).toEqual(entradas);
  });

  it("conjunto do Mapa com campo faltando reprova: licença, endereço da licença, autores, alterações, versão", () => {
    for (const campo of [
      "licenca",
      "url_licenca",
      "autores",
      "alteracoes",
      "data_versao",
      "commit",
      "fonte",
    ] as const) {
      const pasta = copiaDosRegistros();
      adulterarDatasets(pasta, (d) => {
        delete (d["openbible-referencias"] as Partial<Dataset>)[campo];
      });
      expect(() => montarCreditos({ diretorio: pasta }), campo).toThrow();
    }
  });

  it("valor de `usado_em` fora do vocabulário (bibliaLivre, acervo, mapa) reprova", () => {
    const pasta = copiaDosRegistros();
    adulterarDatasets(pasta, (d) => {
      (d.theographic as Dataset).usado_em = ["mapas"];
    });
    expect(() => montarCreditos({ diretorio: pasta })).toThrow();
  });

  it("tirar o `usado_em` de um conjunto o tira da seção do Mapa (a seção é gerada, nunca escrita à mão)", () => {
    const pasta = copiaDosRegistros();
    adulterarDatasets(pasta, (d) => {
      delete (d["web-fala-de-jesus"] as Partial<Dataset>).usado_em;
    });
    const semWeb = montarCreditos({ diretorio: pasta });
    const nomes = semWeb.filter((e) => e.grupo === "mapa").map((e) => e.nome);
    expect(nomes).toEqual(
      ORDEM_DO_MAPA.filter((id) => id !== "web-fala-de-jesus").map((id) => datasets[id]?.nome),
    );
  });

  it("conjunto novo com `usado_em: [mapa]` aparece na seção sem código novo", () => {
    const pasta = copiaDosRegistros();
    adulterarDatasets(pasta, (d) => {
      d["conjunto-novo"] = {
        ...(d["openbible-referencias"] as Dataset),
        nome: "Conjunto novo do Mapa",
      };
    });
    const com = montarCreditos({ diretorio: pasta });
    expect(com.filter((e) => e.grupo === "mapa").map((e) => e.nome)).toEqual([
      ...ORDEM_DO_MAPA.map((id) => datasets[id]?.nome),
      "Conjunto novo do Mapa",
    ]);
  });
});

describe("quem edita uma entrada de datasets.yaml sobe a `revisao` dela (contrato do crédito, plano 03-16)", () => {
  it("as cinco entradas do Mapa carregam `revisao` acima de 1: a marca `usado_em` nasceu depois da primeira gravação do crédito", () => {
    for (const id of ORDEM_DO_MAPA) expect(datasets[id]?.revisao, id).toBeGreaterThanOrEqual(2);
  });
});
