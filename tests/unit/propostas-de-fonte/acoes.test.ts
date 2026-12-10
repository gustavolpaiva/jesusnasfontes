import { readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { CAMPO_DA_ARMADILHA, CAMPO_DA_FICHA, conferirHumano, emitirFicha } from "@/lib/humano";
import { vazou } from "../../support/vazamento-do-texto";

// Plano 05-10 (PROP-01, PROP-02; T-05-29 a T-05-31): a Server Action de envio da Proposta. A guarda vem antes de tudo, o dono é o da
// sessão, o retorno é um dos cinco resultados fechados e o texto recebido nunca vai a log, retorno nem URL.

const ESTUDANTE = "7d4f2c1e-3a5b-4c8d-9e0f-1a2b3c4d5e6f";
const OUTRO = "3f2b8c1e-6a4d-4e7b-9c1d-2a5f8e0b7c13";
const MARCADOR = "CANARIO-TEXTO-PESSOAL-8f3a91";

// A verificação de humano roda de verdade (HMAC com um segredo de teste): o envio válido leva a ficha emitida há 10 s e a armadilha vazia.
vi.stubEnv(
  "BETTER_AUTH_SECRET",
  "segredo-de-teste-com-mais-de-trinta-e-dois-caracteres-0123456789",
);

const exigirSessao = vi.hoisted(() => vi.fn());
const enviarProposta = vi.hoisted(() => vi.fn());
const revalidatePath = vi.hoisted(() => vi.fn());
const registrarErro = vi.hoisted(() => vi.fn());

vi.mock("@/modules/identidade/sessao", () => ({ exigirSessao }));
vi.mock("@/modules/propostas-de-fonte/enviar", () => ({ enviarProposta }));
vi.mock("next/cache", () => ({ revalidatePath }));
vi.mock("@/lib/registro", () => ({ registrarErro }));

const { enviarPropostaAction } = await import("@/modules/propostas-de-fonte/acoes");

const caminho = join(process.cwd(), "src", "modules", "propostas-de-fonte", "acoes.ts");
const fonte = readFileSync(caminho, "utf8");
const arquivo = ts.createSourceFile("a.ts", fonte, ts.ScriptTarget.Latest, true);

const redirecionamento = Object.assign(new Error("NEXT_REDIRECT"), {
  digest: "NEXT_REDIRECT;replace;/entrar?motivo=sessao;307;",
});

const corpo = { autor: "Autora", titulo: "Obra", motivo: MARCADOR };

/** O corpo como o navegador o manda: os textos mais a armadilha vazia e a ficha de tempo do formulário `escopo`. */
const comHumano = (c: Record<string, unknown>, escopo = "proposta", idadeMs = 10_000) => ({
  ...c,
  [CAMPO_DA_ARMADILHA]: "",
  [CAMPO_DA_FICHA]: emitirFicha(escopo, { agora: Date.now() - idadeMs }),
});

beforeEach(() => {
  vi.clearAllMocks();
  exigirSessao.mockResolvedValue({ usuario: { id: ESTUDANTE } });
  enviarProposta.mockResolvedValue({ ok: true, id: "p1" });
});

describe("guarda e dono", () => {
  it("sem sessão o redirecionamento sobe e enviarProposta nunca é chamada", async () => {
    exigirSessao.mockRejectedValue(redirecionamento);
    await expect(enviarPropostaAction(comHumano(corpo))).rejects.toBe(redirecionamento);
    expect(enviarProposta).not.toHaveBeenCalled();
    expect(registrarErro).not.toHaveBeenCalled();
  });

  it("a guarda vem antes de qualquer outra chamada (ordem)", async () => {
    const ordem: string[] = [];
    exigirSessao.mockImplementation(async () => {
      ordem.push("guarda");
      return { usuario: { id: ESTUDANTE } };
    });
    enviarProposta.mockImplementation(async () => {
      ordem.push("enviar");
      return { ok: true, id: "p1" };
    });
    await enviarPropostaAction(comHumano(corpo));
    expect(ordem).toEqual(["guarda", "enviar"]);
  });

  it("o dono é o da sessão; o corpo é repassado como veio", async () => {
    await enviarPropostaAction(comHumano(corpo));
    expect(enviarProposta).toHaveBeenCalledTimes(1);
    expect(enviarProposta).toHaveBeenCalledWith(ESTUDANTE, corpo);
  });

  it("estudanteId no corpo não muda o dono: o dono segue sendo o da sessão", async () => {
    const forjado = { ...corpo, estudanteId: OUTRO };
    await enviarPropostaAction(comHumano(forjado));
    expect(enviarProposta.mock.calls[0]?.[0]).toBe(ESTUDANTE);
    expect(enviarProposta.mock.calls[0]?.[0]).not.toBe(OUTRO);
  });
});

describe("verificação de humano (armadilha e ficha de tempo)", () => {
  it("controle positivo: o envio com a armadilha vazia e a ficha válida chega a enviarProposta, SEM os dois campos no corpo", async () => {
    await expect(enviarPropostaAction(comHumano(corpo))).resolves.toEqual({ ok: true, id: "p1" });
    expect(enviarProposta).toHaveBeenCalledWith(ESTUDANTE, corpo);
  });

  const recusas: ReadonlyArray<[string, unknown]> = [
    ["armadilha preenchida", { ...comHumano(corpo), [CAMPO_DA_ARMADILHA]: "http://spam.example" }],
    ["sem a ficha", { ...corpo, [CAMPO_DA_ARMADILHA]: "" }],
    [
      "ficha forjada",
      { ...comHumano(corpo), [CAMPO_DA_FICHA]: `${Date.now() - 60_000}.${"0".repeat(64)}` },
    ],
    ["ficha de outro formulário", comHumano(corpo, "retorno")],
    ["ficha nova demais (1 s)", comHumano(corpo, "proposta", 1_000)],
    ["ficha vencida (3 h)", comHumano(corpo, "proposta", 3 * 60 * 60 * 1000)],
    ["corpo que não é objeto", "texto"],
    ["corpo nulo", null],
    ["corpo lista", [comHumano(corpo)]],
  ];
  it.each(recusas)("%s: recusa genérica, nada é enviado nem revalidado", async (_nome, entrada) => {
    const r = await enviarPropostaAction(entrada);
    expect(r).toEqual({
      ok: false,
      motivo: "humano",
      fichaNova: expect.stringMatching(/^\d{10,15}\.[0-9a-f]{64}$/),
    });
    // A ficha nova vale no reenvio (depois do mínimo) e só neste formulário: tira a pessoa do laço da ficha vencida.
    const ficha = (r as { fichaNova?: string }).fichaNova;
    const depois = { agora: Date.now() + 5_000 };
    expect(conferirHumano({ armadilha: "", ficha }, "proposta", depois).ok).toBe(true);
    expect(conferirHumano({ armadilha: "", ficha }, "retorno", depois).ok).toBe(false);
    expect(enviarProposta).not.toHaveBeenCalled();
    expect(revalidatePath).not.toHaveBeenCalled();
    expect(registrarErro).not.toHaveBeenCalled();
  });

  it("a guarda de sessão continua antes da verificação de humano", async () => {
    exigirSessao.mockRejectedValue(redirecionamento);
    await expect(enviarPropostaAction({ ...corpo })).rejects.toBe(redirecionamento);
  });
});

describe("resultados fechados e revalidação", () => {
  const outros = [
    { ok: false, motivo: "invalida", campo: "titulo", problema: "vazio" },
    { ok: false, motivo: "limite" },
    { ok: false, motivo: "limite-do-dia" },
    { ok: false, motivo: "duplicada" },
    { ok: false, motivo: "falha" },
  ];

  it("ok volta como veio e revalida /acervo/propostas uma vez", async () => {
    await expect(enviarPropostaAction(comHumano(corpo))).resolves.toEqual({ ok: true, id: "p1" });
    expect(revalidatePath).toHaveBeenCalledTimes(1);
    expect(revalidatePath).toHaveBeenCalledWith("/acervo/propostas");
  });

  for (const r of outros) {
    it(`${r.motivo} volta como veio e não revalida`, async () => {
      enviarProposta.mockResolvedValue(r);
      await expect(enviarPropostaAction(comHumano(corpo))).resolves.toEqual(r);
      expect(revalidatePath).not.toHaveBeenCalled();
    });
  }
});

describe("falha inesperada", () => {
  it("vira falha; registrarErro só com contexto fixo e o erro; marcador fora do retorno e do console", async () => {
    const consoles = [
      vi.spyOn(console, "log").mockImplementation(() => {}),
      vi.spyOn(console, "error").mockImplementation(() => {}),
      vi.spyOn(console, "warn").mockImplementation(() => {}),
    ];
    const erro = new Error("boom");
    enviarProposta.mockRejectedValue(erro);
    const r = await enviarPropostaAction(comHumano({ ...corpo }));
    expect(r).toEqual({ ok: false, motivo: "falha" });
    expect(vazou(JSON.stringify(r), MARCADOR)).toBe(false);
    expect(registrarErro).toHaveBeenCalledTimes(1);
    expect(registrarErro).toHaveBeenCalledWith("proposta-acao-enviar", erro);
    expect(vazou(JSON.stringify(registrarErro.mock.calls), MARCADOR)).toBe(false);
    for (const c of consoles) {
      expect(vazou(JSON.stringify(c.mock.calls), MARCADOR)).toBe(false);
      c.mockRestore();
    }
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it("o redirecionamento do Next vindo de dentro passa (não vira falha)", async () => {
    enviarProposta.mockRejectedValue(redirecionamento);
    await expect(enviarPropostaAction(comHumano(corpo))).rejects.toBe(redirecionamento);
    expect(registrarErro).not.toHaveBeenCalled();
  });
});

describe("a validação de verdade (sem trocar enviarProposta): corpo inválido nunca grava", () => {
  it("controle: o módulo real recusa estudanteId, File, número, lista e corpo não-objeto", async () => {
    const real = await vi.importActual<typeof import("@/modules/propostas-de-fonte/enviar")>(
      "@/modules/propostas-de-fonte/enviar",
    );
    const porta = vi.fn();
    const casos: unknown[] = [
      { ...corpo, estudanteId: OUTRO },
      { ...corpo, estudante_id: OUTRO },
      null,
      "texto",
      [corpo],
      { ...corpo, titulo: new File(["x"], "a.txt") },
      { ...corpo, titulo: 42 },
      { ...corpo, titulo: ["a"] },
    ];
    for (const c of casos) {
      const r = await real.enviarProposta(ESTUDANTE, c, { porta: porta as never });
      expect(r).toMatchObject({ ok: false, motivo: "invalida" });
    }
    expect(porta).not.toHaveBeenCalled();
    const forma = await real.enviarProposta(
      ESTUDANTE,
      { ...corpo, estudanteId: OUTRO },
      { porta: porta as never },
    );
    expect(forma).toMatchObject({ campo: "forma" });
  });
});

describe("o arquivo", () => {
  it("é 'use server' e todas as exportações são funções assíncronas", () => {
    expect(fonte).toMatch(/^"use server";/);
    const exportadas = arquivo.statements.filter((n) =>
      (ts.canHaveModifiers(n) ? ts.getModifiers(n) : undefined)?.some(
        (m) => m.kind === ts.SyntaxKind.ExportKeyword,
      ),
    );
    expect(exportadas.length).toBeGreaterThan(0);
    for (const n of exportadas) {
      expect(ts.isFunctionDeclaration(n)).toBe(true);
      expect(
        (n as ts.FunctionDeclaration).modifiers?.some((m) => m.kind === ts.SyntaxKind.AsyncKeyword),
      ).toBe(true);
    }
  });

  it("exigirSessao é a primeira instrução do corpo da ação", () => {
    const f = arquivo.statements.find(
      (n): n is ts.FunctionDeclaration =>
        ts.isFunctionDeclaration(n) && n.name?.text === "enviarPropostaAction",
    );
    const primeira = f?.body?.statements[0]?.getText() ?? "";
    expect(primeira).toMatch(/await exigirSessao\(\)/);
  });
});
