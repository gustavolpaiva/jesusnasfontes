import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { TemaPublico } from "@/modules/temas/tipos";
import {
  ESTUDOS,
  FONTES,
  GLOSSARIO_DE_TESTE,
  LINHAS,
  NOTA_DE_PALAVRA,
  NOTA_DE_VARIANTE,
} from "./componentes/dados";

const dados = vi.hoisted(() => ({ tema: vi.fn(), cadastro: vi.fn(), creditos: vi.fn() }));
vi.mock("@/modules/temas/consultas", () => ({ lerTemaPublico: dados.tema }));
vi.mock("@/modules/identidade/cadastro-aberto/chave", () => ({ cadastroAberto: dados.cadastro }));
vi.mock("@/modules/creditos/creditos", () => ({ montarCreditos: dados.creditos }));
vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("404");
  },
}));

import PaginaDoTema, { generateMetadata } from "../../../src/app/(publico)/temas/[tema]/page";

const tema: TemaPublico = {
  id: "sermao-do-monte",
  nome: "Sermão do Monte",
  resumo: "Resumo editorial de teste.",
  estudos: ESTUDOS,
  notas: [NOTA_DE_PALAVRA, NOTA_DE_VARIANTE],
  comparacao: LINHAS,
  glossario: GLOSSARIO_DE_TESTE,
  fontes: FONTES,
};
const params = (tema = "sermao-do-monte") => ({ params: Promise.resolve({ tema }) });

beforeEach(() => {
  vi.resetAllMocks();
  dados.tema.mockResolvedValue(tema);
  dados.cadastro.mockResolvedValue(false);
  dados.creditos.mockReturnValue([
    { nome: "Bíblia Livre (BLIVRE)", creditoLiteral: "Crédito literal de teste." },
  ]);
});

describe("integração pública do Tema", () => {
  it("um id fora da lista dá 404 antes de ler Tema, cadastro ou créditos, também nos metadados", async () => {
    await expect(PaginaDoTema(params("qualquer-coisa"))).rejects.toThrow("404");
    await expect(generateMetadata(params("qualquer-coisa"))).rejects.toThrow("404");
    expect(dados.tema).not.toHaveBeenCalled();
    expect(dados.cadastro).not.toHaveBeenCalled();
    expect(dados.creditos).not.toHaveBeenCalled();
  });

  it("Tema ainda não carregado dá 404, também nos metadados", async () => {
    dados.tema.mockResolvedValue(null);
    await expect(PaginaDoTema(params())).rejects.toThrow("404");
    await expect(generateMetadata(params())).rejects.toThrow("404");
  });

  it("os metadados usam o conteúdo editorial e o caminho canônico", async () => {
    expect(await generateMetadata(params())).toEqual({
      title: tema.nome,
      description: tema.resumo,
      alternates: { canonical: "/temas/sermao-do-monte" },
    });
  });

  it("compõe as seções na ordem, preserva TODAS as diferenças e passa o crédito literal", async () => {
    const html = renderToStaticMarkup(await PaginaDoTema(params()));
    const slots = [
      "estudos-do-tema",
      "como-ler",
      "notas-do-tema",
      "comparacao",
      "glossario",
      "fontes-do-tema",
      "convite-da-apresentacao",
    ];
    const indices = slots.map((slot) => html.indexOf(`data-slot="${slot}"`));
    expect(indices.every((i) => i >= 0)).toBe(true);
    expect(indices).toEqual([...indices].sort((a, b) => a - b));
    expect(html.match(/data-slot="comparacao-linha"/g)).toHaveLength(LINHAS.length);
    expect(html).toContain("Crédito literal de teste.");
    expect(html).toContain(`href="/estudos/${ESTUDOS[0]?.slug}"`);
    expect(html).not.toContain("data-corpo-estudo");
    expect(html).not.toContain("0 notas");
  });

  it("sem notas deixa só cabeçalho, Estudos e convite, sem blocos vazios", async () => {
    dados.tema.mockResolvedValue({ ...tema, notas: [] });
    const html = renderToStaticMarkup(await PaginaDoTema(params()));
    for (const slot of ["como-ler", "notas-do-tema", "comparacao", "glossario", "fontes-do-tema"])
      expect(html).not.toContain(`data-slot="${slot}"`);
    expect(html).toContain('data-slot="estudos-do-tema"');
    expect(html).toContain('data-slot="convite-da-apresentacao"');
    expect(html).not.toContain("0 notas");
  });
});
