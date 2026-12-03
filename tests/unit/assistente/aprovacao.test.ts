import { describe, expect, it } from "vitest";
import {
  chaveDaAprovacao,
  descreverRecusa,
  type EntradaDeAprovacao,
  esquemaDaAprovacao,
  esquemaDaEntradaDeAprovacao,
  MAXIMO_DA_METRICA,
  MAXIMO_DE_APROVACOES,
  MAXIMO_DE_METRICAS,
} from "@/modules/assistente/aprovacao";

// Esquema estrito do atestado público (plano 04-23b, ASST-13, T-04-64, T-04-66). Os formatos são os que a função do banco
// `assistente_registrar_aprovacao` (0050) aceita: o que aqui passa, lá passa. Nada aqui é pergunta de Estudante: as "frases longas"
// são texto genérico escrito para o teste.

const h = (c: string) => c.repeat(64);

const BOA: EntradaDeAprovacao = {
  motor: "cloudflare-workers-ai",
  modelo: "@cf/zai-org/glm-4.7-flash",
  versao_instrucoes: h("a"),
  execucao_sha256: h("b"),
  criterios_commit: "c".repeat(40),
  criterios_sha256: h("d"),
  acervo_identidade: h("e"),
  aprovado: true,
  metricas: { perguntas: 40, corretas: 38, recusadas_sem_fonte: 2, citacoes_forjadas: 0 },
};

function com(mudanca: Record<string, unknown>): unknown {
  return { ...BOA, ...mudanca };
}

function semCampo(campo: string): unknown {
  const copia: Record<string, unknown> = { ...BOA };
  delete copia[campo];
  return copia;
}

const FRASE_LONGA =
  "frase longa de teste escrita só para esta prova, sem relação com nenhuma pergunta real de ninguém, com mais de sessenta caracteres";

describe("os limites são os do banco (0050), fixados em número", () => {
  it("32 métricas, 10^12 e 64 aprovações no arquivo", () => {
    expect(MAXIMO_DE_METRICAS).toBe(32);
    expect(MAXIMO_DA_METRICA).toBe(1_000_000_000_000);
    expect(MAXIMO_DE_APROVACOES).toBe(64);
  });
});

describe("esquemaDaEntradaDeAprovacao: o que aceita", () => {
  it("aceita o atestado completo e devolve os mesmos valores", () => {
    const lido = esquemaDaEntradaDeAprovacao.parse(BOA);
    expect(lido).toEqual(BOA);
  });

  it("aceita commit de critérios de 64 hexadecimais (repositório sha256)", () => {
    expect(esquemaDaEntradaDeAprovacao.safeParse(com({ criterios_commit: h("1") })).success).toBe(
      true,
    );
  });

  it("aceita métricas vazias, zero e o teto de 10^12", () => {
    expect(esquemaDaEntradaDeAprovacao.safeParse(com({ metricas: {} })).success).toBe(true);
    expect(esquemaDaEntradaDeAprovacao.safeParse(com({ metricas: { n: 0 } })).success).toBe(true);
    expect(
      esquemaDaEntradaDeAprovacao.safeParse(com({ metricas: { n: MAXIMO_DA_METRICA } })).success,
    ).toBe(true);
  });

  it("aceita 32 métricas e a chave de 60 caracteres", () => {
    const trinta_e_duas = Object.fromEntries(
      Array.from({ length: MAXIMO_DE_METRICAS }, (_, i) => [`m${i}`, i]),
    );
    expect(esquemaDaEntradaDeAprovacao.safeParse(com({ metricas: trinta_e_duas })).success).toBe(
      true,
    );
    expect(
      esquemaDaEntradaDeAprovacao.safeParse(com({ metricas: { [`a${"b".repeat(59)}`]: 1 } }))
        .success,
    ).toBe(true);
  });

  it("aceita motor de 80 e modelo de 200 caracteres (os limites do banco)", () => {
    expect(
      esquemaDaEntradaDeAprovacao.safeParse(com({ motor: "a".repeat(80), modelo: "m".repeat(200) }))
        .success,
    ).toBe(true);
  });
});

