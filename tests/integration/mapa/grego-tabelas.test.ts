import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { urlDoPapel } from "../../../src/db/url";
import {
  type BancoDeExecucao,
  criarBancoPreparado,
  removerBancoDeExecucao,
} from "../../support/banco-local";
import { semearTexto } from "../../support/preparar-banco";
import { comTravaDePapeis } from "../../support/trava-de-papeis";

// Fase 03, plano 04 (D-10, D-11, D-12, D-33): as tabelas do grego nos bastidores, das falas e do dicionário, em `acervo`, isoladas do
// Assistente. A matriz de privilégios (tests/support/matriz-privilegios/grego.ts) é lida pelo harness de privilegios.test.ts; aqui ficam
// as restrições de dado (NFC, transliteração, cobertura, estado), as chaves, o que cada papel de fato consegue fazer e a autoverificação
// da migração 0041 exercitada com concessões indevidas. Só banco descartável local; os literais gregos entram por codepoint.

const emNeon = () => inject("alvoBanco") === "neon";
const MIGRACAO = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
  "..",
  "db",
  "migrations",
  "0041_acervo_mapa_grego.sql",
);
const TABELAS = [
  "mapa_lema",
  "mapa_versiculo_lema",
  "mapa_fala",
  "mapa_dicionario",
  "mapa_grego_ausente",
] as const;

// "αγάπη" com o acento tonos (U+03AC, a forma NFC) e com a oxia (U+1F71, a forma que o NFC troca por tonos).
const AGAPE_NFC = "\u03b1\u03b3\u03ac\u03c0\u03b7";
const AGAPE_OXIA = "\u03b1\u03b3\u1f71\u03c0\u03b7";
const FILEO = "φιλέω";
const JO_3_16 = 43003016;
const JO_3_17 = 43003017;

