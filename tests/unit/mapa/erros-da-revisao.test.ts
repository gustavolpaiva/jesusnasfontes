import { describe, expect, it } from "vitest";
import {
  type CodigoDoErro,
  classificarFalhaDeChamada,
  codigoDoMotivo,
  lerPassagemDeDestino,
  mensagemDoErro,
  semPalavraDeAbertura,
} from "@/modules/mapa/erros-da-revisao";
import { FILA } from "@/modules/mapa/textos";

// Os erros de ato da fila de revisão (plano 03-47; UI-SPEC tela 7, "Erros de ato"): cada código que as Server Actions
// do plano 37 devolvem (mais o offline, que é do navegador) tem a mensagem e a ação do contrato. Nenhum deles muda estado.

describe("mensagemDoErro: os seis códigos do contrato", () => {
  it("segundo fator vencido: erro, com a ação de confirmar o segundo fator", () => {
    const m = mensagemDoErro("segundo_fator");
    expect(m.tipo).toBe("erro");
    expect(m.texto).toBe(
      "Erro. Sua verificação em duas etapas venceu. Confirme de novo para revisar a ligação.",
    );
    expect(m.acao).toBe("Confirmar o segundo fator");
  });

  it("a ligação mudou depois de aberta: aviso, nada foi alterado, recarregar a fila", () => {
    const m = mensagemDoErro("mudou");
    expect(m.tipo).toBe("aviso");
    expect(m.texto).toBe(
      "Atenção. Esta ligação mudou depois que você a abriu. Nada foi alterado. Recarregue a fila.",
    );
    expect(m.acao).toBe("Recarregar a fila");
  });

  it("revisão mais recente: aviso, também recarregar a fila", () => {
    const m = mensagemDoErro("revisao_mais_recente");
    expect(m.tipo).toBe("aviso");
    expect(m.texto).toContain("Esta ligação já tem uma revisão mais recente. Nada foi alterado.");
    expect(m.acao).toBe("Recarregar a fila");
  });

  it("falha de servidor: erro, tentar de novo", () => {
    const m = mensagemDoErro("falha");
    expect(m.tipo).toBe("erro");
    expect(m.texto).toBe("Erro. Não conseguimos salvar a revisão. Tente de novo.");
    expect(m.acao).toBe("Tentar de novo");
  });

  it("pedido inválido: a mesma frase do servidor, sem detalhe do que o navegador mandou", () => {
    const m = mensagemDoErro("invalido");
    expect(m.tipo).toBe("erro");
    expect(m.texto).toBe(mensagemDoErro("falha").texto);
    expect(m.acao).toBe("Tentar de novo");
  });

  it("offline: erro sem ação, no texto do contrato", () => {
    const m = mensagemDoErro("offline");
    expect(m.tipo).toBe("erro");
    expect(m.texto).toBe("Sem conexão. Tente de novo quando a conexão voltar.");
    expect(m.acao).toBeNull();
  });

  it("as frases vêm do contrato de copy (FILA), não de texto repetido aqui", () => {
    expect(mensagemDoErro("segundo_fator").texto).toBe(FILA.segundoFatorVencido);
    expect(mensagemDoErro("mudou").texto).toBe(FILA.mudouDepoisDeAberta);
    expect(mensagemDoErro("revisao_mais_recente").texto).toBe(FILA.revisaoMaisRecente);
    expect(mensagemDoErro("falha").texto).toBe(FILA.erroDeServidor);
  });

  it("o `corpo` é o texto sem a palavra de abertura, para o StatusMessage não a repetir", () => {
    for (const codigo of [
      "segundo_fator",
      "mudou",
      "revisao_mais_recente",
      "falha",
      "invalido",
    ] satisfies CodigoDoErro[]) {
      const m = mensagemDoErro(codigo);
      expect(m.corpo).not.toMatch(/^(Erro|Atenção|Feito)\./);
      expect(m.texto.endsWith(m.corpo)).toBe(true);
    }
    // O offline não abre com palavra do StatusMessage: o corpo é o texto inteiro.
    expect(mensagemDoErro("offline").corpo).toBe(mensagemDoErro("offline").texto);
  });

  it("nenhuma mensagem tem ponto de exclamação nem repete texto do banco", () => {
    for (const codigo of [
      "segundo_fator",
      "mudou",
      "revisao_mais_recente",
      "falha",
      "invalido",
      "offline",
    ] satisfies CodigoDoErro[]) {
      expect(mensagemDoErro(codigo).texto).not.toContain("!");
    }
  });
});

