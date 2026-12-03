import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  GRAMATICA_VERSAO,
  MARCA_DE_CORTE,
  MAX_CARACTERES_DA_PERGUNTA,
  montarMensagens,
  PROMPT_DE_SISTEMA,
} from "@/modules/assistente/instrucoes";
import { LIMIAR_INICIAL } from "@/modules/assistente/limiar";
import { ModeloSemPrecoError, TABELA_DE_NEURONS } from "@/modules/assistente/neurons";
import {
  COMPONENTES_DA_VERSAO,
  calcularVersaoDeInstrucoes,
  type EntradaDaVersao,
  ErroDeVersaoDeInstrucoes,
  FONTE_REAL,
  type FonteDaVersao,
  montarComponentes,
  type ObjetoJson,
} from "@/modules/assistente/versao-de-instrucoes";

// Versão de instruções por hash (plano 04-23b, ASST-13, AD-07, gatilho 5: o hash decide quando um atestado deixa de valer). Os testes
// de mutação mudam UM componente por vez de uma CÓPIA da fonte (a constante real nunca é tocada) e exigem que o hash mude; um teste
// de cobertura exige que a tabela de mutações cubra todos os nomes de `COMPONENTES_DA_VERSAO`. Nada aqui é texto de Estudante.

const GLM = "@cf/zai-org/glm-4.7-flash";
const GEMMA = "@cf/google/gemma-4-26b-a4b-it";
const HEX_64 = /^[0-9a-f]{64}$/;

const ENTRADA: EntradaDaVersao = {
  motor: "cloudflare-workers-ai",
  modelo: GLM,
  parametrosDoMotor: {
    enableThinking: false,
    rejectIfBusy: true,
    campoDeMaxTokens: "max_tokens",
    timeoutMs: 30_000,
  },
  recuperacao: {
    k: 8,
    top: 8,
    kPorBraco: 20,
    bracosLigados: ["lexical", "vetor"],
    limiarDeSimilaridade: null,
  },
};

const base = () => calcularVersaoDeInstrucoes(ENTRADA);

/** Cópia profunda da fonte real, para mutar sem tocar a constante. */
function copiaDaFonte(): {
  promptDeSistema: string;
  gramaticaVersao: number;
  limiar: Record<string, number>;
  tabelaDeNeurons: Record<string, Record<string, number>>;
  montarMensagens: FonteDaVersao["montarMensagens"];
  maxCaracteresDaPergunta: number;
} {
  return {
    promptDeSistema: FONTE_REAL.promptDeSistema,
    gramaticaVersao: FONTE_REAL.gramaticaVersao,
    limiar: { ...FONTE_REAL.limiar },
    tabelaDeNeurons: Object.fromEntries(
      Object.entries(FONTE_REAL.tabelaDeNeurons).map(([modelo, linha]) => [modelo, { ...linha }]),
    ),
    montarMensagens: FONTE_REAL.montarMensagens,
    maxCaracteresDaPergunta: FONTE_REAL.maxCaracteresDaPergunta,
  };
}

/** Soma `delta` a um número que TEM de existir (a mutação nunca vira "ausente" sem querer). */
function somar(objeto: Record<string, number>, chave: string, delta: number): void {
  const atual = objeto[chave];
  if (atual === undefined) throw new Error(`campo ${chave} ausente na fonte copiada`);
  objeto[chave] = atual + delta;
}

function linhaDe(f: ReturnType<typeof copiaDaFonte>, modelo: string): Record<string, number> {
  const linha = f.tabelaDeNeurons[modelo];
  if (linha === undefined) throw new Error("linha do modelo ausente na fonte copiada");
  return linha;
}

function entradaCom(mudanca: Partial<EntradaDaVersao>): EntradaDaVersao {
  return { ...ENTRADA, ...mudanca };
}

