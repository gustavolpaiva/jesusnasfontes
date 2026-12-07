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

// Plano 05-06 (migração 0055; AD5-01, AD5-02, AD5-03, AD5-13): idempotência e autoverificação da migração da Proposta de fonte.
// Banco descartável PRÓPRIO deste arquivo (fora do Neon). A autoverificação é o último `do $$` do arquivo e roda sozinha:
// a migração inteira revogaria a concessão sabotada antes de verificar. Nenhum valor de dado aparece em mensagem.

const emNeon = () => inject("alvoBanco") === "neon";
const ARQUIVO = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
  "..",
  "db",
  "migrations",
  "0055_proposta_de_fonte.sql",
);

function blocoDeAutoverificacao(texto: string): string {
  const i = texto.lastIndexOf("do $$");
  if (i < 0) throw new Error("a migração 0055 não tem o bloco de autoverificação");
  return texto.slice(i);
}

const TRES = `array['privado.proposta_de_fonte'::regclass, 'admin.decisao_de_proposta_de_fonte'::regclass, 'admin.tarefa_de_ficha'::regclass]::oid[]`;

const FOTO = `
  select 'tabela' as tipo, c.relname::text as nome,
         coalesce(c.relacl::text, '') || '|' || c.relrowsecurity::text || '|' || c.relforcerowsecurity::text as valor
    from pg_class c
   where c.oid = any (${TRES})
  union all
  select 'politica', p.tablename || '.' || p.policyname,
         p.cmd || '|' || coalesce(p.qual, '') || '|' || coalesce(p.with_check, '') || '|' || p.roles::text
    from pg_policies p
   where (p.schemaname, p.tablename) in (('privado', 'proposta_de_fonte'), ('admin', 'decisao_de_proposta_de_fonte'), ('admin', 'tarefa_de_ficha'))
  union all
  select 'restricao', k.conrelid::regclass::text || '.' || k.conname, pg_get_constraintdef(k.oid)
    from pg_constraint k
   where k.conrelid = any (${TRES})
  union all
  select 'indice', i.indexname, i.indexdef
    from pg_indexes i
   where (i.schemaname, i.tablename) in (('privado', 'proposta_de_fonte'), ('admin', 'decisao_de_proposta_de_fonte'), ('admin', 'tarefa_de_ficha'))
  order by 1, 2`;

describe.skipIf(emNeon())("migração 0055: idempotência e autoverificação", () => {
  let banco: BancoDeExecucao | undefined;
  let dono: pg.Client;
  let texto: string;

  beforeAll(async () => {
    const preparado = await criarBancoPreparado();
    banco = preparado.banco;
    dono = new pg.Client({
      connectionString: urlDoPapel("migra", { agrupada: false }, preparado.env),
    });
    await dono.connect();
    texto = readFileSync(ARQUIVO, "utf8");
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

  it("o bloco de autoverificação é o último `do $$` do arquivo, e a migração não cria esquema, extensão, função nem gatilho", () => {
    expect(blocoDeAutoverificacao(texto).trimEnd().endsWith("$$;")).toBe(true);
    const semComentario = texto.replace(/^--.*$/gm, "");
    expect(semComentario).not.toMatch(/create\s+schema/i);
    expect(semComentario).not.toMatch(/create\s+extension/i);
    expect(semComentario).not.toMatch(/create\s+(or\s+replace\s+)?(function|trigger)/i);
  });

  it("aplicar duas vezes seguidas não muda nada (tabelas, políticas, restrições, índices, privilégios)", async () => {
    const antes = (await dono.query(FOTO)).rows;
    expect(antes.filter((l) => l.tipo === "tabela")).toHaveLength(3);
    expect(antes.filter((l) => l.tipo === "politica")).toHaveLength(6);
    await aplicar(texto);
    await aplicar(texto);
    expect((await dono.query(FOTO)).rows).toEqual(antes);
  });

  const CASOS: ReadonlyArray<{ nome: string; conceder: string; desfazer: string; cita: RegExp }> = [
    {
      nome: "o Assistente lê a Proposta",
      conceder: "grant select on privado.proposta_de_fonte to jnf_assistente",
      desfazer: "revoke all on privado.proposta_de_fonte from jnf_assistente",
      cita: /proposta_de_fonte.*jnf_assistente/,
    },
    {
      nome: "o aplicativo atualiza a Proposta",
      conceder: "grant update on privado.proposta_de_fonte to jnf_app",
      desfazer: "revoke update on privado.proposta_de_fonte from jnf_app",
      cita: /proposta_de_fonte.*jnf_app/,
    },
    {
      nome: "o aplicativo grava a decisão",
      conceder: "grant insert on admin.decisao_de_proposta_de_fonte to jnf_app",
      desfazer: "revoke insert on admin.decisao_de_proposta_de_fonte from jnf_app",
      cita: /decisao_de_proposta_de_fonte.*jnf_app/,
    },
    {
      nome: "a RLS da Proposta deixa de ser forçada",
      conceder: "alter table privado.proposta_de_fonte no force row level security",
      desfazer: "alter table privado.proposta_de_fonte force row level security",
      cita: /proposta_de_fonte.*RLS forcada/,
    },
    {
      nome: "a política admin_le é apagada",
      conceder: "drop policy admin_le on privado.proposta_de_fonte",
      desfazer: `create policy admin_le on privado.proposta_de_fonte for select
        using ((select acervo.exigir_admin_mfa(nullif(current_setting('app.sessao_admin', true), '')::uuid)) is not null)`,
      cita: /proposta_de_fonte.*admin_le/,
    },
    {
      nome: "a chave estrangeira de estudante_id perde a cascata",
      conceder: `alter table privado.proposta_de_fonte drop constraint proposta_de_fonte_estudante_fk;
        alter table privado.proposta_de_fonte add constraint proposta_de_fonte_estudante_fk
          foreign key (estudante_id) references auth."user" (id)`,
      desfazer: `alter table privado.proposta_de_fonte drop constraint proposta_de_fonte_estudante_fk;
        alter table privado.proposta_de_fonte add constraint proposta_de_fonte_estudante_fk
          foreign key (estudante_id) references auth."user" (id) on delete cascade`,
      cita: /proposta_de_fonte.*estudante_id/,
    },
  ];

  it("controle positivo: sem nada fora do previsto, o bloco sozinho passa", async () => {
    await expect(aplicar(blocoDeAutoverificacao(texto))).resolves.toBeUndefined();
  });

  it.each(CASOS)("falha alto (42501) quando $nome", async ({ conceder, desfazer, cita }) => {
    await administrador(conceder);
    try {
      const erro = await aplicar(blocoDeAutoverificacao(texto)).then(
        () => null,
        (e: { code?: string; message?: string }) => e,
      );
      expect(erro?.code).toBe("42501");
      expect(erro?.message ?? "").toMatch(cita);
    } finally {
      await administrador(desfazer);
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
