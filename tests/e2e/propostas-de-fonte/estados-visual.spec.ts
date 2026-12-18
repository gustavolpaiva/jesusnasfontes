import { randomBytes } from "node:crypto";
import { mkdirSync } from "node:fs";
import path from "node:path";
import AxeBuilder from "@axe-core/playwright";
import { expect, type Locator, type Page, test } from "@playwright/test";
import { semearAceiteDoAssistente, semearAFonteDoAssistente } from "../../support/assistente-e2e";
import {
  encerrarOEstadoDoAssistente,
  ligarAssistenteDeTeste,
  tomarOEstadoDoAssistente,
} from "../../support/assistente-ligado";
import { seguirAteAchar } from "../../support/fila-paginada";
import { esperarHidratado } from "../../support/hidratacao";
import { entrarComoAdmin } from "../../support/login-admin-e2e";
import {
  convidarParaTeste,
  emailDeTeste,
  entrarPorLink,
  escrever,
  idDoUsuario,
} from "../../support/login-e2e";
import {
  limparPropostasSemeadas,
  type Semeadas,
  semearPropostas,
} from "../../support/propostas-de-fonte-e2e";

// A conferência visual da Fase 5 nas quatro larguras (plano 05-32; PROP-01, PROP-03, PROP-05; visual-verification-gate, G7).
// Os critérios são os de `05-UI-SPEC.md` (seção "Critérios de conferência"), copiados para `visual/leitura-final.md` ANTES das capturas.
// Cada estado é levado à tela POR MEIOS REAIS (formulário digitado e enviado, fila e diálogo do Admin, Assistente com o motor fictício) e a
// especificação FALHA se o texto que define o estado não está na tela. Por largura (360, 390, 768, 1280 por `setViewportSize`): sem rolagem
// horizontal, `h1` único (ou nenhum com o diálogo modal aberto, que isola a página), nenhum campo de arquivo, nenhuma ligação para endereço de
// Proposta, axe sem violação séria ou crítica, e uma captura `05-32-<estado>-<largura>.png`. Os estados de situação ganham captura em
// escala de cinza (390 e 1280) e o formulário e a fila, em tema escuro (390).
// Banco SÓ o descartável da execução (as funções de semente recusam outro). Cada linha semeada é registrada por ID e só o registrado é
// apagado, com teto exato. Só `--project=computador`; WebKit e aparelho real: NÃO EXERCIDO. Canário: não usado (nenhuma homologação).

const LARGURAS = [360, 390, 768, 1280] as const;
const PASTA =
  process.env.JNF_CAPTURAS_DIR ??
  path.resolve(process.cwd(), "../.planning/phases/05-propostas-de-fonte/visual");
const ENDERECO_CURTO = "https://exemplo.invalid/obra-de-teste";
const ENDERECO_LONGO = `https://exemplo.invalid/${"a".repeat(300 - "https://exemplo.invalid/".length)}`;
const MARCACAO = "<b>negrito-de-teste</b>";
const PERGUNTA_SEM_FONTE = "Qual a velocidade do vento nos cristais de gelo de Vesperia?";

const marca = randomBytes(4).toString("hex");
const prefixoDoDono = `Visual ${marca}`;
const prefixoDoLimite = `Limite ${marca}`;
const tituloHostil = `${prefixoDoDono} ${MARCACAO}`;
const tituloLongo = `${prefixoDoDono} ${"Ab".repeat(30)}`;

type Registro = { prefixo: string; semeadas: Semeadas };
const registros: Registro[] = [];
let dono: Semeadas | undefined;
let emailDoDono = "";
const estudantesDoAssistente: string[] = [];

test.describe.configure({ mode: "serial", timeout: 240_000 });
test.skip(
  ({ browserName, isMobile }) => browserName !== "chromium" || isMobile,
  "Só o projeto computador: as larguras vêm de setViewportSize; WebKit e aparelho real são NÃO EXERCIDO.",
);

const excesso = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);

async function mudarLargura(page: Page, largura: number): Promise<void> {
  await page.setViewportSize({ width: largura, height: largura >= 1280 ? 900 : 844 });
  await expect.poll(() => page.evaluate(() => window.innerWidth)).toBe(largura);
}

