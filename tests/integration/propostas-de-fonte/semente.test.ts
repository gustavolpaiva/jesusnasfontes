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
  conferirTetosDaSemente,
  limparPropostasRegistradas,
  limparPropostasSemeadas,
  type PropostasRegistradas,
  registrarPropostasDoDono,
  semearPropostas,
} from "../../support/propostas-de-fonte-e2e";

// Plano 05-14 (PROP-03, PROP-05; T-05-40, T-05-41): a semente de e2e das Propostas, provada no banco descartável SÓ deste arquivo.
// Decide pela função real `admin.decidir_proposta_de_fonte`, recusa banco que não seja o descartável de loopback, respeita o
// teto de 5 pendentes e limpa só o que criou. Texto de teste genérico, nunca de Proposta real; fora do Neon.

const emNeon = () => inject("alvoBanco") === "neon";

describe("conferirBancoDescartavel (sem banco)", () => {
  const eu = process.pid;
  const ok = [
    `postgres://postgres@127.0.0.1:54331/teste_${eu}_0a1b2c3d`,
    `postgres://postgres@localhost:54331/teste_${eu}_ffffffff`,
    `postgres://postgres@[::1]:54331/teste_${process.ppid}_00000000`,
  ];
  const recusados = [
    [
      "banco de outra execução (pid alheio)",
      "postgres://postgres@127.0.0.1:54331/teste_1_0a1b2c3d",
    ],
    ["pid que não existe", "postgres://postgres@127.0.0.1:54331/teste_999999999_0a1b2c3d"],
    [
      "outra porta, nome válido e pid meu",
      `postgres://postgres@127.0.0.1:5432/teste_${eu}_0a1b2c3d`,
    ],
    ["porta ausente", `postgres://postgres@127.0.0.1/teste_${eu}_0a1b2c3d`],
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

  it("semearPropostas e limparPropostasSemeadas recusam ANTES de qualquer conexão", async () => {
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
    const vazio = {
      pendentes: [],
      aprovadas: [],
      recusadas: [],
      sessaoAdmin: null,
      adminUsuarioId: null,
    };
    await expect(limparPropostasSemeadas("Semente", vazio, remoto)).rejects.toThrow(
      /banco descartável/,
    );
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

    it("Estudante com 5 pendentes não recebe decidida: falta a vaga temporária para inserir antes de decidir, e nada é escrito", async () => {
      const estudante = await novoEstudante();
      await semearPropostas({
        urlDoDono: banco?.url,
        estudanteId: estudante,
        prefixo: "Semente V1",
        pendentes: 5,
        aprovadas: 0,
        recusadas: 0,
      });
      await expect(
        semearPropostas({
          urlDoDono: banco?.url,
          estudanteId: estudante,
          prefixo: "Semente V2",
          pendentes: 0,
          aprovadas: 1,
          recusadas: 0,
        }),
      ).rejects.toThrow(/vaga/);
      expect(await situacoes(estudante)).toEqual({ pendente: 5 });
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

  describe("limparPropostasSemeadas (por ID registrado, nunca por texto)", () => {
    const semear = (estudanteId: string, prefixo: string) =>
      semearPropostas({
        urlDoDono: banco?.url,
        estudanteId,
        prefixo,
        pendentes: 1,
        aprovadas: 1,
        recusadas: 1,
      });
    const tarefas = () => n("select count(*)::int as n from admin.tarefa_de_ficha");

    it("apaga só o que a semente registrou e deixa o resto, inclusive tarefa independente com o mesmo prefixo", async () => {
      const estudante = await novoEstudante();
      const outro = await novoEstudante();
      const meus = await semear(estudante, "Limpa H");
      await semear(outro, "Fica H");
      // Tarefa independente cujo título COMEÇA pelo prefixo: não é da semente e tem de sobreviver.
      await dono.query(
        `insert into admin.tarefa_de_ficha (autor, titulo, edicao) values ('Autor de teste', 'Limpa H manual', 'Edição de teste')`,
      );
      const antes = await tarefas();
      await limparPropostasSemeadas("Limpa H", meus, banco?.url);
      expect(await situacoes(estudante)).toEqual({});
      expect(await situacoes(outro)).toEqual({ pendente: 1, aprovada: 1, recusada: 1 });
      expect(await tarefas()).toBe(antes - 1);
      expect(
        await n(
          `select count(*)::int as n from admin.tarefa_de_ficha where titulo = 'Limpa H manual'`,
        ),
      ).toBe(1);
      expect(
        await n(
          `select count(*)::int as n from admin.decisao_de_proposta_de_fonte d
            join privado.proposta_de_fonte p on p.id = d.proposta_id where p.titulo like 'Limpa H %'`,
        ),
      ).toBe(0);
    });

    it("Proposta com o mesmo prefixo que NÃO foi registrada sobrevive", async () => {
      const estudante = await novoEstudante();
      const meus = await semear(estudante, "Registrada J");
      const alheia = await dono.query<{ id: string }>(
        `insert into privado.proposta_de_fonte (estudante_id, autor, titulo, edicao, motivo)
         values ($1, 'Autor de teste', 'Registrada J alheia', 'Edição de teste', 'Motivo de teste.') returning id`,
        [estudante],
      );
      await limparPropostasSemeadas("Registrada J", meus, banco?.url);
      expect(await situacoes(estudante)).toEqual({ pendente: 1 });
      expect(
        (
          await dono.query("select 1 from privado.proposta_de_fonte where id = $1", [
            alheia.rows[0]?.id,
          ])
        ).rowCount,
      ).toBe(1);
    });

    it("ID registrado cujo título não leva o prefixo aborta SEM escrever", async () => {
      const estudante = await novoEstudante();
      const meus = await semear(estudante, "Prefixo K");
      await expect(limparPropostasSemeadas("Outro prefixo K", meus, banco?.url)).rejects.toThrow(
        /registro/,
      );
      expect(await situacoes(estudante)).toEqual({ pendente: 1, aprovada: 1, recusada: 1 });
    });

    it("teto de alvos: registro maior que o teto aborta sem escrever", async () => {
      const estudante = await novoEstudante();
      const meus = await semear(estudante, "Teto L");
      const enorme = { ...meus, pendentes: Array.from({ length: 300 }, () => meus.pendentes[0]) };
      await expect(
        limparPropostasSemeadas("Teto L", enorme as typeof meus, banco?.url),
      ).rejects.toThrow(/teto/);
      expect(await situacoes(estudante)).toEqual({ pendente: 1, aprovada: 1, recusada: 1 });
    });

    it("tarefa de ficha vinculada às Propostas e fora do registro aborta a limpeza sem apagar nada", async () => {
      const estudante = await novoEstudante();
      const meus = await semear(estudante, "Tarefa X");
      const semTarefa = {
        ...meus,
        aprovadas: meus.aprovadas.map((a) => ({ ...a, tarefaId: null })),
      };
      await expect(limparPropostasSemeadas("Tarefa X", semTarefa, banco?.url)).rejects.toThrow(
        /tarefa de ficha vinculada/,
      );
      expect(await situacoes(estudante)).toEqual({ pendente: 1, aprovada: 1, recusada: 1 });
      await limparPropostasSemeadas("Tarefa X", meus, banco?.url);
      expect(await situacoes(estudante)).toEqual({});
    });

    it("registro vazio não apaga nada", async () => {
      const estudante = await novoEstudante();
      await semear(estudante, "Vazio M");
      const vazio = {
        pendentes: [],
        aprovadas: [],
        recusadas: [],
        sessaoAdmin: null,
        adminUsuarioId: null,
      };
      await limparPropostasSemeadas("Vazio M", vazio, banco?.url);
      expect(await situacoes(estudante)).toEqual({ pendente: 1, aprovada: 1, recusada: 1 });
    });

    it("tudo que a semente aceita, a limpeza limpa por inteiro (50 aprovadas + 50 recusadas + 1 pendente)", async () => {
      const estudante = await novoEstudante();
      const tarefasAntes = await tarefas();
      const grande = await semearPropostas({
        urlDoDono: banco?.url,
        estudanteId: estudante,
        prefixo: "Maximo O",
        pendentes: 1,
        aprovadas: 50,
        recusadas: 50,
      });
      expect(await tarefas()).toBe(tarefasAntes + 50);
      await limparPropostasSemeadas("Maximo O", grande, banco?.url);
      expect(await situacoes(estudante)).toEqual({});
      expect(await tarefas()).toBe(tarefasAntes);
    }, 120_000);

    it("o que excede é recusado ANTES de qualquer escrita, com a mesma conferência dos dois lados", async () => {
      const estudante = await novoEstudante();
      await expect(
        semearPropostas({
          urlDoDono: banco?.url,
          estudanteId: estudante,
          prefixo: "Excesso P",
          pendentes: 0,
          aprovadas: 51,
          recusadas: 0,
        }),
      ).rejects.toThrow(/contagem|teto/);
      expect(await situacoes(estudante)).toEqual({});
      expect(() => conferirTetosDaSemente(150, 50)).not.toThrow();
      expect(() => conferirTetosDaSemente(151, 50)).toThrow(/teto/);
      expect(() => conferirTetosDaSemente(150, 51)).toThrow(/teto/);
    });

    it.each(["", "   ", "ab", "Li%", "x".repeat(81)])(
      "recusa prefixo inválido (%j), sem apagar nada",
      async (prefixo) => {
        const vazio = {
          pendentes: [],
          aprovadas: [],
          recusadas: [],
          sessaoAdmin: null,
          adminUsuarioId: null,
        };
        await expect(limparPropostasSemeadas(prefixo, vazio, banco?.url)).rejects.toThrow(
          /prefixo/,
        );
      },
    );
  });

  describe("limparPropostasRegistradas (teto exato: o que o teste registrou, nada além)", () => {
    const semear = (estudanteId: string, prefixo: string, pendentes: number) =>
      semearPropostas({
        urlDoDono: banco?.url,
        estudanteId,
        prefixo,
        pendentes,
        aprovadas: 0,
        recusadas: 0,
      });

    it("apaga exatamente as registradas, e só as do dono registrado", async () => {
      const a = await novoEstudante();
      const b = await novoEstudante();
      await semear(a, "Registro Q", 2);
      await semear(b, "Registro R", 1);
      const registro: PropostasRegistradas = new Map();
      await registrarPropostasDoDono(registro, a, 2, [], 0, banco?.url);
      expect(registro.get(a)?.propostas.size).toBe(2);
      await limparPropostasRegistradas(registro, [a], banco?.url);
      expect(await situacoes(a)).toEqual({});
      expect(await situacoes(b)).toEqual({ pendente: 1 });
    });

    it("uma Proposta a mais que as registradas aborta SEM apagar nada (a evidência fica)", async () => {
      const a = await novoEstudante();
      await semear(a, "Registro S", 1);
      const registro: PropostasRegistradas = new Map();
      await registrarPropostasDoDono(registro, a, 1, [], 0, banco?.url);
      await semear(a, "Registro T", 1); // criada por engano depois do registro
      await expect(limparPropostasRegistradas(registro, [a], banco?.url)).rejects.toThrow(
        /além das registradas/,
      );
      expect(await situacoes(a)).toEqual({ pendente: 2 });
    });

    it("dono sem registro vale zero: qualquer Proposta dele aborta a limpeza", async () => {
      const a = await novoEstudante();
      await semear(a, "Registro U", 1);
      await expect(limparPropostasRegistradas(new Map(), [a], banco?.url)).rejects.toThrow(
        /além das registradas/,
      );
      expect(await situacoes(a)).toEqual({ pendente: 1 });
    });

    it("uma tarefa de ficha que o teste não afirmou aborta a limpeza sem apagar (e a afirmada é apagada)", async () => {
      const a = await novoEstudante();
      const meus = await semearPropostas({
        urlDoDono: banco?.url,
        estudanteId: a,
        prefixo: "Registro W",
        pendentes: 0,
        aprovadas: 1,
        recusadas: 0,
      });
      const registro: PropostasRegistradas = new Map();
      await expect(registrarPropostasDoDono(registro, a, 1, [], 0, banco?.url)).rejects.toThrow(
        /tarefa de ficha/,
      );
      await registrarPropostasDoDono(registro, a, 1, [], 1, banco?.url);
      expect(registro.get(a)?.tarefas.size).toBe(1);
      // Uma tarefa a mais para a mesma Proposta (regressão simulada): a limpeza recusa e a evidência fica.
      registro.set(a, { propostas: registro.get(a)?.propostas ?? new Set(), tarefas: new Set() });
      await expect(limparPropostasRegistradas(registro, [a], banco?.url)).rejects.toThrow(
        /tarefa\(s\) de ficha além/,
      );
      expect(await situacoes(a)).toEqual({ aprovada: 1 });
      await registrarPropostasDoDono(registro, a, 1, [], 1, banco?.url);
      await limparPropostasRegistradas(registro, [a], banco?.url);
      expect(await situacoes(a)).toEqual({});
      expect(meus.aprovadas.length).toBe(1);
    });

    it("o registro exige a quantidade que o teste afirma e respeita as semeadas excluídas", async () => {
      const a = await novoEstudante();
      const semeadas = await semear(a, "Registro V", 2);
      const registro: PropostasRegistradas = new Map();
      await expect(registrarPropostasDoDono(registro, a, 3, [], 0, banco?.url)).rejects.toThrow(
        /não bate/,
      );
      await registrarPropostasDoDono(
        registro,
        a,
        2,
        semeadas.pendentes.map((x) => x.id),
        0,
        banco?.url,
      );
      expect(registro.get(a)?.propostas.size).toBe(0);
      await limparPropostasSemeadas("Registro V", semeadas, banco?.url);
      await limparPropostasRegistradas(registro, [a], banco?.url);
      expect(await situacoes(a)).toEqual({});
    });
  });

  describe("posse do banco", () => {
    it("banco de nome válido de OUTRA execução, no mesmo contêiner, é recusado e nada é escrito nele", async () => {
      const alheio = "teste_1_deadbeef";
      await dono.query(`create database "${alheio}"`);
      try {
        const url = (banco?.url ?? "").replace(/\/[^/]+$/, `/${alheio}`);
        await expect(
          semearPropostas({
            urlDoDono: url,
            estudanteId: randomUUID(),
            prefixo: "Alheio N",
            pendentes: 1,
            aprovadas: 0,
            recusadas: 0,
          }),
        ).rejects.toThrow(/banco descartável/);
      } finally {
        await dono.query(`drop database if exists "${alheio}"`);
      }
    });
  });
});
