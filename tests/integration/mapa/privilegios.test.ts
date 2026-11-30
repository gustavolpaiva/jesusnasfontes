import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { obterPool } from "@/db/cliente";
import { urlDoPapel } from "../../../src/db/url";
import {
  type BancoDeExecucao,
  criarBancoPreparado,
  removerBancoDeExecucao,
} from "../../support/banco-local";
import type { EntradaDaMatriz, Nivel } from "../../support/matriz-privilegios/tipos";
import { aplicarEnvDeTeste } from "../../support/preparar-banco";

// Fase 03 (D-33, D-35): matriz de privilégios das tabelas `acervo.mapa_*`, papel por papel. O harness lê TODO arquivo
// `tests/support/matriz-privilegios/*.ts` (cada plano de migração acrescenta o seu, sem editar o dos outros) e compara
// com o catálogo do banco de teste. Só cria objeto num banco descartável; fora do Neon.

const emNeon = () => inject("alvoBanco") === "neon";
const PASTA_MATRIZ = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
  "support",
  "matriz-privilegios",
);
const PASTA_MIGRACOES = path.join(PASTA_MATRIZ, "..", "..", "..", "db", "migrations");
const MIGRACAO_NOS = "0039_acervo_mapa_nos.sql";

const PAPEIS = [
  ["app", "jnf_app"],
  ["carga", "jnf_carga"],
  ["assistente", "jnf_assistente"],
] as const;

type Consulta = (sql: string, params?: unknown[]) => Promise<{ rows: Record<string, unknown>[] }>;

/** Arquivos da matriz (um por plano), sem o arquivo de tipos. */
function arquivosDaMatriz(): string[] {
  return readdirSync(PASTA_MATRIZ)
    .filter((nome) => nome.endsWith(".ts") && nome !== "tipos.ts")
    .sort();
}

async function lerMatriz(): Promise<{ arquivo: string; entradas: EntradaDaMatriz[] }[]> {
  const lidos: { arquivo: string; entradas: EntradaDaMatriz[] }[] = [];
  for (const arquivo of arquivosDaMatriz()) {
    const modulo = (await import(
      `../../support/matriz-privilegios/${arquivo.replace(/\.ts$/, "")}.ts`
    )) as { default?: EntradaDaMatriz[] };
    if (!Array.isArray(modulo.default)) {
      throw new Error(`matriz-privilegios/${arquivo} precisa exportar default: EntradaDaMatriz[]`);
    }
    lidos.push({ arquivo, entradas: modulo.default });
  }
  return lidos;
}

const PRIVILEGIOS_DA_TABELA = [
  "select",
  "insert",
  "update",
  "delete",
  "truncate",
  "references",
  "trigger",
  // Só existe do PostgreSQL 17 em diante (LOCK TABLE, VACUUM, ANALYZE, REINDEX): entra na comparação quando o servidor o conhece.
  "maintain",
] as const;
type PrivilegioDaTabela = (typeof PRIVILEGIOS_DA_TABELA)[number];

const SEM_OUTROS = { truncate: false, references: false, trigger: false, maintain: false } as const;
const ESPERADO: Record<Exclude<Nivel, "colunas">, Record<PrivilegioDaTabela, boolean>> = {
  nenhum: { select: false, insert: false, update: false, delete: false, ...SEM_OUTROS },
  leitura: { select: true, insert: false, update: false, delete: false, ...SEM_OUTROS },
  escrita: { select: true, insert: true, update: true, delete: false, ...SEM_OUTROS },
  dml: { select: true, insert: true, update: true, delete: true, ...SEM_OUTROS },
};

