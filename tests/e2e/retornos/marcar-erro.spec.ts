import { randomBytes } from "node:crypto";
import { expect as esperar, type Page, test } from "@playwright/test";
import { paraEndereco } from "../../../src/modules/mapa/endereco-da-passagem";
import { removerFichas, semearFichas } from "../../support/ficha-e2e";
import { esperarHidratado } from "../../support/hidratacao";
import { entrarComoAdmin } from "../../support/login-admin-e2e";
import {
  convidarParaTeste,
  emailDeTeste,
  entrarPorLink,
  escrever,
  idDoUsuario,
} from "../../support/login-e2e";
import { ELEMENTOS } from "../../support/mapa-semente";

// "Informar um erro" a partir do conteúdo (pedido do dono, 10/12/2026): o link da Passagem, da ficha e do nó do Mapa leva ao formulário do
// Retorno já apontando o conteúdo; o envio aparece na fila do Admin com um link INTERNO ao conteúdo; parâmetro adulterado é ignorado e
// nunca aparece na página. Só `--project=computador`.
test.describe.configure({ mode: "default", timeout: 180_000 });
const expect = esperar.configure({ timeout: 30000 });

const CAPTURAS =
  "/Users/gustavolopespaiva/dev/Jesus/.planning/phases/06-retorno-e-abertura/visual/marcar-erro";
const sufixo = randomBytes(4).toString("hex");
const prefixo = `Marcar ${sufixo}`;
const donos: string[] = [];
const PASSAGEM = (() => {
  const e = paraEndereco(ELEMENTOS.passagemCompleta.inicio, ELEMENTOS.passagemCompleta.fim);
  if (!e) throw new Error("sem endereço da Passagem de teste");
  return e;
})();

test.afterAll(async () => {
  for (const d of donos) {
    await escrever("delete from privado.retorno where estudante_id = $1 and texto like $2", [
      d,
      `${prefixo}%`,
    ]);
  }
  await removerFichas(sufixo).catch(() => {});
});

const botao = (page: Page) => page.getByRole("button", { name: "Enviar retorno", exact: true });
const campoTexto = (page: Page) => page.getByLabel("O que você quer dizer", { exact: true });
const campoReferencia = (page: Page) => page.getByLabel("Referência (opcional)", { exact: true });
const sobre = (page: Page) => page.locator('[data-slot="sobre-o-conteudo"]');

/** Com marca: o token vai num campo ESCONDIDO e o campo "Referência" visível não existe; há o link para a tela limpa. */
async function esperarMarcaEscondida(page: Page, token: string): Promise<void> {
  await expect(campoReferencia(page)).toHaveCount(0);
  await expect(page.locator('input[name="referencia"]')).toHaveCount(0);
  const escondido = page.locator('input[type="hidden"][name="marca"]');
  await expect(escondido).toHaveCount(1);
  await expect(escondido).toHaveValue(token);
  await expect(page.getByRole("link", { name: "Não é sobre isto", exact: true })).toHaveAttribute(
    "href",
    "/retornos/enviar",
  );
}

/** Com marca o alvo é fixo: texto no bloco "Sobre", nenhum rádio de alvo, e o valor vai num campo escondido. */
async function esperarAlvoFixo(page: Page, rotulo: string, valor: string): Promise<void> {
  await expect(page.locator('[data-slot="alvo-fixo"]')).toHaveText(rotulo);
  await expect(page.getByRole("radio", { name: rotulo, exact: true })).toHaveCount(0);
  await expect(page.locator('input[type="radio"][name="alvo"]')).toHaveCount(0);
  await expect(page.locator('input[type="hidden"][name="alvo"]')).toHaveValue(valor);
}

async function novoEstudante(page: Page, apelido: string): Promise<void> {
  const email = emailDeTeste(apelido);
  await convidarParaTeste(email);
  await entrarPorLink(page, email, "Trilhas");
  donos.push(await idDoUsuario(email));
}

async function enviar(page: Page, texto: string): Promise<void> {
  await esperarHidratado(botao(page));
  await campoTexto(page).fill(texto);
  await botao(page).click();
  await expect(page.getByRole("heading", { level: 2, name: "Retorno enviado" })).toBeVisible();
}

async function naFilaDoAdmin(browser: import("@playwright/test").Browser, texto: string) {
  const contexto = await browser.newContext();
  const pagina = await contexto.newPage();
  await entrarComoAdmin(pagina, `admin-marcar-${sufixo}`);
  await pagina.goto("/admin/retornos");
  const linha = pagina.locator('[data-slot="retorno-da-fila"]').filter({ hasText: texto });
  await expect(linha).toHaveCount(1);
  return { linha, fechar: () => contexto.close() };
}

