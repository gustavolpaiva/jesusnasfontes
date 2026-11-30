import { describe, expect, it } from "vitest";
import { deEndereco, formaCanonica, paraEndereco } from "@/modules/mapa/endereco-da-passagem";
import { chave, LIVROS } from "@/modules/referencias";

// Contrato do endereço canônico de Passagem (plano 03-30; 03-UI-SPEC "Rotas e papéis", D-20):
// {livro}-{capítulo}.{versículo} com intervalo por traço, sem espaço, dois-pontos nem acento.
// A abreviatura de cada livro vem da tabela de livros do parser, nunca digitada aqui; o limite
// de 150 versículos e a existência do texto são da rota (plano 41) e não entram neste teste.

describe("deEndereco: os endereços do UI-SPEC", () => {
  it("mt-14.13-21: versículos 13 a 21 do capítulo 14 de Mateus", () => {
    expect(deEndereco("mt-14.13-21")).toEqual({
      inicio: 40014013,
      fim: 40014021,
      canonico: "mt-14.13-21",
    });
  });

  it("mt-3.13-4.11: cruza capítulo (o trecho depois do traço traz ponto)", () => {
    expect(deEndereco("mt-3.13-4.11")).toEqual({
      inicio: 40003013,
      fim: 40004011,
      canonico: "mt-3.13-4.11",
    });
  });

  it("mt-14: o capítulo inteiro, do versículo 1 ao maior versículo do capítulo", () => {
    // O "VER_MAX do capítulo" é o espaço de chaves que a tabela de livros declara
    // (ultimoVersiculo): Mateus 14 termina no versículo 36.
    expect(deEndereco("mt-14")).toEqual({
      inicio: 40014001,
      fim: 40014036,
      canonico: "mt-14",
    });
  });

  it("mt-14.13: o versículo único", () => {
    expect(deEndereco("mt-14.13")).toEqual({
      inicio: 40014013,
      fim: 40014013,
      canonico: "mt-14.13",
    });
  });

  it("Mt-14.13-21 e mt-14.13-021 são válidos mas não canônicos: devolvem a forma para o 308", () => {
    expect(deEndereco("Mt-14.13-21")).toEqual({
      inicio: 40014013,
      fim: 40014021,
      canonico: "mt-14.13-21",
    });
    expect(deEndereco("mt-14.13-021")).toEqual({
      inicio: 40014013,
      fim: 40014021,
      canonico: "mt-14.13-21",
    });
    expect(deEndereco("MT-014")?.canonico).toBe("mt-14");
    expect(deEndereco("mt-14.1-36")?.canonico).toBe("mt-14");
    expect(deEndereco("mt-14.13-13")?.canonico).toBe("mt-14.13");
  });
});

describe("paraEndereco: a inversa", () => {
  it("versículos 13 a 21 do capítulo 14", () => {
    expect(paraEndereco(40014013, 40014021)).toBe("mt-14.13-21");
  });

  it("cruza capítulo", () => {
    expect(paraEndereco(40003013, 40004011)).toBe("mt-3.13-4.11");
  });

  it("capítulo inteiro", () => {
    expect(paraEndereco(40014001, 40014036)).toBe("mt-14");
  });

  it("versículo único", () => {
    expect(paraEndereco(40014013, 40014013)).toBe("mt-14.13");
  });

  it("intervalo que cruza livro não tem endereço", () => {
    expect(paraEndereco(40014013, 43003016)).toBeNull();
  });

  it("versículo fora do espaço de chaves do capítulo não tem endereço", () => {
    expect(paraEndereco(40014999, 40014999)).toBeNull();
  });

  it("chave inválida não tem endereço", () => {
    expect(paraEndereco(0, 40014013)).toBeNull();
    expect(paraEndereco(40014013.5, 40014021)).toBeNull();
  });
});

describe("formaCanonica", () => {
  it("maiúsculas e zeros à esquerda viram a forma canônica", () => {
    expect(formaCanonica("Mt-14.13-21")).toBe("mt-14.13-21");
    expect(formaCanonica("mt-14.13-021")).toBe("mt-14.13-21");
    expect(formaCanonica("MT-014")).toBe("mt-14");
  });

  it("o que deEndereco recusa, formaCanonica recusa", () => {
    expect(formaCanonica("xx-1")).toBeNull();
    expect(formaCanonica("mt 14")).toBeNull();
  });

  it("a forma canônica é idempotente", () => {
    expect(formaCanonica("mt-14.13-21")).toBe("mt-14.13-21");
    expect(formaCanonica("mt-14")).toBe("mt-14");
  });
});

