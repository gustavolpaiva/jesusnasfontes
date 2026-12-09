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

// Plano 06-25 (migração 0061; ABRE-01, ABRE-02; T-06-40, T-06-41): idempotência e autoverificação da chave do cadastro aberto.
// Banco descartável PRÓPRIO deste arquivo (fora do Neon). A autoverificação é o último `do $$` e roda sozinha: a migração inteira refaria o
// `revoke` e o `grant` antes de verificar e esconderia a sabotagem. As concessões (globais ao cluster) são desfeitas no `finally`.

const emNeon = () => inject("alvoBanco") === "neon";
const ARQUIVO = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
  "..",
  "db",
  "migrations",
  "0061_cadastro_aberto_chave.sql",
);
const FN_ALTERAR = "admin.alterar_cadastro_aberto(uuid, boolean, text)";
const FN_LER = "admin.cadastro_aberto()";
const CONFIG = "admin.cadastro_aberto_config";
const HIST = "admin.cadastro_aberto_historico";

function blocoDeAutoverificacao(texto: string): string {
  const i = texto.lastIndexOf("do $$");
  if (i < 0) throw new Error("a migração 0061 não tem o bloco de autoverificação");
  return texto.slice(i);
}

const FOTO = `
  select 'funcao' as tipo, p.oid::regprocedure::text as nome,
         pg_get_functiondef(p.oid) || '|' || p.proowner::regrole::text || '|' || coalesce(p.proacl::text, '') || '|'
           || coalesce(p.proconfig::text, '') || '|' || p.prosecdef::text as valor
    from pg_proc p
   where p.oid in (to_regprocedure('${FN_ALTERAR}'), to_regprocedure('${FN_LER}'))
  union all
  select 'tabela', c.relname::text, coalesce(c.relacl::text, '') || '|' || c.relrowsecurity::text || '|' || c.relforcerowsecurity::text
    from pg_class c
   where c.oid in ('${CONFIG}'::regclass, '${HIST}'::regclass)
  union all
  select 'politica', p.tablename || '.' || p.policyname, p.cmd || '|' || coalesce(p.qual, '') || '|' || coalesce(p.with_check, '')
    from pg_policies p
   where p.schemaname = 'admin' and p.tablename in ('cadastro_aberto_config', 'cadastro_aberto_historico')
  union all
  select 'restricao', k.conrelid::regclass::text || '.' || k.conname::text, pg_get_constraintdef(k.oid)
    from pg_constraint k
   where k.conrelid in ('${CONFIG}'::regclass, '${HIST}'::regclass)
  union all
  select 'linha', 'config', aberto::text || '|' || texto_juridico_liberado::text from ${CONFIG}
  order by 1, 2`;

