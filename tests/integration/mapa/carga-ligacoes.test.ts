import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, inject, it } from "vitest";
import { codigoDeSaida, executarCargaMapa } from "../../../scripts/mapa/carregar";
import { criarPassosDeLigacoes } from "../../../scripts/mapa/carregar-ligacoes";
import { criarPassosDeReferencia } from "../../../scripts/mapa/carregar-referencia";
import { PASSO_CONJUNTOS, type PassoDeCarga } from "../../../scripts/mapa/passos";
import { urlDoPapel } from "../../../src/db/url";
import {
  type BancoDeExecucao,
  criarBancoPreparado,
  removerBancoDeExecucao,
} from "../../support/banco-local";
import {
  type CargaDeFixture,
  type EntradaDeFixture,
  montarCarga,
  mudarArquivo,
  type RegistroDeFixture,
} from "../../support/mapa-carga";

// A carga das Ligações extraídas do Mapa (plano 03-18) contra um banco descartável: contagens por tipo, idempotência, nenhuma
// extraída com estado de revisão, nenhuma "paralela" vinda do OpenBible, leitura pelo aplicativo, os tetos e as guardas da classe
// "build antigo reescreve dado novo". A regra que protege o trabalho do Admin (removida e corrigida nunca voltam) tem o arquivo
// próprio `carga-nunca-ressuscita.test.ts`: a Ligação EXTRAÍDA nunca passa pela revisão (restrição da 0042), então ali o
// cenário usa a inferida, pela mesma porta de escrita. Banco descartável SÓ deste arquivo; não roda no Neon.

const RAIZ = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const FIXTURE = path.join(RAIZ, "tests", "fixtures", "mapa", "derivados-minimos");
const emNeon = () => inject("alvoBanco") === "neon";

const TEXTO = [40001001, 40001002, 40017021, 41005018, 41005019, 43001001, 43005004];
const MESCLADO = 41005019;
const HOSPEDEIRO = 41005018;

const ORIGENS = {
  "macula/lemas.tsv": "macula-sblgnt",
  "macula/versiculo-lema.tsv": "macula-sblgnt",
  "macula/versiculos-com-grego.txt": "macula-sblgnt",
  "theographic/pessoas.json": "theographic",
  "theographic/lugares.json": "theographic",
  "theographic/eventos.json": "theographic",
  "theographic/versiculo-pessoa.tsv": "theographic",
  "theographic/versiculo-lugar.tsv": "theographic",
  "theographic/paralelas-eventos.json": "theographic",
  "openbible-referencias.tsv": "openbible-referencias",
  "web-falas.tsv": "web-fala-de-jesus",
} as const;

const IDS_DOS_CONJUNTOS = [...new Set([...Object.values(ORIGENS), "harmonia-robertson"])];

let banco: BancoDeExecucao | undefined;
let env: Record<string, string> = {};
let dono: pg.Client;
const cargas: CargaDeFixture[] = [];

const lerFixture = (relativo: string): string => readFileSync(path.join(FIXTURE, relativo), "utf8");

function entradasDerivados(): EntradaDeFixture[] {
  return Object.entries(ORIGENS).map(([caminho, origemId]) => ({
    caminho,
    conteudo: lerFixture(`derivados/${caminho}`),
    origemId,
  }));
}
const entradasIa = (): EntradaDeFixture[] => [
  {
    caminho: "transliteracao-referencia.tsv",
    conteudo: lerFixture("ia/transliteracao-referencia.tsv"),
    origemId: "harmonia-robertson",
  },
];

const registros = (revisao?: number, commit?: string): RegistroDeFixture[] =>
  IDS_DOS_CONJUNTOS.map((id) => ({ id, revisao, commit }));

const nova = (opcoes: Parameters<typeof montarCarga>[0] = {}): CargaDeFixture => {
  const c = montarCarga({ derivados: entradasDerivados(), ia: entradasIa(), ...opcoes });
  cargas.push(c);
  return c;
};

async function cliente(): Promise<pg.Client> {
  const c = new pg.Client({ connectionString: urlDoPapel("carga", { agrupada: false }, env) });
  await c.connect();
  return c;
}

