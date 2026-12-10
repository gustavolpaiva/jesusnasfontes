import { beforeEach, describe, expect, it, vi } from "vitest";
import { CAMPO_DA_ARMADILHA, CAMPO_DA_FICHA, conferirHumano, emitirFicha } from "@/lib/humano";

// Verificação de humano nas duas ações públicas que pedem e-mail: o cadastro aberto (`pedirCadastro`) e o pedido de acesso (`pedirEntrada`, `/entrar`).
// Recusa genérica: o e-mail digitado volta, e nada toca o limite, o convite nem o envio de e-mail. A verificação roda de verdade (HMAC, segredo de teste).

vi.stubEnv("BETTER_AUTH_SECRET", "teste-".repeat(8));

const cadastroAberto = vi.hoisted(() => vi.fn());
const cadastrar = vi.hoisted(() => vi.fn());
const darAcesso = vi.hoisted(() => vi.fn());
const consumirLimite = vi.hoisted(() => vi.fn());
const registrarErro = vi.hoisted(() => vi.fn());

vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("NEXT_NOT_FOUND");
  },
  redirect: vi.fn(),
}));
vi.mock("@/lib/registro", () => ({ registrarErro }));
vi.mock("@/modules/identidade/cadastro-aberto/chave", () => ({ cadastroAberto }));
vi.mock("@/modules/identidade/cadastro-aberto/cadastrar", () => ({ cadastrar }));
vi.mock("@/modules/identidade/acesso", () => ({ darAcesso }));
vi.mock("@/modules/identidade/convite", () => ({}));
vi.mock("@/modules/identidade/limite", () => ({
  chaveDe: (a: string, b: string) => `${a}:${b}`,
  chaveFalhasDoCodigo: () => "x",
  consumirLimite,
  ipDe: () => "ip",
  LIMITES: {
    pedidoPorIp: { maximo: 5, janela: 60 },
    pedidoPorEmail: { maximo: 3, janela: 600 },
    codigoPorIp: { maximo: 10, janela: 600 },
  },
  reservarPalpite: vi.fn(),
}));
vi.mock("@/lib/auth", () => ({ obterAuth: vi.fn() }));
vi.mock("@/db/cliente", () => ({ obterDb: vi.fn() }));

const { pedirCadastro } = await import("@/modules/identidade/cadastro-aberto/acoes");
const { pedirEntrada, reenviarAcesso } = await import("@/modules/identidade/entrada");

const EMAIL = "pessoa@exemplo.invalid";

function formulario(
  escopo: string,
  extra: Record<string, string | undefined> = {},
  idadeMs = 10_000,
): FormData {
  const f = new FormData();
  f.set("email", EMAIL);
  f.set(CAMPO_DA_ARMADILHA, "");
  f.set(CAMPO_DA_FICHA, emitirFicha(escopo, { agora: Date.now() - idadeMs }));
  for (const [k, v] of Object.entries(extra)) {
    if (v === undefined) f.delete(k);
    else f.set(k, v);
  }
  return f;
}

beforeEach(() => {
  vi.clearAllMocks();
  cadastroAberto.mockResolvedValue(true);
  cadastrar.mockResolvedValue(undefined);
  darAcesso.mockResolvedValue(undefined);
  consumirLimite.mockResolvedValue({ permitido: true });
});

const RECUSAS: ReadonlyArray<[string, (escopo: string) => FormData]> = [
  ["armadilha preenchida", (e) => formulario(e, { [CAMPO_DA_ARMADILHA]: "http://spam.example" })],
  ["sem a ficha", (e) => formulario(e, { [CAMPO_DA_FICHA]: undefined })],
  [
    "ficha forjada",
    (e) => formulario(e, { [CAMPO_DA_FICHA]: `${Date.now() - 60_000}.${"0".repeat(64)}` }),
  ],
  ["ficha de outro formulário", (e) => formulario(e === "cadastro" ? "entrar" : "cadastro")],
  ["ficha nova demais (1 s)", (e) => formulario(e, {}, 1_000)],
  ["ficha vencida (3 h)", (e) => formulario(e, {}, 3 * 60 * 60 * 1000)],
];

/**
 * A ficha que a recusa devolve tira a pessoa do laço da ficha vencida: vale no reenvio (depois do mínimo), só no formulário de onde veio,
 * e é NOVA (recém-emitida: ainda não vale agora, antes do mínimo).
 */
function fichaNovaValeParaReenviar(r: unknown, escopo: "cadastro" | "entrar"): boolean {
  const ficha = (r as { fichaNova?: string }).fichaNova;
  const depois = { agora: Date.now() + 5_000 };
  const outro = escopo === "cadastro" ? "entrar" : "cadastro";
  return (
    conferirHumano({ armadilha: "", ficha }, escopo, depois).ok &&
    !conferirHumano({ armadilha: "", ficha }, outro, depois).ok &&
    !conferirHumano({ armadilha: "", ficha }, escopo, { agora: Date.now() }).ok
  );
}

