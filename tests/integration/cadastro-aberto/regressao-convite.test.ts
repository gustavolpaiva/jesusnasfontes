import { createHmac, randomBytes } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, inject, it, vi } from "vitest";
import { obterPool } from "@/db/cliente";
import { revogarConviteNucleo } from "@/modules/convites/operacoes";
import {
  aceitarConvite,
  ConviteDuplicado,
  convidar,
  conviteAtivo,
  situacaoDoConvite,
} from "@/modules/identidade/convite";
import { VERSAO_AVISO } from "@/modules/privacidade/aviso";
import { gravarConsentimento } from "@/modules/privacidade/consentimento";
import {
  type BancoDeExecucao,
  criarBancoPreparado,
  removerBancoDeExecucao,
} from "../../support/banco-local";
import { comCadastroAberto } from "../../support/cadastro-aberto-e2e";
import { comHumano } from "../../support/humano-de-teste";

// Plano 06-40, parte 1 (ABRE-08; AD6-12, AD6-15, AD6-30; T-06-77): o convite do Admin segue IGUAL depois da fase, e o cadastro aberto
// nunca produz Admin nem mexe em convite ou conta que já existe. Banco descartável SÓ deste arquivo (nunca Neon, nunca cofre), a chave
// do cadastro ligada pelo apoio do 06-34 (`comCadastroAberto`, desfeita e provada no `finally`). Endereços só `.invalid`; e-mail em arquivo.
//
// Parte A, o convite do Admin com a chave FECHADA e ABERTA: nasce `admin`/`aprovada`, `situacaoDoConvite` = {ativo, fora de análise};
// entra pelo CÓDIGO (`entrarComCodigo`) e pelo LINK (`confirmarEntrada`) pela porta real e sem passar por análise; `aceitarConvite` não muda
// `moderacao` nem `email_verified`; a guarda `exigirSessao` manda ao consentimento e, depois do aceite, devolve a sessão; revogar derruba a
// sessão. Parte B, o cadastro sobre e-mail de Admin com convite, de Admin sem convite e de Estudante convidado: nada muda; no fim, zero
// usuários `admin` com convite `aberto`.
//
// INSTRUMENTO VALIDADO: a medição inteira vira uma lista de violações (`violacoes`); o caso feliz exige lista VAZIA e cada mutante, que
// QUEBRA A GARANTIA DE PROPÓSITO, exige a violação certa: (a) o convite do Admin nasce `aberto`/`aguardando_email` · (b) o convite do Admin
// nasce em análise do Admin · (c) o cadastro "promove" um Estudante convidado a `admin` · (d) o cadastro reescreve a origem do convite do Admin
// · (e) existe um Admin com convite `aberto` (a consulta final). Controles positivos: o cadastro novo grava `aberto` (a chave estava aberta), e a
// conta do cadastro aberto, ao entrar, é mandada à tela de espera (a guarda enxerga análise quando há).

vi.mock("server-only", () => ({}));

const cab = vi.hoisted(() => ({
  atual: {} as Record<string, string>,
  jarro: new Map<string, string>(),
}));
vi.mock("next/headers", () => ({
  headers: async () => new Headers(cab.atual),
  cookies: async () => ({
    getAll: () => [...cab.jarro].map(([name, value]) => ({ name, value })),
    get: (n: string) => (cab.jarro.has(n) ? { name: n, value: cab.jarro.get(n) } : undefined),
    set: (n: string, v: string) => {
      cab.jarro.set(n, v);
    },
    delete: (n: string) => {
      cab.jarro.delete(n);
    },
  }),
}));
vi.mock("next/navigation", () => ({
  redirect: (destino: string) => {
    throw new Error(`REDIRECT:${destino}`);
  },
  notFound: () => {
    throw new Error("NOT_FOUND");
  },
}));

type Modo =
  | "nenhum"
  | "convite-aberto"
  | "convite-em-analise"
  | "cadastro-promove"
  | "cadastro-troca-origem"
  | "admin-aberto";
const mutante = vi.hoisted(() => ({ modo: "nenhum" as Modo }));

const emNeon = () => inject("alvoBanco") === "neon";
const DOMINIO = "regressao.invalid";

