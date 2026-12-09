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

// Plano 06-28 (migração 0063; ABRE-01, ABRE-07; T-06-50 a T-06-52): idempotência e autoverificação do gatilho dos tetos.
// Banco descartável PRÓPRIO deste arquivo (fora do Neon). A autoverificação é o último `do $$` e roda sozinha: a migração inteira refaria os
// `revoke` e o gatilho antes de verificar e esconderia a sabotagem. As concessões (globais ao cluster) são desfeitas no `finally`.

const emNeon = () => inject("alvoBanco") === "neon";
const ARQUIVO = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
  "..",
  "db",
  "migrations",
  "0063_cadastro_aberto_limite.sql",
);
const FN = "admin.limite_do_cadastro_aberto()";
const CONVITE = "admin.convite";
const GATILHO = "limite_do_cadastro_aberto";
const FN2 = "admin.limite_da_fila_do_cadastro_aberto()";
const GATILHO2 = "limite_da_fila_do_cadastro_aberto";

function blocoDeAutoverificacao(texto: string): string {
  const i = texto.lastIndexOf("do $$");
  if (i < 0) throw new Error("a migração 0063 não tem o bloco de autoverificação");
  return texto.slice(i);
}

const FOTO = `
  select 'funcao' as tipo, p.oid::regprocedure::text as nome,
         pg_get_functiondef(p.oid) || '|' || p.proowner::regrole::text || '|' || coalesce(p.proacl::text, '') || '|'
           || coalesce(p.proconfig::text, '') || '|' || p.prosecdef::text as valor
    from pg_proc p where p.oid = to_regprocedure('${FN}')
  union all
  select 'funcao', p.oid::regprocedure::text,
         pg_get_functiondef(p.oid) || '|' || p.proowner::regrole::text || '|' || coalesce(p.proacl::text, '') || '|'
           || coalesce(p.proconfig::text, '') || '|' || p.prosecdef::text
    from pg_proc p where p.oid = to_regprocedure('${FN2}')
  union all
  select 'gatilho', t.tgname::text, pg_get_triggerdef(t.oid) || '|' || t.tgenabled::text
    from pg_trigger t where t.tgrelid = '${CONVITE}'::regclass and not t.tgisinternal
  union all
  select 'tabela', c.relname::text, coalesce(c.relacl::text, '')
    from pg_class c where c.oid = '${CONVITE}'::regclass
  order by 1, 2`;

