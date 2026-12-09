import { beforeEach, describe, expect, it, vi } from "vitest";

// A guarda de sessão com a moderação do cadastro aberto (06-32, AD6-28). Tudo que toca rede, banco
// e Next é substituído; o que se prova é a ORDEM das guardas e que conta de origem Admin não muda.
vi.mock("server-only", () => ({}));
vi.mock("react", () => ({ cache: <T>(f: T) => f }));

const h = vi.hoisted(() => ({
  getSession: vi.fn(),
  situacao: vi.fn(),
  verificada: vi.fn(),
  consentiu: vi.fn(),
  apagar: vi.fn(),
  registrar: vi.fn(),
}));

vi.mock("next/headers", () => ({
  headers: async () => new Headers(),
  cookies: async () => ({ getAll: () => [] }),
}));
vi.mock("next/navigation", () => ({
  redirect: (url: string) => {
    throw new Error(`REDIRECT:${url}`);
  },
  notFound: () => {
    throw new Error("NOTFOUND");
  },
}));
vi.mock("@/lib/auth", () => ({ obterAuth: () => ({ api: { getSession: h.getSession } }) }));
vi.mock("@/lib/registro", () => ({ registrarErro: h.registrar }));
vi.mock("@/db/cliente", () => ({
  obterDb: () => ({ delete: () => ({ where: h.apagar }) }),
}));
vi.mock("@/db/schema/entrada", () => ({ sessao: { id: "id" } }));
vi.mock("drizzle-orm", () => ({ eq: () => ({}) }));
vi.mock("@/modules/privacidade/consentimento", () => ({ temConsentimentoAtual: h.consentiu }));
vi.mock("@/modules/identidade/convite", () => ({ situacaoDoConvite: h.situacao }));
vi.mock("@/modules/identidade/sessao-mfa", () => ({ sessaoVerificada: h.verificada }));
vi.mock("@/modules/identidade/entrada", () => ({ sair: vi.fn() }));

import {
  exigirAdmin,
  exigirPrimeiroFatorDeAdmin,
  exigirSessao,
  exigirSessaoEmAnalise,
  lerSessao,
} from "@/modules/identidade/sessao";

function auth(papel: "admin" | "estudante") {
  h.getSession.mockResolvedValue({
    user: { id: "u1", email: "a@b.com", role: papel },
    session: { id: "s1", createdAt: new Date(0) },
  });
}
const ativa = { ativo: true, emAnalise: false };
const analise = { ativo: true, emAnalise: true };

async function destino(f: () => Promise<unknown>): Promise<string> {
  try {
    await f();
    return "PASSA";
  } catch (e) {
    return (e as Error).message;
  }
}

beforeEach(() => {
  vi.resetAllMocks();
  h.apagar.mockResolvedValue(undefined);
  h.verificada.mockResolvedValue(true);
  h.consentiu.mockResolvedValue(true);
});

describe("lerSessao", () => {
  it("sem sessão devolve null e não consulta o convite", async () => {
    h.getSession.mockResolvedValue(null);
    expect(await lerSessao()).toBeNull();
    expect(h.situacao).not.toHaveBeenCalled();
  });

  it("convite inativo apaga a sessão que sobrou e devolve null", async () => {
    auth("estudante");
    h.situacao.mockResolvedValue({ ativo: false, emAnalise: false });
    expect(await lerSessao()).toBeNull();
    expect(h.apagar).toHaveBeenCalledTimes(1);
  });

  it("faz UMA leitura de convite por chamada e carrega emAnalise", async () => {
    auth("estudante");
    h.situacao.mockResolvedValue(analise);
    const s = await lerSessao();
    expect(h.situacao).toHaveBeenCalledTimes(1);
    expect(s?.emAnalise).toBe(true);
  });

  it("falha fechada: resposta sem emAnalise booleano conta como em análise", async () => {
    auth("estudante");
    h.situacao.mockResolvedValue({ ativo: true });
    expect((await lerSessao())?.emAnalise).toBe(true);
  });

  it("falha fechada: erro na leitura do convite propaga e não devolve sessão", async () => {
    auth("estudante");
    h.situacao.mockRejectedValue(new Error("banco"));
    await expect(lerSessao()).rejects.toThrow("banco");
  });

  it("conta de origem Admin: emAnalise false e nada mais muda (controle de equivalência)", async () => {
    auth("admin");
    h.situacao.mockResolvedValue(ativa);
    const s = await lerSessao();
    expect(s).toEqual({
      usuario: { id: "u1", email: "a@b.com", papel: "admin" },
      sessao: { id: "s1", criadaEm: new Date(0) },
      segundoFatorVerificado: true,
      emAnalise: false,
    });
    expect(h.apagar).not.toHaveBeenCalled();
  });
});

