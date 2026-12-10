import { randomBytes } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PgDialect } from "drizzle-orm/pg-core";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, inject, it, vi } from "vitest";
import { obterPool } from "@/db/cliente";
import {
  type BancoDeExecucao,
  criarBancoPreparado,
  removerBancoDeExecucao,
} from "../../support/banco-local";
import { comCadastroAberto } from "../../support/cadastro-aberto-e2e";
import { vazaEm } from "../../support/captura-logs";
import { comHumano } from "../../support/humano-de-teste";

// Plano 06-45 (ABRE-09; AD6-16; regra 18; PRIV-04 herdado; T-06-86): o e-mail e o IP de quem pede cadastro NÃO aparecem em registro, mensagem
// de erro nem banco em claro. Pelo CAMINHO REAL (`pedirCadastro`), em banco descartável SÓ deste arquivo (nunca Neon, nunca cofre), com a chave
// ligada só pelo apoio do 06-34 (`comCadastroAberto`, que desfaz e prova). Casos: aceito, repetido, teto da rede, fila cheia, falha de banco
// forçada (na instrução de limite e na instrução principal) e chave fechada. A saída observada é TUDO o que `console.*` recebeu (é o que o
// servidor grava no registro). O banco é varrido tabela por tabela (schemas admin, auth, privado, public): o IP não pode estar em nenhuma, e o
// e-mail só nas tabelas em que ele é o dado do convite (`admin.convite`, `auth.user`, `auth.verification`); `admin.tentativa` guarda só o resumo.
// O que vai ao banco como dado do convite e o texto do e-mail enviado (transporte em arquivo) são por desenho e ficam fora da varredura de registro.
//
// INSTRUMENTO VALIDADO: (1) o detector acha o e-mail plantado em claro, em MAIÚSCULAS, codificado na URL, em JSON escapado, em base64 (três
// alinhamentos) e o IP literal; e NÃO acha texto limpo nem outro e-mail (controle negativo); (2) o detector de banco acha uma linha plantada
// em `admin.tentativa`; (3) três mutantes quebram a defesa de propósito (registro que repete a mensagem do erro, chave de limite em claro, IP
// escrito no registro) e a medição precisa reprovar na violação certa. Endereços só `.invalid`, com marcador único da execução.

vi.mock("server-only", () => ({}));

const cab = vi.hoisted(() => ({ atual: {} as Record<string, string> }));
vi.mock("next/headers", () => ({
  headers: async () => new Headers(cab.atual),
}));

type Modo = "nenhum" | "registro-vaza" | "chave-em-claro" | "ip-no-log";
const mutante = vi.hoisted(() => ({ modo: "nenhum" as Modo }));
const falha = vi.hoisted(() => ({
  modo: "nenhum" as "nenhum" | "limite" | "instrucao",
  email: "",
  ip: "",
}));
const textoDeConsulta = vi.hoisted(() => ({ fn: (_q: unknown): string => "" }));

vi.mock("@/lib/registro", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/registro")>();
  return {
    ...real,
    registrarErro: (contexto: string, erro: unknown) => {
      if (mutante.modo === "registro-vaza") console.error(String((erro as Error)?.message));
      real.registrarErro(contexto, erro);
    },
  };
});

vi.mock("@/modules/identidade/limite", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/modules/identidade/limite")>();
  return {
    ...real,
    ipDe: (c: Pick<Headers, "get">) => {
      const ip = real.ipDe(c);
      if (mutante.modo === "ip-no-log") console.info(`pedido de cadastro vindo de ${ip}`);
      return ip;
    },
  };
});

vi.mock("@/modules/identidade/cadastro-aberto/campos", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/modules/identidade/cadastro-aberto/campos")>();
  return {
    ...real,
    chaveDoCadastroPorEmail: (email: string) =>
      mutante.modo === "chave-em-claro"
        ? `cadastro-email:${email}`
        : real.chaveDoCadastroPorEmail(email),
  };
});

