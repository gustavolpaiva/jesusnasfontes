// Teste da consolidação por concordância de dois modelos (plano 03-21, MAPA-05, D-14/D-15):
// `concordam` só quando dois modelos DIFERENTES propuseram o Tema na mesma seção (o que só um
// propôs é `discordam` e vai para a fila do Admin sem aparecer ao Estudante); seção sem saída de um
// dos lados é listada e fica sem Tema; saída determinística (bytes iguais); o modo endurecido
// (topN, uso do plano 23) só mantém como `concordam` o Tema nas primeiras posições de AMBOS. O campo
// de estado é só `concordam` ou `discordam`: nenhum rótulo de verificação humana no arquivo.

import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { parse as lerYaml } from "yaml";
import { ErroContrato } from "@/modules/acervo/schemas";
import { consolidar, familiaDoModelo, serializar } from "../../../scripts/mapa/temas-consolidar";
import type { Vocabulario } from "../../../scripts/mapa/temas-esquema";
import { lerSaidasDaPasta, type SaidaDeModelo } from "../../../scripts/mapa/temas-lote";

const RAIZ = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const BOAS = path.join(RAIZ, "tests", "fixtures", "mapa", "temas", "boas");
const VOCABULARIO = lerYaml(
  readFileSync(path.join(RAIZ, "tests", "fixtures", "mapa", "temas", "vocabulario.yaml"), "utf8"),
) as Vocabulario;

/** Saída sintética: as posições são os índices dos ids dados. */
const saida = (modelo: string, secao: string, ids: string[]): SaidaDeModelo => ({
  secao_id: secao,
  modelo,
  temas: ids.map((id) => ({ id, justificativa: `justificativa de ${id}` })),
});

const A: SaidaDeModelo[] = [
  saida("glm", "rob-001", ["oracao", "fe"]),
  saida("glm", "rob-002", ["curas"]),
];
const B: SaidaDeModelo[] = [
  saida("kimi", "rob-001", ["fe", "ensino-de-jesus", "oracao"]),
  saida("kimi", "rob-002", ["curas", "fe"]),
];
const OPCOES = { vocabularioSha256: "abc123" };

describe("consolidar: concordância e discordância (modo completo)", () => {
  it("concordam quando os dois modelos propuseram, com as duas posições", () => {
    const c = consolidar(A, B, OPCOES);
    const fe = c.itens.find((i) => i.secao === "rob-001" && i.tema === "fe");
    expect(fe).toEqual({
      secao: "rob-001",
      tema: "fe",
      estado: "concordam",
      posicoes: { glm: 1, kimi: 0 },
    });
    const oracao = c.itens.find((i) => i.secao === "rob-001" && i.tema === "oracao");
    expect(oracao?.estado).toBe("concordam");
    expect(oracao).toMatchObject({ posicoes: { glm: 0, kimi: 2 } });
  });

  it("discordam quando só um propôs, guardando quem propôs", () => {
    const c = consolidar(A, B, OPCOES);
    const ensino = c.itens.find((i) => i.secao === "rob-001" && i.tema === "ensino-de-jesus");
    expect(ensino).toEqual({
      secao: "rob-001",
      tema: "ensino-de-jesus",
      estado: "discordam",
      proposto_por: ["kimi"],
    });
    const fe002 = c.itens.find((i) => i.secao === "rob-002" && i.tema === "fe");
    expect(fe002).toEqual({
      secao: "rob-002",
      tema: "fe",
      estado: "discordam",
      proposto_por: ["kimi"],
    });
  });

  it("itens ordenados por seção e Tema; totais e modelos", () => {
    const c = consolidar(A, B, OPCOES);
    expect(c.itens).toEqual([
      { secao: "rob-001", tema: "ensino-de-jesus", estado: "discordam", proposto_por: ["kimi"] },
      { secao: "rob-001", tema: "fe", estado: "concordam", posicoes: { glm: 1, kimi: 0 } },
      { secao: "rob-001", tema: "oracao", estado: "concordam", posicoes: { glm: 0, kimi: 2 } },
      { secao: "rob-002", tema: "curas", estado: "concordam", posicoes: { glm: 0, kimi: 0 } },
      { secao: "rob-002", tema: "fe", estado: "discordam", proposto_por: ["kimi"] },
    ]);
    expect(c.totais).toEqual({
      secoes: 2,
      itens: 5,
      concordam: 3,
      discordam: 2,
      secoes_sem_saida: 0,
    });
    expect(c.modelos).toEqual(["glm", "kimi"]);
    expect(c.modo).toBe("completo");
    expect(c.vocabulario_sha256).toBe("abc123");
  });
});

