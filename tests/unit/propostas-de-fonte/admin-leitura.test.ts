import { beforeEach, describe, expect, it, vi } from "vitest";

// Plano 05-11 (PROP-03; T-05-32): a leitura pública do Admin sobre as Propostas confere `exigirAdmin()` ANTES de qualquer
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

const leitura = await import("@/modules/propostas-de-fonte/admin-leitura");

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
    expect(leitura.FILTROS).toEqual(["pendentes", "aprovadas", "recusadas"]);
    for (const f of leitura.FILTROS) expect(leitura.lerFiltro(f)).toBe(f);
    for (const ruim of [undefined, null, "", "todas", "PENDENTES", 3, ["aprovadas"], {}]) {
      expect(leitura.lerFiltro(ruim)).toBe("pendentes");
    }
  });
});

describe("a guarda vem antes de qualquer consulta", () => {
  it("listarPropostasDoAdmin: guarda, depois banco", async () => {
    await leitura.listarPropostasDoAdmin("aprovadas", null);
    expect(ordem).toEqual(["guarda", "banco"]);
    expect(comAdmin.mock.calls[0]?.[0]).toBe(SESSAO_ID);
  });

  it("contarPropostasDeFontePendentesDoAdmin: guarda, depois banco", async () => {
    const n = await leitura.contarPropostasDeFontePendentesDoAdmin();
    expect(ordem).toEqual(["guarda", "banco"]);
    expect(n).toBe(0);
  });

  it.each([
    ["redirecionamento ao segundo fator", redirecionamento("/admin/segundo-fator")],
    ["404 de quem não é Admin", naoEncontrada()],
    ["redirecionamento à entrada", redirecionamento("/entrar?motivo=sessao")],
  ])("com a guarda lançando (%s) o banco nunca é tocado", async (_nome, erro) => {
    exigirAdmin.mockRejectedValue(erro);
    await expect(leitura.listarPropostasDoAdmin("pendentes", null)).rejects.toBe(erro);
    await expect(leitura.contarPropostasDeFontePendentesDoAdmin()).rejects.toBe(erro);
    expect(comAdmin).not.toHaveBeenCalled();
  });
});
