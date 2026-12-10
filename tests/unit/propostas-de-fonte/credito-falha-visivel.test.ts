import { beforeEach, describe, expect, it, vi } from "vitest";

// Revisão cruzada (10/12/2026): uma falha de banco ao retirar o crédito era descartada em silêncio e o nome seguia publicado. As três ações do
// crédito (retirar, o Admin remover o pedido, o Admin ligar a tarefa) têm de DEVOLVER a falha para a tela mostrar. O banco falhar é simulado
// só aqui, por dublê; o registro (`registrarErro`) é o real, espiado, e o nome sentinela nunca pode aparecer em nada do que sai.

const NOME_SENTINELA = "Nome Sentinela Secreto";

const mocks = vi.hoisted(() => ({
  exigirSessao: vi.fn(async () => ({ usuario: { id: "00000000-0000-4000-8000-000000000001" } })),
  exigirAdmin: vi.fn(async () => ({ sessao: { id: "00000000-0000-4000-8000-000000000002" } })),
  retirarMeuCredito: vi.fn(),
  zerarCreditoPedido: vi.fn(),
  ligarTarefaAFicha: vi.fn(),
}));

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/navigation", () => ({
  unstable_rethrow: vi.fn(),
  redirect: vi.fn(),
}));
vi.mock("@/modules/identidade/sessao", () => ({
  exigirSessao: mocks.exigirSessao,
  exigirAdmin: mocks.exigirAdmin,
  ROTA_SEGUNDO_FATOR: "/admin/segundo-fator",
}));
vi.mock("@/modules/credito-de-fonte/credito", () => ({
  retirarMeuCredito: mocks.retirarMeuCredito,
  zerarCreditoPedido: mocks.zerarCreditoPedido,
  ligarTarefaAFicha: mocks.ligarTarefaAFicha,
}));

const { retirarCreditoDoFormulario } = await import("@/modules/credito-de-fonte/acoes");
const { ligarTarefaAction, zerarCreditoAction } = await import(
  "@/modules/credito-de-fonte/acoes-admin"
);

const ID = "00000000-0000-4000-8000-0000000000aa";
const formulario = (id: unknown) => {
  const f = new FormData();
  if (id !== undefined) f.set("propostaId", String(id));
  return f;
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("retirar o crédito pelo formulário (Conta)", () => {
  it("falha de banco volta como `erro: falha`, nunca em silêncio, sem o nome em lugar nenhum", async () => {
    mocks.retirarMeuCredito.mockRejectedValue(new Error(`boom ${NOME_SENTINELA}`));
    const r = await retirarCreditoDoFormulario({}, formulario(ID));
    expect(r).toEqual({ erro: "falha" });
    expect(JSON.stringify(r)).not.toContain(NOME_SENTINELA);
    const log = (console.error as unknown as { mock: { calls: unknown[][] } }).mock.calls;
    expect(JSON.stringify(log)).not.toContain(NOME_SENTINELA);
  });

  it("identificador inválido volta como `erro: invalida`", async () => {
    mocks.retirarMeuCredito.mockResolvedValue({ ok: false, motivo: "invalida" });
    expect(await retirarCreditoDoFormulario({}, formulario("nao-e-uuid"))).toEqual({
      erro: "invalida",
    });
  });

  it("sucesso volta vazio (a lista, relida, já não traz o crédito)", async () => {
    mocks.retirarMeuCredito.mockResolvedValue({ ok: true, havia: true });
    expect(await retirarCreditoDoFormulario({ erro: "falha" }, formulario(ID))).toEqual({});
  });
});

describe("as ações do Admin também devolvem a falha", () => {
  it("remover o crédito pedido: falha de banco vira `ok: false, motivo: falha`", async () => {
    mocks.zerarCreditoPedido.mockRejectedValue(new Error("banco fora"));
    expect(await zerarCreditoAction(ID)).toEqual({ ok: false, motivo: "falha" });
  });

  it("ligar a tarefa: exceção vira `ok: false, motivo: falha`; a falha traduzida pelo módulo segue como veio", async () => {
    mocks.ligarTarefaAFicha.mockRejectedValue(new Error("banco fora"));
    expect(await ligarTarefaAction(ID, ID, "uma-ficha")).toEqual({ ok: false, motivo: "falha" });
    mocks.ligarTarefaAFicha.mockResolvedValue({ ok: false, motivo: "falha" });
    expect(await ligarTarefaAction(ID, ID, "uma-ficha")).toEqual({ ok: false, motivo: "falha" });
  });
});
