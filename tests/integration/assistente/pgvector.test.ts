import pg from "pg";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import {
  type BancoDeExecucao,
  criarBancoDeExecucao,
  removerBancoDeExecucao,
} from "../../support/banco-local";

// Plano 04-01 (armadilha 9, ASST-01): prova de que o banco de teste tem pgvector — e de que a prova
// mede a EXTENSÃO, não o contêiner: num banco descartável SEM a extensão, a mesma consulta falha com
// erro de tipo inexistente (controle negativo). A extensão dos bancos PREPARADOS da suíte virá do
// bootstrap (plano 04-15, AD-04), nunca daqui: este arquivo cria a extensão à mão, como superusuário
// do contêiner, em bancos descartáveis próprios, e o controle negativo prova que sem `create
// extension` nada disso existe.

// Três vetores conhecidos de 1024 dimensões: e1, e2 e a diagonal do primeiro par de eixos. A consulta
// por e1 ordena por `<=>` (distância de cosseno): a → 0, c → 1 − √2/2, b → 1 (ortogonal).
const DIM = 1024;
const vetor = (...eixos: number[]): string => {
  const componentes = Array<number>(DIM).fill(0);
  for (const eixo of eixos) componentes[eixo] = 1;
  return `[${componentes.join(",")}]`;
};
const E1 = vetor(0);
const E2 = vetor(1);
const DIAGONAL = vetor(0, 1);

const emNeon = () => inject("alvoBanco") === "neon";

describe.skipIf(emNeon())("banco de teste com pgvector (plano 04-01, armadilha 9)", () => {
  const bancos: BancoDeExecucao[] = [];
  let com: pg.Client; // banco descartável COM a extensão
  let sem: pg.Client; // banco descartável SEM a extensão (controle negativo)

  beforeAll(async () => {
    const bancoCom = await criarBancoDeExecucao();
    bancos.push(bancoCom);
    com = new pg.Client({ connectionString: bancoCom.url });
    await com.connect();
    const bancoSem = await criarBancoDeExecucao();
    bancos.push(bancoSem);
    sem = new pg.Client({ connectionString: bancoSem.url });
    await sem.connect();
    await com.query("create extension if not exists vector");
  });

  afterAll(async () => {
    await com?.end().catch(() => {});
    await sem?.end().catch(() => {});
    for (const banco of bancos) await removerBancoDeExecucao(banco.nome);
  });

  it("o banco descartável tem a extensão vector; o do controle negativo, não", async () => {
    const a = await com.query<{ n: string }>(
      "select count(*)::text as n from pg_extension where extname = 'vector'",
    );
    expect(a.rows[0]?.n).toBe("1");
    const b = await sem.query<{ n: string }>(
      "select count(*)::text as n from pg_extension where extname = 'vector'",
    );
    expect(b.rows[0]?.n).toBe("0");
  });

  it("halfvec(1024): grava três vetores e `order by v <=> $1::halfvec` devolve o mais próximo", async () => {
    await com.query("create table t_half (id text primary key, v halfvec(1024))");
    await com.query("insert into t_half (id, v) values ($1, $2), ($3, $4), ($5, $6)", [
      "a",
      E1,
      "b",
      E2,
      "c",
      DIAGONAL,
    ]);
    const ordem = await com.query<{ id: string }>(
      "select id from t_half order by v <=> $1::halfvec",
      [E1],
    );
    expect(ordem.rows.map((r) => r.id)).toEqual(["a", "c", "b"]);
    const maisProximo = await com.query<{ id: string }>(
      "select id from t_half order by v <=> $1::halfvec limit 1",
      [E1],
    );
    expect(maisProximo.rows[0]?.id).toBe("a");
  });

  it("vector(1024): a mesma prova com o tipo de precisão cheia", async () => {
    await com.query("create table t_full (id text primary key, v vector(1024))");
    await com.query("insert into t_full (id, v) values ($1, $2), ($3, $4), ($5, $6)", [
      "a",
      E1,
      "b",
      E2,
      "c",
      DIAGONAL,
    ]);
    const ordem = await com.query<{ id: string }>(
      "select id from t_full order by v <=> $1::vector",
      [E1],
    );
    expect(ordem.rows.map((r) => r.id)).toEqual(["a", "c", "b"]);
    const maisProximo = await com.query<{ id: string }>(
      "select id from t_full order by v <=> $1::vector limit 1",
      [E1],
    );
    expect(maisProximo.rows[0]?.id).toBe("a");
  });

  it("`<=>` é distância de cosseno: consulta por e1 dá 0 em a e 1 em b (mesmo em meia precisão)", async () => {
    const d = await com.query<{ a: string; b: string; c: string }>(
      `select (select v <=> $1::halfvec from t_half where id = 'a')::text as a,
              (select v <=> $1::halfvec from t_half where id = 'b')::text as b,
              (select v <=> $1::halfvec from t_half where id = 'c')::text as c`,
      [E1],
    );
    expect(Number(d.rows[0]?.a)).toBeCloseTo(0, 5);
    expect(Number(d.rows[0]?.b)).toBeCloseTo(1, 3);
    expect(Number(d.rows[0]?.c)).toBeCloseTo(1 - Math.SQRT1_2, 2);
  });

  it("CONTROLE NEGATIVO: sem a extensão, a mesma consulta falha com erro de tipo inexistente", async () => {
    // A mesma DDL da prova positiva e o mesmo cast da consulta de distância: sem `create extension`,
    // o tipo não existe e nada disso funciona — a prova mede a extensão, não o contêiner.
    await expect(
      sem.query("create table t_neg (id text primary key, v halfvec(1024))"),
    ).rejects.toMatchObject({ code: "42704" });
    await expect(sem.query("select '[1]'::halfvec")).rejects.toMatchObject({ code: "42704" });
    await expect(sem.query("select '[1]'::vector")).rejects.toMatchObject({ code: "42704" });
    // A mensagem de erro é do TIPO, não do contêiner nem da versão do Postgres.
    await expect(sem.query("select '[1]'::halfvec")).rejects.toThrow(
      /type "halfvec" does not exist/,
    );
  });
});
