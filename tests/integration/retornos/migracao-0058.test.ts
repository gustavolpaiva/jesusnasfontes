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

// Plano 06-04 (migração 0058; RET-08, AD6-08): idempotência e autoverificação da migração do Retorno.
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
  "0058_retorno.sql",
);

function blocoDeAutoverificacao(texto: string): string {
  const i = texto.lastIndexOf("do $$");
  if (i < 0) throw new Error("a migração 0058 não tem o bloco de autoverificação");
  return texto.slice(i);
}

const FOTO = `
  select 'tabela' as tipo, c.relname::text as nome,
         coalesce(c.relacl::text, '') || '|' || c.relrowsecurity::text || '|' || c.relforcerowsecurity::text as valor
    from pg_class c
   where c.oid = 'privado.retorno'::regclass
  union all
  select 'politica', p.tablename || '.' || p.policyname,
         p.cmd || '|' || coalesce(p.qual, '') || '|' || coalesce(p.with_check, '') || '|' || p.roles::text
    from pg_policies p
   where p.schemaname = 'privado' and p.tablename = 'retorno'
  union all
  select 'restricao', k.conname::text, pg_get_constraintdef(k.oid)
    from pg_constraint k
   where k.conrelid = 'privado.retorno'::regclass
  union all
  select 'indice', i.indexname, i.indexdef
    from pg_indexes i
   where i.schemaname = 'privado' and i.tablename = 'retorno'
  union all
  select 'coluna', a.attname::text, format_type(a.atttypid, a.atttypmod) || '|' || a.attgenerated::text
    from pg_attribute a
   where a.attrelid = 'privado.retorno'::regclass and a.attnum > 0 and not a.attisdropped
  order by 1, 2`;

describe.skipIf(emNeon())("migração 0058: idempotência e autoverificação", () => {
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

  it("aplicar duas vezes seguidas não muda nada (tabela, políticas, restrições, índices, colunas, privilégios)", async () => {
    const antes = (await dono.query(FOTO)).rows;
    expect(antes.filter((l) => l.tipo === "tabela")).toHaveLength(1);
    expect(antes.filter((l) => l.tipo === "politica")).toHaveLength(3);
    expect(antes.some((l) => l.nome === "retorno_duplicado")).toBe(true);
    await aplicar(texto);
    await aplicar(texto);
    expect((await dono.query(FOTO)).rows).toEqual(antes);
  });

  const CASOS: ReadonlyArray<{ nome: string; conceder: string; desfazer: string; cita: RegExp }> = [
    {
      nome: "o Assistente lê o retorno",
      conceder: "grant select on privado.retorno to jnf_assistente",
      desfazer: "revoke all on privado.retorno from jnf_assistente",
      cita: /retorno.*jnf_assistente/,
    },
    {
      nome: "a carga lê uma coluna do retorno",
      conceder: "grant select (texto) on privado.retorno to jnf_carga",
      desfazer: "revoke all (texto) on privado.retorno from jnf_carga",
      cita: /retorno.*jnf_carga/,
    },
    {
      nome: "o aplicativo atualiza o retorno",
      conceder: "grant update on privado.retorno to jnf_app",
      desfazer: "revoke update on privado.retorno from jnf_app",
      cita: /retorno.*jnf_app/,
    },
    {
      nome: "a RLS do retorno deixa de ser forçada",
      conceder: "alter table privado.retorno no force row level security",
      desfazer: "alter table privado.retorno force row level security",
      cita: /retorno.*RLS forcada/,
    },
    {
      nome: "a política admin_le é apagada",
      conceder: "drop policy admin_le on privado.retorno",
      desfazer: `create policy admin_le on privado.retorno for select
        using ((select acervo.exigir_admin_mfa(nullif(current_setting('app.sessao_admin', true), '')::uuid)) is not null)`,
      cita: /retorno.*admin_le/,
    },
    {
      nome: "a chave estrangeira de estudante_id perde a cascata",
      conceder: `alter table privado.retorno drop constraint retorno_estudante_fk;
        alter table privado.retorno add constraint retorno_estudante_fk
          foreign key (estudante_id) references auth."user" (id)`,
      desfazer: `alter table privado.retorno drop constraint retorno_estudante_fk;
        alter table privado.retorno add constraint retorno_estudante_fk
          foreign key (estudante_id) references auth."user" (id) on delete cascade`,
      cita: /retorno.*estudante_id/,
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
