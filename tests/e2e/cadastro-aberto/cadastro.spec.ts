import { randomBytes } from "node:crypto";
import { expect as esperar, type Page, test } from "@playwright/test";
import { MENSAGEM_UNICA_DO_CADASTRO_PROVISORIA } from "../../../src/modules/identidade/cadastro-aberto/textos";
import {
  comCadastroAberto,
  limparCadastroAberto,
  segurarTravaDaChave,
  semearContaEmAnalise,
} from "../../support/cadastro-aberto-e2e";
import { emailsPara, ultimoEmailPara } from "../../support/caixa-de-email";
import { esperarHidratado } from "../../support/hidratacao";
import {
  convidarParaTeste,
  emailDeTeste,
  isolarIp,
  lerTexto,
  linhasDe,
} from "../../support/login-e2e";
import { conferirBancoDescartavel } from "../../support/propostas-de-fonte-e2e";

// A página pública /cadastro e a ação `pedirCadastro` (plano 06-36; ABRE-01, ABRE-04, ABRE-06; AD6-24, AD6-38; T-06-66, T-06-67). Só e-mails
// `.invalid`, nenhum envio real (transporte em arquivo). A chave só é ligada por `comCadastroAberto` (banco descartável, sempre desfeita e
// provada); o `afterAll` prova de novo que ela segue fechada e apaga só o que leva o prefixo desta execução.
test.describe.configure({ mode: "default", timeout: 180_000 });
const expect = esperar.configure({ timeout: 30000 });

let soltarChave: (() => Promise<void>) | null = null;
const PREFIXO = `t0636-${randomBytes(4).toString("hex")}`;
const DOMINIO = "@exemplo.invalid";
let contador = 0;
/** E-mail da execução, sempre do mesmo tamanho (o replay troca um pelo outro no corpo da requisição). */
const novoEmail = (rotulo: string) =>
  `${PREFIXO}-${rotulo}-${String(++contador).padStart(3, "0")}${DOMINIO}`.toLowerCase();

const chaveAberta = () => lerTexto("select admin.cadastro_aberto()::text as t");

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

async function pedir(page: Page, email: string): Promise<void> {
  await isolarIp(page);
  await page.goto("/cadastro");
  const campo = page.getByLabel("E-mail");
  await esperarHidratado(campo);
  await campo.fill(email);
  await page.getByRole("button", { name: "Receber o link" }).click();
}

async function respostaVisivel(page: Page): Promise<{ status: string; main: string }> {
  await page.getByRole("heading", { level: 1, name: "Verifique seu e-mail" }).waitFor();
  return {
    status: (await page.locator("main p[role=status]").innerText()).trim(),
    main: await page.locator("main").innerHTML(),
  };
}

test("chave fechada: /cadastro é a mesma 404 de qualquer endereço inexistente", async ({
  page,
}) => {
  const cadastro = await page.goto("/cadastro");
  // 06-47: o status também é 404, não só o corpo (sem `loading.tsx` acima da página, `notFound()` ainda muda o status).
  expect(cadastro?.status()).toBe(404);
  await page.getByRole("heading", { level: 1, name: "Página não encontrada" }).waitFor();
  const textoCadastro = await page.locator("body").innerText();
  const outro = await page.goto(`/${PREFIXO}-nao-existe`);
  expect(outro?.status()).toBe(404);
  expect(textoCadastro).toBe(await page.locator("body").innerText());
  expect(textoCadastro).toContain("Página não encontrada");
  // Nenhum sinal da chave: nem formulário, nem campo de e-mail.
  await page.goto("/cadastro");
  await expect(page.getByRole("button", { name: "Receber o link" })).toHaveCount(0);
});

test("chave aberta: vazio e malformado mostram o erro de formato e mantêm o texto digitado", async ({
  page,
}) => {
  await comCadastroAberto(async () => {
    await isolarIp(page);
    await page.goto("/cadastro");
    await expect(page.getByRole("heading", { level: 1, name: "Criar uma conta" })).toBeVisible();
    const campo = page.getByLabel("E-mail");
    await esperarHidratado(campo);
    await page.getByRole("button", { name: "Receber o link" }).click();
    await expect(page.getByText("Digite o seu e-mail.")).toBeVisible();
    await campo.fill("sem-arroba");
    await page.getByRole("button", { name: "Receber o link" }).click();
    await expect(
      page.getByText("Esse e-mail parece incompleto. Confira e tente de novo."),
    ).toBeVisible();
    await expect(page.getByLabel("E-mail")).toHaveValue("sem-arroba");
    // Link de quem já tem conta.
    await expect(page.getByRole("link", { name: "Entrar" })).toHaveAttribute("href", "/entrar");
  });
});

