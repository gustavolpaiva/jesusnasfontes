import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import { afterAll, afterEach, beforeAll, describe, expect, inject, it, vi } from "vitest";
import { fabricarComAdmin } from "@/db/com-admin";
import { alterarCadastroAberto } from "@/modules/identidade/cadastro-aberto/alterar-chave";
import { cadastroAberto, lerEstadoDaChave } from "@/modules/identidade/cadastro-aberto/chave";
import { urlDoPapel } from "../../../src/db/url";
import {
  type BancoDeExecucao,
  criarBancoPreparado,
  removerBancoDeExecucao,
} from "../../support/banco-local";
import { type CasoDeSessao, criarSessaoDeTeste } from "../../support/sessao-admin-banco";

vi.mock("server-only", () => ({}));

// Plano 06-27 (ABRE-01, ABRE-02, ABRE-03; AD6-09, AD6-25, AD6-43; T-06-48, T-06-49): o módulo da chave sobre o banco real (0061).
// Banco descartável SÓ deste arquivo; fora do Neon. Regra 17: a liberação jurídica é virada como DONO do descartável e SEMPRE
// restaurada no `finally`/`afterEach`; a chave nunca fica ligada.

const emNeon = () => inject("alvoBanco") === "neon";
const CONFIG = "admin.cadastro_aberto_config";
const HIST = "admin.cadastro_aberto_historico";
const REF = "ordem-teste-27";

