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
import { conferirBancoDescartavel } from "../../support/propostas-de-fonte-e2e";

// O PERCURSO INTEIRO do Retorno (plano 06-18; TRACER 3/3 (b); RET-01, RET-04, RET-05, RET-06; AD6-03; T-06-32). Costura as telas de
// planos diferentes (envio 06-16, fila 06-14, decisão 06-17, "Meus retornos" 06-15): só pela interface, com contextos separados
// (Estudante A, Admin com segundo fator, Estudante B). Nada é semeado além das contas: os Retornos nascem do formulário e as decisões
// do diálogo. Toda asserção olha só linhas da PRÓPRIA execução (marcador único), nunca totais globais.
//
// Critério declarado ANTES de olhar: (1) o que A enviou chega à fila do Admin com o mesmo texto e sem e-mail; (2) a decisão do Admin
// chega a A com a mesma situação e o mesmo motivo, cada motivo no SEU retorno e sem identificar o Admin; (3) B não vê nada de A;
// (4) o banco ganha exatamente 2 retornos e 2 decisões e nenhuma outra tabela de Acervo ou de demanda muda.
test.describe.configure({ mode: "default", timeout: 240_000 });
const expect = esperar.configure({ timeout: 30000 });

const FILA = "/admin/retornos";
const MEUS = "/retornos";
const ENVIAR = "/retornos/enviar";
const AVISO_ACATADO = "Retorno acatado. O Estudante vai ver o motivo.";
const AVISO_RECUSADO = "Retorno recusado. O Estudante vai ver o motivo.";

const marca = randomBytes(5).toString("hex");
const prefixo = `Percurso ${marca}`;
const TEXTO_1 = `${prefixo} um: a passagem citada tem um erro de grafia.`;
const TEXTO_2 = `${prefixo} dois: o site poderia ter um modo de leitura.`;
const REFERENCIA_1 = `${prefixo} ref-um`;
const MOTIVO_1 = `${prefixo} motivo acatado: o erro de grafia procede e será corrigido.`;
const MOTIVO_2 = `${prefixo} motivo recusado: o modo de leitura já está previsto em outra fase.`;

const donos: string[] = [];

// Limpeza só do que o formulário criou nesta execução: retornos dos Estudantes criados aqui, com o prefixo (as decisões vão por cascata).
test.afterAll(async () => {
  conferirBancoDescartavel(process.env.DATABASE_URL_OWNER);
  for (const d of donos) {
    await escrever("delete from privado.retorno where estudante_id = $1 and texto like $2", [
      d,
      `${prefixo}%`,
    ]);
  }
});

const linhaDaFila = (page: Page, t: string) =>
  page.locator('[data-slot="retorno-da-fila"]').filter({ hasText: t });
const meu = (page: Page, t: string) =>
  page.locator('[data-slot="retorno-meu"]').filter({ hasText: t });
const dialogo = (page: Page) => page.getByRole("alertdialog");

async function enviar(
  page: Page,
  tipo: string,
  alvo: string,
  texto: string,
  referencia?: string,
): Promise<void> {
  await page.goto(ENVIAR);
  const botao = page.getByRole("button", { name: "Enviar retorno", exact: true });
  await esperarHidratado(botao);
  await page.getByRole("radio", { name: tipo, exact: true }).check();
  await page.getByRole("radio", { name: alvo, exact: true }).check();
  await page.getByLabel("O que você quer dizer", { exact: true }).fill(texto);
  if (referencia) await page.getByLabel("Referência (opcional)", { exact: true }).fill(referencia);
  await expect(botao).toBeEnabled();
  await botao.click();
  await expect(page.getByRole("heading", { level: 2, name: "Retorno enviado" })).toBeVisible();
}

/** A fila pagina por cursor: segue "Mostrar mais" até achar a linha da própria execução. */
async function acharNaFila(page: Page, filtro: string, t: string): Promise<Locator> {
  await page.goto(`${FILA}?filtro=${filtro}`);
  await seguirAteAchar(page, linhaDaFila(page, t), 10);
  return linhaDaFila(page, t);
}

async function decidir(
  page: Page,
  t: string,
  verbo: "Acatar" | "Recusar",
  motivo: string,
  aviso: string,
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
  await expect(page.getByRole("status").filter({ hasText: aviso })).toBeVisible();
  await expect(dialogo(page)).toHaveCount(0);
  // A tela chama `router.refresh()` depois de decidir; o `goto` seguinte era interrompido por ele (rodada de 16/12). A linha sair
  // dos Pendentes é o sinal de que o refresh pousou.
  await esperarRefreshDaDecisao(linha);
}

