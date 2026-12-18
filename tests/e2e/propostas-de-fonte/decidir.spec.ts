import { randomBytes } from "node:crypto";
import { mkdirSync } from "node:fs";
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
  limparPropostasSemeadas,
  type Semeadas,
  semearPropostas,
  vencerSegundoFatorDe,
} from "../../support/propostas-de-fonte-e2e";
import { confirmarSegundoFator } from "../../support/segundo-fator-e2e";

// A decisão da Proposta no painel do Admin (plano 05-18; PROP-03, PROP-04; AD5-03, AD5-06; T-05-51 a T-05-53). As Propostas são SINTÉTICAS,
// semeadas pela função real da semente no banco descartável da execução; o que a tela decide é achado no banco pelo ID. Um Estudante
// semeia no máximo 5 pendentes (teto do banco): por isso há um dono por grupo de testes. A limpeza apaga só o que foi registrado.
//
// Critério visual declarado ANTES de olhar (G7, visual-verification-gate), em 360, 390, 768 e 1280 px, com o diálogo ABERTO: sem rolagem
// horizontal da página; o diálogo dentro da janela (largura <= 32 rem = 512 px e <= janela); foco inicial em "Cancelar"; critério de
// aceite PROVISÓRIO visível com a marca; contador do motivo; confirmar com o mesmo verbo da ação; botões de decisão com 44 px de altura.
test.describe.configure({ mode: "default", timeout: 120_000 });
const expect = esperar.configure({ timeout: 30000 });

const FILA = "/admin/acervo/propostas";
const MOTIVO_OK = "Vale escrever a ficha desta obra, o motivo é claro.";
const MENSAGEM_APROVADA =
  "Tarefa de ficha criada em rascunho. Nada foi publicado para os Estudantes.";
const MENSAGEM_RECUSADA = "Proposta recusada. O Estudante vai ver o motivo.";

type Grupo = { prefixo: string; semeadas: Semeadas };
const grupos: Grupo[] = [];
let prefixo = "";
let prefixoDeOutro = "";
let principal: Semeadas;
let outro: Semeadas;
let doEmoji: Semeadas;

const titulo = (n: number) => `${prefixo} obra ${n}`;
const idDe = (n: number) => {
  const p = principal.pendentes.find((x) => x.titulo === titulo(n));
  if (!p) throw new Error(`Proposta ${n} não semeada`);
  return p.id;
};

async function semearGrupo(rotulo: string, quantas: number, p: string): Promise<Semeadas> {
  const email = emailDeTeste(rotulo);
  await convidarParaTeste(email);
  const estudanteId = await idDoUsuario(email);
  const s = await semearPropostas({
    estudanteId,
    prefixo: p,
    pendentes: quantas,
    aprovadas: 0,
    recusadas: 0,
  });
  grupos.push({ prefixo: p, semeadas: s });
  return s;
}

// biome-ignore lint/correctness/noEmptyPattern: o Playwright exige o padrão de desestruturação no primeiro argumento
test.beforeAll(async ({}, info) => {
  const sufixo = `${info.project.name} ${randomBytes(4).toString("hex")}`;
  prefixo = `Decide ${sufixo}`;
  prefixoDeOutro = `Decide outro ${sufixo}`;
  // O prefixo da semente nomeia as obras como `${prefixo} pendente N`; a tela procura pelo título gravado, lido do banco.
  principal = await semearGrupo("dono-decide", 5, prefixo);
  outro = await semearGrupo("outro-decide", 1, prefixoDeOutro);
  doEmoji = await semearGrupo("emoji-decide", 3, `Decide emoji ${sufixo}`);
  // Renomeia as pendentes do dono para `obra 1..5` (ordem fixa, achável por texto sem ambiguidade com o prefixo de outro grupo).
  for (const [i, p] of principal.pendentes.entries()) {
    const novo = titulo(i + 1);
    await escrever("update privado.proposta_de_fonte set titulo = $1 where id = $2", [novo, p.id]);
    p.titulo = novo;
  }
});