describe("consolidar: o que recusa", () => {
  it("modelos iguais (rejeita)", () => {
    expect(() => consolidar(A, [saida("glm", "rob-001", ["fe"])], OPCOES)).toThrow(ErroContrato);
    expect(() => consolidar(A, [saida("glm", "rob-001", ["fe"])], OPCOES)).toThrow(/mesmo modelo/);
  });

  it("dois nomes da MESMA família não são lados independentes (rejeita): claude-sonnet e claude-opus", () => {
    const so = [saida("claude-sonnet", "rob-001", ["fe"])];
    const op = [saida("claude-opus", "rob-001", ["fe"])];
    expect(() => consolidar(so, op, OPCOES)).toThrow(/mesma família/);
    expect(() =>
      consolidar([saida("gpt-5", "rob-001", ["fe"])], [saida("codex", "rob-001", ["fe"])], OPCOES),
    ).toThrow(/mesma família/);
  });

  it("modelo fora da tabela de famílias é recusa, não palpite", () => {
    expect(() => consolidar([saida("xyz-1", "rob-001", ["fe"])], B, OPCOES)).toThrow(
      /sem família conhecida/,
    );
  });

  it("controle positivo: glm e kimi, os dois modelos reais da fase, são famílias diferentes", () => {
    expect(familiaDoModelo("glm-5.3")).toBe("zhipu");
    expect(familiaDoModelo("kimi-k3")).toBe("moonshot");
    expect(familiaDoModelo("glm-5.3")).not.toBe(familiaDoModelo("kimi-k3"));
  });

  it("modelos misturados dentro de um mesmo lado (rejeita)", () => {
    const misto = [saida("glm", "rob-001", ["fe"]), saida("claude", "rob-002", ["curas"])];
    expect(() => consolidar(misto, B, OPCOES)).toThrow(/modelos diferentes/);
    expect(() => consolidar(A, misto, OPCOES)).toThrow(/modelos diferentes/);
  });

  it("lado sem saída alguma (rejeita)", () => {
    expect(() => consolidar([], B, OPCOES)).toThrow(ErroContrato);
  });

  it("seção repetida no mesmo lado (rejeita)", () => {
    const repetida = [saida("glm", "rob-001", ["fe"]), saida("glm", "rob-001", ["curas"])];
    expect(() => consolidar(repetida, B, OPCOES)).toThrow(/rob-001/);
  });

  it("endurecido com topN menor que 1 (rejeita)", () => {
    expect(() => consolidar(A, B, { ...OPCOES, endurecido: { topN: 0 } })).toThrow(ErroContrato);
  });
});

describe("consolidar: seção faltante", () => {
  it("seção sem saída de um dos dois é listada e fica sem Tema", () => {
    const so001 = [saida("kimi", "rob-001", ["fe"])];
    const c = consolidar(A, so001, OPCOES);
    expect(c.secoes_sem_saida).toEqual([{ secao: "rob-002", modelo: "kimi" }]);
    // rob-002 tem curas proposto por glm, mas a seção fica SEM Tema (falta o outro modelo);
    // rob-001 está coberta pelos dois: fe concordam e oracao (só de glm) discordam
    expect(c.itens.filter((i) => i.secao === "rob-002")).toEqual([]);
    expect(c.itens).toEqual([
      { secao: "rob-001", tema: "fe", estado: "concordam", posicoes: { glm: 1, kimi: 0 } },
      { secao: "rob-001", tema: "oracao", estado: "discordam", proposto_por: ["glm"] },
    ]);
    expect(c.totais).toEqual({
      secoes: 1,
      itens: 2,
      concordam: 1,
      discordam: 1,
      secoes_sem_saida: 1,
    });
  });

  it("o lado que falta é o certo, também quando falta do primeiro", () => {
    const so001 = [saida("kimi", "rob-001", ["fe"])];
    const c = consolidar(so001, A, OPCOES);
    expect(c.secoes_sem_saida).toEqual([{ secao: "rob-002", modelo: "kimi" }]);
  });
});

