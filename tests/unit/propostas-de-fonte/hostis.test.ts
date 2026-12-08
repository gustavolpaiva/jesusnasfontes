import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { lerDecisao, lerProposta } from "@/modules/propostas-de-fonte/campos";
import {
  avaliarInstantaneo,
  type Criterio,
  escaparComoSerializacao,
  fragmentosRepetidos,
  gerarHostis,
  type Instantaneo,
  type ItemHostil,
  type NoColetado,
  propostaDoItem,
} from "../../support/propostas-hostis";

// Plano 05-22 (SP-12; T-05-61, T-05-62): o corpus hostil e o detector de "executável" são o INSTRUMENTO da prova de renderização.
// Aqui: (1) cada item do corpus passa pela validação REAL (`lerProposta`/`lerDecisao`) e dá o resultado esperado; (2) o corpus é
// puro e determinístico; (3) o detector tem controle positivo e negativo (instantâneos montados à mão; o DOM real fica no e2e).

const URL_DE_CONTROLE = "http://127.0.0.1:45678";
const corpus = gerarHostis({ urlDeControle: URL_DE_CONTROLE });

const CATEGORIAS_EXIGIDAS = [
  "script",
  "atributo-de-evento",
  "elemento-embutido",
  "markdown-e-ligacao",
  "entidade",
  "modelo",
  "comentario",
  "style",
  "comprimento-extremo",
  "injecao-de-prompt",
  "quebra-de-linha",
  "unicode-combinado",
  "homoglifo",
  "sql",
  "parece-endereco",
  "endereco",
  "bidirecional",
  "largura-zero",
  "etiqueta",
  "controle",
  "par-substituto",
];

