import { readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { vazou } from "../../support/vazamento-do-texto";

// Plano 06-10 (RET-05; T-06-20): a Server Action do Admin que decide um Retorno. A guarda vem ANTES de tudo, o segundo fator
// vencido devolve resultado, o corpo inválido não chega ao banco e nada do motivo digitado volta ou vai a log. O banco e a
// sessão são substituídos; `decidirRetorno` é o real, espiado.

const SESSAO_ID = "7d4f2c1e-3a5b-4c8d-9e0f-1a2b3c4d5e6f";
const RETORNO_ID = "3f2b8c1e-6a4d-4e7b-9c1d-2a5f8e0b7c13";
const MOTIVO = "Motivo de teste genérico.";
const CANARIO = "CANARIO-MOTIVO-NAO-PODE-VAZAR";

const exigirAdmin = vi.hoisted(() => vi.fn());
const revalidatePath = vi.hoisted(() => vi.fn());
const comAdmin = vi.hoisted(() => vi.fn());
const decidirRetorno = vi.hoisted(() => vi.fn());
const ordem = vi.hoisted(() => [] as string[]);

vi.mock("@/modules/identidade/sessao", () => ({
  exigirAdmin,
  ROTA_SEGUNDO_FATOR: "/admin/segundo-fator",
}));
vi.mock("next/cache", () => ({ revalidatePath }));
vi.mock("@/db/com-admin", () => ({ comAdmin }));
vi.mock("@/modules/retornos/admin-decidir", async (original) => {
  const real = await original<typeof import("@/modules/retornos/admin-decidir")>();
  decidirRetorno.mockImplementation(real.decidirRetorno);
  return { ...real, decidirRetorno };
});

const { decidirRetornoAcao } = await import("@/modules/retornos/acoes-admin");

const caminho = join(process.cwd(), "src", "modules", "retornos", "acoes-admin.ts");
const fonte = readFileSync(caminho, "utf8");
const arquivo = ts.createSourceFile("a.ts", fonte, ts.ScriptTarget.Latest, true);
const funcoes = arquivo.statements.filter((n): n is ts.FunctionDeclaration =>
  ts.isFunctionDeclaration(n),
);
const exportadas = funcoes.filter((f) =>
  f.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword),
);

const redirecionamento = (destino: string) =>
  Object.assign(new Error("NEXT_REDIRECT"), { digest: `NEXT_REDIRECT;replace;${destino};307;` });
const naoEncontrada = () =>
  Object.assign(new Error("NEXT_HTTP_ERROR_FALLBACK;404"), {
    digest: "NEXT_HTTP_ERROR_FALLBACK;404",
  });

const pedido = (extra: Record<string, unknown> = {}) => ({
  decisao: "acatado",
  motivo: MOTIVO,
  ...extra,
});

const bancoOk = () =>
  comAdmin.mockImplementation(async (_s: string, fn: (tx: unknown) => Promise<unknown>) =>
    fn({ execute: async () => ({ rows: [] }) }),
  );

const formulario = (campos: Record<string, string | Blob>) => {
  const f = new FormData();
  for (const [k, v] of Object.entries(campos)) f.append(k, v);
  return f;
};

beforeEach(() => {
  vi.clearAllMocks();
  ordem.length = 0;
  exigirAdmin.mockImplementation(async () => {
    ordem.push("guarda");
    return { sessao: { id: SESSAO_ID } };
  });
  decidirRetorno.mockImplementation(async (...a: unknown[]) => {
    ordem.push("modulo");
    const real = await vi.importActual<typeof import("@/modules/retornos/admin-decidir")>(
      "@/modules/retornos/admin-decidir",
    );
    return real.decidirRetorno(...(a as Parameters<typeof real.decidirRetorno>));
  });
  bancoOk();
});

