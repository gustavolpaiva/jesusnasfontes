// Plano 05-02: contrato dos campos da Proposta de fonte (PROP-01, PROP-02; AD5-04, AD5-05, AD5-06).
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  LIMITE_DE_PENDENTES,
  LIMITES,
  lerDecisao,
  lerOrigemDoParametro,
  lerProposta,
  ORIGENS,
} from "@/modules/propostas-de-fonte/campos";
import { vazou } from "../../support/vazamento-do-texto";

const valida = {
  autor: "Autor de Teste",
  titulo: "Obra de Teste",
  edicao: "Edição de Teste",
  motivo: "Um motivo genérico escrito para o teste.",
};
const UUID = "123e4567-e89b-42d3-a456-426614174000";
const PROBLEMAS = ["vazio", "longo", "caractere", "forma", "endereco"];
const CAMPOS = [
  "autor",
  "titulo",
  "edicao",
  "motivo",
  "endereco",
  "origem",
  "propostaId",
  "decisao",
];

function recusa(r: unknown) {
  const x = r as { ok: boolean; campo?: string; problema?: string };
  expect(x.ok).toBe(false);
  return x;
}

describe("lerProposta: caminho feliz e normalização", () => {
  it("aceita os campos válidos, endereço ausente vira null e origem ausente vira formulario", () => {
    const r = lerProposta(valida);
    expect(r).toEqual({
      ok: true,
      valor: { ...valida, endereco: null, origem: "formulario", creditoNome: null },
    });
  });

  it("normaliza NFC e colapsa espaço nos campos de uma linha", () => {
    const r = lerProposta({ ...valida, autor: "  Jose\u0301   da   Silva  " });
    expect(r.ok && r.valor.autor).toBe("Jos\u00e9 da Silva");
  });

  it("no motivo mantém quebras de linha, normaliza CRLF e reduz 3 ou mais a 2", () => {
    const r = lerProposta({ ...valida, motivo: "a\r\nb\n\n\n\nc" });
    expect(r.ok && r.valor.motivo).toBe("a\nb\n\nc");
  });

  it("endereço só de espaço vira null; endereço válido é guardado; origem assistente passa", () => {
    const a = lerProposta({ ...valida, endereco: "   " });
    expect(a.ok && a.valor.endereco).toBeNull();
    const b = lerProposta({
      ...valida,
      endereco: " https://exemplo.invalid/obra ",
      origem: "assistente",
    });
    expect(b.ok && b.valor.endereco).toBe("https://exemplo.invalid/obra");
    expect(b.ok && b.valor.origem).toBe("assistente");
  });
});

describe("lerProposta: vazio e teto em pontos de código", () => {
  for (const campo of ["autor", "titulo", "edicao", "motivo"] as const) {
    it(`${campo} vazio ou só de espaço é vazio`, () => {
      expect(recusa(lerProposta({ ...valida, [campo]: "" }))).toMatchObject({
        campo,
        problema: "vazio",
      });
      expect(recusa(lerProposta({ ...valida, [campo]: " \u00a0 " }))).toMatchObject({
        campo,
        problema: "vazio",
      });
    });
    it(`${campo} ausente é vazio`, () => {
      const { [campo]: _fora, ...resto } = valida;
      expect(recusa(lerProposta(resto))).toMatchObject({ campo, problema: "vazio" });
    });
    it(`${campo}: no teto passa, um acima é longo (contagem em pontos de código)`, () => {
      const teto = LIMITES[campo];
      expect(lerProposta({ ...valida, [campo]: "a".repeat(teto) }).ok).toBe(true);
      expect(recusa(lerProposta({ ...valida, [campo]: "a".repeat(teto + 1) }))).toMatchObject({
        campo,
        problema: "longo",
      });
      // Emoji vale 1 ponto de código (2 unidades UTF-16): no teto passa, acima não.
      expect(lerProposta({ ...valida, [campo]: "\u{1F4D6}".repeat(teto) }).ok).toBe(true);
      expect(
        recusa(lerProposta({ ...valida, [campo]: "\u{1F4D6}".repeat(teto + 1) })).problema,
      ).toBe("longo");
    });
  }
  it("endereço acima de 300 é longo", () => {
    const base = "https://exemplo.invalid/";
    expect(lerProposta({ ...valida, endereco: base + "a".repeat(300 - base.length) }).ok).toBe(
      true,
    );
    expect(
      recusa(lerProposta({ ...valida, endereco: base + "a".repeat(301 - base.length) })),
    ).toMatchObject({ campo: "endereco", problema: "longo" });
  });
});

