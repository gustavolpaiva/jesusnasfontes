import { randomBytes } from "node:crypto";
import { expect as esperar, type Page, test } from "@playwright/test";
import {
  comTextoJuridicoLiberado,
  lerModeracao,
  limparCadastroAberto,
  travarChaveNoArquivo,
} from "../../support/cadastro-aberto-e2e";
import { emailsPara, ultimoEmailPara } from "../../support/caixa-de-email";
import { esperarHidratado } from "../../support/hidratacao";
import { entrarComoAdmin } from "../../support/login-admin-e2e";
import { contar, isolarIp, lerTexto } from "../../support/login-e2e";
import { conferirBancoDescartavel } from "../../support/propostas-de-fonte-e2e";

// O cadastro aberto de ponta a ponta, pelas telas (plano 06-44; ABRE-01 a ABRE-05; AD6-44; T-06-84, T-06-85). O Admin liga a chave pelo painel,
// a pessoa pede o cadastro e entra na espera, o Admin aprova uma conta e recusa outra pela fila, e a chave volta a desligada pela tela. A chave
// NUNCA é ligada fora do banco descartável (regra 17): o único apoio de teste que libera o texto jurídico é `comTextoJuridicoLiberado`, que
// desfaz e PROVA no banco (chave, liberação e leitura efetiva falsas) também quando o teste falha no meio. E-mails só `.invalid`, nenhum envio
// real (transporte em arquivo).
test.describe.configure({ mode: "default", timeout: 240_000 });
// A chave e o histórico dela são globais no banco da execução (o percurso conta as mudanças): a trava impede que outro worker as mexa no meio.
travarChaveNoArquivo(test);
const expect = esperar.configure({ timeout: 30000 });

const PREFIXO = `t0644-${randomBytes(4).toString("hex")}`;
const DOMINIO = "@exemplo.invalid";
const TELA = "/admin/cadastro-aberto";
const FILA = "/admin/cadastros";
const REFERENCIA = "Ordem do dono de 2026-12-09, percurso de teste";
const MOTIVO_APROVA = "Cadastro conferido e dentro do combinado.";
const MOTIVO_RECUSA = "Não conseguimos confirmar quem pediu a conta.";
const EM_ANALISE = "Sua conta está em análise";

const chave = () => lerTexto("select aberto::text as t from admin.cadastro_aberto_config");
const liberado = () =>
  lerTexto("select texto_juridico_liberado::text as t from admin.cadastro_aberto_config");
const efetivo = () => lerTexto("select admin.cadastro_aberto()::text as t");
const historico = () => contar("select count(*) as n from admin.cadastro_aberto_historico");
const dialogo = (page: Page) => page.getByRole("alertdialog");

let partida = { historico: -1 };

async function provarTudoDesligado() {
  expect(await chave()).toBe("false");
  expect(await liberado()).toBe("false");
  expect(await efetivo()).toBe("false");
}

// biome-ignore lint/correctness/noEmptyPattern: o Playwright exige o padrão de desestruturação no primeiro argumento
test.beforeAll(async ({}) => {
  conferirBancoDescartavel(process.env.DATABASE_URL_OWNER);
  await provarTudoDesligado();
  partida = { historico: await historico() };
});

test.afterAll(async () => {
  // Prova do fim (regra 17), mesmo que um teste tenha falhado: tudo desligado; só depois apaga o que leva o prefixo.
  try {
    await provarTudoDesligado();
  } finally {
    await limparCadastroAberto(PREFIXO);
  }
});

const emailNovo = (rotulo: string) => `${PREFIXO}-${rotulo}${DOMINIO}`;

async function ligarPelaTela(page: Page) {
  await page.goto(TELA);
  await expect(page.getByText("Cadastro aberto: não")).toBeVisible();
  // Com o texto jurídico liberado (só pelo apoio), Ligar deixa de ser bloqueado.
  await expect(page.getByText("Texto jurídico liberado: sim")).toBeVisible();
  const ligar = page.locator('[data-slot="ligar-chave"]');
  await esperarHidratado(ligar);
  await expect(page.locator('[data-slot="desligar-chave"]')).toBeEnabled();
  await expect(ligar).not.toHaveAttribute("aria-disabled", "true");
  await ligar.click();
  const d = dialogo(page);
  await expect(d.getByRole("heading", { name: "Ligar o cadastro aberto?" })).toBeVisible();
  await d.getByLabel("Referência da ordem escrita do dono").fill(REFERENCIA);
  await d.getByRole("button", { name: "Ligar", exact: true }).click();
  await expect(
    page.getByRole("status").filter({ hasText: "Cadastro aberto ligado." }),
  ).toBeVisible();
  await expect(page.getByText("Cadastro aberto: sim")).toBeVisible();
}

