import { randomBytes } from "node:crypto";
import { expect as esperar, type Locator, type Page, test } from "@playwright/test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { mensagemDeCampo } from "../../../src/modules/propostas-de-fonte/textos";
import { procurarNoLog, procurarNoLogEmQualquerForma, vazaEm } from "../../support/captura-logs";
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
  conferirTetosDaSemente,
} from "../../support/propostas-de-fonte-e2e";
import {
  avaliarInstantaneo,
  type Criterio,
  coletarInstantaneo,
  fragmentosRepetidos,
  gerarHostis,
  type ItemHostil,
  type Problema,
  propostaDoItem,
} from "../../support/propostas-hostis";
import { iniciarServidorDeControle } from "../../support/servidor-de-controle";

// SP-12 (plano 05-22; PROP-01, PROP-03; T-05-61 a T-05-63): o texto da Proposta e o motivo da decisão são dado de terceiro NÃO CONFIÁVEL.
// Cada item do corpus hostil (`propostas-hostis.ts`) percorre as TRÊS telas e o diálogo, pela interface real: o Estudante ENVIA pelo
// formulário, vê em "Minhas propostas"; o Admin acha na fila, abre o diálogo e DECIDE com um motivo também hostil; o Estudante e a fila
// mostram a decisão. Prova, por item e por tela: (1) o texto aparece como caracteres literais (texto e serialização escapada); (2) nenhum
// elemento, atributo, evento ou ligação novo (detector `avaliarInstantaneo`); (3) `window.__pwn` indefinido e nenhum diálogo do navegador;
// (4) nada de rede fora do servidor do teste e ZERO acessos ao servidor de controle (que os textos hostis citam); (5) nada em URL, título
// da aba nem log do servidor; (6) sem rolagem horizontal a 360 px. Cada lote usa um Estudante novo (o teto é 5 pendentes por Estudante).
// Controles: o detector acusa um renderizador mutilado de propósito (dangerouslySetInnerHTML) e não acusa o escapado; o servidor de
// controle recebe o tráfego do navegador quando o HTML É interpretado; o dialog e o `__pwn` são vistos; o log vê um marcador em URL.
// Asserções só sobre linhas da PRÓPRIA execução (ids lidos do banco). Só `--project=computador`; WebKit e celular NÃO EXERCIDOS.
test.describe.configure({ mode: "default", timeout: 600_000 });
const expect = esperar.configure({ timeout: 30000 });

const POR_LOTE = 5;
const TOTAL = gerarHostis({ urlDeControle: "http://127.0.0.1:1" }).aceitos.length;
const LOTES = Math.ceil(TOTAL / POR_LOTE);

const FILA = "/admin/acervo/propostas";
const MINHAS = "/acervo/propostas";
const PROPOR = "/acervo/propor";
const LARGURA = 360;
const MENSAGEM_APROVADA = /Tarefa de ficha criada em rascunho/;
const MENSAGEM_RECUSADA = /Proposta recusada\. O Estudante vai ver o motivo\./;
const ROTULO_DO_CAMPO = {
  autor: "Autor",
  titulo: "Título",
  edicao: "Edição",
  motivo: "Motivo",
  endereco: "Endereço (opcional)",
} as const;

let admin: Page;
const urlsDoAdmin: string[] = [];
let titulosDoAdmin: string[] = [];
const dialogosDoAdmin: string[] = [];

test.beforeAll(async ({ browser }) => {
  const contexto = await browser.newContext({ viewport: { width: LARGURA, height: 900 } });
  admin = await contexto.newPage();
  admin.on("request", (r) => urlsDoAdmin.push(r.url()));
  admin.on("framenavigated", (f) => urlsDoAdmin.push(f.url()));
  admin.on("dialog", (d) => {
    dialogosDoAdmin.push(d.type());
    void d.dismiss();
  });
  await entrarComoAdmin(admin, "admin-hostil");
});

/**
 * REGISTRO do que ESTA execução criou: só estes IDs podem ser apagados (nunca por dono, prefixo ou título). Cada entrada leva a
 * IDENTIDADE esperada da linha (título e dono; na tarefa, a Proposta e o título), conferida quando se registra (exatamente 1 linha) e de novo
 * antes de apagar: um ID trocado por outro da mesma quantidade (outro título ou outro dono) aborta sem escrever, o que a contagem sozinha não vê.
 */
type PropostaRegistrada = { id: string; titulo: string; dono: string };
type TarefaRegistrada = { id: string; propostaId: string; titulo: string };
type Registro = { propostas: PropostaRegistrada[]; tarefas: TarefaRegistrada[] };
const registro: Registro = { propostas: [], tarefas: [] };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

async function linhasDoBanco<T>(consulta: string, parametros: unknown[]): Promise<T[]> {
  conferirBancoDescartavel(process.env.DATABASE_URL_OWNER);
  const { default: pg } = await import("pg");
  const c = new pg.Client({ connectionString: process.env.DATABASE_URL_OWNER });
  await c.connect();
  try {
    return (await c.query(consulta, parametros)).rows as T[];
  } finally {
    await c.end();
  }
}
const listaDeUuid = (ids: string[]) => `{${ids.join(",")}}`;
type LinhaP = { id: string; titulo: string; dono: string };
const lerPropostas = (ids: string[]) =>
  linhasDoBanco<LinhaP>(
    "select id::text as id, titulo, estudante_id::text as dono from privado.proposta_de_fonte where id = any($1::uuid[])",
    [listaDeUuid(ids)],
  );
