import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type pg from "pg";
import { describe, expect, it } from "vitest";
import {
  EXIGENCIAS_DA_MEDICAO,
  LIMIAR_DE_PRECISAO,
  liberacaoDosTemas,
  PASSOS_DE_IA,
  paralelasDaSecao,
  trechosDaSecao,
} from "../../../scripts/mapa/carregar-ia";
import type { Secao } from "../../../scripts/mapa/conferir-robertson";
import type { AlvoLock, LockMapa } from "../../../scripts/mapa/lock";
import { interpretarCriterios, wilson95 } from "../../../scripts/mapa/medir-temas";
import {
  type AcaoDoAlvo,
  type ContextoDeCarga,
  PASSOS_DE_CARGA,
} from "../../../scripts/mapa/passos";

// Os seis passos de dados de IA (plano 03-29): respeitam a ação `pular` do 03-16 (com QUALQUER alvo pulado o passo não abre arquivo
// nem fala com o banco), a decisão de visibilidade do Tema é pura e fecha em tudo que não prova a aprovação (D-05, D-15, T-03-42), e
// o código dos passos não apaga nada nem escreve estado de revisão (T-03-43).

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
    registro: new Map(),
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
  "pericopes",
  "temas",
  "nomes",
  "dicionario",
  "ligacoes-temas",
  "ligacoes-paralelas-robertson",
];

describe("os passos de dados de IA e a ação `pular` (T-03-25)", () => {
  it("são seis, na ordem da carga, DEPOIS dos passos que carregam os nós, os lemas e as Ligações extraídas", () => {
    expect(PASSOS_DE_IA.map((p) => p.nome)).toEqual(NOMES);
    const nomes = PASSOS_DE_CARGA.map((p) => p.nome);
    expect(nomes.slice(-6)).toEqual(NOMES);
    for (const antes of ["pessoas", "lugares", "eventos", "lemas", "ligacoes-paralelas-evento"])
      expect(nomes.indexOf(antes)).toBeLessThan(nomes.indexOf("pericopes"));
    // As Ligações citam as seções e os Temas, que os passos anteriores gravam.
    expect(nomes.indexOf("pericopes")).toBeLessThan(nomes.indexOf("ligacoes-temas"));
    expect(nomes.indexOf("temas")).toBeLessThan(nomes.indexOf("ligacoes-temas"));
  });

  const CASOS: ReadonlyArray<[string, Record<AlvoLock, AcaoDoAlvo>]> = [
    ["derivados pulado", { derivados: "pular", ia: "rodar" }],
    ["ia pulado", { derivados: "rodar", ia: "pular" }],
    ["os dois pulados", { derivados: "pular", ia: "pular" }],
  ];

  for (const [rotulo, acoes] of CASOS) {
    it(`com ${rotulo}, nenhum passo lê arquivo nem toca o banco, e cada um avisa`, async () => {
      for (const passo of PASSOS_DE_IA) {
        const r = await passo.rodar(clienteQueNaoPodeSerUsado, contexto(acoes));
        expect(r).toMatchObject({ inseridos: 0, atualizados: 0, conflitos: [] });
        expect(r.avisos).toHaveLength(1);
        expect(r.avisos?.[0]).toContain(`o passo ${passo.nome} não tocou nada`);
      }
    });
  }

  it("controle positivo: sem alvo pulado o passo começa a trabalhar e para no que falta (a guarda não é um mudo geral)", async () => {
    for (const passo of PASSOS_DE_IA) {
      await expect(
        passo.rodar(clienteQueNaoPodeSerUsado, contexto({ derivados: "rodar", ia: "igual" })),
      ).rejects.toThrow();
    }
  });
});