describe("os sete casos null (nunca ecoam o parâmetro)", () => {
  it("1. livro desconhecido (a forma do livro é fechada: o nome por extenso não é endereço)", () => {
    expect(deEndereco("xx-1")).toBeNull();
    expect(deEndereco("mateus-14")).toBeNull();
  });

  it("2. capítulo zero", () => {
    expect(deEndereco("mt-0")).toBeNull();
    expect(deEndereco("mt-0.1")).toBeNull();
  });

  it("3. versículo zero", () => {
    expect(deEndereco("mt-14.0")).toBeNull();
    expect(deEndereco("mt-1.0-2")).toBeNull();
  });

  it("4. fim antes do início", () => {
    expect(deEndereco("mt-14.21-13")).toBeNull();
    expect(deEndereco("mt-4.11-3.13")).toBeNull();
  });

  it("5. traço sem fim", () => {
    expect(deEndereco("mt-14.13-")).toBeNull();
    expect(deEndereco("mt-14-")).toBeNull();
  });

  it("6. caractere fora de [a-z0-9.-] depois de minúsculas", () => {
    expect(deEndereco("mt 14")).toBeNull();
    expect(deEndereco("mt:14.13")).toBeNull();
    expect(deEndereco("mt_14")).toBeNull();
    expect(deEndereco("jó-1.1")).toBeNull();
  });

  it("7. mais de 200 caracteres", () => {
    expect(deEndereco(`mt-14.${"1".repeat(200)}`)).toBeNull();
  });
});

describe("ida e volta com a chave canônica", () => {
  // Park–Miller com semente fixa: as 500 chaves sorteadas e os intervalos de até 30 versículos
  // são os mesmos em toda execução (a semente é a data do plano).
  let semente = 20261129;
  const sorteio = (): number => {
    semente = (semente * 48271) % 2147483647;
    return semente / 2147483647;
  };

  it("deEndereco(paraEndereco(x)) devolve x para 500 chaves sorteadas", () => {
    let conferidos = 0;
    while (conferidos < 500) {
      const livro = LIVROS[Math.floor(sorteio() * LIVROS.length)];
      if (livro === undefined) continue;
      const capitulo = 1 + Math.floor(sorteio() * livro.capitulos);
      const maiorDoCapitulo = livro.ultimoVersiculo[capitulo - 1];
      if (maiorDoCapitulo === undefined) continue;
      const versiculo = 1 + Math.floor(sorteio() * maiorDoCapitulo);
      const inicio = chave(livro.numero, capitulo, versiculo);

      // até 30 versículos além do início, andando capítulos quando precisa, sem sair do livro
      let resta = Math.floor(sorteio() * 30);
      let capFim = capitulo;
      let verFim = versiculo;
      while (resta > 0) {
        const maior = livro.ultimoVersiculo[capFim - 1] ?? 0;
        const cabe = maior - verFim;
        if (resta <= cabe) {
          verFim += resta;
          resta = 0;
        } else if (capFim < livro.capitulos) {
          resta -= cabe + 1;
          capFim += 1;
          verFim = 1;
        } else {
          verFim = maior; // chega ao fim do livro: o intervalo para aqui
          resta = 0;
        }
      }
      const fim = chave(livro.numero, capFim, verFim);

      const endereco = paraEndereco(inicio, fim);
      expect(endereco, `chaves ${inicio}–${fim} (${livro.nome})`).not.toBeNull();
      const volta = deEndereco(endereco ?? "");
      expect(volta, `endereço ${endereco ?? ""} de ${livro.nome}`).toEqual({
        inicio,
        fim,
        canonico: endereco,
      });
      expect(formaCanonica(endereco ?? "")).toBe(endereco);
      conferidos += 1;
    }
    expect(conferidos).toBe(500);
  });

  it("a abreviatura de cada um dos 66 livros é única e cada uma resolve o seu livro", () => {
    const formas = new Set<string>();
    for (const livro of LIVROS) {
      const unico = chave(livro.numero, 1, 1);
      const endereco = paraEndereco(unico, unico);
      expect(endereco, livro.nome).not.toBeNull();
      const forma = (endereco ?? "").split("-")[0] ?? "";
      expect(
        formas.has(forma),
        `"${forma}" já foi usada por outro livro antes de ${livro.nome}`,
      ).toBe(false);
      formas.add(forma);
      expect(deEndereco(endereco ?? ""), `${livro.nome} → ${endereco ?? ""}`).toEqual({
        inicio: unico,
        fim: unico,
        canonico: endereco,
      });
    }
    expect(LIVROS.length).toBe(66);
    expect(formas.size).toBe(66);
  });

  it("Jó e João não dividem forma: a tabela resolve na ordem, sem acento", () => {
    // Jó (livro 18) não tem abreviatura na tabela e fica com o nome sem acento ("jo"); João
    // (livro 43) cede a forma curta e fica com o nome sem acento ("joao"). As 66 formas seguem
    // únicas e o título da tela sempre diz o livro por extenso, então nada se confunde em
    // silêncio.
    expect(paraEndereco(18001001, 18001001)).toBe("jo-1.1");
    expect(paraEndereco(43001001, 43001001)).toBe("joao-1.1");
    expect(deEndereco("jo-1.1")).toEqual({ inicio: 18001001, fim: 18001001, canonico: "jo-1.1" });
    expect(deEndereco("joao-1.1")).toEqual({
      inicio: 43001001,
      fim: 43001001,
      canonico: "joao-1.1",
    });
  });
});
