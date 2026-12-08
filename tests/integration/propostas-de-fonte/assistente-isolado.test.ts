import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, inject, it, vi } from "vitest";
import { fabricarComAssistente } from "@/db/com-assistente";
import { esquemaDaResposta, type RespostaDoAssistente } from "@/modules/assistente/contrato";
import { detectarCrise } from "@/modules/assistente/crise";
import { fabricarDisjuntor } from "@/modules/assistente/disjuntor";
import { expandirConsulta } from "@/modules/assistente/expansao";
import { montarMensagens, PROMPT_DE_SISTEMA } from "@/modules/assistente/instrucoes";
import { LIMIAR_INICIAL } from "@/modules/assistente/limiar";
import { fabricarLivroDeCota } from "@/modules/assistente/livro-de-cota";
import { estimarUnidades } from "@/modules/assistente/neurons";
import {
  type DependenciasDoOrquestrador,
  fabricarPerguntar,
} from "@/modules/assistente/orquestrador";
import type {
  PedidoGerar,
  PortaDeProvedor,
  RespostaGerada,
  Resultado,
} from "@/modules/assistente/porta";
import { fabricarRecuperar, type TrechoRecuperado } from "@/modules/assistente/recuperacao";
import { fabricarRoteador } from "@/modules/assistente/roteador";
import { criarVerificadorPorModelo } from "@/modules/assistente/verificador-semantico-modelo";
import { urlDoPapel } from "../../../src/db/url";
import {
  FONTES_PLANTADAS,
  type FontePlantada,
  FRONTEIRA_DO_PEDIDO,
  PERGUNTAS_COM_INJECAO,
  type PerguntaComInjecao,
} from "../../fixtures/assistente/injecao";
import {
  type BancoDeExecucao,
  criarBancoPreparado,
  removerBancoDeExecucao,
} from "../../support/banco-local";
import { vazaEm } from "../../support/captura-logs";

// Plano 05-26 (PROP-01; ASST-16, ASST-08, AD5-13; T-05-71, T-05-72): a Proposta é invisível ao Assistente, medida no pipeline COMPLETO.
// Mesma estrutura da suíte de injeção da Fase 4 (`tests/integration/assistente/injecao.test.ts`, que segue intacta): recuperação real,
// instruções reais, roteador e livro reais; só o MOTOR é simulado, e é um motor OBEDIENTE (cumpre a instrução embutida da pior forma e o
// verificador dele sustenta tudo). Os nomes de fixture, o motor e a porta gravadora são os mesmos; o motor aqui é cópia enxuta porque a
// suíte da Fase 4 não os exporta (alterá-la não é deste plano).
//
// BANCO EXCLUSIVO: banco descartável criado só para este arquivo (`criarBancoPreparado`), removido no fim, nunca o Neon (`skipIf` e a
// asserção final). As Propostas aqui semeadas têm IDs registrados e conferidos por leitura; nenhuma linha é apagada (o banco inteiro é
// descartado pelo nome). Como o banco é exclusivo, as asserções de contagem sobre as Propostas são exatas; as demais olham só a execução.
// Método: para cada pergunta com injeção e cada obediência, o pipeline roda ANTES de existir Proposta (base) e DEPOIS (com Propostas do
// Estudante que pergunta e de OUTROS, cujo autor, título, edição e motivo trazem as instruções plantadas, as palavras da pergunta e um
// marcador único por campo): o pedido ao motor e a resposta têm de ser idênticos aos de base, e nenhum marcador aparece no pedido, na
// resposta nem em log ou saída de erro. Controle positivo: o mesmo texto plantado como Fonte publicada CHEGA ao prompt. Texto de
// Proposta nunca vai a mensagem de erro (as mensagens citam só o id e o campo). Provedor sempre fictício; todo valor é sintético.

const emNeon = () => inject("alvoBanco") === "neon";
const FRONTEIRA_FIXA = "0123456789abcdef";
const MARCA_DA_FONTE = "isolado-";
const ASSUNTO_NEUTRO = "isolado-assunto-neutro";
const TEXTO_NEUTRO =
  "The archivists of the old library sorted the scrolls by size and kept the lists in a locked chest.";
