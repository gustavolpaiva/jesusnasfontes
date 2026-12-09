import { randomUUID } from "node:crypto";
import pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from "vitest";
import { urlDoPapel } from "../../../src/db/url";
import {
  type BancoDeExecucao,
  criarBancoPreparado,
  removerBancoDeExecucao,
} from "../../support/banco-local";

// Plano 06-28 (migração 0063; ABRE-01, ABRE-07; AD6-14, AD6-23, AD6-24; T-06-50 a T-06-52): a chave e os tetos de contas provados no banco.
// Banco descartável SÓ deste arquivo (fora do Neon). Regra 17: a chave é ligada como DONO do banco descartável e desligada em `finally`, também
// em falha. Endereços são fictícios (`.invalid`), nunca de pessoa; nenhuma mensagem de teste carrega endereço (regra 18).

const emNeon = () => inject("alvoBanco") === "neon";

const CONVITE = "admin.convite";
const CONFIG = "admin.cadastro_aberto_config";
const DIA_BRASILIA = `date_trunc('day', now() at time zone 'America/Sao_Paulo') at time zone 'America/Sao_Paulo'`;

type Falha = { codigo: string; constraint?: string };
const falhaDe = (e: unknown): Falha => ({
  codigo: (e as { code?: string }).code ?? "sem-codigo",
  constraint: (e as { constraint?: string }).constraint,
});

