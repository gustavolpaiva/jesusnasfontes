import { describe, expect, it } from "vitest";
import { rotuloDeFala } from "@/modules/mapa/falas";
import { agruparPorLema, type LemaCandidato } from "@/modules/mapa/grupos-por-lema";
import { RESULTADO } from "@/modules/mapa/textos";

// Agrupamento puro por lema grego e estado de fala (plano 03-32; MAPA-02, MAPA-03, D-10, D-11, D-12).
// O cenário é o "amor" do plano: o português traz "amas" e "amor", o dicionário tem três lemas
// candidatos, Jo 21:15-17 contém DOIS deles (cai nos dois grupos e diz isso), um versículo não contém
// nenhum candidato ("Outros versículos") e um dos 11 ausentes do grego crítico vai a "outros" com a
// nota. Nunca erro, nunca grego na saída: o teste varre o JSON por U+0370–U+03FF e U+1F00–U+1FFF.
// Os lemas gregos entram por codepoint (entrada interna, nunca saída).

const AGAPAO = "ἀγαπάω";
const PHILEO = "φιλέω";
const AGAPETOS = "ἀγαπητός";
const LOGOS = "λόγος"; // lema do versículo que NÃO é candidato

const CANDIDATOS: readonly LemaCandidato[] = [
  { lema: AGAPAO, transliteracao: "agape", glosaPt: "amar" },
  { lema: PHILEO, transliteracao: "phileo", glosaPt: "amar como amigo" },
  { lema: AGAPETOS, transliteracao: "agapetos", glosaPt: "amado" },
];

// Jo 21:15-17 (os dois lemas); Jo 3:16 (só o terceiro candidato); Jo 3:17 (nenhum candidato);
// Jo 3:18 (sem linha de lema); Mt 17:21 (ausente do grego crítico, um dos 11).
const J1 = 43021015;
const J2 = 43021016;
const J3 = 43021017;
const V4 = 43003016;
const V5 = 43003017;
const V7 = 43003018;
const V6 = 40017021;

const cenario = () => ({
  // Fora de ordem de propósito: a saída é determinística (ordem canônica) para qualquer entrada.
  versiculos: [V6, J3, V5, J1, V4, J2, V7],
  lemasPorVersiculo: new Map<number, readonly string[]>([
    [J1, [AGAPAO, PHILEO]],
    [J2, [PHILEO, AGAPAO]], // ordem trocada: não pode mudar a saída
    [J3, [AGAPAO, PHILEO]],
    [V4, [AGAPETOS]],
    [V5, [LOGOS]],
    // V7 sem linha; V6 ausente do grego crítico
  ]),
  candidatos: CANDIDATOS,
  ausentes: new Set([V6]),
});

const GREGO = /[\u0370-\u03FF\u1F00-\u1FFF]/u;

