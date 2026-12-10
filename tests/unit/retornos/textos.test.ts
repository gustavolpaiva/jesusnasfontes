// Plano 06-03: textos de apresentação do Retorno como constantes (RET-01, RET-06; AD6-03, AD6-06; pendências 3 e 4).
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { MENSAGENS_FICHA } from "@/modules/acervo/painel-fichas";
import {
  ALVOS,
  LIMITE_DE_PENDENTES,
  LIMITES,
  type Problema,
  TIPOS,
} from "@/modules/retornos/campos";
import * as textos from "@/modules/retornos/textos";

const CAMPOS = ["tipo", "alvo", "texto", "referencia"] as const;
const PROBLEMAS: Problema[] = ["vazio", "longo", "caractere", "forma"];

describe("rótulos de tipo e alvo (mapas indexados pelas constantes de campos.ts)", () => {
  it("ROTULO_DO_TIPO cobre exatamente TIPOS, sem sobra nem faltante", () => {
    expect(Object.keys(textos.ROTULO_DO_TIPO).sort()).toEqual([...TIPOS].sort());
    for (const rotulo of Object.values(textos.ROTULO_DO_TIPO)) {
      expect(rotulo.trim().length).toBeGreaterThan(0);
    }
  });

  it("ROTULO_DO_ALVO cobre exatamente ALVOS, sem sobra nem faltante", () => {
    expect(Object.keys(textos.ROTULO_DO_ALVO).sort()).toEqual([...ALVOS].sort());
    for (const rotulo of Object.values(textos.ROTULO_DO_ALVO)) {
      expect(rotulo.trim().length).toBeGreaterThan(0);
    }
  });

  it("os rótulos do UI-SPEC: acento no rótulo, nunca no valor enviado (Tela 1)", () => {
    expect(textos.ROTULO_DO_TIPO.ajuste).toBe("Ajuste");
    expect(textos.ROTULO_DO_TIPO.correcao).toBe("Correção");
    expect(textos.ROTULO_DO_TIPO.melhoria).toBe("Melhoria");
    expect(textos.ROTULO_DO_ALVO.site).toBe("O site");
    expect(textos.ROTULO_DO_ALVO.passagem).toBe("Uma Passagem");
    expect(textos.ROTULO_DO_ALVO.ficha).toBe("Uma ficha");
    expect(textos.ROTULO_DO_ALVO.mapa).toBe("O Mapa");
  });

  it("rótulos distintos entre si: dois valores nunca compartilham a mesma palavra", () => {
    expect(new Set(Object.values(textos.ROTULO_DO_TIPO)).size).toBe(TIPOS.length);
    expect(new Set(Object.values(textos.ROTULO_DO_ALVO)).size).toBe(ALVOS.length);
  });
});

describe("mensagemDeCampo (mensagem por campo e problema, sem nunca receber o valor)", () => {
  for (const campo of CAMPOS) {
    for (const problema of PROBLEMAS) {
      it(`${campo} + ${problema} devolve texto não vazio`, () => {
        const m = textos.mensagemDeCampo(campo, problema);
        expect(typeof m).toBe("string");
        expect(m.trim().length).toBeGreaterThan(0);
      });
    }
  }

  it("o problema longo cita o teto CERTO do campo, e o número vem de LIMITES", () => {
    expect(textos.mensagemDeCampo("texto", "longo")).toContain(String(LIMITES.texto));
    expect(textos.mensagemDeCampo("referencia", "longo")).toContain(String(LIMITES.referencia));
  });

  it("tipo e alvo sem escolha mandam escolher, no vazio e na forma (fora da lista, UI-SPEC Tela 1)", () => {
    expect(textos.mensagemDeCampo("tipo", "vazio")).toBe("Escolha o tipo do retorno.");
    expect(textos.mensagemDeCampo("tipo", "forma")).toBe("Escolha o tipo do retorno.");
    expect(textos.mensagemDeCampo("alvo", "vazio")).toBe("Escolha sobre o que é o retorno.");
    expect(textos.mensagemDeCampo("alvo", "forma")).toBe("Escolha sobre o que é o retorno.");
  });

  it("texto vazio: a frase do UI-SPEC", () => {
    expect(textos.mensagemDeCampo("texto", "vazio")).toBe("Escreva o seu retorno.");
  });

  it("referência longa cita o próprio campo (UI-SPEC Tela 1)", () => {
    expect(textos.mensagemDeCampo("referencia", "longo")).toBe(
      `Use no máximo ${LIMITES.referencia} caracteres na referência.`,
    );
  });

  it("motivo da decisão: o mínimo citado é o de LIMITES, e o teto não é o do texto (contexto decisao)", () => {
    expect(textos.mensagemDeCampo("motivo", "vazio", "decisao")).toContain(
      String(LIMITES.motivoDaDecisaoMin),
    );
    expect(textos.mensagemDeCampo("motivo", "longo", "decisao")).toContain(
      String(LIMITES.motivoDaDecisaoMax),
    );
    expect(textos.mensagemDeCampo("motivo", "longo", "decisao")).not.toContain(
      String(LIMITES.texto),
    );
  });

  it("motivo curto é recusado pelo validador com o mínimo que a mensagem cita (AD6-35: depois do colapso)", () => {
    const min = LIMITES.motivoDaDecisaoMin;
    expect(min).toBeGreaterThan(0);
    expect(textos.mensagemDeCampo("motivo", "vazio", "decisao")).toContain(
      `pelo menos ${min} caracteres`,
    );
  });
});

