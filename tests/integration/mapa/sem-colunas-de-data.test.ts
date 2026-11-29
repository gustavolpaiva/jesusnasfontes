import pg from "pg";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";

// MAPA-11, D-08: nenhuma tabela dos nós do Mapa guarda data, ano, duração ou ordem cronológica. O Theographic traz
// 14 campos com data em 5 tabelas (RESEARCH, "Theographic"); a ordem do Evento é a do TEXTO (`ordem`), nunca a do tempo.
// O teste varre o catálogo por NOME de coluna (lista fechada, normalizada, mais um padrão), com controle positivo.

const emNeon = () => inject("alvoBanco") === "neon";

/** As tabelas dos nós (as consultas do aplicativo leem estas) e o registro de carga. */
const TABELAS_DOS_NOS = [
  "mapa_pessoa",
  "mapa_lugar",
  "mapa_evento",
  "mapa_evento_versiculo",
  "mapa_tema",
  "mapa_pericope",
  "mapa_pericope_trecho",
  "mapa_carga_registro",
] as const;

// Nomes do Theographic que carregam tempo, comparados sem sublinhado e em minúsculas.
const PROIBIDAS = new Set([
  "startdate",
  "enddate",
  "startyear",
  "endyear",
  "birthyear",
  "deathyear",
  "minyear",
  "maxyear",
  "yearnum",
  "yearwritten",
  "duration",
  "lag",
  "lagtype",
  "sortkey",
  "rangeflag",
  "modified",
  "createdtime",
]);
const PADRAO_DE_DATA = /(^|_)(date|year|ano|dt)(_|$)/;

const normalizar = (coluna: string) => coluna.toLowerCase().replaceAll("_", "");

/** Colunas cujo nome indica data, ano, duração ou ordem cronológica. */
function colunasProibidas(colunas: readonly { tabela: string; coluna: string }[]): string[] {
  return colunas
    .filter(
      ({ coluna }) =>
        PROIBIDAS.has(normalizar(coluna)) || PADRAO_DE_DATA.test(coluna.toLowerCase()),
    )
    .map(({ tabela, coluna }) => `${tabela}.${coluna}`);
}

let admin: pg.Client;

beforeAll(async () => {
  if (emNeon()) return;
  admin = new pg.Client({ connectionString: inject("urlBancoExecucao") });
  await admin.connect();
});

afterAll(async () => {
  await admin?.end().catch(() => {});
});

describe("o detector de nomes proibidos (controle positivo)", () => {
  it("pega cada nome da lista fechada, em qualquer grafia, e o padrão de data", () => {
    const nomes = [
      "start_date",
      "EndDate",
      "startYear",
      "end_year",
      "birth_year",
      "death_year",
      "min_year",
      "maxYear",
      "year_num",
      "yearWritten",
      "duration",
      "lag",
      "lag_type",
      "sort_key",
      "range_flag",
      "modified",
      "created_time",
      "ano_nascimento",
      "data_dt",
      "dt_inicio",
      "ano",
    ];
    for (const coluna of nomes) {
      expect(colunasProibidas([{ tabela: "t", coluna }]), coluna).toEqual([`t.${coluna}`]);
    }
  });

  it("deixa passar o que não é tempo (a ordem do texto, o nome, a coordenada)", () => {
    const limpas = [
      "id",
      "nome_en",
      "nome_pt",
      "titulo_en",
      "ordem",
      "grupo",
      "latitude",
      "longitude",
      "inicio",
      "fim",
      "carregado_em",
      "geracao",
      "sha256_lock",
    ];
    expect(colunasProibidas(limpas.map((coluna) => ({ tabela: "t", coluna })))).toEqual([]);
  });
});

describe.skipIf(emNeon())("tabelas dos nós do Mapa: nenhuma coluna de data", () => {
  async function colunasDasTabelas(
    cliente: pg.Client,
    tabelas: readonly string[],
    esquema: string,
  ): Promise<{ tabela: string; coluna: string }[]> {
    const r = await cliente.query<{ tabela: string; coluna: string }>(
      `select table_name as tabela, column_name as coluna from information_schema.columns
        where table_schema = $1 and table_name = any($2::text[]) order by 1, ordinal_position`,
      [esquema, [...tabelas]],
    );
    return r.rows;
  }

  it("cada tabela dos nós existe e nenhuma de suas colunas tem nome de data, ano, duração ou ordem cronológica", async () => {
    const colunas = await colunasDasTabelas(admin, TABELAS_DOS_NOS, "acervo");
    // A varredura enxerga colunas de cada tabela (senão "nenhuma proibida" seria a varredura de um catálogo vazio).
    for (const tabela of TABELAS_DOS_NOS) {
      expect(
        colunas.filter((c) => c.tabela === tabela).length,
        `acervo.${tabela} existe e tem colunas`,
      ).toBeGreaterThan(0);
    }
    expect(colunasProibidas(colunas)).toEqual([]);
  });

  it("controle positivo: uma coluna birth_year numa tabela temporária seria pega pela mesma varredura", async () => {
    const sessao = new pg.Client({ connectionString: inject("urlBancoExecucao") });
    await sessao.connect();
    try {
      await sessao.query("create temp table mapa_controle (id text, birth_year integer)");
      const colunas = await colunasDasTabelas(sessao, ["mapa_controle"], "pg_temp");
      // A temporária mora num esquema `pg_temp_N`: a consulta por esquema acima não a vê, então lê pelo nome.
      const lidas =
        colunas.length > 0
          ? colunas
          : (
              await sessao.query<{ tabela: string; coluna: string }>(
                `select table_name as tabela, column_name as coluna from information_schema.columns
                  where table_name = 'mapa_controle' order by ordinal_position`,
              )
            ).rows;
      expect(lidas.map((c) => c.coluna)).toEqual(["id", "birth_year"]);
      expect(colunasProibidas(lidas)).toEqual(["mapa_controle.birth_year"]);
    } finally {
      await sessao.end().catch(() => {});
    }
  });
});
