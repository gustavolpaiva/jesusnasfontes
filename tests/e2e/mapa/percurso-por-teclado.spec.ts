import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { expect, test } from "@playwright/test";
import { BUSCA, DESENHO, FILA } from "../../../src/modules/mapa/textos";
import {
  botaoDesenho,
  botaoLista,
  entrar,
  esperarODesenho,
  NO_COM_45,
  PASSAGEM_COM_9,
  quadro,
} from "../../support/desenho-e2e";
import { semearLigacaoDaFila } from "../../support/fila-semente-e2e";
import { esperarHidratado } from "../../support/hidratacao";
import { entrarComoAdmin } from "../../support/login-admin-e2e";
import {
  andarAte,
  exigirFocoVisivel,
  exigirOrdemVisual,
  type Foco,
  foco,
} from "../../support/teclado-e2e";

// Percurso por TECLADO, só com Tab, Shift+Tab, Enter, Espaço, setas e Esc, do campo de busca até a fila do Admin (plano 03-52; K-01 a K-08 de
// `.planning/phases/03-mapa/visual/03-52-criterios.md`; UI-SPEC "Teclado e leitor de tela" e UI-04). Em cada parada confere o contorno do
// foco (2 px) e a ordem visual. O desenho é complementar: o canvas nunca recebe o foco. Um controle positivo injeta `tabindex` no quadro
// e a mesma asserção tem de reprovar.
// Um arquivo por vez: `pnpm test:e2e tests/e2e/mapa/percurso-por-teclado.spec.ts --workers=1 --project=computador`.
//
// Desvio declarado: a Passagem que a busca abre (a primeira do resultado de "amor") pode não ter ligações, então o trecho do desenho e da
// lista dos nós segue numa Passagem semeada com os seis tipos (Mt 14:13-21); o trecho busca, resultado e Passagem é inteiro por teclado.

test.describe.configure({ mode: "default", timeout: 240_000 });

const PASTA = process.env.VISUAL_DIR;
const PRIMEIRO_TAB = "Pular para o conteúdo";
const relatorio: Record<string, unknown>[] = [];
const anotar = (passo: string, dados: Record<string, unknown> = {}) =>
  relatorio.push({ passo, ...dados });

// biome-ignore lint/correctness/noEmptyPattern: o Playwright exige o padrão de desestruturação no primeiro argumento
test.afterAll(({}, info) => {
  if (!PASTA) return;
  mkdirSync(PASTA, { recursive: true });
  writeFileSync(
    path.join(PASTA, `03-52-teclado-${info.project.name}.json`),
    `${JSON.stringify(relatorio, null, 2)}\n`,
  );
});

