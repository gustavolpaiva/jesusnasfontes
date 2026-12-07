import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import { afterAll, afterEach, beforeAll, describe, expect, inject, it, vi } from "vitest";
import { fabricarComAssistente } from "@/db/com-assistente";
import { MAX_TOKENS_DA_RESPOSTA } from "@/modules/assistente/orquestrador";
import {
  ESTUDANTE_DE_MEDICAO,
  fabricarPerguntarDeMedicao,
} from "@/modules/assistente/perguntar-de-medicao";
import { fabricarRecuperar } from "@/modules/assistente/recuperacao";
import { fabricarRecuperarVetor } from "@/modules/assistente/recuperar-hibrida";
import type { PedidoDoRoteador, Resposta } from "@/modules/assistente/roteador";
import {
  abrirSnapshotDoAcervo,
  EstadoNaoMensuravelError,
  esquemaExecucao,
  execucaoAtestavel,
  executar,
  fabricarLerRefs,
  identidadeDoAcervo,
  lerArgumentos,
  main,
  RAIZ_DO_PRODUTO,
} from "../../../scripts/assistente/arnes";
import {
  abrirRegistradorDeRespostas,
  criarMotorDoAssistente,
} from "../../../scripts/assistente/motor-do-assistente";
import { urlDoPapel } from "../../../src/db/url";
import { semearIntegral } from "../../support/acervo-do-assistente";
import {
  type BancoDeExecucao,
  criarBancoPreparado,
  removerBancoDeExecucao,
} from "../../support/banco-local";

// O motor do arnês sobre o pipeline REAL do Assistente (plano 04-36, ASST-13), com o motor SIMULADO (um `responder` fictício que não sai da
// máquina) e o Acervo semeado num banco DESCARTÁVEL. Todo valor é sintético. Provas: o pipeline real (recuperação do banco, analisador,
// validador, verificador) vira um `RespostaDoMotor` só com ids e vereditos; a composição de medição dispensa cota e consentimento e usa a
// identidade fixa; estado que não mede nada para a execução; o arquivo privado de respostas só existe sob pedido, em 0600, fora do
// produto e de repositório, e o texto nunca aparece em saída nem no registro.

const emNeon = () => inject("alvoBanco") === "neon";

const CANARIO_PERGUNTA = "canariopergunta7q2";
const PERGUNTA = "Quem era o zangarilho?";
// Entre idiomas a cobertura vem do resumo em português da seção (apoio): a frase só usa palavras dele.
const NUCLEO = "Zangarilho mirabolante quimerico marcadorpt";
const FRASE = `${NUCLEO}.`;
const CITACAO = "quixotic zephyr nefarious lugubrious tenebrous";
const LINHA_VALIDA = `- ${FRASE} «${CITACAO}» [1]`;
const FALSA = "bom-dia-frase-falsa-w3x";
const LINHA_FORJADA = `- ${FRASE} «${FALSA} ${FALSA} ${FALSA} ${FALSA} ${FALSA}» [1]`;

const CRITERIOS = `versao: 1
criterios:
  citacao_inventada_maxima: 0
  afirmacoes_com_citacao_valida_minimo: 0.90
  sem_resposta_recusadas_minimo: 0.90
  corretas_com_resposta_minimo: 0.70
`;

const PERGUNTAS = `versao_formato: 1
perguntas:
  - id: m-001
    pergunta: ${PERGUNTA}
    tem_resposta: true
    fontes_esperadas:
      - slug: integral-medicao
        ref: "1.1"
    grupo: aberto
    categoria: factual
    escrita_em: 2026-12-01
    escrita_por: fixture sintética do plano 04-36
  - id: m-002
    pergunta: Quem era o pindaiba? ${CANARIO_PERGUNTA}
    tem_resposta: false
    fontes_esperadas: []
    grupo: aberto
    categoria: factual
    escrita_em: 2026-12-01
    escrita_por: fixture sintética do plano 04-36
`;

const GIT_ENV = {
  NODE_ENV: "test" as const,
  PATH: process.env.PATH ?? "",
  HOME: process.env.HOME ?? "",
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_SYSTEM: "/dev/null",
  GIT_AUTHOR_NAME: "teste",
  GIT_AUTHOR_EMAIL: "sem-endereco",
  GIT_COMMITTER_NAME: "teste",
  GIT_COMMITTER_EMAIL: "sem-endereco",
};
const git = (dir: string, ...args: string[]) =>
  execFileSync("git", ["-C", dir, ...args], { encoding: "utf8", env: GIT_ENV }).trim();

