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

// Plano 06-26 (migração 0062; ABRE-08; T-06-44 a T-06-46): idempotência, linha antiga e autoverificação da moderação no convite.
// Banco descartável PRÓPRIO deste arquivo (fora do Neon). A autoverificação é o último `do $$` e roda sozinha: a migração inteira refaria os
// `revoke`/`grant` e o gatilho antes de verificar e esconderia a sabotagem. As concessões (globais ao cluster) são desfeitas no `finally`.

const emNeon = () => inject("alvoBanco") === "neon";
const ARQUIVO = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
  "..",
  "db",
  "migrations",
  "0062_cadastro_aberto_moderacao.sql",
);
const FN_MODERAR = "admin.moderar_cadastro(uuid, text, text, text)";
const FN_GUARDA = "admin.guarda_moderacao_do_convite()";
const CONVITE = "admin.convite";
const GRANT_PADRAO = `grant update (id, email_norm, estado, criado_por, criado_em, aceito_em, revogado_em, origem, moderacao) on ${CONVITE} to jnf_app`;

function blocoDeAutoverificacao(texto: string): string {
  const i = texto.lastIndexOf("do $$");
  if (i < 0) throw new Error("a migração 0062 não tem o bloco de autoverificação");
  return texto.slice(i);
}

const FOTO = `
  select 'funcao' as tipo, p.oid::regprocedure::text as nome,
         pg_get_functiondef(p.oid) || '|' || p.proowner::regrole::text || '|' || coalesce(p.proacl::text, '') || '|'
           || coalesce(p.proconfig::text, '') || '|' || p.prosecdef::text as valor
    from pg_proc p
   where p.oid in (to_regprocedure('${FN_MODERAR}'), to_regprocedure('${FN_GUARDA}'))
  union all
  select 'tabela', c.relname::text, coalesce(c.relacl::text, '') || '|' || c.relrowsecurity::text
    from pg_class c where c.oid = '${CONVITE}'::regclass
  union all
  select 'coluna', a.attname::text, coalesce(a.attacl::text, '') || '|' || a.attnotnull::text || '|' || coalesce(pg_get_expr(d.adbin, d.adrelid), '')
    from pg_attribute a left join pg_attrdef d on d.adrelid = a.attrelid and d.adnum = a.attnum
   where a.attrelid = '${CONVITE}'::regclass and a.attnum > 0 and not a.attisdropped
  union all
  select 'restricao', k.conname::text, pg_get_constraintdef(k.oid)
    from pg_constraint k where k.conrelid = '${CONVITE}'::regclass
  union all
  select 'gatilho', t.tgname::text, pg_get_triggerdef(t.oid) || '|' || t.tgenabled::text
    from pg_trigger t where t.tgrelid = '${CONVITE}'::regclass and not t.tgisinternal
  order by 1, 2`;

