import { readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import { beforeEach, describe, expect, it, vi } from "vitest";

// Plano 03-37 (MAPA-09, D-06; T-03-53 e T-03-54): as três Server Actions da fila de revisão do Mapa. A guarda de TODA ação (Admin com
// segundo fator, antes de qualquer outra coisa), o contrato do que o navegador manda (zod estrito) e a tradução dos códigos do módulo
// nas frases do contrato de copy. O módulo da revisão e a sessão são substituídos: o que se prova aqui é o que a ação decide ANTES de
// chamar o banco, e que, sem Admin com segundo fator, o módulo nunca é chamado (espiã).

const SESSAO_ID = "7d4f2c1e-3a5b-4c8d-9e0f-1a2b3c4d5e6f";
const LIGACAO_ID = "3f2b8c1e-6a4d-4e7b-9c1d-2a5f8e0b7c13";
const HASH = "ab".repeat(32);
const REVISADO_EM = new Date("2026-11-30T15:00:00.000Z");

const exigirAdmin = vi.hoisted(() => vi.fn());
const revisarLigacaoUmaVez = vi.hoisted(() => vi.fn());
const revalidatePath = vi.hoisted(() => vi.fn());
const registrarErro = vi.hoisted(() => vi.fn());

vi.mock("@/modules/identidade/sessao", () => ({
  exigirAdmin,
  ROTA_SEGUNDO_FATOR: "/admin/segundo-fator",
}));
vi.mock("@/modules/mapa/revisao", () => ({ revisarLigacaoUmaVez }));
vi.mock("next/cache", () => ({ revalidatePath }));
vi.mock("@/lib/registro", () => ({ registrarErro }));

const { FILA } = await import("@/modules/mapa/textos");
const acoes = await import("@/modules/mapa/acoes-revisao");

const caminho = join(process.cwd(), "src", "modules", "mapa", "acoes-revisao.ts");
const fonte = readFileSync(caminho, "utf8");
const arquivo = ts.createSourceFile("a.ts", fonte, ts.ScriptTarget.Latest, true);
const funcoes = arquivo.statements.filter((n): n is ts.FunctionDeclaration =>
  ts.isFunctionDeclaration(n),
);
const exportadas = funcoes.filter((f) =>
  f.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword),
);
const guardar = funcoes.find((f) => f.name?.text === "guardar");

const AS_TRES = [
  ["confirmarLigacaoAction", "confirmar", "confirmada"],
  ["corrigirLigacaoAction", "corrigir", "corrigida"],
  ["removerLigacaoAction", "remover", "removida"],
] as const;

const redirecionamento = (destino: string) =>
  Object.assign(new Error("NEXT_REDIRECT"), { digest: `NEXT_REDIRECT;replace;${destino};307;` });
const naoEncontrada = () =>
  Object.assign(new Error("NEXT_HTTP_ERROR_FALLBACK;404"), {
    digest: "NEXT_HTTP_ERROR_FALLBACK;404",
  });

/** O pedido válido de cada ação. */
const valido = {
  confirmarLigacaoAction: { id: LIGACAO_ID, hash: HASH },
  corrigirLigacaoAction: { id: LIGACAO_ID, hash: HASH, novoAlvo: { b_id: "perdao" } },
  removerLigacaoAction: { id: LIGACAO_ID, hash: HASH },
} as const;

type NomeDaAcao = (typeof AS_TRES)[number][0];
const chamar = (nome: NomeDaAcao, dados: unknown) =>
  (acoes[nome] as (d: unknown) => Promise<Record<string, unknown>>)(dados);

beforeEach(() => {
  vi.clearAllMocks();
  exigirAdmin.mockResolvedValue({ sessao: { id: SESSAO_ID } });
  revisarLigacaoUmaVez.mockResolvedValue({
    ok: true,
    estado: "confirmada",
    revisadoEm: REVISADO_EM,
    valorAnterior: null,
    rotuloAnterior: null,
    hash: "cd".repeat(32),
  });
});

