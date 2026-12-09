import { randomUUID } from "node:crypto";
import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, inject, it, vi } from "vitest";
import { fabricarComAdmin } from "@/db/com-admin";
import {
  contarCadastrosPorFiltroComSessao,
  type Filtro,
  LIMITE_DA_LISTA,
  lerFilaDeCadastros,
} from "@/modules/identidade/cadastro-aberto/moderacao-leitura";
import { urlDoPapel } from "../../../src/db/url";
import {
  type BancoDeExecucao,
  criarBancoPreparado,
  removerBancoDeExecucao,
} from "../../support/banco-local";
import { type CasoDeSessao, criarSessaoDeTeste } from "../../support/sessao-admin-banco";

// 06-47.1 (achado P2 da revisão cross-vendor do diff inteiro): `lerFilaDeCadastros` cortava em 200 sem paginar, então com mais de 200 aprovados ou
// recusados o mais antigo ficava fora da tela embora a contagem o incluísse. Aqui: cursor estável (`moderado_em`, `id`) no molde da fila de
// Retornos, e a soma das páginas bate com a contagem do filtro. Banco descartável SÓ deste arquivo; convites `aberto` semeados como DONO.

vi.mock("server-only", () => ({}));
vi.mock("@/modules/identidade/sessao", () => ({ exigirAdmin: vi.fn() }));

const emNeon = () => inject("alvoBanco") === "neon";