const PASSOS: readonly PassoDeCarga[] = [
  PASSO_CONJUNTOS,
  ...criarPassosDeReferencia({ pastaOrigens: path.join(FIXTURE, "origens") }),
  ...criarPassosDeLigacoes({ pastaOrigens: path.join(FIXTURE, "origens") }),
];

const carregar = (c: CargaDeFixture, passos: readonly PassoDeCarga[] = PASSOS) =>
  executarCargaMapa(
    {
      pastaDerivados: c.pastaDerivados,
      pastaIa: c.pastaIa,
      lockDerivados: c.lockDerivados,
      lockIa: c.lockIa,
      datasetsYaml: c.datasetsYaml,
      cliente,
    },
    { escrever: () => {}, passos },
  );

const NOMES_DE_LIGACAO = [
  "ligacoes-openbible",
  "ligacoes-pessoa",
  "ligacoes-lugar",
  "ligacoes-paralelas-evento",
];
const doPasso = (r: Awaited<ReturnType<typeof carregar>>, nome: string) =>
  r.passos.find((p) => p.nome === nome);

const TABELAS_DO_MAPA = [
  "mapa_ligacao",
  "mapa_evento_versiculo",
  "mapa_evento",
  "mapa_versiculo_lema",
  "mapa_lema",
  "mapa_fala",
  "mapa_grego_ausente",
  "mapa_lugar",
  "mapa_pessoa",
];

async function fotografia(): Promise<Record<string, string[]>> {
  const saida: Record<string, string[]> = {};
  for (const t of TABELAS_DO_MAPA) {
    const r = await dono.query<{ l: string }>(`select x::text as l from acervo.${t} x order by 1`);
    saida[t] = r.rows.map((l) => l.l);
  }
  return saida;
}

async function selosDoRestante(): Promise<Record<string, string>> {
  const tabelas = await dono.query<{ s: string; t: string }>(
    `select schemaname as s, tablename as t from pg_tables
      where schemaname in ('acervo', 'conteudo', 'privado')
        and tablename not like 'mapa\\_%' and tablename <> 'conjunto_dados'
      order by 1, 2`,
  );
  const saida: Record<string, string> = {};
  for (const { s, t } of tabelas.rows) {
    const r = await dono.query<{ h: string }>(
      `select md5(coalesce(string_agg(x::text, '|' order by x::text), '')) as h from ${s}.${t} x`,
    );
    saida[`${s}.${t}`] = r.rows[0]?.h ?? "";
  }
  return saida;
}

const contar = async (sql: string, parametros: unknown[] = []): Promise<number> =>
  Number((await dono.query(sql, parametros)).rows[0].n);

beforeAll(async () => {
  if (emNeon()) return;
  const preparado = await criarBancoPreparado();
  banco = preparado.banco;
  env = preparado.env;
  dono = new pg.Client({ connectionString: banco.url });
  await dono.connect();
  for (const livro of [40, 41, 42, 43])
    await dono.query(
      "insert into acervo.livro (numero, nome, abreviacao, capitulos) values ($1, $2, $3, 50) on conflict do nothing",
      [livro, `Livro ${livro}`, `L${livro}`],
    );
  for (const id of TEXTO)
    await dono.query(
      "insert into acervo.versiculo (id, livro, capitulo, numero) values ($1, $2, $3, $4) on conflict do nothing",
      [id, Math.floor(id / 1_000_000), Math.floor((id % 1_000_000) / 1000), id % 1000],
    );
}, 180_000);

afterAll(async () => {
  if (emNeon()) return;
  await dono?.end().catch(() => {});
  if (banco) await removerBancoDeExecucao(banco.nome);
});

beforeEach(async () => {
  if (emNeon()) return;
  await dono.query(`truncate ${TABELAS_DO_MAPA.map((t) => `acervo.${t}`).join(", ")} cascade`);
  await dono.query("delete from acervo.mapa_carga_registro");
  await dono.query("delete from acervo.correspondencia_versificacao");
  await dono.query("delete from acervo.conjunto_dados");
  await dono.query(
    `insert into acervo.conjunto_dados (id, nome, versao, commit, licenca, url_licenca, sha256_lock)
     values ('biblia-livre', 'Bíblia Livre', 'v', 'c', 'CC BY 3.0 BR', 'https://exemplo.org', $1)`,
    ["0".repeat(64)],
  );
  for (const id of TEXTO) {
    await dono.query(
      `insert into acervo.correspondencia_versificacao (conjunto_id, ref_externa, versiculo_id, observacao)
       values ('biblia-livre', $1, $2, $3)`,
      [`V${id}`, id, id === MESCLADO ? `texto dentro de V${HOSPEDEIRO}` : null],
    );
  }
});

