import { randomBytes } from "node:crypto";
import { mkdtempSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import pg from "pg";
import { afterAll, afterEach, beforeAll, describe, expect, inject, it, vi } from "vitest";
import { obterDb, obterPool } from "@/db/cliente";
import { convite } from "@/db/schema/entrada";
import { usuario } from "@/db/schema/fundacao";
import {
  type BancoDeExecucao,
  criarBancoPreparado,
  removerBancoDeExecucao,
} from "../../support/banco-local";
import { vazaEm } from "../../support/captura-logs";

vi.mock("server-only", () => ({}));

// Plano 06-33 (ABRE-04, ABRE-06, ABRE-07, ABRE-08; AD6-24; T-06-61 a T-06-63): `cadastrar` pela porta real da aplicação (`jnf_app`, então o
// gatilho 0063 vale), em banco descartável SÓ deste arquivo (fora do Neon). Regra 17: a chave é ligada como DONO e desligada em `finally`.
// Semeia como dono (o gatilho só limita os papéis da aplicação). Transporte de e-mail em arquivo: nenhum e-mail real. Endereços fictícios.

const emNeon = () => inject("alvoBanco") === "neon";
const DOMINIO = "cadastro.invalid";

describe.skipIf(emNeon())("cadastrar: o núcleo do cadastro aberto (06-33)", () => {
  let banco: BancoDeExecucao | undefined;
  let dono: pg.Client;
  const pasta = mkdtempSync(join(tmpdir(), "jnf-cadastrar-"));
  let ipN = 0;
  const novoIp = () => `10.33.${Math.floor(++ipN / 250)}.${(ipN % 250) + 1}`;
  const novoEmail = (p = "pessoa") => `${p}-${randomBytes(5).toString("hex")}@${DOMINIO}`;
  const cabecalhos = (ip = novoIp()) => new Headers({ "x-real-ip": ip });
  const emails = () => readdirSync(pasta).filter((n) => !n.endsWith(".parcial")).length;

  async function cadastrarModulo(email: string, ip?: string): Promise<unknown> {
    const { cadastrar } = await import("@/modules/identidade/cadastro-aberto/cadastrar");
    const r = await cadastrar(email, cabecalhos(ip));
    await new Promise((res) => setTimeout(res, 250)); // o que roda depois da resposta (waitUntil)
    return r;
  }

  async function comChave<T>(corpo: () => Promise<T>): Promise<T> {
    await dono.query(
      "update admin.cadastro_aberto_config set aberto = true, texto_juridico_liberado = true",
    );
    try {
      return await corpo();
    } finally {
      await dono.query(
        "update admin.cadastro_aberto_config set aberto = false, texto_juridico_liberado = false",
      );
    }
  }

  const conviteDe = async (e: string) =>
    (await obterDb().select().from(convite).where(eq(convite.emailNorm, e)))[0];
  const usuarioDe = async (e: string) =>
    (await obterDb().select().from(usuario).where(eq(usuario.email, e)))[0];
  const nadaGravado = async (e: string) => {
    expect(await conviteDe(e)).toBeUndefined();
    expect(await usuarioDe(e)).toBeUndefined();
  };
  const limparSemeados = async () => {
    await dono.query("delete from admin.convite where email_norm like 'sem-%'");
    await dono.query("delete from auth.\"user\" where email like 'sem-%'");
  };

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

  afterEach(async () => {
    await dono.query(
      "update admin.cadastro_aberto_config set aberto = false, texto_juridico_liberado = false",
    );
    await limparSemeados();
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    await obterPool()
      .end()
      .catch(() => {});
    await dono?.end().catch(() => {});
    if (banco) await removerBancoDeExecucao(banco.nome);
  });

  it("chave aberta, e-mail novo: convite aberto/aguardando_email, usuário estudante, um e-mail de entrada", async () => {
    const e = novoEmail();
    const antes = emails();
    await comChave(async () => {
      expect(await cadastrarModulo(e)).toBeUndefined();
    });
    const c = await conviteDe(e);
    expect(c).toMatchObject({
      origem: "aberto",
      moderacao: "aguardando_email",
      estado: "pendente",
      criadoPor: null,
    });
    expect((await usuarioDe(e))?.role).toBe("estudante");
    expect(emails() - antes).toBe(1);
  });

  it("controle negativo: chave fechada, nada gravado e nenhum e-mail (inclusive e-mail já cadastrado)", async () => {
    const e = novoEmail();
    const jaTem = novoEmail("existente");
    await dono.query(`insert into auth."user" (email, role) values ($1, 'estudante')`, [jaTem]);
    const antes = emails();
    expect(await cadastrarModulo(e)).toBeUndefined();
    expect(await cadastrarModulo(jaTem)).toBeUndefined();
    await nadaGravado(e);
    expect(await conviteDe(jaTem)).toBeUndefined();
    expect(emails() - antes).toBe(0);
  });

  it("e-mail com convite do Admin ativo: nenhum convite novo, origem segue admin, o e-mail de entrada sai", async () => {
    const { convidar } = await import("@/modules/identidade/convite");
    const e = novoEmail("admin-convidou");
    await convidar(e, null, { enviar: false });
    const antes = emails();
    await comChave(async () => {
      expect(await cadastrarModulo(e)).toBeUndefined();
    });
    const c = await conviteDe(e);
    expect(c).toMatchObject({ origem: "admin", moderacao: "aprovada", estado: "pendente" });
    expect(emails() - antes).toBe(1);
  });

  it("e-mail de usuário admin sem convite: nada gravado, nenhum e-mail, papel intacto (ABRE-08)", async () => {
    const e = novoEmail("admin-sem-convite");
    await dono.query(`insert into auth."user" (email, role) values ($1, 'admin')`, [e]);
    const antes = emails();
    await comChave(async () => {
      expect(await cadastrarModulo(e)).toBeUndefined();
    });
    expect(await conviteDe(e)).toBeUndefined();
    expect((await usuarioDe(e))?.role).toBe("admin");
    expect(emails() - antes).toBe(0);
  });

  it("e-mail de estudante existente sem convite: nenhum convite criado, nenhum e-mail (não toma conta)", async () => {
    const e = novoEmail("estudante-sem-convite");
    await dono.query(`insert into auth."user" (email, role) values ($1, 'estudante')`, [e]);
    const antes = emails();
    await comChave(async () => {
      expect(await cadastrarModulo(e)).toBeUndefined();
    });
    expect(await conviteDe(e)).toBeUndefined();
    expect(emails() - antes).toBe(0);
  });

  it("convite recusado (revogado): continua recusado, sem e-mail", async () => {
    const e = novoEmail("recusado");
    await comChave(async () => {
      await cadastrarModulo(e);
    });
    await dono.query(
      "update admin.convite set estado = 'revogado', moderacao = 'recusada', revogado_em = now() where email_norm = $1",
      [e],
    );
    const antes = emails();
    await comChave(async () => {
      expect(await cadastrarModulo(e)).toBeUndefined();
    });
    expect(await conviteDe(e)).toMatchObject({ estado: "revogado", moderacao: "recusada" });
    expect(emails() - antes).toBe(0);
  });

  it("4º pedido do mesmo e-mail em 10 minutos: nada novo e nenhum e-mail (controle positivo: os três primeiros enviam)", async () => {
    const e = novoEmail("limite-email");
    await comChave(async () => {
      for (let i = 0; i < 3; i++) {
        const antes = emails();
        await cadastrarModulo(e);
        expect(emails() - antes).toBe(1);
      }
      const antes = emails();
      expect(await cadastrarModulo(e)).toBeUndefined();
      expect(emails() - antes).toBe(0);
    });
  });

  it("4º pedido da mesma rede no dia: o endereço novo não grava nem recebe e-mail (controle positivo: os três primeiros gravam)", async () => {
    const ip = novoIp();
    const lote = [novoEmail("rede"), novoEmail("rede"), novoEmail("rede"), novoEmail("rede")];
    await comChave(async () => {
      for (const e of lote.slice(0, 3)) {
        await cadastrarModulo(e, ip);
        expect(await conviteDe(e)).toBeDefined();
      }
      const antes = emails();
      expect(await cadastrarModulo(lote[3] as string, ip)).toBeUndefined();
      await nadaGravado(lote[3] as string);
      expect(emails() - antes).toBe(0);
    });
  });

  it("teto diário (50 semeados): nada gravado, nenhum e-mail; com 49 ainda grava (controle positivo)", async () => {
    const semear = (n: number) =>
      dono.query(
        `insert into admin.convite (email_norm, estado, origem, moderacao)
         select 'sem-' || g || '-' || gen_random_uuid() || '@${DOMINIO}', 'pendente', 'aberto', 'aguardando_email'
           from generate_series(1, $1::int) g`,
        [n],
      );
    await comChave(async () => {
      // Testes anteriores já criaram convites abertos hoje: completa até 49 pela contagem real do dia de Brasília.
      const hoje = await dono.query(
        `select count(*)::int as n from admin.convite
          where origem = 'aberto'
            and criado_em >= date_trunc('day', now() at time zone 'America/Sao_Paulo') at time zone 'America/Sao_Paulo'`,
      );
      await semear(49 - Number(hoje.rows[0].n));
      const dentro = novoEmail("teto-dentro");
      await cadastrarModulo(dentro);
      expect(await conviteDe(dentro)).toBeDefined(); // o 50º ainda entra
      const fora = novoEmail("teto-fora");
      const antes = emails();
      expect(await cadastrarModulo(fora)).toBeUndefined();
      await nadaGravado(fora);
      expect(emails() - antes).toBe(0);
    });
  });

  it("fila cheia (200 aguardando_admin, de dias atrás): nada gravado, nenhum e-mail", async () => {
    await comChave(async () => {
      await dono.query(
        `insert into admin.convite (email_norm, estado, origem, moderacao, criado_em)
         select 'sem-' || g || '-' || gen_random_uuid() || '@${DOMINIO}', 'pendente', 'aberto', 'aguardando_email', now() - interval '3 days'
           from generate_series(1, 200) g`,
      );
      await dono.query(
        "update admin.convite set moderacao = 'aguardando_admin' where email_norm like 'sem-%' and origem = 'aberto'",
      );
      const e = novoEmail("fila-cheia");
      const antes = emails();
      expect(await cadastrarModulo(e)).toBeUndefined();
      await nadaGravado(e);
      expect(emails() - antes).toBe(0);
    });
  });

  it("a resposta é a mesma em todos os casos: nunca lança, nunca devolve nada, e o e-mail digitado não aparece no registro", async () => {
    const { convidar } = await import("@/modules/identidade/convite");
    const registros: string[] = [];
    for (const canal of ["error", "log", "warn", "info"] as const) {
      vi.spyOn(console, canal).mockImplementation((...a: unknown[]) => {
        registros.push(JSON.stringify(a));
      });
    }
    const novo = novoEmail("resposta-novo");
    const admin = novoEmail("resposta-admin");
    await dono.query(`insert into auth."user" (email, role) values ($1, 'admin')`, [admin]);
    const existente = novoEmail("resposta-existente");
    await convidar(existente, null, { enviar: false });
    const fechada = novoEmail("resposta-fechada");
    const respostas: unknown[] = [];
    respostas.push(await cadastrarModulo(fechada));
    await comChave(async () => {
      respostas.push(await cadastrarModulo(novo));
      respostas.push(await cadastrarModulo(existente));
      respostas.push(await cadastrarModulo(admin));
    });
    expect(respostas).toHaveLength(4);
    for (const r of respostas) expect(r).toBeUndefined();
    const tudo = registros.join("\n");
    for (const e of [novo, admin, existente, fechada]) {
      expect(vazaEm(tudo, e.split("@")[0] as string), `registro: ${e}`).toBe(false);
    }
  });

  it("falha do banco com código desconhecido: não lança, não grava, registra só o código", async () => {
    const registros: string[] = [];
    vi.spyOn(console, "error").mockImplementation((...a: unknown[]) => {
      registros.push(JSON.stringify(a));
    });
    const e = novoEmail("falha-banco");
    // Estraga a função da chave só para esta chamada: `admin.cadastro_aberto()` é falsa com a chave fechada, então a instrução é aceita
    // sem criar nada; o caso de código desconhecido é provado trocando o executor.
    const bd = await import("@/db/cliente");
    const real = bd.obterDb();
    const original = real.execute.bind(real);
    let disparou = false;
    vi.spyOn(real, "execute").mockImplementation(((consulta: unknown) => {
      if (!disparou && /admin\.convite/.test(JSON.stringify(consulta))) {
        disparou = true;
        return Promise.reject(
          Object.assign(new Error("texto que nao pode vazar"), { code: "XX000" }),
        );
      }
      return (original as (c: unknown) => unknown)(consulta);
    }) as unknown as typeof real.execute);
    await comChave(async () => {
      expect(await cadastrarModulo(e)).toBeUndefined();
    });
    expect(disparou).toBe(true);
    await nadaGravado(e);
    const tudo = registros.join("\n");
    expect(tudo).toContain("XX000");
    expect(tudo).not.toContain("texto que nao pode vazar");
  });

  // Contagem de operações (a prova completa é do 06-38): "novo" e "teto" fazem o mesmo trabalho antes da resposta.
  it("novo e teto estourado: a mesma sequência de operações antes da resposta; a recusa só acrescenta a limpeza de depois", async () => {
    const original = pg.Client.prototype.query;
    let registro: string[] | null = null;
    const rotulo = (texto0: string): string => {
      const texto = texto0.replace(/\s+/g, " ").trim();
      const verbo = /^(select|insert into|delete from|update|begin|commit|rollback|with)/i.exec(
        texto,
      )?.[1];
      const tabela = /"(\w+)"\."(\w+)"/.exec(texto);
      return `${(verbo ?? texto.slice(0, 12)).toLowerCase()} ${tabela ? `${tabela[1]}.${tabela[2]}` : ""}`.trim();
    };
    // biome-ignore lint/suspicious/noExplicitAny: espião sobre a assinatura sobrecarregada do pg
    (pg.Client.prototype as any).query = function (this: unknown, ...args: any[]) {
      const t = typeof args[0] === "string" ? args[0] : args[0]?.text;
      if (registro && typeof t === "string") registro.push(rotulo(t));
      // biome-ignore lint/suspicious/noExplicitAny: repassa tal e qual
      return (original as any).apply(this, args);
    };
    const operacoes = async (email: string): Promise<string[]> => {
      const { cadastrar } = await import("@/modules/identidade/cadastro-aberto/cadastrar");
      registro = [];
      await cadastrar(email, cabecalhos());
      await new Promise((r) => setTimeout(r, 300));
      const visto = registro;
      registro = null;
      return visto;
    };
    try {
      await comChave(async () => {
        const doNovo = await operacoes(novoEmail("ops-novo"));
        await dono.query(
          `insert into admin.convite (email_norm, estado, origem, moderacao)
           select 'sem-' || g || '-' || gen_random_uuid() || '@${DOMINIO}', 'pendente', 'aberto', 'aguardando_email'
             from generate_series(1, 50) g`,
        );
        const doTeto = await operacoes(novoEmail("ops-teto"));
        // Controle positivo: o instrumento enxerga as operações (2 limites, a instrução única, o acesso).
        expect(doNovo.length).toBeGreaterThanOrEqual(8);
        expect(doNovo.slice(0, 3).map((o) => o.split(" ")[0])).toEqual([
          "insert",
          "insert",
          "with",
        ]);
        expect(doTeto.slice(0, doNovo.length)).toEqual(doNovo);
        expect(doTeto.slice(doNovo.length)).toEqual(["delete from auth.verification"]);
      });
    } finally {
      pg.Client.prototype.query = original;
    }
  });
});
