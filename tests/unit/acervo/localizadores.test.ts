import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ConferenciaItem } from "@/components/acervo/conferencia-item";
import { ItemDeFicha, paginaFalada, paginaVisivel } from "@/components/acervo/item-de-ficha";
import { PaginaDaFicha } from "@/components/acervo/pagina-da-ficha";
import { hashDaFicha, itensDaFicha } from "@/modules/acervo/hash-ficha";
import {
  esquemaFichaYaml,
  interpretarFichaYaml,
  interpretarPagina,
  LOCALIZADORES,
} from "@/modules/acervo/schemas";
import originais from "./hashes-fichas-originais.json";

const raiz = path.resolve(import.meta.dirname, "../../..");
const fixture = interpretarFichaYaml(
  readFileSync(
    path.join(raiz, "tests/fixtures/acervo/rascunhos/fichas/obra-de-teste.yaml"),
    "utf8",
  ),
  "obra-de-teste.yaml",
);
const hash = (ficha: typeof fixture) => hashDaFicha(ficha, itensDaFicha(ficha));

describe("localizadores de ficha", () => {
  it("mantém os padrões das fichas anteriores", () => {
    expect(fixture).toMatchObject({
      nivel: "academica",
      obra_protegida: true,
      localizador: "pagina",
    });
  });

  it.each(LOCALIZADORES)("aceita %s e conserva seus identificadores", (localizador) => {
    const f = esquemaFichaYaml.parse({
      ...fixture,
      localizador,
      itens: [{ ...fixture.itens[0], pagina: "01" }],
    });
    expect(itensDaFicha(f)[0]?.pagina).toEqual(
      localizador === "pagina"
        ? { inicio: 1, fim: 1, texto: null }
        : { inicio: null, fim: null, texto: "01" },
    );
  });

  it.each(["37.34", "4.1.79", "1.2.3.4"])("aceita %s só em verbete ou secao", (pagina) => {
    for (const localizador of LOCALIZADORES) {
      const r = esquemaFichaYaml.safeParse({
        ...fixture,
        localizador,
        itens: [{ ...fixture.itens[0], pagina }],
      });
      expect(r.success).toBe(localizador === "verbete" || localizador === "secao");
      if (!r.success) {
        expect(r.error.issues[0]?.path).toEqual(["itens", 0, "pagina"]);
        expect(r.error.issues[0]?.message).toContain(
          "só é aceita com localizador verbete ou secao",
        );
      }
    }
  });

  it.each(["1.", ".1", "1..2", "a.1", "1.2.3.4.5", "4.1-2"])("recusa a forma %s", (pagina) => {
    expect(
      esquemaFichaYaml.safeParse({
        ...fixture,
        localizador: "secao",
        itens: [{ ...fixture.itens[0], pagina }],
      }).success,
    ).toBe(false);
  });

  it("interpreta faixas e valida a ordem apenas para páginas", () => {
    expect(interpretarPagina("39-53")).toEqual({ inicio: 39, fim: 53, texto: null });
    expect(
      esquemaFichaYaml.safeParse({ ...fixture, itens: [{ ...fixture.itens[0], pagina: "53-39" }] })
        .success,
    ).toBe(false);
    expect(
      esquemaFichaYaml.safeParse({
        ...fixture,
        localizador: "testemunho",
        itens: [{ ...fixture.itens[0], pagina: "53-39" }],
      }).success,
    ).toBe(true);
  });

  it("aceita item trecho sem trecho_original", () => {
    const f = esquemaFichaYaml.parse({
      ...fixture,
      itens: [
        { tipo: "trecho", texto_pt: "Descrição da leitura.", pagina: "01", confianca: "alta" },
      ],
    });
    expect(itensDaFicha(f)[0]).toMatchObject({ trecho_original: null, idioma_trecho: null });
  });

  it("exclui nível e proteção do hash e inclui o localizador semântico", () => {
    expect(hash({ ...fixture, nivel: "primaria", obra_protegida: false })).toBe(hash(fixture));
    const f = { ...fixture, itens: [{ ...fixture.itens[0], pagina: "G3107" }] } as typeof fixture;
    const hashes = LOCALIZADORES.map((localizador) => hash({ ...f, localizador }));
    expect(new Set(hashes).size).toBe(5);
  });
});

