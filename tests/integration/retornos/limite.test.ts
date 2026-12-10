import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { LIMITE_DE_PENDENTES } from "@/modules/retornos/campos";
import { urlDoPapel } from "../../../src/db/url";
import {
  type BancoDeExecucao,
  criarBancoPreparado,
  removerBancoDeExecucao,
} from "../../support/banco-local";

// Plano 06-06 (migração 0060; RET-03; AD6-04; T-06-12, T-06-13): o limite de retornos pendentes por Estudante é do BANCO. O 5 é PROVISÓRIO:
// migração e `LIMITE_DE_PENDENTES` (campos.ts) precisam concordar, e o primeiro teste mede isso. Banco descartável SÓ deste arquivo; fora do
// Neon. Texto de teste genérico. As decisões são semeadas pelo dono do banco. A corrida de duas abas com 20 rodadas é do plano 06-21.

const emNeon = () => inject("alvoBanco") === "neon";
const MIGRACAO = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
  "..",
  "db",
  "migrations",
  "0060_retorno_limite.sql",
);

const RETORNO = "privado.retorno";
const INSERIR = `insert into ${RETORNO} (estudante_id, tipo, alvo, texto) values ($1, 'ajuste', 'site', $2)`;
const INSERIR_PROPOSTA = `insert into privado.proposta_de_fonte (estudante_id, autor, titulo, edicao, motivo, origem)
  values ($1, 'Autor de teste', $2, 'Edição de teste', 'Motivo de teste genérico.', 'formulario')`;
const ESPERAS_DO_PID = `select count(*)::int as n from pg_locks where locktype = 'advisory' and not granted and pid = $1`;

type Resultado = { ok: true } | { ok: false; codigo?: string; restricao?: string };

