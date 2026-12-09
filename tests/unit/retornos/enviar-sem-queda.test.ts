import { describe, expect, it, vi } from "vitest";
import { semQuedaDeTransporte } from "../../../src/app/(estudante)/retornos/enviar/enviar-sem-queda";
import type { EstadoDoRetorno } from "../../../src/modules/retornos/acoes";

// 06-47: a falha de transporte do envio vira o estado `falha` com o texto de volta; o sinal de navegação do Next sobe.
const INICIAL: EstadoDoRetorno = { situacao: "inicial" };
const form = () => {
  const f = new FormData();
  f.set("tipo", "ajuste");
  f.set("alvo", "site");
  f.set("texto", "texto de teste generico");
  f.set("referencia", "ref");
  return f;
};

describe("semQuedaDeTransporte", () => {
  it("rejeição da ação vira erro `falha` com os valores digitados", async () => {
    const acao = vi.fn().mockRejectedValue(new TypeError("Failed to fetch"));
    const r = await semQuedaDeTransporte(acao)(INICIAL, form());
    expect(r).toEqual({
      situacao: "erro",
      motivo: "falha",
      valores: {
        tipo: "ajuste",
        alvo: "site",
        texto: "texto de teste generico",
        referencia: "ref",
      },
    });
  });

  it("campo ausente ou que não é texto volta vazio", async () => {
    const f = new FormData();
    f.set("arquivo", new Blob(["x"]), "a.txt");
    const r = await semQuedaDeTransporte(vi.fn().mockRejectedValue(new Error("x")))(INICIAL, f);
    expect(r).toMatchObject({ motivo: "falha", valores: { tipo: "", texto: "", referencia: "" } });
  });

  it("redirecionamento e não-encontrado do Next sobem", async () => {
    for (const digest of ["NEXT_REDIRECT;replace;/x;307;", "NEXT_NOT_FOUND"]) {
      const erro = Object.assign(new Error("nav"), { digest });
      await expect(
        semQuedaDeTransporte(vi.fn().mockRejectedValue(erro))(INICIAL, form()),
      ).rejects.toBe(erro);
    }
  });

  it("controle positivo: resposta normal da ação passa intacta", async () => {
    const ok: EstadoDoRetorno = { situacao: "ok", id: "i" };
    expect(await semQuedaDeTransporte(vi.fn().mockResolvedValue(ok))(INICIAL, form())).toBe(ok);
  });
});
