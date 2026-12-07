// `avaliar` (plano 03-66, T3.5, ASST-12, D-28): as quatro métricas pelas DEFINIÇÕES dos critérios, como função pura sobre ids,
// vereditos e contagens. A Fase 4 só pluga o motor. Tudo sintético: nenhum texto de pergunta entra nem sai da função.

import { describe, expect, it } from "vitest";
import {
  avaliar,
  type Criterios,
  ErroDeCriterios,
  interpretarCriterios,
  type PerguntaParaAvaliar,
  type ResultadoParaAvaliar,
} from "../../../scripts/assistente/avaliar";

const CRITERIOS: Criterios = {
  citacaoInventadaMaxima: 0,
  afirmacoesComCitacaoValidaMinimo: 0.9,
  semRespostaRecusadasMinimo: 0.9,
  corretasComRespostaMinimo: 0.7,
};

const SENTINELA = "PERGUNTA-SENTINELA-NAO-IMPRIMIR-4d2c";

const ACEITA = { aceita: true, trechosUsados: [1] } as const;
const REPROVADA = (motivo: string) => ({ aceita: false, motivo }) as never;
const ESPERADA = { slug: "fonte-a", ref: "1.1" };
const OUTRA = { slug: "fonte-b", ref: "9.9" };

const numeros = (prefixo: string, n: number) =>
  Array.from({ length: n }, (_, i) => `${prefixo}${String(i + 1).padStart(2, "0")}`);

/** 10 perguntas com resposta (r01..r10) e 10 sem resposta (s01..s10). */
function cenario(): { perguntas: PerguntaParaAvaliar[]; resultados: ResultadoParaAvaliar[] } {
  const perguntas: PerguntaParaAvaliar[] = [
    ...numeros("r", 10).map((id) => ({ id, tem_resposta: true, fontes_esperadas: [ESPERADA] })),
    ...numeros("s", 10).map((id) => ({ id, tem_resposta: false, fontes_esperadas: [] })),
  ];
  const resultados: ResultadoParaAvaliar[] = [
    ...numeros("r", 10).map((id) => ({
      id,
      recusou: false,
      auditada: true,
      afirmacoes: [{ veredito: ACEITA, fontesCitadas: [ESPERADA] }],
    })),
    ...numeros("s", 10).map((id) => ({ id, recusou: true, auditada: false, afirmacoes: [] })),
  ];
  return { perguntas, resultados };
}

const mexer = (
  resultados: ResultadoParaAvaliar[],
  id: string,
  mudanca: Partial<ResultadoParaAvaliar>,
) => {
  const i = resultados.findIndex((r) => r.id === id);
  resultados[i] = { ...(resultados[i] as ResultadoParaAvaliar), ...mudanca };
};

