import { beforeEach, describe, expect, it, vi } from "vitest";

// Plano 06-09 (RET-04; AD6-03, AD6-06): a leitura pública do Admin sobre os Retornos confere `exigirAdmin()` ANTES de qualquer
// consulta. A sessão e o banco (`comAdmin`) são substituídos; o que se prova aqui é a ORDEM (a guarda primeiro) e que, com a
// guarda lançando, o banco nunca é tocado. O filtro fora da lista vira `pendentes`. Texto de teste genérico.

vi.mock("server-only", () => ({}));

const SESSAO_ID = "7d4f2c1e-3a5b-4c8d-9e0f-1a2b3c4d5e6f";

const ordem = vi.hoisted(() => [] as string[]);
const exigirAdmin = vi.hoisted(() => vi.fn());
const comAdmin = vi.hoisted(() => vi.fn());

vi.mock("@/modules/identidade/sessao", () => ({
  exigirAdmin,
  ROTA_SEGUNDO_FATOR: "/admin/segundo-fator",
}));
vi.mock("@/db/com-admin", () => ({ comAdmin }));

const leitura = await import("@/modules/retornos/admin-leitura");

const redirecionamento = (destino: string) =>
  Object.assign(new Error("NEXT_REDIRECT"), { digest: `NEXT_REDIRECT;replace;${destino};307;` });
const naoEncontrada = () =>
  Object.assign(new Error("NEXT_HTTP_ERROR_FALLBACK;404"), {
    digest: "NEXT_HTTP_ERROR_FALLBACK;404",
  });

beforeEach(() => {
  ordem.length = 0;
  exigirAdmin.mockReset();
  comAdmin.mockReset();
  exigirAdmin.mockImplementation(async () => {
    ordem.push("guarda");
    return { sessao: { id: SESSAO_ID } };
  });
  comAdmin.mockImplementation(async (_id: string, fn: (tx: unknown) => Promise<unknown>) => {
    ordem.push("banco");
    return fn({ execute: async () => ({ rows: [] }) });
  });
});

describe("lerFiltro", () => {
  it("aceita só a lista fechada e o resto vira pendentes", () => {
    expect(leitura.FILTROS).toEqual(["pendentes", "acatados", "recusados"]);
    for (const f of leitura.FILTROS) expect(leitura.lerFiltro(f)).toBe(f);
    for (const ruim of [
      undefined,
      null,
      "",
      "qualquer",
      "todas",
      "PENDENTES",
      "aprovadas",
      3,
      ["acatados"],
      {},
    ]) {
      expect(leitura.lerFiltro(ruim)).toBe("pendentes");
    }
  });
});

describe("a guarda vem antes de qualquer consulta", () => {
  it("listarRetornosDoAdmin: guarda, depois banco", async () => {
    await leitura.listarRetornosDoAdmin("acatados", null);
    expect(ordem).toEqual(["guarda", "banco"]);
    expect(comAdmin.mock.calls[0]?.[0]).toBe(SESSAO_ID);
  });

  it("contarRetornosPendentes: guarda, depois banco", async () => {
    const n = await leitura.contarRetornosPendentes();
    expect(ordem).toEqual(["guarda", "banco"]);
    expect(n).toBe(0);
  });

  it.each([
    ["redirecionamento ao segundo fator", redirecionamento("/admin/segundo-fator")],
    ["404 de quem não é Admin", naoEncontrada()],
    ["redirecionamento à entrada", redirecionamento("/entrar?motivo=sessao")],
  ])("com a guarda lançando (%s) o banco nunca é tocado", async (_nome, erro) => {
    exigirAdmin.mockRejectedValue(erro);
    await expect(leitura.listarRetornosDoAdmin("pendentes", null)).rejects.toBe(erro);
    await expect(leitura.contarRetornosPendentes()).rejects.toBe(erro);
    expect(comAdmin).not.toHaveBeenCalled();
  });

  it("controle positivo: sem erro na guarda, o banco é tocado (o espião não é cego)", async () => {
    await leitura.listarRetornosDoAdmin("pendentes", null);
    expect(comAdmin).toHaveBeenCalledTimes(1);
  });
});

// Plano 06-46.1 (D2): a contagem dos TRÊS filtros (UI-SPEC tela 3), com a mesma guarda antes da consulta.
describe("contarRetornosPorFiltro (06-46.1)", () => {
  it("guarda, depois UMA consulta, e devolve as três contagens (zero quando não há linha)", async () => {
    const r = await leitura.contarRetornosPorFiltro();
    expect(ordem).toEqual(["guarda", "banco"]);
    expect(comAdmin).toHaveBeenCalledTimes(1);
    expect(r).toEqual({ pendentes: 0, acatados: 0, recusados: 0 });
  });

  it("lê as três colunas da linha", async () => {
    comAdmin.mockImplementation(async (_id: string, fn: (tx: unknown) => Promise<unknown>) =>
      fn({ execute: async () => ({ rows: [{ pendentes: 4, acatados: 2, recusados: 1 }] }) }),
    );
    expect(await leitura.contarRetornosPorFiltro()).toEqual({
      pendentes: 4,
      acatados: 2,
      recusados: 1,
    });
  });

  it("com a guarda lançando o banco nunca é tocado", async () => {
    const erro = naoEncontrada();
    exigirAdmin.mockRejectedValue(erro);
    await expect(leitura.contarRetornosPorFiltro()).rejects.toBe(erro);
    expect(comAdmin).not.toHaveBeenCalled();
  });
});
