import { expect, test } from "@playwright/test";
import { comCadastroAberto, travarChaveNoArquivo } from "../../support/cadastro-aberto-e2e";
import { esperarHidratado } from "../../support/hidratacao";
import { convidarParaTeste, emailDeTeste, entrarPorLink } from "../../support/login-e2e";

// A página Contribuir (pedido do dono, 10/12/2026): só liga ao que já existe, e o projeto aberto, gratuito e filantrópico fica evidente
// (rodapé global, convite em /contribuir, créditos e, com o cadastro aberto, a entrada).
test.describe.configure({ mode: "serial", timeout: 120_000 });
// O texto de entrada e a página dependem da chave: a trava a mantém desligada fora dos `comCadastroAberto` (ver `segurarTravaDaChave`).
travarChaveNoArquivo(test);

const FRASE_DO_RODAPE = "Projeto filantrópico, gratuito e de código aberto.";

test("sem sessão: /contribuir leva à entrada e o rodapé da entrada traz a frase e o link", async ({
  page,
}) => {
  await page.goto("/contribuir");
  await expect(page).toHaveURL(/\/entrar/);
  const rodape = page.getByRole("contentinfo");
  await expect(rodape).toContainText(FRASE_DO_RODAPE);
  await expect(rodape.getByRole("link", { name: "Como contribuir" })).toHaveAttribute(
    "href",
    "/contribuir",
  );
  // Controle negativo: com o cadastro fechado (o padrão), a entrada não oferece um link para um 404.
  await expect(page.locator("[data-slot='convite-cadastro']")).toHaveCount(0);
  await expect(page.getByText("Este site é de um grupo fechado.")).toBeVisible();
  await expect(
    page.getByText("Ainda não tem convite? Peça a quem organiza o grupo."),
  ).toBeVisible();
});

test("sem sessão: /creditos fala do projeto aberto, filantrópico e da licença MIT", async ({
  page,
}) => {
  await page.goto("/creditos");
  const aberto = page.locator("[data-slot='creditos-projeto-aberto']");
  await expect(aberto).toContainText("filantrópico");
  await expect(aberto).toContainText("código aberto");
  await expect(aberto).toContainText("MIT");
  await expect(page.getByRole("contentinfo")).toContainText(FRASE_DO_RODAPE);
});

test("com o cadastro aberto, a entrada é neutra e tem uma só linha de convite", async ({
  page,
}) => {
  await comCadastroAberto(async () => {
    await page.goto("/entrar");
    const convite = page.locator("[data-slot='convite-cadastro']");
    await expect(convite).toBeVisible();
    await expect(page.getByText("Digite seu e-mail e enviaremos o acesso.")).toBeVisible();
    await expect(page.getByText("grupo fechado")).toHaveCount(0);
    await expect(page.getByText("Peça a quem organiza o grupo")).toHaveCount(0);
    await expect(page.getByText("Ainda não tem conta?")).toHaveCount(1);
    await expect(convite.getByRole("link", { name: "Crie a sua" })).toHaveAttribute(
      "href",
      "/cadastro",
    );
  });
});

test("logado: os dois blocos, o convite e os quatro links certos; o Menu tem Contribuir; o rodapé também", async ({
  page,
}) => {
  const email = emailDeTeste("contribuir");
  await convidarParaTeste(email);
  await entrarPorLink(page, email);
  await page.setViewportSize({ width: 390, height: 800 });
  await page.goto("/contribuir");
  await expect(page.getByRole("heading", { level: 1, name: "Contribuir" })).toBeVisible();

  const convite = page.locator("[data-slot='convite-projeto-aberto']");
  await expect(convite).toContainText("aberto, gratuito e filantrópico");
  await expect(convite).toContainText("documentos (como link)");

  const fonte = page.getByRole("region", { name: "Propor uma fonte" });
  await expect(fonte.getByRole("link", { name: "Propor uma fonte" })).toHaveAttribute(
    "href",
    "/acervo/propor",
  );
  await expect(fonte.getByRole("link", { name: "Minhas propostas" })).toHaveAttribute(
    "href",
    "/acervo/propostas",
  );
  const retorno = page.getByRole("region", { name: "Enviar um retorno" });
  await expect(retorno.getByRole("link", { name: "Enviar um retorno" })).toHaveAttribute(
    "href",
    "/retornos/enviar",
  );
  await expect(retorno.getByRole("link", { name: "Meus retornos" })).toHaveAttribute(
    "href",
    "/retornos",
  );
  await expect(
    page.getByText("Não envie arquivos nem dados pessoais. Links passam por curadoria"),
  ).toBeVisible();
  // Nenhum campo de arquivo nem formulário na página.
  await expect(page.locator("main input, main form, main textarea")).toHaveCount(0);

  // O rodapé global com sessão.
  await expect(page.getByRole("contentinfo")).toContainText(FRASE_DO_RODAPE);

  // O Menu tem Contribuir; o cabeçalho de 1024 px em diante não (medido: quebraria os rótulos).
  const botao = page.getByRole("button", { name: "Abrir menu" });
  await esperarHidratado(botao);
  await botao.click();
  const destinos = page
    .getByRole("dialog", { name: "Menu" })
    .getByRole("navigation", { name: "Navegação do menu" });
  await expect(destinos.getByRole("link")).toHaveText([
    "Trilhas",
    "Acervo",
    "Mapa",
    "Caderno",
    "Conta",
    "Contribuir",
  ]);
  await page.keyboard.press("Escape");
  await page.setViewportSize({ width: 1024, height: 800 });
  await expect(
    page
      .getByRole("navigation", { name: "Seções" })
      .filter({ visible: true })
      .getByRole("link", { name: "Contribuir" }),
  ).toHaveCount(0);
});