test.afterAll(async () => {
  for (const g of grupos) await limparPropostasSemeadas(g.prefixo, g.semeadas);
});

const linhaDe = (page: Page, t: string) =>
  page.locator('[data-slot="proposta-da-fila"]').filter({ hasText: t });
const dialogo = (page: Page) => page.getByRole("alertdialog");

async function abrir(page: Page, t: string, verbo: "Aprovar" | "Recusar"): Promise<Locator> {
  // Propostas pendentes de testes paralelos podem empurrar a desta execução para além da primeira página da fila.
  await seguirAteAchar(page, linhaDe(page, t));
  const botao = linhaDe(page, t).getByRole("button", { name: verbo, exact: true });
  await esperarHidratado(botao);
  await expect(botao).toBeEnabled();
  await botao.click();
  await expect(dialogo(page)).toBeVisible();
  return botao;
}

const decisaoNoBanco = (id: string) =>
  lerTexto(
    "select coalesce((select decisao || '|' || motivo from admin.decisao_de_proposta_de_fonte where proposta_id = $1), 'nenhuma') as t",
    [id],
  );
const decisoes = (id: string) =>
  contar("select count(*) as n from admin.decisao_de_proposta_de_fonte where proposta_id = $1", [
    id,
  ]);
const tarefas = (id: string) =>
  contar("select count(*) as n from admin.tarefa_de_ficha where proposta_id = $1", [id]);
// O que a aprovação poderia criar no Acervo: Fonte (e ficha) com o título DA Proposta. Só essas linhas, nunca o total das tabelas
// (outros testes semeiam Fontes e fichas em paralelo).
const acervoDe = async (id: string) => ({
  fontes: await contar(
    "select count(*) as n from acervo.fonte where titulo = (select titulo from privado.proposta_de_fonte where id = $1)",
    [id],
  ),
  fichas: await contar(
    "select count(*) as n from acervo.ficha f join acervo.fonte o on o.id = f.fonte_id where o.titulo = (select titulo from privado.proposta_de_fonte where id = $1)",
    [id],
  ),
});

/** Registra a tarefa criada pela aprovação na semente do dono para a limpeza (só o que a execução criou, por ID). */
async function registrarTarefa(s: Semeadas, id: string): Promise<void> {
  const tarefaId = await lerTexto(
    "select coalesce((select id::text from admin.tarefa_de_ficha where proposta_id = $1), '') as t",
    [id],
  );
  const p = s.pendentes.find((x) => x.id === id);
  if (!p || !tarefaId) return;
  s.aprovadas.push({ ...p, motivoDaDecisao: MOTIVO_OK, tarefaId });
}

test("aprovar: a tarefa de ficha nasce em rascunho, o Acervo não muda, e a Proposta vai a Aprovadas", async ({
  page,
}) => {
  await entrarComoAdmin(page, "admin-decide");
  const id = idDe(1);
  const antes = await acervoDe(id);
  await page.goto(FILA);
  await abrir(page, titulo(1), "Aprovar");
  const d = dialogo(page);
  await expect(d.getByRole("heading", { name: "Aprovar a Proposta?" })).toBeVisible();
  await d.getByLabel("Motivo da decisão").fill(MOTIVO_OK);
  await d.getByRole("button", { name: "Aprovar", exact: true }).click();

  const aviso = page.getByRole("status").filter({ hasText: MENSAGEM_APROVADA });
  await expect(aviso).toBeVisible();
  await expect(dialogo(page)).toHaveCount(0);
  await expect(linhaDe(page, titulo(1))).toHaveCount(0);

  expect(await decisaoNoBanco(id)).toBe(`aprovada|${MOTIVO_OK}`);
  expect(await tarefas(id)).toBe(1);
  expect(
    await contar(
      `select count(*) as n from admin.tarefa_de_ficha t join privado.proposta_de_fonte p on p.id = t.proposta_id
       where p.id = $1 and t.estado = 'rascunho' and t.autor = p.autor and t.titulo = p.titulo and t.edicao = p.edicao`,
      [id],
    ),
  ).toBe(1);
  await registrarTarefa(principal, id);
  expect(await acervoDe(id)).toEqual(antes);

  await page.goto(`${FILA}?filtro=aprovadas`);
  const la = linhaDe(page, titulo(1));
  await expect(la).toHaveCount(1);
  await expect(la.getByText("Tarefa de ficha em rascunho")).toBeVisible();
  await expect(la).toContainText(MOTIVO_OK);
  // Controle negativo: decidida não mostra botões.
  await expect(la.getByRole("button", { name: /Aprovar|Recusar/ })).toHaveCount(0);
});

