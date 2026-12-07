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

// Plano 05-08a (migração 0056; PROP-03, PROP-04; T-05-25): idempotência e autoverificação da função de decisão da Proposta de fonte.
// Banco descartável PRÓPRIO deste arquivo (fora do Neon). A autoverificação é o último `do $$` do arquivo e roda sozinha: a migração inteira
// refaria o `revoke` e o `grant` antes de verificar e esconderia a sabotagem. As concessões de papel (globais ao cluster) são desfeitas no `finally`.
// Nenhum valor de dado aparece em mensagem.

const emNeon = () => inject("alvoBanco") === "neon";
const ARQUIVO = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
  "..",
  "db",
  "migrations",
  "0056_proposta_de_fonte_decisao.sql",
);
const FN = "admin.decidir_proposta_de_fonte(uuid, uuid, text, text)";

function blocoDeAutoverificacao(texto: string): string {
  const i = texto.lastIndexOf("do $$");
  if (i < 0) throw new Error("a migração 0056 não tem o bloco de autoverificação");
  return texto.slice(i);
}

const TRES =
  "array['privado.proposta_de_fonte'::regclass, 'admin.decisao_de_proposta_de_fonte'::regclass, 'admin.tarefa_de_ficha'::regclass]::oid[]";

const FOTO = `
  select 'funcao' as tipo, p.oid::regprocedure::text as nome,
         pg_get_functiondef(p.oid) || '|' || p.proowner::regrole::text || '|' || coalesce(p.proacl::text, '') || '|'
           || coalesce(p.proconfig::text, '') || '|' || p.prosecdef::text as valor
    from pg_proc p
   where p.oid = to_regprocedure('${FN}')
  union all
  select 'tabela', c.relname::text, coalesce(c.relacl::text, '') || '|' || c.relrowsecurity::text || '|' || c.relforcerowsecurity::text
    from pg_class c
   where c.oid = any (${TRES})
  union all
  select 'politica', p.tablename || '.' || p.policyname, p.cmd || '|' || coalesce(p.qual, '') || '|' || coalesce(p.with_check, '')
    from pg_policies p
   where (p.schemaname, p.tablename) in (('privado', 'proposta_de_fonte'), ('admin', 'decisao_de_proposta_de_fonte'), ('admin', 'tarefa_de_ficha'))
  order by 1, 2`;

describe.skipIf(emNeon())("migração 0056: idempotência e autoverificação", () => {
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
    // A migração roda como o papel de migração: aplica-a, e o dono da função é quem a criou.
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

  it("o bloco de autoverificação é o último `do $$` do arquivo; sem esquema nem extensão; a função não escreve em `acervo`", () => {
    expect(blocoDeAutoverificacao(texto).trimEnd().endsWith("$$;")).toBe(true);
    const semComentario = texto.replace(/^--.*$/gm, "");
    expect(semComentario).not.toMatch(/create\s+schema/i);
    expect(semComentario).not.toMatch(/create\s+extension/i);
    expect(semComentario).not.toMatch(/(insert\s+into|update|delete\s+from)\s+acervo\./i);
  });

  it("aplicar duas vezes seguidas não muda nada (definição, dono, privilégios e `search_path` da função; tabelas e políticas)", async () => {
    const antes = (await dono.query(FOTO)).rows;
    expect(antes.filter((l) => l.tipo === "funcao")).toHaveLength(1);
    expect(antes.filter((l) => l.tipo === "tabela")).toHaveLength(3);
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
      cita: /papel jnf_assistente.*decidir_proposta_de_fonte/,
    },
    {
      nome: "o PUBLIC ganha EXECUTE na função",
      conceder: () => `grant execute on function ${FN} to public`,
      desfazer: () => `revoke all on function ${FN} from public`,
      cita: /PUBLIC.*decidir_proposta_de_fonte/,
    },
    {
      nome: "a função vira `security invoker`",
      conceder: () => `alter function ${FN} security invoker`,
      desfazer: () => `alter function ${FN} security definer`,
      cita: /decidir_proposta_de_fonte nao e security definer/,
    },
    {
      nome: "a função perde o `search_path` fixo",
      conceder: () => `alter function ${FN} reset search_path`,
      desfazer: () => `alter function ${FN} set search_path = pg_catalog`,
      cita: /decidir_proposta_de_fonte nao tem search_path fixo/,
    },
    {
      nome: "o dono da função passa a ser `jnf_app`",
      conceder: () => `alter function ${FN} owner to jnf_app`,
      // Trocar o dono para `jnf_app` apaga a concessão de EXECUTE dele (dono e executor viram o mesmo): devolve-se junto.
      desfazer: () =>
        `alter function ${FN} owner to ${nomeDoDono}; grant execute on function ${FN} to jnf_app`,
      cita: /papel jnf_app e dono da funcao.*decidir_proposta_de_fonte/,
    },
    {
      nome: "`jnf_assistente` ganha select na tarefa de ficha",
      conceder: () => "grant select on admin.tarefa_de_ficha to jnf_assistente",
      desfazer: () => "revoke all on admin.tarefa_de_ficha from jnf_assistente",
      cita: /tarefa_de_ficha, papel jnf_assistente/,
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
    // Desfeita a sabotagem, o bloco volta a passar (a falha era mesmo dela).
    await expect(aplicar(blocoDeAutoverificacao(texto))).resolves.toBeUndefined();
  });

  it("depois das sabotagens desfeitas a foto é a mesma (nenhum resíduo)", async () => {
    const antes = (await dono.query(FOTO)).rows;
    await aplicar(texto);
    expect((await dono.query(FOTO)).rows).toEqual(antes);
  });
});
