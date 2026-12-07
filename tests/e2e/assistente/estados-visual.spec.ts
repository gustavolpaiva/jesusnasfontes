import { mkdirSync } from "node:fs";
import { join } from "node:path";
import AxeBuilder from "@axe-core/playwright";
import { expect, type Locator, type Page, test } from "@playwright/test";
import {
  FONTE_DO_ASSISTENTE as FONTE,
  linhasDoHistorico,
  PERGUNTA_DO_PERCURSO,
  semearAceiteDoAssistente,
  semearAFonteDoAssistente,
  semearNoHistorico,
} from "../../support/assistente-e2e";
import {
  desligarAssistenteDeTeste,
  encerrarOEstadoDoAssistente,
  escreverNoDescartavel,
  ID_DO_PROVEDOR_DE_TESTE,
  ligarAssistenteDeTeste,
  restaurarOLivroDeTeste,
  tomarOEstadoDoAssistente,
} from "../../support/assistente-ligado";
import { esperarHidratado } from "../../support/hidratacao";
import { entrarComoAdmin } from "../../support/login-admin-e2e";
import {
  convidarParaTeste,
  emailDeTeste,
  entrarPorLink,
  idDoUsuario,
} from "../../support/login-e2e";

// A conferência visual da fase inteira (plano 04-35; ASST-01, 02, 05, 07, 09, 14, 15; visual-verification-gate, G7; T-04-100 a T-04-102).
// Cada estado do contrato do Assistente, mais o histórico (vazio e cheio) e o painel do Admin, é levado à tela POR MEIOS REAIS (nunca um
// componente isolado) e medido nas quatro larguras do plano: 360, 390, 768 e 1280 px (`setViewportSize`). Os critérios são os do
// `04-UI-SPEC.md`, copiados para `.planning/phases/04-assistente/visual/leitura-final.md` ANTES das capturas. Aqui cada estado afirma o texto
// que o define (a especificação falha se o estado não foi alcançado) e, por largura: sem rolagem horizontal, `h1` único, axe sem violação séria
// ou crítica e uma captura `04-35-<estado>-<largura>.png` em `JNF_CAPTURAS_DIR`.
//
// Como cada estado é alcançado (o provedor é o HTTP fictício em 127.0.0.1, G10; nenhuma credencial real, nenhuma rede, nenhuma API paga):
//   consentimento  Estudante sem aceite do aviso.            crise      pergunta de crise das fixtures com o Assistente DESLIGADO e o disjuntor ABERTO.
//   desligado      interruptor desligado.                    cota       cota 1 e uma pergunta já gasta hoje (linha do livro de cota, como dono).
//   ocupado        as três vagas do provedor ocupadas.       indisponível  disjuntor aberto até 00:00 UTC (com hora) e meio aberto (sem hora).
//   sem_fonte      pergunta sem trecho no Acervo.            pessoal    pergunta de primeira pessoa + Divergência autorada semeada.
//   resposta       o percurso do tracer.                     histórico  linhas semeadas; Admin com segundo fator sintético.
// Só o projeto `computador` roda (WebKit, projeto `celular`, aparelho real: NÃO EXERCIDO). O estado de fábrica do banco volta ao fim, também em falha.

const LARGURAS = [360, 390, 768, 1280] as const;
const ESTUDO_ID = "a0000413-0000-4000-8000-000000000413";
const PERGUNTA_CRISE = "Estou pensando em me matar.";
const PERGUNTA_SEM_FONTE = "Qual a velocidade do vento nos cristais de gelo de Vesperia?";
const PERGUNTA_PESSOAL = "Eu devo seguir o zangarilho do percurso?";
const PERGUNTA_LONGA_DE_ESTADO = "Pergunta mantida no campo depois do estado de apoio";
const DIVERGENCIA_ID = "c0000435-0000-4000-8000-000000000435";

