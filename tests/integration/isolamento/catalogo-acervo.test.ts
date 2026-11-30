import pg from "pg";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { obterPool } from "@/db/cliente";
import {
  type BancoDeExecucao,
  criarBancoPreparado,
  removerBancoDeExecucao,
} from "../../support/banco-local";
import { aplicarEnvDeTeste } from "../../support/preparar-banco";

// Varredura do catálogo do esquema `acervo`, sem lista fixa de tabelas existentes: toda tabela precisa
// estar CLASSIFICADA aqui como pública ou protegida. Tabela nova sem classificação faz o teste falhar,
// dizendo o nome. Só leitura do catálogo (roda também no Neon dev). O plano 19 acrescenta as tabelas dele às
// listas (aprovação de Afirmação, proposta de grau); as funções de evidência do plano 05 têm o teste próprio abaixo.

// Conteúdo público de referência: qualquer um dos papéis lê, sem política de linha.
const PUBLICAS = [
  "ambiente",
  "conjunto_dados",
  "livro",
  "versiculo",
  "texto",
  "texto_versiculo",
  "correspondencia_versificacao",
  "afirmacao",
] as const;

// Conteúdo que depende de estado (publicada, verificada, sessão de Admin): RLS ligada e política.
const PROTEGIDAS = [
  "fonte",
  "fonte_secao",
  "fonte_paragrafo",
  "ficha",
  "ficha_item",
  "conferencia_item",
  "verificacao_ficha",
  // Plano 19 (migração 0028): a Citação só é visível quando a aprovação vale; a aprovação e a proposta de grau
  // têm RLS própria.
  "citacao",
  "aprovacao_afirmacao",
  "proposta_grau",
  // Plano 02-28 (migração 0037): a marca "publicada como revisada por IA" da ficha e do Grau; política só do aplicativo.
  "publicacao_ia_ficha",
  "publicacao_ia_afirmacao",
] as const;

// As marcas de IA NÃO são evidência de verificação humana, mas têm a mesma regra de escrita: ninguém da aplicação escreve.
const MARCAS_DE_IA = ["publicacao_ia_ficha", "publicacao_ia_afirmacao"] as const;

// As únicas funções que gravam a marca de IA (migração 0037): só o papel de carga executa, nunca o aplicativo nem o Assistente.
const FUNCOES_DA_MARCA_DE_IA = [
  "acervo.publicar_ficha_revisada_por_ia(uuid, text, integer)",
  "acervo.publicar_grau_revisado_por_ia(text, text, text, text, integer)",
  "acervo.retirar_publicacao_ia_ficha(text)",
  // 0038: só diz sim ou não (a carga não lê a evidência); mesma regra de execução.
  "acervo.ficha_verificada_por_humano(text)",
] as const;

// Evidência: ninguém da aplicação escreve; só as funções do banco (plano 05; a aprovação do Grau, plano 19).
const EVIDENCIAS = ["conferencia_item", "verificacao_ficha", "aprovacao_afirmacao"] as const;
const PAPEIS = ["jnf_carga", "jnf_app", "jnf_assistente"] as const;

// As únicas funções que gravam evidência (plano 05, migração 0020; versões "uma vez" do painel, migração 0026).
const FUNCOES_DE_EVIDENCIA = [
  "acervo.conferir_item(uuid, text, text)",
  "acervo.verificar_ficha(uuid, uuid, text)",
  "acervo.conferir_item_uma_vez(uuid, text, text)",
  "acervo.verificar_ficha_uma_vez(uuid, uuid, text)",
] as const;

// A única porta que grava a aprovação do Grau de certeza e da Citação (plano 19, migração 0028): só o aplicativo executa.
const FUNCOES_DE_APROVACAO = ["acervo.aprovar_afirmacao(uuid, text, text, text, text)"] as const;