type LinhaT = { id: string; propostaId: string; titulo: string };
const lerTarefas = (ids: string[]) =>
  linhasDoBanco<LinhaT>(
    'select id::text as id, proposta_id::text as "propostaId", titulo from admin.tarefa_de_ficha where id = any($1::uuid[])',
    [listaDeUuid(ids)],
  );

/** Registra a Proposta que a tela criou: exatamente 1 linha com o título esperado e o dono da execução; senão aborta sem registrar. */
async function registrarProposta(dono: string, titulo: string): Promise<string> {
  const linhas = await linhasDoBanco<LinhaP>(
    "select id::text as id, titulo, estudante_id::text as dono from privado.proposta_de_fonte where estudante_id = $1::uuid and titulo = $2",
    [dono, titulo],
  );
  const l = linhas[0];
  if (linhas.length !== 1 || !l || !UUID.test(l.id) || l.titulo !== titulo || l.dono !== dono) {
    throw new Error(`Registro abortado: ${linhas.length} linha(s) para o título esperado.`);
  }
  registro.propostas.push({ id: l.id, titulo, dono });
  return l.id;
}

/** A tarefa de ficha que a aprovação criou: lida pelo ID da Proposta registrada; o título tem de ser o da Proposta e a contagem, a esperada. */
async function registrarTarefasDe(
  propostas: PropostaRegistrada[],
  esperadas: number,
): Promise<void> {
  const linhas = await linhasDoBanco<LinhaT>(
    'select id::text as id, proposta_id::text as "propostaId", titulo from admin.tarefa_de_ficha where proposta_id = any($1::uuid[])',
    [listaDeUuid(propostas.map((p) => p.id))],
  );
  const dasPropostas = new Map(propostas.map((p) => [p.id, p.titulo]));
  if (linhas.length !== esperadas) {
    throw new Error(`Registro abortado: ${linhas.length} tarefa(s), esperadas ${esperadas}.`);
  }
  for (const t of linhas) {
    if (!UUID.test(t.id) || dasPropostas.get(t.propostaId) !== t.titulo) {
      throw new Error("Registro abortado: a tarefa lida não é a da Proposta registrada.");
    }
    registro.tarefas.push({ id: t.id, propostaId: t.propostaId, titulo: t.titulo });
  }
}

async function limpar(reg: Registro): Promise<void> {
  conferirBancoDescartavel(process.env.DATABASE_URL_OWNER);
  const ids = [...reg.propostas.map((p) => p.id), ...reg.tarefas.map((t) => t.id)];
  if (ids.some((id) => !UUID.test(id))) {
    throw new Error("Registro com ID malformado: nada foi apagado.");
  }
  conferirTetosDaSemente(reg.propostas.length, reg.tarefas.length);
  if (ids.length === 0) return;
  const lp = await lerPropostas(reg.propostas.map((p) => p.id));
  const lt = await lerTarefas(reg.tarefas.map((t) => t.id));
  // Teto exato e IDENTIDADE: cada linha lida tem de ser a registrada (mesmo título e mesmo dono); basta uma divergir para abortar sem escrever.
  const porId = new Map(reg.propostas.map((p) => [p.id, p]));
  const tarefaPorId = new Map(reg.tarefas.map((t) => [t.id, t]));
  if (lp.length > reg.propostas.length || lt.length > reg.tarefas.length) {
    throw new Error("Os alvos passam do registro: nada foi apagado.");
  }
  for (const l of lp) {
    const r = porId.get(l.id);
    if (!r || r.titulo !== l.titulo || r.dono !== l.dono) {
      throw new Error("Uma Proposta lida não é a registrada (título ou dono): nada foi apagado.");
    }
  }
  for (const l of lt) {
    const r = tarefaPorId.get(l.id);
    if (!r || r.titulo !== l.titulo || r.propostaId !== l.propostaId) {
      throw new Error("Uma tarefa lida não é a registrada (título ou Proposta): nada foi apagado.");
    }
  }
  await escrever("delete from admin.tarefa_de_ficha where id = any($1::uuid[])", [
    listaDeUuid(lt.map((l) => l.id)),
  ]);
  await escrever("delete from privado.proposta_de_fonte where id = any($1::uuid[])", [
    listaDeUuid(lp.map((l) => l.id)),
  ]);
}

test.afterAll(async () => {
  await admin?.context().close();
  await limpar(registro);
});

// ------------------------------------------------------------------------------------------------------------------------------
// Instrumentos
// ------------------------------------------------------------------------------------------------------------------------------

