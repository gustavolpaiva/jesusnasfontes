import { describe, expect, it } from "vitest";
import {
  type ClienteDeTeste,
  desligarAssistenteDeTeste,
  ligarAssistenteDeTeste,
} from "../../support/assistente-ligado";
import { PORTA_BANCO_LOCAL } from "../../support/banco-local";

// Guarda de destrutivo em banco (plano 04-13a, achado P2 da revisão cruzada; `provedor-sem-sandbox` análogo): ligar e desligar o Assistente
// ESCREVEM (interruptor, cota, crédito, provedor) com a credencial de dono. Host 127.0.0.1 não basta: um Postgres local PERSISTENTE (porta 5432,
// banco de desenvolvimento) também é 127.0.0.1. A guarda aceita SÓ a forma exata que `criarBancoDeExecucao` produz, `postgres://postgres@127.0.0.1:
// <porta do banco descartável>/teste_<pid>_<8 hex>`, e, já conectada, confere no próprio banco que ele se chama assim e que o marcador de
// ambiente é `dev`. Cliente SIMULADO: nenhum banco é aberto aqui; o que se prova é o que NÃO chega a ele. A prova real (banco descartável do
// harness) está em tests/integration/assistente/assistente-ligado.test.ts.

const DESCARTAVEL = `postgres://postgres@127.0.0.1:${PORTA_BANCO_LOCAL}/teste_4242_0a1b2c3d`;

type Simulado = ClienteDeTeste & { consultas: string[]; abriu: number; fechou: number };

/** Cliente que responde às duas perguntas de identidade e registra tudo o que recebe. */
function simulado(
  opcoes: { banco?: string | null; ambiente?: string | null; falhaNaIdentidade?: boolean } = {},
): Simulado {
  const consultas: string[] = [];
  const cliente: Simulado = {
    consultas,
    abriu: 0,
    fechou: 0,
    async connect() {
      cliente.abriu += 1;
    },
    async end() {
      cliente.fechou += 1;
    },
    async query(texto: string) {
      consultas.push(texto);
      if (/current_database\(\)/.test(texto)) {
        if (opcoes.falhaNaIdentidade) throw new Error("falha-na-identidade");
        return {
          rows: [{ banco: opcoes.banco === undefined ? "teste_4242_0a1b2c3d" : opcoes.banco }],
        };
      }
      if (/acervo\.ambiente/.test(texto)) {
        return { rows: [{ nome: opcoes.ambiente === undefined ? "dev" : opcoes.ambiente }] };
      }
      return { rows: [] };
    },
  };
  return cliente;
}

const escreveu = (c: Simulado) =>
  c.consultas.some((q) => /^\s*(update|insert|delete)\b/i.test(q) || /^begin/i.test(q.trim()));

const FUNCOES = [
  { nome: "ligarAssistenteDeTeste", fn: ligarAssistenteDeTeste },
  { nome: "desligarAssistenteDeTeste", fn: desligarAssistenteDeTeste },
] as const;

