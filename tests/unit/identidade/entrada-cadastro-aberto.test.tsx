import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

// A tela de entrada diz a verdade sobre o cadastro: aberto, texto neutro e UMA linha de convite; fechado (e é o padrão), o texto do grupo
// fechado intacto e nenhum convite.
vi.mock("@/modules/identidade/entrada", () => ({ pedirEntrada: async () => undefined }));

import { FormularioEntrada } from "../../../src/app/(publico)/entrar/formulario-email";

const html = (aberto?: boolean) =>
  renderToStaticMarkup(
    createElement(
      FormularioEntrada,
      // A ficha é só um valor opaco aqui: o teste mede o texto da tela, não a verificação de humano.
      aberto === undefined ? { ficha: "0.teste" } : { ficha: "0.teste", cadastroAberto: aberto },
    ),
  );

describe("FormularioEntrada e o cadastro aberto", () => {
  it("aberto: sem 'grupo fechado', sem 'quem organiza o grupo', uma só linha de convite para /cadastro", () => {
    const h = html(true);
    expect(h).toContain("Digite seu e-mail e enviaremos o acesso.");
    expect(h).not.toContain("grupo fechado");
    expect(h).not.toContain("Peça a quem organiza o grupo");
    expect(h).not.toContain("recebeu o convite");
    expect(h.match(/Ainda não tem conta\?/g)).toHaveLength(1);
    expect(h).toMatch(/<a [^>]*href="\/cadastro"[^>]*>Crie a sua<\/a>/);
    expect(h).toContain("O projeto é aberto e gratuito.");
  });

  it("fechado e padrão: texto do grupo fechado inalterado e nenhum convite", () => {
    for (const h of [html(false), html()]) {
      expect(h).toContain(
        "Este site é de um grupo fechado. Digite o e-mail para o qual você recebeu o convite e enviaremos o acesso.",
      );
      expect(h).toContain("Ainda não tem convite? Peça a quem organiza o grupo.");
      expect(h).not.toContain("Ainda não tem conta?");
      expect(h).not.toContain("/cadastro");
    }
  });
});