// O banco do núcleo falha de propósito, como o driver falha: mensagem com a consulta e os parâmetros (o e-mail e o IP), `code` na causa.
vi.mock("@/db/cliente", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/db/cliente")>();
  return {
    ...real,
    obterDb: () => {
      const db = real.obterDb();
      if (falha.modo === "nenhum") return db;
      return new Proxy(db, {
        get(alvo, prop, receptor) {
          if (prop !== "execute") return Reflect.get(alvo, prop, receptor);
          return (consulta: unknown) => {
            const texto = textoDeConsulta.fn(consulta);
            const alvoDaFalha =
              (falha.modo === "limite" && texto.includes("admin.tentativa")) ||
              (falha.modo === "instrucao" && texto.includes("insert into admin.convite"));
            if (alvoDaFalha) {
              const causa = Object.assign(
                new Error(`connection to ${falha.ip} for ${falha.email} failed`),
                { code: "08006" },
              );
              throw Object.assign(
                new Error(`Failed query: ${texto}\nparams: ${falha.email},${falha.ip}`, {
                  cause: causa,
                }),
                { query: texto, params: [falha.email, falha.ip] },
              );
            }
            return (alvo as unknown as { execute: (q: unknown) => unknown }).execute(consulta);
          };
        },
      });
    },
  };
});

const emNeon = () => inject("alvoBanco") === "neon";
const DOMINIO = "sem-log.invalid";
const ENVIADO = JSON.stringify({ etapa: "enviado" });
const SCHEMAS = ["admin", "auth", "privado", "public"];
/** Onde o e-mail de quem pede cadastro PODE estar no banco: é o dado do próprio convite, da conta e do link de acesso. */
const PERMITIDAS_PARA_EMAIL = new Set(["admin.convite", "auth.user", "auth.verification"]);

const escaparRegex = (t: string) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** O IP aparece como endereço inteiro (sem dígito ou ponto colado). */
const ipEm = (texto: string, ip: string): boolean =>
  new RegExp(`(?<![\\d.])${escaparRegex(ip)}(?![\\d])`).test(texto);

/** O e-mail em qualquer forma do detector da Fase 5 (caixa, Unicode, URL, escape de JSON, esqueleto) e em base64 (3 alinhamentos) e hex. */
function emailEm(texto: string, email: string): boolean {
  if (vazaEm(texto, email)) return true;
  const hex = Buffer.from(email).toString("hex");
  if (texto.toLowerCase().includes(hex)) return true;
  for (const k of [0, 1, 2]) {
    const codificado = Buffer.from("x".repeat(k) + email).toString("base64");
    const pedaco = codificado.slice([0, 2, 3][k] as number, codificado.length - 3);
    if (pedaco.length >= 8 && texto.includes(pedaco)) return true;
  }
  return false;
}

/** Frases das violações de um texto de saída (vazia = limpo). */
function achados(rotulo: string, texto: string, email: string, ip: string): string[] {
  const v: string[] = [];
  if (emailEm(texto, email)) v.push(`${rotulo}: E-MAIL em claro na saída`);
  if (ipEm(texto, ip)) v.push(`${rotulo}: IP em claro na saída`);
  return v;
}

