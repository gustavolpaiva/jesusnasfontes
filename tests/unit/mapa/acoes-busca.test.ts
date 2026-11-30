import { readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PaginaDaBuscaDoMapa } from "@/modules/mapa/busca";
import type { AgrupamentoPorLema, ExpansaoDaFamilia } from "@/modules/mapa/grupos-por-lema";

// Server Action da busca do Mapa (plano 03-31, T-03-45, PRIV-04): o termo viaja por POST, é validado por zod,
// tem tamanho limitado, o byte nulo é removido e NUNCA entra em log, erro nem retorno de falha. O módulo da
// busca e a sessão são dublês; o registro (`registrarErro`) é o REAL, espiado no console.error, para a prova
// cobrir o caminho inteiro até a linha de log. O termo sentinela tem espaços e símbolos: não passaria nem pelo
// filtro de código seguro do registro, então qualquer aparição dele é falha do caminho, não do filtro.
//
// Plano 03-32 (MAPA-03, D-12): a ação passa a ler o dicionário (expandirPelaFamilia) ANTES da busca e a
// agrupar por lema (agruparPorLema) DEPOIS, devolvendo `grego` e `semDistincao` na mesma resposta. O acesso ao
// banco do agrupamento (comAcervo) e as funções de grupos-por-lema são dublês: o que se prova aqui é a fiação
// (ordem das chamadas, lexemasExtras na busca, grego só quando há expansão) e que a privacidade do termo não
// mudou.

const mocks = vi.hoisted(() => ({
  exigirSessao: vi.fn(async () => ({})),
  buscarNoMapa: vi.fn(),
  comAcervo: vi.fn(async (fn: (tx: unknown) => unknown, _opcoes?: unknown) => fn({})),
  expandirPelaFamilia: vi.fn(
    async (_tx: unknown, _termo: string): Promise<ExpansaoDaFamilia | null> => null,
  ),
  lemasDosVersiculos: vi.fn(
    async (): Promise<ReadonlyMap<number, readonly string[]>> =>
      new Map<number, readonly string[]>(),
  ),
  ausentesDoGrego: vi.fn(async (): Promise<ReadonlySet<number>> => new Set<number>()),
  agruparPorLema: vi.fn(
    (): AgrupamentoPorLema => ({
      semDistincao: false,
      grupos: [],
      outros: [],
    }),
  ),
}));

vi.mock("@/modules/identidade/sessao", () => ({ exigirSessao: mocks.exigirSessao }));
vi.mock("@/modules/mapa/busca", () => ({ buscarNoMapa: mocks.buscarNoMapa }));
vi.mock("@/db/com-acervo", () => ({ comAcervo: mocks.comAcervo }));
vi.mock("@/modules/mapa/grupos-por-lema", () => ({
  expandirPelaFamilia: mocks.expandirPelaFamilia,
  lemasDosVersiculos: mocks.lemasDosVersiculos,
  ausentesDoGrego: mocks.ausentesDoGrego,
  agruparPorLema: mocks.agruparPorLema,
}));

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
      lexemasExtras: undefined, // palavra fora do dicionário (dublê devolve null): sem expansão
    });
    expect(r).toEqual({
      ok: true,
      termo: "amor",
      somenteFalas: true,
      deslocamento: 20,
      ...PAGINA,
      totalVersiculos: 3,
      totalPassagens: 2,
      grego: null,
      semDistincao: true,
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
      lexemasExtras: undefined,
    });
    expect(r).toMatchObject({
      ok: true,
      somenteFalas: false,
      deslocamento: 0,
      grego: null,
      semDistincao: true,
    });
  });
});

describe("agrupamento pelo grego (plano 03-32, D-12)", () => {
  it("palavra no dicionário: expande ANTES da busca (lexemasExtras) e agrupa DEPOIS, numa resposta só", async () => {
    const candidato = { lema: "lema-interno", transliteracao: "agape", glosaPt: "amar" };
    mocks.expandirPelaFamilia.mockResolvedValueOnce({
      lexemas: ["amas", "amor"],
      candidatos: [candidato],
    });
    mocks.buscarNoMapa.mockResolvedValueOnce({
      ...PAGINA,
      passagens: [
        {
          pericopeId: null,
          titulo: null,
          tituloPropostoPorIa: false,
          inicio: 43021015,
          fim: 43021016,
          versiculos: [
            { chave: 43021015, texto: "t1", fala: "nao" as const },
            { chave: 43021016, texto: "t2", fala: "jesus" as const },
          ],
        },
      ],
      totalVersiculos: 2,
      totalPassagens: 1,
    });
    const grupo = {
      id: "0123456789abcdef",
      transliteracao: "agape",
      glosaPt: "amar",
      origem: "associacao-de-palavra" as const,
      versiculos: [{ chave: 43021015, tambemEm: [] }],
    };
    mocks.lemasDosVersiculos.mockResolvedValueOnce(new Map([[43021015, ["lema-interno"]]]));
    mocks.ausentesDoGrego.mockResolvedValueOnce(new Set([43021016]));
    mocks.agruparPorLema.mockReturnValueOnce({
      semDistincao: false,
      grupos: [grupo],
      outros: [{ chave: 43021016, nota: "sem-grego-critico" as const }],
    });

    const r = await buscarNoMapaAction(dadosDe({ termo: "amor" }));

    // A expansão roda ANTES da busca, e a busca recebe os lexemas da família.
    expect(mocks.expandirPelaFamilia).toHaveBeenCalledWith({}, "amor");
    const ordemExpansao = mocks.expandirPelaFamilia.mock.invocationCallOrder[0] ?? 0;
    const ordemBusca = mocks.buscarNoMapa.mock.invocationCallOrder[0] ?? 0;
    expect(ordemExpansao).toBeLessThan(ordemBusca);
    expect(mocks.buscarNoMapa).toHaveBeenCalledWith({
      termo: "amor",
      somenteFalas: false,
      deslocamento: 0,
      lexemasExtras: ["amas", "amor"],
    });
    // O agrupamento roda DEPOIS, sobre os versículos da página, com os mesmos candidatos.
    expect(mocks.lemasDosVersiculos).toHaveBeenCalledWith({}, [43021015, 43021016], [candidato]);
    expect(mocks.ausentesDoGrego).toHaveBeenCalledWith({}, [43021015, 43021016]);
    expect(mocks.agruparPorLema).toHaveBeenCalledWith({
      versiculos: [43021015, 43021016],
      lemasPorVersiculo: new Map([[43021015, ["lema-interno"]]]),
      candidatos: [candidato],
      ausentes: new Set([43021016]),
    });
    expect(r).toMatchObject({
      ok: true,
      grego: { grupos: [grupo], outros: [{ chave: 43021016, nota: "sem-grego-critico" }] },
      semDistincao: false,
    });
  });

  it("as leituras novas rodam em leitura repetível (instantaneo) e o agrupamento vem depois da busca", async () => {
    mocks.expandirPelaFamilia.mockResolvedValueOnce({ lexemas: ["amor"], candidatos: [] });
    await buscarNoMapaAction(dadosDe({ termo: "amor" }));
    for (const chamada of mocks.comAcervo.mock.calls) {
      expect(chamada[1]).toEqual({ instantaneo: true });
    }
    const ordemBusca = mocks.buscarNoMapa.mock.invocationCallOrder[0] ?? 0;
    const ordemAgrupa = mocks.agruparPorLema.mock.invocationCallOrder[0] ?? 0;
    expect(ordemBusca).toBeLessThan(ordemAgrupa);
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
