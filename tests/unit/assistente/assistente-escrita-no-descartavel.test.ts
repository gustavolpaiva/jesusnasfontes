import { describe, expect, it } from "vitest";
import {
  type ClienteDeTeste,
  encerrarOEstadoDoAssistente,
  escreverNoDescartavel,
  ID_DO_PROVEDOR_DE_TESTE,
  restaurarOLivroDeTeste,
  soltarOEstadoDoAssistente,
  tomarOEstadoDoAssistente,
} from "../../support/assistente-ligado";
import { PORTA_BANCO_LOCAL } from "../../support/banco-local";

// Plano 04-35c (achado ALTA do Codex, `provedor-sem-sandbox`): toda escrita da spec visual do Assistente (DELETE, UPDATE, INSERT) passa por
// `escreverNoDescartavel`/`restaurarOLivroDeTeste`, que validam a URL, o nome do banco e o marcador `dev` ANTES de qualquer escrita, e cujo
// alvo é só o que a execução criou (ids dos estudantes sintéticos, o provedor de teste). Cliente SIMULADO: o que se prova é o que NÃO chega ao banco.

const DESCARTAVEL = `postgres://postgres@127.0.0.1:${PORTA_BANCO_LOCAL}/teste_4242_0a1b2c3d`;
const PERSISTENTE = "postgres://postgres@127.0.0.1:5432/jesusnasfontes";
const ID_A = "a0000001-0000-4000-8000-000000000001";
const ID_B = "a0000002-0000-4000-8000-000000000002";

type Simulado = ClienteDeTeste & {
  consultas: { texto: string; valores?: unknown[] }[];
  abriu: number;
  fechou: number;
};

function simulado(opcoes: { ambiente?: string | null; travasNegadas?: number } = {}): Simulado {
  const consultas: Simulado["consultas"] = [];
  let negadas = opcoes.travasNegadas ?? 0;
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
    async query(texto: string, valores?: unknown[]) {
      consultas.push({ texto, valores });
      if (/current_database\(\)/.test(texto)) return { rows: [{ banco: "teste_4242_0a1b2c3d" }] };
      if (/acervo\.ambiente/.test(texto)) {
        return { rows: [{ nome: opcoes.ambiente === undefined ? "dev" : opcoes.ambiente }] };
      }
      if (/pg_try_advisory_lock/.test(texto)) {
        if (negadas > 0) {
          negadas -= 1;
          return { rows: [{ ok: false }] };
        }
        return { rows: [{ ok: true }] };
      }
      return { rows: [] };
    },
  };
  return cliente;
}

const escritas = (c: Simulado) =>
  c.consultas.filter((q) => /^\s*(update|insert|delete|truncate)\b/i.test(q.texto));

describe("escreverNoDescartavel: só o banco descartável recebe escrita", () => {
  it("positivo: o descartável recebe a consulta com os parâmetros e o cliente é fechado", async () => {
    const c = simulado();
    await escreverNoDescartavel(
      "delete from t where x = $1",
      ["a"],
      { DATABASE_URL_OWNER: DESCARTAVEL },
      {
        abrirCliente: () => c,
      },
    );
    expect(escritas(c)).toEqual([{ texto: "delete from t where x = $1", valores: ["a"] }]);
    expect(c.fechou).toBe(1);
  });

  for (const [nome, url] of [
    ["banco persistente (5432)", PERSISTENTE],
    ["URL ausente", undefined],
    [
      "nome de banco de desenvolvimento na porta do harness",
      `postgres://postgres@127.0.0.1:${PORTA_BANCO_LOCAL}/jesusnasfontes`,
    ],
  ] as const) {
    it(`controle negativo: ${nome} recusa SEM abrir cliente nem escrever, e a mensagem não traz a URL`, async () => {
      const c = simulado();
      const erro = await escreverNoDescartavel(
        "delete from acervo.assistente_provedor_estado",
        [],
        { DATABASE_URL_OWNER: url },
        { abrirCliente: () => c },
      ).catch((e: Error) => e);
      expect(erro).toBeInstanceOf(Error);
      expect((erro as Error).message).toMatch(/^Recusado:/);
      expect((erro as Error).message).not.toMatch(/5432|jesusnasfontes|127\.0\.0\.1/);
      expect(c.abriu).toBe(0);
      expect(escritas(c)).toEqual([]);
    });
  }

  it("controle negativo: URL certa mas o marcador do banco não é `dev` recusa antes de escrever", async () => {
    const c = simulado({ ambiente: "prod" });
    await expect(
      escreverNoDescartavel(
        "delete from t",
        [],
        { DATABASE_URL_OWNER: DESCARTAVEL },
        { abrirCliente: () => c },
      ),
    ).rejects.toThrow(/^Recusado:/);
    expect(escritas(c)).toEqual([]);
    expect(c.fechou).toBe(1);
  });
});

