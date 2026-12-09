import { describe, expect, it } from "vitest";
import {
  DESTINO_PADRAO,
  destinoDepoisDoSegundoFator,
  enderecoDoSegundoFator,
  PREFIXOS_DE_RETORNO,
  ROTAS_DE_RETORNO,
  retornoSeguro,
} from "@/modules/identidade/retorno-segundo-fator";

// O retorno do segundo fator é entrada não confiável (T-02-47): lista fechada de prefixo e forma estrita do resto.

describe("retornoSeguro", () => {
  it("controle positivo: o caminho de uma ficha é aceito", () => {
    expect(retornoSeguro("/admin/acervo/fichas/obra-de-teste")).toBe(
      "/admin/acervo/fichas/obra-de-teste",
    );
    expect(retornoSeguro("/admin/acervo/fichas/obra.de_teste~1")).not.toBeNull();
  });

  it.each([
    ["endereço externo", "https://externo.invalid/pego"],
    ["sem esquema, com duas barras", "//externo.invalid/pego"],
    ["barra dupla depois do prefixo", "/admin/acervo/fichas//externo.invalid"],
    ["fora da lista de prefixos", "/admin/convites"],
    ["a administração inteira", "/admin"],
    ["o prefixo sem a ficha", "/admin/acervo/fichas/"],
    ["a fila sem barra final", "/admin/acervo/fichas"],
    ["subcaminho", "/admin/acervo/fichas/a/b"],
    ["voltar um nível", "/admin/acervo/fichas/.."],
    ["ponto", "/admin/acervo/fichas/."],
    ["volta escondida", "/admin/acervo/fichas/../../convites"],
    ["barra invertida", "/admin/acervo/fichas/a\\b"],
    ["porcentagem", "/admin/acervo/fichas/%2e%2e"],
    ["consulta", "/admin/acervo/fichas/a?x=1"],
    ["âncora", "/admin/acervo/fichas/a#x"],
    ["dois-pontos", "/admin/acervo/fichas/javascript:alert(1)"],
    ["espaço", "/admin/acervo/fichas/a b"],
    ["quebra de linha", "/admin/acervo/fichas/a\nb"],
    ["maiúsculas", "/admin/acervo/fichas/ABC"],
    ["não ASCII", "/admin/acervo/fichas/ação"],
    ["resto longo demais", `/admin/acervo/fichas/${"a".repeat(161)}`],
    ["vazio", ""],
  ])("recusa %s", (_nome, valor) => {
    expect(retornoSeguro(valor)).toBeNull();
  });

  it("recusa o que não é texto", () => {
    for (const v of [null, undefined, 3, {}, ["/admin/acervo/fichas/a"], new File([], "a")])
      expect(retornoSeguro(v)).toBeNull();
  });

  it("a lista de prefixos é fechada e só tem caminhos internos de administração", () => {
    expect(PREFIXOS_DE_RETORNO).toEqual(["/admin/acervo/fichas/"]);
    for (const p of PREFIXOS_DE_RETORNO) {
      expect(p.startsWith("/admin/")).toBe(true);
      expect(p.endsWith("/")).toBe(true);
    }
  });
});

describe("fila de retornos do Admin (plano 06-17)", () => {
  it("aceita só o caminho exato e o segundo fator volta a ele", () => {
    expect(retornoSeguro("/admin/retornos")).toBe("/admin/retornos");
    expect(enderecoDoSegundoFator("/admin/segundo-fator", "/admin/retornos")).toBe(
      `/admin/segundo-fator?retorno=${encodeURIComponent("/admin/retornos")}`,
    );
    expect(destinoDepoisDoSegundoFator("/admin/retornos")).toBe("/admin/retornos");
  });

  it.each([
    ["subcaminho", "/admin/retornos/x"],
    ["barra final", "/admin/retornos/"],
    ["prefixo parecido", "/admin/retornosx"],
    ["barra dupla", "//admin/retornos"],
    ["consulta", "/admin/retornos?filtro=acatados"],
    ["âncora", "/admin/retornos#x"],
    ["maiúsculas", "/admin/RETORNOS"],
    ["externo com o mesmo final", "https://externo.invalid/admin/retornos"],
    ["barra invertida", "/admin\\retornos"],
  ])("recusa %s", (_nome, valor) => {
    expect(retornoSeguro(valor)).toBeNull();
    expect(destinoDepoisDoSegundoFator(valor)).toBe(DESTINO_PADRAO);
  });
});