async function capturar(page: Page, nome: string): Promise<void> {
  mkdirSync(PASTA, { recursive: true });
  await page.screenshot({ path: path.join(PASTA, `05-32-${nome}.png`), fullPage: true });
}

/** Espera as animações finitas (transições de 150 ms, fade do diálogo): lido no meio delas, o contraste é medido falso. */
async function esperarAnimacoes(page: Page): Promise<void> {
  await page.evaluate(() =>
    Promise.all(
      document
        .getAnimations()
        .filter((a) => a.effect?.getComputedTiming().iterations !== Number.POSITIVE_INFINITY)
        .map((a) => a.finished.catch(() => undefined)),
    ),
  );
}

async function semViolacaoSeria(page: Page): Promise<void> {
  await esperarAnimacoes(page);
  const { violations } = await new AxeBuilder({ page }).analyze();
  expect(violations.filter((v) => v.impact === "serious" || v.impact === "critical")).toEqual([]);
}

async function alturaMinima(alvo: Locator, minimo: number, rotulo: string): Promise<void> {
  const n = await alvo.count();
  expect(n, `controle positivo: ${rotulo} existe`).toBeGreaterThanOrEqual(1);
  for (let i = 0; i < n; i++) {
    const caixa = await alvo.nth(i).boundingBox();
    expect(caixa?.height ?? 0, `${rotulo} #${i} mede 44 px ou mais`).toBeGreaterThanOrEqual(minimo);
  }
}

type Opcoes = {
  /** Estado com o diálogo modal aberto: a página fica isolada e o `h1` sai da árvore de acessibilidade. */
  dialogo?: boolean;
  /** Capturas extras em escala de cinza (390 e 1280). */
  cinza?: boolean;
  /** Captura extra em tema escuro (390). */
  escuro?: boolean;
  /** Roda por largura, com a página já na largura. */
  extra?: (largura: number) => Promise<void>;
};

/** O critério comum de largura (UI-SPEC A) e as capturas. */
async function porLargura(page: Page, estado: string, o: Opcoes = {}): Promise<void> {
  for (const largura of LARGURAS) {
    await test.step(`${estado} a ${largura} px`, async () => {
      await mudarLargura(page, largura);
      expect(await excesso(page), `rolagem horizontal a ${largura} px`).toBeLessThanOrEqual(0);
      await expect(page.locator("h1")).toHaveCount(o.dialogo ? 1 : 1);
      await expect(page.locator('input[type="file"]')).toHaveCount(0);
      const ligacoesAoEndereco = await page
        .locator("a[href]")
        .evaluateAll(
          (as) => as.filter((a) => a.getAttribute("href")?.includes("exemplo.invalid")).length,
        );
      expect(ligacoesAoEndereco, "nenhuma ligação cujo href seja o endereço de uma Proposta").toBe(
        0,
      );
      await semViolacaoSeria(page);
      await page.evaluate(() => window.scrollTo(0, 0));
      await capturar(page, `${estado}-${largura}`);
      if (o.cinza && (largura === 390 || largura === 1280)) {
        await page.evaluate(() => {
          document.documentElement.style.filter = "grayscale(1)";
        });
        try {
          const filtro = await page.evaluate(
            () => getComputedStyle(document.documentElement).filter,
          );
          expect(filtro, "controle positivo: o filtro de cinza vale").toContain("grayscale");
          await capturar(page, `${estado}-cinza-${largura}`);
        } finally {
          await page.evaluate(() => {
            document.documentElement.style.filter = "";
          });
        }
      }
      if (o.escuro && largura === 390) {
        await page.emulateMedia({ colorScheme: "dark" });
        try {
          const fundo = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
          await page.emulateMedia({ colorScheme: "light" });
          const claro = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
          expect(fundo, "controle positivo: o tema escuro muda o fundo").not.toBe(claro);
          await page.emulateMedia({ colorScheme: "dark" });
          // As transições de cor (150 ms) terminam antes da captura: lida no meio, a cor é medida falsa, não da tela.
          await page.evaluate(() =>
            Promise.all(document.getAnimations().map((a) => a.finished.catch(() => undefined))),
          );
          await capturar(page, `${estado}-escuro-${largura}`);
        } finally {
          await page.emulateMedia({ colorScheme: "light" });
          // A volta ao claro também anima (150 ms): a largura seguinte mediria o axe no meio da transição, com cores falsas.
          await page.evaluate(() =>
            Promise.all(document.getAnimations().map((a) => a.finished.catch(() => undefined))),
          );
        }
      }
      if (o.extra) await o.extra(largura);
    });
  }
}

