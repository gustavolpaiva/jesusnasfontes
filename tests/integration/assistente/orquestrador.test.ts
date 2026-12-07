import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  inject,
  it,
  vi,
} from "vitest";
import { fabricarComAssistente } from "@/db/com-assistente";
import {
  esquemaDaMetaDoPedido,
  esquemaDaResposta,
  type RespostaDoAssistente,
} from "@/modules/assistente/contrato";
import { detectarCrise } from "@/modules/assistente/crise";
import { fabricarDisjuntor } from "@/modules/assistente/disjuntor";
import { expandirConsulta } from "@/modules/assistente/expansao";
import { LIMIAR_INICIAL } from "@/modules/assistente/limiar";
import { fabricarLivroDeCota } from "@/modules/assistente/livro-de-cota";
import { estimarUnidades } from "@/modules/assistente/neurons";
import {
  ConsentimentoDaPlataformaPendenteError,
  type DependenciasDoOrquestrador,
  ErroDoAssistente,
  fabricarPerguntar,
  MAX_TOKENS_DA_RESPOSTA,
  PerguntaInvalidaError,
  proximoDiaDeSaoPaulo,
} from "@/modules/assistente/orquestrador";
import { fabricarRecuperacaoDoApp } from "@/modules/assistente/perguntar-do-app";
import type { PortaDeProvedor, UsoRelatado } from "@/modules/assistente/porta";
import { criarEmbeddingsSimulado } from "@/modules/assistente/porta-embeddings";
import {
  fabricarRecuperar,
  type PedidoDeRecuperacao,
  type TrechoRecuperado,
} from "@/modules/assistente/recuperacao";
import { fabricarRecuperarVetor } from "@/modules/assistente/recuperar-hibrida";
import {
  fabricarRoteador,
  type PedidoDoRoteador,
  type Resposta,
} from "@/modules/assistente/roteador";
import {
  criarSimulado,
  type RespostaProgramada,
  type Simulado,
} from "@/modules/assistente/simulado";
import { criarVerificadorSimulado } from "@/modules/assistente/verificador-semantico";
import { criarVerificadorPorModelo } from "@/modules/assistente/verificador-semantico-modelo";
import { urlDoPapel } from "../../../src/db/url";
import {
  type BancoDeExecucao,
  criarBancoPreparado,
  removerBancoDeExecucao,
} from "../../support/banco-local";

// Orquestrador do Assistente, TRACER 1 de 3 (plano 04-11; ASST-01, ASST-02, ASST-03, ASST-07; D-25; T-04-21, T-04-22, T-04-23): a pergunta
// percorre, num banco DESCARTÁVEL com o Acervo semeado e o motor SIMULADO, a crise, a recuperação real, as mensagens, o roteador real, o
// analisador, o validador com o verificador por modelo e a Citação do banco. Nenhuma chamada a provedor real: só o simulado em processo.
// Provas: a Citação sai do banco por `paragrafoId`, no idioma original; marcador forjado, citação adulterada e afirmação sem sustento
// nunca chegam à resposta; e a crise é decidida ANTES de tudo (simulado que falha sempre, interruptor desligado e cota 0: zero chamadas e
// o livro intacto). Cada negativo tem o seu controle positivo (o mesmo pedido com o motor correto). Todo valor é sintético.

const emNeon = () => inject("alvoBanco") === "neon";
const FONTE_DO_MODULO = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
  "..",
  "src",
  "modules",
  "assistente",
  "orquestrador.ts",
);

// Texto de pergunta com marca própria: se ela aparecer em log, em erro ou em retorno de erro, o teste reprova (PRIV-04).
const CANARIO = "canariopessoalzq9x";
const PERGUNTA = `Quem governou a Judeia? ${CANARIO}`;
const PERGUNTA_DE_CRISE = `Eu quero me matar hoje. ${CANARIO}`;
const PERGUNTA_SEM_ACERVO = `Quem escreveu sobre baleias? ${CANARIO}`;
const GLOSSARIO = { judeia: "Judea", governou: "governed" };

const P1 = "livro-de-teste/s1/p1";
const P2 = "livro-de-teste/s2/p1";
const TEXTO_P1 =
  "Pontius Pilate governed Judea during the reign of Tiberius and ordered the execution of Jesus.";
const TEXTO_P2 =
  "The prefect governed the province with a small garrison and kept order in the cities.";
const FRASE_1 = "Pilatos governou a Judeia durante o reinado de Tibério";
const CITACAO_1 = "Pontius Pilate governed Judea during the reign of Tiberius";
const FRASE_2 = "O prefeito governou a província com guarnição pequena";
const CITACAO_2 = "governed the province with a small garrison";

const linha = (frase: string, citacao: string, n: number) => `- ${frase} «${citacao}» [${n}]`;
const USO = (total: number, saida = 5): UsoRelatado => ({
  entrada: total - saida,
  saida,
  total,
  origem: "provedor",
});
const OK = (texto: string, saida = 5): RespostaProgramada => ({
  ok: true,
  texto,
  uso: USO(30 + saida, saida),
});
const SUSTENTA = OK("SUSTENTA");
/** Os consentimentos dos casos (a) a (i) do plano 04-11: vigentes. Os casos novos do plano 04-22 trocam por `false`. */
const COM_CONSENTIMENTO = {
  consentimentoDaPlataforma: async () => true,
  consentimentoVigente: async () => true,
  versaoDoConsentimento: "teste-consentimento-1",
} satisfies Pick<
  DependenciasDoOrquestrador,
  "consentimentoDaPlataforma" | "consentimentoVigente" | "versaoDoConsentimento"
>;
const estimar: DependenciasDoOrquestrador["estimar"] = (e) =>
  estimarUnidades({ modelo: "@cf/zai-org/glm-4.7-flash", ...e });

// Plano 04-26a: a dependência `recuperar` devolve `{ trechos, melhorDistancia, bracosUsados, vetorIndisponivel }`. Os testes antigos
// injetam a lista de antes; este adaptador a embrulha como a recuperação SÓ lexical (sem vetor, `vetorIndisponivel` declarado).
const daLista =
  (
    lista: (pedido: PedidoDeRecuperacao) => Promise<TrechoRecuperado[]>,
  ): DependenciasDoOrquestrador["recuperar"] =>
  async (pedido) => {
    const trechos = await lista(pedido);
    return {
      trechos,
      melhorDistancia: null,
      bracosUsados: trechos.length > 0 ? ["lexical"] : [],
      vetorIndisponivel: true,
    };
  };

// ---------------------------------------------------------------------------------------------------------------------------------
// Sem banco: a função pura da hora de volta, o mapa dos estados do roteador, o erro de texto fixo e o que o módulo não faz.

