import { randomUUID } from "node:crypto";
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

// Plano 04-16 (migração 0048; ASST-14, ASST-15, ASST-08; T-04-39 a T-04-42): o histórico de perguntas e o aceite do
// Assistente são dado PESSOAL do Estudante (o que alguém pergunta sobre fé revela crença). Aqui se prova, no banco,
// o que a migração promete: RLS forçada e política `dono` por `app.estudante_id`, cascata, tetos, nenhum privilégio
// para os papéis que não são o aplicativo, e a autoverificação do fim da migração (que falha alto quando se sabota
// um privilégio). Nenhum texto de pergunta real: só sentinelas fixas de teste. Banco descartável SÓ deste arquivo;
// fora do Neon (as tabelas novas só existem lá depois que o orquestrador aplicar as migrações da fase).

const emNeon = () => inject("alvoBanco") === "neon";

const PERGUNTA = "privado.assistente_pergunta";
const ACEITE = "privado.assistente_consentimento";
const ARQUIVO_DA_MIGRACAO = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
  "..",
  "db",
  "migrations",
  "0048_privado_assistente.sql",
);

const codigoDe = (erro: unknown) => (erro as { code?: string }).code;
const mensagemDe = (erro: unknown) => String((erro as { message?: string }).message ?? "");

type Capturado = { codigo: string | undefined; mensagem: string };
const SEM_ERRO: Capturado = { codigo: undefined, mensagem: "" };

