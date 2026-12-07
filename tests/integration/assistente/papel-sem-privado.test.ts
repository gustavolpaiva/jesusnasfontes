import pg from "pg";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { urlDoPapel } from "../../../src/db/url";
import {
  type BancoDeExecucao,
  criarBancoPreparado,
  removerBancoDeExecucao,
} from "../../support/banco-local";
import {
  tabelasDoAssistenteNaMatriz,
  tabelasSemPrivilegioParaOPapel,
} from "../../support/tabelas-assistente-da-matriz";

// Plano 03-56 (D-30, T-03-81, T-03-82; ASST-08 é verificado na Fase 4): o papel `jnf_assistente` não alcança nada de pessoa nem do Mapa. Negação
// por papel, com a conexão de cada um: o Assistente leva 42501 em `privado`, `auth`, `admin` e `acervo.mapa_*`; o aplicativo e a carga levam 42501
// em toda tabela `assistente_*`; e cada papel só executa a função do interruptor que é sua. Todo teste de negação tem o seu controle positivo (a
// mesma conexão lê o que pode, para o 42501 não ser conexão quebrada). Banco descartável SÓ deste arquivo; fora do Neon (as tabelas novas só
// existem lá depois que o orquestrador aplicar as migrações da fase).

const emNeon = () => inject("alvoBanco") === "neon";
const ESQUEMAS_NEGADOS = ["privado", "auth", "admin"] as const;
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
      // A lista esperada vem da matriz declarativa (toda tabela nova do Assistente entra nela). Controle positivo: as sete da 0044 estão lá;
      // negativo: tabela do catálogo fora da matriz (ou da matriz fora do catálogo) reprova a igualdade.
      const esperadas = await tabelasDoAssistenteNaMatriz();
      expect(esperadas).toEqual(
        expect.arrayContaining(["assistente_configuracao", "assistente_recusa", "assistente_slot"]),
      );
      expect(noCatalogo).toEqual(esperadas);
      // O 42501 vale onde a matriz diz `nenhum` para o papel; onde ela dá privilégio (ex.: DML da carga em `assistente_vetor`), quem confere é o
      // harness de privilégios. Controle positivo: ao menos as sete da 0044 estão na lista negada.
      const negadas = await tabelasSemPrivilegioParaOPapel(papel);
      expect(negadas.length).toBeGreaterThanOrEqual(7);
      for (const tabela of negadas) {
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

  // Plano 04-16 (ASST-08): a garantia PERMANENTE de que o Assistente não alcança nada de pessoa. A varredura lê o catálogo (nunca uma lista
  // escrita à mão): tabela nova em `privado` com qualquer privilégio ao Assistente faz este teste FALHAR.
  const PRIVILEGIOS = ["select", "insert", "update", "delete", "truncate", "references", "trigger"];

  /** Tabelas de `privado` em que o papel tem algum privilégio (na tabela, em coluna ou por PUBLIC), ou que ele consegue ler de fato. */
  async function violacoesEmPrivado(papel: string, cliente: pg.Client): Promise<string[]> {
    const achadas: string[] = [];
    for (const tabela of await tabelasDe("privado")) {
      const q = `privado."${tabela}"`;
      const r = await admin.query<{ tabela: boolean; coluna: boolean }>(
        `select has_table_privilege($1, $2, $3) as tabela,
                has_any_column_privilege($1, $2, 'select,insert,update,references') as coluna`,
        [papel, q, PRIVILEGIOS.join(",")],
      );
      if (r.rows[0]?.tabela || r.rows[0]?.coluna) achadas.push(`${tabela}: privilégio`);
      for (const priv of PRIVILEGIOS) {
        const um = await admin.query<{ tem: boolean }>(
          "select has_table_privilege($1, $2, $3) as tem",
          [papel, q, priv],
        );
        if (um.rows[0]?.tem) achadas.push(`${tabela}: ${priv}`);
      }
      // O `select` de verdade, com a conexão do papel: ou leva 42501, ou é violação.
      const codigo = await falha(() => cliente.query(`select 1 from ${q} limit 1`));
      if (codigo !== "42501") achadas.push(`${tabela}: select devolveu ${codigo ?? "sucesso"}`);
    }
    return achadas;
  }

  it("ASST-08: nenhuma tabela de `privado` (varrida do catálogo, as Anotações e as do Assistente incluídas) dá privilégio ao Assistente ou à carga, e o `select` real leva 42501", async () => {
    const privadas = await tabelasDe("privado");
    // O catálogo enxerga as tabelas de sempre e as duas novas: sem isto, "nenhuma violação" não provaria nada.
    expect(privadas).toEqual(
      expect.arrayContaining([
        "anotacao",
        "consentimento",
        "assistente_pergunta",
        "assistente_consentimento",
      ]),
    );
    expect(await violacoesEmPrivado("jnf_assistente", assistente)).toEqual([]);
    expect(await violacoesEmPrivado("jnf_carga", carga)).toEqual([]);
    // Controle positivo do detector: o aplicativo TEM privilégio nelas e a mesma varredura o acusa.
    const doApp = await violacoesEmPrivado("jnf_app", app);
    expect(doApp.some((v) => v.startsWith("assistente_pergunta: select"))).toBe(true);
  });

  it("ASST-08: a varredura FALHA quando uma tabela nova de `privado` aparece com privilégio ao Assistente (a guarda permanente)", async () => {
    await admin.query(`create table privado.zz_guarda (estudante_id uuid not null)`);
    try {
      await admin.query("grant select on privado.zz_guarda to jnf_assistente");
      expect(await violacoesEmPrivado("jnf_assistente", assistente)).toContain("zz_guarda: select");
      await admin.query("revoke all on privado.zz_guarda from jnf_assistente");
      // Só o privilégio em COLUNA também é achado.
      await admin.query("grant select (estudante_id) on privado.zz_guarda to jnf_assistente");
      expect(await violacoesEmPrivado("jnf_assistente", assistente)).toContain(
        "zz_guarda: privilégio",
      );
      await admin.query("revoke all on privado.zz_guarda from jnf_assistente");
      expect(await violacoesEmPrivado("jnf_assistente", assistente)).toEqual([]);
    } finally {
      await admin.query("drop table if exists privado.zz_guarda");
    }
  });

  it("ASST-08: o Assistente também leva 42501 em `conteudo`, sem uso do esquema, e em `privado` nas duas tabelas novas e nas Anotações; controle positivo no acervo", async () => {
    const uso = await admin.query<{ tem: boolean }>(
      "select has_schema_privilege('jnf_assistente', 'conteudo', 'usage') as tem",
    );
    expect(uso.rows[0]?.tem).toBe(false);
    const conteudo = await tabelasDe("conteudo");
    expect(conteudo.length, "tabelas de conteudo no catálogo").toBeGreaterThanOrEqual(1);
    for (const tabela of conteudo) {
      expect(
        await falha(() => assistente.query(`select 1 from conteudo."${tabela}" limit 1`)),
        `conteudo.${tabela}`,
      ).toBe("42501");
    }
    for (const tabela of [
      "anotacao",
      "assistente_pergunta",
      "assistente_consentimento",
      "consentimento",
    ]) {
      expect(
        await falha(() => assistente.query(`select 1 from privado."${tabela}" limit 1`)),
        `privado.${tabela}`,
      ).toBe("42501");
    }
    // Controle positivo: a MESMA conexão lê a configuração do Assistente (uma linha).
    const config = await assistente.query("select 1 from acervo.assistente_configuracao");
    expect(config.rowCount).toBe(1);
  });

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
    // O livro só guarda uso de conta que existe (migração 0053): a conta é criada pelo dono do banco e o Assistente grava para ela.
    const conta = "00000000-0000-4000-8000-0000000000dd";
    await admin.query(
      `insert into auth."user" (id, email, role) values ($1, 'papel-livro@convite.example', 'estudante') on conflict do nothing`,
      [conta],
    );
    await expect(
      assistente.query(
        `insert into acervo.assistente_uso_estudante_dia (estudante_id, dia, usado) values ($1, '2026-01-01', 1)`,
        [conta],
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