/** Compara o catálogo com a entrada da matriz. Devolve uma frase por divergência (lista vazia = confere). */
async function compararEntrada(consultar: Consulta, e: EntradaDaMatriz): Promise<string[]> {
  const nome = `acervo.${e.tabela}`;
  const existe = await consultar("select to_regclass($1) is not null as existe", [nome]);
  if (existe.rows[0]?.existe !== true) return [`${nome}: a tabela não existe`];
  const colunas = (
    await consultar(
      `select a.attname as nome from pg_attribute a
        where a.attrelid = $1::regclass and a.attnum > 0 and not a.attisdropped order by a.attnum`,
      [nome],
    )
  ).rows.map((l) => String(l.nome));
  const versao = Number(
    (await consultar("select current_setting('server_version_num') as v")).rows[0]?.v,
  );
  const privilegios = PRIVILEGIOS_DA_TABELA.filter((p) => p !== "maintain" || versao >= 170000);
  const diffs: string[] = [];
  for (const [chave, papel] of PAPEIS) {
    const nivel = e[chave];
    const tabela = nivel === "colunas" ? ESPERADO.nenhum : ESPERADO[nivel];
    for (const priv of privilegios) {
      const r = await consultar("select has_table_privilege($1, $2, $3) as tem", [
        papel,
        nome,
        priv,
      ]);
      if (r.rows[0]?.tem !== tabela[priv]) {
        diffs.push(`${papel} em ${nome}: ${priv} deveria ser ${tabela[priv]} (nível ${nivel})`);
      }
    }
    // Nenhum papel escreve em coluna solta nem guarda `references` em coluna: o nível não prevê.
    // REFERENCES por coluna nunca vale, nem para a carga com DML (o `any` combinado abaixo o esconderia atrás do insert/update).
    const referencia = await consultar(
      "select has_any_column_privilege($1, $2, 'references') as tem",
      [papel, nome],
    );
    if (referencia.rows[0]?.tem !== false) {
      diffs.push(`${papel} em ${nome}: references em coluna deveria ser false`);
    }
    const extra = await consultar(
      "select has_any_column_privilege($1, $2, 'insert,update,references') as tem",
      [papel, nome],
    );
    if (extra.rows[0]?.tem !== (nivel === "dml" || nivel === "escrita")) {
      diffs.push(
        `${papel} em ${nome}: privilégio de escrita ou referência em coluna fora do nível ${nivel}`,
      );
    }
    const lerColuna = async (coluna: string) =>
      (
        await consultar("select has_column_privilege($1, $2, $3, 'select') as tem", [
          papel,
          nome,
          coluna,
        ])
      ).rows[0]?.tem === true;
    if (nivel === "colunas") {
      if (chave !== "app" || !e.colunasDoApp) {
        diffs.push(`${nome}: o nível "colunas" só vale para o app e exige colunasDoApp`);
        continue;
      }
      const declaradas = [...e.colunasDoApp.lidas, ...e.colunasDoApp.negadas].sort();
      if (JSON.stringify(declaradas) !== JSON.stringify([...colunas].sort())) {
        diffs.push(
          `${nome}: a matriz não classifica exatamente as colunas da tabela (${colunas.join(", ")})`,
        );
      }
      for (const c of e.colunasDoApp.lidas) {
        if (!(await lerColuna(c))) diffs.push(`${papel} em ${nome}.${c}: select deveria ser true`);
      }
      for (const c of e.colunasDoApp.negadas) {
        if (await lerColuna(c)) diffs.push(`${papel} em ${nome}.${c}: select deveria ser false`);
      }
    } else {
      for (const c of colunas) {
        if ((await lerColuna(c)) !== tabela.select) {
          diffs.push(`${papel} em ${nome}.${c}: select deveria ser ${tabela.select}`);
        }
      }
    }
  }
  return diffs;
}

let banco: BancoDeExecucao | undefined;
let admin: pg.Client;
// A comparação com o catálogo só lê: local, pelo superusuário do banco descartável; no Neon dev, pelo pool do aplicativo
// (`has_table_privilege` de outro papel é consulta de catálogo, qualquer papel a faz). Assim tabela `mapa_*` sem entrada na matriz
// também reprova no Neon. Os testes que CONCEDEM privilégio ficam só no banco local.
const consultarNoAdmin: Consulta = (sql, params) =>
  emNeon() ? obterPool().query(sql, params) : admin.query(sql, params);

beforeAll(async () => {
  if (emNeon()) {
    aplicarEnvDeTeste();
    return;
  }
  admin = new pg.Client({ connectionString: inject("urlBancoExecucao") });
  await admin.connect();
});

afterAll(async () => {
  await admin?.end().catch(() => {});
  if (emNeon()) await obterPool().end();
});

