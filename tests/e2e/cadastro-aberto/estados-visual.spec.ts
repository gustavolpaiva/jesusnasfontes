import { randomBytes } from "node:crypto";
import { mkdirSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import AxeBuilder from "@axe-core/playwright";
import { expect, type Page } from "@playwright/test";
import {
  comCadastroAberto,
  comTextoJuridicoLiberado,
  limparCadastroAberto,
  semearContaEmAnalise,
  semearFilaDeCadastros,
  travarChaveNoArquivo,
} from "../../support/cadastro-aberto-e2e";
import { esperarHidratado } from "../../support/hidratacao";
import { entrarComoAdmin } from "../../support/login-admin-e2e";
import {
  convidarParaTeste,
  emailDeTeste,
  entrarPorLink,
  escrever,
  idDoUsuario,
  isolarIp,
  lerTexto,
} from "../../support/login-e2e";
import {
  limparRetornosPorPrefixo,
  type RetornosSemeados,
  semearRetornos,
} from "../../support/retornos-e2e";
import { prepararTela, TELAS, test } from "../fase/telas";

// A conferência visual da Fase 6 nas cinco larguras e nos dois temas (plano 06-46; RET-01, RET-04, RET-06, ABRE-01, ABRE-02, ABRE-04,
// ABRE-05; visual-verification-gate, G7). Os critérios são os de `06-UI-SPEC.md` (seção "Critérios de aceite") e foram copiados para
// `visual/leitura-final.md` ANTES de abrir qualquer captura. Cada estado é levado à tela POR MEIOS REAIS (formulário digitado e enviado,
// fila e diálogo do Admin, chave ligada pelo apoio do banco descartável) e a captura só vale se o texto que define o estado está na tela.
// Por combinação de largura (320, 360, 390, 768, 1280 por `setViewportSize`) e tema (claro e escuro por `emulateMedia`): mede rolagem
// horizontal, `h1`, campo de arquivo, `mailto:`, axe sério ou crítico e alvo menor que 44 px, e grava a captura de página inteira. As
// medidas vão para `visual/medidas.json` e NÃO reprovam o spec: o defeito de tela de outro plano é achado a registrar (AD6-39), não falha
// do instrumento. Reprova só o instrumento (tema que não muda o fundo, captura vazia, tela que não carregou).
// Banco SÓ o descartável da execução (as funções de semente recusam outro). A chave do cadastro aberto só liga dentro de
// `comCadastroAberto` e `comTextoJuridicoLiberado`, que desfazem e provam. E-mails só `@exemplo.invalid`. Só `--project=computador`;
// WebKit, aparelho real, leitor de tela e `prefers-reduced-motion`: NÃO EXERCIDO. Canário: nenhuma homologação, contas semeadas no banco da execução.

const LARGURAS = [320, 360, 390, 768, 1280] as const;
const TEMAS = ["claro", "escuro"] as const;
const PASTA =
  process.env.JNF_CAPTURAS_DIR ??
  path.resolve(process.cwd(), "../.planning/phases/06-retorno-e-abertura/visual");
const FUNDO = { claro: "rgb(250, 250, 247)", escuro: "rgb(21, 22, 26)" } as const;

const marca = randomBytes(4).toString("hex");
const prefixoDeRetorno = `Visual ${marca}`;
const prefixoDeCadastro = `v0646-${marca}`;
const DOMINIO = "@exemplo.invalid";

type Medida = {
  tela: string;
  largura: number;
  tema: string;
  excesso: number;
  h1: number;
  arquivos: number;
  mailto: number;
  axe: string[];
  pequenos: string[];
};
const medidas: Medida[] = [];
const telasFotografadas = new Set<string>();

test.describe.configure({ mode: "serial", timeout: 300_000 });
// O estado "cadastro-fechado" (a 404) depende da chave desligada fora dos `comCadastroAberto`: a trava a mantém assim para o arquivo.
travarChaveNoArquivo(test);
test.skip(
  ({ browserName, isMobile }) => browserName !== "chromium" || isMobile,
  "Só o projeto computador: as larguras vêm de setViewportSize; WebKit e aparelho real são NÃO EXERCIDO.",
);

async function mudarLargura(page: Page, largura: number): Promise<void> {
  await page.setViewportSize({ width: largura, height: largura >= 1280 ? 900 : 844 });
  await expect.poll(() => page.evaluate(() => window.innerWidth)).toBe(largura);
}

/** Espera as animações finitas (transições de 150 ms, fade do diálogo): lido no meio delas, o contraste é medido falso. */
async function esperarAnimacoes(page: Page): Promise<void> {
  await page.evaluate(() =>
    Promise.all(
      document
        .getAnimations()
        .filter((a) => a.effect?.getComputedTiming().iterations !== Number.POSITIVE_INFINITY)
        .map((a) => a.finished.catch(() => undefined)),
    ),
  );
}

async function medirDaPagina(page: Page) {
  return page.evaluate(() => {
    const pequenos: string[] = [];
    const alvos = document.querySelectorAll<HTMLElement>(
      "a[href], button, [role=radio], summary, input:not([type=hidden]):not([type=radio]), textarea",
    );
    for (const el of alvos) {
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0 || r.bottom <= 0 || r.right <= 0) continue;
      if (getComputedStyle(el).visibility === "hidden") continue;
      if (r.height < 43.5) {
        const nome = (el.getAttribute("aria-label") ?? el.textContent ?? "").trim().slice(0, 40);
        pequenos.push(`${el.tagName.toLowerCase()}:${nome}:${Math.round(r.height)}`);
      }
    }
    for (const radio of document.querySelectorAll<HTMLInputElement>("input[type=radio]")) {
      const caixa = (radio.closest("label") ?? radio).getBoundingClientRect();
      if (caixa.height > 0 && caixa.height < 43.5) {
        pequenos.push(`radio:${radio.value}:${Math.round(caixa.height)}`);
      }
    }
    return {
      excesso: document.documentElement.scrollWidth - window.innerWidth,
      h1: document.querySelectorAll("h1").length,
      arquivos: document.querySelectorAll('input[type="file"]').length,
      mailto: document.querySelectorAll('a[href^="mailto:"]').length,
      pequenos,
    };
  });
}

