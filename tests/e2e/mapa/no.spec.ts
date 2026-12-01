import { createHash } from "node:crypto";
import { expect, type Page, test } from "@playwright/test";
import {
  ROTULO_NOME_EM_PORTUGUES,
  ROTULO_SEM_FORMA_CONSAGRADA,
} from "../../../src/modules/mapa/rotulos";
import { NO } from "../../../src/modules/mapa/textos";
import { aprovarPelaFuncao } from "../../support/citacao-e2e";
import {
  contar,
  convidarParaTeste,
  emailDeTeste,
  entrarPorLink,
  escrever,
} from "../../support/login-e2e";
import { CENARIOS, ELEMENTOS } from "../../support/mapa-semente";

// A tela do entorno de um nó (MAPA-05, MAPA-06; UI-SPEC tela 5), só em lista: Passagens ligadas por
// evangelho em ordem canônica, versículos contíguos como um intervalo, 40 por vez ("Mostrar mais 40"
// soma 40 a `?ate=`), cabeçalho por tipo (D-36 para Pessoa e Lugar, aviso fixo para Tema, selo e ação
// para Fonte), 404 sem eco para tipo fora da lista, `id` inválido, nó inexistente e Tema escondido, e
// estado vazio honesto para o nó cujas Ligações foram todas removidas. Roda sobre a semente única do
// Mapa (plano 03-35, `semearMapaDeTeste` em `scripts/dev/e2e.ts`); o que ela não tem (a Pessoa sem
// Ligação visível e a Fonte com Citação aprovada) este arquivo semeia em `preparar`, idempotente e
// seguro entre os dois projetos do Playwright (que rodam no mesmo banco ao mesmo tempo).

const PESSOA_45 = CENARIOS.noCom45Ligacoes;
const FONTE = { slug: "fonte-do-no-de-teste", titulo: "Obra Fictícia do Nó (teste)" } as const;
const PESSOA_REMOVIDA = {
  id: "teste-pessoa-toda-removida",
  nome: "Removed person (test)",
} as const;
const ESTUDO_ID = "a0000042-0000-4000-8000-000000000042";
const AFIRMACAO_ID = "afirmacao-do-no-de-teste";
// Os hashes que o banco exige em 64 hexadecimais (estudo.conteudo_hash, afirmacao.texto_hash): o
// valor é estável por id, como o `estudo-de-teste.ts` faz; a aprovação relê o que a linha tem.
const ESTUDO_HASH = createHash("sha256").update(ESTUDO_ID).digest("hex");
const AFIRMACAO_HASH = createHash("sha256").update(AFIRMACAO_ID).digest("hex");

/** Pessoa cujas duas Ligações o Estudante não vê (uma inferida removida pelo Admin, uma extraída escondida da exibição). */
async function semearPessoaSemLigacaoVisivel(): Promise<void> {
  await escrever(`
    insert into acervo.mapa_pessoa (id, nome_en, nome_pt, tem_forma_consagrada)
    values ('${PESSOA_REMOVIDA.id}', '${PESSOA_REMOVIDA.nome}', null, false)
    on conflict do nothing;
    insert into acervo.mapa_ligacao
      (tipo, a_inicio, a_fim, b_tipo, b_id, origem, conjunto_ou_metodo, versao_do_dado, estado_revisao,
       revisado_em, exibir, chave_natural)
    values
      ('pessoa', 40003016, 40003016, 'pessoa', '${PESSOA_REMOVIDA.id}', 'inferida', 'nome-traduzido',
       'teste', 'removida', now(), true, 'e2e-no-removida-1'),
      ('pessoa', 40004001, 40004001, 'pessoa', '${PESSOA_REMOVIDA.id}', 'extraida', 'theographic',
       'teste', 'nao_revisada', null, false, 'e2e-no-escondida-1')
    on conflict (chave_natural) do nothing`);
}

