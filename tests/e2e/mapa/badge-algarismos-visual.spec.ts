import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { expect, test } from "@playwright/test";
import { semearFichas } from "../../support/ficha-e2e";
import { esperarHidratado } from "../../support/hidratacao";
import { entrarComoAdmin } from "../../support/login-admin-e2e";

// Conferência de FORMA do Badge com texto e algarismos (correção de classe, fase 03; rule `visual-verification-gate`).
// Critério escrito antes de olhar: `.planning/phases/03-mapa/visual/badge-algarismos-criterio.md`.
// As medições rodam sempre; as capturas e o JSON só com `VISUAL_DIR`, e o estado ("antes" ou "depois") vem de
// `BADGE_FASE` (padrão "depois", que é o que se afirma). Em "antes" o teste só registra a medição.
//   VISUAL_DIR=<pasta> BADGE_FASE=depois pnpm test:e2e -- --grep "badge algarismos" --workers=1 --project=computador
test.describe.configure({ mode: "default", timeout: 300_000 });
const ex = expect.configure({ timeout: 30000 });
const FASE = process.env.BADGE_FASE === "antes" ? "antes" : "depois";
const PASTA = process.env.VISUAL_DIR;

for (const largura of [1280, 320] as const) {
  test(`badge algarismos: chip "Verificada em" da lista de fichas, ${largura} px, ${FASE}`, async ({
    page,
  }, info) => {
    test.skip(info.project.name !== "computador", "medição de geometria no Chromium");
    await semearFichas(`badge-${process.pid}-${largura}`);
    await entrarComoAdmin(page, `badge${largura}`);
    await page.setViewportSize({ width: largura, height: 900 });
    await page.goto("/admin/acervo/fichas");
    await esperarHidratado(page.getByRole("heading", { level: 1 }));
    const linha = page.locator('[data-slot="linha-ficha-admin"][data-estado="verificada"]').first();
    await ex(linha).toBeVisible();
    const chip = linha.locator('[data-slot="chip-estado"]', { hasText: /^Verificada em/ }).first();
    await ex(chip).toBeVisible();

    const medido = await chip.evaluate((el) => {
      const grupos = Array.from(el.querySelectorAll<HTMLElement>(".algarismos"));
      const rects = grupos.map((g) => g.getBoundingClientRect());
      // Largura de cada barra entre dois grupos (o nó de texto "/" logo depois do grupo).
      const folgas = rects.slice(1).map((r, i) => {
        const barra = grupos[i]?.nextSibling;
        let larguraDaBarra = 0;
        if (barra && barra.nodeType === Node.TEXT_NODE) {
          const rg = document.createRange();
          rg.selectNodeContents(barra);
          larguraDaBarra = rg.getBoundingClientRect().width;
        } else if (barra instanceof HTMLElement)
          larguraDaBarra = barra.getBoundingClientRect().width;
        const anterior = rects[i];
        return {
          entreGrupos: r.left - (anterior?.right ?? 0),
          larguraDaBarra,
          sobra: r.left - (anterior?.right ?? 0) - larguraDaBarra,
        };
      });
      const svg = el.querySelector("svg");
      const icone = svg?.getBoundingClientRect();
      // Distância do ícone ao começo do texto (tudo o que vem depois do ícone).
      let iconeAoTexto: number | null = null;
      if (svg && el.lastChild) {
        const rg = document.createRange();
        rg.setStartAfter(svg);
        rg.setEndAfter(el.lastChild);
        iconeAoTexto = rg.getBoundingClientRect().left - (icone?.right ?? 0);
      }
      const caixa = el.getBoundingClientRect();
      return {
        texto: el.textContent,
        filhosDiretos: Array.from(el.children).map((c) => c.tagName.toLowerCase()),
        gruposDeAlgarismos: grupos.length,
        folgas,
        iconeAoTexto,
        scrollWidth: el.scrollWidth,
        clientWidth: el.clientWidth,
        larguraDoChip: caixa.width,
      };
    });

    if (PASTA) {
      mkdirSync(PASTA, { recursive: true });
      const sufixo = largura === 1280 ? "" : `-${largura}`;
      await linha.screenshot({ path: path.join(PASTA, `badge-algarismos-${FASE}${sufixo}.png`) });
      writeFileSync(
        path.join(PASTA, `badge-algarismos-${FASE}-${largura}.json`),
        `${JSON.stringify(medido, null, 2)}\n`,
      );
    }

    // Controle positivo: a medição enxergou a data (3 grupos e 2 barras com largura).
    expect(medido.gruposDeAlgarismos).toBeGreaterThanOrEqual(3);
    expect(medido.folgas.length).toBeGreaterThanOrEqual(2);
    for (const f of medido.folgas) expect(f.larguraDaBarra).toBeGreaterThan(0);
    expect(medido.scrollWidth).toBeLessThanOrEqual(medido.clientWidth + 1);
    if (FASE === "antes") return;
    for (const f of medido.folgas) expect(f.sobra).toBeLessThan(1);
    expect(medido.filhosDiretos).toEqual(["svg", "span"]);
    expect(medido.iconeAoTexto).toBeGreaterThanOrEqual(2);
    expect(medido.iconeAoTexto).toBeLessThanOrEqual(6);
  });
}
