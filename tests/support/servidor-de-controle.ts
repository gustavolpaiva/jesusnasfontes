import { createServer } from "node:http";
import type { AddressInfo, Socket } from "node:net";

// Servidor de CONTROLE de teste (plano 05-04, PROP-02). Serve para provar que o sistema nunca acessa o
// endereço informado numa Proposta de fonte: o teste põe `url()` no campo Endereço, percorre o fluxo
// inteiro e exige `contagem()` em zero conexões e zero requisições.
//
// Só 127.0.0.1, porta escolhida pelo sistema: nada sai da máquina. Conta CONEXÕES TCP (evento
// `connection`) além de requisições HTTP, porque uma pré-conexão sem requisição também seria acesso ao
// endereço. Responde 200 a qualquer método e caminho. Nunca guarda corpo, cabeçalho, origem nem texto da
// requisição: só método e caminho.
//
// ATENÇÃO a quem usa: contagem 0 só vale depois do controle positivo no MESMO teste (um fetch do próprio
// teste a `url()` leva a 1 e 1, e `reiniciar()` volta a 0). Sem isso, "0" pode ser instrumento cego.

export type ContagemDoServidor = { conexoes: number; requisicoes: number };
export type RequisicaoRegistrada = { metodo: string; caminho: string };

export type ServidorDeControle = {
  porta: number;
  url(caminho?: string): string;
  contagem(): ContagemDoServidor;
  requisicoes(): RequisicaoRegistrada[];
  reiniciar(): void;
  fechar(): Promise<void>;
};

const CORPO_FIXO = "ok";

export async function iniciarServidorDeControle(): Promise<ServidorDeControle> {
  let conexoes = 0;
  let registro: RequisicaoRegistrada[] = [];
  const abertas = new Set<Socket>();

  const servidor = createServer((req, res) => {
    // Só método e caminho; o corpo é descartado sem ser lido para texto.
    registro.push({ metodo: req.method ?? "", caminho: req.url ?? "" });
    req.resume();
    res.statusCode = 200;
    res.setHeader("content-type", "text/plain");
    res.end(CORPO_FIXO);
  });

  servidor.on("connection", (socket) => {
    conexoes += 1;
    abertas.add(socket);
    socket.on("close", () => abertas.delete(socket));
    socket.on("error", () => {}); // reset do outro lado não é falha do instrumento
  });

  await new Promise<void>((resolve, reject) => {
    servidor.once("error", reject);
    servidor.listen(0, "127.0.0.1", () => {
      servidor.off("error", reject);
      resolve();
    });
  });
  const porta = (servidor.address() as AddressInfo).port;

  let fechado: Promise<void> | undefined;

  return {
    porta,
    url: (caminho = "/") =>
      `http://127.0.0.1:${porta}${caminho.startsWith("/") ? caminho : `/${caminho}`}`,
    contagem: () => ({ conexoes, requisicoes: registro.length }),
    requisicoes: () => registro.map((r) => ({ ...r })),
    reiniciar: () => {
      conexoes = 0;
      registro = [];
    },
    fechar: () => {
      fechado ??= new Promise<void>((resolve) => {
        servidor.close(() => resolve());
        for (const socket of abertas) socket.destroy();
      });
      return fechado;
    },
  };
}