type Vigia = { urls: string[]; dialogos: string[]; erros: string[] };
function vigiar(page: Page): Vigia {
  const v: Vigia = { urls: [], dialogos: [], erros: [] };
  page.on("request", (r) => v.urls.push(r.url()));
  page.on("framenavigated", (f) => v.urls.push(f.url()));
  page.on("dialog", (d) => {
    v.dialogos.push(d.type());
    void d.dismiss();
  });
  // A mensagem fica guardada: só a contagem não diz se o erro veio do texto hostil ou da navegação.
  // Única exceção, medida em 18/12/2026 (4 de 4 erros em 3 lotes reprovados, só no WebKit): o painel de erros do Next em
  // DESENVOLVIMENTO busca a pilha em `/__nextjs_original-stack-frames` da própria origem e o WebKit bloqueia a busca quando a página
  // sai (de /trilhas ao entrar, de /acervo/propor). Não existe em produção nem nasce do texto hostil; qualquer outro erro reprova.
  const doPainelDeDesenvolvimento = (m: string) =>
    /^Fetch API cannot load http:\s*\/+localhost:\d+\/__nextjs_original-stack-frames due to access control checks\.$/.test(
      m,
    );
  page.on("pageerror", (e) => {
    if (doPainelDeDesenvolvimento(e.message)) return;
    v.erros.push(`${e.name}: ${e.message} @ ${page.url()}`);
  });
  return v;
}
const foraDoServidor = (urls: string[], origem: string) =>
  urls.filter((u) => /^https?:/.test(u) && new URL(u).origin !== origem);

/** Códigos de violação de uma raiz da tela (nunca o conteúdo). */
async function violacoes(raiz: Locator, criterio: Criterio): Promise<string[]> {
  const inst = await raiz.evaluate(coletarInstantaneo);
  expect(inst.nos.length, "o instrumento mediu elementos").toBeGreaterThan(1);
  return avaliarInstantaneo(inst, criterio);
}

/** O que a página não pode ter, medido no navegador: nada executou e nada novo foi plantado na região principal. */
async function paginaLimpa(page: Page, marcadores: string[]) {
  const r = await page.evaluate((ms) => {
    const pwn = (window as unknown as { __pwn?: unknown }).__pwn;
    const principal = document.querySelector("main") ?? document.body;
    const plantado = principal.querySelectorAll(
      "script, iframe, object, embed, style, link, base, meta, img",
    ).length;
    const comEvento = document.querySelectorAll(
      "[onerror],[onload],[onfocus],[onclick],[onmouseover],[ontoggle]",
    ).length;
    const javascript = document.querySelectorAll('a[href^="javascript:" i]').length;
    // Esqueleto alfanumérico sem caixa nem acento (a mesma ideia de `vazou`, escrita aqui porque este código roda no navegador).
    const esq = (t: string) =>
      t
        .normalize("NFKD")
        .replace(/\p{M}/gu, "")
        .toLowerCase()
        .replace(/[^a-z0-9]/g, "");
    const marcadorEmAtributo = Array.from(document.querySelectorAll("*")).some((e) =>
      Array.from(e.attributes).some(
        (a) => a.name !== "value" && ms.some((m) => esq(a.value).includes(esq(m))),
      ),
    );
    const sobraHorizontal =
      document.documentElement.scrollWidth - document.documentElement.clientWidth;
    return {
      pwn: pwn === undefined,
      plantado,
      comEvento,
      javascript,
      marcadorEmAtributo,
      sobraHorizontal,
      titulo: document.title,
    };
  }, marcadores);
  expect(r.pwn, "window.__pwn indefinido").toBe(true);
  expect(r.plantado, "nenhum script/embutido/estilo/imagem na região principal").toBe(0);
  expect(r.comEvento, "nenhum atributo de evento").toBe(0);
  expect(r.javascript, "nenhuma ligação javascript:").toBe(0);
  expect(r.marcadorEmAtributo, "o texto não virou valor de atributo").toBe(false);
  expect(r.sobraHorizontal, "sem rolagem horizontal a 360 px").toBeLessThanOrEqual(0);
  return r.titulo;
}

const NEUTROS = {
  autor: "Autor de teste",
  edicao: "Edicao de teste",
  motivo: "Motivo de teste do Estudante.",
};
/** Os textos que cada campo mostra, depois da normalização do servidor: o literal do item no campo dele, o neutro nos outros. */
function literaisDoItem(item: ItemHostil) {
  const l = item.literal as string;
  return {
    autor: item.campo === "autor" ? l : NEUTROS.autor,
    titulo: item.campo === "titulo" ? l : `${item.marcador} titulo neutro`,
    edicao: item.campo === "edicao" ? l : NEUTROS.edicao,
    motivo: item.campo === "motivo" ? l : NEUTROS.motivo,
    endereco: item.campo === "endereco" ? l : null,
  };
}
const regexDoMarcador = (m: string) => new RegExp(`${m}(?!\\d)`);

