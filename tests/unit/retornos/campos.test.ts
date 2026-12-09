// Plano 06-02: contrato dos campos do retorno (RET-02; AD6-02, AD6-32, AD6-35).
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  ALVOS,
  LIMITE_DE_PENDENTES,
  LIMITES,
  lerDecisaoDeRetorno,
  lerRetorno,
  normalizarTexto,
  ORIGENS,
  TIPOS,
} from "@/modules/retornos/campos";
import { gerarHostis } from "../../support/propostas-hostis";
import { vazou } from "../../support/vazamento-do-texto";

const valido = { tipo: "ajuste", alvo: "site", texto: "Um texto de teste." };
const len = (s: string) => Array.from(s).length;

function recusa(r: unknown) {
  const x = r as { ok: boolean; campo?: string; problema?: string };
  expect(x.ok).toBe(false);
  return x;
}

describe("constantes", () => {
  it("listas e limites do contrato", () => {
    expect(TIPOS).toEqual(["ajuste", "correcao", "melhoria"]);
    expect(ALVOS).toEqual(["site", "passagem", "ficha", "mapa"]);
    expect(ORIGENS).toEqual(["formulario"]);
    expect(LIMITES.texto).toBe(1500);
    expect(LIMITES.referencia).toBe(200);
    expect(LIMITES.motivoDaDecisaoMin).toBe(3);
    expect(LIMITES.motivoDaDecisaoMax).toBe(1000);
    expect(LIMITE_DE_PENDENTES).toBe(5);
  });
});

describe("lerRetorno: tipo e alvo", () => {
  for (const tipo of TIPOS) {
    it(`aceita tipo ${tipo}`, () => {
      const r = lerRetorno({ ...valido, tipo });
      expect(r.ok && r.valor.tipo).toBe(tipo);
    });
  }
  for (const alvo of ALVOS) {
    it(`aceita alvo ${alvo}`, () => {
      const r = lerRetorno({ ...valido, alvo });
      expect(r.ok && r.valor.alvo).toBe(alvo);
    });
  }
  for (const ruim of ["Ajuste", " ajuste", "ajuste ", "outro", "", 1, null]) {
    it(`recusa tipo ${JSON.stringify(ruim)} sem ecoar o valor`, () => {
      const x = recusa(lerRetorno({ ...valido, tipo: ruim }));
      expect(x.campo).toBe("tipo");
      expect(JSON.stringify(x)).not.toContain("outro");
    });
    it(`recusa alvo ${JSON.stringify(ruim)}`, () => {
      expect(recusa(lerRetorno({ ...valido, alvo: ruim })).campo).toBe("alvo");
    });
  }
  it("tipo e alvo ausentes são recusados", () => {
    expect(recusa(lerRetorno({ alvo: "site", texto: "x" })).campo).toBe("tipo");
    expect(recusa(lerRetorno({ tipo: "ajuste", texto: "x" })).campo).toBe("alvo");
  });
});

describe("lerRetorno: texto", () => {
  it("aceita 1 e 1.500; recusa 0, só espaço e 1.501", () => {
    expect(lerRetorno({ ...valido, texto: "a" }).ok).toBe(true);
    expect(lerRetorno({ ...valido, texto: "a".repeat(1500) }).ok).toBe(true);
    expect(recusa(lerRetorno({ ...valido, texto: "" })).problema).toBe("vazio");
    expect(recusa(lerRetorno({ ...valido, texto: "  \n   " })).problema).toBe("vazio");
    const x = recusa(lerRetorno({ ...valido, texto: "a".repeat(1501) }));
    expect(x.problema).toBe("longo");
    expect(x.campo).toBe("texto");
  });
  it("conta pontos de código, não unidades UTF-16", () => {
    expect(lerRetorno({ ...valido, texto: "😀".repeat(1500) }).ok).toBe(true);
    expect(lerRetorno({ ...valido, texto: "😀".repeat(1501) }).ok).toBe(false);
  });
  it("aceita quebra de linha, colapsa espaço repetido e normaliza CRLF", () => {
    const r = lerRetorno({ ...valido, texto: "linha  um\r\nlinha   dois" });
    expect(r.ok && r.valor.texto).toBe("linha um\nlinha dois");
  });
  it("texto ausente ou não texto", () => {
    expect(recusa(lerRetorno({ tipo: "ajuste", alvo: "site" })).problema).toBe("vazio");
    expect(recusa(lerRetorno({ ...valido, texto: 5 })).problema).toBe("forma");
  });
});