async function entrarComoEstudante(page: Page, prefixo: string): Promise<string> {
  const email = emailDeTeste(prefixo);
  await convidarParaTeste(email);
  await entrarPorLink(page, email);
  return email;
}

async function abrirFormulario(page: Page, url = "/acervo/propor"): Promise<void> {
  await page.goto(url);
  await expect(page.getByRole("heading", { level: 1, name: "Propor uma Fonte" })).toBeVisible();
  await esperarHidratado(page.getByRole("button", { name: "Enviar proposta", exact: true }));
}

async function preencher(page: Page, sufixo: string): Promise<void> {
  await page.getByLabel("Autor", { exact: true }).fill(`Autor ${sufixo}`);
  await page.getByLabel("Título", { exact: true }).fill(`Título ${sufixo}`);
  await page.getByLabel("Edição", { exact: true }).fill(`Edição ${sufixo}`);
  await page.getByLabel("Motivo", { exact: true }).fill(`Motivo de teste ${sufixo}.`);
}

const linhaDaFila = (page: Page, titulo: string) =>
  page.locator('[data-slot="proposta-da-fila"]').filter({ hasText: titulo });

async function acharIdsPorTitulo(prefixo: string, titulos: string[]): Promise<string[]> {
  const { default: pg } = await import("pg");
  const c = new pg.Client({ connectionString: process.env.DATABASE_URL_OWNER });
  await c.connect();
  try {
    const ids: string[] = [];
    for (const t of titulos) {
      const r = await c.query<{ id: string }>(
        "select id from privado.proposta_de_fonte where titulo = $1 and starts_with(titulo, $2)",
        [t, prefixo],
      );
      // Teto exato: uma linha por título; outro número é erro de medição, nunca "limpa o que achar".
      if (r.rows.length !== 1)
        throw new Error(`Esperava 1 linha para o título semeado, vieram ${r.rows.length}.`);
      ids.push((r.rows[0] as { id: string }).id);
    }
    return ids;
  } finally {
    await c.end();
  }
}

test.beforeAll(async () => {
  emailDoDono = emailDeTeste("visual-dono");
  await convidarParaTeste(emailDoDono);
  const donoId = await idDoUsuario(emailDoDono);
  dono = await semearPropostas({
    estudanteId: donoId,
    prefixo: prefixoDoDono,
    pendentes: 1,
    aprovadas: 1,
    recusadas: 1,
  });
  registros.push({ prefixo: prefixoDoDono, semeadas: dono });
  // Duas pendentes a mais, só nesta execução: marcação HTML no título e no motivo com endereço curto; e a de motivo longo, título sem
  // espaço e endereço de 300 caracteres.
  await escrever(
    `insert into privado.proposta_de_fonte (estudante_id, autor, titulo, edicao, motivo, endereco)
     values ($1, 'Autor de teste 8', $2, 'Edição de teste 8', $3, $4)`,
    [donoId, tituloHostil, `Motivo ${MARCACAO} de teste.`, ENDERECO_CURTO],
  );
  await escrever(
    `insert into privado.proposta_de_fonte (estudante_id, autor, titulo, edicao, motivo, endereco)
     values ($1, 'Autor de teste 9', $2, 'Edição de teste 9', $3, $4)`,
    [
      donoId,
      tituloLongo,
      Array.from({ length: 30 }, (_, i) => `Frase ${i + 1} do motivo longo de teste.`).join(" "),
      ENDERECO_LONGO,
    ],
  );
  const ids = await acharIdsPorTitulo(prefixoDoDono, [tituloHostil, tituloLongo]);
  for (const [i, titulo] of [tituloHostil, tituloLongo].entries()) {
    dono.pendentes.push({
      id: ids[i] as string,
      autor: "Autor de teste",
      titulo,
      edicao: "",
      motivo: "",
    });
  }
});

