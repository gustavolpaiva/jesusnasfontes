import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ErroDeCargaDaFila } from "@/components/mapa/erro-de-carga-da-fila";

// O erro de carga da fila (plano 03-48, observação do 03-47): "Erro." sai UMA vez, escrita pelo StatusMessage.

describe("ErroDeCargaDaFila", () => {
  const html = renderToStaticMarkup(<ErroDeCargaDaFila href="/admin/mapa/revisao?estado=todas" />);

  it("a palavra de abertura aparece uma só vez", () => {
    expect(html.match(/Erro\./g)).toHaveLength(1);
    expect(html).toContain("Não conseguimos carregar a fila. Tente de novo.");
  });

  it("é um alerta, e a ação leva à própria fila com os mesmos filtros", () => {
    expect(html).toContain('role="alert"');
    expect(html).toContain('href="/admin/mapa/revisao?estado=todas"');
    expect(html).toContain("Tentar de novo");
  });
});