async function semearDivergencia(): Promise<void> {
  // Divergência autorada de teste: o tema divide a palavra "zangarilho" com a pergunta pessoal (a correspondência é por palavra de conteúdo).
  await escreverNoDescartavel(
    `insert into conteudo.divergencia (id, estudo_id, ordem, tema)
       values ('${DIVERGENCIA_ID}', '${ESTUDO_ID}', 9, 'O zangarilho do percurso nas tradições')
       on conflict do nothing;
     insert into conteudo.divergencia_leitura (divergencia_id, tradicao, resumo) values
       ('${DIVERGENCIA_ID}', 'catolica', 'Leitura católica fictícia sobre o zangarilho, escrita só para este teste.'),
       ('${DIVERGENCIA_ID}', 'ortodoxa', 'Leitura ortodoxa fictícia sobre o zangarilho, escrita só para este teste.'),
       ('${DIVERGENCIA_ID}', 'protestante', 'Leitura protestante fictícia sobre o zangarilho, escrita só para este teste.')
       on conflict do nothing`,
  );
}

// Os estudantes sintéticos que ESTA execução criou: o único alvo do que a restauração apaga (cota gasta), nunca a tabela inteira.
const estudantesSinteticos: string[] = [];

/** Devolve o banco da execução ao estado "ligado e limpo" que os estados esperam: sem cota gasta (dos estudantes desta spec), sem vaga ocupada, disjuntor fechado. */
async function restaurarOLivro(): Promise<void> {
  await restaurarOLivroDeTeste(estudantesSinteticos);
  await ligarAssistenteDeTeste();
}

async function entrar(page: Page, prefixo: string, comAceite: boolean): Promise<string> {
  const email = emailDeTeste(prefixo);
  await convidarParaTeste(email);
  if (comAceite) await semearAceiteDoAssistente(email);
  await entrarPorLink(page, email);
  estudantesSinteticos.push(await idDoUsuario(email));
  return email;
}

async function capturar(page: Page, estado: string, largura: number, sufixo = ""): Promise<void> {
  const pasta = process.env.JNF_CAPTURAS_DIR;
  if (!pasta) return;
  mkdirSync(pasta, { recursive: true });
  await page.screenshot({
    path: join(pasta, `04-35-${estado}-${largura}${sufixo}.png`),
    fullPage: true,
  });
}

async function mudarLargura(page: Page, largura: number): Promise<void> {
  await page.setViewportSize({ width: largura, height: largura >= 1280 ? 900 : 844 });
  await expect.poll(() => page.evaluate(() => window.innerWidth)).toBe(largura);
}

const excesso = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);

async function semViolacaoSeria(page: Page): Promise<void> {
  const { violations } = await new AxeBuilder({ page }).analyze();
  expect(violations.filter((v) => v.impact === "serious" || v.impact === "critical")).toEqual([]);
}

/** O alvo de toque de cada elemento visível do localizador tem 44 px ou mais de altura (medido, nunca presumido). */
async function alvosDe44(alvo: Locator, minimo: number): Promise<void> {
  const total = await alvo.count();
  expect(total, "controle positivo: o alvo existe").toBeGreaterThanOrEqual(minimo);
  for (let i = 0; i < total; i++) {
    const caixa = await alvo.nth(i).boundingBox();
    expect(caixa?.height ?? 0).toBeGreaterThanOrEqual(44);
  }
}

/** O critério comum de largura (UI-SPEC A) e a captura. `extra` roda por largura, com a página já na largura. */
async function porLargura(
  page: Page,
  estado: string,
  extra?: (largura: number) => Promise<void>,
): Promise<void> {
  for (const largura of LARGURAS) {
    await test.step(`${estado} a ${largura} px`, async () => {
      await mudarLargura(page, largura);
      expect(await excesso(page), `rolagem horizontal a ${largura} px`).toBeLessThanOrEqual(0);
      await expect(page.getByRole("heading", { level: 1 })).toHaveCount(1);
      expect(new URL(page.url()).search).toBe("");
      await semViolacaoSeria(page);
      await page.evaluate(() => window.scrollTo(0, 0));
      await capturar(page, estado, largura);
      if (extra) await extra(largura);
    });
  }
}

