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
import { type CasoDeSessao, criarSessaoDeTeste } from "../../support/sessao-admin-banco";

// Fase 03, plano 06 (D-06, D-04; MAPA-09; T-03-11 e T-03-12): a ÚNICA porta que muda o estado de revisão da Ligação inferida do Mapa,
// `acervo.mapa_revisar_ligacao` (migração 0043). Prova, por papel e por sessão, quem executa; por estado, o que cada ato grava; por
// versão, que um hash velho nunca vence; e por corrida, que duas revisões do mesmo hash têm exatamente um vencedor. Cada papel usa a
// PRÓPRIA conexão. Dado sintético. Só banco descartável local (a Ligação não existe no Neon dev até o orquestrador aplicar).

const emNeon = () => inject("alvoBanco") === "neon";
const MIGRACAO = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
  "..",
  "db",
  "migrations",
  "0043_acervo_mapa_revisao_do_admin.sql",
);
const ASSINATURA = "acervo.mapa_revisar_ligacao(uuid, uuid, text, text, jsonb)";
const MATEUS_14_13 = 40014013;
const MATEUS_14_21 = 40014021;
const MARCOS_6_32 = 41006032;
const MARCOS_6_44 = 41006044;
const LUCAS_9_10 = 42009010;
const LUCAS_9_17 = 42009017;
const ID_INEXISTENTE = "00000000-0000-4000-8000-0000000000bb";

type Linha = {
  tipo: string;
  b_tipo: string;
  b_id: string | null;
  b_inicio: number | null;
  b_fim: number | null;
  origem: string;
  exibir: boolean;
  chave_natural: string;
};

let proxima = 0;
/** Uma Ligação inferida de tema, nascida da carga: `nao_revisada`, oculta (o limiar a escondeu). */
function tema(sobre: Partial<Linha> = {}): Linha {
  proxima += 1;
  return {
    tipo: "tema",
    b_tipo: "tema",
    b_id: "tema-a",
    b_inicio: null,
    b_fim: null,
    origem: "inferida",
    exibir: false,
    chave_natural: `revisao-${proxima}`,
    ...sobre,
  };
}
/** Uma Ligação inferida de paralela (ponta B é Passagem). */
function paralela(sobre: Partial<Linha> = {}): Linha {
  return tema({
    tipo: "paralela",
    b_tipo: "passagem",
    b_id: null,
    b_inicio: MARCOS_6_32,
    b_fim: MARCOS_6_44,
    exibir: true,
    ...sobre,
  });
}

const SQL_INSERIR = `insert into acervo.mapa_ligacao
  (tipo, a_inicio, a_fim, b_tipo, b_id, b_inicio, b_fim, origem, conjunto_ou_metodo, versao_do_dado, estado_revisao, exibir, chave_natural)
  values ($1, ${MATEUS_14_13}, ${MATEUS_14_21}, $2, $3, $4, $5, $6, 'metodo-de-teste', 'v0', 'nao_revisada', $7, $8)
  returning id, conteudo_hash`;

type Resultado = {
  estado_revisao: string;
  revisado_em: string;
  valor_anterior: unknown;
  conteudo_hash: string;
};

