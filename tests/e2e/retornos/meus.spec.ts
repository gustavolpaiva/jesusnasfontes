import { randomBytes } from "node:crypto";
import { expect as esperar, test } from "@playwright/test";
import {
  convidarParaTeste,
  emailDeTeste,
  entrarPorLink,
  escrever,
  idDoUsuario,
} from "../../support/login-e2e";
import {
  limparRetornosPorPrefixo,
  type RetornosSemeados,
  semearRetornos,
} from "../../support/retornos-e2e";

// "Meus retornos" do Estudante (plano 06-15; RET-06; AD6-03; T-06-27). Os Retornos são SINTÉTICOS, semeados pela semente real (a decisão
// passa pela função do banco) no banco descartável da execução. O texto do Retorno NÃO é reexibido ao Estudante; cada linha é achada pelo
// motivo da decisão (decididos) ou pela referência (pendente), ambos com o prefixo da execução. Um segundo Estudante nunca vê nada do 1º.
test.describe.configure({ mode: "default", timeout: 120_000 });
const expect = esperar.configure({ timeout: 30000 });

const PAGINA = "/retornos";

let prefixo = "";
let prefixoDeOutro = "";
let emailDoDono = "";
let emailDeOutro = "";
let dono: RetornosSemeados;
let outro: RetornosSemeados;

// biome-ignore lint/correctness/noEmptyPattern: o Playwright exige o padrão de desestruturação no primeiro argumento
test.beforeAll(async ({}, info) => {
  const sufixo = `${info.project.name} ${randomBytes(4).toString("hex")}`;
  prefixo = `Meus ${sufixo}`;
  prefixoDeOutro = `Alheio ${sufixo}`;
  emailDoDono = emailDeTeste("dono-dos-retornos");
  emailDeOutro = emailDeTeste("outro-de-retornos");
  await convidarParaTeste(emailDoDono);
  await convidarParaTeste(emailDeOutro);
  const donoId = await idDoUsuario(emailDoDono);
  dono = await semearRetornos(prefixo, donoId, { pendentes: 1, acatados: 1, recusados: 1 });
  outro = await semearRetornos(prefixoDeOutro, await idDoUsuario(emailDeOutro), {
    pendentes: 1,
    acatados: 1,
    recusados: 1,
  });
  // Datas conhecidas: 02:30 UTC de 6 de março de 2025 é 23:30 do dia 5 em Brasília (prova o fuso); ano só porque não é o corrente.
  await escrever("update privado.retorno set criado_em = $2::timestamptz where id = $1", [
    dono.acatados[0]?.id as string,
    "2025-03-06T02:30:00Z",
  ]);
  // Referência na pendente: só texto, nunca ligação.
  await escrever("update privado.retorno set referencia = $2 where id = $1", [
    dono.pendentes[0]?.id as string,
    `${prefixo} referência <i>literal</i>`,
  ]);
});

test.afterAll(async () => {
  if (dono) await limparRetornosPorPrefixo(prefixo, dono);
  if (outro) await limparRetornosPorPrefixo(prefixoDeOutro, outro);
});

async function entrar(browser: import("@playwright/test").Browser, email: string) {
  const contexto = await browser.newContext();
  const pagina = await contexto.newPage();
  await entrarPorLink(pagina, email);
  return { contexto, pagina };
}

test("anônimo vai à entrada", async ({ page }) => {
  await page.goto(PAGINA);
  await expect(page).toHaveURL(/\/entrar/);
});

