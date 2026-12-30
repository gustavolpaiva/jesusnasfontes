import { copyFile, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { parse, stringify } from "yaml";
import { lerPasta } from "../../../scripts/content/esquema";
import {
  type ContextoTemas,
  type DadosTemas,
  executarValidacao,
  lerTemas,
  RAIZ_PADRAO,
  validarDados,
} from "../../../scripts/temas/validar";
import { esquemaNotasDoTema, esquemaTemas } from "../../../src/modules/temas/esquema";

function item<T>(lista: readonly T[], indice: number): T {
  const valor = lista[indice];
  if (valor === undefined) throw new Error("fixture incompleta");
  return valor;
}

const pastas: string[] = [];
async function dados(): Promise<DadosTemas> {
  const fixture = path.join(RAIZ_PADRAO, "tests/fixtures/temas");
  const temas = esquemaTemas.parse(parse(await readFile(path.join(fixture, "temas.yaml"), "utf8")));
  const arquivo = esquemaNotasDoTema.parse(
    parse(await readFile(path.join(fixture, "tema-de-teste.yaml"), "utf8")),
  );
  item(temas, 0).id = "sermao-do-monte";
  item(temas, 0).nome = "Sermão do Monte";
  arquivo.tema = "sermao-do-monte";
  return { temas, arquivos: [arquivo] };
}
const contexto = (): ContextoTemas => ({
  estudos: new Set(["estudo-um", "estudo-dois"]),
  vocabulario: [{ id: "sermao-do-monte", nome_pt: "Sermão do Monte" }],
  ficha: async (slug, item) => slug === "obra-de-teste" && item === "trecho-1",
  paragrafo: async (fonte, ref) =>
    fonte === "obra-de-teste" && ref === "p-1"
      ? "O texto literal do paragrafo de teste está aqui."
      : undefined,
});

async function raiz(): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), "jnf-temas-validar-"));
  pastas.push(dir);
  await symlink(path.join(RAIZ_PADRAO, "content"), path.join(dir, "content"), "dir");
  await mkdir(path.join(dir, "data"));
  await symlink(path.join(RAIZ_PADRAO, "data/mapa-ia"), path.join(dir, "data/mapa-ia"), "dir");
  return dir;
}
afterEach(async () => {
  await Promise.all(pastas.splice(0).map((p) => rm(p, { recursive: true, force: true })));
});

