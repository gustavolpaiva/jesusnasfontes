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

// Plano 05-08a (migração 0056; PROP-03, PROP-04; AD5-02, AD5-03; T-05-21 a T-05-25): a função `admin.decidir_proposta_de_fonte` provada no banco.
// Segundo fator reexigido, decisão única, tarefa de ficha só na aprovação e o Acervo intacto. Banco descartável SÓ deste arquivo; fora do Neon.
// Texto de teste genérico, nunca de Proposta real.

const emNeon = () => inject("alvoBanco") === "neon";

const PROPOSTA = "privado.proposta_de_fonte";
const DECISAO = "admin.decisao_de_proposta_de_fonte";
const TAREFA = "admin.tarefa_de_ficha";
const FUNCAO = "select admin.decidir_proposta_de_fonte($1, $2, $3, $4) as tarefa";
const MOTIVO = "Motivo de teste genérico.";

type Papel = "app" | "carga" | "assistente";
const codigoDe = (e: unknown) => (e as { code?: string }).code;

describe.skipIf(emNeon())("Proposta de fonte: decidir (0056)", () => {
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

  /** Transação do aplicativo, como `comAdmin` e `comEstudante`; `confirmar` falso desfaz. */
  async function como<T>(
    ctx: { estudante?: string; admin?: string },
    fn: (c: pg.Client) => Promise<T>,
    confirmar = true,
  ): Promise<T> {
    await app.query("begin");
    try {
      if (ctx.estudante) {
        await app.query("select set_config('app.estudante_id', $1, true)", [ctx.estudante]);
      }
      if (ctx.admin)
        await app.query("select set_config('app.sessao_admin', $1, true)", [ctx.admin]);
      const r = await fn(app);
      await app.query(confirmar ? "commit" : "rollback");
      return r;
    } catch (erro) {
      await app.query("rollback");
      throw erro;
    }
  }

  const decidir = (sessao: string, proposta: string, decisao: string, motivo: string) =>
    como({}, (c) =>
      c.query<{ tarefa: string | null }>(FUNCAO, [sessao, proposta, decisao, motivo]),
    );

  const erroDe = async (
    sessao: string | null,
    proposta: string,
    decisao: string | null,
    motivo: string | null,
  ) => {
    try {
      await como({}, (c) => c.query(FUNCAO, [sessao, proposta, decisao, motivo]));
      return null;
    } catch (erro) {
      return codigoDe(erro) ?? "sem-codigo";
    }
  };

  const contar = async (tabela: string) =>
    (await dono.query<{ n: number }>(`select count(*)::int as n from ${tabela}`)).rows[0]?.n ?? -1;

  /** Cada Proposta nasce de um Estudante novo: o limite de pendentes por Estudante (0057) não interfere nestes casos. */
  const novoEstudante = async () => {
    const id = randomUUID();
    await dono.query(`insert into auth."user" (id, email, role) values ($1, $2, 'estudante')`, [
      id,
      `e-${id.slice(0, 8)}@exemplo.invalid`,
    ]);
    return id;
  };

  const semear = async (estudante: string | null, titulo = `Título ${randomUUID()}`) => {
    estudante ??= await novoEstudante();
    const r = await dono.query<{ id: string }>(
      `insert into ${PROPOSTA} (estudante_id, autor, titulo, edicao, motivo)
       values ($1, 'Autor de teste', $2, 'Edição de teste', 'Motivo do Estudante.') returning id`,
      [estudante, titulo],
    );
    return (r.rows[0] as { id: string }).id;
  };

  const ACERVO = `select (select count(*) from acervo.fonte) as fonte, (select count(*) from acervo.ficha) as ficha,
    (select count(*) from acervo.fonte_secao) as secao, (select count(*) from acervo.fonte_paragrafo) as paragrafo,
    (select count(*) from acervo.ficha_item) as item`;
  const fotoDoAcervo = async () => (await dono.query(ACERVO)).rows[0];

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
    it("aprovar cria UMA decisão e UMA tarefa de ficha em rascunho, devolve o id dela e não toca o Acervo", async () => {
      const id = await semear(null, "Obra aprovada");
      const antes = await fotoDoAcervo();
      const r = await decidir(admin, id, "aprovada", `  ${MOTIVO}  `);
      const tarefa = r.rows[0]?.tarefa;
      expect(tarefa).toMatch(/^[0-9a-f-]{36}$/);
      const decisoes = await dono.query(`select * from ${DECISAO} where proposta_id = $1`, [id]);
      expect(decisoes.rows).toHaveLength(1);
      expect(decisoes.rows[0]).toMatchObject({
        decisao: "aprovada",
        motivo: MOTIVO,
        por: sessoes["admin-com-segundo-fator"].usuarioId,
      });
      const tarefas = await dono.query(`select * from ${TAREFA} where proposta_id = $1`, [id]);
      expect(tarefas.rows).toHaveLength(1);
      expect(tarefas.rows[0]).toMatchObject({
        id: tarefa,
        estado: "rascunho",
        autor: "Autor de teste",
        titulo: "Obra aprovada",
        edicao: "Edição de teste",
      });
      expect(await fotoDoAcervo()).toEqual(antes);
    });

    it("recusar cria UMA decisão, nenhuma tarefa, devolve nulo e não toca o Acervo", async () => {
      const id = await semear(null);
      const antes = await fotoDoAcervo();
      const tarefasAntes = await contar(TAREFA);
      const r = await decidir(admin, id, "recusada", MOTIVO);
      expect(r.rows[0]?.tarefa).toBeNull();
      expect(
        (await dono.query(`select decisao from ${DECISAO} where proposta_id = $1`, [id])).rows,
      ).toEqual([{ decisao: "recusada" }]);
      expect(await contar(TAREFA)).toBe(tarefasAntes);
      expect(await fotoDoAcervo()).toEqual(antes);
    });
  });

  describe("segundo fator reexigido (T-05-21)", () => {
    it.each(["admin-sem-segundo-fator", "estudante", "geracao-antiga", "sessao-vencida"] as const)(
      "sessão %s leva 42501 e nada é gravado",
      async (caso) => {
        const id = await semear(null);
        const [d, t] = [await contar(DECISAO), await contar(TAREFA)];
        expect(await erroDe(sessoes[caso].sessaoId, id, "aprovada", MOTIVO)).toBe("42501");
        expect([await contar(DECISAO), await contar(TAREFA)]).toEqual([d, t]);
      },
    );

    it("id de sessão inexistente e sessão nula levam 42501 e nada é gravado", async () => {
      const id = await semear(null);
      const d = await contar(DECISAO);
      expect(await erroDe(randomUUID(), id, "aprovada", MOTIVO)).toBe("42501");
      expect(await erroDe(null, id, "aprovada", MOTIVO)).toBe("42501");
      expect(await contar(DECISAO)).toBe(d);
    });

    it("o contexto da transação não vale: `app.sessao_admin` válido com sessão inválida no argumento ainda leva 42501", async () => {
      const id = await semear(null);
      let codigo: string | undefined;
      try {
        await como({ admin }, (c) =>
          c.query(FUNCAO, [sessoes.estudante.sessaoId, id, "aprovada", MOTIVO]),
        );
      } catch (erro) {
        codigo = codigoDe(erro);
      }
      expect(codigo).toBe("42501");
    });
  });

  describe("entrada inválida e decisão única (T-05-22)", () => {
    it.each([
      ["decisão desconhecida", "talvez", MOTIVO],
      ["decisão nula", null, MOTIVO],
      ["motivo de 2 caracteres", "aprovada", "ab"],
      ["motivo vazio", "aprovada", ""],
      ["motivo só de espaço", "recusada", "     "],
      ["motivo nulo", "recusada", null],
      ["motivo só de quebras de linha (05-33a, banco r3)", "recusada", "\n\n\n"],
      ["motivo de três U+200B (05-33a, banco r4)", "recusada", "\u200b\u200b\u200b"],
      ["motivo de três U+1BCA0 (05-33a, banco r5)", "recusada", "\u{1bca0}\u{1bca0}\u{1bca0}"],
      ["motivo de três seletores de variação (05-33a, banco r4)", "recusada", "\ufe0f\ufe0f\ufe0f"],
      ["motivo de três letras que a NFC reduz a duas (05-33a, banco r4)", "recusada", "e\u0301x"],
      [
        "motivo só de espaços do Unicode (05-33a, banco r3)",
        "aprovada",
        "\u2003\u3000\u00a0\u2003",
      ],
      ["motivo de 2 letras entre quebras de linha", "aprovada", "\n\nab\n\n"],
      ["motivo de 1.001 caracteres", "aprovada", "x".repeat(1001)],
    ] as const)("%s leva 22023 e nada é gravado", async (_nome, decisao, motivo) => {
      const id = await semear(null);
      const [d, t] = [await contar(DECISAO), await contar(TAREFA)];
      expect(await erroDe(admin, id, decisao, motivo)).toBe("22023");
      expect([await contar(DECISAO), await contar(TAREFA)]).toEqual([d, t]);
    });

    it("motivo de 3 e de 1.000 caracteres passam (limites inclusivos)", async () => {
      expect(await erroDe(admin, await semear(null), "recusada", "abc")).toBeNull();
      expect(await erroDe(admin, await semear(null), "recusada", "y".repeat(1000))).toBeNull();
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

    it("Proposta inexistente leva P0002", async () => {
      expect(await erroDe(admin, randomUUID(), "aprovada", MOTIVO)).toBe("P0002");
    });

    it("decidir de novo a mesma Proposta (mesma decisão ou outra) leva 40001 e a primeira permanece", async () => {
      const id = await semear(null);
      await decidir(admin, id, "recusada", "Primeira decisão.");
      const tarefas = await contar(TAREFA);
      expect(await erroDe(admin, id, "aprovada", MOTIVO)).toBe("40001");
      expect(await erroDe(admin, id, "recusada", MOTIVO)).toBe("40001");
      const d = await dono.query(`select decisao, motivo from ${DECISAO} where proposta_id = $1`, [
        id,
      ]);
      expect(d.rows).toEqual([{ decisao: "recusada", motivo: "Primeira decisão." }]);
      expect(await contar(TAREFA)).toBe(tarefas);
    });

    it("duas decisões concorrentes da mesma Proposta: uma vence e a outra leva 40001; uma só tarefa", async () => {
      const id = await semear(null);
      const outro = await conectar("app");
      try {
        const rodar = async (c: pg.Client) => {
          await c.query("begin");
          try {
            await c.query(FUNCAO, [admin, id, "aprovada", MOTIVO]);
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
          `select count(*)::int as n from ${TAREFA} where proposta_id = $1`,
          [id],
        );
        expect(n.rows[0]).toEqual({ n: 1 });
      } finally {
        await outro.end().catch(() => {});
      }
    });
  });

  describe("quem lê o resultado e quem executa", () => {
    it("o Estudante dono lê a decisão da própria Proposta (com o motivo), não a de outro; sem contexto lê zero; não lê a tarefa", async () => {
      const ea = await novoEstudante();
      const eb = await novoEstudante();
      const deA = await semear(ea);
      const deB = await semear(eb);
      await decidir(admin, deA, "aprovada", "Motivo visível para A.");
      await decidir(admin, deB, "recusada", "Motivo de B.");
      const lidaPorA = await como({ estudante: ea }, (c) =>
        c.query(`select proposta_id, motivo from ${DECISAO}`),
      );
      expect(lidaPorA.rows.find((l) => l.proposta_id === deA)?.motivo).toBe(
        "Motivo visível para A.",
      );
      expect(lidaPorA.rows.some((l) => l.proposta_id === deB)).toBe(false);
      expect((await como({}, (c) => c.query(`select 1 from ${DECISAO}`))).rows).toHaveLength(0);
      expect(
        (await como({ estudante: ea }, (c) => c.query(`select 1 from ${TAREFA}`))).rows,
      ).toHaveLength(0);
      // Controle positivo: o Admin com segundo fator lê a tarefa.
      expect(
        (await como({ admin }, (c) => c.query(`select 1 from ${TAREFA}`))).rows.length,
      ).toBeGreaterThan(0);
    });

    it.each(["assistente", "carga"] as const)(
      "o papel %s leva 42501 ao executar a função e nada é gravado",
      async (papel) => {
        const id = await semear(null);
        const c = await conectar(papel);
        const d = await contar(DECISAO);
        try {
          const erro = await c.query(FUNCAO, [admin, id, "aprovada", MOTIVO]).then(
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
  });
});
