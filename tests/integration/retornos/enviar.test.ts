import { randomUUID } from "node:crypto";
import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import { afterAll, afterEach, beforeAll, describe, expect, inject, it, vi } from "vitest";
import { fabricarComEstudante } from "@/db/com-estudante";
import { LIMITE_DE_PENDENTES } from "@/modules/retornos/campos";
import { enviarRetorno } from "@/modules/retornos/enviar";
import { urlDoPapel } from "../../../src/db/url";
import {
  type BancoDeExecucao,
  criarBancoPreparado,
  removerBancoDeExecucao,
} from "../../support/banco-local";
import { vazou } from "../../support/vazamento-do-texto";

// Plano 06-08 (RET-01, RET-02, RET-03; AD6-04, AD6-05; T-06-16, T-06-17): `enviarRetorno` sobre `comEstudante` e o banco real.
// Banco descartável SÓ deste arquivo; fora do Neon. Texto de teste genérico, marcador aleatório para a busca de vazamento.

const emNeon = () => inject("alvoBanco") === "neon";
const RETORNO = "privado.retorno";
const CANARIO = `CANARIO-${randomUUID().slice(0, 8)}`;

const corpo = (extra: Record<string, unknown> = {}) => ({
  tipo: "ajuste",
  alvo: "site",
  texto: `Texto de teste ${randomUUID()}`,
  ...extra,
});

