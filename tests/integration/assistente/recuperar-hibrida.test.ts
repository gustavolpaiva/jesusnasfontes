import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import { afterAll, afterEach, beforeAll, describe, expect, inject, it, vi } from "vitest";
import { fabricarComAssistente } from "@/db/com-assistente";
import { embaralharConsultas } from "@/modules/assistente/embeddings-embaralhados";
import {
  criarEmbeddingsSimulado,
  type PortaDeEmbeddings,
} from "@/modules/assistente/porta-embeddings";
import {
  type Candidato,
  ErroDeRecuperacao,
  fabricarRecuperar,
} from "@/modules/assistente/recuperacao";
import {
  BRACOS_PADRAO,
  type BracosDeRecuperacao,
  fabricarRecuperarHibrida,
  fabricarRecuperarVetor,
  type RecuperacaoHibrida,
} from "@/modules/assistente/recuperar-hibrida";
import { urlDoPapel } from "../../../src/db/url";
import { type IdsSemeados, semearAcervoDoAssistente } from "../../support/acervo-do-assistente";
import {
  type BancoDeExecucao,
  criarBancoPreparado,
  removerBancoDeExecucao,
} from "../../support/banco-local";

// Recuperação HÍBRIDA (plano 04-20, ASST-01, ASST-04; D-35, D-37): o braço lexical (0045), o vetorial (função 0047/0054,
// com o vetor da pergunta pela porta de embeddings simulada) e, ligado por parâmetro, o do grafo (04-17), fundidos por
// RRF. Vetores semeados com `criarEmbeddingsSimulado`: o vetor de um texto é o do próprio texto, então a pergunta IGUAL
// ao parágrafo acha o parágrafo em primeiro (distância 0) — o simulado é hash, não semântica, e o controle negativo
// depende só disso. A degradação para o lexical é declarada (`vetorIndisponivel`), nunca lançar. O CONTROLE NEGATIVO
// (`embaralharConsultas`) prova que a medição tem poder de recusa: o braço vetorial embaralhado acha parágrafos
// ERRADOS e PERDE para o lexical. Cria dado, então usa um banco descartável SÓ deste arquivo e não roda no Neon. Todo
// valor sintético.

const emNeon = () => inject("alvoBanco") === "neon";
const PASTA_DO_PRODUTO = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
// A função vigente é a da 0054 (a 0047 é imutável e a cria sem o filtro de vetor obsoleto): restaurá-la é reaplicar a 0054.
const MIGRACAO_DA_FUNCAO = path.join(
  PASTA_DO_PRODUTO,
  "db",
  "migrations",
  "0054_acervo_assistente_vetor_obsoleto.sql",
);

const MODELO = "modelo-hibrida";
const SEMENTA_DO_EMBARALHAMENTO = 20261203;
const SENTINELA = "perguntasentinelaqzxw";

/** Doze parágrafos de texto único (cada trio de palavras aparece num só) com uma palavra comum a todos ("archive"). */
const PALAVRAS_UNICAS: [string, string, string][] = [
  ["pilgrim", "lantern", "dusk"],
  ["cistern", "siege", "water"],
  ["shepherd", "flock", "highland"],
  ["merchant", "ledger", "harbor"],
  ["scribe", "papyrus", "courtyard"],
  ["mason", "quarry", "rampart"],
  ["fisherman", "nets", "shoreline"],
  ["watchman", "torch", "battlement"],
  ["weaver", "looms", "workshop"],
  ["caravan", "spices", "crossroad"],
  ["potter", "kiln", "clay"],
  ["gardener", "orchard", "terrace"],
];
const texto = (i: number): string => {
  const [a, b, c] = PALAVRAS_UNICAS[i] as [string, string, string];
  return `The ${a} kept the ${b} beside the ${c} of the archive.`;
};
const idDoParagrafo = (i: number): string => `hibrida-vetores/s1/p${i + 1}`;
const PERGUNTAS = PALAVRAS_UNICAS.map((_, i) => ({
  pergunta: texto(i),
  esperado: idDoParagrafo(i),
}));
/** A pergunta i (a lista é fixa de doze; o índice existe sempre aqui). */
const q = (i: number): (typeof PERGUNTAS)[number] => PERGUNTAS[i] as (typeof PERGUNTAS)[number];
/** Consulta que não casa nada no lexical: o braço vetorial sozinho tem de achar o parágrafo. */
const CONSULTA_MUDA = "zzztermoinexistentezzz";