test.describe("mapa percurso por teclado", () => {
  // NÃO EXERCIDO no projeto `celular` (WebKit com toque): ali Tab não move o foco (o `activeElement` fica no `body` em todas as paradas,
  // medido no 03-52); o percurso por teclado é do computador. Teclado físico em aparelho de toque não é o caminho desta fase.
  // biome-ignore lint/correctness/noEmptyPattern: o Playwright exige o padrão de desestruturação no primeiro argumento
  test.beforeEach(({}, info) => {
    test.skip(
      info.project.name === "celular",
      "NÃO EXERCIDO: Tab não move o foco no WebKit com toque",
    );
  });

  test("mapa percurso por teclado: o primeiro Tab de toda tela da fase é Pular para o conteúdo", async ({
    page,
  }, info) => {
    await entrar(page, `mapa-teclado-pular-${info.project.name}`);
    for (const url of [`/passagem/${PASSAGEM_COM_9}`, NO_COM_45, "/creditos"]) {
      await page.goto(url);
      await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
      await page.keyboard.press("Tab");
      const f = await foco(page);
      expect(f.nome, `K-01 em ${url}`).toBe(PRIMEIRO_TAB);
      exigirFocoVisivel(f);
      anotar("K-01 primeiro Tab", { url: url.replace(/\/[^/]*$/, "/…"), nome: f.nome });
    }
  });

  test("mapa percurso por teclado: busca, resultado, Passagem, Ver desenho, lista dos nós e nó", async ({
    page,
  }, info) => {
    await entrar(page, `mapa-teclado-estudante-${info.project.name}`);

    // Busca: o foco já está no campo; Tab vai à caixa e ao botão, na ordem visual (K-02).
    await page.goto("/mapa");
    const botaoBuscar = page.getByRole("button", { name: BUSCA.botaoBuscar, exact: true });
    await esperarHidratado(botaoBuscar);
    // O botão nasce desabilitado e só se habilita no efeito pós-hidratação (`pronto`): o React já ligado ao elemento não basta. Sob
    // carga o Tab chegava antes e pulava o botão desabilitado (medido: rodada completa de 14/12, foco em "Como ler os rótulos").
    await expect(botaoBuscar).toBeEnabled();
    const noCampo = await foco(page);
    expect(noCampo.nome).toBe(BUSCA.campo);
    exigirFocoVisivel(noCampo);
    await page.keyboard.press("Tab");
    const naCaixa = await foco(page);
    expect(naCaixa.nome).toContain(BUSCA.caixa);
    exigirFocoVisivel(naCaixa);
    await page.keyboard.press("Tab");
    const noBotao = await foco(page);
    expect(noBotao.nome).toBe(BUSCA.botaoBuscar);
    exigirFocoVisivel(noBotao);
    exigirOrdemVisual([noCampo, naCaixa, noBotao]);
    anotar("K-02 busca: campo, caixa, Buscar", {
      ordem: [noCampo.nome, naCaixa.nome, noBotao.nome],
    });

    // Espaço marca a caixa e Shift+Tab volta ao campo; Enter no campo envia.
    await page.keyboard.press("Shift+Tab");
    await page.keyboard.press("Space");
    await expect(page.getByRole("checkbox", { name: BUSCA.caixa })).toBeChecked();
    await page.keyboard.press("Space");
    await expect(page.getByRole("checkbox", { name: BUSCA.caixa })).not.toBeChecked();
    await page.keyboard.press("Shift+Tab");
    expect((await foco(page)).nome).toBe(BUSCA.campo);
    await page.keyboard.type("amor");
    await page.keyboard.press("Enter");
    await expect(page.locator('[data-slot="versiculo-achado"]').first()).toBeVisible();

    // Resultado: Tab até o primeiro link para uma Passagem; cada parada tem foco visível e a ordem é a visual.
    const passos = await andarAte(page, (f) => f.tag === "a" && f.href.startsWith("/passagem/"), {
      max: 80,
    });
    for (const f of passos) exigirFocoVisivel(f);
    exigirOrdemVisual(passos);
    anotar("K-02 resultado até o link da Passagem", { paradas: passos.length });
    await page.keyboard.press("Enter");
    await page.waitForURL(/\/passagem\//);
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();

    // Desenho: numa Passagem semeada com os seis tipos de ligação.
    await page.goto(`/passagem/${PASSAGEM_COM_9}`);
    await expect(botaoLista(page)).toBeVisible();
    await esperarHidratado(botaoDesenho(page));
    const ate = await andarAte(page, (f) => f.nome === DESENHO.verDesenho, { max: 80 });
    for (const f of ate) exigirFocoVisivel(f);
    // Enter abre o desenho e o foco FICA no botão (K-04).
    await page.keyboard.press("Enter");
    await esperarODesenho(page);
    const depoisDoEnter = await foco(page);
    expect(depoisDoEnter.nome).toBe(DESENHO.verDesenho);
    // Espaço também: volta à lista com Shift+Tab e Espaço, e abre de novo com Tab e Espaço.
    await page.keyboard.press("Shift+Tab");
    expect((await foco(page)).nome).toBe(DESENHO.verEmLista);
    await page.keyboard.press("Space");
    await expect(botaoLista(page)).toHaveAttribute("aria-pressed", "true");
    expect((await foco(page)).nome).toBe(DESENHO.verEmLista);
    await page.keyboard.press("Tab");
    await page.keyboard.press("Space");
    await esperarODesenho(page);
    expect((await foco(page)).nome).toBe(DESENHO.verDesenho);
    anotar("K-04 Ver desenho abre por Enter e por Espaço e o foco fica no botão");

    // Com o desenho aberto, Tab nunca entra no canvas (K-04) e chega à lista dos nós (K-05).
    const caminho = await andarAte(page, (f) => f.naListaDosNos && f.href.startsWith("/mapa/no/"), {
      max: 80,
    });
    expect(
      caminho.filter((f) => f.noDesenho).map((f) => f.nome),
      "o canvas recebeu o foco",
    ).toEqual([]);
    for (const f of caminho) exigirFocoVisivel(f);
    expect(
      caminho.map((f) => f.nome),
      "os três controles do desenho ficam entre o botão e a lista",
    ).toEqual(expect.arrayContaining([DESENHO.ampliar, DESENHO.reduzir, DESENHO.centralizar]));
    anotar("K-05 até a lista dos nós, sem foco no canvas", {
      paradas: caminho.length,
      controles: [DESENHO.ampliar, DESENHO.reduzir, DESENHO.centralizar],
    });

    // Enter no link do nó abre a tela do nó.
    await page.keyboard.press("Enter");
    await page.waitForURL(/\/mapa\/no\//);
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    anotar("lista dos nós, Enter, nó", { url: page.url().replace(/^https?:\/\/[^/]+/, "") });
  });

  test("mapa percurso por teclado: fila do Admin, Accordion, correção, radio-group e diálogo de remoção", async ({
    page,
  }, info) => {
    const id = await semearLigacaoDaFila(info.project.name, "teclado");
    await entrarComoAdmin(page, `mapa-teclado-admin-${info.project.name}`);

    // Da Administração até a fila, só por Tab e Enter.
    await page.goto("/admin");
    await expect(page.getByRole("heading", { level: 1, name: "Administração" })).toBeVisible();
    await andarAte(page, (f) => f.tag === "a" && f.href === "/admin/mapa/revisao", { max: 60 });
    await page.keyboard.press("Enter");
    await page.waitForURL(/\/admin\/mapa\/revisao/);
    await expect(page.getByRole("heading", { level: 1, name: FILA.titulo })).toBeVisible();

    // O primeiro Tab da fila.
    await page.goto("/admin/mapa/revisao?estado=todas&ate=200");
    await expect(page.getByRole("heading", { level: 1, name: FILA.titulo })).toBeVisible();
    await page.keyboard.press("Tab");
    expect((await foco(page)).nome).toBe(PRIMEIRO_TAB);

    // Gatilho do Accordion: Enter abre, setas movem entre gatilhos (K-06).
    const item = page.locator(`[data-ligacao="${id}"]`);
    await expect(item).toHaveCount(1);
    const aoGatilho = await andarAte(page, (f) => f.slot === "fila-gatilho", { max: 80 });
    const primeiro = aoGatilho[aoGatilho.length - 1] as Foco;
    exigirFocoVisivel(primeiro);
    await page.keyboard.press("Enter");
    // O aria-expanded muda depois do estado do React: leitura única logo após o Enter perde a corrida sob carga.
    await expect.poll(async () => (await foco(page)).expandido).toBe("true");
    await page.keyboard.press("ArrowDown");
    const segundo = await foco(page);
    expect(segundo.slot).toBe("fila-gatilho");
    expect(segundo.y, "ArrowDown vai ao gatilho de baixo").toBeGreaterThan(primeiro.y);
    await page.keyboard.press("ArrowUp");
    expect((await foco(page)).y).toBe(primeiro.y);
    await page.keyboard.press("Enter");
    await expect.poll(async () => (await foco(page)).expandido).toBe("false");

    // Vai ao gatilho do item semeado (sempre o mesmo, independentemente da ordem da fila) e abre.
    const gatilhoDoItem = item.locator('[data-slot="fila-gatilho"]');
    await gatilhoDoItem.focus();
    await page.keyboard.press("Enter");
    await expect(item.locator('[data-slot="fila-conteudo"]')).toBeVisible();
    await page.waitForTimeout(500);

    // Os botões do item saem na ordem Confirmar, Corrigir, Remover.
    const botoes = await andarAte(page, (f) => f.nome === FILA.acoes.remover, { max: 12 });
    const nomes = botoes
      .map((f) => f.nome)
      .filter((n) => (Object.values(FILA.acoes) as string[]).includes(n));
    expect(nomes.slice(0, 3)).toEqual([
      FILA.acoes.confirmar,
      FILA.acoes.corrigir,
      FILA.acoes.remover,
    ]);
    for (const f of botoes) exigirFocoVisivel(f);
    anotar("K-06 gatilho, setas e ordem dos botões", { ordem: nomes.slice(0, 3) });

    // Correção: o radio-group anda por setas (K-08).
    await page.keyboard.press("Shift+Tab");
    expect((await foco(page)).nome).toBe(FILA.acoes.corrigir);
    await page.keyboard.press("Enter");
    const noRadio = await andarAte(page, (f) => f.papel === "radio", { max: 12 });
    const radio1 = noRadio[noRadio.length - 1] as Foco;
    // Como uma pessoa: a tecla fica apertada alguns milissegundos (o Radix só marca a opção se a seta ainda estiver apertada quando o
    // foco chega, e `press` solta a tecla na hora).
    await page.keyboard.down("ArrowDown");
    await page.waitForTimeout(120);
    await page.keyboard.up("ArrowDown");
    // O Radix move o foco num `setTimeout`: espera a seta fazer efeito em vez de ler cedo demais.
    await expect
      .poll(async () => (await foco(page)).nome, {
        message: "a seta moveu o foco para outra opção",
      })
      .not.toBe(radio1.nome);
    const radio2 = await foco(page);
    expect(radio2.papel).toBe("radio");
    await expect
      .poll(async () => (await foco(page)).marcado, { message: "a seta também marca a opção" })
      .toBe("true");
    anotar("K-08 radio-group por setas", { de: radio1.nome, para: radio2.nome });
    await andarAte(page, (f) => f.nome === FILA.acoes.cancelarCorrecao, { max: 40 });
    await page.keyboard.press("Enter");
    await expect(page.getByRole("button", { name: FILA.acoes.salvarCorrecao })).toHaveCount(0);

    // Diálogo de remoção: foco em Cancelar, Tab preso, Esc devolve o foco (K-07).
    await item.getByRole("button", { name: FILA.acoes.remover, exact: true }).focus();
    await page.keyboard.press("Enter");
    await expect(page.getByRole("alertdialog")).toBeVisible();
    const noDialogo = await foco(page);
    expect(noDialogo.nome).toBe(FILA.dialogoDeRemocao.cancelar);
    expect(noDialogo.noDialogo).toBe(true);
    for (let i = 0; i < 6; i += 1) {
      await page.keyboard.press("Tab");
      const f = await foco(page);
      expect(f.noDialogo, `Tab saiu do diálogo em "${f.nome}"`).toBe(true);
      exigirFocoVisivel(f);
    }
    await page.keyboard.press("Escape");
    await expect(page.getByRole("alertdialog")).toHaveCount(0);
    const devolvido = await foco(page);
    expect(devolvido.nome).toBe(FILA.acoes.remover);
    expect(devolvido.noDialogo).toBe(false);
    anotar("K-07 diálogo: foco em Cancelar, Tab preso, Esc devolve o foco ao Remover");
  });

  // Controle positivo: com `tabindex` no quadro do desenho, o foco ENTRA no canvas e a conferência do teste anterior (nenhuma parada
  // `noDesenho`) reprovaria. Aqui se prova que o instrumento enxerga o defeito: a mesma caminhada, com o defeito injetado, tem uma
  // parada no quadro. (Sem o defeito, o teste do percurso prova que não há nenhuma.)
  test("mapa percurso por teclado: controle positivo, o canvas com tabindex recebe o foco e a conferência enxerga", async ({
    page,
  }, info) => {
    await entrar(page, `mapa-teclado-controle-${info.project.name}`);
    await page.goto(`/passagem/${PASSAGEM_COM_9}`);
    await esperarHidratado(botaoDesenho(page));
    await botaoDesenho(page).focus();
    await page.keyboard.press("Enter");
    await esperarODesenho(page);
    const semDefeito = await andarAte(
      page,
      (f) => f.naListaDosNos && f.href.startsWith("/mapa/no/"),
      { max: 80 },
    );
    expect(semDefeito.filter((f) => f.noDesenho)).toEqual([]);
    await botaoDesenho(page).focus();
    await quadro(page)
      .first()
      .evaluate((el) => el.setAttribute("tabindex", "0"));
    const comDefeito = await andarAte(
      page,
      (f) => f.naListaDosNos && f.href.startsWith("/mapa/no/"),
      { max: 80 },
    );
    expect(
      comDefeito.filter((f) => f.noDesenho).length,
      "o foco entrou no quadro com tabindex e a conferência o enxergou",
    ).toBeGreaterThan(0);
  });
});
