import { randomUUID } from "node:crypto";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import {
  type BancoDeExecucao,
  criarBancoPreparado,
  removerBancoDeExecucao,
} from "../../support/banco-local";
import {
  conferirBancoDescartavel,
  limparPropostasPorPrefixo,
  semearPropostas,
} from "../../support/propostas-de-fonte-e2e";

// Plano 05-14 (PROP-03, PROP-05; T-05-40, T-05-41): a semente de e2e das Propostas, provada no banco descartável SÓ deste arquivo.
// Decide pela função real `admin.decidir_proposta_de_fonte`, recusa banco que não seja o descartável de loopback, respeita o
// teto de 5 pendentes e limpa só o que criou. Texto de teste genérico, nunca de Proposta real; fora do Neon.

const emNeon = () => inject("alvoBanco") === "neon";

describe("conferirBancoDescartavel (sem banco)", () => {
  const ok = [
    "postgres://postgres@127.0.0.1:54331/teste_123_0a1b2c3d",
    "postgres://postgres@localhost:54331/teste_9_ffffffff",
    "postgres://postgres@[::1]:54331/teste_42_00000000",
  ];
  const recusados = [
    ["banco postgres do contêiner", "postgres://postgres@127.0.0.1:54331/postgres"],
    ["nome fora do padrão", "postgres://postgres@127.0.0.1:54331/teste_123"],
    ["nome com sufixo maiúsculo", "postgres://postgres@127.0.0.1:54331/teste_1_0A1B2C3D"],
    ["nome com lixo depois", "postgres://postgres@127.0.0.1:54331/teste_1_0a1b2c3d_x"],
    ["máquina remota", "postgres://u:s@db.exemplo.invalid:5432/teste_1_0a1b2c3d"],
    [
      "host que só começa por loopback",
      "postgres://postgres@127.0.0.1.exemplo.invalid/teste_1_0a1b2c3d",
    ],
    [
      "host trocado por parâmetro",
      "postgres://postgres@127.0.0.1:54331/teste_1_0a1b2c3d?host=exemplo.invalid",
    ],
    ["autoridade enganosa", "postgres://127.0.0.1@exemplo.invalid/teste_1_0a1b2c3d"],
    ["esquema que não é de banco", "http://127.0.0.1:54331/teste_1_0a1b2c3d"],
    ["texto vazio", ""],
    ["indefinido", undefined],
    ["ilegível", "isto não é endereço"],
  ] as const;

  it.each(ok)("aceita %s", (url) => {
    expect(() => conferirBancoDescartavel(url)).not.toThrow();
  });

  it.each(recusados)(
    "recusa %s, com erro de texto fixo que não repete o endereço",
    (_nome, url) => {
      let erro: unknown;
      try {
        conferirBancoDescartavel(url);
      } catch (e) {
        erro = e;
      }
      expect(erro).toBeInstanceOf(Error);
      const texto = (erro as Error).message;
      expect(texto).toMatch(/banco descartável/);
      if (url) {
        expect(texto).not.toContain(url);
        expect(texto).not.toContain("exemplo.invalid");
      }
    },
  );

  it("semearPropostas e limparPropostasPorPrefixo recusam ANTES de qualquer conexão", async () => {
    const remoto = "postgres://u:s@db.exemplo.invalid:5432/neondb";
    await expect(
      semearPropostas({
        urlDoDono: remoto,
        estudanteId: randomUUID(),
        prefixo: "Semente",
        pendentes: 1,
        aprovadas: 0,
        recusadas: 0,
      }),
    ).rejects.toThrow(/banco descartável/);
    await expect(limparPropostasPorPrefixo("Semente", remoto)).rejects.toThrow(/banco descartável/);
  });
});