describe("mensagens do envio (Tela 1: enviado, limite, limite do dia, repetido, falha)", () => {
  it("as cinco existem, não vazias; o limite do dia usa o tom do app (pedido do dono, 10/12/2026)", () => {
    expect(Object.keys(textos.MENSAGENS_DO_ENVIO).sort()).toEqual([
      "enviado",
      "falha",
      "limite",
      "limiteDoDia",
      "repetido",
    ]);
    expect(textos.MENSAGENS_DO_ENVIO.limiteDoDia).toBe(
      "Atenção. Você chegou ao limite de envios de hoje. Tente amanhã.",
    );
    for (const m of Object.values(textos.MENSAGENS_DO_ENVIO)) {
      expect(m.trim().length).toBeGreaterThan(0);
    }
  });

  it("a mensagem do limite cita o número de LIMITE_DE_PENDENTES de campos.ts (PROVISORIO do dono)", () => {
    expect(textos.MENSAGENS_DO_ENVIO.limite).toContain(String(LIMITE_DE_PENDENTES));
  });

  it("a de retorno repetido manda ver a situação em Meus retornos", () => {
    expect(textos.MENSAGENS_DO_ENVIO.repetido).toContain("Meus retornos");
  });
});

describe("mensagens dos meus retornos e da fila (Tela 2 e Tela 3: estados)", () => {
  it("MENSAGENS_DOS_MEUS: carregando, vazio e erro existem, não vazios", () => {
    expect(Object.keys(textos.MENSAGENS_DOS_MEUS).sort()).toEqual([
      "carregando",
      "erro",
      "vazioDescricao",
      "vazioTitulo",
    ]);
    for (const m of Object.values(textos.MENSAGENS_DOS_MEUS)) {
      expect(m.trim().length).toBeGreaterThan(0);
    }
  });

  it("MENSAGENS_DA_FILA: pendentes, acatados, recusados e erro existem, não vazios", () => {
    expect(Object.keys(textos.MENSAGENS_DA_FILA).sort()).toEqual([
      "erro",
      "vaziaAcatados",
      "vaziaPendentesDescricao",
      "vaziaPendentesTitulo",
      "vaziaRecusados",
    ]);
    for (const m of Object.values(textos.MENSAGENS_DA_FILA)) {
      expect(m.trim().length).toBeGreaterThan(0);
    }
  });
});

describe("mensagens do Admin (Tela 3: decisão e estados)", () => {
  it("as seis existem, não vazias", () => {
    expect(Object.keys(textos.MENSAGENS_DO_ADMIN).sort()).toEqual([
      "acatado",
      "falha",
      "inexistente",
      "jaDecidido",
      "recusado",
      "segundoFatorVencido",
    ]);
    for (const m of Object.values(textos.MENSAGENS_DO_ADMIN)) {
      expect(m.trim().length).toBeGreaterThan(0);
    }
  });

  it("acatado e recusado: feito e o Estudante vai ver o motivo, sem promessa de tarefa nem de demanda (AD6-03)", () => {
    expect(textos.MENSAGENS_DO_ADMIN.acatado).toContain("Retorno acatado");
    expect(textos.MENSAGENS_DO_ADMIN.recusado).toContain("Retorno recusado");
    for (const m of [textos.MENSAGENS_DO_ADMIN.acatado, textos.MENSAGENS_DO_ADMIN.recusado]) {
      expect(m).toContain("O Estudante vai ver o motivo.");
    }
  });

  it("segundo fator vencido é a MESMA frase do painel de fichas (mensagem fixa, UI-SPEC Tela 3)", () => {
    expect(textos.MENSAGENS_DO_ADMIN.segundoFatorVencido).toBe(MENSAGENS_FICHA.segundoFatorVencido);
  });
});

describe("textos de orientação, aviso, ajuda e frase do Acatado (UI-SPEC)", () => {
  it("existem, não vazios", () => {
    for (const t of [
      textos.TEXTO_DE_ORIENTACAO_DO_RETORNO_PROVISORIO,
      textos.AVISO_DE_LEITURA,
      textos.AJUDAS.tipo,
      textos.AJUDAS.alvo,
      textos.AJUDAS.texto,
      textos.AJUDAS.referencia,
      textos.FRASE_DO_ACATADO,
    ]) {
      expect(t.trim().length).toBeGreaterThan(0);
    }
  });

  it("o aviso de leitura é o texto fixo do UI-SPEC (Tela 1)", () => {
    expect(textos.AVISO_DE_LEITURA).toBe(
      "Aviso. Um Admin lê o que você escrever aqui. Não escreva dados de outras pessoas.",
    );
  });

  it("a ajuda da referência diz que é texto, nunca endereço (Tela 1)", () => {
    expect(textos.AJUDAS.referencia).toContain("(texto, não endereço)");
  });

  it("a frase do Acatado nega prazo e promessa de mudança (AD6-03: acatar só registra a decisão)", () => {
    expect(textos.FRASE_DO_ACATADO).toContain("Acatado quer dizer que o Admin leu e concordou");
    expect(textos.FRASE_DO_ACATADO).toContain("Não é um prazo nem uma promessa de mudança");
  });
});

