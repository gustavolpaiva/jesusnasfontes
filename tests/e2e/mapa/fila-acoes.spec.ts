import { expect as esperar, type Locator, type Page, test } from "@playwright/test";
import { paraEndereco } from "../../../src/modules/mapa/endereco-da-passagem";
import { FILA, PASSAGEM } from "../../../src/modules/mapa/textos";
import { esperarHidratado } from "../../support/hidratacao";
import { entrarComoAdmin } from "../../support/login-admin-e2e";
import { convidarParaTeste, emailDeTeste, entrarPorLink, escrever } from "../../support/login-e2e";
import { ELEMENTOS } from "../../support/mapa-semente";
import { confirmarSegundoFator } from "../../support/segundo-fator-e2e";
import { criarSessaoDeTeste } from "../../support/sessao-admin-banco";

// As três ações da fila de revisão do Mapa e os erros de ato, em navegador (MAPA-09, MAPA-08, D-06; UI-SPEC tela 7; plano 03-48).
// O plano 03-47 só provou isto por unidade e pela marcação do servidor; aqui o clique, o diálogo, o foco, a trava de uma escrita
// por vez e o efeito sobre o que o Estudante lê são provados de verdade. O Admin é SINTÉTICO, com segundo fator pelos auxiliares
// de e2e; nenhum dado real é lido nem escrito.
//
// Cada teste semeia a PRÓPRIA Ligação inferida (chave natural própria, numa Passagem própria de Mateus 24 ou 25, por projeto do
// Playwright), então nenhum teste afirma um total e nenhum depende de outro. Os erros de ato são FORÇADOS (a lição da Fase 2: defeito
// desta classe aparece no primeiro clique e sob corrida) e cada um prova também, lendo o banco, que NADA foi alterado.
//
// NÃO EXERCIDO aqui: "as duas propostas dos modelos no topo da escolha de Tema quando há discordância". `ItemDaFila.discordancia`
// ainda é sempre nula (o plano 29 define onde se grava o que cada modelo propôs); o código e a prova de unidade existem desde o 03-47.
test.skip(
  !!process.env.E2E_CONTEUDO_DIR?.includes("conteudo-minimo"),
  "usa o texto real dos evangelhos: rode sem E2E_CONTEUDO_DIR",
);

test.describe.configure({ mode: "default", timeout: 180_000 });
const expect = esperar.configure({ timeout: 30000 });

const FILA_URL = "/admin/mapa/revisao";

let projeto = "";
// biome-ignore lint/correctness/noEmptyPattern: o Playwright exige o padrão de desestruturação no primeiro argumento
test.beforeAll(async ({}, info) => {
  projeto = info.project.name;
  // Dois Temas do vocabulário fechado (os ids e os nomes são os do `temas-vocabulario.yaml`): o banco só aceita corrigir para Tema
  // que existe, e a tela só oferece os do arquivo. Idempotente e seguro entre os dois projetos.
  await escrever(
    `insert into acervo.mapa_tema (id, nome_pt, descricao_pt, grupo, ordem)
       values ('amor-ao-proximo', 'Amor ao próximo', 'Tema do vocabulário, para o teste da fila.', 'Ensino', 95310),
              ('sermao-do-monte', 'Sermão do Monte', 'Tema do vocabulário, para o teste da fila.', 'Ensino', 95311)
     on conflict (id) do nothing`,
  );
});

// ───────────────────────── o banco, como dono (só para semear e conferir) ─────────────────────────

async function comBanco<T>(f: (c: import("pg").Client) => Promise<T>): Promise<T> {
  const { default: pg } = await import("pg");
  const c = new pg.Client({ connectionString: process.env.DATABASE_URL_OWNER });
  await c.connect();
  try {
    return await f(c);
  } finally {
    await c.end();
  }
}

type Estado = {
  estado_revisao: string;
  exibir: boolean;
  revisado_em: string | null;
  conteudo_hash: string;
  b_id: string | null;
  b_inicio: number | null;
  b_fim: number | null;
  valor_anterior: unknown;
};

