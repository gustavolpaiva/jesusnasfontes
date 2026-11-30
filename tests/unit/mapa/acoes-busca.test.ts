import { readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PaginaDaBuscaDoMapa } from "@/modules/mapa/busca";

// Server Action da busca do Mapa (plano 03-31, T-03-45, PRIV-04): o termo viaja por POST, é validado por zod,
// tem tamanho limitado, o byte nulo é removido e NUNCA entra em log, erro nem retorno de falha. O módulo da
// busca e a sessão são dublês; o registro (`registrarErro`) é o REAL, espiado no console.error, para a prova
// cobrir o caminho inteiro até a linha de log. O termo sentinela tem espaços e símbolos: não passaria nem pelo
// filtro de código seguro do registro, então qualquer aparição dele é falha do caminho, não do filtro.

const mocks = vi.hoisted(() => ({
  exigirSessao: vi.fn(async () => ({})),
  buscarNoMapa: vi.fn(),
}));

vi.mock("@/modules/identidade/sessao", () => ({ exigirSessao: mocks.exigirSessao }));
vi.mock("@/modules/mapa/busca", () => ({ buscarNoMapa: mocks.buscarNoMapa }));

import { buscarNoMapaAction } from "@/modules/mapa/acoes-busca";

const SENTINELA = "termo s3ntin3la quimera !?";
const NULO = String.fromCharCode(0);

const PAGINA: PaginaDaBuscaDoMapa = {
  passagens: [],
  totalVersiculos: 0,
  totalPassagens: 0,
  restante: 0,
  proximo: null,
};

function dadosDe(campos: Record<string, string | File>): FormData {
  const dados = new FormData();
  for (const [chave, valor] of Object.entries(campos)) dados.set(chave, valor);
  return dados;
}

/** Todo texto que o registro recebeu nesta execução (todas as chamadas, todos os argumentos). */
function textoDoLog(espiao: { mock: { calls: unknown[][] } }): string {
  return espiao.mock.calls.flatMap((args) => args.map((a) => String(a))).join("\n");
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.buscarNoMapa.mockResolvedValue(PAGINA);
});

describe("a guarda e a forma do arquivo", () => {
  const caminho = join(process.cwd(), "src", "modules", "mapa", "acoes-busca.ts");
  const fonte = readFileSync(caminho, "utf8");
  const arquivo = ts.createSourceFile("a.ts", fonte, ts.ScriptTarget.Latest, true);
  const funcoes = arquivo.statements.filter((n): n is ts.FunctionDeclaration =>
    ts.isFunctionDeclaration(n),
  );
  const exportadas = funcoes.filter((f) =>
    f.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword),
  );

  it("o arquivo é 'use server' e só exporta a ação, assíncrona", () => {
    expect(fonte).toMatch(/^"use server";/);
    expect(exportadas.map((f) => f.name?.text)).toEqual(["buscarNoMapaAction"]);
    expect(exportadas[0]?.modifiers?.some((m) => m.kind === ts.SyntaxKind.AsyncKeyword)).toBe(true);
  });

  it("a ação chama exigirSessao() como PRIMEIRA instrução, antes de ler o argumento", () => {
    const primeira = exportadas[0]?.body?.statements[0]?.getText() ?? "";
    expect(primeira).toMatch(/await exigirSessao\(\)/);
  });

  it("nenhum caminho devolve ou registra texto de erro do banco; nada de console no arquivo", () => {
    expect(fonte).not.toMatch(/\.message/);
    expect(fonte).not.toMatch(/console\./);
    // A única chamada de registro é o contexto fixo: o termo não é argumento.
    expect(fonte).toContain('registrarErro("mapa-buscar", erro)');
  });
});

