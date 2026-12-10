import { randomUUID } from "node:crypto";
import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import type { obterDb } from "@/db/cliente";
import { fabricarComAdmin } from "@/db/com-admin";
import { fabricarComEstudante } from "@/db/com-estudante";
import { removerConta } from "@/modules/privacidade/remover-conta";
import { decidirProposta } from "@/modules/propostas-de-fonte/admin-decidir";
import { LIMITE_DE_PENDENTES } from "@/modules/propostas-de-fonte/campos";
import { enviarProposta } from "@/modules/propostas-de-fonte/enviar";
import { urlDoPapel } from "../../../src/db/url";
import {
  type BancoDeExecucao,
  criarBancoPreparado,
  removerBancoDeExecucao,
} from "../../support/banco-local";
import { criarSessaoDeTeste } from "../../support/sessao-admin-banco";

// Plano 05-24 (PROP-01, PROP-03; AD5-02, AD5-08; T-05-66 a T-05-68): as corridas que o teste sequencial não vê, pelas funções DO MÓDULO
// (`decidirProposta`, `enviarProposta`, `removerConta`) sobre pools de várias conexões. Banco descartável SÓ deste arquivo (nunca o Neon;
// nenhum outro arquivo o usa), mas toda asserção vale só para as linhas da própria rodada, por id ou por título único, nunca para total
// do banco. Texto de teste genérico, nunca de Proposta real.
//
// PROVA DE QUE A CORRIDA ACONTECEU: cada chamada passa por uma porta que, DENTRO da transação já aberta e antes de qualquer SQL da função,
// espera numa barreira até as N chamadas da rodada estarem com a transação aberta ao mesmo tempo. Se o pool não der N conexões
// simultâneas, a barreira estoura por tempo e o teste reprova; passando, as N transações coexistiram (`chegaram === N`, asserido).

const emNeon = () => inject("alvoBanco") === "neon";

const PROPOSTA = "privado.proposta_de_fonte";
const DECISAO = "admin.decisao_de_proposta_de_fonte";
const TAREFA = "admin.tarefa_de_ficha";
const MOTIVO = "Motivo de teste genérico.";
const RODADAS = 20;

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

const pausa = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

