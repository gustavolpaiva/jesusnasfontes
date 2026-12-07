import { createHash } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import AxeBuilder from "@axe-core/playwright";
import { expect, type Locator, type Page, test } from "@playwright/test";
import {
  HASH_DO_CONSENTIMENTO,
  VERSAO_DO_CONSENTIMENTO,
} from "../../../src/modules/assistente/texto-de-consentimento";
import {
  desligarAssistenteDeTeste,
  escreverNoDescartavel,
  ligarAssistenteDeTeste,
  soltarOEstadoDoAssistente,
  tomarOEstadoDoAssistente,
} from "../../support/assistente-ligado";
import { aprovarPelaFuncao } from "../../support/citacao-e2e";
import { esperarHidratado } from "../../support/hidratacao";
import { contar, convidarParaTeste, emailDeTeste, entrarPorLink } from "../../support/login-e2e";

// O layout da conversa por largura (plano 04-24b; ASST-05, D-21, D-22; UI-SPEC "Layout de /assistente"; T-04-129). O Estudante pergunta UMA vez
// e a mesma página respondida é medida em seis larguras (1280, 1024, 1023, 768, 390 e 360 px, por `setViewportSize`): de 1024 px em diante a
// resposta e o Mapa ficam LADO A LADO (o Mapa à direita, sem gatilho e aberto), abaixo disso ficam EMPILHADOS e o Mapa nasce FECHADO atrás do
// gatilho "Mapa do assunto", que abre com Enter e com Espaço sem tirar o foco dele. Nenhuma largura rola na horizontal. O desenho do Mapa nunca é
// montado sem ação (a lista é a via garantida). Os critérios estão escritos em `.planning/phases/04-assistente/visual/04-24-leitura.md`, ANTES
// das capturas; com `JNF_CAPTURAS_DIR` a spec grava uma captura por largura (`04-24-layout-<largura>.png`).
//
// O provedor é o HTTP fictício em 127.0.0.1 (G10). A Fonte é a MESMA do `tracer.spec.ts` (mesmos identificadores, `on conflict do nothing`): as
// duas specs compartilham as linhas semeadas e uma não desfaz a outra. Só o projeto `computador` roda (o WebKit fica NÃO EXERCIDO e dois
// projetos religariam o mesmo interruptor); as larguras de celular são emulação de largura no Chromium.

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
const PERGUNTA = "O que é o zangarilho do percurso?";
const MARCACAO = '<b id="marca-do-assistente">with markup</b>';

// 1024 é o ponto do `lg:` do Tailwind (64 rem) e o do cabeçalho: 1023 é a última largura de pilha.
const LARGURAS_LADO_A_LADO = [1280, 1024] as const;
const LARGURAS_EMPILHADAS = [1023, 768, 390, 360] as const;

