import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import {
  AFIRMACAO_DA_VITRINE,
  SLUG_DO_ESTUDO_ABERTO,
  SOBRE,
  TRILHAS,
} from "@/modules/apresentacao/textos";

// A apresentação pública promete coisas sobre o conteúdo (três Trilhas, tantos Estudos, um Estudo aberto). O texto é
// constante e o conteúdo muda por outro caminho: estes testes reprovam quando um dos dois muda sozinho.

const CONTEUDO = join(process.cwd(), "content", "trilhas");

type TrilhaDoYaml = { id: string; nome: string; ordem: number; descricao: string };

describe("textos da apresentação contra o conteúdo", () => {
  it("as Trilhas da página inicial são as de trilhas.yaml, na ordem, com nome e descrição iguais", () => {
    const doYaml = (parse(readFileSync(join(CONTEUDO, "trilhas.yaml"), "utf8")) as TrilhaDoYaml[])
      .sort((a, b) => a.ordem - b.ordem)
      .map(({ id, nome, descricao }) => ({ id, nome, descricao }));
    expect(doYaml.length).toBeGreaterThan(0);
    expect(TRILHAS.map(({ id, nome, descricao }) => ({ id, nome, descricao }))).toEqual(doYaml);
  });

  it("o Estudo aberto existe no conteúdo, é o primeiro da Base histórica e marca a Afirmação da vitrine", () => {
    const pasta = join(CONTEUDO, "base-historica");
    const arquivos = readdirSync(pasta).filter((n) => n.endsWith(".md"));
    const achados = arquivos
      .map((n) => readFileSync(join(pasta, n), "utf8"))
      .filter((md) => new RegExp(`^slug: ${SLUG_DO_ESTUDO_ABERTO}$`, "m").test(md));
    expect(achados).toHaveLength(1);
    const md = achados[0] ?? "";
    expect(md).toMatch(/^ordem: 1$/m);
    expect(md).toContain(`{#${AFIRMACAO_DA_VITRINE}}`);
    // Controle negativo: o mesmo instrumento não acha uma Afirmação que não existe.
    expect(md).not.toContain("{#bh01-a999}");
  });

  it("o texto de quem fez não cita empresa nem endereço de e-mail (a verificação de publicação os reprova)", () => {
    const texto = JSON.stringify(SOBRE);
    expect(texto).not.toMatch(/@[a-z0-9.-]+\.[a-z]{2,}/i);
    expect(texto).not.toMatch(/business/i);
  });
});
