import { execSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { expect as esperar, type Locator, type Page, test } from "@playwright/test";
import { FILA } from "../../../src/modules/mapa/textos";
import { esperarHidratado } from "../../support/hidratacao";
import { entrarComoAdmin } from "../../support/login-admin-e2e";
import { ELEMENTOS } from "../../support/mapa-semente";

// Conferência de FORMA e de LARGURA da fila de revisão do Mapa (plano 03-48; rule `visual-verification-gate`; G7 e G9).
//
// CRITÉRIO, escrito ANTES de olhar (cópia de `.planning/phases/03-mapa/visual/03-48-criterio.md`):
//  1. cinco estados distintos pela forma (estilo computado do chip de estado): Pendente tracejado e sem ícone; Confirmada sólido com
//     `check`; Corrigida sólido com `check`; Removida tracejado com `x`; e a visibilidade "Aparece para os Estudantes" sólida contra
//     "Só na fila, os Estudantes não veem" tracejada;
//  2. alvos: os três botões do item com pelo menos 44 px; o gatilho com pelo menos 56 px; "Salvar correção" com pelo menos 48 px;
//     "Cancelar correção", "Buscar Tema" e cada opção de Tema com pelo menos 44 px; no diálogo, "Remover ligação" com pelo menos 48 px
//     e "Cancelar" com pelo menos 44 px; o link "Abrir a Passagem" com 44 px;
//  3. sem rolagem horizontal em 320, 360, 390 e 1280 px, com um item aberto e o formulário de correção aberto;
//  4. a uma passada, no primeiro clique: um clique abre o item e um clique abre o formulário;
//  5. sem texto cortado com o formulário aberto;
//  6. único primário: com o formulário aberto, só "Salvar correção" tem o fundo do primário.
// As medições rodam sempre; as capturas e o JSON só com `VISUAL_DIR` e só no projeto `computador`:
//   VISUAL_DIR=<pasta> pnpm test:e2e -- --grep "mapa fila visual" --workers=1 --project=computador
// A leitura a olho das capturas NÃO é deste arquivo: ele mede e grava.
test.skip(
  !!process.env.E2E_CONTEUDO_DIR?.includes("conteudo-minimo"),
  "usa o texto real dos evangelhos: rode sem E2E_CONTEUDO_DIR",
);

test.describe.configure({ mode: "default", timeout: 300_000 });
const expect = esperar.configure({ timeout: 30000 });

const FILA_URL = "/admin/mapa/revisao";
const LARGURAS = [320, 360, 390, 1280] as const;
const PASTA = process.env.VISUAL_DIR;

type Situacao =
  | "pendente-aparece"
  | "pendente-so-na-fila"
  | "confirmada"
  | "corrigida"
  | "removida";
const SITUACOES: readonly Situacao[] = [
  "pendente-aparece",
  "pendente-so-na-fila",
  "confirmada",
  "corrigida",
  "removida",
];

let projeto = "";
const ids = new Map<Situacao, string>();

// Cinco Ligações próprias, uma por situação, em Mateus 22 (computador) ou 23 (celular): repetível e seguro entre os dois projetos.
// biome-ignore lint/correctness/noEmptyPattern: o Playwright exige o padrão de desestruturação no primeiro argumento
test.beforeAll(async ({}, info) => {
  projeto = info.project.name;
  const { default: pg } = await import("pg");
  const c = new pg.Client({ connectionString: process.env.DATABASE_URL_OWNER });
  await c.connect();
  try {
    const capitulo = projeto === "celular" ? 23 : 22;
    for (const [i, situacao] of SITUACOES.entries()) {
      const estado = situacao.startsWith("pendente") ? "nao_revisada" : situacao;
      const exibir = !(situacao === "pendente-so-na-fila" || situacao === "removida");
      const inicio = 40_000_000 + capitulo * 1000 + i + 1;
      const r = await c.query<{ id: string }>(
        `insert into acervo.mapa_ligacao
           (tipo, a_inicio, a_fim, b_tipo, b_id, origem, conjunto_ou_metodo, versao_do_dado, estado_revisao, revisado_em,
            valor_anterior, exibir, chave_natural)
         values ('tema', $1::int, $1::int, 'tema', '${ELEMENTOS.temas.fila.id}', 'inferida', 'tema-dois-modelos', 'teste', $2,
                 case when $2 = 'nao_revisada' then null else now() end,
                 case when $2 = 'corrigida' then '{"b_id":"teste-tema-confianca"}'::jsonb else null end, $3::boolean, $4)
         on conflict (chave_natural) do update set
           estado_revisao = excluded.estado_revisao, revisado_em = excluded.revisado_em,
           valor_anterior = excluded.valor_anterior, exibir = excluded.exibir, b_id = excluded.b_id
         returning id`,
        [inicio, estado, exibir, `e2e-fila-visual-${projeto}-${situacao}`],
      );
      ids.set(situacao, (r.rows[0] as { id: string }).id);
    }
  } finally {
    await c.end();
  }
});

type Linha = { largura: number; criterio: string; ok: boolean; medida: string };
const linhas: Linha[] = [];
function registrar(largura: number, criterio: string, ok: boolean, medida: string) {
  linhas.push({ largura, criterio, ok, medida });
}

const item = (page: Page, s: Situacao) => page.locator(`[data-ligacao="${ids.get(s)}"]`);
const altura = async (l: Locator) => (await l.boundingBox())?.height ?? 0;

function carga(): string {
  try {
    return execSync("uptime", { encoding: "utf8" }).trim();
  } catch {
    return "uptime indisponível";
  }
}

/** Esconde as outras Ligações da lista (só para a captura caber numa tela; as medições já foram feitas). */
async function soAsCinco(page: Page): Promise<void> {
  const meus = [...ids.values()];
  await page.evaluate((lista) => {
    for (const el of Array.from(document.querySelectorAll<HTMLElement>("[data-ligacao]"))) {
      if (!lista.includes(el.getAttribute("data-ligacao") ?? "")) el.style.display = "none";
    }
  }, meus);
}

async function capturar(page: Page, nome: string, completa = true): Promise<void> {
  if (!PASTA || projeto !== "computador") return;
  mkdirSync(PASTA, { recursive: true });
  await page.screenshot({ path: path.join(PASTA, `03-48-${nome}.png`), fullPage: completa });
}

test.describe("mapa fila visual", () => {
  test("mapa fila visual: forma dos estados, alvos, largura e primeiro clique, em 320, 360, 390 e 1280 px", async ({
    page,
  }) => {
    const cargaAntes = carga();
    await entrarComoAdmin(page, `mapa-fila-visual-${projeto}`);

    for (const largura of LARGURAS) {
      await page.setViewportSize({ width: largura, height: 900 });
      await page.goto(`${FILA_URL}?estado=todas&ate=200`);
      await expect(page.getByRole("heading", { level: 1, name: FILA.titulo })).toBeVisible();
      for (const s of SITUACOES) await expect(item(page, s)).toHaveCount(1);

      // 1. Cinco estados e as duas visibilidades, pela forma.
      const forma = async (s: Situacao) =>
        item(page, s).evaluate((el) => {
          const chip = el.querySelector<HTMLElement>('[data-slot="chip-estado"]');
          const visib = el.querySelector<HTMLElement>('[data-slot="visibilidade-da-ligacao"]');
          const svg = chip?.querySelector("svg");
          return {
            chipTexto: (chip?.textContent ?? "").trim(),
            chipBorda: chip ? getComputedStyle(chip).borderTopStyle : "",
            icone: svg ? (svg.getAttribute("class") ?? "") : "",
            visibTexto: (visib?.textContent ?? "").trim(),
            visibBorda: visib ? getComputedStyle(visib).borderTopStyle : "",
          };
        });
      const f = {
        pa: await forma("pendente-aparece"),
        ps: await forma("pendente-so-na-fila"),
        c: await forma("confirmada"),
        k: await forma("corrigida"),
        r: await forma("removida"),
      };
      const estadosOk =
        f.pa.chipTexto === FILA.estados.pendente &&
        f.pa.chipBorda === "dashed" &&
        f.pa.icone === "" &&
        /^Confirmada em \d{2}\/\d{2}\/\d{4}$/.test(f.c.chipTexto) &&
        f.c.chipBorda === "solid" &&
        /lucide-check/.test(f.c.icone) &&
        /^Corrigida em \d{2}\/\d{2}\/\d{4}$/.test(f.k.chipTexto) &&
        f.k.chipBorda === "solid" &&
        /lucide-check/.test(f.k.icone) &&
        /^Removida em \d{2}\/\d{2}\/\d{4}$/.test(f.r.chipTexto) &&
        f.r.chipBorda === "dashed" &&
        /lucide-x/.test(f.r.icone);
      registrar(
        largura,
        "1 cinco estados pela forma",
        estadosOk,
        `pendente=${f.pa.chipBorda}/${f.pa.icone || "sem-icone"} confirmada=${f.c.chipBorda}/${/lucide-check/.test(f.c.icone) ? "check" : f.c.icone} corrigida=${f.k.chipBorda}/${/lucide-check/.test(f.k.icone) ? "check" : f.k.icone} removida=${f.r.chipBorda}/${/lucide-x/.test(f.r.icone) ? "x" : f.r.icone}`,
      );
      const visibOk =
        f.pa.visibTexto === FILA.visibilidade.aparece &&
        f.pa.visibBorda === "solid" &&
        f.ps.visibTexto === FILA.visibilidade.soNaFila &&
        f.ps.visibBorda === "dashed";
      registrar(
        largura,
        "1 visibilidade sólida contra tracejada",
        visibOk,
        `aparece=${f.pa.visibBorda} so-na-fila=${f.ps.visibBorda}`,
      );

      // As capturas dos estados (fechados) e a escala de cinza: os cinco casos se leem sem cor.
      await soAsCinco(page);
      await capturar(page, `estados-${largura}`);
      if (PASTA && projeto === "computador") {
        const cinza = await page.addStyleTag({ content: "html{filter:grayscale(1)}" });
        await capturar(page, `estados-${largura}-cinza`);
        await cinza.evaluate((e) => (e as HTMLElement).remove());
      }

      // 4. Primeiro clique: UM clique abre o item e UM clique abre o formulário.
      const alvo = item(page, "pendente-aparece");
      const gatilho = alvo.locator('[data-slot="fila-gatilho"]');
      await esperarHidratado(gatilho);
      const alturaDoGatilho = await altura(gatilho);
      await gatilho.click();
      const abriu = (await gatilho.getAttribute("aria-expanded")) === "true";
      await expect(alvo.locator('[data-slot="fila-conteudo"]')).toBeVisible();
      // Espera a animação de altura do acordeão (o clique no meio dela, sob carga, pode se perder).
      await alvo.evaluate((el) =>
        Promise.all(
          el.getAnimations({ subtree: true }).map((a) => a.finished.catch(() => undefined)),
        ),
      );
      const conteudo = alvo.locator('[data-slot="fila-conteudo"]');
      const corrigir = conteudo.getByRole("button", { name: FILA.acoes.corrigir });
      await esperarHidratado(corrigir);
      // 2. Alvos dos botões do item (medidos com o item aberto e antes de abrir o formulário).
      const confirmar = conteudo.getByRole("button", { name: FILA.acoes.confirmar });
      const remover = conteudo.getByRole("button", { name: FILA.acoes.remover });
      const abrirPassagem = conteudo.getByRole("link", { name: /Abrir a Passagem/ });
      const alturas = {
        confirmar: await altura(confirmar),
        corrigir: await altura(corrigir),
        remover: await altura(remover),
        passagem: await altura(abrirPassagem),
      };
      await corrigir.click();
      const formulario = alvo.locator('[data-slot="formulario-de-correcao"]');
      await expect(formulario).toBeVisible();
      const abriuForm = (await corrigir.getAttribute("aria-expanded")) === "true";
      registrar(
        largura,
        "4 primeiro clique abre o item e o formulário",
        abriu && abriuForm,
        `item=${abriu} formulario=${abriuForm}`,
      );
      registrar(
        largura,
        "2 alvo do gatilho de 56 px",
        alturaDoGatilho >= 55.5,
        `gatilho=${alturaDoGatilho.toFixed(1)}px`,
      );
      registrar(
        largura,
        "2 alvos dos três botões e do link da Passagem de 44 px",
        Object.values(alturas).every((h) => h >= 43.5),
        JSON.stringify(
          Object.fromEntries(Object.entries(alturas).map(([k, v]) => [k, +v.toFixed(1)])),
        ),
      );

      // 2. Alvos do formulário aberto.
      const salvar = formulario.getByRole("button", { name: FILA.acoes.salvarCorrecao });
      const cancelarForm = formulario.getByRole("button", { name: FILA.acoes.cancelarCorrecao });
      const campo = formulario.getByLabel(FILA.correcao.buscarTema);
      const opcoes = formulario.locator('[data-slot="tema-opcao"]');
      const quantas = await opcoes.count();
      const alturasDasOpcoes = await opcoes.evaluateAll((els) =>
        els.map((e) => e.getBoundingClientRect().height),
      );
      const aForm = {
        salvar: await altura(salvar),
        cancelar: await altura(cancelarForm),
        campo: await altura(campo),
        opcaoMenor: Math.min(...alturasDasOpcoes),
      };
      registrar(
        largura,
        "2 alvos do formulário (salvar 48, resto 44) e oito opções",
        aForm.salvar >= 47.5 &&
          aForm.cancelar >= 43.5 &&
          aForm.campo >= 43.5 &&
          quantas === 8 &&
          aForm.opcaoMenor >= 43.5,
        `${JSON.stringify(Object.fromEntries(Object.entries(aForm).map(([k, v]) => [k, +v.toFixed(1)])))} opcoes=${quantas}`,
      );

      // 3. Sem rolagem horizontal com item e formulário abertos.
      const sobra = await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      );
      registrar(largura, "3 sem rolagem horizontal", sobra <= 0, `sobra=${sobra}px`);

      // 5. Sem texto cortado.
      const cortados = await page.evaluate(() =>
        Array.from(document.querySelectorAll<HTMLElement>("main *"))
          .filter((e) => {
            const css = getComputedStyle(e);
            return (
              e.scrollWidth > e.clientWidth + 1 &&
              css.display !== "inline" &&
              !e.classList.contains("sr-only") &&
              css.overflowX !== "auto" &&
              css.overflowX !== "scroll" &&
              e.offsetParent !== null &&
              e.closest("[data-ligacao]")?.getAttribute("style")?.includes("display: none") !== true
            );
          })
          .map(
            (e) =>
              `${e.tagName.toLowerCase()}[${e.dataset.slot ?? ""}] ${e.scrollWidth}>${e.clientWidth}`,
          ),
      );
      registrar(
        largura,
        "5 sem texto cortado",
        cortados.length === 0,
        cortados.length === 0 ? "nenhum" : cortados.join("; "),
      );

      // 6. Único primário: o fundo do "Salvar correção" não se repete em nenhum outro botão ou link visível do `main`.
      const primarios = await page.evaluate(() => {
        const fundoDe = (e: Element) => getComputedStyle(e).backgroundColor;
        const base = fundoDe(document.querySelector('[data-slot="salvar-correcao"]') as Element);
        return Array.from(document.querySelectorAll<HTMLElement>("main button, main a"))
          .filter((e) => e.offsetParent !== null && fundoDe(e) === base)
          .map((e) => (e.textContent ?? "").trim());
      });
      registrar(
        largura,
        "6 único primário",
        primarios.length === 1 && primarios[0] === FILA.acoes.salvarCorrecao,
        JSON.stringify(primarios),
      );

      // Capturas: o formulário aberto, o diálogo de remoção e o erro de servidor forçado.
      await soAsCinco(page);
      await capturar(page, `formulario-${largura}`);
      await cancelarForm.click();
      await expect(formulario).toHaveCount(0);

      await remover.click();
      const dialogo = page.getByRole("alertdialog");
      await expect(dialogo).toBeVisible();
      const alturasDoDialogo = {
        remover: await altura(dialogo.getByRole("button", { name: FILA.dialogoDeRemocao.remover })),
        cancelar: await altura(
          dialogo.getByRole("button", { name: FILA.dialogoDeRemocao.cancelar }),
        ),
      };
      registrar(
        largura,
        "2 alvos do diálogo (remover 48, cancelar 44)",
        alturasDoDialogo.remover >= 47.5 && alturasDoDialogo.cancelar >= 43.5,
        JSON.stringify(
          Object.fromEntries(Object.entries(alturasDoDialogo).map(([k, v]) => [k, +v.toFixed(1)])),
        ),
      );
      const sobraDoDialogo = await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      );
      registrar(
        largura,
        "3 sem rolagem horizontal com o diálogo",
        sobraDoDialogo <= 0,
        `sobra=${sobraDoDialogo}px`,
      );
      // Espera a animação de abertura do diálogo e do fundo (fade de 200 ms): capturada no meio, a lista aparecia por baixo de um diálogo
      // semitransparente (03-48-dialogo-390, lido em 30/11/2026). Só as animações finitas: uma infinita nunca termina.
      await page.evaluate(() =>
        Promise.all(
          document
            .getAnimations()
            .filter((a) => a.effect?.getComputedTiming().iterations !== Number.POSITIVE_INFINITY)
            .map((a) => a.finished.catch(() => undefined)),
        ),
      );
      await capturar(page, `dialogo-${largura}`, false);
      await page.keyboard.press("Escape");
      await expect(dialogo).toHaveCount(0);

      // O erro de servidor forçado (resposta 500 à Server Action), sem escrever nada.
      const padrao = "**/admin/mapa/revisao**";
      await page.route(padrao, async (rota) => {
        const r = rota.request();
        if (r.method() === "POST" && r.headers()["next-action"]) {
          await rota.fulfill({ status: 500, contentType: "text/plain", body: "falha forçada" });
          return;
        }
        await rota.continue();
      });
      await confirmar.click();
      const erro = alvo.locator('[data-slot="erro-da-revisao"]');
      await expect(erro).toBeVisible();
      const sobraDoErro = await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      );
      registrar(
        largura,
        "3 sem rolagem horizontal com o erro",
        sobraDoErro <= 0,
        `sobra=${sobraDoErro}px`,
      );
      await soAsCinco(page);
      await capturar(page, `erro-${largura}`);
      await page.unroute(padrao);
    }

    const cargaDepois = carga();
    if (PASTA && projeto === "computador") {
      writeFileSync(
        path.join(PASTA, "03-48-medicoes.json"),
        `${JSON.stringify({ cargaAntes, cargaDepois, linhas }, null, 2)}\n`,
      );
    }
    test.info().annotations.push({
      type: "carga (G9)",
      description: `antes: ${cargaAntes} | depois: ${cargaDepois}`,
    });
    const falhas = linhas.filter((l) => !l.ok);
    expect(falhas, JSON.stringify(falhas, null, 2)).toEqual([]);
  });
});
