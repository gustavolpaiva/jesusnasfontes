import { describe, expect, it } from "vitest";
import { expandirConsulta } from "@/modules/assistente/expansao";

// Expansão ESTÁTICA da consulta pt para en (plano 03-62, T3.4, D-29): pura, determinística, sem modelo, sem arquivo e sem rede.
// A expansão por modelo é da Fase 4. O glossário real vem do plano 64 e é carregado por quem chama; aqui, um de teste.

const GLOSSARIO = {
  Pilatos: ["Pilate", "Pontius Pilate"],
  crucificação: ["crucifixion"],
  Josefo: ["Josephus"],
  batismo: ["baptism", "immersion"],
  sinédrio: ["Sanhedrin"],
};

describe("expandirConsulta: palavra no glossário", () => {
  it("acrescenta os termos ingleses, na ordem do glossário, ligados por OR", () => {
    expect(expandirConsulta("batismo", GLOSSARIO)).toEqual({
      consultaPt: "batismo",
      consultaEn: "baptism OR immersion",
    });
  });

  it("junta as palavras da consulta na ordem em que aparecem", () => {
    expect(expandirConsulta("Josefo e a crucificação", GLOSSARIO)).toEqual({
      consultaPt: "Josefo e a crucificação",
      consultaEn: "Josephus OR crucifixion",
    });
    expect(expandirConsulta("crucificação Josefo", GLOSSARIO).consultaEn).toBe(
      "crucifixion OR Josephus",
    );
  });

  it("não repete um termo inglês que duas palavras da consulta trariam", () => {
    const g = { batismo: ["baptism"], batizar: ["baptism", "baptize"] };
    expect(expandirConsulta("batismo batizar", g).consultaEn).toBe("baptism OR baptize");
  });

  it("aceita Map e tradução única em texto", () => {
    expect(expandirConsulta("Pilatos", new Map([["Pilatos", ["Pilate"]]])).consultaEn).toBe(
      "Pilate",
    );
    expect(expandirConsulta("Pilatos", { Pilatos: "Pilate" }).consultaEn).toBe("Pilate");
  });
});

describe("expandirConsulta: palavra fora do glossário", () => {
  it("não acrescenta nada: a consulta em inglês fica vazia", () => {
    expect(expandirConsulta("ressurreição", GLOSSARIO)).toEqual({
      consultaPt: "ressurreição",
      consultaEn: "",
    });
  });

  it("só as palavras do glossário traduzem; as demais ficam de fora", () => {
    expect(expandirConsulta("o que disse Pilatos sobre a verdade", GLOSSARIO).consultaEn).toBe(
      "Pilate OR Pontius Pilate",
    );
  });

  it("nomes que são propriedades de objeto não casam (prototype)", () => {
    expect(expandirConsulta("constructor toString __proto__ hasOwnProperty", GLOSSARIO)).toEqual({
      consultaPt: "constructor toString __proto__ hasOwnProperty",
      consultaEn: "",
    });
  });
});

describe("expandirConsulta: acento e caixa", () => {
  it("ignora acento e caixa na comparação, nos dois lados", () => {
    expect(expandirConsulta("CRUCIFICACAO", GLOSSARIO).consultaEn).toBe("crucifixion");
    expect(expandirConsulta("crucificaçao", GLOSSARIO).consultaEn).toBe("crucifixion");
    expect(expandirConsulta("Sinedrio", GLOSSARIO).consultaEn).toBe("Sanhedrin");
    expect(expandirConsulta("SINÉDRIO", GLOSSARIO).consultaEn).toBe("Sanhedrin");
    expect(expandirConsulta("pilatos", GLOSSARIO).consultaEn).toBe("Pilate OR Pontius Pilate");
  });

  it("a chave do glossário também é normalizada (sem acento no glossário, com acento na consulta)", () => {
    expect(expandirConsulta("crucificação", { crucificacao: ["crucifixion"] }).consultaEn).toBe(
      "crucifixion",
    );
  });

  it("pontuação não gruda na palavra", () => {
    expect(expandirConsulta("Pilatos, Josefo; batismo?", GLOSSARIO).consultaEn).toBe(
      "Pilate OR Pontius Pilate OR Josephus OR baptism OR immersion",
    );
  });
});

describe("expandirConsulta: entrada vazia e expansão desligada", () => {
  it("entrada vazia ou só de espaço devolve consultas vazias, com ou sem glossário", () => {
    for (const q of ["", "   ", "\n\t", "?!"]) {
      expect(expandirConsulta(q, GLOSSARIO)).toEqual({ consultaPt: "", consultaEn: "" });
      expect(expandirConsulta(q, undefined)).toEqual({ consultaPt: "", consultaEn: "" });
    }
  });

  it("sem glossário (expansão desligada) a consulta em inglês é a própria consulta, sem tradução", () => {
    expect(expandirConsulta("Pilate trial", undefined)).toEqual({
      consultaPt: "Pilate trial",
      consultaEn: "Pilate trial",
    });
    expect(expandirConsulta("Pilate trial", null)).toEqual({
      consultaPt: "Pilate trial",
      consultaEn: "Pilate trial",
    });
  });

  it("glossário vazio é glossário ligado: nada a traduzir", () => {
    expect(expandirConsulta("Pilatos", {}).consultaEn).toBe("");
  });
});

describe("expandirConsulta: termo do glossário nunca vira operador de busca", () => {
  it("aspas, sinais e a palavra OR sozinha saem do termo inglês", () => {
    const g = { pilatos: ['"Pilate" -x', "or", "Pontius or Pilate", "   "] };
    expect(expandirConsulta("pilatos", g).consultaEn).toBe("Pilate x OR Pontius Pilate");
  });
});

describe("expandirConsulta: determinística e pura", () => {
  it("a mesma entrada dá a mesma saída e não altera o glossário", () => {
    const g = { batismo: ["baptism", "immersion"] };
    const antes = JSON.stringify(g);
    const a = expandirConsulta("batismo", g);
    const b = expandirConsulta("batismo", g);
    expect(a).toEqual(b);
    expect(JSON.stringify(g)).toBe(antes);
  });
});
