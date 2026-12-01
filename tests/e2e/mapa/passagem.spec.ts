import { expect, type Page, test } from "@playwright/test";
import { paraEndereco } from "../../../src/modules/mapa/endereco-da-passagem";
import { PASSAGEM } from "../../../src/modules/mapa/textos";
import { ESTUDO_DA_CAPITULAR, semearCitacaoDaCapitular } from "../../support/citacao-e2e";
import { esperarHidratado } from "../../support/hidratacao";
import { convidarParaTeste, emailDeTeste, entrarPorLink, escrever } from "../../support/login-e2e";
import { CENARIOS, ELEMENTOS } from "../../support/mapa-semente";

// A tela da Passagem com o painel de ligações (MAPA-10, MAPA-04, MAPA-05; UI-SPEC tela 4) e os links "Ver ligações
// desta Passagem" do Estudo e da Citação. Roda sobre a semente única do Mapa (plano 03-35, `semearMapaDeTeste` em
// `scripts/dev/e2e.ts`): a Passagem completa (Mt 14:13-21) traz os seis grupos menos Fontes; a de Mc 4:35-41 só tem
// inferidas; a de Mt 20:1-4 não tem Ligação alguma.
//
// O plano pedia Mc 6:30-44 como exemplo das Paralelas; a semente grava as Paralelas na ponta A de Mt 14:13-21
// (Mc 6:30-44, Lc 9:10-17 e Jo 6:1-13 são o alvo), então é ela a Passagem completa.

const endereco = (inicio: number, fim: number): string => {
  const e = paraEndereco(inicio, fim);
  if (!e) throw new Error(`sem endereço para ${inicio}-${fim}`);
  return e;
};

const CINCO_MIL = ELEMENTOS.passagemCompleta;
const NA_PAGINA = endereco(CINCO_MIL.inicio, CINCO_MIL.fim); // mt-14.13-21
const SEM_LIGACAO = endereco(CENARIOS.passagemSemLigacao.inicio, CENARIOS.passagemSemLigacao.fim);
const SO_INFERIDAS = endereco(
  CENARIOS.passagemSoComInferidas.inicio,
  CENARIOS.passagemSoComInferidas.fim,
);

// Uma Passagem só deste arquivo (Mt 21:1-5, que nenhum cenário da semente usa) com 49 Referências cruzadas, para
// provar "Mostrar todas" e "Mostrar mais" sem JavaScript; e outra (Mt 19:1-4) com um Tema de nome malicioso. Os capítulos 22 a 29
// são dos specs da fila do Admin (que semeiam Ligações de Tema por conta própria): a do nome malicioso estava no 22 e passou a
// ver a Ligação de outro arquivo (03-68, medido: duas linhas de Tema em vez de uma).
const COM_MUITAS = { inicio: 40021001, fim: 40021005 };
const COM_MUITAS_ENDERECO = endereco(COM_MUITAS.inicio, COM_MUITAS.fim);
const COM_XSS = { inicio: 40019001, fim: 40019004 };
const COM_XSS_ENDERECO = endereco(COM_XSS.inicio, COM_XSS.fim);
const NOME_DO_XSS = "<script>window.__xss=1</script><img src=x onerror=window.__xss=2>";