afterEach(() => {
  for (const c of cargas.splice(0)) c.limpar();
});

describe.skipIf(emNeon())("a carga das Ligações extraídas (plano 03-18)", () => {
  it("a primeira carga insere por tipo; a segunda tem 0 inseridos e 0 atualizados e nada muda", async () => {
    const c = nova();
    const primeira = await carregar(c);
    expect(codigoDeSaida(primeira)).toBe(0);
    expect(primeira.passos.filter((p) => NOMES_DE_LIGACAO.includes(p.nome))).toEqual([
      { nome: "ligacoes-openbible", inseridos: 5, atualizados: 0 },
      { nome: "ligacoes-pessoa", inseridos: 3, atualizados: 0 },
      { nome: "ligacoes-lugar", inseridos: 2, atualizados: 0 },
      { nome: "ligacoes-paralelas-evento", inseridos: 10, atualizados: 0 },
    ]);
    for (const [tipo, n] of [
      ["referencia_cruzada", 5],
      ["pessoa", 3],
      ["lugar", 2],
      ["paralela", 10],
    ] as const)
      expect(
        await contar("select count(*) as n from acervo.mapa_ligacao where tipo = $1", [tipo]),
      ).toBe(n);
    // O que o derivado traz repetido e o teto não viram erro: viram aviso, com a contagem.
    expect(primeira.avisos).toEqual(
      expect.arrayContaining([
        expect.stringContaining("ligacoes-openbible: 1 par(es) repetido(s)"),
        expect.stringContaining(
          "ligacoes-paralelas-evento: 2 par(es) de intervalos repetido(s) entre eventos",
        ),
      ]),
    );

    const antes = await fotografia();
    const segunda = await carregar(c);
    expect(segunda.alvos.derivados.acao).toBe("igual");
    expect(segunda.passos.map((p) => [p.nome, p.inseridos, p.atualizados])).toEqual(
      segunda.passos.map((p) => [p.nome, 0, 0]),
    );
    expect(codigoDeSaida(segunda)).toBe(0);
    expect(await fotografia()).toEqual(antes);
  });

  it("nenhuma extraída sai de `nao_revisada`, e a restrição do banco impede que alguém a revise (T-03-30)", async () => {
    await carregar(nova());
    expect(
      await contar(
        "select count(*) as n from acervo.mapa_ligacao where estado_revisao <> 'nao_revisada'",
      ),
    ).toBe(0);
    expect(
      await contar("select count(*) as n from acervo.mapa_ligacao where origem <> 'extraida'"),
    ).toBe(0);
    expect(
      await contar("select count(*) as n from acervo.mapa_ligacao where revisado_em is not null"),
    ).toBe(0);
    await expect(
      dono.query(
        "update acervo.mapa_ligacao set estado_revisao = 'removida', revisado_em = now(), exibir = false where tipo = 'pessoa'",
      ),
    ).rejects.toMatchObject({ constraint: "mapa_ligacao_extraida_nao_revisada" });
  });

  it("o OpenBible é referência cruzada, nunca `paralela` (D-34); a Paralela é só do Theographic", async () => {
    await carregar(nova());
    expect(
      await contar(
        "select count(*) as n from acervo.mapa_ligacao where conjunto_ou_metodo = 'openbible-referencias' and tipo <> 'referencia_cruzada'",
      ),
    ).toBe(0);
    expect(
      await contar(
        "select count(*) as n from acervo.mapa_ligacao where tipo = 'paralela' and conjunto_ou_metodo <> 'theographic'",
      ),
    ).toBe(0);
    expect(
      await contar(
        "select count(*) as n from acervo.mapa_ligacao where tipo = 'referencia_cruzada' and (votos is null or evento_id is not null)",
      ),
    ).toBe(0);
    expect(
      await contar(
        "select count(*) as n from acervo.mapa_ligacao where tipo = 'paralela' and (votos is not null or evento_id is null)",
      ),
    ).toBe(0);
  });

  it("o par repetido no derivado vale pelo de mais votos, e a Paralela repetida entre eventos fica com o evento de menor id", async () => {
    await carregar(nova());
    const par = await dono.query<{ votos: number }>(
      "select votos from acervo.mapa_ligacao where tipo = 'referencia_cruzada' and a_inicio = 40001001 and b_inicio = 43001001",
    );
    expect(par.rows).toEqual([{ votos: 12 }]);
    const paralela = await dono.query<{ evento_id: string }>(
      "select evento_id from acervo.mapa_ligacao where tipo = 'paralela' and a_inicio = 40001001 and b_inicio = 43001001",
    );
    expect(paralela.rows).toEqual([{ evento_id: "249" }]);
    // O par que só o evento 300 traz fica com o 300.
    const so300 = await dono.query<{ evento_id: string }>(
      "select evento_id from acervo.mapa_ligacao where tipo = 'paralela' and a_inicio = 40001001 and b_inicio = 41005018 and b_fim = 41005019",
    );
    expect(so300.rows).toEqual([{ evento_id: "300" }]);
  });

  it("versao_do_dado vem do registro de conjuntos (commit ou data), nunca de constante", async () => {
    await carregar(nova({ registros: registros(undefined, "commit-especial") }));
    const r = await dono.query<{ conjunto_ou_metodo: string; versao_do_dado: string }>(
      "select distinct conjunto_ou_metodo, versao_do_dado from acervo.mapa_ligacao order by 1",
    );
    expect(r.rows).toEqual([
      { conjunto_ou_metodo: "openbible-referencias", versao_do_dado: "commit-especial" },
      { conjunto_ou_metodo: "theographic", versao_do_dado: "commit-especial" },
    ]);
  });

  it("a leitura pelo aplicativo (`jnf_app`, sem sessão) mostra todas as Ligações extraídas, à mostra", async () => {
    await carregar(nova());
    const app = new pg.Client({ connectionString: urlDoPapel("app", { agrupada: false }, env) });
    await app.connect();
    try {
      const todas = await app.query<{ exibir: boolean; estado_revisao: string }>(
        "select exibir, estado_revisao from acervo.mapa_ligacao",
      );
      expect(todas.rowCount).toBe(20);
      expect(todas.rows.every((l) => l.exibir && l.estado_revisao === "nao_revisada")).toBe(true);
    } finally {
      await app.end();
    }
  });

  it("derivado que mudou (geração nova): atualiza só o que mudou", async () => {
    const c = nova();
    await carregar(c);
    mudarArquivo(
      c,
      "derivados",
      "openbible-referencias.tsv",
      lerFixture("derivados/openbible-referencias.tsv").replace(
        "1022018\t1022018\t30",
        "1022018\t1022018\t41",
      ),
      "openbible-referencias",
    );
    const r = await carregar(c);
    expect(doPasso(r, "ligacoes-openbible")).toEqual({
      nome: "ligacoes-openbible",
      inseridos: 0,
      atualizados: 1,
    });
    for (const nome of NOMES_DE_LIGACAO.slice(1))
      expect(doPasso(r, nome)).toMatchObject({ inseridos: 0, atualizados: 0 });
    expect(await contar("select count(*) as n from acervo.mapa_ligacao where votos = 41")).toBe(1);
  });

  it("o teto de intervalos por evangelho e evento: o excedente fica de fora e aparece no relatório", async () => {
    const intervalos = Array.from({ length: 8 }, (_, i) => ({
      livro: 40,
      inicio: 40001001 + i,
      fim: 40001001 + i,
    }));
    const c = nova();
    mudarArquivo(
      c,
      "derivados",
      "theographic/paralelas-eventos.json",
      JSON.stringify([
        { id: "249", intervalos: [...intervalos, { livro: 43, inicio: 43001001, fim: 43001001 }] },
      ]),
      "theographic",
    );
    const r = await carregar(c);
    // 6 intervalos do Mateus (de 8) × 1 de João, nos dois sentidos.
    expect(doPasso(r, "ligacoes-paralelas-evento")).toMatchObject({ inseridos: 12 });
    expect(r.avisos).toContain(
      "aviso: ligacoes-paralelas-evento: 2 intervalo(s) acima do teto de 6 por evangelho e evento ficaram de fora.",
    );
    expect(
      await contar(
        "select count(*) as n from acervo.mapa_ligacao where tipo = 'paralela' and a_inicio in (40001007, 40001008)",
      ),
    ).toBe(0);
  });

  it("o OpenBible com mais referências por Passagem que o corte do registro reprova, e nada fica gravado", async () => {
    const c = nova();
    const extras = [1, 2, 3, 4]
      .map((n) => `40001001\t40001001\t${1022018 + n}\t${1022018 + n}\t5\n`)
      .join("");
    mudarArquivo(
      c,
      "derivados",
      "openbible-referencias.tsv",
      lerFixture("derivados/openbible-referencias.tsv") + extras,
      "openbible-referencias",
    );
    await expect(carregar(c)).rejects.toThrow(
      "ligacoes-openbible: 1 Passagem(ns) com mais de 5 referências: 40001001-40001001",
    );
    for (const linhas of Object.values(await fotografia())) expect(linhas).toEqual([]);
  });

  it.each([
    [
      "pessoa fora de mapa_pessoa",
      "theographic/versiculo-pessoa.tsv",
      "40001001\tzzz_1\n",
      "ligacoes-pessoa: nó fora de mapa_pessoa: zzz_1",
    ],
    [
      "lugar fora de mapa_lugar",
      "theographic/versiculo-lugar.tsv",
      "40001001\tzzz_2\n",
      "ligacoes-lugar: nó fora de mapa_lugar: zzz_2",
    ],
  ])("%s reprova com rótulo e nada fica gravado", async (_nome, arquivo, linha, mensagem) => {
    const c = nova();
    mudarArquivo(
      c,
      "derivados",
      arquivo,
      lerFixture(`derivados/${arquivo}`) + linha,
      "theographic",
    );
    await expect(carregar(c)).rejects.toThrow(mensagem);
    expect((await fotografia()).mapa_ligacao).toEqual([]);
  });

  it("evento da Paralela que o passo de eventos não carregou reprova", async () => {
    const c = nova();
    mudarArquivo(
      c,
      "derivados",
      "theographic/paralelas-eventos.json",
      JSON.stringify([
        {
          id: "999",
          intervalos: [
            { livro: 40, inicio: 40001001, fim: 40001001 },
            { livro: 43, inicio: 43001001, fim: 43001001 },
          ],
        },
      ]),
      "theographic",
    );
    await expect(carregar(c)).rejects.toThrow(
      "ligacoes-paralelas-evento: evento fora de mapa_evento: 999",
    );
  });

  it("Ligação que o derivado atual deixou de trazer NÃO é apagada: vira conflito (código 3) e o resto confirma", async () => {
    const c = nova();
    await carregar(c);
    const antes = await contar("select count(*) as n from acervo.mapa_ligacao");
    mudarArquivo(
      c,
      "derivados",
      "theographic/versiculo-pessoa.tsv",
      lerFixture("derivados/theographic/versiculo-pessoa.tsv").replace("43001001\tjesus_905\n", ""),
      "theographic",
    );
    mudarArquivo(
      c,
      "derivados",
      "openbible-referencias.tsv",
      lerFixture("derivados/openbible-referencias.tsv").replace(
        "1022018\t1022018\t30",
        "1022018\t1022018\t31",
      ),
      "openbible-referencias",
    );
    const r = await carregar(c);
    expect(r.conflitos).toEqual([
      "ligacoes-pessoa: 1 ligação(ões) no banco que o derivado atual não traz (nada foi apagado)",
    ]);
    expect(codigoDeSaida(r)).toBe(3);
    expect(await contar("select count(*) as n from acervo.mapa_ligacao")).toBe(antes);
    expect(await contar("select count(*) as n from acervo.mapa_ligacao where votos = 31")).toBe(1);
  });

  it("nada fora de `acervo.mapa_*` e `conjunto_dados` é tocado", async () => {
    const antes = await selosDoRestante();
    await carregar(nova());
    expect(await selosDoRestante()).toEqual(antes);
  });

  describe("o derivado tem de estar no lock com a origem do conjunto que o passo usa (rodada 1 do Codex, ALTA)", () => {
    const comOrigem = (caminho: string, origemId: string) =>
      entradasDerivados().map((e) => (e.caminho === caminho ? { ...e, origemId } : e));

    it.each([
      ["openbible-referencias.tsv", "theographic", "ligacoes-openbible", "openbible-referencias"],
      ["theographic/versiculo-pessoa.tsv", "macula-sblgnt", "ligacoes-pessoa", "theographic"],
      [
        "theographic/paralelas-eventos.json",
        "openbible-referencias",
        "ligacoes-paralelas-evento",
        "theographic",
      ],
    ])(
      "%s atribuído a %s: o passo %s reprova e nada fica gravado",
      async (arquivo, origem, passo, conjunto) => {
        const c = nova({ derivados: comOrigem(arquivo, origem) });
        await expect(carregar(c)).rejects.toThrow(
          `${passo}: o derivado está no lock com outra origem que a de ${conjunto}`,
        );
        for (const linhas of Object.values(await fotografia())) expect(linhas).toEqual([]);
      },
    );

    it("a sequência do revisor: lock com a origem trocada e depois um registro mais velho NUNCA leva a versão para trás", async () => {
      const trocado = nova({
        derivados: comOrigem("openbible-referencias.tsv", "theographic"),
        registros: registros(2, "commit-novo"),
      });
      await expect(carregar(trocado)).rejects.toThrow(/outra origem/);
      const antigo = nova({
        derivados: comOrigem("openbible-referencias.tsv", "theographic"),
        registros: registros(1, "commit-velho"),
      });
      await expect(carregar(antigo)).rejects.toThrow(/outra origem/);
      expect(await contar("select count(*) as n from acervo.mapa_ligacao")).toBe(0);
    });
  });

  describe("build antigo não reescreve dado novo", () => {
    it("derivados com geração menor que a do banco: nenhum passo de Ligação escreve, e cada um avisa", async () => {
      const novo = nova();
      mudarArquivo(
        novo,
        "derivados",
        "openbible-referencias.tsv",
        lerFixture("derivados/openbible-referencias.tsv").replace(
          "1022018\t1022018\t30",
          "1022018\t1022018\t77",
        ),
        "openbible-referencias",
      );
      await carregar(novo);
      const antes = await fotografia();
      const antigo = nova(); // geração 1 dos derivados, com os votos antigos
      const r = await carregar(antigo);
      expect(r.alvos.derivados.acao).toBe("pular");
      for (const nome of NOMES_DE_LIGACAO)
        expect(doPasso(r, nome)).toMatchObject({ inseridos: 0, atualizados: 0 });
      expect(r.avisos.filter((a) => a.includes("não tocou nada"))).toHaveLength(11);
      expect(await fotografia()).toEqual(antes);
      expect(await contar("select count(*) as n from acervo.mapa_ligacao where votos = 77")).toBe(
        1,
      );
    });

    it("mesmo lock, `datasets.yaml` ATRÁS do crédito que o banco guarda: a versão do dado não volta para trás", async () => {
      const c = nova({ registros: registros(2, "commit-novo") });
      await carregar(c);
      const antes = await fotografia();
      expect(
        await contar(
          "select count(*) as n from acervo.mapa_ligacao where versao_do_dado = 'commit-novo'",
        ),
      ).toBe(20);

      // Um build antigo: os MESMOS arquivos e o mesmo lock (ação `igual`), mas o registro de créditos na revisão 1 e com outro commit.
      const antigo = nova({ registros: registros(1, "commit-velho") });
      const r = await carregar(antigo);
      expect(r.alvos.derivados.acao).toBe("igual");
      for (const nome of NOMES_DE_LIGACAO)
        expect(doPasso(r, nome)).toMatchObject({ inseridos: 0, atualizados: 0 });
      expect(r.avisos.filter((a) => a.includes("revisão do crédito de"))).toHaveLength(4);
      expect(await fotografia()).toEqual(antes);
      expect(
        await contar(
          "select count(*) as n from acervo.mapa_ligacao where versao_do_dado = 'commit-velho'",
        ),
      ).toBe(0);
    });
  });
});