async function lerLigacao(id: string): Promise<Estado> {
  return comBanco(async (c) => {
    const r = await c.query<Estado>(
      `select estado_revisao, exibir, revisado_em::text as revisado_em, conteudo_hash, b_id, b_inicio, b_fim, valor_anterior
         from acervo.mapa_ligacao where id = $1`,
      [id],
    );
    if (!r.rows[0]) throw new Error("Ligação semeada não encontrada.");
    return r.rows[0];
  });
}

// Uma Passagem por teste e por projeto: Mateus 24 (computador) e 25 (celular), um versículo por teste, longe das Passagens dos
// outros cenários da semente (Mateus 14, 15, 17, 20, 26 e os versículos 14 do capítulo 1 ao 12).
const VERSICULO_DE: Record<string, number> = {
  confirmar: 1,
  "corrigir-tema": 2,
  "corrigir-paralela": 3,
  remover: 4,
  mudou: 5,
  "segundo-fator": 6,
  servidor: 7,
  offline: 8,
  "clique-duplo": 9,
};

type Semente = { id: string; hash: string; inicio: number; fim: number; endereco: string };

async function semear(
  rotulo: keyof typeof VERSICULO_DE & string,
  { tipo, exibir }: { tipo: "tema" | "paralela"; exibir: boolean },
): Promise<Semente> {
  const capitulo = projeto === "celular" ? 25 : 24;
  const inicio = 40_000_000 + capitulo * 1000 + (VERSICULO_DE[rotulo] as number);
  const chave = `e2e-fila-acoes-${projeto}-${rotulo}`;
  const endereco = paraEndereco(inicio, inicio);
  if (!endereco) throw new Error("sem endereço de Passagem");
  const linha = await comBanco(async (c) => {
    const campos =
      tipo === "tema"
        ? {
            bTipo: "tema",
            bId: ELEMENTOS.temas.fila.id,
            bInicio: null,
            bFim: null,
            metodo: "tema-dois-modelos",
          }
        : {
            bTipo: "passagem",
            bId: null,
            bInicio: 41_006_030,
            bFim: 41_006_044,
            metodo: "robertson-1922",
          };
    // Idempotente e repetível: a repetição de um teste (retry) volta a Ligação ao estado de partida.
    const r = await c.query<{ id: string; conteudo_hash: string }>(
      `insert into acervo.mapa_ligacao
         (tipo, a_inicio, a_fim, b_tipo, b_id, b_inicio, b_fim, origem, conjunto_ou_metodo, versao_do_dado,
          estado_revisao, revisado_em, valor_anterior, exibir, chave_natural)
       values ($1, $2::int, $2::int, $3, $4, $5::int, $6::int, 'inferida', $7, 'teste', 'nao_revisada', null, null, $8::boolean, $9)
       on conflict (chave_natural) do update set
         b_tipo = excluded.b_tipo, b_id = excluded.b_id, b_inicio = excluded.b_inicio, b_fim = excluded.b_fim,
         conjunto_ou_metodo = excluded.conjunto_ou_metodo, estado_revisao = 'nao_revisada', revisado_em = null,
         valor_anterior = null, exibir = excluded.exibir
       returning id, conteudo_hash`,
      [
        tipo,
        inicio,
        campos.bTipo,
        campos.bId,
        campos.bInicio,
        campos.bFim,
        campos.metodo,
        exibir,
        chave,
      ],
    );
    return r.rows[0] as { id: string; conteudo_hash: string };
  });
  return { id: linha.id, hash: linha.conteudo_hash, inicio, fim: inicio, endereco };
}

// ───────────────────────── a tela ─────────────────────────

const itemDe = (page: Page, id: string) => page.locator(`[data-ligacao="${id}"]`);
const aviso = (page: Page) => page.locator('[data-slot="aviso-da-fila"] [role="status"]');

async function abrirFila(page: Page, consulta = "?estado=todas&ate=200"): Promise<void> {
  await page.goto(`${FILA_URL}${consulta}`);
  await expect(page.getByRole("heading", { level: 1, name: FILA.titulo })).toBeVisible();
}

