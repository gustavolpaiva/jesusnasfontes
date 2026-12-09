import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { ALVOS, LIMITES, ORIGENS, TIPOS } from "@/modules/retornos/campos";
import { urlDoPapel } from "../../../src/db/url";
import {
  type BancoDeExecucao,
  criarBancoPreparado,
  removerBancoDeExecucao,
} from "../../support/banco-local";
import { type CasoDeSessao, criarSessaoDeTeste } from "../../support/sessao-admin-banco";

// Plano 06-04 (migração 0058; RET-01, RET-02, RET-04, RET-06, RET-08; AD6-01, AD6-02, AD6-05, AD6-08; T-06-05 a T-06-08): o armazenamento do Retorno,
// provado no banco. Isolamento entre Estudantes, leitura do Admin só com segundo fator, escrita fechada, tetos e formato, duplicata e nenhum alcance do
// Assistente nem da carga. Banco descartável SÓ deste arquivo; fora do Neon. Texto de teste genérico, nunca de retorno real.

const emNeon = () => inject("alvoBanco") === "neon";

const RETORNO = "privado.retorno";

type Papel = "app" | "migra" | "carga" | "assistente";
type Capturado = { codigo: string | undefined; restricao: string | undefined };
const codigoDe = (e: unknown) => (e as { code?: string }).code;

