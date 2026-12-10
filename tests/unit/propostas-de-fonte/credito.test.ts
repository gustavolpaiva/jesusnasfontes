import { describe, expect, it } from "vitest";
import { linhaDeCredito } from "@/modules/credito-de-fonte/textos";
import {
  hashDoAviso,
  MUDANCAS_DO_AVISO,
  secoesDoAviso,
  textoDoAviso,
  VERSAO_AVISO,
} from "@/modules/privacidade/aviso";
import { LIMITES, lerNomeDoCredito, lerProposta } from "@/modules/propostas-de-fonte/campos";
import { mensagemDeCampo } from "@/modules/propostas-de-fonte/textos";

// Crédito opcional a quem propôs a Fonte (migração 0065; pedido do dono, 10/12/2026): a validação do nome, que passa pela MESMA porta dos
// outros campos, e os textos. Nomes de teste genéricos.

const BASE = { autor: "Autor", titulo: "Título", edicao: "Edição", motivo: "Motivo." };

describe("lerNomeDoCredito", () => {
  it("aceita um nome ou apelido e o normaliza (NFC, espaço colapsado, aparado)", () => {
    expect(lerNomeDoCredito("  Maria   de Teste ")).toEqual({ ok: true, valor: "Maria de Teste" });
    expect(lerNomeDoCredito("José")).toEqual({ ok: true, valor: "José" });
    expect(lerNomeDoCredito("Zé")).toEqual({ ok: true, valor: "Zé" });
  });

  it("2 a 60 caracteres, medidos em pontos de código", () => {
    expect(lerNomeDoCredito("A")).toEqual({ ok: false, campo: "creditoNome", problema: "vazio" });
    expect(lerNomeDoCredito("   ")).toEqual({ ok: false, campo: "creditoNome", problema: "vazio" });
    expect(lerNomeDoCredito("a".repeat(LIMITES.creditoNomeMax)).ok).toBe(true);
    expect(lerNomeDoCredito("a".repeat(LIMITES.creditoNomeMax + 1))).toEqual({
      ok: false,
      campo: "creditoNome",
      problema: "longo",
    });
    // 60 emojis são 60 pontos de código (120 unidades UTF-16): cabe; 61 não.
    expect(lerNomeDoCredito("😀".repeat(60)).ok).toBe(true);
    expect(lerNomeDoCredito("😀".repeat(61)).ok).toBe(false);
  });

  it("não é canal: sem `@` e sem endereço de internet", () => {
    for (const ruim of [
      "maria@exemplo.invalid",
      "@maria",
      "http://x.example",
      "https://x",
      "www.x.example",
      "Veja WWW.X.COM",
    ]) {
      expect(lerNomeDoCredito(ruim), ruim).toEqual({
        ok: false,
        campo: "creditoNome",
        problema: "inadequado",
      });
    }
  });

  it("recusa invisíveis, controles e quebra de linha (uma linha só)", () => {
    const invisiveis = [
      "Ma\u200bria", // largura zero
      "Ma\u202eria", // marca bidirecional
      "Ma\u0000ria", // controle
      "Maria\nTeste", // quebra de linha
      "Ma\ufe0fria", // seletor de variação
      "\u3164\u3164", // preenchimento que não desenha nada
    ];
    for (const ruim of invisiveis) {
      const r = lerNomeDoCredito(ruim);
      expect(r.ok, JSON.stringify(ruim)).toBe(false);
    }
  });

  it("recusa o que não é texto", () => {
    for (const ruim of [undefined, null, 42, {}, ["Maria"], true]) {
      expect(lerNomeDoCredito(ruim)).toEqual({
        ok: false,
        campo: "creditoNome",
        problema: "forma",
      });
    }
  });

  it("a recusa devolve só o campo e a classe, nunca o nome", () => {
    const r = lerNomeDoCredito("CANARIO@exemplo.invalid");
    expect(JSON.stringify(r)).not.toContain("CANARIO");
  });
});