describe("a porta de publicação do Tema: a medição libera ou nada libera (D-05, D-15, T-03-42)", () => {
  const SHA = "a".repeat(64);
  const SECOES = "c".repeat(64);
  const SHAS = { temas: SHA, secoes: SECOES };
  /** A medição COMPLETA no formato que `medir-temas.ts compilar` grava; `extra` troca campos, `tirar` retira. */
  const medicao = (extra: Record<string, unknown> = {}, tirar: string[] = []): string => {
    const w = wilson95(93, 100);
    const base: Record<string, unknown> = {
      aprovado: true,
      precisao: 0.93,
      acertos: 93,
      amostra_n: 100,
      wilson95: { inferior: w.inferior, superior: w.superior },
      limiar: LIMIAR_DE_PRECISAO,
      criterios_commit: "d".repeat(40),
      rodada: 1,
      modo: "completo",
      temas_sha256: SHA,
      secoes_sha256: SECOES,
      amostra_sha256: "e".repeat(64),
      controle_do_revisor: {
        plantados_reprovados: 10,
        plantados: 10,
        reais_aprovados: 35,
        reais: 40,
      },
      ...extra,
    };
    for (const c of tirar) delete base[c];
    return JSON.stringify(base);
  };

  it("controle positivo: medição completa, aprovada, no limiar, sobre este temas.json e estas seções, libera", () => {
    expect(liberacaoDosTemas(medicao(), SHAS)).toEqual({ liberado: true });
  });

  it("controle positivo: a medição REAL gravada no repositório libera sobre os arquivos reais", () => {
    const real = readFileSync(path.join(RAIZ, "data/mapa-ia/precisao-temas.json"), "utf8");
    const sha = (c: string) =>
      createHash("sha256")
        .update(readFileSync(path.join(RAIZ, c)))
        .digest("hex");
    expect(
      liberacaoDosTemas(real, {
        temas: sha("data/mapa-ia/temas.json"),
        secoes: sha("data/mapa-ia/robertson-secoes.yaml"),
      }),
    ).toEqual({ liberado: true });
  });

  it("o limiar fixado é 85%", () => {
    expect(LIMIAR_DE_PRECISAO).toBe(0.85);
  });

  it("as exigências da medição espelham o arquivo de critérios fixado antes da medição", () => {
    const c = interpretarCriterios(
      readFileSync(path.join(RAIZ, "data/mapa-ia/criterios-temas.yaml"), "utf8"),
    );
    expect(c.limiar).toBe(LIMIAR_DE_PRECISAO);
    expect(c.amostra).toBe(EXIGENCIAS_DA_MEDICAO.amostra);
    expect(c.controle_do_revisor.exige_reprovar_plantados).toBe(
      EXIGENCIAS_DA_MEDICAO.reprovarPlantados,
    );
    expect(c.controle_do_revisor.exige_aprovar_reais).toBe(EXIGENCIAS_DA_MEDICAO.aprovarReais);
  });

  const CASOS: ReadonlyArray<[string, string | null, RegExp]> = [
    ["arquivo ausente", null, /não existe/],
    ["arquivo vazio", "", /ilegível/],
    ["JSON ilegível", "{", /ilegível/],
    ["`aprovado: false`", medicao({ aprovado: false }), /não aprovou/],
    ["`aprovado` ausente do arquivo", medicao({}, ["aprovado"]), /fora do formato/],
    ["`aprovado` como texto", medicao({ aprovado: "true" }), /fora do formato/],
    ["`aprovado` como 1", medicao({ aprovado: 1 }), /fora do formato/],
    ["`limiar` ausente", medicao({}, ["limiar"]), /fora do formato/],
    ["`limiar` menor que o fixado", medicao({ limiar: 0.5, precisao: 0.9 }), /abaixo do fixado/],
    [
      "precisão abaixo do limiar com `aprovado: true`",
      medicao({ precisao: 0.8 }),
      /abaixo do limiar/,
    ],
    ["medição de outro temas.json", medicao({ temas_sha256: "b".repeat(64) }), /outro temas\.json/],
    ["sha da medição ausente", medicao({}, ["temas_sha256"]), /fora do formato/],
    ["objeto vazio", "{}", /fora do formato/],
    ["lista", "[]", /fora do formato/],
    // A classe da revisão cruzada: JSON mínimo que o contrato antigo aceitava.
    [
      "só os quatro campos do contrato antigo",
      JSON.stringify({ aprovado: true, precisao: 1, limiar: 0.85, temas_sha256: SHA }),
      /fora do formato/,
    ],
    [
      "medição de OUTRAS seções de Robertson (intervalos alterados com temas.json igual)",
      medicao({ secoes_sha256: "f".repeat(64) }),
      /outras seções/,
    ],
    ["sem o sha das seções", medicao({}, ["secoes_sha256"]), /fora do formato/],
    ["sem o controle do revisor", medicao({}, ["controle_do_revisor"]), /fora do formato/],
    ["sem o intervalo de Wilson", medicao({}, ["wilson95"]), /fora do formato/],
    ["sem o hash da amostra", medicao({}, ["amostra_sha256"]), /fora do formato/],
    [
      "precisão que não é acertos sobre amostra",
      medicao({ precisao: 0.99, acertos: 93 }),
      /incoerente/,
    ],
    [
      "acertos acima da amostra",
      medicao({ acertos: 101, precisao: 1.01 }),
      /fora do formato|incoerente/,
    ],
    [
      "amostra menor que a fixada",
      medicao({ amostra_n: 10, acertos: 10, precisao: 1 }),
      /incoerente/,
    ],
    [
      "intervalo de Wilson que não bate com os acertos",
      medicao({ wilson95: { inferior: 0.99, superior: 1 } }),
      /Wilson/,
    ],
    [
      "controle do revisor que não reprovou os plantados",
      medicao({
        controle_do_revisor: {
          plantados_reprovados: 3,
          plantados: 10,
          reais_aprovados: 40,
          reais: 40,
        },
      }),
      /controle do revisor não passou/,
    ],
    [
      "controle do revisor que reprovou os reais",
      medicao({
        controle_do_revisor: {
          plantados_reprovados: 10,
          plantados: 10,
          reais_aprovados: 20,
          reais: 40,
        },
      }),
      /controle do revisor não passou/,
    ],
    [
      "controle do revisor com totais que não são os fixados (50 plantados e 50 reais)",
      medicao({
        controle_do_revisor: {
          plantados_reprovados: 10,
          plantados: 50,
          reais_aprovados: 35,
          reais: 50,
        },
      }),
      /totais fixados/,
    ],
    [
      "controle do revisor com mais aprovados que itens",
      medicao({
        controle_do_revisor: {
          plantados_reprovados: 11,
          plantados: 10,
          reais_aprovados: 35,
          reais: 40,
        },
      }),
      /incoerente/,
    ],
  ];
  for (const [rotulo, texto, motivo] of CASOS) {
    it(`${rotulo}: não libera nenhum Tema`, () => {
      const r = liberacaoDosTemas(texto, SHAS);
      expect(r.liberado).toBe(false);
      if (!r.liberado) expect(r.motivo).toMatch(motivo);
    });
  }

  it("o motivo é só um rótulo: não repete o conteúdo do arquivo", () => {
    const r = liberacaoDosTemas(
      medicao({ aprovado: false, estimativa: "SEGREDO-NO-ARQUIVO" }),
      SHAS,
    );
    expect(JSON.stringify(r)).not.toContain("SEGREDO-NO-ARQUIVO");
  });
});