describe("formato e determinismo", () => {
  it("devolve 64 hexadecimais minúsculos", () => {
    expect(base()).toMatch(HEX_64);
  });

  it("é igual em 100 execuções seguidas", () => {
    const primeiro = base();
    for (let i = 0; i < 100; i++) expect(base()).toBe(primeiro);
  });

  it("é igual entre processos (um processo Node separado calcula o mesmo valor)", () => {
    const modulo = fileURLToPath(
      new URL("../../../src/modules/assistente/versao-de-instrucoes.ts", import.meta.url),
    );
    const tsx = fileURLToPath(new URL("../../../node_modules/.bin/tsx", import.meta.url));
    const roteiro = `import { calcularVersaoDeInstrucoes } from ${JSON.stringify(modulo)};
process.stdout.write(calcularVersaoDeInstrucoes(${JSON.stringify(ENTRADA)}));`;
    const saida = execFileSync(tsx, ["--eval", roteiro], { encoding: "utf8", timeout: 25_000 });
    expect(saida).toBe(base());
  });

  it("não depende da ordem das chaves, em nenhum nível", () => {
    const embaralhada: EntradaDaVersao = {
      recuperacao: {
        limiarDeSimilaridade: null,
        bracosLigados: ["lexical", "vetor"],
        kPorBraco: 20,
        top: 8,
        k: 8,
      },
      parametrosDoMotor: {
        timeoutMs: 30_000,
        campoDeMaxTokens: "max_tokens",
        rejectIfBusy: true,
        enableThinking: false,
      },
      modelo: GLM,
      motor: "cloudflare-workers-ai",
    };
    expect(calcularVersaoDeInstrucoes(embaralhada)).toBe(base());
    const aninhadaA = entradaCom({ recuperacao: { x: { a: 1, b: { c: 1, d: 2 } } } });
    const aninhadaB = entradaCom({ recuperacao: { x: { b: { d: 2, c: 1 }, a: 1 } } });
    expect(calcularVersaoDeInstrucoes(aninhadaA)).toBe(calcularVersaoDeInstrucoes(aninhadaB));
  });

  it("a ordem de uma LISTA conta (controle negativo do teste anterior)", () => {
    const a = entradaCom({ recuperacao: { bracosLigados: ["lexical", "vetor"] } });
    const b = entradaCom({ recuperacao: { bracosLigados: ["vetor", "lexical"] } });
    expect(calcularVersaoDeInstrucoes(a)).not.toBe(calcularVersaoDeInstrucoes(b));
  });

  it("não deixa tipo parecido colidir (1 e '1', null e ausente, lista e objeto)", () => {
    const h = (recuperacao: ObjetoJson) => calcularVersaoDeInstrucoes(entradaCom({ recuperacao }));
    const todos = [
      h({ k: 1 }),
      h({ k: "1" }),
      h({ k: null }),
      h({}),
      h({ k: [] }),
      h({ k: {} }),
      h({ k: true }),
      h({ k: 1.5 }),
      h({ k: "1.5" }),
    ];
    expect(new Set(todos).size).toBe(todos.length);
  });

  it("valor conhecido, calculado FORA do módulo (Python, JSON canônico com chaves ordenadas)", () => {
    const fonte: FonteDaVersao = {
      promptDeSistema: 'prompt ç "citado"\n',
      gramaticaVersao: 1,
      limiar: { cobertura: 0.75, minTermos: 3, minTokensCitados: 5 },
      tabelaDeNeurons: {
        "m/x": { entradaPorMilhao: 10, saidaPorMilhao: 20 },
        outro: { entradaPorMilhao: 1, saidaPorMilhao: 2 },
      },
      montarMensagens: () => [
        { papel: "system", conteudo: "s" },
        { papel: "user", conteudo: "u\n" },
      ],
      maxCaracteresDaPergunta: 2000,
    };
    const entrada: EntradaDaVersao = {
      motor: "motor-a",
      modelo: "m/x",
      parametrosDoMotor: { timeoutMs: 30_000, enableThinking: false },
      recuperacao: { k: 8, bracos: ["lexical", "vetor"], limiar: null, aninhado: { b: 1, a: 2 } },
    };
    expect(calcularVersaoDeInstrucoes(entrada, fonte)).toBe(
      "4c5401aafc4650a8e8620a07119554d99ef420ec0c1053c1cc4e3d768ddaa244",
    );
  });
});

