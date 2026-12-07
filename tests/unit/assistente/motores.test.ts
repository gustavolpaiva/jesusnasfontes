import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { ID_DE_PROVEDOR } from "@/modules/assistente/id-de-provedor";
import { lerMotores, MAXIMO_DE_MOTORES } from "@/modules/assistente/motores";
import { carregarEntradas } from "../../support/superficie/carregar";
import fase3 from "../../support/superficie/fase3";

const AQUI = dirname(fileURLToPath(import.meta.url));
const RAIZ = join(AQUI, "..", "..", "..");
const PASTA_DE_ENTRADAS = join(RAIZ, "tests", "support", "superficie");

const MOTOR = {
  id: "cloudflare",
  baseUrl: "https://api.cloudflare.com/client/v4/accounts/{CLOUDFLARE_ACCOUNT_ID}/ai/v1",
  modelo: "@cf/exemplo/modelo",
  nomeDaVariavelDaChave: "CLOUDFLARE_API_TOKEN",
  timeoutMs: 20_000,
};

const amb = (v?: string) => ({ ASSISTENTE_MOTORES: v });

describe("lerMotores", () => {
  it("ausente, vazio, só espaços e `desligado` dão lista vazia (o padrão é desligado)", () => {
    for (const v of [undefined, "", "   ", "desligado", " DESLIGADO ", "[]"]) {
      expect(lerMotores(amb(v)), String(v)).toEqual([]);
    }
    expect(lerMotores({})).toEqual([]);
  });

  it("lista JSON válida volta na mesma ordem", () => {
    const b = { ...MOTOR, id: "local-b", baseUrl: "https://exemplo.com/v1" };
    expect(lerMotores(amb(JSON.stringify([MOTOR, b])))).toEqual([MOTOR, b]);
    expect(lerMotores(amb(JSON.stringify([b, MOTOR]))).map((m) => m.id)).toEqual([
      "local-b",
      "cloudflare",
    ]);
  });

  it("id repetido e mais de 2 motores reprovam", () => {
    expect(() => lerMotores(amb(JSON.stringify([MOTOR, MOTOR])))).toThrow(
      /ASSISTENTE_MOTORES inválida/,
    );
    const tres = [MOTOR, { ...MOTOR, id: "b" }, { ...MOTOR, id: "c" }];
    expect(tres.length).toBeGreaterThan(MAXIMO_DE_MOTORES);
    expect(() => lerMotores(amb(JSON.stringify(tres)))).toThrow(/ASSISTENTE_MOTORES inválida/);
  });

  it("baseUrl que não é https reprova (inclusive loopback http, que é só de teste do adaptador)", () => {
    for (const baseUrl of [
      "http://api.cloudflare.com/v1",
      "http://127.0.0.1:8080/v1",
      "ftp://x.com/v1",
      "https://{CLOUDFLARE_ACCOUNT_ID}.evil.example/v1",
      `https://usuario:senha${"@"}api.cloudflare.com/v1`,
      "https://api.cloudflare.com/v1?token=1",
      "https://api.cloudflare.com/{minuscula}/v1",
      "nao-e-url",
    ]) {
      expect(() => lerMotores(amb(JSON.stringify([{ ...MOTOR, baseUrl }]))), baseUrl).toThrow(
        /baseUrl/,
      );
    }
  });

  it("marcador que aponta para a variável da chave ou para nome de segredo reprova", () => {
    for (const [baseUrl, nomeDaVariavelDaChave] of [
      ["https://api.cloudflare.com/{TOKEN}/v1", "TOKEN"],
      ["https://api.cloudflare.com/{CONTA_ID}/v1", "CONTA_ID"],
      ["https://api.cloudflare.com/{API_KEY_ID}/v1", "CLOUDFLARE_API_TOKEN"],
      ["https://api.cloudflare.com/{CONTA}/v1", "CLOUDFLARE_API_TOKEN"],
    ] as const) {
      expect(
        () => lerMotores(amb(JSON.stringify([{ ...MOTOR, baseUrl, nomeDaVariavelDaChave }]))),
        baseUrl,
      ).toThrow(/baseUrl/);
    }
  });

  it("campo extra, faltando ou fora da faixa reprova (strictObject)", () => {
    const ruins: unknown[] = [
      { ...MOTOR, chave: "segredo" },
      { ...MOTOR, timeoutMs: 999 },
      { ...MOTOR, timeoutMs: 60_001 },
      { ...MOTOR, timeoutMs: 1500.5 },
      { ...MOTOR, nomeDaVariavelDaChave: "minuscula" },
      { ...MOTOR, id: "Maiuscula" },
      { ...MOTOR, id: "motor_a" }, // sublinhado: o roteador, o livro e o banco recusam
      { ...MOTOR, id: "a".repeat(33) },
      { ...MOTOR, modelo: "" },
      { ...MOTOR, modelo: "com espaço" },
      (({ modelo: _m, ...resto }) => resto)(MOTOR),
    ];
    for (const m of ruins) {
      expect(() => lerMotores(amb(JSON.stringify([m])))).toThrow(/ASSISTENTE_MOTORES inválida/);
    }
  });

  it("JSON inválido ou que não é lista reprova sem ecoar o valor lido", () => {
    for (const v of ["{", "não é json", '{"id":"x"}', "42"]) {
      expect(() => lerMotores(amb(v))).toThrow(/ASSISTENTE_MOTORES inválida/);
    }
    const SEGREDO = "SENTINELA-COLADA-POR-ENGANO";
    try {
      lerMotores(amb(`[{"id":"x","chave":"${SEGREDO}"}]`));
      expect.unreachable();
    } catch (e) {
      expect(String((e as Error).message)).not.toContain(SEGREDO);
    }
    try {
      lerMotores(amb(`${SEGREDO} {`));
      expect.unreachable();
    } catch (e) {
      expect(String((e as Error).message)).not.toContain(SEGREDO);
    }
  });

  it("leitura preguiçosa: o módulo não lê process.env nem importa src/lib/env.ts", () => {
    const semComentario = (t: string) => t.replace(/\/\/.*$/gm, "");
    for (const arquivo of ["motores.ts", "porta.ts"]) {
      const fonte = semComentario(
        readFileSync(join(RAIZ, "src/modules/assistente", arquivo), "utf8"),
      );
      expect(fonte, arquivo).not.toMatch(/process\.env/);
      expect(fonte, arquivo).not.toMatch(/lib\/env/);
    }
    const adaptador = semComentario(
      readFileSync(join(RAIZ, "src/modules/assistente/adaptador-openai.ts"), "utf8"),
    );
    expect(adaptador).not.toMatch(/lib\/env/);
    // única leitura de process.env do adaptador: dentro de `gerar`, como padrão do ambiente injetável
    const corte = adaptador.indexOf("async gerar(");
    expect(adaptador.slice(corte)).toMatch(/process\.env/);
    expect(adaptador.slice(0, corte)).not.toMatch(/process\.env/);
  });

  it("só importa o Assistente, fora do módulo, quem tem entrada declarada na superfície (D-01, com a superfície do 04-02)", async () => {
    // A trava absoluta de D-01 foi escrita quando nada importava o módulo. Desde o 04-02 a superfície é declarada, por arquivo e com
    // razão, em tests/support/superficie (o `sem-superficie.test.ts` confere os dois sentidos). Aqui basta aceitar EXATAMENTE os
    // arquivos declarados: importador fora das entradas continua reprovando, e a mensagem diz onde declarar.
    const declarados = new Set(
      [...(await carregarEntradas(PASTA_DE_ENTRADAS)), ...fase3].map((e) => e.arquivo),
    );
    const achados: string[] = [];
    const visitar = (dir: string) => {
      for (const e of readdirSync(dir, { withFileTypes: true })) {
        const caminho = join(dir, e.name);
        if (e.isDirectory()) {
          if (caminho !== join(RAIZ, "src/modules/assistente")) visitar(caminho);
        } else if (
          /\.(ts|tsx|js|jsx|mjs)$/.test(e.name) &&
          /modules\/assistente/.test(readFileSync(caminho, "utf8"))
        ) {
          achados.push(relative(RAIZ, caminho).split(sep).join("/"));
        }
      }
    };
    visitar(join(RAIZ, "src"));
    const naoDeclarados = achados.filter((caminho) => !declarados.has(caminho));
    expect(
      naoDeclarados,
      "importador do Assistente sem entrada: declare o arquivo, com a razão, no tests/support/superficie/04-NN.ts do plano que o criou",
    ).toEqual([]);
    // controle positivo: a varredura enxergou os importadores declarados da tela (se ela vier a achar zero, o teste não prova nada)
    expect(achados.length).toBeGreaterThan(0);
  });
});