/** Abre o acordeão do item com um clique (depois de o React ligar o gatilho) e devolve o conteúdo aberto. */
async function abrirItem(page: Page, id: string): Promise<{ item: Locator; conteudo: Locator }> {
  const item = itemDe(page, id);
  const gatilho = item.locator('[data-slot="fila-gatilho"]');
  await esperarHidratado(gatilho);
  await gatilho.click();
  await expect(gatilho).toHaveAttribute("aria-expanded", "true");
  const conteudo = item.locator('[data-slot="fila-conteudo"]');
  await expect(conteudo).toBeVisible();
  // O acordeão abre com uma animação de altura e esconde o excesso enquanto ela corre: um clique que o Playwright dá no meio dela, com a
  // máquina carregada, pode cair num botão ainda cortado e se perder. Espera a animação terminar (duas falhas assim em 30 execuções).
  await item.evaluate((el) =>
    Promise.all(el.getAnimations({ subtree: true }).map((a) => a.finished.catch(() => undefined))),
  );
  const botao = conteudo.getByRole("button", { name: FILA.acoes.confirmar });
  await esperarHidratado(botao);
  return { item, conteudo };
}

/** Admin com segundo fator, na fila, com o item aberto. */
async function entrarEAbrir(page: Page, rotulo: string, id: string) {
  const admin = await entrarComoAdmin(page, `mapa-fila-acoes-${rotulo}-${projeto}`);
  await abrirFila(page);
  const aberto = await abrirItem(page, id);
  return { admin, ...aberto };
}

type Estudante = { aba: Page; fechar: () => Promise<void> };

/** O Estudante em outro contexto: a mesma Passagem lida do lado de quem estuda. */
async function comoEstudante(
  browser: import("@playwright/test").Browser,
  rotulo: string,
): Promise<Estudante> {
  const email = emailDeTeste(`mapa-fila-acoes-est-${rotulo}-${projeto}`);
  await convidarParaTeste(email);
  const contexto = await browser.newContext();
  const aba = await contexto.newPage();
  await entrarPorLink(aba, email);
  return { aba, fechar: () => contexto.close() };
}

async function abrirPassagem(aba: Page, endereco: string): Promise<void> {
  await aba.goto(`/passagem/${endereco}`);
  await expect(aba.getByRole("heading", { level: 1 })).toBeVisible();
  await expect(aba.locator('[data-slot="painel-de-ligacoes"]')).toBeVisible();
}

const linhasDeTema = (aba: Page) => aba.locator('#grupo-temas [data-slot="linha-de-ligacao"]');

const DATA = /\d{2}\/\d{2}\/\d{4}/;

// ───────────────────────── os três verbos pela tela, e o efeito no Estudante ─────────────────────────