async function desligarPelaTela(page: Page) {
  await page.goto(TELA);
  await expect(page.getByText("Cadastro aberto: sim")).toBeVisible();
  const desligar = page.locator('[data-slot="desligar-chave"]');
  await esperarHidratado(desligar);
  await expect(desligar).toBeEnabled();
  await desligar.click();
  const d = dialogo(page);
  await expect(d.getByRole("heading", { name: "Desligar o cadastro aberto?" })).toBeVisible();
  await d.getByRole("button", { name: "Desligar", exact: true }).click();
  await expect(
    page.getByRole("status").filter({ hasText: "Cadastro aberto desligado." }),
  ).toBeVisible();
  await expect(page.getByText("Cadastro aberto: não")).toBeVisible();
}

async function pedirCadastro(page: Page, email: string) {
  await isolarIp(page);
  await page.goto("/cadastro");
  await expect(page.getByRole("heading", { level: 1, name: "Criar uma conta" })).toBeVisible();
  const campo = page.getByLabel("E-mail");
  await esperarHidratado(campo);
  await campo.fill(email);
  await page.getByRole("button", { name: "Receber o link" }).click();
  await page.getByRole("heading", { level: 1, name: "Verifique seu e-mail" }).waitFor();
}

async function entrarPeloLinkDoCadastro(page: Page, email: string) {
  const mensagem = await ultimoEmailPara(email);
  expect(mensagem.link).not.toBeNull();
  await isolarIp(page);
  await page.goto(mensagem.link as string);
  await page.getByRole("button", { name: "Entrar", exact: true }).click();
  await page.waitForURL(/\/conta\/em-analise$/);
  await expect(page.getByRole("heading", { level: 1, name: EM_ANALISE })).toBeVisible();
}

async function decidir(page: Page, idCurto: string, verbo: "Aprovar" | "Recusar", motivo: string) {
  const linha = page.locator(`[data-slot="cadastro-da-fila"][data-cadastro="${idCurto}"]`);
  await expect(linha).toHaveCount(1);
  const botao = linha.getByRole("button", { name: verbo, exact: true });
  await esperarHidratado(botao);
  await expect(botao).toBeEnabled();
  await botao.click();
  const d = dialogo(page);
  await expect(d).toBeVisible();
  await d.getByLabel("Motivo da decisão").fill(motivo);
  await d.getByRole("button", { name: verbo, exact: true }).click();
  await expect(linha).toHaveCount(0);
}

const idCurtoDoConvite = (email: string) =>
  lerTexto("select left(id::text, 8) as t from admin.convite where email_norm = $1", [email]);