test("da Passagem: link, formulário pré-preenchido, envio e link interno na fila do Admin", async ({
  page,
  browser,
}) => {
  await novoEstudante(page, "marcar-passagem");
  await page.goto(`/passagem/${PASSAGEM}`);
  const link = page.getByRole("link", { name: "Informar um erro", exact: true });
  await expect(link).toHaveCount(1);
  for (const largura of [390, 1280]) {
    await page.setViewportSize({ width: largura, height: 900 });
    await page
      .locator("article header")
      .first()
      .screenshot({ path: `${CAPTURAS}-passagem-link-${largura}.png` });
  }
  await link.click();
  await expect(page).toHaveURL(/\/retornos\/enviar\?/);

  await expect(page.getByRole("radio", { name: "Correção", exact: true })).toBeChecked();
  await esperarAlvoFixo(page, "Uma Passagem", "passagem");
  // O título sai do conteúdo ("Mateus 14:13-21"), não da abreviatura da semente.
  await expect(sobre(page)).toContainText(/Sobre: .*14:13-21/);
  await esperarMarcaEscondida(page, `passagem:${PASSAGEM}`);

  await esperarHidratado(botao(page));
  for (const largura of [390, 1280]) {
    await page.setViewportSize({ width: largura, height: 1000 });
    await page.screenshot({ path: `${CAPTURAS}-formulario-${largura}.png`, fullPage: true });
  }
  const texto = `${prefixo} passagem com erro de teste`;
  await enviar(page, texto);

  const { linha, fechar } = await naFilaDoAdmin(browser, texto);
  try {
    await linha.scrollIntoViewIfNeeded();
    for (const largura of [390, 1280]) {
      await linha.page().setViewportSize({ width: largura, height: 900 });
      await linha.screenshot({ path: `${CAPTURAS}-fila-${largura}.png` });
    }
    const rota = linha.locator('[data-slot="conteudo-marcado"]');
    await expect(rota).toHaveAttribute("href", `/passagem/${PASSAGEM}`);
    await expect(linha.locator('[data-slot="referencia"]')).toHaveText(`passagem:${PASSAGEM}`);
  } finally {
    await fechar();
  }
});

test("da ficha: título lido do conteúdo, envio e link interno na fila", async ({
  page,
  browser,
}) => {
  const fichas = await semearFichas(sufixo);
  const slug = fichas.slugs.completa;
  await novoEstudante(page, "marcar-ficha");
  await page.goto(`/acervo/${slug}`);
  const titulo = (await page.getByRole("heading", { level: 1 }).innerText()).trim();
  await page.getByRole("link", { name: "Informar um erro", exact: true }).click();

  await esperarAlvoFixo(page, "Uma ficha", "ficha");
  await expect(page.getByRole("radio", { name: "Correção", exact: true })).toBeChecked();
  await expect(sobre(page)).toContainText(titulo);
  await esperarMarcaEscondida(page, `ficha:${slug}`);

  const texto = `${prefixo} ficha com erro de teste`;
  await enviar(page, texto);

  const { linha, fechar } = await naFilaDoAdmin(browser, texto);
  try {
    await expect(linha.locator('[data-slot="conteudo-marcado"]')).toHaveAttribute(
      "href",
      `/acervo/${slug}`,
    );
  } finally {
    await fechar();
  }
});

test("do Mapa: o nó leva ao formulário apontando o nó", async ({ page }) => {
  await novoEstudante(page, "marcar-mapa");
  await page.goto(`/mapa/no/pessoa/${ELEMENTOS.pessoas.jesus.id}`);
  await page.getByRole("link", { name: "Informar um erro", exact: true }).click();
  await esperarAlvoFixo(page, "O Mapa", "mapa");
  await esperarMarcaEscondida(page, `mapa:pessoa/${ELEMENTOS.pessoas.jesus.id}`);
  await expect(sobre(page)).toBeVisible();
  // "Não é sobre isto": tela limpa, sem marca, com o campo de referência de volta (link comum, sem JavaScript).
  await page.getByRole("link", { name: "Não é sobre isto", exact: true }).click();
  await expect(page).toHaveURL(/\/retornos\/enviar$/);
  await expect(sobre(page)).toHaveCount(0);
  await expect(page.locator('input[name="marca"]')).toHaveCount(0);
  await expect(campoReferencia(page)).toHaveValue("");
});

test("marca adulterada no campo escondido é ignorada: o retorno chega sem referência e sem link", async ({
  page,
  browser,
}) => {
  await novoEstudante(page, "marcar-escondido");
  await page.goto(
    `/retornos/enviar?tipo=correcao&alvo=passagem&ref=${encodeURIComponent(`passagem:${PASSAGEM}`)}`,
  );
  await esperarMarcaEscondida(page, `passagem:${PASSAGEM}`);
  const texto = `${prefixo} marca adulterada de teste`;
  await esperarHidratado(botao(page));
  await campoTexto(page).fill(texto);
  // Adultera DEPOIS de digitar (o React não reescreve o campo entre a adulteração e o envio).
  await page.locator('input[name="marca"]').evaluate((el) => {
    (el as HTMLInputElement).value = "<img src=x onerror=window.__xss=3>";
  });
  await botao(page).click();
  await expect(page.getByRole("heading", { level: 2, name: "Retorno enviado" })).toBeVisible();

  const { linha, fechar } = await naFilaDoAdmin(browser, texto);
  try {
    await expect(linha).toContainText("Nenhuma referência informada.");
    await expect(linha.locator('[data-slot="conteudo-marcado"]')).toHaveCount(0);
    await expect(linha.locator("a")).toHaveCount(0);
  } finally {
    await fechar();
  }
});

