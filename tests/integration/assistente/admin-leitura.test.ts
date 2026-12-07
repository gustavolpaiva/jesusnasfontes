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
  ErroDaLeituraDoAdmin,
  lerPerguntasDoAdmin,
  POR_PAGINA_DO_ADMIN,
} from "@/modules/assistente/admin-leitura";
import { lerHistorico } from "@/modules/assistente/historico";
import { urlDoPapel } from "../../../src/db/url";
import {
  type BancoDeExecucao,
  criarBancoPreparado,
  removerBancoDeExecucao,
} from "../../support/banco-local";
import { type CasoDeSessao, criarSessaoDeTeste } from "../../support/sessao-admin-banco";

// Plano 04-31a (migração 0052; ASST-15; T-04-87, T-04-88): o Admin com segundo fator lê as perguntas e respostas de TODOS os Estudantes, só dos
// últimos 90 dias, só leitura, paginado, com um identificador curto e a data (nunca e-mail). Sem segundo fator o banco FALHA FECHADO (42501), e
// os papéis sem direito (Estudante comum, carga, Assistente) não leem nada. Cada negativo tem o seu controle positivo. A existência da aprovação
// do gabarito é só verdadeiro ou falso para o `jnf_app`. Banco descartável SÓ deste arquivo; valores sintéticos.

const emNeon = () => inject("alvoBanco") === "neon";
const TABELA = "privado.assistente_pergunta";
const ARQUIVO_DA_MIGRACAO = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
  "..",
  "db",
  "migrations",
  "0052_privado_assistente_leitura_do_admin.sql",
);
const FUNCAO_LER = "acervo.assistente_admin_ler_perguntas";
const CANARIO = "canario-admin-leitura-q8mz";
const RESPOSTA = {
  estado: "sem_fonte",
  descartadas: 0,
};

const codigoDe = (erro: unknown) => (erro as { code?: string }).code;