describe("restaurarOLivroDeTeste: o alvo é só o que a execução criou", () => {
  it("positivo: cada comando leva filtro (ids dos estudantes sintéticos, provedor de teste) e parâmetros", async () => {
    const c = simulado();
    await restaurarOLivroDeTeste(
      [ID_A, ID_B],
      { DATABASE_URL_OWNER: DESCARTAVEL },
      { abrirCliente: () => c },
    );
    const w = escritas(c);
    expect(w).toHaveLength(3);
    for (const q of w) expect(q.texto).toMatch(/\bwhere\b/i);
    expect(w[0]?.valores).toEqual([[ID_A, ID_B]]);
    expect(w[1]?.valores).toEqual([ID_DO_PROVEDOR_DE_TESTE]);
    expect(w[2]?.valores).toEqual([ID_DO_PROVEDOR_DE_TESTE]);
  });

  it("sem estudante sintético não apaga cota alguma (nunca a tabela inteira)", async () => {
    const c = simulado();
    await restaurarOLivroDeTeste(
      [],
      { DATABASE_URL_OWNER: DESCARTAVEL },
      { abrirCliente: () => c },
    );
    expect(escritas(c).some((q) => /assistente_uso_estudante_dia/.test(q.texto))).toBe(false);
  });

  it("id que não é uuid, ou mais alvos que o teto, recusa sem escrever", async () => {
    for (const ids of [["1 or 1=1"], Array.from({ length: 51 }, () => ID_A)]) {
      const c = simulado();
      await expect(
        restaurarOLivroDeTeste(ids, { DATABASE_URL_OWNER: DESCARTAVEL }, { abrirCliente: () => c }),
      ).rejects.toThrow();
      expect(escritas(c)).toEqual([]);
    }
  });

  it("controle negativo: banco persistente recusa sem abrir cliente nem escrever", async () => {
    const c = simulado();
    await expect(
      restaurarOLivroDeTeste(
        [ID_A],
        { DATABASE_URL_OWNER: PERSISTENTE },
        { abrirCliente: () => c },
      ),
    ).rejects.toThrow(/^Recusado:/);
    expect(c.abriu).toBe(0);
    expect(escritas(c)).toEqual([]);
  });
});

describe("a trava do interruptor global (tomar e soltar)", () => {
  it("controle negativo: banco persistente recusa sem abrir cliente", async () => {
    const c = simulado();
    await expect(
      tomarOEstadoDoAssistente({ DATABASE_URL_OWNER: PERSISTENTE }, { abrirCliente: () => c }),
    ).rejects.toThrow(/^Recusado:/);
    expect(c.abriu).toBe(0);
  });

  it("espera a trava ser liberada (tenta de novo), a segura na sessão e a solta no fim, fechando o cliente", async () => {
    const c = simulado({ travasNegadas: 2 });
    await tomarOEstadoDoAssistente(
      { DATABASE_URL_OWNER: DESCARTAVEL },
      { abrirCliente: () => c, esperaEntreTentativasMs: 1 },
    );
    expect(c.consultas.filter((q) => /pg_try_advisory_lock/.test(q.texto))).toHaveLength(3);
    expect(c.fechou).toBe(0);
    await soltarOEstadoDoAssistente();
    expect(c.consultas.some((q) => /pg_advisory_unlock/.test(q.texto))).toBe(true);
    expect(c.fechou).toBe(1);
    await soltarOEstadoDoAssistente(); // idempotente
    expect(c.fechou).toBe(1);
  });

  it("estourado o prazo, falha com mensagem e libera o cliente", async () => {
    const c = simulado({ travasNegadas: 1_000 });
    await expect(
      tomarOEstadoDoAssistente(
        { DATABASE_URL_OWNER: DESCARTAVEL },
        { abrirCliente: () => c, esperaEntreTentativasMs: 1, prazoMs: 20 },
      ),
    ).rejects.toThrow(/trava/i);
    expect(c.fechou).toBe(1);
  });
});

describe("encerrarOEstadoDoAssistente: só escreve quem tomou a trava (pós-Codex 04-35c, MÉDIA)", () => {
  it("aquisição que estoura o prazo: encerrar é no-op, não abre cliente nem escreve (não desliga o Assistente do outro worker)", async () => {
    const c = simulado({ travasNegadas: 1_000 });
    const abrir = { abrirCliente: () => c, esperaEntreTentativasMs: 1, prazoMs: 20 };
    await expect(
      tomarOEstadoDoAssistente({ DATABASE_URL_OWNER: DESCARTAVEL }, abrir),
    ).rejects.toThrow(/trava/i);
    const abriuAntes = c.abriu;
    const consultasAntes = c.consultas.length;
    await encerrarOEstadoDoAssistente([ID_A], { DATABASE_URL_OWNER: DESCARTAVEL }, abrir);
    expect(c.abriu).toBe(abriuAntes);
    expect(c.consultas).toHaveLength(consultasAntes);
    expect(escritas(c)).toEqual([]);
  });

  it("nunca tomou a trava (beforeAll recusou o banco): encerrar não toca banco algum", async () => {
    const c = simulado();
    await encerrarOEstadoDoAssistente(
      undefined,
      { DATABASE_URL_OWNER: PERSISTENTE },
      { abrirCliente: () => c },
    );
    expect(c.abriu).toBe(0);
  });

  it("aquisição ok: restaura (só os ids), desliga e solta a trava, nessa ordem", async () => {
    const c = simulado();
    const opc = { abrirCliente: () => c, esperaEntreTentativasMs: 1 };
    await tomarOEstadoDoAssistente({ DATABASE_URL_OWNER: DESCARTAVEL }, opc);
    await encerrarOEstadoDoAssistente([ID_A], { DATABASE_URL_OWNER: DESCARTAVEL }, opc);
    const textos = c.consultas.map((q) => q.texto);
    const iRestaura = textos.findIndex((t) =>
      /delete from acervo\.assistente_uso_estudante_dia/.test(t),
    );
    const iDesliga = textos.findIndex((t) => /set ligado = false/.test(t));
    const iSolta = textos.findIndex((t) => /pg_advisory_unlock/.test(t));
    expect(iRestaura).toBeGreaterThan(-1);
    expect(iDesliga).toBeGreaterThan(iRestaura);
    expect(iSolta).toBeGreaterThan(iDesliga);
    await encerrarOEstadoDoAssistente([ID_A], { DATABASE_URL_OWNER: DESCARTAVEL }, opc); // idempotente: já solta, é no-op
    expect(textos.filter((t) => /set ligado = false/.test(t))).toHaveLength(1);
  });
});
