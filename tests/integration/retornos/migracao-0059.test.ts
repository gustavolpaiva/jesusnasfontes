import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { urlDoPapel } from "../../../src/db/url";
import {
  type BancoDeExecucao,
  criarBancoPreparado,
  removerBancoDeExecucao,
} from "../../support/banco-local";

// Plano 06-05 (migração 0059; RET-05, RET-08; T-06-09): idempotência e autoverificação da decisão do Retorno.
// Banco descartável PRÓPRIO deste arquivo (fora do Neon). A autoverificação é o último `do $$` do arquivo e roda sozinha: a migração inteira
// refaria o `revoke` e o `grant` antes de verificar e esconderia a sabotagem. As concessões (globais ao cluster) são desfeitas no `finally`.

const emNeon = () => inject("alvoBanco") === "neon";
const ARQUIVO = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
  "..",
  "db",
  "migrations",
  "0059_retorno_decisao.sql",
);
const FN = "admin.decidir_retorno(uuid, uuid, text, text)";
const TAB = "admin.decisao_de_retorno";

function blocoDeAutoverificacao(texto: string): string {
  const i = texto.lastIndexOf("do $$");
  if (i < 0) throw new Error("a migração 0059 não tem o bloco de autoverificação");
  return texto.slice(i);
}

const FOTO = `
  select 'funcao' as tipo, p.oid::regprocedure::text as nome,
         pg_get_functiondef(p.oid) || '|' || p.proowner::regrole::text || '|' || coalesce(p.proacl::text, '') || '|'
           || coalesce(p.proconfig::text, '') || '|' || p.prosecdef::text as valor
    from pg_proc p
   where p.oid = to_regprocedure('${FN}')
  union all
  select 'tabela', c.relname::text, coalesce(c.relacl::text, '') || '|' || c.relrowsecurity::text || '|' || c.relforcerowsecurity::text
    from pg_class c
   where c.oid = '${TAB}'::regclass
  union all
  select 'politica', p.tablename || '.' || p.policyname, p.cmd || '|' || coalesce(p.qual, '') || '|' || coalesce(p.with_check, '')
    from pg_policies p
   where p.schemaname = 'admin' and p.tablename = 'decisao_de_retorno'
  union all
  select 'restricao', k.conname::text, pg_get_constraintdef(k.oid)
    from pg_constraint k
   where k.conrelid = '${TAB}'::regclass
  order by 1, 2`;

