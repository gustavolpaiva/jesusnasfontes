import { randomUUID } from "node:crypto";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import {
  type BancoDeExecucao,
  criarBancoPreparado,
  removerBancoDeExecucao,
} from "../../support/banco-local";
import {
  conferirTetoDeRetornos,
  decidirParaTeste,
  limparRetornosPorPrefixo,
  type RetornosSemeados,
  semearRetornos,
} from "../../support/retornos-e2e";

// Plano 06-12 (RET-04, RET-06; T-06-22): a semente de e2e do retorno, provada no banco descartável SÓ deste arquivo. O retorno entra pela
// porta do Estudante, a decisão passa pela função real com Admin com segundo fator, a semente recusa banco que não seja o descartável e
// a limpeza apaga só o que foi registrado. Texto de teste genérico; fora do Neon.

const emNeon = () => inject("alvoBanco") === "neon";
const VAZIO: RetornosSemeados = {
  pendentes: [],
  acatados: [],
  recusados: [],
  sessaoAdmin: null,
  adminUsuarioId: null,
};

describe("recusa de banco que não é o descartável (sem banco)", () => {
  const remoto = "postgres://u:s@db.exemplo.invalid:5432/neondb";
  const alheio = `postgres://postgres@127.0.0.1:54331/teste_1_0a1b2c3d`;

  it.each([remoto, alheio, ""])(
    "semearRetornos recusa %j ANTES de qualquer conexão",
    async (url) => {
      await expect(
        semearRetornos(
          "Semente",
          randomUUID(),
          { pendentes: 1, acatados: 0, recusados: 0 },
          { urlDoDono: url },
        ),
      ).rejects.toThrow(/banco descartável/);
    },
  );

  it("decidirParaTeste e limparRetornosPorPrefixo recusam o banco remoto antes de conectar", async () => {
    await expect(
      decidirParaTeste(randomUUID(), "acatado", "Motivo de teste.", { urlDoDono: remoto }),
    ).rejects.toThrow(/banco descartável/);
    await expect(limparRetornosPorPrefixo("Semente", VAZIO, remoto)).rejects.toThrow(
      /banco descartável/,
    );
  });

  it("o teto é o mesmo nos dois lados", () => {
    expect(() => conferirTetoDeRetornos(150)).not.toThrow();
    expect(() => conferirTetoDeRetornos(151)).toThrow(/teto/);
  });
});