describe("validação dos Temas", () => {
  it("valida as fixtures com alvos existentes e os arquivos reais sem notas", async () => {
    await expect(validarDados(await dados(), contexto())).resolves.toHaveProperty(
      "arquivos.length",
      1,
    );
    const reais = await lerTemas();
    expect(reais.temas[0]?.id).toBe("sermao-do-monte");
    const linhas: string[] = [];
    expect(await executarValidacao([], (linha) => linhas.push(linha))).toBe(0);
    expect(linhas[0]).toMatch(/^válido: temas=1 notas=\d+$/);
    const conteudo = await lerPasta(path.join(RAIZ_PADRAO, "content"));
    expect(reais.temas[0]?.estudos).toEqual(
      conteudo.estudos
        .filter((e) => e.frontMatter.grupo === "O Sermão do Monte")
        .map((e) => e.frontMatter.slug),
    );
  });

  it("lê fichas e derivados no disco e reprova item ausente ou trecho alterado", async () => {
    const dir = await raiz();
    const fichas = path.join(dir, "data/acervo-ia/fichas");
    const derivados = path.join(dir, "data/acervo-derivados");
    const notas = path.join(dir, "data/temas-ia/notas.yaml");
    await mkdir(fichas, { recursive: true });
    await mkdir(derivados);
    await mkdir(path.dirname(notas));
    await copyFile(
      path.join(RAIZ_PADRAO, "tests/fixtures/acervo/rascunhos/fichas/obra-de-teste.yaml"),
      path.join(fichas, "obra-de-teste.yaml"),
    );
    await writeFile(
      path.join(derivados, "obra-de-teste.json"),
      JSON.stringify({
        versao_formato: 1,
        slug: "obra-de-teste",
        idioma: "en",
        origem_id: "origem-teste",
        origem_sha256: "0".repeat(64),
        gerado_por: "teste",
        secoes: [
          {
            slug: "secao",
            ordem: 1,
            titulo: "Seção sintética",
            paragrafos: [{ ref: "p-1", texto: "texto literal do paragrafo de teste" }],
          },
        ],
      }),
    );
    const a = item((await dados()).arquivos, 0);
    await writeFile(notas, stringify(a));
    await expect(lerTemas(dir)).resolves.toHaveProperty("arquivos.length", 1);
    const citacao = item(item(a.notas, 0).citacoes, 0);
    if (citacao.alvo !== "ficha") throw new Error("fixture sem ficha");
    citacao.item = "trecho-99";
    await writeFile(notas, stringify(a));
    await expect(lerTemas(dir)).rejects.toThrow("ficha ou item");
    citacao.item = "trecho-1";
    const paragrafo = item(item(a.notas, 1).citacoes, 0);
    if (paragrafo.alvo !== "paragrafo") throw new Error("fixture sem parágrafo");
    paragrafo.trecho = "Trecho alterado que não existe no parágrafo.";
    await writeFile(notas, stringify(a));
    await expect(lerTemas(dir)).rejects.toThrow("trecho literal");
  });

  it.each([false, true])("aceita pasta de notas ausente ou vazia (vazia=%s)", async (vazia) => {
    const dir = await raiz();
    if (vazia) await mkdir(path.join(dir, "data/temas-ia"));
    expect((await lerTemas(dir)).arquivos).toEqual([]);
    const linhas: string[] = [];
    expect(await executarValidacao(["--dir", dir], (l) => linhas.push(l))).toBe(0);
    expect(linhas).toEqual(["válido: temas=1 notas=0"]);
  });

  it("reprova forma estrita e Tema fora da lista pública", async () => {
    const d = await dados();
    Object.assign(item(item(d.arquivos, 0).notas, 0), { transliteracao: "makarios" });
    await expect(validarDados(d, contexto())).rejects.toThrow("forma");
    const outro = await dados();
    item(outro.temas, 0).id = "tema-privado";
    await expect(validarDados(outro, contexto())).rejects.toThrow("públicos");
  });

  it("reprova Tema desconhecido, identidade divergente e Estudo ausente", async () => {
    const d = await dados();
    item(d.arquivos, 0).tema = "outro-tema";
    await expect(validarDados(d, contexto())).rejects.toThrow("inexistente");
    await expect(validarDados(await dados(), { ...contexto(), vocabulario: [] })).rejects.toThrow(
      "identidade",
    );
    await expect(
      validarDados(await dados(), { ...contexto(), estudos: new Set() }),
    ).rejects.toThrow("Estudo");
  });

  it("reprova ids repetidos e arquivos duplicados do mesmo Tema", async () => {
    const d = await dados();
    item(d.arquivos, 0).notas.push(item(item(d.arquivos, 0).notas, 0));
    await expect(validarDados(d, contexto())).rejects.toThrow();
    const duplicado = await dados();
    duplicado.arquivos.push(structuredClone(item(duplicado.arquivos, 0)));
    await expect(validarDados(duplicado, contexto())).rejects.toThrow("mais de um arquivo");
  });

  it("aplica o teto somando arquivos, inclusive notas pendentes", async () => {
    const d = await dados();
    const base = item(d.arquivos, 0);
    const nota = item(base.notas, 2);
    d.arquivos = [11, 10].map((quantidade, arquivo) => ({
      ...base,
      notas: Array.from({ length: quantidade }, (_, i) => ({
        ...nota,
        id: `nota-${arquivo}-${i}`,
      })),
    }));
    await expect(validarDados(d, contexto())).rejects.toThrow("20 notas no total");
    d.arquivos = [
      { ...base, notas: Array.from({ length: 21 }, (_, i) => ({ ...nota, id: `nota-${i}` })) },
    ];
    await expect(validarDados(d, contexto())).rejects.toThrow();
  });

  it.each(["versiculo", "passagem"])(
    "reprova referência inválida e descontínua em %s",
    async (campo) => {
      for (const referencia of ["não é referência", "Mt 5:3; Lc 6:20"]) {
        const d = await dados();
        const n = item(item(d.arquivos, 0).notas, 0);
        if (campo === "versiculo") n.versiculo = referencia;
        else n.citacoes = [{ alvo: "passagem", referencia, edicao: "tr" }];
        await expect(validarDados(d, contexto())).rejects.toThrow("referência inválida");
      }
    },
  );

  it("confere ficha, item, parágrafo e trecho literal normalizando espaços", async () => {
    await expect(
      validarDados(await dados(), { ...contexto(), ficha: async () => false }),
    ).rejects.toThrow("ficha ou item");
    await expect(
      validarDados(await dados(), { ...contexto(), paragrafo: async () => undefined }),
    ).rejects.toThrow("parágrafo");
    await expect(
      validarDados(await dados(), { ...contexto(), paragrafo: async () => "Um texto diferente." }),
    ).rejects.toThrow("literal");
    await expect(
      validarDados(await dados(), {
        ...contexto(),
        paragrafo: async () => "texto   literal do\nparagrafo de teste",
      }),
    ).resolves.toBeDefined();
  });

  it("--hash imprime somente id e hash, sem revelar texto; erro de YAML sai 1", async () => {
    const dir = await raiz();
    await mkdir(path.join(dir, "data/temas-ia"));
    const d = await dados();
    const a = item(d.arquivos, 0);
    a.notas = [item(a.notas, 2)];
    await writeFile(path.join(dir, "data/temas-ia/notas.yaml"), stringify(a));
    const linhas: string[] = [];
    expect(await executarValidacao(["--dir", dir, "--hash"], (l) => linhas.push(l))).toBe(0);
    expect(linhas[0]).toMatch(/^nota-pendente-teste [a-f0-9]{64}$/);
    expect(linhas.join("\n")).not.toContain(item(a.notas, 0).texto);
    await writeFile(path.join(dir, "data/temas-ia/notas.yaml"), "[yaml: quebrado");
    expect(await executarValidacao(["--dir", dir], (l) => linhas.push(l))).toBe(1);
    expect(linhas.at(-1)).toBe("arquivo YAML ausente ou ilegível");
  });
});
