import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { fabricarComAdmin } from "@/db/com-admin";
import { fabricarComEstudante } from "@/db/com-estudante";
import {
  lerCreditoDaFicha,
  lerOrigemDaFicha,
  ligarTarefaAFicha,
  listarMeusCreditos,
  retirarMeuCredito,
  zerarCreditoPedido,
} from "@/modules/credito-de-fonte/credito";
import { removerConta } from "@/modules/privacidade/remover-conta";
import { decidirProposta } from "@/modules/propostas-de-fonte/admin-decidir";
import { enviarProposta } from "@/modules/propostas-de-fonte/enviar";
import { urlDoPapel } from "../../../src/db/url";
import {
  type BancoDeExecucao,
  criarBancoPreparado,
  removerBancoDeExecucao,
} from "../../support/banco-local";
import { criarSessaoDeTeste } from "../../support/sessao-admin-banco";

// Crédito opcional a quem propôs a Fonte (migração 0065; pedido do dono, 10/12/2026). Banco descartável SÓ deste arquivo; fora do Neon.
// Cobre: o envio com e sem crédito, a leitura pública (só ficha visível e ligada, nunca fora da função), a retirada pelo dono, a remoção
// pelo Admin, o apagar da conta e a matriz de privilégios. Texto de teste genérico; nenhum nome real.

const emNeon = () => inject("alvoBanco") === "neon";
const CREDITO = "privado.credito_de_proposta";
const TAREFA = "admin.tarefa_de_ficha";
const HASH = "c".repeat(64);
const NOME = "Maria de Teste";