describe.skipIf(emNeon())("Semente de retornos (plano 06-12)", () => {
  let banco: BancoDeExecucao | undefined;
  let dono: pg.Client;

  const novoEstudante = async () => {
    const id = randomUUID();
    await dono.query(`insert into auth."user" (id, email, role) values ($1, $2, 'estudante')`, [
      id,
      `e-${id.slice(0, 8)}@exemplo.invalid`,
    ]);
    return id;
  };
  const n = async (consulta: string, parametros: unknown[] = []) =>
    (await dono.query<{ n: number }>(consulta, parametros)).rows[0]?.n ?? -1;
  const situacoes = async (estudante: string) => {
    const r = await dono.query<{ s: string; n: number }>(
      `select coalesce(d.decisao, 'pendente') as s, count(*)::int as n
         from privado.retorno r
         left join admin.decisao_de_retorno d on d.retorno_id = r.id
        where r.estudante_id = $1 group by 1`,
      [estudante],
    );
    return Object.fromEntries(r.rows.map((x) => [x.s, x.n]));
  };

  beforeAll(async () => {
    const preparado = await criarBancoPreparado();
    banco = preparado.banco;
    dono = new pg.Client({ connectionString: banco.url });
    await dono.connect();
  }, 120_000);

  afterAll(async () => {
    await dono?.end().catch(() => {});
    if (banco) await removerBancoDeExecucao(banco.nome);
  });

  it("semeia 2 pendentes, 1 acatado e 1 recusado, com o prefixo no texto e a decisão pela função real", async () => {
    const estudante = await novoEstudante();
    const prefixo = "Semente A";
    const r = await semearRetornos(
      prefixo,
      estudante,
      { pendentes: 2, acatados: 1, recusados: 1 },
      { urlDoDono: banco?.url },
    );
    expect(r.pendentes).toHaveLength(2);
    expect(r.acatados).toHaveLength(1);
    expect(r.recusados).toHaveLength(1);
    expect(await situacoes(estudante)).toEqual({ pendente: 2, acatado: 1, recusado: 1 });
    for (const x of [...r.pendentes, ...r.acatados, ...r.recusados]) {
      expect(x.texto.startsWith(prefixo)).toBe(true);
      const l = await dono.query<{ texto: string; estudante_id: string }>(
        "select texto, estudante_id from privado.retorno where id = $1",
        [x.id],
      );
      expect(l.rows[0]).toEqual({ texto: x.texto, estudante_id: estudante });
    }
    // A decisão tem `por` igual ao Admin de teste e motivo gravado pela função.
    expect(r.adminUsuarioId).not.toBeNull();
    const d = await dono.query<{ por: string; motivo: string; decisao: string }>(
      "select por, motivo, decisao from admin.decisao_de_retorno where retorno_id = $1",
      [r.acatados[0]?.id],
    );
    expect(d.rows[0]?.por).toBe(r.adminUsuarioId);
    expect(d.rows[0]?.decisao).toBe("acatado");
    expect(d.rows[0]?.motivo).toBe(r.acatados[0]?.motivoDaDecisao);
  });

  it("sem decisão a tomar, não cria Admin nenhum; com sessão dada, reaproveita", async () => {
    const estudante = await novoEstudante();
    const admins = () => n(`select count(*)::int as n from auth."user" where role = 'admin'`);
    const antes = await admins();
    const r0 = await semearRetornos(
      "Semente B",
      estudante,
      { pendentes: 2, acatados: 0, recusados: 0 },
      { urlDoDono: banco?.url },
    );
    expect(r0.adminUsuarioId).toBeNull();
    expect(await admins()).toBe(antes);
    const r1 = await semearRetornos(
      "Semente B1",
      estudante,
      { pendentes: 0, acatados: 1, recusados: 0 },
      { urlDoDono: banco?.url },
    );
    const meio = await admins();
    expect(meio).toBe(antes + 1);
    await semearRetornos(
      "Semente B2",
      estudante,
      { pendentes: 0, acatados: 0, recusados: 1 },
      { urlDoDono: banco?.url, sessaoAdmin: r1.sessaoAdmin ?? undefined },
    );
    expect(await admins()).toBe(meio);
  });

  it("decidirParaTeste decide pela função real; segundo fator ausente recusa; decidir de novo recusa", async () => {
    const estudante = await novoEstudante();
    const r = await semearRetornos(
      "Decide C",
      estudante,
      { pendentes: 2, acatados: 0, recusados: 0 },
      { urlDoDono: banco?.url },
    );
    const alvo = r.pendentes[0]?.id as string;
    const dec = await decidirParaTeste(alvo, "recusado", "Motivo de teste genérico.", {
      urlDoDono: banco?.url,
    });
    expect(await situacoes(estudante)).toEqual({ pendente: 1, recusado: 1 });
    const por = await dono.query<{ por: string }>(
      "select por from admin.decisao_de_retorno where retorno_id = $1",
      [alvo],
    );
    expect(por.rows[0]?.por).toBe(dec.adminUsuarioId);
    // Já decidido (40001) e sessão que não é de Admin com segundo fator (42501): a função recusa, a semente não contorna.
    await expect(
      decidirParaTeste(alvo, "acatado", "Motivo de teste genérico.", {
        urlDoDono: banco?.url,
        sessaoAdmin: dec.sessaoAdmin,
      }),
    ).rejects.toThrow();
    await expect(
      decidirParaTeste(r.pendentes[1]?.id as string, "acatado", "Motivo de teste genérico.", {
        urlDoDono: banco?.url,
        sessaoAdmin: randomUUID(),
      }),
    ).rejects.toThrow();
    expect(await situacoes(estudante)).toEqual({ pendente: 1, recusado: 1 });
  });

  describe("teto de 5 pendentes (0060)", () => {
    it("recusa 6 pendentes ANTES de qualquer escrita", async () => {
      const estudante = await novoEstudante();
      await expect(
        semearRetornos(
          "Teto D",
          estudante,
          { pendentes: 6, acatados: 1, recusados: 1 },
          { urlDoDono: banco?.url },
        ),
      ).rejects.toThrow(/passaria do limite/);
      expect(await situacoes(estudante)).toEqual({});
    });

    it("com 5 pendentes não entra decidido (falta vaga) e nada é escrito", async () => {
      const estudante = await novoEstudante();
      await semearRetornos(
        "Teto E1",
        estudante,
        { pendentes: 5, acatados: 0, recusados: 0 },
        { urlDoDono: banco?.url },
      );
      await expect(
        semearRetornos(
          "Teto E2",
          estudante,
          { pendentes: 0, acatados: 1, recusados: 0 },
          { urlDoDono: banco?.url },
        ),
      ).rejects.toThrow(/vaga/);
      expect(await situacoes(estudante)).toEqual({ pendente: 5 });
    });

    it("controle positivo: exatamente 5 pendentes passam; decididos não contam", async () => {
      const estudante = await novoEstudante();
      await semearRetornos(
        "Teto F",
        estudante,
        { pendentes: 5, acatados: 2, recusados: 2 },
        { urlDoDono: banco?.url },
      );
      expect(await situacoes(estudante)).toEqual({ pendente: 5, acatado: 2, recusado: 2 });
    });

    it("falha no meio desfaz tudo: texto repetido não deixa meia semente", async () => {
      const estudante = await novoEstudante();
      await semearRetornos(
        "Dupla G",
        estudante,
        { pendentes: 1, acatados: 0, recusados: 0 },
        { urlDoDono: banco?.url },
      );
      const antes = await situacoes(estudante);
      // Prefixo igual em outra caixa gera o mesmo texto normalizado: colide na chave única do retorno.
      await expect(
        semearRetornos(
          "dupla g",
          estudante,
          { pendentes: 1, acatados: 1, recusados: 0 },
          { urlDoDono: banco?.url },
        ),
      ).rejects.toThrow();
      expect(await situacoes(estudante)).toEqual(antes);
    });
  });

  describe("limparRetornosPorPrefixo (por ID registrado, nunca por texto)", () => {
    const semear = (estudante: string, prefixo: string) =>
      semearRetornos(
        prefixo,
        estudante,
        { pendentes: 1, acatados: 1, recusados: 1 },
        { urlDoDono: banco?.url },
      );
    const total = () => n("select count(*)::int as n from privado.retorno");

    it("apaga exatamente os registrados (contagem antes e depois) e deixa o resto", async () => {
      const estudante = await novoEstudante();
      const outro = await novoEstudante();
      const meus = await semear(estudante, "Limpa H");
      await semear(outro, "Fica H");
      const antes = await total();
      await limparRetornosPorPrefixo("Limpa H", meus, banco?.url);
      expect(await total()).toBe(antes - 3);
      expect(await situacoes(estudante)).toEqual({});
      expect(await situacoes(outro)).toEqual({ pendente: 1, acatado: 1, recusado: 1 });
      expect(
        await n(
          `select count(*)::int as n from admin.decisao_de_retorno d where d.retorno_id = any($1)`,
          [[...meus.acatados, ...meus.recusados].map((x) => x.id)],
        ),
      ).toBe(0);
    });

    it("retorno com o mesmo prefixo que NÃO foi registrado sobrevive", async () => {
      const estudante = await novoEstudante();
      const meus = await semear(estudante, "Registrado J");
      const alheio = await dono.query<{ id: string }>(
        `insert into privado.retorno (estudante_id, tipo, alvo, texto)
         values ($1, 'ajuste', 'site', 'Registrado J alheio') returning id`,
        [estudante],
      );
      // `Registrado J alheio` também é pendente: o teto (5) comporta os 2 pendentes.
      await limparRetornosPorPrefixo("Registrado J", meus, banco?.url);
      expect(await situacoes(estudante)).toEqual({ pendente: 1 });
      expect(
        (await dono.query("select 1 from privado.retorno where id = $1", [alheio.rows[0]?.id]))
          .rowCount,
      ).toBe(1);
    });

    it("ID cujo texto não leva o prefixo aborta SEM escrever (controle negativo)", async () => {
      const estudante = await novoEstudante();
      const meus = await semear(estudante, "Prefixo K");
      await expect(limparRetornosPorPrefixo("Outro prefixo K", meus, banco?.url)).rejects.toThrow(
        /registro/,
      );
      expect(await situacoes(estudante)).toEqual({ pendente: 1, acatado: 1, recusado: 1 });
    });

    it("registro maior que o teto aborta sem escrever; registro vazio não apaga nada", async () => {
      const estudante = await novoEstudante();
      const meus = await semear(estudante, "Teto L");
      const enorme = { ...meus, pendentes: Array.from({ length: 300 }, () => meus.pendentes[0]) };
      await expect(
        limparRetornosPorPrefixo("Teto L", enorme as RetornosSemeados, banco?.url),
      ).rejects.toThrow(/teto/);
      await limparRetornosPorPrefixo("Teto L", VAZIO, banco?.url);
      expect(await situacoes(estudante)).toEqual({ pendente: 1, acatado: 1, recusado: 1 });
    });

    it.each(["", "   ", "ab", "Li%", "x".repeat(81)])(
      "recusa prefixo inválido (%j), sem apagar nada",
      async (prefixo) => {
        await expect(limparRetornosPorPrefixo(prefixo, VAZIO, banco?.url)).rejects.toThrow(
          /prefixo/,
        );
      },
    );
  });

  it("posse do banco: banco de nome válido de OUTRA execução, no mesmo contêiner, é recusado", async () => {
    const alheio = "teste_1_deadbeef";
    await dono.query(`create database "${alheio}"`);
    try {
      const url = (banco?.url ?? "").replace(/\/[^/]+$/, `/${alheio}`);
      await expect(
        semearRetornos(
          "Alheio N",
          randomUUID(),
          { pendentes: 1, acatados: 0, recusados: 0 },
          { urlDoDono: url },
        ),
      ).rejects.toThrow(/banco descartável/);
    } finally {
      await dono.query(`drop database if exists "${alheio}"`);
    }
  });
});