describe("semPalavraDeAbertura", () => {
  it("tira só a primeira palavra do StatusMessage", () => {
    expect(semPalavraDeAbertura("Erro. Falhou. Tente de novo.")).toBe("Falhou. Tente de novo.");
    expect(semPalavraDeAbertura("Atenção. Mudou.")).toBe("Mudou.");
    expect(semPalavraDeAbertura("Feito. Ligação removida.")).toBe("Ligação removida.");
    expect(semPalavraDeAbertura("Sem conexão. Tente.")).toBe("Sem conexão. Tente.");
  });
});

describe("codigoDoMotivo: o motivo da ação vira o código da mensagem", () => {
  it("cobre os cinco motivos que as ações devolvem", () => {
    expect(codigoDoMotivo("segundo-fator")).toBe("segundo_fator");
    expect(codigoDoMotivo("mudou")).toBe("mudou");
    expect(codigoDoMotivo("revisao-mais-recente")).toBe("revisao_mais_recente");
    expect(codigoDoMotivo("invalido")).toBe("invalido");
    expect(codigoDoMotivo("servidor")).toBe("falha");
  });
});

describe("classificarFalhaDeChamada: a chamada nem chegou ao servidor", () => {
  it("sem conexão é offline, qualquer que seja o erro", () => {
    expect(classificarFalhaDeChamada(new Error("x"), false)).toBe("offline");
  });
  it("com conexão é falha de servidor", () => {
    expect(classificarFalhaDeChamada(new Error("x"), true)).toBe("falha");
  });
  it("sinal de navegação do Next sobe: não vira mensagem", () => {
    expect(classificarFalhaDeChamada({ digest: "NEXT_REDIRECT;replace;/x" }, true)).toBeNull();
    expect(classificarFalhaDeChamada({ digest: "NEXT_HTTP_ERROR_FALLBACK;404" }, true)).toBeNull();
  });
});

describe("lerPassagemDeDestino: o interpretador de referências do produto", () => {
  it("aceita uma Passagem de um evangelho e devolve as chaves", () => {
    expect(lerPassagemDeDestino("Lc 9:10-17")).toEqual({
      ok: true,
      inicio: 42_009_010,
      fim: 42_009_017,
    });
    expect(lerPassagemDeDestino("  Mt 3:13 a 4:11 ")).toEqual({
      ok: true,
      inicio: 40_003_013,
      fim: 40_004_011,
    });
    // Os limites dos quatro evangelhos.
    expect(lerPassagemDeDestino("Jo 21:25")).toEqual({
      ok: true,
      inicio: 43_021_025,
      fim: 43_021_025,
    });
    expect(lerPassagemDeDestino("Mt 1:1")).toEqual({
      ok: true,
      inicio: 40_001_001,
      fim: 40_001_001,
    });
  });

  it("fora dos evangelhos: a frase do contrato", () => {
    for (const texto of ["Gn 1:1", "At 2:1", "Ap 1:1", "Mal 4:6"]) {
      expect(lerPassagemDeDestino(texto)).toEqual({
        ok: false,
        erro: "Esta Passagem não está nos evangelhos.",
      });
    }
  });

  it("não é uma Passagem: a dica do contrato, sem repetir o que a pessoa digitou", () => {
    for (const texto of ["", "   ", "banana", "Lc 9:99", "Lc 9:10-", "Mt 5:1, Mc 1:1"]) {
      expect(lerPassagemDeDestino(texto)).toEqual({
        ok: false,
        erro: "Escreva uma Passagem como “Lc 9:10-17”.",
      });
    }
  });

  it("não deixa o texto digitado longo demais chegar ao interpretador", () => {
    const r = lerPassagemDeDestino("Lc 9:10-17".padEnd(500, " "));
    // Espaços à direita são aparados: a mesma Passagem vale.
    expect(r.ok).toBe(true);
    expect(lerPassagemDeDestino(`Lc 9:10-17 ${"a".repeat(500)}`).ok).toBe(false);
  });
});
