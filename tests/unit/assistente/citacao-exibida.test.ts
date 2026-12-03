import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  afirmacaoExibida,
  citacaoDoTrecho,
  ErroDeCitacaoExibida,
} from "@/modules/assistente/citacao-exibida";
import { type CitacaoExibida, esquemaDaCitacao } from "@/modules/assistente/contrato";
import { LIMIAR_INICIAL } from "@/modules/assistente/limiar";
import type { TrechoRecuperado } from "@/modules/assistente/recuperacao";
import type { Limiar, Veredito } from "@/modules/assistente/validador-citacao";

// Citação exibida e limiar de produção (plano 04-11, tarefa 1; D-25, T-04-21, ASST-03). Provas: a Citação só tem os dez campos do
// banco (nenhum aceita texto do modelo, nem no tipo nem no objeto); o texto é o do parágrafo no idioma original, nunca o resumo em
// português; as Citações saem na ordem do veredito, sem repetir; marcador sem trecho lança; e o limiar de produção tem uma só
// fonte (o mesmo número que o teste do validador fixa). Frases genéricas escritas para o teste.

type Iguais<A, B> =
  (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;

const CAMPOS_DA_CITACAO = [
  "n",
  "paragrafoId",
  "fonteSlug",
  "fonteTitulo",
  "secaoId",
  "idioma",
  "nivel",
  "tipo",
  "rotuloDeFicha",
  "texto",
] as const;
// A prova de tipo: as chaves da Citação são exatamente as dez do banco (o tsc reprova se uma chave a mais, como `url`, entrar).
const AS_CHAVES_SAO_AS_DEZ: Iguais<keyof CitacaoExibida, (typeof CAMPOS_DA_CITACAO)[number]> = true;

const trecho = (n: number, extra: Partial<TrechoRecuperado> = {}): TrechoRecuperado => ({
  n,
  paragrafoId: `par-${n}`,
  fonteSlug: `fonte-${n}`,
  fonteTitulo: `Fonte genérica ${n}`,
  secaoId: `fonte-${n}/s1`,
  idioma: "en",
  nivel: "primaria",
  tipo: "paragrafo",
  rotuloDeFicha: null,
  texto: `Original English paragraph number ${n} written only for the test.`,
  apoioPt: `Resumo em português do trecho ${n}.`,
  ...extra,
});
const mapa = (...ts: TrechoRecuperado[]) => new Map(ts.map((t) => [t.n, t] as const));
const aceita = (...usados: number[]): Veredito => ({ aceita: true, trechosUsados: usados });

describe("citacaoDoTrecho: só os campos do banco", () => {
  it("copia exatamente os dez campos e deixa o resumo em português de fora", () => {
    const c = citacaoDoTrecho(trecho(1));
    expect(Object.keys(c).sort()).toEqual([...CAMPOS_DA_CITACAO].sort());
    expect(c).toEqual({
      n: 1,
      paragrafoId: "par-1",
      fonteSlug: "fonte-1",
      fonteTitulo: "Fonte genérica 1",
      secaoId: "fonte-1/s1",
      idioma: "en",
      nivel: "primaria",
      tipo: "paragrafo",
      rotuloDeFicha: null,
      texto: "Original English paragraph number 1 written only for the test.",
    });
    expect(AS_CHAVES_SAO_AS_DEZ).toBe(true);
  });

  it("o texto é o do parágrafo no idioma original, nunca o resumo em português", () => {
    const c = citacaoDoTrecho(trecho(2));
    expect(c.texto).toBe(trecho(2).texto);
    expect(c.texto).not.toBe(trecho(2).apoioPt);
    expect(JSON.stringify(c)).not.toContain("Resumo em português");
  });

  it("propriedade extra no objeto (título, endereço ou página inventados) não vaza para a Citação", () => {
    const comExtra = {
      ...trecho(3),
      titulo: "Título inventado pelo modelo",
      url: "https://exemplo.invalid/forjado",
      pagina: 999,
    } as TrechoRecuperado;
    const c = citacaoDoTrecho(comExtra);
    expect(Object.keys(c).sort()).toEqual([...CAMPOS_DA_CITACAO].sort());
    expect(JSON.stringify(c)).not.toContain("inventado");
    expect(JSON.stringify(c)).not.toContain("forjado");
    expect(esquemaDaCitacao.safeParse(c).success).toBe(true);
  });

  it("a Citação de ficha leva o rótulo verificada e a de texto de Fonte, nulo", () => {
    const ficha = citacaoDoTrecho(
      trecho(4, { tipo: "ficha", rotuloDeFicha: "verificada", secaoId: null, idioma: "pt" }),
    );
    expect(ficha.rotuloDeFicha).toBe("verificada");
    expect(ficha.secaoId).toBeNull();
    expect(esquemaDaCitacao.safeParse(ficha).success).toBe(true);
    expect(citacaoDoTrecho(trecho(5)).rotuloDeFicha).toBeNull();
  });
});

describe("afirmacaoExibida: as Citações do veredito, na ordem, sem repetir", () => {
  const trechos = mapa(trecho(1), trecho(2), trecho(3));
  const afirmacao = { texto: "Frase genérica em português com marcadores [2] [1]." };

  it("monta as Citações pelos trechos usados do veredito, na ordem do veredito", () => {
    const e = afirmacaoExibida(afirmacao, aceita(2, 1), trechos);
    expect(e.texto).toBe(afirmacao.texto);
    expect(e.citacoes.map((c) => c.n)).toEqual([2, 1]);
    expect(e.citacoes[0]).toEqual(citacaoDoTrecho(trecho(2)));
    for (const c of e.citacoes) expect(esquemaDaCitacao.safeParse(c).success).toBe(true);
  });

  it("não repete o trecho que o veredito lista duas vezes", () => {
    const e = afirmacaoExibida(afirmacao, aceita(3, 3, 1, 3), trechos);
    expect(e.citacoes.map((c) => c.n)).toEqual([3, 1]);
  });

  it("a Citação é a do banco: o texto do modelo (título, endereço, página) não entra em campo algum", () => {
    const mentirosa = {
      texto: "Segundo o Livro Inventado, página 12, https://exemplo.invalid/x [1]",
    };
    const e = afirmacaoExibida(mentirosa, aceita(1), trechos);
    const citacao = e.citacoes[0] as CitacaoExibida;
    expect(JSON.stringify(citacao)).not.toContain("Inventado");
    expect(JSON.stringify(citacao)).not.toContain("exemplo.invalid");
    expect(citacao.fonteTitulo).toBe("Fonte genérica 1");
  });

  it("marcador sem trecho no mapa lança erro interno de texto fixo, sem eco", () => {
    expect(() => afirmacaoExibida(afirmacao, aceita(1, 7), trechos)).toThrow(ErroDeCitacaoExibida);
    try {
      afirmacaoExibida({ texto: "canario-de-eco-zq9x" }, aceita(7), trechos);
      expect.unreachable();
    } catch (erro) {
      expect((erro as Error).message).not.toContain("canario-de-eco-zq9x");
      expect((erro as Error).message).not.toContain("7");
      expect((erro as Error).cause).toBeUndefined();
    }
  });

  it("veredito que não aceitou, ou aceito sem trecho usado, nunca vira exibição", () => {
    const recusado: Veredito = { aceita: false, motivo: "citacao_forjada" };
    expect(() => afirmacaoExibida(afirmacao, recusado, trechos)).toThrow(ErroDeCitacaoExibida);
    expect(() => afirmacaoExibida(afirmacao, aceita(), trechos)).toThrow(ErroDeCitacaoExibida);
  });
});

describe("LIMIAR_INICIAL: constante de produção com uma só fonte", () => {
  it("tem exatamente cobertura 0,75, minTokensCitados 5 e minTermos 3", () => {
    expect(LIMIAR_INICIAL).toEqual({ cobertura: 0.75, minTokensCitados: 5, minTermos: 3 });
  });

  it("é congelado: tentar mudar um valor lança", () => {
    expect(Object.isFrozen(LIMIAR_INICIAL)).toBe(true);
    const mutavel = LIMIAR_INICIAL as { -readonly [K in keyof Limiar]: Limiar[K] };
    expect(() => {
      mutavel.cobertura = 0.1;
    }).toThrow(TypeError);
    expect(LIMIAR_INICIAL.cobertura).toBe(0.75);
  });

  it("é o mesmo valor que o teste do validador fixa (uma só fonte do número)", () => {
    const aqui = dirname(fileURLToPath(import.meta.url));
    const teste = readFileSync(join(aqui, "validador-citacao.test.ts"), "utf8");
    const achado =
      /const LIMIAR_INICIAL: Limiar = \{ cobertura: ([0-9.]+), minTokensCitados: (\d+), minTermos: (\d+) \}/.exec(
        teste,
      );
    // Controle positivo: a leitura achou a declaração (sem isto, um teste que não lê nada passaria).
    expect(achado).not.toBeNull();
    expect({
      cobertura: Number(achado?.[1]),
      minTokensCitados: Number(achado?.[2]),
      minTermos: Number(achado?.[3]),
    }).toEqual(LIMIAR_INICIAL);
  });
});