describe("a fonte padrão é o código de verdade", () => {
  it("os componentes trazem as constantes reais dos módulos", () => {
    const c = montarComponentes(ENTRADA);
    expect(c.prompt_de_sistema).toBe(PROMPT_DE_SISTEMA);
    expect(c.gramatica_versao).toBe(GRAMATICA_VERSAO);
    expect(c.limiar).toEqual(LIMIAR_INICIAL);
    expect(c.neurons_do_modelo).toEqual(TABELA_DE_NEURONS[GLM]);
    expect(c.modelo).toBe(GLM);
    expect(c.motor).toBe("cloudflare-workers-ai");
    expect(c.parametros_do_motor).toEqual(ENTRADA.parametrosDoMotor);
    expect(c.recuperacao).toEqual(ENTRADA.recuperacao);
    expect(FONTE_REAL.maxCaracteresDaPergunta).toBe(MAX_CARACTERES_DA_PERGUNTA);
    expect(FONTE_REAL.montarMensagens).toBe(montarMensagens);
  });

  it("COMPONENTES_DA_VERSAO é exatamente o conjunto de chaves que entra no hash", () => {
    expect(Object.keys(montarComponentes(ENTRADA)).sort()).toEqual(
      [...COMPONENTES_DA_VERSAO].sort(),
    );
    expect(new Set(COMPONENTES_DA_VERSAO).size).toBe(COMPONENTES_DA_VERSAO.length);
  });

  it("a sonda da montagem cobre o que ela diz cobrir (controle positivo do instrumento)", () => {
    const sonda = montarComponentes(ENTRADA).montagem_das_mensagens as {
      mensagens: { papel: string; conteudo: string }[];
    };
    const tudo = sonda.mensagens.map((m) => m.conteudo).join("\n");
    // instrução repetida depois dos dados
    expect(sonda.mensagens.at(-1)?.conteudo).toContain("Lembrete do sistema");
    // teto de trechos: dez entram na sonda, oito aparecem
    expect(tudo.match(/ABRE FONTE \d+/g)?.length).toBe(8);
    // corte do texto e do Resumo, com a marca
    expect(tudo.split(MARCA_DE_CORTE).length - 1).toBeGreaterThanOrEqual(2);
    // o prompt de sistema vai na primeira mensagem
    expect(sonda.mensagens[0]).toEqual({ papel: "system", conteudo: PROMPT_DE_SISTEMA });
    // empacotamento em mais de uma mensagem de dados
    expect(sonda.mensagens.filter((m) => m.papel === "user").length).toBeGreaterThanOrEqual(2);
  });
});