// Tabelas que o percurso NÃO pode mexer (Acervo e demanda). Outros testes rodam em paralelo no mesmo banco e mexem nelas, então a
// foto NÃO conta a tabela inteira: conta só o que seria rastro DESTE percurso. Prova: nenhuma linha dessas tabelas carrega o marcador
// único desta execução (texto, referência ou motivo, em qualquer coluna) e nenhuma Proposta (nem tarefa/decisão ligada a ela) é dos
// dois Estudantes daqui. Falha se o produto gravar o Retorno ou a decisão em Acervo/demanda. NÃO prova que nenhuma linha alheia mudou:
// isso é inafirmável com testes paralelos no mesmo banco.
const FORA_DO_PERCURSO = [
  "acervo.fonte",
  "acervo.ficha",
  "admin.tarefa_de_ficha",
  "privado.proposta_de_fonte",
  "admin.decisao_de_proposta_de_fonte",
];
async function fotoDasOutrasTabelas(donoA: string, donoB: string): Promise<string> {
  const partes: string[] = [];
  for (const t of FORA_DO_PERCURSO) {
    partes.push(
      `${t}=${await contar(`select count(*) as n from ${t} x where row_to_json(x)::text like $1`, [`%${marca}%`])}`,
    );
  }
  const dosDois = [donoA, donoB];
  const propostas = await contar(
    "select count(*) as n from privado.proposta_de_fonte where estudante_id in ($1, $2)",
    dosDois,
  );
  const tarefas = await contar(
    `select count(*) as n from admin.tarefa_de_ficha t join privado.proposta_de_fonte p on p.id = t.proposta_id
      where p.estudante_id in ($1, $2)`,
    dosDois,
  );
  const decisoes = await contar(
    `select count(*) as n from admin.decisao_de_proposta_de_fonte d join privado.proposta_de_fonte p on p.id = d.proposta_id
      where p.estudante_id in ($1, $2)`,
    dosDois,
  );
  partes.push(`dosDois=${propostas}/${tarefas}/${decisoes}`);
  return partes.join(";");
}

