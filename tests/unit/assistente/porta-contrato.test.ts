import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  type ConfiguracaoDoAdaptador,
  criarAdaptadorOpenAi,
} from "@/modules/assistente/adaptador-openai";
import type { PedidoGerar, RespostaGerada, Resultado } from "@/modules/assistente/porta";
import {
  type Comportamento,
  type ProvedorSimulado,
  subirProvedorSimulado,
  TEXTO_RESPOSTA,
  USO_RESPOSTA,
} from "../../support/provedor-simulado";

// Contrato da porta de provedor (T3.1, ASST-11, D-24, D-37): a MESMA chamada passa pelo adaptador
// trocando SÓ a configuração — uma base com a forma da Cloudflare (`/client/v4/accounts/{CONTA}/ai/v1`,
// marcador resolvido do ambiente de teste por nome) e duas bases genéricas distintas. O oráculo é o
// servidor simulado em 127.0.0.1: nenhuma chamada sai da máquina, nenhum nome é resolvido e nenhuma
// chave real existe (D-31, D-37, `provedor-sem-sandbox`).
//
// A chave é um valor sentinela entregue ao ambiente de teste sob o NOME da variável: o adaptador só
// conhece o nome, e a sentinela nunca pode aparecer em retorno, log, corpo registrado ou saída.

// Sentinela montada em tempo de execução: nenhuma sequência com cara de chave no texto versionado (portão público).
const CHAVE = ["SENTINELA", "chave", "FICTICIA", "9f3c1b"].join("-");
const NOME_DA_CHAVE = "CHAVE_DO_CONTRATO_DE_TESTE";
const NOME_DA_CONTA = "CLOUDFLARE_ACCOUNT_ID";
const CONTA = "conta123";
const AMBIENTE: Record<string, string | undefined> = {
  [NOME_DA_CHAVE]: CHAVE,
  [NOME_DA_CONTA]: CONTA,
};

const MENSAGENS: PedidoGerar["mensagens"] = [
  { papel: "system", conteudo: "Responda em português." },
  { papel: "user", conteudo: "Quem foi Davi?" },
];

function pedido(): PedidoGerar {
  return {
    mensagens: MENSAGENS,
    maxTokens: 256,
    temperatura: 0.2,
    sinal: new AbortController().signal,
  };
}

// As três configurações: só isto muda entre as chamadas; o código do adaptador nunca é tocado.
// Os timeoutMs são distintos de propósito: o prazo tem de vir da configuração, não de uma constante.
const FORMAS = [
  {
    id: "cloudflare",
    modelo: "@cf/modelo-de-teste",
    timeoutMs: 450,
    baseUrl: (url: string) => `${url}/client/v4/accounts/{${NOME_DA_CONTA}}/ai/v1`,
    caminho: `/client/v4/accounts/${CONTA}/ai/v1/chat/completions`,
  },
  {
    id: "generico-a",
    modelo: "modelo-generico-a",
    timeoutMs: 500,
    baseUrl: (url: string) => `${url}/v1`,
    caminho: "/v1/chat/completions",
  },
  {
    id: "generico-b",
    modelo: "modelo-generico-b",
    timeoutMs: 550,
    baseUrl: (url: string) => `${url}/api/v1`,
    caminho: "/api/v1/chat/completions",
  },
] as const;

const servidores: ProvedorSimulado[] = [];
let saidaDeErro: string[] = [];

beforeEach(() => {
  saidaDeErro = [];
  vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
    saidaDeErro.push(args.map(String).join(" "));
  });
});
afterEach(async () => {
  vi.restoreAllMocks();
  // o servidor é fechado mesmo quando o teste falha no meio
  await Promise.all(servidores.splice(0).map((servidor) => servidor.fechar()));
});

function configuracao(forma: (typeof FORMAS)[number], url: string): ConfiguracaoDoAdaptador {
  return {
    id: forma.id,
    baseUrl: forma.baseUrl(url),
    modelo: forma.modelo,
    nomeDaVariavelDaChave: NOME_DA_CHAVE,
    timeoutMs: forma.timeoutMs,
  };
}

