import { randomUUID } from "node:crypto";
import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { fabricarComAdmin } from "@/db/com-admin";
import { fabricarComEstudante } from "@/db/com-estudante";
import { decidirRetorno } from "@/modules/retornos/admin-decidir";
import { LIMITE_DE_PENDENTES } from "@/modules/retornos/campos";
import { enviarRetorno } from "@/modules/retornos/enviar";
import { urlDoPapel } from "../../../src/db/url";
import {
  type BancoDeExecucao,
  criarBancoPreparado,
  removerBancoDeExecucao,
} from "../../support/banco-local";
import { criarSessaoDeTeste } from "../../support/sessao-admin-banco";

// Plano 06-21 (RET-03, RET-05; AD6-04; T-06-36): as corridas do limite de pendentes (0060) e da decisão (0059) pelas funções DO MÓDULO
// (`enviarRetorno`, `decidirRetorno`) sobre pools de várias conexões, com a barreira do molde das Propostas (05-24): cada chamada espera,
// DENTRO da transação já aberta, até as N chamadas da rodada estarem com a transação aberta ao mesmo tempo. Banco descartável SÓ deste
// arquivo (nunca o Neon). Asserções só para as linhas da própria rodada. Texto de teste genérico.
//
// CONTROLE NEGATIVO: no mesmo banco descartável, a função do gatilho é trocada por uma cópia SEM `pg_advisory_xact_lock` e o mesmo cenário
// de dois envios precisa estourar o limite em ao menos uma rodada (prova que a corrida é exercida); a função original é restaurada no
// `finally` e conferida byte a byte. Este describe roda por último e é o único que mexe na função.

const emNeon = () => inject("alvoBanco") === "neon";

const RETORNO = "privado.retorno";
const DECISAO = "admin.decisao_de_retorno";
const MOTIVO = "Motivo de teste genérico.";
const RODADAS = 20;
const RODADAS_DO_CONTROLE = 50;

type Barreira = { esperar: () => Promise<void>; chegaram: () => number };

/** Barreira de N participantes; estoura (e reprova o teste) se nem todos chegarem. */
function barreira(n: number, ms = 20_000): Barreira {
  let chegaram = 0;
  let abrir: () => void = () => {};
  const aberta = new Promise<void>((r) => {
    abrir = r;
  });
  return {
    chegaram: () => chegaram,
    esperar: async () => {
      chegaram += 1;
      if (chegaram === n) abrir();
      let relogio: NodeJS.Timeout | undefined;
      const estouro = new Promise<never>((_, rej) => {
        relogio = setTimeout(() => rej(new Error(`barreira: ${chegaram}/${n} chegaram`)), ms);
      });
      try {
        await Promise.race([aberta, estouro]);
      } finally {
        clearTimeout(relogio);
      }
    },
  };
}

