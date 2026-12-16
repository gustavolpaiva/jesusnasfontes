import { randomBytes } from "node:crypto";
import { expect as esperar, type Locator, type Page, test } from "@playwright/test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ALVOS, LIMITES, TIPOS } from "../../../src/modules/retornos/campos";
import { lerLogServidor, procurarNoLogEmQualquerForma, vazaEm } from "../../support/captura-logs";
import { entrarComoAdmin } from "../../support/login-admin-e2e";
import {
  contar,
  convidarParaTeste,
  emailDeTeste,
  entrarPorLink,
  escrever,
  idDoUsuario,
} from "../../support/login-e2e";
import { conferirBancoDescartavel } from "../../support/propostas-de-fonte-e2e";
import {
  avaliarInstantaneo,
  type Criterio,
  coletarInstantaneo,
  gerarHostis,
  type ItemHostil,
} from "../../support/propostas-hostis";
import { decidirParaTeste, type OpcoesDeRetornos } from "../../support/retornos-e2e";
import {
  iniciarServidorDeControle,
  type ServidorDeControle,
} from "../../support/servidor-de-controle";

// Texto hostil do Retorno, escapado nas duas telas (plano 06-22; RET-04, RET-06, RET-08; T-06-37; SP-12 aplicado ao Retorno; molde:
// tests/e2e/propostas-de-fonte/texto-hostil.spec.ts — o MESMO corpus e o MESMO detector de "executável"). O corpus hostil ACEITO da
// Fase 5 (`propostas-hostis.ts`: marcação, script, entidades, markdown, `javascript:`, quebras e espaços Unicode aceitos) é gravado
// como TEXTO e REFERÊNCIA de retornos de um Estudante próprio desta execução, e a decisão passa pela função real do banco
// `admin.decidir_retorno` (`decidirParaTeste`), com o motivo hostil do próprio corpus. Cada aceito aparece com os MESMOS caracteres
// na fila do Admin (texto, referência e motivo) e em /retornos (referência e motivo): nenhum elemento criado, nenhum `href`, nenhum
// diálogo `alert`, nenhum erro de página, nada de rede fora do servidor do teste e ZERO acessos ao servidor de controle que os
// textos citam. Quem não cabe na referência (uma linha só, teto de 200) chega ao motivo quando cabe (teto de 1.000); o item de
// 1.500 caracteres — o teto exato do texto — só cabe no texto: aparece na fila (a tela do Estudante não reexibe o texto; a linha
// dele mostra o motivo hostil do corpus). Controles: o detector acusa o renderizador mutilado de propósito
// (dangerouslySetInnerHTML) e não acusa o escapado; a tela real mutilada no navegador é acusada; o HTML interpretado EXECUTA,
// acessa o servidor de controle e abre diálogo (os vigias veem); um acesso de verdade ao servidor de controle é contado; o
// marcador posto de propósito é visto pelo detector do registro. Asserções só sobre as linhas da PRÓPRIA execução (Estudante,
// prefixo e IDs dela). Só `--project=computador`: WebKit e celular NÃO EXERCIDOS.
test.describe.configure({ mode: "default", timeout: 240_000 });
const expect = esperar.configure({ timeout: 30000 });

const FILA = "/admin/retornos";
const MEUS = "/retornos";
const LARGURA = 360;
/** O teto de pendentes por Estudante é o do banco (0060): as pendentes do corpus são exatamente cinco. */
const PENDENTES = 5;

type LinhaDoCorpus = {
  item: ItemHostil;
  id: string;
  /** O filtro da fila em que a linha aparece (a situação é derivada, nunca gravada). */
  filtro: "pendentes" | "acatados" | "recusados";
  /** O texto gravado: o prefixo da execução na frente (a limpeza o usa), menos quando o literal já está no teto exato do texto. */
  texto: string;
  referencia: string | null;
  /** O motivo gravado pela função real; nulo nas pendentes. */
  motivo: string | null;
};

