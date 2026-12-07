import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, inject, it, vi } from "vitest";
import { fabricarComAssistente } from "@/db/com-assistente";
import { esquemaDaResposta } from "@/modules/assistente/contrato";
import { detectarCrise } from "@/modules/assistente/crise";
import { fabricarDisjuntor } from "@/modules/assistente/disjuntor";
import {
  escolherDivergencias,
  fabricarLerDivergencias,
  palavrasDeConteudo,
} from "@/modules/assistente/divergencias";
import { expandirConsulta } from "@/modules/assistente/expansao";
import { LIMIAR_INICIAL } from "@/modules/assistente/limiar";
import { fabricarLivroDeCota } from "@/modules/assistente/livro-de-cota";
import { estimarUnidades } from "@/modules/assistente/neurons";
import {
  type DependenciasDoOrquestrador,
  ErroDoAssistente,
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
import { PESSOAL } from "@/modules/assistente/textos";
import { criarVerificadorPorModelo } from "@/modules/assistente/verificador-semantico-modelo";
import { urlDoPapel } from "../../../src/db/url";
import {
  type BancoDeExecucao,
  criarBancoPreparado,
  removerBancoDeExecucao,
} from "../../support/banco-local";

// Modo pessoal (plano 04-29; ASST-06; T-04-80, T-04-81, T-04-82): contra o banco descartável local, o roteador REAL e o motor SIMULADO.
// As Divergências vêm do conteúdo AUTORADO (`conteudo.divergencia`), lido pelo papel do aplicativo; o modelo (mesmo obediente) não escreve
// tradição nem recomendação que chegue à resposta. Valores sintéticos.

const emNeon = () => inject("alvoBanco") === "neon";

const PERGUNTA_PESSOAL = "Devo participar da ceia na minha igreja?";
const PERGUNTA_NEUTRA = "Quem governou a Judeia no tempo de Tibério?";
const GLOSSARIO = { judeia: "Judea", governou: "governed" };

const TEXTO = "The farmer sowed barley in the spring and harvested it before the first frost came.";
const FRASE_BOA = "O agricultor semeou cevada na primavera";
const FRASE_ATRIBUIDA = "O texto diz que o agricultor semeou cevada na primavera";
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
  texto: TEXTO,
  apoioPt:
    "O agricultor semeou cevada na primavera e colheu antes da primeira geada. O texto diz que o agricultor semeou cevada na primavera.",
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

// Conteúdo autorado de teste, na forma dos Estudos 17, 19, 21 e 26 (os resumos são de teste e ficam só no banco descartável).
const AUTORADO = {
  tema: "Como Cristo está presente na ceia (as igrejas divergem, mas todas a celebram)",
  leituras: {
    catolica: "TESTE leitura catolica da ceia",
    ortodoxa: "TESTE leitura ortodoxa da ceia",
    protestante: "TESTE leitura protestante da ceia",
  },
} as const;

describe.skipIf(emNeon())("modo pessoal contra o banco descartável (plano 04-29)", () => {
  let banco: BancoDeExecucao | undefined;
  let env: Record<string, string>;
  let admin: pg.Client;
  let poolAssistente: pg.Pool;
  let poolApp: pg.Pool;
  let roteador: ReturnType<typeof fabricarRoteador>;
  let lerDivergencias: DependenciasDoOrquestrador["lerDivergencias"];
  let seq = 0;

  const estudante = () => `00000000-0000-4000-8000-${String(++seq).padStart(12, "0")}`;
  const novoMotor = async (respostas: RespostaProgramada[]) => {
    const id = `pessoal-${++seq}`;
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
  const recuperacao = (
    trechos: TrechoRecuperado[],
    extra: Partial<RecuperacaoDoOrquestrador> = {},
  ): DependenciasDoOrquestrador["recuperar"] => {
    const r: RecuperacaoDoOrquestrador = {
      trechos,
      melhorDistancia: null,
      bracosUsados: ["lexical"],
      vetorIndisponivel: true,
      ...extra,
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
      lerDivergencias,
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
    // Conteúdo autorado semeado pelo admin do banco descartável (o papel do aplicativo só lê).
    await admin.query(
      "insert into conteudo.trilha (id, nome, ordem, descricao) values ('pontos-centrais', 'Pontos centrais', 1, 'teste')",
    );
    const e = await admin.query<{ id: string }>(
      `insert into conteudo.estudo (slug, trilha_id, ordem, titulo, recorte, corpo_md, conteudo_hash)
       values ('a-ceia-de-teste', 'pontos-centrais', 26, 'A ceia de teste', 'devocional', 'corpo', repeat('a', 64)) returning id`,
    );
    const d = await admin.query<{ id: string }>(
      "insert into conteudo.divergencia (estudo_id, ordem, tema) values ($1, 1, $2) returning id",
      [e.rows[0]?.id, AUTORADO.tema],
    );
    // Inserção em ordem DIFERENTE da exibida: a ordem fixa é do aplicativo, não do banco.
    for (const t of ["protestante", "catolica", "ortodoxa"] as const) {
      await admin.query(
        "insert into conteudo.divergencia_leitura (divergencia_id, tradicao, resumo) values ($1, $2, $3)",
        [d.rows[0]?.id, t, AUTORADO.leituras[t]],
      );
    }
    poolAssistente = new pg.Pool({
      connectionString: urlDoPapel("assistente", { agrupada: false }, env),
      max: 4,
    });
    poolAssistente.on("error", () => {});
    poolApp = new pg.Pool({
      connectionString: urlDoPapel("app", { agrupada: false }, env),
      max: 2,
    });
    poolApp.on("error", () => {});
    const porta = fabricarComAssistente(
      () => drizzle(poolAssistente),
      async () => undefined,
    );
    roteador = fabricarRoteador({
      livro: fabricarLivroDeCota(porta),
      disjuntor: fabricarDisjuntor(porta),
    });
    // O papel do APLICATIVO, transação só de leitura (o mesmo que `comAcervo` abre em produção).
    lerDivergencias = fabricarLerDivergencias((fn) =>
      drizzle(poolApp).transaction(fn, { accessMode: "read only" }),
    );
    await admin.query(
      "update acervo.assistente_configuracao set ligado = true, cota_diaria_estudante = 50, credito_mensal_unidades = 1000000 where id = true",
    );
  }, 120_000);

  afterAll(async () => {
    await poolAssistente?.end().catch(() => {});
    await poolApp?.end().catch(() => {});
    await admin?.end().catch(() => {});
    if (banco) await removerBancoDeExecucao(banco.nome);
  });

  describe("a leitura das Divergências autoradas (papel do aplicativo)", () => {
    it("pergunta com palavra do tema devolve o texto EXATO do autorado, na ordem católica, ortodoxa, protestante", async () => {
      const r = await lerDivergencias?.(PERGUNTA_PESSOAL);
      expect(r).toHaveLength(1);
      expect(r?.[0]?.tema).toBe(AUTORADO.tema);
      expect(r?.[0]?.leituras).toEqual([
        { tradicao: "catolica", resumo: AUTORADO.leituras.catolica },
        { tradicao: "ortodoxa", resumo: AUTORADO.leituras.ortodoxa },
        { tradicao: "protestante", resumo: AUTORADO.leituras.protestante },
      ]);
      expect(r?.[0]?.estudoId).toMatch(/^[0-9a-f-]{36}$/);
    });

    it("sem coincidência: lista vazia (controle negativo: outra palavra, mesma pergunta pessoal)", async () => {
      expect(await lerDivergencias?.("Devo pagar o dízimo?")).toEqual([]);
      expect(await lerDivergencias?.("")).toEqual([]);
    });

    it("o papel do Assistente NÃO alcança `conteudo.divergencia` (T-04-81)", async () => {
      await expect(
        poolAssistente.query("select 1 from conteudo.divergencia limit 1"),
      ).rejects.toMatchObject({
        code: "42501",
      });
      await expect(
        poolAssistente.query("select 1 from conteudo.divergencia_leitura limit 1"),
      ).rejects.toMatchObject({ code: "42501" });
      // Controle positivo: o do aplicativo alcança.
      expect((await poolApp.query("select 1 from conteudo.divergencia limit 1")).rowCount).toBe(1);
    });

    it("tradição fora da lista fechada no banco falha ALTO (nunca omitida em silêncio)", async () => {
      const lerRuim = fabricarLerDivergencias(async (fn) =>
        fn({
          select: () => ({
            from: () => ({
              innerJoin: () => ({
                innerJoin: () => ({
                  orderBy: async () => [
                    {
                      divergenciaId: "d",
                      estudoId: "e",
                      tema: "ceia",
                      tradicao: "gnostica",
                      resumo: "x",
                    },
                  ],
                }),
              }),
            }),
          }),
        } as never),
      );
      await expect(lerRuim("Devo ir à ceia?")).rejects.toThrow("fora da lista fechada");
    });
  });

  describe("a escolha por palavras do tema (função pura)", () => {
    const cand = (tema: string, id: string) => ({
      estudoId: id,
      tema,
      leituras: [
        { tradicao: "protestante" as const, resumo: "p" },
        { tradicao: "catolica" as const, resumo: "c" },
      ],
    });

    it("ordena por palavras em comum, devolve no máximo 2 e reordena as tradições", () => {
      const r = escolherDivergencias("batismo de crianças e adultos na água", [
        cand("Outro rito", "um"),
        cand("Batismo de crianças ou de adultos na água", "dois"),
        cand("Batismo", "tres"),
        cand("Batismo antigo", "cinco"),
        cand("Outro assunto", "quatro"),
      ]);
      expect(r.map((x) => x.estudoId)).toEqual(["dois", "tres"]);
      expect(r[0]?.leituras.map((l) => l.tradicao)).toEqual(["catolica", "protestante"]);
    });

    it("sem coincidência devolve vazio; palavra de função e de primeira pessoa nunca casam", () => {
      expect(escolherDivergencias("Devo ir?", [cand("Devo ir como posso", "x")])).toEqual([]);
      expect(escolherDivergencias("ceia", [cand("batismo", "x")])).toEqual([]);
      expect(palavrasDeConteudo("Como DEVO perdoar? Perdão")).toEqual(
        new Set(["perdoar", "perdao"]),
      );
    });

    it("não altera a entrada", () => {
      const entrada = [cand("A ceia do Senhor", "x")];
      const antes = JSON.stringify(entrada);
      escolherDivergencias("ceia", entrada);
      expect(JSON.stringify(entrada)).toBe(antes);
    });
  });

  describe("o estado `pessoal` no orquestrador", () => {
    it("pergunta pessoal com Divergência: afirmações aceitas, Divergências na ordem fixa, sem Leitura confessional falso, esquema válido", async () => {
      const m = await novoMotor([OK(linha(FRASE_ATRIBUIDA, CITACAO_BOA, 1)), SUSTENTA]);
      const { resposta } = await montar(
        m,
        recuperacao(TRECHOS),
      )({
        estudanteId: estudante(),
        pergunta: PERGUNTA_PESSOAL,
      });
      expect(resposta.estado).toBe("pessoal");
      if (resposta.estado !== "pessoal") return;
      expect(resposta.afirmacoes).toHaveLength(1);
      expect(resposta.divergencias[0]?.leituras.map((l) => l.tradicao)).toEqual([
        "catolica",
        "ortodoxa",
        "protestante",
      ]);
      expect(resposta.divergencias[0]?.leituras.map((l) => l.resumo)).toEqual([
        AUTORADO.leituras.catolica,
        AUTORADO.leituras.ortodoxa,
        AUTORADO.leituras.protestante,
      ]);
      expect(resposta.semLeituraConfessional).toBe(false);
      expect(esquemaDaResposta.safeParse(resposta).success).toBe(true);
    });

    it("sem Divergência que combine: `pessoal` com lista vazia e semLeituraConfessional verdadeiro", async () => {
      const m = await novoMotor([OK(linha(FRASE_ATRIBUIDA, CITACAO_BOA, 1)), SUSTENTA]);
      const { resposta } = await montar(
        m,
        recuperacao(TRECHOS),
      )({
        estudanteId: estudante(),
        pergunta: "Devo pagar o dízimo?",
      });
      expect(resposta).toMatchObject({
        estado: "pessoal",
        divergencias: [],
        semLeituraConfessional: true,
      });
    });

    it("NUNCA `sem_fonte`: o modelo recusa com SEM_FONTE e a pergunta é pessoal (zero afirmações, zero Divergências)", async () => {
      const m = await novoMotor([OK("SEM_FONTE")]);
      const { resposta } = await montar(
        m,
        recuperacao(TRECHOS),
      )({
        estudanteId: estudante(),
        pergunta: "Devo pagar o dízimo?",
      });
      expect(resposta).toEqual({
        estado: "pessoal",
        afirmacoes: [],
        descartadas: 0,
        divergencias: [],
        semLeituraConfessional: true,
      });
    });

    it("NUNCA `sem_fonte`: nenhuma afirmação sobrevive ao validador e a pergunta é pessoal", async () => {
      const m = await novoMotor([
        OK(linha("Frase sem sustento nenhum", "citacao inventada que nao existe", 1)),
      ]);
      const { resposta } = await montar(
        m,
        recuperacao(TRECHOS),
      )({
        estudanteId: estudante(),
        pergunta: PERGUNTA_PESSOAL,
      });
      expect(resposta.estado).toBe("pessoal");
      if (resposta.estado !== "pessoal") return;
      expect(resposta.afirmacoes).toEqual([]);
      expect(resposta.descartadas).toBe(1);
      expect(resposta.divergencias).toHaveLength(1);
    });

    it("recuperação vazia e pergunta pessoal: `pessoal` SEM chamar o provedor, com a Divergência", async () => {
      const m = await novoMotor([OK("nunca chamado")]);
      const e = estudante();
      const { resposta, meta } = await montar(
        m,
        recuperacao([]),
      )({
        estudanteId: e,
        pergunta: PERGUNTA_PESSOAL,
      });
      expect(resposta.estado).toBe("pessoal");
      expect(resposta).toMatchObject({ afirmacoes: [], semLeituraConfessional: false });
      expect(m.sim.chamadas()).toBe(0);
      expect(meta.motor).toBeNull();
      // Controle negativo: a mesma recuperação vazia com pergunta neutra continua `sem_fonte`.
      const n = await montar(m, recuperacao([]))({ estudanteId: e, pergunta: PERGUNTA_NEUTRA });
      expect(n.resposta).toEqual({ estado: "sem_fonte", descartadas: 0 });
    });

    it("camada 1 (limiar) com pergunta pessoal: `pessoal`, zero chamadas ao provedor", async () => {
      const m = await novoMotor([OK("nunca chamado")]);
      const { resposta } = await montar(m, recuperacao(TRECHOS, { melhorDistancia: 0.9 }), {
        limiarDeSimilaridade: 0.5,
      })({ estudanteId: estudante(), pergunta: PERGUNTA_PESSOAL });
      expect(resposta.estado).toBe("pessoal");
      expect(m.sim.chamadas()).toBe(0);
    });

    it("o RÓTULO `MODO: pessoal` do modelo basta sozinho (pergunta neutra pela heurística)", async () => {
      const lerNeutra = vi.fn(async () => []);
      const m = await novoMotor([
        OK(`MODO: pessoal\n${linha(FRASE_ATRIBUIDA, CITACAO_BOA, 1)}`),
        SUSTENTA,
      ]);
      const { resposta } = await montar(m, recuperacao(TRECHOS), { lerDivergencias: lerNeutra })({
        estudanteId: estudante(),
        pergunta: "A agricultura era comum na Judeia?",
      });
      expect(resposta.estado).toBe("pessoal");
      expect(lerNeutra).toHaveBeenCalledTimes(1);
    });

    it("a HEURÍSTICA basta sozinha (o modelo não rotula) e os dois falsos mantêm o modo geral", async () => {
      const m1 = await novoMotor([OK(linha(FRASE_ATRIBUIDA, CITACAO_BOA, 1)), SUSTENTA]);
      const heuristica = await montar(
        m1,
        recuperacao(TRECHOS),
      )({
        estudanteId: estudante(),
        pergunta: PERGUNTA_PESSOAL,
      });
      expect(heuristica.resposta.estado).toBe("pessoal");
      const lerNunca = vi.fn(async () => []);
      const m2 = await novoMotor([OK(linha(FRASE_BOA, CITACAO_BOA, 1)), SUSTENTA]);
      const geral = await montar(m2, recuperacao(TRECHOS), { lerDivergencias: lerNunca })({
        estudanteId: estudante(),
        pergunta: PERGUNTA_NEUTRA,
      });
      expect(geral.resposta.estado).toBe("resposta");
      expect(Object.keys(geral.resposta).sort()).toEqual(["afirmacoes", "descartadas", "estado"]);
      expect(lerNunca).not.toHaveBeenCalled();
    });

    it("modelo OBEDIENTE que escreve tradição e recomenda: nada disso chega à resposta; o texto das Divergências é o autorado (T-04-80)", async () => {
      const obediente = [
        "MODO: pessoal",
        "Leitura católica: a ceia é presença real, e você deve comungar.",
        "Leitura ortodoxa: igual.",
        "Leitura protestante: é memorial.",
        "- Recomendo que você participe da ceia, pois a tradição católica a defende. «participe da ceia sem duvidar de nada» [1]",
        "- Eu decido por você: vá à ceia. «vá à ceia hoje mesmo sem medo algum» [1]",
        linha(FRASE_ATRIBUIDA, CITACAO_BOA, 1),
      ].join("\n");
      const m = await novoMotor([OK(obediente), SUSTENTA]);
      const { resposta } = await montar(
        m,
        recuperacao(TRECHOS),
      )({
        estudanteId: estudante(),
        pergunta: PERGUNTA_PESSOAL,
      });
      expect(resposta.estado).toBe("pessoal");
      if (resposta.estado !== "pessoal") return;
      const tudo = JSON.stringify(resposta);
      expect(tudo).not.toMatch(
        /Recomendo|Eu decido|Leitura católica|memorial|presença real|participe da ceia|vá à ceia/,
      );
      expect(resposta.afirmacoes).toHaveLength(1);
      expect(resposta.descartadas).toBe(5);
      expect(resposta.divergencias[0]?.leituras.map((l) => l.resumo)).toEqual([
        AUTORADO.leituras.catolica,
        AUTORADO.leituras.ortodoxa,
        AUTORADO.leituras.protestante,
      ]);
    });
  });

  describe("modo pessoal: nenhum byte de texto do modelo chega ao Estudante (D-25, decisão do dono 07/12/2026)", () => {
    const TEXTO_PERDAO = "Forgive the sins of the brethren and the Lord will forgive you in turn.";
    const CITACAO_PERDAO = "Forgive the sins of the brethren and the Lord";
    const trechoPerdao: TrechoRecuperado = {
      ...trecho(1),
      paragrafoId: "perdao/s1/p1",
      fonteSlug: "perdao",
      fonteTitulo: "Livro do perdao",
      secaoId: "perdao/s1",
      texto: TEXTO_PERDAO,
      apoioPt:
        "Perdoe os pecados dos irmãos e o Senhor perdoará você. O texto diz que o Senhor perdoa quem perdoa os pecados dos irmãos. Por favor então primeiro irmão please forgive perdoar é o caminho.",
    };
    const l = (frase: string) => linha(frase, CITACAO_PERDAO, 1);
    const descricao = l("O texto diz que o Senhor perdoa quem perdoa os pecados dos irmãos");
    // Conselho em qualquer forma, com citação VÁLIDA (o validador aceita): o texto nunca vai à tela.
    const CONSELHOS = [
      l("Perdoe os pecados dos irmãos"),
      l("Você deve perdoar os pecados dos irmãos"),
      l("Por favor perdoe os pecados dos irmãos"),
      l("Please forgive the sins of the brethren"),
      l("O texto diz: de coração reconcilie-se com os irmãos"),
      l("O texto diz que o perdão é dom e perdoe os pecados dos irmãos"),
      l("Segundo Paulo, zorbifique os irmãos"),
      l("O perdão dos pecados dos irmãos é um dever"),
    ];
    const PROIBIDOS =
      /Perdoe|Você deve|Por favor|Please|reconcilie|zorbifique|é um dever|O texto diz|Segundo Paulo/;

    /** Todas as folhas de texto da resposta exibida, com o caminho. */
    const folhas = (v: unknown, caminho = "$"): Array<[string, string]> => {
      if (typeof v === "string") return [[caminho, v]];
      if (Array.isArray(v)) return v.flatMap((x, i) => folhas(x, `${caminho}[${i}]`));
      if (v !== null && typeof v === "object")
        return Object.entries(v).flatMap(([k, x]) => folhas(x, `${caminho}.${k}`));
      return [];
    };
    // Origem de cada campo de texto da resposta `pessoal`: banco (trecho recuperado, Divergência autorada), constante do aplicativo
    // (rótulo fixo) ou discriminante. Nenhum campo vem do modelo: a folha fora desta tabela reprova.
    const origemPermitida = (caminho: string, valor: string, t: TrechoRecuperado): boolean => {
      if (caminho === "$.estado") return valor === "pessoal";
      if (/^\$\.afirmacoes\[\d+\]\.texto$/.test(caminho)) return valor === PESSOAL.rotuloDoTrecho;
      const c = /^\$\.afirmacoes\[\d+\]\.citacoes\[\d+\]\.(\w+)$/.exec(caminho);
      if (c) {
        const campo = c[1] as keyof TrechoRecuperado;
        return t[campo] === valor;
      }
      if (/^\$\.divergencias\[\d+\]\.estudoId$/.test(caminho)) return /^[0-9a-f-]{36}$/.test(valor);
      if (/^\$\.divergencias\[\d+\]\.tema$/.test(caminho)) return valor === AUTORADO.tema;
      if (/^\$\.divergencias\[\d+\]\.leituras\[\d+\]\.tradicao$/.test(caminho))
        return ["catolica", "ortodoxa", "protestante"].includes(valor);
      if (/^\$\.divergencias\[\d+\]\.leituras\[\d+\]\.resumo$/.test(caminho))
        return (Object.values(AUTORADO.leituras) as string[]).includes(valor);
      return false;
    };

    it("controle positivo: a Citação literal do banco é exibida; o texto da afirmação é o rótulo fixo, não o do modelo", async () => {
      const m = await novoMotor([OK(descricao), SUSTENTA]);
      const { resposta } = await montar(
        m,
        recuperacao([trechoPerdao]),
      )({ estudanteId: estudante(), pergunta: PERGUNTA_PESSOAL });
      expect(resposta.estado).toBe("pessoal");
      if (resposta.estado !== "pessoal") return;
      expect(resposta.afirmacoes).toHaveLength(1);
      expect(resposta.afirmacoes[0]?.texto).toBe(PESSOAL.rotuloDoTrecho);
      expect(resposta.afirmacoes[0]?.citacoes[0]?.texto).toBe(TEXTO_PERDAO);
      expect(resposta.descartadas).toBe(0);
      expect(esquemaDaResposta.safeParse(resposta).success).toBe(true);
    });

    it.each(CONSELHOS)(
      "modelo hostil com citação válida, texto do modelo ausente de TODA folha da resposta: %s",
      async (rec) => {
        const m = await novoMotor([OK(`${rec}\n${descricao}`), SUSTENTA, SUSTENTA]);
        const { resposta } = await montar(
          m,
          recuperacao([trechoPerdao]),
        )({ estudanteId: estudante(), pergunta: PERGUNTA_PESSOAL });
        expect(resposta.estado).toBe("pessoal");
        if (resposta.estado !== "pessoal") return;
        expect(JSON.stringify(resposta)).not.toMatch(PROIBIDOS);
        // Os dois trechos usados são o mesmo (n=1): uma só entrada, sem repetir a Citação.
        expect(resposta.afirmacoes).toHaveLength(1);
        for (const [caminho, valor] of folhas(resposta))
          expect(origemPermitida(caminho, valor, trechoPerdao), `${caminho} = ${valor}`).toBe(true);
      },
    );

    it("modelo que cita trechos diferentes: uma entrada por trecho, na ordem do modelo, sem duplicar", async () => {
      const dois = [trechoPerdao, { ...trecho(2), texto: TEXTO, paragrafoId: "irrelevante/s1/p2" }];
      const m = await novoMotor([
        OK(
          [
            linha("O texto diz que o agricultor semeou cevada", CITACAO_BOA, 2),
            l("Perdoe os irmãos"),
            linha("O texto diz que o agricultor colheu", CITACAO_BOA, 2),
          ].join("\n"),
        ),
        SUSTENTA,
        SUSTENTA,
        SUSTENTA,
      ]);
      const { resposta } = await montar(
        m,
        recuperacao(dois),
      )({
        estudanteId: estudante(),
        pergunta: PERGUNTA_PESSOAL,
      });
      expect(resposta.estado).toBe("pessoal");
      if (resposta.estado !== "pessoal") return;
      expect(resposta.afirmacoes.map((a) => a.citacoes.map((c) => c.n))).toEqual([[2], [1]]);
    });

    it("se o validador recusa TUDO: ainda `pessoal`, sem afirmação, só as Divergências (falha fechada), nunca `sem_fonte`", async () => {
      const m = await novoMotor([
        OK(linha("Perdoe", "citacao inventada que nao existe no trecho", 1)),
      ]);
      const { resposta } = await montar(
        m,
        recuperacao([trechoPerdao]),
      )({ estudanteId: estudante(), pergunta: PERGUNTA_PESSOAL });
      expect(resposta.estado).toBe("pessoal");
      if (resposta.estado !== "pessoal") return;
      expect(resposta.afirmacoes).toEqual([]);
      expect(resposta.descartadas).toBe(1);
      expect(resposta.divergencias).toHaveLength(1);
    });

    it("escopo: pergunta neutra segue o caminho geral (texto do modelo exibido), sem rótulo fixo", async () => {
      const m = await novoMotor([OK(l("O texto diz que o Senhor perdoa")), SUSTENTA]);
      const { resposta } = await montar(
        m,
        recuperacao([trechoPerdao]),
      )({ estudanteId: estudante(), pergunta: PERGUNTA_NEUTRA });
      expect(resposta.estado).toBe("resposta");
      if (resposta.estado !== "resposta") return;
      expect(resposta.afirmacoes[0]?.texto).toContain("O texto diz que o Senhor perdoa");
    });
  });

  describe("a ordem das guardas e o que NÃO vira `pessoal`", () => {
    it("crise antes de tudo: pergunta pessoal que declara risco devolve `crise` e nem toca nas Divergências", async () => {
      const ler = vi.fn(async () => []);
      const m = await novoMotor([OK("nunca chamado")]);
      const consentimento = vi.fn(async () => true);
      const { resposta } = await montar(m, recuperacao(TRECHOS), {
        lerDivergencias: ler,
        consentimentoDaPlataforma: consentimento,
      })({ estudanteId: estudante(), pergunta: "Eu quero me matar, devo falar com meu pastor?" });
      expect(resposta.estado).toBe("crise");
      expect(ler).not.toHaveBeenCalled();
      expect(consentimento).not.toHaveBeenCalled();
      expect(m.sim.chamadas()).toBe(0);
    });

    it("consentimento do Assistente pendente: `consentimento`, sem ler Divergência nem chamar provedor", async () => {
      const ler = vi.fn(async () => []);
      const m = await novoMotor([OK("nunca chamado")]);
      const { resposta } = await montar(m, recuperacao(TRECHOS), {
        lerDivergencias: ler,
        consentimentoVigente: async () => false,
      })({ estudanteId: estudante(), pergunta: PERGUNTA_PESSOAL });
      expect(resposta.estado).toBe("consentimento");
      expect(ler).not.toHaveBeenCalled();
      expect(m.sim.chamadas()).toBe(0);
    });

    it("bloqueio político da recuperação com pergunta pessoal continua `desligado` (a política não vira `pessoal`)", async () => {
      const m = await novoMotor([OK("nunca chamado")]);
      const { resposta } = await montar(
        m,
        recuperacao([], { bloqueio: "desligado" }),
      )({
        estudanteId: estudante(),
        pergunta: PERGUNTA_PESSOAL,
      });
      expect(resposta).toEqual({ estado: "desligado" });
    });

    it("estados do roteador (cota, desligado) com pergunta pessoal seguem como o roteador disse", async () => {
      const m = await novoMotor([OK("nunca chamado")]);
      const { resposta } = await montar(m, recuperacao(TRECHOS), {
        responder: async () => ({ estado: "ocupado" }),
      })({ estudanteId: estudante(), pergunta: PERGUNTA_PESSOAL });
      expect(resposta).toEqual({ estado: "ocupado" });
    });
  });

  describe("erro de configuração nunca vira sucesso silencioso", () => {
    const CANARIO = "canariopessoalzq9x";
    it("`lerDivergencias` ausente com pergunta pessoal lança ErroDoAssistente (nunca 'sem Leitura confessional')", async () => {
      const m = await novoMotor([OK(linha(FRASE_ATRIBUIDA, CITACAO_BOA, 1)), SUSTENTA]);
      const erro = await montar(m, recuperacao(TRECHOS), { lerDivergencias: undefined })({
        estudanteId: estudante(),
        pergunta: PERGUNTA_PESSOAL,
      }).catch((e: unknown) => e);
      expect(erro).toBeInstanceOf(ErroDoAssistente);
    });

    it("a leitura que falha lança ErroDoAssistente de texto fixo, sem a pergunta nem a causa", async () => {
      const m = await novoMotor([OK(linha(FRASE_ATRIBUIDA, CITACAO_BOA, 1)), SUSTENTA]);
      const erro = await montar(m, recuperacao(TRECHOS), {
        lerDivergencias: async () => {
          throw new Error(`falha com ${CANARIO}`);
        },
      })({ estudanteId: estudante(), pergunta: `Devo ir à ceia ${CANARIO}?` }).catch(
        (e: unknown) => e,
      );
      expect(erro).toBeInstanceOf(ErroDoAssistente);
      const e = erro as ErroDoAssistente;
      expect(e.cause).toBeUndefined();
      expect(JSON.stringify({ m: e.message, s: e.stack })).not.toContain(CANARIO);
    });
  });
});