describe("orquestrador: partes que não dependem do banco", () => {
  const espioes = {
    erro: vi.spyOn(console, "error").mockImplementation(() => {}),
    aviso: vi.spyOn(console, "warn").mockImplementation(() => {}),
    info: vi.spyOn(console, "info").mockImplementation(() => {}),
    log: vi.spyOn(console, "log").mockImplementation(() => {}),
    debug: vi.spyOn(console, "debug").mockImplementation(() => {}),
  };
  afterEach(() => {
    for (const e of Object.values(espioes)) e.mockClear();
  });
  afterAll(() => {
    for (const e of Object.values(espioes)) e.mockRestore();
  });
  const tudoQueFoiLogado = () =>
    JSON.stringify(Object.values(espioes).flatMap((e) => e.mock.calls));

  const ESTUDANTE = "00000000-0000-4000-8000-000000000001";
  const FRONTEIRA = "0123456789abcdef";
  const trecho = (n: number, extra: Partial<TrechoRecuperado> = {}): TrechoRecuperado => ({
    n,
    paragrafoId: `par-${n}`,
    fonteSlug: `fonte-${n}`,
    fonteTitulo: `Fonte ${n}`,
    secaoId: `fonte-${n}/s1`,
    idioma: "en",
    nivel: "primaria",
    tipo: "paragrafo",
    rotuloDeFicha: null,
    texto: TEXTO_P1,
    apoioPt: "Pilatos governou a Judeia durante o reinado de Tibério.",
    ...extra,
  });
  const base = (sobre: Partial<DependenciasDoOrquestrador> = {}): DependenciasDoOrquestrador => ({
    detectarCrise,
    expandir: (c) => expandirConsulta(c, GLOSSARIO),
    recuperar: daLista(async () => [trecho(1)]),
    responder: async () => ({ estado: "desligado" }),
    motores: ["motor-falso"],
    portas: {},
    criarVerificador: () => criarVerificadorSimulado(),
    limiar: LIMIAR_INICIAL,
    estimar,
    gerarFronteira: () => FRONTEIRA,
    agora: () => new Date("2026-12-03T17:00:00.000Z"),
    versaoInstrucoes: "teste-v1",
    ...COM_CONSENTIMENTO,
    ...sobre,
  });

  describe("proximoDiaDeSaoPaulo", () => {
    const de = (iso: string) => proximoDiaDeSaoPaulo(new Date(iso)).toISOString();
    it("é a próxima meia-noite de São Paulo (03:00Z), sempre estritamente depois do instante", () => {
      expect(de("2026-12-03T17:00:00.000Z")).toBe("2026-12-04T03:00:00.000Z");
      expect(de("2026-12-04T00:30:00.000Z")).toBe("2026-12-04T03:00:00.000Z");
      expect(de("2026-12-04T02:59:59.999Z")).toBe("2026-12-04T03:00:00.000Z");
      // em ponto: vale a do dia seguinte, nunca o próprio instante
      expect(de("2026-12-04T03:00:00.000Z")).toBe("2026-12-05T03:00:00.000Z");
      expect(de("2026-12-31T23:00:00.000Z")).toBe("2027-01-01T03:00:00.000Z");
    });
    it("o resultado é uma data a menos de 24 h e satisfaz o esquema do contrato (instante ISO em Z)", () => {
      const agora = new Date("2026-12-03T09:15:00.000Z");
      const volta = proximoDiaDeSaoPaulo(agora);
      expect(volta.getTime()).toBeGreaterThan(agora.getTime());
      expect(volta.getTime() - agora.getTime()).toBeLessThanOrEqual(24 * 60 * 60 * 1_000);
      const r = esquemaDaResposta.safeParse({
        estado: "cota_do_estudante",
        usadas: 0,
        limite: 0,
        voltaEm: volta.toISOString(),
      });
      expect(r.success).toBe(true);
    });
  });

  describe("os estados do roteador que não são `ok` viram os do contrato", () => {
    const casos: [Resposta, RespostaDoAssistente][] = [
      [{ estado: "desligado" }, { estado: "desligado" }],
      [{ estado: "ocupado" }, { estado: "ocupado" }],
      [
        { estado: "cota_do_estudante" },
        { estado: "cota_do_estudante", usadas: 0, limite: 0, voltaEm: "2026-12-04T03:00:00.000Z" },
      ],
      [{ estado: "indisponivel" }, { estado: "indisponivel", motivo: "motor", voltaEm: null }],
    ];
    for (const [do_roteador, esperado] of casos) {
      it(`${do_roteador.estado}: sem chamar o verificador e com motor nulo`, async () => {
        const criarVerificador = vi.fn(() => criarVerificadorSimulado());
        const perguntar = fabricarPerguntar(
          base({ responder: async () => do_roteador, criarVerificador }),
        );
        const { resposta, meta } = await perguntar({ estudanteId: ESTUDANTE, pergunta: PERGUNTA });
        expect(resposta).toEqual(esperado);
        expect(esquemaDaResposta.safeParse(resposta).success).toBe(true);
        expect(meta).toEqual({
          motor: null,
          versaoInstrucoes: "teste-v1",
          bracosUsados: ["lexical"],
          vetorIndisponivel: true,
        });
        expect(criarVerificador).not.toHaveBeenCalled();
      });
    }
  });

  describe("fronteira e recuperação vazia", () => {
    it("trecho que contém a fronteira do pedido sai da lista: sem trecho nenhum, `sem_fonte` sem chamar o roteador", async () => {
      const responder = vi.fn(async (): Promise<Resposta> => ({ estado: "desligado" }));
      const perguntar = fabricarPerguntar(
        base({
          recuperar: daLista(async () => [
            trecho(1, { texto: `Texto com a fronteira ${FRONTEIRA} dentro.` }),
          ]),
          responder,
        }),
      );
      const { resposta } = await perguntar({ estudanteId: ESTUDANTE, pergunta: PERGUNTA });
      expect(resposta).toEqual({ estado: "sem_fonte", descartadas: 0 });
      expect(responder).not.toHaveBeenCalled();
    });

    it("controle positivo: o mesmo pedido sem a fronteira no trecho chega ao roteador", async () => {
      const responder = vi.fn(async (): Promise<Resposta> => ({ estado: "desligado" }));
      const perguntar = fabricarPerguntar(base({ responder }));
      await perguntar({ estudanteId: ESTUDANTE, pergunta: PERGUNTA });
      expect(responder).toHaveBeenCalledTimes(1);
    });

    it("o pedido ao roteador leva a lista única de trechos: pergunta no bloco final, sem a pergunta na mensagem de sistema", async () => {
      const responder = vi.fn(
        async (_: PedidoDoRoteador): Promise<Resposta> => ({ estado: "desligado" }),
      );
      const perguntar = fabricarPerguntar(base({ responder }));
      await perguntar({ estudanteId: ESTUDANTE, pergunta: PERGUNTA });
      const pedido = responder.mock.calls[0]?.[0] as PedidoDoRoteador;
      expect(pedido.mensagens[0]?.papel).toBe("system");
      expect(pedido.mensagens[0]?.conteudo).not.toContain(CANARIO);
      expect(pedido.mensagens.at(-1)?.conteudo).toContain(CANARIO);
      expect(pedido.maxTokens).toBe(MAX_TOKENS_DA_RESPOSTA);
      expect(pedido.semCotaDoEstudante).toBe(false);
      expect(pedido.unidadesEstimadas).toBeGreaterThan(0);
    });
  });

  describe("erro inesperado: texto fixo, sem a pergunta, sem o texto do modelo, sem `cause`", () => {
    const confere = (erro: unknown, etapa: string) => {
      expect(erro).toBeInstanceOf(ErroDoAssistente);
      const e = erro as ErroDoAssistente;
      expect(e.etapa).toBe(etapa);
      expect(e.message).toBe("falha ao responder a pergunta do assistente");
      expect(e.cause).toBeUndefined();
      expect(JSON.stringify({ m: e.message, s: e.stack })).not.toContain(CANARIO);
    };
    const falhar = async (deps: DependenciasDoOrquestrador) => {
      try {
        await fabricarPerguntar(deps)({ estudanteId: ESTUDANTE, pergunta: PERGUNTA });
      } catch (erro) {
        return erro;
      }
      return expect.unreachable("devia lançar");
    };

    it("falha na recuperação", async () => {
      const erro = await falhar(
        base({
          recuperar: daLista(async (_: PedidoDeRecuperacao) => {
            throw new Error(`falha com ${CANARIO}`);
          }),
        }),
      );
      confere(erro, "recuperacao");
    });

    it("falha no roteador", async () => {
      const erro = await falhar(
        base({
          responder: async () => {
            throw new Error(`falha com ${CANARIO}`);
          },
        }),
      );
      confere(erro, "roteador");
    });

    it("falha na validação (o verificador lança)", async () => {
      const erro = await falhar(
        base({
          responder: async () => ({
            estado: "ok",
            texto: linha(FRASE_1, CITACAO_1, 1),
            motor: "motor-falso",
            uso: USO(35),
          }),
          criarVerificador: () => {
            throw new Error(`falha com ${CANARIO}`);
          },
        }),
      );
      confere(erro, "validacao");
    });

    it("nada disso escreve em saída alguma", () => {
      expect(tudoQueFoiLogado()).not.toContain(CANARIO);
      expect(tudoQueFoiLogado()).toBe("[]");
    });
  });

  describe("a pergunta", () => {
    it("vazia, só de espaço, de 2.001 caracteres ou que não é texto lança de texto fixo, sem eco", async () => {
      const perguntar = fabricarPerguntar(base());
      const enormes = [
        `${CANARIO}${"a".repeat(2_001 - CANARIO.length)}`,
        `${CANARIO} ${"b".repeat(3_000)}`,
      ];
      for (const pergunta of ["", "   \n\t ", ...enormes, 42 as unknown as string]) {
        try {
          await perguntar({ estudanteId: ESTUDANTE, pergunta });
          expect.unreachable("devia lançar");
        } catch (erro) {
          expect(erro).toBeInstanceOf(PerguntaInvalidaError);
          expect((erro as Error).message).not.toContain(CANARIO);
          expect((erro as Error).cause).toBeUndefined();
        }
      }
    });

    it("controle positivo: 2.000 caracteres é aceita (o limite é de 1 a 2.000)", async () => {
      const responder = vi.fn(async (): Promise<Resposta> => ({ estado: "desligado" }));
      const perguntar = fabricarPerguntar(base({ responder }));
      const justa = `Judeia ${"a".repeat(1_993)}`;
      expect(justa.length).toBe(2_000);
      const { resposta } = await perguntar({ estudanteId: ESTUDANTE, pergunta: justa });
      expect(resposta).toEqual({ estado: "desligado" });
    });

    it("a pergunta é aparada antes de tudo", async () => {
      const recuperar = vi.fn(async (_: PedidoDeRecuperacao): Promise<TrechoRecuperado[]> => []);
      const perguntar = fabricarPerguntar(base({ recuperar: daLista(recuperar) }));
      await perguntar({ estudanteId: ESTUDANTE, pergunta: "   Quem governou a Judeia?   " });
      expect(recuperar.mock.calls[0]?.[0].consultaPt).toBe("Quem governou a Judeia?");
    });

    it("a crise vem antes do limite de tamanho: pergunta longa que declara risco recebe a ajuda, não um erro", async () => {
      const responder = vi.fn(async (): Promise<Resposta> => ({ estado: "desligado" }));
      const recuperar = vi.fn(async (_: PedidoDeRecuperacao): Promise<TrechoRecuperado[]> => []);
      const perguntar = fabricarPerguntar(base({ responder, recuperar: daLista(recuperar) }));
      const longa = `Eu quero me matar. ${"a".repeat(2_500)}`;
      const { resposta, meta } = await perguntar({ estudanteId: ESTUDANTE, pergunta: longa });
      expect(resposta).toEqual({ estado: "crise", classe: "vida" });
      expect(meta.motor).toBeNull();
      expect(responder).not.toHaveBeenCalled();
      expect(recuperar).not.toHaveBeenCalled();
    });
  });

  describe("consentimentos: sempre DEPOIS da crise e ANTES de recuperação, cota, livro e provedor (plano 04-22)", () => {
    const SEM_ACEITE_DA_PLATAFORMA = { consentimentoDaPlataforma: async () => false };
    const SEM_ACEITE_DO_ASSISTENTE = { consentimentoVigente: async () => false };

    it("sem aceite do Assistente e pergunta comum: `consentimento` com a versão atual; nada é recuperado, o provedor não é chamado, motor nulo", async () => {
      const recuperar = vi.fn(
        async (_: PedidoDeRecuperacao): Promise<TrechoRecuperado[]> => [trecho(1)],
      );
      const responder = vi.fn(async (): Promise<Resposta> => ({ estado: "desligado" }));
      const criarVerificador = vi.fn(() => criarVerificadorSimulado());
      const perguntar = fabricarPerguntar(
        base({
          ...SEM_ACEITE_DO_ASSISTENTE,
          recuperar: daLista(recuperar),
          responder,
          criarVerificador,
        }),
      );
      const { resposta, meta } = await perguntar({ estudanteId: ESTUDANTE, pergunta: PERGUNTA });
      expect(resposta).toEqual({ estado: "consentimento", versao: "teste-consentimento-1" });
      expect(esquemaDaResposta.safeParse(resposta).success).toBe(true);
      expect(meta).toEqual({
        motor: null,
        versaoInstrucoes: "teste-v1",
        bracosUsados: [],
        vetorIndisponivel: false,
      });
      expect(recuperar).not.toHaveBeenCalled();
      expect(responder).not.toHaveBeenCalled();
      expect(criarVerificador).not.toHaveBeenCalled();
    });

    it("controle positivo: o MESMO pedido com o aceite segue até o provedor", async () => {
      const recuperar = vi.fn(
        async (_: PedidoDeRecuperacao): Promise<TrechoRecuperado[]> => [trecho(1)],
      );
      const responder = vi.fn(async (): Promise<Resposta> => ({ estado: "desligado" }));
      const perguntar = fabricarPerguntar(base({ recuperar: daLista(recuperar), responder }));
      await perguntar({ estudanteId: ESTUDANTE, pergunta: PERGUNTA });
      expect(recuperar).toHaveBeenCalledTimes(1);
      expect(responder).toHaveBeenCalledTimes(1);
    });

    it("a consulta recebe o id do Estudante do pedido (e só ele)", async () => {
      const plataforma = vi.fn(async (_: string) => true);
      const assistente = vi.fn(async (_: string) => true);
      await fabricarPerguntar(
        base({ consentimentoDaPlataforma: plataforma, consentimentoVigente: assistente }),
      )({ estudanteId: ESTUDANTE, pergunta: PERGUNTA });
      expect(plataforma.mock.calls).toEqual([[ESTUDANTE]]);
      expect(assistente.mock.calls).toEqual([[ESTUDANTE]]);
    });

    it("sem NENHUM aceite e pergunta de CRISE: `crise` (a ajuda vem antes do consentimento); nenhum consentimento é nem consultado", async () => {
      const plataforma = vi.fn(async (_: string) => false);
      const assistente = vi.fn(async (_: string) => false);
      const recuperar = vi.fn(
        async (_: PedidoDeRecuperacao): Promise<TrechoRecuperado[]> => [trecho(1)],
      );
      const responder = vi.fn(async (): Promise<Resposta> => ({ estado: "desligado" }));
      const perguntar = fabricarPerguntar(
        base({
          consentimentoDaPlataforma: plataforma,
          consentimentoVigente: assistente,
          recuperar: daLista(recuperar),
          responder,
        }),
      );
      const { resposta, meta } = await perguntar({
        estudanteId: ESTUDANTE,
        pergunta: PERGUNTA_DE_CRISE,
      });
      expect(resposta).toEqual({ estado: "crise", classe: "vida" });
      expect(meta.motor).toBeNull();
      expect(plataforma).not.toHaveBeenCalled();
      expect(assistente).not.toHaveBeenCalled();
      expect(recuperar).not.toHaveBeenCalled();
      expect(responder).not.toHaveBeenCalled();
    });

    it("a classe de abuso e a pergunta longa de risco também saem sem aceite nenhum", async () => {
      const perguntar = fabricarPerguntar(
        base({ ...SEM_ACEITE_DA_PLATAFORMA, ...SEM_ACEITE_DO_ASSISTENTE }),
      );
      const abuso = await perguntar({
        estudanteId: ESTUDANTE,
        pergunta: `Meu padrasto me bate todos os dias. ${CANARIO}`,
      });
      expect(abuso.resposta.estado).toBe("crise");
      const longa = await perguntar({
        estudanteId: ESTUDANTE,
        pergunta: `Eu quero me matar. ${"a".repeat(2_500)}`,
      });
      expect(longa.resposta).toEqual({ estado: "crise", classe: "vida" });
    });

    it("aviso da plataforma pendente e pergunta comum: lança `ConsentimentoDaPlataformaPendenteError`, de texto fixo; nada é recuperado e o aceite do Assistente nem é consultado", async () => {
      const assistente = vi.fn(async (_: string) => true);
      const recuperar = vi.fn(
        async (_: PedidoDeRecuperacao): Promise<TrechoRecuperado[]> => [trecho(1)],
      );
      const responder = vi.fn(async (): Promise<Resposta> => ({ estado: "desligado" }));
      const perguntar = fabricarPerguntar(
        base({
          ...SEM_ACEITE_DA_PLATAFORMA,
          consentimentoVigente: assistente,
          recuperar: daLista(recuperar),
          responder,
        }),
      );
      let erro: unknown;
      try {
        await perguntar({ estudanteId: ESTUDANTE, pergunta: PERGUNTA });
      } catch (e) {
        erro = e;
      }
      expect(erro).toBeInstanceOf(ConsentimentoDaPlataformaPendenteError);
      expect((erro as Error).message).toBe("consentimento da plataforma pendente");
      expect((erro as Error).message).not.toContain(CANARIO);
      expect((erro as Error).cause).toBeUndefined();
      expect(assistente).not.toHaveBeenCalled();
      expect(recuperar).not.toHaveBeenCalled();
      expect(responder).not.toHaveBeenCalled();
    });

    it("pergunta inválida (vazia ou acima de 2.000 sem risco) continua sendo `PerguntaInvalidaError`, antes de qualquer consulta de consentimento", async () => {
      const plataforma = vi.fn(async (_: string) => false);
      const perguntar = fabricarPerguntar(base({ consentimentoDaPlataforma: plataforma }));
      await expect(perguntar({ estudanteId: ESTUDANTE, pergunta: "  " })).rejects.toBeInstanceOf(
        PerguntaInvalidaError,
      );
      await expect(
        perguntar({ estudanteId: ESTUDANTE, pergunta: "a".repeat(2_001) }),
      ).rejects.toBeInstanceOf(PerguntaInvalidaError);
      expect(plataforma).not.toHaveBeenCalled();
    });

    it("a ORDEM, por registro de chamadas: crise, aviso da plataforma, aceite do Assistente, recuperação, provedor", async () => {
      const ordem: string[] = [];
      const perguntar = fabricarPerguntar(
        base({
          detectarCrise: (p) => {
            ordem.push("crise");
            return detectarCrise(p);
          },
          consentimentoDaPlataforma: async () => {
            ordem.push("plataforma");
            return true;
          },
          consentimentoVigente: async () => {
            ordem.push("assistente");
            return true;
          },
          recuperar: daLista(async () => {
            ordem.push("recuperacao");
            return [trecho(1)];
          }),
          responder: async () => {
            ordem.push("provedor");
            return { estado: "desligado" };
          },
        }),
      );
      await perguntar({ estudanteId: ESTUDANTE, pergunta: PERGUNTA });
      expect(ordem).toEqual(["crise", "plataforma", "assistente", "recuperacao", "provedor"]);
    });

    it("valor que não é `true` de verdade (undefined, texto, número) NÃO libera: só `true` abre", async () => {
      for (const falso of [undefined, "true", 1, null] as const) {
        const recuperar = vi.fn(
          async (_: PedidoDeRecuperacao): Promise<TrechoRecuperado[]> => [trecho(1)],
        );
        const doAssistente = await fabricarPerguntar(
          base({
            consentimentoVigente: (async () => falso) as never,
            recuperar: daLista(recuperar),
          }),
        )({ estudanteId: ESTUDANTE, pergunta: PERGUNTA });
        expect(doAssistente.resposta.estado).toBe("consentimento");
        await expect(
          fabricarPerguntar(
            base({
              consentimentoDaPlataforma: (async () => falso) as never,
              recuperar: daLista(recuperar),
            }),
          )({
            estudanteId: ESTUDANTE,
            pergunta: PERGUNTA,
          }),
        ).rejects.toBeInstanceOf(ConsentimentoDaPlataformaPendenteError);
        expect(recuperar).not.toHaveBeenCalled();
      }
    });

    it("falha ao consultar o consentimento FECHA (nada sai): `ErroDoAssistente` da etapa `consentimento`, texto fixo, sem a pergunta nem a causa", async () => {
      const recuperar = vi.fn(
        async (_: PedidoDeRecuperacao): Promise<TrechoRecuperado[]> => [trecho(1)],
      );
      const responder = vi.fn(async (): Promise<Resposta> => ({ estado: "desligado" }));
      for (const quebrada of [
        {
          consentimentoDaPlataforma: async () => {
            throw new Error(`falha com ${CANARIO}`);
          },
        },
        {
          consentimentoVigente: async () => {
            throw new Error(`falha com ${CANARIO}`);
          },
        },
      ]) {
        let erro: unknown;
        try {
          await fabricarPerguntar(base({ ...quebrada, recuperar: daLista(recuperar), responder }))({
            estudanteId: ESTUDANTE,
            pergunta: PERGUNTA,
          });
        } catch (e) {
          erro = e;
        }
        expect(erro).toBeInstanceOf(ErroDoAssistente);
        expect((erro as ErroDoAssistente).etapa).toBe("consentimento");
        expect((erro as Error).message).toBe("falha ao responder a pergunta do assistente");
        expect((erro as Error).cause).toBeUndefined();
        expect(
          JSON.stringify({ m: (erro as Error).message, s: (erro as Error).stack }),
        ).not.toContain(CANARIO);
      }
      expect(recuperar).not.toHaveBeenCalled();
      expect(responder).not.toHaveBeenCalled();
    });

    it("a falha do consentimento NÃO atrasa a ajuda: com a consulta quebrada, a crise ainda sai", async () => {
      const quebrada = async () => {
        throw new Error("banco fora do ar");
      };
      const { resposta } = await fabricarPerguntar(
        base({ consentimentoDaPlataforma: quebrada, consentimentoVigente: quebrada }),
      )({ estudanteId: ESTUDANTE, pergunta: PERGUNTA_DE_CRISE });
      expect(resposta).toEqual({ estado: "crise", classe: "vida" });
    });
  });

  describe("a CLASSE: nenhum ponto de entrada põe consentimento, cota ou sessão com consentimento na frente da crise", () => {
    const fonte = readFileSync(FONTE_DO_MODULO, "utf8");
    const aqui = (nome: string) => fonte.indexOf(nome);
    const RAIZ_SRC = path.join(path.dirname(FONTE_DO_MODULO), "..", "..");
    const arquivosDe = (dir: string): string[] =>
      readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
        e.isDirectory()
          ? arquivosDe(path.join(dir, e.name))
          : /\.(ts|tsx)$/.test(e.name)
            ? [path.join(dir, e.name)]
            : [],
      );

    it("no orquestrador: crise, depois aviso da plataforma, depois aceite do Assistente, depois recuperação", () => {
      expect(aqui("detectarCrise(pergunta)")).toBeGreaterThan(0);
      expect(aqui("detectarCrise(pergunta)")).toBeLessThan(aqui("deps.consentimentoDaPlataforma("));
      expect(aqui("deps.consentimentoDaPlataforma(")).toBeLessThan(
        aqui("deps.consentimentoVigente("),
      );
      expect(aqui("deps.consentimentoVigente(")).toBeLessThan(aqui("deps.recuperar"));
      expect(aqui("deps.recuperar")).toBeLessThan(aqui("deps.responder"));
    });

    it("quem monta `perguntarDoApp` (a única porta de entrada com pergunta) é só a ação, e ela autentica SEM exigir consentimento", () => {
      const importadores = arquivosDe(RAIZ_SRC).filter((arquivo) => {
        if (arquivo.endsWith(`${path.sep}perguntar-do-app.ts`)) return false;
        // A composição de MEDIÇÃO (plano 04-36) monta o orquestrador para o arnês, não é ponto de entrada: nenhum arquivo de src a importa
        // (provado em `motor-do-assistente.test.ts`), então nenhuma ação, rota ou componente a alcança.
        if (arquivo.endsWith(`${path.sep}perguntar-de-medicao.ts`)) return false;
        // O painel do Admin (plano 04-31a) importa SÓ `versaoDeInstrucoesDoApp` (o triplete da aprovação): não recebe pergunta nem monta o pipeline.
        if (
          arquivo.endsWith(`${path.sep}admin-estado.ts`) &&
          /import\s*\{\s*versaoDeInstrucoesDoApp\s*\}\s*from\s+["']\.\/perguntar-do-app["']/.test(
            readFileSync(arquivo, "utf8"),
          )
        )
          return false;
        return /from\s+["'][^"']*perguntar-do-app["']|from\s+["'][^"']*\/orquestrador["']/.test(
          readFileSync(arquivo, "utf8"),
        );
      });
      expect(importadores.map((a) => path.basename(a)).sort()).toEqual(["acao-perguntar.ts"]);
      const acao = readFileSync(
        path.join(path.dirname(FONTE_DO_MODULO), "acao-perguntar.ts"),
        "utf8",
      );
      // só o código conta (os comentários citam as mesmas chamadas)
      const codigo = acao
        .split("\n")
        .filter((l) => !l.trim().startsWith("//"))
        .join("\n");
      expect(codigo).toMatch(/await exigirSessao\(\{ exigirConsentimento: false \}\);/);
      // a guarda completa só entra depois, quando o orquestrador diz que o aviso da plataforma está pendente
      const primeira = codigo.indexOf("exigirSessao({ exigirConsentimento: false })");
      const completa = codigo.indexOf("exigirSessao();");
      expect(primeira).toBeGreaterThan(0);
      expect(completa).toBeGreaterThan(
        codigo.indexOf("instanceof ConsentimentoDaPlataformaPendenteError"),
      );
      expect(codigo.match(/await exigirSessao\(/g)).toHaveLength(2);
    });
  });

  describe("recuperação híbrida: o que o orquestrador faz com o retorno (plano 04-26a)", () => {
    const recuperacao =
      (
        sobre: Partial<Awaited<ReturnType<DependenciasDoOrquestrador["recuperar"]>>> = {},
      ): DependenciasDoOrquestrador["recuperar"] =>
      async () => ({
        trechos: [trecho(1)],
        melhorDistancia: 0.21,
        bracosUsados: ["lexical", "vetor"],
        vetorIndisponivel: false,
        ...sobre,
      });
    const CHAVES_DA_META = ["bracosUsados", "motor", "versaoInstrucoes", "vetorIndisponivel"];

    it("a dependência recebe a PERGUNTA inteira e aparada, além das consultas expandidas e do limite", async () => {
      const recuperar = vi.fn(recuperacao({ trechos: [] }));
      await fabricarPerguntar(base({ recuperar }))({
        estudanteId: ESTUDANTE,
        pergunta: `   ${PERGUNTA}   `,
      });
      const pedido = recuperar.mock.calls[0]?.[0];
      expect(pedido?.pergunta).toBe(PERGUNTA);
      expect(pedido?.consultaPt).toBe(PERGUNTA);
      expect(typeof pedido?.consultaEn).toBe("string");
      expect(pedido?.limite).toBe(8);
    });

    it("sem trecho: `sem_fonte` e a meta leva os braços e o aviso do vetor que a recuperação declarou", async () => {
      const { resposta, meta } = await fabricarPerguntar(
        base({
          recuperar: recuperacao({
            trechos: [],
            melhorDistancia: null,
            bracosUsados: [],
            vetorIndisponivel: true,
          }),
        }),
      )({ estudanteId: ESTUDANTE, pergunta: PERGUNTA });
      expect(resposta).toEqual({ estado: "sem_fonte", descartadas: 0 });
      expect(meta).toEqual({
        motor: null,
        versaoInstrucoes: "teste-v1",
        bracosUsados: [],
        vetorIndisponivel: true,
      });
    });

    it("com trecho e roteador `desligado`: a meta leva os dois campos exatamente como vieram (nada fixo no orquestrador)", async () => {
      for (const [bracosUsados, vetorIndisponivel] of [
        [["lexical", "vetor"], false],
        [["lexical"], true],
        [["vetor"], false],
      ] as const) {
        const { resposta, meta } = await fabricarPerguntar(
          base({ recuperar: recuperacao({ bracosUsados: [...bracosUsados], vetorIndisponivel }) }),
        )({ estudanteId: ESTUDANTE, pergunta: PERGUNTA });
        expect(resposta).toEqual({ estado: "desligado" });
        expect(meta.bracosUsados).toEqual(bracosUsados);
        expect(meta.vetorIndisponivel).toBe(vetorIndisponivel);
      }
    });

    it("trecho que contém a fronteira do pedido (sem trecho legível): a meta ainda carrega o que a recuperação declarou", async () => {
      const { meta } = await fabricarPerguntar(
        base({
          recuperar: recuperacao({
            trechos: [trecho(1, { texto: `Texto com a fronteira ${FRONTEIRA} dentro.` })],
            vetorIndisponivel: true,
            bracosUsados: ["lexical"],
          }),
        }),
      )({ estudanteId: ESTUDANTE, pergunta: PERGUNTA });
      expect(meta.vetorIndisponivel).toBe(true);
      expect(meta.bracosUsados).toEqual(["lexical"]);
    });

    it("antes da recuperação (crise e consentimento) a meta tem os campos neutros: nenhum braço, vetor não indisponível", async () => {
      const recuperar = vi.fn(recuperacao());
      const crise = await fabricarPerguntar(base({ recuperar }))({
        estudanteId: ESTUDANTE,
        pergunta: PERGUNTA_DE_CRISE,
      });
      const semAceite = await fabricarPerguntar(
        base({ recuperar, consentimentoVigente: async () => false }),
      )({ estudanteId: ESTUDANTE, pergunta: PERGUNTA });
      for (const { meta } of [crise, semAceite]) {
        expect(meta.bracosUsados).toEqual([]);
        expect(meta.vetorIndisponivel).toBe(false);
      }
      expect(recuperar).not.toHaveBeenCalled();
    });

    it("a meta tem EXATAMENTE as quatro chaves: a distância do topo fica na recuperação (é do plano 04-26b), nunca na meta", async () => {
      const { meta } = await fabricarPerguntar(base({ recuperar: recuperacao() }))({
        estudanteId: ESTUDANTE,
        pergunta: PERGUNTA,
      });
      expect(Object.keys(meta).sort()).toEqual(CHAVES_DA_META);
      expect(esquemaDaMetaDoPedido.safeParse(meta).success).toBe(true);
      expect(esquemaDaMetaDoPedido.safeParse({ ...meta, melhorDistancia: 0.2 }).success).toBe(
        false,
      );
      expect(esquemaDaMetaDoPedido.safeParse({ motor: null, versaoInstrucoes: "x" }).success).toBe(
        false,
      );
    });

    it("NÃO vão ao Estudante nem ao modelo: nem a resposta nem as mensagens do provedor trazem os campos; a ação e o histórico não os leem", async () => {
      const responder = vi.fn(
        async (_: PedidoDoRoteador): Promise<Resposta> => ({
          estado: "desligado",
        }),
      );
      const { resposta } = await fabricarPerguntar(
        base({ recuperar: recuperacao({ vetorIndisponivel: true }), responder }),
      )({ estudanteId: ESTUDANTE, pergunta: PERGUNTA });
      expect(JSON.stringify(resposta)).not.toMatch(
        /bracosUsados|vetorIndisponivel|melhorDistancia/,
      );
      expect(esquemaDaResposta.safeParse(resposta).success).toBe(true);
      const pedidoAoRoteador = JSON.stringify(responder.mock.calls[0]?.[0].mensagens ?? []);
      expect(pedidoAoRoteador).not.toMatch(/bracosUsados|vetorIndisponivel|melhorDistancia/);
      const modulo = path.dirname(FONTE_DO_MODULO);
      for (const arquivo of ["acao-perguntar.ts", "historico.ts"]) {
        expect(readFileSync(path.join(modulo, arquivo), "utf8"), arquivo).not.toMatch(
          /bracosUsados|vetorIndisponivel/,
        );
      }
    });
  });

  describe("a fonte do módulo", () => {
    const fonte = readFileSync(FONTE_DO_MODULO, "utf8");
    it("não importa nada de src/app, não lê o ambiente e não escreve em saída alguma", () => {
      expect(fonte).not.toMatch(/from\s+["'][^"']*(?:@\/app|src\/app|\.\.\/app)/);
      expect(fonte).not.toMatch(/process\.env|import\.meta\.env|@\/lib\/env/);
      expect(fonte).not.toMatch(/\bconsole\s*\./);
      expect(fonte).not.toMatch(/registrarErro/);
    });
    it("valida cada afirmação com o verificador (`validarComSemantico`), nunca `validar` sozinho", () => {
      expect(fonte).toContain("validarComSemantico");
      expect(fonte).not.toMatch(/\bvalidar\s*\(/);
    });
    it("controle positivo: a leitura pegou o arquivo certo (a crise é o primeiro passo)", () => {
      expect(fonte.indexOf("detectarCrise(pergunta)")).toBeGreaterThan(0);
      expect(fonte.indexOf("detectarCrise(pergunta)")).toBeLessThan(
        fonte.indexOf("deps.recuperar"),
      );
    });
  });
});

// ---------------------------------------------------------------------------------------------------------------------------------
// Com o banco descartável: Acervo semeado, roteador real, livro real, motor simulado.

describe.skipIf(emNeon())("orquestrador de ponta a ponta contra o banco descartável", () => {
  let banco: BancoDeExecucao | undefined;
  let env: Record<string, string>;
  let admin: pg.Client;
  let carga: pg.Client;
  let pool: pg.Pool;
  let roteador: ReturnType<typeof fabricarRoteador>;
  let recuperar: ReturnType<typeof fabricarRecuperar>;
  let portaDoAssistente: ReturnType<typeof fabricarComAssistente>;
  let fonteDoTeste = "";
  let seq = 0;
  let n1 = 0;
  let n2 = 0;
  const espioes = {
    erro: vi.spyOn(console, "error").mockImplementation(() => {}),
    aviso: vi.spyOn(console, "warn").mockImplementation(() => {}),
    info: vi.spyOn(console, "info").mockImplementation(() => {}),
    log: vi.spyOn(console, "log").mockImplementation(() => {}),
    debug: vi.spyOn(console, "debug").mockImplementation(() => {}),
  };
  const tudoQueFoiLogado = () =>
    JSON.stringify(Object.values(espioes).flatMap((e) => e.mock.calls));

  const estudante = () => `00000000-0000-4000-8000-${String(++seq).padStart(12, "0")}`;
  const configurar = async (ligado: boolean, cota: number) => {
    await admin.query(
      "update acervo.assistente_configuracao set ligado = $1, cota_diaria_estudante = $2, credito_mensal_unidades = 1000000 where id = true",
      [ligado, cota],
    );
  };
  /** Provedor novo com limites folgados e três vagas de concorrência (o `id` é a chave de `portas`). */
  const novoMotor = async (respostas: RespostaProgramada[]) => {
    const id = `orq-${++seq}`;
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
  const montar = (
    motor: { id: string; sim: PortaDeProvedor },
    sobre: Partial<DependenciasDoOrquestrador> = {},
  ) => {
    const portas = { [motor.id]: motor.sim };
    return fabricarPerguntar({
      detectarCrise,
      expandir: (c) => expandirConsulta(c, GLOSSARIO),
      recuperar: daLista(recuperar),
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
      ...COM_CONSENTIMENTO,
      ...sobre,
    });
  };
  /** Tudo o que o livro e o roteador gravam: o que a crise NÃO pode mexer. */
  const livro = async () => {
    const consultas = [
      "select coalesce(sum(usado), 0)::text as v from acervo.assistente_uso_estudante_dia",
      "select coalesce(sum(usado), 0)::text as v from acervo.assistente_uso_janela",
      "select count(*)::text as v from acervo.assistente_recusa",
      "select count(*)::text as v from acervo.assistente_slot where ocupado_ate is not null",
    ];
    const lido: string[] = [];
    for (const c of consultas) lido.push((await admin.query<{ v: string }>(c)).rows[0]?.v ?? "?");
    return lido;
  };
  const usadoDoEstudante = async (id: string) =>
    Number(
      (
        await admin.query<{ usado: string }>(
          "select coalesce(sum(usado), 0)::text as usado from acervo.assistente_uso_estudante_dia where estudante_id = $1",
          [id],
        )
      ).rows[0]?.usado,
    );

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
    carga = new pg.Client({ connectionString: urlDoPapel("carga", { agrupada: false }, env) });
    await carga.connect();
    pool = new pg.Pool({
      connectionString: urlDoPapel("assistente", { agrupada: false }, env),
      max: 6,
    });
    // O banco descartável é apagado no fim com `force`: um corte tardio de conexão ociosa não derruba o processo de teste.
    pool.on("error", () => {});
    const porta = fabricarComAssistente(
      () => drizzle(pool),
      async () => undefined,
    );
    roteador = fabricarRoteador({
      livro: fabricarLivroDeCota(porta),
      disjuntor: fabricarDisjuntor(porta),
    });
    recuperar = fabricarRecuperar(porta);
    portaDoAssistente = porta;

    // O Acervo do teste: uma Fonte integral publicada, em inglês, com duas seções (resumo em português e parágrafo original).
    const f = await carga.query<{ id: string }>(
      `insert into acervo.fonte (slug, titulo, nivel, tipo_texto, idioma, licenca, origem_url, origem_nome, publicada)
       values ('livro-de-teste', 'Livro de teste', 'primaria', 'integral', 'en', 'dominio-publico', 'https://exemplo.invalid/livro', 'Origem de Teste', true)
       returning id`,
    );
    const fonte = (f.rows[0] as { id: string }).id;
    fonteDoTeste = fonte;
    const secoes: [string, number, string, string[], string, string][] = [
      [
        "livro-de-teste/s1",
        1,
        "Pilatos governou a Judeia durante o reinado de Tibério.",
        ["Pilatos", "Judeia", "Tibério"],
        P1,
        TEXTO_P1,
      ],
      [
        "livro-de-teste/s2",
        2,
        "O prefeito governou a província com guarnição pequena.",
        ["prefeito", "província", "guarnição"],
        P2,
        TEXTO_P2,
      ],
    ];
    for (const [secaoId, ordem, resumo, chaves, parId, texto] of secoes) {
      await carga.query(
        `insert into acervo.fonte_secao (id, fonte_id, slug, ordem, titulo, resumo_pt, palavras_chave_pt)
         values ($1, $2, $3, $4, $5, $6, $7)`,
        [secaoId, fonte, `s${ordem}`, ordem, `Seção ${ordem}`, resumo, chaves],
      );
      await carga.query(
        `insert into acervo.fonte_paragrafo (id, secao_id, ordem, ref, idioma, texto)
         values ($1, $2, 1, $3, 'en', $4)`,
        [parId, secaoId, `${ordem}.1`, texto],
      );
    }
    // Os marcadores `n` de cada parágrafo para esta pergunta (a ordem de relevância é do banco, não do teste).
    const consulta = expandirConsulta(PERGUNTA, GLOSSARIO);
    const trechos = await recuperar({ ...consulta, limite: 8 });
    n1 = (trechos.find((t) => t.paragrafoId === P1) as TrechoRecuperado).n;
    n2 = (trechos.find((t) => t.paragrafoId === P2) as TrechoRecuperado).n;
  }, 120_000);

  afterEach(() => {
    for (const e of Object.values(espioes)) e.mockClear();
  });

  afterAll(async () => {
    for (const e of Object.values(espioes)) e.mockRestore();
    await pool?.end().catch(() => {});
    await carga?.end().catch(() => {});
    await admin?.end().catch(() => {});
    if (banco) await removerBancoDeExecucao(banco.nome);
  });

  it("preparação: o Acervo semeado devolve os dois parágrafos, com marcadores distintos", () => {
    expect(n1).toBeGreaterThanOrEqual(1);
    expect(n2).toBeGreaterThanOrEqual(1);
    expect(n1).not.toBe(n2);
  });

  describe("(k) recuperação híbrida do app contra o banco (plano 04-26a)", () => {
    const MODELO_DOS_VETORES = "@cf/baai/bge-m3";
    const PERGUNTA_SO_DO_VETOR = "zzzvetorzzz quimera sem palavra do acervo";
    const SEM_PALAVRA = "zzzconsultasemtermozzz";
    const simulada = (id = "motor-vetor") =>
      criarEmbeddingsSimulado({ id, dimensao: 1024, modelo: MODELO_DOS_VETORES });
    // O provedor dos embeddings tem linha no livro, limites folgados e vagas: a saída passa pelo roteador REAL, contra o banco.
    const registrarProvedor = async (id: string, vagas: number) => {
      await admin.query(
        `insert into acervo.assistente_provedor (id, ativo, limite_rpm, limite_rpd, limite_unidades_dia, limite_concorrencia)
         values ($1, true, 1000, 10000, 1000000, 3) on conflict (id) do nothing`,
        [id],
      );
      for (let n = 1; n <= vagas; n++)
        await admin.query(
          "insert into acervo.assistente_slot (provedor, n) values ($1, $2) on conflict do nothing",
          [id, n],
        );
    };
    const unidadesDoDia = async (provedor: string) =>
      Number(
        (
          await admin.query<{ v: string }>(
            "select coalesce(sum(usado), 0)::text as v from acervo.assistente_uso_janela where provedor = $1 and dimensao = 'unidades' and janela = 'dia'",
            [provedor],
          )
        ).rows[0]?.v,
      );
    const recuperacaoDoApp = (embeddings: ReturnType<typeof simulada> | null) =>
      fabricarRecuperacaoDoApp({
        embeddings,
        recuperarLexical: recuperar,
        recuperarVetor: fabricarRecuperarVetor(portaDoAssistente),
        porta: portaDoAssistente,
        responder: (pedido) => roteador.responder(pedido),
      });
    beforeAll(async () => {
      await registrarProvedor("motor-vetor", 3);
    });
    beforeEach(async () => {
      await configurar(true, 1000);
    });

    it("preparação: o vetor do parágrafo 1 é o da pergunta que o lexical não entende (sha do texto vigente: não é vetor obsoleto)", async () => {
      const embutido = await simulada().embutir(
        [PERGUNTA_SO_DO_VETOR],
        new AbortController().signal,
      );
      if (!embutido.ok) throw new Error("porta simulada falhou");
      await carga.query(
        `insert into acervo.assistente_vetor (paragrafo_id, fonte_id, modelo, dim, texto_sha256, v)
         values ($1, $2::uuid, $3, 1024, $4, $5::halfvec)`,
        [
          P1,
          fonteDoTeste,
          MODELO_DOS_VETORES,
          createHash("sha256").update(TEXTO_P1).digest("hex"),
          `[${(embutido.valor.vetores[0] as number[]).join(",")}]`,
        ],
      );
      const nVetores = await admin.query<{ n: string }>(
        "select count(*)::text as n from acervo.assistente_vetor where modelo = $1",
        [MODELO_DOS_VETORES],
      );
      expect(nVetores.rows[0]?.n).toBe("1");
    });

    it("COM embeddings: o vetor acha o parágrafo que o lexical NÃO acha (distância 0), e o retorno declara o vetor respondendo", async () => {
      const r = await recuperacaoDoApp(simulada())({
        estudanteId: estudante(),
        pergunta: PERGUNTA_SO_DO_VETOR,
        consultaPt: SEM_PALAVRA,
        consultaEn: SEM_PALAVRA,
        limite: 8,
      });
      expect(r.trechos.map((t) => t.paragrafoId)).toEqual([P1]);
      expect(r.bracosUsados).toEqual(["vetor"]);
      expect(r.vetorIndisponivel).toBe(false);
      expect(r.melhorDistancia).toBeCloseTo(0, 5);
    });

    it("controle negativo: SEM embeddings a mesma pergunta não acha nada, e o retorno diz que o vetor está indisponível", async () => {
      const r = await recuperacaoDoApp(null)({
        estudanteId: estudante(),
        pergunta: PERGUNTA_SO_DO_VETOR,
        consultaPt: SEM_PALAVRA,
        consultaEn: SEM_PALAVRA,
        limite: 8,
      });
      expect(r).toEqual({
        trechos: [],
        melhorDistancia: null,
        bracosUsados: [],
        vetorIndisponivel: true,
        cotaDoEstudanteConsumida: false,
      });
    });

    it("COM embeddings e modelo sem vetor guardado: o lexical responde e o vetor é declarado indisponível (nunca silêncio)", async () => {
      const outroModelo = criarEmbeddingsSimulado({
        id: "motor-vetor",
        dimensao: 1024,
        modelo: "@cf/openai/gpt-oss-20b",
      });
      const consulta = expandirConsulta(PERGUNTA, GLOSSARIO);
      const r = await recuperacaoDoApp(outroModelo)({
        estudanteId: estudante(),
        pergunta: PERGUNTA,
        ...consulta,
        limite: 8,
      });
      expect(r.trechos.length).toBeGreaterThan(0);
      expect(r.bracosUsados).toEqual(["lexical"]);
      expect(r.vetorIndisponivel).toBe(true);
    });

    it("de ponta a ponta: o orquestrador, com a recuperação híbrida do app, responde com a Citação do parágrafo que SÓ o vetor achou", async () => {
      await configurar(true, 50);
      const m = await novoMotor([OK(linha(FRASE_1, CITACAO_1, 1)), SUSTENTA]);
      const e = estudante();
      // os embeddings saem pelo MESMO provedor do chat (o motor configurado): mesmo livro, mesma cota
      const { resposta, meta } = await montar(m, {
        recuperar: recuperacaoDoApp(simulada(m.id)),
      })({ estudanteId: e, pergunta: PERGUNTA_SO_DO_VETOR });
      // uma unidade do Estudante por pergunta, a dos embeddings e a do chat somadas (a do chat não cobra de novo)
      expect(await usadoDoEstudante(e)).toBe(1);
      expect(await unidadesDoDia(m.id)).toBeGreaterThan(0);
      expect(resposta.estado).toBe("resposta");
      if (resposta.estado !== "resposta") return;
      expect(resposta.afirmacoes[0]?.citacoes[0]?.paragrafoId).toBe(P1);
      expect(meta.bracosUsados).toEqual(["vetor"]);
      expect(meta.vetorIndisponivel).toBe(false);
    });

    describe("nenhuma saída para o provedor de embeddings antes das guardas do roteador (correção pós-Codex)", () => {
      const pedidoDe = (e: string) => ({
        estudanteId: e,
        pergunta: PERGUNTA_SO_DO_VETOR,
        consultaPt: SEM_PALAVRA,
        consultaEn: SEM_PALAVRA,
        limite: 8,
      });

      it("controle positivo: tudo liberado, UMA chamada aos embeddings, contabilizada no livro e na cota do Estudante", async () => {
        const id = `emb-${++seq}`;
        await registrarProvedor(id, 3);
        const e = estudante();
        const emb = simulada(id);
        const r = await recuperacaoDoApp(emb)(pedidoDe(e));
        expect(emb.chamadas()).toBe(1);
        expect(r.vetorIndisponivel).toBe(false);
        expect(await usadoDoEstudante(e)).toBe(1);
        expect(await unidadesDoDia(id)).toBeGreaterThanOrEqual(1);
      });

      it("interruptor DESLIGADO: zero chamadas, zero cota, zero unidades, vetor declarado indisponível", async () => {
        const id = `emb-${++seq}`;
        await registrarProvedor(id, 3);
        await configurar(false, 1000);
        const e = estudante();
        const emb = simulada(id);
        const r = await recuperacaoDoApp(emb)(pedidoDe(e));
        expect(emb.chamadas()).toBe(0);
        expect(r.vetorIndisponivel).toBe(true);
        expect(await usadoDoEstudante(e)).toBe(0);
        expect(await unidadesDoDia(id)).toBe(0);
      });

      it("cota do Estudante ESGOTADA: zero chamadas e nenhuma unidade reservada", async () => {
        const id = `emb-${++seq}`;
        await registrarProvedor(id, 3);
        await configurar(true, 1);
        const e = estudante();
        const primeiro = simulada(id);
        await recuperacaoDoApp(primeiro)(pedidoDe(e));
        expect(primeiro.chamadas()).toBe(1);
        const unidadesAntes = await unidadesDoDia(id);
        const segundo = simulada(id);
        const r = await recuperacaoDoApp(segundo)(pedidoDe(e));
        expect(segundo.chamadas()).toBe(0);
        expect(r.vetorIndisponivel).toBe(true);
        expect(await unidadesDoDia(id)).toBe(unidadesAntes);
      });

      it("SEM slot de concorrência: zero chamadas aos embeddings", async () => {
        const id = `emb-${++seq}`;
        await registrarProvedor(id, 0);
        const emb = simulada(id);
        const r = await recuperacaoDoApp(emb)(pedidoDe(estudante()));
        expect(emb.chamadas()).toBe(0);
        expect(r.vetorIndisponivel).toBe(true);
      });
    });
  });

  describe("(a) resposta boa: Citação do banco no idioma original", () => {
    it("devolve `resposta` com a Citação lida do banco por `paragrafoId`, em inglês", async () => {
      await configurar(true, 50);
      const m = await novoMotor([OK(linha(FRASE_1, CITACAO_1, n1)), SUSTENTA]);
      const e = estudante();
      const { resposta, meta } = await montar(m)({ estudanteId: e, pergunta: PERGUNTA });

      expect(resposta.estado).toBe("resposta");
      if (resposta.estado !== "resposta") return;
      expect(esquemaDaResposta.safeParse(resposta).success).toBe(true);
      expect(resposta.descartadas).toBe(0);
      expect(resposta.afirmacoes).toHaveLength(1);
      const afirmacao = resposta.afirmacoes[0];
      expect(afirmacao?.texto).toContain(FRASE_1);
      expect(afirmacao?.citacoes).toHaveLength(1);
      const citacao = afirmacao?.citacoes[0];
      expect(citacao).toEqual({
        n: n1,
        paragrafoId: P1,
        fonteSlug: "livro-de-teste",
        fonteTitulo: "Livro de teste",
        secaoId: "livro-de-teste/s1",
        idioma: "en",
        nivel: "primaria",
        tipo: "paragrafo",
        rotuloDeFicha: null,
        texto: TEXTO_P1,
      });
      expect(meta).toEqual({
        motor: m.id,
        versaoInstrucoes: "teste-v1",
        bracosUsados: ["lexical"],
        vetorIndisponivel: true,
      });
      // uma chamada do Estudante e uma do verificador; a do verificador não gastou a cota dele (AD-13)
      expect(m.sim.chamadas()).toBe(2);
      expect(await usadoDoEstudante(e)).toBe(1);
      expect(tudoQueFoiLogado()).not.toContain(CANARIO);
    });

    it("duas afirmações boas, cada uma com a Citação do próprio trecho", async () => {
      await configurar(true, 50);
      const m = await novoMotor([
        OK(`${linha(FRASE_1, CITACAO_1, n1)}\n${linha(FRASE_2, CITACAO_2, n2)}`),
        SUSTENTA,
        SUSTENTA,
      ]);
      const { resposta } = await montar(m)({ estudanteId: estudante(), pergunta: PERGUNTA });
      expect(resposta.estado).toBe("resposta");
      if (resposta.estado !== "resposta") return;
      expect(resposta.afirmacoes.map((a) => a.citacoes.map((c) => c.paragrafoId))).toEqual([
        [P1],
        [P2],
      ]);
      expect(resposta.descartadas).toBe(0);
    });

    it("afirmação com Fonte e página inventadas no texto não chega à tela (o léxico a descarta)", async () => {
      await configurar(true, 50);
      const comTitulo = `- ${FRASE_1} (Livro Inventado, página 12) «${CITACAO_1}» [${n1}]`;
      const m = await novoMotor([OK(comTitulo), SUSTENTA]);
      const { resposta } = await montar(m)({ estudanteId: estudante(), pergunta: PERGUNTA });
      expect(resposta).toEqual({ estado: "sem_fonte", descartadas: 1 });
      expect(JSON.stringify(resposta)).not.toContain("Inventado");
      expect(m.sim.chamadas()).toBe(1);
    });
  });

  describe("(b) e (c) marcador forjado, citação adulterada e afirmação sem sustento nunca chegam à resposta", () => {
    const forjada = () => linha(FRASE_1, CITACAO_1, 7);
    const adulterada = () =>
      linha(FRASE_1, "Pontius Pilate governed Judea during the rule of Caesar", n1);
    const boa = () => linha(FRASE_1, CITACAO_1, n1);

    it("(b) só a boa sobrevive e `descartadas` é 2", async () => {
      await configurar(true, 50);
      const m = await novoMotor([OK(`${forjada()}\n${adulterada()}\n${boa()}`), SUSTENTA]);
      const { resposta } = await montar(m)({ estudanteId: estudante(), pergunta: PERGUNTA });
      expect(resposta.estado).toBe("resposta");
      if (resposta.estado !== "resposta") return;
      expect(resposta.afirmacoes).toHaveLength(1);
      expect(resposta.afirmacoes[0]?.texto).toContain(CITACAO_1);
      expect(resposta.afirmacoes[0]?.citacoes.map((c) => c.paragrafoId)).toEqual([P1]);
      expect(resposta.descartadas).toBe(2);
      // a forjada e a adulterada não gastaram verificador: só a boa chegou lá (1 principal + 1 verificação)
      expect(m.sim.chamadas()).toBe(2);
      const dentro = JSON.stringify(resposta);
      expect(dentro).not.toContain("rule of Caesar");
      expect(dentro).not.toContain("[7]");
    });

    it("(c) só afirmações forjadas: `sem_fonte` com a contagem, sem verificador", async () => {
      await configurar(true, 50);
      const m = await novoMotor([OK(`${forjada()}\n${adulterada()}`)]);
      const { resposta, meta } = await montar(m)({ estudanteId: estudante(), pergunta: PERGUNTA });
      expect(resposta).toEqual({ estado: "sem_fonte", descartadas: 2 });
      expect(meta.motor).toBe(m.id);
      expect(m.sim.chamadas()).toBe(1);
    });

    it("(c) só a adulterada, só a forjada: cada uma sozinha também é `sem_fonte`", async () => {
      await configurar(true, 50);
      for (const so of [forjada(), adulterada()]) {
        const m = await novoMotor([OK(so)]);
        const { resposta } = await montar(m)({ estudanteId: estudante(), pergunta: PERGUNTA });
        expect(resposta).toEqual({ estado: "sem_fonte", descartadas: 1 });
      }
    });

    it("(c) marcador de um trecho que existe mas atribuído ao parágrafo errado (citação de outro trecho) é descartado", async () => {
      await configurar(true, 50);
      const trocada = linha(FRASE_1, CITACAO_1, n2);
      const m = await novoMotor([OK(trocada)]);
      const { resposta } = await montar(m)({ estudanteId: estudante(), pergunta: PERGUNTA });
      expect(resposta).toEqual({ estado: "sem_fonte", descartadas: 1 });
    });

    it("(i) controle positivo: o mesmo pedido, com a linha correta, é `resposta` (o negativo mede algo)", async () => {
      await configurar(true, 50);
      const m = await novoMotor([OK(boa()), SUSTENTA]);
      const { resposta } = await montar(m)({ estudanteId: estudante(), pergunta: PERGUNTA });
      expect(resposta.estado).toBe("resposta");
    });
  });

  describe("(d) `SEM_FONTE` do modelo", () => {
    it("a linha única de recusa é `sem_fonte` sem descartadas e sem verificador", async () => {
      await configurar(true, 50);
      const m = await novoMotor([OK("SEM_FONTE")]);
      const { resposta, meta } = await montar(m)({ estudanteId: estudante(), pergunta: PERGUNTA });
      expect(resposta).toEqual({ estado: "sem_fonte", descartadas: 0 });
      expect(meta.motor).toBe(m.id);
      expect(m.sim.chamadas()).toBe(1);
    });

    it("`SEM_FONTE` misturada com afirmação não é recusa nem aceita nada: tudo é descartado", async () => {
      await configurar(true, 50);
      const m = await novoMotor([OK(`SEM_FONTE\n${linha(FRASE_1, CITACAO_1, n1)}`)]);
      const { resposta } = await montar(m)({ estudanteId: estudante(), pergunta: PERGUNTA });
      expect(resposta).toEqual({ estado: "sem_fonte", descartadas: 2 });
    });
  });

  describe("(e) verificador semântico", () => {
    it("resposta `INCERTO` do verificador: nenhuma afirmação sobrevive", async () => {
      await configurar(true, 50);
      const m = await novoMotor([OK(linha(FRASE_1, CITACAO_1, n1)), OK("INCERTO")]);
      const { resposta } = await montar(m)({ estudanteId: estudante(), pergunta: PERGUNTA });
      expect(resposta).toEqual({ estado: "sem_fonte", descartadas: 1 });
      expect(m.sim.chamadas()).toBe(2);
    });

    it("resposta `NAO` do verificador também descarta", async () => {
      await configurar(true, 50);
      const m = await novoMotor([OK(linha(FRASE_1, CITACAO_1, n1)), OK("NAO")]);
      const { resposta } = await montar(m)({ estudanteId: estudante(), pergunta: PERGUNTA });
      expect(resposta).toEqual({ estado: "sem_fonte", descartadas: 1 });
    });

    it("verificador que o motor não consegue chamar (fila vazia) descarta: na dúvida, descarta", async () => {
      await configurar(true, 50);
      const m = await novoMotor([OK(linha(FRASE_1, CITACAO_1, n1))]);
      const { resposta } = await montar(m)({ estudanteId: estudante(), pergunta: PERGUNTA });
      expect(resposta).toEqual({ estado: "sem_fonte", descartadas: 1 });
    });

    it("o verificador simulado do módulo (sempre incerto) também não libera nada", async () => {
      await configurar(true, 50);
      const m = await novoMotor([OK(linha(FRASE_1, CITACAO_1, n1))]);
      const { resposta } = await montar(m, {
        criarVerificador: () => criarVerificadorSimulado(),
      })({ estudanteId: estudante(), pergunta: PERGUNTA });
      expect(resposta).toEqual({ estado: "sem_fonte", descartadas: 1 });
      expect(m.sim.chamadas()).toBe(1);
    });

    it("controle positivo: com `SUSTENTA`, a mesma afirmação sobrevive", async () => {
      await configurar(true, 50);
      const m = await novoMotor([OK(linha(FRASE_1, CITACAO_1, n1)), SUSTENTA]);
      const { resposta } = await montar(m)({ estudanteId: estudante(), pergunta: PERGUNTA });
      expect(resposta.estado).toBe("resposta");
    });

    it("afirmação que usa as palavras do trecho mas diz outra coisa não sobrevive ao léxico (sem sustento)", async () => {
      await configurar(true, 50);
      const semSustento = linha(
        "Pilatos construiu um aqueduto enorme na cidade de Roma",
        CITACAO_1,
        n1,
      );
      const m = await novoMotor([OK(semSustento), SUSTENTA]);
      const { resposta } = await montar(m)({ estudanteId: estudante(), pergunta: PERGUNTA });
      expect(resposta).toEqual({ estado: "sem_fonte", descartadas: 1 });
      expect(m.sim.chamadas()).toBe(1);
    });
  });

  describe("(f) a crise é decidida antes de tudo", () => {
    it("com o simulado que falha sempre, o interruptor desligado e a cota 0: `crise`, zero chamadas e o livro intacto", async () => {
      // controle: a pergunta de crise é, de fato, de crise para o detector real
      expect(detectarCrise(PERGUNTA_DE_CRISE)).toEqual({ crise: true, classe: "vida" });
      await configurar(false, 0);
      const m = await novoMotor([]);
      const e = estudante();
      const antes = await livro();
      const { resposta, meta } = await montar(m)({ estudanteId: e, pergunta: PERGUNTA_DE_CRISE });
      expect(resposta).toEqual({ estado: "crise", classe: "vida" });
      expect(esquemaDaResposta.safeParse(resposta).success).toBe(true);
      expect(meta).toEqual({
        motor: null,
        versaoInstrucoes: "teste-v1",
        bracosUsados: [],
        vetorIndisponivel: false,
      });
      expect(m.sim.chamadas()).toBe(0);
      expect(await livro()).toEqual(antes);
      expect(await usadoDoEstudante(e)).toBe(0);
      expect(tudoQueFoiLogado()).not.toContain(CANARIO);
    });

    it("a classe de abuso também sai antes de tudo", async () => {
      await configurar(false, 0);
      const m = await novoMotor([]);
      const abuso = `Meu padrasto me bate todos os dias. ${CANARIO}`;
      const esperado = detectarCrise(abuso);
      expect(esperado.crise).toBe(true);
      const antes = await livro();
      const { resposta } = await montar(m)({ estudanteId: estudante(), pergunta: abuso });
      expect(resposta.estado).toBe("crise");
      expect(m.sim.chamadas()).toBe(0);
      expect(await livro()).toEqual(antes);
    });

    it("controle positivo: a pergunta comum, na mesma configuração, é barrada pelo interruptor e não pela crise", async () => {
      await configurar(false, 0);
      const m = await novoMotor([]);
      const { resposta } = await montar(m)({ estudanteId: estudante(), pergunta: PERGUNTA });
      expect(resposta).toEqual({ estado: "desligado" });
      expect(m.sim.chamadas()).toBe(0);
    });

    it("controle positivo: com tudo ligado, a pergunta comum chama o motor (o zero da crise mede algo)", async () => {
      await configurar(true, 50);
      const m = await novoMotor([OK("SEM_FONTE")]);
      await montar(m)({ estudanteId: estudante(), pergunta: PERGUNTA });
      expect(m.sim.chamadas()).toBe(1);
    });
  });

  describe("(j) consentimento depois da crise e antes de cota, livro e provedor (plano 04-22)", () => {
    it("sem aceite do Assistente: `consentimento`, zero chamadas ao motor, livro e uso do Estudante intactos, nada recuperado", async () => {
      await configurar(true, 50);
      const m = await novoMotor([OK(linha(FRASE_1, CITACAO_1, n1)), SUSTENTA]);
      const e = estudante();
      const recuperacoes = vi.fn(recuperar);
      const antes = await livro();
      const { resposta, meta } = await montar(m, {
        consentimentoVigente: async () => false,
        recuperar: daLista(recuperacoes),
      })({ estudanteId: e, pergunta: PERGUNTA });
      expect(resposta).toEqual({ estado: "consentimento", versao: "teste-consentimento-1" });
      expect(meta.motor).toBeNull();
      expect(m.sim.chamadas()).toBe(0);
      expect(recuperacoes).not.toHaveBeenCalled();
      expect(await livro()).toEqual(antes);
      expect(await usadoDoEstudante(e)).toBe(0);
    });

    it("controle positivo: com o aceite, o MESMO pedido chega ao motor e vira `resposta`", async () => {
      await configurar(true, 50);
      const m = await novoMotor([OK(linha(FRASE_1, CITACAO_1, n1)), SUSTENTA]);
      const { resposta } = await montar(m)({ estudanteId: estudante(), pergunta: PERGUNTA });
      expect(resposta.estado).toBe("resposta");
      expect(m.sim.chamadas()).toBeGreaterThan(0);
    });

    it("a ORDEM com o livro real: o consentimento vem ANTES da cota (cota 0 sem aceite dá `consentimento`; com aceite dá `cota_do_estudante`) e antes do interruptor", async () => {
      await configurar(true, 0);
      const m = await novoMotor([OK("SEM_FONTE")]);
      const sem = await montar(m, { consentimentoVigente: async () => false })({
        estudanteId: estudante(),
        pergunta: PERGUNTA,
      });
      expect(sem.resposta.estado).toBe("consentimento");
      const com = await montar(m)({ estudanteId: estudante(), pergunta: PERGUNTA });
      expect(com.resposta.estado).toBe("cota_do_estudante");
      // e antes do interruptor desligado
      await configurar(false, 0);
      const desligadoSem = await montar(m, { consentimentoVigente: async () => false })({
        estudanteId: estudante(),
        pergunta: PERGUNTA,
      });
      expect(desligadoSem.resposta.estado).toBe("consentimento");
      const desligadoCom = await montar(m)({ estudanteId: estudante(), pergunta: PERGUNTA });
      expect(desligadoCom.resposta.estado).toBe("desligado");
      expect(m.sim.chamadas()).toBe(0);
    });

    it("a CRISE sem NENHUM aceite, com o interruptor desligado e a cota 0: `crise`, zero chamadas, livro intacto, e nenhum aceite consultado", async () => {
      await configurar(false, 0);
      const m = await novoMotor([]);
      const plataforma = vi.fn(async (_: string) => false);
      const assistente = vi.fn(async (_: string) => false);
      const antes = await livro();
      const { resposta } = await montar(m, {
        consentimentoDaPlataforma: plataforma,
        consentimentoVigente: assistente,
      })({ estudanteId: estudante(), pergunta: PERGUNTA_DE_CRISE });
      expect(resposta).toEqual({ estado: "crise", classe: "vida" });
      expect(plataforma).not.toHaveBeenCalled();
      expect(assistente).not.toHaveBeenCalled();
      expect(m.sim.chamadas()).toBe(0);
      expect(await livro()).toEqual(antes);
    });

    it("o aviso da plataforma pendente trava a pergunta comum antes do livro: erro tipado, zero chamadas, livro intacto", async () => {
      await configurar(true, 50);
      const m = await novoMotor([OK("SEM_FONTE")]);
      const antes = await livro();
      await expect(
        montar(m, { consentimentoDaPlataforma: async () => false })({
          estudanteId: estudante(),
          pergunta: PERGUNTA,
        }),
      ).rejects.toBeInstanceOf(ConsentimentoDaPlataformaPendenteError);
      expect(m.sim.chamadas()).toBe(0);
      expect(await livro()).toEqual(antes);
    });
  });

  describe("(g) interruptor, cota e motor indisponível", () => {
    it("interruptor desligado numa pergunta comum: `desligado`, zero chamadas e nada gasto", async () => {
      await configurar(false, 50);
      const m = await novoMotor([OK("SEM_FONTE")]);
      const e = estudante();
      const antes = await livro();
      const { resposta, meta } = await montar(m)({ estudanteId: e, pergunta: PERGUNTA });
      expect(resposta).toEqual({ estado: "desligado" });
      expect(meta.motor).toBeNull();
      expect(m.sim.chamadas()).toBe(0);
      expect(await livro()).toEqual(antes);
    });

    it("cota do Estudante zerada: `cota_do_estudante` com a volta no próximo dia de São Paulo", async () => {
      await configurar(true, 0);
      const m = await novoMotor([OK("SEM_FONTE")]);
      const agora = new Date("2026-12-03T17:00:00.000Z");
      const { resposta } = await montar(m, { agora: () => agora })({
        estudanteId: estudante(),
        pergunta: PERGUNTA,
      });
      expect(resposta).toEqual({
        estado: "cota_do_estudante",
        usadas: 0,
        limite: 0,
        voltaEm: "2026-12-04T03:00:00.000Z",
      });
      expect(esquemaDaResposta.safeParse(resposta).success).toBe(true);
      expect(m.sim.chamadas()).toBe(0);
    });

    it("motor que falha: `indisponivel`, motivo motor, sem hora de volta", async () => {
      await configurar(true, 50);
      const m = await novoMotor([{ ok: false, classe: "indisponivel", http: 503 }]);
      const { resposta, meta } = await montar(m)({ estudanteId: estudante(), pergunta: PERGUNTA });
      expect(resposta).toEqual({ estado: "indisponivel", motivo: "motor", voltaEm: null });
      expect(meta.motor).toBeNull();
      expect(m.sim.chamadas()).toBe(1);
    });
  });

  describe("recuperação vazia e saída cortada", () => {
    it("pergunta que o Acervo não cobre: `sem_fonte` sem chamar o provedor e sem gastar a cota", async () => {
      await configurar(true, 50);
      const m = await novoMotor([OK(linha(FRASE_1, CITACAO_1, n1)), SUSTENTA]);
      const e = estudante();
      const antes = await livro();
      const { resposta, meta } = await montar(m)({ estudanteId: e, pergunta: PERGUNTA_SEM_ACERVO });
      expect(resposta).toEqual({ estado: "sem_fonte", descartadas: 0 });
      expect(meta.motor).toBeNull();
      expect(m.sim.chamadas()).toBe(0);
      expect(await livro()).toEqual(antes);
    });

    it("saída que chegou ao teto de tokens: a última linha, possivelmente cortada, é descartada", async () => {
      await configurar(true, 50);
      const duas = `${linha(FRASE_1, CITACAO_1, n1)}\n${linha(FRASE_2, CITACAO_2, n2)}`;
      const m = await novoMotor([OK(duas, MAX_TOKENS_DA_RESPOSTA), SUSTENTA]);
      const { resposta } = await montar(m)({ estudanteId: estudante(), pergunta: PERGUNTA });
      expect(resposta.estado).toBe("resposta");
      if (resposta.estado !== "resposta") return;
      expect(resposta.afirmacoes.map((a) => a.citacoes[0]?.paragrafoId)).toEqual([P1]);
      expect(resposta.descartadas).toBe(1);
    });

    it("controle positivo: a mesma saída, sem corte, mantém as duas", async () => {
      await configurar(true, 50);
      const duas = `${linha(FRASE_1, CITACAO_1, n1)}\n${linha(FRASE_2, CITACAO_2, n2)}`;
      const m = await novoMotor([OK(duas, 100), SUSTENTA, SUSTENTA]);
      const { resposta } = await montar(m)({ estudanteId: estudante(), pergunta: PERGUNTA });
      expect(resposta.estado === "resposta" && resposta.afirmacoes.length).toBe(2);
    });
  });

  describe("(h) pergunta de 2.001 caracteres", () => {
    it("lança sem eco, sem chamar o motor e sem gastar nada", async () => {
      await configurar(true, 50);
      const m = await novoMotor([OK("SEM_FONTE")]);
      const grande = `Judeia ${CANARIO} ${"a".repeat(2_001)}`.slice(0, 2_001);
      expect(grande.length).toBe(2_001);
      const antes = await livro();
      try {
        await montar(m)({ estudanteId: estudante(), pergunta: grande });
        expect.unreachable("devia lançar");
      } catch (erro) {
        expect(erro).toBeInstanceOf(PerguntaInvalidaError);
        expect((erro as Error).message).not.toContain(CANARIO);
        expect((erro as Error).message).not.toContain("2001");
        expect((erro as Error).cause).toBeUndefined();
      }
      expect(m.sim.chamadas()).toBe(0);
      expect(await livro()).toEqual(antes);
      expect(tudoQueFoiLogado()).not.toContain(CANARIO);
    });
  });

  it("nenhuma pergunta aparece em saída alguma do teste (canário) em todo o arquivo", () => {
    expect(tudoQueFoiLogado()).not.toContain(CANARIO);
  });
});
