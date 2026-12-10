import { randomBytes } from "node:crypto";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { expect as esperar, type Page, test } from "@playwright/test";
import { emitirFicha } from "../../../src/lib/humano";
import { RECUSA_DE_HUMANO } from "../../../src/lib/humano-comum";
import {
  comCadastroAberto,
  limparCadastroAberto,
  travarChaveNoArquivo,
} from "../../support/cadastro-aberto-e2e";
import { emailsPara } from "../../support/caixa-de-email";
import { esperarHidratado } from "../../support/hidratacao";
import {
  contar,
  convidarParaTeste,
  emailDeTeste,
  entrarPorLink,
  escrever,
  idDoUsuario,
  isolarIp,
  linhasDe,
} from "../../support/login-e2e";
import { conferirBancoDescartavel } from "../../support/propostas-de-fonte-e2e";

// Verificação de humano (armadilha e ficha de tempo, `src/lib/humano.ts`) nos QUATRO formulários, pela página real, a Server Action e o banco descartável
// (pedido do dono, 10/12/2026). Em cada um: com a armadilha preenchida a tela recusa com a frase genérica, o texto digitado fica e o banco NÃO muda
// (nenhum e-mail enviado, nenhuma linha gravada); e o controle positivo prova que o mesmo formulário, com a armadilha vazia, é aceito (a recusa era mesmo
// da armadilha). O mínimo de 3 s cai para 0 só no e2e (`JNF_E2E_ESPERA_MINIMA_MS`, scripts/dev/e2e.ts); o mínimo e a validade têm prova unitária.
// Com `CAPTURAS_ANTI_ROBO=<pasta>`, o teste do cadastro grava a captura de 390 px da recusa. Só `--project=computador`.
test.describe.configure({ mode: "default", timeout: 180_000 });
// O texto de /entrar e a 404 de /cadastro dependem da chave: a trava a mantém desligada fora dos `comCadastroAberto` (ver `segurarTravaDaChave`).
travarChaveNoArquivo(test);
const expect = esperar.configure({ timeout: 30000 });

const PREFIXO = `anti-robo-${randomBytes(4).toString("hex")}`;
const ARMADILHA = 'input[name="website"]';
const FICHA = 'input[name="ficha_de_tempo"]';
const donos: string[] = [];

test.afterAll(async () => {
  conferirBancoDescartavel(process.env.DATABASE_URL_OWNER);
  for (const d of donos) {
    await escrever("delete from privado.retorno where estudante_id = $1 and texto like $2", [
      d,
      `${PREFIXO}%`,
    ]);
    await escrever(
      "delete from privado.proposta_de_fonte where estudante_id = $1 and titulo like $2",
      [d, `${PREFIXO}%`],
    );
  }
  await limparCadastroAberto(PREFIXO);
});

const recusaVisivel = (page: Page) => page.getByText(RECUSA_DE_HUMANO);

async function novoEstudante(page: Page, apelido: string): Promise<string> {
  const email = emailDeTeste(apelido);
  await convidarParaTeste(email);
  await entrarPorLink(page, email, "Trilhas");
  const id = await idDoUsuario(email);
  donos.push(id);
  return id;
}

test("a armadilha é invisível e inalcançável para a pessoa, mas está no formulário", async ({
  page,
  browserName,
}) => {
  await isolarIp(page);
  await page.goto("/entrar");
  await esperarHidratado(page.getByLabel("E-mail"));
  const armadilha = page.locator(ARMADILHA);
  await expect(armadilha).toHaveCount(1);
  await expect(armadilha).toHaveAttribute("tabindex", "-1");
  await expect(armadilha).toHaveAttribute("autocomplete", "off");
  // Fora da tela e escondida de leitor de tela; a ficha é oculta e assinada pelo servidor (`<instante>.<64 hex>`).
  const caixa = await armadilha.boundingBox();
  expect((caixa?.x ?? 0) + (caixa?.width ?? 0)).toBeLessThan(0);
  await expect(page.locator('[data-slot="armadilha"]')).toHaveAttribute("aria-hidden", "true");
  await expect(page.locator(FICHA)).toHaveAttribute("value", /^\d{10,15}\.[0-9a-f]{64}$/);
  // O Tab não passa pela armadilha: do campo de e-mail vai ao botão. No WebKit (celular) o Tab do Safari só percorre controles com a opção do
  // sistema ligada e não chega ao botão: o mesmo motivo pelo qual `fase/teclado.spec.ts` pula o WebKit. O `tabindex=-1` acima segue medido nele.
  if (browserName === "webkit") return;
  await page.getByLabel("E-mail").focus();
  await page.keyboard.press("Tab");
  await expect(page.getByRole("button", { name: "Enviar acesso" })).toBeFocused();
});

