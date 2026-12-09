import { randomBytes, randomUUID } from "node:crypto";
import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import { afterAll, afterEach, beforeAll, describe, expect, inject, it, vi } from "vitest";
import { fabricarComAdmin } from "@/db/com-admin";
import { ErroDeBanco } from "@/db/erro-banco";
import {
  moderarCadastro,
  traduzirErroDeModeracao,
} from "@/modules/identidade/cadastro-aberto/moderar";
import { urlDoPapel } from "../../../src/db/url";
import {
  type BancoDeExecucao,
  criarBancoPreparado,
  removerBancoDeExecucao,
} from "../../support/banco-local";
import { type CasoDeSessao, criarSessaoDeTeste } from "../../support/sessao-admin-banco";
import { vazou } from "../../support/vazamento-do-texto";

// Plano 06-30 (ABRE-05; AD6-19, AD6-27; T-06-55, T-06-56): decidir um cadastro aberto pelo id do convite. Banco descartável SÓ deste arquivo
// (fora do Neon); o convite `aberto` é semeado como DONO (o gatilho de limite da 0063 recusa insert aberto com a chave fechada, e a chave
// nunca é ligada aqui). Endereços fictícios (`.invalid`).

vi.mock("server-only", () => ({}));

const emNeon = () => inject("alvoBanco") === "neon";
const MOTIVO = "Motivo de teste genérico.";

