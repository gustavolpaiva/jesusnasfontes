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

// Plano 06-39 (ABRE-07; AD6-14, AD6-23; T-06-73, T-06-74): os quatro tetos do cadastro aberto pelo CAMINHO REAL (`pedirCadastro`, com
// cabeçalhos do caso), em banco descartável SÓ deste arquivo (nunca Neon, nunca cofre), com a chave ligada pelo apoio do 06-34:
//   (1) 4º pedido da mesma rede no dia · (2) 4º do mesmo e-mail em 10 minutos · (3) 51ª conta do dia de Brasília · (4) 200 na fila.
// Cada recusa não grava nada, não envia e-mail e devolve o MESMO estado do pedido aceito (`enviado`). Mais: as chaves do `/cadastro`
// não gastam as do `/entrar` (e o inverso), e `x-forwarded-for` forjado não abre balde novo; sem cabeçalho confiável o IP é `sem-ip`.
//
// INSTRUMENTO VALIDADO: a medição inteira vira uma lista de violações (`violacoes`); o caso feliz exige lista VAZIA e cada mutante, que
// QUEBRA UM TETO DE PROPÓSITO, exige a violação certa: (a) rede solta · (b) e-mail solto · (c) chaves do cadastro colidindo com as da
// entrada · (d) `ipDe` confiando em `x-forwarded-for` · (e) sementes do dia e da fila um abaixo do limite (o teto efetivo sobe 1; os dois
// tetos de banco não têm gancho de código para mutar, então o mutante muda o ponto de partida). Controles positivos: cada caso exerce o
// que diz (o pedido aceito grava e envia), antes de se afirmar a recusa.
// Não prova tempo de resposta (isso é do 06-38) nem o texto jurídico. Endereços só `.invalid`; transporte de e-mail em arquivo.

vi.mock("server-only", () => ({}));

const cab = vi.hoisted(() => ({ atual: {} as Record<string, string> }));
vi.mock("next/headers", () => ({
  headers: async () => new Headers(cab.atual),
}));

type Modo = "nenhum" | "rede-solta" | "email-solto" | "colide" | "xff" | "semente-folgada";
const mutante = vi.hoisted(() => ({ modo: "nenhum" as Modo }));

vi.mock("@/modules/identidade/limite", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/modules/identidade/limite")>();
  return {
    ...real,
    consumirLimite: async (chave: string, maximo: number, janela: number) => {
      const r = await real.consumirLimite(chave, maximo, janela);
      if (mutante.modo === "rede-solta" && chave.startsWith("cadastro-ip:")) {
        return { ...r, permitido: true };
      }
      if (mutante.modo === "email-solto" && chave.startsWith("cadastro-email:")) {
        return { ...r, permitido: true };
      }
      return r;
    },
    ipDe: (c: Pick<Headers, "get">) => {
      if (mutante.modo === "xff") {
        const primeiro = c.get("x-forwarded-for")?.split(",")[0]?.trim();
        if (primeiro) return primeiro;
      }
      return real.ipDe(c);
    },
  };
});

vi.mock("@/modules/identidade/cadastro-aberto/campos", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/modules/identidade/cadastro-aberto/campos")>();
  const { chaveDe } = await import("@/modules/identidade/limite");
  return {
    ...real,
    chaveDoCadastroPorRede: (ip: string) =>
      mutante.modo === "colide" ? chaveDe("pedido-ip", ip) : real.chaveDoCadastroPorRede(ip),
    chaveDoCadastroPorEmail: (email: string) =>
      mutante.modo === "colide"
        ? chaveDe("pedido-email", email)
        : real.chaveDoCadastroPorEmail(email),
  };
});

const emNeon = () => inject("alvoBanco") === "neon";
const DOMINIO = "tetos.invalid";
const ENVIADO = JSON.stringify({ etapa: "enviado" });

