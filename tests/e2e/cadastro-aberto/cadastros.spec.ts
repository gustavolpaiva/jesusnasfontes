import { randomBytes } from "node:crypto";
import { expect as esperar, type Page, test } from "@playwright/test";
import {
  type ContaSemeada,
  lerModeracao,
  limparCadastroAberto,
  segurarTravaDaChave,
  semearDecididasEmLote,
  semearFilaDeCadastros,
} from "../../support/cadastro-aberto-e2e";
import { esperarHidratado } from "../../support/hidratacao";
import { entrarComoAdmin } from "../../support/login-admin-e2e";
import { convidarParaTeste, emailDeTeste, entrarPorLink, lerTexto } from "../../support/login-e2e";
import {
  conferirBancoDescartavel,
  vencerSegundoFatorDe,
} from "../../support/propostas-de-fonte-e2e";
import { confirmarSegundoFator } from "../../support/segundo-fator-e2e";

// A fila de moderação do cadastro aberto no Admin (plano 06-37; ABRE-05; AD6-19, AD6-27; T-06-69, T-06-70). As contas são semeadas como dono do
// banco descartável (o apoio do 06-34): a chave do cadastro aberto NUNCA é ligada aqui (o `afterAll` prova no banco que segue fechada).
// Cada teste usa o SEU grupo de contas, achado pelo identificador curto; a limpeza apaga só o prefixo da execução. E-mails só `.invalid`.
test.describe.configure({ mode: "default", timeout: 120_000 });
const expect = esperar.configure({ timeout: 30000 });

let soltarChave: (() => Promise<void>) | null = null;
const FILA = "/admin/cadastros";
const BASE = `e2e0637-${randomBytes(4).toString("hex")}`;
const MOTIVO_OK = "Cadastro conferido e dentro do combinado.";
const AVISO_APROVADA = "Cadastro aprovado. A pessoa verá o aviso de privacidade ao entrar.";
const AVISO_RECUSADO = "Cadastro recusado. A pessoa perde o acesso e não recebe novo link.";

const idCurto = (c: ContaSemeada) => c.convite.slice(0, 8);
const linha = (page: Page, c: ContaSemeada) =>
  page.locator(`[data-slot="cadastro-da-fila"][data-cadastro="${idCurto(c)}"]`);
const dialogo = (page: Page) => page.getByRole("alertdialog");
const chaveAberta = () => lerTexto("select aberto::text as t from admin.cadastro_aberto_config");

async function abrir(page: Page, c: ContaSemeada, verbo: "Aprovar" | "Recusar") {
  const botao = linha(page, c).getByRole("button", { name: verbo, exact: true });
  await esperarHidratado(botao);
  await expect(botao).toBeEnabled();
  await botao.click();
  await expect(dialogo(page)).toBeVisible();
  return botao;
}

async function moderacaoDe(c: ContaSemeada) {
  const m = await lerModeracao(c.email);
  if (!m) throw new Error("convite semeado sumiu");
  return m;
}

// biome-ignore lint/correctness/noEmptyPattern: o Playwright exige o padrão de desestruturação no primeiro argumento
test.beforeAll(async ({}) => {
  conferirBancoDescartavel(process.env.DATABASE_URL_OWNER);
  // A chave é global no banco da execução: a trava a mantém desligada para este arquivo (ver `segurarTravaDaChave`).
  soltarChave = await segurarTravaDaChave();
  expect(await chaveAberta()).toBe("false");
});

test.afterAll(async () => {
  try {
    await limparCadastroAberto(BASE, { teto: 250 });
    expect(await chaveAberta()).toBe("false");
  } finally {
    await soltarChave?.();
  }
});