let preparado: Promise<void> | undefined;
// Idempotente e seguro entre os dois projetos do Playwright, que rodam este arquivo ao mesmo tempo no mesmo banco.
function preparar(): Promise<void> {
  preparado ??= (async () => {
    await escrever(
      `insert into acervo.mapa_ligacao
         (tipo, a_inicio, a_fim, b_tipo, b_inicio, b_fim, origem, conjunto_ou_metodo, versao_do_dado, votos,
          estado_revisao, exibir, chave_natural)
       select 'referencia_cruzada', $1::int, $2::int, 'passagem', 43001000 + g, 43001000 + g, 'extraida',
              'openbible-referencias', 'teste', g, 'nao_revisada', true, 'e2e-passagem-cruzada-' || g
         from generate_series(1, 49) g
       on conflict (chave_natural) do nothing`,
      [String(COM_MUITAS.inicio), String(COM_MUITAS.fim)],
    );
    await escrever(
      `insert into acervo.mapa_tema (id, nome_pt, descricao_pt, grupo, ordem)
       values ('teste-tema-xss', $1, 'Tema de teste com marcação.', 'teste', 95101)
       on conflict (id) do nothing`,
      [NOME_DO_XSS],
    );
    await escrever(
      `insert into acervo.mapa_ligacao
         (tipo, a_inicio, a_fim, b_tipo, b_id, origem, conjunto_ou_metodo, versao_do_dado, estado_revisao, exibir,
          chave_natural)
       values ('tema', $1::int, $2::int, 'tema', 'teste-tema-xss', 'inferida', 'tema-dois-modelos', 'teste',
               'nao_revisada', true, 'e2e-passagem-xss')
       on conflict (chave_natural) do nothing`,
      [String(COM_XSS.inicio), String(COM_XSS.fim)],
    );
  })();
  return preparado;
}

async function entrar(page: Page): Promise<void> {
  await preparar();
  const email = emailDeTeste("mapa-passagem");
  await convidarParaTeste(email);
  await entrarPorLink(page, email);
}

const painel = (page: Page) => page.locator('[data-slot="painel-de-ligacoes"]');
const grupo = (page: Page, slug: string) => page.locator(`#grupo-${slug}`);
const linhasDe = (page: Page, slug: string) =>
  grupo(page, slug).locator('[data-slot="linha-de-ligacao"]');

