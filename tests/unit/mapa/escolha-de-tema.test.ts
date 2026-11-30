import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  EscolhaDeTema,
  filtrarTemas,
  LIMITE_DE_TEMAS,
  type TemaDoVocabulario,
} from "@/components/mapa/escolha-de-tema";

// A escolha de Tema da correção (plano 03-47; UI-SPEC tela 7, "Corrigir"): campo "Buscar Tema" que filtra em memória o
// vocabulário fechado, `radio-group` "Novo Tema" com no máximo oito opções, as propostas dos modelos no topo. Sem `select`
// e sem `combobox` (proibidos). Nome de Tema é dado não confiável: sempre texto.

const VOCABULARIO: TemaDoVocabulario[] = [
  { id: "perdao", nome: "Perdão" },
  { id: "oracao", nome: "Oração" },
  { id: "pai-nosso", nome: "Pai-Nosso" },
  { id: "curas", nome: "Curas" },
  { id: "lepra", nome: "Lepra" },
  { id: "parabolas", nome: "Parábolas" },
  { id: "o-semeador", nome: "O semeador" },
  { id: "humildade", nome: "Humildade" },
  { id: "reino-de-deus", nome: "Reino de Deus" },
  { id: "amor-ao-proximo", nome: "Amor ao próximo" },
  { id: "amor-aos-inimigos", nome: "Amor aos inimigos" },
  { id: "bem-aventurancas", nome: "Bem-aventuranças" },
];

describe("filtrarTemas", () => {
  it("devolve no máximo oito, no sentido do vocabulário, e diz quantos há ao todo", () => {
    expect(LIMITE_DE_TEMAS).toBe(8);
    const r = filtrarTemas(VOCABULARIO, "", []);
    expect(r.opcoes).toHaveLength(8);
    expect(r.opcoes.map((t) => t.id)).toEqual(VOCABULARIO.slice(0, 8).map((t) => t.id));
    expect(r.total).toBe(12);
    expect(r.vazio).toBeNull();
  });

  it("põe os propostos no topo, na ordem em que vieram, e sem repetir", () => {
    const r = filtrarTemas(VOCABULARIO, "", ["reino-de-deus", "bem-aventurancas"]);
    expect(r.opcoes.slice(0, 2).map((t) => t.id)).toEqual(["reino-de-deus", "bem-aventurancas"]);
    expect(r.opcoes).toHaveLength(8);
    expect(new Set(r.opcoes.map((t) => t.id)).size).toBe(8);
    expect(r.propostos).toEqual(new Set(["reino-de-deus", "bem-aventurancas"]));
  });

  it("um proposto que não está no vocabulário é ignorado", () => {
    const r = filtrarTemas(VOCABULARIO, "", ["nao-existe", "perdao"]);
    expect(r.opcoes[0]?.id).toBe("perdao");
    expect(r.propostos).toEqual(new Set(["perdao"]));
  });

  it("filtra sem acento e sem caixa", () => {
    expect(filtrarTemas(VOCABULARIO, "ORACAO", []).opcoes.map((t) => t.id)).toEqual(["oracao"]);
    expect(filtrarTemas(VOCABULARIO, "perdao", []).opcoes.map((t) => t.id)).toEqual(["perdao"]);
    expect(filtrarTemas(VOCABULARIO, "parábola", []).opcoes.map((t) => t.id)).toEqual([
      "parabolas",
    ]);
    expect(filtrarTemas(VOCABULARIO, "amor", []).opcoes.map((t) => t.id)).toEqual([
      "amor-ao-proximo",
      "amor-aos-inimigos",
    ]);
    // O espaço nas pontas não conta.
    expect(filtrarTemas(VOCABULARIO, "  lepra ", []).opcoes.map((t) => t.id)).toEqual(["lepra"]);
  });

  it("esvaziado: a frase do contrato, com o texto como a pessoa o escreveu", () => {
    const r = filtrarTemas(VOCABULARIO, "xyz", []);
    expect(r.opcoes).toEqual([]);
    expect(r.vazio).toBe("Nenhum Tema encontrado para “xyz”");
  });

  it("o filtro vale também para os propostos: o que não casa sai", () => {
    const r = filtrarTemas(VOCABULARIO, "lepra", ["perdao"]);
    expect(r.opcoes.map((t) => t.id)).toEqual(["lepra"]);
  });

  it("vocabulário vazio: nada a escolher, e a frase do vazio", () => {
    const r = filtrarTemas([], "", []);
    expect(r.opcoes).toEqual([]);
    expect(r.vazio).toBe("Nenhum Tema encontrado para “”");
  });
});

describe("EscolhaDeTema: a marcação", () => {
  const renderizar = (extra: Partial<Parameters<typeof EscolhaDeTema>[0]> = {}) =>
    renderToStaticMarkup(
      createElement(EscolhaDeTema, {
        vocabulario: VOCABULARIO,
        propostos: [],
        valor: "",
        aoEscolher: () => {},
        ...extra,
      }),
    );

  it("tem o campo Buscar Tema sem preenchimento automático e o grupo Novo Tema", () => {
    const html = renderizar();
    expect(html).toContain("Buscar Tema");
    expect(html).toContain('autoComplete="off"');
    expect(html).toContain("Novo Tema");
    expect(html).toContain('role="radiogroup"');
    expect(html).toContain('role="radio"');
  });

  it("no máximo oito opções, cada uma um botão de 44 px", () => {
    const html = renderizar();
    expect((html.match(/role="radio"/g) ?? []).length).toBe(8);
    expect(html).toContain("min-h-11");
  });

  it("a região de status traz a contagem", () => {
    const html = renderizar();
    expect(html).toMatch(/role="status"[^>]*>[^<]*8 de 12 Temas/);
  });

  it("sem `select` e sem `combobox`", () => {
    const html = renderizar();
    expect(html).not.toMatch(/<select/);
    expect(html).not.toContain('role="combobox"');
    expect(html).not.toContain('role="listbox"');
  });

  it("marca os dois propostos pelos modelos no topo, com texto, não só com posição", () => {
    const html = renderizar({ propostos: ["reino-de-deus", "humildade"] });
    expect(html.indexOf("Reino de Deus")).toBeLessThan(html.indexOf("Perdão"));
    expect((html.match(/data-proposto="true"/g) ?? []).length).toBe(2);
    expect(html).toContain("Proposto por um modelo");
  });

  it("o Tema atual da ligação não é oferecido como destino", () => {
    const html = renderizar({ excluir: "perdao" });
    expect(html).not.toContain("Perdão");
  });

  it("o texto do vocabulário é escapado, nunca HTML (regra 4 da fase)", () => {
    const html = renderizar({
      vocabulario: [{ id: "x", nome: '<img src=x onerror="alert(1)">' }],
    });
    expect(html).not.toContain("<img");
    expect(html).toContain("&lt;img");
  });

  it("vocabulário esvaziado pelo filtro mostra a frase do contrato na região de status", () => {
    const html = renderizar({ vocabulario: [] });
    expect(html).toContain("Nenhum Tema encontrado");
    expect(html).not.toContain('role="radio"');
  });
});