describe("a forma do arquivo", () => {
  it("é 'use server' e só exporta funções assíncronas", () => {
    expect(fonte).toMatch(/^"use server";/);
    expect(exportadas.map((f) => f.name?.text)).toEqual(["decidirRetornoAcao"]);
    for (const f of exportadas)
      expect(
        f.modifiers?.some((m) => m.kind === ts.SyntaxKind.AsyncKeyword),
        f.name?.text,
      ).toBe(true);
    expect(fonte).not.toMatch(/^export (const|let|var|class|enum)\b/m);
  });

  it("a guarda é a primeira instrução do corpo e chama exigirAdmin() antes de tudo", () => {
    const primeira = exportadas[0]?.body?.statements[0]?.getText() ?? "";
    expect(primeira).toMatch(/await guardar\(\)/);
    const guardar = funcoes.find((f) => f.name?.text === "guardar");
    const corpo = guardar?.body?.getText() ?? "";
    const antes = corpo.slice(0, corpo.indexOf("exigirAdmin()")).replace(/await\s*$/, "");
    expect(corpo).toContain("exigirAdmin()");
    expect(antes).not.toMatch(/await|safeParse|\.parse\(/);
    expect(corpo).toMatch(/redirecionaParaSegundoFator\(erro, ROTA_SEGUNDO_FATOR\)/);
    expect(corpo).toMatch(/unstable_rethrow|throw erro/);
  });

  it("controle do instrumento: a verificação acusa ação cuja primeira instrução é outra", () => {
    const ruim = ts.createSourceFile(
      "r.ts",
      "export async function a(d: unknown) { const x = d; await guardar(); }",
      ts.ScriptTarget.Latest,
      true,
    );
    const f = ruim.statements[0] as ts.FunctionDeclaration;
    expect(f.body?.statements[0]?.getText()).not.toMatch(/await guardar\(\)/);
  });
});

describe("sem Admin: nada acontece", () => {
  it("sem sessão a ação propaga o desvio e nada é chamado", async () => {
    exigirAdmin.mockRejectedValue(redirecionamento("/entrar"));
    await expect(decidirRetornoAcao(RETORNO_ID, pedido())).rejects.toMatchObject({
      digest: expect.stringContaining("/entrar"),
    });
    expect(decidirRetorno).not.toHaveBeenCalled();
    expect(comAdmin).not.toHaveBeenCalled();
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it("quem não é Admin cai na 404 e nada é chamado", async () => {
    exigirAdmin.mockRejectedValue(naoEncontrada());
    await expect(decidirRetornoAcao(RETORNO_ID, pedido())).rejects.toMatchObject({
      digest: "NEXT_HTTP_ERROR_FALLBACK;404",
    });
    expect(decidirRetorno).not.toHaveBeenCalled();
    expect(comAdmin).not.toHaveBeenCalled();
  });

  it("erro inesperado da guarda sobe como veio", async () => {
    exigirAdmin.mockRejectedValue(new Error("boom"));
    await expect(decidirRetornoAcao(RETORNO_ID, pedido())).rejects.toThrow("boom");
    expect(decidirRetorno).not.toHaveBeenCalled();
  });

  it("a guarda roda antes de olhar o corpo: corpo ruim sem Admin também só propaga o desvio", async () => {
    exigirAdmin.mockRejectedValue(naoEncontrada());
    await expect(decidirRetornoAcao("x", { lixo: true })).rejects.toBeDefined();
    expect(decidirRetorno).not.toHaveBeenCalled();
  });

  it("a ordem observada é guarda, depois módulo (controle positivo da ordem)", async () => {
    await decidirRetornoAcao(RETORNO_ID, pedido());
    expect(ordem).toEqual(["guarda", "modulo"]);
  });

  it("segundo fator vencido devolve o resultado com a mensagem fixa, sem chamar o módulo nem revalidar", async () => {
    exigirAdmin.mockRejectedValue(redirecionamento("/admin/segundo-fator"));
    const r = (await decidirRetornoAcao(RETORNO_ID, pedido({ motivo: CANARIO }))) as Record<
      string,
      unknown
    >;
    expect(r).toMatchObject({ ok: false, motivo: "segundo-fator" });
    expect(typeof r.mensagem).toBe("string");
    expect(vazou(JSON.stringify(r), CANARIO)).toBe(false);
    expect(decidirRetorno).not.toHaveBeenCalled();
    expect(comAdmin).not.toHaveBeenCalled();
    expect(revalidatePath).not.toHaveBeenCalled();
  });
});

describe("com Admin válido", () => {
  it("o módulo recebe o id da SESSÃO, o id do retorno e o corpo; revalida a fila", async () => {
    const r = await decidirRetornoAcao(RETORNO_ID, pedido());
    expect(decidirRetorno).toHaveBeenCalledWith(SESSAO_ID, RETORNO_ID, pedido());
    expect(r).toEqual({ ok: true, decisao: "acatado" });
    expect(revalidatePath.mock.calls.map((c) => c[0])).toEqual(["/admin/retornos"]);
  });

  it("um id de sessão no corpo é chave extra: invalido, nunca vira a sessão da decisão", async () => {
    const r = await decidirRetornoAcao(RETORNO_ID, pedido({ sessaoId: "outra" }));
    expect(r).toEqual({ ok: false, motivo: "invalido" });
    expect(comAdmin).not.toHaveBeenCalled();
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it("FormData só com texto e as chaves certas é aceito", async () => {
    const r = await decidirRetornoAcao(
      RETORNO_ID,
      formulario({ decisao: "recusado", motivo: MOTIVO }),
    );
    expect(r).toEqual({ ok: true, decisao: "recusado" });
    expect(revalidatePath).toHaveBeenCalledTimes(1);
  });

  const falhasDoBanco: [string, string][] = [
    ["42501", "segundo-fator"],
    ["22023", "invalido"],
    ["40001", "ja-decidido"],
    ["P0002", "inexistente"],
    ["XX000", "falha"],
  ];
  for (const [codigo, motivo] of falhasDoBanco) {
    it(`erro ${codigo} do banco volta como ${motivo}, sem revalidar e sem o motivo digitado`, async () => {
      const espia = vi.spyOn(console, "error").mockImplementation(() => {});
      comAdmin.mockRejectedValue(
        Object.assign(new Error(`falha com ${CANARIO}`), { code: codigo, query: CANARIO }),
      );
      const r = await decidirRetornoAcao(RETORNO_ID, pedido({ motivo: `${CANARIO} ok` }));
      expect(r).toEqual({ ok: false, motivo });
      expect(revalidatePath).not.toHaveBeenCalled();
      expect(vazou(JSON.stringify(r), CANARIO)).toBe(false);
      expect(vazou(JSON.stringify(espia.mock.calls), CANARIO)).toBe(false);
      espia.mockRestore();
    });
  }
});

describe("corpo fora do contrato: invalido e o banco não é tocado", () => {
  const ruins: [string, unknown, unknown][] = [
    ["chave extra", RETORNO_ID, pedido({ extra: 1 })],
    ["motivo curto demais", RETORNO_ID, pedido({ motivo: "ab" })],
    ["motivo que não é texto", RETORNO_ID, pedido({ motivo: 42 })],
    ["decisão desconhecida", RETORNO_ID, pedido({ decisao: "talvez" })],
    ["retornoId que não é uuid", "1", pedido()],
    ["retornoId ausente", undefined, pedido()],
    ["não é objeto", RETORNO_ID, "texto"],
    ["nulo", RETORNO_ID, null],
    [
      "FormData com arquivo",
      RETORNO_ID,
      formulario({ decisao: "acatado", motivo: new Blob(["x"]) }),
    ],
    [
      "FormData com chave a mais",
      RETORNO_ID,
      formulario({ decisao: "acatado", motivo: MOTIVO, extra: "1" }),
    ],
    [
      "FormData com chave repetida",
      RETORNO_ID,
      (() => {
        const f = formulario({ decisao: "acatado", motivo: MOTIVO });
        f.append("motivo", MOTIVO);
        return f;
      })(),
    ],
  ];
  for (const [nome, id, corpo] of ruins) {
    it(nome, async () => {
      const r = await decidirRetornoAcao(id, corpo);
      expect(r).toEqual({ ok: false, motivo: "invalido" });
      expect(comAdmin).not.toHaveBeenCalled();
      expect(revalidatePath).not.toHaveBeenCalled();
    });
  }
});
