import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

// A página do histórico (plano 04-27; ASST-14) quando a leitura devolve uma página SEM itens exibíveis. A leitura DESCARTA as linhas cuja
// resposta não cumpre mais o contrato (o esquema evoluiu), mas o cursor da página seguinte continua existindo: itens [] com `proximo` NÃO é
// um histórico vazio (o achado do Codex no 04-27: a tela declarava "vazio" e escondia a "Mostrar mais", e o resto do histórico ficava
// inacessível). A regra provada aqui: a navegação para a página seguinte aparece SEMPRE que `proximo` existir, mesmo sem itens exibíveis; o
// estado vazio só quando não há itens E não há `proximo`; a última página vazia sem `proximo` (com cursor) é o fim, com o texto de "não há
// mais" e o caminho de volta. A sessão, a leitura, o registro e o botão de apagar são dublês; o resto da página renderiza de verdade.

const CURSOR = "2026-12-01T00:00:00.000000Z|00000000-0000-4000-8000-0000000000bb";

const mocks = vi.hoisted(() => ({ lerHistorico: vi.fn(), registrarErro: vi.fn() }));

vi.mock("@/modules/identidade/sessao", () => ({
  exigirSessao: vi.fn(async () => ({
    usuario: { id: "00000000-0000-4000-8000-0000000000aa", email: "e@t", papel: "estudante" },
  })),
}));
vi.mock("@/modules/assistente/historico", () => ({
  DIAS_DE_RETENCAO: 90,
  ErroDoHistorico: class extends Error {
    readonly motivo: string;
    constructor(motivo: string) {
      super(`histórico: ${motivo}`);
      this.motivo = motivo;
    }
  },
  lerHistorico: mocks.lerHistorico,
}));
vi.mock("@/lib/registro", () => ({ registrarErro: mocks.registrarErro }));
vi.mock("@/components/assistente/apagar-historico", () => ({
  // Componente de cliente (useRouter): aqui só interessa a decisão da página, não o diálogo.
  ApagarHistorico: () => null,
}));

import PaginaDoHistorico from "@/app/(estudante)/assistente/historico/page";
import type { ItemDoHistorico } from "@/modules/assistente/historico";

const item: ItemDoHistorico = {
  id: "00000000-0000-4000-8000-0000000000cc",
  criadaEm: new Date("2026-12-01T00:00:00.000Z"),
  modo: "sem_fonte",
  pergunta: "Pergunta de fumaça da página",
  resposta: { estado: "sem_fonte", descartadas: 0 },
};

/** A página renderizada com a leitura que devolver `itens` e `proximo`, com ou sem cursor na URL. */
async function html(
  itens: ItemDoHistorico[],
  proximo: string | null,
  ate?: string,
): Promise<string> {
  mocks.lerHistorico.mockResolvedValue({ itens, proximo });
  return renderToStaticMarkup(
    await PaginaDoHistorico({ searchParams: Promise.resolve(ate ? { ate } : {}) }),
  );
}

beforeEach(() => {
  mocks.lerHistorico.mockReset();
  mocks.registrarErro.mockReset();
});

describe("página do histórico: a navegação existe sempre que há página seguinte", () => {
  it("itens [] com proximo (a página sem item exibível, sem cursor): 'Mostrar mais' presente com o cursor, NEM vazio NEM fim", async () => {
    const saida = await html([], CURSOR);
    expect(saida).toContain("Mostrar mais");
    expect(saida).toContain(`?ate=${encodeURIComponent(CURSOR)}`);
    expect(saida).not.toContain("Nenhuma pergunta guardada");
    expect(saida).not.toContain("Não há mais perguntas guardadas");
    expect(saida).toContain("Não há pergunta a mostrar nesta página.");
  });

  it("itens [] com proximo e com cursor: 'Mostrar mais' E 'Voltar às mais recentes', sem estado vazio", async () => {
    const saida = await html([], CURSOR, CURSOR);
    expect(saida).toContain("Mostrar mais");
    expect(saida).toContain("Voltar às mais recentes");
    expect(saida).not.toContain("Nenhuma pergunta guardada");
    expect(saida).toContain("Não há pergunta a mostrar nesta página.");
  });

  it("itens [] SEM proximo e SEM cursor: o vazio de verdade", async () => {
    const saida = await html([], null);
    expect(saida).toContain("Nenhuma pergunta guardada");
    expect(saida).toContain("Fazer uma pergunta");
    expect(saida).not.toContain("Mostrar mais");
    expect(saida).not.toContain("Não há pergunta a mostrar nesta página.");
  });

  it("itens [] SEM proximo e COM cursor: a última página vazia é o fim, com o caminho de volta e sem 'Mostrar mais'", async () => {
    const saida = await html([], null, CURSOR);
    expect(saida).toContain("Não há mais perguntas guardadas depois desta.");
    expect(saida).toContain("Voltar às mais recentes");
    expect(saida).not.toContain("Mostrar mais");
    expect(saida).not.toContain("Nenhuma pergunta guardada");
    expect(saida).not.toContain("Não há pergunta a mostrar nesta página.");
  });

  it("com itens e proximo a lista segue com 'Mostrar mais' (fumaça: nada do conserto tira o que já funcionava)", async () => {
    const saida = await html([item], CURSOR);
    expect(saida).toContain("Pergunta de fumaça da página");
    expect(saida).toContain("Mostrar mais");
    expect(saida).not.toContain("Não há pergunta a mostrar nesta página.");
  });

  it("com itens e sem proximo, com cursor: fim normal da lista, sem 'Mostrar mais'", async () => {
    const saida = await html([item], null, CURSOR);
    expect(saida).toContain("Pergunta de fumaça da página");
    expect(saida).not.toContain("Mostrar mais");
    expect(saida).toContain("Voltar às mais recentes");
  });
});