describe.skipIf(emNeon())("Semente de Propostas de fonte (plano 05-14)", () => {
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
         from privado.proposta_de_fonte p
         left join admin.decisao_de_proposta_de_fonte d on d.proposta_id = p.id
        where p.estudante_id = $1 group by 1`,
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

  it("semeia as três situações pela função real, com a tarefa de ficha só na aprovada", async () => {
    const estudante = await novoEstudante();
    const prefixo = "Semente A";
    const r = await semearPropostas({
      urlDoDono: banco?.url,
      estudanteId: estudante,
      prefixo,
      pendentes: 2,
      aprovadas: 2,
      recusadas: 1,
    });
    expect(r.pendentes).toHaveLength(2);
    expect(r.aprovadas).toHaveLength(2);
    expect(r.recusadas).toHaveLength(1);
    expect(await situacoes(estudante)).toEqual({ pendente: 2, aprovada: 2, recusada: 1 });

    for (const p of [...r.pendentes, ...r.aprovadas, ...r.recusadas]) {
      expect(p.titulo.startsWith(prefixo)).toBe(true);
      expect(p.autor.length).toBeGreaterThan(0);
      expect(p.motivo.length).toBeGreaterThan(0);
    }
    // Aprovada: tarefa em rascunho, ligada à Proposta, com os mesmos campos.
    for (const a of r.aprovadas) {
      const t = await dono.query(
        "select estado, proposta_id, titulo from admin.tarefa_de_ficha where id = $1",
        [a.tarefaId],
      );
      expect(t.rows[0]).toMatchObject({ estado: "rascunho", proposta_id: a.id, titulo: a.titulo });
    }
    // Recusada e pendente: nenhuma tarefa.
    const semTarefa = [...r.recusadas, ...r.pendentes].map((p) => p.id);
    expect(
      await n("select count(*)::int as n from admin.tarefa_de_ficha where proposta_id = any($1)", [
        semTarefa,
      ]),
    ).toBe(0);
    // A decisão foi gravada pelo Admin com segundo fator que a semente criou.
    const dec = await dono.query<{ por: string; motivo: string }>(
      "select por, motivo from admin.decisao_de_proposta_de_fonte where proposta_id = $1",
      [r.recusadas[0]?.id],
    );
    expect(dec.rows[0]?.por).toBe(r.adminUsuarioId);
    expect(dec.rows[0]?.motivo.length).toBeGreaterThanOrEqual(3);
    // Nenhuma escrita no Acervo.
    expect(await n("select count(*)::int as n from acervo.fonte")).toBe(0);
  });

  it("reaproveita a sessão de Admin dada em vez de criar outra", async () => {
    const estudante = await novoEstudante();
    const antes = await n(`select count(*)::int as n from auth."user" where role = 'admin'`);
    const r1 = await semearPropostas({
      urlDoDono: banco?.url,
      estudanteId: estudante,
      prefixo: "Semente B",
      pendentes: 0,
      aprovadas: 1,
      recusadas: 0,
    });
    const meio = await n(`select count(*)::int as n from auth."user" where role = 'admin'`);
    expect(meio).toBe(antes + 1);
    await semearPropostas({
      urlDoDono: banco?.url,
      estudanteId: estudante,
      prefixo: "Semente B2",
      pendentes: 0,
      aprovadas: 1,
      recusadas: 0,
      sessaoAdmin: r1.sessaoAdmin ?? undefined,
    });
    expect(await n(`select count(*)::int as n from auth."user" where role = 'admin'`)).toBe(meio);
  });

  it("sem decisão a tomar, não cria Admin nenhum", async () => {
    const estudante = await novoEstudante();
    const antes = await n(`select count(*)::int as n from auth."user" where role = 'admin'`);
    const r = await semearPropostas({
      urlDoDono: banco?.url,
      estudanteId: estudante,
      prefixo: "Semente C",
      pendentes: 3,
      aprovadas: 0,
      recusadas: 0,
    });
    expect(r.adminUsuarioId).toBeNull();
    expect(await n(`select count(*)::int as n from auth."user" where role = 'admin'`)).toBe(antes);
  });

  describe("teto de 5 pendentes (0057)", () => {
    it("recusa 6 pendentes ANTES de qualquer escrita", async () => {
      const estudante = await novoEstudante();
      await expect(
        semearPropostas({
          urlDoDono: banco?.url,
          estudanteId: estudante,
          prefixo: "Semente D",
          pendentes: 6,
          aprovadas: 1,
          recusadas: 1,
        }),
      ).rejects.toThrow(/passaria do limite/);
      expect(await situacoes(estudante)).toEqual({});
    });

    it("conta as pendentes que o Estudante já tem: 3 já gravadas + 3 pedidas é recusado, sem escrita", async () => {
      const estudante = await novoEstudante();
      await semearPropostas({
        urlDoDono: banco?.url,
        estudanteId: estudante,
        prefixo: "Semente E1",
        pendentes: 3,
        aprovadas: 0,
        recusadas: 0,
      });
      await expect(
        semearPropostas({
          urlDoDono: banco?.url,
          estudanteId: estudante,
          prefixo: "Semente E2",
          pendentes: 3,
          aprovadas: 1,
          recusadas: 0,
        }),
      ).rejects.toThrow(/passaria do limite/);
      expect(await situacoes(estudante)).toEqual({ pendente: 3 });
    });

    it("controle positivo: exatamente 5 pendentes passam; e as decididas não contam para o teto", async () => {
      const estudante = await novoEstudante();
      await semearPropostas({
        urlDoDono: banco?.url,
        estudanteId: estudante,
        prefixo: "Semente F",
        pendentes: 5,
        aprovadas: 2,
        recusadas: 2,
      });
      expect(await situacoes(estudante)).toEqual({ pendente: 5, aprovada: 2, recusada: 2 });
    });

    it("falha no meio desfaz tudo: título repetido não deixa meia semente", async () => {
      const estudante = await novoEstudante();
      // Dois prefixos que geram o mesmo título normalizado colidem na chave única da Proposta.
      await semearPropostas({
        urlDoDono: banco?.url,
        estudanteId: estudante,
        prefixo: "Semente G",
        pendentes: 1,
        aprovadas: 0,
        recusadas: 0,
      });
      const antes = await situacoes(estudante);
      await expect(
        semearPropostas({
          urlDoDono: banco?.url,
          estudanteId: estudante,
          prefixo: "semente g",
          pendentes: 1,
          aprovadas: 1,
          recusadas: 0,
        }),
      ).rejects.toThrow();
      expect(await situacoes(estudante)).toEqual(antes);
    });
  });

  describe("limparPropostasPorPrefixo", () => {
    it("apaga só o que o prefixo semeou (Propostas, decisões e tarefas) e deixa o resto", async () => {
      const estudante = await novoEstudante();
      const outro = await novoEstudante();
      await semearPropostas({
        urlDoDono: banco?.url,
        estudanteId: estudante,
        prefixo: "Limpa H",
        pendentes: 1,
        aprovadas: 1,
        recusadas: 1,
      });
      await semearPropostas({
        urlDoDono: banco?.url,
        estudanteId: outro,
        prefixo: "Fica H",
        pendentes: 1,
        aprovadas: 1,
        recusadas: 1,
      });
      const tarefasAntes = await n("select count(*)::int as n from admin.tarefa_de_ficha");
      await limparPropostasPorPrefixo("Limpa H", banco?.url);
      expect(await situacoes(estudante)).toEqual({});
      expect(await situacoes(outro)).toEqual({ pendente: 1, aprovada: 1, recusada: 1 });
      expect(await n("select count(*)::int as n from admin.tarefa_de_ficha")).toBe(
        tarefasAntes - 1,
      );
      expect(
        await n(
          `select count(*)::int as n from admin.tarefa_de_ficha where titulo like 'Limpa H%'`,
        ),
      ).toBe(0);
      expect(
        await n(
          `select count(*)::int as n from admin.decisao_de_proposta_de_fonte d
            join privado.proposta_de_fonte p on p.id = d.proposta_id where p.titulo like 'Limpa H%'`,
        ),
      ).toBe(0);
    });

    it("prefixo que também é prefixo de outro NÃO é tratado como curinga (percentual e sublinhado são literais)", async () => {
      const estudante = await novoEstudante();
      await semearPropostas({
        urlDoDono: banco?.url,
        estudanteId: estudante,
        prefixo: "Literal I",
        pendentes: 1,
        aprovadas: 0,
        recusadas: 0,
      });
      await expect(limparPropostasPorPrefixo("Li%", banco?.url)).rejects.toThrow(/prefixo/);
      expect(await situacoes(estudante)).toEqual({ pendente: 1 });
    });

    it.each(["", "   ", "ab", "x".repeat(81)])(
      "recusa prefixo vazio, curto ou longo demais (%j), sem apagar nada",
      async (prefixo) => {
        const antes = await n("select count(*)::int as n from privado.proposta_de_fonte");
        await expect(limparPropostasPorPrefixo(prefixo, banco?.url)).rejects.toThrow(/prefixo/);
        expect(await n("select count(*)::int as n from privado.proposta_de_fonte")).toBe(antes);
      },
    );
  });
});
