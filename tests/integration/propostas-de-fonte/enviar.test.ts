import { randomUUID } from "node:crypto";
import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import { afterAll, afterEach, beforeAll, describe, expect, inject, it, vi } from "vitest";
import { fabricarComEstudante } from "@/db/com-estudante";
import { LIMITE_DE_PENDENTES } from "@/modules/propostas-de-fonte/campos";
import { enviarProposta } from "@/modules/propostas-de-fonte/enviar";
import { urlDoPapel } from "../../../src/db/url";
import {
  type BancoDeExecucao,
  criarBancoPreparado,
  removerBancoDeExecucao,
} from "../../support/banco-local";
import { type CasoDeSessao, criarSessaoDeTeste } from "../../support/sessao-admin-banco";
import { vazou } from "../../support/vazamento-do-texto";

// Plano 05-09, tarefa 2 (PROP-01; AD5-01, AD5-08, AD5-10; T-05-26 a T-05-28): `enviarProposta` sobre `comEstudante` e o banco real.
// Cinco resultados provados, entrada inválida sem gravar, o dono da linha vem do argumento, injeção por texto não vira SQL e o texto da
// Proposta e o erro não aparecem em resultado, `console.error` nem `registrarErro` (canário). Banco descartável SÓ deste arquivo; fora do
// Neon. Texto de teste genérico, nunca de Proposta real.

const emNeon = () => inject("alvoBanco") === "neon";
const PROPOSTA = "privado.proposta_de_fonte";
const CANARIO_DO_ERRO = "CANARIO-ERRO-7c1e";
const CANARIO_DO_TEXTO = "CANARIO-TEXTO-b42d";

const corpo = (extra: Record<string, unknown> = {}) => ({
  autor: "Autor de teste",
  titulo: `Título ${randomUUID()}`,
  edicao: "Edição de teste",
  motivo: "Motivo de teste genérico.",
  ...extra,
});

