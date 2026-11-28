import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { expect as esperar, type Page, test } from "@playwright/test";
import { ESTUDO_DA_VARREDURA, semearCitacoesDaVarredura } from "../../support/citacao-e2e";
import { esperarEstudoAssentado, usarVozImediata } from "../../support/estudo-assentado";
import { estadoDaFala, instalarFalaFalsa, VOZ_PT_BR } from "../../support/fala-falsa";
import { semearFichas } from "../../support/ficha-e2e";
import { esperarHidratado } from "../../support/hidratacao";
import { convidarParaTeste, emailDeTeste, entrarPorLink } from "../../support/login-e2e";
import { semearRevisadaIaDaVarredura } from "../../support/revisada-ia-e2e";

// Conferência RENDERIZADA do estado "publicada como revisada por IA" (plano 02-28, D-25; rule `visual-verification-gate`).
// Roda só com `VISUAL_DIR` (pasta das capturas e das medições). O critério (a a i) está escrito ANTES de olhar em
// `.planning/phases/02-acervo/visual/28-revisada-por-ia.md`; este arquivo só o mede.
//   VISUAL_DIR=<pasta> pnpm test:e2e tests/e2e/acervo/revisada-por-ia-visual.spec.ts

const PASTA = process.env.VISUAL_DIR;
test.skip(!PASTA, "conferência visual só com VISUAL_DIR");
test.describe.configure({ mode: "default" });
const expect = esperar.configure({ timeout: 15_000 });

const ROTULO = "Proposto e revisado por IA (dois modelos), não conferido no livro";
// Os projetos da conferência: as larguras de varredura (marcadas @varredura) e o celular de 390 claro (WebKit, sem a marca).
const VARREDURA = new Set([
  "varredura-320-claro",
  "varredura-320-escuro",
  "varredura-390-escuro",
  "varredura-1280-claro",
  "varredura-1280-escuro",
]);

type Linha = { criterio: string; ok: boolean; medida: string };
type Rgb = [number, number, number];

// Ruído preexistente, FORA do escopo deste plano: o Caderno põe `caret-color` no `textarea` antes de hidratar, e o campo de busca da lista
// (`CampoBuscaAcervo`, nenhum arquivo dele foi tocado) acusa atributo diferente na hidratação. Só estes dois são descartados.
const RUIDO_DO_CADERNO = /anotacao-campo|CampoBuscaAcervo/;
const NAO_PODE_APARECER =
  /hydrat|validateDOMNesting|cannot be a descendant|cannot contain|did not match/i;

