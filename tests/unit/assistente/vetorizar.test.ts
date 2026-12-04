import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { criarAdaptadorDeEmbeddings } from "@/modules/assistente/adaptador-embeddings";
import type { ClasseDeErro } from "@/modules/assistente/porta";
import {
  criarEmbeddingsSimulado,
  MOTIVO_EXCESSO_DE_TOKENS,
  type PortaDeEmbeddings,
} from "@/modules/assistente/porta-embeddings";
import type { ResultadoDaVetorizacao } from "../../../scripts/assistente/vetorizar";
import {
  codigoDeSaida,
  eRecusaDefinitivaPorTamanho,
  executar,
  LIMITE_DE_TOKENS_DO_MODELO,
  lerOpcoes,
  MODELO_DE_EMBEDDINGS,
  MSG_PULADO_SEM_CREDENCIAL,
  MSG_SEM_EMBEDDINGS,
  montarLotesDeVetorizacao,
  USO,
  vetorizarAcervo,
} from "../../../scripts/assistente/vetorizar";
import {
  type CloudflareFicticia,
  cenarioCapacidadeExcedida,
  cenarioEmbeddings1024,
  iniciarCloudflareFicticia,
} from "../../support/cloudflare-ficticia";

const CHAVE = "SENTINELA-chave-NAO-PODE-VAZAR-p0419";
const TEXTO = "texto-sintetico-p0419-nao-imprimir";
const URL_CANARIO = "postgres://jnf_carga:segredo@127.0.0.1:54331/teste";
const CANARIO_TAMANHO = "CANARIO-p0419c-texto-nao-sair";
/** Acima de 8.192 tokens REAIS do serviço (palavras, NÃO caracteres/4). */
const TEXTO_ACIMA_DO_LIMITE_REAL = `${Array.from({ length: LIMITE_DE_TOKENS_DO_MODELO + 8 }, (_, i) => `w${i}`).join(" ")} ${CANARIO_TAMANHO}`;
/** Um token real; estimativa caracteres/4 passa de 8.192 — não pode ser pulo permanente. */
const TEXTO_LONGO_POR_ESTIMATIVA = `${"x".repeat(36_000)} ${CANARIO_TAMANHO}`;
/** 5.500 palavras (< 8.192 palavras; 5.500 * 1.5 = 8.250 tokens conservadores > 8.192). */
const TEXTO_5500_PALAVRAS = `${Array.from({ length: 5_499 }, (_, i) => `w${i}`).join(" ")} ${CANARIO_TAMANHO}`;
/** 5.000 palavras (5.000 * 1.5 = 7.500 < 8.192): 400/422 ainda é configuração, não tamanho. */
const TEXTO_5000_PALAVRAS = `${Array.from({ length: 4_999 }, (_, i) => `w${i}`).join(" ")} ${CANARIO_TAMANHO}`;
/** 30.000 caracteres → entradaEstimada 7.500; bge-m3 cobra 9 neurons (teto 1 não cabe). */
const TEXTO_7500_TOKENS_ESTIMADOS = "x".repeat(30_000);

const tokensReaisDoServico = (texto: string): number =>
  texto
    .trim()
    .split(/\s+/)
    .filter((t) => t.length > 0).length;

function clienteMemoria(itens: readonly { id: string; texto: string; fonte_id: string }[]): {
  query: (sql: string, params?: unknown[]) => Promise<{ rows: unknown[] }>;
  end: () => Promise<void>;
} {
  const porId = new Map(itens.map((i) => [i.id, i]));
  return {
    async query(sql: string, params?: unknown[]) {
      const texto = sql.toLowerCase();
      if (texto.includes("acervo.ambiente")) {
        return { rows: [{ nome: "dev" }] };
      }
      if (texto.includes("fonte_paragrafo p") && texto.includes("left join")) {
        return {
          rows: itens.map((i) => ({
            id: i.id,
            texto: i.texto,
            fonte_id: i.fonte_id,
            sha_gravado: null,
          })),
        };
      }
      if (texto.includes("select texto from acervo.fonte_paragrafo")) {
        const item = porId.get(String(params?.[0]));
        return { rows: item ? [{ texto: item.texto }] : [] };
      }
      return { rows: [] };
    },
    async end() {},
  };
}

function portaQueRecusaPorTamanhoReal(): PortaDeEmbeddings & { chamadas(): number } {
  const inner = criarEmbeddingsSimulado({ id: "sim-p0419c", dimensao: 1024, modelo: "m" });
  let n = 0;
  return {
    id: inner.id,
    modelo: inner.modelo,
    dimensao: inner.dimensao,
    async embutir(textos, sinal) {
      n += 1;
      if (textos.some((t) => tokensReaisDoServico(t) > LIMITE_DE_TOKENS_DO_MODELO)) {
        return {
          ok: false,
          erro: { classe: "pedido_invalido", http: 400, motivo: MOTIVO_EXCESSO_DE_TOKENS },
        };
      }
      return inner.embutir(textos, sinal);
    },
    chamadas: () => n,
  };
}

const MOTOR = (baseUrl: string) => ({
  id: "cloudflare-workers-ai",
  baseUrl,
  modelo: "@cf/zai-org/glm-4.7-flash",
  nomeDaVariavelDaChave: "CLOUDFLARE_API_TOKEN",
  timeoutMs: 5_000,
});

const ambienteCom = (extra: Record<string, string | undefined> = {}) => ({
  CLOUDFLARE_API_TOKEN: CHAVE,
  JNF_E2E: "1",
  ASSISTENTE_MOTORES: JSON.stringify([
    MOTOR("http://127.0.0.1:9/client/v4/accounts/11111111111111111111111111111111/ai/v1"),
  ]),
  ...extra,
});

