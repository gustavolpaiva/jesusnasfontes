import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { LIMITE_DE_PENDENTES } from "@/modules/propostas-de-fonte/campos";
import { urlDoPapel } from "../../../src/db/url";
import {
  type BancoDeExecucao,
  criarBancoPreparado,
  removerBancoDeExecucao,
} from "../../support/banco-local";

// Plano 05-08b (migração 0057; PROP-01; AD5-08; T-05-24): o limite de Propostas pendentes por Estudante é do BANCO, provado em sequência e em
// corrida de duas conexões. O número 5 é PROVISÓRIO (item do dono 2): mudá-lo exige NOVA migração, e `LIMITE_DE_PENDENTES` muda junto.
// Banco descartável SÓ deste arquivo; fora do Neon. Texto de teste genérico, nunca de Proposta real. As decisões são semeadas pelo dono do
// banco (a função de decisão é de outro plano e não é pré-requisito deste).

const emNeon = () => inject("alvoBanco") === "neon";
const MIGRACAO = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
  "..",
  "db",
  "migrations",
  "0057_proposta_de_fonte_limite.sql",
);

const PROPOSTA = "privado.proposta_de_fonte";
const INSERIR = `insert into ${PROPOSTA} (estudante_id, autor, titulo, edicao, motivo, origem)
  values ($1, 'Autor de teste', $2, 'Edição de teste', 'Motivo de teste genérico.', 'formulario')`;

/** Esperas por trava consultiva de UMA conexão (pelo PID dela). `pg_locks` é do cluster inteiro: sem o PID, a espera de outra suíte conta. */
const ESPERAS_DO_PID = `select count(*)::int as n from pg_locks where locktype = 'advisory' and not granted and pid = $1`;
/** A consulta antiga (global), só para o controle negativo abaixo. */
const ESPERAS_DO_CLUSTER = `select count(*)::int as n from pg_locks where locktype = 'advisory' and not granted`;

type Resultado = { ok: true } | { ok: false; codigo?: string; restricao?: string };

