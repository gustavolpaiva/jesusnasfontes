import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import {
  esquemaNotasDoTema,
  hashDaNota,
  hashDoGlossario,
  type NotaDoArquivo,
} from "@/modules/temas/esquema";

const PASTA = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
  "fixtures",
  "temas",
);
const notas = () =>
  esquemaNotasDoTema.parse(parse(readFileSync(path.join(PASTA, "tema-de-teste.yaml"), "utf8")))
    .notas;
const nota = (id: string): NotaDoArquivo => {
  const n = notas().find((x) => x.id === id);
  if (!n) throw new Error(id);
  return n;
};

describe("hashDaNota", () => {
  it("bate com o hash carimbado nas notas conferidas da fixture", () => {
    for (const n of notas()) {
      if (n.conferencia) expect(hashDaNota(n), n.id).toBe(n.conferencia.hash);
    }
  });

  it("é sha256 em hexadecimal e é estável", () => {
    const n = nota("nota-palavra-teste");
    expect(hashDaNota(n)).toMatch(/^[0-9a-f]{64}$/);
    expect(hashDaNota(n)).toBe(hashDaNota(structuredClone(n)));
  });

  it("mudar o texto, o Grau, uma Citação ou um testemunho muda o hash", () => {
    const n = nota("nota-variante-teste");
    const h = hashDaNota(n);
    expect(hashDaNota({ ...n, texto: `${n.texto} Mais uma frase.` })).not.toBe(h);
    expect(hashDaNota({ ...n, grau: "disputada" })).not.toBe(h);
    expect(hashDaNota({ ...n, citacoes: n.citacoes.slice(0, 0) })).not.toBe(h);
    const [primeiro, ...resto] = n.testemunhos;
    if (!primeiro) throw new Error("a fixture precisa de testemunho");
    expect(
      hashDaNota({ ...n, testemunhos: [{ ...primeiro, leitura: "traz" }, ...resto] }),
    ).not.toBe(h);
  });

  it("a conferência fica fora do hash: trocar o conferente não muda o hash", () => {
    const n = nota("nota-palavra-teste");
    const { conferencia } = n;
    if (!conferencia) throw new Error("a fixture precisa de conferência");
    const outra = {
      ...n,
      conferencia: { ...conferencia, modelo: "Outro Modelo 9", data: "2027-01-01" },
    };
    expect(hashDaNota(outra)).toBe(hashDaNota(n));
  });

  it("espaço repetido e quebra de linha não mudam o hash", () => {
    const n = nota("nota-palavra-teste");
    expect(hashDaNota({ ...n, texto: `  ${n.texto.replace(/ /g, "  ")}\n` })).toBe(hashDaNota(n));
  });

  it("campo ausente e nulo dão o mesmo hash", () => {
    const n = nota("nota-variante-teste");
    const { termo: _t, eco: _e, ...semCampos } = n;
    expect(hashDaNota(semCampos as NotaDoArquivo)).toBe(hashDaNota(n));
  });
});

describe("hashDoGlossario", () => {
  const termo = { termo: "Termo sintético", definicao: "Uma definição." };
  const termos = [termo];

  it("fixa o prefixo e o JSON canônico da receita O9", () => {
    const esperado = createHash("sha256")
      .update(
        'jnf-glossario-v1\n[{"definicao":"Uma definição.","termo":"Termo sintético"}]',
        "utf8",
      )
      .digest("hex");
    expect(hashDoGlossario(termos)).toBe(esperado);
  });

  it("normaliza espaços e ordena chaves sem mudar o carimbo", () => {
    expect(hashDoGlossario([{ definicao: " Uma  definição.\n", termo: "Termo   sintético" }])).toBe(
      hashDoGlossario(termos),
    );
  });

  it("muda com a definição, o termo, a inclusão ou a ordem da lista", () => {
    const outro = { termo: "Outro termo", definicao: "Outra definição." };
    expect(hashDoGlossario([{ ...termo, definicao: "Definição alterada." }])).not.toBe(
      hashDoGlossario(termos),
    );
    expect(hashDoGlossario([{ ...termo, termo: "Termo diferente" }])).not.toBe(
      hashDoGlossario(termos),
    );
    expect(hashDoGlossario([...termos, outro])).not.toBe(hashDoGlossario(termos));
    expect(hashDoGlossario([...termos, outro])).not.toBe(hashDoGlossario([outro, ...termos]));
  });
});