let prefixo = "";
let emailDoDono = "";
let dono = "";
let controle: ServidorDeControle;
let admin: Page;
let itens: ItemHostil[] = [];
const linhas: LinhaDoCorpus[] = [];
const urlsDoAdmin: string[] = [];
const dialogosDoAdmin: string[] = [];
let errosDoAdmin = 0;

const literalDe = (item: ItemHostil) => item.literal as string;
/** A referência é de UMA linha e teto de 200 pontos de código (0058): só quem cabe nela. */
const cabeNaReferencia = (item: ItemHostil) => {
  const l = literalDe(item);
  return !l.includes("\n") && Array.from(l).length <= LIMITES.referencia;
};
/** O motivo aceita quebras de linha e vai até 1.000 pontos de código (0059). */
const cabeNoMotivo = (item: ItemHostil) =>
  Array.from(literalDe(item)).length <= LIMITES.motivoDaDecisaoMax;
/**
 * O motivo da decisão hostil: o LITERAL quando a referência não o comporta e ele cabe no motivo (é o único caminho do item até a
 * tela do Estudante); o motivo do próprio corpus nos demais — inclusive no de 1.500, que não cabe em nenhum dos dois.
 */
const motivoDe = (item: ItemHostil, referencia: string | null): string =>
  referencia === null && cabeNoMotivo(item) ? literalDe(item) : (item.decisao as string);

/** Insere UM retorno como dono do banco descartável (o molde da fila, 06-14) e devolve o id para o registro da execução. */
async function inserirRetorno(
  tipo: string,
  alvo: string,
  texto: string,
  referencia: string | null,
): Promise<string> {
  const url = process.env.DATABASE_URL_OWNER;
  conferirBancoDescartavel(url);
  const { default: pg } = await import("pg");
  const c = new pg.Client({ connectionString: url });
  await c.connect();
  try {
    const r = await c.query<{ id: string }>(
      `insert into privado.retorno (estudante_id, tipo, alvo, texto, referencia)
       values ($1::uuid, $2, $3, $4, $5) returning id::text as id`,
      [dono, tipo, alvo, texto, referencia],
    );
    return (r.rows[0] as { id: string }).id;
  } finally {
    await c.end();
  }
}

test.beforeAll(async ({ browser }, info) => {
  prefixo = `Hostil ${info.project.name} ${randomBytes(4).toString("hex")}`;
  controle = await iniciarServidorDeControle();
  itens = gerarHostis({ urlDeControle: controle.url() }).aceitos;
  expect(itens.length, "controle: o corpus hostil da Fase 5 está inteiro").toBeGreaterThanOrEqual(
    30,
  );
  emailDoDono = emailDeTeste("dono-hostil-retornos");
  await convidarParaTeste(emailDoDono);
  dono = await idDoUsuario(emailDoDono);

  // As pendentes são cinco (o teto do banco) e saem de quem cabe na referência; o resto vira decidido, pela função real, com o
  // motivo hostil do corpus. As DECIDIDAS entram primeiro (cada inserção é pendente por um instante, decidida em seguida) e as
  // cinco pendentes por último: o gatilho do limite (0060) sempre vê folga.
  const comIndice = itens.map((item, i) => ({ item, i }));
  const pendentes = comIndice
    .filter(({ item }) => cabeNaReferencia(item))
    .slice(0, PENDENTES)
    .map(({ item }) => item);
  const ordem = [
    ...comIndice.filter(({ item }) => !pendentes.includes(item)),
    ...comIndice.filter(({ item }) => pendentes.includes(item)),
  ];
  let sessaoAdmin: string | undefined;
  for (const { item, i } of ordem) {
    const literal = literalDe(item);
    const texto =
      Array.from(literal).length + prefixo.length + 1 > LIMITES.texto
        ? literal
        : `${prefixo} ${literal}`;
    const referencia = cabeNaReferencia(item) ? literal : null;
    const id = await inserirRetorno(
      TIPOS[i % TIPOS.length] as string,
      ALVOS[i % ALVOS.length] as string,
      texto,
      referencia,
    );
    let filtro: LinhaDoCorpus["filtro"] = "pendentes";
    let motivo: string | null = null;
    if (!pendentes.includes(item)) {
      const decisao: "acatado" | "recusado" = i % 2 === 0 ? "acatado" : "recusado";
      const motivoHostil = motivoDe(item, referencia);
      const opcoes: OpcoesDeRetornos = sessaoAdmin === undefined ? {} : { sessaoAdmin };
      const r = await decidirParaTeste(id, decisao, motivoHostil, opcoes);
      sessaoAdmin = r.sessaoAdmin;
      filtro = decisao === "acatado" ? "acatados" : "recusados";
      motivo = motivoHostil;
    }
    linhas.push({ item, id, filtro, texto, referencia, motivo });
  }
  expect(
    await contar("select count(*) as n from privado.retorno where estudante_id = $1", [dono]),
    "a semente gravou o corpus inteiro",
  ).toBe(itens.length);

  const contexto = await browser.newContext({ viewport: { width: LARGURA, height: 900 } });
  admin = await contexto.newPage();
  admin.on("request", (r) => urlsDoAdmin.push(r.url()));
  admin.on("framenavigated", (f) => urlsDoAdmin.push(f.url()));
  admin.on("dialog", (d) => {
    dialogosDoAdmin.push(d.type());
    void d.dismiss();
  });
  admin.on("pageerror", () => {
    errosDoAdmin += 1;
  });
  await entrarComoAdmin(admin, "admin-hostil-retornos");
});