describe.skipIf(emNeon())("cadastro aberto: os tetos pelo caminho real (06-39)", () => {
  let banco: BancoDeExecucao | undefined;
  let dono: pg.Client;
  const pasta = mkdtempSync(join(tmpdir(), "jnf-tetos-cadastro-"));
  let ipN = 0;
  const novoIp = () => `10.39.${Math.floor(++ipN / 250)}.${(ipN % 250) + 1}`;
  const novoEmail = (p: string) => `${p}-${randomBytes(5).toString("hex")}@${DOMINIO}`;
  const emails = () => readdirSync(pasta).filter((n) => !n.endsWith(".parcial")).length;
  const esperar = () => new Promise((r) => setTimeout(r, 300));

  const gravados = async (email: string) =>
    (await dono.query("select 1 from admin.convite where email_norm = $1", [email]))
      .rowCount as number;

  async function limpar() {
    await dono.query("delete from admin.convite where email_norm like $1", [`%@${DOMINIO}`]);
    await dono.query(`delete from auth."user" where email like $1`, [`%@${DOMINIO}`]);
    await dono.query(
      "delete from admin.tentativa where chave like 'cadastro-%' or chave like 'pedido-%'",
    );
  }

  type Pedido = { estado: string; gravou: number; enviou: number };

  /** `pedirCadastro` real com os cabeçalhos dados; mede estado, gravação do e-mail e e-mails enviados. */
  async function cadastro(email: string, cabecalhos: Record<string, string>): Promise<Pedido> {
    const { pedirCadastro } = await import("@/modules/identidade/cadastro-aberto/acoes");
    const dados = new FormData();
    dados.set("email", email);
    comHumano(dados, "cadastro");
    cab.atual = cabecalhos;
    const antes = emails();
    const estado = await pedirCadastro({ etapa: "email", emailDigitado: "" }, dados);
    await esperar();
    return {
      estado: JSON.stringify(estado),
      gravou: await gravados(email),
      enviou: emails() - antes,
    };
  }

  /** `pedirEntrada` real (o `/entrar`), para provar que o cadastro não gasta o limite dela e vice-versa. */
  async function entrada(email: string, cabecalhos: Record<string, string>): Promise<string> {
    const { pedirEntrada } = await import("@/modules/identidade/entrada");
    const dados = new FormData();
    dados.set("email", email);
    comHumano(dados, "entrar");
    cab.atual = cabecalhos;
    const estado = await pedirEntrada({ etapa: "email", emailDigitado: "" }, dados);
    await esperar();
    return estado.etapa === "email" ? `email:${estado.erro ?? ""}` : estado.etapa;
  }

  const real = (ip: string, extra: Record<string, string> = {}) => ({ "x-real-ip": ip, ...extra });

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

  /** Mede todos os casos e devolve só o que está fora do contrato, em frases. Vazia = tetos e chaves corretos. */
  async function violacoes(): Promise<string[]> {
    const { chaveDoCadastroPorEmail, chaveDoCadastroPorRede } = await import(
      "@/modules/identidade/cadastro-aberto/campos"
    );
    const { chaveDe } = await import("@/modules/identidade/limite");
    const v: string[] = [];
    const exigir = (ok: boolean, frase: string) => {
      if (!ok) v.push(frase);
    };
    const aceito = (c: string, p: Pedido) => {
      exigir(p.estado === ENVIADO, `${c}: estado ${p.estado}`);
      exigir(
        p.gravou === 1 && p.enviou >= 1,
        `${c}: controle positivo falhou (gravou ${p.gravou}, enviou ${p.enviou})`,
      );
    };
    const recusado = (c: string, p: Pedido) => {
      exigir(p.estado === ENVIADO, `${c}: estado ${p.estado}, esperava o mesmo do aceito`);
      exigir(p.gravou === 0, `${c}: GRAVOU ${p.gravou} (devia recusar)`);
      exigir(p.enviou === 0, `${c}: ENVIOU ${p.enviou} e-mail(s) (devia recusar)`);
    };

    // (1) Rede: 3 e-mails diferentes na mesma rede gravam; o 4º não; outra rede grava.
    await limpar();
    {
      const r = novoIp();
      for (let i = 1; i <= 3; i++) aceito(`rede ${i}º`, await cadastro(novoEmail("rede"), real(r)));
      recusado("rede 4º", await cadastro(novoEmail("rede"), real(r)));
      aceito("rede outra rede", await cadastro(novoEmail("rede"), real(novoIp())));
    }

    // (2) E-mail: 3 do mesmo e-mail em redes diferentes; o 4º não envia; passada a janela, volta a enviar.
    await limpar();
    {
      const e = novoEmail("email");
      for (let i = 1; i <= 3; i++) {
        const p = await cadastro(e, real(novoIp()));
        exigir(p.estado === ENVIADO, `email ${i}º: estado ${p.estado}`);
        exigir(
          p.enviou >= 1 && p.gravou === 1,
          `email ${i}º: controle positivo falhou (gravou ${p.gravou}, enviou ${p.enviou})`,
        );
      }
      const quarto = await cadastro(e, real(novoIp()));
      exigir(quarto.estado === ENVIADO, `email 4º: estado ${quarto.estado}`);
      exigir(quarto.enviou === 0, `email 4º: ENVIOU ${quarto.enviou} e-mail(s) (devia recusar)`);
      // Janela vencida no relógio do banco (como em `limite.test.ts`): a linha da chave do e-mail envelhece 11 minutos.
      const aged = await dono.query(
        "update admin.tentativa set janela_inicio = now() - interval '11 minutes' where chave = $1",
        [chaveDoCadastroPorEmail(e)],
      );
      exigir(
        aged.rowCount === 1,
        `email: a chave do e-mail não existia em admin.tentativa (${aged.rowCount})`,
      );
      const quinto = await cadastro(e, real(novoIp()));
      exigir(
        quinto.enviou >= 1,
        `email 5º (janela vencida): enviou ${quinto.enviou}, esperava voltar a enviar`,
      );
    }

    // (3) Dia de Brasília: com 49 do dia semeadas, o pedido seguinte é a 50ª (aceita); a 51ª não grava nem envia.
    await limpar();
    await semearDia(mutante.modo === "semente-folgada" ? 48 : 49);
    aceito("dia 50ª", await cadastro(novoEmail("dia"), real(novoIp())));
    recusado("dia 51ª", await cadastro(novoEmail("dia"), real(novoIp())));

    // (4) Fila: com 199 em `aguardando_admin` o pedido grava; com 200 não grava nem envia.
    await limpar();
    await semearFila(mutante.modo === "semente-folgada" ? 198 : 199);
    aceito("fila 199", await cadastro(novoEmail("fila"), real(novoIp())));
    await limpar();
    await semearFila(mutante.modo === "semente-folgada" ? 199 : 200);
    recusado("fila 200", await cadastro(novoEmail("fila"), real(novoIp())));

    // (5) Separação das chaves. As quatro chaves são distintas para o mesmo IP e o mesmo e-mail.
    await limpar();
    {
      const y = novoIp();
      const x = novoEmail("sep");
      exigir(
        new Set([
          chaveDoCadastroPorRede(y),
          chaveDoCadastroPorEmail(x),
          chaveDe("pedido-ip", y),
          chaveDe("pedido-email", x),
        ]).size === 4,
        "separação: as quatro chaves não são distintas",
      );
      // Esgota o `/cadastro` (rede 3 e e-mail 3 com o mesmo e-mail e IP): a entrada continua permitida.
      for (let i = 0; i < 3; i++) await cadastro(x, real(y));
      const rede = await dono.query("select contagem from admin.tentativa where chave = $1", [
        chaveDoCadastroPorRede(y),
      ]);
      exigir(
        rede.rows[0]?.contagem === 3,
        `separação: contagem do cadastro-ip ${rede.rows[0]?.contagem}, esperava 3`,
      );
      const dentro = await entrada(x, real(y));
      exigir(
        dentro === "verifique",
        `separação: /entrar depois de esgotar o /cadastro devolveu ${dentro}`,
      );
      const pedidoIp = await dono.query("select contagem from admin.tentativa where chave = $1", [
        chaveDe("pedido-ip", y),
      ]);
      exigir(
        pedidoIp.rows[0]?.contagem === 1,
        `separação: pedido-ip ${pedidoIp.rows[0]?.contagem}, esperava 1 (a entrada começa do zero)`,
      );
    }
    await limpar();
    {
      const y = novoIp();
      const x = novoEmail("sep");
      for (let i = 0; i < 3; i++) {
        const e = await entrada(x, real(y));
        exigir(e === "verifique", `separação inversa: entrada ${i + 1}º devolveu ${e}`);
      }
      // Esgota também o limite de IP da entrada (5): mais dois e-mails diferentes.
      for (let i = 0; i < 2; i++) await entrada(novoEmail("sep"), real(y));
      exigir(
        (await entrada(novoEmail("sep"), real(y))) === "email:limite",
        "separação inversa: a entrada não esgotou (controle positivo)",
      );
      exigir(
        (await entrada(x, real(novoIp()))) === "email:limite",
        "separação inversa: o e-mail da entrada não esgotou (controle positivo)",
      );
      aceito("separação inversa: cadastro depois de esgotar o /entrar", await cadastro(x, real(y)));
    }

    // (6) `x-forwarded-for` forjado não abre balde novo: a mesma rede (x-real-ip) com um XFF novo a cada pedido segue no mesmo balde.
    await limpar();
    {
      const r = novoIp();
      for (let i = 1; i <= 3; i++) {
        aceito(
          `xff ${i}º`,
          await cadastro(novoEmail("xff"), real(r, { "x-forwarded-for": novoIp() })),
        );
      }
      recusado(
        "xff 4º (XFF novo)",
        await cadastro(novoEmail("xff"), real(r, { "x-forwarded-for": novoIp() })),
      );
    }

    // (7) Sem cabeçalho confiável: `sem-ip`, um balde só (inclusive com XFF forjado).
    await limpar();
    {
      for (let i = 1; i <= 3; i++) {
        aceito(
          `sem-ip ${i}º`,
          await cadastro(novoEmail("semip"), i === 2 ? { "x-forwarded-for": novoIp() } : {}),
        );
      }
      recusado("sem-ip 4º", await cadastro(novoEmail("semip"), { "x-forwarded-for": novoIp() }));
      const c = await dono.query("select contagem from admin.tentativa where chave = $1", [
        chaveDoCadastroPorRede("sem-ip"),
      ]);
      exigir(
        c.rows[0]?.contagem === 4,
        `sem-ip: contagem ${c.rows[0]?.contagem}, esperava 4 em um balde só`,
      );
    }
    await limpar();
    return v;
  }

  const comAChave = (): Promise<string[]> =>
    comCadastroAberto(async () => violacoes(), { urlDoDono: banco?.url });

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

  it("os quatro tetos recusam sem gravar nem enviar, com o mesmo estado, e as chaves do /cadastro e do /entrar são separadas", async () => {
    mutante.modo = "nenhum";
    expect(await comAChave()).toEqual([]);
  }, 300_000);

  const mutantes: { modo: Modo; esperado: RegExp[] }[] = [
    { modo: "rede-solta", esperado: [/^rede 4º: GRAVOU/, /^xff 4º \(XFF novo\): GRAVOU/] },
    { modo: "email-solto", esperado: [/^email 4º: ENVIOU/] },
    { modo: "colide", esperado: [/^separação: as quatro chaves não são distintas/] },
    { modo: "xff", esperado: [/^xff 4º|^xff \d/] },
    { modo: "semente-folgada", esperado: [/^dia 51ª: GRAVOU/, /^fila 200: GRAVOU/] },
  ];

  for (const { modo, esperado } of mutantes) {
    it(`controle negativo (${modo}): quebrar o teto de propósito faz a medição reprovar`, async () => {
      mutante.modo = modo;
      try {
        const achados = await comAChave();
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