describe("cadastro aberto: pedirCadastro", () => {
  it("controle positivo: armadilha vazia e ficha válida seguem para o cadastro", async () => {
    await expect(
      pedirCadastro({ etapa: "email", emailDigitado: "" }, formulario("cadastro")),
    ).resolves.toEqual({ etapa: "enviado" });
    expect(cadastrar).toHaveBeenCalledTimes(1);
  });

  it.each(RECUSAS)(
    "%s: recusa genérica, o e-mail volta e nada é cadastrado",
    async (_n, montar) => {
      const r = await pedirCadastro({ etapa: "email", emailDigitado: "" }, montar("cadastro"));
      expect(r).toEqual({
        etapa: "email",
        emailDigitado: EMAIL,
        erro: "humano",
        fichaNova: expect.stringMatching(/^\d{10,15}\.[0-9a-f]{64}$/),
      });
      expect(fichaNovaValeParaReenviar(r, "cadastro")).toBe(true);
      expect(cadastrar).not.toHaveBeenCalled();
      expect(registrarErro).not.toHaveBeenCalled();
    },
  );

  it("a chave fechada continua antes de tudo: 404, mesmo com a armadilha preenchida", async () => {
    cadastroAberto.mockResolvedValue(false);
    await expect(
      pedirCadastro(
        { etapa: "email", emailDigitado: "" },
        formulario("cadastro", { [CAMPO_DA_ARMADILHA]: "x" }),
      ),
    ).rejects.toThrow("NEXT_NOT_FOUND");
  });
});

describe("pedido de acesso: pedirEntrada (/entrar)", () => {
  it("controle positivo: armadilha vazia e ficha válida seguem para o limite e o envio", async () => {
    const r = await pedirEntrada({ etapa: "email", emailDigitado: "" }, formulario("entrar"));
    expect(r).toMatchObject({ etapa: "verifique" });
    expect(darAcesso).toHaveBeenCalledTimes(1);
  });

  it.each(RECUSAS)(
    "%s: recusa genérica, o e-mail volta e nada é enviado nem contado",
    async (_n, montar) => {
      const r = await pedirEntrada({ etapa: "email", emailDigitado: "" }, montar("entrar"));
      expect(r).toEqual({
        etapa: "email",
        emailDigitado: EMAIL,
        erro: "humano",
        fichaNova: expect.stringMatching(/^\d{10,15}\.[0-9a-f]{64}$/),
      });
      expect(fichaNovaValeParaReenviar(r, "entrar")).toBe(true);
      expect(darAcesso).not.toHaveBeenCalled();
      expect(consumirLimite).not.toHaveBeenCalled();
      expect(registrarErro).not.toHaveBeenCalled();
    },
  );

  it("a recusa de humano vale mesmo com e-mail vazio (sem ficha não há tentativa)", async () => {
    const f = formulario("entrar", { email: "", [CAMPO_DA_ARMADILHA]: "x" });
    const r = await pedirEntrada({ etapa: "email", emailDigitado: "" }, f);
    expect(r).toMatchObject({ etapa: "email", erro: "humano" });
  });
});

// Falha MÉDIA da revisão final (Codex, 10/12/2026): o reenvio do link na etapa do código não passava pela verificação de humano.
describe("reenvio do link na etapa do código: reenviarAcesso (/entrar)", () => {
  it("controle positivo: armadilha vazia e ficha válida seguem para o limite e o envio", async () => {
    const r = await reenviarAcesso({ rodada: 0 }, formulario("entrar"));
    expect(r).toEqual({ rodada: 1, resultado: "reenviado" });
    expect(darAcesso).toHaveBeenCalledTimes(1);
  });

  it.each(RECUSAS)(
    "%s: recusa genérica com ficha nova, e nada é enviado nem contado",
    async (_n, montar) => {
      const r = await reenviarAcesso({ rodada: 0 }, montar("entrar"));
      expect(r).toEqual({
        rodada: 1,
        resultado: "humano",
        fichaNova: expect.stringMatching(/^\d{10,15}\.[0-9a-f]{64}$/),
      });
      expect(fichaNovaValeParaReenviar(r, "entrar")).toBe(true);
      expect(darAcesso).not.toHaveBeenCalled();
      expect(consumirLimite).not.toHaveBeenCalled();
      expect(registrarErro).not.toHaveBeenCalled();
    },
  );

  it("a resposta é a mesma para e-mail com e sem conta: nada depende do convite", async () => {
    const a = await reenviarAcesso(
      { rodada: 0 },
      formulario("entrar", { email: "a@exemplo.invalid" }),
    );
    const b = await reenviarAcesso(
      { rodada: 0 },
      formulario("entrar", { email: "b@exemplo.invalid" }),
    );
    expect(a).toEqual(b);
  });
});