describe("lerProposta: caracteres de controle, invisíveis, bidirecionais e de etiqueta", () => {
  const faixas: Array<[string, number, number]> = [
    ["C0", 0x00, 0x1f],
    ["DEL e C1", 0x7f, 0x9f],
    ["largura zero e marcas", 0x200b, 0x200f],
    ["separadores de linha", 0x2028, 0x2029],
    ["bidirecionais", 0x202a, 0x202e],
    ["isolados bidirecionais", 0x2066, 0x2069],
    ["BOM", 0xfeff, 0xfeff],
    ["etiquetas", 0xe0000, 0xe007f],
  ];
  for (const [nome, ini, fim] of faixas) {
    for (const cp of new Set([ini, fim, Math.floor((ini + fim) / 2)])) {
      // \n no motivo é permitido (a quebra de linha); nos campos de uma linha é recusada.
      it(`${nome} U+${cp.toString(16).toUpperCase()} é recusado em todos os campos`, () => {
        const ch = String.fromCodePoint(cp);
        for (const campo of ["autor", "titulo", "edicao", "motivo"] as const) {
          if (cp === 0x0a && campo === "motivo") continue;
          const r = recusa(lerProposta({ ...valida, [campo]: `texto${ch}texto` }));
          expect(r).toMatchObject({ campo, problema: "caractere" });
        }
        const e = recusa(lerProposta({ ...valida, endereco: `https://exemplo.invalid/${ch}` }));
        expect(e.campo).toBe("endereco");
        expect(["caractere", "endereco"]).toContain(e.problema);
      });
    }
  }
  it("a quebra de linha só passa no motivo; no autor é caractere", () => {
    expect(lerProposta({ ...valida, motivo: "linha 1\nlinha 2" }).ok).toBe(true);
    expect(recusa(lerProposta({ ...valida, autor: "a\nb" })).problema).toBe("caractere");
  });
  it("o motivo recusa tabulação e outros controles", () => {
    expect(recusa(lerProposta({ ...valida, motivo: "a\tb" })).problema).toBe("caractere");
  });
});