const completo: ResultadoDaVetorizacao = {
  considerados: 5,
  gravados: 5,
  pulados: 0,
  descartados: 0,
  neuronsUsados: 12,
  restantes: 0,
  parouPor: "completo",
};

let saidas: string[];
const servidores: CloudflareFicticia[] = [];

beforeEach(() => {
  saidas = [];
  for (const metodo of ["log", "info", "warn", "error", "debug"] as const) {
    vi.spyOn(console, metodo).mockImplementation((...args: unknown[]) => {
      saidas.push(args.map(String).join(" "));
    });
  }
});

afterEach(async () => {
  vi.restoreAllMocks();
  for (const s of servidores.splice(0)) await s.parar();
});

function junta(): string {
  return saidas.join("\n");
}

describe("lerOpcoes", () => {
  it("padroes: teto 3000 e lote 32", () => {
    expect(lerOpcoes([])).toEqual({ tetoDeNeurons: 3000, tamanhoDoLote: 32 });
  });

  it("aceita --teto-de-neurons e --lote nos limites", () => {
    expect(lerOpcoes(["--teto-de-neurons", "1", "--lote", "1"])).toEqual({
      tetoDeNeurons: 1,
      tamanhoDoLote: 1,
    });
    expect(lerOpcoes(["--teto-de-neurons", "10000", "--lote", "32"])).toEqual({
      tetoDeNeurons: 10000,
      tamanhoDoLote: 32,
    });
  });

  it("argumento desconhecido ou valor fora da faixa lanca com o uso", () => {
    for (const argv of [
      ["--foo"],
      ["--teto-de-neurons"],
      ["--teto-de-neurons", "0"],
      ["--teto-de-neurons", "10001"],
      ["--teto-de-neurons", "1.5"],
      ["--lote", "0"],
      ["--lote", "33"],
      ["--lote"],
    ] as const) {
      expect(() => lerOpcoes(argv), argv.join(" ")).toThrow(USO);
    }
  });
});

describe("codigoDeSaida", () => {
  it("completo e teto saem 0; provedor sai 3", () => {
    expect(codigoDeSaida({ ...completo, parouPor: "completo" })).toBe(0);
    expect(codigoDeSaida({ ...completo, parouPor: "teto", restantes: 1 })).toBe(0);
    expect(codigoDeSaida({ ...completo, parouPor: "provedor", gravados: 2, restantes: 3 })).toBe(3);
  });

  it("descartado nao e erro: saida 0", () => {
    expect(codigoDeSaida({ ...completo, gravados: 4, descartados: 1 })).toBe(0);
  });
});

describe("montarLotesDeVetorizacao (achado A pos-Codex)", () => {
  it("paragrafo de 36000 caracteres entra na fila, nao e omitido pela estimativa caracteres/4", () => {
    const item = { id: "p-36k", texto: "x".repeat(36_000), fonte_id: "f" };
    const lotes = montarLotesDeVetorizacao([item], 32);
    expect(lotes.flat().map((i) => i.id)).toEqual(["p-36k"]);
    expect(lotes).toHaveLength(1);
    expect(lotes[0]).toHaveLength(1);
  });

  it("controle negativo: textos curtos seguem agrupados em lotes de no maximo N", () => {
    const itens = [0, 1, 2, 3, 4].map((i) => ({
      id: `p${i}`,
      texto: "curto",
      fonte_id: "f",
    }));
    expect(montarLotesDeVetorizacao(itens, 2)).toEqual([
      [itens[0], itens[1]],
      [itens[2], itens[3]],
      [itens[4]],
    ]);
  });
});