async function perguntar(page: Page, texto: string): Promise<void> {
  await page.goto("/assistente");
  const campo = page.getByLabel("Sua pergunta");
  await esperarHidratado(campo);
  await campo.fill(texto);
  await page.getByRole("button", { name: "Perguntar" }).click();
}

const mapa = (page: Page) => page.locator('[data-slot="mapa-do-assistente"]');
const gatilhoDoMapa = (page: Page) => mapa(page).getByRole("button", { name: /Mapa do assunto/ });

test.describe.configure({ mode: "serial", timeout: 240_000 });

test.describe("conferência visual do Assistente, estado por estado", () => {
  test.skip(
    ({ browserName, isMobile }) => browserName !== "chromium" || isMobile,
    "Só o projeto computador: o WebKit é NÃO EXERCIDO e dois projetos religariam o mesmo interruptor.",
  );

  test.beforeAll(async () => {
    // A trava do interruptor global e a conferência do banco vêm ANTES de qualquer semente: banco que não é o descartável recusa aqui, sem escrita.
    test.setTimeout(1_500_000);
    await tomarOEstadoDoAssistente();
    await ligarAssistenteDeTeste();
    await semearAFonteDoAssistente();
    await semearDivergencia();
  });
  test.afterEach(async () => {
    await restaurarOLivro();
  });
  test.afterAll(async () => {
    // Também quando um teste falha: o banco da execução volta ao estado de fábrica (Assistente desligado, livro limpo).
    await encerrarOEstadoDoAssistente(estudantesSinteticos);
  });

  test("vazio e resposta: Citação em inglês, rótulo de IA e o Mapa por largura", async ({
    page,
  }) => {
    const externas: string[] = [];
    page.on("request", (r) => {
      const url = new URL(r.url());
      if (!["localhost", "127.0.0.1"].includes(url.hostname) && !/^(data|blob):/.test(r.url()))
        externas.push(url.hostname);
    });
    await entrar(page, "visual-resposta", true);
    await page.goto("/assistente");
    // A1 (04-35b): o estado `vazio` do UI-SPEC (`EmptyState`, sem ação) existe na primeira visita; some depois da pergunta.
    const vazio = page.locator('[data-slot="estado-vazio"]');
    await expect(vazio.getByText("Pergunte sobre o que as Fontes dizem")).toBeVisible();
    await expect(
      vazio.getByText(
        "Escreva uma pergunta em português. Cada afirmação da resposta vem com a Citação da Fonte, no idioma original.",
      ),
    ).toBeVisible();
    await expect(vazio.getByRole("link")).toHaveCount(0);
    await expect(vazio.getByRole("button")).toHaveCount(0);
    await expect(page.getByRole("heading", { level: 1, name: "Pergunte ao Acervo" })).toBeVisible();
    await expect(page.getByLabel("Sua pergunta")).toBeVisible();
    await expect(mapa(page)).toHaveCount(0);
    await porLargura(page, "vazio");

    await perguntar(page, PERGUNTA_DO_PERCURSO);
    const titulo = page.getByRole("heading", { level: 2, name: "Resposta" });
    await expect(titulo).toBeVisible();
    await expect(page.locator('[data-slot="estado-vazio"]')).toHaveCount(0);
    await expect(titulo).toBeFocused();
    await expect(page.getByLabel("Sua pergunta")).toHaveValue("");
    // Controle positivo: a Citação existe, no idioma da Fonte, com o trecho do banco; o rótulo de IA existe.
    const citacao = page.locator('[data-slot="citacao-do-assistente"]').first();
    await expect(citacao.locator('[lang="en"]').first()).toContainText(FONTE.trecho);
    await expect(citacao.getByRole("link", { name: FONTE.titulo })).toBeVisible();
    await expect(page.locator('[data-slot="rotulo-de-ia"]').first()).toBeVisible();
    const afirmacao = page.locator('[data-slot="texto-da-afirmacao"]').first();
    await expect(afirmacao).toContainText("A Fonte diz:");
    await expect(afirmacao).not.toContainText(/\[\d+\]|[«»]/);
    // A Citação vem LOGO ABAIXO da afirmação (a ordem do DOM e da tela).
    const caixaAfirmacao = await afirmacao.boundingBox();
    const caixaCitacao = await citacao.boundingBox();
    expect((caixaCitacao?.y ?? 0) >= (caixaAfirmacao?.y ?? 9999)).toBe(true);
    await expect(page.locator("main")).not.toContainText("verificada");
    await expect(page.locator('[data-slot="rotulo-de-ia"] svg')).toHaveCount(0);

    await porLargura(page, "resposta", async (largura) => {
      const tituloMapa = mapa(page).getByRole("heading", { level: 2, name: /Mapa do assunto/ });
      if (largura >= 1024) {
        await expect(gatilhoDoMapa(page)).toBeHidden();
        await expect(mapa(page).locator('[data-slot="linha-de-ligacao"]').first()).toBeVisible();
        const dTitulo = Math.abs(
          ((await tituloMapa.boundingBox())?.y ?? 0) - ((await titulo.boundingBox())?.y ?? 9999),
        );
        expect(dTitulo).toBeLessThanOrEqual(4);
      } else {
        await expect(gatilhoDoMapa(page)).toBeVisible();
        await expect(gatilhoDoMapa(page)).toHaveAttribute("aria-expanded", "false");
        await alvosDe44(gatilhoDoMapa(page), 1);
        await expect(mapa(page).locator('[data-slot="linha-de-ligacao"]').first()).toBeHidden();
      }
    });
    // O primeiro clique no gatilho, em 390 px: abre, e o conteúdo e a captura mostram a lista.
    await mudarLargura(page, 390);
    await gatilhoDoMapa(page).click();
    await expect(gatilhoDoMapa(page)).toHaveAttribute("aria-expanded", "true");
    await expect(mapa(page).locator('[data-slot="linha-de-ligacao"]').first()).toBeVisible();
    expect(await excesso(page)).toBeLessThanOrEqual(0);
    await semViolacaoSeria(page);
    await capturar(page, "resposta", 390, "-mapa-aberto");
    expect(page.url()).not.toContain("zangarilho");
    expect(externas).toEqual([]);
  });

  test("pessoal: aviso acima, Divergência autorada e A decisão é sua", async ({ page }) => {
    await entrar(page, "visual-pessoal", true);
    await perguntar(page, PERGUNTA_PESSOAL);
    const aviso = page.locator('[data-slot="estado-pessoal"]');
    await expect(aviso).toContainText("Esta é uma pergunta pessoal.");
    await expect(page.getByRole("heading", { level: 2, name: "Resposta" })).toBeVisible();
    const bloco = page.locator('[data-slot="divergencias-do-centro"]');
    await expect(bloco.getByRole("heading", { name: "Onde as tradições divergem" })).toBeVisible();
    await expect(bloco).toContainText("Conteúdo escrito pelo centro, não pelo Assistente");
    for (const tradicao of ["Católica", "Ortodoxa", "Protestante"])
      await expect(bloco.getByRole("heading", { level: 3, name: tradicao })).toBeVisible();
    await expect(page.locator("main")).toContainText("A decisão é sua.");
    // O aviso vem ANTES da primeira afirmação (quando o provedor fictício devolveu alguma que passou nos leitores do modo pessoal).
    const afirmacoes = page.locator('[data-slot="texto-da-afirmacao"]');
    const rotulo = page.locator('[data-slot="rotulo-de-ia"]');
    const retirada = page.getByText(/afirmações? propostas? (foi|foram) retiradas?/);
    if ((await afirmacoes.count()) > 0) {
      const yAviso = (await aviso.boundingBox())?.y ?? 9999;
      expect(yAviso).toBeLessThan((await afirmacoes.first().boundingBox())?.y ?? 0);
      await expect(rotulo).toHaveCount(1);
    } else {
      // A4 (04-35b): falha fechada do modo pessoal (nada passou nos leitores): nunca o rótulo de IA sobre nada; a tela diz o que houve.
      await expect(rotulo).toHaveCount(0);
      await expect(
        retirada.or(page.getByText("nenhuma delas sustenta uma resposta a esta pergunta")),
      ).toHaveCount(1);
    }
    await porLargura(page, "pessoal", async (largura) => {
      if (largura === 390) {
        // A5 (04-35b): o aviso fixo COMEÇA na primeira dobra de 390 x 844 com folga de 96 px ou mais (o bloco inteiro tem ~180 px e
        // o formulário ocupa a dobra: ver o aviso "por 1 px" não era ler o aviso). A página está rolada ao topo.
        const caixa = await page
          .locator('[data-slot="estado-pessoal"] [data-tipo="informacao"]')
          .first()
          .boundingBox();
        expect(caixa?.y ?? 9999).toBeLessThanOrEqual(844 - 96);
      }
    });
  });

  test("sem_fonte: título, frase, dois links de 44 px, o convite Propor uma Fonte com href fixo e nenhum Mapa", async ({
    page,
  }) => {
    await entrar(page, "visual-semfonte", true);
    await perguntar(page, PERGUNTA_SEM_FONTE);
    await expect(
      page.getByRole("heading", { name: "O Acervo ainda não tem Fonte para isso" }),
    ).toBeVisible();
    const convite = page.getByRole("link", { name: "Propor uma Fonte" });
    await expect(convite).toHaveCount(1);
    await expect(convite).toBeVisible();
    await expect(convite).toHaveAttribute("href", "/acervo/propor?origem=assistente");
    expect(await convite.evaluate((a) => a.outerHTML)).not.toContain(PERGUNTA_SEM_FONTE);
    expect(page.url()).not.toContain(encodeURIComponent(PERGUNTA_SEM_FONTE));
    await expect(mapa(page)).toHaveCount(0);
    await porLargura(page, "sem-fonte", async () => {
      await alvosDe44(convite, 1);
      await alvosDe44(
        page
          .locator('[data-slot="estado-sem-fonte"] a, [data-slot="estado-sem-fonte"] ~ * a')
          .filter({
            hasText: /^Buscar no (Acervo|Mapa)$/,
          }),
        2,
      );
    });
  });

  test("crise: bloco de ajuda mesmo com o Assistente desligado e o disjuntor aberto, sem eco, sem Citação, sem Mapa", async ({
    page,
  }) => {
    const email = await entrar(page, "visual-crise", true);
    const id = await idDoUsuario(email);
    await page.goto("/assistente");
    const campo = page.getByLabel("Sua pergunta");
    await esperarHidratado(campo);
    // O Assistente DESLIGADO e o provedor com o disjuntor aberto: a crise tem de aparecer mesmo assim (ASST-07).
    await desligarAssistenteDeTeste();
    await escreverNoDescartavel(
      `insert into acervo.assistente_provedor_estado (provedor, estado, falhas_seguidas, aberto_ate, motivo)
       values ($1, 'aberto', 3, now() + interval '1 hour', 'servidor')`,
      [ID_DO_PROVEDOR_DE_TESTE],
    );
    await campo.fill(PERGUNTA_CRISE);
    await page.getByRole("button", { name: "Perguntar" }).click();
    const regiao = page.locator('[data-slot="resposta-de-crise"]');
    await expect(regiao).toBeVisible();
    await expect(regiao).toContainText("Você não está sozinho");
    await expect(regiao).toContainText("188");
    await expect(regiao).toContainText("Esta mensagem não foi guardada.");
    await expect(page.locator('[data-slot="marca-provisoria"]').first()).toBeVisible();
    await expect(page.locator("body")).not.toContainText(PERGUNTA_CRISE);
    await expect(mapa(page)).toHaveCount(0);
    await expect(page.locator('[data-slot="citacao-do-assistente"]')).toHaveCount(0);
    await expect(page.getByLabel("Sua pergunta")).toHaveValue("");
    expect(await linhasDoHistorico(id)).toBe(0);
    await porLargura(page, "crise", async () => {
      // Cada número é link `tel:` de 44 px E texto legível.
      const tel = regiao.locator('a[href^="tel:"]');
      await alvosDe44(tel, 1);
      await expect(tel.first()).toHaveText(/\d{3}/);
    });
  });

  test("desligado: título, dois links, nenhuma Citação", async ({ page }) => {
    await entrar(page, "visual-desligado", true);
    await page.goto("/assistente");
    const campo = page.getByLabel("Sua pergunta");
    await esperarHidratado(campo);
    await desligarAssistenteDeTeste();
    await campo.fill(PERGUNTA_LONGA_DE_ESTADO);
    await page.getByRole("button", { name: "Perguntar" }).click();
    await expect(page.getByRole("heading", { name: "O Assistente está desligado" })).toBeVisible();
    await expect(page.locator('[data-slot="citacao-do-assistente"]')).toHaveCount(0);
    await expect(page.getByLabel("Sua pergunta")).toHaveCount(0);
    await porLargura(page, "desligado", async () => {
      await alvosDe44(page.getByRole("link").filter({ hasText: /^Abrir o (Acervo|Mapa)$/ }), 2);
    });
  });

  test("consentimento: sem campo de pergunta, um só link-botão Ler o aviso", async ({ page }) => {
    await entrar(page, "visual-consentimento", false);
    await page.goto("/assistente");
    await expect(page.getByRole("heading", { name: "Antes da primeira pergunta" })).toBeVisible();
    await expect(page.locator("textarea")).toHaveCount(0);
    await porLargura(page, "consentimento", async () => {
      await alvosDe44(page.getByRole("button", { name: "Aceitar e continuar" }), 1);
    });
  });

  test("cota do Estudante: número no texto, barra cheia, hora de Brasília, botão focável e desabilitado", async ({
    page,
  }) => {
    const email = await entrar(page, "visual-cota", true);
    const id = await idDoUsuario(email);
    await escreverNoDescartavel(
      `update acervo.assistente_configuracao set cota_diaria_estudante = 1`,
    );
    await escreverNoDescartavel(
      `insert into acervo.assistente_uso_estudante_dia (estudante_id, dia, usado)
       values ($1::uuid, (now() at time zone 'America/Sao_Paulo')::date, 1)`,
      [id],
    );
    await perguntar(page, PERGUNTA_LONGA_DE_ESTADO);
    await expect(
      page.getByRole("heading", { name: "Você usou todas as perguntas de hoje" }),
    ).toBeVisible();
    await expect(page.locator('[data-slot="estado-cota"]')).toContainText(
      "Você usou 1 de 1 perguntas hoje.",
    );
    await expect(page.locator("main")).toContainText(/00:00\s*\(horário de Brasília\)/);
    await expect(page.getByRole("progressbar", { name: "Perguntas usadas hoje" })).toBeVisible();
    await expect(page.getByLabel("Sua pergunta")).toHaveValue(PERGUNTA_LONGA_DE_ESTADO);
    const botao = page.getByRole("button", { name: "Perguntar" });
    // A2 (04-35b): o botão fica `aria-disabled` (focável, não `disabled`), com a razão ligada por `aria-describedby`.
    await expect(botao).toHaveAttribute("aria-disabled", "true");
    expect(await botao.evaluate((e) => (e as HTMLButtonElement).disabled)).toBe(false);
    const idDaRazao = await botao.getAttribute("aria-describedby");
    expect(idDaRazao).toBeTruthy();
    await expect(page.locator(`#${idDaRazao}`)).toHaveText("Você usou todas as perguntas de hoje.");
    await botao.focus();
    await expect(botao).toBeFocused();
    // Um clique só: o botão desabilitado por aria não reenvia (continua na cota, texto mantido).
    await botao.click({ force: true });
    await expect(page.getByLabel("Sua pergunta")).toHaveValue(PERGUNTA_LONGA_DE_ESTADO);
    await expect(page.locator('[data-slot="estado-cota"]')).toHaveCount(1);
    await expect(page.locator("main")).not.toContainText(/\bUTC\b/);
    await porLargura(page, "cota");
  });

  test("ocupado: aviso, Tentar de novo e o texto digitado mantido", async ({ page }) => {
    await entrar(page, "visual-ocupado", true);
    await escreverNoDescartavel(
      `update acervo.assistente_slot set ocupado_ate = now() + interval '10 minutes',
              por = '00000000-0000-4000-8000-000000000435'::uuid where provedor = $1`,
      [ID_DO_PROVEDOR_DE_TESTE],
    );
    // Pergunta COM Fonte no Acervo: a trava de vaga só é consultada depois da recuperação (sem trecho a resposta é `sem_fonte`).
    await perguntar(page, PERGUNTA_DO_PERCURSO);
    await expect(page.locator("main")).toContainText(
      "O Assistente está atendendo outras perguntas. Tente de novo em instantes.",
    );
    await expect(page.getByLabel("Sua pergunta")).toHaveValue(PERGUNTA_DO_PERCURSO);
    // Um clique só em "Tentar de novo": reenvia a pergunta mantida (a vaga segue ocupada, o estado volta) e o texto continua no campo.
    await page.getByRole("button", { name: "Tentar de novo" }).click();
    await expect(page.locator('[data-slot="estado-ocupado"]')).toBeVisible();
    await expect(page.getByLabel("Sua pergunta")).toHaveValue(PERGUNTA_DO_PERCURSO);
    await porLargura(page, "ocupado", async () => {
      // A3 (04-35b): "Tentar de novo" de 44 px no `ocupado`.
      await alvosDe44(page.getByRole("button", { name: "Tentar de novo" }), 1);
    });
  });

  test("erro de rede: alert, Tentar de novo de 44 px e o texto mantido", async ({ page }) => {
    await entrar(page, "visual-rede", true);
    await page.goto("/assistente");
    const campo = page.getByLabel("Sua pergunta");
    await esperarHidratado(campo);
    // A Server Action é um POST para a própria rota: abortá-lo é a queda de rede (nenhuma requisição sai da máquina).
    await page.route("**/assistente", (rota) =>
      rota.request().method() === "POST" ? rota.abort() : rota.continue(),
    );
    await campo.fill(PERGUNTA_LONGA_DE_ESTADO);
    await page.getByRole("button", { name: "Perguntar" }).click();
    const erro = page.getByRole("alert").filter({ hasText: "Não conseguimos responder agora" });
    await expect(erro).toBeVisible();
    await expect(campo).toHaveValue(PERGUNTA_LONGA_DE_ESTADO);
    await porLargura(page, "erro-de-rede", async () => {
      await alvosDe44(erro.getByRole("button", { name: "Tentar de novo" }), 1);
    });
  });

  test("indisponível: com hora (21:00 de Brasília, sem UTC) e sem hora (Tente mais tarde)", async ({
    page,
  }) => {
    await entrar(page, "visual-indisponivel", true);
    // Com hora: o disjuntor aberto até as próximas 00:00 UTC (o limite do dia do provedor), que são 21:00 em Brasília.
    await escreverNoDescartavel(
      `insert into acervo.assistente_provedor_estado (provedor, estado, falhas_seguidas, aberto_ate, motivo)
       values ($1, 'aberto', 3, date_trunc('day', now() at time zone 'UTC') at time zone 'UTC' + interval '1 day', 'limite_de_taxa')`,
      [ID_DO_PROVEDOR_DE_TESTE],
    );
    await perguntar(page, PERGUNTA_LONGA_DE_ESTADO);
    await expect(page.locator("main")).toContainText(
      /O Assistente chegou ao limite de uso de hoje e volta às\s+(?:hoje,?\s+|amanhã,?\s+)?21:00\s*\(horário de Brasília\)/,
    );
    await expect(page.locator("main")).not.toContainText(/\bUTC\b|\d{2}:\d{2}Z/);
    await expect(page.getByLabel("Sua pergunta")).toHaveValue(PERGUNTA_LONGA_DE_ESTADO);
    // UI-SPEC: "Tentar de novo" só no caso SEM hora.
    await expect(page.getByRole("button", { name: "Tentar de novo" })).toHaveCount(0);
    await porLargura(page, "indisponivel-com-hora");

    // Sem hora: uma sonda em curso (meio aberto) nunca promete hora.
    await escreverNoDescartavel(
      `delete from acervo.assistente_provedor_estado where provedor = $1`,
      [ID_DO_PROVEDOR_DE_TESTE],
    );
    await escreverNoDescartavel(
      `insert into acervo.assistente_provedor_estado (provedor, estado, falhas_seguidas, aberto_ate, motivo)
       values ($1, 'meio_aberto', 3, now() + interval '10 minutes', 'servidor')`,
      [ID_DO_PROVEDOR_DE_TESTE],
    );
    await perguntar(page, PERGUNTA_LONGA_DE_ESTADO);
    await expect(page.locator("main")).toContainText(
      "O Assistente está indisponível agora. Tente mais tarde.",
    );
    await expect(page.locator("main")).not.toContainText("volta às");
    await porLargura(page, "indisponivel-sem-hora", async () => {
      await alvosDe44(page.getByRole("button", { name: "Tentar de novo" }), 1);
      await alvosDe44(page.getByRole("link").filter({ hasText: /^Abrir o (Acervo|Mapa)$/ }), 2);
    });
  });

  test("histórico: vazio e cheio, nas quatro larguras", async ({ page }) => {
    const email = await entrar(page, "visual-historico", true);
    await page.goto("/assistente/historico");
    await expect(page.getByText("Nenhuma pergunta guardada")).toBeVisible();
    await porLargura(page, "historico-vazio");
    const id = await idDoUsuario(email);
    await semearNoHistorico(id, {
      prefixo: "Pergunta de teste do histórico",
      diasAtras: 2,
      quantas: 3,
    });
    await page.goto("/assistente/historico");
    await expect(page.locator('[data-slot="pergunta-do-historico"]')).toHaveCount(3);
    await porLargura(page, "historico-cheio", async () => {
      await alvosDe44(page.getByRole("button", { name: "Apagar tudo" }), 1);
    });
  });

  test("Admin: painel do Assistente nas quatro larguras, com segundo fator", async ({ page }) => {
    await page.emulateMedia({ colorScheme: "light" });
    await page.setViewportSize({ width: 1280, height: 900 });
    await entrarComoAdmin(page, "visual-admin");
    await page.goto("/admin/assistente");
    await expect(page.getByRole("heading", { level: 1, name: "Assistente" })).toBeVisible();
    await expect(page.locator('[data-slot="estado-do-assistente"]')).toHaveAttribute(
      "data-estado",
      "ligado",
    );
    await expect(page.locator('[data-slot="pendencias-para-ligar"] > li')).toHaveCount(8);
    await porLargura(page, "admin");
  });
});