describe.skipIf(emNeon())("concorrência das Propostas de fonte (plano 05-24)", () => {
  let banco: BancoDeExecucao | undefined;
  let dono: pg.Client;
  let pool: pg.Pool;
  let db: ReturnType<typeof obterDb>;
  let comAdmin: ReturnType<typeof fabricarComAdmin>;
  let comEstudante: ReturnType<typeof fabricarComEstudante>;
  let admin = "";

  /** A porta do Admin, com a barreira dentro da transação já aberta. */
  const portaDeAdmin =
    (b: Barreira, atraso = 0): typeof comAdmin =>
    (sessaoId, fn, opcoes) =>
      comAdmin(
        sessaoId,
        async (tx) => {
          await b.esperar();
          if (atraso > 0) await pausa(atraso);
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

  const semearProposta = async (estudante: string, titulo = `Título ${randomUUID()}`) => {
    const r = await dono.query<{ id: string }>(
      `insert into ${PROPOSTA} (estudante_id, autor, titulo, edicao, motivo)
       values ($1, 'Autor de teste', $2, 'Edição de teste', 'Motivo do Estudante.') returning id`,
      [estudante, titulo],
    );
    return (r.rows[0] as { id: string }).id;
  };

  const corpo = (titulo: string) => ({
    autor: "Autor de teste",
    titulo,
    edicao: "Edição de teste",
    motivo: "Motivo de teste genérico.",
  });

  const contar = async (consulta: string, params: unknown[]) =>
    (await dono.query<{ n: number }>(`select count(*)::int as n from ${consulta}`, params)).rows[0]
      ?.n ?? -1;

  beforeAll(async () => {
    const preparado = await criarBancoPreparado();
    banco = preparado.banco;
    dono = new pg.Client({ connectionString: banco.url });
    await dono.connect();
    // O teto diário (migração 0064) tem teste e autoverificação próprios: aqui o gatilho dele sai do banco DESTE arquivo, que mede a 0057 sozinha
    // (a contagem de gatilhos da autoverificação e o `reaplicar` da migração não conhecem o da 0064).
    await dono.query(
      "drop trigger if exists limitar_propostas_por_dia on privado.proposta_de_fonte",
    );
    pool = new pg.Pool({
      connectionString: urlDoPapel("app", { agrupada: false }, preparado.env),
      max: 8,
    });
    pool.on("error", () => {});
    db = drizzle(pool);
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

  describe("decisões simultâneas da mesma Proposta (PROP-03, AD5-02)", () => {
    it(`cinco decisões juntas (3 aprovações, 2 recusas), ${RODADAS} rodadas: uma vence, a tarefa acompanha`, async () => {
      const vencedoras: Record<string, number> = { aprovada: 0, recusada: 0 };
      let rodadas = 0;
      for (let i = 0; i < RODADAS; i++) {
        const estudante = await novoEstudante();
        const titulo = `Título ${randomUUID()}`;
        const propostaId = await semearProposta(estudante, titulo);
        const b = barreira(5);
        const porta = portaDeAdmin(b);
        // Ordem alternada para a vencedora não ser sempre a mesma por posição.
        const decisoes: ("aprovada" | "recusada")[] =
          i % 2 === 0
            ? ["aprovada", "recusada", "aprovada", "recusada", "aprovada"]
            : ["recusada", "aprovada", "recusada", "aprovada", "aprovada"];
        const resultados = await Promise.all(
          decisoes.map((decisao) =>
            decidirProposta(admin, { propostaId, decisao, motivo: MOTIVO }, { porta }),
          ),
        );
        // A corrida aconteceu: as cinco transações coexistiram.
        expect(b.chegaram()).toBe(5);
        expect(resultados).toHaveLength(5);

        const oks = resultados.filter((r) => r.ok);
        const jaDecididas = resultados.filter((r) => !r.ok && r.motivo === "ja-decidida");
        expect(oks).toHaveLength(1);
        expect(jaDecididas).toHaveLength(4);

        const linhas = await dono.query<{ decisao: string }>(
          `select decisao from ${DECISAO} where proposta_id = $1`,
          [propostaId],
        );
        expect(linhas.rows).toHaveLength(1);
        const venceu = linhas.rows[0]?.decisao ?? "";
        const ok = oks[0];
        expect(ok?.ok && ok.decisao).toBe(venceu);

        const tarefas = await dono.query<{ id: string }>(
          `select id from ${TAREFA} where proposta_id = $1`,
          [propostaId],
        );
        expect(tarefas.rows).toHaveLength(venceu === "aprovada" ? 1 : 0);
        if (venceu === "aprovada") expect(ok?.ok && ok.tarefaId).toBe(tarefas.rows[0]?.id);
        else expect(ok?.ok && ok.tarefaId).toBeNull();
        expect(await contar(`${TAREFA} where titulo = $1`, [titulo])).toBe(
          venceu === "aprovada" ? 1 : 0,
        );
        vencedoras[venceu] = (vencedoras[venceu] ?? 0) + 1;
        rodadas += 1;
      }
      expect(rodadas).toBe(RODADAS);
      expect((vencedoras.aprovada ?? 0) + (vencedoras.recusada ?? 0)).toBe(RODADAS);
    }, 120_000);

    it("duas Propostas diferentes decididas juntas recebem as duas ok", async () => {
      const estudante = await novoEstudante();
      const ids = [await semearProposta(estudante), await semearProposta(estudante)];
      const b = barreira(2);
      const porta = portaDeAdmin(b);
      const resultados = await Promise.all(
        ids.map((propostaId) =>
          decidirProposta(admin, { propostaId, decisao: "aprovada", motivo: MOTIVO }, { porta }),
        ),
      );
      expect(b.chegaram()).toBe(2);
      expect(resultados.map((r) => r.ok)).toEqual([true, true]);
      for (const id of ids) {
        expect(await contar(`${DECISAO} where proposta_id = $1`, [id])).toBe(1);
        expect(await contar(`${TAREFA} where proposta_id = $1`, [id])).toBe(1);
      }
    });
  });

  describe("envios simultâneos do mesmo Estudante (PROP-01, AD5-08)", () => {
    it(`4 pendentes e 3 envios juntos de obras diferentes, ${RODADAS} rodadas: 1 ok e 2 limite`, async () => {
      expect(LIMITE_DE_PENDENTES).toBe(5);
      let rodadas = 0;
      for (let i = 0; i < RODADAS; i++) {
        const estudante = await novoEstudante();
        for (let k = 0; k < LIMITE_DE_PENDENTES - 1; k++) await semearProposta(estudante);
        expect(await contar(`${PROPOSTA} where estudante_id = $1`, [estudante])).toBe(4);
        const b = barreira(3);
        const porta = portaDeEstudante(b);
        const titulos = [0, 1, 2].map((k) => `Obra ${k} ${randomUUID()}`);
        const resultados = await Promise.all(
          titulos.map((t) => enviarProposta(estudante, corpo(t), { porta })),
        );
        expect(b.chegaram()).toBe(3);
        expect(resultados).toHaveLength(3);
        expect(resultados.filter((r) => r.ok)).toHaveLength(1);
        expect(resultados.filter((r) => !r.ok && r.motivo === "limite")).toHaveLength(2);
        expect(await contar(`${PROPOSTA} where estudante_id = $1`, [estudante])).toBe(
          LIMITE_DE_PENDENTES,
        );
        // Só o título do envio aceito entrou.
        const entrados = await dono.query<{ titulo: string }>(
          `select titulo from ${PROPOSTA} where estudante_id = $1 and titulo = any($2)`,
          [estudante, titulos],
        );
        expect(entrados.rows).toHaveLength(1);
        rodadas += 1;
      }
      expect(rodadas).toBe(RODADAS);
    }, 120_000);

    it(`dois envios juntos da mesma obra (outra caixa), ${RODADAS} rodadas: 1 ok e 1 duplicada`, async () => {
      let rodadas = 0;
      for (let i = 0; i < RODADAS; i++) {
        const estudante = await novoEstudante();
        const sufixo = randomUUID().slice(0, 8);
        const b = barreira(2);
        const porta = portaDeEstudante(b);
        const resultados = await Promise.all([
          enviarProposta(estudante, corpo(`obra repetida ${sufixo}`), { porta }),
          enviarProposta(estudante, corpo(`OBRA REPETIDA ${sufixo}`), { porta }),
        ]);
        expect(b.chegaram()).toBe(2);
        expect(resultados.filter((r) => r.ok)).toHaveLength(1);
        expect(resultados.filter((r) => !r.ok && r.motivo === "duplicada")).toHaveLength(1);
        expect(await contar(`${PROPOSTA} where estudante_id = $1`, [estudante])).toBe(1);
        rodadas += 1;
      }
      expect(rodadas).toBe(RODADAS);
    }, 120_000);
  });

  describe("decidir enquanto a conta do dono é apagada (T-05-68)", () => {
    it(`${RODADAS} rodadas: só ok ou inexistente, nunca falha nem linha inconsistente`, async () => {
      const distribuicao = { "ok-aprovada": 0, "ok-recusada": 0, inexistente: 0 };
      let rodadas = 0;
      for (let i = 0; i < RODADAS; i++) {
        const estudante = await novoEstudante();
        const titulo = `Título ${randomUUID()}`;
        const propostaId = await semearProposta(estudante, titulo);
        const decisao = i % 2 === 0 ? "aprovada" : "recusada";
        const b = barreira(2);
        // Atraso diversifica quem chega primeiro ao banco depois da barreira (4 ms em passos), alternando o lado.
        const atraso = (i % 4) * 4;
        const porta = portaDeAdmin(b, i % 8 < 4 ? atraso : 0);
        const dbDaRemocao = {
          transaction: (fn: Parameters<typeof db.transaction>[0], cfg?: unknown) =>
            db.transaction(
              async (tx) => {
                await b.esperar();
                if (i % 8 >= 4 && atraso > 0) await pausa(atraso);
                return fn(tx);
              },
              cfg as Parameters<typeof db.transaction>[1],
            ),
        } as unknown as ReturnType<typeof obterDb>;
        const [decidida, removida] = await Promise.all([
          decidirProposta(admin, { propostaId, decisao, motivo: MOTIVO }, { porta }),
          removerConta(estudante, { db: dbDaRemocao }),
        ]);
        expect(b.chegaram()).toBe(2);
        expect(removida).toEqual({ ok: true });

        if (decidida.ok) {
          // A decisão foi antes: a conta apagada a levou; a tarefa de ficha fica, sem o vínculo.
          expect(decidida.decisao).toBe(decisao);
          distribuicao[decisao === "aprovada" ? "ok-aprovada" : "ok-recusada"] += 1;
          const tarefas = await dono.query<{ id: string; proposta_id: string | null }>(
            `select id, proposta_id from ${TAREFA} where titulo = $1`,
            [titulo],
          );
          if (decisao === "aprovada") {
            expect(tarefas.rows).toHaveLength(1);
            expect(tarefas.rows[0]?.id).toBe(decidida.tarefaId);
            expect(tarefas.rows[0]?.proposta_id).toBeNull();
          } else {
            expect(tarefas.rows).toHaveLength(0);
          }
        } else {
          expect(decidida).toEqual({ ok: false, motivo: "inexistente" });
          distribuicao.inexistente += 1;
          expect(await contar(`${TAREFA} where titulo = $1`, [titulo])).toBe(0);
        }
        // Em qualquer desfecho: nada sobrou da conta, da Proposta nem da decisão, e nenhuma tarefa aponta para Proposta que não existe.
        expect(await contar(`auth."user" where id = $1`, [estudante])).toBe(0);
        expect(await contar(`${PROPOSTA} where id = $1`, [propostaId])).toBe(0);
        expect(await contar(`${DECISAO} where proposta_id = $1`, [propostaId])).toBe(0);
        expect(await contar(`${TAREFA} where proposta_id = $1`, [propostaId])).toBe(0);
        rodadas += 1;
      }
      expect(rodadas).toBe(RODADAS);
      expect(
        distribuicao["ok-aprovada"] + distribuicao["ok-recusada"] + distribuicao.inexistente,
      ).toBe(RODADAS);
      // Registro para o SUMMARY (contagem, nunca texto de Proposta).
      console.info(`[05-24] corrida decidir x apagar conta: ${JSON.stringify(distribuicao)}`);
    }, 120_000);
  });
});
