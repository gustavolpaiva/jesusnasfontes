import { randomUUID } from "node:crypto";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { urlDoPapel } from "../../../src/db/url";
import {
  type BancoDeExecucao,
  criarBancoPreparado,
  removerBancoDeExecucao,
} from "../../support/banco-local";
import { type CasoDeSessao, criarSessaoDeTeste } from "../../support/sessao-admin-banco";

// Plano 06-25 (migração 0061; ABRE-01, ABRE-02, ABRE-03; AD6-09, AD6-10, AD6-11, AD6-25, AD6-43; T-06-40 a T-06-42): a chave do cadastro aberto
// provada no banco: falha fechada, duas chaves, referência, histórico e privilégios por papel. Banco descartável SÓ deste arquivo; fora do Neon.
// Regra 17: o teste vira `texto_juridico_liberado` como DONO do banco descartável e SEMPRE restaura os dois falsos (`finally`).

const emNeon = () => inject("alvoBanco") === "neon";

const CONFIG = "admin.cadastro_aberto_config";
const HIST = "admin.cadastro_aberto_historico";
const ALTERAR = "select admin.alterar_cadastro_aberto($1, $2, $3)";
const LER = "select admin.cadastro_aberto() as v";
const REF = "ordem-teste-1";

type Papel = "app" | "carga" | "assistente";
const codigoDe = (e: unknown) => (e as { code?: string }).code;

