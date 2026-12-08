import { readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { vazou } from "../../support/vazamento-do-texto";

// Plano 05-12 (PROP-03, PROP-04; T-05-35 a T-05-37): a Server Action do Admin que decide uma Proposta. A guarda vem ANTES de tudo
// (Admin com segundo fator), o segundo fator vencido devolve resultado (nunca redirecionamento mudo), o corpo inválido não chega ao
// banco e nada do motivo digitado volta ou vai a log. O banco (`comAdmin`) e a sessão são substituídos; `decidirProposta` é o real,
// espiado, para provar que a validação do módulo barra a entrada antes da porta.

const SESSAO_ID = "7d4f2c1e-3a5b-4c8d-9e0f-1a2b3c4d5e6f";
const PROPOSTA_ID = "3f2b8c1e-6a4d-4e7b-9c1d-2a5f8e0b7c13";
const TAREFA_ID = "9a1b2c3d-4e5f-4a6b-8c7d-0e1f2a3b4c5d";
const MOTIVO = "Motivo de teste genérico.";
const CANARIO = "CANARIO-MOTIVO-NAO-PODE-VAZAR";

const exigirAdmin = vi.hoisted(() => vi.fn());
const revalidatePath = vi.hoisted(() => vi.fn());
const comAdmin = vi.hoisted(() => vi.fn());
const decidirProposta = vi.hoisted(() => vi.fn());

vi.mock("@/modules/identidade/sessao", () => ({
  exigirAdmin,
  ROTA_SEGUNDO_FATOR: "/admin/segundo-fator",
}));
vi.mock("next/cache", () => ({ revalidatePath }));
vi.mock("@/db/com-admin", () => ({ comAdmin }));
vi.mock("@/modules/propostas-de-fonte/admin-decidir", async (original) => {
  const real = await original<typeof import("@/modules/propostas-de-fonte/admin-decidir")>();
  decidirProposta.mockImplementation(real.decidirProposta);
  return { ...real, decidirProposta };
});

const { decidirPropostaAction } = await import("@/modules/propostas-de-fonte/acoes-admin");

const caminho = join(process.cwd(), "src", "modules", "propostas-de-fonte", "acoes-admin.ts");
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
  propostaId: PROPOSTA_ID,
  decisao: "aprovada",
  motivo: MOTIVO,
  ...extra,
});

/** Banco falso: `comAdmin` executa o callback com uma transação que devolve a linha pedida. */
const bancoDevolve = (tarefa: string | null) =>
  comAdmin.mockImplementation(async (_sessao: string, fn: (tx: unknown) => Promise<unknown>) =>
    fn({ execute: async () => ({ rows: [{ tarefa }] }) }),
  );

beforeEach(() => {
  vi.clearAllMocks();
  exigirAdmin.mockResolvedValue({ sessao: { id: SESSAO_ID } });
  bancoDevolve(TAREFA_ID);
});

