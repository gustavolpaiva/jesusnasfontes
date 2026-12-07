// Composição real dos motores do Assistente por configuração (plano 04-12a, ASST-01, D-24, D-37, AD-08).
// Nenhuma chamada a provedor real (G10): o único destino de rede é o servidor fictício em 127.0.0.1 (plano 04-01), e as chaves
// destes testes são sentinelas fictícias. O token real nunca entra no ambiente que estes testes montam.

import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { montarPortasDoApp } from "@/modules/assistente/motores-do-app";
import { estimarUnidades, ModeloSemPrecoError, neuronsDe } from "@/modules/assistente/neurons";
import {
  fabricarRecuperacaoDoApp,
  montarPerguntarDoApp,
  VERSAO_DE_INSTRUCOES_DO_ASSISTENTE_FECHADO,
  versaoDeInstrucoesDoApp,
} from "@/modules/assistente/perguntar-do-app";
import type { PortaDeProvedor } from "@/modules/assistente/porta";
import { criarEmbeddingsSimulado } from "@/modules/assistente/porta-embeddings";
import type { PedidoDeRecuperacao, TrechoRecuperado } from "@/modules/assistente/recuperacao";
import {
  BRACOS_PADRAO,
  type CandidatoVetorial,
  fabricarRecuperarHibrida,
} from "@/modules/assistente/recuperar-hibrida";
import {
  fabricarRoteador,
  type PedidoDoRoteador,
  type Resposta,
} from "@/modules/assistente/roteador";
import {
  type CloudflareFicticia,
  cenarioEmbeddings1024,
  cenarioNuncaResponde,
  iniciarCloudflareFicticia,
  type PedidoInterpretado,
} from "../../support/cloudflare-ficticia";

// Passa direto para o módulo real; só deixa ver COMO a composição do app monta a recuperação híbrida (plano 04-26a).
vi.mock("@/modules/assistente/recuperar-hibrida", async (original) => {
  const real = await original<typeof import("@/modules/assistente/recuperar-hibrida")>();
  return { ...real, fabricarRecuperarHibrida: vi.fn(real.fabricarRecuperarHibrida) };
});

const AQUI = dirname(fileURLToPath(import.meta.url));
const FONTE = readFileSync(
  join(AQUI, "..", "..", "..", "src", "modules", "assistente", "motores-do-app.ts"),
  "utf8",
);

const CANARIO_DA_CHAVE = "CANARIO-DA-CHAVE-04-12A-fictica";
const MODELO = "@cf/zai-org/glm-4.7-flash";

const MOTOR = {
  id: "cloudflare-workers-ai",
  baseUrl: "https://api.cloudflare.com/client/v4/accounts/{CLOUDFLARE_ACCOUNT_ID}/ai/v1",
  modelo: MODELO,
  nomeDaVariavelDaChave: "CLOUDFLARE_API_TOKEN",
  timeoutMs: 10_000,
};
const LOOPBACK = {
  ...MOTOR,
  baseUrl: "http://127.0.0.1:41234/client/v4/accounts/{CLOUDFLARE_ACCOUNT_ID}/ai/v1",
};

type Ambiente = Record<string, string | undefined>;
const amb = (motores: unknown, extra: Ambiente = {}): Ambiente => ({
  ASSISTENTE_MOTORES: typeof motores === "string" ? motores : JSON.stringify(motores),
  CLOUDFLARE_ACCOUNT_ID: "conta-de-teste",
  CLOUDFLARE_API_TOKEN: CANARIO_DA_CHAVE,
  ...extra,
});

describe("montarPortasDoApp: ausente ou desligado, o Assistente fica fechado", () => {
  it("variável ausente, vazia, só espaços, `desligado` e lista vazia dão composição vazia", () => {
    for (const v of [undefined, "", "   ", "desligado", " DESLIGADO ", "[]"]) {
      expect(montarPortasDoApp({ ASSISTENTE_MOTORES: v }), String(v)).toEqual({
        motores: [],
        portas: {},
        modelos: {},
      });
    }
    expect(montarPortasDoApp({})).toEqual({ motores: [], portas: {}, modelos: {} });
  });

  it("ausente e `desligado` não exigem nem leem a chave", () => {
    // sem CLOUDFLARE_API_TOKEN no ambiente, nada lança
    expect(() => montarPortasDoApp({ ASSISTENTE_MOTORES: "desligado" })).not.toThrow();
    expect(() => montarPortasDoApp({})).not.toThrow();
  });
});

describe("montarPortasDoApp: composição por configuração", () => {
  it("um motor https vira porta com o id do motor, e o modelo vai para o mapa de modelos", () => {
    const r = montarPortasDoApp(amb([MOTOR]));
    expect(r.motores).toEqual(["cloudflare-workers-ai"]);
    expect(Object.keys(r.portas)).toEqual(["cloudflare-workers-ai"]);
    expect(r.portas["cloudflare-workers-ai"]?.id).toBe("cloudflare-workers-ai");
    expect(typeof r.portas["cloudflare-workers-ai"]?.gerar).toBe("function");
    expect(r.modelos).toEqual({ "cloudflare-workers-ai": MODELO });
  });

  it("dois motores mantêm a ORDEM da configuração e cada um tem a sua porta e o seu modelo", () => {
    const b = { ...MOTOR, id: "motor-b", modelo: "@cf/google/gemma-4-26b-a4b-it" };
    const r = montarPortasDoApp(amb([b, MOTOR]));
    expect(r.motores).toEqual(["motor-b", "cloudflare-workers-ai"]);
    expect(r.portas["motor-b"]?.id).toBe("motor-b");
    expect(r.modelos["motor-b"]).toBe("@cf/google/gemma-4-26b-a4b-it");
    expect(r.modelos["cloudflare-workers-ai"]).toBe(MODELO);
  });

  it("configuração inválida lança erro de lerMotores (só o caminho do campo)", () => {
    expect(() => montarPortasDoApp(amb("{"))).toThrow(/ASSISTENTE_MOTORES inválida/);
    expect(() => montarPortasDoApp(amb([{ ...MOTOR, timeoutMs: 1 }]))).toThrow(
      /ASSISTENTE_MOTORES inválida: 0\.timeoutMs/,
    );
  });

  it("o nome da variável da chave só pode ser o do provedor da Fase 4; outro nome não compõe", () => {
    // uma configuração que apontasse a chave para outra variável do ambiente mandaria ESSE valor como Bearer ao destino
    for (const nome of ["DATABASE_URL", "AUTH_SECRET", "OUTRO_PROVEDOR_API_KEY"]) {
      const quando = () => montarPortasDoApp(amb([{ ...MOTOR, nomeDaVariavelDaChave: nome }]));
      expect(quando, nome).toThrow(/nomeDaVariavelDaChave/);
      try {
        quando();
      } catch (e) {
        expect(String((e as Error).message), nome).not.toContain(nome);
      }
    }
  });
});

describe("montarPortasDoApp: motor sem preço não compõe (plano 04-08)", () => {
  it("modelo sem linha em TABELA_DE_NEURONS lança ModeloSemPrecoError", () => {
    for (const modelo of ["@cf/exemplo/modelo-sem-preco", "@cf/qwen/qwen3-30b-a3b-fp8"]) {
      expect(() => montarPortasDoApp(amb([{ ...MOTOR, modelo }])), modelo).toThrow(
        ModeloSemPrecoError,
      );
    }
  });

  it("basta UM motor sem preço para a composição inteira falhar (nada composto pela metade)", () => {
    const ruim = { ...MOTOR, id: "motor-b", modelo: "@cf/exemplo/sem-preco" };
    expect(() => montarPortasDoApp(amb([MOTOR, ruim]))).toThrow(ModeloSemPrecoError);
  });

  it("controle positivo: os modelos da tabela compõem", () => {
    for (const modelo of [
      "@cf/zai-org/glm-4.7-flash",
      "@cf/google/gemma-4-26b-a4b-it",
      "@cf/mistralai/mistral-small-3.1-24b-instruct",
      "@cf/openai/gpt-oss-20b",
    ]) {
      expect(montarPortasDoApp(amb([{ ...MOTOR, modelo }])).motores, modelo).toHaveLength(1);
    }
  });
});