describe.skipIf(emNeon())("Módulo da chave do cadastro aberto (plano 06-27)", () => {
  let banco: BancoDeExecucao | undefined;
  let dono: pg.Client;
  let pool: pg.Pool;
  let comAdmin: ReturnType<typeof fabricarComAdmin>;
  let sessoes: Record<CasoDeSessao, { sessaoId: string; usuarioId: string }>;
  let admin = "";

  const porta = () => ({ porta: comAdmin });
  const leitor = () => drizzle(pool) as never;
  const lida = () => cadastroAberto({ leitor });
  const repouso = () =>
    dono.query(`update ${CONFIG} set aberto = false, texto_juridico_liberado = false`);
  const liberar = (v: boolean) =>
    dono.query(`update ${CONFIG} set texto_juridico_liberado = $1`, [v]);
  const historico = async () =>
    (await dono.query<{ n: number }>(`select count(*)::int as n from ${HIST}`)).rows[0]?.n ?? -1;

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

  afterEach(async () => {
    vi.restoreAllMocks();
    await repouso(); // regra 17: sempre desligada e sem liberação, também em falha
    await dono.query(`delete from ${HIST}`); // banco descartável deste arquivo: cada caso começa sem histórico
  });

  afterAll(async () => {
    await repouso().catch(() => {});
    await pool?.end().catch(() => {});
    await dono?.end().catch(() => {});
    if (banco) await removerBancoDeExecucao(banco.nome);
  });

  it("nasce fechada (ABRE-01)", async () => {
    expect(await lida()).toBe(false);
  });

  it("sem segundo fator, em todo caso de sessão sem direito → sem_segundo_fator, e a chave segue fechada", async () => {
    await liberar(true);
    for (const caso of [
      "admin-sem-segundo-fator",
      "estudante",
      "geracao-antiga",
      "sessao-vencida",
    ] as const) {
      expect(await alterarCadastroAberto(sessoes[caso].sessaoId, true, REF, porta()), caso).toEqual(
        { erro: "sem_segundo_fator" },
      );
    }
    expect(await lida()).toBe(false);
    expect(await historico()).toBe(0);
  });

  it("com segundo fator e liberação falsa → texto_juridico_nao_liberado (mesmo com a mensagem do banco removida) e segue falso", async () => {
    expect(await alterarCadastroAberto(admin, true, REF, porta())).toEqual({
      erro: "texto_juridico_nao_liberado",
    });
    expect(await lida()).toBe(false);
  });

  it("sessão sem direito E liberação falsa → sem_segundo_fator (o segundo fator vem primeiro)", async () => {
    expect(await alterarCadastroAberto(sessoes["estudante"].sessaoId, true, REF, porta())).toEqual({
      erro: "sem_segundo_fator",
    });
  });

  it("liberação verdadeira: referência curta → referencia_invalida; válida → ok e a leitura abre; desligar sem referência → ok", async () => {
    await liberar(true);
    try {
      expect(await alterarCadastroAberto(admin, true, "ab", porta())).toEqual({
        erro: "referencia_invalida",
      });
      expect(await alterarCadastroAberto(admin, true, "   ", porta())).toEqual({
        erro: "referencia_invalida",
      });
      expect(await alterarCadastroAberto(admin, true, null, porta())).toEqual({
        erro: "referencia_invalida",
      });
      expect(await lida()).toBe(false);

      expect(await alterarCadastroAberto(admin, true, `  ${REF}  `, porta())).toEqual({ ok: true });
      expect(await lida()).toBe(true); // controle positivo: a leitura enxerga a chave aberta

      expect(await alterarCadastroAberto(admin, false, "", porta())).toEqual({ ok: true });
      expect(await lida()).toBe(false);
    } finally {
      await repouso();
    }
  });

  it("nenhum resultado contém texto do banco; falha desconhecida vira `falha`", async () => {
    const saida = vi.spyOn(console, "error").mockImplementation(() => {});
    const quebrada = async () => {
      throw Object.assign(new Error("password authentication failed for jnf_app"), {
        code: "28P01",
      });
    };
    const r = await alterarCadastroAberto(admin, false, null, {
      porta: quebrada as unknown as typeof comAdmin,
    });
    expect(r).toEqual({ erro: "falha" });
    expect(JSON.stringify([r, saida.mock.calls])).not.toMatch(/password|jnf_app/);
    expect(saida).toHaveBeenCalledTimes(1);
  });

  it("lerEstadoDaChave: estado e histórico sem e-mail nem id; `por` é rótulo", async () => {
    await liberar(true);
    try {
      expect(await alterarCadastroAberto(admin, true, REF, porta())).toEqual({ ok: true });
      const aberto = await lerEstadoDaChave(admin, porta());
      expect(aberto.aberto).toBe(true);
      expect(aberto.textoJuridicoLiberado).toBe(true);
      expect(aberto.alteradoEm).not.toBeNull();
      expect(aberto.historico).toHaveLength(1);
      expect(aberto.historico[0]).toMatchObject({ aberto: true, referencia: REF, por: "Admin" });

      // Conta do Admin apagada: `por` fica nulo e o rótulo muda; o histórico segue.
      await dono.query(`update ${HIST} set por = null`);
      const apagada = await lerEstadoDaChave(admin, porta());
      expect(apagada.historico[0]?.por).toBe("conta apagada");

      const email = (
        await dono.query<{ email: string }>(`select email from auth."user" where id = $1`, [
          sessoes["admin-com-segundo-fator"].usuarioId,
        ])
      ).rows[0]?.email;
      const dito = JSON.stringify([aberto, apagada]);
      expect(email).toBeTruthy();
      expect(dito).not.toContain(email as string);
      expect(dito).not.toContain(sessoes["admin-com-segundo-fator"].usuarioId);

      await alterarCadastroAberto(admin, false, null, porta());
    } finally {
      await repouso();
    }
  });

  it("o histórico guarda só as últimas 20 mudanças, da mais nova para a mais antiga", async () => {
    await liberar(true);
    try {
      for (let i = 0; i < 12; i++) {
        expect(await alterarCadastroAberto(admin, true, `${REF}-${i}`, porta())).toEqual({
          ok: true,
        });
        expect(await alterarCadastroAberto(admin, false, null, porta())).toEqual({ ok: true });
      }
      const e = await lerEstadoDaChave(admin, porta());
      expect(e.historico).toHaveLength(20);
      expect(e.historico[0]?.aberto).toBe(false);
      expect(e.historico[1]?.referencia).toBe(`${REF}-11`);
    } finally {
      await repouso();
    }
  });

  it("lerEstadoDaChave: sem a linha única de configuração, ERRA em vez de fabricar 'Desligado / Nunca foi ligado' (revisão 06-48)", async () => {
    await dono.query(`delete from ${CONFIG}`);
    try {
      await expect(lerEstadoDaChave(admin, porta())).rejects.toThrow();
    } finally {
      await dono.query(`insert into ${CONFIG} (id) values (true) on conflict do nothing`);
      await repouso();
    }
    const volta = await lerEstadoDaChave(admin, porta());
    expect(volta.aberto).toBe(false);
  });

  it("sem sessão de Admin o histórico não aparece (política do banco)", async () => {
    await liberar(true);
    try {
      await alterarCadastroAberto(admin, true, REF, porta());
      const e = await lerEstadoDaChave(sessoes["estudante"].sessaoId, porta());
      expect(e.historico).toEqual([]);
    } finally {
      await repouso();
    }
  });
});
