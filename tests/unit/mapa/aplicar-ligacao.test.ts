import { describe, expect, it } from "vitest";
import {
  chaveNatural,
  decidir,
  type LigacaoNoBanco,
  type LinhaDeLigacao,
} from "../../../scripts/mapa/aplicar-ligacao";

// A regra que protege o trabalho do Admin (plano 03-18, D-06, T-03-29): FUNÇÃO PURA, sem banco. A carga lê a linha DENTRO da
// transação, sob a trava, e só então pergunta a `decidir`. A mesma função serve às Ligações inferidas do plano 29.

const LINHA: LinhaDeLigacao = {
  tipo: "referencia_cruzada",
  a_inicio: 40001001,
  a_fim: 40001001,
  b_tipo: "passagem",
  b_id: null,
  b_inicio: 45001003,
  b_fim: 45001003,
  origem: "extraida",
  conjunto_ou_metodo: "openbible-referencias",
  versao_do_dado: "2026-11-23",
  votos: 27,
  evento_id: null,
  exibir: true,
};

const noBanco = (estado: LigacaoNoBanco["estado_revisao"], sobre: Partial<LinhaDeLigacao> = {}) =>
  ({ ...LINHA, ...sobre, id: "id-1", estado_revisao: estado }) satisfies LigacaoNoBanco;

describe("decidir: a tabela de verdade dos quatro estados", () => {
  it("sem linha no banco: inserir", () => {
    expect(decidir(null, LINHA)).toEqual({ acao: "inserir" });
  });

  describe("nao_revisada", () => {
    it("tudo igual: nada", () => {
      expect(decidir(noBanco("nao_revisada"), LINHA)).toEqual({ acao: "nada" });
    });

    it.each([
      ["votos", { votos: 30 }],
      ["versao_do_dado", { versao_do_dado: "2026-12-01" }],
      ["exibir", { exibir: false }],
      ["evento_id", { evento_id: "249" }],
      ["votos que passou a nulo", { votos: null }],
    ] as const)("%s diferente: atualizar por inteiro", (_nome, sobre) => {
      expect(decidir(noBanco("nao_revisada"), { ...LINHA, ...sobre })).toEqual({
        acao: "atualizar",
        escopo: "completo",
      });
    });
  });

  describe("confirmada: só metadado, nunca `exibir` nem estado", () => {
    it("tudo igual: nada", () => {
      expect(decidir(noBanco("confirmada"), LINHA)).toEqual({ acao: "nada" });
    });

    it.each([
      ["votos", { votos: 30 }],
      ["versao_do_dado", { versao_do_dado: "2026-12-01" }],
      ["evento_id", { evento_id: "249" }],
    ] as const)("%s diferente: atualizar só o metadado", (_nome, sobre) => {
      expect(decidir(noBanco("confirmada"), { ...LINHA, ...sobre })).toEqual({
        acao: "atualizar",
        escopo: "metadado",
      });
    });

    it("`exibir` diferente sozinho NÃO é motivo de escrita: o Admin decidiu o que se vê", () => {
      // A carga calculou `exibir = false` (o limiar subiu), mas o Admin confirmou: a linha segue como está.
      expect(decidir(noBanco("confirmada", { exibir: true }), { ...LINHA, exibir: false })).toEqual(
        { acao: "nada" },
      );
    });

    it("`exibir` e votos diferentes: o escopo continua sendo só o metadado", () => {
      expect(
        decidir(noBanco("confirmada", { exibir: true }), { ...LINHA, exibir: false, votos: 99 }),
      ).toEqual({ acao: "atualizar", escopo: "metadado" });
    });
  });

  describe("removida e corrigida: sempre conflito com o id, qualquer que seja a linha nova", () => {
    for (const estado of ["removida", "corrigida"] as const) {
      it(`${estado} com a linha igual: conflito`, () => {
        expect(decidir(noBanco(estado), LINHA)).toEqual({ acao: "conflito", id: "id-1" });
      });

      it(`${estado} com tudo diferente: conflito (nunca atualiza, nunca ressuscita)`, () => {
        const outra = {
          ...LINHA,
          votos: 99,
          versao_do_dado: "x",
          exibir: !LINHA.exibir,
          b_inicio: 1001001,
          b_fim: 1001001,
          evento_id: "7",
        };
        expect(decidir(noBanco(estado, { exibir: false }), outra)).toEqual({
          acao: "conflito",
          id: "id-1",
        });
      });
    }
  });

  it("estado fora dos quatro reprova alto (nunca cai no `nada`)", () => {
    const estranha = noBanco("nao_revisada");
    (estranha as { estado_revisao: string }).estado_revisao = "ressuscitada";
    expect(() => decidir(estranha, LINHA)).toThrow(/estado de revisão/);
  });

  it("a decisão não muda o que recebe (é pura)", () => {
    const existente = noBanco("removida", { exibir: false });
    const copia = structuredClone(existente);
    const linha = structuredClone(LINHA);
    decidir(existente, linha);
    expect(existente).toEqual(copia);
    expect(linha).toEqual(LINHA);
  });
});

describe("chaveNatural", () => {
  it("é um sha256 em hexadecimal, determinístico", () => {
    const k = chaveNatural(LINHA);
    expect(k).toMatch(/^[0-9a-f]{64}$/);
    expect(chaveNatural({ ...LINHA })).toBe(k);
  });

  it("não depende do que a revisão ou a carga atualizam (votos, versão, evento, exibir, origem)", () => {
    const k = chaveNatural(LINHA);
    expect(
      chaveNatural({ ...LINHA, votos: 1, versao_do_dado: "z", evento_id: "9", exibir: false }),
    ).toBe(k);
    expect(chaveNatural({ ...LINHA, origem: "inferida" })).toBe(k);
  });

  it.each([
    ["tipo", { tipo: "paralela" }],
    ["a_inicio", { a_inicio: 40001002 }],
    ["a_fim", { a_fim: 40001002 }],
    ["b_tipo", { b_tipo: "pessoa", b_id: "x" }],
    ["b_inicio", { b_inicio: 45001004 }],
    ["b_fim", { b_fim: 45001004 }],
    ["conjunto_ou_metodo", { conjunto_ou_metodo: "theographic" }],
  ] as const)("muda com %s", (_nome, sobre) => {
    expect(chaveNatural({ ...LINHA, ...sobre })).not.toBe(chaveNatural(LINHA));
  });

  it("não tem ambiguidade de delimitador: `x|y` e `x`+`y` são chaves diferentes", () => {
    const base = { ...LINHA, b_tipo: "pessoa" as const, b_inicio: null, b_fim: null };
    const a = chaveNatural({ ...base, b_id: "ab", conjunto_ou_metodo: "c" });
    const b = chaveNatural({ ...base, b_id: "a", conjunto_ou_metodo: "bc" });
    expect(a).not.toBe(b);
  });

  it("nulo e texto vazio não se confundem", () => {
    const base = { ...LINHA, b_tipo: "pessoa" as const, b_inicio: null, b_fim: null };
    expect(chaveNatural({ ...base, b_id: null })).not.toBe(chaveNatural({ ...base, b_id: "" }));
  });
});
