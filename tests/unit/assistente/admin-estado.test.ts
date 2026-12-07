import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  CODIGOS_DE_PENDENCIA,
  type CodigoDePendencia,
  type DependenciasDoEstado,
  ErroDoEstadoDoPainel,
  fabricarEstadoDoPainel,
  NOME_DA_VARIAVEL_DO_TOKEN,
} from "@/modules/assistente/admin-estado";

// O estado do painel do Admin (plano 04-31a; ASST-10; AD-01, AD-02): ligado, neurons do dia e do mês, cota por Estudante e as pendências para
// ligar. Função pura sobre dependências trocadas por dublês: nada de banco, rede ou provedor. Cada pendência tem o seu controle positivo (o
// quadro "tudo certo" prova que o instrumento enxerga o verde) e o seu negativo (um único defeito liga SÓ aquela pendência). O valor do token e
// qualquer texto vindo de erro nunca saem (chave-canário).

const CANARIO_DO_TOKEN = "canario-do-token-zq7k-nunca-sai";
const CANARIO_DO_ERRO = "canario-do-erro-w3xp-nunca-sai";
const VERSAO = "a".repeat(64);
const NOME_DA_CONTA = "CLOUDFLARE_ACCOUNT_ID";

const provedorAberto = {
  id: "cloudflare",
  ativo: true,
  limiteRpm: 100,
  limiteRpd: 1000,
  limiteUnidadesDia: 10_000,
  limiteConcorrencia: 2,
};

function deps(sobre: Partial<DependenciasDoEstado> = {}): DependenciasDoEstado {
  return {
    lerConfiguracao: async () => ({
      ligado: false,
      cotaDiariaEstudante: 10,
      creditoMensalUnidades: 300_000,
    }),
    lerProvedor: async () => provedorAberto,
    lerUsoDaJanela: async ({ janela }) => (janela === "dia" ? 120 : 3400),
    lerComposicao: () => ({
      motores: ["cloudflare"],
      motor: "cloudflare",
      modelo: "@cf/zai-org/glm-4.7-flash",
      versao: VERSAO,
      variaveis: [NOME_DA_CONTA],
    }),
    aprovacaoExiste: async () => true,
    ambiente: { [NOME_DA_VARIAVEL_DO_TOKEN]: CANARIO_DO_TOKEN, [NOME_DA_CONTA]: "conta-de-teste" },
    crise: { confirmadoPeloDono: true },
    consentimento: { confirmadoPeloDono: true },
    registrar: () => {},
    ...sobre,
  };
}

const estadoCom = (sobre: Partial<DependenciasDoEstado> = {}) =>
  fabricarEstadoDoPainel(deps(sobre))();

describe("estadoDoPainel: o quadro verde (controle positivo)", () => {
  it("sem nenhuma pendência: podeLigar verdadeiro, números do dia e do mês, cota por Estudante", async () => {
    const e = await estadoCom();
    expect(e).toEqual({
      ligado: false,
      neuronsDoDia: 120,
      neuronsDoMes: 3400,
      cotaPorEstudante: 10,
      pendencias: [],
      podeLigar: true,
    });
  });

  it("ligado reflete a configuração (e não muda as pendências)", async () => {
    const e = await estadoCom({
      lerConfiguracao: async () => ({
        ligado: true,
        cotaDiariaEstudante: 7,
        creditoMensalUnidades: 1,
      }),
    });
    expect(e.ligado).toBe(true);
    expect(e.cotaPorEstudante).toBe(7);
    expect(e.podeLigar).toBe(true);
  });

  it("lê o uso do provedor do PRIMEIRO motor, na unidade `unidades`, nas janelas dia e mês", async () => {
    const lerUsoDaJanela = vi.fn<DependenciasDoEstado["lerUsoDaJanela"]>(async () => 5);
    await estadoCom({
      lerUsoDaJanela,
      lerComposicao: () => ({
        motores: ["motor-a", "motor-b"],
        motor: "motor-a",
        modelo: "m",
        versao: VERSAO,
        variaveis: [],
      }),
    });
    expect(lerUsoDaJanela.mock.calls.map(([p]) => p)).toEqual([
      { provedor: "motor-a", dimensao: "unidades", janela: "dia" },
      { provedor: "motor-a", dimensao: "unidades", janela: "mes" },
    ]);
  });
});

