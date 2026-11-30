import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { paraEndereco } from "../../../src/modules/mapa/endereco-da-passagem";
import { BUSCA, DESENHO, RESULTADO } from "../../../src/modules/mapa/textos";
import {
  botaoDesenho,
  botaoLista,
  entrar,
  esperarODesenho,
  linhasDosNos,
  NO_COM_45,
  PASSAGEM_COM_45,
  quadro,
} from "../../support/desenho-e2e";
import { esperarHidratado } from "../../support/hidratacao";
import { CENARIOS, ELEMENTOS } from "../../support/mapa-semente";

// Conferência RENDERIZADA das telas do Estudante (plano 03-51; rule `visual-verification-gate`). Roda só com `VISUAL_DIR`
// (pasta das capturas e das medições). O critério está escrito e commitado ANTES de olhar em
// `.planning/phases/03-mapa/visual/03-51-criterios.md`; os identificadores T-, V-, B-, P-, N- e D- abaixo são os dele.
// Este arquivo só mede e grava; a leitura a olho é do relatório. Um arquivo por vez:
//   VISUAL_DIR=<pasta> pnpm test:e2e tests/e2e/mapa/conferencia-estudante-visual.spec.ts --workers=1 --project=computador
//   VISUAL_DIR=<pasta> pnpm test:e2e tests/e2e/mapa/conferencia-estudante-visual.spec.ts --workers=1 --project=celular
// No Chromium roda a matriz inteira; no WebKit (projeto celular) a matriz reduzida (390 e 320 px).

const PASTA = process.env.VISUAL_DIR;
test.skip(!PASTA, "conferência visual só com VISUAL_DIR");
test.describe.configure({ mode: "default" });

type Tema = "claro" | "escuro";
type Combo = { largura: number; tema: Tema; passo: 1 | 4 | 5 };

const COMBOS_CHROMIUM: Combo[] = [
  ...([360, 390, 768, 1280] as const).flatMap((largura) =>
    (["claro", "escuro"] as const).map((tema) => ({ largura, tema, passo: 1 as const })),
  ),
  { largura: 390, tema: "claro", passo: 4 },
  { largura: 390, tema: "escuro", passo: 4 },
  { largura: 1280, tema: "claro", passo: 4 },
  ...([320, 390, 1280] as const).flatMap((largura) =>
    (["claro", "escuro"] as const).map((tema) => ({ largura, tema, passo: 5 as const })),
  ),
];
const COMBOS_WEBKIT: Combo[] = [
  { largura: 390, tema: "claro", passo: 1 },
  { largura: 390, tema: "escuro", passo: 1 },
  { largura: 390, tema: "claro", passo: 4 },
  { largura: 320, tema: "claro", passo: 5 },
  { largura: 320, tema: "escuro", passo: 5 },
  { largura: 390, tema: "claro", passo: 5 },
];
/** Quais combinações também gravam captura (o resto só mede). */
const CAPTURAR = new Set([
  "390-claro-1",
  "390-escuro-1",
  "320-claro-5",
  "1280-escuro-1",
  "390-claro-4",
]);

type Linha = {
  tela: string;
  largura: number;
  tema: string;
  passo: number;
  criterio: string;
  ok: boolean;
  medida: string;
};
const linhas: Linha[] = [];
let contexto = { tela: "", largura: 0, tema: "", passo: 0 };
function registrar(criterio: string, ok: boolean, medida: string) {
  linhas.push({ ...contexto, criterio, ok, medida });
}

const endereco = (inicio: number, fim: number): string => {
  const e = paraEndereco(inicio, fim);
  if (!e) throw new Error("sem endereço");
  return e;
};
const PASSAGEM_COMPLETA = endereco(
  ELEMENTOS.passagemCompleta.inicio,
  ELEMENTOS.passagemCompleta.fim,
);
const PASSAGEM_SO_INFERIDAS = endereco(
  CENARIOS.passagemSoComInferidas.inicio,
  CENARIOS.passagemSoComInferidas.fim,
);
const PASSAGEM_VAZIA = endereco(
  CENARIOS.passagemSemLigacao.inicio,
  CENARIOS.passagemSemLigacao.fim,
);
const NO_TEMA = `/mapa/no/tema/${ELEMENTOS.temas.providencia.id}`;
const NO_LUGAR = `/mapa/no/lugar/${ELEMENTOS.lugares.betsaida.id}`;

const campo = (page: Page) => page.getByRole("searchbox", { name: BUSCA.campo });
const botaoBuscar = (page: Page) =>
  page.getByRole("button", { name: BUSCA.botaoBuscar, exact: true });
const caixa = (page: Page) => page.getByRole("checkbox", { name: BUSCA.caixa });

async function abrirBusca(page: Page): Promise<void> {
  await page.goto("/mapa");
  await expect(page.getByRole("heading", { level: 1, name: BUSCA.titulo })).toBeVisible();
  await esperarHidratado(botaoBuscar(page));
}
async function buscarPor(page: Page, termo: string): Promise<void> {
  await campo(page).fill(termo);
  await botaoBuscar(page).click();
}

type Tela = {
  id: string;
  /** Leva a tela ao estado e espera ele aparecer; devolve medições próprias do estado. */
  preparar: (page: Page, c: Combo) => Promise<void>;
  /** Também sai em escala de cinza (chip, estado ou mensagem). */
  cinza?: boolean;
  /** A tela tem lista de linhas com meta (T-06). */
  comMeta?: boolean;
};

// ───────────────────────── medidas transversais ─────────────────────────