// As quatro funções de escrita do painel de Fontes (plano 17, migração 0022): só o aplicativo executa.
const FUNCOES_DO_PAINEL = [
  "acervo.salvar_fonte(uuid, jsonb)",
  "acervo.salvar_secao_painel(uuid, text, jsonb)",
  "acervo.salvar_resumo_secao(uuid, text, text, text[], integer)",
  "acervo.reverter_fonte(uuid, text, text[])",
] as const;

type Consulta = (sql: string, params?: unknown[]) => Promise<{ rows: Record<string, unknown>[] }>;

/** Nomes das tabelas do esquema `acervo`, lidos do catálogo. */
async function tabelasDoAcervo(consultar: Consulta): Promise<string[]> {
  const r = await consultar(
    `select c.relname as nome from pg_class c
      where c.relnamespace = 'acervo'::regnamespace and c.relkind in ('r', 'p') order by 1`,
  );
  return r.rows.map((l) => String(l.nome));
}

/** O que está no catálogo e não está em nenhuma das duas listas. */
function semClassificacao(nomes: readonly string[]): string[] {
  const conhecidas = new Set<string>([...PUBLICAS, ...PROTEGIDAS]);
  // Fase 03 (plano 03-02): as tabelas `mapa_*` são classificadas pela matriz de privilégios por papel
  // (tests/support/matriz-privilegios/*.ts), e tests/integration/mapa/privilegios.test.ts reprova toda `mapa_*` sem entrada lá.
  // Plano 03-56: as `assistente_*` (livro de uso e de cota do Assistente) entram na mesma matriz, sem política de linha: o isolamento é por concessão.
  return nomes.filter(
    (nome) => !conhecidas.has(nome) && !nome.startsWith("mapa_") && !nome.startsWith("assistente_"),
  );
}

function mensagemDeClassificacao(faltam: readonly string[]): string {
  return `tabela do esquema acervo sem classificação: ${faltam.join(", ")}. Classifique-a em PUBLICAS ou PROTEGIDAS (tests/integration/isolamento/catalogo-acervo.test.ts); a protegida precisa de RLS e política.`;
}

beforeAll(() => aplicarEnvDeTeste());
afterAll(async () => {
  await obterPool().end();
});

const consultarNoPool: Consulta = (sql, params) => obterPool().query(sql, params);

