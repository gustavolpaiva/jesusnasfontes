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

// Plano 06-26 (migração 0062; ABRE-04, ABRE-05, ABRE-08, ABRE-09; T-06-44 a T-06-47): a moderação no convite provada no banco.
// A aplicação (`jnf_app`) não aprova ninguém sozinha; `admin.moderar_cadastro` exige o segundo fator, só decide a fila, e a recusa corta o acesso na
// mesma transação. Banco descartável SÓ deste arquivo; fora do Neon. Endereços de teste são fictícios (`.invalid`), nunca de pessoa.

const emNeon = () => inject("alvoBanco") === "neon";

const CONVITE = "admin.convite";
const MODERAR = "select admin.moderar_cadastro($1, $2, $3, $4)";
const MOTIVO = "Motivo de teste genérico.";

type Papel = "app" | "carga" | "assistente";
type Moderacao = "aguardando_email" | "aguardando_admin" | "aprovada" | "recusada";
type Falha = { codigo: string; mensagem: string };
const codigoDe = (e: unknown) => (e as { code?: string }).code ?? "sem-codigo";

describe.skipIf(emNeon())("Cadastro aberto: moderação no convite (0062)", () => {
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

  /** Uma instrução do aplicativo em transação própria; devolve a falha (ou nulo) e nunca deixa a transação aberta. */
  async function tentar(
    cliente: pg.Client,
    sql: string,
    params: unknown[] = [],
  ): Promise<Falha | null> {
    await cliente.query("begin");
    try {
      await cliente.query(sql, params);
      await cliente.query("commit");
      return null;
    } catch (erro) {
      await cliente.query("rollback");
      return { codigo: codigoDe(erro), mensagem: (erro as Error).message };
    }
  }

  const email = () => `${randomUUID()}@exemplo.invalid`;

  /** Semeia, como DONO, um convite e (opcional) a conta do endereço. Devolve o endereço e o id da conta. */
  async function semear(o: {
    origem?: "admin" | "aberto";
    moderacao?: Moderacao;
    estado?: "pendente" | "aceito" | "revogado";
    papel?: "estudante" | "admin" | null;
  }) {
    const endereco = email();
    const papel = o.papel === undefined ? "estudante" : o.papel;
    let contaId: string | null = null;
    if (papel) {
      const r = await dono.query<{ id: string }>(
        `insert into auth."user" (email, email_verified, role) values ($1, true, $2) returning id`,
        [endereco, papel],
      );
      contaId = r.rows[0]?.id ?? null;
    }
    await dono.query(
      `insert into ${CONVITE} (email_norm, estado, origem, moderacao, revogado_em)
       values ($1, $2, $3, $4, case when $2 = 'revogado' then now() end)`,
      [endereco, o.estado ?? "aceito", o.origem ?? "aberto", o.moderacao ?? "aguardando_admin"],
    );
    return { endereco, contaId };
  }

  const linha = async (endereco: string) =>
    (
      await dono.query<{
        estado: string;
        origem: string;
        moderacao: string;
        moderado_em: Date | null;
        moderado_por: string | null;
        motivo_moderacao: string | null;
        revogado_em: Date | null;
      }>(
        `select estado, origem, moderacao, moderado_em, moderado_por, motivo_moderacao, revogado_em
           from ${CONVITE} where email_norm = $1`,
        [endereco],
      )
    ).rows[0];

  const moderar = (
    sessao: string | null,
    endereco: string | null,
    decisao: string | null,
    motivo: string | null,
  ) => tentar(app, MODERAR, [sessao, endereco, decisao, motivo]);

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

  describe("o convite do Admin segue como antes (T-06-46, ABRE-08)", () => {
    it("convite criado sem citar as colunas novas nasce `admin`/`aprovada`, também pela aplicação", async () => {
      const e = email();
      expect(
        await tentar(app, `insert into ${CONVITE} (email_norm, estado) values ($1, 'pendente')`, [
          e,
        ]),
      ).toBeNull();
      expect(await linha(e)).toMatchObject({
        origem: "admin",
        moderacao: "aprovada",
        moderado_por: null,
      });
    });

    it("a aplicação mexer em estado e datas do convite do Admin continua valendo (controle positivo)", async () => {
      const { endereco } = await semear({
        origem: "admin",
        moderacao: "aprovada",
        estado: "pendente",
      });
      expect(
        await tentar(
          app,
          `update ${CONVITE} set estado = 'aceito', aceito_em = now() where email_norm = $1`,
          [endereco],
        ),
      ).toBeNull();
      expect((await linha(endereco))?.estado).toBe("aceito");
    });

    it("a aplicação mudar a moderação de convite do Admin para `aguardando_admin`: 42501", async () => {
      const { endereco } = await semear({
        origem: "admin",
        moderacao: "aprovada",
        estado: "aceito",
      });
      const f = await tentar(
        app,
        `update ${CONVITE} set moderacao = 'aguardando_admin' where email_norm = $1`,
        [endereco],
      );
      expect(f?.codigo).toBe("42501");
      expect((await linha(endereco))?.moderacao).toBe("aprovada");
    });

    it("a aplicação trocar a origem de um convite do Admin para `aberto`: 42501", async () => {
      const { endereco } = await semear({
        origem: "admin",
        moderacao: "aprovada",
        estado: "aceito",
      });
      const f = await tentar(app, `update ${CONVITE} set origem = 'aberto' where email_norm = $1`, [
        endereco,
      ]);
      expect(f?.codigo).toBe("42501");
    });

    it("`origem = 'admin'` com moderação diferente de `aprovada`, e `recusada` sem `revogado`, são recusados pela restrição (23514)", async () => {
      const e = email();
      const a = await dono
        .query(
          `insert into ${CONVITE} (email_norm, estado, origem, moderacao) values ($1, 'aceito', 'admin', 'aguardando_admin')`,
          [e],
        )
        .then(
          () => null,
          (x) => codigoDe(x),
        );
      expect(a).toBe("23514");
      const b = await dono
        .query(
          `insert into ${CONVITE} (email_norm, estado, origem, moderacao) values ($1, 'aceito', 'aberto', 'recusada')`,
          [email()],
        )
        .then(
          () => null,
          (x) => codigoDe(x),
        );
      expect(b).toBe("23514");
    });
  });

  describe("a aplicação não decide a moderação (T-06-44, AD6-40)", () => {
    it("`aberto`/`aguardando_email` vai a `aguardando_admin` (entrar); `aprovada` e `recusada` direto: 42501", async () => {
      const { endereco } = await semear({ moderacao: "aguardando_email", estado: "pendente" });
      for (const alvo of ["aprovada"]) {
        const f = await tentar(app, `update ${CONVITE} set moderacao = $2 where email_norm = $1`, [
          endereco,
          alvo,
        ]);
        expect(f?.codigo, alvo).toBe("42501");
      }
      const r = await tentar(
        app,
        `update ${CONVITE} set moderacao = 'recusada', estado = 'revogado' where email_norm = $1`,
        [endereco],
      );
      expect(r?.codigo).toBe("42501");
      expect((await linha(endereco))?.moderacao).toBe("aguardando_email");
      // Controle positivo: a transição permitida passa.
      expect(
        await tentar(
          app,
          `update ${CONVITE} set moderacao = 'aguardando_admin', estado = 'aceito', aceito_em = now() where email_norm = $1`,
          [endereco],
        ),
      ).toBeNull();
      expect((await linha(endereco))?.moderacao).toBe("aguardando_admin");
    });

    it("da fila `aguardando_admin` a aplicação não aprova nem recusa nem volta atrás: 42501", async () => {
      const { endereco } = await semear({ moderacao: "aguardando_admin", estado: "aceito" });
      for (const alvo of ["aprovada", "aguardando_email"]) {
        const f = await tentar(app, `update ${CONVITE} set moderacao = $2 where email_norm = $1`, [
          endereco,
          alvo,
        ]);
        expect(f?.codigo, alvo).toBe("42501");
      }
      expect((await linha(endereco))?.moderacao).toBe("aguardando_admin");
    });

    it("`update` de `motivo_moderacao`, `moderado_por` e `moderado_em` pela aplicação: 42501 (sem privilégio de coluna)", async () => {
      const { endereco } = await semear({ moderacao: "aguardando_admin", estado: "aceito" });
      for (const set of [
        "motivo_moderacao = 'texto qualquer'",
        `moderado_por = '${sessoes["admin-com-segundo-fator"].usuarioId}'`,
        "moderado_em = now()",
      ]) {
        const f = await tentar(app, `update ${CONVITE} set ${set} where email_norm = $1`, [
          endereco,
        ]);
        expect(f?.codigo, set).toBe("42501");
      }
      const l = await linha(endereco);
      expect(l).toMatchObject({ motivo_moderacao: null, moderado_por: null, moderado_em: null });
    });

    it("INSERT pela aplicação: `aberto`/`aguardando_email` passa; `aberto`/`aprovada`, `aberto`/`aguardando_admin` e `moderado_por` preenchido: 42501", async () => {
      const ok = email();
      // A 0063 recusa todo insert `aberto` pela aplicação com a chave fechada (42501). Este caso mede só o
      // gatilho da 0062; por isso o gatilho do limite fica desligado aqui e volta no `finally`.
      await dono.query(`alter table ${CONVITE} disable trigger limite_do_cadastro_aberto`);
      try {
        expect(
          await tentar(
            app,
            `insert into ${CONVITE} (email_norm, estado, origem, moderacao) values ($1, 'pendente', 'aberto', 'aguardando_email')`,
            [ok],
          ),
        ).toBeNull();
        for (const [origem, moderacao] of [
          ["aberto", "aprovada"],
          ["aberto", "aguardando_admin"],
        ]) {
          const f = await tentar(
            app,
            `insert into ${CONVITE} (email_norm, estado, origem, moderacao) values ($1, 'pendente', $2, $3)`,
            [email(), origem, moderacao],
          );
          expect(f?.codigo, `${origem}/${moderacao}`).toBe("42501");
        }
        const g = await tentar(
          app,
          `insert into ${CONVITE} (email_norm, estado, origem, moderacao, moderado_por) values ($1, 'pendente', 'admin', 'aprovada', $2)`,
          [email(), sessoes.estudante.usuarioId],
        );
        expect(g?.codigo).toBe("42501");
      } finally {
        await dono.query(`alter table ${CONVITE} enable trigger limite_do_cadastro_aberto`);
      }
    });

    it("reabertura: `aberto` revogado volta como `pendente`/`admin`/`aprovada` (ok); `pendente` mantendo `aberto`: 42501", async () => {
      const { endereco } = await semear({ moderacao: "aguardando_admin", estado: "revogado" });
      // `pendente` mantendo `aberto` e `aprovada` (a aplicação aprovando pela reabertura): 42501.
      const g = await tentar(
        app,
        `update ${CONVITE} set estado = 'pendente', moderacao = 'aprovada', revogado_em = null where email_norm = $1`,
        [endereco],
      );
      expect(g?.codigo).toBe("42501");
      // Só o estado muda: a moderação continua `aguardando_admin` (a conta segue em análise, nunca aprovada por isso).
      const f = await tentar(
        app,
        `update ${CONVITE} set estado = 'pendente', revogado_em = null where email_norm = $1`,
        [endereco],
      );
      expect(f).toBeNull();
      expect((await linha(endereco))?.moderacao).toBe("aguardando_admin");
      await dono.query(
        `update ${CONVITE} set estado = 'revogado', revogado_em = now() where email_norm = $1`,
        [endereco],
      );
      expect(
        await tentar(
          app,
          `update ${CONVITE} set estado = 'pendente', origem = 'admin', moderacao = 'aprovada', revogado_em = null where email_norm = $1`,
          [endereco],
        ),
      ).toBeNull();
      expect(await linha(endereco)).toMatchObject({
        estado: "pendente",
        origem: "admin",
        moderacao: "aprovada",
      });
    });

    it("a reabertura só vale a partir de `revogado`: de `aceito` virar `admin`/`aprovada` pela aplicação é 42501", async () => {
      const { endereco } = await semear({ moderacao: "aguardando_admin", estado: "aceito" });
      const f = await tentar(
        app,
        `update ${CONVITE} set origem = 'admin', moderacao = 'aprovada' where email_norm = $1`,
        [endereco],
      );
      expect(f?.codigo).toBe("42501");
    });

    it("sabotagem: sem o gatilho a aplicação aprova sozinha (prova que é ele que impede)", async () => {
      const { endereco } = await semear({ moderacao: "aguardando_admin", estado: "aceito" });
      await dono.query(`alter table ${CONVITE} disable trigger guarda_moderacao`);
      try {
        expect(
          await tentar(app, `update ${CONVITE} set moderacao = 'aprovada' where email_norm = $1`, [
            endereco,
          ]),
        ).toBeNull();
        expect((await linha(endereco))?.moderacao).toBe("aprovada");
      } finally {
        await dono.query(`alter table ${CONVITE} enable trigger guarda_moderacao`);
      }
      const { endereco: outro } = await semear({ moderacao: "aguardando_admin", estado: "aceito" });
      expect(
        (
          await tentar(app, `update ${CONVITE} set moderacao = 'aprovada' where email_norm = $1`, [
            outro,
          ])
        )?.codigo,
      ).toBe("42501");
    });
  });

  describe("`admin.moderar_cadastro`: quem pode e o que decide (T-06-45)", () => {
    it("sem segundo fator, Estudante, geração antiga, sessão vencida, sessão nula ou desconhecida: 42501 e nada muda", async () => {
      const { endereco } = await semear({});
      const sessoesRuins: Array<[string, string | null]> = [
        ["admin-sem-segundo-fator", sessoes["admin-sem-segundo-fator"].sessaoId],
        ["estudante", sessoes.estudante.sessaoId],
        ["geracao-antiga", sessoes["geracao-antiga"].sessaoId],
        ["sessao-vencida", sessoes["sessao-vencida"].sessaoId],
        ["nula", null],
        ["desconhecida", randomUUID()],
      ];
      for (const [nome, sessao] of sessoesRuins) {
        const f = await moderar(sessao, endereco, "aprovada", MOTIVO);
        expect(f?.codigo, nome).toBe("42501");
      }
      expect((await linha(endereco))?.moderacao).toBe("aguardando_admin");
    });

    it("e-mail inexistente (e nulo): P0002", async () => {
      expect((await moderar(admin, email(), "aprovada", MOTIVO))?.codigo).toBe("P0002");
      expect((await moderar(admin, null, "aprovada", MOTIVO))?.codigo).toBe("P0002");
    });

    it("fora da fila: `aguardando_email`, `aprovada`, `recusada`, convite revogado e convite do Admin: 40001", async () => {
      const casos = [
        await semear({ moderacao: "aguardando_email", estado: "pendente" }),
        await semear({ moderacao: "aprovada", estado: "aceito" }),
        await semear({ moderacao: "recusada", estado: "revogado" }),
        await semear({ moderacao: "aguardando_admin", estado: "revogado" }),
        await semear({ origem: "admin", moderacao: "aprovada", estado: "aceito" }),
      ];
      for (const c of casos) {
        const f = await moderar(admin, c.endereco, "aprovada", MOTIVO);
        expect(f?.codigo).toBe("40001");
      }
    });

    it("aprovar com conta de Admin (ou sem conta): 22023 e a fila não muda; recusar conta de Admin também não corta a sessão dele", async () => {
      const a = await semear({ papel: "admin" });
      await dono.query(
        `insert into auth.session (user_id, token, expires_at) values ($1, $2, now() + interval '1 hour')`,
        [a.contaId, randomUUID()],
      );
      expect((await moderar(admin, a.endereco, "aprovada", MOTIVO))?.codigo).toBe("22023");
      expect((await moderar(admin, a.endereco, "recusada", MOTIVO))?.codigo).toBe("22023");
      expect((await linha(a.endereco))?.moderacao).toBe("aguardando_admin");
      const n = await dono.query<{ n: number }>(
        `select count(*)::int as n from auth.session where user_id = $1`,
        [a.contaId],
      );
      expect(n.rows[0]?.n).toBe(1);
      const sem = await semear({ papel: null });
      expect((await moderar(admin, sem.endereco, "aprovada", MOTIVO))?.codigo).toBe("22023");
    });

    it("decisão e motivo inválidos: 22023 (decisão, 2 e 1.001 caracteres, só espaço, invisível)", async () => {
      const { endereco } = await semear({});
      const ruins: Array<[string | null, string | null]> = [
        ["talvez", MOTIVO],
        [null, MOTIVO],
        ["aprovada", "ab"],
        ["aprovada", "x".repeat(1001)],
        ["aprovada", "   \n\n   "],
        ["aprovada", null],
        ["aprovada", "motivo\u200bcom invisivel"],
      ];
      for (const [d, m] of ruins) {
        const f = await moderar(admin, endereco, d, m);
        expect(f?.codigo, `${d}/${m?.length}`).toBe("22023");
      }
      expect((await linha(endereco))?.moderacao).toBe("aguardando_admin");
      // Controle positivo nas bordas: 3 e 1.000 caracteres valem.
      expect(await moderar(admin, endereco, "aprovada", "x".repeat(1000))).toBeNull();
      const outro = await semear({});
      expect(await moderar(admin, outro.endereco, "aprovada", "abc")).toBeNull();
    });

    it("a restrição do banco também recusa motivo fora do tamanho ou invisível escrito pelo dono (23514)", async () => {
      const { endereco } = await semear({});
      for (const m of ["ab", "x".repeat(1001), "oi\u200bx"]) {
        const c = await dono
          .query(`update ${CONVITE} set motivo_moderacao = $2 where email_norm = $1`, [endereco, m])
          .then(
            () => null,
            (x) => codigoDe(x),
          );
        expect(c).toBe("23514");
      }
    });
  });

  describe("decidir", () => {
    it("aprovar: grava `aprovada`, quem, quando e o motivo; o convite segue ativo; a segunda decisão é 40001", async () => {
      const { endereco } = await semear({});
      expect(await moderar(admin, endereco, "aprovada", `  ${MOTIVO}  `)).toBeNull();
      const l = await linha(endereco);
      expect(l).toMatchObject({
        moderacao: "aprovada",
        estado: "aceito",
        origem: "aberto",
        moderado_por: sessoes["admin-com-segundo-fator"].usuarioId,
        motivo_moderacao: MOTIVO,
        revogado_em: null,
      });
      expect(l?.moderado_em).toBeInstanceOf(Date);
      expect((await moderar(admin, endereco, "aprovada", MOTIVO))?.codigo).toBe("40001");
      expect((await moderar(admin, endereco, "recusada", MOTIVO))?.codigo).toBe("40001");
      expect((await linha(endereco))?.moderacao).toBe("aprovada");
    });

    it("cinco decisões simultâneas sobre o mesmo cadastro: uma passa e quatro são 40001", async () => {
      const { endereco } = await semear({});
      const clientes = await Promise.all([1, 2, 3, 4, 5].map(() => conectar("app")));
      try {
        const r = await Promise.all(
          clientes.map((c, i) =>
            tentar(c, MODERAR, [admin, endereco, i % 2 ? "recusada" : "aprovada", MOTIVO]),
          ),
        );
        expect(r.filter((x) => x === null)).toHaveLength(1);
        expect(r.filter((x) => x?.codigo === "40001")).toHaveLength(4);
      } finally {
        await Promise.all(clientes.map((c) => c.end().catch(() => {})));
      }
    });

    it("recusar: `recusada`, `revogado`, motivo e quem; sessões e verificações do endereço somem na mesma transação; as de outra conta ficam", async () => {
      const alvo = await semear({});
      const outra = await semear({ origem: "admin", moderacao: "aprovada", estado: "aceito" });
      for (const c of [alvo, outra]) {
        for (let i = 0; i < 2; i++) {
          await dono.query(
            `insert into auth.session (user_id, token, expires_at) values ($1, $2, now() + interval '1 hour')`,
            [c.contaId, randomUUID()],
          );
        }
        await dono.query(
          `insert into auth.verification (identifier, value, expires_at) values ($1, '123456:0', now() + interval '1 hour')`,
          [`sign-in-otp-${c.endereco}`],
        );
        await dono.query(
          `insert into auth.verification (identifier, value, expires_at) values ($1, '123456:0', now() + interval '1 hour')`,
          [`email-verification-otp-${c.endereco}`],
        );
        await dono.query(
          `insert into auth.verification (identifier, value, expires_at) values ($1, $2, now() + interval '1 hour')`,
          [randomUUID(), JSON.stringify({ type: "magic-link", email: c.endereco })],
        );
      }
      const contar = async (c: { endereco: string; contaId: string | null }) => {
        const s = await dono.query<{ n: number }>(
          `select count(*)::int as n from auth.session where user_id = $1`,
          [c.contaId],
        );
        const v = await dono.query<{ n: number }>(
          `select count(*)::int as n from auth.verification
            where identifier in ('sign-in-otp-' || $1, 'email-verification-otp-' || $1)
               or (value like '{"type":"magic-link"%' and value::jsonb ->> 'email' = $1)`,
          [c.endereco],
        );
        return { sessoes: s.rows[0]?.n, verificacoes: v.rows[0]?.n };
      };
      // Controle positivo: antes da recusa existem 2 sessões e 3 verificações em cada conta.
      expect(await contar(alvo)).toEqual({ sessoes: 2, verificacoes: 3 });
      expect(await moderar(admin, alvo.endereco, "recusada", MOTIVO)).toBeNull();
      expect(await contar(alvo)).toEqual({ sessoes: 0, verificacoes: 0 });
      expect(await contar(outra)).toEqual({ sessoes: 2, verificacoes: 3 });
      const l = await linha(alvo.endereco);
      expect(l).toMatchObject({
        moderacao: "recusada",
        estado: "revogado",
        motivo_moderacao: MOTIVO,
        moderado_por: sessoes["admin-com-segundo-fator"].usuarioId,
      });
      expect(l?.revogado_em).toBeInstanceOf(Date);
      // A conta não é apagada (só o acesso é cortado) e a pessoa fora da fila não é tocada.
      const conta = await dono.query(`select 1 from auth."user" where id = $1`, [alvo.contaId]);
      expect(conta.rowCount).toBe(1);
    });

    it("`conviteAtivo` (estado pendente ou aceito) é falso depois de recusar e continua verdadeiro depois de aprovar", async () => {
      const r = await semear({});
      const a = await semear({});
      await moderar(admin, r.endereco, "recusada", MOTIVO);
      await moderar(admin, a.endereco, "aprovada", MOTIVO);
      const ativo = async (e: string) =>
        (
          await dono.query(
            `select 1 from ${CONVITE} where email_norm = $1 and estado in ('pendente', 'aceito')`,
            [e],
          )
        ).rowCount === 1;
      expect(await ativo(r.endereco)).toBe(false);
      expect(await ativo(a.endereco)).toBe(true);
    });
  });

  describe("privilégios por papel (T-06-44)", () => {
    it("catálogo: `jnf_app` sem update em `moderado_*` e no motivo, com update em `origem`, `moderacao` e `estado`; sem update de tabela", async () => {
      const q = async (coluna: string) =>
        (
          await dono.query<{ v: boolean }>(
            `select has_column_privilege('jnf_app', 'admin.convite', $1, 'update') as v`,
            [coluna],
          )
        ).rows[0]?.v;
      for (const c of ["moderado_em", "moderado_por", "motivo_moderacao"])
        expect(await q(c), c).toBe(false);
      for (const c of ["origem", "moderacao", "estado", "revogado_em"])
        expect(await q(c), c).toBe(true);
      const t = await dono.query<{ v: boolean }>(
        `select has_table_privilege('jnf_app', 'admin.convite', 'update') as v`,
      );
      expect(t.rows[0]?.v).toBe(false);
    });

    it("`jnf_assistente` e `jnf_carga` não leem nem escrevem o convite nem executam a função: 42501", async () => {
      for (const c of [assistente, carga]) {
        expect((await tentar(c, `select * from ${CONVITE}`))?.codigo).toBe("42501");
        expect((await tentar(c, MODERAR, [admin, email(), "aprovada", MOTIVO]))?.codigo).toBe(
          "42501",
        );
      }
    });

    it("`jnf_app` executa a função e não a muda: sem `create or replace` nem `alter` (não é dona)", async () => {
      const f = await tentar(
        app,
        `alter function admin.moderar_cadastro(uuid, text, text, text) security invoker`,
      );
      expect(f?.codigo).toBe("42501");
      const g = await tentar(app, `alter table ${CONVITE} disable trigger guarda_moderacao`);
      expect(g?.codigo).toBe("42501");
    });

    it("moderar_cadastro não escreve nada fora de `admin.convite`, `auth.session` e `auth.verification` (nenhuma tabela privada, nenhum Acervo)", async () => {
      const r = await dono.query<{ def: string }>(
        `select pg_get_functiondef('admin.moderar_cadastro(uuid,text,text,text)'::regprocedure) as def`,
      );
      const def = (r.rows[0]?.def ?? "").toLowerCase();
      const alvos = [...def.matchAll(/(?:insert\s+into|update|delete\s+from)\s+([a-z_."]+)/g)].map(
        (m) => m[1],
      );
      expect(new Set(alvos)).toEqual(
        new Set(["admin.convite", "auth.verification", "auth.session"]),
      );
    });
  });
});