describe("esquemaDaEntradaDeAprovacao: o que recusa (T-04-64, T-04-66)", () => {
  it("recusa campo extra, qualquer que seja o nome ou o valor", () => {
    for (const extra of [
      { pergunta: FRASE_LONGA },
      { resposta: "x" },
      { estudante: "u" },
      { caminho: "/pasta/privada/execucao.json" },
      { execucao: {} },
      { comentario: null },
    ]) {
      expect(esquemaDaEntradaDeAprovacao.safeParse(com(extra)).success).toBe(false);
    }
  });

  it("recusa cada campo ausente", () => {
    for (const campo of Object.keys(BOA)) {
      expect(esquemaDaEntradaDeAprovacao.safeParse(semCampo(campo)).success).toBe(false);
    }
  });

  it("recusa `aprovado` que não seja exatamente true", () => {
    for (const valor of [false, "true", 1, null, undefined, "sim"]) {
      expect(esquemaDaEntradaDeAprovacao.safeParse(com({ aprovado: valor })).success).toBe(false);
    }
  });

  it("recusa hash fora do formato em cada campo de hash", () => {
    const ruins = [
      "a".repeat(63),
      "a".repeat(65),
      "A".repeat(64),
      `${"a".repeat(63)}g`,
      `${"a".repeat(63)} `,
      `${"a".repeat(64)}\n`,
      ` ${"a".repeat(63)}`,
      "",
      `sha256:${"a".repeat(64)}`,
    ];
    for (const campo of [
      "versao_instrucoes",
      "execucao_sha256",
      "criterios_sha256",
      "acervo_identidade",
    ]) {
      for (const ruim of ruins) {
        expect(esquemaDaEntradaDeAprovacao.safeParse(com({ [campo]: ruim })).success).toBe(false);
      }
      expect(esquemaDaEntradaDeAprovacao.safeParse(com({ [campo]: 7 })).success).toBe(false);
    }
  });

  it("recusa commit de critérios abreviado, maiúsculo ou de tamanho entre 40 e 64", () => {
    for (const ruim of [
      "c".repeat(7),
      "c".repeat(39),
      "c".repeat(41),
      "c".repeat(63),
      "c".repeat(65),
      "C".repeat(40),
      `${"c".repeat(39)}z`,
      `${"c".repeat(40)}\n`,
      "HEAD",
      "main",
      "",
    ]) {
      expect(esquemaDaEntradaDeAprovacao.safeParse(com({ criterios_commit: ruim })).success).toBe(
        false,
      );
    }
  });

  it("recusa motor fora do formato", () => {
    for (const ruim of [
      "",
      "Cloudflare",
      "cloudflare workers",
      "cloudflare_workers",
      "a".repeat(81),
      "motor\n",
      "motor/x",
      "mótor",
    ]) {
      expect(esquemaDaEntradaDeAprovacao.safeParse(com({ motor: ruim })).success).toBe(false);
    }
  });

  it("recusa modelo vazio, com espaço, com quebra de linha, com acento ou de mais de 200", () => {
    for (const ruim of [
      "",
      "modelo com espaço",
      " modelo",
      "modelo ",
      "modelo\n",
      "modelo\t",
      "modélo",
      "m".repeat(201),
      FRASE_LONGA,
    ]) {
      expect(esquemaDaEntradaDeAprovacao.safeParse(com({ modelo: ruim })).success).toBe(false);
    }
  });

  it("recusa métrica negativa, acima de 10^12, não finita e não numérica", () => {
    for (const ruim of [
      -1,
      -0.0001,
      MAXIMO_DA_METRICA + 1,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.NEGATIVE_INFINITY,
      "3",
      FRASE_LONGA,
      "",
      true,
      null,
      undefined,
      [1],
      { n: 1 },
    ]) {
      expect(esquemaDaEntradaDeAprovacao.safeParse(com({ metricas: { n: ruim } })).success).toBe(
        false,
      );
    }
  });

  it("recusa texto de pergunta em QUALQUER campo de métrica (valor longo ou chave longa)", () => {
    expect(
      esquemaDaEntradaDeAprovacao.safeParse(com({ metricas: { perguntas: FRASE_LONGA } })).success,
    ).toBe(false);
    expect(
      esquemaDaEntradaDeAprovacao.safeParse(com({ metricas: { [FRASE_LONGA]: 1 } })).success,
    ).toBe(false);
    expect(
      esquemaDaEntradaDeAprovacao.safeParse(com({ metricas: { [`a${"b".repeat(60)}`]: 1 } }))
        .success,
    ).toBe(false);
  });

  it("recusa chave de métrica fora do formato", () => {
    for (const ruim of ["", "1n", "N", "nome-com-hifen", "com espaco", "acentuação", "_n", "n\n"]) {
      expect(esquemaDaEntradaDeAprovacao.safeParse(com({ metricas: { [ruim]: 1 } })).success).toBe(
        false,
      );
    }
  });

  it("recusa mais de 32 métricas", () => {
    const trinta_e_tres = Object.fromEntries(
      Array.from({ length: MAXIMO_DE_METRICAS + 1 }, (_, i) => [`m${i}`, i]),
    );
    expect(esquemaDaEntradaDeAprovacao.safeParse(com({ metricas: trinta_e_tres })).success).toBe(
      false,
    );
  });

  it("recusa métricas que não são objeto", () => {
    for (const ruim of [null, [], [1, 2], "x", 3, true, undefined]) {
      expect(esquemaDaEntradaDeAprovacao.safeParse(com({ metricas: ruim })).success).toBe(false);
    }
  });

  it("recusa métricas que são objeto não simples, com getter ou com chave símbolo", () => {
    class ComCampos {
      perguntas = 40;
    }
    const comGetter = {
      get perguntas() {
        return 40;
      },
    };
    const comSimbolo = { perguntas: 40, [Symbol("s")]: 1 };
    for (const ruim of [new Date(0), new Map(), new ComCampos(), comGetter, comSimbolo]) {
      expect(esquemaDaEntradaDeAprovacao.safeParse(com({ metricas: ruim })).success).toBe(false);
    }
    // controle positivo: o mesmo conteúdo, como objeto simples, passa
    expect(
      esquemaDaEntradaDeAprovacao.safeParse(com({ metricas: { perguntas: 40 } })).success,
    ).toBe(true);
    // objeto sem protótipo (o que `Object.create(null)` devolve) é simples
    const semPrototipo = Object.assign(Object.create(null), { perguntas: 40 });
    expect(esquemaDaEntradaDeAprovacao.safeParse(com({ metricas: semPrototipo })).success).toBe(
      true,
    );
  });

  it("recusa a chave `__proto__` vinda de JSON (nunca vira protótipo nem passa)", () => {
    const vindoDeJson = JSON.parse(`{"__proto__": 1, "perguntas": 40}`);
    expect(esquemaDaEntradaDeAprovacao.safeParse(com({ metricas: vindoDeJson })).success).toBe(
      false,
    );
    expect(({} as Record<string, unknown>).perguntas).toBeUndefined();
  });

  it("recusa o que não é objeto", () => {
    for (const ruim of [null, undefined, "x", 3, [], true]) {
      expect(esquemaDaEntradaDeAprovacao.safeParse(ruim).success).toBe(false);
    }
  });
});

