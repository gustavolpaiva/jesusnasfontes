import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import { afterAll, afterEach, beforeAll, describe, expect, inject, it, vi } from "vitest";
import { fabricarComAssistente } from "@/db/com-assistente";
import { fabricarLivroDeCota, type Janela } from "@/modules/assistente/livro-de-cota";
import { urlDoPapel } from "../../../src/db/url";
import {
  type BancoDeExecucao,
  criarBancoPreparado,
  removerBancoDeExecucao,
} from "../../support/banco-local";

// Plano 03-57 (T3.3, D-26, T-03-84, T-03-85; base de ASST-09 e ASST-10): o livro de uso e de cota e a trava de concorrência do
// Assistente, provados SOB CORRIDA, no papel `jnf_assistente`. Os números de cada corrida estão escritos aqui e são o contrato:
//   - 100 pedidos simultâneos com limite 10 deixam passar exatamente 10 (e 90 voltam `false`);
//   - 50 pedidos simultâneos por 3 slots dão 3 que passam e 47 rejeitados E REGISTRADOS em `assistente_recusa`.
// O relógio é SEMPRE o do banco. Para avançá-lo sem tocar no relógio do Node, o banco descartável deste arquivo ganha um esquema
// `relogio_teste` com uma função `now()` própria que lê uma tabela de uma linha, e o papel `jnf_assistente` desse banco passa a
// enxergá-lo antes de `pg_catalog` (`alter role ... in database ... set search_path`, por banco: não vaza para outros arquivos).
// O SQL de produção chama `now()` sem qualificar; é o mesmo SQL, só com outra hora. Sem linha na tabela, vale o `now()` verdadeiro.
// Banco descartável SÓ deste arquivo; fora do Neon (a migração 0044 só entra lá com as demais da fase). Todo valor sintético.

const emNeon = () => inject("alvoBanco") === "neon";
const FONTE_DO_MODULO = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
  "..",
  "src",
  "modules",
  "assistente",
  "livro-de-cota.ts",
);
const SEMEADO = "cloudflare-workers-ai";
const EST_A = "00000000-0000-4000-8000-0000000000a1";
const EST_B = "00000000-0000-4000-8000-0000000000b2";
const EST_C = "00000000-0000-4000-8000-0000000000c3";
const EST_D = "00000000-0000-4000-8000-0000000000d4";
const POR = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const CONCORRENTES_DA_COTA = 100;
const LIMITE_DA_COTA = 10;
const CONCORRENTES_DO_SLOT = 50;
const SLOTS = 3;
const RODADAS = 5;

