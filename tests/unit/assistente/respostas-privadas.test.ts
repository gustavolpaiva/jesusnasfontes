import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { RAIZ_DO_PRODUTO } from "../../../scripts/assistente/arnes";
import { abrirRegistradorDeRespostas } from "../../../scripts/assistente/motor-do-assistente";

// Arquivo privado de respostas do motor do Assistente (plano 04-36, T-04-105, D-28): sem a flag nada existe; com ela, o arquivo nasce
// parcial em 0600, só vira o destino por `publicar` (nunca sobrescreve) e o caminho é recusado por regra fixa, sem citá-lo, quando é
// relativo, tem `..`, já existe, passa por elo simbólico, está dentro do produto público ou de qualquer repositório git.

const GIT_ENV = {
  NODE_ENV: "test" as const,
  PATH: process.env.PATH ?? "",
  HOME: process.env.HOME ?? "",
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_SYSTEM: "/dev/null",
};
const git = (dir: string, ...args: string[]) =>
  execFileSync("git", ["-C", dir, ...args], { encoding: "utf8", env: GIT_ENV }).trim();

describe("arquivo privado de respostas", () => {
  const temporarios: string[] = [];
  const pasta = (prefixo: string) => {
    const d = realpathSync(mkdtempSync(path.join(tmpdir(), `jnf-resp-${prefixo}-`)));
    temporarios.push(d);
    return d;
  };
  afterAll(() => {
    for (const d of temporarios) rmSync(d, { recursive: true, force: true });
  });

  it("o texto registrado só fica no arquivo, em 0600, e `selar` devolve o hash do conteúdo", () => {
    const dir = pasta("a");
    const destino = path.join(dir, "r.jsonl");
    const aberto = abrirRegistradorDeRespostas(destino);
    if (!aberto.ok) throw new Error("devia abrir");
    expect(existsSync(destino)).toBe(false); // nada no destino antes de `publicar`
    expect(readdirSync(dir)).toHaveLength(1); // só o parcial
    aberto.registrador.registrar({ id: "q1", estado: "sem_fonte" });
    const hash = aberto.registrador.selar();
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect(() => aberto.registrador.registrar({ id: "q2", estado: "sem_fonte" })).toThrow();
    aberto.registrador.publicar();
    expect(readdirSync(dir)).toEqual(["r.jsonl"]);
    expect(statSync(destino).mode & 0o777).toBe(0o600);
    expect(readFileSync(destino, "utf8")).toContain('"id":"q1"');
  });

  it("publicar sem selar não grava", () => {
    const dir = pasta("a");
    const aberto = abrirRegistradorDeRespostas(path.join(dir, "r.jsonl"));
    if (!aberto.ok) throw new Error("devia abrir");
    expect(() => aberto.registrador.publicar()).toThrow();
    expect(existsSync(path.join(dir, "r.jsonl"))).toBe(false);
  });

  describe("recusa de caminho (regra fixa, nada criado, o caminho nunca citado)", () => {
    const recusa = (caminho: string) => {
      const r = abrirRegistradorDeRespostas(caminho);
      expect(r.ok).toBe(false);
      expect(JSON.stringify(r)).not.toContain(path.basename(caminho));
      return r.ok ? "" : r.regra;
    };
    it("relativo", () => expect(recusa("respostas.jsonl")).toBe("caminho-relativo"));
    it("com `..`", () =>
      expect(recusa(`${pasta("x")}/a/../r.jsonl`)).toBe("caminho-com-ponto-ponto"));
    it("existente", () => {
      const d = pasta("x");
      writeFileSync(path.join(d, "r.jsonl"), "x");
      expect(recusa(path.join(d, "r.jsonl"))).toBe("arquivo-existente");
    });
    it("por elo simbólico (na pasta e pendente)", () => {
      const d = pasta("x");
      const alvo = pasta("alvo");
      symlinkSync(alvo, path.join(d, "elo"));
      expect(recusa(path.join(d, "elo", "r.jsonl"))).toBe("elo-simbolico");
      symlinkSync(path.join(alvo, "ainda-nao"), path.join(d, "pendente"));
      expect(recusa(path.join(d, "pendente"))).toBe("arquivo-existente");
      expect(readdirSync(alvo)).toEqual([]);
    });
    it("dentro do produto (público)", () => {
      const alvo = path.join(RAIZ_DO_PRODUTO, "tmp-respostas-teste", "r.jsonl");
      expect(recusa(alvo)).toBe("dentro-do-produto");
      expect(existsSync(path.dirname(alvo))).toBe(false);
    });
    it("dentro de qualquer repositório git (a cópia do snapshot não é o produto real)", () => {
      const repo = pasta("repo");
      git(repo, "init", "-q", "-b", "main");
      expect(recusa(path.join(repo, "sub", "r.jsonl"))).toBe("dentro-de-repositorio");
      expect(existsSync(path.join(repo, "sub"))).toBe(false);
    });
    it("controle positivo: pasta nova, fora de tudo, abre", () => {
      const d = pasta("x");
      mkdirSync(path.join(d, "novo"));
      expect(abrirRegistradorDeRespostas(path.join(d, "novo", "r.jsonl")).ok).toBe(true);
    });
  });

  it("descartar apaga o parcial: nada de resposta fica no disco", () => {
    const dir = pasta("a");
    const aberto = abrirRegistradorDeRespostas(path.join(dir, "r.jsonl"));
    if (!aberto.ok) throw new Error("devia abrir");
    aberto.registrador.registrar({ id: "q1", estado: "sem_fonte" });
    aberto.registrador.descartar();
    expect(readdirSync(dir)).toEqual([]);
  });

  it("a publicação nunca sobrescreve um destino que passou a existir", () => {
    const dir = pasta("a");
    const destino = path.join(dir, "r.jsonl");
    const aberto = abrirRegistradorDeRespostas(destino);
    if (!aberto.ok) throw new Error("devia abrir");
    aberto.registrador.selar();
    writeFileSync(destino, "de outro\n");
    expect(() => aberto.registrador.publicar()).toThrow();
    expect(readFileSync(destino, "utf8")).toBe("de outro\n");
  });
});