describe("mutação por componente: mudar QUALQUER um muda o hash", () => {
  const mutacoes: Record<(typeof COMPONENTES_DA_VERSAO)[number], () => string> = {
    prompt_de_sistema: () => {
      const f = copiaDaFonte();
      // um byte só: troca o último caractere
      f.promptDeSistema = `${f.promptDeSistema.slice(0, -1)}!`;
      return calcularVersaoDeInstrucoes(ENTRADA, f);
    },
    gramatica_versao: () => {
      const f = copiaDaFonte();
      f.gramaticaVersao += 1;
      return calcularVersaoDeInstrucoes(ENTRADA, f);
    },
    limiar: () => {
      const f = copiaDaFonte();
      somar(f.limiar, "cobertura", 0.01);
      return calcularVersaoDeInstrucoes(ENTRADA, f);
    },
    neurons_do_modelo: () => {
      const f = copiaDaFonte();
      somar(linhaDe(f, GLM), "saidaPorMilhao", 1);
      return calcularVersaoDeInstrucoes(ENTRADA, f);
    },
    modelo: () => {
      // as duas linhas iguais: só o NOME do modelo muda
      const f = copiaDaFonte();
      f.tabelaDeNeurons[GEMMA] = { ...(f.tabelaDeNeurons[GLM] as Record<string, number>) };
      return calcularVersaoDeInstrucoes(entradaCom({ modelo: GEMMA }), f);
    },
    motor: () => calcularVersaoDeInstrucoes(entradaCom({ motor: "outro-motor" })),
    parametros_do_motor: () =>
      calcularVersaoDeInstrucoes(
        entradaCom({ parametrosDoMotor: { ...ENTRADA.parametrosDoMotor, timeoutMs: 30_001 } }),
      ),
    recuperacao: () =>
      calcularVersaoDeInstrucoes(entradaCom({ recuperacao: { ...ENTRADA.recuperacao, k: 9 } })),
    montagem_das_mensagens: () => {
      const f = copiaDaFonte();
      f.montarMensagens = (e) => {
        const m = [...montarMensagens(e)];
        const ultima = m[m.length - 1];
        if (ultima) m[m.length - 1] = { ...ultima, conteudo: `${ultima.conteudo} ` };
        return m;
      };
      return calcularVersaoDeInstrucoes(ENTRADA, f);
    },
  };

  it("a tabela de mutações cobre todos os componentes e só eles", () => {
    expect(Object.keys(mutacoes).sort()).toEqual([...COMPONENTES_DA_VERSAO].sort());
  });

  it.each(COMPONENTES_DA_VERSAO)("mudar %s muda o hash", (componente) => {
    const mutado = (mutacoes[componente] as () => string)();
    expect(mutado).toMatch(HEX_64);
    expect(mutado).not.toBe(base());
  });

  it("a cópia da fonte, sem mutação, dá o hash real (controle: a cópia não muda nada sozinha)", () => {
    expect(calcularVersaoDeInstrucoes(ENTRADA, copiaDaFonte())).toBe(base());
  });

  it("cada número do limiar muda o hash", () => {
    for (const chave of Object.keys(LIMIAR_INICIAL)) {
      const f = copiaDaFonte();
      f.limiar[chave] = (f.limiar[chave] as number) + 1;
      expect(calcularVersaoDeInstrucoes(ENTRADA, f)).not.toBe(base());
    }
    expect(Object.keys(LIMIAR_INICIAL).length).toBeGreaterThanOrEqual(3);
  });

  it("cada número da linha de preço do modelo muda o hash", () => {
    for (const chave of Object.keys(TABELA_DE_NEURONS[GLM] as object)) {
      const f = copiaDaFonte();
      somar(linhaDe(f, GLM), chave, 1);
      expect(calcularVersaoDeInstrucoes(ENTRADA, f)).not.toBe(base());
    }
  });

  it("cada parâmetro do motor muda o hash, e acrescentar ou tirar um também", () => {
    const parametros = ENTRADA.parametrosDoMotor as Record<string, ObjetoJson[string]>;
    const novos: ObjetoJson[] = [
      { ...parametros, enableThinking: true },
      { ...parametros, rejectIfBusy: false },
      { ...parametros, campoDeMaxTokens: "max_completion_tokens" },
      { ...parametros, timeoutMs: 1_000 },
      { ...parametros, novo: true },
      Object.fromEntries(Object.entries(parametros).filter(([k]) => k !== "rejectIfBusy")),
    ];
    for (const parametrosDoMotor of novos) {
      expect(calcularVersaoDeInstrucoes(entradaCom({ parametrosDoMotor }))).not.toBe(base());
    }
  });

  it("cada valor da configuração de recuperação muda o hash", () => {
    const recuperacao = ENTRADA.recuperacao as Record<string, ObjetoJson[string]>;
    const novos: ObjetoJson[] = [
      { ...recuperacao, k: 9 },
      { ...recuperacao, top: 9 },
      { ...recuperacao, kPorBraco: 21 },
      { ...recuperacao, bracosLigados: ["lexical"] },
      { ...recuperacao, bracosLigados: ["lexical", "vetor", "grafo"] },
      { ...recuperacao, limiarDeSimilaridade: 0.4 },
    ];
    for (const r of novos) {
      expect(calcularVersaoDeInstrucoes(entradaCom({ recuperacao: r }))).not.toBe(base());
    }
  });

  it("o motor e o modelo diferentes dão hashes diferentes entre si", () => {
    const a = calcularVersaoDeInstrucoes(entradaCom({ modelo: GLM }));
    const b = calcularVersaoDeInstrucoes(entradaCom({ modelo: GEMMA }));
    expect(a).not.toBe(b);
  });

  it("controle negativo: a linha de OUTRO modelo e a data da tabela não mudam o hash deste", () => {
    const f = copiaDaFonte();
    somar(linhaDe(f, GEMMA), "entradaPorMilhao", 5);
    f.tabelaDeNeurons["@cf/novo/modelo"] = { entradaPorMilhao: 1, saidaPorMilhao: 1 };
    expect(calcularVersaoDeInstrucoes(ENTRADA, f)).toBe(base());
  });
});