/**
 * A Fonte com uma Citação de parágrafo APROVADA, num Estudo de teste que cobre Jo 3:16: a visão
 * `mapa_ligacao_fonte` (migração 0042) a liga à Passagem e o nó `/mapa/no/fonte/{slug}` passa a ter
 * uma linha. A aprovação é pela função real do banco (como em `citacao-e2e.ts`); a trava de
 * aconselhamento serializa os dois projetos do Playwright, que semeiam ao mesmo tempo.
 */
async function semearFonteDoNo(): Promise<void> {
  const { default: pg } = await import("pg");
  const c = new pg.Client({ connectionString: process.env.DATABASE_URL_OWNER });
  await c.connect();
  try {
    await c.query("select pg_advisory_lock(190342)");
    try {
      await c.query(`
        insert into conteudo.trilha (id, nome, ordem, descricao)
        values ('trilha-do-no-de-teste', 'Trilha de teste do nó', 97, 'x')
        on conflict do nothing;
        insert into conteudo.estudo (id, slug, trilha_id, ordem, titulo, recorte, corpo_md, conteudo_hash)
        values ('${ESTUDO_ID}', 'estudo-do-no-de-teste', 'trilha-do-no-de-teste', 1,
                'Estudo de teste do nó', 'devocional', 'x', '${ESTUDO_HASH}')
        on conflict do nothing;
        insert into conteudo.estudo_passagem (estudo_id, ordem, versiculo_inicio, versiculo_fim, referencia_texto)
        values ('${ESTUDO_ID}', 1, 43003016, 43003016, 'Jo 3:16')
        on conflict do nothing;
        insert into acervo.fonte (id, nivel, titulo, slug, tipo_texto, idioma, licenca, origem_url, publicada)
        values ('b0000042-0000-4000-8000-000000000042', 'primaria', '${FONTE.titulo}', '${FONTE.slug}',
                'integral', 'en', 'dominio-publico', 'https://exemplo.invalid/no', true)
        on conflict do nothing;
        insert into acervo.fonte_secao (id, fonte_id, ordem, titulo, slug)
        values ('${FONTE.slug}/secao', 'b0000042-0000-4000-8000-000000000042', 1, 'Seção de teste', 'secao')
        on conflict do nothing;
        insert into acervo.fonte_paragrafo (id, secao_id, ordem, texto, ref, idioma)
        values ('${FONTE.slug}/1.1', '${FONTE.slug}/secao', 1,
                'An invented sentence for a made-up source.', '1.1', 'en')
        on conflict do nothing;
        insert into acervo.afirmacao (id, estudo_id, texto, texto_hash, ordem)
        values ('${AFIRMACAO_ID}', '${ESTUDO_ID}', 'Frase de teste do nó de Fonte.', '${AFIRMACAO_HASH}', 1)
        on conflict do nothing;
        insert into acervo.citacao (afirmacao_id, fonte_paragrafo_id, trecho, idioma, ordem)
        values ('${AFIRMACAO_ID}', '${FONTE.slug}/1.1', 'An invented sentence', 'en', 1)
        on conflict do nothing`);
      const ja = await contar(
        `select count(*) as n from acervo.aprovacao_afirmacao where afirmacao_id = '${AFIRMACAO_ID}'`,
      );
      if (ja === 0) await aprovarPelaFuncao(AFIRMACAO_ID, "consenso");
    } finally {
      await c.query("select pg_advisory_unlock(190342)");
    }
  } finally {
    await c.end().catch(() => {});
  }
}

let preparado: Promise<void> | undefined;
function preparar(): Promise<void> {
  preparado ??= (async () => {
    await semearPessoaSemLigacaoVisivel();
    await semearFonteDoNo();
  })();
  return preparado;
}

async function entrar(page: Page): Promise<void> {
  await preparar();
  const email = emailDeTeste("mapa-no");
  await convidarParaTeste(email);
  await entrarPorLink(page, email);
}

const lista = (page: Page) => page.locator('[data-slot="lista-do-no"]');
const linhas = (page: Page) => lista(page).locator('[data-slot="linha-de-ligacao"]');