describe("o detector (instrumento)", () => {
  const email = `w0645-${randomBytes(5).toString("hex")}@${DOMINIO}`;
  const ip = `10.45.${1 + (randomBytes(1)[0] as number)}.${1 + (randomBytes(1)[0] as number)}`;

  it("acha o e-mail plantado em cada forma e o IP literal (controle positivo)", () => {
    const formas: Record<string, string> = {
      claro: `{"contexto":"x","valor":"${email}"}`,
      maiusculas: `erro com ${email.toUpperCase()} no meio`,
      url: `GET /cadastro?email=${encodeURIComponent(email)} 200`,
      json: JSON.stringify(JSON.stringify({ e: email })),
      // 06-47: o registro que serializa com TODOS os caracteres escapados (`\uXXXX`); o controle `json` acima mantém o endereço ASCII.
      escapado: `{"e":"${[...email].map((c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`).join("")}"}`,
      base64a: `token ${Buffer.from(email).toString("base64")} fim`,
      base64b: `token ${Buffer.from(`a${email}`).toString("base64")} fim`,
      base64c: `token ${Buffer.from(`ab${email}`).toString("base64")} fim`,
      hex: `dump ${Buffer.from(email).toString("hex")}`,
    };
    for (const [forma, texto] of Object.entries(formas)) {
      expect(emailEm(texto, email), `forma ${forma}`).toBe(true);
    }
    expect(ipEm(`pedido de ${ip} aceito`, ip)).toBe(true);
    expect(ipEm(`GET /x?ip=${encodeURIComponent(ip)}`, ip)).toBe(true);
  });

  it("não acha texto limpo, outro e-mail nem IP vizinho (controle negativo)", () => {
    const outro = `w0645-${randomBytes(5).toString("hex")}@${DOMINIO}`;
    const limpo = [
      JSON.stringify({ contexto: "pedir-cadastro", codigo: "08006", nome: "Error" }),
      `cadastro-email:${"a".repeat(32)}`,
      `${outro} 192.168.0.1 GET /cadastro 200 12ms`,
    ].join("\n");
    expect(emailEm(limpo, email)).toBe(false);
    expect(ipEm(limpo, ip)).toBe(false);
    expect(ipEm(`ip 1${ip} e ${ip}9`, ip)).toBe(false);
    expect(achados("limpo", limpo, email, ip)).toEqual([]);
    expect(achados("sujo", `${email} ${ip}`, email, ip)).toHaveLength(2);
  });
});

