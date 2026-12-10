import { expect as esperar, type Page, test } from "@playwright/test";
import { segurarTravaDaChave } from "../../support/cadastro-aberto-e2e";
import { esperarHidratado } from "../../support/hidratacao";
import { entrarComoAdmin } from "../../support/login-admin-e2e";
import {
  contar,
  convidarParaTeste,
  emailDeTeste,
  entrarPorLink,
  lerTexto,
} from "../../support/login-e2e";
import {
  conferirBancoDescartavel,
  vencerSegundoFatorDe,
} from "../../support/propostas-de-fonte-e2e";
import { confirmarSegundoFator } from "../../support/segundo-fator-e2e";

// A tela da chave do cadastro aberto (plano 06-31; ABRE-02, ABRE-03; AD6-10, AD6-25; T-06-57, T-06-58). Só o caminho de RECUSA é exercido
// aqui: o texto jurídico nasce NÃO liberado e este arquivo nunca o libera nem liga a chave (regra 17). O sucesso de ligar e desligar
// é provado no percurso 06-44, com o apoio do 06-34. O `afterAll` PROVA no banco descartável que a chave segue fechada, sem histórico novo.
test.describe.configure({ mode: "default", timeout: 120_000 });
const expect = esperar.configure({ timeout: 30000 });

const TELA = "/admin/cadastro-aberto";
const REFERENCIA = "Ordem do dono de 2026-12-09, cadastro aberto";
const MSG_JURIDICA = "O texto jurídico ainda não foi liberado pelo dono.";
const MSG_CURTA = "Escreva a referência da ordem, com pelo menos 3 caracteres.";

let historicoNoInicio = -1;
let soltarChave: (() => Promise<void>) | null = null;

const aberto = () => lerTexto("select aberto::text as t from admin.cadastro_aberto_config");
const liberado = () =>
  lerTexto("select texto_juridico_liberado::text as t from admin.cadastro_aberto_config");
const historico = () => contar("select count(*) as n from admin.cadastro_aberto_historico");
const dialogo = (page: Page) => page.getByRole("alertdialog");

// biome-ignore lint/correctness/noEmptyPattern: o Playwright exige o padrão de desestruturação no primeiro argumento
test.beforeAll(async ({}) => {
  conferirBancoDescartavel(process.env.DATABASE_URL_OWNER);
  // A chave e o histórico dela são globais no banco da execução: a trava os mantém quietos para este arquivo (ver `segurarTravaDaChave`).
  soltarChave = await segurarTravaDaChave();
  // Controle de partida: a chave nasce fechada e o texto jurídico, não liberado.
  expect(await aberto()).toBe("false");
  expect(await liberado()).toBe("false");
  historicoNoInicio = await historico();
});

test.afterAll(async () => {
  try {
    // A prova do fim (regra 17): fechada, não liberada, nenhuma mudança gravada por esta spec.
    expect(await aberto()).toBe("false");
    expect(await liberado()).toBe("false");
    expect(await historico()).toBe(historicoNoInicio);
  } finally {
    await soltarChave?.();
  }
});

/** Abre o diálogo de Ligar mesmo com o botão desabilitado: o atributo é tirado no navegador (a ação e o banco é que decidem). */
async function abrirLigarForcado(page: Page) {
  const ligar = page.locator('[data-slot="ligar-chave"]');
  await expect(ligar).toBeVisible();
  await esperarHidratado(ligar);
  // O componente só aceita clique depois do primeiro efeito (`pronto`); Desligar habilitado é o sinal disso.
  await expect(page.locator('[data-slot="desligar-chave"]')).toBeEnabled();
  await expect(ligar).toHaveAttribute("aria-disabled", "true");
  await ligar.evaluate((el) => el.removeAttribute("aria-disabled"));
  await ligar.click();
  await expect(dialogo(page)).toBeVisible();
  return ligar;
}