describe.skipIf(emNeon())("Cadastro aberto: a chave (0061)", () => {
  let banco: BancoDeExecucao | undefined;
  let env: Record<string, string>;
  let dono: pg.Client;
  let app: pg.Client;
  let carga: pg.Client;
  let assistente: pg.Client;
  let sessoes: Record<CasoDeSessao, { sessaoId: string; usuarioId: string }>;
  let admin = "";

  const conectar = async (papel: Papel) => {
    const c = new pg.Client({ connectionString: urlDoPapel(papel, { agrupada: false }, env) });
    await c.connect();
    return c;
  };

  async function comoApp<T>(ctx: { admin?: string }, fn: (c: pg.Client) => Promise<T>): Promise<T> {
    await app.query("begin");
    try {
      if (ctx.admin)
        await app.query("select set_config('app.sessao_admin', $1, true)", [ctx.admin]);
      const r = await fn(app);
      await app.query("commit");
      return r;
    } catch (erro) {
      await app.query("rollback");
      throw erro;
    }
  }

  const alterar = (sessao: string | null, aberto: boolean | null, ref: string | null) =>
    comoApp({}, (c) => c.query(ALTERAR, [sessao, aberto, ref]));

  const erroDe = async (sessao: string | null, aberto: boolean | null, ref: string | null) => {
    try {
      await alterar(sessao, aberto, ref);
      return null;
    } catch (erro) {
      return { codigo: codigoDe(erro) ?? "sem-codigo", mensagem: (erro as Error).message };
    }
  };

  const lerChave = async () => (await comoApp({}, (c) => c.query<{ v: boolean }>(LER))).rows[0]?.v;

  const estado = async () =>
    (
      await dono.query<{ aberto: boolean; texto_juridico_liberado: boolean }>(
        `select aberto, texto_juridico_liberado from ${CONFIG}`,
      )
    ).rows;

  const contar = async (tabela: string) =>
    (await dono.query<{ n: number }>(`select count(*)::int as n from ${tabela}`)).rows[0]?.n ?? -1;

  /** Restaura a chave ao repouso (desligada, sem liberação) como DONO; o histórico fica (só acumula). */
  const repouso = () =>
    dono.query(`update ${CONFIG} set aberto = false, texto_juridico_liberado = false`);

  const liberar = (v: boolean) =>
    dono.query(`update ${CONFIG} set texto_juridico_liberado = $1`, [v]);

  beforeAll(async () => {
    const preparado = await criarBancoPreparado();
    banco = preparado.banco;
    env = preparado.env;
    dono = new pg.Client({ connectionString: banco.url });
    await dono.connect();
    app = await conectar("app");
    carga = await conectar("carga");
    assistente = await conectar("assistente");
    const casos: CasoDeSessao[] = [
      "admin-com-segundo-fator",
      "admin-sem-segundo-fator",
      "estudante",
      "geracao-antiga",
      "sessao-vencida",
    ];
    const lidas = await Promise.all(casos.map((c) => criarSessaoDeTeste(dono, c)));
    sessoes = Object.fromEntries(casos.map((c, i) => [c, lidas[i]])) as typeof sessoes;
    admin = sessoes["admin-com-segundo-fator"].sessaoId;
  }, 120_000);

  afterAll(async () => {
    for (const c of [dono, app, carga, assistente]) await c?.end().catch(() => {});
    if (banco) await removerBancoDeExecucao(banco.nome);
  });

  describe("nasce desligada e falha fechada (ABRE-01, T-06-41)", () => {
    it("banco recém-migrado: uma linha, os dois falsos, e `cadastro_aberto()` é falso", async () => {
      expect(await estado()).toEqual([{ aberto: false, texto_juridico_liberado: false }]);
      expect(await lerChave()).toBe(false);
    });

    it("controle positivo: com as duas chaves viradas a leitura vira verdadeira (a leitura enxerga o que deve)", async () => {
      try {
        await dono.query(`update ${CONFIG} set aberto = true, texto_juridico_liberado = true`);
        expect(await lerChave()).toBe(true);
      } finally {
        await repouso();
      }
      expect(await lerChave()).toBe(false);
    });

    it("`aberto` verdadeiro com `texto_juridico_liberado` falso continua falso", async () => {
      try {
        await dono.query(`update ${CONFIG} set aberto = true, texto_juridico_liberado = false`);
        expect(await lerChave()).toBe(false);
      } finally {
        await repouso();
      }
    });

    it("sem a linha única, devolve falso (nunca aberto por ausência)", async () => {
      await dono.query("begin");
      try {
        await dono.query(`update ${CONFIG} set aberto = true, texto_juridico_liberado = true`);
        await dono.query(`delete from ${CONFIG}`);
        const r = await dono.query<{ v: boolean }>(LER);
        expect(r.rows[0]?.v).toBe(false);
      } finally {
        await dono.query("rollback");
      }
      expect(await estado()).toHaveLength(1);
    });

    it("com a leitura falhando (tabela renomeada), devolve falso e não propaga o erro", async () => {
      await dono.query("begin");
      try {
        await dono.query(`update ${CONFIG} set aberto = true, texto_juridico_liberado = true`);
        await dono.query(
          "alter table admin.cadastro_aberto_config rename to cadastro_aberto_config_x",
        );
        const r = await dono.query<{ v: boolean }>(LER);
        expect(r.rows[0]?.v).toBe(false);
      } finally {
        await dono.query("rollback");
      }
      // Controle: desfeito o rename, a tabela está de volta e desligada.
      expect(await estado()).toEqual([{ aberto: false, texto_juridico_liberado: false }]);
    });
  });

  describe("duas chaves para ligar (ABRE-02, T-06-40)", () => {
    it.each(["admin-sem-segundo-fator", "estudante", "geracao-antiga", "sessao-vencida"] as const)(
      "sessão %s leva 42501 e nada muda",
      async (caso) => {
        const h = await contar(HIST);
        const e = await erroDe(sessoes[caso].sessaoId, true, REF);
        expect(e?.codigo).toBe("42501");
        expect(e?.mensagem).not.toContain("texto_juridico_nao_liberado");
        expect(await contar(HIST)).toBe(h);
        expect(await estado()).toEqual([{ aberto: false, texto_juridico_liberado: false }]);
      },
    );

    it("sessão inexistente e nula levam 42501", async () => {
      expect((await erroDe(randomUUID(), true, REF))?.codigo).toBe("42501");
      expect((await erroDe(null, true, REF))?.codigo).toBe("42501");
    });

    it("com segundo fator mas `texto_juridico_liberado` falso: 42501 `texto_juridico_nao_liberado` e nada muda", async () => {
      const h = await contar(HIST);
      const e = await erroDe(admin, true, REF);
      expect(e?.codigo).toBe("42501");
      expect(e?.mensagem).toBe("texto_juridico_nao_liberado");
      expect(await contar(HIST)).toBe(h);
      expect(await estado()).toEqual([{ aberto: false, texto_juridico_liberado: false }]);
      expect(await lerChave()).toBe(false);
    });
  });

  describe("liberado pelo dono: referência, histórico e desligar (ABRE-03, AD6-25)", () => {
    it.each([
      ["referência nula", null],
      ["referência vazia", ""],
      ["referência de 2 caracteres", "ab"],
      ["referência de 201 caracteres", "x".repeat(201)],
      ["referência com invisível", "ordem\u200b123"],
    ] as const)("ligar com %s leva 22023 e nada muda", async (_n, ref) => {
      try {
        await liberar(true);
        const h = await contar(HIST);
        expect((await erroDe(admin, true, ref))?.codigo).toBe("22023");
        expect(await contar(HIST)).toBe(h);
        expect(await lerChave()).toBe(false);
      } finally {
        await repouso();
      }
    });

    it("101 letras decompostas (202 pontos crus) valem: o banco mede depois da NFC e grava a referência composta (06-47.2)", async () => {
      try {
        await liberar(true);
        await alterar(admin, true, "e\u0301".repeat(101));
        expect(await lerChave()).toBe(true);
        const ultima = (
          await dono.query<{ referencia_da_ordem: string }>(
            `select referencia_da_ordem from ${HIST} order by em desc, id limit 1`,
          )
        ).rows[0];
        expect(ultima?.referencia_da_ordem).toBe("\u00e9".repeat(101));
        // Controle negativo: 201 depois da NFC seguem recusados.
        await alterar(admin, false, null);
        expect((await erroDe(admin, true, "e\u0301".repeat(201)))?.codigo).toBe("22023");
      } finally {
        await repouso();
      }
    });

    it("`p_aberto` nulo leva 22023", async () => {
      expect((await erroDe(admin, null, REF))?.codigo).toBe("22023");
    });

    it("referência de 3 e de 200 caracteres ligam; cada mudança grava UMA linha com `por` e referência", async () => {
      try {
        await liberar(true);
        const h0 = await contar(HIST);
        await alterar(admin, true, `  ${"r".repeat(200)}  `);
        expect(await lerChave()).toBe(true);
        expect(await contar(HIST)).toBe(h0 + 1);
        await alterar(admin, false, null);
        expect(await lerChave()).toBe(false);
        await alterar(admin, true, "abc");
        expect(await lerChave()).toBe(true);
        const linhas = (
          await dono.query(
            `select aberto, por, referencia_da_ordem, em from ${HIST} order by em desc, id limit 3`,
          )
        ).rows;
        expect(linhas).toHaveLength(3);
        const porAdmin = sessoes["admin-com-segundo-fator"].usuarioId;
        for (const l of linhas) {
          expect(l.por).toBe(porAdmin);
          expect(l.em).toBeInstanceOf(Date);
        }
        const todas = (
          await dono.query<{ aberto: boolean; referencia_da_ordem: string | null }>(
            `select aberto, referencia_da_ordem from ${HIST} order by em, id`,
          )
        ).rows.slice(-3);
        expect(todas).toEqual([
          { aberto: true, referencia_da_ordem: "r".repeat(200) },
          { aberto: false, referencia_da_ordem: null },
          { aberto: true, referencia_da_ordem: "abc" },
        ]);
        const cfg = (await dono.query(`select por, alterado_em from ${CONFIG}`)).rows[0];
        expect(cfg.por).toBe(porAdmin);
        expect(cfg.alterado_em).toBeInstanceOf(Date);
      } finally {
        await repouso();
      }
    });

    it("desligar com referência nula funciona mesmo com `texto_juridico_liberado` falso (a saída de emergência)", async () => {
      try {
        await dono.query(`update ${CONFIG} set aberto = true, texto_juridico_liberado = false`);
        const h = await contar(HIST);
        await alterar(admin, false, null);
        expect((await estado())[0]?.aberto).toBe(false);
        expect(await contar(HIST)).toBe(h + 1);
      } finally {
        await repouso();
      }
    });

    it("desligar também exige o segundo fator", async () => {
      try {
        await dono.query(`update ${CONFIG} set aberto = true, texto_juridico_liberado = true`);
        const e = await erroDe(sessoes.estudante.sessaoId, false, null);
        expect(e?.codigo).toBe("42501");
        expect((await estado())[0]?.aberto).toBe(true);
      } finally {
        await repouso();
      }
    });

    it("pedir o estado em que a chave já está não muda nem grava histórico", async () => {
      const h = await contar(HIST);
      await alterar(admin, false, null);
      expect(await contar(HIST)).toBe(h);
    });

    it("o `texto_juridico_liberado` do dono NÃO é mexido pela função", async () => {
      try {
        await liberar(true);
        await alterar(admin, true, REF);
        await alterar(admin, false, null);
        expect((await estado())[0]?.texto_juridico_liberado).toBe(true);
      } finally {
        await repouso();
      }
    });

    it("o Admin com segundo fator lê o histórico pela política; sem sessão de Admin lê zero linhas", async () => {
      try {
        await liberar(true);
        await alterar(admin, true, REF);
        const total = await contar(HIST);
        expect(total).toBeGreaterThan(0);
        const com = await comoApp({ admin }, (c) => c.query(`select 1 from ${HIST}`));
        expect(com.rowCount).toBe(total);
        const sem = await comoApp({}, (c) => c.query(`select 1 from ${HIST}`));
        expect(sem.rowCount).toBe(0);
        const estudante = await comoApp({ admin: sessoes.estudante.sessaoId }, (c) =>
          c.query(`select 1 from ${HIST}`),
        );
        expect(estudante.rowCount).toBe(0);
      } finally {
        await repouso();
      }
    });
  });

  describe("privilégios por papel (T-06-40, T-06-42)", () => {
    const negado = async (c: pg.Client, sql: string, params: unknown[] = []) => {
      await c.query("begin");
      try {
        await c.query(sql, params);
        return null;
      } catch (erro) {
        return codigoDe(erro) ?? "sem-codigo";
      } finally {
        await c.query("rollback");
      }
    };

    it("controle positivo: `jnf_app` lê a config e executa as duas funções", async () => {
      expect((await comoApp({}, (c) => c.query(`select aberto from ${CONFIG}`))).rowCount).toBe(1);
      expect(await lerChave()).toBe(false);
      expect(await negado(app, ALTERAR, [admin, false, null])).toBeNull();
    });

    it.each([
      [
        "update de `texto_juridico_liberado`",
        `update ${CONFIG} set texto_juridico_liberado = true`,
      ],
      ["update de `aberto` direto", `update ${CONFIG} set aberto = true`],
      ["insert na config", `insert into ${CONFIG} (id) values (true)`],
      ["delete na config", `delete from ${CONFIG}`],
      [
        "insert no histórico",
        `insert into ${HIST} (aberto, referencia_da_ordem) values (true, 'abc')`,
      ],
      ["update no histórico", `update ${HIST} set aberto = false`],
      ["delete no histórico", `delete from ${HIST}`],
      ["truncate do histórico", `truncate ${HIST}`],
    ])("`jnf_app`: %s leva 42501", async (_n, sql) => {
      expect(await negado(app, sql)).toBe("42501");
    });

    it.each(["carga", "assistente"] as const)(
      "`jnf_%s` não lê config, histórico nem executa as funções",
      async (papel) => {
        const c = papel === "carga" ? carga : assistente;
        expect(await negado(c, `select * from ${CONFIG}`)).toBe("42501");
        expect(await negado(c, `select * from ${HIST}`)).toBe("42501");
        expect(await negado(c, LER)).toBe("42501");
        expect(await negado(c, ALTERAR, [admin, false, null])).toBe("42501");
      },
    );

    it("nenhuma política de escrita e nenhum privilégio do PUBLIC no catálogo", async () => {
      const r = await dono.query<{ n: number }>(
        `select count(*)::int as n from pg_policy where polrelid in ('${CONFIG}'::regclass, '${HIST}'::regclass) and polcmd <> 'r'`,
      );
      expect(r.rows[0]?.n).toBe(0);
      const p = await dono.query<{ n: number }>(
        `select count(*)::int as n from pg_class c, aclexplode(coalesce(c.relacl, acldefault('r', c.relowner))) x
          where c.oid in ('${CONFIG}'::regclass, '${HIST}'::regclass) and x.grantee = 0`,
      );
      expect(p.rows[0]?.n).toBe(0);
    });
  });
});