describe.skipIf(emNeon())("cadastro aberto: sem e-mail nem IP em claro (06-45)", () => {
  let banco: BancoDeExecucao | undefined;
  let dono: pg.Client;
  const pasta = mkdtempSync(join(tmpdir(), "jnf-sem-email-em-log-"));
  const saida: string[] = [];
  const espioes: { mockRestore: () => void }[] = [];
  let ipN = 0;
  const marcador = randomBytes(3).toString("hex");
  const novoIp = () => `10.45.${1 + Math.floor(++ipN / 250)}.${(ipN % 250) + 1}`;
  const novoEmail = (p: string) =>
    `w0645-${marcador}-${p}-${randomBytes(4).toString("hex")}@${DOMINIO}`;
  const esperar = () => new Promise((r) => setTimeout(r, 300));

  const formatar = (a: unknown[]) =>
    a.map((x) => (typeof x === "string" ? x : (JSON.stringify(x) ?? String(x)))).join(" ");

  async function limpar() {
    await dono.query("delete from admin.convite where email_norm like $1", [`%@${DOMINIO}`]);
    await dono.query(`delete from auth."user" where email like $1`, [`%@${DOMINIO}`]);
    await dono.query(`delete from auth.verification where identifier like $1`, [`%@${DOMINIO}`]);
    await dono.query(
      "delete from admin.tentativa where chave like 'cadastro-%' or chave like 'pedido-%'",
    );
  }

  /** `pedirCadastro` real; devolve o estado e o que ele lançou (a 404 da chave fechada). */
  async function pedido(email: string, ip: string, rede = true) {
    const { pedirCadastro } = await import("@/modules/identidade/cadastro-aberto/acoes");
    const dados = new FormData();
    dados.set("email", email);
    comHumano(dados, "cadastro");
    cab.atual = rede ? { "x-real-ip": ip } : {};
    saida.length = 0;
    let estado: unknown;
    let lancou = "";
    try {
      estado = await pedirCadastro({ etapa: "email", emailDigitado: "" }, dados);
    } catch (erro) {
      lancou = `${String(erro)} ${JSON.stringify(Object.getOwnPropertyNames(erro as object).map((n) => (erro as Record<string, unknown>)[n]))}`;
    }
    await esperar();
    return { estado, lancou };
  }

  const gravado = async (email: string) =>
    (await dono.query("select 1 from admin.convite where email_norm = $1", [email]))
      .rowCount as number;

  /** Varre o banco todo: o IP em nenhuma tabela; o e-mail só nas tabelas permitidas. */
  async function varrerBanco(email: string, ip: string): Promise<string[]> {
    const v: string[] = [];
    const tabelas = await dono.query<{ nome: string }>(
      `select table_schema || '.' || table_name as nome from information_schema.tables
        where table_type = 'BASE TABLE' and table_schema = any($1) order by 1`,
      [SCHEMAS],
    );
    for (const { nome } of tabelas.rows) {
      const [esquema, tabela] = nome.split(".") as [string, string];
      const linhas = await dono.query<{ t: string }>(
        `select t::text as t from "${esquema}"."${tabela}" t limit 20000`,
      );
      const todo = linhas.rows.map((l) => l.t).join("\n");
      if (ipEm(todo, ip)) v.push(`banco: IP em claro em ${nome}`);
      if (emailEm(todo, email) && !PERMITIDAS_PARA_EMAIL.has(nome)) {
        v.push(`banco: E-MAIL em claro em ${nome}`);
      }
    }
    return v;
  }

  async function chavesDeTentativa(): Promise<string[]> {
    const r = await dono.query<{ chave: string }>(
      "select chave from admin.tentativa where chave like 'cadastro-%'",
    );
    return r.rows.map((l) => l.chave);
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

  /** Todos os casos com a chave ABERTA; devolve só as violações, em frases. Vazia = nada em claro. */
  async function medirComAChave(): Promise<string[]> {
    const { chaveDoCadastroPorEmail, chaveDoCadastroPorRede } = await import(
      "@/modules/identidade/cadastro-aberto/campos"
    );
    const v: string[] = [];
    const exigir = (ok: boolean, frase: string) => {
      if (!ok) v.push(frase);
    };
    const olhar = (rotulo: string, email: string, ip: string, estado: unknown, lancou: string) => {
      v.push(...achados(`${rotulo} (registro)`, saida.join("\n"), email, ip));
      v.push(...achados(`${rotulo} (erro lançado)`, lancou, email, ip));
      // O estado devolvido à página não leva o IP; o e-mail só volta na falha, no campo de digitação (o eco do que a pessoa digitou).
      const corpo = JSON.stringify(estado ?? null);
      if (ipEm(corpo, ip)) v.push(`${rotulo}: IP no estado devolvido`);
      if (corpo !== ENVIADO && !/"emailDigitado"/.test(corpo)) {
        v.push(`${rotulo}: estado inesperado ${corpo}`);
      }
      if (corpo === ENVIADO && emailEm(corpo, email)) v.push(`${rotulo}: E-MAIL no estado enviado`);
    };

    // (1) aceito: controle positivo de que o caso exerce o que diz (grava o convite e a conta).
    await limpar();
    const e1 = novoEmail("aceito");
    const ip1 = novoIp();
    {
      const r = await pedido(e1, ip1);
      exigir(r.estado !== undefined && JSON.stringify(r.estado) === ENVIADO, "aceito: estado");
      exigir((await gravado(e1)) === 1, "aceito: controle positivo falhou (convite não gravado)");
      olhar("aceito", e1, ip1, r.estado, r.lancou);
      // Resumo esperado em `admin.tentativa`: as duas chaves existem, em forma de resumo, e nenhuma carrega o e-mail nem o IP.
      const chaves = await chavesDeTentativa();
      exigir(chaves.includes(chaveDoCadastroPorRede(ip1)), "tentativa: falta o resumo da rede");
      exigir(chaves.includes(chaveDoCadastroPorEmail(e1)), "tentativa: falta o resumo do e-mail");
      for (const c of chaves) {
        exigir(
          /^cadastro-(ip|email):[0-9a-f]{32}$/.test(c),
          `tentativa: chave fora do resumo (${c.slice(0, 14)}...)`,
        );
        v.push(...achados("tentativa (chave)", c, e1, ip1));
      }
    }

    // (2) repetido: o mesmo e-mail de outra rede; a conta já existe.
    {
      const ip2 = novoIp();
      const r = await pedido(e1, ip2);
      exigir(JSON.stringify(r.estado) === ENVIADO, "repetido: estado");
      exigir((await gravado(e1)) === 1, "repetido: criou segundo convite");
      olhar("repetido", e1, ip2, r.estado, r.lancou);
    }

    // (2b) o banco inteiro, com o e-mail aceito e o IP dele ainda gravados como resumo.
    v.push(...(await varrerBanco(e1, ip1)));

    // (3) teto da rede: 4 e-mails da mesma rede; o 4º é recusado e não grava.
    {
      const ip3 = novoIp();
      let ultimo = "";
      for (let i = 1; i <= 4; i++) {
        const e = novoEmail(`teto${i}`);
        const r = await pedido(e, ip3);
        olhar(`teto ${i}º`, e, ip3, r.estado, r.lancou);
        if (i === 4) {
          ultimo = e;
          exigir((await gravado(e)) === 0, "teto: o 4º gravou (controle positivo do teto falhou)");
        }
      }
      exigir(ultimo !== "", "teto: sem 4º pedido");
    }

    // (4) fila cheia: 200 em `aguardando_admin`; o pedido seguinte não grava.
    await limpar();
    {
      await semearFila(200);
      const e = novoEmail("fila");
      const ip = novoIp();
      const r = await pedido(e, ip);
      exigir(JSON.stringify(r.estado) === ENVIADO, "fila cheia: estado");
      exigir((await gravado(e)) === 0, "fila cheia: gravou (controle positivo da fila falhou)");
      olhar("fila cheia", e, ip, r.estado, r.lancou);
    }
    await limpar();

    // (5) falha de banco forçada, nas duas instruções. A mensagem do erro carrega o e-mail e o IP; o registro leva só o código.
    for (const modo of ["limite", "instrucao"] as const) {
      const e = novoEmail(`falha-${modo}`);
      const ip = novoIp();
      falha.modo = modo;
      falha.email = e;
      falha.ip = ip;
      let r: Awaited<ReturnType<typeof pedido>>;
      try {
        r = await pedido(e, ip);
      } finally {
        falha.modo = "nenhum";
      }
      const registro = saida.join("\n");
      exigir(
        /"contexto":"(pedir-cadastro|cadastrar)".*"codigo":"08006"/.test(registro),
        `falha ${modo}: controle positivo falhou (o código do erro não foi registrado): ${registro.slice(0, 120)}`,
      );
      olhar(`falha ${modo}`, e, ip, r.estado, r.lancou);
      // Na falha de limite o estado é o erro de infraestrutura, do mesmo desenho do `/entrar`.
      if (modo === "limite") {
        exigir(
          (r.estado as { erro?: string } | undefined)?.erro === "falha",
          "falha limite: estado devolvido não é a falha de infraestrutura",
        );
      }
    }

    await limpar();
    return v;
  }

  /** A chave FECHADA: `notFound()`, sem registro e sem gravar nada. */
  async function medirComAChaveFechada(): Promise<string[]> {
    const v: string[] = [];
    await limpar();
    const e = novoEmail("fechada");
    const ip = novoIp();
    const r = await pedido(e, ip);
    if (r.lancou === "")
      v.push("chave fechada: não lançou a 404 (controle positivo do caso falhou)");
    v.push(...achados("chave fechada (registro)", saida.join("\n"), e, ip));
    v.push(...achados("chave fechada (erro lançado)", r.lancou, e, ip));
    if ((await gravado(e)) !== 0) v.push("chave fechada: gravou convite");
    const chaves = await chavesDeTentativa();
    if (chaves.length !== 0) v.push(`chave fechada: gravou ${chaves.length} chave(s) de tentativa`);
    v.push(...(await varrerBanco(e, ip)));
    return v;
  }

  const comAChave = (): Promise<string[]> =>
    comCadastroAberto(async () => medirComAChave(), { urlDoDono: banco?.url });

  beforeAll(async () => {
    const preparado = await criarBancoPreparado();
    banco = preparado.banco;
    Object.assign(process.env, preparado.env);
    process.env.BETTER_AUTH_SECRET = randomBytes(32).toString("hex");
    process.env.MAIL_TRANSPORT = "arquivo";
    process.env.MAIL_DIR = pasta;
    process.env.APP_URL = "http://localhost:3999";
    textoDeConsulta.fn = (q) => {
      try {
        return new PgDialect().sqlToQuery(q as never).sql;
      } catch {
        return "";
      }
    };
    dono = new pg.Client({ connectionString: banco.url });
    await dono.connect();
    for (const metodo of ["log", "info", "warn", "error", "debug"] as const) {
      espioes.push(
        vi.spyOn(console, metodo).mockImplementation((...a: unknown[]) => {
          saida.push(formatar(a));
        }),
      );
    }
  }, 120_000);

  afterAll(async () => {
    mutante.modo = "nenhum";
    falha.modo = "nenhum";
    for (const e of espioes) e.mockRestore();
    await obterPool()
      .end()
      .catch(() => {});
    await dono?.end().catch(() => {});
    if (banco) await removerBancoDeExecucao(banco.nome);
  });

  it("aceito, repetido, teto, fila cheia e falha de banco: nenhum e-mail nem IP em registro, erro ou banco", async () => {
    mutante.modo = "nenhum";
    expect(await comAChave()).toEqual([]);
  }, 300_000);

  it("chave fechada: a 404 não registra nem grava, e o banco não tem o e-mail nem o IP", async () => {
    mutante.modo = "nenhum";
    expect(await medirComAChaveFechada()).toEqual([]);
  }, 120_000);

  it("controle positivo do banco: uma chave de tentativa plantada com o e-mail é achada pela mesma varredura", async () => {
    await limpar();
    const e = novoEmail("plantado");
    const ip = novoIp();
    await dono.query(
      "insert into admin.tentativa (chave, janela_inicio, contagem) values ($1, now(), 1)",
      [`cadastro-email:${e}`],
    );
    await dono.query(
      "insert into admin.tentativa (chave, janela_inicio, contagem) values ($1, now(), 1)",
      [`cadastro-ip:${ip}`],
    );
    try {
      const achado = await varrerBanco(e, ip);
      expect(achado).toContain("banco: E-MAIL em claro em admin.tentativa");
      expect(achado).toContain("banco: IP em claro em admin.tentativa");
    } finally {
      await limpar();
    }
  }, 60_000);

  const mutantes: { modo: Modo; esperado: RegExp[] }[] = [
    {
      modo: "registro-vaza",
      esperado: [/^falha (limite|instrucao) \(registro\): E-MAIL em claro/],
    },
    {
      modo: "chave-em-claro",
      esperado: [/^tentativa: chave fora do resumo/, /^banco: E-MAIL em claro em admin\.tentativa/],
    },
    { modo: "ip-no-log", esperado: [/^aceito \(registro\): IP em claro/] },
  ];

  for (const { modo, esperado } of mutantes) {
    it(`controle negativo (${modo}): quebrar a defesa de propósito faz a medição reprovar`, async () => {
      mutante.modo = modo;
      try {
        const encontrados = await comAChave();
        expect(encontrados.length).toBeGreaterThan(0);
        for (const re of esperado) {
          expect(
            encontrados.some((a) => re.test(a)),
            `${modo}: esperava achado ${re}; achados: ${encontrados.join(" | ")}`,
          ).toBe(true);
        }
      } finally {
        mutante.modo = "nenhum";
      }
    }, 300_000);
  }
});