test("Admin vê a chave fechada, o texto jurídico não liberado, Ligar desabilitado com a razão e o histórico vazio", async ({
  page,
}) => {
  await entrarComoAdmin(page, "admin-chave-estado");
  await page.goto(TELA);
  await expect(page.getByRole("heading", { level: 1, name: "Cadastro aberto" })).toBeVisible();
  await expect(page.getByText("Cadastro aberto: não")).toBeVisible();
  await expect(page.getByText("Texto jurídico liberado: não")).toBeVisible();
  // "Nunca foi ligado" só vale com o histórico vazio na partida: outra spec do mesmo banco (historico-da-chave) liga e desliga antes.
  if (historicoNoInicio === 0)
    await expect(page.getByText("Desligado. Nunca foi ligado.")).toBeVisible();
  else await expect(page.getByText(/^Desligado desde /)).toBeVisible();
  await expect(page.getByText("Texto jurídico não liberado.")).toBeVisible();

  const ligar = page.locator('[data-slot="ligar-chave"]');
  await expect(ligar).toHaveAttribute("aria-disabled", "true");
  // Controle negativo do bloqueio: com o aria-disabled, o clique NÃO abre o diálogo.
  await esperarHidratado(page.locator('[data-slot="desligar-chave"]'));
  await expect(page.locator('[data-slot="desligar-chave"]')).toBeEnabled();
  // `force`: o Playwright trata aria-disabled como desabilitado e esperaria para sempre; o clique é o do usuário que insiste.
  await ligar.click({ force: true });
  await expect(dialogo(page)).toHaveCount(0);
  const razao = page.locator("#razao-do-ligar");
  await expect(razao).toHaveText(/o texto jurídico precisa estar liberado/);
  await expect(ligar).toHaveAttribute("aria-describedby", "razao-do-ligar");
  // Desligar fica disponível; nenhum botão libera o texto jurídico (AD6-10).
  await esperarHidratado(page.locator('[data-slot="desligar-chave"]'));
  await expect(page.locator('[data-slot="desligar-chave"]')).toBeEnabled();
  await expect(page.getByRole("button", { name: /liberar/i })).toHaveCount(0);
  if (historicoNoInicio === 0)
    await expect(page.locator('[data-slot="historico-vazio"]')).toHaveText(
      "Nenhuma mudança registrada. O cadastro nunca foi aberto.",
    );
});

test("com o aria-disabled removido, ligar com referência válida recebe a recusa jurídica e nada muda", async ({
  page,
}) => {
  await entrarComoAdmin(page, "admin-chave-juridico");
  await page.goto(TELA);
  await abrirLigarForcado(page);
  const d = dialogo(page);
  await expect(d.getByRole("heading", { name: "Ligar o cadastro aberto?" })).toBeVisible();
  await expect(d.getByRole("button", { name: "Cancelar" })).toBeFocused();
  await d.getByLabel("Referência da ordem escrita do dono").fill(REFERENCIA);
  await d.getByRole("button", { name: "Ligar", exact: true }).click();
  await expect(d.getByText(MSG_JURIDICA)).toBeVisible();
  // O diálogo segue aberto, a referência digitada fica e nada foi gravado.
  await expect(d.getByLabel("Referência da ordem escrita do dono")).toHaveValue(REFERENCIA);
  expect(await aberto()).toBe("false");
  expect(await historico()).toBe(historicoNoInicio);
  await page.reload();
  await expect(page.getByText("Cadastro aberto: não")).toBeVisible();
  await expect(page.getByText("Texto jurídico liberado: não")).toBeVisible();
});

test("referência de 2 caracteres mostra a mensagem de tamanho e não chega ao banco; 3 caracteres habilitam (controle positivo)", async ({
  page,
}) => {
  await entrarComoAdmin(page, "admin-chave-curta");
  await page.goto(TELA);
  await abrirLigarForcado(page);
  const d = dialogo(page);
  const campo = d.getByLabel("Referência da ordem escrita do dono");
  const enviar = d.getByRole("button", { name: "Ligar", exact: true });
  await campo.fill("ab");
  await expect(d.getByText(MSG_CURTA)).toBeVisible();
  await expect(enviar).toBeDisabled();
  await campo.fill("abc");
  await expect(d.getByText(MSG_CURTA)).toHaveCount(0);
  await expect(enviar).toBeEnabled();
  await campo.fill("x".repeat(201));
  await expect(d.getByText("Use no máximo 200 caracteres.")).toBeVisible();
  await expect(enviar).toBeDisabled();
  await campo.fill("   a  ");
  await expect(enviar).toBeDisabled();
  expect(await historico()).toBe(historicoNoInicio);
  await page.keyboard.press("Escape");
  await expect(dialogo(page)).toHaveCount(0);
  expect(await aberto()).toBe("false");
});