describe.skipIf(emNeon())("enviarRetorno contra o banco descartável (0058 a 0060)", () => {
  let banco: BancoDeExecucao | undefined;
  let dono: pg.Client;
  let pool: pg.Pool;
  let porta: ReturnType<typeof fabricarComEstudante>;

  const novoEstudante = async () => {
    const id = randomUUID();
    await dono.query(`insert into auth."user" (id, email, role) values ($1, $2, 'estudante')`, [
      id,
      `r-${id.slice(0, 8)}@exemplo.invalid`,
    ]);
    return id;
  };

  const linhasDe = async (estudante: string) =>
    (
      await dono.query<{
        id: string;
        tipo: string;
        alvo: string;
        texto: string;
        referencia: string | null;
        origem: string;
      }>(
        `select id, tipo, alvo, texto, referencia, origem from ${RETORNO} where estudante_id = $1 order by criado_em, id`,
        [estudante],
      )
    ).rows;

  const total = async () =>
    (await dono.query<{ n: number }>(`select count(*)::int as n from ${RETORNO}`)).rows[0]?.n ?? -1;

  const decidir = (retornoId: string) =>
    dono.query(
      `insert into admin.decisao_de_retorno (retorno_id, decisao, motivo) values ($1, 'recusado', 'Motivo de teste genérico.')`,
      [retornoId],
    );

  const enviar = (estudante: string, extra: Record<string, unknown> = {}) =>
    enviarRetorno(estudante, corpo(extra), { porta });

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
    porta = fabricarComEstudante(
      () => drizzle(pool),
      async () => undefined,
    );
  }, 120_000);

  afterAll(async () => {
    await pool?.end().catch(() => {});
    await dono?.end().catch(() => {});
    if (banco) await removerBancoDeExecucao(banco.nome);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("grava UMA linha do Estudante do contexto, origem formulario, referência nula, e devolve o uuid", async () => {
    const a = await novoEstudante();
    const outro = await novoEstudante();
    const r = await enviar(a);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
    const linhas = await linhasDe(a);
    expect(linhas).toHaveLength(1);
    expect(linhas[0]).toMatchObject({ id: r.id, origem: "formulario", referencia: null });
    expect(await linhasDe(outro)).toHaveLength(0);
  });

  it("grava a referência quando enviada; texto com aspas e ponto e vírgula é dado, não SQL", async () => {
    const a = await novoEstudante();
    const hostil = `x'); drop table ${RETORNO}; --`;
    const r = await enviar(a, { texto: hostil, referencia: "Passagem de teste" });
    expect(r.ok).toBe(true);
    const linhas = await linhasDe(a);
    expect(linhas[0]?.texto).toBe(hostil);
    expect(linhas[0]?.referencia).toBe("Passagem de teste");
    expect(await total()).toBeGreaterThan(0);
  });

  describe("inválido: não grava", () => {
    const casos: Array<[string, Record<string, unknown>, string]> = [
      ["texto só de espaço", { texto: "   " }, "texto"],
      ["texto acima do teto", { texto: "t".repeat(1501) }, "texto"],
      ["caractere de controle", { texto: "Texto\u0007" }, "texto"],
      ["tipo fora da lista", { tipo: "outro" }, "tipo"],
      ["alvo fora da lista", { alvo: "outro" }, "alvo"],
      ["chave extra", { estudante_id: randomUUID() }, "forma"],
      ["referência que não é texto", { referencia: 123 }, "referencia"],
    ];
    for (const [nome, extra, campo] of casos) {
      it(`${nome} devolve invalido com o campo e não grava linha`, async () => {
        const a = await novoEstudante();
        const antes = await total();
        const r = await enviar(a, extra);
        expect(r).toMatchObject({ ok: false, motivo: "invalido", campo });
        expect(await total()).toBe(antes);
      });
    }

    it("a recusa nunca carrega o texto recusado", async () => {
      const a = await novoEstudante();
      const r = await enviar(a, { texto: `${CANARIO}\u0007` });
      expect(r).toMatchObject({ ok: false, motivo: "invalido", campo: "texto" });
      expect(vazou(JSON.stringify(r), CANARIO)).toBe(false);
    });
  });

  describe("limite e repetido", () => {
    it("o sexto pendente devolve limite; uma decisão libera uma vaga", async () => {
      const a = await novoEstudante();
      const ids: string[] = [];
      for (let i = 0; i < LIMITE_DE_PENDENTES; i++) {
        const r = await enviar(a);
        expect(r.ok).toBe(true);
        if (r.ok) ids.push(r.id);
      }
      expect(await enviar(a)).toEqual({ ok: false, motivo: "limite" });
      expect(await linhasDe(a)).toHaveLength(LIMITE_DE_PENDENTES);
      await decidir(ids[0] as string);
      expect((await enviar(a)).ok).toBe(true);
    });

    it("o mesmo texto (outra caixa e espaços) no mesmo tipo e alvo é repetido; outro alvo e outro Estudante passam", async () => {
      const a = await novoEstudante();
      const b = await novoEstudante();
      const base = `Texto Repetido ${randomUUID()}`;
      expect((await enviar(a, { texto: base })).ok).toBe(true);
      const igual = await enviar(a, { texto: `  ${base.toUpperCase().replace(/ /g, "   ")} ` });
      expect(igual).toEqual({ ok: false, motivo: "repetido" });
      expect(await linhasDe(a)).toHaveLength(1);
      // controles negativos
      expect((await enviar(a, { texto: base, alvo: "mapa" })).ok).toBe(true);
      expect((await enviar(b, { texto: base })).ok).toBe(true);
    });
  });

  describe("falha: nada vaza", () => {
    it("porta que lança devolve falha; resultado e console.error não carregam o texto nem o erro", async () => {
      const a = await novoEstudante();
      const console_ = vi.spyOn(console, "error").mockImplementation(() => {});
      const e = Object.assign(new Error(`${CANARIO} erro`), { code: "XX000", detail: CANARIO });
      const r = await enviarRetorno(a, corpo({ texto: CANARIO, referencia: CANARIO }), {
        porta: (async () => {
          throw e;
        }) as never,
      });
      expect(r).toEqual({ ok: false, motivo: "falha" });
      expect(vazou(JSON.stringify([r, console_.mock.calls]), CANARIO)).toBe(false);
      expect(console_).toHaveBeenCalledTimes(1);
      expect(await linhasDe(a)).toHaveLength(0);
    });

    it("id de Estudante que não é uuid cai em falha sem gravar e sem vazar o valor", async () => {
      const console_ = vi.spyOn(console, "error").mockImplementation(() => {});
      const antes = await total();
      const r = await enviarRetorno(`nao-e-uuid-${CANARIO}`, corpo(), { porta });
      expect(r).toEqual({ ok: false, motivo: "falha" });
      expect(vazou(JSON.stringify([r, console_.mock.calls]), CANARIO)).toBe(false);
      expect(await total()).toBe(antes);
    });
  });

  it("o dono da linha vem do argumento: corpo com estudante_id é recusado", async () => {
    const a = await novoEstudante();
    const b = await novoEstudante();
    const r = await enviarRetorno(a, corpo({ estudante_id: b }), { porta });
    expect(r).toMatchObject({ ok: false, motivo: "invalido" });
    expect(await linhasDe(b)).toHaveLength(0);
    expect((await enviar(a)).ok).toBe(true);
    expect(await linhasDe(b)).toHaveLength(0);
  });
});