function luminancia(rgb: Rgb): number {
  const lin = rgb.map((v) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * (lin[0] ?? 0) + 0.7152 * (lin[1] ?? 0) + 0.0722 * (lin[2] ?? 0);
}
const emCinza = (rgb: Rgb): Rgb => {
  const g = 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2];
  return [g, g, g];
};
function contrasteEmCinza(a: Rgb, b: Rgb): number {
  const [la, lb] = [luminancia(emCinza(a)), luminancia(emCinza(b))];
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}
function lerRgb(css: string): Rgb {
  const m = /rgba?\((\d+(?:\.\d+)?),\s*(\d+(?:\.\d+)?),\s*(\d+(?:\.\d+)?)/.exec(css);
  if (!m) throw new Error(`cor ilegível: ${css}`);
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}

function vigiarConsole(page: Page): string[] {
  const avisos: string[] = [];
  page.on("console", (m) => {
    if (NAO_PODE_APARECER.test(m.text()) && !RUIDO_DO_CADERNO.test(m.text())) avisos.push(m.text());
  });
  page.on("pageerror", (e) => {
    if (NAO_PODE_APARECER.test(e.message) && !RUIDO_DO_CADERNO.test(e.message))
      avisos.push(e.message);
  });
  return avisos;
}

const sobraHorizontal = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

/** Texto cortado dentro de `main` (ou só dentro dos blocos pedidos): conteúdo mais largo que a caixa, fora o que rola de propósito, o inline e o `sr-only`. */
function medirCortados(raiz: string): string[] {
  return Array.from(document.querySelectorAll<HTMLElement>(`${raiz} *`))
    .filter((e) => {
      const css = getComputedStyle(e);
      return (
        e.scrollWidth > e.clientWidth + 1 &&
        css.display !== "inline" &&
        !e.classList.contains("sr-only") &&
        css.overflowX !== "auto" &&
        css.overflowX !== "scroll"
      );
    })
    .map(
      (e) =>
        `${e.tagName.toLowerCase()}[${e.dataset.slot ?? ""}] ${e.scrollWidth}>${e.clientWidth}`,
    );
}

// A semeadura é UMA por processo: o banco da execução é descartável.
let semeado: Promise<{ ficha: string; estudo: string; verificada: string }> | undefined;
function semear(projeto: string) {
  semeado ??= (async () => {
    const ia = await semearRevisadaIaDaVarredura();
    const fichas = await semearFichas(`vis28-${projeto}-${process.pid}`);
    await semearCitacoesDaVarredura(fichas.slugs.completa);
    return { ...ia, verificada: fichas.slugs.completa };
  })();
  return semeado;
}

for (const passo of ["1", "5"] as const) {
  for (const marca of ["@varredura ", ""] as const) {
    test(`${marca}conferência visual do estado de IA, passo ${passo}`, async ({
      page,
      context,
      baseURL,
    }, info) => {
      test.setTimeout(420_000);
      const nome = info.project.name;
      test.skip(
        marca === "@varredura " ? !VARREDURA.has(nome) : nome !== "celular",
        "largura fora da conferência",
      );
      const resultado: Linha[] = [];
      const registrar = (criterio: string, ok: boolean, medida: string) =>
        resultado.push({ criterio, ok, medida });
      mkdirSync(PASTA as string, { recursive: true });
      const sufixo = `${nome === "celular" ? "celular-390-claro" : nome}-passo${passo}`;
      const foto = (arquivo: string, cheia = true) =>
        page.screenshot({
          path: path.join(PASTA as string, `28-${arquivo}-${sufixo}.png`),
          fullPage: cheia,
        });

      await context.addCookies([
        { name: "escala-texto", value: passo, url: baseURL ?? "http://localhost" },
      ]);
      const dados = await semear(nome);
      const console_ = vigiarConsole(page);
      await usarVozImediata(page);
      const email = emailDeTeste("visual28");
      await convidarParaTeste(email);
      await entrarPorLink(page, email);
      const largura = page.viewportSize()?.width ?? 0;

      // ── Controle positivo do medidor de rolagem ──
      await page.goto(`/acervo/${dados.ficha}`);
      const controle = await page.evaluate(() => {
        const d = document.createElement("div");
        d.style.cssText = "width:2000px;height:4px";
        document.body.append(d);
        const sobra = document.documentElement.scrollWidth - document.documentElement.clientWidth;
        d.remove();
        return sobra;
      });
      registrar(
        "controle (e): bloco de 2000 px faz a rolagem passar de 0",
        controle > 0,
        `sobra=${controle}`,
      );

      // ── (a, b, e) ficha só revisada por IA ──
      await expect(page.locator('[data-slot="rotulo-revisada-por-ia"]')).toBeVisible();
      const fichaIa = await page.evaluate(() => {
        const r = document
          .querySelector('[data-slot="rotulo-revisada-por-ia"]')
          ?.getBoundingClientRect();
        const main = document.querySelector("main")?.textContent ?? "";
        return {
          rotulo: document.querySelector('[data-slot="rotulo-revisada-por-ia"]')?.textContent ?? "",
          altura: r?.height ?? 0,
          dentro: r ? r.left >= -1 && r.right <= document.documentElement.clientWidth + 1 : false,
          verificada: /Verificad/i.test(main),
          aviso: !!document.querySelector('[data-slot="aviso-edicao-e-paginas"]'),
        };
      });
      registrar(
        "(a) ficha: rótulo exato visível, dentro da janela, com o aviso de edição e páginas",
        fichaIa.rotulo === ROTULO && fichaIa.altura > 0 && fichaIa.dentro && fichaIa.aviso,
        JSON.stringify(fichaIa),
      );
      registrar(
        "(b) ficha de IA: a palavra 'Verificad' não aparece",
        !fichaIa.verificada,
        `verificada=${fichaIa.verificada}`,
      );
      await foto("ficha-ia");
      registrar(
        "(e) ficha de IA: sem rolagem horizontal",
        (await sobraHorizontal(page)) <= 0,
        `sobra=${await sobraHorizontal(page)}`,
      );
      registrar(
        "(e) ficha de IA: nenhum texto cortado",
        (await page.evaluate(medirCortados, "main")).length === 0,
        JSON.stringify(await page.evaluate(medirCortados, "main")),
      );

      // Controle (a, b): a ficha verificada de verdade NÃO tem o rótulo e tem "Verificada em".
      await page.goto(`/acervo/${dados.verificada}`);
      await expect(page.locator('[data-slot="verificacao"]')).toBeVisible();
      const verificada = await page.evaluate(() => ({
        rotulo: document.querySelectorAll('[data-slot="rotulo-revisada-por-ia"]').length,
        verificada: /Verificada em/.test(document.querySelector("main")?.textContent ?? ""),
      }));
      registrar(
        "controle (a, b): ficha verificada sem rótulo de IA e com 'Verificada em'",
        verificada.rotulo === 0 && verificada.verificada,
        JSON.stringify(verificada),
      );
      await foto("ficha-verificada");

      // ── (a, e) lista ──
      await page.goto("/acervo");
      await expect(page.locator('[data-slot="aviso-ia-do-grupo"]')).toBeVisible();
      const lista = await page.evaluate(() => ({
        rotulo:
          document.querySelector(
            '[data-slot="aviso-ia-do-grupo"] [data-slot="rotulo-revisada-por-ia"]',
          )?.textContent ?? "",
        altura:
          document.querySelector('[data-slot="aviso-ia-do-grupo"]')?.getBoundingClientRect()
            .height ?? 0,
        linhas: document.querySelectorAll('[data-slot="linha-fonte"]').length,
        avisos: document.querySelectorAll('[data-slot="aviso-ia-do-grupo"]').length,
      }));
      registrar(
        "(a) lista: rótulo exato no cabeçalho do grupo, uma vez por grupo com ficha de IA",
        lista.rotulo === ROTULO && lista.altura > 0 && lista.avisos === 1,
        JSON.stringify(lista),
      );
      await foto("lista");
      registrar(
        "(e) lista: sem rolagem horizontal e sem texto cortado",
        (await sobraHorizontal(page)) <= 0 &&
          (await page.evaluate(medirCortados, "main")).length === 0,
        `sobra=${await sobraHorizontal(page)}`,
      );

      // ── (a, b, e) busca ──
      await page.goto("/acervo/busca");
      const buscar = page.getByRole("button", { name: "Buscar", exact: true });
      await esperarHidratado(buscar);
      await page.getByRole("searchbox", { name: "Buscar no Acervo" }).fill("inventário");
      await buscar.click();
      const resultadoDaBusca = page.locator('[data-slot="meta-revisada-por-ia"]').first();
      await expect(resultadoDaBusca).toBeVisible();
      const busca = await page.evaluate(() => {
        const r = document.querySelector('[data-slot="meta-revisada-por-ia"]');
        const item = r?.closest('[data-slot="resultado-busca"]');
        return {
          rotulo: r?.textContent ?? "",
          verificada: /Verificad/i.test(item?.textContent ?? ""),
        };
      });
      registrar(
        "(a) busca: o resultado da ficha de IA traz o rótulo exato",
        busca.rotulo.trim() === ROTULO,
        JSON.stringify(busca),
      );
      registrar(
        "(b) busca: o resultado de IA não diz 'Verificad'",
        !busca.verificada,
        `verificada=${busca.verificada}`,
      );
      await foto("busca");
      registrar(
        "(e) busca: sem rolagem horizontal e sem texto cortado",
        (await sobraHorizontal(page)) <= 0 &&
          (await page.evaluate(medirCortados, "main")).length === 0,
        `sobra=${await sobraHorizontal(page)}`,
      );

      // ── Estudo com a Citação de IA ──
      await page.goto(`/estudos/${dados.estudo}`);
      await esperarEstudoAssentado(page);
      const botao = page.locator('[data-slot="citacao-botao"]').first();
      await expect(botao).toBeVisible();
      await foto("estudo-fechado");
      const fechado = await page.evaluate(() => {
        const b = document.querySelector('[data-slot="citacao-botao"]') as HTMLElement;
        const grau = b.querySelector('[data-slot="selo-grau"]') as HTMLElement;
        const cg = getComputedStyle(grau);
        return {
          altura: b.getBoundingClientRect().height,
          origem: grau.dataset.origem,
          estilo: cg.borderTopStyle,
          largura: cg.borderTopWidth,
          cor: cg.borderTopColor,
          fundo: getComputedStyle(document.body).backgroundColor,
          palavra: grau.textContent?.trim() ?? "",
          textoVisivel: /Verificad/i.test(b.textContent ?? ""),
        };
      });
      registrar(
        "(c) botão fechado de IA: contorno tracejado de 1 px e a palavra do Grau presente",
        fechado.origem === "ia" &&
          fechado.estilo === "dashed" &&
          fechado.largura === "1px" &&
          fechado.palavra.length > 3,
        JSON.stringify(fechado),
      );
      registrar(
        "(c) contorno tracejado contra o fundo da página, em cinza: ≥ 3:1",
        contrasteEmCinza(lerRgb(fechado.cor), lerRgb(fechado.fundo)) >= 3,
        `contraste=${contrasteEmCinza(lerRgb(fechado.cor), lerRgb(fechado.fundo)).toFixed(2)}`,
      );
      registrar(
        "(b) botão fechado de IA sem a palavra 'Verificad'",
        !fechado.textoVisivel,
        `verificada=${fechado.textoVisivel}`,
      );
      registrar(
        "(d) botão fechado de IA mede pelo menos 44 px",
        fechado.altura >= 44,
        `altura=${Math.round(fechado.altura)}`,
      );
      const nomeAcessivel = await botao.evaluate((el) =>
        (el.textContent ?? "").replace(/\s+/g, " ").trim(),
      );
      registrar(
        "(d) nome acessível (texto do botão, inclusive sr-only) traz 'Proposto por IA, não conferido no livro' e termina em 'Mostrar a Citação.'",
        /Proposto por IA, não conferido no livro/.test(nomeAcessivel) &&
          /Mostrar a Citação\.$/.test(nomeAcessivel),
        nomeAcessivel,
      );
      registrar(
        "(e) Estudo fechado: sem rolagem horizontal",
        (await sobraHorizontal(page)) <= 0,
        `sobra=${await sobraHorizontal(page)}`,
      );

      // (f) teclado: Tab chega ao botão, o foco é visível, Enter e Espaço abrem e fecham, o foco fica.
      await esperarHidratado(botao);
      await botao.focus();
      const foco = await botao.evaluate((el) => {
        const c = getComputedStyle(el);
        return {
          contorno: c.outlineWidth,
          estilo: c.outlineStyle,
          ativo: document.activeElement === el,
        };
      });
      await page.keyboard.press("Enter");
      const abriuEnter = (await botao.getAttribute("aria-expanded")) === "true";
      const focadoDepois = await botao.evaluate((el) => document.activeElement === el);
      await page.keyboard.press("Enter");
      await page.keyboard.press("Space");
      const abriuEspaco = (await botao.getAttribute("aria-expanded")) === "true";
      await page.keyboard.press("Space");
      registrar(
        "(f) teclado: o botão recebe foco, Enter e Espaço abrem, e o foco fica nele",
        foco.ativo && abriuEnter && abriuEspaco && focadoDepois,
        JSON.stringify({ foco, abriuEnter, abriuEspaco, focadoDepois }),
      );
      const motor = page.context().browser()?.browserType().name();
      await page.keyboard.press("Tab");
      await page.keyboard.press("Shift+Tab");
      const comFocoVisivel =
        motor === "webkit" ||
        (await page.evaluate(() => {
          const a = document.activeElement as HTMLElement | null;
          if (!a) return false;
          const c = getComputedStyle(a);
          return (
            a.matches(":focus-visible") &&
            Number.parseFloat(c.outlineWidth) > 0 &&
            c.outlineStyle !== "none"
          );
        }));
      registrar(
        "(f) o foco por teclado tem contorno visível (WebKit: NÃO EXERCIDO, o Safari só põe botão na ordem de Tab com a opção de navegação total ligada)",
        comFocoVisivel,
        `motor=${motor} focus-visible com contorno=${comFocoVisivel}`,
      );

      // (g) painel aberto.
      const botoes = page.locator('[data-slot="citacao-botao"]');
      const n = await botoes.count();
      for (let i = 0; i < n; i++) {
        await esperarHidratado(botoes.nth(i));
        if ((await botoes.nth(i).getAttribute("aria-expanded")) !== "true")
          await botoes.nth(i).click();
      }
      await expect(page.locator('[data-slot="citacao-painel"]')).toHaveCount(n);
      // A abertura do painel dura 200 ms: a captura espera o fim dela (senão sai com o painel pela metade).
      await page.waitForTimeout(600);
      await page.evaluate(() => document.fonts.ready.then(() => undefined));
      await foto("estudo-aberto");
      const painel = await page.evaluate(() => {
        const janela = document.documentElement.clientWidth;
        const p = document.querySelector('[data-slot="citacao-painel"]') as HTMLElement;
        const b = p.parentElement
          ?.querySelector('[data-slot="citacao-botao"]')
          ?.getBoundingClientRect();
        const r = p.getBoundingClientRect();
        const rotulos = [...p.querySelectorAll('[data-slot="rotulo-revisada-por-ia"]')];
        return {
          abaixo: b ? r.top >= b.bottom - 1 : false,
          dentroDaJanela: r.right <= janela + 1 && r.left >= -1,
          rotulos: rotulos.map((x) => x.textContent),
          rotulosDentro: rotulos.every((x) => x.getBoundingClientRect().right <= r.right + 1),
          aviso: !!p.querySelector('[data-slot="aviso-edicao-e-paginas"]'),
          invalidos: p.querySelectorAll("p, div, ul, li, blockquote, h1, h2, h3").length,
          verificada: /Verificada em/.test(p.textContent ?? ""),
        };
      });
      registrar(
        "(g) painel de IA: abaixo do botão, dentro da janela, com o rótulo exato e o aviso, só elementos válidos, sem 'Verificada em'",
        painel.abaixo &&
          painel.dentroDaJanela &&
          painel.rotulos.length >= 1 &&
          painel.rotulos.every((r) => r === ROTULO) &&
          painel.rotulosDentro &&
          painel.aviso &&
          painel.invalidos === 0 &&
          !painel.verificada,
        JSON.stringify(painel),
      );
      registrar(
        "(e) Estudo aberto: sem rolagem horizontal",
        (await sobraHorizontal(page)) <= 0,
        `sobra=${await sobraHorizontal(page)}`,
      );
      // Só dentro das Citações: o bloco "Divergência entre tradições" do mesmo Estudo (duas colunas) já passa da coluna em 1280 px, sem relação com este plano.
      const corte = await page.evaluate(medirCortados, '[data-slot="citacao"]');
      registrar(
        "(e) Estudo aberto: nenhum texto cortado dentro das Citações",
        corte.length === 0,
        JSON.stringify(corte),
      );
      await page.addStyleTag({ content: "html{filter:grayscale(1)}" });
      await foto("estudo-aberto-cinza", false);
      await page.evaluate(() => {
        for (const s of document.querySelectorAll("style"))
          if (s.textContent === "html{filter:grayscale(1)}") s.remove();
      });

      // Controle (c): o selo de Grau aprovado por humano, na MESMA execução, tem contorno de 0 px.
      await page.goto(`/estudos/${ESTUDO_DA_VARREDURA}`);
      await esperarEstudoAssentado(page);
      const humano = await page.evaluate(() => {
        const g = document.querySelector(
          '[data-slot="citacao-botao"] [data-slot="selo-grau"]',
        ) as HTMLElement | null;
        if (!g) return null;
        const c = getComputedStyle(g);
        return {
          origem: g.dataset.origem,
          largura: c.borderTopWidth,
          palavra: g.textContent?.trim() ?? "",
        };
      });
      registrar(
        "controle (c): selo de Grau aprovado por humano tem contorno de 0 px e a palavra presente (distinto do de IA)",
        humano !== null &&
          humano.origem === "humano" &&
          humano.largura === "0px" &&
          humano.palavra.length > 3,
        JSON.stringify(humano),
      );
      await foto("estudo-humano");

      // (i) a voz não lê o botão, o painel nem o rótulo.
      await instalarFalaFalsa(page, { vozes: [VOZ_PT_BR] });
      await page.goto(`/estudos/${dados.estudo}`);
      await esperarEstudoAssentado(page);
      const ouvir = page.locator('[data-ouvir="estudo"] button').first();
      await esperarHidratado(ouvir);
      await ouvir.click();
      await expect(ouvir).toHaveText("Pausar");
      const fala = (await estadoDaFala(page)).enfileiradas.join(" ");
      const proibidas = [
        "Proposto",
        "Grau de certeza:",
        "Mostrar a Citação",
        "não conferido no livro",
        "Obra de Teste Revisada",
      ];
      const lidas = proibidas.filter((p) => fala.includes(p));
      registrar(
        "(i) a fala não traz o rótulo, o botão nem o painel",
        lidas.length === 0 && fala.length > 50,
        `proibidas lidas=${JSON.stringify(lidas)} fala=${fala.length} caracteres`,
      );
      await ouvir.click().catch(() => {});

      registrar(
        "(h) console sem aviso de hidratação nem de elemento inválido",
        console_.length === 0,
        JSON.stringify(console_),
      );
      writeFileSync(
        path.join(PASTA as string, `28-revisada-por-ia-${sufixo}.json`),
        JSON.stringify({ projeto: nome, largura, passo, resultado }, null, 2),
      );
      const falhas = resultado.filter((l) => !l.ok);
      expect(falhas, `critérios que falharam em ${sufixo}`).toEqual([]);
    });
  }
}