test("a lista não leva e-mail no HTML; Mostrar e-mail abre só a linha pedida e Ocultar volta", async ({
  page,
}) => {
  const contas = await semearFilaDeCadastros(`${BASE}-lista`, 3);
  await entrarComoAdmin(page, "admin-cadastros-lista");
  await page.goto(FILA);
  for (const c of contas) await expect(linha(page, c)).toHaveCount(1);
  await expect(linha(page, contas[0] as ContaSemeada)).toContainText("E-mail oculto");
  await expect(linha(page, contas[0] as ContaSemeada)).toContainText(
    `Cadastro ${idCurto(contas[0] as ContaSemeada)}`,
  );

  // O HTML inteiro da resposta (não só o DOM): nenhum dos 3 e-mails, nenhum `mailto:`, nenhum `@` dentro da lista.
  const bruto = await (await page.request.get(FILA)).text();
  for (const c of contas) expect(bruto).not.toContain(c.email);
  expect(bruto).not.toContain("mailto:");
  expect(await page.locator('[data-slot="lista-de-cadastros"]').innerHTML()).not.toContain("@");

  // Controle positivo: o pedido por linha traz o e-mail daquela linha e de mais nenhuma.
  const segunda = contas[1] as ContaSemeada;
  const link = linha(page, segunda).locator('[data-slot="mostrar-email"]');
  await esperarHidratado(link);
  await link.click();
  await expect(page).toHaveURL(new RegExp(`\\?ver=${idCurto(segunda)}$`));
  await expect(linha(page, segunda).locator('[data-slot="email-do-cadastro"]')).toHaveText(
    segunda.email,
  );
  await expect(page.getByText(contas[0]?.email ?? "")).toHaveCount(0);
  await expect(page.getByText(contas[2]?.email ?? "")).toHaveCount(0);
  await expect(page.locator('[data-slot="email-do-cadastro"]')).toHaveCount(1);
  await expect(page.locator('a[href^="mailto:"]')).toHaveCount(0);
  const semLink = await (await page.request.get(FILA)).text();
  expect(semLink).not.toContain(segunda.email);

  // Ocultar volta à fila sem `?ver=`.
  await linha(page, segunda).locator('[data-slot="ocultar-email"]').click();
  await expect(page).toHaveURL(/\/admin\/cadastros$/);
  await expect(page.locator('[data-slot="email-do-cadastro"]')).toHaveCount(0);

  // `?ver=` que não é 8 hexadecimais, ou de uma linha que não existe, é ignorado e nunca refletido.
  for (const ver of ["zzzz", "deadbeef", "DEADBEEF"]) {
    await page.goto(`${FILA}?ver=${ver}`);
    await expect(page.locator('[data-slot="email-do-cadastro"]')).toHaveCount(0);
    await expect(page.getByRole("heading", { level: 1, name: "Cadastros" })).toBeVisible();
    await expect(page.locator("main")).not.toContainText(ver);
  }
});

// Plano 06-46.1 (D2): os TRÊS filtros mostram a contagem (UI-SPEC tela 7). Contagem global do banco da execução: formato exato "Rótulo (n)"
// e cota inferior do que este teste semeou (2 aguardando).
test("os três filtros da fila mostram a contagem", async ({ page }) => {
  await semearFilaDeCadastros(`${BASE}-contagem`, 2);
  await entrarComoAdmin(page, "admin-cadastros-contagem");
  await page.goto(FILA);
  const cotas: [string, number][] = [
    ["Aguardando", 2],
    ["Aprovadas", 0],
    ["Recusadas", 0],
  ];
  for (const [rotulo, minimo] of cotas) {
    const texto = (
      (await page
        .getByRole("navigation", { name: "Filtro dos cadastros" })
        .getByRole("link", { name: new RegExp(`^${rotulo}`) })
        .textContent()) ?? ""
    ).trim();
    const m = new RegExp(`^${rotulo} \\((\\d+)\\)$`).exec(texto);
    expect(m, `o filtro "${rotulo}" sem contagem: "${texto}"`).not.toBeNull();
    expect(Number(m?.[1])).toBeGreaterThanOrEqual(minimo);
  }
});