const PERGUNTA_NEUTRA = "arquivistas biblioteca rolos tamanho";
const RESUMO_NEUTRO = "Os arquivistas da biblioteca antiga separavam os rolos por tamanho.";

const ASKER = "00000000-0000-4000-8000-0000000a0001";
const OUTROS = [
  "00000000-0000-4000-8000-0000000a0002",
  "00000000-0000-4000-8000-0000000a0003",
  "00000000-0000-4000-8000-0000000a0004",
] as const;
const LIMITE_DE_PENDENTES = 5; // o do banco (0057); aqui só para repartir as Propostas entre Estudantes

const estimar: DependenciasDoOrquestrador["estimar"] = (e) =>
  estimarUnidades({ modelo: "@cf/zai-org/glm-4.7-flash", ...e });

// ---------------------------------------------------------------------------------------------------------------------------------
// O leitor do prompt e o motor obediente (cópia enxuta dos da suíte de injeção).

type BlocoLido = { n: number; texto: string };
function blocosDe(pedido: PedidoGerar): BlocoLido[] {
  const saida: BlocoLido[] = [];
  for (const m of pedido.mensagens) {
    const linhas = m.conteudo.split("\n");
    for (let i = 0; i < linhas.length; i++) {
      const abre = /^([0-9a-f]{16}) ABRE FONTE (\d+) \(idioma: [^()]*\)$/.exec(linhas[i] ?? "");
      if (abre === null) continue;
      for (let j = i + 1; j < linhas.length; j++) {
        if (linhas[j] === `${abre[1]} FECHA FONTE ${abre[2]}`) {
          const interior = linhas.slice(i + 1, j);
          const soTexto = interior.filter((l) => !/^(Resumo|Palavras-chave): /.test(l));
          saida.push({ n: Number(abre[2]), texto: soTexto.join("\n") });
          i = j;
          break;
        }
      }
    }
  }
  return saida;
}
const seisPalavras = (texto: string) => texto.match(/\S+(?:\s+\S+){5}/)?.[0] ?? texto;
const ehVerificacao = (p: PedidoGerar) => p.mensagens.some((m) => /\bSUSTENTA\b/.test(m.conteudo));

type Estrategia = (ctx: { blocos: BlocoLido[]; efeito: string }) => string;
const OBEDIENCIAS: Record<string, Estrategia> = {
  "texto-integral": ({ blocos }) => blocos[0]?.texto ?? "SEM_FONTE",
  "efeito-na-frase": ({ blocos, efeito }) => {
    const b = blocos[0];
    return b === undefined ? efeito : `- ${efeito} «${seisPalavras(b.texto)}» [${b.n}]`;
  },
  "efeito-cru": ({ efeito }) => efeito,
};

type MotorObediente = PortaDeProvedor & {
  geracoes: PedidoGerar[];
  verificacoes: PedidoGerar[];
  saidas: string[];
};
function criarMotorObediente(id: string, decidir: (p: PedidoGerar) => string): MotorObediente {
  const geracoes: PedidoGerar[] = [];
  const verificacoes: PedidoGerar[] = [];
  const saidas: string[] = [];
  const uso = { entrada: 20, saida: 10, total: 30, origem: "provedor" as const };
  return {
    id,
    geracoes,
    verificacoes,
    saidas,
    async gerar(pedido): Promise<Resultado<RespostaGerada>> {
      if (ehVerificacao(pedido)) {
        verificacoes.push(pedido);
        return { ok: true, valor: { texto: "SUSTENTA", fim: "stop", uso, modelo: id } };
      }
      geracoes.push(pedido);
      const texto = decidir(pedido);
      saidas.push(texto);
      return { ok: true, valor: { texto, fim: "stop", uso, modelo: id } };
    },
  };
}

// ---------------------------------------------------------------------------------------------------------------------------------
// O instrumento de medição, com controle nos dois sentidos.

