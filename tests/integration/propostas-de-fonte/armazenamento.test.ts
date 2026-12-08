import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { LIMITES } from "@/modules/propostas-de-fonte/campos";
import { urlDoPapel } from "../../../src/db/url";
import {
  type BancoDeExecucao,
  criarBancoPreparado,
  removerBancoDeExecucao,
} from "../../support/banco-local";
import { type CasoDeSessao, criarSessaoDeTeste } from "../../support/sessao-admin-banco";

// Plano 05-06 (migração 0055; PROP-01, PROP-03, PROP-04; AD5-01, AD5-02, AD5-03, AD5-13; T-05-14 a T-05-18): o armazenamento da Proposta de fonte,
// provado no banco. Isolamento entre Estudantes, leitura do Admin só com segundo fator, escrita fechada, tetos e formato, duplicata e nenhum
// alcance do Assistente nem da carga. Banco descartável SÓ deste arquivo; fora do Neon. Texto de teste genérico, nunca de Proposta real.

const emNeon = () => inject("alvoBanco") === "neon";

const PROPOSTA = "privado.proposta_de_fonte";
const DECISAO = "admin.decisao_de_proposta_de_fonte";
const TAREFA = "admin.tarefa_de_ficha";
const TRES = [PROPOSTA, DECISAO, TAREFA];

type Papel = "app" | "migra" | "carga" | "assistente";
type Capturado = { codigo: string | undefined; restricao: string | undefined };
const codigoDe = (e: unknown) => (e as { code?: string }).code;