async function rodarContrato(comportamento: Comportamento) {
  const servidor = await subirProvedorSimulado(comportamento);
  servidores.push(servidor);
  const resultados: Resultado<RespostaGerada>[] = [];
  for (const forma of FORMAS) {
    const porta = criarAdaptadorOpenAi(configuracao(forma, servidor.url), { ambiente: AMBIENTE });
    resultados.push(await porta.gerar(pedido()));
  }
  return { servidor, resultados };
}

/** A MESMA chamada vista pelo servidor: caminho da configuração, autorização presente (nunca o valor). */
function conferirChamadas(servidor: ProvedorSimulado): void {
  const chamadas = servidor.chamadas();
  expect(chamadas).toHaveLength(FORMAS.length);
  for (const [i, chamada] of chamadas.entries()) {
    const forma = FORMAS[i];
    if (forma === undefined) throw new Error("chamada sem configuração correspondente");
    expect(chamada.caminho, `configuração ${forma.id}`).toBe(forma.caminho);
    expect(chamada.autorizacao, `configuração ${forma.id}`).toBe(true);
    const corpo = JSON.parse(chamada.corpo) as Record<string, unknown>;
    expect(corpo, `configuração ${forma.id}`).toMatchObject({
      model: forma.modelo,
      max_tokens: 256,
      temperature: 0.2,
      stream: false,
    });
    expect(corpo.messages, `configuração ${forma.id}`).toEqual([
      { role: "system", content: "Responda em português." },
      { role: "user", content: "Quem foi Davi?" },
    ]);
  }
}

/** A sentinela da chave não aparece em nenhuma saída do teste. */
function semSentinela(...oQue: unknown[]): void {
  expect(oQue.map((visto) => JSON.stringify(visto)).join("\n")).not.toContain(CHAVE);
  expect(saidaDeErro.join("\n")).not.toContain(CHAVE);
}

