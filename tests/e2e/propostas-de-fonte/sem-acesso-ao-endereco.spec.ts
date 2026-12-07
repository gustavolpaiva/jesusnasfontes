import { randomBytes } from "node:crypto";
import { expect as esperar, type Locator, type Page, test } from "@playwright/test";
import { mensagemDeCampo } from "../../../src/modules/propostas-de-fonte/textos";
import { esperarHidratado } from "../../support/hidratacao";
import { entrarComoAdmin } from "../../support/login-admin-e2e";
import {
  contar,
  convidarParaTeste,
  emailDeTeste,
  entrarPorLink,
  escrever,
  idDoUsuario,
} from "../../support/login-e2e";
import {
  conferirBancoDescartavel,
  conferirTetosDaSemente,
} from "../../support/propostas-de-fonte-e2e";
import {
  iniciarServidorDeControle,
  type ServidorDeControle,
} from "../../support/servidor-de-controle";

// PROP-02 PROVADO COM O SERVIDOR DE CONTROLE (plano 05-21; gatilhos 2 e 5; T-05-58 a T-05-60). O Endereço da Proposta aponta para um
// servidor de controle SÓ em 127.0.0.1 (G10); o percurso real (enviar, "Minhas propostas", fila do Admin com filtros, aprovar, reler)
// roda, e a contagem final tem de ser zero conexões e zero requisições. O zero só vale com o CONTROLE POSITIVO no mesmo teste (o próprio
// teste segue o endereço e o servidor conta 1 e 1; depois `reiniciar()`), e com a prova de que o caminho de código foi o real (a tela do
// Admin MOSTRA o endereço como texto, então a Proposta foi lida e renderizada). O formulário não tem arquivo e os cinco endereços de
// esquema perigoso ou com credencial são recusados sem gravar.
// Critério declarado antes: contagem final {0,0}; `a[href]` com o endereço inexistente; endereço inteiro como texto na fila do Admin.
// Contrato real (05-19): a tela do Estudante NÃO exibe o endereço (nem como texto); a prova ali é a ausência de ligação e de requisição.
// Só `--project=computador --workers=1`. WebKit e aparelho real: NÃO EXERCIDOS.
test.describe.configure({ mode: "default", timeout: 240_000 });
const expect = esperar.configure({ timeout: 30000 });

const FILA = "/admin/acervo/propostas";
const MINHAS = "/acervo/propostas";
const PROPOR = "/acervo/propor";
const marca = randomBytes(5).toString("hex");
const donos: string[] = [];
let controle: ServidorDeControle;

test.beforeAll(async () => {
  controle = await iniciarServidorDeControle();
});

test.afterAll(async () => {
  await controle?.fechar();
  conferirBancoDescartavel(process.env.DATABASE_URL_OWNER);
  for (const id of donos) {
    const alvos = await contar(
      "select count(*) as n from privado.proposta_de_fonte where estudante_id = $1",
      [id],
    );
    conferirTetosDaSemente(alvos, alvos);
    await escrever(
      "delete from admin.tarefa_de_ficha where proposta_id in (select id from privado.proposta_de_fonte where estudante_id = $1)",
      [id],
    );
    await escrever("delete from privado.proposta_de_fonte where estudante_id = $1", [id]);
  }
});

const linhaDaFila = (page: Page, t: string) =>
  page.locator('[data-slot="proposta-da-fila"]').filter({ hasText: t });
const minha = (page: Page, t: string) =>
  page.locator('[data-slot="proposta-minha"]').filter({ hasText: t });
const campo = (page: Page, nome: string) => page.getByLabel(nome, { exact: true });
const botaoEnviar = (page: Page) =>
  page.getByRole("button", { name: "Enviar proposta", exact: true });

async function abrirFormulario(page: Page) {
  await page.goto(PROPOR);
  await esperarHidratado(botaoEnviar(page));
}

async function preencher(page: Page, v: Record<string, string>) {
  await campo(page, "Autor").fill(v.autor as string);
  await campo(page, "Título").fill(v.titulo as string);
  await campo(page, "Edição").fill(v.edicao as string);
  await campo(page, "Motivo").fill(v.motivo as string);
  await campo(page, "Endereço (opcional)").fill(v.endereco as string);
}

async function acharNaFila(page: Page, filtro: string, t: string): Promise<Locator> {
  await page.goto(`${FILA}?filtro=${filtro}`);
  await expect(page.getByRole("heading", { level: 1, name: "Propostas de fonte" })).toBeVisible();
  for (let i = 0; i < 10; i++) {
    if ((await linhaDaFila(page, t).count()) > 0) break;
    const mais = page.getByRole("link", { name: "Mostrar mais" });
    if ((await mais.count()) === 0) break;
    await mais.first().click();
    await page.waitForLoadState("domcontentloaded");
  }
  return linhaDaFila(page, t);
}

