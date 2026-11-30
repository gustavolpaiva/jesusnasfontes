import { randomUUID } from "node:crypto";
import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, test } from "@playwright/test";
import { BUSCA, RESULTADO } from "../../../src/modules/mapa/textos";
import { procurarNoLog } from "../../support/captura-logs";
import { esperarHidratado } from "../../support/hidratacao";
import { convidarParaTeste, emailDeTeste, entrarPorLink } from "../../support/login-e2e";
import { CENARIOS } from "../../support/mapa-semente";

// A busca do Mapa por Passagem (MAPA-01, MAPA-02, D-19, T-03-55; UI-SPEC telas 2 e 3, parte "por Passagem"). Roda sobre
// a semente única do Mapa (plano 03-35, `semearMapaDeTeste` em `scripts/dev/e2e.ts`), que reescreve o texto de poucos
// versículos com o prefixo "[teste]". Com a semente no banco, a busca de uma palavra acha TAMBÉM versículos reais da
// Bíblia Livre: cada asserção é sobre os versículos do catálogo da semente, nunca sobre a contagem total.
//
// O plano cita o cenário "perdão"; a semente não traz esse cenário (os cenários nomeados são "amor" e "pastor"). A
// palavra de controle aqui é "pastor" (Jo 10:11, `palavraForaDoDicionario`, fala de Jesus) e "amor" onde o teste
// precisa de fala parcial (Jo 21:15, `falaParcial`).

const PASTOR = CENARIOS.palavraForaDoDicionario; // Jo 10:11, "[teste] Eu sou o bom pastor; ..."
const FRASE_DO_PASTOR = "[teste] Eu sou o bom pastor";

async function entrar(page: Page): Promise<void> {
  const email = emailDeTeste("mapa-busca");
  await convidarParaTeste(email);
  await entrarPorLink(page, email);
}

const campo = (page: Page) => page.getByRole("searchbox", { name: BUSCA.campo });
const botao = (page: Page) => page.getByRole("button", { name: BUSCA.botaoBuscar, exact: true });
const doPastor = (page: Page) =>
  page.locator('[data-slot="versiculo-achado"]').filter({ hasText: FRASE_DO_PASTOR });

// "amor" está no dicionário: o resultado abre pelo grego (plano 03-39). Estes testes são do modo por Passagem.
async function agruparPorPassagem(page: Page): Promise<void> {
  const b = page.getByRole("button", { name: RESULTADO.alternarPorPassagem });
  await expect(b).toBeVisible();
  await b.click();
  await expect(b).toHaveAttribute("aria-pressed", "true");
}

async function abrirMapa(page: Page): Promise<void> {
  await page.goto("/mapa");
  await expect(page.getByRole("heading", { level: 1, name: BUSCA.titulo })).toBeVisible();
  await esperarHidratado(botao(page));
}