test.describe("mapa fila acoes: os três verbos", () => {
  test("mapa fila acoes: confirmar tira da pendência, e o Estudante passa a ver a ligação como Revisada pelo Admin", async ({
    page,
    browser,
  }) => {
    const s = await semear("confirmar", { tipo: "tema", exibir: false });
    const estudante = await comoEstudante(browser, "confirmar");
    // Controle: antes, o Estudante NÃO vê a ligação (só na fila) — a página abriu e o painel existe.
    await abrirPassagem(estudante.aba, s.endereco);
    await expect(linhasDeTema(estudante.aba)).toHaveCount(0);
    await expect(estudante.aba.getByText(ELEMENTOS.temas.fila.nome)).toHaveCount(0);

    const { conteudo, item } = await entrarEAbrir(page, "confirmar", s.id);
    await conteudo.getByRole("button", { name: FILA.acoes.confirmar }).click();

    // A mensagem do contrato mora fora da lista, recebe o foco e traz a data que o Estudante vai ler.
    const mensagem = aviso(page);
    await expect(mensagem).toContainText(
      /A ligação foi confirmada\. Ela passa a mostrar “Revisada pelo Admin em \d{2}\/\d{2}\/\d{4}”\./,
    );
    await expect(page.locator('[data-slot="aviso-da-fila"]')).toBeFocused();
    const data = DATA.exec((await mensagem.textContent()) ?? "")?.[0];
    expect(data).toBeTruthy();

    const depois = await lerLigacao(s.id);
    expect(depois.estado_revisao).toBe("confirmada");
    expect(depois.exibir).toBe(true);
    expect(depois.revisado_em).not.toBeNull();
    expect(depois.conteudo_hash).not.toBe(s.hash);

    // O item sai das Pendentes e vai às Confirmadas.
    await expect(item.locator('[data-slot="chip-estado"]')).toHaveText(
      FILA.estados.confirmadaEm(data as string),
    );
    await abrirFila(page, "?estado=pendentes&ate=200");
    await expect(itemDe(page, s.id)).toHaveCount(0);
    await abrirFila(page, "?estado=confirmadas&ate=200");
    await expect(itemDe(page, s.id)).toHaveCount(1);

    // O Estudante: a ligação aparece, com o estado em texto e a marca `check`.
    await abrirPassagem(estudante.aba, s.endereco);
    const linha = linhasDeTema(estudante.aba);
    await expect(linha).toHaveCount(1);
    await expect(linha).toContainText(ELEMENTOS.temas.fila.nome);
    const parte = linha.locator('[data-slot="parte-estado"]');
    await expect(parte).toHaveText(`Revisada pelo Admin em ${data}`);
    await expect(parte.locator("svg")).toHaveCount(1);
    await estudante.fechar();
  });

  test("mapa fila acoes: corrigir Tema filtra sem acento, mostra no máximo oito, salva só com escolha, e o Estudante vê o novo Tema como Corrigida", async ({
    page,
    browser,
  }) => {
    const s = await semear("corrigir-tema", { tipo: "tema", exibir: true });
    const estudante = await comoEstudante(browser, "corrigir-tema");
    await abrirPassagem(estudante.aba, s.endereco);
    const antes = linhasDeTema(estudante.aba);
    await expect(antes).toHaveCount(1);
    await expect(antes).toContainText(ELEMENTOS.temas.fila.nome);
    await expect(antes.locator('[data-slot="parte-estado"]')).toHaveText("Não revisada por pessoa");

    const { conteudo, item } = await entrarEAbrir(page, "corrigir-tema", s.id);
    const corrigir = conteudo.getByRole("button", { name: FILA.acoes.corrigir });
    await corrigir.click();
    const formulario = item.locator('[data-slot="formulario-de-correcao"]');
    await expect(formulario).toBeVisible();
    await expect(corrigir).toHaveAttribute("aria-expanded", "true");

    // O vocabulário inteiro filtrado em memória: no máximo oito opções por vez, e o campo de busca recebe o foco.
    const busca = formulario.getByLabel(FILA.correcao.buscarTema);
    await expect(busca).toBeFocused();
    const opcoes = formulario.locator('[data-slot="tema-opcao"]');
    await expect(opcoes).toHaveCount(8);
    await expect(formulario.locator('[data-slot="contagem-de-temas"]')).toHaveText(
      /^8 de \d+ Temas$/,
    );
    // "Salvar correção" é o único primário visível, e fica `aria-disabled` até haver uma escolha.
    const salvar = formulario.getByRole("button", { name: FILA.acoes.salvarCorrecao });
    await expect(salvar).toHaveAttribute("aria-disabled", "true");
    const primarios = await page.evaluate(() => {
      const fundoDe = (e: Element) => getComputedStyle(e).backgroundColor;
      const salvarEl = document.querySelector('[data-slot="salvar-correcao"]') as Element;
      const base = fundoDe(salvarEl);
      return Array.from(document.querySelectorAll("main button, main a"))
        .filter((e) => (e as HTMLElement).offsetParent !== null && fundoDe(e) === base)
        .map((e) => (e.textContent ?? "").trim());
    });
    expect(primarios).toEqual([FILA.acoes.salvarCorrecao]);
    // Clicar sem escolha não escreve nada (o Playwright trata `aria-disabled` como desabilitado: o clique é forçado de propósito).
    await salvar.click({ force: true });
    await expect(aviso(page)).toHaveCount(0);
    expect((await lerLigacao(s.id)).estado_revisao).toBe("nao_revisada");

    // Sem acento e sem caixa; nenhum resultado diz a frase do contrato.
    await busca.fill("PROXIMO");
    const achadas = await opcoes.count();
    expect(achadas).toBeGreaterThanOrEqual(1);
    expect(achadas).toBeLessThanOrEqual(8);
    await expect(formulario.locator('[data-tema="amor-ao-proximo"]')).toBeVisible();
    await busca.fill("zzqqxx");
    await expect(opcoes).toHaveCount(0);
    await expect(formulario.locator('[data-slot="contagem-de-temas"]')).toHaveText(
      FILA.correcao.nenhumEncontrado("zzqqxx"),
    );
    await busca.fill("próximo");
    const novo = formulario.locator('[data-tema="amor-ao-proximo"]');
    await novo.click();
    await expect(novo).toHaveAttribute("aria-checked", "true");
    await expect(salvar).not.toHaveAttribute("aria-disabled", "true");

    await salvar.click();
    await expect(aviso(page)).toContainText(
      `Ligação corrigida. Antes: ${ELEMENTOS.temas.fila.nome}.`,
    );
    const depois = await lerLigacao(s.id);
    expect(depois.estado_revisao).toBe("corrigida");
    expect(depois.b_id).toBe("amor-ao-proximo");
    expect(depois.valor_anterior).toEqual({ b_id: ELEMENTOS.temas.fila.id });
    await expect(item.locator('[data-slot="chip-estado"]')).toHaveText(
      new RegExp(`^Corrigida em ${DATA.source}$`),
    );

    // O Estudante vê o novo Tema, corrigido pelo Admin, e já não vê o antigo.
    await abrirPassagem(estudante.aba, s.endereco);
    const linha = linhasDeTema(estudante.aba);
    await expect(linha).toHaveCount(1);
    await expect(linha).toContainText("Amor ao próximo");
    await expect(linha).not.toContainText(ELEMENTOS.temas.fila.nome);
    await expect(linha.locator('[data-slot="parte-estado"]')).toHaveText(
      new RegExp(`^Corrigida pelo Admin em ${DATA.source}$`),
    );
    await estudante.fechar();
  });

  test("mapa fila acoes: corrigir Passagem paralela mostra os dois erros de campo e só então salva", async ({
    page,
  }) => {
    const s = await semear("corrigir-paralela", { tipo: "paralela", exibir: true });
    const console_: string[] = [];
    page.on("console", (m) => console_.push(`${m.type()}: ${m.text().slice(0, 160)}`));
    const { conteudo, item } = await entrarEAbrir(page, "corrigir-paralela", s.id);
    await conteudo.getByRole("button", { name: FILA.acoes.corrigir }).click();
    const formulario = item.locator('[data-slot="formulario-de-correcao"]');
    const campo = formulario.getByLabel(FILA.correcao.passagemDeDestino);
    await expect(formulario, `console da página: ${JSON.stringify(console_)}`).toBeVisible();
    await expect(campo).toBeFocused();
    await expect(formulario.getByText(FILA.correcao.dicaDePassagem)).toBeVisible();
    const salvar = formulario.getByRole("button", { name: FILA.acoes.salvarCorrecao });

    // Erro 1: texto que não é uma Passagem. O erro vem com a dica do contrato, o campo é marcado e nada é escrito.
    await campo.fill("qualquer coisa");
    await salvar.click();
    await expect(formulario.locator('[data-slot="campo-da-passagem"]')).toContainText(
      FILA.correcao.dicaDePassagem,
    );
    await expect(campo).toHaveAttribute("aria-invalid", "true");
    // Erro 2: Passagem que existe, mas fora dos quatro evangelhos.
    await campo.fill("Ap 1:1");
    await salvar.click();
    await expect(formulario.locator('[data-slot="campo-da-passagem"]')).toContainText(
      FILA.correcao.foraDosEvangelhos,
    );
    await expect(aviso(page)).toHaveCount(0);
    const intacta = await lerLigacao(s.id);
    expect(intacta.estado_revisao).toBe("nao_revisada");
    expect(intacta.b_inicio).toBe(41_006_030);

    // Passagem válida: salva, e o valor anterior fica por extenso na mensagem.
    await campo.fill("Lc 9:10-17");
    await salvar.click();
    await expect(aviso(page)).toContainText("Ligação corrigida. Antes: Marcos 6:30-44.");
    const depois = await lerLigacao(s.id);
    expect(depois.estado_revisao).toBe("corrigida");
    expect([depois.b_inicio, depois.b_fim]).toEqual([42_009_010, 42_009_017]);
    expect(depois.valor_anterior).toEqual({ b_inicio: 41_006_030, b_fim: 41_006_044 });
  });

  test("mapa fila acoes: remover abre com o foco em Cancelar, Esc devolve o foco, Cancelar não muda nada e confirmar tira a ligação do Estudante", async ({
    page,
    browser,
  }) => {
    const s = await semear("remover", { tipo: "tema", exibir: true });
    const estudante = await comoEstudante(browser, "remover");
    await abrirPassagem(estudante.aba, s.endereco);
    await expect(linhasDeTema(estudante.aba)).toHaveCount(1);

    const { conteudo, item } = await entrarEAbrir(page, "remover", s.id);
    const abrirDialogo = conteudo.getByRole("button", { name: FILA.acoes.remover });
    const dialogo = page.getByRole("alertdialog");

    // 1. O foco inicial é "Cancelar" (`document.activeElement`), nunca a ação irreversível.
    await abrirDialogo.click();
    await expect(dialogo).toBeVisible();
    await expect(
      dialogo.getByRole("heading", { name: FILA.dialogoDeRemocao.titulo }),
    ).toBeVisible();
    await expect(dialogo).toContainText(FILA.dialogoDeRemocao.corpo);
    const cancelar = dialogo.getByRole("button", { name: FILA.dialogoDeRemocao.cancelar });
    await expect(cancelar).toBeFocused();
    expect(await page.evaluate(() => document.activeElement?.textContent?.trim())).toBe(
      FILA.dialogoDeRemocao.cancelar,
    );

    // 2. Esc fecha e devolve o foco ao botão que abriu.
    await page.keyboard.press("Escape");
    await expect(dialogo).toHaveCount(0);
    await expect(abrirDialogo).toBeFocused();
    expect((await lerLigacao(s.id)).estado_revisao).toBe("nao_revisada");

    // 3. "Cancelar" fecha e não muda nada.
    await abrirDialogo.click();
    await expect(cancelar).toBeFocused();
    await cancelar.click();
    await expect(dialogo).toHaveCount(0);
    const quieta = await lerLigacao(s.id);
    expect(quieta.estado_revisao).toBe("nao_revisada");
    expect(quieta.exibir).toBe(true);
    expect(quieta.conteudo_hash).toBe(s.hash);

    // 4. Confirmar a remoção.
    await abrirDialogo.click();
    await dialogo.getByRole("button", { name: FILA.dialogoDeRemocao.remover }).click();
    await expect(aviso(page)).toContainText("Ligação removida.");
    const depois = await lerLigacao(s.id);
    expect(depois.estado_revisao).toBe("removida");
    expect(depois.exibir).toBe(false);
    await expect(item.locator('[data-slot="chip-estado"]')).toHaveText(
      new RegExp(`^Removida em ${DATA.source}$`),
    );
    await abrirFila(page, "?estado=removidas&ate=200");
    const removida = itemDe(page, s.id);
    await expect(removida).toHaveCount(1);
    // Removida é terminal: o item aberto não tem ação.
    await esperarHidratado(removida.locator('[data-slot="fila-gatilho"]'));
    await removida.locator('[data-slot="fila-gatilho"]').click();
    await expect(removida.locator('[data-slot="fila-conteudo"]')).toBeVisible();
    await expect(removida.locator('[data-slot="fila-conteudo"]').getByRole("button")).toHaveCount(
      0,
    );

    // O Estudante já não vê a Ligação nem a conta dela.
    await abrirPassagem(estudante.aba, s.endereco);
    await expect(linhasDeTema(estudante.aba)).toHaveCount(0);
    await expect(estudante.aba.getByText(ELEMENTOS.temas.fila.nome)).toHaveCount(0);
    await expect(estudante.aba.getByText(PASSAGEM.vazio, { exact: true })).toBeVisible();
    await estudante.fechar();
  });
});