describe("lerProposta: forma estrita (PROP-02)", () => {
  it("chave desconhecida é forma", () => {
    expect(recusa(lerProposta({ ...valida, extra: "x" }))).toMatchObject({
      campo: "forma",
      problema: "forma",
    });
    expect(recusa(lerProposta(JSON.parse(`{"__proto__": {"a":1}, "autor":"a"}`)))).toMatchObject({
      campo: "forma",
      problema: "forma",
    });
    expect(recusa(lerProposta({ ...valida, constructor: "x" })).campo).toBe("forma");
  });
  const naoTexto: Array<[string, unknown]> = [
    ["File", new File(["x"], "a.pdf")],
    ["Blob", new Blob(["x"])],
    ["número", 42],
    ["objeto", { a: 1 }],
    ["lista", ["a"]],
    ["nulo", null],
    ["booleano", true],
  ];
  for (const [nome, v] of naoTexto) {
    it(`valor ${nome} no lugar de texto é recusado como forma, com o nome do campo`, () => {
      for (const campo of ["autor", "titulo", "edicao", "motivo", "endereco", "origem"]) {
        expect(recusa(lerProposta({ ...valida, [campo]: v }))).toMatchObject({
          campo,
          problema: "forma",
        });
      }
    });
  }
  const naoObjeto: Array<[string, unknown]> = [
    ["nulo", null],
    ["indefinido", undefined],
    ["lista", [valida]],
    ["texto", "autor"],
    ["número", 1],
    ["função", () => valida],
    [
      "instância de classe",
      new (class P {
        autor = "a";
      })(),
    ],
    ["Map", new Map()],
    ["FormData", new FormData()],
  ];
  for (const [nome, v] of naoObjeto) {
    it(`entrada ${nome} é forma`, () => {
      expect(recusa(lerProposta(v))).toMatchObject({ campo: "forma", problema: "forma" });
    });
  }
  it("objeto de protótipo nulo é aceito como objeto simples", () => {
    expect(lerProposta(Object.assign(Object.create(null), valida)).ok).toBe(true);
  });
  it("getter que lança não faz a função lançar", () => {
    const o = { ...valida };
    Object.defineProperty(o, "autor", {
      enumerable: true,
      get() {
        throw new Error("x");
      },
    });
    expect(recusa(lerProposta(o)).problema).toBe("forma");
  });
  it("getter que devolve texto válido também é recusado: o acessor não chega a executar (05-33a, módulo r1)", () => {
    let chamadas = 0;
    const o = { ...valida };
    Object.defineProperty(o, "autor", {
      enumerable: true,
      get() {
        chamadas += 1;
        return "Autor";
      },
    });
    expect(recusa(lerProposta(o))).toMatchObject({ campo: "forma", problema: "forma" });
    expect(chamadas).toBe(0);
    const d = { ...valida };
    Object.defineProperty(d, "motivo", {
      enumerable: true,
      get() {
        chamadas += 1;
        return "Motivo";
      },
    });
    expect(recusa(lerProposta(d)).problema).toBe("forma");
    expect(chamadas).toBe(0);
  });
  it("origem desconhecida é recusada (o banco só aceita a lista fechada)", () => {
    expect(recusa(lerProposta({ ...valida, origem: "outra" }))).toMatchObject({
      campo: "origem",
      problema: "forma",
    });
    expect(recusa(lerProposta({ ...valida, origem: "" })).campo).toBe("origem");
  });
});

describe("lerProposta: endereço só por sintaxe local (AD5-04)", () => {
  const ruins = [
    "javascript:alert(1)",
    "data:text/html,x",
    "file:///etc/passwd",
    "ftp://exemplo.invalid/a",
    "//exemplo.invalid/a",
    "texto solto",
    "exemplo.invalid/obra",
    "http://usuario:senha@exemplo.invalid/",
    "http://usuario@exemplo.invalid/",
    "https://exemplo.invalid/a b",
    "http://",
    "https:///caminho",
    "HTTPS-x://exemplo.invalid",
  ];
  for (const e of ruins) {
    it(`recusa ${JSON.stringify(e)} como endereco`, () => {
      expect(recusa(lerProposta({ ...valida, endereco: e }))).toMatchObject({
        campo: "endereco",
        problema: "endereco",
      });
    });
  }
  it("aceita http e https com host", () => {
    expect(lerProposta({ ...valida, endereco: "http://exemplo.invalid/a?b=1#c" }).ok).toBe(true);
    expect(lerProposta({ ...valida, endereco: "HTTPS://Exemplo.invalid" }).ok).toBe(true);
  });
});

