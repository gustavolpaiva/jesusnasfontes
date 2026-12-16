import { randomBytes } from "node:crypto";
import { expect as esperar, type Page, test } from "@playwright/test";
import { NAVEGACAO } from "../../../src/modules/mapa/textos";
import { ADMIN_ENTRADA } from "../../../src/modules/propostas-de-fonte/textos";
import { limparCadastroAberto, semearFilaDeCadastros } from "../../support/cadastro-aberto-e2e";
import { esperarHidratado } from "../../support/hidratacao";
import { entrarComoAdmin } from "../../support/login-admin-e2e";
import { convidarParaTeste, emailDeTeste, idDoUsuario } from "../../support/login-e2e";
import {
  limparRetornosPorPrefixo,
  type RetornosSemeados,
  semearRetornos,
} from "../../support/retornos-e2e";

// As entradas do Admin para as três telas novas da Fase 6 (plano 06-41; RET-04, ABRE-02, ABRE-05; AD6-06): as linhas "Retornos",
// "Cadastros" e "Cadastro aberto" da entrada da Administração, com a pendência de cada uma, e os mesmos três destinos no fim do
// bloco "Administração" do Menu. Como na entrada das Propostas (plano 05-28), o banco é compartilhado e as contagens são GLOBAIS
// (outro spec semeia, decide e limpa), então só se afirma o que vale sob concorrência: o texto EXATO para o número lido e uma COTA
// INFERIOR que cobre o que esta execução semeou (1 retorno pendente e 2 cadastros aguardando). Os Retornos e os cadastros são
// SINTÉTICOS, semeados pelas sementes reais no banco descartável da execução; a chave do cadastro nunca é ligada em teste (regra
// 17), então a linha dela diz "Desligado". As linhas antigas seguem nas mesmas posições e com os mesmos destinos: o acréscimo do
// 06-41 não remove linha nenhuma.
test.describe.configure({ mode: "default", timeout: 120_000 });
const expect = esperar.configure({ timeout: 30000 });

const RETORNOS = "/admin/retornos";
const CADASTROS = "/admin/cadastros";
const CHAVE = "/admin/cadastro-aberto";
// Rótulos e metas fixados pelo UI-SPEC 06 (AD6-21) e pelo plano 06-41; não há constantes de entrada nos módulos, como nas entradas
// do Estudante (plano 06-24).
const LINHA_RETORNOS = "Retornos";
const LINHA_CADASTROS = "Cadastros";
const LINHA_CHAVE = "Cadastro aberto";
const NENHUM_RETORNO_PENDENTE = "Nenhum retorno pendente";
const NENHUM_CADASTRO_AGUARDANDO = "Nenhum cadastro aguardando";
const DESLIGADO = "Desligado";

const LINHAS_ANTIGAS = [
  "Convites",
  "Fontes",
  "Fichas a verificar",
  "Graus propostos",
  ADMIN_ENTRADA.destino,
  NAVEGACAO.destinoDeAdmin,
];
// A entrada tem o Assistente (linha da página, sem rota no Menu) e as três novas no fim.
const ORDEM_DA_ENTRADA = [
  ...LINHAS_ANTIGAS,
  "Assistente",
  LINHA_RETORNOS,
  LINHA_CADASTROS,
  LINHA_CHAVE,
];
const ORDEM_DO_MENU = [...LINHAS_ANTIGAS, LINHA_RETORNOS, LINHA_CADASTROS, LINHA_CHAVE];

const DESTINOS_NOVOS: readonly [string, string][] = [
  [LINHA_RETORNOS, RETORNOS],
  [LINHA_CADASTROS, CADASTROS],
  [LINHA_CHAVE, CHAVE],
];

const textoDeRetornos = (n: number) => (n === 1 ? "1 retorno pendente" : `${n} retornos pendentes`);
const textoDeCadastros = (n: number) =>
  n === 1 ? "1 cadastro aguardando" : `${n} cadastros aguardando`;

let prefixo = "";
let semeados: RetornosSemeados | null = null;
const BASE = `e2e0641-${randomBytes(4).toString("hex")}`;

