import { describe, expect, it } from "vitest";
import { fundirRrf } from "@/modules/assistente/fusao";

// Fusão por Reciprocal Rank Fusion (plano 04-20, ASST-01; pesquisa 04, Seção B): função PURA sobre listas de
// identificadores, sem peso ad hoc, sem banco, sem rede. A ordem vem da pontuação 1/(k + posição); o empate decide
// pela ordem do primeiro braço em que o identificador apareceu e, depois, pelo identificador. Tudo determinístico:
// a mesma entrada dá sempre a mesma saída. Valor sintético.

describe("fundirRrf: a pontuação decide e o exemplo do plano sai exato", () => {
  it('fundirRrf([["a","b","c"],["c","a","d"]]) com k 60 dá a ordem a, c, b, d', () => {
    // a: 1/61 + 1/62; c: 1/63 + 1/61; a > c. b e d empatam em 1/62: b apareceu no braço 1, d só no 2.
    expect(
      fundirRrf([
        ["a", "b", "c"],
        ["c", "a", "d"],
      ]),
    ).toEqual(["a", "c", "b", "d"]);
  });

  it("os padrões são k 60 e limite 8: chamada sem os dois é igual à chamada explícita", () => {
    const listas = [
      ["a", "b", "c"],
      ["c", "a", "d"],
      ["d", "b"],
    ] as const;
    expect(fundirRrf(listas)).toEqual(fundirRrf(listas, 60, 8));
  });

  it("o k padrão vale mesmo contra k 0 (b soma dois braços e supera a, que só tem o primeiro lugar)", () => {
    // k > 0: b (1/(k+2) + 1/(k+1)) > a (1/(k+1)). Com k 0 haveria empate e o desempate por identificador inverteria.
    expect(
      fundirRrf([
        ["a", "b"],
        ["c", "b"],
      ]),
    ).toEqual(["b", "a", "c"]);
  });

  it("braço vazio devolve os do outro na ordem; todos vazios (ou nenhuma lista) devolvem vazio", () => {
    expect(fundirRrf([[], ["x", "y", "z"]])).toEqual(["x", "y", "z"]);
    expect(fundirRrf([["x", "y"], []])).toEqual(["x", "y"]);
    expect(fundirRrf([[], []])).toEqual([]);
    expect(fundirRrf([])).toEqual([]);
  });

  it("o limite corta: explícito 2 e o padrão 8", () => {
    expect(fundirRrf([["a", "b", "c", "d"]], 60, 2)).toEqual(["a", "b"]);
    const dez = ["a", "b", "c", "d", "e", "f", "g", "h", "i", "j"];
    const saida = fundirRrf([dez]);
    expect(saida).toHaveLength(8);
    expect(saida).toEqual(dez.slice(0, 8));
  });

  it("id repetido NA MESMA lista conta uma vez, pela primeira posição", () => {
    // a (só 1/61) perde para b (1/63 + 1/61). Se a repetição contasse, a faria 1/61 + 1/62 e ganharia.
    expect(fundirRrf([["a", "a", "b"], ["b"]])).toEqual(["b", "a"]);
  });

  it("id repetido numa lista longa não muda a pontuação do primeiro lugar", () => {
    // "a" nas posições 1 e 4 do braço 1: vale 1/61 (a posição 4 é o mesmo achado, ignorada) e 1/62 do braço 2.
    // a: 1/61 + 1/62; z: 1/61; x: 1/62; y: 1/63.
    expect(
      fundirRrf([
        ["a", "x", "y", "a"],
        ["z", "a"],
      ]),
    ).toEqual(["a", "z", "x", "y"]);
  });
});

describe("fundirRrf: o empate segue a regra declarada", () => {
  it("empate de pontuação com o mesmo primeiro braço decide pelo identificador", () => {
    // a: 1/62 + 1/61; b: 1/61 + 1/62. Empate exato; os dois aparecem primeiro no braço 1: a < b.
    expect(
      fundirRrf([
        ["b", "a"],
        ["a", "b"],
      ]),
    ).toEqual(["a", "b"]);
  });

  it("empate entre braços distintos decide pela ordem do braço em que cada um apareceu primeiro", () => {
    // b e a com 1/61 cada: b apareceu no braço 1, a só no 2.
    expect(fundirRrf([["b"], ["a"]])).toEqual(["b", "a"]);
    expect(fundirRrf([["q"], ["p"], ["p"]])).toEqual(["p", "q"]);
  });

  it("o desempate não depende da ordem de inserção do Map: mesma entrada, mesma saída, 100 execuções", () => {
    const listas = [["b", "a", "d"], ["d", "c", "a"], ["c", "b"], [], ["e", "a", "e"]] as const;
    const primeira = fundirRrf(listas);
    expect(primeira).toEqual(fundirRrf(listas));
    for (let i = 0; i < 100; i++) {
      expect(fundirRrf(listas)).toEqual(primeira);
    }
    // embaralhar os BRAÇOS muda quem apareceu primeiro em qual braço (o empate sente); a saída continua estável
    const outraOrdem = [
      ["d", "c", "a"],
      ["b", "a", "d"],
      ["c", "b"],
      ["e", "a", "e"],
    ] as const;
    for (let i = 0; i < 100; i++) {
      expect(fundirRrf(outraOrdem)).toEqual(fundirRrf(outraOrdem));
    }
  });
});