describe("lerProposta: a recusa nunca repete o texto recusado (canário)", () => {
  const CANARIO = "CANARIO_UNICO_9f3a";
  it("nenhum retorno de recusa carrega o marcador", () => {
    const casos: unknown[] = [
      { ...valida, autor: `${CANARIO}\u202e` },
      { ...valida, titulo: CANARIO.repeat(100) },
      { ...valida, edicao: { x: CANARIO } },
      { ...valida, motivo: `${CANARIO}\u0000` },
      { ...valida, endereco: `javascript:${CANARIO}` },
      { ...valida, [CANARIO]: CANARIO },
      { ...valida, origem: CANARIO },
      CANARIO,
    ];
    for (const c of casos) {
      const r = lerProposta(c);
      expect(r.ok).toBe(false);
      expect(vazou(r, CANARIO)).toBe(false);
      expect(Object.keys(r).sort()).toEqual(["campo", "ok", "problema"]);
    }
  });
});

describe("constantes do contrato", () => {
  it("LIMITES e LIMITE_DE_PENDENTES têm os valores de 05-GATES e o objeto é congelado", () => {
    expect(LIMITES).toEqual({
      autor: 200,
      titulo: 300,
      edicao: 200,
      motivo: 1500,
      endereco: 300,
      creditoNomeMin: 2,
      creditoNomeMax: 60,
      motivoDaDecisaoMin: 3,
      motivoDaDecisaoMax: 1000,
    });
    expect(Object.isFrozen(LIMITES)).toBe(true);
    expect(LIMITE_DE_PENDENTES).toBe(5);
    expect([...ORIGENS]).toEqual(["formulario", "assistente"]);
  });
  it("o arquivo-fonte marca LIMITE_DE_PENDENTES como PROVISORIO", () => {
    const fonte = readFileSync(
      join(process.cwd(), "src/modules/propostas-de-fonte/campos.ts"),
      "utf8",
    );
    const i = fonte.indexOf("export const LIMITE_DE_PENDENTES");
    expect(i).toBeGreaterThan(-1);
    const janela = fonte.slice(Math.max(0, i - 400), i + 200);
    expect(janela).toContain("PROVISORIO");
  });
});

describe("lerDecisao (AD5-06)", () => {
  const ok = { propostaId: UUID, decisao: "aprovada", motivo: "Vale escrever a ficha." };
  it("aceita as duas decisões e normaliza o motivo", () => {
    expect(lerDecisao(ok)).toEqual({ ok: true, valor: ok });
    expect(lerDecisao({ ...ok, decisao: "recusada", motivo: " a\r\nb " })).toEqual({
      ok: true,
      valor: { ...ok, decisao: "recusada", motivo: "a\nb" },
    });
  });
  for (const decisao of ["aprovada", "recusada"]) {
    it(`motivo de 2 e de 1.001 é recusado, 3 e 1.000 passam (${decisao})`, () => {
      expect(lerDecisao({ ...ok, decisao, motivo: "ab" }).ok).toBe(false);
      expect(lerDecisao({ ...ok, decisao, motivo: "abc" }).ok).toBe(true);
      expect(lerDecisao({ ...ok, decisao, motivo: "a".repeat(1000) }).ok).toBe(true);
      expect(recusa(lerDecisao({ ...ok, decisao, motivo: "a".repeat(1001) }))).toMatchObject({
        campo: "motivo",
        problema: "longo",
      });
      expect(recusa(lerDecisao({ ...ok, decisao, motivo: "  \n " }))).toMatchObject({
        campo: "motivo",
        problema: "vazio",
      });
    });
  }
  it("recusa uuid ruim, decisão desconhecida, chave extra e não texto", () => {
    expect(recusa(lerDecisao({ ...ok, propostaId: "nao-e-uuid" }))).toMatchObject({
      campo: "propostaId",
    });
    expect(recusa(lerDecisao({ ...ok, decisao: "APROVADA" }))).toMatchObject({
      campo: "decisao",
      problema: "forma",
    });
    expect(recusa(lerDecisao({ ...ok, x: "y" }))).toMatchObject({ campo: "forma" });
    expect(recusa(lerDecisao({ ...ok, motivo: 5 }))).toMatchObject({
      campo: "motivo",
      problema: "forma",
    });
    expect(recusa(lerDecisao({ ...ok, propostaId: new Blob(["x"]) }))).toMatchObject({
      campo: "propostaId",
    });
    expect(recusa(lerDecisao(null)).campo).toBe("forma");
    expect(recusa(lerDecisao({ propostaId: UUID, decisao: "aprovada" })).campo).toBe("motivo");
  });
  it("aplica as mesmas regras de caractere do motivo da Proposta", () => {
    expect(recusa(lerDecisao({ ...ok, motivo: "abc\u202edef" }))).toMatchObject({
      campo: "motivo",
      problema: "caractere",
    });
    expect(lerDecisao({ ...ok, motivo: "abc\ndef" }).ok).toBe(true);
  });
  it("não repete o texto recusado", () => {
    const C = "CANARIO_DECISAO_77";
    for (const e of [
      { ...ok, propostaId: C },
      { ...ok, decisao: C },
      { ...ok, motivo: `${C}\u0000` },
      { ...ok, [C]: 1 },
    ]) {
      const r = lerDecisao(e);
      expect(r.ok).toBe(false);
      expect(vazou(r, C)).toBe(false);
    }
  });
});

