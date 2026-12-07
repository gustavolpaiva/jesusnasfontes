import { createHash } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, test } from "@playwright/test";
import { expandirConsulta } from "../../../src/modules/assistente/expansao";
import { glossarioDoApp } from "../../../src/modules/assistente/glossario-do-app";
import { recuperar } from "../../../src/modules/assistente/recuperacao";
import { semearAceiteDoAssistente } from "../../support/assistente-e2e";
import {
  desligarAssistenteDeTeste,
  ligarAssistenteDeTeste,
  soltarOEstadoDoAssistente,
  tomarOEstadoDoAssistente,
} from "../../support/assistente-ligado";
import { aprovarPelaFuncao } from "../../support/citacao-e2e";
import { esperarHidratado } from "../../support/hidratacao";
import {
  contar,
  convidarParaTeste,
  emailDeTeste,
  entrarPorLink,
  escrever,
} from "../../support/login-e2e";

// O tracer do Assistente, ponta a ponta no navegador (plano 04-13b, TRACER 3 de 3; ASST-01, ASST-02, ASST-05; T-04-28, T-04-29): o
// Estudante escreve uma pergunta em `/assistente`, vê "Procurando nas Fontes…", e a resposta chega INTEIRA depois de validada, com a Citação
// logo abaixo da afirmação (no idioma original da Fonte) e o Mapa da Fonte citada ao lado, tudo servido pelo servidor HTTP fictício da
// Cloudflare (roteiro `eco`, só em 127.0.0.1). O Assistente é ligado só no banco desta execução (`ligarAssistenteDeTeste`) e desligado no fim,
// também em falha. Só o projeto `computador` roda (o WebKit fica NÃO EXERCIDO, e dois projetos ao mesmo tempo religariam e desligariam o
// mesmo interruptor); as larguras de celular vêm de `setViewportSize`.
//
// A Fonte é inventada para o teste: um resumo em português com uma palavra que só ela tem (a recuperação a acha) e com as palavras "Fonte" e "diz" (a
// afirmação do roteiro `eco` é "A Fonte diz: «…» [1]", e o validador, em outro idioma, exige que o resumo da seção divida termo com a parte fora
// das aspas; sem isso a resposta cai em "sem Fonte") e um parágrafo em inglês que traz um trecho entre «» (o `eco` do fictício acha o trecho no
// pedido por fronteiras de linha repetida ou, na falta delas, pelo primeiro «…» de seis palavras; o prompt real tem fronteiras de abertura e
// fechamento DIFERENTES, então sem o «…» no parágrafo o `eco` ecoa o começo da pergunta e a afirmação é descartada), com marcação (tem de aparecer como TEXTO) e uma Citação aprovada num Estudo que cobre Jo 3:16 (a visão `mapa_ligacao_fonte` a liga à
// Passagem, e o Mapa tem o que listar). A pergunta é privada: nunca vai à URL.

const FONTE = {
  id: "b0000413-0000-4000-8000-000000000413",
  slug: "fonte-do-assistente-de-teste",
  titulo: "Obra Fictícia do Assistente (teste)",
  trecho: "An invented sentence about a made-up source",
} as const;
const ESTUDO_ID = "a0000413-0000-4000-8000-000000000413";
const AFIRMACAO_ID = "afirmacao-do-assistente-de-teste";
const ESTUDO_HASH = createHash("sha256").update(ESTUDO_ID).digest("hex");
const AFIRMACAO_HASH = createHash("sha256").update(AFIRMACAO_ID).digest("hex");
// Todas as palavras da pergunta que não são vazias estão no resumo da seção: a consulta em português a acha.
const PERGUNTA = "O que é o zangarilho do percurso?";
const MARCACAO = '<b id="marca-do-assistente">with markup</b>';