test("recusar: decisão com motivo, nenhuma tarefa, e a Proposta vai a Recusadas", async ({
  page,
}) => {
  await entrarComoAdmin(page, "admin-decide-rec");
  const id = idDe(2);
  const antes = await acervoDe(id);
  const doGrupo = `{${principal.pendentes.map((x) => x.id).join(",")}}`;
  const daConsulta =
    "select count(*) as n from admin.tarefa_de_ficha where proposta_id = any($1::uuid[])";
  const tarefasAntes = await contar(daConsulta, [doGrupo]);
  await page.goto(FILA);
  await abrir(page, titulo(2), "Recusar");
  const d = dialogo(page);
  await expect(d.getByRole("heading", { name: "Recusar a Proposta?" })).toBeVisible();
  await d.getByLabel("Motivo da decisão").fill("Já temos uma edição desta obra no Acervo.");
  await d.getByRole("button", { name: "Recusar", exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: MENSAGEM_RECUSADA })).toBeVisible();
  await esperarRefreshDaDecisao(linhaDe(page, titulo(2)));

  expect(await decisaoNoBanco(id)).toBe("recusada|Já temos uma edição desta obra no Acervo.");
  expect(await tarefas(id)).toBe(0);
  expect(await contar(daConsulta, [doGrupo])).toBe(tarefasAntes);
  expect(await acervoDe(id)).toEqual(antes);
  await page.goto(`${FILA}?filtro=recusadas`);
  await expect(linhaDe(page, titulo(2))).toHaveCount(1);
});

test("motivo curto: o botão não envia, o erro do campo aparece e NADA é gravado; com motivo válido a mesma Proposta decide", async ({
  page,
}) => {
  await entrarComoAdmin(page, "admin-decide-curto");
  const id = idDe(3);
  await page.goto(FILA);
  const gatilho = await abrir(page, titulo(3), "Recusar");
  const d = dialogo(page);
  const campo = d.getByLabel("Motivo da decisão");
  const confirmar = d.getByRole("button", { name: "Recusar", exact: true });
  // Foco inicial em "Cancelar" e o critério provisório visível com a marca.
  await expect(d.getByRole("button", { name: "Cancelar" })).toBeFocused();
  await expect(d).toContainText("Aprovar quer dizer só que vale escrever a ficha da obra.");
  await expect(d.locator('[data-slot="marca-provisoria"]')).toBeVisible();

  await campo.fill("ab");
  await expect(d.getByText("Escreva o motivo, com pelo menos 3 caracteres.")).toBeVisible();
  await expect(confirmar).toBeDisabled();
  await expect(d.getByText("2 de 1.000 caracteres")).toBeVisible();
  await campo.fill("x".repeat(1001));
  await expect(d.getByText("Use no máximo 1000 caracteres neste campo.")).toBeVisible();
  await expect(confirmar).toBeDisabled();
  expect(await decisoes(id)).toBe(0);

  // Esc fecha sem decidir e o foco volta ao botão que abriu.
  await page.keyboard.press("Escape");
  await expect(dialogo(page)).toHaveCount(0);
  await expect(gatilho).toBeFocused();
  expect(await decisoes(id)).toBe(0);

  // Controle positivo: com motivo no limite (1000) a MESMA Proposta decide.
  await abrir(page, titulo(3), "Recusar");
  await dialogo(page).getByLabel("Motivo da decisão").fill("m".repeat(1000));
  await dialogo(page).getByRole("button", { name: "Recusar", exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: MENSAGEM_RECUSADA })).toBeVisible();
  expect(await decisoes(id)).toBe(1);
});