describe.skipIf(emNeon())("migração 0059: idempotência e autoverificação", () => {
  let banco: BancoDeExecucao | undefined;
  let dono: pg.Client;
  let texto: string;
  let nomeDoDono = "";

  beforeAll(async () => {
    const preparado = await criarBancoPreparado();
    banco = preparado.banco;
    dono = new pg.Client({
      connectionString: urlDoPapel("migra", { agrupada: false }, preparado.env),
    });
    await dono.connect();
    texto = readFileSync(ARQUIVO, "utf8");
    await dono.query("begin");
    try {
      await dono.query(texto);
      await dono.query("commit");
    } catch (erro) {
      await dono.query("rollback").catch(() => {});
      throw erro;
    }
    const r = await dono.query<{ dono: string }>(
      `select proowner::regrole::text as dono from pg_proc where oid = to_regprocedure('${FN}')`,
    );
    nomeDoDono = r.rows[0]?.dono ?? "";
  }, 120_000);

  afterAll(async () => {
    await dono?.end().catch(() => {});
    if (banco) await removerBancoDeExecucao(banco.nome);
  });

  const aplicar = async (sql: string) => {
    await dono.query("begin");
    try {
      await dono.query(sql);
      await dono.query("commit");
    } catch (erro) {
      await dono.query("rollback").catch(() => {});
      throw erro;
    }
  };

  const administrador = async (sql: string) => {
    const c = new pg.Client({ connectionString: banco?.url });
    await c.connect();
    try {
      await c.query(sql);
    } finally {
      await c.end();
    }
  };

  it("o bloco de autoverificação é o último `do $$`; sem esquema nem extensão; a função só escreve na decisão", () => {
    expect(blocoDeAutoverificacao(texto).trimEnd().endsWith("$$;")).toBe(true);
    const semComentario = texto.replace(/^--.*$/gm, "");
    expect(semComentario).not.toMatch(/create\s+schema/i);
    expect(semComentario).not.toMatch(/create\s+extension/i);
    // A função (e só ela) tem DML: o único alvo é a tabela de decisão.
    const funcao = semComentario.slice(
      semComentario.indexOf("create or replace function"),
      semComentario.indexOf("revoke all on function"),
    );
    const alvos = [
      ...funcao.matchAll(/(?:insert\s+into|update|delete\s+from)\s+([a-z_."]+)/gi),
    ].map((m) => m[1]);
    expect(alvos).toEqual(["admin.decisao_de_retorno"]);
  });

  it("aplicar duas vezes seguidas não muda nada (função, dono, privilégios, `search_path`, tabela, políticas e restrições)", async () => {
    const antes = (await dono.query(FOTO)).rows;
    expect(antes.filter((l) => l.tipo === "funcao")).toHaveLength(1);
    expect(antes.filter((l) => l.tipo === "tabela")).toHaveLength(1);
    expect(antes.filter((l) => l.tipo === "politica")).toHaveLength(2);
    await aplicar(texto);
    await aplicar(texto);
    expect((await dono.query(FOTO)).rows).toEqual(antes);
  });

  const CASOS: ReadonlyArray<{
    nome: string;
    conceder: () => string;
    desfazer: () => string;
    cita: RegExp;
  }> = [
    {
      nome: "`jnf_assistente` ganha EXECUTE na função",
      conceder: () => `grant execute on function ${FN} to jnf_assistente`,
      desfazer: () => `revoke all on function ${FN} from jnf_assistente`,
      cita: /papel jnf_assistente.*decidir_retorno/,
    },
    {
      nome: "o PUBLIC ganha EXECUTE na função",
      conceder: () => `grant execute on function ${FN} to public`,
      desfazer: () => `revoke all on function ${FN} from public`,
      cita: /PUBLIC.*decidir_retorno/,
    },
    {
      nome: "a função vira `security invoker`",
      conceder: () => `alter function ${FN} security invoker`,
      desfazer: () => `alter function ${FN} security definer`,
      cita: /decidir_retorno nao e security definer/,
    },
    {
      nome: "a função perde o `search_path` fixo",
      conceder: () => `alter function ${FN} reset search_path`,
      desfazer: () => `alter function ${FN} set search_path = pg_catalog`,
      cita: /decidir_retorno nao tem search_path fixo/,
    },
    {
      nome: "o dono da função passa a ser `jnf_app`",
      conceder: () => `alter function ${FN} owner to jnf_app`,
      // Trocar o dono para `jnf_app` apaga a concessão de EXECUTE dele (dono e executor viram o mesmo): devolve-se junto.
      desfazer: () =>
        `alter function ${FN} owner to ${nomeDoDono}; grant execute on function ${FN} to jnf_app`,
      cita: /papel jnf_app e dono da funcao.*decidir_retorno/,
    },
    {
      nome: "`jnf_app` ganha insert na decisão",
      conceder: () => `grant insert on ${TAB} to jnf_app`,
      desfazer: () => `revoke insert on ${TAB} from jnf_app`,
      cita: /decisao_de_retorno, papel jnf_app escreve/,
    },
    {
      nome: "`jnf_assistente` ganha select na decisão",
      conceder: () => `grant select on ${TAB} to jnf_assistente`,
      desfazer: () => `revoke all on ${TAB} from jnf_assistente`,
      cita: /decisao_de_retorno, papel jnf_assistente/,
    },
  ];

  it("controle positivo: sem nada fora do previsto, o bloco sozinho passa", async () => {
    await expect(aplicar(blocoDeAutoverificacao(texto))).resolves.toBeUndefined();
  });

  it.each(CASOS)("falha alto (42501) quando $nome", async ({ conceder, desfazer, cita }) => {
    await administrador(conceder());
    try {
      const erro = await aplicar(blocoDeAutoverificacao(texto)).then(
        () => null,
        (e: { code?: string; message?: string }) => e,
      );
      expect(erro?.code).toBe("42501");
      expect(erro?.message ?? "").toMatch(cita);
    } finally {
      await administrador(desfazer());
    }
    await expect(aplicar(blocoDeAutoverificacao(texto))).resolves.toBeUndefined();
  });

  it("depois das sabotagens desfeitas a foto é a mesma (nenhum resíduo)", async () => {
    const antes = (await dono.query(FOTO)).rows;
    await aplicar(texto);
    expect((await dono.query(FOTO)).rows).toEqual(antes);
  });
});