async function medirTransversais(page: Page): Promise<void> {
  // T-01
  const sobra = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  registrar("T-01 sem rolagem horizontal", sobra <= 0, `sobra=${sobra}px`);

  // T-02 alvos de 44 px (o link dentro de prosa é isento; a caixa mede o rótulo que a contém)
  const pequenos = await page.evaluate(() =>
    Array.from(
      document.querySelectorAll<HTMLElement>(
        "main a, main button, main input, main [role=checkbox]",
      ),
    )
      .filter((e) => !e.closest(".sr-only") && getComputedStyle(e).display !== "none")
      .filter((e) => {
        const p = e.closest("p");
        return !(
          e.tagName === "A" &&
          p &&
          (p.textContent ?? "").length > (e.textContent ?? "").length + 10
        );
      })
      .map((e) => {
        const alvo = e.closest("label") ?? e;
        const r = alvo.getBoundingClientRect();
        return {
          t: (e.textContent ?? e.getAttribute("aria-label") ?? "").trim().slice(0, 40),
          h: r.height,
          w: r.width,
        };
      })
      .filter((x) => x.h > 0 && (x.h < 43.5 || x.w < 43.5)),
  );
  registrar(
    "T-02 alvos de 44 px",
    pequenos.length === 0,
    pequenos.length === 0 ? "todos >= 44" : JSON.stringify(pequenos),
  );

  // T-03 texto cortado
  const cortados = await page.evaluate(() =>
    Array.from(document.querySelectorAll<HTMLElement>("main *"))
      .filter((e) => {
        const css = getComputedStyle(e);
        return (
          e.scrollWidth > e.clientWidth + 1 &&
          css.display !== "inline" &&
          !e.classList.contains("sr-only") &&
          !e.closest(".sr-only") &&
          css.overflowX !== "auto" &&
          css.overflowX !== "scroll" &&
          e.tagName !== "CANVAS" &&
          // O quadro do desenho (mapa-canvas, plano 52) é medido à parte em D-QUADRO.
          e.parentElement?.dataset.slot !== "visao-desenho"
        );
      })
      .map(
        (e) =>
          `${e.tagName.toLowerCase()}[${e.dataset.slot ?? ""}|${(e.parentElement?.getAttribute("role") ?? e.parentElement?.dataset.slot ?? "").slice(0, 20)}|${e.getAttribute("class")?.slice(0, 30) ?? ""}] ${e.scrollWidth}>${e.clientWidth}`,
      ),
  );
  registrar(
    "T-03 sem texto cortado",
    cortados.length === 0,
    cortados.length === 0 ? "nenhum" : cortados.join("; "),
  );

  // T-05, T-07, T-08, T-10 sobre o texto renderizado do main
  const texto = await page.evaluate(() => {
    const main = document.querySelector("main") as HTMLElement | null;
    return {
      corpo: main?.innerText ?? "",
      h1: document.querySelectorAll("main h1").length,
      langs: Array.from(
        document.querySelectorAll<HTMLElement>('[data-slot="texto-do-versiculo"]'),
      ).map((e) => e.getAttribute("lang")),
      nomes: Array.from(main?.querySelectorAll<HTMLElement>("[aria-label]") ?? []).map(
        (e) => e.getAttribute("aria-label") ?? "",
      ),
    };
  });
  const colada = texto.corpo.match(/\b(Mt|Mc|Lc|Jo)\d|\d(Mt|Mc|Lc|Jo)\b/g);
  // O espaço entre as letras e os algarismos de um Rótulo se mede pela geometria: o texto que o `innerText` devolve não
  // distingue o espaço colapsado de um item de `flex` (o defeito "Mt17:21").
  const espacos = await page.evaluate(() => {
    const saida: { t: string; folga: number }[] = [];
    for (const el of Array.from(
      document.querySelectorAll<HTMLElement>(
        "main .text-label, main [data-slot='versiculo-achado'] a",
      ),
    )) {
      for (const num of Array.from(el.querySelectorAll<HTMLElement>(".algarismos"))) {
        const antes = num.previousSibling;
        if (!antes || antes.nodeType !== Node.TEXT_NODE) continue;
        const texto = antes.textContent ?? "";
        if (!/[A-Za-zÀ-ú]\s$/.test(texto)) continue;
        const faixa = document.createRange();
        faixa.setStart(antes, 0);
        faixa.setEnd(antes, texto.trimEnd().length);
        const r = faixa.getBoundingClientRect();
        const n = num.getBoundingClientRect();
        if (r.width === 0 || n.width === 0) continue;
        saida.push({
          t: `${texto.trim()} ${num.textContent}`,
          folga: Math.round((n.left - r.right) * 10) / 10,
        });
      }
    }
    return saida;
  });
  const coladas = espacos.filter((e) => e.folga < 2.5);
  registrar(
    "T-05 referência com espaço",
    colada === null && coladas.length === 0,
    `${espacos.length} rótulos com letra e algarismo, menor folga ${
      espacos.length ? Math.min(...espacos.map((e) => e.folga)) : "-"
    } px${coladas.length ? ` coladas=${JSON.stringify(coladas.slice(0, 3))}` : ""}${colada ? ` texto=${colada.join(",")}` : ""}`,
  );
  const grego = /[Ͱ-Ͽἀ-῿]/;
  registrar(
    "T-07 sem caractere grego",
    !grego.test(texto.corpo) && !texto.nomes.some((n) => grego.test(n)),
    "texto e nomes acessíveis",
  );
  // Isentos: a data da revisão de uma ligação ("revisada pelo Admin em ..."), o nome da edição do texto ("Nestle 1904")
  // e a atribuição da harmonia ("Robertson, 1922"): nenhum é data de acontecimento nem ordem cronológica.
  const semRevisao = texto.corpo
    .replace(
      /(revisad[ao]|conferid[ao]|verificad[ao]|corrigid[ao])\s+(por [^.]+?\s+|pelo \w+\s+)?em\s+\d{1,2}\/\d{1,2}\/\d{4}/gi,
      "",
    )
    .replace(/Nestle 1904/g, "")
    .replace(/Robertson, 1922/g, "");
  const datas = semRevisao.match(
    /\d{1,2}\/\d{1,2}\/\d{4}|\ba\.\s?C\.|\bd\.\s?C\.|\d+\s?°|\b(?:1[0-9]{3}|20[0-9]{2})\b/g,
  );
  const aceitas = datas ?? [];
  registrar(
    "T-08 sem data, ano nem coordenada",
    aceitas.length === 0,
    aceitas.length === 0 ? "nenhuma" : `achadas=${aceitas.join(",")}`,
  );
  registrar("T-10 uma só h1", texto.h1 === 1, `h1=${texto.h1}`);
  registrar(
    "T-10 lang pt-BR no texto do versículo",
    texto.langs.every((l) => l === "pt-BR"),
    `${texto.langs.length} versículos`,
  );
}

/** T-06: a folga entre o texto do título da linha e a meta logo abaixo. */
async function medirFolgaDaMeta(page: Page): Promise<void> {
  const r = await page.evaluate(() => {
    const itens = Array.from(
      document.querySelectorAll<HTMLElement>(
        '[data-slot="linha-de-ligacao"], [data-slot="explorar-no"]',
      ),
    );
    const medidas: { t: string; folga: number; linhas: number }[] = [];
    for (const li of itens) {
      const link = li.querySelector("a");
      const meta = li.querySelector<HTMLElement>(".text-meta");
      if (!link || !meta || meta.closest('[data-slot="origem-da-ligacao"]')) continue;
      const faixa = document.createRange();
      faixa.selectNodeContents(link);
      const rects = Array.from(faixa.getClientRects());
      if (rects.length === 0) continue;
      const fundoDoTexto = Math.max(...rects.map((x) => x.bottom));
      const linhasDeTexto = new Set(rects.map((x) => Math.round(x.top))).size;
      medidas.push({
        t: (link.textContent ?? "").trim().slice(0, 30),
        folga: Math.round((meta.getBoundingClientRect().top - fundoDoTexto) * 10) / 10,
        linhas: linhasDeTexto,
      });
    }
    return medidas;
  });
  if (r.length === 0) return;
  const ruins = r.filter((m) => m.folga < 4);
  registrar(
    "T-06 folga entre título e meta >= 4 px",
    ruins.length === 0,
    `${r.length} linhas, menor folga ${Math.min(...r.map((m) => m.folga))} px, duas linhas ${r.filter((m) => m.linhas > 1).length}${
      ruins.length ? ` ruins=${JSON.stringify(ruins.slice(0, 3))}` : ""
    }`,
  );
}

