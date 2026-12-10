import { describe, expect, it } from "vitest";
import { TIPOS_DE_NO } from "../../../src/modules/mapa/consultas";
import {
  lerMarca,
  lerPrefill,
  linkDeInformarErro,
  rotaDaMarca,
  TIPOS_DE_NO_DA_MARCA,
  tokenDaMarca,
} from "../../../src/modules/retornos/marca";

// "Informar um erro": a marca de conteúdo é um token fechado; o que vem da URL só vale se casar a forma e é ignorado, em silêncio, se não.

describe("lista de tipos de nó", () => {
  it("é a mesma de mapa/consultas", () => {
    expect([...TIPOS_DE_NO_DA_MARCA]).toEqual([...TIPOS_DE_NO]);
  });
});

describe("lerMarca", () => {
  it("aceita as três formas válidas", () => {
    expect(lerMarca("passagem:mt-5.1-12")).toEqual({ alvo: "passagem", id: "mt-5.1-12" });
    expect(lerMarca("ficha:uma-obra-2")).toEqual({ alvo: "ficha", id: "uma-obra-2" });
    expect(lerMarca("mapa:pessoa/jesus")).toEqual({ alvo: "mapa", tipo: "pessoa", id: "jesus" });
  });

  it("recusa forma fora da lista fechada", () => {
    for (const ruim of [
      "",
      ":",
      "site:abc",
      "passagem:",
      "passagem:Mt 5",
      "passagem:mt-5.1-12 ",
      "passagem:zz-1",
      "ficha:Maiusculo",
      "ficha:a--b",
      "ficha:../x",
      "mapa:pessoa",
      "mapa:pessoa/",
      "mapa:outro/jesus",
      "mapa:pessoa/J esus",
      "mapa:pessoa/a/b",
      "https://exemplo.com/x",
      "//exemplo.com",
      "javascript:alert(1)",
      "<script>alert(1)</script>",
      "ficha:" + "a".repeat(200),
    ]) {
      expect(lerMarca(ruim), ruim).toBeNull();
    }
    for (const naoTexto of [null, undefined, 3, {}, ["ficha:x"]])
      expect(lerMarca(naoTexto)).toBeNull();
  });

  it("passagem só vale na forma canônica", () => {
    expect(lerMarca("passagem:mt-05.01-12")).toBeNull();
    expect(lerMarca("passagem:MT-5.1-12")).toBeNull();
  });
});

describe("rotaDaMarca e token", () => {
  it("monta só rota interna", () => {
    expect(rotaDaMarca("passagem:mt-5.1-12")).toBe("/passagem/mt-5.1-12");
    expect(rotaDaMarca("ficha:uma-obra")).toBe("/acervo/uma-obra");
    expect(rotaDaMarca("mapa:lugar/belem")).toBe("/mapa/no/lugar/belem");
    expect(rotaDaMarca("https://exemplo.com")).toBeNull();
    expect(rotaDaMarca("texto livre da pessoa")).toBeNull();
    expect(rotaDaMarca(null)).toBeNull();
  });

  it("o token faz ida e volta", () => {
    for (const t of ["passagem:mt-5.1-12", "ficha:uma-obra", "mapa:tema/graca"]) {
      const m = lerMarca(t);
      expect(m && tokenDaMarca(m)).toBe(t);
    }
  });

  it("o link de informar erro é interno e codifica o token", () => {
    const href = linkDeInformarErro({ alvo: "mapa", tipo: "pessoa", id: "jesus" });
    expect(href).toBe("/retornos/enviar?tipo=correcao&alvo=mapa&ref=mapa%3Apessoa%2Fjesus");
  });
});

describe("lerPrefill", () => {
  it("lê tipo, alvo e marca válidos; a marca fixa o alvo", () => {
    expect(lerPrefill({ tipo: "correcao", alvo: "site", ref: "ficha:uma-obra" })).toEqual({
      tipo: "correcao",
      alvo: "ficha",
      marca: { alvo: "ficha", id: "uma-obra" },
    });
  });

  it("ignora valor fora da lista, repetido ou de forma errada, campo a campo", () => {
    expect(lerPrefill({ tipo: "xx", alvo: "yy", ref: "zz" })).toEqual({});
    expect(lerPrefill({ tipo: ["correcao", "ajuste"], alvo: ["mapa"], ref: ["ficha:a"] })).toEqual(
      {},
    );
    expect(lerPrefill({ tipo: "ajuste", alvo: "yy", ref: "zz" })).toEqual({ tipo: "ajuste" });
    expect(lerPrefill({})).toEqual({});
  });

  it("ignora texto, HTML e URL na referência", () => {
    for (const ref of [
      "<img src=x onerror=alert(1)>",
      "https://mal.example/x",
      "//mal.example",
      "ficha:uma-obra‮",
      "ficha:uma-obra\n",
      " ficha:uma-obra",
      "ficha:uma-obra ",
      "a".repeat(5000),
    ]) {
      expect(lerPrefill({ tipo: "correcao", ref }), ref).toEqual({ tipo: "correcao" });
    }
  });

  it("não ecoa nada fora da lista: o resultado só tem chaves e valores da lista fechada", () => {
    const r = lerPrefill({ tipo: "correcao", alvo: "passagem", ref: "passagem:mt-5.1-12", x: "y" });
    expect(Object.keys(r).sort()).toEqual(["alvo", "marca", "tipo"]);
  });
});
