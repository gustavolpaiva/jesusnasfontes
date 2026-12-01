import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { expect, type Locator, type Page, test } from "@playwright/test";
import { FILA } from "../../../src/modules/mapa/textos";
import { esperarHidratado } from "../../support/hidratacao";
import { entrarComoAdmin } from "../../support/login-admin-e2e";
import { ELEMENTOS } from "../../support/mapa-semente";

// Conferência RENDERIZADA da fila do Admin e dos créditos do Mapa (plano 03-52; rule `visual-verification-gate`; critérios F-01 a F-08 e C-01
// a C-05 de `.planning/phases/03-mapa/visual/03-52-criterios.md`, escritos e commitados ANTES de capturar). O 03-48 já mediu forma, alvo e largura
// da fila em tema claro; aqui entram o tema escuro, `forced-colors`, o movimento reduzido, a escala de cinza e os créditos. Roda só com `VISUAL_DIR`
// (pasta das capturas e das medições). O spec mede e grava; a leitura a olho é do relatório.
//   VISUAL_DIR=<pasta> pnpm test:e2e tests/e2e/mapa/conferencia-admin-e-creditos-visual.spec.ts --workers=1 --project=computador

const PASTA = process.env.VISUAL_DIR;
test.skip(!PASTA, "conferência visual só com VISUAL_DIR");
test.describe.configure({ mode: "default", timeout: 420_000 });

const LARGURAS = [320, 360, 390, 1280] as const;
type Tema = "claro" | "escuro";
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

type Linha = {
  tela: string;
  largura: number;
  tema: string;
  criterio: string;
  ok: boolean;
  medida: string;
};
const linhas: Linha[] = [];
let contexto = { tela: "", largura: 0, tema: "" };
const registrar = (criterio: string, ok: boolean, medida: string) =>
  linhas.push({ ...contexto, criterio, ok, medida });

// biome-ignore lint/correctness/noEmptyPattern: o Playwright exige o padrão de desestruturação no primeiro argumento
test.afterAll(({}, info) => {
  if (!PASTA) return;
  mkdirSync(PASTA, { recursive: true });
  writeFileSync(
    path.join(PASTA, `03-52-medicoes-admin-e-creditos-${info.project.name}.json`),
    `${JSON.stringify(linhas, null, 2)}\n`,
  );
});

const ids = new Map<Situacao, string>();
let projeto = "";

// biome-ignore lint/correctness/noEmptyPattern: o Playwright exige o padrão de desestruturação no primeiro argumento
test.beforeAll(async ({}, info) => {
  projeto = info.project.name;
  const { default: pg } = await import("pg");
  const c = new pg.Client({ connectionString: process.env.DATABASE_URL_OWNER });
  await c.connect();
  try {
    const capitulo = projeto === "celular" ? 29 : 28;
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
        [inicio, estado, exibir, `e2e-52-conferencia-${projeto}-${situacao}`],
      );
      ids.set(situacao, (r.rows[0] as { id: string }).id);
    }
  } finally {
    await c.end();
  }
});

const item = (page: Page, s: Situacao) => page.locator(`[data-ligacao="${ids.get(s)}"]`);

async function aplicar(page: Page, largura: number, tema: Tema, baseURL: string, passo = 1) {
  await page.context().addCookies([
    { name: "tema", value: tema, url: baseURL },
    { name: "escala-texto", value: String(passo), url: baseURL },
  ]);
  await page.emulateMedia({ colorScheme: tema === "escuro" ? "dark" : "light" });
  await page.setViewportSize({ width: largura, height: 900 });
}

async function assentar(page: Page) {
  await page.evaluate(() =>
    Promise.all(document.getAnimations().map((a) => a.finished.catch(() => undefined))),
  );
}

async function capturar(alvo: Page | Locator, nome: string) {
  if (!PASTA) return;
  mkdirSync(PASTA, { recursive: true });
  const arquivo = path.join(PASTA, `03-52-${nome}.png`);
  if ("viewportSize" in alvo) {
    await (alvo as Page).screenshot({ path: arquivo, fullPage: true });
  } else {
    await (alvo as Locator).screenshot({ path: arquivo });
  }
}

const soAsCinco = (page: Page) => {
  const meus = [...ids.values()];
  return page.evaluate((lista) => {
    for (const el of Array.from(document.querySelectorAll<HTMLElement>("[data-ligacao]"))) {
      if (!lista.includes(el.getAttribute("data-ligacao") ?? "")) el.style.display = "none";
    }
  }, meus);
};

