import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { interpretarFichaYaml } from "@/modules/acervo/schemas";
import { carregarRascunhos } from "../../../scripts/acervo/carregar-rascunhos";
import { urlDoPapel } from "../../../src/db/url";
import {
  type BancoDeExecucao,
  criarBancoPreparado,
  removerBancoDeExecucao,
} from "../../support/banco-local";
import { semearTexto } from "../../support/preparar-banco";
import { type CasoDeSessao, criarSessaoDeTeste } from "../../support/sessao-admin-banco";

// Fase 03, plano 05 (D-16, T-03-10): a ligação Fonte-Passagem é uma VISÃO `security_invoker` sobre as Citações, nunca uma cópia. Herda a
// visibilidade e o estado delas: só a Citação aprovada por Admin ou publicada como revisada por IA aparece, e a visão diz qual das duas.
// Cada controle negativo tem o positivo ao lado (o instrumento consegue reprovar). Dado sintético; banco descartável SÓ deste arquivo.

const emNeon = () => inject("alvoBanco") === "neon";
const RAIZ = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const MIGRACAO = path.join(RAIZ, "db", "migrations", "0042_acervo_mapa_ligacao.sql");
const PASTA_FICHAS = path.join(RAIZ, "tests", "fixtures", "acervo", "rascunhos", "fichas");
const MATEUS_14_13 = 40014013;
const MATEUS_14_21 = 40014021;

const sha = (t: string) => createHash("sha256").update(t).digest("hex");