test("duas abas: a primeira decide, a segunda vê o aviso fixo, a decisão da primeira permanece e a fila recarrega", async ({
  context,
  page,
}) => {
  await entrarComoAdmin(page, "admin-decide-abas");
  const id = idDe(4);
  const outraAba = await context.newPage();
  await page.goto(FILA);
  await outraAba.goto(FILA);
  await abrir(page, titulo(4), "Aprovar");
  await abrir(outraAba, titulo(4), "Recusar");

  await dialogo(page).getByLabel("Motivo da decisão").fill("Primeira aba aprova esta obra.");
  await dialogo(outraAba).getByLabel("Motivo da decisão").fill("Segunda aba recusa esta obra.");
  await dialogo(page).getByRole("button", { name: "Aprovar", exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: MENSAGEM_APROVADA })).toBeVisible();

  await dialogo(outraAba).getByRole("button", { name: "Recusar", exact: true }).click();
  const aviso = dialogo(outraAba).getByRole("status").filter({ hasText: "já foi decidida" });
  await expect(aviso).toContainText(
    "Esta Proposta já foi decidida. Recarregue a fila para ver a decisão.",
  );
  // O motivo digitado é mantido; o banco guarda só a primeira decisão.
  await expect(dialogo(outraAba).getByLabel("Motivo da decisão")).toHaveValue(
    "Segunda aba recusa esta obra.",
  );
  expect(await decisoes(id)).toBe(1);
  expect(await decisaoNoBanco(id)).toBe("aprovada|Primeira aba aprova esta obra.");
  await registrarTarefa(principal, id);
  expect(await tarefas(id)).toBe(1);

  await dialogo(outraAba).getByRole("button", { name: "Recarregar a fila" }).click();
  await expect(dialogo(outraAba)).toHaveCount(0);
  await expect(linhaDe(outraAba, titulo(4))).toHaveCount(0);
  expect(await decisaoNoBanco(id)).toBe("aprovada|Primeira aba aprova esta obra.");
});

test("segundo fator vencido: mensagem fixa com o caminho de confirmar, motivo mantido, nada gravado; confirmado, a mesma decisão vale", async ({
  browser,
  page,
}) => {
  const a = await entrarComoAdmin(page, "admin-decide-mfa");
  const id = idDe(5);
  await page.goto(FILA);
  await abrir(page, titulo(5), "Aprovar");
  const d = dialogo(page);
  await d
    .getByLabel("Motivo da decisão")
    .fill("Vale escrever a ficha, mesmo com a sessão vencida.");
  // O segundo fator vence no meio do fluxo (a linha da sessão some do banco). A exclusão é só do Admin sintético desta execução:
  // antes, conta as linhas dele (controle positivo: há >= 1); depois, ele fica com 0 e as de outra conta seguem intactas.
  const dele = `select count(*) as n from admin.sessao_mfa where session_id in (select s.id from auth.session s join auth."user" u on u.id = s.user_id where u.email = $1)`;
  const email = a.endereco.toLowerCase();
  const dasLinhas = await contar(dele, [email]);
  expect(dasLinhas).toBeGreaterThanOrEqual(1);
  expect(dasLinhas).toBeLessThanOrEqual(5);
  // INTERFERÊNCIA (outro teste, outro worker): um OUTRO Admin ganha sessão com segundo fator no meio da medição.
  const contextoDeOutro = await browser.newContext();
  const paginaDeOutro = await contextoDeOutro.newPage();
  const outroAdmin = await entrarComoAdmin(paginaDeOutro, "admin-decide-mfa-outro");
  const dasLinhasDoOutro = await contar(dele, [outroAdmin.endereco.toLowerCase()]);
  expect(dasLinhasDoOutro).toBeGreaterThanOrEqual(1);
  // Apaga EXATAMENTE as linhas lidas na mesma transação (de 1 a 5): sessão nova da mesma conta no meio não é tocada.
  expect(await vencerSegundoFatorDe(email, 5)).toBe(dasLinhas);
  expect(await contar(dele, [email])).toBe(0);
  // Só as linhas de cada Admin da execução, nunca o total da tabela (outros testes criam sessão MFA a qualquer momento): as do Admin que
  // venceu somem; as do OUTRO Admin (criadas no meio) seguem exatamente como estavam.
  expect(await contar(dele, [outroAdmin.endereco.toLowerCase()])).toBe(dasLinhasDoOutro);
  await contextoDeOutro.close();
  await d.getByRole("button", { name: "Aprovar", exact: true }).click();
  const erro = dialogo(page)
    .getByRole("alert")
    .filter({ hasText: "Sua verificação em duas etapas venceu." });
  await expect(erro).toBeVisible();
  await expect(erro.getByRole("link", { name: "Confirmar o segundo fator" })).toHaveAttribute(
    "href",
    /^\/admin\/segundo-fator/,
  );
  await expect(dialogo(page).getByLabel("Motivo da decisão")).toHaveValue(
    "Vale escrever a ficha, mesmo com a sessão vencida.",
  );
  expect(await decisoes(id)).toBe(0);
  expect(await tarefas(id)).toBe(0);

  // Controle positivo: depois de confirmar o segundo fator, a MESMA Proposta decide (a recusa acima era do segundo fator).
  await erro.getByRole("link", { name: "Confirmar o segundo fator" }).click();
  await expect(page).toHaveURL(/\/admin\/segundo-fator/);
  await confirmarSegundoFator(page, a.chave);
  await page.goto(FILA);
  await abrir(page, titulo(5), "Aprovar");
  await dialogo(page).getByLabel("Motivo da decisão").fill("Agora com o segundo fator em dia.");
  await dialogo(page).getByRole("button", { name: "Aprovar", exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: MENSAGEM_APROVADA })).toBeVisible();
  expect(await decisoes(id)).toBe(1);
  await registrarTarefa(principal, id);
});