describe("a guarda de banco do ajudante de e2e: só o descartável da execução", () => {
  it("a porta do descartável é a do harness (54331), não a do Postgres padrão", () => {
    expect(PORTA_BANCO_LOCAL).toBe(54331);
  });

  for (const { nome, fn } of FUNCOES) {
    describe(nome, () => {
      it("positivo: o descartável (forma exata, banco e marcador conferem) recebe a escrita e o cliente é fechado", async () => {
        const c = simulado();
        await fn({ DATABASE_URL_OWNER: DESCARTAVEL }, { abrirCliente: () => c });
        expect(c.abriu).toBe(1);
        expect(c.fechou).toBe(1);
        expect(c.consultas.some((q) => /update\s+acervo\.assistente_configuracao/i.test(q))).toBe(
          true,
        );
        expect(c.consultas.at(-1)).toMatch(/^commit/i);
      });

      const recusadas: [string, string | undefined][] = [
        [
          "porta 5432 e banco de desenvolvimento",
          "postgresql://postgres@127.0.0.1:5432/jesusnasfontes",
        ],
        [
          "porta 5432 com nome de descartável",
          "postgres://postgres@127.0.0.1:5432/teste_4242_0a1b2c3d",
        ],
        [
          "outra porta qualquer",
          `postgres://postgres@127.0.0.1:${PORTA_BANCO_LOCAL + 1}/teste_4242_0a1b2c3d`,
        ],
        ["porta ausente", "postgres://postgres@127.0.0.1/teste_4242_0a1b2c3d"],
        [
          "descartável com nome de banco errado (desenvolvimento)",
          `postgres://postgres@127.0.0.1:${PORTA_BANCO_LOCAL}/jesusnasfontes`,
        ],
        [
          "descartável com o banco administrativo",
          `postgres://postgres@127.0.0.1:${PORTA_BANCO_LOCAL}/postgres`,
        ],
        ["nome sem o pid", `postgres://postgres@127.0.0.1:${PORTA_BANCO_LOCAL}/teste_0a1b2c3d`],
        [
          "nome com hex curto",
          `postgres://postgres@127.0.0.1:${PORTA_BANCO_LOCAL}/teste_4242_0a1b2c3`,
        ],
        [
          "nome com hex longo",
          `postgres://postgres@127.0.0.1:${PORTA_BANCO_LOCAL}/teste_4242_0a1b2c3d4`,
        ],
        [
          "nome com hex em maiúsculas",
          `postgres://postgres@127.0.0.1:${PORTA_BANCO_LOCAL}/teste_4242_0A1B2C3D`,
        ],
        [
          "nome com prefixo extra",
          `postgres://postgres@127.0.0.1:${PORTA_BANCO_LOCAL}/x_teste_4242_0a1b2c3d`,
        ],
        [
          "host localhost com a porta errada",
          "postgres://postgres@localhost:5432/teste_4242_0a1b2c3d",
        ],
        [
          "host localhost com a porta certa (host não literal)",
          `postgres://postgres@localhost:${PORTA_BANCO_LOCAL}/teste_4242_0a1b2c3d`,
        ],
        [
          "host que apenas começa com 127.0.0.1",
          `postgres://postgres@127.0.0.1.exemplo.test:${PORTA_BANCO_LOCAL}/teste_4242_0a1b2c3d`,
        ],
        [
          "host remoto",
          `postgres://postgres@db.exemplo.test:${PORTA_BANCO_LOCAL}/teste_4242_0a1b2c3d`,
        ],
        ["IPv6 de loopback", `postgres://postgres@[::1]:${PORTA_BANCO_LOCAL}/teste_4242_0a1b2c3d`],
        ["0.0.0.0", `postgres://postgres@0.0.0.0:${PORTA_BANCO_LOCAL}/teste_4242_0a1b2c3d`],
        [
          "usuário diferente",
          `postgres://outro@127.0.0.1:${PORTA_BANCO_LOCAL}/teste_4242_0a1b2c3d`,
        ],
        [
          "usuário com senha",
          `postgres://postgres:senha@127.0.0.1:${PORTA_BANCO_LOCAL}/teste_4242_0a1b2c3d`,
        ],
        ["com parâmetro de consulta", `${DESCARTAVEL}?sslmode=disable`],
        ["com parâmetro que troca o host", `${DESCARTAVEL}?host=db.exemplo.test`],
        ["com fragmento", `${DESCARTAVEL}#x`],
        ["com barra no fim", `${DESCARTAVEL}/`],
        ["com espaço no fim", `${DESCARTAVEL} `],
        ["com quebra de linha no fim", `${DESCARTAVEL}\n`],
        [
          "esquema de outro tipo",
          `http://postgres@127.0.0.1:${PORTA_BANCO_LOCAL}/teste_4242_0a1b2c3d`,
        ],
        ["lixo", "lixo"],
        ["vazia", ""],
        ["ausente", undefined],
      ];
      it.each(recusadas)(
        "negativo: %s é recusada SEM abrir cliente e SEM escrever",
        async (_rotulo, url) => {
          const c = simulado();
          const erro = await fn(url === undefined ? {} : { DATABASE_URL_OWNER: url }, {
            abrirCliente: () => c,
          }).then(
            () => null,
            (e: unknown) => e,
          );
          expect(erro).toBeInstanceOf(Error);
          expect(c.abriu).toBe(0);
          expect(c.consultas).toEqual([]);
          // a mensagem é fixa: nunca traz a URL, o host, a porta nem o nome do banco
          const mensagem = (erro as Error).message;
          for (const pedaco of [
            url,
            "127.0.0.1",
            "localhost",
            "jesusnasfontes",
            "exemplo.test",
            String(PORTA_BANCO_LOCAL),
            "5432",
          ]) {
            if (pedaco) expect(mensagem).not.toContain(pedaco);
          }
        },
      );

      it("identidade no próprio banco: URL certa mas o banco conectado tem OUTRO nome é recusado antes de qualquer escrita", async () => {
        for (const banco of [
          "jesusnasfontes",
          "postgres",
          "teste_4242_ffffffff",
          "teste_1_0a1b2c3d",
          null,
        ]) {
          const c = simulado({ banco });
          await expect(
            fn({ DATABASE_URL_OWNER: DESCARTAVEL }, { abrirCliente: () => c }),
          ).rejects.toThrow(/Recusado/);
          expect(escreveu(c), String(banco)).toBe(false);
          expect(c.fechou).toBe(1);
        }
      });

      it("marcador de ambiente: banco que não é `dev` (ou sem marcador) é recusado antes de qualquer escrita", async () => {
        for (const ambiente of ["producao", "homolog", "", null]) {
          const c = simulado({ ambiente });
          await expect(
            fn({ DATABASE_URL_OWNER: DESCARTAVEL }, { abrirCliente: () => c }),
          ).rejects.toThrow(/Recusado/);
          expect(escreveu(c), String(ambiente)).toBe(false);
          expect(c.fechou).toBe(1);
        }
      });

      it("falha ao conferir a identidade é recusa (nunca presume o banco certo) e o cliente é fechado", async () => {
        const c = simulado({ falhaNaIdentidade: true });
        await expect(
          fn({ DATABASE_URL_OWNER: DESCARTAVEL }, { abrirCliente: () => c }),
        ).rejects.toThrow(/Recusado/);
        expect(escreveu(c)).toBe(false);
        expect(c.fechou).toBe(1);
      });
    });
  }
});
