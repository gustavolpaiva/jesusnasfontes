import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { urlDoPapel } from "../../../src/db/url";
import {
  type BancoDeExecucao,
  criarBancoPreparado,
  removerBancoDeExecucao,
} from "../../support/banco-local";
import { type CasoDeSessao, criarSessaoDeTeste } from "../../support/sessao-admin-banco";
import { comTravaDePapeis } from "../../support/trava-de-papeis";

// Fase 03, plano 05 (D-06, D-16, D-17, D-33; MAPA-08, MAPA-09): a Ligação do Mapa, com origem (extraída ou inferida) e estado de revisão.
// Prova, papel por papel e por sessão de Admin, o que cada um lê e escreve, as restrições que mantêm "extraída" e "inferida" separadas,
// o hash do conteúdo gerado pelo banco e a autoverificação da migração 0042 exercitada com concessões indevidas. Cada papel usa a PRÓPRIA
// conexão. Dado sintético, uma linha por situação. Só banco descartável local (a Ligação não existe no Neon dev até o orquestrador aplicar).

const emNeon = () => inject("alvoBanco") === "neon";
const MIGRACAO = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
  "..",
  "db",
  "migrations",
  "0042_acervo_mapa_ligacao.sql",
);
const MATEUS_14_13 = 40014013;
const MATEUS_14_21 = 40014021;
const MARCOS_6_32 = 41006032;
const MARCOS_6_44 = 41006044;

type Linha = {
  tipo: string;
  a_inicio: number;
  a_fim: number;
  b_tipo: string;
  b_id: string | null;
  b_inicio: number | null;
  b_fim: number | null;
  origem: string;
  conjunto_ou_metodo: string;
  versao_do_dado: string;
  votos: number | null;
  evento_id: string | null;
  estado_revisao: string;
  revisado_em: string | null;
  exibir: boolean;
  chave_natural: string;
};

let proxima = 0;
/** Uma Ligação extraída, de passagem a passagem, válida; cada chamada tem chave natural nova. */
function linha(sobre: Partial<Linha> = {}): Linha {
  proxima += 1;
  return {
    tipo: "paralela",
    a_inicio: MATEUS_14_13,
    a_fim: MATEUS_14_21,
    b_tipo: "passagem",
    b_id: null,
    b_inicio: MARCOS_6_32,
    b_fim: MARCOS_6_44,
    origem: "extraida",
    conjunto_ou_metodo: "conjunto-de-teste",
    versao_do_dado: "v0",
    votos: null,
    evento_id: null,
    estado_revisao: "nao_revisada",
    revisado_em: null,
    exibir: true,
    chave_natural: `chave-${proxima}`,
    ...sobre,
  };
}

const COLUNAS = [
  "tipo",
  "a_inicio",
  "a_fim",
  "b_tipo",
  "b_id",
  "b_inicio",
  "b_fim",
  "origem",
  "conjunto_ou_metodo",
  "versao_do_dado",
  "votos",
  "evento_id",
  "estado_revisao",
  "revisado_em",
  "exibir",
  "chave_natural",
] as const;

const SQL_INSERIR = `insert into acervo.mapa_ligacao (${COLUNAS.join(", ")})
  values (${COLUNAS.map((_, i) => `$${i + 1}`).join(", ")}) returning id, conteudo_hash`;
const valores = (l: Linha) => COLUNAS.map((c) => l[c]);

