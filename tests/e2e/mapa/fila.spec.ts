import { expect as esperar, type Locator, type Page, test } from "@playwright/test";
import { paraEndereco } from "../../../src/modules/mapa/endereco-da-passagem";
import { FILA, NAVEGACAO } from "../../../src/modules/mapa/textos";
import { esperarHidratado } from "../../support/hidratacao";
import { entrarComoAdmin } from "../../support/login-admin-e2e";
import {
  contar,
  convidarParaTeste,
  emailDeTeste,
  entrarPorLink,
  escrever,
  semearAdminParaTeste,
} from "../../support/login-e2e";
import { CENARIOS, ELEMENTOS } from "../../support/mapa-semente";

// A fila de revisão do Mapa, só leitura (MAPA-09, D-05, D-06; UI-SPEC tela 7; plano 03-46), de ponta a ponta sobre a semente única do
// Mapa (plano 03-35, `semearMapaDeTeste` em `scripts/dev/e2e.ts`). O Admin é SINTÉTICO, com segundo fator; nenhuma ação de revisão
// existe neste plano (os três verbos chegam no 47), então nada aqui muda o estado de uma Ligação.
//
// Os dois projetos do Playwright rodam este arquivo ao mesmo tempo no mesmo banco, e outros arquivos do Mapa também escrevem Ligações
// inferidas: por isso nenhum teste afirma um TOTAL absoluto, só o que a própria página afirma de si (o indicador, os filtros e a lista
// vêm de um único instantâneo) e os itens da semente, achados pelo conteúdo.
test.skip(
  !!process.env.E2E_CONTEUDO_DIR?.includes("conteudo-minimo"),
  "usa o texto real dos evangelhos: rode sem E2E_CONTEUDO_DIR",
);

test.describe.configure({ mode: "default", timeout: 120_000 });
const expect = esperar.configure({ timeout: 30000 });

let projeto = "";
// biome-ignore lint/correctness/noEmptyPattern: o Playwright exige o padrão de desestruturação no primeiro argumento
test.beforeAll(async ({}, info) => {
  projeto = info.project.name;
  await preparar();
});

const FILA_URL = "/admin/mapa/revisao";
const NOME_DO_XSS = '<img src=x onerror="window.__xss=1">';

// Idempotente e seguro entre os dois projetos do Playwright: cada inserção espera a do outro no mesmo conflito, e todas voltam prontas.
async function preparar(): Promise<void> {
  await escrever(
    `insert into acervo.mapa_tema (id, nome_pt, descricao_pt, grupo, ordem)
       values ('e2e-fila-tema-xss', $1, 'Tema de teste com marcação.', 'teste', 95201)
     on conflict (id) do nothing`,
    [NOME_DO_XSS],
  );
  await escrever(
    `insert into acervo.mapa_ligacao
       (tipo, a_inicio, a_fim, b_tipo, b_id, origem, conjunto_ou_metodo, versao_do_dado, estado_revisao, exibir, chave_natural)
       values ('tema', 40027001, 40027004, 'tema', 'e2e-fila-tema-xss', 'inferida', 'tema-dois-modelos', 'teste', 'nao_revisada', false, 'e2e-fila-xss')
     on conflict (chave_natural) do nothing`,
  );
  await escrever(
    `insert into acervo.mapa_ligacao
       (tipo, a_inicio, a_fim, b_tipo, b_id, origem, conjunto_ou_metodo, versao_do_dado, estado_revisao, exibir, chave_natural)
       select 'tema', 40026000 + g, 40026000 + g, 'tema', '${ELEMENTOS.temas.fila.id}', 'inferida', 'tema-dois-modelos', 'teste', 'nao_revisada', true, 'e2e-fila-mais-' || g
         from generate_series(1, 50) g
     on conflict (chave_natural) do nothing`,
  );
}

const semRolagemHorizontal = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);

const itens = (page: Page) => page.locator('[data-slot="accordion-item"][data-ligacao]');
const doEstado = (page: Page, nome: string) =>
  page
    .getByRole("navigation", { name: FILA.filtros.estadoDaRevisao })
    .getByRole("link", { name: new RegExp(`^${nome}`) });