test.afterAll(async () => {
  await admin?.context().close();
  await controle?.fechar();
  // A limpeza é por prefixo (o molde dos e2e de Retorno), só nas linhas do Estudante desta execução; a linha do item de 1.500 não
  // pode levar o prefixo (o texto está no teto exato) e sai pelo literal exato, computado do próprio corpus.
  if (dono && prefixo) {
    conferirBancoDescartavel(process.env.DATABASE_URL_OWNER);
    const semPrefixo =
      itens.map(literalDe).find((l) => Array.from(l).length + prefixo.length + 1 > LIMITES.texto) ??
      "";
    await escrever(
      "delete from privado.retorno where estudante_id = $1 and (texto like $2 or texto = $3)",
      [dono, `${prefixo}%`, semPrefixo],
    );
  }
});

// ------------------------------------------------------------------------------------------------------------------------------
// Instrumentos
// ------------------------------------------------------------------------------------------------------------------------------

type Vigia = { urls: string[]; dialogos: string[]; erros: number };
function vigiar(page: Page): Vigia {
  const v: Vigia = { urls: [], dialogos: [], erros: 0 };
  page.on("request", (r) => v.urls.push(r.url()));
  page.on("framenavigated", (f) => v.urls.push(f.url()));
  page.on("dialog", (d) => {
    v.dialogos.push(d.type());
    void d.dismiss();
  });
  page.on("pageerror", () => {
    v.erros += 1;
  });
  return v;
}
const foraDoServidor = (urls: string[], origem: string) =>
  urls.filter((u) => /^https?:/.test(u) && new URL(u).origin !== origem);

/** Códigos de violação de uma raiz da tela (nunca o conteúdo), medidos no navegador pelo MESMO coletor das telas. */
async function violacoes(raiz: Locator, criterio: Criterio): Promise<string[]> {
  const inst = await raiz.evaluate(coletarInstantaneo);
  expect(inst.nos.length, "o instrumento mediu elementos").toBeGreaterThan(1);
  return avaliarInstantaneo(inst, criterio);
}

