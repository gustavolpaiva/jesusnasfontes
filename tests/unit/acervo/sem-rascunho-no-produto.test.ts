import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { verificarPublicacaoIa } from "../../../scripts/acervo/publicacao-ia";

// D-17 (emendado por D-25 e D-26, plano 02-28): o rascunho de ficha de trabalho nunca viaja no produto. Aqui o que se prova:
// não existe a pasta de fichas em `content/acervo/`; nenhum YAML sob `content/acervo/` traz a chave de estado de ficha; as chaves
// de estado e de origem de ficha só aparecem sob `data/acervo-ia/fichas` (os arquivos versionados que o build carrega); todo arquivo
// de `data/acervo-ia` está no lock; e a carta de neutralidade continua não publicada. Quem carrega rascunho de trabalho aponta uma
// pasta de FORA (`--fichas`), que o carregador exige. O gabarito nunca entra no produto (D-21).

const RAIZ = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const CONTEUDO_ACERVO = path.join(RAIZ, "content", "acervo");
const temporarios: string[] = [];
afterAll(() => {
  for (const d of temporarios) rmSync(d, { recursive: true, force: true });
});

function yamlsDe(pasta: string): string[] {
  let entradas: import("node:fs").Dirent[];
  try {
    entradas = readdirSync(pasta, { withFileTypes: true });
  } catch (erro) {
    if ((erro as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw erro;
  }
  return entradas.flatMap((e) =>
    e.isDirectory()
      ? yamlsDe(path.join(pasta, e.name))
      : /\.ya?ml$/.test(e.name)
        ? [path.join(pasta, e.name)]
        : [],
  );
}

/** Arquivos YAML sob a pasta que trazem a chave de estado ou de origem de rascunho de ficha. */
function comChaveDeFicha(pasta: string): string[] {
  return yamlsDe(pasta).filter((arquivo) =>
    /^(estado|origem_do_rascunho)\s*:/m.test(readFileSync(arquivo, "utf8")),
  );
}

describe("nenhum rascunho de ficha no repositório do produto, fora dos arquivos versionados e travados", () => {
  it("não existe content/acervo/fichas", () => {
    let existe = true;
    try {
      readdirSync(path.join(CONTEUDO_ACERVO, "fichas"));
    } catch (erro) {
      if ((erro as NodeJS.ErrnoException).code !== "ENOENT") throw erro;
      existe = false;
    }
    expect(existe).toBe(false);
  });

  it("nenhum YAML sob content/acervo tem a chave de estado de ficha", () => {
    expect(comChaveDeFicha(CONTEUDO_ACERVO)).toEqual([]);
  });

  it("controle negativo: o detector acusa um YAML de ficha posto na pasta", () => {
    const pasta = mkdtempSync(path.join(tmpdir(), "jnf-sem-rascunho-"));
    temporarios.push(pasta);
    mkdirSync(path.join(pasta, "fichas"));
    writeFileSync(path.join(pasta, "fichas", "x.yaml"), "slug: x\nestado: rascunho\n");
    writeFileSync(path.join(pasta, "fonte.yaml"), "slug: y\ntipo_texto: integral\n");
    expect(comChaveDeFicha(pasta).map((a) => path.basename(a))).toEqual(["x.yaml"]);
    expect(yamlsDe(pasta)).toHaveLength(2);
  });

  it("as chaves de estado e de origem de ficha só aparecem sob data/acervo-ia/fichas, e todo arquivo de data/acervo-ia está no lock", () => {
    const dados = path.join(RAIZ, "data");
    const comChave = comChaveDeFicha(dados).map((a) => path.relative(dados, a));
    expect(comChave.length).toBeGreaterThan(0);
    expect(comChave.every((a) => a.startsWith(path.join("acervo-ia", "fichas") + path.sep))).toBe(
      true,
    );
    // Todo arquivo de data/acervo-ia está no lock (o lock confere sha256, bytes e orçamento).
    expect(() => verificarPublicacaoIa()).not.toThrow();
    expect(comChaveDeFicha(path.join(RAIZ, "src"))).toEqual([]);
    expect(comChaveDeFicha(path.join(RAIZ, "content"))).toEqual([]);
  });

  it("a carta de neutralidade continua não publicada, e o gabarito nunca entra no produto", () => {
    expect(existsSync(path.join(CONTEUDO_ACERVO, "carta-de-neutralidade.md"))).toBe(false);
    // O gabarito (o texto reservado de avaliação) nunca entra em data/, src/ nem content/; as fixtures de teste do validador
    // (nomes já cobertos pelo teste de caminhos de `validar-gabarito.test.ts`) são outra coisa.
    for (const pasta of ["data", "src", "content"])
      expect(
        yamlsDe(path.join(RAIZ, pasta)).filter((a) =>
          /gabarito|rascunho-fase2/i.test(path.basename(a)),
        ),
        pasta,
      ).toEqual([]);
  });
});
