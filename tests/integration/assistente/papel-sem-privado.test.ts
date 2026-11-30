import pg from "pg";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { urlDoPapel } from "../../../src/db/url";
import {
  type BancoDeExecucao,
  criarBancoPreparado,
  removerBancoDeExecucao,
} from "../../support/banco-local";

// Plano 03-56 (D-30, T-03-81, T-03-82; ASST-08 é verificado na Fase 4): o papel `jnf_assistente` não alcança nada de pessoa nem do Mapa. Negação
// por papel, com a conexão de cada um: o Assistente leva 42501 em `privado`, `auth`, `admin` e `acervo.mapa_*`; o aplicativo e a carga levam 42501
// em toda tabela `assistente_*`; e cada papel só executa a função do interruptor que é sua. Todo teste de negação tem o seu controle positivo (a
// mesma conexão lê o que pode, para o 42501 não ser conexão quebrada). Banco descartável SÓ deste arquivo; fora do Neon (as tabelas novas só
// existem lá depois que o orquestrador aplicar as migrações da fase).

const emNeon = () => inject("alvoBanco") === "neon";
const ESQUEMAS_NEGADOS = ["privado", "auth", "admin"] as const;
const TABELAS_DO_CONTROLE = [
  "assistente_configuracao",
  "assistente_provedor",
  "assistente_provedor_estado",
  "assistente_uso_janela",
  "assistente_uso_estudante_dia",
  "assistente_slot",
  "assistente_recusa",
] as const;
const ID_FICTICIO = "00000000-0000-4000-8000-0000000000cc";

const codigoDe = (erro: unknown) => (erro as { code?: string }).code;
const falha = (fn: () => Promise<unknown>) => fn().then(() => undefined, codigoDe);