describe("a forma do arquivo", () => {
  it("é 'use server' e só exporta funções assíncronas", () => {
    expect(fonte).toMatch(/^"use server";/);
    expect(exportadas.map((f) => f.name?.text)).toEqual(["decidirPropostaAction"]);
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
  it("sem sessão (redirecionamento à entrada) a ação propaga o desvio e nada é chamado", async () => {
    exigirAdmin.mockRejectedValue(redirecionamento("/entrar"));
    await expect(decidirPropostaAction(pedido())).rejects.toMatchObject({
      digest: expect.stringContaining("/entrar"),
    });
    expect(decidirProposta).not.toHaveBeenCalled();
    expect(comAdmin).not.toHaveBeenCalled();
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it("quem não é Admin cai na 404 e nada é chamado", async () => {
    exigirAdmin.mockRejectedValue(naoEncontrada());
    await expect(decidirPropostaAction(pedido())).rejects.toMatchObject({
      digest: "NEXT_HTTP_ERROR_FALLBACK;404",
    });
    expect(decidirProposta).not.toHaveBeenCalled();
    expect(comAdmin).not.toHaveBeenCalled();
  });

  it("erro inesperado da guarda sobe como veio", async () => {
    exigirAdmin.mockRejectedValue(new Error("boom"));
    await expect(decidirPropostaAction(pedido())).rejects.toThrow("boom");
    expect(decidirProposta).not.toHaveBeenCalled();
  });

  it("a guarda roda antes de olhar o corpo: corpo ruim sem Admin também só propaga o desvio", async () => {
    exigirAdmin.mockRejectedValue(naoEncontrada());
    await expect(decidirPropostaAction({ lixo: true })).rejects.toBeDefined();
    expect(decidirProposta).not.toHaveBeenCalled();
  });

  it("segundo fator vencido devolve o resultado com a mensagem fixa, sem chamar o módulo nem revalidar", async () => {
    exigirAdmin.mockRejectedValue(redirecionamento("/admin/segundo-fator"));
    const r = (await decidirPropostaAction(pedido({ motivo: CANARIO }))) as Record<string, unknown>;
    expect(r).toMatchObject({ ok: false, motivo: "segundo-fator" });
    expect(typeof r.mensagem).toBe("string");
    expect(vazou(JSON.stringify(r), CANARIO)).toBe(false);
    expect(decidirProposta).not.toHaveBeenCalled();
    expect(comAdmin).not.toHaveBeenCalled();
    expect(revalidatePath).not.toHaveBeenCalled();
  });
});

describe("com Admin válido", () => {
  it("o módulo recebe o id da SESSÃO e o corpo; aprovar devolve a tarefa e revalida as duas telas", async () => {
    const r = await decidirPropostaAction(pedido());
    expect(decidirProposta).toHaveBeenCalledWith(SESSAO_ID, pedido());
    expect(r).toEqual({ ok: true, decisao: "aprovada", tarefaId: TAREFA_ID });
    expect(revalidatePath.mock.calls.map((c) => c[0]).sort()).toEqual([
      "/admin",
      "/admin/acervo/propostas",
    ]);
  });

  it("um id de sessão no corpo é chave extra: inválido, nunca vira a sessão da decisão", async () => {
    const r = await decidirPropostaAction(pedido({ sessaoId: "outra" }));
    expect(r).toEqual({ ok: false, motivo: "invalida" });
    expect(comAdmin).not.toHaveBeenCalled();
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it("recusar devolve tarefa nula e revalida", async () => {
    bancoDevolve(null);
    const r = await decidirPropostaAction(pedido({ decisao: "recusada" }));
    expect(r).toEqual({ ok: true, decisao: "recusada", tarefaId: null });
    expect(revalidatePath).toHaveBeenCalledTimes(2);
  });

  const falhasDoBanco: [string, string][] = [
    ["42501", "segundo-fator"],
    ["22023", "invalida"],
    ["40001", "ja-decidida"],
    ["P0002", "inexistente"],
    ["23503", "inexistente"],
    ["XX000", "falha"],
  ];
  for (const [codigo, motivo] of falhasDoBanco) {
    it(`erro ${codigo} do banco volta como ${motivo}, sem revalidar e sem o motivo digitado`, async () => {
      const espia = vi.spyOn(console, "error").mockImplementation(() => {});
      comAdmin.mockRejectedValue(
        Object.assign(new Error(`falha com ${CANARIO}`), { code: codigo, query: CANARIO }),
      );
      const r = await decidirPropostaAction(pedido({ motivo: `${CANARIO} ok` }));
      expect(r).toEqual({ ok: false, motivo });
      expect(revalidatePath).not.toHaveBeenCalled();
      expect(vazou(JSON.stringify(r), CANARIO)).toBe(false);
      expect(vazou(JSON.stringify(espia.mock.calls), CANARIO)).toBe(false);
      espia.mockRestore();
    });
  }
});

describe("corpo fora do contrato: invalida e o banco não é tocado", () => {
  const ruins: [string, unknown][] = [
    ["chave extra", pedido({ extra: 1 })],
    ["motivo curto demais", pedido({ motivo: "ab" })],
    ["motivo que não é texto", pedido({ motivo: 42 })],
    ["decisão desconhecida", pedido({ decisao: "talvez" })],
    ["propostaId que não é uuid", pedido({ propostaId: "1" })],
    ["não é objeto", "texto"],
    ["nulo", null],
  ];
  for (const [nome, corpo] of ruins) {
    it(nome, async () => {
      const r = await decidirPropostaAction(corpo);
      expect(r).toEqual({ ok: false, motivo: "invalida" });
      expect(comAdmin).not.toHaveBeenCalled();
      expect(revalidatePath).not.toHaveBeenCalled();
    });
  }
});