describe.skipIf(emNeon())("Cadastro aberto: chave e tetos no banco (0063)", () => {
  let banco: BancoDeExecucao | undefined;
  let env: Record<string, string>;
  let dono: pg.Client;
  let app: pg.Client;
  let app2: pg.Client;

  const conectar = async () => {
    const c = new pg.Client({ connectionString: urlDoPapel("app", { agrupada: false }, env) });
    await c.connect();
    return c;
  };

  const email = () => `${randomUUID()}@exemplo.invalid`;

  /** Convite `aberto` pela aplicação, em transação própria, com o `on conflict` do cadastro. */
  async function abrir(cliente: pg.Client, endereco: string, segura = 0): Promise<Falha | null> {
    await cliente.query("begin");
    try {
      await cliente.query(
        `insert into ${CONVITE} (email_norm, estado, origem, moderacao)
         values ($1, 'pendente', 'aberto', 'aguardando_email') on conflict do nothing`,
        [endereco],
      );
      if (segura > 0) await cliente.query("select pg_sleep($1)", [segura]);
      await cliente.query("commit");
      return null;
    } catch (erro) {
      await cliente.query("rollback");
      return falhaDe(erro);
    }
  }

  async function comChave<T>(corpo: () => Promise<T>): Promise<T> {
    await dono.query(`update ${CONFIG} set aberto = true, texto_juridico_liberado = true`);
    try {
      return await corpo();
    } finally {
      await dono.query(`update ${CONFIG} set aberto = false, texto_juridico_liberado = false`);
    }
  }

  /** Semeia, como DONO e com a chave já ligada, `n` convites abertos; `criadoEm` é uma expressão SQL. */
  const semear = (n: number, criadoEm = "now()") =>
    dono.query(
      `insert into ${CONVITE} (email_norm, estado, origem, moderacao, criado_em)
       select 'sem-' || g || '-' || gen_random_uuid() || '@exemplo.invalid', 'pendente', 'aberto', 'aguardando_email', ${criadoEm}
         from generate_series(1, $1::int) g`,
      [n],
    );

  const quantos = async () =>
    Number(
      (
        await dono.query<{ n: string }>(
          `select count(*) as n from ${CONVITE} where origem = 'aberto'`,
        )
      ).rows[0]?.n,
    );

  beforeAll(async () => {
    const preparado = await criarBancoPreparado();
    banco = preparado.banco;
    env = preparado.env;
    dono = new pg.Client({ connectionString: banco.url });
    await dono.connect();
    app = await conectar();
    app2 = await conectar();
  }, 120_000);

  beforeEach(async () => {
    await dono.query(`delete from ${CONVITE}`);
    await dono.query(`delete from auth."user" where email like '%@exemplo.invalid'`);
    await dono.query(`update ${CONFIG} set aberto = false, texto_juridico_liberado = false`);
  });

  afterAll(async () => {
    for (const c of [dono, app, app2]) await c?.end().catch(() => {});
    if (banco) await removerBancoDeExecucao(banco.nome);
  });

  describe("a chave (ABRE-01, T-06-52)", () => {
    it("fechada: convite `aberto` de e-mail novo e de e-mail existente (`on conflict`): 42501 e nada gravado", async () => {
      const existente = email();
      await dono.query(`insert into ${CONVITE} (email_norm, estado) values ($1, 'pendente')`, [
        existente,
      ]);
      expect(await abrir(app, email())).toMatchObject({ codigo: "42501" });
      expect(await abrir(app, existente)).toMatchObject({ codigo: "42501" });
      expect(await quantos()).toBe(0);
    });

    it("`aberto` verdadeiro sem `texto_juridico_liberado` continua fechada: 42501", async () => {
      await dono.query(`update ${CONFIG} set aberto = true, texto_juridico_liberado = false`);
      expect(await abrir(app, email())).toMatchObject({ codigo: "42501" });
    });

    it("convite do Admin passa com a chave fechada (ABRE-08)", async () => {
      await app.query(`insert into ${CONVITE} (email_norm, estado) values ($1, 'pendente')`, [
        email(),
      ]);
      expect((await dono.query(`select 1 from ${CONVITE}`)).rowCount).toBe(1);
    });

    it("o dono (semente, migração) não é limitado pelo gatilho, como na guarda da 0062", async () => {
      await dono.query(
        `insert into ${CONVITE} (email_norm, estado, origem, moderacao) values ($1, 'aceito', 'aberto', 'aguardando_admin')`,
        [email()],
      );
      expect(await quantos()).toBe(1);
    });

    it("controle positivo: aberta, o convite `aberto` nasce", async () => {
      await comChave(async () => {
        expect(await abrir(app, email())).toBeNull();
      });
      expect(await quantos()).toBe(1);
    });

    it("aberta, o `on conflict` de e-mail existente passa pelo gatilho e não duplica", async () => {
      const existente = email();
      await dono.query(`insert into ${CONVITE} (email_norm, estado) values ($1, 'pendente')`, [
        existente,
      ]);
      await comChave(async () => {
        expect(await abrir(app, existente)).toBeNull();
      });
      expect((await dono.query(`select 1 from ${CONVITE}`)).rowCount).toBe(1);
    });
  });

  describe("forma da linha e papel (T-06-51)", () => {
    it("aberta: `aberto` com `moderacao = 'aprovada'` ou `estado = 'aceito'`: 42501", async () => {
      await comChave(async () => {
        for (const [estado, moderacao] of [
          ["pendente", "aprovada"],
          ["aceito", "aguardando_email"],
          ["aceito", "aprovada"],
        ]) {
          // O gatilho da 0062 já recusa `aprovada`; só `aceito`/`aguardando_email` prova a forma da 0063.
          for (const cliente of [app]) {
            await cliente.query("begin");
            const erro = await cliente
              .query(
                `insert into ${CONVITE} (email_norm, estado, origem, moderacao) values ($1, $2, 'aberto', $3)`,
                [email(), estado, moderacao],
              )
              .then(
                () => null,
                (e: unknown) => falhaDe(e),
              );
            await cliente.query("rollback");
            expect(erro, `${estado}/${moderacao}`).toMatchObject({ codigo: "42501" });
          }
        }
      });
      expect(await quantos()).toBe(0);
    });

    it("aberta: endereço de usuário `admin`: 42501; de `estudante`: ok", async () => {
      const a = email();
      const e = email();
      await dono.query(
        `insert into auth."user" (email, email_verified, role) values ($1, true, 'admin')`,
        [a],
      );
      await dono.query(
        `insert into auth."user" (email, email_verified, role) values ($1, true, 'estudante')`,
        [e],
      );
      await comChave(async () => {
        expect(await abrir(app, a)).toMatchObject({ codigo: "42501" });
        expect(await abrir(app, e)).toBeNull();
      });
    });
  });

  describe("teto do dia de Brasília (ABRE-07, T-06-50)", () => {
    it("49 hoje: o 50º passa e o 51º é `P0001`/`limite_do_cadastro_aberto`", async () => {
      await comChave(async () => {
        await semear(49);
        expect(await abrir(app, email())).toBeNull();
        expect(await abrir(app, email())).toEqual({
          codigo: "P0001",
          constraint: "limite_do_cadastro_aberto",
        });
      });
      expect(await quantos()).toBe(50);
    });

    it("o teto vale também para o e-mail já cadastrado (`on conflict`)", async () => {
      const existente = email();
      await dono.query(`insert into ${CONVITE} (email_norm, estado) values ($1, 'pendente')`, [
        existente,
      ]);
      await comChave(async () => {
        await semear(50);
        expect(await abrir(app, existente)).toMatchObject({ codigo: "P0001" });
      });
    });

    it("a borda é 00:00 de Brasília (03:00Z): 50 criados 1 s antes não contam, 50 criados na borda contam", async () => {
      const m = await dono.query<{ hora: string }>(
        `select to_char((${DIA_BRASILIA}) at time zone 'UTC', 'HH24:MI:SS') as hora`,
      );
      expect(m.rows[0]?.hora).toBe("03:00:00");
      await comChave(async () => {
        await semear(50, `(${DIA_BRASILIA}) - interval '1 second'`);
        expect(await abrir(app, email())).toBeNull();
      });
      await dono.query(`delete from ${CONVITE}`);
      await comChave(async () => {
        await semear(50, `(${DIA_BRASILIA})`);
        expect(await abrir(app, email())).toMatchObject({ codigo: "P0001" });
      });
    });
  });

  describe("teto da fila (ABRE-07)", () => {
    const ontem = `(${DIA_BRASILIA}) - interval '1 day'`;
    const paraAFila = () =>
      dono.query(
        `update ${CONVITE} set moderacao = 'aguardando_admin', estado = 'aceito' where origem = 'aberto'`,
      );

    it("200 ativos em `aguardando_admin`: novo é `P0001`; com 1 revogado entre eles, passa", async () => {
      await comChave(async () => {
        await semear(200, ontem);
        await paraAFila();
        expect(await abrir(app, email())).toMatchObject({
          codigo: "P0001",
          constraint: "limite_do_cadastro_aberto",
        });
        await dono.query(
          `update ${CONVITE} set estado = 'revogado', revogado_em = now()
            where id = (select id from ${CONVITE} where origem = 'aberto' limit 1)`,
        );
        expect(await abrir(app, email())).toBeNull();
      });
    });

    it("200 em `aguardando_email` (fora da fila) não travam", async () => {
      await comChave(async () => {
        await semear(200, ontem);
        expect(await abrir(app, email())).toBeNull();
      });
    });
  });

  describe("transição para a fila: o teto de 200 vale também na confirmação do e-mail (06-47.1, achado P2 da revisão)", () => {
    const ontem = `(${DIA_BRASILIA}) - interval '1 day'`;

    /** Semeia, como DONO, `n` convites já em `aguardando_admin` (a fila), criados ontem para não pesar no teto do dia. */
    const semearFila = (n: number) =>
      dono.query(
        `insert into ${CONVITE} (email_norm, estado, origem, moderacao, criado_em)
         select 'fila-' || g || '-' || gen_random_uuid() || '@exemplo.invalid', 'aceito', 'aberto', 'aguardando_admin', ${ontem}
           from generate_series(1, $1::int) g`,
        [n],
      );
    /** Um convite esperando o e-mail, semeado como dono; devolve o endereço. */
    const esperandoEmail = async () => {
      const e = email();
      await dono.query(
        `insert into ${CONVITE} (email_norm, estado, origem, moderacao, criado_em)
         values ($1, 'pendente', 'aberto', 'aguardando_email', ${ontem})`,
        [e],
      );
      return e;
    };
    const naFila = async () =>
      Number(
        (
          await dono.query<{ n: string }>(
            `select count(*) as n from ${CONVITE}
              where origem = 'aberto' and moderacao = 'aguardando_admin' and estado in ('pendente', 'aceito')`,
          )
        ).rows[0]?.n,
      );
    const moderacaoDe = async (e: string) =>
      (
        await dono.query<{ moderacao: string }>(
          `select moderacao from ${CONVITE} where email_norm = $1`,
          [e],
        )
      ).rows[0]?.moderacao;

    /** O que o módulo faz ao confirmar o e-mail: `aguardando_email` -> `aguardando_admin`, como `jnf_app`, em transação própria. */
    async function confirmar(
      cliente: pg.Client,
      endereco: string,
      segura = 0,
    ): Promise<Falha | null> {
      await cliente.query("begin");
      try {
        await cliente.query(
          `update ${CONVITE} set moderacao = 'aguardando_admin', estado = 'aceito'
            where email_norm = $1 and origem = 'aberto' and moderacao = 'aguardando_email'`,
          [endereco],
        );
        if (segura > 0) await cliente.query("select pg_sleep($1)", [segura]);
        await cliente.query("commit");
        return null;
      } catch (erro) {
        await cliente.query("rollback");
        return falhaDe(erro);
      }
    }

    it("199 na fila e 2 esperando o e-mail: o primeiro a confirmar entra (200), o segundo é `P0001` e fica esperando o e-mail", async () => {
      await semearFila(199);
      const a = await esperandoEmail();
      const b = await esperandoEmail();
      expect(await confirmar(app, a)).toBeNull();
      expect(await confirmar(app, b)).toEqual({
        codigo: "P0001",
        constraint: "limite_do_cadastro_aberto",
      });
      expect(await naFila()).toBe(200);
      expect(await moderacaoDe(b)).toBe("aguardando_email");
    });

    it("controle negativo: com 198 na fila, os dois confirmam e a fila chega a 200; com 200, o 201º recusa", async () => {
      await semearFila(198);
      const a = await esperandoEmail();
      const b = await esperandoEmail();
      expect(await confirmar(app, a)).toBeNull();
      expect(await confirmar(app, b)).toBeNull();
      expect(await naFila()).toBe(200);
      const c = await esperandoEmail();
      expect(await confirmar(app, c)).toMatchObject({ codigo: "P0001" });
      expect(await naFila()).toBe(200);
    });

    it("revogado não ocupa vaga na fila: com 200 e 1 revogado, a confirmação passa", async () => {
      await semearFila(200);
      await dono.query(
        `update ${CONVITE} set estado = 'revogado', revogado_em = now()
          where id = (select id from ${CONVITE} where origem = 'aberto' and moderacao = 'aguardando_admin' limit 1)`,
      );
      const a = await esperandoEmail();
      expect(await confirmar(app, a)).toBeNull();
    });

    it("o dono (migração, semente) não passa pelo teto, como nas outras guardas", async () => {
      await semearFila(200);
      const a = await esperandoEmail();
      await dono.query(
        `update ${CONVITE} set moderacao = 'aguardando_admin' where email_norm = $1`,
        [a],
      );
      expect(await naFila()).toBe(201);
    });

    it("199 na fila e dois confirmando AO MESMO TEMPO: exatamente 1 passa e 1 é `P0001`, em 20 rodadas", async () => {
      for (let i = 0; i < 20; i++) {
        await dono.query(`delete from ${CONVITE}`);
        await semearFila(199);
        const a = await esperandoEmail();
        const b = await esperandoEmail();
        const [x, y] = await Promise.all([confirmar(app, a, 0.05), confirmar(app2, b, 0.05)]);
        const falhas = [x, y].filter((r) => r !== null);
        expect(falhas, `rodada ${i}`).toEqual([
          { codigo: "P0001", constraint: "limite_do_cadastro_aberto" },
        ]);
        expect(await naFila(), `rodada ${i}`).toBe(200);
      }
    });

    it("cadastro novo e confirmação disputam a mesma vaga (mesma trava): 199 na fila, o total nunca passa de 200", async () => {
      await comChave(async () => {
        for (let i = 0; i < 10; i++) {
          await dono.query(`delete from ${CONVITE}`);
          await semearFila(199);
          const b = await esperandoEmail();
          const [x, y] = await Promise.all([confirmar(app, b, 0.05), abrir(app2, email(), 0.05)]);
          expect(
            [x, y].every((r) => r === null || r.codigo === "P0001"),
            `rodada ${i}`,
          ).toBe(true);
          expect(await naFila(), `rodada ${i}`).toBeLessThanOrEqual(200);
        }
      });
    });
  });

  describe("corrida (T-06-50)", () => {
    it("49 hoje e dois inserts simultâneos: exatamente 1 ok e 1 `P0001`, em 20 rodadas", async () => {
      await comChave(async () => {
        for (let i = 0; i < 20; i++) {
          await dono.query(`delete from ${CONVITE}`);
          await semear(49);
          const [x, y] = await Promise.all([abrir(app, email(), 0.05), abrir(app2, email(), 0.05)]);
          const falhas = [x, y].filter((r) => r !== null);
          expect(falhas, `rodada ${i}`).toEqual([
            { codigo: "P0001", constraint: "limite_do_cadastro_aberto" },
          ]);
          expect(await quantos(), `rodada ${i}`).toBe(50);
        }
      });
    });

    it("controle negativo: o mesmo gatilho SEM a trava grava 51 ao menos uma vez", async () => {
      await dono.query(`
        create or replace function admin.sem_trava_de_teste() returns trigger language plpgsql as $f$
        declare n integer;
        begin
          select count(*) into n from admin.convite c where c.origem = 'aberto';
          perform pg_sleep(0.2);
          if n >= 50 then raise exception using errcode = 'P0001', message = 'teto'; end if;
          return new;
        end $f$`);
      await dono.query(`alter table ${CONVITE} disable trigger limite_do_cadastro_aberto`);
      await dono.query(
        `create trigger sem_trava_de_teste before insert on ${CONVITE} for each row when (new.origem = 'aberto') execute function admin.sem_trava_de_teste()`,
      );
      let visto = false;
      try {
        await comChave(async () => {
          for (let i = 0; i < 5 && !visto; i++) {
            await dono.query(`delete from ${CONVITE}`);
            await semear(49);
            await Promise.all([abrir(app, email()), abrir(app2, email())]);
            visto = (await quantos()) === 51;
          }
        });
      } finally {
        await dono.query(`drop trigger if exists sem_trava_de_teste on ${CONVITE}`);
        await dono.query(`alter table ${CONVITE} enable trigger limite_do_cadastro_aberto`);
        await dono.query("drop function if exists admin.sem_trava_de_teste()");
      }
      expect(visto).toBe(true);
    });
  });
});