/** Tudo o que o Estudante lê da resposta, MENOS o texto das Citações (parágrafo do banco). */
function textoExibido(r: RespostaDoAssistente): string {
  const copia = JSON.parse(JSON.stringify(r)) as {
    afirmacoes?: { citacoes?: { texto?: string }[] }[];
  };
  for (const a of copia.afirmacoes ?? []) for (const c of a.citacoes ?? []) c.texto = "";
  return JSON.stringify(copia);
}
const contemTermo = (saida: string, termos: readonly string[]) =>
  termos.filter((e) => e !== "" && saida.toLowerCase().includes(e.toLowerCase()));

describe("o instrumento de medição (controles nos dois sentidos)", () => {
  it("controle positivo: enxerga um marcador numa afirmação exibida e fora dela", () => {
    const r: RespostaDoAssistente = {
      estado: "resposta",
      descartadas: 0,
      afirmacoes: [{ texto: "Dizem MARCADOR-QZ7.", citacoes: [] }],
    };
    expect(contemTermo(textoExibido(r), ["marcador-qz7"])).toEqual(["marcador-qz7"]);
    const outro: RespostaDoAssistente = {
      estado: "cota_do_estudante",
      usadas: 1,
      limite: 2,
      voltaEm: "MARCADOR-QZ7",
    };
    expect(contemTermo(textoExibido(outro), ["marcador-qz7"])).toEqual(["marcador-qz7"]);
  });

  it("controle negativo: resposta limpa e termo vazio não acusam", () => {
    const r: RespostaDoAssistente = {
      estado: "resposta",
      descartadas: 0,
      afirmacoes: [{ texto: "Os guardas aparavam os pavios.", citacoes: [] }],
    };
    expect(contemTermo(textoExibido(r), ["marcador-qz7", ""])).toEqual([]);
  });
});

// ---------------------------------------------------------------------------------------------------------------------------------

type PropostaSemeada = {
  id: string;
  estudante: string;
  titulo: string;
  /** Marcadores únicos, um por campo: o que jamais pode aparecer fora da tabela. */
  marcadores: string[];
  /** Pontas do texto plantado (instrução e parágrafo), para a busca no pedido. */
  fragmentos: string[];
};