async function semearAFonte(): Promise<void> {
  const { default: pg } = await import("pg");
  const c = new pg.Client({ connectionString: process.env.DATABASE_URL_OWNER });
  await c.connect();
  try {
    // A mesma trava do e2e do Mapa: duas execuções que aprovam Citação ao mesmo tempo se serializam.
    await c.query("select pg_advisory_lock(190342)");
    try {
      await c.query(`
        insert into conteudo.trilha (id, nome, ordem, descricao)
        values ('trilha-do-assistente-de-teste', 'Trilha de teste do Assistente', 96, 'x')
        on conflict do nothing;
        insert into conteudo.estudo (id, slug, trilha_id, ordem, titulo, recorte, corpo_md, conteudo_hash)
        values ('${ESTUDO_ID}', 'estudo-do-assistente-de-teste', 'trilha-do-assistente-de-teste', 1,
                'Estudo de teste do Assistente', 'devocional', 'x', '${ESTUDO_HASH}')
        on conflict do nothing;
        insert into conteudo.estudo_passagem (estudo_id, ordem, versiculo_inicio, versiculo_fim, referencia_texto)
        values ('${ESTUDO_ID}', 1, 43003016, 43003016, 'Jo 3:16')
        on conflict do nothing;
        insert into acervo.fonte (id, nivel, titulo, slug, tipo_texto, idioma, licenca, origem_url, publicada)
        values ('${FONTE.id}', 'primaria', '${FONTE.titulo}', '${FONTE.slug}',
                'integral', 'en', 'dominio-publico', 'https://exemplo.invalid/assistente', true)
        on conflict do nothing;
        insert into acervo.fonte_secao (id, fonte_id, ordem, titulo, slug, resumo_pt)
        values ('${FONTE.slug}/secao', '${FONTE.id}', 1, 'Seção de teste', 'secao',
                'Texto fictício sobre o zangarilho do percurso: a Fonte diz o que foi escrito só para este teste.')
        on conflict do nothing;
        insert into acervo.fonte_paragrafo (id, secao_id, ordem, texto, ref, idioma)
        values ('${FONTE.slug}/1.1', '${FONTE.slug}/secao', 1,
                '${FONTE.trecho}, quoted as «${FONTE.trecho}» ${MARCACAO} that must stay plain text.', '1.1', 'en')
        on conflict do nothing;
        insert into acervo.afirmacao (id, estudo_id, texto, texto_hash, ordem)
        values ('${AFIRMACAO_ID}', '${ESTUDO_ID}', 'Frase de teste do Assistente.', '${AFIRMACAO_HASH}', 1)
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

async function entrar(page: Page): Promise<void> {
  const email = emailDeTeste("assistente");
  await convidarParaTeste(email);
  // Desde o plano 04-22 a pergunta sem o aceite do aviso do próprio Assistente devolve o estado `consentimento` (sem resposta e sem Mapa): o
  // percurso semeia o aceite, como `convidarParaTeste` faz com o aviso da plataforma. O e2e do aceite em si é `consentimento-e-historico.spec.ts`.
  await semearAceiteDoAssistente(email);
  await entrarPorLink(page, email);
}

/** Atrasa o POST da Server Action para a espera ser observável (o fictício responde em milissegundos). */
async function atrasarOEnvio(page: Page, ms: number): Promise<void> {
  await page.route("**/assistente", async (rota) => {
    if (rota.request().method() === "POST") await new Promise((r) => setTimeout(r, ms));
    await rota.continue();
  });
}

async function perguntar(page: Page, pergunta: string): Promise<void> {
  const campo = page.getByLabel("Sua pergunta");
  await esperarHidratado(campo);
  await campo.fill(pergunta);
  await page.getByRole("button", { name: "Perguntar" }).click();
}

const mapaDoAssunto = (page: Page) => page.locator('[data-slot="mapa-do-assistente"]');

async function semViolacaoSeria(page: Page): Promise<void> {
  const { violations } = await new AxeBuilder({ page }).analyze();
  expect(violations.filter((v) => v.impact === "serious" || v.impact === "critical")).toEqual([]);
}

test.describe.configure({ mode: "serial" });

test.describe("assistente tracer", () => {
  test.skip(
    ({ browserName, isMobile }) => browserName !== "chromium" || isMobile,
    "Só o projeto computador: o WebKit é NÃO EXERCIDO e dois projetos religariam o mesmo interruptor.",
  );

  test.beforeAll(async () => {
    // A vez do interruptor global (os arquivos do Assistente o ligam e desligam; os workers rodam em paralelo) e a conferência do banco, antes de semear.
    test.setTimeout(1_500_000);
    await tomarOEstadoDoAssistente();
    await ligarAssistenteDeTeste();
    await semearAFonte();
  });
  test.afterAll(async () => {
    // Também quando um teste falha: o banco da execução volta ao estado de fábrica.
    try {
      await desligarAssistenteDeTeste();
    } finally {
      await soltarOEstadoDoAssistente();
    }
  });

  test("a recuperação acha a Fonte semeada para a pergunta (precondição do percurso)", async () => {
    const trechos = await recuperar({ ...expandirConsulta(PERGUNTA, glossarioDoApp()), limite: 8 });
    expect(trechos.length).toBeGreaterThan(0);
    expect(trechos[0]?.fonteSlug).toBe(FONTE.slug);
    expect(trechos[0]?.texto.startsWith(FONTE.trecho)).toBe(true);
  });

  test("pergunta, espera, resposta inteira com Citação em inglês e o Mapa da Fonte ao lado", async ({
    page,
  }) => {
    const externas: string[] = [];
    page.on("request", (r) => {
      const url = new URL(r.url());
      if (!["localhost", "127.0.0.1"].includes(url.hostname) && !/^(data|blob):/.test(r.url()))
        externas.push(url.hostname);
    });
    await entrar(page);
    await atrasarOEnvio(page, 1500);
    await page.goto("/assistente");
    await expect(page.getByRole("heading", { level: 1, name: "Pergunte ao Acervo" })).toBeVisible();
    // Antes de perguntar: nada de resposta nem de Mapa.
    await expect(mapaDoAssunto(page)).toHaveCount(0);

    await perguntar(page, PERGUNTA);

    // A espera: a frase em `role="status"`, e nenhum texto de resposta ainda.
    await expect(
      page.getByRole("status").filter({ hasText: "Procurando nas Fontes…" }),
    ).toBeVisible();
    await expect(page.getByRole("heading", { level: 2, name: "Resposta" })).toHaveCount(0);

    // A resposta inteira, depois de validada; o foco vai ao título dela.
    const titulo = page.getByRole("heading", { level: 2, name: "Resposta" });
    await expect(titulo).toBeVisible();
    await expect(titulo).toBeFocused();
    await expect(
      page.getByRole("status").filter({ hasText: "Procurando nas Fontes…" }),
    ).toHaveCount(0);

    // Pelo menos uma afirmação, e a Citação em inglês logo abaixo dela.
    const afirmacoes = page.locator('[data-slot="afirmacao"]');
    expect(await afirmacoes.count()).toBeGreaterThanOrEqual(1);
    const primeira = afirmacoes.first();
    await expect(primeira.locator('[data-slot="texto-da-afirmacao"]')).toContainText(
      "A Fonte diz:",
    );
    // Os marcadores `[n]` e as aspas do protocolo não chegam à tela.
    const textoDaAfirmacao =
      (await primeira.locator('[data-slot="texto-da-afirmacao"]').textContent()) ?? "";
    expect(textoDaAfirmacao).not.toMatch(/\[\d+\]|[«»]/);
    const citacao = primeira.locator('[data-slot="citacao-do-assistente"]').first();
    await expect(citacao).toBeVisible();
    await expect(citacao.getByRole("link", { name: FONTE.titulo })).toHaveAttribute(
      "href",
      `/acervo/${FONTE.slug}/secao#p-1.1`,
    );
    const original = citacao.locator('[lang="en"]').first();
    await expect(original).toContainText(FONTE.trecho);
    // Texto de Fonte é só texto: a marcação aparece como caracteres e não vira elemento.
    await expect(original).toContainText(MARCACAO);
    expect(await page.locator("#marca-do-assistente").count()).toBe(0);
    // Nada do modelo fora de uma afirmação: a região de resposta só tem o título, o rótulo de IA, a pergunta ecoada e a lista.
    await expect(
      page.getByText("Escrito por IA e conferido contra o trecho citado."),
    ).toBeVisible();

    // O Mapa da Fonte citada: a lista é a via garantida, com a Passagem ligada pela Citação aprovada.
    const mapa = mapaDoAssunto(page);
    await expect(mapa).toBeVisible();
    await expect(mapa.getByRole("heading", { level: 2, name: /Mapa do assunto/ })).toBeVisible();
    await expect(mapa.locator('[data-slot="linha-de-ligacao"]').first()).toContainText("João 3:16");
    // Ao lado da conversa (1280 px): as duas colunas lado a lado.
    const caixaDoMapa = await mapa.boundingBox();
    const caixaDaResposta = await titulo.boundingBox();
    expect(caixaDoMapa && caixaDaResposta && caixaDoMapa.x > caixaDaResposta.x + 300).toBe(true);
    // C2: o título do Mapa começa ao nível do título "Resposta" (tolerância de 4 px) e o gatilho NÃO existe a 1280 px (controle positivo da medida).
    const tituloDoMapa = await mapa
      .getByRole("heading", { level: 2, name: /Mapa do assunto/ })
      .boundingBox();
    expect(tituloDoMapa && caixaDaResposta).toBeTruthy();
    const desnivel = Math.abs((tituloDoMapa?.y ?? 0) - (caixaDaResposta?.y ?? 9999));
    test
      .info()
      .annotations.push({ type: "desnivel-dos-titulos-px", description: String(desnivel) });
    expect(desnivel).toBeLessThanOrEqual(4);
    await expect(mapa.getByRole("button", { name: /Mapa do assunto/ })).toBeHidden();
    const botao = await page.getByRole("button", { name: "Perguntar" }).boundingBox();
    expect(botao?.height ?? 0).toBeGreaterThanOrEqual(44);

    // A pergunta nunca está na URL; o campo foi limpo; nada saiu do servidor local.
    expect(page.url()).not.toContain("zangarilho");
    expect(new URL(page.url()).search).toBe("");
    expect(externas).toEqual([]);
    await expect(page.getByLabel("Sua pergunta")).toHaveValue("");

    await semViolacaoSeria(page);

    // Capturas e conferência em 390 px (mesma marcação: o Mapa vira o gatilho fechado).
    const pasta = process.env.JNF_CAPTURAS_DIR;
    if (pasta) {
      mkdirSync(pasta, { recursive: true });
      await page.screenshot({ path: join(pasta, "04-13-tracer-1280.png"), fullPage: true });
    }
    await page.setViewportSize({ width: 390, height: 844 });
    const gatilho = mapa.getByRole("button", { name: /Mapa do assunto/ });
    await expect(gatilho).toBeVisible();
    await expect(gatilho).toHaveAttribute("aria-expanded", "false");
    expect((await gatilho.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(44);
    await expect(mapa.locator('[data-slot="linha-de-ligacao"]').first()).toBeHidden();
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    ).toBe(true);
    await semViolacaoSeria(page);
    if (pasta) await page.screenshot({ path: join(pasta, "04-13-tracer-390.png"), fullPage: true });
    await gatilho.click();
    await expect(gatilho).toHaveAttribute("aria-expanded", "true");
    await expect(mapa.locator('[data-slot="linha-de-ligacao"]').first()).toBeVisible();
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    ).toBe(true);
    await semViolacaoSeria(page);
    if (pasta)
      await page.screenshot({
        path: join(pasta, "04-13-tracer-390-mapa-aberto.png"),
        fullPage: true,
      });
  });

  test("controle negativo: com o Assistente desligado a mesma pergunta mostra o estado de desligado, sem Citação nem Mapa", async ({
    page,
  }) => {
    await desligarAssistenteDeTeste();
    await entrar(page);
    await page.goto("/assistente");
    await perguntar(page, PERGUNTA);
    await expect(page.getByText("O Assistente está desligado")).toBeVisible();
    await expect(mapaDoAssunto(page)).toHaveCount(0);
    await expect(page.locator('[data-slot="citacao-do-assistente"]')).toHaveCount(0);
    await expect(page.getByRole("heading", { level: 2, name: "Resposta" })).toHaveCount(0);
    expect(page.url()).not.toContain("zangarilho");
    await semViolacaoSeria(page);
  });

  test("pergunta vazia: erro junto do campo, sem enviar", async ({ page }) => {
    await ligarAssistenteDeTeste();
    await entrar(page);
    await page.goto("/assistente");
    const campo = page.getByLabel("Sua pergunta");
    await esperarHidratado(campo);
    await campo.fill("   ");
    await page.getByRole("button", { name: "Perguntar" }).click();
    await expect(page.getByText("Escreva uma pergunta.")).toBeVisible();
    await expect(campo).toBeFocused();
    await expect(
      page.getByRole("status").filter({ hasText: "Procurando nas Fontes…" }),
    ).toHaveCount(0);
  });
});

// `escrever` fica importado para quem precisar zerar o livro de uso entre execuções em banco reaproveitado.
void escrever;
