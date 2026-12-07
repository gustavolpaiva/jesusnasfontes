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
import { type CasoDeSessao, criarSessaoDeTeste } from "../../support/sessao-admin-banco";
import { tabelasDoAssistenteNaMatriz } from "../../support/tabelas-assistente-da-matriz";
import { comTravaDePapeis } from "../../support/trava-de-papeis";

// Plano 03-56 (D-26, D-33, T-03-82, T-03-83; base de ASST-09 e ASST-10): o banco do controle de custo e de cota do Assistente. Prova os
// valores iniciais fechados (nada roda até alguém configurar), as restrições das tabelas, o interruptor assimétrico (ligar exige Admin com
// segundo fator; desligar é só da carga e nunca liga), a idempotência da migração 0044 e a autoverificação, que reprova cada privilégio fora
// da matriz. Banco descartável SÓ deste arquivo; fora do Neon (a migração só entra lá com as demais da fase). Dado sintético.

const emNeon = () => inject("alvoBanco") === "neon";
const MIGRACAO = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
  "..",
  "db",
  "migrations",
  "0044_acervo_assistente_cota.sql",
);
// Plano 04-23a: a 0050 troca a assinatura da porta do interruptor (agora com o triplete do portão do gabarito) e remove a de dois argumentos.
const MIGRACAO_0050 = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
  "..",
  "db",
  "migrations",
  "0050_acervo_assistente_aprovacao.sql",
);
const DEFINIR_ANTIGA = "acervo.assistente_definir_interruptor(uuid, boolean)";
const DEFINIR = "acervo.assistente_definir_interruptor(uuid, boolean, text, text, text)";
const DESLIGAR = "acervo.assistente_desligar()";
const PROVEDOR = "cloudflare-workers-ai";
const ID_FICTICIO = "00000000-0000-4000-8000-0000000000dd";

const codigoDe = (erro: unknown) => (erro as { code?: string }).code;
const falha = (fn: () => Promise<unknown>) => fn().then(() => undefined, codigoDe);

/** O bloco `do $$ … $$;` final da migração (a autoverificação), para rodá-lo sozinho. */
function blocoDeAutoverificacao(texto: string): string {
  const i = texto.lastIndexOf("do $$");
  if (i < 0) throw new Error("a migração 0044 não tem o bloco de autoverificação");
  // Plano 04-23a: a 0044 cita a porta pela assinatura de dois argumentos, que a 0050 removeu. O bloco roda sozinho aqui, então a citação passa
  // para a assinatura nova (mesmas exigências: security definer, caminho fixo, só o aplicativo executa); o resto do bloco é o da 0044, intacto.
  return texto.slice(i).replace(DEFINIR_ANTIGA, DEFINIR);
}

// Lista esperada derivada da matriz declarativa de privilégios (toda tabela `assistente_*` posterior à 0044 entra nela).
const TABELAS = await tabelasDoAssistenteNaMatriz();