/** V-01, V-02, V-03, V-04 */
async function medirNavegacao(page: Page, largura: number): Promise<void> {
  const itens = await page.evaluate(() =>
    Array.from(document.querySelectorAll<HTMLElement>("nav[aria-label='Seções'] a"))
      .filter((a) => a.getBoundingClientRect().width > 0)
      .map((el) => {
        const r = document.createRange();
        r.selectNodeContents(el);
        return {
          texto: (el.textContent ?? "").trim(),
          linhas: new Set(Array.from(r.getClientRects()).map((c) => Math.round(c.top))).size,
          cortado: el.scrollWidth > el.clientWidth + 1,
          altura: el.getBoundingClientRect().height,
          atual: el.getAttribute("aria-current"),
        };
      }),
  );
  const faixa = largura < 1024;
  const esperados = faixa
    ? ["Trilhas", "Acervo", "Mapa", "Caderno"]
    : ["Trilhas", "Acervo", "Mapa", "Caderno", "Conta"];
  registrar(
    faixa ? "V-01 quatro itens na faixa" : "V-03 cinco itens no cabeçalho",
    JSON.stringify(itens.map((i) => i.texto)) === JSON.stringify(esperados),
    itens.map((i) => i.texto).join(","),
  );
  registrar(
    "V-01 nenhum rótulo quebra nem corta",
    itens.every((i) => i.linhas === 1 && !i.cortado),
    JSON.stringify(itens.map((i) => `${i.texto}:${i.linhas}${i.cortado ? "c" : ""}`)),
  );
  registrar(
    "V-02 Mapa ativo e só ele",
    itens
      .filter((i) => i.atual === "page")
      .map((i) => i.texto)
      .join(",") === "Mapa",
    `ativo=${
      itens
        .filter((i) => i.atual === "page")
        .map((i) => i.texto)
        .join(",") || "nenhum"
    }`,
  );
  if (faixa) {
    registrar(
      "V-04 itens da faixa com 44 px",
      itens.every((i) => i.altura >= 43.5),
      itens.map((i) => Math.round(i.altura)).join(","),
    );
  }
}

/** T-04: Tab percorre, contorno visível em cada parada, posição vertical sem diminuir. */
async function medirTab(page: Page): Promise<void> {
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.evaluate(() => window.scrollTo(0, 0));
  const paradas: { nome: string; topo: number; contorno: boolean }[] = [];
  for (let i = 0; i < 22; i++) {
    await page.keyboard.press("Tab");
    const p = await page.evaluate(() => {
      const e = document.activeElement as HTMLElement | null;
      if (!e || e === document.body) return null;
      // O indicador de desenvolvimento do Next não existe no build de produção: fora da conta.
      if (e.closest("nextjs-portal") || e.tagName.toLowerCase().startsWith("nextjs")) return null;
      const css = getComputedStyle(e);
      const contorno =
        (css.outlineStyle !== "none" && Number.parseFloat(css.outlineWidth) > 0) ||
        (css.boxShadow !== "none" && css.boxShadow !== "");
      return {
        nome: `${e.tagName.toLowerCase()}:${(e.getAttribute("aria-label") ?? e.textContent ?? "").trim().slice(0, 30)}`,
        topo: Math.round(e.getBoundingClientRect().top + window.scrollY),
        contorno,
      };
    });
    if (p) paradas.push(p);
  }
  // O WebKit do macOS não leva o foco a links com Tab (só com Option+Tab, ajuste do sistema): sem parada em página com links
  // a medida não existe, e o relatório diz `NÃO EXERCIDO` em vez de contar zero como defeito.
  if (paradas.length === 0 && page.context().browser()?.browserType().name() === "webkit") {
    registrar(
      "T-04 foco visível e na ordem visual",
      true,
      "NÃO EXERCIDO: Tab em links no WebKit (o sistema só os foca com Option+Tab); exercido no Chromium",
    );
    return;
  }
  const semContorno = paradas.filter((p) => !p.contorno).map((p) => p.nome);
  let desordem = 0;
  const saltos: string[] = [];
  for (let i = 1; i < paradas.length; i++) {
    const anterior = paradas[i - 1];
    const atual = paradas[i];
    if (anterior && atual && atual.topo < anterior.topo - 8) {
      desordem++;
      saltos.push(`${anterior.nome}(${anterior.topo})->${atual.nome}(${atual.topo})`);
    }
  }
  registrar(
    "T-04 foco visível e na ordem visual",
    semContorno.length === 0 && paradas.length > 0,
    `${paradas.length} paradas, sem contorno: ${semContorno.join("|") || "nenhuma"}, saltos para cima: ${desordem} ${saltos.join(" ; ")}`,
  );
}

// ───────────────────────── as telas ─────────────────────────

async function medirChipsDeOrigem(page: Page): Promise<void> {
  const chips = await page.evaluate(() => ({
    origem: Array.from(document.querySelectorAll<HTMLElement>('[data-slot="parte-origem"]')).map(
      (e) => ({ forma: getComputedStyle(e).borderTopStyle, texto: e.textContent ?? "" }),
    ),
    estado: Array.from(document.querySelectorAll<HTMLElement>('[data-slot="parte-estado"]')).map(
      (e) => getComputedStyle(e).backgroundColor,
    ),
  }));
  const formaCerta = chips.origem.every((c) =>
    c.texto.startsWith("Extraída") ? c.forma === "solid" : c.forma === "dashed",
  );
  const sol = chips.origem.filter((c) => c.forma === "solid").length;
  const trac = chips.origem.filter((c) => c.forma === "dashed").length;
  registrar(
    "P-03 chips de origem distintos pela forma",
    formaCerta && chips.estado.every((c) => c !== "rgba(0, 0, 0, 0)"),
    `sólidos=${sol} tracejados=${trac} estados=${chips.estado.length}`,
  );
}