describe.skipIf(emNeon())(
  "livro de cota e trava de concorrência do Assistente (T3.3, D-26)",
  () => {
    let banco: BancoDeExecucao | undefined;
    let env: Record<string, string>;
    let admin: pg.Client;
    let pool: pg.Pool;
    let livro: ReturnType<typeof fabricarLivroDeCota>;
    let seq = 0;

    const novoProvedor = async (opcoes: { slots?: number; concorrencia?: number } = {}) => {
      const id = `prov-${++seq}`;
      const slots = opcoes.slots ?? SLOTS;
      await admin.query(
        "insert into acervo.assistente_provedor (id, ativo, limite_concorrencia) values ($1, false, $2)",
        [id, opcoes.concorrencia ?? slots],
      );
      for (let n = 1; n <= slots; n++) {
        await admin.query("insert into acervo.assistente_slot (provedor, n) values ($1, $2)", [
          id,
          n,
        ]);
      }
      return id;
    };
    const definirRelogio = async (iso: string) => {
      await admin.query("delete from relogio_teste.relogio");
      await admin.query("insert into relogio_teste.relogio (t) values ($1::timestamptz)", [iso]);
    };
    const usadoDe = async (provedor: string, dimensao: string, janela: string) =>
      (
        await admin.query<{ usado: string }>(
          "select coalesce(sum(usado), 0)::text as usado from acervo.assistente_uso_janela where provedor = $1 and dimensao = $2 and janela = $3",
          [provedor, dimensao, janela],
        )
      ).rows[0]?.usado;
    const linhasDeJanela = async (provedor: string) =>
      (
        await admin.query<{ janela: string; inicio: string; usado: string }>(
          "select janela, to_char(inicio at time zone 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS') as inicio, usado::text from acervo.assistente_uso_janela where provedor = $1 order by inicio",
          [provedor],
        )
      ).rows;
    /** A chave da janela de agora, como `consumirComJanela` a devolve, lida pelo administrador (relógio verdadeiro do banco). */
    const inicioAgora = async (janela: Janela) =>
      (
        await admin.query<{ i: string }>(
          `select to_char(date_trunc($1::text, now(), 'UTC') at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') as i`,
          [{ minuto: "minute", dia: "day", mes: "month" }[janela]],
        )
      ).rows[0]?.i as string;
    const contar = (promessas: Promise<boolean>[]) =>
      Promise.all(promessas).then((r) => r.filter(Boolean).length);

    beforeAll(async () => {
      const preparado = await criarBancoPreparado();
      banco = preparado.banco;
      env = preparado.env;
      admin = new pg.Client({ connectionString: banco.url });
      await admin.connect();
      // O livro só guarda uso e recusa de conta que existe (migração 0053): cada Estudante dos testes é uma conta de verdade.
      for (const [i, id] of [EST_A, EST_B, EST_C, EST_D].entries()) {
        await admin.query(
          `insert into auth."user" (id, email, role) values ($1, $2, 'estudante')`,
          [id, `livro-${i}@convite.example`],
        );
      }
      await admin.query("create schema relogio_teste");
      await admin.query("create table relogio_teste.relogio (t timestamptz)");
      await admin.query(
        "create function relogio_teste.now() returns timestamptz language sql stable as $$ select coalesce((select t from relogio_teste.relogio limit 1), pg_catalog.now()) $$",
      );
      await admin.query("grant usage on schema relogio_teste to jnf_assistente");
      await admin.query("grant select on relogio_teste.relogio to jnf_assistente");
      await admin.query("grant execute on function relogio_teste.now() to jnf_assistente");
      await admin.query(
        `alter role jnf_assistente in database "${banco.nome}" set search_path = relogio_teste, pg_catalog`,
      );
      // Pool de 20 conexões como `jnf_assistente`: a corrida de 100 pedidos usa todas ao mesmo tempo.
      pool = new pg.Pool({
        connectionString: urlDoPapel("assistente", { agrupada: false }, env),
        max: 20,
      });
      // O banco descartável é apagado no fim com `force` e `pool.end()` não espera o socket fechar: uma conexão ociosa pode receber o
      // corte (57P01) depois de tudo verde, e o pool a repassa como evento `error` que, sem ouvinte, derruba o processo de teste.
      pool.on("error", () => {});
      livro = fabricarLivroDeCota(
        fabricarComAssistente(
          () => drizzle(pool),
          async () => undefined,
        ),
      );
    }, 120_000);

    afterEach(async () => {
      await admin.query("delete from relogio_teste.relogio");
    });

    afterAll(async () => {
      await pool?.end().catch(() => {});
      await admin?.end().catch(() => {});
      if (banco) await removerBancoDeExecucao(banco.nome);
    });

    describe("a porta do papel", () => {
      it("o relógio de teste só vale para o papel do Assistente deste banco, e o papel é jnf_assistente", async () => {
        const r = await pool.query<{ papel: string; agora: string }>(
          "select current_user::text as papel, now()::text as agora",
        );
        expect(r.rows[0]?.papel).toBe("jnf_assistente");
        await definirRelogio("2031-03-04T05:06:07Z");
        const fixo = await pool.query<{ agora: string }>("select now()::text as agora");
        expect(fixo.rows[0]?.agora).toMatch(/^2031-03-0[34]/);
        // Controle positivo: o administrador do mesmo banco não enxerga o relógio falso (o `now()` dele é o verdadeiro).
        const real = await admin.query<{ agora: string }>("select now()::text as agora");
        expect(real.rows[0]?.agora).not.toMatch(/^2031-/);
      });

      it("`comAssistente` abre a transação como jnf_assistente, só com o ambiente conferido, e lê a senha por nome", async () => {
        vi.resetModules();
        const nomes = Object.keys(env).filter((k) => k.startsWith("JNF_") || k.startsWith("NEON_"));
        for (const k of nomes) vi.stubEnv(k, env[k] as string);
        try {
          const { comAssistente } = await import("@/db/com-assistente");
          const { sql } = await import("drizzle-orm");
          const r = await comAssistente((tx) =>
            tx.execute(sql`select current_user::text as papel`),
          );
          expect((r.rows[0] as { papel: string }).papel).toBe("jnf_assistente");

          // Ambiente recusado: banco de desenvolvimento na produção da Vercel nunca abre transação.
          vi.stubEnv("VERCEL_ENV", "production");
          vi.resetModules();
          const { comAssistente: recusada } = await import("@/db/com-assistente");
          let ligou = false;
          await expect(
            recusada(async () => {
              ligou = true;
            }),
          ).rejects.toThrow(/Ambiente recusado/);
          expect(ligou).toBe(false);

          // Sem a senha do papel, o erro nomeia a variável e nunca o valor.
          vi.stubEnv("VERCEL_ENV", "");
          vi.stubEnv("JNF_ASSISTENTE_PASSWORD", "");
          vi.resetModules();
          const { comAssistente: semSenha } = await import("@/db/com-assistente");
          const erro = await semSenha(async () => 1).then(
            () => undefined,
            (e: unknown) => String((e as Error).message),
          );
          expect(erro).toMatch(/JNF_ASSISTENTE_PASSWORD/);
          expect(erro).not.toContain(env.JNF_ASSISTENTE_PASSWORD as string);
        } finally {
          vi.unstubAllEnvs();
          vi.resetModules();
        }
      });
    });

    describe("consumir: contagem atômica por provedor e janela", () => {
      it(`${CONCORRENTES_DA_COTA} pedidos simultâneos com limite ${LIMITE_DA_COTA} deixam passar exatamente ${LIMITE_DA_COTA}, ${RODADAS} vezes seguidas`, async () => {
        for (let rodada = 0; rodada < RODADAS; rodada++) {
          const p = await novoProvedor();
          const passaram = await contar(
            Array.from({ length: CONCORRENTES_DA_COTA }, () =>
              livro.consumir({
                provedor: p,
                dimensao: "pedidos",
                janela: "dia",
                limite: LIMITE_DA_COTA,
              }),
            ),
          );
          expect(passaram).toBe(10);
          expect(await usadoDe(p, "pedidos", "dia")).toBe("10");
        }
      });

      it("limite 0 e limite nulo não deixam passar nenhum, e nada é gravado", async () => {
        const p = await novoProvedor();
        for (const limite of [0, null, undefined]) {
          const passaram = await contar(
            Array.from({ length: 30 }, () =>
              livro.consumir({ provedor: p, dimensao: "pedidos", janela: "minuto", limite }),
            ),
          );
          expect(passaram).toBe(0);
        }
        expect(await linhasDeJanela(p)).toEqual([]);
      });

      it("limite negativo ou fracionário também não deixa passar (limite lido errado nunca abre)", async () => {
        const p = await novoProvedor();
        expect(
          await livro.consumir({ provedor: p, dimensao: "pedidos", janela: "dia", limite: -5 }),
        ).toBe(false);
        expect(
          await livro.consumir({
            provedor: p,
            dimensao: "pedidos",
            janela: "dia",
            limite: Number.NaN,
          }),
        ).toBe(false);
        expect(await linhasDeJanela(p)).toEqual([]);
      });

      it("quantidade 3 com limite 10: no máximo 3 chamadas passam, e o livro marca 9", async () => {
        const p = await novoProvedor();
        const passaram = await contar(
          Array.from({ length: 100 }, () =>
            livro.consumir({
              provedor: p,
              dimensao: "unidades",
              janela: "mes",
              quantidade: 3,
              limite: 10,
            }),
          ),
        );
        expect(passaram).toBe(3);
        expect(await usadoDe(p, "unidades", "mes")).toBe("9");
      });

      it("quantidade maior que o limite não passa nem cria linha; quantidade inválida é recusada antes do SQL", async () => {
        const p = await novoProvedor();
        expect(
          await livro.consumir({
            provedor: p,
            dimensao: "unidades",
            janela: "dia",
            quantidade: 11,
            limite: 10,
          }),
        ).toBe(false);
        expect(await linhasDeJanela(p)).toEqual([]);
        for (const quantidade of [0, -1, 1.5, Number.NaN, 2 ** 53]) {
          await expect(
            livro.consumir({
              provedor: p,
              dimensao: "unidades",
              janela: "dia",
              quantidade,
              limite: 10,
            }),
          ).rejects.toThrow();
        }
        await expect(
          livro.consumir({ provedor: p, dimensao: "pedidos", janela: "ano" as Janela, limite: 10 }),
        ).rejects.toThrow();
        expect(await linhasDeJanela(p)).toEqual([]);
      });

      it("dimensão, janela e provedor contam cada um por si", async () => {
        const a = await novoProvedor();
        const b = await novoProvedor();
        expect(
          await livro.consumir({ provedor: a, dimensao: "pedidos", janela: "dia", limite: 1 }),
        ).toBe(true);
        expect(
          await livro.consumir({ provedor: a, dimensao: "pedidos", janela: "dia", limite: 1 }),
        ).toBe(false);
        // Outra dimensão, outra janela e outro provedor: cada um ainda tem a vaga.
        expect(
          await livro.consumir({ provedor: a, dimensao: "unidades", janela: "dia", limite: 1 }),
        ).toBe(true);
        expect(
          await livro.consumir({ provedor: a, dimensao: "pedidos", janela: "mes", limite: 1 }),
        ).toBe(true);
        expect(
          await livro.consumir({ provedor: b, dimensao: "pedidos", janela: "dia", limite: 1 }),
        ).toBe(true);
      });

      it("provedor que não existe falha alto (chave estrangeira), nunca conta em silêncio", async () => {
        await expect(
          livro.consumir({ provedor: "nao-existe", dimensao: "pedidos", janela: "dia", limite: 5 }),
        ).rejects.toThrow();
      });
    });

    describe("as janelas seguem o provedor, no relógio do banco", () => {
      it("minuto: vira no segundo 0 do minuto UTC", async () => {
        const p = await novoProvedor();
        const consumir = () =>
          livro.consumir({ provedor: p, dimensao: "pedidos", janela: "minuto", limite: 1 });
        await definirRelogio("2026-06-10T12:34:59Z");
        expect(await consumir()).toBe(true);
        expect(await consumir()).toBe(false);
        await definirRelogio("2026-06-10T12:35:00Z");
        expect(await consumir()).toBe(true);
        expect(await consumir()).toBe(false);
        expect((await linhasDeJanela(p)).map((l) => l.inicio)).toEqual([
          "2026-06-10T12:34:00",
          "2026-06-10T12:35:00",
        ]);
      });

      it("dia do provedor (Cloudflare): reinicia às 00:00 UTC, que ainda é 21:00 do dia anterior em São Paulo", async () => {
        const p = await novoProvedor();
        const consumir = () =>
          livro.consumir({ provedor: p, dimensao: "unidades", janela: "dia", limite: 1 });
        await definirRelogio("2026-06-10T23:59:59Z");
        expect(await consumir()).toBe(true);
        expect(await consumir()).toBe(false);
        // 00:00 UTC de 11/06 ainda é 21:00 de 10/06 em São Paulo, mas para o provedor já é outro dia.
        await definirRelogio("2026-06-11T00:00:00Z");
        expect(await consumir()).toBe(true);
        expect(await consumir()).toBe(false);
        expect((await linhasDeJanela(p)).map((l) => l.inicio)).toEqual([
          "2026-06-10T00:00:00",
          "2026-06-11T00:00:00",
        ]);
      });

      it("mês: UTC, vira no dia 1 às 00:00 UTC", async () => {
        const p = await novoProvedor();
        const consumir = () =>
          livro.consumir({ provedor: p, dimensao: "unidades", janela: "mes", limite: 1 });
        await definirRelogio("2026-06-30T23:59:59Z");
        expect(await consumir()).toBe(true);
        expect(await consumir()).toBe(false);
        await definirRelogio("2026-07-01T00:00:00Z");
        expect(await consumir()).toBe(true);
        expect(await consumir()).toBe(false);
        expect((await linhasDeJanela(p)).map((l) => l.inicio)).toEqual([
          "2026-06-01T00:00:00",
          "2026-07-01T00:00:00",
        ]);
      });
    });

    describe("consumirDoEstudante: cota por Estudante e dia de São Paulo", () => {
      const usadoDoEstudante = async (id: string) =>
        (
          await admin.query<{ dia: string; usado: number }>(
            "select dia::text, usado from acervo.assistente_uso_estudante_dia where estudante_id = $1 order by dia",
            [id],
          )
        ).rows;

      it("20 chamadas simultâneas com cota 5 passam exatamente 5", async () => {
        const passaram = await contar(
          Array.from({ length: 20 }, () =>
            livro.consumirDoEstudante({ estudanteId: EST_A, cota: 5 }),
          ),
        );
        expect(passaram).toBe(5);
        expect((await usadoDoEstudante(EST_A)).map((l) => l.usado)).toEqual([5]);
      });

      it("cota 0, nula ou inválida não deixa passar nenhuma, e cada Estudante conta por si", async () => {
        for (const cota of [0, null, undefined, -1]) {
          expect(await livro.consumirDoEstudante({ estudanteId: EST_B, cota })).toBe(false);
        }
        expect(await usadoDoEstudante(EST_B)).toEqual([]);
        expect(await livro.consumirDoEstudante({ estudanteId: EST_B, cota: 1 })).toBe(true);
        expect(await livro.consumirDoEstudante({ estudanteId: EST_B, cota: 1 })).toBe(false);
        // O outro Estudante, no mesmo dia, ainda tem a cota inteira.
        expect(await livro.consumirDoEstudante({ estudanteId: EST_C, cota: 1 })).toBe(true);
        await expect(
          livro.consumirDoEstudante({ estudanteId: "nao-e-uuid", cota: 1 }),
        ).rejects.toThrow();
      });

      it("o dia vira à meia-noite de São Paulo (03:00 UTC), pelo relógio do banco", async () => {
        const consumir = () =>
          livro.consumirDoEstudante({
            estudanteId: EST_D,
            cota: 2,
          });
        // 23:59 de 09/06 em São Paulo.
        await definirRelogio("2026-06-10T02:59:00Z");
        expect(await consumir()).toBe(true);
        expect(await consumir()).toBe(true);
        expect(await consumir()).toBe(false);
        // 00:00 de 10/06 em São Paulo.
        await definirRelogio("2026-06-10T03:00:00Z");
        expect(await consumir()).toBe(true);
        expect(await consumir()).toBe(true);
        expect(await consumir()).toBe(false);
        expect((await usadoDoEstudante(EST_D)).map((l) => `${l.dia}:${l.usado}`)).toEqual([
          "2026-06-09:2",
          "2026-06-10:2",
        ]);
      });
    });

    describe("adquirirSlot e liberarSlot: trava de concorrência por provedor", () => {
      const recusas = async (provedor: string) =>
        (
          await admin.query<{ motivo: string; estudante_id: string | null }>(
            "select motivo, estudante_id::text from acervo.assistente_recusa where provedor = $1",
            [provedor],
          )
        ).rows;

      it(`${CONCORRENTES_DO_SLOT} pedidos simultâneos com ${SLOTS} slots: 3 passam, 47 voltam null e ficam REGISTRADOS, ${RODADAS} vezes seguidas`, async () => {
        for (let rodada = 0; rodada < RODADAS; rodada++) {
          const p = await novoProvedor();
          const r = await Promise.all(
            Array.from({ length: CONCORRENTES_DO_SLOT }, (_, i) =>
              livro.adquirirSlot({ provedor: p, ttlSegundos: 600, por: POR(i + 1) }),
            ),
          );
          const ganhos = r.filter((n): n is number => n !== null);
          expect(ganhos.length).toBe(3);
          expect(r.filter((n) => n === null).length).toBe(47);
          expect([...ganhos].sort()).toEqual([1, 2, 3]);
          const registradas = await recusas(p);
          expect(registradas.length).toBe(47);
          expect(new Set(registradas.map((l) => l.motivo))).toEqual(new Set(["ocupado"]));
        }
      });

      it("o provedor semeado pela migração (slots 1 a 3 livres, sem hora) já é adquirível", async () => {
        const r = await Promise.all(
          Array.from({ length: 5 }, (_, i) =>
            livro.adquirirSlot({ provedor: SEMEADO, ttlSegundos: 60, por: POR(i + 100) }),
          ),
        );
        expect(r.filter((n) => n !== null).length).toBe(3);
        expect((await recusas(SEMEADO)).length).toBe(2);
      });

      it("a recusa guarda o Estudante só como uuid quando o chamador o informa, e nenhum texto", async () => {
        const p = await novoProvedor({ slots: 1 });
        expect(await livro.adquirirSlot({ provedor: p, ttlSegundos: 60, por: POR(1) })).toBe(1);
        expect(
          await livro.adquirirSlot({
            provedor: p,
            ttlSegundos: 60,
            por: POR(2),
            estudanteId: EST_A,
          }),
        ).toBeNull();
        expect(await recusas(p)).toEqual([{ motivo: "ocupado", estudante_id: EST_A }]);
        // T-03-85: nenhuma coluna das tabelas do livro guarda texto livre de pergunta (só `motivo`, limitado a 200).
        const colunas = await admin.query<{ tabela: string; coluna: string; tipo: string }>(
          `select table_name as tabela, column_name as coluna, data_type as tipo from information_schema.columns
          where table_schema = 'acervo' and table_name in ('assistente_uso_janela', 'assistente_uso_estudante_dia', 'assistente_slot', 'assistente_recusa')
            and data_type in ('text', 'character varying', 'json', 'jsonb') order by 1, 2`,
        );
        expect(colunas.rows.map((c) => `${c.tabela}.${c.coluna}`)).toEqual([
          "assistente_recusa.motivo",
          "assistente_recusa.provedor",
          "assistente_slot.provedor",
          "assistente_uso_janela.dimensao",
          "assistente_uso_janela.janela",
          "assistente_uso_janela.provedor",
        ]);
      });

      it("liberarSlot devolve a vaga; só quem a tem a libera; liberar duas vezes não libera nada", async () => {
        const p = await novoProvedor({ slots: 1 });
        const n = await livro.adquirirSlot({ provedor: p, ttlSegundos: 600, por: POR(1) });
        expect(n).toBe(1);
        expect(await livro.adquirirSlot({ provedor: p, ttlSegundos: 600, por: POR(2) })).toBeNull();
        // Outro dono não libera a vaga.
        expect(await livro.liberarSlot({ provedor: p, n: 1, por: POR(2) })).toBe(false);
        expect(await livro.adquirirSlot({ provedor: p, ttlSegundos: 600, por: POR(3) })).toBeNull();
        expect(await livro.liberarSlot({ provedor: p, n: 1, por: POR(1) })).toBe(true);
        expect(await livro.liberarSlot({ provedor: p, n: 1, por: POR(1) })).toBe(false);
        expect(await livro.adquirirSlot({ provedor: p, ttlSegundos: 600, por: POR(4) })).toBe(1);
      });

      it("slot de função que morreu expira pelo TTL, no relógio do banco", async () => {
        const p = await novoProvedor({ slots: 1 });
        await definirRelogio("2026-06-10T12:00:00Z");
        expect(await livro.adquirirSlot({ provedor: p, ttlSegundos: 30, por: POR(1) })).toBe(1);
        await definirRelogio("2026-06-10T12:00:29Z");
        expect(await livro.adquirirSlot({ provedor: p, ttlSegundos: 30, por: POR(2) })).toBeNull();
        await definirRelogio("2026-06-10T12:00:30Z");
        expect(await livro.adquirirSlot({ provedor: p, ttlSegundos: 30, por: POR(3) })).toBe(1);
        // A função que morreu (POR 1) acorda tarde e tenta liberar: não derruba a vaga de quem a tem agora.
        expect(await livro.liberarSlot({ provedor: p, n: 1, por: POR(1) })).toBe(false);
        expect(await livro.adquirirSlot({ provedor: p, ttlSegundos: 30, por: POR(4) })).toBeNull();
      });

      it("limite de concorrência menor que os slots semeados vale: só n <= limite é adquirível", async () => {
        const p = await novoProvedor({ slots: 3, concorrencia: 2 });
        const r = await Promise.all(
          Array.from({ length: 10 }, (_, i) =>
            livro.adquirirSlot({ provedor: p, ttlSegundos: 60, por: POR(i + 1) }),
          ),
        );
        expect(r.filter((n) => n !== null).sort()).toEqual([1, 2]);
        const zero = await novoProvedor({ slots: 3, concorrencia: 0 });
        expect(
          await livro.adquirirSlot({ provedor: zero, ttlSegundos: 60, por: POR(1) }),
        ).toBeNull();
      });

      it("TTL inválido é recusado antes do SQL", async () => {
        const p = await novoProvedor({ slots: 1 });
        for (const ttlSegundos of [0, -1, 1.5, Number.NaN, 86_401]) {
          await expect(
            livro.adquirirSlot({ provedor: p, ttlSegundos, por: POR(1) }),
          ).rejects.toThrow();
        }
        await expect(
          livro.adquirirSlot({ provedor: p, ttlSegundos: 60, por: "nao-e-uuid" }),
        ).rejects.toThrow();
      });
    });

    describe("ajustarUnidades: correção de contabilidade, não um limite novo", () => {
      it("soma e subtrai o delta, cria a linha se faltar, nunca fica abaixo de 0 e não consulta limite", async () => {
        const p = await novoProvedor();
        const consumo = await livro.consumirComJanela({
          provedor: p,
          dimensao: "unidades",
          janela: "dia",
          quantidade: 5,
          limite: 10,
        });
        expect(consumo).toEqual({ inicio: await inicioAgora("dia") });
        const inicio = await inicioAgora("dia");
        await livro.ajustarUnidades({ provedor: p, janela: "dia", inicio, delta: 7 });
        // 12 > limite 10: o ajuste não é um pedido, entra mesmo assim; o próximo pedido é que não passa.
        expect(await usadoDe(p, "unidades", "dia")).toBe("12");
        expect(
          await livro.consumir({ provedor: p, dimensao: "unidades", janela: "dia", limite: 10 }),
        ).toBe(false);
        await livro.ajustarUnidades({ provedor: p, janela: "dia", inicio, delta: -4 });
        expect(await usadoDe(p, "unidades", "dia")).toBe("8");
        expect(
          await livro.consumir({
            provedor: p,
            dimensao: "unidades",
            janela: "dia",
            quantidade: 2,
            limite: 10,
          }),
        ).toBe(true);
        await livro.ajustarUnidades({ provedor: p, janela: "dia", inicio, delta: -1000 });
        expect(await usadoDe(p, "unidades", "dia")).toBe("0");
        // Linha ausente: delta negativo não cria dívida; delta positivo cria a linha.
        const outro = await novoProvedor();
        const inicioDoMes = await inicioAgora("mes");
        await livro.ajustarUnidades({
          provedor: outro,
          janela: "mes",
          inicio: inicioDoMes,
          delta: -3,
        });
        expect(await usadoDe(outro, "unidades", "mes")).toBe("0");
        await livro.ajustarUnidades({
          provedor: outro,
          janela: "mes",
          inicio: inicioDoMes,
          delta: 40,
        });
        expect(await usadoDe(outro, "unidades", "mes")).toBe("40");
      });

      it("não mexe na dimensão de pedidos e 40 ajustes simultâneos somam sem perda", async () => {
        const p = await novoProvedor();
        expect(
          await livro.consumir({ provedor: p, dimensao: "pedidos", janela: "dia", limite: 5 }),
        ).toBe(true);
        const inicio = await inicioAgora("dia");
        await Promise.all(
          Array.from({ length: 40 }, () =>
            livro.ajustarUnidades({ provedor: p, janela: "dia", inicio, delta: 2 }),
          ),
        );
        expect(await usadoDe(p, "unidades", "dia")).toBe("80");
        expect(await usadoDe(p, "pedidos", "dia")).toBe("1");
      });

      it("o ajuste tardio corrige a janela em que o consumo foi gasto, nunca a de agora (virada da meia-noite UTC)", async () => {
        const p = await novoProvedor();
        const pedido = {
          provedor: p,
          dimensao: "unidades" as const,
          janela: "dia" as const,
          limite: 10,
        };
        await definirRelogio("2026-06-10T23:59:59Z");
        const antes = await livro.consumirComJanela({ ...pedido, quantidade: 5 });
        expect(antes).toEqual({ inicio: "2026-06-10T00:00:00Z" });
        await definirRelogio("2026-06-11T00:00:00Z");
        const depois = await livro.consumirComJanela({ ...pedido, quantidade: 10 });
        expect(depois).toEqual({ inicio: "2026-06-11T00:00:00Z" });
        // A resposta do primeiro consumo chega depois da virada e informa 1 unidade em vez de 5: a correção de -4 é da janela de 10/06.
        await livro.ajustarUnidades({
          provedor: p,
          janela: "dia",
          inicio: antes?.inicio as string,
          delta: -4,
        });
        expect((await linhasDeJanela(p)).map((l) => `${l.inicio}:${l.usado}`)).toEqual([
          "2026-06-10T00:00:00:1",
          "2026-06-11T00:00:00:10",
        ]);
        // A janela de 11/06 segue cheia: o ajuste não liberou nada nela.
        expect(await livro.consumir({ ...pedido, quantidade: 4 })).toBe(false);
      });

      it("a chave da janela sai em cada janela (minuto, dia, mês) e é null quando estoura", async () => {
        const p = await novoProvedor();
        await definirRelogio("2026-06-10T12:34:56Z");
        const base = { provedor: p, dimensao: "pedidos" as const, limite: 1 };
        expect(await livro.consumirComJanela({ ...base, janela: "minuto" })).toEqual({
          inicio: "2026-06-10T12:34:00Z",
        });
        expect(await livro.consumirComJanela({ ...base, janela: "dia" })).toEqual({
          inicio: "2026-06-10T00:00:00Z",
        });
        expect(await livro.consumirComJanela({ ...base, janela: "mes" })).toEqual({
          inicio: "2026-06-01T00:00:00Z",
        });
        expect(await livro.consumirComJanela({ ...base, janela: "dia" })).toBeNull();
      });

      it("a chave que não é o começo exato da janela é recusada antes do SQL (nenhuma linha nasce)", async () => {
        const p = await novoProvedor();
        const casos: [Janela, string][] = [
          ["dia", "2026-06-10T12:00:00Z"],
          ["dia", "2026-06-10T00:00:00+00:00"],
          ["dia", "2026-06-10"],
          ["dia", "2026-06-10T00:00:00Z; drop table acervo.assistente_slot"],
          ["mes", "2026-06-10T00:00:00Z"],
          ["mes", "2026-13-01T00:00:00Z"],
          ["minuto", "2026-06-10T12:34:56Z"],
          ["minuto", "2026-06-10T24:00:00Z"],
          ["dia", ""],
        ];
        for (const [jan, inicio] of casos) {
          await expect(
            livro.ajustarUnidades({ provedor: p, janela: jan, inicio, delta: 3 }),
          ).rejects.toThrow();
        }
        expect(await linhasDeJanela(p)).toEqual([]);
        // Controle positivo: a forma certa de cada janela passa.
        await livro.ajustarUnidades({
          provedor: p,
          janela: "minuto",
          inicio: "2026-06-10T12:34:00Z",
          delta: 1,
        });
        await livro.ajustarUnidades({
          provedor: p,
          janela: "mes",
          inicio: "2026-06-01T00:00:00Z",
          delta: 1,
        });
        expect((await linhasDeJanela(p)).length).toBe(2);
      });

      it("delta inválido é recusado antes do SQL", async () => {
        const p = await novoProvedor();
        const inicio = await inicioAgora("dia");
        for (const delta of [1.5, Number.NaN, Number.POSITIVE_INFINITY, 2 ** 53]) {
          await expect(
            livro.ajustarUnidades({ provedor: p, janela: "dia", inicio, delta }),
          ).rejects.toThrow();
        }
        expect(await linhasDeJanela(p)).toEqual([]);
      });
    });

    describe("lerConfiguracao e lerProvedor", () => {
      it("a configuração inicial é a fechada: desligado, cota 0, crédito 0", async () => {
        expect(await livro.lerConfiguracao()).toEqual({
          ligado: false,
          cotaDiariaEstudante: 0,
          creditoMensalUnidades: 0,
        });
      });

      it("lê o que o dono do banco configurou, inclusive crédito além de 32 bits", async () => {
        await admin.query(
          "update acervo.assistente_configuracao set ligado = true, cota_diaria_estudante = 7, credito_mensal_unidades = 5000000000",
        );
        try {
          expect(await livro.lerConfiguracao()).toEqual({
            ligado: true,
            cotaDiariaEstudante: 7,
            creditoMensalUnidades: 5_000_000_000,
          });
        } finally {
          await admin.query(
            "update acervo.assistente_configuracao set ligado = false, cota_diaria_estudante = 0, credito_mensal_unidades = 0",
          );
        }
      });

      it("o provedor semeado tem os limites nulos lidos como 0 e concorrência 3", async () => {
        expect(await livro.lerProvedor(SEMEADO)).toEqual({
          id: SEMEADO,
          ativo: false,
          limiteRpm: 0,
          limiteRpd: 0,
          limiteUnidadesDia: 0,
          limiteConcorrencia: 3,
        });
      });

      it("lê limites configurados; provedor inexistente devolve null", async () => {
        const p = await novoProvedor();
        await admin.query(
          "update acervo.assistente_provedor set ativo = true, limite_rpm = 30, limite_rpd = 300, limite_unidades_dia = 10000 where id = $1",
          [p],
        );
        expect(await livro.lerProvedor(p)).toEqual({
          id: p,
          ativo: true,
          limiteRpm: 30,
          limiteRpd: 300,
          limiteUnidadesDia: 10_000,
          limiteConcorrencia: 3,
        });
        expect(await livro.lerProvedor("nao-existe")).toBeNull();
      });
    });

    describe("lerUsoDoEstudante e lerUsoDaJanela: só leitura (plano 04-30, ASST-09, ASST-10)", () => {
      const contagemDeLinhas = async () =>
        (
          await admin.query<{ e: string; j: string }>(
            "select (select count(*) from acervo.assistente_uso_estudante_dia)::text as e, (select count(*) from acervo.assistente_uso_janela)::text as j",
          )
        ).rows[0];

      it("estudante que ainda não usou lê 0 e a leitura NÃO cria linha", async () => {
        const id = "00000000-0000-4000-8000-0000000000f6";
        await admin.query(
          `insert into auth."user" (id, email, role) values ($1, $2, 'estudante')`,
          [id, "livro-leitura-zero@convite.example"],
        );
        const antes = await contagemDeLinhas();
        expect(await livro.lerUsoDoEstudante(id)).toBe(0);
        expect(await contagemDeLinhas()).toEqual(antes);
        // controle positivo: depois de consumir, a mesma leitura vê 1
        await livro.consumirDoEstudante({ estudanteId: id, cota: 5 });
        expect(await livro.lerUsoDoEstudante(id)).toBe(1);
      });

      it("lê as perguntas usadas HOJE em São Paulo, e o dia vira à meia-noite de São Paulo (03:00 UTC)", async () => {
        const id = "00000000-0000-4000-8000-0000000000e5";
        await admin.query(
          `insert into auth."user" (id, email, role) values ($1, $2, 'estudante')`,
          [id, "livro-leitura@convite.example"],
        );
        await definirRelogio("2026-07-10T02:59:00Z");
        expect(await livro.lerUsoDoEstudante(id)).toBe(0);
        for (let i = 0; i < 3; i++) await livro.consumirDoEstudante({ estudanteId: id, cota: 9 });
        expect(await livro.lerUsoDoEstudante(id)).toBe(3);
        // 00:00 de 10/07 em São Paulo: outro dia, contagem zerada (a de ontem continua no livro).
        await definirRelogio("2026-07-10T03:00:00Z");
        expect(await livro.lerUsoDoEstudante(id)).toBe(0);
        await livro.consumirDoEstudante({ estudanteId: id, cota: 9 });
        expect(await livro.lerUsoDoEstudante(id)).toBe(1);
      });

      it("id que não é uuid é recusado antes do SQL; cada Estudante lê só o seu", async () => {
        await expect(livro.lerUsoDoEstudante("nao-e-uuid")).rejects.toThrow();
        const gastoPorA = await livro.lerUsoDoEstudante(EST_A);
        await livro.consumirDoEstudante({ estudanteId: EST_A, cota: 99 });
        expect(await livro.lerUsoDoEstudante(EST_A)).toBe(gastoPorA + 1);
        const doB = await livro.lerUsoDoEstudante(EST_B);
        await livro.consumirDoEstudante({ estudanteId: EST_A, cota: 99 });
        expect(await livro.lerUsoDoEstudante(EST_B)).toBe(doB);
      });

      it("a janela corrente: lê o usado do dia (UTC) e do mês, 0 sem linha, sem criar linha", async () => {
        const p = await novoProvedor();
        const antes = await contagemDeLinhas();
        expect(
          await livro.lerUsoDaJanela({ provedor: p, dimensao: "unidades", janela: "dia" }),
        ).toBe(0);
        expect(await contagemDeLinhas()).toEqual(antes);
        await definirRelogio("2026-09-15T23:59:00Z");
        await livro.consumirComJanela({
          provedor: p,
          dimensao: "unidades",
          janela: "dia",
          quantidade: 40,
          limite: 100,
        });
        await livro.consumirComJanela({
          provedor: p,
          dimensao: "unidades",
          janela: "mes",
          quantidade: 70,
          limite: 1000,
        });
        expect(
          await livro.lerUsoDaJanela({ provedor: p, dimensao: "unidades", janela: "dia" }),
        ).toBe(40);
        expect(
          await livro.lerUsoDaJanela({ provedor: p, dimensao: "unidades", janela: "mes" }),
        ).toBe(70);
        // pedidos é outra dimensão: não mistura
        expect(
          await livro.lerUsoDaJanela({ provedor: p, dimensao: "pedidos", janela: "dia" }),
        ).toBe(0);
        // virou o dia UTC (ainda 21:00 em São Paulo): o dia zera e o mês segue
        await definirRelogio("2026-09-16T00:00:00Z");
        expect(
          await livro.lerUsoDaJanela({ provedor: p, dimensao: "unidades", janela: "dia" }),
        ).toBe(0);
        expect(
          await livro.lerUsoDaJanela({ provedor: p, dimensao: "unidades", janela: "mes" }),
        ).toBe(70);
        // virou o mês
        await definirRelogio("2026-10-01T00:00:00Z");
        expect(
          await livro.lerUsoDaJanela({ provedor: p, dimensao: "unidades", janela: "mes" }),
        ).toBe(0);
      });

      it("valor ilegível e pedido inválido falham alto, nunca viram 0", async () => {
        await expect(
          livro.lerUsoDaJanela({ provedor: "x y", dimensao: "unidades", janela: "dia" }),
        ).rejects.toThrow();
        await expect(
          livro.lerUsoDaJanela({ provedor: SEMEADO, dimensao: "xis" as never, janela: "dia" }),
        ).rejects.toThrow();
        await expect(
          livro.lerUsoDaJanela({ provedor: SEMEADO, dimensao: "unidades", janela: "ano" as never }),
        ).rejects.toThrow();
      });
    });

    describe("o módulo não guarda cota em memória nem usa o relógio da Vercel (T3.3)", () => {
      it("o código não tem setTimeout, new Map nem Date.now", () => {
        const sem = readFileSync(FONTE_DO_MODULO, "utf8")
          .split("\n")
          .filter((l) => !l.trimStart().startsWith("//") && !l.trimStart().startsWith("*"))
          .join("\n");
        expect(sem).not.toMatch(/setTimeout|new Map|Date\.now|new Date\(|performance\.now/);
      });
    });
  },
);
