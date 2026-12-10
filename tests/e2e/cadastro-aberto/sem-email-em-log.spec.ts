import { randomBytes } from "node:crypto";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect as esperar, type Page, test } from "@playwright/test";
import {
  comCadastroAberto,
  limparCadastroAberto,
  segurarTravaDaChave,
} from "../../support/cadastro-aberto-e2e";
import { emailsPara, ultimoEmailPara } from "../../support/caixa-de-email";
import { lerLogServidor, procurarNoLogEmQualquerForma, vazaEm } from "../../support/captura-logs";
import { esperarHidratado } from "../../support/hidratacao";
import { entrarComoAdmin } from "../../support/login-admin-e2e";
import { lerTexto } from "../../support/login-e2e";
import { conferirBancoDescartavel } from "../../support/propostas-de-fonte-e2e";

// O e-mail e o IP de quem pede cadastro no servidor DE VERDADE (plano 06-45; ABRE-09; AD6-16; regra 18; PRIV-04 herdado; T-06-86). Pelas
// telas, com a chave ligada só por `comCadastroAberto` (banco descartável, desfeita e provada), três casos: aceito, repetido e teto da rede.
// Observado: o registro do servidor (`JNF_LOG_SERVIDOR`), TODA URL pedida, respondida, redirecionada e navegada, o título e o HTML de cada tela,
// e o HTML da fila de moderação sem `?ver`. O e-mail só pode estar no corpo do próprio pedido (é o que a pessoa digitou) e no convite no banco.
// CONTROLES: (1) uma linha de registro de teste com o e-mail é achada pela MESMA busca (arquivo temporário, o registro real não é tocado);
// (2) uma navegação plantada com o e-mail na URL é achada pela captura de URLs; (3) o detector acha o e-mail e o IP num HTML plantado e não
// acha texto limpo. E-mails só `.invalid`; transporte de e-mail em arquivo. Só `--project=computador`.
test.describe.configure({ mode: "default", timeout: 240_000 });
const expect = esperar.configure({ timeout: 30000 });

let soltarChave: (() => Promise<void>) | null = null;
const PREFIXO = `t0645-${randomBytes(4).toString("hex")}`;
const DOMINIO = "@exemplo.invalid";
const FILA = "/admin/cadastros";
let contador = 0;
const novoEmail = (rotulo: string) =>
  `${PREFIXO}-${rotulo}-${String(++contador).padStart(3, "0")}${DOMINIO}`.toLowerCase();
let ipN = 0;
const aleatorio = 1 + Math.floor(Math.random() * 200);
const novoIp = () => `10.45.${aleatorio}.${++ipN}`;

const chaveAberta = () => lerTexto("select admin.cadastro_aberto()::text as t");
const escaparRegex = (t: string) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const ipEm = (texto: string, ip: string) =>
  new RegExp(`(?<![\\d.])${escaparRegex(ip)}(?![\\d])`).test(texto);
const emailEm = (texto: string, email: string) => vazaEm(texto, email);

// biome-ignore lint/correctness/noEmptyPattern: o Playwright exige o padrão de desestruturação no primeiro argumento
test.beforeAll(async ({}) => {
  conferirBancoDescartavel(process.env.DATABASE_URL_OWNER);
  // A chave é global no banco da execução: a trava a mantém desligada fora dos `comCadastroAberto` deste arquivo (reentrante).
  soltarChave = await segurarTravaDaChave();
  expect(await chaveAberta()).toBe("false");
});

test.afterAll(async () => {
  try {
    expect(await chaveAberta()).toBe("false");
    await limparCadastroAberto(PREFIXO);
  } finally {
    await soltarChave?.();
  }
});

/** Toda URL que a página pede, recebe, redireciona ou navega, mais o valor do cabeçalho `location` das respostas. */
function capturarUrls(page: Page): string[] {
  const urls: string[] = [];
  page.on("request", (r) => urls.push(r.url()));
  page.on("response", (r) => {
    urls.push(r.url());
    const destino = r.headers().location;
    if (destino) urls.push(destino);
  });
  page.on("framenavigated", (f) => urls.push(f.url()));
  return urls;
}

/** Tudo que a página escreve no console do navegador (log, aviso, erro, mensagem de falha de rede) e todo erro não tratado (06-47). */
function capturarConsole(page: Page): string[] {
  const linhas: string[] = [];
  page.on("console", (m) => linhas.push(`${m.type()}: ${m.text()}`));
  page.on("pageerror", (e) => linhas.push(`pageerror: ${e.name}: ${e.message}\n${e.stack ?? ""}`));
  return linhas;
}

