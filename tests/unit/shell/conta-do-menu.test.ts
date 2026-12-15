import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ContaDoMenu } from "@/components/shell/conta-do-menu";

// Quem está dentro precisa ver COM QUAL conta entrou (demanda 30830d96): o e-mail da própria sessão.

describe("ContaDoMenu", () => {
  it("diz 'Entrou como' e quebra endereço longo em vez de cortá-lo", () => {
    const html = renderToStaticMarkup(
      createElement(ContaDoMenu, { rotulo: "pessoa@conta.example" }),
    );
    expect(html).toContain("Entrou como");
    expect(html).toContain("pessoa@conta.example");
    expect(html).toContain("overflow-wrap:anywhere");
    expect(html).not.toContain("truncate");
  });
  it("escapa o conteúdo", () => {
    const html = renderToStaticMarkup(createElement(ContaDoMenu, { rotulo: "<b>x</b>" }));
    expect(html).not.toContain("<b>x</b>");
  });
});
