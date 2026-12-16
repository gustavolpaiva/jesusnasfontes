import { randomBytes } from "node:crypto";
import { expect as esperar, type Locator, type Page, test } from "@playwright/test";
import { esperarRefreshDaDecisao, seguirAteAchar } from "../../support/fila-paginada";
import { esperarHidratado } from "../../support/hidratacao";
import { entrarComoAdmin } from "../../support/login-admin-e2e";
import {
  contar,
  convidarParaTeste,
  emailDeTeste,
  entrarPorLink,
  escrever,
  idDoUsuario,
  lerTexto,
} from "../../support/login-e2e";
import {
  conferirBancoDescartavel,
  limparPropostasRegistradas,
  type PropostasRegistradas,
  registrarPropostasDoDono,
} from "../../support/propostas-de-fonte-e2e";

// O PERCURSO INTEIRO da Proposta de fonte (plano 05-19; TRACER 3/3 (b); PROP-01, PROP-03, PROP-04, PROP-05; T-05-54, T-05-55). É o teste que
// costura as telas de planos diferentes (envio 05-15, fila 05-16, decisão 05-18, "Minhas propostas" 05-17): só pela interface, com DOIS
// contextos de navegador (Estudante e Admin com segundo fator), nos dois sentidos (aprovar e recusar). Nada é semeado: as Propostas nascem
// do formulário e as decisões do diálogo. Toda asserção olha só linhas da PRÓPRIA execução (marcador único no título e Estudantes
// criados aqui), nunca totais globais; o que se conta do Acervo é relativo (antes x depois, na mesma página).
//
// Critério declarado ANTES de olhar (costura): (1) o que o Estudante enviou chega à fila do Admin com os mesmos textos; (2) a decisão
// do Admin chega ao Estudante com a mesma situação e o mesmo motivo; (3) o motivo da decisão só aparece para o dono da Proposta;
// (4) o endereço nunca vira `<a>`/`href` em nenhuma das três telas; (5) e-mail nunca aparece ao Admin; (6) a ordem e a contagem de
// "Minhas propostas" acompanham as decisões (mais nova primeiro); (7) nada novo no Acervo e nenhuma Fonte/ficha criada; (8) nenhuma
// requisição sai do servidor do teste.
test.describe.configure({ mode: "default", timeout: 240_000 });
const expect = esperar.configure({ timeout: 30000 });

const FILA = "/admin/acervo/propostas";
const MINHAS = "/acervo/propostas";
const PROPOR = "/acervo/propor";
const MENSAGEM_APROVADA =
  "Tarefa de ficha criada em rascunho. Nada foi publicado para os Estudantes.";
const MENSAGEM_RECUSADA = "Proposta recusada. O Estudante vai ver o motivo.";

const marca = randomBytes(5).toString("hex");
const campos = (n: 1 | 2) => ({
  autor: `Percurso autor${n} ${marca}`,
  titulo: `Percurso obra${n} ${marca}`,
  edicao: `Percurso edicao${n} ${marca}`,
  motivo: `Percurso motivo do Estudante ${n} ${marca}`,
  endereco: `https://exemplo.invalid/percurso-${n}-${marca}`,
});
const MOTIVO_APROVADA = `Percurso decisao aprovada ${marca}: vale escrever a ficha desta obra.`;
const MOTIVO_RECUSADA = `Percurso decisao recusada ${marca}: já há uma edição desta obra no Acervo.`;

const donos: string[] = [];

// Só o que esta execução criou: o percurso afirma cada Proposta que o formulário gerou (`registrarPropostasDoDono`: conta exata + IDs).
// A limpeza apaga só esses IDs (e as tarefas de ficha delas), no banco descartável e sob o teto do helper; uma Proposta a mais, aborta.
const registro: PropostasRegistradas = new Map();

test.afterAll(async () => {
  conferirBancoDescartavel(process.env.DATABASE_URL_OWNER);
  await limparPropostasRegistradas(registro, donos);
});

const linhaDaFila = (page: Page, t: string) =>
  page.locator('[data-slot="proposta-da-fila"]').filter({ hasText: t });
const minha = (page: Page, t: string) =>
  page.locator('[data-slot="proposta-minha"]').filter({ hasText: t });
