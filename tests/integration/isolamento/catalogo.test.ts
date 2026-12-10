import pg from "pg";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { obterPool } from "@/db/cliente";
import { criarBancoPreparado, removerBancoDeExecucao } from "../../support/banco-local";
import { aplicarEnvDeTeste } from "../../support/preparar-banco";

// Invariante lido do catálogo, sem lista fixa de tabelas: vale também para as tabelas que os
// planos seguintes criarem em `privado`.

beforeAll(() => aplicarEnvDeTeste());
afterAll(async () => {
  await obterPool().end();
});

type Politica = { nome: string; cmd: string; qual: string | null; check: string | null };

type LinhaTabela = {
  tabela: string;
  forca: boolean;
  ativa: boolean;
  politicas: Politica[];
  cascata: boolean;
  dono: string;
};

// Lista FECHADA das tabelas de `privado` em que o Admin com segundo fator lê por política `admin_le`
// (Fase 5, 0055; Fase 6, 0058 `retorno`): uma `admin_le` em qualquer outra tabela de `privado` reprova.
// 0065 (`credito_de_proposta`): o Admin lê o nome pedido antes de aprovar.
const ADMIN_LE_PERMITIDA = new Set(["proposta_de_fonte", "retorno", "credito_de_proposta"]);
// 0065: duas políticas sem identidade, ambas só em `credito_de_proposta` e de forma exata. `admin_zera` deixa o Admin (com segundo fator)
// remover só o crédito pedido; `leitura_do_credito` só abre a linha quando a função `acervo.credito_da_ficha` fixa o alvo na GUC
// `app.credito_alvo` E a Proposta tem tarefa ligada a uma ficha. Qualquer outra tabela, comando ou forma reprova.
const ADMIN_ZERA_PERMITIDA = new Set(["credito_de_proposta"]);
const LEITURA_DO_CREDITO =
  /^\(\(\(proposta_id\)::text = NULLIF\(current_setting\('app\.credito_alvo'::text, true\), ''::text\)\) AND \(EXISTS \( SELECT 1\s+FROM admin\.tarefa_de_ficha t\s+WHERE \(\(t\.proposta_id = credito_de_proposta\.proposta_id\) AND \(t\.fonte_id IS NOT NULL\)\)\)\)\)$/;
// A forma exata que o catálogo devolve para o molde da 0020: sem `or true`, sem outro predicado.
const PREDICADO_ADMIN_MFA =
  /^\(\( SELECT acervo\.exigir_admin_mfa\(\(NULLIF\(current_setting\('app\.sessao_admin'::text, true\), ''::text\)\)::uuid\) AS exigir_admin_mfa\) IS NOT NULL\)$/;

const temIdentidade = (e: string | null) => (e ?? "").includes("app.estudante_id");