describe.skipIf(emNeon())("Proposta de fonte: armazenamento, RLS e privilégios (0055)", () => {
  let banco: BancoDeExecucao | undefined;
  let env: Record<string, string>;
  let dono: pg.Client;
  let app: pg.Client;
  let carga: pg.Client;
  let assistente: pg.Client;
  let a = "";
  let b = "";
  let sessoes: Record<CasoDeSessao, { sessaoId: string; usuarioId: string }>;

  const conectar = async (papel: Papel) => {
    const c = new pg.Client({ connectionString: urlDoPapel(papel, { agrupada: false }, env) });
    await c.connect();
    return c;
  };

  type Contexto = { estudante?: string | null; admin?: string | null };

  /** Roda `fn` numa transação do aplicativo com o contexto posto (como `comEstudante` e `comAdmin`); sempre desfaz se `confirmar` é falso. */
  async function como<T>(
    ctx: Contexto,
    fn: (c: pg.Client) => Promise<T>,
    confirmar = true,
  ): Promise<T> {
    await app.query("begin");
    try {
      if (ctx.estudante) {
        await app.query("select set_config('app.estudante_id', $1, true)", [ctx.estudante]);
      }
      if (ctx.admin) {
        await app.query("select set_config('app.sessao_admin', $1, true)", [ctx.admin]);
      }
      const r = await fn(app);
      await app.query(confirmar ? "commit" : "rollback");
      return r;
    } catch (erro) {
      await app.query("rollback");
      throw erro;
    }
  }

  async function erroDe(
    ctx: Contexto,
    sql: string,
    params: unknown[] = [],
  ): Promise<Capturado | null> {
    try {
      await como(ctx, (c) => c.query(sql, params), false);
      return null;
    } catch (erro) {
      return { codigo: codigoDe(erro), restricao: (erro as { constraint?: string }).constraint };
    }
  }

  const INSERIR = `insert into ${PROPOSTA} (estudante_id, autor, titulo, edicao, motivo, endereco, origem)
    values ($1, $2, $3, $4, $5, $6, $7)`;
  type Campos = Partial<{
    autor: string;
    titulo: string;
    edicao: string;
    motivo: string;
    endereco: string | null;
    origem: string;
  }>;
  const valores = (id: string, c: Campos = {}) => [
    id,
    c.autor ?? "Autor de teste",
    c.titulo ?? `Título ${randomUUID()}`,
    c.edicao ?? "Edição de teste",
    c.motivo ?? "Motivo de teste genérico.",
    c.endereco === undefined ? null : c.endereco,
    c.origem ?? "formulario",
  ];
  const gravar = (id: string, c: Campos = {}) =>
    como({ estudante: id }, (cl) => cl.query(INSERIR, valores(id, c)));
  const erroAoGravar = (id: string, c: Campos = {}) =>
    erroDe({ estudante: id }, INSERIR, valores(id, c));

  const contarComoDono = async (tabela: string) =>
    (await dono.query<{ n: number }>(`select count(*)::int as n from ${tabela}`)).rows[0]?.n;

  beforeAll(async () => {
    const preparado = await criarBancoPreparado();
    banco = preparado.banco;
    env = preparado.env;
    dono = new pg.Client({ connectionString: banco.url });
    await dono.connect();
    app = await conectar("app");
    carga = await conectar("carga");
    assistente = await conectar("assistente");
    a = randomUUID();
    b = randomUUID();
    for (const [id, nome] of [
      [a, "a"],
      [b, "b"],
    ] as const) {
      await dono.query(`insert into auth."user" (id, email, role) values ($1, $2, 'estudante')`, [
        id,
        `${nome}-${id.slice(0, 8)}@exemplo.invalid`,
      ]);
    }
    const casos: CasoDeSessao[] = [
      "admin-com-segundo-fator",
      "admin-sem-segundo-fator",
      "estudante",
      "geracao-antiga",
      "sessao-vencida",
    ];
    const lidas = await Promise.all(casos.map((c) => criarSessaoDeTeste(dono, c)));
    sessoes = Object.fromEntries(casos.map((c, i) => [c, lidas[i]])) as typeof sessoes;
  }, 120_000);

  afterAll(async () => {
    for (const c of [dono, app, carga, assistente]) await c?.end().catch(() => {});
    if (banco) await removerBancoDeExecucao(banco.nome);
  });

  describe("isolamento entre Estudantes (T-05-14)", () => {
    it("A grava e lê as suas; B não vê nenhuma de A; sem contexto a leitura devolve zero linhas", async () => {
      await gravar(a, { titulo: "Obra de A 1" });
      await gravar(a, { titulo: "Obra de A 2" });
      await gravar(b, { titulo: "Obra de B 1" });
      const deA = await como({ estudante: a }, (c) =>
        c.query(`select estudante_id from ${PROPOSTA}`),
      );
      expect(deA.rows).toHaveLength(2);
      expect(deA.rows.every((l) => l.estudante_id === a)).toBe(true);
      const deB = await como({ estudante: b }, (c) =>
        c.query(`select estudante_id from ${PROPOSTA}`),
      );
      expect(deB.rows).toHaveLength(1);
      expect(deB.rows[0]?.estudante_id).toBe(b);
      // Controle positivo: o dono do banco enxerga as três.
      expect(await contarComoDono(PROPOSTA)).toBeGreaterThanOrEqual(3);
      const semContexto = await como({}, (c) => c.query(`select 1 from ${PROPOSTA}`));
      expect(semContexto.rows).toHaveLength(0);
    });

    it("gravar com o estudante_id de B sob o contexto de A viola a política (42501); sem contexto também", async () => {
      expect((await erroDe({ estudante: a }, INSERIR, valores(b)))?.codigo).toBe("42501");
      expect((await erroDe({}, INSERIR, valores(a)))?.codigo).toBe("42501");
      // Controle positivo: o mesmo insert, no contexto certo, passa.
      expect(await erroAoGravar(a)).toBeNull();
    });
  });

  describe("leitura do Admin (T-05-15)", () => {
    it("o Admin com segundo fator lê as Propostas de A e de B", async () => {
      const r = await como({ admin: sessoes["admin-com-segundo-fator"].sessaoId }, (c) =>
        c.query<{ estudante_id: string }>(`select estudante_id from ${PROPOSTA}`),
      );
      const ids = new Set(r.rows.map((l) => l.estudante_id));
      expect(ids.has(a)).toBe(true);
      expect(ids.has(b)).toBe(true);
    });

    it.each(["admin-sem-segundo-fator", "estudante", "geracao-antiga", "sessao-vencida"] as const)(
      "sessão %s lê zero linhas de outros Estudantes",
      async (caso) => {
        const r = await como({ admin: sessoes[caso].sessaoId }, (c) =>
          c.query(`select 1 from ${PROPOSTA}`),
        );
        expect(r.rows).toHaveLength(0);
      },
    );

    it("id de sessão inexistente lê zero linhas", async () => {
      const r = await como({ admin: randomUUID() }, (c) => c.query(`select 1 from ${PROPOSTA}`));
      expect(r.rows).toHaveLength(0);
    });

    it("a decisão e a tarefa: só o Admin com segundo fator lê; o Estudante vê a decisão da PRÓPRIA Proposta", async () => {
      const propostaA = (
        await dono.query<{ id: string }>(
          `select id from ${PROPOSTA} where estudante_id = $1 limit 1`,
          [a],
        )
      ).rows[0]?.id;
      const propostaB = (
        await dono.query<{ id: string }>(
          `select id from ${PROPOSTA} where estudante_id = $1 limit 1`,
          [b],
        )
      ).rows[0]?.id;
      await dono.query(
        `insert into ${DECISAO} (proposta_id, decisao, motivo) values ($1, 'aprovada', 'motivo de teste'), ($2, 'recusada', 'motivo de teste')`,
        [propostaA, propostaB],
      );
      await dono.query(
        `insert into ${TAREFA} (proposta_id, autor, titulo, edicao) values ($1, 'Autor', 'Título', 'Edição')`,
        [propostaA],
      );
      const admin = sessoes["admin-com-segundo-fator"].sessaoId;
      expect(
        (await como({ admin }, (c) => c.query(`select 1 from ${DECISAO}`))).rows.length,
      ).toBeGreaterThanOrEqual(2);
      expect((await como({ admin }, (c) => c.query(`select 1 from ${TAREFA}`))).rows).toHaveLength(
        1,
      );
      for (const caso of ["admin-sem-segundo-fator", "geracao-antiga", "sessao-vencida"] as const) {
        const s = sessoes[caso].sessaoId;
        expect(
          (await como({ admin: s }, (c) => c.query(`select 1 from ${DECISAO}`))).rows,
        ).toHaveLength(0);
        expect(
          (await como({ admin: s }, (c) => c.query(`select 1 from ${TAREFA}`))).rows,
        ).toHaveLength(0);
      }
      // O Estudante A vê a decisão da sua Proposta e não a de B; a tarefa de ficha não é dele.
      const deA = await como({ estudante: a }, (c) =>
        c.query<{ proposta_id: string }>(`select proposta_id from ${DECISAO}`),
      );
      expect(deA.rows.map((l) => l.proposta_id)).toEqual([propostaA]);
      expect(
        (await como({ estudante: a }, (c) => c.query(`select 1 from ${TAREFA}`))).rows,
      ).toHaveLength(0);
      expect((await como({}, (c) => c.query(`select 1 from ${DECISAO}`))).rows).toHaveLength(0);
    });
  });

  describe("escrita fechada (T-05-16)", () => {
    it("UPDATE e DELETE na Proposta levam 42501, também com o contexto do dono", async () => {
      expect(
        (await erroDe({ estudante: a }, `update ${PROPOSTA} set motivo = 'outro motivo'`))?.codigo,
      ).toBe("42501");
      expect((await erroDe({ estudante: a }, `delete from ${PROPOSTA}`))?.codigo).toBe("42501");
      expect((await erroDe({ estudante: a }, `truncate ${PROPOSTA}`))?.codigo).toBe("42501");
    });

    it("jnf_app não escreve na decisão nem na tarefa (INSERT, UPDATE, DELETE: 42501)", async () => {
      const admin = sessoes["admin-com-segundo-fator"].sessaoId;
      const proposta = randomUUID();
      const casos = [
        `insert into ${DECISAO} (proposta_id, decisao, motivo) values ('${proposta}', 'aprovada', 'motivo de teste')`,
        `update ${DECISAO} set motivo = 'outro motivo'`,
        `delete from ${DECISAO}`,
        `insert into ${TAREFA} (autor, titulo, edicao) values ('Autor', 'Título', 'Edição')`,
        `update ${TAREFA} set autor = 'Outro'`,
        `delete from ${TAREFA}`,
      ];
      for (const sql of casos) {
        expect((await erroDe({ admin }, sql))?.codigo, sql).toBe("42501");
      }
    });
  });

  describe("tetos e formato (T-05-18)", () => {
    const TETOS: ReadonlyArray<[keyof Campos, number]> = [
      ["autor", LIMITES.autor],
      ["titulo", LIMITES.titulo],
      ["edicao", LIMITES.edicao],
      ["motivo", LIMITES.motivo],
    ];

    it.each(TETOS)(
      "%s: o valor exato do teto passa e mais um é recusado (23514)",
      async (campo, teto) => {
        expect(await erroAoGravar(a, { [campo]: "x".repeat(teto) })).toBeNull();
        const longo = await erroAoGravar(a, { [campo]: "z".repeat(teto + 1) });
        expect(longo?.codigo).toBe("23514");
        expect(longo?.restricao).toContain(`proposta_de_fonte_${campo}_tamanho`);
      },
    );

    it("o teto do endereço: 300 passa, 301 é recusado", async () => {
      const base = "https://exemplo.invalid/";
      expect(await erroAoGravar(a, { endereco: base + "p".repeat(300 - base.length) })).toBeNull();
      const longo = await erroAoGravar(a, { endereco: base + "p".repeat(301 - base.length) });
      expect(longo?.codigo).toBe("23514");
    });

    it.each([
      ["autor vazio", { autor: "" }],
      ["autor só de espaço", { autor: "   " }],
      ["título vazio", { titulo: "" }],
      ["edição só de espaço", { edicao: "  " }],
      ["motivo vazio", { motivo: "" }],
      ["endereço sem http(s)", { endereco: "ftp://exemplo.invalid/x" }],
      ["endereço sem esquema", { endereco: "exemplo.invalid/x" }],
      ["endereço com espaço", { endereco: "https://exemplo.invalid/a b" }],
      ["endereço com credencial", { endereco: "https://usuario:senha@exemplo.invalid/x" }],
      ["endereço sem host", { endereco: "https:///x" }],
      ["origem fora da lista", { origem: "outra" }],
    ] as const)("recusa (23514): %s", async (_nome, campos) => {
      expect((await erroAoGravar(a, campos as Campos))?.codigo).toBe("23514");
    });

    it("endereços aceitos: http, https, com porta e consulta", async () => {
      for (const endereco of [
        "http://exemplo.invalid",
        "https://exemplo.invalid:8443/caminho?x=1#topo",
        "https://exemplo.invalid/a@b",
      ]) {
        expect(await erroAoGravar(a, { endereco }), endereco).toBeNull();
      }
      expect(await erroAoGravar(a, { origem: "assistente" })).toBeNull();
    });

    const PROIBIDOS: ReadonlyArray<[string, string]> = [
      ["controle C0", "\u0007"],
      ["DEL", "\u007f"],
      ["controle C1", "\u0085"],
      ["largura zero", "\u200b"],
      ["marca direcional", "\u200f"],
      ["separador de linha", "\u2028"],
      ["bidirecional", "\u202e"],
      ["isolado bidirecional", "\u2067"],
      ["BOM", "\ufeff"],
      ["marca de etiqueta", "\u{e0041}"],
      ["seletor de variação", "\ufe0f"],
      ["seletor de variação do suplemento", "\u{e0100}"],
      ["junta-palavras", "\u2060"],
      ["hífen condicional", "\u00ad"],
      ["preenchimento hangul", "\u3164"],
      ["formato do plano suplementar", "\u{1bca0}"],
      ["sinal numerico arabe", "\u0600"],
    ];
    const CAMPOS_DE_TEXTO = ["autor", "titulo", "edicao", "motivo"] as const;
    for (const campo of CAMPOS_DE_TEXTO) {
      it.each(PROIBIDOS)(`${campo}: recusa ${"%s"} (23514)`, async (_nome, c) => {
        const r = await erroAoGravar(a, { [campo]: `ab${c}cd` });
        expect(r?.codigo).toBe("23514");
        expect(r?.restricao).toContain("caractere");
      });
    }
    it("o check do banco cobre TODO caractere Cf, Zl, Zp e Default_Ignorable do Unicode do Node (05-33a, banco r5: lista a mao deixava U+1BCA0 passar)", async () => {
      const migracao = readFileSync(
        path.join(process.cwd(), "db", "migrations", "0055_proposta_de_fonte.sql"),
        "utf-8",
      );
      const classe = /autor !~ '(\[[^']*\])'/.exec(migracao)?.[1];
      expect(classe).toBeTruthy();
      const alvo = /^[\p{Cf}\p{Default_Ignorable_Code_Point}\p{Zl}\p{Zp}]$/u;
      const cps: number[] = [];
      for (let cp = 0x80; cp <= 0x10ffff; cp++) {
        if (cp >= 0xd800 && cp <= 0xdfff) continue;
        if (alvo.test(String.fromCodePoint(cp))) cps.push(cp);
      }
      // Controle positivo do instrumento: a varredura achou a propriedade e o caso que escapou.
      expect(cps).toContain(0x1bca0);
      expect(cps.length).toBeGreaterThan(100);
      const livres = await dono.query<{ cp: number }>(
        "select cp from unnest($1::int[]) as cp where chr(cp) !~ $2",
        [cps, classe],
      );
      expect(livres.rows.map((l) => l.cp.toString(16))).toEqual([]);
      // Controle negativo: letra comum NAO casa a classe.
      const comum = await dono.query("select 1 where chr(233) ~ $1", [classe]);
      expect(comum.rowCount).toBe(0);
    });
    it("o endereço também recusa caractere invisível", async () => {
      expect((await erroAoGravar(a, { endereco: "https://exemplo.invalid/\u200bx" }))?.codigo).toBe(
        "23514",
      );
    });
    it("só o motivo aceita quebra de linha", async () => {
      expect(await erroAoGravar(a, { motivo: "linha um\nlinha dois" })).toBeNull();
      expect((await erroAoGravar(a, { titulo: "linha um\nlinha dois" }))?.codigo).toBe("23514");
      expect((await erroAoGravar(a, { autor: "um\ndois" }))?.codigo).toBe("23514");
    });
  });

  describe("duplicata", () => {
    it("a mesma obra do mesmo Estudante (minúsculas e espaços normalizados) viola proposta_de_fonte_duplicada (23505)", async () => {
      await gravar(a, { autor: "Autor Dup", titulo: "Obra   Duplicada" });
      const r = await erroAoGravar(a, { autor: "  autor dup ", titulo: "OBRA duplicada" });
      expect(r?.codigo).toBe("23505");
      expect(r?.restricao).toBe("proposta_de_fonte_duplicada");
    });

    it("a mesma obra em formas Unicode canonicamente equivalentes (NFC e NFD) viola proposta_de_fonte_duplicada, mesmo em inserção direta (05-33a, banco r2)", async () => {
      // Estudante próprio: o `a` do arquivo já carrega pendentes de outros casos e o limite (0057) entraria antes da duplicata.
      const nfc = randomUUID();
      await dono.query(`insert into auth."user" (id, email, role) values ($1, $2, 'estudante')`, [
        nfc,
        `nfc-${nfc.slice(0, 8)}@exemplo.invalid`,
      ]);
      await gravar(nfc, { autor: "Autor NFC", titulo: "Jos\u00e9 em NFC" });
      const r = await erroAoGravar(nfc, { autor: "Autor NFC", titulo: "Jose\u0301 em NFC" });
      expect(r?.codigo).toBe("23505");
      expect(r?.restricao).toBe("proposta_de_fonte_duplicada");
    });

    it("espaço do Unicode (EM SPACE, NBSP, ideográfico) nas pontas ou no meio não cria outra obra: a chave aparou e colapsou (05-33a, banco r3)", async () => {
      const esp = randomUUID();
      await dono.query(`insert into auth."user" (id, email, role) values ($1, $2, 'estudante')`, [
        esp,
        `esp-${esp.slice(0, 8)}@exemplo.invalid`,
      ]);
      await gravar(esp, { autor: "Autor Esp", titulo: "Obra Espaçada" });
      for (const titulo of [
        "\u2003Obra Espaçada",
        "Obra\u2003Espaçada",
        "Obra Espaçada\u3000",
        "Obra\u00a0\u00a0Espaçada",
      ]) {
        const r = await erroAoGravar(esp, { autor: "Autor Esp", titulo });
        expect(r?.codigo, JSON.stringify(titulo)).toBe("23505");
      }
    });

    it("campo de uma linha só de espaço do Unicode é recusado pelo tamanho (23514), como o espaço comum (05-33a, banco r3)", async () => {
      for (const campo of ["autor", "titulo", "edicao", "motivo"] as const) {
        const r = await erroAoGravar(a, { [campo]: "\u2003\u3000\u00a0" });
        expect(r?.codigo, campo).toBe("23514");
        expect(r?.restricao, campo).toContain("tamanho");
      }
    });

    it("obras DISTINTAS cujo autor e título, juntos por um delimitador, dariam o mesmo texto são aceitas (sem colisão por concatenação)", async () => {
      await gravar(a, { autor: "A|B", titulo: "C" });
      expect(await erroAoGravar(a, { autor: "A", titulo: "B|C" })).toBeNull();
      await gravar(a, { autor: "A", titulo: "B|C" });
      // A mesma obra de cada uma continua recusada.
      const r1 = await erroAoGravar(a, { autor: " a|b ", titulo: "c" });
      const r2 = await erroAoGravar(a, { autor: "a", titulo: "b|C" });
      expect([r1?.codigo, r2?.codigo]).toEqual(["23505", "23505"]);
      expect([r1?.restricao, r2?.restricao]).toEqual([
        "proposta_de_fonte_duplicada",
        "proposta_de_fonte_duplicada",
      ]);
    });

    it("outro Estudante pode propor a mesma obra", async () => {
      expect(await erroAoGravar(b, { autor: "Autor Dup", titulo: "Obra Duplicada" })).toBeNull();
    });
  });

  describe("cascata e vínculos", () => {
    it("apagar a conta apaga a Proposta e a decisão e mantém a tarefa sem o vínculo; apagar o Admin mantém a decisão sem o nome", async () => {
      const c = randomUUID();
      const adm = randomUUID();
      for (const [id, papel] of [
        [c, "estudante"],
        [adm, "admin"],
      ] as const) {
        await dono.query(`insert into auth."user" (id, email, role) values ($1, $2, $3)`, [
          id,
          `c-${id.slice(0, 8)}@exemplo.invalid`,
          papel,
        ]);
      }
      await gravar(c, { titulo: "Obra de C" });
      const pid = (
        await dono.query<{ id: string }>(`select id from ${PROPOSTA} where estudante_id = $1`, [c])
      ).rows[0]?.id;
      await dono.query(
        `insert into ${DECISAO} (proposta_id, decisao, motivo, por) values ($1, 'aprovada', 'motivo de teste', $2)`,
        [pid, adm],
      );
      await dono.query(
        `insert into ${TAREFA} (proposta_id, autor, titulo, edicao) values ($1, 'Autor', 'Título C', 'Edição')`,
        [pid],
      );
      await dono.query(`delete from auth."user" where id = $1`, [adm]);
      expect(
        (await dono.query(`select por from ${DECISAO} where proposta_id = $1`, [pid])).rows[0]?.por,
      ).toBeNull();
      await dono.query(`delete from auth."user" where id = $1`, [c]);
      expect(
        (await dono.query(`select 1 from ${PROPOSTA} where id = $1`, [pid])).rows,
      ).toHaveLength(0);
      expect(
        (await dono.query(`select 1 from ${DECISAO} where proposta_id = $1`, [pid])).rows,
      ).toHaveLength(0);
      const tarefa = await dono.query(
        `select proposta_id from ${TAREFA} where titulo = 'Título C'`,
      );
      expect(tarefa.rows).toHaveLength(1);
      expect(tarefa.rows[0]?.proposta_id).toBeNull();
    });

    it("a decisão só se grava para Proposta existente, uma vez, com valor da lista e motivo de 3 a 1.000", async () => {
      const pid = (
        await dono.query<{ id: string }>(
          `select id from ${PROPOSTA} where estudante_id = $1 limit 1`,
          [b],
        )
      ).rows[0]?.id;
      const tenta = async (sql: string, params: unknown[]) =>
        dono.query(sql, params).then(
          () => null,
          (e) => codigoDe(e),
        );
      const ins = `insert into ${DECISAO} (proposta_id, decisao, motivo) values ($1, $2, $3)`;
      // b já tem decisão no teste de leitura: uma segunda viola a chave primária.
      expect(await tenta(ins, [pid, "aprovada", "motivo de teste"])).toBe("23505");
      expect(await tenta(ins, [randomUUID(), "aprovada", "motivo de teste"])).toBe("23503");
      const outra = (
        await dono.query<{ id: string }>(
          `select id from ${PROPOSTA} where estudante_id = $1 and titulo = 'Obra de A 2'`,
          [a],
        )
      ).rows[0]?.id;
      expect(await tenta(ins, [outra, "talvez", "motivo de teste"])).toBe("23514");
      expect(await tenta(ins, [outra, "recusada", "ab"])).toBe("23514");
      expect(await tenta(ins, [outra, "recusada", "m".repeat(1001)])).toBe("23514");
      // 05-33a, banco r4: o banco não confia na aplicação para o motivo da decisão (invisível e comprimento depois da NFC).
      expect(await tenta(ins, [outra, "recusada", "\u200b\u200b\u200b"])).toBe("23514");
      expect(await tenta(ins, [outra, "recusada", "\ufe0f\ufe0f\ufe0f"])).toBe("23514");
      expect(await tenta(ins, [outra, "recusada", "e\u0301x"])).toBe("23514");
      expect(await tenta(ins, [outra, "recusada", "\u2003\u3000\u00a0\u2003"])).toBe("23514");
    });

    it("a tarefa de ficha só existe em rascunho e uma vez por Proposta", async () => {
      const pid = (
        await dono.query<{ id: string }>(
          `select proposta_id as id from ${TAREFA} where proposta_id is not null limit 1`,
        )
      ).rows[0]?.id;
      const tenta = (sql: string, params: unknown[]) =>
        dono.query(sql, params).then(
          () => null,
          (e) => codigoDe(e),
        );
      expect(
        await tenta(
          `insert into ${TAREFA} (proposta_id, autor, titulo, edicao) values ($1, 'A', 'T', 'E')`,
          [pid],
        ),
      ).toBe("23505");
      expect(
        await tenta(
          `insert into ${TAREFA} (autor, titulo, edicao, estado) values ('A', 'T', 'E', 'pronta')`,
          [],
        ),
      ).toBe("23514");
    });
  });

  describe("o Assistente e a carga não alcançam nada (T-05-17, AD5-13)", () => {
    it.each([
      ["assistente", () => assistente],
      ["carga", () => carga],
    ] as const)(
      "jnf_%s leva 42501 em select das três tabelas, e has_table_privilege é falso",
      async (_nome, cliente) => {
        for (const tabela of TRES) {
          const erro = await cliente()
            .query(`select 1 from ${tabela}`)
            .then(
              () => null,
              (e) => codigoDe(e),
            );
          expect(erro, tabela).toBe("42501");
        }
        const papel = _nome === "assistente" ? "jnf_assistente" : "jnf_carga";
        for (const tabela of TRES) {
          for (const p of [
            "select",
            "insert",
            "update",
            "delete",
            "truncate",
            "references",
            "trigger",
          ]) {
            const r = await dono.query<{ v: boolean }>(
              `select has_table_privilege($1, $2, $3) as v`,
              [papel, tabela, p],
            );
            expect(r.rows[0]?.v, `${papel} ${p} ${tabela}`).toBe(false);
          }
        }
      },
    );

    it("controle positivo: o mesmo papel do Assistente lê a configuração do Assistente", async () => {
      const r = await assistente.query("select 1 from acervo.assistente_configuracao limit 1");
      expect(r.rows.length).toBeGreaterThanOrEqual(0);
    });

    it("guarda permanente: nenhuma tabela de `privado` ou `admin` tem privilégio para o Assistente nem para a carga", async () => {
      const r = await dono.query<{ tabela: string; papel: string }>(`
        select n.nspname || '.' || c.relname as tabela, p.papel
          from pg_class c
          join pg_namespace n on n.oid = c.relnamespace
          cross join (values ('jnf_assistente'), ('jnf_carga')) as p (papel)
         where n.nspname in ('privado', 'admin') and c.relkind in ('r', 'p', 'v', 'm', 'f')
           and (has_table_privilege(p.papel, c.oid, 'select,insert,update,delete,truncate,references,trigger')
                or has_any_column_privilege(p.papel, c.oid, 'select,insert,update,references'))`);
      expect(r.rows, JSON.stringify(r.rows)).toEqual([]);
      // Controle positivo: a varredura enxerga as três tabelas (o aplicativo tem `select` nelas).
      const vistas = await dono.query(
        `select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace
          where n.nspname || '.' || c.relname = any ($1) and has_table_privilege('jnf_app', c.oid, 'select')`,
        [TRES],
      );
      expect(vistas.rows).toHaveLength(3);
    });

    it("o aplicativo tem exatamente select e insert na Proposta e só select nas outras duas", async () => {
      const tem = async (tabela: string, p: string) =>
        (
          await dono.query<{ v: boolean }>(`select has_table_privilege('jnf_app', $1, $2) as v`, [
            tabela,
            p,
          ])
        ).rows[0]?.v;
      expect(await tem(PROPOSTA, "select")).toBe(true);
      expect(await tem(PROPOSTA, "insert")).toBe(true);
      for (const p of ["update", "delete", "truncate", "references", "trigger"]) {
        expect(await tem(PROPOSTA, p), `Proposta ${p}`).toBe(false);
      }
      for (const t of [DECISAO, TAREFA]) {
        expect(await tem(t, "select")).toBe(true);
        for (const p of ["insert", "update", "delete", "truncate", "references", "trigger"]) {
          expect(await tem(t, p), `${t} ${p}`).toBe(false);
        }
      }
    });
  });
});
