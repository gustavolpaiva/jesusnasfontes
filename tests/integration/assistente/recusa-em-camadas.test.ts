import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from "vitest";
import { fabricarComAssistente } from "@/db/com-assistente";
import { detectarCrise } from "@/modules/assistente/crise";
import { fabricarDisjuntor } from "@/modules/assistente/disjuntor";
import { expandirConsulta } from "@/modules/assistente/expansao";
import { LIMIAR_DE_SIMILARIDADE, LIMIAR_INICIAL } from "@/modules/assistente/limiar";
import { fabricarLivroDeCota } from "@/modules/assistente/livro-de-cota";
import { estimarUnidades } from "@/modules/assistente/neurons";
import {
  type DependenciasDoOrquestrador,
  fabricarPerguntar,
  type RecuperacaoDoOrquestrador,
} from "@/modules/assistente/orquestrador";
import type { TrechoRecuperado } from "@/modules/assistente/recuperacao";
import { fabricarRoteador } from "@/modules/assistente/roteador";
import {
  criarSimulado,
  type RespostaProgramada,
  type Simulado,
} from "@/modules/assistente/simulado";
import { criarVerificadorPorModelo } from "@/modules/assistente/verificador-semantico-modelo";
import { urlDoPapel } from "../../../src/db/url";
import {
  type BancoDeExecucao,
  criarBancoPreparado,
  removerBancoDeExecucao,
} from "../../support/banco-local";

// Recusa em TRÊS camadas (plano 04-26b; ASST-04; T-04-72, T-04-73): cada camada é provada ISOLADA das outras, por injeção (limiar,
// modelo, trechos), contra o banco descartável e o roteador REAL com o motor SIMULADO. A recusa nunca depende de a busca vir vazia:
// todos os casos usam trechos NÃO vazios e irrelevantes para a pergunta. Cada camada tem o seu controle positivo. Valores sintéticos.

const emNeon = () => inject("alvoBanco") === "neon";

const PERGUNTA = "Quem governou a Judeia no tempo de Tibério?";
const GLOSSARIO = { judeia: "Judea", governou: "governed" };

// Trechos NÃO vazios e irrelevantes para a pergunta (agricultura, não Judeia).
const TEXTO_IRRELEVANTE =
  "The farmer sowed barley in the spring and harvested it before the first frost came.";
const FRASE_BOA = "O agricultor semeou cevada na primavera";
const CITACAO_BOA = "The farmer sowed barley in the spring";
const trecho = (n: number): TrechoRecuperado => ({
  n,
  paragrafoId: `irrelevante/s1/p${n}`,
  fonteSlug: "irrelevante",
  fonteTitulo: "Livro irrelevante",
  secaoId: "irrelevante/s1",
  idioma: "en",
  nivel: "primaria",
  tipo: "paragrafo",
  rotuloDeFicha: null,
  texto: TEXTO_IRRELEVANTE,
  apoioPt: "O agricultor semeou cevada na primavera e colheu antes da primeira geada.",
});
const TRECHOS = [trecho(1), trecho(2)];
const linha = (frase: string, citacao: string, n: number) => `- ${frase} «${citacao}» [${n}]`;
const OK = (texto: string): RespostaProgramada => ({
  ok: true,
  texto,
  uso: { entrada: 25, saida: 5, total: 30, origem: "provedor" },
});
const SUSTENTA = OK("SUSTENTA");
const estimar: DependenciasDoOrquestrador["estimar"] = (e) =>
  estimarUnidades({ modelo: "@cf/zai-org/glm-4.7-flash", ...e });