describe("consolidar: modo endurecido (topN)", () => {
  const A3 = [saida("glm", "rob-001", ["oracao", "fe", "curas"])];
  const B3 = [saida("kimi", "rob-001", ["fe", "curas", "oracao"])];

  it("só mantém como concordam o Tema nas primeiras posições de AMBOS", () => {
    const completo = consolidar(A3, B3, OPCOES);
    expect(completo.totais.concordam).toBe(3);
    const endurecido = consolidar(A3, B3, { ...OPCOES, endurecido: { topN: 2 } });
    expect(endurecido.modo).toBe("endurecido");
    expect(endurecido.top_n).toBe(2);
    expect(endurecido.itens).toEqual([
      // curas: pos 2 no lado A (>= 2) e pos 1 no B — rebaixado
      { secao: "rob-001", tema: "curas", estado: "discordam", proposto_por: ["glm", "kimi"] },
      // fe: pos 1 e 0 — concordam
      { secao: "rob-001", tema: "fe", estado: "concordam", posicoes: { glm: 1, kimi: 0 } },
      // oracao: pos 0 e 2 (>= 2) — rebaixado
      { secao: "rob-001", tema: "oracao", estado: "discordam", proposto_por: ["glm", "kimi"] },
    ]);
    expect(endurecido.totais).toEqual({
      secoes: 1,
      itens: 3,
      concordam: 1,
      discordam: 2,
      secoes_sem_saida: 0,
    });
  });

  it("Tema que só um propôs continua discordam, sem virar concordam", () => {
    const a = [saida("glm", "rob-001", ["fe", "curas", "oracao"])];
    const b = [saida("kimi", "rob-001", ["fe", "curas", "oracao", "parabolas"])];
    const endurecido = consolidar(a, b, { ...OPCOES, endurecido: { topN: 3 } });
    const parabolas = endurecido.itens.find((i) => i.tema === "parabolas");
    expect(parabolas).toEqual({
      secao: "rob-001",
      tema: "parabolas",
      estado: "discordam",
      proposto_por: ["kimi"],
    });
  });
});

describe("consolidar e serializar: determinismo e forma do arquivo", () => {
  it("bytes iguais em duas execuções, na ordem trocada das pastas e com a entrada embaralhada", () => {
    const s1 = serializar(consolidar(A, B, OPCOES));
    expect(serializar(consolidar([...A], [...B], OPCOES))).toBe(s1);
    expect(serializar(consolidar(B, A, OPCOES))).toBe(s1);
    expect(
      serializar(
        consolidar([A[1], A[0]] as SaidaDeModelo[], [B[1], B[0]] as SaidaDeModelo[], OPCOES),
      ),
    ).toBe(s1);
    expect(s1).toContain('"estado": "concordam"');
    expect(s1).toContain('"vocabulario_sha256": "abc123"');
  });

  it("o campo de estado é só concordam ou discordam; nenhum rótulo de verificação humana", () => {
    const c = consolidar(A, B, OPCOES);
    for (const item of c.itens) expect(["concordam", "discordam"]).toContain(item.estado);
    const json = serializar(c);
    expect(json.endsWith("\n")).toBe(true);
    expect(json).not.toMatch(/revisad|verificad/);
  });
});

describe("consolida saídas lidas da pasta (o formato real do lote)", () => {
  it("boas/ do modelo-a contra um segundo modelo: concordam só onde os dois propuseram", () => {
    const { validas } = lerSaidasDaPasta(BOAS, VOCABULARIO);
    expect(validas.map((s) => s.modelo)).toEqual(["modelo-a", "modelo-a", "modelo-a"]);
    const kimi: SaidaDeModelo[] = [
      saida("kimi", "rob-001", ["oracao"]),
      saida("kimi", "rob-002", ["reino-de-deus", "fe"]),
      saida("kimi", "rob-003", ["curas", "fe", "reino-de-deus"]),
    ];
    // O fixture usa o rótulo neutro `modelo-a`; a consolidação exige família conhecida, então o lado vira `glm` (outra família que `kimi`).
    const glm = validas.map((s) => ({ ...s, modelo: "glm" }));
    const c = consolidar(glm, kimi, { vocabularioSha256: "deadbeef" });
    expect(c.totais).toEqual({
      secoes: 3,
      itens: 10,
      concordam: 6,
      discordam: 4,
      secoes_sem_saida: 0,
    });
    // rob-003, na ordem por Tema: curas e fe concordam; oracao, parabolas e perdao discordam
    // (proposto só por glm); reino-de-deus concorda com as posições 5 e 2
    const rob003 = c.itens.filter((i) => i.secao === "rob-003");
    expect(rob003.map((i) => `${i.tema}:${i.estado}`)).toEqual([
      "curas:concordam",
      "fe:concordam",
      "oracao:discordam",
      "parabolas:discordam",
      "perdao:discordam",
      "reino-de-deus:concordam",
    ]);
    expect(rob003.find((i) => i.tema === "reino-de-deus")).toMatchObject({
      estado: "concordam",
      posicoes: { glm: 5, kimi: 2 },
    });
    expect(rob003.find((i) => i.tema === "oracao")).toMatchObject({
      estado: "discordam",
      proposto_por: ["glm"],
    });
  });
});
