import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, test } from "@playwright/test";
import { BUSCA, RESULTADO } from "../../../src/modules/mapa/textos";
import { esperarHidratado } from "../../support/hidratacao";
import { convidarParaTeste, emailDeTeste, entrarPorLink } from "../../support/login-e2e";
import { CENARIOS } from "../../support/mapa-semente";

// O agrupamento pelo grego da busca do Mapa (MAPA-03, D-11, D-12, T-03-56; UI-SPEC tela 3, modo "pelo grego"). Roda sobre
// a semente única do Mapa (plano 03-35): "amor" tem dois lemas (agape e phileo), Jo 21:15-17 cai nos dois, Jo 13:34 só
// em agape, Jo 11:3 só em phileo e Mt 17:21 não consta do grego crítico. Com a semente no banco, a busca de "amor" acha
// TAMBÉM versículos reais da Bíblia Livre (que caem em "Outros versículos"): cada asserção é sobre os versículos do
// catálogo da semente, nunca sobre a contagem total. As páginas de 20 Passagens são carregadas até o fim antes de
// afirmar sobre versículos tardios (Jo 21), o que também exercita a soma do agrupamento entre páginas.

const AMOR = CENARIOS.amorSeparaDoisLemas;
const FRASES = {
  jo2115: "Simão, tens mais amor por mim",
  jo2116: "Simão, tens amor por mim? Sim, Senhor",
  jo2117: "Simão, tens amor por mim? Senhor, tu sabes tudo",
  jo1334: "Um mandamento novo vos dou",
  jo113: "aquele de quem tens amor está doente",
  mt1721: CENARIOS.versiculoAusenteDoGregoCritico.referencia,
} as const;
// Qualquer caractere do bloco grego (U+0370 a U+03FF) ou do grego estendido (U+1F00 a U+1FFF).
const GREGO = /[Ͱ-Ͽἀ-῿]/;

/** Espera as transições de cor (150 ms) terminarem: o axe mede o contraste no meio da transição e acusa um falso defeito. */
async function assentar(page: Page): Promise<void> {
  await page.evaluate(() => Promise.all(document.getAnimations().map((a) => a.finished)));
}

/** Todo o texto da página (inclusive o só para leitor de tela), sem o conteúdo de script e de estilo. */
async function textoDaPagina(page: Page): Promise<string> {
  return page.evaluate(() => {
    const copia = document.body.cloneNode(true) as HTMLElement;
    for (const e of copia.querySelectorAll("script,style,noscript,template")) e.remove();
    return copia.textContent ?? "";
  });
}

async function entrar(page: Page): Promise<void> {
  const email = emailDeTeste("mapa-grego");
  await convidarParaTeste(email);
  await entrarPorLink(page, email);
}

const campo = (page: Page) => page.getByRole("searchbox", { name: BUSCA.campo });
const botao = (page: Page) => page.getByRole("button", { name: BUSCA.botaoBuscar, exact: true });
const peloGrego = (page: Page) =>
  page.getByRole("button", { name: RESULTADO.alternarPeloGrego, exact: true });
const porPassagem = (page: Page) =>
  page.getByRole("button", { name: RESULTADO.alternarPorPassagem, exact: true });
const versiculos = (page: Page) => page.locator('[data-slot="versiculo-achado"]');

async function buscar(page: Page, termo: string): Promise<void> {
  await entrar(page);
  await page.goto("/mapa");
  await expect(page.getByRole("heading", { level: 1, name: BUSCA.titulo })).toBeVisible();
  await esperarHidratado(botao(page));
  await campo(page).fill(termo);
  await botao(page).click();
  await expect(page.getByRole("status").filter({ hasText: `para “${termo}”` })).toBeVisible();
}

/** Carrega todas as páginas de 20 Passagens ("Mostrar mais resultados") até o botão sumir. */
async function carregarTudo(page: Page): Promise<void> {
  const mais = page.getByRole("button", { name: BUSCA.botaoMostrarMais });
  while (await mais.isVisible()) {
    const antes = await versiculos(page).count();
    await mais.click();
    await expect.poll(() => versiculos(page).count()).toBeGreaterThan(antes);
  }
}