describe.skipIf(emNeon())("concorrência do Retorno (plano 06-21)", () => {
  let banco: BancoDeExecucao | undefined;
  let dono: pg.Client;
  let pool: pg.Pool;
  let comAdmin: ReturnType<typeof fabricarComAdmin>;
  let comEstudante: ReturnType<typeof fabricarComEstudante>;
  let admin = "";

  const portaDeAdmin =
    (b: Barreira): typeof comAdmin =>
    (sessaoId, fn, opcoes) =>
      comAdmin(
        sessaoId,
        async (tx) => {
          await b.esperar();
          return fn(tx);
        },
        opcoes,
      );

  const portaDeEstudante =
    (b: Barreira): typeof comEstudante =>
    (id, fn, opcoes) =>
      comEstudante(
        id,
        async (tx) => {
          await b.esperar();
          return fn(tx);
        },
        opcoes,
      );

  const novoEstudante = async () => {
    const id = randomUUID();
    await dono.query(`insert into auth."user" (id, email, role) values ($1, $2, 'estudante')`, [
      id,
      `c-${id.slice(0, 8)}@exemplo.invalid`,
    ]);
    return id;
  };

  const corpo = () => ({ tipo: "ajuste", alvo: "site", texto: `Texto de teste ${randomUUID()}` });

  const semear = async (estudante: string, n: number) => {
    for (let k = 0; k < n; k++)
      await dono.query(
        `insert into ${RETORNO} (estudante_id, tipo, alvo, texto) values ($1, 'ajuste', 'site', $2)`,
        [estudante, `Semente ${randomUUID()}`],
      );
  };

  const contar = async (consulta: string, params: unknown[]) =>
    (await dono.query<{ n: number }>(`select count(*)::int as n from ${consulta}`, params)).rows[0]
      ?.n ?? -1;

  const pendentes = (estudante: string) =>
    contar(`${RETORNO} where estudante_id = $1`, [estudante]);

  beforeAll(async () => {
    const preparado = await criarBancoPreparado();
    banco = preparado.banco;
    dono = new pg.Client({ connectionString: banco.url });
    await dono.connect();
    // O teto diário (migração 0064) tem teste e autoverificação próprios: aqui o gatilho dele sai do banco DESTE arquivo, que mede a 0060 sozinha
    // (a contagem de gatilhos da autoverificação e o `reaplicar` da migração não conhecem o da 0064).
    await dono.query("drop trigger if exists limitar_retornos_por_dia on privado.retorno");
    pool = new pg.Pool({
      connectionString: urlDoPapel("app", { agrupada: false }, preparado.env),
      max: 12,
    });
    pool.on("error", () => {});
    const db = drizzle(pool);
    comAdmin = fabricarComAdmin(
      () => db,
      async () => undefined,
    );
    comEstudante = fabricarComEstudante(
      () => db,
      async () => undefined,
    );
    admin = (await criarSessaoDeTeste(dono, "admin-com-segundo-fator")).sessaoId;
  }, 120_000);

  afterAll(async () => {
    await pool?.end().catch(() => {});
    await dono?.end().catch(() => {});
    if (banco) await removerBancoDeExecucao(banco.nome);
  });

  describe("envios simultâneos (RET-03, AD6-04)", () => {
    it(`4 pendentes e 2 envios juntos do mesmo Estudante, ${RODADAS} rodadas: 1 ok e 1 limite, total 5`, async () => {
      expect(LIMITE_DE_PENDENTES).toBe(5);
      for (let i = 0; i < RODADAS; i++) {
        const estudante = await novoEstudante();
        await semear(estudante, LIMITE_DE_PENDENTES - 1);
        expect(await pendentes(estudante)).toBe(4);
        const b = barreira(2);
        const porta = portaDeEstudante(b);
        const resultados = await Promise.all([
          enviarRetorno(estudante, corpo(), { porta }),
          enviarRetorno(estudante, corpo(), { porta }),
        ]);
        expect(b.chegaram()).toBe(2);
        expect(resultados.filter((r) => r.ok)).toHaveLength(1);
        expect(resultados.filter((r) => !r.ok && r.motivo === "limite")).toHaveLength(1);
        expect(await pendentes(estudante)).toBe(LIMITE_DE_PENDENTES);
      }
    }, 120_000);

    it(`dois Estudantes com 4 pendentes cada, envios juntos, ${RODADAS} rodadas: os dois gravam (a trava é por Estudante)`, async () => {
      for (let i = 0; i < RODADAS; i++) {
        const a = await novoEstudante();
        const c = await novoEstudante();
        await semear(a, LIMITE_DE_PENDENTES - 1);
        await semear(c, LIMITE_DE_PENDENTES - 1);
        const b = barreira(2);
        const porta = portaDeEstudante(b);
        const resultados = await Promise.all([
          enviarRetorno(a, corpo(), { porta }),
          enviarRetorno(c, corpo(), { porta }),
        ]);
        expect(b.chegaram()).toBe(2);
        expect(resultados.map((r) => r.ok)).toEqual([true, true]);
        expect(await pendentes(a)).toBe(LIMITE_DE_PENDENTES);
        expect(await pendentes(c)).toBe(LIMITE_DE_PENDENTES);
      }
    }, 120_000);
  });

  describe("decisões simultâneas do mesmo retorno (RET-05)", () => {
    it(`cinco decisões juntas (3 acatadas, 2 recusadas), ${RODADAS} rodadas: 1 ok, 4 já decididas, 1 linha`, async () => {
      for (let i = 0; i < RODADAS; i++) {
        const estudante = await novoEstudante();
        await semear(estudante, 1);
        const retornoId = (
          await dono.query<{ id: string }>(`select id from ${RETORNO} where estudante_id = $1`, [
            estudante,
          ])
        ).rows[0]?.id as string;
        const b = barreira(5);
        const porta = portaDeAdmin(b);
        const decisoes: ("acatado" | "recusado")[] =
          i % 2 === 0
            ? ["acatado", "recusado", "acatado", "recusado", "acatado"]
            : ["recusado", "acatado", "recusado", "acatado", "acatado"];
        const resultados = await Promise.all(
          decisoes.map((decisao) =>
            decidirRetorno(admin, retornoId, { decisao, motivo: MOTIVO }, { porta }),
          ),
        );
        expect(b.chegaram()).toBe(5);
        const oks = resultados.filter((r) => r.ok);
        expect(oks).toHaveLength(1);
        expect(resultados.filter((r) => !r.ok && r.motivo === "ja-decidido")).toHaveLength(4);
        const linhas = await dono.query<{ decisao: string }>(
          `select decisao from ${DECISAO} where retorno_id = $1`,
          [retornoId],
        );
        expect(linhas.rows).toHaveLength(1);
        const ok = oks[0];
        expect(ok?.ok && ok.decisao).toBe(linhas.rows[0]?.decisao);
      }
    }, 120_000);
  });

  describe("controle negativo: sem a trava consultiva o limite estoura (rodar por último)", () => {
    it("a função sem pg_advisory_xact_lock deixa passar o 6º em ao menos uma rodada; a original é restaurada", async () => {
      const def = async () =>
        (
          await dono.query<{ d: string }>(
            `select pg_get_functiondef('privado.limitar_retornos_pendentes()'::regprocedure) as d`,
          )
        ).rows[0]?.d as string;
      const original = await def();
      // O controle só vale se a trava está mesmo na função (controle positivo do instrumento).
      expect(original).toContain("pg_advisory_xact_lock");
      const semTrava = original.replace(/perform pg_advisory_xact_lock\([^;]*\);/, "perform 1;");
      expect(semTrava).not.toContain("pg_advisory_xact_lock");
      let estouros = 0;
      let rodadas = 0;
      try {
        await dono.query(semTrava);
        for (; rodadas < RODADAS_DO_CONTROLE && estouros === 0; rodadas++) {
          const estudante = await novoEstudante();
          await semear(estudante, LIMITE_DE_PENDENTES - 1);
          const b = barreira(2);
          const porta = portaDeEstudante(b);
          const resultados = await Promise.all([
            enviarRetorno(estudante, corpo(), { porta }),
            enviarRetorno(estudante, corpo(), { porta }),
          ]);
          expect(b.chegaram()).toBe(2);
          if ((await pendentes(estudante)) > LIMITE_DE_PENDENTES) {
            estouros += 1;
            expect(resultados.filter((r) => r.ok)).toHaveLength(2);
          }
        }
      } finally {
        await dono.query(original);
      }
      console.info(`[06-21] controle sem trava: ${estouros} estouro(s) em ${rodadas} rodada(s)`);
      expect(estouros).toBeGreaterThan(0);
      // Restaurada: a função é a original e a trava está de volta.
      expect(await def()).toBe(original);
    }, 180_000);
  });
});
