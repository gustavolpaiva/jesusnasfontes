// Composição real dos motores do Assistente por configuração (plano 04-12a, ASST-01, D-24, D-37, AD-08).
// Nenhuma chamada a provedor real (G10): o único destino de rede é o servidor fictício em 127.0.0.1 (plano 04-01), e as chaves
// destes testes são sentinelas fictícias. O token real nunca entra no ambiente que estes testes montam.

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { montarPortasDoApp } from "@/modules/assistente/motores-do-app";
import { ModeloSemPrecoError } from "@/modules/assistente/neurons";
import {
  type CloudflareFicticia,
  iniciarCloudflareFicticia,
} from "../../support/cloudflare-ficticia";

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