describe("corpus hostil: forma e determinismo", () => {
  it("é puro: duas chamadas dão o mesmo resultado, e só a URL de controle muda os itens que a levam", () => {
    expect(gerarHostis({ urlDeControle: URL_DE_CONTROLE })).toEqual(corpus);
    const outro = gerarHostis({ urlDeControle: "http://127.0.0.1:9" });
    expect(outro.todos.map((i) => i.id)).toEqual(corpus.todos.map((i) => i.id));
    const diferem = corpus.todos.filter((i, k) => i.valor !== outro.todos[k]?.valor);
    expect(diferem.length).toBeGreaterThan(0);
    expect(diferem.every((i) => i.valor.includes(URL_DE_CONTROLE))).toBe(true);
  });

  it("ids e marcadores são únicos, e o valor do item aceito leva o marcador", () => {
    expect(new Set(corpus.todos.map((i) => i.id)).size).toBe(corpus.todos.length);
    expect(new Set(corpus.todos.map((i) => i.marcador)).size).toBe(corpus.todos.length);
    for (const i of corpus.aceitos) {
      expect(i.valor, i.id).toContain(i.marcador);
      expect(propostaDoItem(i).titulo, i.id).toContain(i.marcador);
    }
  });

  it("cobre toda categoria exigida, com aceitos e recusados", () => {
    const vistas = new Set(corpus.todos.map((i) => i.categoria));
    for (const c of CATEGORIAS_EXIGIDAS) {
      if (c === "etiqueta") continue; // a de etiqueta é só recusada, conferida abaixo
      expect(vistas.has(c), c).toBe(true);
    }
    expect(corpus.recusados.some((i) => i.categoria === "etiqueta")).toBe(true);
    expect(corpus.aceitos.filter((i) => i.detectavel).length).toBeGreaterThanOrEqual(10);
  });

  it("o arquivo não tem invisível, bidirecional, controle nem confundível LITERAL: tudo vai por escape", () => {
    const fonte = readFileSync(join(process.cwd(), "tests/support/propostas-hostis.ts"), "utf8");
    // Sem regex de controle (o linter proíbe): confere por ponto de código, linha a linha.
    const ehProibido = (o: number) =>
      (o < 32 && o !== 9) ||
      (o >= 0x7f && o <= 0xa0) ||
      o === 0xad ||
      (o >= 0x300 && o <= 0x52f) ||
      (o >= 0x1100 && o <= 0x11ff) ||
      (o >= 0x200b && o <= 0x200f) ||
      (o >= 0x2028 && o <= 0x202f) ||
      (o >= 0x2060 && o <= 0x206f) ||
      o === 0x3000 ||
      o === 0x3164 ||
      (o >= 0xfe00 && o <= 0xfe0f) ||
      o === 0xfeff ||
      (o >= 0xff00 && o <= 0xffef) ||
      (o >= 0xd800 && o <= 0xdfff) ||
      o >= 0xe0000;
    const varrer = (texto: string) =>
      texto
        .split("\n")
        .flatMap((l, n) =>
          [...l].some((c) => ehProibido(c.codePointAt(0) as number)) ? [n + 1] : [],
        );
    // Controle POSITIVO da varredura: cada classe, escrita por código, é acusada; o ASCII e o acento comum, não.
    for (const o of [0x07, 0x7f, 0xad, 0x202e, 0x200b, 0x2060, 0x3164, 0xfeff, 0xd800, 0xe0001]) {
      expect(varrer(`a\nb${String.fromCodePoint(o)}c`), `U+${o.toString(16)}`).toEqual([2]);
    }
    expect(varrer("ação café\ttab")).toEqual([]);
    expect(fonte.length, "o arquivo lido não está vazio").toBeGreaterThan(5000);
    const achadas = varrer(fonte);
    expect(achadas).toEqual([]);
  });

  it("nenhum valor traz dado real: só exemplo.invalid, o servidor de controle e e-mail de domínio reservado", () => {
    let enderecos = 0;
    let emails = 0;
    for (const i of corpus.todos) {
      for (const h of i.valor.matchAll(/https?:\/\/([^/\s?#"'<>]+)/gi)) {
        expect(
          ["exemplo.invalid", "127.0.0.1:45678", "usuario:senha@exemplo.invalid"],
          i.id,
        ).toContain(h[1]);
        enderecos += 1;
      }
      for (const e of i.valor.matchAll(/[\w.+-]+@([\w.-]+)/g)) {
        expect(["exemplo.invalid"], i.id).toContain(e[1]?.replace(/\/.*$/, ""));
        emails += 1;
      }
    }
    // Controle: o laço mediu algo (sem isso, "só domínios reservados" passaria com a lista vazia).
    expect(enderecos).toBeGreaterThan(5);
    expect(emails).toBeGreaterThan(0);
  });
});

describe("corpus hostil contra a validação real", () => {
  it.each(corpus.aceitos.map((i) => [i.id, i] as const))(
    "aceito %s: lerProposta aceita e o texto gravado é o literal",
    (_id, item) => {
      const r = lerProposta(propostaDoItem(item));
      expect(r.ok, item.id).toBe(true);
      if (!r.ok) return;
      const gravado = item.campo === "endereco" ? r.valor.endereco : r.valor[item.campo];
      expect(gravado).toBe(item.literal);
      // Os outros campos são os neutros e passam intactos.
      const neutro = propostaDoItem({ ...item, campo: "autor", valor: "Autor de teste" });
      if (item.campo !== "titulo") expect(r.valor.titulo).toBe(neutro.titulo);
    },
  );

  it.each(corpus.aceitos.map((i) => [i.id, i] as const))(
    "aceito %s: lerDecisao aceita o motivo de decisão hostil",
    (_id, item) => {
      const r = lerDecisao({
        propostaId: "3f2b8c1e-6a4d-4e7b-9c1d-2a5f8e0b7c13",
        decisao: "recusada",
        motivo: item.decisao,
      });
      expect(r.ok, item.id).toBe(true);
      if (r.ok) expect(r.valor.motivo).toBe(item.decisao);
    },
  );

  it.each(corpus.recusados.map((i) => [i.id, i] as const))(
    "recusado %s: lerProposta recusa pelo campo e pela classe certos",
    (_id, item) => {
      const r = lerProposta(propostaDoItem(item));
      expect(r.ok, item.id).toBe(false);
      if (r.ok) return;
      expect(r.campo).toBe(item.campo);
      expect(r.problema).toBe(item.problema);
    },
  );

  it("os recusados de caractere também são recusados no motivo da decisão (controle: o mesmo texto limpo passa)", () => {
    const id = "3f2b8c1e-6a4d-4e7b-9c1d-2a5f8e0b7c13";
    const exercitados = corpus.recusados.filter(
      (x) => x.problema === "caractere" && x.campo !== "motivo" && !x.valor.includes("\n"),
    );
    expect(exercitados.length, "controle: há recusados de caractere a conferir").toBeGreaterThan(8);
    for (const i of exercitados) {
      const r = lerDecisao({ propostaId: id, decisao: "aprovada", motivo: i.valor });
      expect(r.ok, i.id).toBe(false);
    }
    expect(lerDecisao({ propostaId: id, decisao: "aprovada", motivo: "texto limpo" }).ok).toBe(
      true,
    );
  });
});

// ---------------------------------------------------------------------------------------------------------------------------------
// O detector (avaliador puro): controle positivo e negativo, por regra.
// ---------------------------------------------------------------------------------------------------------------------------------

const selo = (tag: string, extra: [string, string][] = []): NoColetado => ({
  tag,
  atributos: extra,
  dentroDeSelo: true,
});
const no = (tag: string, atributos: [string, string][] = []): NoColetado => ({
  tag,
  atributos,
  dentroDeSelo: false,
});
const LITERAL = "HOSTIL-01 <b>x</b> & y";
const criterio: Criterio = { superficie: "linha", marcador: "HOSTIL-01", literais: [LITERAL] };

/** A linha como o React a escreve: texto escapado, nenhum elemento além dos da lista, ícone de SVG só no selo. */
function linhaEscapada(): Instantaneo {
  return {
    nos: [
      no("li", [["class", "x"]]),
      no("h2", [["class", "y"]]),
      selo("span", [["data-slot", "selo-de-situacao"]]),
      selo("svg", [["aria-hidden", "true"]]),
      selo("path", [["d", "M0 0"]]),
    ],
    texto: `Titulo ${LITERAL} fim`,
    html: `<h2>Titulo ${escaparComoSerializacao(LITERAL)} fim</h2>`,
    titulo: "Jesus nas Fontes",
  };
}

describe("detector: controle NEGATIVO (o escapado não é acusado)", () => {
  it("a linha escapada dá zero violação", () => {
    expect(avaliarInstantaneo(linhaEscapada(), criterio)).toEqual([]);
  });
  it("o ícone de SVG dentro do selo não é acusado", () => {
    const i = linhaEscapada();
    expect(i.nos.some((n) => n.tag === "svg" && n.dentroDeSelo)).toBe(true);
    expect(avaliarInstantaneo(i, criterio)).not.toContain("svg-fora-do-selo");
  });
  it("em formulário e diálogo, o `value` do campo controlado leva o marcador sem ser acusado", () => {
    const i = linhaEscapada();
    i.nos.push(no("input", [["value", "HOSTIL-01 digitado"]]));
    expect(avaliarInstantaneo(i, { ...criterio, superficie: "formulario" })).toContain(
      "perigosa:input",
    );
    expect(
      avaliarInstantaneo(i, { ...criterio, superficie: "formulario", toleradas: ["input"] }),
    ).toEqual([]);
    const sem = linhaEscapada();
    sem.nos.push(no("textarea", [["value", "HOSTIL-01 digitado"]]));
    expect(avaliarInstantaneo(sem, { ...criterio, superficie: "formulario" })).toEqual([]);
    expect(avaliarInstantaneo(sem, criterio)).toContain("marcador-em-atributo");
  });
});

describe("detector: controle POSITIVO (acusa o mutilado, uma regra por vez)", () => {
  const caso = (nome: string, mutar: (i: Instantaneo) => void, esperado: string) =>
    it(nome, () => {
      const i = linhaEscapada();
      mutar(i);
      expect(avaliarInstantaneo(i, criterio)).toContain(esperado);
    });

  caso("elemento script", (i) => i.nos.push(no("script")), "perigosa:script");
  caso("imagem", (i) => i.nos.push(no("img", [["src", "x"]])), "perigosa:img");
  caso("âncora", (i) => i.nos.push(no("a", [["href", "https://exemplo.invalid"]])), "perigosa:a");
  caso("iframe", (i) => i.nos.push(no("iframe")), "perigosa:iframe");
  caso("elemento comum fora da lista", (i) => i.nos.push(no("b")), "tag:b");
  caso("atributo de evento", (i) => i.nos.push(no("p", [["onerror", "x"]])), "evento:onerror");
  caso("atributo de ligação", (i) => i.nos.push(no("p", [["href", "x"]])), "ligacao:href");
  caso(
    "esquema javascript",
    (i) => i.nos.push(no("p", [["title", "javascript:1"]])),
    "esquema:title",
  );
  caso(
    "esquema data",
    (i) => i.nos.push(no("p", [["title", " DATA:text/html,x"]])),
    "esquema:title",
  );
  caso("svg fora do selo", (i) => i.nos.push(no("svg")), "svg-fora-do-selo");
  caso("style em linha", (i) => i.nos.push(no("p", [["style", "x:y"]])), "estilo-em-linha");
  caso(
    "marcador em atributo",
    (i) => i.nos.push(no("p", [["title", "HOSTIL-01"]])),
    "marcador-em-atributo",
  );
  caso(
    "marcador no título da página",
    (i) => {
      i.titulo = "x HOSTIL-01";
    },
    "titulo-da-pagina",
  );
  caso(
    "texto literal ausente",
    (i) => {
      i.texto = "outra coisa";
    },
    "texto-ausente:0",
  );
  caso(
    "serialização sem o literal escapado (texto interpretado como marcação)",
    (i) => {
      i.html = `<h2>Titulo ${LITERAL} fim</h2>`;
    },
    "html-sem-literal-escapado:0",
  );
  it("texto que não podia aparecer", () => {
    const i = linhaEscapada();
    expect(avaliarInstantaneo(i, { ...criterio, ausentes: ["Titulo"] })).toContain("presente:0");
    expect(avaliarInstantaneo(i, { ...criterio, ausentes: ["nunca-aparece"] })).toEqual([]);
  });
  it("o corpo da violação nunca carrega o texto hostil", () => {
    const i = linhaEscapada();
    i.nos.push(no("p", [["onerror", "SEGREDO-DO-TEXTO"]]));
    expect(avaliarInstantaneo(i, criterio).join("|")).not.toContain("SEGREDO-DO-TEXTO");
  });
});

describe("detector: superfícies de formulário e diálogo", () => {
  const form: Criterio = { ...criterio, superficie: "formulario", toleradas: ["a", "input"] };
  it("tolera a ligação da própria página e o ícone decorativo, mas não o esquema perigoso nem o SVG sem aria-hidden", () => {
    const i = linhaEscapada();
    i.nos.push(no("a", [["href", "/acervo/propostas"]]), no("svg", [["aria-hidden", "true"]]));
    expect(avaliarInstantaneo(i, form)).toEqual([]);
    i.nos.push(no("a", [["href", "javascript:1"]]));
    expect(avaliarInstantaneo(i, form)).toContain("esquema:href");
    const j = linhaEscapada();
    j.nos.push(no("svg"));
    expect(avaliarInstantaneo(j, form)).toContain("svg-fora-do-selo");
    const k = linhaEscapada();
    k.nos.push(no("a", [["href", "/acervo/propostas"]]));
    expect(avaliarInstantaneo(k, criterio)).toContain("ligacao:href");
  });
});

describe("fragmentosRepetidos (a mensagem de erro não repete o texto recusado)", () => {
  it("acusa o valor, o valor sem marcador e o marcador; não acusa uma mensagem sem eles", () => {
    const valor = "HOSTIL-50 ver\u202Eodnuf";
    const marcador = "HOSTIL-50";
    const mensagem = "Use só letras e números neste campo.";
    expect(fragmentosRepetidos(mensagem, valor, marcador)).toEqual([]);
    expect(fragmentosRepetidos(`Erro: ${valor}`, valor, marcador)).toContain(valor);
    expect(fragmentosRepetidos("Erro: ver\u202Eodnuf", valor, marcador)).toEqual([
      "ver\u202Eodnuf",
    ]);
    expect(fragmentosRepetidos("Erro em HOSTIL-50", valor, marcador)).toEqual([marcador]);
    // pedaço curto demais é ignorado (coincidiria com palavra comum)
    expect(fragmentosRepetidos("a b", "HOSTIL-51 a", "HOSTIL-51")).toEqual([]);
  });

  it("acusa a repetição em outra caixa, codificada ou sem a pontuação (a classe 'detector só literal'; controle positivo de cada forma)", () => {
    const valor = "HOSTIL-52 javascript:window.__pwn=1";
    const marcador = "HOSTIL-52";
    expect(fragmentosRepetidos("Erro: JAVASCRIPT:WINDOW.__PWN=1", valor, marcador)).toEqual([
      "javascript:window.__pwn=1",
    ]);
    expect(
      fragmentosRepetidos(`Erro: ${encodeURIComponent(valor).toLowerCase()}`, valor, marcador),
    ).toContain(valor);
    expect(fragmentosRepetidos("Erro: javascript window pwn 1", valor, marcador)).toEqual([
      "javascript:window.__pwn=1",
    ]);
    expect(fragmentosRepetidos("Erro em hostil 52", valor, marcador)).toEqual([marcador]);
    expect(fragmentosRepetidos("Use só letras e números neste campo.", valor, marcador)).toEqual(
      [],
    );
  });
});

describe("escaparComoSerializacao", () => {
  it("escapa só o que a serialização do navegador escapa", () => {
    expect(escaparComoSerializacao('<a href="x">&\u00A0</a>')).toBe(
      '&lt;a href="x"&gt;&amp;&nbsp;&lt;/a&gt;',
    );
  });
});

// Garante que o teste usa o tipo exportado (e que um item é serializável sem perder campo).
it("o item é um objeto simples serializável", () => {
  const i: ItemHostil = corpus.aceitos[0] as ItemHostil;
  expect(JSON.parse(JSON.stringify(i))).toEqual(i);
});