describe.skipIf(emNeon())("crédito de proposta (migração 0065)", () => {
  let banco: BancoDeExecucao | undefined;
  let dono: pg.Client;
  let pool: pg.Pool;
  let comEstudante: ReturnType<typeof fabricarComEstudante>;
  let comAdmin: ReturnType<typeof fabricarComAdmin>;
  let admin = "";
  let estudanteSessao = "";
  let env: Record<string, string | undefined> = {};

  const novoEstudante = async () => {
    const id = randomUUID();
    await dono.query(`insert into auth."user" (id, email, role) values ($1, $2, 'estudante')`, [
      id,
      `e-${id.slice(0, 8)}@exemplo.invalid`,
    ]);
    return id;
  };

  const propor = async (estudante: string, creditoNome?: string) => {
    const r = await enviarProposta(
      estudante,
      {
        autor: "Autor de teste",
        titulo: `Título ${randomUUID()}`,
        edicao: "Edição de teste",
        motivo: "Motivo de teste.",
        ...(creditoNome === undefined ? {} : { creditoNome }),
      },
      { porta: comEstudante },
    );
    if (!r.ok) throw new Error(`envio recusado: ${r.motivo}`);
    return r.id;
  };

  const aprovar = async (propostaId: string) => {
    const r = await decidirProposta(
      admin,
      { propostaId, decisao: "aprovada", motivo: "Vale a ficha." },
      { porta: comAdmin },
    );
    if (!r.ok || r.tarefaId === null) throw new Error("aprovacao falhou");
    return r.tarefaId;
  };

  /** Uma ficha publicada: Fonte de ficha, ficha e, se `visivel`, a verificação com o hash do conteúdo atual. */
  const semearFicha = async (visivel = true) => {
    const f = await dono.query<{ id: string }>(
      `insert into acervo.fonte (slug, titulo, autor, nivel, tipo_texto, idioma, obra_protegida, publicada)
       values ($1, 'Obra de Teste', 'Autora de Teste', 'academica', 'ficha', 'pt', true, $2) returning id`,
      [`obra-${randomUUID().slice(0, 8)}`, visivel],
    );
    const id = (f.rows[0] as { id: string }).id;
    await dono.query(
      `insert into acervo.ficha (fonte_id, edicao_consultada, tese_pt, idioma_trechos, conteudo_hash)
       values ($1, 'Edição de teste', 'Tese de teste.', 'pt', $2)`,
      [id, HASH],
    );
    if (visivel) {
      // O banco recalcula `conteudo_hash` ao gravar a ficha: a verificação vale para o hash que LÁ ficou, não para o que se mandou.
      await dono.query(
        `insert into acervo.verificacao_ficha (ficha_id, ficha_hash)
         select fonte_id, conteudo_hash from acervo.ficha where fonte_id = $1`,
        [id],
      );
    }
    return id;
  };

  const lerNaFicha = (fonteId: string) =>
    drizzle(pool).transaction((tx) => lerCreditoDaFicha(tx, fonteId), { accessMode: "read only" });

  const nomeNoBanco = async (propostaId: string) =>
    (
      await dono.query<{ nome: string }>(`select nome from ${CREDITO} where proposta_id = $1`, [
        propostaId,
      ])
    ).rows[0]?.nome ?? null;

  beforeAll(async () => {
    const preparado = await criarBancoPreparado();
    banco = preparado.banco;
    env = preparado.env;
    Object.assign(process.env, preparado.env);
    dono = new pg.Client({ connectionString: banco.url });
    await dono.connect();
    pool = new pg.Pool({
      connectionString: urlDoPapel("app", { agrupada: false }, preparado.env),
      max: 4,
    });
    pool.on("error", () => {});
    comEstudante = fabricarComEstudante(
      () => drizzle(pool),
      async () => undefined,
    );
    comAdmin = fabricarComAdmin(
      () => drizzle(pool),
      async () => undefined,
    );
    admin = (await criarSessaoDeTeste(dono, "admin-com-segundo-fator")).sessaoId;
    estudanteSessao = (await criarSessaoDeTeste(dono, "estudante")).sessaoId;
  }, 120_000);

  afterAll(async () => {
    await pool?.end().catch(() => {});
    await dono?.end().catch(() => {});
    if (banco) await removerBancoDeExecucao(banco.nome);
  });

  describe("o envio", () => {
    it("com crédito pedido grava o nome, ligado à Proposta e ao Estudante; sem pedido não grava linha", async () => {
      const e = await novoEstudante();
      const com = await propor(e, NOME);
      const sem = await propor(e);
      expect(await nomeNoBanco(com)).toBe(NOME);
      expect(await nomeNoBanco(sem)).toBeNull();
      const dono_ = await dono.query(`select estudante_id from ${CREDITO} where proposta_id = $1`, [
        com,
      ]);
      expect(dono_.rows[0]).toEqual({ estudante_id: e });
    });

    it("o banco recusa nome com `@`, endereço ou invisível mesmo em inserção direta (defesa em profundidade)", async () => {
      const e = await novoEstudante();
      const id = await propor(e);
      for (const ruim of ["a@b.com", "https://x.example", "www.x.example", "Maria\u200bX", "A"]) {
        const r = dono.query(
          `insert into ${CREDITO} (proposta_id, estudante_id, nome) values ($1, $2, $3)`,
          [id, e, ruim],
        );
        await expect(r).rejects.toMatchObject({ code: "23514" });
      }
    });

    it("ninguém grava crédito na Proposta de OUTRA pessoa (a política `dono_envia` olha a Proposta)", async () => {
      const dona = await novoEstudante();
      const intruso = await novoEstudante();
      const alheia = await propor(dona);
      const c = await pool.connect();
      try {
        await c.query("begin");
        await c.query("select set_config('app.estudante_id', $1, true)", [intruso]);
        const r = c.query(
          `insert into ${CREDITO} (proposta_id, estudante_id, nome) values ($1, $2, 'Intruso de Teste')`,
          [alheia, intruso],
        );
        await expect(r).rejects.toMatchObject({ code: "42501" });
      } finally {
        await c.query("rollback").catch(() => {});
        c.release();
      }
      expect(await nomeNoBanco(alheia)).toBeNull();
    });
  });

  describe("a leitura pública (acervo.credito_da_ficha)", () => {
    it("ficha que não veio de Proposta: nada", async () => {
      const ficha = await semearFicha();
      expect(await lerNaFicha(ficha)).toBeNull();
    });

    it("ficha ligada à tarefa de uma Proposta SEM crédito: `um estudante` (nome nulo)", async () => {
      const e = await novoEstudante();
      const tarefa = await aprovar(await propor(e));
      const ficha = await semearFicha();
      expect(await ligarTarefaAFicha(admin, tarefa, ficha, { porta: comAdmin })).toEqual({
        ok: true,
      });
      expect(await lerNaFicha(ficha)).toEqual({ nome: null });
    });

    it("ficha ligada à tarefa de uma Proposta COM crédito: o nome escolhido", async () => {
      const e = await novoEstudante();
      const tarefa = await aprovar(await propor(e, NOME));
      const ficha = await semearFicha();
      await ligarTarefaAFicha(admin, tarefa, ficha, { porta: comAdmin });
      expect(await lerNaFicha(ficha)).toEqual({ nome: NOME });
    });

    it("ficha ligada mas NÃO visível (rascunho, sem verificação): nada, o nome não vaza", async () => {
      const e = await novoEstudante();
      const tarefa = await aprovar(await propor(e, NOME));
      const ficha = await semearFicha(false);
      await ligarTarefaAFicha(admin, tarefa, ficha, { porta: comAdmin });
      expect(await lerNaFicha(ficha)).toBeNull();
    });

    it("tarefa que não nasceu de Proposta, ainda que ligada: nada", async () => {
      const ficha = await semearFicha();
      await dono.query(
        `insert into ${TAREFA} (autor, titulo, edicao, fonte_id, de_proposta) values ('A', 'T', 'E', $1, false)`,
        [ficha],
      );
      expect(await lerNaFicha(ficha)).toBeNull();
    });

    it("o aplicativo NÃO alcança o crédito direto: nem com `app.credito_alvo` posto à mão, nem com a Proposta ligada", async () => {
      const e = await novoEstudante();
      const propostaId = await propor(e, NOME);
      const tarefa = await aprovar(propostaId);
      const ficha = await semearFicha();
      await ligarTarefaAFicha(admin, tarefa, ficha, { porta: comAdmin });
      const c = await pool.connect();
      try {
        await c.query("begin");
        await c.query("select set_config('app.credito_alvo', $1, true)", [propostaId]);
        const r = await c.query(`select count(*)::int as n from ${CREDITO}`);
        expect((r.rows[0] as { n: number }).n).toBe(0);
        // Controle positivo: o MESMO dono, com a própria identidade, enxerga a linha.
        await c.query("select set_config('app.estudante_id', $1, true)", [e]);
        const dele = await c.query(`select count(*)::int as n from ${CREDITO}`);
        expect((dele.rows[0] as { n: number }).n).toBe(1);
      } finally {
        await c.query("rollback").catch(() => {});
        c.release();
      }
    });
  });

  describe("retirar o crédito", () => {
    it("o dono retira: a ficha passa a mostrar `um estudante`; retirar de novo é inofensivo", async () => {
      const e = await novoEstudante();
      const propostaId = await propor(e, NOME);
      const tarefa = await aprovar(propostaId);
      const ficha = await semearFicha();
      await ligarTarefaAFicha(admin, tarefa, ficha, { porta: comAdmin });
      expect(
        (await listarMeusCreditos(e, { porta: comEstudante })).itens.map((c) => c.nome),
      ).toEqual([NOME]);
      expect(await retirarMeuCredito(e, propostaId, { porta: comEstudante })).toEqual({
        ok: true,
        havia: true,
      });
      expect(await lerNaFicha(ficha)).toEqual({ nome: null });
      expect(await listarMeusCreditos(e, { porta: comEstudante })).toEqual({
        itens: [],
        proximoCursor: null,
      });
      expect(await retirarMeuCredito(e, propostaId, { porta: comEstudante })).toEqual({
        ok: true,
        havia: false,
      });
    });

    it("outra pessoa não retira o crédito alheio (zero linhas, sem erro)", async () => {
      const dona = await novoEstudante();
      const outra = await novoEstudante();
      const propostaId = await propor(dona, NOME);
      expect(await retirarMeuCredito(outra, propostaId, { porta: comEstudante })).toEqual({
        ok: true,
        havia: false,
      });
      expect(await nomeNoBanco(propostaId)).toBe(NOME);
    });

    it("identificador que não é uuid é recusado antes do banco", async () => {
      const e = await novoEstudante();
      expect(await retirarMeuCredito(e, "nao-e-uuid", { porta: comEstudante })).toEqual({
        ok: false,
        motivo: "invalida",
      });
    });
  });

  // Revisão cruzada (10/12/2026): as duas listas tinham `limit` sem paginar e escondiam um item necessário. Aqui o volume é de verdade.
  describe("listas sem corte (paginação)", () => {
    it("101 créditos: todos aparecem em páginas, inclusive o mais antigo, e o mais antigo se retira", async () => {
      const e = await novoEstudante();
      // O banco limita as Propostas PENDENTES por pessoa (0057); 101 créditos vêm de Propostas já decididas ao longo do tempo. A semeadura,
      // como dono, desliga esse gatilho só enquanto insere e o religa sempre.
      const gatilho = "alter table privado.proposta_de_fonte";
      await dono.query(`${gatilho} disable trigger limitar_propostas_pendentes`);
      try {
        await dono.query(
          `with p as (
             insert into privado.proposta_de_fonte (estudante_id, autor, titulo, edicao, motivo, criada_em)
             select $1, 'Autor de teste', 'Título em massa ' || g, 'Edição de teste', 'Motivo de teste.',
                    now() - (g || ' seconds')::interval
               from generate_series(1, 101) g
             returning id)
           insert into ${CREDITO} (proposta_id, estudante_id, nome)
           select id, $1, 'Nome em massa' from p`,
          [e],
        );
      } finally {
        await dono.query(`${gatilho} enable trigger limitar_propostas_pendentes`);
      }
      const vistos: string[] = [];
      let cursor: string | null = null;
      let paginas = 0;
      do {
        const pagina = await listarMeusCreditos(e, { porta: comEstudante, cursor });
        expect(pagina.itens.length).toBeLessThanOrEqual(50);
        vistos.push(...pagina.itens.map((c) => c.propostaId));
        cursor = pagina.proximoCursor;
        paginas += 1;
      } while (cursor !== null && paginas < 20);
      expect(vistos).toHaveLength(101);
      expect(new Set(vistos).size).toBe(101);
      const maisAntigo = (
        await dono.query<{ id: string }>(
          `select p.id from privado.proposta_de_fonte p join ${CREDITO} c on c.proposta_id = p.id
            where p.estudante_id = $1 order by p.criada_em asc, p.id asc limit 1`,
          [e],
        )
      ).rows[0]?.id;
      expect(vistos).toContain(maisAntigo);
      expect(await retirarMeuCredito(e, maisAntigo, { porta: comEstudante })).toEqual({
        ok: true,
        havia: true,
      });
      const restantes = await dono.query<{ n: number }>(
        `select count(*)::int as n from ${CREDITO} where estudante_id = $1`,
        [e],
      );
      expect((restantes.rows[0] as { n: number }).n).toBe(100);
    });

    it("cursor adulterado volta à primeira página, sem erro e sem alcançar crédito alheio", async () => {
      const dona = await novoEstudante();
      const outra = await novoEstudante();
      await propor(dona, NOME);
      await propor(outra, "Outro Nome");
      for (const ruim of ["x", "!!!", Buffer.from("a|b").toString("base64url"), "A".repeat(500)]) {
        const p = await listarMeusCreditos(dona, { porta: comEstudante, cursor: ruim });
        expect(p.itens.map((c) => c.nome)).toEqual([NOME]);
      }
    });

    it("mais de 200 tarefas disponíveis: a já ligada à ficha aparece e a tela não oferece ligação impossível", async () => {
      await dono.query(
        `insert into ${TAREFA} (autor, titulo, edicao, de_proposta, criada_em)
         select 'Autor de teste', 'Tarefa em massa ' || g, 'Edição de teste', true,
                now() - interval '1 day' - (g || ' seconds')::interval
           from generate_series(1, 205) g`,
      );
      const e = await novoEstudante();
      const tarefa = await aprovar(await propor(e));
      const ficha = await semearFicha();
      expect(await ligarTarefaAFicha(admin, tarefa, ficha, { porta: comAdmin })).toEqual({
        ok: true,
      });
      const origem = await lerOrigemDaFicha(admin, ficha, { porta: comAdmin });
      expect(origem.ligada?.id).toBe(tarefa);
      expect(origem.disponiveis).toEqual([]);
      expect(origem.proximoCursor).toBeNull();
    });

    it("mais de 200 tarefas disponíveis, ficha sem ligação: as páginas cobrem todas, sem repetir", async () => {
      const ficha = await semearFicha();
      const total = await dono.query<{ n: number }>(
        `select count(*)::int as n from ${TAREFA} where fonte_id is null and de_proposta`,
      );
      const esperado = (total.rows[0] as { n: number }).n;
      expect(esperado).toBeGreaterThan(200);
      const vistos: string[] = [];
      let cursor: string | null = null;
      let paginas = 0;
      do {
        const o = await lerOrigemDaFicha(admin, ficha, { porta: comAdmin, cursor });
        expect(o.ligada).toBeNull();
        vistos.push(...o.disponiveis.map((t) => t.id));
        cursor = o.proximoCursor;
        paginas += 1;
      } while (cursor !== null && paginas < 20);
      expect(vistos).toHaveLength(esperado);
      expect(new Set(vistos).size).toBe(esperado);
    });
  });

  describe("o Admin", () => {
    it("vê o nome pedido na leitura da origem e o remove sem recusar a Fonte", async () => {
      const e = await novoEstudante();
      const propostaId = await propor(e, NOME);
      const tarefa = await aprovar(propostaId);
      const ficha = await semearFicha();
      const antes = await lerOrigemDaFicha(admin, ficha, { porta: comAdmin });
      expect(antes.disponiveis.find((t) => t.id === tarefa)?.creditoNome).toBe(NOME);
      expect(await zerarCreditoPedido(admin, propostaId, { porta: comAdmin })).toEqual({
        ok: true,
        havia: true,
      });
      expect(await nomeNoBanco(propostaId)).toBeNull();
      const decisao = await dono.query(
        `select decisao from admin.decisao_de_proposta_de_fonte where proposta_id = $1`,
        [propostaId],
      );
      expect(decisao.rows[0]).toEqual({ decisao: "aprovada" });
      await ligarTarefaAFicha(admin, tarefa, ficha, { porta: comAdmin });
      expect(await lerNaFicha(ficha)).toEqual({ nome: null });
    });

    it("sessão sem segundo fator (Estudante) não remove nada e não lê a origem", async () => {
      const e = await novoEstudante();
      const propostaId = await propor(e, NOME);
      expect(await zerarCreditoPedido(estudanteSessao, propostaId, { porta: comAdmin })).toEqual({
        ok: true,
        havia: false,
      });
      expect(await nomeNoBanco(propostaId)).toBe(NOME);
      const ficha = await semearFicha();
      const origem = await lerOrigemDaFicha(estudanteSessao, ficha, { porta: comAdmin });
      expect(origem.disponiveis).toEqual([]);
    });

    it("ligar: a segunda ligação da mesma tarefa, ou da mesma ficha, é recusada; ficha ou tarefa inexistente também; sem segundo fator, nunca", async () => {
      const e = await novoEstudante();
      const t1 = await aprovar(await propor(e));
      const t2 = await aprovar(await propor(e));
      const ficha = await semearFicha();
      const outraFicha = await semearFicha();
      expect(await ligarTarefaAFicha(admin, t1, ficha, { porta: comAdmin })).toEqual({ ok: true });
      expect(await ligarTarefaAFicha(admin, t1, outraFicha, { porta: comAdmin })).toEqual({
        ok: false,
        motivo: "ja-ligada",
      });
      expect(await ligarTarefaAFicha(admin, t2, ficha, { porta: comAdmin })).toEqual({
        ok: false,
        motivo: "ja-ligada",
      });
      expect(await ligarTarefaAFicha(admin, t2, randomUUID(), { porta: comAdmin })).toEqual({
        ok: false,
        motivo: "inexistente",
      });
      expect(await ligarTarefaAFicha(admin, randomUUID(), outraFicha, { porta: comAdmin })).toEqual(
        {
          ok: false,
          motivo: "inexistente",
        },
      );
      expect(await ligarTarefaAFicha(estudanteSessao, t2, outraFicha, { porta: comAdmin })).toEqual(
        {
          ok: false,
          motivo: "segundo-fator",
        },
      );
      expect(await ligarTarefaAFicha(admin, "x", "y", { porta: comAdmin })).toEqual({
        ok: false,
        motivo: "invalida",
      });
      const t = await dono.query(`select fonte_id from ${TAREFA} where id = $1`, [t2]);
      expect(t.rows[0]).toEqual({ fonte_id: null });
    });
  });

  describe("apagar a conta", () => {
    it("o nome sai com a conta e a ficha passa a mostrar `um estudante`; a tarefa fica, sem o vínculo", async () => {
      const e = await novoEstudante();
      const propostaId = await propor(e, NOME);
      const tarefa = await aprovar(propostaId);
      const ficha = await semearFicha();
      await ligarTarefaAFicha(admin, tarefa, ficha, { porta: comAdmin });
      expect(await lerNaFicha(ficha)).toEqual({ nome: NOME });

      expect(await removerConta(e)).toEqual({ ok: true });

      expect(await nomeNoBanco(propostaId)).toBeNull();
      expect(
        (await dono.query(`select 1 from ${CREDITO} where estudante_id = $1`, [e])).rowCount,
      ).toBe(0);
      expect(await lerNaFicha(ficha)).toEqual({ nome: null });
      const t = await dono.query(
        `select proposta_id, fonte_id, de_proposta from ${TAREFA} where id = $1`,
        [tarefa],
      );
      expect(t.rows[0]).toEqual({ proposta_id: null, fonte_id: ficha, de_proposta: true });
    });
  });

  describe("a matriz de privilégios", () => {
    it("RLS forçada, seis políticas, jnf_app só select/insert/delete, Assistente e carga sem nada", async () => {
      const t = await dono.query(
        `select c.relrowsecurity as rls, c.relforcerowsecurity as forca, pg_get_userbyid(c.relowner) as dono,
                (select count(*)::int from pg_policy p where p.polrelid = c.oid) as politicas,
                has_table_privilege('jnf_app', c.oid, 'select,insert,delete') as app_ok,
                has_table_privilege('jnf_app', c.oid, 'update') as app_update,
                has_any_column_privilege('jnf_app', c.oid, 'update') as app_update_coluna,
                has_table_privilege('jnf_assistente', c.oid, 'select') as assistente,
                has_table_privilege('jnf_carga', c.oid, 'select') as carga
           from pg_class c where c.oid = 'privado.credito_de_proposta'::regclass`,
      );
      expect(t.rows[0]).toEqual({
        rls: true,
        forca: true,
        dono: "jnf_migra",
        politicas: 6,
        app_ok: true,
        app_update: false,
        app_update_coluna: false,
        assistente: false,
        carga: false,
      });
      const f = await dono.query(
        `select p.oid::regprocedure::text as f,
                has_function_privilege('jnf_app', p.oid, 'execute') as app,
                has_function_privilege('jnf_assistente', p.oid, 'execute') as assistente,
                has_function_privilege('jnf_carga', p.oid, 'execute') as carga,
                has_function_privilege('public', p.oid, 'execute') as publico
           from pg_proc p
          where p.oid in ('acervo.credito_da_ficha(uuid)'::regprocedure, 'admin.ligar_tarefa_de_ficha(uuid,uuid,uuid)'::regprocedure)
          order by 1`,
      );
      expect(f.rows).toHaveLength(2);
      for (const l of f.rows) {
        expect(l).toMatchObject({ app: true, assistente: false, carga: false, publico: false });
      }
    });

    it("a migração marca como de Proposta TODA tarefa antiga, inclusive a de Proposta apagada com a conta; reaplicada, não remarca a futura", async () => {
      // Estado de ANTES da 0065: sem a coluna. Uma tarefa com a Proposta ainda viva e outra cuja Proposta se foi com a conta (`proposta_id` nulo).
      const e = await novoEstudante();
      const viva = await aprovar(await propor(e));
      await dono.query(`alter table ${TAREFA} drop column de_proposta`);
      const orfa = (
        await dono.query<{ id: string }>(
          `insert into ${TAREFA} (autor, titulo, edicao) values ('Autor de teste', 'Tarefa órfã', 'Edição de teste') returning id`,
        )
      ).rows[0]?.id;
      const aqui = path.dirname(fileURLToPath(import.meta.url));
      const texto = readFileSync(
        path.resolve(aqui, "../../../db/migrations/0065_credito_de_proposta.sql"),
        "utf8",
      );
      const migra = new pg.Client({
        connectionString: urlDoPapel("migra", { agrupada: false }, env),
      });
      await migra.connect();
      try {
        await migra.query(texto);
        const marcas = await dono.query<{ id: string; de_proposta: boolean }>(
          `select id, de_proposta from ${TAREFA} where id = any($1::uuid[])`,
          [[viva, orfa]],
        );
        expect(marcas.rows).toHaveLength(2);
        for (const l of marcas.rows) expect(l.de_proposta).toBe(true);
        // A órfã aparece entre as tarefas a ligar (a leitura filtra por `de_proposta`).
        const ficha = await semearFicha();
        const origem = await lerOrigemDaFicha(admin, ficha, { porta: comAdmin });
        expect(origem.disponiveis.map((t) => t.id)).toContain(orfa);
        // Reaplicada, uma tarefa futura que não é de Proposta NÃO é remarcada à força.
        const futura = (
          await dono.query<{ id: string }>(
            `insert into ${TAREFA} (autor, titulo, edicao, de_proposta) values ('Autor de teste', 'Tarefa futura', 'Edição de teste', false) returning id`,
          )
        ).rows[0]?.id;
        await migra.query(texto);
        const depois = await dono.query<{ de_proposta: boolean }>(
          `select de_proposta from ${TAREFA} where id = $1`,
          [futura],
        );
        expect(depois.rows[0]?.de_proposta).toBe(false);
      } finally {
        await migra.end().catch(() => {});
      }
    });

    it("a migração é idempotente: aplicada de novo, sem erro e sem perder o que há", async () => {
      const e = await novoEstudante();
      const propostaId = await propor(e, NOME);
      const aqui = path.dirname(fileURLToPath(import.meta.url));
      const arquivo = path.resolve(aqui, "../../../db/migrations/0065_credito_de_proposta.sql");
      const texto = readFileSync(arquivo, "utf8");
      const migra = new pg.Client({
        connectionString: urlDoPapel("migra", { agrupada: false }, env),
      });
      await migra.connect();
      try {
        await migra.query(texto);
        await migra.query(texto);
      } finally {
        await migra.end().catch(() => {});
      }
      expect(await nomeNoBanco(propostaId)).toBe(NOME);
    });
  });
});