describe("executar: pulado, uso e banco", () => {
  it("sem credencial do provedor: imprime pulado, sai 0 e nao abre o banco", async () => {
    const abrirBanco = vi.fn();
    const r = await executar([], { ambiente: {}, abrirBanco });
    expect(r.codigo).toBe(0);
    expect(r.stdout).toBe(MSG_PULADO_SEM_CREDENCIAL);
    expect(abrirBanco).not.toHaveBeenCalled();
    expect(junta() + (r.stdout ?? "") + (r.stderr ?? "")).not.toContain(CHAVE);
  });

  it("argumento desconhecido sai 2 sem conectar", async () => {
    const abrirBanco = vi.fn();
    const r = await executar(["--foo"], { ambiente: ambienteCom(), abrirBanco });
    expect(r.codigo).toBe(2);
    expect(r.stderr).toBe(USO);
    expect(abrirBanco).not.toHaveBeenCalled();
  });

  it("valor fora da faixa sai 2 sem conectar", async () => {
    const abrirBanco = vi.fn();
    const r = await executar(["--lote", "33"], { ambiente: ambienteCom(), abrirBanco });
    expect(r.codigo).toBe(2);
    expect(abrirBanco).not.toHaveBeenCalled();
  });

  it("sem configuracao de embeddings sai 1 sem conectar", async () => {
    const abrirBanco = vi.fn();
    const r = await executar([], {
      ambiente: { CLOUDFLARE_API_TOKEN: CHAVE, ASSISTENTE_MOTORES: "desligado" },
      abrirBanco,
    });
    expect(r.codigo).toBe(1);
    expect(r.stderr).toBe(MSG_SEM_EMBEDDINGS);
    expect(abrirBanco).not.toHaveBeenCalled();
  });

  it("banco inalcancavel sai 1 sem URL nem chave", async () => {
    const r = await executar([], {
      ambiente: ambienteCom(),
      porta: {
        id: "x",
        modelo: "m",
        dimensao: 1024,
        embutir: async () => ({ ok: false, erro: { classe: "indisponivel" } }),
      },
      abrirBanco: async () => {
        throw new Error("connect ECONNREFUSED");
      },
    });
    expect(r.codigo).toBe(1);
    const texto = junta() + (r.stdout ?? "") + (r.stderr ?? "");
    expect(texto).not.toContain(CHAVE);
    expect(texto).not.toContain(URL_CANARIO);
    expect(texto).not.toMatch(/postgres:\/\//);
  });

  it("banco de producao fora da Vercel sai 1 (conferirAmbiente)", async () => {
    const r = await executar([], {
      ambiente: ambienteCom(),
      vercelEnv: undefined,
      porta: {
        id: "x",
        modelo: "m",
        dimensao: 1024,
        embutir: async () => ({ ok: false, erro: { classe: "indisponivel" } }),
      },
      abrirBanco: async () =>
        ({
          query: async () => ({ rows: [{ nome: "producao" }] }),
          end: async () => {},
        }) as never,
    });
    expect(r.codigo).toBe(1);
    expect(r.stderr ?? "").toMatch(/Ambiente recusado/);
  });
});

describe("executar contra o servidor ficticio", () => {
  it("execucao completa sai 0 e imprime contagens, sem chave nem texto", async () => {
    const cf = await iniciarCloudflareFicticia({ roteiro: cenarioEmbeddings1024 });
    servidores.push(cf);
    const porta = criarAdaptadorDeEmbeddings(
      {
        id: "emb",
        baseUrl: cf.baseUrl,
        modelo: "@cf/baai/bge-m3",
        nomeDaVariavelDaChave: "CLOUDFLARE_API_TOKEN",
        timeoutMs: 5_000,
        dimensao: 1024,
      },
      { ambiente: { CLOUDFLARE_API_TOKEN: CHAVE } },
    );
    const r = await executar([], {
      ambiente: ambienteCom({
        ASSISTENTE_MOTORES: JSON.stringify([MOTOR(cf.baseUrl)]),
      }),
      porta,
      vetorizar: async ({ porta: p }: { porta: PortaDeEmbeddings }) => {
        const emb = await p.embutir([TEXTO], new AbortController().signal);
        if (!emb.ok) {
          return { ...completo, gravados: 0, restantes: 5, parouPor: "provedor" as const };
        }
        return completo;
      },
      abrirBanco: vi.fn(),
    });
    expect(r.codigo).toBe(0);
    expect(r.stdout ?? "").toMatch(/considerados=5/);
    expect(r.stdout ?? "").toMatch(/gravados=5/);
    const texto = junta() + (r.stdout ?? "") + (r.stderr ?? "");
    expect(texto).not.toContain(CHAVE);
    expect(texto).not.toContain(TEXTO);
    expect(texto).not.toContain(cf.baseUrl);
  });

  it("429 do provedor sai 3 sem apagar e sem imprimir chave nem texto", async () => {
    const cf = await iniciarCloudflareFicticia({ roteiro: cenarioCapacidadeExcedida });
    servidores.push(cf);
    const porta = criarAdaptadorDeEmbeddings(
      {
        id: "emb",
        baseUrl: cf.baseUrl,
        modelo: "@cf/baai/bge-m3",
        nomeDaVariavelDaChave: "CLOUDFLARE_API_TOKEN",
        timeoutMs: 5_000,
        dimensao: 1024,
      },
      { ambiente: { CLOUDFLARE_API_TOKEN: CHAVE } },
    );
    const r = await executar([], {
      ambiente: ambienteCom({
        ASSISTENTE_MOTORES: JSON.stringify([MOTOR(cf.baseUrl)]),
      }),
      porta,
      vetorizar: async ({ porta: p }: { porta: PortaDeEmbeddings }) => {
        const emb = await p.embutir([TEXTO], new AbortController().signal);
        expect(emb.ok).toBe(false);
        return {
          considerados: 5,
          gravados: 2,
          pulados: 0,
          descartados: 0,
          neuronsUsados: 4,
          restantes: 3,
          parouPor: "provedor" as const,
        };
      },
      abrirBanco: vi.fn(),
    });
    expect(r.codigo).toBe(3);
    const texto = junta() + (r.stdout ?? "") + (r.stderr ?? "");
    expect(texto).not.toContain(CHAVE);
    expect(texto).not.toContain(TEXTO);
    expect(r.stdout ?? "").toMatch(/parou=provedor|falha do provedor/);
  });

  it("descartado nao e erro: sai 0 e imprime descartados (achado B)", async () => {
    const r = await executar([], {
      ambiente: ambienteCom(),
      porta: {
        id: "x",
        modelo: "m",
        dimensao: 1024,
        embutir: async () => ({ ok: false, erro: { classe: "indisponivel" } }),
      },
      abrirBanco: vi.fn(),
      vetorizar: async () => ({
        considerados: 1,
        gravados: 0,
        pulados: 0,
        descartados: 1,
        neuronsUsados: 3,
        restantes: 0,
        parouPor: "completo" as const,
      }),
    });
    expect(r.codigo).toBe(0);
    expect(r.stdout ?? "").toMatch(/descartados=1/);
  });
});

describe("eRecusaDefinitivaPorTamanho (sinal especifico de tamanho)", () => {
  it("so o motivo excesso_de_tokens em pedido_invalido; 400/422 sem motivo nao", () => {
    expect(
      eRecusaDefinitivaPorTamanho({
        classe: "pedido_invalido",
        http: 400,
        motivo: MOTIVO_EXCESSO_DE_TOKENS,
      }),
    ).toBe(true);
    expect(
      eRecusaDefinitivaPorTamanho({
        classe: "pedido_invalido",
        http: 422,
        motivo: MOTIVO_EXCESSO_DE_TOKENS,
      }),
    ).toBe(true);
    expect(eRecusaDefinitivaPorTamanho({ classe: "pedido_invalido", http: 400 })).toBe(false);
    expect(eRecusaDefinitivaPorTamanho({ classe: "pedido_invalido", http: 422 })).toBe(false);
    expect(
      eRecusaDefinitivaPorTamanho({
        classe: "pedido_invalido",
        motivo: MOTIVO_EXCESSO_DE_TOKENS,
      }),
    ).toBe(true);
    for (const classe of [
      "limite_de_taxa",
      "indisponivel",
      "timeout",
      "cota_esgotada",
      "autenticacao",
      "modelo_aposentado",
      "resposta_invalida",
    ] as const) {
      expect(
        eRecusaDefinitivaPorTamanho({
          classe,
          http: 400,
          motivo: MOTIVO_EXCESSO_DE_TOKENS,
        }),
        classe,
      ).toBe(false);
    }
  });
});

describe("vetorizarAcervo: recusa definitiva por tamanho nao bloqueia a fila (achado C)", () => {
  it("paragrafo REALMENTE acima de 8192 tokens antes dos validos: pula so ele e grava os seguintes", async () => {
    const itens = [
      { id: "p-gigante", texto: TEXTO_ACIMA_DO_LIMITE_REAL, fonte_id: "f1" },
      { id: "p-ok-1", texto: "curto um", fonte_id: "f1" },
      { id: "p-ok-2", texto: "curto dois", fonte_id: "f1" },
    ];
    const porta = portaQueRecusaPorTamanhoReal();
    const r = await vetorizarAcervo({
      porta,
      modelo: MODELO_DE_EMBEDDINGS,
      abrirBanco: async () => clienteMemoria(itens) as never,
    });
    expect(r.parouPor).toBe("completo");
    expect(r.pulados).toBe(1);
    expect(r.gravados).toBe(2);
    expect(r.restantes).toBe(0);
    expect(r.idsPulados).toEqual(["p-gigante"]);
    expect(porta.chamadas()).toBeGreaterThanOrEqual(2);
    expect(codigoDeSaida(r)).toBe(0);
  });

  it("lote misto: um item acima do limite real nao afunda os validos do mesmo lote", async () => {
    const acimaSemEstourarEstimativa = `${Array.from(
      { length: LIMITE_DE_TOKENS_DO_MODELO + 8 },
      () => "a",
    ).join(" ")} ${CANARIO_TAMANHO}`;
    const itens = [
      { id: "p-a", texto: acimaSemEstourarEstimativa, fonte_id: "f1" },
      { id: "p-b", texto: "valido", fonte_id: "f1" },
    ];
    const r = await vetorizarAcervo({
      porta: portaQueRecusaPorTamanhoReal(),
      modelo: MODELO_DE_EMBEDDINGS,
      abrirBanco: async () => clienteMemoria(itens) as never,
      tamanhoDoLote: 32,
    });
    expect(r.parouPor).toBe("completo");
    expect(r.pulados).toBe(1);
    expect(r.gravados).toBe(1);
    expect(r.idsPulados).toEqual(["p-a"]);
  });

  it("controle negativo: falha transitoria (429) continua interrompendo com parouPor provedor", async () => {
    const inner = criarEmbeddingsSimulado({ id: "sim-429", dimensao: 1024, modelo: "m" });
    let n = 0;
    const porta: PortaDeEmbeddings & { chamadas(): number } = {
      id: inner.id,
      modelo: inner.modelo,
      dimensao: inner.dimensao,
      async embutir(textos, sinal) {
        n += 1;
        if (n === 1) return { ok: false, erro: { classe: "limite_de_taxa", http: 429 } };
        return inner.embutir(textos, sinal);
      },
      chamadas: () => n,
    };
    const itens = [
      { id: "p-gigante", texto: TEXTO_ACIMA_DO_LIMITE_REAL, fonte_id: "f1" },
      { id: "p-ok-1", texto: "curto um", fonte_id: "f1" },
    ];
    const r = await vetorizarAcervo({
      porta,
      modelo: MODELO_DE_EMBEDDINGS,
      abrirBanco: async () => clienteMemoria(itens) as never,
    });
    expect(r.parouPor).toBe("provedor");
    expect(r.pulados).toBe(0);
    expect(r.gravados).toBe(0);
    expect(codigoDeSaida(r)).toBe(3);
    expect(porta.chamadas()).toBe(1);
  });

  it("mutante: 36000 caracteres (1 token real) nao e pulo permanente — o servico aceita e grava", async () => {
    const itens = [
      { id: "p-36k", texto: TEXTO_LONGO_POR_ESTIMATIVA, fonte_id: "f1" },
      { id: "p-ok", texto: "curto", fonte_id: "f1" },
    ];
    const porta = portaQueRecusaPorTamanhoReal();
    const r = await vetorizarAcervo({
      porta,
      modelo: MODELO_DE_EMBEDDINGS,
      abrirBanco: async () => clienteMemoria(itens) as never,
    });
    expect(r.pulados).toBe(0);
    expect(r.gravados).toBe(2);
    expect(r.parouPor).toBe("completo");
  });

  it("mutante: indisponivel no gigante nao vira pulo — para com provedor e nao grava os seguintes", async () => {
    const inner = criarEmbeddingsSimulado({ id: "sim-5xx", dimensao: 1024, modelo: "m" });
    const porta: PortaDeEmbeddings = {
      id: inner.id,
      modelo: inner.modelo,
      dimensao: inner.dimensao,
      async embutir(textos, sinal) {
        if (textos.some((t) => tokensReaisDoServico(t) > LIMITE_DE_TOKENS_DO_MODELO)) {
          return { ok: false, erro: { classe: "indisponivel", http: 503 } };
        }
        return inner.embutir(textos, sinal);
      },
    };
    const itens = [
      { id: "p-gigante", texto: TEXTO_ACIMA_DO_LIMITE_REAL, fonte_id: "f1" },
      { id: "p-ok-1", texto: "curto um", fonte_id: "f1" },
    ];
    const r = await vetorizarAcervo({
      porta,
      modelo: MODELO_DE_EMBEDDINGS,
      abrirBanco: async () => clienteMemoria(itens) as never,
    });
    expect(r.parouPor).toBe("provedor");
    expect(r.pulados).toBe(0);
    expect(r.gravados).toBe(0);
    expect(codigoDeSaida(r)).toBe(3);
  });

  it("saida lista a contagem e o id do paragrafo, sem o texto", async () => {
    const itens = [
      { id: "p-gigante", texto: TEXTO_ACIMA_DO_LIMITE_REAL, fonte_id: "f1" },
      { id: "p-ok-1", texto: "curto um", fonte_id: "f1" },
    ];
    const r = await executar([], {
      ambiente: ambienteCom(),
      porta: portaQueRecusaPorTamanhoReal(),
      abrirBanco: async () => clienteMemoria(itens) as never,
    });
    expect(r.codigo).toBe(0);
    expect(r.stdout ?? "").toMatch(/pulados=1/);
    expect(r.stdout ?? "").toMatch(/recusadosPorTamanho=1/);
    expect(r.stdout ?? "").toMatch(/p-gigante/);
    const texto = junta() + (r.stdout ?? "") + (r.stderr ?? "");
    expect(texto).not.toContain(CANARIO_TAMANHO);
    expect(texto).not.toContain(CHAVE);
  });
});

function portaQueSempreRecusa(erro: {
  classe: ClasseDeErro;
  http?: number;
  motivo?: "excesso_de_tokens";
}): PortaDeEmbeddings & { chamadas(): number } {
  let n = 0;
  return {
    id: "recusa-p0419d",
    modelo: "m",
    dimensao: 1024,
    async embutir() {
      n += 1;
      return { ok: false, erro };
    },
    chamadas: () => n,
  };
}

const CURTOS_PARA_FILA = [
  { id: "p-curto-1", texto: "paragrafo curto um", fonte_id: "f1" },
  { id: "p-curto-2", texto: "paragrafo curto dois", fonte_id: "f1" },
  { id: "p-curto-3", texto: "paragrafo curto tres", fonte_id: "f1" },
];

describe("vetorizarAcervo: 400/422 de configuracao nao e recusa por tamanho (regressao pos-Codex 3)", () => {
  it("provedor 400 em paragrafo curto: interrompe com provedor, nao varre a fila, saida != 0", async () => {
    const porta = portaQueSempreRecusa({ classe: "pedido_invalido", http: 400 });
    const r = await vetorizarAcervo({
      porta,
      modelo: MODELO_DE_EMBEDDINGS,
      abrirBanco: async () => clienteMemoria(CURTOS_PARA_FILA) as never,
    });
    expect(r.parouPor).toBe("provedor");
    expect(r.parouPor).not.toBe("completo");
    expect(r.gravados).toBe(0);
    expect(r.pulados).toBe(0);
    expect(codigoDeSaida(r)).not.toBe(0);
    expect(codigoDeSaida(r)).toBe(3);
    expect(porta.chamadas()).toBe(1);
  });

  it("422 em todos os paragrafos curtos: nao termina completo nem saida 0", async () => {
    const porta = portaQueSempreRecusa({ classe: "pedido_invalido", http: 422 });
    const r = await vetorizarAcervo({
      porta,
      modelo: MODELO_DE_EMBEDDINGS,
      abrirBanco: async () => clienteMemoria(CURTOS_PARA_FILA) as never,
    });
    expect(r.parouPor).toBe("provedor");
    expect(r.gravados).toBe(0);
    expect(r.pulados).toBe(0);
    expect(codigoDeSaida(r)).toBe(3);
    expect(porta.chamadas()).toBe(1);
  });

  it("baseUrl invalida: pedido_invalido sem http interrompe com provedor e nao varre", async () => {
    const porta = criarAdaptadorDeEmbeddings(
      {
        id: "emb-base-invalida",
        baseUrl: "http://example.com/ai/v1",
        modelo: MODELO_DE_EMBEDDINGS,
        nomeDaVariavelDaChave: "CLOUDFLARE_API_TOKEN",
        timeoutMs: 5_000,
        dimensao: 1024,
      },
      { ambiente: { CLOUDFLARE_API_TOKEN: CHAVE } },
    );
    const r = await vetorizarAcervo({
      porta,
      modelo: MODELO_DE_EMBEDDINGS,
      abrirBanco: async () => clienteMemoria(CURTOS_PARA_FILA) as never,
    });
    expect(r.parouPor).toBe("provedor");
    expect(r.gravados).toBe(0);
    expect(r.pulados).toBe(0);
    expect(codigoDeSaida(r)).toBe(3);
  });

  it("gigante real continua recusa definitiva: pula so ele, grava os curtos, saida 0", async () => {
    const itens = [
      { id: "p-gigante", texto: TEXTO_ACIMA_DO_LIMITE_REAL, fonte_id: "f1" },
      { id: "p-ok-1", texto: "curto um", fonte_id: "f1" },
      { id: "p-ok-2", texto: "curto dois", fonte_id: "f1" },
    ];
    const porta = portaQueRecusaPorTamanhoReal();
    const r = await vetorizarAcervo({
      porta,
      modelo: MODELO_DE_EMBEDDINGS,
      abrirBanco: async () => clienteMemoria(itens) as never,
    });
    expect(r.parouPor).toBe("completo");
    expect(r.pulados).toBe(1);
    expect(r.gravados).toBe(2);
    expect(r.idsPulados).toEqual(["p-gigante"]);
    expect(codigoDeSaida(r)).toBe(0);
  });

  it("executar: 400 em curtos sai 3 e nao imprime completo", async () => {
    const r = await executar([], {
      ambiente: ambienteCom(),
      porta: portaQueSempreRecusa({ classe: "pedido_invalido", http: 400 }),
      abrirBanco: async () => clienteMemoria(CURTOS_PARA_FILA) as never,
    });
    expect(r.codigo).toBe(3);
    expect(r.stdout ?? "").toMatch(/parou=provedor/);
    expect(r.stdout ?? "").not.toMatch(/parou=completo/);
  });

  it("mutante: 400 em 36000 caracteres (1 token real) nao e pulo por tamanho — para com provedor", async () => {
    const porta = portaQueSempreRecusa({ classe: "pedido_invalido", http: 400 });
    const r = await vetorizarAcervo({
      porta,
      modelo: MODELO_DE_EMBEDDINGS,
      abrirBanco: async () =>
        clienteMemoria([
          { id: "p-36k", texto: TEXTO_LONGO_POR_ESTIMATIVA, fonte_id: "f1" },
          { id: "p-ok", texto: "curto", fonte_id: "f1" },
        ]) as never,
    });
    expect(r.parouPor).toBe("provedor");
    expect(r.pulados).toBe(0);
    expect(r.gravados).toBe(0);
    expect(codigoDeSaida(r)).toBe(3);
    expect(porta.chamadas()).toBe(1);
  });

  it("mutante: baseUrl invalida com gigante na frente nao conta pulo — interrompe na primeira chamada", async () => {
    const porta = criarAdaptadorDeEmbeddings(
      {
        id: "emb-base-gigante",
        baseUrl: "http://example.com/ai/v1",
        modelo: MODELO_DE_EMBEDDINGS,
        nomeDaVariavelDaChave: "CLOUDFLARE_API_TOKEN",
        timeoutMs: 5_000,
        dimensao: 1024,
      },
      { ambiente: { CLOUDFLARE_API_TOKEN: CHAVE } },
    );
    const r = await vetorizarAcervo({
      porta,
      modelo: MODELO_DE_EMBEDDINGS,
      abrirBanco: async () =>
        clienteMemoria([
          { id: "p-gigante", texto: TEXTO_ACIMA_DO_LIMITE_REAL, fonte_id: "f1" },
          { id: "p-ok", texto: "curto", fonte_id: "f1" },
        ]) as never,
    });
    expect(r.parouPor).toBe("provedor");
    expect(r.pulados).toBe(0);
    expect(r.gravados).toBe(0);
    expect(codigoDeSaida(r)).toBe(3);
  });

  it("mutante: 422 no gigante real continua recusa definitiva e nao afunda os curtos", async () => {
    const inner = criarEmbeddingsSimulado({ id: "sim-422", dimensao: 1024, modelo: "m" });
    let n = 0;
    const porta: PortaDeEmbeddings & { chamadas(): number } = {
      id: inner.id,
      modelo: inner.modelo,
      dimensao: inner.dimensao,
      async embutir(textos, sinal) {
        n += 1;
        if (textos.some((t) => tokensReaisDoServico(t) > LIMITE_DE_TOKENS_DO_MODELO)) {
          return {
            ok: false,
            erro: { classe: "pedido_invalido", http: 422, motivo: MOTIVO_EXCESSO_DE_TOKENS },
          };
        }
        return inner.embutir(textos, sinal);
      },
      chamadas: () => n,
    };
    const r = await vetorizarAcervo({
      porta,
      modelo: MODELO_DE_EMBEDDINGS,
      abrirBanco: async () =>
        clienteMemoria([
          { id: "p-gigante", texto: TEXTO_ACIMA_DO_LIMITE_REAL, fonte_id: "f1" },
          { id: "p-ok", texto: "curto", fonte_id: "f1" },
        ]) as never,
    });
    expect(r.parouPor).toBe("completo");
    expect(r.pulados).toBe(1);
    expect(r.gravados).toBe(1);
    expect(r.idsPulados).toEqual(["p-gigante"]);
    expect(codigoDeSaida(r)).toBe(0);
    expect(porta.chamadas()).toBeGreaterThanOrEqual(2);
  });
});

function portaQueRecusaComMotivo(): PortaDeEmbeddings & { chamadas(): number } {
  const inner = criarEmbeddingsSimulado({ id: "sim-p0419f-motivo", dimensao: 1024, modelo: "m" });
  let n = 0;
  return {
    id: inner.id,
    modelo: inner.modelo,
    dimensao: inner.dimensao,
    async embutir(textos, sinal) {
      n += 1;
      if (textos.some((t) => t.includes(CANARIO_TAMANHO))) {
        return {
          ok: false,
          erro: { classe: "pedido_invalido", http: 400, motivo: MOTIVO_EXCESSO_DE_TOKENS },
        };
      }
      return inner.embutir(textos, sinal);
    },
    chamadas: () => n,
  };
}

describe("vetorizarAcervo: recusa por tamanho so com motivo excesso_de_tokens", () => {
  it("5500 palavras + 400 de configuracao (sem motivo) para com provedor e saida 3", async () => {
    const itens = [
      { id: "p-5500", texto: TEXTO_5500_PALAVRAS, fonte_id: "f1" },
      { id: "p-5500-b", texto: `${TEXTO_5500_PALAVRAS} b`, fonte_id: "f1" },
    ];
    const porta = portaQueSempreRecusa({ classe: "pedido_invalido", http: 400 });
    const r = await vetorizarAcervo({
      porta,
      modelo: MODELO_DE_EMBEDDINGS,
      abrirBanco: async () => clienteMemoria(itens) as never,
    });
    expect(r.parouPor).toBe("provedor");
    expect(r.parouPor).not.toBe("completo");
    expect(r.pulados).toBe(0);
    expect(r.gravados).toBe(0);
    expect(r.restantes).not.toBe(0);
    expect(codigoDeSaida(r)).toBe(3);
    expect(porta.chamadas()).toBe(1);
  });

  it("400 com sinal de tokens em texto curto pula so ele e grava os seguintes", async () => {
    const itens = [
      { id: "p-sinal", texto: `curto com canario ${CANARIO_TAMANHO}`, fonte_id: "f1" },
      { id: "p-ok-1", texto: "curto um", fonte_id: "f1" },
      { id: "p-ok-2", texto: "curto dois", fonte_id: "f1" },
    ];
    const porta = portaQueRecusaComMotivo();
    const r = await vetorizarAcervo({
      porta,
      modelo: MODELO_DE_EMBEDDINGS,
      abrirBanco: async () => clienteMemoria(itens) as never,
    });
    expect(r.parouPor).toBe("completo");
    expect(r.pulados).toBe(1);
    expect(r.gravados).toBe(2);
    expect(r.restantes).toBe(0);
    expect(r.idsPulados).toEqual(["p-sinal"]);
    expect(codigoDeSaida(r)).toBe(0);
    expect(porta.chamadas()).toBeGreaterThanOrEqual(2);
  });

  it("lote misto: 400 com motivo explode e nao afunda o valido", async () => {
    const itens = [
      { id: "p-sinal", texto: `misto ${CANARIO_TAMANHO}`, fonte_id: "f1" },
      { id: "p-b", texto: "valido", fonte_id: "f1" },
    ];
    const r = await vetorizarAcervo({
      porta: portaQueRecusaComMotivo(),
      modelo: MODELO_DE_EMBEDDINGS,
      abrirBanco: async () => clienteMemoria(itens) as never,
      tamanhoDoLote: 32,
    });
    expect(r.parouPor).toBe("completo");
    expect(r.pulados).toBe(1);
    expect(r.gravados).toBe(1);
    expect(r.idsPulados).toEqual(["p-sinal"]);
    expect(codigoDeSaida(r)).toBe(0);
  });

  it("400 em 5000 palavras sem motivo continua interrompendo com provedor", async () => {
    const porta = portaQueSempreRecusa({ classe: "pedido_invalido", http: 400 });
    const r = await vetorizarAcervo({
      porta,
      modelo: MODELO_DE_EMBEDDINGS,
      abrirBanco: async () =>
        clienteMemoria([
          { id: "p-5000", texto: TEXTO_5000_PALAVRAS, fonte_id: "f1" },
          { id: "p-ok", texto: "curto", fonte_id: "f1" },
        ]) as never,
    });
    expect(r.parouPor).toBe("provedor");
    expect(r.pulados).toBe(0);
    expect(r.gravados).toBe(0);
    expect(codigoDeSaida(r)).toBe(3);
    expect(porta.chamadas()).toBe(1);
  });

  it("mutante: 5500 palavras aceitas pelo servico nao sao pulo — sem 400/422 grava", async () => {
    const itens = [
      { id: "p-5500", texto: TEXTO_5500_PALAVRAS, fonte_id: "f1" },
      { id: "p-ok", texto: "curto", fonte_id: "f1" },
    ];
    const porta = criarEmbeddingsSimulado({ id: "sim-aceita-5500", dimensao: 1024, modelo: "m" });
    const r = await vetorizarAcervo({
      porta,
      modelo: MODELO_DE_EMBEDDINGS,
      abrirBanco: async () => clienteMemoria(itens) as never,
    });
    expect(r.pulados).toBe(0);
    expect(r.gravados).toBe(2);
    expect(r.parouPor).toBe("completo");
    expect(codigoDeSaida(r)).toBe(0);
  });

  it("executar: 5500 palavras + 400 de config sai 3 e nao imprime completo nem o texto", async () => {
    const r = await executar([], {
      ambiente: ambienteCom(),
      porta: portaQueSempreRecusa({ classe: "pedido_invalido", http: 400 }),
      abrirBanco: async () =>
        clienteMemoria([{ id: "p-5500", texto: TEXTO_5500_PALAVRAS, fonte_id: "f1" }]) as never,
    });
    expect(r.codigo).toBe(3);
    expect(r.stdout ?? "").toMatch(/parou=provedor/);
    expect(r.stdout ?? "").not.toMatch(/parou=completo/);
    const texto = junta() + (r.stdout ?? "") + (r.stderr ?? "");
    expect(texto).not.toContain(CANARIO_TAMANHO);
    expect(texto).not.toContain(CHAVE);
  });

  it("executar: 400 com motivo sai 0, lista o id e nao imprime o texto", async () => {
    const r = await executar([], {
      ambiente: ambienteCom(),
      porta: portaQueRecusaComMotivo(),
      abrirBanco: async () =>
        clienteMemoria([
          { id: "p-sinal", texto: `curto ${CANARIO_TAMANHO}`, fonte_id: "f1" },
          { id: "p-ok", texto: "curto um", fonte_id: "f1" },
        ]) as never,
    });
    expect(r.codigo).toBe(0);
    expect(r.stdout ?? "").toMatch(/pulados=1/);
    expect(r.stdout ?? "").toMatch(/p-sinal/);
    expect(r.stdout ?? "").toMatch(/parou=completo/);
    const texto = junta() + (r.stdout ?? "") + (r.stderr ?? "");
    expect(texto).not.toContain(CANARIO_TAMANHO);
    expect(texto).not.toContain(CHAVE);
  });
});

describe("vetorizarAcervo: teto estima o proximo lote antes da chamada (pos-Codex 4)", () => {
  it("teto 1 com paragrafo de ~7500 tokens: nao chama o provedor, parouPor teto, saida 0", async () => {
    const inner = criarEmbeddingsSimulado({ id: "sim-teto-7500", dimensao: 1024, modelo: "m" });
    let n = 0;
    const porta: PortaDeEmbeddings & { chamadas(): number } = {
      id: inner.id,
      modelo: inner.modelo,
      dimensao: inner.dimensao,
      async embutir(textos, sinal) {
        n += 1;
        return inner.embutir(textos, sinal);
      },
      chamadas: () => n,
    };
    const r = await vetorizarAcervo({
      porta,
      modelo: MODELO_DE_EMBEDDINGS,
      abrirBanco: async () =>
        clienteMemoria([
          { id: "p-7500", texto: TEXTO_7500_TOKENS_ESTIMADOS, fonte_id: "f1" },
        ]) as never,
      tetoDeNeurons: 1,
    });
    expect(r.parouPor).toBe("teto");
    expect(r.parouPor).not.toBe("completo");
    expect(r.gravados).toBe(0);
    expect(r.pulados).toBe(0);
    expect(r.restantes).toBe(1);
    expect(porta.chamadas()).toBe(0);
    expect(codigoDeSaida(r)).toBe(0);
  });

  it("usa estimarNeurons do proximo lote: teto 1 e estimativa 100 em texto curto nao chama", async () => {
    const inner = criarEmbeddingsSimulado({ id: "sim-teto-est", dimensao: 1024, modelo: "m" });
    let n = 0;
    const porta: PortaDeEmbeddings & { chamadas(): number } = {
      id: inner.id,
      modelo: inner.modelo,
      dimensao: inner.dimensao,
      async embutir(textos, sinal) {
        n += 1;
        return inner.embutir(textos, sinal);
      },
      chamadas: () => n,
    };
    const r = await vetorizarAcervo({
      porta,
      modelo: MODELO_DE_EMBEDDINGS,
      abrirBanco: async () =>
        clienteMemoria([
          { id: "p1", texto: "curto", fonte_id: "f1" },
          { id: "p2", texto: "outro", fonte_id: "f1" },
        ]) as never,
      tetoDeNeurons: 1,
      estimarNeurons: () => 100,
    });
    expect(r.parouPor).toBe("teto");
    expect(r.gravados).toBe(0);
    expect(r.restantes).toBe(2);
    expect(porta.chamadas()).toBe(0);
    expect(codigoDeSaida(r)).toBe(0);
  });

  it("lote que excederia o saldo e dividido: o prefixo que cabe grava, o resto espera o teto", async () => {
    const inner = criarEmbeddingsSimulado({ id: "sim-teto-split", dimensao: 1024, modelo: "m" });
    let n = 0;
    const porta: PortaDeEmbeddings & { chamadas(): number } = {
      id: inner.id,
      modelo: inner.modelo,
      dimensao: inner.dimensao,
      async embutir(textos, sinal) {
        n += 1;
        return inner.embutir(textos, sinal);
      },
      chamadas: () => n,
    };
    const r = await vetorizarAcervo({
      porta,
      modelo: MODELO_DE_EMBEDDINGS,
      abrirBanco: async () =>
        clienteMemoria([
          { id: "p1", texto: "xxxx", fonte_id: "f1" },
          { id: "p2", texto: "xxxx", fonte_id: "f1" },
          { id: "p3", texto: "xxxx", fonte_id: "f1" },
        ]) as never,
      tamanhoDoLote: 3,
      tetoDeNeurons: 2,
      estimarNeurons: (_modelo, tokensDeEntrada) => tokensDeEntrada,
    });
    expect(r.parouPor).toBe("teto");
    expect(r.gravados).toBe(2);
    expect(r.restantes).toBe(1);
    expect(porta.chamadas()).toBeGreaterThanOrEqual(1);
    expect(codigoDeSaida(r)).toBe(0);
  });

  it("controle negativo: teto igual a estimativa do lote ainda chama e completa", async () => {
    const inner = criarEmbeddingsSimulado({ id: "sim-teto-eq", dimensao: 1024, modelo: "m" });
    let n = 0;
    const porta: PortaDeEmbeddings & { chamadas(): number } = {
      id: inner.id,
      modelo: inner.modelo,
      dimensao: inner.dimensao,
      async embutir(textos, sinal) {
        n += 1;
        return inner.embutir(textos, sinal);
      },
      chamadas: () => n,
    };
    const r = await vetorizarAcervo({
      porta,
      modelo: MODELO_DE_EMBEDDINGS,
      abrirBanco: async () =>
        clienteMemoria([
          { id: "p-7500", texto: TEXTO_7500_TOKENS_ESTIMADOS, fonte_id: "f1" },
        ]) as never,
      tetoDeNeurons: 9,
    });
    expect(r.parouPor).toBe("completo");
    expect(r.gravados).toBe(1);
    expect(r.restantes).toBe(0);
    expect(porta.chamadas()).toBe(1);
    expect(codigoDeSaida(r)).toBe(0);
  });

  it("executar: teto 1 com ~7500 tokens sai 0 e parou=teto, nao completo", async () => {
    const inner = criarEmbeddingsSimulado({ id: "sim-teto-cli", dimensao: 1024, modelo: "m" });
    const r = await executar(["--teto-de-neurons", "1"], {
      ambiente: ambienteCom(),
      porta: inner,
      abrirBanco: async () =>
        clienteMemoria([
          { id: "p-7500", texto: TEXTO_7500_TOKENS_ESTIMADOS, fonte_id: "f1" },
        ]) as never,
    });
    expect(r.codigo).toBe(0);
    expect(r.stdout ?? "").toMatch(/parou=teto/);
    expect(r.stdout ?? "").not.toMatch(/parou=completo/);
  });
});
