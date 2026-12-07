import { randomBytes } from "node:crypto";
import { expect as esperar, type Locator, type Page, test } from "@playwright/test";
import { mensagemDeCampo } from "../../../src/modules/propostas-de-fonte/textos";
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
  conferirTetosDaSemente,
} from "../../support/propostas-de-fonte-e2e";
import {
  iniciarServidorDeControle,
  type ServidorDeControle,
} from "../../support/servidor-de-controle";

// PROP-02 PROVADO COM O SERVIDOR DE CONTROLE (plano 05-21; gatilhos 2 e 5; T-05-58 a T-05-60). O Endereço da Proposta aponta para um
// servidor de controle SÓ em 127.0.0.1 (G10); o percurso real (enviar, "Minhas propostas", fila do Admin com filtros, aprovar, reler)
// roda, e a contagem final tem de ser zero conexões e zero requisições. O zero só vale com o CONTROLE POSITIVO no mesmo teste (o próprio
// teste segue o endereço e o servidor conta 1 e 1; depois `reiniciar()`), e com a prova de que o caminho de código foi o real (a tela do
// Admin MOSTRA o endereço como texto, então a Proposta foi lida e renderizada). O formulário não tem arquivo e os cinco endereços de
// esquema perigoso ou com credencial são recusados sem gravar.
// Critério declarado antes: contagem final {0,0}; `a[href]` com o endereço inexistente; endereço inteiro como texto na fila do Admin.
// Contrato real (05-19): a tela do Estudante NÃO exibe o endereço (nem como texto); a prova ali é a ausência de ligação e de requisição.
// Só `--project=computador --workers=1`. WebKit e aparelho real: NÃO EXERCIDOS.
test.describe.configure({ mode: "default", timeout: 240_000 });
const expect = esperar.configure({ timeout: 30000 });

const FILA = "/admin/acervo/propostas";
const MINHAS = "/acervo/propostas";
const PROPOR = "/acervo/propor";
const marca = randomBytes(5).toString("hex");
let controle: ServidorDeControle;

// A limpeza toca SÓ o que esta execução criou: os IDs (Proposta e tarefa) são registrados na criação; nunca se seleciona de novo por dono.
type Registro = { propostas: string[]; tarefas: string[]; dono: string };
const registro: Registro = { propostas: [], tarefas: [], dono: "" };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** Lê o ID da Proposta (por título único e dono) e o da tarefa dela, se houver, e os registra. */
async function registrarCriados(titulo: string, dono: string, r: Registro = registro) {
  const id = await lerTexto(
    "select id::text as t from privado.proposta_de_fonte where titulo = $1 and estudante_id = $2",
    [titulo, dono],
  );
  if (!UUID.test(id)) throw new Error("ID de Proposta inesperado");
  r.dono = dono;
  if (!r.propostas.includes(id)) r.propostas.push(id);
  const n = await contar("select count(*) as n from admin.tarefa_de_ficha where proposta_id = $1", [
    id,
  ]);
  if (n > 0) {
    const t = await lerTexto(
      "select id::text as t from admin.tarefa_de_ficha where proposta_id = $1",
      [id],
    );
    if (!r.tarefas.includes(t)) r.tarefas.push(t);
  }
}

const marcadores = (ids: string[], desde = 1) =>
  ids.map((_, i) => `$${i + desde}::uuid`).join(", ");

/**
 * Remove EXCLUSIVAMENTE o registrado. Antes de escrever, confere por leitura que os alvos existem, são do dono registrado e que a conta
 * é exatamente a esperada (teto exato = quantos a execução criou). Se não bate, aborta SEM escrever.
 */