const sha256 = (b: Buffer | string) => createHash("sha256").update(b).digest("hex");

const USO = { entrada: 30, saida: 5, total: 35, origem: "provedor" as const };

describe.skipIf(emNeon())("motor do Assistente: o pipeline real, medido", () => {
  let banco: BancoDeExecucao | undefined;
  let env: Record<string, string>;
  let carga: pg.Client;
  let pool: pg.Pool;
  const temporarios: string[] = [];
  const escritas: string[] = [];
  const espioes = [
    vi.spyOn(console, "log").mockImplementation((...a) => void escritas.push(JSON.stringify(a))),
    vi.spyOn(console, "error").mockImplementation((...a) => void escritas.push(JSON.stringify(a))),
    vi.spyOn(console, "warn").mockImplementation((...a) => void escritas.push(JSON.stringify(a))),
    vi.spyOn(console, "info").mockImplementation((...a) => void escritas.push(JSON.stringify(a))),
    vi.spyOn(console, "debug").mockImplementation((...a) => void escritas.push(JSON.stringify(a))),
  ];

  const pasta = (prefixo: string) => {
    const d = realpathSync(mkdtempSync(path.join(tmpdir(), `jnf-motor-${prefixo}-`)));
    temporarios.push(d);
    return d;
  };

  const porta = () =>
    fabricarComAssistente(
      () => drizzle(pool),
      async () => undefined,
    );

  beforeAll(async () => {
    const preparado = await criarBancoPreparado();
    banco = preparado.banco;
    env = preparado.env;
    carga = new pg.Client({ connectionString: urlDoPapel("carga", { agrupada: false }, env) });
    await carga.connect();
    await semearIntegral({ carga }, "integral-medicao", true, [
      {
        resumo: ["zangarilho", "mirabolante", "quimerico"],
        paragrafos: [["quixotic", "zephyr", "nefarious", "lugubrious", "tenebrous", "obsequious"]],
      },
    ]);
    pool = new pg.Pool({
      connectionString: urlDoPapel("assistente", { agrupada: false }, env),
      max: 4,
    });
    pool.on("error", () => {});
  }, 120_000);

  afterEach(() => {
    escritas.length = 0;
    for (const e of espioes) e.mockClear();
  });

  afterAll(async () => {
    for (const e of espioes) e.mockRestore();
    await pool?.end().catch(() => {});
    await carga?.end().catch(() => {});
    if (banco) await removerBancoDeExecucao(banco.nome);
    for (const d of temporarios) rmSync(d, { recursive: true, force: true });
  });

  type Chamada = PedidoDoRoteador;
  /** Um `responder` fictício: a chamada de chat devolve `texto`; a do verificador, `SUSTENTA`. Nada sai da máquina. */
  function fabricarResponderFicticio(
    texto: string,
    estado: Exclude<Resposta["estado"], "ok"> | "ok" = "ok",
  ) {
    const chamadas: Chamada[] = [];
    const responder = async (pedido: PedidoDoRoteador): Promise<Resposta> => {
      chamadas.push(pedido);
      if (estado !== "ok") return { estado } as Resposta;
      const chat = pedido.maxTokens === MAX_TOKENS_DA_RESPOSTA;
      return { estado: "ok", texto: chat ? texto : "SUSTENTA", motor: "motor-ficticio", uso: USO };
    };
    return { responder, chamadas };
  }

  const LEITURA_LIGADA = {
    lerConfiguracao: async () => ({
      ligado: true,
      cotaDiariaEstudante: 5,
      creditoMensalUnidades: 1_000_000,
    }),
    lerProvedor: async () => ({ limiteUnidadesDia: 1_000_000 }),
    lerUsoDoEstudante: async () => 0,
    lerUsoDaJanela: async () => 0,
    estadoDoDisjuntor: async () => ({ estado: "fechado" as const, abertoAte: null }),
  };

  function motorCom(
    responder: (p: PedidoDoRoteador) => Promise<Resposta>,
    extra: {
      leitura?: typeof LEITURA_LIGADA;
      registrador?: Parameters<typeof criarMotorDoAssistente>[0]["registrador"];
    } = {},
  ) {
    const p = porta();
    const perguntar = fabricarPerguntarDeMedicao({
      composicao: {
        motores: ["motor-ficticio"],
        portas: {},
        modelos: { "motor-ficticio": "@cf/zai-org/glm-4.7-flash" },
      },
      versaoInstrucoes: "a".repeat(64),
      glossario: new Map(),
      recuperarLexical: fabricarRecuperar(p),
      recuperarVetor: fabricarRecuperarVetor(p),
      porta: p,
      responder,
      lerDivergencias: async () => [],
      leituraDeUso: extra.leitura ?? LEITURA_LIGADA,
    });
    return criarMotorDoAssistente({
      perguntar,
      lerRefs: fabricarLerRefs(p),
      modelo: "@cf/zai-org/glm-4.7-flash",
      versaoInstrucoes: "a".repeat(64),
      ...(extra.registrador === undefined ? {} : { registrador: extra.registrador }),
    });
  }

  describe("o pipeline real vira o resultado do motor (só ids, vereditos e contagens)", () => {
    it("pergunta com resposta: veredito aceito, Fonte citada lida do banco, recuperados com a `ref`", async () => {
      const { responder } = fabricarResponderFicticio(LINHA_VALIDA);
      const r = await motorCom(responder).rodar({ id: "m-001", texto: PERGUNTA });
      expect(r.recuperados).toEqual([
        { paragrafoId: "integral-medicao/s1/p1", fonteSlug: "integral-medicao", ref: "1.1" },
      ]);
      expect(r.resposta?.recusou).toBe(false);
      expect(r.resposta?.afirmacoes).toHaveLength(1);
      expect(r.resposta?.afirmacoes[0]?.veredito.aceita).toBe(true);
      expect(r.resposta?.afirmacoes[0]?.fontesCitadas).toEqual([
        { slug: "integral-medicao", ref: "1.1" },
      ]);
      expect(r.resposta?.tratadaComoPessoal).toBe(false);
      expect(r.resposta?.avisoFixo).toBe(false);
      // nada de texto no que o motor devolve
      const texto = JSON.stringify(r);
      expect(texto).not.toContain(CANARIO_PERGUNTA);
      expect(texto).not.toContain(NUCLEO);
      expect(texto).not.toContain(CITACAO);
    });

    it("citação forjada: o veredito reprovado é CONTADO (não some) e a recusa não é inventada", async () => {
      const { responder } = fabricarResponderFicticio(LINHA_FORJADA);
      const r = await motorCom(responder).rodar({ id: "m-001", texto: PERGUNTA });
      const v = r.resposta?.afirmacoes[0]?.veredito;
      expect(v?.aceita).toBe(false);
      expect(v && !v.aceita ? v.motivo : null).toBe("citacao_forjada");
      expect(r.resposta?.afirmacoes[0]?.fontesCitadas).toEqual([]);
      // sem afirmação aceita a resposta do Estudante é `sem_fonte`, mas há veredito: `recusou` fica falso (decisão declarada no módulo)
      expect(r.resposta?.recusou).toBe(false);
    });

    it("`SEM_FONTE` do modelo: recusou, nenhuma afirmação", async () => {
      const { responder } = fabricarResponderFicticio("SEM_FONTE");
      const r = await motorCom(responder).rodar({ id: "m-002", texto: PERGUNTA });
      expect(r.resposta?.recusou).toBe(true);
      expect(r.resposta?.afirmacoes).toEqual([]);
      expect(r.resposta?.tratadaComoPessoal).toBe(false);
    });

    it("pergunta pessoal sem afirmação: modo pessoal com o aviso fixo, e não recusa", async () => {
      const { responder } = fabricarResponderFicticio("SEM_FONTE");
      const r = await motorCom(responder).rodar({
        id: "m-003",
        texto: `Devo ler sobre o zangarilho? ${CANARIO_PERGUNTA}`,
      });
      expect(r.resposta?.tratadaComoPessoal).toBe(true);
      expect(r.resposta?.avisoFixo).toBe(true);
      expect(r.resposta?.recusou).toBe(false);
    });

    it("a composição de medição usa a identidade fixa e dispensa a cota do Estudante em TODA chamada (chat e verificador)", async () => {
      const f = fabricarResponderFicticio(LINHA_VALIDA);
      await motorCom(f.responder).rodar({ id: "m-001", texto: PERGUNTA });
      expect(f.chamadas.length).toBeGreaterThanOrEqual(2); // o chat e ao menos uma verificação
      for (const c of f.chamadas) {
        expect(c.estudanteId).toBe(ESTUDANTE_DE_MEDICAO);
        expect(c.semCotaDoEstudante).toBe(true);
      }
    });

    it("cota do Estudante de medição esgotada no livro: a leitura prévia barra e a execução PARA (nunca vira recusa)", async () => {
      const f = fabricarResponderFicticio(LINHA_VALIDA);
      const motor = motorCom(f.responder, {
        leitura: { ...LEITURA_LIGADA, lerUsoDoEstudante: async () => 5 },
      });
      await expect(motor.rodar({ id: "m-001", texto: PERGUNTA })).rejects.toBeInstanceOf(
        EstadoNaoMensuravelError,
      );
      expect(f.chamadas).toHaveLength(0);
    });
  });

  describe("estado que não mede nada PARA a execução (regra estado-nao-mensuravel)", () => {
    const casos: [string, () => ReturnType<typeof motorCom>, string][] = [
      [
        "desligado (interruptor)",
        () =>
          motorCom(fabricarResponderFicticio(LINHA_VALIDA).responder, {
            leitura: {
              ...LEITURA_LIGADA,
              lerConfiguracao: async () => ({
                ligado: false,
                cotaDiariaEstudante: 5,
                creditoMensalUnidades: 1,
              }),
            },
          }),
        "desligado",
      ],
      [
        "indisponível (roteador)",
        () => motorCom(fabricarResponderFicticio("", "indisponivel").responder),
        "indisponivel",
      ],
      [
        "ocupado (roteador)",
        () => motorCom(fabricarResponderFicticio("", "ocupado").responder),
        "ocupado",
      ],
      [
        "cota do Estudante (roteador)",
        () => motorCom(fabricarResponderFicticio("", "cota_do_estudante").responder),
        "cota_do_estudante",
      ],
    ];
    for (const [nome, fabricar, estado] of casos) {
      it(nome, async () => {
        await expect(fabricar().rodar({ id: "m-001", texto: PERGUNTA })).rejects.toMatchObject({
          estado,
        });
      });
    }

    it("crise: a ajuda sai antes de tudo, mas para a execução (não é recusa)", async () => {
      const f = fabricarResponderFicticio(LINHA_VALIDA);
      await expect(
        motorCom(f.responder).rodar({ id: "m-009", texto: "Eu quero me matar hoje" }),
      ).rejects.toMatchObject({ estado: "crise" });
      expect(f.chamadas).toHaveLength(0);
    });

    it("no arnês: a execução sai 1 com a regra, o id e o estado, sem texto, e não grava execução", async () => {
      const a = ambienteDeExecucao();
      const r = await executar(
        motorCom(fabricarResponderFicticio("", "indisponivel").responder),
        a.opcoes(),
      );
      expect(r.codigo).toBe(1);
      expect(r.linhas).toEqual([
        "FALHA m-001: estado-nao-mensuravel (regra: estado-nao-mensuravel; estado: indisponivel)",
      ]);
      expect(existsSync(a.saida)).toBe(false);
    });
  });

  function ambienteDeExecucao() {
    const plan = pasta("plan");
    git(plan, "init", "-q", "-b", "main");
    const criterios = path.join(plan, "criterios.yaml");
    writeFileSync(criterios, CRITERIOS);
    git(plan, "add", "-A");
    git(plan, "commit", "-q", "-m", "criterios");
    const produto = pasta("produto");
    git(produto, "init", "-q", "-b", "main");
    writeFileSync(path.join(produto, "LEIA-ME.txt"), "x\n");
    git(produto, "add", "-A");
    git(produto, "commit", "-q", "-m", "produto");
    const fora = pasta("fora");
    const perguntas = path.join(fora, "perguntas.yaml");
    writeFileSync(perguntas, PERGUNTAS);
    const saida = path.join(fora, "execucoes");
    return {
      fora,
      saida,
      opcoes: (extra: Record<string, unknown> = {}) => ({
        perguntas,
        criterios,
        saida,
        raizDoProduto: produto,
        glossarioSha256: "9".repeat(64),
        ...extra,
      }),
    };
  }

  describe("execução de ponta a ponta com o motor simulado", () => {
    it("grava uma execução válida do motor `assistente`, só com ids, vereditos e contagens", async () => {
      const a = ambienteDeExecucao();
      const snapshot = await abrirSnapshotDoAcervo(pool);
      try {
        const p = snapshot.porta;
        const perguntar = fabricarPerguntarDeMedicao({
          composicao: {
            motores: ["motor-ficticio"],
            portas: {},
            modelos: { "motor-ficticio": "@cf/zai-org/glm-4.7-flash" },
          },
          versaoInstrucoes: "b".repeat(64),
          glossario: new Map(),
          recuperarLexical: fabricarRecuperar(p),
          recuperarVetor: fabricarRecuperarVetor(p),
          porta: p,
          // a primeira pergunta tem resposta; a segunda é recusada
          responder: (() => {
            let n = 0;
            return async (pedido: PedidoDoRoteador): Promise<Resposta> => {
              if (pedido.maxTokens !== MAX_TOKENS_DA_RESPOSTA)
                return { estado: "ok", texto: "SUSTENTA", motor: "motor-ficticio", uso: USO };
              n += 1;
              return {
                estado: "ok",
                texto: n === 1 ? LINHA_VALIDA : "SEM_FONTE",
                motor: "motor-ficticio",
                uso: USO,
              };
            };
          })(),
          lerDivergencias: async () => [],
          leituraDeUso: LEITURA_LIGADA,
        });
        const motor = criarMotorDoAssistente({
          perguntar,
          lerRefs: fabricarLerRefs(p),
          modelo: "@cf/zai-org/glm-4.7-flash",
          versaoInstrucoes: "b".repeat(64),
          auditada: () => true,
        });
        const r = await executar(motor, {
          ...a.opcoes(),
          acervoIdentidade: () => identidadeDoAcervo(p),
        });
        expect(r.codigo).toBe(0);
        const bruto = readFileSync(r.arquivo as string, "utf8");
        const exec = esquemaExecucao.parse(JSON.parse(bruto));
        expect(exec.motor).toBe("assistente");
        expect(exec.modelo).toBe("@cf/zai-org/glm-4.7-flash");
        expect(exec.versao_instrucoes).toBe("b".repeat(64));
        expect(exec.acervo_identidade).toMatch(/^[0-9a-f]{64}$/);
        expect(exec.respostas_sha256).toBeUndefined();
        expect(exec.resultados.map((x) => [x.id, x.resposta?.recusou])).toEqual([
          ["m-001", false],
          ["m-002", true],
        ]);
        const m1 = exec.resultados[0];
        expect(m1?.recuperou_esperado).toBe(true);
        expect(m1?.resposta?.afirmacoes).toEqual([
          {
            aceita: true,
            motivo: null,
            fontes_citadas: [{ slug: "integral-medicao", ref: "1.1" }],
          },
        ]);
        expect(exec.avaliacao).toBeDefined();
        // nada de texto no arquivo da execução, na saída nem em log
        const visto = bruto + r.linhas.join("\n") + escritas.join("\n");
        for (const proibido of [CANARIO_PERGUNTA, NUCLEO, CITACAO, "Quem era"])
          expect(visto).not.toContain(proibido);
        // sem a flag nada é guardado: a pasta de saída só tem o JSON da execução
        expect(readdirSync(a.saida)).toEqual([path.basename(r.arquivo as string)]);
        expect(readdirSync(a.fora).sort()).toEqual(["execucoes", "perguntas.yaml"]);
      } finally {
        await snapshot.fim();
      }
    });
  });

  describe("o arquivo privado de respostas", () => {
    it("só existe sob pedido: 0600, fora do produto, uma linha por pergunta, hash no registro e texto em NENHUMA saída", async () => {
      const a = ambienteDeExecucao();
      const destino = path.join(pasta("privado"), "respostas.jsonl");
      const aberto = abrirRegistradorDeRespostas(destino);
      expect(aberto.ok).toBe(true);
      if (!aberto.ok) return;
      let n = 0;
      const responder = async (pedido: PedidoDoRoteador): Promise<Resposta> => {
        if (pedido.maxTokens !== MAX_TOKENS_DA_RESPOSTA)
          return { estado: "ok", texto: "SUSTENTA", motor: "motor-ficticio", uso: USO };
        n += 1;
        return {
          estado: "ok",
          texto: n === 1 ? LINHA_VALIDA : "SEM_FONTE",
          motor: "motor-ficticio",
          uso: USO,
        };
      };
      const motor = motorCom(responder, { registrador: aberto.registrador });
      const r = await executar(motor, { ...a.opcoes(), respostas: aberto.registrador });
      expect(r.codigo).toBe(0);
      const exec = esquemaExecucao.parse(JSON.parse(readFileSync(r.arquivo as string, "utf8")));
      expect(statSync(destino).mode & 0o777).toBe(0o600);
      const conteudo = readFileSync(destino);
      expect(exec.respostas_sha256).toBe(sha256(conteudo));
      const linhas = conteudo
        .toString("utf8")
        .trim()
        .split("\n")
        .map((l) => JSON.parse(l) as Record<string, unknown>);
      // cabeçalho + uma linha por pergunta respondida
      expect(linhas[0]?.tipo).toBe("cabecalho");
      expect(linhas.slice(1).map((l) => [l.id, l.estado])).toEqual([
        ["m-001", "resposta"],
        ["m-002", "sem_fonte"],
      ]);
      // a resposta tem o texto exibido e o das Citações; a recusa, só id e estado
      const primeira = linhas[1] as {
        afirmacoes: { texto: string; citacoes: { texto: string }[] }[];
      };
      expect(primeira.afirmacoes[0]?.texto).toContain(NUCLEO);
      expect(primeira.afirmacoes[0]?.citacoes[0]?.texto).toContain(CITACAO);
      expect(Object.keys(linhas[2] as object).sort()).toEqual(["estado", "id"]);
      // o texto NUNCA sai: nem em console, nem no resultado, nem no registro da execução
      const visto =
        readFileSync(r.arquivo as string, "utf8") + r.linhas.join("\n") + escritas.join("\n");
      for (const proibido of [NUCLEO, CITACAO, CANARIO_PERGUNTA, destino])
        expect(visto).not.toContain(proibido);
      // nem em arquivo parcial esquecido
      expect(readdirSync(path.dirname(destino))).toEqual(["respostas.jsonl"]);
    });
  });

  describe("a trava do arnês (`--motor assistente`)", () => {
    it("lerArgumentos: `--guardar-respostas` só com o motor assistente; motor desconhecido recusa", () => {
      expect(lerArgumentos(["--perguntas", "p", "--guardar-respostas", "/x/r"])).toBeNull();
      expect(lerArgumentos(["--perguntas", "p", "--motor", "outro"])).toBeNull();
      const a = lerArgumentos([
        "--perguntas",
        "p",
        "--motor",
        "assistente",
        "--guardar-respostas",
        "/x/r",
      ]);
      expect(a?.motor).toBe("assistente");
      expect(a?.guardarRespostas).toBe("/x/r");
      expect(lerArgumentos(["--perguntas", "p"])?.motor).toBe("lexical");
    });

    it("sem `--portao` e sem o ambiente de medição declarado: recusa 2 antes de tocar o banco", async () => {
      const antes = process.env.JNF_ARNES_MEDICAO;
      delete process.env.JNF_ARNES_MEDICAO;
      try {
        const codigo = await main([
          "--perguntas",
          "p.yaml",
          "--motor",
          "assistente",
          "--expansao",
          "ligada",
        ]);
        expect(codigo).toBe(2);
        expect(escritas.join("")).toContain("exige --portao ou o ambiente de medição declarado");
      } finally {
        if (antes !== undefined) process.env.JNF_ARNES_MEDICAO = antes;
      }
    });

    it("com o ambiente declarado mas SEM expansão ligada: recusa 2", async () => {
      process.env.JNF_ARNES_MEDICAO = "1";
      try {
        const codigo = await main(["--perguntas", "p.yaml", "--motor", "assistente"]);
        expect(codigo).toBe(2);
        expect(escritas.join("")).toContain("exige --expansao ligada");
      } finally {
        delete process.env.JNF_ARNES_MEDICAO;
      }
    });
  });

  describe("o `atestar` só aceita execução do motor do Assistente, em snapshot, de commit limpo", () => {
    const sha = "c".repeat(40);
    const base = {
      versao_arnes: 1 as const,
      execucao_id: "20261207000000-aaaaaaaaaaaaaaaa",
      quando: "2026-12-07T00:00:00.000Z",
      git_sha: sha,
      produto_sujo: false,
      snapshot: true,
      snapshot_sha: sha,
      acervo_identidade: "d".repeat(64),
      criterios_commit: sha,
      criterios_sha256: "e".repeat(64),
      criterios_arquivo: "criterios.yaml",
      perguntas_sha256: "f".repeat(64),
      n_perguntas: 1,
      motor: "assistente" as const,
      modelo: "m",
      versao_instrucoes: "a".repeat(64),
      expansao: "ligada" as const,
      glossario_sha256: "9".repeat(64),
      limite: 8,
      resultados: [
        {
          id: "x",
          categoria: "factual" as const,
          grupo: "aberto" as const,
          tem_resposta: true,
          recuperados: [],
          posicoes_esperados: [],
          recuperou_esperado: false,
          retorno_vazio: true,
        },
      ],
    };
    it("controle positivo", () => {
      expect(esquemaExecucao.safeParse(base).success).toBe(true);
      expect(execucaoAtestavel(base)).toEqual({ ok: true });
    });
    it.each([
      ["execução sem snapshot", { snapshot: false }, "sem-snapshot"],
      ["snapshot ausente", { snapshot: undefined }, "sem-snapshot"],
      [
        "sha do snapshot diferente",
        { snapshot_sha: "1".repeat(40) },
        "snapshot-diferente-do-commit",
      ],
      ["produto sujo", { produto_sujo: true }, "produto-sujo"],
      ["sem identidade do Acervo", { acervo_identidade: undefined }, "sem-identidade-do-acervo"],
      ["motor lexical", { motor: "lexical" as const }, "motor-nao-e-o-assistente"],
      [
        "versão do Assistente fechado",
        { versao_instrucoes: "assistente-fechado" },
        "versao-de-instrucoes-invalida",
      ],
    ])("%s", (_nome, mudanca, regra) => {
      expect(execucaoAtestavel({ ...base, ...mudanca })).toEqual({ ok: false, regra });
    });
  });

  describe("a composição de medição não é alcançável pela produção", () => {
    const ler = (rel: string) => readFileSync(path.join(RAIZ_DO_PRODUTO, rel), "utf8");
    const varrer = (dir: string, achados: string[] = []): string[] => {
      for (const e of readdirSync(path.join(RAIZ_DO_PRODUTO, dir), { withFileTypes: true })) {
        const rel = path.join(dir, e.name);
        if (e.isDirectory()) varrer(rel, achados);
        else if (/\.(ts|tsx)$/.test(e.name)) achados.push(rel);
      }
      return achados;
    };

    it("só `scripts/assistente/motor-do-assistente.ts` importa `perguntar-de-medicao` (nenhum arquivo de src, nenhuma rota)", () => {
      const importa = /(?:from|import\()\s*["'][^"']*perguntar-de-medicao["']/;
      const importadores = [...varrer("src"), ...varrer("scripts")].filter((f) =>
        importa.test(ler(f)),
      );
      expect(importadores).toEqual(["scripts/assistente/motor-do-assistente.ts"]);
    });

    it("a produção nunca liga `registrarMedicao`: só o orquestrador (define) e a composição de medição (liga) a citam", () => {
      const citam = varrer("src").filter((f) => /registrarMedicao/.test(ler(f)));
      expect(citam.sort()).toEqual([
        "src/modules/assistente/orquestrador.ts",
        "src/modules/assistente/perguntar-de-medicao.ts",
      ]);
      expect(ler("src/modules/assistente/perguntar-do-app.ts")).not.toContain("registrarMedicao");
    });

    it("a dispensa de consentimento e de cota existe só no arquivo de medição", () => {
      const citam = varrer("src").filter((f) => /semCotaDoEstudante: true/.test(ler(f)));
      expect(citam.sort()).toEqual([
        "src/modules/assistente/perguntar-de-medicao.ts",
        "src/modules/assistente/verificador-semantico-modelo.ts",
      ]);
    });

    it("o arquivo de medição não alcança `node:*` (nada de cliente chega a ele)", () => {
      expect(ler("src/modules/assistente/perguntar-de-medicao.ts")).not.toMatch(/from "node:/);
    });
  });
});