describe("agruparPorLema (o cenário amor, D-12)", () => {
  it("Jo 21:15-17 cai nos DOIS grupos e diz isso; ordem por contagem e transliteração", () => {
    const r = agruparPorLema(cenario());
    expect(r.semDistincao).toBe(false);
    // agape e phileo têm os mesmos 3 versículos (Jo 21:15-17): o empate decide pela transliteração.
    expect(r.grupos.map((g) => g.transliteracao)).toEqual(["agape", "phileo", "agapetos"]);
    const [agape, phileo, agapetos] = r.grupos;
    expect(agape).toMatchObject({ glosaPt: "amar", origem: "associacao-de-palavra" });
    expect(phileo).toMatchObject({ glosaPt: "amar como amigo", origem: "associacao-de-palavra" });
    expect(agapetos).toMatchObject({ glosaPt: "amado", origem: "associacao-de-palavra" });
    // Ordem canônica dentro do grupo e "tambemEm" com o OUTRO lema (a transliteração, nunca o grego).
    expect(agape?.versiculos).toEqual([
      { chave: J1, tambemEm: ["phileo"] },
      { chave: J2, tambemEm: ["phileo"] },
      { chave: J3, tambemEm: ["phileo"] },
    ]);
    expect(phileo?.versiculos).toEqual([
      { chave: J1, tambemEm: ["agape"] },
      { chave: J2, tambemEm: ["agape"] },
      { chave: J3, tambemEm: ["agape"] },
    ]);
    expect(agapetos?.versiculos).toEqual([{ chave: V4, tambemEm: [] }]);
  });

  it("empate de contagem decide pela transliteração", () => {
    const r = agruparPorLema({
      versiculos: [J1],
      lemasPorVersiculo: new Map([[J1, [PHILEO, AGAPAO]]]),
      candidatos: CANDIDATOS,
      ausentes: new Set(),
    });
    // 1 versículo em cada: "agape" < "phileo" (comparação de texto, determinística).
    expect(r.grupos.map((g) => g.transliteracao)).toEqual(["agape", "phileo"]);
  });

  it("'Outros versículos': sem candidato, sem linha de lema e o ausente com a nota — ninguém some", () => {
    const r = agruparPorLema(cenario());
    // Ordem canônica: Mt 17:21 (40...) antes de Jo 3:17 e 3:18 (43...).
    expect(r.outros).toEqual([
      { chave: V6, nota: "sem-grego-critico" },
      { chave: V5 },
      { chave: V7 },
    ]);
    // Nenhum versículo some: os 7 da entrada estão nos grupos ou em "outros".
    const nosGrupos = new Map<number, number>();
    for (const g of r.grupos) {
      for (const v of g.versiculos) nosGrupos.set(v.chave, (nosGrupos.get(v.chave) ?? 0) + 1);
    }
    expect(nosGrupos.get(J1)).toBe(2); // em dois grupos
    expect(nosGrupos.get(V4)).toBe(1);
    const emOutros = r.outros.map((o) => o.chave);
    for (const chave of cenario().versiculos) {
      expect((nosGrupos.get(chave) ?? 0) > 0 || emOutros.includes(chave), String(chave)).toBe(true);
    }
  });

  it("palavra fora do dicionário: semDistincao, sem grupos e sem outros (a tela usa a lista única)", () => {
    const r = agruparPorLema({
      versiculos: [J1, V4],
      lemasPorVersiculo: new Map([[J1, [AGAPAO]]]),
      candidatos: [],
      ausentes: new Set([V4]),
    });
    expect(r).toEqual({ semDistincao: true, grupos: [], outros: [] });
  });

  it("cada grupo traz um id opaco e estável; dois lemas com a mesma transliteração têm ids diferentes (Codex, 03-39)", () => {
    const base = cenario();
    const r1 = agruparPorLema(base);
    const r2 = agruparPorLema({ ...base, versiculos: [...base.versiculos].reverse() });
    expect(r1.grupos.map((g) => g.id).sort()).toEqual(r2.grupos.map((g) => g.id).sort());
    // Posição na ordem de código dos lemas: nada que se compare a um dicionário (um hash seria recuperável).
    for (const g of r1.grupos) expect(g.id).toMatch(/^l\d+$/);
    // Homógrafo: o segundo lema perde o acento e coincide com a transliteração do primeiro.
    const homografo = agruparPorLema({
      versiculos: [J1, J2],
      lemasPorVersiculo: new Map([
        [J1, [AGAPAO]],
        [J2, [PHILEO]],
      ]),
      candidatos: [
        { lema: AGAPAO, transliteracao: "tis", glosaPt: "alguém" },
        { lema: PHILEO, transliteracao: "tis", glosaPt: "um certo" },
      ],
      ausentes: new Set(),
    });
    expect(homografo.grupos).toHaveLength(2);
    expect(new Set(homografo.grupos.map((g) => g.id)).size).toBe(2);
    expect(GREGO.test(JSON.stringify(homografo))).toBe(false);
  });

  it("a saída não contém NENHUM caractere grego (D-11): só transliteração, glosa e chaves", () => {
    // Controle positivo do instrumento: a entrada grega casa a varredura.
    expect(GREGO.test(AGAPAO)).toBe(true);
    expect(GREGO.test(PHILEO)).toBe(true);
    const r = agruparPorLema(cenario());
    expect(GREGO.test(JSON.stringify(r))).toBe(false);
  });
});

describe("rotuloDeFala (D-10): o rótulo vem de textos.ts, uma ocorrência só", () => {
  it("jesus e parcial têm chip com a palavra '(aproximada)'; 'nao' não tem chip", () => {
    expect(rotuloDeFala("jesus")).toBe(RESULTADO.chipFalaDeJesus);
    expect(rotuloDeFala("jesus")).toBe("Fala de Jesus (aproximada)");
    expect(rotuloDeFala("parcial")).toBe(RESULTADO.chipFalaParcial);
    expect(rotuloDeFala("parcial")).toBe("Fala parcial (aproximada)");
    expect(rotuloDeFala("nao")).toBeNull();
  });
});
