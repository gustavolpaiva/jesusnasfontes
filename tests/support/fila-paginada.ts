import { expect, type Locator, type Page } from "@playwright/test";

/**
 * Segue "Mostrar mais" da fila (paginada por cursor) até a linha da PRÓPRIA execução aparecer. Outros testes, em paralelo no mesmo
 * banco, empurram a linha para fora da primeira página; a fila não tem busca. "Mostrar mais" é um Link do Next (navegação suave): o
 * `waitForLoadState` não a espera, então a espera é pela URL mudar (e a lista nova renderizar) antes de olhar de novo. Sem espera,
 * a navegação ainda em voo interrompe o próximo `page.goto`.
 */
export async function seguirAteAchar(page: Page, linha: Locator, maximo = 30): Promise<void> {
  for (let i = 0; i < maximo; i++) {
    if ((await linha.count()) > 0) return;
    const mais = page.getByRole("link", { name: "Mostrar mais" });
    if ((await mais.count()) === 0) return;
    const antes = page.url();
    await mais.first().click();
    await page.waitForURL((u) => u.href !== antes);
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