// biome-ignore lint/correctness/noEmptyPattern: o Playwright exige o padrão de desestruturação no primeiro argumento
test.beforeAll(async ({}, info) => {
  prefixo = `Entrada 0641 ${info.project.name} ${randomBytes(4).toString("hex")}`;
  const email = emailDeTeste("dono-da-entrada-0641");
  await convidarParaTeste(email);
  const estudanteId = await idDoUsuario(email);
  semeados = await semearRetornos(prefixo, estudanteId, {
    pendentes: 1,
    acatados: 0,
    recusados: 0,
  });
  await semearFilaDeCadastros(`${BASE}-fila`, 2);
});

test.afterAll(async () => {
  if (semeados) await limparRetornosPorPrefixo(prefixo, semeados);
  await limparCadastroAberto(BASE);
});

const linhaDaEntrada = (page: Page, rotulo: string) =>
  page.locator('[data-slot="areas-de-administracao"] li').filter({ hasText: rotulo });

/** A contagem da linha: o texto de "nenhum" vale 0; o resto tem de ser o texto EXATO da forma com o número lido, e positivo. */
async function lerContagem(
  page: Page,
  rotulo: string,
  zero: string,
  textoDe: (n: number) => string,
): Promise<number> {
  const texto = ((await linhaDaEntrada(page, rotulo).locator("span").textContent()) ?? "").trim();
  if (texto === zero) return 0;
  const m = /^(\d+) /.exec(texto);
  if (!m) throw new Error(`a linha "${rotulo}" não trouxe a contagem`);
  const n = Number(m[1]);
  expect(n).toBeGreaterThan(0);
  expect(texto).toBe(textoDe(n));
  return n;
}

test("a entrada ganha as três linhas com a pendência certa e mantém as antigas na mesma ordem", async ({
  page,
}) => {
  await entrarComoAdmin(page, "admin-entradas-0641");
  const semProblema: string[] = [];
  page.on("pageerror", (e) => semProblema.push(e.message));

  await page.goto("/admin");
  await expect(page.getByRole("heading", { level: 1, name: "Administração" })).toBeVisible();

  // A ordem inteira da lista: as sete linhas antigas nas mesmas posições (nenhum cartão existente muda) e as três novas no fim.
  await expect(page.locator('[data-slot="areas-de-administracao"]').getByRole("link")).toHaveText(
    ORDEM_DA_ENTRADA,
  );

  // Retornos: uma linha; contagem GLOBAL, texto exato para o n lido e COTA INFERIOR da pendente desta execução (singular só com 1).
  await expect(linhaDaEntrada(page, LINHA_RETORNOS)).toHaveCount(1);
  expect(
    await lerContagem(page, LINHA_RETORNOS, NENHUM_RETORNO_PENDENTE, textoDeRetornos),
  ).toBeGreaterThanOrEqual(1);

  // Cadastros: o mesmo, cobrindo as duas contas aguardando desta execução.
  await expect(linhaDaEntrada(page, LINHA_CADASTROS)).toHaveCount(1);
  expect(
    await lerContagem(page, LINHA_CADASTROS, NENHUM_CADASTRO_AGUARDANDO, textoDeCadastros),
  ).toBeGreaterThanOrEqual(2);

  // Cadastro aberto: o estado da chave em palavras — "Desligado", porque a chave nunca é ligada em teste (regra 17).
  await expect(linhaDaEntrada(page, LINHA_CHAVE)).toHaveCount(1);
  await expect(linhaDaEntrada(page, LINHA_CHAVE).locator("span")).toHaveText(DESLIGADO);

  expect(semProblema).toEqual([]);
});

test("cada cartão novo abre a sua tela", async ({ page }) => {
  await entrarComoAdmin(page, "admin-entradas-0641-telas");
  for (const [rotulo, destino] of DESTINOS_NOVOS) {
    await page.goto("/admin");
    await linhaDaEntrada(page, rotulo).getByRole("link", { name: rotulo, exact: true }).click();
    await expect(page).toHaveURL(destino);
    await expect(page.getByRole("heading", { level: 1, name: rotulo })).toBeVisible();
  }
});

