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

// Migração 0064 (teto de envios por dia): idempotência e autoverificação. Banco descartável PRÓPRIO deste arquivo (fora do Neon). A autoverificação é o
// último `do $$` do arquivo e roda sozinha: a migração inteira refaria funções e gatilhos antes de verificar e esconderia a sabotagem. Nenhum valor
// de dado aparece em mensagem.

const emNeon = () => inject("alvoBanco") === "neon";
const ARQUIVO = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
  "..",
  "db",
  "migrations",
  "0064_limite_de_envios_por_dia.sql",
);

function blocoDeAutoverificacao(texto: string): string {
  const i = texto.lastIndexOf("do $$");
  if (i < 0) throw new Error("a migração 0064 não tem o bloco de autoverificação");
  return texto.slice(i);
}

const QUATRO =
  "array['privado.limite_de_propostas_por_dia()'::regprocedure, 'privado.limitar_propostas_por_dia()'::regprocedure, 'privado.limite_de_retornos_por_dia()'::regprocedure, 'privado.limitar_retornos_por_dia()'::regprocedure]::oid[]";

const FOTO = `
  select 'funcao' as tipo, p.oid::regprocedure::text as nome,
         pg_get_functiondef(p.oid) || '|' || p.proowner::regrole::text || '|' || coalesce(p.proacl::text, '') || '|'
           || p.prosecdef::text || '|' || p.provolatile::text || '|' || coalesce(p.proconfig::text, '') || '|'
           || coalesce(obj_description(p.oid, 'pg_proc'), '') as valor
    from pg_proc p
   where p.oid = any (${QUATRO})
  union all
  select 'gatilho', t.tgrelid::regclass::text || '.' || t.tgname::text, pg_get_triggerdef(t.oid) || '|' || t.tgenabled::text
    from pg_trigger t
   where t.tgname in ('limitar_propostas_por_dia', 'limitar_retornos_por_dia') and not t.tgisinternal
  order by 1, 2`;