async function capturar(page: Page, nome: string): Promise<void> {
  mkdirSync(PASTA, { recursive: true });
  const arquivo = path.join(PASTA, `${nome}.png`);
  await page.screenshot({ path: arquivo, fullPage: true });
  expect(statSync(arquivo).size, `captura ${nome} não pode estar vazia`).toBeGreaterThan(1000);
}

/** Roda as cinco larguras nos dois temas sobre a página já no estado; mede e captura. */
async function fotografar(page: Page, tela: string, cinza = false): Promise<void> {
  for (const tema of TEMAS) {
    await page.emulateMedia({ colorScheme: tema === "escuro" ? "dark" : "light" });
    for (const largura of LARGURAS) {
      await mudarLargura(page, largura);
      await page.evaluate(() => window.scrollTo(0, 0));
      await esperarAnimacoes(page);
      // Controle positivo do instrumento: o tema pedido de fato muda o fundo.
      await expect
        .poll(() => page.evaluate(() => getComputedStyle(document.body).backgroundColor), {
          message: `${tela} ${largura} ${tema}: o fundo do tema`,
        })
        .toBe(FUNDO[tema]);
      await esperarAnimacoes(page);
      const m = await medirDaPagina(page);
      const { violations } = await new AxeBuilder({ page }).analyze();
      const axe = violations
        .filter((v) => v.impact === "serious" || v.impact === "critical")
        .map((v) => `${v.id}:${v.nodes.length}`);
      medidas.push({ tela, largura, tema, ...m, axe });
      await capturar(page, `${tela}-${largura}-${tema}`);
      if (cinza && tema === "claro" && (largura === 390 || largura === 1280)) {
        await page.evaluate(() => {
          document.documentElement.style.filter = "grayscale(1)";
        });
        try {
          const filtro = await page.evaluate(
            () => getComputedStyle(document.documentElement).filter,
          );
          expect(filtro, "controle positivo: o filtro de cinza vale").toContain("grayscale");
          await capturar(page, `${tela}-cinza-${largura}-claro`);
        } finally {
          await page.evaluate(() => {
            document.documentElement.style.filter = "";
          });
        }
      }
    }
  }
  telasFotografadas.add(tela);
}

async function h1(page: Page, nome: string | RegExp): Promise<void> {
  await expect(page.getByRole("heading", { level: 1, name: nome })).toBeVisible({
    timeout: 30_000,
  });
}

// ------------------------------------------------------------------------------------------------ semente própria

let semeados: RetornosSemeados | undefined;
let emailDoEstudante = "";
let idDoEstudante = "";
const registrosDeRetorno: { prefixo: string; semeados: RetornosSemeados }[] = [];
const estudantesDeFormulario: string[] = [];

