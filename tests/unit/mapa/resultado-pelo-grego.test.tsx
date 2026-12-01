import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ExplorarMapa } from "@/components/mapa/explorar-mapa";
import { mesclarGrego, ResultadoPeloGrego } from "@/components/mapa/resultado-pelo-grego";
import type { GregoDaBuscaDoMapa } from "@/modules/mapa/acoes-busca";
import type { PassagemDaBusca } from "@/modules/mapa/busca";
import { ROTULO_TITULO_PROPOSTO_POR_IA } from "@/modules/mapa/rotulos";
import { RESULTADO } from "@/modules/mapa/textos";

// O resultado "pelo grego" e o "Explorar" (plano 03-39; MAPA-03, MAPA-05, D-11, D-12). Mescla de páginas, versículo em
// dois grupos, "Outros versículos" com a nota do grego crítico, nenhum caractere grego e o gatilho que não existe
// quando a lista está vazia (Tema sem Ligação visível).

const chave = (c: number, v: number) => 43_000_000 + c * 1_000 + v;
const GREGO = /[Ͱ-Ͽἀ-῿]/;

const grupo = (translit: string, chaves: [number, string[]][], id = `id-${translit}`) => ({
  id,
  transliteracao: translit,
  glosaPt: translit === "agape" ? "amor" : "afeição",
  origem: "associacao-de-palavra" as const,
  versiculos: chaves.map(([c, tambemEm]) => ({ chave: c, tambemEm })),
});

describe("mesclarGrego", () => {
  const pagina1: GregoDaBuscaDoMapa = {
    grupos: [grupo("agape", [[chave(13, 34), []]])],
    outros: [{ chave: chave(14, 1) }],
  };
  const pagina2: GregoDaBuscaDoMapa = {
    grupos: [
      grupo("agape", [[chave(5, 1), []]]),
      grupo("phileo", [
        [chave(11, 3), []],
        [chave(12, 1), []],
      ]),
    ],
    outros: [{ chave: chave(2, 1), nota: "sem-grego-critico" }],
  };

  it("soma o mesmo lema, reordena por contagem e deixa tudo em ordem canônica", () => {
    const r = mesclarGrego(pagina1, pagina2);
    expect(r.grupos.map((g) => [g.transliteracao, g.versiculos.map((v) => v.chave)])).toEqual([
      ["agape", [chave(5, 1), chave(13, 34)]],
      ["phileo", [chave(11, 3), chave(12, 1)]],
    ]);
    expect(r.outros.map((o) => o.chave)).toEqual([chave(2, 1), chave(14, 1)]);
    expect(r.outros[0]?.nota).toBe("sem-grego-critico");
  });

  it("dois lemas com a MESMA transliteração continuam dois grupos ao somar páginas (rodada 1 do Codex)", () => {
    const a1: GregoDaBuscaDoMapa = {
      grupos: [
        grupo("tis", [[chave(1, 1), []]], "id-a"),
        grupo("tis", [[chave(1, 2), []]], "id-b"),
      ],
      outros: [],
    };
    const a2: GregoDaBuscaDoMapa = {
      grupos: [grupo("tis", [[chave(2, 1), []]], "id-b")],
      outros: [],
    };
    const r = mesclarGrego(a1, a2);
    expect(r.grupos.map((g) => [g.id, g.versiculos.map((v) => v.chave)])).toEqual([
      ["id-b", [chave(1, 2), chave(2, 1)]],
      ["id-a", [chave(1, 1)]],
    ]);
  });

  it("não muda as entradas", () => {
    const antes = JSON.stringify([pagina1, pagina2]);
    mesclarGrego(pagina1, pagina2);
    expect(JSON.stringify([pagina1, pagina2])).toBe(antes);
  });
});