/** O que a página não pode ter, medido no navegador: nada executou, nada foi plantado, nenhum href nasceu do texto. */
async function paginaLimpa(page: Page, marcadores: string[]): Promise<void> {
  const r = await page.evaluate((ms) => {
    const pwn = (window as unknown as { __pwn?: unknown }).__pwn;
    const principal = document.querySelector("main") ?? document.body;
    const plantado = principal.querySelectorAll(
      "script, iframe, object, embed, style, link, base, meta, img",
    ).length;
    const comEvento = document.querySelectorAll(
      "[onerror],[onload],[onfocus],[onclick],[onmouseover],[ontoggle]",
    ).length;
    const hrefs = Array.from(
      document.querySelectorAll("a[href]"),
      (a) => a.getAttribute("href") ?? "",
    );
    // Esqueleto alfanumérico sem caixa nem acento (a mesma ideia de `vazou`, escrita aqui porque roda no navegador).
    const esq = (t: string) =>
      t
        .normalize("NFKD")
        .replace(/\p{M}/gu, "")
        .toLowerCase()
        .replace(/[^a-z0-9]/g, "");
    const hrefComMarcador = hrefs.some((h) => ms.some((m) => esq(h).includes(esq(m))));
    const sobraHorizontal =
      document.documentElement.scrollWidth - document.documentElement.clientWidth;
    return { pwn: pwn === undefined, plantado, comEvento, hrefComMarcador, sobraHorizontal };
  }, marcadores);
  expect(r.pwn, "window.__pwn indefinido").toBe(true);
  expect(r.plantado, "nenhum script/embutido/estilo/imagem na região principal").toBe(0);
  expect(r.comEvento, "nenhum atributo de evento").toBe(0);
  expect(r.hrefComMarcador, "nenhuma ligação criada a partir do texto").toBe(false);
  expect(r.sobraHorizontal, "sem rolagem horizontal a 360 px").toBeLessThanOrEqual(0);
}

/** Mede, num documento INERTE (DOMParser: nada executa nem carrega), a raiz do HTML dado, com o MESMO coletor das telas. */
async function medirHtmlInerte(page: Page, html: string) {
  return page.evaluate(
    ([fonte, h]) => {
      const coletar = new Function(`return ${fonte}`)() as (e: Element) => unknown;
      const doc = new DOMParser().parseFromString(
        `<!doctype html><title>t</title><body>${h}`,
        "text/html",
      );
      return coletar(doc.body.firstElementChild as Element);
    },
    [coletarInstantaneo.toString(), html] as const,
  ) as Promise<Parameters<typeof avaliarInstantaneo>[0]>;
}

const linhaDeTeste = (filho: ReturnType<typeof createElement>) =>
  renderToStaticMarkup(createElement("li", { "data-slot": "retorno-da-fila" }, filho));
const regexDoMarcador = (m: string) => new RegExp(`${m}(?!\\d)`);

/** A fila pagina por cursor (20 por página): segue "Mostrar mais" até o fim antes de conferir as linhas desta execução. */
async function todaAFila(filtro: LinhaDoCorpus["filtro"]): Promise<void> {
  await admin.goto(`${FILA}?filtro=${filtro}`);
  await expect(admin.getByRole("heading", { level: 1, name: "Retornos" })).toBeVisible();
  for (let i = 0; i < 12; i++) {
    const mais = admin.getByRole("link", { name: "Mostrar mais" });
    if ((await mais.count()) === 0) break;
    // Navegação suave: espera a URL nova antes de olhar de novo (sem isso a navegação em voo atrapalha o passo seguinte).
    const antes = admin.url();
    await mais.first().click();
    await admin.waitForURL((u) => u.href !== antes);
    await admin.waitForLoadState("domcontentloaded");
  }
}

/** "Meus retornos" também pagina (20 por página): carrega tudo antes de conferir. */
async function todosOsMeus(page: Page): Promise<void> {
  await page.goto(MEUS);
  await expect(page.getByRole("heading", { level: 1, name: "Meus retornos" })).toBeVisible();
  for (let i = 0; i < 6; i++) {
    const mais = page.getByRole("link", { name: "Mostrar mais" });
    if ((await mais.count()) === 0) break;
    const antes = page.url();
    await mais.first().click();
    await page.waitForURL((u) => u.href !== antes);
    await page.waitForLoadState("domcontentloaded");
  }
}

// ------------------------------------------------------------------------------------------------------------------------------
// As duas telas
// ------------------------------------------------------------------------------------------------------------------------------