test("Estudante comum que repete a chamada da ação do Admin não decide; o Admin com a mesma chamada decide (controle positivo)", async ({
  browser,
  page,
}) => {
  await entrarComoAdmin(page, "admin-decide-replay");
  const alvo = outro.pendentes[0];
  if (!alvo) throw new Error("sem Proposta do outro grupo");
  await escrever("update privado.proposta_de_fonte set titulo = $1 where id = $2", [
    `${prefixoDeOutro} obra unica`,
    alvo.id,
  ]);
  alvo.titulo = `${prefixoDeOutro} obra unica`;

  // Captura a chamada real da ação e a ABORTA (nada é decidido): é o molde do pedido que o Estudante vai repetir.
  let molde: { url: string; headers: Record<string, string>; corpo: string } | null = null;
  await page.route("**/admin/acervo/propostas**", async (rota) => {
    const r = rota.request();
    const h = r.headers();
    if (r.method() === "POST" && h["next-action"]) {
      molde = {
        url: r.url(),
        headers: {
          "next-action": h["next-action"],
          "content-type": h["content-type"] ?? "text/plain;charset=UTF-8",
          accept: h.accept ?? "text/x-component",
        },
        corpo: r.postData() ?? "",
      };
      await rota.abort();
      return;
    }
    await rota.continue();
  });
  await page.goto(FILA);
  await abrir(page, alvo.titulo, "Recusar");
  await dialogo(page).getByLabel("Motivo da decisão").fill("Recusa de teste da repetição.");
  await dialogo(page).getByRole("button", { name: "Recusar", exact: true }).click();
  await expect.poll(() => molde !== null).toBe(true);
  await page.unroute("**/admin/acervo/propostas**");
  const m = molde as unknown as { url: string; headers: Record<string, string>; corpo: string };
  expect(m.corpo).toContain(alvo.id);
  expect(await decisoes(alvo.id)).toBe(0);

  // O Estudante comum repete o pedido com a sessão dele.
  const email = emailDeTeste("estudante-replay");
  await convidarParaTeste(email);
  const contexto = await browser.newContext();
  const pagina = await contexto.newPage();
  try {
    await entrarPorLink(pagina, email);
    await contexto.request.post(m.url, {
      headers: m.headers,
      data: m.corpo,
      failOnStatusCode: false,
    });
    expect(await decisoes(alvo.id)).toBe(0);
    expect(await tarefas(alvo.id)).toBe(0);
  } finally {
    await contexto.close();
  }

  // Controle positivo: a MESMA chamada, com a sessão do Admin, decide (prova que o molde é um pedido válido).
  await page.context().request.post(m.url, {
    headers: m.headers,
    data: m.corpo,
    failOnStatusCode: false,
  });
  await expect.poll(() => decisoes(alvo.id)).toBe(1);
  expect((await decisaoNoBanco(alvo.id)).startsWith("recusada|")).toBe(true);
});

