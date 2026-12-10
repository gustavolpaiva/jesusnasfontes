import { describe, expect, it, vi } from "vitest";
import {
  LimiteBase,
  type Queda,
  valorDe,
} from "../../../src/components/formulario/limite-de-queda";

// 06-51: o limite local de queda de rede dos formulários públicos. A rejeição da Server Action (rede, 503) vira estado "caiu" e o formulário
// é remontado com o que a pessoa tinha enviado; redirecionamento e "não encontrado" do Next sobem; sem rejeição o filho recebe `null`.
// A remontagem de verdade (POST abortado, em navegador) está nos e2e de `/entrar`, `/cadastro` e do segundo fator.
const queda: Queda = { quem: "email", campos: { email: { email: "a@b.invalid" } } };

function montar(estado: ReturnType<typeof LimiteBase.getDerivedStateFromError> | null) {
  const filho = vi.fn(() => "formulario");
  const limite = new LimiteBase({ children: filho, lerQueda: () => queda });
  if (estado) limite.state = estado;
  return { limite, filho };
}

describe("LimiteBase", () => {
  it("controle positivo: sem rejeição o filho é renderizado intacto, sem queda", () => {
    const { limite, filho } = montar(null);
    expect(limite.render()).toBe("formulario");
    expect(filho).toHaveBeenCalledWith(null);
  });

  it("a rejeição por transporte vira estado de queda e o filho volta com o que foi enviado", () => {
    const estado = LimiteBase.getDerivedStateFromError(new TypeError("Failed to fetch"));
    expect(estado).toEqual({ caiu: true, sinal: null });
    const { limite, filho } = montar(estado);
    expect(limite.render()).toBe("formulario");
    expect(filho).toHaveBeenCalledWith(queda);
  });

  it("o erro em si não fica guardado (pode carregar o texto da pessoa)", () => {
    const erro = Object.assign(new Error("texto da pessoa"), { digest: "123" });
    expect(JSON.stringify(LimiteBase.getDerivedStateFromError(erro))).not.toContain("texto");
  });

  it("redirecionamento e não-encontrado do Next sobem à fronteira de cima", () => {
    for (const digest of [
      "NEXT_REDIRECT;replace;/x;307;",
      "NEXT_NOT_FOUND",
      "NEXT_HTTP_ERROR_FALLBACK;404",
    ]) {
      const erro = Object.assign(new Error("nav"), { digest });
      const { limite, filho } = montar(LimiteBase.getDerivedStateFromError(erro));
      expect(() => limite.render()).toThrow(erro);
      expect(filho).not.toHaveBeenCalled();
    }
  });
});

describe("valorDe", () => {
  it("lê o campo do formulário certo; ausente ou sem queda volta vazio", () => {
    expect(valorDe(queda, "email", "email")).toBe("a@b.invalid");
    expect(valorDe(queda, "email", "outro")).toBe("");
    expect(valorDe(queda, "codigo", "email")).toBe("");
    expect(valorDe(null, "email", "email")).toBe("");
  });
});