describe("matriz de privilégios do Mapa: o harness", () => {
  it("lê todo arquivo de tests/support/matriz-privilegios e lista as entradas", async () => {
    const lidos = await lerMatriz();
    expect(lidos.map((l) => l.arquivo)).toContain("nos.ts");
    const tabelas = lidos.flatMap((l) => l.entradas.map((e) => e.tabela));
    // Nenhum plano redeclara a tabela de outro; ficam no esquema `acervo`, com prefixo do Mapa ou do controle de custo do Assistente
    // (plano 03-56: `assistente_*`, sem esquema novo, D-33).
    expect(new Set(tabelas).size).toBe(tabelas.length);
    for (const t of tabelas) expect(t, t).toMatch(/^(mapa|assistente)_[a-z_]+$/);
    expect(tabelas.length).toBeGreaterThanOrEqual(8);
    console.info(
      `matriz de privilégios: ${tabelas.length} tabela(s) em ${lidos.map((l) => l.arquivo).join(", ")}`,
    );
  });

  it("toda tabela acervo.mapa_* e acervo.assistente_* do catálogo está na matriz (tabela nova sem entrada reprova)", async () => {
    const noCatalogo = (
      await consultarNoAdmin(
        `select c.relname as nome from pg_class c
          where c.relnamespace = 'acervo'::regnamespace and c.relkind in ('r', 'p')
            and (c.relname like 'mapa\\_%' or c.relname like 'assistente\\_%') order by 1`,
      )
    ).rows.map((l) => String(l.nome));
    const naMatriz = (await lerMatriz()).flatMap((l) => l.entradas.map((e) => e.tabela));
    expect(noCatalogo.length, "o catálogo enxerga tabelas do Mapa").toBeGreaterThan(0);
    expect(
      noCatalogo.filter((t) => !naMatriz.includes(t)),
      "tabela do Mapa sem entrada em tests/support/matriz-privilegios",
    ).toEqual([]);
    expect(naMatriz.filter((t) => !noCatalogo.includes(t))).toEqual([]);
  });

  it("controle positivo: uma matriz que afirma o privilégio certo confere, e uma que afirma o errado é reprovada", async () => {
    // acervo.versiculo é público: app e assistente leem, a carga escreve (bootstrap).
    const certa: EntradaDaMatriz = {
      tabela: "versiculo",
      app: "leitura",
      carga: "dml",
      assistente: "leitura",
    };
    expect(await compararEntrada(consultarNoAdmin, certa)).toEqual([]);
    const errada = await compararEntrada(consultarNoAdmin, { ...certa, assistente: "nenhum" });
    expect(errada.length).toBeGreaterThan(0);
    expect(errada.join("\n")).toMatch(
      /jnf_assistente em acervo\.versiculo: select deveria ser false/,
    );
    const emColunas = await compararEntrada(consultarNoAdmin, { ...certa, app: "colunas" });
    expect(emColunas.length).toBeGreaterThan(0);
  });
});

// Lido na coleta (o it.each precisa dos nomes antes de rodar): só lê arquivos do repositório, não toca o banco.
const entradasDaMatriz = (await lerMatriz()).flatMap((l) =>
  l.entradas.map((e) => [e.tabela, e] as const),
);

describe("matriz de privilégios do Mapa: o que cada tabela concede", () => {
  it.each(entradasDaMatriz)(
    "%s concede exatamente o que a matriz diz",
    async (_tabela, entrada) => {
      expect(await compararEntrada(consultarNoAdmin, entrada)).toEqual([]);
    },
  );
});

// ───────────── a autoverificação da migração 0039 e a idempotência ─────────────

/** O bloco `do $$ … $$;` final da migração (a autoverificação), para rodá-lo sozinho. */
function blocoDeAutoverificacao(texto: string): string {
  const i = texto.lastIndexOf("do $$");
  if (i < 0) throw new Error("a migração 0039 não tem o bloco de autoverificação");
  return texto.slice(i);
}

/** Estado de privilégio de todas as tabelas mapa_* (tabela e coluna), para provar que reaplicar não muda nada. */
const FOTO_DOS_PRIVILEGIOS = `
  select c.relname, c.relacl::text as tabela,
         (select string_agg(a.attname || '=' || coalesce(a.attacl::text, ''), ';' order by a.attnum)
            from pg_attribute a where a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped) as colunas
    from pg_class c
   where c.relnamespace = 'acervo'::regnamespace and c.relname like 'mapa\\_%' and c.relkind in ('r', 'p')
   order by 1`;

