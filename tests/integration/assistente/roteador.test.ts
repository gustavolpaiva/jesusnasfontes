import { readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { fabricarComAssistente } from "@/db/com-assistente";
import { criarAdaptadorOpenAi } from "@/modules/assistente/adaptador-openai";
import { fabricarDisjuntor, PRAZO_DA_SONDA_SEGUNDOS } from "@/modules/assistente/disjuntor";
import { fabricarLivroDeCota } from "@/modules/assistente/livro-de-cota";
import type { PortaDeProvedor, UsoRelatado } from "@/modules/assistente/porta";
import { fabricarRoteador, type Resposta } from "@/modules/assistente/roteador";
import {
  criarSimulado,
  type RespostaProgramada,
  type Simulado,
} from "@/modules/assistente/simulado";
import { urlDoPapel } from "../../../src/db/url";
import {
  type BancoDeExecucao,
  criarBancoPreparado,
  removerBancoDeExecucao,
} from "../../support/banco-local";

// Plano 03-59 (T3.3, D-26, D-31, D-37; ASST-11): a orquestração do controle de custo do Assistente (interruptor, cota do Estudante,
// limites do provedor, disjuntor, trava de concorrência, UMA chamada, ajuste de unidades), provada contra o provedor SIMULADO, no
// papel `jnf_assistente`, em banco descartável. Nenhuma chamada real: só o simulado em processo e, em um caso, um servidor em
// 127.0.0.1. O contrato (cada número é o do plano):
//   - cinco estados fechados: ok, desligado, cota_do_estudante, ocupado, indisponivel; nunca erro cru, nunca laço (no máximo UMA
//     chamada por motor e dois motores por pedido);
//   - interruptor desligado, cota do Estudante 0 e provedor sem limite conhecido NÃO chamam o provedor (o simulado conta zero);
//   - 5xx, timeout e 429 abrem o disjuntor; aberto, o provedor não é chamado até a sonda única;
//   - 50 pedidos simultâneos com 3 slots dão 3 `ok` e 47 `ocupado`, e as 47 recusas ficam em `assistente_recusa`.
// As configurações do banco são ajustadas aqui por SQL do dono do banco de teste, nunca por código de produção. Todo valor sintético.

const emNeon = () => inject("alvoBanco") === "neon";
const FONTE_DO_MODULO = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
  "..",
  "src",
  "modules",
  "assistente",
  "roteador.ts",
);
// Montado em tempo de execução: nenhuma sequência com cara de chave no texto versionado (portão público).
const SENTINELA = ["SENTINELA", "chave", "FICTICIA", "7d2e4a"].join("-");
const NOME_DA_VARIAVEL = "ROTEADOR_TESTE_CHAVE";
const CONCORRENTES = 50;
const SLOTS = 3;
const MENSAGENS = [{ papel: "user", conteudo: "Quem foi Davi?" }] as const;
const USO = (total: number, origem: UsoRelatado["origem"] = "provedor"): UsoRelatado => ({
  entrada: total - 5,
  saida: 5,
  total,
  origem,
});
const OK = (texto = "Davi foi rei.", total = 30): RespostaProgramada => ({
  ok: true,
  texto,
  uso: USO(total),
});
const FALHA = (
  classe: Extract<RespostaProgramada, { ok: false }>["classe"],
  extra: { http?: number; retryAposMs?: number } = {},
): RespostaProgramada => ({ ok: false, classe, ...extra });
const REPETIR = (n: number, r: RespostaProgramada): RespostaProgramada[] =>
  Array.from({ length: n }, () => r);
const dormir = (ms: number) => new Promise<void>((resolver) => setTimeout(resolver, ms));