describe("lerProposta com o crédito", () => {
  it("sem o campo, a Proposta é anônima (creditoNome nulo): o crédito é opt-in", () => {
    const r = lerProposta(BASE);
    expect(r.ok && r.valor.creditoNome).toBe(null);
  });

  it("com o campo, o nome passa pela mesma porta e chega normalizado", () => {
    const r = lerProposta({ ...BASE, creditoNome: "  Maria  Teste " });
    expect(r.ok && r.valor.creditoNome).toBe("Maria Teste");
  });

  it("nome pedido e inválido recusa a Proposta inteira, apontando o campo", () => {
    expect(lerProposta({ ...BASE, creditoNome: "" })).toEqual({
      ok: false,
      campo: "creditoNome",
      problema: "vazio",
    });
    expect(lerProposta({ ...BASE, creditoNome: "a@b.com" })).toEqual({
      ok: false,
      campo: "creditoNome",
      problema: "inadequado",
    });
    expect(lerProposta({ ...BASE, creditoNome: 5 })).toEqual({
      ok: false,
      campo: "creditoNome",
      problema: "forma",
    });
  });

  it("o e-mail da conta não é um campo aceito (chave desconhecida recusa a forma)", () => {
    expect(lerProposta({ ...BASE, email: "a@b.com" })).toEqual({
      ok: false,
      campo: "forma",
      problema: "forma",
    });
  });
});

describe("os textos do crédito", () => {
  it("a linha da ficha: com nome, o nome; sem nome, `um estudante do Jesus nas Fontes`", () => {
    expect(linhaDeCredito("Maria de Teste")).toBe("Fonte proposta por Maria de Teste");
    expect(linhaDeCredito(null)).toBe("Fonte proposta por um estudante do Jesus nas Fontes");
  });

  it("o nome entra como TEXTO: nenhuma marcação é interpretada nem escapada pelo módulo", () => {
    expect(linhaDeCredito("<b>x</b>")).toBe("Fonte proposta por <b>x</b>");
  });

  it("toda classe de problema do nome tem mensagem, sem repetir o valor", () => {
    for (const p of ["vazio", "longo", "caractere", "forma", "inadequado"] as const) {
      const m = mensagemDeCampo("creditoNome", p, "proposta");
      expect(m.length).toBeGreaterThan(10);
    }
    expect(mensagemDeCampo("creditoNome", "longo", "proposta")).toContain(
      String(LIMITES.creditoNomeMax),
    );
    expect(mensagemDeCampo("creditoNome", "vazio", "proposta")).toContain("crédito");
  });
});

describe("a frase do aviso de privacidade", () => {
  it("está PUBLICADA (decisão do dono, 10/12/2026) na seção 'guardamos', na versão 2, com a mudança registrada", () => {
    const secoes = secoesDoAviso({
      responsavel: "Responsável de teste",
      contato: "contato@exemplo.invalid",
    });
    expect(secoes.length).toBe(7);
    const guardamos = secoes.find((s) => s.id === "guardamos");
    expect(guardamos?.paragrafos.length).toBe(3);
    const frase = guardamos?.paragrafos[2] ?? "";
    expect(frase).toMatch(/retirar o crédito/);
    expect(frase).toMatch(/e-mail nunca aparece/);
    expect(frase).toMatch(/apagar a conta também retira o seu nome/);
    expect(textoDoAviso(secoes)).toContain(frase);
    // Controle negativo: nenhuma OUTRA seção fala do crédito.
    for (const s of secoes.filter((x) => x.id !== "guardamos")) {
      expect(s.paragrafos.join(" ")).not.toContain("crédito");
    }
    expect(hashDoAviso(secoes)).toMatch(/^[0-9a-f]{64}$/);
    // O texto mudou, então a versão subiu e quem consentiu a anterior vê o que mudou.
    expect(VERSAO_AVISO).toBe("2");
    expect(MUDANCAS_DO_AVISO["2"]?.length).toBeGreaterThan(0);
  });
});