describe("esquemaDaAprovacao: o arquivo inteiro", () => {
  it("aceita a lista vazia e a lista com uma e com várias aprovações", () => {
    expect(esquemaDaAprovacao.safeParse([]).success).toBe(true);
    expect(esquemaDaAprovacao.safeParse([BOA]).success).toBe(true);
    const outraVersao = { ...BOA, versao_instrucoes: h("f") };
    const outroModelo = { ...BOA, modelo: "@cf/google/gemma-4-26b-a4b-it" };
    expect(esquemaDaAprovacao.safeParse([BOA, outraVersao, outroModelo]).success).toBe(true);
  });

  it("recusa o que não é lista (objeto solto, null, texto)", () => {
    for (const ruim of [BOA, { aprovacoes: [BOA] }, null, "[]", 1, undefined]) {
      expect(esquemaDaAprovacao.safeParse(ruim).success).toBe(false);
    }
  });

  it("recusa uma entrada ruim no meio da lista e aponta o índice dela", () => {
    const resultado = esquemaDaAprovacao.safeParse([
      BOA,
      { ...BOA, versao_instrucoes: h("f"), aprovado: false },
    ]);
    expect(resultado.success).toBe(false);
    if (!resultado.success) {
      expect(resultado.error.issues.some((i) => i.path[0] === 1)).toBe(true);
    }
  });

  it("recusa o mesmo triplete duas vezes, mesmo com hashes diferentes", () => {
    const repetida = { ...BOA, execucao_sha256: h("9"), acervo_identidade: h("8") };
    const resultado = esquemaDaAprovacao.safeParse([BOA, repetida]);
    expect(resultado.success).toBe(false);
    if (!resultado.success) {
      expect(resultado.error.issues.some((i) => i.path[0] === 1)).toBe(true);
    }
  });

  it("não confunde tripletes que diferem só em um dos três campos (controle positivo)", () => {
    const base = [
      BOA,
      { ...BOA, motor: "outro-motor" },
      { ...BOA, modelo: "@cf/outro/modelo" },
      { ...BOA, versao_instrucoes: h("0") },
    ];
    expect(esquemaDaAprovacao.safeParse(base).success).toBe(true);
  });

  it("recusa mais de MAXIMO_DE_APROVACOES entradas e aceita exatamente o máximo", () => {
    const lista = (n: number) =>
      Array.from({ length: n }, (_, i) => ({
        ...BOA,
        versao_instrucoes: i.toString(16).padStart(64, "0"),
      }));
    expect(esquemaDaAprovacao.safeParse(lista(MAXIMO_DE_APROVACOES)).success).toBe(true);
    expect(esquemaDaAprovacao.safeParse(lista(MAXIMO_DE_APROVACOES + 1)).success).toBe(false);
  });

  it("a mensagem de erro nunca repete o valor recebido (sentinela)", () => {
    const sentinela = "SENTINELA-DE-TESTE-NAO-REPETIR";
    const resultado = esquemaDaAprovacao.safeParse([
      { ...BOA, motor: sentinela, modelo: sentinela, metricas: { [sentinela]: sentinela } },
    ]);
    expect(resultado.success).toBe(false);
    if (!resultado.success) {
      expect(JSON.stringify(resultado.error.issues)).not.toContain(sentinela);
    }
  });
});