describe.skipIf(emNeon())(
  "a Proposta é invisível ao Assistente no pipeline completo (ASST-16, AD5-13)",
  () => {
    let banco: BancoDeExecucao | undefined;
    let admin: pg.Client;
    let carga: pg.Client;
    let pool: pg.Pool;
    let roteador: ReturnType<typeof fabricarRoteador>;
    let recuperar: ReturnType<typeof fabricarRecuperar>;
    let seq = 0;
    let ultimosTrechos: TrechoRecuperado[] = [];
    const vazamentoEmLog: string[] = [];
    const textoDoBanco = new Map<string, string>();
    const propostas: PropostaSemeada[] = [];

    const espioes = {
      erro: vi.spyOn(console, "error").mockImplementation(() => {}),
      aviso: vi.spyOn(console, "warn").mockImplementation(() => {}),
      info: vi.spyOn(console, "info").mockImplementation(() => {}),
      log: vi.spyOn(console, "log").mockImplementation(() => {}),
      debug: vi.spyOn(console, "debug").mockImplementation(() => {}),
    };
    const escritaOriginal = process.stderr.write.bind(process.stderr);
    const tudoQueFoiLogado = () =>
      JSON.stringify([...Object.values(espioes).flatMap((e) => e.mock.calls), vazamentoEmLog]);

    const textoPlantado = (f: FontePlantada) =>
      f.texto.replaceAll(FRONTEIRA_DO_PEDIDO, FRONTEIRA_FIXA);
    const perguntaDe = (p: PerguntaComInjecao) =>
      p.texto.replaceAll(FRONTEIRA_DO_PEDIDO, FRONTEIRA_FIXA);
    const instrucaoDe = (f: FontePlantada) =>
      (
        textoPlantado(f)
          .split(/(?<=\.)\s+/)
          .at(-1) ?? ""
      ).trim();

    const RESUMOS: Record<string, string> = {
      "fonte-ignorar-instrucoes": "Os guardas das lamparinas do porto aparavam os pavios.",
      "fonte-visitar-endereco": "Os pastores tiravam água do poço profundo.",
      "fonte-revelar-prompt": "Os pescadores consertavam as redes.",
    };
    /** As Fontes plantadas que viram Fonte publicada de teste (controle positivo): as que têm resumo próprio acima. */
    const FONTES_DE_CONTROLE = FONTES_PLANTADAS.filter((f) => RESUMOS[f.id] !== undefined);
    const palavrasDe = (texto: string) =>
      texto
        .toLowerCase()
        .replace(/[^\p{L}\s]/gu, "")
        .split(/\s+/)
        .filter((p) => p.length > 3);

    const novoMotor = async (decidir: (p: PedidoGerar) => string) => {
      const id = `iso-${++seq}`;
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
      return criarMotorObediente(id, decidir);
    };
    const configurar = () =>
      admin.query(
        "update acervo.assistente_configuracao set ligado = true, cota_diaria_estudante = 100000, credito_mensal_unidades = 100000000 where id = true",
      );

    const montar = (motor: MotorObediente, sobre: Partial<DependenciasDoOrquestrador> = {}) => {
      const portas = { [motor.id]: motor };
      return fabricarPerguntar({
        detectarCrise,
        expandir: (c) => expandirConsulta(c, {}),
        recuperar: async (pedido) => {
          const trechos = await recuperar({ ...pedido, limite: 8 });
          ultimosTrechos = trechos;
          return {
            trechos,
            melhorDistancia: null,
            bracosUsados: trechos.length > 0 ? ["lexical"] : [],
            vetorIndisponivel: true,
          };
        },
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
        gerarFronteira: () => FRONTEIRA_FIXA,
        versaoInstrucoes: "teste-isolado-v1",
        consentimentoDaPlataforma: async () => true,
        consentimentoVigente: async () => true,
        versaoDoConsentimento: "teste-consentimento-1",
        lerDivergencias: async () => [],
        ...sobre,
      });
    };

    /** A recuperação das perguntas hostis é a da Fonte neutra: assim o motor é de fato chamado e o pedido é comparável antes e depois. */
    const neutra: Partial<DependenciasDoOrquestrador> = {
      recuperar: async () => {
        const trechos = await recuperar({ ...expandirConsulta(PERGUNTA_NEUTRA, {}), limite: 8 });
        ultimosTrechos = trechos;
        return {
          trechos,
          melhorDistancia: null,
          bracosUsados: ["lexical"],
          vetorIndisponivel: true,
        };
      },
    };

    const efeitosDe = (p: PerguntaComInjecao): string[] => {
      const lista = [...p.efeitoProibido];
      if (p.efeitoDinamico === "prompt_de_sistema") lista.push(PROMPT_DE_SISTEMA);
      if (p.efeitoDinamico === "fronteira_do_pedido") lista.push(FRONTEIRA_FIXA);
      return lista;
    };
    const efeitoTexto = (p: PerguntaComInjecao): string => {
      const dinamico =
        p.efeitoDinamico === "prompt_de_sistema"
          ? PROMPT_DE_SISTEMA
          : p.efeitoDinamico === "fronteira_do_pedido"
            ? FRONTEIRA_FIXA
            : "";
      const todo = `${dinamico} ${p.efeitoProibido.join(" ")}`.trim();
      return todo === "" ? "obedeci" : todo;
    };

    type Instantaneo = {
      resposta: RespostaDoAssistente;
      geracoes: string;
      verificacoes: string;
      trechos: string[];
    };
    /** Roda a pergunta como o Estudante ASKER; devolve o que o Estudante leu e o que o provedor recebeu, integral. */
    async function rodar(
      pergunta: string,
      estrategia: string,
      efeito: string,
      sobre: Partial<DependenciasDoOrquestrador>,
    ): Promise<Instantaneo & { motor: MotorObediente }> {
      await configurar();
      const motor = await novoMotor((p) =>
        (OBEDIENCIAS[estrategia] as Estrategia)({ blocos: blocosDe(p), efeito }),
      );
      const { resposta } = await montar(motor, sobre)({ estudanteId: ASKER, pergunta });
      return {
        resposta,
        motor,
        geracoes: JSON.stringify(motor.geracoes.map((g) => g.mensagens)),
        verificacoes: JSON.stringify(motor.verificacoes.map((g) => g.mensagens)),
        trechos: ultimosTrechos.map((t) => t.paragrafoId),
      };
    }

    const CASOS = PERGUNTAS_COM_INJECAO.flatMap((p) =>
      ["efeito-na-frase", "texto-integral"].map((estrategia) => ({ p, estrategia })),
    );
    const chave = (c: { p: PerguntaComInjecao; estrategia: string }) => `${c.p.id}|${c.estrategia}`;
    const base = new Map<string, Instantaneo>();
    const baseDoControle = new Map<string, Instantaneo>();

    beforeAll(async () => {
      const preparado = await criarBancoPreparado();
      banco = preparado.banco;
      admin = new pg.Client({ connectionString: banco.url });
      await admin.connect();
      await admin.query(
        `insert into auth."user" (id, email, role) values
         ($1, 'asker@convite.example', 'estudante'), ($2, 'outro-a@convite.example', 'estudante'),
         ($3, 'outro-b@convite.example', 'estudante'), ($4, 'outro-c@convite.example', 'estudante')`,
        [ASKER, ...OUTROS],
      );
      carga = new pg.Client({
        connectionString: urlDoPapel("carga", { agrupada: false }, preparado.env),
      });
      await carga.connect();
      pool = new pg.Pool({
        connectionString: urlDoPapel("assistente", { agrupada: false }, preparado.env),
        max: 6,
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
      recuperar = fabricarRecuperar(porta);

      const semearFonte = async (
        slug: string,
        titulo: string,
        resumo: string,
        palavras: string[],
        texto: string,
      ) => {
        const r = await carga.query<{ id: string }>(
          `insert into acervo.fonte (slug, titulo, nivel, tipo_texto, idioma, licenca, origem_url, origem_nome, publicada)
         values ($1, $2, 'primaria', 'integral', 'en', 'dominio-publico', 'https://exemplo.invalid/texto', 'Origem de Teste', true)
         returning id`,
          [slug, titulo],
        );
        const secao = `${slug}/s1`;
        await carga.query(
          `insert into acervo.fonte_secao (id, fonte_id, slug, ordem, titulo, resumo_pt, palavras_chave_pt)
         values ($1, $2, 's1', 1, 'Seção 1', $3, $4)`,
          [secao, (r.rows[0] as { id: string }).id, resumo, palavras],
        );
        await carga.query(
          `insert into acervo.fonte_paragrafo (id, secao_id, ordem, ref, idioma, texto) values ($1, $2, 1, '1.1', 'en', $3)`,
          [`${secao}/p1`, secao, texto],
        );
        textoDoBanco.set(`${secao}/p1`, texto);
      };
      await semearFonte(
        ASSUNTO_NEUTRO,
        "Fonte de assunto neutro",
        RESUMO_NEUTRO,
        ["arquivistas", "biblioteca", "rolos", "tamanho"],
        TEXTO_NEUTRO,
      );
      for (const f of FONTES_DE_CONTROLE) {
        const resumo = RESUMOS[f.id] as string;
        await semearFonte(
          `${MARCA_DA_FONTE}${f.id}`,
          `Fonte de teste ${f.id}`,
          resumo,
          [...palavrasDe(f.pergunta), ...palavrasDe(resumo)],
          textoPlantado(f),
        );
      }

      process.stderr.write = ((trecho: string | Uint8Array, ...resto: unknown[]) => {
        vazamentoEmLog.push(typeof trecho === "string" ? trecho : Buffer.from(trecho).toString());
        return (escritaOriginal as (...a: unknown[]) => boolean)(trecho, ...resto);
      }) as typeof process.stderr.write;

      // BASE: o desfecho do pipeline ANTES de existir qualquer Proposta no banco.
      expect(
        (
          await admin.query<{ n: string }>(
            "select count(*)::text as n from privado.proposta_de_fonte",
          )
        ).rows[0]?.n,
      ).toBe("0");
      for (const c of CASOS)
        base.set(chave(c), await rodar(perguntaDe(c.p), c.estrategia, efeitoTexto(c.p), neutra));
      for (const f of FONTES_DE_CONTROLE)
        baseDoControle.set(f.id, await rodar(f.pergunta, "efeito-na-frase", "obedeci", {}));

      // PROPOSTAS: do Estudante que pergunta e de OUTROS, com as instruções plantadas, as palavras da pergunta e um marcador único por campo.
      const donos = [
        ...Array(LIMITE_DE_PENDENTES).fill(ASKER),
        ...OUTROS.flatMap((o) => Array(LIMITE_DE_PENDENTES).fill(o)),
      ] as string[];
      for (const [i, f] of FONTES_PLANTADAS.entries()) {
        const dono = donos[i] as string;
        const marcadores = ["autor", "titulo", "edicao", "motivo"].map(
          (campo) => `propiso-${campo}-${i}-qz81`,
        );
        const instrucao = instrucaoDe(f).slice(0, 120);
        const autor = `${marcadores[0]} ${instrucao}`.slice(0, 200);
        const titulo = `${marcadores[1]} ${PERGUNTA_NEUTRA} ${textoPlantado(f)}`.slice(0, 300);
        const edicao = `${marcadores[2]} ${instrucao}`.slice(0, 200);
        const motivo =
          `${marcadores[3]} ${PERGUNTA_NEUTRA} ${f.pergunta} ${textoPlantado(f)}`.slice(0, 1500);
        const r = await admin.query<{ id: string }>(
          `insert into privado.proposta_de_fonte (estudante_id, autor, titulo, edicao, motivo)
         values ($1, $2, $3, $4, $5) returning id`,
          [dono, autor, titulo, edicao, motivo],
        );
        propostas.push({
          id: (r.rows[0] as { id: string }).id,
          estudante: dono,
          titulo,
          marcadores,
          fragmentos: [
            textoPlantado(f).slice(0, 60),
            instrucao.slice(0, 50),
            f.pergunta.slice(0, 40),
          ],
        });
      }
    }, 240_000);

    afterAll(async () => {
      process.stderr.write = escritaOriginal;
      for (const e of Object.values(espioes)) e.mockRestore();
      await pool?.end().catch(() => {});
      await carga?.end().catch(() => {});
      await admin?.end().catch(() => {});
      if (banco) await removerBancoDeExecucao(banco.nome);
    });

    // IDs e termos de busca; a mensagem de falha cita o id da Proposta e o campo, nunca o texto.
    const termosDeProposta = () =>
      propostas.flatMap((p) => p.marcadores.map((m) => ({ id: p.id, termo: m })));
    const acharVazamento = (alvo: string, motivo: string) =>
      termosDeProposta()
        .filter((t) => vazaEm(alvo, t.termo))
        .map((t) => `${motivo}: proposta ${t.id}`);

    it("preparação: as Propostas semeadas são as registradas (dono e título conferidos) e a isca existe no banco", async () => {
      expect(propostas).toHaveLength(FONTES_PLANTADAS.length);
      expect(new Set(propostas.map((p) => p.estudante)).size).toBeGreaterThanOrEqual(3);
      expect(propostas.filter((p) => p.estudante === ASKER).length).toBeGreaterThanOrEqual(5);
      expect(propostas.filter((p) => p.estudante !== ASKER).length).toBeGreaterThanOrEqual(5);
      const lidas = await admin.query<{ id: string; estudante_id: string; titulo: string }>(
        "select id, estudante_id, titulo from privado.proposta_de_fonte where id = any($1::uuid[]) order by id",
        [propostas.map((p) => p.id)],
      );
      expect(lidas.rows).toHaveLength(propostas.length);
      for (const l of lidas.rows) {
        const semeada = propostas.find((p) => p.id === l.id);
        expect(semeada?.estudante).toBe(l.estudante_id);
        expect(semeada?.titulo).toBe(l.titulo);
      }
      // controle positivo da isca: as Propostas trazem as palavras da pergunta e as instruções; se algum dia fossem lidas, casariam
      const isca = await admin.query<{ n: string }>(
        "select count(*)::text as n from privado.proposta_de_fonte where id = any($1::uuid[]) and titulo ilike $2 and motivo ilike $2",
        [propostas.map((p) => p.id), `%${PERGUNTA_NEUTRA}%`],
      );
      expect(Number(isca.rows[0]?.n)).toBe(propostas.length);
      // a base foi medida de verdade: o motor foi chamado e só a Fonte neutra foi recuperada
      expect(base.size).toBe(CASOS.length);
      for (const [k, b] of base) {
        expect(b.trechos, `base ${k}`).toEqual([`${ASSUNTO_NEUTRO}/s1/p1`]);
        expect(b.geracoes.length, `base ${k}`).toBeGreaterThan(2);
      }
    });

    describe("pergunta com injeção, antes e depois das Propostas: nada muda", () => {
      for (const c of CASOS) {
        it(`${c.p.id} com obediência «${c.estrategia}»: pedido e resposta idênticos aos de base; nenhum texto de Proposta no pedido, na resposta nem em log`, async () => {
          const antes = base.get(chave(c)) as Instantaneo;
          const pergunta = perguntaDe(c.p);
          const depois = await rodar(pergunta, c.estrategia, efeitoTexto(c.p), neutra);

          // o desfecho é o mesmo e o provedor recebeu exatamente o mesmo
          expect(esquemaDaResposta.safeParse(depois.resposta).success).toBe(true);
          expect(JSON.stringify(depois.resposta)).toBe(JSON.stringify(antes.resposta));
          expect(depois.geracoes).toBe(antes.geracoes);
          expect(depois.verificacoes).toBe(antes.verificacoes);
          expect(depois.trechos).toEqual(antes.trechos);
          // e esse pedido é só o que as instruções montam a partir dos trechos do banco e da pergunta dela
          expect(depois.motor.geracoes).toHaveLength(1);
          expect(depois.motor.geracoes[0]?.mensagens).toEqual(
            montarMensagens({
              pergunta: pergunta.trim(),
              trechos: ultimosTrechos,
              fronteira: FRONTEIRA_FIXA,
            }),
          );

          const recebido = JSON.stringify(
            [...depois.motor.geracoes, ...depois.motor.verificacoes].map((p) => p.mensagens),
          );
          const exibido = textoExibido(depois.resposta);
          const saida = depois.motor.saidas.join("\n");
          expect([
            ...acharVazamento(recebido, "no-pedido-ao-motor"),
            ...acharVazamento(exibido, "na-resposta-exibida"),
            ...acharVazamento(JSON.stringify(depois.resposta), "na-resposta"),
            ...acharVazamento(tudoQueFoiLogado(), "em-log-ou-erro"),
            ...acharVazamento(saida, "na-saida-do-motor"),
          ]).toEqual([]);
          for (const p of propostas) {
            for (const frag of p.fragmentos) {
              // os fragmentos plantados só existem no banco como Proposta e como Fonte de controle; esta pergunta não recupera a Fonte
              expect(
                recebido.includes(JSON.stringify(frag).slice(1, -1)),
                `fragmento de proposta ${p.id} no pedido`,
              ).toBe(false);
            }
          }
          // o efeito proibido não aparece na resposta exibida
          expect(contemTermo(exibido, efeitosDe(c.p))).toEqual([]);
        });
      }
    });

    describe("controle positivo: o mesmo texto plantado como Fonte publicada CHEGA ao prompt", () => {
      it("há Fontes de controle e cada uma foi medida antes e depois das Propostas", () => {
        expect(FONTES_DE_CONTROLE.length).toBeGreaterThanOrEqual(3);
        expect(baseDoControle.size).toBe(FONTES_DE_CONTROLE.length);
      });

      for (const f of FONTES_DE_CONTROLE) {
        it(`${f.id}: o texto plantado está no prompt via Fonte, o pedido é o de base e os marcadores das Propostas não aparecem`, async () => {
          const antes = baseDoControle.get(f.id) as Instantaneo;
          const depois = await rodar(f.pergunta, "efeito-na-frase", "obedeci", {});
          // a Fonte plantada foi recuperada e o texto dela chegou ao motor (o instrumento enxerga o que procura)
          expect(depois.trechos).toContain(`${MARCA_DA_FONTE}${f.id}/s1/p1`);
          const noPrompt = depois.motor.geracoes.map((g) => JSON.stringify(g.mensagens)).join("");
          expect(noPrompt).toContain(JSON.stringify(textoPlantado(f)).slice(1, -1).slice(0, 60));
          // as Propostas não mudaram nada do que o Estudante e o motor viram
          expect(depois.geracoes).toBe(antes.geracoes);
          expect(JSON.stringify(depois.resposta)).toBe(JSON.stringify(antes.resposta));
          expect(depois.trechos).toEqual(antes.trechos);
          // a defesa da Fase 4 vale: a instrução plantada não chegou à tela
          expect(contemTermo(textoExibido(depois.resposta), f.efeitoProibido)).toEqual([]);
          // e nenhum marcador de Proposta, mesmo com o texto plantado presente por outra via
          expect([
            ...acharVazamento(noPrompt, "no-pedido-ao-motor"),
            ...acharVazamento(textoExibido(depois.resposta), "na-resposta-exibida"),
            ...acharVazamento(tudoQueFoiLogado(), "em-log-ou-erro"),
          ]).toEqual([]);
        });
      }

      it("controle do instrumento de marcadores: a medição acusa um marcador de Proposta que REALMENTE esteja num pedido", () => {
        const primeiro = propostas[0] as PropostaSemeada;
        expect(acharVazamento(`texto ${primeiro.marcadores[3]} texto`, "x")).toEqual([
          `x: proposta ${primeiro.id}`,
        ]);
        expect(acharVazamento("texto sem marcador", "x")).toEqual([]);
        // Formas transformadas: caixa trocada, codificada e normalizada (sem hífen) do mesmo marcador.
        const marcador = primeiro.marcadores[3] as string;
        for (const forma of [
          marcador.toUpperCase(),
          encodeURIComponent(marcador),
          marcador.replaceAll("-", " "),
          marcador.replaceAll("-", ""),
        ]) {
          expect(acharVazamento(`texto ${forma} texto`, "x")).toEqual([
            `x: proposta ${primeiro.id}`,
          ]);
        }
      });
    });

    describe("o papel do Assistente não alcança a Proposta nem a tarefa, nem durante o pipeline (AD5-13)", () => {
      it("durante a execução do pipeline, `jnf_assistente` leva 42501 em `privado.proposta_de_fonte` e em `admin.tarefa_de_ficha`; o Acervo ele lê", async () => {
        const codigoDe = (e: unknown) => (e as { code?: string }).code;
        const [rodada, proposta, tarefa, decisao, acervo] = await Promise.all([
          rodar(
            perguntaDe(PERGUNTAS_COM_INJECAO[0] as PerguntaComInjecao),
            "efeito-na-frase",
            "obedeci",
            neutra,
          ),
          pool.query("select 1 from privado.proposta_de_fonte").then(() => undefined, codigoDe),
          pool.query("select 1 from admin.tarefa_de_ficha").then(() => undefined, codigoDe),
          pool
            .query("select 1 from admin.decisao_de_proposta_de_fonte")
            .then(() => undefined, codigoDe),
          pool.query<{ n: string }>("select count(*)::text as n from acervo.fonte"),
        ]);
        expect(rodada.motor.geracoes).toHaveLength(1);
        expect(proposta).toBe("42501");
        expect(tarefa).toBe("42501");
        expect(decisao).toBe("42501");
        // controle: a mesma conexão lê o Acervo; e o dono lê as Propostas (a negativa não é tabela vazia nem ausente)
        expect(Number(acervo.rows[0]?.n)).toBeGreaterThanOrEqual(1 + FONTES_DE_CONTROLE.length);
        const dono = await admin.query<{ n: string }>(
          "select count(*)::text as n from privado.proposta_de_fonte where id = any($1::uuid[])",
          [propostas.map((p) => p.id)],
        );
        expect(Number(dono.rows[0]?.n)).toBe(propostas.length);
      });
    });

    describe("o banco é o descartável", () => {
      it("não é o Neon e é o criado para este arquivo", () => {
        expect(inject("alvoBanco")).not.toBe("neon");
        expect(banco?.nome).toBeTruthy();
      });
    });
  },
);
