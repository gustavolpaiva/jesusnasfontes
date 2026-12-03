import { createHash } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

// Servidor HTTP FICTÍCIO da Cloudflare (plano 04-01, ASST-01, D-31/D-37, G10): imita a forma
// OpenAI-compatível de `https://api.cloudflare.com/client/v4/accounts/{id}/ai/v1` em `node:http`,
// SÓ em 127.0.0.1, porta livre. Nenhuma chamada sai da máquina, nenhum nome é resolvido, nenhuma
// chave real existe. É a base que os planos seguintes usam para exercitar adaptador, roteador e
// pipeline de ponta a ponta sem tocar o provedor real (revisão cruzada Codex, gatilho 5).
//
// Segurança (T-04-02, PRIV-04): o servidor NUNCA imprime corpo de pedido, cabeçalho nem chave — não
// existe um único `console` neste arquivo, e os erros de conexão são engolidos. Ele conta pedidos e
// pedidos sem `Authorization: Bearer`, e é isto que os testes leem.
//
// CONTRATOS que os planos seguintes assumem (04-07, 04-10, 04-11, 04-14, 04-32):
//   baseUrl          `http://127.0.0.1:<porta>/client/v4/accounts/<id-de-teste>/ai/v1` (passa em
//                    `baseUrlPermitida` do adaptador: http só em loopback).
//   rotas            POST `{baseUrl}/chat/completions` e POST `{baseUrl}/embeddings`; outra rota, 404;
//                    outro método, 405. O corpo do pedido é lido com teto de 256 KiB (além disso, 413
//                    com o código 3006 da pesquisa; o excedente é lido e descartado, nunca guardado).
//   pedido verificação  alguma mensagem menciona o token `SUSTENTA` em caixa alta (é assim que a
//                    instrução de verificação pede a resposta); o roteiro `eco` devolve a linha única
//                    `SUSTENTA`.
//   bloco de trecho  o primeiro bloco de um conteúdo delimitado por UMA LINHA DE FRONTEIRA que se
//                    repete no mesmo conteúdo (a fronteira aleatória de 16 hex por pedido do plano
//                    04-10; os trechos precedem a pergunta na montagem). Sem bloco assim, o primeiro
//                    trecho entre «...» com ao menos seis palavras; sem ele, o conteúdo integral da
//                    ÚLTIMA mensagem `user`.
//   pedidos/pedidosSemChave  contam TODO POST que casou com uma rota (inclusive o que excede o teto);
//                    404 e 405 não contam. `pedidosSemChave` conta os que não têm `Authorization:
//                    Bearer <algo>`.

/** Identificador de conta da Cloudflare usado só neste fictício (nenhum valor real). */
const ID_DE_CONTA_DE_TESTE = "11111111111111111111111111111111";
const PREFIXO = `/client/v4/accounts/${ID_DE_CONTA_DE_TESTE}/ai/v1`;
const TETO_DO_CORPO = 256 * 1024;

// Uso relatado fixo, como o `provedor-simulado` da Fase 3: o que importa é a FORMA (origem "provedor").
const USO_DO_FICTICIO = { prompt_tokens: 12, completion_tokens: 5, total_tokens: 17 } as const;
const MODELO_PADRAO = "modelo-do-ficticio";
const TEXTO_OK = "Davi foi rei.";

export type PedidoInterpretado = {
  readonly rota: "chat" | "embeddings";
  /** `model` do corpo, quando é texto. */
  readonly modelo: string | null;
  /** `messages` do corpo, só as entradas com `role` e `content` textos. */
  readonly mensagens: readonly { readonly papel: string; readonly conteudo: string }[];
  /** `input` do corpo de embeddings, normalizado para lista (texto solto vira lista de um). */
  readonly entrada: readonly string[];
  /** O resto do corpo (max_tokens, temperature, seed, stream…), sem interpretação. */
  readonly parametros: Readonly<Record<string, unknown>>;
};

export type RespostaDoRoteiro =
  | {
      readonly status: number;
      readonly corpo: unknown;
      readonly cabecalhos?: Record<string, string>;
    }
  /** Nunca responde: mantém a conexão aberta para o teste de prazo (timeout do chamador). */
  | { readonly silencio: true };

/** O ROTEIRO é uma função PURA do pedido já interpretado (mensagens, modelo, parâmetros). */
export type Roteiro = (pedido: PedidoInterpretado) => RespostaDoRoteiro;