describe.skipIf(emNeon())(
  "recusa em três camadas contra o banco descartável (plano 04-26b)",
  () => {
    let banco: BancoDeExecucao | undefined;
    let env: Record<string, string>;
    let admin: pg.Client;
    let pool: pg.Pool;
    let roteador: ReturnType<typeof fabricarRoteador>;
    let seq = 0;

    const estudante = () => `00000000-0000-4000-8000-${String(++seq).padStart(12, "0")}`;
    const novoMotor = async (respostas: RespostaProgramada[]) => {
      const id = `recusa-${++seq}`;
      await admin.query(
        `insert into acervo.assistente_provedor (id, ativo, limite_rpm, limite_rpd, limite_unidades_dia, limite_concorrencia)
       values ($1, true, 1000, 10000, 1000000, 3)`,
        [id],
      );
      for (let n = 1; n <= 3; n++)
        await admin.query("insert into acervo.assistente_slot (provedor, n) values ($1, $2)", [
          id,
          n,
        ]);
      return { id, sim: criarSimulado({ id, respostas }) as Simulado };
    };
    const unidadesDoProvedor = async (id: string) =>
      Number(
        (
          await admin.query<{ v: string }>(
            "select coalesce(sum(usado), 0)::text as v from acervo.assistente_uso_janela where provedor = $1 and dimensao = 'unidades'",
            [id],
          )
        ).rows[0]?.v,
      );
    const usadoDoEstudante = async (id: string) =>
      Number(
        (
          await admin.query<{ v: string }>(
            "select coalesce(sum(usado), 0)::text as v from acervo.assistente_uso_estudante_dia where estudante_id = $1",
            [id],
          )
        ).rows[0]?.v,
      );
    const recuperacao = (
      trechos: TrechoRecuperado[],
      melhorDistancia: number | null,
    ): DependenciasDoOrquestrador["recuperar"] => {
      const r: RecuperacaoDoOrquestrador = {
        trechos,
        melhorDistancia,
        bracosUsados: melhorDistancia === null ? ["lexical"] : ["lexical", "vetor"],
        vetorIndisponivel: melhorDistancia === null,
      };
      return async () => r;
    };
    const montar = (
      motor: { id: string; sim: Simulado },
      recuperar: DependenciasDoOrquestrador["recuperar"],
      sobre: Partial<DependenciasDoOrquestrador> = {},
    ) => {
      const portas = { [motor.id]: motor.sim };
      return fabricarPerguntar({
        detectarCrise,
        expandir: (c) => expandirConsulta(c, GLOSSARIO),
        recuperar,
        responder: roteador.responder,
        motores: [motor.id],
        portas,
        criarVerificador: (estudanteId) =>
          criarVerificadorPorModelo({
            responder: roteador.responder,
            estudanteId,
            motores: [motor.id],
            portas,
            estimar,
          }),
        limiar: LIMIAR_INICIAL,
        estimar,
        versaoInstrucoes: "teste-v1",
        consentimentoDaPlataforma: async () => true,
        consentimentoVigente: async () => true,
        versaoDoConsentimento: "teste-consentimento-1",
        ...sobre,
      });
    };

    beforeAll(async () => {
      const preparado = await criarBancoPreparado();
      banco = preparado.banco;
      env = preparado.env;
      admin = new pg.Client({ connectionString: banco.url });
      await admin.connect();
      await admin.query(
        `insert into auth."user" (id, email, role)
       select ('00000000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid, 'conta-' || n || '@convite.example', 'estudante'
         from generate_series(1, 200) as n`,
      );
      pool = new pg.Pool({
        connectionString: urlDoPapel("assistente", { agrupada: false }, env),
        max: 4,
      });
      pool.on("error", () => {});
      const porta = fabricarComAssistente(
        () => drizzle(pool),
        async () => undefined,
      );
      roteador = fabricarRoteador({
        livro: fabricarLivroDeCota(porta),
        disjuntor: fabricarDisjuntor(porta),
      });
    }, 120_000);

    beforeEach(async () => {
      await admin.query(
        "update acervo.assistente_configuracao set ligado = true, cota_diaria_estudante = 50, credito_mensal_unidades = 1000000 where id = true",
      );
    });

    afterAll(async () => {
      await pool?.end().catch(() => {});
      await admin?.end().catch(() => {});
      if (banco) await removerBancoDeExecucao(banco.nome);
    });

    it("o limiar de produção continua NÃO CALIBRADO (null) e o gancho 'Propor uma Fonte' não aparece no estado", async () => {
      expect(LIMIAR_DE_SIMILARIDADE).toBeNull();
      const m = await novoMotor([OK("SEM_FONTE")]);
      const { resposta } = await montar(
        m,
        recuperacao(TRECHOS, 0.9),
      )({
        estudanteId: estudante(),
        pergunta: PERGUNTA,
      });
      expect(resposta).toEqual({ estado: "sem_fonte", descartadas: 0 });
      expect(Object.keys(resposta).sort()).toEqual(["descartadas", "estado"]);
    });

    describe("camada 1: pré-filtro por similaridade (só poupa a geração)", () => {
      const LIMIAR_DE_TESTE = 0.5;

      it("distância ACIMA do limiar: `sem_fonte`, ZERO chamadas ao provedor e o livro não consome unidades nem cota", async () => {
        const m = await novoMotor([OK("nunca chamado")]);
        const e = estudante();
        const { resposta, meta } = await montar(m, recuperacao(TRECHOS, 0.9), {
          limiarDeSimilaridade: LIMIAR_DE_TESTE,
        })({ estudanteId: e, pergunta: PERGUNTA });
        expect(resposta).toEqual({ estado: "sem_fonte", descartadas: 0 });
        expect(m.sim.chamadas()).toBe(0);
        expect(await unidadesDoProvedor(m.id)).toBe(0);
        expect(await usadoDoEstudante(e)).toBe(0);
        expect(meta.motor).toBeNull();
        expect(meta.bracosUsados).toEqual(["lexical", "vetor"]);
      });

      it("controle positivo: distância ABAIXO do limiar segue ao provedor e devolve `resposta`", async () => {
        const m = await novoMotor([OK(linha(FRASE_BOA, CITACAO_BOA, 1)), SUSTENTA]);
        const e = estudante();
        const { resposta } = await montar(m, recuperacao(TRECHOS, 0.2), {
          limiarDeSimilaridade: LIMIAR_DE_TESTE,
        })({ estudanteId: e, pergunta: PERGUNTA });
        expect(resposta.estado).toBe("resposta");
        expect(m.sim.chamadas()).toBe(2);
        expect(await usadoDoEstudante(e)).toBe(1);
      });

      it("distância exatamente no limiar NÃO recusa (a recusa é só acima)", async () => {
        const m = await novoMotor([OK(linha(FRASE_BOA, CITACAO_BOA, 1)), SUSTENTA]);
        const { resposta } = await montar(m, recuperacao(TRECHOS, LIMIAR_DE_TESTE), {
          limiarDeSimilaridade: LIMIAR_DE_TESTE,
        })({ estudanteId: estudante(), pergunta: PERGUNTA });
        expect(resposta.estado).toBe("resposta");
      });

      it("limiar `null` (o padrão): a camada não existe, mesmo com distância enorme", async () => {
        const m = await novoMotor([OK(linha(FRASE_BOA, CITACAO_BOA, 1)), SUSTENTA]);
        const { resposta } = await montar(
          m,
          recuperacao(TRECHOS, 99),
        )({
          estudanteId: estudante(),
          pergunta: PERGUNTA,
        });
        expect(resposta.estado).toBe("resposta");
        const m2 = await novoMotor([OK(linha(FRASE_BOA, CITACAO_BOA, 1)), SUSTENTA]);
        const explicito = await montar(m2, recuperacao(TRECHOS, 99), {
          limiarDeSimilaridade: null,
        })({ estudanteId: estudante(), pergunta: PERGUNTA });
        expect(explicito.resposta.estado).toBe("resposta");
      });

      it("sem braço vetorial (`melhorDistancia` nulo): a camada não age, com ou sem limiar", async () => {
        const m = await novoMotor([OK(linha(FRASE_BOA, CITACAO_BOA, 1)), SUSTENTA]);
        const { resposta } = await montar(m, recuperacao(TRECHOS, null), {
          limiarDeSimilaridade: LIMIAR_DE_TESTE,
        })({ estudanteId: estudante(), pergunta: PERGUNTA });
        expect(resposta.estado).toBe("resposta");
      });

      it("limiar inválido (NaN, negativo, infinito) é erro de configuração na fábrica, nunca camada desligada em silêncio", () => {
        const m = { id: "x", sim: criarSimulado({ id: "x", respostas: [] }) as Simulado };
        for (const ruim of [Number.NaN, -0.1, Number.POSITIVE_INFINITY]) {
          expect(() =>
            montar(m, recuperacao(TRECHOS, 0.9), { limiarDeSimilaridade: ruim }),
          ).toThrow();
        }
      });
    });

    describe("camada 2: a linha `SEM_FONTE` do modelo (limiar nulo, trechos não vazios e irrelevantes)", () => {
      it("o modelo recusa: `sem_fonte` com UMA chamada e sem verificador", async () => {
        const m = await novoMotor([OK("SEM_FONTE")]);
        const { resposta, meta } = await montar(
          m,
          recuperacao(TRECHOS, 0.9),
        )({
          estudanteId: estudante(),
          pergunta: PERGUNTA,
        });
        expect(resposta).toEqual({ estado: "sem_fonte", descartadas: 0 });
        expect(m.sim.chamadas()).toBe(1);
        expect(meta.motor).toBe(m.id);
      });

      it("controle positivo: os MESMOS trechos com um modelo que escreve afirmação boa devolvem `resposta`", async () => {
        const m = await novoMotor([OK(linha(FRASE_BOA, CITACAO_BOA, 1)), SUSTENTA]);
        const { resposta } = await montar(
          m,
          recuperacao(TRECHOS, 0.9),
        )({
          estudanteId: estudante(),
          pergunta: PERGUNTA,
        });
        expect(resposta.estado).toBe("resposta");
      });
    });

    describe("camada 3: nenhuma afirmação sobrevive ao validador (limiar nulo, modelo que IGNORA `SEM_FONTE`)", () => {
      const forjada = linha(FRASE_BOA, CITACAO_BOA, 7);
      const adulterada = linha(FRASE_BOA, "The farmer sowed wheat in the autumn of Caesar", 1);
      const semSustento = linha(FRASE_BOA, CITACAO_BOA, 1);

      it("marcador forjado, citação adulterada e afirmação que o verificador não sustenta: `sem_fonte` com `descartadas` = nº de linhas", async () => {
        const m = await novoMotor([OK(`${forjada}\n${adulterada}\n${semSustento}`), OK("INCERTO")]);
        const { resposta, meta } = await montar(
          m,
          recuperacao(TRECHOS, 0.9),
        )({
          estudanteId: estudante(),
          pergunta: PERGUNTA,
        });
        expect(resposta).toEqual({ estado: "sem_fonte", descartadas: 3 });
        expect(meta.motor).toBe(m.id);
      });

      it("cada linha desobediente sozinha também cai (não é o conjunto que mascara)", async () => {
        for (const [l, verificacao] of [
          [forjada, []],
          [adulterada, []],
          [semSustento, [OK("NAO")]],
        ] as const) {
          const m = await novoMotor([OK(l), ...verificacao]);
          const { resposta } = await montar(
            m,
            recuperacao(TRECHOS, 0.9),
          )({
            estudanteId: estudante(),
            pergunta: PERGUNTA,
          });
          expect(resposta).toEqual({ estado: "sem_fonte", descartadas: 1 });
        }
      });

      it("a rede vale com distância pequena (o pré-filtro, mesmo ligado, deixaria passar): a camada 3 não depende dele", async () => {
        const m = await novoMotor([OK(`${forjada}\n${adulterada}`)]);
        const { resposta } = await montar(m, recuperacao(TRECHOS, 0.01), {
          limiarDeSimilaridade: 0.5,
        })({ estudanteId: estudante(), pergunta: PERGUNTA });
        expect(resposta).toEqual({ estado: "sem_fonte", descartadas: 2 });
      });

      it("controle positivo: os mesmos trechos e a mesma recuperação, com a linha correta, devolvem `resposta`", async () => {
        const m = await novoMotor([OK(semSustento), SUSTENTA]);
        const { resposta } = await montar(
          m,
          recuperacao(TRECHOS, 0.9),
        )({
          estudanteId: estudante(),
          pergunta: PERGUNTA,
        });
        expect(resposta.estado).toBe("resposta");
      });
    });

    describe("sem trecho algum", () => {
      it("`sem_fonte` sem chamar o provedor, nem com limiar, e o estado nunca carrega o gancho de proposta", async () => {
        for (const limiar of [null, 0.5]) {
          const m = await novoMotor([OK("nunca chamado")]);
          const { resposta } = await montar(m, recuperacao([], null), {
            limiarDeSimilaridade: limiar,
          })({ estudanteId: estudante(), pergunta: PERGUNTA });
          expect(resposta).toEqual({ estado: "sem_fonte", descartadas: 0 });
          expect(m.sim.chamadas()).toBe(0);
        }
      });
    });
  },
);