// Toda política é (a) por identidade, conforme o comando, ou (b) a `admin_le` da lista fechada.
// NULL nunca conta como identidade. Devolve as violações (vazio = tabela íntegra).
function violacoesDePoliticas(t: Pick<LinhaTabela, "tabela" | "politicas">): string[] {
  const v: string[] = [];
  let porIdentidade = 0;
  for (const p of t.politicas) {
    const rotulo = `${t.tabela}.${p.nome}[${p.cmd}]`;
    if (p.nome === "admin_le") {
      const ok =
        ADMIN_LE_PERMITIDA.has(t.tabela) &&
        p.cmd === "r" &&
        p.check === null &&
        PREDICADO_ADMIN_MFA.test(p.qual ?? "");
      if (!ok)
        v.push(`${rotulo}: admin_le fora da lista fechada ou fora do molde exigir_admin_mfa`);
      continue;
    }
    if (p.nome === "admin_zera") {
      const ok =
        ADMIN_ZERA_PERMITIDA.has(t.tabela) &&
        p.cmd === "d" &&
        p.check === null &&
        PREDICADO_ADMIN_MFA.test(p.qual ?? "");
      if (!ok)
        v.push(`${rotulo}: admin_zera fora da lista fechada ou fora do molde exigir_admin_mfa`);
      continue;
    }
    if (p.nome === "leitura_do_credito") {
      const ok =
        t.tabela === "credito_de_proposta" &&
        p.cmd === "r" &&
        p.check === null &&
        LEITURA_DO_CREDITO.test(p.qual ?? "");
      if (!ok) v.push(`${rotulo}: leitura_do_credito fora da tabela ou da forma exata`);
      continue;
    }
    // r/d: o predicado está no USING; a: só no WITH CHECK; w (update) e * (all): USING, e o
    // WITH CHECK, quando existe, também precisa da identidade.
    const ok =
      p.cmd === "a"
        ? temIdentidade(p.check)
        : p.cmd === "r" || p.cmd === "d"
          ? temIdentidade(p.qual)
          : p.cmd === "w" || p.cmd === "*"
            ? temIdentidade(p.qual) && (p.check === null || temIdentidade(p.check))
            : false;
    if (ok) porIdentidade += 1;
    else v.push(`${rotulo}: política sem identidade (qual=${p.qual}; check=${p.check})`);
  }
  if (porIdentidade < 1) v.push(`${t.tabela}: nenhuma política por identidade para o estudante`);
  return v;
}

const SQL_TABELAS = `
      select c.relname as tabela,
             c.relrowsecurity as ativa,
             c.relforcerowsecurity as forca,
             coalesce((select json_agg(json_build_object(
                         'nome', p.polname, 'cmd', p.polcmd::text,
                         'qual', pg_get_expr(p.polqual, p.polrelid),
                         'check', pg_get_expr(p.polwithcheck, p.polrelid)))
                       from pg_policy p where p.polrelid = c.oid), '[]'::json) as politicas,
             exists (
               select 1 from pg_constraint k
               join pg_attribute a on a.attrelid = k.conrelid and a.attnum = any (k.conkey)
               where k.conrelid = c.oid and k.contype = 'f'
                 and k.confrelid = 'auth."user"'::regclass and k.confdeltype = 'c'
                 and a.attname = 'estudante_id') as cascata,
             pg_get_userbyid(c.relowner) as dono
      from pg_class c
      where c.relnamespace = 'privado'::regnamespace and c.relkind in ('r', 'p')`;