async function pedir(page: Page, email: string, ip: string) {
  await page.context().setExtraHTTPHeaders({ "x-real-ip": ip });
  await page.goto("/cadastro");
  const campo = page.getByLabel("E-mail");
  await esperarHidratado(campo);
  await campo.fill(email);
  await page.getByRole("button", { name: "Receber o link" }).click();
  await page.getByRole("heading", { level: 1, name: "Verifique seu e-mail" }).waitFor();
}

/** O que a pessoa vê depois do pedido: HTML inteiro e título. Nenhum dos dois leva o e-mail nem o IP. */
async function telaDe(page: Page) {
  return { html: await page.content(), titulo: await page.title(), url: page.url() };
}

test("aceito, repetido e teto: nem o e-mail nem o IP no registro do servidor, nas URLs, no título, no HTML nem na fila", async ({
  page,
  browser,
}) => {
  const admin = await browser.newPage();
  const urls = capturarUrls(page);
  const consolePagina = capturarConsole(page);
  const consoleAdmin = capturarConsole(admin);
  const telas: {
    rotulo: string;
    email: string;
    ip: string;
    tela: Awaited<ReturnType<typeof telaDe>>;
  }[] = [];
  const todosEmails: string[] = [];
  const todosIps: string[] = [];

  const e1 = novoEmail("aceito");
  const ipA = novoIp();
  const ipB = novoIp();
  const ipTeto = novoIp();
  const antesDoLog = lerLogServidor().length;

  await comCadastroAberto(async () => {
    // Aceito: controle positivo de que o pedido exerce o que diz (o convite nasce e o e-mail com o link é enviado).
    await pedir(page, e1, ipA);
    telas.push({ rotulo: "aceito", email: e1, ip: ipA, tela: await telaDe(page) });
    expect(
      Number(await lerTexto("select count(*) as t from admin.convite where email_norm = $1", [e1])),
    ).toBe(1);
    const mensagem = await ultimoEmailPara(e1);
    expect(mensagem.link).not.toBeNull();
    todosEmails.push(e1);
    todosIps.push(ipA);

    // Repetido: o mesmo e-mail, de outra rede; o mesmo desfecho, sem segundo convite.
    await pedir(page, e1, ipB);
    telas.push({ rotulo: "repetido", email: e1, ip: ipB, tela: await telaDe(page) });
    expect(
      Number(await lerTexto("select count(*) as t from admin.convite where email_norm = $1", [e1])),
    ).toBe(1);
    todosIps.push(ipB);

    // Teto da rede: o 4º e-mail diferente da mesma rede é recusado (nada gravado, nenhum e-mail), com a mesma tela.
    for (let i = 1; i <= 4; i++) {
      const e = novoEmail(`teto${i}`);
      await pedir(page, e, ipTeto);
      telas.push({ rotulo: `teto ${i}º`, email: e, ip: ipTeto, tela: await telaDe(page) });
      todosEmails.push(e);
      if (i === 4) {
        await page.waitForTimeout(1000);
        expect(
          Number(
            await lerTexto("select count(*) as t from admin.convite where email_norm = $1", [e]),
          ),
        ).toBe(0);
        expect(emailsPara(e)).toHaveLength(0);
      }
    }
    todosIps.push(ipTeto);

    // O link do e-mail leva à espera de análise: o aceito entra na fila de moderação.
    await page.context().setExtraHTTPHeaders({ "x-real-ip": novoIp() });
    await page.goto(mensagem.link as string);
    await page.getByRole("button", { name: "Entrar", exact: true }).click();
    await page.waitForURL(/\/conta\/em-analise/);
    telas.push({ rotulo: "em análise", email: e1, ip: ipA, tela: await telaDe(page) });
  });
  expect(await chaveAberta()).toBe("false");

  // A tela e a URL de cada passo.
  for (const { rotulo, email, ip, tela } of telas) {
    expect.soft(emailEm(tela.html, email), `${rotulo}: e-mail no HTML`).toBe(false);
    expect.soft(ipEm(tela.html, ip), `${rotulo}: IP no HTML`).toBe(false);
    expect.soft(emailEm(tela.titulo, email), `${rotulo}: e-mail no título`).toBe(false);
    expect.soft(ipEm(tela.titulo, ip), `${rotulo}: IP no título`).toBe(false);
  }
  // Controle positivo da captura: ela viu navegação de verdade (e a página do pedido).
  expect(urls.length).toBeGreaterThan(5);
  expect(urls.some((u) => u.endsWith("/cadastro"))).toBe(true);
  for (const u of urls) {
    for (const e of todosEmails)
      expect.soft(emailEm(u, e), `URL com e-mail: ${u.slice(0, 40)}`).toBe(false);
    for (const ip of todosIps)
      expect.soft(ipEm(u, ip), `URL com IP: ${u.slice(0, 40)}`).toBe(false);
  }

  // A fila de moderação do Admin, sem `?ver`: o e-mail do aceito não está no HTML (só o identificador curto) e a linha existe.
  await entrarComoAdmin(admin, "admin-sem-email-em-log");
  const idCurto = await lerTexto(
    "select left(id::text, 8) as t from admin.convite where email_norm = $1",
    [e1],
  );
  await admin.goto(FILA);
  await expect(
    admin.locator(`[data-slot="cadastro-da-fila"][data-cadastro="${idCurto}"]`),
  ).toHaveCount(1);
  const htmlDaFila = await (await admin.request.get(FILA)).text();
  expect(htmlDaFila.length).toBeGreaterThan(500);
  expect(emailEm(htmlDaFila, e1)).toBe(false);
  expect(emailEm(await admin.content(), e1)).toBe(false);
  for (const ip of todosIps) expect(ipEm(htmlDaFila, ip)).toBe(false);
  await admin.close();

  // O console do navegador, de TODAS as páginas envolvidas (a do pedido e a do Admin): nenhum e-mail nem IP, em nenhuma forma do detector.
  const textoConsole = [...consolePagina, ...consoleAdmin].join("\n");
  for (const e of [e1, ...todosEmails]) {
    expect.soft(emailEm(textoConsole, e), "e-mail no console do navegador").toBe(false);
  }
  for (const ip of todosIps)
    expect.soft(ipEm(textoConsole, ip), "IP no console do navegador").toBe(false);

  // O registro do servidor desta execução: nenhum dos e-mails nem dos IPs, em nenhuma forma do detector.
  await page.waitForTimeout(1500);
  const registro = lerLogServidor();
  expect(registro.length).toBeGreaterThanOrEqual(antesDoLog);
  for (const e of [...todosEmails]) {
    expect.soft(procurarNoLogEmQualquerForma(e), "e-mail no registro do servidor").toBe(false);
  }
  for (const ip of todosIps)
    expect.soft(ipEm(registro, ip), "IP no registro do servidor").toBe(false);
});

