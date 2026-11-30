import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { aprovarPelaFuncao } from "../../support/citacao-e2e";
import {
  contar,
  convidarParaTeste,
  emailDeTeste,
  entrarPorLink,
  escrever,
} from "../../support/login-e2e";
import { CENARIOS, ELEMENTOS } from "../../support/mapa-semente";

// Conferência RENDERIZADA da tela `/mapa/no/[tipo]/[id]` (plano 03-42; rule `visual-verification-gate`). Roda só com
// `VISUAL_DIR` (pasta das capturas e das medições). O critério está escrito ANTES de olhar em
// `.planning/phases/03-mapa/visual/03-42-criterio.md`; este arquivo só o mede e grava as capturas.
//   VISUAL_DIR=<pasta> pnpm test:e2e tests/e2e/mapa/no-visual.spec.ts --project=computador
// A semente de que só este spec precisa (a Pessoa sem Ligação visível e a Fonte com Citação aprovada) é a mesma do
// `no.spec.ts`, idempotente e com trava de aconselhamento: os dois specs podem rodar juntos no mesmo banco.

const PASTA = process.env.VISUAL_DIR;
test.skip(!PASTA, "conferência visual só com VISUAL_DIR");
test.describe.configure({ mode: "default" });

const LARGURAS = [320, 360, 390, 1280] as const;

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
 * A Fonte com uma Citação de parágrafo APROVADA, num Estudo de teste que cobre Jo 3:16 (a mesma do `no.spec.ts`):
 * a visão `mapa_ligacao_fonte` a liga à Passagem e o nó `/mapa/no/fonte/{slug}` passa a ter uma linha. A aprovação é
 * pela função real do banco; a trava de aconselhamento serializa quem semeia ao mesmo tempo.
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

const TELAS: readonly { nome: string; caminho: string; semLista?: boolean }[] = [
  { nome: "pessoa", caminho: `/mapa/no/pessoa/${ELEMENTOS.pessoas.jesus.id}` },
  { nome: "lugar", caminho: `/mapa/no/lugar/${ELEMENTOS.lugares.betsaida.id}` },
  { nome: "tema", caminho: `/mapa/no/tema/${ELEMENTOS.temas.providencia.id}` },
  { nome: "fonte", caminho: `/mapa/no/fonte/${FONTE.slug}` },
  { nome: "vazio", caminho: `/mapa/no/pessoa/${PESSOA_REMOVIDA.id}`, semLista: true },
  { nome: "pessoa-45", caminho: `/mapa/no/pessoa/${PESSOA_45.id}` },
];

type Linha = { tela: string; largura: number; criterio: string; ok: boolean; medida: string };
const linhas: Linha[] = [];

function registrar(tela: string, largura: number, criterio: string, ok: boolean, medida: string) {
  linhas.push({ tela, largura, criterio, ok, medida });
}

async function medir(page: Page, tela: string, largura: number): Promise<void> {
  // 1. Sem rolagem horizontal.
  const sobra = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  registrar(tela, largura, "1 sem rolagem horizontal", sobra <= 0, `sobra=${sobra}px`);

  // 2. Alvos de 44 px.
  const pequenos = await page.evaluate(() =>
    Array.from(document.querySelectorAll<HTMLElement>("main a, main button"))
      .filter((e) => !e.closest(".sr-only") && getComputedStyle(e).display !== "none")
      .map((e) => {
        const r = e.getBoundingClientRect();
        return { t: (e.textContent ?? "").trim().slice(0, 40), h: r.height, w: r.width };
      })
      .filter((x) => x.h > 0 && (x.h < 43.5 || x.w < 43.5)),
  );
  registrar(
    tela,
    largura,
    "2 alvos de 44 px",
    pequenos.length === 0,
    pequenos.length === 0 ? "todos >= 44" : JSON.stringify(pequenos),
  );

  // 3. O h1 do nó (nome de dado não confiável, pode ser longo) quebra por balance.
  const quebra = await page.evaluate(() => {
    const h1 = document.querySelector<HTMLElement>("main h1");
    return h1 === null ? "sem h1" : getComputedStyle(h1).textWrap;
  });
  registrar(
    tela,
    largura,
    "3 h1 com text-wrap: balance",
    quebra === "balance",
    `text-wrap=${quebra}`,
  );

  // 4. Sem texto cortado.
  const cortados = await page.evaluate(() =>
    Array.from(document.querySelectorAll<HTMLElement>("main *"))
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
      ),
  );
  registrar(
    tela,
    largura,
    "4 sem texto cortado",
    cortados.length === 0,
    cortados.length === 0 ? "nenhum" : cortados.join("; "),
  );

  // 5. Chips de origem distintos pela forma (nunca só pela cor).
  const chips = await page.evaluate(() => ({
    extraidas: Array.from(document.querySelectorAll<HTMLElement>('[data-slot="parte-origem"]')).map(
      (e) => ({
        forma: getComputedStyle(e).borderTopStyle,
        texto: e.textContent ?? "",
      }),
    ),
    estados: Array.from(document.querySelectorAll<HTMLElement>('[data-slot="parte-estado"]')).map(
      (e) => getComputedStyle(e).backgroundColor,
    ),
  }));
  const formaCerta = chips.extraidas.every((c) =>
    c.texto.startsWith("Extraída") ? c.forma === "solid" : c.forma === "dashed",
  );
  const estadoCheio = chips.estados.every((c) => c !== "rgba(0, 0, 0, 0)");
  registrar(
    tela,
    largura,
    "5 chips distintos pela forma",
    formaCerta && estadoCheio,
    `origem=${chips.extraidas.length} estado=${chips.estados.length}`,
  );
}

test.describe("mapa no visual", () => {
  test("medições e capturas da tela do nó", async ({ page }, info) => {
    test.setTimeout(480_000);
    await semearPessoaSemLigacaoVisivel();
    await semearFonteDoNo();
    const email = emailDeTeste("mapa-no-visual");
    await convidarParaTeste(email);
    await entrarPorLink(page, email);
    mkdirSync(PASTA as string, { recursive: true });

    for (const largura of LARGURAS) {
      await page.setViewportSize({ width: largura, height: 900 });
      for (const tela of TELAS) {
        await page.goto(tela.caminho);
        await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
        if (tela.semLista) {
          await expect(
            page.getByText("Nenhuma ligação para mostrar", { exact: true }),
          ).toBeVisible();
        } else {
          await expect(page.locator('[data-slot="lista-do-no"]')).toBeVisible();
        }
        await medir(page, tela.nome, largura);
        await page.screenshot({
          path: path.join(PASTA as string, `03-42-${tela.nome}-${largura}.png`),
          fullPage: true,
        });
        if (tela.nome === "pessoa" || tela.nome === "tema") {
          // Escala de cinza: a separação entre os casos de chip tem de se ler sem cor.
          await page.addStyleTag({ content: "html{filter:grayscale(1)}" });
          await page.screenshot({
            path: path.join(PASTA as string, `03-42-${tela.nome}-${largura}-cinza.png`),
            fullPage: true,
          });
          await page.reload();
        }
      }
    }

    writeFileSync(
      path.join(PASTA as string, "03-42-medicoes.json"),
      `${JSON.stringify(linhas, null, 2)}\n`,
    );
    const falhas = linhas.filter((l) => !l.ok);
    expect(falhas, JSON.stringify(falhas, null, 2)).toEqual([]);
    info.annotations.push({ type: "medidas", description: `${linhas.length} medições` });
  });
});