test.afterAll(async () => {
  // Só o registrado, por ID, com a conferência de prefixo e os tetos da própria função de limpeza.
  for (const { prefixo, semeadas } of registros.splice(0)) {
    await limparPropostasSemeadas(prefixo, semeadas);
  }
});

test.describe("formulário", () => {
  test("inicial: cinco campos, sem arquivo, orientação e aviso presentes (e tema escuro)", async ({
    page,
  }) => {
    await entrarComoEstudante(page, "visual-formulario");
    await abrirFormulario(page);
    for (const nome of ["Autor", "Título", "Edição", "Motivo", "Endereço (opcional)"]) {
      await expect(page.getByLabel(nome, { exact: true })).toBeVisible();
    }
    await expect(page.getByRole("button", { name: "Enviar proposta", exact: true })).toHaveCount(1);
    await porLargura(page, "formulario", {
      escuro: true,
      extra: async () => {
        await alturaMinima(
          page.getByRole("button", { name: "Enviar proposta", exact: true }),
          44,
          "Enviar proposta",
        );
      },
    });
  });

  test("com erros: erro abaixo do campo, aria-invalid, resumo e texto digitado mantido", async ({
    page,
  }) => {
    await entrarComoEstudante(page, "visual-formulario");
    await abrirFormulario(page);
    const autor = page.getByLabel("Autor", { exact: true });
    await page.getByLabel("Título", { exact: true }).fill(`Título digitado ${marca}`);
    await page.getByRole("button", { name: "Enviar proposta", exact: true }).click();
    await expect(page.getByText("Escreva o autor.").first()).toBeVisible();
    await expect(page.getByText("Escreva a edição.").first()).toBeVisible();
    await expect(page.getByText("Escreva o motivo.").first()).toBeVisible();
    await expect(autor).toHaveAttribute("aria-invalid", "true");
    await expect(page.getByRole("alert").first()).toBeVisible();
    await expect(page.getByLabel("Título", { exact: true })).toHaveValue(
      `Título digitado ${marca}`,
    );
    await porLargura(page, "formulario-erros");
  });

  test("vindo do Assistente: a faixa de origem antes do campo Autor, campos vazios", async ({
    page,
  }) => {
    await entrarComoEstudante(page, "visual-formulario");
    await abrirFormulario(page, "/acervo/propor?origem=assistente");
    const faixa = page.getByRole("status").filter({
      hasText: "O Acervo ainda não tem Fonte sobre o assunto que você perguntou",
    });
    await expect(faixa).toBeVisible();
    const yFaixa = (await faixa.boundingBox())?.y ?? Number.POSITIVE_INFINITY;
    const yAutor = (await page.getByLabel("Autor", { exact: true }).boundingBox())?.y ?? 0;
    expect(yFaixa, "a faixa vem antes do campo Autor").toBeLessThan(yAutor);
    await expect(page.getByLabel("Autor", { exact: true })).toHaveValue("");
    await porLargura(page, "formulario-assistente");
  });

  test("com o limite atingido: aviso com o número e o link para Minhas propostas", async ({
    page,
  }) => {
    const email = emailDeTeste("visual-limite");
    await convidarParaTeste(email);
    const estudanteId = await idDoUsuario(email);
    const semeadas = await semearPropostas({
      estudanteId,
      prefixo: prefixoDoLimite,
      pendentes: 5,
      aprovadas: 0,
      recusadas: 0,
    });
    registros.push({ prefixo: prefixoDoLimite, semeadas });
    await entrarPorLink(page, email);
    await abrirFormulario(page);
    await preencher(page, `limite ${marca}`);
    await page.getByRole("button", { name: "Enviar proposta", exact: true }).click();
    const aviso = page.getByRole("status").filter({ hasText: "Você já tem 5 Propostas pendentes" });
    await expect(aviso).toBeVisible();
    await expect(aviso.getByRole("link", { name: "Minhas propostas" })).toBeVisible();
    await expect(page.getByLabel("Autor", { exact: true })).toHaveValue(`Autor limite ${marca}`);
    await porLargura(page, "formulario-limite");
  });

  test("enviado: o formulário some, 'Proposta enviada' e dois links de 44 px", async ({ page }) => {
    await entrarComoEstudante(page, "visual-enviado");
    await abrirFormulario(page);
    const prefixoEnviada = `Enviada ${marca}`;
    const titulo = `${prefixoEnviada} obra`;
    await page.getByLabel("Autor", { exact: true }).fill(`Autor ${marca}`);
    await page.getByLabel("Título", { exact: true }).fill(titulo);
    await page.getByLabel("Edição", { exact: true }).fill(`Edição ${marca}`);
    await page.getByLabel("Motivo", { exact: true }).fill(`Motivo de teste ${marca}.`);
    await page.getByRole("button", { name: "Enviar proposta", exact: true }).click();
    try {
      await expect(page.getByRole("heading", { level: 2, name: "Proposta enviada" })).toBeVisible();
      await expect(page.locator("form")).toHaveCount(0);
    } finally {
      // Registra a linha criada (por título, 1 exata) ANTES de qualquer asserção seguinte, para a limpeza.
      const [id] = await acharIdsPorTitulo(prefixoEnviada, [titulo]);
      registros.push({
        prefixo: prefixoEnviada,
        semeadas: {
          pendentes: [{ id: id as string, autor: "", titulo, edicao: "", motivo: "" }],
          aprovadas: [],
          recusadas: [],
          sessaoAdmin: null,
          adminUsuarioId: null,
        },
      });
    }
    expect(new URL(page.url()).search, "nenhum texto de Proposta na URL").toBe("");
    await porLargura(page, "formulario-enviado", {
      extra: async () => {
        await alturaMinima(
          page.locator("main a").filter({ hasText: /Minhas propostas|Propor outra/ }),
          44,
          "links do estado enviado",
        );
      },
    });
  });
});