test("aprovar com motivo: sai de Aguardando, vai a Aprovadas e a conta entra e vê o consentimento", async ({
  page,
  browser,
}) => {
  const [c] = await semearFilaDeCadastros(`${BASE}-aprova`, 1);
  const conta = c as ContaSemeada;
  await entrarComoAdmin(page, "admin-cadastros-aprova");
  await page.goto(FILA);
  await abrir(page, conta, "Aprovar");
  const d = dialogo(page);
  await expect(d.getByRole("heading", { name: "Aprovar o cadastro?" })).toBeVisible();
  await expect(d.getByRole("button", { name: "Cancelar" })).toBeFocused();
  // O diálogo cita só o identificador curto: nunca o e-mail.
  await expect(d).toContainText(idCurto(conta));
  await expect(d).not.toContainText(conta.email);
  await d.getByLabel("Motivo da decisão").fill(MOTIVO_OK);
  await d.getByRole("button", { name: "Aprovar", exact: true }).click();

  await expect(page.getByRole("status").filter({ hasText: AVISO_APROVADA })).toBeVisible();
  await expect(dialogo(page)).toHaveCount(0);
  await expect(linha(page, conta)).toHaveCount(0);
  const m = await moderacaoDe(conta);
  expect(m.moderacao).toBe("aprovada");
  expect(m.motivo).toBe(MOTIVO_OK);

  await page.goto(`${FILA}?filtro=aprovadas`);
  const la = linha(page, conta);
  await expect(la).toHaveCount(1);
  await expect(la).toContainText(MOTIVO_OK);
  await expect(la).toContainText("Aprovada");
  // Controle negativo: decidido não mostra botões de decisão.
  await expect(la.getByRole("button", { name: /Aprovar|Recusar/ })).toHaveCount(0);

  // A conta aprovada entra e cai no consentimento.
  const contexto = await browser.newContext();
  const estudante = await contexto.newPage();
  try {
    await entrarPorLink(estudante, conta.email, "Antes de começar");
    await estudante.goto("/trilhas");
    await expect(estudante).toHaveURL(/\/privacidade\/aceitar$/);
  } finally {
    await contexto.close();
  }
});

test("recusar com motivo: vai a Recusadas e a sessão aberta da conta deixa de valer", async ({
  page,
  browser,
}) => {
  const [c] = await semearFilaDeCadastros(`${BASE}-recusa`, 1);
  const conta = c as ContaSemeada;
  const contexto = await browser.newContext();
  const estudante = await contexto.newPage();
  try {
    await entrarPorLink(estudante, conta.email, "Sua conta está em análise");
    await expect(estudante).toHaveURL(/\/conta\/em-analise$/);

    await entrarComoAdmin(page, "admin-cadastros-recusa");
    await page.goto(FILA);
    await abrir(page, conta, "Recusar");
    const d = dialogo(page);
    await expect(d.getByRole("heading", { name: "Recusar o cadastro?" })).toBeVisible();
    await d.getByLabel("Motivo da decisão").fill("Não conseguimos confirmar quem pediu a conta.");
    await d.getByRole("button", { name: "Recusar", exact: true }).click();
    await expect(page.getByRole("status").filter({ hasText: AVISO_RECUSADO })).toBeVisible();
    const m = await moderacaoDe(conta);
    expect(m.moderacao).toBe("recusada");
    expect(m.motivo).toBe("Não conseguimos confirmar quem pediu a conta.");

    await page.goto(`${FILA}?filtro=recusadas`);
    await expect(linha(page, conta)).toHaveCount(1);
    await expect(linha(page, conta)).toContainText("Recusada");

    await estudante.goto("/trilhas");
    await expect(estudante).toHaveURL(/\/entrar/);
  } finally {
    await contexto.close();
  }
});

test("motivo de 2 caracteres desabilita o botão e nada muda; 3 valem (controle positivo); 1.001 não valem", async ({
  page,
}) => {
  const [c] = await semearFilaDeCadastros(`${BASE}-curto`, 1);
  const conta = c as ContaSemeada;
  await entrarComoAdmin(page, "admin-cadastros-curto");
  await page.goto(FILA);
  const gatilho = await abrir(page, conta, "Recusar");
  const d = dialogo(page);
  const campo = d.getByLabel("Motivo da decisão");
  const confirmar = d.getByRole("button", { name: "Recusar", exact: true });
  await campo.fill("ab");
  await expect(d.getByText("Escreva o motivo, com pelo menos 3 caracteres.")).toBeVisible();
  await expect(confirmar).toBeDisabled();
  await campo.fill("x".repeat(1001));
  await expect(d.getByText("1.001 de 1.000 caracteres")).toBeVisible();
  await expect(confirmar).toBeDisabled();
  await campo.fill("abc");
  await expect(confirmar).toBeEnabled();
  expect((await moderacaoDe(conta)).moderacao).toBe("aguardando_admin");
  await page.keyboard.press("Escape");
  await expect(dialogo(page)).toHaveCount(0);
  await expect(gatilho).toBeFocused();
  expect((await moderacaoDe(conta)).moderacao).toBe("aguardando_admin");
});