describe.skipIf(emNeon())("migração 0063: idempotência e autoverificação", () => {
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

  const falha = (sql: string) =>
    aplicar(sql).then(
      () => null,
      (e: { code?: string; message?: string }) => e,
    );

  it("o bloco de autoverificação é o último `do $$`; sem esquema, extensão, tabela, coluna nem DML", () => {
    expect(blocoDeAutoverificacao(texto).trimEnd().endsWith("$$;")).toBe(true);
    const semComentario = texto
      .slice(0, texto.lastIndexOf("do $$"))
      .replace(/^\s*--.*$/gm, "")
      .replace(/^\s*(?:revoke|grant)\b[^;]*;/gim, "")
      .replace(/before insert on/gi, "before insert_on")
      .replace(/before update on/gi, "before update_on");
    expect(semComentario).not.toMatch(/create\s+schema/i);
    expect(semComentario).not.toMatch(/create\s+extension/i);
    expect(semComentario).not.toMatch(/create\s+table/i);
    expect(semComentario).not.toMatch(/alter\s+table/i);
    // A única escrita é a do gatilho; a função só lê (nenhum insert, update nem delete).
    expect(semComentario).not.toMatch(/\b(?:insert\s+into|update\s+\w|delete\s+from)/i);
  });

  it("aplicar duas vezes seguidas não muda nada (função, dono, privilégios e gatilho)", async () => {
    const antes = (await dono.query(FOTO)).rows;
    expect(antes.filter((l) => l.tipo === "funcao")).toHaveLength(2);
    expect(antes.filter((l) => l.tipo === "gatilho").map((l) => l.nome)).toContain(GATILHO2);
    expect(antes.filter((l) => l.tipo === "gatilho").map((l) => l.nome)).toContain(GATILHO);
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
      nome: "`jnf_app` ganha EXECUTE na função do gatilho",
      conceder: () => `grant execute on function ${FN} to jnf_app`,
      desfazer: () => `revoke all on function ${FN} from jnf_app`,
      cita: /papel jnf_app tem privilegio na funcao admin\.limite_do_cadastro_aberto/,
    },
    {
      nome: "`jnf_carga` ganha EXECUTE na função do gatilho",
      conceder: () => `grant execute on function ${FN} to jnf_carga`,
      desfazer: () => `revoke all on function ${FN} from jnf_carga`,
      cita: /papel jnf_carga tem privilegio na funcao/,
    },
    {
      nome: "o PUBLIC ganha EXECUTE na função do gatilho",
      conceder: () => `grant execute on function ${FN} to public`,
      desfazer: () => `revoke all on function ${FN} from public`,
      cita: /PUBLIC.*limite_do_cadastro_aberto/,
    },
    {
      nome: "a função vira `security definer` (perderia o `current_user`)",
      conceder: () => `alter function ${FN} security definer`,
      desfazer: () => `alter function ${FN} security invoker`,
      cita: /e security definer/,
    },
    {
      nome: "a função perde o `search_path` fixo",
      conceder: () => `alter function ${FN} reset search_path`,
      desfazer: () => `alter function ${FN} set search_path = pg_catalog`,
      cita: /nao tem search_path fixo/,
    },
    {
      nome: "o dono da função passa a ser `jnf_app`",
      conceder: () => `alter function ${FN} owner to jnf_app`,
      desfazer: () => `alter function ${FN} owner to ${nomeDoDono}`,
      cita: /papel jnf_app e dono da funcao/,
    },
    {
      nome: "`jnf_app` ganha EXECUTE na função do gatilho da fila (06-47.1)",
      conceder: () => `grant execute on function ${FN2} to jnf_app`,
      desfazer: () => `revoke all on function ${FN2} from jnf_app`,
      cita: /papel jnf_app tem privilegio na funcao admin\.limite_da_fila_do_cadastro_aberto/,
    },
    {
      nome: "o gatilho da fila é desligado (06-47.1)",
      conceder: () => `alter table ${CONVITE} disable trigger ${GATILHO2}`,
      desfazer: () => `alter table ${CONVITE} enable trigger ${GATILHO2}`,
      cita: /gatilho limite_da_fila_do_cadastro_aberto de admin\.convite esta desligado/,
    },
    {
      nome: "o gatilho é desligado",
      conceder: () => `alter table ${CONVITE} disable trigger ${GATILHO}`,
      desfazer: () => `alter table ${CONVITE} enable trigger ${GATILHO}`,
      cita: /gatilho limite_do_cadastro_aberto de admin\.convite esta desligado/,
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

  it("falha alto quando o gatilho some, perde a condição `origem = 'aberto'` ou muda de evento (em transação, desfeita)", async () => {
    const cenarios: Array<[string, RegExp]> = [
      [`drop trigger ${GATILHO} on ${CONVITE}`, /gatilho limite_do_cadastro_aberto nao existe/],
      [
        `drop trigger ${GATILHO} on ${CONVITE}; create trigger ${GATILHO} before insert on ${CONVITE} for each row execute function ${FN}`,
        /perdeu a condicao origem = aberto/,
      ],
      [
        `drop trigger ${GATILHO} on ${CONVITE}; create trigger ${GATILHO} before insert or update on ${CONVITE} for each row when (new.origem = 'aberto') execute function ${FN}`,
        /nao e before insert for each row/,
      ],
      [
        `drop trigger ${GATILHO} on ${CONVITE}; create trigger ${GATILHO} after insert on ${CONVITE} for each row when (new.origem = 'aberto') execute function ${FN}`,
        /nao e before insert for each row/,
      ],
      [
        `drop trigger ${GATILHO2} on ${CONVITE}`,
        /gatilho limite_da_fila_do_cadastro_aberto nao existe/,
      ],
      [
        `drop trigger ${GATILHO2} on ${CONVITE}; create trigger ${GATILHO2} before update on ${CONVITE} for each row execute function ${FN2}`,
        /perdeu a condicao de transicao para a fila/,
      ],
      [
        `drop trigger ${GATILHO2} on ${CONVITE}; create trigger ${GATILHO2} before insert or update on ${CONVITE} for each row when (new.moderacao = 'aguardando_admin' and new.origem = 'aberto') execute function ${FN2}`,
        /nao e before update for each row/,
      ],
    ];
    for (const [sabotagem, cita] of cenarios) {
      await dono.query("begin");
      try {
        await dono.query(sabotagem);
        const erro = await dono.query(blocoDeAutoverificacao(texto)).then(
          () => null,
          (e: { code?: string; message?: string }) => e,
        );
        expect(erro?.code).toBe("42501");
        expect(erro?.message ?? "").toMatch(cita);
      } finally {
        await dono.query("rollback");
      }
    }
  });

  it("depois das sabotagens desfeitas a foto é a mesma (nenhum resíduo)", async () => {
    const antes = (await dono.query(FOTO)).rows;
    await aplicar(texto);
    expect((await dono.query(FOTO)).rows).toEqual(antes);
  });
});