describe("estadoDoPainel: cada pendência liga SÓ a sua (negativos)", () => {
  const casos: [CodigoDePendencia, Partial<DependenciasDoEstado>][] = [
    ["sem-token", { ambiente: {} }],
    // A conta (marcador do baseUrl) ausente ou em branco: o motor não resolve a URL, então não está pronto.
    ["sem-token", { ambiente: { [NOME_DA_VARIAVEL_DO_TOKEN]: CANARIO_DO_TOKEN } }],
    [
      "sem-token",
      { ambiente: { [NOME_DA_VARIAVEL_DO_TOKEN]: CANARIO_DO_TOKEN, [NOME_DA_CONTA]: "  " } },
    ],
    ["sem-token", { ambiente: { [NOME_DA_CONTA]: "conta-de-teste" } }],
    ["sem-token", { ambiente: { [NOME_DA_VARIAVEL_DO_TOKEN]: "   " } }],
    ["sem-token", { ambiente: { [NOME_DA_VARIAVEL_DO_TOKEN]: "" } }],
    [
      "sem-cota",
      {
        lerConfiguracao: async () => ({
          ligado: false,
          cotaDiariaEstudante: 0,
          creditoMensalUnidades: 5,
        }),
      },
    ],
    [
      "sem-cota",
      {
        lerConfiguracao: async () => ({
          ligado: false,
          cotaDiariaEstudante: -1,
          creditoMensalUnidades: 5,
        }),
      },
    ],
    [
      "sem-credito-mensal",
      {
        lerConfiguracao: async () => ({
          ligado: false,
          cotaDiariaEstudante: 5,
          creditoMensalUnidades: 0,
        }),
      },
    ],
    ["crise-provisoria", { crise: { confirmadoPeloDono: false } }],
    ["consentimento-provisorio", { consentimento: { confirmadoPeloDono: false } }],
    ["sem-aprovacao", { aprovacaoExiste: async () => false }],
    [
      "sem-aprovacao",
      {
        aprovacaoExiste: async () => {
          throw new Error(CANARIO_DO_ERRO);
        },
      },
    ],
    ["provedor-fechado", { lerProvedor: async () => null }],
    ["provedor-fechado", { lerProvedor: async () => ({ ...provedorAberto, ativo: false }) }],
    ["provedor-fechado", { lerProvedor: async () => ({ ...provedorAberto, limiteRpm: 0 }) }],
    ["provedor-fechado", { lerProvedor: async () => ({ ...provedorAberto, limiteRpd: 0 }) }],
    [
      "provedor-fechado",
      { lerProvedor: async () => ({ ...provedorAberto, limiteUnidadesDia: 0 }) },
    ],
    [
      "provedor-fechado",
      { lerProvedor: async () => ({ ...provedorAberto, limiteConcorrencia: 0 }) },
    ],
    [
      "provedor-fechado",
      {
        lerProvedor: async () => {
          throw new Error(CANARIO_DO_ERRO);
        },
      },
    ],
  ];
  it.each(casos)("%s", async (codigo, sobre) => {
    const e = await estadoCom(sobre);
    expect(e.pendencias).toEqual([codigo]);
    expect(e.podeLigar).toBe(false);
  });

  it("um motor FECHADO no meio da cadeia basta para a pendência (todo motor precisa estar aberto)", async () => {
    const e = await estadoCom({
      lerComposicao: () => ({
        motores: ["aberto", "fechado"],
        motor: "aberto",
        modelo: "m",
        versao: VERSAO,
        variaveis: [],
      }),
      lerProvedor: async (id) =>
        id === "fechado" ? { ...provedorAberto, ativo: false } : provedorAberto,
    });
    expect(e.pendencias).toEqual(["provedor-fechado"]);
    expect(e.podeLigar).toBe(false);
  });

  it("a aprovação é conferida com o triplete (motor, modelo, versão) da composição", async () => {
    const aprovacaoExiste = vi.fn(async () => true);
    await estadoCom({ aprovacaoExiste });
    expect(aprovacaoExiste).toHaveBeenCalledWith("cloudflare", "@cf/zai-org/glm-4.7-flash", VERSAO);
  });

  it("sem motor: sem-motor, provedor-fechado e sem-aprovacao juntos; neurons nulos (não zero); o banco de aprovação nem é consultado", async () => {
    const aprovacaoExiste = vi.fn(async () => true);
    const e = await estadoCom({ lerComposicao: () => null, aprovacaoExiste });
    expect(e.pendencias).toEqual(["sem-motor", "provedor-fechado", "sem-aprovacao"]);
    expect(e.neuronsDoDia).toBeNull();
    expect(e.neuronsDoMes).toBeNull();
    expect(e.podeLigar).toBe(false);
    expect(aprovacaoExiste).not.toHaveBeenCalled();
  });

  it("configuração do motor quebrada (a composição lança): fecha como sem motor e a falha vai ao registro só pela classe", async () => {
    const registrar = vi.fn();
    const e = await estadoCom({
      lerComposicao: () => {
        throw new Error(CANARIO_DO_ERRO);
      },
      registrar,
    });
    expect(e.pendencias).toContain("sem-motor");
    expect(e.podeLigar).toBe(false);
    // O contexto é fixo; o erro vai ao `registrar` (que na produção é `registrarErro`, que só grava a classe).
    expect(registrar.mock.calls[0]?.[0]).toBe("assistente-admin-estado-composicao");
  });

  it("todas juntas, na ordem fixa do painel", async () => {
    const e = await estadoCom({
      ambiente: {},
      lerComposicao: () => null,
      lerConfiguracao: async () => ({
        ligado: false,
        cotaDiariaEstudante: 0,
        creditoMensalUnidades: 0,
      }),
      crise: { confirmadoPeloDono: false },
      consentimento: { confirmadoPeloDono: false },
    });
    expect(e.pendencias).toEqual([...CODIGOS_DE_PENDENCIA]);
    expect(e.podeLigar).toBe(false);
  });

  it("as pendências são só os códigos fixos da lista", () => {
    expect(CODIGOS_DE_PENDENCIA).toEqual([
      "sem-token",
      "sem-motor",
      "provedor-fechado",
      "sem-cota",
      "sem-credito-mensal",
      "crise-provisoria",
      "consentimento-provisorio",
      "sem-aprovacao",
    ]);
  });
});