describe("lerRetorno: referência e origem", () => {
  it("ausente, vazia ou só espaço vira nula", () => {
    for (const referencia of [undefined, "", "   "]) {
      const r = lerRetorno({ ...valido, referencia });
      expect(r.ok && r.valor.referencia).toBeNull();
    }
  });
  it("200 aceita, 201 recusa", () => {
    expect(lerRetorno({ ...valido, referencia: "a".repeat(200) }).ok).toBe(true);
    const x = recusa(lerRetorno({ ...valido, referencia: "a".repeat(201) }));
    expect(x.campo).toBe("referencia");
    expect(x.problema).toBe("longo");
  });
  it("endereço na referência é só texto", () => {
    const r = lerRetorno({ ...valido, referencia: "http://exemplo.invalid/x" });
    expect(r.ok && r.valor.referencia).toBe("http://exemplo.invalid/x");
  });
  it("referência é de uma linha: quebra de linha e tabulação são recusadas", () => {
    expect(recusa(lerRetorno({ ...valido, referencia: "a\nb" })).problema).toBe("caractere");
    expect(recusa(lerRetorno({ ...valido, referencia: "a\tb" })).problema).toBe("caractere");
    const r = lerRetorno({ ...valido, referencia: "a    b" });
    expect(r.ok && r.valor.referencia).toBe("a b");
  });
  it("origem padrão formulario; só formulario vale", () => {
    const r = lerRetorno(valido);
    expect(r.ok && r.valor.origem).toBe("formulario");
    expect(lerRetorno({ ...valido, origem: "formulario" }).ok).toBe(true);
    expect(recusa(lerRetorno({ ...valido, origem: "assistente" })).campo).toBe("origem");
    expect(recusa(lerRetorno({ ...valido, origem: 1 })).campo).toBe("origem");
  });
});

describe("lerRetorno: forma", () => {
  it("chave a mais, valor não texto, objetos de navegador e acessor são recusados; nunca lança", () => {
    expect(recusa(lerRetorno({ ...valido, extra: "x" })).campo).toBe("forma");
    expect(recusa(lerRetorno({ ...valido, referencia: 3 })).problema).toBe("forma");
    for (const v of [new File(["x"], "a.txt"), new Blob(["x"]), new FormData(), null, "x", [], 3]) {
      expect(() => lerRetorno(v)).not.toThrow();
      expect(recusa(lerRetorno(v)).campo).toBe("forma");
    }
    expect(recusa(lerRetorno({ ...valido, texto: new Blob(["x"]) })).problema).toBe("forma");
    const comAcessor = {
      tipo: "ajuste",
      alvo: "site",
      get texto() {
        throw new Error("executou");
      },
    };
    expect(() => lerRetorno(comAcessor)).not.toThrow();
    expect(recusa(lerRetorno(comAcessor)).campo).toBe("forma");
  });
});

describe("paridade com o corpus hostil da Proposta (T-06-02)", () => {
  const { aceitos, recusados } = gerarHostis({ urlDeControle: "http://127.0.0.1:9" });
  const porCaractere = recusados.filter((i) => i.problema === "caractere");

  it("o corpus tem recusados por caractere e aceitos de texto", () => {
    expect(porCaractere.length).toBeGreaterThan(15);
    expect(aceitos.filter((i) => i.campo === "motivo").length).toBeGreaterThan(5);
  });
  for (const item of porCaractere) {
    it(`recusa ${item.id} no texto e na referência`, () => {
      // A quebra de linha só é proibida em campo de uma linha: no texto ela é aceita (a referência a recusa).
      if (item.categoria !== "quebra-de-linha") {
        expect(recusa(lerRetorno({ ...valido, texto: item.valor })).problema).toBe("caractere");
      }
      const r = recusa(lerRetorno({ ...valido, referencia: item.valor }));
      expect(r.problema).toBe("caractere");
      expect(r.campo).toBe("referencia");
    });
  }
  for (const item of aceitos.filter((i) => i.campo === "motivo" && i.literal !== null)) {
    it(`aceita ${item.id} no texto`, () => {
      const r = lerRetorno({ ...valido, texto: item.valor });
      expect(r.ok && r.valor.texto).toBe(item.literal);
    });
  }
  for (const item of aceitos.filter(
    (i) =>
      i.campo !== "motivo" && i.campo !== "endereco" && i.literal !== null && len(i.literal) <= 200,
  )) {
    it(`aceita ${item.id} na referência`, () => {
      const r = lerRetorno({ ...valido, referencia: item.valor });
      expect(r.ok && r.valor.referencia).toBe(item.literal);
    });
  }
  it("a expressão de classes proibidas é a mesma da Proposta (texto da fonte)", () => {
    const pega = (arq: string) =>
      /const CARACTERE_PROIBIDO =\s*(\/.*\/u);/.exec(
        readFileSync(join(process.cwd(), arq), "utf8"),
      )?.[1];
    const a = pega("src/modules/propostas-de-fonte/campos.ts");
    expect(a).toBeTruthy();
    expect(pega("src/modules/retornos/campos.ts")).toBe(a);
  });
});