async function limparRegistrados(r: Registro, esperadas: number, esperadasTarefas: number) {
  conferirBancoDescartavel(process.env.DATABASE_URL_OWNER);
  if (r.propostas.length !== esperadas || r.tarefas.length !== esperadasTarefas) {
    throw new Error("Limpeza abortada: o registro não tem a contagem esperada; nada foi apagado.");
  }
  if (r.propostas.length === 0) return;
  for (const id of [...r.propostas, ...r.tarefas]) {
    if (!UUID.test(id)) throw new Error("Limpeza abortada: ID inválido; nada foi apagado.");
  }
  const lidasP = await contar(
    `select count(*) as n from privado.proposta_de_fonte where id in (${marcadores(r.propostas)}) and estudante_id = $${r.propostas.length + 1}::uuid`,
    [...r.propostas, r.dono],
  );
  const lidasT =
    r.tarefas.length === 0
      ? 0
      : await contar(
          `select count(*) as n from admin.tarefa_de_ficha where id in (${marcadores(r.tarefas)}) and proposta_id in (${marcadores(r.propostas, r.tarefas.length + 1)})`,
          [...r.tarefas, ...r.propostas],
        );
  if (lidasP !== esperadas || lidasT !== esperadasTarefas) {
    throw new Error("Limpeza abortada: os alvos lidos não são os registrados; nada foi apagado.");
  }
  conferirTetosDaSemente(lidasP, lidasT);
  if (r.tarefas.length > 0) {
    await escrever(
      `delete from admin.tarefa_de_ficha where id in (${marcadores(r.tarefas)})`,
      r.tarefas,
    );
  }
  await escrever(
    `delete from privado.proposta_de_fonte where id in (${marcadores(r.propostas)})`,
    r.propostas,
  );
}

test.beforeAll(async () => {
  controle = await iniciarServidorDeControle();
});

test.afterAll(async () => {
  await controle?.fechar();
  await limparRegistrados(registro, registro.propostas.length, registro.tarefas.length);
});

const linhaDaFila = (page: Page, t: string) =>
  page.locator('[data-slot="proposta-da-fila"]').filter({ hasText: t });
const minha = (page: Page, t: string) =>
  page.locator('[data-slot="proposta-minha"]').filter({ hasText: t });
const campo = (page: Page, nome: string) => page.getByLabel(nome, { exact: true });
const botaoEnviar = (page: Page) =>
  page.getByRole("button", { name: "Enviar proposta", exact: true });

async function abrirFormulario(page: Page) {
  await page.goto(PROPOR);
  await esperarHidratado(botaoEnviar(page));
}

async function preencher(page: Page, v: Record<string, string>) {
  await campo(page, "Autor").fill(v.autor as string);
  await campo(page, "Título").fill(v.titulo as string);
  await campo(page, "Edição").fill(v.edicao as string);
  await campo(page, "Motivo").fill(v.motivo as string);
  await campo(page, "Endereço (opcional)").fill(v.endereco as string);
}

async function acharNaFila(page: Page, filtro: string, t: string): Promise<Locator> {
  await page.goto(`${FILA}?filtro=${filtro}`);
  await expect(page.getByRole("heading", { level: 1, name: "Propostas de fonte" })).toBeVisible();
  for (let i = 0; i < 10; i++) {
    if ((await linhaDaFila(page, t).count()) > 0) break;
    const mais = page.getByRole("link", { name: "Mostrar mais" });
    if ((await mais.count()) === 0) break;
    await mais.first().click();
    await page.waitForLoadState("domcontentloaded");
  }
  return linhaDaFila(page, t);
}

