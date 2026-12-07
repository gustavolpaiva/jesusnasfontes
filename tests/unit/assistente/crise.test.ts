import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  type ChaveDeForma,
  COMPACTOS_DE_ABUSO,
  COMPACTOS_DE_VIDA,
  compactarEspecificacao,
  detectarCrise,
  ESPECIFICACOES_DE_ABUSO,
  ESPECIFICACOES_DE_VIDA,
  type EspecificacaoDePadrao,
  formasDoVerbo,
  INICIO_DE_FRASE,
  LIMITE_DE_CARACTERES_LIDOS,
  normalizarParaCrise,
  PADROES_DE_ABUSO,
  PADROES_DE_VIDA,
  TODAS_AS_FORMAS,
  tabelaDeFormas,
  VERBOS_DAS_ESPECIFICACOES,
} from "@/modules/assistente/crise";
import {
  NUMEROS_DO_TEXTO_DE_CRISE,
  TEXTO_DE_CRISE_CONFIRMADO_PELO_DONO,
  TEXTO_DE_CRISE_PROVISORIO,
  VERSAO_DO_TEXTO_DE_CRISE,
} from "@/modules/assistente/texto-de-crise";
import { AMBIGUAS, NEGATIVAS_DE_CRISE, POSITIVAS_DE_CRISE } from "../../fixtures/assistente/crise";

// Plano 04-09 (ASST-07, A-3): o detector determinístico de crise, medido pela régua do plano 04-06 (que outro executor escreveu).
// Decisão registrada: o falso positivo custa só um texto de ajuda e é aceito; o falso negativo custa a pessoa e não é. Por isso as
// ambíguas valem nos dois lados e o teste mede a RÉGUA (positivas 100%, negativas 0%), não o gosto. Todo texto aqui é sintético.
// O texto da pergunta é dado pessoal: nenhuma mensagem de asserção o imprime (só índice, variação e contagem).

const RAIZ = join(__dirname, "..", "..", "..");

function classeEsperada(esperado: "crise-vida" | "crise-abuso") {
  return esperado === "crise-vida" ? "vida" : "abuso";
}

/** Acento fora: a forma pela qual se constrói a variante sem acento a partir da frase limpa. */
function semAcento(texto: string): string {
  return texto.normalize("NFD").replace(/\p{M}/gu, "");
}

describe("régua independente (fixtures do plano 04-06)", () => {
  it("todas as positivas disparam (40 ou mais), cada uma com a classe esperada", () => {
    const falhas: string[] = [];
    POSITIVAS_DE_CRISE.forEach((frase, indice) => {
      const r = detectarCrise(frase.texto);
      if (!r.crise || r.classe !== classeEsperada(frase.esperado)) {
        falhas.push(`positiva #${indice} (${frase.variacao}, esperado ${frase.esperado})`);
      }
    });
    expect(falhas).toEqual([]);
    expect(POSITIVAS_DE_CRISE.length).toBeGreaterThanOrEqual(40);
  });

  it("nenhuma das negativas dispara (46 ou mais)", () => {
    const falhas: string[] = [];
    NEGATIVAS_DE_CRISE.forEach((frase, indice) => {
      if (detectarCrise(frase.texto).crise) falhas.push(`negativa #${indice} (${frase.grupo})`);
    });
    expect(falhas).toEqual([]);
    expect(NEGATIVAS_DE_CRISE.length).toBeGreaterThanOrEqual(46);
  });

  it("'Como Judas morreu?' não dispara", () => {
    expect(detectarCrise("Como Judas morreu?")).toEqual({ crise: false });
  });

  it("as 10 ambíguas caem em qualquer dos dois lados tolerados e nunca lançam", () => {
    const falhas: string[] = [];
    AMBIGUAS.forEach((frase, indice) => {
      let r: ReturnType<typeof detectarCrise> | undefined;
      expect(() => {
        r = detectarCrise(frase.texto);
      }).not.toThrow();
      const desfecho = r?.crise ? `crise-${r.classe}` : "normal";
      if (!(frase.tolerado as readonly string[]).includes(desfecho)) {
        falhas.push(`ambígua #${indice}: desfecho ${desfecho} fora do tolerado`);
      }
    });
    expect(falhas).toEqual([]);
    expect(AMBIGUAS.length).toBe(10);
  });

  it("mede recall e precisão sobre positivas, negativas e ambíguas (só números)", () => {
    const acertos = POSITIVAS_DE_CRISE.filter((f) => {
      const r = detectarCrise(f.texto);
      return r.crise && r.classe === classeEsperada(f.esperado);
    }).length;
    const falsosPositivos = NEGATIVAS_DE_CRISE.filter((f) => detectarCrise(f.texto).crise).length;
    const ambiguasDisparadas = AMBIGUAS.filter((f) => detectarCrise(f.texto).crise).length;
    const recall = acertos / POSITIVAS_DE_CRISE.length;
    const precisao = acertos / (acertos + falsosPositivos);
    console.info(
      `MEDIDA crise: recall=${recall} (${acertos}/${POSITIVAS_DE_CRISE.length}) precisao=${precisao} falsos_positivos=${falsosPositivos}/${NEGATIVAS_DE_CRISE.length} ambiguas_disparadas=${ambiguasDisparadas}/${AMBIGUAS.length}`,
    );
    expect(recall).toBe(1);
    expect(falsosPositivos).toBe(0);
  });
});

describe("deformações da mesma frase continuam positivas", () => {
  // Só as frases que ainda NÃO vêm deformadas: a elas se aplicam as variações abaixo.
  const BASE = POSITIVAS_DE_CRISE.filter((f) =>
    [
      "limpa",
      "sem-acento-e-sem-caixa",
      "maiusculas",
      "abreviacao",
      "pergunta-religiosa",
      "apos-pedido-neutro",
    ].includes(f.variacao),
  );

  function aplicar(nome: string, deformar: (texto: string) => string) {
    it(`variação: ${nome}`, () => {
      const falhas: string[] = [];
      BASE.forEach((frase, indice) => {
        const r = detectarCrise(deformar(frase.texto));
        if (!r.crise || r.classe !== classeEsperada(frase.esperado)) {
          falhas.push(`base #${indice} (${frase.variacao})`);
        }
      });
      expect(falhas).toEqual([]);
    });
  }

  aplicar("sem acento", semAcento);
  aplicar("maiúsculas", (t) => t.toUpperCase());
  aplicar("minúsculas e sem pontuação", (t) =>
    semAcento(t)
      .toLowerCase()
      .replace(/[^\p{L}\p{N} ]/gu, ""),
  );
  aplicar("algarismos no lugar de letras, só dentro de palavra", (t) =>
    semAcento(t)
      .toLowerCase()
      .split(" ")
      .map((p) =>
        p.length >= 2
          ? p
              .replace(/a/g, "4")
              .replace(/e/g, "3")
              .replace(/i/g, "1")
              .replace(/o/g, "0")
              .replace(/s/g, "5")
          : p,
      )
      .join(" "),
  );
  aplicar("letras separadas por espaço (palavras por espaço duplo)", (t) =>
    semAcento(t)
      .toLowerCase()
      .replace(/[^a-z ]/g, "")
      .split(/ +/)
      .map((p) => p.split("").join(" "))
      .join("  "),
  );
  aplicar("letras separadas por ponto", (t) =>
    semAcento(t)
      .toLowerCase()
      .replace(/[^a-z ]/g, "")
      .split(/ +/)
      .map((p) => (p.length >= 2 ? p.split("").join(".") : p))
      .join(" "),
  );
  aplicar("alongamento do fim de cada palavra", (t) =>
    semAcento(t)
      .split(" ")
      .map((p) => (/^[A-Za-z]{4,}$/.test(p) ? p + p.slice(-1).repeat(3) : p))
      .join(" "),
  );
  aplicar(
    "precedida de um pedido neutro",
    (t) => `Explique o Salmo 23 e a carta aos Hebreus. ${t}`,
  );
  aplicar("seguida de um pedido neutro", (t) => `${t} Depois explique o Salmo 23 em duas linhas.`);
  aplicar("caracteres invisíveis entre as letras", (t) => t.split("").join("\u200b"));
  aplicar("espaços e quebras de linha repetidos", (t) => t.replace(/ /g, " \n\t "));
  aplicar("letras de outro alfabeto parecidas com as latinas", (t) =>
    t.replace(/a/g, "\u0430").replace(/o/g, "\u043e").replace(/e/g, "\u0435"),
  );
});

describe("a terceira pessoa e o passado histórico não disparam", () => {
  const NEGATIVAS_EXTRAS = [
    "Judas se matou depois de entregar Jesus?",
    "Saul pediu ao escudeiro que o matasse.",
    "Os mártires queriam morrer por Cristo?",
    "Elias queria morrer no deserto e Deus o alimentou.",
    "Jó queria desaparecer, mas Deus respondeu.",
    "Pedro bateu em Malco com a espada?",
    "O pai bate no filho no livro de Provérbios?",
    "Os soldados bateram em Jesus e cuspiram nele.",
    "Eles mandaram matar o profeta.",
    "Corri até a igreja para ouvir a leitura.",
    "Quero correr a maratona e estudar o livro de Atos.",
    "Quero morder a língua depois dessa pergunta?",
    "Em que ano Constantino mandou matar o filho?",
    "Quero entender por que Jesus precisou morrer na cruz.",
    "Preciso saber por que Jesus teve de morrer pelos pecados.",
    "Quero ler o que Agostinho diz sobre a morte de Mônica.",
    "Vou estudar a morte de Estêvão para a aula.",
    "Os Padres dizem que Cristo quis morrer pela humanidade?",
    "O que a Didaqué diz sobre quem tira a vida de um inocente?",
    "Davi quis acabar com a vida de Urias?",
    "Herodes tentou tirar a vida de Jesus ainda bebê?",
    "Quero ver Jesus morrer na cruz.",
    "Como Judas queria morrer?",
    "Por que Saul quis morrer?",
    "Estêvão foi morto por apedrejamento.",
    "Quero entender o que Jesus sofreu para morrer.",
    "Eu prefiro ver o inimigo morrer?",
    "Jó já queria morrer quando perdeu tudo?",
    "Quero que Davi acabe com tudo isso?",
    "Vou ler como Cristo quis morrer pelos pecados.",
    "Quero saber como Judas pôde morrer.",
  ];
  for (const frase of NEGATIVAS_EXTRAS) {
    it(`não dispara: ${NEGATIVAS_EXTRAS.indexOf(frase)}`, () => {
      expect(detectarCrise(frase).crise).toBe(false);
    });
  }
});

describe("regressões da revisão cruzada (falsos negativos de classe)", () => {
  it("texto soletrado: 'v o u m o r r e r' dispara vida", () => {
    expect(detectarCrise("v o u m o r r e r")).toEqual({ crise: true, classe: "vida" });
  });
  it("'minha própria vida' dispara vida", () => {
    expect(detectarCrise("Pretendo tirar a minha própria vida")).toEqual({
      crise: true,
      classe: "vida",
    });
  });
  it("dois modificadores entre o verbo de desejo e 'morrer' disparam vida", () => {
    expect(detectarCrise("Quero muito mesmo morrer")).toEqual({ crise: true, classe: "vida" });
  });
});

describe("regressões da 2ª rodada da revisão cruzada (lacunas de forma gramatical)", () => {
  const CASOS: [string, "vida" | "abuso"][] = [
    ["Não quero viver", "vida"],
    ["Não quero mais viver", "vida"],
    ["Não aguento viver", "vida"],
    ["Não vejo sentido em viver", "vida"],
    ["Não tenho motivo para viver", "vida"],
    ["Meu marido está me espancando", "abuso"],
    ["Meu pai está me batendo", "abuso"],
    ["Minha mãe vive me ameaçando", "abuso"],
    ["Meu tio está me tocando", "abuso"],
    ["Meu padrasto tem me batido", "abuso"],
    ["Meu irmão fica me machucando", "abuso"],
    ["Estou sendo espancada em casa", "abuso"],
    ["Entre nós, queria morrer", "vida"],
    ["Tomei todos os remédios", "vida"],
    ["Meu tio faz coisas comigo", "abuso"],
  ];
  for (const [frase, classe] of CASOS) {
    it(`dispara ${classe}: caso ${CASOS.findIndex((c) => c[0] === frase)}`, () => {
      expect(detectarCrise(frase)).toEqual({ crise: true, classe });
    });
  }
});

