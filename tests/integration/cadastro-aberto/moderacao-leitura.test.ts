import { randomUUID } from "node:crypto";
import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, inject, it, vi } from "vitest";
import { fabricarComAdmin } from "@/db/com-admin";
import {
  contarCadastrosAguardandoComSessao,
  contarCadastrosPorFiltroComSessao,
  FILTROS,
  lerEmailDoCadastro,
  lerFilaDeCadastros,
  lerFiltro,
} from "@/modules/identidade/cadastro-aberto/moderacao-leitura";
import { urlDoPapel } from "../../../src/db/url";
import {
  type BancoDeExecucao,
  criarBancoPreparado,
  removerBancoDeExecucao,
} from "../../support/banco-local";
import { type CasoDeSessao, criarSessaoDeTeste } from "../../support/sessao-admin-banco";

// Plano 06-30 (ABRE-05; AD6-27, AD6-34, AD6-45; T-06-55): a fila de moderação sem e-mail e o e-mail sob pedido. Banco descartável SÓ deste
// arquivo (fora do Neon). O convite `aberto` é semeado como DONO do banco: o gatilho de limite da 0063 só vale para os papéis da aplicação
// e recusa insert aberto com a chave fechada. Endereços fictícios (`.invalid`); a chave nunca é ligada aqui.

vi.mock("server-only", () => ({}));
// A guarda de sessão da tela (`exigirAdmin`) não é exercida aqui: só a leitura com id de sessão.
vi.mock("@/modules/identidade/sessao", () => ({ exigirAdmin: vi.fn() }));

const emNeon = () => inject("alvoBanco") === "neon";

type Moderacao = "aguardando_email" | "aguardando_admin" | "aprovada" | "recusada";