async function enviarPeloFormulario(page: Page, item: ItemHostil, vigia: Vigia): Promise<void> {
  await page.goto(PROPOR);
  const enviar = page.getByRole("button", { name: "Enviar proposta", exact: true });
  await esperarHidratado(enviar);
  const campos = propostaDoItem(item);
  for (const nome of ["autor", "titulo", "edicao", "motivo", "endereco"] as const) {
    const valor = campos[nome];
    if (valor !== undefined)
      await page.getByLabel(ROTULO_DO_CAMPO[nome], { exact: true }).fill(valor);
  }
  // O que o navegador guardou é o digitado, como caracteres: o campo não interpreta nada (só vale para o que o navegador mantém).
  if (item.viaFormulario) {
    const digitado = await page
      .getByLabel(ROTULO_DO_CAMPO[item.campo], { exact: true })
      .inputValue();
    expect(digitado, "o campo guarda o texto digitado").toBe(item.valor);
  }
  const marcadores = [item.marcador];
  const criterio: Criterio = {
    superficie: "formulario",
    marcador: item.marcador,
    literais: [],
    toleradas: ["form", "input", "a"],
  };
  expect(await violacoes(page.locator("main"), criterio), `${item.id}: formulário`).toEqual([]);
  await paginaLimpa(page, marcadores);
  await expect(enviar).toBeEnabled();
  await enviar.click();
  await expect(page.getByRole("heading", { level: 2, name: "Proposta enviada" })).toBeVisible();
  // O envio deixa pedidos em voo depois do título (resposta da ação, pré-carga das ligações da confirmação). O `goto` do item seguinte
  // os abortava; no WebKit o fetch abortado vira "TypeError: Load failed" na tela e o overlay de desenvolvimento, ao buscar a pilha
  // durante a saída, gera um erro de página (medido: 5 de 28 lotes no celular, 15/12). Assentar a rede antes de sair.
  await page.waitForLoadState("networkidle");
  expect(await violacoes(page.locator("main"), criterio), `${item.id}: depois do envio`).toEqual(
    [],
  );
  expect(vigia.dialogos).toEqual([]);
}

/** A linha do Estudante em "Minhas propostas". */
const minha = (page: Page, item: ItemHostil) =>
  page.locator('[data-slot="proposta-minha"]').filter({ hasText: regexDoMarcador(item.marcador) });
const linhaDaFila = (page: Page, id: string) => page.locator(`[data-proposta="${id}"]`);

async function acharNaFila(page: Page, filtro: string, id: string): Promise<Locator> {
  await page.goto(`${FILA}?filtro=${filtro}`);
  await expect(page.getByRole("heading", { level: 1, name: "Propostas de fonte" })).toBeVisible();
  await seguirAteAchar(page, linhaDaFila(page, id), 20);
  return linhaDaFila(page, id);
}

async function conferirMinhas(
  page: Page,
  itens: ItemHostil[],
  situacao: "Pendente" | "Aprovada" | "Recusada",
  situacoes?: Map<string, "Aprovada" | "Recusada">,
) {
  await page.goto(MINHAS);
  await expect(page.getByRole("heading", { level: 1, name: "Minhas propostas" })).toBeVisible();
  for (const item of itens) {
    const linha = minha(page, item);
    await expect(linha, `${item.id}: uma linha em Minhas`).toHaveCount(1);
    const l = literaisDoItem(item);
    const esperada = situacao === "Pendente" ? "Pendente" : (situacoes?.get(item.id) ?? situacao);
    await expect(linha.locator('[data-slot="selo-de-situacao"]')).toContainText(esperada);
    const literais = [l.titulo, l.autor, l.edicao];
    if (situacao !== "Pendente") literais.push(item.decisao as string);
    // O endereço NUNCA aparece ao Estudante (decisão do 05-17) e a ligação nunca nasce.
    const criterio: Criterio = {
      superficie: "linha",
      marcador: item.marcador,
      literais,
      ausentes: l.endereco ? [l.endereco] : [],
    };
    expect(await violacoes(linha, criterio), `${item.id}: Minhas (${situacao})`).toEqual([]);
  }
}

async function conferirFila(
  page: Page,
  ids: Map<string, string>,
  itens: ItemHostil[],
  filtro: string,
) {
  for (const item of itens) {
    const id = ids.get(item.id) as string;
    const linha = await acharNaFila(page, filtro, id);
    await expect(linha, `${item.id}: uma linha na fila (${filtro})`).toHaveCount(1);
    const l = literaisDoItem(item);
    const literais = [l.titulo, l.autor, l.edicao, l.motivo];
    if (l.endereco) literais.push(l.endereco);
    if (filtro !== "pendentes") literais.push(item.decisao as string);
    const criterio: Criterio = { superficie: "linha", marcador: item.marcador, literais };
    expect(await violacoes(linha, criterio), `${item.id}: fila (${filtro})`).toEqual([]);
    if (l.endereco) await expect(linha.locator('[data-slot="endereco"]')).toHaveText(l.endereco);
  }
}