test("duas abas: uma decide, a outra vê já decidido e a decisão do banco é a primeira", async ({
  context,
  page,
}) => {
  const [c] = await semearFilaDeCadastros(`${BASE}-abas`, 1);
  const conta = c as ContaSemeada;
  await entrarComoAdmin(page, "admin-cadastros-abas");
  const outra = await context.newPage();
  await page.goto(FILA);
  await outra.goto(FILA);
  await abrir(page, conta, "Aprovar");
  await abrir(outra, conta, "Recusar");
  await dialogo(page).getByLabel("Motivo da decisão").fill("Primeira aba aprova este cadastro.");
  await dialogo(outra).getByLabel("Motivo da decisão").fill("Segunda aba recusa este cadastro.");
  await dialogo(page).getByRole("button", { name: "Aprovar", exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: AVISO_APROVADA })).toBeVisible();

  await dialogo(outra).getByRole("button", { name: "Recusar", exact: true }).click();
  await expect(dialogo(outra)).toContainText("Este cadastro já foi decidido. Recarregue a fila.");
  await expect(dialogo(outra).getByLabel("Motivo da decisão")).toHaveValue(
    "Segunda aba recusa este cadastro.",
  );
  const m = await moderacaoDe(conta);
  expect(m.moderacao).toBe("aprovada");
  expect(m.motivo).toBe("Primeira aba aprova este cadastro.");
});

test("segundo fator vencido: avisa, mantém o motivo, volta a /admin/cadastros e a mesma decisão vale", async ({
  page,
}) => {
  const [c] = await semearFilaDeCadastros(`${BASE}-mfa`, 1);
  const conta = c as ContaSemeada;
  const a = await entrarComoAdmin(page, "admin-cadastros-mfa");
  await page.goto(FILA);
  await abrir(page, conta, "Aprovar");
  const d = dialogo(page);
  await d.getByLabel("Motivo da decisão").fill("Vale aprovar, mesmo com a sessão vencida.");
  // Controle positivo: vence ao menos uma linha de segundo fator, só deste Admin.
  expect(await vencerSegundoFatorDe(a.endereco.toLowerCase(), 5)).toBeGreaterThanOrEqual(1);
  await d.getByRole("button", { name: "Aprovar", exact: true }).click();
  const erro = dialogo(page)
    .getByRole("alert")
    .filter({ hasText: "Sua verificação em duas etapas venceu." });
  await expect(erro).toBeVisible();
  const ligacao = erro.getByRole("link", { name: "Confirmar o segundo fator" });
  await expect(ligacao).toHaveAttribute(
    "href",
    `/admin/segundo-fator?retorno=${encodeURIComponent(FILA)}`,
  );
  await expect(dialogo(page).getByLabel("Motivo da decisão")).toHaveValue(
    "Vale aprovar, mesmo com a sessão vencida.",
  );
  expect((await moderacaoDe(conta)).moderacao).toBe("aguardando_admin");

  await ligacao.click();
  await expect(page).toHaveURL(/\/admin\/segundo-fator/);
  await confirmarSegundoFator(page, a.chave);
  await expect(page).toHaveURL(/\/admin\/cadastros$/);
  await abrir(page, conta, "Aprovar");
  await dialogo(page).getByLabel("Motivo da decisão").fill("Agora com o segundo fator em dia.");
  await dialogo(page).getByRole("button", { name: "Aprovar", exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: AVISO_APROVADA })).toBeVisible();
  expect((await moderacaoDe(conta)).moderacao).toBe("aprovada");
});

// 06-47.2 (achado MÉDIA da revisão cruzada do diff inteiro): a conexão que cai ao enviar a decisão não sobe à fronteira de erro nem perde o motivo.
test("conexão que cai ao decidir: o diálogo fica, o motivo fica, aviso de falha; religada, a mesma decisão vale", async ({
  page,
}) => {
  const [c] = await semearFilaDeCadastros(`${BASE}-rede`, 1);
  const conta = c as ContaSemeada;
  await entrarComoAdmin(page, "admin-cadastros-rede");
  await page.goto(FILA);
  await abrir(page, conta, "Aprovar");
  const d = dialogo(page);
  await d.getByLabel("Motivo da decisão").fill("Motivo que não pode se perder na queda.");
  await page.route(`**${FILA}`, (rota) =>
    rota.request().method() === "POST" ? rota.abort("failed") : rota.continue(),
  );
  await d.getByRole("button", { name: "Aprovar", exact: true }).click();
  await expect(
    dialogo(page).getByRole("alert").filter({ hasText: "Não foi possível registrar a decisão." }),
  ).toBeVisible();
  await expect(dialogo(page).getByLabel("Motivo da decisão")).toHaveValue(
    "Motivo que não pode se perder na queda.",
  );
  expect((await moderacaoDe(conta)).moderacao).toBe("aguardando_admin");
  await page.unroute(`**${FILA}`);
  await dialogo(page).getByRole("button", { name: "Aprovar", exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: AVISO_APROVADA })).toBeVisible();
  expect((await moderacaoDe(conta)).moderacao).toBe("aprovada");
});

