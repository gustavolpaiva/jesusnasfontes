import { expect, type Locator, type Page } from "@playwright/test";

/**
 * Segue "Mostrar mais" da fila (paginada por cursor) até a linha da PRÓPRIA execução aparecer. Outros testes, em paralelo no mesmo
 * banco, empurram a linha para fora da primeira página; a fila não tem busca. "Mostrar mais" é um Link do Next (navegação suave): o
 * `waitForLoadState` não a espera, então a espera é pela URL mudar (e a lista nova renderizar) antes de olhar de novo. Sem espera,
 * a navegação ainda em voo interrompe o próximo `page.goto`.
 *
 * A URL nova não basta (16/12/2026): ela pode mudar antes de a lista nova ser desenhada, e o laço olhava a página VELHA, clicava o
 * link seguinte e pulava uma página sem ver (o convite do próprio Admin "sumiu" numa rodada completa). Por isso espera também o link
 * clicado sair da tela: a página nova traz outro cursor, ou nenhum na última.
 *
 * O clique vai ao PRÓPRIO link (`dispatchEvent`), não a uma coordenada da tela (18/12/2026): no WebKit, com a página ainda se
 * assentando, o toque caiu noutro link e o Admin foi parar em /trilhas; "qualquer URL nova" aceitava isso, o laço não achava mais
 * "Mostrar mais" e o teste esperava 120 s por um botão que não viria. Agora a URL tem de ser a do link clicado.
 */
//
// Ausência só conta depois de ESPERAR (18/12/2026, rodada 5 no Mac Studio): a linha existia no banco, pendente, na página 2 (21
// pendentes, 20 por página), e o laço saiu na página 1 sem segui-la; ao fim, a mesma página 1 mostrava "Mostrar mais". Uma olhada
// instantânea num instante em que nem a linha nem o link estavam desenhados (a fila tem `loading.tsx`) valia como "última página".
// Agora o laço espera um dos dois até 10 s; e, se percorrer tudo sem achar, recomeça uma vez da primeira página.
export async function seguirAteAchar(page: Page, linha: Locator, maximo = 30): Promise<void> {
  const inicio = page.url();
  for (let passada = 0; passada < 2; passada++) {
    if (passada > 0) await page.goto(inicio);
    if (await percorrer(page, linha, maximo)) return;
  }
}

async function percorrer(page: Page, linha: Locator, maximo: number): Promise<boolean> {
  const mais = page.getByRole("link", { name: "Mostrar mais" });
  for (let i = 0; i < maximo; i++) {
    await linha
      .or(mais)
      .first()
      .waitFor({ timeout: 10_000 })
      .catch(() => undefined);
    if ((await linha.count()) > 0) return true;
    if ((await mais.count()) === 0) return false;
    const href = await mais.first().getAttribute("href");
    if (!href)
      throw new Error('"Mostrar mais" sem href: a fila não deu o endereço da próxima página.');
    await mais.first().dispatchEvent("click");
    await page.waitForURL((u) => `${u.pathname}${u.search}` === href);
    await expect(page.locator(`a[href="${href}"]`)).toHaveCount(0);
    await page.waitForLoadState("domcontentloaded");
  }
  return (await linha.count()) > 0;
}

/**
 * Depois de decidir, a tela chama `router.refresh()` (RSC em voo). A decisão sumir da lista de Pendentes é o sinal observável de que o
 * refresh pousou; só então é seguro navegar com `page.goto` sem ser interrompido por ele.
 */
export async function esperarRefreshDaDecisao(linhaDaDecidida: Locator): Promise<void> {
  await expect(linhaDaDecidida).toHaveCount(0, { timeout: 30000 });
}
