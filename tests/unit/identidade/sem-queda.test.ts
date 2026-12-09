import { describe, expect, it, vi } from "vitest";
import { semQueda, textoDe } from "../../../src/lib/sem-queda";

// 06-47.2: a falha de transporte de qualquer formulário com `useActionState` vira o estado de falha do formulário; o sinal de navegação sobe.
type Estado = { v: string; erro?: "falha" };
const dados = () => {
  const f = new FormData();
  f.set("campo", " digitado ");
  return f;
};
const aoFalhar = (_a: Estado, d: FormData): Estado => ({ v: textoDe(d, "campo"), erro: "falha" });

describe("semQueda", () => {
  it("rejeição da ação vira o estado de falha com o que foi digitado", async () => {
    const acao = vi.fn().mockRejectedValue(new TypeError("Failed to fetch"));
    expect(await semQueda<Estado>(acao, aoFalhar)({ v: "" }, dados())).toEqual({
      v: " digitado ",
      erro: "falha",
    });
  });

  it("redirecionamento e não-encontrado do Next sobem", async () => {
    for (const digest of ["NEXT_REDIRECT;replace;/x;307;", "NEXT_NOT_FOUND"]) {
      const erro = Object.assign(new Error("nav"), { digest });
      await expect(
        semQueda<Estado>(vi.fn().mockRejectedValue(erro), aoFalhar)({ v: "" }, dados()),
      ).rejects.toBe(erro);
    }
  });

  it("controle positivo: a resposta normal da ação passa intacta", async () => {
    const ok: Estado = { v: "ok" };
    expect(
      await semQueda<Estado>(vi.fn().mockResolvedValue(ok), aoFalhar)({ v: "" }, dados()),
    ).toBe(ok);
  });

  it("textoDe: campo ausente ou arquivo volta vazio", () => {
    const f = new FormData();
    f.set("arq", new Blob(["x"]), "a.txt");
    expect(textoDe(f, "arq")).toBe("");
    expect(textoDe(f, "nada")).toBe("");
  });
});