test("alvo trocado no envio (DOM, como sem JS): a marca é descartada e o retorno fica sem referência nem link", async ({
  page,
  browser,
}) => {
  await novoEstudante(page, "marcar-alvo-trocado");
  await page.goto(
    `/retornos/enviar?tipo=correcao&alvo=ficha&ref=${encodeURIComponent(`passagem:${PASSAGEM}`)}`,
  );
  await esperarAlvoFixo(page, "Uma Passagem", "passagem");
  const texto = `${prefixo} alvo trocado de teste`;
  await esperarHidratado(botao(page));
  await campoTexto(page).fill(texto);
  await page.locator('input[type="hidden"][name="alvo"]').evaluate((el) => {
    (el as HTMLInputElement).value = "site";
  });
  await botao(page).click();
  await expect(page.getByRole("heading", { level: 2, name: "Retorno enviado" })).toBeVisible();

  const { linha, fechar } = await naFilaDoAdmin(browser, texto);
  try {
    await expect(linha).toContainText("Correção · O site");
    await expect(linha).toContainText("Nenhuma referência informada.");
    await expect(linha.locator('[data-slot="conteudo-marcado"]')).toHaveCount(0);
  } finally {
    await fechar();
  }
});

test("marca acima do teto de versículos trocada no campo escondido: a ação a descarta (sem referência, sem link)", async ({
  page,
  browser,
}) => {
  await novoEstudante(page, "marcar-acima-do-teto");
  await page.goto(
    `/retornos/enviar?tipo=correcao&alvo=passagem&ref=${encodeURIComponent(`passagem:${PASSAGEM}`)}`,
  );
  await esperarMarcaEscondida(page, `passagem:${PASSAGEM}`);
  const texto = `${prefixo} acima do teto de teste`;
  await esperarHidratado(botao(page));
  await campoTexto(page).fill(texto);
  await page.locator('input[type="hidden"][name="marca"]').evaluate((el) => {
    (el as HTMLInputElement).value = "passagem:mt-1.1-28.20";
  });
  await botao(page).click();
  await expect(page.getByRole("heading", { level: 2, name: "Retorno enviado" })).toBeVisible();

  const { linha, fechar } = await naFilaDoAdmin(browser, texto);
  try {
    await expect(linha).toContainText("Correção · Uma Passagem");
    await expect(linha).toContainText("Nenhuma referência informada.");
    await expect(linha.locator('[data-slot="conteudo-marcado"]')).toHaveCount(0);
  } finally {
    await fechar();
  }
});

test("parâmetro adulterado ou de conteúdo inexistente é ignorado e nunca aparece na página", async ({
  page,
}) => {
  await novoEstudante(page, "marcar-adulterado");
  const HTML = "<img src=x onerror=window.__xss=1>";
  const casos = [
    `?tipo=correcao&alvo=${encodeURIComponent("<script>window.__xss=2</script>")}&ref=${encodeURIComponent(HTML)}`,
    `?tipo=zzz&alvo=site&ref=${encodeURIComponent("https://mal.example/x")}`,
    `?tipo=correcao&alvo=ficha&ref=${encodeURIComponent("ficha:nao-existe-mesmo")}`,
    `?tipo=correcao&alvo=passagem&ref=${encodeURIComponent("passagem:zz-99")}`,
    // Endereço válido, mas acima de 150 versículos: a página da Passagem responde 404, então a marca não vale.
    `?tipo=correcao&alvo=passagem&ref=${encodeURIComponent("passagem:mt-1.1-28.20")}`,
    "?tipo=correcao&tipo=ajuste&ref=ficha:a&ref=ficha:b",
  ];
  for (const consulta of casos) {
    const resposta = await page.goto(`/retornos/enviar${consulta}`);
    expect(resposta?.status()).toBe(200);
    await esperarHidratado(botao(page));
    await expect(sobre(page)).toHaveCount(0);
    await expect(campoReferencia(page)).toHaveValue("");
    // Só o que a pessoa vê e o markup do formulário: os <script> do framework (carga RSC, "onerror" do próprio Next) ficam de fora.
    const corpo = (
      (await page.locator("body").innerText()) + (await page.locator("form").innerHTML())
    ).toLowerCase();
    for (const proibido of ["mal.example", "onerror", "__xss", "nao-existe-mesmo", "zz-99"]) {
      expect(corpo, `${consulta} → ${proibido}`).not.toContain(proibido);
    }
    expect(await page.evaluate(() => (window as unknown as { __xss?: number }).__xss)).toBe(
      undefined,
    );
  }
  // Controle positivo: o valor válido isolado ainda pré-marca (a recusa acima não é página quebrada).
  await page.goto("/retornos/enviar?tipo=ajuste&alvo=site&ref=zzz");
  await expect(page.getByRole("radio", { name: "Ajuste", exact: true })).toBeChecked();
  await expect(page.getByRole("radio", { name: "O site", exact: true })).toBeChecked();
});
