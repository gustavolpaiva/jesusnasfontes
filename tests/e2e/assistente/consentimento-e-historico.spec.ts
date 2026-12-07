import { mkdirSync } from "node:fs";
import { join } from "node:path";
import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, test } from "@playwright/test";
import {
  HASH_DO_CONSENTIMENTO,
  TEXTO_DE_CONSENTIMENTO_PROVISORIO,
  VERSAO_DO_CONSENTIMENTO,
} from "../../../src/modules/assistente/texto-de-consentimento";
import {
  aceitesDoAssistente,
  FONTE_DO_ASSISTENTE as FONTE,
  linhasDoHistorico,
  PERGUNTA_DO_PERCURSO,
  semearAceiteDoAssistente,
  semearAFonteDoAssistente,
  semearNoHistorico,
} from "../../support/assistente-e2e";
import {
  desligarAssistenteDeTeste,
  ligarAssistenteDeTeste,
  soltarOEstadoDoAssistente,
  tomarOEstadoDoAssistente,
} from "../../support/assistente-ligado";
import { esperarHidratado } from "../../support/hidratacao";
import {
  convidarParaTeste,
  emailDeTeste,
  entrarPorLink,
  idDoUsuario,
} from "../../support/login-e2e";

// As duas telas do dado pessoal do Assistente, ponta a ponta no navegador (plano 04-27; ASST-14, ASST-15; T-04-75, T-04-76, T-04-77): o aviso
// antes da primeira pergunta (sem aceite o campo de pergunta NÃO existe), o aceite (versão e hash gravados), a pergunta ao servidor fictício, o
// histórico (só do próprio Estudante, só os últimos 90 dias, do mais novo ao mais antigo, 20 por página, nada de pergunta na URL) e o apagar com
// confirmação. O Estudante é o convidado do harness em banco descartável; o provedor é o HTTP fictício em 127.0.0.1 (G10). As linhas de outro
// Estudante e as de 89 e 91 dias são semeadas com frases de teste. Só o projeto `computador` roda (o WebKit é NÃO EXERCIDO e dois projetos
// religariam o mesmo interruptor). Critérios das capturas: `.planning/phases/04-assistente/visual/04-27-leitura.md` (escritos antes).
// Com `JNF_CAPTURAS_DIR` a spec grava as capturas `04-27-*.png`.

const SENTINELA_89 = "SENTINELA-DE-89-DIAS pergunta guardada";
const SENTINELA_91 = "SENTINELA-DE-91-DIAS pergunta vencida";
const SENTINELA_OUTRO = "SENTINELA-DE-OUTRO-ESTUDANTE pergunta alheia";
const SENTINELA_PAGINA = "SENTINELA-DE-PAGINA";
const PARAGRAFOS = TEXTO_DE_CONSENTIMENTO_PROVISORIO.split("\n\n");

async function semViolacaoSeria(page: Page): Promise<void> {
  const { violations } = await new AxeBuilder({ page }).analyze();
  expect(violations.filter((v) => v.impact === "serious" || v.impact === "critical")).toEqual([]);
}

async function semRolagemHorizontal(page: Page): Promise<boolean> {
  return page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
}

async function capturar(page: Page, nome: string): Promise<void> {
  const pasta = process.env.JNF_CAPTURAS_DIR;
  if (!pasta) return;
  mkdirSync(pasta, { recursive: true });
  await page.screenshot({ path: join(pasta, `04-27-${nome}.png`), fullPage: true });
}

/** Convida o Estudante (aviso da plataforma já aceito) e entra; com `comAceite` semeia também o aceite do Assistente. */
async function entrar(page: Page, prefixo: string, comAceite: boolean): Promise<string> {
  const email = emailDeTeste(prefixo);
  await convidarParaTeste(email);
  if (comAceite) await semearAceiteDoAssistente(email);
  await entrarPorLink(page, email);
  return email;
}

const perguntasDaLista = (page: Page) => page.locator('[data-slot="pergunta-do-historico"]');