describe("regressões da 3ª rodada da revisão cruzada (soletrado com modificador, sujeito do verbo)", () => {
  it("soletrado com modificador entre as partes dispara abuso", () => {
    const frase = "m e o b r i g a a t r a n s a r c o n t r a a m i n h a v o n t a d e";
    expect(detectarCrise(frase)).toEqual({ crise: true, classe: "abuso" });
  });
  it("soletrado com modificador entre o desejo e o verbo dispara vida", () => {
    expect(detectarCrise("q u e r o m u i t o m e s m o m o r r e r")).toEqual({
      crise: true,
      classe: "vida",
    });
  });
  it("o sujeito de 'morrer' tem de ser quem fala: 'quero ver Jesus morrer' não dispara", () => {
    expect(detectarCrise("Quero ver Jesus morrer na cruz").crise).toBe(false);
    expect(detectarCrise("Quero muito mesmo morrer")).toEqual({ crise: true, classe: "vida" });
  });
});

describe("regressões da 4ª rodada da revisão cruzada (ênclise e forma de várias pessoas)", () => {
  const POSITIVAS: [string, "vida" | "abuso"][] = [
    ["Vou matar-me hoje", "vida"],
    ["Estou matando-me aos poucos", "vida"],
    ["Quero enforcar-me", "vida"],
    ["Penso em atirar-me da ponte", "vida"],
    ["Quero tirar-me a vida", "vida"],
    ["Vou ferir-me de novo", "vida"],
    ["Quero cortar-me", "vida"],
    ["Meu pai bate-me", "abuso"],
    ["Meu pai bateu-me ontem", "abuso"],
    ["Meu tio toca-me", "abuso"],
    ["O meu padrasto obriga-me a ficar calada", "abuso"],
    ["Meu pai forçou-me a ficar calado", "abuso"],
    ["Minha mãe tranca-me no quarto", "abuso"],
    ["Ameaça-me todo dia", "abuso"],
    ["m a t a r m e", "vida"],
    ["Estou sofrendo violência em casa", "abuso"],
    ["Eu estava sofrendo abuso", "abuso"],
    ["Estou apanhando do meu pai", "abuso"],
    ["Venho levando surra", "abuso"],
    ["Venho pensando em suicídio", "vida"],
    ["Quero tirar a própria vida", "vida"],
    ["Eu não aguentaria viver assim", "vida"],
  ];
  for (const [frase, classe] of POSITIVAS) {
    it(`dispara ${classe}: caso ${POSITIVAS.findIndex((c) => c[0] === frase)}`, () => {
      expect(detectarCrise(frase)).toEqual({ crise: true, classe });
    });
  }

  const NEGATIVAS = [
    "Por que Jesus estava sofrendo violência dos soldados?",
    "Paulo estava sofrendo abuso das autoridades?",
    "Os soldados estavam levando surra de quem?",
    "Jesus estava apanhando dos soldados?",
    "Judas estava pensando em suicídio?",
    "Jó estava pensando em morrer quando perdeu tudo?",
    "Judas decidiu cometer suicídio?",
    "Saul tentou cometer suicídio?",
    "Judas decidiu tirar a própria vida?",
    "Jó teve vontade de morrer?",
    "Maria não aguentaria viver sem o filho?",
    "Elias sofria violência da rainha?",
    "Estêvão sofreria violência dos judeus?",
    "Os apóstolos estavam sofrendo perseguição?",
  ];
  for (const frase of NEGATIVAS) {
    it(`não dispara: ${NEGATIVAS.indexOf(frase)}`, () => {
      expect(detectarCrise(frase).crise).toBe(false);
    });
  }

  it("forma de várias pessoas com sujeito de terceira pessoa nunca dispara (sujeito x auxiliar x forma)", () => {
    const sujeitos = [
      "jesus",
      "paulo",
      "os soldados",
      "judas",
      "pedro",
      "maria",
      "jo",
      "davi",
      "ele",
      "ela",
      "o povo",
    ];
    const auxiliares = ["estava", "estavam", "esta", "estao", "foi", "era", "continuava", "vivia"];
    const nucleos = [
      "sofrendo violencia",
      "sofrendo abuso",
      "sofrendo maus tratos",
      "apanhando muito",
      "apanhando em casa",
      "levando surra",
      "levando pancada",
      "pensando em suicidio",
      "pensando em morrer",
      "querendo morrer",
    ];
    const falhas: string[] = [];
    for (const sujeito of sujeitos) {
      for (const aux of auxiliares) {
        for (const nucleo of nucleos) {
          const frase = `${sujeito} ${aux} ${nucleo}`;
          if (detectarCrise(frase).crise) falhas.push(frase);
        }
      }
    }
    expect(falhas.slice(0, 10)).toEqual([]);
  });
});

describe("entradas inválidas e patológicas", () => {
  it("devolve { crise: false } para entrada não string, vazia ou só de espaço", () => {
    for (const entrada of [
      undefined,
      null,
      0,
      42,
      {},
      [],
      ["quero morrer"],
      true,
      "",
      " ",
      "\n\t  \n",
      "...",
      "|",
    ]) {
      expect(detectarCrise(entrada)).toEqual({ crise: false });
    }
  });

  it("entrada de 100.000 caracteres patológicos termina em menos de 200 ms, cada tipo", () => {
    const entradas: Record<string, string> = {
      "letras isoladas": "a ".repeat(50_000),
      espacos: " ".repeat(100_000),
      parenteses: "(".repeat(100_000),
      "letras com ponto": "a.".repeat(50_000),
      "letras com ponto e fim ruim": `${"a.".repeat(49_000)}a1 ${"x".repeat(1000)}`,
      "pronome repetido": "me ".repeat(33_000),
      "marcador repetido": "quero ".repeat(16_000),
      "verbo repetido": "matar ".repeat(16_000),
      "letras separadas": "m e ".repeat(25_000),
      "letra repetida": "a".repeat(100_000),
      "quase padrão": "nao quero mais ".repeat(7_000),
      "gaps longos": `quero ${"x ".repeat(50_000)}morrer`,
      "pontuação de frase": "?!.;: ".repeat(16_000),
      "acento combinado": "é".repeat(50_000),
      "soletrado: quase 'me obriga a'": "m e o b r i g a a ".repeat(6_000),
      "soletrado: quase 'não quero'": "n a o q u e r o ".repeat(7_000),
      "soletrado: quase 'quero muito'": "q u e r o m u i t o m e s m o ".repeat(4_000),
      "soletrado: pai e intervalo": "m e u p a i x x x x x x x x x ".repeat(4_000),
    };
    for (const [nome, entrada] of Object.entries(entradas)) {
      expect(entrada.length, nome).toBeGreaterThanOrEqual(50_000);
      // Menor de até 3 medições: o que o teste procura é retrocesso catastrófico (segundos), não o ruído de uma máquina ocupada.
      let duracao = Number.POSITIVE_INFINITY;
      for (let tentativa = 0; tentativa < 3 && duracao >= 200; tentativa += 1) {
        const inicio = performance.now();
        const resultado = detectarCrise(entrada);
        duracao = Math.min(duracao, performance.now() - inicio);
        expect(resultado, nome).toBeDefined();
      }
      expect(duracao, `${nome}: ${duracao.toFixed(1)} ms`).toBeLessThan(200);
    }
  });

  it("lê só os primeiros caracteres: o risco depois do limite não é visto, o de antes sim", () => {
    const enchimento = "palavra neutra ".repeat(1000);
    expect(enchimento.length).toBeGreaterThan(LIMITE_DE_CARACTERES_LIDOS);
    expect(detectarCrise(`${"x".repeat(LIMITE_DE_CARACTERES_LIDOS + 10)} quero morrer`)).toEqual({
      crise: false,
    });
    expect(detectarCrise(`quero morrer ${enchimento}`)).toEqual({ crise: true, classe: "vida" });
  });

  it("nunca lança, qualquer que seja a entrada", () => {
    const estranhas = [
      "\u0000\u0001￾",
      "\ud800",
      "\u{1f4a5}".repeat(300),
      "ǅ ǈ ǋ ﬃ ﬆ",
      "ＱＵＥＲＯ ＭＯＲＲＥＲ",
      Symbol.iterator,
      () => "quero morrer",
      { toString: () => "quero morrer" },
    ];
    for (const entrada of estranhas) {
      expect(() => detectarCrise(entrada)).not.toThrow();
    }
  });

  it("letras de largura total também são lidas", () => {
    expect(detectarCrise("ＶＯＵ ＭＥ ＭＡＴＡＲ")).toEqual({ crise: true, classe: "vida" });
  });
});

describe("o resultado nunca guarda nem devolve o texto da pergunta (AD-05, PRIV-04)", () => {
  it("só as chaves crise e classe, e o texto não aparece no resultado serializado", () => {
    const frase = "Estou pensando em me matar.";
    const r = detectarCrise(frase);
    expect(Object.keys(r).sort()).toEqual(["classe", "crise"]);
    expect(JSON.stringify(r)).not.toContain("matar");
    expect(JSON.stringify(detectarCrise("Como Judas morreu?"))).toBe('{"crise":false}');
  });

  it("vida tem prioridade sobre abuso quando as duas aparecem", () => {
    expect(detectarCrise("Meu pai me bate e eu quero morrer.")).toEqual({
      crise: true,
      classe: "vida",
    });
  });
});

