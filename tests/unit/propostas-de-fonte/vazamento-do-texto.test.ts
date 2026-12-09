import { describe, expect, it } from "vitest";
import { vazou } from "../../support/vazamento-do-texto";

// Plano 05-33a (módulo r3): o detector de vazamento dos testes do módulo compara sem caixa e em NFC, e tem controle positivo de cada
// transformação (um detector que nunca acusa não prova que nada vazou).

describe("vazou: detector de vazamento por caixa e normalização", () => {
  it("acusa a forma literal", () => {
    expect(
      vazou("falha com CANARIO-MOTIVO-NAO-PODE-VAZAR agora", "CANARIO-MOTIVO-NAO-PODE-VAZAR"),
    ).toBe(true);
  });
  it("acusa a outra caixa (controle positivo da caixa)", () => {
    expect(vazou("falha com canario-motivo-nao-pode-vazar", "CANARIO-MOTIVO-NAO-PODE-VAZAR")).toBe(
      true,
    );
  });
  it("acusa a outra forma Unicode: NFD no texto, NFC no valor, e o inverso (controle positivo da normalização)", () => {
    expect(vazou("Cafe\u0301", "Caf\u00e9")).toBe(true);
    expect(vazou("Caf\u00e9", "Cafe\u0301")).toBe(true);
    expect(vazou("CAFE\u0301", "caf\u00e9")).toBe(true);
  });
  it("acusa dentro de objeto serializável, inclusive com aspas escapadas", () => {
    expect(vazou({ a: [{ b: 'diz "Oi" ao CANARIO' }] }, 'diz "oi" ao canario')).toBe(true);
  });
  it("acusa codificado na URL (em qualquer caixa) e sem a pontuação (controle positivo das duas formas)", () => {
    expect(vazou("GET /?q=CANARIO-MOTIVO%2DNAO", "CANARIO-MOTIVO-NAO")).toBe(true);
    expect(
      vazou(
        `GET /?q=${encodeURIComponent("motivo secreto: sim/não").toUpperCase()}`,
        "motivo secreto: sim/não",
      ),
    ).toBe(true);
    expect(vazou("canario motivo nao pode vazar", "CANARIO-MOTIVO-NAO-PODE-VAZAR")).toBe(true);
    expect(vazou("canariomotivonaopodevazar", "CANARIO-MOTIVO-NAO-PODE-VAZAR")).toBe(true);
  });
  it("valor curto só vale por caixa e codificação; o esqueleto não casa palavra comum", () => {
    expect(vazou("o gato a b c", "a-b")).toBe(false);
    expect(vazou("A-B", "a-b")).toBe(true);
  });
  it("um `%` solto no texto não esconde o vazamento codificado depois dele (controle positivo)", () => {
    expect(vazou("100% GET /?q=CANARIO-Cafe%CC%81-secreto", "CANARIO-Caf\u00e9-secreto")).toBe(
      true,
    );
    expect(vazou("100% GET /?q=limpo", "CANARIO-Caf\u00e9-secreto")).toBe(false);
  });
  it("chave e valor legítimos de um objeto não se juntam num esqueleto só (controle negativo), e o valor vazado numa folha é acusado", () => {
    expect(vazou({ motivo: "falha" }, "motivo-falha")).toBe(false);
    expect(vazou({ erro: { detalhe: "motivo falha" } }, "motivo-falha")).toBe(true);
  });
  it("olha cada CHAVE em separado, em qualquer profundidade (Codex MEDIA, instrumentos delta 7beba44)", () => {
    const v = "CANARIO-MOTIVO-SECRETO";
    // chave com espaço no lugar do hífen
    expect(vazou({ "CANARIO MOTIVO SECRETO": "falha" }, v)).toBe(true);
    // chave aninhada
    expect(vazou({ a: { b: { "canario motivo secreto": 1 } } }, v)).toBe(true);
    // chave em array de objetos
    expect(vazou({ itens: [{ ok: 1 }, { "Canario.Motivo.Secreto": "x" }] }, v)).toBe(true);
    // chave codificada (URL) e com NFD
    expect(vazou({ [encodeURIComponent("CANARIO MOTIVO SECRETO")]: "falha" }, v)).toBe(true);
    expect(vazou([{ "Café Segredo Total": 1 }], "CAFÉ-SEGREDO-TOTAL")).toBe(true);
    // chave com escape de JSON (aspas) e literal
    expect(vazou({ 'diz "CANARIO-MOTIVO-SECRETO"': 1 }, v)).toBe(true);
    expect(vazou({ [v]: 1 }, v)).toBe(true);
    // controles negativos: valor sem canário; "falha" sozinho; chave + valor legítimos não se juntam
    expect(vazou({ "outra chave": "falha" }, v)).toBe(false);
    expect(vazou({ "CANARIO MOTIVO": "SECRETO" }, v)).toBe(false);
    expect(vazou({ itens: [{ "motivo secreto": "x" }] }, v)).toBe(false);
    expect(vazou({ a: "falha" }, "falha-falha")).toBe(false);
  });
  it("06-47: acusa o valor com TODOS os caracteres escapados (\\uXXXX e \\xNN), literal ou em objeto, e não acusa o escape de outro valor", () => {
    const v = "pessoa-teste@exemplo.invalid";
    const tudoEscapado = [...v]
      .map((c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`)
      .join("");
    expect(vazou(`erro ${tudoEscapado} fim`, v)).toBe(true);
    expect(vazou({ mensagem: tudoEscapado }, v)).toBe(true);
    expect(vazou(`x ${[...v].map((c) => `\\x${c.charCodeAt(0).toString(16)}`).join("")}`, v)).toBe(
      true,
    );
    // Só o `@` escapado, o resto literal.
    expect(vazou(v.replace("@", "\\u0040"), v)).toBe(true);
    // Controle negativo: o escape de OUTRO endereço não é este.
    const outro = [...`outra-pessoa@exemplo.invalid`]
      .map((c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`)
      .join("");
    expect(vazou(outro, v)).toBe(false);
  });
  it("não acusa o que não está lá, e nulo ou indefinido não quebram", () => {
    expect(vazou("nada a ver", "CANARIO-X")).toBe(false);
    expect(vazou(undefined, "CANARIO-X")).toBe(false);
    expect(vazou(null, "CANARIO-X")).toBe(false);
  });
});