describe("exigirSessao", () => {
  it("sem sessão → entrada", async () => {
    h.getSession.mockResolvedValue(null);
    expect(await destino(() => exigirSessao())).toBe("REDIRECT:/entrar?motivo=sessao");
  });

  it("convite inativo → entrada", async () => {
    auth("estudante");
    h.situacao.mockResolvedValue({ ativo: false, emAnalise: false });
    expect(await destino(() => exigirSessao())).toBe("REDIRECT:/entrar?motivo=sessao");
  });

  it("em análise sem consentimento → /conta/em-analise, antes do consentimento", async () => {
    auth("estudante");
    h.situacao.mockResolvedValue(analise);
    h.consentiu.mockResolvedValue(false);
    expect(await destino(() => exigirSessao())).toBe("REDIRECT:/conta/em-analise");
    expect(h.consentiu).not.toHaveBeenCalled();
  });

  it("em análise vai à análise mesmo com consentimento dispensado", async () => {
    auth("estudante");
    h.situacao.mockResolvedValue(analise);
    expect(await destino(() => exigirSessao({ exigirConsentimento: false }))).toBe(
      "REDIRECT:/conta/em-analise",
    );
  });

  it("aprovada sem consentimento → consentimento (controle negativo)", async () => {
    auth("estudante");
    h.situacao.mockResolvedValue(ativa);
    h.consentiu.mockResolvedValue(false);
    expect(await destino(() => exigirSessao())).toBe("REDIRECT:/privacidade/aceitar");
  });

  it("aprovada com consentimento passa", async () => {
    auth("estudante");
    h.situacao.mockResolvedValue(ativa);
    expect(await destino(() => exigirSessao())).toBe("PASSA");
  });

  it("Admin sem segundo fator → segundo fator", async () => {
    auth("admin");
    h.situacao.mockResolvedValue(ativa);
    h.verificada.mockResolvedValue(false);
    expect(await destino(() => exigirSessao())).toBe("REDIRECT:/admin/segundo-fator");
  });

  it("Admin com segundo fator e sem consentimento → consentimento; com tudo passa", async () => {
    auth("admin");
    h.situacao.mockResolvedValue(ativa);
    h.consentiu.mockResolvedValue(false);
    expect(await destino(() => exigirSessao())).toBe("REDIRECT:/privacidade/aceitar");
    h.consentiu.mockResolvedValue(true);
    expect(await destino(() => exigirSessao())).toBe("PASSA");
  });
});

describe("exigirAdmin e exigirPrimeiroFatorDeAdmin", () => {
  it("Estudante em análise → 404 (antes de qualquer redirecionamento)", async () => {
    auth("estudante");
    h.situacao.mockResolvedValue(analise);
    expect(await destino(() => exigirAdmin())).toBe("NOTFOUND");
    expect(await destino(() => exigirPrimeiroFatorDeAdmin())).toBe("NOTFOUND");
  });

  it("Estudante aprovado → 404 (como hoje)", async () => {
    auth("estudante");
    h.situacao.mockResolvedValue(ativa);
    expect(await destino(() => exigirAdmin())).toBe("NOTFOUND");
    expect(await destino(() => exigirPrimeiroFatorDeAdmin())).toBe("NOTFOUND");
  });

  it("Admin: ordem inalterada (segundo fator, consentimento, passa)", async () => {
    auth("admin");
    h.situacao.mockResolvedValue(ativa);
    h.verificada.mockResolvedValue(false);
    expect(await destino(() => exigirAdmin())).toBe("REDIRECT:/admin/segundo-fator");
    expect(await destino(() => exigirPrimeiroFatorDeAdmin())).toBe("PASSA");
    h.verificada.mockResolvedValue(true);
    h.consentiu.mockResolvedValue(false);
    expect(await destino(() => exigirAdmin())).toBe("REDIRECT:/privacidade/aceitar");
    h.consentiu.mockResolvedValue(true);
    expect(await destino(() => exigirAdmin())).toBe("PASSA");
  });

  it("sem sessão → entrada", async () => {
    h.getSession.mockResolvedValue(null);
    expect(await destino(() => exigirAdmin())).toBe("REDIRECT:/entrar?motivo=sessao");
    expect(await destino(() => exigirPrimeiroFatorDeAdmin())).toBe(
      "REDIRECT:/entrar?motivo=sessao",
    );
  });
});

describe("exigirSessaoEmAnalise", () => {
  it("em análise devolve a sessão sem pedir consentimento nem segundo fator", async () => {
    auth("estudante");
    h.situacao.mockResolvedValue(analise);
    h.consentiu.mockResolvedValue(false);
    const s = await exigirSessaoEmAnalise();
    expect(s.emAnalise).toBe(true);
    expect(h.consentiu).not.toHaveBeenCalled();
  });

  it("aprovada → /trilhas", async () => {
    auth("estudante");
    h.situacao.mockResolvedValue(ativa);
    expect(await destino(() => exigirSessaoEmAnalise())).toBe("REDIRECT:/trilhas");
  });

  it("Admin → /trilhas", async () => {
    auth("admin");
    h.situacao.mockResolvedValue(ativa);
    expect(await destino(() => exigirSessaoEmAnalise())).toBe("REDIRECT:/trilhas");
  });

  it("sem sessão → entrada", async () => {
    h.getSession.mockResolvedValue(null);
    expect(await destino(() => exigirSessaoEmAnalise())).toBe("REDIRECT:/entrar?motivo=sessao");
  });
});
