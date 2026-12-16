import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ContaDoMenu } from "@/components/shell/conta-do-menu";

// Quem está dentro precisa ver COM QUAL conta entrou e com qual papel (demanda 30830d96): o e-mail e o papel da própria sessão.

describe("ContaDoMenu", () => {
  it("diz 'Entrou como' e quebra endereço longo em vez de cortá-lo", () => {
    const html = renderToStaticMarkup(
      createElement(ContaDoMenu, { rotulo: "pessoa@conta.example", papel: "estudante" }),
    );
    expect(html).toContain("Entrou como");
    expect(html).toContain("pessoa@conta.example");
    expect(html).toContain("overflow-wrap:anywhere");
    expect(html).not.toContain("truncate");
  });
  it("mostra o papel: Estudante ou Admin", () => {
    const estudante = renderToStaticMarkup(
      createElement(ContaDoMenu, { rotulo: "pessoa@conta.example", papel: "estudante" }),
    );
    expect(estudante).toMatch(/data-testid="menu-conta-papel"[^>]*>Estudante</);
    expect(estudante).not.toContain(">Admin<");
    const admin = renderToStaticMarkup(
      createElement(ContaDoMenu, { rotulo: "pessoa@conta.example", papel: "admin" }),
    );
    expect(admin).toMatch(/data-testid="menu-conta-papel"[^>]*>Admin</);
    expect(admin).not.toContain(">Estudante<");
  });
  it("escapa o conteúdo", () => {
    const html = renderToStaticMarkup(
      createElement(ContaDoMenu, { rotulo: "<b>x</b>", papel: "estudante" }),
    );
    expect(html).not.toContain("<b>x</b>");
  });
});