describe("catálogo: toda tabela do Acervo está classificada", () => {
  it("cada tabela de acervo é pública ou protegida, e as listas não guardam nome que já não existe", async () => {
    const nomes = await tabelasDoAcervo(consultarNoPool);
    // Controle positivo: o catálogo enxerga tabelas de cada classe, e as de evidência.
    expect(nomes).toEqual(expect.arrayContaining(["fonte", "verificacao_ficha", "versiculo"]));
    const faltam = semClassificacao(nomes);
    expect(faltam, mensagemDeClassificacao(faltam)).toEqual([]);
    for (const nome of [...PUBLICAS, ...PROTEGIDAS]) expect(nomes, nome).toContain(nome);
    // Uma tabela não é as duas coisas ao mesmo tempo.
    expect(PROTEGIDAS.filter((p) => (PUBLICAS as readonly string[]).includes(p))).toEqual([]);
  });

  it("toda protegida tem RLS ligada e ao menos uma política que cite jnf_app ou jnf_assistente", async () => {
    const r = await consultarNoPool(
      `select c.relname as tabela, c.relrowsecurity as ativa,
              exists (select 1 from pg_policy p
                       where p.polrelid = c.oid
                         and p.polroles && array['jnf_app'::regrole::oid, 'jnf_assistente'::regrole::oid])
                as politica_de_leitura,
              pg_get_userbyid(c.relowner) as dono
         from pg_class c
        where c.relnamespace = 'acervo'::regnamespace and c.relkind in ('r', 'p')`,
    );
    const porNome = new Map(r.rows.map((l) => [String(l.tabela), l]));
    for (const nome of PROTEGIDAS) {
      const linha = porNome.get(nome);
      expect(linha, `${nome}: existe no catálogo`).toBeDefined();
      expect(linha?.ativa, `${nome}: relrowsecurity`).toBe(true);
      expect(linha?.politica_de_leitura, `${nome}: política para jnf_app/jnf_assistente`).toBe(
        true,
      );
      expect(linha?.dono, `${nome}: dono`).toBe("jnf_migra");
    }
    // Controle negativo do instrumento: uma tabela pública não tem RLS (a consulta distingue).
    expect(porNome.get("versiculo")?.ativa).toBe(false);
  });

  it("jnf_carga tem política própria nas tabelas de conteúdo protegidas (sem ela a carga não leria o que gravou)", async () => {
    const r = await consultarNoPool(
      `select c.relname as tabela
         from pg_class c
        where c.relnamespace = 'acervo'::regnamespace and c.relkind in ('r', 'p')
          and exists (select 1 from pg_policy p
                       where p.polrelid = c.oid and p.polroles && array['jnf_carga'::regrole::oid])`,
    );
    const comPolitica = r.rows.map((l) => String(l.tabela)).sort();
    expect(comPolitica).toEqual(
      [
        "fonte",
        "fonte_secao",
        "fonte_paragrafo",
        "ficha",
        "ficha_item",
        "citacao",
        "proposta_grau",
        // Só LEITURA (0029): a carga precisa ver a aprovação para recusar texto e id de Afirmação aprovada.
        "aprovacao_afirmacao",
        // Só LEITURA (0037): a carga lê a marca para não levar o conteúdo para trás; escreve só pela função.
        "publicacao_ia_ficha",
        "publicacao_ia_afirmacao",
        // Plano 03-05 (0042): a carga escreve e lê TODA Ligação do Mapa (inclusive a oculta e a removida, para reencontrar a chave natural).
        "mapa_ligacao",
      ].sort(),
    );
  });

  it("as tabelas de evidência não têm insert, update, delete nem truncate para nenhum papel da aplicação", async () => {
    const todas = await consultarNoPool(
      `select t.nome as tabela, p.papel,
              has_table_privilege(p.papel, 'acervo.' || t.nome, 'insert') as i,
              has_table_privilege(p.papel, 'acervo.' || t.nome, 'update') as u,
              has_table_privilege(p.papel, 'acervo.' || t.nome, 'delete') as d,
              has_table_privilege(p.papel, 'acervo.' || t.nome, 'truncate') as t,
              has_table_privilege(p.papel, 'acervo.' || t.nome, 'select') as s
         from unnest($1::text[]) as t(nome), unnest($2::text[]) as p(papel)`,
      [[...EVIDENCIAS, "fonte"], [...PAPEIS]],
    );
    for (const l of todas.rows) {
      const onde = `${l.papel} em ${l.tabela}`;
      if (l.tabela === "fonte") continue;
      expect(l.i, `${onde}: insert`).toBe(false);
      expect(l.u, `${onde}: update`).toBe(false);
      expect(l.d, `${onde}: delete`).toBe(false);
      expect(l.t, `${onde}: truncate`).toBe(false);
    }
    // Controles positivos: a mesma consulta vê privilégio onde ele existe.
    const carga = todas.rows.find((l) => l.tabela === "fonte" && l.papel === "jnf_carga");
    expect(carga?.i, "jnf_carga insere em fonte").toBe(true);
    const app = todas.rows.find((l) => l.tabela === "verificacao_ficha" && l.papel === "jnf_app");
    expect(app?.s, "jnf_app lê verificacao_ficha").toBe(true);
    // E o registro de quem agiu, no esquema admin, também não tem escrita para ninguém da aplicação.
    const registro = await consultarNoPool(
      `select p as papel,
              has_table_privilege(p, 'admin.registro_verificacao', 'insert') as i,
              has_table_privilege(p, 'admin.registro_verificacao', 'update') as u,
              has_table_privilege(p, 'admin.registro_verificacao', 'delete') as d
         from unnest($1::text[]) as p`,
      [[...PAPEIS]],
    );
    for (const l of registro.rows) {
      expect([l.i, l.u, l.d], `${l.papel} em admin.registro_verificacao`).toEqual([
        false,
        false,
        false,
      ]);
    }
  });

  it("as funções que gravam evidência existem com execute só para jnf_app (nunca carga, assistente nem o público) e o registro interno tem RLS", async () => {
    for (const assinatura of [...FUNCOES_DE_EVIDENCIA, ...FUNCOES_DE_APROVACAO]) {
      const r = await consultarNoPool(
        `select p as papel, has_function_privilege(p, $1::regprocedure, 'execute') as pode
           from unnest($2::text[]) as p`,
        [assinatura, [...PAPEIS]],
      );
      expect(Object.fromEntries(r.rows.map((l) => [String(l.papel), l.pode])), assinatura).toEqual({
        jnf_carga: false,
        jnf_app: true,
        jnf_assistente: false,
      });
      const publico = await consultarNoPool(
        `select exists (
           select 1 from pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
            where p.oid = $1::regprocedure and a.grantee = 0 and a.privilege_type = 'EXECUTE') as pode`,
        [assinatura],
      );
      expect(publico.rows[0]?.pode, `${assinatura}: público`).toBe(false);
      // Security definer de jnf_migra: é o dono que grava a evidência por dentro da função.
      const definidora = await consultarNoPool(
        `select prosecdef as definidora, pg_get_userbyid(proowner) as dono
           from pg_proc where oid = $1::regprocedure`,
        [assinatura],
      );
      expect(definidora.rows[0], assinatura).toEqual({ definidora: true, dono: "jnf_migra" });
    }
    const registro = await consultarNoPool(
      `select c.relrowsecurity as ativa,
              exists (select 1 from pg_policy p where p.polrelid = c.oid
                       and p.polroles && array['jnf_app'::regrole::oid]) as politica
         from pg_class c where c.oid = 'admin.registro_verificacao'::regclass`,
    );
    expect(registro.rows[0]).toEqual({ ativa: true, politica: true });
  });

  it("as marcas de IA não têm insert, update, delete nem truncate para papel algum da aplicação; só o papel de carga executa as funções que as gravam", async () => {
    const privilegios = await consultarNoPool(
      `select t.nome as tabela, p.papel,
              has_table_privilege(p.papel, 'acervo.' || t.nome, 'insert') as i,
              has_table_privilege(p.papel, 'acervo.' || t.nome, 'update') as u,
              has_table_privilege(p.papel, 'acervo.' || t.nome, 'delete') as d,
              has_table_privilege(p.papel, 'acervo.' || t.nome, 'truncate') as t
         from unnest($1::text[]) as t(nome), unnest($2::text[]) as p(papel)`,
      [[...MARCAS_DE_IA], [...PAPEIS]],
    );
    expect(privilegios.rows).toHaveLength(MARCAS_DE_IA.length * PAPEIS.length);
    for (const l of privilegios.rows)
      expect([l.i, l.u, l.d, l.t], `${l.papel} em ${l.tabela}`).toEqual([
        false,
        false,
        false,
        false,
      ]);
    for (const assinatura of FUNCOES_DA_MARCA_DE_IA) {
      const r = await consultarNoPool(
        `select p as papel, has_function_privilege(p, $1::regprocedure, 'execute') as pode
           from unnest($2::text[]) as p`,
        [assinatura, [...PAPEIS]],
      );
      expect(Object.fromEntries(r.rows.map((l) => [String(l.papel), l.pode])), assinatura).toEqual({
        jnf_carga: true,
        jnf_app: false,
        jnf_assistente: false,
      });
      const publico = await consultarNoPool(
        `select exists (
           select 1 from pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
            where p.oid = $1::regprocedure and a.grantee = 0 and a.privilege_type = 'EXECUTE') as pode`,
        [assinatura],
      );
      expect(publico.rows[0]?.pode, `${assinatura}: público`).toBe(false);
      const definidora = await consultarNoPool(
        `select prosecdef as definidora, pg_get_userbyid(proowner) as dono
           from pg_proc where oid = $1::regprocedure`,
        [assinatura],
      );
      expect(definidora.rows[0], assinatura).toEqual({ definidora: true, dono: "jnf_migra" });
    }
    // As políticas novas são só do aplicativo: nenhuma cita o Assistente.
    const doAssistente = await consultarNoPool(
      `select c.relname as tabela from pg_policy p join pg_class c on c.oid = p.polrelid
        where c.relname = any($1::text[]) and p.polroles && array['jnf_assistente'::regrole::oid]`,
      [[...MARCAS_DE_IA]],
    );
    expect(doAssistente.rows).toEqual([]);
  });

  it("as funções de escrita do painel existem com execute só para jnf_app (nunca carga, assistente nem o público)", async () => {
    for (const assinatura of FUNCOES_DO_PAINEL) {
      const r = await consultarNoPool(
        `select p as papel, has_function_privilege(p, $1::regprocedure, 'execute') as pode
           from unnest($2::text[]) as p`,
        [assinatura, [...PAPEIS]],
      );
      expect(Object.fromEntries(r.rows.map((l) => [String(l.papel), l.pode])), assinatura).toEqual({
        jnf_carga: false,
        jnf_app: true,
        jnf_assistente: false,
      });
      const publico = await consultarNoPool(
        `select exists (
           select 1 from pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
            where p.oid = $1::regprocedure and a.grantee = 0 and a.privilege_type = 'EXECUTE') as pode`,
        [assinatura],
      );
      expect(publico.rows[0]?.pode, `${assinatura}: público`).toBe(false);
      const definidora = await consultarNoPool(
        `select prosecdef as definidora, pg_get_userbyid(proowner) as dono
           from pg_proc where oid = $1::regprocedure`,
        [assinatura],
      );
      expect(definidora.rows[0], assinatura).toEqual({ definidora: true, dono: "jnf_migra" });
    }
  });

  it("nenhum papel da aplicação tem truncate em tabela alguma do Acervo", async () => {
    const r = await consultarNoPool(
      `select c.relname as tabela, p as papel
         from pg_class c, unnest($1::text[]) as p
        where c.relnamespace = 'acervo'::regnamespace and c.relkind in ('r', 'p')
          and has_table_privilege(p, c.oid, 'truncate')`,
      [[...PAPEIS]],
    );
    expect(r.rows).toEqual([]);
  });
});