test("o Estudante lê pendente, acatado e recusado, com o motivo certo, a data em Brasília e sem identificar o Admin", async ({
  browser,
}) => {
  const { contexto, pagina } = await entrar(browser, emailDoDono);
  try {
    const erros: string[] = [];
    pagina.on("pageerror", (e) => erros.push(e.message));
    await pagina.goto(PAGINA);
    await expect(pagina.getByRole("heading", { level: 1, name: "Meus retornos" })).toBeVisible();
    await expect(pagina.getByRole("link", { name: "Enviar um retorno" }).first()).toHaveAttribute(
      "href",
      "/retornos/enviar",
    );

    const itens = pagina.locator('[data-slot="retorno-meu"]');
    await expect(itens).toHaveCount(3);
    const acatado = itens.filter({ hasText: dono.acatados[0]?.motivoDaDecisao as string });
    const recusado = itens.filter({ hasText: dono.recusados[0]?.motivoDaDecisao as string });
    const pendente = itens.filter({ hasText: `${prefixo} referência` });
    await expect(acatado).toHaveCount(1);
    await expect(recusado).toHaveCount(1);
    await expect(pendente).toHaveCount(1);

    await expect(acatado.locator('[data-slot="selo-de-situacao"]')).toContainText("Acatado");
    await expect(recusado.locator('[data-slot="selo-de-situacao"]')).toContainText("Recusado");
    await expect(pendente.locator('[data-slot="selo-de-situacao"]')).toContainText("Pendente");
    await expect(acatado.getByText("Situação: Acatado")).toHaveCount(1);
    await expect(acatado).toContainText("Acatado quer dizer que o Admin leu e concordou");
    await expect(recusado).not.toContainText("Acatado quer dizer");

    await expect(acatado).toContainText("Motivo da decisão");
    await expect(pendente).not.toContainText("Motivo da decisão");
    await expect(acatado).toContainText("Enviado em 5 de março de 2025");
    await expect(acatado).toContainText(/Decidido em \d{1,2} de \p{L}+/u);
    await expect(pagina.locator("main")).not.toContainText(/UTC|GMT/);

    // A referência é texto: a marcação sai literal e nada vira ligação. O texto do Retorno não é reexibido.
    await expect(pendente.locator("i")).toHaveCount(0);
    await expect(pagina.locator('[data-slot="retorno-meu"] a')).toHaveCount(0);
    await expect(pagina.locator("main")).not.toContainText(dono.pendentes[0]?.texto as string);

    // AD6-03: nem id nem e-mail de Admin; T-06-27: nada do outro Estudante.
    const html = await pagina.locator("main").innerHTML();
    expect(html).not.toContain(dono.adminUsuarioId as string);
    expect(html.toLowerCase()).not.toMatch(/@convite\.example|@exemplo\.invalid/);
    await expect(pagina.getByText(prefixoDeOutro, { exact: false })).toHaveCount(0);
    await expect(
      pagina.getByText(outro.acatados[0]?.motivoDaDecisao as string, { exact: false }),
    ).toHaveCount(0);

    await expect(pagina.locator('main [role="alert"]')).toHaveCount(0);
    expect(erros).toEqual([]);
  } finally {
    await contexto.close();
  }
});

test("B, logado, não vê nenhum marcador de A", async ({ browser }) => {
  const { contexto, pagina } = await entrar(browser, emailDeOutro);
  try {
    await pagina.goto(PAGINA);
    await expect(pagina.locator('[data-slot="retorno-meu"]')).toHaveCount(3);
    await expect(pagina.getByText(prefixo, { exact: false })).toHaveCount(0);
    await expect(
      pagina.getByText(dono.acatados[0]?.motivoDaDecisao as string, { exact: false }),
    ).toHaveCount(0);
    // Controle positivo: ele vê os SEUS.
    await expect(
      pagina.getByText(outro.acatados[0]?.motivoDaDecisao as string, { exact: false }),
    ).toHaveCount(1);
  } finally {
    await contexto.close();
  }
});

test("cursor adulterado volta à primeira página", async ({ browser }) => {
  const { contexto, pagina } = await entrar(browser, emailDoDono);
  try {
    await pagina.goto(`${PAGINA}?cursor=isto-nao-e-um-cursor`);
    await expect(pagina.getByRole("heading", { level: 1, name: "Meus retornos" })).toBeVisible();
    await expect(pagina.locator('[data-slot="retorno-meu"]')).toHaveCount(3);
  } finally {
    await contexto.close();
  }
});

test("sem nenhum retorno: estado vazio com o caminho para enviar", async ({ browser }) => {
  const vazio = emailDeTeste("sem-retorno");
  await convidarParaTeste(vazio);
  const { contexto, pagina } = await entrar(browser, vazio);
  try {
    await pagina.goto(PAGINA);
    await expect(pagina.getByText("Você ainda não enviou nenhum retorno")).toBeVisible();
    await expect(pagina.getByRole("link", { name: "Enviar um retorno" }).first()).toHaveAttribute(
      "href",
      "/retornos/enviar",
    );
    await expect(pagina.locator('[data-slot="retorno-meu"]')).toHaveCount(0);
    await expect(pagina.locator('main [role="alert"]')).toHaveCount(0);
  } finally {
    await contexto.close();
  }
});