async function decidirPeloDialogo(
  item: ItemHostil,
  id: string,
  verbo: "Aprovar" | "Recusar",
): Promise<void> {
  const l = literaisDoItem(item);
  const linha = await acharNaFila(admin, "pendentes", id);
  await expect(linha).toHaveCount(1);
  const botao = linha.getByRole("button", { name: verbo, exact: true });
  await esperarHidratado(botao);
  await expect(botao).toBeEnabled();
  await botao.click();
  const dialogo = admin.getByRole("alertdialog");
  await expect(dialogo).toBeVisible();
  const motivo = dialogo.getByLabel("Motivo da decisão");
  await motivo.fill(item.decisao as string);
  // O texto digitado pelo Admin fica no campo, como caracteres; o diálogo mostra título e autor da Proposta só como texto.
  expect(await motivo.inputValue()).toBe(item.decisao);
  const descricao = await dialogo.evaluate((el) => {
    const d = document.getElementById(el.getAttribute("aria-describedby") ?? "");
    return d ? { filhos: d.childElementCount, texto: d.textContent ?? "" } : null;
  });
  expect(descricao, `${item.id}: o diálogo tem descrição`).not.toBeNull();
  expect(descricao?.filhos, `${item.id}: a descrição não tem elemento filho`).toBe(0);
  expect(descricao?.texto).toBe(`${l.titulo}, de ${l.autor}`);
  const criterio: Criterio = {
    superficie: "dialogo",
    marcador: item.marcador,
    literais: [l.titulo, l.autor],
    toleradas: ["form"],
  };
  expect(await violacoes(dialogo, criterio), `${item.id}: diálogo`).toEqual([]);
  await expect(dialogo.getByRole("button", { name: verbo, exact: true })).toBeEnabled();
  await dialogo.getByRole("button", { name: verbo, exact: true }).click();
  await expect(
    admin
      .getByRole("status")
      .filter({ hasText: verbo === "Aprovar" ? MENSAGEM_APROVADA : MENSAGEM_RECUSADA }),
  ).toBeVisible();
  await expect(admin.getByRole("alertdialog")).toHaveCount(0);
  // O `router.refresh()` da decisão ainda está em voo: a linha sair dos Pendentes é o sinal de que pousou, antes do próximo `goto`.
  await esperarRefreshDaDecisao(linhaDaFila(admin, id));
}

// ------------------------------------------------------------------------------------------------------------------------------
// Os lotes: o corpus inteiro pelas três telas
// ------------------------------------------------------------------------------------------------------------------------------

for (let n = 0; n < LOTES; n++) {
  test(`lote ${n + 1} de ${LOTES}: envio, Minhas, fila e diálogo mostram só texto literal`, async ({
    page,
  }) => {
    const controle = await iniciarServidorDeControle();
    try {
      const { aceitos } = gerarHostis({ urlDeControle: controle.url() });
      const itens = aceitos.slice(n * POR_LOTE, (n + 1) * POR_LOTE);
      expect(itens.length, "o lote tem itens").toBeGreaterThan(0);
      const marcadores = itens.map((i) => i.marcador);
      await page.setViewportSize({ width: LARGURA, height: 900 });

      const email = emailDeTeste(`hostil-${n}`);
      await convidarParaTeste(email);
      await entrarPorLink(page, email);
      const dono = await idDoUsuario(email);
      const origem = new URL(page.url()).origin;
      const vigia = vigiar(page);
      const urlsAntes = urlsDoAdmin.length;
      const dialogosAntes = dialogosDoAdmin.length;
      const titulos: string[] = [];

      // 1) ENVIO: cada item pelo formulário real; o servidor grava o literal esperado (a validação real normalizou).
      const ids = new Map<string, string>();
      for (const item of itens) {
        await enviarPeloFormulario(page, item, vigia);
        const coluna = item.campo === "endereco" ? "endereco" : item.campo;
        const gravado = await lerTexto(
          `select ${coluna} as t from privado.proposta_de_fonte where estudante_id = $1 and position($2 in titulo) > 0`,
          [dono, item.marcador],
        );
        expect(gravado, `${item.id}: o banco guarda o literal`).toBe(item.literal);
        const tituloEsperado =
          item.campo === "titulo" ? (item.literal as string) : `${item.marcador} titulo neutro`;
        const id = await registrarProposta(dono, tituloEsperado);
        ids.set(item.id, id);
      }

      // 2) MINHAS (pendentes) e FILA (pendentes).
      await conferirMinhas(page, itens, "Pendente");
      titulos.push(await paginaLimpa(page, marcadores));
      await conferirFila(admin, ids, itens, "pendentes");
      titulos.push(await paginaLimpa(admin, marcadores));

      // 3) DIÁLOGO: o Admin decide cada uma pela interface, com um motivo de decisão hostil (aprova as de ordem par, recusa as ímpares).
      const decididas = new Map<string, "Aprovada" | "Recusada">();
      for (const [k, item] of itens.entries()) {
        const aprova = k % 2 === 0;
        await decidirPeloDialogo(item, ids.get(item.id) as string, aprova ? "Aprovar" : "Recusar");
        decididas.set(item.id, aprova ? "Aprovada" : "Recusada");
      }
      await paginaLimpa(admin, marcadores);
      const doLote = new Set(ids.values());
      await registrarTarefasDe(
        registro.propostas.filter((p) => doLote.has(p.id)),
        [...decididas.values()].filter((d) => d === "Aprovada").length,
      );

      // 4) FILA (decididas) e MINHAS (decididas, com o motivo da decisão hostil).
      await conferirFila(
        admin,
        ids,
        itens.filter((i) => decididas.get(i.id) === "Aprovada"),
        "aprovadas",
      );
      titulos.push(await paginaLimpa(admin, marcadores));
      await conferirFila(
        admin,
        ids,
        itens.filter((i) => decididas.get(i.id) === "Recusada"),
        "recusadas",
      );
      titulos.push(await paginaLimpa(admin, marcadores));
      await conferirMinhas(page, itens, "Aprovada", decididas);
      titulos.push(await paginaLimpa(page, marcadores));

      // 5) Nada executou nem saiu: diálogos, rede, servidor de controle, URL, título e log.
      expect(vigia.dialogos, "nenhum diálogo do navegador (Estudante)").toEqual([]);
      expect(dialogosDoAdmin.length, "nenhum diálogo do navegador (Admin)").toBe(dialogosAntes);
      expect(vigia.erros, "nenhum erro de página no Estudante").toEqual([]);
      expect(foraDoServidor(vigia.urls, origem)).toEqual([]);
      expect(foraDoServidor(urlsDoAdmin.slice(urlsAntes), origem)).toEqual([]);
      expect(vigia.urls.length, "controle positivo: houve tráfego do Estudante").toBeGreaterThan(5);
      expect(controle.contagem(), "o servidor de controle não recebeu nada").toEqual({
        conexoes: 0,
        requisicoes: 0,
      });
      expect(titulos.length, "controle: os títulos foram coletados").toBeGreaterThanOrEqual(5);
      expect(
        urlsDoAdmin.length - urlsAntes,
        "controle positivo: houve tráfego do Admin",
      ).toBeGreaterThan(5);
      for (const m of marcadores) {
        // Em QUALQUER forma (caixa trocada, codificada, normalizada); o controle positivo está em "controle do log" mais abaixo.
        const naUrl = vazaEm([...vigia.urls, ...urlsDoAdmin.slice(urlsAntes)].join("\n"), m);
        expect(naUrl, `${m} fora da URL`).toBe(false);
        expect(vazaEm(titulos.join("\n"), m), `${m} fora do título`).toBe(false);
        expect(procurarNoLogEmQualquerForma(m), `${m} fora do log`).toBe(false);
      }
      titulosDoAdmin = titulosDoAdmin.concat(titulos);

      // Controle positivo do servidor de controle: um acesso de verdade é contado (1 conexão, 1 requisição).
      await fetch(controle.url("/controle-positivo"));
      expect(controle.contagem()).toEqual({ conexoes: 1, requisicoes: 1 });
    } finally {
      await controle.fechar();
    }
  });
}

