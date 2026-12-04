import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { envCron } from "@/lib/env";
import {
  type ContagensDoLivro,
  cabecalhoConfere,
  executarPurga,
  fabricarRotaDePurga,
  type PortaDaPurga,
  type ResultadoDaPurga,
  TAMANHO_MINIMO_DO_SEGREDO,
} from "@/modules/assistente/purga";

// A rota de cron da retenção e a purga (plano 04-21b; ASST-14, PRIV-03; T-04-55, T-04-58).
//
// A rota é a única porta da purga e qualquer um na internet pode tentar a URL: ela só abre com `Authorization: Bearer <CRON_SECRET>`,
// comparado em tempo constante, e FECHA (503) sem segredo configurado. Os quatro casos (sem cabeçalho, outro esquema, segredo errado,
// segredo certo) e os de segredo ausente, vazio, fraco ou ilegível são provados abaixo, com a purga trocada por dublê: em nenhum caso
// de recusa o dublê pode ser chamado. O corpo e o registro nunca levam texto de pergunta nem o segredo (canários).

const AQUI = dirname(fileURLToPath(import.meta.url));
const RAIZ = join(AQUI, "..", "..", "..");

const SEGREDO = "segredo-de-teste-do-cron-0123456789"; // só de teste: o valor real nunca está em arquivo
const CANARIO = "CANARIO-PERGUNTA-21B";

const LIVRO: ContagensDoLivro = {
  usoEstudanteDia: 3,
  recusa: 2,
  janelaMinuto: 1,
  janelaDia: 0,
  janelaMes: 4,
};
const OK: ResultadoDaPurga = { historico: 7, livro: LIVRO };

function requisicao(cabecalhos: Record<string, string> = {}, metodo = "GET"): Request {
  return new Request("http://localhost/api/cron/purga-assistente", {
    method: metodo,
    headers: cabecalhos,
  });
}
const comSegredo = (valor = SEGREDO) => ({ authorization: `Bearer ${valor}` });

function montar(opcoes: {
  segredo?: string | undefined | (() => string | undefined);
  executar?: () => Promise<ResultadoDaPurga>;
}) {
  const executar = vi.fn(opcoes.executar ?? (async () => OK));
  const registrar = vi.fn();
  const { segredo } = opcoes;
  const lerSegredo: () => string | undefined =
    typeof segredo === "function" ? segredo : () => segredo;
  const GET = fabricarRotaDePurga({ lerSegredo, executar, registrar });
  return { GET, executar, registrar };
}

describe("a rota de purga: autenticação por segredo", () => {
  it("sem cabeçalho: 401, sem corpo, e a purga NÃO roda", async () => {
    const { GET, executar } = montar({ segredo: SEGREDO });
    const r = await GET(requisicao());
    expect(r.status).toBe(401);
    expect(await r.text()).toBe("");
    expect(executar).not.toHaveBeenCalled();
  });

  it.each([
    ["outro esquema (Basic)", { authorization: `Basic ${SEGREDO}` }],
    ["esquema em minúsculas", { authorization: `bearer ${SEGREDO}` }],
    ["só o segredo, sem esquema", { authorization: SEGREDO }],
    ["segredo errado", comSegredo("outro-segredo-0123456789abcdef")],
    ["segredo com um caractere a mais", comSegredo(`${SEGREDO}x`)],
    ["segredo com um caractere a menos", comSegredo(SEGREDO.slice(0, -1))],
    ["Bearer vazio", { authorization: "Bearer " }],
    ["cabeçalho vazio", { authorization: "" }],
    ["segredo só em outro cabeçalho", { "x-cron-secret": SEGREDO }],
  ])("%s: 401, sem corpo informativo, e a purga NÃO roda", async (_nome, cabecalhos) => {
    const { GET, executar } = montar({ segredo: SEGREDO });
    const r = await GET(requisicao(cabecalhos));
    expect(r.status).toBe(401);
    expect(await r.text()).toBe("");
    expect(r.headers.get("cache-control")).toBe("no-store");
    expect(executar).not.toHaveBeenCalled();
  });

  it("segredo certo: 200 e o corpo traz só contagens (controle positivo dos casos acima)", async () => {
    const { GET, executar } = montar({ segredo: SEGREDO });
    const r = await GET(requisicao(comSegredo()));
    expect(r.status).toBe(200);
    expect(r.headers.get("cache-control")).toBe("no-store");
    expect(await r.json()).toEqual({
      historico: 7,
      livro: { usoEstudanteDia: 3, recusa: 2, janelaMinuto: 1, janelaDia: 0, janelaMes: 4 },
    });
    expect(executar).toHaveBeenCalledTimes(1);
  });

  it("o segredo certo com outro tamanho não derruba a comparação (resumos de mesmo tamanho)", () => {
    expect(() => cabecalhoConfere("x", SEGREDO)).not.toThrow();
    expect(() => cabecalhoConfere("x".repeat(100_000), SEGREDO)).not.toThrow();
    expect(cabecalhoConfere("x", SEGREDO)).toBe(false);
    expect(cabecalhoConfere(null, SEGREDO)).toBe(false);
    expect(cabecalhoConfere(`Bearer ${SEGREDO}`, SEGREDO)).toBe(true);
  });
});

