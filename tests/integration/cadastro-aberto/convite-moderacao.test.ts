import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { eq } from "drizzle-orm";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { obterDb, obterPool } from "@/db/cliente";
import { convite } from "@/db/schema/entrada";
import { usuario } from "@/db/schema/fundacao";
import {
  aceitarConvite,
  ConviteDuplicado,
  convidar,
  conviteAtivo,
  situacaoDoConvite,
} from "@/modules/identidade/convite";
import {
  type BancoDeExecucao,
  criarBancoPreparado,
  removerBancoDeExecucao,
} from "../../support/banco-local";

// Plano 06-29 (ABRE-04, ABRE-05, ABRE-08; AD6-12, AD6-28, AD6-29): o convite sabe da moderação sem mudar o significado de "ativo".
// Banco descartável SÓ deste arquivo (fora do Neon); o módulo roda como `jnf_app`, então o gatilho da 0062 vale de verdade.
// Endereços fictícios (`.invalid`).

const emNeon = () => inject("alvoBanco") === "neon";

type Moderacao = "aguardando_email" | "aguardando_admin" | "aprovada" | "recusada";
const CONVITE_TS = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
  "..",
  "src",
  "modules",
  "identidade",
  "convite.ts",
);
const BASE = "2ec4907";

/** O texto de `conviteAtivo`: da assinatura ao primeiro `}` na coluna 0. */
function corpoDeConviteAtivo(fonte: string): string {
  const i = fonte.indexOf("export async function conviteAtivo(");
  if (i < 0) throw new Error("conviteAtivo não encontrada");
  const f = fonte.indexOf("\n}\n", i);
  if (f < 0) throw new Error("fim de conviteAtivo não encontrado");
  return fonte.slice(i, f + 3);
}