describe("estadoDoPainel: falha fechada, nunca zero", () => {
  it("a configuração ilegível LANÇA erro de texto fixo (nunca 'desligado' com cota 0)", async () => {
    const registrar = vi.fn();
    const erro = await estadoCom({
      lerConfiguracao: async () => {
        throw new Error(CANARIO_DO_ERRO);
      },
      registrar,
    }).catch((e: unknown) => e);
    expect(erro).toBeInstanceOf(ErroDoEstadoDoPainel);
    expect(String((erro as Error).message)).not.toContain(CANARIO_DO_ERRO);
    expect((erro as Error).cause).toBeUndefined();
    expect(registrar.mock.calls[0]?.[0]).toBe("assistente-admin-estado-configuracao");
  });

  it("o uso ilegível LANÇA (nunca vira 0 neurons)", async () => {
    const erro = await estadoCom({
      lerUsoDaJanela: async () => {
        throw new Error(CANARIO_DO_ERRO);
      },
    }).catch((e: unknown) => e);
    expect(erro).toBeInstanceOf(ErroDoEstadoDoPainel);
    expect(String((erro as Error).message)).not.toContain(CANARIO_DO_ERRO);
  });

  it("um `registrar` que lança nunca derruba a leitura", async () => {
    const e = await estadoCom({
      aprovacaoExiste: async () => {
        throw new Error("x");
      },
      registrar: () => {
        throw new Error("registro quebrado");
      },
    });
    expect(e.pendencias).toEqual(["sem-aprovacao"]);
  });
});

describe("estadoDoPainel: o valor do token nunca sai", () => {
  it("chave-canário: o retorno (inclusive serializado) não contém o valor do token", async () => {
    const e = await estadoCom();
    expect(JSON.stringify(e)).not.toContain(CANARIO_DO_TOKEN);
    expect(Object.keys(e).sort()).toEqual([
      "cotaPorEstudante",
      "ligado",
      "neuronsDoDia",
      "neuronsDoMes",
      "pendencias",
      "podeLigar",
    ]);
  });

  it("nem no que vai ao registro, mesmo quando outra leitura falha", async () => {
    const registrar = vi.fn();
    await estadoCom({
      aprovacaoExiste: async () => {
        throw new Error("falha qualquer");
      },
      registrar,
    });
    expect(JSON.stringify(registrar.mock.calls)).not.toContain(CANARIO_DO_TOKEN);
  });

  it("o nome da variável é o que a composição dos motores aceita (a fonte real, não repetida à mão)", () => {
    const fonte = readFileSync(
      join(process.cwd(), "src", "modules", "assistente", "motores-do-app.ts"),
      "utf8",
    );
    expect(fonte).toContain(
      `const NOME_DA_VARIAVEL_DA_CHAVE_DO_PROVEDOR = "${NOME_DA_VARIAVEL_DO_TOKEN}";`,
    );
  });

  it("a fonte do módulo não lê o valor do token: só pergunta se a chave está presente", () => {
    const fonte = readFileSync(
      join(process.cwd(), "src", "modules", "assistente", "admin-estado.ts"),
      "utf8",
    );
    const leituras = fonte.match(/ambiente\[/g) ?? [];
    expect(leituras).toHaveLength(1);
    expect(fonte).not.toMatch(/process\.env\.CLOUDFLARE_API_TOKEN/);
  });
});