describe.skipIf(emNeon())(
  "histórico e aceite do Assistente: dado privado do Estudante (0048)",
  () => {
    let banco: BancoDeExecucao | undefined;
    let env: Record<string, string>;
    let admin: pg.Client;
    let app: pg.Client;
    let migra: pg.Client;
    let carga: pg.Client;
    let assistente: pg.Client;
    let a = "";
    let b = "";

    const conectar = async (papel: "app" | "migra" | "carga" | "assistente") => {
      const c = new pg.Client({ connectionString: urlDoPapel(papel, { agrupada: false }, env) });
      await c.connect();
      return c;
    };

    /** Executa `fn` numa transação do aplicativo com `app.estudante_id` posto (como `comEstudante`); `id` nulo = sem contexto. */
    async function comoEstudante<T>(
      id: string | null,
      fn: (c: pg.Client) => Promise<T>,
      confirmar = true,
    ): Promise<T> {
      await app.query("begin");
      try {
        if (id !== null) await app.query("select set_config('app.estudante_id', $1, true)", [id]);
        const r = await fn(app);
        await app.query(confirmar ? "commit" : "rollback");
        return r;
      } catch (erro) {
        await app.query("rollback");
        throw erro;
      }
    }

    /** Roda a instrução numa transação que sempre volta atrás e devolve o erro (código e mensagem) ou `SEM_ERRO`. */
    async function erroDe(
      id: string | null,
      sql: string,
      params: unknown[] = [],
    ): Promise<Capturado> {
      try {
        await comoEstudante(id, (c) => c.query(sql, params), false);
        return SEM_ERRO;
      } catch (erro) {
        return { codigo: codigoDe(erro), mensagem: mensagemDe(erro) };
      }
    }

    const inserirPergunta = (
      id: string,
      campos: Partial<{
        modo: string;
        pergunta: string;
        resposta: string;
        versao: string;
        motor: string | null;
      }> = {},
    ) => [
      `insert into ${PERGUNTA} (estudante_id, modo, pergunta, resposta, versao_instrucoes, motor)
     values ($1, $2, $3, $4::jsonb, $5, $6)`,
      [
        id,
        campos.modo ?? "resposta",
        campos.pergunta ?? "PERGUNTA-SENTINELA",
        campos.resposta ?? '{"estado":"ok","afirmacoes":[]}',
        campos.versao ?? "instrucoes-1",
        campos.motor === undefined ? "motor-de-teste" : campos.motor,
      ],
    ];
    const gravar = (id: string, campos: Parameters<typeof inserirPergunta>[1] = {}) => {
      const [sql, params] = inserirPergunta(id, campos) as [string, unknown[]];
      return comoEstudante(id, (c) => c.query(sql, params));
    };
    const erroAoGravar = (id: string, campos: Parameters<typeof inserirPergunta>[1] = {}) => {
      const [sql, params] = inserirPergunta(id, campos) as [string, unknown[]];
      return erroDe(id, sql, params);
    };
    const contarComoDono = async (tabela: string, id: string) =>
      (
        await admin.query<{ n: number }>(
          `select count(*)::int as n from ${tabela} where estudante_id = $1`,
          [id],
        )
      ).rows[0]?.n;

    beforeAll(async () => {
      const preparado = await criarBancoPreparado();
      banco = preparado.banco;
      env = preparado.env;
      admin = new pg.Client({ connectionString: banco.url });
      await admin.connect();
      app = await conectar("app");
      migra = await conectar("migra");
      carga = await conectar("carga");
      assistente = await conectar("assistente");
      a = randomUUID();
      b = randomUUID();
      for (const [id, nome] of [
        [a, "a"],
        [b, "b"],
      ] as const) {
        await admin.query(
          `insert into auth."user" (id, email, role) values ($1, $2, 'estudante')`,
          [id, `${nome}-${id.slice(0, 8)}@convite.example`],
        );
      }
    }, 120_000);

    afterAll(async () => {
      for (const c of [admin, app, migra, carga, assistente]) await c?.end().catch(() => {});
      if (banco) await removerBancoDeExecucao(banco.nome);
    });

    describe("RLS forçada e política dono", () => {
      it("as duas tabelas existem com RLS ligada e FORÇADA, uma política `dono` por `app.estudante_id`, dono do esquema como dona", async () => {
        const r = await admin.query<{
          tabela: string;
          ativa: boolean;
          forca: boolean;
          dono: string;
          politicas: {
            nome: string;
            comando: string;
            papeis: string[];
            usando: string;
            com: string;
          }[];
        }>(
          `select c.relname as tabela, c.relrowsecurity as ativa, c.relforcerowsecurity as forca,
                pg_get_userbyid(c.relowner) as dono,
                coalesce((select json_agg(json_build_object('nome', p.polname, 'comando', p.polcmd,
                          'papeis', (select coalesce(array_agg(x::regrole::text), '{}') from unnest(p.polroles) x where x <> 0),
                          'usando', pg_get_expr(p.polqual, p.polrelid), 'com', pg_get_expr(p.polwithcheck, p.polrelid)))
                         from pg_policy p where p.polrelid = c.oid), '[]'::json) as politicas
           from pg_class c
          where c.oid = any (array[$1::regclass, $2::regclass]::oid[]) order by c.relname`,
          [PERGUNTA, ACEITE],
        );
        expect(r.rows.map((l) => l.tabela)).toEqual([
          "assistente_consentimento",
          "assistente_pergunta",
        ]);
        // Referência: a política da 0010 (consentimento do aviso), de que as novas devem ser idênticas.
        const molde = await admin.query<{ usando: string; com: string }>(
          `select pg_get_expr(polqual, polrelid) as usando, pg_get_expr(polwithcheck, polrelid) as com
           from pg_policy where polrelid = 'privado.consentimento'::regclass and polname = 'dono'`,
        );
        expect(molde.rows).toHaveLength(1);
        for (const t of r.rows) {
          expect(t.ativa, `${t.tabela}: relrowsecurity`).toBe(true);
          expect(t.forca, `${t.tabela}: relforcerowsecurity`).toBe(true);
          expect(t.dono, `${t.tabela}: dono`).toBe("jnf_migra");
          expect(t.politicas, `${t.tabela}: políticas`).toHaveLength(1);
          const p = t.politicas[0];
          expect(p?.nome).toBe("dono");
          expect(p?.comando).toBe("*");
          expect(p?.papeis, `${t.tabela}: vale para todos os papéis`).toEqual([]);
          expect(p?.usando).toBe(molde.rows[0]?.usando);
          expect(p?.com).toBe(molde.rows[0]?.com);
          expect(p?.usando).toContain("app.estudante_id");
        }
      });

      it("A grava e lê as próprias linhas; B não vê nenhuma delas (controle positivo: B lê as suas)", async () => {
        await gravar(a, { pergunta: "PERGUNTA-DE-A" });
        await gravar(b, { pergunta: "PERGUNTA-DE-B" });
        await comoEstudante(a, (c) =>
          c.query(
            `insert into ${ACEITE} (estudante_id, versao, texto_hash) values ($1, 'v1', 'hash-de-a')`,
            [a],
          ),
        );
        await comoEstudante(b, (c) =>
          c.query(
            `insert into ${ACEITE} (estudante_id, versao, texto_hash) values ($1, 'v1', 'hash-de-b')`,
            [b],
          ),
        );

        const deA = await comoEstudante(a, (c) => c.query(`select pergunta from ${PERGUNTA}`));
        expect(deA.rows).toEqual([{ pergunta: "PERGUNTA-DE-A" }]);
        const deB = await comoEstudante(b, (c) => c.query(`select pergunta from ${PERGUNTA}`));
        expect(deB.rows).toEqual([{ pergunta: "PERGUNTA-DE-B" }]);

        const aceiteA = await comoEstudante(a, (c) => c.query(`select texto_hash from ${ACEITE}`));
        expect(aceiteA.rows).toEqual([{ texto_hash: "hash-de-a" }]);
        const aceiteB = await comoEstudante(b, (c) => c.query(`select texto_hash from ${ACEITE}`));
        expect(aceiteB.rows).toEqual([{ texto_hash: "hash-de-b" }]);

        // Mesmo pedindo a linha de A pelo identificador exato, B não a alcança.
        const idDeA = (await admin.query(`select id from ${PERGUNTA} where estudante_id = $1`, [a]))
          .rows[0]?.id;
        expect(idDeA).toBeDefined();
        const cruzado = await comoEstudante(b, (c) =>
          c.query(`select 1 from ${PERGUNTA} where id = $1 or estudante_id = $2`, [idDeA, a]),
        );
        expect(cruzado.rowCount).toBe(0);
        // O dono do banco enxerga as duas (a prova de que a ausência acima é a política, não tabela vazia).
        expect(await contarComoDono(PERGUNTA, a)).toBe(1);
        expect(await contarComoDono(PERGUNTA, b)).toBe(1);
      });

      it("sem contexto (`app.estudante_id` ausente ou vazio) a leitura devolve zero linhas e a escrita é recusada (42501)", async () => {
        const semNada = await comoEstudante(null, (c) => c.query(`select 1 from ${PERGUNTA}`));
        expect(semNada.rowCount).toBe(0);
        const aceiteSemNada = await comoEstudante(null, (c) => c.query(`select 1 from ${ACEITE}`));
        expect(aceiteSemNada.rowCount).toBe(0);
        const vazio = await comoEstudante("", (c) => c.query(`select 1 from ${PERGUNTA}`));
        expect(vazio.rowCount).toBe(0);
        // Controle positivo: com contexto, as mesmas tabelas devolvem linha.
        const comContexto = await comoEstudante(a, (c) => c.query(`select 1 from ${PERGUNTA}`));
        expect(comContexto.rowCount).toBe(1);

        const [sql, params] = inserirPergunta(a) as [string, unknown[]];
        expect((await erroDe(null, sql, params)).codigo).toBe("42501");
        expect(
          (
            await erroDe(
              null,
              `insert into ${ACEITE} (estudante_id, versao, texto_hash) values ($1, 'v-sem', 'h')`,
              [a],
            )
          ).codigo,
        ).toBe("42501");
      });

      it("gravar com o `estudante_id` de B sob o contexto de A viola a política (42501), nas duas tabelas, e nada é gravado", async () => {
        const antes = await contarComoDono(PERGUNTA, b);
        // Controle positivo: com o contexto do próprio B, a mesma linha entra (a recusa abaixo é só a forja).
        expect(await erroAoGravar(b, { pergunta: "DE-B-SEM-FORJA" })).toEqual(SEM_ERRO);
        const [sql, params] = inserirPergunta(b, { pergunta: "FORJADA-POR-A" }) as [
          string,
          unknown[],
        ];
        const forjada = await erroDe(a, sql, params);
        expect(forjada.codigo).toBe("42501");
        const forjadoAceite = await erroDe(
          a,
          `insert into ${ACEITE} (estudante_id, versao, texto_hash) values ($1, 'v-forjada', 'h')`,
          [b],
        );
        expect(forjadoAceite.codigo).toBe("42501");
        expect(await contarComoDono(PERGUNTA, b)).toBe(antes);
        expect(
          (await admin.query(`select 1 from ${PERGUNTA} where pergunta = 'FORJADA-POR-A'`))
            .rowCount,
        ).toBe(0);
      });

      it("a RLS é FORÇADA: a dona da tabela (jnf_migra), sem contexto, também lê zero linhas", async () => {
        const r = await migra.query(`select 1 from ${PERGUNTA}`);
        expect(r.rowCount).toBe(0);
        const aceite = await migra.query(`select 1 from ${ACEITE}`);
        expect(aceite.rowCount).toBe(0);
        // Controle positivo: a tabela tem linhas (o dono do banco, que ignora a RLS, as conta).
        expect((await contarComoDono(PERGUNTA, a)) ?? 0).toBeGreaterThan(0);
      });
    });

    describe("tetos e listas fechadas no banco", () => {
      it("controle positivo: os três modos válidos, 1 e 2.000 caracteres e motor nulo entram", async () => {
        for (const modo of ["resposta", "pessoal", "sem_fonte"]) {
          expect((await erroAoGravar(a, { modo })).codigo, modo).toBeUndefined();
        }
        expect((await erroAoGravar(a, { pergunta: "x" })).codigo).toBeUndefined();
        expect((await erroAoGravar(a, { pergunta: "x".repeat(2000) })).codigo).toBeUndefined();
        expect((await erroAoGravar(a, { motor: null })).codigo).toBeUndefined();
      });

      it("`modo = 'crise'` e qualquer modo fora da lista reprovam por check (AD-05: crise não tem linha)", async () => {
        for (const modo of ["crise", "", "RESPOSTA", "desligado", "sem fonte"]) {
          expect((await erroAoGravar(a, { modo })).codigo, `modo '${modo}'`).toBe("23514");
        }
      });

      it("pergunta vazia ou com mais de 2.000 caracteres reprova por check", async () => {
        expect((await erroAoGravar(a, { pergunta: "" })).codigo).toBe("23514");
        expect((await erroAoGravar(a, { pergunta: "x".repeat(2001) })).codigo).toBe("23514");
        // Contagem em caracteres, não em bytes: 2.000 letras de dois bytes cabem.
        expect((await erroAoGravar(a, { pergunta: "é".repeat(2000) })).codigo).toBeUndefined();
      });

      it("`resposta` acima de 100.000 bytes reprova; no teto exato entra; precisa ser objeto", async () => {
        // O texto do jsonb leva um espaço depois dos dois-pontos: o tamanho exato se mede no banco.
        const tamanho = async (corpo: string) =>
          (
            await admin.query<{ n: number }>("select octet_length(($1::jsonb)::text) as n", [
              JSON.stringify({ t: corpo }),
            ])
          ).rows[0]?.n as number;
        const sobra = (await tamanho("")) as number;
        const noTeto = "x".repeat(100_000 - sobra);
        expect(await tamanho(noTeto)).toBe(100_000);
        expect(
          (await erroAoGravar(a, { resposta: JSON.stringify({ t: noTeto }) })).codigo,
        ).toBeUndefined();
        expect(await tamanho(`${noTeto}x`)).toBe(100_001);
        expect(
          (await erroAoGravar(a, { resposta: JSON.stringify({ t: `${noTeto}x` }) })).codigo,
        ).toBe("23514");
        // Só objeto: lista, texto e nulo do JSON não são respostas validadas.
        for (const corpo of ["[]", '"texto"', "7", "null"]) {
          expect((await erroAoGravar(a, { resposta: corpo })).codigo, corpo).toBe("23514");
        }
      });

      it("versão das instruções e motor: não vazios e com teto de 200 caracteres", async () => {
        expect((await erroAoGravar(a, { versao: "" })).codigo).toBe("23514");
        expect((await erroAoGravar(a, { versao: "v".repeat(201) })).codigo).toBe("23514");
        expect((await erroAoGravar(a, { versao: "v".repeat(200) })).codigo).toBeUndefined();
        expect((await erroAoGravar(a, { motor: "" })).codigo).toBe("23514");
        expect((await erroAoGravar(a, { motor: "m".repeat(201) })).codigo).toBe("23514");
      });

      it("`estudante_id` obrigatório e o aceite não aceita versão nem hash vazios, nem a mesma versão duas vezes", async () => {
        expect(
          (
            await erroDe(
              a,
              `insert into ${PERGUNTA} (modo, pergunta, resposta, versao_instrucoes) values ('resposta', 'x', '{}', 'v')`,
            )
          ).codigo,
        ).toBe("42501"); // sem estudante_id a linha nem passa a política
        expect(
          (
            await erroDe(
              a,
              `insert into ${ACEITE} (estudante_id, versao, texto_hash) values ($1, '', 'h')`,
              [a],
            )
          ).codigo,
        ).toBe("23514");
        expect(
          (
            await erroDe(
              a,
              `insert into ${ACEITE} (estudante_id, versao, texto_hash) values ($1, 'v2', '')`,
              [a],
            )
          ).codigo,
        ).toBe("23514");
        expect(
          (
            await erroDe(
              a,
              `insert into ${ACEITE} (estudante_id, versao, texto_hash) values ($1, 'v1', 'outro')`,
              [a],
            )
          ).codigo,
        ).toBe("23505");
      });
    });

    describe("privilégios por papel", () => {
      it("o aplicativo lê, insere e apaga o histórico, mas não atualiza, esvazia nem referencia; no aceite só lê e insere", async () => {
        const por = async (sql: string, id: string | null = a) => (await erroDe(id, sql)).codigo;
        // Controles positivos: o que a matriz dá, o aplicativo faz (a transação volta atrás).
        expect(await por(`select 1 from ${PERGUNTA}`)).toBeUndefined();
        expect(
          await por(`delete from ${PERGUNTA} where pergunta = 'nunca-existe'`),
        ).toBeUndefined();
        expect(await por(`select 1 from ${ACEITE}`)).toBeUndefined();
        // Negativos.
        expect(await por(`update ${PERGUNTA} set modo = 'pessoal'`)).toBe("42501");
        expect(await por(`truncate ${PERGUNTA}`)).toBe("42501");
        expect(await por(`update ${ACEITE} set texto_hash = 'x'`)).toBe("42501");
        expect(await por(`delete from ${ACEITE}`)).toBe("42501");
        expect(await por(`truncate ${ACEITE}`)).toBe("42501");
        const niveis = await admin.query<{ tabela: string; priv: string; tem: boolean }>(
          `select t.n as tabela, p.priv, has_table_privilege('jnf_app', t.n, p.priv) as tem
           from unnest(array[$1, $2]) as t(n),
                unnest(array['select','insert','update','delete','truncate','references','trigger']) as p(priv)`,
          [PERGUNTA, ACEITE],
        );
        const tem = (tabela: string) =>
          niveis.rows
            .filter((l) => l.tabela === tabela && l.tem)
            .map((l) => l.priv)
            .sort();
        expect(tem(PERGUNTA)).toEqual(["delete", "insert", "select"]);
        expect(tem(ACEITE)).toEqual(["insert", "select"]);
      });

      it("jnf_carga e jnf_assistente não têm privilégio algum nas duas tabelas (nem em coluna) e levam 42501", async () => {
        const r = await admin.query<{
          papel: string;
          tabela: string;
          tem: boolean;
          coluna: boolean;
        }>(
          `select p.papel, t.n as tabela,
                has_table_privilege(p.papel, t.n, 'select,insert,update,delete,truncate,references,trigger,maintain') as tem,
                has_any_column_privilege(p.papel, t.n, 'select,insert,update,references') as coluna
           from unnest(array['jnf_carga','jnf_assistente','public']) as p(papel),
                unnest(array[$1, $2]) as t(n)
          where p.papel <> 'public'`,
          [PERGUNTA, ACEITE],
        );
        expect(r.rows).toHaveLength(4);
        for (const l of r.rows) {
          expect(l.tem, `${l.papel} em ${l.tabela}`).toBe(false);
          expect(l.coluna, `${l.papel} em coluna de ${l.tabela}`).toBe(false);
        }
        for (const [nome, cliente] of [
          ["carga", carga],
          ["assistente", assistente],
        ] as const) {
          // Controle positivo: a conexão funciona e lê o que a matriz lhe dá.
          await expect(
            cliente.query("select 1 from acervo.versiculo limit 1"),
          ).resolves.toBeDefined();
          for (const tabela of [PERGUNTA, ACEITE]) {
            const sql = {
              select: `select 1 from ${tabela} limit 1`,
              insert: `insert into ${tabela} default values`,
              delete: `delete from ${tabela} where false`,
            };
            for (const [comando, texto] of Object.entries(sql)) {
              const codigo = await cliente.query(texto).then(() => undefined, codigoDe);
              expect(codigo, `${nome}: ${comando} em ${tabela}`).toBe("42501");
            }
          }
        }
      });

      it("PUBLIC não tem privilégio nas duas tabelas", async () => {
        const r = await admin.query<{ tabela: string; publico: number }>(
          `select c.oid::regclass::text as tabela,
                (select count(*)::int from aclexplode(coalesce(c.relacl, acldefault('r', c.relowner))) x where x.grantee = 0) as publico
           from pg_class c where c.oid = any (array[$1::regclass, $2::regclass]::oid[])`,
          [PERGUNTA, ACEITE],
        );
        expect(r.rows).toHaveLength(2);
        for (const l of r.rows) expect(l.publico, l.tabela).toBe(0);
      });
    });

    describe("cascata ao apagar a conta", () => {
      it("apagar a conta apaga o histórico e o aceite dela e não toca os de outro Estudante", async () => {
        const c = randomUUID();
        const d = randomUUID();
        for (const [id, nome] of [
          [c, "c"],
          [d, "d"],
        ] as const) {
          await admin.query(
            `insert into auth."user" (id, email, role) values ($1, $2, 'estudante')`,
            [id, `${nome}-${id.slice(0, 8)}@convite.example`],
          );
          await gravar(id, { pergunta: `PERGUNTA-DE-${nome}` });
          await gravar(id, { pergunta: `OUTRA-DE-${nome}`, modo: "sem_fonte" });
          await comoEstudante(id, (cli) =>
            cli.query(
              `insert into ${ACEITE} (estudante_id, versao, texto_hash) values ($1, 'v1', 'h')`,
              [id],
            ),
          );
        }
        expect(await contarComoDono(PERGUNTA, c)).toBe(2);
        expect(await contarComoDono(ACEITE, c)).toBe(1);
        await admin.query(`delete from auth."user" where id = $1`, [c]);
        expect(await contarComoDono(PERGUNTA, c)).toBe(0);
        expect(await contarComoDono(ACEITE, c)).toBe(0);
        expect(await contarComoDono(PERGUNTA, d)).toBe(2);
        expect(await contarComoDono(ACEITE, d)).toBe(1);
        // A chave estrangeira recusa linha de conta que não existe.
        const sobreRestos = await admin
          .query(
            `insert into ${PERGUNTA} (estudante_id, modo, pergunta, resposta, versao_instrucoes)
           values ($1, 'resposta', 'x', '{}', 'v')`,
            [c],
          )
          .then(() => undefined, codigoDe);
        expect(sobreRestos).toBe("23503");
      });

      it("as duas chaves estrangeiras apontam para auth.user com ON DELETE CASCADE", async () => {
        const r = await admin.query<{ tabela: string; acao: string; alvo: string; coluna: string }>(
          `select k.conrelid::regclass::text as tabela, k.confdeltype as acao, k.confrelid::regclass::text as alvo,
                a.attname as coluna
           from pg_constraint k
           join pg_attribute a on a.attrelid = k.conrelid and a.attnum = any (k.conkey)
          where k.contype = 'f' and k.conrelid = any (array[$1::regclass, $2::regclass]::oid[])`,
          [PERGUNTA, ACEITE],
        );
        expect(r.rows).toHaveLength(2);
        for (const l of r.rows) {
          expect(l.alvo, l.tabela).toBe('auth."user"');
          expect(l.coluna, l.tabela).toBe("estudante_id");
          expect(l.acao, l.tabela).toBe("c");
        }
      });
    });

    describe("a migração: idempotente e com autoverificação que falha alto", () => {
      const texto = () => readFileSync(ARQUIVO_DA_MIGRACAO, "utf8");
      const bloco = () => {
        const inicio = texto().lastIndexOf("\ndo $$");
        expect(inicio, "o arquivo termina com um bloco do $$").toBeGreaterThan(0);
        return texto().slice(inicio);
      };

      it("aplicar a migração de novo, como a dona, não dá erro e não muda privilégio nem linha", async () => {
        const antes = await admin.query(
          `select (select count(*) from ${PERGUNTA}) as p, (select count(*) from ${ACEITE}) as c,
                (select string_agg(relacl::text, ';' order by relname) from pg_class
                  where oid = any (array[$1::regclass, $2::regclass]::oid[])) as acl,
                (select count(*) from pg_policy where polrelid = any (array[$1::regclass, $2::regclass]::oid[])) as pol`,
          [PERGUNTA, ACEITE],
        );
        await migra.query(texto());
        await migra.query(texto());
        const depois = await admin.query(
          `select (select count(*) from ${PERGUNTA}) as p, (select count(*) from ${ACEITE}) as c,
                (select string_agg(relacl::text, ';' order by relname) from pg_class
                  where oid = any (array[$1::regclass, $2::regclass]::oid[])) as acl,
                (select count(*) from pg_policy where polrelid = any (array[$1::regclass, $2::regclass]::oid[])) as pol`,
          [PERGUNTA, ACEITE],
        );
        expect(depois.rows).toEqual(antes.rows);
      });

      it("sem nenhuma sabotagem o bloco de autoverificação passa (controle positivo dos testes de sabotagem)", async () => {
        await expect(admin.query(bloco())).resolves.toBeDefined();
      });

      /** Aplica a sabotagem numa transação que SEMPRE volta atrás e roda o bloco: devolve o erro dele. */
      async function sabotar(sabotagem: string): Promise<Capturado> {
        await admin.query("begin");
        try {
          await admin.query(sabotagem);
          await admin.query(bloco());
          return SEM_ERRO;
        } catch (erro) {
          return { codigo: codigoDe(erro), mensagem: mensagemDe(erro) };
        } finally {
          await admin.query("rollback");
        }
      }

      const SABOTAGENS: [string, string][] = [
        ["jnf_assistente com select no histórico", `grant select on ${PERGUNTA} to jnf_assistente`],
        ["jnf_assistente com insert no aceite", `grant insert on ${ACEITE} to jnf_assistente`],
        [
          "jnf_assistente com select numa coluna do histórico",
          `grant select (pergunta) on ${PERGUNTA} to jnf_assistente`,
        ],
        [
          "jnf_assistente com select na Anotação (outra tabela de privado)",
          "grant select on privado.anotacao to jnf_assistente",
        ],
        [
          "jnf_carga com select no consentimento do aviso (outra tabela de privado)",
          "grant select on privado.consentimento to jnf_carga",
        ],
        ["jnf_carga com delete no histórico", `grant delete on ${PERGUNTA} to jnf_carga`],
        ["PUBLIC com select no histórico", `grant select on ${PERGUNTA} to public`],
        [
          "jnf_assistente com uso do esquema privado",
          "grant usage on schema privado to jnf_assistente",
        ],
        ["jnf_app com update no histórico", `grant update on ${PERGUNTA} to jnf_app`],
        ["jnf_app com delete no aceite", `grant delete on ${ACEITE} to jnf_app`],
        ["jnf_app sem insert no histórico", `revoke insert on ${PERGUNTA} from jnf_app`],
        [
          "RLS do histórico deixa de ser forçada",
          `alter table ${PERGUNTA} no force row level security`,
        ],
        ["RLS do aceite desligada", `alter table ${ACEITE} disable row level security`],
        [
          "política `dono` do histórico enfraquecida",
          `alter policy dono on ${PERGUNTA} using (true)`,
        ],
        [
          "política `dono` do aceite sem a cláusula de escrita",
          `alter policy dono on ${ACEITE} with check (true)`,
        ],
        ["política `dono` do histórico apagada", `drop policy dono on ${PERGUNTA}`],
        [
          "segunda política permissiva no aceite",
          `create policy aberta on ${ACEITE} for select using (true)`,
        ],
        [
          "tabela de privado sem estudante_id (o exportar não a cobriria)",
          "create table privado.zz_sem_dono (x int)",
        ],
        ["jnf_app dono da tabela", `alter table ${PERGUNTA} owner to jnf_app`],
      ];

      it.each(SABOTAGENS)("falha alto (42501) quando se sabota: %s", async (_nome, sabotagem) => {
        const r = await sabotar(sabotagem);
        expect(r.codigo).toBe("42501");
        // A mensagem diz objeto e papel, nunca valor de linha.
        expect(r.mensagem).toMatch(/privilegio fora da matriz/);
        expect(r.mensagem).not.toContain("PERGUNTA-DE-A");
        expect(r.mensagem).not.toContain(a);
      });
    });
  },
);