test.describe("mapa passagem", () => {
  test("a Passagem completa: texto, título da seção e os grupos na ordem fixa, só os que têm ligação", async ({
    page,
  }) => {
    await entrar(page);
    await page.goto(`/passagem/${NA_PAGINA}`);
    await expect(page.getByRole("heading", { level: 1, name: "Mateus 14:13-21" })).toBeVisible();
    await expect(page.getByText("Passagem", { exact: true }).first()).toBeVisible();
    // O título vem da seção de Robertson que coincide com a Passagem, e diz que foi proposto por IA.
    await expect(
      page.getByText(`${ELEMENTOS.secoes.cincoMil.tituloPt} (título proposto por IA)`),
    ).toBeVisible();
    await expect(page.getByRole("link", { name: "Voltar ao Mapa" })).toBeVisible();
    // O texto da leitura traz o versículo 13 e o sem "Ir para o Estudo" (não há Estudo aqui).
    await expect(page.locator("#v-13")).toBeVisible();
    await expect(page.getByRole("link", { name: "Ir para o Estudo" })).toHaveCount(0);

    // A ordem fixa: Paralelas, Referências cruzadas, Pessoas, Lugares, Temas; Fontes não aparece (sem ligação).
    const titulos = await painel(page)
      .locator('[data-slot="grupo-de-ligacoes"] > h2')
      .allInnerTexts();
    expect(titulos.map((t) => t.replace(/\s+/g, " ").trim())).toEqual([
      "Paralelas (3)",
      "Referências cruzadas (2)",
      "Pessoas (2)",
      "Lugares (1)",
      "Temas (1)",
    ]);
    await expect(painel(page).getByText(PASSAGEM.ligacoes(9), { exact: true })).toBeVisible();

    // Paralelas: as três Passagens dos outros evangelhos, com o evento em meta e a origem extraída.
    const paralelas = linhasDe(page, "paralelas");
    await expect(paralelas).toHaveCount(3);
    await expect(paralelas.nth(0)).toContainText("Marcos 6:30-44");
    await expect(paralelas.nth(1)).toContainText("Lucas 9:10-17");
    await expect(paralelas.nth(2)).toContainText("João 6:1-13");
    await expect(paralelas.nth(0)).toContainText(PASSAGEM.mesmoEvento(ELEMENTOS.evento.tituloPt));
    await expect(paralelas.nth(0)).toContainText("Extraída · Theographic");
    await expect(paralelas.nth(0).getByRole("link", { name: "Marcos 6:30-44" })).toHaveAttribute(
      "href",
      "/passagem/mc-6.30-44",
    );

    // Referências cruzadas: por votos, e a palavra "Paralela" nunca aparece dentro do grupo.
    const cruzadas = grupo(page, "referencias-cruzadas");
    await expect(linhasDe(page, "referencias-cruzadas")).toHaveCount(2);
    await expect(linhasDe(page, "referencias-cruzadas").nth(0)).toContainText("30 votos");
    await expect(linhasDe(page, "referencias-cruzadas").nth(1)).toContainText("1 voto");
    await expect(linhasDe(page, "referencias-cruzadas").nth(0)).toContainText(
      "Extraída · OpenBible",
    );
    expect(((await cruzadas.textContent()) ?? "").toLowerCase()).not.toContain("paralela");

    // Pessoas, Lugares e Temas apontam para o entorno do nó; Tema é inferido e não revisado.
    await expect(
      linhasDe(page, "pessoas").getByRole("link", { name: ELEMENTOS.pessoas.jesus.nome }),
    ).toHaveAttribute("href", `/mapa/no/pessoa/${ELEMENTOS.pessoas.jesus.id}`);
    await expect(
      linhasDe(page, "lugares").getByRole("link", { name: ELEMENTOS.lugares.betsaida.nome }),
    ).toHaveAttribute("href", `/mapa/no/lugar/${ELEMENTOS.lugares.betsaida.id}`);
    await expect(linhasDe(page, "temas")).toContainText(ELEMENTOS.temas.providencia.nome);
    await expect(linhasDe(page, "temas")).toContainText("Inferida por IA");
    await expect(linhasDe(page, "temas")).toContainText("Não revisada por pessoa");
    await expect(grupo(page, "fontes")).toHaveCount(0);

    // O salto por grupo: um link por grupo que tem ligação, com a contagem.
    const salto = page.getByRole("navigation", { name: "Ir para o grupo" });
    await expect(salto.getByRole("link")).toHaveText([
      "Paralelas (3)",
      "Referências cruzadas (2)",
      "Pessoas (2)",
      "Lugares (1)",
      "Temas (1)",
    ]);
    await expect(salto.getByRole("link", { name: "Temas (1)" })).toHaveAttribute(
      "href",
      "#grupo-temas",
    );
    // "Como ler os rótulos" começa fechado.
    await expect(page.getByRole("button", { name: /Como ler os rótulos/i })).toHaveAttribute(
      "aria-expanded",
      "false",
    );
  });

  test("Passagem sem nenhuma ligação mostra o estado vazio honesto e a saída para o Mapa", async ({
    page,
  }) => {
    await entrar(page);
    await page.goto(`/passagem/${SEM_LIGACAO}`);
    await expect(page.getByRole("heading", { level: 1, name: "Mateus 20:1-4" })).toBeVisible();
    await expect(page.getByText(PASSAGEM.vazio, { exact: true })).toBeVisible();
    await expect(painel(page).getByRole("link", { name: PASSAGEM.vazioAcao })).toHaveAttribute(
      "href",
      "/mapa",
    );
    await expect(painel(page).locator('[data-slot="grupo-de-ligacoes"]')).toHaveCount(0);
  });

  test("Passagem só com inferidas avisa e mostra as inferidas, sem preencher grupo com o que não existe", async ({
    page,
  }) => {
    await entrar(page);
    await page.goto(`/passagem/${SO_INFERIDAS}`);
    await expect(page.getByRole("heading", { level: 1, name: "Marcos 4:35-41" })).toBeVisible();
    await expect(
      painel(page).getByRole("status").filter({
        hasText: "Nenhuma ligação extraída para esta Passagem. As ligações abaixo foram",
      }),
    ).toContainText("inferidas por IA");
    // A seção de Robertson vira a Passagem paralela dos outros evangelhos, com o título da seção em meta.
    const paralelas = linhasDe(page, "paralelas");
    await expect(paralelas).toHaveCount(1);
    await expect(paralelas.first()).toContainText("Mateus 8:23-27");
    await expect(paralelas.first()).toContainText(ELEMENTOS.secoes.tempestade.tituloPt);
    await expect(paralelas.first()).toContainText("Inferida por IA");
    await expect(paralelas.first()).toContainText("Não revisada por pessoa");
    // Os dois Temas visíveis (a Ligação removida pelo Admin nunca chega ao Estudante).
    await expect(linhasDe(page, "temas")).toHaveCount(2);
    await expect(linhasDe(page, "temas")).toContainText([
      ELEMENTOS.temas.confianca.nome,
      ELEMENTOS.temas.providencia.nome,
    ]);
    await expect(linhasDe(page, "temas").filter({ hasText: "Revisada pelo Admin em" })).toHaveCount(
      1,
    );
    await expect(
      linhasDe(page, "temas").filter({ hasText: "Corrigida pelo Admin em" }),
    ).toHaveCount(1);
    await expect(grupo(page, "pessoas")).toHaveCount(0);
  });

  // O HTTP 308 e o 404 de verdade não existem nesta rota: o grupo `(estudante)` tem `loading.tsx`, então a resposta já
  // começou (200) quando a página decide; o Next leva o redirecionamento em `<meta http-equiv="refresh">` e o 404 em
  // `<meta name="robots" content="noindex">` com a tela "Página não encontrada". Os testes provam o que a pessoa e o
  // robô observam: o endereço final, a tela e a ausência de eco. Ver o resumo do plano (ADIADO / RAZÃO / ONDE).
  test("endereço válido mas não canônico vai para a forma canônica, com a consulta", async ({
    page,
  }) => {
    await entrar(page);
    const bruta = await page.request.get(`/passagem/${NA_PAGINA.toUpperCase()}`, {
      maxRedirects: 0,
    });
    const html = await bruta.text();
    expect(html).toMatch(/http-equiv="refresh"[^>]*url=\/passagem\/mt-14\.13-21/);
    // A pessoa chega à forma canônica, e `?grupo=` segue junto.
    await page.goto(`/passagem/Mt-14.13-21?grupo=temas`);
    await expect(page).toHaveURL(new RegExp(`/passagem/${NA_PAGINA}\\?grupo=temas$`));
    await expect(page.getByRole("heading", { level: 1, name: "Mateus 14:13-21" })).toBeVisible();
    // Zero à esquerda também.
    await page.goto(`/passagem/mt-14.13-021`);
    await expect(page).toHaveURL(/\/passagem\/mt-14\.13-21$/);
    await expect(page.getByRole("heading", { level: 1, name: "Mateus 14:13-21" })).toBeVisible();
  });

  test("endereço inválido, fora do texto ou maior que 150 versículos mostra 'Página não encontrada', sem ecoar o parâmetro", async ({
    page,
  }) => {
    await entrar(page);
    const salmo119 = endereco(19119001, 19119176); // 176 versículos
    const foraDoTexto = endereco(66001001, 66001005); // Apocalipse: o banco de teste só tem os evangelhos e 1 Coríntios
    for (const ref of ["xx-1", "mateus-14", "mt-14.13-21-x", "mt-99", salmo119, foraDoTexto]) {
      const r = await page.request.get(`/passagem/${ref}`, { maxRedirects: 0 });
      const corpo = await r.text();
      expect(corpo, ref).toContain("Página não encontrada");
      expect(corpo, ref).toMatch(/name="robots" content="noindex"/);
      // Nenhum eco do parâmetro (o corpo é HTML com a carga do React: nada do endereço pedido entra nele).
      expect(corpo, ref).not.toContain(`passagem/${ref}`);
      expect(corpo, ref).not.toContain(`"${ref}"`);
      expect(corpo, ref).not.toContain("Salmos");
      await page.goto(`/passagem/${ref}`);
      await expect(
        page.getByRole("heading", { level: 1, name: "Página não encontrada" }),
      ).toBeVisible();
      await expect(
        page.getByRole("heading", { level: 2, name: /Ligações desta Passagem/ }),
      ).toHaveCount(0);
    }
  });

  test("o versículo-alvo ganha preenchimento e filete esquerdo de 2 px; capítulo cruzado leva v-{capítulo}-{n}", async ({
    page,
  }) => {
    await entrar(page);
    await page.goto(`/passagem/${NA_PAGINA}#v-19`);
    const alvo = page.locator("#v-19");
    await expect(alvo).toBeVisible();
    const estilo = (loc: ReturnType<Page["locator"]>) =>
      loc.evaluate((el) => {
        const c = getComputedStyle(el);
        return { sombra: c.boxShadow, fundo: c.backgroundColor };
      });
    const marcado = await estilo(alvo);
    // Forma, não cor: sombra interna de 2 px à esquerda e fundo preenchido.
    expect(marcado.sombra).toMatch(/inset/);
    expect(marcado.sombra).toMatch(/2px 0px 0px/);
    expect(marcado.fundo).not.toBe("rgba(0, 0, 0, 0)");
    const outro = await estilo(page.locator("#v-20"));
    expect(outro.sombra).toBe("none");
    expect(outro.fundo).toBe("rgba(0, 0, 0, 0)");

    // Passagem que cruza capítulo: o id leva o capítulo.
    await page.goto(`/passagem/${endereco(40003013, 40004011)}`);
    await expect(page.locator("#v-3-13")).toBeVisible();
    await expect(page.locator("#v-4-1")).toBeAttached();
  });

  test("Mostrar todas e Mostrar mais seguem pela URL e não dependem de JavaScript", async ({
    page,
  }) => {
    await entrar(page);
    await page.goto(`/passagem/${COM_MUITAS_ENDERECO}`);
    const todas = "Mostrar todas as 49 referências cruzadas";
    await expect(linhasDe(page, "referencias-cruzadas")).toHaveCount(5);
    await page.getByRole("link", { name: todas }).click();
    await expect(page).toHaveURL(/\?grupo=referencias-cruzadas/);
    await expect(linhasDe(page, "referencias-cruzadas")).toHaveCount(40);
    await page.getByRole("link", { name: "Mostrar mais 9" }).click();
    await expect(page).toHaveURL(/ate=40/);
    await expect(linhasDe(page, "referencias-cruzadas")).toHaveCount(49);
    await expect(page.getByRole("link", { name: /Mostrar mais/ })).toHaveCount(0);

    // Sem JavaScript: o painel é servidor puro, então o HTML da própria resposta já traz as linhas e os links. (Um
    // navegador sem JavaScript não revela o conteúdo que o `loading.tsx` do grupo manda por streaming; o que se prova
    // aqui é que nada do painel depende de código do navegador.)
    const pagina2 = await page.request.get(
      `/passagem/${COM_MUITAS_ENDERECO}?grupo=referencias-cruzadas`,
    );
    const html2 = await pagina2.text();
    expect(html2.match(/data-slot="linha-de-ligacao"/g)?.length).toBe(40);
    expect(html2).toMatch(/href="\/passagem\/[^"]*\?grupo=referencias-cruzadas&(amp;)?ate=40/);
    const pagina3 = await page.request.get(
      `/passagem/${COM_MUITAS_ENDERECO}?grupo=referencias-cruzadas&ate=40`,
    );
    const html3 = await pagina3.text();
    expect(html3.match(/data-slot="linha-de-ligacao"/g)?.length).toBe(49);
    expect(html3).not.toContain("Mostrar mais");
  });

  test("nome de Tema com marcação aparece como texto: nada executa e nada vira elemento", async ({
    page,
  }) => {
    await entrar(page);
    await page.goto(`/passagem/${COM_XSS_ENDERECO}`);
    const linha = linhasDe(page, "temas");
    await expect(linha).toHaveCount(1);
    await expect(linha.first()).toContainText("<script>window.__xss=1</script>");
    await expect(painel(page).locator("script")).toHaveCount(0);
    await expect(painel(page).locator("img")).toHaveCount(0);
    expect(await page.evaluate(() => (window as unknown as { __xss?: number }).__xss)).toBe(
      undefined,
    );
  });

  test("Passagem fora dos evangelhos abre, sem ligações", async ({ page }) => {
    await entrar(page);
    const umCor = endereco(46013001, 46013013);
    const r = await page.request.get(`/passagem/${umCor}`, { maxRedirects: 0 });
    expect(r.status()).toBe(200);
    await page.goto(`/passagem/${umCor}`);
    await expect(page.getByRole("heading", { level: 1, name: /Coríntios 13:1-13/ })).toBeVisible();
    await expect(page.getByText(PASSAGEM.vazio, { exact: true })).toBeVisible();
  });
  // Os links do Estudo e da Citação (decisão 7 da Fase 2): usam o conteúdo real (o Estudo "Como o texto chegou até nós",
  // com Leitura Mc 16:1-8 e uma Citação de Passagem em Lc 2:7, semeada pela mesma função que a conferência da Citação usa).
  test.describe("links para as ligações", () => {
    test.skip(
      !!process.env.E2E_CONTEUDO_DIR?.includes("conteudo-minimo"),
      "usa o conteúdo real: rode sem E2E_CONTEUDO_DIR",
    );

    test("o bloco Leitura do Estudo leva às ligações da Passagem; com dois trechos, um link para cada", async ({
      page,
    }) => {
      await entrar(page);
      await page.goto(`/estudos/${ESTUDO_DA_CAPITULAR}`);
      const leitura = page.getByRole("region", { name: "Leitura" });
      const link = leitura.getByRole("link", { name: PASSAGEM.verLigacoes, exact: true });
      await expect(link).toHaveAttribute("href", "/passagem/mc-16.1-8");
      // Ao lado de "Ir para o Estudo", com 44 px e sublinhado.
      await expect(leitura.getByRole("link", { name: "Ir para o Estudo" })).toBeVisible();
      const caixa = await link.boundingBox();
      expect(caixa?.height ?? 0).toBeGreaterThanOrEqual(43.5);
      expect(await link.evaluate((e) => getComputedStyle(e).textDecorationLine)).toBe("underline");
      await link.click();
      await expect(page).toHaveURL(/\/passagem\/mc-16\.1-8$/);
      await expect(page.getByRole("heading", { level: 1, name: "Marcos 16:1-8" })).toBeVisible();

      // Estudo com dois trechos: um link por trecho, cada um com o nome do trecho.
      await page.goto("/estudos/a-cruz");
      const doisTrechos = page
        .getByRole("region", { name: "Leitura" })
        .getByRole("link", { name: new RegExp(`^${PASSAGEM.verLigacoes}: `) });
      await expect(doisTrechos).toHaveCount(2);
      await expect(doisTrechos.nth(0)).toHaveAttribute("href", "/passagem/lc-23.26-49");
      await expect(doisTrechos.nth(1)).toHaveAttribute("href", "/passagem/mc-15.33-39");
    });

    test("o painel da Citação de Passagem leva às ligações dela", async ({ page }) => {
      await semearCitacaoDaCapitular();
      await entrar(page);
      await page.goto(`/estudos/${ESTUDO_DA_CAPITULAR}`);
      const botao = page.locator('[data-citacao-de="bh05-a1"] [data-slot="citacao-botao"]');
      await esperarHidratado(botao);
      await botao.click();
      const painelDaCitacao = page.locator(
        '[data-citacao-de="bh05-a1"] [data-slot="citacao-painel"]',
      );
      await expect(painelDaCitacao).toBeVisible();
      const link = painelDaCitacao.getByRole("link", { name: PASSAGEM.verLigacoes });
      await expect(link).toHaveAttribute("href", "/passagem/lc-2.7");
      const caixa = await link.boundingBox();
      expect(caixa?.height ?? 0).toBeGreaterThanOrEqual(43.5);
      await link.click();
      await expect(page).toHaveURL(/\/passagem\/lc-2\.7$/);
      await expect(page.getByRole("heading", { level: 1, name: "Lucas 2:7" })).toBeVisible();
    });
  });
});
