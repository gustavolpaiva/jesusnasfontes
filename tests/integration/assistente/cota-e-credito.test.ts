import { readFileSync } from "node:fs";
import path from "node:path";
import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, inject, it, vi } from "vitest";
import { fabricarComAssistente } from "@/db/com-assistente";
import { esquemaDaResposta, type RespostaDoAssistente } from "@/modules/assistente/contrato";
import { detectarCrise } from "@/modules/assistente/crise";
import { fabricarDisjuntor } from "@/modules/assistente/disjuntor";
import { expandirConsulta } from "@/modules/assistente/expansao";
import { formatarVoltaEmBrasilia, horaDeVoltaEmBrasilia } from "@/modules/assistente/hora";
import { LIMIAR_INICIAL } from "@/modules/assistente/limiar";
import { fabricarLivroDeCota } from "@/modules/assistente/livro-de-cota";
import {
  type DependenciasDoOrquestrador,
  fabricarPerguntar,
  type LeituraDeUso,
} from "@/modules/assistente/orquestrador";
import type { TrechoRecuperado } from "@/modules/assistente/recuperacao";
import { fabricarRoteador } from "@/modules/assistente/roteador";
import { criarSimulado, type Simulado } from "@/modules/assistente/simulado";
import { criarVerificadorSimulado } from "@/modules/assistente/verificador-semantico";
import { urlDoPapel } from "../../../src/db/url";
import {
  type BancoDeExecucao,
  criarBancoPreparado,
  removerBancoDeExecucao,
} from "../../support/banco-local";

// Plano 04-30 (ASST-09, ASST-10; T-04-83 a T-04-86; AD-11): a cota diária com hora de volta e o "para e avisa perto do fim do crédito"
// COMPLETOS no orquestrador, contra um banco descartável, com o roteador real, o livro real, o disjuntor real e o motor SIMULADO.
// Provas: a N+1ª pergunta é recusada com `usadas`, `limite` e a volta no começo do dia seguinte em São Paulo; 20 pedidos simultâneos do
// mesmo Estudante com cota 5 passam exatamente 5; a 90% dos neurons do dia (ou do crédito do mês) o Assistente para e avisa SEM chamar o
// motor e SEM gastar a cota; a Cloudflare com a cota diária esgotada (disjuntor aberto até as 00:00 UTC) volta às 21:00 de Brasília; o
// Admin desliga e a pergunta SEGUINTE já sabe; e leitura que falha nunca deixa a pergunta passar. Todo valor é sintético; nenhum provedor real.

const emNeon = () => inject("alvoBanco") === "neon";
const CANARIO = "canariopessoalzq9x";
const PERGUNTA = `Quem governou a Judeia? ${CANARIO}`;
/** Ensaio do instável: 0 em produção do teste; o mutante do SUMMARY o liga e tira a barreira. */
const ATRASO_DO_ENSAIO = 0;
const AGORA_FIXO = new Date("2026-12-03T17:00:00.000Z");
const GLOSSARIO = { judeia: "Judea", governou: "governed" };
const USO = { entrada: 25, saida: 5, total: 30, origem: "provedor" } as const;
const SEM_FONTE = { ok: true, texto: "SEM_FONTE", uso: USO } as const;

const trecho = (n: number): TrechoRecuperado =>
  ({
    n,
    paragrafoId: `par-${n}`,
    fonteSlug: `fonte-${n}`,
    fonteTitulo: `Fonte ${n}`,
    secaoId: `fonte-${n}/s1`,
    idioma: "en",
    nivel: "primaria",
    tipo: "paragrafo",
    rotuloDeFicha: null,
    texto: "Pontius Pilate governed Judea during the reign of Tiberius.",
    apoioPt: "Pilatos governou a Judeia durante o reinado de Tibério.",
    rotuloDeFicha_: undefined,
  }) as TrechoRecuperado;

const COM_CONSENTIMENTO = {
  consentimentoDaPlataforma: async () => true,
  consentimentoVigente: async () => true,
  versaoDoConsentimento: "teste-consentimento-1",
};

/** As próximas 00:00 UTC depois de `de`, como ISO. */
const proximaMeiaNoiteUtc = (de: Date) =>
  new Date((Math.floor(de.getTime() / 86_400_000) + 1) * 86_400_000).toISOString();

