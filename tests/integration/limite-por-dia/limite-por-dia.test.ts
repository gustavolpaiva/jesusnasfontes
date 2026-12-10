import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { LIMITE_POR_DIA as POR_DIA_DAS_PROPOSTAS } from "@/modules/propostas-de-fonte/campos";
import { LIMITE_POR_DIA as POR_DIA_DOS_RETORNOS } from "@/modules/retornos/campos";
import { urlDoPapel } from "../../../src/db/url";
import {
  type BancoDeExecucao,
  criarBancoPreparado,
  removerBancoDeExecucao,
} from "../../support/banco-local";

// Teto de envios por Estudante em 24 horas (migração 0064; pedido do dono, 10/12/2026): 10 Propostas e 10 Retornos, contados todos, inclusive os já
// decididos. O 10 é PROVISÓRIO: migração e `LIMITE_POR_DIA` (campos.ts dos dois módulos) precisam concordar, e o primeiro teste mede isso. Banco
// descartável SÓ deste arquivo; fora do Neon. Texto de teste genérico. As linhas anteriores são semeadas pelo dono do banco (que o teto não limita,
// como na 0063) e decididas, para o teto de pendentes (5) não ser o que recusa; as inserções que o teto deve recusar vêm do papel do aplicativo.

const emNeon = () => inject("alvoBanco") === "neon";
const MIGRACAO = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
  "..",
  "db",
  "migrations",
  "0064_limite_de_envios_por_dia.sql",
);

const PROPOSTA = "privado.proposta_de_fonte";
const RETORNO = "privado.retorno";
const INSERIR_PROPOSTA = `insert into ${PROPOSTA} (estudante_id, autor, titulo, edicao, motivo, origem)
  values ($1, 'Autor de teste', $2, 'Edição de teste', 'Motivo de teste genérico.', 'formulario')`;
const INSERIR_RETORNO = `insert into ${RETORNO} (estudante_id, tipo, alvo, texto) values ($1, 'ajuste', 'site', $2)`;
const ESPERAS_DO_PID = `select count(*)::int as n from pg_locks where locktype = 'advisory' and not granted and pid = $1`;

type Resultado =
  | { ok: true }
  | { ok: false; codigo?: string; restricao?: string; mensagem?: string };
type Coisa = "proposta" | "retorno";

const SQL: Record<Coisa, string> = { proposta: INSERIR_PROPOSTA, retorno: INSERIR_RETORNO };
const ESPERADO = { ok: false, codigo: "P0001", restricao: "limite_por_dia" } as const;