describe("a rota de purga: FALHA FECHADA sem segredo configurado", () => {
  const cabecalhosQualquer = [
    ["nenhum cabeçalho", {}],
    ["cabeçalho qualquer", { authorization: "Bearer qualquer-coisa-com-mais-de-16" }],
    ["Bearer vazio (o que um segredo vazio aceitaria)", { authorization: "Bearer " }],
    ["Bearer undefined", { authorization: "Bearer undefined" }],
    ["Bearer null", { authorization: "Bearer null" }],
    ["o próprio segredo curto", { authorization: "Bearer curto" }],
  ] as const;

  const semSegredo: [string, string | undefined | (() => string | undefined)][] = [
    ["ausente", undefined],
    ["vazio", ""],
    ["curto demais", "curto"],
    [`com ${TAMANHO_MINIMO_DO_SEGREDO - 1} caracteres`, "x".repeat(TAMANHO_MINIMO_DO_SEGREDO - 1)],
    [
      "ilegível (a leitura lança)",
      () => {
        throw new Error(`falha com ${CANARIO}`);
      },
    ],
  ];

  for (const [nomeDoSegredo, segredo] of semSegredo) {
    for (const [nomeDoCabecalho, cabecalhos] of cabecalhosQualquer) {
      it(`segredo ${nomeDoSegredo} + ${nomeDoCabecalho}: 503, sem corpo, e a purga NÃO roda`, async () => {
        const { GET, executar } = montar({ segredo });
        const r = await GET(requisicao(cabecalhos));
        expect(r.status).toBe(503);
        expect(await r.text()).toBe("");
        expect(executar).not.toHaveBeenCalled();
      });
    }
  }

  it("o mínimo é 16 caracteres (literal, para o teste não acompanhar a constante), com a borda nos dois lados", async () => {
    expect(TAMANHO_MINIMO_DO_SEGREDO).toBe(16);
    const quinze = "q".repeat(15);
    const dezesseis = "q".repeat(16);
    const a = montar({ segredo: quinze });
    expect((await a.GET(requisicao(comSegredo(quinze)))).status).toBe(503);
    const b = montar({ segredo: dezesseis });
    expect((await b.GET(requisicao(comSegredo(dezesseis)))).status).toBe(200);
  });

  it("segredo com exatamente o tamanho mínimo abre (a borda)", async () => {
    const minimo = "m".repeat(TAMANHO_MINIMO_DO_SEGREDO);
    const { GET, executar } = montar({ segredo: minimo });
    expect((await GET(requisicao(comSegredo(minimo)))).status).toBe(200);
    expect(executar).toHaveBeenCalledTimes(1);
  });

  it("quando a leitura do segredo lança, só contexto e classe vão ao registro", async () => {
    const { GET, registrar } = montar({
      segredo: () => {
        throw Object.assign(new Error(`falha com ${CANARIO}`), { code: CANARIO });
      },
    });
    await GET(requisicao());
    expect(registrar).toHaveBeenCalledTimes(1);
    expect(registrar.mock.calls[0]?.[0]).toBe("cron-purga-assistente-segredo");
  });
});

