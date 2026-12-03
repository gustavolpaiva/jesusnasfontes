import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { afterAll, afterEach, beforeAll, describe, expect, inject, it } from "vitest";
import { bootstrapPapeis } from "../../../scripts/db/bootstrap-papeis";
import { executarMigracoes } from "../../../scripts/db/migrar";
import { urlDoPapel } from "../../../src/db/url";
import {
  type BancoDeExecucao,
  criarBancoPreparado,
  removerBancoDeExecucao,
} from "../../support/banco-local";
import { prepararBanco } from "../../support/preparar-banco";
import { type CasoDeSessao, criarSessaoDeTeste } from "../../support/sessao-admin-banco";
import { CHAVE_DA_TRAVA_DE_PAPEIS, comTravaDePapeis } from "../../support/trava-de-papeis";

// Plano 04-23a (ASST-13; AD-07; T-04-63, T-04-65): o PORTÃO DO GABARITO NO BANCO. Ligar o Assistente é recusado pelo banco, e não pela
// tela, a menos que exista uma aprovação gravada para o MESMO (motor, modelo, versão de instruções) que o servidor informa; desligar nunca
// exige nada. Prova por execução em banco descartável local: o portão por triplete (com controle positivo em cada recusa), a ordem das
// checagens (a prova da sessão vem antes de tudo, e o pedido não aprende nada sobre aprovação), a função de registro (só a carga a
// executa; formato rígido; idempotente), os privilégios (nenhum papel da aplicação toca a tabela), a idempotência da migração e a
// autoverificação, que reprova cada privilégio fora da matriz. Só banco descartável local: o teste não roda no Neon. Dado sintético.
//
// Ferramenta de mutantes: com PORTAO_MIGRACOES_DIR apontando para uma cópia da pasta de migrações (fora do repositório), o banco do teste e o
// texto lido da 0050 vêm dela. Sem a variável, tudo vem de db/migrations.

const emNeon = () => inject("alvoBanco") === "neon";
const RAIZ = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const PASTA_PADRAO = path.join(RAIZ, "db", "migrations");
const PASTA = process.env.PORTAO_MIGRACOES_DIR ?? PASTA_PADRAO;
const ARQUIVO = "0050_acervo_assistente_aprovacao.sql";

const DEFINIR_NOVA = "acervo.assistente_definir_interruptor(uuid, boolean, text, text, text)";
const DEFINIR_ANTIGA = "acervo.assistente_definir_interruptor(uuid, boolean)";
const REGISTRAR =
  "acervo.assistente_registrar_aprovacao(text, text, text, text, text, text, text, jsonb)";
const DESLIGAR = "acervo.assistente_desligar()";

const H = (c: string, n = 64) => c.repeat(n);
const TRIO = { motor: "cloudflare-workers-ai", modelo: "@cf/exemplo/modelo-a", versao: H("a") };

type Aprovacao = {
  motor: string | null;
  modelo: string | null;
  versao: string | null;
  execucao: string | null;
  commit: string | null;
  criterios: string | null;
  acervo: string | null;
  metricas: string | null;
};
const VALIDA: Aprovacao = {
  motor: TRIO.motor,
  modelo: TRIO.modelo,
  versao: TRIO.versao,
  execucao: H("e"),
  commit: H("c", 40),
  criterios: H("d"),
  acervo: H("f"),
  metricas: JSON.stringify({ corretas: 28, recusas: 9, perguntas: 40 }),
};

const codigoDe = (erro: unknown) => (erro as { code?: string }).code;
const falha = (fn: () => Promise<unknown>) => fn().then(() => undefined, codigoDe);
const erroDe = (fn: () => Promise<unknown>) =>
  fn().then(
    () => null,
    (e: { code?: string; message?: string }) => e,
  );

/** O bloco `do $$ … $$;` final da migração (a autoverificação), para rodá-lo sozinho. */
function blocoDeAutoverificacao(texto: string): string {
  const i = texto.lastIndexOf("do $$");
  if (i < 0) throw new Error("a migração 0050 não tem o bloco de autoverificação");
  return texto.slice(i);
}