test.describe("mapa no", () => {
  test("o entorno de uma Pessoa abre em lista: intervalo contíguo por evangelho, título da Passagem em meta e o rótulo do nome", async ({
    page,
  }) => {
    await entrar(page);
    await page.goto(`/mapa/no/pessoa/${ELEMENTOS.pessoas.jesus.id}`);
    await expect(page.getByRole("heading", { level: 1, name: "Jesus" })).toBeVisible();
    await expect(page.getByText("Pessoa", { exact: true }).first()).toBeVisible();
    // D-36: o rótulo do nome em português e o nome original em inglês, sem itálico.
    await expect(page.getByText(ROTULO_NOME_EM_PORTUGUES)).toBeVisible();
    await expect(page.getByText("Nome original (KJV):")).toBeVisible();
    const original = page.locator('[lang="en"]', { hasText: "Jesus" }).first();
    await expect(original).toBeVisible();
    await expect(original).toHaveCSS("font-style", "normal");
    await expect(page.getByText(NO.contagem(1), { exact: true })).toBeVisible();
    await expect(page.getByRole("link", { name: "Voltar ao Mapa" })).toHaveAttribute(
      "href",
      "/mapa",
    );

    // Os versículos 13 a 21 de Mateus 14, contíguos e da mesma origem, viram UM intervalo.
    const titulos = await lista(page).locator("h2").allInnerTexts();
    expect(titulos.map((t) => t.replace(/\s+/g, " ").trim())).toEqual(["Mateus (1)"]);
    await expect(linhas(page)).toHaveCount(1);
    const linha = linhas(page).first();
    await expect(linha.getByRole("link", { name: "Mateus 14:13-21" })).toHaveAttribute(
      "href",
      "/passagem/mt-14.13-21",
    );
    // O título da Passagem em meta (a seção de Robertson que coincide com ela) e o chip de origem.
    await expect(linha).toContainText(ELEMENTOS.secoes.cincoMil.tituloPt);
    // O título é de Robertson transcrito por IA: leva a marca mesmo numa Ligação extraída (revisão cruzada da Fase 3).
    await expect(linha).toContainText("(título proposto por IA)");
    await expect(linha).toContainText("Extraída · Theographic");
    // Pessoa leva o explicativo dos rótulos depois da lista, fechado.
    await expect(page.getByRole("button", { name: /Como ler os rótulos/ })).toHaveAttribute(
      "aria-expanded",
      "false",
    );
  });

  test("o nó com 45 Ligações pagina de 40 em 40 por 'Mostrar mais 40', sem JavaScript", async ({
    page,
  }) => {
    await entrar(page);
    const caminho = `/mapa/no/pessoa/${PESSOA_45.id}`;
    await page.goto(caminho);
    await expect(page.getByText(NO.contagem(45), { exact: true })).toBeVisible();
    // Ordem canônica dos evangelhos, com o total por evangelho (não o da página).
    const titulos = await lista(page).locator("h2").allInnerTexts();
    expect(titulos.map((t) => t.replace(/\s+/g, " ").trim())).toEqual([
      "Mateus (12)",
      "Marcos (11)",
      "Lucas (11)",
      "João (11)",
    ]);
    await expect(linhas(page)).toHaveCount(40);
    await page.getByRole("link", { name: NO.mostrarMais(5), exact: true }).click();
    await expect(page).toHaveURL(/\?ate=40$/);
    await expect(linhas(page)).toHaveCount(45);
    await expect(page.getByRole("link", { name: /Mostrar mais/ })).toHaveCount(0);

    // Sem JavaScript: a lista é servidor puro, o HTML da resposta já traz as linhas e o link.
    const pagina1 = await page.request.get(caminho);
    const html1 = await pagina1.text();
    expect(html1.match(/data-slot="linha-de-ligacao"/g)?.length).toBe(40);
    expect(html1).toContain(`href="${caminho}?ate=40"`);
    const pagina2 = await page.request.get(`${caminho}?ate=40`);
    const html2 = await pagina2.text();
    expect(html2.match(/data-slot="linha-de-ligacao"/g)?.length).toBe(45);
    expect(html2).not.toContain("Mostrar mais");
  });

  test("tipo fora da lista, id inválido, nó inexistente e Tema escondido respondem 404 sem ecoar o parâmetro", async ({
    page,
  }) => {
    await entrar(page);
    // O eco que importa (T-03-60) é o parâmetro REFLETIDO em conteúdo: por isso se confere a forma
    // com barra (um href que aponte de volta) e a forma entre aspas (um id embutido em dado), o
    // padrão do spec da Passagem. A forma crua do segmento NÃO se confere: ela aparece no estado do
    // roteador que o React grava no RSC (a própria URL que o navegador pediu, escapada) — dado que
    // o pedido já conhece, não eco do app.
    const casos = [
      { caminho: "/mapa/no/xx/1", proibidos: ["/mapa/no/xx", '"xx"'] },
      { caminho: "/mapa/no/pessoa/MAIÚSCULA", proibidos: ["MAIÚSCULA", '"MAIÚSCULA"'] },
      {
        caminho: "/mapa/no/pessoa/nao-existe",
        proibidos: ["/mapa/no/pessoa/nao-existe", '"nao-existe"'],
      },
      {
        caminho: `/mapa/no/tema/${CENARIOS.temaEscondido.id}`,
        proibidos: [
          `/mapa/no/tema/${CENARIOS.temaEscondido.id}`,
          `"${CENARIOS.temaEscondido.id}"`,
          CENARIOS.temaEscondido.nome,
        ],
      },
    ];
    for (const { caminho, proibidos } of casos) {
      const r = await page.request.get(caminho, { maxRedirects: 0 });
      const corpo = await r.text();
      expect(corpo, caminho).toContain("Página não encontrada");
      expect(corpo, caminho).toMatch(/name="robots" content="noindex"/);
      for (const eco of proibidos) expect(corpo, caminho).not.toContain(eco);
      await page.goto(caminho);
      await expect(
        page.getByRole("heading", { level: 1, name: "Página não encontrada" }),
      ).toBeVisible();
      await expect(lista(page)).toHaveCount(0);
    }
  });

  test("nó cujas Ligações foram todas removidas mostra o estado vazio honesto e a saída para o Mapa", async ({
    page,
  }) => {
    await entrar(page);
    await page.goto(`/mapa/no/pessoa/${PESSOA_REMOVIDA.id}`);
    await expect(page.getByRole("heading", { level: 1, name: PESSOA_REMOVIDA.nome })).toBeVisible();
    // Sem forma consagrada em português: o nome original fica no título, com a nota.
    await expect(page.getByText(ROTULO_SEM_FORMA_CONSAGRADA)).toBeVisible();
    await expect(page.getByText(ROTULO_NOME_EM_PORTUGUES)).toHaveCount(0);
    await expect(page.getByText(NO.vazio, { exact: true })).toBeVisible();
    await expect(page.getByRole("link", { name: "Voltar ao Mapa" }).first()).toHaveAttribute(
      "href",
      "/mapa",
    );
    await expect(linhas(page)).toHaveCount(0);
  });

  test("o entorno de um Tema abre com o aviso fixo de inferido por IA e cada ligação diz o seu estado", async ({
    page,
  }) => {
    await entrar(page);
    await page.goto(`/mapa/no/tema/${ELEMENTOS.temas.providencia.id}`);
    await expect(
      page.getByRole("heading", { level: 1, name: ELEMENTOS.temas.providencia.nome }),
    ).toBeVisible();
    await expect(page.getByText("Tema", { exact: true }).first()).toBeVisible();
    await expect(
      page.getByRole("status").filter({ hasText: "Este Tema foi inferido por IA" }),
    ).toContainText("Cada ligação abaixo diz se uma pessoa já a revisou.");
    await expect(page.getByText(NO.contagem(2), { exact: true })).toBeVisible();
    // Ordem canônica: Mateus antes de Marcos; a removida pelo Admin nunca aparece.
    const titulos = await lista(page).locator("h2").allInnerTexts();
    expect(titulos.map((t) => t.replace(/\s+/g, " ").trim())).toEqual(["Mateus (1)", "Marcos (1)"]);
    await expect(linhas(page)).toHaveCount(2);
    await expect(linhas(page).nth(0)).toContainText("Mateus 14:13-21");
    await expect(linhas(page).nth(0)).toContainText("Inferida por IA · dois modelos concordaram");
    await expect(linhas(page).nth(0)).toContainText("Não revisada por pessoa");
    await expect(linhas(page).nth(1)).toContainText("Marcos 4:35-41");
    await expect(linhas(page).nth(1)).toContainText("Corrigida pelo Admin em");
  });

  test("o entorno de uma Fonte abre com o título, o selo de Nível e a ação para o Acervo", async ({
    page,
  }) => {
    await entrar(page);
    await page.goto(`/mapa/no/fonte/${FONTE.slug}`);
    await expect(page.getByRole("heading", { level: 1, name: FONTE.titulo })).toBeVisible();
    await expect(page.getByText("Fonte", { exact: true }).first()).toBeVisible();
    await expect(page.getByText("Fonte primária", { exact: true })).toBeVisible();
    await expect(page.getByRole("link", { name: NO.abrirAFonte })).toHaveAttribute(
      "href",
      `/acervo/${FONTE.slug}`,
    );
    await expect(page.getByText(NO.contagem(1), { exact: true })).toBeVisible();
    await expect(linhas(page)).toHaveCount(1);
    const linha = linhas(page).first();
    // A forma canônica de João é "joao" (Jó fica com "jo"): o endereço é /passagem/joao-3.16.
    await expect(linha.getByRole("link", { name: "João 3:16" })).toHaveAttribute(
      "href",
      "/passagem/joao-3.16",
    );
    // A Citação aprovada é extraída; a palavra "verificada" não aparece.
    await expect(linha).toContainText("Extraída · Citação do Estudo");
    await expect(lista(page)).not.toContainText("verificada");
  });

  test("o entorno de um Lugar traz o rótulo do nome e nenhuma coordenada", async ({ page }) => {
    await entrar(page);
    await page.goto(`/mapa/no/lugar/${ELEMENTOS.lugares.betsaida.id}`);
    await expect(
      page.getByRole("heading", { level: 1, name: ELEMENTOS.lugares.betsaida.nome }),
    ).toBeVisible();
    await expect(page.getByText("Lugar", { exact: true }).first()).toBeVisible();
    await expect(page.getByText(ROTULO_NOME_EM_PORTUGUES)).toBeVisible();
    await expect(page.locator('[lang="en"]', { hasText: "Bethsaida" })).toBeVisible();
    await expect(linhas(page)).toHaveCount(1);
    await expect(linhas(page).first()).toContainText("Mateus 14:13-21");
  });

  // MAPA-11, D-08: nenhuma data, ano, época nem ordem cronológica de dado do Theographic; a única
  // data da fase é a da revisão do Admin (metadado nosso). Nos evangelhos nenhuma referência passa
  // de dois dígitos, então qualquer número de 3 a 4 dígitos no texto fora da data de revisão é
  // vazamento (ano, coordenada).
  test("nenhuma data, ano ou coordenada aparece na página, em nenhum tipo de nó", async ({
    page,
  }) => {
    await entrar(page);
    const caminhos = [
      `/mapa/no/pessoa/${ELEMENTOS.pessoas.jesus.id}`,
      `/mapa/no/pessoa/${PESSOA_45.id}`,
      `/mapa/no/lugar/${ELEMENTOS.lugares.betsaida.id}`,
      `/mapa/no/tema/${ELEMENTOS.temas.providencia.id}`,
      `/mapa/no/fonte/${FONTE.slug}`,
    ];
    for (const caminho of caminhos) {
      await page.goto(caminho);
      await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
      const texto = await page.locator("main").innerText();
      const semDataDeRevisao = texto.replaceAll(/\d{1,2}\/\d{1,2}\/\d{4}/g, "");
      expect(semDataDeRevisao, caminho).not.toMatch(/\d{3,4}/);
    }
  });
});