describe("a rota de purga: falha da purga não vaza nada", () => {
  let saidas: string[];
  beforeEach(() => {
    saidas = [];
    for (const canal of ["log", "error", "warn", "info"] as const)
      vi.spyOn(console, canal).mockImplementation((...args: unknown[]) => {
        saidas.push(args.map(String).join(" "));
      });
  });
  afterEach(() => vi.restoreAllMocks());

  it("a purga lança: 500, corpo sem canário nem segredo, registro só com contexto fixo", async () => {
    const { GET, registrar } = montar({
      segredo: SEGREDO,
      executar: async () => {
        throw Object.assign(new Error(`erro com ${CANARIO} e ${SEGREDO}`), {
          code: CANARIO,
          cause: new Error(CANARIO),
        });
      },
    });
    const r = await GET(requisicao(comSegredo()));
    expect(r.status).toBe(500);
    const corpo = await r.text();
    expect(corpo).not.toContain(CANARIO);
    expect(corpo).not.toContain(SEGREDO);
    expect(JSON.parse(corpo)).toEqual({ historico: null, livro: null });
    expect(registrar.mock.calls.map((c) => c[0])).toEqual(["cron-purga-assistente"]);
  });

  it("uma parte falhou: 500, a outra parte vem em contagem e nenhuma resposta cita o erro", async () => {
    const { GET } = montar({
      segredo: SEGREDO,
      executar: async () => ({ historico: null, livro: LIVRO }),
    });
    const r = await GET(requisicao(comSegredo()));
    expect(r.status).toBe(500);
    expect(await r.json()).toEqual({ historico: null, livro: LIVRO });
  });

  it("registro REAL (registrarErro): a saída do console não leva canário, texto de erro nem segredo", async () => {
    const GET = fabricarRotaDePurga({
      lerSegredo: () => SEGREDO,
      executar: async () => {
        throw Object.assign(new Error(`erro com ${CANARIO} e ${SEGREDO}`), { code: "XX000" });
      },
    });
    const r = await GET(requisicao(comSegredo()));
    expect(r.status).toBe(500);
    const tudo = saidas.join("\n");
    expect(tudo).toContain("cron-purga-assistente");
    expect(tudo).not.toContain(CANARIO);
    expect(tudo).not.toContain(SEGREDO);
  });

  it("o registro que lança não muda a resposta (fechada continua fechada)", async () => {
    const GET = fabricarRotaDePurga({
      lerSegredo: () => {
        throw new Error("x");
      },
      executar: async () => OK,
      registrar: () => {
        throw new Error("o registro caiu");
      },
    });
    expect((await GET(requisicao(comSegredo()))).status).toBe(503);
  });
});

describe("executarPurga", () => {
  const registrarFalso = () => vi.fn();

  it("chama as duas retenções e devolve só contagens", async () => {
    const porta: PortaDaPurga = {
      apagarPerguntasVencidas: vi.fn(async () => 5),
      apagarLivroVencido: vi.fn(async () => LIVRO),
    };
    expect(await executarPurga(porta, registrarFalso())).toEqual({ historico: 5, livro: LIVRO });
    expect(porta.apagarPerguntasVencidas).toHaveBeenCalledTimes(1);
    expect(porta.apagarLivroVencido).toHaveBeenCalledTimes(1);
  });

  it("a falha do histórico não impede o livro (nem o contrário), e cada uma vai ao registro com contexto fixo", async () => {
    const registrar = registrarFalso();
    const erro = Object.assign(new Error(CANARIO), { code: "XX000" });
    const a = await executarPurga(
      {
        apagarPerguntasVencidas: async () => Promise.reject(erro),
        apagarLivroVencido: async () => LIVRO,
      },
      registrar,
    );
    expect(a).toEqual({ historico: null, livro: LIVRO });
    const b = await executarPurga(
      {
        apagarPerguntasVencidas: async () => 9,
        apagarLivroVencido: async () => Promise.reject(erro),
      },
      registrar,
    );
    expect(b).toEqual({ historico: 9, livro: null });
    expect(registrar.mock.calls.map((c) => c[0])).toEqual([
      "purga-assistente-historico",
      "purga-assistente-livro",
    ]);
  });

  it("as duas falham: tudo nulo, sem lançar", async () => {
    const r = await executarPurga(
      {
        apagarPerguntasVencidas: async () => Promise.reject(new Error("a")),
        apagarLivroVencido: async () => Promise.reject(new Error("b")),
      },
      registrarFalso(),
    );
    expect(r).toEqual({ historico: null, livro: null });
  });
});