describe.skipIf(emNeon())("controle de custo e de cota do Assistente (migração 0044)", () => {
  let banco: BancoDeExecucao | undefined;
  let env: Record<string, string>;
  let admin: pg.Client;
  let dono: pg.Client;
  let app: pg.Client;
  let carga: pg.Client;
  let texto: string;
  const sessoes = {} as Record<CasoDeSessao, string>;

  const conectar = async (papel: "migra" | "carga" | "app") => {
    const c = new pg.Client({ connectionString: urlDoPapel(papel, { agrupada: false }, env) });
    await c.connect();
    return c;
  };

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

  const definir = async (
    c: pg.Client,
    sessao: string | null,
    ligado: boolean | null,
    triplete: readonly [string, string, string] | null = null,
  ) =>
    c.query(
      "select acervo.assistente_definir_interruptor($1::uuid, $2::boolean, $3::text, $4::text, $5::text)",
      [sessao, ligado, triplete?.[0] ?? null, triplete?.[1] ?? null, triplete?.[2] ?? null],
    );
  const ligadoAgora = async () =>
    (await admin.query<{ ligado: boolean }>("select ligado from acervo.assistente_configuracao"))
      .rows[0]?.ligado;
  /** Liga pelo dono do banco (o aplicativo só liga pela função, e o teste precisa de um estado de partida). */
  const ligarPeloDono = () => dono.query("update acervo.assistente_configuracao set ligado = true");

  beforeAll(async () => {
    const preparado = await criarBancoPreparado();
    banco = preparado.banco;
    env = preparado.env;
    admin = new pg.Client({ connectionString: banco.url });
    await admin.connect();
    dono = await conectar("migra");
    app = await conectar("app");
    carga = await conectar("carga");
    texto = readFileSync(MIGRACAO, "utf8");
    for (const caso of [
      "admin-com-segundo-fator",
      "admin-sem-segundo-fator",
      "estudante",
      "geracao-antiga",
      "sessao-vencida",
    ] as const) {
      sessoes[caso] = (await criarSessaoDeTeste(admin, caso)).sessaoId;
    }
  }, 120_000);

  afterAll(async () => {
    for (const c of [admin, dono, app, carga]) await c?.end().catch(() => {});
    if (banco) await removerBancoDeExecucao(banco.nome);
  });

  describe("esquema e valores iniciais (D-26: fechado por padrão)", () => {
    it("a migração não cria esquema (D-33)", () => {
      const semComentario = texto
        .split("\n")
        .filter((linha) => !linha.trimStart().startsWith("--"))
        .join("\n");
      expect(semComentario).not.toMatch(/create\s+schema/i);
    });

    it("as tabelas da matriz existem em `acervo`, com o prefixo assistente_ e o dono do banco", async () => {
      const r = await admin.query<{ nome: string; dono: string }>(
        `select c.relname as nome, pg_get_userbyid(c.relowner) as dono from pg_class c
          where c.relnamespace = 'acervo'::regnamespace and c.relkind in ('r', 'p')
            and c.relname like 'assistente\\_%' order by 1`,
      );
      expect(r.rows.map((l) => l.nome)).toEqual([...TABELAS].sort());
      expect(r.rows.map((l) => l.dono)).toEqual(TABELAS.map(() => "jnf_migra"));
    });

    it("a configuração nasce desligada, com cota diária 0 e crédito mensal 0", async () => {
      const r = await admin.query(
        "select id, ligado, cota_diaria_estudante, credito_mensal_unidades::text as credito from acervo.assistente_configuracao",
      );
      expect(r.rows).toEqual([{ id: true, ligado: false, cota_diaria_estudante: 0, credito: "0" }]);
    });

    it("o provedor da Cloudflare existe inativo e sem limite conhecido (que vale 0)", async () => {
      const r = await admin.query(
        `select id, ativo, limite_rpm, limite_rpd, limite_unidades_dia, limite_concorrencia
           from acervo.assistente_provedor`,
      );
      expect(r.rows).toEqual([
        {
          id: PROVEDOR,
          ativo: false,
          limite_rpm: null,
          limite_rpd: null,
          limite_unidades_dia: null,
          limite_concorrencia: 3,
        },
      ]);
    });

    it("os slots 1 a 3 do provedor existem livres; livro, estado e recusas nascem vazios", async () => {
      const slots = await admin.query(
        "select provedor, n, ocupado_ate, por from acervo.assistente_slot order by n",
      );
      expect(slots.rows).toEqual(
        [1, 2, 3].map((n) => ({ provedor: PROVEDOR, n, ocupado_ate: null, por: null })),
      );
      for (const tabela of [
        "assistente_provedor_estado",
        "assistente_uso_janela",
        "assistente_uso_estudante_dia",
        "assistente_recusa",
      ]) {
        const n = await admin.query(`select count(*)::int as n from acervo.${tabela}`);
        expect(n.rows[0]?.n, tabela).toBe(0);
      }
    });

    it("a configuração é uma linha só, e o interruptor não aceita valor negativo de cota", async () => {
      expect(
        await falha(() =>
          dono.query(
            "insert into acervo.assistente_configuracao (id, ligado) values (false, true)",
          ),
        ),
      ).toBe("23514");
      expect(
        await falha(() =>
          dono.query("insert into acervo.assistente_configuracao (id, ligado) values (true, true)"),
        ),
      ).toBe("23505");
      expect(
        await falha(() =>
          dono.query("update acervo.assistente_configuracao set cota_diaria_estudante = -1"),
        ),
      ).toBe("23514");
      expect(
        await falha(() =>
          dono.query("update acervo.assistente_configuracao set credito_mensal_unidades = -1"),
        ),
      ).toBe("23514");
    });

    it("as listas fechadas, os limites e as chaves recusam o que não é do desenho", async () => {
      const casos: ReadonlyArray<[string, string, string]> = [
        [
          "limite de pedidos por minuto negativo",
          "update acervo.assistente_provedor set limite_rpm = -1",
          "23514",
        ],
        [
          "limite de pedidos por dia negativo",
          "update acervo.assistente_provedor set limite_rpd = -1",
          "23514",
        ],
        [
          "limite de unidades por dia negativo",
          "update acervo.assistente_provedor set limite_unidades_dia = -1",
          "23514",
        ],
        [
          "concorrência negativa",
          "update acervo.assistente_provedor set limite_concorrencia = -1",
          "23514",
        ],
        [
          "concorrência nula",
          "update acervo.assistente_provedor set limite_concorrencia = null",
          "23502",
        ],
        [
          "estado fora da lista",
          `insert into acervo.assistente_provedor_estado (provedor, estado) values ('${PROVEDOR}', 'quebrado')`,
          "23514",
        ],
        [
          "estado de provedor inexistente",
          "insert into acervo.assistente_provedor_estado (provedor, estado) values ('inexistente', 'fechado')",
          "23503",
        ],
        [
          "dimensão fora da lista",
          `insert into acervo.assistente_uso_janela (provedor, dimensao, janela, inicio) values ('${PROVEDOR}', 'tokens', 'minuto', now())`,
          "23514",
        ],
        [
          "janela fora da lista",
          `insert into acervo.assistente_uso_janela (provedor, dimensao, janela, inicio) values ('${PROVEDOR}', 'pedidos', 'hora', now())`,
          "23514",
        ],
        [
          "uso negativo",
          `insert into acervo.assistente_uso_janela (provedor, dimensao, janela, inicio, usado) values ('${PROVEDOR}', 'pedidos', 'dia', now(), -1)`,
          "23514",
        ],
        [
          "uso de provedor inexistente",
          "insert into acervo.assistente_uso_janela (provedor, dimensao, janela, inicio) values ('inexistente', 'pedidos', 'dia', now())",
          "23503",
        ],
        [
          "slot de provedor inexistente",
          "insert into acervo.assistente_slot (provedor, n) values ('inexistente', 1)",
          "23503",
        ],
        [
          "slot repetido",
          `insert into acervo.assistente_slot (provedor, n) values ('${PROVEDOR}', 1)`,
          "23505",
        ],
        [
          "recusa sem motivo",
          `insert into acervo.assistente_recusa (provedor, motivo) values ('${PROVEDOR}', '')`,
          "23514",
        ],
      ];
      for (const [nome, sql, codigo] of casos) {
        expect(await falha(() => dono.query(sql)), nome).toBe(codigo);
      }
    });

    it("o uso por Estudante não tem chave estrangeira para `auth` (a retenção da Fase 4 apaga por conta sem cascata)", async () => {
      const r = await admin.query(
        `select count(*)::int as n from pg_constraint
          where conrelid = 'acervo.assistente_uso_estudante_dia'::regclass and contype = 'f'`,
      );
      expect(r.rows[0]?.n).toBe(0);
    });
  });

  describe("o interruptor assimétrico (T-03-83)", () => {
    it("o Admin com segundo fator liga (com a aprovação do triplete, plano 04-23a) e desliga", async () => {
      // Ligar passa pelo portão do gabarito: a aprovação do triplete é registrada pela carga. O portão em si está em portao-gabarito.test.ts.
      const triplete = ["cloudflare-workers-ai", "@cf/exemplo/modelo-a", "a".repeat(64)] as const;
      await carga.query(
        "select acervo.assistente_registrar_aprovacao($1, $2, $3, $4, $5, $6, $7, '{}'::jsonb)",
        [...triplete, "e".repeat(64), "c".repeat(40), "d".repeat(64), "f".repeat(64)],
      );
      try {
        await definir(app, sessoes["admin-com-segundo-fator"], true, triplete);
        expect(await ligadoAgora()).toBe(true);
        await definir(app, sessoes["admin-com-segundo-fator"], false);
        expect(await ligadoAgora()).toBe(false);
      } finally {
        await dono.query("delete from acervo.assistente_aprovacao");
      }
    });

    it.each(["admin-sem-segundo-fator", "estudante", "geracao-antiga", "sessao-vencida"] as const)(
      "a sessão %s leva 42501 e nada muda",
      async (caso) => {
        expect(await falha(() => definir(app, sessoes[caso], true)), caso).toBe("42501");
        expect(await ligadoAgora()).toBe(false);
      },
    );

    it("sem sessão e com sessão inexistente leva 42501", async () => {
      expect(await falha(() => definir(app, null, true))).toBe("42501");
      expect(await falha(() => definir(app, ID_FICTICIO, true))).toBe("42501");
      expect(await ligadoAgora()).toBe(false);
    });

    it("valor nulo é pedido inválido (22023) e nada muda", async () => {
      expect(await falha(() => definir(app, sessoes["admin-com-segundo-fator"], null))).toBe(
        "22023",
      );
      expect(await ligadoAgora()).toBe(false);
    });

    it("fora de READ COMMITTED a função recusa (0A000)", async () => {
      await app.query("begin isolation level repeatable read");
      try {
        expect(await falha(() => definir(app, sessoes["admin-com-segundo-fator"], true))).toBe(
          "0A000",
        );
      } finally {
        await app.query("rollback");
      }
      expect(await ligadoAgora()).toBe(false);
    });

    it("`assistente_desligar` devolve o valor ANTERIOR e só desliga, nunca liga", async () => {
      // Já desligado: devolve false e continua desligado (nunca liga).
      const jaDesligado = await carga.query<{ r: boolean }>(`select ${DESLIGAR} as r`);
      expect(jaDesligado.rows[0]?.r).toBe(false);
      expect(await ligadoAgora()).toBe(false);
      await ligarPeloDono();
      const estavaLigado = await carga.query<{ r: boolean }>(`select ${DESLIGAR} as r`);
      expect(estavaLigado.rows[0]?.r).toBe(true);
      expect(await ligadoAgora()).toBe(false);
      const depois = await carga.query<{ r: boolean }>(`select ${DESLIGAR} as r`);
      expect(depois.rows[0]?.r).toBe(false);
    });

    it("`assistente_desligar` não mexe em cota, crédito, provedor nem slot", async () => {
      await dono.query(
        "update acervo.assistente_configuracao set ligado = true, cota_diaria_estudante = 7, credito_mensal_unidades = 99",
      );
      await dono.query("update acervo.assistente_provedor set ativo = true");
      await carga.query(`select ${DESLIGAR}`);
      const c = await admin.query(
        "select ligado, cota_diaria_estudante, credito_mensal_unidades::text as credito from acervo.assistente_configuracao",
      );
      expect(c.rows[0]).toEqual({ ligado: false, cota_diaria_estudante: 7, credito: "99" });
      const p = await admin.query("select ativo from acervo.assistente_provedor");
      expect(p.rows[0]?.ativo).toBe(true);
      await dono.query(
        "update acervo.assistente_configuracao set cota_diaria_estudante = 0, credito_mensal_unidades = 0",
      );
      await dono.query("update acervo.assistente_provedor set ativo = false");
    });
  });

  describe("idempotência e autoverificação", () => {
    const FOTO = `
      select c.relname, c.relacl::text as tabela,
             (select string_agg(a.attname || '=' || coalesce(a.attacl::text, ''), ';' order by a.attnum)
                from pg_attribute a where a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped) as colunas,
             c.relrowsecurity, c.relforcerowsecurity,
             (select count(*) from pg_policy p where p.polrelid = c.oid)::int as politicas
        from pg_class c
       where c.relnamespace = 'acervo'::regnamespace and c.relname like 'assistente\\_%' and c.relkind in ('r', 'p')
       order by 1`;
    const FOTO_FUNCOES = `
      select p.proname, p.proacl::text as acl, p.prosecdef, p.proconfig::text as config, pg_get_userbyid(p.proowner) as dono
        from pg_proc p where p.pronamespace = 'acervo'::regnamespace and p.proname like 'assistente\\_%' order by 1`;
    const DADOS = `
      select (select jsonb_agg(to_jsonb(t) order by t.id) from acervo.assistente_configuracao t) as config,
             (select jsonb_agg(to_jsonb(t) order by t.id) from acervo.assistente_provedor t) as provedor,
             (select jsonb_agg(to_jsonb(t) order by t.n) from acervo.assistente_slot t) as slots`;

    it("aplicar de novo não muda tabelas, privilégios, funções nem dados já gravados", async () => {
      // Um valor configurado depois da primeira aplicação sobrevive à reaplicação (`on conflict do nothing`, nunca `do update`).
      await dono.query(
        "update acervo.assistente_configuracao set cota_diaria_estudante = 5, credito_mensal_unidades = 1000",
      );
      await dono.query("update acervo.assistente_provedor set limite_rpm = 10, ativo = true");
      const antes = {
        tabelas: (await admin.query(FOTO)).rows,
        funcoes: (await admin.query(FOTO_FUNCOES)).rows,
        dados: (await admin.query(DADOS)).rows,
      };
      expect(antes.tabelas).toHaveLength(TABELAS.length);
      // Funções `assistente_*` do esquema (medidas no catálogo de um banco com todas as migrações; 0044, 0050, 0051, 0052 e 0053): por NOME, não por
      // contagem, para função nova ou perdida reprovar dizendo qual. Uma nova exige decisão consciente aqui.
      expect(antes.funcoes.map((f) => f.proname)).toEqual([
        "assistente_admin_ler_perguntas",
        "assistente_apagar_do_estudante",
        "assistente_apagar_vencidos",
        "assistente_aprovacao_existe",
        "assistente_definir_interruptor",
        "assistente_desligar",
        "assistente_exigir_conta",
        "assistente_registrar_aprovacao",
        "assistente_trava_conta",
      ]);
      // Reaplicar a 0044 à mão ressuscita a porta de dois argumentos (sem portão); a 0050 a remove de novo. A sequência é a de um banco novo.
      const texto0050 = readFileSync(MIGRACAO_0050, "utf8");
      await aplicar(texto);
      await aplicar(texto0050);
      await aplicar(texto);
      await aplicar(texto0050);
      expect({
        tabelas: (await admin.query(FOTO)).rows,
        funcoes: (await admin.query(FOTO_FUNCOES)).rows,
        dados: (await admin.query(DADOS)).rows,
      }).toEqual(antes);
      await dono.query(
        "update acervo.assistente_configuracao set cota_diaria_estudante = 0, credito_mensal_unidades = 0",
      );
      await dono.query("update acervo.assistente_provedor set limite_rpm = null, ativo = false");
    });

    // Cada caso concede o que não pode (ou tira o que deve ter), prova que a autoverificação falha alto com 42501 dizendo objeto e papel (nunca
    // valor) e desfaz. O bloco roda sozinho porque a migração inteira revogaria o grant antes de verificar. `papel: true`: a alteração vive
    // numa transação que nunca confirma (papel é global ao cluster, e os bancos de outros arquivos migram em paralelo).
    const CASOS: ReadonlyArray<{
      nome: string;
      conceder: string;
      desfazer: string;
      cita: RegExp;
      papel?: true;
    }> = [
      {
        nome: "o aplicativo lê uma tabela do livro",
        conceder: "grant select on acervo.assistente_slot to jnf_app",
        desfazer: "revoke all on acervo.assistente_slot from jnf_app",
        cita: /assistente_slot.*jnf_app|jnf_app.*assistente_slot/,
      },
      {
        nome: "o aplicativo escreve na configuração",
        conceder: "grant update on acervo.assistente_configuracao to jnf_app",
        desfazer: "revoke all on acervo.assistente_configuracao from jnf_app",
        cita: /assistente_configuracao.*jnf_app|jnf_app.*assistente_configuracao/,
      },
      {
        nome: "a carga escreve no livro",
        conceder: "grant insert on acervo.assistente_recusa to jnf_carga",
        desfazer: "revoke all on acervo.assistente_recusa from jnf_carga",
        cita: /assistente_recusa.*jnf_carga|jnf_carga.*assistente_recusa/,
      },
      {
        nome: "a carga lê uma coluna só",
        conceder: "grant select (provedor) on acervo.assistente_slot to jnf_carga",
        desfazer: "revoke all (provedor) on acervo.assistente_slot from jnf_carga",
        cita: /assistente_slot.*jnf_carga|jnf_carga.*assistente_slot/,
      },
      {
        nome: "o Assistente recebe DELETE no livro",
        conceder: "grant delete on acervo.assistente_uso_janela to jnf_assistente",
        desfazer: "revoke delete on acervo.assistente_uso_janela from jnf_assistente",
        cita: /assistente_uso_janela.*jnf_assistente|jnf_assistente.*assistente_uso_janela/,
      },
      {
        nome: "o Assistente recebe TRUNCATE",
        conceder: "grant truncate on acervo.assistente_slot to jnf_assistente",
        desfazer: "revoke truncate on acervo.assistente_slot from jnf_assistente",
        cita: /assistente_slot.*jnf_assistente|jnf_assistente.*assistente_slot/,
      },
      {
        nome: "o Assistente recebe REFERENCES numa coluna",
        conceder: "grant references (provedor) on acervo.assistente_slot to jnf_assistente",
        desfazer: "revoke references (provedor) on acervo.assistente_slot from jnf_assistente",
        cita: /assistente_slot.*jnf_assistente|jnf_assistente.*assistente_slot/,
      },
      {
        nome: "o Assistente escreve na configuração",
        conceder: "grant update on acervo.assistente_configuracao to jnf_assistente",
        desfazer: "revoke update on acervo.assistente_configuracao from jnf_assistente",
        cita: /assistente_configuracao.*jnf_assistente|jnf_assistente.*assistente_configuracao/,
      },
      {
        nome: "o Assistente escreve numa coluna do provedor",
        conceder: "grant update (ativo) on acervo.assistente_provedor to jnf_assistente",
        desfazer: "revoke update (ativo) on acervo.assistente_provedor from jnf_assistente",
        cita: /assistente_provedor.*jnf_assistente|jnf_assistente.*assistente_provedor/,
      },
      {
        nome: "o Assistente perde o UPDATE do livro (a matriz exige leitura e escrita)",
        conceder: "revoke update on acervo.assistente_slot from jnf_assistente",
        desfazer: "grant update on acervo.assistente_slot to jnf_assistente",
        cita: /assistente_slot.*jnf_assistente|jnf_assistente.*assistente_slot/,
      },
      {
        nome: "o público (PUBLIC) lê uma tabela, e o revoke por papel não o alcança",
        conceder: "grant select on acervo.assistente_recusa to public",
        desfazer: "revoke all on acervo.assistente_recusa from public",
        cita: /assistente_recusa/,
      },
      {
        nome: "o público (PUBLIC) recebe MAINTAIN",
        conceder: "grant maintain on acervo.assistente_slot to public",
        desfazer: "revoke maintain on acervo.assistente_slot from public",
        cita: /assistente_slot/,
      },
      {
        nome: "o Assistente recebe opção de repasse (grant option)",
        conceder: "grant select on acervo.assistente_slot to jnf_assistente with grant option",
        desfazer:
          "revoke all on acervo.assistente_slot from jnf_assistente; grant select, insert, update on acervo.assistente_slot to jnf_assistente",
        cita: /assistente_slot.*jnf_assistente|jnf_assistente.*assistente_slot/,
      },
      {
        nome: "a política de linha é ligada numa tabela (o Assistente passaria a não ler nada, em silêncio)",
        conceder: "alter table acervo.assistente_slot enable row level security",
        desfazer: "alter table acervo.assistente_slot disable row level security",
        cita: /assistente_slot/,
      },
      {
        nome: "nasce uma política numa tabela",
        conceder:
          "alter table acervo.assistente_slot enable row level security; create policy intrusa on acervo.assistente_slot for select to jnf_app using (true)",
        desfazer:
          "drop policy intrusa on acervo.assistente_slot; alter table acervo.assistente_slot disable row level security",
        cita: /assistente_slot/,
      },
      {
        nome: "o aplicativo vira dono de uma tabela",
        conceder: "alter table acervo.assistente_slot owner to jnf_app",
        desfazer: "alter table acervo.assistente_slot owner to jnf_migra",
        cita: /assistente_slot.*jnf_app|jnf_app.*assistente_slot/,
      },
      {
        nome: "o Assistente ganha uso do esquema privado (D-30)",
        conceder: "grant usage on schema privado to jnf_assistente",
        desfazer: "revoke all on schema privado from jnf_assistente",
        cita: /privado.*jnf_assistente|jnf_assistente.*privado/,
      },
      {
        nome: "o Assistente lê uma tabela do Mapa (D-30)",
        conceder: "grant select on acervo.mapa_pessoa to jnf_assistente",
        desfazer: "revoke all on acervo.mapa_pessoa from jnf_assistente",
        cita: /mapa_pessoa.*jnf_assistente|jnf_assistente.*mapa_pessoa/,
      },
      {
        nome: "o público (PUBLIC) executa a função do interruptor do Admin",
        conceder: `grant execute on function ${DEFINIR} to public`,
        desfazer: `revoke execute on function ${DEFINIR} from public`,
        cita: /assistente_definir_interruptor/,
      },
      {
        nome: "a carga executa a função do interruptor do Admin",
        conceder: `grant execute on function ${DEFINIR} to jnf_carga`,
        desfazer: `revoke execute on function ${DEFINIR} from jnf_carga`,
        cita: /assistente_definir_interruptor.*jnf_carga|jnf_carga.*assistente_definir_interruptor/,
      },
      {
        nome: "o Assistente executa a função de desligar",
        conceder: `grant execute on function ${DESLIGAR} to jnf_assistente`,
        desfazer: `revoke execute on function ${DESLIGAR} from jnf_assistente`,
        cita: /assistente_desligar.*jnf_assistente|jnf_assistente.*assistente_desligar/,
      },
      {
        nome: "o aplicativo executa a função de desligar",
        conceder: `grant execute on function ${DESLIGAR} to jnf_app`,
        desfazer: `revoke execute on function ${DESLIGAR} from jnf_app`,
        cita: /assistente_desligar.*jnf_app|jnf_app.*assistente_desligar/,
      },
      {
        nome: "a carga repassa a execução de desligar (grant option)",
        conceder: `grant execute on function ${DESLIGAR} to jnf_carga with grant option`,
        desfazer: `revoke all on function ${DESLIGAR} from jnf_carga; grant execute on function ${DESLIGAR} to jnf_carga`,
        cita: /assistente_desligar/,
      },
      {
        nome: "a carga perde a execução de desligar",
        conceder: `revoke execute on function ${DESLIGAR} from jnf_carga`,
        desfazer: `grant execute on function ${DESLIGAR} to jnf_carga`,
        cita: /assistente_desligar/,
      },
      {
        nome: "a função de desligar deixa de ser security definer",
        conceder: `alter function ${DESLIGAR} security invoker`,
        desfazer: `alter function ${DESLIGAR} security definer`,
        cita: /assistente_desligar/,
      },
      {
        nome: "a função do interruptor do Admin perde o search_path fixo",
        conceder: `alter function ${DEFINIR} set search_path = public`,
        desfazer: `alter function ${DEFINIR} set search_path = pg_catalog`,
        cita: /assistente_definir_interruptor/,
      },
      {
        nome: "o aplicativo é dono de uma função",
        conceder: `alter function ${DESLIGAR} owner to jnf_app`,
        desfazer: `alter function ${DESLIGAR} owner to jnf_migra`,
        cita: /assistente_desligar/,
      },
      {
        nome: "o Assistente pode assumir o papel da carga (SET ROLE), mesmo sem herdar privilégio",
        conceder: "grant jnf_carga to jnf_assistente with inherit false, set true",
        papel: true,
        desfazer: "revoke jnf_carga from jnf_assistente",
        cita: /jnf_assistente.*jnf_carga/,
      },
      {
        nome: "o aplicativo é membro do papel de migração",
        conceder: "grant jnf_migra to jnf_app with inherit false, set false",
        papel: true,
        desfazer: "revoke jnf_migra from jnf_app",
        cita: /jnf_app.*jnf_migra/,
      },
      {
        nome: "a carga ganha o atributo de ignorar a política de linha",
        conceder: "alter role jnf_carga bypassrls",
        papel: true,
        desfazer: "alter role jnf_carga nobypassrls",
        cita: /jnf_carga/,
      },
      {
        nome: "o aplicativo ganha o atributo de criar papéis",
        conceder: "alter role jnf_app createrole",
        papel: true,
        desfazer: "alter role jnf_app nocreaterole",
        cita: /jnf_app/,
      },
      {
        nome: "uma tabela do livro some (nada foi verificado)",
        conceder: "drop table acervo.assistente_recusa",
        papel: true,
        desfazer: "select 1",
        cita: /assistente_recusa|ausente/,
      },
    ];

    it("controle positivo: sem nada fora da matriz, o bloco sozinho passa", async () => {
      await expect(aplicar(blocoDeAutoverificacao(texto))).resolves.toBeUndefined();
    });

    it.each(CASOS)(
      "falha alto (42501) quando $nome",
      async ({ conceder, desfazer, cita, papel }) => {
        if (papel) {
          // A concessão mexe em papel, que é global ao cluster: com a trava de papéis, nenhum outro arquivo mexe no mesmo papel no meio.
          const erro = await comTravaDePapeis(banco?.url ?? "", async () => {
            const c = new pg.Client({ connectionString: banco?.url });
            await c.connect();
            try {
              await c.query("begin");
              await c.query(conceder);
              return await c.query(blocoDeAutoverificacao(texto)).then(
                () => null as { code?: string; message?: string } | null,
                (e: { code?: string; message?: string }) => e,
              );
            } finally {
              await c.query("rollback").catch(() => {});
              await c.end();
            }
          });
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
        // Depois de desfeito o bloco volta a passar: a falha era mesmo do que foi concedido.
        await expect(aplicar(blocoDeAutoverificacao(texto))).resolves.toBeUndefined();
      },
    );

    it("uma tabela assistente_* de outro plano não reprova a 0044 (escopo de propósito; a guarda dela é a matriz)", async () => {
      await dono.query("create table acervo.assistente_de_outro_plano (id integer primary key)");
      try {
        await expect(aplicar(texto)).resolves.toBeUndefined();
        // Plano 04-23a: reaplicar a 0044 ressuscitou a porta antiga; a 0050 a remove (a ordem de um banco novo).
        await aplicar(readFileSync(MIGRACAO_0050, "utf8"));
        // O privilégio padrão do bootstrap deu leitura ao aplicativo nela: é o que o harness da matriz reprova (privilegios.test.ts).
        const r = await admin.query(
          "select has_table_privilege('jnf_app', 'acervo.assistente_de_outro_plano', 'select') as tem",
        );
        expect(r.rows[0]?.tem).toBe(true);
      } finally {
        await dono.query("drop table if exists acervo.assistente_de_outro_plano");
      }
    });
  });
});