const TEXTO_LONGO = `${prefixoDeRetorno} ${"Frase longa de teste para a leitura. ".repeat(60)}`
  .slice(0, 1499)
  .trimEnd();
const REFERENCIA_LONGA = "a".repeat(200);
const MARCACAO = "<b>negrito-de-teste</b>";

test.beforeAll(async () => {
  emailDoEstudante = emailDeTeste("visual46-est");
  await convidarParaTeste(emailDoEstudante);
  idDoEstudante = await idDoUsuario(emailDoEstudante);
  semeados = await semearRetornos(prefixoDeRetorno, idDoEstudante, {
    pendentes: 1,
    acatados: 1,
    recusados: 1,
  });
  registrosDeRetorno.push({ prefixo: prefixoDeRetorno, semeados });
  // Duas pendentes a mais, só nesta execução (cinco é o teto, há uma; ficam três): marcação HTML com referência hostil, e texto no teto
  // com referência de 200 caracteres sem espaço.
  const textoHostil = `${prefixoDeRetorno} ${MARCACAO} e mais texto de teste`;
  const extras = [
    { tipo: "correcao", alvo: "passagem", texto: textoHostil, referencia: `<i>ref-de-teste</i>` },
    { tipo: "melhoria", alvo: "ficha", texto: TEXTO_LONGO, referencia: REFERENCIA_LONGA },
  ];
  for (const e of extras) {
    await escrever(
      "insert into privado.retorno (estudante_id, tipo, alvo, texto, referencia) values ($1, $2, $3, $4, $5)",
      [idDoEstudante, e.tipo, e.alvo, e.texto, e.referencia],
    );
    const id = await lerTexto(
      "select id::text as t from privado.retorno where estudante_id = $1 and texto = $2",
      [idDoEstudante, e.texto],
    );
    semeados.pendentes.push({ id, texto: e.texto });
  }
});

test.afterAll(async () => {
  for (const { prefixo, semeados: s } of registrosDeRetorno.splice(0)) {
    await limparRetornosPorPrefixo(prefixo, s);
  }
  await limparCadastroAberto(prefixoDeCadastro);
  mkdirSync(PASTA, { recursive: true });
  writeFileSync(path.join(PASTA, "medidas.json"), `${JSON.stringify(medidas, null, 1)}\n`);
});

// ------------------------------------------------------------------------------------------------ as treze telas da lista única

const IDS_DA_LISTA = [
  "retornos-formulario",
  "retornos-formulario-com-erros",
  "retornos-meus-vazio",
  "retornos-meus-cheio",
  "retornos-admin-pendentes",
  "retornos-admin-acatados",
  "retornos-admin-recusados",
  "retornos-admin-dialogo",
  "cadastro-em-analise",
  "cadastro-admin-chave",
  "cadastro-admin-fila",
  "cadastro-admin-dialogo",
] as const;
const COM_CINZA = new Set<string>(["retornos-meus-cheio", "retornos-admin-recusados"]);

for (const id of IDS_DA_LISTA) {
  test(`captura: ${id}`, async ({ page }) => {
    const tela = TELAS.find((t) => t.id === id);
    expect(tela, `tela ${id} ausente de TELAS`).toBeDefined();
    if (!tela) return;
    await mudarLargura(page, 1280);
    await prepararTela(page, tela);
    await fotografar(page, id, COM_CINZA.has(id) || Boolean(tela.cinza));
  });
}

// ------------------------------------------------------------------------------------------------ retornos: estados do formulário

const botaoEnviar = (page: Page) =>
  page.getByRole("button", { name: "Enviar retorno", exact: true });
const campoTexto = (page: Page) => page.getByLabel("O que você quer dizer", { exact: true });
const campoReferencia = (page: Page) => page.getByLabel("Referência (opcional)", { exact: true });

async function escolher(page: Page, tipo: string, alvo: string): Promise<void> {
  await page.getByRole("radio", { name: tipo, exact: true }).check();
  await page.getByRole("radio", { name: alvo, exact: true }).check();
}

async function novoEstudante(page: Page, apelido: string): Promise<string> {
  const email = emailDeTeste(apelido);
  await convidarParaTeste(email);
  await entrarPorLink(page, email);
  estudantesDeFormulario.push(email);
  return idDoUsuario(email);
}