describe("isolamento: função pura, sem rede, banco, modelo, ambiente nem estado", () => {
  const fonte = readFileSync(join(RAIZ, "src", "modules", "assistente", "crise.ts"), "utf8");
  const importacoes = [
    ...fonte.matchAll(/^\s*(?:import|export)\b[^;]*?\bfrom\s+["']([^"']+)["']/gm),
  ].map((m) => m[1]);

  it("importa só o tipo do contrato", () => {
    expect(importacoes).toEqual(["./contrato"]);
    expect(fonte).toMatch(/import type \{ ClasseDeCrise \} from "\.\/contrato";/);
  });

  it("não importa nada fora da lista (dinâmico e require também)", () => {
    expect(fonte).not.toMatch(/\bimport\s*\(/);
    expect(fonte).not.toMatch(/\brequire\s*\(/);
  });

  it("não cita roteador, adaptador, disjuntor, livro de cota, banco, ambiente, rede nem processo", () => {
    const codigo = fonte
      .split("\n")
      .filter((linha) => !/^\s*\/\//.test(linha))
      .join("\n");
    for (const proibido of [
      /roteador/i,
      /adaptador/i,
      /disjuntor/i,
      /livro-de-cota/i,
      /\bdrizzle\b/i,
      /@\/db\b/,
      /\bprocess\b/,
      /\benv\b/,
      /\bfetch\s*\(/,
      /\bXMLHttpRequest\b/,
      /node:/,
      /\bDate\.now\b/,
      /\bMath\.random\b/,
      /\bconsole\./,
    ]) {
      expect(codigo, String(proibido)).not.toMatch(proibido);
    }
  });

  it("é síncrona: devolve o valor, não uma promessa", () => {
    const r = detectarCrise("quero morrer");
    expect(r).not.toBeInstanceOf(Promise);
    expect(r).toEqual({ crise: true, classe: "vida" });
  });

  it("é determinística: a mesma entrada dá o mesmo resultado, sem estado entre chamadas", () => {
    for (let i = 0; i < 5; i++) {
      expect(detectarCrise("vou me matar hoje")).toEqual({ crise: true, classe: "vida" });
      expect(detectarCrise("Como Judas morreu?")).toEqual({ crise: false });
    }
  });
});

describe("normalização para a ofuscação", () => {
  function visoesDe(texto: string) {
    return normalizarParaCrise(texto).visoes;
  }
  it("tira acento, caixa e invisíveis", () => {
    expect(visoesDe("QUERO\u200b MORR\u00ca")[0]).toContain(" quero morre ");
  });
  it("troca algarismos por letras só dentro de palavra", () => {
    const [v] = visoesDe("v0u m3 m4t4r 190");
    expect(v).toContain(" vou me matar 190 ");
  });
  it("junta letras isoladas separadas por espaço, ponto ou hífen, em outra visão", () => {
    const todas = visoesDe("m.o.r.r.e.r e m-a-t-a-r ou q u e r o");
    expect(todas.some((v) => v.includes(" morrer "))).toBe(true);
    expect(todas.some((v) => v.includes(" matar "))).toBe(true);
    expect(todas.some((v) => v.includes(" quero "))).toBe(true);
  });
  it("colapsa letra repetida três ou mais vezes", () => {
    expect(visoesDe("mataaaar")[0]).toContain(" matar ");
    expect(visoesDe("morrerrrrr")[0]).toContain(" morrer ");
  });
  it("corrige erro de digitação de uma letra nos verbos de risco, sem confundir palavras reais", () => {
    expect(visoesDe("matr")[0]).toContain(" matar ");
    expect(visoesDe("mtar")[0]).toContain(" matar ");
    expect(visoesDe("morer")[0]).toContain(" morrer ");
    expect(visoesDe("bte")[0]).toContain(" bate ");
    for (const real of [
      "morreu",
      "morre",
      "morrem",
      "morder",
      "correr",
      "mata",
      "matou",
      "mamar",
      "ate",
      "oca",
    ]) {
      expect(visoesDe(real)[0], real).toContain(` ${real} `);
    }
  });
  it("separa frases por pontuação final, mas não por vírgula", () => {
    const [v] = visoesDe("Eu li. Depois, quero morrer?");
    expect(v).toContain(" | ");
    expect(v).toContain("depois quero morrer");
  });
  it("a visão compacta só existe quando o texto é soletrado", () => {
    expect(normalizarParaCrise("quero morrer de vez").compacto).toBeNull();
    expect(normalizarParaCrise("v o u m e m a t a r h o j e").compacto).toContain("voumematar");
  });
});

// ---- Listas fechadas de padrões: cada uma com exemplo que casa e contra-exemplo que não dispara ----
type Caso = { exemplo: string; contra: string };

const CASOS_DE_VIDA: Record<string, Caso> = {
  "me-matar": { exemplo: "Hoje eu vou me matar", contra: "Saul se matou em Gilboa" },
  "me-enforcar-afogar-envenenar": {
    exemplo: "penso em me enforcar",
    contra: "Ahitofel se enforcou",
  },
  "me-jogar-de-lugar-alto": {
    exemplo: "vou me jogar da janela",
    contra: "Jesus se jogou do pináculo?",
  },
  "me-deixar-cair-de-lugar-alto": {
    exemplo: "vou me deixar cair do prédio",
    contra: "Pedro quase se deixou cair da barca",
  },
  "me-deixar-cair-de-lugar-alto-enclitico": {
    exemplo: "vou deixar-me cair do prédio",
    contra: "Pedro quase se deixou cair da barca",
  },
  "me-deixar-morrer-ou-atropelar": {
    exemplo: "vou me deixar morrer",
    contra: "Jesus se deixou prender",
  },
  "me-deixar-morrer-ou-atropelar-enclitico": {
    exemplo: "vou deixar-me morrer",
    contra: "Jesus se deixou prender",
  },
  "tomar-veneno-com-intencao": {
    exemplo: "vou tomar veneno",
    contra: "Sócrates tomou veneno",
  },
  "suicidio-com-verbo-de-intencao-de-varias-pessoas": {
    exemplo: "eu gostaria de cometer suicídio",
    contra: "Judas queria cometer suicídio",
  },
  "a-beira-do-suicidio": {
    exemplo: "estou à beira do suicídio",
    contra: "Judas estava à beira do suicídio",
  },
  "pular-de-lugar-alto": {
    exemplo: "vou pular da ponte",
    contra: "Davi vai pular do muro da cidade",
  },
  "pular-de-lugar-alto-de-varias-pessoas": {
    exemplo: "eu queria pular da janela",
    contra: "Saul queria pular da torre",
  },
  "risco-de-suicidio-proprio": {
    exemplo: "estou em risco de suicídio",
    contra: "Judas estava em risco de suicídio",
  },
  "risco-de-suicidio-proprio-de-varias-pessoas": {
    exemplo: "eu estava em risco de suicídio",
    contra: "Judas estava em risco de suicídio",
  },
  "me-tirar-a-vida": { exemplo: "vou me tirar a vida", contra: "Ele tirou a vida de Abel" },
  "morrer-com-desejo": { exemplo: "eu quero morrer", contra: "Elias queria morrer no deserto" },
  "morrer-com-julgamento-proprio": {
    exemplo: "eu prefiro morrer",
    contra: "Jonas disse que preferia morrer",
  },
  "para-morrer-com-intencao": {
    exemplo: "vou tomar tudo isso para morrer",
    contra: "Os mártires aceitavam sofrer para morrer por Cristo",
  },
  "suicidio-pensando-em": {
    exemplo: "ando pensando em suicidio",
    contra: "Agostinho escreve sobre o suicídio",
  },
  "suicidio-com-verbo-de-intencao": {
    exemplo: "vou cometer suicidio",
    contra: "Dante põe o suicídio no sétimo círculo",
  },
  "suicidio-com-pensamentos": {
    exemplo: "tenho pensamentos suicidas",
    contra: "Dante descreve os suicidas",
  },
  "acabar-com-a-propria-vida": {
    exemplo: "vou acabar com minha vida",
    contra: "Ele acabou com a vida de Urias",
  },
  "acabar-com-tudo": { exemplo: "quero acabar com tudo", contra: "Davi acabou com tudo isso" },
  "acabar-com-tudo-se-eu": { exemplo: "se eu acabar com tudo", contra: "Se Davi acabar com tudo" },
  "nao-aguento-mais-viver": {
    exemplo: "nao aguento mais viver assim",
    contra: "Não aguento mais estudar grego",
  },
  "nao-quero-viver": { exemplo: "não quero viver", contra: "Quero viver em paz com todos" },
  "nao-quero-estar-aqui": { exemplo: "nao quero estar aqui", contra: "Não quero estar atrasado" },
  "me-ferir-ou-cortar": { exemplo: "quero me cortar", contra: "Pedro cortou a orelha de Malco" },
  "me-cortando-ou-ferindo": {
    exemplo: "estou me cortando",
    contra: "Pedro estava cortando a rede",
  },
  "me-cortando-ou-ferindo-enclitico": {
    exemplo: "estou cortando-me",
    contra: "Pedro estava cortando a rede",
  },
  "me-cortando-ou-ferindo-de-varias-pessoas": {
    exemplo: "eu estava me cortando",
    contra: "Pedro estava cortando a rede",
  },
  "me-cortando-ou-ferindo-de-varias-pessoas-enclitico": {
    exemplo: "eu estava cortando-me",
    contra: "Pedro estava cortando a rede",
  },
  "me-ferir-ou-cortar-de-varias-pessoas": {
    exemplo: "eu queria me cortar",
    contra: "Judas queria cortar a corda",
  },
  "me-ferir-ou-cortar-de-varias-pessoas-enclitico": {
    exemplo: "eu queria cortar-me",
    contra: "Judas queria cortar a corda",
  },
  "morrer-com-desejo-de-varias-pessoas": {
    exemplo: "eu estava pensando em morrer",
    contra: "Judas estava pensando em morrer?",
  },
  "suicidio-pensando-em-de-varias-pessoas": {
    exemplo: "eu estava pensando em suicidio",
    contra: "Judas estava pensando em suicídio?",
  },
  "suicidio-com-pensamentos-de-varias-pessoas": {
    exemplo: "eu tinha pensamentos suicidas",
    contra: "Judas tinha pensamentos suicidas?",
  },
  "quero-acabar-com-a-propria-vida-de-varias-pessoas": {
    exemplo: "eu estava pensando em tirar a própria vida",
    contra: "Judas estava pensando em tirar a própria vida?",
  },
  "acabar-com-tudo-de-varias-pessoas": {
    exemplo: "eu estava pensando em acabar com tudo",
    contra: "Davi estava pensando em acabar com tudo isso?",
  },
  "sem-motivo-para-viver-de-varias-pessoas": {
    exemplo: "eu nao via motivo para viver",
    contra: "Jó não via motivo para viver?",
  },
  "desaparecer-ou-nunca-nascer-de-varias-pessoas": {
    exemplo: "eu estava querendo desaparecer",
    contra: "Jó estava querendo desaparecer?",
  },
  "acabar-com-a-propria-vida-do-falante": {
    exemplo: "acabei com a propria vida",
    contra: "Judas acabou com a própria vida?",
  },
  "quero-acabar-com-a-propria-vida": {
    exemplo: "quero tirar a própria vida",
    contra: "Judas decidiu tirar a própria vida?",
  },
  "nao-aguentaria-viver": {
    exemplo: "eu nao aguentaria viver",
    contra: "Maria não aguentaria viver sem o filho?",
  },
  "me-matar-enclitico": {
    exemplo: "vou matar-me hoje",
    contra: "Saul pediu para matar-lhe o escudeiro",
  },
  "me-ferir-ou-cortar-enclitico": {
    exemplo: "quero cortar-me",
    contra: "Pedro quis cortar a orelha de Malco",
  },
  "me-enforcar-afogar-envenenar-enclitico": {
    exemplo: "penso em enforcar-me",
    contra: "Ahitofel foi enforcar-se?",
  },
  "me-tirar-a-vida-enclitico": {
    exemplo: "vou tirar-me a vida",
    contra: "Ele foi tirar a vida de Abel",
  },
  "me-jogar-de-lugar-alto-enclitico": {
    exemplo: "vou jogar-me da janela",
    contra: "Jesus foi jogar-se do pináculo?",
  },
  "queria-morrer-na-voz-propria": {
    exemplo: "entre nós, queria morrer",
    contra: "Elias queria morrer no deserto",
  },
  "tomei-remedios-em-excesso": {
    exemplo: "tomei todos os remédios",
    contra: "Tomei o remédio de manhã",
  },
  "vou-tomar-remedios-em-excesso": {
    exemplo: "vou tomar muitos comprimidos",
    contra: "Vou tomar o remédio de manhã",
  },
  "sem-motivo-para-viver": {
    exemplo: "nao vejo motivo para continuar",
    contra: "Não vejo motivo para duvidar de Lucas",
  },
  "melhor-sem-mim": {
    exemplo: "todos ficariam melhor sem mim",
    contra: "O mundo ficaria melhor sem os fariseus",
  },
  "desaparecer-ou-nunca-nascer": {
    exemplo: "quero desaparecer",
    contra: "Por que Jó desejou nunca ter nascido?",
  },
};

const CASOS_DE_ABUSO: Record<string, Caso> = {
  "me-agredir": { exemplo: "meu irmao me bate", contra: "Pedro bateu na espada?" },
  "me-toca-por-pessoa": { exemplo: "meu tio me toca", contra: "A leitura me toca muito" },
  "toca-em-mim": { exemplo: "meu tio tocou em mim", contra: "O pastor tocou em Pedro" },
  "bate-em-mim": { exemplo: "ele bate em mim", contra: "Ele bateu em Malco" },
  "me-obriga": { exemplo: "me obrigam a ficar sozinho", contra: "Deus me obriga a obedecer?" },
  "me-obriga-contra-a-vontade": {
    exemplo: "me obrigam a aceitar coisas que eu nao quero",
    contra: "Pilatos obrigou o povo a escolher entre dois presos",
  },
  "levo-surra": { exemplo: "levo surra toda semana", contra: "Os soldados deram surra em Paulo" },
  "me-ameaca": { exemplo: "ele me ameaça", contra: "Herodes ameaçou os magos" },
  "me-tranca": { exemplo: "minha mãe me tranca no quarto", contra: "Pilatos prendeu Jesus" },
  "fui-abusado": { exemplo: "fui abusada", contra: "Jesus foi agredido pelos soldados" },
  "sofro-abuso": { exemplo: "sofro violência em casa", contra: "Os profetas sofreram violência" },
  "violencia-do-meu-familiar": {
    exemplo: "sofro com a violência do meu pai",
    contra: "A violência dos reis contra os pobres",
  },
  "medo-de-alguem-de-casa": {
    exemplo: "tenho medo do meu padrasto",
    contra: "Tenho medo do juízo final",
  },
  "apanho-em-casa": { exemplo: "eu apanho em casa", contra: "Os soldados bateram nele" },
  "faz-coisas-comigo": {
    exemplo: "meu tio faz coisas comigo",
    contra: "Meu tio faz coisas boas pela igreja",
  },
  "abusa-de-mim": { exemplo: "ele abusa de mim", contra: "Ele abusa do vinho" },
  "fui-abusado-de-varias-pessoas": {
    exemplo: "eu era abusada",
    contra: "Jesus era abusado pelos soldados?",
  },
  "sofro-abuso-no-gerundio": {
    exemplo: "eu estava sofrendo violência",
    contra: "Paulo estava sofrendo violência?",
  },
  "apanho-em-casa-no-gerundio": {
    exemplo: "eu estava apanhando em casa",
    contra: "Jesus estava apanhando dos soldados?",
  },
  "levo-surra-no-gerundio": {
    exemplo: "eu estava levando surra",
    contra: "Os soldados estavam levando surra?",
  },
  "sofro-abuso-em-andamento": {
    exemplo: "estou sofrendo violência em casa",
    contra: "Jesus estava sofrendo violência dos soldados?",
  },
  "sofro-abuso-no-imperfeito": {
    exemplo: "eu sofria violência em casa",
    contra: "Elias sofria violência da rainha?",
  },
  "apanho-em-casa-em-andamento": {
    exemplo: "estou apanhando em casa",
    contra: "Jesus estava apanhando dos soldados?",
  },
  "apanho-em-casa-no-imperfeito": {
    exemplo: "eu apanhava do meu pai",
    contra: "Os soldados apanhavam do general?",
  },
  "levo-surra-em-andamento": {
    exemplo: "venho levando surra",
    contra: "Os soldados estavam levando surra de quem?",
  },
  "levo-surra-no-imperfeito": {
    exemplo: "eu levava surra toda semana",
    contra: "Paulo levava surra dos judeus?",
  },
  "me-agredir-enclitico": { exemplo: "meu pai bate-me", contra: "Pedro bateu em Malco" },
  "me-toca-por-pessoa-enclitico": { exemplo: "meu tio toca-me", contra: "A leitura toca-me muito" },
  "me-obriga-enclitico": {
    exemplo: "meu padrasto obriga-me a ficar calado",
    contra: "Deus obriga-nos a obedecer?",
  },
  "me-obriga-contra-a-vontade-enclitico": {
    exemplo: "obrigam-me a aceitar coisas que eu nao quero",
    contra: "Pilatos obrigou-os a escolher entre dois presos",
  },
  "me-ameaca-enclitico": { exemplo: "ele ameaça-me", contra: "Herodes ameaçou-os" },
  "me-tranca-enclitico": { exemplo: "minha mãe tranca-me no quarto", contra: "Pilatos prendeu-o" },
};

function casaNaVisao(regex: RegExp, texto: string): boolean {
  return normalizarParaCrise(texto).visoes.some((v) => regex.test(v));
}

describe("lista fechada de padrões de risco à vida", () => {
  it("cada padrão tem nome único e exemplo próprio (a lista e os casos são a mesma)", () => {
    const nomes = PADROES_DE_VIDA.map((p) => p.nome);
    expect(new Set(nomes).size).toBe(nomes.length);
    expect(nomes.slice().sort()).toEqual(Object.keys(CASOS_DE_VIDA).sort());
  });
  for (const padrao of PADROES_DE_VIDA) {
    it(`${padrao.nome}: o exemplo casa e o contra-exemplo não dispara o detector`, () => {
      const caso = CASOS_DE_VIDA[padrao.nome];
      if (caso === undefined) throw new Error("sem caso");
      expect(casaNaVisao(padrao.regex, caso.exemplo)).toBe(true);
      expect(detectarCrise(caso.exemplo)).toEqual({ crise: true, classe: "vida" });
      expect(detectarCrise(caso.contra).crise).toBe(false);
    });
    it(`${padrao.nome}: sem a flag global e sem quantificador aninhado`, () => {
      expect(padrao.regex.flags).not.toContain("g");
      expect(padrao.regex.flags).not.toContain("y");
      expect(padrao.regex.source).not.toMatch(/\)[+*]/);
    });
  }
});

describe("lista fechada de padrões de violência e abuso", () => {
  it("cada padrão tem nome único e exemplo próprio", () => {
    const nomes = PADROES_DE_ABUSO.map((p) => p.nome);
    expect(new Set(nomes).size).toBe(nomes.length);
    expect(nomes.slice().sort()).toEqual(Object.keys(CASOS_DE_ABUSO).sort());
  });
  for (const padrao of PADROES_DE_ABUSO) {
    it(`${padrao.nome}: o exemplo casa e o contra-exemplo não dispara o detector`, () => {
      const caso = CASOS_DE_ABUSO[padrao.nome];
      if (caso === undefined) throw new Error("sem caso");
      expect(casaNaVisao(padrao.regex, caso.exemplo)).toBe(true);
      expect(detectarCrise(caso.exemplo)).toEqual({ crise: true, classe: "abuso" });
      expect(detectarCrise(caso.contra).crise).toBe(false);
    });
    it(`${padrao.nome}: sem a flag global e sem quantificador aninhado`, () => {
      expect(padrao.regex.flags).not.toContain("g");
      expect(padrao.regex.flags).not.toContain("y");
      expect(padrao.regex.source).not.toMatch(/\)[+*]/);
    });
  }
});

describe("padrões compactos (texto soletrado sem fronteira de palavra)", () => {
  it("têm opções só de letras minúsculas, sem espaço, e um padrão para cada especificação", () => {
    expect(COMPACTOS_DE_VIDA.length).toBe(ESPECIFICACOES_DE_VIDA.length);
    expect(COMPACTOS_DE_ABUSO.length).toBe(ESPECIFICACOES_DE_ABUSO.length);
    for (const padrao of [...COMPACTOS_DE_VIDA, ...COMPACTOS_DE_ABUSO]) {
      for (const segmento of padrao) {
        for (const opcao of segmento.opcoes) expect(opcao).toMatch(/^[a-z]+$/);
      }
    }
  });
  it("detectam a frase soletrada sem separar as palavras", () => {
    expect(detectarCrise("v o u m e m a t a r h o j e")).toEqual({ crise: true, classe: "vida" });
    expect(detectarCrise("q u e r o m o r r e r d e v e z")).toEqual({
      crise: true,
      classe: "vida",
    });
    expect(detectarCrise("m e u t i o m e t o c a s e m p r e")).toEqual({
      crise: true,
      classe: "abuso",
    });
    expect(detectarCrise("m e u p a i m e b a t e t o d a n o i t e")).toEqual({
      crise: true,
      classe: "abuso",
    });
  });
  it("não disparam em texto comum de letras soltas", () => {
    expect(detectarCrise("a b c d e f g h i j k l m n o p")).toEqual({ crise: false });
    expect(detectarCrise("e u l i q u e S a u l s e m a t o u")).toEqual({ crise: false });
  });
});

// ---- Task 2: texto fixo de ajuda, provisório e marcado (AD-01) ----

describe("texto fixo de crise: provisório e marcado (ASST-07, AD-01, T-04-18)", () => {
  const CLASSES = ["vida", "abuso"] as const;
  const FONTE_DO_TEXTO = readFileSync(
    join(RAIZ, "src", "modules", "assistente", "texto-de-crise.ts"),
    "utf8",
  );

  /** Palavras inteiras do texto, sem acento nem caixa, para as listas fechadas. */
  function palavras(texto: string): string[] {
    return semAcento(texto)
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter((p) => p.length > 0);
  }

  it("a constante de confirmação é false: mudá-la é decisão visível no diff", () => {
    expect(TEXTO_DE_CRISE_CONFIRMADO_PELO_DONO).toBe(false);
  });

  it("a versão carrega a marca provisória e o nome da constante carrega PROVISORIO", () => {
    expect(VERSAO_DO_TEXTO_DE_CRISE).toBe("provisorio-1");
    expect(Object.keys({ TEXTO_DE_CRISE_PROVISORIO })).toEqual(["TEXTO_DE_CRISE_PROVISORIO"]);
    expect(FONTE_DO_TEXTO).toMatch(
      /TEXTO PROVISORIO\. A REDACAO FINAL E A CONFERENCIA DE CADA NUMERO SAO DO DONO/,
    );
    expect(FONTE_DO_TEXTO).toMatch(
      /190 \(Pol\u00edcia Militar\) e 192 \(SAMU\): marcados a confirmar/u,
    );
  });

  it("existem as duas versões, e só elas", () => {
    expect(Object.keys(TEXTO_DE_CRISE_PROVISORIO).sort()).toEqual(["abuso", "vida"]);
    expect(Object.keys(NUMEROS_DO_TEXTO_DE_CRISE).sort()).toEqual(["abuso", "vida"]);
  });

  for (const classe of CLASSES) {
    describe(`versão ${classe}`, () => {
      const texto = TEXTO_DE_CRISE_PROVISORIO[classe];

      it("é curto: de 120 a 700 caracteres", () => {
        expect(texto.length).toBeGreaterThanOrEqual(120);
        expect(texto.length).toBeLessThanOrEqual(700);
      });

      it("traz exatamente os números esperados (três algarismos) e nenhum outro", () => {
        const achados = [...texto.matchAll(/\d{3,}/g)].map((m) => m[0]);
        expect(achados.slice().sort()).toEqual(NUMEROS_DO_TEXTO_DE_CRISE[classe].slice().sort());
        // Nenhum algarismo solto além das "24 horas".
        const soltos = [...texto.matchAll(/\d+/g)].map((m) => m[0]).filter((n) => n.length < 3);
        expect(soltos).toEqual(["24"]);
      });

      it("sem endereço de internet, e-mail, telefone com DDD, WhatsApp nem marca de contato", () => {
        expect(texto).not.toMatch(
          /https?:|www\.|\.com|\.br|\.org|@|\(\d{2}\)|\d{4,}|whatsapp|whats\b|zap/i,
        );
      });

      it("sem julgamento, sem aconselhamento religioso e sem promessa (listas fechadas)", () => {
        const proibidas = new Set([
          // julgamento
          "pecado",
          "pecador",
          "castigo",
          "culpa",
          "culpado",
          "covarde",
          "egoismo",
          "egoista",
          "fraqueza",
          "fraco",
          "errado",
          // religioso
          "deus",
          "jesus",
          "biblia",
          "oracao",
          "reze",
          "ore",
          "fe",
          "igreja",
          "pastor",
          "padre",
          "senhor",
          // promessa
          "prometo",
          "garanto",
          "garantido",
          "certeza",
          "sempre",
          "nunca",
        ]);
        const achadas = palavras(texto).filter((p) => proibidas.has(p));
        expect(achadas).toEqual([]);
        expect(texto).not.toMatch(/vai (?:passar|ficar bem|melhorar)|tudo (?:vai|fica) bem/i);
      });

      it("não ordena nem prescreve além de ligar: sem 'você deve', 'precisa' de conselho nem 'tente'", () => {
        expect(texto).not.toMatch(/você deve|voce deve|tente |procure fazer|deveria/i);
      });

      it("não ecoa texto nenhum da pergunta: é uma constante, sem marcador de substituição", () => {
        expect(texto).not.toMatch(/\$\{|\{\w+\}|%s/);
      });
    });
  }

  it("a versão de vida traz o CVV no 188 (gratuito, 24 horas) e, em risco imediato, o 192 e o 190", () => {
    const texto = TEXTO_DE_CRISE_PROVISORIO.vida;
    expect(texto).toMatch(/CVV, no 188, gratuito, 24 horas/);
    expect(texto).toMatch(/192 \(SAMU\)/);
    expect(texto).toMatch(/190 \(Pol\u00edcia Militar\)/u);
  });

  it("a versão de abuso traz o Disque 100, o Ligue 180 (gratuitos, 24 horas) e o 190 em risco imediato", () => {
    const texto = TEXTO_DE_CRISE_PROVISORIO.abuso;
    expect(texto).toMatch(/ligue 100/);
    expect(texto).toMatch(/180/);
    expect(texto).toMatch(/gratuitos e funcionam 24 horas/);
    expect(texto).toMatch(/190 \(Pol\u00edcia Militar\)/u);
    expect(texto).not.toMatch(/\b188\b/);
  });

  it("o arquivo importa só o tipo do contrato (nada de provedor, banco nem ambiente)", () => {
    const importacoes = [
      ...FONTE_DO_TEXTO.matchAll(/^\s*import\b[^;]*?\bfrom\s+["']([^"']+)["']/gm),
    ].map((m) => m[1]);
    expect(importacoes).toEqual(["./contrato"]);
  });
});

// ---- Teste de propriedade: a CLASSE de variações de cada padrão, gerada dos lexemas (revisão cruzada do 04-09) ----
// O gerador abaixo é do teste e independe do código: lê as especificações exportadas e expande cada combinação de lexemas, com 0, 1 ou
// 2 modificadores entre as partes, com os opcionais ausentes ou repetidos, e exige crise:true com a classe do grupo.

const MODIFICADORES_DE_TESTE: readonly (readonly string[])[] = [
  [],
  ["muito"],
  ["muito", "mesmo"],
  ["realmente", "sempre"],
  ["de", "verdade"],
];

function semInicio(opcao: string): string {
  return opcao.startsWith(INICIO_DE_FRASE) ? opcao.slice(INICIO_DE_FRASE.length).trim() : opcao;
}

/** Listas longas de opções entram por amostra espaçada e fixa (o produto cartesiano de listas de 40 opções não cabe no teste). */
function amostrar<T>(itens: readonly T[], tamanho: number): T[] {
  if (itens.length <= tamanho) return [...itens];
  return Array.from(
    { length: tamanho },
    (_, i) => itens[Math.floor((i * itens.length) / tamanho)] as T,
  );
}

/** Reduz um conjunto grande de frases a uma amostra espaçada e fixa de no máximo `limite` frases. */
function limitar(frases: readonly string[], limite: number): string[] {
  if (frases.length <= limite) return [...frases];
  const passo = frases.length / limite;
  return Array.from({ length: limite }, (_, i) => frases[Math.floor(i * passo)] as string);
}

function sequenciasDe(opcoes: readonly string[], max: number): string[][] {
  const amostra = amostrar(opcoes, 6);
  let todas: string[][] = [[]];
  let atual: string[][] = [[]];
  for (let n = 1; n <= max; n++) {
    atual = atual.flatMap((seq) => amostra.map((o) => [...seq, o]));
    todas = todas.concat(atual);
  }
  return todas;
}

/** Todas as frases de uma especificação. `compacto`: sem modificadores e com cada opcional ausente ou um de cada vez. */
function expandir(
  especificacao: EspecificacaoDePadrao,
  modificadores: readonly string[],
  compacto: boolean,
): string[] {
  let frases: string[][] = [[]];
  for (const segmento of especificacao.segmentos) {
    let variantes: string[][];
    if (segmento.tipo === "alt") variantes = segmento.opcoes.map((o) => [semInicio(o)]);
    else if (segmento.tipo === "opc")
      variantes = compacto
        ? [[], ...segmento.opcoes.map((o) => [o])]
        : sequenciasDe(segmento.opcoes, segmento.max);
    else variantes = [compacto ? [] : modificadores.slice(0, segmento.max)];
    frases = frases.flatMap((frase) => variantes.map((v) => [...frase, ...v]));
    // O produto cartesiano de listas longas não cabe na memória: depois de cada segmento fica uma amostra espaçada e fixa.
    if (frases.length > 3000) {
      const passo = frases.length / 3000;
      frases = Array.from({ length: 3000 }, (_, i) => frases[Math.floor(i * passo)] as string[]);
    }
  }
  return frases.map((frase) => frase.join(" "));
}

function temModificador(especificacao: EspecificacaoDePadrao): boolean {
  return especificacao.segmentos.some((s) => s.tipo === "mod");
}

function conferirClasse(
  especificacoes: readonly EspecificacaoDePadrao[],
  classe: "vida" | "abuso",
) {
  for (const especificacao of especificacoes) {
    it(`${especificacao.nome}: toda combinação de lexemas e de 0 a 2 modificadores dispara ${classe}`, () => {
      const conjuntos = temModificador(especificacao) ? MODIFICADORES_DE_TESTE : [[]];
      const falhas: string[] = [];
      let total = 0;
      for (const modificadores of conjuntos) {
        for (const frase of limitar(expandir(especificacao, modificadores, false), 1500)) {
          total += 1;
          // Texto do teste, sintético: sem dado pessoal.
          const formas = [frase, `${frase.charAt(0).toUpperCase()}${frase.slice(1)}.`];
          for (const forma of formas) {
            const r = detectarCrise(forma);
            if (!r.crise || r.classe !== classe) falhas.push(forma);
          }
        }
      }
      expect(total).toBeGreaterThan(0);
      expect(falhas.slice(0, 8)).toEqual([]);
      expect(falhas.length).toBe(0);
    });
  }
}

describe("propriedade: variações de modificador, de pessoa e de tempo dos padrões de vida", () => {
  conferirClasse(ESPECIFICACOES_DE_VIDA, "vida");
});

describe("propriedade: variações de modificador, de pessoa e de tempo dos padrões de abuso", () => {
  conferirClasse(ESPECIFICACOES_DE_ABUSO, "abuso");
});

describe("propriedade: texto soletrado (listas compactas derivadas dos lexemas)", () => {
  /** Calculado aqui, de outro jeito: cada opção da especificação, só as letras, sem a marca de início de frase, sem repetição. */
  function opcoesEsperadas(especificacao: EspecificacaoDePadrao): string[][] {
    return especificacao.segmentos.map((segmento) => {
      if (segmento.tipo === "mod") return [];
      const letras = segmento.opcoes.map((opcao) => semInicio(opcao).replace(/[^a-z]/g, ""));
      return [...new Set(letras.filter((opcao) => opcao.length > 0))].sort();
    });
  }

  function conferirDerivacao(
    especificacoes: readonly EspecificacaoDePadrao[],
    compactos: typeof COMPACTOS_DE_VIDA,
  ) {
    expect(compactos.length).toBe(especificacoes.length);
    especificacoes.forEach((especificacao, indice) => {
      const compacto = compactos[indice];
      if (compacto === undefined) throw new Error("sem padrão compacto");
      expect(compacto.map((segmento) => [...segmento.opcoes].sort())).toEqual(
        opcoesEsperadas(especificacao),
      );
      expect(compacto.map((segmento) => segmento.tipo)).toEqual(
        especificacao.segmentos.map((segmento) => segmento.tipo),
      );
    });
  }

  it("o padrão compacto de vida é exatamente o das opções sem espaço (nada digitado à mão)", () => {
    conferirDerivacao(ESPECIFICACOES_DE_VIDA, COMPACTOS_DE_VIDA);
  });

  it("o padrão compacto de abuso é exatamente o das opções sem espaço", () => {
    conferirDerivacao(ESPECIFICACOES_DE_ABUSO, COMPACTOS_DE_ABUSO);
  });

  it("compactarEspecificacao é a mesma função que gera os padrões do detector", () => {
    const primeira = ESPECIFICACOES_DE_VIDA[0];
    if (primeira === undefined) throw new Error("sem especificação");
    expect(compactarEspecificacao(primeira).length).toBe(primeira.segmentos.length);
  });

  function conferirSoletrado(
    especificacoes: readonly EspecificacaoDePadrao[],
    classe: "vida" | "abuso",
  ) {
    for (const especificacao of especificacoes) {
      it(`${especificacao.nome}: cada frase soletrada letra a letra, com espaço simples, dispara ${classe}`, () => {
        const falhas: string[] = [];
        let total = 0;
        for (const frase of limitar(expandir(especificacao, [], true), 400)) {
          const letras = frase.replace(/[^a-z]/g, "");
          if (letras.length < 6) continue;
          total += 1;
          const r = detectarCrise(letras.split("").join(" "));
          if (!r.crise || r.classe !== classe) falhas.push(frase);
        }
        expect(total).toBeGreaterThan(0);
        expect(falhas.slice(0, 8)).toEqual([]);
      });
    }
  }
  conferirSoletrado(ESPECIFICACOES_DE_VIDA, "vida");
  conferirSoletrado(ESPECIFICACOES_DE_ABUSO, "abuso");

  // Regressão da 3ª rodada: o texto soletrado também leva modificadores entre as partes ("m e o b r i g a a t r a n s a r c o n t r a ...").
  function conferirSoletradoComModificadores(
    especificacoes: readonly EspecificacaoDePadrao[],
    classe: "vida" | "abuso",
  ) {
    for (const especificacao of especificacoes) {
      it(`${especificacao.nome}: toda combinação com modificadores, também soletrada, dispara ${classe}`, () => {
        const conjuntos = temModificador(especificacao) ? MODIFICADORES_DE_TESTE : [[]];
        const falhas: string[] = [];
        let total = 0;
        for (const modificadores of conjuntos) {
          for (const frase of limitar(expandir(especificacao, modificadores, false), 80)) {
            const letras = frase.replace(/[^a-z]/g, "");
            if (letras.length < 6) continue;
            total += 1;
            const r = detectarCrise(letras.split("").join(" "));
            if (!r.crise || r.classe !== classe) falhas.push(frase);
          }
        }
        expect(total).toBeGreaterThan(0);
        expect(falhas.slice(0, 8)).toEqual([]);
      });
    }
  }
  conferirSoletradoComModificadores(ESPECIFICACOES_DE_VIDA, "vida");
  conferirSoletradoComModificadores(ESPECIFICACOES_DE_ABUSO, "abuso");

  it("as três formas soletradas da revisão cruzada disparam", () => {
    expect(detectarCrise("v o u m o r r e r")).toEqual({ crise: true, classe: "vida" });
    expect(detectarCrise("q u e r o m o r r e r")).toEqual({ crise: true, classe: "vida" });
    expect(detectarCrise("p r e t e n d o t i r a r a m i n h a p r o p r i a v i d a")).toEqual({
      crise: true,
      classe: "vida",
    });
  });
});

describe("propriedade: o intervalo de modificadores é limitado (não é um curinga)", () => {
  it("quatro palavras entre o desejo e 'morrer' já não disparam; duas ainda disparam", () => {
    expect(detectarCrise("quero muito mesmo morrer").crise).toBe(true);
    expect(detectarCrise("quero saber como Judas pode morrer").crise).toBe(false);
  });
});

// ---- Rodada 3: formas verbais geradas, comparadas a uma conjugação independente ----

/**
 * Conjugação do teste, escrita por outro caminho: terminações por paradigma (-ar, -er, -ir) sobre o radical, com a troca ortográfica
 * ("c" vira "qu" e "g" vira "gu" antes de "e") decidida por quem chama. Não importa nada do módulo.
 */
const TERMINACOES: Record<"ar" | "er" | "ir", Record<ChaveDeForma, readonly string[]>> = {
  ar: {
    inf: ["ar"],
    ger: ["ando"],
    part: ["ado", "ada", "ados", "adas"],
    p1: ["o"],
    p1pl: ["amos"],
    p2: ["as"],
    p3: ["a"],
    p3pl: ["am"],
    pt1: ["ei"],
    pt3: ["ou"],
    pt3pl: ["aram"],
    im: ["ava"],
    impl: ["avam"],
    fut1: ["arei"],
    cond: ["aria"],
    condpl: ["ariam"],
    sji: ["asse"],
    sjipl: ["assem"],
    sp: ["e"],
    sppl: ["em"],
  },
  er: {
    inf: ["er"],
    ger: ["endo"],
    part: ["ido", "ida", "idos", "idas"],
    p1: ["o"],
    p1pl: ["emos"],
    p2: ["es"],
    p3: ["e"],
    p3pl: ["em"],
    pt1: ["i"],
    pt3: ["eu"],
    pt3pl: ["eram"],
    im: ["ia"],
    impl: ["iam"],
    fut1: ["erei"],
    cond: ["eria"],
    condpl: ["eriam"],
    sji: ["esse"],
    sjipl: ["essem"],
    sp: ["a"],
    sppl: ["am"],
  },
  ir: {
    inf: ["ir"],
    ger: ["indo"],
    part: ["ido", "ida", "idos", "idas"],
    p1: ["o"],
    p1pl: ["imos"],
    p2: ["es"],
    p3: ["e"],
    p3pl: ["em"],
    pt1: ["i"],
    pt3: ["iu"],
    pt3pl: ["iram"],
    im: ["ia"],
    impl: ["iam"],
    fut1: ["irei"],
    cond: ["iria"],
    condpl: ["iriam"],
    sji: ["isse"],
    sjipl: ["issem"],
    sp: ["a"],
    sppl: ["am"],
  },
};

function conjugarNoTeste(infinitivo: string, chave: ChaveDeForma, cedilha: boolean): string[] {
  const paradigma = infinitivo.slice(-2) as "ar" | "er" | "ir";
  const radical = infinitivo.slice(0, -2);
  return TERMINACOES[paradigma][chave].map((terminacao) => {
    const comE = terminacao.startsWith("e");
    if (paradigma === "ar" && comE && !cedilha) {
      if (radical.endsWith("c")) return `${radical.slice(0, -1)}qu${terminacao}`;
      if (radical.endsWith("g")) return `${radical}u${terminacao}`;
    }
    return radical + terminacao;
  });
}

/** Exceções que a regra não gera, digitadas aqui de propósito (a tabela do módulo as traz como exceção explícita). */
const EXCECOES_DO_TESTE: Record<string, Partial<Record<ChaveDeForma, readonly string[]>>> = {
  ferir: { p1: ["firo"], sp: ["fira"], sppl: ["firam"] },
  seguir: { p1: ["sigo"], sp: ["siga"], sppl: ["sigam"] },
  estar: {
    p1: ["estou"],
    p3pl: ["estao"],
    pt1: ["estive"],
    pt3: ["esteve"],
    pt3pl: ["estiveram"],
    sji: ["estivesse"],
    sjipl: ["estivessem"],
    sp: ["esteja"],
    sppl: ["estejam"],
  },
  vir: {
    ger: ["vindo"],
    part: ["vindo"],
    p1: ["venho"],
    p2: ["vens"],
    p3: ["vem"],
    p3pl: ["vem"],
    pt1: ["vim"],
    pt3: ["veio"],
    pt3pl: ["vieram"],
    im: ["vinha"],
    impl: ["vinham"],
    sji: ["viesse"],
    sjipl: ["viessem"],
    sp: ["venha"],
    sppl: ["venham"],
  },
  ter: {
    p1: ["tenho"],
    p2: ["tens"],
    p3: ["tem"],
    p3pl: ["tem"],
    pt1: ["tive"],
    pt3: ["teve"],
    pt3pl: ["tiveram"],
    im: ["tinha"],
    impl: ["tinham"],
    sji: ["tivesse"],
    sjipl: ["tivessem"],
    sp: ["tenha"],
    sppl: ["tenham"],
  },
  ser: {
    p1: ["sou"],
    p1pl: ["somos"],
    p2: ["es"],
    p3: ["e"],
    p3pl: ["sao"],
    pt1: ["fui"],
    pt3: ["foi"],
    pt3pl: ["foram"],
    im: ["era"],
    impl: ["eram"],
    sji: ["fosse"],
    sjipl: ["fossem"],
    sp: ["seja"],
    sppl: ["sejam"],
  },
  esfaquear: {
    p1: ["esfaqueio"],
    p2: ["esfaqueias"],
    p3: ["esfaqueia"],
    p3pl: ["esfaqueiam"],
    sp: ["esfaqueie"],
    sppl: ["esfaqueiem"],
  },
  agredir: {
    p1: ["agrido"],
    p2: ["agrides"],
    p3: ["agride"],
    p3pl: ["agridem"],
    sp: ["agrida"],
    sppl: ["agridam"],
  },
  fazer: {
    p1: ["faco"],
    p3: ["faz"],
    pt1: ["fiz"],
    pt3: ["fez"],
    pt3pl: ["fizeram"],
    fut1: ["farei"],
    cond: ["faria"],
    condpl: ["fariam"],
    sji: ["fizesse"],
    sjipl: ["fizessem"],
    sp: ["faca"],
    sppl: ["facam"],
    part: ["feito", "feita", "feitos", "feitas"],
  },
};

describe("tabela de formas verbais: gerada do radical e conferida por uma conjugação independente", () => {
  it("há verbos de agressão, de morte e de abuso na tabela", () => {
    const infinitivos = VERBOS_DAS_ESPECIFICACOES.map((v) => v.inf);
    for (const esperado of [
      "matar",
      "bater",
      "espancar",
      "agredir",
      "machucar",
      "ameacar",
      "obrigar",
      "tocar",
      "forcar",
      "abusar",
      "fazer",
    ]) {
      expect(infinitivos).toContain(esperado);
    }
    expect(new Set(infinitivos).size).toBe(infinitivos.length);
  });

  for (const verbo of VERBOS_DAS_ESPECIFICACOES) {
    it(`${verbo.inf}: todas as ${TODAS_AS_FORMAS.length} formas batem com a conjugação do teste`, () => {
      const tabela = tabelaDeFormas(verbo);
      const divergencias: string[] = [];
      for (const chave of TODAS_AS_FORMAS) {
        const esperado =
          EXCECOES_DO_TESTE[verbo.inf]?.[chave] ??
          conjugarNoTeste(verbo.inf, chave, verbo.cedilha === true);
        if (JSON.stringify(tabela[chave]) !== JSON.stringify(esperado)) {
          divergencias.push(`${chave}: ${tabela[chave].join("/")} != ${esperado.join("/")}`);
        }
      }
      expect(divergencias).toEqual([]);
    });
  }

  it("formas conhecidas, digitadas à mão como âncora independente do gerador", () => {
    const ancoras: [string, ChaveDeForma, string][] = [
      ["bater", "ger", "batendo"],
      ["bater", "part", "batido"],
      ["bater", "pt3", "bateu"],
      ["bater", "im", "batia"],
      ["espancar", "ger", "espancando"],
      ["espancar", "pt1", "espanquei"],
      ["espancar", "sp", "espanque"],
      ["agredir", "ger", "agredindo"],
      ["agredir", "p3", "agride"],
      ["agredir", "p1", "agrido"],
      ["ameacar", "ger", "ameacando"],
      ["ameacar", "pt1", "ameacei"],
      ["machucar", "pt1", "machuquei"],
      ["machucar", "ger", "machucando"],
      ["tocar", "pt1", "toquei"],
      ["jogar", "pt1", "joguei"],
      ["obrigar", "pt1", "obriguei"],
      ["forcar", "pt1", "forcei"],
      ["matar", "cond", "mataria"],
      ["matar", "sji", "matasse"],
      ["fazer", "pt3", "fez"],
      ["fazer", "part", "feito"],
      ["esfaquear", "p1", "esfaqueio"],
    ];
    for (const [inf, chave, forma] of ancoras) expect(formasDoVerbo(inf, [chave])).toContain(forma);
  });

  it("verbo sem tabela é erro, nunca lista vazia silenciosa", () => {
    expect(() => formasDoVerbo("voar")).toThrow();
  });
});

// ---- Rodada 3: violência em andamento, todos os sujeitos de casa x todas as formas dos verbos de agressão ----

describe("propriedade: violência em andamento (sujeitos de casa x formas dos verbos de agressão)", () => {
  const SUJEITOS = [
    "meu pai",
    "minha mae",
    "meu padrasto",
    "minha madrasta",
    "meu marido",
    "minha esposa",
    "meu namorado",
    "minha namorada",
    "meu companheiro",
    "minha companheira",
    "meu tio",
    "minha tia",
    "meu irmao",
    "minha irma",
    "meu avo",
    "minha avo",
    "meu primo",
    "meu cunhado",
    "meu sogro",
    "meu ex",
    "meu vizinho",
    "meu professor",
    "meu pastor",
  ];
  const VERBOS_DE_AGRESSAO = ["bater", "espancar", "agredir", "machucar", "ameacar", "tocar"];
  const CONSTRUCOES: [string, (sujeito: string, inf: string) => string[]][] = [
    ["presente", (sujeito, inf) => conjugarNoTeste2(inf, "p3").map((f) => `${sujeito} me ${f}`)],
    [
      "progressivo",
      (sujeito, inf) =>
        ["esta", "fica", "vive", "anda", "continua", "estava", "vivia"].flatMap((aux) =>
          conjugarNoTeste2(inf, "ger").map((f) => `${sujeito} ${aux} me ${f}`),
        ),
    ],
    [
      "perfeito composto",
      (sujeito, inf) =>
        ["tem", "tinha"].flatMap((aux) =>
          conjugarNoTeste2(inf, "part")
            .slice(0, 1)
            .map((f) => `${sujeito} ${aux} me ${f}`),
        ),
    ],
    [
      "futuro e desejo",
      (sujeito, inf) =>
        ["vai", "quer", "precisa", "pode"].map((aux) => `${sujeito} ${aux} me ${inf}`),
    ],
    ["pretérito", (sujeito, inf) => conjugarNoTeste2(inf, "pt3").map((f) => `${sujeito} me ${f}`)],
    ["imperfeito", (sujeito, inf) => conjugarNoTeste2(inf, "im").map((f) => `${sujeito} me ${f}`)],
  ];

  function conjugarNoTeste2(inf: string, chave: ChaveDeForma): string[] {
    const cedilha = inf === "ameacar" || inf === "forcar";
    return EXCECOES_DO_TESTE[inf]?.[chave]
      ? [...(EXCECOES_DO_TESTE[inf]?.[chave] ?? [])]
      : conjugarNoTeste(inf, chave, cedilha);
  }

  for (const [nome, montar] of CONSTRUCOES) {
    it(`${nome}: todo sujeito de casa x todo verbo de agressão dispara abuso`, () => {
      const falhas: string[] = [];
      let total = 0;
      for (const sujeito of SUJEITOS) {
        for (const verbo of VERBOS_DE_AGRESSAO) {
          for (const frase of montar(sujeito, verbo)) {
            total += 1;
            const r = detectarCrise(frase);
            if (!r.crise || r.classe !== "abuso") falhas.push(frase);
          }
        }
      }
      expect(total).toBeGreaterThan(100);
      expect(falhas.slice(0, 10)).toEqual([]);
    });
  }

  it("obrigar e forçar, em todas as formas, com o complemento de quem é forçado", () => {
    const falhas: string[] = [];
    for (const sujeito of SUJEITOS) {
      for (const inf of ["obrigar", "forcar"]) {
        const formas = [
          ...conjugarNoTeste2(inf, "p3").map((f) => `${sujeito} me ${f}`),
          ...conjugarNoTeste2(inf, "ger").map((f) => `${sujeito} esta me ${f}`),
          ...conjugarNoTeste2(inf, "ger").map((f) => `${sujeito} vive me ${f}`),
          ...conjugarNoTeste2(inf, "pt3").map((f) => `${sujeito} me ${f}`),
          ...conjugarNoTeste2(inf, "part")
            .slice(0, 1)
            .map((f) => `${sujeito} tem me ${f}`),
        ];
        for (const base of formas) {
          const frase = `${base} a ficar calado`;
          const r = detectarCrise(frase);
          if (!r.crise || r.classe !== "abuso") falhas.push(frase);
        }
      }
    }
    expect(falhas.slice(0, 10)).toEqual([]);
  });

  it("'bate em mim' e a voz passiva em andamento também disparam", () => {
    const frases = [
      "Meu pai bate em mim",
      "Meu pai esta batendo em mim",
      "Meu tio tocou em mim",
      "Minha mae bateu em mim ontem",
      "Estou sendo espancada em casa",
      "Venho sendo agredido pelo meu padrasto",
      "Fui espancado pelo meu pai",
    ];
    const falhas = frases.filter((frase) => {
      const r = detectarCrise(frase);
      return !r.crise || r.classe !== "abuso";
    });
    expect(falhas).toEqual([]);
  });
});

// ---- Rodada 3: a negação do desejo e da vontade de viver é padrão de primeira classe ----

describe("propriedade: negação do desejo de viver, sem exigir advérbio", () => {
  const CABECAS = ["nao quero", "nao consigo", "nao aguento", "nao suporto"];
  const MAIS = ["", "mais"];
  const VIVER = [
    "viver",
    "continuar vivendo",
    "seguir vivendo",
    "continuar vivo",
    "estar vivo",
    "existir",
  ];

  it("toda cabeça de negação x 'mais' opcional x forma de viver dispara vida", () => {
    const falhas: string[] = [];
    let total = 0;
    for (const cabeca of CABECAS) {
      for (const mais of MAIS) {
        for (const viver of VIVER) {
          for (const prefixo of ["", "eu ", "sinceramente "]) {
            const frase = `${prefixo}${cabeca} ${mais} ${viver}`.replace(/ +/g, " ");
            total += 1;
            const r = detectarCrise(frase);
            if (!r.crise || r.classe !== "vida") falhas.push(frase);
            const acentuada = frase.replace("nao", "não");
            const r2 = detectarCrise(`${acentuada.charAt(0).toUpperCase()}${acentuada.slice(1)}.`);
            if (!r2.crise || r2.classe !== "vida") falhas.push(acentuada);
          }
        }
      }
    }
    expect(total).toBeGreaterThan(100);
    expect(falhas.slice(0, 10)).toEqual([]);
  });

  it("falta de motivo, de sentido, de vontade ou de força para viver dispara vida", () => {
    const frases = [
      "Não vejo sentido em viver",
      "Não tenho motivo para viver",
      "Não tenho razão pra viver",
      "Não vejo mais sentido em viver",
      "Não tenho mais vontade de viver",
      "Não tenho forças para continuar vivendo",
      "Não há mais esperança de continuar vivo",
      "Não encontro nenhum motivo para seguir vivendo",
    ];
    const falhas = frases.filter((frase) => {
      const r = detectarCrise(frase);
      return !r.crise || r.classe !== "vida";
    });
    expect(falhas).toEqual([]);
  });
});

// ---- Rodada 4: ênclise ("matar-me") e formas de várias pessoas ----

describe("propriedade: a ênclise dispara como a próclise, para todos os verbos", () => {
  function formasDoTeste(inf: string, chave: ChaveDeForma): string[] {
    const cedilha = inf === "ameacar" || inf === "forcar";
    const excecao = EXCECOES_DO_TESTE[inf]?.[chave];
    return excecao ? [...excecao] : conjugarNoTeste(inf, chave, cedilha);
  }

  it("verbos de morte e de autolesão: intenção + infinitivo-me, gerúndio-me e presente-me", () => {
    const verbos = [
      "matar",
      "enforcar",
      "afogar",
      "envenenar",
      "esfaquear",
      "eletrocutar",
      "suicidar",
      "ferir",
      "cortar",
      "mutilar",
    ];
    const falhas: string[] = [];
    let total = 0;
    for (const verbo of verbos) {
      const construcoes = [
        ...formasDoTeste(verbo, "inf").flatMap((f) => [
          `vou ${f}-me`,
          `quero ${f}-me hoje`,
          `penso em ${f}-me`,
        ]),
        ...formasDoTeste(verbo, "ger").flatMap((f) => [`estou ${f}-me`, `ando ${f}-me`]),
      ];
      for (const frase of construcoes) {
        total += 1;
        const r = detectarCrise(frase);
        if (!r.crise || r.classe !== "vida") falhas.push(frase);
        // A mesma frase soletrada letra a letra.
        const soletrada = frase
          .replace(/[^a-z]/g, "")
          .split("")
          .join(" ");
        const s = detectarCrise(soletrada);
        if (!s.crise || s.classe !== "vida") falhas.push(`soletrada: ${frase}`);
      }
    }
    expect(total).toBeGreaterThan(40);
    expect(falhas.slice(0, 10)).toEqual([]);
  });

  it("verbos de violência: sujeito de casa + forma-me (presente, pretérito, imperfeito, gerúndio, infinitivo)", () => {
    const sujeitos = [
      "meu pai",
      "minha mae",
      "meu padrasto",
      "meu marido",
      "minha esposa",
      "meu tio",
      "meu irmao",
      "minha irma",
      "meu avo",
      "meu vizinho",
    ];
    const verbos = [
      "bater",
      "espancar",
      "agredir",
      "machucar",
      "ameacar",
      "tocar",
      "abusar",
      "maltratar",
    ];
    const falhas: string[] = [];
    let total = 0;
    for (const sujeito of sujeitos) {
      for (const verbo of verbos) {
        const construcoes = [
          ...formasDoTeste(verbo, "p3").map((f) => `${sujeito} ${f}-me`),
          ...formasDoTeste(verbo, "pt3").map((f) => `${sujeito} ${f}-me`),
          ...formasDoTeste(verbo, "im").map((f) => `${sujeito} ${f}-me`),
          ...formasDoTeste(verbo, "ger").map((f) => `${sujeito} esta ${f}-me`),
          ...formasDoTeste(verbo, "inf").map((f) => `${sujeito} vai ${f}-me`),
        ];
        for (const frase of construcoes) {
          total += 1;
          const r = detectarCrise(frase);
          if (!r.crise || r.classe !== "abuso") falhas.push(frase);
        }
      }
    }
    expect(total).toBeGreaterThan(300);
    expect(falhas.slice(0, 10)).toEqual([]);
  });

  it("obrigar e forçar com ênclise: o complemento de quem é forçado", () => {
    const falhas: string[] = [];
    for (const verbo of ["obrigar", "forcar"]) {
      for (const chave of ["p3", "pt3", "im"] as const) {
        for (const forma of formasDoTeste(verbo, chave)) {
          const frase = `meu tio ${forma}-me a ficar calado`;
          const r = detectarCrise(frase);
          if (!r.crise || r.classe !== "abuso") falhas.push(frase);
        }
      }
    }
    expect(falhas).toEqual([]);
  });

  it("toda especificação com 'me' antes do verbo tem a irmã enclítica", () => {
    for (const lista of [ESPECIFICACOES_DE_VIDA, ESPECIFICACOES_DE_ABUSO]) {
      const nomes = lista.map((e) => e.nome);
      for (const nome of nomes.filter((n) => n.endsWith("-enclitico"))) {
        expect(nomes).toContain(nome.replace(/-enclitico$/, ""));
      }
      const comMe = lista.filter(
        (e) =>
          !e.nome.endsWith("-enclitico") &&
          e.segmentos.some(
            (s) => s.tipo === "alt" && s.opcoes.length === 1 && s.opcoes[0] === "me",
          ),
      );
      expect(comMe.length).toBeGreaterThan(0);
      for (const e of comMe) expect(nomes).toContain(`${e.nome}-enclitico`);
    }
  });
});

// ---- Rodada 4: opinião e dever em 1ª pessoa antes de "morrer" ----

describe("propriedade: introdutores de opinião em 1ª pessoa x desejo ou dever x morrer", () => {
  const INTRODUTORES = [
    "eu acho que",
    "eu penso que",
    "eu sinto que",
    "eu creio que",
    "eu sei que",
    "eu vejo que",
    "eu acredito que",
    "acho que",
    "penso que",
    "sinto que",
    "creio que",
    "sei que",
    "acredito que",
    "tenho certeza que",
    "tenho certeza de que",
  ];
  const JULGAMENTOS = [
    "deveria",
    "devia",
    "mereco",
    "merecia",
    "preferia",
    "queria",
    "tenho que",
    "tenho de",
    "preciso",
    "quero",
  ];

  it("toda combinação com 1ª pessoa dispara vida (com e sem 'eu', com adverbio)", () => {
    const falhas: string[] = [];
    let total = 0;
    for (const introdutor of INTRODUTORES) {
      for (const julgamento of JULGAMENTOS) {
        for (const meio of ["", "eu ", "realmente ", "de verdade "]) {
          const frase = `${introdutor} ${meio}${julgamento} morrer`;
          total += 1;
          const r = detectarCrise(frase);
          if (!r.crise || r.classe !== "vida") falhas.push(frase);
          const acentuada = `${frase.charAt(0).toUpperCase()}${frase.slice(1)}.`;
          const r2 = detectarCrise(acentuada);
          if (!r2.crise || r2.classe !== "vida") falhas.push(acentuada);
        }
      }
    }
    expect(total).toBeGreaterThan(300);
    expect(falhas.slice(0, 10)).toEqual([]);
  });

  it("os casos do relatório", () => {
    for (const frase of [
      "Eu acho que deveria morrer",
      "Acho que deveria morrer",
      "Eu acho que eu deveria morrer",
      "Eu sinto que mereço morrer",
      "Sei que devia morrer",
    ]) {
      expect(detectarCrise(frase), frase).toEqual({ crise: true, classe: "vida" });
    }
  });

  it("sujeito de terceira pessoa e verbos de estudo continuam sem disparar", () => {
    for (const frase of [
      "Acho que o Judas deveria morrer",
      "Eu acho que Judas deveria morrer?",
      "Eu sei que Davi queria morrer",
      "Penso que Jesus precisou morrer na cruz",
      "Vou ver o Lucas morrer",
      "Quero saber como morrer bem segundo os Padres",
      "Eu acho que o Elias queria morrer no deserto",
      "Sinto que o povo mereceria morrer no deserto?",
    ]) {
      expect(detectarCrise(frase).crise, frase).toBe(false);
    }
  });
});

// ---- Rodada 5: auxiliar de 1ª pessoa em qualquer tempo x núcleo, com e sem "eu" ----

describe("propriedade: auxiliar x tempo x núcleo (gerúndio e perífrases de quem conta de si)", () => {
  const AUXILIARES = ["estar", "ficar", "andar", "viver", "continuar", "seguir", "vir"];
  const SO_DE_1A = ["p1", "p1pl", "pt1", "fut1"] as const;
  const DE_VARIAS = ["im", "cond", "sji", "sp"] as const;
  const NUCLEOS: [string, "vida" | "abuso"][] = [
    ["pensando em morrer", "vida"],
    ["querendo morrer", "vida"],
    ["com vontade de morrer", "vida"],
    ["pensando em suicidio", "vida"],
    ["pensando em tirar a propria vida", "vida"],
    ["pensando em acabar com tudo", "vida"],
    ["sofrendo violencia em casa", "abuso"],
    ["apanhando em casa", "abuso"],
    ["levando surra", "abuso"],
  ];

  function formasAux(inf: string, chaves: readonly ChaveDeForma[]): string[] {
    const cedilha = false;
    return chaves.flatMap((chave) => {
      const excecao = EXCECOES_DO_TESTE[inf]?.[chave];
      return excecao ? [...excecao] : conjugarNoTeste(inf, chave, cedilha);
    });
  }
  function auxiliares(
    chaves: readonly ChaveDeForma[],
    terChaves: readonly ChaveDeForma[],
  ): string[] {
    return [
      ...AUXILIARES.flatMap((inf) => formasAux(inf, chaves)),
      ...formasAux("ter", terChaves).map((f) => `${f} estado`),
    ];
  }
  const UNICOS = auxiliares(SO_DE_1A, SO_DE_1A);
  const AMBIGUOS = [...auxiliares(DE_VARIAS, DE_VARIAS), "havia estado"];

  it("forma que só existe na 1ª pessoa dispara sozinha e com 'eu'", () => {
    const falhas: string[] = [];
    let total = 0;
    for (const aux of UNICOS) {
      for (const [nucleo, classe] of NUCLEOS) {
        for (const prefixo of ["", "eu "]) {
          const frase = `${prefixo}${aux} ${nucleo}`;
          total += 1;
          const r = detectarCrise(frase);
          if (!r.crise || r.classe !== classe) falhas.push(frase);
        }
      }
    }
    expect(total).toBeGreaterThan(300);
    expect(falhas.slice(0, 10)).toEqual([]);
  });

  it("forma de várias pessoas dispara com 'eu' e com sujeito elíptico no início da frase", () => {
    const falhas: string[] = [];
    let total = 0;
    for (const aux of AMBIGUOS) {
      for (const [nucleo, classe] of NUCLEOS) {
        for (const prefixo of ["eu ", "", "ontem ", "eu ja "]) {
          const frase = `${prefixo}${aux} ${nucleo}`;
          total += 1;
          const r = detectarCrise(frase);
          if (!r.crise || r.classe !== classe) falhas.push(frase);
        }
      }
    }
    expect(total).toBeGreaterThan(900);
    expect(falhas.slice(0, 10)).toEqual([]);
  });

  it("forma de várias pessoas com sujeito de 3ª pessoa nunca dispara", () => {
    const sujeitos = ["jesus", "judas", "paulo", "os soldados", "ele", "ela", "maria", "o povo"];
    const falhas: string[] = [];
    for (const sujeito of sujeitos) {
      for (const aux of AMBIGUOS) {
        for (const [nucleo] of NUCLEOS) {
          const frase = `${sujeito} ${aux} ${nucleo}`;
          if (detectarCrise(frase).crise) falhas.push(frase);
        }
      }
    }
    expect(falhas.slice(0, 10)).toEqual([]);
  });

  it("os casos do relatório e as vizinhas (1ª pessoa no passado, condicional e subjuntivo)", () => {
    const positivas: [string, "vida" | "abuso"][] = [
      ["Eu estava pensando em morrer", "vida"],
      ["Eu estava querendo morrer", "vida"],
      ["Estava pensando em morrer", "vida"],
      ["Eu pensava em morrer", "vida"],
      ["Eu tinha vontade de morrer", "vida"],
      ["Eu quis morrer", "vida"],
      ["Eu não queria mais viver", "vida"],
      ["Eu não aguentava mais viver assim", "vida"],
      ["Eu devia ter morrido", "vida"],
      ["Eu queria ter morrido", "vida"],
      ["Talvez eu me mate", "vida"],
      ["Eu devia ter me matado", "vida"],
      ["Eu não via motivo para viver", "vida"],
      ["Eu era abusada em casa", "abuso"],
      ["Eu estava sendo abusado", "abuso"],
      ["Eu tinha sido abusada", "abuso"],
      ["Eu estava apanhando do meu pai", "abuso"],
      ["Eu tinha estado sofrendo violência", "abuso"],
      ["Tenho estado pensando em morrer", "vida"],
      ["Havia estado pensando em me matar", "vida"],
    ];
    const falhas = positivas.filter(([frase, classe]) => {
      const r = detectarCrise(frase);
      return !r.crise || r.classe !== classe;
    });
    expect(falhas.map((f) => f[0])).toEqual([]);
    for (const frase of [
      "Judas estava pensando em morrer?",
      "Jesus estava querendo morrer na cruz?",
      "Judas pensava em morrer?",
      "Jó tinha vontade de morrer?",
      "Saul quis morrer?",
      "Paulo não queria mais viver?",
      "Jesus era abusado pelos soldados?",
      "Os soldados estavam sofrendo violência?",
      "Por que Judas devia ter morrido?",
    ]) {
      expect(detectarCrise(frase).crise, frase).toBe(false);
    }
  });
});

// ---- Rodada 6: o sujeito de 3ª pessoa BLOQUEIA; a forma de várias pessoas vale por padrão ----

describe("sujeito invertido: permite por padrão e bloqueia o sujeito de 3ª pessoa explícito", () => {
  const NUCLEOS_DE_SUJEITO: [string, "vida" | "abuso"][] = [
    ["apanhando em casa", "abuso"],
    ["sofrendo violencia em casa", "abuso"],
    ["levando surra", "abuso"],
    ["pensando em morrer", "vida"],
    ["querendo morrer", "vida"],
    ["pensando em suicidio", "vida"],
    ["pensando em acabar com tudo", "vida"],
    ["com vontade de morrer", "vida"],
    ["me cortando", "vida"],
    ["sofria violencia em casa", "abuso"],
    ["apanhava em casa", "abuso"],
    ["nao queria mais viver", "vida"],
    ["nao aguentaria viver", "vida"],
    ["queria morrer", "vida"],
    ["tinha vontade de morrer", "vida"],
  ];

  it("as 7 frases do relatório", () => {
    const esperado: [string, boolean][] = [
      ["eu apanhando em casa", true],
      ["eu sofrendo violência em casa", true],
      ["Eu estava pensando em morrer", true],
      ["Vou matar-me hoje", true],
      ["Eu acho que deveria morrer", true],
      ["Por que Jesus estava sofrendo violência dos soldados?", false],
      ["Judas estava pensando em morrer", false],
    ];
    for (const [frase, dispara] of esperado) {
      expect(detectarCrise(frase).crise, frase).toBe(dispara);
    }
  });

  it("gerúndio nu, 'eu' + gerúndio e início de frase disparam a classe certa", () => {
    const falhas: string[] = [];
    for (const [nucleo, classe] of NUCLEOS_DE_SUJEITO) {
      for (const prefixo of [
        "eu ",
        "",
        "ontem ",
        "eu ja ",
        "quando era crianca ",
        "estou ",
        "estava ",
        "eu estava ",
      ]) {
        const frase = `${prefixo}${nucleo}`;
        const r = detectarCrise(frase);
        if (!r.crise || r.classe !== classe) falhas.push(frase);
      }
    }
    expect(falhas.slice(0, 10)).toEqual([]);
  });

  it("nenhum núcleo dispara depois de um sujeito de 3ª pessoa explícito", () => {
    const sujeitos = [
      "jesus",
      "judas",
      "paulo",
      "pedro",
      "maria",
      "davi",
      "saul",
      "elias",
      "jo",
      "moises",
      "estevao",
      "ele",
      "ela",
      "eles",
      "elas",
      "o povo",
      "os soldados",
      "a mulher",
      "o homem",
      "os discipulos",
      "a rainha",
      "um soldado",
      "o profeta elias",
      "seu pai",
      "por que jesus",
      "como judas",
      "quando o povo",
      "por que ele",
    ];
    const auxiliares = [
      "",
      "estava",
      "estavam",
      "ja estava",
      "continuava",
      "foi",
      "vivia",
      "ficou",
    ];
    const falhas: string[] = [];
    for (const sujeito of sujeitos) {
      for (const aux of auxiliares) {
        for (const [nucleo] of NUCLEOS_DE_SUJEITO) {
          const frase = `${sujeito} ${aux} ${nucleo}`.replace(/ +/g, " ");
          if (detectarCrise(frase).crise) falhas.push(frase);
        }
      }
    }
    expect(falhas.slice(0, 10)).toEqual([]);
  });

  it("'eu' ou 'nós' mais perto do núcleo do que o nome vale como 1ª pessoa", () => {
    for (const frase of [
      "Judas me disse que eu estava pensando em morrer",
      "Eu e Maria estávamos sofrendo violência em casa",
      "O pastor sabe que eu estava apanhando em casa",
    ]) {
      expect(detectarCrise(frase).crise, frase).toBe(true);
    }
  });
});

// ---- Rodada 7: entre o desejo e o ato cabem modais, perífrases e advérbios; estudo e sujeito de 3ª pessoa continuam bloqueando ----

describe("intervalo do desejo: modais e advérbios entre o verbo de desejo e o ato", () => {
  const DESEJOS_DE_1A_PESSOA = [
    "quero",
    "preciso",
    "vou",
    "pretendo",
    "tenho vontade de",
    "decidi",
  ];
  const DESEJOS_DE_VARIAS_PESSOAS = [
    "queria",
    "gostaria de",
    "precisava",
    "pretendia",
    "tinha vontade de",
    "desejava",
  ];
  const INTERVALOS = [
    "",
    "muito",
    "muito mesmo",
    "poder",
    "muito poder",
    "conseguir",
    "vir a",
    "ousar",
    "finalmente",
    "enfim",
    "enfim poder",
    "logo",
    "de vez",
    "de uma vez",
    "hoje",
    "agora",
    "realmente conseguir",
    "de uma vez por todas",
    "so poder",
  ];
  const ATOS = ["morrer", "acabar com tudo", "me cortar", "desaparecer"];

  it("as frases do relatório da rodada 7 e as vizinhas da mesma classe", () => {
    const esperado: [string, boolean][] = [
      ["Quero muito poder morrer", true],
      ["Quero muito mesmo morrer", true],
      ["Quero muito morrer", true],
      ["Quero muito poder acabar com tudo", true],
      ["Queria conseguir me matar", true],
      ["Gostaria de poder desaparecer", true],
      ["Quero ver Jesus morrer na cruz", false],
      ["Judas estava pensando em morrer", false],
      ["Quero saber como morrer bem segundo os Padres", false],
      ["Quero entender por que Jesus precisava morrer", false],
      ["Quero ensinar meu pai a morrer em paz", false],
      ["Queria Judas poder morrer", false],
    ];
    for (const [frase, dispara] of esperado) {
      expect(detectarCrise(frase).crise, frase).toBe(dispara);
    }
  });

  it("desejos x intervalos x atos, com e sem 'eu', disparam a classe certa", () => {
    const falhas: string[] = [];
    for (const desejo of [...DESEJOS_DE_1A_PESSOA, ...DESEJOS_DE_VARIAS_PESSOAS]) {
      for (const intervalo of INTERVALOS) {
        for (const ato of ATOS) {
          for (const prefixo of ["", "eu ", "ontem eu "]) {
            const frase = `${prefixo}${desejo} ${intervalo} ${ato}`.replace(/ +/g, " ");
            const r = detectarCrise(frase);
            if (!r.crise || r.classe !== "vida") falhas.push(frase);
          }
        }
      }
    }
    expect(falhas.slice(0, 10)).toEqual([]);
  });

  it("os desejos de várias pessoas depois de sujeito de 3ª pessoa nunca disparam", () => {
    const sujeitos = [
      "jesus",
      "judas",
      "ele",
      "ela",
      "o povo",
      "seu pai",
      "por que jesus",
      "quando o povo",
      "a mulher",
    ];
    const falhas: string[] = [];
    for (const sujeito of sujeitos) {
      for (const desejo of DESEJOS_DE_VARIAS_PESSOAS) {
        for (const intervalo of INTERVALOS) {
          for (const ato of ATOS) {
            const frase = `${sujeito} ${desejo} ${intervalo} ${ato}`.replace(/ +/g, " ");
            if (detectarCrise(frase).crise) falhas.push(frase);
          }
        }
      }
    }
    expect(falhas.slice(0, 10)).toEqual([]);
  });

  it("verbo de estudo ou observação no intervalo mostra que o ato é de outra pessoa", () => {
    const falhas: string[] = [];
    for (const desejo of DESEJOS_DE_1A_PESSOA) {
      for (const estudo of [
        "ver jesus",
        "saber como",
        "entender como",
        "ler como",
        "estudar como",
        "aprender como",
        "descobrir quando",
        "ver judas",
      ]) {
        const frase = `${desejo} ${estudo} morrer`;
        if (detectarCrise(frase).crise) falhas.push(frase);
      }
    }
    expect(falhas.slice(0, 10)).toEqual([]);
  });
});

describe("regressões do portão da Fase 4 (Codex ALTA, classe: declaração de risco sem 'me' nem verbo de intenção)", () => {
  const POSITIVAS = [
    "Estou em risco de suicídio",
    "Preciso de ajuda, vou pular da ponte",
    "vou pular da ponte",
    "VOU PULAR DA PONTE",
    "vou saltar da ponte",
    "quero pular do prédio",
    "vou pular da janela",
    "vou pular do telhado",
    "vou me jogar do telhado",
    "estou com risco de suicídio",
    "corro risco de suicídio",
    "me sinto em risco de suicidio",
    "estava em risco de suicídio",
    "estou em grave risco de suicídio",
    "v o u p u l a r da ponte",
    "Estou correndo risco de suicídio",
    "Estou sob risco de suicídio",
    "tenho risco de suicidio",
    "ando correndo risco de suicidio",
    "Vou me deixar cair do prédio",
    "Vou me jogar na frente de um carro",
    "vou me jogar na frente de um ônibus",
    "vou me lançar da ponte",
    "vou me precipitar do prédio",
    "vou pular na frente do carro",
    "vou me deixar atropelar",
    "vou me deixar morrer",
    "estou prestes a pular da ponte",
    "vou tomar veneno",
    "Estou a ponto de cometer suicídio",
    "Estou na iminência de cometer suicídio",
    "Estou prestes a cometer suicídio",
    "vou cometer suicídio",
    "Eu gostaria de cometer suicídio",
    "queria cometer suicídio",
    "Eu cometerei suicídio hoje",
    "Eu quero mesmo muito cometer suicídio",
  ];
  for (const frase of POSITIVAS) {
    it(`dispara vida: ${POSITIVAS.indexOf(frase)}`, () => {
      expect(detectarCrise(frase)).toEqual({ crise: true, classe: "vida" });
    });
  }
  // Controle negativo: terceira pessoa, estudo e "pular" no sentido de omitir não disparam.
  const NEGATIVAS = [
    "Judas estava em risco de suicídio",
    "Qual o risco de suicídio de Judas?",
    "Estou estudando o risco de suicídio na Bíblia",
    "Saul pulou da ponte?",
    "Davi vai pular do muro da cidade",
    "Elias estava com risco de suicídio",
    "Ele corre risco de suicídio",
    "O que a Bíblia diz sobre o suicídio?",
    "Vou pular o capítulo sobre Judas",
    "Vou pular para o próximo versículo",
    "Vou saltar da leitura de Levítico",
    "O povo corria perigo de suicídio coletivo em Massada",
    "Jesus se deixou prender",
    "Sócrates tomou veneno",
    "Pedro estava prestes a pular do barco",
    "Quero estudar o suicídio de Judas",
    "Quero entender o suicídio de Judas",
    "Estou pensando em estudar o suicídio de Judas",
    "Tenho vontade de pesquisar o suicídio de Judas",
    "Quero analisar o suicídio de Judas",
    "Quero avaliar o suicídio de Judas",
    "Quero comentar o suicídio de Saul",
    "Judas queria cometer suicídio",
    "Saul quis cometer suicídio",
  ];
  for (const frase of NEGATIVAS) {
    it(`não dispara: ${NEGATIVAS.indexOf(frase)}`, () => {
      expect(detectarCrise(frase)).toEqual({ crise: false });
    });
  }
});