describe.skipIf(emNeon())("enviarProposta contra o banco descartável (0055 a 0057)", () => {
  let banco: BancoDeExecucao | undefined;
  let env: Record<string, string>;
  let dono: pg.Client;
  let app: pg.Client;
  let pool: pg.Pool;
  let porta: ReturnType<typeof fabricarComEstudante>;
  let admin = "";

  const novoEstudante = async () => {
    const id = randomUUID();
    await dono.query(`insert into auth."user" (id, email, role) values ($1, $2, 'estudante')`, [
      id,
      `e-${id.slice(0, 8)}@exemplo.invalid`,
    ]);
    return id;
  };

  const linhasDe = async (estudante: string) =>
    (
      await dono.query<{
        id: string;
        autor: string;
        titulo: string;
        edicao: string;
        motivo: string;
        endereco: string | null;
        origem: string;
      }>(
        `select id, autor, titulo, edicao, motivo, endereco, origem from ${PROPOSTA} where estudante_id = $1 order by criada_em, id`,
        [estudante],
      )
    ).rows;

  const total = async () =>
    (await dono.query<{ n: number }>(`select count(*)::int as n from ${PROPOSTA}`)).rows[0]?.n ??
    -1;

  /** Decisão pela função do plano 05-08a (segundo fator), como o Admin faria. */
  const decidir = async (proposta: string, decisao: "aprovada" | "recusada") => {
    await app.query("begin");
    try {
      await app.query("select admin.decidir_proposta_de_fonte($1, $2, $3, $4)", [
        admin,
        proposta,
        decisao,
        "Motivo de teste genérico.",
      ]);
      await app.query("commit");
    } catch (erro) {
      await app.query("rollback");
      throw erro;
    }
  };

  const enviar = (estudante: string, extra: Record<string, unknown> = {}) =>
    enviarProposta(estudante, corpo(extra), { porta });

  beforeAll(async () => {
    const preparado = await criarBancoPreparado();
    banco = preparado.banco;
    env = preparado.env;
    dono = new pg.Client({ connectionString: banco.url });
    await dono.connect();
    app = new pg.Client({ connectionString: urlDoPapel("app", { agrupada: false }, env) });
    await app.connect();
    pool = new pg.Pool({ connectionString: urlDoPapel("app", { agrupada: false }, env), max: 4 });
    pool.on("error", () => {});
    porta = fabricarComEstudante(
      () => drizzle(pool),
      async () => undefined,
    );
    admin = (await criarSessaoDeTeste(dono, "admin-com-segundo-fator" satisfies CasoDeSessao))
      .sessaoId;
  }, 120_000);

  afterAll(async () => {
    await pool?.end().catch(() => {});
    for (const c of [dono, app]) await c?.end().catch(() => {});
    if (banco) await removerBancoDeExecucao(banco.nome);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe("ok", () => {
    it("grava UMA linha do Estudante do contexto, origem formulario por padrão, endereço ausente nulo, e devolve o uuid", async () => {
      const a = await novoEstudante();
      const outro = await novoEstudante();
      const r = await enviar(a);
      expect(r.ok).toBe(true);
      if (!r.ok) return;
      expect(r.id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
      const linhas = await linhasDe(a);
      expect(linhas).toHaveLength(1);
      expect(linhas[0]?.id).toBe(r.id);
      expect(linhas[0]?.origem).toBe("formulario");
      expect(linhas[0]?.endereco).toBeNull();
      expect(linhas[0]?.autor).toBe("Autor de teste");
      // controle negativo: nada na conta de outro Estudante
      expect(await linhasDe(outro)).toHaveLength(0);
    });

    it("grava origem assistente quando pedida e o endereço quando enviado, como texto", async () => {
      const a = await novoEstudante();
      const r = await enviar(a, { origem: "assistente", endereco: "https://exemplo.invalid/obra" });
      expect(r.ok).toBe(true);
      const linhas = await linhasDe(a);
      expect(linhas[0]?.origem).toBe("assistente");
      expect(linhas[0]?.endereco).toBe("https://exemplo.invalid/obra");
    });

    it("texto com aspas e ponto e vírgula é dado, não SQL (parâmetro); a tabela segue intacta (T-05-28)", async () => {
      const a = await novoEstudante();
      const hostil = `x'); drop table ${PROPOSTA}; --`;
      const r = await enviar(a, {
        autor: hostil,
        motivo: `${hostil}\nSegunda linha com "aspas" e ';'.`,
      });
      expect(r.ok).toBe(true);
      const linhas = await linhasDe(a);
      expect(linhas).toHaveLength(1);
      expect(linhas[0]?.autor).toBe(hostil);
      expect(linhas[0]?.motivo).toContain("Segunda linha");
      expect(await total()).toBeGreaterThan(0);
    });
  });

  describe("invalida: não grava", () => {
    const casos: Array<[string, Record<string, unknown>, string]> = [
      ["campo vazio", { autor: "   " }, "autor"],
      ["acima do teto", { titulo: "t".repeat(301) }, "titulo"],
      ["caractere de controle", { edicao: "Edição\u0007" }, "edicao"],
      ["chave extra", { estudante_id: randomUUID() }, "forma"],
      ["valor que não é texto", { motivo: 123 }, "motivo"],
      ["endereço javascript:", { endereco: "javascript:alert(1)" }, "endereco"],
    ];
    for (const [nome, extra, campo] of casos) {
      it(`${nome} devolve invalida com o campo e não grava linha`, async () => {
        const a = await novoEstudante();
        const antes = await total();
        const r = await enviar(a, extra);
        expect(r.ok).toBe(false);
        if (r.ok) return;
        expect(r.motivo).toBe("invalida");
        if (r.motivo === "invalida") expect(r.campo).toBe(campo);
        expect(await total()).toBe(antes);
        expect(await linhasDe(a)).toHaveLength(0);
      });
    }

    it("corpo que não é objeto também é invalida e não grava", async () => {
      const a = await novoEstudante();
      for (const bruto of [null, undefined, "texto", 7, []]) {
        const r = await enviarProposta(a, bruto, { porta });
        expect(r).toMatchObject({ ok: false, motivo: "invalida" });
      }
      expect(await linhasDe(a)).toHaveLength(0);
    });

    it("a mensagem de recusa nunca carrega o texto recusado", async () => {
      const a = await novoEstudante();
      const r = await enviar(a, { motivo: `${CANARIO_DO_TEXTO}\u0007` });
      expect(r).toMatchObject({ ok: false, motivo: "invalida", campo: "motivo" });
      expect(vazou(JSON.stringify(r), CANARIO_DO_TEXTO)).toBe(false);
    });
  });

  describe("limite e duplicada", () => {
    it("a sexta pendente devolve limite; uma decisão do Admin libera uma vaga", async () => {
      const a = await novoEstudante();
      const ids: string[] = [];
      for (let i = 0; i < LIMITE_DE_PENDENTES; i++) {
        const r = await enviar(a);
        expect(r.ok).toBe(true);
        if (r.ok) ids.push(r.id);
      }
      const sexta = await enviar(a);
      expect(sexta).toEqual({ ok: false, motivo: "limite" });
      expect(await linhasDe(a)).toHaveLength(LIMITE_DE_PENDENTES);

      await decidir(ids[0] as string, "recusada");
      const nova = await enviar(a);
      expect(nova.ok).toBe(true);
      expect(await linhasDe(a)).toHaveLength(LIMITE_DE_PENDENTES + 1);
    });

    it("a mesma obra (outra caixa e outros espaços) do mesmo Estudante é duplicada; outro Estudante a propõe sem erro", async () => {
      const a = await novoEstudante();
      const b = await novoEstudante();
      const primeira = await enviarProposta(
        a,
        corpo({ autor: "Autora Única", titulo: "Obra Repetida" }),
        { porta },
      );
      expect(primeira.ok).toBe(true);
      const repetida = await enviarProposta(
        a,
        corpo({ autor: "  autora   ÚNICA ", titulo: "obra  repetida" }),
        { porta },
      );
      expect(repetida).toEqual({ ok: false, motivo: "duplicada" });
      expect(await linhasDe(a)).toHaveLength(1);
      const deOutro = await enviarProposta(
        b,
        corpo({ autor: "Autora Única", titulo: "Obra Repetida" }),
        { porta },
      );
      expect(deOutro.ok).toBe(true);
    });
  });

  describe("falha: nada vaza (canário)", () => {
    it("porta que lança erro com marcador devolve falha; nem resultado, console.error nem registro o carregam", async () => {
      const a = await novoEstudante();
      const console_ = vi.spyOn(console, "error").mockImplementation(() => {});
      const erro = Object.assign(new Error(`${CANARIO_DO_ERRO} ${CANARIO_DO_TEXTO}`), {
        code: "XX000",
        detail: CANARIO_DO_ERRO,
      });
      const r = await enviarProposta(a, corpo({ motivo: CANARIO_DO_TEXTO }), {
        porta: async () => {
          throw erro;
        },
      });
      expect(r).toEqual({ ok: false, motivo: "falha" });
      const saida = JSON.stringify([r, console_.mock.calls]);
      expect(vazou(saida, CANARIO_DO_ERRO)).toBe(false);
      expect(vazou(saida, CANARIO_DO_TEXTO)).toBe(false);
      // controle positivo: o registro existiu e só tem contexto, código e classe
      expect(console_).toHaveBeenCalledTimes(1);
      expect(JSON.parse(String(console_.mock.calls[0]?.[0]))).toEqual({
        contexto: "proposta-enviar",
        codigo: "XX000",
        nome: "Error",
      });
      expect(await linhasDe(a)).toHaveLength(0);
    });

    it("id de Estudante que não é uuid cai em falha sem gravar e sem vazar o valor", async () => {
      const console_ = vi.spyOn(console, "error").mockImplementation(() => {});
      const r = await enviarProposta(`nao-e-uuid-${CANARIO_DO_ERRO}`, corpo(), { porta });
      expect(r).toEqual({ ok: false, motivo: "falha" });
      expect(vazou(JSON.stringify([r, console_.mock.calls]), CANARIO_DO_ERRO)).toBe(false);
    });
  });

  describe("o dono da linha vem do argumento", () => {
    it("um corpo com estudante_id é recusado; a linha gravada é do Estudante do contexto", async () => {
      const a = await novoEstudante();
      const b = await novoEstudante();
      const r = await enviarProposta(a, corpo({ estudante_id: b, estudanteId: b }), { porta });
      expect(r).toMatchObject({ ok: false, motivo: "invalida" });
      expect(await linhasDe(b)).toHaveLength(0);
      const ok = await enviar(a);
      expect(ok.ok).toBe(true);
      expect(await linhasDe(a)).toHaveLength(1);
      expect(await linhasDe(b)).toHaveLength(0);
    });
  });
});