describe.skipIf(emNeon())("limite de retornos pendentes por Estudante (0060)", () => {
  let banco: BancoDeExecucao | undefined;
  let env: Record<string, string>;
  let dono: pg.Client;
  let app: pg.Client;
  let c1: pg.Client;
  let c2: pg.Client;

  const conectar = async () => {
    const c = new pg.Client({ connectionString: urlDoPapel("app", { agrupada: false }, env) });
    await c.connect();
    return c;
  };

  const novoEstudante = async () => {
    const id = randomUUID();
    await dono.query(`insert into auth."user" (id, email, role) values ($1, $2, 'estudante')`, [
      id,
      `r-${id.slice(0, 8)}@exemplo.invalid`,
    ]);
    return id;
  };

  const resultadoDe = (erro: unknown): Resultado => {
    const e = erro as { code?: string; constraint?: string };
    return { ok: false, codigo: e.code, restricao: e.constraint };
  };

  /** Uma inserção numa transação do aplicativo (como `comEstudante`); devolve o resultado sem lançar. */
  async function inserir(c: pg.Client, estudante: string, texto?: string): Promise<Resultado> {
    await c.query("begin");
    try {
      await c.query("select set_config('app.estudante_id', $1, true)", [estudante]);
      await c.query(INSERIR, [estudante, texto ?? `Texto ${randomUUID()}`]);
      await c.query("commit");
      return { ok: true };
    } catch (erro) {
      await c.query("rollback").catch(() => {});
      return resultadoDe(erro);
    }
  }

  const semear = async (estudante: string, n: number) => {
    for (let i = 0; i < n; i++) expect(await inserir(app, estudante)).toEqual({ ok: true });
  };

  const idsDe = async (estudante: string) =>
    (
      await dono.query<{ id: string }>(
        `select id from ${RETORNO} where estudante_id = $1 order by criado_em, id`,
        [estudante],
      )
    ).rows.map((l) => l.id);

  const decidir = (retornoId: string, decisao: "acatado" | "recusado") =>
    dono.query(
      `insert into admin.decisao_de_retorno (retorno_id, decisao, motivo) values ($1, $2, 'Motivo de teste genérico.')`,
      [retornoId, decisao],
    );

  const contar = async (estudante: string) =>
    (
      await dono.query<{ n: number }>(
        `select count(*)::int as n from ${RETORNO} where estudante_id = $1`,
        [estudante],
      )
    ).rows[0]?.n;

  const pidDe = async (c: pg.Client) =>
    (await c.query<{ pid: number }>("select pg_backend_pid() as pid")).rows[0]?.pid;

  /**
   * c1 insere um retorno e SEGURA; c2 tenta inserir `deQuem` (retorno ou Proposta) do mesmo Estudante; mede se c2 ficou em espera de trava
   * consultiva ANTES de c1 confirmar; só então c1 confirma.
   */
  async function sobrepostas(estudante: string, deQuem: "retorno" | "proposta") {
    await c1.query("begin");
    await c1.query("select set_config('app.estudante_id', $1, true)", [estudante]);
    await c1.query(INSERIR, [estudante, `Texto ${randomUUID()}`]);
    const pidDeC2 = await pidDe(c2);
    await c2.query("begin");
    await c2.query("select set_config('app.estudante_id', $1, true)", [estudante]);
    const sql = deQuem === "retorno" ? INSERIR : INSERIR_PROPOSTA;
    const segunda = c2.query(sql, [estudante, `Texto ${randomUUID()}`]).then(
      () => ({ ok: true }) as Resultado,
      (e: unknown) => resultadoDe(e),
    );
    for (let i = 0; i < 40; i++) {
      const n = (await dono.query<{ n: number }>(ESPERAS_DO_PID, [pidDeC2])).rows[0]?.n ?? 0;
      if (n > 0) break;
      await new Promise((r) => setTimeout(r, 25));
    }
    const bloqueadaAntes = (await dono.query<{ n: number }>(ESPERAS_DO_PID, [pidDeC2])).rows[0]?.n;
    await c1.query("commit");
    const resultado = await segunda;
    if (resultado.ok) await c2.query("commit");
    else await c2.query("rollback");
    return { resultado, bloqueadaAntes };
  }

  beforeAll(async () => {
    const preparado = await criarBancoPreparado();
    banco = preparado.banco;
    env = preparado.env;
    dono = new pg.Client({ connectionString: banco.url });
    await dono.connect();
    // O teto diário (migração 0064) tem teste e autoverificação próprios: aqui o gatilho dele sai do banco DESTE arquivo, que mede a 0060 sozinha
    // (a contagem de gatilhos da autoverificação e o `reaplicar` da migração não conhecem o da 0064).
    await dono.query("drop trigger if exists limitar_retornos_por_dia on privado.retorno");
    app = await conectar();
    c1 = await conectar();
    c2 = await conectar();
  }, 120_000);

  afterAll(async () => {
    for (const c of [dono, app, c1, c2]) await c?.end().catch(() => {});
    if (banco) await removerBancoDeExecucao(banco.nome);
  });

  describe("sequencial", () => {
    it("o limite do banco é igual a LIMITE_DE_PENDENTES (5, provisório) e a função diz que é provisório", async () => {
      const r = await dono.query<{ n: number; comentario: string }>(
        `select privado.limite_de_retornos_pendentes() as n,
                obj_description('privado.limite_de_retornos_pendentes()'::regprocedure, 'pg_proc') as comentario`,
      );
      expect(r.rows[0]?.n).toBe(LIMITE_DE_PENDENTES);
      expect(LIMITE_DE_PENDENTES).toBe(5);
      expect(r.rows[0]?.comentario).toMatch(/PROVISORIO/);
      expect(r.rows[0]?.comentario).toMatch(/NOVA migracao/);
    });

    it("cinco pendentes entram e o sexto leva P0001 com limite_de_pendentes, sem dado na mensagem", async () => {
      const a = await novoEstudante();
      await semear(a, LIMITE_DE_PENDENTES);
      const sexto = await inserir(app, a, "Texto que não pode entrar");
      expect(sexto).toEqual({ ok: false, codigo: "P0001", restricao: "limite_de_pendentes" });
      expect(await contar(a)).toBe(LIMITE_DE_PENDENTES);
      await app.query("begin");
      await app.query("select set_config('app.estudante_id', $1, true)", [a]);
      const erro = await app.query(INSERIR, [a, "Texto que não pode entrar"]).then(
        () => null,
        (e: { message?: string }) => e,
      );
      await app.query("rollback");
      expect(erro?.message ?? "").not.toMatch(/Texto que não pode entrar/);
    });

    it.each(["acatado", "recusado"] as const)(
      "só os pendentes contam: depois de uma decisão %s um novo entra, e só um",
      async (decisao) => {
        const a = await novoEstudante();
        await semear(a, LIMITE_DE_PENDENTES);
        expect((await inserir(app, a)).ok).toBe(false);
        const [primeiro] = await idsDe(a);
        if (!primeiro) throw new Error("sem retorno semeado");
        await decidir(primeiro, decisao);
        expect(await inserir(app, a)).toEqual({ ok: true });
        expect(await inserir(app, a)).toEqual({
          ok: false,
          codigo: "P0001",
          restricao: "limite_de_pendentes",
        });
        expect(await contar(a)).toBe(LIMITE_DE_PENDENTES + 1);
      },
    );

    it("os retornos de outro Estudante não contam", async () => {
      const a = await novoEstudante();
      const b = await novoEstudante();
      await semear(a, LIMITE_DE_PENDENTES);
      expect((await inserir(app, a)).ok).toBe(false);
      await semear(b, LIMITE_DE_PENDENTES); // controle positivo: B grava até o limite dele
      expect((await inserir(app, b)).ok).toBe(false);
    });

    it("a recusa de duplicata continua sendo da restrição única (23505), não do limite", async () => {
      const a = await novoEstudante();
      expect(await inserir(app, a, "Mesmo retorno")).toEqual({ ok: true });
      expect(await inserir(app, a, "mesmo  RETORNO")).toEqual({
        ok: false,
        codigo: "23505",
        restricao: "retorno_duplicado",
      });
    });
  });

  describe("trava", () => {
    it("fora de READ COMMITTED a inserção é recusada (0A000)", async () => {
      for (const nivel of ["repeatable read", "serializable"]) {
        const a = await novoEstudante();
        await c1.query(`begin isolation level ${nivel}`);
        let erro: { code?: string } | undefined;
        try {
          await c1.query("select set_config('app.estudante_id', $1, true)", [a]);
          await c1.query(INSERIR, [a, `Texto ${randomUUID()}`]);
        } catch (e) {
          erro = e as { code?: string };
        } finally {
          await c1.query("rollback");
        }
        expect(erro?.code, nivel).toBe("0A000");
        expect(await contar(a), nivel).toBe(0);
      }
    });

    it("com 4 pendentes e duas transações sobrepostas, a segunda ESPERA a trava e é recusada ao ver o quinto", async () => {
      const a = await novoEstudante();
      await semear(a, LIMITE_DE_PENDENTES - 1);
      const { resultado, bloqueadaAntes } = await sobrepostas(a, "retorno");
      expect(bloqueadaAntes).toBe(1);
      expect(resultado).toEqual({ ok: false, codigo: "P0001", restricao: "limite_de_pendentes" });
      expect(await contar(a)).toBe(LIMITE_DE_PENDENTES);
    });

    it("a trava é POR Estudante: segurar a de A não faz a de B esperar", async () => {
      const a = await novoEstudante();
      const b = await novoEstudante();
      await c1.query("begin");
      await c1.query("select set_config('app.estudante_id', $1, true)", [a]);
      await c1.query(INSERIR, [a, `Texto ${randomUUID()}`]);
      try {
        expect(await inserir(c2, b)).toEqual({ ok: true });
      } finally {
        await c1.query("rollback");
      }
    });

    it("T-06-13: a trava do retorno NÃO bloqueia a inserção de Proposta do mesmo Estudante (constante própria)", async () => {
      const a = await novoEstudante();
      const { resultado, bloqueadaAntes } = await sobrepostas(a, "proposta");
      expect(bloqueadaAntes).toBe(0);
      expect(resultado).toEqual({ ok: true });
    });

    it("sabotagem da constante: se o retorno usasse a trava da Proposta, a Proposta ESPERARIA (o teste tem dentes); reaplicar restaura", async () => {
      await dono.query(`create or replace function privado.limitar_retornos_pendentes() returns trigger
        language plpgsql set search_path = pg_catalog, pg_temp as $f$
        begin
          perform pg_advisory_xact_lock(hashtext('proposta_de_fonte_limite'), hashtext(new.estudante_id::text));
          return new;
        end $f$`);
      try {
        const a = await novoEstudante();
        const { resultado, bloqueadaAntes } = await sobrepostas(a, "proposta");
        expect(bloqueadaAntes).toBe(1);
        expect(resultado).toEqual({ ok: true });
      } finally {
        await dono.query(readFileSync(MIGRACAO, "utf8"));
      }
      const b = await novoEstudante();
      expect((await sobrepostas(b, "proposta")).bloqueadaAntes).toBe(0);
    });

    it("sabotagem sem trava: a mesma sobreposição aceita os DOIS; reaplicar a migração restaura", async () => {
      await dono.query(`create or replace function privado.limitar_retornos_pendentes() returns trigger
        language plpgsql set search_path = pg_catalog, pg_temp as $f$
        begin
          if (select count(*) from privado.retorno r
               where r.estudante_id = new.estudante_id
                 and not exists (select 1 from admin.decisao_de_retorno d where d.retorno_id = r.id))
             >= privado.limite_de_retornos_pendentes() then
            raise exception using errcode = 'P0001', constraint = 'limite_de_pendentes', message = 'limite';
          end if;
          return new;
        end $f$`);
      try {
        const a = await novoEstudante();
        await semear(a, LIMITE_DE_PENDENTES - 1);
        const { resultado, bloqueadaAntes } = await sobrepostas(a, "retorno");
        expect(bloqueadaAntes).toBe(0);
        expect(resultado).toEqual({ ok: true });
        expect(await contar(a)).toBe(LIMITE_DE_PENDENTES + 1);
      } finally {
        await dono.query(readFileSync(MIGRACAO, "utf8"));
      }
      const b = await novoEstudante();
      await semear(b, LIMITE_DE_PENDENTES - 1);
      const { resultado } = await sobrepostas(b, "retorno");
      expect(resultado).toEqual({ ok: false, codigo: "P0001", restricao: "limite_de_pendentes" });
    });
  });
});
