import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

// As duas ações das telas do dado pessoal do Assistente (plano 04-27; ASST-14, ASST-15; T-04-75, T-04-76): aceitar o aviso e apagar o próprio
// histórico. A sessão, o banco e o registro são dublês: o que se prova é a fiação, a ordem e o que NÃO chega ao banco. O id do Estudante vem
// SÓ da sessão (um campo `estudanteId` forjado no formulário nunca é lido), o aceite só vale para a versão ATUAL do texto e nenhuma falha
// devolve nem registra o texto do erro.

const SESSAO = "00000000-0000-4000-8000-0000000000aa";
const FORJADO = "00000000-0000-4000-8000-0000000000ff";
const CANARIO = "CANARIO-ERRO-04-27";

const mocks = vi.hoisted(() => ({
  exigirSessao: vi.fn(),
  registrarConsentimento: vi.fn(),
  apagarHistorico: vi.fn(),
  registrarErro: vi.fn(),
}));

vi.mock("@/modules/identidade/sessao", () => ({ exigirSessao: mocks.exigirSessao }));
vi.mock("@/modules/assistente/consentimento-assistente", () => ({
  registrarConsentimento: mocks.registrarConsentimento,
}));
vi.mock("@/modules/assistente/historico", () => ({ apagarHistorico: mocks.apagarHistorico }));
vi.mock("@/lib/registro", () => ({ registrarErro: mocks.registrarErro }));

import {
  aceitarConsentimentoDoAssistente,
  apagarHistoricoDoAssistente,
} from "@/modules/assistente/acoes-consentimento-historico";
import { VERSAO_DO_CONSENTIMENTO } from "@/modules/assistente/texto-de-consentimento";

const formulario = (campos: Record<string, string>): FormData => {
  const f = new FormData();
  for (const [k, v] of Object.entries(campos)) f.set(k, v);
  return f;
};

beforeEach(() => {
  for (const m of Object.values(mocks)) m.mockReset();
  mocks.exigirSessao.mockResolvedValue({ usuario: { id: SESSAO } });
  mocks.registrarConsentimento.mockResolvedValue(undefined);
  mocks.apagarHistorico.mockResolvedValue(3);
});

describe("aceitarConsentimentoDoAssistente", () => {
  it("com a versão atual grava o aceite do Estudante DA SESSÃO e devolve só { ok: true }", async () => {
    const r = await aceitarConsentimentoDoAssistente(
      formulario({ versao: VERSAO_DO_CONSENTIMENTO }),
    );
    expect(r).toEqual({ ok: true });
    expect(mocks.registrarConsentimento).toHaveBeenCalledTimes(1);
    expect(mocks.registrarConsentimento).toHaveBeenCalledWith(SESSAO);
  });

  it("usa a guarda COMPLETA da sessão (aviso da plataforma primeiro) e a chama antes de gravar", async () => {
    await aceitarConsentimentoDoAssistente(formulario({ versao: VERSAO_DO_CONSENTIMENTO }));
    expect(mocks.exigirSessao).toHaveBeenCalledTimes(1);
    expect(mocks.exigirSessao.mock.calls[0]).toEqual([]);
    expect(mocks.exigirSessao.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.registrarConsentimento.mock.invocationCallOrder[0] ?? 0,
    );
  });

  it("um campo de id no formulário é IGNORADO: o aceite é de quem está na sessão", async () => {
    await aceitarConsentimentoDoAssistente(
      formulario({
        versao: VERSAO_DO_CONSENTIMENTO,
        estudanteId: FORJADO,
        estudante_id: FORJADO,
        id: FORJADO,
        usuario: FORJADO,
      }),
    );
    expect(mocks.registrarConsentimento).toHaveBeenCalledTimes(1);
    expect(mocks.registrarConsentimento).toHaveBeenCalledWith(SESSAO);
    expect(JSON.stringify(mocks.registrarConsentimento.mock.calls)).not.toContain(FORJADO);
  });

  it("versão antiga, vazia, de outro texto ou ausente é recusada e nada é gravado", async () => {
    for (const versao of ["provisorio-0", "", " provisorio-1", "PROVISORIO-1", "provisorio-1\n"]) {
      const r = await aceitarConsentimentoDoAssistente(formulario({ versao }));
      expect(r).toEqual({ ok: false, erro: "aviso-mudou" });
    }
    expect(await aceitarConsentimentoDoAssistente(new FormData())).toEqual({
      ok: false,
      erro: "aviso-mudou",
    });
    expect(mocks.registrarConsentimento).not.toHaveBeenCalled();
  });

  it("a versão que não é texto (arquivo no formulário) é recusada", async () => {
    const f = new FormData();
    f.set("versao", new File(["x"], VERSAO_DO_CONSENTIMENTO));
    expect(await aceitarConsentimentoDoAssistente(f)).toEqual({ ok: false, erro: "aviso-mudou" });
    expect(mocks.registrarConsentimento).not.toHaveBeenCalled();
  });

  it("o que não é FormData devolve falha sem tocar no banco", async () => {
    const r = await aceitarConsentimentoDoAssistente(undefined as unknown as FormData);
    expect(r).toEqual({ ok: false, erro: "falha" });
    expect(mocks.registrarConsentimento).not.toHaveBeenCalled();
  });

  it("sem sessão a ação lança o redirecionamento de sempre e não grava nem lê o formulário", async () => {
    mocks.exigirSessao.mockRejectedValueOnce(new Error("NEXT_REDIRECT:/entrar?motivo=sessao"));
    await expect(
      aceitarConsentimentoDoAssistente(formulario({ versao: VERSAO_DO_CONSENTIMENTO })),
    ).rejects.toThrow("NEXT_REDIRECT:/entrar?motivo=sessao");
    expect(mocks.registrarConsentimento).not.toHaveBeenCalled();
  });

  it("falha de banco: texto fixo no retorno, só contexto e classe no registro, nunca o texto do erro", async () => {
    mocks.registrarConsentimento.mockRejectedValueOnce(new Error(`falha com ${CANARIO}`));
    const r = await aceitarConsentimentoDoAssistente(
      formulario({ versao: VERSAO_DO_CONSENTIMENTO }),
    );
    expect(r).toEqual({ ok: false, erro: "falha" });
    expect(JSON.stringify(r)).not.toContain(CANARIO);
    expect(mocks.registrarErro).toHaveBeenCalledTimes(1);
    expect(mocks.registrarErro.mock.calls[0]?.[0]).toBe("assistente-consentimento-aceitar");
  });
});