describe.skipIf(emNeon())("Convite e moderação do cadastro aberto (plano 06-29)", () => {
  let banco: BancoDeExecucao | undefined;
  let dono: pg.Client;
  let n = 0;
  const novo = () => `moderacao-${++n}@teste.invalid`;

  /**
   * Convite do cadastro aberto na forma que a aplicação o cria (`pendente`, `aberto`, `aguardando_email`), semeado como DONO do descartável:
   * o insert do cadastro (06-28, migração 0063) tem guardas próprias (chave, tetos) que NÃO são deste plano. Aqui se provam as transições
   * que o MÓDULO faz depois, todas como `jnf_app`, sob o gatilho da 0062.
   */
  async function semearAberto(email: string): Promise<void> {
    await dono.query(`insert into auth."user" (email, role) values ($1, 'estudante')`, [email]);
    await dono.query(
      "insert into admin.convite (email_norm, estado, origem, moderacao) values ($1, 'pendente', 'aberto', 'aguardando_email')",
      [email],
    );
  }
  /** Põe o convite num estado que a aplicação não alcança, como dono do descartável. */
  const forcar = (email: string, moderacao: Moderacao, estado = "pendente") =>
    dono.query(
      "update admin.convite set moderacao = $2, estado = $3, revogado_em = case when $3 = 'revogado' then now() end where email_norm = $1",
      [email, moderacao, estado],
    );
  const linha = async (email: string) =>
    (await obterDb().select().from(convite).where(eq(convite.emailNorm, email)))[0];
  const verificado = async (email: string) =>
    (await obterDb().select().from(usuario).where(eq(usuario.email, email)))[0]?.emailVerified;

  beforeAll(async () => {
    const preparado = await criarBancoPreparado();
    banco = preparado.banco;
    Object.assign(process.env, preparado.env);
    dono = new pg.Client({ connectionString: banco.url });
    await dono.connect();
  }, 120_000);

  afterAll(async () => {
    await obterPool()
      .end()
      .catch(() => {});
    await dono?.end().catch(() => {});
    if (banco) await removerBancoDeExecucao(banco.nome);
  });

  describe("situacaoDoConvite", () => {
    it("inexistente → inativo e fora de análise (controle negativo)", async () => {
      expect(await situacaoDoConvite(novo())).toEqual({ ativo: false, emAnalise: false });
    });

    it("convite do Admin pendente e aceito: ativo, nunca em análise (conviteAtivo igual)", async () => {
      const e = novo();
      await convidar(e, null, { enviar: false });
      expect(await situacaoDoConvite(e)).toEqual({ ativo: true, emAnalise: false });
      expect(await conviteAtivo(e)).toBe(true);
      await aceitarConvite(e);
      expect(await situacaoDoConvite(e)).toEqual({ ativo: true, emAnalise: false });
      expect(await conviteAtivo(e)).toBe(true);
    });

    it.each([
      ["aguardando_email", "pendente", { ativo: true, emAnalise: true }],
      ["aguardando_admin", "pendente", { ativo: true, emAnalise: true }],
      ["aguardando_admin", "aceito", { ativo: true, emAnalise: true }],
      ["aprovada", "pendente", { ativo: true, emAnalise: false }],
      ["aprovada", "aceito", { ativo: true, emAnalise: false }],
      ["recusada", "revogado", { ativo: false, emAnalise: false }],
    ] as const)(
      "aberto/%s com estado %s → %j, e `ativo` bate com conviteAtivo",
      async (mod, estado, esperado) => {
        const e = novo();
        await semearAberto(e);
        await forcar(e, mod, estado);
        expect(await situacaoDoConvite(e)).toEqual(esperado);
        expect(await conviteAtivo(e)).toBe(esperado.ativo);
      },
    );

    it("faz UMA consulta só", async () => {
      const e = novo();
      await semearAberto(e);
      const original = pg.Client.prototype.query;
      const vistas: string[] = [];
      // biome-ignore lint/suspicious/noExplicitAny: espião sobre a assinatura sobrecarregada do pg
      (pg.Client.prototype as any).query = function (this: unknown, ...args: any[]) {
        const t = typeof args[0] === "string" ? args[0] : args[0]?.text;
        if (typeof t === "string") vistas.push(t);
        // biome-ignore lint/suspicious/noExplicitAny: repassa tal e qual
        return (original as any).apply(this, args);
      };
      try {
        await situacaoDoConvite(e);
      } finally {
        pg.Client.prototype.query = original;
      }
      expect(vistas.filter((t) => /admin"\."convite/.test(t))).toHaveLength(1);
      expect(vistas).toHaveLength(1);
    });
  });

  describe("aceitarConvite", () => {
    it("aberto/aguardando_email → aguardando_admin e email_verified (controle: antes era falso)", async () => {
      const e = novo();
      await semearAberto(e);
      expect(await verificado(e)).toBe(false);
      await aceitarConvite(e);
      const l = await linha(e);
      expect(l?.moderacao).toBe("aguardando_admin");
      expect(l?.estado).toBe("aceito");
      expect(l?.origem).toBe("aberto");
      expect(l?.moderadoEm).toBeNull();
      expect(await verificado(e)).toBe(true);
    });

    describe("fila cheia (06-47.1)", () => {
      const semearFila = (qtd: number) =>
        dono.query(
          `insert into admin.convite (email_norm, estado, origem, moderacao, criado_em)
           select 'fila-' || g || '-' || gen_random_uuid() || '@teste.invalid', 'aceito', 'aberto', 'aguardando_admin', now() - interval '3 days'
             from generate_series(1, $1::int) g`,
          [qtd],
        );
      const naFila = async () =>
        Number(
          (
            await dono.query<{ n: string }>(
              "select count(*) n from admin.convite where origem = 'aberto' and moderacao = 'aguardando_admin' and estado in ('pendente', 'aceito')",
            )
          ).rows[0]?.n,
        );
      const limpar = () =>
        dono.query("delete from admin.convite where email_norm like '%@teste.invalid'");

      it("200 na fila: aceitarConvite NÃO lança, o convite fica aguardando_email/aceito e a situação é a mesma (em análise)", async () => {
        await limpar();
        await semearFila(200);
        const e = novo();
        await semearAberto(e);
        await expect(aceitarConvite(e)).resolves.toBeUndefined();
        const l = await linha(e);
        expect(l?.moderacao).toBe("aguardando_email");
        expect(l?.estado).toBe("aceito");
        expect(await naFila()).toBe(200);
        expect(await situacaoDoConvite(e)).toEqual({ ativo: true, emAnalise: true });
        expect(await conviteAtivo(e)).toBe(true);
        // Abriu vaga: a próxima entrada passa o convite para a fila (auto-cura).
        await dono.query(
          "update admin.convite set estado = 'revogado', revogado_em = now() where id = (select id from admin.convite where moderacao = 'aguardando_admin' limit 1)",
        );
        await aceitarConvite(e);
        expect((await linha(e))?.moderacao).toBe("aguardando_admin");
        await limpar();
      });

      it("199 na fila e duas entradas ao mesmo tempo: nenhuma lança e a fila para em 200", async () => {
        await limpar();
        await semearFila(199);
        const a = novo();
        const b = novo();
        await semearAberto(a);
        await semearAberto(b);
        await expect(Promise.all([aceitarConvite(a), aceitarConvite(b)])).resolves.toBeDefined();
        expect(await naFila()).toBe(200);
        await limpar();
      });
    });

    it("chamado de novo não muda nada", async () => {
      const e = novo();
      await semearAberto(e);
      await aceitarConvite(e);
      const antes = await linha(e);
      await aceitarConvite(e);
      expect(await linha(e)).toEqual(antes);
    });

    it("aberto/aprovada não volta para análise; recusada segue recusada", async () => {
      const a = novo();
      await semearAberto(a);
      await forcar(a, "aprovada", "pendente");
      await aceitarConvite(a);
      expect((await linha(a))?.moderacao).toBe("aprovada");
      expect(await verificado(a)).toBe(false); // nada de moderação aconteceu: o usuário não foi tocado

      const r = novo();
      await semearAberto(r);
      await forcar(r, "recusada", "revogado");
      await aceitarConvite(r);
      expect((await linha(r))?.moderacao).toBe("recusada");
      expect((await linha(r))?.estado).toBe("revogado");
      expect(await verificado(r)).toBe(false);
    });

    it("convite do Admin: só o que já fazia (aceito) e email_verified intocado", async () => {
      const e = novo();
      await convidar(e, null, { enviar: false });
      await aceitarConvite(e);
      const l = await linha(e);
      expect(l?.estado).toBe("aceito");
      expect(l?.origem).toBe("admin");
      expect(l?.moderacao).toBe("aprovada");
      expect(await verificado(e)).toBe(false);
    });
  });

  describe("convidar (reconvite)", () => {
    it("aberto recusado, reconvidado pelo Admin → pendente, admin, aprovada", async () => {
      const e = novo();
      await semearAberto(e);
      await forcar(e, "recusada", "revogado");
      expect(await conviteAtivo(e)).toBe(false);
      await convidar(e, null, { enviar: false });
      const l = await linha(e);
      expect(l?.estado).toBe("pendente");
      expect(l?.origem).toBe("admin");
      expect(l?.moderacao).toBe("aprovada");
      expect(await situacaoDoConvite(e)).toEqual({ ativo: true, emAnalise: false });
    });

    it("aberto em análise → ConviteDuplicado, e a linha não muda (controle negativo)", async () => {
      const e = novo();
      await semearAberto(e);
      const antes = await linha(e);
      await expect(convidar(e, null, { enviar: false })).rejects.toBeInstanceOf(ConviteDuplicado);
      expect(await linha(e)).toEqual(antes);
      await aceitarConvite(e);
      await expect(convidar(e, null, { enviar: false })).rejects.toBeInstanceOf(ConviteDuplicado);
      expect((await linha(e))?.origem).toBe("aberto");
    });

    it("convite do Admin revogado e reaberto continua admin/aprovada", async () => {
      const e = novo();
      await convidar(e, null, { enviar: false });
      await forcar(e, "aprovada", "revogado");
      await convidar(e, null, { enviar: false });
      const l = await linha(e);
      expect([l?.estado, l?.origem, l?.moderacao]).toEqual(["pendente", "admin", "aprovada"]);
    });
  });

  describe("conviteAtivo não mudou (T-06-54, AD6-12)", () => {
    const atual = () => readFileSync(CONVITE_TS, "utf8");
    const base = () =>
      execFileSync("git", ["show", `${BASE}:src/modules/identidade/convite.ts`], {
        cwd: path.dirname(CONVITE_TS),
        encoding: "utf8",
      });

    it("o corpo é idêntico ao do commit base", () => {
      const b = corpoDeConviteAtivo(base());
      expect(b.length).toBeGreaterThan(100); // controle positivo: o recorte pegou a função inteira
      expect(corpoDeConviteAtivo(atual())).toBe(b);
    });

    it("controle negativo: uma cópia com um espaço a mais reprova", () => {
      const b = corpoDeConviteAtivo(base());
      const alterada = atual().replace("inArray(convite.estado,", "inArray( convite.estado,");
      expect(corpoDeConviteAtivo(alterada)).not.toBe(b);
    });
  });
});