describe.skipIf(emNeon())("migração 0064: idempotência e autoverificação", () => {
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

  it("o bloco de autoverificação é o último `do $$`; a migração não cria esquema nem extensão, marca os números como provisórios e usa as travas PRÓPRIAS", () => {
    expect(blocoDeAutoverificacao(texto).trimEnd().endsWith("$$;")).toBe(true);
    const semComentario = texto.replace(/^--.*$/gm, "");
    expect(semComentario).not.toMatch(/create\s+schema/i);
    expect(semComentario).not.toMatch(/create\s+extension/i);
    expect(texto).toMatch(/PROVISORIO/);
    expect(texto).toMatch(/NOVA migracao/);
    expect(semComentario).toMatch(/hashtext\('proposta_de_fonte_por_dia'\)/);
    expect(semComentario).toMatch(/hashtext\('retorno_por_dia'\)/);
    // Nunca as travas dos limites de pendentes (0057, 0060): constante própria por limite.
    expect(semComentario).not.toMatch(/hashtext\('proposta_de_fonte_limite'\)/);
    expect(semComentario).not.toMatch(/hashtext\('retorno_limite'\)/);
  });

  it("aplicar duas vezes seguidas não muda nada (funções, dono, privilégios, comentário, gatilhos)", async () => {
    const antes = (await dono.query(FOTO)).rows;
    expect(antes.filter((l) => l.tipo === "funcao")).toHaveLength(4);
    expect(antes.filter((l) => l.tipo === "gatilho")).toHaveLength(2);
    await aplicar(texto);
    await aplicar(texto);
    expect((await dono.query(FOTO)).rows).toEqual(antes);
  });

  it("não toca nos gatilhos de pendentes das migrações 0057 e 0060", async () => {
    const r = await dono.query<{ n: number }>(
      `select count(*)::int as n from pg_trigger t
        where t.tgname in ('limitar_propostas_pendentes', 'limitar_retornos_pendentes') and not t.tgisinternal`,
    );
    expect(r.rows[0]?.n).toBe(2);
  });

  const LIMITE_P = "privado.limite_de_propostas_por_dia()";
  const LIMITE_R = "privado.limite_de_retornos_por_dia()";
  const GATILHO_P = "privado.limitar_propostas_por_dia()";
  const GATILHO_R = "privado.limitar_retornos_por_dia()";
  const CRIAR_P = `create trigger limitar_propostas_por_dia before insert on privado.proposta_de_fonte
    for each row execute function ${GATILHO_P}`;
  const CRIAR_R = `create trigger limitar_retornos_por_dia before insert on privado.retorno
    for each row execute function ${GATILHO_R}`;

  const CASOS: ReadonlyArray<{ nome: string; sabotar: string; desfazer: string; cita: RegExp }> = [
    {
      nome: "o gatilho de Propostas é apagado",
      sabotar: "drop trigger limitar_propostas_por_dia on privado.proposta_de_fonte",
      desfazer: CRIAR_P,
      cita: /proposta_de_fonte.*sem o gatilho limitar_propostas_por_dia/,
    },
    {
      nome: "o gatilho de Retornos é apagado",
      sabotar: "drop trigger limitar_retornos_por_dia on privado.retorno",
      desfazer: CRIAR_R,
      cita: /privado\.retorno.*sem o gatilho limitar_retornos_por_dia/,
    },
    {
      nome: "o gatilho de Propostas é desabilitado",
      sabotar: "alter table privado.proposta_de_fonte disable trigger limitar_propostas_por_dia",
      desfazer: "alter table privado.proposta_de_fonte enable trigger limitar_propostas_por_dia",
      cita: /proposta_de_fonte.*desligado/,
    },
    {
      nome: "o gatilho de Retornos é desabilitado",
      sabotar: "alter table privado.retorno disable trigger limitar_retornos_por_dia",
      desfazer: "alter table privado.retorno enable trigger limitar_retornos_por_dia",
      cita: /privado\.retorno.*desligado/,
    },
    {
      nome: "o gatilho de Retornos passa a disparar também em update",
      sabotar: `drop trigger limitar_retornos_por_dia on privado.retorno;
        create trigger limitar_retornos_por_dia before insert or update on privado.retorno
          for each row execute function ${GATILHO_R}`,
      desfazer: `drop trigger limitar_retornos_por_dia on privado.retorno; ${CRIAR_R}`,
      cita: /privado\.retorno.*fora de before insert for each row/,
    },
    {
      nome: "o gatilho de Propostas aponta para a função do Retorno",
      sabotar: `drop trigger limitar_propostas_por_dia on privado.proposta_de_fonte;
        create trigger limitar_propostas_por_dia before insert on privado.proposta_de_fonte
          for each row execute function ${GATILHO_R}`,
      desfazer: `drop trigger limitar_propostas_por_dia on privado.proposta_de_fonte; ${CRIAR_P}`,
      cita: /proposta_de_fonte.*aponta para outra funcao/,
    },
    {
      nome: "a função do gatilho de Propostas vira security definer",
      sabotar: `alter function ${GATILHO_P} security definer`,
      desfazer: `alter function ${GATILHO_P} security invoker`,
      cita: /limitar_propostas_por_dia.*security definer/,
    },
    {
      nome: "o Assistente passa a executar a função do teto de Retornos",
      sabotar: `grant execute on function ${LIMITE_R} to jnf_assistente`,
      desfazer: `revoke execute on function ${LIMITE_R} from jnf_assistente`,
      cita: /limite_de_retornos_por_dia.*jnf_assistente/,
    },
    {
      nome: "a carga passa a executar a função do gatilho de Propostas",
      sabotar: `grant execute on function ${GATILHO_P} to jnf_carga`,
      desfazer: `revoke execute on function ${GATILHO_P} from jnf_carga`,
      cita: /limitar_propostas_por_dia.*jnf_carga/,
    },
    {
      nome: "o PUBLIC passa a executar a função do teto de Propostas",
      sabotar: `grant execute on function ${LIMITE_P} to public`,
      desfazer: `revoke execute on function ${LIMITE_P} from public`,
      cita: /limite_de_propostas_por_dia.*PUBLIC/,
    },
    {
      nome: "o aplicativo passa a executar a função do gatilho de Retornos",
      sabotar: `grant execute on function ${GATILHO_R} to jnf_app`,
      desfazer: `revoke execute on function ${GATILHO_R} from jnf_app`,
      cita: /limitar_retornos_por_dia.*jnf_app/,
    },
    {
      nome: "a função do teto de Propostas perde o search_path fixo",
      sabotar: `alter function ${LIMITE_P} reset search_path`,
      desfazer: `alter function ${LIMITE_P} set search_path = pg_catalog, pg_temp`,
      cita: /limite_de_propostas_por_dia.*search_path/,
    },
    {
      nome: "a função do teto de Retornos passa a devolver outro número",
      sabotar: `create or replace function ${LIMITE_R} returns integer language sql immutable
        set search_path = pg_catalog, pg_temp as $f$ select 11 $f$`,
      // Reaplica a migração inteira: ela refaz a função (idempotente), e é esse o caminho de volta.
      desfazer: "__reaplicar__",
      cita: /limite_de_retornos_por_dia.*nao devolve o limite previsto/,
    },
    {
      nome: "a função do teto de Propostas deixa de ser imutável",
      sabotar: `create or replace function ${LIMITE_P} returns integer language sql stable
        set search_path = pg_catalog, pg_temp as $f$ select 10 $f$`,
      desfazer: "__reaplicar__",
      cita: /limite_de_propostas_por_dia.*nao e imutavel/,
    },
  ];

  it("controle positivo: sem nada fora do previsto, o bloco sozinho passa", async () => {
    await expect(aplicar(blocoDeAutoverificacao(texto))).resolves.toBeUndefined();
  });

  it.each(CASOS)("falha alto (42501) quando $nome", async ({ sabotar, desfazer, cita }) => {
    await administrador(sabotar);
    try {
      const erro = await aplicar(blocoDeAutoverificacao(texto)).then(
        () => null,
        (e: { code?: string; message?: string }) => e,
      );
      expect(erro?.code).toBe("42501");
      expect(erro?.message ?? "").toMatch(cita);
    } finally {
      await administrador(desfazer === "__reaplicar__" ? texto : desfazer);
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
