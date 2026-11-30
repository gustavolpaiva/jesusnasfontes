import { describe, expect, it } from "vitest";
import {
  conferirAusentes,
  ESTADOS_DE_FALA,
  type EstadoDeFala,
  falaDoVersiculoExibido,
} from "../../../scripts/mapa/regras-de-referencia";

// As duas regras de borda da carga de referência do Mapa (plano 03-17), puras e sem banco: a fala do versículo exibido
// quando outro versículo mora dentro dele (Mc 5:19 dentro de Mc 5:18, D-10, Pitfall 6) e a lista fechada dos versículos
// dos evangelhos que o grego crítico não traz (D-11, Pitfall 5).

describe("falaDoVersiculoExibido (Mc 5:18 e 5:19)", () => {
  // As nove combinações: iguais mantêm o estado; qualquer outra vira `parcial`.
  const NOVE: ReadonlyArray<[EstadoDeFala, EstadoDeFala, EstadoDeFala]> = [
    ["jesus", "jesus", "jesus"],
    ["jesus", "parcial", "parcial"],
    ["jesus", "nao", "parcial"],
    ["parcial", "jesus", "parcial"],
    ["parcial", "parcial", "parcial"],
    ["parcial", "nao", "parcial"],
    ["nao", "jesus", "parcial"],
    ["nao", "parcial", "parcial"],
    ["nao", "nao", "nao"],
  ];

  it.each(NOVE)("%s com %s dá %s", (chave, mesclado, esperado) => {
    expect(falaDoVersiculoExibido(chave, mesclado)).toBe(esperado);
  });

  it("cobre todas as combinações dos três estados (a tabela acima é completa)", () => {
    const vistas = new Set(NOVE.map(([a, b]) => `${a}|${b}`));
    for (const a of ESTADOS_DE_FALA)
      for (const b of ESTADOS_DE_FALA) expect(vistas.has(`${a}|${b}`)).toBe(true);
    expect(vistas.size).toBe(9);
  });

  it("sem versículo mesclado devolve o próprio estado", () => {
    for (const estado of ESTADOS_DE_FALA) {
      expect(falaDoVersiculoExibido(estado)).toBe(estado);
      expect(falaDoVersiculoExibido(estado, undefined)).toBe(estado);
    }
  });

  it("estado fora dos três reprova alto, nunca vira `parcial` em silêncio", () => {
    expect(() => falaDoVersiculoExibido("talvez" as EstadoDeFala, "nao")).toThrow(/estado de fala/);
    expect(() => falaDoVersiculoExibido("nao", "talvez" as EstadoDeFala)).toThrow(/estado de fala/);
  });
});

describe("conferirAusentes (lista fechada dos ausentes do grego crítico)", () => {
  const evangelhos = [40001001, 40001002, 40017021, 41005018, 43005004];
  const esperados = [40017021, 43005004];
  const comGrego = [40001001, 40001002, 41005018];

  it("o conjunto sem grego igual à lista esperada passa, e devolve os ausentes ordenados", () => {
    expect(conferirAusentes({ versiculosDosEvangelhos: evangelhos, comGrego, esperados })).toEqual({
      ok: true,
      ausentes: [40017021, 43005004],
      inesperados: [],
      esperadosComGrego: [],
      esperadosForaDoTexto: [],
      comGregoForaDoTexto: [],
    });
  });

  it("ramo 1: versículo sem grego FORA da lista reprova e vem listado", () => {
    const r = conferirAusentes({
      versiculosDosEvangelhos: evangelhos,
      comGrego: [40001001, 41005018],
      esperados,
    });
    expect(r.ok).toBe(false);
    expect(r.inesperados).toEqual([40001002]);
    expect(r.esperadosComGrego).toEqual([]);
  });

  it("ramo 2: versículo da lista que na verdade TEM grego reprova e vem listado", () => {
    const r = conferirAusentes({
      versiculosDosEvangelhos: evangelhos,
      comGrego: [...comGrego, 43005004],
      esperados,
    });
    expect(r.ok).toBe(false);
    expect(r.esperadosComGrego).toEqual([43005004]);
    expect(r.inesperados).toEqual([]);
  });

  it("versículo da lista que nem consta do texto reprova (não haveria onde gravar o ausente)", () => {
    const r = conferirAusentes({
      versiculosDosEvangelhos: evangelhos,
      comGrego,
      esperados: [...esperados, 42017036],
    });
    expect(r.ok).toBe(false);
    expect(r.esperadosForaDoTexto).toEqual([42017036]);
  });

  it("grego de versículo que o texto não tem reprova (o par não teria a quem ligar)", () => {
    const r = conferirAusentes({
      versiculosDosEvangelhos: evangelhos,
      comGrego: [...comGrego, 42099001],
      esperados,
    });
    expect(r.ok).toBe(false);
    expect(r.comGregoForaDoTexto).toEqual([42099001]);
  });

  it("os dois ramos juntos aparecem na mesma resposta, sem esconder um pelo outro", () => {
    const r = conferirAusentes({
      versiculosDosEvangelhos: evangelhos,
      comGrego: [40001001, 41005018, 43005004],
      esperados,
    });
    expect(r.inesperados).toEqual([40001002]);
    expect(r.esperadosComGrego).toEqual([43005004]);
    expect(r.ok).toBe(false);
  });

  it("controle positivo: com a lista esperada vazia, qualquer versículo sem grego reprova", () => {
    const r = conferirAusentes({
      versiculosDosEvangelhos: evangelhos,
      comGrego,
      esperados: [],
    });
    expect(r.ok).toBe(false);
    expect(r.inesperados).toEqual([40017021, 43005004]);
  });

  it("repetição nas entradas não muda o resultado", () => {
    const r = conferirAusentes({
      versiculosDosEvangelhos: [...evangelhos, ...evangelhos],
      comGrego: [...comGrego, ...comGrego],
      esperados: [...esperados, ...esperados],
    });
    expect(r.ok).toBe(true);
    expect(r.ausentes).toEqual([40017021, 43005004]);
  });
});