const grupoDe = (page: Page, transliteracao: string) =>
  page
    .locator('[data-slot="grupo-de-lema"]')
    .filter({ has: page.locator('h2 [lang="grc-Latn"]', { hasText: transliteracao }) });
const versiculoEm = (grupo: ReturnType<typeof grupoDe>, frase: string) =>
  grupo.locator('[data-slot="versiculo-achado"]').filter({ hasText: frase });

test.describe("mapa busca grego", () => {
  test("'amor' abre pelo grego: aviso de IA, salto, um grupo por lema, chip tracejado e Jo 21:15-17 nos dois", async ({
    page,
  }) => {
    await buscar(page, AMOR.termo);
    await expect(peloGrego(page)).toHaveAttribute("aria-pressed", "true");
    await expect(porPassagem(page)).toHaveAttribute("aria-pressed", "false");
    await carregarTudo(page);

    // O aviso de associação inferida por IA abre o resultado (a palavra "Aviso." é da moldura).
    const aviso = RESULTADO.avisoDoGrego(AMOR.termo).replace(/^Aviso\.\s*/, "");
    const caixaDoAviso = page.getByText(aviso);
    await expect(caixaDoAviso).toBeVisible();
    await expect(caixaDoAviso).toContainText("proposta por IA e não foi revisada por pessoa");

    // Um grupo por lema, rótulo transliterado com `lang` e `translate`, glosa e contagem em meta.
    const grupos = page.locator('[data-slot="grupo-de-lema"]');
    await expect(grupos).toHaveCount(2);
    const agape = grupoDe(page, AMOR.lemas.agape.transliteracao);
    const phileo = grupoDe(page, AMOR.lemas.phileo.transliteracao);
    for (const g of [agape, phileo]) {
      const titulo = g.getByRole("heading", { level: 2 });
      await expect(titulo.locator('[lang="grc-Latn"]')).toHaveAttribute("translate", "no");
      await expect(g.getByText(/^.* · \d+ versículos?$/)).toBeVisible();
      // O chip de origem tracejado e o estado.
      const chip = g.locator('[data-slot="parte-origem"]');
      await expect(chip).toHaveText("Inferida por IA · associação de palavra");
      expect(await chip.evaluate((e) => getComputedStyle(e).borderTopStyle)).toBe("dashed");
      await expect(g.getByText("Não revisada por pessoa")).toBeVisible();
    }
    await expect(agape.getByText(AMOR.lemas.agape.glosa, { exact: false }).first()).toBeVisible();
    await expect(phileo.getByText(AMOR.lemas.phileo.glosa, { exact: false }).first()).toBeVisible();

    // O salto "Ir para o grupo": um link por grupo e um para "Outros versículos", cada um com destino que existe.
    const salto = page.getByRole("navigation", { name: RESULTADO.irParaOGrupo });
    await expect(salto.getByRole("link")).toHaveCount(3);
    for (const href of await salto
      .getByRole("link")
      .evaluateAll((as) => as.map((a) => a.getAttribute("href") ?? ""))) {
      expect(href).toMatch(/^#grupo-/);
      await expect(page.locator(href)).toHaveCount(1);
    }

    // Jo 21:15, 21:16 e 21:17 estão nos DOIS grupos, cada um com a nota do outro lema.
    for (const frase of [FRASES.jo2115, FRASES.jo2116, FRASES.jo2117]) {
      const emAgape = versiculoEm(agape, frase);
      const emPhileo = versiculoEm(phileo, frase);
      await expect(emAgape).toHaveCount(1);
      await expect(emPhileo).toHaveCount(1);
      await expect(emAgape).toContainText(RESULTADO.emDoisGrupos(AMOR.lemas.phileo.transliteracao));
      await expect(emPhileo).toContainText(RESULTADO.emDoisGrupos(AMOR.lemas.agape.transliteracao));
    }
    // Jo 13:34 só em agape; Jo 11:3 só em phileo; nenhum dos dois traz a nota.
    await expect(versiculoEm(agape, FRASES.jo1334)).toHaveCount(1);
    await expect(versiculoEm(phileo, FRASES.jo1334)).toHaveCount(0);
    await expect(versiculoEm(phileo, FRASES.jo113)).toHaveCount(1);
    await expect(versiculoEm(agape, FRASES.jo113)).toHaveCount(0);
    await expect(versiculoEm(agape, FRASES.jo1334)).not.toContainText("Aparece também");

    // O link "Passagem: {título}" leva à Passagem do versículo.
    const link = versiculoEm(agape, FRASES.jo2115).getByRole("link", { name: /^Passagem: / });
    await expect(link).toHaveAttribute("href", /^\/passagem\/joao-21\./);
    // A linha toda continua um link para o versículo dentro da Passagem.
    await expect(
      versiculoEm(agape, FRASES.jo2115).getByRole("link", { name: /Versículo/ }),
    ).toHaveAttribute("href", /^\/passagem\/joao-21\..*#v-15$/);

    // A URL segue sem termo.
    expect(new URL(page.url()).search).toBe("");
  });

  test("alternar para 'por Passagem' não faz novo POST, anuncia o modo em aria-live e volta", async ({
    page,
  }) => {
    const pedidos: string[] = [];
    page.on("request", (r) => {
      if (r.method() === "POST" && r.headers()["next-action"] !== undefined) pedidos.push(r.url());
    });
    await buscar(page, AMOR.termo);
    await expect(peloGrego(page)).toHaveAttribute("aria-pressed", "true");
    await expect(page.locator('[data-slot="grupo-de-lema"]').first()).toBeVisible();
    const antes = pedidos.length;
    expect(antes).toBeGreaterThanOrEqual(1);

    await porPassagem(page).click();
    await expect(porPassagem(page)).toHaveAttribute("aria-pressed", "true");
    await expect(peloGrego(page)).toHaveAttribute("aria-pressed", "false");
    await expect(page.locator('[data-slot="resultado-passagem"]').first()).toBeVisible();
    await expect(page.locator('[data-slot="grupo-de-lema"]')).toHaveCount(0);
    // O anúncio vem numa região `aria-live`, e só depois da troca.
    const anuncio = page.locator("p.sr-only[aria-live='polite']");
    await expect(anuncio).toHaveText(RESULTADO.agrupadoPorPassagem);

    await peloGrego(page).click();
    await expect(page.locator('[data-slot="grupo-de-lema"]').first()).toBeVisible();
    await expect(anuncio).toHaveText(RESULTADO.agrupadoPeloGrego);
    // Nenhuma das duas trocas pediu nada ao servidor: a resposta já trazia as duas formas.
    expect(pedidos.length).toBe(antes);
  });

  test("palavra fora do dicionário: lista única, a linha 'Sem distinção grega' e nenhuma alternância", async ({
    page,
  }) => {
    await buscar(page, CENARIOS.palavraForaDoDicionario.termo);
    await expect(page.getByText(RESULTADO.semDistincao)).toBeVisible();
    await expect(page.locator('[data-slot="resultado-passagem"]').first()).toBeVisible();
    await expect(page.locator('[data-slot="grupo-de-lema"]')).toHaveCount(0);
    await expect(peloGrego(page)).toHaveCount(0);
    await expect(porPassagem(page)).toHaveCount(0);
    await expect(page.getByText(/A busca separou as palavras gregas/)).toHaveCount(0);
  });

  test("a palavra COM distinção não mostra a linha 'Sem distinção grega'", async ({ page }) => {
    await buscar(page, AMOR.termo);
    await expect(peloGrego(page)).toBeVisible();
    await expect(page.getByText(RESULTADO.semDistincao)).toHaveCount(0);
  });

  test("'Outros versículos': o ausente do grego crítico fica ali com a nota, nunca em grupo grego", async ({
    page,
  }) => {
    await buscar(page, AMOR.termo);
    await carregarTudo(page);
    const outros = page.locator('[data-slot="grupo-outros-versiculos"]');
    await expect(
      outros.getByRole("heading", { level: 2, name: RESULTADO.outrosVersiculos }),
    ).toBeVisible();
    // Mt 17:21 é o versículo da semente ausente do grego crítico; a nota vem uma vez nele.
    const mt1721 = outros
      .locator('[data-slot="versiculo-achado"]')
      .filter({ has: page.getByRole("link", { name: /Versículo Mt\s*17\s*:\s*21/ }) });
    await expect(mt1721).toHaveCount(1);
    await expect(mt1721).toContainText(RESULTADO.semGregoCritico);
    // E nenhum grupo de lema o traz.
    await expect(
      page
        .locator('[data-slot="grupo-de-lema"] [data-slot="versiculo-achado"]')
        .filter({ has: page.getByRole("link", { name: /Versículo Mt\s*17\s*:\s*21/ }) }),
    ).toHaveCount(0);
    // Um versículo que casa a palavra mas não tem lema candidato também fica em "Outros", sem a nota do grego crítico.
    const semNota = outros
      .locator('[data-slot="versiculo-achado"]')
      .filter({ hasNotText: RESULTADO.semGregoCritico });
    expect(await semNota.count()).toBeGreaterThanOrEqual(1);
  });

  test("a página não tem nenhum caractere grego (D-11, T-03-56), nos dois modos, com controle do instrumento", async ({
    page,
  }) => {
    // Controle positivo: o instrumento enxerga grego quando há.
    expect(GREGO.test(`${String.fromCodePoint(0x3b1)}`)).toBe(true);
    expect(GREGO.test("ἀγάπη")).toBe(true);
    expect(GREGO.test("agape phileo")).toBe(false);

    await buscar(page, AMOR.termo);
    await carregarTudo(page);
    const textoGrego = await textoDaPagina(page);
    expect(textoGrego).toContain(AMOR.lemas.agape.transliteracao);
    expect(GREGO.test(textoGrego)).toBe(false);
    // Também nos atributos legíveis (nome acessível, título, texto alternativo).
    const atributos = await page.evaluate(() =>
      [...document.querySelectorAll("[aria-label],[title],[alt]")]
        .map(
          (e) =>
            `${e.getAttribute("aria-label")} ${e.getAttribute("title")} ${e.getAttribute("alt")}`,
        )
        .join(" "),
    );
    expect(GREGO.test(atributos)).toBe(false);

    await porPassagem(page).click();
    await expect(page.locator('[data-slot="resultado-passagem"]').first()).toBeVisible();
    expect(GREGO.test(await textoDaPagina(page))).toBe(false);
  });

  test("alvos de 44 px (botões de alternância, salto e link da Passagem) e axe zerado", async ({
    page,
  }) => {
    await buscar(page, AMOR.termo);
    await expect(page.locator('[data-slot="grupo-de-lema"]').first()).toBeVisible();
    const alturas = async (alvo: ReturnType<typeof page.locator>) =>
      alvo.evaluateAll((els) => els.map((e) => e.getBoundingClientRect().height));
    for (const h of await alturas(page.locator('[data-slot="alternar-agrupamento"] button'))) {
      expect(h).toBeGreaterThanOrEqual(44);
    }
    for (const h of await alturas(page.locator('[data-slot="ir-para-o-grupo"] a'))) {
      expect(h).toBeGreaterThanOrEqual(44);
    }
    for (const h of await alturas(
      page.locator('[data-slot="notas-do-grego"] a').filter({ hasText: /^Passagem: / }),
    )) {
      expect(h).toBeGreaterThanOrEqual(44);
    }
    // Todo link e botão tem nome acessível (axe), no modo pelo grego e no modo por Passagem.
    await assentar(page);
    expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
    await porPassagem(page).click();
    await expect(page.locator('[data-slot="resultado-passagem"]').first()).toBeVisible();
    await assentar(page);
    expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
  });
});