describe("ResultadoPeloGrego", () => {
  const verso = (c: number, texto: string) => ({ chave: c, texto, fala: "nao" as const });
  const passagens: PassagemDaBusca[] = [
    {
      pericopeId: "x",
      titulo: "Pedro é restaurado",
      tituloPropostoPorIa: true,
      inicio: chave(21, 15),
      fim: chave(21, 17),
      versiculos: [
        verso(chave(21, 15), "tens amor por mim"),
        verso(chave(21, 16), "tens amor por mim"),
      ],
    },
    {
      pericopeId: null,
      titulo: null,
      tituloPropostoPorIa: false,
      inicio: chave(14, 1),
      fim: chave(14, 1),
      versiculos: [verso(chave(14, 1), "amor sem lema")],
    },
  ];
  const grego: GregoDaBuscaDoMapa = {
    grupos: [
      grupo("agape", [
        [chave(21, 15), ["phileo"]],
        [chave(21, 16), ["phileo"]],
      ]),
      grupo("phileo", [
        [chave(21, 15), ["agape"]],
        [chave(21, 16), ["agape"]],
      ]),
    ],
    outros: [{ chave: chave(14, 1), nota: "sem-grego-critico" }],
  };
  const html = renderToStaticMarkup(
    <ResultadoPeloGrego termo="amor" passagens={passagens} grego={grego} />,
  );

  it("traz o aviso de IA, o salto, um grupo por lema e 'Outros versículos'", () => {
    expect(html).toContain("A busca separou as palavras gregas por trás de “amor”.");
    expect(html).toContain(`aria-label="${RESULTADO.irParaOGrupo}"`);
    expect(html.match(/data-slot="grupo-de-lema"/g)).toHaveLength(2);
    expect(html).toContain('lang="grc-Latn"');
    expect(html).toContain('translate="no"');
    expect(html).toContain(RESULTADO.outrosVersiculos);
    expect(html).toContain("Inferida por IA");
    expect(html).toContain("Não revisada por pessoa");
  });

  it("o versículo nos dois grupos diz em qual outro aparece e leva o link da Passagem", () => {
    expect(html).toContain(RESULTADO.emDoisGrupos("phileo"));
    expect(html).toContain(RESULTADO.emDoisGrupos("agape"));
    // O título de Robertson é proposto por IA: leva a marca no link da Passagem (e a referência por extenso, que é nossa, não leva).
    expect(html).toContain(
      `${RESULTADO.passagemDoVersiculo("Pedro é restaurado")} ${ROTULO_TITULO_PROPOSTO_POR_IA}`,
    );
    expect(html).not.toContain(
      `${RESULTADO.passagemDoVersiculo("João 14:1")} ${ROTULO_TITULO_PROPOSTO_POR_IA}`,
    );
    // Sem título da seção, o link usa a referência por extenso do grupo.
    expect(html).toContain(RESULTADO.passagemDoVersiculo("João 14:1"));
  });

  it("o ausente do grego crítico fica em 'Outros versículos' com a nota", () => {
    expect(html).toContain(RESULTADO.semGregoCritico);
  });

  it("nenhum caractere grego na saída (controle positivo do instrumento)", () => {
    expect(GREGO.test("ἀγάπη")).toBe(true);
    expect(GREGO.test(html)).toBe(false);
  });
});

describe("ExplorarMapa", () => {
  const no = (id: string, nome: string, passagens = 1) => ({
    id,
    nome,
    nomeOriginal: null,
    passagens,
  });

  it("sem Tema com Ligação visível, o gatilho de Temas não existe", () => {
    const html = renderToStaticMarkup(
      <ExplorarMapa
        listas={{ pessoa: [no("a", "André")], lugar: [no("b", "Betsaida", 2)], tema: [] }}
      />,
    );
    expect(html).toContain(RESULTADO.pessoas(1));
    expect(html).toContain(RESULTADO.lugares(1));
    expect(html).not.toContain("Temas (");
  });

  it("todas as listas vazias não renderizam nada, nem o título", () => {
    const html = renderToStaticMarkup(
      <ExplorarMapa listas={{ pessoa: [], lugar: [], tema: [] }} />,
    );
    expect(html).toBe("");
  });
});
