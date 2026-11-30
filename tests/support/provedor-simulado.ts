import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

// Servidor HTTP de TESTE que imita o formato OpenAI-compatível (`POST {base}/chat/completions`) para o
// contrato da porta de provedor (plano 03-54, T3.1, ASST-11, D-24). Só 127.0.0.1, porta efêmera:
// nenhuma chamada sai da máquina, nenhum nome é resolvido e nenhuma chave real existe (D-31, D-37,
// `provedor-sem-sandbox`, T-03-78).
//
// `subirProvedorSimulado(comportamento)` devolve `{ url, chamadas(), fechar() }`:
//   url        `http://127.0.0.1:<porta>` — a baseUrl da configuração do adaptador aponta para cá
//   chamadas() o que o servidor recebeu: caminho, corpo e SE o cabeçalho de autorização veio
//              (o VALOR nunca é guardado: a chave não pode vazar pelo registro)
//   fechar()   encerra o servidor e TODAS as conexões, inclusive as que nunca foram respondidas

export type Comportamento =
  | "ok-com-uso" // 200 com corpo válido e `usage`
  | "ok-sem-uso" // 200 com corpo válido sem `usage`
  | "429-com-retry-after" // 429 com `Retry-After: 2` (segundos)
  | "503"
  | "nunca-responde" // recebe e registra o pedido, e nunca responde: prova o timeout
  | "410"
  | "corpo-invalido" // 200 com corpo que não é JSON
  | "401"
  | { lento: number }; // 200 com corpo válido depois de `lento` milissegundos

export type ChamadaNoServidor = {
  caminho: string;
  corpo: string;
  /** true se o cabeçalho de autorização veio; o valor nunca é registrado. */
  autorizacao: boolean;
};

export type ProvedorSimulado = {
  url: string;
  chamadas(): ChamadaNoServidor[];
  fechar(): Promise<void>;
};

/** Texto e uso que o servidor devolve nos comportamentos de sucesso (o teste calcula o esperado com eles). */
export const TEXTO_RESPOSTA = "Davi foi rei.";
export const USO_RESPOSTA = { entrada: 12, saida: 5, total: 17 } as const;

const CORPO_ERRO = JSON.stringify({ error: { message: "fictício" } });

function corpoOk(comUso: boolean): string {
  return JSON.stringify({
    model: "modelo-do-simulado",
    choices: [
      { index: 0, message: { role: "assistant", content: TEXTO_RESPOSTA }, finish_reason: "stop" },
    ],
    ...(comUso
      ? {
          usage: {
            prompt_tokens: USO_RESPOSTA.entrada,
            completion_tokens: USO_RESPOSTA.saida,
            total_tokens: USO_RESPOSTA.total,
          },
        }
      : {}),
  });
}

function encerrar(
  res: ServerResponse,
  corpo: string,
  status = 200,
  cabecalhos: Record<string, string> = {},
): void {
  if (res.destroyed || res.writableEnded) return; // o teste já fechou o servidor
  res.writeHead(status, { "content-type": "application/json", ...cabecalhos });
  res.end(corpo);
}

function responder(comportamento: Comportamento, res: ServerResponse): void {
  if (comportamento === "nunca-responde") return; // silêncio para sempre
  if (typeof comportamento !== "string") {
    setTimeout(() => encerrar(res, corpoOk(true)), comportamento.lento);
    return;
  }
  if (comportamento === "ok-com-uso") {
    encerrar(res, corpoOk(true));
    return;
  }
  if (comportamento === "ok-sem-uso") {
    encerrar(res, corpoOk(false));
    return;
  }
  if (comportamento === "429-com-retry-after") {
    encerrar(res, CORPO_ERRO, 429, { "retry-after": "2" });
    return;
  }
  if (comportamento === "503") {
    encerrar(res, CORPO_ERRO, 503);
    return;
  }
  if (comportamento === "410") {
    encerrar(res, CORPO_ERRO, 410);
    return;
  }
  if (comportamento === "corpo-invalido") {
    encerrar(res, "isto não é JSON");
    return;
  }
  // só resta "401"
  encerrar(res, CORPO_ERRO, 401);
}

export async function subirProvedorSimulado(
  comportamento: Comportamento,
): Promise<ProvedorSimulado> {
  const recebidas: ChamadaNoServidor[] = [];
  const servidor = createServer((req: IncomingMessage, res: ServerResponse) => {
    res.on("error", () => undefined); // cliente desistiu (timeout): nada a fazer
    const pedacos: Buffer[] = [];
    req.on("error", () => undefined);
    req.on("data", (pedaco: Buffer) => pedacos.push(pedaco));
    req.on("end", () => {
      recebidas.push({
        caminho: req.url ?? "/",
        corpo: Buffer.concat(pedacos).toString("utf8"),
        // se o cabeçalho de autorização veio — o VALOR nunca é guardado
        autorizacao:
          typeof req.headers.authorization === "string" && req.headers.authorization !== "",
      });
      responder(comportamento, res);
    });
  });
  await new Promise<void>((pronto) => servidor.listen(0, "127.0.0.1", pronto));
  const porta = (servidor.address() as AddressInfo).port;
  return {
    url: `http://127.0.0.1:${porta}`,
    chamadas: () => [...recebidas],
    fechar: () =>
      new Promise<void>((pronto) => {
        servidor.closeAllConnections();
        servidor.close(() => pronto());
      }),
  };
}