describe("contrato da porta por configuração (T3.1)", () => {
  it("ok-com-uso: texto, fim, uso do provedor e o modelo da configuração", async () => {
    const { servidor, resultados } = await rodarContrato("ok-com-uso");
    for (const [i, resultado] of resultados.entries()) {
      const forma = FORMAS[i];
      if (forma === undefined) throw new Error("resultado sem configuração correspondente");
      expect(resultado, `configuração ${forma.id}`).toEqual({
        ok: true,
        valor: {
          texto: TEXTO_RESPOSTA,
          fim: "stop",
          uso: { ...USO_RESPOSTA, origem: "provedor", unidades: null },
          modelo: forma.modelo,
        },
      });
    }
    conferirChamadas(servidor);
    semSentinela(resultados, servidor.chamadas());
  });

  it("ok-sem-uso: uso estimado (caracteres/4) e marcado, nunca do provedor", async () => {
    const { servidor, resultados } = await rodarContrato("ok-sem-uso");
    const entrada = Math.ceil(MENSAGENS.reduce((soma, m) => soma + m.conteudo.length, 0) / 4);
    const saida = Math.ceil(TEXTO_RESPOSTA.length / 4);
    for (const [i, resultado] of resultados.entries()) {
      const forma = FORMAS[i];
      if (forma === undefined) throw new Error("resultado sem configuração correspondente");
      expect(resultado, `configuração ${forma.id}`).toEqual({
        ok: true,
        valor: {
          texto: TEXTO_RESPOSTA,
          fim: "stop",
          uso: { entrada, saida, total: entrada + saida, origem: "estimado" },
          modelo: forma.modelo,
        },
      });
    }
    conferirChamadas(servidor);
    semSentinela(resultados, servidor.chamadas());
  });

  it("429-com-retry-after: limite_de_taxa com a espera do cabeçalho em segundos", async () => {
    const { servidor, resultados } = await rodarContrato("429-com-retry-after");
    for (const [i, resultado] of resultados.entries()) {
      const forma = FORMAS[i];
      if (forma === undefined) throw new Error("resultado sem configuração correspondente");
      expect(resultado, `configuração ${forma.id}`).toEqual({
        ok: false,
        erro: { classe: "limite_de_taxa", http: 429, retryAposMs: 2_000 },
      });
    }
    conferirChamadas(servidor);
    semSentinela(resultados, servidor.chamadas());
  });

  it("503: indisponivel", async () => {
    const { servidor, resultados } = await rodarContrato("503");
    for (const [i, resultado] of resultados.entries()) {
      const forma = FORMAS[i];
      if (forma === undefined) throw new Error("resultado sem configuração correspondente");
      expect(resultado, `configuração ${forma.id}`).toEqual({
        ok: false,
        erro: { classe: "indisponivel", http: 503 },
      });
    }
    conferirChamadas(servidor);
    semSentinela(resultados, servidor.chamadas());
  });

  it("nunca-responde: timeout com o timeoutMs curto da própria configuração", async () => {
    const servidor = await subirProvedorSimulado("nunca-responde");
    servidores.push(servidor);
    for (const forma of FORMAS) {
      const porta = criarAdaptadorOpenAi(configuracao(forma, servidor.url), { ambiente: AMBIENTE });
      const antes = Date.now();
      const resultado = await porta.gerar(pedido());
      const demorou = Date.now() - antes;
      expect(resultado, `configuração ${forma.id}`).toEqual({
        ok: false,
        erro: { classe: "timeout" },
      });
      // o prazo é o da CONFIGURAÇÃO (450/500/550 ms), não uma constante do adaptador
      expect(demorou).toBeGreaterThanOrEqual(forma.timeoutMs - 20);
      expect(demorou).toBeLessThanOrEqual(forma.timeoutMs + 5_000);
    }
    conferirChamadas(servidor); // os três pedidos chegaram ao servidor
    semSentinela(servidor.chamadas());
  });

  it("410: modelo_aposentado", async () => {
    const { servidor, resultados } = await rodarContrato("410");
    for (const [i, resultado] of resultados.entries()) {
      const forma = FORMAS[i];
      if (forma === undefined) throw new Error("resultado sem configuração correspondente");
      expect(resultado, `configuração ${forma.id}`).toEqual({
        ok: false,
        erro: { classe: "modelo_aposentado", http: 410 },
      });
    }
    conferirChamadas(servidor);
    semSentinela(resultados, servidor.chamadas());
  });

  it("corpo-invalido: resposta_invalida com http 200", async () => {
    const { servidor, resultados } = await rodarContrato("corpo-invalido");
    for (const [i, resultado] of resultados.entries()) {
      const forma = FORMAS[i];
      if (forma === undefined) throw new Error("resultado sem configuração correspondente");
      expect(resultado, `configuração ${forma.id}`).toEqual({
        ok: false,
        erro: { classe: "resposta_invalida", http: 200 },
      });
    }
    conferirChamadas(servidor);
    semSentinela(resultados, servidor.chamadas());
  });

  it("401: autenticacao", async () => {
    const { servidor, resultados } = await rodarContrato("401");
    for (const [i, resultado] of resultados.entries()) {
      const forma = FORMAS[i];
      if (forma === undefined) throw new Error("resultado sem configuração correspondente");
      expect(resultado, `configuração ${forma.id}`).toEqual({
        ok: false,
        erro: { classe: "autenticacao", http: 401 },
      });
    }
    conferirChamadas(servidor);
    semSentinela(resultados, servidor.chamadas());
  });

  it("lento(ms): resposta que chega dentro do timeoutMs da configuração é sucesso", async () => {
    const { servidor, resultados } = await rodarContrato({ lento: 40 });
    for (const [i, resultado] of resultados.entries()) {
      const forma = FORMAS[i];
      if (forma === undefined) throw new Error("resultado sem configuração correspondente");
      expect(resultado, `configuração ${forma.id}`).toEqual({
        ok: true,
        valor: {
          texto: TEXTO_RESPOSTA,
          fim: "stop",
          uso: { ...USO_RESPOSTA, origem: "provedor", unidades: null },
          modelo: forma.modelo,
        },
      });
    }
    conferirChamadas(servidor);
    semSentinela(resultados, servidor.chamadas());
  });
});