describe("a guarda das Server Actions da fila de revisão", () => {
  it("o arquivo é 'use server', só exporta as três ações, todas assíncronas", () => {
    expect(fonte).toMatch(/^"use server";/);
    expect(exportadas.map((f) => f.name?.text).sort()).toEqual([
      "confirmarLigacaoAction",
      "corrigirLigacaoAction",
      "removerLigacaoAction",
    ]);
    for (const f of exportadas)
      expect(
        f.modifiers?.some((m) => m.kind === ts.SyntaxKind.AsyncKeyword),
        f.name?.text,
      ).toBe(true);
    // Um arquivo de Server Actions só exporta ações: nenhuma constante nem classe exportada.
    expect(fonte).not.toMatch(/^export (const|let|var|class|enum)\b/m);
  });

  it("toda ação chama a guarda como PRIMEIRA instrução do corpo, antes de ler o argumento", () => {
    for (const f of exportadas) {
      const primeira = f.body?.statements[0]?.getText() ?? "";
      expect(primeira, f.name?.text).toMatch(/await guardar\(\)/);
    }
  });

  it("a guarda chama exigirAdmin() antes de qualquer outra coisa e só engole o redirecionamento ao segundo fator", () => {
    expect(guardar).toBeDefined();
    const corpo = guardar?.body?.getText() ?? "";
    const antes = corpo.slice(0, corpo.indexOf("exigirAdmin()")).replace(/await\s*$/, "");
    expect(corpo).toContain("exigirAdmin()");
    expect(antes).not.toMatch(/await|safeParse|\.parse\(/);
    expect(corpo).toMatch(/redirecionaParaSegundoFator\(erro, ROTA_SEGUNDO_FATOR\)/);
    expect(corpo).toMatch(/throw erro/);
  });

  it("controle do instrumento: a verificação acusa ação cuja primeira instrução é outra", () => {
    const ruim = ts.createSourceFile(
      "r.ts",
      "export async function a(d: unknown) { const x = d; await guardar(); }",
      ts.ScriptTarget.Latest,
      true,
    );
    const fn = ruim.statements[0] as ts.FunctionDeclaration;
    expect(fn.body?.statements[0]?.getText()).not.toMatch(/await guardar\(\)/);
  });

  it("as ações escrevem só pelo módulo da revisão, nunca por SQL próprio nem lendo texto de erro", () => {
    expect(fonte).toContain("revisarLigacaoUmaVez");
    expect(fonte).not.toMatch(/insert into|update acervo|tx\.execute|comAdmin|\.message/i);
  });

  it.each(AS_TRES)(
    "%s: sem segundo fator devolve a mensagem do contrato e NUNCA chama o módulo",
    async (nome) => {
      exigirAdmin.mockRejectedValue(redirecionamento("/admin/segundo-fator"));
      // Nem com pedido válido nem com lixo: a guarda vem antes de ler o argumento.
      for (const dados of [valido[nome], { qualquer: "coisa" }, null, undefined, 42]) {
        const r = await chamar(nome, dados);
        expect(r).toEqual({
          ok: false,
          motivo: "segundo-fator",
          mensagem: FILA.segundoFatorVencido,
          acao: FILA.segundoFatorAcao,
          rotaSegundoFator: "/admin/segundo-fator",
        });
      }
      expect(revisarLigacaoUmaVez).not.toHaveBeenCalled();
      expect(revalidatePath).not.toHaveBeenCalled();
    },
  );

  it.each(AS_TRES)(
    "%s: não-Admin (404) e sem sessão (entrada) não são engolidos: a ação lança e o módulo nunca é chamado",
    async (nome) => {
      for (const erro of [
        naoEncontrada(),
        redirecionamento("/entrar?motivo=sessao"),
        new Error("x"),
      ]) {
        exigirAdmin.mockRejectedValue(erro);
        await expect(chamar(nome, valido[nome])).rejects.toBe(erro);
      }
      expect(revisarLigacaoUmaVez).not.toHaveBeenCalled();
      expect(revalidatePath).not.toHaveBeenCalled();
    },
  );
});

describe("o que o navegador manda (T-03-54)", () => {
  const ruins: Record<NomeDaAcao, unknown[]> = {
    confirmarLigacaoAction: [
      null,
      "texto",
      [],
      {},
      { id: LIGACAO_ID },
      { hash: HASH },
      { id: "não-é-uuid", hash: HASH },
      { id: LIGACAO_ID, hash: "curto" },
      { id: LIGACAO_ID, hash: HASH.toUpperCase() },
      { id: LIGACAO_ID, hash: `${HASH}0` },
      { id: LIGACAO_ID, hash: "'; drop table x;--".padEnd(64, "a") },
      { id: LIGACAO_ID, hash: HASH, extra: true },
      { id: LIGACAO_ID, hash: HASH, acao: "remover" },
      { id: LIGACAO_ID, hash: HASH, novoAlvo: { b_id: "perdao" } },
      { id: [LIGACAO_ID], hash: HASH },
    ],
    removerLigacaoAction: [
      {},
      { id: "x", hash: HASH },
      { id: LIGACAO_ID, hash: "g".repeat(64) },
      { id: LIGACAO_ID, hash: HASH, acao: "confirmar" },
      { id: LIGACAO_ID, hash: HASH, novoAlvo: { b_id: "perdao" } },
    ],
    corrigirLigacaoAction: [
      { id: LIGACAO_ID, hash: HASH },
      { id: LIGACAO_ID, hash: HASH, novoAlvo: null },
      { id: LIGACAO_ID, hash: HASH, novoAlvo: {} },
      { id: LIGACAO_ID, hash: HASH, novoAlvo: "perdao" },
      { id: LIGACAO_ID, hash: HASH, novoAlvo: { b_id: "" } },
      { id: LIGACAO_ID, hash: HASH, novoAlvo: { b_id: "Perdao" } },
      { id: LIGACAO_ID, hash: HASH, novoAlvo: { b_id: "com espaco" } },
      { id: LIGACAO_ID, hash: HASH, novoAlvo: { b_id: "a".repeat(41) } },
      { id: LIGACAO_ID, hash: HASH, novoAlvo: { b_id: 7 } },
      { id: LIGACAO_ID, hash: HASH, novoAlvo: { b_id: "perdao", b_inicio: 40001001 } },
      { id: LIGACAO_ID, hash: HASH, novoAlvo: { b_id: "perdao", extra: 1 } },
      { id: LIGACAO_ID, hash: HASH, novoAlvo: { b_inicio: 40001001 } },
      { id: LIGACAO_ID, hash: HASH, novoAlvo: { b_fim: 40001001 } },
      { id: LIGACAO_ID, hash: HASH, novoAlvo: { b_inicio: 40001001, b_fim: 40001002, x: 1 } },
      { id: LIGACAO_ID, hash: HASH, novoAlvo: { b_inicio: 40_001_000, b_fim: 40001002 } },
      { id: LIGACAO_ID, hash: HASH, novoAlvo: { b_inicio: 40001001, b_fim: 43_021_026 } },
      { id: LIGACAO_ID, hash: HASH, novoAlvo: { b_inicio: 44_001_001, b_fim: 44_001_002 } },
      { id: LIGACAO_ID, hash: HASH, novoAlvo: { b_inicio: 39_999_999, b_fim: 40_001_001 } },
      { id: LIGACAO_ID, hash: HASH, novoAlvo: { b_inicio: 41_006_044, b_fim: 41_006_032 } },
      { id: LIGACAO_ID, hash: HASH, novoAlvo: { b_inicio: 40001001.5, b_fim: 40001002 } },
      { id: LIGACAO_ID, hash: HASH, novoAlvo: { b_inicio: "40001001", b_fim: "40001002" } },
      { id: LIGACAO_ID, hash: HASH, novoAlvo: { b_inicio: Number.NaN, b_fim: 40001002 } },
      { id: LIGACAO_ID, hash: HASH, novoAlvo: [{ b_id: "perdao" }] },
      { id: LIGACAO_ID, hash: HASH, novoAlvo: { b_id: "perdao" }, acao: "remover" },
    ],
  };

  it.each(AS_TRES)(
    "%s: o pedido válido passa e chega ao módulo com a ação fixa da ação",
    async (nome, acao) => {
      revisarLigacaoUmaVez.mockResolvedValue({
        ok: true,
        estado:
          acao === "confirmar" ? "confirmada" : acao === "corrigir" ? "corrigida" : "removida",
        revisadoEm: REVISADO_EM,
        valorAnterior: null,
        rotuloAnterior: "Perdão",
        hash: "cd".repeat(32),
      });
      const r = await chamar(nome, valido[nome]);
      expect(r.ok).toBe(true);
      expect(revisarLigacaoUmaVez).toHaveBeenCalledTimes(1);
      expect(revisarLigacaoUmaVez).toHaveBeenCalledWith(SESSAO_ID, {
        id: LIGACAO_ID,
        hash: HASH,
        acao,
        ...(nome === "corrigirLigacaoAction" ? { novoAlvo: { b_id: "perdao" } } : {}),
      });
    },
  );

  it.each(AS_TRES)(
    "%s: a `acao` do próprio pedido, quando vem, tem de ser a da ação",
    async (nome, acao) => {
      revisarLigacaoUmaVez.mockResolvedValue({
        ok: true,
        estado:
          acao === "confirmar" ? "confirmada" : acao === "corrigir" ? "corrigida" : "removida",
        revisadoEm: REVISADO_EM,
        valorAnterior: null,
        rotuloAnterior: "Perdão",
        hash: "cd".repeat(32),
      });
      const r = await chamar(nome, { ...valido[nome], acao });
      expect(r.ok).toBe(true);
    },
  );

  it.each(AS_TRES)(
    "%s: o pedido ruim é recusado como `invalido`, sem chamar o módulo nem revalidar",
    async (nome) => {
      for (const dados of ruins[nome]) {
        const r = await chamar(nome, dados);
        expect(r, JSON.stringify(dados)).toEqual({
          ok: false,
          motivo: "invalido",
          mensagem: FILA.erroDeServidor,
          acao: FILA.erroDeServidorAcao,
        });
      }
      expect(revisarLigacaoUmaVez).not.toHaveBeenCalled();
      expect(revalidatePath).not.toHaveBeenCalled();
    },
  );

  it("corrigir: os dois alvos válidos passam, inclusive os limites da faixa dos evangelhos e o intervalo de um versículo", async () => {
    revisarLigacaoUmaVez.mockResolvedValue({
      ok: true,
      estado: "corrigida",
      revisadoEm: REVISADO_EM,
      valorAnterior: null,
      rotuloAnterior: "Marcos 6:32-44",
      hash: "cd".repeat(32),
    });
    for (const novoAlvo of [
      { b_id: "perdao" },
      { b_id: "a-b_c-1" },
      { b_id: "a".repeat(40) },
      { b_inicio: 40_001_001, b_fim: 43_021_025 },
      { b_inicio: 42_009_010, b_fim: 42_009_010 },
    ]) {
      const r = await chamar("corrigirLigacaoAction", { id: LIGACAO_ID, hash: HASH, novoAlvo });
      expect(r.ok, JSON.stringify(novoAlvo)).toBe(true);
    }
  });
});

describe("o que a ação devolve", () => {
  it("confirmar: a frase do contrato com a data da revisão, o estado, o hash novo e a revalidação da fila", async () => {
    const r = await chamar("confirmarLigacaoAction", valido.confirmarLigacaoAction);
    expect(r).toEqual({
      ok: true,
      estado: "confirmada",
      mensagem: FILA.sucesso.confirmada("30/11/2026"),
      revisadoEm: "2026-11-30T15:00:00.000Z",
      hash: "cd".repeat(32),
    });
    expect(r.mensagem).toBe(
      "Feito. A ligação foi confirmada. Ela passa a mostrar “Revisada pelo Admin em 30/11/2026”.",
    );
    expect(revalidatePath).toHaveBeenCalledWith("/admin/mapa/revisao");
  });

  it("corrigir: a frase do contrato com o valor de antes em palavras", async () => {
    revisarLigacaoUmaVez.mockResolvedValue({
      ok: true,
      estado: "corrigida",
      revisadoEm: REVISADO_EM,
      valorAnterior: { b_id: "ira" },
      rotuloAnterior: "Ira",
      hash: "cd".repeat(32),
    });
    const r = await chamar("corrigirLigacaoAction", valido.corrigirLigacaoAction);
    expect(r.ok).toBe(true);
    expect(r.estado).toBe("corrigida");
    expect(r.mensagem).toBe("Feito. Ligação corrigida. Antes: Ira.");
    expect(revalidatePath).toHaveBeenCalledWith("/admin/mapa/revisao");
  });

  it("remover: a frase do contrato", async () => {
    revisarLigacaoUmaVez.mockResolvedValue({
      ok: true,
      estado: "removida",
      revisadoEm: REVISADO_EM,
      valorAnterior: null,
      rotuloAnterior: null,
      hash: "cd".repeat(32),
    });
    const r = await chamar("removerLigacaoAction", valido.removerLigacaoAction);
    expect(r.mensagem).toBe("Feito. Ligação removida.");
    expect(revalidatePath).toHaveBeenCalledWith("/admin/mapa/revisao");
  });

  it("a mensagem de sucesso não leva id, hash, sessão nem nome de pessoa", async () => {
    const r = await chamar("confirmarLigacaoAction", valido.confirmarLigacaoAction);
    const texto = JSON.stringify(r.mensagem);
    for (const dado of [LIGACAO_ID, HASH, SESSAO_ID]) expect(texto).not.toContain(dado);
  });

  it.each([
    ["segundo_fator", "segundo-fator", FILA.segundoFatorVencido, FILA.segundoFatorAcao],
    ["mudou", "mudou", FILA.mudouDepoisDeAberta, FILA.mudouDepoisDeAbertaAcao],
    [
      "revisao_mais_recente",
      "revisao-mais-recente",
      FILA.revisaoMaisRecente,
      FILA.revisaoMaisRecenteAcao,
    ],
    ["invalido", "invalido", FILA.erroDeServidor, FILA.erroDeServidorAcao],
    ["falha", "servidor", FILA.erroDeServidor, FILA.erroDeServidorAcao],
  ] as const)(
    "o código %s do módulo vira o motivo %s com a frase do contrato, sem revalidar",
    async (codigo, motivo, mensagem, acao) => {
      revisarLigacaoUmaVez.mockResolvedValue({ ok: false, codigo });
      for (const nome of AS_TRES.map((t) => t[0])) {
        const r = await chamar(nome, valido[nome]);
        expect(r.ok).toBe(false);
        expect(r.motivo).toBe(motivo);
        expect(r.mensagem).toBe(mensagem);
        expect(r.acao).toBe(acao);
      }
      expect(revalidatePath).not.toHaveBeenCalled();
    },
  );

  it("o segundo fator vencido que o BANCO acusa também leva a rota do segundo fator", async () => {
    revisarLigacaoUmaVez.mockResolvedValue({ ok: false, codigo: "segundo_fator" });
    const r = await chamar("confirmarLigacaoAction", valido.confirmarLigacaoAction);
    expect(r.rotaSegundoFator).toBe("/admin/segundo-fator");
  });

  it("estado que a ação pedida não produz: erro de servidor, sem frase de sucesso e sem revalidar", async () => {
    revisarLigacaoUmaVez.mockResolvedValue({
      ok: true,
      estado: "removida",
      revisadoEm: REVISADO_EM,
      valorAnterior: null,
      rotuloAnterior: null,
      hash: "cd".repeat(32),
    });
    const r = await chamar("confirmarLigacaoAction", valido.confirmarLigacaoAction);
    expect(r).toMatchObject({ ok: false, motivo: "servidor", mensagem: FILA.erroDeServidor });
    expect(revalidatePath).not.toHaveBeenCalled();
    // O registro leva o rótulo e a classe do erro, nunca o conteúdo.
    expect(JSON.stringify(registrarErro.mock.calls)).not.toContain(LIGACAO_ID);
  });

  it("o módulo é chamado com a sessão que a guarda leu, e só ela", async () => {
    exigirAdmin.mockResolvedValue({ sessao: { id: "11111111-2222-4333-8444-555555555555" } });
    await chamar("confirmarLigacaoAction", valido.confirmarLigacaoAction);
    expect(revisarLigacaoUmaVez.mock.calls[0]?.[0]).toBe("11111111-2222-4333-8444-555555555555");
  });
});