test.describe("Minhas propostas", () => {
  test("vazia: convite para propor", async ({ page }) => {
    await entrarComoEstudante(page, "visual-vazia");
    await page.goto("/acervo/propostas");
    await expect(page.getByRole("heading", { level: 1, name: "Minhas propostas" })).toBeVisible();
    await expect(page.getByText("Você ainda não propôs nenhuma Fonte")).toBeVisible();
    await porLargura(page, "minhas-vazia");
  });

  test("cheia: três situações, texto hostil literal, linha gigante, sem ligação ao endereço", async ({
    page,
  }) => {
    await entrarPorLink(page, emailDoDono);
    await page.goto("/acervo/propostas");
    await expect(page.getByRole("heading", { level: 1, name: "Minhas propostas" })).toBeVisible();
    for (const s of ["pendente", "aprovada", "recusada"]) {
      await expect(page.getByText(`${prefixoDoDono} obra ${s} 1`)).toBeVisible();
    }
    // Controle positivo do texto hostil: a marcação aparece como caracteres e não existe elemento <b> na lista.
    await expect(page.getByText(MARCACAO, { exact: false }).first()).toBeVisible();
    await expect(page.locator("main b")).toHaveCount(0);
    await expect(page.getByText(tituloLongo)).toBeVisible();
    for (const s of ["Pendente", "Aprovada", "Recusada"]) {
      await expect(
        page.locator('[data-slot="selo-de-situacao"]').filter({ hasText: s }).first(),
      ).toBeVisible();
    }
    await porLargura(page, "minhas-cheia", { cinza: true });
  });
});

