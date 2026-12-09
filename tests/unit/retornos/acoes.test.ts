import { readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { vazou } from "../../support/vazamento-do-texto";

// Plano 06-13 (RET-01; T-06-23, T-06-24): a Server Action de envio do Retorno. A guarda vem antes de ler o formulário, o dono é o da
// sessão, o corpo é estrito, o resultado é fechado e o texto só volta no estado de falha, nunca em log nem em redirect.

const ESTUDANTE = "7d4f2c1e-3a5b-4c8d-9e0f-1a2b3c4d5e6f";
const MARCADOR = "CANARIO-TEXTO-PESSOAL-8f3a91";

const exigirSessao = vi.hoisted(() => vi.fn());
const enviarRetorno = vi.hoisted(() => vi.fn());
const revalidatePath = vi.hoisted(() => vi.fn());
const registrarErro = vi.hoisted(() => vi.fn());
const redirect = vi.hoisted(() => vi.fn());

vi.mock("@/modules/identidade/sessao", () => ({ exigirSessao }));
vi.mock("@/modules/retornos/enviar", () => ({ enviarRetorno }));
vi.mock("next/cache", () => ({ revalidatePath }));
vi.mock("@/lib/registro", () => ({ registrarErro }));
vi.mock("next/navigation", async (original) => ({
  ...(await original<typeof import("next/navigation")>()),
  redirect,
}));

const { enviarRetornoAcao } = await import("@/modules/retornos/acoes");
const INICIAL = { situacao: "inicial" } as const;

const caminho = join(process.cwd(), "src", "modules", "retornos", "acoes.ts");
const fonte = readFileSync(caminho, "utf8");
const arquivo = ts.createSourceFile("a.ts", fonte, ts.ScriptTarget.Latest, true);

const redirecionamento = Object.assign(new Error("NEXT_REDIRECT"), {
  digest: "NEXT_REDIRECT;replace;/entrar?motivo=sessao;307;",
});

function formulario(extra: Record<string, string | File> = {}): FormData {
  const f = new FormData();
  f.set("tipo", "ajuste");
  f.set("alvo", "site");
  f.set("texto", MARCADOR);
  f.set("referencia", "pagina 3");
  for (const [k, v] of Object.entries(extra)) f.set(k, v);
  return f;
}

beforeEach(() => {
  vi.clearAllMocks();
  exigirSessao.mockResolvedValue({ usuario: { id: ESTUDANTE } });
  enviarRetorno.mockResolvedValue({ ok: true, id: "r1" });
});

describe("guarda e dono", () => {
  it("sem sessão o redirecionamento sobe, o formulário nem é lido e enviarRetorno não roda", async () => {
    exigirSessao.mockRejectedValue(redirecionamento);
    const f = formulario();
    const entradas = vi.spyOn(f, "entries");
    await expect(enviarRetornoAcao(INICIAL, f)).rejects.toBe(redirecionamento);
    expect(entradas).not.toHaveBeenCalled();
    expect(enviarRetorno).not.toHaveBeenCalled();
    expect(registrarErro).not.toHaveBeenCalled();
  });

  it("a guarda vem antes de ler o formulário e de enviar (ordem)", async () => {
    const ordem: string[] = [];
    exigirSessao.mockImplementation(async () => {
      ordem.push("guarda");
      return { usuario: { id: ESTUDANTE } };
    });
    const f = formulario();
    const entradas = f.entries.bind(f);
    vi.spyOn(f, "entries").mockImplementation(() => {
      ordem.push("ler");
      return entradas();
    });
    enviarRetorno.mockImplementation(async () => {
      ordem.push("enviar");
      return { ok: true, id: "r1" };
    });
    await enviarRetornoAcao(INICIAL, f);
    expect(ordem).toEqual(["guarda", "ler", "enviar"]);
  });

  it("o dono é o da sessão e o corpo é o objeto de textos", async () => {
    await enviarRetornoAcao(INICIAL, formulario());
    expect(enviarRetorno).toHaveBeenCalledTimes(1);
    expect(enviarRetorno).toHaveBeenCalledWith(ESTUDANTE, {
      tipo: "ajuste",
      alvo: "site",
      texto: MARCADOR,
      referencia: "pagina 3",
    });
  });

  it("chave $ACTION_ do React não conta como campo; outra chave a mais, sim", async () => {
    await enviarRetornoAcao(INICIAL, formulario({ $ACTION_ID_abc: "x" }));
    expect(enviarRetorno).toHaveBeenCalledTimes(1);
  });
});

describe("corpo estrito (T-06-24)", () => {
  it("File em qualquer campo devolve invalido sem chamar enviarRetorno e sem devolver texto", async () => {
    const r = await enviarRetornoAcao(INICIAL, formulario({ texto: new File(["x"], "a.txt") }));
    expect(r).toEqual({ situacao: "erro", motivo: "invalido", campo: "forma", problema: "forma" });
    expect(enviarRetorno).not.toHaveBeenCalled();
  });

  it("chave repetida devolve invalido sem chamar enviarRetorno", async () => {
    const f = formulario();
    f.append("texto", "outro");
    const r = await enviarRetornoAcao(INICIAL, f);
    expect(r).toMatchObject({ situacao: "erro", motivo: "invalido", campo: "forma" });
    expect(enviarRetorno).not.toHaveBeenCalled();
  });

  it("chave a mais (estudanteId, origem forjada) devolve invalido sem chamar enviarRetorno", async () => {
    const extras: Record<string, string>[] = [
      { estudanteId: ESTUDANTE },
      { estudante_id: ESTUDANTE },
      { origem: "x" },
    ];
    for (const extra of extras) {
      const r = await enviarRetornoAcao(INICIAL, formulario(extra));
      expect(r).toMatchObject({ situacao: "erro", motivo: "invalido", campo: "forma" });
    }
    expect(enviarRetorno).not.toHaveBeenCalled();
  });

  it("controle positivo: o formulário certo chega a enviarRetorno", async () => {
    await enviarRetornoAcao(INICIAL, formulario());
    expect(enviarRetorno).toHaveBeenCalledTimes(1);
  });
});

describe("resultados fechados, revalidação e texto devolvido", () => {
  it("ok devolve só o id, sem texto, e revalida /retornos uma vez", async () => {
    const r = await enviarRetornoAcao(INICIAL, formulario());
    expect(r).toEqual({ situacao: "ok", id: "r1" });
    expect(vazou(JSON.stringify(r), MARCADOR)).toBe(false);
    expect(revalidatePath).toHaveBeenCalledTimes(1);
    expect(revalidatePath).toHaveBeenCalledWith("/retornos");
  });

  const valores = { tipo: "ajuste", alvo: "site", texto: MARCADOR, referencia: "pagina 3" };
  const falhas = [
    [{ ok: false, motivo: "limite" }, { motivo: "limite" }],
    [{ ok: false, motivo: "repetido" }, { motivo: "repetido" }],
    [{ ok: false, motivo: "falha" }, { motivo: "falha" }],
    [
      { ok: false, motivo: "invalido", campo: "texto", problema: "vazio" },
      { motivo: "invalido", campo: "texto", problema: "vazio" },
    ],
  ] as const;

  for (const [entrada, esperado] of falhas) {
    it(`${entrada.motivo} vira erro, devolve o texto digitado e não revalida`, async () => {
      enviarRetorno.mockResolvedValue(entrada);
      await expect(enviarRetornoAcao(INICIAL, formulario())).resolves.toEqual({
        situacao: "erro",
        ...esperado,
        valores,
      });
      expect(revalidatePath).not.toHaveBeenCalled();
    });
  }

  it("nenhuma chamada a redirect leva texto do retorno", async () => {
    for (const r of [
      { ok: true, id: "r1" },
      { ok: false, motivo: "limite" },
    ]) {
      enviarRetorno.mockResolvedValue(r);
      await enviarRetornoAcao(INICIAL, formulario());
    }
    expect(redirect).not.toHaveBeenCalled();
    expect(/\bredirect\b/.test(fonte.replace(/\/\/.*$/gm, ""))).toBe(false);
  });
});

describe("falha inesperada", () => {
  it("vira falha com o texto no estado; registrarErro só com contexto fixo e o erro; nada em console", async () => {
    const consoles = [
      vi.spyOn(console, "log").mockImplementation(() => {}),
      vi.spyOn(console, "error").mockImplementation(() => {}),
      vi.spyOn(console, "warn").mockImplementation(() => {}),
    ];
    const erro = new Error("boom");
    enviarRetorno.mockRejectedValue(erro);
    const r = await enviarRetornoAcao(INICIAL, formulario());
    expect(r).toMatchObject({ situacao: "erro", motivo: "falha", valores: { texto: MARCADOR } });
    expect(registrarErro).toHaveBeenCalledTimes(1);
    expect(registrarErro).toHaveBeenCalledWith("retorno-acao-enviar", erro);
    expect(vazou(JSON.stringify(registrarErro.mock.calls), MARCADOR)).toBe(false);
    for (const c of consoles) {
      expect(vazou(JSON.stringify(c.mock.calls), MARCADOR)).toBe(false);
      c.mockRestore();
    }
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it("o redirecionamento do Next vindo de dentro passa (não vira falha)", async () => {
    enviarRetorno.mockRejectedValue(redirecionamento);
    await expect(enviarRetornoAcao(INICIAL, formulario())).rejects.toBe(redirecionamento);
    expect(registrarErro).not.toHaveBeenCalled();
  });
});

describe("a validação de verdade (sem trocar enviarRetorno): texto inválido nunca grava", () => {
  it("controle negativo: o módulo real recusa o corpo da ação com texto vazio e a porta não é chamada", async () => {
    const real = await vi.importActual<typeof import("@/modules/retornos/enviar")>(
      "@/modules/retornos/enviar",
    );
    const porta = vi.fn();
    const r = await real.enviarRetorno(
      ESTUDANTE,
      { tipo: "ajuste", alvo: "site", texto: "   " },
      { porta: porta as never },
    );
    expect(r).toMatchObject({ ok: false, motivo: "invalido", campo: "texto" });
    expect(porta).not.toHaveBeenCalled();
  });
});

describe("o arquivo", () => {
  it("é 'use server' e toda exportação de valor é função assíncrona", () => {
    expect(fonte).toMatch(/^"use server";/);
    const exportadas = arquivo.statements.filter(
      (n) =>
        !ts.isTypeAliasDeclaration(n) &&
        (ts.canHaveModifiers(n) ? ts.getModifiers(n) : undefined)?.some(
          (m) => m.kind === ts.SyntaxKind.ExportKeyword,
        ),
    );
    expect(exportadas.length).toBe(1);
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
        ts.isFunctionDeclaration(n) && n.name?.text === "enviarRetornoAcao",
    );
    expect(f?.body?.statements[0]?.getText() ?? "").toMatch(/await exigirSessao\(\)/);
  });
});