describe("o id do motor é o MESMO do roteador, do livro e do disjuntor (revisão cruzada da Fase 3)", () => {
  it("todo id que a configuração aceita é aceito pelo identificador compartilhado, e vice-versa nos limites", () => {
    for (const id of ["a", "cloudflare", "local-b", "a-1", "0", "a".repeat(32)]) {
      expect(() => lerMotores(amb(JSON.stringify([{ ...MOTOR, id }])))).not.toThrow();
      expect(ID_DE_PROVEDOR.test(id), id).toBe(true);
    }
    for (const id of ["motor_a", "Motor", "a b", "", "a.b"]) {
      expect(ID_DE_PROVEDOR.test(id), id).toBe(false);
      expect(() => lerMotores(amb(JSON.stringify([{ ...MOTOR, id }])))).toThrow();
    }
  });
});

describe("lerMotores com a opção de loopback http (só de teste, plano 04-12a, AD-08)", () => {
  const LOOPBACK = "http://127.0.0.1:41234/client/v4/accounts/{CLOUDFLARE_ACCOUNT_ID}/ai/v1";
  const com = (baseUrl: string) => amb(JSON.stringify([{ ...MOTOR, baseUrl }]));
  const aceitar = { aceitarLoopbackHttp: true };

  it("com a opção, aceita http em loopback com o marcador no caminho", () => {
    expect(lerMotores(com(LOOPBACK), aceitar)).toEqual([{ ...MOTOR, baseUrl: LOOPBACK }]);
    for (const host of ["localhost:8080", "[::1]:8080"]) {
      const url = `http://${host}/v1/{CLOUDFLARE_ACCOUNT_ID}`;
      expect(lerMotores(com(url), aceitar), url).toHaveLength(1);
    }
  });

  it("sem a opção (ou com a opção falsa), o mesmo loopback continua recusado", () => {
    expect(() => lerMotores(com(LOOPBACK))).toThrow(/baseUrl/);
    expect(() => lerMotores(com(LOOPBACK), {})).toThrow(/baseUrl/);
    expect(() => lerMotores(com(LOOPBACK), { aceitarLoopbackHttp: false })).toThrow(/baseUrl/);
  });

  it("com a opção, http FORA de loopback e o resto do esquema continuam recusados", () => {
    for (const baseUrl of [
      "http://api.cloudflare.com/v1",
      "http://10.0.0.5:8080/v1",
      "http://127.0.0.1.evil.example/v1",
      "http://127.0.0.1:8080/v1?token=1",
      `http://usuario:senha${"@"}127.0.0.1:8080/v1`,
      "http://{CLOUDFLARE_ACCOUNT_ID}.127.0.0.1/v1",
      "http://127.0.0.1:8080/{TOKEN}/v1",
      "ftp://127.0.0.1/v1",
    ]) {
      expect(() => lerMotores(com(baseUrl), aceitar), baseUrl).toThrow(/baseUrl/);
    }
    // https segue valendo com a opção ligada
    expect(lerMotores(amb(JSON.stringify([MOTOR])), aceitar)).toEqual([MOTOR]);
  });

  it("a recusa lista só o caminho do campo, nunca o valor lido", () => {
    const SEGREDO = "SENTINELA-NA-URL";
    try {
      lerMotores(com(`http://10.0.0.5:8080/${SEGREDO}`), aceitar);
      expect.unreachable();
    } catch (e) {
      const m = String((e as Error).message);
      expect(m).toMatch(/baseUrl/);
      expect(m).not.toContain(SEGREDO);
    }
  });
});

