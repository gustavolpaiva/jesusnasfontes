import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import {
  fontesCitadas,
  PainelDoMapaDoAssistente,
} from "@/components/assistente/painel-do-mapa-do-assistente";

// O painel do Mapa ao lado da resposta com mais de uma Fonte citada (plano 04-24b; UI-SPEC "O que o Mapa mostra aqui"): a lista de Fontes na ordem
// da resposta, sem repetir, e a linha de botões "Fonte 1", "Fonte 2" que só existe com mais de uma. A leitura do entorno é uma Server Action: aqui é
// simulada (nenhum banco, nenhuma rede). A renderização é estática (o primeiro quadro, antes de qualquer efeito), então o que se prova é a marcação
// inicial: a escolha pelo clique e a leitura por Fonte são do e2e e da conferência visual do plano 04-35.
vi.mock("@/modules/assistente/acao-mapa-do-assistente", () => ({
  lerMapaDaFonte: vi.fn(async () => null),
}));

const citacao = (slug: string, titulo = `Título de ${slug}`) => ({
  fonteSlug: slug,
  fonteTitulo: titulo,
});

describe("fontesCitadas", () => {
  it("devolve as Fontes na ordem em que aparecem, sem repetir", () => {
    const fontes = fontesCitadas([
      { citacoes: [citacao("b"), citacao("a")] },
      { citacoes: [citacao("b"), citacao("c")] },
      { citacoes: [citacao("a")] },
    ]);
    expect(fontes.map((f) => f.slug)).toEqual(["b", "a", "c"]);
    expect(fontes[0]?.titulo).toBe("Título de b");
  });

  it("sem afirmações ou sem Citações não há Fonte (nenhum Mapa)", () => {
    expect(fontesCitadas([])).toEqual([]);
    expect(fontesCitadas([{ citacoes: [] }])).toEqual([]);
  });

  it("a primeira Citação de cada Fonte dá o título (um título diferente depois não o troca)", () => {
    const fontes = fontesCitadas([
      { citacoes: [citacao("a", "Primeiro")] },
      { citacoes: [citacao("a", "Outro")] },
    ]);
    expect(fontes).toEqual([{ slug: "a", titulo: "Primeiro" }]);
  });
});

describe("PainelDoMapaDoAssistente: a linha de botões de Fonte", () => {
  const html = (fontes: { slug: string; titulo: string }[]) =>
    renderToStaticMarkup(<PainelDoMapaDoAssistente fontes={fontes} />);

  it("com UMA Fonte não há botões de Fonte", () => {
    const saida = html([{ slug: "a", titulo: "A" }]);
    expect(saida).not.toContain("Fonte 1");
    expect(saida).not.toContain('aria-label="Fonte do Mapa"');
  });

  it("com DUAS Fontes há dois botões, o primeiro pressionado, e o gatilho do Mapa segue com o nome do Mapa", () => {
    const saida = html([
      { slug: "a", titulo: "A" },
      { slug: "b", titulo: "B" },
    ]);
    expect(saida).toContain('aria-label="Fonte do Mapa"');
    expect(saida).toContain("Fonte 1");
    expect(saida).toContain("Fonte 2");
    // O primeiro nasce pressionado e o segundo não (forma e `aria-pressed`, nunca só cor).
    expect(saida).toMatch(/aria-pressed="true"[^>]*>(?:<svg[^>]*>.*?<\/svg>)?Fonte 1/);
    expect(saida).toMatch(/aria-pressed="false"[^>]*>Fonte 2/);
    expect(saida).toContain("Mapa do assunto");
  });
});