describe("chave do cadastro aberto e moderação (plano 06-31)", () => {
  it("controle positivo: as duas telas voltam, a moderação também com cada filtro conhecido", () => {
    for (const v of [
      "/admin/cadastro-aberto",
      "/admin/cadastros",
      "/admin/cadastros?filtro=aguardando",
      "/admin/cadastros?filtro=aprovadas",
      "/admin/cadastros?filtro=recusadas",
    ]) {
      expect(retornoSeguro(v)).toBe(v);
      expect(destinoDepoisDoSegundoFator(v)).toBe(v);
    }
    expect(
      enderecoDoSegundoFator("/admin/segundo-fator", "/admin/cadastros?filtro=aprovadas"),
    ).toBe(
      `/admin/segundo-fator?retorno=${encodeURIComponent("/admin/cadastros?filtro=aprovadas")}`,
    );
  });

  it.each([
    ["convites por volta escondida", "/admin/cadastros/../convites"],
    ["subcaminho de cadastros", "/admin/cadastros/x"],
    ["barra final de cadastros", "/admin/cadastros/"],
    ["filtro desconhecido", "/admin/cadastros?filtro=todos"],
    ["filtro vazio", "/admin/cadastros?filtro="],
    ["filtro com resto", "/admin/cadastros?filtro=aprovadas&ver=1"],
    ["filtro com prefixo extra", "/admin/cadastros?x=1&filtro=aprovadas"],
    ["filtro em maiúsculas", "/admin/cadastros?filtro=APROVADAS"],
    ["âncora", "/admin/cadastros?filtro=aprovadas#x"],
    ["chave com barra final", "/admin/cadastro-aberto/"],
    ["chave com consulta", "/admin/cadastro-aberto?filtro=aprovadas"],
    ["chave com subcaminho", "/admin/cadastro-aberto/x"],
    ["prefixo parecido", "/admin/cadastro-abertox"],
    ["externo", "https://externo.invalid/admin/cadastro-aberto"],
    ["externo com filtro", "https://externo.invalid/admin/cadastros?filtro=aprovadas"],
    ["barra dupla", "//admin/cadastros"],
  ])("recusa %s", (_nome, valor) => {
    expect(retornoSeguro(valor)).toBeNull();
    expect(destinoDepoisDoSegundoFator(valor)).toBe(DESTINO_PADRAO);
  });
});

describe("rotas exatas (plano 02-21)", () => {
  it("a lista de graus propostos, a fila de revisão do Mapa e o painel do Assistente são aceitos, e só eles", () => {
    expect(ROTAS_DE_RETORNO).toEqual([
      "/admin/acervo/graus",
      "/admin/mapa/revisao",
      "/admin/assistente",
      "/admin/acervo/propostas",
      "/admin/retornos",
      "/admin/cadastro-aberto",
      "/admin/cadastros",
    ]);
    expect(retornoSeguro("/admin/assistente")).toBe("/admin/assistente");
    expect(retornoSeguro("/admin/acervo/propostas")).toBe("/admin/acervo/propostas");
    for (const v of [
      "/admin/acervo/propostas/",
      "/admin/acervo/propostas/a",
      "/admin/acervo/propostas?filtro=aprovadas",
      "/admin/acervo/propostas#x",
      "/admin/acervo/propostasx",
      "https://externo.invalid/admin/acervo/propostas",
      "//admin/acervo/propostas",
    ])
      expect(retornoSeguro(v)).toBeNull();
    for (const v of [
      "/admin/assistente/",
      "/admin/assistente/a",
      "/admin/assistente?ate=1",
      "/admin/assistente#x",
      "/admin/assistentex",
      "https://externo.invalid/admin/assistente",
      "//admin/assistente",
    ])
      expect(retornoSeguro(v)).toBeNull();
    expect(retornoSeguro("/admin/acervo/graus")).toBe("/admin/acervo/graus");
    expect(retornoSeguro("/admin/mapa/revisao")).toBe("/admin/mapa/revisao");
  });

  it.each([
    ["barra final", "/admin/mapa/revisao/"],
    ["subcaminho", "/admin/mapa/revisao/a"],
    ["consulta", "/admin/mapa/revisao?estado=todas"],
    ["âncora", "/admin/mapa/revisao#x"],
    ["maiúsculas", "/admin/mapa/REVISAO"],
    ["prefixo parecido", "/admin/mapa/revisaox"],
    ["externo com o mesmo final", "https://externo.invalid/admin/mapa/revisao"],
    ["barra dupla", "//admin/mapa/revisao"],
  ])("a fila de revisão do Mapa recusa %s", (_nome, valor) => {
    expect(retornoSeguro(valor)).toBeNull();
  });

  it("o segundo fator volta à fila de revisão do Mapa", () => {
    expect(enderecoDoSegundoFator("/admin/segundo-fator", "/admin/mapa/revisao")).toBe(
      `/admin/segundo-fator?retorno=${encodeURIComponent("/admin/mapa/revisao")}`,
    );
    expect(destinoDepoisDoSegundoFator("/admin/mapa/revisao")).toBe("/admin/mapa/revisao");
  });

  it.each([
    ["barra final", "/admin/acervo/graus/"],
    ["subcaminho", "/admin/acervo/graus/a"],
    ["consulta", "/admin/acervo/graus?filtro=todas"],
    ["âncora", "/admin/acervo/graus#x"],
    ["maiúsculas", "/admin/acervo/GRAUS"],
    ["prefixo parecido", "/admin/acervo/grausx"],
    ["externo com o mesmo final", "https://externo.invalid/admin/acervo/graus"],
    ["barra dupla", "//admin/acervo/graus"],
  ])("recusa %s", (_nome, valor) => {
    expect(retornoSeguro(valor)).toBeNull();
  });
});

describe("destino e endereço", () => {
  it("sem retorno aceito o destino é a administração", () => {
    expect(destinoDepoisDoSegundoFator("https://externo.invalid")).toBe("/admin");
    expect(destinoDepoisDoSegundoFator(null)).toBe("/admin");
    expect(destinoDepoisDoSegundoFator("/admin/acervo/fichas/obra")).toBe(
      "/admin/acervo/fichas/obra",
    );
  });
  it("o endereço do segundo fator só leva o retorno aceito, e o leva codificado", () => {
    expect(enderecoDoSegundoFator("/admin/segundo-fator", "/admin/acervo/fichas/obra")).toBe(
      "/admin/segundo-fator?retorno=%2Fadmin%2Facervo%2Ffichas%2Fobra",
    );
    expect(enderecoDoSegundoFator("/admin/segundo-fator", "https://externo.invalid")).toBe(
      "/admin/segundo-fator",
    );
  });
});