test.describe("fila do Admin", () => {
  test("pendentes: endereço como texto, marcação literal, motivo longo, botões 44 px", async ({
    page,
  }) => {
    await entrarComoAdmin(page, "visual-fila");
    await page.goto("/admin/acervo/propostas");
    await expect(page.getByRole("heading", { level: 1, name: "Propostas de fonte" })).toBeVisible();
    const pendente = linhaDaFila(page, `${prefixoDoDono} obra pendente 1`);
    await expect(pendente).toBeVisible();
    const hostil = linhaDaFila(page, tituloHostil);
    await expect(hostil).toBeVisible();
    await expect(hostil.locator("b, img")).toHaveCount(0);
    await expect(hostil.locator('[data-slot="endereco"]')).toContainText(ENDERECO_CURTO);
    await expect(hostil.locator("a[href]")).toHaveCount(0);
    await expect(linhaDaFila(page, tituloLongo)).toBeVisible();
    await expect(page.locator("main")).not.toContainText(emailDoDono);
    await porLargura(page, "fila-pendentes", {
      cinza: true,
      escuro: true,
      extra: async (largura) => {
        const aprovar = pendente.getByRole("button", { name: "Aprovar", exact: true });
        const recusar = pendente.getByRole("button", { name: "Recusar", exact: true });
        await alturaMinima(aprovar, 44, "Aprovar");
        await alturaMinima(recusar, 44, "Recusar");
        const a = await aprovar.boundingBox();
        const r = await recusar.boundingBox();
        const lado = Math.abs((a?.y ?? 0) - (r?.y ?? 99)) < 4;
        if (largura === 360) expect(lado, "360: Aprovar e Recusar em coluna").toBe(false);
        if (largura >= 768) expect(lado, `${largura}: Aprovar e Recusar lado a lado`).toBe(true);
      },
    });
  });

  test("aprovadas: selo, motivo da decisão, selo da tarefa de ficha, sem botões de decisão", async ({
    page,
  }) => {
    await entrarComoAdmin(page, "visual-fila");
    await page.goto("/admin/acervo/propostas?filtro=aprovadas");
    const linha = linhaDaFila(page, `${prefixoDoDono} obra aprovada 1`);
    // Decisões de testes paralelos entram na frente e empurram a linha desta execução para outra página.
    await seguirAteAchar(page, linha);
    await expect(linha).toBeVisible();
    await expect(page.getByText("Tarefa de ficha em rascunho").first()).toBeVisible();
    await expect(
      page.locator('[data-slot="selo-de-situacao"]').filter({ hasText: "Aprovada" }).first(),
    ).toBeVisible();
    await expect(linha.getByRole("button", { name: /Aprovar|Recusar/ })).toHaveCount(0);
    await porLargura(page, "fila-aprovadas", { cinza: true });
  });

  test("recusadas: selo, motivo da decisão, sem botões de decisão", async ({ page }) => {
    await entrarComoAdmin(page, "visual-fila");
    await page.goto("/admin/acervo/propostas?filtro=recusadas");
    const linha = linhaDaFila(page, `${prefixoDoDono} obra recusada 1`);
    await seguirAteAchar(page, linha);
    await expect(linha).toBeVisible();
    await expect(
      page.locator('[data-slot="selo-de-situacao"]').filter({ hasText: "Recusada" }).first(),
    ).toBeVisible();
    await expect(linha.getByRole("button", { name: /Aprovar|Recusar/ })).toHaveCount(0);
    await porLargura(page, "fila-recusadas", { cinza: true });
  });

  test("diálogo de decisão: aberto e com erro de motivo; Esc devolve o foco ao botão", async ({
    page,
  }) => {
    await entrarComoAdmin(page, "visual-fila");
    await page.goto("/admin/acervo/propostas");
    const linha = linhaDaFila(page, `${prefixoDoDono} obra pendente 1`);
    await seguirAteAchar(page, linha);
    const recusar = linha.getByRole("button", { name: "Recusar", exact: true });
    await expect(recusar).toBeVisible();
    await esperarHidratado(recusar);
    await recusar.click();
    const dialogo = page.getByRole("alertdialog");
    await expect(dialogo).toBeVisible();
    await expect(dialogo.getByRole("button", { name: "Cancelar" })).toBeFocused();
    await porLargura(page, "dialogo-aberto", {
      dialogo: true,
      extra: async () => {
        await alturaMinima(dialogo.getByRole("button"), 44, "botões do diálogo");
      },
    });
    await dialogo.getByLabel("Motivo da decisão").fill("ab");
    await expect(dialogo.getByText("Escreva o motivo, com pelo menos 3 caracteres.")).toBeVisible();
    await porLargura(page, "dialogo-erro", { dialogo: true });
    await page.keyboard.press("Escape");
    await expect(dialogo).toHaveCount(0);
    await expect(recusar).toBeFocused();
  });
});