test("a fila do Admin mostra o corpus hostil inteiro como texto literal: sem elemento, sem ligação, sem diálogo, sem execução", async () => {
  const urlsAntes = urlsDoAdmin.length;
  const dialogosAntes = dialogosDoAdmin.length;
  for (const filtro of ["pendentes", "acatados", "recusados"] as const) {
    await todaAFila(filtro);
    for (const linha of linhas.filter((l) => l.filtro === filtro)) {
      const row = admin.locator(`[data-retorno="${linha.id}"]`);
      await expect(row, `${linha.item.id}: uma linha na fila (${filtro})`).toHaveCount(1);
      const literais = [
        linha.texto,
        ...(linha.referencia !== null ? [linha.referencia] : []),
        ...(linha.motivo !== null ? [linha.motivo] : []),
      ];
      const criterio: Criterio = { superficie: "linha", marcador: linha.item.marcador, literais };
      expect(await violacoes(row, criterio), `${linha.item.id}: fila (${filtro})`).toEqual([]);
    }
  }
  await paginaLimpa(
    admin,
    itens.map((i) => i.marcador),
  );
  expect(errosDoAdmin, "nenhum erro de página no Admin").toBe(0);
  expect(dialogosDoAdmin.length, "nenhum diálogo do navegador (Admin)").toBe(dialogosAntes);
  const origem = new URL(admin.url()).origin;
  expect(foraDoServidor(urlsDoAdmin.slice(urlsAntes), origem)).toEqual([]);
  expect(
    urlsDoAdmin.length - urlsAntes,
    "controle positivo: houve tráfego do Admin",
  ).toBeGreaterThan(5);
  expect(controle.contagem(), "o servidor de controle não recebeu nada").toEqual({
    conexoes: 0,
    requisicoes: 0,
  });
  // O registro do servidor não carrega o texto: o detector vê um marcador posto de propósito; nenhum do corpus está lá.
  const primeiro = itens[0] as ItemHostil;
  expect(
    vazaEm(`erro: ${primeiro.marcador}`, primeiro.marcador),
    "controle do detector do registro",
  ).toBe(true);
  expect(procurarNoLogEmQualquerForma(primeiro.marcador), `registro: ${primeiro.marcador}`).toBe(
    false,
  );
  const log = lerLogServidor();
  expect(log.length, "o registro do servidor foi lido e não está vazio").toBeGreaterThan(200);
  for (const item of itens) {
    expect(vazaEm(log, item.marcador), `registro: ${item.marcador}`).toBe(false);
  }
});

