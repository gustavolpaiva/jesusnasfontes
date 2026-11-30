import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ComoLerOsRotulos } from "@/components/mapa/como-ler-os-rotulos";
import { GrupoDeLigacoes, type ItemDeLigacao } from "@/components/mapa/grupo-de-ligacoes";
import { LinhaDeLigacao } from "@/components/mapa/linha-de-ligacao";
import { COMO_LER_GATILHO, COMO_LER_TEXTO } from "@/modules/mapa/rotulos";
import { PASSAGEM } from "@/modules/mapa/textos";

// Linha, grupo e legenda das ligações (plano 03-36; MAPA-08, D-13, D-16; UI-SPEC "Componentes
// próprios novos"): o molde sem cartão da LinhaDeLista (filete, 64 px, título como link que cobre
// a linha, meta abaixo, chip fora do link), o grupo com as cinco primeiras linhas e "Mostrar
// todas", e o explicativo fechado por padrão. Texto do banco é dado não confiável (T-03-51):
// título e meta sempre como texto, nunca HTML — sem dangerouslySetInnerHTML em lugar nenhum.

const ORIGEM_EXTRAIDA = {
  origem: "extraida",
  chave: "openbible-referencias",
  estado: "nao_revisada",
} as const;

const linha = (id: string, titulo = `Passagem ${id}`): ItemDeLigacao => ({
  id,
  titulo,
  href: `/passagem/mt-14.${id}`,
  meta: "Mesmo evento: Jesus alimenta a multidão",
  origem: ORIGEM_EXTRAIDA,
});

const REFS_CRUZADAS = PASSAGEM.grupos.referenciasCruzadas;
const NATUREZA_REFS = PASSAGEM.natureza.referenciasCruzadas;

describe("LinhaDeLigacao: o molde da LinhaDeLista", () => {
  it("sem cartão, filete embaixo, 64 px, título como link que cobre a linha, meta abaixo", () => {
    const html = renderToStaticMarkup(
      <LinhaDeLigacao
        titulo="Jesus alimenta a multidão"
        href="/passagem/mt-14.13-21"
        meta="Mesmo evento: Jesus alimenta a multidão"
        origem={ORIGEM_EXTRAIDA}
      />,
    );
    expect(html).toContain("<li");
    expect(html).not.toContain("<article");
    expect(html).toContain("min-h-16");
    expect(html).toContain("border-b");
    expect(html).toContain('href="/passagem/mt-14.13-21"');
    expect(html).toContain("after:absolute after:inset-0");
    expect(html).toContain("min-h-11");
    expect(html).toContain("Jesus alimenta a multidão");
    expect(html).toContain("Mesmo evento: Jesus alimenta a multidão");
    // O chip de origem fica FORA do link, sem interação.
    expect(html.indexOf("</a>")).toBeLessThan(html.indexOf("Extraída · OpenBible"));
  });

  it("texto do banco é escapado: script e onerror nunca viram HTML (T-03-51)", () => {
    const html = renderToStaticMarkup(
      <LinhaDeLigacao
        titulo={'<img src=x onerror="alert(1)">'}
        href="/passagem/mt-14.13-21"
        meta={"<script>alert(1)</script>"}
        origem={ORIGEM_EXTRAIDA}
      />,
    );
    expect(html).not.toContain("<script>alert(1)</script>");
    expect(html).not.toContain("<img src=x");
    expect(html).toContain("&lt;script&gt;");
    expect(html).toContain("&lt;img");
  });
});

describe("GrupoDeLigacoes", () => {
  it("o grupo vazio não renderiza nada", () => {
    const html = renderToStaticMarkup(
      <GrupoDeLigacoes
        rotulo={REFS_CRUZADAS}
        natureza={NATUREZA_REFS}
        linhas={[]}
        hrefTodas="/x"
      />,
    );
    expect(html).toBe("");
  });

  it("h2 com o rótulo e a contagem, a frase de natureza em meta, e as linhas", () => {
    const linhas = [linha("1"), linha("2"), linha("3")];
    const html = renderToStaticMarkup(
      <GrupoDeLigacoes
        rotulo={REFS_CRUZADAS}
        natureza={NATUREZA_REFS}
        linhas={linhas}
        hrefTodas="/passagem/mt-14.13-21?grupo=referencias-cruzadas"
      />,
    );
    expect(html).toContain("<section");
    expect(html).toContain("<h2");
    expect(html).toContain("Referências cruzadas");
    expect(html).toContain("(3)");
    expect(html).toContain(NATUREZA_REFS);
    expect(html.match(/<li/g)).toHaveLength(3);
    expect(html).not.toContain("Mostrar todas");
  });

  it("com mais de cinco linhas mostra só cinco e o link 'Mostrar todas as {n} {grupo}'", () => {
    const linhas = ["1", "2", "3", "4", "5", "6", "7"].map((id) => linha(id));
    const html = renderToStaticMarkup(
      <GrupoDeLigacoes
        rotulo={REFS_CRUZADAS}
        natureza={NATUREZA_REFS}
        linhas={linhas}
        hrefTodas="/passagem/mt-14.13-21?grupo=referencias-cruzadas"
      />,
    );
    expect(html.match(/<li/g)).toHaveLength(5);
    expect(html).toContain("Mostrar todas as 7 Referências cruzadas");
    expect(html).toContain('href="/passagem/mt-14.13-21?grupo=referencias-cruzadas"');
    expect(html).toContain("min-h-11");
  });

  it("o grupo 'Referências cruzadas' nunca recebe o texto 'Paralela' (D-13, D-34)", () => {
    const linhas = [linha("1"), linha("2"), linha("3"), linha("4"), linha("5"), linha("6")];
    const html = renderToStaticMarkup(
      <GrupoDeLigacoes
        rotulo={REFS_CRUZADAS}
        natureza={NATUREZA_REFS}
        linhas={linhas}
        hrefTodas="/passagem/mt-14.13-21?grupo=referencias-cruzadas"
      />,
    );
    expect(html).toContain("Referências cruzadas");
    expect(html).not.toContain("Paralela");
  });

  it("título de linha vindo do banco é escapado dentro do grupo (T-03-51)", () => {
    const html = renderToStaticMarkup(
      <GrupoDeLigacoes
        rotulo={REFS_CRUZADAS}
        natureza={NATUREZA_REFS}
        linhas={[linha("1", '<svg onload="alert(1)">')]}
        hrefTodas="/x"
      />,
    );
    expect(html).not.toContain('<svg onload="alert(1)">');
    expect(html).toContain("&lt;svg");
  });
});

describe("ComoLerOsRotulos", () => {
  it("fechado por padrão: o gatilho aparece, o texto não", () => {
    const html = renderToStaticMarkup(<ComoLerOsRotulos />);
    expect(html).toContain(COMO_LER_GATILHO);
    expect(html).toContain('data-state="closed"');
    expect(html).not.toContain(COMO_LER_TEXTO);
  });

  it("aberto, mostra o texto do UI-SPEC", () => {
    const html = renderToStaticMarkup(<ComoLerOsRotulos padraoAberto />);
    expect(html).toContain(COMO_LER_GATILHO);
    expect(html).toContain(COMO_LER_TEXTO);
  });
});
