import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import Carregando from "@/app/(admin)/admin/cadastros/loading";

// Plano 06-46.1 (UI-SPEC tela 7: "carregando com SkeletonBlock"): `/admin/cadastros` tinha só `page.tsx`, sem estado de carregamento.
// O esqueleto é o mesmo de `/admin/retornos`: SkeletonBlock com a frase de carregamento, na largura ampla da fila, sem dado nenhum.

describe("loading de /admin/cadastros", () => {
  const html = renderToStaticMarkup(<Carregando />);

  it("usa o SkeletonBlock com a frase de carregamento dos cadastros", () => {
    expect(html).toContain('data-slot="skeleton-block"');
    expect(html).toContain('aria-busy="true"');
    expect(html).toContain("Carregando os cadastros…");
    expect(html).toContain('data-slot="carregando-cadastros"');
  });

  it("não leva e-mail nem dado da fila (é só o esqueleto)", () => {
    expect(html).not.toContain("@");
    expect(html).not.toContain("mailto:");
  });
});