const secao = (id: string, refs: Secao["refs"]): Secao => ({
  id,
  ordem: 1,
  titulo_en: "T",
  titulo_pt: "T",
  refs,
});

describe("os trechos e as Paralelas de uma seção de Robertson", () => {
  it("os trechos saem por evangelho (Mt, Mc, Lc, Jo) e por início", () => {
    const s = secao("rob-001", {
      jo: [{ inicio: 43001001, fim: 43001005 }],
      mt: [
        { inicio: 40002001, fim: 40002003 },
        { inicio: 40001001, fim: 40001002 },
      ],
    });
    expect(trechosDaSecao(s).map((t) => `${t.evangelho}:${t.inicio}`)).toEqual([
      "mt:40001001",
      "mt:40002001",
      "jo:43001001",
    ]);
  });

  it("trecho fora do evangelho, invertido ou com o mesmo início de outro reprova", () => {
    expect(() =>
      trechosDaSecao(secao("rob-001", { mt: [{ inicio: 41001001, fim: 41001002 }] })),
    ).toThrow(/fora do evangelho/);
    expect(() =>
      trechosDaSecao(secao("rob-001", { mt: [{ inicio: 40001005, fim: 40001001 }] })),
    ).toThrow(/invertido/);
    expect(() =>
      trechosDaSecao(
        secao("rob-001", {
          mt: [
            { inicio: 40001001, fim: 40001002 },
            { inicio: 40001001, fim: 40001003 },
          ],
        }),
      ),
    ).toThrow(/mesmo início/);
  });

  it("um par ORDENADO por par de trechos de evangelhos distintos; um evangelho só não gera nada", () => {
    const duas = trechosDaSecao(
      secao("rob-001", {
        mt: [{ inicio: 40001001, fim: 40001002 }],
        jo: [{ inicio: 43001001, fim: 43001001 }],
      }),
    );
    expect(paralelasDaSecao(duas)).toEqual([
      {
        a: { inicio: 40001001, fim: 40001002 },
        b: { inicio: 43001001, fim: 43001001 },
      },
      {
        a: { inicio: 43001001, fim: 43001001 },
        b: { inicio: 40001001, fim: 40001002 },
      },
    ]);
    const umSo = trechosDaSecao(
      secao("rob-001", {
        mt: [
          { inicio: 40001001, fim: 40001002 },
          { inicio: 40002001, fim: 40002002 },
        ],
      }),
    );
    expect(paralelasDaSecao(umSo)).toEqual([]);
  });

  it("dois trechos no mesmo evangelho não se ligam entre si, só aos do outro (2 x 1 x 2 = 4 pares)", () => {
    const t = trechosDaSecao(
      secao("rob-001", {
        mt: [
          { inicio: 40001001, fim: 40001002 },
          { inicio: 40002001, fim: 40002002 },
        ],
        lc: [{ inicio: 42001001, fim: 42001002 }],
      }),
    );
    expect(paralelasDaSecao(t)).toHaveLength(4);
  });
});