test.describe("mapa busca", () => {
  test("do campo ao versículo da semente, com o termo fora da URL, do título e do log", async ({
    page,
  }) => {
    await entrar(page);
    await abrirMapa(page);
    await expect(campo(page)).toBeFocused();
    await campo(page).fill(PASTOR.termo);
    await botao(page).click();

    // A contagem em `role=status` e o versículo da semente, inteiro, com o realce só em `<mark>`.
    await expect(
      page.getByRole("status").filter({ hasText: /versículos? em \d+ Passagens? para “pastor”/ }),
    ).toBeVisible();
    const achado = doPastor(page);
    await expect(achado).toBeVisible();
    await expect(achado.locator("p[lang='pt-BR']")).toContainText(
      "Eu sou o bom pastor; o bom pastor dá a vida pelas ovelhas.",
    );
    expect(await achado.locator("mark").count()).toBeGreaterThanOrEqual(1);
    for (const m of await achado.locator("mark").allTextContents()) {
      expect(m.toLowerCase()).toBe("pastor");
    }

    // A URL continua exatamente `/mapa`: sem termo, sem consulta.
    expect(new URL(page.url()).pathname).toBe("/mapa");
    expect(new URL(page.url()).search).toBe("");
    expect(page.url().toLowerCase()).not.toContain("pastor");
    expect((await page.title()).toLowerCase()).not.toContain("pastor");
    await expect(campo(page)).toHaveValue("pastor");
  });

  test("o termo-sentinela não vai à URL, ao título nem ao registro do servidor (T-03-55)", async ({
    page,
  }) => {
    // Só letras: a busca por palavra não parte o termo (um uuid viraria várias palavras).
    const letras = (n: number) =>
      randomUUID()
        .replaceAll(/[^a-f]/g, "")
        .padEnd(n, "x")
        .slice(0, n);
    const sentinela = `marcadormapa${letras(18)}`;
    const controle = `controlemapa${letras(18)}`;
    const urls: string[] = [];
    page.on("request", (r) => urls.push(r.url()));
    page.on("framenavigated", (f) => urls.push(f.url()));

    await entrar(page);
    // Controle do instrumento: uma URL com um termo APARECE no registro do servidor. É por isso que a busca é POST.
    await page.goto(`/mapa?controle=${controle}`);
    await expect.poll(() => procurarNoLog(controle)).toBe(true);

    await abrirMapa(page);
    await campo(page).fill(sentinela);
    await botao(page).click();
    await expect(
      page.getByRole("status").filter({ hasText: `Nenhum versículo para “${sentinela}”` }),
    ).toBeVisible();
    const titulo = await page.title();
    expect(new URL(page.url()).search).toBe("");

    expect(procurarNoLog(sentinela)).toBe(false);
    expect(procurarNoLog(encodeURIComponent(sentinela))).toBe(false);
    expect(urls.map((u) => decodeURIComponent(u)).some((u) => u.includes(sentinela))).toBe(false);
    expect(titulo.includes(sentinela)).toBe(false);
    expect(urls.length).toBeGreaterThan(3);
  });

  test("o botão só vale depois de hidratar: antes disso ele é aria-disabled e desabilitado", async ({
    page,
  }) => {
    await entrar(page);
    // Sem os pacotes de script da página, ela nunca hidrata: é o estado "antes de hidratar", observado de verdade.
    await page.route(/\/_next\/static\/.*\.js(\?.*)?$/, (r) => r.abort());
    await page.goto("/mapa");
    const b = botao(page);
    await expect(b).toBeVisible();
    await expect(b).toBeDisabled();
    await expect(b).toHaveAttribute("aria-disabled", "true");
    // O formulário é POST: mesmo um envio nativo não leva o termo à URL.
    await expect(page.locator("search form")).toHaveAttribute("method", "post");
  });

  test("termo vazio ou só espaço: o erro de campo, o foco no campo e nenhuma consulta", async ({
    page,
  }) => {
    await entrar(page);
    await abrirMapa(page);
    const pedidos: string[] = [];
    page.on("request", (r) => {
      if (r.method() === "POST" && r.headers()["next-action"] !== undefined) pedidos.push(r.url());
    });
    await botao(page).click();
    await expect(page.getByText(RESULTADO.termoVazio)).toBeVisible();
    await expect(campo(page)).toBeFocused();
    await expect(campo(page)).toHaveAttribute("aria-invalid", "true");

    await campo(page).fill("   ");
    await botao(page).click();
    await expect(page.getByText(RESULTADO.termoVazio)).toBeVisible();
    await expect(campo(page)).toBeFocused();
    expect(pedidos).toEqual([]);
    // Voltar a digitar apaga o erro.
    await campo(page).fill("pastor");
    await expect(page.getByText(RESULTADO.termoVazio)).toHaveCount(0);
  });

  test("sem resultado: o estado vazio com a dica, e 'Limpar busca' apaga o campo e devolve o foco", async ({
    page,
  }) => {
    await entrar(page);
    await abrirMapa(page);
    await campo(page).fill("zzxqwvbn");
    await botao(page).click();
    await expect(
      page.getByRole("status").filter({ hasText: "Nenhum versículo para “zzxqwvbn”" }),
    ).toBeVisible();
    await expect(page.getByText(RESULTADO.semResultado)).toBeVisible();
    await expect(page.getByText(RESULTADO.semResultadoDescricao)).toBeVisible();
    await expect(page.locator('[data-slot="versiculo-achado"]')).toHaveCount(0);
    await page.getByRole("button", { name: BUSCA.botaoLimpar }).last().click();
    await expect(campo(page)).toHaveValue("");
    await expect(page.getByText(RESULTADO.semResultado)).toHaveCount(0);
    await expect(campo(page)).toBeFocused();
  });

  test("offline: a mensagem de falta de conexão, sem apagar a página", async ({
    page,
    context,
  }) => {
    await entrar(page);
    await abrirMapa(page);
    await campo(page).fill("pastor");
    await context.setOffline(true);
    try {
      await botao(page).click();
      await expect(page.getByText(RESULTADO.offline)).toBeVisible();
      await expect(page.getByRole("heading", { level: 1, name: BUSCA.titulo })).toBeVisible();
      await expect(campo(page)).toHaveValue("pastor");
    } finally {
      await context.setOffline(false);
    }
  });

  test("axe zerado na tela ociosa e com o resultado", async ({ page }) => {
    await entrar(page);
    await abrirMapa(page);
    expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
    await campo(page).fill("pastor");
    await botao(page).click();
    await expect(doPastor(page)).toBeVisible();
    expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
  });

  test("a Passagem do versículo: o link leva a /passagem/{ref}#v-{n} e a Passagem abre no versículo", async ({
    page,
  }) => {
    await entrar(page);
    await abrirMapa(page);
    await campo(page).fill(PASTOR.termo);
    await botao(page).click();
    const achado = doPastor(page);
    await expect(achado).toBeVisible();
    // A referência do versículo é Rótulo, com "Versículo " só para o leitor de tela.
    await expect(achado).toContainText("Jo 10:11");
    const link = achado.getByRole("link", { name: /Versículo Jo 10\s*:\s*11/ });
    await expect(link).toHaveAttribute("href", /^\/passagem\/joao-10\.\d+(-\d+)?#v-11$/);
    // O título do grupo é um link para a Passagem do grupo (h2).
    const grupo = page.locator('[data-slot="resultado-passagem"]').filter({ has: achado });
    await expect(grupo.getByRole("heading", { level: 2 }).getByRole("link")).toHaveAttribute(
      "href",
      /^\/passagem\/joao-10\./,
    );
    await link.click();
    await expect(page).toHaveURL(/\/passagem\/joao-10\..*#v-11$/);
    await expect(page.locator("#v-11")).toBeVisible();
  });

  test("com 'Só falas de Jesus': o aviso junto da caixa e o aviso acima da lista, e os chips por forma", async ({
    page,
  }) => {
    await entrar(page);
    await abrirMapa(page);
    const caixa = page.getByRole("checkbox", { name: BUSCA.caixa });
    // Sem o filtro, só o aviso curto junto da caixa; o aviso longo não existe.
    await expect(page.getByText(BUSCA.avisoDaCaixa)).toBeVisible();
    await expect(page.getByText(RESULTADO.avisoDoFiltro)).toHaveCount(0);
    await campo(page).fill("amor");
    await botao(page).click();
    await agruparPorPassagem(page);
    const nao = page.locator('[data-slot="versiculo-achado"][data-fala="nao"]');
    await expect(nao.first()).toBeVisible();
    // Um versículo sem marcação de fala (Jo 11:3) não traz chip.
    const semFala = page.locator('[data-slot="versiculo-achado"]').filter({
      hasText: "[teste] Senhor, aquele de quem tens amor está doente.",
    });
    await expect(semFala).toBeVisible();
    await expect(semFala.locator('[data-slot="chip-de-fala"]')).toHaveCount(0);
    await expect(page.getByText(RESULTADO.avisoDoFiltro)).toHaveCount(0);

    // Marcar o filtro vale na hora e refaz a busca; Jo 11:3 (sem fala) sai.
    await caixa.click();
    await expect(caixa).toHaveAttribute("aria-checked", "true");
    await expect(semFala).toHaveCount(0);
    const aviso = page.getByText(RESULTADO.avisoDoFiltro);
    await expect(aviso).toBeVisible();
    const aviso1 = await page.getByText(BUSCA.avisoDaCaixa).boundingBox();
    const caixaBox = await caixa.boundingBox();
    const avisoLongo = await aviso.boundingBox();
    const primeiroGrupo = await page
      .locator('[data-slot="resultado-passagem"]')
      .first()
      .boundingBox();
    expect(aviso1 && caixaBox && avisoLongo && primeiroGrupo).toBeTruthy();
    // Junto da caixa: o aviso curto logo abaixo dela. Acima da lista: o longo antes do primeiro grupo.
    expect((aviso1?.y ?? 0) >= (caixaBox?.y ?? 0) + (caixaBox?.height ?? 0) - 1).toBe(true);
    expect((aviso1?.y ?? 0) - ((caixaBox?.y ?? 0) + (caixaBox?.height ?? 0))).toBeLessThan(40);
    expect((avisoLongo?.y ?? 0) + (avisoLongo?.height ?? 0) <= (primeiroGrupo?.y ?? 0)).toBe(true);
    expect((avisoLongo?.y ?? 0) > (aviso1?.y ?? 0)).toBe(true);

    // Chips: Jo 13:34 é fala de Jesus (contorno sólido); Jo 21:15 é fala parcial (tracejado). Os dois têm texto.
    const proximas = async () => {
      while (await page.getByRole("button", { name: BUSCA.botaoMostrarMais }).isVisible()) {
        const antes = await page.locator('[data-slot="resultado-passagem"]').count();
        await page.getByRole("button", { name: BUSCA.botaoMostrarMais }).click();
        await expect
          .poll(() => page.locator('[data-slot="resultado-passagem"]').count())
          .toBeGreaterThan(antes);
      }
    };
    await proximas();
    const jesus = page
      .locator('[data-slot="versiculo-achado"]')
      .filter({ hasText: "[teste] Um mandamento novo vos dou" })
      .locator('[data-slot="chip-de-fala"]');
    await expect(jesus).toHaveText(RESULTADO.chipFalaDeJesus);
    expect(await jesus.evaluate((e) => getComputedStyle(e).borderTopStyle)).toBe("solid");
    const parcial = page
      .locator('[data-slot="versiculo-achado"]')
      .filter({ hasText: "[teste] Simão, tens mais amor por mim" })
      .locator('[data-slot="chip-de-fala"]');
    await expect(parcial).toHaveText(RESULTADO.chipFalaParcial);
    expect(await parcial.evaluate((e) => getComputedStyle(e).borderTopStyle)).toBe("dashed");
    expect(new URL(page.url()).search).toBe("");

    // Desmarcar o filtro tira o aviso longo e traz Jo 11:3 de volta.
    await caixa.click();
    await expect(page.getByText(RESULTADO.avisoDoFiltro)).toHaveCount(0);
    await expect(semFala).toBeVisible();
  });

  test("a ordem canônica: os versículos da semente saem de Mateus a João, sem repetir nem pular", async ({
    page,
  }) => {
    await entrar(page);
    await abrirMapa(page);
    await campo(page).fill("amor");
    await botao(page).click();
    await agruparPorPassagem(page);
    await expect(page.locator('[data-slot="versiculo-achado"]').first()).toBeVisible();
    while (await page.getByRole("button", { name: BUSCA.botaoMostrarMais }).isVisible()) {
      const antes = await page.locator('[data-slot="resultado-passagem"]').count();
      await page.getByRole("button", { name: BUSCA.botaoMostrarMais }).click();
      await expect
        .poll(() => page.locator('[data-slot="resultado-passagem"]').count())
        .toBeGreaterThan(antes);
    }
    const rotulos = await page
      .locator('[data-slot="versiculo-achado"] a')
      .evaluateAll((els) => els.map((e) => (e.textContent ?? "").replace("Versículo ", "").trim()));
    const doCatalogo = ["Mt 17:21", "Jo 11:3", "Jo 13:34", "Jo 21:15", "Jo 21:16", "Jo 21:17"];
    const vistos = rotulos.filter((r) => doCatalogo.includes(r));
    expect(vistos).toEqual(doCatalogo);
    // Cada versículo aparece uma só vez (a paginação não repete nem pula).
    expect(new Set(rotulos).size).toBe(rotulos.length);
    // E no total: a contagem diz quantas Passagens, e a tela as mostra todas.
    const texto = await page
      .getByRole("status")
      .filter({ hasText: /para “amor”/ })
      .textContent();
    const m = /(\d+) versículos? em (\d+) Passagens?/.exec(texto ?? "");
    expect(m).not.toBeNull();
    expect(await page.locator('[data-slot="resultado-passagem"]').count()).toBe(Number(m?.[2]));
    expect(await page.locator('[data-slot="versiculo-achado"]').count()).toBe(Number(m?.[1]));
  });

  test("20 Passagens por vez, 'Mostrar mais resultados' acrescenta e diz quantas restam", async ({
    page,
  }) => {
    await entrar(page);
    await abrirMapa(page);
    await campo(page).fill("Jesus");
    await botao(page).click();
    const grupos = page.locator('[data-slot="resultado-passagem"]');
    await expect(grupos.first()).toBeVisible();
    await expect(grupos).toHaveCount(20);
    const mais = page.getByRole("button", { name: BUSCA.botaoMostrarMais });
    await expect(mais).toBeVisible();
    await expect(page.getByText(/^Restam \d+ Passagens\.$/)).toBeVisible();
    const primeiro = await grupos.first().getByRole("heading", { level: 2 }).textContent();
    await mais.click();
    await expect.poll(() => grupos.count()).toBeGreaterThan(20);
    // O que já estava na tela continua (a página só acrescenta).
    expect(await grupos.first().getByRole("heading", { level: 2 }).textContent()).toBe(primeiro);
  });

  test("sem fala de Jesus com a palavra: o estado do filtro e 'Mostrar todos os versículos' desfaz o filtro", async ({
    page,
  }) => {
    await entrar(page);
    await abrirMapa(page);
    const caixa = page.getByRole("checkbox", { name: BUSCA.caixa });
    // "crítico" só existe no texto de teste de Mt 17:21, que não é fala.
    await caixa.click();
    await campo(page).fill("crítico");
    await botao(page).click();
    await expect(page.getByText(RESULTADO.semFalas)).toBeVisible();
    await expect(page.getByText(RESULTADO.semFalasDescricao)).toBeVisible();
    await expect(page.locator('[data-slot="versiculo-achado"]')).toHaveCount(0);
    await page.getByRole("button", { name: RESULTADO.semFalasAcao }).click();
    await expect(caixa).toHaveAttribute("aria-checked", "false");
    await expect(page.getByText(RESULTADO.semFalas)).toHaveCount(0);
    await expect(
      page.locator('[data-slot="versiculo-achado"]').filter({ hasText: "[teste] Este versículo" }),
    ).toBeVisible();
  });

  test("erro do servidor: a mensagem de erro com 'Tentar de novo' que repete a mesma busca", async ({
    page,
  }) => {
    await entrar(page);
    await abrirMapa(page);
    let derrubar = true;
    await page.route("**/mapa", async (rota) => {
      const r = rota.request();
      if (derrubar && r.method() === "POST" && r.headers()["next-action"] !== undefined) {
        return rota.abort("failed");
      }
      return rota.continue();
    });
    await campo(page).fill("pastor");
    await botao(page).click();
    const erro = page.locator('[data-slot="alert"][data-tipo="erro"]');
    await expect(erro).toContainText("Não conseguimos buscar agora. Tente de novo.");
    await expect(erro).not.toContainText("Erro. Erro.");
    derrubar = false;
    await page.getByRole("button", { name: RESULTADO.erroAcao }).click();
    await expect(doPastor(page)).toBeVisible();
    await expect(erro).toHaveCount(0);
  });

  test("o texto do banco é só texto: nada de HTML do versículo vira elemento", async ({ page }) => {
    await entrar(page);
    await abrirMapa(page);
    await campo(page).fill(PASTOR.termo);
    await botao(page).click();
    const texto = doPastor(page).locator("p[lang='pt-BR']");
    await expect(texto).toBeVisible();
    expect(await texto.locator("*:not(mark):not(span)").count()).toBe(0);
  });

  test("trocar o filtro com a busca em voo não deixa 'Mostrar mais' misturar o resultado antigo ao novo", async ({
    page,
  }) => {
    await entrar(page);
    await abrirMapa(page);
    await campo(page).fill("Jesus");
    await botao(page).click();
    const mais = page.getByRole("button", { name: BUSCA.botaoMostrarMais });
    await expect(mais).toBeVisible();
    // A partir daqui cada pedido da Server Action demora, para a busca nova ficar em voo.
    await page.route("**/mapa", async (rota) => {
      const r = rota.request();
      if (r.method() === "POST" && r.headers()["next-action"] !== undefined) {
        await new Promise((pronto) => setTimeout(pronto, 1500));
      }
      return rota.continue();
    });
    await page.getByRole("checkbox", { name: BUSCA.caixa }).click();
    await expect(mais).toBeDisabled();
    // Quando a busca com o filtro responde, todo versículo da tela é fala (nada do resultado sem filtro sobrou).
    await expect(page.getByText(RESULTADO.avisoDoFiltro)).toBeVisible();
    await expect(page.locator('[data-slot="versiculo-achado"]').first()).toBeVisible();
    await expect(page.locator('[data-slot="versiculo-achado"][data-fala="nao"]')).toHaveCount(0);
    await page.unroute("**/mapa");
  });
});