const dialogo = (page: Page) => page.getByRole("alertdialog");

/** Vigia o que sai do navegador: toda requisição http(s) tem de ser do próprio servidor do teste. */
function vigiar(page: Page): string[] {
  const urls: string[] = [];
  page.on("request", (r) => urls.push(r.url()));
  return urls;
}
function foraDoServidor(urls: string[], origem: string): string[] {
  return urls.filter((u) => /^https?:/.test(u) && new URL(u).origin !== origem);
}

async function propor(page: Page, v: ReturnType<typeof campos>) {
  await page.goto(PROPOR);
  const enviar = page.getByRole("button", { name: "Enviar proposta", exact: true });
  await esperarHidratado(enviar);
  await page.getByLabel("Autor", { exact: true }).fill(v.autor);
  await page.getByLabel("Título", { exact: true }).fill(v.titulo);
  await page.getByLabel("Edição", { exact: true }).fill(v.edicao);
  await page.getByLabel("Motivo", { exact: true }).fill(v.motivo);
  await page.getByLabel("Endereço (opcional)", { exact: true }).fill(v.endereco);
  await expect(enviar).toBeEnabled();
  await enviar.click();
  await expect(page.getByRole("heading", { level: 2, name: "Proposta enviada" })).toBeVisible();
}

/** A fila pagina por cursor: segue "Mostrar mais" até achar a linha da própria execução (nunca presume que cabe na 1ª página). */
async function acharNaFila(page: Page, filtro: string, t: string): Promise<Locator> {
  await page.goto(`${FILA}?filtro=${filtro}`);
  await expect(page.getByRole("heading", { level: 1, name: "Propostas de fonte" })).toBeVisible();
  // O apoio comum espera a URL nova depois de cada "Mostrar mais": sem isso, a navegação suave em voo prendia a decisão seguinte.
  await seguirAteAchar(page, linhaDaFila(page, t), 30);
  return linhaDaFila(page, t);
}

async function decidir(
  page: Page,
  t: string,
  verbo: "Aprovar" | "Recusar",
  motivo: string,
  mensagem: string,
) {
  const linha = await acharNaFila(page, "pendentes", t);
  await expect(linha).toHaveCount(1);
  const botao = linha.getByRole("button", { name: verbo, exact: true });
  await esperarHidratado(botao);
  await expect(botao).toBeEnabled();
  await botao.click();
  const d = dialogo(page);
  await expect(d).toBeVisible();
  await d.getByLabel("Motivo da decisão").fill(motivo);
  await d.getByRole("button", { name: verbo, exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: mensagem })).toBeVisible();
  await expect(dialogo(page)).toHaveCount(0);
  // A tela chama `router.refresh()` depois de decidir; o `goto` seguinte era interrompido por ele (rodada de 16/12, a mesma classe
  // de retornos/percurso). A linha sair dos Pendentes é o sinal de que o refresh pousou.
  await esperarRefreshDaDecisao(linha);
}

const idDaProposta = (titulo: string) =>
  lerTexto("select id::text as t from privado.proposta_de_fonte where titulo = $1", [titulo]);
const daExecucao = (donoA: string) => ({
  tarefas: () =>
    contar(
      `select count(*) as n from admin.tarefa_de_ficha t join privado.proposta_de_fonte p on p.id = t.proposta_id
        where p.estudante_id = $1`,
      [donoA],
    ),
  rascunhos: () =>
    contar(
      `select count(*) as n from admin.tarefa_de_ficha t join privado.proposta_de_fonte p on p.id = t.proposta_id
        where p.estudante_id = $1 and t.estado = 'rascunho' and t.autor = p.autor and t.titulo = p.titulo and t.edicao = p.edicao`,
      [donoA],
    ),
  // O que uma aprovação poderia criar no Acervo, só com os títulos desta execução.
  fontes: () =>
    contar("select count(*) as n from acervo.fonte where titulo like $1", [
      `Percurso obra%${marca}`,
    ]),
  fichas: () =>
    contar(
      "select count(*) as n from acervo.ficha f join acervo.fonte o on o.id = f.fonte_id where o.titulo like $1",
      [`Percurso obra%${marca}`],
    ),
});