describe.skipIf(emNeon())("Moderar cadastro aberto (plano 06-30)", () => {
  let banco: BancoDeExecucao | undefined;
  let dono: pg.Client;
  let pool: pg.Pool;
  let comAdmin: ReturnType<typeof fabricarComAdmin>;
  let sessoes: Record<CasoDeSessao, { sessaoId: string; usuarioId: string }>;
  let admin = "";

  async function semear(
    o: {
      origem?: "admin" | "aberto";
      moderacao?: string;
      estado?: string;
      papel?: "estudante" | "admin";
    } = {},
  ) {
    const email = `mod-${randomUUID()}@exemplo.invalid`;
    const papel = o.papel ?? "estudante";
    const conta = await dono.query<{ id: string }>(
      `insert into auth."user" (email, email_verified, role) values ($1, true, $2) returning id`,
      [email, papel],
    );
    const contaId = (conta.rows[0] as { id: string }).id;
    const c = await dono.query<{ id: string }>(
      `insert into admin.convite (email_norm, estado, origem, moderacao)
       values ($1, $2, $3, $4) returning id`,
      [email, o.estado ?? "aceito", o.origem ?? "aberto", o.moderacao ?? "aguardando_admin"],
    );
    return { email, contaId, id: (c.rows[0] as { id: string }).id };
  }
  const linha = async (id: string) =>
    (
      await dono.query<{
        estado: string;
        moderacao: string;
        motivo_moderacao: string | null;
        moderado_por: string | null;
      }>(
        "select estado, moderacao, motivo_moderacao, moderado_por from admin.convite where id = $1",
        [id],
      )
    ).rows[0];
  const sessoesDe = async (contaId: string) =>
    (
      await dono.query<{ n: number }>(
        "select count(*)::int as n from auth.session where user_id = $1",
        [contaId],
      )
    ).rows[0]?.n ?? -1;
  const mod = (id: string, decisao: "aprovada" | "recusada", motivo = MOTIVO, sessao = admin) =>
    moderarCadastro(sessao, id, decisao, motivo, { porta: comAdmin });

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
  }, 120_000);

  afterAll(async () => {
    await pool?.end().catch(() => {});
    await dono?.end().catch(() => {});
    if (banco) await removerBancoDeExecucao(banco.nome);
  });

  afterEach(() => vi.restoreAllMocks());

  describe("aprovar e recusar", () => {
    it("aprovar `aguardando_admin` devolve ok, grava motivo e quem decidiu; de novo → ja_moderado", async () => {
      const s = await semear();
      expect(await mod(s.id, "aprovada")).toEqual({ ok: true });
      expect(await linha(s.id)).toMatchObject({
        moderacao: "aprovada",
        estado: "aceito",
        motivo_moderacao: MOTIVO,
        moderado_por: sessoes["admin-com-segundo-fator"].usuarioId,
      });
      expect(await mod(s.id, "aprovada")).toEqual({ erro: "ja_moderado" });
      expect(await mod(s.id, "recusada")).toEqual({ erro: "ja_moderado" });
      expect((await linha(s.id))?.moderacao).toBe("aprovada");
    });

    it("recusar devolve ok, revoga o convite e apaga as sessões do endereço", async () => {
      const s = await semear();
      await dono.query(
        "insert into auth.session (user_id, token, expires_at) values ($1, $2, now() + interval '2 hours')",
        [s.contaId, randomBytes(16).toString("hex")],
      );
      expect(await sessoesDe(s.contaId)).toBe(1);
      expect(await mod(s.id, "recusada")).toEqual({ ok: true });
      expect(await linha(s.id)).toMatchObject({ moderacao: "recusada", estado: "revogado" });
      expect(await sessoesDe(s.contaId)).toBe(0);
    });

    it("quem só provou o e-mail (aguardando_email) não é decidível: ja_moderado", async () => {
      const s = await semear({ moderacao: "aguardando_email", estado: "pendente" });
      expect(await mod(s.id, "aprovada")).toEqual({ erro: "ja_moderado" });
      expect((await linha(s.id))?.moderacao).toBe("aguardando_email");
    });
  });

  describe("o id decide, e só convite `aberto` (T-06-56)", () => {
    it("convite `admin` e id inexistente → inexistente, e nada muda", async () => {
      const s = await semear({ origem: "admin", moderacao: "aprovada" });
      expect(await mod(s.id, "recusada")).toEqual({ erro: "inexistente" });
      expect(await linha(s.id)).toMatchObject({ moderacao: "aprovada", estado: "aceito" });
      expect(await mod(randomUUID(), "aprovada")).toEqual({ erro: "inexistente" });
    });

    it("id que não é uuid → inexistente sem chamar o banco", async () => {
      const porta = vi.fn(comAdmin) as unknown as typeof comAdmin;
      expect(await moderarCadastro(admin, "x' or true --", "aprovada", MOTIVO, { porta })).toEqual({
        erro: "inexistente",
      });
      expect(porta).not.toHaveBeenCalled();
    });

    it("usuário `admin` com convite aberto em fila → papel_invalido, e nada muda (semeado como dono)", async () => {
      const s = await semear({ papel: "admin" });
      expect(await mod(s.id, "aprovada")).toEqual({ erro: "papel_invalido" });
      expect(await mod(s.id, "recusada")).toEqual({ erro: "papel_invalido" });
      expect((await linha(s.id))?.moderacao).toBe("aguardando_admin");
    });
  });

  describe("sem segundo fator nada é gravado", () => {
    for (const caso of [
      "admin-sem-segundo-fator",
      "estudante",
      "geracao-antiga",
      "sessao-vencida",
    ] as const) {
      it(`${caso} → sem_segundo_fator`, async () => {
        const s = await semear();
        expect(await mod(s.id, "aprovada", MOTIVO, sessoes[caso].sessaoId)).toEqual({
          erro: "sem_segundo_fator",
        });
        expect((await linha(s.id))?.moderacao).toBe("aguardando_admin");
      });
    }

    it("sem segundo fator nem a existência do id aparece (inexistente também dá sem_segundo_fator)", async () => {
      expect(await mod(randomUUID(), "aprovada", MOTIVO, sessoes.estudante.sessaoId)).toEqual({
        erro: "sem_segundo_fator",
      });
    });

    it("controle positivo: o mesmo convite, com o Admin certo, é decidido", async () => {
      const s = await semear();
      expect(await mod(s.id, "aprovada")).toEqual({ ok: true });
    });
  });

  describe("motivo", () => {
    for (const [nome, motivo] of [
      ["2 caracteres", "ab"],
      ["só espaços", "      "],
      ["1.001 caracteres", "a".repeat(1001)],
      ["com caractere invisível", "motivo\u200bcom invisivel"],
    ] as const) {
      it(`${nome} → motivo_invalido, sem chegar ao banco`, async () => {
        const s = await semear();
        const porta = vi.fn(comAdmin) as unknown as typeof comAdmin;
        expect(await moderarCadastro(admin, s.id, "aprovada", motivo, { porta })).toEqual({
          erro: "motivo_invalido",
        });
        expect(porta).not.toHaveBeenCalled();
        expect((await linha(s.id))?.moderacao).toBe("aguardando_admin");
      });
    }

    it("borda: 3 e 1.000 caracteres valem; espaços nas pontas são aparados", async () => {
      const a = await semear();
      expect(await mod(a.id, "aprovada", "  abc  ")).toEqual({ ok: true });
      expect((await linha(a.id))?.motivo_moderacao).toBe("abc");
      const b = await semear();
      expect(await mod(b.id, "recusada", "a".repeat(1000))).toEqual({ ok: true });
    });

    it("decisão fora da lista → falha, sem banco", async () => {
      const porta = vi.fn(comAdmin) as unknown as typeof comAdmin;
      const r = await moderarCadastro(admin, randomUUID(), "talvez" as never, MOTIVO, { porta });
      expect(r).toEqual({ erro: "falha" });
      expect(porta).not.toHaveBeenCalled();
    });
  });

  describe("o e-mail nunca viaja nem vai ao registro", () => {
    it("nenhum resultado carrega o e-mail nem o motivo, nem em recusa nem em sucesso", async () => {
      const s = await semear();
      const CANARIO = "CANARIO-MOTIVO-NAO-PODE-VAZAR";
      const resultados = [
        await mod(s.id, "recusada", CANARIO),
        await mod(s.id, "recusada", CANARIO),
        await mod(s.id, "aprovada", CANARIO, sessoes.estudante.sessaoId),
      ];
      const json = JSON.stringify(resultados);
      expect(vazou(json, s.email)).toBe(false);
      expect(vazou(json, CANARIO)).toBe(false);
    });

    it("erro inesperado do banco (com e-mail na mensagem e nos parâmetros) vira falha e o registro não o carrega", async () => {
      const s = await semear();
      const espia = vi.spyOn(console, "error").mockImplementation(() => {});
      const porta = (async () => {
        throw Object.assign(new Error(`falha com ${s.email}`), {
          code: "XX000",
          query: s.email,
          params: [s.email],
        });
      }) as unknown as typeof comAdmin;
      const r = await moderarCadastro(admin, s.id, "aprovada", MOTIVO, { porta });
      expect(r).toEqual({ erro: "falha" });
      expect(espia).toHaveBeenCalledTimes(1);
      const saida = JSON.stringify(espia.mock.calls);
      expect(saida).toContain("cadastro-moderar");
      expect(vazou(saida, s.email)).toBe(false);
      expect(vazou(JSON.stringify(r), s.email)).toBe(false);
    });
  });

  describe("traduzirErroDeModeracao (pura)", () => {
    const como = (code: string) => traduzirErroDeModeracao(new ErroDeBanco(code));
    it("traduz cada código da função", () => {
      expect(como("42501")).toBe("sem_segundo_fator");
      expect(como("P0002")).toBe("inexistente");
      expect(como("40001")).toBe("ja_moderado");
      expect(como("22023")).toBe("papel_invalido");
      expect(como("23514")).toBe("motivo_invalido");
    });
    it("código desconhecido, ausente ou valor estranho é falha (nunca lê a mensagem)", () => {
      expect(como("XX000")).toBe("falha");
      expect(traduzirErroDeModeracao(new Error("42501"))).toBe("falha");
      expect(traduzirErroDeModeracao(null)).toBe("falha");
      expect(
        traduzirErroDeModeracao(Object.assign(new Error("x"), { cause: { code: "40001" } })),
      ).toBe("ja_moderado");
    });
  });
});