describe.skipIf(emNeon())("migração 0061: idempotência e autoverificação", () => {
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
      `select proowner::regrole::text as dono from pg_proc where oid = to_regprocedure('${FN_ALTERAR}')`,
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

  it("o bloco de autoverificação é o último `do $$`; sem esquema nem extensão; só as duas tabelas têm DML", () => {
    expect(blocoDeAutoverificacao(texto).trimEnd().endsWith("$$;")).toBe(true);
    // O bloco final só LÊ privilégios (as cadeias `update with grant option` não são DML), por isso fica de fora da varredura de DML.
    const semComentario = texto.slice(0, texto.lastIndexOf("do $$")).replace(/^\s*--.*$/gm, "");
    expect(semComentario).not.toMatch(/create\s+schema/i);
    expect(semComentario).not.toMatch(/create\s+extension/i);
    const alvos = [
      ...semComentario.matchAll(/(?:insert\s+into|update|delete\s+from)\s+([a-z_."]+)/gi),
    ].map((m) => m[1]);
    expect(new Set(alvos)).toEqual(
      new Set(["admin.cadastro_aberto_config", "admin.cadastro_aberto_historico"]),
    );
    // Nenhuma função nem privilégio escreve `texto_juridico_liberado`.
    expect(semComentario).not.toMatch(/set\s+texto_juridico_liberado/i);
    expect(semComentario).not.toMatch(/grant\s+(update|insert|delete)/i);
  });

  it("nasceu desligada e sem liberação; aplicar de novo NÃO a devolve a `false` depois do dono mudar", async () => {
    expect(
      (await dono.query(`select aberto, texto_juridico_liberado from ${CONFIG}`)).rows,
    ).toEqual([{ aberto: false, texto_juridico_liberado: false }]);
    await dono.query(`update ${CONFIG} set texto_juridico_liberado = true, aberto = true`);
    try {
      await aplicar(texto);
      expect(
        (await dono.query(`select aberto, texto_juridico_liberado from ${CONFIG}`)).rows,
      ).toEqual([{ aberto: true, texto_juridico_liberado: true }]);
    } finally {
      await dono.query(`update ${CONFIG} set texto_juridico_liberado = false, aberto = false`);
    }
  });

  it("aplicar duas vezes seguidas não muda nada (funções, dono, privilégios, `search_path`, tabelas, políticas, restrições e linha)", async () => {
    const antes = (await dono.query(FOTO)).rows;
    expect(antes.filter((l) => l.tipo === "funcao")).toHaveLength(2);
    expect(antes.filter((l) => l.tipo === "tabela")).toHaveLength(2);
    expect(antes.filter((l) => l.tipo === "politica")).toHaveLength(2);
    expect(antes.filter((l) => l.tipo === "linha")).toHaveLength(1);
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
      nome: "`jnf_app` ganha update em `texto_juridico_liberado` (por coluna)",
      conceder: () => `grant update (texto_juridico_liberado) on ${CONFIG} to jnf_app`,
      desfazer: () => `revoke update (texto_juridico_liberado) on ${CONFIG} from jnf_app`,
      cita: /cadastro_aberto_config, papel jnf_app escreve/,
    },
    {
      nome: "`jnf_app` ganha update na config inteira",
      conceder: () => `grant update on ${CONFIG} to jnf_app`,
      desfazer: () => `revoke update on ${CONFIG} from jnf_app`,
      cita: /cadastro_aberto_config, papel jnf_app escreve/,
    },
    {
      nome: "`jnf_app` ganha delete no histórico",
      conceder: () => `grant delete on ${HIST} to jnf_app`,
      desfazer: () => `revoke delete on ${HIST} from jnf_app`,
      cita: /cadastro_aberto_historico, papel jnf_app escreve/,
    },
    {
      nome: "`jnf_assistente` ganha select na config",
      conceder: () => `grant select on ${CONFIG} to jnf_assistente`,
      desfazer: () => `revoke all on ${CONFIG} from jnf_assistente`,
      cita: /cadastro_aberto_config, papel jnf_assistente/,
    },
    {
      nome: "o PUBLIC ganha EXECUTE na função de alteração",
      conceder: () => `grant execute on function ${FN_ALTERAR} to public`,
      desfazer: () => `revoke all on function ${FN_ALTERAR} from public`,
      cita: /PUBLIC.*alterar_cadastro_aberto/,
    },
    {
      nome: "`jnf_carga` ganha EXECUTE na leitura",
      conceder: () => `grant execute on function ${FN_LER} to jnf_carga`,
      desfazer: () => `revoke all on function ${FN_LER} from jnf_carga`,
      cita: /papel jnf_carga.*cadastro_aberto/,
    },
    {
      nome: "a leitura vira `security invoker`",
      conceder: () => `alter function ${FN_LER} security invoker`,
      desfazer: () => `alter function ${FN_LER} security definer`,
      cita: /cadastro_aberto nao e security definer/,
    },
    {
      nome: "a função de alteração perde o `search_path` fixo",
      conceder: () => `alter function ${FN_ALTERAR} reset search_path`,
      desfazer: () => `alter function ${FN_ALTERAR} set search_path = pg_catalog`,
      cita: /alterar_cadastro_aberto nao tem search_path fixo/,
    },
    {
      nome: "o dono da função de alteração passa a ser `jnf_app`",
      conceder: () => `alter function ${FN_ALTERAR} owner to jnf_app`,
      // Trocar o dono para `jnf_app` apaga a concessão de EXECUTE dele: devolve-se junto.
      desfazer: () =>
        `alter function ${FN_ALTERAR} owner to ${nomeDoDono}; grant execute on function ${FN_ALTERAR} to jnf_app`,
      cita: /papel jnf_app e dono da funcao.*alterar_cadastro_aberto/,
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

  it("falha alto quando o padrão de `aberto` deixa de ser falso, e quando a linha única some", async () => {
    await administrador(`alter table ${CONFIG} alter column aberto set default true`);
    try {
      const erro = await aplicar(blocoDeAutoverificacao(texto)).then(
        () => null,
        (e: { code?: string; message?: string }) => e,
      );
      expect(erro?.code).toBe("42501");
      expect(erro?.message ?? "").toMatch(/padrao da coluna aberto/);
    } finally {
      await administrador(`alter table ${CONFIG} alter column aberto set default false`);
    }
    await dono.query("begin");
    try {
      await dono.query(`delete from ${CONFIG}`);
      const erro = await dono.query(blocoDeAutoverificacao(texto)).then(
        () => null,
        (e: { code?: string; message?: string }) => e,
      );
      expect(erro?.code).toBe("42501");
      expect(erro?.message ?? "").toMatch(/sem a linha unica/);
    } finally {
      await dono.query("rollback");
    }
  });

  it("depois das sabotagens desfeitas a foto é a mesma (nenhum resíduo)", async () => {
    const antes = (await dono.query(FOTO)).rows;
    await aplicar(texto);
    expect((await dono.query(FOTO)).rows).toEqual(antes);
  });
});