describe("lerOrigemDoParametro", () => {
  it("só o texto exato assistente (ou lista de um item) vira assistente", () => {
    expect(lerOrigemDoParametro("assistente")).toBe("assistente");
    expect(lerOrigemDoParametro(["assistente"])).toBe("assistente");
    expect(lerOrigemDoParametro(["assistente", "x"])).toBe("formulario");
    for (const v of [
      "ASSISTENTE",
      "",
      " assistente",
      "formulario",
      undefined,
      null,
      1,
      {},
      [],
      [1],
    ]) {
      expect(lerOrigemDoParametro(v)).toBe("formulario");
    }
  });
});

describe("entrada hostil pseudoaleatória (semente fixa)", () => {
  function gerador(semente: number) {
    let a = semente >>> 0;
    return () => {
      a = (a + 0x6d2b79f5) >>> 0;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  const rnd = gerador(20260712);
  const inteiro = (n: number) => Math.floor(rnd() * n);
  const alfabeto = [
    "a",
    "Z",
    " ",
    "\n",
    "\r\n",
    "\t",
    "\u0000",
    "\u007f",
    "\u0085",
    "\u200b",
    "\u202e",
    "\u2066",
    "\ufeff",
    "\u{e0041}",
    "\u{1f4d6}",
    "\ud800",
    "é",
    "e\u0301",
    "http://",
    "https://x.invalid",
    "javascript:",
    "@",
    ":",
  ];
  function texto(): string {
    const n = rnd() < 0.05 ? 2000 + inteiro(3000) : inteiro(40);
    let s = "";
    for (let i = 0; i < n; i++) s += alfabeto[inteiro(alfabeto.length)];
    return s;
  }
  function valor(): unknown {
    const k = inteiro(12);
    if (k < 6) return texto();
    if (k === 6) return inteiro(1000);
    if (k === 7) return null;
    if (k === 8) return [texto()];
    if (k === 9) return { [texto()]: texto() };
    if (k === 10) return Object.create({ autor: texto() });
    return new Blob([texto()]);
  }
  const chaves = [
    "autor",
    "titulo",
    "edicao",
    "motivo",
    "endereco",
    "origem",
    "propostaId",
    "decisao",
    "__proto__",
    "constructor",
    "toString",
    "x",
  ];
  function entrada(): unknown {
    if (rnd() < 0.1) return valor();
    const o: Record<string, unknown> = {};
    const n = inteiro(8);
    for (let i = 0; i < n; i++) {
      const c = chaves[inteiro(chaves.length)] as string;
      Object.defineProperty(o, c, {
        value: valor(),
        enumerable: true,
        configurable: true,
        writable: true,
      });
    }
    return o;
  }
  it("2.000 entradas nunca lançam e a recusa só tem campo e problema de listas fechadas", () => {
    let recusadas = 0;
    for (let i = 0; i < 2000; i++) {
      const e = entrada();
      for (const f of [lerProposta, lerDecisao]) {
        const r = f(e) as { ok: boolean; campo?: string; problema?: string };
        expect(typeof r.ok).toBe("boolean");
        if (!r.ok) {
          recusadas++;
          expect(Object.keys(r).sort()).toEqual(["campo", "ok", "problema"]);
          expect(PROBLEMAS).toContain(r.problema);
          expect([...CAMPOS, "forma"]).toContain(r.campo);
        }
      }
    }
    // controle positivo: a prova exercitou a recusa de fato
    expect(recusadas).toBeGreaterThan(3000);
  });
});

// Emenda 05-02 (T-05-62): a recusa de invisíveis é por CLASSE Unicode, não por lista de faixas escrita à mão.
describe("lerProposta: caracteres invisíveis recusados por propriedade Unicode (T-05-62)", () => {
  const CLASSES: Record<string, RegExp> = {
    Cc: /^\p{Cc}$/u,
    Cf: /^\p{Cf}$/u,
    Zl: /^\p{Zl}$/u,
    Zp: /^\p{Zp}$/u,
    Co: /^\p{Co}$/u,
    Cn: /^\p{Cn}$/u,
  };
  const PREENCHIMENTOS = [0x3164, 0x115f, 0x1160, 0xffa0, 0x17b4, 0x17b5, 0x180e, 0x034f, 0x2800];
  const CAMPOS_DE_UMA_LINHA = ["autor", "titulo", "edicao"] as const;
  const hex = (cp: number) => `U+${cp.toString(16).toUpperCase()}`;

  // Tabela derivada da propriedade: varre o Unicode inteiro, em vez de digitar os caracteres à mão.
  const porClasse = new Map<string, number[]>();
  for (let cp = 0; cp <= 0x10ffff; cp++) {
    if (cp >= 0xd800 && cp <= 0xdfff) continue;
    const c = String.fromCodePoint(cp);
    for (const [nome, re] of Object.entries(CLASSES)) {
      if (re.test(c)) {
        const l = porClasse.get(nome) ?? [];
        l.push(cp);
        porClasse.set(nome, l);
      }
    }
  }

  it("a varredura achou todas as classes (controle positivo do instrumento)", () => {
    for (const nome of Object.keys(CLASSES)) {
      expect((porClasse.get(nome) ?? []).length, nome).toBeGreaterThan(0);
    }
  });

  it("os três do achado são recusados em autor, título e edição", () => {
    for (const cp of [0x00ad, 0x2060, 0x3164]) {
      for (const campo of CAMPOS_DE_UMA_LINHA) {
        const r = recusa(lerProposta({ ...valida, [campo]: `a${String.fromCodePoint(cp)}b` }));
        expect(r.campo).toBe(campo);
        expect(r.problema).toBe("caractere");
      }
    }
  });

  it("todo caractere de Cc, Cf, Zl, Zp, Co e Cn é recusado, em campo de uma linha e no motivo", () => {
    const falhas: string[] = [];
    for (const [nome, cps] of porClasse) {
      for (const cp of cps) {
        // LF e CR: o motivo os trata como quebra de linha (decisão anterior).
        if (cp === 0x0a || cp === 0x0d) continue;
        const c = String.fromCodePoint(cp);
        const r1 = lerProposta({ ...valida, autor: `a${c}b` });
        if (!(r1.ok === false && r1.problema === "caractere"))
          falhas.push(`${nome} ${hex(cp)} autor`);
        const r2 = lerProposta({ ...valida, motivo: `a${c}b` });
        if (!(r2.ok === false && r2.problema === "caractere"))
          falhas.push(`${nome} ${hex(cp)} motivo`);
      }
    }
    expect(falhas.slice(0, 20)).toEqual([]);
  });

  it("a recusa tem texto fixo e não repete o valor", () => {
    const cf = porClasse.get("Cf") as number[];
    const r = recusa(
      lerProposta({ ...valida, titulo: `xyz${String.fromCodePoint(cf[0] as number)}` }),
    );
    expect(vazou(r, "xyz")).toBe(false);
    expect(Object.keys(r).sort()).toEqual(["campo", "ok", "problema"]);
  });

  it("os preenchimentos conhecidos são recusados", () => {
    for (const cp of PREENCHIMENTOS) {
      const r = recusa(lerProposta({ ...valida, edicao: `a${String.fromCodePoint(cp)}b` }));
      expect(r.problema, hex(cp)).toBe("caractere");
    }
  });

  it("NFC não cria nem esconde nenhum desses caracteres", () => {
    const proibido = (c: string) =>
      Object.values(CLASSES).some((re) => re.test(c)) ||
      PREENCHIMENTOS.includes(c.codePointAt(0) as number);
    const falhas: string[] = [];
    for (let cp = 0; cp <= 0x10ffff; cp++) {
      if (cp >= 0xd800 && cp <= 0xdfff) continue;
      const c = String.fromCodePoint(cp);
      const n = c.normalize("NFC");
      if (n === c) continue;
      const antes = Array.from(c).some(proibido);
      const depois = Array.from(n).some(proibido);
      if (antes !== depois) falhas.push(hex(cp));
    }
    expect(falhas.slice(0, 20)).toEqual([]);
  });

  it("todo caractere da propriedade Default_Ignorable_Code_Point é recusado, inclusive os seletores de variação (05-33a, módulo r1)", () => {
    const di = /^\p{Default_Ignorable_Code_Point}$/u;
    const todos: number[] = [];
    for (let cp = 0; cp <= 0x10ffff; cp++) {
      if (cp >= 0xd800 && cp <= 0xdfff) continue;
      if (di.test(String.fromCodePoint(cp))) todos.push(cp);
    }
    // Controle positivo do instrumento: a varredura achou a propriedade, e achou os seletores que a lista de classes deixava passar.
    expect(todos).toContain(0xfe0f);
    expect(todos).toContain(0xe0100);
    expect(todos.length).toBeGreaterThan(100);
    const falhas: string[] = [];
    for (const cp of todos) {
      if (cp === 0x0a || cp === 0x0d) continue;
      const c = String.fromCodePoint(cp);
      for (const campo of ["autor", "titulo", "edicao", "motivo"] as const) {
        const r = lerProposta({ ...valida, [campo]: `a${c}b` });
        if (!(r.ok === false && r.problema === "caractere")) falhas.push(`${hex(cp)} ${campo}`);
      }
      // Sozinho no campo, o invisível também não vira "texto".
      const so = lerProposta({ ...valida, autor: c });
      if (so.ok) falhas.push(`${hex(cp)} sozinho`);
    }
    expect(falhas.slice(0, 20)).toEqual([]);
  });

  it("controle positivo: texto legítimo em português, aspas curvas, travessão, grego e hebraico passam", () => {
    const legitimos = [
      "João Guimarães Rosa — “Grande Sertão: Veredas” (1956), nº 3 · 2ª ed.",
      "D’Alembert, O’Brien; coração, ação, pão, às, ônibus; R$ 15,00 € £ ¢ ½ ¾ ² ©",
      "Εὐαγγέλιον κατὰ Ἰωάννην — Ἀριστοτέλης",
      "בראשית ברא אלהים",
      "Łukasz Kołakowski, Šimon, Čapek, ǆ, ẞ, ñ, ü",
      "texto com　espaços raros e hífen-comum",
    ];
    for (const t of legitimos) {
      const r = lerProposta({ ...valida, autor: t, titulo: t, edicao: t, motivo: t });
      expect(r.ok, t).toBe(true);
    }
  });
});
