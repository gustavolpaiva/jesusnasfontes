import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ComparacaoDeEdicoes } from "@/modules/temas/comparacao-de-edicoes";
import { EstudosDoTema } from "@/modules/temas/estudos-do-tema";
import { FontesDoTema } from "@/modules/temas/fontes-do-tema";
import { Glossario } from "@/modules/temas/glossario";
import { Nota } from "@/modules/temas/nota";
import { NotasDaPassagem } from "@/modules/temas/notas-da-passagem";
import { ROTULO_DA_NOTA } from "@/modules/temas/textos";
import {
  ESTUDOS,
  FONTES,
  GLOSSARIO_DE_TESTE,
  LINHAS,
  NOTA_DE_PALAVRA,
  NOTA_DE_VARIANTE,
} from "./dados";

const GREGO = /\p{Script=Greek}/u;
const nota = (n: typeof NOTA_DE_PALAVRA, aberta = true, contexto: "tema" | "estudo" = "tema") =>
  renderToStaticMarkup(
    <ul>
      <Nota nota={n} abertaDeInicio={aberta} contexto={contexto} />
    </ul>,
  );

/** Nenhum `<div>` (nem outro bloco) pode aparecer dentro de um `<p>`: o React 19 trata como erro de hidratação. */
function blocoDentroDeParagrafo(html: string): boolean {
  return /<p[ >](?:(?!<\/p>).)*<(?:div|ul|ol|p|h[1-6]|section)[ >]/s.test(html);
}