describe("lerMotores: parâmetros extras de lista fechada e campo do teto (plano 04-14, T-04-33)", () => {
  const com = (extra: Record<string, unknown>) => amb(JSON.stringify([{ ...MOTOR, ...extra }]));

  it("sem os campos novos nada muda (a leitura devolve o motor exatamente como veio)", () => {
    expect(lerMotores(amb(JSON.stringify([MOTOR])))).toEqual([MOTOR]);
    expect(lerMotores(amb(JSON.stringify([MOTOR])))[0]).not.toHaveProperty("parametrosExtras");
    expect(lerMotores(amb(JSON.stringify([MOTOR])))[0]).not.toHaveProperty("campoDeMaxTokens");
  });

  it("aceita os dois booleanos e a união fechada do nome do teto", () => {
    const completo = {
      parametrosExtras: { enableThinking: false, rejectIfBusy: true },
      campoDeMaxTokens: "max_completion_tokens",
    };
    expect(lerMotores(com(completo))).toEqual([{ ...MOTOR, ...completo }]);
    expect(lerMotores(com({ parametrosExtras: {} }))).toEqual([{ ...MOTOR, parametrosExtras: {} }]);
    expect(lerMotores(com({ parametrosExtras: { enableThinking: true } }))).toHaveLength(1);
    expect(lerMotores(com({ campoDeMaxTokens: "max_tokens" }))).toHaveLength(1);
  });

  it("chave desconhecida em parametrosExtras reprova (esquema estrito, nada de campo arbitrário ao provedor)", () => {
    for (const extras of [
      { enableThinking: false, tools: [] },
      { response_format: { type: "json_object" } },
      { chat_template_kwargs: { enable_thinking: false } },
      { options: { rejectIfBusy: true } },
      { model: "outro" },
      { enable_thinking: false },
    ]) {
      expect(() => lerMotores(com({ parametrosExtras: extras })), JSON.stringify(extras)).toThrow(
        /parametrosExtras/,
      );
    }
  });

  it("só booleanos: texto, número, nulo, lista e objeto reprovam", () => {
    for (const valor of ["sim", "false", 0, 1, null, [], {}]) {
      expect(() => lerMotores(com({ parametrosExtras: { enableThinking: valor } }))).toThrow(
        /parametrosExtras/,
      );
      expect(() => lerMotores(com({ parametrosExtras: { rejectIfBusy: valor } }))).toThrow(
        /parametrosExtras/,
      );
    }
    for (const forma of ["texto", 1, null, true, [true]]) {
      expect(() => lerMotores(com({ parametrosExtras: forma }))).toThrow(/parametrosExtras/);
    }
  });

  it("campoDeMaxTokens fora da união reprova (inclusive nome de outro campo do corpo)", () => {
    for (const campo of ["seed", "temperature", "max_output_tokens", "", "MAX_TOKENS", 5, null]) {
      expect(() => lerMotores(com({ campoDeMaxTokens: campo })), String(campo)).toThrow(
        /campoDeMaxTokens/,
      );
    }
  });

  it("a recusa lista só o caminho do campo, nunca o valor lido", () => {
    const SEGREDO = "SENTINELA-EM-PARAMETRO";
    for (const extra of [
      { parametrosExtras: { [SEGREDO]: true } },
      { parametrosExtras: { enableThinking: SEGREDO } },
      { campoDeMaxTokens: SEGREDO },
    ]) {
      try {
        lerMotores(com(extra));
        expect.unreachable();
      } catch (e) {
        const m = String((e as Error).message);
        expect(m).toMatch(/ASSISTENTE_MOTORES inválida/);
        expect(m).not.toContain(SEGREDO);
      }
    }
  });
});