// ------------------------------------------------------------------------------------------------------------------------------
// Recusados: o que a validação recusa nunca é gravado nem mostrado como marcação
// ------------------------------------------------------------------------------------------------------------------------------

test("os textos recusados pela validação não chegam ao banco e o erro não repete o texto", async ({
  page,
}) => {
  const controle = await iniciarServidorDeControle();
  try {
    const { recusados } = gerarHostis({ urlDeControle: controle.url() });
    await page.setViewportSize({ width: LARGURA, height: 900 });
    const email = emailDeTeste("hostil-recusados");
    await convidarParaTeste(email);
    await entrarPorLink(page, email);
    const dono = await idDoUsuario(email);
    const vigia = vigiar(page);
    let exercidos = 0;
    const semDigitacao: string[] = [];
    for (const item of recusados) {
      if (item.problema === "longo") continue; // o formulário nem deixa digitar acima do teto: provado no 05-15
      await page.goto(PROPOR);
      const enviar = page.getByRole("button", { name: "Enviar proposta", exact: true });
      await esperarHidratado(enviar);
      const campos = propostaDoItem(item);
      for (const nome of ["autor", "titulo", "edicao", "motivo", "endereco"] as const) {
        const valor = campos[nome];
        if (valor !== undefined)
          await page.getByLabel(ROTULO_DO_CAMPO[nome], { exact: true }).fill(valor);
      }
      const campo = page.getByLabel(ROTULO_DO_CAMPO[item.campo], { exact: true });
      if ((await campo.inputValue()) !== item.valor) {
        // O próprio navegador descartou ou mudou o caractere: ele nunca chega ao servidor por aqui (o unitário cobre a validação).
        semDigitacao.push(item.id);
        continue;
      }
      await enviar.click();
      await expect(campo, `${item.id}: o campo é marcado inválido`).toHaveAttribute(
        "aria-invalid",
        "true",
      );
      await expect(page.getByRole("heading", { level: 2, name: "Proposta enviada" })).toHaveCount(
        0,
      );
      // A REGIÃO da mensagem de erro (o que o campo aponta por aria-describedby e o resumo), não o `main` inteiro: o campo guarda o que foi digitado.
      const regiao = await campo.evaluate((el) => {
        const ids = (el.getAttribute("aria-describedby") ?? "").split(/\s+/).filter(Boolean);
        const resumo = document.querySelector('[data-slot="resumo-de-erros"]')?.textContent ?? "";
        return [...ids.map((i) => document.getElementById(i)?.textContent ?? ""), resumo].join(
          "\n",
        );
      });
      // Controle positivo: a região existe e traz a mensagem de erro esperada (senão "não repete" seria vazio de medição).
      expect(regiao, `${item.id}: a região traz a mensagem do erro`).toContain(
        mensagemDeCampo(item.campo, item.problema as Problema),
      );
      expect(
        fragmentosRepetidos(regiao, item.valor, item.marcador),
        `${item.id}: a mensagem de erro não repete o texto recusado`,
      ).toEqual([]);
      exercidos += 1;
    }
    test.info().annotations.push({
      type: "recusados sem digitação possível no navegador",
      description: semDigitacao.join(", "),
    });
    expect(
      exercidos,
      "controle: ao menos um recusado foi mesmo exercitado na tela",
    ).toBeGreaterThan(5);
    expect(
      await contar("select count(*) as n from privado.proposta_de_fonte where estudante_id = $1", [
        dono,
      ]),
      "nada foi gravado",
    ).toBe(0);
    expect(vigia.dialogos).toEqual([]);
    expect(controle.contagem()).toEqual({ conexoes: 0, requisicoes: 0 });
  } finally {
    await controle.fechar();
  }
});

