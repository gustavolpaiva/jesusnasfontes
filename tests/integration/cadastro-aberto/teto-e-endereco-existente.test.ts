import { randomBytes } from "node:crypto";
import { mkdtempSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, inject, it, vi } from "vitest";
import { obterPool } from "@/db/cliente";
import {
  type BancoDeExecucao,
  criarBancoPreparado,
  removerBancoDeExecucao,
} from "../../support/banco-local";
import { comCadastroAberto } from "../../support/cadastro-aberto-e2e";
import { comHumano } from "../../support/humano-de-teste";

// 06-47 (achado MEDIA do Codex, fatia banco-cadastro r2): com a chave aberta e o teto do dia ou o da fila atingido, o pedido para um
// endereço que JÁ tem usuário e convite ativo não passava pelo gatilho da 0063 (o insert nem acontece) e `darAcesso` enviava e-mail.
// AD6-24: o teto recusa também o endereço existente, sem enviar nada, com a mesma resposta. Banco descartável só deste arquivo; `.invalid`.

vi.mock("server-only", () => ({}));

const cab = vi.hoisted(() => ({ atual: {} as Record<string, string> }));
vi.mock("next/headers", () => ({
  headers: async () => new Headers(cab.atual),
}));

const emNeon = () => inject("alvoBanco") === "neon";
const DOMINIO = "teto-existente.invalid";
const ENVIADO = JSON.stringify({ etapa: "enviado" });

describe.skipIf(emNeon())("cadastro aberto: teto atingido e endereço que já existe (06-47)", () => {
  let banco: BancoDeExecucao | undefined;
  let dono: pg.Client;
  const pasta = mkdtempSync(join(tmpdir(), "jnf-teto-existente-"));
  let ipN = 0;
  const novoIp = () => `10.47.0.${++ipN}`;
  const novoEmail = (p: string) => `${p}-${randomBytes(5).toString("hex")}@${DOMINIO}`;
  const emails = () => readdirSync(pasta).filter((n) => !n.endsWith(".parcial")).length;
  const esperar = () => new Promise((r) => setTimeout(r, 300));

  async function limpar() {
    await dono.query("delete from admin.convite where email_norm like $1", [`%@${DOMINIO}`]);
    await dono.query(`delete from auth."user" where email like $1`, [`%@${DOMINIO}`]);
    await dono.query("delete from admin.tentativa where chave like 'cadastro-%'");
  }

  /** Estudante já cadastrado, com convite do Admin ativo (aceito e aprovado): o caso do achado. */
  async function semearExistente(email: string) {
    await dono.query(
      `insert into admin.convite (email_norm, estado, origem, moderacao) values ($1, 'pendente', 'admin', 'aprovada')`,
      [email],
    );
    await dono.query(`insert into auth."user" (email, role) values ($1, 'estudante')`, [email]);
  }

  async function semearDia(n: number) {
    await dono.query(
      `insert into admin.convite (email_norm, estado, origem, moderacao)
       select 'sem-' || g || '-' || gen_random_uuid() || '@${DOMINIO}', 'pendente', 'aberto', 'aguardando_email'
         from generate_series(1, $1::int) g`,
      [n],
    );
  }

  async function semearFila(n: number) {
    await dono.query(
      `insert into admin.convite (email_norm, estado, origem, moderacao, criado_em)
       select 'sem-' || g || '-' || gen_random_uuid() || '@${DOMINIO}', 'pendente', 'aberto', 'aguardando_email', now() - interval '3 days'
         from generate_series(1, $1::int) g`,
      [n],
    );
    await dono.query(
      `update admin.convite set moderacao = 'aguardando_admin' where email_norm like 'sem-%@${DOMINIO}'`,
    );
  }

  async function pedir(email: string): Promise<{ estado: string; enviou: number }> {
    const { pedirCadastro } = await import("@/modules/identidade/cadastro-aberto/acoes");
    const dados = new FormData();
    dados.set("email", email);
    comHumano(dados, "cadastro");
    cab.atual = { "x-real-ip": novoIp() };
    const antes = emails();
    const estado = await pedirCadastro({ etapa: "email", emailDigitado: "" }, dados);
    await esperar();
    return { estado: JSON.stringify(estado), enviou: emails() - antes };
  }

  beforeAll(async () => {
    const preparado = await criarBancoPreparado();
    banco = preparado.banco;
    Object.assign(process.env, preparado.env);
    process.env.BETTER_AUTH_SECRET = randomBytes(32).toString("hex");
    process.env.MAIL_TRANSPORT = "arquivo";
    process.env.MAIL_DIR = pasta;
    process.env.APP_URL = "http://localhost:3999";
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

  const medir = (): Promise<string[]> =>
    comCadastroAberto(
      async () => {
        const v: string[] = [];
        // Controle positivo: sem teto atingido, o endereço existente recebe o acesso normal.
        await limpar();
        const livre = novoEmail("livre");
        await semearExistente(livre);
        const p0 = await pedir(livre);
        if (p0.estado !== ENVIADO || p0.enviou < 1) {
          v.push(`controle positivo: estado ${p0.estado}, enviou ${p0.enviou}`);
        }
        // Teto do dia atingido (50 do dia de Brasília): o endereço existente não recebe e-mail, com o mesmo estado.
        await limpar();
        const dia = novoEmail("dia");
        await semearExistente(dia);
        await semearDia(50);
        const p1 = await pedir(dia);
        if (p1.estado !== ENVIADO) v.push(`teto do dia: estado ${p1.estado}`);
        if (p1.enviou !== 0)
          v.push(`teto do dia: ENVIOU ${p1.enviou} e-mail(s) ao endereço existente`);
        // Fila cheia (200 em aguardando_admin).
        await limpar();
        const fila = novoEmail("fila");
        await semearExistente(fila);
        await semearFila(200);
        const p2 = await pedir(fila);
        if (p2.estado !== ENVIADO) v.push(`fila cheia: estado ${p2.estado}`);
        if (p2.enviou !== 0)
          v.push(`fila cheia: ENVIOU ${p2.enviou} e-mail(s) ao endereço existente`);
        await limpar();
        return v;
      },
      { urlDoDono: banco?.url },
    );

  it("teto do dia e fila cheia recusam também o endereço que já existe, sem e-mail e com o mesmo estado", async () => {
    expect(await medir()).toEqual([]);
  }, 300_000);
});