const forma = (page: Page, s: Situacao) =>
  item(page, s).evaluate((el) => {
    const chip = el.querySelector<HTMLElement>('[data-slot="chip-estado"]');
    const visib = el.querySelector<HTMLElement>('[data-slot="visibilidade-da-ligacao"]');
    const css = chip ? getComputedStyle(chip) : null;
    return {
      texto: (chip?.textContent ?? "").trim(),
      borda: css?.borderTopStyle ?? "",
      larguraDaBorda: Number.parseFloat(css?.borderTopWidth ?? "0"),
      corDaBorda: css?.borderTopColor ?? "",
      icone: chip?.querySelector("svg")?.getAttribute("class") ?? "",
      visibBorda: visib ? getComputedStyle(visib).borderTopStyle : "",
    };
  });

test.describe("mapa conferencia admin e creditos", () => {
  test("mapa conferencia admin e creditos: fila do Admin em escuro, cinza, forced-colors e movimento reduzido", async ({
    page,
    baseURL,
  }) => {
    const base = baseURL ?? "http://localhost";
    await entrarComoAdmin(page, `mapa-conferencia-admin-${projeto}`);
    for (const tema of ["claro", "escuro"] as const) {
      for (const largura of LARGURAS) {
        await aplicar(page, largura, tema, base);
        contexto = { tela: "fila", largura, tema };
        await page.goto("/admin/mapa/revisao?estado=todas&ate=200");
        await expect(page.getByRole("heading", { level: 1, name: FILA.titulo })).toBeVisible();
        for (const s of SITUACOES) await expect(item(page, s)).toHaveCount(1);
        await assentar(page);

        // F-01 cinco estados pela forma, também no tema escuro.
        const f = {
          pa: await forma(page, "pendente-aparece"),
          ps: await forma(page, "pendente-so-na-fila"),
          c: await forma(page, "confirmada"),
          k: await forma(page, "corrigida"),
          r: await forma(page, "removida"),
        };
        registrar(
          "F-01 cinco estados pela forma (borda do chip e ícone)",
          f.pa.borda === "dashed" &&
            f.pa.icone === "" &&
            f.c.borda === "solid" &&
            /lucide-check/.test(f.c.icone) &&
            f.k.borda === "solid" &&
            /lucide-check/.test(f.k.icone) &&
            f.r.borda === "dashed" &&
            /lucide-x/.test(f.r.icone) &&
            f.pa.visibBorda === "solid" &&
            f.ps.visibBorda === "dashed",
          `pendente=${f.pa.borda} confirmada=${f.c.borda}/check corrigida=${f.k.borda}/check removida=${f.r.borda}/x aparece=${f.pa.visibBorda} so-na-fila=${f.ps.visibBorda}`,
        );
        const sobra = await page.evaluate(
          () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
        );
        registrar("F-04 sem rolagem horizontal na fila", sobra <= 0, `sobra=${sobra}px`);

        // Primeiro clique: um clique abre o item (F-01/F-03) e um clique abre o formulário.
        await soAsCinco(page);
        if (largura === 390 || largura === 1280 || largura === 320) {
          await capturar(page, `fila-estados-${largura}-${tema}`);
        }
        if (tema === "escuro" && largura === 390) {
          await page.addStyleTag({ content: "html{filter:grayscale(1)}" });
          await capturar(page, `fila-estados-${largura}-escuro-cinza`);
          await page.reload();
          await expect(page.getByRole("heading", { level: 1, name: FILA.titulo })).toBeVisible();
          await soAsCinco(page);
        }
        const alvo = item(page, "pendente-aparece");
        const gatilho = alvo.locator('[data-slot="fila-gatilho"]');
        await esperarHidratado(gatilho);
        await gatilho.click();
        const abriu = (await gatilho.getAttribute("aria-expanded")) === "true";
        await expect(alvo.locator('[data-slot="fila-conteudo"]')).toBeVisible();
        await assentar(page);
        registrar("F-03 um clique abre o item", abriu, `aria-expanded=${abriu}`);
        const corrigir = alvo.getByRole("button", { name: FILA.acoes.corrigir });
        await esperarHidratado(corrigir);
        await corrigir.click();
        const salvar = page.getByRole("button", { name: FILA.acoes.salvarCorrecao });
        await expect(salvar).toBeVisible();
        await assentar(page);
        const opcoes = await page.locator('[data-slot="tema-opcao"]').count();
        registrar(
          "F-03 correção de Tema: no máximo oito opções",
          opcoes >= 1 && opcoes <= 8,
          `opções=${opcoes}`,
        );
        const fundo = (l: Locator) => l.evaluate((e) => getComputedStyle(e).backgroundColor);
        const fundoDoSalvar = await fundo(salvar);
        const botoesComFundoDoPrimario = await page
          .locator("main button")
          .evaluateAll(
            (bs, alvoFundo) =>
              bs.filter((b) => getComputedStyle(b).backgroundColor === alvoFundo).length,
            fundoDoSalvar,
          );
        registrar(
          "F-03 Salvar correção é o único primário",
          botoesComFundoDoPrimario === 1,
          `botões com o fundo do primário=${botoesComFundoDoPrimario}`,
        );
        if (largura === 390 || largura === 1280 || largura === 320) {
          await capturar(alvo, `fila-formulario-${largura}-${tema}`);
        }
        await page.getByRole("button", { name: FILA.acoes.cancelarCorrecao }).click();
        // Diálogo.
        await alvo.getByRole("button", { name: FILA.acoes.remover, exact: true }).click();
        await expect(page.getByRole("alertdialog")).toBeVisible();
        await assentar(page);
        const emFoco = await page.evaluate(() => document.activeElement?.textContent?.trim());
        registrar(
          "F-02 diálogo: foco inicial em Cancelar",
          emFoco === FILA.dialogoDeRemocao.cancelar,
          `foco=${emFoco}`,
        );
        const cx = await page.getByRole("alertdialog").boundingBox();
        registrar(
          "F-04 o diálogo cabe na janela",
          !!cx && cx.x >= -0.5 && cx.x + cx.width <= largura + 0.5,
          cx
            ? `x=${Math.round(cx.x)} largura=${Math.round(cx.width)} janela=${largura}`
            : "sem caixa",
        );
        if (largura === 390 || largura === 1280 || largura === 320) {
          await capturar(page, `fila-dialogo-${largura}-${tema}`);
        }
        await page.keyboard.press("Escape");
        await expect(page.getByRole("alertdialog")).toHaveCount(0);
        const devolvido = await page.evaluate(() => document.activeElement?.textContent?.trim());
        registrar(
          "F-02 Esc devolve o foco ao Remover",
          devolvido === FILA.acoes.remover,
          `foco=${devolvido}`,
        );
      }
    }
  });

  test("mapa conferencia admin e creditos: fila com forced-colors e com movimento reduzido", async ({
    page,
    baseURL,
  }) => {
    const base = baseURL ?? "http://localhost";
    await entrarComoAdmin(page, `mapa-conferencia-forcado-${projeto}`);
    await aplicar(page, 390, "claro", base);
    await page.goto("/admin/mapa/revisao?estado=todas&ate=200");
    await expect(page.getByRole("heading", { level: 1, name: FILA.titulo })).toBeVisible();
    for (const s of SITUACOES) await expect(item(page, s)).toHaveCount(1);

    // F-06 forced-colors: o estado continua distinguível por texto e forma.
    await page.emulateMedia({ forcedColors: "active", colorScheme: "light" });
    contexto = { tela: "fila-forced-colors", largura: 390, tema: "claro" };
    await assentar(page);
    const f = {
      pa: await forma(page, "pendente-aparece"),
      c: await forma(page, "confirmada"),
      k: await forma(page, "corrigida"),
      r: await forma(page, "removida"),
    };
    const todos = Object.values(f);
    registrar(
      "F-06 forced-colors: cada chip tem texto e borda de pelo menos 1 px",
      todos.every((x) => x.texto.length > 0 && x.larguraDaBorda >= 1 && x.borda !== "none"),
      JSON.stringify(todos.map((x) => `${x.texto}|${x.borda}|${x.larguraDaBorda}`)),
    );
    registrar(
      "F-06 forced-colors: pendente e removida seguem tracejados, confirmada e corrigida sólidas",
      f.pa.borda === "dashed" &&
        f.r.borda === "dashed" &&
        f.c.borda === "solid" &&
        f.k.borda === "solid",
      `pendente=${f.pa.borda} removida=${f.r.borda} confirmada=${f.c.borda} corrigida=${f.k.borda}`,
    );
    await soAsCinco(page);
    await capturar(page, "fila-forced-colors-390");
    await page.emulateMedia({ forcedColors: "none" });

    // F-07 movimento reduzido: o acordeão abre sem animar (a altura final já na primeira leitura).
    await page.emulateMedia({ reducedMotion: "reduce" });
    contexto = { tela: "fila-movimento-reduzido", largura: 390, tema: "claro" };
    const alvo = item(page, "pendente-aparece");
    const gatilho = alvo.locator('[data-slot="fila-gatilho"]');
    await esperarHidratado(gatilho);
    await gatilho.click();
    const conteudo = alvo.locator('[data-slot="fila-conteudo"]');
    await expect(conteudo).toBeVisible();
    const logo = await conteudo.evaluate(
      (e) => e.parentElement?.getBoundingClientRect().height ?? 0,
    );
    await page.waitForTimeout(1200);
    const depois = await conteudo.evaluate(
      (e) => e.parentElement?.getBoundingClientRect().height ?? 0,
    );
    registrar(
      "F-07 movimento reduzido: altura final na primeira leitura",
      logo > 0 && Math.abs(logo - depois) <= 1,
      `logo=${Math.round(logo)} depois=${Math.round(depois)}`,
    );
  });

  test("mapa conferencia admin e creditos: créditos do Mapa em 320, 360, 390 e 1280 px, claro e escuro", async ({
    page,
    baseURL,
  }) => {
    const base = baseURL ?? "http://localhost";
    for (const tema of ["claro", "escuro"] as const) {
      for (const largura of LARGURAS) {
        await aplicar(page, largura, tema, base, largura === 320 ? 5 : 1);
        contexto = { tela: "creditos", largura, tema };
        await page.goto("/creditos");
        const secao = page.locator('[data-slot="creditos-do-mapa"]');
        await expect(secao).toBeVisible();
        await assentar(page);
        const dados = await secao.evaluate((s) => {
          const entradas = Array.from(s.querySelectorAll(":scope > ul > li"));
          const rotulos = [
            "Autores",
            "Licença",
            "Versão ou data",
            "Alterações feitas por nós",
            "Usado em · Mapa",
          ];
          return {
            n: entradas.length,
            rotulosPorEntrada: entradas.map(
              (li) =>
                rotulos.filter((r) =>
                  Array.from(li.querySelectorAll("dt")).some((dt) => dt.textContent?.trim() === r),
                ).length,
            ),
            linksParaMapa: entradas.map((li) => li.querySelectorAll('a[href="/mapa"]').length),
            acordeao: s.querySelectorAll("[data-state], [aria-expanded], button").length,
            macula: (s.textContent ?? "").includes(
              "MACULA Greek Linguistic Datasets, available at https://github.com/Clear-Bible/macula-greek/",
            ),
            cortados: Array.from(s.querySelectorAll<HTMLElement>("*"))
              .filter(
                (e) =>
                  e.scrollWidth > e.clientWidth + 1 &&
                  getComputedStyle(e).display !== "inline" &&
                  getComputedStyle(e).overflowX !== "auto",
              )
              .map(
                (e) => `${e.tagName.toLowerCase()}:${(e.textContent ?? "").trim().slice(0, 30)}`,
              ),
            sobra: document.documentElement.scrollWidth - document.documentElement.clientWidth,
          };
        });
        registrar("C-01 seis entradas", dados.n === 6, `entradas=${dados.n}`);
        registrar(
          "C-02 cinco rótulos em cada entrada",
          dados.rotulosPorEntrada.every((n) => n === 5),
          dados.rotulosPorEntrada.join(","),
        );
        registrar(
          "C-03 'Usado em' leva a /mapa em cada entrada",
          dados.linksParaMapa.every((n) => n === 1),
          dados.linksParaMapa.join(","),
        );
        registrar(
          "C-04 atribuição literal do MACULA inteira",
          dados.macula,
          `presente=${dados.macula}`,
        );
        registrar(
          "C-04 sem texto cortado nem rolagem horizontal",
          dados.cortados.length === 0 && dados.sobra <= 0,
          `cortados=${dados.cortados.join("; ") || "nenhum"} sobra=${dados.sobra}px`,
        );
        registrar(
          "C-05 sem acordeão nem botão na seção",
          dados.acordeao === 0,
          `controles=${dados.acordeao}`,
        );
        if (largura === 320 || largura === 390 || largura === 1280) {
          await capturar(secao, `creditos-${largura}-${tema}${largura === 320 ? "-p5" : ""}`);
        }
      }
    }
    const falhas = linhas.filter((l) => l.tela === "creditos" && !l.ok);
    expect(falhas, JSON.stringify(falhas, null, 1)).toEqual([]);
  });

  test("mapa conferencia admin e creditos: o conjunto das medições da fila não tem falha", () => {
    const falhas = linhas.filter((l) => l.tela.startsWith("fila") && !l.ok);
    expect(falhas, JSON.stringify(falhas.slice(0, 12), null, 1)).toEqual([]);
  });
});