test("captura: retornos-formulario-enviado e retornos-formulario-repetido (enviado de verdade, depois o mesmo texto outra vez)", async ({
  page,
}) => {
  const id = await novoEstudante(page, "visual46-form");
  const p = `Enviado ${marca}`;
  await mudarLargura(page, 390);
  await page.goto("/retornos/enviar");
  await h1(page, "Enviar um retorno");
  await esperarHidratado(botaoEnviar(page));
  await escolher(page, "Ajuste", "O site");
  const texto = `${p} o botão fica pequeno demais no celular e eu erro o toque.`;
  await campoTexto(page).fill(texto);
  await campoReferencia(page).fill("Tela Meus retornos");
  await botaoEnviar(page).click();
  await expect(page.getByRole("heading", { level: 2, name: "Retorno enviado" })).toBeVisible();
  await expect(page.locator("form")).toHaveCount(0);
  // Registra a linha criada para a limpeza, por ID.
  const criado = await lerTexto(
    "select id::text as t from privado.retorno where estudante_id = $1 and texto = $2",
    [id, texto],
  );
  registrosDeRetorno.push({
    prefixo: p,
    semeados: {
      pendentes: [{ id: criado, texto }],
      acatados: [],
      recusados: [],
      sessaoAdmin: null,
      adminUsuarioId: null,
    },
  });
  expect(new URL(page.url()).search, "nenhum texto de retorno na URL").toBe("");
  await fotografar(page, "retornos-formulario-enviado");

  await mudarLargura(page, 390);
  await page.getByRole("button", { name: "Enviar outro" }).click();
  await h1(page, "Enviar um retorno");
  await esperarHidratado(botaoEnviar(page));
  await escolher(page, "Ajuste", "O site");
  await campoTexto(page).fill(texto.toUpperCase());
  await botaoEnviar(page).click();
  await expect(
    page.getByRole("status").filter({ hasText: "Você já enviou este retorno" }),
  ).toBeVisible();
  await fotografar(page, "retornos-formulario-repetido");
});

test("captura: retornos-formulario-limite (cinco pendentes semeadas, o sexto recusado com o texto mantido)", async ({
  page,
}) => {
  const id = await novoEstudante(page, "visual46-limite");
  const p = `Limite ${marca}`;
  const s = await semearRetornos(p, id, { pendentes: 5, acatados: 0, recusados: 0 });
  registrosDeRetorno.push({ prefixo: p, semeados: s });
  await mudarLargura(page, 390);
  await page.goto("/retornos/enviar");
  await h1(page, "Enviar um retorno");
  await esperarHidratado(botaoEnviar(page));
  await escolher(page, "Correção", "Uma Passagem");
  await campoTexto(page).fill(`${p} sexto retorno que não cabe, o limite já foi atingido.`);
  await botaoEnviar(page).click();
  await expect(page.getByRole("status").filter({ hasText: "5 retornos pendentes" })).toBeVisible();
  await expect(campoTexto(page)).not.toHaveValue("");
  await fotografar(page, "retornos-formulario-limite");
});

// ------------------------------------------------------------------------------------------------ retornos: textos no extremo

test("captura: retornos-meus-extremos (referência de 200 caracteres sem espaço, marcação literal, três situações)", async ({
  page,
}) => {
  await mudarLargura(page, 390);
  await entrarPorLink(page, emailDoEstudante);
  await page.goto("/retornos");
  await h1(page, "Meus retornos");
  await expect(page.getByText(REFERENCIA_LONGA)).toBeVisible();
  await expect(page.getByText("<i>ref-de-teste</i>")).toBeVisible();
  await expect(page.locator("main i")).toHaveCount(0);
  await fotografar(page, "retornos-meus-extremos", true);
});

test("captura: retornos-admin-extremos (texto no teto com 'Ler o texto completo', marcação literal, referência como texto)", async ({
  page,
}) => {
  await mudarLargura(page, 390);
  await entrarComoAdmin(page, "visual46-adm");
  await page.goto("/admin/retornos");
  await h1(page, "Retornos");
  const hostil = page
    .locator('[data-slot="retorno-da-fila"]')
    .filter({ hasText: prefixoDeRetorno })
    .filter({ hasText: "negrito-de-teste" });
  await expect(hostil).toBeVisible();
  await expect(hostil.locator("b, img")).toHaveCount(0);
  await expect(hostil.locator("a[href]")).toHaveCount(0);
  await expect(page.getByText("Ler o texto completo").first()).toBeVisible();
  await fotografar(page, "retornos-admin-extremos");
});