// O teto do motivo é de 1.000 PONTOS DE CÓDIGO depois da normalização do servidor (`lerDecisao`), não 1.000 unidades UTF-16: o botão, o
// contador e o erro da tela contam na mesma unidade. Cada caso decide uma Proposta do grupo do emoji (3 pendentes).
const pontosNoBanco = (id: string) =>
  lerTexto(
    "select coalesce((select char_length(motivo)::text from admin.decisao_de_proposta_de_fonte where proposta_id = $1), 'nenhuma') as t",
    [id],
  );
const SUPLEMENTARES = "\u{1F600}"; // 1 ponto de código, 2 unidades UTF-16
const TOM_DE_PELE = "\u{1F44D}\u{1F3FD}"; // polegar + tom de pele: 2 pontos de código, 4 unidades, já em NFC

test("motivo no teto de 1.000 pontos de código: 500 suplementares + 500 BMP valem no botão e no servidor; 1.001 é barrado; o corte do texto não apaga nada", async ({
  page,
}) => {
  await entrarComoAdmin(page, "admin-decide-pontos");
  const alvo = doEmoji.pendentes[0];
  if (!alvo) throw new Error("sem Proposta do grupo do emoji");
  await page.goto(FILA);
  await abrir(page, alvo.titulo, "Recusar");
  const d = dialogo(page);
  const campo = d.getByLabel("Motivo da decisão");
  const confirmar = d.getByRole("button", { name: "Recusar", exact: true });

  // Letra + acento solto ("e" + U+0301): 1.001 delas são 2.002 pontos brutos, mas 1.001 depois da normalização NFC do servidor. O contador
  // mostra o número da validação (1.001), nunca o bruto (2.002); com 1.000 vale (controle positivo).
  const decomposto = "e\u0301";
  await campo.fill(decomposto.repeat(1001));
  await expect(d.getByText("1.001 de 1.000 caracteres")).toBeVisible();
  await expect(d.getByText("2.002 de 1.000 caracteres")).toHaveCount(0);
  await expect(confirmar).toBeDisabled();
  await campo.fill(decomposto.repeat(1000));
  await expect(d.getByText("1.000 de 1.000 caracteres")).toBeVisible();
  await expect(confirmar).toBeEnabled();

  // Controle negativo: 1.001 pontos (501 suplementares + 500 BMP; 1.502 unidades) é barrado, com o erro e o contador nos pontos reais.
  const longo = SUPLEMENTARES.repeat(501) + "a".repeat(500);
  await campo.fill(longo);
  await expect(d.getByText("Use no máximo 1000 caracteres neste campo.")).toBeVisible();
  await expect(d.getByText("1.001 de 1.000 caracteres")).toBeVisible();
  await expect(confirmar).toBeDisabled();
  expect(await decisoes(alvo.id)).toBe(0);
  // A tela não corta o que foi digitado: o texto continua inteiro no campo.
  await expect(campo).toHaveValue(longo);

  // Controle positivo: tirar UM suplementar (1.000 pontos, 1.500 unidades) libera o botão e a decisão é gravada com 1.000 pontos.
  const noTeto = SUPLEMENTARES.repeat(500) + "a".repeat(500);
  await campo.fill(noTeto);
  await expect(d.getByText("1.000 de 1.000 caracteres")).toBeVisible();
  await expect(d.getByText("Use no máximo 1000 caracteres neste campo.")).toHaveCount(0);
  await expect(confirmar).toBeEnabled();
  await confirmar.click();
  await expect(page.getByRole("status").filter({ hasText: MENSAGEM_RECUSADA })).toBeVisible();
  expect(await pontosNoBanco(alvo.id)).toBe("1000");
  expect(await decisaoNoBanco(alvo.id)).toBe(`recusada|${noTeto}`);
});

