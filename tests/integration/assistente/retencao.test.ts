import { randomBytes, randomUUID } from "node:crypto";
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
import { CHAVE_DA_TRAVA_DE_PAPEIS, comTravaDePapeis } from "../../support/trava-de-papeis";

// Plano 04-21a (migração 0051; ASST-14, PRIV-03; AD-16; T-04-56): a RETENÇÃO de 90 dias do dado pessoal do Assistente no banco. Três funções
// `security definer`, sem parâmetro de tempo, fazem a limpeza: o histórico de perguntas (`privado`, RLS forçada), o livro de uso e de recusa
// (`acervo`) e a limpeza de UM Estudante (conta apagada). O papel do Assistente continua SEM `delete` em qualquer tabela (a 0044 deixou isto
// ADIADO para esta fase). Prova por execução em banco descartável local, com datas fixas relativas ao relógio do banco (nunca esperando o
// relógio): as bordas de 89 e 91 dias em cada tabela e em cada janela do livro, o outro Estudante intacto, os papéis, o catálogo, a idempotência
// e a autoverificação, que reprova cada privilégio fora da matriz. Só banco descartável local (não roda no Neon). Dado sintético: o texto de
// pergunta dos testes é um RÓTULO fixo (a idade da linha), nunca texto de Estudante, e nenhuma asserção imprime conteúdo.
//
// Ferramenta de mutantes: com RETENCAO_MIGRACOES_DIR apontando para uma cópia da pasta de migrações (fora do repositório), o banco do teste e o
// texto lido da 0051 vêm dela. Sem a variável, tudo vem de db/migrations.

const emNeon = () => inject("alvoBanco") === "neon";
const RAIZ = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const PASTA = process.env.RETENCAO_MIGRACOES_DIR ?? path.join(RAIZ, "db", "migrations");
const ARQUIVO = "0051_assistente_retencao.sql";

const PERGUNTAS = "privado.apagar_perguntas_vencidas()";
const VENCIDOS = "acervo.assistente_apagar_vencidos()";
const DO_ESTUDANTE = "acervo.assistente_apagar_do_estudante(uuid)";
const FUNCOES = [PERGUNTAS, VENCIDOS, DO_ESTUDANTE] as const;

const PROVEDOR = "cloudflare-workers-ai";
// Idades em HORAS: 89 dias = 2136 h, 91 dias = 2184 h; as bordas finas ficam a uma hora do corte de 90 dias (2160 h).
const H89 = 89 * 24;
const H91 = 91 * 24;
const H_ANTES_DO_CORTE = 90 * 24 - 1;
const H_DEPOIS_DO_CORTE = 90 * 24 + 1;

const erroDe = (fn: () => Promise<unknown>) =>
  fn().then(
    () => null,
    (e: { code?: string; message?: string }) => e,
  );

/** O bloco `do $$ … $$;` final da migração (a autoverificação), para rodá-lo sozinho. */
function blocoDeAutoverificacao(texto: string): string {
  const i = texto.lastIndexOf("do $$");
  if (i < 0) throw new Error("a migração 0051 não tem o bloco de autoverificação");
  return texto.slice(i);
}

