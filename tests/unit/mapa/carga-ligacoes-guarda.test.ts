import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type pg from "pg";
import { describe, expect, it } from "vitest";
import { criarPassosDeLigacoes } from "../../../scripts/mapa/carregar-ligacoes";
import type { AlvoLock, LockMapa } from "../../../scripts/mapa/lock";
import {
  type AcaoDoAlvo,
  type ContextoDeCarga,
  PASSOS_DE_CARGA,
} from "../../../scripts/mapa/passos";

// Os quatro passos das Ligações extraídas (plano 03-18) respeitam a ação `pular` do 03-16 (via `passo()` do 03-17): com QUALQUER
// alvo pulado o passo não abre arquivo nem fala com o banco (a classe "build antigo reescreve dado novo"). O cliente e a leitura de
// arquivo abaixo lançam em qualquer uso, então o teste reprova se um passo tocar em algo.

const RAIZ = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");

const lockVazio: LockMapa = {
  orcamento_arquivo_bytes: 1,
  orcamento_total_bytes: 1,
  geracao: 1,
  derivados: {},
};

const ENTRADA = {
  nome: "Conjunto de teste",
  autores: ["Autora de teste"],
  licenca: "CC0",
  url_licenca: "https://exemplo.org/licenca",
  fonte: "https://exemplo.org/origem",
  commit: "commit-de-teste",
  data_versao: "2026-11-30",
  alteracoes: "Alteração de teste.",
};