describe.skipIf(emNeon())("o papel do Assistente não alcança o que não é dele (D-30)", () => {
  let banco: BancoDeExecucao | undefined;
  let admin: pg.Client;
  let app: pg.Client;
  let carga: pg.Client;
  let assistente: pg.Client;

  const conectar = async (papel: "app" | "carga" | "assistente", env: Record<string, string>) => {
    const c = new pg.Client({ connectionString: urlDoPapel(papel, { agrupada: false }, env) });
    await c.connect();
    return c;
  };

  /** Nomes das tabelas de um esquema, lidos do catálogo pelo superusuário (nunca uma lista escrita à mão). */
  async function tabelasDe(esquema: string, prefixo?: string): Promise<string[]> {
    const r = await admin.query<{ nome: string }>(
      `select c.relname as nome from pg_class c
        where c.relnamespace = $1::regnamespace and c.relkind in ('r', 'p')
          and ($2::text is null or c.relname like $2 || '%') order by 1`,
      [esquema, prefixo ?? null],
    );
    return r.rows.map((l) => l.nome);
  }

  beforeAll(async () => {
    const preparado = await criarBancoPreparado();
    banco = preparado.banco;
    admin = new pg.Client({ connectionString: banco.url });
    await admin.connect();
    app = await conectar("app", preparado.env);
    carga = await conectar("carga", preparado.env);
    assistente = await conectar("assistente", preparado.env);
  }, 120_000);

  afterAll(async () => {
    for (const c of [admin, app, carga, assistente]) await c?.end().catch(() => {});
    if (banco) await removerBancoDeExecucao(banco.nome);
  });

  it("controle positivo: o Assistente conecta e lê o que a matriz lhe dá", async () => {
    const versiculos = await assistente.query("select 1 from acervo.versiculo limit 1");
    expect(versiculos.rowCount).toBeGreaterThanOrEqual(0);
    for (const tabela of ["assistente_configuracao", "assistente_provedor"]) {
      const r = await assistente.query(`select 1 from acervo.${tabela}`);
      expect(r.rowCount, tabela).toBe(1);
    }
  });

  it.each(ESQUEMAS_NEGADOS)(
    "o Assistente não tem uso do esquema %s e leva 42501 nas tabelas dele",
    async (esquema) => {
      const uso = await admin.query<{ tem: boolean }>(
        "select has_schema_privilege('jnf_assistente', $1, 'usage') as tem",
        [esquema],
      );
      expect(uso.rows[0]?.tem).toBe(false);
      const tabelas = await tabelasDe(esquema);
      // O catálogo enxerga tabelas desse esquema: sem isso, "nenhuma falhou" não provaria nada.
      expect(tabelas.length, `tabelas de ${esquema} no catálogo`).toBeGreaterThanOrEqual(1);
      for (const tabela of tabelas.slice(0, 3)) {
        expect(
          await falha(() => assistente.query(`select 1 from ${esquema}."${tabela}" limit 1`)),
          `${esquema}.${tabela}`,
        ).toBe("42501");
      }
    },
  );

  it("o Assistente leva 42501 em toda tabela acervo.mapa_*", async () => {
    const tabelas = await tabelasDe("acervo", "mapa\\_");
    expect(tabelas.length, "tabelas do Mapa no catálogo").toBeGreaterThanOrEqual(8);
    for (const tabela of tabelas) {
      expect(
        await falha(() => assistente.query(`select 1 from acervo."${tabela}" limit 1`)),
        `acervo.${tabela}`,
      ).toBe("42501");
    }
  });

  it("o Assistente não cria objeto no acervo nem em outro esquema", async () => {
    const r = await admin.query<{ esquema: string; tem: boolean }>(
      `select e as esquema, has_schema_privilege('jnf_assistente', e, 'create') as tem
         from unnest(array['acervo', 'conteudo', 'privado', 'admin', 'auth', 'public']) as e`,
    );
    expect(r.rows.filter((l) => l.tem)).toEqual([]);
  });

  it.each(["app", "carga"] as const)(
    "o papel %s leva 42501 em toda tabela assistente_*",
    async (papel) => {
      const c = papel === "app" ? app : carga;
      // Controle positivo: a mesma conexão lê uma tabela do acervo que a matriz lhe dá.
      await expect(c.query("select 1 from acervo.versiculo limit 1")).resolves.toBeDefined();
      const noCatalogo = await tabelasDe("acervo", "assistente\\_");
      expect(noCatalogo).toEqual([...TABELAS_DO_CONTROLE].sort());
      for (const tabela of noCatalogo) {
        // Uma coluna que existe: o analisador recusa coluna inexistente (42703) ANTES da checagem de permissão (42501).
        const primeira = (
          await admin.query<{ nome: string }>(
            `select attname as nome from pg_attribute
            where attrelid = $1::regclass and attnum > 0 and not attisdropped order by attnum limit 1`,
            [`acervo.${tabela}`],
          )
        ).rows[0]?.nome;
        expect(primeira, `primeira coluna de ${tabela}`).toBeDefined();
        const sql = {
          select: `select 1 from acervo.${tabela} limit 1`,
          insert: `insert into acervo.${tabela} default values`,
          update: `update acervo.${tabela} set "${primeira}" = "${primeira}" where false`,
          delete: `delete from acervo.${tabela} where false`,
          truncate: `truncate acervo.${tabela}`,
        };
        for (const [comando, texto] of Object.entries(sql)) {
          expect(await falha(() => c.query(texto)), `${papel}: ${comando} em ${tabela}`).toBe(
            "42501",
          );
        }
      }
    },
  );

  it("o Assistente lê e escreve o livro de uso, mas não apaga, não esvazia e não toca a configuração", async () => {
    await expect(
      assistente.query(
        `insert into acervo.assistente_uso_janela (provedor, dimensao, janela, inicio, usado)
         values ('cloudflare-workers-ai', 'pedidos', 'minuto', '2026-01-01 00:00:00+00', 1)`,
      ),
    ).resolves.toBeDefined();
    await expect(
      assistente.query(
        `update acervo.assistente_uso_janela set usado = usado + 1 where provedor = 'cloudflare-workers-ai'`,
      ),
    ).resolves.toBeDefined();
    await expect(
      assistente.query(
        `insert into acervo.assistente_uso_estudante_dia (estudante_id, dia, usado) values ($1, '2026-01-01', 1)`,
        [ID_FICTICIO],
      ),
    ).resolves.toBeDefined();
    expect(await falha(() => assistente.query("delete from acervo.assistente_uso_janela"))).toBe(
      "42501",
    );
    expect(await falha(() => assistente.query("truncate acervo.assistente_uso_janela"))).toBe(
      "42501",
    );
    for (const sql of [
      "update acervo.assistente_configuracao set ligado = true",
      "insert into acervo.assistente_configuracao (id, ligado) values (false, true)",
      "delete from acervo.assistente_configuracao",
      "update acervo.assistente_provedor set ativo = true",
      "delete from acervo.assistente_provedor",
    ]) {
      expect(await falha(() => assistente.query(sql)), sql).toBe("42501");
    }
    // O que o Assistente tentou não mudou nada na configuração.
    const config = await admin.query("select ligado from acervo.assistente_configuracao");
    expect(config.rows[0]?.ligado).toBe(false);
  });

  it("cada papel executa só a função do interruptor que é sua", async () => {
    const definir = `select acervo.assistente_definir_interruptor('${ID_FICTICIO}'::uuid, true)`;
    const desligar = "select acervo.assistente_desligar()";
    // Quem tem a função: o aplicativo (definir) e a carga (desligar). Todos os outros levam 42501 ANTES de qualquer efeito.
    expect(await falha(() => assistente.query(definir)), "assistente: definir").toBe("42501");
    expect(await falha(() => assistente.query(desligar)), "assistente: desligar").toBe("42501");
    expect(await falha(() => carga.query(definir)), "carga: definir").toBe("42501");
    expect(await falha(() => app.query(desligar)), "app: desligar").toBe("42501");
    // Controle positivo: a carga executa `assistente_desligar` (sem sessão) e a execução chega à função. O do aplicativo, que exige sessão de
    // Admin com segundo fator, está em cota-esquema.test.ts.
    await expect(carga.query(desligar)).resolves.toBeDefined();
    const config = await admin.query("select ligado from acervo.assistente_configuracao");
    expect(config.rows[0]?.ligado).toBe(false);
  });
});