describe("entradas inválidas (texto fixo, sem eco)", () => {
  const SENTINELA = "SENTINELA-DE-TESTE-NAO-REPETIR";

  function erroDe(entrada: EntradaDaVersao): Error {
    try {
      calcularVersaoDeInstrucoes(entrada);
    } catch (e) {
      return e as Error;
    }
    throw new Error("devia ter lançado");
  }

  it("motor fora do formato do atestado", () => {
    for (const motor of ["", "Cloudflare", "com espaço", "a".repeat(81), "motor_x", "motor\n"]) {
      expect(erroDe(entradaCom({ motor }))).toBeInstanceOf(ErroDeVersaoDeInstrucoes);
    }
  });

  it("modelo fora do formato do atestado", () => {
    for (const modelo of ["", "com espaço", "modélo", "m".repeat(201), `${GLM}\n`, ` ${GLM}`]) {
      expect(erroDe(entradaCom({ modelo }))).toBeInstanceOf(Error);
    }
  });

  it("modelo malformado é recusado pelo FORMATO mesmo que haja linha para ele na tabela", () => {
    const f = copiaDaFonte();
    const malformados = [
      "com espaço",
      "m".repeat(201),
      "modélo",
      "com\nquebra",
      `${SENTINELA} com espaço`,
    ];
    for (const modelo of malformados) {
      f.tabelaDeNeurons[modelo] = { entradaPorMilhao: 1, saidaPorMilhao: 1 };
      let erro: unknown;
      try {
        calcularVersaoDeInstrucoes(entradaCom({ modelo }), f);
      } catch (e) {
        erro = e;
      }
      expect(erro).toBeInstanceOf(ErroDeVersaoDeInstrucoes);
      expect((erro as Error).message).toContain("modelo fora do formato");
      expect((erro as Error).message).not.toContain(SENTINELA);
    }
    // controle positivo: com 200 caracteres e linha na tabela, o formato passa
    const limite = "m".repeat(200);
    f.tabelaDeNeurons[limite] = { entradaPorMilhao: 1, saidaPorMilhao: 1 };
    expect(calcularVersaoDeInstrucoes(entradaCom({ modelo: limite }), f)).toMatch(HEX_64);
  });

  it("modelo bem formado mas sem linha na tabela de neurons: ModeloSemPrecoError", () => {
    expect(erroDe(entradaCom({ modelo: "@cf/sem/preco" }))).toBeInstanceOf(ModeloSemPrecoError);
    // o descontinuado também não tem linha, de propósito
    expect(erroDe(entradaCom({ modelo: "@cf/qwen/qwen3-30b-a3b-fp8" }))).toBeInstanceOf(
      ModeloSemPrecoError,
    );
    // nome herdado de Object.prototype não é linha
    expect(erroDe(entradaCom({ modelo: "constructor" }))).toBeInstanceOf(ModeloSemPrecoError);
    expect(erroDe(entradaCom({ modelo: "__proto__" }))).toBeInstanceOf(ModeloSemPrecoError);
  });

  it("parâmetros e recuperação que não são objeto simples", () => {
    const ruins: unknown[] = [
      null,
      undefined,
      [],
      "x",
      3,
      new Date(0),
      new Map(),
      new (class A {})(),
    ];
    for (const ruim of ruins) {
      expect(erroDe(entradaCom({ parametrosDoMotor: ruim as ObjetoJson }))).toBeInstanceOf(
        ErroDeVersaoDeInstrucoes,
      );
      expect(erroDe(entradaCom({ recuperacao: ruim as ObjetoJson }))).toBeInstanceOf(
        ErroDeVersaoDeInstrucoes,
      );
    }
  });

  it("valor que não é JSON dentro da configuração, em qualquer profundidade", () => {
    const ruins: unknown[] = [
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.NEGATIVE_INFINITY,
      undefined,
      () => 1,
      10n,
      Symbol("s"),
      new Date(0),
      new Set([1]),
      /x/,
      [1, undefined],
      // buraco na lista
      // biome-ignore lint/suspicious/noSparseArray: o buraco é o caso testado
      [1, , 3],
    ];
    for (const ruim of ruins) {
      expect(
        erroDe(entradaCom({ recuperacao: { fundo: { lista: [ruim] } } as unknown as ObjetoJson })),
      ).toBeInstanceOf(ErroDeVersaoDeInstrucoes);
      expect(
        erroDe(entradaCom({ parametrosDoMotor: { x: ruim } as unknown as ObjetoJson })),
      ).toBeInstanceOf(ErroDeVersaoDeInstrucoes);
    }
  });

  it("lista com buraco é nomeada como tal", () => {
    // biome-ignore lint/suspicious/noSparseArray: o buraco é o caso testado
    const comBuraco = [1, , 3] as unknown as ObjetoJson[string];
    expect(erroDe(entradaCom({ recuperacao: { l: comBuraco } })).message).toContain("buraco");
  });

  it("propriedade calculada (getter) não executa nem entra", () => {
    let chamado = false;
    const comGetter = {
      get x() {
        chamado = true;
        return 1;
      },
    };
    const erro = erroDe(entradaCom({ recuperacao: comGetter }));
    expect(erro).toBeInstanceOf(ErroDeVersaoDeInstrucoes);
    expect(erro.message).toContain("propriedade calculada");
    expect(chamado).toBe(false);
  });

  it("ciclo e profundidade absurda reprovam em vez de estourar a pilha", () => {
    const ciclo: Record<string, unknown> = {};
    ciclo.eu = ciclo;
    expect(erroDe(entradaCom({ recuperacao: ciclo as ObjetoJson }))).toBeInstanceOf(
      ErroDeVersaoDeInstrucoes,
    );
    let fundo: unknown = 1;
    for (let i = 0; i < 100; i++) fundo = { a: fundo };
    expect(erroDe(entradaCom({ recuperacao: fundo as ObjetoJson }))).toBeInstanceOf(
      ErroDeVersaoDeInstrucoes,
    );
  });

  it("objeto sem protótipo (vindo de JSON.parse com __proto__ próprio) é aceito e entra no hash", () => {
    const vindoDeJson = JSON.parse('{"__proto__": 1, "k": 8}') as ObjetoJson;
    const sem = calcularVersaoDeInstrucoes(entradaCom({ recuperacao: { k: 8 } }));
    const com = calcularVersaoDeInstrucoes(entradaCom({ recuperacao: vindoDeJson }));
    expect(com).not.toBe(sem);
  });

  it("nenhuma mensagem de erro repete o valor recebido", () => {
    const textos: string[] = [];
    const tentativas: EntradaDaVersao[] = [
      entradaCom({ motor: SENTINELA }),
      entradaCom({ modelo: SENTINELA }),
      entradaCom({ modelo: `${SENTINELA}/modelo` }),
      entradaCom({ parametrosDoMotor: { [SENTINELA]: Number.NaN } }),
      entradaCom({ recuperacao: { [SENTINELA]: undefined } as unknown as ObjetoJson }),
      entradaCom({ recuperacao: SENTINELA as unknown as ObjetoJson }),
    ];
    for (const t of tentativas) textos.push(erroDe(t).message);
    expect(textos.length).toBe(tentativas.length);
    for (const texto of textos) expect(texto).not.toContain(SENTINELA);
  });
});
