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
 */
export async function seguirAteAchar(page: Page, linha: Locator, maximo = 30): Promise<void> {
  for (let i = 0; i < maximo; i++) {
    if ((await linha.count()) > 0) return;
    const mais = page.getByRole("link", { name: "Mostrar mais" });
    if ((await mais.count()) === 0) return;
    const href = await mais.first().getAttribute("href");
    const antes = page.url();
    await mais.first().click();
    await page.waitForURL((u) => u.href !== antes);
    if (href) await expect(page.locator(`a[href="${href}"]`)).toHaveCount(0);
    await page.waitForLoadState("domcontentloaded");
  }
}

/**
 * Depois de decidir, a tela chama `router.refresh()` (RSC em voo). A decisão sumir da lista de Pendentes é o sinal observável de que o
 * refresh pousou; só então é seguro navegar com `page.goto` sem ser interrompido por ele.
 */
export async function esperarRefreshDaDecisao(linhaDaDecidida: Locator): Promise<void> {
  await expect(linhaDaDecidida).toHaveCount(0, { timeout: 30000 });
}