test("PROP-02: o endereço da Proposta nunca é acessado, com controle positivo, e não há arquivo", async ({
  page,
  browser,
}) => {
  // CONTROLE NEGATIVO inicial e POSITIVO: o instrumento sabe contar.
  expect(controle.contagem()).toEqual({ conexoes: 0, requisicoes: 0 });
  const resposta = await fetch(controle.url(`/controle-${marca}`));
  expect(resposta.status).toBe(200);
  expect(controle.contagem()).toEqual({ conexoes: 1, requisicoes: 1 });
  controle.reiniciar();
  expect(controle.contagem()).toEqual({ conexoes: 0, requisicoes: 0 });

  const emailA = emailDeTeste("sem-acesso");
  await convidarParaTeste(emailA);
  await entrarPorLink(page, emailA);
  const dono = await idDoUsuario(emailA);
  const endereco = controle.url(`/proposta-${marca}`);
  const v = {
    autor: `Sem acesso autor ${marca}`,
    titulo: `Sem acesso obra ${marca}`,
    edicao: `Sem acesso edicao ${marca}`,
    motivo: `Sem acesso motivo ${marca}`,
    endereco,
  };
  const motivoDecisao = `Sem acesso decisao ${marca}: vale escrever a ficha.`;

  const contextoDoAdmin = await browser.newContext();
  try {
    const admin = await contextoDoAdmin.newPage();
    await entrarComoAdmin(admin, "admin-sem-acesso");

    // O formulário: sem arquivo, sem multipart.
    await abrirFormulario(page);
    await expect(page.locator('input[type="file"]')).toHaveCount(0);
    const enctype = await page
      .locator("form")
      .evaluate((f) => (f as HTMLFormElement).enctype.toLowerCase());
    expect(enctype).not.toMatch(/multipart/);
    expect(enctype).toBe("application/x-www-form-urlencoded"); // controle: o leitor leu um valor de verdade

    // Cinco endereços proibidos: recusados no campo, nada gravado, servidor de controle em zero.
    const proibidos = [
      "javascript:alert(1)",
      "data:text/plain,x",
      "file:///etc/hosts",
      "ftp://exemplo.invalid/x",
      "http://usuario:senha@exemplo.invalid/",
    ];
    const contarDoDono = () =>
      contar("select count(*) as n from privado.proposta_de_fonte where estudante_id = $1", [dono]);
    for (const ruim of proibidos) {
      await abrirFormulario(page);
      await preencher(page, { ...v, endereco: ruim });
      await botaoEnviar(page).click();
      await expect(page.getByText(mensagemDeCampo("endereco", "endereco"))).toBeVisible();
      await expect(campo(page, "Endereço (opcional)")).toHaveAttribute("aria-invalid", "true");
      expect(await contarDoDono(), `gravou: ${ruim}`).toBe(0);
    }

    // Envio válido com o endereço do servidor de controle.
    await abrirFormulario(page);
    await preencher(page, v);
    await botaoEnviar(page).click();
    await expect(page.getByRole("heading", { level: 2, name: "Proposta enviada" })).toBeVisible();
    expect(await contarDoDono()).toBe(1);
    await registrarCriados(v.titulo, dono);

    // "Minhas propostas": a Proposta está lá; sem ligação para o endereço.
    await page.goto(MINHAS);
    await expect(minha(page, v.titulo)).toHaveCount(1);
    await expect(page.locator(`a[href*="${marca}"]`)).toHaveCount(0);
    await expect(page.locator(`a[href^="http://127.0.0.1"]`)).toHaveCount(0);

    // Fila do Admin: o endereço aparece INTEIRO como texto (prova que a Proposta foi lida e renderizada), sem ligação.
    const naFila = await acharNaFila(admin, "pendentes", v.titulo);
    await expect(naFila).toHaveCount(1);
    await expect(naFila.locator('[data-slot="endereco"]')).toHaveText(endereco);
    await expect(naFila.locator("a")).toHaveCount(0);
    await expect(admin.locator(`a[href*="${marca}"]`)).toHaveCount(0);

    // Filtros da fila e decisão (aprovar com motivo).
    for (const filtro of ["aprovadas", "recusadas"]) {
      await admin.goto(`${FILA}?filtro=${filtro}`);
      await expect(
        admin.getByRole("heading", { level: 1, name: "Propostas de fonte" }),
      ).toBeVisible();
    }
    const linha = await acharNaFila(admin, "pendentes", v.titulo);
    const aprovar = linha.getByRole("button", { name: "Aprovar", exact: true });
    await esperarHidratado(aprovar);
    await aprovar.click();
    const dialogo = admin.getByRole("alertdialog");
    await expect(dialogo).toBeVisible();
    await dialogo.getByLabel("Motivo da decisão").fill(motivoDecisao);
    await dialogo.getByRole("button", { name: "Aprovar", exact: true }).click();
    await expect(
      admin.getByRole("status").filter({ hasText: "Tarefa de ficha criada em rascunho" }),
    ).toBeVisible();
    const aprovada = await acharNaFila(admin, "aprovadas", v.titulo);
    await expect(aprovada).toHaveCount(1);
    await registrarCriados(v.titulo, dono); // agora com o ID da tarefa de ficha
    expect(registro.tarefas.length).toBe(1);
    await expect(aprovada.locator('[data-slot="endereco"]')).toHaveText(endereco);
    await expect(aprovada.locator("a")).toHaveCount(0);

    // O Estudante relê como aprovada.
    await page.goto(MINHAS);
    await expect(minha(page, v.titulo).locator('[data-slot="selo-de-situacao"]')).toContainText(
      "Aprovada",
    );
    await expect(minha(page, v.titulo).locator("a")).toHaveCount(0);
    await expect(page.locator(`a[href*="${marca}"]`)).toHaveCount(0);

    // Ociosidade e espera fixa: uma busca de prévia tardia teria tempo de aparecer.
    await page.waitForLoadState("networkidle");
    await admin.waitForLoadState("networkidle");
    await page.waitForTimeout(3000);

    // A MEDIÇÃO: zero conexões e zero requisições em todo o percurso (o controle positivo foi feito no começo, no mesmo teste).
    expect(controle.contagem()).toEqual({ conexoes: 0, requisicoes: 0 });
    expect(controle.requisicoes()).toEqual([]);
  } finally {
    await contextoDoAdmin.close();
  }
});