test.describe.configure({ mode: "serial" });

test.describe("consentimento e histórico do Assistente", () => {
  test.skip(
    ({ browserName, isMobile }) => browserName !== "chromium" || isMobile,
    "Só o projeto computador: o WebKit é NÃO EXERCIDO e dois projetos religariam o mesmo interruptor.",
  );

  test.beforeAll(async () => {
    // A vez do interruptor global (os arquivos do Assistente o ligam e desligam; os workers rodam em paralelo) e a conferência do banco, antes de semear.
    test.setTimeout(1_500_000);
    await tomarOEstadoDoAssistente();
    await ligarAssistenteDeTeste();
    await semearAFonteDoAssistente();
  });
  test.afterAll(async () => {
    // Também quando um teste falha: o banco da execução volta ao estado de fábrica.
    try {
      await desligarAssistenteDeTeste();
    } finally {
      await soltarOEstadoDoAssistente();
    }
  });

  test("sem aceite: só o aviso, sem campo de pergunta; aceitar grava versão e hash e abre o campo", async ({
    page,
  }) => {
    test.setTimeout(120_000);
    const email = await entrar(page, "assistente-aviso", false);
    expect(await aceitesDoAssistente(email)).toBe(0);

    await page.goto("/assistente");
    const titulo = page.getByRole("heading", { level: 1, name: "Antes da primeira pergunta" });
    await expect(titulo).toBeVisible();
    // Foco inicial no título, nunca no botão de aceitar.
    await expect(titulo).toBeFocused();
    // C6: nenhum campo de pergunta na página, nem escondido, e nenhum botão "Perguntar".
    await expect(page.getByLabel("Sua pergunta")).toHaveCount(0);
    await expect(page.locator("#pergunta-do-assistente")).toHaveCount(0);
    await expect(page.locator("textarea")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Perguntar" })).toHaveCount(0);
    // C2: o texto é provisório e a tela o diz.
    await expect(page.locator('[data-slot="marca-provisoria"]')).toBeVisible();
    // C3: os seis parágrafos, na ordem.
    expect(PARAGRAFOS.length).toBe(6);
    const corpo = page.locator('[data-slot="consentimento-do-assistente"] p.text-leitura');
    await expect(corpo).toHaveCount(6);
    for (const [i, paragrafo] of PARAGRAFOS.entries()) {
      await expect(corpo.nth(i)).toHaveText(paragrafo);
    }
    // C4: versão e hash só em "Detalhes do aviso", fechado por padrão.
    const detalhes = page.getByRole("button", { name: "Detalhes do aviso" });
    await expect(detalhes).toHaveAttribute("aria-expanded", "false");
    await expect(page.getByText(VERSAO_DO_CONSENTIMENTO)).toBeHidden();
    await expect(page.locator("body")).not.toContainText(HASH_DO_CONSENTIMENTO.slice(0, 12));
    await detalhes.click();
    await expect(
      page.getByText(`Versão ${VERSAO_DO_CONSENTIMENTO} · ${HASH_DO_CONSENTIMENTO.slice(0, 12)}`),
    ).toBeVisible();
    // O hash inteiro nunca vai à tela.
    await expect(page.locator("body")).not.toContainText(HASH_DO_CONSENTIMENTO);
    await detalhes.click();
    // C5: botão único primário com 44 px ou mais; "Voltar" leva às Trilhas.
    const aceitar = page.getByRole("button", { name: "Aceitar e continuar" });
    expect((await aceitar.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(44);
    await expect(page.getByRole("link", { name: "Voltar" }).first()).toHaveAttribute(
      "href",
      "/trilhas",
    );
    await expect(page.getByRole("link", { name: "Ver meu histórico" })).toHaveAttribute(
      "href",
      "/assistente/historico",
    );
    await expect(page.getByRole("link", { name: "Meus dados" })).toHaveAttribute("href", "/conta");
    await semViolacaoSeria(page);
    expect(await semRolagemHorizontal(page)).toBe(true);
    await capturar(page, "aviso-1280");
    for (const largura of [390, 360]) {
      await page.setViewportSize({ width: largura, height: 844 });
      expect(await semRolagemHorizontal(page)).toBe(true);
      await expect(page.locator("textarea")).toHaveCount(0);
      await capturar(page, `aviso-${largura}`);
    }
    await page.setViewportSize({ width: 1280, height: 800 });

    // O link "Ler o aviso" do estado `consentimento` aponta para esta rota: ela não é um beco sem saída.
    await page.goto("/assistente/consentimento");
    await expect(page).toHaveURL(/\/assistente$/);
    await expect(titulo).toBeVisible();

    // Aceitar: grava a versão e o hash do texto exato; o campo aparece e recebe o foco; o aviso sai.
    await esperarHidratado(page.getByRole("button", { name: "Aceitar e continuar" }));
    await page.getByRole("button", { name: "Aceitar e continuar" }).click();
    const campo = page.getByLabel("Sua pergunta");
    await expect(campo).toBeVisible();
    await expect(campo).toBeFocused();
    await expect(titulo).toHaveCount(0);
    expect(await aceitesDoAssistente(email, true)).toBe(1);
    expect(await aceitesDoAssistente(email)).toBe(1);
    // Controle positivo: o link para o histórico agora está na conversa.
    await expect(page.getByRole("link", { name: "Histórico" })).toHaveAttribute(
      "href",
      "/assistente/historico",
    );
    // Persistente: recarregar não pede o aviso de novo.
    await page.reload();
    await expect(page.getByLabel("Sua pergunta")).toBeVisible();
    await expect(page.getByRole("heading", { level: 1, name: "Pergunte ao Acervo" })).toBeVisible();
    // Aceitar de novo (outra aba) não duplica.
    expect(await aceitesDoAssistente(email)).toBe(1);
    expect(new URL(page.url()).search).toBe("");
  });

  test("percurso: pergunta, histórico só dele e dos últimos 90 dias, e apagar tudo com confirmação", async ({
    page,
    browser,
  }) => {
    test.setTimeout(240_000);
    const email = await entrar(page, "assistente-historico", true);
    const idA = await idDoUsuario(email);
    await semearNoHistorico(idA, { prefixo: SENTINELA_89, diasAtras: 89 });
    await semearNoHistorico(idA, { prefixo: SENTINELA_91, diasAtras: 91 });

    // Outro Estudante, noutro contexto de navegador, com uma linha com sentinela: o histórico de A nunca a mostra.
    const outroContexto = await browser.newContext();
    const paginaB = await outroContexto.newPage();
    let linhasDeB = 0;
    try {
      const emailB = await entrar(paginaB, "assistente-outro", true);
      const idB = await idDoUsuario(emailB);
      await semearNoHistorico(idB, { prefixo: SENTINELA_OUTRO, diasAtras: 1 });
      linhasDeB = await linhasDoHistorico(idB);
      expect(linhasDeB).toBe(1);
      // Controle positivo: a sentinela existe e B a vê (a medida de A não é cega).
      await paginaB.goto("/assistente/historico");
      await expect(perguntasDaLista(paginaB)).toHaveText([`${SENTINELA_OUTRO} 1`]);

      // A pergunta de verdade, ao servidor fictício.
      await page.goto("/assistente");
      const campo = page.getByLabel("Sua pergunta");
      await esperarHidratado(campo);
      await campo.fill(PERGUNTA_DO_PERCURSO);
      await page.getByRole("button", { name: "Perguntar" }).click();
      await expect(page.getByRole("heading", { level: 2, name: "Resposta" })).toBeVisible();
      expect(await linhasDoHistorico(idA)).toBe(3);

      // O histórico: a pergunta feita agora, depois a de 89 dias; nunca a de 91 dias nem a de outro Estudante.
      await page.getByRole("link", { name: "Histórico" }).click();
      await expect(page.getByRole("heading", { level: 1, name: "Histórico" })).toBeVisible();
      await expect(perguntasDaLista(page)).toHaveText([PERGUNTA_DO_PERCURSO, `${SENTINELA_89} 1`]);
      await expect(page.locator("body")).not.toContainText("SENTINELA-DE-91-DIAS");
      await expect(page.locator("body")).not.toContainText("SENTINELA-DE-OUTRO-ESTUDANTE");
      // H7: nada da pergunta na URL nem no título da aba.
      expect(page.url()).not.toContain("zangarilho");
      expect(new URL(page.url()).search).toBe("");
      expect(await page.title()).not.toContain("zangarilho");
      expect(await page.title()).toContain("Histórico");
      // H2: data e hora em Brasília, sem sigla UTC.
      const primeiro = page.locator('[data-slot="item-do-historico"]').first();
      await expect(primeiro).toContainText(/\d{1,2} de [a-zç]+ de \d{4}, \d{2}:\d{2}/);
      await expect(page.locator("main, body").first()).not.toContainText(/\bUTC\b/);
      // O cabeçalho do histórico.
      await expect(page.getByText("90 dias")).toBeVisible();
      await expect(page.getByRole("link", { name: "Voltar ao Assistente" })).toHaveAttribute(
        "href",
        "/assistente",
      );

      // H3: aberto, a resposta validada com a Citação em inglês, o rótulo de IA, "Guardada até" e nenhum Mapa.
      const gatilho = primeiro.getByRole("button");
      expect((await gatilho.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(56);
      await gatilho.click();
      await expect(primeiro.locator('[data-slot="texto-da-afirmacao"]').first()).toContainText(
        "A Fonte diz:",
      );
      const citacao = primeiro.locator('[data-slot="citacao-do-assistente"]').first();
      await expect(citacao.locator('[lang="en"]').first()).toContainText(FONTE.trecho);
      await expect(primeiro.locator('[data-slot="rotulo-de-ia"]')).toBeVisible();
      await expect(primeiro).toContainText(/Guardada até \d{1,2} de [a-zç]+ de \d{4}/);
      await expect(page.locator('[data-slot="mapa-do-assistente"]')).toHaveCount(0);
      await semViolacaoSeria(page);
      expect(await semRolagemHorizontal(page)).toBe(true);
      await capturar(page, "historico-1280");
      await page.setViewportSize({ width: 390, height: 844 });
      expect(await semRolagemHorizontal(page)).toBe(true);
      await capturar(page, "historico-390");
      await page.setViewportSize({ width: 360, height: 800 });
      expect(await semRolagemHorizontal(page)).toBe(true);
      await capturar(page, "historico-360");
      await page.setViewportSize({ width: 1280, height: 800 });

      // H4: "Apagar tudo" no FIM da lista (abaixo do último item), com 44 px.
      const apagar = page.getByRole("button", { name: "Apagar tudo" });
      const caixaApagar = await apagar.boundingBox();
      const caixaUltima = await page
        .locator('[data-slot="item-do-historico"]')
        .last()
        .boundingBox();
      expect(caixaApagar && caixaUltima).toBeTruthy();
      expect(
        (caixaApagar?.y ?? 0) > (caixaUltima?.y ?? 9999) + (caixaUltima?.height ?? 0) - 1,
      ).toBe(true);
      expect(caixaApagar?.height ?? 0).toBeGreaterThanOrEqual(44);

      // H5: o diálogo abre com o foco em "Cancelar"; Esc fecha e devolve o foco ao botão; nada foi apagado.
      await esperarHidratado(apagar);
      await apagar.click();
      const dialogo = page.getByRole("alertdialog", { name: "Apagar todo o histórico?" });
      await expect(dialogo).toBeVisible();
      await expect(dialogo).toContainText("não pode ser desfeito");
      await expect(dialogo).toContainText("não devolve as perguntas do dia");
      await expect(dialogo.getByRole("button", { name: "Cancelar" })).toBeFocused();
      await capturar(page, "dialogo-1280");
      await page.keyboard.press("Escape");
      await expect(dialogo).toHaveCount(0);
      await expect(apagar).toBeFocused();
      expect(await linhasDoHistorico(idA)).toBe(3);
      // Cancelar também não apaga.
      await apagar.click();
      await dialogo.getByRole("button", { name: "Cancelar" }).click();
      await expect(dialogo).toHaveCount(0);
      expect(await linhasDoHistorico(idA)).toBe(3);

      // Apagar: o histórico fica vazio, a mensagem de sucesso em role=status, e só o de A some (inclusive a linha vencida).
      await apagar.click();
      await dialogo.getByRole("button", { name: "Apagar tudo" }).click();
      await expect(
        page.getByRole("status").filter({ hasText: "Seu histórico foi apagado." }),
      ).toBeVisible();
      await expect(page.getByText("Nenhuma pergunta guardada")).toBeVisible();
      await expect(page.getByText("Suas perguntas aparecem aqui por 90 dias.")).toBeVisible();
      await expect(perguntasDaLista(page)).toHaveCount(0);
      await expect(page.getByRole("button", { name: "Apagar tudo" })).toHaveCount(0);
      await expect(page.getByRole("link", { name: "Fazer uma pergunta" })).toHaveAttribute(
        "href",
        "/assistente",
      );
      expect(await linhasDoHistorico(idA)).toBe(0);
      expect(await linhasDoHistorico(idB)).toBe(linhasDeB);
      await capturar(page, "historico-vazio-1280");
      // Apagar o histórico não retira o aceite: a conversa segue com o campo.
      await page.goto("/assistente");
      await expect(page.getByLabel("Sua pergunta")).toBeVisible();
      expect(await aceitesDoAssistente(email)).toBe(1);
      // O histórico de B continua intacto.
      await paginaB.reload();
      await expect(perguntasDaLista(paginaB)).toHaveText([`${SENTINELA_OUTRO} 1`]);
    } finally {
      await outroContexto.close();
    }
  });

  test("paginação por cursor: 20 por página, sem repetir nem perder, e cursor adulterado volta às mais recentes", async ({
    page,
  }) => {
    test.setTimeout(120_000);
    const email = await entrar(page, "assistente-paginas", true);
    const id = await idDoUsuario(email);
    await semearNoHistorico(id, { prefixo: SENTINELA_PAGINA, diasAtras: 3, quantas: 23 });

    await page.goto("/assistente/historico");
    await expect(perguntasDaLista(page)).toHaveCount(20);
    const primeiraPagina = await perguntasDaLista(page).allTextContents();
    const mais = page.getByRole("link", { name: "Mostrar mais" });
    const destino = await mais.getAttribute("href");
    // O cursor é data e id, nunca texto de pergunta.
    expect(destino).toMatch(/^\/assistente\/historico\?ate=/);
    expect(destino).not.toContain("SENTINELA");
    await mais.click();
    await expect(page).toHaveURL(/\?ate=/);
    await expect(perguntasDaLista(page)).toHaveCount(3);
    const segunda = await perguntasDaLista(page).allTextContents();
    // Sem repetir e sem perder: as 23 distintas, na ordem do mais novo ao mais antigo.
    expect(new Set([...primeiraPagina, ...segunda]).size).toBe(23);
    expect([...primeiraPagina, ...segunda]).toEqual(
      Array.from({ length: 23 }, (_, i) => `${SENTINELA_PAGINA} ${i + 1}`),
    );
    await expect(page.getByRole("link", { name: "Mostrar mais" })).toHaveCount(0);
    await expect(page.getByRole("link", { name: "Voltar às mais recentes" })).toBeVisible();

    // Cursor adulterado: nunca vira erro de banco nem lista vazia; volta às mais recentes.
    await page.goto("/assistente/historico?ate=lixo%27%3B--");
    await expect(perguntasDaLista(page)).toHaveCount(20);
  });
});