test("motivo com emoji de tom de pele e com BMP no teto: 1.000 pontos valem; 1.001 não", async ({
  page,
}) => {
  await entrarComoAdmin(page, "admin-decide-tom");
  const [, tom, bmp] = doEmoji.pendentes;
  if (!tom || !bmp) throw new Error("sem Propostas do grupo do emoji");
  await page.goto(FILA);

  await abrir(page, tom.titulo, "Aprovar");
  let d = dialogo(page);
  let campo = d.getByLabel("Motivo da decisão");
  let confirmar = d.getByRole("button", { name: "Aprovar", exact: true });
  // 500 x (polegar + tom) = 1.000 pontos, 2.000 unidades: vale. Um ponto a mais (BMP) não.
  await campo.fill(`${TOM_DE_PELE.repeat(500)}a`);
  await expect(d.getByText("1.001 de 1.000 caracteres")).toBeVisible();
  await expect(confirmar).toBeDisabled();
  await campo.fill(TOM_DE_PELE.repeat(500));
  await expect(d.getByText("1.000 de 1.000 caracteres")).toBeVisible();
  await expect(confirmar).toBeEnabled();
  await confirmar.click();
  await expect(page.getByRole("status").filter({ hasText: MENSAGEM_APROVADA })).toBeVisible();
  expect(await pontosNoBanco(tom.id)).toBe("1000");
  await registrarTarefa(doEmoji, tom.id);

  // BMP puro no teto (controle positivo da contagem comum): 1.000 vale, 1.001 não.
  await abrir(page, bmp.titulo, "Recusar");
  d = dialogo(page);
  campo = d.getByLabel("Motivo da decisão");
  confirmar = d.getByRole("button", { name: "Recusar", exact: true });
  await campo.fill("b".repeat(1001));
  await expect(confirmar).toBeDisabled();
  await campo.fill("b".repeat(1000));
  await expect(confirmar).toBeEnabled();
  await confirmar.click();
  await expect(page.getByRole("status").filter({ hasText: MENSAGEM_RECUSADA })).toBeVisible();
  expect(await pontosNoBanco(bmp.id)).toBe("1000");
});