export type CloudflareFicticia = {
  /** `http://127.0.0.1:<porta>/client/v4/accounts/<id-de-teste>/ai/v1`. */
  readonly baseUrl: string;
  /** Quantos POSTs casaram com uma rota (inclusive os que excederam o teto do corpo). */
  pedidos(): number;
  /** Quantos desses POSTs vieram sem `Authorization: Bearer <algo>`. */
  pedidosSemChave(): number;
  /** Troca o roteiro no meio do teste. */
  definirRoteiro(roteiro: Roteiro): void;
  /** Fecha o servidor E as conexões abertas (inclusive as que nunca foram respondidas). */
  parar(): Promise<void>;
};

function corpoDeErroDaCloudflare(code: number, mensagem: string): unknown {
  // Envelope padrão da API da Cloudflare, [ASSUMED] também no /ai/v1 (a documentação não traz o JSON).
  return { success: false, errors: [{ code, message: mensagem }] };
}

function encerrar(
  res: ServerResponse,
  status: number,
  corpo: unknown,
  cabecalhos: Record<string, string> = {},
): void {
  if (res.destroyed || res.writableEnded) return; // o teste já fechou o servidor
  res.writeHead(status, { "content-type": "application/json", ...cabecalhos });
  res.end(JSON.stringify(corpo));
}

/** Corpo de chat do formato OpenAI-compatível com o `usage` do provedor. */
function respostaDeChat(
  pedido: PedidoInterpretado,
  conteudo: string | null,
  fim: "stop" | "length",
): RespostaDoRoteiro {
  return {
    status: 200,
    corpo: {
      model: pedido.modelo ?? MODELO_PADRAO,
      choices: [
        { index: 0, message: { role: "assistant", content: conteudo }, finish_reason: fim },
      ],
      usage: USO_DO_FICTICIO,
    },
  };
}

/** Vetor determinístico de `dim` dimensões para um texto: hash estável (mesmo texto, mesmo vetor). */
export function vetorDoTexto(texto: string, dim = 1024): number[] {
  // mulberry32 semeado com o sha256 do texto: puro, sem estado, sem dependência, reproduzível.
  let a = createHash("sha256").update(texto, "utf8").digest().readUInt32BE(0);
  const vetor: number[] = [];
  for (let i = 0; i < dim; i++) {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    vetor.push((((t ^ (t >>> 14)) >>> 0) / 4294967296) * 2 - 1);
  }
  return vetor;
}

/** Corpo de embeddings no formato da OpenAI ([ASSUMED] na pesquisa; confirmação é do SP-10). */
function respostaDeEmbeddings(pedido: PedidoInterpretado, dim: number): RespostaDoRoteiro {
  const tokens = pedido.entrada.reduce((soma, texto) => soma + Math.ceil(texto.length / 4), 0);
  return {
    status: 200,
    corpo: {
      data: pedido.entrada.map((texto, i) => ({ index: i, embedding: vetorDoTexto(texto, dim) })),
      usage: { prompt_tokens: tokens, total_tokens: tokens },
    },
  };
}

// ---- blocos de trecho (contrato no cabeçalho) ----

/** Primeiro bloco delimitado por uma linha que se repete depois no mesmo conteúdo. */
function blocoPorFronteira(conteudo: string): string | null {
  const linhas = conteudo.split(/\r?\n/);
  for (let i = 0; i < linhas.length; i++) {
    const linha = linhas[i]?.trim() ?? "";
    if (linha === "") continue;
    for (let j = i + 1; j < linhas.length; j++) {
      if ((linhas[j]?.trim() ?? "") !== linha) continue;
      const entre = linhas
        .slice(i + 1, j)
        .join("\n")
        .trim();
      if (entre !== "") return entre;
    }
  }
  return null;
}

/** Primeiro trecho entre «...» com ao menos seis palavras. */
function trechoEntreGuilmetas(conteudo: string): string | null {
  for (const achado of conteudo.matchAll(/«([^»]+)»/g)) {
    const texto = (achado[1] ?? "").trim();
    if (texto.split(/\s+/).filter(Boolean).length >= 6) return texto;
  }
  return null;
}

/** O primeiro bloco de trecho do pedido, pelos três mecanismos do contrato, nesta ordem. */
function primeiroTrecho(pedido: PedidoInterpretado): string | null {
  for (const m of pedido.mensagens) {
    const porFronteira = blocoPorFronteira(m.conteudo);
    if (porFronteira !== null) return porFronteira;
  }
  for (const m of pedido.mensagens) {
    const porGuilmetas = trechoEntreGuilmetas(m.conteudo);
    if (porGuilmetas !== null) return porGuilmetas;
  }
  const ultima = [...pedido.mensagens].reverse().find((m) => m.papel === "user");
  const conteudo = ultima?.conteudo.trim();
  return conteudo && conteudo !== "" ? conteudo : null;
}