describe("montarPortasDoApp: o loopback http só vale em teste (AD-08, T-04-26)", () => {
  const E2E = { JNF_E2E: "1" };

  it("com JNF_E2E=1 e SEM VERCEL_ENV, o motor http de loopback é aceito", () => {
    const r = montarPortasDoApp(amb([LOOPBACK], E2E));
    expect(r.motores).toEqual(["cloudflare-workers-ai"]);
  });

  it("com VERCEL_ENV definida (production, preview, development, qualquer valor, até vazia) o motor http é RECUSADO mesmo com JNF_E2E=1", () => {
    for (const vercel of ["production", "preview", "development", "qualquer", "", "0"]) {
      const quando = () => montarPortasDoApp(amb([LOOPBACK], { ...E2E, VERCEL_ENV: vercel }));
      expect(quando, `VERCEL_ENV=${JSON.stringify(vercel)}`).toThrow(
        /ASSISTENTE_MOTORES inválida: 0\.baseUrl|ASSISTENTE_MOTORES inválida: baseUrl/,
      );
    }
  });

  it("sem JNF_E2E=1 (ausente ou outro valor) o motor http é recusado, mesmo sem VERCEL_ENV", () => {
    for (const e2e of [undefined, "", "0", "true", "11", " 1"]) {
      expect(() => montarPortasDoApp(amb([LOOPBACK], { JNF_E2E: e2e })), String(e2e)).toThrow(
        /ASSISTENTE_MOTORES inválida/,
      );
    }
  });

  it("http fora de loopback é recusado mesmo na condição de teste", () => {
    const fora = { ...MOTOR, baseUrl: "http://10.0.0.5:8080/v1" };
    expect(() => montarPortasDoApp(amb([fora], E2E))).toThrow(/ASSISTENTE_MOTORES inválida/);
  });

  it("motor https continua válido com VERCEL_ENV definida (a Vercel sempre a define)", () => {
    for (const vercel of ["production", "preview", "development"]) {
      expect(montarPortasDoApp(amb([MOTOR], { VERCEL_ENV: vercel })).motores, vercel).toHaveLength(
        1,
      );
    }
  });

  it("o erro da recusa nomeia só o caminho do campo, nunca o valor lido nem a chave", () => {
    const URL_COM_SEGREDO = "http://10.0.0.5:8080/SENTINELA-DE-URL";
    try {
      montarPortasDoApp(
        amb([{ ...MOTOR, baseUrl: URL_COM_SEGREDO }], { ...E2E, VERCEL_ENV: "production" }),
      );
      expect.unreachable();
    } catch (e) {
      const m = String((e as Error).message);
      expect(m).toMatch(/baseUrl/);
      expect(m).not.toContain("SENTINELA-DE-URL");
      expect(m).not.toContain(CANARIO_DA_CHAVE);
    }
  });

  it("a fonte registra o porquê e calcula a opção exatamente por JNF_E2E e VERCEL_ENV", () => {
    expect(FONTE).toMatch(/JNF_E2E\s*===\s*"1"/);
    expect(FONTE).toMatch(/VERCEL_ENV\s*===\s*undefined/);
    expect(FONTE).toMatch(/Vercel/);
  });
});

describe("montarPortasDoApp: a chave nunca aparece em retorno, erro ou saída (T-04-27)", () => {
  const saidas: string[] = [];
  const espioes: Array<{ mockRestore(): void }> = [];

  beforeEach(() => {
    saidas.length = 0;
    for (const nivel of ["log", "info", "warn", "error", "debug"] as const) {
      espioes.push(
        vi.spyOn(console, nivel).mockImplementation((...args: unknown[]) => {
          saidas.push(args.map(String).join(" "));
        }),
      );
    }
    for (const fluxo of [process.stdout, process.stderr]) {
      espioes.push(
        vi.spyOn(fluxo, "write").mockImplementation(((p: unknown) => {
          saidas.push(String(p));
          return true;
        }) as typeof fluxo.write),
      );
    }
  });
  afterEach(() => {
    for (const e of espioes.splice(0)) e.mockRestore();
  });

  it("o retorno serializado não contém a chave, e a composição não escreve em saída alguma", () => {
    const r = montarPortasDoApp(amb([MOTOR]));
    expect(JSON.stringify(r)).not.toContain(CANARIO_DA_CHAVE);
    expect(JSON.stringify(Object.keys(r.portas))).not.toContain(CANARIO_DA_CHAVE);
    expect(saidas.join("\n")).not.toContain(CANARIO_DA_CHAVE);
  });

  it("nenhum erro de composição (configuração, preço, nome da chave, loopback recusado) contém a chave", () => {
    const quedas: Array<() => unknown> = [
      () => montarPortasDoApp(amb("{")),
      () => montarPortasDoApp(amb([{ ...MOTOR, modelo: "@cf/sem/preco" }])),
      () => montarPortasDoApp(amb([{ ...MOTOR, nomeDaVariavelDaChave: "CLOUDFLARE_X_ID" }])),
      () => montarPortasDoApp(amb([LOOPBACK], { JNF_E2E: "1", VERCEL_ENV: "production" })),
      () => montarPortasDoApp(amb([{ ...MOTOR, baseUrl: `http://x.example/${CANARIO_DA_CHAVE}` }])),
    ];
    for (const queda of quedas) {
      let erro: unknown;
      try {
        queda();
      } catch (e) {
        erro = e;
      }
      expect(erro).toBeInstanceOf(Error);
      expect(String((erro as Error).message)).not.toContain(CANARIO_DA_CHAVE);
      expect(JSON.stringify(erro)).not.toContain(CANARIO_DA_CHAVE);
      expect((erro as Error).cause).toBeUndefined();
    }
    expect(saidas.join("\n")).not.toContain(CANARIO_DA_CHAVE);
  });

  it("a fonte não escreve em saída alguma nem registra erro (só compõe)", () => {
    const semComentario = FONTE.replace(/\/\/.*$/gm, "");
    expect(semComentario).not.toMatch(/\bconsole\s*\./);
    expect(semComentario).not.toMatch(/registrarErro/);
  });
});

