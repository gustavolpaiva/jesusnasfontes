import pg from "pg";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { urlDoPapel } from "../../../src/db/url";
import { desligarAssistenteDeTeste, ligarAssistenteDeTeste } from "../../support/assistente-ligado";
import {
  type BancoDeExecucao,
  criarBancoPreparado,
  removerBancoDeExecucao,
} from "../../support/banco-local";

// Ajudante de e2e que liga e desliga o Assistente no banco DA EXECUÇÃO (plano 04-13a, ASST-01, AD-02; T-04-127): escreve, como dono do banco
// descartável, o interruptor, a cota diária, o crédito mensal e o provedor `cloudflare-workers-ai`. Prova que o estado ligado é o do plano,
// que o papel do Assistente o enxerga, que desligar volta ao estado de fábrica da migração 0044, que as duas funções são idempotentes e que
// recusam um banco que não seja o descartável local. Só banco local: o teste não roda no Neon. Dado sintético.

const emNeon = () => inject("alvoBanco") === "neon";

describe.skipIf(emNeon())("ligarAssistenteDeTeste e desligarAssistenteDeTeste", () => {
  let banco: BancoDeExecucao | undefined;
  let env: Record<string, string> = {};
  let dono: pg.Client;

  const configuracao = async () =>
    (
      await dono.query<{ ligado: boolean; cota: number; credito: string }>(
        "select ligado, cota_diaria_estudante as cota, credito_mensal_unidades::text as credito from acervo.assistente_configuracao",
      )
    ).rows;
  const provedor = async () =>
    (
      await dono.query(
        "select id, ativo, limite_rpm, limite_rpd, limite_unidades_dia::text as limite_unidades_dia, limite_concorrencia from acervo.assistente_provedor order by id",
      )
    ).rows;

  beforeAll(async () => {
    const preparado = await criarBancoPreparado();
    banco = preparado.banco;
    env = { ...preparado.env, DATABASE_URL_OWNER: preparado.banco.url };
    dono = new pg.Client({ connectionString: env.DATABASE_URL_OWNER });
    await dono.connect();
  }, 180_000);

  afterAll(async () => {
    await dono?.end().catch(() => {});
    if (banco) await removerBancoDeExecucao(banco.nome);
  });

  it("estado de fábrica: desligado, cota 0, crédito 0, provedor inativo e sem limite (controle do que o ajudante muda)", async () => {
    expect(await configuracao()).toEqual([{ ligado: false, cota: 0, credito: "0" }]);
    expect(await provedor()).toEqual([
      {
        id: "cloudflare-workers-ai",
        ativo: false,
        limite_rpm: null,
        limite_rpd: null,
        limite_unidades_dia: null,
        limite_concorrencia: 3,
      },
    ]);
  });

  it("ligar: interruptor, cota 20, crédito 300000 e o provedor ativo com os quatro limites do plano", async () => {
    await ligarAssistenteDeTeste(env);
    expect(await configuracao()).toEqual([{ ligado: true, cota: 20, credito: "300000" }]);
    expect(await provedor()).toEqual([
      {
        id: "cloudflare-workers-ai",
        ativo: true,
        limite_rpm: 60,
        limite_rpd: 1000,
        limite_unidades_dia: "10000",
        limite_concorrencia: 3,
      },
    ]);
  });

  it("o papel do Assistente enxerga o estado ligado (é ele que o roteador lê)", async () => {
    const assistente = new pg.Client({
      connectionString: urlDoPapel("assistente", { agrupada: false }, env),
    });
    await assistente.connect();
    try {
      const c = await assistente.query<{ ligado: boolean }>(
        "select ligado from acervo.assistente_configuracao",
      );
      const p = await assistente.query<{ ativo: boolean }>(
        "select ativo from acervo.assistente_provedor where id = 'cloudflare-workers-ai'",
      );
      expect(c.rows[0]?.ligado).toBe(true);
      expect(p.rows[0]?.ativo).toBe(true);
    } finally {
      await assistente.end();
    }
  });

  it("ligar de novo é idempotente (mesmo estado, nenhuma linha a mais)", async () => {
    await ligarAssistenteDeTeste(env);
    expect(await configuracao()).toEqual([{ ligado: true, cota: 20, credito: "300000" }]);
    expect((await provedor()).length).toBe(1);
  });

  it("desligar volta ao estado de fábrica; desligar de novo não muda nada", async () => {
    await desligarAssistenteDeTeste(env);
    const fabrica = [{ ligado: false, cota: 0, credito: "0" }];
    expect(await configuracao()).toEqual(fabrica);
    expect((await provedor())[0]).toMatchObject({
      ativo: false,
      limite_rpm: null,
      limite_rpd: null,
      limite_unidades_dia: null,
      limite_concorrencia: 3,
    });
    await desligarAssistenteDeTeste(env);
    expect(await configuracao()).toEqual(fabrica);
  });

  it("recusa banco que não seja o descartável local, sem conectar e sem imprimir o endereço (T-04-127)", async () => {
    const canario = "canario-de-host-zq9";
    for (const url of [
      `postgresql://u:p@${canario}.neon.tech/neondb`,
      `postgresql://u:p@127.0.0.1:54331/x?sslmode=require`,
      "lixo",
      "",
    ]) {
      for (const fn of [ligarAssistenteDeTeste, desligarAssistenteDeTeste]) {
        const erro = await fn({ ...env, DATABASE_URL_OWNER: url }).then(
          () => null,
          (e: unknown) => e,
        );
        expect(erro, url).toBeInstanceOf(Error);
        const mensagem = String((erro as Error).message);
        expect(mensagem).not.toContain(canario);
        expect(mensagem).not.toContain("neon.tech");
        expect(mensagem).not.toMatch(/postgres(ql)?:\/\//i);
      }
    }
    // sem a variável também recusa
    const { DATABASE_URL_OWNER: _fora, ...semDono } = env;
    await expect(ligarAssistenteDeTeste(semDono)).rejects.toThrow();
    // e nada mudou no banco real da execução
    expect(await configuracao()).toEqual([{ ligado: false, cota: 0, credito: "0" }]);
  });
});
