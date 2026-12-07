// Plano 05-04: o instrumento que prova PROP-02 ("o endereço da Proposta nunca é acessado") precisa
// provar antes que sabe contar. Controle negativo: sem tráfego, 0 e 0. Controle positivo: tráfego do
// próprio teste leva a contagem a 1 e 1. Só 127.0.0.1, porta escolhida pelo sistema.
import net from "node:net";
import { describe, expect, it } from "vitest";
import {
  iniciarServidorDeControle,
  type ServidorDeControle,
} from "../../support/servidor-de-controle";

async function comServidor(corpo: (s: ServidorDeControle) => Promise<void>): Promise<void> {
  const servidor = await iniciarServidorDeControle();
  try {
    await corpo(servidor);
  } finally {
    await servidor.fechar();
  }
}

/** Abre uma conexão TCP crua, sem enviar nada, e a encerra; espera o servidor ter visto a conexão. */
function conectarSemEnviar(porta: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const socket = net.connect({ host: "127.0.0.1", port: porta }, () => {
      socket.end();
    });
    socket.on("close", () => resolve());
    socket.on("error", reject);
  });
}

async function esperarConexoes(s: ServidorDeControle, alvo: number): Promise<void> {
  for (let i = 0; i < 100 && s.contagem().conexoes < alvo; i += 1) {
    await new Promise((r) => setTimeout(r, 10));
  }
}

describe("servidor de controle (05-04)", () => {
  it("controle negativo: sem tráfego a contagem é 0 e 0 e a lista é vazia", async () => {
    await comServidor(async (s) => {
      expect(s.contagem()).toEqual({ conexoes: 0, requisicoes: 0 });
      expect(s.requisicoes()).toEqual([]);
    });
  });

  it("escolhe porta livre em loopback e a url aponta para ela", async () => {
    await comServidor(async (s) => {
      expect(s.porta).toBeGreaterThan(0);
      expect(s.url()).toBe(`http://127.0.0.1:${s.porta}/`);
      expect(s.url("/marcador-x")).toBe(`http://127.0.0.1:${s.porta}/marcador-x`);
    });
  });

  it("controle positivo: um fetch do teste leva a contagem a 1 conexão e 1 requisição", async () => {
    await comServidor(async (s) => {
      const r = await fetch(s.url("/marcador-x"));
      expect(r.status).toBe(200);
      await r.text();
      expect(s.contagem()).toEqual({ conexoes: 1, requisicoes: 1 });
      expect(s.requisicoes()).toEqual([{ metodo: "GET", caminho: "/marcador-x" }]);
    });
  });

  it("GET, HEAD e POST contam como requisição, em qualquer caminho", async () => {
    await comServidor(async (s) => {
      for (const [metodo, caminho] of [
        ["GET", "/a"],
        ["HEAD", "/b/c"],
        ["POST", "/d"],
      ] as const) {
        const r = await fetch(s.url(caminho), {
          method: metodo,
          ...(metodo === "POST" ? { body: "corpo-que-nao-pode-ser-guardado" } : {}),
        });
        expect(r.status).toBe(200);
        await r.text();
      }
      expect(s.contagem().requisicoes).toBe(3);
      expect(s.requisicoes()).toEqual([
        { metodo: "GET", caminho: "/a" },
        { metodo: "HEAD", caminho: "/b/c" },
        { metodo: "POST", caminho: "/d" },
      ]);
    });
  });

  it("conexão TCP sem requisição conta só como conexão", async () => {
    await comServidor(async (s) => {
      await conectarSemEnviar(s.porta);
      await esperarConexoes(s, 1);
      expect(s.contagem()).toEqual({ conexoes: 1, requisicoes: 0 });
      expect(s.requisicoes()).toEqual([]);
    });
  });

  it("requisicoes() traz só método e caminho: sem corpo, cabeçalho nem origem", async () => {
    await comServidor(async (s) => {
      const r = await fetch(s.url("/segredo?q=1"), {
        method: "POST",
        headers: { "x-cabecalho-secreto": "valor-secreto" },
        body: "corpo-secreto",
      });
      await r.text();
      const lista = s.requisicoes();
      expect(lista).toHaveLength(1);
      expect(Object.keys(lista[0] ?? {}).sort()).toEqual(["caminho", "metodo"]);
      const texto = JSON.stringify(lista);
      expect(texto).not.toContain("valor-secreto");
      expect(texto).not.toContain("corpo-secreto");
      expect(texto).not.toContain("127.0.0.1");
    });
  });

  it("requisicoes() devolve cópia: mexer nela não altera o registro", async () => {
    await comServidor(async (s) => {
      const r = await fetch(s.url("/x"));
      await r.text();
      s.requisicoes().pop();
      expect(s.requisicoes()).toHaveLength(1);
    });
  });

  it("reiniciar() zera as duas contagens e a lista, e o instrumento volta a contar", async () => {
    await comServidor(async (s) => {
      const r1 = await fetch(s.url("/antes"));
      await r1.text();
      expect(s.contagem().requisicoes).toBe(1);
      s.reiniciar();
      expect(s.contagem()).toEqual({ conexoes: 0, requisicoes: 0 });
      expect(s.requisicoes()).toEqual([]);
      const r2 = await fetch(s.url("/depois"));
      await r2.text();
      expect(s.contagem().requisicoes).toBe(1);
      expect(s.requisicoes()).toEqual([{ metodo: "GET", caminho: "/depois" }]);
    });
  });

  it("fechar() encerra o servidor e a porta passa a recusar conexão", async () => {
    const s = await iniciarServidorDeControle();
    const porta = s.porta;
    // Conexão aberta e ociosa: fechar() tem de encerrá-la também, sem pendurar.
    const aberta = net.connect({ host: "127.0.0.1", port: porta });
    await new Promise<void>((resolve, reject) => {
      aberta.on("connect", () => resolve());
      aberta.on("error", reject);
    });
    const encerrada = new Promise<void>((resolve) => aberta.on("close", () => resolve()));
    await s.fechar();
    await encerrada;
    const codigo = await new Promise<string>((resolve) => {
      const novo = net.connect({ host: "127.0.0.1", port: porta });
      novo.on("connect", () => {
        novo.destroy();
        resolve("conectou");
      });
      novo.on("error", (e: NodeJS.ErrnoException) => resolve(e.code ?? "erro"));
    });
    expect(codigo).toBe("ECONNREFUSED");
  });

  it("fechar() chamado duas vezes não lança", async () => {
    const s = await iniciarServidorDeControle();
    await s.fechar();
    await expect(s.fechar()).resolves.toBeUndefined();
  });
});