describe.skipIf(emNeon())("Retorno: armazenamento, RLS e privilégios (0058)", () => {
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

  /** Roda `fn` numa transação do aplicativo com o contexto posto (como `comEstudante` e `comAdmin`); desfaz se `confirmar` é falso. */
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

  const INSERIR = `insert into ${RETORNO} (estudante_id, tipo, alvo, texto, referencia, origem)
    values ($1, $2, $3, $4, $5, $6)`;
  type Campos = Partial<{
    tipo: string;
    alvo: string;
    texto: string;
    referencia: string | null;
    origem: string;
  }>;
  const valores = (id: string, c: Campos = {}) => [
    id,
    c.tipo ?? "ajuste",
    c.alvo ?? "site",
    c.texto ?? `Texto de teste ${randomUUID()}`,
    c.referencia === undefined ? null : c.referencia,
    c.origem ?? "formulario",
  ];
  const gravar = (id: string, c: Campos = {}) =>
    como({ estudante: id }, (cl) => cl.query(INSERIR, valores(id, c)));
  const erroAoGravar = (id: string, c: Campos = {}) =>
    erroDe({ estudante: id }, INSERIR, valores(id, c));

  const novoEstudante = async (prefixo: string) => {
    const id = randomUUID();
    await dono.query(`insert into auth."user" (id, email, role) values ($1, $2, 'estudante')`, [
      id,
      `${prefixo}-${id.slice(0, 8)}@exemplo.invalid`,
    ]);
    return id;
  };

  const contarComoDono = async () =>
    (await dono.query<{ n: number }>(`select count(*)::int as n from ${RETORNO}`)).rows[0]?.n;

  beforeAll(async () => {
    const preparado = await criarBancoPreparado();
    banco = preparado.banco;
    env = preparado.env;
    dono = new pg.Client({ connectionString: banco.url });
    await dono.connect();
    app = await conectar("app");
    carga = await conectar("carga");
    assistente = await conectar("assistente");
    a = await novoEstudante("a");
    b = await novoEstudante("b");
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

  describe("isolamento entre Estudantes (T-06-05)", () => {
    it("A grava e lê os seus; B não vê nenhum de A; sem contexto a leitura devolve zero linhas", async () => {
      await gravar(a, { texto: "Retorno de A 1" });
      await gravar(a, { texto: "Retorno de A 2" });
      await gravar(b, { texto: "Retorno de B 1" });
      const deA = await como({ estudante: a }, (c) =>
        c.query<{ estudante_id: string }>(`select estudante_id from ${RETORNO}`),
      );
      expect(deA.rows).toHaveLength(2);
      expect(deA.rows.every((l) => l.estudante_id === a)).toBe(true);
      const deB = await como({ estudante: b }, (c) =>
        c.query<{ estudante_id: string }>(`select estudante_id from ${RETORNO}`),
      );
      expect(deB.rows).toHaveLength(1);
      expect(deB.rows[0]?.estudante_id).toBe(b);
      // Controle positivo: o dono do banco enxerga os três.
      expect(await contarComoDono()).toBeGreaterThanOrEqual(3);
      const semContexto = await como({}, (c) => c.query(`select 1 from ${RETORNO}`));
      expect(semContexto.rows).toHaveLength(0);
    });

    it("gravar com o estudante_id de B sob o contexto de A viola a política (42501); sem contexto também", async () => {
      expect((await erroDe({ estudante: a }, INSERIR, valores(b)))?.codigo).toBe("42501");
      expect((await erroDe({}, INSERIR, valores(a)))?.codigo).toBe("42501");
      // Controle positivo: o mesmo insert, no contexto certo, passa.
      expect(await erroAoGravar(a)).toBeNull();
    });
  });

  describe("leitura do Admin (T-06-06, RET-04)", () => {
    it("o Admin com segundo fator lê os retornos de A e de B", async () => {
      const r = await como({ admin: sessoes["admin-com-segundo-fator"].sessaoId }, (c) =>
        c.query<{ estudante_id: string }>(`select estudante_id from ${RETORNO}`),
      );
      const ids = new Set(r.rows.map((l) => l.estudante_id));
      expect(ids.has(a)).toBe(true);
      expect(ids.has(b)).toBe(true);
    });

    it.each(["admin-sem-segundo-fator", "estudante", "geracao-antiga", "sessao-vencida"] as const)(
      "sessão %s lê zero linhas de outros Estudantes",
      async (caso) => {
        const r = await como({ admin: sessoes[caso].sessaoId }, (c) =>
          c.query(`select 1 from ${RETORNO}`),
        );
        expect(r.rows).toHaveLength(0);
      },
    );

    it("id de sessão inexistente lê zero linhas", async () => {
      const r = await como({ admin: randomUUID() }, (c) => c.query(`select 1 from ${RETORNO}`));
      expect(r.rows).toHaveLength(0);
    });
  });

  describe("escrita fechada", () => {
    it("UPDATE, DELETE e TRUNCATE levam 42501, também com o contexto do dono", async () => {
      expect(
        (await erroDe({ estudante: a }, `update ${RETORNO} set texto = 'outro texto'`))?.codigo,
      ).toBe("42501");
      expect((await erroDe({ estudante: a }, `delete from ${RETORNO}`))?.codigo).toBe("42501");
      expect((await erroDe({ estudante: a }, `truncate ${RETORNO}`))?.codigo).toBe("42501");
    });
  });

  describe("tetos e formato (RET-02, T-06-08)", () => {
    it("os números do banco são os de campos.ts (controle: lista de tipos, alvos e origens)", () => {
      expect(LIMITES.texto).toBe(1500);
      expect(LIMITES.referencia).toBe(200);
      expect([...TIPOS]).toEqual(["ajuste", "correcao", "melhoria"]);
      expect([...ALVOS]).toEqual(["site", "passagem", "ficha", "mapa"]);
      expect([...ORIGENS]).toEqual(["formulario"]);
    });

    it("texto: o valor exato do teto passa e mais um é recusado (23514)", async () => {
      const unico = await novoEstudante("teto");
      expect(await erroAoGravar(unico, { texto: "x".repeat(LIMITES.texto) })).toBeNull();
      const longo = await erroAoGravar(unico, { texto: "z".repeat(LIMITES.texto + 1) });
      expect(longo?.codigo).toBe("23514");
      expect(longo?.restricao).toBe("retorno_texto_tamanho");
    });

    it("referência: 200 passa e 201 é recusado (23514)", async () => {
      const unico = await novoEstudante("ref");
      expect(await erroAoGravar(unico, { referencia: "r".repeat(LIMITES.referencia) })).toBeNull();
      const longo = await erroAoGravar(unico, { referencia: "s".repeat(LIMITES.referencia + 1) });
      expect(longo?.codigo).toBe("23514");
      expect(longo?.restricao).toBe("retorno_referencia_tamanho");
    });

    it("o teto conta pontos de código, não unidades UTF-16", async () => {
      const unico = await novoEstudante("pc");
      expect(await erroAoGravar(unico, { texto: "\u{1F600}".repeat(LIMITES.texto) })).toBeNull();
      expect(
        (await erroAoGravar(unico, { texto: "\u{1F601}".repeat(LIMITES.texto + 1) }))?.codigo,
      ).toBe("23514");
    });

    it("o teto vale DEPOIS da normalização NFC (06-47: U+0344 vira dois pontos de código)", async () => {
      const unico = await novoEstudante("nfc-teto");
      // U+0344 decompõe em U+0308 U+0301 na NFC: 751 viram 1.502 pontos de código, acima do teto de 1.500.
      const texto = "̈́".repeat(751);
      expect(texto.normalize("NFC").length).toBeGreaterThan(LIMITES.texto);
      const longo = await erroAoGravar(unico, { texto });
      expect(longo?.codigo).toBe("23514");
      expect(longo?.restricao).toBe("retorno_texto_tamanho");
      const ref = "̈́".repeat(101);
      expect(Array.from(ref.normalize("NFC")).length).toBeGreaterThan(LIMITES.referencia);
      const refLonga = await erroAoGravar(unico, { referencia: ref });
      expect(refLonga?.codigo).toBe("23514");
      expect(refLonga?.restricao).toBe("retorno_referencia_tamanho");
      // Controle positivo: no teto exato depois da NFC passa.
      expect(await erroAoGravar(unico, { texto: "̈́".repeat(750) })).toBeNull();
    });

    it.each([
      ["tipo fora da lista", { tipo: "outro" }, "retorno_tipo_valido"],
      ["alvo fora da lista", { alvo: "pagina" }, "retorno_alvo_valido"],
      ["origem fora da lista", { origem: "assistente" }, "retorno_origem_valida"],
      ["texto vazio", { texto: "" }, "retorno_texto_tamanho"],
      ["texto só de espaço", { texto: "   " }, "retorno_texto_tamanho"],
      ["texto só de espaço do Unicode", { texto: " 　 " }, "retorno_texto_tamanho"],
      ["referência só de espaço", { referencia: "  " }, "retorno_referencia_tamanho"],
    ] as const)("recusa (23514): %s", async (_nome, campos, restricao) => {
      const r = await erroAoGravar(a, campos as Campos);
      expect(r?.codigo).toBe("23514");
      expect(r?.restricao).toBe(restricao);
    });

    it("aceita cada tipo e cada alvo da lista (controle positivo das recusas)", async () => {
      const unico = await novoEstudante("lista");
      for (const tipo of TIPOS) {
        for (const alvo of ALVOS) {
          expect(await erroAoGravar(unico, { tipo, alvo }), `${tipo}/${alvo}`).toBeNull();
        }
      }
    });

    const PROIBIDOS: ReadonlyArray<[string, string]> = [
      ["controle C0", "\u0007"],
      ["DEL", "\u007f"],
      ["controle C1", "\u0085"],
      ["largura zero", "​"],
      ["marca direcional", "‏"],
      ["separador de linha", " "],
      ["bidirecional", "‮"],
      ["isolado bidirecional", "⁧"],
      ["BOM", "﻿"],
      ["marca de etiqueta", "\u{e0041}"],
      ["seletor de variação", "️"],
      ["seletor de variação do suplemento", "\u{e0100}"],
      ["junta-palavras", "⁠"],
      ["hífen condicional", "­"],
      ["preenchimento hangul", "ㅤ"],
      ["formato do plano suplementar", "\u{1bca0}"],
      ["sinal numerico arabe", "؀"],
    ];
    for (const campo of ["texto", "referencia"] as const) {
      it.each(PROIBIDOS)(`${campo}: recusa ${"%s"} (23514)`, async (_nome, c) => {
        const r = await erroAoGravar(a, { [campo]: `ab${c}cd` });
        expect(r?.codigo).toBe("23514");
        expect(r?.restricao).toBe(`retorno_${campo}_caractere`);
      });
    }

    it("o check do banco cobre TODO caractere Cf, Zl, Zp e Default_Ignorable do Unicode do Node", async () => {
      const migracao = readFileSync(
        path.join(process.cwd(), "db", "migrations", "0058_retorno.sql"),
        "utf-8",
      );
      const classe = /referencia !~ '(\[[^']*\])'/.exec(migracao)?.[1];
      expect(classe).toBeTruthy();
      const alvo = /^[\p{Cf}\p{Default_Ignorable_Code_Point}\p{Zl}\p{Zp}]$/u;
      const cps: number[] = [];
      for (let cp = 0x80; cp <= 0x10ffff; cp++) {
        if (cp >= 0xd800 && cp <= 0xdfff) continue;
        if (alvo.test(String.fromCodePoint(cp))) cps.push(cp);
      }
      // Controle positivo do instrumento: a varredura achou a propriedade e o caso que já escapou na Fase 5.
      expect(cps).toContain(0x1bca0);
      expect(cps.length).toBeGreaterThan(100);
      const livres = await dono.query<{ cp: number }>(
        "select cp from unnest($1::int[]) as cp where chr(cp) !~ $2",
        [cps, classe],
      );
      expect(livres.rows.map((l) => l.cp.toString(16))).toEqual([]);
      // Controle negativo: letra comum NÃO casa a classe.
      const comum = await dono.query("select 1 where chr(233) ~ $1", [classe]);
      expect(comum.rowCount).toBe(0);
    });

    it("só o texto aceita quebra de linha; a referência é de uma linha", async () => {
      const unico = await novoEstudante("nl");
      expect(await erroAoGravar(unico, { texto: "linha um\nlinha dois" })).toBeNull();
      expect((await erroAoGravar(unico, { referencia: "um\ndois" }))?.codigo).toBe("23514");
    });
  });

  describe("duplicata (AD6-05)", () => {
    it("mesmo tipo, alvo e texto normalizado do mesmo Estudante viola retorno_duplicado (23505)", async () => {
      const unico = await novoEstudante("dup");
      await gravar(unico, { tipo: "ajuste", alvo: "ficha", texto: "Texto   Repetido" });
      const r = await erroAoGravar(unico, {
        tipo: "ajuste",
        alvo: "ficha",
        texto: "  texto repetido ",
      });
      expect(r?.codigo).toBe("23505");
      expect(r?.restricao).toBe("retorno_duplicado");
    });

    it("NFC e NFD, e espaço do Unicode no meio ou nas pontas, são o MESMO texto", async () => {
      const unico = await novoEstudante("nfc");
      await gravar(unico, { texto: "José acentuado" });
      for (const texto of ["José acentuado", " José  acentuado　"]) {
        const r = await erroAoGravar(unico, { texto });
        expect(r?.codigo, JSON.stringify(texto)).toBe("23505");
      }
    });

    it("texto diferente no mesmo alvo, outro tipo, outro alvo e outro Estudante passam (controles)", async () => {
      const unico = await novoEstudante("dup2");
      const outro = await novoEstudante("dup3");
      await gravar(unico, { tipo: "ajuste", alvo: "mapa", texto: "Base" });
      expect(
        await erroAoGravar(unico, { tipo: "ajuste", alvo: "mapa", texto: "Outra" }),
      ).toBeNull();
      expect(
        await erroAoGravar(unico, { tipo: "melhoria", alvo: "mapa", texto: "Base" }),
      ).toBeNull();
      expect(await erroAoGravar(unico, { tipo: "ajuste", alvo: "site", texto: "Base" })).toBeNull();
      expect(await erroAoGravar(outro, { tipo: "ajuste", alvo: "mapa", texto: "Base" })).toBeNull();
    });

    it("a chave de duplicata é gerada pelo banco e não aceita valor da aplicação", async () => {
      const unico = await novoEstudante("gen");
      const r = await erroDe(
        { estudante: unico },
        `insert into ${RETORNO} (estudante_id, tipo, alvo, texto, chave_de_duplicata) values ($1, 'ajuste', 'site', 'x', 'y')`,
        [unico],
      );
      expect(r?.codigo).toBe("428C9");
    });
  });

  describe("cascata (RET-06)", () => {
    it("apagar a conta apaga os retornos dela e só os dela", async () => {
      const c = await novoEstudante("casc");
      await gravar(c, { texto: "Retorno de C" });
      expect(
        (await dono.query(`select 1 from ${RETORNO} where estudante_id = $1`, [c])).rows,
      ).toHaveLength(1);
      await dono.query(`delete from auth."user" where id = $1`, [c]);
      expect(
        (await dono.query(`select 1 from ${RETORNO} where estudante_id = $1`, [c])).rows,
      ).toHaveLength(0);
      // Controle: os de A continuam.
      expect(
        (await dono.query(`select 1 from ${RETORNO} where estudante_id = $1`, [a])).rows.length,
      ).toBeGreaterThan(0);
    });
  });

  describe("o Assistente e a carga não alcançam nada (T-06-07, RET-08)", () => {
    it.each([
      ["assistente", () => assistente],
      ["carga", () => carga],
    ] as const)(
      "jnf_%s leva 42501 em select, e nenhum privilégio, nem em coluna",
      async (nome, cliente) => {
        const erro = await cliente()
          .query(`select 1 from ${RETORNO}`)
          .then(
            () => null,
            (e) => codigoDe(e),
          );
        expect(erro).toBe("42501");
        const papel = `jnf_${nome}`;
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
            [papel, RETORNO, p],
          );
          expect(r.rows[0]?.v, `${papel} ${p}`).toBe(false);
        }
        const colunas = await dono.query<{ coluna: string; v: boolean }>(
          `select attname::text as coluna,
                has_column_privilege($1, $2::regclass, attname, 'select,insert,update,references') as v
           from pg_attribute where attrelid = $2::regclass and attnum > 0 and not attisdropped`,
          [papel, RETORNO],
        );
        // Controle positivo do instrumento: enxergou as colunas da tabela.
        expect(colunas.rows.length).toBeGreaterThanOrEqual(9);
        expect(colunas.rows.filter((l) => l.v)).toEqual([]);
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
      const vista = await dono.query(
        `select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace
          where n.nspname || '.' || c.relname = $1 and has_table_privilege('jnf_app', c.oid, 'select')`,
        [RETORNO],
      );
      expect(vista.rows).toHaveLength(1);
    });

    it("o aplicativo tem exatamente select e insert, sem repasse", async () => {
      const tem = async (p: string) =>
        (
          await dono.query<{ v: boolean }>(`select has_table_privilege('jnf_app', $1, $2) as v`, [
            RETORNO,
            p,
          ])
        ).rows[0]?.v;
      expect(await tem("select")).toBe(true);
      expect(await tem("insert")).toBe(true);
      for (const p of ["update", "delete", "truncate", "references", "trigger"]) {
        expect(await tem(p), p).toBe(false);
      }
      expect(await tem("select with grant option")).toBe(false);
      expect(await tem("insert with grant option")).toBe(false);
    });
  });
});