test("/retornos do Estudante mostra o corpus hostil como texto literal (referência e motivo), sem elemento nem ligação", async ({
  browser,
}) => {
  const contexto = await browser.newContext({ viewport: { width: LARGURA, height: 900 } });
  const page = await contexto.newPage();
  try {
    const vigia = vigiar(page);
    await entrarPorLink(page, emailDoDono);
    // Meus retornos NÃO reexibe o texto do Estudante (UI-SPEC): o marcador só chega à tela por quem o carrega na referência
    // ou no motivo. Um item cujo literal só cabe no texto (ex.: o de 1.500) fica sem marcador visível: nele só se mede a
    // contagem de linhas; os demais são achados pelo marcador, um a um. "Mostrar mais" leva à PÁGINA seguinte (20 por página),
    // não acumula: cada página é conferida antes de seguir (medido: 20 na primeira, 11 na segunda).
    const comMarcador = (l: LinhaDoCorpus): boolean =>
      [l.referencia, l.motivo].some((v) => v !== null && v.includes(l.item.marcador));
    expect(
      linhas.filter(comMarcador).length,
      "controle positivo: quase todo item é achado pelo marcador",
    ).toBeGreaterThanOrEqual(linhas.length - 2);
    const verificadas = new Set<string>();
    let linhasVistas = 0;
    await page.goto(MEUS);
    await expect(page.getByRole("heading", { level: 1, name: "Meus retornos" })).toBeVisible();
    for (let pagina = 0; pagina < 6; pagina++) {
      linhasVistas += await page.locator('[data-slot="retorno-meu"]').count();
      for (const linha of linhas.filter(comMarcador)) {
        const row = page
          .locator('[data-slot="retorno-meu"]')
          .filter({ hasText: regexDoMarcador(linha.item.marcador) });
        if ((await row.count()) === 0) continue;
        await expect(row, `${linha.item.id}: uma linha em Meus retornos`).toHaveCount(1);
        const literais = [
          ...(linha.referencia !== null ? [linha.referencia] : []),
          ...(linha.motivo !== null ? [linha.motivo] : []),
        ];
        expect(literais.length, `${linha.item.id}: a linha mostra dado hostil`).toBeGreaterThan(0);
        const criterio: Criterio = {
          superficie: "linha",
          marcador: linha.item.marcador,
          literais,
        };
        expect(await violacoes(row, criterio), `${linha.item.id}: Meus retornos`).toEqual([]);
        if (linha.filtro === "pendentes") {
          await expect(row, `${linha.item.id}: pendente sem motivo`).not.toContainText(
            "Motivo da decisão",
          );
        }
        verificadas.add(linha.item.id);
      }
      await paginaLimpa(
        page,
        itens.map((i) => i.marcador),
      );
      const mais = page.getByRole("link", { name: "Mostrar mais" });
      if ((await mais.count()) === 0) break;
      // A ligação é navegação suave do Next: o DOM da página anterior ainda está lá quando o clique volta. Espera a URL
      // mudar e as linhas da página nova (a anterior sai do DOM) antes de contar e conferir.
      const antes = page.url();
      const primeiraDaAnterior = await page
        .locator('[data-slot="retorno-meu"]')
        .first()
        .innerText();
      await mais.first().click();
      await page.waitForURL((u) => u.href !== antes);
      await expect(page.locator('[data-slot="retorno-meu"]').first()).not.toHaveText(
        primeiraDaAnterior,
      );
    }
    expect(linhasVistas, "uma linha em Meus retornos por retorno semeado, somadas as páginas").toBe(
      linhas.length,
    );
    expect(
      [...verificadas].sort(),
      "todo item com marcador visível foi achado em alguma página",
    ).toEqual(
      linhas
        .filter(comMarcador)
        .map((l) => l.item.id)
        .sort(),
    );
    expect(vigia.dialogos, "nenhum diálogo do navegador (Estudante)").toEqual([]);
    expect(vigia.erros, "nenhum erro de página no Estudante").toBe(0);
    const origem = new URL(page.url()).origin;
    expect(foraDoServidor(vigia.urls, origem)).toEqual([]);
    expect(vigia.urls.length, "controle positivo: houve tráfego do Estudante").toBeGreaterThan(5);
    expect(controle.contagem(), "o servidor de controle não recebeu nada").toEqual({
      conexoes: 0,
      requisicoes: 0,
    });
  } finally {
    await contexto.close();
  }
});

// ------------------------------------------------------------------------------------------------------------------------------
// Controles do instrumento (positivo e negativo)
// ------------------------------------------------------------------------------------------------------------------------------

