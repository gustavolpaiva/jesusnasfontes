import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { modeloConvite, modeloReautenticacao } from "@/lib/email";

// Com o cadastro aberto, os textos fora da tela de entrada não podem mais falar em grupo fechado
// nem mandar a pessoa a "quem organiza o grupo", que não existe para quem se cadastrou sozinho.
// O caminho de contato é o do Aviso de privacidade (/privacidade), que traz o responsável e o contato.
// O texto do grupo fechado na tela de entrada (cadastro desligado) continua: é coberto por
// entrada-cadastro-aberto.test.tsx.
const PROIBIDO = /grupo fechado|organiza o grupo/i;

function fonte(caminho: string): string {
  return readFileSync(join(process.cwd(), caminho), "utf8");
}

describe("textos neutros fora da tela de entrada", () => {
  it("e-mail de convite: projeto aberto, sem grupo fechado", () => {
    const m = modeloConvite({
      para: "pessoa@convite.example",
      urlEntrar: "https://site.example/entrar",
    });
    expect(m.texto).not.toMatch(PROIBIDO);
    expect(m.html).not.toMatch(PROIBIDO);
    expect(m.texto).toContain("gratuito");
  });

  it("e-mail de apagar a conta: aponta o contato do Aviso de privacidade", () => {
    const m = modeloReautenticacao({ para: "pessoa@convite.example", codigo: "123456" });
    expect(m.texto).not.toMatch(PROIBIDO);
    expect(m.html).not.toMatch(PROIBIDO);
    expect(m.texto).toContain("Aviso de privacidade");
    expect(m.html).toContain("Aviso de privacidade");
  });

  it("página de erro e aviso de conta sem acesso: sem grupo, com o contato do Aviso", () => {
    for (const caminho of ["src/app/error.tsx", "src/app/(publico)/entrar/page.tsx"]) {
      const t = fonte(caminho);
      expect(t, caminho).not.toMatch(PROIBIDO);
      expect(t, caminho).toContain("Aviso de privacidade");
    }
  });
});