describe("o código da carga de IA não apaga nem escreve estado de revisão (T-03-43)", () => {
  const fonte = readFileSync(path.join(RAIZ, "scripts", "mapa", "carregar-ia.ts"), "utf8");
  const semComentario = fonte
    .split("\n")
    .filter((l) => !/^\s*\/\//.test(l))
    .join("\n");

  it("nenhum `delete`, `truncate` nem `drop`", () => {
    expect(semComentario).not.toMatch(/\bdelete\s+from\b/i);
    expect(semComentario).not.toMatch(/\btruncate\b/i);
    expect(semComentario).not.toMatch(/\bdrop\s+(table|index|schema)\b/i);
  });

  it("nenhuma escrita direta em `mapa_ligacao` nem em estado de revisão: toda Ligação passa por `aplicarLote`", () => {
    expect(semComentario).not.toMatch(/(insert\s+into|update)\s+acervo\.mapa_ligacao/i);
    // Ler o estado (`===`) é permitido; escrevê-lo (`estado_revisao = ...` em SQL) não.
    expect(semComentario).not.toMatch(/estado_revisao\s*=(?!=)/i);
    expect(semComentario).not.toMatch(/revisado_em/i);
    expect(semComentario).toContain("aplicarLote");
  });

  it("toda inserção em `mapa_*` traz `on conflict` e as atualizações só tocam colunas de IA", () => {
    const insercoes = semComentario.match(/insert into acervo\.mapa_\w+/g) ?? [];
    const comConflito = semComentario.match(/on conflict/g) ?? [];
    expect(insercoes.length).toBe(4);
    expect(comConflito.length).toBe(insercoes.length);
  });

  it("nenhum caminho que não seja do alvo `ia` (a leitura é toda por `ctx.lerArquivo`)", () => {
    expect(semComentario).not.toMatch(/node:fs/);
    expect(semComentario).not.toMatch(/\bfetch\s*\(/);
  });
});