test("captura: retornos-admin-filtro-desconhecido (valor desconhecido cai em Pendentes)", async ({
  page,
}) => {
  await mudarLargura(page, 390);
  await entrarComoAdmin(page, "visual46-adm");
  await page.goto("/admin/retornos?filtro=desconhecido");
  await h1(page, "Retornos");
  // Valor desconhecido cai em Pendentes (UI-SPEC): o filtro ativo é o dos pendentes.
  await expect(page.getByRole("link", { name: /^Pendentes/ })).toHaveAttribute("aria-current", /./);
  await fotografar(page, "retornos-admin-filtro-desconhecido");
});

// ------------------------------------------------------------------------------------------------ cadastro aberto

test("captura: cadastro-fechado (a mesma 404 de qualquer endereço)", async ({ page }) => {
  await mudarLargura(page, 390);
  await page.goto("/cadastro");
  await h1(page, "Página não encontrada");
  await expect(page.getByRole("button", { name: "Receber o link" })).toHaveCount(0);
  await fotografar(page, "cadastro-fechado");
});

test("captura: cadastro-publico, cadastro-erro e cadastro-enviado (chave ligada só dentro do apoio, desfeita e provada)", async ({
  page,
}) => {
  await comCadastroAberto(async () => {
    await isolarIp(page);
    await mudarLargura(page, 390);
    await page.goto("/cadastro");
    await h1(page, "Criar uma conta");
    await fotografar(page, "cadastro-publico");

    await mudarLargura(page, 390);
    const campo = page.getByLabel("E-mail");
    await esperarHidratado(campo);
    await page.getByRole("button", { name: "Receber o link" }).click();
    await expect(page.getByText("Digite o seu e-mail.")).toBeVisible();
    await campo.fill("sem-arroba");
    await page.getByRole("button", { name: "Receber o link" }).click();
    await expect(
      page.getByText("Esse e-mail parece incompleto. Confira e tente de novo."),
    ).toBeVisible();
    await fotografar(page, "cadastro-erro");

    await mudarLargura(page, 390);
    await campo.fill(`${prefixoDeCadastro}-novo${DOMINIO}`);
    await page.getByRole("button", { name: "Receber o link" }).click();
    await h1(page, "Verifique seu e-mail");
    expect(page.url(), "o e-mail não vai à URL").not.toContain("exemplo.invalid");
    await expect(page.locator("main")).not.toContainText("exemplo.invalid");
    await fotografar(page, "cadastro-enviado");
  });
});

test("captura: cadastro-admin-chave-liberada e o diálogo de Ligar com erro de referência (a chave segue fechada)", async ({
  page,
}) => {
  await comTextoJuridicoLiberado(async () => {
    await mudarLargura(page, 390);
    await entrarComoAdmin(page, "visual46-adm");
    await page.goto("/admin/cadastro-aberto");
    await h1(page, "Cadastro aberto");
    await expect(page.getByText("Texto jurídico liberado: sim")).toBeVisible();
    await expect(page.getByText("Cadastro aberto: não")).toBeVisible();
    await fotografar(page, "cadastro-admin-chave-liberada");

    await mudarLargura(page, 390);
    const ligar = page.locator('[data-slot="ligar-chave"]');
    await esperarHidratado(ligar);
    await expect(page.locator('[data-slot="desligar-chave"]')).toBeEnabled();
    await ligar.click();
    const dialogo = page.getByRole("alertdialog");
    await expect(dialogo).toBeVisible();
    // Referência curta demais: o erro aparece ao digitar e o botão "Ligar" fica desabilitado (nada é enviado).
    await dialogo.getByLabel("Referência da ordem escrita do dono").fill("ab");
    await expect(dialogo.getByRole("button", { name: "Ligar", exact: true })).toBeDisabled();
    await expect(
      dialogo.getByText("Escreva a referência da ordem, com pelo menos 3 caracteres."),
    ).toBeVisible();
    await fotografar(page, "cadastro-admin-chave-dialogo-ligar");
  });
});

test("captura: cadastro-admin-chave-ligada e o diálogo de Desligar (chave ligada só pelo apoio)", async ({
  page,
}) => {
  await comCadastroAberto(async () => {
    await mudarLargura(page, 390);
    await entrarComoAdmin(page, "visual46-adm");
    await page.goto("/admin/cadastro-aberto");
    await h1(page, "Cadastro aberto");
    await expect(page.getByText("Cadastro aberto: sim")).toBeVisible();
    await fotografar(page, "cadastro-admin-chave-ligada");

    await mudarLargura(page, 390);
    const desligar = page.locator('[data-slot="desligar-chave"]');
    await esperarHidratado(desligar);
    await expect(desligar).toBeEnabled();
    await desligar.click();
    await expect(page.getByRole("alertdialog")).toBeVisible();
    await expect(
      page.getByRole("alertdialog").getByRole("heading", { name: "Desligar o cadastro aberto?" }),
    ).toBeVisible();
    await fotografar(page, "cadastro-admin-chave-dialogo-desligar");
  });
});