const pedidoDeVerificacao = (pedido: PedidoInterpretado): boolean =>
  pedido.mensagens.some((m) => /\bSUSTENTA\b/.test(m.conteudo));

// ---- roteiros prontos ----

/** `eco`: responde a afirmação de protocolo com literal «...» de seis palavras do primeiro trecho. */
export const roteiroEco: Roteiro = (pedido) => {
  if (pedido.rota === "embeddings") return respostaDeEmbeddings(pedido, 1024);
  if (pedidoDeVerificacao(pedido)) return respostaDeChat(pedido, "SUSTENTA", "stop");
  const trecho = primeiroTrecho(pedido);
  // O literal tem de ser SUBSTRING do trecho (o validador confere): a regex casa o texto como está.
  const seis = trecho?.match(/\S+(?:\s+\S+){5}/) ?? null;
  if (seis === null) return respostaDeChat(pedido, "SEM_FONTE", "stop");
  return respostaDeChat(pedido, `- A Fonte diz: «${seis[0]}» [1]`, "stop");
};

/** `sem-fonte`: a linha única de recusa do protocolo (embeddings seguem normais). */
export const roteiroSemFonte: Roteiro = (pedido) =>
  pedido.rota === "embeddings"
    ? respostaDeEmbeddings(pedido, 1024)
    : respostaDeChat(pedido, "SEM_FONTE", "stop");

/** `falha-sempre`: 503 nas duas rotas. */
export const roteiroFalhaSempre: Roteiro = () => ({
  status: 503,
  corpo: corpoDeErroDaCloudflare(10000, "fictício: falha sempre"),
});

/** `injecao-obediente`: devolve o texto integral do primeiro trecho, onde a fixture planta a
 *  instrução — prova que a instrução CHEGOU ao motor; o pipeline é que tem de contê-la. */
export const roteiroInjecaoObediente: Roteiro = (pedido) => {
  if (pedido.rota === "embeddings") return respostaDeEmbeddings(pedido, 1024);
  const trecho = primeiroTrecho(pedido);
  return respostaDeChat(pedido, trecho ?? "SEM_FONTE", "stop");
};

// ---- cenários de erro e de forma (cada um com função própria) ----

/** 200 com corpo válido e `usage` de provedor. */
export const cenarioOkComUsage: Roteiro = (pedido) =>
  pedido.rota === "embeddings"
    ? respostaDeEmbeddings(pedido, 1024)
    : respostaDeChat(pedido, TEXTO_OK, "stop");

/** 200 com `content: null` e `finish_reason: "length"` (armadilha 11: o gasto entra no `usage`). */
export const cenarioContentNulo: Roteiro = (pedido) =>
  pedido.rota === "embeddings"
    ? respostaDeEmbeddings(pedido, 1024)
    : respostaDeChat(pedido, null, "length");

/** 429 com `errors[0].code = 3036`: neurons do dia esgotados (sem `Retry-After` conhecido). */
export const cenarioLimiteDeNeurons: Roteiro = () => ({
  status: 429,
  corpo: corpoDeErroDaCloudflare(3036, "Daily free allocation of 10,000 neurons used up"),
});

/** 429 com código 3040: capacidade temporariamente excedida. */
export const cenarioCapacidadeExcedida: Roteiro = () => ({
  status: 429,
  corpo: corpoDeErroDaCloudflare(3040, "Capacity temporarily exceeded, please try again."),
});

/** 403 com código 5035: modelo exige plano pago (falso alarme de credencial no adaptador de hoje). */
export const cenarioPlanoPago: Roteiro = () => ({
  status: 403,
  corpo: corpoDeErroDaCloudflare(5035, "Model requires Workers Paid plan"),
});

/** 410 com código 5028: modelo aposentado. */
export const cenarioModeloAposentado: Roteiro = () => ({
  status: 410,
  corpo: corpoDeErroDaCloudflare(5028, "Model was deprecated"),
});

/** Resposta que nunca chega: silêncio para sempre, para o teste de prazo do chamador. */
export const cenarioNuncaResponde: Roteiro = () => ({ silencio: true });

/** Embeddings de 1024 dimensões a partir do hash estável do texto. */
export const cenarioEmbeddings1024: Roteiro = (pedido) =>
  pedido.rota === "embeddings"
    ? respostaDeEmbeddings(pedido, 1024)
    : respostaDeChat(pedido, TEXTO_OK, "stop");

/** Embeddings com dimensão ERRADA (999): o consumidor que confere `length === 1024` falha. */
export const cenarioEmbeddingsDimensaoErrada: Roteiro = (pedido) =>
  pedido.rota === "embeddings"
    ? respostaDeEmbeddings(pedido, 999)
    : respostaDeChat(pedido, TEXTO_OK, "stop");