describe("Nota de palavra", () => {
  const html = nota(NOTA_DE_PALAVRA);

  it("o termo grego leva lang grc e a classe grego, com a transliteração ao lado", () => {
    expect(html).toMatch(/<span lang="grc"[^>]*class="grego[^"]*"[^>]*>μακάριος<\/span>/);
    expect(html).toContain('lang="grc-Latn"');
    expect(html).toContain("makarios");
    expect(html).toContain("Eco em hebraico: ashre, feliz, afortunado");
  });

  it("mostra a palavra da Bíblia Livre, a Fonte com Nível e o Grau proposto por IA", () => {
    expect(html).toContain("Na Bíblia Livre: ");
    expect(html).toContain('data-nivel="academica"');
    expect(html).toContain('data-nivel="primaria"');
    expect(html).toContain('data-origem="ia"');
    expect(html).toContain("O Grau vale para o que a Fonte diz sobre o termo");
  });

  it("o trecho grego citado sai em grego, com a classe grego", () => {
    expect(html).toMatch(/<q lang="grc"[^>]*class="grego /);
  });

  it("sem eco e sem Citação de passagem, as linhas somem", () => {
    const sem = nota({
      ...NOTA_DE_PALAVRA,
      palavra: { termo: "x", transliteracao: "x", eco: null },
      citacoes: NOTA_DE_PALAVRA.citacoes.slice(0, 1),
    });
    expect(sem).not.toContain("Eco em");
    expect(sem).not.toContain("Na Bíblia Livre");
  });
});

describe("Nota de variante", () => {
  const html = nota(NOTA_DE_VARIANTE);

  it("lista os testemunhos com o estado em palavra, e conta só os lidos na frase de limite", () => {
    expect(html).toContain('data-slot="testemunhos"');
    expect(html).toContain("traz");
    expect(html).toContain("omite");
    expect(html).toContain("acrescentado por corretor");
    expect(html).toContain("primeira mão");
    expect(html).toContain("século IV, estimativa");
    expect(html).toContain("Lemos três testemunhos. Esta nota não diz qual leitura é a original.");
  });

  it("não mostra nenhum caractere grego na tela, nem o trecho grego citado", () => {
    expect(html).not.toMatch(GREGO);
    expect(html).toContain('lang="grc-Latn"');
    expect(html).toContain("eike orgizomenos");
  });

  it("liga à comparação na página do Tema e, no Estudo, à rota do Tema", () => {
    expect(html).toContain('href="#comparacao-40005022"');
    const noEstudo = nota(NOTA_DE_VARIANTE, true, "estudo");
    expect(noEstudo).toContain('href="/temas/sermao-do-monte#comparacao-40005022"');
    expect(noEstudo).not.toContain("Os Estudos e o Acervo pedem conta.");
  });
});

describe("Marca de IA e estrutura", () => {
  it("a marca completa está em toda nota aberta, e o chip na linha fechada", () => {
    for (const n of [NOTA_DE_PALAVRA, NOTA_DE_VARIANTE]) {
      expect(nota(n)).toContain(ROTULO_DA_NOTA);
      const fechada = nota(n, false);
      expect(fechada).toContain('data-slot="proposta-por-ia"');
      expect(fechada).toContain('data-state="closed"');
    }
  });

  it("nenhum bloco dentro de parágrafo e nenhuma palavra proibida", () => {
    const todo = [
      nota(NOTA_DE_PALAVRA),
      nota(NOTA_DE_VARIANTE),
      renderToStaticMarkup(
        <ComparacaoDeEdicoes linhas={LINHAS} notas={[NOTA_DE_VARIANTE]} credito="Crédito." />,
      ),
      renderToStaticMarkup(<Glossario entradas={GLOSSARIO_DE_TESTE} abertoDeInicio />),
      renderToStaticMarkup(<FontesDoTema fontes={FONTES} />),
      renderToStaticMarkup(<EstudosDoTema estudos={ESTUDOS} />),
      renderToStaticMarkup(<NotasDaPassagem notas={[NOTA_DE_PALAVRA]} abertoDeInicio />),
    ];
    for (const html of todo) {
      expect(blocoDentroDeParagrafo(html)).toBe(false);
      expect(html).not.toMatch(/verificada|dangerouslySetInnerHTML|<table|shadow/i);
    }
  });

  it("texto de nota é texto, nunca marcação", () => {
    const html = nota({ ...NOTA_DE_PALAVRA, texto: "<img src=x onerror=alert(1)>" });
    expect(html).toContain("&lt;img src=x");
    expect(html).not.toContain("<img");
  });
});

describe("ComparacaoDeEdicoes", () => {
  const html = renderToStaticMarkup(
    <ComparacaoDeEdicoes linhas={LINHAS} notas={[NOTA_DE_VARIANTE]} credito="Crédito." />,
  );

  it("mostra todas as linhas que diferem e a frase fixa", () => {
    expect(html.match(/data-slot="comparacao-linha"/g)).toHaveLength(3);
    expect(html).toContain("Mesma equipe de tradução, duas bases gregas.");
    expect(html).toContain('data-edicao="n4"');
    expect(html).toContain('data-edicao="tr"');
  });

  it("a linha 'O que muda' só existe onde há nota de variante", () => {
    expect(html.match(/data-slot="o-que-muda"/g)).toHaveLength(1);
    expect(html).toContain(NOTA_DE_VARIANTE.resumo);
    expect(html).toContain(`href="#nota-${NOTA_DE_VARIANTE.id}"`);
    expect(html.match(/Ver a nota/g)).toHaveLength(1);
  });

  it("O1: mesmo quando só a marca difere, 'O que muda' preserva o resumo da nota", () => {
    const primeira = LINHAS[0];
    if (!primeira) throw new Error("Fixture de comparação vazia");
    const linha = {
      ...primeira,
      exibida: "Mesmo texto",
      recebida: "Mesmo texto",
      duvidosoNaExibida: true,
      notaId: NOTA_DE_VARIANTE.id,
    };
    const html = renderToStaticMarkup(
      <ComparacaoDeEdicoes linhas={[linha]} notas={[NOTA_DE_VARIANTE]} credito={null} />,
    );
    expect(html).toContain(NOTA_DE_VARIANTE.resumo);
    expect(html).toContain("marcado como ausente");
  });

  it("versículo ausente numa edição não deixa coluna vazia", () => {
    expect(html).toContain("Esta edição não traz este versículo.");
  });

  it("lista vazia não renderiza o bloco", () => {
    expect(
      renderToStaticMarkup(<ComparacaoDeEdicoes linhas={[]} notas={[]} credito={null} />),
    ).toBe("");
  });
});

describe("Blocos vazios não renderizam", () => {
  it("Notas da Passagem, Glossário, Fontes e Estudos", () => {
    expect(renderToStaticMarkup(<NotasDaPassagem notas={[]} />)).toBe("");
    expect(renderToStaticMarkup(<Glossario entradas={[]} />)).toBe("");
    expect(renderToStaticMarkup(<FontesDoTema fontes={[]} />)).toBe("");
    expect(renderToStaticMarkup(<EstudosDoTema estudos={[]} />)).toBe("");
  });
});

describe("Notas da Passagem, Glossário, Fontes e Estudos", () => {
  it("o bloco do Estudo vem fechado, com a contagem, e aberto traz a nota e o link do Tema", () => {
    const fechado = renderToStaticMarkup(<NotasDaPassagem notas={[NOTA_DE_PALAVRA]} />);
    expect(fechado).toContain("Notas sobre o texto · 1");
    expect(fechado).not.toContain('data-slot="nota"');
    const aberto = renderToStaticMarkup(
      <NotasDaPassagem notas={[NOTA_DE_PALAVRA]} abertoDeInicio />,
    );
    expect(aberto).toContain('data-slot="nota"');
    expect(aberto).toContain('href="/temas/sermao-do-monte"');
  });

  it("glossário separa palavras de testemunhos e liga à nota", () => {
    const html = renderToStaticMarkup(<Glossario entradas={GLOSSARIO_DE_TESTE} abertoDeInicio />);
    expect(html).toContain("Palavras · 1");
    expect(html).toContain("Testemunhos e edições · 1");
    expect(html).toContain(`href="#nota-${NOTA_DE_PALAVRA.id}"`);
    expect(html).toMatch(/lang="grc"[^>]*class="grego/);
    const so = renderToStaticMarkup(<Glossario entradas={[GLOSSARIO_DE_TESTE[1] as never]} />);
    expect(so).not.toContain("Palavras ·");
  });

  it("fontes sem link e Estudos com aviso antes da lista", () => {
    const fontes = renderToStaticMarkup(<FontesDoTema fontes={FONTES} />);
    expect(fontes).not.toContain("<a ");
    expect(fontes).toContain("Edição consultada: 2ª edição");
    const estudos = renderToStaticMarkup(<EstudosDoTema estudos={ESTUDOS} />);
    expect(estudos.indexOf("pedem conta")).toBeLessThan(
      estudos.indexOf('data-slot="estudos-do-tema"'),
    );
    expect(estudos).toContain('href="/estudos/as-bem-aventurancas"');
    expect(estudos).toContain("cerca de 10 minutos");
  });
});