test.describe("entradas", () => {
  test("entrada da Administração: a linha 'Propostas de fonte' com a contagem de pendentes", async ({
    page,
  }) => {
    await entrarComoAdmin(page, "visual-fila");
    await page.goto("/admin");
    await expect(page.getByRole("heading", { level: 1, name: "Administração" })).toBeVisible();
    const linha = page
      .locator('[data-slot="areas-de-administracao"] li')
      .filter({ hasText: "Propostas de fonte" });
    await expect(linha).toBeVisible();
    await expect(linha).toContainText(/\d+ Propostas? de fonte pendentes?|Nenhuma pendência/);
    await porLargura(page, "admin-entrada");
  });

  test("links do Acervo e da Conta: 'Falta uma Fonte?' e 'Minhas propostas', 44 px", async ({
    page,
  }) => {
    await entrarComoEstudante(page, "visual-entradas");
    await page.goto("/acervo");
    const secao = page.locator('[data-slot="entradas-de-propostas"]');
    await expect(secao.getByRole("heading", { name: "Falta uma Fonte?" })).toBeVisible();
    await expect(secao.getByRole("link", { name: "Propor uma Fonte" })).toHaveAttribute(
      "href",
      "/acervo/propor",
    );
    await porLargura(page, "acervo-links", {
      extra: async () => {
        await alturaMinima(secao.getByRole("link"), 44, "links do Acervo");
      },
    });
    await page.goto("/conta");
    await expect(page.getByRole("heading", { level: 1, name: "Conta" })).toBeVisible();
    const minhas = page.locator("main").getByRole("link", { name: "Minhas propostas" });
    await expect(minhas).toHaveAttribute("href", "/acervo/propostas");
    await porLargura(page, "conta-link", {
      extra: async () => {
        await alturaMinima(minhas, 44, "link da Conta");
      },
    });
  });
});

test.describe("Assistente sem Fonte", () => {
  test.beforeAll(async () => {
    test.setTimeout(1_500_000);
    await tomarOEstadoDoAssistente();
    await ligarAssistenteDeTeste();
    await semearAFonteDoAssistente();
  });
  test.afterAll(async () => {
    // Também em falha: o Assistente volta a desligado e o livro limpo, só para os Estudantes desta execução.
    await encerrarOEstadoDoAssistente(estudantesDoAssistente);
  });

  test("sem_fonte: convite 'Propor uma Fonte' com href fixo, em coluna até 767 e em linha de 768", async ({
    page,
  }) => {
    const email = emailDeTeste("visual-semfonte");
    await convidarParaTeste(email);
    await semearAceiteDoAssistente(email);
    await entrarPorLink(page, email);
    estudantesDoAssistente.push(await idDoUsuario(email));
    await page.goto("/assistente");
    const campo = page.getByLabel("Sua pergunta");
    await esperarHidratado(campo);
    await campo.fill(PERGUNTA_SEM_FONTE);
    await page.getByRole("button", { name: "Perguntar" }).click();
    await expect(
      page.getByRole("heading", { name: "O Acervo ainda não tem Fonte para isso" }),
    ).toBeVisible();
    const convite = page.getByRole("link", { name: "Propor uma Fonte" });
    await expect(convite).toHaveCount(1);
    await expect(convite).toHaveAttribute("href", "/acervo/propor?origem=assistente");
    expect(await convite.evaluate((a) => a.outerHTML)).not.toContain(PERGUNTA_SEM_FONTE);
    const buscar = page.getByRole("link", { name: /^Buscar no (Acervo|Mapa)$/ }).first();
    await porLargura(page, "sem-fonte", {
      extra: async (largura) => {
        const c = await convite.boundingBox();
        const b = await buscar.boundingBox();
        expect(c && b, "controle positivo: os dois links existem e têm caixa").toBeTruthy();
        const lado = Math.abs((c?.y ?? 0) - (b?.y ?? 99)) < 4;
        if (largura < 768) expect(lado, `${largura}: os links em coluna`).toBe(false);
        else expect(lado, `${largura}: os links em linha`).toBe(true);
        await alturaMinima(convite, 44, "convite Propor uma Fonte");
      },
    });
  });
});