test("o percurso inteiro: o Estudante propõe, o Admin decide, o Estudante vê (aprovar e recusar)", async ({
  page,
  browser,
}) => {
  const um = campos(1);
  const dois = campos(2);

  // Duas sessões reais em contextos separados: o Estudante (esta página) e o Admin com segundo fator.
  const emailA = emailDeTeste("percurso-a");
  const emailB = emailDeTeste("percurso-b");
  await convidarParaTeste(emailA);
  await convidarParaTeste(emailB);
  await entrarPorLink(page, emailA);
  const donoA = await idDoUsuario(emailA);
  donos.push(donoA, await idDoUsuario(emailB));
  const origem = new URL(page.url()).origin;
  const urlsDoEstudante = vigiar(page);

  const contextoDoAdmin = await browser.newContext();
  const contextoDeB = await browser.newContext();
  try {
    const admin = await contextoDoAdmin.newPage();
    const urlsDoAdmin = vigiar(admin);
    const adminDeTeste = await entrarComoAdmin(admin, "admin-percurso");
    const outro = await contextoDeB.newPage();
    const urlsDeB = vigiar(outro);
    await entrarPorLink(outro, emailB);

    const db = daExecucao(donoA);
    expect(await db.tarefas()).toBe(0);

    // Nada do percurso existe no Acervo antes (só títulos desta execução; nunca total nem contagem da lista, que é estado compartilhado).
    expect(await db.fontes()).toBe(0);
    expect(await db.fichas()).toBe(0);

    // 1) O Estudante propõe a primeira e a vê Pendente, com os textos que digitou.
    await propor(page, um);
    await registrarPropostasDoDono(registro, donoA, 1);
    await page.getByRole("link", { name: "Ver minhas propostas" }).click();
    await expect(page).toHaveURL(/\/acervo\/propostas$/);
    const m1 = minha(page, um.titulo);
    await expect(m1).toHaveCount(1);
    await expect(m1.locator('[data-slot="selo-de-situacao"]')).toContainText("Pendente");
    await expect(m1).toContainText(um.autor);
    await expect(m1).toContainText(um.edicao);
    await expect(m1.locator('[data-slot="motivo-da-decisao"]')).toHaveCount(0);
    expect(await idDaProposta(um.titulo)).toMatch(/^[0-9a-f-]{36}$/);

    // 2) O Admin a acha na fila pelos MESMOS textos; endereço só como texto; nada do Estudante além do identificador curto.
    const naFila = await acharNaFila(admin, "pendentes", um.titulo);
    await expect(naFila).toHaveCount(1);
    await expect(naFila).toContainText(um.autor);
    await expect(naFila).toContainText(um.edicao);
    await expect(naFila.locator('[data-slot="motivo-da-proposta"]')).toContainText(um.motivo);
    await expect(naFila.locator('[data-slot="endereco"]')).toHaveText(um.endereco);
    await expect(naFila.locator("a")).toHaveCount(0);
    await expect(admin.locator(`a[href*="${marca}"]`)).toHaveCount(0);
    const donoCurto = (await naFila.locator("code").first().textContent()) ?? "";
    expect(donoCurto).toBe(donoA.slice(0, 8));
    let corpoDoAdmin = ((await admin.locator("body").textContent()) ?? "").toLowerCase();
    expect(corpoDoAdmin).not.toContain(emailA.toLowerCase());
    expect(corpoDoAdmin).not.toContain(emailB.toLowerCase());

    // 3) O Admin aprova com motivo: a tarefa de ficha em rascunho nasce; a Proposta vai a Aprovadas com o selo da tarefa.
    await decidir(admin, um.titulo, "Aprovar", MOTIVO_APROVADA, MENSAGEM_APROVADA);
    expect(await db.tarefas()).toBe(1);
    expect(await db.rascunhos()).toBe(1);
    await registrarPropostasDoDono(registro, donoA, 1, [], 1);
    const aprovadaNaFila = await acharNaFila(admin, "aprovadas", um.titulo);
    await expect(aprovadaNaFila).toHaveCount(1);
    await expect(aprovadaNaFila.getByText("Tarefa de ficha em rascunho")).toBeVisible();
    await expect(aprovadaNaFila).toContainText(MOTIVO_APROVADA);
    await expect(aprovadaNaFila.locator("a")).toHaveCount(0);
    expect(await linhaDaFila(admin, um.titulo).count()).toBe(1);
    await admin.goto(`${FILA}?filtro=pendentes`);
    await expect(linhaDaFila(admin, um.titulo)).toHaveCount(0);

    // 4) O Estudante recarrega e vê Aprovada com o motivo do Admin; sem tarefa, sem Admin, sem endereço, sem ligação.
    await page.goto(MINHAS);
    const m1b = minha(page, um.titulo);
    await expect(m1b).toHaveCount(1);
    await expect(m1b.locator('[data-slot="selo-de-situacao"]')).toContainText("Aprovada");
    await expect(m1b.locator('[data-slot="motivo-da-decisao"]')).toContainText(MOTIVO_APROVADA);
    await expect(m1b).not.toContainText("Tarefa de ficha");
    await expect(m1b.locator("a")).toHaveCount(0);

    // 5) Segunda Proposta: pendente, depois recusada com motivo. A ordem e a contagem seguem as decisões.
    await propor(page, dois);
    await registrarPropostasDoDono(registro, donoA, 2, [], 1);
    await page.goto(MINHAS);
    const itens = page.locator('[data-slot="proposta-minha"]').filter({ hasText: marca });
    await expect(itens).toHaveCount(2);
    // Mais nova primeiro: a segunda (pendente) antes da primeira (aprovada).
    await expect(itens.nth(0)).toContainText(dois.titulo);
    await expect(itens.nth(0).locator('[data-slot="selo-de-situacao"]')).toContainText("Pendente");
    await expect(itens.nth(1)).toContainText(um.titulo);
    await expect(itens.nth(1).locator('[data-slot="selo-de-situacao"]')).toContainText("Aprovada");

    await decidir(admin, dois.titulo, "Recusar", MOTIVO_RECUSADA, MENSAGEM_RECUSADA);
    expect(await db.tarefas()).toBe(1);
    expect(await db.rascunhos()).toBe(1);

    await page.goto(MINHAS);
    const itensDepois = page.locator('[data-slot="proposta-minha"]').filter({ hasText: marca });
    await expect(itensDepois).toHaveCount(2);
    await expect(itensDepois.nth(0)).toContainText(dois.titulo);
    await expect(itensDepois.nth(0).locator('[data-slot="selo-de-situacao"]')).toContainText(
      "Recusada",
    );
    await expect(itensDepois.nth(0).locator('[data-slot="motivo-da-decisao"]')).toContainText(
      MOTIVO_RECUSADA,
    );
    await expect(itensDepois.nth(1)).toContainText(um.titulo);
    await expect(itensDepois.nth(1).locator('[data-slot="selo-de-situacao"]')).toContainText(
      "Aprovada",
    );
    // O motivo de cada decisão está na SUA Proposta, nunca trocado.
    await expect(itensDepois.nth(0)).not.toContainText(MOTIVO_APROVADA);
    await expect(itensDepois.nth(1)).not.toContainText(MOTIVO_RECUSADA);

    // A fila do Admin: a recusada em Recusadas (sem selo de tarefa), a aprovada só em Aprovadas, nada ficou pendente.
    const recusadaNaFila = await acharNaFila(admin, "recusadas", dois.titulo);
    await expect(recusadaNaFila).toHaveCount(1);
    await expect(recusadaNaFila).toContainText(MOTIVO_RECUSADA);
    await expect(recusadaNaFila.getByText("Tarefa de ficha em rascunho")).toHaveCount(0);
    await expect(recusadaNaFila.locator("a")).toHaveCount(0);
    await expect(linhaDaFila(admin, um.titulo)).toHaveCount(0);
    await admin.goto(`${FILA}?filtro=pendentes`);
    await expect(linhaDaFila(admin, marca)).toHaveCount(0);
    corpoDoAdmin = ((await admin.locator("body").textContent()) ?? "").toLowerCase();
    expect(corpoDoAdmin).not.toContain(emailA.toLowerCase());
    expect(corpoDoAdmin).not.toContain(adminDeTeste.endereco.toLowerCase());

    // 6) Endereço: nunca é ligação, e na tela do Estudante nem aparece (Minhas e a tela de envio já enviada).
    for (const alvo of [page, admin]) {
      await expect(alvo.locator('a[href*="exemplo.invalid"]')).toHaveCount(0);
    }
    const corpoDoEstudante = (await page.locator("body").textContent()) ?? "";
    expect(corpoDoEstudante).not.toContain(um.endereco);
    expect(corpoDoEstudante).not.toContain(dois.endereco);

    // 7) Um segundo Estudante nunca vê as Propostas do primeiro, nem as decisões; e a fila do Admin não é dele.
    await outro.goto(MINHAS);
    await expect(outro.getByRole("heading", { level: 1, name: "Minhas propostas" })).toBeVisible();
    await expect(outro.locator('[data-slot="proposta-minha"]')).toHaveCount(0);
    const corpoDeB = (await outro.locator("body").textContent()) ?? "";
    for (const texto of [um.titulo, dois.titulo, um.autor, MOTIVO_APROVADA, MOTIVO_RECUSADA]) {
      expect(corpoDeB).not.toContain(texto);
    }
    await outro.goto(FILA);
    await expect(linhaDaFila(outro, marca)).toHaveCount(0);
    expect((await outro.locator("body").textContent()) ?? "").not.toContain(MOTIVO_APROVADA);

    // 8) PROP-04: nada do percurso no Acervo do Estudante, só por títulos/marcador DESTA execução (outro teste pode criar e remover Fontes
    // publicadas a qualquer momento: o total da lista não vale). Prova da classe: uma Fonte publicada de OUTRO título criada no meio NÃO
    // reprova; controle positivo: uma Fonte com título do percurso É acusada.
    const slugAlheio = `fonte-alheia-${randomBytes(5).toString("hex")}`;
    const slugIndevido = `fonte-indevida-${randomBytes(5).toString("hex")}`;
    const inserir = (slug: string, titulo: string) =>
      escrever(
        `insert into acervo.fonte (slug, titulo, nivel, tipo_texto, idioma, licenca, origem_nome, origem_url, publicada)
         values ($1, $2, 'primaria', 'integral', 'en', 'dp-anterior-1929', 'Origem de teste', 'https://exemplo.invalid/origem', true)`,
        [slug, titulo],
      );
    const apagar = (slug: string) => escrever("delete from acervo.fonte where slug = $1", [slug]);
    const acervoSemOPercurso = async () => {
      await page.goto("/acervo");
      await expect(page.getByRole("heading", { level: 1, name: "Acervo" })).toBeVisible();
      const corpo = (await page.locator("body").textContent()) ?? "";
      return !corpo.includes(marca) && (await db.fontes()) === 0 && (await db.fichas()) === 0;
    };
    try {
      await inserir(slugAlheio, "Fonte alheia de outro teste");
      expect(await acervoSemOPercurso()).toBe(true);
      await inserir(slugIndevido, `Percurso obra1 ${marca}`);
      expect(await acervoSemOPercurso()).toBe(false);
    } finally {
      await apagar(slugIndevido);
      await apagar(slugAlheio);
    }
    expect(await acervoSemOPercurso()).toBe(true);
    expect(await db.tarefas()).toBe(1);
    expect(await db.rascunhos()).toBe(1);
    expect(
      await contar(
        `select count(*) as n from admin.decisao_de_proposta_de_fonte d join privado.proposta_de_fonte p on p.id = d.proposta_id
          where p.estudante_id = $1`,
        [donoA],
      ),
    ).toBe(2);

    // 9) Nenhuma requisição saiu do servidor do teste, em nenhuma das três sessões; controle positivo: houve tráfego.
    for (const urls of [urlsDoEstudante, urlsDoAdmin, urlsDeB]) {
      expect(urls.length).toBeGreaterThan(5);
      expect(foraDoServidor(urls, origem)).toEqual([]);
    }
  } finally {
    await contextoDoAdmin.close();
    await contextoDeB.close();
  }
});