// Plano 06-47.1 (achado P2 da revisão cross-vendor): com mais de 200 aprovadas a lista cortava em 200 e o mais antigo ficava fora da tela
// embora a contagem o incluísse. "Mostrar mais" (`data-slot="mais-cadastros"`, molde de `mais-retornos`) leva à página seguinte pelo cursor.
test("mais de 200 aprovadas: Mostrar mais alcança o mais antigo e a soma das páginas bate com a contagem do filtro", async ({
  page,
}) => {
  const ids = await semearDecididasEmLote(`${BASE}-pagina`, 201, "aprovada");
  const curto = (id: string) => id.slice(0, 8);
  const itens = page.locator('[data-slot="cadastro-da-fila"]');
  const mais = page.locator('[data-slot="mais-cadastros"]');

  // Guarda antes de qualquer consulta: anônimo com cursor vai à entrada (nenhuma lista, nenhum sinal).
  await page.goto(`${FILA}?filtro=aprovadas&cursor=abc`);
  await expect(page).toHaveURL(/\/entrar/);

  await entrarComoAdmin(page, "admin-cadastros-pagina");
  await page.goto(`${FILA}?filtro=aprovadas`);
  await expect(itens).toHaveCount(200);
  await expect(mais).toHaveCount(1);
  // O mais antigo (o 201º) NÃO está na primeira página; o mais novo está.
  await expect(page.locator(`[data-cadastro="${curto(ids[200] as string)}"]`)).toHaveCount(0);
  await expect(page.locator(`[data-cadastro="${curto(ids[0] as string)}"]`)).toHaveCount(1);

  const total = Number(
    /\((\d+)\)$/.exec(
      (
        (await page
          .getByRole("navigation", { name: "Filtro dos cadastros" })
          .getByRole("link", { name: /^Aprovadas/ })
          .textContent()) ?? ""
      ).trim(),
    )?.[1],
  );
  expect(total).toBeGreaterThanOrEqual(201);

  // Percorre as páginas pelo link: cada id curto aparece uma vez só e a soma é a contagem.
  const vistos = new Set<string>();
  for (let guarda = 0; guarda < 5; guarda++) {
    for (const d of await itens.evaluateAll((els) =>
      els.map((e) => e.getAttribute("data-cadastro") ?? ""),
    )) {
      expect(vistos.has(d), `repetido entre páginas: ${d}`).toBe(false);
      vistos.add(d);
    }
    if ((await mais.count()) === 0) break;
    await esperarHidratado(mais);
    await mais.click();
    await expect(page).toHaveURL(/cursor=/);
    await expect(itens.first()).toBeVisible();
  }
  expect(vistos.size).toBe(total);
  expect(vistos.has(curto(ids[200] as string))).toBe(true);

  // Cursor adulterado: volta à primeira página, sem erro e sem refletir o valor.
  await page.goto(`${FILA}?filtro=aprovadas&cursor=lixo-adulterado`);
  await expect(itens).toHaveCount(200);
  await expect(page.locator("main")).not.toContainText("lixo-adulterado");
  await expect(page.locator(`[data-cadastro="${curto(ids[0] as string)}"]`)).toHaveCount(1);
});

test("anônimo vai à entrada e Estudante recebe a 404 sem sinal da fila (controle negativo)", async ({
  browser,
  page,
}) => {
  await page.goto(FILA);
  await expect(page).toHaveURL(/\/entrar/);

  const estudante = emailDeTeste("estudante-cadastros");
  await convidarParaTeste(estudante);
  const contexto = await browser.newContext();
  const pagina = await contexto.newPage();
  try {
    await entrarPorLink(pagina, estudante);
    const resposta = await pagina.goto(FILA);
    expect(resposta?.status()).toBe(404);
    await expect(
      pagina.getByRole("heading", { level: 1, name: "Página não encontrada" }),
    ).toBeVisible();
    await expect(pagina.locator('[data-slot="lista-de-cadastros"]')).toHaveCount(0);
    await expect(pagina.getByText("Aprovar", { exact: true })).toHaveCount(0);
  } finally {
    await contexto.close();
  }
});