describe.skipIf(emNeon())(
  "roteador do Assistente contra o provedor simulado (T3.3, D-26, D-37)",
  () => {
    let banco: BancoDeExecucao | undefined;
    let env: Record<string, string>;
    let admin: pg.Client;
    let pool: pg.Pool;
    let roteador: ReturnType<typeof fabricarRoteador>;
    let disjuntor: ReturnType<typeof fabricarDisjuntor>;
    let livro: ReturnType<typeof fabricarLivroDeCota>;
    let seq = 0;

    const estudante = () => `00000000-0000-4000-8000-${String(++seq).padStart(12, "0")}`;

    /** O crédito mensal é folgado por padrão (o do banco novo é 0, que FECHA o roteador); os testes do crédito passam o próprio. */
    const configurar = async (ligado: boolean, cota: number, credito = 1_000_000) => {
      await admin.query(
        "update acervo.assistente_configuracao set ligado = $1, cota_diaria_estudante = $2, credito_mensal_unidades = $3 where id = true",
        [ligado, cota, credito],
      );
    };
    type Opcoes = {
      ativo?: boolean;
      rpm?: number | null;
      rpd?: number | null;
      unidades?: number | null;
      concorrencia?: number;
      slots?: number;
    };
    /** Provedor novo, com limites folgados por padrão; `null` num limite é "limite desconhecido". */
    const novoProvedor = async (o: Opcoes = {}) => {
      const id = `rot-${++seq}`;
      const concorrencia = o.concorrencia ?? 3;
      await admin.query(
        `insert into acervo.assistente_provedor (id, ativo, limite_rpm, limite_rpd, limite_unidades_dia, limite_concorrencia)
       values ($1, $2, $3, $4, $5, $6)`,
        [
          id,
          o.ativo ?? true,
          o.rpm === undefined ? 1000 : o.rpm,
          o.rpd === undefined ? 10000 : o.rpd,
          o.unidades === undefined ? 1_000_000 : o.unidades,
          concorrencia,
        ],
      );
      for (let n = 1; n <= (o.slots ?? 3); n++) {
        await admin.query("insert into acervo.assistente_slot (provedor, n) values ($1, $2)", [
          id,
          n,
        ]);
      }
      return id;
    };
    /** Um simulado com o id do provedor (a chave de `portas`). */
    const motor = (id: string, respostas: RespostaProgramada[]) => ({
      id,
      sim: criarSimulado({ id, respostas }),
    });
    const portasDe = (...motores: { id: string; sim: PortaDeProvedor }[]) =>
      Object.fromEntries(motores.map((m) => [m.id, m.sim]));
    const pedir = (
      motores: { id: string; sim: PortaDeProvedor }[],
      extra: {
        estudanteId?: string;
        unidadesEstimadas?: number;
        timeoutMs?: number;
        portas?: Record<string, PortaDeProvedor>;
      } = {},
    ) =>
      roteador.responder({
        estudanteId: extra.estudanteId ?? estudante(),
        mensagens: MENSAGENS,
        motores: motores.map((m) => m.id),
        portas: extra.portas ?? portasDe(...motores),
        unidadesEstimadas: extra.unidadesEstimadas ?? 100,
        ...(extra.timeoutMs === undefined ? {} : { timeoutMs: extra.timeoutMs }),
      });
    /** O simulado devolve depois de `ms`: segura o slot de verdade durante a corrida. */
    const lento = (sim: Simulado, ms: number): Simulado => ({
      id: sim.id,
      chamadas: () => sim.chamadas(),
      async gerar(pedido) {
        await dormir(ms);
        return sim.gerar(pedido);
      },
    });
    const usado = async (provedor: string, dimensao: string, janela: string) =>
      Number(
        (
          await admin.query<{ usado: string }>(
            "select coalesce(sum(usado), 0)::text as usado from acervo.assistente_uso_janela where provedor = $1 and dimensao = $2 and janela = $3",
            [provedor, dimensao, janela],
          )
        ).rows[0]?.usado,
      );
    const usadoDoEstudante = async (id: string) =>
      Number(
        (
          await admin.query<{ usado: string }>(
            "select coalesce(sum(usado), 0)::text as usado from acervo.assistente_uso_estudante_dia where estudante_id = $1",
            [id],
          )
        ).rows[0]?.usado,
      );
    const recusas = async (provedor: string) =>
      (
        await admin.query<{ motivo: string }>(
          "select motivo from acervo.assistente_recusa where provedor = $1",
          [provedor],
        )
      ).rows;
    const slotsOcupados = async (provedor: string) =>
      Number(
        (
          await admin.query<{ n: string }>(
            "select count(*)::text as n from acervo.assistente_slot where provedor = $1 and ocupado_ate is not null",
            [provedor],
          )
        ).rows[0]?.n,
      );
    const estadoDe = async (provedor: string) =>
      (
        await admin.query<{ estado: string; motivo: string | null }>(
          "select estado, motivo from acervo.assistente_provedor_estado where provedor = $1",
          [provedor],
        )
      ).rows[0];
    /** Vence o prazo do disjuntor aberto: a próxima tentativa ganha a sonda. */
    const vencerOPrazo = async (provedor: string) => {
      await admin.query(
        "update acervo.assistente_provedor_estado set aberto_ate = now() - interval '1 second' where provedor = $1",
        [provedor],
      );
    };
    const estados = (rs: Resposta[]) => rs.map((r) => r.estado);
    const contar = (rs: Resposta[], estado: Resposta["estado"]) =>
      rs.filter((r) => r.estado === estado).length;

    beforeAll(async () => {
      const preparado = await criarBancoPreparado();
      banco = preparado.banco;
      env = preparado.env;
      admin = new pg.Client({ connectionString: banco.url });
      await admin.connect();
      // O livro só guarda uso e recusa de conta que existe (migração 0053): os ids sequenciais dos testes são contas de verdade.
      await admin.query(
        `insert into auth."user" (id, email, role)
         select ('00000000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid, 'conta-' || n || '@convite.example', 'estudante'
           from generate_series(1, 3000) as n`,
      );
      pool = new pg.Pool({
        connectionString: urlDoPapel("assistente", { agrupada: false }, env),
        max: 20,
      });
      // O banco descartável é apagado no fim com `force` e `pool.end()` não espera o socket fechar: uma conexão ociosa pode receber o
      // corte (57P01) depois de tudo verde, e o pool a repassa como evento `error` que, sem ouvinte, derruba o processo de teste.
      pool.on("error", () => {});
      // O banco descartável é apagado no fim com `force`: um corte tardio de conexão ociosa não derruba o processo de teste.
      pool.on("error", () => {});
      const porta = fabricarComAssistente(
        () => drizzle(pool),
        async () => undefined,
      );
      disjuntor = fabricarDisjuntor(porta);
      livro = fabricarLivroDeCota(porta);
      roteador = fabricarRoteador({ livro, disjuntor });
    }, 120_000);

    afterAll(async () => {
      await pool?.end().catch(() => {});
      await admin?.end().catch(() => {});
      if (banco) await removerBancoDeExecucao(banco.nome);
    });

    describe("fechado por padrão: nenhuma chamada sai", () => {
      it("os valores iniciais do banco novo respondem `desligado` e `cota_do_estudante` sem chamar", async () => {
        // Valores iniciais da migração: ligado = false, cota 0. Provedor semeado inativo.
        const m = motor("cloudflare-workers-ai", REPETIR(3, OK()));
        expect(await pedir([m])).toEqual({ estado: "desligado" });
        expect(m.sim.chamadas()).toBe(0);
      });

      it("interruptor desligado, com tudo o mais configurado, é `desligado`: zero chamadas e nada gasto", async () => {
        await configurar(false, 5);
        const p = await novoProvedor();
        const m = motor(p, REPETIR(3, OK()));
        const e = estudante();
        expect(await pedir([m], { estudanteId: e })).toEqual({ estado: "desligado" });
        expect(m.sim.chamadas()).toBe(0);
        expect(await usadoDoEstudante(e)).toBe(0);
        expect(await usado(p, "pedidos", "minuto")).toBe(0);
        expect(await usado(p, "unidades", "dia")).toBe(0);
        expect(await slotsOcupados(p)).toBe(0);
      });

      it("ligado com cota 0 é `cota_do_estudante`: zero chamadas e nada gasto do provedor", async () => {
        await configurar(true, 0);
        const p = await novoProvedor();
        const m = motor(p, REPETIR(3, OK()));
        expect(await pedir([m])).toEqual({ estado: "cota_do_estudante" });
        expect(m.sim.chamadas()).toBe(0);
        expect(await usado(p, "pedidos", "dia")).toBe(0);
        expect(await slotsOcupados(p)).toBe(0);
      });

      it("provedor inativo, sem limite conhecido (nulo vale 0), sem concorrência, inexistente ou sem porta: `indisponivel` sem chamar", async () => {
        await configurar(true, 50);
        const casos: Opcoes[] = [
          { ativo: false },
          { rpm: null },
          { rpd: null },
          { unidades: null },
          { rpm: 0 },
          { concorrencia: 0 },
        ];
        for (const caso of casos) {
          const p = await novoProvedor(caso);
          const m = motor(p, REPETIR(3, OK()));
          expect(await pedir([m]), JSON.stringify(caso)).toEqual({ estado: "indisponivel" });
          expect(m.sim.chamadas(), JSON.stringify(caso)).toBe(0);
          expect(await recusas(p), JSON.stringify(caso)).toEqual([]);
        }
        const fantasma = motor("nao-existe", REPETIR(3, OK()));
        expect(await pedir([fantasma])).toEqual({ estado: "indisponivel" });
        expect(fantasma.sim.chamadas()).toBe(0);
        const p = await novoProvedor();
        const semPorta = motor(p, REPETIR(3, OK()));
        expect(await pedir([semPorta], { portas: {} })).toEqual({ estado: "indisponivel" });
        expect(semPorta.sim.chamadas()).toBe(0);
        expect(await pedir([])).toEqual({ estado: "indisponivel" });
      });

      it("limite de pedidos por dia ou de unidades por dia curto demais: `indisponivel` sem chamar (o limite vale antes da chamada)", async () => {
        await configurar(true, 50);
        const pUm = await novoProvedor({ rpd: 1 });
        const m = motor(pUm, REPETIR(3, OK()));
        expect((await pedir([m])).estado).toBe("ok");
        expect(await pedir([m])).toEqual({ estado: "indisponivel" });
        expect(m.sim.chamadas()).toBe(1);

        const pPouco = await novoProvedor({ unidades: 50 });
        const n = motor(pPouco, REPETIR(3, OK()));
        // Plano 04-30: a reserva recusada pelo teto de 90% do dia diz de qual janela (o orquestrador a mapeia em `credito_perto_do_fim`).
        expect(await pedir([n], { unidadesEstimadas: 100 })).toEqual({
          estado: "indisponivel",
          credito: "dia",
        });
        expect(n.sim.chamadas()).toBe(0);
      });

      it("crédito mensal 0 (o padrão do banco novo), com interruptor ligado e cota positiva: `indisponivel`, zero chamadas e nada gasto no dia nem no mês", async () => {
        await configurar(true, 50, 0);
        const p = await novoProvedor();
        const m = motor(p, REPETIR(3, OK()));
        expect(await pedir([m])).toEqual({ estado: "indisponivel" });
        expect(m.sim.chamadas()).toBe(0);
        expect(await usado(p, "unidades", "dia")).toBe(0);
        expect(await usado(p, "unidades", "mes")).toBe(0);
      });

      it("o crédito mensal acaba: o gasto acumulado do mês fecha o provedor, o dia devolve o que a recusa gastou, e o uso real é conciliado no mês", async () => {
        await configurar(true, 50, 150);
        const p = await novoProvedor();
        const m = motor(p, [OK("Davi foi rei.", 40), OK("Outra resposta.", 40)]);
        // 100 estimadas reservam do mês; o uso real (40) corrige: sobram 110 de 150.
        expect((await pedir([m], { unidadesEstimadas: 100 })).estado).toBe("ok");
        expect(await usado(p, "unidades", "mes")).toBe(40);
        expect(await usado(p, "unidades", "dia")).toBe(40);
        // Mais 120 estimadas estouram o mês (40 + 120 > 150): não chama e o dia não fica com a reserva.
        expect(await pedir([m], { unidadesEstimadas: 120 })).toEqual({
          estado: "indisponivel",
          credito: "mes",
        });
        expect(m.sim.chamadas()).toBe(1);
        expect(await usado(p, "unidades", "mes")).toBe(40);
        expect(await usado(p, "unidades", "dia")).toBe(40);
        // Cabe sob o teto de 90% (134 - 40 = 94): chama de novo.
        expect((await pedir([m], { unidadesEstimadas: 90 })).estado).toBe("ok");
        expect(m.sim.chamadas()).toBe(2);
        expect(await usado(p, "unidades", "mes")).toBe(80);
      });

      it("a cota diária do Estudante acaba: o terceiro pedido de cota 2 é `cota_do_estudante` e não chama", async () => {
        await configurar(true, 2);
        const p = await novoProvedor();
        const m = motor(p, REPETIR(5, OK()));
        const e = estudante();
        expect(
          estados([await pedir([m], { estudanteId: e }), await pedir([m], { estudanteId: e })]),
        ).toEqual(["ok", "ok"]);
        expect(await pedir([m], { estudanteId: e })).toEqual({ estado: "cota_do_estudante" });
        expect(m.sim.chamadas()).toBe(2);
        // Outro Estudante tem a sua própria cota.
        expect((await pedir([m])).estado).toBe("ok");
      });
    });

    describe("o caminho configurado", () => {
      it("`ok` devolve texto, motor e uso; gasta 1 pedido e a estimativa, e o ajuste corrige com o uso real", async () => {
        await configurar(true, 5);
        const p = await novoProvedor();
        const m = motor(p, [OK("Davi foi rei de Israel.", 30)]);
        const e = estudante();
        const r = await pedir([m], { estudanteId: e, unidadesEstimadas: 100 });
        expect(r).toEqual({
          estado: "ok",
          texto: "Davi foi rei de Israel.",
          motor: p,
          uso: USO(30),
        });
        expect(m.sim.chamadas()).toBe(1);
        expect(await usadoDoEstudante(e)).toBe(1);
        expect(await usado(p, "pedidos", "minuto")).toBe(1);
        expect(await usado(p, "pedidos", "dia")).toBe(1);
        // 100 estimadas e 30 reais: o dia fica com 30.
        expect(await usado(p, "unidades", "dia")).toBe(30);
        expect(await slotsOcupados(p)).toBe(0);
        expect(await estadoDe(p)).toBeUndefined();
      });

      it("o uso do chat em TOKENS não vira unidade do livro: `unidades` (neurons) corrige; `null` deixa a reserva (04-38, Codex ALTA)", async () => {
        await configurar(true, 20);
        const p = await novoProvedor();
        // 1.100 tokens, mas só 10 neurons pela tabela: o dia fica com 10 (e não com 1.100, que fecharia o provedor para os outros).
        const tokens = motor(p, [
          {
            ok: true,
            texto: "a",
            uso: { entrada: 1000, saida: 100, total: 1100, origem: "provedor", unidades: 10 },
          },
        ]);
        await pedir([tokens], { unidadesEstimadas: 100 });
        expect(await usado(p, "unidades", "dia")).toBe(10);
        // `unidades: null` (adaptador sem como converter): a reserva fica, os tokens não corrigem nada.
        const q = await novoProvedor();
        const nulo = motor(q, [
          {
            ok: true,
            texto: "b",
            uso: { entrada: 1000, saida: 100, total: 1100, origem: "provedor", unidades: null },
          },
        ]);
        await pedir([nulo], { unidadesEstimadas: 100 });
        expect(await usado(q, "unidades", "dia")).toBe(100);
      });

      it("uso maior que a estimativa sobe o dia; uso estimado (não do provedor) ou sem total deixa a estimativa", async () => {
        await configurar(true, 20);
        const p = await novoProvedor();
        const sobe = motor(p, [OK("a", 250)]);
        await pedir([sobe], { unidadesEstimadas: 100 });
        expect(await usado(p, "unidades", "dia")).toBe(250);

        const q = await novoProvedor();
        const estimado = motor(q, [
          { ok: true, texto: "b", uso: USO(7, "estimado") },
          {
            ok: true,
            texto: "c",
            uso: { entrada: null, saida: null, total: null, origem: "provedor" },
          },
        ]);
        expect((await pedir([estimado], { unidadesEstimadas: 100 })).estado).toBe("ok");
        expect((await pedir([estimado], { unidadesEstimadas: 100 })).estado).toBe("ok");
        expect(await usado(q, "unidades", "dia")).toBe(200);
      });
    });

    describe("o excedente do uso real", () => {
      it("uso real acima da reserva é gravado inteiro (é o gasto que ocorreu) e o dia gasto fecha o provedor para os pedidos seguintes", async () => {
        await configurar(true, 50);
        // Limite 200: a reserva de 100 cabe sob o teto de 90% (179); o uso real de 250 passa do limite e fecha o dia.
        const p = await novoProvedor({ unidades: 200 });
        const m = motor(p, [OK("passou da reserva", 250), OK("não deve sair")]);
        expect((await pedir([m], { unidadesEstimadas: 100 })).estado).toBe("ok");
        expect(await usado(p, "unidades", "dia")).toBe(250);
        expect(await pedir([m], { unidadesEstimadas: 1 })).toEqual({
          estado: "indisponivel",
          credito: "dia",
        });
        expect(m.sim.chamadas()).toBe(1);
      });
    });

    describe("as falhas abrem o disjuntor", () => {
      const CLASSES: { nome: string; falha: RespostaProgramada; pedidos: number }[] = [
        { nome: "5xx", falha: FALHA("indisponivel", { http: 503 }), pedidos: 3 },
        { nome: "timeout", falha: FALHA("timeout"), pedidos: 3 },
        { nome: "429 sem Retry-After", falha: FALHA("limite_de_taxa", { http: 429 }), pedidos: 3 },
        {
          nome: "429 com Retry-After",
          falha: FALHA("limite_de_taxa", { http: 429, retryAposMs: 90_000 }),
          pedidos: 1,
        },
      ];
      for (const caso of CLASSES) {
        it(`${caso.nome}: abre; aberto não chama; depois do prazo há UMA sonda, e a sonda com sucesso fecha`, async () => {
          await configurar(true, 50);
          const p = await novoProvedor();
          const m = motor(p, [
            ...REPETIR(caso.pedidos, caso.falha),
            OK("depois", 20),
            OK("e depois", 20),
          ]);
          for (let i = 0; i < caso.pedidos; i++) {
            expect(await pedir([m]), `pedido ${i + 1}`).toEqual({ estado: "indisponivel" });
          }
          expect(m.sim.chamadas()).toBe(caso.pedidos);
          expect((await estadoDe(p))?.estado).toBe("aberto");
          // Aberto: o provedor não é chamado.
          expect(await pedir([m])).toEqual({ estado: "indisponivel" });
          expect(await pedir([m])).toEqual({ estado: "indisponivel" });
          expect(m.sim.chamadas()).toBe(caso.pedidos);
          // Venceu o prazo: exatamente uma sonda; com sucesso o disjuntor fecha e o pedido seguinte também dá `ok`.
          await vencerOPrazo(p);
          const sonda = await pedir([m]);
          expect(sonda).toMatchObject({ estado: "ok", texto: "depois" });
          expect(m.sim.chamadas()).toBe(caso.pedidos + 1);
          expect((await estadoDe(p))?.estado).toBe("fechado");
          expect(await pedir([m])).toMatchObject({ estado: "ok", texto: "e depois" });
          expect(await slotsOcupados(p)).toBe(0);
        });
      }

      it("a sonda que falha reabre o disjuntor e não deixa passar uma segunda chamada", async () => {
        await configurar(true, 50);
        const p = await novoProvedor();
        const m = motor(p, [...REPETIR(4, FALHA("indisponivel", { http: 500 })), OK()]);
        for (let i = 0; i < 3; i++) await pedir([m]);
        await vencerOPrazo(p);
        expect(await pedir([m])).toEqual({ estado: "indisponivel" });
        expect(m.sim.chamadas()).toBe(4);
        expect((await estadoDe(p))?.estado).toBe("aberto");
        expect(await pedir([m])).toEqual({ estado: "indisponivel" });
        expect(m.sim.chamadas()).toBe(4);
      });

      it("20 pedidos simultâneos depois do prazo: UMA chamada (a sonda), as outras 19 não chamam", async () => {
        await configurar(true, 50);
        const p = await novoProvedor({ slots: 5, concorrencia: 5 });
        const sim = motor(p, [...REPETIR(3, FALHA("indisponivel")), OK("sonda", 10)]);
        const m = { id: p, sim: lento(sim.sim, 300) };
        for (let i = 0; i < 3; i++) await pedir([m]);
        await vencerOPrazo(p);
        const rs = await Promise.all(Array.from({ length: 20 }, () => pedir([m])));
        expect(sim.sim.chamadas()).toBe(4);
        expect(contar(rs, "ok")).toBe(1);
        expect(contar(rs, "indisponivel")).toBe(19);
      });

      it("a chamada que passa do prazo vira `timeout` no disjuntor, responde no prazo e o slot só volta quando ela termina de verdade", async () => {
        await configurar(true, 50);
        const p = await novoProvedor();
        const sim = lento(criarSimulado({ id: p, respostas: REPETIR(3, OK()) }), 2_500);
        const inicio = performance.now();
        const r = await pedir([{ id: p, sim }], { timeoutMs: 1_000 });
        expect(r).toEqual({ estado: "indisponivel" });
        expect(performance.now() - inicio).toBeLessThan(2_300);
        expect((await estadoDe(p))?.motivo).toBe("timeout");
        // A porta ignorou o sinal e segue viva: a vaga continua ocupada até ela terminar (o TTL é a rede de segurança).
        expect(await slotsOcupados(p)).toBe(1);
        const limite = Date.now() + 10_000;
        while ((await slotsOcupados(p)) > 0 && Date.now() < limite) await dormir(50);
        expect(await slotsOcupados(p)).toBe(0);
      });

      it("porta que ignora o sinal e passa do prazo, com concorrência 1: o pedido seguinte é `ocupado` (nunca duas chamadas vivas); ao terminar, o uso real tardio é conciliado e a vaga volta", async () => {
        await configurar(true, 50);
        const p = await novoProvedor({ slots: 1, concorrencia: 1 });
        let chamadas = 0;
        const porta: PortaDeProvedor = {
          id: p,
          async gerar() {
            chamadas++;
            if (chamadas === 1) {
              await dormir(2_000);
              return {
                ok: true,
                valor: { texto: "tardia", fim: "stop", uso: USO(250), modelo: p },
              };
            }
            return { ok: true, valor: { texto: "rápida", fim: "stop", uso: USO(40), modelo: p } };
          },
        };
        const a = await pedir([{ id: p, sim: porta }], {
          timeoutMs: 1_000,
          unidadesEstimadas: 100,
        });
        expect(a).toEqual({ estado: "indisponivel" });
        // A ainda está viva: B não passa e a recusa fica registrada.
        const b = await pedir([{ id: p, sim: porta }], { unidadesEstimadas: 100 });
        expect(b).toEqual({ estado: "ocupado" });
        expect(chamadas).toBe(1);
        expect(await recusas(p)).toHaveLength(1);
        const limite = Date.now() + 10_000;
        while ((await slotsOcupados(p)) > 0 && Date.now() < limite) await dormir(50);
        expect(await slotsOcupados(p)).toBe(0);
        // O dia ficou com o gasto REAL da chamada tardia: A reservou 100, B recusado já tinha gasto a reserva de 100 (ADIADO: devolução) e A
        // pesou 250 (+150 na conciliação): 350.
        while ((await usado(p, "unidades", "dia")) !== 350 && Date.now() < limite) await dormir(50);
        expect(await usado(p, "unidades", "dia")).toBe(350);
        // Vaga livre: o pedido seguinte chama e serve.
        expect(await pedir([{ id: p, sim: porta }], { unidadesEstimadas: 100 })).toMatchObject({
          estado: "ok",
          texto: "rápida",
        });
        expect(chamadas).toBe(2);
      });

      it("a sonda que passou o prazo na preparação não chama (outra sonda pode estar viva) e devolve a vaga", async () => {
        await configurar(true, 50);
        const p = await novoProvedor();
        const sim = motor(p, [...REPETIR(3, FALHA("indisponivel")), OK("não deve sair")]);
        for (let i = 0; i < 3; i++) await pedir([sim]);
        await vencerOPrazo(p);
        // Relógio do roteador: 0 antes de pedir a passagem e 54,5 s depois da preparação (restam 0,5 s dos 55 s da sonda).
        let t = 0;
        const atrasado = fabricarRoteador({
          livro,
          disjuntor,
          agora: () => {
            const v = t;
            t += 54_500;
            return v;
          },
        });
        const r = await atrasado.responder({
          estudanteId: estudante(),
          mensagens: MENSAGENS,
          motores: [p],
          portas: portasDe(sim),
          unidadesEstimadas: 100,
        });
        expect(r).toEqual({ estado: "indisponivel" });
        expect(sim.sim.chamadas()).toBe(3);
        expect(await slotsOcupados(p)).toBe(0);
      });

      it("a sonda com pouco prazo restante chama com o prazo que resta: a chamada acaba antes de a sonda perder a ficha", async () => {
        await configurar(true, 50);
        const p = await novoProvedor();
        const quase = criarSimulado({
          id: p,
          respostas: [...REPETIR(3, FALHA("indisponivel")), OK("lenta")],
        });
        for (let i = 0; i < 3; i++) await pedir([{ id: p, sim: quase }]);
        await vencerOPrazo(p);
        let t = 0;
        const apertado = fabricarRoteador({
          livro,
          disjuntor,
          agora: () => {
            const v = t;
            t += 53_500; // restam 1,5 s
            return v;
          },
        });
        const inicio = performance.now();
        const r = await apertado.responder({
          estudanteId: estudante(),
          mensagens: MENSAGENS,
          motores: [p],
          portas: { [p]: lento(quase, 4_000) },
          unidadesEstimadas: 100,
        });
        expect(r).toEqual({ estado: "indisponivel" });
        expect(performance.now() - inicio).toBeLessThan(3_000);
        // A sonda falhou (timeout) com a ficha: reabriu.
        expect(await estadoDe(p)).toMatchObject({ estado: "aberto", motivo: "timeout" });
      });

      it("o adaptador que lança exceção vira `indisponivel` (nunca erro cru) e conta como falha", async () => {
        await configurar(true, 50);
        const p = await novoProvedor();
        const quebrado: PortaDeProvedor = {
          id: p,
          async gerar() {
            throw new Error(`falha interna com ${SENTINELA}`);
          },
        };
        const r = await pedir([{ id: p, sim: quebrado }]);
        expect(r).toEqual({ estado: "indisponivel" });
        expect(JSON.stringify(r)).not.toContain(SENTINELA);
        expect((await estadoDe(p))?.motivo).toBe("indisponivel");
        expect(await slotsOcupados(p)).toBe(0);
      });
    });

    describe("dois motores em ordem (a porta é genérica; produção usa um só)", () => {
      it("o primeiro falha com 5xx e o segundo serve; aberto, o primeiro não é chamado; fechando pela sonda, volta a atender primeiro", async () => {
        await configurar(true, 50);
        const a = await novoProvedor();
        const b = await novoProvedor();
        const ma = motor(a, [
          ...REPETIR(3, FALHA("indisponivel", { http: 502 })),
          OK("do primeiro", 10),
          OK("do primeiro de novo", 10),
        ]);
        const mb = motor(b, REPETIR(10, OK("do segundo", 10)));
        const dupla = [ma, mb];
        for (let i = 0; i < 3; i++) {
          expect(await pedir(dupla), `pedido ${i + 1}`).toMatchObject({
            estado: "ok",
            texto: "do segundo",
            motor: b,
          });
        }
        expect(ma.sim.chamadas()).toBe(3);
        expect(mb.sim.chamadas()).toBe(3);
        expect((await estadoDe(a))?.estado).toBe("aberto");
        // Primeiro aberto: o segundo atende e o primeiro não é chamado.
        expect(await pedir(dupla)).toMatchObject({ estado: "ok", motor: b });
        expect(ma.sim.chamadas()).toBe(3);
        expect(mb.sim.chamadas()).toBe(4);
        // A sonda do primeiro fecha o disjuntor e ele volta a atender primeiro.
        await vencerOPrazo(a);
        expect(await pedir(dupla)).toMatchObject({ estado: "ok", texto: "do primeiro", motor: a });
        expect(await pedir(dupla)).toMatchObject({
          estado: "ok",
          texto: "do primeiro de novo",
          motor: a,
        });
        expect(mb.sim.chamadas()).toBe(4);
      });

      it("os dois falhando dão `indisponivel` com no máximo 2 chamadas", async () => {
        await configurar(true, 50);
        const a = await novoProvedor();
        const b = await novoProvedor();
        const ma = motor(a, REPETIR(5, FALHA("indisponivel")));
        const mb = motor(b, REPETIR(5, FALHA("timeout")));
        expect(await pedir([ma, mb])).toEqual({ estado: "indisponivel" });
        expect(ma.sim.chamadas()).toBe(1);
        expect(mb.sim.chamadas()).toBe(1);
      });

      it("`pedido_invalido` não tenta o próximo motor e não abre o disjuntor", async () => {
        await configurar(true, 50);
        const a = await novoProvedor();
        const b = await novoProvedor();
        const ma = motor(a, REPETIR(5, FALHA("pedido_invalido", { http: 400 })));
        const mb = motor(b, REPETIR(5, OK()));
        for (let i = 0; i < 4; i++) {
          expect(await pedir([ma, mb])).toEqual({ estado: "indisponivel" });
        }
        expect(ma.sim.chamadas()).toBe(4);
        expect(mb.sim.chamadas()).toBe(0);
        expect(await estadoDe(a)).toBeUndefined();
        expect(await slotsOcupados(a)).toBe(0);
      });

      it("401 abre o disjuntor na hora: o próximo pedido nem chama o primeiro", async () => {
        await configurar(true, 50);
        const a = await novoProvedor();
        const b = await novoProvedor();
        const ma = motor(a, REPETIR(5, FALHA("autenticacao", { http: 401 })));
        const mb = motor(b, REPETIR(5, OK("do segundo")));
        expect(await pedir([ma, mb])).toMatchObject({ estado: "ok", motor: b });
        expect((await estadoDe(a))?.estado).toBe("aberto");
        expect(await pedir([ma, mb])).toMatchObject({ estado: "ok", motor: b });
        expect(ma.sim.chamadas()).toBe(1);
        expect(mb.sim.chamadas()).toBe(2);
      });

      it("pergunta vazia, só de espaço, gigante ou em excesso é erro do chamador: nada chama e nada é gasto (cota, dia, mês)", async () => {
        await configurar(true, 50);
        const p = await novoProvedor();
        const m = motor(p, REPETIR(8, OK()));
        const e = estudante();
        const com = (mensagens: { papel: "system" | "user" | "assistant"; conteudo: string }[]) =>
          roteador.responder({
            estudanteId: e,
            mensagens,
            motores: [p],
            portas: portasDe(m),
            unidadesEstimadas: 100,
          });
        const user = (conteudo: string) => ({ papel: "user" as const, conteudo });
        for (const ruim of [
          [user("")],
          [user("   \n\t ")],
          [user("a".repeat(100_000))],
          [user("a".repeat(8_001))],
          Array.from({ length: 21 }, () => user("oi")),
          Array.from({ length: 5 }, () => user("a".repeat(7_000))), // cada uma cabe, o pedido inteiro passa de 32 mil
        ]) {
          await expect(com(ruim)).rejects.toThrow(/pedido do roteador inválido/);
        }
        expect(m.sim.chamadas()).toBe(0);
        expect(await usadoDoEstudante(e)).toBe(0);
        expect(await usado(p, "pedidos", "dia")).toBe(0);
        expect(await usado(p, "unidades", "mes")).toBe(0);
        // Controle positivo: no limite exato (8 000 caracteres, 20 mensagens) passa.
        expect((await com([user("a".repeat(8_000))])).estado).toBe("ok");
        expect((await com(Array.from({ length: 20 }, () => user("oi")))).estado).toBe("ok");
      });

      it("mais de dois motores é erro do chamador, antes de qualquer gasto", async () => {
        await configurar(true, 50);
        const ps = [await novoProvedor(), await novoProvedor(), await novoProvedor()];
        const ms = ps.map((p) => motor(p, REPETIR(2, OK())));
        await expect(pedir(ms)).rejects.toThrow();
        expect(ms.map((m) => m.sim.chamadas())).toEqual([0, 0, 0]);
        expect(await usado(ps[0] as string, "pedidos", "dia")).toBe(0);
      });
    });

    describe("corrida", () => {
      it("50 pedidos simultâneos com 3 slots: 3 `ok` e 47 `ocupado`, e as 47 recusas estão em `assistente_recusa`", async () => {
        await configurar(true, 5);
        const p = await novoProvedor({ slots: SLOTS, concorrencia: SLOTS });
        const base = criarSimulado({ id: p, respostas: REPETIR(SLOTS, OK("serviu", 10)) });
        // O simulado só responde depois de todos os excedentes voltarem: os 3 slots ficam ocupados de verdade a corrida inteira.
        let abrir: () => void = () => {};
        const portao = new Promise<void>((resolver) => {
          abrir = resolver;
        });
        const preso: Simulado = {
          id: base.id,
          chamadas: () => base.chamadas(),
          async gerar(pedido) {
            await portao;
            return base.gerar(pedido);
          },
        };
        let voltaram = 0;
        const todas = Array.from({ length: CONCORRENTES }, () =>
          pedir([{ id: p, sim: preso }]).then((r) => {
            voltaram++;
            return r;
          }),
        );
        const limite = Date.now() + 30_000;
        while (voltaram < CONCORRENTES - SLOTS && Date.now() < limite) await dormir(20);
        expect(voltaram).toBe(CONCORRENTES - SLOTS);
        abrir();
        const rs = await Promise.all(todas);
        expect(contar(rs, "ok")).toBe(SLOTS);
        expect(contar(rs, "ocupado")).toBe(CONCORRENTES - SLOTS);
        expect(base.chamadas()).toBe(SLOTS);
        const registradas = await recusas(p);
        expect(registradas).toHaveLength(CONCORRENTES - SLOTS);
        expect(registradas.every((r) => r.motivo === "ocupado")).toBe(true);
        expect(await slotsOcupados(p)).toBe(0);
      });

      it("com dois motores, `ocupado` só vale quando nenhum chamou; se o segundo serve, o estado é `ok`", async () => {
        await configurar(true, 50);
        const a = await novoProvedor({ slots: 1, concorrencia: 1 });
        const b = await novoProvedor();
        // Ocupa o único slot do primeiro por fora do roteador.
        await admin.query(
          "update acervo.assistente_slot set ocupado_ate = now() + interval '5 minutes', por = '00000000-0000-4000-8000-0000000000aa' where provedor = $1",
          [a],
        );
        const ma = motor(a, REPETIR(3, OK("primeiro")));
        const mb = motor(b, REPETIR(3, OK("segundo")));
        expect(await pedir([ma, mb])).toMatchObject({ estado: "ok", motor: b });
        expect(ma.sim.chamadas()).toBe(0);
        expect(await pedir([ma])).toEqual({ estado: "ocupado" });
        // Com o disjuntor do outro aberto e o slot do primeiro ocupado, ninguém chamou e o motivo é a trava.
        const c = await novoProvedor();
        const mc = motor(c, REPETIR(3, FALHA("autenticacao", { http: 401 })));
        await pedir([mc]);
        expect(await pedir([ma, mc])).toEqual({ estado: "ocupado" });
        expect(mc.sim.chamadas()).toBe(1);
      });
    });

    describe("o retorno só tem os campos fechados", () => {
      it("cada estado tem só as suas chaves, e a varredura não acha erro de provedor, URL, variável nem a chave", async () => {
        const varridos: Resposta[] = [];
        const FECHADOS = {
          ok: ["estado", "motor", "texto", "uso"],
          desligado: ["estado"],
          cota_do_estudante: ["estado"],
          ocupado: ["estado"],
          indisponivel: ["estado"],
        };
        // desligado e cota
        await configurar(false, 5);
        varridos.push(await pedir([motor(await novoProvedor(), [OK()])]));
        await configurar(true, 0);
        varridos.push(await pedir([motor(await novoProvedor(), [OK()])]));
        // ocupado e indisponivel (com erro cheio de detalhes)
        await configurar(true, 50);
        const pOcupado = await novoProvedor({ slots: 1, concorrencia: 1 });
        await admin.query(
          "update acervo.assistente_slot set ocupado_ate = now() + interval '5 minutes', por = '00000000-0000-4000-8000-0000000000bb' where provedor = $1",
          [pOcupado],
        );
        varridos.push(await pedir([motor(pOcupado, [OK()])]));
        varridos.push(
          await pedir([
            motor(await novoProvedor(), [FALHA("indisponivel", { http: 503, retryAposMs: 5_000 })]),
          ]),
        );
        varridos.push(await pedir([motor(await novoProvedor(), [OK("resposta limpa", 12)])]));
        expect(estados(varridos)).toEqual([
          "desligado",
          "cota_do_estudante",
          "ocupado",
          "indisponivel",
          "ok",
        ]);
        for (const r of varridos) {
          expect(Object.keys(r).sort()).toEqual(FECHADOS[r.estado]);
          const texto = JSON.stringify(r);
          for (const proibido of [
            SENTINELA,
            NOME_DA_VARIAVEL,
            "127.0.0.1",
            "http",
            "503",
            "Bearer",
            "erro",
          ]) {
            expect(texto, r.estado).not.toContain(proibido);
          }
        }
      });

      it("contra o servidor HTTP local em 127.0.0.1: a falha 500 do servidor vira `indisponivel` sem eco do corpo, da URL nem da chave", async () => {
        await configurar(true, 50);
        const p = await novoProvedor();
        const corposVistos: string[] = [];
        const servidor: Server = createServer((req, res) => {
          req.on("data", (pedaco) => corposVistos.push(String(pedaco)));
          req.on("end", () => {
            res.writeHead(500, { "content-type": "application/json" });
            res.end(JSON.stringify({ error: { message: `falha do provedor ${SENTINELA}` } }));
          });
        });
        await new Promise<void>((ok) => servidor.listen(0, "127.0.0.1", ok));
        try {
          const base = `http://127.0.0.1:${(servidor.address() as AddressInfo).port}/v1`;
          const porta = criarAdaptadorOpenAi(
            {
              id: p,
              baseUrl: base,
              modelo: "modelo-de-teste",
              nomeDaVariavelDaChave: NOME_DA_VARIAVEL,
              timeoutMs: 5_000,
            },
            { ambiente: { [NOME_DA_VARIAVEL]: SENTINELA } },
          );
          const r = await roteador.responder({
            estudanteId: estudante(),
            mensagens: MENSAGENS,
            motores: [p],
            portas: { [p]: porta },
            unidadesEstimadas: 100,
          });
          expect(r).toEqual({ estado: "indisponivel" });
          const texto = JSON.stringify(r);
          for (const proibido of [SENTINELA, NOME_DA_VARIAVEL, "127.0.0.1", "falha do provedor"]) {
            expect(texto).not.toContain(proibido);
          }
          expect(corposVistos.length).toBeGreaterThan(0);
          expect((await estadoDe(p))?.motivo).toBe("indisponivel");
          expect(await slotsOcupados(p)).toBe(0);
        } finally {
          await new Promise<void>((ok) => servidor.close(() => ok()));
        }
      });
    });

    // Plano 04-07 (AD-13): a sub-chamada de verificação do MESMO pedido do Estudante não gasta a cota dele de novo. Só esse passo
    // (`consumirDoEstudante`) é pulado: interruptor, limites do provedor, disjuntor, minuto, dia, unidades, mês e slot seguem.
    describe("`semCotaDoEstudante`: só a cota do Estudante é pulada", () => {
      const pedirSemCota = (
        id: string,
        porta: PortaDeProvedor,
        estudanteId: string,
        opcao: unknown,
      ) =>
        roteador.responder({
          estudanteId,
          mensagens: MENSAGENS,
          motores: [id],
          portas: { [id]: porta },
          unidadesEstimadas: 100,
          ...(opcao === undefined ? {} : { semCotaDoEstudante: opcao as boolean }),
        });

      it("padrão (sem a opção e com `false`): a cota do Estudante é gasta uma vez e a do terceiro pedido acaba (controle negativo)", async () => {
        await configurar(true, 2);
        const p = await novoProvedor();
        const m = motor(p, REPETIR(5, OK()));
        const e = estudante();
        expect((await pedirSemCota(p, m.sim, e, undefined)).estado).toBe("ok");
        expect(await usadoDoEstudante(e)).toBe(1);
        expect((await pedirSemCota(p, m.sim, e, false)).estado).toBe("ok");
        expect(await usadoDoEstudante(e)).toBe(2);
        expect(await pedirSemCota(p, m.sim, e, false)).toEqual({ estado: "cota_do_estudante" });
        expect(m.sim.chamadas()).toBe(2);
      });

      it("com a opção: a linha do Estudante no livro não muda, mas pedidos e unidades do provedor mudam e o slot volta", async () => {
        await configurar(true, 5);
        const p = await novoProvedor();
        const m = motor(p, [OK("SUSTENTA", 30)]);
        const e = estudante();
        const r = await pedirSemCota(p, m.sim, e, true);
        expect(r.estado).toBe("ok");
        expect(m.sim.chamadas()).toBe(1);
        expect(await usadoDoEstudante(e)).toBe(0);
        expect(await usado(p, "pedidos", "minuto")).toBe(1);
        expect(await usado(p, "pedidos", "dia")).toBe(1);
        expect(await usado(p, "unidades", "dia")).toBe(30);
        expect(await usado(p, "unidades", "mes")).toBe(30);
        expect(await slotsOcupados(p)).toBe(0);
      });

      it("a opção não substitui a cota: sub-chamada de Estudante com a cota inteira gasta ainda serve, e a cota gasta continua gasta", async () => {
        await configurar(true, 1);
        const p = await novoProvedor();
        const m = motor(p, REPETIR(5, OK()));
        const e = estudante();
        expect((await pedirSemCota(p, m.sim, e, undefined)).estado).toBe("ok");
        expect(await pedirSemCota(p, m.sim, e, undefined)).toEqual({ estado: "cota_do_estudante" });
        // a sub-chamada passa mesmo com a cota esgotada (o pedido que a gerou já pagou a sua unidade) e não altera a linha
        expect((await pedirSemCota(p, m.sim, e, true)).estado).toBe("ok");
        expect(await usadoDoEstudante(e)).toBe(1);
        expect(await pedirSemCota(p, m.sim, e, undefined)).toEqual({ estado: "cota_do_estudante" });
      });

      it("a opção não fura o resto: interruptor desligado, provedor inativo, limite nulo, minuto, dia e mês continuam fechando sem chamar", async () => {
        await configurar(false, 5);
        const desligadoP = await novoProvedor();
        const d = motor(desligadoP, REPETIR(3, OK()));
        expect(await pedirSemCota(desligadoP, d.sim, estudante(), true)).toEqual({
          estado: "desligado",
        });
        expect(d.sim.chamadas()).toBe(0);
        expect(await usado(desligadoP, "pedidos", "dia")).toBe(0);

        await configurar(true, 5);
        for (const caso of [{ ativo: false }, { rpm: null }, { unidades: null }, { rpd: 0 }]) {
          const p = await novoProvedor(caso);
          const m = motor(p, REPETIR(3, OK()));
          expect(await pedirSemCota(p, m.sim, estudante(), true), JSON.stringify(caso)).toEqual({
            estado: "indisponivel",
          });
          expect(m.sim.chamadas(), JSON.stringify(caso)).toBe(0);
        }

        // limite de pedidos por dia: o segundo pedido, com a opção, não chama
        const pUm = await novoProvedor({ rpd: 1 });
        const u = motor(pUm, REPETIR(3, OK()));
        expect((await pedirSemCota(pUm, u.sim, estudante(), true)).estado).toBe("ok");
        expect(await pedirSemCota(pUm, u.sim, estudante(), true)).toEqual({
          estado: "indisponivel",
        });
        expect(u.sim.chamadas()).toBe(1);

        // crédito mensal 0 fecha também com a opção
        await configurar(true, 5, 0);
        const pm = await novoProvedor();
        const mm = motor(pm, REPETIR(3, OK()));
        expect(await pedirSemCota(pm, mm.sim, estudante(), true)).toEqual({
          estado: "indisponivel",
        });
        expect(mm.sim.chamadas()).toBe(0);
      });

      it("valor não booleano da opção reprova a validação do pedido: lança antes de gastar qualquer coisa", async () => {
        await configurar(true, 5);
        const p = await novoProvedor();
        const m = motor(p, REPETIR(3, OK()));
        const e = estudante();
        for (const ruim of ["true", 1, 0, null, {}, []]) {
          await expect(pedirSemCota(p, m.sim, e, ruim), JSON.stringify(ruim)).rejects.toThrow(
            /semCotaDoEstudante/,
          );
        }
        expect(m.sim.chamadas()).toBe(0);
        expect(await usadoDoEstudante(e)).toBe(0);
        expect(await usado(p, "pedidos", "dia")).toBe(0);
      });
    });

    describe("argumentos do chamador", () => {
      it("Estudante que não é uuid, estimativa inválida ou prazo acima do da sonda são erro do chamador, sem gasto", async () => {
        await configurar(true, 50);
        const p = await novoProvedor();
        const m = motor(p, REPETIR(3, OK()));
        const base = {
          mensagens: MENSAGENS,
          motores: [p],
          portas: portasDe(m),
          unidadesEstimadas: 100,
        };
        await expect(roteador.responder({ ...base, estudanteId: "nao-e-uuid" })).rejects.toThrow();
        await expect(
          roteador.responder({ ...base, estudanteId: estudante(), unidadesEstimadas: 0 }),
        ).rejects.toThrow();
        await expect(
          roteador.responder({ ...base, estudanteId: estudante(), unidadesEstimadas: 1.5 }),
        ).rejects.toThrow();
        await expect(
          roteador.responder({ ...base, estudanteId: estudante(), mensagens: [] }),
        ).rejects.toThrow();
        await expect(
          roteador.responder({
            ...base,
            estudanteId: estudante(),
            timeoutMs: PRAZO_DA_SONDA_SEGUNDOS * 1_000,
          }),
        ).rejects.toThrow();
        await expect(
          roteador.responder({ ...base, estudanteId: estudante(), motores: [p, p] }),
        ).rejects.toThrow();
        expect(m.sim.chamadas()).toBe(0);
        expect(await usado(p, "pedidos", "dia")).toBe(0);
      });
    });

    describe("o módulo", () => {
      it("não lê o ambiente do processo, não escreve na saída e não importa adaptador nem variável de ambiente", () => {
        const fonte = readFileSync(FONTE_DO_MODULO, "utf8");
        expect(fonte).not.toMatch(/process\.env|console\./);
        expect(fonte).not.toMatch(/from\s+["'][^"']*(adaptador-openai|motores|lib\/env)["']/);
      });
    });
  },
);