describe.skipIf(emNeon())("tabelas do grego, das falas e do dicionário (migração 0041)", () => {
  let banco: BancoDeExecucao | undefined;
  let env: Record<string, string>;
  let admin: pg.Client;
  let dono: pg.Client;
  let texto: string;

  beforeAll(async () => {
    const preparado = await criarBancoPreparado();
    banco = preparado.banco;
    env = preparado.env;
    admin = new pg.Client({ connectionString: banco.url });
    await admin.connect();
    dono = new pg.Client({ connectionString: urlDoPapel("migra", { agrupada: false }, env) });
    await dono.connect();
    await semearTexto({ livros: [43] }, env);
    texto = readFileSync(MIGRACAO, "utf8");
  }, 180_000);

  afterAll(async () => {
    await dono?.end().catch(() => {});
    await admin?.end().catch(() => {});
    if (banco) await removerBancoDeExecucao(banco.nome);
  });

  const comoPapel = async <T>(
    papel: "app" | "carga" | "assistente",
    fn: (c: pg.Client) => Promise<T>,
  ): Promise<T> => {
    const c = new pg.Client({ connectionString: urlDoPapel(papel, { agrupada: false }, env) });
    await c.connect();
    try {
      return await fn(c);
    } finally {
      await c.end();
    }
  };
  // Violação de restrição `check` devolve "23514:<nome da restrição>": o teste só passa se a restrição certa for a que reprovou.
  const codigoDe = (erro: unknown) => {
    const e = erro as { code?: string; constraint?: string };
    return e.code === "23514" ? `${e.code}:${e.constraint}` : e.code;
  };
  const falha = async (fn: () => Promise<unknown>) => fn().then(() => undefined, codigoDe);

  // Insere como o dono das tabelas (migra) fora de transação aberta, para os testes de restrição.
  const inserir = (sql: string, params: unknown[] = []) => dono.query(sql, params);

  it("as cinco tabelas existem em acervo, a migração não cria esquema e o bootstrap não foi tocado", async () => {
    const r = await admin.query(
      `select relname from pg_class where relnamespace = 'acervo'::regnamespace and relname = any($1) and relkind = 'r' order by 1`,
      [[...TABELAS]],
    );
    expect(r.rows.map((l) => l.relname)).toEqual([...TABELAS].sort());
    const semComentario = texto.replace(/^--.*$/gm, "");
    expect(semComentario).not.toMatch(/create\s+schema/i);
    // Controle positivo do método: a mesma busca acha o termo quando ele existe.
    expect(semComentario).toMatch(/create\s+table/i);
  });

  describe("mapa_lema", () => {
    it("aceita lema em NFC e transliteração em a-z e hífen", async () => {
      await inserir(
        "insert into acervo.mapa_lema (id, transliteracao, glosa_pt) values ($1, 'agape', null), ($2, 'a-gape', 'amor')",
        [AGAPE_NFC, FILEO],
      );
      const r = await admin.query("select count(*)::int as n from acervo.mapa_lema");
      expect(r.rows[0]?.n).toBe(2);
    });

    it("recusa lema fora de NFC (oxia U+1F71 no lugar do tonos U+03AC)", async () => {
      // Controle: as duas grafias são texto diferente para o Postgres e só a segunda é NFC.
      expect(AGAPE_NFC).not.toBe(AGAPE_OXIA);
      expect(AGAPE_OXIA.normalize("NFC")).toBe(AGAPE_NFC);
      const r = await admin.query("select normalize($1::text, nfc) = $1::text as nfc", [
        AGAPE_OXIA,
      ]);
      expect(r.rows[0]?.nfc).toBe(false);
      expect(
        await falha(() =>
          inserir("insert into acervo.mapa_lema (id, transliteracao) values ($1, 'agape')", [
            AGAPE_OXIA,
          ]),
        ),
      ).toBe("23514:mapa_lema_id_nfc");
    });

    it.each([
      ["acento", "agápe"],
      ["maiúscula", "Agape"],
      ["algarismo", "agape1"],
      ["hífen no fim", "agape-"],
      ["hífen no começo", "-agape"],
      ["dois hífens", "a--gape"],
      ["espaço", "a gape"],
      ["vazio", ""],
    ])("recusa transliteração com %s", async (_nome, valor) => {
      expect(
        await falha(() =>
          inserir("insert into acervo.mapa_lema (id, transliteracao) values ($1, $2)", [
            `αβ${valor.length}${_nome.length}`,
            valor,
          ]),
        ),
      ).toBe("23514:mapa_lema_transliteracao_formato");
    });

    it("recusa transliteração nula (o grego nunca é exibido, a transliteração sempre)", async () => {
      expect(
        await falha(() =>
          inserir("insert into acervo.mapa_lema (id, transliteracao) values ($1, null)", ["αγ"]),
        ),
      ).toBe("23502");
    });
  });

  describe("mapa_versiculo_lema", () => {
    it("liga versículo e lema, com chave dupla e índice por lema", async () => {
      await inserir(
        "insert into acervo.mapa_versiculo_lema (versiculo_id, lema_id) values ($1, $2)",
        [JO_3_16, AGAPE_NFC],
      );
      expect(
        await falha(() =>
          inserir(
            "insert into acervo.mapa_versiculo_lema (versiculo_id, lema_id) values ($1, $2)",
            [JO_3_16, AGAPE_NFC],
          ),
        ),
      ).toBe("23505");
      const idx = await admin.query(
        `select indexdef from pg_indexes where schemaname = 'acervo' and tablename = 'mapa_versiculo_lema'`,
      );
      expect(idx.rows.map((l) => String(l.indexdef)).join("\n")).toMatch(/\(lema_id\)/);
    });

    it("recusa versículo inexistente e lema inexistente (chave estrangeira)", async () => {
      expect(
        await falha(() =>
          inserir(
            "insert into acervo.mapa_versiculo_lema (versiculo_id, lema_id) values (99999999, $1)",
            [AGAPE_NFC],
          ),
        ),
      ).toBe("23503");
      expect(
        await falha(() =>
          inserir(
            "insert into acervo.mapa_versiculo_lema (versiculo_id, lema_id) values ($1, $2)",
            [JO_3_17, "αγγ"],
          ),
        ),
      ).toBe("23503");
    });
  });

  describe("mapa_fala", () => {
    it.each(["jesus", "parcial", "nao"])("aceita o estado %s", async (estado) => {
      const chave = { jesus: JO_3_16, parcial: JO_3_17, nao: 43003018 }[estado];
      await inserir("insert into acervo.mapa_fala (versiculo_id, estado) values ($1, $2)", [
        chave,
        estado,
      ]);
    });

    it("recusa estado fora dos três, versículo repetido e versículo inexistente", async () => {
      expect(
        await falha(() =>
          inserir(
            "insert into acervo.mapa_fala (versiculo_id, estado) values ($1, 'talvez')",
            [43003019],
          ),
        ),
      ).toBe("23514:mapa_fala_estado_valido");
      expect(
        await falha(() =>
          inserir("insert into acervo.mapa_fala (versiculo_id, estado) values ($1, 'nao')", [
            JO_3_16,
          ]),
        ),
      ).toBe("23505");
      expect(
        await falha(() =>
          inserir("insert into acervo.mapa_fala (versiculo_id, estado) values (99999999, 'nao')"),
        ),
      ).toBe("23503");
    });
  });

  describe("mapa_dicionario", () => {
    it("aceita cobertura de 0 a 1, chave tripla e índice por lexema", async () => {
      for (const [lema, cobertura] of [
        [AGAPE_NFC, "0.95"],
        [FILEO, "0"],
      ] as const) {
        await inserir(
          "insert into acervo.mapa_dicionario (familia_id, lexema, lema_id, cobertura) values ('amar', 'ama', $1, $2)",
          [lema, cobertura],
        );
      }
      await inserir(
        "insert into acervo.mapa_dicionario (familia_id, lexema, lema_id, cobertura) values ('amar', 'amar', $1, 1)",
        [AGAPE_NFC],
      );
      expect(
        await falha(() =>
          inserir(
            "insert into acervo.mapa_dicionario (familia_id, lexema, lema_id, cobertura) values ('amar', 'ama', $1, 0.5)",
            [AGAPE_NFC],
          ),
        ),
      ).toBe("23505");
      const idx = await admin.query(
        `select indexdef from pg_indexes where schemaname = 'acervo' and tablename = 'mapa_dicionario'`,
      );
      expect(idx.rows.map((l) => String(l.indexdef)).join("\n")).toMatch(/\(lexema\)/);
    });

    it.each(["1.01", "-0.01", "2"])("recusa cobertura %s", async (valor) => {
      expect(
        await falha(() =>
          inserir(
            "insert into acervo.mapa_dicionario (familia_id, lexema, lema_id, cobertura) values ('outra', 'amor', $1, $2)",
            [AGAPE_NFC, valor],
          ),
        ),
      ).toBe("23514:mapa_dicionario_cobertura_faixa");
    });

    it("recusa lema inexistente, cobertura nula e lexema fora do desenho do Postgres", async () => {
      expect(
        await falha(() =>
          inserir(
            "insert into acervo.mapa_dicionario (familia_id, lexema, lema_id, cobertura) values ('x', 'amor', $1, 0.5)",
            ["αγγ"],
          ),
        ),
      ).toBe("23503");
      expect(
        await falha(() =>
          inserir(
            "insert into acervo.mapa_dicionario (familia_id, lexema, lema_id, cobertura) values ('x', 'amor', $1, null)",
            [AGAPE_NFC],
          ),
        ),
      ).toBe("23502");
      // O lexema é o que `to_tsvector('public.pt_unaccent', ...)` produz: minúsculo, sem acento. O parser mantém o hífen (medido: 'bem-aventurados'
      // dá 'bem-aventur', 'bem' e 'aventur'; 'chamou-o' dá 'chamou-'), então o hífen entra; controle positivo antes do negativo.
      const produzidos = (
        await admin.query(
          "select unnest(tsvector_to_array(to_tsvector('public.pt_unaccent', 'bem-aventurados chamou-o'))) as l",
        )
      ).rows.map((l) => String(l.l));
      expect(produzidos).toEqual(
        expect.arrayContaining(["bem-aventur", "bem", "aventur", "chamou-"]),
      );
      for (const lexema of produzidos) {
        await inserir(
          "insert into acervo.mapa_dicionario (familia_id, lexema, lema_id, cobertura) values ('composta', $1, $2, 0.5)",
          [lexema, AGAPE_NFC],
        );
      }
      for (const lexema of ["Amor", "amôr", "", "dois palavras"]) {
        expect(
          await falha(() =>
            inserir(
              "insert into acervo.mapa_dicionario (familia_id, lexema, lema_id, cobertura) values ('x', $1, $2, 0.5)",
              [lexema, AGAPE_NFC],
            ),
          ),
          lexema,
        ).toBe("23514:mapa_dicionario_lexema_formato");
      }
    });
  });

  describe("mapa_grego_ausente", () => {
    it("guarda o versículo sem grego, uma vez só e só se ele existir", async () => {
      await inserir("insert into acervo.mapa_grego_ausente (versiculo_id) values ($1)", [JO_3_16]);
      expect(
        await falha(() =>
          inserir("insert into acervo.mapa_grego_ausente (versiculo_id) values ($1)", [JO_3_16]),
        ),
      ).toBe("23505");
      expect(
        await falha(() =>
          inserir("insert into acervo.mapa_grego_ausente (versiculo_id) values (99999999)"),
        ),
      ).toBe("23503");
    });
  });

  describe("o que cada papel consegue de fato (D-33, D-35)", () => {
    it("o aplicativo lê as cinco tabelas e não escreve em nenhuma", async () => {
      await comoPapel("app", async (c) => {
        for (const t of TABELAS) {
          expect(
            (await c.query(`select count(*)::int as n from acervo.${t}`)).rows[0]?.n,
          ).toBeGreaterThanOrEqual(0);
        }
        expect(
          await falha(() =>
            c.query("insert into acervo.mapa_grego_ausente (versiculo_id) values (43003020)"),
          ),
        ).toBe("42501");
        expect(await falha(() => c.query("update acervo.mapa_lema set glosa_pt = 'x'"))).toBe(
          "42501",
        );
        expect(await falha(() => c.query("delete from acervo.mapa_fala"))).toBe("42501");
        expect(await falha(() => c.query("truncate acervo.mapa_dicionario"))).toBe("42501");
      });
    });

    it("a carga tem DML (inclusive a chave estrangeira ao versículo e ao lema) e nunca TRUNCATE", async () => {
      await comoPapel("carga", async (c) => {
        await c.query("insert into acervo.mapa_lema (id, transliteracao) values ($1, 'teste')", [
          "τε",
        ]);
        await c.query(
          "insert into acervo.mapa_versiculo_lema (versiculo_id, lema_id) values ($1, $2)",
          [JO_3_17, "τε"],
        );
        await c.query("update acervo.mapa_lema set glosa_pt = 'prova' where id = $1", ["τε"]);
        await c.query("delete from acervo.mapa_versiculo_lema where lema_id = $1", ["τε"]);
        await c.query("delete from acervo.mapa_lema where id = $1", ["τε"]);
        for (const t of TABELAS) {
          expect(await falha(() => c.query(`truncate acervo.${t}`)), t).toBe("42501");
        }
      });
    });

    it("o Assistente não lê nenhuma delas (negado por concessão, não por política)", async () => {
      await comoPapel("assistente", async (c) => {
        for (const t of TABELAS) {
          expect(await falha(() => c.query(`select 1 from acervo.${t} limit 1`)), t).toBe("42501");
        }
        // Controle positivo: o mesmo papel ainda lê o que a Fase 2 lhe deu (a Bíblia).
        expect(
          (await c.query("select count(*)::int as n from acervo.versiculo")).rows[0]?.n,
        ).toBeGreaterThan(0);
      });
    });
  });

  describe("a migração: idempotência e autoverificação", () => {
    const aplicar = async (sql: string) => {
      await dono.query("begin");
      try {
        await dono.query(sql);
        await dono.query("commit");
      } catch (erro) {
        await dono.query("rollback").catch(() => {});
        throw erro;
      }
    };
    const administrador = async (sql: string) => {
      const c = new pg.Client({ connectionString: banco?.url });
      await c.connect();
      try {
        await c.query(sql);
      } finally {
        await c.end();
      }
    };
    const FOTO = `
      select c.relname, c.relacl::text as tabela,
             (select string_agg(a.attname || '=' || coalesce(a.attacl::text, ''), ';' order by a.attnum)
                from pg_attribute a where a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped) as colunas
        from pg_class c
       where c.relnamespace = 'acervo'::regnamespace and c.relname = any($1) and c.relkind = 'r' order by 1`;
    const blocoDeAutoverificacao = () => {
      const i = texto.lastIndexOf("do $$");
      if (i < 0) throw new Error("a migração 0041 não tem o bloco de autoverificação");
      return texto.slice(i);
    };

    it("aplicar duas vezes não muda tabelas, dados nem privilégios", async () => {
      const antes = (await admin.query(FOTO, [[...TABELAS]])).rows;
      const dadosAntes = (await admin.query("select count(*)::int as n from acervo.mapa_lema"))
        .rows[0]?.n;
      expect(antes).toHaveLength(5);
      await aplicar(texto);
      await aplicar(texto);
      expect((await admin.query(FOTO, [[...TABELAS]])).rows).toEqual(antes);
      expect(
        (await admin.query("select count(*)::int as n from acervo.mapa_lema")).rows[0]?.n,
      ).toBe(dadosAntes);
    });

    // Cada caso concede o que não pode, prova que a autoverificação falha alto com 42501 dizendo tabela e papel (nunca valor) e desfaz.
    const CASOS: ReadonlyArray<{ nome: string; conceder: string; desfazer: string; cita: RegExp }> =
      [
        {
          nome: "o Assistente lê uma tabela",
          conceder: "grant select on acervo.mapa_lema to jnf_assistente",
          desfazer: "revoke all on acervo.mapa_lema from jnf_assistente",
          cita: /mapa_lema.*jnf_assistente/,
        },
        {
          nome: "o Assistente lê uma coluna só",
          conceder: "grant select (estado) on acervo.mapa_fala to jnf_assistente",
          desfazer: "revoke all (estado) on acervo.mapa_fala from jnf_assistente",
          cita: /mapa_fala.*jnf_assistente/,
        },
        {
          nome: "o Assistente escreve numa coluna (insert por coluna)",
          conceder: "grant insert (lexema) on acervo.mapa_dicionario to jnf_assistente",
          desfazer: "revoke all (lexema) on acervo.mapa_dicionario from jnf_assistente",
          cita: /mapa_dicionario.*jnf_assistente/,
        },
        {
          nome: "o público (PUBLIC) lê uma tabela, e o revoke por papel não o alcança",
          conceder: "grant select on acervo.mapa_versiculo_lema to public",
          desfazer: "revoke all on acervo.mapa_versiculo_lema from public",
          cita: /mapa_versiculo_lema.*jnf_assistente/,
        },
        {
          nome: "o público (PUBLIC) recebe MAINTAIN, que o revoke por papel não alcança",
          conceder: "grant maintain on acervo.mapa_grego_ausente to public",
          desfazer: "revoke maintain on acervo.mapa_grego_ausente from public",
          cita: /mapa_grego_ausente.*jnf_assistente/,
        },
        {
          nome: "o aplicativo escreve numa tabela",
          conceder: "grant insert on acervo.mapa_fala to jnf_app",
          desfazer: "revoke insert on acervo.mapa_fala from jnf_app",
          cita: /mapa_fala.*jnf_app/,
        },
        {
          nome: "o aplicativo atualiza uma coluna só",
          conceder: "grant update (glosa_pt) on acervo.mapa_lema to jnf_app",
          desfazer: "revoke all (glosa_pt) on acervo.mapa_lema from jnf_app",
          cita: /mapa_lema.*jnf_app/,
        },
        {
          nome: "o aplicativo recebe TRUNCATE",
          conceder: "grant truncate on acervo.mapa_dicionario to jnf_app",
          desfazer: "revoke truncate on acervo.mapa_dicionario from jnf_app",
          cita: /mapa_dicionario.*jnf_app/,
        },
        {
          nome: "o aplicativo perde a leitura (a matriz exige select)",
          conceder: "revoke select on acervo.mapa_grego_ausente from jnf_app",
          desfazer: "grant select on acervo.mapa_grego_ausente to jnf_app",
          cita: /mapa_grego_ausente.*jnf_app/,
        },
        {
          nome: "o aplicativo recebe SELECT com opção de repasse (concederia leitura ao Assistente)",
          conceder: "grant select on acervo.mapa_lema to jnf_app with grant option",
          desfazer: "revoke grant option for select on acervo.mapa_lema from jnf_app",
          cita: /mapa_lema.*jnf_app/,
        },
        {
          nome: "o aplicativo recebe SELECT numa coluna com opção de repasse",
          conceder: "grant select (glosa_pt) on acervo.mapa_lema to jnf_app with grant option",
          desfazer: "revoke grant option for select (glosa_pt) on acervo.mapa_lema from jnf_app",
          cita: /mapa_lema.*jnf_app/,
        },
        {
          nome: "a carga recebe INSERT com opção de repasse",
          conceder: "grant insert on acervo.mapa_fala to jnf_carga with grant option",
          desfazer: "revoke grant option for insert on acervo.mapa_fala from jnf_carga",
          cita: /mapa_fala.*jnf_carga/,
        },
        {
          nome: "a carga recebe REFERENCES por coluna com opção de repasse",
          conceder:
            "grant references (versiculo_id) on acervo.mapa_fala to jnf_carga with grant option",
          desfazer: "revoke references (versiculo_id) on acervo.mapa_fala from jnf_carga",
          cita: /mapa_fala.*jnf_carga/,
        },
        {
          nome: "a carga recebe TRUNCATE (apagaria a tabela inteira)",
          conceder: "grant truncate on acervo.mapa_versiculo_lema to jnf_carga",
          desfazer: "revoke truncate on acervo.mapa_versiculo_lema from jnf_carga",
          cita: /mapa_versiculo_lema.*jnf_carga/,
        },
        {
          nome: "a carga recebe TRIGGER",
          conceder: "grant trigger on acervo.mapa_lema to jnf_carga",
          desfazer: "revoke trigger on acervo.mapa_lema from jnf_carga",
          cita: /mapa_lema.*jnf_carga/,
        },
        {
          nome: "a carga recebe MAINTAIN",
          conceder: "grant maintain on acervo.mapa_fala to jnf_carga",
          desfazer: "revoke maintain on acervo.mapa_fala from jnf_carga",
          cita: /mapa_fala.*jnf_carga/,
        },
        {
          nome: "a carga recebe REFERENCES numa coluna só",
          conceder: "grant references (id) on acervo.mapa_lema to jnf_carga",
          desfazer: "revoke references (id) on acervo.mapa_lema from jnf_carga",
          cita: /mapa_lema.*jnf_carga/,
        },
        {
          nome: "o aplicativo recebe REFERENCES numa coluna só",
          conceder: "grant references (estado) on acervo.mapa_fala to jnf_app",
          desfazer: "revoke references (estado) on acervo.mapa_fala from jnf_app",
          cita: /mapa_fala.*jnf_app/,
        },
        {
          nome: "a carga perde o delete (a matriz exige o DML inteiro)",
          conceder: "revoke delete on acervo.mapa_dicionario from jnf_carga",
          desfazer: "grant delete on acervo.mapa_dicionario to jnf_carga",
          cita: /mapa_dicionario.*jnf_carga/,
        },
      ];

    // Papel é global ao cluster: conceder (e desfazer) por conexão própria apareceria, por alguns milissegundos, para os bancos de
    // outros arquivos de teste que migram em paralelo (a autoverificação da 0039 recusa membro de papel). Por isso a concessão vive numa
    // transação que nunca confirma: o bloco a vê, mais ninguém.
    const MEMBROS: ReadonlyArray<{ nome: string; conceder: string; cita: RegExp }> = [
      {
        nome: "o Assistente pode assumir o papel da carga (SET ROLE), mesmo sem herdar privilégio",
        conceder: "grant jnf_carga to jnf_assistente with inherit false, set true",
        cita: /jnf_assistente.*jnf_carga/,
      },
      {
        nome: "o aplicativo assume um papel predefinido que lê todos os dados (pg_read_all_data)",
        conceder: "grant pg_read_all_data to jnf_app with inherit false, set true",
        cita: /jnf_app.*pg_read_all_data/,
      },
      {
        nome: "a carga é membro de um papel predefinido que escreve em todos os dados (pg_write_all_data)",
        conceder: "grant pg_write_all_data to jnf_carga with inherit false, set true",
        cita: /jnf_carga.*pg_write_all_data/,
      },
      {
        nome: "o aplicativo é membro do papel de migração",
        conceder: "grant jnf_migra to jnf_app with inherit false, set false",
        cita: /jnf_app.*jnf_migra/,
      },
    ];

    it.each(MEMBROS)(
      "falha alto (42501) quando $nome (concessão só dentro de uma transação desfeita)",
      async ({ conceder, cita }) => {
        await admin.query("begin");
        let erro: { code?: string; message?: string } | null = null;
        try {
          await admin.query(conceder);
          erro = await admin.query(blocoDeAutoverificacao()).then(
            () => null,
            (e: { code?: string; message?: string }) => e,
          );
        } finally {
          await admin.query("rollback");
        }
        expect(erro?.code).toBe("42501");
        expect(erro?.message ?? "").toMatch(cita);
        // Nada ficou: o bloco volta a passar.
        await expect(aplicar(blocoDeAutoverificacao())).resolves.toBeUndefined();
      },
    );

    it("controle positivo: sem nada fora da matriz, o bloco sozinho passa", async () => {
      await expect(aplicar(blocoDeAutoverificacao())).resolves.toBeUndefined();
    });

    it.each(CASOS)("falha alto (42501) quando $nome", async ({ conceder, desfazer, cita }) => {
      await administrador(conceder);
      try {
        const erro = await aplicar(blocoDeAutoverificacao()).then(
          () => null,
          (e: { code?: string; message?: string }) => e,
        );
        expect(erro?.code).toBe("42501");
        expect(erro?.message ?? "").toMatch(cita);
      } finally {
        await administrador(desfazer);
      }
      await expect(aplicar(blocoDeAutoverificacao())).resolves.toBeUndefined();
    });

    it("a carga dona da tabela reprova mesmo depois de revogar TRUNCATE, REFERENCES, TRIGGER e MAINTAIN (o dono os reconcede)", async () => {
      const restaurar =
        "alter table acervo.mapa_fala owner to jnf_migra; revoke all on acervo.mapa_fala from jnf_carga; grant select, insert, update, delete on acervo.mapa_fala to jnf_carga";
      await administrador(
        "alter table acervo.mapa_fala owner to jnf_carga; revoke truncate, references, trigger, maintain on acervo.mapa_fala from jnf_carga",
      );
      try {
        // Controle: sem a checagem de posse, os privilégios comuns da carga estariam dentro da matriz (é isto que o caso prova).
        const p = await admin.query(
          "select has_table_privilege('jnf_carga', 'acervo.mapa_fala', 'truncate,references,trigger,maintain') as tem",
        );
        expect(p.rows[0]?.tem).toBe(false);
        const erro = await aplicar(blocoDeAutoverificacao()).then(
          () => null,
          (e: { code?: string; message?: string }) => e,
        );
        expect(erro?.code).toBe("42501");
        expect(erro?.message ?? "").toMatch(/mapa_fala.*jnf_carga.*dono da tabela/);
      } finally {
        // Trocar a posse de volta não devolve as concessões antigas (a posse leva o ACL do dono junto): restaura a da matriz.
        await administrador(restaurar);
      }
      await expect(aplicar(blocoDeAutoverificacao())).resolves.toBeUndefined();
    });

    it.each(["jnf_app", "jnf_carga", "jnf_assistente"])(
      "reprova quando %s é dono do esquema acervo (drop schema cascade apagaria as tabelas)",
      async (papel) => {
        // Transação desfeita: a posse do esquema e o bloco ficam só aqui. Controle: o dono do esquema pode apagá-lo, e o bloco o recusa.
        await admin.query("begin");
        let erro: { code?: string; message?: string } | null = null;
        try {
          await admin.query(`alter schema acervo owner to ${papel}`);
          erro = await admin.query(blocoDeAutoverificacao()).then(
            () => null,
            (e: { code?: string; message?: string }) => e,
          );
        } finally {
          await admin.query("rollback");
        }
        expect(erro?.code).toBe("42501");
        expect(erro?.message ?? "").toMatch(
          new RegExp(`esquema acervo.*${papel}.*dono do esquema`),
        );
        // Nada ficou: o dono volta a ser quem era e o bloco passa.
        await expect(aplicar(blocoDeAutoverificacao())).resolves.toBeUndefined();
      },
    );

    // Concessão de posse ou de atributo de papel, dentro de uma transação que nunca confirma (papel e banco são globais ao cluster).
    const NA_TRANSACAO: ReadonlyArray<{ nome: string; conceder: () => string; cita: RegExp }> = [
      ...["jnf_app", "jnf_carga", "jnf_assistente"].map((papel) => ({
        nome: `${papel} é dono do banco (drop database apagaria as tabelas, conectado a outro banco)`,
        conceder: () => `alter database "${banco?.nome}" owner to ${papel}`,
        cita: new RegExp(`banco .*${papel}.*dono do banco`),
      })),
      ...[
        ["superuser", "superusuário"],
        ["createrole", "criar papel"],
        ["createdb", "criar banco"],
        ["bypassrls", "ignorar a política de linha"],
        ["replication", "replicação"],
      ].map(([atributo, quem]) => ({
        nome: `o Assistente ganha o atributo de papel de ${quem}`,
        conceder: () => `alter role jnf_assistente with ${atributo}`,
        cita: /papel jnf_assistente tem atributo de papel proibido/,
      })),
    ];

    it.each(NA_TRANSACAO)("reprova quando $nome", async ({ conceder, cita }) => {
      // A concessão mexe em papel, que é global ao cluster: com a trava de papéis, nenhum outro arquivo mexe no mesmo papel no meio.
      const erro = await comTravaDePapeis(banco?.url ?? "", async () => {
        await admin.query("begin");
        try {
          await admin.query(conceder());
          return await admin.query(blocoDeAutoverificacao()).then(
            () => null as { code?: string; message?: string } | null,
            (e: { code?: string; message?: string }) => e,
          );
        } finally {
          await admin.query("rollback");
        }
      });
      expect(erro?.code).toBe("42501");
      expect(erro?.message ?? "").toMatch(cita);
      // Controle positivo: nada ficou, e o bloco passa.
      await expect(aplicar(blocoDeAutoverificacao())).resolves.toBeUndefined();
    });

    it("a autoverificação é escopada às cinco tabelas: uma tabela mapa_* de outro plano com outro desenho não a reprova", async () => {
      await dono.query("create table acervo.mapa_de_outro_plano (id integer primary key)");
      try {
        await administrador("grant insert on acervo.mapa_de_outro_plano to jnf_app");
        await expect(aplicar(texto)).resolves.toBeUndefined();
      } finally {
        await dono.query("drop table if exists acervo.mapa_de_outro_plano");
      }
    });
  });
});
