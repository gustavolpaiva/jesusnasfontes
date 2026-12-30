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
import { matrizDoTema as matriz } from "../../support/temas/matriz";

// Fase 07, migração 0067: privilégios das cinco tabelas do Tema, papel por papel, e a idempotência das duas migrações.
// Banco descartável SÓ deste arquivo, fora do Neon.

const emNeon = () => inject("alvoBanco") === "neon";
const PASTA = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
  "..",
  "db",
  "migrations",
);
const M66 = "0066_acervo_ficha_localizador.sql";
const M67 = "0067_conteudo_tema.sql";
const PAPEIS = [
  ["app", "jnf_app"],
  ["carga", "jnf_carga"],
  ["assistente", "jnf_assistente"],
] as const;

let banco: BancoDeExecucao | undefined;
let envDoBanco: Awaited<ReturnType<typeof criarBancoPreparado>>["env"];
let admin: pg.Client;
let dono: pg.Client;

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

beforeAll(async () => {
  if (emNeon()) return;
  const preparado = await criarBancoPreparado();
  banco = preparado.banco;
  envDoBanco = preparado.env;
  admin = new pg.Client({ connectionString: banco.url });
  await admin.connect();
  dono = new pg.Client({
    connectionString: urlDoPapel("migra", { agrupada: false }, preparado.env),
  });
  await dono.connect();
}, 120_000);

afterAll(async () => {
  for (const c of [admin, dono]) await c?.end().catch(() => {});
  if (banco) await removerBancoDeExecucao(banco.nome);
});

describe.skipIf(emNeon())("matriz de privilégios do Tema", () => {
  it("a matriz cobre exatamente as cinco tabelas do Tema no esquema conteudo", async () => {
    const r = await admin.query(
      `select relname from pg_class where relnamespace = 'conteudo'::regnamespace and relkind in ('r','p')
         and relname in ('tema','tema_estudo','tema_termo','nota','nota_citacao') order by 1`,
    );
    expect(r.rows.map((l) => l.relname)).toEqual(matriz.map((e) => e.tabela).sort());
  });

  for (const e of matriz) {
    it(`conteudo.${e.tabela}: app só lê, carga tem DML sem truncate, assistente sem nada`, async () => {
      const nome = `conteudo.${e.tabela}`;
      const tem = async (papel: string, priv: string) =>
        (await admin.query("select has_table_privilege($1, $2, $3) as t", [papel, nome, priv]))
          .rows[0]?.t;
      for (const [chave, papel] of PAPEIS) {
        const nivel = e[chave];
        expect(await tem(papel, "select"), `${papel} select`).toBe(nivel !== "nenhum");
        for (const p of ["insert", "update", "delete"]) {
          expect(await tem(papel, p), `${papel} ${p}`).toBe(nivel === "dml");
        }
        for (const p of ["truncate", "references", "trigger"]) {
          expect(await tem(papel, p), `${papel} ${p}`).toBe(false);
        }
        const col = await admin.query(
          "select has_any_column_privilege($1, $2, 'select,insert,update,references') as t",
          [papel, nome],
        );
        expect(col.rows[0]?.t, `${papel} coluna`).toBe(nivel !== "nenhum");
      }
    });
  }

  it("jnf_assistente não tem uso do esquema conteudo; PUBLIC não tem nada nas cinco tabelas", async () => {
    const u = await admin.query(
      "select has_schema_privilege('jnf_assistente', 'conteudo', 'usage') as t",
    );
    expect(u.rows[0]?.t).toBe(false);
    const p = await admin.query(
      `select c.relname from pg_class c, aclexplode(coalesce(c.relacl, acldefault('r', c.relowner))) x
        where c.relnamespace = 'conteudo'::regnamespace and c.relname in ('tema','tema_estudo','tema_termo','nota','nota_citacao') and x.grantee = 0`,
    );
    expect(p.rows).toEqual([]);
  });

  it("na prática: jnf_app lê e é negado ao escrever; jnf_assistente é negado ao ler", async () => {
    const app = new pg.Client({
      connectionString: urlDoPapel("app", { agrupada: false }, envDoBanco),
    });
    const assistente = new pg.Client({
      connectionString: urlDoPapel("assistente", { agrupada: false }, envDoBanco),
    });
    await app.connect();
    await assistente.connect();
    try {
      expect(
        (await app.query("select count(*)::int as n from conteudo.nota")).rows[0]?.n,
      ).toBeGreaterThanOrEqual(0);
      await expect(app.query("delete from conteudo.nota")).rejects.toMatchObject({ code: "42501" });
      await expect(
        app.query("insert into conteudo.tema (id, nome, resumo, revisao) values ('x','x','x',1)"),
      ).rejects.toMatchObject({ code: "42501" });
      await expect(assistente.query("select 1 from conteudo.nota")).rejects.toMatchObject({
        code: "42501",
      });
    } finally {
      await app.end();
      await assistente.end();
    }
  });
});

describe.skipIf(emNeon())("migrações 0066 e 0067: idempotência e autoverificação", () => {
  const FOTO = `select c.relname, c.relacl::text as tabela from pg_class c
     where c.relnamespace = 'conteudo'::regnamespace and c.relname in ('tema','tema_estudo','tema_termo','nota','nota_citacao') order by 1`;

  it("aplicar as duas migrações de novo, duas vezes, não muda nada", async () => {
    const antes = (await dono.query(FOTO)).rows;
    expect(antes).toHaveLength(5);
    for (const f of [M66, M67, M66, M67]) await aplicar(readFileSync(path.join(PASTA, f), "utf8"));
    expect((await dono.query(FOTO)).rows).toEqual(antes);
  });

  it("a coluna localizador nasce 'pagina' e só aceita os cinco valores", async () => {
    const c = await admin.query(
      `select column_default, is_nullable from information_schema.columns
        where table_schema = 'acervo' and table_name = 'ficha' and column_name = 'localizador'`,
    );
    expect(c.rows[0]?.is_nullable).toBe("NO");
    expect(String(c.rows[0]?.column_default)).toContain("pagina");
    const k = await admin.query(
      "select pg_get_constraintdef(oid) as d from pg_constraint where conname = 'ficha_localizador_valido'",
    );
    for (const v of ["pagina", "verbete", "testemunho", "versiculo", "secao"])
      expect(String(k.rows[0]?.d)).toContain(v);
  });

  const autoverificacao = () => {
    const texto = readFileSync(path.join(PASTA, M67), "utf8");
    return texto.slice(texto.lastIndexOf("do $$"));
  };

  it("a autoverificação falha alto (42501) quando o Assistente ganha leitura, e passa ao desfazer", async () => {
    await dono.query("begin");
    try {
      await dono.query("grant select on conteudo.nota to jnf_assistente");
      await expect(dono.query(autoverificacao())).rejects.toMatchObject({ code: "42501" });
    } finally {
      await dono.query("rollback").catch(() => {});
    }
    await dono.query(autoverificacao());
  });

  it("a autoverificação falha quando o aplicativo ganha escrita", async () => {
    await dono.query("begin");
    try {
      await dono.query("grant insert on conteudo.tema to jnf_app");
      await expect(dono.query(autoverificacao())).rejects.toThrow(/tabela tema, papel jnf_app/);
    } finally {
      await dono.query("rollback").catch(() => {});
    }
  });
});
