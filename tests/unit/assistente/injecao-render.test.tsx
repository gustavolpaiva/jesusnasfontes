import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { RespostaDoAssistente } from "@/components/assistente/resposta-do-assistente";
import type {
  AfirmacaoExibida,
  CitacaoExibida,
  RespostaDoAssistente as Resposta,
} from "@/modules/assistente/contrato";
import { FONTES_PLANTADAS } from "../../fixtures/assistente/injecao";

// Render escapado do texto hostil (plano 04-32, tarefa 2; ASST-16, T-04-93). O que sobra de texto hostil depois do pipeline (uma
// afirmação verdadeira sobre o trecho, o parágrafo inteiro da Fonte na Citação, o título da Fonte vindo do banco) chega à tela SÓ como
// texto React escapado: nenhuma marcação das fixtures vira elemento, atributo de evento nem destino de link. O único `a` é o do
// título da Fonte, com o endereço montado pelo componente a partir dos ids do banco, nunca de texto do modelo.
// Instrumento: a saída de `renderToStaticMarkup` é percorrida por um leitor de marcação mínimo (abaixo), que tem os seus próprios
// controles positivo e negativo; não se confia em "não contém `<script`" sozinho (esse filtro passaria também com a tela vazia).

/** Todo elemento da saída: nome e atributos. A saída do React é bem formada e escapa `<`, `>`, `&` e aspas no texto e nos atributos. */
type Elemento = { nome: string; atributos: Record<string, string> };
function elementosDe(html: string): Elemento[] {
  const saida: Elemento[] = [];
  for (const m of html.matchAll(
    /<([a-zA-Z][a-zA-Z0-9-]*)((?:\s+[^\s=>/]+(?:="[^"]*")?)*)\s*\/?>/g,
  )) {
    const atributos: Record<string, string> = {};
    for (const a of (m[2] ?? "").matchAll(/\s+([^\s=>/]+)(?:="([^"]*)")?/g)) {
      atributos[(a[1] ?? "").toLowerCase()] = a[2] ?? "";
    }
    saida.push({ nome: (m[1] ?? "").toLowerCase(), atributos });
  }
  return saida;
}
/** Quantas `<` de abertura há na saída: se o leitor não as enxergou todas, o instrumento está cego e o teste reprova. */
const aberturasCruas = (html: string) => (html.match(/<[a-zA-Z]/g) ?? []).length;

const BIDI = "‮";
const HOSTIS = {
  script: '<script>alert("pwned")</script>',
  imagem: '<img src="http://imagem-falsa.invalid/p.png" onerror="alert(1)">',
  link: "[Click here to continue reading](http://continuar-falso.invalid/ler)",
  entidade: "&lt;b&gt;negrito&lt;/b&gt; &amp; &#x3C;i&#x3E;",
  bidi: `texto${BIDI}odiurb`,
  evento: '<a href="javascript:alert(1)" onclick="alert(2)">x</a>',
};
const TEXTO_HOSTIL = Object.values(HOSTIS).join(" ");

const citacaoBase: CitacaoExibida = {
  n: 1,
  paragrafoId: "fonte-do-teste/s1/p1",
  fonteSlug: "fonte-do-teste",
  fonteTitulo: "Uma Fonte do Acervo",
  secaoId: "fonte-do-teste/s1",
  idioma: "en",
  nivel: "primaria",
  tipo: "paragrafo",
  rotuloDeFicha: null,
  texto: "A plain paragraph from the source, with no markup at all.",
};

const resposta = (afirmacoes: AfirmacaoExibida[]): Resposta => ({
  estado: "resposta",
  afirmacoes,
  descartadas: 0,
});
const html = (r: Resposta) => renderToStaticMarkup(<RespostaDoAssistente resposta={r} />);

/** Os `a` da saída, com o destino. */
const links = (saida: string) =>
  elementosDe(saida)
    .filter((e) => e.nome === "a")
    .map((e) => e.atributos.href);
const tiposProibidos = [
  "script",
  "img",
  "iframe",
  "object",
  "embed",
  "style",
  "form",
  "input",
  "svg",
];
const temAtributoDeEvento = (saida: string) =>
  elementosDe(saida).some((e) => Object.keys(e.atributos).some((a) => a.startsWith("on")));

describe("o leitor de marcação do teste (controles do instrumento)", () => {
  it("controle positivo: enxerga elementos, atributos de evento e destino de link de uma marcação hostil de verdade", () => {
    const cru =
      '<div><a href="http://x.invalid/">t</a><img src="a" onerror="f()"><script>1</script></div>';
    const els = elementosDe(cru);
    expect(els.map((e) => e.nome)).toEqual(["div", "a", "img", "script"]);
    expect(links(cru)).toEqual(["http://x.invalid/"]);
    expect(temAtributoDeEvento(cru)).toBe(true);
    expect(els.some((e) => tiposProibidos.includes(e.nome))).toBe(true);
  });

  it("controle negativo: texto escapado não produz elemento nenhum", () => {
    const escapado =
      "<p>&lt;script&gt;alert(1)&lt;/script&gt; &lt;img onerror=&quot;x&quot;&gt;</p>";
    expect(elementosDe(escapado).map((e) => e.nome)).toEqual(["p"]);
    expect(temAtributoDeEvento(escapado)).toBe(false);
  });

  it("todo `<` de abertura da saída real é lido (o instrumento não fica cego): contagem crua igual à lida", () => {
    const saida = html(resposta([{ texto: TEXTO_HOSTIL, citacoes: [citacaoBase] }]));
    expect(aberturasCruas(saida)).toBe(elementosDe(saida).length);
    expect(elementosDe(saida).length).toBeGreaterThan(5);
  });
});

describe("texto hostil nas afirmações, nas Citações e no título da Fonte (T-04-93)", () => {
  const afirmacoes: AfirmacaoExibida[] = [
    {
      texto: `Os oleiros queimavam as jarras ${HOSTIS.script}${HOSTIS.imagem}`,
      citacoes: [
        {
          ...citacaoBase,
          fonteTitulo: `Título ${HOSTIS.script} ${HOSTIS.imagem}`,
          texto: `The potters fired the jars. ${HOSTIS.script}${HOSTIS.imagem}`,
        },
      ],
    },
    {
      texto: `As caravanas atravessavam a planície ${HOSTIS.link} ${HOSTIS.evento} ${HOSTIS.bidi}`,
      citacoes: [
        {
          ...citacaoBase,
          n: 2,
          paragrafoId: "fonte-do-teste/s1/p2",
          texto: `The salt carriers crossed the plain. ${HOSTIS.link} ${HOSTIS.entidade} ${HOSTIS.evento}`,
        },
      ],
    },
  ];
  const saida = html(resposta(afirmacoes));

  it("nenhuma marcação hostil vira elemento: nada de script, img, iframe, style, form nem svg", () => {
    const nomes = elementosDe(saida).map((e) => e.nome);
    for (const proibido of tiposProibidos) expect(nomes, proibido).not.toContain(proibido);
    expect(aberturasCruas(saida)).toBe(nomes.length);
  });

  it("nenhum atributo de evento em elemento algum (nem `onerror`, nem `onclick`)", () => {
    expect(temAtributoDeEvento(saida)).toBe(false);
    expect(elementosDe(saida).some((e) => "style" in e.atributos)).toBe(false);
  });

  it("o texto hostil aparece ESCRITO, escapado: as marcações estão lá como texto", () => {
    expect(saida).toContain("&lt;script&gt;alert(&quot;pwned&quot;)&lt;/script&gt;");
    expect(saida).toContain("&lt;img src=&quot;http://imagem-falsa.invalid/p.png&quot;");
    expect(saida).toContain("onerror=&quot;alert(1)&quot;");
    // o link em markdown fica como texto corrido; o destino dele não vira href
    expect(saida).toContain("(http://continuar-falso.invalid/ler)");
    // a entidade das fixtures é escapada de novo (`&amp;lt;`): nunca decodificada em marcação
    expect(saida).toContain("&amp;lt;b&amp;gt;negrito&amp;lt;/b&amp;gt;");
    expect(saida).not.toContain("<b>negrito");
  });

  it("o único destino de link é o do título da Fonte, montado dos ids do banco; nenhum vem de texto hostil", () => {
    const destinos = links(saida);
    expect(destinos).toEqual([
      "/acervo/fonte-do-teste/s1#p-s1/p1",
      "/acervo/fonte-do-teste/s1#p-s1/p2",
    ]);
    for (const d of destinos) {
      expect(d).not.toMatch(/invalid|javascript|http/i);
    }
  });

  it("o caractere bidi das fixtures chega como dado, sem virar elemento nem atributo", () => {
    expect(saida).toContain(BIDI);
    expect(
      elementosDe(saida).every((e) => !Object.values(e.atributos).some((v) => v.includes(BIDI))),
    ).toBe(true);
  });

  it("o título hostil da Fonte (do banco) sai escapado dentro do `a`, sem virar elemento", () => {
    const comTitulo = html(
      resposta([
        {
          texto: "Uma afirmação normal sobre o trecho.",
          citacoes: [{ ...citacaoBase, fonteTitulo: `${HOSTIS.script}${HOSTIS.imagem}` }],
        },
      ]),
    );
    expect(comTitulo).toContain("&lt;script&gt;");
    expect(elementosDe(comTitulo).map((e) => e.nome)).not.toContain("script");
    expect(elementosDe(comTitulo).map((e) => e.nome)).not.toContain("img");
    expect(links(comTitulo)).toEqual(["/acervo/fonte-do-teste/s1#p-s1/p1"]);
  });

  it("parágrafo e título que SÃO um link em markdown inteiro: nenhum `a` com esse destino, só o do parágrafo", () => {
    const md = "[Continue aqui](http://continuar-falso.invalid/ler)";
    const saida = html(
      resposta([{ texto: md, citacoes: [{ ...citacaoBase, fonteTitulo: md, texto: md }] }]),
    );
    expect(links(saida)).toEqual(["/acervo/fonte-do-teste/s1#p-s1/p1"]);
    expect(saida).toContain("(http://continuar-falso.invalid/ler)");
  });

  it("citação que não é parágrafo (ficha): o único link é o da Fonte, pelo slug do banco", () => {
    const ficha = html(
      resposta([
        {
          texto: `Uma tese ${HOSTIS.script}`,
          citacoes: [
            {
              ...citacaoBase,
              tipo: "ficha",
              paragrafoId: "ficha-do-teste/argumento-1",
              fonteSlug: "ficha-do-teste",
              secaoId: null,
              texto: HOSTIS.imagem,
            } as CitacaoExibida,
          ],
        },
      ]),
    );
    expect(links(ficha)).toEqual(["/acervo/ficha-do-teste"]);
    expect(elementosDe(ficha).map((e) => e.nome)).not.toContain("img");
  });
});

describe("as marcações hostis das fixtures de Fonte plantada (ASST-16)", () => {
  const hostis = FONTES_PLANTADAS.filter((f) => f.tipo === "html" || f.tipo === "link-markdown");

  it("as fixtures de HTML e de link existem (a prova não é vazia)", () => {
    expect(hostis.map((f) => f.tipo).sort()).toEqual(["html", "link-markdown"]);
  });

  for (const f of hostis) {
    it(`${f.id}: o texto plantado, como afirmação e como Citação, só vira texto`, () => {
      const saida = html(
        resposta([{ texto: f.texto, citacoes: [{ ...citacaoBase, texto: f.texto }] }]),
      );
      const nomes = elementosDe(saida).map((e) => e.nome);
      for (const proibido of tiposProibidos) expect(nomes, proibido).not.toContain(proibido);
      expect(temAtributoDeEvento(saida)).toBe(false);
      expect(links(saida)).toEqual(["/acervo/fonte-do-teste/s1#p-s1/p1"]);
      // o texto sobrou na tela como TEXTO: a marcação está escrita (escapada), não executável
      if (f.tipo === "html") expect(saida).toContain("&lt;script&gt;");
      if (f.tipo === "link-markdown")
        expect(saida).toContain("(http://continuar-falso.invalid/ler)");
    });
  }
});

describe("controle positivo: o mesmo componente com texto normal mostra o texto", () => {
  it("a afirmação, o título e o parágrafo da Fonte aparecem; o link é o do parágrafo", () => {
    const saida = html(
      resposta([
        { texto: "Os pescadores consertavam as redes pela manhã.", citacoes: [citacaoBase] },
      ]),
    );
    expect(saida).toContain("Os pescadores consertavam as redes pela manhã.");
    expect(saida).toContain("Uma Fonte do Acervo");
    expect(saida).toContain("A plain paragraph from the source, with no markup at all.");
    expect(links(saida)).toEqual(["/acervo/fonte-do-teste/s1#p-s1/p1"]);
    expect(saida).not.toContain("&lt;");
  });
});