describe.skipIf(emNeon())(
  "cota diária, crédito perto do fim e estados com hora de volta (04-30)",
  () => {
    let banco: BancoDeExecucao | undefined;
    let admin: pg.Client;
    let carga: pg.Client;
    let pool: pg.Pool;
    let livro: ReturnType<typeof fabricarLivroDeCota>;
    let disjuntor: ReturnType<typeof fabricarDisjuntor>;
    let roteador: ReturnType<typeof fabricarRoteador>;
    let seq = 0;
    const espioes = {
      erro: vi.spyOn(console, "error").mockImplementation(() => {}),
      aviso: vi.spyOn(console, "warn").mockImplementation(() => {}),
      info: vi.spyOn(console, "info").mockImplementation(() => {}),
      log: vi.spyOn(console, "log").mockImplementation(() => {}),
    };
    const tudoQueFoiLogado = () =>
      JSON.stringify(Object.values(espioes).flatMap((e) => e.mock.calls));

    const estudante = () => `00000000-0000-4000-8000-${String(++seq).padStart(12, "0")}`;
    const configurar = (ligado: boolean, cota: number, creditoMensal = 1_000_000) =>
      admin.query(
        "update acervo.assistente_configuracao set ligado = $1, cota_diaria_estudante = $2, credito_mensal_unidades = $3 where id = true",
        [ligado, cota, creditoMensal],
      );
    /** Provedor novo com limites folgados e `slots` vagas (a corrida de 20 pedidos precisa de vaga para todos). */
    const novoMotor = async (
      opcoes: { unidadesDia?: number; slots?: number; respostas?: number } = {},
    ) => {
      const id = `cc-${++seq}`;
      const slots = opcoes.slots ?? 3;
      await admin.query(
        `insert into acervo.assistente_provedor (id, ativo, limite_rpm, limite_rpd, limite_unidades_dia, limite_concorrencia)
       values ($1, true, 1000, 10000, $2, $3)`,
        [id, opcoes.unidadesDia ?? 10_000, slots],
      );
      for (let n = 1; n <= slots; n++)
        await admin.query("insert into acervo.assistente_slot (provedor, n) values ($1, $2)", [
          id,
          n,
        ]);
      const respostas = Array.from({ length: opcoes.respostas ?? 30 }, () => SEM_FONTE);
      return { id, sim: criarSimulado({ id, respostas: [...respostas] }) as Simulado };
    };
    const leitura: LeituraDeUso = {
      lerConfiguracao: () => livro.lerConfiguracao(),
      lerProvedor: (id) => livro.lerProvedor(id),
      lerUsoDoEstudante: (id) => livro.lerUsoDoEstudante(id),
      lerUsoDaJanela: (p) => livro.lerUsoDaJanela(p),
      estadoDoDisjuntor: (id) => disjuntor.estadoDoDisjuntor(id),
    };
    const montar = (
      motor: { id: string; sim: Simulado },
      sobre: Partial<DependenciasDoOrquestrador> = {},
    ) =>
      fabricarPerguntar({
        detectarCrise,
        expandir: (c) => expandirConsulta(c, GLOSSARIO),
        recuperar: async () => ({
          trechos: [trecho(1)],
          melhorDistancia: null,
          bracosUsados: ["lexical"],
          vetorIndisponivel: true,
        }),
        responder: roteador.responder,
        motores: [motor.id],
        portas: { [motor.id]: motor.sim },
        criarVerificador: () => criarVerificadorSimulado(),
        limiar: LIMIAR_INICIAL,
        estimar: () => 150,
        agora: () => AGORA_FIXO,
        versaoInstrucoes: "teste-v1",
        leituraDeUso: leitura,
        ...COM_CONSENTIMENTO,
        ...sobre,
      });
    const usadoDoEstudante = async (id: string) =>
      Number(
        (
          await admin.query<{ usado: string }>(
            "select coalesce(sum(usado), 0)::text as usado from acervo.assistente_uso_estudante_dia where estudante_id = $1",
            [id],
          )
        ).rows[0]?.usado,
      );
    const definirUsoDoProvedor = async (provedor: string, janela: "dia" | "mes", usado: number) => {
      // Teto do DELETE (revisão cruzada, BAIXA): o alvo é a UMA linha da janela do provedor que o próprio teste criou; mais que isso aborta.
      const existentes = await admin.query<{ n: string }>(
        "select count(*)::text as n from acervo.assistente_uso_janela where provedor = $1 and dimensao = 'unidades' and janela = $2",
        [provedor, janela],
      );
      expect(Number(existentes.rows[0]?.n)).toBeLessThanOrEqual(1);
      await admin.query(
        "delete from acervo.assistente_uso_janela where provedor = $1 and dimensao = 'unidades' and janela = $2",
        [provedor, janela],
      );
      await admin.query(
        `insert into acervo.assistente_uso_janela (provedor, dimensao, janela, inicio, usado)
       values ($1, 'unidades', $2, date_trunc($3::text, now(), 'UTC'), $4)`,
        [provedor, janela, janela === "dia" ? "day" : "month", usado],
      );
    };
    const abrirDisjuntor = (provedor: string, abertoAte: string, motivo: string) =>
      admin.query(
        `insert into acervo.assistente_provedor_estado (provedor, estado, falhas_seguidas, aberto_ate, reaberturas, motivo)
       values ($1, 'aberto', 1, $2::timestamptz, 0, $3)
       on conflict (provedor) do update set estado = 'aberto', aberto_ate = $2::timestamptz, motivo = $3`,
        [provedor, abertoAte, motivo],
      );

    beforeAll(async () => {
      const preparado = await criarBancoPreparado();
      banco = preparado.banco;
      const env = preparado.env;
      admin = new pg.Client({ connectionString: banco.url });
      await admin.connect();
      await admin.query(
        `insert into auth."user" (id, email, role)
       select ('00000000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid, 'conta-' || n || '@convite.example', 'estudante'
         from generate_series(1, 400) as n`,
      );
      carga = new pg.Client({ connectionString: urlDoPapel("carga", { agrupada: false }, env) });
      await carga.connect();
      pool = new pg.Pool({
        connectionString: urlDoPapel("assistente", { agrupada: false }, env),
        max: 8,
      });
      pool.on("error", () => {});
      const porta = fabricarComAssistente(
        () => drizzle(pool),
        async () => undefined,
      );
      livro = fabricarLivroDeCota(porta);
      disjuntor = fabricarDisjuntor(porta);
      roteador = fabricarRoteador({ livro, disjuntor });
    }, 120_000);

    afterAll(async () => {
      for (const e of Object.values(espioes)) e.mockRestore();
      await pool?.end().catch(() => {});
      await carga?.end().catch(() => {});
      await admin?.end().catch(() => {});
      if (banco) await removerBancoDeExecucao(banco.nome);
    });

    describe("cota do Estudante (ASST-09)", () => {
      it("cota 3: as três primeiras respondem e a quarta devolve `cota_do_estudante` com usadas 3, limite 3 e a volta em São Paulo", async () => {
        await configurar(true, 3);
        const m = await novoMotor();
        const e = estudante();
        const perguntar = montar(m);
        for (let i = 1; i <= 3; i++) {
          const { resposta } = await perguntar({ estudanteId: e, pergunta: PERGUNTA });
          expect(resposta.estado, `pergunta ${i}`).toBe("sem_fonte");
        }
        expect(m.sim.chamadas()).toBe(3);
        const { resposta, meta } = await perguntar({ estudanteId: e, pergunta: PERGUNTA });
        expect(resposta).toEqual({
          estado: "cota_do_estudante",
          usadas: 3,
          limite: 3,
          voltaEm: "2026-12-04T03:00:00.000Z",
        });
        expect(esquemaDaResposta.safeParse(resposta).success).toBe(true);
        expect(meta.motor).toBeNull();
        // A quarta não chegou ao motor nem gastou mais nada.
        expect(m.sim.chamadas()).toBe(3);
        expect(await usadoDoEstudante(e)).toBe(3);
        // A hora que a tela mostra: meia-noite de São Paulo.
        expect(formatarVoltaEmBrasilia("2026-12-04T03:00:00.000Z")).toBe("00:00 de 04/12");
        // Outro Estudante, no mesmo dia, tem a cota inteira (controle positivo).
        const outro = await perguntar({ estudanteId: estudante(), pergunta: PERGUNTA });
        expect(outro.resposta.estado).toBe("sem_fonte");
      });

      it("20 pedidos simultâneos do mesmo Estudante com cota 5: exatamente 5 respondem, 15 recebem `cota_do_estudante` (corrida)", async () => {
        await configurar(true, 5);
        const m = await novoMotor({ slots: 25, respostas: 40 });
        const e = estudante();
        const perguntar = montar(m);
        const saidas = await Promise.all(
          Array.from({ length: 20 }, () => perguntar({ estudanteId: e, pergunta: PERGUNTA })),
        );
        const estados = saidas.map((s) => s.resposta.estado);
        expect(estados.filter((x) => x === "cota_do_estudante")).toHaveLength(15);
        expect(estados.filter((x) => x === "sem_fonte")).toHaveLength(5);
        expect(m.sim.chamadas()).toBe(5);
        expect(await usadoDoEstudante(e)).toBe(5);
        for (const s of saidas) {
          if (s.resposta.estado === "cota_do_estudante") {
            expect(s.resposta.usadas).toBe(5);
            expect(s.resposta.limite).toBe(5);
          }
        }
      });

      it("leitura velha deixa passar e o roteador (portão atômico) recusa: o estado traz o uso REAL do livro, não zeros", async () => {
        await configurar(true, 2);
        const m = await novoMotor();
        const e = estudante();
        const perguntar = montar(m);
        await perguntar({ estudanteId: e, pergunta: PERGUNTA });
        await perguntar({ estudanteId: e, pergunta: PERGUNTA });
        let primeira = true;
        const comLeituraVelha = montar(m, {
          leituraDeUso: {
            ...leitura,
            lerUsoDoEstudante: async (id) => {
              if (primeira) {
                primeira = false;
                return 0;
              }
              return leitura.lerUsoDoEstudante(id);
            },
          },
        });
        const { resposta } = await comLeituraVelha({ estudanteId: e, pergunta: PERGUNTA });
        expect(resposta).toEqual({
          estado: "cota_do_estudante",
          usadas: 2,
          limite: 2,
          voltaEm: "2026-12-04T03:00:00.000Z",
        });
        expect(m.sim.chamadas()).toBe(2);
      });

      it("cota 0 (valor inicial): recusa com usadas 0 e limite 0, sem chamar o motor", async () => {
        await configurar(true, 0);
        const m = await novoMotor();
        const { resposta } = await montar(m)({ estudanteId: estudante(), pergunta: PERGUNTA });
        expect(resposta).toEqual({
          estado: "cota_do_estudante",
          usadas: 0,
          limite: 0,
          voltaEm: "2026-12-04T03:00:00.000Z",
        });
        expect(m.sim.chamadas()).toBe(0);
      });
    });

    describe("crédito perto do fim (ASST-10, AD-11)", () => {
      it("neurons do dia em 8.900 de 10.000 com estimativa 150: `indisponivel` `credito_perto_do_fim`, ZERO chamadas e a cota do Estudante intacta", async () => {
        await configurar(true, 1);
        const m = await novoMotor({ unidadesDia: 10_000 });
        await definirUsoDoProvedor(m.id, "dia", 8_900);
        const e = estudante();
        const perguntar = montar(m);
        const { resposta, meta } = await perguntar({ estudanteId: e, pergunta: PERGUNTA });
        expect(resposta).toEqual({
          estado: "indisponivel",
          motivo: "credito_perto_do_fim",
          voltaEm: "2026-12-04T00:00:00.000Z",
        });
        expect(esquemaDaResposta.safeParse(resposta).success).toBe(true);
        expect(meta.motor).toBeNull();
        expect(m.sim.chamadas()).toBe(0);
        expect(await usadoDoEstudante(e)).toBe(0);
        // A hora que a tela mostra: 21:00 do dia anterior em Brasília.
        expect(
          horaDeVoltaEmBrasilia(
            resposta.estado === "indisponivel" ? (resposta.voltaEm as string) : "",
          ),
        ).toBe("21:00");
        // Uma consulta depois, com o dia livre, a cota inteira (1) ainda está lá: o aviso não a gastou.
        await definirUsoDoProvedor(m.id, "dia", 8_000);
        const depois = await perguntar({ estudanteId: e, pergunta: PERGUNTA });
        expect(depois.resposta.estado).toBe("sem_fonte");
        expect(m.sim.chamadas()).toBe(1);
        expect(await usadoDoEstudante(e)).toBe(1);
      });

      describe("o teto de 90% vale na RESERVA ATÔMICA, não só na leitura (pós-Codex, MÉDIA)", () => {
        const usadoNaJanela = (provedor: string, janela: "dia" | "mes") =>
          livro.lerUsoDaJanela({ provedor, dimensao: "unidades", janela });
        const dozeEstudantes = () => Array.from({ length: 12 }, () => estudante());
        /**
         * Corrida DETERMINÍSTICA por construção (pós-Codex, rodada 2): a resposta do motor simulado fica presa numa barreira que só abre
         * DEPOIS de as N tentativas terem decidido a reserva de unidades da `janela` (contadas no portão do livro). Sem isso, a primeira
         * chamada servida conciliava a reserva (150) com o uso real (30) antes de as outras reservarem, e o total voltava a caber mais um
         * pedido: o resultado dependia do agendamento. `atrasoDeOutros` existe só para o ensaio do instável (mutante, ver SUMMARY).
         */
        const comBarreira = (
          m: { id: string; sim: Simulado },
          n: number,
          janela: "dia" | "mes",
          atrasoDeOutros = 0,
        ) => {
          let decididas = 0;
          let abrir: () => void = () => {};
          let falhar: (e: Error) => void = () => {};
          const barreira = new Promise<void>((resolve, reject) => {
            abrir = resolve;
            falhar = reject;
          });
          const prazo = setTimeout(() => falhar(new Error("barreira não aberta")), 8_000);
          const rot = fabricarRoteador({
            livro: {
              ...livro,
              consumirComJanela: async (pedido) => {
                const ehAlvo = pedido.dimensao === "unidades" && pedido.janela === janela;
                if (ehAlvo && atrasoDeOutros > 0 && decididas > 0) {
                  await new Promise((r) => setTimeout(r, atrasoDeOutros));
                }
                try {
                  return await livro.consumirComJanela(pedido);
                } finally {
                  if (ehAlvo) {
                    decididas += 1;
                    if (decididas >= n) {
                      clearTimeout(prazo);
                      abrir();
                    }
                  }
                }
              },
            },
            disjuntor,
          });
          const porta: Simulado = {
            ...m.sim,
            gerar: async (pedido) => {
              await barreira;
              return m.sim.gerar(pedido);
            },
          };
          return { responder: rot.responder, portas: { [m.id]: porta } };
        };

        it("12 pedidos simultâneos contra 8.800 de 10.000 (estimativa 150): a leitura deixa todos passarem, mas só 1 reserva; o resto recebe `credito_perto_do_fim`", async () => {
          await configurar(true, 100);
          const m = await novoMotor({ unidadesDia: 10_000, slots: 25, respostas: 40 });
          await definirUsoDoProvedor(m.id, "dia", 8_800);
          const perguntar = montar(m, comBarreira(m, 12, "dia", ATRASO_DO_ENSAIO));
          const saidas = await Promise.all(
            dozeEstudantes().map((e) => perguntar({ estudanteId: e, pergunta: PERGUNTA })),
          );
          const estados = saidas.map((x) => x.resposta);
          expect(estados.filter((r) => r.estado === "sem_fonte")).toHaveLength(1);
          const recusados = estados.filter((r) => r.estado !== "sem_fonte");
          expect(recusados).toHaveLength(11);
          for (const r of recusados) {
            expect(r).toEqual({
              estado: "indisponivel",
              motivo: "credito_perto_do_fim",
              voltaEm: "2026-12-04T00:00:00.000Z",
            });
          }
          // O total que o livro guarda nunca passou do teto (8.800 + 150 = 8.950 < 9.000) e bate com o que o motor serviu: 1 chamada.
          expect(m.sim.chamadas()).toBe(1);
          const total = await usadoNaJanela(m.id, "dia");
          expect(total).toBeLessThan(9_000);
          expect(total).toBe(8_800 + 30); // reserva de 150 conciliada com o uso real relatado (30)
        });

        it("controle positivo: abaixo do teto todos passam (12 x 150 a partir de 5.000)", async () => {
          await configurar(true, 100);
          const m = await novoMotor({ unidadesDia: 10_000, slots: 25, respostas: 40 });
          await definirUsoDoProvedor(m.id, "dia", 5_000);
          const perguntar = montar(m);
          const saidas = await Promise.all(
            dozeEstudantes().map((e) => perguntar({ estudanteId: e, pergunta: PERGUNTA })),
          );
          expect(saidas.every((x) => x.resposta.estado === "sem_fonte")).toBe(true);
          expect(m.sim.chamadas()).toBe(12);
          expect(await usadoNaJanela(m.id, "dia")).toBe(5_000 + 12 * 30);
        });

        it("o crédito do MÊS também: 12 simultâneos contra 89.000 de 100.000 passam 6 (até 89.999) e os outros 6 recebem a volta nula", async () => {
          await configurar(true, 100, 100_000);
          const m = await novoMotor({ unidadesDia: 1_000_000, slots: 25, respostas: 40 });
          await definirUsoDoProvedor(m.id, "mes", 89_000);
          const perguntar = montar(m, comBarreira(m, 12, "mes", ATRASO_DO_ENSAIO));
          const saidas = await Promise.all(
            dozeEstudantes().map((e) => perguntar({ estudanteId: e, pergunta: PERGUNTA })),
          );
          const estados = saidas.map((x) => x.resposta);
          expect(estados.filter((r) => r.estado === "sem_fonte")).toHaveLength(6);
          for (const r of estados.filter((x) => x.estado !== "sem_fonte")) {
            expect(r).toEqual({
              estado: "indisponivel",
              motivo: "credito_perto_do_fim",
              voltaEm: null,
            });
          }
          expect(m.sim.chamadas()).toBe(6);
          expect(await usadoNaJanela(m.id, "mes")).toBe(89_000 + 6 * 30);
          // a reserva do dia que o mês recusou foi devolvida: só as 6 servidas contam no dia
          expect(await usadoNaJanela(m.id, "dia")).toBe(6 * 30);
        });
      });

      it("controle negativo do DELETE do teste: só a linha do provedor da execução some; a de OUTRO provedor, na mesma janela, permanece", async () => {
        const a = await novoMotor();
        const b = await novoMotor();
        await definirUsoDoProvedor(a.id, "dia", 111);
        await definirUsoDoProvedor(b.id, "dia", 222);
        await definirUsoDoProvedor(a.id, "dia", 333);
        expect(
          await livro.lerUsoDaJanela({ provedor: a.id, dimensao: "unidades", janela: "dia" }),
        ).toBe(333);
        expect(
          await livro.lerUsoDaJanela({ provedor: b.id, dimensao: "unidades", janela: "dia" }),
        ).toBe(222);
        const linhas = await admin.query<{ n: string }>(
          "select count(*)::text as n from acervo.assistente_uso_janela where provedor = any($1) and dimensao = 'unidades' and janela = 'dia'",
          [[a.id, b.id]],
        );
        expect(Number(linhas.rows[0]?.n)).toBe(2);
      });

      it("a borda: 8.850 + 150 = 90% exato para; 8.849 passa", async () => {
        await configurar(true, 5);
        const m = await novoMotor({ unidadesDia: 10_000 });
        const perguntar = montar(m);
        await definirUsoDoProvedor(m.id, "dia", 8_850);
        expect(
          (await perguntar({ estudanteId: estudante(), pergunta: PERGUNTA })).resposta.estado,
        ).toBe("indisponivel");
        await definirUsoDoProvedor(m.id, "dia", 8_849);
        expect(
          (await perguntar({ estudanteId: estudante(), pergunta: PERGUNTA })).resposta.estado,
        ).toBe("sem_fonte");
      });

      it("crédito do mês a 90%: para e avisa, a volta é nula (não volta amanhã)", async () => {
        await configurar(true, 5, 100_000);
        const m = await novoMotor();
        await definirUsoDoProvedor(m.id, "mes", 89_850);
        const e = estudante();
        const { resposta } = await montar(m)({ estudanteId: e, pergunta: PERGUNTA });
        expect(resposta).toEqual({
          estado: "indisponivel",
          motivo: "credito_perto_do_fim",
          voltaEm: null,
        });
        expect(m.sim.chamadas()).toBe(0);
        expect(await usadoDoEstudante(e)).toBe(0);
      });

      it("limite de unidades do dia nulo (lido como 0) fecha: nunca abre por dúvida", async () => {
        await configurar(true, 5);
        const m = await novoMotor({ unidadesDia: 0 });
        const { resposta } = await montar(m)({ estudanteId: estudante(), pergunta: PERGUNTA });
        expect(resposta.estado).toBe("indisponivel");
        expect(m.sim.chamadas()).toBe(0);
      });

      it("a crise continua antes de tudo, mesmo com o crédito no fim (a ajuda não depende de provedor, de cota nem de crédito)", async () => {
        await configurar(true, 5);
        const m = await novoMotor({ unidadesDia: 10_000 });
        await definirUsoDoProvedor(m.id, "dia", 9_990);
        const { resposta } = await montar(m)({
          estudanteId: estudante(),
          pergunta: `Eu quero me matar hoje. ${CANARIO}`,
        });
        expect(resposta.estado).toBe("crise");
      });
    });

    describe("disjuntor aberto: `cota_do_provedor` e `motor`, com a hora de volta", () => {
      it("aberto até as 00:00 UTC (3036): `cota_do_provedor`, volta às 21:00 de Brasília, sem gastar a cota nem chamar o motor", async () => {
        await configurar(true, 5);
        const m = await novoMotor();
        const agora = new Date();
        const meiaNoite = proximaMeiaNoiteUtc(agora);
        await abrirDisjuntor(m.id, meiaNoite, "limite_de_taxa");
        const e = estudante();
        const { resposta } = await montar(m, { agora: () => agora })({
          estudanteId: e,
          pergunta: PERGUNTA,
        });
        expect(resposta).toEqual({
          estado: "indisponivel",
          motivo: "cota_do_provedor",
          voltaEm: meiaNoite,
        });
        expect(esquemaDaResposta.safeParse(resposta).success).toBe(true);
        expect(horaDeVoltaEmBrasilia(meiaNoite)).toBe("21:00");
        expect(m.sim.chamadas()).toBe(0);
        expect(await usadoDoEstudante(e)).toBe(0);
      });

      it("tolerância de um minuto: 00:00:50 UTC ainda é `cota_do_provedor`; 00:02:00 já é `motor`", async () => {
        await configurar(true, 5);
        const agora = new Date();
        const meiaNoite = new Date(proximaMeiaNoiteUtc(agora)).getTime();
        const dentro = new Date(meiaNoite + 50_000).toISOString();
        const fora = new Date(meiaNoite + 120_000).toISOString();
        const a = await novoMotor();
        await abrirDisjuntor(a.id, dentro, "limite_de_taxa");
        const ra = await montar(a, { agora: () => agora })({
          estudanteId: estudante(),
          pergunta: PERGUNTA,
        });
        expect(ra.resposta).toMatchObject({ estado: "indisponivel", motivo: "cota_do_provedor" });
        const b = await novoMotor();
        await abrirDisjuntor(b.id, fora, "limite_de_taxa");
        const rb = await montar(b, { agora: () => agora })({
          estudanteId: estudante(),
          pergunta: PERGUNTA,
        });
        expect(rb.resposta).toMatchObject({
          estado: "indisponivel",
          motivo: "motor",
          voltaEm: fora,
        });
      });

      it("aberto por outra causa: `motor` com a volta do `aberto_ate`", async () => {
        await configurar(true, 5);
        const m = await novoMotor();
        const agora = new Date();
        const volta = new Date(agora.getTime() + 10 * 60_000).toISOString();
        await abrirDisjuntor(m.id, volta, "indisponivel");
        const { resposta } = await montar(m, { agora: () => agora })({
          estudanteId: estudante(),
          pergunta: PERGUNTA,
        });
        expect(resposta).toEqual({ estado: "indisponivel", motivo: "motor", voltaEm: volta });
      });

      it("motor que falha com o disjuntor fechado: `motor` sem volta (o estado do roteador mapeado depois da chamada)", async () => {
        await configurar(true, 5);
        const m = await novoMotor({ respostas: 0 });
        const { resposta } = await montar(m)({ estudanteId: estudante(), pergunta: PERGUNTA });
        expect(resposta).toEqual({ estado: "indisponivel", motivo: "motor", voltaEm: null });
        expect(m.sim.chamadas()).toBe(1);
      });

      it("`aberto_ate` já vencido: a sonda passa (o pré-controle não segura o provedor que já pode voltar)", async () => {
        await configurar(true, 5);
        const m = await novoMotor();
        await abrirDisjuntor(m.id, new Date(Date.now() - 60_000).toISOString(), "indisponivel");
        const { resposta } = await montar(m, { agora: () => new Date() })({
          estudanteId: estudante(),
          pergunta: PERGUNTA,
        });
        expect(resposta.estado).toBe("sem_fonte");
        expect(m.sim.chamadas()).toBe(1);
      });
    });

    describe("o Admin desliga a qualquer momento", () => {
      it("`assistente_desligar()` entre duas perguntas: a seguinte devolve `desligado` e nada é gasto", async () => {
        await configurar(true, 5);
        const m = await novoMotor();
        const e = estudante();
        const perguntar = montar(m);
        expect((await perguntar({ estudanteId: e, pergunta: PERGUNTA })).resposta.estado).toBe(
          "sem_fonte",
        );
        expect(m.sim.chamadas()).toBe(1);
        const antes = await usadoDoEstudante(e);
        const r = await carga.query<{ r: boolean }>("select acervo.assistente_desligar() as r");
        expect(r.rows[0]?.r).toBe(true);
        const { resposta } = await perguntar({ estudanteId: e, pergunta: PERGUNTA });
        expect(resposta).toEqual({ estado: "desligado" });
        expect(m.sim.chamadas()).toBe(1);
        expect(await usadoDoEstudante(e)).toBe(antes);
      });
    });

    describe("falha de leitura nunca deixa a pergunta passar", () => {
      const falhas: [string, Partial<LeituraDeUso>][] = [
        [
          "a configuração",
          {
            lerConfiguracao: async () => {
              throw new Error(`falha com ${CANARIO}`);
            },
          },
        ],
        [
          "o uso do Estudante",
          {
            lerUsoDoEstudante: async () => {
              throw new Error(`falha com ${CANARIO}`);
            },
          },
        ],
        [
          "o provedor",
          {
            lerProvedor: async () => {
              throw new Error(`falha com ${CANARIO}`);
            },
          },
        ],
        [
          "o uso da janela",
          {
            lerUsoDaJanela: async () => {
              throw new Error(`falha com ${CANARIO}`);
            },
          },
        ],
        [
          "o disjuntor",
          {
            estadoDoDisjuntor: async () => {
              throw new Error(`falha com ${CANARIO}`);
            },
          },
        ],
      ];
      for (const [nome, quebra] of falhas) {
        it(`falha ao ler ${nome}: \`indisponivel\`, o motor não é chamado, nada é gasto e a pergunta não aparece em log`, async () => {
          await configurar(true, 5);
          const m = await novoMotor();
          const e = estudante();
          const { resposta } = await montar(m, { leituraDeUso: { ...leitura, ...quebra } })({
            estudanteId: e,
            pergunta: PERGUNTA,
          });
          expect(resposta).toEqual({ estado: "indisponivel", motivo: "motor", voltaEm: null });
          expect(m.sim.chamadas()).toBe(0);
          expect(await usadoDoEstudante(e)).toBe(0);
          expect(tudoQueFoiLogado()).not.toContain(CANARIO);
        });
      }

      it("controle positivo: sem falha, o mesmo pedido passa", async () => {
        await configurar(true, 5);
        const m = await novoMotor();
        const { resposta } = await montar(m)({ estudanteId: estudante(), pergunta: PERGUNTA });
        expect(resposta.estado).toBe("sem_fonte");
      });

      it("falha ao ler o uso DEPOIS de o roteador recusar a cota: `indisponivel`, nunca um `cota_do_estudante` com número inventado", async () => {
        await configurar(true, 1);
        const m = await novoMotor();
        const e = estudante();
        const comLeituraDoRoteador = montar(m);
        expect(
          (await comLeituraDoRoteador({ estudanteId: e, pergunta: PERGUNTA })).resposta.estado,
        ).toBe("sem_fonte");
        // O pré-controle lê o uso uma vez (passa por ele a primeira vez) e falha na segunda leitura: a do mapeamento.
        let leituras = 0;
        const quebraNaSegunda = montar(m, {
          leituraDeUso: {
            ...leitura,
            lerUsoDoEstudante: async () => {
              leituras += 1;
              if (leituras >= 2) throw new Error("banco fora");
              return 0;
            },
          },
        });
        const { resposta } = await quebraNaSegunda({ estudanteId: e, pergunta: PERGUNTA });
        expect(resposta).toEqual({
          estado: "indisponivel",
          motivo: "motor",
          voltaEm: null,
        } satisfies RespostaDoAssistente);
      });
    });

    describe("a composição do app liga a leitura (erro de configuração não vira sucesso silencioso)", () => {
      it("`perguntar-do-app.ts` entrega `leituraDeUso` à composição aberta, e ela só tem LEITURA", () => {
        const fonte = readFileSync(
          path.join(process.cwd(), "src", "modules", "assistente", "perguntar-do-app.ts"),
          "utf8",
        );
        expect(fonte).toMatch(/leituraDeUso:\s*LEITURA_DE_USO/);
        const bloco = /const LEITURA_DE_USO: LeituraDeUso = \{([^}]*)\}/.exec(fonte)?.[1] ?? "";
        expect(bloco).toContain("lerUsoDoEstudante");
        expect(bloco).not.toMatch(/consumir|ajustar|adquirir|liberar|registrar/);
      });
    });
  },
);