describe.skipIf(emNeon())("teto de envios por dia por Estudante (0064)", () => {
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
      `d-${id.slice(0, 8)}@exemplo.invalid`,
    ]);
    return id;
  };

  const resultadoDe = (erro: unknown): Resultado => {
    const e = erro as { code?: string; constraint?: string; message?: string };
    return { ok: false, codigo: e.code, restricao: e.constraint, mensagem: e.message };
  };

  /** Uma inserção numa transação do aplicativo (como `comEstudante`); devolve o resultado sem lançar. */
  async function inserir(
    c: pg.Client,
    coisa: Coisa,
    estudante: string,
    texto?: string,
  ): Promise<Resultado> {
    await c.query("begin");
    try {
      await c.query("select set_config('app.estudante_id', $1, true)", [estudante]);
      await c.query(SQL[coisa], [estudante, texto ?? `Texto ${randomUUID()}`]);
      await c.query("commit");
      return { ok: true };
    } catch (erro) {
      await c.query("rollback").catch(() => {});
      return resultadoDe(erro);
    }
  }

  /** `n` linhas do Estudante, criadas `horasAtras` horas atrás, já DECIDIDAS (não contam como pendentes), semeadas pelo dono do banco. */
  async function semearDecididas(coisa: Coisa, estudante: string, n: number, horasAtras = 0) {
    for (let i = 0; i < n; i++) {
      const quando = `now() - ($3::int * interval '1 hour')`;
      if (coisa === "proposta") {
        const r = await dono.query<{ id: string }>(
          `insert into ${PROPOSTA} (estudante_id, autor, titulo, edicao, motivo, origem, criada_em)
           values ($1, 'Autor de teste', $2, 'Edição de teste', 'Motivo de teste genérico.', 'formulario', ${quando}) returning id`,
          [estudante, `Titulo ${randomUUID()}`, horasAtras],
        );
        await dono.query(
          `insert into admin.decisao_de_proposta_de_fonte (proposta_id, decisao, motivo) values ($1, 'recusada', 'Motivo de teste genérico.')`,
          [r.rows[0]?.id],
        );
      } else {
        const r = await dono.query<{ id: string }>(
          `insert into ${RETORNO} (estudante_id, tipo, alvo, texto, criado_em)
           values ($1, 'ajuste', 'site', $2, ${quando}) returning id`,
          [estudante, `Texto ${randomUUID()}`, horasAtras],
        );
        await dono.query(
          `insert into admin.decisao_de_retorno (retorno_id, decisao, motivo) values ($1, 'recusado', 'Motivo de teste genérico.')`,
          [r.rows[0]?.id],
        );
      }
    }
  }

  const contar = async (coisa: Coisa, estudante: string) =>
    (
      await dono.query<{ n: number }>(
        `select count(*)::int as n from ${coisa === "proposta" ? PROPOSTA : RETORNO} where estudante_id = $1`,
        [estudante],
      )
    ).rows[0]?.n;

  const pidDe = async (c: pg.Client) =>
    (await c.query<{ pid: number }>("select pg_backend_pid() as pid")).rows[0]?.pid;

  /** c1 insere e SEGURA; c2 tenta o mesmo do mesmo Estudante; mede se c2 ficou em espera de trava ANTES de c1 confirmar. */
  async function sobrepostas(coisa: Coisa, estudante: string) {
    await c1.query("begin");
    await c1.query("select set_config('app.estudante_id', $1, true)", [estudante]);
    await c1.query(SQL[coisa], [estudante, `Texto ${randomUUID()}`]);
    const pidDeC2 = await pidDe(c2);
    await c2.query("begin");
    await c2.query("select set_config('app.estudante_id', $1, true)", [estudante]);
    const segunda = c2.query(SQL[coisa], [estudante, `Texto ${randomUUID()}`]).then(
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
    // O teto diário é medido SOZINHO: os gatilhos de pendentes (0057, 0060) também seguram uma trava consultiva por Estudante na mesma tabela e, se ficassem, a
    // espera e a ausência de corrida que estes testes medem poderiam ser deles e não da 0064. Os de pendentes têm os testes próprios.
    await dono.query("drop trigger limitar_propostas_pendentes on privado.proposta_de_fonte");
    await dono.query("drop trigger limitar_retornos_pendentes on privado.retorno");
    app = await conectar();
    c1 = await conectar();
    c2 = await conectar();
  }, 120_000);

  afterAll(async () => {
    for (const c of [dono, app, c1, c2]) await c?.end().catch(() => {});
    if (banco) await removerBancoDeExecucao(banco.nome);
  });

  it("o teto do banco é igual a LIMITE_POR_DIA nos dois módulos (10, provisório) e as funções dizem que é provisório", async () => {
    const r = await dono.query<{ p: number; r: number; cp: string; cr: string }>(
      `select privado.limite_de_propostas_por_dia() as p, privado.limite_de_retornos_por_dia() as r,
              obj_description('privado.limite_de_propostas_por_dia()'::regprocedure, 'pg_proc') as cp,
              obj_description('privado.limite_de_retornos_por_dia()'::regprocedure, 'pg_proc') as cr`,
    );
    expect(r.rows[0]?.p).toBe(POR_DIA_DAS_PROPOSTAS);
    expect(r.rows[0]?.r).toBe(POR_DIA_DOS_RETORNOS);
    expect(POR_DIA_DAS_PROPOSTAS).toBe(10);
    expect(POR_DIA_DOS_RETORNOS).toBe(10);
    for (const c of [r.rows[0]?.cp, r.rows[0]?.cr]) {
      expect(c).toMatch(/PROVISORIO/);
      expect(c).toMatch(/NOVA migracao/);
    }
  });

  describe.each(["proposta", "retorno"] as const)("%s", (coisa) => {
    it("dez nas últimas 24 h, todas já decididas: a 11ª do aplicativo leva P0001 com limite_por_dia, sem dado na mensagem", async () => {
      const a = await novoEstudante();
      await semearDecididas(coisa, a, 10);
      const onze = await inserir(app, coisa, a, "Texto que não pode entrar");
      expect(onze).toMatchObject(ESPERADO);
      expect((onze as { mensagem?: string }).mensagem ?? "").not.toMatch(
        /Texto que não pode entrar/,
      );
      expect(await contar(coisa, a)).toBe(10);
    });

    it("a 10ª entra: nove nas últimas 24 h deixam passar exatamente uma", async () => {
      const a = await novoEstudante();
      await semearDecididas(coisa, a, 9);
      expect(await inserir(app, coisa, a)).toEqual({ ok: true });
      expect(await inserir(app, coisa, a)).toMatchObject(ESPERADO);
      expect(await contar(coisa, a)).toBe(10);
    });

    it("o envio de outro Estudante passa (o teto é por Estudante), e o do mesmo continua recusado", async () => {
      const a = await novoEstudante();
      const b = await novoEstudante();
      await semearDecididas(coisa, a, 10);
      expect(await inserir(app, coisa, b)).toEqual({ ok: true }); // controle positivo
      expect(await inserir(app, coisa, a)).toMatchObject(ESPERADO);
    });

    it("só conta a janela: dez de 25 h atrás não contam; nove recentes e uma de 25 h atrás deixam passar", async () => {
      const a = await novoEstudante();
      await semearDecididas(coisa, a, 10, 25);
      expect(await inserir(app, coisa, a)).toEqual({ ok: true });
      const b = await novoEstudante();
      await semearDecididas(coisa, b, 9);
      await semearDecididas(coisa, b, 1, 25);
      expect(await inserir(app, coisa, b)).toEqual({ ok: true });
      expect(await inserir(app, coisa, b)).toMatchObject(ESPERADO);
    });

    it("a dona do banco não é limitada (semente e rotina do dono; precedente da 0063)", async () => {
      const a = await novoEstudante();
      await semearDecididas(coisa, a, 12);
      expect(await contar(coisa, a)).toBe(12);
    });

    it("fora de READ COMMITTED a inserção é recusada (0A000)", async () => {
      for (const nivel of ["repeatable read", "serializable"]) {
        const a = await novoEstudante();
        await c1.query(`begin isolation level ${nivel}`);
        let erro: { code?: string } | undefined;
        try {
          await c1.query("select set_config('app.estudante_id', $1, true)", [a]);
          await c1.query(SQL[coisa], [a, `Texto ${randomUUID()}`]);
        } catch (e) {
          erro = e as { code?: string };
        } finally {
          await c1.query("rollback");
        }
        expect(erro?.code, nivel).toBe("0A000");
        expect(await contar(coisa, a), nivel).toBe(0);
      }
    });

    it("com nove na janela e duas transações sobrepostas, a segunda ESPERA a trava e é recusada ao ver a 10ª", async () => {
      const a = await novoEstudante();
      await semearDecididas(coisa, a, 9);
      const { resultado, bloqueadaAntes } = await sobrepostas(coisa, a);
      expect(bloqueadaAntes).toBe(1);
      expect(resultado).toMatchObject(ESPERADO);
      expect(await contar(coisa, a)).toBe(10);
    });

    it("corrida de quatro conexões com oito na janela: exatamente duas entram (nunca mais que o teto), 20 rodadas", async () => {
      const extras = await Promise.all([conectar(), conectar()]);
      const quatro = [c1, c2, ...extras];
      try {
        for (let rodada = 0; rodada < 20; rodada++) {
          const a = await novoEstudante();
          await semearDecididas(coisa, a, 8);
          const resultados = await Promise.all(quatro.map((c) => inserir(c, coisa, a)));
          expect(
            resultados.filter((r) => r.ok),
            `rodada ${rodada}`,
          ).toHaveLength(2);
          expect(await contar(coisa, a), `rodada ${rodada}`).toBe(10);
        }
      } finally {
        for (const c of extras) await c.end().catch(() => {});
      }
    }, 120_000);

    it("a trava é POR Estudante: segurar a de A não faz a de B esperar", async () => {
      const a = await novoEstudante();
      const b = await novoEstudante();
      await c1.query("begin");
      await c1.query("select set_config('app.estudante_id', $1, true)", [a]);
      await c1.query(SQL[coisa], [a, `Texto ${randomUUID()}`]);
      try {
        expect(await inserir(c2, coisa, b)).toEqual({ ok: true });
      } finally {
        await c1.query("rollback");
      }
    });
  });

  it("a trava do teto diário é PRÓPRIA: a de Proposta não faz o Retorno do mesmo Estudante esperar", async () => {
    const a = await novoEstudante();
    await c1.query("begin");
    await c1.query("select set_config('app.estudante_id', $1, true)", [a]);
    await c1.query(INSERIR_PROPOSTA, [a, `Titulo ${randomUUID()}`]);
    const pidDeC2 = await pidDe(c2);
    try {
      await c2.query("begin");
      await c2.query("select set_config('app.estudante_id', $1, true)", [a]);
      await c2.query(INSERIR_RETORNO, [a, `Texto ${randomUUID()}`]);
      const n = (await dono.query<{ n: number }>(ESPERAS_DO_PID, [pidDeC2])).rows[0]?.n;
      expect(n).toBe(0);
      await c2.query("commit");
    } finally {
      await c2.query("rollback").catch(() => {});
      await c1.query("rollback");
    }
  });

  it("sabotagem sem trava: a mesma sobreposição aceita os DOIS (o teste tem dentes); reaplicar a migração restaura", async () => {
    await dono.query(`create or replace function privado.limitar_retornos_por_dia() returns trigger
      language plpgsql set search_path = pg_catalog, pg_temp as $f$
      begin
        if current_user not in ('jnf_app', 'jnf_carga', 'jnf_assistente') then return new; end if;
        if (select count(*) from privado.retorno r
             where r.estudante_id = new.estudante_id and r.criado_em > now() - interval '24 hours')
           >= privado.limite_de_retornos_por_dia() then
          raise exception using errcode = 'P0001', constraint = 'limite_por_dia', message = 'limite';
        end if;
        return new;
      end $f$`);
    try {
      const a = await novoEstudante();
      await semearDecididas("retorno", a, 9);
      const { resultado, bloqueadaAntes } = await sobrepostas("retorno", a);
      expect(bloqueadaAntes).toBe(0);
      expect(resultado).toEqual({ ok: true });
      expect(await contar("retorno", a)).toBe(11);
    } finally {
      await dono.query(readFileSync(MIGRACAO, "utf8"));
    }
    const b = await novoEstudante();
    await semearDecididas("retorno", b, 9);
    expect((await sobrepostas("retorno", b)).resultado).toMatchObject(ESPERADO);
  });
});