const soBracoVetor: BracosDeRecuperacao = { ...BRACOS_PADRAO, lexical: false };
const soBracoLexical: BracosDeRecuperacao = { ...BRACOS_PADRAO, vetor: false };

describe.skipIf(emNeon())(
  "recuperar-hibrida: fusão de lexical e vetor, com degradação honesta",
  () => {
    let banco: BancoDeExecucao | undefined;
    let env: Record<string, string>;
    let carga: pg.Client;
    let migra: pg.Client;
    let poolAssistente: pg.Pool;
    let poolApp: pg.Pool;
    let ids: IdsSemeados;
    let fonteHibrida = "";
    let simulada: ReturnType<typeof criarEmbeddingsSimulado>;
    let recuperarLexical: ReturnType<typeof fabricarRecuperar>;
    let recuperarVetor: ReturnType<typeof fabricarRecuperarVetor>;
    let porta: ReturnType<typeof fabricarComAssistente>;
    let portaApp: ReturnType<typeof fabricarComAssistente>;
    const logs = {
      erro: vi.spyOn(console, "error").mockImplementation(() => {}),
      aviso: vi.spyOn(console, "warn").mockImplementation(() => {}),
      info: vi.spyOn(console, "info").mockImplementation(() => {}),
      log: vi.spyOn(console, "log").mockImplementation(() => {}),
      debug: vi.spyOn(console, "debug").mockImplementation(() => {}),
    };
    const tudoQueFoiLogado = () =>
      JSON.stringify(Object.values(logs).flatMap((espiao) => espiao.mock.calls));

    const hibrida = (
      embutir: PortaDeEmbeddings,
      bracos?: BracosDeRecuperacao,
      recuperarGrafo?: (pergunta: string, limite?: number) => Promise<Candidato[]>,
    ) =>
      fabricarRecuperarHibrida({
        embutir,
        recuperarLexical,
        recuperarVetor,
        recuperarGrafo,
        porta,
        bracos,
      });

    const perguntar = (
      h: (p: {
        pergunta: string;
        consultaPt: string;
        consultaEn: string;
      }) => Promise<RecuperacaoHibrida>,
      pergunta: string,
      consultaPt: string,
      consultaEn: string,
    ) => h({ pergunta, consultaPt, consultaEn });

    /** Recall@5: em quantas perguntas o parágrafo certo está entre os 5 primeiros trechos. */
    const recallAt5 = async (
      h: (p: {
        pergunta: string;
        consultaPt: string;
        consultaEn: string;
      }) => Promise<RecuperacaoHibrida>,
    ): Promise<number> => {
      let acertos = 0;
      for (const q of PERGUNTAS) {
        const r = await h({ pergunta: q.pergunta, consultaPt: q.pergunta, consultaEn: q.pergunta });
        if (r.trechos.slice(0, 5).some((t) => t.paragrafoId === q.esperado)) acertos++;
      }
      return acertos;
    };

    beforeAll(async () => {
      const preparado = await criarBancoPreparado();
      banco = preparado.banco;
      env = preparado.env;
      const conectar = async (papel: "carga" | "migra"): Promise<pg.Client> => {
        const c = new pg.Client({ connectionString: urlDoPapel(papel, { agrupada: false }, env) });
        await c.connect();
        return c;
      };
      carga = await conectar("carga");
      migra = await conectar("migra");
      ids = await semearAcervoDoAssistente({ carga, migra });

      // A Fonte da híbrida: integral, publicada, com os 12 parágrafos de texto único.
      const f = await carga.query<{ id: string }>(
        `insert into acervo.fonte (slug, titulo, nivel, tipo_texto, idioma, licenca, origem_url, origem_nome, publicada)
       values ('hibrida-vetores', 'Obra da hibrida', 'primaria', 'integral', 'en', 'dominio-publico', 'https://exemplo.invalid/h', 'Origem de Teste', true)
       returning id`,
      );
      fonteHibrida = (f.rows[0] as { id: string }).id;
      await carga.query(
        `insert into acervo.fonte_secao (id, fonte_id, slug, ordem, titulo, resumo_pt)
       values ('hibrida-vetores/s1', $1, 's1', 1, 'Seção da híbrida', 'Resumo em português da seção da híbrida.')`,
        [fonteHibrida],
      );
      for (const [i, par] of PERGUNTAS.entries()) {
        await carga.query(
          `insert into acervo.fonte_paragrafo (id, secao_id, ordem, ref, idioma, texto)
         values ($1, 'hibrida-vetores/s1', $2, $3, 'en', $4)`,
          [par.esperado, i + 1, `1.${i + 1}`, par.pergunta],
        );
      }

      // A porta de embeddings simulada e os vetores semeados: o vetor da pergunta é o do próprio parágrafo.
      simulada = criarEmbeddingsSimulado({ id: "sim-04-20", dimensao: 1024, modelo: MODELO });
      const sinal = new AbortController().signal;
      for (const par of PERGUNTAS) {
        const embutido = await simulada.embutir([par.pergunta], sinal);
        if (!embutido.ok) throw new Error("porta simulada falhou no preparo dos vetores");
        const vetor = embutido.valor.vetores[0];
        if (vetor === undefined) throw new Error("vetor simulado ausente no preparo");
        await carga.query(
          `insert into acervo.assistente_vetor (paragrafo_id, fonte_id, modelo, dim, texto_sha256, v)
         values ($1, $2::uuid, $3, 1024, $4, $5::halfvec)`,
          [
            par.esperado,
            fonteHibrida,
            MODELO,
            createHash("sha256").update(par.pergunta).digest("hex"),
            `[${vetor.join(",")}]`,
          ],
        );
      }

      poolAssistente = new pg.Pool({
        connectionString: urlDoPapel("assistente", { agrupada: false }, env),
        max: 6,
      });
      // O banco descartável é apagado no fim com `force` e `pool.end()` não espera o socket fechar: uma conexão ociosa pode receber o
      // corte (57P01) depois de tudo verde, e o pool a repassa como evento `error` que, sem ouvinte, derruba o processo de teste.
      poolAssistente.on("error", () => {});
      poolApp = new pg.Pool({
        connectionString: urlDoPapel("app", { agrupada: false }, env),
        max: 2,
      });
      poolApp.on("error", () => {});
      porta = fabricarComAssistente(
        () => drizzle(poolAssistente),
        async () => undefined,
      );
      portaApp = fabricarComAssistente(
        () => drizzle(poolApp),
        async () => undefined,
      );
      recuperarLexical = fabricarRecuperar(porta);
      recuperarVetor = fabricarRecuperarVetor(porta);
    }, 120_000);

    afterEach(() => {
      for (const espiao of Object.values(logs)) espiao.mockClear();
    });

    afterAll(async () => {
      for (const espiao of Object.values(logs)) espiao.mockRestore();
      await poolAssistente?.end().catch(() => {});
      await poolApp?.end().catch(() => {});
      await carga?.end().catch(() => {});
      await migra?.end().catch(() => {});
      if (banco) await removerBancoDeExecucao(banco.nome);
    });

    describe("o braço vetorial acha o que o lexical não acha, e a fusão sobe o achado dos dois", () => {
      it("devolve o parágrafo certo mesmo quando a busca lexical não acha nada (pergunta igual ao parágrafo, distância 0)", async () => {
        const r = await perguntar(hibrida(simulada), q(3).pergunta, CONSULTA_MUDA, CONSULTA_MUDA);
        expect(r.trechos.map((t) => t.paragrafoId)).toContain(q(3).esperado);
        expect(r.trechos[0]?.paragrafoId).toBe(q(3).esperado);
        expect(r.melhorDistancia).toBeCloseTo(0, 6);
        expect(r.bracosUsados).toEqual(["vetor"]);
        expect(r.vetorIndisponivel).toBe(false);
      });

      it("o braço vetorial embute a pergunta em UMA chamada da porta de embeddings por pedido", async () => {
        const antes = simulada.chamadas();
        await perguntar(hibrida(simulada), q(0).pergunta, CONSULTA_MUDA, CONSULTA_MUDA);
        expect(simulada.chamadas()).toBe(antes + 1);
      });

      it("o parágrafo achado pelos dois braços sobe: fica em primeiro na fusão, com lexical e vetor ligados", async () => {
        const r = await perguntar(hibrida(simulada), q(0).pergunta, q(0).pergunta, q(0).pergunta);
        expect(r.trechos[0]?.paragrafoId).toBe(q(0).esperado);
        expect(r.bracosUsados).toEqual(["lexical", "vetor"]);
        expect(r.vetorIndisponivel).toBe(false);
      });

      it("até 8 trechos, renumerados de 1 em diante, sem repetir parágrafo (12 candidatos, corte no topo)", async () => {
        const r = await perguntar(hibrida(simulada), q(0).pergunta, q(0).pergunta, "archive");
        expect(r.trechos).toHaveLength(8);
        expect(r.trechos.map((t) => t.n)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
        const alvos = r.trechos.map((t) => `${t.tipo}:${t.paragrafoId}`);
        expect(new Set(alvos).size).toBe(8);
        expect(r.trechos[0]?.paragrafoId).toBe(q(0).esperado);
      });

      it("melhorDistancia é a menor distância vetorial do pedido e null sem braço vetorial", async () => {
        const comVetor = await perguntar(
          hibrida(simulada),
          q(0).pergunta,
          q(0).pergunta,
          q(0).pergunta,
        );
        expect(comVetor.melhorDistancia).toBeCloseTo(0, 6);
        const semVetor = await perguntar(
          hibrida(simulada, soBracoLexical),
          q(0).pergunta,
          q(0).pergunta,
          q(0).pergunta,
        );
        expect(semVetor.melhorDistancia).toBeNull();
        expect(semVetor.bracosUsados).toEqual(["lexical"]);
        // pergunta que não é nenhum parágrafo: a distância do topo existe e não é zero
        const outra = await perguntar(
          hibrida(simulada, soBracoVetor),
          "A question that matches no paragraph at all",
          CONSULTA_MUDA,
          CONSULTA_MUDA,
        );
        expect(outra.melhorDistancia).not.toBeNull();
        expect(outra.melhorDistancia as number).toBeGreaterThan(0);
      });
    });

    describe("degradação honesta: o braço vetorial nunca derruba o lexical", () => {
      const portaQueFalha: PortaDeEmbeddings = {
        id: "porta-que-falha",
        modelo: MODELO,
        dimensao: 1024,
        embutir: async () => ({ ok: false, erro: { classe: "indisponivel" } }),
      };

      it("porta de embeddings que falha: só o lexical, vetorIndisponivel verdadeiro, sem lançar", async () => {
        const r = await perguntar(
          hibrida(portaQueFalha),
          q(1).pergunta,
          q(1).pergunta,
          q(1).pergunta,
        );
        expect(r.trechos.map((t) => t.paragrafoId)).toEqual([q(1).esperado]);
        expect(r.vetorIndisponivel).toBe(true);
        expect(r.bracosUsados).toEqual(["lexical"]);
        expect(r.melhorDistancia).toBeNull();
      });

      it("banco sem nenhum vetor para o modelo: só o lexical, vetorIndisponivel verdadeiro, sem lançar", async () => {
        const semVetores = fabricarRecuperarVetor(porta);
        const h = fabricarRecuperarHibrida({
          embutir: simulada,
          recuperarLexical,
          recuperarVetor: (vetor, _modelo, limite) =>
            semVetores(vetor, "modelo-sem-vetor-algum", limite),
          porta,
        });
        const r = await perguntar(h, q(1).pergunta, q(1).pergunta, q(1).pergunta);
        expect(r.trechos.map((t) => t.paragrafoId)).toEqual([q(1).esperado]);
        expect(r.vetorIndisponivel).toBe(true);
        expect(r.bracosUsados).toEqual(["lexical"]);
        // sem vetor E sem casamento lexical: vazio, declarado, sem lançar
        const vazio = await perguntar(h, q(1).pergunta, CONSULTA_MUDA, CONSULTA_MUDA);
        expect(vazio.trechos).toEqual([]);
        expect(vazio.vetorIndisponivel).toBe(true);
      });

      it("função fora do ar (extensão ausente): só o lexical, vetorIndisponivel verdadeiro, sem lançar; restaurada, volta", async () => {
        const textoDaMigracao = readFileSync(MIGRACAO_DA_FUNCAO, "utf8");
        await migra.query("drop function acervo.recuperar_vetor(public.halfvec, text, integer)");
        try {
          const r = await perguntar(hibrida(simulada), q(2).pergunta, q(2).pergunta, q(2).pergunta);
          expect(r.trechos.map((t) => t.paragrafoId)).toEqual([q(2).esperado]);
          expect(r.vetorIndisponivel).toBe(true);
          expect(r.bracosUsados).toEqual(["lexical"]);
        } finally {
          await migra.query(textoDaMigracao);
        }
        const depois = await perguntar(
          hibrida(simulada),
          q(2).pergunta,
          q(2).pergunta,
          q(2).pergunta,
        );
        expect(depois.vetorIndisponivel).toBe(false);
        expect(depois.bracosUsados).toEqual(["lexical", "vetor"]);
      });
    });

    describe("o braço do grafo: desligado por BRACOS_PADRAO, entra na fusão quando ligado", () => {
      it("BRACOS_PADRAO tem lexical e vetor ligados e o grafo desligado (valores propostos, calibrados no SP-10)", () => {
        expect(BRACOS_PADRAO).toEqual({ lexical: true, vetor: true, grafo: false });
      });

      it("com BRACOS_PADRAO o braço do grafo NÃO é consultado (contador)", async () => {
        let chamadasDoGrafo = 0;
        const grafo = async (): Promise<Candidato[]> => {
          chamadasDoGrafo++;
          return [];
        };
        const h = fabricarRecuperarHibrida({
          embutir: simulada,
          recuperarLexical,
          recuperarVetor,
          recuperarGrafo: grafo,
          porta,
        });
        await perguntar(h, q(0).pergunta, CONSULTA_MUDA, CONSULTA_MUDA);
        expect(chamadasDoGrafo).toBe(0);
      });

      it("ligado por parâmetro, o braço do grafo entra na fusão e aparece em bracosUsados", async () => {
        const candidatoDoGrafo: Candidato = {
          tipo: "paragrafo",
          fonteId: fonteHibrida,
          secaoId: null,
          paragrafoId: idDoParagrafo(9),
          itemId: null,
        };
        let chamadasDoGrafo = 0;
        const grafo = async (): Promise<Candidato[]> => {
          chamadasDoGrafo++;
          return [candidatoDoGrafo];
        };
        const h = fabricarRecuperarHibrida({
          embutir: simulada,
          recuperarLexical,
          recuperarVetor,
          recuperarGrafo: grafo,
          porta,
          bracos: { ...BRACOS_PADRAO, grafo: true },
        });
        const r = await perguntar(h, q(0).pergunta, CONSULTA_MUDA, CONSULTA_MUDA);
        expect(chamadasDoGrafo).toBe(1);
        expect(r.trechos.map((t) => t.paragrafoId)).toContain(q(0).esperado);
        expect(r.trechos.map((t) => t.paragrafoId)).toContain(idDoParagrafo(9));
        expect(r.bracosUsados).toContain("grafo");
      });

      it("braço do grafo que falha não derruba os outros: sem ele no resultado, sem lançar", async () => {
        const grafo = async (): Promise<Candidato[]> => {
          throw new Error(SENTINELA);
        };
        const h = fabricarRecuperarHibrida({
          embutir: simulada,
          recuperarLexical,
          recuperarVetor,
          recuperarGrafo: grafo,
          porta,
          bracos: { ...BRACOS_PADRAO, grafo: true },
        });
        const r = await perguntar(h, q(0).pergunta, q(0).pergunta, q(0).pergunta);
        expect(r.trechos[0]?.paragrafoId).toBe(q(0).esperado);
        expect(r.bracosUsados).toEqual(["lexical", "vetor"]);
        expect(r.vetorIndisponivel).toBe(false);
      });
    });

    describe("correção pós-Codex do 04-20: chave canônica da seção, rejeição da porta e degradação com sinal honesto", () => {
      const soGrafo: BracosDeRecuperacao = { lexical: false, vetor: false, grafo: true };
      const candidatoDeSecao = (): Candidato => ({
        tipo: "secao",
        fonteId: fonteHibrida,
        secaoId: "hibrida-vetores/s1",
        paragrafoId: null,
        itemId: null,
      });

      it("achado 1: candidato de SEÇÃO do grafo devolve o primeiro parágrafo dela na vaga da própria seção (chave canônica)", async () => {
        const h = fabricarRecuperarHibrida({
          embutir: simulada,
          recuperarLexical,
          recuperarVetor,
          recuperarGrafo: async () => [candidatoDeSecao()],
          porta,
          bracos: soGrafo,
        });
        const r = await perguntar(h, q(0).pergunta, CONSULTA_MUDA, CONSULTA_MUDA);
        expect(r.trechos.map((t) => t.paragrafoId)).toEqual([idDoParagrafo(0)]);
        expect(r.bracosUsados).toEqual(["grafo"]);
      });

      it("achado 1: a seção do grafo e o parágrafo dela no lexical são o MESMO alvo — aparece uma vez só", async () => {
        const h = fabricarRecuperarHibrida({
          embutir: simulada,
          recuperarLexical,
          recuperarVetor,
          recuperarGrafo: async () => [candidatoDeSecao()],
          porta,
          bracos: { ...BRACOS_PADRAO, vetor: false, grafo: true },
        });
        const r = await perguntar(h, q(0).pergunta, q(0).pergunta, q(0).pergunta);
        const alvos = r.trechos.map((t) => `${t.tipo}:${t.paragrafoId}`);
        expect(r.trechos.map((t) => t.paragrafoId)).toEqual([q(0).esperado]);
        expect(new Set(alvos).size).toBe(r.trechos.length);
        expect(r.bracosUsados).toEqual(["lexical", "grafo"]);
      });

      it("achado 1 (controle negativo): candidato sem texto legível é descartado SEM derrubar os demais", async () => {
        const semTexto: Candidato = {
          tipo: "secao",
          fonteId: fonteHibrida,
          secaoId: "hibrida-vetores/secao-que-nao-existe",
          paragrafoId: null,
          itemId: null,
        };
        const legivel: Candidato = {
          tipo: "paragrafo",
          fonteId: fonteHibrida,
          secaoId: "hibrida-vetores/s1",
          paragrafoId: idDoParagrafo(9),
          itemId: null,
        };
        const h = fabricarRecuperarHibrida({
          embutir: simulada,
          recuperarLexical,
          recuperarVetor,
          recuperarGrafo: async () => [semTexto, legivel],
          porta,
          bracos: soGrafo,
        });
        const r = await perguntar(h, q(0).pergunta, CONSULTA_MUDA, CONSULTA_MUDA);
        expect(r.trechos.map((t) => t.paragrafoId)).toEqual([idDoParagrafo(9)]);
      });

      it("achado 2: porta de embeddings que REJEITA degrada SÓ o braço vetorial, com sinal honesto, sem lançar e sem ecoar a pergunta", async () => {
        const portaQueRejeita: PortaDeEmbeddings = {
          id: "porta-que-rejeita",
          modelo: MODELO,
          dimensao: 1024,
          embutir: async () => {
            throw new Error(SENTINELA);
          },
        };
        const r = await perguntar(
          hibrida(portaQueRejeita),
          SENTINELA,
          q(1).pergunta,
          q(1).pergunta,
        );
        expect(r.trechos.map((t) => t.paragrafoId)).toEqual([q(1).esperado]);
        expect(r.bracosUsados).toEqual(["lexical"]);
        expect(r.vetorIndisponivel).toBe(true);
        expect(r.melhorDistancia).toBeNull();
        // controle positivo: o espião enxerga o registro (senão a asserção de não-eco não provaria nada)
        expect(logs.erro).toHaveBeenCalled();
        expect(tudoQueFoiLogado()).not.toContain(SENTINELA);
      });

      it("achado 2: braço do grafo que falha degrada SÓ ele, com o sinal honesto grafoIndisponivel", async () => {
        const h = fabricarRecuperarHibrida({
          embutir: simulada,
          recuperarLexical,
          recuperarVetor,
          recuperarGrafo: async () => {
            throw new Error(SENTINELA);
          },
          porta,
          bracos: { ...BRACOS_PADRAO, grafo: true },
        });
        const r = await perguntar(h, q(1).pergunta, q(1).pergunta, q(1).pergunta);
        expect(r.trechos[0]?.paragrafoId).toBe(q(1).esperado);
        expect(r.bracosUsados).toEqual(["lexical", "vetor"]);
        expect(r.grafoIndisponivel).toBe(true);
        expect(r.vetorIndisponivel).toBe(false);
      });
    });

    describe("a pergunta não aparece em console nem em erro; falha de banco vira ErroDeRecuperacao", () => {
      it("erro crú dos braços, com a pergunta no texto: vira ErroDeRecuperacao, sem ecoar a pergunta", async () => {
        const h = fabricarRecuperarHibrida({
          embutir: simulada,
          recuperarLexical: async () => {
            throw new Error(SENTINELA);
          },
          recuperarVetor: async () => {
            throw new Error(SENTINELA);
          },
          porta,
        });
        let erro: unknown;
        try {
          await h({ pergunta: SENTINELA, consultaPt: SENTINELA, consultaEn: SENTINELA });
        } catch (e) {
          erro = e;
        }
        expect(erro).toBeInstanceOf(ErroDeRecuperacao);
        const e = erro as Error & { cause?: unknown };
        const visivel = JSON.stringify({
          nome: e.name,
          mensagem: e.message,
          pilha: e.stack,
          causa: e.cause === undefined ? null : String(e.cause),
          campos: Object.entries(e),
        });
        expect(visivel).not.toContain(SENTINELA);
        expect(e.cause).toBeUndefined();
        expect(tudoQueFoiLogado()).not.toContain(SENTINELA);
        // Controle positivo: o espião enxerga o registro (senão o teste acima não provaria nada).
        expect(logs.erro).toHaveBeenCalled();
      });

      it("falha de banco REAL (papel sem execute, 42501) vira ErroDeRecuperacao", async () => {
        const h = fabricarRecuperarHibrida({
          embutir: simulada,
          recuperarLexical: fabricarRecuperar(portaApp),
          recuperarVetor,
          porta: portaApp,
        });
        await expect(
          h({ pergunta: q(0).pergunta, consultaPt: q(0).pergunta, consultaEn: q(0).pergunta }),
        ).rejects.toBeInstanceOf(ErroDeRecuperacao);
        expect(tudoQueFoiLogado()).not.toContain(q(0).pergunta);
      });
    });

    describe("CONTROLE NEGATIVO: embeddings embaralhados perdem para o lexical (instrumento com poder de recusa)", () => {
      it("com o vetor embaralhado, o braço vetorial acha o parágrafo ERRADO no topo", async () => {
        const embaralhada = embaralharConsultas(
          simulada,
          PERGUNTAS.map((q) => q.pergunta),
          SEMENTA_DO_EMBARALHAMENTO,
        );
        const soVetor = fabricarRecuperarHibrida({
          embutir: embaralhada,
          recuperarLexical,
          recuperarVetor,
          porta,
          bracos: soBracoVetor,
        });
        for (const q of PERGUNTAS.slice(0, 4)) {
          const r = await soVetor({
            pergunta: q.pergunta,
            consultaPt: CONSULTA_MUDA,
            consultaEn: CONSULTA_MUDA,
          });
          expect(r.trechos, q.esperado).not.toHaveLength(0);
          // a permutação é sem ponto fixo: o topo é o parágrafo de OUTRA pergunta
          expect(r.trechos[0]?.paragrafoId, q.esperado).not.toBe(q.esperado);
        }
      });

      it("o recall@5 do braço vetorial embaralhado é MENOR que o do lexical; a fusão com ele não supera o lexical", async () => {
        const embaralhada = embaralharConsultas(
          simulada,
          PERGUNTAS.map((q) => q.pergunta),
          SEMENTA_DO_EMBARALHAMENTO,
        );
        const doLexical = await recallAt5(hibrida(simulada, soBracoLexical));
        const doVetorCerto = await recallAt5(hibrida(simulada, soBracoVetor));
        const doVetorEmbaralhado = await recallAt5(
          fabricarRecuperarHibrida({
            embutir: embaralhada,
            recuperarLexical,
            recuperarVetor,
            porta,
            bracos: soBracoVetor,
          }),
        );
        const daFusaoEmbaralhada = await recallAt5(
          fabricarRecuperarHibrida({
            embutir: embaralhada,
            recuperarLexical,
            recuperarVetor,
            porta,
          }),
        );
        // controle positivo: com o vetor CERTO o braço acha tudo (senão o instrumento não mediria nada)
        expect(doVetorCerto).toBe(PERGUNTAS.length);
        // o teste FALHA se o controle ganhar: sem isso, uma medição que aprovasse qualquer braço passaria sem ninguém notar
        expect(doVetorEmbaralhado).toBeLessThan(doLexical);
        expect(daFusaoEmbaralhada).toBeLessThanOrEqual(doLexical);
      });
    });

    describe("embaralharConsultas: o contrato da permutação (o controle negativo é íntegro)", () => {
      const listaDeConsultas = PERGUNTAS.map((x) => x.pergunta);
      const portaQueRegistra = (recebidos: string[][]): PortaDeEmbeddings => ({
        id: "porta-que-registra",
        modelo: "modelo-falso",
        dimensao: 2,
        embutir: async (textos) => {
          recebidos.push([...textos]);
          return {
            ok: true,
            valor: {
              vetores: textos.map(() => [1, 0]),
              uso: { entrada: 1, saida: null, total: 1, origem: "estimado" },
              modelo: "modelo-falso",
            },
          };
        },
      });

      it("consulta conhecida nunca recebe o próprio vetor: permutação SEM ponto fixo, sempre um texto da lista, uma chamada por consulta", async () => {
        const recebidos: string[][] = [];
        const embaralhada = embaralharConsultas(
          portaQueRegistra(recebidos),
          listaDeConsultas,
          SEMENTA_DO_EMBARALHAMENTO,
        );
        const sinal = new AbortController().signal;
        for (const consulta of listaDeConsultas) {
          const r = await embaralhada.embutir([consulta], sinal);
          expect(r.ok).toBe(true);
        }
        expect(recebidos).toHaveLength(listaDeConsultas.length);
        for (const [i, lote] of recebidos.entries()) {
          const alvo = lote[0] as string;
          expect(lote).toHaveLength(1);
          expect(alvo, `a consulta ${i} recebeu o próprio vetor`).not.toBe(listaDeConsultas[i]);
          expect(listaDeConsultas).toContain(alvo);
        }
      });

      it("semente fixa: a mesma permutação em toda execução (reprodutível)", async () => {
        const daPrimeira: string[][] = [];
        const daSegunda: string[][] = [];
        const sinal = new AbortController().signal;
        for (const embaralhada of [
          embaralharConsultas(
            portaQueRegistra(daPrimeira),
            listaDeConsultas,
            SEMENTA_DO_EMBARALHAMENTO,
          ),
          embaralharConsultas(
            portaQueRegistra(daSegunda),
            listaDeConsultas,
            SEMENTA_DO_EMBARALHAMENTO,
          ),
        ]) {
          for (const consulta of listaDeConsultas) await embaralhada.embutir([consulta], sinal);
        }
        expect(daSegunda).toEqual(daPrimeira);
      });

      it("consulta desconhecida recebe o vetor de um texto AO ACASO da lista; lista de uma consulta, um texto fora dela", async () => {
        const recebidos: string[][] = [];
        const embaralhada = embaralharConsultas(
          portaQueRegistra(recebidos),
          listaDeConsultas,
          SEMENTA_DO_EMBARALHAMENTO,
        );
        await embaralhada.embutir(["consulta que não está na lista"], new AbortController().signal);
        expect(recebidos).toHaveLength(1);
        expect(listaDeConsultas).toContain(recebidos[0]?.[0]);

        const deUma: string[][] = [];
        const soUma = embaralharConsultas(
          portaQueRegistra(deUma),
          ["única consulta da lista"],
          SEMENTA_DO_EMBARALHAMENTO,
        );
        await soUma.embutir(["única consulta da lista"], new AbortController().signal);
        expect(deUma).toHaveLength(1);
        expect(deUma[0]?.[0]).not.toBe("única consulta da lista");
      });

      it("achado 3: consultas REPETIDAS são deduplicadas antes da permutação — nenhum texto recebe o próprio vetor", async () => {
        const recebidos: string[][] = [];
        const comRepetida = ["Pilatos", "Herodes", "Pilatos"];
        const embaralhada = embaralharConsultas(
          portaQueRegistra(recebidos),
          comRepetida,
          SEMENTA_DO_EMBARALHAMENTO,
        );
        const sinal = new AbortController().signal;
        await embaralhada.embutir(["Pilatos"], sinal);
        await embaralhada.embutir(["Herodes"], sinal);
        expect(recebidos).toHaveLength(2);
        // com a duplicata removida sobram DOIS textos distintos, e o único derangement deles é a troca: cada consulta
        // recebe o vetor da OUTRA (não o fallback) — isso prende a dedup, não só a propriedade de nunca ser o próprio
        expect(recebidos[0]?.[0], "Pilatos recebeu o próprio vetor").toBe("Herodes");
        expect(recebidos[1]?.[0], "Herodes recebeu o próprio vetor").toBe("Pilatos");
      });

      it("achado 3: lista SEM dois textos distintos usa o fallback declarado, nunca o vetor da própria consulta", async () => {
        const recebidos: string[][] = [];
        const embaralhada = embaralharConsultas(
          portaQueRegistra(recebidos),
          ["Pilatos", "Pilatos"],
          SEMENTA_DO_EMBARALHAMENTO,
        );
        await embaralhada.embutir(["Pilatos"], new AbortController().signal);
        expect(recebidos).toHaveLength(1);
        expect(recebidos[0]?.[0], "a lista duplicada devolveu o vetor correto").not.toBe("Pilatos");
      });
    });

    it("o cenário semeado continua legível: ids semeados intactos (controle de que nada sumiu)", () => {
      expect(ids.integralPublicada).toHaveLength(2);
      expect(fonteHibrida).not.toBe("");
    });
  },
);
