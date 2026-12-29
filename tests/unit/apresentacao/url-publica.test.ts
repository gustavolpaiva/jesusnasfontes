import { describe, expect, it } from "vitest";
import { origemPublica, urlPublica } from "@/modules/apresentacao/url-publica";

// O layout raiz chama `urlPublica()` ao montar toda página: ela nunca pode lançar, e em produção o endereço que vai ao
// buscador tem de ser o do domínio, nunca o de um deploy.
describe("endereço público para buscador e prévia de link", () => {
  it("usa APP_URL quando é um endereço válido", () => {
    expect(origemPublica({ APP_URL: "https://exemplo.example/" })).toBe("https://exemplo.example");
  });

  it("APP_URL malformado não lança e cai no domínio de produção da Vercel", () => {
    const fonte = {
      APP_URL: "exemplo.example",
      VERCEL_PROJECT_PRODUCTION_URL: "producao.example",
      VERCEL_URL: "deploy-abc.vercel.app",
    };
    expect(() => urlPublica(fonte)).not.toThrow();
    expect(origemPublica(fonte)).toBe("https://producao.example");
  });

  it("sem APP_URL, prefere o domínio de produção ao endereço do deploy", () => {
    expect(
      origemPublica({
        VERCEL_PROJECT_PRODUCTION_URL: "producao.example",
        VERCEL_URL: "deploy-abc.vercel.app",
      }),
    ).toBe("https://producao.example");
  });

  it("sem nada, devolve o endereço local e não lança", () => {
    expect(origemPublica({})).toBe("http://localhost:3000");
    expect(origemPublica({ APP_URL: "javascript:alert(1)" })).toBe("http://localhost:3000");
  });
});