describe.skipIf(emNeon())(
  "retenção de 90 dias do Assistente (migração 0051; ASST-14, PRIV-03)",
  () => {
    let banco: BancoDeExecucao | undefined;
    let env: Record<string, string>;
    let admin: pg.Client;
    let dono: pg.Client;
    let app: pg.Client;
    let carga: pg.Client;
    let assistente: pg.Client;
    let texto: string;

    const conectar = async (papel: "migra" | "carga" | "app" | "assistente") => {
      const c = new pg.Client({ connectionString: urlDoPapel(papel, { agrupada: false }, env) });
      await c.connect();
      return c;
    };

    const preparar = async (b: BancoDeExecucao): Promise<Record<string, string>> => {
      if (!process.env.RETENCAO_MIGRACOES_DIR) return prepararBanco(b);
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

    /** Aplica um texto SQL como o dono das migrações (`jnf_migra`), em transação. */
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

    // ───────────── semeadura (sempre pelo dono do banco: a RLS não o atrapalha; só o `admin` é superusuário) ─────────────

    const novoEstudante = async (): Promise<string> => {
      const id = randomUUID();
      await admin.query(`insert into auth."user" (id, email, role) values ($1, $2, 'estudante')`, [
        id,
        `r-${id.slice(0, 8)}@convite.example`,
      ]);
      return id;
    };

    /** Uma pergunta de `horas` de idade; o texto é um RÓTULO (a idade), nunca texto de Estudante. */
    const pergunta = (estudante: string, horas: number) =>
      admin.query(
        `insert into privado.assistente_pergunta (estudante_id, criada_em, modo, pergunta, resposta, versao_instrucoes)
       values ($1, now() - make_interval(hours => $2::int), 'resposta', $3, '{"estado":"ok"}'::jsonb, 'instrucoes-1')`,
        [estudante, horas, `idade-${horas}`],
      );

    /** Uso do dia com `dias` de idade (dia de São Paulo, o que o livro grava); `usado` carrega o rótulo (a idade). */
    const uso = (estudante: string, dias: number) =>
      admin.query(
        `insert into acervo.assistente_uso_estudante_dia (estudante_id, dia, usado)
       values ($1, (now() at time zone 'America/Sao_Paulo')::date - $2::int, $2::int)`,
        [estudante, dias],
      );

    /** Recusa de `horas` de idade; `motivo` carrega o rótulo. `estudante` nulo = recusa sem Estudante. */
    const recusa = (estudante: string | null, horas: number) =>
      admin.query(
        `insert into acervo.assistente_recusa (provedor, motivo, em, estudante_id)
       values ($1, $2, now() - make_interval(hours => $3::int), $4)`,
        [PROVEDOR, `idade-${horas}`, horas, estudante],
      );

    /** Janela do livro com `horas` de idade; `usado` carrega o rótulo (a idade em horas). */
    const janela = (jan: "minuto" | "dia" | "mes", horas: number, dim = "pedidos") =>
      admin.query(
        `insert into acervo.assistente_uso_janela (provedor, dimensao, janela, inicio, usado)
       values ($1, $2, $3, now() - make_interval(hours => $4::int), $4::int)`,
        [PROVEDOR, dim, jan, horas],
      );

    // ───────────── leitura (rótulos que sobraram) ─────────────

    const idades = (r: pg.QueryResult<{ r: string | number }>) =>
      r.rows.map((l) => Number(l.r)).sort((x, y) => x - y);
    const perguntasDe = async (estudante: string) =>
      idades(
        await admin.query<{ r: string }>(
          `select substr(pergunta, 7) as r from privado.assistente_pergunta where estudante_id = $1`,
          [estudante],
        ),
      );
    const usosDe = async (estudante: string) =>
      idades(
        await admin.query<{ r: number }>(
          `select usado as r from acervo.assistente_uso_estudante_dia where estudante_id = $1`,
          [estudante],
        ),
      );
    const recusasDe = async (estudante: string) =>
      idades(
        await admin.query<{ r: string }>(
          `select substr(motivo, 7) as r from acervo.assistente_recusa where estudante_id = $1`,
          [estudante],
        ),
      );
    const recusasSemEstudante = async () =>
      idades(
        await admin.query<{ r: string }>(
          `select substr(motivo, 7) as r from acervo.assistente_recusa where estudante_id is null`,
        ),
      );
    const janelasDe = async (jan: "minuto" | "dia" | "mes") =>
      idades(
        await admin.query<{ r: string }>(
          `select usado as r from acervo.assistente_uso_janela where janela = $1`,
          [jan],
        ),
      );
    const contar = async (tabela: string) =>
      (await admin.query<{ n: number }>(`select count(*)::int as n from ${tabela}`)).rows[0]?.n;

    /** O aplicativo, SEM contexto de Estudante, apaga o histórico vencido e devolve a contagem. */
    const purgarPerguntas = async () =>
      Number((await app.query<{ n: string }>(`select ${PERGUNTAS} as n`)).rows[0]?.n);
    const limparVencidos = async () =>
      (
        await app.query<Record<string, number>>(
          `select uso_estudante_dia::int as uso_estudante_dia, recusa::int as recusa, janela_minuto::int as janela_minuto,
                janela_dia::int as janela_dia, janela_mes::int as janela_mes
           from ${VENCIDOS}`,
        )
      ).rows[0] as Record<string, number>;
    const limparDoEstudante = async (id: string | null) =>
      (
        await app.query<Record<string, number>>(
          `select uso_estudante_dia::int as uso_estudante_dia, recusa::int as recusa from acervo.assistente_apagar_do_estudante($1::uuid)`,
          [id],
        )
      ).rows[0] as Record<string, number>;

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
    }, 180_000);

    afterEach(async () => {
      // Estado de partida de cada teste: nenhuma linha de dado pessoal nem do livro (a configuração e o provedor ficam).
      await app.query("rollback").catch(() => {});
      await dono.query("rollback").catch(() => {});
      await admin.query("rollback").catch(() => {});
      await admin.query(`delete from privado.assistente_pergunta`);
      await admin.query(`delete from privado.assistente_consentimento`);
      await admin.query(`delete from acervo.assistente_uso_estudante_dia`);
      await admin.query(`delete from acervo.assistente_recusa`);
      await admin.query(`delete from acervo.assistente_uso_janela`);
    });

    afterAll(async () => {
      for (const c of [admin, dono, app, carga, assistente]) await c?.end().catch(() => {});
      if (banco) await removerBancoDeExecucao(banco.nome);
    });

    // ═════════════════════════ privado.apagar_perguntas_vencidas() ═════════════════════════

    describe("histórico de perguntas (privado.apagar_perguntas_vencidas)", () => {
      it("89 dias fica e 91 sai; as bordas de uma hora em volta dos 90 dias também; devolve a contagem apagada", async () => {
        const a = await novoEstudante();
        const b = await novoEstudante();
        for (const h of [0, H89, H_ANTES_DO_CORTE, H_DEPOIS_DO_CORTE, H91]) await pergunta(a, h);
        for (const h of [24, H89, H91]) await pergunta(b, h);
        // Controle: a semeadura existe, e a RLS forçada cega o aplicativo sem contexto (a função é a única porta).
        expect(await contar("privado.assistente_pergunta")).toBe(8);
        expect(
          (
            await app.query<{ n: number }>(
              "select count(*)::int as n from privado.assistente_pergunta",
            )
          ).rows[0]?.n,
        ).toBe(0);

        expect(await purgarPerguntas()).toBe(3);

        expect(await perguntasDe(a)).toEqual([0, H89, H_ANTES_DO_CORTE]);
        expect(await perguntasDe(b)).toEqual([24, H89]);
        // Rodar de novo não acha mais nada.
        expect(await purgarPerguntas()).toBe(0);
        expect(await contar("privado.assistente_pergunta")).toBe(5);
      });

      it("vale para TODO Estudante, também o último da lista, sem depender de quem chama nem da ordem", async () => {
        await admin.query(
          `insert into auth."user" (id, email, role)
         select gen_random_uuid(), 'v-' || n || '-' || substr(md5(random()::text), 1, 6) || '@convite.example', 'estudante'
           from generate_series(1, 300) as n`,
        );
        const ultimo = (
          await admin.query<{ id: string }>(`select id from auth."user" order by id desc limit 1`)
        ).rows[0]?.id as string;
        const todos = (await admin.query<{ id: string }>(`select id from auth."user"`)).rows.map(
          (l) => l.id,
        );
        expect(todos.length).toBeGreaterThanOrEqual(300);
        // Uma linha vencida em CADA Estudante: nenhum fica de fora.
        await admin.query(
          `insert into privado.assistente_pergunta (estudante_id, criada_em, modo, pergunta, resposta, versao_instrucoes)
         select u.id, now() - interval '91 days', 'resposta', 'idade-2184', '{}'::jsonb, 'instrucoes-1' from auth."user" u`,
        );
        await admin.query(
          `insert into privado.assistente_pergunta (estudante_id, criada_em, modo, pergunta, resposta, versao_instrucoes)
         values ($1, now() - interval '89 days', 'resposta', 'idade-2136', '{}'::jsonb, 'instrucoes-1')`,
          [ultimo],
        );
        const antes = await contar("privado.assistente_pergunta");
        expect(antes).toBe(todos.length + 1);
        expect(await purgarPerguntas()).toBe(todos.length);
        expect(await contar("privado.assistente_pergunta")).toBe(1);
        expect(await perguntasDe(ultimo)).toEqual([H89]);
      });

      it("chamada DENTRO do contexto de um Estudante: apaga o vencido de todos e devolve o contexto como estava", async () => {
        const a = await novoEstudante();
        const b = await novoEstudante();
        await pergunta(a, 10);
        await pergunta(a, H91);
        await pergunta(b, 10);
        await pergunta(b, H91);

        await app.query("begin");
        try {
          await app.query("select set_config('app.estudante_id', $1, true)", [a]);
          const apagadas = Number(
            (await app.query<{ n: string }>(`select ${PERGUNTAS} as n`)).rows[0]?.n,
          );
          expect(apagadas).toBe(2);
          // O contexto é o de antes da chamada, e a RLS segue valendo para ele: A vê só a própria linha que sobrou.
          expect(
            (await app.query("select current_setting('app.estudante_id', true) as v")).rows[0]?.v,
          ).toBe(a);
          const vistas = await app.query<{ estudante_id: string }>(
            "select estudante_id from privado.assistente_pergunta",
          );
          expect(vistas.rows.map((l) => l.estudante_id)).toEqual([a]);
        } finally {
          await app.query("rollback");
        }
        // O rollback desfaz a purga inteira (nenhum efeito fora da transação do chamador).
        expect(await contar("privado.assistente_pergunta")).toBe(4);
      });

      it("chamada SEM contexto: o contexto continua vazio depois (não sobra o Estudante da última volta)", async () => {
        const a = await novoEstudante();
        await pergunta(a, 10);
        await app.query("begin");
        try {
          await app.query(`select ${PERGUNTAS}`);
          const v = (
            await app.query<{ v: string | null }>(
              "select current_setting('app.estudante_id', true) as v",
            )
          ).rows[0]?.v;
          expect(v === null || v === "").toBe(true);
          // E a RLS continua cegando quem não tem contexto, na mesma transação.
          expect(
            (
              await app.query<{ n: number }>(
                "select count(*)::int as n from privado.assistente_pergunta",
              )
            ).rows[0]?.n,
          ).toBe(0);
        } finally {
          await app.query("rollback");
        }
      });

      it("não toca o aceite (o consentimento não vence) nem outra tabela de `privado`", async () => {
        const a = await novoEstudante();
        await admin.query(
          `insert into privado.assistente_consentimento (estudante_id, versao, texto_hash, aceito_em)
         values ($1, 'v1', 'hash-de-teste', now() - interval '400 days')`,
          [a],
        );
        await pergunta(a, H91);
        expect(await purgarPerguntas()).toBe(1);
        expect(await contar("privado.assistente_consentimento")).toBe(1);
      });

      it("o aplicativo não apaga o vencido por conta própria: sem a função, a RLS não deixa apagar nada", async () => {
        const a = await novoEstudante();
        await pergunta(a, H91);
        await app.query("begin");
        try {
          const r = await app.query(
            `delete from privado.assistente_pergunta where criada_em < now() - interval '90 days'`,
          );
          expect(r.rowCount).toBe(0);
        } finally {
          await app.query("rollback");
        }
        expect(await contar("privado.assistente_pergunta")).toBe(1);
      });

      it("o Assistente e a carga levam 42501; o aplicativo executa (controle positivo)", async () => {
        expect(await erroDe(() => assistente.query(`select ${PERGUNTAS}`))).toMatchObject({
          code: "42501",
        });
        expect(await erroDe(() => carga.query(`select ${PERGUNTAS}`))).toMatchObject({
          code: "42501",
        });
        expect(await erroDe(() => app.query(`select ${PERGUNTAS}`))).toBeNull();
      });
    });

    // ═════════════════════════ acervo.assistente_apagar_vencidos() ═════════════════════════

    describe("livro de uso e de recusa (acervo.assistente_apagar_vencidos)", () => {
      it("uso por Estudante e por dia: 89 dias fica, 91 sai; o outro Estudante e o dia de hoje ficam", async () => {
        const a = await novoEstudante();
        const b = await novoEstudante();
        // O dia de 90 dias fica (o corte é ESTRITAMENTE anterior a hoje - 90); a virada do dia de São Paulo no meio do teste é a única corrida.
        for (const d of [0, 1, 89, 90, 91, 200]) await uso(a, d);
        for (const d of [5, 91]) await uso(b, d);
        expect(await contar("acervo.assistente_uso_estudante_dia")).toBe(8);

        const r = await limparVencidos();
        expect(r.uso_estudante_dia).toBe(3);
        expect(await usosDe(a)).toEqual([0, 1, 89, 90]);
        expect(await usosDe(b)).toEqual([5]);
      });

      it("recusa: 89 dias fica e 91 sai (as bordas de uma hora em volta dos 90 dias também), com ou sem Estudante", async () => {
        const a = await novoEstudante();
        for (const h of [1, H89, H_ANTES_DO_CORTE, H_DEPOIS_DO_CORTE, H91]) await recusa(a, h);
        for (const h of [H89, H91]) await recusa(null, h);
        expect(await contar("acervo.assistente_recusa")).toBe(7);

        const r = await limparVencidos();
        expect(r.recusa).toBe(3);
        expect(await recusasDe(a)).toEqual([1, H89, H_ANTES_DO_CORTE]);
        expect(await recusasSemEstudante()).toEqual([H89]);
      });

      it.each([
        // [janela, horas que ficam, horas que saem]: minuto passa de 2 dias, dia de 100 dias, mês de 400 dias.
        ["minuto", [0, 24, 47], [49, 72, H89, H91]],
        ["dia", [0, 24 * 2, H89, H91, 24 * 100 - 1], [24 * 100 + 1, 24 * 150, 24 * 400]],
        ["mes", [0, H91, 24 * 400 - 1, 24 * 200], [24 * 400 + 1, 24 * 500]],
      ] as const)(
        "janela do livro (%s): o que está dentro do limite fica e o que passou sai",
        async (jan, ficam, saem) => {
          for (const h of [...ficam, ...saem]) await janela(jan, h);
          // Outra dimensão da mesma janela também é varrida.
          await janela(jan, saem[0] as number, "unidades");
          expect(await contar("acervo.assistente_uso_janela")).toBe(ficam.length + saem.length + 1);

          const r = await limparVencidos();
          const chave = `janela_${jan}` as const;
          expect(r[chave]).toBe(saem.length + 1);
          expect(await janelasDe(jan)).toEqual([...ficam].sort((x, y) => x - y));
        },
      );

      it("cada janela tem o SEU limite: a idade que sai no minuto fica no dia e no mês", async () => {
        // 3 dias: vencido no minuto (2 dias), dentro no dia (100) e no mês (400). 150 dias: vencido no minuto e no dia, dentro no mês.
        for (const jan of ["minuto", "dia", "mes"] as const) {
          await janela(jan, 24 * 3);
          await janela(jan, 24 * 150);
        }
        const r = await limparVencidos();
        expect(r).toMatchObject({ janela_minuto: 2, janela_dia: 1, janela_mes: 0 });
        expect(await janelasDe("minuto")).toEqual([]);
        expect(await janelasDe("dia")).toEqual([24 * 3]);
        expect(await janelasDe("mes")).toEqual([24 * 3, 24 * 150]);
      });

      it("devolve as cinco contagens numa linha e a segunda chamada devolve zeros", async () => {
        const a = await novoEstudante();
        await uso(a, 91);
        await recusa(a, H91);
        await janela("minuto", 24 * 3);
        await janela("dia", 24 * 101);
        await janela("mes", 24 * 401);
        expect(await limparVencidos()).toEqual({
          uso_estudante_dia: 1,
          recusa: 1,
          janela_minuto: 1,
          janela_dia: 1,
          janela_mes: 1,
        });
        expect(await limparVencidos()).toEqual({
          uso_estudante_dia: 0,
          recusa: 0,
          janela_minuto: 0,
          janela_dia: 0,
          janela_mes: 0,
        });
      });

      it("não toca configuração, provedor, disjuntor, vagas nem aprovações (só as quatro tabelas do dado vencido)", async () => {
        const FOTO = `
        select (select count(*)::int from acervo.assistente_configuracao) as configuracao,
               (select count(*)::int from acervo.assistente_provedor) as provedor,
               (select count(*)::int from acervo.assistente_slot) as vagas,
               (select count(*)::int from acervo.assistente_provedor_estado) as estado,
               (select count(*)::int from acervo.assistente_aprovacao) as aprovacao`;
        const antes = (await admin.query(FOTO)).rows[0];
        expect(antes.configuracao).toBe(1);
        expect(antes.provedor).toBeGreaterThanOrEqual(1);
        expect(antes.vagas).toBeGreaterThanOrEqual(1);
        await janela("mes", 24 * 401);
        await limparVencidos();
        expect((await admin.query(FOTO)).rows[0]).toEqual(antes);
      });

      it("o Assistente e a carga levam 42501; o aplicativo executa (controle positivo)", async () => {
        expect(await erroDe(() => assistente.query(`select * from ${VENCIDOS}`))).toMatchObject({
          code: "42501",
        });
        expect(await erroDe(() => carga.query(`select * from ${VENCIDOS}`))).toMatchObject({
          code: "42501",
        });
        expect(await erroDe(() => app.query(`select * from ${VENCIDOS}`))).toBeNull();
      });
    });

    // ═════════════════════════ acervo.assistente_apagar_do_estudante(uuid) ═════════════════════════

    describe("limpeza de UM Estudante (acervo.assistente_apagar_do_estudante)", () => {
      it("apaga todas as linhas do Estudante nas duas tabelas (novas e velhas) e só as dele", async () => {
        const a = await novoEstudante();
        const b = await novoEstudante();
        for (const d of [0, 3, 89, 91]) {
          await uso(a, d);
          await uso(b, d);
        }
        for (const h of [1, H89, H91]) {
          await recusa(a, h);
          await recusa(b, h);
        }
        await recusa(null, 5);
        const r = await limparDoEstudante(a);
        expect(r).toEqual({ uso_estudante_dia: 4, recusa: 3 });
        expect(await usosDe(a)).toEqual([]);
        expect(await recusasDe(a)).toEqual([]);
        // O outro Estudante, as recusas sem Estudante e o que não é dele ficam, inclusive o que ainda está dentro do prazo.
        expect(await usosDe(b)).toEqual([0, 3, 89, 91]);
        expect(await recusasDe(b)).toEqual([1, H89, H91]);
        expect(await recusasSemEstudante()).toEqual([5]);
      });

      it("não toca as janelas do livro (que não guardam o Estudante) nem o histórico privado", async () => {
        const a = await novoEstudante();
        await janela("minuto", 1);
        await pergunta(a, 1);
        await uso(a, 0);
        await limparDoEstudante(a);
        expect(await contar("acervo.assistente_uso_janela")).toBe(1);
        expect(await contar("privado.assistente_pergunta")).toBe(1);
      });

      it("id nulo é 22023; id que não existe apaga zero, sem erro", async () => {
        const a = await novoEstudante();
        await uso(a, 0);
        await recusa(a, 1);
        expect(await erroDe(() => limparDoEstudante(null))).toMatchObject({ code: "22023" });
        // Controle: o erro não apagou nada.
        expect(await usosDe(a)).toEqual([0]);
        expect(await limparDoEstudante(randomUUID())).toEqual({ uso_estudante_dia: 0, recusa: 0 });
        expect(await usosDe(a)).toEqual([0]);
        expect(await recusasDe(a)).toEqual([1]);
      });

      it("o erro do id nulo é texto fixo, sem eco de valor", async () => {
        const e = await erroDe(() => limparDoEstudante(null));
        expect(e?.message ?? "").not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-/);
      });

      it("conta apagada de verdade: depois de a conta sair (cascata do histórico), a limpeza deixa o livro sem o id", async () => {
        const a = await novoEstudante();
        await pergunta(a, 1);
        await uso(a, 2);
        await recusa(a, 3);
        // O livro NÃO tem chave estrangeira para `auth` (a 0044 decidiu): apagar a conta leva o histórico em cascata e deixa o livro.
        await admin.query(`delete from auth."user" where id = $1`, [a]);
        expect(await perguntasDe(a)).toEqual([]);
        expect(await usosDe(a)).toEqual([2]);
        expect(await recusasDe(a)).toEqual([3]);
        expect(await limparDoEstudante(a)).toEqual({ uso_estudante_dia: 1, recusa: 1 });
        expect(await usosDe(a)).toEqual([]);
        expect(await recusasDe(a)).toEqual([]);
      });

      it("o Assistente e a carga levam 42501; o aplicativo executa (controle positivo)", async () => {
        const id = randomUUID();
        const chamada = `select * from ${DO_ESTUDANTE.replace("(uuid)", "($1::uuid)")}`;
        expect(await erroDe(() => assistente.query(chamada, [id]))).toMatchObject({
          code: "42501",
        });
        expect(await erroDe(() => carga.query(chamada, [id]))).toMatchObject({ code: "42501" });
        expect(await erroDe(() => app.query(chamada, [id]))).toBeNull();
      });
    });

    // ═════════════════════════ o papel do Assistente continua sem `delete` ═════════════════════════

    describe("o papel do Assistente continua SEM delete (a 0044 deixou isto ADIADO para esta fase)", () => {
      it("nenhum dos três papéis tem delete ou truncate em tabela acervo.assistente_*; o Assistente segue escrevendo onde a matriz manda", async () => {
        const r = await admin.query<{
          tabela: string;
          a_del: boolean;
          a_tru: boolean;
          p_del: boolean;
          p_tru: boolean;
          c_del: boolean;
          c_tru: boolean;
          a_sel: boolean;
        }>(`
        select c.relname as tabela,
               has_table_privilege('jnf_assistente', c.oid, 'delete') as a_del, has_table_privilege('jnf_assistente', c.oid, 'truncate') as a_tru,
               has_table_privilege('jnf_app', c.oid, 'delete') as p_del, has_table_privilege('jnf_app', c.oid, 'truncate') as p_tru,
               has_table_privilege('jnf_carga', c.oid, 'delete') as c_del, has_table_privilege('jnf_carga', c.oid, 'truncate') as c_tru,
               has_table_privilege('jnf_assistente', c.oid, 'select') as a_sel
          from pg_class c
         where c.relnamespace = 'acervo'::regnamespace and c.relname like 'assistente\\_%' and c.relkind in ('r', 'p')
         order by c.relname`);
        // Controle: a consulta enxerga as tabelas do controle de custo (não passa por estar vazia) e o Assistente lê.
        expect(r.rows.length).toBeGreaterThanOrEqual(7);
        expect(r.rows.map((l) => l.tabela)).toContain("assistente_recusa");
        expect(r.rows.filter((l) => l.a_sel).length).toBeGreaterThanOrEqual(6);
        for (const l of r.rows) {
          expect(
            [l.a_del, l.a_tru, l.p_del, l.p_tru, l.c_del, l.c_tru],
            `tabela ${l.tabela}: delete ou truncate`,
          ).toEqual([false, false, false, false, false, false]);
        }
      });

      it("de fato: o Assistente leva 42501 ao apagar (ou esvaziar) o livro", async () => {
        const a = await novoEstudante();
        await recusa(a, 1);
        await uso(a, 0);
        for (const tabela of [
          "assistente_recusa",
          "assistente_uso_estudante_dia",
          "assistente_uso_janela",
        ]) {
          expect(
            await erroDe(() => assistente.query(`delete from acervo.${tabela}`)),
          ).toMatchObject({ code: "42501" });
          expect(await erroDe(() => assistente.query(`truncate acervo.${tabela}`))).toMatchObject({
            code: "42501",
          });
        }
        // Controle positivo: o Assistente grava no livro (insert), e as linhas seguem lá.
        expect(
          await erroDe(() =>
            assistente.query(
              `insert into acervo.assistente_recusa (provedor, motivo, estudante_id) values ($1, 'idade-1', $2)`,
              [PROVEDOR, a],
            ),
          ),
        ).toBeNull();
        expect(await recusasDe(a)).toEqual([1, 1]);
      });
    });

    // ═════════════════════════ catálogo: forma das funções ═════════════════════════

    describe("as três funções no catálogo (T-04-56: sem parâmetro de tempo)", () => {
      it("security definer, search_path fixo em pg_catalog, dono que não é papel da aplicação, execute só do dono e do aplicativo", async () => {
        for (const f of FUNCOES) {
          const p = (
            await admin.query<{
              definer: boolean;
              config: string[] | null;
              dono: string;
              args: string;
              retorno: string;
            }>(
              `select prosecdef as definer, proconfig as config, pg_get_userbyid(proowner) as dono,
                    pg_get_function_identity_arguments(oid) as args, pg_get_function_result(oid) as retorno
               from pg_proc where oid = $1::regprocedure`,
              [f],
            )
          ).rows[0];
          expect(p?.definer, `${f}: security definer`).toBe(true);
          expect(p?.config, `${f}: search_path`).toEqual(["search_path=pg_catalog"]);
          expect(["jnf_app", "jnf_carga", "jnf_assistente"]).not.toContain(p?.dono);
          const acl = await admin.query<{ quem: string; tipo: string; repasse: boolean }>(
            `select case when a.grantee = 0 then 'PUBLIC' else a.grantee::regrole::text end as quem,
                  a.privilege_type as tipo, a.is_grantable as repasse
             from pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
            where p.oid = $1::regprocedure order by 1`,
            [f],
          );
          expect(acl.rows.map((l) => l.quem).sort(), `${f}: quem executa`).toEqual(
            ["jnf_app", p?.dono].sort(),
          );
          for (const l of acl.rows) {
            expect(l.tipo).toBe("EXECUTE");
            expect(l.repasse).toBe(false);
          }
          expect(p?.args).toBe(f === DO_ESTUDANTE ? "p_estudante_id uuid" : "");
        }
      });

      it("cada nome tem UMA assinatura só (nenhuma sobrecarga com intervalo escolhido por quem chama)", async () => {
        const r = await admin.query<{ n: number }>(
          `select count(*)::int as n from pg_proc p
          where (p.pronamespace = 'privado'::regnamespace and p.proname = 'apagar_perguntas_vencidas')
             or (p.pronamespace = 'acervo'::regnamespace and p.proname in ('assistente_apagar_vencidos', 'assistente_apagar_do_estudante'))`,
        );
        expect(r.rows[0]?.n).toBe(3);
      });

      it("a purga usa o intervalo FIXO de 90 dias no próprio texto (nada de parâmetro nem de configuração do chamador)", async () => {
        const src = (
          await admin.query<{ src: string }>(
            `select prosrc as src from pg_proc where oid = $1::regprocedure`,
            [PERGUNTAS],
          )
        ).rows[0]?.src as string;
        expect(src).toMatch(/90 days/);
        expect(src).not.toMatch(/current_setting\('app\.(dias|retencao)/);
      });
    });

    // ═════════════════════════ idempotência ═════════════════════════

    describe("idempotência", () => {
      const FOTO = `
      select p.oid::regprocedure::text as assinatura, p.proacl::text as acl, p.prosecdef, p.proconfig::text as config,
             pg_get_userbyid(p.proowner) as dono, md5(p.prosrc) as corpo
        from pg_proc p
       where (p.pronamespace = 'privado'::regnamespace and p.proname = 'apagar_perguntas_vencidas')
          or (p.pronamespace = 'acervo'::regnamespace and p.proname in ('assistente_apagar_vencidos', 'assistente_apagar_do_estudante'))
       order by 1`;

      it("aplicar a migração de novo (duas vezes) não muda função, privilégio nem dado já gravado", async () => {
        const a = await novoEstudante();
        await pergunta(a, 1);
        await uso(a, 0);
        await recusa(a, 1);
        const antes = (await admin.query(FOTO)).rows;
        expect(antes).toHaveLength(3);
        await aplicar(texto);
        await aplicar(texto);
        expect((await admin.query(FOTO)).rows).toEqual(antes);
        expect(await perguntasDe(a)).toEqual([1]);
        expect(await usosDe(a)).toEqual([0]);
        expect(await recusasDe(a)).toEqual([1]);
      });

      it("a migração não cria tabela, política nem esquema (só as três funções)", async () => {
        expect(texto).not.toMatch(/create\s+(table|schema|extension|policy)/i);
        expect(texto).not.toMatch(/\balter\s+table\b/i);
      });
    });

    // ═════════════════════════ autoverificação ═════════════════════════

    describe("autoverificação do fim da migração (falha alto, com objeto e papel, nunca valor)", () => {
      /** Roda o bloco final sozinho numa transação que SEMPRE volta atrás, depois de `sabotagem`; devolve o erro ou null. */
      async function blocoComSabotagem(sabotagem: string | null) {
        const c = new pg.Client({ connectionString: banco?.url });
        await c.connect();
        try {
          await c.query("begin");
          if (sabotagem) await c.query(sabotagem);
          return await c.query(blocoDeAutoverificacao(texto)).then(
            () => null as { code?: string; message?: string } | null,
            (e: { code?: string; message?: string }) => e,
          );
        } finally {
          await c.query("rollback").catch(() => {});
          await c.end();
        }
      }

      it("controle positivo: sem sabotagem o bloco passa (e a migração inteira aplica)", async () => {
        expect(await blocoComSabotagem(null)).toBeNull();
        await expect(aplicar(texto)).resolves.toBeUndefined();
      });

      const SO_FUNCAO: ReadonlyArray<{
        nome: string;
        sabotagem: (f: string) => string;
        cita: (f: string) => RegExp;
      }> = [
        {
          nome: "o aplicativo perde o execute",
          sabotagem: (f) => `revoke execute on function ${f} from jnf_app`,
          cita: () => /execucao|jnf_app/,
        },
        {
          nome: "o Assistente ganha o execute",
          sabotagem: (f) => `grant execute on function ${f} to jnf_assistente`,
          cita: () => /jnf_assistente/,
        },
        {
          nome: "a carga ganha o execute",
          sabotagem: (f) => `grant execute on function ${f} to jnf_carga`,
          cita: () => /jnf_carga/,
        },
        {
          nome: "o PUBLIC ganha o execute",
          sabotagem: (f) => `grant execute on function ${f} to public`,
          cita: () => /PUBLIC/,
        },
        {
          nome: "o aplicativo ganha o repasse (grant option)",
          sabotagem: (f) => `grant execute on function ${f} to jnf_app with grant option`,
          cita: () => /jnf_app/,
        },
        {
          nome: "a função vira security invoker",
          sabotagem: (f) => `alter function ${f} security invoker`,
          cita: () => /security definer/,
        },
        {
          nome: "o search_path fica aberto",
          sabotagem: (f) => `alter function ${f} set search_path = public`,
          cita: () => /search_path/,
        },
        {
          nome: "o search_path some",
          sabotagem: (f) => `alter function ${f} reset all`,
          cita: () => /search_path/,
        },
        {
          nome: "o aplicativo vira dono da função",
          sabotagem: (f) => `alter function ${f} owner to jnf_app`,
          cita: () => /jnf_app/,
        },
        {
          nome: "o Assistente vira dono da função",
          sabotagem: (f) => `alter function ${f} owner to jnf_assistente`,
          cita: () => /jnf_assistente/,
        },
      ];
      for (const f of FUNCOES) {
        const nome = f.replace(/\(.*$/, "");
        for (const caso of SO_FUNCAO) {
          it(`${nome}: ${caso.nome}`, async () => {
            const erro = await blocoComSabotagem(caso.sabotagem(f));
            expect(erro?.code).toBe("42501");
            expect(erro?.message ?? "").toMatch(/privilegio fora da matriz/);
            expect(erro?.message ?? "").toMatch(caso.cita(f));
            expect(erro?.message ?? "").toMatch(new RegExp(nome.split(".")[1] as string));
          });
        }
      }

      it("tabela que a função apaga ausente (renomeada) reprova: a verificação não passa em silêncio", async () => {
        for (const tabela of [
          "assistente_uso_estudante_dia",
          "assistente_recusa",
          "assistente_uso_janela",
        ]) {
          const erro = await blocoComSabotagem(
            `alter table acervo.${tabela} rename to ${tabela}_x`,
          );
          expect(erro?.code, tabela).toBe("42501");
          expect(erro?.message ?? "", tabela).toMatch(new RegExp(tabela));
        }
      });

      it("uma segunda assinatura de cada nome (com parâmetro de intervalo) reprova", async () => {
        for (const [sabotagem, nome] of [
          [
            `create function privado.apagar_perguntas_vencidas(p_dias integer) returns bigint language sql as 'select 0::bigint'`,
            "apagar_perguntas_vencidas",
          ],
          [
            `create function acervo.assistente_apagar_vencidos(p_dias integer) returns integer language sql as 'select 0'`,
            "assistente_apagar_vencidos",
          ],
          [
            `create function acervo.assistente_apagar_do_estudante(p_id uuid, p_dias integer) returns integer language sql as 'select 0'`,
            "assistente_apagar_do_estudante",
          ],
        ] as const) {
          const erro = await blocoComSabotagem(sabotagem);
          expect(erro?.code, nome).toBe("42501");
          expect(erro?.message ?? "", nome).toMatch(new RegExp(nome));
        }
      });

      it("o Assistente, o aplicativo ou a carga ganham delete ou truncate em QUALQUER tabela acervo.assistente_*", async () => {
        const tabelas = (
          await admin.query<{ relname: string }>(
            `select relname from pg_class where relnamespace = 'acervo'::regnamespace and relname like 'assistente\\_%' and relkind = 'r' order by 1`,
          )
        ).rows.map((l) => l.relname);
        expect(tabelas.length).toBeGreaterThanOrEqual(7);
        for (const tabela of tabelas) {
          for (const [papel, privilegio] of [
            ["jnf_assistente", "delete"],
            ["jnf_assistente", "truncate"],
            ["jnf_app", "delete"],
            ["jnf_carga", "delete"],
          ] as const) {
            const erro = await blocoComSabotagem(
              `grant ${privilegio} on acervo.${tabela} to ${papel}`,
            );
            expect(erro?.code, `${tabela} ${papel} ${privilegio}`).toBe("42501");
            expect(erro?.message ?? "", `${tabela} ${papel}`).toMatch(
              new RegExp(`${tabela}.*${papel}|${papel}.*${tabela}`),
            );
          }
        }
      });

      it("o Assistente que vira membro do papel do aplicativo (herda o execute) reprova", async () => {
        // Papel é global ao cluster: a concessão vive numa transação que nunca confirma, sob a trava de papéis.
        const erro = await comTravaDePapeis(banco?.url ?? "", async () => {
          const c = new pg.Client({ connectionString: banco?.url });
          await c.connect();
          try {
            await c.query("begin");
            await c.query("grant jnf_app to jnf_assistente");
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
        expect(erro?.message ?? "").toMatch(/jnf_assistente/);
        // Depois do rollback nenhum papel da aplicação ficou membro de outro.
        const membros = await admin.query(
          `select 1 from pg_auth_members m where m.member in ('jnf_app'::regrole, 'jnf_carga'::regrole, 'jnf_assistente'::regrole)`,
        );
        expect(membros.rowCount).toBe(0);
      });

      it("a mensagem de falha nunca carrega valor de linha (o dado pessoal fica fora do erro)", async () => {
        const a = await novoEstudante();
        await pergunta(a, 1);
        await recusa(a, 1);
        const erro = await blocoComSabotagem(
          `grant execute on function ${PERGUNTAS} to jnf_assistente`,
        );
        expect(erro?.code).toBe("42501");
        expect(erro?.message ?? "").not.toContain(a);
        expect(erro?.message ?? "").not.toMatch(/idade-/);
      });
    });
  },
);
