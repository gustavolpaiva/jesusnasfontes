import { expect, test } from "@playwright/test";
import { comCadastroAberto, travarChaveNoArquivo } from "../../support/cadastro-aberto-e2e";
import { convidarParaTeste, emailDeTeste, entrarPorLink } from "../../support/login-e2e";

// A apresentação pública (pedido do dono, 29/12/2026): quem chega sem conta precisa saber o que é o site, o que existe
// nele e quem o fez ANTES de ver um pedido de e-mail. Três páginas sem sessão: a inicial (`/`), o Estudo aberto
// (`/estudo-aberto`) e "Quem fez" (`/sobre`), mais o que o buscador e a prévia de link leem.
test.describe.configure({ mode: "serial", timeout: 120_000 });
// O convite depende da chave do cadastro: a trava a mantém desligada fora dos `comCadastroAberto`.
travarChaveNoArquivo(test);

const TITULO_DO_ESTUDO = "O que a história consegue afirmar";
// Telas de quem entrou: um link para elas levaria o visitante à entrada com o aviso de sessão terminada.
const DE_QUEM_ENTROU =
  /^\/(acervo|passagem|mapa|estudos|caderno|trilhas|conta|assistente|retornos|contribuir)(\/|$)/;

test("sem sessão: a raiz fica em / e apresenta o site, as Trilhas e quem fez", async ({ page }) => {
  const resposta = await page.goto("/");
  expect(resposta?.status()).toBe(200);
  await expect(page).toHaveURL(/\/$/);
  const pagina = page.locator("[data-slot='apresentacao']");
  await expect(pagina.getByRole("heading", { level: 1 })).toHaveText(
    "Estude Jesus sabendo de onde vem cada afirmação.",
  );
  await expect(pagina.getByRole("link", { name: "Ler um Estudo agora" })).toHaveAttribute(
    "href",
    "/estudo-aberto",
  );
  await expect(pagina.locator("[data-slot='trilhas'] > li")).toHaveCount(3);
  const quemFez = pagina.locator("[data-slot='quem-fez']");
  await expect(quemFez).toContainText("Gustavo Lopes Paiva");
  await expect(quemFez.getByRole("link", { name: "Ler mais sobre quem fez" })).toHaveAttribute(
    "href",
    "/sobre",
  );
  // Com o cadastro fechado (o padrão), a página não oferece um link para um 404 e diz que a entrada é por convite.
  await expect(pagina.locator("a[href='/cadastro']")).toHaveCount(0);
  await expect(pagina.locator("[data-slot='convite-da-apresentacao']")).toContainText(
    "só por convite",
  );
  await expect(
    pagina.locator("[data-slot='convite-da-apresentacao']").getByRole("link", {
      name: "Já tenho conta",
    }),
  ).toHaveAttribute("href", "/entrar");
});

test("com o cadastro aberto, a raiz e o Estudo aberto oferecem criar conta e avisam da análise", async ({
  page,
}) => {
  await comCadastroAberto(async () => {
    for (const rota of ["/", "/estudo-aberto"]) {
      await page.goto(rota);
      const convite = page.locator("[data-slot='convite-da-apresentacao']");
      await expect(convite, rota).toContainText("fica em análise");
      await expect(convite.getByRole("link", { name: "Criar conta" }), rota).toHaveAttribute(
        "href",
        "/cadastro",
      );
    }
  });
});

test("sem sessão: o Estudo aberto mostra o Estudo inteiro, sem nada de conta e sem link para tela de quem entrou", async ({
  page,
}) => {
  const resposta = await page.goto("/estudo-aberto");
  expect(resposta?.status()).toBe(200);
  await expect(page).toHaveURL(/\/estudo-aberto$/);
  const estudo = page.locator("[data-slot='estudo-aberto']");
  await expect(estudo.getByRole("heading", { level: 1 })).toHaveText(TITULO_DO_ESTUDO);
  // O corpo e o texto bíblico chegam (a Leitura vem por streaming).
  await expect(estudo.locator("[data-corpo-estudo]")).toContainText("Para hoje");
  await expect(estudo.getByRole("heading", { name: "Leitura" })).toBeVisible();
  await expect(estudo.locator("[data-versiculo], sup").first()).toBeVisible();
  // Controle positivo do instrumento: a página TEM links, e o filtro acha um link de tela de quem entrou quando ele existe.
  const destinos = await page
    .locator("main a[href]")
    .evaluateAll((nos) => nos.map((n) => n.getAttribute("href") ?? ""));
  expect(destinos.length).toBeGreaterThan(0);
  expect(DE_QUEM_ENTROU.test("/acervo/josefo-antiguidades")).toBe(true);
  expect(destinos.filter((d) => DE_QUEM_ENTROU.test(d))).toEqual([]);
  // Nada de conta: sem editor de Anotação e sem o botão de concluir.
  await expect(page.getByRole("textbox")).toHaveCount(0);
  await expect(page.getByRole("button", { name: /conclu/i })).toHaveCount(0);
});

test("sem sessão: Quem fez abre, em primeira pessoa, e o rodapé leva até lá", async ({ page }) => {
  await page.goto("/entrar");
  await expect(
    page.getByRole("contentinfo").getByRole("link", { name: "Quem fez" }),
  ).toHaveAttribute("href", "/sobre");
  await expect(
    page.locator("[data-slot='link-da-apresentacao']").getByRole("link"),
  ).toHaveAttribute("href", "/");
  const resposta = await page.goto("/sobre");
  expect(resposta?.status()).toBe(200);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Gustavo Lopes Paiva");
  await expect(page.getByRole("main")).toContainText("União do Vegetal");
  await expect(page.getByRole("main")).toContainText("Acredito em Jesus Cristo");
});

test("o buscador e a prévia de link têm o que ler: descrição, imagem, robots e sitemap", async ({
  page,
  request,
}) => {
  await page.goto("/");
  await expect(page.locator("meta[name='description']")).toHaveAttribute(
    "content",
    /de onde vem cada afirmação/,
  );
  const imagem = await page.locator("meta[property='og:image']").getAttribute("content");
  expect(imagem).toBeTruthy();
  const figura = await request.get(new URL(imagem as string).pathname);
  expect(figura.status()).toBe(200);
  expect(figura.headers()["content-type"]).toContain("image/png");

  const robots = await request.get("/robots.txt");
  expect(robots.status()).toBe(200);
  expect(await robots.text()).toMatch(/Sitemap: \S+\/sitemap\.xml/);

  const mapa = await request.get("/sitemap.xml");
  expect(mapa.status()).toBe(200);
  const xml = await mapa.text();
  for (const caminho of [
    "/estudo-aberto",
    "/sobre",
    "/creditos",
    "/privacidade",
    "/temas/sermao-do-monte",
  ]) {
    expect(xml, caminho).toContain(`${caminho}</loc>`);
  }
  // Nenhuma tela de quem entrou entra no sitemap.
  for (const caminho of ["/trilhas", "/acervo", "/mapa", "/caderno", "/admin"]) {
    expect(xml, caminho).not.toContain(`${caminho}</loc>`);
  }
});

test("com sessão: a raiz leva às Trilhas e o Estudo aberto continua abrindo", async ({ page }) => {
  const email = emailDeTeste("apresentacao");
  await convidarParaTeste(email);
  await entrarPorLink(page, email);
  await page.goto("/");
  await expect(page).toHaveURL(/\/trilhas$/);
  await page.goto("/estudo-aberto");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(TITULO_DO_ESTUDO);
});