describe.skipIf(emNeon())("Moderação do cadastro aberto: paginação da lista (06-47.1)", () => {
  let banco: BancoDeExecucao | undefined;
  let dono: pg.Client;
  let pool: pg.Pool;
  let comAdmin: ReturnType<typeof fabricarComAdmin>;
  let sessoes: Record<CasoDeSessao, { sessaoId: string; usuarioId: string }>;
  let admin = "";

  /** `n` convites `aberto` decididos, `moderado_em` descendo de 1 em 1 minuto (o `n`-ésimo é o mais antigo). Devolve os ids na ordem de `g`. */
  async function semearDecididas(n: number, moderacao: "aprovada" | "recusada"): Promise<string[]> {
    const r = await dono.query<{ id: string }>(
      `insert into admin.convite (email_norm, estado, origem, moderacao, moderado_em, motivo_moderacao)
       select 'pag-' || g || '-' || gen_random_uuid() || '@exemplo.invalid',
              case when $1 = 'recusada' then 'revogado' else 'aceito' end, 'aberto', $1,
              now() - make_interval(mins => g), 'Lote de teste.'
         from generate_series(1, $2::int) g
       returning id`,
      [moderacao, n],
    );
    return r.rows.map((l) => l.id);
  }

  /** Percorre todas as páginas pelo cursor e devolve os ids na ordem em que a tela os mostraria. */
  async function alcancar(filtro: Filtro, sessao = admin, porPagina?: number): Promise<string[]> {
    const vistos: string[] = [];
    let cursor: string | null = null;
    for (let guarda = 0; guarda < 20; guarda++) {
      const r = await lerFilaDeCadastros(sessao, filtro, {
        porta: comAdmin,
        cursor,
        ...(porPagina ? { porPagina } : {}),
      });
      vistos.push(...r.itens.map((i) => i.id));
      cursor = r.proximoCursor;
      if (cursor === null) break;
    }
    return vistos;
  }

  beforeAll(async () => {
    const preparado = await criarBancoPreparado();
    banco = preparado.banco;
    dono = new pg.Client({ connectionString: banco.url });
    await dono.connect();
    pool = new pg.Pool({
      connectionString: urlDoPapel("app", { agrupada: false }, preparado.env),
      max: 4,
    });
    pool.on("error", () => {});
    comAdmin = fabricarComAdmin(
      () => drizzle(pool),
      async () => undefined,
    );
    const casos: CasoDeSessao[] = ["admin-com-segundo-fator", "admin-sem-segundo-fator"];
    const lidas = await Promise.all(casos.map((c) => criarSessaoDeTeste(dono, c)));
    sessoes = Object.fromEntries(casos.map((c, i) => [c, lidas[i]])) as typeof sessoes;
    admin = sessoes["admin-com-segundo-fator"].sessaoId;
  }, 120_000);

  afterAll(async () => {
    await pool?.end().catch(() => {});
    await dono?.end().catch(() => {});
    if (banco) await removerBancoDeExecucao(banco.nome);
  });

  describe("201 aprovadas e 201 recusadas: o mais antigo é alcançável e a soma das páginas bate com a contagem", () => {
    it.each(["aprovadas", "recusadas"] as const)("%s", async (filtro) => {
      const moderacao = filtro === "aprovadas" ? "aprovada" : "recusada";
      const ids = await semearDecididas(LIMITE_DA_LISTA + 1, moderacao);
      const contagem = await contarCadastrosPorFiltroComSessao(admin, { porta: comAdmin });
      expect(contagem[filtro]).toBe(LIMITE_DA_LISTA + 1);

      const alcancados = await alcancar(filtro);
      // A contagem do filtro é o que se alcança por páginas, sem repetir e sem perder (o mais antigo é o `g` = 201).
      expect(alcancados).toHaveLength(contagem[filtro]);
      expect(new Set(alcancados).size).toBe(alcancados.length);
      expect(alcancados).toEqual(ids); // da decisão mais recente (g = 1) para a mais antiga (g = 201)
      expect(alcancados).toContain(ids[LIMITE_DA_LISTA]);
    });
  });

  describe("o cursor", () => {
    it("a primeira página traz 200 e um cursor; a segunda traz 1 e nenhum; a página não passa de 200", async () => {
      const p1 = await lerFilaDeCadastros(admin, "aprovadas", { porta: comAdmin });
      expect(p1.itens).toHaveLength(LIMITE_DA_LISTA);
      expect(typeof p1.proximoCursor).toBe("string");
      const p2 = await lerFilaDeCadastros(admin, "aprovadas", {
        porta: comAdmin,
        cursor: p1.proximoCursor,
      });
      expect(p2.itens).toHaveLength(1);
      expect(p2.proximoCursor).toBeNull();
    });

    it("cursor adulterado (lixo, forma errada, data impossível, uuid errado) volta à PRIMEIRA página", async () => {
      const primeira = await lerFilaDeCadastros(admin, "aprovadas", {
        porta: comAdmin,
      });
      const cod = (t: string) => Buffer.from(t, "utf8").toString("base64url");
      const ruins = [
        "nao-e-cursor!!",
        cod("so-uma-parte"),
        cod(`2026-02-31 10:00:00+00|${randomUUID()}`),
        cod("2026-12-01 10:00:00+00|nao-e-uuid"),
        cod(`2026-12-01'; drop table admin.convite; --|${randomUUID()}`),
        "A".repeat(500),
      ];
      for (const c of ruins) {
        const r = await lerFilaDeCadastros(admin, "aprovadas", {
          porta: comAdmin,
          cursor: c,
        });
        expect(r.itens.map((i) => i.id)).toEqual(primeira.itens.map((i) => i.id));
      }
    });

    it("sem segundo fator, cursor válido ou não: nada (a guarda está na consulta)", async () => {
      const ok = await lerFilaDeCadastros(admin, "aprovadas", { porta: comAdmin });
      const sem = sessoes["admin-sem-segundo-fator"].sessaoId;
      const r = await lerFilaDeCadastros(sem, "aprovadas", {
        porta: comAdmin,
        cursor: ok.proximoCursor,
      });
      expect(r.itens).toEqual([]);
      expect(r.proximoCursor).toBeNull();
    });

    it("empate de `moderado_em`: o desempate por id não perde nem repete (páginas de 2, 5 linhas no mesmo instante)", async () => {
      await dono.query("delete from admin.convite");
      await dono.query(
        `insert into admin.convite (email_norm, estado, origem, moderacao, moderado_em, motivo_moderacao)
         select 'emp-' || g || '-' || gen_random_uuid() || '@exemplo.invalid', 'aceito', 'aberto', 'aprovada',
                '2026-12-01 10:00:00.123456+00', 'Empate.'
           from generate_series(1, 5) g`,
      );
      const todas = await alcancar("aprovadas", admin, 2);
      expect(todas).toHaveLength(5);
      expect(new Set(todas).size).toBe(5);
      expect(todas).toEqual([...todas].sort().reverse()); // mesmo instante: `id desc`
    });

    it("aguardando segue crescente (mais antigo primeiro) e também pagina pelo mesmo molde", async () => {
      await dono.query("delete from admin.convite");
      await dono.query(
        `insert into admin.convite (email_norm, estado, origem, moderacao, criado_em)
         select 'ag-' || g || '-' || gen_random_uuid() || '@exemplo.invalid', 'aceito', 'aberto', 'aguardando_admin',
                now() - make_interval(hours => 10 - g)
           from generate_series(1, 5) g
         returning id`,
      );
      const esperados = (
        await dono.query<{ id: string }>(
          "select id from admin.convite where moderacao = 'aguardando_admin' order by criado_em asc, id asc",
        )
      ).rows.map((r) => r.id);
      expect(await alcancar("aguardando", admin, 2)).toEqual(esperados);
    });
  });
});