test("/entrar: armadilha preenchida ou ficha ausente é recusada, sem e-mail; o formulário limpo envia", async ({
  page,
}) => {
  const endereco = emailDeTeste("anti-robo-entrar");
  await convidarParaTeste(endereco);
  // O convite já mandou o seu e-mail; o que se mede é o acréscimo (o link de acesso), que só a ação aceita envia.
  const doConvite = emailsPara(endereco).length;
  await isolarIp(page);
  await page.goto("/entrar");
  const campo = page.getByLabel("E-mail");
  await esperarHidratado(campo);
  await campo.fill(endereco);
  await page.locator(ARMADILHA).fill("http://spam.example");
  await page.getByRole("button", { name: "Enviar acesso" }).click();
  await expect(recusaVisivel(page)).toBeVisible();
  await expect(campo).toHaveValue(endereco);
  expect(emailsPara(endereco)).toHaveLength(doConvite);

  // Ficha ausente (robô que monta o POST sem ela): mesma recusa genérica.
  await page.locator(ARMADILHA).fill("");
  await page.locator(FICHA).evaluate((n) => n.remove());
  await page.getByRole("button", { name: "Enviar acesso" }).click();
  await expect(recusaVisivel(page)).toBeVisible();
  expect(emailsPara(endereco)).toHaveLength(doConvite);

  // Controle positivo: recarregado (ficha nova), com a armadilha vazia, o mesmo pedido segue.
  await page.goto("/entrar");
  await esperarHidratado(page.getByLabel("E-mail"));
  await page.getByLabel("E-mail").fill(endereco);
  await page.getByRole("button", { name: "Enviar acesso" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Verifique seu e-mail" })).toBeVisible();
  await expect.poll(() => emailsPara(endereco).length).toBeGreaterThan(doConvite);
});

test("/cadastro: armadilha preenchida é recusada, sem convite nem e-mail; o formulário limpo envia", async ({
  page,
}) => {
  const endereco = `${PREFIXO}-cadastro@exemplo.invalid`;
  await comCadastroAberto(async () => {
    await isolarIp(page);
    await page.goto("/cadastro");
    const campo = page.getByLabel("E-mail");
    await esperarHidratado(campo);
    await campo.fill(endereco);
    await page.locator(ARMADILHA).fill("http://spam.example");
    await page.getByRole("button", { name: "Receber o link" }).click();
    await expect(recusaVisivel(page)).toBeVisible();
    await expect(campo).toHaveValue(endereco);
    expect(emailsPara(endereco)).toHaveLength(0);
    expect(await linhasDe(endereco)).toEqual({ verificacoes: 0, usuarios: 0, convites: 0 });

    const pasta = process.env.CAPTURAS_ANTI_ROBO;
    if (pasta) {
      mkdirSync(pasta, { recursive: true });
      await page.setViewportSize({ width: 390, height: 844 });
      await recusaVisivel(page).scrollIntoViewIfNeeded();
      await page.screenshot({ path: path.join(pasta, "anti-robo-cadastro-recusa-390.png") });
      await page.setViewportSize({ width: 1280, height: 800 });
    }

    // Controle positivo: recarregado, armadilha vazia, o pedido segue (resposta única do cadastro).
    await page.goto("/cadastro");
    await esperarHidratado(page.getByLabel("E-mail"));
    await page.getByLabel("E-mail").fill(endereco);
    await page.getByRole("button", { name: "Receber o link" }).click();
    await expect(
      page.getByRole("heading", { level: 1, name: "Verifique seu e-mail" }),
    ).toBeVisible();
  });
});

test("/acervo/propor: armadilha preenchida é recusada e nada é gravado; o texto fica; limpo, a Proposta entra", async ({
  page,
}) => {
  const id = await novoEstudante(page, "anti-robo-proposta");
  const contarDe = () =>
    contar("select count(*) as n from privado.proposta_de_fonte where estudante_id = $1", [id]);
  const botao = page.getByRole("button", { name: "Enviar proposta", exact: true });
  const titulo = `${PREFIXO} titulo ${randomBytes(4).toString("hex")}`;
  await page.goto("/acervo/propor");
  await esperarHidratado(botao);
  await page.getByLabel("Autor", { exact: true }).fill("Autor de teste");
  await page.getByLabel("Título", { exact: true }).fill(titulo);
  await page.getByLabel("Edição", { exact: true }).fill("Edição de teste");
  await page.getByLabel("Motivo", { exact: true }).fill("Motivo de teste genérico.");
  await page.locator(ARMADILHA).fill("http://spam.example");
  await botao.click();
  await expect(recusaVisivel(page)).toBeVisible();
  await expect(page.getByLabel("Título", { exact: true })).toHaveValue(titulo);
  expect(await contarDe()).toBe(0);

  await page.locator(ARMADILHA).fill("");
  await botao.click();
  await expect(page.getByRole("heading", { name: "Proposta enviada" })).toBeVisible();
  expect(await contarDe()).toBe(1);
});

test("/retornos/enviar: armadilha preenchida é recusada e nada é gravado; o texto fica; limpo, o Retorno entra", async ({
  page,
}) => {
  const id = await novoEstudante(page, "anti-robo-retorno");
  const contarDe = () =>
    contar("select count(*) as n from privado.retorno where estudante_id = $1", [id]);
  const botao = page.getByRole("button", { name: "Enviar retorno", exact: true });
  const texto = `${PREFIXO} retorno ${randomBytes(4).toString("hex")}`;
  await page.goto("/retornos/enviar");
  await esperarHidratado(botao);
  await page.getByRole("radio", { name: "Ajuste", exact: true }).check();
  await page.getByRole("radio", { name: "O site", exact: true }).check();
  await page.getByLabel("O que você quer dizer", { exact: true }).fill(texto);
  await page.locator(ARMADILHA).fill("http://spam.example");
  await botao.click();
  await expect(recusaVisivel(page)).toBeVisible();
  await expect(page.getByLabel("O que você quer dizer", { exact: true })).toHaveValue(texto);
  expect(await contarDe()).toBe(0);

  await page.locator(ARMADILHA).fill("");
  await botao.click();
  await expect(page.getByRole("heading", { name: "Retorno enviado" })).toBeVisible();
  expect(await contarDe()).toBe(1);
});

// Ficha vencida (aba aberta há mais de 2 h): a recusa devolve uma ficha NOVA e o formulário a passa a usar, então o reenvio SEM recarregar a página
// segue. Antes disso a ficha vencida ficava no formulário e toda nova tentativa falhava para sempre. A ficha vencida é assinada aqui, com o segredo
// da execução (o mesmo do servidor de e2e) e o relógio de 3 h atrás: nenhum atalho em produção.
const TRES_HORAS_MS = 3 * 60 * 60 * 1000;
const FORMA_DA_FICHA = /^\d{10,15}\.[0-9a-f]{64}$/;
const fichaVencida = (escopo: string) =>
  emitirFicha(escopo, {
    agora: Date.now() - TRES_HORAS_MS,
    segredo: process.env.BETTER_AUTH_SECRET,
  });

/** Troca a ficha do formulário pela vencida e devolve a que a página trouxe. */
async function envelhecerFicha(page: Page, escopo: string): Promise<string> {
  const original = (await page.locator(FICHA).getAttribute("value")) ?? "";
  expect(original).toMatch(FORMA_DA_FICHA);
  const vencida = fichaVencida(escopo);
  await page.locator(FICHA).evaluate((n, v) => {
    (n as HTMLInputElement).value = v;
  }, vencida);
  return original;
}

/** Depois da recusa, a ficha em vigor não é nem a vencida nem a da página: o servidor devolveu uma nova, recém-emitida. */
async function esperarFichaNova(page: Page, original: string) {
  await expect.poll(async () => page.locator(FICHA).inputValue()).not.toBe(original);
  const agora = await page.locator(FICHA).inputValue();
  expect(agora).toMatch(FORMA_DA_FICHA);
  expect(Number(agora.split(".")[0])).toBeGreaterThan(Date.now() - 60_000);
}

test("/entrar: ficha vencida é recusada e o reenvio, sem recarregar, usa a ficha nova e passa", async ({
  page,
}) => {
  const endereco = emailDeTeste("anti-robo-vencida-entrar");
  await convidarParaTeste(endereco);
  const doConvite = emailsPara(endereco).length;
  await isolarIp(page);
  await page.goto("/entrar");
  const campo = page.getByLabel("E-mail");
  await esperarHidratado(campo);
  await campo.fill(endereco);
  const original = await envelhecerFicha(page, "entrar");
  await page.getByRole("button", { name: "Enviar acesso" }).click();
  await expect(recusaVisivel(page)).toBeVisible();
  await expect(campo).toHaveValue(endereco);
  expect(emailsPara(endereco)).toHaveLength(doConvite);
  await esperarFichaNova(page, original);

  await page.getByRole("button", { name: "Enviar acesso" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Verifique seu e-mail" })).toBeVisible();
  await expect.poll(() => emailsPara(endereco).length).toBeGreaterThan(doConvite);
});

test("/entrar sem hidratar (sem JavaScript): a página que a recusa devolve já traz a ficha nova e o reenvio passa", async ({
  browser,
  baseURL,
}) => {
  const endereco = emailDeTeste("anti-robo-vencida-sem-js");
  await convidarParaTeste(endereco);
  const doConvite = emailsPara(endereco).length;
  const contexto = await browser.newContext({ baseURL: baseURL as string });
  await contexto.route(/\/_next\/static\/.*\.js(\?.*)?$/, (rota) => rota.abort());
  const page = await contexto.newPage();
  await isolarIp(page);
  await page.goto("/entrar");
  await page.getByLabel("E-mail").fill(endereco);
  const original = await envelhecerFicha(page, "entrar");
  await page.getByRole("button", { name: "Enviar acesso" }).click();
  await expect(recusaVisivel(page)).toBeVisible();
  await expect(page.getByLabel("E-mail")).toHaveValue(endereco);
  expect(emailsPara(endereco)).toHaveLength(doConvite);
  await esperarFichaNova(page, original);

  await page.getByRole("button", { name: "Enviar acesso" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Verifique seu e-mail" })).toBeVisible();
  await contexto.close();
});

// Falha MÉDIA da revisão final (Codex): o "Enviar de novo" da etapa do código não passava pela verificação de humano. Agora o reenvio leva a ficha em
// vigor e a armadilha, recusa com a mesma frase genérica, devolve ficha nova e, com a ficha certa, reenvia o link como antes.
test("/entrar, etapa do código: o reenvio com ficha adulterada é recusado e o reenvio normal passa", async ({
  page,
}) => {
  const endereco = emailDeTeste("anti-robo-reenvio");
  await convidarParaTeste(endereco);
  await page.clock.install();
  await isolarIp(page);
  await page.goto("/entrar");
  await esperarHidratado(page.getByLabel("E-mail"));
  await page.getByLabel("E-mail").fill(endereco);
  await page.getByRole("button", { name: "Enviar acesso" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Verifique seu e-mail" })).toBeVisible();
  await expect.poll(() => emailsPara(endereco).length).toBeGreaterThan(0);
  const doPrimeiro = emailsPara(endereco).length;

  const reenviar = page.getByRole("button", { name: /^Enviar de novo/ });
  await page.clock.runFor(61_000);
  await expect(reenviar).toBeEnabled();
  // O reenvio traz a ficha em vigor e a armadilha (controle positivo de que os campos existem no formulário certo).
  await expect(page.locator(FICHA)).toHaveCount(1);
  await expect(page.locator(ARMADILHA)).toHaveCount(1);
  const original = (await page.locator(FICHA).getAttribute("value")) ?? "";
  expect(original).toMatch(FORMA_DA_FICHA);

  // Ficha adulterada (assinatura zerada): recusa genérica, nenhum e-mail novo.
  await page.locator(FICHA).evaluate((n) => {
    (n as HTMLInputElement).value = `${Date.now() - 60_000}.${"0".repeat(64)}`;
  }, null);
  await reenviar.click();
  await expect(recusaVisivel(page)).toBeVisible();
  expect(emailsPara(endereco)).toHaveLength(doPrimeiro);
  await esperarFichaNova(page, original);

  // Com a ficha nova (sem recarregar), o reenvio normal passa e o link chega de novo.
  await page.clock.runFor(61_000);
  await expect(reenviar).toBeEnabled();
  await reenviar.click();
  await expect(
    page.getByText("Se este e-mail tiver acesso, enviamos o link de novo."),
  ).toBeVisible();
  await expect.poll(() => emailsPara(endereco).length).toBeGreaterThan(doPrimeiro);
});

test("/entrar, etapa do código: o reenvio com a armadilha preenchida é recusado, com a resposta igual para e-mail sem conta", async ({
  page,
}) => {
  const semConta = emailDeTeste("anti-robo-reenvio-fora");
  await page.clock.install();
  await isolarIp(page);
  await page.goto("/entrar");
  await esperarHidratado(page.getByLabel("E-mail"));
  await page.getByLabel("E-mail").fill(semConta);
  await page.getByRole("button", { name: "Enviar acesso" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Verifique seu e-mail" })).toBeVisible();
  const reenviar = page.getByRole("button", { name: /^Enviar de novo/ });
  await page.clock.runFor(61_000);
  await expect(reenviar).toBeEnabled();
  await page.locator(ARMADILHA).evaluate((n) => {
    (n as HTMLInputElement).value = "http://spam.example";
  }, null);
  await reenviar.click();
  // A mesma frase genérica do e-mail com conta: nada revela se existe convite.
  await expect(recusaVisivel(page)).toBeVisible();
  await expect(page.getByText("Se este e-mail tiver acesso, enviamos o link de novo.")).toHaveCount(
    0,
  );
  expect(emailsPara(semConta)).toHaveLength(0);
});

test("/cadastro: ficha vencida é recusada e o reenvio, sem recarregar, usa a ficha nova e passa", async ({
  page,
}) => {
  const endereco = `${PREFIXO}-vencida-cadastro@exemplo.invalid`;
  await comCadastroAberto(async () => {
    await isolarIp(page);
    await page.goto("/cadastro");
    const campo = page.getByLabel("E-mail");
    await esperarHidratado(campo);
    await campo.fill(endereco);
    const original = await envelhecerFicha(page, "cadastro");
    await page.getByRole("button", { name: "Receber o link" }).click();
    await expect(recusaVisivel(page)).toBeVisible();
    await expect(campo).toHaveValue(endereco);
    expect(await linhasDe(endereco)).toEqual({ verificacoes: 0, usuarios: 0, convites: 0 });
    await esperarFichaNova(page, original);

    await page.getByRole("button", { name: "Receber o link" }).click();
    await expect(
      page.getByRole("heading", { level: 1, name: "Verifique seu e-mail" }),
    ).toBeVisible();
  });
});

test("/acervo/propor: ficha vencida é recusada e o reenvio, sem recarregar, usa a ficha nova e a Proposta entra", async ({
  page,
}) => {
  const id = await novoEstudante(page, "anti-robo-vencida-proposta");
  const contarDe = () =>
    contar("select count(*) as n from privado.proposta_de_fonte where estudante_id = $1", [id]);
  const botao = page.getByRole("button", { name: "Enviar proposta", exact: true });
  const titulo = `${PREFIXO} vencida ${randomBytes(4).toString("hex")}`;
  await page.goto("/acervo/propor");
  await esperarHidratado(botao);
  await page.getByLabel("Autor", { exact: true }).fill("Autor de teste");
  await page.getByLabel("Título", { exact: true }).fill(titulo);
  await page.getByLabel("Edição", { exact: true }).fill("Edição de teste");
  await page.getByLabel("Motivo", { exact: true }).fill("Motivo de teste genérico.");
  const original = await envelhecerFicha(page, "proposta");
  await botao.click();
  await expect(recusaVisivel(page)).toBeVisible();
  await expect(page.getByLabel("Título", { exact: true })).toHaveValue(titulo);
  expect(await contarDe()).toBe(0);
  await esperarFichaNova(page, original);

  await botao.click();
  await expect(page.getByRole("heading", { name: "Proposta enviada" })).toBeVisible();
  expect(await contarDe()).toBe(1);
});

test("/retornos/enviar: ficha vencida é recusada e o reenvio, sem recarregar, usa a ficha nova e o Retorno entra", async ({
  page,
}) => {
  const id = await novoEstudante(page, "anti-robo-vencida-retorno");
  const contarDe = () =>
    contar("select count(*) as n from privado.retorno where estudante_id = $1", [id]);
  const botao = page.getByRole("button", { name: "Enviar retorno", exact: true });
  const texto = `${PREFIXO} vencida ${randomBytes(4).toString("hex")}`;
  await page.goto("/retornos/enviar");
  await esperarHidratado(botao);
  await page.getByRole("radio", { name: "Ajuste", exact: true }).check();
  await page.getByRole("radio", { name: "O site", exact: true }).check();
  await page.getByLabel("O que você quer dizer", { exact: true }).fill(texto);
  const original = await envelhecerFicha(page, "retorno");
  await botao.click();
  await expect(recusaVisivel(page)).toBeVisible();
  await expect(page.getByLabel("O que você quer dizer", { exact: true })).toHaveValue(texto);
  expect(await contarDe()).toBe(0);
  await esperarFichaNova(page, original);

  await botao.click();
  await expect(page.getByRole("heading", { name: "Retorno enviado" })).toBeVisible();
  expect(await contarDe()).toBe(1);
});
