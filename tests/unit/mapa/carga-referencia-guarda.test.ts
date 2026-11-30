import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type pg from "pg";
import { describe, expect, it } from "vitest";
import { criarPassosDeReferencia } from "../../../scripts/mapa/carregar-referencia";
import type { AlvoLock, LockMapa } from "../../../scripts/mapa/lock";
import type { AcaoDoAlvo, ContextoDeCarga } from "../../../scripts/mapa/passos";

// Os sete passos de referência (plano 03-17) respeitam a ação `pular` do 03-16: com QUALQUER alvo pulado o passo não abre
// arquivo nem fala com o banco (a classe "build antigo reescreve dado novo"). O cliente e a leitura de arquivo abaixo lançam
// em qualquer uso, então o teste reprova se um passo tocar em algo.

const RAIZ = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");

const lockVazio: LockMapa = {
  orcamento_arquivo_bytes: 1,
  orcamento_total_bytes: 1,
  geracao: 1,
  derivados: {},
};

function contexto(acoes: Record<AlvoLock, AcaoDoAlvo>): ContextoDeCarga {
  const alvo = (a: AcaoDoAlvo) => ({ acao: a, lock: lockVazio, sha256Lock: "0".repeat(64) });
  return {
    alvos: { derivados: alvo(acoes.derivados), ia: alvo(acoes.ia) },
    registro: {} as ContextoDeCarga["registro"],
    lerArquivo: () => {
      throw new Error("o passo leu arquivo com um alvo pulado");
    },
  };
}

const clienteQueNaoPodeSerUsado = {
  query: () => {
    throw new Error("o passo falou com o banco com um alvo pulado");
  },
} as unknown as pg.Client;

const NOMES = ["pessoas", "lugares", "eventos", "falas", "lemas", "pares", "ausentes"];

describe("os passos de referência e a ação `pular` (T-03-25)", () => {
  const passos = criarPassosDeReferencia();

  it("são sete, na ordem da carga", () => {
    expect(passos.map((p) => p.nome)).toEqual(NOMES);
  });

  const CASOS: ReadonlyArray<[string, Record<AlvoLock, AcaoDoAlvo>]> = [
    ["derivados pulado", { derivados: "pular", ia: "rodar" }],
    ["ia pulado", { derivados: "rodar", ia: "pular" }],
    ["os dois pulados", { derivados: "pular", ia: "pular" }],
  ];

  for (const [rotulo, acoes] of CASOS) {
    it(`com ${rotulo}, nenhum passo lê arquivo nem toca o banco, e cada um avisa`, async () => {
      for (const passo of passos) {
        const r = await passo.rodar(clienteQueNaoPodeSerUsado, contexto(acoes));
        expect(r).toMatchObject({ inseridos: 0, atualizados: 0, conflitos: [] });
        expect(r.avisos).toHaveLength(1);
        expect(r.avisos?.[0]).toContain(`o passo ${passo.nome} não tocou nada`);
      }
    });
  }

  it("controle positivo: sem alvo pulado o passo tenta ler (a guarda não é um mudo geral)", async () => {
    for (const passo of passos) {
      await expect(
        passo.rodar(clienteQueNaoPodeSerUsado, contexto({ derivados: "rodar", ia: "igual" })),
      ).rejects.toThrow(/leu arquivo/);
    }
  });
});

describe("a carga de referência só insere e atualiza (nunca apaga)", () => {
  const fonte = readFileSync(path.join(RAIZ, "scripts/mapa/carregar-referencia.ts"), "utf8");
  const semComentarios = fonte
    .split("\n")
    .filter((linha) => !linha.trim().startsWith("//"))
    .join("\n");

  it("nenhuma instrução de remoção no código (comentários fora)", () => {
    expect(semComentarios).not.toMatch(/\bdelete\s+from\b/i);
    expect(semComentarios).not.toMatch(/\btruncate\b/i);
    expect(semComentarios).not.toMatch(/\bdrop\s+(table|schema)\b/i);
  });

  it("toda gravação é `on conflict` (do update com `is distinct from`, ou do nothing)", () => {
    const insercoes = semComentarios.match(/insert into acervo\./g) ?? [];
    expect(insercoes).toHaveLength(8);
    expect(semComentarios.match(/on conflict/g) ?? []).toHaveLength(8);
    expect(semComentarios.match(/is distinct from/g) ?? []).toHaveLength(5);
    expect(semComentarios.match(/do nothing/g) ?? []).toHaveLength(3);
  });

  it("toda gravação é só em tabela `acervo.mapa_*`", () => {
    const tabelas = [...semComentarios.matchAll(/insert into acervo\.(\w+)/g)].map((m) => m[1]);
    expect(tabelas.every((t) => t?.startsWith("mapa_"))).toBe(true);
  });
});