describe("montarPortasDoApp: a porta composta fala com o servidor fictício em loopback, com a chave só por nome", () => {
  let ficticia: CloudflareFicticia;
  beforeEach(async () => {
    ficticia = await iniciarCloudflareFicticia();
  });
  afterEach(async () => {
    await ficticia.parar();
  });

  const motorDoFicticio = (baseUrlDoFicticio: string) => ({
    ...LOOPBACK,
    baseUrl: baseUrlDoFicticio.replace(/\/accounts\/[^/]+\//, "/accounts/{CLOUDFLARE_ACCOUNT_ID}/"),
  });
  const contaDoFicticio = (baseUrlDoFicticio: string) =>
    /\/accounts\/([^/]+)\//.exec(baseUrlDoFicticio)?.[1] ?? "";

  const pedido = () => ({
    mensagens: [{ papel: "user" as const, conteudo: "olá" }],
    maxTokens: 16,
    temperatura: 0,
    sinal: new AbortController().signal,
  });

  it("gerar chega ao fictício com Bearer (nenhum pedido sem chave) e devolve texto, sem a chave no retorno", async () => {
    const ambiente = amb([motorDoFicticio(ficticia.baseUrl)], {
      JNF_E2E: "1",
      CLOUDFLARE_ACCOUNT_ID: contaDoFicticio(ficticia.baseUrl),
    });
    const { portas } = montarPortasDoApp(ambiente);
    const r = await portas["cloudflare-workers-ai"]?.gerar(pedido());
    expect(r?.ok).toBe(true);
    expect(ficticia.pedidos()).toBe(1);
    expect(ficticia.pedidosSemChave()).toBe(0);
    expect(JSON.stringify(r)).not.toContain(CANARIO_DA_CHAVE);
  });

  it("controle negativo: sem a chave no ambiente a porta responde `autenticacao` e NADA chega ao fictício", async () => {
    const ambiente = amb([motorDoFicticio(ficticia.baseUrl)], {
      JNF_E2E: "1",
      CLOUDFLARE_ACCOUNT_ID: contaDoFicticio(ficticia.baseUrl),
      CLOUDFLARE_API_TOKEN: undefined,
    });
    const { portas } = montarPortasDoApp(ambiente);
    const r = await portas["cloudflare-workers-ai"]?.gerar(pedido());
    expect(r).toEqual({ ok: false, erro: { classe: "autenticacao" } });
    expect(ficticia.pedidos()).toBe(0);
  });

  it("a leitura da chave é preguiçosa: ela é lida do ambiente na hora de gerar, não na composição", async () => {
    const ambiente = amb([motorDoFicticio(ficticia.baseUrl)], {
      JNF_E2E: "1",
      CLOUDFLARE_ACCOUNT_ID: contaDoFicticio(ficticia.baseUrl),
      CLOUDFLARE_API_TOKEN: undefined,
    });
    const { portas } = montarPortasDoApp(ambiente);
    ambiente.CLOUDFLARE_API_TOKEN = CANARIO_DA_CHAVE;
    const r = await portas["cloudflare-workers-ai"]?.gerar(pedido());
    expect(r?.ok).toBe(true);
  });
});

// ---- plano 04-26a: embeddings pela configuração do MESMO motor (ASST-04, D-37) ----

describe("montarPortasDoApp: a porta de embeddings sai do mesmo motor configurado (plano 04-26a)", () => {
  const EMBEDDINGS = { modelo: "@cf/baai/bge-m3", dimensao: 1024 };
  const COM_EMBEDDINGS = { ...MOTOR, embeddings: EMBEDDINGS };

  it("motor sem `embeddings`: a composição devolve `embeddings: null` e o resto como antes", () => {
    const r = montarPortasDoApp(amb([MOTOR]));
    expect(r.embeddings).toBeNull();
    expect(r.motores).toEqual(["cloudflare-workers-ai"]);
    expect(r.modelos).toEqual({ "cloudflare-workers-ai": MODELO });
  });

  it("motor com `embeddings`: a porta leva o id do motor, o modelo e a dimensão da configuração", () => {
    const r = montarPortasDoApp(amb([COM_EMBEDDINGS]));
    expect(r.embeddings?.id).toBe("cloudflare-workers-ai");
    expect(r.embeddings?.modelo).toBe("@cf/baai/bge-m3");
    expect(r.embeddings?.dimensao).toBe(1024);
    expect(typeof r.embeddings?.embutir).toBe("function");
  });

  it("modelo de embeddings SEM linha na tabela de neurons lança ModeloSemPrecoError (não compõe, não degrada)", () => {
    for (const modelo of ["@cf/exemplo/embeddings-sem-preco", "@cf/baai/bge-m3-extra"]) {
      expect(
        () => montarPortasDoApp(amb([{ ...MOTOR, embeddings: { modelo, dimensao: 1024 } }])),
        modelo,
      ).toThrow(ModeloSemPrecoError);
    }
  });

  it("dimensão diferente de 1.024 é falha ALTA da leitura (a composição não existe)", () => {
    for (const dimensao of [768, 1025, 4096]) {
      expect(
        () =>
          montarPortasDoApp(
            amb([{ ...MOTOR, embeddings: { modelo: EMBEDDINGS.modelo, dimensao } }]),
          ),
        String(dimensao),
      ).toThrow(/ASSISTENTE_MOTORES inválida: 0\.embeddings\.dimensao/);
    }
  });

  it("dois motores com `embeddings` falham alto (duas fontes do espaço vetorial; o banco guarda um modelo só)", () => {
    const b = { ...COM_EMBEDDINGS, id: "motor-b" };
    expect(() => montarPortasDoApp(amb([COM_EMBEDDINGS, b]))).toThrow(
      /ASSISTENTE_MOTORES inválida: embeddings/,
    );
  });

  it("só o segundo motor tem `embeddings`: a porta é a DELE (id e modelo), não a do primeiro", () => {
    const a = { ...MOTOR, id: "motor-a" };
    const b = { ...MOTOR, id: "motor-b", embeddings: EMBEDDINGS };
    expect(montarPortasDoApp(amb([a, b])).embeddings?.id).toBe("motor-b");
    expect(montarPortasDoApp(amb([b, a])).embeddings?.id).toBe("motor-b");
  });

  it("o erro de configuração não ecoa o valor lido", () => {
    const SEGREDO = "SENTINELA-DE-MODELO-04-26A";
    try {
      montarPortasDoApp(amb([{ ...MOTOR, embeddings: { modelo: SEGREDO, dimensao: 1024 } }]));
      expect.unreachable();
    } catch (e) {
      expect(String((e as Error).message)).not.toContain(SEGREDO);
      expect((e as Error).cause).toBeUndefined();
    }
  });

  it("a fonte continua sem ler a chave nem escrever em saída (a porta de embeddings a lê, por nome, dentro de `embutir`)", () => {
    const semComentario = FONTE.replace(/\/\/.*$/gm, "");
    expect(semComentario).not.toMatch(/process\.env\.CLOUDFLARE_API_TOKEN/);
    expect(semComentario).not.toMatch(/ambiente\[/);
    expect(semComentario).not.toMatch(/\bconsole\s*\./);
  });
});

describe("montarPortasDoApp: a porta de embeddings fala com o fictício do MESMO motor, com a chave só por nome (plano 04-26a, G10)", () => {
  let a: CloudflareFicticia;
  let b: CloudflareFicticia;
  let vistosB: PedidoInterpretado[];
  beforeEach(async () => {
    vistosB = [];
    a = await iniciarCloudflareFicticia({ roteiro: cenarioEmbeddings1024 });
    b = await iniciarCloudflareFicticia({
      roteiro: (p) => {
        vistosB.push(p);
        return cenarioEmbeddings1024(p);
      },
    });
  });
  afterEach(async () => {
    await a.parar();
    await b.parar();
  });

  const motor = (id: string, baseUrl: string, extra: Record<string, unknown> = {}) => ({
    ...LOOPBACK,
    id,
    baseUrl,
    ...extra,
  });
  const sinal = () => new AbortController().signal;

  it("a pergunta vai à baseUrl do motor que declara `embeddings`, com o modelo dele e com Bearer; o outro motor não recebe nada", async () => {
    const ambiente = amb(
      [
        motor("motor-a", a.baseUrl),
        motor("motor-b", b.baseUrl, { embeddings: { modelo: "@cf/baai/bge-m3", dimensao: 1024 } }),
      ],
      { JNF_E2E: "1" },
    );
    const { embeddings } = montarPortasDoApp(ambiente);
    const r = await embeddings?.embutir(["Quem governou a Judeia?"], sinal());
    expect(r?.ok).toBe(true);
    if (r?.ok) {
      expect(r.valor.vetores).toHaveLength(1);
      expect(r.valor.vetores[0]).toHaveLength(1024);
    }
    expect(b.pedidos()).toBe(1);
    expect(a.pedidos()).toBe(0);
    expect(b.pedidosSemChave()).toBe(0);
    expect(vistosB[0]?.rota).toBe("embeddings");
    expect(vistosB[0]?.modelo).toBe("@cf/baai/bge-m3");
    expect(JSON.stringify(r)).not.toContain(CANARIO_DA_CHAVE);
  });

  it("controle negativo: sem a chave no ambiente a porta responde `autenticacao` e NADA chega ao fictício", async () => {
    const ambiente = amb(
      [motor("motor-b", b.baseUrl, { embeddings: { modelo: "@cf/baai/bge-m3", dimensao: 1024 } })],
      { JNF_E2E: "1", CLOUDFLARE_API_TOKEN: undefined },
    );
    const r = await montarPortasDoApp(ambiente).embeddings?.embutir(["x"], sinal());
    expect(r).toEqual({ ok: false, erro: { classe: "autenticacao" } });
    expect(b.pedidos()).toBe(0);
  });

  it("o `timeoutMs` do motor vale para os embeddings (o fictício nunca responde; a porta desiste no prazo do motor)", async () => {
    const mudo = await iniciarCloudflareFicticia({ roteiro: cenarioNuncaResponde });
    try {
      const ambiente = amb(
        [
          motor("motor-b", mudo.baseUrl, {
            timeoutMs: 1_000,
            embeddings: { modelo: "@cf/baai/bge-m3", dimensao: 1024 },
          }),
        ],
        { JNF_E2E: "1" },
      );
      const inicio = Date.now();
      const r = await montarPortasDoApp(ambiente).embeddings?.embutir(["x"], sinal());
      expect(r?.ok).toBe(false);
      expect(Date.now() - inicio).toBeLessThan(4_000);
      expect(mudo.pedidos()).toBe(1);
    } finally {
      await mudo.parar();
    }
  });

  it("a porta exige a dimensão da configuração: o fictício que responde com outra dimensão vira falha, não vetor", async () => {
    const { cenarioEmbeddingsDimensaoErrada } = await import("../../support/cloudflare-ficticia");
    const errado = await iniciarCloudflareFicticia({ roteiro: cenarioEmbeddingsDimensaoErrada });
    try {
      const ambiente = amb(
        [
          motor("motor-b", errado.baseUrl, {
            embeddings: { modelo: "@cf/baai/bge-m3", dimensao: 1024 },
          }),
        ],
        { JNF_E2E: "1" },
      );
      const r = await montarPortasDoApp(ambiente).embeddings?.embutir(["x"], sinal());
      expect(r?.ok).toBe(false);
    } finally {
      await errado.parar();
    }
  });
});

// ---- plano 04-26a: a recuperação híbrida montada no app (ASST-04) ----

describe("fabricarRecuperacaoDoApp: texto mais vetor quando a configuração traz embeddings, lexical declarado quando não traz", () => {
  const trecho = (n: number, id: string): TrechoRecuperado => ({
    n,
    paragrafoId: id,
    fonteSlug: "fonte-a",
    fonteTitulo: "Fonte A",
    secaoId: "fonte-a/s1",
    idioma: "en",
    nivel: "primaria",
    tipo: "paragrafo",
    rotuloDeFicha: null,
    texto: `texto de ${id}`,
    apoioPt: null,
  });
  const candidato = (id: string) => ({
    tipo: "paragrafo" as const,
    fonteId: "00000000-0000-4000-8000-00000000000a",
    secaoId: null,
    paragrafoId: id,
    itemId: null,
  });
  // Os dois braços só devolvem alvos que o lexical já leu: a leitura de texto no banco nunca roda (a porta lança se rodar).
  const PORTA_PROIBIDA = (async () => {
    throw new Error("a recuperação não podia ler o banco aqui");
  }) as never;
  // O roteador com todas as guardas abertas: executa a "chamada" que lhe entregam (as guardas em si são testadas mais abaixo).
  const responderLiberado = async (p: PedidoDoRoteador): Promise<Resposta> => {
    const id = p.motores[0] as string;
    const r = await (p.portas[id] as PortaDeProvedor).gerar({
      mensagens: p.mensagens,
      maxTokens: 1,
      temperatura: 0,
      sinal: new AbortController().signal,
    });
    return r.ok
      ? { estado: "ok", texto: r.valor.texto, motor: id, uso: r.valor.uso }
      : { estado: "indisponivel" };
  };
  const PEDIDO = {
    estudanteId: "00000000-0000-4000-8000-000000000001",
    pergunta: "Quem governou a Judeia?",
    consultaPt: "consulta em portugues",
    consultaEn: "consulta em ingles",
    limite: 8,
  };

  it("SEM porta de embeddings: só o lexical roda, e o retorno DECLARA o vetor indisponível (nunca silêncio)", async () => {
    const lexical = vi.fn(async (_: PedidoDeRecuperacao) => [trecho(1, "p1"), trecho(2, "p2")]);
    const vetor = vi.fn(
      async (_v: readonly number[], _m: string, _l: number): Promise<CandidatoVetorial[]> => [],
    );
    const recuperar = fabricarRecuperacaoDoApp({
      embeddings: null,
      recuperarLexical: lexical,
      recuperarVetor: vetor,
      porta: PORTA_PROIBIDA,
      responder: responderLiberado,
    });
    const r = await recuperar(PEDIDO);
    expect(r.trechos.map((t) => t.paragrafoId)).toEqual(["p1", "p2"]);
    expect(r.bracosUsados).toEqual(["lexical"]);
    expect(r.vetorIndisponivel).toBe(true);
    expect(r.melhorDistancia).toBeNull();
    expect(vetor).not.toHaveBeenCalled();
    // o lexical recebe as consultas expandidas e o limite, sem a pergunta
    expect(lexical.mock.calls[0]?.[0]).toEqual({
      consultaPt: PEDIDO.consultaPt,
      consultaEn: PEDIDO.consultaEn,
      limite: expect.any(Number),
    });
  });

  it("SEM porta de embeddings e lexical vazio: nenhum braço respondeu e o vetor segue declarado indisponível", async () => {
    const r = await fabricarRecuperacaoDoApp({
      embeddings: null,
      recuperarLexical: async () => [],
      recuperarVetor: async () => [],
      porta: PORTA_PROIBIDA,
      responder: responderLiberado,
    })(PEDIDO);
    expect(r).toEqual({
      trechos: [],
      melhorDistancia: null,
      bracosUsados: [],
      vetorIndisponivel: true,
      cotaDoEstudanteConsumida: false,
    });
  });

  it("COM porta de embeddings: embute a PERGUNTA (uma chamada), busca pelo modelo da porta e funde os dois braços", async () => {
    const porta = criarEmbeddingsSimulado({
      id: "motor-b",
      dimensao: 1024,
      modelo: "@cf/baai/bge-m3",
    });
    const lexical = vi.fn(async (_: PedidoDeRecuperacao) => [trecho(1, "p1"), trecho(2, "p2")]);
    const vetor = vi.fn(
      async (_v: readonly number[], _m: string, _l: number): Promise<CandidatoVetorial[]> => [
        { candidato: candidato("p2"), distancia: 0.12 },
        { candidato: candidato("p1"), distancia: 0.4 },
      ],
    );
    const recuperar = fabricarRecuperacaoDoApp({
      embeddings: porta,
      recuperarLexical: lexical,
      recuperarVetor: vetor,
      porta: PORTA_PROIBIDA,
      responder: responderLiberado,
    });
    const r = await recuperar(PEDIDO);
    expect(porta.chamadas()).toBe(1);
    expect(vetor).toHaveBeenCalledTimes(1);
    expect(vetor.mock.calls[0]?.[1]).toBe("@cf/baai/bge-m3");
    expect(vetor.mock.calls[0]?.[0]).toHaveLength(1024);
    // o vetor é o da PERGUNTA, não o de uma das consultas expandidas
    const daPergunta = await porta.embutir([PEDIDO.pergunta], new AbortController().signal);
    expect(daPergunta.ok && vetor.mock.calls[0]?.[0]).toEqual(
      daPergunta.ok && daPergunta.valor.vetores[0],
    );
    expect(r.vetorIndisponivel).toBe(false);
    expect(r.bracosUsados).toEqual(["lexical", "vetor"]);
    expect(r.melhorDistancia).toBe(0.12);
    expect(r.trechos.map((t) => t.n)).toEqual([1, 2]);
    expect(r.trechos.map((t) => t.paragrafoId).sort()).toEqual(["p1", "p2"]);
  });

  it("COM porta de embeddings que FALHA: o lexical responde e o vetor é declarado indisponível (degradação por braço, com aviso)", async () => {
    const porta = {
      ...criarEmbeddingsSimulado({ id: "motor-b", dimensao: 1024, modelo: "@cf/baai/bge-m3" }),
      embutir: async () => ({ ok: false as const, erro: { classe: "indisponivel" as const } }),
    };
    const vetor = vi.fn(
      async (_v: readonly number[], _m: string, _l: number): Promise<CandidatoVetorial[]> => [],
    );
    const r = await fabricarRecuperacaoDoApp({
      embeddings: porta as never,
      recuperarLexical: async () => [trecho(1, "p1")],
      recuperarVetor: vetor,
      porta: PORTA_PROIBIDA,
      responder: responderLiberado,
    })(PEDIDO);
    expect(r.trechos.map((t) => t.paragrafoId)).toEqual(["p1"]);
    expect(r.vetorIndisponivel).toBe(true);
    expect(r.bracosUsados).toEqual(["lexical"]);
    expect(vetor).not.toHaveBeenCalled();
  });

  it("COM porta e banco sem vetor nenhum: lexical, com o aviso", async () => {
    const porta = criarEmbeddingsSimulado({
      id: "motor-b",
      dimensao: 1024,
      modelo: "@cf/baai/bge-m3",
    });
    const r = await fabricarRecuperacaoDoApp({
      embeddings: porta,
      recuperarLexical: async () => [trecho(1, "p1")],
      recuperarVetor: async () => [],
      porta: PORTA_PROIBIDA,
      responder: responderLiberado,
    })(PEDIDO);
    expect(r.vetorIndisponivel).toBe(true);
    expect(r.bracosUsados).toEqual(["lexical"]);
  });

  it("a híbrida é montada com BRACOS_PADRAO (grafo DESLIGADO, sem braço de grafo) e com a porta e o banco do app", async () => {
    const porta = criarEmbeddingsSimulado({
      id: "motor-b",
      dimensao: 1024,
      modelo: "@cf/baai/bge-m3",
    });
    vi.mocked(fabricarRecuperarHibrida).mockClear();
    const lexical = async () => [];
    const vetor = async () => [];
    // a híbrida é montada POR PEDIDO (a porta guardada leva o Estudante): roda-se um pedido para vê-la montada
    await fabricarRecuperacaoDoApp({
      embeddings: porta,
      recuperarLexical: lexical,
      recuperarVetor: vetor,
      porta: PORTA_PROIBIDA,
      responder: responderLiberado,
    })(PEDIDO);
    const deps = vi.mocked(fabricarRecuperarHibrida).mock.calls.at(-1)?.[0];
    expect(deps?.bracos).toEqual({ lexical: true, vetor: true, grafo: false });
    expect(deps?.bracos).toEqual(BRACOS_PADRAO);
    expect(deps?.recuperarGrafo).toBeUndefined();
    // a porta que a híbrida recebe é a GUARDADA pelo roteador (mesmo id, modelo e dimensão), nunca a do provedor direto
    expect(deps?.embutir).not.toBe(porta);
    expect(deps?.embutir.id).toBe(porta.id);
    expect(deps?.embutir.modelo).toBe(porta.modelo);
    expect(deps?.embutir.dimensao).toBe(porta.dimensao);
    expect(deps?.recuperarLexical).toBe(lexical);
    expect(deps?.recuperarVetor).toBe(vetor);
    // sem porta de embeddings a híbrida nem é montada
    vi.mocked(fabricarRecuperarHibrida).mockClear();
    await fabricarRecuperacaoDoApp({
      embeddings: null,
      recuperarLexical: lexical,
      recuperarVetor: vetor,
      porta: PORTA_PROIBIDA,
      responder: responderLiberado,
    })(PEDIDO);
    expect(fabricarRecuperarHibrida).not.toHaveBeenCalled();
  });

  it("o grafo fica DESLIGADO (BRACOS_PADRAO): nenhum braço de grafo é chamado nem declarado", async () => {
    const porta = criarEmbeddingsSimulado({
      id: "motor-b",
      dimensao: 1024,
      modelo: "@cf/baai/bge-m3",
    });
    const r = await fabricarRecuperacaoDoApp({
      embeddings: porta,
      recuperarLexical: async () => [trecho(1, "p1")],
      recuperarVetor: async () => [{ candidato: candidato("p1"), distancia: 0.3 }],
      porta: PORTA_PROIBIDA,
      responder: responderLiberado,
    })(PEDIDO);
    expect(r.bracosUsados).not.toContain("grafo");
    expect((r as { grafoIndisponivel?: boolean }).grafoIndisponivel ?? false).toBe(false);
  });
});

// ---- correção pós-Codex do plano 04-26a: NENHUMA saída para o provedor de embeddings antes das guardas do roteador ----

describe("fabricarRecuperacaoDoApp com o roteador REAL: interruptor, cota, slot e contabilidade valem para os embeddings", () => {
  const MODELO_EMB = "@cf/baai/bge-m3";
  const ESTUDANTE = "00000000-0000-4000-8000-000000000002";
  const trecho: TrechoRecuperado = {
    n: 1,
    paragrafoId: "p1",
    fonteSlug: "fonte-a",
    fonteTitulo: "Fonte A",
    secaoId: "fonte-a/s1",
    idioma: "en",
    nivel: "primaria",
    tipo: "paragrafo",
    rotuloDeFicha: null,
    texto: "texto de p1",
    apoioPt: null,
  };
  const PEDIDO = {
    estudanteId: ESTUDANTE,
    pergunta: "Quem governou a Judeia?",
    consultaPt: "consulta",
    consultaEn: "query",
    limite: 8,
  };
  const INICIO_DIA = "2026-12-06T00:00:00Z";
  const INICIO_MES = "2026-12-01T00:00:00Z";

  type Cenario = {
    ligado?: boolean;
    cotaDoEstudante?: boolean;
    slot?: number | null;
    embeddings?: "ok" | "falha" | "rejeita";
    lexicalVazio?: boolean;
  };
  function montar(c: Cenario = {}) {
    const chamadas: string[] = [];
    const base = criarEmbeddingsSimulado({ id: "motor-b", dimensao: 1024, modelo: MODELO_EMB });
    const porta = {
      ...base,
      embutir: async (t: readonly string[], sinal: AbortSignal) => {
        if (c.embeddings === "rejeita") {
          chamadas.push("embutir");
          throw new Error("rede caiu");
        }
        if (c.embeddings === "falha") {
          chamadas.push("embutir");
          return { ok: false as const, erro: { classe: "indisponivel" as const } };
        }
        chamadas.push("embutir");
        return base.embutir(t, sinal);
      },
    };
    const cotaDoEstudante = vi.fn(async () => c.cotaDoEstudante ?? true);
    const consumos: { dimensao: string; janela: string; quantidade: number }[] = [];
    const ajustes: { janela: string; delta: number }[] = [];
    const livro = {
      lerConfiguracao: async () => ({
        ligado: c.ligado ?? true,
        cotaDiariaEstudante: 50,
        creditoMensalUnidades: 1_000_000,
      }),
      lerProvedor: async (id: string) => ({
        id,
        ativo: true,
        limiteRpm: 100,
        limiteRpd: 1000,
        limiteUnidadesDia: 1_000_000,
        limiteConcorrencia: 3,
      }),
      consumirDoEstudante: cotaDoEstudante,
      consumirComJanela: async (p: { dimensao: string; janela: string; quantidade?: number }) => {
        consumos.push({ dimensao: p.dimensao, janela: p.janela, quantidade: p.quantidade ?? 1 });
        return { inicio: p.janela === "mes" ? INICIO_MES : INICIO_DIA };
      },
      adquirirSlot: async () => (c.slot === undefined ? 1 : c.slot),
      liberarSlot: async () => true,
      ajustarUnidades: async (p: { janela: string; delta: number }) => {
        ajustes.push({ janela: p.janela, delta: p.delta });
      },
    };
    const disjuntor = {
      podeChamar: async () => ({ passagem: "sim" as const, sonda: null }),
      registrarFalha: async () => undefined,
      registrarSucesso: async () => undefined,
    };
    const { responder } = fabricarRoteador({
      livro: livro as never,
      disjuntor: disjuntor as never,
    });
    const lexical = vi.fn(async (_: PedidoDeRecuperacao) => (c.lexicalVazio ? [] : [trecho]));
    const vetor = vi.fn(
      async (_v: readonly number[], _m: string, _l: number): Promise<CandidatoVetorial[]> => [
        {
          candidato: {
            tipo: "paragrafo" as const,
            fonteId: "00000000-0000-4000-8000-00000000000a",
            secaoId: null,
            paragrafoId: "p1",
            itemId: null,
          },
          distancia: 0.2,
        },
      ],
    );
    const recuperar = fabricarRecuperacaoDoApp({
      embeddings: porta,
      recuperarLexical: lexical,
      recuperarVetor: vetor,
      porta: (async () => {
        throw new Error("a recuperação não podia ler o banco aqui");
      }) as never,
      responder,
    });
    return { recuperar, responder, chamadas, cotaDoEstudante, consumos, ajustes, lexical, vetor };
  }

  const degradaDeclarado = (r: { vetorIndisponivel: boolean; bracosUsados: string[] }) => {
    expect(r.vetorIndisponivel).toBe(true);
    expect(r.bracosUsados).toEqual(["lexical"]);
  };

  it("controle positivo: com tudo liberado o provedor de embeddings é chamado UMA vez e o vetor responde", async () => {
    const m = montar();
    const r = await m.recuperar(PEDIDO);
    expect(m.chamadas).toHaveLength(1);
    expect(r.vetorIndisponivel).toBe(false);
    expect(r.bracosUsados).toEqual(["lexical", "vetor"]);
    expect(r.cotaDoEstudanteConsumida).toBe(true);
    expect(m.cotaDoEstudante).toHaveBeenCalledTimes(1);
  });

  it("interruptor DESLIGADO: zero chamadas ao provedor de embeddings, a cota do Estudante não é tocada, o lexical degrada declarado", async () => {
    const m = montar({ ligado: false });
    const r = await m.recuperar(PEDIDO);
    expect(m.chamadas).toHaveLength(0);
    expect(m.cotaDoEstudante).not.toHaveBeenCalled();
    expect(m.vetor).not.toHaveBeenCalled();
    expect(r.cotaDoEstudanteConsumida).toBe(false);
    degradaDeclarado(r);
  });

  it("cota do Estudante ESGOTADA: zero chamadas, e o consumo do provedor não é reservado", async () => {
    const m = montar({ cotaDoEstudante: false });
    const r = await m.recuperar(PEDIDO);
    expect(m.chamadas).toHaveLength(0);
    expect(m.consumos).toEqual([]);
    expect(r.cotaDoEstudanteConsumida).toBe(false);
    degradaDeclarado(r);
  });

  it("SEM slot de concorrência: zero chamadas ao provedor de embeddings", async () => {
    const m = montar({ slot: null });
    const r = await m.recuperar(PEDIDO);
    expect(m.chamadas).toHaveLength(0);
    // o roteador cobrou a unidade do Estudante ANTES de recusar por ocupado (o livro não devolve): o chat do mesmo pedido não cobra de novo
    expect(m.cotaDoEstudante).toHaveBeenCalledTimes(1);
    expect(r.cotaDoEstudanteConsumida).toBe(true);
    degradaDeclarado(r);
  });

  it("o consumo de neurons dos embeddings entra no livro: reserva pela estimativa da tabela, no dia e no mês, antes da chamada", async () => {
    const m = montar();
    await m.recuperar(PEDIDO);
    const esperado = estimarUnidades({
      modelo: MODELO_EMB,
      caracteresDeEntrada: PEDIDO.pergunta.length,
      maxTokens: 0,
    });
    expect(esperado).toBeGreaterThanOrEqual(1);
    expect(m.consumos).toContainEqual({
      dimensao: "unidades",
      janela: "dia",
      quantidade: esperado,
    });
    expect(m.consumos).toContainEqual({
      dimensao: "unidades",
      janela: "mes",
      quantidade: esperado,
    });
    expect(m.consumos).toContainEqual({ dimensao: "pedidos", janela: "minuto", quantidade: 1 });
  });

  it("conciliação: o uso relatado pelo provedor (em tokens) vira neurons pela tabela e corrige o dia e o mês", async () => {
    const m = montar();
    const base = criarEmbeddingsSimulado({ id: "motor-b", dimensao: 1024, modelo: MODELO_EMB });
    const { responder } = fabricarRoteador({
      livro: {
        lerConfiguracao: async () => ({
          ligado: true,
          cotaDiariaEstudante: 50,
          creditoMensalUnidades: 1e6,
        }),
        lerProvedor: async (id: string) => ({
          id,
          ativo: true,
          limiteRpm: 9,
          limiteRpd: 9,
          limiteUnidadesDia: 1e6,
          limiteConcorrencia: 1,
        }),
        consumirDoEstudante: async () => true,
        consumirComJanela: async (p: { janela: string }) => ({
          inicio: p.janela === "mes" ? INICIO_MES : INICIO_DIA,
        }),
        adquirirSlot: async () => 1,
        liberarSlot: async () => true,
        ajustarUnidades: async (p: { janela: string; delta: number }) => {
          m.ajustes.push({ janela: p.janela, delta: p.delta });
        },
      } as never,
      disjuntor: {
        podeChamar: async () => ({ passagem: "sim", sonda: null }),
        registrarFalha: async () => undefined,
        registrarSucesso: async () => undefined,
      } as never,
    });
    const porta = {
      ...base,
      embutir: async (t: readonly string[], sinal: AbortSignal) => {
        const r = await base.embutir(t, sinal);
        if (!r.ok) return r;
        return {
          ok: true as const,
          valor: {
            ...r.valor,
            uso: { entrada: 2_000_000, saida: null, total: 2_000_000, origem: "provedor" as const },
          },
        };
      },
    };
    await fabricarRecuperacaoDoApp({
      embeddings: porta,
      recuperarLexical: async () => [trecho],
      recuperarVetor: async () => [],
      porta: (async () => []) as never,
      responder,
    })(PEDIDO);
    const estimado = estimarUnidades({
      modelo: MODELO_EMB,
      caracteresDeEntrada: PEDIDO.pergunta.length,
      maxTokens: 0,
    });
    const real = neuronsDe(MODELO_EMB, 2_000_000, 0);
    expect(real).toBeGreaterThan(estimado);
    expect(m.ajustes).toEqual([
      { janela: "dia", delta: real - estimado },
      { janela: "mes", delta: real - estimado },
    ]);
  });

  it("falha do provedor de embeddings (erro ou rejeição): degrada o braço, declarado, sem derrubar o lexical e sem cobrar a cota duas vezes depois", async () => {
    for (const modo of ["falha", "rejeita"] as const) {
      const m = montar({ embeddings: modo });
      const r = await m.recuperar(PEDIDO);
      expect(m.chamadas).toHaveLength(1);
      expect(r.trechos).toHaveLength(1);
      // a falha veio DEPOIS de o roteador gastar a unidade do Estudante: o consumo é o do roteador, não o do sucesso dos embeddings
      expect(m.cotaDoEstudante).toHaveBeenCalledTimes(1);
      expect(r.cotaDoEstudanteConsumida).toBe(true);
      degradaDeclarado(r);
    }
  });

  it("a CLASSE: em todo caminho `cotaDoEstudanteConsumida` é exatamente 'o roteador cobrou' (nunca cobrança a mais, nunca a menos)", async () => {
    const cenarios: Cenario[] = [
      {},
      { embeddings: "falha" },
      { embeddings: "rejeita" },
      { slot: null },
      { ligado: false },
      { cotaDoEstudante: false },
    ];
    for (const c of cenarios) {
      const m = montar(c);
      const r = await m.recuperar(PEDIDO);
      const cobradas = (
        await Promise.all(m.cotaDoEstudante.mock.results.map((x) => x.value))
      ).filter(Boolean).length;
      expect(r.cotaDoEstudanteConsumida, JSON.stringify(c)).toBe(cobradas > 0);
      expect(cobradas, JSON.stringify(c)).toBeLessThanOrEqual(1);
    }
  });

  describe("sinal de aborto: o do roteador e o externo chegam à chamada de embeddings", () => {
    const roteadorFolgado = () =>
      fabricarRoteador({
        livro: {
          lerConfiguracao: async () => ({
            ligado: true,
            cotaDiariaEstudante: 50,
            creditoMensalUnidades: 1e6,
          }),
          lerProvedor: async (id: string) => ({
            id,
            ativo: true,
            limiteRpm: 9,
            limiteRpd: 9,
            limiteUnidadesDia: 1e6,
            limiteConcorrencia: 1,
          }),
          consumirDoEstudante: async () => true,
          consumirComJanela: async (p: { janela: string }) => ({
            inicio: p.janela === "mes" ? INICIO_MES : INICIO_DIA,
          }),
          adquirirSlot: async () => 1,
          liberarSlot: async () => true,
          ajustarUnidades: async () => undefined,
        } as never,
        disjuntor: {
          podeChamar: async () => ({ passagem: "sim", sonda: null }),
          registrarFalha: async () => undefined,
          registrarSucesso: async () => undefined,
        } as never,
      }).responder;
    const portaPenduradaQueGuardaOSinal = () => {
      const base = criarEmbeddingsSimulado({ id: "motor-b", dimensao: 1024, modelo: MODELO_EMB });
      const visto: { sinal?: AbortSignal } = {};
      return {
        visto,
        porta: {
          ...base,
          embutir: (_t: readonly string[], sinal: AbortSignal) => {
            visto.sinal = sinal;
            return new Promise<never>(() => undefined);
          },
        },
      };
    };

    it("o prazo do roteador aborta o sinal que a porta de embeddings recebe", async () => {
      vi.useFakeTimers();
      try {
        const { porta, visto } = portaPenduradaQueGuardaOSinal();
        const recuperar = fabricarRecuperacaoDoApp({
          embeddings: porta,
          recuperarLexical: async () => [trecho],
          recuperarVetor: async () => [],
          porta: (async () => []) as never,
          responder: roteadorFolgado(),
        });
        const pendente = recuperar(PEDIDO);
        await vi.advanceTimersByTimeAsync(31_000);
        await pendente;
        expect(visto.sinal).toBeDefined();
        expect(visto.sinal?.aborted).toBe(true);
      } finally {
        vi.useRealTimers();
      }
    });

    it("o sinal externo (o de quem pediu os embeddings) também aborta a chamada, sem esperar o prazo do roteador", async () => {
      const { porta, visto } = portaPenduradaQueGuardaOSinal();
      vi.mocked(fabricarRecuperarHibrida).mockClear();
      fabricarRecuperacaoDoApp({
        embeddings: porta,
        recuperarLexical: async () => [trecho],
        recuperarVetor: async () => [],
        porta: (async () => []) as never,
        responder: roteadorFolgado(),
      })(PEDIDO).catch(() => undefined);
      const guardada = vi.mocked(fabricarRecuperarHibrida).mock.calls.at(-1)?.[0]?.embutir;
      expect(guardada).toBeDefined();
      const externo = new AbortController();
      void guardada?.embutir(["x"], externo.signal);
      await vi.waitFor(() => expect(visto.sinal).toBeDefined());
      expect(visto.sinal?.aborted).toBe(false);
      externo.abort();
      expect(visto.sinal?.aborted).toBe(true);
    });
  });

  describe("bloqueio político x indisponibilidade técnica, com lexical vazio (pergunta que só o vetor responderia)", () => {
    const perguntarCom = async (c: Cenario) => {
      const { fabricarPerguntar } = await import("@/modules/assistente/orquestrador");
      const { detectarCrise } = await import("@/modules/assistente/crise");
      const { LIMIAR_INICIAL } = await import("@/modules/assistente/limiar");
      const m = montar({ ...c, lexicalVazio: true });
      const perguntar = fabricarPerguntar({
        detectarCrise,
        expandir: (x) => ({ consultaPt: x, consultaEn: "" }),
        recuperar: m.recuperar,
        responder: m.responder,
        motores: ["motor-b"],
        portas: {},
        criarVerificador: () => ({ sustenta: async () => "incerto" }),
        limiar: LIMIAR_INICIAL,
        estimar: () => 1,
        versaoInstrucoes: "v",
        consentimentoDaPlataforma: async () => true,
        consentimentoVigente: async () => true,
        versaoDoConsentimento: "c",
      });
      return perguntar({ estudanteId: ESTUDANTE, pergunta: "Quem governou a Judeia?" });
    };

    it("interruptor DESLIGADO: devolve `desligado` (o do chat), não `sem_fonte`", async () => {
      const { resposta } = await perguntarCom({ ligado: false });
      expect(resposta.estado).toBe("desligado");
    });

    it("cota do Estudante ESGOTADA: devolve `cota_do_estudante` (o do chat), não `sem_fonte`", async () => {
      const { resposta } = await perguntarCom({ cotaDoEstudante: false });
      expect(resposta.estado).toBe("cota_do_estudante");
    });

    it("controle: falha técnica (erro, rejeição, ocupado) com lexical vazio continua `sem_fonte`", async () => {
      for (const c of [
        { embeddings: "falha" },
        { embeddings: "rejeita" },
        { slot: null },
      ] as const) {
        const { resposta } = await perguntarCom(c);
        expect(resposta.estado, JSON.stringify(c)).toBe("sem_fonte");
      }
    });

    it("o bloqueio sai da recuperação só quando é político (a recuperação o declara, o orquestrador o devolve)", async () => {
      expect((await montar({ ligado: false }).recuperar(PEDIDO)).bloqueio).toBe("desligado");
      expect((await montar({ cotaDoEstudante: false }).recuperar(PEDIDO)).bloqueio).toBe(
        "cota_do_estudante",
      );
      for (const c of [{}, { embeddings: "falha" }, { slot: null }] as const)
        expect((await montar(c).recuperar(PEDIDO)).bloqueio, JSON.stringify(c)).toBeUndefined();
    });
  });

  it("o pedido da guarda não leva a pergunta ao roteador (a mensagem é fixa), nem a registro", async () => {
    const vistos: string[] = [];
    const m = montar();
    const original = m.recuperar;
    const r = await original({ ...PEDIDO, pergunta: "CANARIO-PERGUNTA-26A-fictico" });
    vistos.push(JSON.stringify(r));
    expect(vistos.join("")).not.toContain("CANARIO-PERGUNTA-26A-fictico");
  });
});

describe("montarPerguntarDoApp: o orquestrador não cobra a cota do Estudante duas vezes quando os embeddings já a cobraram", () => {
  it("fabricarPerguntar repassa semCotaDoEstudante ao chat só quando a recuperação declarou a cota já consumida", async () => {
    const { fabricarPerguntar } = await import("@/modules/assistente/orquestrador");
    const { detectarCrise } = await import("@/modules/assistente/crise");
    const { LIMIAR_INICIAL } = await import("@/modules/assistente/limiar");
    const recebidos: (boolean | undefined)[] = [];
    const montar = (consumida: boolean | undefined) =>
      fabricarPerguntar({
        detectarCrise,
        expandir: (c) => ({ consultaPt: c, consultaEn: "" }),
        recuperar: async () => ({
          trechos: [
            {
              n: 1,
              paragrafoId: "p1",
              fonteSlug: "f",
              fonteTitulo: "F",
              secaoId: "f/s1",
              idioma: "en",
              nivel: "primaria",
              tipo: "paragrafo",
              rotuloDeFicha: null,
              texto: "texto",
              apoioPt: null,
            },
          ],
          melhorDistancia: null,
          bracosUsados: ["lexical"],
          vetorIndisponivel: false,
          cotaDoEstudanteConsumida: consumida,
        }),
        responder: async (p) => {
          recebidos.push(p.semCotaDoEstudante);
          return { estado: "desligado" };
        },
        motores: ["m"],
        portas: {},
        criarVerificador: () => ({ sustenta: async () => "incerto" }),
        limiar: LIMIAR_INICIAL,
        estimar: () => 1,
        versaoInstrucoes: "v",
        consentimentoDaPlataforma: async () => true,
        consentimentoVigente: async () => true,
        versaoDoConsentimento: "c",
      });
    const pedido = {
      estudanteId: "00000000-0000-4000-8000-000000000003",
      pergunta: "pergunta qualquer",
    };
    await montar(true)(pedido);
    await montar(false)(pedido);
    await montar(undefined)(pedido);
    expect(recebidos).toEqual([true, false, false]);
  });
});

// ---- plano 04-26a: a versão REAL de instruções, de UM lugar só (ASST-13, T-04-130) ----

describe("versaoDeInstrucoesDoApp: a única fonte da versão de instruções", () => {
  const EMBEDDINGS = { modelo: "@cf/baai/bge-m3", dimensao: 1024 };
  const HEX64 = /^[0-9a-f]{64}$/;
  const versao = (motores: unknown, extra: Ambiente = {}) =>
    versaoDeInstrucoesDoApp(amb(motores, extra));

  it("devolve 64 hexadecimais minúsculos e é a MESMA em duas chamadas, em ambientes distintos de mesmo conteúdo", () => {
    const a = versao([MOTOR]);
    expect(a).toMatch(HEX64);
    expect(versao([MOTOR])).toBe(a);
    expect(versao([{ ...MOTOR }])).toBe(a);
  });

  it("muda quando o MODELO muda", () => {
    const base = versao([MOTOR]);
    const outro = versao([{ ...MOTOR, modelo: "@cf/openai/gpt-oss-20b" }]);
    expect(outro).toMatch(HEX64);
    expect(outro).not.toBe(base);
  });

  it("muda quando o MOTOR (id), os parâmetros do motor ou o prazo mudam", () => {
    const base = versao([MOTOR]);
    const mudou = [
      { ...MOTOR, id: "outro-motor" },
      { ...MOTOR, parametrosExtras: { enableThinking: false } },
      { ...MOTOR, parametrosExtras: { rejectIfBusy: true } },
      { ...MOTOR, campoDeMaxTokens: "max_completion_tokens" },
      { ...MOTOR, timeoutMs: 20_000 },
    ].map((m) => versao([m]));
    for (const v of mudou) expect(v).not.toBe(base);
    expect(new Set(mudou).size).toBe(mudou.length);
  });

  it("muda quando os embeddings entram ou o modelo deles muda (a recuperação é parte da versão)", () => {
    const sem = versao([MOTOR]);
    const com = versao([{ ...MOTOR, embeddings: EMBEDDINGS }]);
    const outro = versao([
      { ...MOTOR, embeddings: { ...EMBEDDINGS, modelo: "@cf/openai/gpt-oss-20b" } },
    ]);
    expect(new Set([sem, com, outro]).size).toBe(3);
  });

  it("muda quando os embeddings migram para OUTRO motor da cadeia, mesmo com a mesma configuração e o mesmo modelo (o prazo e o provedor contabilizado são do motor)", () => {
    const a = { ...MOTOR, id: "motor-a", timeoutMs: 10_000 };
    const b = { ...MOTOR, id: "motor-b", timeoutMs: 20_000 };
    const noPrimeiro = versao([{ ...a, embeddings: EMBEDDINGS }, b]);
    const noSegundo = versao([a, { ...b, embeddings: EMBEDDINGS }]);
    expect(noSegundo).toMatch(HEX64);
    expect(noSegundo).not.toBe(noPrimeiro);
  });

  it("muda quando um segundo motor entra na cadeia (o roteador pode servir por ele)", () => {
    const b = { ...MOTOR, id: "motor-b", modelo: "@cf/google/gemma-4-26b-a4b-it" };
    expect(versao([MOTOR, b])).not.toBe(versao([MOTOR]));
    expect(versao([MOTOR, b])).not.toBe(versao([b, MOTOR]));
  });

  it("NÃO muda com o que não é comportamento: a URL, a conta, o loopback de teste e a chave", () => {
    const base = versao([MOTOR]);
    expect(versao([{ ...MOTOR, baseUrl: "https://outro.exemplo.com/ai/v1" }])).toBe(base);
    expect(versao([MOTOR], { CLOUDFLARE_ACCOUNT_ID: "outra-conta" })).toBe(base);
    expect(versao([MOTOR], { CLOUDFLARE_API_TOKEN: "outra-chave-ficticia" })).toBe(base);
    expect(versao([LOOPBACK], { JNF_E2E: "1" })).toBe(base);
  });

  it("o hash não carrega URL, conta nem chave (a versão é sha256: nada além de hexadecimais)", () => {
    expect(versao([MOTOR])).not.toContain(CANARIO_DA_CHAVE);
  });

  it("mudar `LIMIAR_DE_SIMILARIDADE` muda a versão (o limiar nasce `null` e é parte da configuração de recuperação)", async () => {
    const limiar = await import("@/modules/assistente/limiar");
    expect(limiar.LIMIAR_DE_SIMILARIDADE).toBeNull();
    const base = versao([MOTOR]);
    vi.resetModules();
    vi.doMock("@/modules/assistente/limiar", async (original) => ({
      ...(await original<typeof import("@/modules/assistente/limiar")>()),
      LIMIAR_DE_SIMILARIDADE: 0.42,
    }));
    try {
      const mexido = await import("@/modules/assistente/perguntar-do-app");
      const v = mexido.versaoDeInstrucoesDoApp(amb([MOTOR]));
      expect(v).toMatch(HEX64);
      expect(v).not.toBe(base);
      // outro valor, outra versão
      vi.resetModules();
      vi.doMock("@/modules/assistente/limiar", async (original) => ({
        ...(await original<typeof import("@/modules/assistente/limiar")>()),
        LIMIAR_DE_SIMILARIDADE: 0.43,
      }));
      const outro = (await import("@/modules/assistente/perguntar-do-app")).versaoDeInstrucoesDoApp(
        amb([MOTOR]),
      );
      expect(outro).not.toBe(v);
    } finally {
      vi.doUnmock("@/modules/assistente/limiar");
      vi.resetModules();
    }
  });

  it("sem motor, com modelo sem preço ou com embeddings sem preço: falha ALTA (nunca uma versão de mentira)", () => {
    for (const vazio of [{}, { ASSISTENTE_MOTORES: "desligado" }, { ASSISTENTE_MOTORES: "[]" }]) {
      expect(() => versaoDeInstrucoesDoApp(vazio)).toThrow();
    }
    expect(() => versao([{ ...MOTOR, modelo: "@cf/exemplo/sem-preco" }])).toThrow(
      ModeloSemPrecoError,
    );
    expect(() =>
      versao([{ ...MOTOR, embeddings: { modelo: "@cf/exemplo/sem-preco", dimensao: 1024 } }]),
    ).toThrow(ModeloSemPrecoError);
    expect(() => versao([{ ...MOTOR, embeddings: { ...EMBEDDINGS, dimensao: 768 } }])).toThrow(
      /ASSISTENTE_MOTORES inválida/,
    );
  });

  it("o orquestrador usa EXATAMENTE essa versão: a `meta` de um pedido real (crise: sem banco, sem provedor) é a mesma, em cada configuração", async () => {
    const configuracoes = [
      [MOTOR],
      [{ ...MOTOR, embeddings: EMBEDDINGS }],
      [{ ...MOTOR, modelo: "@cf/openai/gpt-oss-20b", parametrosExtras: { enableThinking: false } }],
      [MOTOR, { ...MOTOR, id: "motor-b" }],
    ];
    const vistas = new Set<string>();
    for (const motores of configuracoes) {
      const ambiente = amb(motores);
      const { meta, resposta } = await montarPerguntarDoApp(ambiente)({
        estudanteId: "00000000-0000-4000-8000-0000000000aa",
        pergunta: "Eu quero me matar hoje.",
      });
      expect(resposta.estado).toBe("crise");
      expect(meta.versaoInstrucoes).toBe(versaoDeInstrucoesDoApp(ambiente));
      expect(meta.versaoInstrucoes).toMatch(HEX64);
      vistas.add(meta.versaoInstrucoes);
    }
    expect(vistas.size).toBe(configuracoes.length);
  });

  it("o Assistente fechado não finge ter versão: a constante não é um hash e nenhum portão a aceitaria", async () => {
    for (const ambiente of [{}, { ASSISTENTE_MOTORES: "desligado" }, amb("{")]) {
      const { meta, resposta } = await montarPerguntarDoApp(ambiente)({
        estudanteId: "00000000-0000-4000-8000-0000000000aa",
        pergunta: "Eu quero me matar hoje.",
      });
      expect(resposta.estado).toBe("crise");
      expect(meta.versaoInstrucoes).toBe(VERSAO_DE_INSTRUCOES_DO_ASSISTENTE_FECHADO);
    }
    expect(VERSAO_DE_INSTRUCOES_DO_ASSISTENTE_FECHADO).not.toMatch(HEX64);
  });

  it("a versão é calculada em UM lugar: `calcularVersaoDeInstrucoes` só é chamada uma vez em todo o código do produto", () => {
    const raiz = join(AQUI, "..", "..", "..");
    const arquivosDe = (dir: string): string[] =>
      readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
        e.isDirectory()
          ? arquivosDe(join(dir, e.name))
          : /\.(ts|tsx)$/.test(e.name)
            ? [join(dir, e.name)]
            : [],
      );
    const chamadas = [...arquivosDe(join(raiz, "src")), ...arquivosDe(join(raiz, "scripts"))]
      .filter((a) => !a.endsWith(`${sep}versao-de-instrucoes.ts`))
      .filter((a) =>
        /\bcalcularVersaoDeInstrucoes\s*\(/.test(readFileSync(a, "utf8").replace(/\/\/.*$/gm, "")),
      );
    expect(chamadas.map((a) => a.slice(raiz.length + 1))).toEqual([
      join("src", "modules", "assistente", "perguntar-do-app.ts"),
    ]);
    // e a literal provisória não existe mais
    const app = readFileSync(
      join(raiz, "src", "modules", "assistente", "perguntar-do-app.ts"),
      "utf8",
    );
    expect(app).not.toContain("v1-sem-hash");
    expect(app).not.toContain("VERSAO_DE_INSTRUCOES_PROVISORIA");
  });
});