describe.skipIf(emNeon())("cadastro aberto: o convite do Admin não muda (06-40)", () => {
  let banco: BancoDeExecucao | undefined;
  let dono: pg.Client;
  const pasta = mkdtempSync(join(tmpdir(), "jnf-regressao-convite-"));
  let ipN = 0;
  const novoIp = () => `10.40.${Math.floor(++ipN / 250)}.${(ipN % 250) + 1}`;
  const novoEmail = (p: string) => `${p}-${randomBytes(5).toString("hex")}@${DOMINIO}`;
  const esperar = () => new Promise((r) => setTimeout(r, 300));

  /** Última mensagem gravada para o endereço: o código de 6 dígitos e o token do link (o mesmo que o navegador receberia). */
  function ultimoEmailDe(email: string): { codigo: string; token: string } | null {
    const nomes = readdirSync(pasta)
      .filter((n) => n.endsWith(".json"))
      .sort();
    for (const nome of nomes.reverse()) {
      const m = JSON.parse(readFileSync(join(pasta, nome), "utf8")) as {
        para: string;
        texto: string;
      };
      if (m.para !== email) continue;
      const codigo = /na tela de entrada: (\d{6})/.exec(m.texto)?.[1];
      const token = /token=(\S+)/.exec(m.texto)?.[1];
      if (codigo && token) return { codigo, token: decodeURIComponent(token) };
    }
    return null;
  }

  async function linhaDoConvite(email: string) {
    const r = await dono.query(
      `select c.estado, c.origem, c.moderacao, u.role, u.email_verified
         from admin.convite c left join auth."user" u on u.email = c.email_norm
        where c.email_norm = $1`,
      [email],
    );
    return r.rows[0] as
      | { estado: string; origem: string; moderacao: string; role: string; email_verified: boolean }
      | undefined;
  }

  async function usuarioId(email: string): Promise<string> {
    return (await dono.query(`select id from auth."user" where email = $1`, [email])).rows[0].id;
  }

  async function redirecionou(fn: () => Promise<unknown>): Promise<string> {
    try {
      await fn();
    } catch (e) {
      const m = /^REDIRECT:(.*)$/.exec((e as Error).message);
      if (m?.[1]) return m[1];
      return `ERRO:${(e as Error).message}`;
    }
    return "SEM-REDIRECT";
  }

  /** Pede o acesso (porta real), lê o e-mail do arquivo e entra pelo código ou pelo link com um navegador novo. */
  async function entrar(email: string, por: "codigo" | "link"): Promise<string> {
    const { pedirEntrada, entrarComCodigo, confirmarEntrada } = await import(
      "@/modules/identidade/entrada"
    );
    cab.jarro.clear();
    cab.atual = { "x-real-ip": novoIp() };
    const dados = new FormData();
    dados.set("email", email);
    comHumano(dados, "entrar");
    await pedirEntrada({ etapa: "email", emailDigitado: "" }, dados);
    await esperar();
    const msg = ultimoEmailDe(email);
    if (!msg) return "SEM-E-MAIL";
    if (por === "codigo") {
      const f = new FormData();
      f.set("email", email);
      f.set("codigo", msg.codigo);
      const d = await redirecionou(() => entrarComCodigo({ codigoDigitado: "" } as never, f));
      await ligarCookieDaSessao(email);
      return d;
    }
    const f = new FormData();
    f.set("token", msg.token);
    const d = await redirecionou(() => confirmarEntrada(f));
    await ligarCookieDaSessao(email);
    return d;
  }

  /**
   * O navegador depois de entrar: a biblioteca grava o cookie por um `import()` dinamico de `next/headers` que o Vitest nao intercepta,
   * entao o cookie assinado e montado aqui, a partir da sessao que a entrada REAL criou (mesma assinatura HMAC-SHA256 da biblioteca).
   */
  async function ligarCookieDaSessao(email: string): Promise<void> {
    const r = await dono.query(
      `select s.token from auth.session s join auth."user" u on u.id = s.user_id
        where u.email = $1 order by s.created_at desc limit 1`,
      [email],
    );
    const token = r.rows[0]?.token as string | undefined;
    cab.jarro.clear();
    if (!token) return;
    const assinatura = createHmac("sha256", process.env.BETTER_AUTH_SECRET as string)
      .update(token)
      .digest("base64");
    cab.jarro.set("better-auth.session_token", encodeURIComponent(`${token}.${assinatura}`));
  }

  async function guarda(): Promise<string> {
    const { exigirSessao } = await import("@/modules/identidade/sessao");
    const r = await redirecionou(() => exigirSessao());
    return r;
  }

  /** O convite do Admin pela porta real, com os mutantes (a) e (b) aplicados depois, como dono do banco. */
  async function convidarAdmin(email: string): Promise<void> {
    await convidar(email, null, { enviar: false });
    if (mutante.modo === "convite-aberto") {
      await dono.query(
        "update admin.convite set origem = 'aberto', moderacao = 'aguardando_email' where email_norm = $1",
        [email],
      );
    }
    if (mutante.modo === "convite-em-analise") {
      await dono.query(
        "update admin.convite set origem = 'aberto', moderacao = 'aguardando_admin' where email_norm = $1",
        [email],
      );
    }
  }

  async function limpar() {
    await dono.query("delete from admin.convite where email_norm like $1", [`%@${DOMINIO}`]);
    await dono.query(`delete from auth."user" where email like $1`, [`%@${DOMINIO}`]);
    await dono.query(
      "delete from admin.tentativa where chave like 'cadastro-%' or chave like 'pedido-%' or chave like 'codigo-%'",
    );
  }

  /** Parte A: o convite do Admin inteiro, uma vez, no estado da chave em que a execução está. */
  async function medirConviteDoAdmin(rotulo: string, v: string[]): Promise<void> {
    const exigir = (ok: boolean, frase: string) => {
      if (!ok) v.push(`${rotulo}: ${frase}`);
    };

    // Código: nasce admin/aprovada, entra sem análise, nada de moderação mudou, consentimento antes do app.
    const porCodigo = novoEmail("codigo");
    await convidarAdmin(porCodigo);
    const nasceu = await linhaDoConvite(porCodigo);
    exigir(
      nasceu?.origem === "admin" && nasceu.moderacao === "aprovada" && nasceu.estado === "pendente",
      `convite do Admin nasceu ${nasceu?.origem}/${nasceu?.moderacao}/${nasceu?.estado}, esperava admin/aprovada/pendente`,
    );
    exigir(
      nasceu?.role === "estudante" && nasceu.email_verified === false,
      `conta do convite nasceu ${nasceu?.role}/verificada=${nasceu?.email_verified}`,
    );
    const sit = await situacaoDoConvite(porCodigo);
    exigir(
      sit.ativo === true && sit.emAnalise === false,
      `situacaoDoConvite ${JSON.stringify(sit)}, esperava {ativo:true, emAnalise:false}`,
    );
    exigir((await conviteAtivo(porCodigo)) === true, "conviteAtivo devia ser verdadeiro");
    const destino = await entrar(porCodigo, "codigo");
    exigir(destino === "/trilhas", `entrar pelo código foi a ${destino}, esperava /trilhas`);
    const entrou = await linhaDoConvite(porCodigo);
    exigir(
      entrou?.estado === "aceito" &&
        entrou.moderacao === nasceu?.moderacao &&
        entrou.origem === nasceu?.origem,
      `depois de entrar: ${JSON.stringify(entrou)} (moderacao e origem não podem mudar; o e-mail verificado vem da biblioteca de entrada, e o aceitarConvite não o mexe, medido adiante)`,
    );
    const g1 = await guarda();
    exigir(
      g1 === "/privacidade/aceitar",
      `guarda sem consentimento foi a ${g1}, esperava /privacidade/aceitar (nunca à análise)`,
    );
    await gravarConsentimento(await usuarioId(porCodigo), {
      versao: VERSAO_AVISO,
      hash: "a".repeat(64),
    });
    const g2 = await guarda();
    exigir(
      g2 === "SEM-REDIRECT",
      `guarda com consentimento foi a ${g2}, esperava devolver a sessão`,
    );

    // Link: o mesmo, pelo outro caminho.
    const porLink = novoEmail("link");
    await convidarAdmin(porLink);
    const destinoLink = await entrar(porLink, "link");
    exigir(destinoLink === "/trilhas", `entrar pelo link foi a ${destinoLink}, esperava /trilhas`);
    const viaLink = await linhaDoConvite(porLink);
    exigir(
      viaLink?.estado === "aceito" &&
        viaLink.moderacao === "aprovada" &&
        viaLink.origem === "admin",
      `depois do link: ${JSON.stringify(viaLink)}`,
    );
    const g3 = await guarda();
    exigir(
      g3 === "/privacidade/aceitar",
      `guarda (link) foi a ${g3}, esperava /privacidade/aceitar`,
    );

    // `aceitarConvite` direto num convite do Admin ainda pendente: nem moderação nem e-mail verificado mudam.
    const direto = novoEmail("direto");
    await convidarAdmin(direto);
    const antes = await linhaDoConvite(direto);
    await aceitarConvite(direto);
    const depois = await linhaDoConvite(direto);
    exigir(
      depois?.moderacao === antes?.moderacao &&
        depois?.origem === antes?.origem &&
        depois?.email_verified === antes?.email_verified &&
        depois?.estado === "aceito",
      `aceitarConvite mudou ${JSON.stringify(antes)} para ${JSON.stringify(depois)}`,
    );

    // Duplicado e revogação como antes: duplicado lança; revogar derruba a sessão e o convite deixa de valer.
    let duplicou = false;
    try {
      await convidar(porCodigo, null, { enviar: false });
    } catch (e) {
      duplicou = e instanceof ConviteDuplicado;
    }
    exigir(duplicou, "convidar de novo devia lançar ConviteDuplicado");
    await entrar(porCodigo, "codigo");
    exigir((await guarda()) === "SEM-REDIRECT", "antes de revogar a sessão devia valer");
    const admin = novoEmail("ator");
    await dono.query(`insert into auth."user" (email, role) values ($1, 'admin')`, [admin]);
    const idConvite = (
      await dono.query("select id from admin.convite where email_norm = $1", [porCodigo])
    ).rows[0].id as string;
    const rev = await revogarConviteNucleo(idConvite, await usuarioId(admin));
    exigir(rev.ok === true, `revogar devolveu ${JSON.stringify(rev)}`);
    exigir((await conviteAtivo(porCodigo)) === false, "revogado: conviteAtivo devia ser falso");
    exigir(
      (await situacaoDoConvite(porCodigo)).ativo === false,
      "revogado: situacao.ativo devia ser falso",
    );
    const g4 = await guarda();
    exigir(
      g4 === "/entrar?motivo=sessao",
      `guarda depois de revogar foi a ${g4}, esperava /entrar?motivo=sessao`,
    );
  }

  /** Parte B: o cadastro sobre quem já existe. Chave aberta e fechada, o resultado é o mesmo: nada muda. */
  async function medirCadastroSobreExistentes(rotulo: string, v: string[]): Promise<void> {
    const { cadastrar } = await import("@/modules/identidade/cadastro-aberto/cadastrar");
    const exigir = (ok: boolean, frase: string) => {
      if (!ok) v.push(`${rotulo}: ${frase}`);
    };
    const adminConvidado = novoEmail("admin-convidado");
    const adminSemConvite = novoEmail("admin-sem-convite");
    const estudanteConvidado = novoEmail("estudante-convidado");
    await convidar(adminConvidado, null, { papel: "admin", enviar: false });
    await dono.query(`insert into auth."user" (email, role) values ($1, 'admin')`, [
      adminSemConvite,
    ]);
    await convidar(estudanteConvidado, null, { enviar: false });

    const emails = [adminConvidado, adminSemConvite, estudanteConvidado];
    const foto = async () =>
      JSON.stringify(
        (
          await dono.query(
            `select u.email, u.role, u.email_verified, c.estado, c.origem, c.moderacao, c.moderado_por, c.motivo_moderacao
               from auth."user" u left join admin.convite c on c.email_norm = u.email
              where u.email = any ($1) order by u.email`,
            [emails],
          )
        ).rows,
      );
    const antes = await foto();
    for (const e of emails) {
      cab.atual = { "x-real-ip": novoIp() };
      await cadastrar(e, new Headers(cab.atual));
    }
    await esperar();

    if (mutante.modo === "cadastro-promove") {
      await dono.query(`update auth."user" set role = 'admin' where email = $1`, [
        estudanteConvidado,
      ]);
    }
    if (mutante.modo === "cadastro-troca-origem") {
      await dono.query(
        "update admin.convite set origem = 'aberto', moderacao = 'aguardando_email' where email_norm = $1",
        [adminConvidado],
      );
    }
    exigir(
      (await foto()) === antes,
      `o cadastro mudou conta ou convite existente: antes ${antes}, depois ${await foto()}`,
    );
    exigir(
      (await linhaDoConvite(adminConvidado))?.role === "admin",
      "o Admin convidado deixou de ser admin",
    );
    exigir(
      (await linhaDoConvite(adminConvidado))?.origem === "admin",
      "a origem do convite do Admin mudou",
    );
    exigir(
      (await linhaDoConvite(estudanteConvidado))?.role === "estudante",
      "o Estudante convidado virou outro papel",
    );
    exigir(
      (await dono.query(`select 1 from admin.convite where email_norm = $1`, [adminSemConvite]))
        .rowCount === 0,
      "o cadastro criou convite para o Admin sem convite",
    );
  }

  /** Consulta final: nenhum Admin cujo convite é `aberto`. */
  async function adminsComConviteAberto(): Promise<string[]> {
    return (
      await dono.query(
        `select u.email from auth."user" u join admin.convite c on c.email_norm = u.email
          where u.role = 'admin' and c.origem = 'aberto'`,
      )
    ).rows.map((r) => r.email as string);
  }

  async function violacoes(): Promise<string[]> {
    const v: string[] = [];
    const { cadastrar } = await import("@/modules/identidade/cadastro-aberto/cadastrar");

    // Chave FECHADA (o padrão).
    await limpar();
    await medirConviteDoAdmin("chave fechada", v);
    await medirCadastroSobreExistentes("chave fechada", v);

    // Chave ABERTA: o mesmo, mais o controle positivo de que o cadastro de e-mail novo grava `aberto`.
    await limpar();
    await comCadastroAberto(
      async () => {
        await medirConviteDoAdmin("chave aberta", v);
        await medirCadastroSobreExistentes("chave aberta", v);

        const novo = novoEmail("pessoa-nova");
        await cadastrar(novo, new Headers({ "x-real-ip": novoIp() }));
        await esperar();
        const l = await linhaDoConvite(novo);
        if (
          !(l?.origem === "aberto" && l.moderacao === "aguardando_email" && l.role === "estudante")
        ) {
          v.push(
            `controle positivo: cadastro novo gravou ${JSON.stringify(l)}, esperava aberto/aguardando_email/estudante`,
          );
        }
        // A conta do cadastro aberto, ao entrar pelo código, é mandada à espera: a guarda enxerga análise quando há.
        const destino = await entrar(novo, "codigo");
        const g = await guarda();
        if (destino !== "/trilhas" || g !== "/conta/em-analise") {
          v.push(
            `controle positivo: conta do cadastro aberto entrou em ${destino} e a guarda foi a ${g}, esperava /trilhas e /conta/em-analise`,
          );
        }
      },
      { urlDoDono: banco?.url },
    );

    // Consulta final.
    if (mutante.modo === "admin-aberto") {
      const e = novoEmail("admin-aberto");
      await dono.query(`insert into auth."user" (email, role) values ($1, 'admin')`, [e]);
      await dono.query(
        "insert into admin.convite (email_norm, estado, origem, moderacao) values ($1, 'pendente', 'aberto', 'aguardando_email')",
        [e],
      );
    }
    const admins = await adminsComConviteAberto();
    if (admins.length > 0) v.push(`consulta final: ${admins.length} Admin(s) com convite aberto`);
    await limpar();
    return v;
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
    mutante.modo = "nenhum";
    await obterPool()
      .end()
      .catch(() => {});
    await dono?.end().catch(() => {});
    if (banco) await removerBancoDeExecucao(banco.nome);
  });

  it("o convite do Admin é o de antes, com a chave fechada e aberta, e o cadastro nunca cria nem altera Admin", async () => {
    mutante.modo = "nenhum";
    expect(await violacoes()).toEqual([]);
  }, 300_000);

  const mutantes: { modo: Modo; esperado: RegExp[] }[] = [
    { modo: "convite-aberto", esperado: [/convite do Admin nasceu aberto\/aguardando_email/] },
    { modo: "convite-em-analise", esperado: [/situacaoDoConvite .*"emAnalise":true/] },
    { modo: "cadastro-promove", esperado: [/o cadastro mudou conta ou convite existente/] },
    { modo: "cadastro-troca-origem", esperado: [/a origem do convite do Admin mudou/] },
    { modo: "admin-aberto", esperado: [/^consulta final: 1 Admin/] },
  ];

  for (const { modo, esperado } of mutantes) {
    it(`controle negativo (${modo}): quebrar a garantia de propósito faz a medição reprovar`, async () => {
      mutante.modo = modo;
      try {
        const achados = await violacoes();
        expect(achados.length).toBeGreaterThan(0);
        for (const re of esperado) {
          expect(
            achados.some((a) => re.test(a)),
            `${modo}: esperava achado ${re}; achados: ${achados.join(" | ")}`,
          ).toBe(true);
        }
      } finally {
        mutante.modo = "nenhum";
      }
    }, 300_000);
  }
});