describe("validação (sem consultar o banco)", () => {
  it("termo vazio, ausente ou só de espaços devolve o erro de campo termo_vazio", async () => {
    for (const dados of [
      dadosDe({}),
      dadosDe({ termo: "" }),
      dadosDe({ termo: "   " }),
      dadosDe({ termo: `${NULO} ${NULO}` }),
    ]) {
      await expect(buscarNoMapaAction(dados)).resolves.toEqual({ ok: false, erro: "termo_vazio" });
    }
    expect(mocks.buscarNoMapa).not.toHaveBeenCalled();
    expect(mocks.exigirSessao).toHaveBeenCalled();
  });

  it("termo acima do limite, deslocamento fora da faixa e tipos errados devolvem invalida", async () => {
    const longo = "a".repeat(101);
    for (const dados of [
      dadosDe({ termo: longo }),
      dadosDe({ termo: "amor", deslocamento: "10001" }),
      dadosDe({ termo: "amor", deslocamento: "-1" }),
      dadosDe({ termo: "amor", deslocamento: "2.5" }),
      dadosDe({ termo: "amor", deslocamento: "abc" }),
      dadosDe({ termo: "amor", somenteFalas: "batata" }),
      dadosDe({ termo: new File(["x"], "x.txt") }),
    ]) {
      await expect(buscarNoMapaAction(dados)).resolves.toEqual({ ok: false, erro: "invalida" });
    }
    expect(mocks.buscarNoMapa).not.toHaveBeenCalled();
  });

  it("exigirSessao vem antes de tudo: sessão derrubada não lê nem valida o termo", async () => {
    mocks.exigirSessao.mockRejectedValueOnce(new Error("NEXT_REDIRECT"));
    await expect(buscarNoMapaAction(dadosDe({ termo: "amor" }))).rejects.toThrow("NEXT_REDIRECT");
    expect(mocks.buscarNoMapa).not.toHaveBeenCalled();
  });
});

describe("caminho feliz", () => {
  it("apara o termo, remove o byte nulo, lê a caixa de falas e o deslocamento, e repassa a página", async () => {
    mocks.buscarNoMapa.mockResolvedValueOnce({
      ...PAGINA,
      totalVersiculos: 3,
      totalPassagens: 2,
    });
    const r = await buscarNoMapaAction(
      dadosDe({ termo: `  amor${NULO} `, somenteFalas: "on", deslocamento: "20" }),
    );
    expect(mocks.buscarNoMapa).toHaveBeenCalledWith({
      termo: "amor",
      somenteFalas: true,
      deslocamento: 20,
    });
    expect(r).toEqual({
      ok: true,
      termo: "amor",
      somenteFalas: true,
      deslocamento: 20,
      ...PAGINA,
      totalVersiculos: 3,
      totalPassagens: 2,
    });
    // A sessão é exigida ANTES da consulta.
    const ordemSessao = mocks.exigirSessao.mock.invocationCallOrder[0] ?? 0;
    const ordemBusca = mocks.buscarNoMapa.mock.invocationCallOrder[0] ?? 0;
    expect(ordemSessao).toBeLessThan(ordemBusca);
  });

  it("sem a caixa marcada e sem deslocamento, o padrão é todos os versículos e a primeira página", async () => {
    const r = await buscarNoMapaAction(dadosDe({ termo: "amor" }));
    expect(mocks.buscarNoMapa).toHaveBeenCalledWith({
      termo: "amor",
      somenteFalas: false,
      deslocamento: 0,
    });
    expect(r).toMatchObject({ ok: true, somenteFalas: false, deslocamento: 0 });
  });
});

describe("falha do banco (T-03-45): o termo sentinela não aparece em lugar nenhum", () => {
  it("o retorno é o erro geral e o log tem só o contexto, o código e o nome — nunca o termo", async () => {
    // O pior caso: o erro que vem de baixo CARREGA o termo na mensagem (um driver que ecoa a consulta).
    const erro = Object.assign(new Error(`driver diz: ${SENTINELA} de novo ${SENTINELA}`), {
      code: "57P01",
    });
    mocks.buscarNoMapa.mockRejectedValueOnce(erro);
    const espiao = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const r = await buscarNoMapaAction(dadosDe({ termo: SENTINELA }));
      // O retorno não ecoa o termo.
      expect(r).toEqual({ ok: false, erro: "falha" });
      expect(JSON.stringify(r)).not.toContain(SENTINELA);
      // O registro aconteceu uma vez, com o contexto fixo e o código do erro — e sem o termo.
      expect(espiao).toHaveBeenCalledTimes(1);
      const linha = textoDoLog(espiao);
      expect(JSON.parse(linha)).toMatchObject({ contexto: "mapa-buscar", codigo: "57P01" });
      expect(linha).not.toContain(SENTINELA);
      // O termo chegou ao banco SÓ pelo caminho certo: como argumento da consulta.
      expect(mocks.buscarNoMapa).toHaveBeenCalledWith(
        expect.objectContaining({ termo: SENTINELA }),
      );
    } finally {
      espiao.mockRestore();
    }
  });

  it("o caminho feliz não registra nada", async () => {
    const espiao = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      await buscarNoMapaAction(dadosDe({ termo: SENTINELA }));
      expect(espiao).not.toHaveBeenCalled();
    } finally {
      espiao.mockRestore();
    }
  });
});