describe.skipIf(emNeon())(
  "Ligação do Mapa: política de linha, restrições e hash (migração 0042)",
  () => {
    let banco: BancoDeExecucao | undefined;
    let env: Record<string, string>;
    let admin: pg.Client;
    let dono: pg.Client;
    let carga: pg.Client;
    let assistente: pg.Client;
    let texto: string;
    const sessoes = {} as Record<CasoDeSessao, string>;

    const conectar = async (papel: "migra" | "carga" | "assistente") => {
      const c = new pg.Client({ connectionString: urlDoPapel(papel, { agrupada: false }, env) });
      await c.connect();
      return c;
    };

    /** As chaves naturais que o `jnf_app` lê, numa transação que carrega a sessão pedida (ou nenhuma). */
    async function leituraDoApp(sessao: string | null): Promise<string[]> {
      const c = new pg.Client({ connectionString: urlDoPapel("app", { agrupada: false }, env) });
      await c.connect();
      try {
        await c.query("begin");
        if (sessao !== null)
          await c.query("select set_config('app.sessao_admin', $1, true)", [sessao]);
        const r = await c.query<{ chave_natural: string }>(
          "select chave_natural from acervo.mapa_ligacao order by chave_natural",
        );
        await c.query("commit");
        return r.rows.map((l) => l.chave_natural);
      } finally {
        await c.end().catch(() => {});
      }
    }

    const codigoDe = (erro: unknown) => {
      const e = erro as { code?: string; constraint?: string };
      return e.code === "23514" || e.code === "23505" ? `${e.code}:${e.constraint}` : e.code;
    };
    const falha = async (fn: () => Promise<unknown>) => fn().then(() => undefined, codigoDe);

    // As cinco situações de visibilidade, semeadas pelo papel de carga (a única que escreve).
    const VISIVEL = "vis-extraida";
    const INFERIDA = "vis-inferida";
    const CONFIRMADA = "vis-confirmada";
    const OCULTA = "oculta-exibir-falso";
    const REMOVIDA = "oculta-removida";

    beforeAll(async () => {
      const preparado = await criarBancoPreparado();
      banco = preparado.banco;
      env = preparado.env;
      admin = new pg.Client({ connectionString: banco.url });
      await admin.connect();
      dono = await conectar("migra");
      carga = await conectar("carga");
      assistente = await conectar("assistente");
      texto = readFileSync(MIGRACAO, "utf8");
      for (const caso of [
        "admin-com-segundo-fator",
        "admin-sem-segundo-fator",
        "estudante",
        "geracao-antiga",
        "sessao-vencida",
      ] as const) {
        sessoes[caso] = (await criarSessaoDeTeste(admin, caso)).sessaoId;
      }
      const agora = new Date().toISOString();
      for (const l of [
        linha({ chave_natural: VISIVEL }),
        linha({
          chave_natural: INFERIDA,
          origem: "inferida",
          tipo: "tema",
          b_tipo: "tema",
          b_id: "tema-de-teste",
          b_inicio: null,
          b_fim: null,
        }),
        linha({
          chave_natural: CONFIRMADA,
          origem: "inferida",
          tipo: "tema",
          b_tipo: "tema",
          b_id: "tema-de-teste",
          b_inicio: null,
          b_fim: null,
          estado_revisao: "confirmada",
          revisado_em: agora,
        }),
        linha({
          chave_natural: OCULTA,
          origem: "inferida",
          tipo: "tema",
          b_tipo: "tema",
          b_id: "tema-oculto",
          b_inicio: null,
          b_fim: null,
          exibir: false,
        }),
        linha({
          chave_natural: REMOVIDA,
          origem: "inferida",
          tipo: "tema",
          b_tipo: "tema",
          b_id: "tema-removido",
          b_inicio: null,
          b_fim: null,
          estado_revisao: "removida",
          revisado_em: agora,
          exibir: true,
        }),
      ]) {
        await carga.query(SQL_INSERIR, valores(l));
      }
    }, 180_000);

    afterAll(async () => {
      for (const c of [dono, carga, assistente, admin]) await c?.end().catch(() => {});
      if (banco) await removerBancoDeExecucao(banco.nome);
    });

    describe("quem lê o quê (T-03-08)", () => {
      it("controle positivo: o dono do banco enxerga as cinco linhas semeadas", async () => {
        const r = await dono.query("select count(*)::int as n from acervo.mapa_ligacao");
        expect(r.rows[0]?.n).toBe(5);
      });

      it("o Estudante (jnf_app sem sessão de Admin) lê só `exibir` e não removida", async () => {
        expect(await leituraDoApp(null)).toEqual([CONFIRMADA, INFERIDA, VISIVEL].sort());
      });

      it("o Admin com segundo fator lê também `exibir = false` e removida", async () => {
        expect(await leituraDoApp(sessoes["admin-com-segundo-fator"])).toEqual(
          [CONFIRMADA, INFERIDA, OCULTA, REMOVIDA, VISIVEL].sort(),
        );
      });

      it.each([
        ["admin-sem-segundo-fator"],
        ["estudante"],
        ["geracao-antiga"],
        ["sessao-vencida"],
      ] as const)("a sessão %s não ganha o que é do Admin", async (caso) => {
        expect(await leituraDoApp(sessoes[caso])).toEqual([CONFIRMADA, INFERIDA, VISIVEL].sort());
      });

      it("uma sessão que não existe não abre nada", async () => {
        expect(await leituraDoApp("00000000-0000-4000-8000-0000000000aa")).toEqual(
          [CONFIRMADA, INFERIDA, VISIVEL].sort(),
        );
      });

      it("o Assistente não lê a tabela (negado por concessão, 42501)", async () => {
        expect(
          await falha(() => assistente.query("select count(*) from acervo.mapa_ligacao")),
        ).toBe("42501");
        expect(
          await falha(() => assistente.query("select chave_natural from acervo.mapa_ligacao")),
        ).toBe("42501");
      });
    });

    describe("quem escreve (T-03-09)", () => {
      const comoApp = async <T>(sessao: string | null, fn: (c: pg.Client) => Promise<T>) => {
        const c = new pg.Client({ connectionString: urlDoPapel("app", { agrupada: false }, env) });
        await c.connect();
        try {
          await c.query("begin");
          if (sessao !== null)
            await c.query("select set_config('app.sessao_admin', $1, true)", [sessao]);
          return await fn(c);
        } finally {
          await c.query("rollback").catch(() => {});
          await c.end().catch(() => {});
        }
      };

      it.each([
        ["sem sessão", null],
        ["com sessão de Admin com segundo fator", "admin-com-segundo-fator"],
      ] as const)("o aplicativo %s não consegue insert, update nem delete", async (_nome, caso) => {
        const sessao = caso === null ? null : sessoes[caso];
        const l = linha();
        expect(await falha(() => comoApp(sessao, (c) => c.query(SQL_INSERIR, valores(l))))).toBe(
          "42501",
        );
        expect(
          await falha(() =>
            comoApp(sessao, (c) =>
              c.query("update acervo.mapa_ligacao set estado_revisao = 'confirmada'"),
            ),
          ),
        ).toBe("42501");
        expect(
          await falha(() => comoApp(sessao, (c) => c.query("delete from acervo.mapa_ligacao"))),
        ).toBe("42501");
        expect(
          await falha(() => comoApp(sessao, (c) => c.query("truncate acervo.mapa_ligacao"))),
        ).toBe("42501");
      });

      it("o Assistente não escreve", async () => {
        expect(await falha(() => assistente.query(SQL_INSERIR, valores(linha())))).toBe("42501");
        expect(await falha(() => assistente.query("delete from acervo.mapa_ligacao"))).toBe(
          "42501",
        );
      });

      it("a carga faz insert, update e delete (nenhuma política a barra) e não faz truncate", async () => {
        const l = linha({ chave_natural: "carga-escreve" });
        const r = await carga.query(SQL_INSERIR, valores(l));
        expect(r.rows).toHaveLength(1);
        const u = await carga.query(
          "update acervo.mapa_ligacao set votos = 7 where chave_natural = $1",
          [l.chave_natural],
        );
        expect(u.rowCount).toBe(1);
        // A carga lê o que escreveu, inclusive o que o Estudante não vê (ela precisa reencontrar a chave natural).
        const oculta = linha({ chave_natural: "carga-oculta", exibir: false });
        await carga.query(SQL_INSERIR, valores(oculta));
        const lida = await carga.query(
          "select 1 from acervo.mapa_ligacao where chave_natural = $1",
          [oculta.chave_natural],
        );
        expect(lida.rowCount).toBe(1);
        const d = await carga.query(
          "delete from acervo.mapa_ligacao where chave_natural = any($1::text[])",
          [[l.chave_natural, oculta.chave_natural]],
        );
        expect(d.rowCount).toBe(2);
        expect(await falha(() => carga.query("truncate acervo.mapa_ligacao"))).toBe("42501");
      });
    });

    describe("restrições da Ligação (D-16, D-17)", () => {
      const inserir = (l: Linha) => carga.query(SQL_INSERIR, valores(l));
      const NO = {
        b_tipo: "tema",
        b_id: "tema-de-teste",
        b_inicio: null,
        b_fim: null,
      } as const;

      it("controle positivo: uma Ligação extraída de passagem e uma inferida de Tema, ambas válidas, entram", async () => {
        const a = linha({ chave_natural: "ok-passagem" });
        const b = linha({
          chave_natural: "ok-tema",
          origem: "inferida",
          tipo: "tema",
          ...NO,
          conjunto_ou_metodo: "tema-ia:v0",
        });
        expect(await falha(() => inserir(a))).toBeUndefined();
        expect(await falha(() => inserir(b))).toBeUndefined();
        await carga.query("delete from acervo.mapa_ligacao where chave_natural like 'ok-%'");
      });

      it("origem extraída com estado de revisão fora de `nao_revisada` falha", async () => {
        for (const estado of ["confirmada", "corrigida", "removida"]) {
          expect(
            await falha(() =>
              inserir(
                linha({
                  origem: "extraida",
                  estado_revisao: estado,
                  revisado_em: new Date().toISOString(),
                }),
              ),
            ),
            estado,
          ).toBe("23514:mapa_ligacao_extraida_nao_revisada");
        }
      });

      it("b_tipo `passagem` sem b_inicio e b_fim falha, com um só dos dois também", async () => {
        for (const sobre of [
          { b_inicio: null, b_fim: null },
          { b_inicio: MARCOS_6_32, b_fim: null },
          { b_inicio: null, b_fim: MARCOS_6_44 },
        ]) {
          expect(await falha(() => inserir(linha(sobre))), JSON.stringify(sobre)).toBe(
            "23514:mapa_ligacao_b_passagem_exige_intervalo",
          );
        }
      });

      it("b_inicio maior que b_fim falha", async () => {
        expect(
          await falha(() => inserir(linha({ b_inicio: MARCOS_6_44, b_fim: MARCOS_6_32 }))),
        ).toBe("23514:mapa_ligacao_b_passagem_exige_intervalo");
      });

      it("b_tipo de nó (pessoa, lugar, tema, pericope) sem b_id falha", async () => {
        for (const b_tipo of ["pessoa", "lugar", "tema", "pericope"]) {
          expect(
            await falha(() => inserir(linha({ b_tipo, b_id: null, b_inicio: null, b_fim: null }))),
            b_tipo,
          ).toBe("23514:mapa_ligacao_b_no_exige_id");
        }
      });

      it("estado confirmada, corrigida ou removida sem `revisado_em` falha", async () => {
        for (const estado of ["confirmada", "corrigida", "removida"]) {
          expect(
            await falha(() =>
              inserir(
                linha({
                  origem: "inferida",
                  tipo: "tema",
                  ...NO,
                  estado_revisao: estado,
                  revisado_em: null,
                }),
              ),
            ),
            estado,
          ).toBe("23514:mapa_ligacao_revisao_exige_data");
        }
      });

      it("a_inicio maior que a_fim falha", async () => {
        expect(
          await falha(() => inserir(linha({ a_inicio: MATEUS_14_21, a_fim: MATEUS_14_13 }))),
        ).toBe("23514:mapa_ligacao_a_intervalo");
      });

      it("chave natural repetida falha", async () => {
        const l = linha({ chave_natural: "repetida" });
        await inserir(l);
        try {
          expect(await falha(() => inserir({ ...l }))).toBe(
            "23505:mapa_ligacao_chave_natural_unica",
          );
        } finally {
          await carga.query("delete from acervo.mapa_ligacao where chave_natural = 'repetida'");
        }
      });

      it.each([
        ["tipo", { tipo: "evento" }, "23514:mapa_ligacao_tipo_valido"],
        ["b_tipo", { b_tipo: "fonte", b_id: "x" }, "23514:mapa_ligacao_b_tipo_valido"],
        ["origem", { origem: "importada" }, "23514:mapa_ligacao_origem_valida"],
        [
          "estado",
          { estado_revisao: "aprovada", revisado_em: "2026-01-01T00:00:00Z", origem: "inferida" },
          "23514:mapa_ligacao_estado_valido",
        ],
      ] as const)("valor fora da lista fechada em %s falha", async (_nome, sobre, esperado) => {
        expect(await falha(() => inserir(linha(sobre)))).toBe(esperado);
      });

      it("`exibir` e as colunas obrigatórias não aceitam nulo", async () => {
        for (const coluna of [
          "tipo",
          "a_inicio",
          "a_fim",
          "b_tipo",
          "origem",
          "conjunto_ou_metodo",
          "versao_do_dado",
          "estado_revisao",
          "exibir",
          "chave_natural",
        ] as const) {
          expect(await falha(() => inserir({ ...linha(), [coluna]: null } as Linha)), coluna).toBe(
            "23502",
          );
        }
      });

      it("o estado de revisão nasce `nao_revisada` por padrão e `evento_id` aponta para um evento que existe", async () => {
        const padrao = await carga.query<{ estado_revisao: string; valor_anterior: unknown }>(
          `insert into acervo.mapa_ligacao (tipo, a_inicio, a_fim, b_tipo, b_inicio, b_fim, origem,
           conjunto_ou_metodo, versao_do_dado, exibir, chave_natural)
         values ('paralela', $1, $2, 'passagem', $3, $4, 'extraida', 'c', 'v', true, 'padrao-estado')
         returning estado_revisao, valor_anterior`,
          [MATEUS_14_13, MATEUS_14_21, MARCOS_6_32, MARCOS_6_44],
        );
        expect(padrao.rows[0]?.estado_revisao).toBe("nao_revisada");
        expect(padrao.rows[0]?.valor_anterior).toBeNull();
        expect(await falha(() => inserir(linha({ evento_id: "evento-que-nao-existe" })))).toBe(
          "23503",
        );
        await dono.query(
          "insert into acervo.mapa_evento (id, titulo_en, ordem) values ('evento-de-teste', 'Event', 1) on conflict do nothing",
        );
        expect(await falha(() => inserir(linha({ evento_id: "evento-de-teste" })))).toBeUndefined();
        await carga.query(
          "delete from acervo.mapa_ligacao where chave_natural = 'padrao-estado' or evento_id = 'evento-de-teste'",
        );
        await dono.query("delete from acervo.mapa_evento where id = 'evento-de-teste'");
      });

      it("`valor_anterior` guarda JSON e as colunas não guardam quem revisou (D-04)", async () => {
        const colunas = await admin.query<{ column_name: string; data_type: string }>(
          `select column_name, data_type from information_schema.columns
          where table_schema = 'acervo' and table_name = 'mapa_ligacao' order by ordinal_position`,
        );
        const nomes = colunas.rows.map((c) => c.column_name);
        expect(nomes).toContain("valor_anterior");
        expect(colunas.rows.find((c) => c.column_name === "valor_anterior")?.data_type).toBe(
          "jsonb",
        );
        expect(
          nomes.filter((n) => /(^|_)(por|usuario|user|admin|revisor|autor|email)(_|$)/.test(n)),
        ).toEqual([]);
        // Nenhuma coluna de data de negócio além de quando foi revisada e quando nasceu (MAPA-11).
        expect(nomes.filter((n) => /(^|_)(date|year|ano|dt)(_|$)/.test(n))).toEqual([]);
      });

      it("os índices de a, de b e de tipo com estado existem", async () => {
        const r = await admin.query<{ definicao: string }>(
          `select pg_get_indexdef(i.indexrelid) as definicao
           from pg_index i where i.indrelid = 'acervo.mapa_ligacao'::regclass`,
        );
        const defs = r.rows.map((l) => l.definicao);
        expect(defs.some((d) => /\(a_inicio, a_fim\)/.test(d))).toBe(true);
        expect(defs.some((d) => /\(b_tipo, b_id\)/.test(d))).toBe(true);
        expect(defs.some((d) => /\(tipo, estado_revisao, exibir\)/.test(d))).toBe(true);
      });
    });

    describe("o hash do conteúdo, gerado pelo banco", () => {
      const HEX = /^[0-9a-f]{64}$/;
      const hashDe = async (chave: string) =>
        (
          await dono.query<{ conteudo_hash: string }>(
            "select conteudo_hash from acervo.mapa_ligacao where chave_natural = $1",
            [chave],
          )
        ).rows[0]?.conteudo_hash;

      const base = (chave: string) =>
        linha({
          chave_natural: chave,
          origem: "inferida",
          tipo: "tema",
          b_tipo: "tema",
          b_id: "tema-a",
          b_inicio: null,
          b_fim: null,
          votos: 1,
        });

      it("tem 64 caracteres hexadecimais e não aceita valor enviado pela carga (coluna gerada)", async () => {
        const r = await carga.query<{ conteudo_hash: string }>(
          SQL_INSERIR,
          valores(base("hash-1")),
        );
        expect(r.rows[0]?.conteudo_hash).toMatch(HEX);
        const erro = await carga
          .query(
            `insert into acervo.mapa_ligacao (${COLUNAS.join(", ")}, conteudo_hash)
           values (${COLUNAS.map((_, i) => `$${i + 1}`).join(", ")}, $${COLUNAS.length + 1})`,
            [...valores(base("hash-2")), "a".repeat(64)],
          )
          .then(
            () => null,
            (e: { code?: string }) => e,
          );
        expect(erro?.code).toBe("428C9");
        expect(
          await falha(() =>
            carga.query(
              "update acervo.mapa_ligacao set conteudo_hash = $1 where chave_natural = 'hash-1'",
              ["b".repeat(64)],
            ),
          ),
        ).toBe("428C9");
      });

      it("muda quando o estado de revisão, `exibir` ou o alvo mudam", async () => {
        await carga.query(SQL_INSERIR, valores(base("hash-muda")));
        const antes = await hashDe("hash-muda");
        const muda = async (atribuicao: string, volta: string) => {
          await carga.query(
            `update acervo.mapa_ligacao set ${atribuicao} where chave_natural = 'hash-muda'`,
          );
          const depois = await hashDe("hash-muda");
          expect(depois, atribuicao).toMatch(HEX);
          expect(depois, atribuicao).not.toBe(antes);
          await carga.query(
            `update acervo.mapa_ligacao set ${volta} where chave_natural = 'hash-muda'`,
          );
          expect(await hashDe("hash-muda"), `volta de ${atribuicao}`).toBe(antes);
        };
        await muda(
          "estado_revisao = 'confirmada', revisado_em = now()",
          "estado_revisao = 'nao_revisada', revisado_em = null",
        );
        await muda("exibir = false", "exibir = true");
        await muda("b_id = 'tema-b'", "b_id = 'tema-a'");
        await muda("a_inicio = a_inicio + 1", "a_inicio = a_inicio - 1");
        await muda(
          "conjunto_ou_metodo = 'outro-metodo'",
          "conjunto_ou_metodo = 'conjunto-de-teste'",
        );
        await muda("origem = 'extraida', estado_revisao = 'nao_revisada'", "origem = 'inferida'");
      });

      it("não muda quando só `votos`, a versão do dado, a data de revisão ou `valor_anterior` mudam", async () => {
        await carga.query(SQL_INSERIR, valores(base("hash-fixo")));
        const antes = await hashDe("hash-fixo");
        for (const atribuicao of [
          "votos = 99",
          "votos = null",
          "versao_do_dado = 'v9'",
          'valor_anterior = \'{"b_id": "tema-z"}\'::jsonb',
        ]) {
          await carga.query(
            `update acervo.mapa_ligacao set ${atribuicao} where chave_natural = 'hash-fixo'`,
          );
          expect(await hashDe("hash-fixo"), atribuicao).toBe(antes);
        }
      });

      it("é determinístico: duas linhas com o mesmo conteúdo têm o mesmo hash, e dois conteúdos que só se confundem por delimitador têm hashes diferentes", async () => {
        await carga.query(SQL_INSERIR, valores(base("hash-gemeo-1")));
        await carga.query(SQL_INSERIR, valores(base("hash-gemeo-2")));
        expect(await hashDe("hash-gemeo-1")).toBe(await hashDe("hash-gemeo-2"));
        // `b_id` + `conjunto` com a fronteira deslocada (xy|z contra x|yz) e delimitador dentro do texto não colidem.
        const par = (chave: string, b_id: string, conjunto: string) =>
          carga.query(SQL_INSERIR, valores({ ...base(chave), b_id, conjunto_ou_metodo: conjunto }));
        await par("hash-amb-1", "xy", "z");
        await par("hash-amb-2", "x", "yz");
        await par("hash-amb-3", "x|y", "z");
        await par("hash-amb-4", "x", "y|z");
        const hashes: (string | undefined)[] = [];
        for (const chave of ["hash-amb-1", "hash-amb-2", "hash-amb-3", "hash-amb-4"]) {
          hashes.push(await hashDe(chave));
        }
        expect(new Set(hashes).size).toBe(4);
      });

      it("`b_id` nulo e `b_id` vazio dão hashes diferentes (o nulo não vira texto)", async () => {
        await carga.query(SQL_INSERIR, valores(linha({ chave_natural: "hash-nulo" })));
        await carga.query(
          SQL_INSERIR,
          valores(linha({ chave_natural: "hash-vazio", b_tipo: "passagem", b_id: "" })),
        );
        expect(await hashDe("hash-nulo")).not.toBe(await hashDe("hash-vazio"));
      });
    });

    describe("a migração: idempotência e autoverificação", () => {
      const aplicar = async (sql: string) => {
        await dono.query("begin");
        try {
          await dono.query(sql);
          await dono.query("commit");
        } catch (erro) {
          await dono.query("rollback").catch(() => {});
          throw erro;
        }
      };
      const administrador = async (sql: string) => {
        const c = new pg.Client({ connectionString: banco?.url });
        await c.connect();
        try {
          await c.query(sql);
        } finally {
          await c.end();
        }
      };
      const FOTO = `
      select c.relname, c.relacl::text as tabela, c.relrowsecurity, c.relforcerowsecurity,
             (select string_agg(a.attname || '=' || coalesce(a.attacl::text, ''), ';' order by a.attnum)
                from pg_attribute a where a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped) as colunas,
             (select string_agg(p.polname || ':' || p.polcmd::text || ':' || p.polroles::text || ':' || coalesce(pg_get_expr(p.polqual, p.polrelid), '') || ':' || coalesce(pg_get_expr(p.polwithcheck, p.polrelid), ''), ';' order by p.polname)
                from pg_policy p where p.polrelid = c.oid) as politicas
        from pg_class c
       where c.relnamespace = 'acervo'::regnamespace and c.relname in ('mapa_ligacao', 'mapa_ligacao_fonte') order by 1`;
      const blocoDeAutoverificacao = () => {
        const i = texto.lastIndexOf("do $$");
        if (i < 0) throw new Error("a migração 0042 não tem o bloco de autoverificação");
        return texto.slice(i);
      };
      const falhaAlto = async (sql: string) =>
        aplicar(sql).then(
          () => null,
          (e: { code?: string; message?: string }) => e,
        );

      it("não cria esquema e a migração roda duas vezes sem mudar tabelas, dados, políticas nem privilégios", async () => {
        const semComentario = texto.replace(/^--.*$/gm, "");
        expect(semComentario).not.toMatch(/create\s+schema/i);
        expect(semComentario).toMatch(/create\s+table/i);
        const antes = (await admin.query(FOTO)).rows;
        const dadosAntes = (await admin.query("select count(*)::int as n from acervo.mapa_ligacao"))
          .rows[0]?.n;
        expect(antes).toHaveLength(2);
        await aplicar(texto);
        await aplicar(texto);
        expect((await admin.query(FOTO)).rows).toEqual(antes);
        expect(
          (await admin.query("select count(*)::int as n from acervo.mapa_ligacao")).rows[0]?.n,
        ).toBe(dadosAntes);
      });

      it("a 0039 reaplicada sobre a Ligação passa (a varredura de todo mapa_* a aceita)", async () => {
        const t39 = readFileSync(
          path.join(path.dirname(MIGRACAO), "0039_acervo_mapa_nos.sql"),
          "utf8",
        );
        await expect(aplicar(t39)).resolves.toBeUndefined();
      });

      it("controle positivo: sem nada fora da matriz, o bloco sozinho passa", async () => {
        await expect(aplicar(blocoDeAutoverificacao())).resolves.toBeUndefined();
      });

      const CASOS: ReadonlyArray<{
        nome: string;
        conceder: string;
        desfazer: string;
        cita: RegExp;
      }> = [
        {
          nome: "o Assistente lê a tabela",
          conceder: "grant select on acervo.mapa_ligacao to jnf_assistente",
          desfazer: "revoke all on acervo.mapa_ligacao from jnf_assistente",
          cita: /mapa_ligacao.*jnf_assistente/,
        },
        {
          nome: "o Assistente lê uma coluna só",
          conceder: "grant select (votos) on acervo.mapa_ligacao to jnf_assistente",
          desfazer: "revoke all (votos) on acervo.mapa_ligacao from jnf_assistente",
          cita: /mapa_ligacao.*jnf_assistente/,
        },
        {
          nome: "o Assistente escreve numa coluna (insert por coluna)",
          conceder: "grant insert (exibir) on acervo.mapa_ligacao to jnf_assistente",
          desfazer: "revoke all (exibir) on acervo.mapa_ligacao from jnf_assistente",
          cita: /mapa_ligacao.*jnf_assistente/,
        },
        {
          nome: "o público (PUBLIC) lê a tabela, e o revoke por papel não o alcança",
          conceder: "grant select on acervo.mapa_ligacao to public",
          desfazer: "revoke all on acervo.mapa_ligacao from public",
          cita: /mapa_ligacao.*jnf_assistente/,
        },
        {
          nome: "o público (PUBLIC) recebe MAINTAIN, que o revoke por papel não alcança",
          conceder: "grant maintain on acervo.mapa_ligacao to public",
          desfazer: "revoke maintain on acervo.mapa_ligacao from public",
          cita: /mapa_ligacao.*jnf_assistente/,
        },
        {
          nome: "o aplicativo recebe INSERT (escreveria o estado de revisão sem a função)",
          conceder: "grant insert on acervo.mapa_ligacao to jnf_app",
          desfazer: "revoke insert on acervo.mapa_ligacao from jnf_app",
          cita: /mapa_ligacao.*jnf_app/,
        },
        {
          nome: "o aplicativo recebe UPDATE numa coluna só (estado_revisao)",
          conceder: "grant update (estado_revisao) on acervo.mapa_ligacao to jnf_app",
          desfazer: "revoke all (estado_revisao) on acervo.mapa_ligacao from jnf_app",
          cita: /mapa_ligacao.*jnf_app/,
        },
        {
          nome: "o aplicativo recebe DELETE",
          conceder: "grant delete on acervo.mapa_ligacao to jnf_app",
          desfazer: "revoke delete on acervo.mapa_ligacao from jnf_app",
          cita: /mapa_ligacao.*jnf_app/,
        },
        {
          nome: "o aplicativo perde o SELECT",
          conceder: "revoke select on acervo.mapa_ligacao from jnf_app",
          desfazer: "grant select on acervo.mapa_ligacao to jnf_app",
          cita: /mapa_ligacao.*jnf_app/,
        },
        {
          nome: "o aplicativo pode repassar o SELECT (WITH GRANT OPTION)",
          conceder: "grant select on acervo.mapa_ligacao to jnf_app with grant option",
          desfazer: "revoke grant option for select on acervo.mapa_ligacao from jnf_app",
          cita: /mapa_ligacao.*jnf_app.*grant option/,
        },
        {
          nome: "a carga recebe TRUNCATE (apagaria a tabela inteira)",
          conceder: "grant truncate on acervo.mapa_ligacao to jnf_carga",
          desfazer: "revoke truncate on acervo.mapa_ligacao from jnf_carga",
          cita: /mapa_ligacao.*jnf_carga/,
        },
        {
          nome: "a carga recebe REFERENCES numa coluna só",
          conceder: "grant references (id) on acervo.mapa_ligacao to jnf_carga",
          desfazer: "revoke references (id) on acervo.mapa_ligacao from jnf_carga",
          cita: /mapa_ligacao.*jnf_carga/,
        },
        {
          nome: "a carga perde o delete (a matriz exige o DML inteiro)",
          conceder: "revoke delete on acervo.mapa_ligacao from jnf_carga",
          desfazer: "grant delete on acervo.mapa_ligacao to jnf_carga",
          cita: /mapa_ligacao.*jnf_carga/,
        },
        {
          nome: "a carga pode repassar o INSERT (WITH GRANT OPTION)",
          conceder: "grant insert on acervo.mapa_ligacao to jnf_carga with grant option",
          desfazer: "revoke grant option for insert on acervo.mapa_ligacao from jnf_carga",
          cita: /mapa_ligacao.*jnf_carga.*grant option/,
        },
        {
          nome: "a política de linha é desligada (o Estudante leria `exibir = false` e removidas)",
          conceder: "alter table acervo.mapa_ligacao disable row level security",
          desfazer: "alter table acervo.mapa_ligacao enable row level security",
          cita: /mapa_ligacao.*politica de linha/,
        },
        {
          nome: "a política de linha é forçada ao dono (as funções do dono perderiam acesso)",
          conceder: "alter table acervo.mapa_ligacao force row level security",
          desfazer: "alter table acervo.mapa_ligacao no force row level security",
          cita: /mapa_ligacao.*politica de linha/,
        },
        {
          nome: "uma política extra libera tudo ao aplicativo",
          conceder:
            "create policy intrusa on acervo.mapa_ligacao for select to jnf_app using (true)",
          desfazer: "drop policy intrusa on acervo.mapa_ligacao",
          cita: /mapa_ligacao.*politica.*intrusa/,
        },
        {
          nome: "uma política extra libera tudo ao público",
          conceder:
            "create policy intrusa on acervo.mapa_ligacao for select to public using (true)",
          desfazer: "drop policy intrusa on acervo.mapa_ligacao",
          cita: /mapa_ligacao.*politica.*intrusa/,
        },
        {
          nome: "uma política restritiva extra existe (mudaria o que a carga lê)",
          conceder:
            "create policy intrusa on acervo.mapa_ligacao as restrictive for all to jnf_carga using (exibir)",
          desfazer: "drop policy intrusa on acervo.mapa_ligacao",
          cita: /mapa_ligacao.*politica.*intrusa/,
        },
        {
          nome: "a política do Estudante é trocada por uma que libera `exibir = false`",
          conceder:
            "drop policy estudante_ve on acervo.mapa_ligacao; create policy estudante_ve on acervo.mapa_ligacao for select to jnf_app using (true)",
          desfazer:
            "drop policy estudante_ve on acervo.mapa_ligacao; create policy estudante_ve on acervo.mapa_ligacao for select to jnf_app using (exibir and estado_revisao <> 'removida')",
          cita: /mapa_ligacao.*politica.*estudante_ve/,
        },
        {
          nome: "a política do Estudante usa `or` no lugar de `and` (contém as mesmas palavras e libera ocultas e removidas)",
          conceder:
            "drop policy estudante_ve on acervo.mapa_ligacao; create policy estudante_ve on acervo.mapa_ligacao for select to jnf_app using (exibir or estado_revisao <> 'removida')",
          desfazer:
            "drop policy estudante_ve on acervo.mapa_ligacao; create policy estudante_ve on acervo.mapa_ligacao for select to jnf_app using (exibir and estado_revisao <> 'removida')",
          cita: /mapa_ligacao.*politica.*estudante_ve/,
        },
        {
          nome: "a política do Estudante ganha uma saída (`or true` escondido na condição)",
          conceder:
            "drop policy estudante_ve on acervo.mapa_ligacao; create policy estudante_ve on acervo.mapa_ligacao for select to jnf_app using ((exibir and estado_revisao <> 'removida') or estado_revisao = 'removida')",
          desfazer:
            "drop policy estudante_ve on acervo.mapa_ligacao; create policy estudante_ve on acervo.mapa_ligacao for select to jnf_app using (exibir and estado_revisao <> 'removida')",
          cita: /mapa_ligacao.*politica.*estudante_ve/,
        },
        {
          nome: "a política do Admin ganha uma saída (`or exibir`: a condição tem as mesmas palavras)",
          conceder:
            "drop policy admin_ve on acervo.mapa_ligacao; create policy admin_ve on acervo.mapa_ligacao for select to jnf_app using (((select acervo.exigir_admin_mfa(nullif(current_setting('app.sessao_admin', true), '')::uuid)) is not null) or exibir)",
          desfazer:
            "drop policy admin_ve on acervo.mapa_ligacao; create policy admin_ve on acervo.mapa_ligacao for select to jnf_app using ((select acervo.exigir_admin_mfa(nullif(current_setting('app.sessao_admin', true), '')::uuid)) is not null)",
          cita: /mapa_ligacao.*politica.*admin_ve/,
        },
        {
          nome: "o literal da política do Estudante tem parêntese dentro (`'re(movida)'`), que uma normalização apagaria",
          conceder:
            "drop policy estudante_ve on acervo.mapa_ligacao; create policy estudante_ve on acervo.mapa_ligacao for select to jnf_app using (exibir and estado_revisao <> 're(movida)')",
          desfazer:
            "drop policy estudante_ve on acervo.mapa_ligacao; create policy estudante_ve on acervo.mapa_ligacao for select to jnf_app using (exibir and estado_revisao <> 'removida')",
          cita: /mapa_ligacao.*politica.*estudante_ve/,
        },
        {
          nome: "o literal da política do Estudante muda de caixa (`'REMOVIDA'`)",
          conceder:
            "drop policy estudante_ve on acervo.mapa_ligacao; create policy estudante_ve on acervo.mapa_ligacao for select to jnf_app using (exibir and estado_revisao <> 'REMOVIDA')",
          desfazer:
            "drop policy estudante_ve on acervo.mapa_ligacao; create policy estudante_ve on acervo.mapa_ligacao for select to jnf_app using (exibir and estado_revisao <> 'removida')",
          cita: /mapa_ligacao.*politica.*estudante_ve/,
        },
        {
          nome: "a política do Estudante nasce SEM condição (`using` nulo libera todas as linhas)",
          conceder:
            "drop policy estudante_ve on acervo.mapa_ligacao; create policy estudante_ve on acervo.mapa_ligacao for select to jnf_app",
          desfazer:
            "drop policy estudante_ve on acervo.mapa_ligacao; create policy estudante_ve on acervo.mapa_ligacao for select to jnf_app using (exibir and estado_revisao <> 'removida')",
          cita: /mapa_ligacao.*politica.*estudante_ve/,
        },
        {
          nome: "a política do Admin nasce SEM condição (`using` nulo libera todas as linhas)",
          conceder:
            "drop policy admin_ve on acervo.mapa_ligacao; create policy admin_ve on acervo.mapa_ligacao for select to jnf_app",
          desfazer:
            "drop policy admin_ve on acervo.mapa_ligacao; create policy admin_ve on acervo.mapa_ligacao for select to jnf_app using ((select acervo.exigir_admin_mfa(nullif(current_setting('app.sessao_admin', true), '')::uuid)) is not null)",
          cita: /mapa_ligacao.*politica.*admin_ve/,
        },
        {
          nome: "a política da carga nasce SEM condição nem `with check`",
          conceder:
            "drop policy carga_total on acervo.mapa_ligacao; create policy carga_total on acervo.mapa_ligacao for all to jnf_carga",
          desfazer:
            "drop policy carga_total on acervo.mapa_ligacao; create policy carga_total on acervo.mapa_ligacao for all to jnf_carga using (true) with check (true)",
          cita: /mapa_ligacao.*politica.*carga_total/,
        },
        {
          nome: "a política do Admin é trocada por uma que não pede segundo fator",
          conceder:
            "drop policy admin_ve on acervo.mapa_ligacao; create policy admin_ve on acervo.mapa_ligacao for select to jnf_app using (true)",
          desfazer:
            "drop policy admin_ve on acervo.mapa_ligacao; create policy admin_ve on acervo.mapa_ligacao for select to jnf_app using ((select acervo.exigir_admin_mfa(nullif(current_setting('app.sessao_admin', true), '')::uuid)) is not null)",
          cita: /mapa_ligacao.*politica.*admin_ve/,
        },
        {
          nome: "a política da carga ganha uma condição (a carga deixaria de ver linhas)",
          conceder:
            "drop policy carga_total on acervo.mapa_ligacao; create policy carga_total on acervo.mapa_ligacao for all to jnf_carga using (exibir) with check (true)",
          desfazer:
            "drop policy carga_total on acervo.mapa_ligacao; create policy carga_total on acervo.mapa_ligacao for all to jnf_carga using (true) with check (true)",
          cita: /mapa_ligacao.*politica.*carga_total/,
        },
      ];

      it.each(CASOS)("falha alto (42501) quando $nome", async ({ conceder, desfazer, cita }) => {
        await administrador(conceder);
        try {
          const erro = await falhaAlto(blocoDeAutoverificacao());
          expect(erro?.code).toBe("42501");
          expect(erro?.message ?? "").toMatch(cita);
        } finally {
          await administrador(desfazer);
        }
        await expect(aplicar(blocoDeAutoverificacao())).resolves.toBeUndefined();
      });

      // Concessão de papel, posse ou atributo, dentro de uma transação que nunca confirma (papel e banco são globais ao cluster).
      const NA_TRANSACAO: ReadonlyArray<{ nome: string; conceder: () => string; cita: RegExp }> = [
        {
          nome: "o Assistente pode assumir o papel da carga (SET ROLE), mesmo sem herdar privilégio",
          conceder: () => "grant jnf_carga to jnf_assistente with inherit false, set true",
          cita: /jnf_assistente.*jnf_carga/,
        },
        {
          nome: "o aplicativo assume um papel predefinido que lê todos os dados (pg_read_all_data)",
          conceder: () => "grant pg_read_all_data to jnf_app with inherit false, set true",
          cita: /jnf_app.*pg_read_all_data/,
        },
        {
          nome: "o aplicativo é membro do papel de migração",
          conceder: () => "grant jnf_migra to jnf_app with inherit false, set false",
          cita: /jnf_app.*jnf_migra/,
        },
        ...["jnf_app", "jnf_carga", "jnf_assistente"].flatMap((papel) => [
          {
            nome: `${papel} é dono da tabela (o dono reconcede a si mesmo qualquer privilégio)`,
            conceder: () => `alter table acervo.mapa_ligacao owner to ${papel}`,
            cita: new RegExp(`mapa_ligacao.*${papel}.*dono da tabela`),
          },
          {
            nome: `${papel} é dono do esquema acervo`,
            conceder: () => `alter schema acervo owner to ${papel}`,
            cita: new RegExp(`esquema acervo.*${papel}.*dono do esquema`),
          },
          {
            nome: `${papel} é dono do banco`,
            conceder: () => `alter database "${banco?.nome}" owner to ${papel}`,
            cita: new RegExp(`banco .*${papel}.*dono do banco`),
          },
        ]),
        ...[
          ["superuser", "superusuário"],
          ["createrole", "criar papel"],
          ["createdb", "criar banco"],
          ["bypassrls", "ignorar a política de linha"],
          ["replication", "replicação"],
        ].map(([atributo, quem]) => ({
          nome: `o Assistente ganha o atributo de papel de ${quem}`,
          conceder: () => `alter role jnf_assistente with ${atributo}`,
          cita: /papel jnf_assistente tem atributo de papel proibido/,
        })),
      ];

      it.each(NA_TRANSACAO)("reprova quando $nome", async ({ conceder, cita }) => {
        // A concessão mexe em papel, que é global ao cluster: com a trava de papéis, nenhum outro arquivo mexe no mesmo papel no meio.
        const erro = await comTravaDePapeis(banco?.url ?? "", async () => {
          await admin.query("begin");
          try {
            await admin.query(conceder());
            return await admin.query(blocoDeAutoverificacao()).then(
              () => null as { code?: string; message?: string } | null,
              (e: { code?: string; message?: string }) => e,
            );
          } finally {
            await admin.query("rollback");
          }
        });
        expect(erro?.code).toBe("42501");
        expect(erro?.message ?? "").toMatch(cita);
        await expect(aplicar(blocoDeAutoverificacao())).resolves.toBeUndefined();
      });

      it("uma tabela mapa_* de outro plano com outro desenho não reprova a 0042 (escopo da autoverificação)", async () => {
        await dono.query("create table acervo.mapa_de_outro_plano (id integer primary key)");
        try {
          await administrador("grant insert on acervo.mapa_de_outro_plano to jnf_app");
          await expect(aplicar(texto)).resolves.toBeUndefined();
        } finally {
          await dono.query("drop table if exists acervo.mapa_de_outro_plano");
        }
      });
    });
  },
);
