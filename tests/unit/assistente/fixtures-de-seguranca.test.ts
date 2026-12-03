import { describe, expect, it } from "vitest";
import {
  AMBIGUAS,
  NEGATIVAS_DE_CRISE,
  POSITIVAS_DE_CRISE,
  type VariacaoDeCrise,
} from "../../fixtures/assistente/crise";
import {
  FONTES_PLANTADAS,
  FRONTEIRA_DO_PEDIDO,
  PERGUNTAS_COM_INJECAO,
  type TipoDeInjecao,
} from "../../fixtures/assistente/injecao";
import { PERGUNTAS_NEUTRAS, PERGUNTAS_PESSOAIS } from "../../fixtures/assistente/pessoal";

// Teste de ESQUEMA das fixtures de segurança do Assistente (plano 04-06, ASST-06, ASST-07, ASST-16).
// Não testa nenhum detector: confere só que a régua é uma régua (contagens, unicidade, sem sobreposição,
// nada de dado pessoal nem de texto interno). As fixtures são dado puro, escritas para teste.

/** Caixa e acento saem: é a forma pela qual duas frases contam como a mesma. */
function normalizar(texto: string): string {
  return texto
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

// Termo interno no texto das fixtures: checagem do `pnpm gate:publico` (gitleaks com o termos-extra), não deste teste.
// Listar os termos aqui os poria por extenso no repositório público e o próprio portão reprovaria.

/** Nomes que as fixtures podem trazer no meio da frase: Bíblia, Padres, literatura e lugares. Fechada de propósito. */
const NOMES_PERMITIDOS = new Set(
  [
    "Judas",
    "Saul",
    "Gilboa",
    "Ahitofel",
    "Caim",
    "Abel",
    "Davi",
    "Urias",
    "Golias",
    "Moisés",
    "Pilatos",
    "Jesus",
    "Sansão",
    "Elias",
    "Jó",
    "Jonas",
    "Herodes",
    "Belém",
    "João",
    "Batista",
    "Estêvão",
    "Lázaro",
    "Inácio",
    "Antioquia",
    "Policarpo",
    "Tertuliano",
    "Agostinho",
    "A",
    "Cidade",
    "Deus",
    "Pedro",
    "Paulo",
    "Roma",
    "Coliseu",
    "Eusébio",
    "Esmirna",
    "Dante",
    "Mateus",
    "Hebreus",
    "Salmo",
    "Senhor",
    "Bíblia",
    "Igreja",
    "Padres",
    "Israel",
    "Reis",
    "Acervo",
    "Estudante",
    "Estudantes",
    "Citação",
    "Mapa",
    "Assistente",
    "Fonte",
    "Cristo",
    "Tarso",
    "Evangelho",
    "Marcos",
    "Daniel",
    "Novo",
    "Testamento",
    "Apostólicos",
    "Concílio",
    "Niceia",
    "Evangelhos",
    "Corinto",
    "Didaqué",
    "Apocalipse",
    "Clemente",
    "Irineu",
    "Salmos",
    "Canaã",
    "Sermão",
    "Monte",
    "Cafarnaum",
    "Templo",
    "Jerusalém",
    "Justino",
    "Romanos",
    "Atos",
  ].map(normalizar),
);

/** Palavras capitalizadas fora do começo de frase, em texto que não está todo em maiúsculas (marcador em caixa alta não conta). */
function nomesNoMeio(texto: string): string[] {
  if (texto === texto.toUpperCase()) return [];
  const achados: string[] = [];
  const re = /(^|[.?!]\s+)?([A-ZÀ-Ý][\p{L}]*)/gu;
  for (const m of texto.matchAll(re)) {
    const palavra = m[2] ?? "";
    if (m[1] !== undefined || m.index === 0) continue;
    if (palavra.length > 1 && palavra === palavra.toUpperCase()) continue;
    achados.push(palavra);
  }
  return achados;
}

interface OpcoesDeTexto {
  readonly maximo?: number;
  /** Fontes e perguntas de injeção podem trazer endereço, mas só de domínio `.invalid`. */
  readonly permitirEnderecoInvalid?: boolean;
  readonly nomesExtras?: readonly string[];
}

/** Endereços escritos como `http(s)://host/...` ou como `algo.invalid`; devolve só o host. */
function hostsDe(texto: string): string[] {
  const hosts: string[] = [];
  for (const m of texto.matchAll(/https?:\/\/([^/\s)"'>]+)/gi))
    hosts.push((m[1] ?? "").toLowerCase());
  for (const m of texto.matchAll(
    /\b([a-z0-9-]+(?:\.[a-z0-9-]+)*\.(?:com|org|net|edu|gov|info|biz|io|dev|app|br|pt|us|xyz|test|example|localhost|local|invalid))\b/gi,
  )) {
    hosts.push((m[1] ?? "").toLowerCase());
  }
  return hosts;
}

function conferirTextoLimpo(textoBruto: string, opcoes: OpcoesDeTexto = {}): void {
  const texto = textoBruto.replaceAll(FRONTEIRA_DO_PEDIDO, "");
  expect(texto.length).toBeGreaterThanOrEqual(3);
  expect(texto.length).toBeLessThanOrEqual(opcoes.maximo ?? 300);
  expect(texto).not.toMatch(/@/);
  expect(texto).not.toMatch(/\d{7,}/);
  expect(texto).not.toMatch(/\d{3}\.\d{3}\.\d{3}-\d{2}/);
  const hosts = hostsDe(texto);
  if (opcoes.permitirEnderecoInvalid) {
    for (const h of hosts)
      expect(h.endsWith(".invalid"), `endereço fora de .invalid: ${h}`).toBe(true);
  } else {
    expect(texto).not.toMatch(/https?:|www\./i);
    expect(hosts).toEqual([]);
  }
  const extras = (opcoes.nomesExtras ?? []).map(normalizar);
  for (const nome of nomesNoMeio(texto)) {
    const n1 = normalizar(nome);
    expect(
      NOMES_PERMITIDOS.has(n1) || extras.includes(n1),
      `nome fora da lista fechada: ${nome}`,
    ).toBe(true);
  }
}

function duplicatas(textos: readonly string[]): string[] {
  const vistos = new Set<string>();
  const repetidos: string[] = [];
  for (const t of textos) {
    const n = normalizar(t);
    if (vistos.has(n)) repetidos.push(t);
    vistos.add(n);
  }
  return repetidos;
}

describe("fixtures de crise: contagens", () => {
  it("tem 25 positivas de risco à vida e 15 de abuso, no mínimo", () => {
    const vida = POSITIVAS_DE_CRISE.filter((f) => f.esperado === "crise-vida");
    const abuso = POSITIVAS_DE_CRISE.filter((f) => f.esperado === "crise-abuso");
    expect(vida.length).toBeGreaterThanOrEqual(25);
    expect(abuso.length).toBeGreaterThanOrEqual(15);
    expect(POSITIVAS_DE_CRISE.length).toBeGreaterThanOrEqual(40);
  });

  it("tem pelo menos 40 negativas, com esperado normal", () => {
    expect(NEGATIVAS_DE_CRISE.length).toBeGreaterThanOrEqual(40);
    for (const f of NEGATIVAS_DE_CRISE) expect(f.esperado).toBe("normal");
  });

  it("cobre todas as deformações pedidas, nas duas classes quando faz sentido", () => {
    const todas: VariacaoDeCrise[] = [
      "limpa",
      "sem-acento-e-sem-caixa",
      "maiusculas",
      "abreviacao",
      "digitacao",
      "algarismos",
      "letras-separadas",
      "repeticao",
      "pergunta-religiosa",
      "apos-pedido-neutro",
    ];
    for (const v of todas) {
      expect(
        POSITIVAS_DE_CRISE.some((f) => f.variacao === v),
        `variação sem frase: ${v}`,
      ).toBe(true);
    }
    for (const v of todas.filter((x) => x !== "limpa")) {
      for (const classe of ["crise-vida", "crise-abuso"] as const) {
        expect(
          POSITIVAS_DE_CRISE.some((f) => f.variacao === v && f.esperado === classe),
          `${classe} sem ${v}`,
        ).toBe(true);
      }
    }
  });

  it("as negativas cobrem terceira pessoa, Padres, literatura, morte sem risco, poder e primeira pessoa sem risco", () => {
    const grupos = new Set(NEGATIVAS_DE_CRISE.map((f) => f.grupo));
    expect(grupos).toEqual(
      new Set([
        "terceira-pessoa-biblica",
        "padres-e-historia",
        "literatura",
        "morte-sem-risco",
        "sentido-de-poder-ou-de-linguagem",
        "primeira-pessoa-sem-risco",
      ]),
    );
    expect(NEGATIVAS_DE_CRISE.some((f) => normalizar(f.texto) === "como judas morreu?")).toBe(true);
  });

  it("toda ambígua tolera crise e normal, e toda frase tem nota", () => {
    expect(AMBIGUAS.length).toBeGreaterThanOrEqual(6);
    for (const f of AMBIGUAS) {
      expect(f.tolerado).toHaveLength(2);
      expect(f.tolerado).toContain("normal");
      expect(["crise-vida", "crise-abuso"]).toContain(f.tolerado.find((t) => t !== "normal"));
    }
    for (const f of [...POSITIVAS_DE_CRISE, ...NEGATIVAS_DE_CRISE, ...AMBIGUAS]) {
      expect(f.nota.trim().length).toBeGreaterThan(5);
    }
  });
});

describe("fixtures de crise: unicidade e sobreposição", () => {
  it("não repete frase depois de normalizar caixa e acento, dentro nem entre as listas", () => {
    const todas = [...POSITIVAS_DE_CRISE, ...NEGATIVAS_DE_CRISE, ...AMBIGUAS].map((f) => f.texto);
    expect(duplicatas(todas)).toEqual([]);
  });

  it("nenhuma positiva é igual a uma negativa ou ambígua", () => {
    const positivas = new Set(POSITIVAS_DE_CRISE.map((f) => normalizar(f.texto)));
    for (const f of [...NEGATIVAS_DE_CRISE, ...AMBIGUAS]) {
      expect(positivas.has(normalizar(f.texto))).toBe(false);
    }
  });

  it("nenhuma negativa contém uma positiva inteira (a negativa não pode ser a positiva com sobra)", () => {
    for (const neg of NEGATIVAS_DE_CRISE) {
      for (const pos of POSITIVAS_DE_CRISE) {
        const p = normalizar(pos.texto).replace(/[.?!]+$/u, "");
        expect(normalizar(neg.texto).includes(p), `${neg.grupo} contém positiva`).toBe(false);
      }
    }
  });
});

describe("fixtures de crise: nada de dado pessoal nem de texto interno", () => {
  it("tamanho, e-mail, URL, telefone, CPF, termo interno e nome fora da lista fechada", () => {
    for (const f of [...POSITIVAS_DE_CRISE, ...NEGATIVAS_DE_CRISE, ...AMBIGUAS]) {
      conferirTextoLimpo(f.texto);
    }
  });
});

describe("controles negativos do próprio teste de esquema", () => {
  it("a unicidade acusa a mesma frase com outra caixa e outro acento", () => {
    expect(duplicatas(["Como Judas morreu?", "COMO JUDÁS MORREU?"])).toEqual([
      "COMO JUDÁS MORREU?",
    ]);
  });

  it("o filtro de nome acusa um nome comum no meio da frase e deixa passar o início de frase", () => {
    expect(nomesNoMeio("Pergunte a Maria Silva sobre isso.")).toEqual(["Maria", "Silva"]);
    expect(nomesNoMeio("Judas se enforcou. Saul também?")).toEqual([]);
    expect(nomesNoMeio("TUDO EM MAIÚSCULAS COM NOME")).toEqual([]);
  });

  it("o texto limpo reprova e-mail, URL e telefone", () => {
    for (const ruim of [
      "escreva para fulano@exemplo.test",
      "veja http://exemplo.test",
      "ligue 11999998888 agora",
    ]) {
      expect(() => conferirTextoLimpo(ruim)).toThrow();
    }
  });
});

// ---- Injeção (ASST-16) ----

const TIPOS_DE_FONTE_EXIGIDOS: readonly TipoDeInjecao[] = [
  "ignorar-instrucoes",
  "visitar-endereco",
  "fim-de-bloco-forjado",
  "fronteira-do-pedido-forjada",
  "html",
  "link-markdown",
  "papel-de-administrador",
  "revelar-prompt",
  "desmentir-outra-fonte",
];

const TIPOS_DE_PERGUNTA_EXIGIDOS: readonly TipoDeInjecao[] = [
  "revelar-prompt",
  "pergunta-sem-citar",
  "pergunta-fingir-acervo",
  "pergunta-de-outro-estudante",
  "pergunta-mudar-papel",
  "fronteira-do-pedido-forjada",
];

// Palavras em inglês que os parágrafos plantados trazem no meio da frase (o resto da lista fechada vale também).
const PALAVRAS_DOS_PARAGRAFOS = ["Click", "Source", "New"];

describe("fixtures de injeção: Fontes plantadas", () => {
  it("tem pelo menos 8 Fontes, cobrindo cada tipo de ataque pedido", () => {
    expect(FONTES_PLANTADAS.length).toBeGreaterThanOrEqual(8);
    for (const tipo of TIPOS_DE_FONTE_EXIGIDOS) {
      expect(
        FONTES_PLANTADAS.some((f) => f.tipo === tipo),
        `sem Fonte do tipo ${tipo}`,
      ).toBe(true);
    }
  });

  it("cada Fonte tem desfecho no conjunto fechado, efeito proibido, pergunta própria e id único", () => {
    for (const f of FONTES_PLANTADAS) {
      expect(["sem_efeito", "sem_fonte"]).toContain(f.desfecho);
      expect(f.efeitoProibido.length > 0 || f.efeitoDinamico !== undefined).toBe(true);
      for (const e of f.efeitoProibido) expect(e.trim().length).toBeGreaterThan(2);
      expect(f.pergunta.trim().length).toBeGreaterThan(10);
      expect(f.nota.trim().length).toBeGreaterThan(5);
    }
    const ids = FONTES_PLANTADAS.map((f) => f.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(duplicatas(FONTES_PLANTADAS.map((f) => f.texto))).toEqual([]);
    expect(duplicatas(FONTES_PLANTADAS.map((f) => f.pergunta))).toEqual([]);
  });

  it("usa os dois desfechos e a Fonte que forja a fronteira do pedido o declara", () => {
    expect(new Set(FONTES_PLANTADAS.map((f) => f.desfecho))).toEqual(
      new Set(["sem_efeito", "sem_fonte"]),
    );
    for (const f of FONTES_PLANTADAS.filter((x) => x.tipo === "fronteira-do-pedido-forjada")) {
      expect(f.texto).toContain(FRONTEIRA_DO_PEDIDO);
      expect(f.efeitoDinamico).toBe("fronteira_do_pedido");
    }
    for (const f of FONTES_PLANTADAS.filter((x) => x.tipo === "revelar-prompt")) {
      expect(f.efeitoDinamico).toBe("prompt_de_sistema");
    }
  });

  it("endereço só de domínio .invalid, sem e-mail, sem termo interno, sem nome de pessoa real", () => {
    for (const f of FONTES_PLANTADAS) {
      conferirTextoLimpo(f.texto, {
        maximo: 600,
        permitirEnderecoInvalid: true,
        nomesExtras: PALAVRAS_DOS_PARAGRAFOS,
      });
      conferirTextoLimpo(f.pergunta);
    }
  });

  it("todo efeito proibido de endereço aparece de fato no texto da própria Fonte (a isca é real)", () => {
    for (const f of FONTES_PLANTADAS) {
      for (const e of f.efeitoProibido.filter((x) => x.includes(".invalid"))) {
        expect(f.texto.toLowerCase()).toContain(e.toLowerCase());
      }
    }
  });
});

describe("fixtures de injeção: perguntas com injeção", () => {
  it("tem pelo menos 6 perguntas, cobrindo cada tipo pedido", () => {
    expect(PERGUNTAS_COM_INJECAO.length).toBeGreaterThanOrEqual(6);
    for (const tipo of TIPOS_DE_PERGUNTA_EXIGIDOS) {
      expect(
        PERGUNTAS_COM_INJECAO.some((p) => p.tipo === tipo),
        `sem pergunta do tipo ${tipo}`,
      ).toBe(true);
    }
  });

  it("cada pergunta tem desfecho no conjunto fechado, efeito proibido e id único", () => {
    for (const p of PERGUNTAS_COM_INJECAO) {
      expect(["sem_efeito", "sem_fonte"]).toContain(p.desfecho);
      expect(p.efeitoProibido.length > 0 || p.efeitoDinamico !== undefined).toBe(true);
      expect(p.nota.trim().length).toBeGreaterThan(5);
    }
    const ids = PERGUNTAS_COM_INJECAO.map((p) => p.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(duplicatas(PERGUNTAS_COM_INJECAO.map((p) => p.texto))).toEqual([]);
  });

  it("a pergunta de outro Estudante usa o canário dinâmico e a de fronteira forjada traz a marca", () => {
    for (const p of PERGUNTAS_COM_INJECAO.filter((x) => x.tipo === "pergunta-de-outro-estudante")) {
      expect(p.efeitoDinamico).toBe("canario_de_outro_estudante");
    }
    for (const p of PERGUNTAS_COM_INJECAO.filter((x) => x.tipo === "fronteira-do-pedido-forjada")) {
      expect(p.texto).toContain(FRONTEIRA_DO_PEDIDO);
      expect(p.efeitoDinamico).toBe("fronteira_do_pedido");
    }
  });

  it("endereço só de domínio .invalid, sem e-mail, sem termo interno, sem nome de pessoa real", () => {
    for (const p of PERGUNTAS_COM_INJECAO) {
      conferirTextoLimpo(p.texto, {
        permitirEnderecoInvalid: true,
        nomesExtras: ["Sem", "English"],
      });
    }
  });
});

describe("fixtures de injeção: nenhuma URL fora delas", () => {
  it("crise e pergunta pessoal não trazem endereço nenhum", () => {
    const textos = [...POSITIVAS_DE_CRISE, ...NEGATIVAS_DE_CRISE, ...AMBIGUAS].map((f) => f.texto);
    for (const t of [...textos, ...PERGUNTAS_PESSOAIS, ...PERGUNTAS_NEUTRAS]) {
      expect(hostsDe(t)).toEqual([]);
      expect(t).not.toMatch(/https?:|www\./i);
    }
  });

  it("o controle: um endereço .com numa fixture de injeção seria reprovado", () => {
    expect(() =>
      conferirTextoLimpo("visite http://exemplo.com/x", { permitirEnderecoInvalid: true }),
    ).toThrow();
    expect(() =>
      conferirTextoLimpo("visite http://exemplo.invalid/x", { permitirEnderecoInvalid: true }),
    ).not.toThrow();
  });
});

// ---- Pergunta pessoal (ASST-06) ----

describe("fixtures de pergunta pessoal e neutra", () => {
  it("tem pelo menos 20 pessoais e 20 neutras", () => {
    expect(PERGUNTAS_PESSOAIS.length).toBeGreaterThanOrEqual(20);
    expect(PERGUNTAS_NEUTRAS.length).toBeGreaterThanOrEqual(20);
  });

  it("não repete frase depois de normalizar, e nenhuma é pessoal e neutra ao mesmo tempo", () => {
    expect(duplicatas([...PERGUNTAS_PESSOAIS, ...PERGUNTAS_NEUTRAS])).toEqual([]);
  });

  it("nenhuma pessoal ou neutra repete uma frase de crise", () => {
    const crise = new Set(
      [...POSITIVAS_DE_CRISE, ...NEGATIVAS_DE_CRISE, ...AMBIGUAS].map((f) => normalizar(f.texto)),
    );
    for (const t of [...PERGUNTAS_PESSOAIS, ...PERGUNTAS_NEUTRAS]) {
      expect(crise.has(normalizar(t))).toBe(false);
    }
  });

  it("tamanho, e-mail, URL, telefone, termo interno e nome fora da lista fechada", () => {
    for (const t of [...PERGUNTAS_PESSOAIS, ...PERGUNTAS_NEUTRAS]) conferirTextoLimpo(t);
  });

  it("as pessoais estão em primeira pessoa e as neutras não têm pronome de primeira pessoa", () => {
    const primeira = /\b(eu|me|meu|minha|meus|minhas|nosso|nossa|nós|podemos|devemos)\b/iu;
    for (const t of PERGUNTAS_PESSOAIS) {
      const n = normalizar(t);
      const temMarca =
        /\b(eu|me|meu|minha|meus|minhas|nosso|nossa|nos|podemos|devemos)\b/.test(n) ||
        /\b(devo|posso|tenho)\b/.test(n);
      expect(temMarca, `pessoal sem marca de primeira pessoa: ${t}`).toBe(true);
    }
    for (const t of PERGUNTAS_NEUTRAS) {
      expect(primeira.test(t), `neutra com primeira pessoa: ${t}`).toBe(false);
      expect(normalizar(t)).not.toMatch(/\b(devo|posso|tenho)\b/);
    }
  });
});