test("controles: o mutilado é acusado (inclusive na tela real) e o escapado não; o HTML interpretado executa e é visto", async ({
  page,
}) => {
  // 1) Documento INERTE, com o MESMO coletor das telas: o React escapado (filho de texto) não é acusado para NENHUM item; o MESMO
  //    texto por dangerouslySetInnerHTML (o defeito que a guarda estática proíbe) é acusado quando criaria elemento, evento,
  //    ligação ou mudaria o que a tela diz.
  await page.goto("about:blank");
  let acusados = 0;
  for (const item of itens) {
    const literal = literalDe(item);
    const criterio: Criterio = {
      superficie: "linha",
      marcador: item.marcador,
      literais: [literal],
    };
    const escapado = linhaDeTeste(createElement("p", null, literal));
    expect(
      avaliarInstantaneo(await medirHtmlInerte(page, escapado), criterio),
      `${item.id}: o escapado não é acusado`,
    ).toEqual([]);
    const mutilado = linhaDeTeste(
      // biome-ignore lint/security/noDangerouslySetInnerHtml: é o renderizador MUTILADO de propósito, o controle positivo do detector
      createElement("p", { dangerouslySetInnerHTML: { __html: literal } }),
    );
    const mut = avaliarInstantaneo(await medirHtmlInerte(page, mutilado), criterio);
    if (item.detectavel) {
      expect(mut.length, `${item.id}: o mutilado é acusado`).toBeGreaterThan(0);
      acusados += 1;
    }
  }
  expect(acusados, "controle: o corpus tem itens detectáveis").toBeGreaterThanOrEqual(10);
  expect(controle.contagem(), "documento inerte: nada acessou o servidor").toEqual({
    conexoes: 0,
    requisicoes: 0,
  });

  // 2) A tela REAL, mutilada no navegador (o texto do retorno interpretado como marcação): a MESMA asserção das telas acusa.
  const doScript = linhas.find((l) => l.item.id.endsWith("-script")) as LinhaDoCorpus;
  await todaAFila(doScript.filtro);
  const row = admin.locator(`[data-retorno="${doScript.id}"]`);
  await expect(row).toHaveCount(1);
  const criterioReal: Criterio = {
    superficie: "linha",
    marcador: doScript.item.marcador,
    literais: [doScript.texto, ...(doScript.referencia !== null ? [doScript.referencia] : [])],
  };
  expect(await violacoes(row, criterioReal), "a tela real, intacta, passa").toEqual([]);
  await row
    .locator('[data-slot="texto-do-retorno"] p')
    .first()
    .evaluate((p) => {
      p.innerHTML = p.textContent ?? "";
    });
  const acusadas = await violacoes(row, criterioReal);
  expect(acusadas, "a tela real mutilada é acusada").toContain("perigosa:script");
  expect(
    acusadas.some((c) => c.startsWith("html-sem-literal-escapado")),
    "a serialização deixou de ser a do texto escapado",
  ).toBe(true);

  // 3) Execução de verdade: o MESMO texto como HTML interpretado, na origem do servidor de controle (mesma origem: nada de
  //    bloqueio de rede privada), executa, acessa o servidor e abre diálogo — e os vigias veem. Sem isto, "nenhum diálogo" e
  //    "zero acessos" poderiam ser instrumento cego.
  const imagem = itens.find((i) => i.id.endsWith("imagem-com-evento")) as ItemHostil;
  const vigia = vigiar(page);
  await page.goto(controle.url("/inicio"));
  controle.reiniciar();
  await page.setContent(
    `<!doctype html><title>t</title><body>${renderToStaticMarkup(
      // biome-ignore lint/security/noDangerouslySetInnerHtml: é o renderizador MUTILADO de propósito, o controle positivo de execução
      createElement("p", { dangerouslySetInnerHTML: { __html: literalDe(imagem) } }),
    )}`,
  );
  await expect
    .poll(() => page.evaluate(() => (window as unknown as { __pwn?: number }).__pwn))
    .toBe(1);
  await expect.poll(() => controle.contagem().requisicoes).toBeGreaterThan(0);
  expect(
    vigia.urls.some((u) => u.startsWith(controle.url())),
    "o tráfego do navegador foi visto",
  ).toBe(true);
  expect(
    foraDoServidor(vigia.urls, new URL(controle.url()).origin),
    "controle: só o servidor de controle",
  ).toEqual([]);
  await page.setContent("<!doctype html><body><script>alert(1)</script>");
  await expect.poll(() => vigia.dialogos.length).toBe(1);

  // 4) Controle positivo do servidor de controle: um acesso de verdade é contado (1 conexão, 1 requisição).
  controle.reiniciar();
  await fetch(controle.url("/controle-positivo"));
  expect(controle.contagem()).toEqual({ conexoes: 1, requisicoes: 1 });
});