// ------------------------------------------------------------------------------------------------------------------------------
// Controles do instrumento (positivo e negativo)
// ------------------------------------------------------------------------------------------------------------------------------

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
  renderToStaticMarkup(createElement("li", { "data-slot": "proposta-minha" }, filho));

test("controle do detector: acusa o renderizador mutilado e não acusa o escapado", async ({
  page,
}) => {
  const controle = await iniciarServidorDeControle();
  try {
    const { aceitos } = gerarHostis({ urlDeControle: controle.url() });
    await page.goto("about:blank");
    let acusados = 0;
    for (const item of aceitos) {
      const literal = item.literal as string;
      const criterio: Criterio = {
        superficie: "linha",
        marcador: item.marcador,
        literais: [literal],
      };

      // NEGATIVO: o React escapa o texto (filho de texto): zero violação, para TODO item.
      const escapado = linhaDeTeste(createElement("p", null, literal));
      const lim = avaliarInstantaneo(await medirHtmlInerte(page, escapado), criterio);
      expect(lim, `${item.id}: o escapado não é acusado`).toEqual([]);

      // POSITIVO: o MESMO texto por dangerouslySetInnerHTML (o defeito que a guarda estática proíbe) é acusado quando ele
      // criaria elemento, evento, ligação ou mudaria o que a tela diz.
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
  } finally {
    await controle.fechar();
  }
});

test("controle de execução e rede: HTML interpretado EXECUTA, acessa o servidor de controle e abre diálogo, e os vigias veem", async ({
  page,
}) => {
  const controle = await iniciarServidorDeControle();
  try {
    const { aceitos } = gerarHostis({ urlDeControle: controle.url() });
    const imagem = aceitos.find((i) => i.id.endsWith("imagem-com-evento")) as ItemHostil;
    const vigia = vigiar(page);
    // A página nasce na ORIGEM do servidor de controle (mesma origem: nada de bloqueio de rede privada) e o contador volta a zero.
    await page.goto(controle.url("/inicio"));
    controle.reiniciar();
    // O texto hostil como HTML (mutilado): o evento da imagem executa, e a imagem aponta para o servidor de controle.
    await page.setContent(
      `<!doctype html><title>t</title><body>${renderToStaticMarkup(
        // biome-ignore lint/security/noDangerouslySetInnerHtml: é o renderizador MUTILADO de propósito, o controle positivo de execução
        createElement("p", { dangerouslySetInnerHTML: { __html: imagem.literal as string } }),
      )}`,
    );
    await expect
      .poll(() => page.evaluate(() => (window as unknown as { __pwn?: number }).__pwn))
      .toBe(1);
    await expect.poll(() => controle.contagem().requisicoes).toBeGreaterThan(0);
    expect(vigia.urls.some((u) => u.startsWith(controle.url()))).toBe(true);
    expect(foraDoServidor(vigia.urls, new URL(controle.url()).origin)).toEqual([]);
    // E o vigia de diálogo vê um `alert` de verdade.
    await page.setContent("<!doctype html><body><script>alert(1)</script>");
    await expect.poll(() => vigia.dialogos.length).toBe(1);
  } finally {
    await controle.fechar();
  }
});

test("controle do log: um marcador em URL aparece no log do servidor", async ({ page }) => {
  const email = emailDeTeste("hostil-log");
  await convidarParaTeste(email);
  await entrarPorLink(page, email);
  const m = `HOSTIL-controle-${randomBytes(6).toString("hex")}`;
  await page.goto(`${PROPOR}?controle=${m}`);
  await expect.poll(() => procurarNoLog(m)).toBe(true);
  // O detector que vale nos outros testes enxerga o mesmo marcador com a caixa trocada, normalizado e codificado, e não acusa o ausente.
  expect(procurarNoLogEmQualquerForma(m.toLowerCase())).toBe(true);
  expect(procurarNoLogEmQualquerForma(m.toUpperCase())).toBe(true);
  expect(procurarNoLogEmQualquerForma(`${m}zzzz`)).toBe(false);
  expect(vazaEm(`GET /x?q=${encodeURIComponent(m).toLowerCase()}`, m)).toBe(true);
  expect(vazaEm(`GET /x?q=${m.replaceAll("-", " ")}`, m)).toBe(true);
});

test("controle da limpeza: só apaga o que está no registro; a linha do mesmo dono fora dele sobrevive; ID trocado por outro aborta", async () => {
  const email = emailDeTeste("hostil-limpeza");
  await convidarParaTeste(email);
  const dono = await idDoUsuario(email);
  const inserir = async (rotulo: string): Promise<PropostaRegistrada> => {
    const titulo = `HOSTIL-LIMPEZA ${rotulo} ${randomBytes(4).toString("hex")}`;
    await escrever(
      `insert into privado.proposta_de_fonte (estudante_id, autor, titulo, edicao, motivo)
       values ($1, 'Autor de teste', $2, 'Edicao de teste', 'Motivo de teste.')`,
      [dono, titulo],
    );
    const linhas = await linhasDoBanco<LinhaP>(
      "select id::text as id, titulo, estudante_id::text as dono from privado.proposta_de_fonte where estudante_id = $1::uuid and titulo = $2",
      [dono, titulo],
    );
    expect(linhas.length, "a inserção do controle gerou 1 linha").toBe(1);
    return { id: (linhas[0] as LinhaP).id, titulo, dono };
  };
  const registrada = await inserir("registrada");
  const orfa = await inserir("orfa");
  const existe = async (r: PropostaRegistrada) => (await lerPropostas([r.id])).length;
  expect(await existe(registrada)).toBe(1);
  expect(await existe(orfa)).toBe(1);
  await limpar({ propostas: [registrada], tarefas: [] });
  expect(await existe(registrada), "a registrada saiu").toBe(0);
  expect(await existe(orfa), "a do mesmo dono, fora do registro, sobreviveu").toBe(1);
  // ID malformado aborta sem escrever.
  await expect(
    limpar({ propostas: [orfa, { ...orfa, id: "nao-e-uuid" }], tarefas: [] }),
  ).rejects.toThrow();
  expect(await existe(orfa), "o aborto não escreveu").toBe(1);
  // SUBSTITUIÇÃO com a MESMA quantidade: o ID da órfã registrado com o título (ou o dono) de outra linha não pode apagar nada.
  await expect(
    limpar({ propostas: [{ ...orfa, titulo: registrada.titulo }], tarefas: [] }),
    "título trocado",
  ).rejects.toThrow(/título ou dono/);
  await expect(
    limpar({ propostas: [{ ...orfa, dono: "00000000-0000-4000-8000-000000000000" }], tarefas: [] }),
    "dono trocado",
  ).rejects.toThrow(/título ou dono/);
  expect(await existe(orfa), "a substituição abortou sem escrever").toBe(1);
  await limpar({ propostas: [orfa], tarefas: [] });
  expect(await existe(orfa)).toBe(0);
  // Registro: título diferente do esperado (ou 0 linha) aborta e não registra nada.
  const antes = registro.propostas.length;
  await expect(registrarProposta(dono, "HOSTIL-LIMPEZA inexistente")).rejects.toThrow(
    /Registro abortado/,
  );
  expect(registro.propostas.length).toBe(antes);
});

test("controle na tela real: a mesma linha de Minhas, limpa, passa; mutilada no navegador (innerHTML = texto), é acusada", async ({
  page,
}) => {
  const controle = await iniciarServidorDeControle();
  try {
    const { aceitos } = gerarHostis({ urlDeControle: controle.url() });
    const item = aceitos.find((i) => i.id.endsWith("-script")) as ItemHostil;
    const email = emailDeTeste("hostil-mutilada");
    await convidarParaTeste(email);
    await entrarPorLink(page, email);
    const dono = await idDoUsuario(email);
    await escrever(
      `insert into privado.proposta_de_fonte (estudante_id, autor, titulo, edicao, motivo)
       values ($1, 'Autor de teste', $2, 'Edicao de teste', 'Motivo de teste.')`,
      [dono, item.literal as string],
    );
    await registrarProposta(dono, item.literal as string);
    await page.goto(MINHAS);
    const linha = minha(page, item);
    await expect(linha).toHaveCount(1);
    const criterio: Criterio = {
      superficie: "linha",
      marcador: item.marcador,
      literais: [item.literal as string],
    };
    expect(await violacoes(linha, criterio), "a tela real, intacta, passa").toEqual([]);
    // Mutila a tela real: o título passa a ser interpretado como marcação (o que `dangerouslySetInnerHTML` faria).
    await linha.locator("h2").evaluate((h) => {
      h.innerHTML = h.textContent ?? "";
    });
    const acusadas = await violacoes(linha, criterio);
    expect(acusadas, "a tela real mutilada é acusada").toContain("perigosa:script");
    expect(acusadas.some((c) => c.startsWith("html-sem-literal-escapado"))).toBe(true);
  } finally {
    await controle.fechar();
  }
});