// Prova, num banco descartável, que o teste falha quando alguém cria uma tabela sem classificá-la e
// que a mensagem diz o nome. O banco é removido; nada fica.
const emNeon = () => inject("alvoBanco") === "neon";

describe.skipIf(emNeon())("a varredura falha para tabela nova sem classificação", () => {
  let banco: BancoDeExecucao | undefined;
  let dono: pg.Client;

  beforeAll(async () => {
    const preparado = await criarBancoPreparado();
    banco = preparado.banco;
    dono = new pg.Client({ connectionString: preparado.banco.url });
    await dono.connect();
  }, 120_000);

  afterAll(async () => {
    await dono?.end().catch(() => {});
    if (banco) await removerBancoDeExecucao(banco.nome);
  });

  it("limpo: nenhuma tabela sem classificação; com tabela fictícia: o nome aparece", async () => {
    const consultar: Consulta = (sql, params) => dono.query(sql, params);
    expect(semClassificacao(await tabelasDoAcervo(consultar))).toEqual([]);
    await dono.query("create table acervo.tabela_fantasma (id int)");
    const faltam = semClassificacao(await tabelasDoAcervo(consultar));
    expect(faltam).toEqual(["tabela_fantasma"]);
    expect(mensagemDeClassificacao(faltam)).toContain("tabela_fantasma");
    await dono.query("drop table acervo.tabela_fantasma");
    expect(semClassificacao(await tabelasDoAcervo(consultar))).toEqual([]);
  });
});