describe("PROVISORIOS_DO_DONO (texto do dono é PROVISÓRIO e marcado; pendência 3 do CONTEXT)", () => {
  const nomesProvisorios = Object.keys(textos).filter((n) => n.endsWith("_PROVISORIO"));

  it("PROVISORIOS_DO_DONO confere nos dois sentidos com as constantes exportadas _PROVISORIO", () => {
    const daLista = textos.PROVISORIOS_DO_DONO.filter((e) => e.tipo === "texto").map(
      (e) => e.constante,
    );
    expect(daLista.sort()).toEqual([...nomesProvisorios].sort());
  });

  it("cada item carrega a pendência do dono a que pertence: 3 orientação, 4 limite", () => {
    const item = new Map(textos.PROVISORIOS_DO_DONO.map((e) => [e.constante, e.itemDoDono]));
    expect(item.get("TEXTO_DE_ORIENTACAO_DO_RETORNO_PROVISORIO")).toBe(3);
    expect(item.get("LIMITE_DE_PENDENTES")).toBe(4);
  });

  it("LIMITE_DE_PENDENTES entra como PARÂMETRO (número), não como texto, com o valor de campos.ts", () => {
    const parametro = textos.PROVISORIOS_DO_DONO.find((e) => e.constante === "LIMITE_DE_PENDENTES");
    expect(parametro?.tipo).toBe("parametro");
    expect(typeof parametro?.valor).toBe("number");
    expect(parametro?.valor).toBe(LIMITE_DE_PENDENTES);
  });

  it("campos.ts marca LIMITE_DE_PENDENTES com PROVISORIO (mudá-lo exige nova migração)", () => {
    const fonte = readFileSync(join(process.cwd(), "src/modules/retornos/campos.ts"), "utf8");
    const i = fonte.indexOf("export const LIMITE_DE_PENDENTES");
    expect(i).toBeGreaterThan(-1);
    expect(fonte.slice(Math.max(0, i - 400), i + 200)).toContain("PROVISORIO");
  });
});

describe("varredura dos textos exportados (T-06-04: nenhuma promessa de aviso, tarefa ou demanda)", () => {
  // Termos do plano: "e-mail", "aviso", "tarefa", "demanda", ponto de exclamação e nome de pessoa. O rótulo de
  // abertura "Aviso." é a palavra que o StatusMessage põe sozinho (painel-fichas.ts: "o StatusMessage já abre com a
  // palavra"); a tela o arranca no render, como na Fase 5 — então o único "aviso" admitido é esse rótulo inicial.
  // Em qualquer outra posição, "aviso" é promessa de aviso que não existe (AD6-06) e reprova.
  const VETADOS = [
    "e-mail",
    "aviso",
    "tarefa",
    "demanda",
    "claude",
    "codex",
    "anthropic",
    "openai",
    "ollama",
    "cloudflare",
    "http",
    "@",
  ];
  const semRotuloDeAbertura = (t: string) => t.replace(/^Aviso\.\s+/, "");

  function coletarTextos(v: unknown, achados: string[] = []): string[] {
    if (typeof v === "string") achados.push(v);
    else if (Array.isArray(v)) for (const x of v) coletarTextos(x, achados);
    else if (typeof v === "object" && v !== null)
      for (const x of Object.values(v as Record<string, unknown>)) coletarTextos(x, achados);
    return achados;
  }

  it("a varredura acha textos de verdade (não passa vazia)", () => {
    expect(coletarTextos(textos).length).toBeGreaterThan(10);
  });

  it("nenhum texto contém termo vetado, ponto de exclamação nem eco de valor", () => {
    for (const texto of coletarTextos(textos)) {
      expect(texto.includes("!"), `exclamação em: ${texto.slice(0, 60)}`).toBe(false);
      const minusculo = semRotuloDeAbertura(texto).toLowerCase();
      for (const termo of VETADOS) {
        expect(minusculo.includes(termo), `termo "${termo}" em: ${texto.slice(0, 60)}`).toBe(false);
      }
    }
  });

  it("a palavra 'aviso' só aparece como rótulo de abertura: arrancado, nenhum corpo o contém", () => {
    for (const texto of coletarTextos(textos)) {
      const corpo = texto.replace(/^Aviso\.\s+/, "").toLowerCase();
      expect(corpo.includes("aviso"), `aviso fora do rótulo em: ${texto.slice(0, 60)}`).toBe(false);
    }
  });
});