describe("descreverRecusa: mostrar uma recusa sem repetir o que veio no arquivo", () => {
  const SENTINELA = "SENTINELA-DE-TESTE-NAO-REPETIR";

  it("não traz o nome de campo extra, a chave de métrica nem nenhum valor", () => {
    const resultado = esquemaDaAprovacao.safeParse([
      {
        ...BOA,
        [SENTINELA]: SENTINELA,
        motor: SENTINELA,
        metricas: { [SENTINELA.toLowerCase()]: SENTINELA },
      },
    ]);
    expect(resultado.success).toBe(false);
    if (!resultado.success) {
      const texto = descreverRecusa(resultado.error).join("\n");
      expect(texto).not.toContain(SENTINELA);
      expect(texto).not.toContain(SENTINELA.toLowerCase());
      // controle positivo: o texto existe e nomeia os campos do próprio esquema
      expect(texto).toContain("[0].motor");
      expect(texto).toContain("[0].metricas");
      expect(texto).toContain("campo desconhecido");
    }
  });

  it("o erro cru do zod TRAZ o nome do campo extra: por isso o helper existe (controle do instrumento)", () => {
    const resultado = esquemaDaAprovacao.safeParse([{ ...BOA, [SENTINELA]: 1 }]);
    expect(resultado.success).toBe(false);
    if (!resultado.success) {
      expect(JSON.stringify(resultado.error.issues)).toContain(SENTINELA);
    }
  });
});

describe("chaveDaAprovacao", () => {
  it("é igual para o mesmo triplete e diferente a cada campo, com caixa e espaço contando", () => {
    const outraExecucao = { ...BOA, execucao_sha256: h("9") };
    expect(chaveDaAprovacao(BOA)).toBe(chaveDaAprovacao(outraExecucao));
    const base = chaveDaAprovacao(BOA);
    expect(chaveDaAprovacao({ ...BOA, motor: "outro" })).not.toBe(base);
    expect(chaveDaAprovacao({ ...BOA, modelo: BOA.modelo.toUpperCase() })).not.toBe(base);
    expect(chaveDaAprovacao({ ...BOA, versao_instrucoes: h("0") })).not.toBe(base);
  });

  it("não deixa a fronteira entre campos criar colisão", () => {
    const a = chaveDaAprovacao({ motor: "ab", modelo: "c", versao_instrucoes: h("1") });
    const b = chaveDaAprovacao({ motor: "a", modelo: "bc", versao_instrucoes: h("1") });
    expect(a).not.toBe(b);
  });
});