// Conferência visual com o diálogo ABERTO (critério no cabeçalho do arquivo). Capturas só se `JNF_CAPTURAS_DIR` existir.
for (const largura of [360, 390, 768, 1280]) {
  test(`o diálogo cabe em ${largura} px, com o foco em Cancelar e o critério provisório visível`, async ({
    page,
  }) => {
    const admin = await entrarComoAdmin(page, `admin-decide-${largura}`);
    await page.setViewportSize({ width: largura, height: 720 });
    const t = `${prefixo} visual ${largura}`;
    const email = emailDeTeste(`visual-${largura}`);
    await convidarParaTeste(email);
    const dono = await idDoUsuario(email);
    await escrever(
      `insert into privado.proposta_de_fonte (estudante_id, autor, titulo, edicao, motivo, endereco)
       values ($1, 'Autor visual', $2, 'Edição visual', 'Motivo visual.', null)`,
      [dono, t],
    );
    const id = await lerTexto(
      "select id::text as t from privado.proposta_de_fonte where titulo = $1",
      [t],
    );
    grupos.push({
      prefixo,
      semeadas: {
        pendentes: [{ id, autor: "Autor visual", titulo: t, edicao: "Edição visual", motivo: "" }],
        aprovadas: [],
        recusadas: [],
        sessaoAdmin: null,
        adminUsuarioId: null,
      },
    });
    await page.goto(FILA);
    const linha = linhaDe(page, t);
    await seguirAteAchar(page, linha);
    if ((await linha.count()) === 0) {
      // Diagnóstico (demanda 14e592ab): em 2 de ~6 rodadas completas o Admin desta tela caiu em /trilhas ou na 404 sem causa
      // explicada. Em vez de esperar 120 s calado, reprova já com a URL e o estado do Admin no banco.
      const estado = await lerTexto(
        `select concat_ws(' | ', 'papel=' || u.role,
                 'convite=' || coalesce(c.estado || '/' || c.origem || '/' || coalesce(c.moderacao::text, '-'), 'nenhum'),
                 'sessoes=' || (select count(*) from auth.session s where s.user_id = u.id),
                 'mfa=' || (select count(*) from admin.sessao_mfa m join auth.session s on s.id = m.session_id where s.user_id = u.id)) as t
           from auth."user" u left join admin.convite c on c.email_norm = u.email where u.email = $1`,
        [admin.endereco.toLowerCase()],
      ).catch((e: unknown) => `leitura falhou: ${String(e)}`);
      const h1 = await page
        .getByRole("heading", { level: 1 })
        .first()
        .textContent()
        .catch(() => null);
      // 18/12/2026, rodada 4: Admin íntegro e fila na página 1 sem a linha. Separa "a tela leu vazio" de "a proposta sumiu".
      const daProposta = await lerTexto(
        `select concat_ws(' | ',
                 'existe=' || exists (select 1 from privado.proposta_de_fonte where id = $1::uuid),
                 'decisao=' || coalesce((select decisao::text from admin.decisao_de_proposta_de_fonte where proposta_id = $1::uuid), 'nenhuma'),
                 'pendentes_no_banco=' || (select count(*) from privado.proposta_de_fonte p
                                            where not exists (select 1 from admin.decisao_de_proposta_de_fonte d where d.proposta_id = p.id))) as t`,
        [id],
      ).catch((e: unknown) => `leitura falhou: ${String(e)}`);
      const naTela = await page.locator('[data-slot="proposta-da-fila"]').count();
      const mais = await page.getByRole("link", { name: "Mostrar mais" }).count();
      const principal = (
        (await page
          .locator("main")
          .textContent()
          .catch(() => "")) ?? ""
      )
        .replace(/\s+/g, " ")
        .slice(0, 240);
      throw new Error(
        `A linha não apareceu na fila. URL=${page.url()} h1=${h1} linhas_na_tela=${naTela} mostrar_mais=${mais} main="${principal}" proposta: ${daProposta} admin: ${estado}`,
      );
    }
    for (const b of await linha.getByRole("button").all()) {
      await expect
        .poll(async () => (await b.boundingBox())?.height ?? 0)
        .toBeGreaterThanOrEqual(44);
    }
    await abrir(page, t, "Aprovar");
    const d = dialogo(page);
    await expect(d.getByRole("button", { name: "Cancelar" })).toBeFocused();
    await expect(d.locator('[data-slot="marca-provisoria"]')).toBeVisible();
    await expect(d.getByText("0 de 1.000 caracteres")).toBeVisible();
    await expect(d.getByRole("button", { name: "Aprovar", exact: true })).toBeDisabled();
    const caixa = await d.boundingBox();
    expect(caixa).not.toBeNull();
    expect(caixa?.width ?? 0).toBeLessThanOrEqual(Math.min(512, largura));
    expect((caixa?.x ?? -1) >= 0 && (caixa?.x ?? 0) + (caixa?.width ?? 0) <= largura).toBe(true);
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    ).toBe(true);
    // A captura só vale com a animação de entrada terminada (opacidade 1): antes disso o diálogo está translúcido.
    await expect.poll(() => d.evaluate((el) => getComputedStyle(el).opacity)).toBe("1");
    const dir = process.env.JNF_CAPTURAS_DIR;
    if (dir) {
      mkdirSync(dir, { recursive: true });
      await page.screenshot({ path: `${dir}/05-18-decidir-${largura}.png` });
    }
  });
}