describe.skipIf(emNeon())("limite de Propostas pendentes por Estudante (0057)", () => {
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
      `l-${id.slice(0, 8)}@exemplo.invalid`,
    ]);
    return id;
  };

  /** Uma inserção numa transação do aplicativo (como `comEstudante`); devolve o resultado sem lançar. */
  async function inserir(c: pg.Client, estudante: string, titulo?: string): Promise<Resultado> {
    await c.query("begin");
    try {
      await c.query("select set_config('app.estudante_id', $1, true)", [estudante]);
      await c.query(INSERIR, [estudante, titulo ?? `Título ${randomUUID()}`]);
      await c.query("commit");
      return { ok: true };
    } catch (erro) {
      await c.query("rollback").catch(() => {});
      const e = erro as { code?: string; constraint?: string };
      return { ok: false, codigo: e.code, restricao: e.constraint };
    }
  }

  const semear = async (estudante: string, n: number) => {
    for (let i = 0; i < n; i++) {
      expect(await inserir(app, estudante)).toEqual({ ok: true });
    }
  };

  const idsDe = async (estudante: string) =>
    (
      await dono.query<{ id: string }>(
        `select id from ${PROPOSTA} where estudante_id = $1 order by criada_em, id`,
        [estudante],
      )
    ).rows.map((l) => l.id);

  const decidir = (propostaId: string, decisao: "aprovada" | "recusada") =>
    dono.query(
      `insert into admin.decisao_de_proposta_de_fonte (proposta_id, decisao, motivo) values ($1, $2, 'Motivo de teste genérico.')`,
      [propostaId, decisao],
    );

  const contar = async (estudante: string) =>
    (
      await dono.query<{ n: number }>(
        `select count(*)::int as n from ${PROPOSTA} where estudante_id = $1`,
        [estudante],
      )
    ).rows[0]?.n;

  beforeAll(async () => {
    const preparado = await criarBancoPreparado();
    banco = preparado.banco;
    env = preparado.env;
    dono = new pg.Client({ connectionString: banco.url });
    await dono.connect();
    // O teto diário (migração 0064) tem teste e autoverificação próprios: aqui o gatilho dele sai do banco DESTE arquivo, que mede a 0057 sozinha
    // (a contagem de gatilhos da autoverificação e o `reaplicar` da migração não conhecem o da 0064).
    await dono.query(
      "drop trigger if exists limitar_propostas_por_dia on privado.proposta_de_fonte",
    );
    app = await conectar();
    c1 = await conectar();
    c2 = await conectar();
  }, 120_000);

  afterAll(async () => {
    for (const c of [dono, app, c1, c2]) await c?.end().catch(() => {});
    if (banco) await removerBancoDeExecucao(banco.nome);
  });

  describe("sequencial", () => {
    it("o limite do banco é igual a LIMITE_DE_PENDENTES (5, provisório do dono) e a função diz que é provisório", async () => {
      const r = await dono.query<{ n: number; comentario: string }>(
        `select privado.limite_de_propostas_pendentes() as n,
                obj_description('privado.limite_de_propostas_pendentes()'::regprocedure, 'pg_proc') as comentario`,
      );
      expect(r.rows[0]?.n).toBe(LIMITE_DE_PENDENTES);
      expect(LIMITE_DE_PENDENTES).toBe(5);
      expect(r.rows[0]?.comentario).toMatch(/PROVISORIO/);
      expect(r.rows[0]?.comentario).toMatch(/NOVA migracao/);
    });

    it("cinco pendentes entram e a sexta leva P0001 com a restrição limite_de_pendentes, sem dado na mensagem", async () => {
      const a = await novoEstudante();
      await semear(a, LIMITE_DE_PENDENTES);
      const sexta = await inserir(app, a, "Título que não pode entrar");
      expect(sexta).toEqual({ ok: false, codigo: "P0001", restricao: "limite_de_pendentes" });
      expect(await contar(a)).toBe(LIMITE_DE_PENDENTES);
      // A mensagem é fixa: não carrega texto de Proposta.
      await app.query("begin");
      await app.query("select set_config('app.estudante_id', $1, true)", [a]);
      const erro = await app.query(INSERIR, [a, "Título que não pode entrar"]).then(
        () => null,
        (e: { message?: string }) => e,
      );
      await app.query("rollback");
      expect(erro?.message ?? "").not.toMatch(/Título que não pode entrar|Autor de teste/);
    });

    it.each(["aprovada", "recusada"] as const)(
      "só as pendentes contam: depois de uma decisão %s uma nova entra, e só uma",
      async (decisao) => {
        const a = await novoEstudante();
        await semear(a, LIMITE_DE_PENDENTES);
        expect((await inserir(app, a)).ok).toBe(false);
        const [primeira] = await idsDe(a);
        if (!primeira) throw new Error("sem Proposta semeada");
        await decidir(primeira, decisao);
        expect(await inserir(app, a)).toEqual({ ok: true });
        expect(await inserir(app, a)).toEqual({
          ok: false,
          codigo: "P0001",
          restricao: "limite_de_pendentes",
        });
        expect(await contar(a)).toBe(LIMITE_DE_PENDENTES + 1);
      },
    );

    it("as Propostas de outro Estudante não contam (nem as pendentes dele enchem a minha cota)", async () => {
      const a = await novoEstudante();
      const b = await novoEstudante();
      await semear(a, LIMITE_DE_PENDENTES);
      expect((await inserir(app, a)).ok).toBe(false);
      // Controle positivo: B, com a cota de A cheia, grava normalmente, até o limite dele.
      await semear(b, LIMITE_DE_PENDENTES);
      expect((await inserir(app, b)).ok).toBe(false);
    });

    it("a recusa de duplicata continua sendo da restrição única (23505), não do limite", async () => {
      const a = await novoEstudante();
      expect(await inserir(app, a, "Mesma obra")).toEqual({ ok: true });
      expect(await inserir(app, a, "mesma  OBRA")).toEqual({
        ok: false,
        codigo: "23505",
        restricao: "proposta_de_fonte_duplicada",
      });
    });
  });

  describe("corrida (T-05-24)", () => {
    it("20 rodadas de duas conexões com 4 pendentes: exatamente UMA inserção aceita e uma recusada por limite_de_pendentes", async () => {
      for (let rodada = 0; rodada < 20; rodada++) {
        const a = await novoEstudante();
        await semear(a, LIMITE_DE_PENDENTES - 1);
        const r = await Promise.allSettled([inserir(c1, a), inserir(c2, a)]);
        const valores = r.map((x) => (x.status === "fulfilled" ? x.value : null));
        expect(valores.every((v) => v !== null)).toBe(true);
        const aceitas = valores.filter((v) => v?.ok === true);
        const recusadas = valores.filter((v) => v?.ok === false);
        expect(aceitas).toHaveLength(1);
        expect(recusadas).toEqual([
          { ok: false, codigo: "P0001", restricao: "limite_de_pendentes" },
        ]);
        expect(await contar(a)).toBe(LIMITE_DE_PENDENTES);
      }
    }, 120_000);

    /** Duas transações abertas ao mesmo tempo: a primeira insere e SEGURA; a segunda começa a inserir; só depois a primeira confirma. */
    async function sobrepostas(estudante: string) {
      await c1.query("begin");
      await c1.query("select set_config('app.estudante_id', $1, true)", [estudante]);
      await c1.query(INSERIR, [estudante, `Título ${randomUUID()}`]);
      const pidDeC2 = (await c2.query<{ pid: number }>("select pg_backend_pid() as pid")).rows[0]
        ?.pid;
      await c2.query("begin");
      await c2.query("select set_config('app.estudante_id', $1, true)", [estudante]);
      const segunda = c2.query(INSERIR, [estudante, `Título ${randomUUID()}`]).then(
        () => ({ ok: true }) as Resultado,
        (e: { code?: string; constraint?: string }) =>
          ({ ok: false, codigo: e.code, restricao: e.constraint }) as Resultado,
      );
      // Dá à segunda o tempo de chegar ao ponto de espera (ou de passar, se não houver trava).
      for (let i = 0; i < 40; i++) {
        const esperando = await dono.query<{ n: number }>(ESPERAS_DO_PID, [pidDeC2]);
        if ((esperando.rows[0]?.n ?? 0) > 0) break;
        await new Promise((r) => setTimeout(r, 25));
      }
      const bloqueadaAntes = (await dono.query<{ n: number }>(ESPERAS_DO_PID, [pidDeC2])).rows[0]
        ?.n;
      await c1.query("commit");
      const resultado = await segunda;
      if (resultado.ok) await c2.query("commit");
      else await c2.query("rollback");
      return { resultado, bloqueadaAntes };
    }

    it("fora de READ COMMITTED a inserção é recusada (0A000): o retrato antigo contaria cinco e aceitaria a sexta (05-33a, MÉDIA da r2 do banco)", async () => {
      for (const nivel of ["repeatable read", "serializable"]) {
        // Um Estudante novo por nível: nada é apagado para voltar ao estado de partida.
        const a = await novoEstudante();
        await semear(a, LIMITE_DE_PENDENTES - 1);
        // O retrato é tomado ANTES da inserção da outra conexão (uma leitura abre o retrato); sem a recusa, a contagem seria de 4.
        await c1.query(`begin isolation level ${nivel}`);
        let erro: { code?: string } | undefined;
        try {
          await c1.query("select set_config('app.estudante_id', $1, true)", [a]);
          await c1.query(`select count(*) from ${PROPOSTA}`);
          expect(await inserir(c2, a)).toEqual({ ok: true });
          await c1.query(INSERIR, [a, `Título ${randomUUID()}`]);
        } catch (e) {
          erro = e as { code?: string };
        } finally {
          await c1.query("rollback");
        }
        expect(erro?.code, nivel).toBe("0A000");
        expect(await contar(a), nivel).toBe(LIMITE_DE_PENDENTES);
      }
    });

    it("determinística: com 4 pendentes e duas transações sobrepostas, a segunda ESPERA a trava por Estudante e é recusada ao ver a quinta", async () => {
      const a = await novoEstudante();
      await semear(a, LIMITE_DE_PENDENTES - 1);
      const { resultado, bloqueadaAntes } = await sobrepostas(a);
      expect(bloqueadaAntes).toBe(1);
      expect(resultado).toEqual({ ok: false, codigo: "P0001", restricao: "limite_de_pendentes" });
      expect(await contar(a)).toBe(LIMITE_DE_PENDENTES);
    });

    it("controle negativo: uma espera alheia, em OUTRO banco do cluster, é contada pela consulta global e NÃO pela filtrada por PID", async () => {
      const outra = new URL(banco?.url ?? "");
      outra.pathname = "/postgres";
      const [dona, esperante] = [
        new pg.Client({ connectionString: outra.href }),
        new pg.Client({ connectionString: outra.href }),
      ];
      await dona.connect();
      await esperante.connect();
      try {
        await dona.query("begin");
        await dona.query("select pg_advisory_xact_lock(424242, 424242)");
        await esperante.query("begin");
        const pidAlheio = (await esperante.query<{ pid: number }>("select pg_backend_pid() as pid"))
          .rows[0]?.pid;
        const presa = esperante.query("select pg_advisory_xact_lock(424242, 424242)");
        let global = 0;
        for (let i = 0; i < 80 && global === 0; i++) {
          global = (await dono.query<{ n: number }>(ESPERAS_DO_CLUSTER)).rows[0]?.n ?? 0;
          if (global === 0) await new Promise((r) => setTimeout(r, 25));
        }
        const doNossoC2 = (await c2.query<{ pid: number }>("select pg_backend_pid() as pid"))
          .rows[0]?.pid;
        expect(global).toBeGreaterThan(0); // a antiga conta a alheia
        expect((await dono.query<{ n: number }>(ESPERAS_DO_PID, [doNossoC2])).rows[0]?.n).toBe(0); // a nova não
        expect((await dono.query<{ n: number }>(ESPERAS_DO_PID, [pidAlheio])).rows[0]?.n).toBe(1); // controle positivo: o filtro enxerga o PID certo
        await dona.query("commit");
        await presa;
        await esperante.query("rollback");
      } finally {
        await dona.end().catch(() => {});
        await esperante.end().catch(() => {});
      }
    });

    it("a trava é POR Estudante: uma transação segurando a de A não faz a de B esperar", async () => {
      const a = await novoEstudante();
      const b = await novoEstudante();
      await c1.query("begin");
      await c1.query("select set_config('app.estudante_id', $1, true)", [a]);
      await c1.query(INSERIR, [a, `Título ${randomUUID()}`]);
      try {
        const deB = await inserir(c2, b);
        expect(deB).toEqual({ ok: true });
      } finally {
        await c1.query("rollback");
      }
    });

    it("sabotagem: sem a trava, a mesma sobreposição aceita as DUAS (o teste tem dentes); reaplicar a migração restaura", async () => {
      await dono.query(`create or replace function privado.limitar_propostas_pendentes() returns trigger
        language plpgsql set search_path = pg_catalog, pg_temp as $f$
        begin
          if (select count(*) from privado.proposta_de_fonte p
               where p.estudante_id = new.estudante_id
                 and not exists (select 1 from admin.decisao_de_proposta_de_fonte d where d.proposta_id = p.id))
             >= privado.limite_de_propostas_pendentes() then
            raise exception using errcode = 'P0001', constraint = 'limite_de_pendentes', message = 'limite';
          end if;
          return new;
        end $f$`);
      try {
        const a = await novoEstudante();
        await semear(a, LIMITE_DE_PENDENTES - 1);
        const { resultado, bloqueadaAntes } = await sobrepostas(a);
        expect(bloqueadaAntes).toBe(0);
        expect(resultado).toEqual({ ok: true });
        expect(await contar(a)).toBe(LIMITE_DE_PENDENTES + 1);
      } finally {
        await dono.query(readFileSync(MIGRACAO, "utf8"));
      }
      // Restaurado: a mesma sobreposição volta a ser barrada.
      const b = await novoEstudante();
      await semear(b, LIMITE_DE_PENDENTES - 1);
      const { resultado } = await sobrepostas(b);
      expect(resultado).toEqual({ ok: false, codigo: "P0001", restricao: "limite_de_pendentes" });
    });
  });
});
