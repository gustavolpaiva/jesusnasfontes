import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { criarAdaptadorDeEmbeddings } from "@/modules/assistente/adaptador-embeddings";
import type { PortaDeEmbeddings } from "@/modules/assistente/porta-embeddings";
import type { ResultadoDaVetorizacao } from "../../../scripts/assistente/vetorizar";
import {
  codigoDeSaida,
  executar,
  lerOpcoes,
  MSG_PULADO_SEM_CREDENCIAL,
  MSG_SEM_EMBEDDINGS,
  montarLotesDeVetorizacao,
  USO,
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