describe.skipIf(emNeon())("função de revisão da Ligação do Mapa (migração 0043)", () => {
  let banco: BancoDeExecucao | undefined;
  let env: Record<string, string>;
  let admin: pg.Client;
  let dono: pg.Client;
  let carga: pg.Client;
  let assistente: pg.Client;
  let app: pg.Client;
  let appA: pg.Client;
  let appB: pg.Client;
  let texto: string;
  const sessoes = {} as Record<CasoDeSessao, string>;
  let sessaoA: string;
  let sessaoB: string;

  const conectar = async (papel: "migra" | "carga" | "assistente" | "app") => {
    const c = new pg.Client({ connectionString: urlDoPapel(papel, { agrupada: false }, env) });
    await c.connect();
    return c;
  };

  /** Semeia pela carga (a única que escreve a tabela); devolve o id e o hash que o Admin veria. */
  async function semear(l: Linha): Promise<{ id: string; hash: string }> {
    const r = await carga.query<{ id: string; conteudo_hash: string }>(SQL_INSERIR, [
      l.tipo,
      l.b_tipo,
      l.b_id,
      l.b_inicio,
      l.b_fim,
      l.origem,
      l.exibir,
      l.chave_natural,
    ]);
    const linha = r.rows[0] as { id: string; conteudo_hash: string };
    return { id: linha.id, hash: linha.conteudo_hash };
  }

  async function ler(id: string) {
    const r = await admin.query(
      `select tipo, origem, conjunto_ou_metodo, b_tipo, b_id, b_inicio, b_fim, estado_revisao, exibir,
              revisado_em, valor_anterior, conteudo_hash, versao_do_dado, chave_natural
         from acervo.mapa_ligacao where id = $1`,
      [id],
    );
    return r.rows[0] as Record<string, unknown>;
  }

  /** A chamada exata do aplicativo, em autocommit (uma transação por chamada). */
  async function revisar(
    c: pg.Client,
    sessao: string | null,
    id: string,
    acao: string | null,
    hash: string | null,
    alvo: unknown = null,
  ): Promise<Resultado> {
    const r = await c.query<{ r: Resultado }>(
      "select acervo.mapa_revisar_ligacao($1::uuid, $2::uuid, $3, $4, $5::jsonb) as r",
      [sessao, id, acao, hash, alvo === null ? null : JSON.stringify(alvo)],
    );
    return (r.rows[0] as { r: Resultado }).r;
  }

  const codigoDe = (erro: unknown) => (erro as { code?: string }).code;
  const falha = async (fn: () => Promise<unknown>) => fn().then(() => undefined, codigoDe);
  const falhaCom = async (fn: () => Promise<unknown>) =>
    fn().then(
      () => undefined,
      (e: unknown) => ({ code: codigoDe(e), hint: (e as { hint?: string }).hint }),
    );

  /** O Estudante (jnf_app sem sessão de Admin) enxerga esta Ligação? */
  async function estudanteVe(id: string): Promise<boolean> {
    const r = await app.query("select 1 from acervo.mapa_ligacao where id = $1", [id]);
    return r.rowCount === 1;
  }

  async function esperarBloqueio(pid: number): Promise<void> {
    for (let i = 0; i < 200; i++) {
      const r = await admin.query("select wait_event_type from pg_stat_activity where pid = $1", [
        pid,
      ]);
      if (r.rows[0]?.wait_event_type === "Lock") return;
      await new Promise((resolver) => setTimeout(resolver, 50));
    }
    throw new Error("a segunda transação não ficou esperando o lock");
  }

  beforeAll(async () => {
    const preparado = await criarBancoPreparado();
    banco = preparado.banco;
    env = preparado.env;
    admin = new pg.Client({ connectionString: banco.url });
    await admin.connect();
    dono = await conectar("migra");
    carga = await conectar("carga");
    assistente = await conectar("assistente");
    app = await conectar("app");
    appA = await conectar("app");
    appB = await conectar("app");
    texto = readFileSync(MIGRACAO, "utf8");
    for (const caso of [
      "admin-com-segundo-fator",
      "admin-sem-segundo-fator",
      "estudante",
      "geracao-antiga",
      "sessao-vencida",
    ] as const) {
      sessoes[caso] = (await criarSessaoDeTeste(admin, caso)).sessaoId;
    }
    sessaoA = (await criarSessaoDeTeste(admin, "admin-com-segundo-fator")).sessaoId;
    sessaoB = (await criarSessaoDeTeste(admin, "admin-com-segundo-fator")).sessaoId;
    // A migração 0046 exige que as duas pontas da Passagem corrigida existam em `acervo.versiculo`: o banco de teste nasce sem texto,
    // então os versículos que os casos usam como alvo e como origem entram aqui (o controle negativo é 40999001, que nunca entra).
    for (const [livro, nome, abreviacao] of [
      [40, "Mateus", "Mt"],
      [41, "Marcos", "Mc"],
      [42, "Lucas", "Lc"],
      [43, "João", "Jo"],
    ] as const) {
      await admin.query(
        "insert into acervo.livro (numero, nome, abreviacao, capitulos) values ($1, $2, $3, 50) on conflict do nothing",
        [livro, nome, abreviacao],
      );
    }
    for (const id of [
      40001001, 40014013, 40014021, 41006032, 41006044, 42009010, 42009017, 43021025,
    ]) {
      await admin.query(
        "insert into acervo.versiculo (id, livro, capitulo, numero) values ($1, $2, $3, $4) on conflict do nothing",
        [id, Math.floor(id / 1_000_000), Math.floor(id / 1_000) % 1_000, id % 1_000],
      );
    }
    for (const id of ["tema-a", "tema-b", "tema-c"]) {
      await carga.query("insert into acervo.mapa_tema (id, nome_pt, ordem) values ($1, $2, 1)", [
        id,
        `Tema ${id}`,
      ]);
    }
  }, 180_000);

  afterAll(async () => {
    for (const c of [dono, carga, assistente, app, appA, appB, admin])
      await c?.end().catch(() => {});
    if (banco) await removerBancoDeExecucao(banco.nome);
  });

  const sessaoDoAdmin = () => sessoes["admin-com-segundo-fator"];

  describe("quem executa (T-03-11)", () => {
    it("controle positivo: o Admin com segundo fator revisa", async () => {
      const l = await semear(tema());
      const r = await revisar(app, sessaoDoAdmin(), l.id, "confirmar", l.hash);
      expect(r.estado_revisao).toBe("confirmada");
    });

    it.each([
      ["sem sessão (nulo)", null],
      ["sessão que não existe", ID_INEXISTENTE],
    ] as const)("%s: 42501 e a linha não muda", async (_nome, sessao) => {
      const l = await semear(tema());
      expect(await falha(() => revisar(app, sessao, l.id, "confirmar", l.hash))).toBe("42501");
      expect((await ler(l.id)).estado_revisao).toBe("nao_revisada");
    });

    it.each([
      ["admin-sem-segundo-fator"],
      ["estudante"],
      ["geracao-antiga"],
      ["sessao-vencida"],
    ] as const)("a sessão %s não revisa (42501) e a linha não muda", async (caso) => {
      const l = await semear(tema());
      for (const acao of ["confirmar", "remover"]) {
        expect(await falha(() => revisar(app, sessoes[caso], l.id, acao, l.hash))).toBe("42501");
      }
      expect(
        await falha(() =>
          revisar(app, sessoes[caso], l.id, "corrigir", l.hash, { b_id: "tema-b" }),
        ),
      ).toBe("42501");
      const depois = await ler(l.id);
      expect(depois.estado_revisao).toBe("nao_revisada");
      expect(depois.conteudo_hash).toBe(l.hash);
    });

    it("a sessão sem direito não aprende nada: sobre linha inexistente também é 42501, nunca 22023", async () => {
      expect(
        await falha(() =>
          revisar(app, sessoes.estudante, ID_INEXISTENTE, "confirmar", "x".repeat(64)),
        ),
      ).toBe("42501");
    });

    it("a carga e o Assistente não executam a função (42501), mesmo com sessão de Admin válida", async () => {
      const l = await semear(tema());
      for (const c of [carga, assistente]) {
        expect(await falha(() => revisar(c, sessaoDoAdmin(), l.id, "confirmar", l.hash))).toBe(
          "42501",
        );
      }
      expect((await ler(l.id)).estado_revisao).toBe("nao_revisada");
    });

    it("o aplicativo continua sem escrever a tabela direto, com sessão de Admin (a porta é a função)", async () => {
      const l = await semear(tema());
      await app.query("begin");
      try {
        await app.query("select set_config('app.sessao_admin', $1, true)", [sessaoDoAdmin()]);
        expect(
          await falha(() =>
            app.query("update acervo.mapa_ligacao set estado_revisao = 'removida' where id = $1", [
              l.id,
            ]),
          ),
        ).toBe("42501");
      } finally {
        await app.query("rollback").catch(() => {});
      }
    });
  });

  describe("confirmar", () => {
    it("grava `confirmada`, `revisado_em`, `exibir = true` e um hash novo; origem e conjunto intactos", async () => {
      const l = await semear(tema({ exibir: false }));
      const antes = await ler(l.id);
      expect(await estudanteVe(l.id)).toBe(false);
      const r = await revisar(app, sessaoDoAdmin(), l.id, "confirmar", l.hash);
      const depois = await ler(l.id);
      expect(depois.estado_revisao).toBe("confirmada");
      expect(depois.exibir).toBe(true);
      expect(depois.revisado_em).toBeInstanceOf(Date);
      expect(depois.conteudo_hash).not.toBe(l.hash);
      expect(depois.conteudo_hash).toMatch(/^[0-9a-f]{64}$/);
      expect(depois.origem).toBe(antes.origem);
      expect(depois.conjunto_ou_metodo).toBe(antes.conjunto_ou_metodo);
      expect(depois.chave_natural).toBe(antes.chave_natural);
      expect(depois.b_id).toBe("tema-a");
      expect(depois.valor_anterior).toBeNull();
      // O que a função devolve é o que ficou na tabela.
      expect(r.estado_revisao).toBe("confirmada");
      expect(r.conteudo_hash).toBe(depois.conteudo_hash);
      expect(r.valor_anterior).toBeNull();
      expect(new Date(r.revisado_em).getTime()).toBe((depois.revisado_em as Date).getTime());
      // Um Tema escondido pelo limiar chega ao Estudante depois do ato do Admin.
      expect(await estudanteVe(l.id)).toBe(true);
    });

    it("repetir com o hash antigo é 40001 com a dica `ligacao_mudou`; com o hash novo a linha pode ser revista", async () => {
      const l = await semear(tema());
      const r = await revisar(app, sessaoDoAdmin(), l.id, "confirmar", l.hash);
      expect(
        await falhaCom(() => revisar(app, sessaoDoAdmin(), l.id, "confirmar", l.hash)),
      ).toEqual({
        code: "40001",
        hint: "ligacao_mudou",
      });
      const de_novo = await revisar(app, sessaoDoAdmin(), l.id, "confirmar", r.conteudo_hash);
      expect(de_novo.estado_revisao).toBe("confirmada");
    });

    it("hash nulo, vazio ou de outra linha: 40001, e a linha não muda", async () => {
      const l = await semear(tema());
      const outra = await semear(tema({ b_id: "tema-b" }));
      for (const hash of [null, "", "0".repeat(64), outra.hash]) {
        expect(await falha(() => revisar(app, sessaoDoAdmin(), l.id, "confirmar", hash))).toBe(
          "40001",
        );
      }
      expect((await ler(l.id)).estado_revisao).toBe("nao_revisada");
    });

    it("a carga que muda a linha depois da leitura do Admin faz o ato velho falhar (40001)", async () => {
      const l = await semear(tema({ exibir: false }));
      await carga.query("update acervo.mapa_ligacao set exibir = true where id = $1", [l.id]);
      expect(await falha(() => revisar(app, sessaoDoAdmin(), l.id, "confirmar", l.hash))).toBe(
        "40001",
      );
      expect((await ler(l.id)).estado_revisao).toBe("nao_revisada");
    });

    it("`votos` e a versão do dado não entram no hash: a carga mudá-los não invalida a leitura do Admin", async () => {
      const l = await semear(tema());
      await carga.query(
        "update acervo.mapa_ligacao set votos = 9, versao_do_dado = 'v1' where id = $1",
        [l.id],
      );
      const r = await revisar(app, sessaoDoAdmin(), l.id, "confirmar", l.hash);
      expect(r.estado_revisao).toBe("confirmada");
    });
  });

  describe("corrigir", () => {
    it("Tema: estado `corrigida`, `valor_anterior` guarda o `b_id` antigo, `exibir = true`, chave natural intacta", async () => {
      const l = await semear(tema({ b_id: "tema-a", exibir: false }));
      const antes = await ler(l.id);
      const r = await revisar(app, sessaoDoAdmin(), l.id, "corrigir", l.hash, { b_id: "tema-b" });
      const depois = await ler(l.id);
      expect(depois.estado_revisao).toBe("corrigida");
      expect(depois.b_id).toBe("tema-b");
      expect(depois.valor_anterior).toEqual({ b_id: "tema-a" });
      expect(depois.exibir).toBe(true);
      expect(depois.revisado_em).toBeInstanceOf(Date);
      expect(depois.chave_natural).toBe(antes.chave_natural);
      expect(depois.origem).toBe("inferida");
      expect(depois.conjunto_ou_metodo).toBe(antes.conjunto_ou_metodo);
      expect(depois.conteudo_hash).not.toBe(l.hash);
      expect(r.valor_anterior).toEqual({ b_id: "tema-a" });
      expect(r.conteudo_hash).toBe(depois.conteudo_hash);
      expect(await estudanteVe(l.id)).toBe(true);
    });

    it("corrigir de novo guarda a primeira inferência, não a correção anterior", async () => {
      const l = await semear(tema({ b_id: "tema-a" }));
      const r1 = await revisar(app, sessaoDoAdmin(), l.id, "corrigir", l.hash, { b_id: "tema-b" });
      const r2 = await revisar(app, sessaoDoAdmin(), l.id, "corrigir", r1.conteudo_hash, {
        b_id: "tema-c",
      });
      expect(r2.valor_anterior).toEqual({ b_id: "tema-a" });
      expect((await ler(l.id)).b_id).toBe("tema-c");
    });

    it("Tema inexistente, alvo igual ao atual, forma errada ou chave a mais: 22023, e a linha não muda", async () => {
      const l = await semear(tema({ b_id: "tema-a" }));
      const maus: unknown[] = [
        { b_id: "tema-que-nao-existe" },
        { b_id: "tema-a" },
        { b_id: "" },
        { b_id: 7 },
        { b_id: null },
        { b_id: "tema-b", b_inicio: MARCOS_6_32 },
        { b_inicio: MARCOS_6_32, b_fim: MARCOS_6_44 },
        {},
        [],
        "tema-b",
        7,
      ];
      for (const alvo of maus) {
        expect(
          await falha(() => revisar(app, sessaoDoAdmin(), l.id, "corrigir", l.hash, alvo)),
          JSON.stringify(alvo),
        ).toBe("22023");
      }
      // Sem alvo nenhum.
      expect(await falha(() => revisar(app, sessaoDoAdmin(), l.id, "corrigir", l.hash, null))).toBe(
        "22023",
      );
      const depois = await ler(l.id);
      expect(depois.estado_revisao).toBe("nao_revisada");
      expect(depois.conteudo_hash).toBe(l.hash);
    });

    it("paralela: troca a ponta B, guarda a anterior, e o intervalo precisa estar nos quatro evangelhos", async () => {
      const l = await semear(paralela());
      const r = await revisar(app, sessaoDoAdmin(), l.id, "corrigir", l.hash, {
        b_inicio: LUCAS_9_10,
        b_fim: LUCAS_9_17,
      });
      const depois = await ler(l.id);
      expect(depois.estado_revisao).toBe("corrigida");
      expect(depois.b_inicio).toBe(LUCAS_9_10);
      expect(depois.b_fim).toBe(LUCAS_9_17);
      expect(depois.b_tipo).toBe("passagem");
      expect(depois.valor_anterior).toEqual({ b_inicio: MARCOS_6_32, b_fim: MARCOS_6_44 });
      expect(r.valor_anterior).toEqual({ b_inicio: MARCOS_6_32, b_fim: MARCOS_6_44 });
      expect(depois.exibir).toBe(true);
    });

    it("paralela com alvo fora dos quatro evangelhos, invertido, mal formado ou igual ao atual: 22023", async () => {
      const l = await semear(paralela());
      const maus: unknown[] = [
        { b_inicio: 39004001, b_fim: 39004011 }, // Malaquias
        { b_inicio: 44001001, b_fim: 44001010 }, // Atos
        { b_inicio: 40001001, b_fim: 44001010 }, // acima do fim de João
        { b_inicio: 39028001, b_fim: 40001010 }, // começa antes de Mateus
        { b_inicio: LUCAS_9_17, b_fim: LUCAS_9_10 }, // invertido
        { b_inicio: 40001001, b_fim: 41001001 }, // cruza de um evangelho para outro
        { b_inicio: 40000001, b_fim: 40001001 }, // capítulo zero
        { b_inicio: 40001000, b_fim: 40001001 }, // versículo zero
        { b_inicio: String(LUCAS_9_10), b_fim: String(LUCAS_9_17) }, // texto
        { b_inicio: 42009010.5, b_fim: LUCAS_9_17 }, // fracionário
        { b_inicio: -42009010, b_fim: LUCAS_9_17 }, // negativo
        { b_inicio: LUCAS_9_10 },
        { b_fim: LUCAS_9_17 },
        { b_inicio: null, b_fim: null },
        { b_inicio: LUCAS_9_10, b_fim: LUCAS_9_17, b_id: "tema-a" },
        { b_id: "tema-a" },
        { b_inicio: MARCOS_6_32, b_fim: MARCOS_6_44 }, // igual ao atual
        // Forma válida de 8 dígitos, dentro dos quatro evangelhos, mas sem versículo no Acervo (migração 0046):
        { b_inicio: 40999001, b_fim: 40999001 }, // Mateus 999:1
        { b_inicio: LUCAS_9_10, b_fim: 42009999 }, // o fim não existe
        { b_inicio: 42009999, b_fim: 42010001 }, // o começo não existe
      ];
      for (const alvo of maus) {
        expect(
          await falha(() => revisar(app, sessaoDoAdmin(), l.id, "corrigir", l.hash, alvo)),
          JSON.stringify(alvo),
        ).toBe("22023");
      }
      const depois = await ler(l.id);
      expect(depois.estado_revisao).toBe("nao_revisada");
      expect(depois.conteudo_hash).toBe(l.hash);
    });

    it("nos limites: 40001001 a 40001001 e 43021025 a 43021025 passam", async () => {
      const a = await semear(paralela({ chave_natural: "limite-baixo" }));
      const ra = await revisar(app, sessaoDoAdmin(), a.id, "corrigir", a.hash, {
        b_inicio: 40001001,
        b_fim: 40001001,
      });
      expect(ra.estado_revisao).toBe("corrigida");
      const b = await semear(paralela({ chave_natural: "limite-alto" }));
      const rb = await revisar(app, sessaoDoAdmin(), b.id, "corrigir", b.hash, {
        b_inicio: 43021025,
        b_fim: 43021025,
      });
      expect(rb.estado_revisao).toBe("corrigida");
    });

    it("ponta que é Pessoa ou Lugar não se corrige por esta porta: 22023", async () => {
      const l = await semear(
        tema({ tipo: "pessoa", b_tipo: "pessoa", b_id: "pessoa-de-teste", exibir: true }),
      );
      expect(
        await falha(() =>
          revisar(app, sessaoDoAdmin(), l.id, "corrigir", l.hash, { b_id: "tema-a" }),
        ),
      ).toBe("22023");
      // Confirmar e remover continuam valendo para a inferida de qualquer tipo.
      const r = await revisar(app, sessaoDoAdmin(), l.id, "remover", l.hash);
      expect(r.estado_revisao).toBe("removida");
    });
  });

  describe("remover", () => {
    it("grava `removida` e `exibir = false`; o Estudante deixa de ver; o Admin ainda lê; nada é apagado", async () => {
      const l = await semear(tema({ exibir: true }));
      expect(await estudanteVe(l.id)).toBe(true);
      const r = await revisar(app, sessaoDoAdmin(), l.id, "remover", l.hash);
      const depois = await ler(l.id);
      expect(depois.estado_revisao).toBe("removida");
      expect(depois.exibir).toBe(false);
      expect(depois.revisado_em).toBeInstanceOf(Date);
      expect(depois.origem).toBe("inferida");
      expect(r.estado_revisao).toBe("removida");
      expect(await estudanteVe(l.id)).toBe(false);
      const comoAdmin = await app.query("begin").then(async () => {
        try {
          await app.query("select set_config('app.sessao_admin', $1, true)", [sessaoDoAdmin()]);
          return await app.query("select estado_revisao from acervo.mapa_ligacao where id = $1", [
            l.id,
          ]);
        } finally {
          await app.query("rollback");
        }
      });
      expect(comoAdmin.rows).toEqual([{ estado_revisao: "removida" }]);
    });

    it("qualquer ato depois, com o hash antigo OU com o novo, é 40001 (removida é terminal)", async () => {
      const l = await semear(tema());
      const r = await revisar(app, sessaoDoAdmin(), l.id, "remover", l.hash);
      for (const acao of ["confirmar", "remover"]) {
        for (const hash of [l.hash, r.conteudo_hash]) {
          expect(await falhaCom(() => revisar(app, sessaoDoAdmin(), l.id, acao, hash))).toEqual({
            code: "40001",
            hint: "ligacao_mudou",
          });
        }
      }
      for (const hash of [l.hash, r.conteudo_hash]) {
        expect(
          await falha(() =>
            revisar(app, sessaoDoAdmin(), l.id, "corrigir", hash, { b_id: "tema-b" }),
          ),
        ).toBe("40001");
      }
      expect((await ler(l.id)).estado_revisao).toBe("removida");
    });
  });

  describe("o que não é revisável", () => {
    it("Ligação extraída: 22023, e a linha não muda", async () => {
      const l = await semear(paralela({ origem: "extraida" }));
      for (const acao of ["confirmar", "remover"]) {
        expect(await falha(() => revisar(app, sessaoDoAdmin(), l.id, acao, l.hash))).toBe("22023");
      }
      expect(
        await falha(() =>
          revisar(app, sessaoDoAdmin(), l.id, "corrigir", l.hash, {
            b_inicio: LUCAS_9_10,
            b_fim: LUCAS_9_17,
          }),
        ),
      ).toBe("22023");
      const depois = await ler(l.id);
      expect(depois.estado_revisao).toBe("nao_revisada");
      expect(depois.conteudo_hash).toBe(l.hash);
    });

    it("Ligação que não existe: 22023", async () => {
      expect(
        await falha(() =>
          revisar(app, sessaoDoAdmin(), ID_INEXISTENTE, "confirmar", "0".repeat(64)),
        ),
      ).toBe("22023");
    });

    it("ação desconhecida, vazia, nula ou com outra caixa: 22023", async () => {
      const l = await semear(tema());
      for (const acao of ["apagar", "", "CONFIRMAR", "Confirmar", " confirmar", null]) {
        expect(
          await falha(() => revisar(app, sessaoDoAdmin(), l.id, acao, l.hash)),
          String(acao),
        ).toBe("22023");
      }
      expect((await ler(l.id)).estado_revisao).toBe("nao_revisada");
    });

    it("`confirmar` e `remover` não aceitam alvo (não ignoram em silêncio): 22023", async () => {
      const l = await semear(tema());
      for (const acao of ["confirmar", "remover"]) {
        expect(
          await falha(() => revisar(app, sessaoDoAdmin(), l.id, acao, l.hash, { b_id: "tema-b" })),
        ).toBe("22023");
      }
      expect((await ler(l.id)).estado_revisao).toBe("nao_revisada");
    });
  });

  describe("nível de isolamento (0A000)", () => {
    it.each([["repeatable read"], ["serializable"]])(
      "em %s a função recusa, com sessão válida",
      async (nivel) => {
        const l = await semear(tema());
        await app.query(`begin isolation level ${nivel}`);
        try {
          expect(await falha(() => revisar(app, sessaoDoAdmin(), l.id, "confirmar", l.hash))).toBe(
            "0A000",
          );
        } finally {
          await app.query("rollback").catch(() => {});
        }
        expect((await ler(l.id)).estado_revisao).toBe("nao_revisada");
      },
    );

    it("a sessão sem direito leva 42501 antes do 0A000 (a recusa por papel vem primeiro)", async () => {
      const l = await semear(tema());
      await app.query("begin isolation level repeatable read");
      try {
        expect(await falha(() => revisar(app, sessoes.estudante, l.id, "confirmar", l.hash))).toBe(
          "42501",
        );
      } finally {
        await app.query("rollback").catch(() => {});
      }
    });
  });

  describe("sem identidade e sem apagar (D-04, D-06)", () => {
    it("nenhuma coluna de `mapa_ligacao` guarda identidade do Admin (a lista de colunas é a conhecida)", async () => {
      const r = await admin.query<{ column_name: string }>(
        `select column_name from information_schema.columns
          where table_schema = 'acervo' and table_name = 'mapa_ligacao' order by column_name`,
      );
      expect(r.rows.map((l) => l.column_name)).toEqual(
        [
          "a_fim",
          "a_inicio",
          "b_fim",
          "b_id",
          "b_inicio",
          "b_tipo",
          "chave_natural",
          "conjunto_ou_metodo",
          "conteudo_hash",
          "criado_em",
          "estado_revisao",
          "evento_id",
          "exibir",
          "id",
          "origem",
          "revisado_em",
          "tipo",
          "valor_anterior",
          "versao_do_dado",
          "votos",
        ].sort(),
      );
      // E nenhuma delas é referência a conta, nome ou sessão.
      for (const l of r.rows) {
        expect(l.column_name, l.column_name).not.toMatch(
          /(^|_)(por|usuario|user|admin|revisor|autor|email|nome|sessao|session)(_|$)/,
        );
      }
    });

    it("a função não escreve em `admin.registro_verificacao` (nenhum nome de pessoa em lugar algum)", async () => {
      const antes = await admin.query("select count(*)::int as n from admin.registro_verificacao");
      const l = await semear(tema());
      await revisar(app, sessaoDoAdmin(), l.id, "confirmar", l.hash);
      const depois = await admin.query("select count(*)::int as n from admin.registro_verificacao");
      expect(depois.rows[0]?.n).toBe(antes.rows[0]?.n);
    });

    it("o corpo da função não guarda o id do usuário nem da sessão", () => {
      const corpo = texto.replace(/^--.*$/gm, "");
      expect(corpo).not.toMatch(/\bv_admin\s+uuid[\s\S]*insert\s+into/i);
      expect(corpo).not.toMatch(/insert\s+into\s+admin\./i);
      expect(corpo).not.toMatch(/\bdelete\s+from\s+acervo\.mapa_ligacao/i);
    });

    it("transação revertida depois do ato não deixa rastro", async () => {
      const l = await semear(tema());
      await app.query("begin");
      await revisar(app, sessaoDoAdmin(), l.id, "remover", l.hash);
      await app.query("rollback");
      const depois = await ler(l.id);
      expect(depois.estado_revisao).toBe("nao_revisada");
      expect(depois.conteudo_hash).toBe(l.hash);
    });
  });

  describe("corrida (T-03-12)", () => {
    /**
     * Determinística: A (aberta, segurando a trava) revisa; B chama com o MESMO hash e fica esperando no lock; A confirma; B termina.
     * O pid de B vem ANTES: com a consulta pendurada no lock a conexão não responde a mais nada.
     */
    async function corridaTravada(
      a: ["confirmar" | "remover"],
      b: ["confirmar" | "remover"],
    ): Promise<{ id: string; ra: Resultado | string; rb: Resultado | string }> {
      const l = await semear(tema());
      await appA.query("begin");
      await appB.query("begin");
      const pidB = (await appB.query<{ pid: number }>("select pg_backend_pid() as pid")).rows[0]
        ?.pid as number;
      try {
        const ra = await revisar(appA, sessaoA, l.id, a[0], l.hash);
        const pB = revisar(appB, sessaoB, l.id, b[0], l.hash).then(
          (r) => r as Resultado | string,
          (e: unknown) => codigoDe(e) as string,
        );
        await esperarBloqueio(pidB);
        await appA.query("commit");
        const rb = await pB;
        await appB.query("commit").catch(() => {});
        return { id: l.id, ra, rb };
      } catch (erro) {
        await appA.query("rollback").catch(() => {});
        await appB.query("rollback").catch(() => {});
        throw erro;
      }
    }

    it("20 repetições com a espera provada no lock: exatamente uma vitória em cada, a outra recebe 40001", async () => {
      for (let i = 0; i < 20; i++) {
        const acoes: Array<["confirmar" | "remover", "confirmar" | "remover"]> = [
          ["confirmar", "confirmar"],
          ["confirmar", "remover"],
          ["remover", "confirmar"],
          ["remover", "remover"],
        ];
        const [a, b] = acoes[i % acoes.length] as [
          "confirmar" | "remover",
          "confirmar" | "remover",
        ];
        const { id, ra, rb } = await corridaTravada([a], [b]);
        expect(typeof ra, `rodada ${i}`).toBe("object");
        expect(rb, `rodada ${i}`).toBe("40001");
        // O estado final é o do vencedor (A), nunca o do perdedor.
        expect((await ler(id)).estado_revisao, `rodada ${i}`).toBe(
          a === "confirmar" ? "confirmada" : "removida",
        );
      }
    }, 120_000);

    it("20 repetições em paralelo, sem ordem combinada: exatamente uma vitória em cada", async () => {
      for (let i = 0; i < 20; i++) {
        const l = await semear(tema());
        const [x, y] = await Promise.allSettled([
          revisar(appA, sessaoA, l.id, "confirmar", l.hash),
          revisar(appB, sessaoB, l.id, i % 2 === 0 ? "confirmar" : "remover", l.hash),
        ]);
        const vitorias = [x, y].filter((r) => r.status === "fulfilled").length;
        expect(vitorias, `rodada ${i}`).toBe(1);
        const perdedor = [x, y].find((r) => r.status === "rejected") as PromiseRejectedResult;
        expect(codigoDe(perdedor.reason), `rodada ${i}`).toBe("40001");
      }
    }, 120_000);

    it("a carga que escreve a linha enquanto o Admin decide faz o ato esperar e depois falhar (40001)", async () => {
      const l = await semear(tema({ exibir: false }));
      await carga.query("begin");
      try {
        await carga.query("update acervo.mapa_ligacao set exibir = true where id = $1", [l.id]);
        const pid = (await appA.query<{ pid: number }>("select pg_backend_pid() as pid")).rows[0]
          ?.pid as number;
        const pendente = revisar(appA, sessaoA, l.id, "confirmar", l.hash).then(
          () => "passou",
          (e: unknown) => codigoDe(e),
        );
        await esperarBloqueio(pid);
        await carga.query("commit");
        expect(await pendente).toBe("40001");
      } finally {
        await carga.query("rollback").catch(() => {});
      }
      expect((await ler(l.id)).estado_revisao).toBe("nao_revisada");
    });

    it("duas revisões do mesmo hash sobre linha JÁ confirmada: confirmar de novo não escreve, e a remoção vence uma vez só", async () => {
      // Achado ALTA da rodada 1 do Codex: o hash não cobre `revisado_em`; se a segunda confirmação escrevesse, só a data avançaria e uma remoção
      // com o MESMO hash também venceria. A confirmação sobre o que já está confirmado é idempotente (nenhuma escrita).
      const l = await semear(tema());
      const inicial = await revisar(appA, sessaoA, l.id, "confirmar", l.hash);
      const h = inicial.conteudo_hash;
      const antes = await ler(l.id);
      const pidB = (await appB.query<{ pid: number }>("select pg_backend_pid() as pid")).rows[0]
        ?.pid as number;
      await appA.query("begin");
      let pendente: Promise<unknown> | undefined;
      try {
        const repetida = await revisar(appA, sessaoA, l.id, "confirmar", h);
        expect(repetida.estado_revisao).toBe("confirmada");
        expect(repetida.conteudo_hash).toBe(h);
        pendente = falha(() => revisar(appB, sessaoB, l.id, "remover", h));
        // A não escreveu: B não espera lock de linha de ESCRITA... mas a trava `for update` de A ainda segura a linha até o commit.
        await esperarBloqueio(pidB);
        await appA.query("commit");
        // Ordem serial válida: a confirmação sem efeito, depois a remoção. Nenhuma das duas escreveu contra versão velha.
        expect(await pendente).toBeUndefined();
      } finally {
        await appA.query("rollback").catch(() => {});
        await pendente;
      }
      const depois = await ler(l.id);
      expect(depois.estado_revisao).toBe("removida");
      // A confirmação repetida NÃO avançou `revisado_em` por conta própria: a data de `confirmada` ficou até a remoção a trocar.
      expect((antes.revisado_em as Date).getTime()).toBeLessThanOrEqual(
        (depois.revisado_em as Date).getTime(),
      );
    });

    it("confirmar o que já está confirmado e à mostra não escreve: `revisado_em` e hash ficam", async () => {
      const l = await semear(tema());
      const r1 = await revisar(app, sessaoDoAdmin(), l.id, "confirmar", l.hash);
      const antes = await ler(l.id);
      const r2 = await revisar(app, sessaoDoAdmin(), l.id, "confirmar", r1.conteudo_hash);
      const depois = await ler(l.id);
      expect(r2.estado_revisao).toBe("confirmada");
      expect(r2.conteudo_hash).toBe(r1.conteudo_hash);
      expect((depois.revisado_em as Date).getTime()).toBe((antes.revisado_em as Date).getTime());
      expect(depois.conteudo_hash).toBe(antes.conteudo_hash);
      // Confirmada mas ESCONDIDA (a carga pôs `exibir = false`): aí confirmar escreve, porque `exibir` entra no hash.
      await carga.query("update acervo.mapa_ligacao set exibir = false where id = $1", [l.id]);
      const escondida = (await ler(l.id)).conteudo_hash as string;
      const r3 = await revisar(app, sessaoDoAdmin(), l.id, "confirmar", escondida);
      expect((await ler(l.id)).exibir).toBe(true);
      expect(r3.conteudo_hash).not.toBe(escondida);
    });

    it("a versão é o CONTEÚDO (decisão D-06): voltar ao mesmo conteúdo devolve o mesmo hash, e o ato velho vale porque o que o Admin viu é o que está lá", async () => {
      // Rodada 2 do Codex apontou isto como ALTA; contestado por escrito (03-06-briefing-r3): o hash amarra a decisão AO QUE O ADMIN VIU. Se o
      // conteúdo voltou a ser exatamente esse, a decisão sobre ele continua tomada sobre o que ele viu. Fica registrado como contrato, não esquecimento.
      const l = await semear(tema({ b_id: "tema-a" }));
      const r1 = await revisar(app, sessaoDoAdmin(), l.id, "corrigir", l.hash, { b_id: "tema-b" });
      const h = r1.conteudo_hash;
      const r2 = await revisar(app, sessaoDoAdmin(), l.id, "corrigir", h, { b_id: "tema-a" });
      expect(r2.conteudo_hash).not.toBe(h);
      // Entre o ato antigo e a volta ao conteúdo visto, o hash velho é recusado (controle positivo da recusa).
      expect(await falha(() => revisar(app, sessaoDoAdmin(), l.id, "remover", h))).toBe("40001");
      const r3 = await revisar(app, sessaoDoAdmin(), l.id, "corrigir", r2.conteudo_hash, {
        b_id: "tema-b",
      });
      expect(r3.conteudo_hash).toBe(h);
      expect((await revisar(app, sessaoDoAdmin(), l.id, "remover", h)).estado_revisao).toBe(
        "removida",
      );
    });

    it("corrigir para um Tema enquanto a carga atualiza esse Tema e depois a Ligação não trava em ciclo", async () => {
      // Ordem de trava: Tema antes da Ligação, a mesma da carga. A função segura o Tema (FOR SHARE) e espera a Ligação; a carga, que já
      // tinha o Tema, espera... nada: o FOR SHARE vem ANTES do FOR UPDATE da Ligação, então não há ciclo (sem 40P01).
      const l = await semear(tema({ b_id: "tema-a" }));
      await carga.query("begin");
      try {
        await carga.query("update acervo.mapa_tema set ordem = ordem + 1 where id = 'tema-b'");
        const pid = (await appA.query<{ pid: number }>("select pg_backend_pid() as pid")).rows[0]
          ?.pid as number;
        const pendente = revisar(appA, sessaoA, l.id, "corrigir", l.hash, { b_id: "tema-b" }).then(
          () => "passou",
          (e: unknown) => codigoDe(e),
        );
        await esperarBloqueio(pid);
        // A carga agora toca a Ligação (a ordem dela: Tema, depois Ligação). Se a função segurasse a Ligação, isto daria ciclo.
        await carga.query("update acervo.mapa_ligacao set votos = 3 where id = $1", [l.id]);
        await carga.query("commit");
        expect(await pendente).toBe("passou");
      } finally {
        await carga.query("rollback").catch(() => {});
      }
      expect((await ler(l.id)).b_id).toBe("tema-b");
    });
  });

  describe("a função no catálogo e a autoverificação da 0043", () => {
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
    const blocoDeAutoverificacao = () => texto.slice(texto.lastIndexOf("do $$"));
    const fotoDaFuncao = async () =>
      (
        await admin.query(
          `select p.proacl::text as acl, p.prosecdef, p.proconfig::text as config, pg_get_userbyid(p.proowner) as dono,
                  p.provolatile, p.proisstrict
             from pg_proc p where p.oid = $1::regprocedure`,
          [ASSINATURA],
        )
      ).rows[0];

    it("existe, é `security definer` de jnf_migra, tem `search_path` fixo e nenhum repasse", async () => {
      const f = await fotoDaFuncao();
      expect(f.prosecdef).toBe(true);
      expect(f.dono).toBe("jnf_migra");
      expect(f.config).toBe("{search_path=pg_catalog}");
      const privilegios = await admin.query<{ papel: string; pode: boolean }>(
        `select p as papel, has_function_privilege(p, $1::regprocedure, 'execute') as pode
           from unnest(array['jnf_app', 'jnf_carga', 'jnf_assistente']) as p`,
        [ASSINATURA],
      );
      expect(Object.fromEntries(privilegios.rows.map((l) => [l.papel, l.pode]))).toEqual({
        jnf_app: true,
        jnf_carga: false,
        jnf_assistente: false,
      });
      const publico = await admin.query(
        `select exists (select 1 from pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
                         where p.oid = $1::regprocedure and a.grantee = 0 and a.privilege_type = 'EXECUTE') as pode`,
        [ASSINATURA],
      );
      expect(publico.rows[0]?.pode).toBe(false);
    });

    it("sem `delete` na migração nem criação de esquema", () => {
      const corpo = texto.replace(/^--.*$/gm, "");
      expect(corpo).not.toMatch(/create\s+schema/i);
      expect(corpo).not.toMatch(/\bdelete\b/i);
    });

    it("aplicada duas vezes não muda a função nem os privilégios", async () => {
      const antes = await fotoDaFuncao();
      await aplicar(texto);
      await aplicar(texto);
      expect(await fotoDaFuncao()).toEqual(antes);
    });

    it("controle positivo: o bloco de autoverificação passa sozinho no estado correto", async () => {
      await expect(aplicar(blocoDeAutoverificacao())).resolves.toBeUndefined();
    });

    const mutacoes: Array<[string, string, string]> = [
      [
        "a carga executa",
        `grant execute on function ${ASSINATURA} to jnf_carga`,
        `revoke execute on function ${ASSINATURA} from jnf_carga`,
      ],
      [
        "o Assistente executa",
        `grant execute on function ${ASSINATURA} to jnf_assistente`,
        `revoke execute on function ${ASSINATURA} from jnf_assistente`,
      ],
      [
        "o público executa",
        `grant execute on function ${ASSINATURA} to public`,
        `revoke execute on function ${ASSINATURA} from public`,
      ],
      [
        "o aplicativo repassa a execução",
        `grant execute on function ${ASSINATURA} to jnf_app with grant option`,
        `revoke grant option for execute on function ${ASSINATURA} from jnf_app`,
      ],
      [
        "o aplicativo perde a execução",
        `revoke execute on function ${ASSINATURA} from jnf_app`,
        `grant execute on function ${ASSINATURA} to jnf_app`,
      ],
      [
        "a função deixa de ser `security definer`",
        `alter function ${ASSINATURA} security invoker`,
        `alter function ${ASSINATURA} security definer`,
      ],
      [
        "o `search_path` deixa de ser fixo",
        `alter function ${ASSINATURA} set search_path = public, pg_catalog`,
        `alter function ${ASSINATURA} set search_path = pg_catalog`,
      ],
    ];
    it.each(mutacoes)(
      "a autoverificação reprova quando %s (42501), sem mostrar valor",
      async (_nome, quebrar, desfazer) => {
        await dono.query(quebrar);
        try {
          const erro = await aplicar(blocoDeAutoverificacao()).then(
            () => undefined,
            (e: unknown) => e as { code?: string; message: string },
          );
          expect(erro?.code).toBe("42501");
          expect(erro?.message).toMatch(/^privilegio fora da matriz: /);
        } finally {
          await dono.query(desfazer);
        }
        await expect(aplicar(blocoDeAutoverificacao())).resolves.toBeUndefined();
      },
    );

    it.each([
      ["a carga é membro de jnf_app, só por SET ROLE", "jnf_carga", "with inherit false, set true"],
      ["o Assistente é membro de jnf_app", "jnf_assistente", "with inherit true, set true"],
    ])("a autoverificação reprova quando %s (42501)", async (_nome, papel, opcoes) => {
      // Achado MÉDIA da rodada 1 do Codex: `has_function_privilege` não vê o que só `SET ROLE` alcança.
      // Papel é global ao cluster (03-68): a concessão confirmada, por alguns milissegundos, faz a autoverificação da 0039 reprovar a
      // preparação do banco de outro arquivo que roda em paralelo ("papel jnf_carga e membro do papel jnf_app", medido). Por isso a
      // concessão vive numa transação que nunca confirma: o bloco a vê na mesma conexão, mais ninguém.
      await admin.query("begin");
      let erro: { code?: string; message: string } | undefined;
      try {
        await admin.query(`grant jnf_app to ${papel} ${opcoes}`);
        erro = await admin.query(blocoDeAutoverificacao()).then(
          () => undefined,
          (e: unknown) => e as { code?: string; message: string },
        );
      } finally {
        await admin.query("rollback");
      }
      expect(erro?.code).toBe("42501");
      expect(erro?.message).toMatch(
        /^privilegio fora da matriz: papel jnf_\w+ e membro do papel jnf_app$/,
      );
      await expect(aplicar(blocoDeAutoverificacao())).resolves.toBeUndefined();
    });

    it("a autoverificação reprova se a função está ausente (nada foi verificado)", async () => {
      const bloco = blocoDeAutoverificacao().replace(
        /mapa_revisar_ligacao\(uuid, uuid, text, text, jsonb\)/g,
        "mapa_revisar_ligacao_que_nao_existe(uuid)",
      );
      const erro = await aplicar(bloco).then(
        () => undefined,
        (e: unknown) => e as { code?: string },
      );
      expect(erro).toBeDefined();
    });
  });
});