describe("a rota real (route.ts) e o ambiente", () => {
  const original = process.env.CRON_SECRET;
  afterEach(() => {
    if (original === undefined) delete process.env.CRON_SECRET;
    else process.env.CRON_SECRET = original;
    vi.resetModules();
  });

  it("exporta só o GET e a configuração: os outros métodos são 405 do próprio Next", async () => {
    const modulo = await import("@/app/api/cron/purga-assistente/route");
    expect(Object.keys(modulo).sort()).toEqual(["GET", "dynamic", "runtime"]);
    expect(modulo.dynamic).toBe("force-dynamic");
    expect(modulo.runtime).toBe("nodejs");
  });

  it("CRON_SECRET ausente no ambiente: a rota real responde 503, mesmo com cabeçalho", async () => {
    delete process.env.CRON_SECRET;
    const { GET } = await import("@/app/api/cron/purga-assistente/route");
    const r = await GET(requisicao({ authorization: "Bearer qualquer-coisa-com-mais-de-16" }));
    expect(r.status).toBe(503);
  });

  it("CRON_SECRET vazio no ambiente: 503", async () => {
    process.env.CRON_SECRET = "";
    const { GET } = await import("@/app/api/cron/purga-assistente/route");
    expect((await GET(requisicao({ authorization: "Bearer " }))).status).toBe(503);
  });

  it("CRON_SECRET configurado e cabeçalho errado: a rota real responde 401 (sem tocar o banco)", async () => {
    process.env.CRON_SECRET = SEGREDO;
    const { GET } = await import("@/app/api/cron/purga-assistente/route");
    expect((await GET(requisicao(comSegredo("errado-errado-errado-errado")))).status).toBe(401);
    expect((await GET(requisicao())).status).toBe(401);
  });

  it("envCron: opcional (o build não a exige), vazio vale ausente, e o valor volta como está", () => {
    expect(envCron({})).toEqual({});
    expect(envCron({ CRON_SECRET: "" })).toEqual({});
    expect(envCron({ CRON_SECRET: SEGREDO })).toEqual({ CRON_SECRET: SEGREDO });
  });
});

describe("vercel.json e a forma do arquivo", () => {
  const vercel = JSON.parse(readFileSync(join(RAIZ, "vercel.json"), "utf8")) as {
    crons?: { path: string; schedule: string }[];
  };

  it("tem UM cron, diário (limite do plano Hobby), apontando para uma rota que existe", () => {
    expect(vercel.crons).toHaveLength(1);
    const [cron] = vercel.crons ?? [];
    expect(cron?.path).toBe("/api/cron/purga-assistente");
    const campos = (cron?.schedule ?? "").split(" ");
    expect(campos).toHaveLength(5);
    // minuto e hora fixos, o resto em curinga: uma vez por dia
    expect(campos[0]).toMatch(/^\d+$/);
    expect(campos[1]).toMatch(/^\d+$/);
    expect(campos.slice(2)).toEqual(["*", "*", "*"]);
    expect(Number(campos[1])).toBe(7); // 07:00 UTC = 04:00 em Brasília
    expect(existsSync(join(RAIZ, "src", "app", cron?.path ?? "", "route.ts"))).toBe(true);
  });

  it("o arquivo da purga não escreve em console, não lê o texto de um erro, a pergunta nem faz requisição de rede", () => {
    const fonte = readFileSync(join(RAIZ, "src", "modules", "assistente", "purga.ts"), "utf8");
    expect(fonte).not.toMatch(/console\./);
    expect(fonte).not.toMatch(/\.message\b/);
    expect(fonte).not.toMatch(/\bfetch\b|API_KEY|process\.env/);
    // a comparação do segredo é a de tempo constante, nunca `===` sobre o cabeçalho
    expect(fonte).toMatch(/timingSafeEqual\(/);
    expect(fonte).not.toMatch(/cabecalho\s*[!=]==?\s*`/);
    const rota = readFileSync(
      join(RAIZ, "src", "app", "api", "cron", "purga-assistente", "route.ts"),
      "utf8",
    );
    expect(rota).not.toMatch(
      /console\.|\.message\b|process\.env|searchParams|\.json\(\)|\.text\(\)|formData/,
    );
  });
});
