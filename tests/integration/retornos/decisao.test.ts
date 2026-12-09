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

// Plano 06-05 (migração 0059; RET-05, RET-06, RET-08; AD6-01, AD6-03; T-06-09 a T-06-11): a função `admin.decidir_retorno` provada no banco.
// Segundo fator reexigido, decisão única, motivo validado e nada além da decisão muda. Banco descartável SÓ deste arquivo; fora do Neon.
// Texto de teste genérico, nunca de retorno real.

const emNeon = () => inject("alvoBanco") === "neon";

const RETORNO = "privado.retorno";
const DECISAO = "admin.decisao_de_retorno";
const FUNCAO = "select admin.decidir_retorno($1, $2, $3, $4)";
const MOTIVO = "Motivo de teste genérico.";

type Papel = "app" | "carga" | "assistente";
const codigoDe = (e: unknown) => (e as { code?: string }).code;

describe.skipIf(emNeon())("Retorno: decidir (0059)", () => {
  let banco: BancoDeExecucao | undefined;
  let env: Record<string, string>;
  let dono: pg.Client;
  let app: pg.Client;
  let sessoes: Record<CasoDeSessao, { sessaoId: string; usuarioId: string }>;
  let admin = "";

  const conectar = async (papel: Papel) => {
    const c = new pg.Client({ connectionString: urlDoPapel(papel, { agrupada: false }, env) });
    await c.connect();
    return c;
  };

  /** Transação do aplicativo, como `comAdmin` e `comEstudante`. */
  async function como<T>(
    ctx: { estudante?: string; admin?: string },
    fn: (c: pg.Client) => Promise<T>,
  ): Promise<T> {
    await app.query("begin");
    try {
      if (ctx.estudante) {
        await app.query("select set_config('app.estudante_id', $1, true)", [ctx.estudante]);
      }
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

  const decidir = (sessao: string, retorno: string, decisao: string, motivo: string) =>
    como({}, (c) => c.query(FUNCAO, [sessao, retorno, decisao, motivo]));

  const erroDe = async (
    sessao: string | null,
    retorno: string,
    decisao: string | null,
    motivo: string | null,
  ) => {
    try {
      await como({}, (c) => c.query(FUNCAO, [sessao, retorno, decisao, motivo]));
      return null;
    } catch (erro) {
      return codigoDe(erro) ?? "sem-codigo";
    }
  };

  const contar = async (tabela: string) =>
    (await dono.query<{ n: number }>(`select count(*)::int as n from ${tabela}`)).rows[0]?.n ?? -1;

  const novoEstudante = async () => {
    const id = randomUUID();
    await dono.query(`insert into auth."user" (id, email, role) values ($1, $2, 'estudante')`, [
      id,
      `e-${id.slice(0, 8)}@exemplo.invalid`,
    ]);
    return id;
  };

  const semear = async (estudante: string | null) => {
    estudante ??= await novoEstudante();
    const r = await dono.query<{ id: string }>(
      `insert into ${RETORNO} (estudante_id, tipo, alvo, texto) values ($1, 'ajuste', 'site', $2) returning id`,
      [estudante, `Texto de teste ${randomUUID()}`],
    );
    return (r.rows[0] as { id: string }).id;
  };

  /** Contagem de toda tabela de `admin`, `privado` e `acervo`: acatar não pode mexer em nenhuma além da decisão. */
  const FOTO_DAS_CONTAGENS = `
    select c.relnamespace::regnamespace::text as esquema, c.relname::text as tabela
      from pg_class c
     where c.relkind = 'r' and c.relnamespace::regnamespace::text in ('admin', 'privado', 'acervo')
     order by 1, 2`;
  const fotoDeTudo = async () => {
    const tabelas = (await dono.query(FOTO_DAS_CONTAGENS)).rows as {
      esquema: string;
      tabela: string;
    }[];
    const foto: Record<string, number> = {};
    for (const t of tabelas) {
      const nome = `${t.esquema}.${t.tabela}`;
      foto[nome] = await contar(nome);
    }
    return foto;
  };

  beforeAll(async () => {
    const preparado = await criarBancoPreparado();
    banco = preparado.banco;
    env = preparado.env;
    dono = new pg.Client({ connectionString: banco.url });
    await dono.connect();
    app = await conectar("app");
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
    for (const c of [dono, app]) await c?.end().catch(() => {});
    if (banco) await removerBancoDeExecucao(banco.nome);
  });

  describe("decidir com segundo fator", () => {
    it("acatar grava UMA decisão (motivo normalizado, data, `por`) e nenhuma outra tabela muda", async () => {
      const id = await semear(null);
      const antes = await fotoDeTudo();
      await decidir(admin, id, "acatado", `  ${MOTIVO}  `);
      const linhas = await dono.query(`select * from ${DECISAO} where retorno_id = $1`, [id]);
      expect(linhas.rows).toHaveLength(1);
      expect(linhas.rows[0]).toMatchObject({
        decisao: "acatado",
        motivo: MOTIVO,
        por: sessoes["admin-com-segundo-fator"].usuarioId,
      });
      expect(linhas.rows[0].decidido_em).toBeInstanceOf(Date);
      const depois = await fotoDeTudo();
      expect(depois[DECISAO]).toBe((antes[DECISAO] ?? 0) + 1);
      // Controle da medição: a foto enxerga as três famílias de esquema, e tudo o mais ficou igual.
      expect(Object.keys(depois).some((n) => n.startsWith("acervo."))).toBe(true);
      expect(Object.keys(depois).some((n) => n.startsWith("privado."))).toBe(true);
      expect({ ...depois, [DECISAO]: 0 }).toEqual({ ...antes, [DECISAO]: 0 });
    });

    it("recusar grava UMA decisão e nenhuma outra tabela muda", async () => {
      const id = await semear(null);
      const antes = await fotoDeTudo();
      await decidir(admin, id, "recusado", MOTIVO);
      expect(
        (await dono.query(`select decisao from ${DECISAO} where retorno_id = $1`, [id])).rows,
      ).toEqual([{ decisao: "recusado" }]);
      const depois = await fotoDeTudo();
      expect({ ...depois, [DECISAO]: 0 }).toEqual({ ...antes, [DECISAO]: 0 });
    });
  });

  describe("segundo fator reexigido (T-06-09)", () => {
    it.each(["admin-sem-segundo-fator", "estudante", "geracao-antiga", "sessao-vencida"] as const)(
      "sessão %s leva 42501 e nada é gravado",
      async (caso) => {
        const id = await semear(null);
        const d = await contar(DECISAO);
        expect(await erroDe(sessoes[caso].sessaoId, id, "acatado", MOTIVO)).toBe("42501");
        expect(await contar(DECISAO)).toBe(d);
      },
    );

    it("id de sessão inexistente e sessão nula levam 42501 e nada é gravado", async () => {
      const id = await semear(null);
      const d = await contar(DECISAO);
      expect(await erroDe(randomUUID(), id, "acatado", MOTIVO)).toBe("42501");
      expect(await erroDe(null, id, "acatado", MOTIVO)).toBe("42501");
      expect(await contar(DECISAO)).toBe(d);
    });

    it("o contexto da transação não vale: `app.sessao_admin` válido com sessão inválida no argumento ainda leva 42501", async () => {
      const id = await semear(null);
      let codigo: string | undefined;
      try {
        await como({ admin }, (c) =>
          c.query(FUNCAO, [sessoes.estudante.sessaoId, id, "acatado", MOTIVO]),
        );
      } catch (erro) {
        codigo = codigoDe(erro);
      }
      expect(codigo).toBe("42501");
    });
  });

  describe("entrada inválida e decisão única (T-06-10)", () => {
    it.each([
      ["decisão desconhecida", "talvez", MOTIVO],
      ["decisão no gênero da Proposta (aprovada)", "aprovada", MOTIVO],
      ["decisão nula", null, MOTIVO],
      ["motivo de 2 caracteres", "acatado", "ab"],
      ["motivo vazio", "acatado", ""],
      ["motivo só de espaço", "recusado", "     "],
      ["motivo nulo", "recusado", null],
      ["motivo só de quebras de linha", "recusado", "\n\n\n"],
      ["motivo de três U+200B", "recusado", "\u200b\u200b\u200b"],
      ["motivo de três U+1BCA0", "recusado", "\u{1bca0}\u{1bca0}\u{1bca0}"],
      ["motivo de três seletores de variação", "recusado", "\ufe0f\ufe0f\ufe0f"],
      ["motivo com invisível no meio de texto válido", "acatado", "Motivo\u200bválido"],
      ["motivo de três letras que a NFC reduz a duas", "recusado", "e\u0301x"],
      ["motivo só de espaços do Unicode", "acatado", "\u2003\u3000\u00a0\u2003"],
      ["motivo de 2 letras entre quebras de linha", "acatado", "\n\nab\n\n"],
      ["motivo de 1.001 caracteres", "acatado", "x".repeat(1001)],
    ] as const)("%s leva 22023 e nada é gravado", async (_nome, decisao, motivo) => {
      const id = await semear(null);
      const d = await contar(DECISAO);
      expect(await erroDe(admin, id, decisao, motivo)).toBe("22023");
      expect(await contar(DECISAO)).toBe(d);
    });

    it("motivo de 3 e de 1.000 caracteres passam (limites inclusivos)", async () => {
      expect(await erroDe(admin, await semear(null), "recusado", "abc")).toBeNull();
      expect(await erroDe(admin, await semear(null), "recusado", "y".repeat(1000))).toBeNull();
    });

    it("a mensagem do erro não repete o valor enviado", async () => {
      const marca = `valor-${randomUUID()}`;
      let mensagem = "";
      try {
        await decidir(admin, await semear(null), marca, MOTIVO);
      } catch (erro) {
        mensagem = (erro as Error).message;
      }
      expect(mensagem).not.toBe("");
      expect(mensagem).not.toContain(marca);
    });

    it("retorno inexistente leva P0002", async () => {
      expect(await erroDe(admin, randomUUID(), "acatado", MOTIVO)).toBe("P0002");
    });

    it("decidir de novo o mesmo retorno (mesma decisão ou outra) leva 40001 e a primeira permanece", async () => {
      const id = await semear(null);
      await decidir(admin, id, "recusado", "Primeira decisão.");
      expect(await erroDe(admin, id, "acatado", MOTIVO)).toBe("40001");
      expect(await erroDe(admin, id, "recusado", MOTIVO)).toBe("40001");
      const d = await dono.query(`select decisao, motivo from ${DECISAO} where retorno_id = $1`, [
        id,
      ]);
      expect(d.rows).toEqual([{ decisao: "recusado", motivo: "Primeira decisão." }]);
    });

    it("duas decisões concorrentes do mesmo retorno: uma vence e a outra leva 40001; uma só linha", async () => {
      const id = await semear(null);
      const outro = await conectar("app");
      try {
        const rodar = async (c: pg.Client) => {
          await c.query("begin");
          try {
            await c.query(FUNCAO, [admin, id, "acatado", MOTIVO]);
            await c.query("commit");
            return null;
          } catch (erro) {
            await c.query("rollback");
            return codigoDe(erro) ?? "sem-codigo";
          }
        };
        const resultados = await Promise.all([rodar(app), rodar(outro)]);
        expect(resultados.filter((x) => x === null)).toHaveLength(1);
        expect(resultados.filter((x) => x === "40001")).toHaveLength(1);
        const n = await dono.query(
          `select count(*)::int as n from ${DECISAO} where retorno_id = $1`,
          [id],
        );
        expect(n.rows[0]).toEqual({ n: 1 });
      } finally {
        await outro.end().catch(() => {});
      }
    });
  });

  describe("quem lê o resultado e quem executa (T-06-11)", () => {
    it("o Estudante dono lê a decisão do próprio retorno (com o motivo), não a de outro; sem contexto lê zero", async () => {
      const ea = await novoEstudante();
      const eb = await novoEstudante();
      const deA = await semear(ea);
      const deB = await semear(eb);
      await decidir(admin, deA, "acatado", "Motivo visível para A.");
      await decidir(admin, deB, "recusado", "Motivo de B.");
      const lidaPorA = await como({ estudante: ea }, (c) =>
        c.query(`select retorno_id, motivo from ${DECISAO}`),
      );
      expect(lidaPorA.rows.find((l) => l.retorno_id === deA)?.motivo).toBe(
        "Motivo visível para A.",
      );
      expect(lidaPorA.rows.some((l) => l.retorno_id === deB)).toBe(false);
      expect((await como({}, (c) => c.query(`select 1 from ${DECISAO}`))).rows).toHaveLength(0);
      // Controle positivo: o Admin com segundo fator lê todas.
      expect(
        (await como({ admin }, (c) => c.query(`select 1 from ${DECISAO}`))).rows.length,
      ).toBeGreaterThanOrEqual(2);
    });

    it("`jnf_app` não insere, atualiza nem apaga decisão (42501), mesmo como Admin com segundo fator", async () => {
      const id = await semear(null);
      await decidir(admin, id, "acatado", MOTIVO);
      const tentativas = [
        `insert into ${DECISAO} (retorno_id, decisao, motivo) values ('${randomUUID()}', 'acatado', 'abc')`,
        `update ${DECISAO} set motivo = 'outro motivo'`,
        `delete from ${DECISAO}`,
      ];
      for (const sql of tentativas) {
        const codigo = await como({ admin }, (c) => c.query(sql)).then(
          () => null,
          (e: unknown) => codigoDe(e),
        );
        expect(codigo, sql).toBe("42501");
      }
      expect(
        (await dono.query(`select motivo from ${DECISAO} where retorno_id = $1`, [id])).rows,
      ).toEqual([{ motivo: MOTIVO }]);
    });

    it.each(["assistente", "carga"] as const)(
      "o papel %s leva 42501 ao executar a função e nada é gravado",
      async (papel) => {
        const id = await semear(null);
        const c = await conectar(papel);
        const d = await contar(DECISAO);
        try {
          const erro = await c.query(FUNCAO, [admin, id, "acatado", MOTIVO]).then(
            () => null,
            (e: unknown) => codigoDe(e),
          );
          expect(erro).toBe("42501");
        } finally {
          await c.end().catch(() => {});
        }
        expect(await contar(DECISAO)).toBe(d);
      },
    );

    it("apagar o retorno apaga a decisão (cascata); apagar o Admin deixa a decisão com `por` nulo", async () => {
      const id = await semear(null);
      await decidir(admin, id, "acatado", MOTIVO);
      await dono.query(`delete from ${RETORNO} where id = $1`, [id]);
      expect(await contar(`${DECISAO} where retorno_id = '${id}'`)).toBe(0);

      const outro = await semear(null);
      const adminDescartavel = await criarSessaoDeTeste(dono, "admin-com-segundo-fator");
      await decidir(adminDescartavel.sessaoId, outro, "recusado", MOTIVO);
      await dono.query(`delete from auth."user" where id = $1`, [adminDescartavel.usuarioId]);
      expect(
        (await dono.query(`select por from ${DECISAO} where retorno_id = $1`, [outro])).rows,
      ).toEqual([{ por: null }]);
    });
  });
});