describe.skipIf(emNeon())("visão acervo.mapa_ligacao_fonte (migração 0042)", () => {
  let banco: BancoDeExecucao | undefined;
  let env: Record<string, string>;
  let admin: pg.Client;
  let dono: pg.Client;
  let carga: pg.Client;
  let assistente: pg.Client;
  let texto: string;
  let estudoId: string;
  const sessoes = {} as Record<CasoDeSessao, string>;
  let n = 0;
  const proximo = () => ++n;

  const conectar = async (papel: "migra" | "carga" | "assistente") => {
    const c = new pg.Client({ connectionString: urlDoPapel(papel, { agrupada: false }, env) });
    await c.connect();
    return c;
  };

  /** O que o aplicativo lê da visão (para as Afirmações dadas), com a sessão pedida ou sem nenhuma. */
  async function lerVisao(afirmacoes: string[], sessao: string | null = null) {
    const c = new pg.Client({ connectionString: urlDoPapel("app", { agrupada: false }, env) });
    await c.connect();
    try {
      await c.query("begin");
      if (sessao !== null)
        await c.query("select set_config('app.sessao_admin', $1, true)", [sessao]);
      const r = await c.query<{
        afirmacao_id: string;
        fonte_slug: string;
        fonte_titulo: string;
        secao_id: string | null;
        passagem_inicio: number;
        passagem_fim: number;
        situacao: string;
      }>(
        `select afirmacao_id, fonte_slug, fonte_titulo, secao_id, passagem_inicio, passagem_fim, situacao
           from acervo.mapa_ligacao_fonte where afirmacao_id = any($1::text[]) order by afirmacao_id`,
        [afirmacoes],
      );
      await c.query("commit");
      return r.rows;
    } finally {
      await c.end().catch(() => {});
    }
  }

  type Cenario = { afirmacao: string; paragrafo: string; fonteSlug: string; fonteId: string };

  /** Uma Fonte integral com um parágrafo e uma Afirmação do Estudo (que cobre Mt 14:13-21), sem Citação. */
  async function cenario(
    opcoes: { publicada?: boolean; comEstudo?: boolean } = {},
  ): Promise<Cenario> {
    const k = proximo();
    const fonteSlug = `fonte-citada-${k}`;
    const f = await admin.query<{ id: string }>(
      `insert into acervo.fonte (nivel, titulo, slug, tipo_texto, idioma, licenca, origem_url, publicada)
       values ('primaria', $1, $2, 'integral', 'en', 'dominio-publico', 'https://exemplo.invalid/o', $3) returning id`,
      [`Obra Fictícia ${k}`, fonteSlug, opcoes.publicada ?? true],
    );
    const fonteId = (f.rows[0] as { id: string }).id;
    await admin.query(
      "insert into acervo.fonte_secao (id, fonte_id, ordem, titulo, slug) values ($1, $2, 1, 'Seção de teste', 'secao')",
      [`${fonteSlug}/secao`, fonteId],
    );
    const paragrafo = `${fonteSlug}/1.1`;
    await admin.query(
      `insert into acervo.fonte_paragrafo (id, secao_id, ordem, texto, ref, idioma)
       values ($1, $2, 1, 'An invented sentence for a made-up source.', '1.1', 'en')`,
      [paragrafo, `${fonteSlug}/secao`],
    );
    const afirmacao = `afirmacao-fonte-${k}`;
    await admin.query(
      "insert into acervo.afirmacao (id, estudo_id, texto, texto_hash, ordem) values ($1, $2, $3, $4, 1)",
      [
        afirmacao,
        opcoes.comEstudo === false ? null : estudoId,
        `Frase de teste ${k}`,
        sha(`texto-${k}`),
      ],
    );
    return { afirmacao, paragrafo, fonteSlug, fonteId };
  }

  const citarParagrafo = (a: string, paragrafo: string) =>
    carga.query(
      "insert into acervo.citacao (afirmacao_id, fonte_paragrafo_id, trecho, idioma, ordem) values ($1, $2, 'An invented sentence', 'en', 1)",
      [a, paragrafo],
    );
  const hashDoTexto = async (a: string) =>
    (
      (await admin.query("select texto_hash from acervo.afirmacao where id = $1", [a])).rows[0] as {
        texto_hash: string;
      }
    ).texto_hash;
  const hashDasCitacoes = async (a: string) =>
    (
      (await admin.query("select acervo.hash_citacoes($1) as h", [a])).rows[0] as {
        h: string;
      }
    ).h;

  /** Aprovação humana: pela função do banco, como o aplicativo, com a sessão de Admin com segundo fator. */
  async function aprovar(a: string) {
    const c = new pg.Client({ connectionString: urlDoPapel("app", { agrupada: false }, env) });
    await c.connect();
    try {
      await c.query("select acervo.aprovar_afirmacao($1::uuid, $2, $3, 'consenso', $4)", [
        sessoes["admin-com-segundo-fator"],
        a,
        await hashDoTexto(a),
        await hashDasCitacoes(a),
      ]);
    } finally {
      await c.end().catch(() => {});
    }
  }

  /** Marca do Grau revisado por IA, pela função do banco chamada pela carga. */
  async function marcarGrau(a: string) {
    const r = await carga.query<{ r: string }>(
      "select acervo.publicar_grau_revisado_por_ia($1, $2, 'consenso', $3, 1) as r",
      [a, await hashDoTexto(a), await hashDasCitacoes(a)],
    );
    return (r.rows[0] as { r: string }).r;
  }

  beforeAll(async () => {
    const preparado = await criarBancoPreparado();
    banco = preparado.banco;
    env = preparado.env;
    Object.assign(process.env, preparado.env);
    admin = new pg.Client({ connectionString: banco.url });
    await admin.connect();
    dono = await conectar("migra");
    carga = await conectar("carga");
    assistente = await conectar("assistente");
    texto = readFileSync(MIGRACAO, "utf8");
    await semearTexto({ livros: [40] }, env);
    for (const caso of ["admin-com-segundo-fator", "estudante"] as const) {
      sessoes[caso] = (await criarSessaoDeTeste(admin, caso)).sessaoId;
    }
    await admin.query(
      "insert into conteudo.trilha (id, nome, ordem, descricao) values ('trilha-de-teste-visao', 'Trilha de teste', 97, 'x')",
    );
    estudoId = (
      await admin.query<{ id: string }>(
        `insert into conteudo.estudo (slug, trilha_id, ordem, titulo, recorte, corpo_md, conteudo_hash)
         values ('estudo-de-teste-visao', 'trilha-de-teste-visao', 1, 'Estudo de teste', 'devocional', 'x', $1) returning id`,
        [sha("estudo-de-teste-visao")],
      )
    ).rows[0]?.id as string;
    await admin.query(
      `insert into conteudo.estudo_passagem (estudo_id, ordem, versiculo_inicio, versiculo_fim, referencia_texto)
       values ($1, 1, $2, $3, 'Mt 14:13-21')`,
      [estudoId, MATEUS_14_13, MATEUS_14_21],
    );
  }, 240_000);

  afterAll(async () => {
    for (const c of [dono, carga, assistente, admin]) await c?.end().catch(() => {});
    if (banco) await removerBancoDeExecucao(banco.nome);
  });

  describe("o que a visão mostra", () => {
    it("Citação aprovada por Admin aparece ao Estudante, com Fonte, seção, Passagem e situação `aprovada`", async () => {
      const c = await cenario();
      await citarParagrafo(c.afirmacao, c.paragrafo);
      // Controle negativo ao lado: com a Citação ainda sem aprovação, a visão não a mostra.
      expect(await lerVisao([c.afirmacao])).toEqual([]);
      await aprovar(c.afirmacao);
      expect(await lerVisao([c.afirmacao])).toEqual([
        {
          afirmacao_id: c.afirmacao,
          fonte_slug: c.fonteSlug,
          fonte_titulo: expect.stringMatching(/^Obra Fictícia/),
          secao_id: `${c.fonteSlug}/secao`,
          passagem_inicio: MATEUS_14_13,
          passagem_fim: MATEUS_14_21,
          situacao: "aprovada",
        },
      ]);
    });

    it("Citação só revisada por IA aparece com a situação `revisada_por_ia`, e a aprovação humana vence depois", async () => {
      const c = await cenario();
      await citarParagrafo(c.afirmacao, c.paragrafo);
      expect(await marcarGrau(c.afirmacao)).toBe("marcada");
      const lida = await lerVisao([c.afirmacao]);
      expect(lida).toHaveLength(1);
      expect(lida[0]?.situacao).toBe("revisada_por_ia");
      await aprovar(c.afirmacao);
      expect((await lerVisao([c.afirmacao]))[0]?.situacao).toBe("aprovada");
    });

    it("Citação só em rascunho (sem aprovação nem marca) NÃO aparece, nem ao Admin com segundo fator", async () => {
      const c = await cenario();
      await citarParagrafo(c.afirmacao, c.paragrafo);
      // Controle: a Citação existe, e o Admin com segundo fator a enxerga na tabela (a política dele a libera).
      const doAdmin = new pg.Client({
        connectionString: urlDoPapel("app", { agrupada: false }, env),
      });
      await doAdmin.connect();
      try {
        await doAdmin.query("begin");
        await doAdmin.query("select set_config('app.sessao_admin', $1, true)", [
          sessoes["admin-com-segundo-fator"],
        ]);
        const bruta = await doAdmin.query(
          "select count(*)::int as n from acervo.citacao where afirmacao_id = $1",
          [c.afirmacao],
        );
        expect(bruta.rows[0]?.n).toBe(1);
        const visao = await doAdmin.query(
          "select count(*)::int as n from acervo.mapa_ligacao_fonte where afirmacao_id = $1",
          [c.afirmacao],
        );
        expect(visao.rows[0]?.n).toBe(0);
        await doAdmin.query("commit");
      } finally {
        await doAdmin.end().catch(() => {});
      }
      expect(await lerVisao([c.afirmacao], sessoes["admin-com-segundo-fator"])).toEqual([]);
    });

    it("Fonte não publicada NÃO aparece; ao publicar, aparece (a visão herda o estado da Fonte)", async () => {
      const c = await cenario();
      await citarParagrafo(c.afirmacao, c.paragrafo);
      await aprovar(c.afirmacao);
      expect(await lerVisao([c.afirmacao])).toHaveLength(1);
      // Despublica a Fonte (o painel faz isso sem passar pelo YAML): a aprovação deixa de valer e a visão a esconde.
      await admin.query("update acervo.fonte set publicada = false where id = $1", [c.fonteId]);
      expect(await lerVisao([c.afirmacao])).toEqual([]);
      expect(await lerVisao([c.afirmacao], sessoes["admin-com-segundo-fator"])).toEqual([]);
      await admin.query("update acervo.fonte set publicada = true where id = $1", [c.fonteId]);
      expect(await lerVisao([c.afirmacao])).toHaveLength(1);
    });

    it("Afirmação sem Estudo (sem Passagem) não gera ligação, mesmo aprovada", async () => {
      const c = await cenario({ comEstudo: false });
      await citarParagrafo(c.afirmacao, c.paragrafo);
      await aprovar(c.afirmacao);
      expect(await lerVisao([c.afirmacao])).toEqual([]);
    });

    it("Citação que muda depois da aprovação deixa de aparecer sozinha (a visão nunca fica velha)", async () => {
      const c = await cenario();
      await citarParagrafo(c.afirmacao, c.paragrafo);
      await aprovar(c.afirmacao);
      expect(await lerVisao([c.afirmacao])).toHaveLength(1);
      // Uma segunda Citação muda o conjunto: o hash da aprovação não é mais o do conjunto atual.
      await admin.query(
        `insert into acervo.fonte_paragrafo (id, secao_id, ordem, texto, ref, idioma)
         values ($1, $2, 2, 'Another invented sentence.', '1.2', 'en')`,
        [`${c.fonteSlug}/1.2`, `${c.fonteSlug}/secao`],
      );
      await carga.query(
        "insert into acervo.citacao (afirmacao_id, fonte_paragrafo_id, trecho, idioma, ordem) values ($1, $2, null, 'en', 2)",
        [c.afirmacao, `${c.fonteSlug}/1.2`],
      );
      expect(await lerVisao([c.afirmacao])).toEqual([]);
    });

    it("ficha: com a ficha só publicada por IA a Citação do item aparece como `revisada_por_ia`, sem seção", async () => {
      const k = proximo();
      const slug = `ficha-visao-${k}`;
      const yaml = readFileSync(path.join(PASTA_FICHAS, "obra-de-teste.yaml"), "utf8").replace(
        /^slug: .*$/m,
        `slug: ${slug}`,
      );
      await carregarRascunhos([interpretarFichaYaml(yaml, `${slug}.yaml`)], { cliente: carga });
      const fonteId = (
        (await admin.query("select id from acervo.fonte where slug = $1", [slug])).rows[0] as {
          id: string;
        }
      ).id;
      const item = (
        (
          await admin.query(
            `select id from acervo.ficha_item where ficha_id = $1 and (pagina_inicio is not null or pagina_texto is not null)
              order by tipo, ordem limit 1`,
            [fonteId],
          )
        ).rows[0] as { id: string }
      ).id;
      const afirmacao = `afirmacao-ficha-${k}`;
      await admin.query(
        "insert into acervo.afirmacao (id, estudo_id, texto, texto_hash, ordem) values ($1, $2, $3, $4, 1)",
        [afirmacao, estudoId, `Frase de ficha ${k}`, sha(`ficha-${k}`)],
      );
      await carga.query(
        "insert into acervo.citacao (afirmacao_id, ficha_item_id, trecho, idioma, ordem) values ($1, $2, null, 'pt', 1)",
        [afirmacao, item],
      );
      // Controle negativo: ficha em rascunho, sem verificação nem marca, a Citação não aparece (nem dá para marcar o Grau).
      expect(await lerVisao([afirmacao])).toEqual([]);
      const hashFicha = (
        (await admin.query("select conteudo_hash from acervo.ficha where fonte_id = $1", [fonteId]))
          .rows[0] as { conteudo_hash: string }
      ).conteudo_hash;
      await carga.query("select acervo.publicar_ficha_revisada_por_ia($1::uuid, $2, 1)", [
        fonteId,
        hashFicha,
      ]);
      expect(await marcarGrau(afirmacao)).toBe("marcada");
      const lida = await lerVisao([afirmacao]);
      expect(lida).toHaveLength(1);
      expect(lida[0]).toMatchObject({
        fonte_slug: slug,
        secao_id: null,
        passagem_inicio: MATEUS_14_13,
        passagem_fim: MATEUS_14_21,
        situacao: "revisada_por_ia",
      });
    });
  });

  describe("quem pode ler a visão (T-03-10)", () => {
    it("o Assistente não lê a visão (42501), nem a carga", async () => {
      for (const c of [assistente, carga]) {
        const erro = await c.query("select count(*) from acervo.mapa_ligacao_fonte").then(
          () => null,
          (e: { code?: string }) => e,
        );
        expect(erro?.code).toBe("42501");
      }
    });

    it("o aplicativo só lê: insert, update e delete na visão são negados (42501)", async () => {
      const c = new pg.Client({ connectionString: urlDoPapel("app", { agrupada: false }, env) });
      await c.connect();
      try {
        for (const sql of [
          "update acervo.mapa_ligacao_fonte set situacao = 'aprovada'",
          "delete from acervo.mapa_ligacao_fonte",
        ]) {
          const erro = await c.query(sql).then(
            () => null,
            (e: { code?: string }) => e,
          );
          // Visão com junção não é atualizável (55000): o que importa é que a escrita falha e que o privilégio não existe.
          expect(["42501", "55000"], sql).toContain(erro?.code);
        }
        const p = await c.query(
          "select has_table_privilege('jnf_app', 'acervo.mapa_ligacao_fonte', 'insert,update,delete,truncate') as tem",
        );
        expect(p.rows[0]?.tem).toBe(false);
      } finally {
        await c.end().catch(() => {});
      }
    });

    it("é `security_invoker`, e uma visão lida pelo dono do banco devolveria mais (controle positivo do método)", async () => {
      const r = await admin.query<{ reloptions: string[] | null }>(
        "select reloptions from pg_class where oid = 'acervo.mapa_ligacao_fonte'::regclass",
      );
      expect(r.rows[0]?.reloptions).toContain("security_invoker=true");
      // O dono enxerga Citações sem aprovação na tabela; a visão, mesmo lida por ele, só devolve as que valem pelas funções.
      const bruto = await dono.query("select count(*)::int as n from acervo.citacao");
      const visao = await dono.query("select count(*)::int as n from acervo.mapa_ligacao_fonte");
      expect(bruto.rows[0]?.n).toBeGreaterThan(visao.rows[0]?.n);
    });
  });

  describe("a autoverificação cobre a visão", () => {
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
    const bloco = () => texto.slice(texto.lastIndexOf("do $$"));

    const CASOS: ReadonlyArray<{ nome: string; conceder: string; desfazer: string; cita: RegExp }> =
      [
        {
          nome: "o Assistente lê a visão",
          conceder: "grant select on acervo.mapa_ligacao_fonte to jnf_assistente",
          desfazer: "revoke all on acervo.mapa_ligacao_fonte from jnf_assistente",
          cita: /mapa_ligacao_fonte.*jnf_assistente/,
        },
        {
          nome: "o público (PUBLIC) lê a visão",
          conceder: "grant select on acervo.mapa_ligacao_fonte to public",
          desfazer: "revoke all on acervo.mapa_ligacao_fonte from public",
          cita: /mapa_ligacao_fonte.*jnf_assistente/,
        },
        {
          nome: "a carga lê a visão",
          conceder: "grant select on acervo.mapa_ligacao_fonte to jnf_carga",
          desfazer: "revoke all on acervo.mapa_ligacao_fonte from jnf_carga",
          cita: /mapa_ligacao_fonte.*jnf_carga/,
        },
        {
          nome: "o aplicativo escreve na visão",
          conceder: "grant update on acervo.mapa_ligacao_fonte to jnf_app",
          desfazer: "revoke update on acervo.mapa_ligacao_fonte from jnf_app",
          cita: /mapa_ligacao_fonte.*jnf_app/,
        },
        {
          nome: "o aplicativo perde o SELECT da visão",
          conceder: "revoke select on acervo.mapa_ligacao_fonte from jnf_app",
          desfazer: "grant select on acervo.mapa_ligacao_fonte to jnf_app",
          cita: /mapa_ligacao_fonte.*jnf_app/,
        },
        {
          nome: "a visão deixa de ser security_invoker (leria como o dono)",
          conceder: "alter view acervo.mapa_ligacao_fonte set (security_invoker = false)",
          desfazer: "alter view acervo.mapa_ligacao_fonte set (security_invoker = true)",
          cita: /mapa_ligacao_fonte.*security_invoker/,
        },
        {
          nome: "a visão passa a ser da carga",
          conceder: "alter view acervo.mapa_ligacao_fonte owner to jnf_carga",
          desfazer: "alter view acervo.mapa_ligacao_fonte owner to jnf_migra",
          cita: /mapa_ligacao_fonte.*jnf_carga.*dono/,
        },
        {
          nome: "o Assistente pode executar a função do hash",
          conceder:
            "grant execute on function acervo.mapa_ligacao_hash(text, integer, integer, text, text, integer, integer, text, text, text, boolean) to jnf_assistente",
          desfazer:
            "revoke execute on function acervo.mapa_ligacao_hash(text, integer, integer, text, text, integer, integer, text, text, text, boolean) from jnf_assistente",
          cita: /funcao mapa_ligacao_hash/,
        },
        {
          nome: "a carga pode repassar a execução da função do hash (WITH GRANT OPTION)",
          conceder:
            "grant execute on function acervo.mapa_ligacao_hash(text, integer, integer, text, text, integer, integer, text, text, text, boolean) to jnf_carga with grant option",
          desfazer:
            "revoke grant option for execute on function acervo.mapa_ligacao_hash(text, integer, integer, text, text, integer, integer, text, text, text, boolean) from jnf_carga",
          cita: /funcao mapa_ligacao_hash.*jnf_carga.*grant option/,
        },
        {
          nome: "a carga perde a execução da função do hash",
          conceder:
            "revoke execute on function acervo.mapa_ligacao_hash(text, integer, integer, text, text, integer, integer, text, text, text, boolean) from jnf_carga",
          desfazer:
            "grant execute on function acervo.mapa_ligacao_hash(text, integer, integer, text, text, integer, integer, text, text, text, boolean) to jnf_carga",
          cita: /funcao mapa_ligacao_hash/,
        },
      ];

    it("controle positivo: o bloco sozinho passa", async () => {
      await expect(aplicar(bloco())).resolves.toBeUndefined();
    });

    it.each(CASOS)("falha alto (42501) quando $nome", async ({ conceder, desfazer, cita }) => {
      await administrador(conceder);
      try {
        const erro = await aplicar(bloco()).then(
          () => null,
          (e: { code?: string; message?: string }) => e,
        );
        expect(erro?.code).toBe("42501");
        expect(erro?.message ?? "").toMatch(cita);
      } finally {
        await administrador(desfazer);
      }
      await expect(aplicar(bloco())).resolves.toBeUndefined();
    });

    it("sem a visão ou sem a tabela, a verificação não passa em silêncio", async () => {
      await dono.query("begin");
      try {
        await dono.query("drop view acervo.mapa_ligacao_fonte");
        const erro = await dono.query(bloco()).then(
          () => null,
          (e: { code?: string; message?: string }) => e,
        );
        expect(erro?.code).toBe("42501");
        expect(erro?.message ?? "").toMatch(/ausente/);
      } finally {
        await dono.query("rollback");
      }
    });
  });
});
