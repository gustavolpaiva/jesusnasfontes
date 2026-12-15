import { expect as esperar, test } from "@playwright/test";
import { comCadastroAberto, travarChaveNoArquivo } from "../../support/cadastro-aberto-e2e";
import { entrarComoAdmin } from "../../support/login-admin-e2e";

// Plano 06-46.1, D4 (P3): no histórico da chave do cadastro aberto, "Ligado" e "Desligado" saem com um cadeado cada (aberto = ligado, fechado =
// desligado), mas a 16 px o desenho de um e do outro era tão parecido que a leitura visual do 06-46 os viu iguais. Critério escrito antes:
// (a) o ícone de "Ligado" é o cadeado aberto e o de "Desligado" é o fechado (nomes do conjunto lucide já usado, sem ícone novo); (b) os dois
// medem entre 18 e 22 px (o intervalo do UI-SPEC, linha 32), que é o que deixa a diferença legível. A chave só é ligada pelo apoio do
// banco descartável e volta a desligada antes da leitura: o histórico ganha "Ligado" e "Desligado" e a chave termina fechada.
test.describe.configure({ mode: "default", timeout: 120_000 });
// O teste lê "Cadastro aberto: não" na tela da chave ANTES de ligar: outro worker com a chave ligada o reprovava (medido). A trava a mantém desligada.
travarChaveNoArquivo(test);
const expect = esperar.configure({ timeout: 30000 });

test("o histórico da chave distingue Ligado de Desligado pelo cadeado, em tamanho legível", async ({
  page,
}) => {
  await comCadastroAberto(async () => {
    // A chave fica ligada só aqui dentro; o apoio a desliga (e grava a mudança) ao sair.
  });
  await entrarComoAdmin(page, "admin-historico-chave");
  await page.goto("/admin/cadastro-aberto");
  await expect(page.getByText("Cadastro aberto: não")).toBeVisible();

  const linhas = page.locator('[data-slot="mudanca-da-chave"]');
  // `hasText` com texto ignora maiúsculas: "Desligado" contém "ligado". Por isso a forma ancorada no começo da linha.
  const desligado = linhas.filter({ hasText: /^\s*Desligado/ }).first();
  const ligado = linhas.filter({ hasText: /^\s*Ligado/ }).first();
  await expect(desligado).toBeVisible();
  await expect(ligado).toBeVisible();

  const iconeDe = (linha: typeof ligado) => linha.locator("svg").first();
  await expect(iconeDe(ligado)).toHaveClass(/lucide-lock-open/);
  await expect(iconeDe(desligado)).toHaveClass(/lucide-lock(?!-)/);
  for (const linha of [ligado, desligado]) {
    const caixa = await iconeDe(linha).boundingBox();
    expect(caixa?.width ?? 0).toBeGreaterThanOrEqual(18);
    expect(caixa?.width ?? 99).toBeLessThanOrEqual(22);
  }

  // Demanda 6452edb6 (as duas BAIXA da revisão de telas-cadastro): (1) cada mudança diz QUEM a fez, no rótulo anônimo que o banco já
  // devolve ("Admin" ou "conta apagada"), nunca o nome; (2) a referência da ordem, que pode ser uma palavra longa sem espaço, quebra
  // dentro da coluna em vez de estourar a largura (o overflow-wrap precisa ser `anywhere`, não o padrão `normal`).
  for (const linha of [ligado, desligado]) {
    await expect(linha.getByText(/^Por: (Admin|conta apagada)$/)).toBeVisible();
  }
  const referencia = ligado.getByText(/^Referência: /);
  await expect(referencia).toBeVisible();
  expect(await referencia.evaluate((el) => getComputedStyle(el).overflowWrap)).toBe("anywhere");
});