test("PROP-02: o endereço da Proposta nunca é acessado, com controle positivo, e não há arquivo", async ({
  page,
  browser,
}) => {
  // CONTROLE NEGATIVO inicial e POSITIVO: o instrumento sabe contar.
  expect(controle.contagem()).toEqual({ conexoes: 0, requisicoes: 0 });
  const resposta = await fetch(controle.url(`/controle-${marca}`));
  expect(resposta.status).toBe(200);
  expect(controle.contagem()).toEqual({ conexoes: 1, requisicoes: 1 });
  controle.reiniciar();
  expect(controle.contagem()).toEqual({ conexoes: 0, requisicoes: 0 });

  const emailA = emailDeTeste("sem-acesso");
  await convidarParaTeste(emailA);
  await entrarPorLink(page, emailA);
  donos.push(await idDoUsuario(emailA));
  const endereco = controle.url(`/proposta-${marca}`);
  const v = {
    autor: `Sem acesso autor ${marca}`,
    titulo: `Sem acesso obra ${marca}`,
    edicao: `Sem acesso edicao ${marca}`,
    motivo: `Sem acesso motivo ${marca}`,
    endereco,
  };
  const motivoDecisao = `Sem acesso decisao ${marca}: vale escrever a ficha.`;

  const contextoDoAdmin = await browser.newContext();
  try {
    const admin = await contextoDoAdmin.newPage();
    await entrarComoAdmin(admin, "admin-sem-acesso");

    // O formulário: sem arquivo, sem multipart.
    await abrirFormulario(page);
    await expect(page.locator('input[type="file"]')).toHaveCount(0);
    const enctype = await page
      .locator("form")
      .evaluate((f) => (f as HTMLFormElement).enctype.toLowerCase());
    expect(enctype).not.toMatch(/multipart/);
    expect(enctype).toBe("application/x-www-form-urlencoded"); // controle: o leitor leu um valor de verdade

    // Cinco endereços proibidos: recusados no campo, nada gravado, servidor de controle em zero.
    const proibidos = [
      "javascript:alert(1)",
      "data:text/plain,x",
      "file:///etc/hosts",
      "ftp://exemplo.invalid/x",
      "http://usuario:senha@exemplo.invalid/",
    ];
    const contarDoDono = () =>
      contar("select count(*) as n from privado.proposta_de_fonte where estudante_id = $1", [
        donos[0] as string,
      ]);
    for (const ruim of proibidos) {
      await abrirFormulario(page);
      await preencher(page, { ...v, endereco: ruim });
      await botaoEnviar(page).click();
      await expect(page.getByText(mensagemDeCampo("endereco", "endereco"))).toBeVisible();
      await expect(campo(page, "Endereço (opcional)")).toHaveAttribute("aria-invalid", "true");
      expect(await contarDoDono(), `gravou: ${ruim}`).toBe(0);
    }

    // Envio válido com o endereço do servidor de controle.
    await abrirFormulario(page);
    await preencher(page, v);
    await botaoEnviar(page).click();
    await expect(page.getByRole("heading", { level: 2, name: "Proposta enviada" })).toBeVisible();
    expect(await contarDoDono()).toBe(1);

    // "Minhas propostas": a Proposta está lá; sem ligação para o endereço.
    await page.goto(MINHAS);
    await expect(minha(page, v.titulo)).toHaveCount(1);
    await expect(page.locator(`a[href*="${marca}"]`)).toHaveCount(0);
    await expect(page.locator(`a[href^="http://127.0.0.1"]`)).toHaveCount(0);

    // Fila do Admin: o endereço aparece INTEIRO como texto (prova que a Proposta foi lida e renderizada), sem ligação.
    const naFila = await acharNaFila(admin, "pendentes", v.titulo);
    await expect(naFila).toHaveCount(1);
    await expect(naFila.locator('[data-slot="endereco"]')).toHaveText(endereco);
    await expect(naFila.locator("a")).toHaveCount(0);
    await expect(admin.locator(`a[href*="${marca}"]`)).toHaveCount(0);

    // Filtros da fila e decisão (aprovar com motivo).
    for (const filtro of ["aprovadas", "recusadas"]) {
      await admin.goto(`${FILA}?filtro=${filtro}`);
      await expect(
        admin.getByRole("heading", { level: 1, name: "Propostas de fonte" }),
      ).toBeVisible();
    }
    const linha = await acharNaFila(admin, "pendentes", v.titulo);
    const aprovar = linha.getByRole("button", { name: "Aprovar", exact: true });
    await esperarHidratado(aprovar);
    await aprovar.click();
    const dialogo = admin.getByRole("alertdialog");
    await expect(dialogo).toBeVisible();
    await dialogo.getByLabel("Motivo da decisão").fill(motivoDecisao);
    await dialogo.getByRole("button", { name: "Aprovar", exact: true }).click();
    await expect(
      admin.getByRole("status").filter({ hasText: "Tarefa de ficha criada em rascunho" }),
    ).toBeVisible();
    const aprovada = await acharNaFila(admin, "aprovadas", v.titulo);
    await expect(aprovada).toHaveCount(1);
    await expect(aprovada.locator('[data-slot="endereco"]')).toHaveText(endereco);
    await expect(aprovada.locator("a")).toHaveCount(0);

    // O Estudante relê como aprovada.
    await page.goto(MINHAS);
    await expect(minha(page, v.titulo).locator('[data-slot="selo-de-situacao"]')).toContainText(
      "Aprovada",
    );
    await expect(minha(page, v.titulo).locator("a")).toHaveCount(0);
    await expect(page.locator(`a[href*="${marca}"]`)).toHaveCount(0);

    // Ociosidade e espera fixa: uma busca de prévia tardia teria tempo de aparecer.
    await page.waitForLoadState("networkidle");
    await admin.waitForLoadState("networkidle");
    await page.waitForTimeout(3000);

    // A MEDIÇÃO: zero conexões e zero requisições em todo o percurso (o controle positivo foi feito no começo, no mesmo teste).
    expect(controle.contagem()).toEqual({ conexoes: 0, requisicoes: 0 });
    expect(controle.requisicoes()).toEqual([]);
  } finally {
    await contextoDoAdmin.close();
  }
});