test("o percurso inteiro: o Estudante envia, o Admin decide com segundo fator, o Estudante lê o motivo", async ({
  page,
  browser,
}) => {
  const emailA = emailDeTeste("percurso-retorno-a");
  const emailB = emailDeTeste("percurso-retorno-b");
  await convidarParaTeste(emailA);
  await convidarParaTeste(emailB);
  await entrarPorLink(page, emailA);
  const donoA = await idDoUsuario(emailA);
  donos.push(donoA, await idDoUsuario(emailB));

  const contextoDoAdmin = await browser.newContext();
  const contextoDeB = await browser.newContext();
  try {
    const admin = await contextoDoAdmin.newPage();
    const adminDeTeste = await entrarComoAdmin(admin, "admin-percurso-retorno");
    const outro = await contextoDeB.newPage();
    await entrarPorLink(outro, emailB);

    const retornosDeA = () =>
      contar("select count(*) as n from privado.retorno where estudante_id = $1", [donoA]);
    const decisoesDeA = () =>
      contar(
        `select count(*) as n from admin.decisao_de_retorno d
           join privado.retorno r on r.id = d.retorno_id where r.estudante_id = $1`,
        [donoA],
      );
    expect(await retornosDeA()).toBe(0);
    expect(await decisoesDeA()).toBe(0);
    const donoB = donos[1] as string;
    const antes = await fotoDasOutrasTabelas(donoA, donoB);

    // 1) A envia os dois pela tela (tipos e alvos diferentes) e os vê Pendentes.
    await enviar(page, "Ajuste", "Uma Passagem", TEXTO_1, REFERENCIA_1);
    await enviar(page, "Melhoria", "O site", TEXTO_2);
    expect(await retornosDeA()).toBe(2);
    expect(
      await lerTexto(
        "select tipo || '/' || alvo as t from privado.retorno where estudante_id = $1 and texto = $2",
        [donoA, TEXTO_1],
      ),
    ).toBe("ajuste/passagem");
    expect(
      await lerTexto(
        "select tipo || '/' || alvo as t from privado.retorno where estudante_id = $1 and texto = $2",
        [donoA, TEXTO_2],
      ),
    ).toBe("melhoria/site");
    await page.goto(MEUS);
    await expect(page.locator('[data-slot="retorno-meu"]').filter({ hasText: marca })).toHaveCount(
      1,
    );
    const pendenteDeA = meu(page, REFERENCIA_1);
    await expect(pendenteDeA).toHaveAttribute("data-situacao", "pendente");

    // 2) O Admin acha os dois na fila pelo marcador; nenhum e-mail na página.
    for (const t of [TEXTO_1, TEXTO_2]) {
      const naFila = await acharNaFila(admin, "pendentes", t);
      await expect(naFila).toHaveCount(1);
      await expect(naFila).toContainText(t);
    }
    let corpoDoAdmin = ((await admin.locator("body").textContent()) ?? "").toLowerCase();
    expect(corpoDoAdmin).not.toContain(emailA.toLowerCase());
    expect(corpoDoAdmin).not.toContain(emailB.toLowerCase());

    // 3) O Admin (com segundo fator) acata o primeiro e recusa o segundo, cada um com o SEU motivo.
    await decidir(admin, TEXTO_1, "Acatar", MOTIVO_1, AVISO_ACATADO);
    expect(await decisoesDeA()).toBe(1);
    await decidir(admin, TEXTO_2, "Recusar", MOTIVO_2, AVISO_RECUSADO);
    expect(await decisoesDeA()).toBe(2);
    expect(
      await lerTexto(
        `select d.decisao || '|' || d.motivo as t from admin.decisao_de_retorno d
           join privado.retorno r on r.id = d.retorno_id where r.texto = $1`,
        [TEXTO_1],
      ),
    ).toBe(`acatado|${MOTIVO_1}`);
    expect(
      await lerTexto(
        `select d.decisao || '|' || d.motivo as t from admin.decisao_de_retorno d
           join privado.retorno r on r.id = d.retorno_id where r.texto = $1`,
        [TEXTO_2],
      ),
    ).toBe(`recusado|${MOTIVO_2}`);
    // Saíram dos Pendentes; ficam cada um no seu filtro.
    await admin.goto(`${FILA}?filtro=pendentes`);
    await expect(linhaDaFila(admin, marca)).toHaveCount(0);
    const acatada = await acharNaFila(admin, "acatados", TEXTO_1);
    await expect(acatada).toHaveCount(1);
    await expect(acatada).toContainText(MOTIVO_1);
    const recusada = await acharNaFila(admin, "recusados", TEXTO_2);
    await expect(recusada).toHaveCount(1);
    await expect(recusada).toContainText(MOTIVO_2);
    corpoDoAdmin = ((await admin.locator("body").textContent()) ?? "").toLowerCase();
    expect(corpoDoAdmin).not.toContain(emailA.toLowerCase());
    expect(corpoDoAdmin).not.toContain(adminDeTeste.endereco.toLowerCase());

    // 4) A recarrega /retornos: Acatado e Recusado, cada motivo no seu retorno, sem identificar o Admin.
    await page.goto(MEUS);
    const acatado = meu(page, MOTIVO_1);
    const recusado = meu(page, MOTIVO_2);
    await expect(acatado).toHaveCount(1);
    await expect(recusado).toHaveCount(1);
    await expect(acatado.locator('[data-slot="selo-de-situacao"]')).toContainText("Acatado");
    await expect(recusado.locator('[data-slot="selo-de-situacao"]')).toContainText("Recusado");
    await expect(acatado).not.toContainText(MOTIVO_2);
    await expect(recusado).not.toContainText(MOTIVO_1);
    // Controle negativo: nenhum retorno de A segue Pendente.
    await expect(
      page.locator('[data-slot="retorno-meu"][data-situacao="pendente"]').filter({
        hasText: marca,
      }),
    ).toHaveCount(0);
    const html = (await page.locator("main").innerHTML()).toLowerCase();
    expect(html).not.toContain((adminDeTeste.endereco as string).toLowerCase());
    expect(html).not.toMatch(/@convite\.example|@exemplo\.invalid/);
    expect(await page.locator("main").textContent()).not.toContain(adminDeTeste.endereco);

    // 5) B, logado, não vê nada de A (nem texto, nem motivo, nem marcador); controle positivo: a página dele existe.
    await outro.goto(MEUS);
    await expect(outro.getByRole("heading", { level: 1, name: "Meus retornos" })).toBeVisible();
    await expect(outro.locator('[data-slot="retorno-meu"]')).toHaveCount(0);
    const corpoDeB = (await outro.locator("body").textContent()) ?? "";
    for (const t of [marca, MOTIVO_1, MOTIVO_2, TEXTO_1, TEXTO_2, REFERENCIA_1]) {
      expect(corpoDeB).not.toContain(t);
    }
    // E a fila do Admin não é dele.
    await outro.goto(FILA);
    await expect(linhaDaFila(outro, marca)).toHaveCount(0);
    expect((await outro.locator("body").textContent()) ?? "").not.toContain(MOTIVO_1);

    // 6) Banco: 2 retornos, 2 decisões; nenhuma outra tabela do Acervo ou de demanda mudou.
    expect(await retornosDeA()).toBe(2);
    expect(await decisoesDeA()).toBe(2);
    expect(await fotoDasOutrasTabelas(donoA, donoB)).toBe(antes);
  } finally {
    await contextoDoAdmin.close();
    await contextoDeB.close();
  }
});