describe.skipIf(emNeon())("migração 0062: idempotência e autoverificação", () => {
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
    const r = await dono.query<{ dono: string }>(
      `select proowner::regrole::text as dono from pg_proc where oid = to_regprocedure('${FN_MODERAR}')`,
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

  const falha = (sql: string) =>
    aplicar(sql).then(
      () => null,
      (e: { code?: string; message?: string }) => e,
    );

  it("o bloco de autoverificação é o último `do $$`; sem esquema nem extensão; só `admin.convite`, `auth.session` e `auth.verification` têm DML", () => {
    expect(blocoDeAutoverificacao(texto).trimEnd().endsWith("$$;")).toBe(true);
    const semComentario = texto
      .slice(0, texto.lastIndexOf("do $$"))
      .replace(/^\s*--.*$/gm, "")
      .replace(/^\s*(?:revoke|grant)\b[^;]*;/gim, "")
      // `before insert or update on admin.convite` é a declaração do gatilho, não DML.
      .replace(/before insert or update on/gi, "before insert or update_");
    expect(semComentario).not.toMatch(/create\s+schema/i);
    expect(semComentario).not.toMatch(/create\s+extension/i);
    const alvos = [
      ...semComentario.matchAll(/(?:insert\s+into|update|delete\s+from)\s+([a-z_."]+)/gi),
    ].map((m) => m[1]);
    expect(new Set(alvos)).toEqual(new Set(["admin.convite", "auth.verification", "auth.session"]));
    // Nenhuma coluna de dado novo de terceiro (ABRE-09): as cinco colunas são as do contrato e nenhuma é nome, telefone, IP ou campanha.
    const colunas = [...semComentario.matchAll(/add column if not exists (\w+)/gi)].map(
      (m) => m[1],
    );
    expect(colunas).toEqual([
      "origem",
      "moderacao",
      "moderado_em",
      "moderado_por",
      "motivo_moderacao",
    ]);
  });

  it("linha que já existia antes da migração vira `admin`/`aprovada` e se comporta como antes (rollback no fim)", async () => {
    await dono.query("begin");
    try {
      // Volta ao estado de antes da 0062 dentro da transação: sem gatilho e sem as cinco colunas.
      await dono.query(`drop trigger guarda_moderacao on ${CONVITE}`);
      // O gatilho da 0063 depende da coluna `origem`; sai junto (a transação é desfeita no fim).
      await dono.query(`drop trigger if exists limite_do_cadastro_aberto on ${CONVITE}`);
      await dono.query(`drop trigger if exists limite_da_fila_do_cadastro_aberto on ${CONVITE}`);
      await dono.query(
        `alter table ${CONVITE} drop column origem, drop column moderacao, drop column moderado_em, drop column moderado_por, drop column motivo_moderacao`,
      );
      await dono.query(
        `insert into ${CONVITE} (email_norm, estado) values ('antiga@exemplo.invalid', 'aceito')`,
      );
      await dono.query(texto);
      const r = await dono.query(
        `select origem, moderacao, moderado_em, moderado_por, motivo_moderacao from ${CONVITE} where email_norm = 'antiga@exemplo.invalid'`,
      );
      expect(r.rows).toEqual([
        {
          origem: "admin",
          moderacao: "aprovada",
          moderado_em: null,
          moderado_por: null,
          motivo_moderacao: null,
        },
      ]);
    } finally {
      await dono.query("rollback");
    }
    const sobrou = await dono.query(
      `select 1 from ${CONVITE} where email_norm = 'antiga@exemplo.invalid'`,
    );
    expect(sobrou.rowCount).toBe(0);
  });

  it("aplicar duas vezes seguidas não muda nada (funções, dono, privilégios, colunas, restrições e gatilho)", async () => {
    const antes = (await dono.query(FOTO)).rows;
    expect(antes.filter((l) => l.tipo === "funcao")).toHaveLength(2);
    // Só o gatilho da 0062: a 0063 (limite do cadastro aberto) acrescenta outro em `admin.convite`.
    expect(antes.filter((l) => l.tipo === "gatilho" && l.nome === "guarda_moderacao")).toHaveLength(
      1,
    );
    expect(antes.filter((l) => l.tipo === "restricao").length).toBeGreaterThanOrEqual(7);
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
      nome: "`jnf_app` ganha update em `moderado_por` (por coluna)",
      conceder: () => `grant update (moderado_por) on ${CONVITE} to jnf_app`,
      desfazer: () => `revoke update (moderado_por) on ${CONVITE} from jnf_app`,
      cita: /papel jnf_app escreve a coluna moderado_por/,
    },
    {
      nome: "`jnf_app` ganha update em `motivo_moderacao` (por coluna)",
      conceder: () => `grant update (motivo_moderacao) on ${CONVITE} to jnf_app`,
      desfazer: () => `revoke update (motivo_moderacao) on ${CONVITE} from jnf_app`,
      cita: /papel jnf_app escreve a coluna motivo_moderacao/,
    },
    {
      nome: "`jnf_app` ganha update na tabela inteira",
      conceder: () => `grant update on ${CONVITE} to jnf_app`,
      desfazer: () => `revoke update on ${CONVITE} from jnf_app; ${GRANT_PADRAO}`,
      cita: /papel jnf_app com update de tabela/,
    },
    // 06-47 (achado MEDIA do revisor, fatia banco-cadastro r1): a autoverificação só olhava `update` e repasse do `jnf_app`;
    // `truncate` ignora o gatilho e a política de linha e apagaria todos os convites.
    {
      nome: "`jnf_app` ganha truncate no convite",
      conceder: () => `grant truncate on ${CONVITE} to jnf_app`,
      desfazer: () => `revoke truncate on ${CONVITE} from jnf_app`,
      cita: /papel jnf_app com truncate, references, trigger ou manutencao/,
    },
    {
      nome: "`jnf_app` ganha trigger no convite",
      conceder: () => `grant trigger on ${CONVITE} to jnf_app`,
      desfazer: () => `revoke trigger on ${CONVITE} from jnf_app`,
      cita: /papel jnf_app com truncate, references, trigger ou manutencao/,
    },
    {
      nome: "`jnf_app` ganha references na tabela do convite",
      conceder: () => `grant references on ${CONVITE} to jnf_app`,
      desfazer: () => `revoke references on ${CONVITE} from jnf_app`,
      cita: /papel jnf_app com truncate, references, trigger ou manutencao/,
    },
    {
      nome: "`jnf_app` ganha references só numa coluna do convite",
      conceder: () => `grant references (email_norm) on ${CONVITE} to jnf_app`,
      desfazer: () => `revoke references (email_norm) on ${CONVITE} from jnf_app`,
      cita: /papel jnf_app com truncate, references, trigger ou manutencao/,
    },
    {
      nome: "`jnf_app` perde o update em `moderacao` (a transição legítima quebraria)",
      conceder: () => `revoke update (moderacao) on ${CONVITE} from jnf_app`,
      desfazer: () => `grant update (moderacao) on ${CONVITE} to jnf_app`,
      cita: /sem update na coluna moderacao/,
    },
    {
      nome: "`jnf_assistente` ganha select no convite",
      conceder: () => `grant select on ${CONVITE} to jnf_assistente`,
      desfazer: () => `revoke all on ${CONVITE} from jnf_assistente`,
      cita: /admin\.convite, papel jnf_assistente/,
    },
    {
      nome: "o PUBLIC ganha EXECUTE na função de moderação",
      conceder: () => `grant execute on function ${FN_MODERAR} to public`,
      desfazer: () => `revoke all on function ${FN_MODERAR} from public`,
      cita: /PUBLIC.*moderar_cadastro/,
    },
    {
      nome: "`jnf_carga` ganha EXECUTE na função de moderação",
      conceder: () => `grant execute on function ${FN_MODERAR} to jnf_carga`,
      desfazer: () => `revoke all on function ${FN_MODERAR} from jnf_carga`,
      cita: /papel jnf_carga.*moderar_cadastro/,
    },
    {
      nome: "`jnf_app` ganha EXECUTE na guarda do gatilho",
      conceder: () => `grant execute on function ${FN_GUARDA} to jnf_app`,
      desfazer: () => `revoke all on function ${FN_GUARDA} from jnf_app`,
      cita: /papel jnf_app tem privilegio na funcao admin\.guarda_moderacao_do_convite/,
    },
    {
      nome: "a função de moderação vira `security invoker`",
      conceder: () => `alter function ${FN_MODERAR} security invoker`,
      desfazer: () => `alter function ${FN_MODERAR} security definer`,
      cita: /moderar_cadastro nao e security definer/,
    },
    {
      nome: "a guarda vira `security definer` (perderia o `current_user`)",
      conceder: () => `alter function ${FN_GUARDA} security definer`,
      desfazer: () => `alter function ${FN_GUARDA} security invoker`,
      cita: /guarda_moderacao_do_convite e security definer/,
    },
    {
      nome: "a função de moderação perde o `search_path` fixo",
      conceder: () => `alter function ${FN_MODERAR} reset search_path`,
      desfazer: () => `alter function ${FN_MODERAR} set search_path = pg_catalog`,
      cita: /moderar_cadastro nao tem search_path fixo/,
    },
    {
      nome: "o dono da função de moderação passa a ser `jnf_app`",
      conceder: () => `alter function ${FN_MODERAR} owner to jnf_app`,
      // Trocar o dono para `jnf_app` apaga a concessão de EXECUTE dele: devolve-se junto.
      desfazer: () =>
        `alter function ${FN_MODERAR} owner to ${nomeDoDono}; grant execute on function ${FN_MODERAR} to jnf_app`,
      cita: /papel jnf_app e dono da funcao.*moderar_cadastro/,
    },
    {
      nome: "o gatilho é desligado",
      conceder: () => `alter table ${CONVITE} disable trigger guarda_moderacao`,
      desfazer: () => `alter table ${CONVITE} enable trigger guarda_moderacao`,
      cita: /gatilho guarda_moderacao de admin\.convite esta desligado/,
    },
    {
      nome: "o padrão de `origem` deixa de ser `admin`",
      conceder: () => `alter table ${CONVITE} alter column origem set default 'aberto'`,
      desfazer: () => `alter table ${CONVITE} alter column origem set default 'admin'`,
      cita: /padrao da coluna origem/,
    },
    {
      nome: "o padrão de `moderacao` deixa de ser `aprovada`",
      conceder: () =>
        `alter table ${CONVITE} alter column moderacao set default 'aguardando_admin'`,
      desfazer: () => `alter table ${CONVITE} alter column moderacao set default 'aprovada'`,
      cita: /padrao da coluna moderacao/,
    },
  ];

  it("controle positivo: sem nada fora do previsto, o bloco sozinho passa", async () => {
    await expect(aplicar(blocoDeAutoverificacao(texto))).resolves.toBeUndefined();
  });

  it.each(CASOS)("falha alto (42501) quando $nome", async ({ conceder, desfazer, cita }) => {
    await administrador(conceder());
    try {
      const erro = await falha(blocoDeAutoverificacao(texto));
      expect(erro?.code).toBe("42501");
      expect(erro?.message ?? "").toMatch(cita);
    } finally {
      await administrador(desfazer());
    }
    await expect(aplicar(blocoDeAutoverificacao(texto))).resolves.toBeUndefined();
  });

  it("falha alto quando o gatilho some (em transação, desfeita)", async () => {
    await dono.query("begin");
    try {
      await dono.query(`drop trigger guarda_moderacao on ${CONVITE}`);
      const erro = await dono.query(blocoDeAutoverificacao(texto)).then(
        () => null,
        (e: { code?: string; message?: string }) => e,
      );
      expect(erro?.code).toBe("42501");
      expect(erro?.message ?? "").toMatch(/gatilho guarda_moderacao nao existe/);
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