const numeroDoRotulo = async (l: Locator): Promise<number> => {
  const m = /\((\d+)\)/.exec((await l.textContent()) ?? "");
  if (!m) throw new Error("rótulo sem contagem");
  return Number(m[1]);
};

async function abrir(page: Page, consulta = ""): Promise<void> {
  await page.goto(`${FILA_URL}${consulta}`);
  await expect(page.getByRole("heading", { level: 1, name: FILA.titulo })).toBeVisible();
}

/** Abre o acordeão do item com um clique (depois de o React ligar o gatilho) e devolve o conteúdo aberto. */
async function abrirItem(item: Locator): Promise<Locator> {
  const gatilho = item.locator('[data-slot="fila-gatilho"]');
  await esperarHidratado(gatilho);
  await gatilho.click();
  await expect(gatilho).toHaveAttribute("aria-expanded", "true");
  const conteudo = item.locator('[data-slot="fila-conteudo"]');
  await expect(conteudo).toBeVisible();
  return conteudo;
}

const itemComTexto = (page: Page, texto: string) => itens(page).filter({ hasText: texto }).first();

test.describe("mapa fila: leitura", () => {
  test("mapa fila: título, lede, indicador, precisão e filtros", async ({ page }) => {
    await entrarComoAdmin(page, `mapa-fila-${projeto}`);
    await abrir(page);
    await expect(page.getByText(FILA.lede, { exact: true })).toBeVisible();
    // O lede afirma que a fila não é portão e que só os Temas esperam o limiar (recomendação do checker).
    await expect(page.getByText("Não é preciso zerar a fila.")).toBeVisible();
    await expect(page.getByText(/só os Temas esperam passar do limiar/)).toBeVisible();

    const indicador = page.locator('[data-slot="indicador-das-ligacoes"]');
    await expect(indicador).toHaveText(
      /^\d+ ligações? inferidas? · \d+ revisadas? · \d+ só na fila$/,
    );
    // A precisão vem do arquivo da medição (plano 23): sem ele, "não foi medida"; com ele, o número do arquivo. Nunca à mão.
    await expect(page.locator('[data-slot="precisao-dos-temas"]')).toHaveText(
      /^Temas para os Estudantes: (visíveis\. Precisão estimada em \d+%, em amostra de \d+ ligações, estimativa por IA e não por pessoa\.|ocultos\. (Precisão estimada em \d+%, abaixo de 85%\.|A precisão ainda não foi medida\.))$/,
    );

    // Dois filtros em `nav`, cada um com o seu nome; o padrão é "Pendentes" e "Todos", marcados com `aria-current`.
    const estado = page.getByRole("navigation", { name: FILA.filtros.estadoDaRevisao });
    const tipo = page.getByRole("navigation", { name: FILA.filtros.tipoDeLigacao });
    await expect(estado.getByRole("link")).toHaveCount(5);
    await expect(tipo.getByRole("link")).toHaveCount(3);
    await expect(estado.getByRole("link", { name: /^Pendentes/ })).toHaveAttribute(
      "aria-current",
      "true",
    );
    await expect(tipo.getByRole("link", { name: "Todos" })).toHaveAttribute("aria-current", "true");
    // A seleção tem forma além de cor: o ícone de marca vive dentro do item selecionado.
    await expect(estado.getByRole("link", { name: /^Pendentes/ }).locator("svg")).toHaveCount(1);
    await expect(estado.getByRole("link", { name: /^Confirmadas/ }).locator("svg")).toHaveCount(0);
    // Alvo de 44 px.
    for (const l of await estado.getByRole("link").all())
      expect((await l.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(44);

    // A página é coerente consigo mesma: os cinco totais batem entre si e com o indicador.
    const [p, c, r, x, t] = await Promise.all(
      ["Pendentes", "Confirmadas", "Corrigidas", "Removidas", "Todas"].map((n) =>
        numeroDoRotulo(doEstado(page, n)),
      ),
    );
    expect((p as number) + (c as number) + (r as number) + (x as number)).toBe(t);
    const inferidas = Number(/^(\d+)/.exec((await indicador.textContent()) ?? "")?.[1]);
    expect(inferidas).toBe(t);
    // 20 por vez: a lista mostra no máximo 20, e a semente deixa mais de 20 pendentes.
    expect(p as number).toBeGreaterThan(20);
    await expect(itens(page)).toHaveCount(20);
    expect(await semRolagemHorizontal(page)).toBe(true);
  });

  test("mapa fila: 'Mostrar mais ligações' soma 20 e a lista mantém a ordem", async ({ page }) => {
    await entrarComoAdmin(page, `mapa-fila-mais-${projeto}`);
    await abrir(page);
    const primeiros = await itens(page).evaluateAll((els) =>
      els.map((e) => e.getAttribute("data-ligacao")),
    );
    expect(primeiros).toHaveLength(20);
    const mais = page.locator('[data-slot="mais-ligacoes"]');
    await expect(mais).toHaveText(FILA.acoes.mostrarMais);
    await mais.click();
    await expect(page).toHaveURL(/ate=40/);
    await expect(itens(page)).toHaveCount(40);
    const todos = await itens(page).evaluateAll((els) =>
      els.map((e) => e.getAttribute("data-ligacao")),
    );
    expect(new Set(todos).size).toBe(40);
    // A fila é global ao banco e os specs de ação (outros workers) confirmam, corrigem e removem Ligações enquanto este roda
    // (03-68, medido: uma das 20 primeiras saiu da pendência entre as duas leituras). A ordem é o que o teste afirma: as
    // Ligações das 20 primeiras que seguem pendentes aparecem nas 40 na MESMA ordem; o que saiu ou entrou no meio não conta.
    const aindaPendentes = primeiros.filter((id) => todos.includes(id));
    expect(aindaPendentes.length).toBeGreaterThanOrEqual(10);
    expect(todos.filter((id) => primeiros.includes(id))).toEqual(aindaPendentes);
  });

  test("mapa fila: 'só na fila' vem primeiro e depois a ordem canônica da Passagem de origem", async ({
    page,
  }) => {
    await entrarComoAdmin(page, `mapa-fila-ordem-${projeto}`);
    await abrir(page, "?estado=todas&ate=200");
    const visibilidades = await itens(page).evaluateAll((els) =>
      els.map((e) => e.getAttribute("data-visibilidade")),
    );
    expect(visibilidades).toContain("so-na-fila");
    expect(visibilidades).toContain("aparece");
    const ultimaSoNaFila = visibilidades.lastIndexOf("so-na-fila");
    expect(ultimaSoNaFila).toBeLessThan(visibilidades.indexOf("aparece"));
    // O Tema escondido da semente e o do teste de marcação estão no primeiro bloco.
    const escondido = itemComTexto(page, CENARIOS.temaEscondido.nome);
    await expect(escondido).toHaveAttribute("data-visibilidade", "so-na-fila");
    await expect(escondido).toHaveAttribute("data-estado", "nao_revisada");
  });

  test("mapa fila: item de Tema aberto mostra origem, ligação proposta, de onde veio e visibilidade", async ({
    page,
  }) => {
    await entrarComoAdmin(page, `mapa-fila-tema-${projeto}`);
    await abrir(page, "?estado=todas&ate=200");
    const item = itemComTexto(page, CENARIOS.temaEscondido.nome);
    // O gatilho, ainda fechado: descrição, tipo, visibilidade em texto e forma, e o chip de estado.
    const gatilho = item.locator('[data-slot="fila-gatilho"]');
    await expect(gatilho).toContainText(`Lucas 5:1-11 → Tema: ${CENARIOS.temaEscondido.nome}`);
    await expect(gatilho).toContainText("Tipo: Tema");
    const visib = gatilho.locator('[data-slot="visibilidade-da-ligacao"]');
    await expect(visib).toHaveText(FILA.visibilidade.soNaFila);
    await expect(visib).toHaveClass(/border-dashed/);
    await expect(gatilho.locator('[data-slot="chip-estado"]')).toHaveText(FILA.estados.pendente);
    expect((await gatilho.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(56);

    const conteudo = await abrirItem(item);
    const { inicio, fim } = CENARIOS.temaEscondido.passagem;
    await expect(
      conteudo.getByRole("heading", { level: 4, name: FILA.conteudo.passagemDeOrigem }),
    ).toBeVisible();
    await expect(conteudo).toContainText("Lucas 5:1-11");
    const abrirPassagem = conteudo.getByRole("link", { name: /Abrir a Passagem/ });
    await expect(abrirPassagem).toHaveAttribute("href", `/passagem/${paraEndereco(inicio, fim)}`);
    expect((await abrirPassagem.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(44);
    // Os três primeiros versículos em pt-BR, com reticências porque há mais.
    const texto = conteudo.locator('[data-slot="texto-da-fila"]').first();
    await expect(texto).toHaveAttribute("lang", "pt-BR");
    expect((await texto.textContent())?.length ?? 0).toBeGreaterThan(40);
    await expect(texto).toContainText("…");
    await expect(
      conteudo.getByText(FILA.conteudo.temaProposto(CENARIOS.temaEscondido.nome)),
    ).toBeVisible();
    // De onde veio: o par de origem (inferida, tracejada) com o estado em texto, e o método em meta.
    await expect(conteudo.locator('[data-slot="parte-origem"]')).toHaveText(
      "Inferida por IA · dois modelos concordaram",
    );
    await expect(conteudo.locator('[data-slot="parte-estado"]')).toHaveText(
      "Não revisada por pessoa",
    );
    await expect(
      conteudo.getByText(/^Método: dois modelos concordaram · versão do dado /),
    ).toBeVisible();
    // Os três verbos (plano 47): confirmar e corrigir secundários, remover destrutivo; a prova de cada ato é do plano 48.
    await expect(conteudo.getByRole("button")).toHaveCount(3);
    await expect(conteudo.getByRole("button", { name: FILA.acoes.confirmar })).toBeVisible();
    await expect(conteudo.getByRole("button", { name: FILA.acoes.corrigir })).toBeVisible();
    await expect(conteudo.getByRole("button", { name: FILA.acoes.remover })).toBeVisible();
    expect(await semRolagemHorizontal(page)).toBe(true);
  });

  test("mapa fila: item de Paralela mostra a Passagem proposta, o título da seção e o texto do alvo", async ({
    page,
  }) => {
    await entrarComoAdmin(page, `mapa-fila-paralela-${projeto}`);
    await abrir(page, "?estado=todas&tipo=paralelas&ate=200");
    await expect(
      page
        .getByRole("navigation", { name: FILA.filtros.tipoDeLigacao })
        .getByRole("link", { name: "Paralelas" }),
    ).toHaveAttribute("aria-current", "true");
    await expect(itens(page).first()).toBeVisible();
    for (const t of await itens(page).evaluateAll((els) =>
      els.map((e) => e.getAttribute("data-tipo")),
    ))
      expect(t).toBe("paralela");
    const item = itemComTexto(page, "Marcos 4:35-41 → Passagem paralela:");
    const conteudo = await abrirItem(item);
    await expect(
      conteudo.getByText(
        /^Passagem paralela proposta: Mateus 8:23-27; Lucas 8:22-25 · A tempestade acalmada \(teste\)$/,
      ),
    ).toBeVisible();
    // Texto da Passagem de origem e do alvo: dois blocos de leitura.
    await expect(conteudo.locator('[data-slot="texto-da-fila"]')).toHaveCount(2);
    await expect(conteudo.locator('[data-slot="parte-origem"]')).toHaveText(
      "Inferida por IA · Harmonia de Robertson, 1922",
    );
    await expect(item.locator('[data-slot="visibilidade-da-ligacao"]')).toHaveText(
      FILA.visibilidade.aparece,
    );
    await expect(item.locator('[data-slot="visibilidade-da-ligacao"]')).toHaveClass(/border-solid/);
    expect(ELEMENTOS.secoes.tempestade.tituloPt).toBe("A tempestade acalmada (teste)");
  });

  test("mapa fila: os quatro estados aparecem em texto e forma, cada um no seu filtro", async ({
    page,
  }) => {
    await entrarComoAdmin(page, `mapa-fila-estados-${projeto}`);
    const casos = [
      {
        filtro: "confirmadas",
        estado: "confirmada",
        chip: /^Confirmada em \d{2}\/\d{2}\/\d{4}$/,
        tom: "concluido",
      },
      {
        filtro: "corrigidas",
        estado: "corrigida",
        chip: /^Corrigida em \d{2}\/\d{2}\/\d{4}$/,
        tom: "concluido",
      },
      {
        filtro: "removidas",
        estado: "removida",
        chip: /^Removida em \d{2}\/\d{2}\/\d{4}$/,
        tom: "pendente",
      },
    ] as const;
    for (const caso of casos) {
      await abrir(page, `?estado=${caso.filtro}&ate=200`);
      const total = await itens(page).count();
      expect(total, caso.filtro).toBeGreaterThan(0);
      for (const e of await itens(page).evaluateAll((els) =>
        els.map((x) => x.getAttribute("data-estado")),
      ))
        expect(e).toBe(caso.estado);
      const chip = itens(page).first().locator('[data-slot="chip-estado"]');
      await expect(chip).toHaveText(caso.chip);
      await expect(chip).toHaveAttribute("data-tom", caso.tom);
      // Forma além da palavra: sólido com `check` (confirmada, corrigida) ou tracejado com `x` (removida).
      await expect(chip.locator("svg")).toHaveCount(1);
      // O rótulo do filtro tem a mesma contagem que a lista.
      const rotulo = await numeroDoRotulo(
        doEstado(page, caso.filtro[0]?.toUpperCase() + caso.filtro.slice(1)),
      );
      expect(rotulo).toBe(total);
    }
    // A Ligação removida nunca "aparece para os Estudantes", mesmo que a linha traga `exibir` verdadeiro.
    await abrir(page, "?estado=removidas&ate=200");
    await expect(itens(page).first()).toHaveAttribute("data-visibilidade", "so-na-fila");
    // Pendente: tracejado, só a palavra, sem ícone.
    await abrir(page);
    const pendente = itens(page).first().locator('[data-slot="chip-estado"]');
    await expect(pendente).toHaveText(FILA.estados.pendente);
    await expect(pendente.locator("svg")).toHaveCount(0);
  });

  test("mapa fila: filtro sem resultado diz que não há ligação neste filtro", async ({ page }) => {
    await entrarComoAdmin(page, `mapa-fila-vazio-${projeto}`);
    // Nenhuma Paralela inferida do Mapa foi confirmada nem removida na semente; se outro arquivo as criar, o filtro tem itens
    // e o teste confere isso em vez do vazio (o vazio só é afirmado quando o banco confirma que está vazio).
    const n = await contar(
      `select count(*) as n from acervo.mapa_ligacao where origem = 'inferida' and tipo = 'paralela' and estado_revisao = 'removida'`,
    );
    await abrir(page, "?estado=removidas&tipo=paralelas");
    if (n === 0) {
      await expect(page.getByText(FILA.filtroSemResultado)).toBeVisible();
      await expect(itens(page)).toHaveCount(0);
    } else {
      await expect(itens(page).first()).toBeVisible();
    }
    // Endereço inválido volta ao padrão, sem erro e sem refletir o valor na página.
    await abrir(page, "?estado=%3Cscript%3E&tipo=xxx&ate=-5");
    await expect(doEstado(page, "Pendentes")).toHaveAttribute("aria-current", "true");
    expect(await page.content()).not.toContain("<script>window");
  });

  test("mapa fila: nome de Tema é dado não confiável e sai como texto", async ({ page }) => {
    await entrarComoAdmin(page, `mapa-fila-xss-${projeto}`);
    await abrir(page, "?estado=todas&ate=200");
    const item = itemComTexto(page, NOME_DO_XSS);
    await expect(item.locator('[data-slot="fila-gatilho"]')).toContainText(
      `→ Tema: ${NOME_DO_XSS}`,
    );
    await abrirItem(item);
    expect(
      await page.evaluate(() => (window as unknown as { __xss?: number }).__xss),
    ).toBeUndefined();
    await expect(page.locator("img[src='x']")).toHaveCount(0);
  });

  test("mapa fila: em 320 px, com um item aberto, não há rolagem horizontal", async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 700 });
    await entrarComoAdmin(page, `mapa-fila-320-${projeto}`);
    await abrir(page, "?estado=todas&ate=200");
    await abrirItem(itemComTexto(page, NOME_DO_XSS));
    await abrirItem(itemComTexto(page, "Marcos 4:35-41 → Passagem paralela:"));
    expect(await semRolagemHorizontal(page)).toBe(true);
  });
});

test.describe("mapa fila: acesso e navegação", () => {
  test("mapa fila: Estudante recebe a mesma 404 de qualquer endereço; Admin sem segundo fator vai ao segundo fator", async ({
    browser,
    page,
  }) => {
    await entrarComoAdmin(page, `mapa-fila-acesso-${projeto}`);
    // Controle positivo: o Admin com segundo fator abre a fila.
    await abrir(page);

    const estudante = emailDeTeste(`mapa-fila-est-${projeto}`);
    await convidarParaTeste(estudante);
    const contexto = await browser.newContext();
    const aba = await contexto.newPage();
    await entrarPorLink(aba, estudante);
    await aba.goto(FILA_URL);
    await expect(
      aba.getByRole("heading", { level: 1, name: "Página não encontrada" }),
    ).toBeVisible();
    // É a MESMA tela de um endereço que não existe, e nada da fila vaza para ela.
    const corpoDaFila = await aba.content();
    await aba.goto("/admin/mapa/endereco-que-nao-existe");
    await expect(
      aba.getByRole("heading", { level: 1, name: "Página não encontrada" }),
    ).toBeVisible();
    expect(corpoDaFila).not.toContain(CENARIOS.temaEscondido.nome);
    expect(corpoDaFila).not.toContain(NOME_DO_XSS);
    expect(corpoDaFila).not.toContain(FILA.lede);
    await contexto.close();

    const semFator = emailDeTeste(`mapa-fila-sem-fator-${projeto}`);
    await semearAdminParaTeste(semFator);
    const contexto2 = await browser.newContext();
    const aba2 = await contexto2.newPage();
    await entrarPorLink(aba2, semFator, "Ative o segundo fator");
    await aba2.goto(FILA_URL);
    await expect(aba2).toHaveURL(/\/admin\/segundo-fator/);
    expect(await aba2.content()).not.toContain(CENARIOS.temaEscondido.nome);
    await expect(aba2.getByRole("heading", { level: 1, name: FILA.titulo })).toHaveCount(0);
    await contexto2.close();
  });

  test("mapa fila: a administração e o Menu levam à fila, com a pendência em meta", async ({
    page,
  }) => {
    await entrarComoAdmin(page, `mapa-fila-nav-${projeto}`);
    // A entrada da administração: a área com a pendência ("Nenhuma pendência" ou "{n} ligações a revisar").
    const area = page
      .locator('[data-slot="areas-de-administracao"] li')
      .filter({ hasText: NAVEGACAO.destinoDeAdmin });
    await expect(area).toHaveCount(1);
    await expect(area).toContainText(/Nenhuma pendência|\d+ ligações? a revisar/);
    // O Menu: o bloco "Administração" traz a entrada nova, de 44 px.
    const botao = page.getByRole("button", { name: "Abrir menu" });
    await esperarHidratado(botao);
    await botao.click();
    const bloco = page
      .getByRole("dialog", { name: "Menu" })
      .locator('[data-slot="menu-administracao"]');
    const link = bloco.getByRole("link", { name: NAVEGACAO.destinoDeAdmin });
    await expect(link).toHaveAttribute("href", FILA_URL);
    expect((await link.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(44);
    await link.click();
    await expect(page.getByRole("heading", { level: 1, name: FILA.titulo })).toBeVisible();
    // A pendência da administração e a do filtro são a mesma conta. As duas leituras são duas páginas, e os specs de ação da fila
    // (outros workers, mesmo banco) confirmam e removem Ligações o tempo todo: com a máquina cheia a janela entre as leituras
    // alcança uma dessas escritas (03-68, medido: 60 no filtro, 59 na administração, nenhuma escrita deste teste). Por isso o par
    // é relido até as duas contas coincidirem; uma divergência que não passa (conta errada de verdade) continua reprovando.
    await expect
      .poll(
        async () => {
          await page.goto(FILA_URL);
          const pendentes = await numeroDoRotulo(doEstado(page, "Pendentes"));
          await page.goto("/admin");
          const texto = await page
            .locator('[data-slot="areas-de-administracao"] li')
            .filter({ hasText: NAVEGACAO.destinoDeAdmin })
            .innerText();
          return {
            pendentes,
            naAdministracao: texto.includes(NAVEGACAO.ligacoesARevisar(pendentes)),
          };
        },
        { timeout: 60_000, intervals: [500, 1000, 2000] },
      )
      .toMatchObject({ naAdministracao: true });
  });
});