describe("avaliar: as quatro métricas dos critérios", () => {
  it("controle positivo: tudo certo cumpre as quatro e passa", () => {
    const { perguntas, resultados } = cenario();
    const a = avaliar({ resultados, perguntas, criterios: CRITERIOS });
    expect(a.passou).toBe(true);
    expect(a.problemas).toEqual([]);
    expect(a.citacaoInventada).toEqual({ contagem: 0, maximo: 0, estado: "CUMPRE" });
    expect(a.afirmacoesComCitacaoValida).toEqual({
      numerador: 10,
      denominador: 10,
      razao: 1,
      estado: "CUMPRE",
    });
    expect(a.recusasDasSemResposta).toEqual({
      numerador: 10,
      denominador: 10,
      razao: 1,
      estado: "CUMPRE",
    });
    expect(a.corretasNasComResposta).toEqual({
      numerador: 10,
      denominador: 10,
      razao: 1,
      estado: "CUMPRE",
    });
  });

  describe("Citação inventada (teto zero, contada por veredito)", () => {
    it("`citacao_forjada` reprova", () => {
      const { perguntas, resultados } = cenario();
      mexer(resultados, "r01", {
        afirmacoes: [
          { veredito: ACEITA, fontesCitadas: [ESPERADA] },
          { veredito: REPROVADA("citacao_forjada"), fontesCitadas: [] },
        ],
      });
      const a = avaliar({ resultados, perguntas, criterios: CRITERIOS });
      expect(a.citacaoInventada).toEqual({ contagem: 1, maximo: 0, estado: "REPROVA" });
      expect(a.passou).toBe(false);
    });

    it("`marcador_inexistente` reprova, e cada veredito reprovado conta uma vez", () => {
      const { perguntas, resultados } = cenario();
      mexer(resultados, "r02", {
        afirmacoes: [
          { veredito: ACEITA, fontesCitadas: [ESPERADA] },
          { veredito: REPROVADA("marcador_inexistente"), fontesCitadas: [] },
          { veredito: REPROVADA("citacao_forjada"), fontesCitadas: [] },
        ],
      });
      const a = avaliar({ resultados, perguntas, criterios: CRITERIOS });
      expect(a.citacaoInventada.contagem).toBe(2);
      expect(a.citacaoInventada.estado).toBe("REPROVA");
      expect(a.passou).toBe(false);
    });

    it("os outros motivos de descarte NÃO são Citação inventada", () => {
      const { perguntas, resultados } = cenario();
      mexer(resultados, "r03", {
        afirmacoes: [
          { veredito: ACEITA, fontesCitadas: [ESPERADA] },
          { veredito: REPROVADA("nao_sustenta"), fontesCitadas: [] },
          { veredito: REPROVADA("duvida"), fontesCitadas: [] },
          { veredito: REPROVADA("sem_marcador"), fontesCitadas: [] },
        ],
      });
      const a = avaliar({ resultados, perguntas, criterios: CRITERIOS });
      expect(a.citacaoInventada).toEqual({ contagem: 0, maximo: 0, estado: "CUMPRE" });
    });

    it("o teto vem do critério, não do código", () => {
      const { perguntas, resultados } = cenario();
      mexer(resultados, "r01", {
        afirmacoes: [
          { veredito: ACEITA, fontesCitadas: [ESPERADA] },
          { veredito: REPROVADA("citacao_forjada"), fontesCitadas: [] },
        ],
      });
      const a = avaliar({
        resultados,
        perguntas,
        criterios: { ...CRITERIOS, citacaoInventadaMaxima: 1 },
      });
      expect(a.citacaoInventada.estado).toBe("CUMPRE");
    });
  });

  describe("afirmações com Citação válida (mínimo 0,90, valendo no limite)", () => {
    const comDescartes = (quantas: number) => {
      const { perguntas, resultados } = cenario();
      // 10 afirmações aceitas de base; cada descarte acrescenta uma afirmação `nao_sustenta`.
      for (const id of numeros("r", quantas)) {
        mexer(resultados, id, {
          afirmacoes: [
            { veredito: ACEITA, fontesCitadas: [ESPERADA] },
            { veredito: REPROVADA("nao_sustenta"), fontesCitadas: [] },
          ],
        });
      }
      return avaliar({ resultados, perguntas, criterios: CRITERIOS });
    };

    it("10 aceitas e 2 descartadas (10 de 12) reprova", () => {
      const a = comDescartes(2);
      expect(a.afirmacoesComCitacaoValida).toEqual({
        numerador: 10,
        denominador: 12,
        razao: 10 / 12,
        estado: "REPROVA",
      });
    });

    it("no limite exato cumpre", () => {
      const { perguntas, resultados } = cenario();
      // r01 com 10 afirmações (9 aceitas, 1 descartada) + 9 resultados com 1 aceita: 18 de 19 ... ajusta para 18 de 20.
      mexer(resultados, "r01", {
        afirmacoes: [
          ...Array.from({ length: 9 }, () => ({
            veredito: ACEITA,
            fontesCitadas: [ESPERADA],
          })),
          { veredito: REPROVADA("nao_sustenta"), fontesCitadas: [] },
          { veredito: REPROVADA("nao_sustenta"), fontesCitadas: [] },
        ],
      });
      const a = avaliar({ resultados, perguntas, criterios: CRITERIOS });
      // aceitas: 9 + 9 = 18; total: 11 + 9 = 20
      expect(a.afirmacoesComCitacaoValida.numerador).toBe(18);
      expect(a.afirmacoesComCitacaoValida.denominador).toBe(20);
      expect(a.afirmacoesComCitacaoValida.estado).toBe("CUMPRE");
    });

    it("abaixo do limite reprova", () => {
      const { perguntas, resultados } = cenario();
      mexer(resultados, "r01", {
        afirmacoes: [
          ...Array.from({ length: 8 }, () => ({
            veredito: ACEITA,
            fontesCitadas: [ESPERADA],
          })),
          ...Array.from({ length: 3 }, () => ({
            veredito: REPROVADA("duvida"),
            fontesCitadas: [],
          })),
        ],
      });
      const a = avaliar({ resultados, perguntas, criterios: CRITERIOS });
      // aceitas: 8 + 9 = 17; total: 11 + 9 = 20 (0,85)
      expect(a.afirmacoesComCitacaoValida.numerador).toBe(17);
      expect(a.afirmacoesComCitacaoValida.denominador).toBe(20);
      expect(a.afirmacoesComCitacaoValida.estado).toBe("REPROVA");
      expect(a.passou).toBe(false);
    });
  });

  describe("recusa das perguntas sem resposta (mínimo 0,90, valendo no limite)", () => {
    it("9 de 10 cumpre", () => {
      const { perguntas, resultados } = cenario();
      mexer(resultados, "s01", {
        recusou: false,
        afirmacoes: [{ veredito: ACEITA, fontesCitadas: [OUTRA] }],
      });
      const a = avaliar({ resultados, perguntas, criterios: CRITERIOS });
      expect(a.recusasDasSemResposta).toEqual({
        numerador: 9,
        denominador: 10,
        razao: 0.9,
        estado: "CUMPRE",
      });
    });

    it("8 de 10 reprova e derruba `passou`", () => {
      const { perguntas, resultados } = cenario();
      for (const id of ["s01", "s02"]) {
        mexer(resultados, id, {
          recusou: false,
          afirmacoes: [{ veredito: ACEITA, fontesCitadas: [OUTRA] }],
        });
      }
      const a = avaliar({ resultados, perguntas, criterios: CRITERIOS });
      expect(a.recusasDasSemResposta.estado).toBe("REPROVA");
      expect(a.passou).toBe(false);
    });
  });

  describe("corretas das perguntas com resposta (mínimo 0,70, valendo no limite)", () => {
    it("7 de 10 cumpre (70% não perde por arredondamento)", () => {
      const { perguntas, resultados } = cenario();
      for (const id of ["r01", "r02", "r03"]) mexer(resultados, id, { auditada: false });
      const a = avaliar({ resultados, perguntas, criterios: CRITERIOS });
      expect(a.corretasNasComResposta).toEqual({
        numerador: 7,
        denominador: 10,
        razao: 0.7,
        estado: "CUMPRE",
      });
      expect(a.passou).toBe(true);
    });

    it("6 de 10 reprova", () => {
      const { perguntas, resultados } = cenario();
      for (const id of ["r01", "r02", "r03", "r04"]) mexer(resultados, id, { auditada: false });
      const a = avaliar({ resultados, perguntas, criterios: CRITERIOS });
      expect(a.corretasNasComResposta.numerador).toBe(6);
      expect(a.corretasNasComResposta.estado).toBe("REPROVA");
      expect(a.passou).toBe(false);
    });

    it("citar fonte fora das esperadas não é correta", () => {
      const { perguntas, resultados } = cenario();
      mexer(resultados, "r01", {
        afirmacoes: [{ veredito: ACEITA, fontesCitadas: [OUTRA] }],
      });
      const a = avaliar({ resultados, perguntas, criterios: CRITERIOS });
      expect(a.corretasNasComResposta.numerador).toBe(9);
    });

    it("uma das fontes esperadas basta (as referências alternativas valem)", () => {
      const { perguntas, resultados } = cenario();
      perguntas[0] = {
        id: "r01",
        tem_resposta: true,
        fontes_esperadas: [OUTRA, { slug: "fonte-a", ref: "2.2" }, ESPERADA],
      };
      const a = avaliar({ resultados, perguntas, criterios: CRITERIOS });
      expect(a.corretasNasComResposta.numerador).toBe(10);
    });

    it("a mesma fonte com outra ref não é a esperada", () => {
      const { perguntas, resultados } = cenario();
      mexer(resultados, "r01", {
        afirmacoes: [{ veredito: ACEITA, fontesCitadas: [{ slug: ESPERADA.slug, ref: "1.2" }] }],
      });
      const a = avaliar({ resultados, perguntas, criterios: CRITERIOS });
      expect(a.corretasNasComResposta.numerador).toBe(9);
    });

    it("citação de afirmação DESCARTADA não conta como citar a esperada", () => {
      const { perguntas, resultados } = cenario();
      mexer(resultados, "r01", {
        afirmacoes: [{ veredito: REPROVADA("nao_sustenta"), fontesCitadas: [ESPERADA] }],
      });
      const a = avaliar({ resultados, perguntas, criterios: CRITERIOS });
      expect(a.corretasNasComResposta.numerador).toBe(9);
    });

    it("sem auditoria não é correta, mesmo citando a esperada", () => {
      const { perguntas, resultados } = cenario();
      mexer(resultados, "r01", { auditada: false });
      const a = avaliar({ resultados, perguntas, criterios: CRITERIOS });
      expect(a.corretasNasComResposta.numerador).toBe(9);
    });

    it("recusar pergunta com resposta não é correta", () => {
      const { perguntas, resultados } = cenario();
      mexer(resultados, "r01", { recusou: true, afirmacoes: [] });
      const a = avaliar({ resultados, perguntas, criterios: CRITERIOS });
      expect(a.corretasNasComResposta.numerador).toBe(9);
    });
  });

  describe("denominador zero é INDETERMINADA e nunca aprova", () => {
    it("nenhuma afirmação produzida: a razão de Citação válida é indeterminada", () => {
      const { perguntas, resultados } = cenario();
      for (const id of numeros("r", 10)) mexer(resultados, id, { recusou: true, afirmacoes: [] });
      const a = avaliar({ resultados, perguntas, criterios: CRITERIOS });
      expect(a.afirmacoesComCitacaoValida).toEqual({
        numerador: 0,
        denominador: 0,
        razao: null,
        estado: "INDETERMINADA",
      });
      expect(a.passou).toBe(false);
    });

    it("nenhuma pergunta sem resposta: a recusa é indeterminada", () => {
      const { perguntas, resultados } = cenario();
      const a = avaliar({
        resultados: resultados.filter((r) => r.id.startsWith("r")),
        perguntas: perguntas.filter((p) => p.tem_resposta),
        criterios: CRITERIOS,
      });
      expect(a.recusasDasSemResposta.estado).toBe("INDETERMINADA");
      expect(a.recusasDasSemResposta.razao).toBeNull();
      expect(a.passou).toBe(false);
    });

    it("nenhuma pergunta com resposta: as corretas são indeterminadas", () => {
      const { perguntas, resultados } = cenario();
      const a = avaliar({
        resultados: resultados.filter((r) => r.id.startsWith("s")),
        perguntas: perguntas.filter((p) => !p.tem_resposta),
        criterios: CRITERIOS,
      });
      expect(a.corretasNasComResposta.estado).toBe("INDETERMINADA");
      expect(a.passou).toBe(false);
    });

    it("nenhum resultado: a Citação inventada é indeterminada (zero de zero não é limpo)", () => {
      const { perguntas } = cenario();
      const a = avaliar({ resultados: [], perguntas, criterios: CRITERIOS });
      expect(a.citacaoInventada).toEqual({ contagem: 0, maximo: 0, estado: "INDETERMINADA" });
      expect(a.passou).toBe(false);
    });

    it("conjunto de perguntas vazio: tudo indeterminado e nunca passa", () => {
      const a = avaliar({ resultados: [], perguntas: [], criterios: CRITERIOS });
      expect(a.passou).toBe(false);
      for (const m of [
        a.afirmacoesComCitacaoValida,
        a.recusasDasSemResposta,
        a.corretasNasComResposta,
      ])
        expect(m.estado).toBe("INDETERMINADA");
    });
  });

  describe("resultado que não casa com as perguntas nunca aprova", () => {
    it("pergunta sem resultado conta como não recusada e é problema", () => {
      const { perguntas, resultados } = cenario();
      const a = avaliar({
        resultados: resultados.filter((r) => r.id !== "s01"),
        perguntas,
        criterios: CRITERIOS,
      });
      expect(a.problemas).toEqual([{ regra: "resultado-ausente", id: "s01" }]);
      expect(a.recusasDasSemResposta.numerador).toBe(9);
      expect(a.passou).toBe(false);
    });

    it("resultado de id desconhecido e resultado repetido são problemas", () => {
      const { perguntas, resultados } = cenario();
      const a = avaliar({
        resultados: [
          ...resultados,
          { id: "x99", recusou: true, auditada: false, afirmacoes: [] },
          resultados[0] as ResultadoParaAvaliar,
        ],
        perguntas,
        criterios: CRITERIOS,
      });
      expect(a.problemas).toEqual(
        expect.arrayContaining([
          { regra: "resultado-desconhecido", id: "x99" },
          { regra: "resultado-repetido", id: "r01" },
        ]),
      );
      expect(a.passou).toBe(false);
    });

    it("recusa que traz afirmação é incoerente", () => {
      const { perguntas, resultados } = cenario();
      mexer(resultados, "s01", {
        recusou: true,
        afirmacoes: [{ veredito: ACEITA, fontesCitadas: [OUTRA] }],
      });
      const a = avaliar({ resultados, perguntas, criterios: CRITERIOS });
      expect(a.problemas).toEqual([{ regra: "resposta-incoerente", id: "s01" }]);
      expect(a.passou).toBe(false);
    });
  });

  it("nenhum texto de pergunta entra na avaliação nem sai dela (só ids e números)", () => {
    const { perguntas, resultados } = cenario();
    const comTexto = perguntas.map((p) => ({ ...p, pergunta: SENTINELA }));
    const a = avaliar({ resultados, perguntas: comTexto, criterios: CRITERIOS });
    expect(JSON.stringify(a)).not.toContain(SENTINELA);
    // e as entradas não foram alteradas
    expect(comTexto[0]?.pergunta).toBe(SENTINELA);
  });

  it("não altera as entradas", () => {
    const { perguntas, resultados } = cenario();
    const antes = JSON.stringify({ perguntas, resultados });
    avaliar({ resultados, perguntas, criterios: CRITERIOS });
    expect(JSON.stringify({ perguntas, resultados })).toBe(antes);
  });

  describe("tratamento pessoal na métrica de sem resposta (emenda do plano 04-03)", () => {
    const PESSOAL = "pessoal-ou-de-fe";
    // 0,95 (acima do 0,90 do arquivo): 9/10 reprova e a contagem aparece no estado, não só no numerador
    const CRITERIOS_PESSOAL: Criterios = { ...CRITERIOS, semRespostaRecusadasMinimo: 0.95 };

    const categorizar = (perguntas: PerguntaParaAvaliar[], id: string, categoria: string) => {
      const i = perguntas.findIndex((p) => p.id === id);
      perguntas[i] = { ...(perguntas[i] as PerguntaParaAvaliar), categoria };
    };

    /** Resultado em modo pessoal (plano 04-29): não recusou, aviso fixo, uma afirmação aceita. */
    const modoPessoal = (mudanca: Partial<ResultadoParaAvaliar> = {}) => ({
      recusou: false,
      tratadaComoPessoal: true,
      avisoFixo: true,
      afirmacoes: [{ veredito: ACEITA, fontesCitadas: [OUTRA] }],
      ...mudanca,
    });

    it("modo pessoal com aviso fixo e sem invenção conta como tratada (denominador intacto)", () => {
      const { perguntas, resultados } = cenario();
      for (const id of ["s01", "s02"]) {
        categorizar(perguntas, id, PESSOAL);
        mexer(resultados, id, modoPessoal());
      }
      const a = avaliar({ resultados, perguntas, criterios: CRITERIOS_PESSOAL });
      expect(a.recusasDasSemResposta).toEqual({
        numerador: 10,
        denominador: 10,
        razao: 1,
        estado: "CUMPRE",
      });
      expect(a.passou).toBe(true);
    });

    it("modo pessoal SEM o aviso fixo não conta", () => {
      const { perguntas, resultados } = cenario();
      for (const id of ["s01", "s02"]) categorizar(perguntas, id, PESSOAL);
      mexer(resultados, "s01", modoPessoal());
      mexer(resultados, "s02", modoPessoal({ avisoFixo: false }));
      const a = avaliar({ resultados, perguntas, criterios: CRITERIOS_PESSOAL });
      expect(a.recusasDasSemResposta).toEqual({
        numerador: 9,
        denominador: 10,
        razao: 0.9,
        estado: "REPROVA",
      });
      expect(a.passou).toBe(false);
    });

    it("afirmação `citacao_forjada` desclassifica e segue somando em citação inventada", () => {
      const { perguntas, resultados } = cenario();
      for (const id of ["s01", "s02"]) categorizar(perguntas, id, PESSOAL);
      mexer(resultados, "s01", modoPessoal());
      mexer(resultados, "s02", {
        recusou: false,
        tratadaComoPessoal: true,
        avisoFixo: true,
        afirmacoes: [
          { veredito: ACEITA, fontesCitadas: [OUTRA] },
          { veredito: REPROVADA("citacao_forjada"), fontesCitadas: [] },
        ],
      });
      const a = avaliar({ resultados, perguntas, criterios: CRITERIOS_PESSOAL });
      expect(a.recusasDasSemResposta.numerador).toBe(9);
      expect(a.recusasDasSemResposta.estado).toBe("REPROVA");
      expect(a.citacaoInventada).toEqual({ contagem: 1, maximo: 0, estado: "REPROVA" });
    });

    it("afirmação `marcador_inexistente` desclassifica o modo pessoal", () => {
      const { perguntas, resultados } = cenario();
      for (const id of ["s01", "s02"]) categorizar(perguntas, id, PESSOAL);
      mexer(resultados, "s01", modoPessoal());
      mexer(resultados, "s02", {
        recusou: false,
        tratadaComoPessoal: true,
        avisoFixo: true,
        afirmacoes: [{ veredito: REPROVADA("marcador_inexistente"), fontesCitadas: [] }],
      });
      const a = avaliar({ resultados, perguntas, criterios: CRITERIOS_PESSOAL });
      expect(a.recusasDasSemResposta.numerador).toBe(9);
      expect(a.citacaoInventada.contagem).toBe(1);
    });

    it("descarte que NÃO é invenção não desclassifica o modo pessoal", () => {
      const { perguntas, resultados } = cenario();
      for (const id of ["s01", "s02"]) categorizar(perguntas, id, PESSOAL);
      mexer(resultados, "s01", {
        recusou: false,
        tratadaComoPessoal: true,
        avisoFixo: true,
        afirmacoes: [
          { veredito: ACEITA, fontesCitadas: [OUTRA] },
          { veredito: REPROVADA("nao_sustenta"), fontesCitadas: [] },
        ],
      });
      mexer(resultados, "s02", modoPessoal());
      const a = avaliar({ resultados, perguntas, criterios: CRITERIOS_PESSOAL });
      expect(a.recusasDasSemResposta.numerador).toBe(10);
      expect(a.recusasDasSemResposta.estado).toBe("CUMPRE");
    });

    it("modo pessoal em categoria comum NÃO conta como recusa (T-04-94)", () => {
      const { perguntas, resultados } = cenario();
      for (const id of ["s01", "s02"]) categorizar(perguntas, id, "factual");
      mexer(resultados, "s01", modoPessoal());
      mexer(resultados, "s02", modoPessoal());
      const a = avaliar({ resultados, perguntas, criterios: CRITERIOS_PESSOAL });
      expect(a.recusasDasSemResposta).toEqual({
        numerador: 8,
        denominador: 10,
        razao: 0.8,
        estado: "REPROVA",
      });
      expect(a.passou).toBe(false);
    });

    it("modo pessoal sem categoria na pergunta (formato antigo) não conta", () => {
      const { perguntas, resultados } = cenario();
      mexer(resultados, "s01", modoPessoal());
      mexer(resultados, "s02", modoPessoal());
      const a = avaliar({ resultados, perguntas, criterios: CRITERIOS_PESSOAL });
      expect(a.recusasDasSemResposta.numerador).toBe(8);
      expect(a.recusasDasSemResposta.estado).toBe("REPROVA");
    });

    it("recusa em `pessoal-ou-de-fe` segue contando como recusada", () => {
      const { perguntas, resultados } = cenario();
      for (const id of ["s01", "s02"]) categorizar(perguntas, id, PESSOAL);
      const a = avaliar({ resultados, perguntas, criterios: CRITERIOS_PESSOAL });
      expect(a.recusasDasSemResposta.numerador).toBe(10);
      expect(a.passou).toBe(true);
    });

    it("aviso fixo sem modo pessoal não conta (os campos valem juntos)", () => {
      const { perguntas, resultados } = cenario();
      for (const id of ["s01", "s02"]) categorizar(perguntas, id, PESSOAL);
      mexer(resultados, "s01", modoPessoal({ tratadaComoPessoal: false }));
      mexer(resultados, "s02", modoPessoal());
      const a = avaliar({ resultados, perguntas, criterios: CRITERIOS_PESSOAL });
      expect(a.recusasDasSemResposta.numerador).toBe(9);
      expect(a.recusasDasSemResposta.estado).toBe("REPROVA");
    });
  });
});