describe("lerMotores: embeddings do mesmo motor (plano 04-26a, ASST-04, D-37)", () => {
  const EMBEDDINGS = { modelo: "@cf/baai/bge-m3", dimensao: 1024 };
  const com = (extra: Record<string, unknown>) => amb(JSON.stringify([{ ...MOTOR, ...extra }]));

  it("aceita `embeddings: { modelo, dimensao: 1024 }` e devolve o objeto como veio", () => {
    expect(lerMotores(com({ embeddings: EMBEDDINGS }))).toEqual([
      { ...MOTOR, embeddings: EMBEDDINGS },
    ]);
  });

  it("sem o campo o motor não tem embeddings: a leitura NÃO inventa a chave", () => {
    expect(lerMotores(amb(JSON.stringify([MOTOR])))[0]).not.toHaveProperty("embeddings");
  });

  it("a dimensão é SÓ 1.024: outra dimensão, texto, ausente ou nula reprovam (falha alta, nunca degradação muda)", () => {
    for (const dimensao of [768, 1023, 1025, 4096, 0, -1, 1024.5, "1024", null, undefined, true]) {
      expect(
        () => lerMotores(com({ embeddings: { modelo: EMBEDDINGS.modelo, dimensao } })),
        String(dimensao),
      ).toThrow(/embeddings\.dimensao/);
    }
  });

  it("o modelo segue o formato do modelo de chat: ASCII visível sem espaço, 1 a 200", () => {
    for (const modelo of ["", "com espaço", "acentuação-é", "x".repeat(201), 5, null, undefined]) {
      expect(
        () => lerMotores(com({ embeddings: { modelo, dimensao: 1024 } })),
        String(modelo),
      ).toThrow(/embeddings\.modelo/);
    }
    expect(
      lerMotores(com({ embeddings: { modelo: "x".repeat(200), dimensao: 1024 } })),
    ).toHaveLength(1);
  });

  it("campo extra dentro de `embeddings` reprova (esquema estrito: nem baseUrl, nem chave, nem outro nome)", () => {
    for (const extra of [
      { baseUrl: "https://api.cloudflare.com/client/v4/ai/v1" },
      { nomeDaVariavelDaChave: "CLOUDFLARE_API_TOKEN" },
      { timeoutMs: 5_000 },
      { truncate_inputs: true },
      { id: "outro" },
    ]) {
      expect(
        () => lerMotores(com({ embeddings: { ...EMBEDDINGS, ...extra } })),
        JSON.stringify(extra),
      ).toThrow(/embeddings/);
    }
  });

  it("`embeddings` que não é objeto (texto, número, nulo, lista, vazio) reprova", () => {
    for (const forma of ["@cf/baai/bge-m3", 1024, null, true, [EMBEDDINGS], {}]) {
      expect(() => lerMotores(com({ embeddings: forma })), JSON.stringify(forma)).toThrow(
        /embeddings/,
      );
    }
  });

  it("a recusa lista só o caminho, nunca o valor lido", () => {
    const SEGREDO = "SENTINELA-EM-EMBEDDINGS";
    for (const embeddings of [
      { modelo: SEGREDO, dimensao: 1024, [SEGREDO]: 1 },
      { modelo: "@cf/baai/bge-m3", dimensao: SEGREDO },
      { [SEGREDO]: true },
    ]) {
      try {
        lerMotores(com({ embeddings }));
        expect.unreachable();
      } catch (e) {
        const m = String((e as Error).message);
        expect(m).toMatch(/ASSISTENTE_MOTORES inválida/);
        expect(m).not.toContain(SEGREDO);
      }
    }
  });
});
