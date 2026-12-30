import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import {
  esquemaNota,
  esquemaNotasDoTema,
  esquemaTemas,
  TETO_DE_NOTAS,
} from "@/modules/temas/esquema";
import { ehTemaPublico, TEMAS_PUBLICOS } from "@/modules/temas/publicos";

const PASTA = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
  "fixtures",
  "temas",
);
const lerYaml = (nome: string) => parse(readFileSync(path.join(PASTA, nome), "utf8"));
const arquivo = () => lerYaml("tema-de-teste.yaml");
const notaDe = (id: string) => arquivo().notas.find((n: { id: string }) => n.id === id);

const erros = (r: {
  success: boolean;
  error?: { issues: { path: PropertyKey[]; message: string }[] };
}) => (r.error?.issues ?? []).map((i) => `${i.path.join(".")}: ${i.message}`).join("\n");

describe("contrato dos arquivos de Temas", () => {
  it("aceita o Tema e o arquivo de notas de teste, com a nota pendente sem conferência", () => {
    expect(esquemaTemas.parse(lerYaml("temas.yaml"))).toHaveLength(1);
    const a = esquemaNotasDoTema.parse(arquivo());
    expect(a.notas).toHaveLength(3);
    expect(a.notas.find((n) => n.id === "nota-pendente-teste")?.conferencia).toBeNull();
    expect(a.notas.find((n) => n.id === "nota-palavra-teste")?.conferencia?.veredito).toBe(
      "sustenta",
    );
  });

  it("nota de palavra sem termo é recusada, e a de variante sem testemunho também", () => {
    const palavra = { ...notaDe("nota-palavra-teste"), termo: null };
    expect(erros(esquemaNota.safeParse(palavra))).toContain("termo");
    const variante = { ...notaDe("nota-variante-teste"), testemunhos: [] };
    expect(erros(esquemaNota.safeParse(variante))).toContain("testemunhos");
    // Controle positivo: as originais passam.
    expect(esquemaNota.safeParse(notaDe("nota-palavra-teste")).success).toBe(true);
    expect(esquemaNota.safeParse(notaDe("nota-variante-teste")).success).toBe(true);
  });

  it("recusa termo na variante, testemunho na palavra e eco sem termo", () => {
    expect(
      esquemaNota.safeParse({ ...notaDe("nota-variante-teste"), termo: "λόγος" }).success,
    ).toBe(false);
    expect(
      esquemaNota.safeParse({
        ...notaDe("nota-palavra-teste"),
        testemunhos: [{ sigla: "01", nome: "x", leitura: "traz" }],
      }).success,
    ).toBe(false);
  });

  it("conferente do mesmo fornecedor de quem propôs é recusado", () => {
    const a = arquivo();
    a.notas[0].conferencia.fornecedor = a.proposta.fornecedor;
    expect(erros(esquemaNotasDoTema.safeParse(a))).toContain("mesmo fornecedor");
    const g = arquivo();
    g.glossario.conferencia.fornecedor = g.proposta.fornecedor;
    expect(erros(esquemaNotasDoTema.safeParse(g))).toContain("glossario.conferencia");
  });

  it("recusa nota sem Citação, id repetido e campo desconhecido", () => {
    const sem = { ...notaDe("nota-palavra-teste"), citacoes: [] };
    expect(erros(esquemaNota.safeParse(sem))).toContain("ao menos uma Citação");
    const a = arquivo();
    a.notas[1].id = a.notas[0].id;
    expect(erros(esquemaNotasDoTema.safeParse(a))).toContain("id repetido");
    expect(esquemaNota.safeParse({ ...notaDe("nota-palavra-teste"), extra: 1 }).success).toBe(
      false,
    );
  });

  it("recusa Grau fora da lista e lema fora de NFC", () => {
    expect(
      esquemaNota.safeParse({ ...notaDe("nota-palavra-teste"), grau: "certeza-absoluta" }).success,
    ).toBe(false);
    // "ά" decomposto (alfa + acento combinante).
    const nfd = "μακάριος";
    expect(nfd).not.toBe(nfd.normalize("NFC"));
    expect(erros(esquemaNota.safeParse({ ...notaDe("nota-palavra-teste"), termo: nfd }))).toContain(
      "NFC",
    );
  });

  it("recusa texto com HTML, Markdown ou endereço, e passa o texto puro", () => {
    for (const ruim of ["<b>x</b>", "veja **isto**", "[a](b)", "em https://exemplo.org", "`x`"]) {
      expect(
        esquemaNota.safeParse({ ...notaDe("nota-palavra-teste"), texto: ruim }).success,
        ruim,
      ).toBe(false);
    }
    expect(
      esquemaNota.safeParse({ ...notaDe("nota-palavra-teste"), texto: "Texto puro, com acento." })
        .success,
    ).toBe(true);
  });

  it("respeita os tetos de tamanho de título, resumo e texto", () => {
    const base = notaDe("nota-palavra-teste");
    expect(esquemaNota.safeParse({ ...base, titulo: "x".repeat(121) }).success).toBe(false);
    expect(esquemaNota.safeParse({ ...base, resumo: "x".repeat(241) }).success).toBe(false);
    expect(esquemaNota.safeParse({ ...base, texto: "x".repeat(1201) }).success).toBe(false);
    expect(esquemaNota.safeParse({ ...base, texto: "x".repeat(1200) }).success).toBe(true);
  });

  it("valida a Citação por alvo: trecho de parágrafo curto, trecho sem idioma, passagem sem edição", () => {
    const base = notaDe("nota-palavra-teste");
    const com = (c: unknown) => esquemaNota.safeParse({ ...base, citacoes: [c] }).success;
    expect(com({ alvo: "paragrafo", fonte: "x", ref: "p-1", trecho: "curto", idioma: "en" })).toBe(
      false,
    );
    expect(com({ alvo: "ficha", ficha: "x", item: "trecho-1", trecho: "makarios" })).toBe(false);
    expect(com({ alvo: "ficha", ficha: "x", item: "trecho-0" })).toBe(false);
    expect(com({ alvo: "passagem", referencia: "Mt 5:3" })).toBe(false);
    expect(com({ alvo: "passagem", referencia: "Mt 5:3", edicao: "tr" })).toBe(true);
    expect(com({ alvo: "ficha", ficha: "x", item: "argumento-2" })).toBe(true);
  });

  it("recusa nome de modelo com janela de contexto", () => {
    const a = arquivo();
    a.proposta.modelo = "Claude Fable 5 (1M context)";
    expect(esquemaNotasDoTema.safeParse(a).success).toBe(false);
  });

  it(`o teto é ${TETO_DE_NOTAS}: a 20ª passa e a 21ª é recusada`, () => {
    const modelo = notaDe("nota-pendente-teste");
    const com = (n: number) => {
      const a = arquivo();
      a.notas = Array.from({ length: n }, (_, i) => ({ ...modelo, id: `nota-${i}` }));
      return esquemaNotasDoTema.safeParse(a).success;
    };
    expect(TETO_DE_NOTAS).toBe(20);
    expect(com(20)).toBe(true);
    expect(com(21)).toBe(false);
  });

  it("recusa Estudo repetido e Tema repetido na estrutura", () => {
    const t = lerYaml("temas.yaml");
    expect(esquemaTemas.safeParse([{ ...t[0], estudos: ["a", "a"] }]).success).toBe(false);
    expect(esquemaTemas.safeParse([t[0], t[0]]).success).toBe(false);
  });
});

describe("Temas públicos", () => {
  it("só o Sermão do Monte, e id de fora não passa", () => {
    expect(TEMAS_PUBLICOS).toEqual(["sermao-do-monte"]);
    expect(ehTemaPublico("sermao-do-monte")).toBe(true);
    expect(ehTemaPublico("tema-de-teste")).toBe(false);
    expect(ehTemaPublico("../etc")).toBe(false);
    expect(ehTemaPublico("constructor")).toBe(false);
  });
});