test("percurso: Admin liga, duas pessoas pedem, uma é aprovada e consente, outra é recusada, Admin desliga", async ({
  browser,
  page,
}) => {
  const a = emailNovo("aprovada");
  const b = emailNovo("recusada");
  const contextos = [await browser.newContext(), await browser.newContext()];
  const [paginaA, paginaB] = await Promise.all(contextos.map((c) => c.newPage()));
  const pessoaA = paginaA as Page;
  const pessoaB = paginaB as Page;

  try {
    await comTextoJuridicoLiberado(async () => {
      await entrarComoAdmin(page, "admin-percurso");

      // Controle negativo: com a chave desligada, /cadastro é a 404 e nenhum convite nasce.
      await pessoaA.goto("/cadastro");
      await expect(
        pessoaA.getByRole("heading", { level: 1, name: "Página não encontrada" }),
      ).toBeVisible();
      await expect(pessoaA.getByRole("button", { name: "Receber o link" })).toHaveCount(0);

      // ABRE-02/03: o Admin liga pela tela, com referência; o banco e o histórico confirmam.
      await ligarPelaTela(page);
      expect(await chave()).toBe("true");
      expect(await efetivo()).toBe("true");
      expect(await historico()).toBe(partida.historico + 1);
      await expect(page.locator('[data-slot="mudanca-da-chave"]').first()).toContainText(
        `Referência: ${REFERENCIA}`,
      );

      // ABRE-01/04: duas pessoas pedem; cada uma recebe o link e cai em análise.
      for (const [pagina, email] of [
        [pessoaA, a],
        [pessoaB, b],
      ] as const) {
        await pedirCadastro(pagina, email);
        const antes = await lerModeracao(email);
        expect(antes?.origem).toBe("aberto");
        expect(antes?.moderacao).toBe("aguardando_email");
        expect(antes?.papelDaConta).toBe("estudante");
        await entrarPeloLinkDoCadastro(pagina, email);
        const depois = await lerModeracao(email);
        expect(depois?.moderacao).toBe("aguardando_admin");
        // A espera não dá acesso ao app.
        await pagina.goto("/trilhas");
        await expect(pagina).toHaveURL(/\/conta\/em-analise$/);
      }

      // ABRE-05: o Admin aprova A e recusa B pela fila.
      const idA = await idCurtoDoConvite(a);
      const idB = await idCurtoDoConvite(b);
      await page.goto(FILA);
      await decidir(page, idA, "Aprovar", MOTIVO_APROVA);
      const aprovada = await lerModeracao(a);
      expect(aprovada?.moderacao).toBe("aprovada");
      expect(aprovada?.motivo).toBe(MOTIVO_APROVA);
      // B segue esperando: a decisão de A não a tocou.
      expect((await lerModeracao(b))?.moderacao).toBe("aguardando_admin");

      await decidir(page, idB, "Recusar", MOTIVO_RECUSA);
      const recusada = await lerModeracao(b);
      expect(recusada?.moderacao).toBe("recusada");
      expect(recusada?.estado).toBe("revogado");
      expect(recusada?.motivo).toBe(MOTIVO_RECUSA);

      // A aprovada recarrega, vê o aviso de privacidade, consente e chega às Trilhas.
      await pessoaA.reload();
      await expect(pessoaA).toHaveURL(/\/privacidade\/aceitar$/);
      await expect(
        pessoaA.getByRole("heading", { level: 1, name: "Antes de começar" }),
      ).toBeVisible();
      await pessoaA.getByRole("checkbox").check();
      await pessoaA.getByRole("button", { name: "Concordar e continuar" }).click();
      await expect(pessoaA.getByRole("heading", { level: 1, name: "Trilhas" })).toBeVisible();

      // A recusada perde o acesso: a sessão não vale mais e um novo pedido não gera e-mail.
      await pessoaB.goto("/trilhas");
      await expect(pessoaB).toHaveURL(/\/entrar/);
      const enviados = emailsPara(b).length;
      expect(enviados).toBeGreaterThanOrEqual(1);
      await pedirCadastro(pessoaB, b);
      await pessoaB.waitForTimeout(1000);
      expect(emailsPara(b)).toHaveLength(enviados);
      expect((await lerModeracao(b))?.moderacao).toBe("recusada");

      // O Admin desliga pela tela; /cadastro volta a 404 e a chave está falsa no banco.
      await desligarPelaTela(page);
      expect(await chave()).toBe("false");
      expect(await efetivo()).toBe("false");
      expect(await historico()).toBe(partida.historico + 2);
      // A tela lista só as mudanças mais recentes (teto), então o total não é observável nela; o total fica no banco (acima).
      // Aqui vale a ordem: a mudança mais nova é o "Desligado" desta execução e a seguinte, o "Ligado" com a referência dela.
      const mudancas = page.locator('[data-slot="mudanca-da-chave"]');
      await expect(mudancas.first()).toContainText("Desligado");
      await expect(mudancas.nth(1)).toContainText("Ligado");
      await expect(mudancas.nth(1)).toContainText(`Referência: ${REFERENCIA}`);
      await pessoaB.goto("/cadastro");
      await expect(
        pessoaB.getByRole("heading", { level: 1, name: "Página não encontrada" }),
      ).toBeVisible();
      // Contas já em análise ou decididas não mudam ao desligar.
      expect((await lerModeracao(a))?.moderacao).toBe("aprovada");
      expect((await lerModeracao(b))?.moderacao).toBe("recusada");
    });
    // Depois do apoio: liberação e chave falsas, provadas no banco.
    await provarTudoDesligado();
  } finally {
    await Promise.all(contextos.map((c) => c.close()));
  }
});

test("falha no meio depois de ligar pela tela: o apoio desliga a chave e a liberação, e o banco prova", async ({
  page,
}) => {
  const falha = new Error("falha forcada depois de ligar");
  await expect(
    comTextoJuridicoLiberado(async () => {
      await entrarComoAdmin(page, "admin-percurso-falha");
      await ligarPelaTela(page);
      // Controle positivo: dentro do apoio a chave está de fato ligada.
      expect(await efetivo()).toBe("true");
      throw falha;
    }),
  ).rejects.toThrow("falha forcada depois de ligar");
  // O `finally` do apoio desfez sozinho: nada ficou ligado.
  await provarTudoDesligado();
});