describe.skipIf(emNeon())("Moderação do cadastro aberto: leitura (plano 06-30)", () => {
  let banco: BancoDeExecucao | undefined;
  let dono: pg.Client;
  let pool: pg.Pool;
  let comAdmin: ReturnType<typeof fabricarComAdmin>;
  let sessoes: Record<CasoDeSessao, { sessaoId: string; usuarioId: string }>;
  let admin = "";
  const ids: Record<string, { id: string; email: string }> = {};

  async function semear(
    nome: string,
    o: { origem?: "admin" | "aberto"; moderacao?: Moderacao; estado?: string; motivo?: string },
  ) {
    const email = `${nome}-${randomUUID().slice(0, 8)}@exemplo.invalid`;
    const origem = o.origem ?? "aberto";
    const moderacao = o.moderacao ?? "aguardando_admin";
    const estado = o.estado ?? "aceito";
    const decidida = moderacao === "aprovada" || moderacao === "recusada";
    await dono.query(`insert into auth."user" (email, role) values ($1, 'estudante')`, [email]);
    const r = await dono.query<{ id: string }>(
      `insert into admin.convite (email_norm, estado, origem, moderacao, revogado_em, moderado_em, motivo_moderacao)
       values ($1, $2, $3, $4, case when $2 = 'revogado' then now() end,
               case when $5 then now() end, case when $5 then $6 end) returning id`,
      [
        email,
        estado,
        origem,
        moderacao,
        decidida && origem === "aberto",
        o.motivo ?? "Motivo de teste.",
      ],
    );
    ids[nome] = { id: (r.rows[0] as { id: string }).id, email };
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
    const casos: CasoDeSessao[] = [
      "admin-com-segundo-fator",
      "admin-sem-segundo-fator",
      "estudante",
      "geracao-antiga",
      "sessao-vencida",
    ];
    const lidas = await Promise.all(casos.map((c) => criarSessaoDeTeste(dono, c)));
    sessoes = Object.fromEntries(casos.map((c, i) => [c, lidas[i]])) as typeof sessoes;
    admin = sessoes["admin-com-segundo-fator"].sessaoId;

    await semear("aguardando-1", {});
    await semear("aguardando-2", { estado: "pendente" });
    await semear("so-email", { moderacao: "aguardando_email", estado: "pendente" });
    await semear("aprovada", { moderacao: "aprovada" });
    await semear("recusada", {
      moderacao: "recusada",
      estado: "revogado",
      motivo: "Recusada em teste.",
    });
    // Revogada pelo Admin (convites) enquanto esperava: sai da fila.
    await semear("revogada", { estado: "revogado" });
    await semear("do-admin", { origem: "admin", moderacao: "aprovada" });
  }, 120_000);

  afterAll(async () => {
    await pool?.end().catch(() => {});
    await dono?.end().catch(() => {});
    if (banco) await removerBancoDeExecucao(banco.nome);
  });

  const fila = async (f: (typeof FILTROS)[number], sessao = admin) =>
    (await lerFilaDeCadastros(sessao, f, { porta: comAdmin })).itens;
  const idsDa = (l: { id: string }[]) => l.map((x) => x.id).sort();

  describe("a fila por filtro", () => {
    it("aguardando lista só as duas ativas em aguardando_admin, a mais antiga primeiro", async () => {
      const l = await fila("aguardando");
      expect(idsDa(l)).toEqual([ids["aguardando-1"]?.id, ids["aguardando-2"]?.id].sort());
      expect(l.map((x) => x.id)[0]).toBe(ids["aguardando-1"]?.id);
    });

    it("aprovadas e recusadas listam uma cada, com o motivo", async () => {
      const a = await fila("aprovadas");
      expect(idsDa(a)).toEqual([ids.aprovada?.id]);
      expect(a[0]?.motivo).toBe("Motivo de teste.");
      expect(a[0]?.moderadoEm).not.toBeNull();
      const r = await fila("recusadas");
      expect(idsDa(r)).toEqual([ids.recusada?.id]);
      expect(r[0]?.motivo).toBe("Recusada em teste.");
    });

    it("o convite do Admin, o que só provou o e-mail e o revogado nunca aparecem em lista nenhuma", async () => {
      const todas = [
        ...(await fila("aguardando")),
        ...(await fila("aprovadas")),
        ...(await fila("recusadas")),
      ];
      for (const nome of ["do-admin", "so-email", "revogada"]) {
        expect(todas.map((x) => x.id)).not.toContain(ids[nome]?.id);
      }
    });

    it("id curto são os 8 primeiros hex do id", async () => {
      for (const x of await fila("aguardando")) {
        expect(x.idCurto).toMatch(/^[0-9a-f]{8}$/);
        expect(x.id.startsWith(x.idCurto)).toBe(true);
      }
    });

    it("lerFiltro só aceita a lista fechada", () => {
      expect(lerFiltro("aprovadas")).toBe("aprovadas");
      expect(lerFiltro("tudo")).toBe("aguardando");
      expect(lerFiltro(undefined)).toBe("aguardando");
    });
  });

  describe("nenhum e-mail na fila (T-06-55)", () => {
    it("nem o endereço nem `@` em nenhum campo de nenhuma lista", async () => {
      for (const f of FILTROS) {
        const json = JSON.stringify(await fila(f));
        expect(json).not.toContain("@");
        for (const { email } of Object.values(ids)) {
          expect(json.toLowerCase()).not.toContain(email.toLowerCase());
          expect(json).not.toContain(email.split("@")[0] as string);
        }
      }
    });

    it("controle positivo: o e-mail existe no banco e só sai por pedido", async () => {
      expect(
        await lerEmailDoCadastro(admin, ids["aguardando-1"]?.id ?? "", { porta: comAdmin }),
      ).toBe(ids["aguardando-1"]?.email);
    });
  });

  describe("contagem", () => {
    it("a contagem da entrada é 2 com segundo fator e 0 sem", async () => {
      expect(await contarCadastrosAguardandoComSessao(admin, { porta: comAdmin })).toBe(2);
      for (const caso of [
        "admin-sem-segundo-fator",
        "estudante",
        "geracao-antiga",
        "sessao-vencida",
      ] as const) {
        expect(
          await contarCadastrosAguardandoComSessao(sessoes[caso].sessaoId, { porta: comAdmin }),
        ).toBe(0);
      }
    });
  });

  describe("contagem dos três filtros (06-46.1, D2)", () => {
    it("conta aguardando, aprovadas e recusadas só do cadastro aberto; sem segundo fator dá zero nos três", async () => {
      // Semeadas: 2 aguardando (a revogada e a que só confirmou o e-mail ficam de fora), 1 aprovada (a do `admin` fica de fora) e 1 recusada.
      expect(await contarCadastrosPorFiltroComSessao(admin, { porta: comAdmin })).toEqual({
        aguardando: 2,
        aprovadas: 1,
        recusadas: 1,
      });
      for (const caso of [
        "admin-sem-segundo-fator",
        "estudante",
        "geracao-antiga",
        "sessao-vencida",
      ] as const) {
        expect(
          await contarCadastrosPorFiltroComSessao(sessoes[caso].sessaoId, { porta: comAdmin }),
        ).toEqual({ aguardando: 0, aprovadas: 0, recusadas: 0 });
      }
    });
  });

  describe("sem segundo fator verificado", () => {
    const casos: CasoDeSessao[] = [
      "admin-sem-segundo-fator",
      "estudante",
      "geracao-antiga",
      "sessao-vencida",
    ];
    for (const caso of casos) {
      it(`${caso}: listas vazias e e-mail nulo`, async () => {
        const s = sessoes[caso].sessaoId;
        for (const f of FILTROS) expect(await fila(f, s)).toEqual([]);
        expect(
          await lerEmailDoCadastro(s, ids["aguardando-1"]?.id ?? "", { porta: comAdmin }),
        ).toBeNull();
      });
    }

    it("sessão inexistente: vazio e nulo", async () => {
      const s = randomUUID();
      expect(await fila("aguardando", s)).toEqual([]);
      expect(
        await lerEmailDoCadastro(s, ids["aguardando-1"]?.id ?? "", { porta: comAdmin }),
      ).toBeNull();
    });
  });

  describe("e-mail sob pedido", () => {
    it("devolve o e-mail de uma linha `aberto` (também a já decidida)", async () => {
      expect(await lerEmailDoCadastro(admin, ids.aprovada?.id ?? "", { porta: comAdmin })).toBe(
        ids.aprovada?.email,
      );
    });

    it("convite do Admin, id inexistente e id que não é uuid devolvem nulo", async () => {
      expect(
        await lerEmailDoCadastro(admin, ids["do-admin"]?.id ?? "", { porta: comAdmin }),
      ).toBeNull();
      expect(await lerEmailDoCadastro(admin, randomUUID(), { porta: comAdmin })).toBeNull();
      expect(
        await lerEmailDoCadastro(admin, "nao-e-uuid' or true --", { porta: comAdmin }),
      ).toBeNull();
    });
  });
});