// ───────────────────────── os erros de ato, forçados: nenhum muda estado ─────────────────────────

async function conferirIntacta(id: string, antes: Estado): Promise<void> {
  const agora = await lerLigacao(id);
  expect(agora.estado_revisao).toBe(antes.estado_revisao);
  expect(agora.exibir).toBe(antes.exibir);
  expect(agora.revisado_em).toBe(antes.revisado_em);
  expect(agora.conteudo_hash).toBe(antes.conteudo_hash);
  expect(agora.b_id).toBe(antes.b_id);
}

test.describe("mapa fila acoes: erros de ato", () => {
  test("mapa fila acoes: ligação mudada por outra aba diz que nada foi alterado e oferece recarregar a fila", async ({
    page,
  }) => {
    const s = await semear("mudou", { tipo: "tema", exibir: false });
    const { conteudo, item } = await entrarEAbrir(page, "mudou", s.id);

    // Entre a abertura e o clique, "outra aba" confirma a Ligação pela função de revisão do banco (sessão de Admin própria).
    await comBanco(async (c) => {
      const outra = await criarSessaoDeTeste(c, "admin-com-segundo-fator");
      await c.query("select acervo.mapa_revisar_ligacao($1::uuid, $2::uuid, 'confirmar', $3)", [
        outra.sessaoId,
        s.id,
        s.hash,
      ]);
    });
    const antes = await lerLigacao(s.id);
    expect(antes.estado_revisao).toBe("confirmada");
    expect(antes.conteudo_hash).not.toBe(s.hash);

    // A aba velha ainda tem o hash antigo: remover é recusado.
    await conteudo.getByRole("button", { name: FILA.acoes.remover }).click();
    await page
      .getByRole("alertdialog")
      .getByRole("button", { name: FILA.dialogoDeRemocao.remover })
      .click();
    const erro = item.locator('[data-slot="erro-da-revisao"]');
    await expect(erro).toHaveAttribute("data-codigo", "mudou");
    await expect(erro).toContainText(
      "Esta ligação mudou depois que você a abriu. Nada foi alterado. Recarregue a fila.",
    );
    await expect(erro.getByText("Atenção.")).toBeVisible();
    await expect(aviso(page)).toHaveCount(0);
    await conferirIntacta(s.id, antes);

    // "Recarregar a fila" traz a Ligação como o banco a tem agora, e o erro some.
    await erro.getByRole("button", { name: FILA.mudouDepoisDeAbertaAcao }).click();
    await expect(erro).toHaveCount(0);
    await expect(item.locator('[data-slot="chip-estado"]')).toHaveText(
      new RegExp(`^Confirmada em ${DATA.source}$`),
    );
    await conferirIntacta(s.id, antes);
  });

  test("mapa fila acoes: segundo fator vencido diz o que fazer, não muda nada, e confirmar o segundo fator volta à fila", async ({
    page,
  }) => {
    const s = await semear("segundo-fator", { tipo: "tema", exibir: false });
    const { admin, conteudo, item } = await entrarEAbrir(page, "segundo-fator", s.id);
    const antes = await lerLigacao(s.id);

    // O segundo fator da sessão vence (a marca da geração some do banco, como no painel de Graus).
    await escrever(
      'delete from admin.sessao_mfa where session_id in (select s.id from auth.session s join auth."user" u on u.id = s.user_id where u.email = $1)',
      [admin.endereco.toLowerCase()],
    );
    await conteudo.getByRole("button", { name: FILA.acoes.confirmar }).click();
    const erro = item.locator('[data-slot="erro-da-revisao"]');
    await expect(erro).toHaveAttribute("data-codigo", "segundo_fator");
    await expect(erro).toContainText(
      "Sua verificação em duas etapas venceu. Confirme de novo para revisar a ligação.",
    );
    const acao = erro.getByRole("link", { name: FILA.segundoFatorAcao });
    await expect(acao).toHaveAttribute(
      "href",
      `/admin/segundo-fator?retorno=${encodeURIComponent(FILA_URL)}`,
    );
    await expect(aviso(page)).toHaveCount(0);
    await conferirIntacta(s.id, antes);

    // Depois de confirmar o segundo fator, a pessoa VOLTA À FILA (a rota é aceita no retorno) e a ação passa a valer.
    await acao.click();
    await expect(page).toHaveURL(/\/admin\/segundo-fator\?retorno=/);
    await confirmarSegundoFator(page, admin.chave);
    await expect(page).toHaveURL(new RegExp(`${FILA_URL}$`));
    await expect(page.getByRole("heading", { level: 1, name: FILA.titulo })).toBeVisible();
    await conferirIntacta(s.id, antes);
  });

  test("mapa fila acoes: erro de servidor diz que não salvou, não muda nada, e Tentar de novo salva quando o servidor volta", async ({
    page,
  }) => {
    const s = await semear("servidor", { tipo: "tema", exibir: false });
    const { conteudo, item } = await entrarEAbrir(page, "servidor", s.id);
    const antes = await lerLigacao(s.id);

    // A chamada da ação (POST com o cabeçalho da Server Action) volta 500; o resto da página segue.
    const padrao = "**/admin/mapa/revisao**";
    await page.route(padrao, async (rota) => {
      const r = rota.request();
      if (r.method() === "POST" && r.headers()["next-action"]) {
        await rota.fulfill({ status: 500, contentType: "text/plain", body: "falha forçada" });
        return;
      }
      await rota.continue();
    });
    await conteudo.getByRole("button", { name: FILA.acoes.confirmar }).click();
    const erro = item.locator('[data-slot="erro-da-revisao"]');
    await expect(erro).toHaveAttribute("data-codigo", "falha");
    await expect(erro).toContainText("Não conseguimos salvar a revisão. Tente de novo.");
    await expect(erro.getByText("Erro.")).toBeVisible();
    await expect(aviso(page)).toHaveCount(0);
    await conferirIntacta(s.id, antes);

    // O servidor volta: "Tentar de novo" repete o MESMO pedido e agora grava.
    await page.unroute(padrao);
    await erro.getByRole("button", { name: FILA.erroDeServidorAcao }).click();
    await expect(aviso(page)).toContainText("A ligação foi confirmada.");
    expect((await lerLigacao(s.id)).estado_revisao).toBe("confirmada");
  });

  test("mapa fila acoes: sem conexão diz que é para tentar quando voltar e não muda nada", async ({
    page,
    context,
  }) => {
    const s = await semear("offline", { tipo: "tema", exibir: false });
    const { conteudo, item } = await entrarEAbrir(page, "offline", s.id);
    const antes = await lerLigacao(s.id);

    await context.setOffline(true);
    try {
      await conteudo.getByRole("button", { name: FILA.acoes.confirmar }).click();
      const erro = item.locator('[data-slot="erro-da-revisao"]');
      await expect(erro).toHaveAttribute("data-codigo", "offline");
      await expect(erro).toContainText("Sem conexão. Tente de novo quando a conexão voltar.");
      // O contrato não manda ação no offline.
      await expect(erro.getByRole("button")).toHaveCount(0);
      await expect(erro.getByRole("link")).toHaveCount(0);
    } finally {
      await context.setOffline(false);
    }
    await expect(aviso(page)).toHaveCount(0);
    await conferirIntacta(s.id, antes);
  });

  test("mapa fila acoes: dois cliques rápidos em Confirmar ligação escrevem uma vez só", async ({
    page,
  }) => {
    const s = await semear("clique-duplo", { tipo: "tema", exibir: false });
    const { conteudo } = await entrarEAbrir(page, "clique-duplo", s.id);
    let chamadas = 0;
    page.on("request", (r) => {
      if (r.method() === "POST" && r.headers()["next-action"]) chamadas += 1;
    });

    await conteudo.getByRole("button", { name: FILA.acoes.confirmar }).dblclick();
    await expect(aviso(page)).toContainText("A ligação foi confirmada.");
    // Dá tempo de uma segunda chamada, se houvesse, chegar ao servidor e ao banco.
    await page.waitForTimeout(1500);

    expect(chamadas).toBe(1);
    // Nenhum erro de "mudou" por um segundo pedido com o hash velho.
    await expect(page.locator('[data-slot="erro-da-revisao"]')).toHaveCount(0);
    const depois = await lerLigacao(s.id);
    expect(depois.estado_revisao).toBe("confirmada");
    expect(depois.conteudo_hash).not.toBe(s.hash);
    // Uma só escrita: nada mais mexe na Ligação (nem `revisado_em`, nem o hash) com a página parada.
    await page.waitForTimeout(1000);
    const depoisDeEsperar = await lerLigacao(s.id);
    expect(depoisDeEsperar.revisado_em).toBe(depois.revisado_em);
    expect(depoisDeEsperar.conteudo_hash).toBe(depois.conteudo_hash);
  });
});