async function semearAFonte(): Promise<void> {
  const { default: pg } = await import("pg");
  const c = new pg.Client({ connectionString: process.env.DATABASE_URL_OWNER });
  await c.connect();
  try {
    // A mesma trava do e2e do Mapa e do tracer: duas execuções que aprovam Citação ao mesmo tempo se serializam.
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
  const email = emailDeTeste("assistente-layout");
  await convidarParaTeste(email);
  // O aceite do aviso do próprio Assistente da versão e do hash atuais (plano 04-22: sem ele a pergunta devolve o estado `consentimento`, sem
  // resposta e sem Mapa). Direto no banco da execução, como `consentirParaTeste` faz com o aviso da plataforma.
  await escreverNoDescartavel(
    `insert into privado.assistente_consentimento (estudante_id, versao, texto_hash)
     select id, $2, $3 from auth."user" where email = $1
     on conflict do nothing`,
    [email.toLowerCase(), VERSAO_DO_CONSENTIMENTO, HASH_DO_CONSENTIMENTO],
  );
  await entrarPorLink(page, email);
}

async function perguntarEEsperarAResposta(page: Page): Promise<void> {
  await page.goto("/assistente");
  const campo = page.getByLabel("Sua pergunta");
  await esperarHidratado(campo);
  await campo.fill(PERGUNTA);
  await page.getByRole("button", { name: "Perguntar" }).click();
  await expect(page.getByRole("heading", { level: 2, name: "Resposta" })).toBeVisible();
}

const mapaDoAssunto = (page: Page) => page.locator('[data-slot="mapa-do-assistente"]');
const respostaDaConversa = (page: Page) => page.locator('[data-slot="resposta-do-assistente"]');
const gatilhoDoMapa = (page: Page) =>
  mapaDoAssunto(page).getByRole("button", { name: /Mapa do assunto/ });
const linhaDoMapa = (page: Page) =>
  mapaDoAssunto(page).locator('[data-slot="linha-de-ligacao"]').first();
const tituloDoMapa = (page: Page) =>
  mapaDoAssunto(page).getByRole("heading", { level: 2, name: /Mapa do assunto/ });
const tituloDaResposta = (page: Page) => page.getByRole("heading", { level: 2, name: "Resposta" });

type Caixa = { x: number; y: number; width: number; height: number };
async function caixaDe(alvo: Locator): Promise<Caixa> {
  const caixa = await alvo.boundingBox();
  if (!caixa) throw new Error("elemento sem caixa (não renderizado?)");
  return caixa;
}

async function semRolagemHorizontal(page: Page): Promise<boolean> {
  return page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
}

/** Mede a largura que passa do viewport: 0 quando nada passa (a falha lista o excesso, não só "falso"). */
async function excessoNaHorizontal(page: Page): Promise<number> {
  return page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
}

async function semViolacaoSeria(page: Page): Promise<void> {
  const { violations } = await new AxeBuilder({ page }).analyze();
  expect(violations.filter((v) => v.impact === "serious" || v.impact === "critical")).toEqual([]);
}

async function mudarLargura(page: Page, largura: number): Promise<void> {
  await page.setViewportSize({ width: largura, height: 800 });
  // O CSS responde na hora, mas o navegador só entrega a caixa nova depois do reflow: espera a largura da janela valer.
  await expect.poll(() => page.evaluate(() => window.innerWidth)).toBe(largura);
}

async function capturar(page: Page, largura: number, sufixo = ""): Promise<void> {
  const pasta = process.env.JNF_CAPTURAS_DIR;
  if (!pasta) return;
  mkdirSync(pasta, { recursive: true });
  await page.screenshot({
    path: join(pasta, `04-24-layout-${largura}${sufixo}.png`),
    fullPage: true,
  });
}

/** L1 e L6: sem rolagem horizontal, `h1` único, botão "Perguntar" de pelo menos 44 px e a pergunta fora da URL. */
async function criteriosComuns(page: Page, largura: number): Promise<void> {
  expect(await excessoNaHorizontal(page), `rolagem horizontal a ${largura} px`).toBeLessThanOrEqual(
    0,
  );
  expect(await semRolagemHorizontal(page)).toBe(true);
  await expect(page.getByRole("heading", { level: 1 })).toHaveCount(1);
  const botao = await caixaDe(page.getByRole("button", { name: "Perguntar" }));
  expect(botao.height).toBeGreaterThanOrEqual(44);
  expect(page.url()).not.toContain("zangarilho");
  expect(new URL(page.url()).search).toBe("");
}

test.describe.configure({ mode: "serial", timeout: 180_000 });

test.describe("assistente layout por largura", () => {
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

  test("lado a lado a partir de 1024 px e pilha com o Mapa fechado abaixo, em seis larguras, sem rolagem horizontal", async ({
    page,
  }) => {
    const externas: string[] = [];
    page.on("request", (r) => {
      const url = new URL(r.url());
      if (!["localhost", "127.0.0.1"].includes(url.hostname) && !/^(data|blob):/.test(r.url()))
        externas.push(url.hostname);
    });
    await entrar(page);
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto("/assistente");
    // Antes de perguntar não há resposta nem Mapa, em nenhuma largura.
    await expect(mapaDoAssunto(page)).toHaveCount(0);
    await perguntarEEsperarAResposta(page);
    await expect(mapaDoAssunto(page)).toBeVisible();
    await expect(page.getByLabel("Sua pergunta")).toHaveValue("");

    for (const largura of LARGURAS_LADO_A_LADO) {
      await test.step(`${largura} px: lado a lado, Mapa aberto à direita e sem gatilho`, async () => {
        await mudarLargura(page, largura);
        await criteriosComuns(page, largura);
        await expect(tituloDaResposta(page)).toBeVisible();
        const resposta = await caixaDe(respostaDaConversa(page));
        const mapa = await caixaDe(mapaDoAssunto(page));
        // L2: o Mapa à direita da resposta, sem sobreposição, e os dois títulos ao mesmo nível.
        expect(mapa.x, `Mapa à direita da resposta a ${largura} px`).toBeGreaterThanOrEqual(
          resposta.x + resposta.width,
        );
        const desnivel = Math.abs(
          (await caixaDe(tituloDoMapa(page))).y - (await caixaDe(tituloDaResposta(page))).y,
        );
        test.info().annotations.push({
          type: `desnivel-dos-titulos-${largura}-px`,
          description: `${desnivel}`,
        });
        expect(desnivel).toBeLessThanOrEqual(4);
        // L7: a coluna da resposta tem largura utilizável e nada dela passa da borda da janela.
        expect(resposta.width).toBeGreaterThanOrEqual(320);
        expect(resposta.x + resposta.width).toBeLessThanOrEqual(largura);
        expect(mapa.x + mapa.width).toBeLessThanOrEqual(largura);
        // L4: sem gatilho (altura 0 = `display: none`) e o conteúdo visível sem ação. O mesmo localizador mede 44 px ou mais abaixo de 1024 px.
        await expect(gatilhoDoMapa(page)).toBeHidden();
        await expect(linhaDoMapa(page)).toBeVisible();
        await expect(linhaDoMapa(page)).toContainText("João 3:16");
        // O desenho nunca é montado sem pedido (T-04-129).
        await expect(page.locator('[data-slot="visao-desenho"]')).toHaveCount(0);
        await capturar(page, largura);
      });
    }

    // A fronteira: a mesma página, trocando só a largura, passa de grade a pilha (L2 e L3 se invertem entre 1024 e 1023).
    for (const largura of LARGURAS_EMPILHADAS) {
      await test.step(`${largura} px: pilha, Mapa depois da resposta e FECHADO`, async () => {
        await mudarLargura(page, largura);
        await criteriosComuns(page, largura);
        const resposta = await caixaDe(respostaDaConversa(page));
        const mapa = await caixaDe(mapaDoAssunto(page));
        // L3: o Mapa começa abaixo do fim da resposta (pilha).
        expect(mapa.y, `Mapa abaixo da resposta a ${largura} px`).toBeGreaterThanOrEqual(
          resposta.y + resposta.height,
        );
        // L5: o gatilho existe, tem o nome do Mapa, está fechado, tem 44 px ou mais e esconde a lista.
        const gatilho = gatilhoDoMapa(page);
        await expect(gatilho).toBeVisible();
        await expect(gatilho).toHaveAttribute("aria-expanded", "false");
        expect((await caixaDe(gatilho)).height).toBeGreaterThanOrEqual(44);
        await expect(linhaDoMapa(page)).toBeHidden();
        // Margens: o conteúdo respeita a margem lateral do viewport (nada colado na borda).
        expect(resposta.x).toBeGreaterThanOrEqual(16);
        expect(resposta.x + resposta.width).toBeLessThanOrEqual(largura - 16);
        expect(mapa.x + mapa.width).toBeLessThanOrEqual(largura);
        // V3: a 768 px o texto corrido segue a coluna de leitura (não estica a largura toda).
        if (largura === 768) expect(resposta.width).toBeLessThan(768 - 96);
        await capturar(page, largura);
      });
    }

    await test.step("axe: lado a lado (1280) e pilha fechada e aberta (390)", async () => {
      await mudarLargura(page, 1280);
      await semViolacaoSeria(page);
      await mudarLargura(page, 390);
      await semViolacaoSeria(page);
      await gatilhoDoMapa(page).click();
      await expect(gatilhoDoMapa(page)).toHaveAttribute("aria-expanded", "true");
      await expect(linhaDoMapa(page)).toBeVisible();
      expect(await excessoNaHorizontal(page)).toBeLessThanOrEqual(0);
      await semViolacaoSeria(page);
      await capturar(page, 390, "-mapa-aberto");
      // Fecha de novo para a próxima etapa partir do estado de fábrica.
      await gatilhoDoMapa(page).click();
      await expect(gatilhoDoMapa(page)).toHaveAttribute("aria-expanded", "false");
    });

    expect(externas).toEqual([]);
  });

  test("abaixo de 1024 px o gatilho abre com Enter e com Espaço sem perder o foco", async ({
    page,
  }) => {
    await entrar(page);
    await page.setViewportSize({ width: 1023, height: 800 });
    await perguntarEEsperarAResposta(page);
    const gatilho = gatilhoDoMapa(page);
    await expect(gatilho).toBeVisible();
    await expect(gatilho).toHaveAttribute("aria-expanded", "false");
    // K1: o gatilho recebe o foco pela ordem do teclado (do título "Resposta", que tem o foco programático, em Tab até ele).
    for (let i = 0; i < 40 && !(await gatilho.evaluate((el) => el === document.activeElement)); i++)
      await page.keyboard.press("Tab");
    await expect(gatilho).toBeFocused();
    const contorno = await gatilho.evaluate((el) => getComputedStyle(el).outlineStyle);
    expect(contorno).not.toBe("none");
    // K2: Enter abre; o foco fica no gatilho.
    await page.keyboard.press("Enter");
    await expect(gatilho).toHaveAttribute("aria-expanded", "true");
    await expect(linhaDoMapa(page)).toBeVisible();
    await expect(gatilho).toBeFocused();
    // K4: aberto, a lista é a visão inicial; o desenho não foi montado.
    await expect(page.locator('[data-slot="visao-desenho"]')).toHaveCount(0);
    // K3: Espaço fecha e de novo abre; o foco não sai do gatilho.
    await page.keyboard.press("Space");
    await expect(gatilho).toHaveAttribute("aria-expanded", "false");
    await expect(linhaDoMapa(page)).toBeHidden();
    await expect(gatilho).toBeFocused();
    await page.keyboard.press("Space");
    await expect(gatilho).toHaveAttribute("aria-expanded", "true");
    await expect(linhaDoMapa(page)).toBeVisible();
    await expect(gatilho).toBeFocused();
    expect(await excessoNaHorizontal(page)).toBeLessThanOrEqual(0);
  });
});