function contexto(acoes: Record<AlvoLock, AcaoDoAlvo>): ContextoDeCarga {
  const alvo = (a: AcaoDoAlvo) => ({ acao: a, lock: lockVazio, sha256Lock: "0".repeat(64) });
  return {
    alvos: { derivados: alvo(acoes.derivados), ia: alvo(acoes.ia) },
    registro: new Map([
      ["theographic", ENTRADA],
      ["openbible-referencias", ENTRADA],
    ]),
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

const NOMES = [
  "ligacoes-openbible",
  "ligacoes-pessoa",
  "ligacoes-lugar",
  "ligacoes-paralelas-evento",
];

describe("os passos das Ligações extraídas e a ação `pular` (T-03-25)", () => {
  const passos = criarPassosDeLigacoes();

  it("são quatro, na ordem da carga, DEPOIS dos passos de referência que carregam os nós que eles citam", () => {
    expect(passos.map((p) => p.nome)).toEqual(NOMES);
    const nomes = PASSOS_DE_CARGA.map((p) => p.nome);
    // Os passos de dados de IA do plano 29 vêm DEPOIS destes quatro.
    const primeiro = nomes.indexOf("ligacoes-openbible");
    expect(nomes.slice(primeiro, primeiro + 4)).toEqual(NOMES);
    for (const referencia of ["pessoas", "lugares", "eventos"])
      expect(nomes.indexOf(referencia)).toBeLessThan(nomes.indexOf("ligacoes-openbible"));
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

  it("controle positivo: sem alvo pulado o passo começa a trabalhar e para no que falta (a guarda não é um mudo geral)", async () => {
    for (const passo of passos) {
      await expect(
        passo.rodar(clienteQueNaoPodeSerUsado, contexto({ derivados: "rodar", ia: "igual" })),
      ).rejects.toThrow(/o derivado não está no lock/);
    }
  });
});

describe("o crédito do conjunto tem de estar registrado nesta carga (rodada 1 do Codex, ALTA)", () => {
  const origem = (id: string) => ({
    origem_id: id,
    sha256: "0".repeat(64),
    bytes: 1,
    bruto_sha256: "b".repeat(64),
  });
  const ctx = (): ContextoDeCarga => {
    const base = contexto({ derivados: "rodar", ia: "igual" });
    const lock: LockMapa = {
      ...lockVazio,
      derivados: {
        "mapa-derivados/openbible-referencias.tsv": origem("openbible-referencias"),
        "mapa-derivados/theographic/versiculo-pessoa.tsv": origem("theographic"),
      },
    };
    return { ...base, alvos: { ...base.alvos, derivados: { ...base.alvos.derivados, lock } } };
  };
  const clienteCom = (linhas: { geracao: number }[]) =>
    ({ query: async () => ({ rows: linhas }) }) as unknown as pg.Client;
  const [openbible, pessoa] = criarPassosDeLigacoes();

  it("sem linha `credito:<id>` no banco (nada o registrou) o passo reprova, em vez de escrever com uma versão que ninguém conferiu", async () => {
    await expect(openbible?.rodar(clienteCom([]), ctx())).rejects.toThrow(
      "ligacoes-openbible: o crédito de openbible-referencias não está registrado nesta carga",
    );
    await expect(pessoa?.rodar(clienteCom([]), ctx())).rejects.toThrow(
      "ligacoes-pessoa: o crédito de theographic não está registrado nesta carga",
    );
  });

  it("revisão registrada MENOR que a do arquivo também reprova", async () => {
    await expect(openbible?.rodar(clienteCom([{ geracao: 0 }]), ctx())).rejects.toThrow(
      /não está registrado nesta carga/,
    );
  });

  it("revisão registrada MAIOR que a do arquivo: o passo avisa e não escreve (build atrás do banco)", async () => {
    const r = await openbible?.rodar(clienteCom([{ geracao: 9 }]), ctx());
    expect(r).toMatchObject({ inseridos: 0, atualizados: 0, conflitos: [] });
    expect(r?.avisos?.[0]).toContain("revisão do crédito de openbible-referencias mais nova");
  });

  it("derivado no lock com a origem de OUTRO conjunto reprova antes de qualquer consulta ao banco", async () => {
    const trocado = ctx();
    const lock = trocado.alvos.derivados.lock;
    lock.derivados["mapa-derivados/openbible-referencias.tsv"] = origem("theographic");
    await expect(openbible?.rodar(clienteQueNaoPodeSerUsado, trocado)).rejects.toThrow(
      "ligacoes-openbible: o derivado está no lock com outra origem que a de openbible-referencias",
    );
  });
});

const semComentarios = (arquivo: string): string =>
  readFileSync(path.join(RAIZ, arquivo), "utf8")
    .split("\n")
    .filter((linha) => !linha.trim().startsWith("//"))
    .join("\n");

describe("a carga das Ligações só insere e atualiza metadado (nunca apaga, nunca revisa)", () => {
  const porta = semComentarios("scripts/mapa/aplicar-ligacao.ts");
  const passos = semComentarios("scripts/mapa/carregar-ligacoes.ts");

  it("nenhuma instrução de remoção, nos dois arquivos", () => {
    for (const fonte of [porta, passos]) {
      expect(fonte).not.toMatch(/\bdelete\s+from\b/i);
      expect(fonte).not.toMatch(/\btruncate\b/i);
      expect(fonte).not.toMatch(/\bdrop\s+(table|schema)\b/i);
    }
  });

  it("os passos não escrevem no banco por conta própria: tudo passa pela porta única (`aplicarLote`)", () => {
    expect(passos).not.toMatch(/\binsert\s+into\b/i);
    expect(passos).not.toMatch(/\bupdate\s+acervo\b/i);
    expect(passos.match(/aplicarLote\(/g) ?? []).toHaveLength(1);
  });

  it("os passos leem arquivo só por `ctx.lerArquivo` (nenhum `node:fs` nem rede)", () => {
    expect(passos).not.toMatch(/node:fs|node:http|node:net|\bfetch\(/);
  });

  it("a porta só insere em `mapa_ligacao`, com `on conflict (chave_natural) do nothing`", () => {
    const insercoes = [...porta.matchAll(/insert into acervo\.(\w+)/g)].map((m) => m[1]);
    expect(insercoes).toEqual(["mapa_ligacao"]);
    expect(porta.match(/on conflict \(chave_natural\) do nothing/g) ?? []).toHaveLength(1);
  });

  it("nenhuma atualização escreve estado de revisão, data de revisão ou valor anterior (T-03-30)", () => {
    const atualizacoes = [
      ...porta.matchAll(/update acervo\.mapa_ligacao m\s+set([\s\S]*?)\bfrom\b/g),
    ];
    expect(atualizacoes).toHaveLength(2);
    for (const [, definicao] of atualizacoes)
      expect(definicao).not.toMatch(/estado_revisao|revisado_em|valor_anterior|chave_natural/);
  });

  it("a atualização de metadado nunca toca `exibir`, e cada uma só alcança a linha no estado lido", () => {
    const [completa, metadado] = [
      ...porta.matchAll(/update acervo\.mapa_ligacao m\s+set([\s\S]*?)\bwhere\b([^`]*)`/g),
    ].map((m) => ({ definicao: m[1] as string, onde: m[2] as string }));
    expect(completa?.definicao).toMatch(/exibir = u\.exibir/);
    expect(completa?.onde).toContain("m.estado_revisao = 'nao_revisada'");
    expect(metadado?.definicao).not.toMatch(/exibir/);
    expect(metadado?.onde).toContain("m.estado_revisao = 'confirmada'");
  });
});