describe("não ecoa o texto (T-06-03)", () => {
  it("nenhuma recusa carrega o conteúdo digitado", () => {
    const canario = "CANARIO-RETORNO-77‮";
    for (const bruto of [
      { ...valido, texto: canario },
      { ...valido, referencia: canario },
      { ...valido, tipo: canario },
      { ...valido, alvo: canario },
      { ...valido, origem: canario },
      { ...valido, [canario]: "x" },
    ]) {
      const r = lerRetorno(bruto);
      expect(r.ok).toBe(false);
      expect(vazou(r, canario)).toBe(false);
      expect(JSON.stringify(r)).not.toContain("CANARIO");
    }
    const d = lerDecisaoDeRetorno({ decisao: "acatado", motivo: canario });
    expect(d.ok).toBe(false);
    expect(JSON.stringify(d)).not.toContain("CANARIO");
  });
});

describe("lerDecisaoDeRetorno e normalizador", () => {
  it("acatado e recusado com motivo de 3 e de 1.000", () => {
    for (const decisao of ["acatado", "recusado"]) {
      for (const n of [3, 1000]) {
        const r = lerDecisaoDeRetorno({ decisao, motivo: "m".repeat(n) });
        expect(r.ok && r.valor.decisao).toBe(decisao);
      }
    }
  });
  it("recusa motivo de 2 e de 1.001, decisão fora da lista e chave a mais", () => {
    expect(recusa(lerDecisaoDeRetorno({ decisao: "acatado", motivo: "mm" })).campo).toBe("motivo");
    expect(
      recusa(lerDecisaoDeRetorno({ decisao: "acatado", motivo: "m".repeat(1001) })).problema,
    ).toBe("longo");
    expect(recusa(lerDecisaoDeRetorno({ decisao: "aprovada", motivo: "motivo" })).campo).toBe(
      "decisao",
    );
    expect(recusa(lerDecisaoDeRetorno({ decisao: "Acatado", motivo: "motivo" })).campo).toBe(
      "decisao",
    );
    expect(recusa(lerDecisaoDeRetorno({ decisao: "acatado", motivo: "motivo", x: 1 })).campo).toBe(
      "forma",
    );
    expect(recusa(lerDecisaoDeRetorno({ motivo: "motivo" })).problema).toBe("vazio");
  });
  it("o mínimo conta depois do colapso de espaços", () => {
    expect(lerDecisaoDeRetorno({ decisao: "acatado", motivo: "a    b" }).ok).toBe(true);
    expect(lerDecisaoDeRetorno({ decisao: "acatado", motivo: "a        " }).ok).toBe(false);
  });
  it("normalizarTexto exportado devolve o mesmo comprimento que a validação usa", () => {
    const bruto = "um   motivo\r\n\r\n\r\n\r\nlongo  ";
    const n = normalizarTexto(bruto);
    expect(n.ok).toBe(true);
    const r = lerDecisaoDeRetorno({ decisao: "recusado", motivo: bruto });
    expect(r.ok && r.valor.motivo).toBe(n.ok && n.texto);
    expect(normalizarTexto("a‮b").ok).toBe(false);
    expect(normalizarTexto("   ").ok).toBe(false);
  });
});
