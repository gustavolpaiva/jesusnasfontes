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
import { semearTexto } from "../../support/preparar-banco";

// Fase 03, plano 04 (D-19, MAPA-01): a busca do Mapa lê uma coluna gerada `tsv_mapa` sobre o texto da edição exibida (n4) dos quatro
// evangelhos, com índice GIN. As demais linhas (outros livros, outra edição) guardam o vetor vazio. O banco é um descartável só deste
// arquivo (a contagem exata não pode depender do que outros arquivos carregam no banco compartilhado). Local apenas.

const emNeon = () => inject("alvoBanco") === "neon";
const MIGRACAO = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
  "..",
  "db",
  "migrations",
  "0040_acervo_mapa_busca.sql",
);
// João (43) é evangelho; Atos (44) vem logo depois da faixa e prova o limite.
const JOAO = 43;
const ATOS = 44;
const JOAO_FIM = 43021025;

describe.skipIf(emNeon())("coluna gerada tsv_mapa (migração 0040)", () => {
  let banco: BancoDeExecucao | undefined;
  let env: Record<string, string>;
  let admin: pg.Client;
  let dono: pg.Client;

  beforeAll(async () => {
    const preparado = await criarBancoPreparado();
    banco = preparado.banco;
    env = preparado.env;
    admin = new pg.Client({ connectionString: banco.url });
    await admin.connect();
    dono = new pg.Client({ connectionString: urlDoPapel("migra", { agrupada: false }, env) });
    await dono.connect();
    await semearTexto({ livros: [JOAO, ATOS] }, env);
    // A outra edição (tr): uma linha de João com texto de verdade, para provar que só a edição exibida entra na coluna.
    await admin.query(
      `insert into acervo.texto (id, conjunto_id, edicao, nome)
       select 'blivre-tr', conjunto_id, 'tr', 'tr de teste' from acervo.texto where id = 'blivre-n4'`,
    );
    await admin.query(
      `insert into acervo.texto_versiculo (texto_id, versiculo_id, conteudo, conteudo_hash)
       select 'blivre-tr', versiculo_id, conteudo, conteudo_hash from acervo.texto_versiculo
        where texto_id = 'blivre-n4' and versiculo_id = 43003016`,
    );
  }, 180_000);

  afterAll(async () => {
    await dono?.end().catch(() => {});
    await admin?.end().catch(() => {});
    if (banco) await removerBancoDeExecucao(banco.nome);
  });

  const um = async (sql: string, params: unknown[] = []) =>
    (await admin.query(sql, params)).rows[0] as Record<string, unknown>;

  it("controle positivo: o texto de João e de Atos está no banco, em n4", async () => {
    const r = await um(
      `select count(*) filter (where versiculo_id / 1000000 = ${JOAO})::int as joao,
              count(*) filter (where versiculo_id / 1000000 = ${ATOS})::int as atos
         from acervo.texto_versiculo where texto_id = 'blivre-n4'`,
    );
    expect(r.joao).toBe(879);
    expect(r.atos).toBeGreaterThan(900);
  });

  it("o vetor não vazio existe só nos versículos dos evangelhos da edição exibida", async () => {
    const r = await um(
      `select count(*) filter (where tsv_mapa <> ''::tsvector)::int as com_vetor,
              count(*) filter (where texto_id = 'blivre-n4' and versiculo_id between 40001001 and ${JOAO_FIM})::int as nos_evangelhos,
              count(*) filter (where tsv_mapa <> ''::tsvector and not (texto_id = 'blivre-n4' and versiculo_id between 40001001 and ${JOAO_FIM}))::int as fora
         from acervo.texto_versiculo`,
    );
    expect(r.nos_evangelhos).toBe(879);
    expect(r.com_vetor).toBe(879);
    expect(r.fora).toBe(0);
    // Atos (n4) e João (tr) têm texto e vetor vazio.
    const vazios = await um(
      `select count(*)::int as n from acervo.texto_versiculo
        where tsv_mapa = ''::tsvector and (versiculo_id / 1000000 = ${ATOS} or texto_id = 'blivre-tr')`,
    );
    expect(vazios.n).toBeGreaterThan(900);
  });

  it("acha o versículo por palavra sem acento e em outra caixa (perdição → PERDICAO)", async () => {
    const r = await admin.query(
      `select versiculo_id from acervo.texto_versiculo
        where tsv_mapa @@ websearch_to_tsquery('public.pt_unaccent', $1)`,
      ["PERDICAO"],
    );
    expect(r.rows.map((l) => l.versiculo_id)).toEqual([43017012]);
    // Controle negativo: a mesma palavra na edição tr (que tem outro texto de João 3:16) não existe, e uma palavra de Atos não entra.
    const naoAchaDeAtos = await admin.query(
      `select count(*)::int as n from acervo.texto_versiculo
        where tsv_mapa @@ websearch_to_tsquery('public.pt_unaccent', 'Pentecostes')`,
    );
    expect(naoAchaDeAtos.rows[0]?.n).toBe(0);
  });

  it("com o seqscan desligado, o plano da busca usa o índice GIN", async () => {
    await admin.query("begin");
    try {
      await admin.query("set local enable_seqscan = off");
      const plano = await admin.query(
        `explain select versiculo_id from acervo.texto_versiculo
          where tsv_mapa @@ websearch_to_tsquery('public.pt_unaccent', 'perdicao') limit 20`,
      );
      const texto = plano.rows.map((l) => String(l["QUERY PLAN"])).join("\n");
      expect(texto).toMatch(/Index Scan|Bitmap Index Scan/);
      expect(texto).toMatch(/texto_versiculo_tsv_mapa_gin/);
    } finally {
      await admin.query("rollback");
    }
  });

  it("mudar o conteúdo de um versículo atualiza o vetor sozinho (e o de Atos segue vazio)", async () => {
    const antes = await um(
      "select tsv_mapa::text as v from acervo.texto_versiculo where texto_id = 'blivre-n4' and versiculo_id = 43003016",
    );
    await admin.query(
      `update acervo.texto_versiculo set conteudo = 'Quimerazul alegria' where texto_id = 'blivre-n4' and versiculo_id = 43003016`,
    );
    const depois = await um(
      "select tsv_mapa::text as v from acervo.texto_versiculo where texto_id = 'blivre-n4' and versiculo_id = 43003016",
    );
    expect(depois.v).not.toBe(antes.v);
    expect(depois.v).toMatch(/quimerazul/);
    const achou = await um(
      `select count(*)::int as n from acervo.texto_versiculo where tsv_mapa @@ websearch_to_tsquery('public.pt_unaccent', 'QUIMERAZUL')`,
    );
    expect(achou.n).toBe(1);
    // Um versículo de fora da faixa que muda de conteúdo continua com vetor vazio.
    await admin.query(
      `update acervo.texto_versiculo set conteudo = 'Quimerazul alegria' where texto_id = 'blivre-n4' and versiculo_id / 1000000 = ${ATOS} and versiculo_id = (select min(versiculo_id) from acervo.texto_versiculo where versiculo_id / 1000000 = ${ATOS})`,
    );
    const atos = await um(
      `select count(*)::int as n from acervo.texto_versiculo where versiculo_id / 1000000 = ${ATOS} and tsv_mapa <> ''::tsvector`,
    );
    expect(atos.n).toBe(0);
  });

  it("o aplicativo lê a coluna (a tabela já é dele) e a migração não mexe em privilégio", async () => {
    const app = new pg.Client({ connectionString: urlDoPapel("app", { agrupada: false }, env) });
    await app.connect();
    try {
      const r = await app.query(
        "select count(*)::int as n from acervo.texto_versiculo where tsv_mapa <> ''::tsvector",
      );
      expect(r.rows[0]?.n).toBe(879);
    } finally {
      await app.end();
    }
    const texto = readFileSync(MIGRACAO, "utf8").replace(/^--.*$/gm, "");
    expect(texto).not.toMatch(/\b(grant|revoke)\b/i);
    // O id da edição exibida vem de datasets.yaml (n4 → blivre-n4) e a faixa é a dos quatro evangelhos.
    expect(texto).toMatch(/texto_id = 'blivre-n4'/);
    expect(texto).toMatch(/versiculo_id between 40001001 and 43021025/);
  });

  it("aplicar a migração duas vezes não dá erro nem muda o vetor", async () => {
    const antes = await um(
      "select count(*) filter (where tsv_mapa <> ''::tsvector)::int as n, md5(string_agg(tsv_mapa::text, '|' order by texto_id, versiculo_id)) as h from acervo.texto_versiculo",
    );
    const texto = readFileSync(MIGRACAO, "utf8");
    for (let i = 0; i < 2; i++) {
      await dono.query("begin");
      try {
        await dono.query(texto);
        await dono.query("commit");
      } catch (erro) {
        await dono.query("rollback").catch(() => {});
        throw erro;
      }
    }
    const depois = await um(
      "select count(*) filter (where tsv_mapa <> ''::tsvector)::int as n, md5(string_agg(tsv_mapa::text, '|' order by texto_id, versiculo_id)) as h from acervo.texto_versiculo",
    );
    expect(depois).toEqual(antes);
    const indices = await um(
      "select count(*)::int as n from pg_indexes where schemaname = 'acervo' and indexname = 'texto_versiculo_tsv_mapa_gin'",
    );
    expect(indices.n).toBe(1);
  });
});
