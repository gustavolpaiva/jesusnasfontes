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

// A-5 (revisão da Fase 3, §2; plano 04-20): a opção `preservarTermosIngleses`, DESLIGADA por padrão. Com ela ligada, a
// palavra da pergunta que já é inglesa (não está no glossário e é só de letras ASCII) permanece na consulta em inglês
// além das traduções do glossário. Desligada — explícita ou por ausência —, o resultado é byte a byte o de antes.

describe("expandirConsulta: preservarTermosIngleses desligada é o comportamento de antes", () => {
  const CASOS = [
    ["batismo", GLOSSARIO],
    ["Josefo e a crucificação", GLOSSARIO],
    ["o que disse Pilate sobre a verdade", GLOSSARIO],
    ["Pilate batismo", GLOSSARIO],
    ["Pilate", GLOSSARIO],
    ["ressurreição", GLOSSARIO],
    ["Pilate trial", undefined],
  ] as const;

  it("sem o terceiro argumento, com objeto vazio e com a opção false: os três dão exatamente o mesmo resultado", () => {
    for (const [consulta, glossario] of CASOS) {
      const semOpcao = expandirConsulta(consulta, glossario);
      expect(expandirConsulta(consulta, glossario, undefined), consulta).toEqual(semOpcao);
      expect(expandirConsulta(consulta, glossario, {}), consulta).toEqual(semOpcao);
      expect(
        expandirConsulta(consulta, glossario, { preservarTermosIngleses: false }),
        consulta,
      ).toEqual(semOpcao);
    }
  });
});

describe("expandirConsulta: preservarTermosIngleses ligada (A-5)", () => {
  it("a palavra inglesa que já estava na pergunta permanece na consulta em inglês", () => {
    expect(expandirConsulta("Pilate", GLOSSARIO, { preservarTermosIngleses: true })).toEqual({
      consultaPt: "Pilate",
      consultaEn: "Pilate",
    });
    expect(
      expandirConsulta("Pilate batismo", GLOSSARIO, { preservarTermosIngleses: true }).consultaEn,
    ).toBe("Pilate OR baptism OR immersion");
  });

  it("a heurística declarada alcança também palavra portuguesa SEM acento: só letras ASCII entram (o SP-10 mede o braço)", () => {
    expect(
      expandirConsulta(
        "o crucificador Pilate escreveu",
        { crucificador: ["executioner"] },
        {
          preservarTermosIngleses: true,
        },
      ).consultaEn,
    ).toBe("o OR executioner OR Pilate OR escreveu");
  });

  it("palavra portuguesa sem tradução continua fora: acento a desqualifica", () => {
    expect(
      expandirConsulta("Pilate ressurreição", GLOSSARIO, { preservarTermosIngleses: true })
        .consultaEn,
    ).toBe("Pilate");
  });

  it("palavra do glossário é portuguesa: traduz, e não se preserva", () => {
    expect(
      expandirConsulta("Pilatos", GLOSSARIO, { preservarTermosIngleses: true }).consultaEn,
    ).toBe("Pilate OR Pontius Pilate");
  });

  it("não repete termo que o glossário já trouxe", () => {
    expect(
      expandirConsulta("Pilatos Pilate", GLOSSARIO, { preservarTermosIngleses: true }).consultaEn,
    ).toBe("Pilate OR Pontius Pilate");
  });

  it("o termo preservado continua passando por termoSeguro: nunca vira operador", () => {
    // "or" sozinho sai; a palavra com pontuação já chega limpa de palavrasDe, mas o termo passa pelo mesmo filtro.
    expect(
      expandirConsulta("Pilate or Josefo", GLOSSARIO, { preservarTermosIngleses: true }).consultaEn,
    ).toBe("Pilate OR Josephus");
    expect(
      expandirConsulta("OR Pilate", GLOSSARIO, { preservarTermosIngleses: true }).consultaEn,
    ).toBe("Pilate");
  });

  it("palavra com algarismo não é considerada inglesa (a heurística é só letras ASCII)", () => {
    expect(
      expandirConsulta("Pilate 3rd", GLOSSARIO, { preservarTermosIngleses: true }).consultaEn,
    ).toBe("Pilate");
  });

  it("sem glossário a opção não muda nada: a consulta em inglês é a própria consulta", () => {
    expect(expandirConsulta("Pilate trial", undefined, { preservarTermosIngleses: true })).toEqual({
      consultaPt: "Pilate trial",
      consultaEn: "Pilate trial",
    });
  });

  it("entrada vazia continua devolvendo consultas vazias com a opção ligada", () => {
    expect(expandirConsulta("   ", GLOSSARIO, { preservarTermosIngleses: true })).toEqual({
      consultaPt: "",
      consultaEn: "",
    });
  });
});
