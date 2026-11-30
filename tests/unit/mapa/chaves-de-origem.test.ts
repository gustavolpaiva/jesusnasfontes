import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ChipDeFala } from "@/components/mapa/chip-de-fala";
import { OrigemDaLigacao } from "@/components/mapa/origem-da-ligacao";
import { CHAVES_DE_ORIGEM, rotuloDaChave } from "@/modules/mapa/chaves-de-origem";
import { ROTULO_REVISADA_POR_IA } from "@/modules/mapa/rotulos";

// Chaves de origem e o par visual da Ligação (plano 03-36; MAPA-08, D-04, D-16, D-25; UI-SPEC
// "Origem da Ligação", ponto 9): a lista fechada do que a carga grava em `conjunto_ou_metodo`
// vive num arquivo só, cada chave com o rótulo curto do UI-SPEC, e chave desconhecida lança erro
// (T-03-52). O componente mostra a origem por forma (sólido x tracejado) e o estado por
// preenchimento, sempre com texto, nunca por cor só, e só com <span>.

const renderOrigem = (props: Parameters<typeof OrigemDaLigacao>[0]) =>
  renderToStaticMarkup(createElement(OrigemDaLigacao, props));
const DATA_DA_REVISAO = "2026-11-29T12:00:00-03:00";

describe("chaves de origem: a lista fechada (UI-SPEC, ponto 9)", () => {
  it("tem as sete chaves, cada uma com o rótulo curto e a forma do UI-SPEC", () => {
    expect(Object.keys(CHAVES_DE_ORIGEM).sort()).toEqual([
      "associacao-de-palavra",
      "citacao-do-estudo",
      "nome-traduzido",
      "openbible-referencias",
      "robertson-1922",
      "tema-dois-modelos",
      "theographic",
    ]);
    expect(CHAVES_DE_ORIGEM["openbible-referencias"]).toEqual({
      origem: "extraida",
      rotulo: "OpenBible",
    });
    expect(CHAVES_DE_ORIGEM.theographic).toEqual({ origem: "extraida", rotulo: "Theographic" });
    expect(CHAVES_DE_ORIGEM["citacao-do-estudo"]).toEqual({
      origem: "extraida",
      rotulo: "Citação do Estudo",
    });
    expect(CHAVES_DE_ORIGEM["tema-dois-modelos"]).toEqual({
      origem: "inferida",
      rotulo: "dois modelos concordaram",
    });
    expect(CHAVES_DE_ORIGEM["robertson-1922"]).toEqual({
      origem: "inferida",
      rotulo: "Harmonia de Robertson, 1922",
    });
    expect(CHAVES_DE_ORIGEM["associacao-de-palavra"]).toEqual({
      origem: "inferida",
      rotulo: "associação de palavra",
    });
    expect(CHAVES_DE_ORIGEM["nome-traduzido"]).toEqual({
      origem: "inferida",
      rotulo: "nome traduzido",
    });
  });

  it("rotuloDaChave devolve o rótulo e lança em chave desconhecida (T-03-52)", () => {
    expect(rotuloDaChave("openbible-referencias")).toBe("OpenBible");
    expect(rotuloDaChave("theographic")).toBe("Theographic");
    expect(rotuloDaChave("citacao-do-estudo")).toBe("Citação do Estudo");
    expect(rotuloDaChave("robertson-1922")).toBe("Harmonia de Robertson, 1922");
    expect(() => rotuloDaChave("desconhecida")).toThrow();
    expect(() => rotuloDaChave("")).toThrow();
  });
});

describe("OrigemDaLigacao: os cinco casos visuais (UI-SPEC)", () => {
  it("extraída: uma parte só, contorno sólido, sem parte de estado", () => {
    const html = renderOrigem({
      origem: "extraida",
      chave: "openbible-referencias",
      estado: "nao_revisada",
    });
    expect(html).toContain("Extraída · OpenBible");
    expect(html).toContain("border-ink");
    expect(html).not.toContain("border-dashed");
    expect(html).not.toContain("Inferida");
    expect(html).not.toContain("Não revisada");
    expect(html).not.toContain("lucide-check");
  });

  it("inferida não revisada: tracejado na origem e preenchimento no estado", () => {
    const html = renderOrigem({
      origem: "inferida",
      chave: "tema-dois-modelos",
      estado: "nao_revisada",
    });
    expect(html).toContain("Inferida por IA · dois modelos concordaram");
    expect(html).toContain("Não revisada por pessoa");
    expect(html).toContain("border-dashed");
    expect(html).toContain("bg-paper-soft");
    expect(html).not.toContain("lucide-check");
    expect(html).not.toContain("Extraída");
  });

  it("revisada: check de 14 px e 'Revisada pelo Admin em {data}', sem nome de pessoa", () => {
    const html = renderOrigem({
      origem: "inferida",
      chave: "tema-dois-modelos",
      estado: "confirmada",
      revisadaEm: DATA_DA_REVISAO,
    });
    expect(html).toContain("Revisada pelo Admin em 29/11/2026");
    expect(html).toContain("lucide-check");
    expect(html).toContain("size-3.5");
    expect(html).not.toContain("Não revisada");
  });

  it("corrigida: 'Corrigida pelo Admin em {data}'", () => {
    const html = renderOrigem({
      origem: "inferida",
      chave: "robertson-1922",
      estado: "corrigida",
      revisadaEm: DATA_DA_REVISAO,
    });
    expect(html).toContain("Corrigida pelo Admin em 29/11/2026");
    expect(html).toContain("lucide-check");
  });

  it("Citação do Estudo só revisada por IA: o rótulo da Fase 2, nunca 'Extraída' (D-25)", () => {
    const html = renderOrigem({
      origem: "extraida",
      chave: "citacao-do-estudo",
      estado: "revisada_por_ia",
    });
    expect(html).toContain(ROTULO_REVISADA_POR_IA);
    expect(html).not.toContain("Extraída");
    expect(html).not.toContain("lucide-check");
  });

  it("só span, sem div; as duas partes quebram juntas (flex-wrap, folga de 4 px)", () => {
    const html = renderOrigem({
      origem: "inferida",
      chave: "nome-traduzido",
      estado: "nao_revisada",
    });
    expect(html).not.toContain("<div");
    expect(html).toContain("flex-wrap");
    expect(html).toContain("gap-1");
    expect(html).toContain("[overflow-wrap:anywhere]");
    expect(html).toContain("max-w-full");
  });
});

describe("ChipDeFala (D-10)", () => {
  it("fala de Jesus: contorno sólido e o texto do UI-SPEC", () => {
    const html = renderToStaticMarkup(createElement(ChipDeFala, { estado: "jesus" }));
    expect(html).toContain("Fala de Jesus (aproximada)");
    expect(html).toContain("border-ink");
    expect(html).not.toContain("border-dashed");
  });

  it("fala parcial: contorno tracejado e o texto do UI-SPEC", () => {
    const html = renderToStaticMarkup(createElement(ChipDeFala, { estado: "parcial" }));
    expect(html).toContain("Fala parcial (aproximada)");
    expect(html).toContain("border-dashed");
  });

  it("sem fala: nada", () => {
    expect(renderToStaticMarkup(createElement(ChipDeFala, { estado: "nao" }))).toBe("");
  });
});