describe("apagarHistoricoDoAssistente", () => {
  it("apaga o histórico do Estudante DA SESSÃO e devolve a contagem", async () => {
    const r = await apagarHistoricoDoAssistente();
    expect(r).toEqual({ ok: true, apagadas: 3 });
    expect(mocks.apagarHistorico).toHaveBeenCalledTimes(1);
    expect(mocks.apagarHistorico).toHaveBeenCalledWith(SESSAO);
  });

  it("a ação não recebe argumento algum: não há campo de id para forjar", async () => {
    expect(apagarHistoricoDoAssistente.length).toBe(0);
    await (apagarHistoricoDoAssistente as (...a: unknown[]) => Promise<unknown>)(
      formulario({ estudanteId: FORJADO }),
      FORJADO,
    );
    expect(mocks.apagarHistorico).toHaveBeenCalledWith(SESSAO);
    expect(JSON.stringify(mocks.apagarHistorico.mock.calls)).not.toContain(FORJADO);
  });

  it("autentica sem exigir o aviso da plataforma (apagar o dado é direito de quem ainda não aceitou) e antes de apagar", async () => {
    await apagarHistoricoDoAssistente();
    expect(mocks.exigirSessao).toHaveBeenCalledTimes(1);
    expect(mocks.exigirSessao.mock.calls[0]).toEqual([{ exigirConsentimento: false }]);
    expect(mocks.exigirSessao.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.apagarHistorico.mock.invocationCallOrder[0] ?? 0,
    );
  });

  it("sem sessão lança o redirecionamento e não apaga nada", async () => {
    mocks.exigirSessao.mockRejectedValueOnce(new Error("NEXT_REDIRECT:/entrar?motivo=sessao"));
    await expect(apagarHistoricoDoAssistente()).rejects.toThrow("NEXT_REDIRECT");
    expect(mocks.apagarHistorico).not.toHaveBeenCalled();
  });

  it("histórico já vazio devolve zero apagadas (não é erro)", async () => {
    mocks.apagarHistorico.mockResolvedValueOnce(0);
    expect(await apagarHistoricoDoAssistente()).toEqual({ ok: true, apagadas: 0 });
  });

  it("falha de banco: texto fixo no retorno, só contexto e classe no registro, nunca o texto do erro", async () => {
    mocks.apagarHistorico.mockRejectedValueOnce(new Error(`falha com ${CANARIO}`));
    const r = await apagarHistoricoDoAssistente();
    expect(r).toEqual({ ok: false, erro: "servidor" });
    expect(JSON.stringify(r)).not.toContain(CANARIO);
    expect(mocks.registrarErro).toHaveBeenCalledTimes(1);
    expect(mocks.registrarErro.mock.calls[0]?.[0]).toBe("assistente-historico-apagar");
  });
});

describe("o arquivo das ações (estrutura)", () => {
  const fonte = readFileSync(
    join(
      __dirname,
      "..",
      "..",
      "..",
      "src",
      "modules",
      "assistente",
      "acoes-consentimento-historico.ts",
    ),
    "utf8",
  );

  it('é "use server" e só exporta as duas ações (e tipos)', () => {
    expect(fonte.trimStart().startsWith('"use server"')).toBe(true);
    const exportadas = [...fonte.matchAll(/^export\s+(?!type\b)(?:async\s+)?(\w+)\s+(\w+)/gm)].map(
      (m) => `${m[1]} ${m[2]}`,
    );
    expect(exportadas.sort()).toEqual([
      "function aceitarConsentimentoDoAssistente",
      "function apagarHistoricoDoAssistente",
    ]);
  });

  it("do formulário só se lê a `versao`; nenhum id de Estudante", () => {
    const chaves = [...fonte.matchAll(/\.get\(\s*["']([^"']+)["']\s*\)/g)].map((m) => m[1]);
    expect(chaves).toEqual(["versao"]);
  });
});
