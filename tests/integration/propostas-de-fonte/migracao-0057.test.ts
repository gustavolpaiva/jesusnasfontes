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

// Plano 05-08b (migração 0057; PROP-01; AD5-08; T-05-90): idempotência e autoverificação da migração do limite de Propostas pendentes.
// Banco descartável PRÓPRIO deste arquivo (fora do Neon). A autoverificação é o último `do $$` do arquivo e roda sozinha: a migração inteira
// refaria a função e o gatilho antes de verificar. Nenhum valor de dado aparece em mensagem. O 5 é PROVISÓRIO do dono: mudá-lo exige nova migração.

const emNeon = () => inject("alvoBanco") === "neon";
const ARQUIVO = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
  "..",
  "db",
  "migrations",
  "0057_proposta_de_fonte_limite.sql",
);

function blocoDeAutoverificacao(texto: string): string {
  const i = texto.lastIndexOf("do $$");
  if (i < 0) throw new Error("a migração 0057 não tem o bloco de autoverificação");
  return texto.slice(i);
}

const DUAS =
  "array['privado.limite_de_propostas_pendentes()'::regprocedure, 'privado.limitar_propostas_pendentes()'::regprocedure]::oid[]";

const FOTO = `
  select 'funcao' as tipo, p.oid::regprocedure::text as nome,
         pg_get_functiondef(p.oid) || '|' || p.proowner::regrole::text || '|' || coalesce(p.proacl::text, '') || '|'
           || p.prosecdef::text || '|' || p.provolatile::text || '|' || coalesce(p.proconfig::text, '') || '|'
           || coalesce(obj_description(p.oid, 'pg_proc'), '') as valor
    from pg_proc p
   where p.oid = any (${DUAS})
  union all
  select 'gatilho', t.tgname::text, pg_get_triggerdef(t.oid) || '|' || t.tgenabled::text
    from pg_trigger t
   where t.tgrelid = 'privado.proposta_de_fonte'::regclass and not t.tgisinternal
  order by 1, 2`;

describe.skipIf(emNeon())("migração 0057: idempotência e autoverificação", () => {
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
    // O teto diário (migração 0064) tem teste e autoverificação próprios: aqui o gatilho dele sai do banco DESTE arquivo, que mede a 0057 sozinha
    // (a contagem de gatilhos da autoverificação e o `reaplicar` da migração não conhecem o da 0064).
    await dono.query(
      "drop trigger if exists limitar_propostas_por_dia on privado.proposta_de_fonte",
    );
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

  it("o bloco de autoverificação é o último `do $$` do arquivo; a migração não cria esquema nem extensão e o número é marcado como provisório", () => {
    expect(blocoDeAutoverificacao(texto).trimEnd().endsWith("$$;")).toBe(true);
    const semComentario = texto.replace(/^--.*$/gm, "");
    expect(semComentario).not.toMatch(/create\s+schema/i);
    expect(semComentario).not.toMatch(/create\s+extension/i);
    expect(texto).toMatch(/PROVISORIO \(item do dono 2\)/);
    expect(texto).toMatch(/NOVA migracao/);
  });

  it("aplicar duas vezes seguidas não muda nada (funções, dono, privilégios, comentário, gatilho)", async () => {
    const antes = (await dono.query(FOTO)).rows;
    expect(antes.filter((l) => l.tipo === "funcao")).toHaveLength(2);
    expect(antes.filter((l) => l.tipo === "gatilho")).toHaveLength(1);
    await aplicar(texto);
    await aplicar(texto);
    expect((await dono.query(FOTO)).rows).toEqual(antes);
  });

  const LIMITE = "privado.limite_de_propostas_pendentes()";
  const GATILHO = "privado.limitar_propostas_pendentes()";
  const CRIAR_GATILHO = `create trigger limitar_propostas_pendentes before insert on privado.proposta_de_fonte
    for each row execute function ${GATILHO}`;

  const CASOS: ReadonlyArray<{ nome: string; sabotar: string; desfazer: string; cita: RegExp }> = [
    {
      nome: "o gatilho é apagado",
      sabotar: "drop trigger limitar_propostas_pendentes on privado.proposta_de_fonte",
      desfazer: CRIAR_GATILHO,
      cita: /proposta_de_fonte.*gatilho a mais ou a menos/,
    },
    {
      nome: "o gatilho é desabilitado",
      sabotar: "alter table privado.proposta_de_fonte disable trigger limitar_propostas_pendentes",
      desfazer: "alter table privado.proposta_de_fonte enable trigger limitar_propostas_pendentes",
      cita: /proposta_de_fonte.*desligado/,
    },
    {
      nome: "o gatilho passa a disparar também em update",
      sabotar: `drop trigger limitar_propostas_pendentes on privado.proposta_de_fonte;
        create trigger limitar_propostas_pendentes before insert or update on privado.proposta_de_fonte
          for each row execute function ${GATILHO}`,
      desfazer: `drop trigger limitar_propostas_pendentes on privado.proposta_de_fonte; ${CRIAR_GATILHO}`,
      cita: /proposta_de_fonte.*fora de before insert for each row/,
    },
    {
      nome: "a função do gatilho vira security definer",
      sabotar: `alter function ${GATILHO} security definer`,
      desfazer: `alter function ${GATILHO} security invoker`,
      cita: /limitar_propostas_pendentes.*security definer/,
    },
    {
      nome: "o Assistente passa a executar a função do limite",
      sabotar: `grant execute on function ${LIMITE} to jnf_assistente`,
      desfazer: `revoke execute on function ${LIMITE} from jnf_assistente`,
      cita: /limite_de_propostas_pendentes.*jnf_assistente/,
    },
    {
      nome: "a carga passa a executar a função do gatilho",
      sabotar: `grant execute on function ${GATILHO} to jnf_carga`,
      desfazer: `revoke execute on function ${GATILHO} from jnf_carga`,
      cita: /limitar_propostas_pendentes.*jnf_carga/,
    },
    {
      nome: "o PUBLIC passa a executar a função do limite",
      sabotar: `grant execute on function ${LIMITE} to public`,
      desfazer: `revoke execute on function ${LIMITE} from public`,
      cita: /limite_de_propostas_pendentes.*PUBLIC/,
    },
    {
      nome: "o aplicativo passa a executar a função do gatilho",
      sabotar: `grant execute on function ${GATILHO} to jnf_app`,
      desfazer: `revoke execute on function ${GATILHO} from jnf_app`,
      cita: /limitar_propostas_pendentes.*jnf_app/,
    },
    {
      nome: "a função do limite perde o search_path fixo",
      sabotar: `alter function ${LIMITE} reset search_path`,
      desfazer: `alter function ${LIMITE} set search_path = pg_catalog, pg_temp`,
      cita: /limite_de_propostas_pendentes.*search_path/,
    },
    {
      nome: "a função do limite passa a devolver outro número",
      sabotar: `create or replace function ${LIMITE} returns integer language sql immutable
        set search_path = pg_catalog, pg_temp as $f$ select 6 $f$`,
      // Reaplica a migração inteira: ela refaz a função (idempotente), e é esse o caminho de volta.
      desfazer: "__reaplicar__",
      cita: /limite_de_propostas_pendentes.*nao devolve o limite previsto/,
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