describe("catálogo: toda tabela de privado é protegida", () => {
  it("RLS ativa e forçada, política por identidade e cascata para auth.user", async () => {
    const r = await obterPool().query<LinhaTabela>(SQL_TABELAS);
    // Controle: a consulta enxerga tabelas (não passa por estar vazia).
    expect(r.rows.map((l) => l.tabela)).toContain("anotacao");
    for (const t of r.rows) {
      expect(t.ativa, `${t.tabela}: relrowsecurity`).toBe(true);
      expect(t.forca, `${t.tabela}: relforcerowsecurity`).toBe(true);
      expect(t.politicas.length, `${t.tabela}: políticas`).toBeGreaterThanOrEqual(1);
      expect(violacoesDePoliticas(t), `${t.tabela}: política por identidade`).toEqual([]);
      expect(t.cascata, `${t.tabela}: estudante_id → auth.user ON DELETE CASCADE`).toBe(true);
      expect(t.dono, `${t.tabela}: dono`).toBe("jnf_migra");
    }
  });

  it.skipIf(inject("alvoBanco") === "neon")(
    "controles: o mesmo veredito REPROVA cada mutante criado em banco descartável",
    async () => {
      const { banco } = await criarBancoPreparado();
      const c = new pg.Client({ connectionString: banco.url });
      await c.connect();
      try {
        const ID = 'estudante_id uuid not null references auth."user"(id) on delete cascade';
        const IDENT = "estudante_id = nullif(current_setting('app.estudante_id', true), '')::uuid";
        const ADMIN =
          "(select acervo.exigir_admin_mfa(nullif(current_setting('app.sessao_admin', true), '')::uuid)) is not null";
        const mutantes: Array<[string, string[]]> = [
          ["m_using_true", [`create policy dono on privado.m_using_true for all using (true)`]],
          [
            "m_insert_check_true",
            [
              `create policy dono_ve on privado.m_insert_check_true for select using (${IDENT})`,
              `create policy envia on privado.m_insert_check_true for insert with check (true)`,
            ],
          ],
          [
            "m_update_sem_identidade",
            [
              `create policy dono_ve on privado.m_update_sem_identidade for select using (${IDENT})`,
              `create policy atualiza on privado.m_update_sem_identidade for update using (true)`,
            ],
          ],
          [
            "m_admin_le_fora_da_lista",
            [
              `create policy dono_ve on privado.m_admin_le_fora_da_lista for select using (${IDENT})`,
              `create policy admin_le on privado.m_admin_le_fora_da_lista for select using (${ADMIN})`,
            ],
          ],
          [
            "m_sem_identidade",
            [`create policy admin_le on privado.m_sem_identidade for select using (${ADMIN})`],
          ],
          ["m_sem_politica", []],
        ];
        for (const [nome, politicas] of mutantes) {
          await c.query(`create table privado.${nome} (${ID})`);
          await c.query(`alter table privado.${nome} enable row level security`);
          for (const sql of politicas) await c.query(sql);
        }
        // Controle positivo no mesmo banco: a `proposta_de_fonte` REAL da Fase 5 (migração 0055) passa.
        const r = await c.query<LinhaTabela>(SQL_TABELAS);
        const por = new Map(r.rows.map((l) => [l.tabela, violacoesDePoliticas(l)]));
        expect(por.get("proposta_de_fonte"), "forma legítima").toEqual([]);
        expect(por.get("anotacao"), "tabela real").toEqual([]);
        for (const [nome] of mutantes) {
          expect(por.get(nome)?.length ?? 0, `mutante ${nome} deve reprovar`).toBeGreaterThan(0);
        }
      } finally {
        await c.end().catch(() => {});
        await removerBancoDeExecucao(banco.nome).catch(() => {});
      }
    },
    120_000,
  );

  it("papéis: nenhum ignora RLS, jnf_app não é dono e o Assistente não entra em privado", async () => {
    const papeis = await obterPool().query<{
      rolname: string;
      rolbypassrls: boolean;
      rolsuper: boolean;
    }>(
      "select rolname, rolbypassrls, rolsuper from pg_roles where rolname in ('jnf_app','jnf_migra','jnf_carga','jnf_assistente') order by rolname",
    );
    expect(papeis.rows.map((l) => l.rolname)).toEqual([
      "jnf_app",
      "jnf_assistente",
      "jnf_carga",
      "jnf_migra",
    ]);
    for (const p of papeis.rows) {
      expect(p.rolbypassrls, `${p.rolname}: bypassrls`).toBe(false);
      expect(p.rolsuper, `${p.rolname}: superuser`).toBe(false);
    }
    const donos = await obterPool().query(
      "select count(*)::int as n from pg_class where relowner = 'jnf_app'::regrole and relkind in ('r','p','v','m','S')",
    );
    expect(donos.rows[0]?.n).toBe(0);
    const uso = await obterPool().query<{
      assistente_privado: boolean;
      app_privado: boolean;
      assistente_acervo: boolean;
    }>(
      `select has_schema_privilege('jnf_assistente', 'privado', 'USAGE') as assistente_privado,
              has_schema_privilege('jnf_app', 'privado', 'USAGE') as app_privado,
              has_schema_privilege('jnf_assistente', 'acervo', 'USAGE') as assistente_acervo`,
    );
    expect(uso.rows[0]?.assistente_privado).toBe(false);
    // Controles positivos: a consulta distingue quem tem de quem não tem.
    expect(uso.rows[0]?.app_privado).toBe(true);
    expect(uso.rows[0]?.assistente_acervo).toBe(true);
  });
});
