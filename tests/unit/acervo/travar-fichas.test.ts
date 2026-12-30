import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { stringify } from "yaml";
import { interpretarFichaYaml } from "@/modules/acervo/schemas";
import {
  acharVazamentos,
  gerarSaidas,
  lerOpcoes,
  prepararPublicacaoIa,
} from "../../../scripts/acervo/preparar-publicacao-ia";

const temporarios: string[] = [];
afterAll(() => {
  for (const pasta of temporarios) rmSync(pasta, { recursive: true, force: true });
});
const fixtures = path.resolve(import.meta.dirname, "../../fixtures/acervo/rascunhos");
const original = interpretarFichaYaml(
  readFileSync(path.join(fixtures, "fichas/obra-de-teste.yaml"), "utf8"),
  "obra-de-teste.yaml",
);
const direta = {
  ...original,
  origem_do_rascunho: "consulta-direta" as const,
  edicao_consultada: "Edição digital consultada na origem.",
  localizador: "testemunho" as const,
  nivel: "primaria" as const,
  obra_protegida: false,
};
function preparar() {
  const raiz = mkdtempSync(path.join(tmpdir(), "jnf-travar-fichas-"));
  temporarios.push(raiz);
  const pasta = path.join(raiz, "acervo-ia");
  mkdirSync(path.join(pasta, "fichas"), { recursive: true });
  const arquivo = path.join(pasta, "fichas/obra-de-teste.yaml");
  const yaml = stringify(direta);
  writeFileSync(arquivo, yaml);
  const lock = path.join(raiz, "lock.json");
  const opcoes = lerOpcoes(["--travar", "--saida", pasta, "--lock", lock]);
  return { pasta, arquivo, yaml, lock, opcoes };
}

describe("travar fichas existentes", () => {
  it("o comando sem pastas de origem seleciona o modo que escreve somente o lock", () => {
    expect(lerOpcoes(["--travar"]).somenteLock).toBe(true);
    expect(() => lerOpcoes([])).toThrow(/Uso/);
    expect(() => lerOpcoes(["--travar", "--fichas", fixtures])).toThrow(/Uso/);
  });

  it("preserva os bytes das fichas, valida o contrato e é idempotente", () => {
    const p = preparar();
    expect(prepararPublicacaoIa(p.opcoes)[0]).toContain("lock gravado: 1 fichas");
    expect(readFileSync(p.arquivo, "utf8")).toBe(p.yaml);
    const antes = readFileSync(p.lock, "utf8");
    prepararPublicacaoIa(p.opcoes);
    expect(readFileSync(p.lock, "utf8")).toBe(antes);
    expect(readFileSync(p.arquivo, "utf8")).toBe(p.yaml);
  });

  it("campo inválido ou orçamento excedido recusa o lock sem reescrever a ficha", () => {
    const p = preparar();
    prepararPublicacaoIa(p.opcoes);
    const antes = readFileSync(p.lock, "utf8");
    writeFileSync(p.arquivo, p.yaml.replace("localizador: testemunho", "localizador: invalido"));
    expect(() => prepararPublicacaoIa(p.opcoes)).toThrow(/localizador/);
    expect(readFileSync(p.lock, "utf8")).toBe(antes);
    writeFileSync(p.arquivo, p.yaml);
    const lock = JSON.parse(antes);
    lock.orcamento_total_bytes = 1;
    const limitado = `${JSON.stringify(lock, null, 2)}\n`;
    writeFileSync(p.lock, limitado);
    expect(() => prepararPublicacaoIa(p.opcoes)).toThrow(/orcamento_total_bytes/);
    expect(readFileSync(p.lock, "utf8")).toBe(limitado);
    expect(readFileSync(p.arquivo, "utf8")).toBe(p.yaml);
  });

  it("mantém o detector de vazamentos ativo ao travar", () => {
    const p = preparar();
    prepararPublicacaoIa(p.opcoes);
    const antes = readFileSync(p.lock, "utf8");
    writeFileSync(p.arquivo, `${p.yaml}\n# comentário de rascunho\n`);
    expect(() => prepararPublicacaoIa(p.opcoes)).toThrow(/comentario-de-rascunho/);
    expect(readFileSync(p.lock, "utf8")).toBe(antes);
  });

  it("consulta direta aceita edição informada; memória ainda exige A confirmar", () => {
    const texto = stringify(direta);
    expect(acharVazamentos([{ nome: "fichas/obra-de-teste.yaml", texto }])).toEqual([]);
    expect(
      acharVazamentos([
        {
          nome: "fichas/obra-de-teste.yaml",
          texto: texto.replace("consulta-direta", "memoria-do-modelo"),
        },
      ]),
    ).toEqual([
      {
        arquivo: "fichas/obra-de-teste.yaml",
        regra: "edicao-nao-comeca-por-a-confirmar",
        linha: null,
      },
    ]);
  });

  it("a geração preserva edição lida, nível, proteção e localizador de consulta direta", () => {
    const p = preparar();
    const saidas = gerarSaidas({
      fichas: path.join(p.pasta, "fichas"),
      propostas: path.join(fixtures, "propostas"),
    });
    const ficha = interpretarFichaYaml(
      saidas.get("fichas/obra-de-teste.yaml") ?? "",
      "obra-de-teste.yaml",
    );
    expect(ficha).toMatchObject(direta);
  });
});