test("chave aberta: e-mail novo, já cadastrado, recusado, convidado do Admin e 4º pedido recebem a MESMA resposta; só o novo recebe o link, que leva a /conta/em-analise", async ({
  page,
}) => {
  const novo = novoEmail("novo");
  const cadastrado = novoEmail("cadas");
  const recusado = novoEmail("recus");
  const convidado = emailDeTeste("convidado-0636");
  const limite = novoEmail("limit");
  await semearContaEmAnalise(cadastrado, "aguardando_admin");
  await semearContaEmAnalise(recusado, "recusada");
  await convidarParaTeste(convidado);
  const antesCadastrado = await linhasDe(cadastrado);
  const antesRecusado = await linhasDe(recusado);

  const respostas: { status: string; main: string }[] = [];
  await comCadastroAberto(async () => {
    // Controle positivo: o novo cria convite e usuário e recebe o e-mail.
    await pedir(page, novo);
    respostas.push(await respostaVisivel(page));
    const email = await ultimoEmailPara(novo);
    expect(email.link).not.toBeNull();
    expect((await linhasDe(novo)).convites).toBe(1);
    expect((await linhasDe(novo)).usuarios).toBe(1);

    await pedir(page, cadastrado);
    respostas.push(await respostaVisivel(page));
    await pedir(page, recusado);
    respostas.push(await respostaVisivel(page));
    await pedir(page, convidado);
    respostas.push(await respostaVisivel(page));

    // Teto do e-mail: três pedidos (cada um de um IP novo) e o 4º é recusado, com a mesma tela.
    for (let i = 0; i < 3; i++) {
      await pedir(page, limite);
      await respostaVisivel(page);
    }
    const antes = emailsPara(limite).length;
    await pedir(page, limite);
    respostas.push(await respostaVisivel(page));
    await page.waitForTimeout(1000);
    expect(emailsPara(limite)).toHaveLength(antes);

    // O link do e-mail do novo leva à espera de análise.
    await isolarIp(page);
    await page.goto(email.link as string);
    await page.getByRole("button", { name: "Entrar", exact: true }).click();
    await page.waitForURL(/\/conta\/em-analise/);
  });

  // Controle negativo: já cadastrado e recusado não ganharam linha nem e-mail.
  // (Quem já tem convite aceito recebe o link de entrada como em /entrar: a verificação pode subir, mas conta e convite não mudam.)
  const depoisCadastrado = await linhasDe(cadastrado);
  expect(depoisCadastrado.usuarios).toBe(antesCadastrado.usuarios);
  expect(depoisCadastrado.convites).toBe(antesCadastrado.convites);
  expect(await linhasDe(recusado)).toEqual(antesRecusado);
  expect(emailsPara(recusado)).toHaveLength(0);

  // Mesma resposta, byte a byte (texto do role="status" e HTML do main).
  expect(respostas).toHaveLength(5);
  for (const r of respostas) {
    expect(r.status).toBe(MENSAGEM_UNICA_DO_CADASTRO_PROVISORIA);
    expect(r.main).toBe((respostas[0] as { main: string }).main);
  }
  // Sem eco do e-mail na tela.
  expect(respostas[0]?.main).not.toContain(PREFIXO);
  expect(await chaveAberta()).toBe("false");
});

test("a chamada da ação capturada com a chave aberta e repetida depois de fechar dá 404 e nenhum convite novo", async ({
  page,
}) => {
  const capturado = novoEmail("repl1");
  const alvo = novoEmail("repl2");
  expect(alvo.length).toBe(capturado.length);
  let corpo: Buffer | null = null;
  let cabecalhos: Record<string, string> = {};
  await comCadastroAberto(async () => {
    page.on("request", (r) => {
      if (r.method() === "POST" && r.url().endsWith("/cadastro") && r.postDataBuffer()) {
        corpo = r.postDataBuffer();
        cabecalhos = r.headers();
      }
    });
    await pedir(page, capturado);
    await respostaVisivel(page);
  });
  expect(await chaveAberta()).toBe("false");
  expect(corpo).not.toBeNull();
  const trocado = Buffer.from(
    (corpo as unknown as Buffer).toString("latin1").split(capturado).join(alvo),
    "latin1",
  );
  expect(trocado.toString("latin1")).toContain(alvo);
  const antes = await linhasDe(alvo);
  const resposta = await page.context().request.post("/cadastro", {
    headers: {
      "content-type": cabecalhos["content-type"] as string,
      "next-action": cabecalhos["next-action"] as string,
      "x-real-ip": "10.77.1.1",
    },
    data: trocado,
  });
  expect(resposta.status()).toBe(404);
  expect(await linhasDe(alvo)).toEqual(antes);
  expect(antes).toEqual({ verificacoes: 0, usuarios: 0, convites: 0 });
});

// 06-51: a conexão que cai no pedido de cadastro não desmonta o formulário e o e-mail digitado fica; a ação do `<form>` segue sendo a própria
// Server Action (o envio antes da hidratação está em `formulario-sem-hidratar`). Religada a rede, o MESMO formulário envia.
test("conexão que cai no pedido: o formulário fica com o e-mail e avisa; religada, o mesmo formulário envia", async ({
  page,
}) => {
  const email = novoEmail("rede");
  await comCadastroAberto(async () => {
    await isolarIp(page);
    await page.goto("/cadastro");
    const campo = page.getByLabel("E-mail");
    await esperarHidratado(campo);
    await campo.fill(email);
    const derrubar = (url: URL) => url.pathname === "/cadastro";
    await page.route(derrubar, (rota) =>
      rota.request().method() === "POST" ? rota.abort("failed") : rota.continue(),
    );
    await page.getByRole("button", { name: "Receber o link" }).click();
    await expect(
      page.getByRole("alert").filter({ hasText: "Não conseguimos enviar agora." }),
    ).toBeVisible();
    await expect(page.getByLabel("E-mail")).toHaveValue(email);
    await page.getByRole("button", { name: "Receber o link" }).click();
    await expect(
      page.getByRole("alert").filter({ hasText: "Não conseguimos enviar agora." }),
    ).toBeVisible();
    await expect(page.getByLabel("E-mail")).toHaveValue(email);
    await page.unroute(derrubar);
    await page.getByRole("button", { name: "Receber o link" }).click();
    await expect(
      page.getByRole("heading", { level: 1, name: "Verifique seu e-mail" }),
    ).toBeVisible();
  });
});