test("instrumento: a busca acha o e-mail e o IP plantados (registro, URL, HTML) e não acha texto limpo", async ({
  page,
}) => {
  const email = novoEmail("plantado");
  const ip = novoIp();

  // (1) Registro: um arquivo de teste com uma linha plantada, lido pela MESMA função do teste real.
  const antes = process.env.JNF_LOG_SERVIDOR;
  const pasta = mkdtempSync(join(tmpdir(), "jnf-controle-log-"));
  const arquivo = join(pasta, "servidor.log");
  try {
    writeFileSync(
      arquivo,
      `GET /cadastro 200\n{"contexto":"x","valor":"${email.toUpperCase()}"} de ${ip}\n`,
    );
    process.env.JNF_LOG_SERVIDOR = arquivo;
    expect(procurarNoLogEmQualquerForma(email)).toBe(true);
    expect(ipEm(lerLogServidor(), ip)).toBe(true);
    writeFileSync(arquivo, "GET /cadastro 200\n{}\n");
    expect(procurarNoLogEmQualquerForma(email)).toBe(false);
    expect(ipEm(lerLogServidor(), ip)).toBe(false);
  } finally {
    if (antes === undefined) delete process.env.JNF_LOG_SERVIDOR;
    else process.env.JNF_LOG_SERVIDOR = antes;
  }

  // (2) URL: uma navegação plantada com o e-mail é vista pela captura e achada pela busca.
  const urls = capturarUrls(page);
  await page.goto(`/${PREFIXO}-nao-existe?e=${encodeURIComponent(email)}`);
  expect(urls.some((u) => emailEm(u, email))).toBe(true);
  expect(urls.some((u) => emailEm(u, `${PREFIXO}-outro-999${DOMINIO}`))).toBe(false);

  // (2b) Console do navegador: um `console.log` e um erro não tratado plantados com o e-mail e o IP são vistos pela captura e achados.
  const consolePlantado = capturarConsole(page);
  await page.evaluate(
    ([e, i]) => {
      console.warn(`pedido de ${e}`);
      setTimeout(() => {
        throw new Error(`falha para ${i}`);
      }, 0);
    },
    [email, ip],
  );
  await page.waitForTimeout(300);
  const textoDoConsole = consolePlantado.join("\n");
  expect(emailEm(textoDoConsole, email)).toBe(true);
  expect(ipEm(textoDoConsole, ip)).toBe(true);
  expect(emailEm(textoDoConsole, `${PREFIXO}-outro-999${DOMINIO}`)).toBe(false);

  // (3) HTML plantado.
  expect(emailEm(`<p>${email}</p>`, email)).toBe(true);
  expect(ipEm(`<p>${ip}</p>`, ip)).toBe(true);
  expect(emailEm("<p>nada aqui</p>", email)).toBe(false);
});