test("o Menu traz os três destinos no fim do bloco Administração, de 44 px, e levam à tela", async ({
  page,
}) => {
  await entrarComoAdmin(page, "admin-entradas-0641-menu");
  await page.goto("/admin");
  const botao = page.getByRole("button", { name: "Abrir menu" });
  await esperarHidratado(botao);
  await botao.click();
  const bloco = page
    .getByRole("dialog", { name: "Menu" })
    .locator('[data-slot="menu-administracao"]');

  // A ordem do bloco: os seis destinos de antes e os três novos no fim.
  await expect(bloco.getByRole("link")).toHaveText(ORDEM_DO_MENU);

  for (const [rotulo, destino] of DESTINOS_NOVOS) {
    const item = bloco.getByRole("link", { name: rotulo, exact: true });
    await expect(item).toHaveCount(1);
    await expect(item).toHaveAttribute("href", destino);
    expect((await item.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(44);
  }

  // Um deles leva à fila pelo Menu (o mecanismo é o mesmo dos destinos que já existiam).
  await bloco.getByRole("link", { name: LINHA_RETORNOS, exact: true }).click();
  await expect(page).toHaveURL(RETORNOS);
  await expect(page.getByRole("heading", { level: 1, name: LINHA_RETORNOS })).toBeVisible();
});

// Plano 06-46.1, D1 (P2): a folha do Menu rola, mas a leitura visual do 06-46 viu a lista terminar em "Retornos" (390x844) ou cortar
// "Cadastro aberto" (1280x900) sem nenhuma pista de que há mais. Critério escrito antes: (a) cada link do bloco "Administração"
// fica ao alcance depois de rolar a folha (no viewport e acima de "Sair", que é fixo no rodapé); (b) quando a folha tem mais
// conteúdo abaixo do que cabe, há uma PISTA visível desse excedente no limite inferior da lista (e ela some no fim da rolagem).
const LARGURAS_DO_MENU: readonly [number, number][] = [
  [390, 844],
  [1280, 900],
];

for (const [largura, altura] of LARGURAS_DO_MENU) {
  test(`o Menu a ${largura}x${altura}: todo destino do bloco Administração é alcançável e a rolagem tem pista`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: largura, height: altura });
    await entrarComoAdmin(page, `admin-entradas-0641-rolagem-${largura}`);
    await page.goto("/admin");
    const botao = page.getByRole("button", { name: "Abrir menu" });
    await esperarHidratado(botao);
    await botao.click();
    const folha = page.getByRole("dialog", { name: "Menu" });
    const bloco = folha.locator('[data-slot="menu-administracao"]');
    const sair = folha.getByRole("button", { name: "Sair", exact: true });
    await expect(sair).toBeVisible();
    const pista = folha.locator('[data-slot="menu-pista-de-rolagem"]');

    const rola = await folha.evaluate((el) => el.scrollHeight > el.clientHeight + 1);
    // Sem o excedente a folha não precisa de pista; o teste só vale como prova se a folha de fato rola nesta altura.
    expect(rola).toBe(true);
    // No topo, com mais conteúdo abaixo, a pista aparece; o tamanho dela é medido (não só presente no DOM).
    await expect(pista).toBeVisible();
    // Demanda 6452edb6: a 390 o gradiente sozinho passava por tom de fundo (leitura visual do 06-46.1). A pista agora tem altura de
    // pelo menos 40 px, uma seta legível (pelo menos 16 px) e sombra no topo do rodapé "Sair"; tudo some no fim da rolagem.
    expect((await pista.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(40);
    const seta = folha.locator('[data-slot="menu-pista-seta"]');
    await expect(seta).toBeVisible();
    expect((await seta.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(16);
    const rodape = folha.locator('[data-slot="menu-rodape"]');
    const sombra = () => rodape.evaluate((el) => getComputedStyle(el).boxShadow);
    expect(await sombra()).not.toBe("none");

    for (const rotulo of ORDEM_DO_MENU) {
      const item = bloco.getByRole("link", { name: rotulo, exact: true });
      // Rola a própria folha até o link ficar no meio (o rodapé fixo não entra na conta do Playwright).
      await item.evaluate((el) => el.scrollIntoView({ block: "center" }));
      await expect(item).toBeInViewport({ ratio: 1 });
      const caixa = await item.boundingBox();
      const caixaDoSair = await sair.boundingBox();
      // O link não fica escondido atrás do "Sair" fixo.
      expect((caixa?.y ?? 0) + (caixa?.height ?? 0)).toBeLessThanOrEqual(caixaDoSair?.y ?? 0);
    }

    // No fim da rolagem não sobra excedente: a pista some.
    await folha.evaluate((el) => {
      el.scrollTop = el.scrollHeight;
    });
    await expect(pista).toBeHidden();
    await expect(seta).toBeHidden();
    await expect.poll(sombra).toBe("none");
  });
}