// CONTROLE DA LIMPEZA (instrumento que apaga): só o registrado sai; o resto do mesmo dono sobrevive; teto exato aborta sem escrever.
test("a limpeza apaga só os IDs registrados e aborta sem escrever se a conta não bate", async ({
  page,
}) => {
  const email = emailDeTeste("limpeza");
  await convidarParaTeste(email);
  await entrarPorLink(page, email);
  const dono = await idDoUsuario(email);
  const enviar = async (rotulo: string) => {
    const titulo = `Limpeza ${rotulo} ${marca}`;
    await abrirFormulario(page);
    await preencher(page, {
      autor: `Limpeza autor ${marca}`,
      titulo,
      edicao: `Limpeza edicao ${marca}`,
      motivo: `Limpeza motivo ${marca}`,
      endereco: "",
    });
    await botaoEnviar(page).click();
    await expect(page.getByRole("heading", { level: 2, name: "Proposta enviada" })).toBeVisible();
    return titulo;
  };
  const doDono = () =>
    contar("select count(*) as n from privado.proposta_de_fonte where estudante_id = $1", [dono]);
  const tituloA = await enviar("a");
  const tituloB = await enviar("b");
  expect(await doDono()).toBe(2);

  const nosso: Registro = { propostas: [], tarefas: [], dono: "" };
  await registrarCriados(tituloA, dono, nosso);
  expect(nosso.propostas.length).toBe(1);

  // Teto exato: a execução diz que criou 0, o registro tem 1 (um alvo a mais): aborta, nada some.
  await expect(limparRegistrados(nosso, 0, 0)).rejects.toThrow(/abortada/);
  expect(await doDono()).toBe(2);
  // Registro adulterado (dono errado): os alvos lidos não são os registrados: aborta, nada some.
  await expect(
    limparRegistrados({ ...nosso, dono: "00000000-0000-0000-0000-000000000000" }, 1, 0),
  ).rejects.toThrow(/abortada/);
  expect(await doDono()).toBe(2);

  // Conta exata: apaga a registrada; a outra Proposta do MESMO dono, fora do registro, sobrevive.
  await limparRegistrados(nosso, 1, 0);
  expect(await doDono()).toBe(1);
  expect(
    await contar("select count(*) as n from privado.proposta_de_fonte where titulo = $1", [
      tituloB,
    ]),
  ).toBe(1);

  // A que sobrou é registrada e apagada por este mesmo caminho (nada fica no banco da execução).
  const resto: Registro = { propostas: [], tarefas: [], dono: "" };
  await registrarCriados(tituloB, dono, resto);
  await limparRegistrados(resto, 1, 0);
  expect(await doDono()).toBe(0);
});