// 06-47.2 (MÉDIA da revisão cruzada): 101 "é" decompostos são 101 depois da NFC (o banco mede assim): a tela e a ação não os contam como 202.
test("referência de 101 'é' decompostos conta 101: o botão habilita e a ação chega à recusa jurídica; 201 pontos NFC seguem recusados", async ({
  page,
}) => {
  await entrarComoAdmin(page, "admin-chave-nfd");
  await page.goto(TELA);
  await abrirLigarForcado(page);
  const d = dialogo(page);
  const campo = d.getByLabel("Referência da ordem escrita do dono");
  const enviar = d.getByRole("button", { name: "Ligar", exact: true });
  await campo.fill("e\u0301".repeat(101));
  await expect(d.getByText("101 de 200 caracteres")).toBeVisible();
  await expect(d.getByText("Use no máximo 200 caracteres.")).toHaveCount(0);
  await expect(enviar).toBeEnabled();
  await enviar.click();
  // Passou pela tela E pela ação: quem recusa é o texto jurídico, não o tamanho.
  await expect(d.getByText(MSG_JURIDICA)).toBeVisible();
  await expect(d.getByText(MSG_CURTA)).toHaveCount(0);
  // Controle negativo: 201 pontos depois da NFC seguem recusados.
  await campo.fill("\u00e9".repeat(201));
  await expect(d.getByText("Use no máximo 200 caracteres.")).toBeVisible();
  await expect(enviar).toBeDisabled();
  expect(await aberto()).toBe("false");
  expect(await historico()).toBe(historicoNoInicio);
});

test("anônimo vai à entrada e Estudante recebe a 404 sem sinal da chave", async ({
  browser,
  page,
}) => {
  await page.goto(TELA);
  await expect(page).toHaveURL(/\/entrar/);

  const estudante = emailDeTeste("estudante-chave");
  await convidarParaTeste(estudante);
  const contexto = await browser.newContext();
  const pagina = await contexto.newPage();
  try {
    await entrarPorLink(pagina, estudante);
    const resposta = await pagina.goto(TELA);
    expect(resposta?.status()).toBe(404);
    await expect(
      pagina.getByRole("heading", { level: 1, name: "Página não encontrada" }),
    ).toBeVisible();
    await expect(pagina.getByText("Cadastro aberto:")).toHaveCount(0);
    await expect(pagina.locator('[data-slot="acoes-da-chave"]')).toHaveCount(0);
  } finally {
    await contexto.close();
  }
});

test("segundo fator vencido: o diálogo avisa, mantém a referência, e a confirmação volta à tela da chave", async ({
  page,
}) => {
  const a = await entrarComoAdmin(page, "admin-chave-mfa");
  await page.goto(TELA);
  await abrirLigarForcado(page);
  const d = dialogo(page);
  await d.getByLabel("Referência da ordem escrita do dono").fill(REFERENCIA);
  // Controle positivo: vence ao menos uma linha de segundo fator, só deste Admin.
  expect(await vencerSegundoFatorDe(a.endereco.toLowerCase(), 5)).toBeGreaterThanOrEqual(1);
  await d.getByRole("button", { name: "Ligar", exact: true }).click();
  const erro = d.getByRole("alert").filter({ hasText: "Sua verificação em duas etapas venceu." });
  await expect(erro).toBeVisible();
  const ligacao = erro.getByRole("link", { name: "Confirmar o segundo fator" });
  await expect(ligacao).toHaveAttribute(
    "href",
    `/admin/segundo-fator?retorno=${encodeURIComponent(TELA)}`,
  );
  await expect(d.getByLabel("Referência da ordem escrita do dono")).toHaveValue(REFERENCIA);
  expect(await aberto()).toBe("false");
  expect(await historico()).toBe(historicoNoInicio);

  await ligacao.click();
  await expect(page).toHaveURL(/\/admin\/segundo-fator/);
  await confirmarSegundoFator(page, a.chave);
  // A volta é à tela da chave (lista fechada), não à administração.
  await expect(page).toHaveURL(/\/admin\/cadastro-aberto$/);
  await expect(page.getByText("Cadastro aberto: não")).toBeVisible();
});