describe.skipIf(emNeon())("portão do gabarito no banco (migração 0050; ASST-13)", () => {
  let banco: BancoDeExecucao | undefined;
  let env: Record<string, string>;
  let admin: pg.Client;
  let dono: pg.Client;
  let app: pg.Client;
  let carga: pg.Client;
  let assistente: pg.Client;
  let texto: string;
  const sessoes = {} as Record<CasoDeSessao, string>;
  const admMfa = () => sessoes["admin-com-segundo-fator"] as string;

  const conectar = async (papel: "migra" | "carga" | "app" | "assistente") => {
    const c = new pg.Client({ connectionString: urlDoPapel(papel, { agrupada: false }, env) });
    await c.connect();
    return c;
  };

  const preparar = async (b: BancoDeExecucao): Promise<Record<string, string>> => {
    if (!process.env.PORTAO_MIGRACOES_DIR) return prepararBanco(b);
    // Só para mutantes: o mesmo preparo de `prepararBanco`, com as migrações da cópia.
    const endereco = new URL(b.url);
    const senha = () => randomBytes(18).toString("hex");
    const e: Record<string, string> = {
      NEON_HOST: endereco.host,
      NEON_DATABASE: b.nome,
      JNF_APP_PASSWORD: senha(),
      JNF_MIGRA_PASSWORD: senha(),
      JNF_CARGA_PASSWORD: senha(),
      JNF_ASSISTENTE_PASSWORD: senha(),
      DATABASE_URL_OWNER: b.url,
    };
    const trava = new pg.Client({ connectionString: new URL("/postgres", b.url).toString() });
    await trava.connect();
    try {
      await trava.query("select pg_advisory_lock(hashtext($1))", [CHAVE_DA_TRAVA_DE_PAPEIS]);
      await bootstrapPapeis(b.url, {
        app: e.JNF_APP_PASSWORD as string,
        migra: e.JNF_MIGRA_PASSWORD as string,
        carga: e.JNF_CARGA_PASSWORD as string,
        assistente: e.JNF_ASSISTENTE_PASSWORD as string,
      });
    } finally {
      await trava.end();
    }
    await executarMigracoes({
      url: urlDoPapel("migra", { agrupada: false }, e),
      ambiente: "dev",
      pasta: PASTA,
      aviso: () => {},
    });
    return e;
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

  /** Liga ou desliga pela porta do aplicativo, com o triplete que o servidor informa. */
  const definir = (
    c: pg.Client,
    sessao: string | null,
    ligado: boolean | null,
    motor: string | null = null,
    modelo: string | null = null,
    versao: string | null = null,
  ) =>
    c.query(
      "select acervo.assistente_definir_interruptor($1::uuid, $2::boolean, $3::text, $4::text, $5::text)",
      [sessao, ligado, motor, modelo, versao],
    );
  const ligarComTrio = (sessao: string | null = admMfa()) =>
    definir(app, sessao, true, TRIO.motor, TRIO.modelo, TRIO.versao);

  const registrar = (c: pg.Client, o: Partial<Aprovacao> = {}) => {
    const a = { ...VALIDA, ...o };
    return c.query<{ r: boolean | null }>(
      "select acervo.assistente_registrar_aprovacao($1::text, $2::text, $3::text, $4::text, $5::text, $6::text, $7::text, $8::jsonb) as r",
      [a.motor, a.modelo, a.versao, a.execucao, a.commit, a.criterios, a.acervo, a.metricas],
    );
  };

  const ligadoAgora = async () =>
    (await admin.query<{ ligado: boolean }>("select ligado from acervo.assistente_configuracao"))
      .rows[0]?.ligado;
  const aprovacoes = async () =>
    (
      await admin.query(
        "select * from acervo.assistente_aprovacao order by motor, modelo, versao_instrucoes",
      )
    ).rows;
  const configuracao = async () =>
    (await admin.query("select * from acervo.assistente_configuracao")).rows[0];

  beforeAll(async () => {
    const preparado = await criarBancoPreparado(preparar);
    banco = preparado.banco;
    env = preparado.env;
    admin = new pg.Client({ connectionString: banco.url });
    await admin.connect();
    dono = await conectar("migra");
    app = await conectar("app");
    carga = await conectar("carga");
    assistente = await conectar("assistente");
    texto = readFileSync(path.join(PASTA, ARQUIVO), "utf8");
    for (const caso of [
      "admin-com-segundo-fator",
      "admin-sem-segundo-fator",
      "estudante",
      "geracao-antiga",
      "sessao-vencida",
    ] as const) {
      sessoes[caso] = (await criarSessaoDeTeste(admin, caso)).sessaoId;
    }
  }, 180_000);

  afterEach(async () => {
    // Estado de partida de cada teste: desligado, sem aprovação, nada configurado.
    await app.query("rollback").catch(() => {});
    await dono.query("update acervo.assistente_configuracao set ligado = false");
    await dono.query("delete from acervo.assistente_aprovacao");
  });

  afterAll(async () => {
    for (const c of [admin, dono, app, carga, assistente]) await c?.end().catch(() => {});
    if (banco) await removerBancoDeExecucao(banco.nome);
  });

  describe("o portão: ligar só com aprovação do MESMO triplete", () => {
    it("sem aprovação nenhuma: ligar levanta AP001 e o Assistente continua desligado", async () => {
      expect(await falha(() => ligarComTrio())).toBe("AP001");
      expect(await ligadoAgora()).toBe(false);
    });

    it("controle positivo: com a aprovação do mesmo motor, modelo e versão, liga", async () => {
      expect((await registrar(carga)).rows[0]?.r).toBe(true);
      await ligarComTrio();
      expect(await ligadoAgora()).toBe(true);
    });

    it.each([
      { campo: "outro motor", trio: [`${TRIO.motor}-b`, TRIO.modelo, TRIO.versao] },
      { campo: "outro modelo", trio: [TRIO.motor, "@cf/exemplo/modelo-b", TRIO.versao] },
      { campo: "outra versão de instruções", trio: [TRIO.motor, TRIO.modelo, H("b")] },
      { campo: "versão com maiúsculas", trio: [TRIO.motor, TRIO.modelo, H("A")] },
      { campo: "versão com espaço no fim", trio: [TRIO.motor, TRIO.modelo, `${TRIO.versao} `] },
      {
        campo: "modelo com maiúscula trocada",
        trio: [TRIO.motor, "@cf/Exemplo/modelo-a", TRIO.versao],
      },
      { campo: "motor vazio", trio: ["", TRIO.modelo, TRIO.versao] },
      { campo: "modelo vazio", trio: [TRIO.motor, "", TRIO.versao] },
      { campo: "versão vazia", trio: [TRIO.motor, TRIO.modelo, ""] },
    ])("com aprovação de um triplete, ligar com $campo leva AP001", async ({ trio }) => {
      await registrar(carga);
      const [motor, modelo, versao] = trio as [string, string, string];
      expect(await falha(() => definir(app, admMfa(), true, motor, modelo, versao))).toBe("AP001");
      expect(await ligadoAgora()).toBe(false);
      // Controle positivo no mesmo estado: o triplete aprovado continua ligando.
      await ligarComTrio();
      expect(await ligadoAgora()).toBe(true);
    });

    it("aprovar um modelo não aprova outro nem outra versão: cada triplete é independente", async () => {
      await registrar(carga, { modelo: "@cf/exemplo/modelo-b", versao: H("b") });
      expect(await falha(() => ligarComTrio())).toBe("AP001");
      await registrar(carga);
      await ligarComTrio();
      expect(await ligadoAgora()).toBe(true);
    });

    it("a aprovação é lida a cada pedido: apagada a aprovação (pelo dono), ligar volta a ser recusado", async () => {
      await registrar(carga);
      await ligarComTrio();
      await dono.query("update acervo.assistente_configuracao set ligado = false");
      await dono.query("delete from acervo.assistente_aprovacao");
      expect(await falha(() => ligarComTrio())).toBe("AP001");
      expect(await ligadoAgora()).toBe(false);
    });

    it("o texto do AP001 é fixo e não ecoa o que o servidor informou", async () => {
      const sentinela = "sentinela-do-modelo-9f3a";
      const e = await erroDe(() =>
        definir(app, admMfa(), true, "motor-sentinela-7c1", `@cf/${sentinela}`, H("9")),
      );
      expect(e?.code).toBe("AP001");
      expect(e?.message ?? "").not.toContain(sentinela);
      expect(e?.message ?? "").not.toContain("sentinela");
      expect(e?.message ?? "").not.toContain(H("9"));
    });

    it("ligar não muda nada além de `ligado` (cota, crédito e provedor intactos)", async () => {
      await dono.query(
        "update acervo.assistente_configuracao set cota_diaria_estudante = 7, credito_mensal_unidades = 123",
      );
      await registrar(carga);
      const antes = await configuracao();
      await ligarComTrio();
      expect(await configuracao()).toEqual({ ...antes, ligado: true });
      await dono.query(
        "update acervo.assistente_configuracao set cota_diaria_estudante = 0, credito_mensal_unidades = 0",
      );
    });
  });

  describe("a ordem das checagens", () => {
    it.each(["admin-sem-segundo-fator", "estudante", "geracao-antiga", "sessao-vencida"] as const)(
      "a sessão %s leva 42501 ANTES de qualquer outra coisa: nem AP001, nem 22023, nem 0A000",
      async (caso) => {
        const s = sessoes[caso];
        expect(await falha(() => definir(app, s, true, TRIO.motor, TRIO.modelo, TRIO.versao))).toBe(
          "42501",
        );
        // Sem aprovação e com campos nulos: o pedido não aprende nada sobre aprovação nem sobre os campos.
        expect(await falha(() => definir(app, s, true))).toBe("42501");
        expect(await falha(() => definir(app, s, null))).toBe("42501");
        await app.query("begin isolation level repeatable read");
        try {
          expect(
            await falha(() => definir(app, s, true, TRIO.motor, TRIO.modelo, TRIO.versao)),
          ).toBe("42501");
        } finally {
          await app.query("rollback");
        }
        expect(await ligadoAgora()).toBe(false);
      },
    );

    it("sem sessão e com sessão inexistente: 42501, com ou sem aprovação gravada", async () => {
      for (const aprovada of [false, true]) {
        if (aprovada) await registrar(carga);
        expect(await falha(() => ligarComTrio(null))).toBe("42501");
        expect(await falha(() => ligarComTrio("00000000-0000-4000-8000-0000000000dd"))).toBe(
          "42501",
        );
      }
      expect(await ligadoAgora()).toBe(false);
    });

    it("com a sessão certa, a leitura confirmada vem depois da sessão e antes do resto (0A000)", async () => {
      // Sem aprovação (AP001 seria o próximo), com campos nulos (22023 seria o próximo) e com valor nulo (22023): todos 0A000.
      // Uma transação por pedido: o erro aborta a transação.
      for (const pedido of [
        () => ligarComTrio(),
        () => definir(app, admMfa(), true),
        () => definir(app, admMfa(), null),
      ]) {
        await app.query("begin isolation level repeatable read");
        try {
          expect(await falha(pedido)).toBe("0A000");
        } finally {
          await app.query("rollback");
        }
      }
      expect(await ligadoAgora()).toBe(false);
    });

    it("sem a linha de configuração (só o dono do banco a apaga), ligar e desligar levam 55000", async () => {
      await registrar(carga);
      await dono.query("delete from acervo.assistente_configuracao");
      try {
        expect(await falha(() => ligarComTrio())).toBe("55000");
        expect(await falha(() => definir(app, admMfa(), false))).toBe("55000");
      } finally {
        await dono.query(
          "insert into acervo.assistente_configuracao (id, ligado, cota_diaria_estudante, credito_mensal_unidades) values (true, false, 0, 0)",
        );
      }
      expect(await ligadoAgora()).toBe(false);
    });

    it("valor nulo é pedido inválido (22023), com ou sem triplete, e nada muda", async () => {
      expect(await falha(() => definir(app, admMfa(), null))).toBe("22023");
      expect(
        await falha(() => definir(app, admMfa(), null, TRIO.motor, TRIO.modelo, TRIO.versao)),
      ).toBe("22023");
      expect(await ligadoAgora()).toBe(false);
    });

    it("ligar com qualquer dos três campos nulos é 22023, mesmo com a aprovação gravada (e nunca AP001)", async () => {
      await registrar(carga);
      const m = TRIO.motor;
      const o = TRIO.modelo;
      const v = TRIO.versao;
      for (const [a, b, c] of [
        [null, o, v],
        [m, null, v],
        [m, o, null],
        [null, null, v],
        [m, null, null],
        [null, o, null],
        [null, null, null],
      ] as const) {
        expect(await falha(() => definir(app, admMfa(), true, a, b, c))).toBe("22023");
      }
      // Ligar sem passar campo nenhum (a forma antiga, de dois argumentos) também não liga.
      expect(
        await falha(() =>
          app.query("select acervo.assistente_definir_interruptor($1::uuid, true)", [admMfa()]),
        ),
      ).toBe("22023");
      expect(await ligadoAgora()).toBe(false);
    });
  });

  describe("desligar nunca exige nada (T-04-65)", () => {
    it.each([
      { nome: "sem aprovação e com os três campos nulos", trio: [null, null, null] },
      { nome: "com campos que não casam com nada", trio: ["x", "y", "z"] },
      { nome: "com campos em branco", trio: ["", "", ""] },
      { nome: "com o triplete aprovado", trio: [TRIO.motor, TRIO.modelo, TRIO.versao] },
    ] as const)("estando ligado, desliga $nome", async ({ trio }) => {
      await dono.query("update acervo.assistente_configuracao set ligado = true");
      await definir(app, admMfa(), false, trio[0], trio[1], trio[2]);
      expect(await ligadoAgora()).toBe(false);
    });

    it("desligar com aprovação gravada e sem ela dá o mesmo resultado, e a forma de dois argumentos desliga", async () => {
      for (const aprovada of [false, true]) {
        if (aprovada) await registrar(carga);
        await dono.query("update acervo.assistente_configuracao set ligado = true");
        await app.query("select acervo.assistente_definir_interruptor($1::uuid, false)", [
          admMfa(),
        ]);
        expect(await ligadoAgora()).toBe(false);
      }
    });

    it("desligar continua exigindo Admin com segundo fator pela porta do aplicativo (42501 e segue ligado)", async () => {
      await dono.query("update acervo.assistente_configuracao set ligado = true");
      for (const caso of [
        "admin-sem-segundo-fator",
        "estudante",
        "geracao-antiga",
        "sessao-vencida",
      ] as const) {
        expect(await falha(() => definir(app, sessoes[caso], false))).toBe("42501");
      }
      expect(await falha(() => definir(app, null, false))).toBe("42501");
      expect(await ligadoAgora()).toBe(true);
    });

    it("desligar estando já desligado não falha e não muda nada", async () => {
      const antes = await configuracao();
      await definir(app, admMfa(), false);
      expect(await configuracao()).toEqual(antes);
    });

    it("`assistente_desligar()` da carga segue desligando sem sessão, devolve o valor anterior e NUNCA liga", async () => {
      // Já desligado, com aprovação gravada: não liga.
      await registrar(carga);
      const jaDesligado = await carga.query<{ r: boolean }>(`select ${DESLIGAR} as r`);
      expect(jaDesligado.rows[0]?.r).toBe(false);
      expect(await ligadoAgora()).toBe(false);
      await dono.query("update acervo.assistente_configuracao set ligado = true");
      const estavaLigado = await carga.query<{ r: boolean }>(`select ${DESLIGAR} as r`);
      expect(estavaLigado.rows[0]?.r).toBe(true);
      expect(await ligadoAgora()).toBe(false);
    });

    it("quem não é o aplicativo não executa a porta do interruptor, nem para desligar (42501)", async () => {
      await dono.query("update acervo.assistente_configuracao set ligado = true");
      expect(await falha(() => definir(carga, admMfa(), false))).toBe("42501");
      expect(await falha(() => definir(assistente, admMfa(), false))).toBe("42501");
      expect(await ligadoAgora()).toBe(true);
    });
  });

  describe("nenhum atalho: só a função do aplicativo liga", () => {
    it.each([
      ["aplicativo", () => app],
      ["carga", () => carga],
      ["assistente", () => assistente],
    ] as const)(
      "o papel %s não escreve a configuração direto (42501) e o Assistente segue desligado",
      async (_nome, quem) => {
        const c = quem();
        for (const sql of [
          "update acervo.assistente_configuracao set ligado = true",
          "update acervo.assistente_configuracao set ligado = true where id = true",
          "insert into acervo.assistente_configuracao (id, ligado) values (false, true)",
          "delete from acervo.assistente_configuracao",
        ]) {
          expect(await falha(() => c.query(sql)), sql).toBe("42501");
        }
        expect(await ligadoAgora()).toBe(false);
      },
    );

    it("a assinatura antiga de dois argumentos não existe mais, e ligar pelo atalho de dois argumentos não liga", async () => {
      const r = await admin.query<{ antiga: string | null; nova: string | null }>(
        `select to_regprocedure('${DEFINIR_ANTIGA}')::text as antiga, to_regprocedure('${DEFINIR_NOVA}')::text as nova`,
      );
      expect(r.rows[0]?.antiga).toBeNull();
      expect(r.rows[0]?.nova).not.toBeNull();
      await registrar(carga);
      expect(
        await falha(() =>
          app.query("select acervo.assistente_definir_interruptor($1::uuid, true)", [admMfa()]),
        ),
      ).toBe("22023");
      expect(await ligadoAgora()).toBe(false);
    });

    it("contrato publicado: a assinatura da porta e do registro, com três defaults só na porta", async () => {
      const r = await admin.query<{ nome: string; args: string; ret: string; defaults: number }>(
        `select p.proname as nome, pg_get_function_arguments(p.oid) as args,
                pg_get_function_result(p.oid) as ret, p.pronargdefaults::int as defaults
           from pg_proc p
          where p.pronamespace = 'acervo'::regnamespace
            and p.proname in ('assistente_definir_interruptor', 'assistente_registrar_aprovacao')
          order by 1`,
      );
      expect(r.rows).toEqual([
        {
          nome: "assistente_definir_interruptor",
          args: "p_sessao uuid, p_ligado boolean, p_motor text DEFAULT NULL::text, p_modelo text DEFAULT NULL::text, p_versao_instrucoes text DEFAULT NULL::text",
          ret: "void",
          defaults: 3,
        },
        {
          nome: "assistente_registrar_aprovacao",
          args: "p_motor text, p_modelo text, p_versao_instrucoes text, p_execucao_sha256 text, p_criterios_commit text, p_criterios_sha256 text, p_acervo_identidade text, p_metricas jsonb",
          ret: "boolean",
          defaults: 0,
        },
      ]);
    });
  });

  describe("o registro da aprovação (só a carga, formato rígido, idempotente)", () => {
    it("grava a linha com os campos informados, devolve true, e `aprovada_em` e `id` nascem do banco", async () => {
      expect((await registrar(carga)).rows[0]?.r).toBe(true);
      const linhas = await aprovacoes();
      expect(linhas).toHaveLength(1);
      expect(linhas[0]).toMatchObject({
        motor: VALIDA.motor,
        modelo: VALIDA.modelo,
        versao_instrucoes: VALIDA.versao,
        execucao_sha256: VALIDA.execucao,
        criterios_commit: VALIDA.commit,
        criterios_sha256: VALIDA.criterios,
        acervo_identidade: VALIDA.acervo,
        metricas: { corretas: 28, recusas: 9, perguntas: 40 },
      });
      expect(linhas[0]?.id).toMatch(/^[0-9a-f-]{36}$/);
      expect(linhas[0]?.aprovada_em).toBeInstanceOf(Date);
    });

    it("aceita hash de commit de 40 e de 64 hexadecimais, e métricas vazias", async () => {
      await registrar(carga, { commit: H("1", 40) });
      await registrar(carga, { versao: H("b"), commit: H("2") });
      await registrar(carga, { versao: H("c"), metricas: "{}" });
      expect(await aprovacoes()).toHaveLength(3);
    });

    it("repetir o mesmo triplete devolve false, não duplica e NÃO altera a primeira (mesmo com dados diferentes)", async () => {
      expect((await registrar(carga)).rows[0]?.r).toBe(true);
      const primeira = await aprovacoes();
      const outra = await registrar(carga, {
        execucao: H("1"),
        criterios: H("2"),
        acervo: H("3"),
        commit: H("4", 40),
        metricas: JSON.stringify({ corretas: 1 }),
      });
      expect(outra.rows[0]?.r).toBe(false);
      expect(await aprovacoes()).toEqual(primeira);
    });

    it("registros simultâneos do mesmo triplete: uma linha só, um true só (sem erro de unicidade)", async () => {
      const extras = await Promise.all([conectar("carga"), conectar("carga"), conectar("carga")]);
      try {
        const rs = await Promise.all([carga, ...extras].map((c) => registrar(c)));
        const trues = rs.filter((r) => r.rows[0]?.r === true).length;
        expect(trues).toBe(1);
        expect(await aprovacoes()).toHaveLength(1);
      } finally {
        await Promise.all(extras.map((c) => c.end()));
      }
    });

    const RECUSAS: ReadonlyArray<[string, Partial<Aprovacao>]> = [
      ["motor nulo", { motor: null }],
      ["motor vazio", { motor: "" }],
      ["motor com maiúscula", { motor: "Cloudflare" }],
      ["motor com espaço", { motor: "cloudflare workers" }],
      ["motor com barra", { motor: "cloudflare/ai" }],
      ["motor com mais de 80 caracteres", { motor: "a".repeat(81) }],
      ["motor com quebra de linha no fim", { motor: "cloudflare\n" }],
      ["modelo nulo", { modelo: null }],
      ["modelo vazio", { modelo: "" }],
      ["modelo com espaço", { modelo: "@cf/um modelo" }],
      ["modelo com quebra de linha", { modelo: "@cf/modelo\nb" }],
      ["modelo com acento", { modelo: "@cf/modélo" }],
      ["modelo com mais de 200 caracteres", { modelo: "m".repeat(201) }],
      ["versão nula", { versao: null }],
      ["versão com 63 hexadecimais", { versao: H("a", 63) }],
      ["versão com 65 hexadecimais", { versao: H("a", 65) }],
      ["versão com maiúscula", { versao: H("A") }],
      ["versão que não é hexadecimal", { versao: H("g") }],
      ["versão com quebra de linha no fim", { versao: `${H("a", 63)}\n` }],
      ["execução nula", { execucao: null }],
      ["execução com 63 hexadecimais", { execucao: H("e", 63) }],
      ["execução com maiúscula", { execucao: H("E") }],
      ["execução com quebra de linha no fim", { execucao: `${H("e", 63)}\n` }],
      ["commit dos critérios nulo", { commit: null }],
      ["commit dos critérios com 39 hexadecimais", { commit: H("c", 39) }],
      ["commit dos critérios com 41 hexadecimais", { commit: H("c", 41) }],
      ["commit dos critérios com maiúscula", { commit: H("C", 40) }],
      ["commit dos critérios curto", { commit: "abc1234" }],
      ["hash dos critérios nulo", { criterios: null }],
      ["hash dos critérios com 63", { criterios: H("d", 63) }],
      ["hash dos critérios com maiúscula", { criterios: H("D") }],
      ["identidade do Acervo nula", { acervo: null }],
      ["identidade do Acervo com 63", { acervo: H("f", 63) }],
      ["identidade do Acervo com maiúscula", { acervo: H("F") }],
      ["métricas nulas", { metricas: null }],
      ["métricas em lista", { metricas: "[1,2]" }],
      ["métricas em texto", { metricas: '"pergunta do estudante"' }],
      ["métricas em número", { metricas: "5" }],
      ["métrica de texto", { metricas: '{"corretas":"28"}' }],
      [
        "métrica de texto longo (pergunta)",
        { metricas: JSON.stringify({ corretas: "o que Jesus quis dizer com isso, em português" }) },
      ],
      ["métrica booleana", { metricas: '{"corretas":true}' }],
      ["métrica nula", { metricas: '{"corretas":null}' }],
      ["métrica em objeto", { metricas: '{"corretas":{"a":1}}' }],
      ["métrica em lista", { metricas: '{"corretas":[1]}' }],
      ["métrica negativa", { metricas: '{"corretas":-1}' }],
      ["métrica acima de 10^12", { metricas: '{"corretas":1000000000001}' }],
      ["nome de métrica com maiúscula", { metricas: '{"Corretas":1}' }],
      ["nome de métrica com espaço", { metricas: '{"o que e isso":1}' }],
      ["nome de métrica começando por dígito", { metricas: '{"1corretas":1}' }],
      [
        "nome de métrica com mais de 60 caracteres",
        { metricas: JSON.stringify({ [`m${"a".repeat(60)}`]: 1 }) },
      ],
      [
        "mais de 32 métricas",
        {
          metricas: JSON.stringify(
            Object.fromEntries(Array.from({ length: 33 }, (_, i) => [`m${i}`, i])),
          ),
        },
      ],
    ];

    it.each(RECUSAS)(
      "recusa %s com 22023, sem gravar nada e sem ecoar o valor",
      async (_nome, o) => {
        const e = await erroDe(() => registrar(carga, o));
        expect(e?.code).toBe("22023");
        expect(await aprovacoes()).toHaveLength(0);
      },
    );

    it("o texto de recusa é fixo: nenhum valor recebido aparece na mensagem", async () => {
      const sentinela = "SENTINELA-do-valor-3b7d";
      for (const o of [
        { motor: sentinela },
        { modelo: `${sentinela} com espaço` },
        { versao: sentinela },
        { execucao: sentinela },
        { commit: sentinela },
        { criterios: sentinela },
        { acervo: sentinela },
        { metricas: JSON.stringify({ [sentinela]: 1 }) },
        { metricas: JSON.stringify({ corretas: sentinela }) },
      ] as Partial<Aprovacao>[]) {
        const e = await erroDe(() => registrar(carga, o));
        expect(e?.code).toBe("22023");
        expect((e?.message ?? "").toLowerCase()).not.toContain(sentinela.toLowerCase());
      }
    });

    it("o formato também vale na tabela (o dono do banco não grava fora do formato)", async () => {
      const base = (campo: string, valor: string) => {
        const colunas: Record<string, string> = {
          motor: "'cloudflare-workers-ai'",
          modelo: "'@cf/exemplo/modelo-a'",
          versao_instrucoes: `'${H("a")}'`,
          execucao_sha256: `'${H("e")}'`,
          criterios_commit: `'${H("c", 40)}'`,
          criterios_sha256: `'${H("d")}'`,
          acervo_identidade: `'${H("f")}'`,
          metricas: `'{"corretas":1}'::jsonb`,
        };
        colunas[campo] = valor;
        return `insert into acervo.assistente_aprovacao (${Object.keys(colunas).join(", ")}) values (${Object.values(colunas).join(", ")})`;
      };
      for (const [campo, valor] of [
        ["motor", "'MAIUSCULO'"],
        ["modelo", "''"],
        ["versao_instrucoes", "'abc'"],
        ["execucao_sha256", `'${H("E")}'`],
        ["criterios_commit", "'abc'"],
        ["criterios_sha256", "'abc'"],
        ["acervo_identidade", "'abc'"],
        ["metricas", "'[1]'::jsonb"],
      ] as const) {
        expect(await falha(() => dono.query(base(campo, valor))), campo).toBe("23514");
      }
      await dono.query(base("motor", "'cloudflare-workers-ai'"));
      expect(await falha(() => dono.query(base("motor", "'cloudflare-workers-ai'")))).toBe("23505");
    });

    it("o aplicativo e o Assistente não executam o registro; só a carga (42501, nada gravado)", async () => {
      expect(await falha(() => registrar(app))).toBe("42501");
      expect(await falha(() => registrar(assistente))).toBe("42501");
      expect(await aprovacoes()).toHaveLength(0);
      // Controle positivo: a carga executa e grava.
      expect((await registrar(carga)).rows[0]?.r).toBe(true);
    });
  });

  describe("privilégios: nenhum papel da aplicação toca a tabela (matriz: app, carga e assistente = nenhum)", () => {
    const SQLS = [
      "select * from acervo.assistente_aprovacao",
      "select id from acervo.assistente_aprovacao",
      "select count(*) from acervo.assistente_aprovacao",
      `insert into acervo.assistente_aprovacao (motor, modelo, versao_instrucoes, execucao_sha256, criterios_commit, criterios_sha256, acervo_identidade, metricas) values ('a', 'b', '${H("a")}', '${H("a")}', '${H("a", 40)}', '${H("a")}', '${H("a")}', '{}')`,
      "update acervo.assistente_aprovacao set motor = 'x'",
      "delete from acervo.assistente_aprovacao",
      "truncate acervo.assistente_aprovacao",
    ];
    it.each([
      ["aplicativo", () => app],
      ["carga", () => carga],
      ["assistente", () => assistente],
    ] as const)("o papel %s leva 42501 em toda operação direta na tabela", async (_nome, quem) => {
      await registrar(carga);
      const antes = await aprovacoes();
      for (const sql of SQLS) {
        expect(await falha(() => quem().query(sql)), sql).toBe("42501");
      }
      expect(await aprovacoes()).toEqual(antes);
    });

    it("controle positivo: a carga registrou pela função e o dono do banco lê a linha", async () => {
      await registrar(carga);
      const r = await dono.query("select count(*)::int as n from acervo.assistente_aprovacao");
      expect(r.rows[0]?.n).toBe(1);
    });

    it("ninguém além do dono aparece no ACL da tabela, nem do PUBLIC, e a tabela não tem política de linha", async () => {
      const r = await admin.query<{ quem: string }>(
        `select case when a.grantee = 0 then 'PUBLIC' else a.grantee::regrole::text end as quem
           from pg_class c, aclexplode(coalesce(c.relacl, acldefault('r', c.relowner))) a
          where c.oid = 'acervo.assistente_aprovacao'::regclass
          union
         select case when a.grantee = 0 then 'PUBLIC' else a.grantee::regrole::text end
           from pg_attribute at, aclexplode(at.attacl) a
          where at.attrelid = 'acervo.assistente_aprovacao'::regclass and at.attacl is not null`,
      );
      expect(r.rows.map((l) => l.quem)).toEqual(["jnf_migra"]);
      const p = await admin.query(
        `select c.relrowsecurity, c.relforcerowsecurity, (select count(*) from pg_policy where polrelid = c.oid)::int as n
           from pg_class c where c.oid = 'acervo.assistente_aprovacao'::regclass`,
      );
      expect(p.rows[0]).toEqual({ relrowsecurity: false, relforcerowsecurity: false, n: 0 });
    });

    it("cada função é security definer, de search_path fixo, de dono que não é papel da aplicação, e só o papel previsto executa", async () => {
      const r = await admin.query<{
        f: string;
        sec: boolean;
        cfg: string;
        dono: string;
        quem: string[];
      }>(
        `select p.oid::regprocedure::text as f, p.prosecdef as sec, p.proconfig::text as cfg, pg_get_userbyid(p.proowner) as dono,
                (select coalesce(array_agg(case when a.grantee = 0 then 'PUBLIC' else a.grantee::regrole::text end order by 1), '{}')
                   from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
                  where a.grantee <> p.proowner) as quem
           from pg_proc p
          where p.pronamespace = 'acervo'::regnamespace
            and p.proname in ('assistente_definir_interruptor', 'assistente_registrar_aprovacao', 'assistente_desligar')
          order by 1`,
      );
      const semEspaco = (t: string) => t.replace(/ /g, "");
      const por = Object.fromEntries(r.rows.map((l) => [semEspaco(l.f), l]));
      for (const l of r.rows) {
        expect(l.sec, l.f).toBe(true);
        expect(l.cfg, l.f).toBe("{search_path=pg_catalog}");
        expect(l.dono, l.f).toBe("jnf_migra");
      }
      expect(por[semEspaco(DEFINIR_NOVA)]?.quem).toEqual(["jnf_app"]);
      expect(por[semEspaco(REGISTRAR)]?.quem).toEqual(["jnf_carga"]);
      expect(por[semEspaco(DESLIGAR)]?.quem).toEqual(["jnf_carga"]);
      expect(r.rows).toHaveLength(3);
    });
  });

  describe("idempotência e autoverificação", () => {
    const FOTO = `
      select c.relname, c.relacl::text as tabela,
             (select string_agg(a.attname || '=' || coalesce(a.attacl::text, ''), ';' order by a.attnum)
                from pg_attribute a where a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped) as colunas,
             c.relrowsecurity, c.relforcerowsecurity,
             (select count(*) from pg_policy p where p.polrelid = c.oid)::int as politicas,
             (select string_agg(co.conname || ':' || pg_get_constraintdef(co.oid), ';' order by co.conname)
                from pg_constraint co where co.conrelid = c.oid) as restricoes
        from pg_class c
       where c.relnamespace = 'acervo'::regnamespace and c.relname like 'assistente\\_%' and c.relkind in ('r', 'p')
       order by 1`;
    const FOTO_FUNCOES = `
      select p.oid::regprocedure::text as f, p.proacl::text as acl, p.prosecdef, p.proconfig::text as config,
             pg_get_userbyid(p.proowner) as dono, md5(p.prosrc) as corpo
        from pg_proc p where p.pronamespace = 'acervo'::regnamespace and p.proname like 'assistente\\_%' order by 1`;

    it("aplicar de novo (duas vezes) não muda tabelas, privilégios, restrições, funções nem aprovações já gravadas", async () => {
      await registrar(carga);
      await registrar(carga, { versao: H("b") });
      const antes = {
        tabelas: (await admin.query(FOTO)).rows,
        funcoes: (await admin.query(FOTO_FUNCOES)).rows,
        dados: await aprovacoes(),
      };
      expect(antes.dados).toHaveLength(2);
      await aplicar(texto);
      await aplicar(texto);
      expect({
        tabelas: (await admin.query(FOTO)).rows,
        funcoes: (await admin.query(FOTO_FUNCOES)).rows,
        dados: await aprovacoes(),
      }).toEqual(antes);
    });

    it("a migração aplicada sozinha num banco com a 0044 já aplicada não deixa a assinatura antiga viva", async () => {
      await aplicar(texto);
      const r = await admin.query(`select to_regprocedure('${DEFINIR_ANTIGA}') as antiga`);
      expect(r.rows[0]?.antiga).toBeNull();
    });

    it("a migração não cria esquema nem extensão, nem segredo", () => {
      const semComentario = texto
        .split("\n")
        .filter((linha) => !linha.trimStart().startsWith("--"))
        .join("\n");
      expect(semComentario).not.toMatch(/create\s+schema/i);
      expect(semComentario).not.toMatch(/create\s+extension/i);
      expect(texto).not.toMatch(/password|senha\s*=|token\s*=/i);
    });

    it("o cabeçalho documenta os cinco códigos de erro da porta do interruptor", () => {
      const cabecalho = texto
        .split("\n")
        .filter((l) => l.startsWith("--"))
        .join("\n");
      for (const codigo of ["42501", "0A000", "22023", "55000", "AP001"]) {
        expect(cabecalho, codigo).toContain(codigo);
      }
    });

    // Cada caso concede o que não pode (ou tira o que deve ter), prova que a autoverificação falha alto com 42501 dizendo objeto e papel (nunca
    // valor) e desfaz. O bloco roda sozinho porque a migração inteira revogaria o grant antes de verificar. `papel: true`: a alteração vive
    // numa transação que nunca confirma (papel é global ao cluster, e os bancos de outros arquivos migram em paralelo).
    const T = "acervo.assistente_aprovacao";
    const CASOS: ReadonlyArray<{
      nome: string;
      conceder: string;
      desfazer: string;
      cita: RegExp;
      papel?: true;
    }> = [
      {
        nome: "o aplicativo lê a tabela de aprovações",
        conceder: `grant select on ${T} to jnf_app`,
        desfazer: `revoke all on ${T} from jnf_app`,
        cita: /assistente_aprovacao.*jnf_app|jnf_app.*assistente_aprovacao/,
      },
      {
        nome: "o aplicativo lê uma coluna só",
        conceder: `grant select (motor) on ${T} to jnf_app`,
        desfazer: `revoke all (motor) on ${T} from jnf_app`,
        cita: /assistente_aprovacao.*jnf_app|jnf_app.*assistente_aprovacao/,
      },
      {
        nome: "a carga escreve direto na tabela (e passaria por cima da validação do registro)",
        conceder: `grant insert on ${T} to jnf_carga`,
        desfazer: `revoke all on ${T} from jnf_carga`,
        cita: /assistente_aprovacao.*jnf_carga|jnf_carga.*assistente_aprovacao/,
      },
      {
        nome: "a carga atualiza uma coluna só",
        conceder: `grant update (metricas) on ${T} to jnf_carga`,
        desfazer: `revoke all (metricas) on ${T} from jnf_carga`,
        cita: /assistente_aprovacao.*jnf_carga|jnf_carga.*assistente_aprovacao/,
      },
      {
        nome: "o Assistente lê a tabela",
        conceder: `grant select on ${T} to jnf_assistente`,
        desfazer: `revoke all on ${T} from jnf_assistente`,
        cita: /assistente_aprovacao.*jnf_assistente|jnf_assistente.*assistente_aprovacao/,
      },
      {
        nome: "o Assistente recebe DELETE na tabela",
        conceder: `grant delete on ${T} to jnf_assistente`,
        desfazer: `revoke all on ${T} from jnf_assistente`,
        cita: /assistente_aprovacao.*jnf_assistente|jnf_assistente.*assistente_aprovacao/,
      },
      {
        nome: "o público (PUBLIC) lê a tabela",
        conceder: `grant select on ${T} to public`,
        desfazer: `revoke all on ${T} from public`,
        cita: /assistente_aprovacao/,
      },
      {
        nome: "o aplicativo recebe opção de repasse (grant option)",
        conceder: `grant select on ${T} to jnf_app with grant option`,
        desfazer: `revoke all on ${T} from jnf_app`,
        cita: /assistente_aprovacao.*jnf_app|jnf_app.*assistente_aprovacao/,
      },
      {
        nome: "a política de linha é ligada na tabela",
        conceder: `alter table ${T} enable row level security`,
        desfazer: `alter table ${T} disable row level security`,
        cita: /assistente_aprovacao/,
      },
      {
        nome: "o aplicativo vira dono da tabela",
        conceder: `alter table ${T} owner to jnf_app`,
        desfazer: `alter table ${T} owner to jnf_migra`,
        cita: /assistente_aprovacao.*jnf_app|jnf_app.*assistente_aprovacao/,
      },
      {
        nome: "o aplicativo escreve `ligado` direto (o portão não valeria nada)",
        conceder: "grant update (ligado) on acervo.assistente_configuracao to jnf_app",
        desfazer: "revoke all (ligado) on acervo.assistente_configuracao from jnf_app",
        cita: /assistente_configuracao.*jnf_app|jnf_app.*assistente_configuracao/,
      },
      {
        nome: "o aplicativo atualiza a configuração inteira",
        conceder: "grant update on acervo.assistente_configuracao to jnf_app",
        desfazer: "revoke update on acervo.assistente_configuracao from jnf_app",
        cita: /assistente_configuracao.*jnf_app|jnf_app.*assistente_configuracao/,
      },
      {
        nome: "a carga insere na configuração",
        conceder: "grant insert on acervo.assistente_configuracao to jnf_carga",
        desfazer: "revoke insert on acervo.assistente_configuracao from jnf_carga",
        cita: /assistente_configuracao.*jnf_carga|jnf_carga.*assistente_configuracao/,
      },
      {
        nome: "o Assistente atualiza a configuração",
        conceder: "grant update on acervo.assistente_configuracao to jnf_assistente",
        desfazer: "revoke update on acervo.assistente_configuracao from jnf_assistente",
        cita: /assistente_configuracao.*jnf_assistente|jnf_assistente.*assistente_configuracao/,
      },
      {
        nome: "nasce uma terceira assinatura da porta do interruptor",
        conceder:
          "create function acervo.assistente_definir_interruptor(p_sessao uuid, p_ligado boolean, p_motor text) returns void language sql as 'select 1'",
        desfazer: "drop function acervo.assistente_definir_interruptor(uuid, boolean, text)",
        cita: /assistente_definir_interruptor/,
      },
      {
        nome: "nasce uma segunda assinatura do registro de aprovação",
        conceder:
          "create function acervo.assistente_registrar_aprovacao(p_motor text) returns boolean language sql as 'select true'",
        desfazer: "drop function acervo.assistente_registrar_aprovacao(text)",
        cita: /assistente_registrar_aprovacao/,
      },
      {
        nome: "o público (PUBLIC) executa a porta do interruptor",
        conceder: `grant execute on function ${DEFINIR_NOVA} to public`,
        desfazer: `revoke execute on function ${DEFINIR_NOVA} from public`,
        cita: /assistente_definir_interruptor/,
      },
      {
        nome: "a carga executa a porta do interruptor",
        conceder: `grant execute on function ${DEFINIR_NOVA} to jnf_carga`,
        desfazer: `revoke execute on function ${DEFINIR_NOVA} from jnf_carga`,
        cita: /assistente_definir_interruptor.*jnf_carga|jnf_carga.*assistente_definir_interruptor/,
      },
      {
        nome: "o Assistente executa a porta do interruptor",
        conceder: `grant execute on function ${DEFINIR_NOVA} to jnf_assistente`,
        desfazer: `revoke execute on function ${DEFINIR_NOVA} from jnf_assistente`,
        cita: /assistente_definir_interruptor/,
      },
      {
        nome: "o aplicativo perde a execução da porta do interruptor",
        conceder: `revoke execute on function ${DEFINIR_NOVA} from jnf_app`,
        desfazer: `grant execute on function ${DEFINIR_NOVA} to jnf_app`,
        cita: /assistente_definir_interruptor/,
      },
      {
        nome: "a porta do interruptor deixa de ser security definer",
        conceder: `alter function ${DEFINIR_NOVA} security invoker`,
        desfazer: `alter function ${DEFINIR_NOVA} security definer`,
        cita: /assistente_definir_interruptor/,
      },
      {
        nome: "a porta do interruptor perde o search_path fixo",
        conceder: `alter function ${DEFINIR_NOVA} set search_path = public`,
        desfazer: `alter function ${DEFINIR_NOVA} set search_path = pg_catalog`,
        cita: /assistente_definir_interruptor/,
      },
      {
        nome: "o aplicativo é dono da porta do interruptor",
        conceder: `alter function ${DEFINIR_NOVA} owner to jnf_app`,
        desfazer: `alter function ${DEFINIR_NOVA} owner to jnf_migra; grant execute on function ${DEFINIR_NOVA} to jnf_app`,
        cita: /assistente_definir_interruptor/,
      },
      {
        nome: "a assinatura antiga de dois argumentos volta a existir (portão contornável)",
        conceder:
          "create function acervo.assistente_definir_interruptor(p_sessao uuid, p_ligado boolean) returns void language sql as 'select 1'",
        desfazer: `drop function ${DEFINIR_ANTIGA}`,
        cita: /assistente_definir_interruptor/,
      },
      {
        nome: "o público (PUBLIC) executa o registro de aprovação",
        conceder: `grant execute on function ${REGISTRAR} to public`,
        desfazer: `revoke execute on function ${REGISTRAR} from public`,
        cita: /assistente_registrar_aprovacao/,
      },
      {
        nome: "o aplicativo executa o registro de aprovação",
        conceder: `grant execute on function ${REGISTRAR} to jnf_app`,
        desfazer: `revoke execute on function ${REGISTRAR} from jnf_app`,
        cita: /assistente_registrar_aprovacao.*jnf_app|jnf_app.*assistente_registrar_aprovacao/,
      },
      {
        nome: "o Assistente executa o registro de aprovação",
        conceder: `grant execute on function ${REGISTRAR} to jnf_assistente`,
        desfazer: `revoke execute on function ${REGISTRAR} from jnf_assistente`,
        cita: /assistente_registrar_aprovacao/,
      },
      {
        nome: "a carga perde a execução do registro de aprovação",
        conceder: `revoke execute on function ${REGISTRAR} from jnf_carga`,
        desfazer: `grant execute on function ${REGISTRAR} to jnf_carga`,
        cita: /assistente_registrar_aprovacao/,
      },
      {
        nome: "a carga repassa a execução do registro (grant option)",
        conceder: `grant execute on function ${REGISTRAR} to jnf_carga with grant option`,
        desfazer: `revoke all on function ${REGISTRAR} from jnf_carga; grant execute on function ${REGISTRAR} to jnf_carga`,
        cita: /assistente_registrar_aprovacao/,
      },
      {
        nome: "o registro de aprovação deixa de ser security definer",
        conceder: `alter function ${REGISTRAR} security invoker`,
        desfazer: `alter function ${REGISTRAR} security definer`,
        cita: /assistente_registrar_aprovacao/,
      },
      {
        nome: "o registro de aprovação perde o search_path fixo",
        conceder: `alter function ${REGISTRAR} set search_path = public`,
        desfazer: `alter function ${REGISTRAR} set search_path = pg_catalog`,
        cita: /assistente_registrar_aprovacao/,
      },
      {
        nome: "a carga é dona do registro de aprovação",
        conceder: `alter function ${REGISTRAR} owner to jnf_carga`,
        desfazer: `alter function ${REGISTRAR} owner to jnf_migra; grant execute on function ${REGISTRAR} to jnf_carga`,
        cita: /assistente_registrar_aprovacao/,
      },
      {
        nome: "o aplicativo executa a função de desligar da carga",
        conceder: `grant execute on function ${DESLIGAR} to jnf_app`,
        desfazer: `revoke execute on function ${DESLIGAR} from jnf_app`,
        cita: /assistente_desligar.*jnf_app|jnf_app.*assistente_desligar/,
      },
      {
        nome: "o aplicativo pode assumir o papel da carga (SET ROLE), mesmo sem herdar privilégio",
        conceder: "grant jnf_carga to jnf_app with inherit false, set true",
        papel: true,
        desfazer: "revoke jnf_carga from jnf_app",
        cita: /jnf_app.*jnf_carga/,
      },
      {
        nome: "a tabela de aprovações some (nada foi verificado)",
        conceder: `drop table ${T}`,
        papel: true,
        desfazer: "select 1",
        cita: /assistente_aprovacao|ausente/,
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
  });
});