describe("apresentação do localizador", () => {
  it.each([
    ["pagina", "39", "p. 39", "página 39"],
    ["pagina", "39-53", "p. 39–53", "página 39 a 53"],
    ["pagina", "xi-xii", "p. xi–xii", "página xi a xii"],
    ["verbete", "G3107", "verbete G3107", "verbete G3107"],
    ["verbete", "37.34", "verbete 37.34", "verbete 37.34"],
    ["testemunho", "05", "testemunho 05", "testemunho 05"],
    ["secao", "4.1.79", "seção 4.1.79", "seção 4.1.79"],
    ["versiculo", "40005022", "Mateus 5:22", "Mateus, capítulo 5, versículo 22"],
    ["versiculo", "G3107", "G3107", "G3107"],
    ["versiculo", "40000022", "40000022", "40000022"],
    ["versiculo", "40999022", "40999022", "40999022"],
  ] as const)("%s %s", (localizador, texto, visivel, falada) => {
    const pagina = { ...interpretarPagina(texto, localizador), localizador };
    expect(paginaVisivel(pagina)).toBe(visivel);
    expect(paginaFalada(pagina)).toBe(falada);
    expect(paginaVisivel(pagina, localizador)).toBe(visivel);
  });

  it.each(LOCALIZADORES)("sem localizador %s não exibe rótulo vazio", (localizador) => {
    const pagina = { inicio: null, fim: null, texto: null, localizador };
    expect(paginaVisivel(pagina)).toBeNull();
    expect(paginaFalada(pagina)).toBeNull();
  });
});

it("preserva os 37 ficha_hash originais e os sha256 dos arquivos reais e do lock commitado", () => {
  const commitado = JSON.parse(
    execFileSync("git", ["show", "HEAD:data/acervo-ia.lock.json"], { cwd: raiz, encoding: "utf8" }),
  ) as { arquivos: Record<string, { sha256: string }> };
  const atual = JSON.parse(
    readFileSync(path.join(raiz, "data/acervo-ia.lock.json"), "utf8"),
  ) as typeof commitado;
  // Referência calculada com o código e o lock anteriores à inclusão dos localizadores.
  expect(Object.keys(originais)).toHaveLength(37);
  for (const [nome, antes] of Object.entries(originais)) {
    const bytes = readFileSync(path.join(raiz, "data/acervo-ia", nome));
    const ficha = interpretarFichaYaml(bytes.toString("utf8"), nome);
    expect(hash(ficha), nome).toBe(antes.ficha_hash);
    expect(createHash("sha256").update(bytes).digest("hex"), nome).toBe(antes.sha256);
    expect(atual.arquivos[nome]?.sha256, nome).toBe(antes.sha256);
    expect(commitado.arquivos[nome]?.sha256, nome).toBe(antes.sha256);
  }
});

it("renderiza o localizador na leitura e na conferência e usa o nível da Fonte", () => {
  const item = {
    id: "obra-de-teste/trecho-1",
    textoPt: "Descrição de uma leitura.",
    pagina: { inicio: null, fim: null, texto: "05", localizador: "testemunho" as const },
    trechoOriginal: null,
    idiomaTrecho: null,
  };
  const htmlItem = renderToStaticMarkup(createElement(ItemDeFicha, { item }));
  const htmlConferencia = renderToStaticMarkup(
    createElement(ConferenciaItem, {
      item: { ...item, conferidaEm: null },
      edicao: "Edição de teste",
    }),
  );
  for (const html of [htmlItem, htmlConferencia]) {
    expect(html).toContain("testemunho ");
    expect(html).toContain("05");
    expect(html).not.toContain("p. 5");
    expect(html).toContain('class="sr-only"');
  }
  const htmlFicha = renderToStaticMarkup(
    createElement(PaginaDaFicha, {
      ficha: {
        slug: "obra-de-teste",
        titulo: "Obra de teste",
        autor: null,
        ano: 2001,
        editora: null,
        edicaoConsultada: "Edição de teste",
        tesePt: "Descrição de teste.",
        limitesPt: null,
        idiomaTrechos: "pt",
        nivel: "primaria",
        situacao: { tipo: "revisada-ia" },
        argumentos: [],
        trechos: [item],
        credito: null,
      },
    }),
  );
  expect(htmlFicha).toContain("Fonte primária");
  expect(htmlFicha).not.toContain("Pesquisa acadêmica");
});