describe.skipIf(emNeon())("migração 0039: idempotência e autoverificação", () => {
  let dono: pg.Client;
  let ambiente: Record<string, string>;
  let texto: string;

  beforeAll(async () => {
    if (emNeon()) return;
    const preparado = await criarBancoPreparado();
    banco = preparado.banco;
    ambiente = preparado.env;
    dono = new pg.Client({ connectionString: urlDoPapel("migra", { agrupada: false }, ambiente) });
    await dono.connect();
    texto = readFileSync(path.join(PASTA_MIGRACOES, MIGRACAO_NOS), "utf8");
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

  it("aplicar duas vezes seguidas não muda nada (nem tabelas, nem privilégios)", async () => {
    const antes = (await dono.query(FOTO_DOS_PRIVILEGIOS)).rows;
    expect(antes.length).toBeGreaterThanOrEqual(8);
    await aplicar(texto);
    await aplicar(texto);
    expect((await dono.query(FOTO_DOS_PRIVILEGIOS)).rows).toEqual(antes);
  });

  const administrador = async (sql: string) => {
    const c = new pg.Client({ connectionString: banco?.url });
    await c.connect();
    try {
      await c.query(sql);
    } finally {
      await c.end();
    }
  };

  // Cada caso concede o que não pode, prova que a autoverificação falha alto com 42501 dizendo tabela e papel (nunca valor),
  // e desfaz. O bloco roda sozinho porque a migração inteira revogaria o grant antes de verificar.
  const CASOS: ReadonlyArray<{
    nome: string;
    conceder: string;
    desfazer: string;
    cita: RegExp;
    // Papel é global ao cluster: a concessão vive numa transação que nunca confirma (o bloco a vê, nenhum outro arquivo de teste).
    papel?: true;
  }> = [
    {
      nome: "o Assistente lê uma tabela dos nós",
      conceder: "grant select on acervo.mapa_pessoa to jnf_assistente",
      desfazer: "revoke all on acervo.mapa_pessoa from jnf_assistente",
      cita: /mapa_pessoa.*jnf_assistente|jnf_assistente.*mapa_pessoa/,
    },
    {
      nome: "o Assistente lê uma coluna só",
      conceder: "grant select (titulo_en) on acervo.mapa_evento to jnf_assistente",
      desfazer: "revoke all (titulo_en) on acervo.mapa_evento from jnf_assistente",
      cita: /mapa_evento.*jnf_assistente|jnf_assistente.*mapa_evento/,
    },
    {
      nome: "o aplicativo lê a tabela inteira do Lugar (latitude e longitude vêm junto)",
      conceder: "grant select on acervo.mapa_lugar to jnf_app",
      desfazer:
        "revoke select on acervo.mapa_lugar from jnf_app; grant select (id, nome_en, nome_pt, tem_forma_consagrada) on acervo.mapa_lugar to jnf_app",
      cita: /mapa_lugar.*jnf_app|jnf_app.*mapa_lugar/,
    },
    {
      nome: "o aplicativo lê a longitude por coluna",
      conceder: "grant select (longitude) on acervo.mapa_lugar to jnf_app",
      desfazer: "revoke select (longitude) on acervo.mapa_lugar from jnf_app",
      cita: /mapa_lugar.*jnf_app|jnf_app.*mapa_lugar/,
    },
    {
      nome: "o aplicativo lê o registro de carga",
      conceder: "grant select on acervo.mapa_carga_registro to jnf_app",
      desfazer: "revoke all on acervo.mapa_carga_registro from jnf_app",
      cita: /mapa_carga_registro.*jnf_app|jnf_app.*mapa_carga_registro/,
    },
    {
      nome: "o aplicativo escreve numa tabela dos nós",
      conceder: "grant insert on acervo.mapa_tema to jnf_app",
      desfazer: "revoke insert on acervo.mapa_tema from jnf_app",
      cita: /mapa_tema.*jnf_app|jnf_app.*mapa_tema/,
    },
    {
      nome: "o público (PUBLIC) lê uma tabela, e o revoke por papel não o alcança",
      conceder: "grant select on acervo.mapa_pericope to public",
      desfazer: "revoke all on acervo.mapa_pericope from public",
      cita: /mapa_pericope.*jnf_assistente|jnf_assistente.*mapa_pericope/,
    },
    {
      nome: "o público (PUBLIC) recebe MAINTAIN (bloquear a tabela com LOCK TABLE), que o revoke por papel não alcança",
      conceder: "grant maintain on acervo.mapa_pessoa to public",
      desfazer: "revoke maintain on acervo.mapa_pessoa from public",
      cita: /mapa_pessoa.*jnf_assistente|jnf_assistente.*mapa_pessoa/,
    },
    {
      nome: "a carga recebe TRUNCATE (apagaria a tabela inteira)",
      conceder: "grant truncate on acervo.mapa_pessoa to jnf_carga",
      desfazer: "revoke truncate on acervo.mapa_pessoa from jnf_carga",
      cita: /mapa_pessoa.*jnf_carga|jnf_carga.*mapa_pessoa/,
    },
    {
      nome: "a carga perde o delete (a matriz exige o DML inteiro)",
      conceder: "revoke delete on acervo.mapa_tema from jnf_carga",
      desfazer: "grant delete on acervo.mapa_tema to jnf_carga",
      cita: /mapa_tema.*jnf_carga|jnf_carga.*mapa_tema/,
    },
    {
      nome: "o Assistente pode assumir o papel da carga (SET ROLE), mesmo sem herdar privilégio",
      conceder: "grant jnf_carga to jnf_assistente with inherit false, set true",
      papel: true,
      desfazer: "revoke jnf_carga from jnf_assistente",
      cita: /jnf_assistente.*jnf_carga/,
    },
    {
      nome: "o aplicativo assume um papel predefinido que lê todos os dados (pg_read_all_data)",
      conceder: "grant pg_read_all_data to jnf_app with inherit false, set true",
      papel: true,
      desfazer: "revoke pg_read_all_data from jnf_app",
      cita: /jnf_app.*pg_read_all_data/,
    },
    {
      nome: "a carga recebe REFERENCES numa coluna só",
      conceder: "grant references (id) on acervo.mapa_pessoa to jnf_carga",
      desfazer: "revoke references (id) on acervo.mapa_pessoa from jnf_carga",
      cita: /mapa_pessoa.*jnf_carga|jnf_carga.*mapa_pessoa/,
    },
    {
      nome: "o aplicativo é membro do papel de migração",
      conceder: "grant jnf_migra to jnf_app with inherit false, set false",
      papel: true,
      desfazer: "revoke jnf_migra from jnf_app",
      cita: /jnf_app.*jnf_migra/,
    },
  ];

  it("controle positivo: sem nada fora da matriz, o bloco sozinho passa", async () => {
    await expect(aplicar(blocoDeAutoverificacao(texto))).resolves.toBeUndefined();
  });

  it.each(CASOS)("falha alto (42501) quando $nome", async ({ conceder, desfazer, cita, papel }) => {
    if (papel) {
      // Concessão de papel por conexão confirmada apareceria, por alguns milissegundos, para os bancos de outros arquivos que
      // migram em paralelo (a autoverificação recusa membro de papel). Aqui nunca confirma.
      const c = new pg.Client({ connectionString: banco?.url });
      await c.connect();
      let erro: { code?: string; message?: string } | null = null;
      try {
        await c.query("begin");
        await c.query(conceder);
        erro = await c.query(blocoDeAutoverificacao(texto)).then(
          () => null,
          (e: { code?: string; message?: string }) => e,
        );
      } finally {
        await c.query("rollback").catch(() => {});
        await c.end();
      }
      expect(erro?.code).toBe("42501");
      expect(erro?.message ?? "").toMatch(cita);
      await expect(aplicar(blocoDeAutoverificacao(texto))).resolves.toBeUndefined();
      return;
    }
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
    // E depois de desfeito o bloco volta a passar (a falha era mesmo do grant).
    await expect(aplicar(blocoDeAutoverificacao(texto))).resolves.toBeUndefined();
  });

  it("o harness também pega REFERENCES por coluna da carga (que o insert/update escondia)", async () => {
    const consultar: Consulta = (sql, params) => dono.query(sql, params);
    const pessoa = entradasDaMatriz.find(([t]) => t === "mapa_pessoa")?.[1];
    expect(pessoa).toBeDefined();
    if (!pessoa) return;
    expect(await compararEntrada(consultar, pessoa)).toEqual([]);
    await administrador("grant references (id) on acervo.mapa_pessoa to jnf_carga");
    try {
      const diffs = await compararEntrada(consultar, pessoa);
      expect(diffs.join("\n")).toMatch(/jnf_carga em acervo\.mapa_pessoa: references em coluna/);
    } finally {
      await administrador("revoke references (id) on acervo.mapa_pessoa from jnf_carga");
    }
    expect(await compararEntrada(consultar, pessoa)).toEqual([]);
  });

  it("uma tabela mapa_* nova sem revoke (esquecida por um plano futuro) reprova a migração inteira", async () => {
    await dono.query("create table acervo.mapa_intruso (id integer primary key)");
    try {
      const erro = await aplicar(texto).then(
        () => null,
        (e: { code?: string; message?: string }) => e,
      );
      expect(erro?.code).toBe("42501");
      expect(erro?.message ?? "").toMatch(/mapa_intruso/);
    } finally {
      await dono.query("drop table if exists acervo.mapa_intruso");
    }
    await expect(aplicar(texto)).resolves.toBeUndefined();
  });
});