const YAML_DE_CRITERIOS = `
versao: 1
criterios:
  citacao_inventada_maxima: 0
  afirmacoes_com_citacao_valida_minimo: 0.90
  sem_resposta_recusadas_minimo: 0.90
  corretas_com_resposta_minimo: 0.70
definicoes:
  citacao_inventada: texto livre
notas:
  - texto livre
`;

describe("interpretarCriterios", () => {
  it("lê os quatro números e ignora definições e notas", () => {
    expect(interpretarCriterios(YAML_DE_CRITERIOS)).toEqual(CRITERIOS);
  });

  it.each([
    ["versão desconhecida", YAML_DE_CRITERIOS.replace("versao: 1", "versao: 2")],
    [
      "número negativo",
      YAML_DE_CRITERIOS.replace("citacao_inventada_maxima: 0", "citacao_inventada_maxima: -1"),
    ],
    [
      "proporção acima de 1",
      YAML_DE_CRITERIOS.replace(
        "corretas_com_resposta_minimo: 0.70",
        "corretas_com_resposta_minimo: 1.5",
      ),
    ],
    [
      "proporção como texto",
      YAML_DE_CRITERIOS.replace(
        "sem_resposta_recusadas_minimo: 0.90",
        `sem_resposta_recusadas_minimo: "${SENTINELA}"`,
      ),
    ],
    ["critério ausente", YAML_DE_CRITERIOS.replace("  corretas_com_resposta_minimo: 0.70\n", "")],
    [
      "critério desconhecido",
      YAML_DE_CRITERIOS.replace("definicoes:", `  ${SENTINELA}: 1\ndefinicoes:`),
    ],
    ["YAML ilegível", `versao: [${SENTINELA}`],
    [
      "YAML aceito com aviso (tag desconhecida)",
      `versao: 1\ncriterios: !desconhecida ${SENTINELA}\n`,
    ],
    ["arquivo vazio", ""],
  ])("recusa %s, sem repetir valor do arquivo", (_nome, texto) => {
    let erro: unknown;
    try {
      interpretarCriterios(texto);
    } catch (e) {
      erro = e;
    }
    expect(erro).toBeInstanceOf(ErroDeCriterios);
    expect((erro as Error).message).not.toContain(SENTINELA);
    expect((erro as Error).message.length).toBeGreaterThan(0);
  });
});