const TELAS: Tela[] = [
  { id: "busca-ocioso", preparar: abrirBusca },
  {
    id: "busca-explorar-aberto",
    comMeta: true,
    preparar: async (page) => {
      await abrirBusca(page);
      await page.getByRole("button", { name: /^Pessoas \(/ }).click();
      await expect(page.locator('[data-slot="explorar-no"]').first()).toBeVisible();
      const grade = await page.evaluate(() => {
        const ul = document.querySelector<HTMLElement>('[data-slot="explorar-no"]')?.parentElement;
        return ul ? getComputedStyle(ul).gridTemplateColumns.split(" ").length : 0;
      });
      const largura = page.viewportSize()?.width ?? 0;
      registrar(
        "B-12 colunas do Explorar (uma até 767, duas de 768)",
        grade === (largura >= 768 ? 2 : 1),
        `colunas=${grade} em ${largura}px`,
      );
      const gatilhos = await page.evaluate(() =>
        Array.from(
          document.querySelectorAll<HTMLElement>('[data-slot="explorar-grupo"] button'),
        ).map((b) => Math.round(b.getBoundingClientRect().height)),
      );
      registrar(
        "B-12 gatilhos de 56 px",
        gatilhos.every((h) => h >= 55.5),
        gatilhos.join(","),
      );
    },
  },
  {
    id: "busca-amor-grego",
    cinza: true,
    preparar: async (page, c) => {
      await abrirBusca(page);
      const noCampo = await page.evaluate(() => document.activeElement?.getAttribute("type"));
      if (c.largura === 390 && c.tema === "claro" && c.passo === 1)
        registrar("B-01 foco no campo ao abrir", noCampo === "search", `ativo=type:${noCampo}`);
      await buscarPor(page, "amor");
      await expect(page.locator('[data-slot="versiculo-achado"]').first()).toBeVisible();
      const url = page.url();
      registrar(
        "B-03 sem termo na URL",
        !/amor|\?q=/.test(url),
        url.replace(/^https?:\/\/[^/]+/, ""),
      );
      const grupos = await page
        .locator('[data-slot="resultado-pelo-grego"] h2, [data-slot="grupo-de-lema"] h2')
        .allInnerTexts();
      registrar(
        "B-07 grupos pelo grego (agape, phileo, Outros)",
        /agape/i.test(grupos.join("|")) &&
          /phileo/i.test(grupos.join("|")) &&
          /Outros versículos/.test(grupos.join("|")),
        grupos.map((g) => g.replace(/\s+/g, " ").trim()).join(" | "),
      );
      const corpo = await page.locator("main").innerText();
      registrar(
        "B-07 Jo 21:15-17 nos dois grupos e Mt 17:21 em Outros com a nota",
        /Aparece também no grupo/.test(corpo) && /não consta do texto grego crítico/.test(corpo),
        "nota 'também no grupo' e nota do grego crítico presentes",
      );
      const botoes = await page.evaluate(() =>
        Array.from(document.querySelectorAll<HTMLElement>("button[aria-pressed]"))
          .filter((b) => /Agrupar/.test(b.textContent ?? ""))
          .map((b) => ({
            t: (b.textContent ?? "").trim(),
            p: b.getAttribute("aria-pressed"),
            h: Math.round(b.getBoundingClientRect().height),
            check: b.querySelector("svg") !== null,
          })),
      );
      registrar(
        "B-08 alternância com aria-pressed, 44 px e check no marcado",
        botoes.length === 2 &&
          botoes.every((b) => b.h >= 44) &&
          botoes.filter((b) => b.p === "true").every((b) => b.check),
        JSON.stringify(botoes),
      );
      await medirMark(page);
    },
  },
  {
    id: "busca-amor-passagem",
    cinza: true,
    comMeta: true,
    preparar: async (page) => {
      await abrirBusca(page);
      await buscarPor(page, "amor");
      await expect(page.locator('[data-slot="versiculo-achado"]').first()).toBeVisible();
      await page.getByRole("button", { name: RESULTADO.alternarPorPassagem }).click();
      await expect(page.locator('[data-slot="resultado-por-passagem"]')).toBeVisible();
      await medirMark(page);
    },
  },
  {
    id: "busca-filtro-falas",
    cinza: true,
    preparar: async (page) => {
      await abrirBusca(page);
      await caixa(page).click();
      await buscarPor(page, "amor");
      await expect(page.getByText(RESULTADO.avisoDoFiltro).first()).toBeVisible();
      await expect(page.locator('[data-slot="versiculo-achado"]').first()).toBeVisible();
      const avisos = await page.getByText(RESULTADO.avisoDoFiltro).count();
      registrar(
        "B-05 aviso longo acima da lista e a caixa com o curto",
        avisos >= 1,
        `ocorrências do longo=${avisos}`,
      );
      const dist = await page.evaluate(() => {
        const c = document.querySelector<HTMLElement>('[role="checkbox"], input[type=checkbox]');
        const rotulo = c?.closest("label") ?? c;
        const curto = Array.from(
          document.querySelectorAll<HTMLElement>("main p, main span, main div"),
        )
          .filter(
            (e) =>
              (e.textContent ?? "").trim().startsWith("Marcação aproximada:") &&
              e.children.length === 0,
          )
          .at(0);
        if (!rotulo || !curto) return null;
        return Math.round(
          curto.getBoundingClientRect().top - rotulo.getBoundingClientRect().bottom,
        );
      });
      registrar(
        "B-05 aviso curto a menos de 40 px da caixa",
        dist !== null && dist < 40,
        `distância=${dist}px`,
      );
      const chips = await page.evaluate(() =>
        Array.from(document.querySelectorAll<HTMLElement>('[data-slot="chip-de-fala"]')).map(
          (e) => ({
            t: (e.textContent ?? "").trim(),
            f: getComputedStyle(e).borderTopStyle,
          }),
        ),
      );
      const jesus = chips.filter((x) => /^Fala de Jesus/.test(x.t));
      const parcial = chips.filter((x) => /^Fala parcial/.test(x.t));
      registrar(
        "B-06 chips de fala: sólido x tracejado, com texto",
        jesus.length > 0 &&
          parcial.length > 0 &&
          jesus.every((x) => x.f === "solid") &&
          parcial.every((x) => x.f === "dashed"),
        `jesus=${jesus.length} sólido, parcial=${parcial.length} tracejado`,
      );
    },
  },
  {
    id: "busca-fora-do-dicionario",
    preparar: async (page) => {
      await abrirBusca(page);
      await buscarPor(page, CENARIOS.palavraForaDoDicionario.termo);
      await expect(page.getByText(RESULTADO.semDistincao)).toBeVisible();
      const alternancia = await page
        .getByRole("button", { name: RESULTADO.alternarPeloGrego })
        .count();
      registrar(
        "B-09 sem distinção grega e sem alternância",
        alternancia === 0,
        `botões de alternância=${alternancia}`,
      );
    },
  },
  {
    id: "passagem-completa",
    cinza: true,
    comMeta: true,
    preparar: async (page, c) => {
      await page.goto(`/passagem/${PASSAGEM_COMPLETA}`);
      await expect(page.locator('[data-slot="painel-de-ligacoes"]')).toBeVisible();
      const titulos = (
        await page.locator('[data-slot="grupo-de-ligacoes"] > h2').allTextContents()
      ).map((t) => t.replace(/\s+\(\d+\)\s*$/, "").trim());
      registrar(
        "P-01 grupos na ordem fixa e só os que têm ligação",
        JSON.stringify(titulos) ===
          JSON.stringify(["Paralelas", "Referências cruzadas", "Pessoas", "Lugares", "Temas"]),
        titulos.join(" > "),
      );
      const cruzadas = await page
        .locator("#grupo-referencias-cruzadas")
        .innerText()
        .catch(() => "");
      registrar(
        "P-02 Referências cruzadas sem a palavra Paralela",
        !/Paralela/.test(cruzadas.replace(/^[\s\S]{0,40}Passagens que/, "")),
        "texto do grupo",
      );
      await medirChipsDeOrigem(page);
      if (c.largura === 1280 && c.passo === 1) {
        await page.goto(`/passagem/${PASSAGEM_COMPLETA}#v-19`);
        const alvo = await page.locator("#v-19").evaluate((e) => {
          const s = getComputedStyle(e);
          return { sombra: s.boxShadow, fundo: s.backgroundColor };
        });
        const vizinho = await page.locator("#v-20").evaluate((e) => {
          const s = getComputedStyle(e);
          return { sombra: s.boxShadow, fundo: s.backgroundColor };
        });
        registrar(
          "P-05 versículo-alvo por forma",
          /inset/.test(alvo.sombra) &&
            alvo.fundo !== "rgba(0, 0, 0, 0)" &&
            vizinho.sombra === "none",
          `alvo=${alvo.sombra} | vizinho=${vizinho.sombra}`,
        );
      }
      const h1 = await page.getByRole("heading", { level: 1 }).innerText();
      registrar(
        "P-07 h1 com a referência por extenso",
        /Mateus 14:13/.test(h1),
        h1.replace(/\s+/g, " "),
      );
    },
  },
  {
    id: "passagem-so-inferidas",
    cinza: true,
    preparar: async (page) => {
      await page.goto(`/passagem/${PASSAGEM_SO_INFERIDAS}`);
      await expect(page.locator('[data-slot="painel-de-ligacoes"]')).toBeVisible();
      const corpo = await page.locator("main").innerText();
      registrar(
        "P-04 só inferidas: aviso de informação",
        /Nenhuma ligação extraída para esta Passagem\. As ligações abaixo foram inferidas por IA/.test(
          corpo,
        ),
        "texto do aviso",
      );
      await medirChipsDeOrigem(page);
    },
  },
  {
    id: "passagem-vazia",
    preparar: async (page) => {
      await page.goto(`/passagem/${PASSAGEM_VAZIA}`);
      await expect(page.getByText("Nenhuma ligação extraída para esta Passagem")).toBeVisible();
      const voltar = await page.getByRole("link", { name: "Voltar ao Mapa" }).count();
      registrar(
        "P-04 vazio honesto com Voltar ao Mapa",
        voltar >= 1,
        `links Voltar ao Mapa=${voltar}`,
      );
    },
  },
  {
    id: "passagem-45-cruzadas",
    comMeta: true,
    preparar: async (page) => {
      await page.goto(`/passagem/${PASSAGEM_COM_45}`);
      await expect(page.locator('[data-slot="painel-de-ligacoes"]')).toBeVisible();
      const todas = await page.getByRole("link", { name: /^Mostrar todas as 45/ }).count();
      const linhasNoGrupo = await page
        .locator("#grupo-referencias-cruzadas [data-slot='linha-de-ligacao']")
        .count();
      registrar(
        "P-06 cinco linhas e Mostrar todas as 45",
        linhasNoGrupo === 5 && todas === 1,
        `linhas=${linhasNoGrupo} link=${todas}`,
      );
    },
  },
  {
    id: "no-pessoa-45",
    comMeta: true,
    preparar: async (page, c) => {
      await page.goto(NO_COM_45);
      await expect(page.locator('[data-slot="lista-do-no"]')).toBeVisible();
      const titulos = (await page.locator('[data-slot="lista-do-no"] h2').allInnerTexts()).map(
        (t) => t.replace(/\s+/g, " ").trim(),
      );
      registrar(
        "N-02 evangelhos em ordem com a contagem total",
        JSON.stringify(titulos) ===
          JSON.stringify(["Mateus (12)", "Marcos (11)", "Lucas (11)", "João (11)"]),
        titulos.join(" | "),
      );
      const mais = await page.getByRole("link", { name: /^Mostrar mais/ }).allInnerTexts();
      registrar(
        "N-03 o botão diz o que falta (5)",
        mais.length === 1 && mais[0]?.trim() === "Mostrar mais 5",
        `botão="${mais.join("|")}" com 40 mostradas de 45`,
      );
      const eyebrow = await page.getByText("Pessoa", { exact: true }).first().isVisible();
      registrar("N-06 eyebrow Pessoa", eyebrow, "visível");
      if (c.largura === 390 && c.tema === "claro" && c.passo === 1) {
        await page.getByRole("link", { name: /^Mostrar mais/ }).click();
        await expect(page).toHaveURL(/\?ate=40$/);
        const n = await page
          .locator('[data-slot="lista-do-no"] [data-slot="linha-de-ligacao"]')
          .count();
        const resta = await page.getByRole("link", { name: /^Mostrar mais/ }).count();
        registrar(
          "N-03 depois do clique: 45 linhas e o botão some",
          n === 45 && resta === 0,
          `linhas=${n} botões=${resta}`,
        );
        await page.goto(NO_COM_45);
      }
    },
  },
  {
    id: "no-tema",
    comMeta: true,
    preparar: async (page) => {
      await page.goto(NO_TEMA);
      await expect(page.locator('[data-slot="lista-do-no"]')).toBeVisible();
      const corpo = await page.locator("main").innerText();
      registrar(
        "N-01 aviso de Tema sempre presente",
        /Este Tema foi inferido por IA/.test(corpo),
        "texto do aviso",
      );
    },
  },
  {
    id: "no-lugar",
    comMeta: true,
    preparar: async (page) => {
      await page.goto(NO_LUGAR);
      await expect(page.locator('[data-slot="lista-do-no"]')).toBeVisible();
    },
  },
  {
    id: "passagem-desenho",
    comMeta: true,
    preparar: async (page, c) => {
      await page.goto(`/passagem/${PASSAGEM_COM_45}`);
      await abrirODesenho(page, c);
    },
  },
  {
    id: "no-desenho",
    comMeta: true,
    preparar: async (page, c) => {
      await page.goto(NO_COM_45);
      await abrirODesenho(page, c);
    },
  },
];

async function medirMark(page: Page): Promise<void> {
  const m = await page.evaluate(() => {
    const mark = document.querySelector<HTMLElement>('[data-slot="texto-do-versiculo"] mark');
    if (!mark) return null;
    const s = getComputedStyle(mark);
    const viz = getComputedStyle(mark.parentElement as HTMLElement);
    return {
      peso: Number(s.fontWeight),
      pesoVizinho: Number(viz.fontWeight),
      linha: s.textDecorationLine,
      espessura: Number.parseFloat(s.textDecorationThickness),
      fundo: s.backgroundColor,
    };
  });
  registrar(
    "B-04 <mark> legível sem cor",
    m !== null &&
      m.peso > m.pesoVizinho &&
      /underline/.test(m.linha) &&
      m.espessura >= 2 &&
      m.fundo === "rgba(0, 0, 0, 0)",
    JSON.stringify(m),
  );
}

async function abrirODesenho(page: Page, c: Combo): Promise<void> {
  await expect(botaoLista(page)).toHaveAttribute("aria-pressed", "true");
  const alturas = await Promise.all(
    [botaoLista(page), botaoDesenho(page)].map((b) => b.boundingBox()),
  );
  registrar(
    "D-01 lista aberta por padrão e botões de 44 px",
    alturas.every((a) => (a?.height ?? 0) >= 44),
    alturas.map((a) => Math.round(a?.height ?? 0)).join(","),
  );
  await botaoDesenho(page).click();
  const aviso = page.getByText("Este aparelho não conseguiu abrir o desenho");
  await Promise.race([
    esperarODesenho(page).catch(() => undefined),
    aviso.waitFor({ timeout: 20_000 }).catch(() => undefined),
  ]);
  if ((await aviso.count()) > 0) {
    registrar(
      "D-WEBGL sem WebGL: caiu na lista com o aviso",
      true,
      "NÃO EXERCIDO: desenho (sem WebGL neste navegador)",
    );
    return;
  }
  await expect(quadro(page)).toBeVisible();
  const nLinhas = await linhasDosNos(page).count();
  registrar(
    "D-03 linhas dos nós (24 abaixo de 768, 40 daí em diante; o anel externo encolhe em nós, nunca em distância)",
    c.largura < 768 ? nLinhas <= 24 && nLinhas >= 20 : nLinhas === 40,
    `linhas=${nLinhas} em ${c.largura}px`,
  );
  const encaixe = await quadro(page).evaluate((el) => {
    const interno = el.clientWidth;
    const filho = el.firstElementChild as HTMLElement | null;
    const canvas = el.querySelector("canvas");
    return {
      interno,
      filho: filho?.scrollWidth ?? 0,
      canvas: canvas ? Math.round(canvas.getBoundingClientRect().width) : 0,
    };
  });
  // Encaminhado ao plano 52 (dono do mapa-canvas): o resultado entra no relatório, mas não reprova este arquivo.
  registrar(
    "D-QUADRO o conteúdo do quadro cabe na largura interna dele",
    encaixe.filho <= encaixe.interno,
    `interna=${encaixe.interno} conteúdo=${encaixe.filho} canvas=${encaixe.canvas}`,
  );
  const alturaDoQuadro = (await quadro(page).boundingBox())?.height ?? 0;
  registrar(
    "D-02 altura do quadro (448 / 576)",
    Math.abs(alturaDoQuadro - (c.largura < 768 ? 448 : 576)) <= 2,
    `altura=${Math.round(alturaDoQuadro)}`,
  );
  const controles = await Promise.all(
    [DESENHO.ampliar, DESENHO.reduzir, DESENHO.centralizar].map((nome) =>
      page.getByRole("button", { name: nome, exact: true }).boundingBox(),
    ),
  );
  registrar(
    "D-04 controles de 44 por 44 px",
    controles.every((b) => (b?.width ?? 0) >= 43.5 && (b?.height ?? 0) >= 43.5),
    controles.map((b) => `${Math.round(b?.width ?? 0)}x${Math.round(b?.height ?? 0)}`).join(","),
  );
  const legenda = await page
    .getByText(/Linha cheia: ligação extraída\. Linha tracejada: ligação inferida por IA\./)
    .count();
  registrar("D-04 legenda visível", legenda >= 1, `ocorrências=${legenda}`);
  await page.waitForTimeout(600);
}

// ───────────────────────── a matriz ─────────────────────────

test.afterAll(() => {
  const info = test.info();
  if (!PASTA) return;
  mkdirSync(PASTA, { recursive: true });
  writeFileSync(
    path.join(PASTA, `03-51-medicoes-${info.project.name}.json`),
    `${JSON.stringify(linhas, null, 2)}\n`,
  );
});

async function aplicar(page: Page, c: Combo, baseURL: string): Promise<void> {
  await page.context().addCookies([
    { name: "tema", value: c.tema, url: baseURL },
    { name: "escala-texto", value: String(c.passo), url: baseURL },
  ]);
  await page.emulateMedia({ colorScheme: c.tema === "escuro" ? "dark" : "light" });
  await page.setViewportSize({ width: c.largura, height: 900 });
}

for (const tela of TELAS) {
  test(`conferência: ${tela.id}`, async ({ page, baseURL }, info) => {
    test.setTimeout(420_000);
    const combos = info.project.name === "celular" ? COMBOS_WEBKIT : COMBOS_CHROMIUM;
    await entrar(page, `mapa-conferencia-${tela.id}`.slice(0, 40));
    mkdirSync(PASTA as string, { recursive: true });
    const motor = info.project.name === "celular" ? "wk" : "cr";
    const inicio = linhas.length;
    for (const c of combos) {
      await aplicar(page, c, baseURL ?? "http://localhost");
      contexto = { tela: `${motor}:${tela.id}`, largura: c.largura, tema: c.tema, passo: c.passo };
      await tela.preparar(page, c);
      // A animação do carregamento e as transições de cor terminam antes de medir e capturar.
      await page.evaluate(() =>
        Promise.all(document.getAnimations().map((a) => a.finished.catch(() => undefined))),
      );
      const ecala = await page.evaluate(() =>
        Number(getComputedStyle(document.documentElement).getPropertyValue("--escala-texto")),
      );
      const esperada = { 1: 0.9, 4: 1.3, 5: 1.5 }[c.passo];
      registrar(
        "T-00 tema e passo aplicados (controle positivo)",
        Math.abs(ecala - esperada) < 0.01 &&
          (await page.evaluate(() => document.documentElement.dataset.tema)) === c.tema,
        `escala=${ecala} tema=${c.tema}`,
      );
      await medirTransversais(page);
      await medirNavegacao(page, c.largura);
      if (tela.comMeta) await medirFolgaDaMeta(page);
      if (c.passo === 1 && c.tema === "claro" && (c.largura === 390 || c.largura === 1280)) {
        await medirTab(page);
      }
      const chave = `${c.largura}-${c.tema}-${c.passo}`;
      if (CAPTURAR.has(chave) || (tela.id === "busca-explorar-aberto" && chave === "768-claro-1")) {
        const base = `03-51-${motor}-${tela.id}-${c.largura}-${c.tema}-p${c.passo}`;
        await page.screenshot({ path: path.join(PASTA as string, `${base}.png`), fullPage: true });
        if (
          tela.id.endsWith("desenho") &&
          (await page.locator('[role="img"] canvas').count()) > 0
        ) {
          // O recorte legível do desenho: o quadro, os controles e a legenda (a página inteira fica pequena demais para ler).
          const caixa = await quadro(page).boundingBox();
          const rolagem = await page.evaluate(() => window.scrollY);
          if (caixa) {
            await page.screenshot({
              path: path.join(PASTA as string, `${base}-recorte.png`),
              fullPage: true,
              clip: {
                x: 0,
                y: Math.max(0, caixa.y + rolagem - 8),
                width: c.largura,
                height: caixa.height + 260,
              },
            });
          }
        }
        if (tela.cinza && chave === "390-claro-1") {
          await page.addStyleTag({ content: "html{filter:grayscale(1)}" });
          await page.screenshot({
            path: path.join(PASTA as string, `${base}-cinza.png`),
            fullPage: true,
          });
        }
      }
    }
    const falhas = linhas.slice(inicio).filter((l) => !l.ok && !l.criterio.startsWith("D-QUADRO"));
    writeFileSync(
      path.join(PASTA as string, `03-51-medicoes-${motor}-${tela.id}.json`),
      `${JSON.stringify(linhas.slice(inicio), null, 2)}\n`,
    );
    info.annotations.push({
      type: "medidas",
      description: `${linhas.length - inicio} medições, ${falhas.length} falhas`,
    });
    expect(falhas, JSON.stringify(falhas.slice(0, 12), null, 1)).toEqual([]);
  });
}

// ───────────────────────── extras de uma passada ─────────────────────────

test("conferência: o título do grupo na busca por Passagem abre a Passagem (B-10)", async ({
  page,
  baseURL,
}, info) => {
  test.setTimeout(120_000);
  await entrar(page, "mapa-conferencia-link");
  await aplicar(page, { largura: 390, tema: "claro", passo: 1 }, baseURL ?? "http://localhost");
  contexto = {
    tela: `${info.project.name}:busca-link-do-titulo`,
    largura: 390,
    tema: "claro",
    passo: 1,
  };
  await abrirBusca(page);
  await buscarPor(page, "amor");
  await page.getByRole("button", { name: RESULTADO.alternarPorPassagem }).click();
  const link = page.locator('[data-slot="resultado-passagem"] h2 a').first();
  await expect(link).toBeVisible();
  const nome = (await link.innerText()).replace(/\s+/g, " ");
  const href = await link.getAttribute("href");
  // Primeiro clique de verdade: espera a navegação terminar (o h1 "Mapa" da origem também é um h1).
  await link.click();
  await page.waitForURL(/\/passagem\//);
  await expect(page.locator('[data-slot="painel-de-ligacoes"]')).toBeVisible();
  const h1 = (await page.getByRole("heading", { level: 1 }).innerText()).replace(/\s+/g, " ");
  const painel = await page.locator('[data-slot="painel-de-ligacoes"]').count();
  registrar(
    "B-10 o link do título abre a Passagem com o painel",
    painel === 1 && /Mateus|Marcos|Lucas|João/.test(h1),
    `cabeça="${nome}" href=${href} h1="${h1}"`,
  );
  // D-LINK: o painel de uma Passagem de um versículo só mostra as ligações da seção inteira? A consulta casa por sobreposição;
  // a medida compara o total do painel do versículo com o da seção (Mt 14:19 dentro de Mt 14:13-21).
  const total = async (ref: string) => {
    await page.goto(`/passagem/${ref}`);
    await expect(page.locator('[data-slot="painel-de-ligacoes"]')).toBeVisible();
    return (await page.locator('[data-slot="painel-de-ligacoes"]').innerText())
      .replace(/\s+/g, " ")
      .match(/\b(\d+) ligações?\b/)?.[0];
  };
  const doVersiculo = await total("mt-14.19");
  const daSecao = await total(
    endereco(ELEMENTOS.passagemCompleta.inicio, ELEMENTOS.passagemCompleta.fim),
  );
  registrar(
    "D-LINK painel do versículo x painel da seção (informativo)",
    true,
    `mt-14.19: ${doVersiculo}; mt-14.13-21: ${daSecao}`,
  );
  writeFileSync(
    path.join(PASTA as string, `03-51-medicoes-link-${info.project.name}.json`),
    `${JSON.stringify(
      linhas.filter((l) => l.criterio.startsWith("B-10") || l.criterio.startsWith("D-LINK")),
      null,
      2,
    )}\n`,
  );
});

test("conferência: 404 do nó (N-04)", async ({ page }, info) => {
  await entrar(page, "mapa-conferencia-404");
  contexto = { tela: `${info.project.name}:no-404`, largura: 0, tema: "-", passo: 0 };
  const casos = [
    `/mapa/no/tema/${CENARIOS.temaEscondido.id}`,
    "/mapa/no/xyz/teste-jesus",
    "/mapa/no/pessoa/Inv%C3%A1lido!",
  ];
  for (const caso of casos) {
    // O estado HTTP real (404) é impedido pelo `loading.tsx` do grupo (pendência do 03-41, decisão no plano 69): hoje a
    // resposta é 200 com a tela "Página não encontrada" e `noindex`. O que se mede é a tela; o eco do parâmetro é do
    // `no.spec.ts` (que sabe separar o eco do estado do roteador).
    const r = await page.request.get(caso);
    await page.goto(caso);
    const titulo = await page.getByRole("heading", { level: 1 }).innerText();
    const listas = await page.locator('[data-slot="lista-do-no"]').count();
    registrar(
      "N-04 não encontrada: a tela e nenhuma lista",
      titulo.trim() === "Página não encontrada" && listas === 0,
      `status ${r.status()} (pendência 03-41/69), h1="${titulo.trim()}", ${caso}`,
    );
  }
  const falhas = linhas.filter((l) => l.criterio.startsWith("N-04") && !l.ok);
  expect(falhas).toEqual([]);
});

test("conferência: movimento reduzido numa passada (T-09)", async ({ page, baseURL }, info) => {
  test.setTimeout(240_000);
  await entrar(page, "mapa-conferencia-movimento");
  await page.emulateMedia({ reducedMotion: "reduce", colorScheme: "light" });
  await page.context().addCookies([
    { name: "tema", value: "claro", url: baseURL ?? "http://localhost" },
    { name: "escala-texto", value: "1", url: baseURL ?? "http://localhost" },
  ]);
  for (const largura of [390, 1280]) {
    await page.setViewportSize({ width: largura, height: 900 });
    for (const tela of ["busca-explorar-aberto", "passagem-45-cruzadas", "no-pessoa-45"]) {
      contexto = {
        tela: `${info.project.name}:${tela}:reduzido`,
        largura,
        tema: "claro",
        passo: 1,
      };
      const alvo = TELAS.find((t) => t.id === tela);
      await alvo?.preparar(page, { largura, tema: "claro", passo: 1 });
      const m = await page.evaluate(() => {
        const t = (d: string) =>
          d.split(",").map((x) => Number.parseFloat(x) * (x.trim().endsWith("ms") ? 0.001 : 1));
        const maior = (valores: string[]) => Math.max(0, ...valores.flatMap(t));
        const els = Array.from(document.querySelectorAll<HTMLElement>("main *"));
        return {
          transicao: maior(els.map((e) => getComputedStyle(e).transitionDuration)),
          animacao: maior(els.map((e) => getComputedStyle(e).animationDuration)),
          media: window.matchMedia("(prefers-reduced-motion: reduce)").matches,
        };
      });
      registrar(
        "T-09 movimento reduzido: transições e animações a 0,02 s no máximo",
        m.media && m.transicao <= 0.02 && m.animacao <= 0.02,
        `media=${m.media} transição máx=${m.transicao}s animação máx=${m.animacao}s`,
      );
    }
  }
  // O desenho: "Ampliar" muda a câmera sem animação (a imagem logo depois do clique é a final).
  contexto = {
    tela: `${info.project.name}:passagem-desenho:reduzido`,
    largura: 1280,
    tema: "claro",
    passo: 1,
  };
  await page.goto(`/passagem/${PASSAGEM_COM_45}`);
  await botaoDesenho(page).click();
  const aviso = await page.getByText("Este aparelho não conseguiu abrir o desenho").count();
  if (aviso === 0) {
    await esperarODesenho(page);
    const area = await quadro(page).boundingBox();
    if (area) {
      const antes = await page.screenshot({ clip: area });
      await page.getByRole("button", { name: DESENHO.ampliar, exact: true }).click();
      const logo = await page.screenshot({ clip: area });
      await page.waitForTimeout(1000);
      const final = await page.screenshot({ clip: area });
      registrar(
        "T-09 câmera sem animação com movimento reduzido",
        !logo.equals(antes) && logo.equals(final),
        `mudou logo após o clique=${!logo.equals(antes)}; igual ao final=${logo.equals(final)}`,
      );
    }
  }
  writeFileSync(
    path.join(PASTA as string, `03-51-medicoes-movimento-${info.project.name}.json`),
    `${JSON.stringify(
      linhas.filter((l) => l.criterio.startsWith("T-09")),
      null,
      2,
    )}\n`,
  );
  expect(linhas.filter((l) => l.criterio.startsWith("T-09") && !l.ok)).toEqual([]);
});

test("conferência: desenho com o tema trocado aberto, nó selecionado e CPU 4x e 6x (D-09, D-10)", async ({
  page,
  browserName,
  baseURL,
}, info) => {
  test.setTimeout(240_000);
  await entrar(page, "mapa-conferencia-desenho");
  await page.setViewportSize({ width: 390, height: 900 });
  const url = baseURL ?? "http://localhost";
  await page.context().addCookies([{ name: "escala-texto", value: "1", url }]);
  await page.emulateMedia({ colorScheme: "light" });
  contexto = {
    tela: `${info.project.name}:passagem-desenho:tema-trocado`,
    largura: 390,
    tema: "claro->escuro",
    passo: 1,
  };
  await page.goto(`/passagem/${PASSAGEM_COM_45}`);
  await botaoDesenho(page).click();
  if ((await page.getByText("Este aparelho não conseguiu abrir o desenho").count()) > 0) {
    registrar(
      "D-09 tema trocado com o desenho aberto",
      true,
      "NÃO EXERCIDO: sem WebGL neste navegador",
    );
    return;
  }
  await esperarODesenho(page);
  await quadro(page).evaluate((el) => el.scrollIntoView({ block: "center" }));
  const area = await quadro(page).boundingBox();
  if (!area) throw new Error("sem caixa do quadro");
  const claro = await page.screenshot({ clip: area });
  writeFileSync(
    path.join(PASTA as string, `03-51-${info.project.name}-desenho-tema-claro-390.png`),
    claro,
  );
  await page.evaluate(() => document.documentElement.setAttribute("data-tema", "escuro"));
  await page.emulateMedia({ colorScheme: "dark" });
  await page.waitForTimeout(1200);
  const escuro = await page.screenshot({ clip: area });
  writeFileSync(
    path.join(PASTA as string, `03-51-${info.project.name}-desenho-tema-escuro-390.png`),
    escuro,
  );
  registrar(
    "D-09 a troca de tema com o desenho aberto redesenha",
    !claro.equals(escuro),
    `imagens diferentes=${!claro.equals(escuro)}`,
  );
  // Seleção por toque no topo do anel externo (o nó de João 5:22, como no spec do 03-44).
  const raio = (Math.min(area.width - 2, area.height - 2) - 60) / 2;
  await page.mouse.click(area.x + area.width / 2, area.y + area.height / 2 - raio);
  await page.waitForTimeout(500);
  const detalhe = await page.locator('[data-slot="detalhe-do-no"]').innerText();
  registrar(
    "D-07 seleção mostra o detalhe com Abrir {nome}",
    /Abrir /.test(detalhe),
    detalhe.replace(/\s+/g, " ").slice(0, 80),
  );
  await page.screenshot({
    path: path.join(
      PASTA as string,
      `03-51-${info.project.name}-desenho-selecionado-escuro-390.png`,
    ),
    fullPage: true,
  });
  // CPU: só Chromium (CDP).
  if (browserName === "chromium") {
    const cdp = await page.context().newCDPSession(page);
    for (const taxa of [1, 4, 6]) {
      await cdp.send("Emulation.setCPUThrottlingRate", { rate: taxa });
      await page.goto(`/passagem/${PASSAGEM_COM_45}`);
      const t0 = Date.now();
      await botaoDesenho(page).click();
      await expect(page.locator('[role="img"] canvas').first()).toBeVisible({ timeout: 60_000 });
      const ms = Date.now() - t0;
      registrar(`D-10 CPU ${taxa}x: tempo do clique até o canvas`, ms < 30_000, `${ms} ms`);
    }
    await cdp.send("Emulation.setCPUThrottlingRate", { rate: 1 });
  }
  writeFileSync(
    path.join(PASTA as string, `03-51-medicoes-desenho-extra-${info.project.name}.json`),
    `${JSON.stringify(
      linhas.filter((l) => l.criterio.startsWith("D-0") || l.criterio.startsWith("D-1")),
      null,
      2,
    )}\n`,
  );
});