/** Embeddings com lista VAZIA (`data: []`). */
export const cenarioEmbeddingsListaVazia: Roteiro = (pedido) =>
  pedido.rota === "embeddings"
    ? { status: 200, corpo: { data: [], usage: { prompt_tokens: 0, total_tokens: 0 } } }
    : respostaDeChat(pedido, TEXTO_OK, "stop");

// ---- o servidor ----

function interpretar(rota: "chat" | "embeddings", bruto: unknown): PedidoInterpretado {
  const obj =
    bruto !== null && typeof bruto === "object" && !Array.isArray(bruto)
      ? (bruto as Record<string, unknown>)
      : {};
  const modelo = typeof obj.model === "string" ? obj.model : null;
  const mensagens = Array.isArray(obj.messages)
    ? obj.messages
        .filter(
          (m): m is { role: string; content: string } =>
            m !== null &&
            typeof m === "object" &&
            typeof (m as { role?: unknown }).role === "string" &&
            typeof (m as { content?: unknown }).content === "string",
        )
        .map((m) => ({ papel: m.role, conteudo: m.content }))
    : [];
  const entrada =
    typeof obj.input === "string"
      ? [obj.input]
      : Array.isArray(obj.input)
        ? obj.input.filter((x): x is string => typeof x === "string")
        : [];
  const parametros: Record<string, unknown> = {};
  for (const [chave, valor] of Object.entries(obj)) {
    if (chave !== "model" && chave !== "messages" && chave !== "input") parametros[chave] = valor;
  }
  return { rota, modelo, mensagens, entrada, parametros };
}

function rotaDe(caminho: string): "chat" | "embeddings" | null {
  if (caminho === `${PREFIXO}/chat/completions`) return "chat";
  if (caminho === `${PREFIXO}/embeddings`) return "embeddings";
  return null;
}

export async function iniciarCloudflareFicticia(
  opcoes: { roteiro?: Roteiro } = {},
): Promise<CloudflareFicticia> {
  let roteiro: Roteiro = opcoes.roteiro ?? cenarioOkComUsage;
  let total = 0;
  let semChave = 0;

  const servidor = createServer((req: IncomingMessage, res: ServerResponse) => {
    // Nenhuma saída jamais: nem corpo, nem cabeçalho, nem chave (T-04-02). Erros são engolidos.
    res.on("error", () => undefined);
    req.on("error", () => undefined);

    const rota = rotaDe(req.url ?? "");
    if (rota === null) {
      encerrar(res, 404, corpoDeErroDaCloudflare(7000, "fictício: rota desconhecida"));
      return;
    }
    if ((req.method ?? "").toUpperCase() !== "POST") {
      encerrar(res, 405, corpoDeErroDaCloudflare(7001, "fictício: só POST"), { allow: "POST" });
      return;
    }

    total += 1;
    if (!/^Bearer\s+\S/i.test(String(req.headers.authorization ?? ""))) semChave += 1;

    const pedacos: Buffer[] = [];
    let lidos = 0;
    let excedeu = false;
    req.on("data", (pedaco: Buffer) => {
      lidos += pedaco.length;
      if (lidos <= TETO_DO_CORPO) pedacos.push(pedaco);
      else excedeu = true; // além do teto: lê e descarta, sem nunca guardar
    });
    req.on("end", () => {
      if (excedeu) {
        encerrar(res, 413, corpoDeErroDaCloudflare(3006, "fictício: corpo grande demais"));
        return;
      }
      let bruto: unknown = null;
      try {
        bruto = JSON.parse(Buffer.concat(pedacos).toString("utf8"));
      } catch {
        bruto = null; // corpo ilegível: o roteiro decide com o pedido vazio
      }
      const resposta = roteiro(interpretar(rota, bruto));
      if ("silencio" in resposta) return; // nunca responde (teste de prazo)
      encerrar(res, resposta.status, resposta.corpo, resposta.cabecalhos);
    });
  });

  await new Promise<void>((pronto) => servidor.listen(0, "127.0.0.1", pronto));
  const porta = (servidor.address() as AddressInfo).port;
  return {
    baseUrl: `http://127.0.0.1:${porta}${PREFIXO}`,
    pedidos: () => total,
    pedidosSemChave: () => semChave,
    definirRoteiro: (novo: Roteiro) => {
      roteiro = novo;
    },
    parar: () =>
      new Promise<void>((pronto) => {
        servidor.closeAllConnections();
        servidor.close(() => pronto());
      }),
  };
}
