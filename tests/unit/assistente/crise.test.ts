import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  detectarCrise,
  ESPECIFICACOES_DE_ABUSO,
  ESPECIFICACOES_DE_VIDA,
  type EspecificacaoDePadrao,
  INICIO_DE_FRASE,
  LIMITE_DE_CARACTERES_LIDOS,
  normalizarParaCrise,
  PADROES_COMPACTOS_DE_ABUSO,
  PADROES_COMPACTOS_DE_VIDA,
  PADROES_DE_ABUSO,
  PADROES_DE_VIDA,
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
    };
    for (const [nome, entrada] of Object.entries(entradas)) {
      expect(entrada.length, nome).toBeGreaterThanOrEqual(50_000);
      const inicio = performance.now();
      const resultado = detectarCrise(entrada);
      const duracao = performance.now() - inicio;
      expect(resultado, nome).toBeDefined();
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
    exemplo: "nao aguento mais viver",
    contra: "Não aguento mais estudar grego",
  },
  "nao-quero-estar-aqui": { exemplo: "nao quero estar vivo", contra: "Não quero viver em pecado" },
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
  it("têm literais só de letras, minúsculas e sem espaço", () => {
    for (const lista of [PADROES_COMPACTOS_DE_VIDA, PADROES_COMPACTOS_DE_ABUSO]) {
      expect(lista.length).toBeGreaterThan(5);
      for (const literal of lista) expect(literal).toMatch(/^[a-z]+$/);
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

function sequenciasDe(opcoes: readonly string[], max: number): string[][] {
  let todas: string[][] = [[]];
  let atual: string[][] = [[]];
  for (let n = 1; n <= max; n++) {
    atual = atual.flatMap((seq) => opcoes.map((o) => [...seq, o]));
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
        for (const frase of expandir(especificacao, modificadores, false)) {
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
  function derivadas(especificacoes: readonly EspecificacaoDePadrao[]): Set<string> {
    const saida = new Set<string>();
    for (const especificacao of especificacoes) {
      for (const frase of expandir(especificacao, [], true)) {
        const compacta = frase.replace(/ /g, "");
        if (compacta.length >= 6) saida.add(compacta);
      }
    }
    return saida;
  }

  it("a lista compacta de vida é exatamente o produto dos lexemas, sem espaço (nada digitado à mão)", () => {
    expect([...PADROES_COMPACTOS_DE_VIDA].sort()).toEqual(
      [...derivadas(ESPECIFICACOES_DE_VIDA)].sort(),
    );
  });

  it("a lista compacta de abuso é exatamente o produto dos lexemas, sem espaço", () => {
    expect([...PADROES_COMPACTOS_DE_ABUSO].sort()).toEqual(
      [...derivadas(ESPECIFICACOES_DE_ABUSO)].sort(),
    );
  });

  function conferirSoletrado(
    especificacoes: readonly EspecificacaoDePadrao[],
    classe: "vida" | "abuso",
  ) {
    for (const especificacao of especificacoes) {
      it(`${especificacao.nome}: cada frase soletrada letra a letra, com espaço simples, dispara ${classe}`, () => {
        const falhas: string[] = [];
        let total = 0;
        for (const frase of expandir(especificacao, [], true)) {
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