describe.skipIf(emNeon())("leitura das perguntas pelo Admin (0052)", () => {
  let banco: BancoDeExecucao | undefined;
  let env: Record<string, string>;
  let dono: pg.Client;
  let pool: pg.Pool;
  let app: pg.Client;
  let assistente: pg.Client;
  let carga: pg.Client;
  let migra: pg.Client;
  const sessoes = {} as Record<CasoDeSessao, string>;
  let comAdmin: ReturnType<typeof fabricarComAdmin>;
  let comEstudante: ReturnType<typeof fabricarComEstudante>;
  const a = randomUUID();
  const b = randomUUID();
  const emailDeA = `a-${a.slice(0, 8)}@convite.example`;

  const conectar = async (papel: "app" | "migra" | "carga" | "assistente") => {
    const c = new pg.Client({ connectionString: urlDoPapel(papel, { agrupada: false }, env) });
    await c.connect();
    return c;
  };
  const inserir = async (
    estudante: string,
    intervalo: string,
    pergunta: string,
    instante?: string,
  ) => {
    await dono.query(
      `insert into ${TABELA} (estudante_id, criada_em, modo, pergunta, resposta, versao_instrucoes)
       values ($1, ${instante ? "$4::timestamptz" : "now() - $4::interval"}, 'sem_fonte', $2, $3::jsonb, 'instrucoes-teste-1')`,
      [estudante, pergunta, JSON.stringify(RESPOSTA), instante ?? intervalo],
    );
  };
  const limpar = async () => {
    await dono.query(`delete from ${TABELA}`);
  };
  /** A leitura crua pela função, como o app, numa transação que sempre volta atrás; devolve linhas ou o erro. */
  async function cru(
    cliente: pg.Client,
    sessao: string | null,
    antes: [string, string] | null = null,
    limite = 20,
  ): Promise<{ linhas: Record<string, unknown>[]; erro?: { codigo?: string; mensagem: string } }> {
    await cliente.query("begin");
    try {
      const r = await cliente.query(
        `select * from ${FUNCAO_LER}($1::uuid, $2::timestamptz, $3::uuid, $4::integer)`,
        [sessao, antes?.[0] ?? null, antes?.[1] ?? null, limite],
      );
      return { linhas: r.rows };
    } catch (erro) {
      return {
        linhas: [],
        erro: { codigo: codigoDe(erro), mensagem: String((erro as Error).message) },
      };
    } finally {
      await cliente.query("rollback");
    }
  }

  beforeAll(async () => {
    const preparado = await criarBancoPreparado();
    banco = preparado.banco;
    env = preparado.env;
    dono = new pg.Client({ connectionString: banco.url });
    await dono.connect();
    app = await conectar("app");
    assistente = await conectar("assistente");
    carga = await conectar("carga");
    migra = await conectar("migra");
    pool = new pg.Pool({
      connectionString: urlDoPapel("app", { agrupada: false }, env),
      max: 4,
    });
    pool.on("error", () => {});
    comAdmin = fabricarComAdmin(
      () => drizzle(pool),
      async () => undefined,
    );
    comEstudante = fabricarComEstudante(
      () => drizzle(pool),
      async () => undefined,
    );
    for (const [id, email] of [
      [a, emailDeA],
      [b, `b-${b.slice(0, 8)}@convite.example`],
    ] as const) {
      await dono.query(`insert into auth."user" (id, email, role) values ($1, $2, 'estudante')`, [
        id,
        email,
      ]);
    }
    for (const caso of [
      "admin-com-segundo-fator",
      "admin-sem-segundo-fator",
      "estudante",
      "geracao-antiga",
      "sessao-vencida",
    ] as const) {
      sessoes[caso] = (await criarSessaoDeTeste(dono, caso)).sessaoId;
    }
  }, 120_000);

  afterAll(async () => {
    await pool?.end().catch(() => {});
    for (const c of [dono, app, assistente, carga, migra]) await c?.end().catch(() => {});
    if (banco) await removerBancoDeExecucao(banco.nome);
  });

  describe("com segundo fator: lê de todos, 90 dias, só o identificador curto", () => {
    it("devolve as linhas dos dois Estudantes, da mais nova para a mais antiga, sem a de 91 dias", async () => {
      await limpar();
      await inserir(a, "1 day", `${CANARIO}-a-recente`);
      await inserir(b, "2 days", `${CANARIO}-b-meio`);
      await inserir(a, "89 days", `${CANARIO}-a-quase`);
      await inserir(b, "91 days", `${CANARIO}-b-vencida`);
      const pagina = await lerPerguntasDoAdmin(sessoes["admin-com-segundo-fator"], {}, comAdmin);
      expect(pagina.itens.map((i) => i.pergunta)).toEqual([
        `${CANARIO}-a-recente`,
        `${CANARIO}-b-meio`,
        `${CANARIO}-a-quase`,
      ]);
      expect(pagina.proximo).toBeNull();
      // O identificador é o prefixo do id do Estudante: dá para agrupar por pessoa e nada mais.
      expect(pagina.itens.map((i) => i.estudante)).toEqual([
        a.slice(0, 8),
        b.slice(0, 8),
        a.slice(0, 8),
      ]);
      for (const i of pagina.itens) {
        expect(i.estudante).toMatch(/^[0-9a-f]{8}$/);
        expect(i.criadaEm).toBeInstanceOf(Date);
        expect(i.modo).toBe("sem_fonte");
      }
    });

    it("nenhuma linha devolvida carrega e-mail, id inteiro do Estudante ou campo além do contrato", async () => {
      const pagina = await lerPerguntasDoAdmin(sessoes["admin-com-segundo-fator"], {}, comAdmin);
      const texto = JSON.stringify(pagina);
      expect(texto).not.toContain(emailDeA);
      expect(texto).not.toContain("convite.example");
      expect(texto).not.toContain(a);
      expect(texto).not.toContain(b);
      expect(Object.keys(pagina.itens[0] ?? {}).sort()).toEqual([
        "criadaEm",
        "estudante",
        "id",
        "modo",
        "pergunta",
        "resposta",
      ]);
    });

    it("a linha de 91 dias nunca sai, e a de 89 sim (a borda dos 90 dias é no banco)", async () => {
      const cruo = await cru(app, sessoes["admin-com-segundo-fator"]);
      expect(cruo.erro).toBeUndefined();
      const perguntas = cruo.linhas.map((l) => l.pergunta);
      expect(perguntas).toContain(`${CANARIO}-a-quase`);
      expect(perguntas).not.toContain(`${CANARIO}-b-vencida`);
    });

    it("pagina por cursor sem repetir nem pular, inclusive com instantes IGUAIS (a chave é data e id)", async () => {
      await limpar();
      const instante = "2026-11-20T12:00:00.123456Z";
      for (let i = 0; i < 7; i++) {
        await inserir(i % 2 === 0 ? a : b, "", `${CANARIO}-igual-${i}`, instante);
      }
      await inserir(a, "1 hour", `${CANARIO}-nova`);
      const vistas: string[] = [];
      let cursor: string | undefined;
      let paginas = 0;
      do {
        const p = await lerPerguntasDoAdmin(
          sessoes["admin-com-segundo-fator"],
          { limite: 3, ...(cursor ? { antes: cursor } : {}) },
          comAdmin,
        );
        vistas.push(...p.itens.map((i) => i.pergunta));
        cursor = p.proximo ?? undefined;
        paginas++;
      } while (cursor && paginas < 10);
      expect(vistas).toHaveLength(8);
      expect(new Set(vistas).size).toBe(8);
      expect(vistas[0]).toBe(`${CANARIO}-nova`);
      // Controle do instrumento: a primeira página de 3 tem próxima página (a paginação existiu mesmo).
      expect(paginas).toBe(3);
    });

    it("o padrão é a página de 20 e o teto de 100", async () => {
      await limpar();
      for (let i = 0; i < 25; i++) await inserir(a, `${i + 1} minutes`, `${CANARIO}-pg-${i}`);
      const p = await lerPerguntasDoAdmin(sessoes["admin-com-segundo-fator"], {}, comAdmin);
      expect(POR_PAGINA_DO_ADMIN).toBe(20);
      expect(p.itens).toHaveLength(20);
      expect(p.proximo).not.toBeNull();
      await expect(
        lerPerguntasDoAdmin(sessoes["admin-com-segundo-fator"], { limite: 101 }, comAdmin),
      ).rejects.toMatchObject({ motivo: "limite" });
      await expect(
        lerPerguntasDoAdmin(sessoes["admin-com-segundo-fator"], { limite: 0 }, comAdmin),
      ).rejects.toMatchObject({ motivo: "limite" });
      expect((await cru(app, sessoes["admin-com-segundo-fator"], null, 100)).linhas).toHaveLength(
        25,
      );
      expect((await cru(app, sessoes["admin-com-segundo-fator"], null, 101)).erro?.codigo).toBe(
        "22023",
      );
    });

    it("cursor inválido ou incompleto é recusado sem tocar o banco como dado", async () => {
      await expect(
        lerPerguntasDoAdmin(
          sessoes["admin-com-segundo-fator"],
          { antes: `${CANARIO}'; drop` },
          comAdmin,
        ),
      ).rejects.toMatchObject({ motivo: "cursor" });
      const incompleto = await cru(app, sessoes["admin-com-segundo-fator"], [
        "2026-11-20T12:00:00Z",
        null as unknown as string,
      ]);
      expect(incompleto.erro?.codigo).toBe("22023");
    });
  });

  describe("sem direito: 42501, nunca uma lista vazia que pareça 'ninguém perguntou'", () => {
    const negativos: [string, CasoDeSessao][] = [
      ["Admin SEM segundo fator", "admin-sem-segundo-fator"],
      ["Estudante comum (mesmo com marca de segundo fator)", "estudante"],
      ["marca de geração antiga", "geracao-antiga"],
      ["sessão vencida", "sessao-vencida"],
    ];
    for (const [nome, caso] of negativos) {
      it(`${nome}: a função recusa com 42501 e o módulo dá o motivo 'sessao'`, async () => {
        await limpar();
        await inserir(a, "1 day", `${CANARIO}-nao-vaza`);
        const bruto = await cru(app, sessoes[caso]);
        expect(bruto.erro?.codigo).toBe("42501");
        expect(bruto.linhas).toEqual([]);
        expect(bruto.erro?.mensagem).not.toContain(CANARIO);
        const erro = await lerPerguntasDoAdmin(sessoes[caso], {}, comAdmin).catch(
          (e: unknown) => e,
        );
        expect(erro).toBeInstanceOf(ErroDaLeituraDoAdmin);
        expect((erro as ErroDaLeituraDoAdmin).motivo).toBe("sessao");
        expect(JSON.stringify(erro)).not.toContain(CANARIO);
        expect((erro as Error).cause).toBeUndefined();
      });
    }

    it("sessão inexistente, nula ou que nem é uuid: nada abre", async () => {
      expect((await cru(app, randomUUID())).erro?.codigo).toBe("42501");
      expect((await cru(app, null)).erro?.codigo).toBe("42501");
      await expect(lerPerguntasDoAdmin("nao-e-uuid", {}, comAdmin)).rejects.toMatchObject({
        motivo: "sessao",
      });
    });

    it("controle positivo: a mesma linha, com a sessão certa, aparece", async () => {
      const ok = await cru(app, sessoes["admin-com-segundo-fator"]);
      expect(ok.linhas.map((l) => l.pergunta)).toContain(`${CANARIO}-nao-vaza`);
    });

    it("jnf_assistente e jnf_carga NÃO executam a função (42501), nem com a sessão certa", async () => {
      for (const cliente of [assistente, carga]) {
        const r = await cru(cliente, sessoes["admin-com-segundo-fator"]);
        expect(r.erro?.codigo).toBe("42501");
        expect(r.linhas).toEqual([]);
      }
    });

    it("o Estudante comum continua lendo SÓ o que é dele (a política dono não mudou) e o Admin não ganha acesso direto à tabela", async () => {
      const dela = await lerHistorico(a, {}, comEstudante);
      expect(dela.itens.length).toBeGreaterThan(0);
      for (const i of dela.itens) expect(i.pergunta).toContain(CANARIO);
      const dele = await lerHistorico(b, {}, comEstudante);
      expect(dele.itens.map((i) => i.pergunta)).not.toContain(`${CANARIO}-nao-vaza`);
      // Admin com segundo fator, mas sem contexto de Estudante, lendo a tabela direto: zero linhas (só a função abre).
      await app.query("begin");
      try {
        await app.query("select set_config('app.sessao_admin', $1, true)", [
          sessoes["admin-com-segundo-fator"],
        ]);
        const direto = await app.query(`select count(*)::int as n from ${TABELA}`);
        expect(direto.rows[0].n).toBe(0);
      } finally {
        await app.query("rollback");
      }
    });

    it("SÓ leitura: o Admin com segundo fator não escreve, não altera nem apaga linha de outro Estudante", async () => {
      const antes = Number(
        (await dono.query(`select count(*)::int as n from ${TABELA}`)).rows[0].n,
      );
      expect(antes).toBeGreaterThan(0);
      await app.query("begin");
      try {
        await app.query("select set_config('app.sessao_admin', $1, true)", [
          sessoes["admin-com-segundo-fator"],
        ]);
        const apagadas = await app.query(`delete from ${TABELA}`);
        expect(apagadas.rowCount).toBe(0);
        // `update` nem é privilégio do app: 42501.
        await expect(app.query(`update ${TABELA} set pergunta = 'x'`)).rejects.toMatchObject({
          code: "42501",
        });
      } finally {
        await app.query("rollback");
      }
      await app.query("begin");
      try {
        await app.query("select set_config('app.sessao_admin', $1, true)", [
          sessoes["admin-com-segundo-fator"],
        ]);
        await expect(
          app.query(
            `insert into ${TABELA} (estudante_id, modo, pergunta, resposta, versao_instrucoes)
             values ($1, 'sem_fonte', 'x', '{}'::jsonb, 'v')`,
            [a],
          ),
        ).rejects.toMatchObject({ code: "42501" });
      } finally {
        await app.query("rollback");
      }
      const depois = Number(
        (await dono.query(`select count(*)::int as n from ${TABELA}`)).rows[0].n,
      );
      expect(depois).toBe(antes);
    });

    it("a função devolve o contexto do chamador: app.estudante_id volta ao que era", async () => {
      await app.query("begin");
      try {
        await app.query("select set_config('app.estudante_id', $1, true)", [a]);
        await app.query(`select * from ${FUNCAO_LER}($1::uuid)`, [
          sessoes["admin-com-segundo-fator"],
        ]);
        const depois = await app.query("select current_setting('app.estudante_id', true) as v");
        expect(depois.rows[0].v).toBe(a);
      } finally {
        await app.query("rollback");
      }
      await app.query("begin");
      try {
        await app.query(`select * from ${FUNCAO_LER}($1::uuid)`, [
          sessoes["admin-com-segundo-fator"],
        ]);
        const depois = await app.query(
          "select nullif(current_setting('app.estudante_id', true), '') as v",
        );
        expect(depois.rows[0].v).toBeNull();
      } finally {
        await app.query("rollback");
      }
    });
  });

  describe("nenhuma falha carrega a pergunta nem a sessão", () => {
    it("falha do banco vira erro de texto fixo, sem `cause`, mesmo que o erro original traga o canário", async () => {
      const portaQueFalha = (async () => {
        throw Object.assign(new Error(`falha com ${CANARIO}`), { code: "XX000", query: CANARIO });
      }) as unknown as typeof comAdmin;
      const erro = await lerPerguntasDoAdmin(
        sessoes["admin-com-segundo-fator"],
        {},
        portaQueFalha,
      ).catch((e: unknown) => e);
      expect(erro).toBeInstanceOf(ErroDaLeituraDoAdmin);
      expect((erro as ErroDaLeituraDoAdmin).motivo).toBe("banco");
      expect(String((erro as Error).message)).not.toContain(CANARIO);
      expect((erro as Error).cause).toBeUndefined();
      expect(JSON.stringify(erro)).not.toContain(CANARIO);
    });
  });

  describe("a existência da aprovação do gabarito", () => {
    const H = "b".repeat(64);
    const triplete = ["cloudflare", "@cf/zai-org/glm-4.7-flash", H] as const;
    const existe = async (cliente: pg.Client, t: readonly (string | null)[]) => {
      try {
        const r = await cliente.query(
          "select acervo.assistente_aprovacao_existe($1::text, $2::text, $3::text) as e",
          [...t],
        );
        return r.rows[0].e as boolean;
      } catch (erro) {
        return codigoDe(erro);
      }
    };

    it("falso sem linha; verdadeiro só para o triplete exato; falso para qualquer campo diferente ou nulo", async () => {
      expect(await existe(app, triplete)).toBe(false);
      await dono.query(
        `insert into acervo.assistente_aprovacao
           (motor, modelo, versao_instrucoes, execucao_sha256, criterios_commit, criterios_sha256, acervo_identidade, metricas)
         values ($1, $2, $3, $4, $5, $4, $4, '{"casos": 3}'::jsonb)`,
        [...triplete, "c".repeat(64), "d".repeat(40)],
      );
      expect(await existe(app, triplete)).toBe(true);
      expect(await existe(app, ["outro", triplete[1], triplete[2]])).toBe(false);
      expect(await existe(app, [triplete[0], "outro-modelo", triplete[2]])).toBe(false);
      expect(await existe(app, [triplete[0], triplete[1], "e".repeat(64)])).toBe(false);
      expect(await existe(app, [null, triplete[1], triplete[2]])).toBe(false);
    });

    it("devolve só um booleano (nenhum hash, nenhuma métrica) e o app segue sem ler a tabela", async () => {
      const r = await app.query(
        "select acervo.assistente_aprovacao_existe($1::text, $2::text, $3::text) as e",
        [...triplete],
      );
      expect(Object.keys(r.rows[0])).toEqual(["e"]);
      await expect(app.query("select 1 from acervo.assistente_aprovacao")).rejects.toMatchObject({
        code: "42501",
      });
    });

    it("jnf_assistente e jnf_carga recebem 42501 (controle positivo: o app recebeu true acima)", async () => {
      expect(await existe(assistente, triplete)).toBe("42501");
      expect(await existe(carga, triplete)).toBe("42501");
    });
  });

  describe("a migração: idempotente e com autoverificação que falha alto", () => {
    const texto = () => readFileSync(ARQUIVO_DA_MIGRACAO, "utf8");

    it("aplicar de novo, como a dona, não dá erro e não muda privilégio nem política", async () => {
      const foto = async () =>
        (
          await dono.query(
            `select (select string_agg(proacl::text, ';' order by proname) from pg_proc
                      where pronamespace = 'acervo'::regnamespace
                        and proname in ('assistente_admin_ler_perguntas', 'assistente_aprovacao_existe')) as acl,
                    (select count(*) from pg_policy where polrelid = 'privado.assistente_pergunta'::regclass) as pol`,
          )
        ).rows;
      const antes = await foto();
      await migra.query(texto());
      await migra.query(texto());
      expect(await foto()).toEqual(antes);
    });

    it("sabotagem: uma segunda política na tabela (a 'admin_le' que o catálogo recusa) faz a autoverificação falhar alto", async () => {
      await dono.query(`create policy admin_le on ${TABELA} for select to jnf_app using (true)`);
      try {
        await expect(migra.query(texto())).rejects.toMatchObject({
          code: "42501",
          message: expect.stringMatching(/assistente_pergunta.*politicas/),
        });
      } finally {
        await dono.query(`drop policy admin_le on ${TABELA}`);
      }
      await migra.query(texto());
    });

    it("sabotagem: execute para o Assistente na função é revertido pela própria migração (revoke) e o varrer não acusa depois", async () => {
      await dono.query(
        `grant execute on function ${FUNCAO_LER}(uuid, timestamptz, uuid, integer) to jnf_assistente`,
      );
      await migra.query(texto());
      const r = await cru(assistente, sessoes["admin-com-segundo-fator"]);
      expect(r.erro?.codigo).toBe("42501");
    });
  });
});