test("captura: cadastro-admin-fila-ver (?ver mostra só o e-mail da linha), aprovadas e recusadas", async ({
  page,
}) => {
  const contas = await semearFilaDeCadastros(prefixoDeCadastro, 2);
  await semearContaEmAnalise(`${prefixoDeCadastro}-apr${DOMINIO}`, "aprovada");
  await semearContaEmAnalise(`${prefixoDeCadastro}-rec${DOMINIO}`, "recusada");
  const alvo = contas[1];
  expect(alvo, "segunda conta da fila").toBeDefined();
  if (!alvo) return;
  await mudarLargura(page, 390);
  await entrarComoAdmin(page, "visual46-adm");
  await page.goto("/admin/cadastros");
  await h1(page, "Cadastros");
  await expect(page.locator('[data-slot="email-do-cadastro"]')).toHaveCount(0);
  await page.goto(`/admin/cadastros?ver=${alvo.convite.slice(0, 8)}`);
  await h1(page, "Cadastros");
  await expect(page.locator('[data-slot="email-do-cadastro"]')).toHaveText(alvo.email);
  await expect(page.locator('a[href^="mailto:"]')).toHaveCount(0);
  await fotografar(page, "cadastro-admin-fila-ver");

  await mudarLargura(page, 390);
  await page.goto("/admin/cadastros?filtro=aprovadas");
  await h1(page, "Cadastros");
  await expect(page.locator('[data-slot="cadastro-da-fila"]').first()).toBeVisible();
  await fotografar(page, "cadastro-admin-fila-aprovadas", true);

  await mudarLargura(page, 390);
  await page.goto("/admin/cadastros?filtro=recusadas");
  await h1(page, "Cadastros");
  await expect(page.locator('[data-slot="cadastro-da-fila"]').first()).toBeVisible();
  await fotografar(page, "cadastro-admin-fila-recusadas", true);
});

// ------------------------------------------------------------------------------------------------ entradas

test("captura: admin-entrada (os três cartões novos da Administração) e admin-menu-aberto", async ({
  page,
}) => {
  await mudarLargura(page, 390);
  await entrarComoAdmin(page, "visual46-adm");
  await page.goto("/admin");
  await h1(page, "Administração");
  for (const nome of ["Retornos", "Cadastro aberto", "Cadastros"]) {
    await expect(
      page.locator('[data-slot="areas-de-administracao"] li').filter({ hasText: nome }).first(),
    ).toBeVisible();
  }
  await fotografar(page, "admin-entrada");

  await mudarLargura(page, 390);
  await page.goto("/trilhas");
  await h1(page, "Trilhas");
  const menu = page.getByRole("button", { name: "Abrir menu" });
  await esperarHidratado(menu);
  await menu.click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await expect(page.getByRole("heading", { name: "Administração" })).toBeVisible();
  await fotografar(page, "admin-menu-aberto");
});

test("captura: entradas-acervo e entradas-conta (o link 'Enviar um retorno' do Estudante)", async ({
  page,
}) => {
  await mudarLargura(page, 390);
  await entrarPorLink(page, emailDoEstudante);
  await page.goto("/acervo");
  await expect(page.getByRole("heading", { level: 1 }).first()).toBeVisible();
  await expect(page.getByRole("link", { name: "Enviar um retorno" }).first()).toBeVisible();
  await fotografar(page, "entradas-acervo");
  await mudarLargura(page, 390);
  await page.goto("/conta");
  await h1(page, "Conta");
  await expect(page.getByRole("link", { name: "Meus retornos" }).first()).toBeVisible();
  await fotografar(page, "entradas-conta");
});

test("o instrumento mediu as telas esperadas, nas dez combinações cada uma", () => {
  const porTela = new Map<string, number>();
  for (const m of medidas) porTela.set(m.tela, (porTela.get(m.tela) ?? 0) + 1);
  for (const [tela, n] of porTela) {
    expect(n, `${tela}: combinações medidas`).toBe(LARGURAS.length * TEMAS.length);
  }
  expect(telasFotografadas.size, "telas fotografadas").toBeGreaterThanOrEqual(13);
});
