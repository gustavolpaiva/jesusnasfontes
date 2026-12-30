import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import path from "node:path";
import { expect, type Page, test as testeBase } from "@playwright/test";
import pg from "pg";
import {
  type ContaSemeada,
  comCadastroAberto,
  limparCadastroAberto,
  semearContaEmAnalise,
  semearFilaDeCadastros,
} from "../../support/cadastro-aberto-e2e";
import { semearCitacoesDaVarredura, semearPropostasDaVarredura } from "../../support/citacao-e2e";
import { esperarEstudoAssentado, usarVozImediata } from "../../support/estudo-assentado";
import { falharFala, instalarFalaFalsa, VOZ_PT_BR } from "../../support/fala-falsa";
import {
  type SlugsDeFicha,
  semearFichas,
  semearFichasParaConferir,
  type slugsParaConferir,
} from "../../support/ficha-e2e";
import { cargarFonteDoArquivo } from "../../support/fonte-painel-e2e";
import { esperarHidratado } from "../../support/hidratacao";
import { entrarComoAdmin } from "../../support/login-admin-e2e";
import {
  convidarParaTeste,
  emailDeTeste,
  entrarPorLink,
  escrever,
  idDoUsuario,
  isolarIp,
  lerTexto,
  semearAdminParaTeste,
} from "../../support/login-e2e";
import {
  conferirBancoDescartavel,
  limparPropostasSemeadas,
  type OpcoesDaSemente,
  type Semeadas,
  semearPropostas,
} from "../../support/propostas-de-fonte-e2e";
import {
  limparRetornosPorPrefixo,
  type RetornosSemeados,
  semearRetornos,
} from "../../support/retornos-e2e";
import { semearRevisadaIaDaVarredura } from "../../support/revisada-ia-e2e";
import { conferirParaTeste } from "../../support/verificar-ficha-teste";

// Lista única das telas e estados da fase (plano 01-19, Tarefa 2), usada pelos quatro testes de
// varredura: axe, reflow, teclado e escala de cinza. Roda sobre o conteúdo REAL (`content/`) e o banco da
// execução. Cada tela diz QUEM entra (e como) e COMO chegar ao estado; os testes só medem.

export type Quem =
  | "anonimo"
  | "estudante"
  | "estudante-sem-aceite"
  | "estudante-em-analise"
  | "admin"
  | "admin-sem-segundo-fator";

export type Tela = {
  id: string;
  quem: Quem;
  abrir: (page: Page) => Promise<void>;
  /** Tela cuja leitura em escala de cinza é conferida (mensagem de status, grade, convites). */
  cinza?: boolean;
};

// A ficha de teste da varredura: semeada UMA vez por processo, no banco descartável da execução (o e2e inteiro roda
// num banco que é removido no fim, então não há o que limpar). Obra inventada, verificada pelas funções reais.
let fichasDaVarredura: Promise<SlugsDeFicha> | undefined;
function fichasSemeadasDaVarredura(): Promise<SlugsDeFicha> {
  fichasDaVarredura ??= semearFichas(`varredura-${process.pid}`).then((s) => s.slugs);
  return fichasDaVarredura;
}
function fichaVerificadaDaVarredura(): Promise<string> {
  return fichasSemeadasDaVarredura().then((s) => s.completa);
}

// As propostas de Grau da lista do Admin (plano 02-21), UMA vez por banco: pendente (com as três Citações), aprovada,
// aguardando ficha (a ficha em rascunho) e texto mudado. A aprovação nasce pela função real do banco.
let propostasDaVarredura: Promise<void> | undefined;
function propostasDeGrauDaVarredura(): Promise<void> {
  propostasDaVarredura ??= fichasSemeadasDaVarredura().then((f) => semearPropostasDaVarredura(f));
  return propostasDaVarredura;
}

// As Propostas de fonte (plano 05-31). Toda semente passa por `semearPropostas`, que só escreve no banco descartável DESTA
// execução (`conferirBancoDescartavel`, nunca Neon). Cada semeadura é REGISTRADA aqui; `limparPropostasDaVarredura` apaga só o
// registrado, por ID, com leitura prévia do prefixo (aborta sem escrever se divergir). Os Estudantes são criados pelas funções
// de suporte (convite / `semearAdminParaTeste`, e-mail @convite.example), nunca por insert direto em `auth."user"`.
const propostasRegistradas: { prefixo: string; semeadas: Semeadas }[] = [];
// Tudo o que ESTE processo já registrou, mesmo depois de limpo: é o que a medição de remanescentes confere.
const jaRegistradas: { prefixo: string; semeadas: Semeadas }[] = [];

async function semearERegistrar(opcoes: OpcoesDaSemente): Promise<Semeadas> {
  const semeadas = await semearPropostas(opcoes);
  const registro = { prefixo: opcoes.prefixo, semeadas };
  propostasRegistradas.push(registro);
  jaRegistradas.push(registro);
  return semeadas;
}

/** Apaga o que as telas `propostas-` semearam neste processo (só IDs registrados). Devolve quantas semeaduras limpou. */
export async function limparPropostasDaVarredura(): Promise<number> {
  const lote = propostasRegistradas.splice(0);
  for (const { prefixo, semeadas } of lote) await limparPropostasSemeadas(prefixo, semeadas);
  return lote.length;
}

/**
 * MEDE (só leitura, banco descartável) quantas linhas das semeaduras deste processo continuam no banco: por ID registrado e por
 * prefixo (pega o que escapou do registro). Erro de conexão ou de consulta propaga: medir mal nunca vira zero.
 */
export async function contarRemanescentesDaVarredura(): Promise<{
  propostas: number;
  tarefas: number;
}> {
  const url = process.env.DATABASE_URL_OWNER;
  conferirBancoDescartavel(url);
  const ids = jaRegistradas.flatMap(({ semeadas: s }) =>
    [...s.pendentes, ...s.aprovadas, ...s.recusadas].map((x) => x.id),
  );
  const tarefaIds = jaRegistradas.flatMap(({ semeadas: s }) =>
    s.aprovadas.flatMap((x) => (x.tarefaId ? [x.tarefaId] : [])),
  );
  const prefixos = jaRegistradas.map((r) => r.prefixo);
  if (prefixos.length === 0) return { propostas: 0, tarefas: 0 };
  const cliente = new pg.Client({ connectionString: url });
  await cliente.connect();
  try {
    const n = async (sql: string, args: unknown[]) =>
      Number((await cliente.query<{ n: string }>(sql, args)).rows[0]?.n);
    return {
      propostas: await n(
        "select count(*) as n from privado.proposta_de_fonte where id = any($1::uuid[]) or exists (select 1 from unnest($2::text[]) p where starts_with(titulo, p))",
        [ids, prefixos],
      ),
      tarefas: await n(
        "select count(*) as n from admin.tarefa_de_ficha where id = any($1::uuid[]) or exists (select 1 from unnest($2::text[]) p where starts_with(titulo, p))",
        [tarefaIds, prefixos],
      ),
    };
  } finally {
    await cliente.end().catch(() => {});
  }
}

/**
 * O `test` de TODO consumidor de `TELAS` (nunca o de `@playwright/test`): uma fixture `auto` com escopo de worker. Quem semeia é o
 * worker (`prepararTela` roda nele), então é o worker que limpa, ao terminar, e prova remanescentes = 0 pelo banco. Funciona com
 * qualquer número de workers e processos, sem registro compartilhado.
 */
export const test = testeBase.extend<object, { limpezaDaVarredura: undefined }>({
  limpezaDaVarredura: [
    // biome-ignore lint/correctness/noEmptyPattern: o Playwright exige o padrão de desestruturação no primeiro argumento
    async ({}, use) => {
      await use(undefined);
      await limparPropostasDaVarredura();
      const resto = await contarRemanescentesDaVarredura();
      expect(resto, "Propostas e tarefas da varredura que sobraram no banco").toEqual({
        propostas: 0,
        tarefas: 0,
      });
      await limparRetornosDaVarredura();
      await limparCadastroAbertoDaVarredura();
    },
    { scope: "worker", auto: true },
  ],
});

// Fila do Admin: um Estudante sintético e as três situações, UMA vez por processo. O prefixo é o que as telas procuram,
// de modo que a asserção vale só para as linhas desta execução.
let propostasDeFonteDaVarredura: Promise<{ prefixo: string }> | undefined;
function propostasDeFonteDaFase(): Promise<{ prefixo: string }> {
  propostasDeFonteDaVarredura ??= (async () => {
    const email = emailDeTeste("fila-propostas");
    await semearAdminParaTeste(email);
    const prefixo = `Fila ${randomBytes(4).toString("hex")}`;
    await semearERegistrar({
      estudanteId: await idDoUsuario(email),
      prefixo,
      pendentes: 1,
      aprovadas: 1,
      recusadas: 1,
    });
    return { prefixo };
  })();
  return propostasDeFonteDaVarredura;
}

// Retornos da fase (plano 06-42): um Estudante sintético e as três situações, UMA vez por processo. O prefixo é o que as
// telas procuram, de modo que a asserção vale só para as linhas desta execução.
const retornosRegistrados: { prefixo: string; semeados: RetornosSemeados }[] = [];

async function semearERegistrarRetornos(
  prefixo: string,
  estudanteId: string,
  quantos: { pendentes: number; acatados: number; recusados: number },
): Promise<RetornosSemeados> {
  const semeados = await semearRetornos(prefixo, estudanteId, quantos);
  retornosRegistrados.push({ prefixo, semeados });
  return semeados;
}

/** Apaga o que as telas `retornos-` semearam neste processo (só IDs registrados). Devolve quantas semeaduras limpou. */
export async function limparRetornosDaVarredura(): Promise<number> {
  // A semente memoizada morre junto com as linhas: outra spec do MESMO processo (fase/algarismos depois de cadastro-aberto) não pode
  // reaproveitar um prefixo já apagado (rodada 06-48: "FilaRet ... retorno pendente 1" não achada).
  retornosDaVarredura = undefined;
  const lote = retornosRegistrados.splice(0);
  for (const { prefixo, semeados } of lote) await limparRetornosPorPrefixo(prefixo, semeados);
  return lote.length;
}

let retornosDaVarredura: Promise<{ prefixo: string }> | undefined;
function retornosDaFase(): Promise<{ prefixo: string }> {
  retornosDaVarredura ??= (async () => {
    const email = emailDeTeste("fila-retornos");
    await convidarParaTeste(email);
    const prefixo = `FilaRet ${randomBytes(4).toString("hex")}`;
    await semearERegistrarRetornos(prefixo, await idDoUsuario(email), {
      pendentes: 1,
      acatados: 1,
      recusados: 1,
    });
    return { prefixo };
  })();
  return retornosDaVarredura;
}

// Cadastros da fase (plano 06-42): prefixo da execução (e-mails @exemplo.invalid), UMA vez por processo. A chave
// do cadastro aberto nunca é ligada aqui; só `comCadastroAberto` a liga, e só em volta da navegação de `cadastro-publico`.
const PREFIXO_CADASTRO = `v0642p${process.pid}`;
let nEmAnalise = 0;

let cadastrosDaVarredura: Promise<{ conta: ContaSemeada }> | undefined;
function cadastrosDaFase(): Promise<{ conta: ContaSemeada }> {
  cadastrosDaVarredura ??= (async () => {
    const contas = await semearFilaDeCadastros(PREFIXO_CADASTRO, 1);
    const conta = contas[0];
    expect(conta, "cadastro da fila da varredura").toBeDefined();
    return { conta: conta as ContaSemeada };
  })();
  return cadastrosDaVarredura;
}

/** Apaga convites e contas de Estudante cujo e-mail leva o prefixo desta execução. */
export async function limparCadastroAbertoDaVarredura(): Promise<{
  convites: number;
  usuarios: number;
  verificacoes: number;
}> {
  cadastrosDaVarredura = undefined;
  return limparCadastroAberto(PREFIXO_CADASTRO);
}

// A fila é paginada e leva as Propostas de outras telas desta execução: avança por "Mostrar mais" até achar a linha PRÓPRIA
// (pelo título com o prefixo semeado); sem achar em 30 páginas, reprova.
async function acharNaFila(page: Page, titulo: string): Promise<void> {
  const linha = page.getByRole("heading", { level: 2, name: titulo });
  for (let i = 0; i < 30; i++) {
    if ((await linha.count()) > 0) break;
    const mais = page.locator('[data-slot="mais-propostas"]');
    if ((await mais.count()) === 0) break;
    const alvo = await mais.first().getAttribute("href");
    expect(alvo, "link de mais propostas").toBeTruthy();
    await page.goto(alvo as string);
  }
  await expect(linha).toBeVisible();
}

async function acharRetornoNaFila(page: Page, trecho: string): Promise<void> {
  const linha = page.locator('[data-slot="retorno-da-fila"]').filter({ hasText: trecho });
  for (let i = 0; i < 30; i++) {
    if ((await linha.count()) > 0) break;
    const mais = page.locator('[data-slot="mais-retornos"]');
    if ((await mais.count()) === 0) break;
    const alvo = await mais.first().getAttribute("href");
    expect(alvo, "link de mais retornos").toBeTruthy();
    await page.goto(alvo as string);
  }
  await expect(linha).toBeVisible();
}

async function idDaContaQueEntrou(page: Page): Promise<string> {
  await page.goto("/conta");
  await h1(page, "Conta");
  const email = ((await page.getByTestId("conta-email").textContent()) ?? "").trim();
  expect(email.length, "e-mail da conta que entrou").toBeGreaterThan(0);
  return idDoUsuario(email);
}

async function enviarPropostaVazia(page: Page): Promise<void> {
  const botao = page.getByRole("button", { name: "Enviar proposta", exact: true });
  await esperarHidratado(botao);
  await botao.click();
}

async function enviarRetornoVazio(page: Page): Promise<void> {
  const botao = page.getByRole("button", { name: "Enviar retorno", exact: true });
  await esperarHidratado(botao);
  await botao.click();
}

// As fichas do painel de fichas do Admin (plano 02-18), UMA vez por processo, nos cinco estados: a verificada e a alterada
// vêm de `semearFichas`; as outras entram como rascunho e são conferidas pelas funções reais do banco (nunca por evidência
// inserida direto): "conferir" fica em conferência (2 de 4), "umapagina" fica pronta, "confirmar" segue rascunho.
let fichasDoPainel: Promise<ReturnType<typeof slugsParaConferir>> | undefined;
function fichasDoPainelDaVarredura() {
  fichasDoPainel ??= (async () => {
    const sufixo = `varredura-${process.pid}`;
    await fichaVerificadaDaVarredura();
    const slugs = await semearFichasParaConferir(sufixo);
    await conferirParaTeste(process.env, slugs.conferir, 2);
    await conferirParaTeste(process.env, slugs.umapagina);
    return slugs;
  })();
  return fichasDoPainel;
}

// A carta de neutralidade só tem tela quando o dono a publica (D-08): sem o arquivo a rota é 404 e a tela não entra na
// varredura. `CARTA_DIR_PARA_TESTE` aponta para a fixture na conferência com carta (ignorada em produção).
const HA_CARTA = Boolean(
  process.env.CARTA_DIR_PARA_TESTE ||
    existsSync(path.join(process.cwd(), "content", "acervo", "carta-de-neutralidade.md")),
);

// A Fonte do arquivo com conflito da varredura (plano 02-17): carregada, editada no painel (limites) e carregada de novo,
// UMA vez por processo, no banco descartável da execução. Não publicada: nenhuma tela do Estudante a enxerga.
let conflitoDaVarredura: Promise<string> | undefined;
function fonteEmConflitoDaVarredura(): Promise<string> {
  conflitoDaVarredura ??= (async () => {
    const slug = `varredura-conflito-${process.pid}`;
    await cargarFonteDoArquivo(slug);
    await escrever("update acervo.fonte set limites_pt = $2 where slug = $1", [
      slug,
      "Limites editados no painel.",
    ]);
    await cargarFonteDoArquivo(slug);
    return slug;
  })();
  return conflitoDaVarredura;
}

// O Estudo com Citações aprovadas (plano 02-19), UMA vez por banco: Passagem, parágrafo de Fonte, ficha e as três juntas.
// A aprovação nasce pela função real do banco; a ficha é a verificada da varredura. Trava entre processos no ajudante.
let citacaoDaVarredura: Promise<string> | undefined;
function estudoComCitacaoDaVarredura(): Promise<string> {
  citacaoDaVarredura ??= fichaVerificadaDaVarredura().then((ficha) =>
    semearCitacoesDaVarredura(ficha),
  );
  return citacaoDaVarredura;
}

/** Abre todos os painéis de Citação do Estudo (um clique em cada botão, depois de hidratado). */
export async function abrirPaineisDeCitacao(page: Page): Promise<number> {
  const botoes = page.locator('[data-slot="citacao-botao"]');
  const n = await botoes.count();
  for (let i = 0; i < n; i++) {
    const botao = botoes.nth(i);
    await esperarHidratado(botao);
    await botao.click();
    await expect(botao).toHaveAttribute("aria-expanded", "true");
  }
  await expect(page.locator('[data-slot="citacao-painel"]')).toHaveCount(n);
  return n;
}

const ESTUDO_COM_PASSAGEM = "batismo-e-tentacao";
const ESTUDO_COM_DIVERGENCIA = "nicodemos-nascer-de-novo";

export async function entrarComo(page: Page, quem: Quem): Promise<void> {
  if (quem === "anonimo") return;
  // Voz pt-BR já disponível: a busca de voz do controle "Ouvir" termina na hora e a linha "Procurando
  // voz…" não empurra a página no meio do teste (ver `estudo-assentado.ts`). As telas de `ouvir`
  // reinstalam o próprio motor depois, e o último instalado vale.
  await usarVozImediata(page);
  if (quem === "estudante") {
    const email = emailDeTeste("fase");
    await convidarParaTeste(email);
    await entrarPorLink(page, email);
  } else if (quem === "estudante-sem-aceite") {
    const email = emailDeTeste("fase-sa");
    await convidarParaTeste(email, { semConsentimento: true });
    await entrarPorLink(page, email, "Antes de começar");
  } else if (quem === "estudante-em-analise") {
    nEmAnalise += 1;
    const email = `${PREFIXO_CADASTRO}-em${nEmAnalise}@exemplo.invalid`;
    await semearContaEmAnalise(email, "aguardando_admin");
    await entrarPorLink(page, email, "Sua conta está em análise");
  } else if (quem === "admin") {
    await entrarComoAdmin(page, "fase-adm");
  } else {
    const email = emailDeTeste("fase-asf");
    await semearAdminParaTeste(email);
    await entrarPorLink(page, email, "Ative o segundo fator");
  }
}

// Entra como `tela.quem` e deixa a tela no estado pedido.
export async function prepararTela(page: Page, tela: Tela): Promise<void> {
  await entrarComo(page, tela.quem);
  await tela.abrir(page);
  // Numa transição pelo cliente o título da página chega depois do conteúdo (18/12/2026: o axe pegou "Este link não vale mais" já
  // desenhado e o <title> ainda vazio, `document-title`). Espera o título; uma tela sem título nunca o terá e reprova aqui mesmo.
  await expect.poll(() => page.title(), { timeout: 15_000 }).not.toBe("");
  // As animações de entrada (folhas, diálogos) terminam antes de medir: contraste lido no meio de um
  // desvanecer é medida falsa, não da tela.
  await page.evaluate(() =>
    Promise.all(
      document
        .getAnimations()
        .filter((a) => a.effect?.getComputedTiming().iterations !== Number.POSITIVE_INFINITY)
        .map((a) => a.finished.catch(() => undefined)),
    ),
  );
}

async function h1(page: Page, nome: string | RegExp): Promise<void> {
  await expect(page.getByRole("heading", { level: 1, name: nome })).toBeVisible({
    timeout: 30_000,
  });
}

// Um Estudo sem nenhuma Passagem bíblica no conteúdo real (ensino sem texto).
async function slugSemPassagem(): Promise<string> {
  return lerTexto(
    `select e.slug as t from conteudo.estudo e
     where not exists (select 1 from conteudo.estudo_passagem p where p.estudo_id = e.id)
     order by e.slug limit 1`,
  );
}

// Um Estudo da Leitura contínua (capítulo de livro), cuja casa aparece na grade de capítulos das Trilhas.
export async function slugDeCapitulo(): Promise<string> {
  return lerTexto(
    "select slug as t from conteudo.estudo where capitulo is not null order by trilha_id, ordem limit 1",
  );
}

async function irParaEstudo(page: Page, slug: string): Promise<void> {
  await page.goto(`/estudos/${slug}`);
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible({ timeout: 30_000 });
  await esperarEstudoAssentado(page);
}

async function ouvirNo(page: Page, vozes: Parameters<typeof instalarFalaFalsa>[1]): Promise<void> {
  await instalarFalaFalsa(page, vozes);
  await irParaEstudo(page, ESTUDO_COM_PASSAGEM);
  await esperarHidratado(page.locator('[data-ouvir="estudo"] button').first());
}

const principalOuvir = (page: Page) => page.locator('[data-ouvir="estudo"] button').first();
const faixa = (page: Page) => page.locator('[data-slot="sessao-bar"]');

async function fazerCheckIn(page: Page): Promise<void> {
  const botao = page.getByRole("button", { name: /Fazer check-in/ }).first();
  await esperarHidratado(botao);
  await botao.click();
  await expect(faixa(page)).toContainText(/Sessão aberta desde/, { timeout: 20_000 });
}

export const TELAS: Tela[] = [
  {
    id: "tema-publico",
    quem: "anonimo",
    abrir: async (page) => {
      await page.goto("/temas/sermao-do-monte");
      await h1(page, "Sermão do Monte");
      const nota = page.locator('[data-slot="nota-gatilho"]').first();
      await esperarHidratado(nota);
      await nota.click();
      await expect(nota).toHaveAttribute("aria-expanded", "true");
    },
  },
  {
    id: "estudo-com-notas",
    quem: "estudante",
    abrir: async (page) => {
      await page.goto("/estudos/as-bem-aventurancas");
      await h1(page, "As bem-aventuranças");
      const bloco = page.locator('[data-slot="notas-da-passagem"]');
      const gatilho = bloco.getByRole("button", { name: /^Notas sobre o texto/ });
      await esperarHidratado(gatilho);
      await gatilho.click();
      await expect(gatilho).toHaveAttribute("aria-expanded", "true");
      const nota = bloco.locator('[data-slot="nota-gatilho"]').first();
      await nota.click();
      await expect(nota).toHaveAttribute("aria-expanded", "true");
    },
  },
  // Entrar
  {
    id: "entrar-1-email",
    quem: "anonimo",
    abrir: async (page) => {
      await page.goto("/entrar");
      await h1(page, "Entrar");
    },
  },
  {
    id: "entrar-2-verifique",
    quem: "anonimo",
    abrir: async (page) => {
      await isolarIp(page);
      await page.goto("/entrar");
      const campo = page.getByLabel("E-mail");
      await esperarHidratado(campo);
      await campo.fill(emailDeTeste("nao-convidado"));
      await page.getByRole("button", { name: "Enviar acesso" }).click();
      await h1(page, "Verifique seu e-mail");
    },
  },
  {
    id: "entrar-3-confirmar",
    quem: "anonimo",
    abrir: async (page) => {
      await page.goto("/entrar/confirmar?token=inexistente");
      await h1(page, "Confirmar entrada");
    },
  },
  {
    id: "entrar-link-invalido",
    quem: "anonimo",
    abrir: async (page) => {
      await page.goto("/entrar/confirmar?token=inexistente");
      await h1(page, "Confirmar entrada");
      const entrar = page.getByRole("button", { name: "Entrar", exact: true });
      await esperarHidratado(entrar);
      await entrar.click();
      await h1(page, "Este link não vale mais");
    },
  },
  {
    id: "entrar-erro-de-email",
    quem: "anonimo",
    cinza: true,
    abrir: async (page) => {
      await isolarIp(page);
      await page.goto("/entrar");
      const campo = page.getByLabel("E-mail");
      await esperarHidratado(campo);
      await campo.fill("sem-arroba");
      await page.getByRole("button", { name: "Enviar acesso" }).click();
      await expect(page.getByRole("alert").filter({ hasText: "Erro." })).toBeVisible();
    },
  },
  // Consentimento
  {
    id: "consentimento",
    quem: "estudante-sem-aceite",
    abrir: async (page) => {
      await h1(page, "Antes de começar");
    },
  },
  // Trilhas
  {
    id: "trilhas-sem-sessao",
    quem: "estudante",
    abrir: async (page) => {
      await page.goto("/trilhas");
      await h1(page, "Trilhas");
      await expect(faixa(page)).toContainText("Nenhuma Sessão aberta.");
    },
  },
  {
    id: "trilhas-com-sessao",
    quem: "estudante",
    abrir: async (page) => {
      await page.goto("/trilhas");
      await h1(page, "Trilhas");
      await fazerCheckIn(page);
    },
  },
  // Sessão (folha aberta)
  {
    id: "sessao-folha-aberta",
    quem: "estudante",
    abrir: async (page) => {
      await irParaEstudo(page, ESTUDO_COM_PASSAGEM);
      await fazerCheckIn(page);
      const botao = page.getByRole("button", { name: "Fazer check-out" });
      await esperarHidratado(botao);
      await botao.click();
      await expect(page.getByRole("dialog", { name: "Encerrar a Sessão" })).toBeVisible();
    },
  },
  // Estudo
  {
    id: "estudo-com-citacao",
    quem: "estudante",
    abrir: async (page) => {
      await irParaEstudo(page, await estudoComCitacaoDaVarredura());
      await expect(page.locator('[data-slot="citacao-botao"]').first()).toBeVisible();
    },
  },
  {
    id: "estudo-com-citacao-aberta",
    quem: "estudante",
    cinza: true,
    abrir: async (page) => {
      await irParaEstudo(page, await estudoComCitacaoDaVarredura());
      expect(await abrirPaineisDeCitacao(page)).toBeGreaterThanOrEqual(4);
    },
  },
  {
    id: "estudo-com-passagem",
    quem: "estudante",
    abrir: (page) => irParaEstudo(page, ESTUDO_COM_PASSAGEM),
  },
  {
    id: "estudo-sem-passagem",
    quem: "estudante",
    abrir: async (page) => irParaEstudo(page, await slugSemPassagem()),
  },
  {
    id: "estudo-com-divergencia",
    quem: "estudante",
    abrir: async (page) => {
      await irParaEstudo(page, ESTUDO_COM_DIVERGENCIA);
      await expect(page.getByRole("region", { name: "Divergência entre tradições" })).toBeVisible();
    },
  },
  {
    id: "estudo-concluido",
    quem: "estudante",
    cinza: true,
    abrir: async (page) => {
      await irParaEstudo(page, ESTUDO_COM_PASSAGEM);
      const botao = page.getByRole("button", { name: "Marcar como concluído" });
      await esperarHidratado(botao);
      await botao.click();
      // A transição só termina quando o cliente aplica a árvore revalidada que volta com a ação
      // (revalidatePath). Em 18/12, na rodada completa do MacBook (1,8 h, servidor de dev sob carga),
      // o POST voltou 200 em menos de 0,7 s e o botão seguiu em "Marcando…" por mais de 20 s;
      // isolado, 15 de 15 passaram em 2 s. O prazo cobre a carga, não um defeito.
      await expect(page.getByRole("status").filter({ hasText: "Estudo concluído." })).toBeVisible({
        timeout: 45_000,
      });
    },
  },
  {
    id: "trilhas-leitura-continua-com-grade",
    quem: "estudante",
    cinza: true,
    abrir: async (page) => {
      await page.goto("/trilhas");
      await h1(page, "Trilhas");
      const gatilho = page.getByRole("button", { name: /Leitura contínua/ });
      await esperarHidratado(gatilho);
      if ((await gatilho.getAttribute("aria-expanded")) !== "true") await gatilho.click();
      await expect(page.locator("a[data-estado]").first()).toBeVisible();
    },
  },
  // Ouvir (com o falso do motor de fala)
  {
    id: "ouvir-ocioso",
    quem: "estudante",
    abrir: (page) => ouvirNo(page, { vozes: [VOZ_PT_BR] }),
  },
  {
    id: "ouvir-lendo",
    quem: "estudante",
    abrir: async (page) => {
      await ouvirNo(page, { vozes: [VOZ_PT_BR] });
      await principalOuvir(page).click();
      await expect(principalOuvir(page)).toHaveText("Pausar");
    },
  },
  {
    id: "ouvir-pausado",
    quem: "estudante",
    abrir: async (page) => {
      await ouvirNo(page, { vozes: [VOZ_PT_BR] });
      await principalOuvir(page).click();
      await expect(principalOuvir(page)).toHaveText("Pausar");
      await principalOuvir(page).click();
      await expect(principalOuvir(page)).toHaveText("Continuar");
    },
  },
  {
    id: "ouvir-sem-voz",
    quem: "estudante",
    abrir: async (page) => {
      await ouvirNo(page, { vozes: [] });
      await expect(page.locator('[data-ouvir="estudo"]')).toContainText(
        "Seu aparelho não tem voz em português",
        { timeout: 8000 },
      );
    },
  },
  {
    id: "ouvir-falha",
    quem: "estudante",
    abrir: async (page) => {
      await ouvirNo(page, { vozes: [VOZ_PT_BR] });
      await principalOuvir(page).click();
      await expect(principalOuvir(page)).toHaveText("Pausar");
      await falharFala(page);
      await expect(
        page
          .locator('[data-ouvir="estudo"]')
          .getByRole("status")
          .filter({ hasText: "A leitura em voz parou." }),
      ).toBeVisible();
    },
  },
  // Anotação
  {
    id: "anotacao-vazia",
    quem: "estudante",
    abrir: async (page) => {
      await irParaEstudo(page, ESTUDO_COM_PASSAGEM);
      await esperarHidratado(page.getByRole("textbox", { name: "Minha anotação" }));
    },
  },
  {
    id: "anotacao-salva",
    quem: "estudante",
    abrir: async (page) => {
      await irParaEstudo(page, ESTUDO_COM_PASSAGEM);
      const campo = page.getByRole("textbox", { name: "Minha anotação" });
      await esperarHidratado(campo);
      await campo.fill("Anotação da varredura.");
      await expect(page.locator('[data-slot="save-status"]')).toHaveText("Salvo", {
        timeout: 20_000,
      });
    },
  },
  {
    id: "anotacao-sem-conexao",
    quem: "estudante",
    abrir: async (page) => {
      await irParaEstudo(page, ESTUDO_COM_PASSAGEM);
      const campo = page.getByRole("textbox", { name: "Minha anotação" });
      await esperarHidratado(campo);
      await page.context().setOffline(true);
      await campo.fill("Escrita sem conexão.");
      await expect(page.locator('[data-slot="save-status"]')).toHaveText(
        "Sem conexão: rascunho guardado neste aparelho.",
      );
    },
  },
  // Acervo (plano 02-03)
  {
    id: "acervo-lista",
    quem: "estudante",
    cinza: true,
    abrir: async (page) => {
      await page.goto("/acervo");
      await h1(page, "Acervo");
      await expect(page.locator('[data-slot="linha-fonte"]').first()).toBeVisible();
    },
  },
  {
    id: "acervo-lista-filtrada",
    quem: "estudante",
    cinza: true,
    abrir: async (page) => {
      await page.goto("/acervo?nivel=primaria");
      await h1(page, "Acervo");
      await expect(
        page.getByRole("link", { name: /^Fonte primária/ }).filter({ visible: true }),
      ).toHaveAttribute("aria-current", "true");
    },
  },
  {
    id: "acervo-lista-aviso-de-nivel",
    quem: "estudante",
    cinza: true,
    abrir: async (page) => {
      await page.goto("/acervo?nivel=inexistente");
      await h1(page, "Acervo");
      await expect(
        page.getByRole("status").filter({ hasText: "Não há Fontes neste Nível ainda." }),
      ).toBeVisible();
    },
  },
  // Acervo: busca (plano 02-07)
  {
    id: "acervo-busca",
    quem: "estudante",
    cinza: true,
    abrir: async (page) => {
      await page.goto("/acervo/busca");
      await h1(page, "Buscar no Acervo");
      await expect(page.getByRole("radiogroup", { name: "Nível de fonte" })).toBeVisible();
      // A tela leva o foco ao campo quando o React a liga (efeito de montagem): esperar o foco é esperar a
      // hidratação. Sem isso o foco chegava ao campo DEPOIS de o teste de teclado voltar o ponto de partida do Tab
      // ao topo, e o primeiro Tab caía no campo em vez do link de salto (corrida medida, uma por rodada sob carga).
      await expect(page.getByRole("searchbox", { name: "Buscar no Acervo" })).toBeFocused();
    },
  },
  {
    id: "acervo-busca-populada",
    quem: "estudante",
    cinza: true,
    abrir: async (page) => {
      await page.goto("/acervo/busca");
      await h1(page, "Buscar no Acervo");
      const buscar = page.getByRole("button", { name: "Buscar", exact: true });
      await esperarHidratado(buscar);
      await page.getByRole("searchbox", { name: "Buscar no Acervo" }).fill("pilatos");
      await buscar.click();
      await expect(page.locator('[data-slot="resultado-busca"]').first()).toBeVisible();
    },
  },
  // Acervo: Fonte e seção (plano 02-06)
  {
    id: "acervo-fonte",
    quem: "estudante",
    cinza: true,
    abrir: async (page) => {
      await page.goto("/acervo/josefo-antiguidades");
      await h1(page, "Antiguidades Judaicas");
      await expect(page.locator('[data-slot="bloco-proveniencia"]')).toBeVisible();
      await expect(page.locator('[data-slot="linha-secao"]').first()).toBeVisible();
    },
  },
  {
    id: "acervo-secao",
    quem: "estudante",
    cinza: true,
    abrir: async (page) => {
      await page.goto("/acervo/josefo-antiguidades/18#p-18.63");
      await h1(page, "Livro 18");
      await expect(page.locator("#p-18\\.63")).toBeVisible();
      await expect(page.locator('[data-slot="resumo-auxiliar"]')).toBeVisible();
    },
  },
  // Acervo: ficha verificada (plano 02-16)
  {
    id: "acervo-ficha",
    quem: "estudante",
    cinza: true,
    abrir: async (page) => {
      const slug = await fichaVerificadaDaVarredura();
      await page.goto(`/acervo/${slug}`);
      await h1(page, "Obra de Teste Completa");
      await expect(page.locator('[data-slot="verificacao"]')).toBeVisible();
      await expect(page.locator('[data-slot="item-de-ficha"]').first()).toBeVisible();
    },
  },
  // Acervo: o estado "publicada como revisada por IA" (plano 02-28, D-25): a ficha, a lista com o aviso do grupo, a busca com o
  // rótulo no resultado e o Estudo com a Citação de IA (fechada e aberta). A semeadura é UMA por banco (trava entre processos).
  {
    id: "acervo-ficha-revisada-por-ia",
    quem: "estudante",
    cinza: true,
    abrir: async (page) => {
      const { ficha } = await semearRevisadaIaDaVarredura();
      await page.goto(`/acervo/${ficha}`);
      await h1(page, "Obra de Teste Revisada por IA Varredura");
      await expect(page.locator('[data-slot="rotulo-revisada-por-ia"]')).toBeVisible();
      await expect(page.locator('[data-slot="verificacao"]')).toHaveCount(0);
    },
  },
  {
    id: "acervo-lista-com-ficha-revisada-por-ia",
    quem: "estudante",
    cinza: true,
    abrir: async (page) => {
      await semearRevisadaIaDaVarredura();
      await page.goto("/acervo");
      await h1(page, "Acervo");
      await expect(page.locator('[data-slot="aviso-ia-do-grupo"]').first()).toBeVisible();
    },
  },
  {
    id: "acervo-busca-ficha-revisada-por-ia",
    quem: "estudante",
    cinza: true,
    abrir: async (page) => {
      await semearRevisadaIaDaVarredura();
      await page.goto("/acervo/busca");
      await h1(page, "Buscar no Acervo");
      const buscar = page.getByRole("button", { name: "Buscar", exact: true });
      await esperarHidratado(buscar);
      await page.getByRole("searchbox", { name: "Buscar no Acervo" }).fill("inventário");
      await buscar.click();
      await expect(page.locator('[data-slot="meta-revisada-por-ia"]').first()).toBeVisible();
    },
  },
  {
    id: "estudo-com-citacao-revisada-por-ia",
    quem: "estudante",
    abrir: async (page) => {
      const { estudo } = await semearRevisadaIaDaVarredura();
      await irParaEstudo(page, estudo);
      await expect(page.locator('[data-slot="citacao-botao"]').first()).toBeVisible();
    },
  },
  {
    id: "estudo-com-citacao-revisada-por-ia-aberta",
    quem: "estudante",
    cinza: true,
    abrir: async (page) => {
      const { estudo } = await semearRevisadaIaDaVarredura();
      await irParaEstudo(page, estudo);
      expect(await abrirPaineisDeCitacao(page)).toBeGreaterThanOrEqual(1);
      await expect(page.locator('[data-slot="rotulo-revisada-por-ia"]').first()).toBeVisible();
    },
  },
  // Acervo: carta de neutralidade (plano 02-16), só quando publicada
  ...(HA_CARTA
    ? [
        {
          id: "acervo-carta",
          quem: "estudante" as const,
          cinza: true,
          abrir: async (page: Page) => {
            await page.goto("/acervo/carta-de-neutralidade");
            await h1(page, "Carta de neutralidade");
            await expect(page.locator('[data-slot="versao-da-carta"]')).toBeVisible();
          },
        },
      ]
    : []),
  // Caderno
  {
    id: "caderno-vazio",
    quem: "estudante",
    abrir: async (page) => {
      await page.goto("/caderno");
      await h1(page, "Caderno");
      await expect(page.getByText("Seu Caderno está vazio")).toBeVisible();
    },
  },
  {
    id: "caderno-com-resultado",
    quem: "estudante",
    abrir: async (page) => {
      await irParaEstudo(page, ESTUDO_COM_PASSAGEM);
      const campo = page.getByRole("textbox", { name: "Minha anotação" });
      await esperarHidratado(campo);
      await campo.fill("Pensei no perdão que Jesus oferece.");
      await expect(page.locator('[data-slot="save-status"]')).toHaveText("Salvo", {
        timeout: 20_000,
      });
      await page.goto("/caderno");
      await h1(page, "Caderno");
      const buscar = page.getByRole("button", { name: "Buscar", exact: true });
      await esperarHidratado(buscar);
      await page.getByRole("searchbox", { name: "Buscar nas Anotações" }).fill("perdao");
      await buscar.click();
      await expect(page.locator('[data-slot="entrada-caderno"]')).toHaveCount(1, {
        timeout: 20_000,
      });
    },
  },
  // Contribuir
  {
    id: "contribuir",
    quem: "estudante",
    abrir: async (page) => {
      await page.goto("/contribuir");
      await h1(page, "Contribuir");
    },
  },
  // Conta
  {
    id: "conta",
    quem: "estudante",
    abrir: async (page) => {
      await page.goto("/conta");
      await h1(page, "Conta");
    },
  },
  {
    id: "conta-dialogo-apagar",
    quem: "estudante",
    abrir: async (page) => {
      await page.goto("/conta");
      await h1(page, "Conta");
      const botao = page.getByRole("button", { name: "Apagar minha conta" }).first();
      await esperarHidratado(botao);
      await botao.click();
      await expect(page.getByRole("alertdialog")).toBeVisible();
    },
  },
  // Admin
  {
    id: "admin-convites",
    quem: "admin",
    cinza: true,
    abrir: async (page) => {
      // Um convite em cada estado: Pendente (o criado agora), Aceito e Revogado (marcados no banco).
      await page.goto("/admin/convites");
      await h1(page, "Convites");
      for (const [prefixo, estado] of [
        ["varredura-p", "pendente"],
        ["varredura-a", "aceito"],
        ["varredura-r", "revogado"],
      ] as const) {
        const e = emailDeTeste(prefixo);
        await page.getByLabel("E-mail da pessoa").fill(e);
        await page.getByRole("button", { name: "Convidar" }).click();
        await expect(page.getByRole("listitem").filter({ hasText: e })).toBeVisible();
        if (estado !== "pendente") {
          await escrever(
            estado === "aceito"
              ? "update admin.convite set estado = 'aceito', aceito_em = now() where email_norm = $1"
              : "update admin.convite set estado = 'revogado', revogado_em = now() where email_norm = $1",
            [e.toLowerCase()],
          );
        }
      }
      await page.goto("/admin/convites");
      await h1(page, "Convites");
      await expect(page.getByText("Revogado", { exact: true }).first()).toBeVisible();
    },
  },
  // Admin: painel de Fontes (plano 02-17)
  {
    id: "admin-fontes-lista",
    quem: "admin",
    cinza: true,
    abrir: async (page) => {
      await fonteEmConflitoDaVarredura();
      await page.goto("/admin/acervo/fontes");
      await h1(page, "Fontes");
      // Duas origens e o chip de atenção na mesma tela: a Fonte em conflito e a do arquivo sem conflito.
      await expect(page.getByText("Em conflito com a carga").first()).toBeVisible();
    },
  },
  {
    id: "admin-fonte-formulario",
    quem: "admin",
    cinza: true,
    abrir: async (page) => {
      await page.goto("/admin/acervo/fontes/novo");
      await h1(page, "Incluir Fonte");
      await esperarHidratado(page.getByRole("button", { name: "Salvar Fonte" }));
      // O erro de ACER-09 no campo, com o foco movido: o estado mais exigente da tela.
      await page.getByLabel("Título", { exact: true }).fill("Obra para a varredura");
      await page
        .getByLabel("Origem do texto (endereço https)")
        .fill("https://exemplo.invalid/obra");
      await page.getByLabel("Licença (código)").fill("dp-declarado-pela-origem");
      await page.getByRole("checkbox", { name: "Obra protegida" }).click();
      await page.getByRole("button", { name: "Salvar Fonte" }).click();
      await expect(page.getByText(/Obra protegida não pode ter texto integral/)).toBeVisible();
    },
  },
  {
    id: "admin-fonte-conflito",
    quem: "admin",
    cinza: true,
    abrir: async (page) => {
      const slug = await fonteEmConflitoDaVarredura();
      await page.goto(`/admin/acervo/fontes/${slug}`);
      await h1(page, `Fonte do arquivo ${slug}`);
      await expect(page.locator('[data-slot="aviso-de-conflito"]')).toBeVisible();
    },
  },
  // Admin: painel de fichas (plano 02-18)
  {
    id: "admin-fichas-fila",
    quem: "admin",
    cinza: true,
    abrir: async (page) => {
      await fichasDoPainelDaVarredura();
      await page.goto("/admin/acervo/fichas");
      await h1(page, "Fichas a verificar");
      // Os cinco estados na mesma tela: é o que a leitura em cinza precisa distinguir.
      for (const estado of ["pronta", "em-conferencia", "rascunho", "alterada", "verificada"])
        await expect(
          page.locator(`[data-slot="linha-ficha-admin"][data-estado="${estado}"]`).first(),
        ).toBeVisible();
    },
  },
  {
    id: "admin-ficha-detalhe",
    quem: "admin",
    cinza: true,
    abrir: async (page) => {
      const slugs = await fichasDoPainelDaVarredura();
      await page.goto(`/admin/acervo/fichas/${slugs.conferir}`);
      await h1(page, /Obra a conferir/);
      await esperarHidratado(
        page.getByRole("button", { name: "Marcar como verificada", exact: true }),
      );
      await expect(page.getByText("2 de 4 páginas conferidas")).toBeVisible();
    },
  },
  {
    id: "admin-ficha-dialogo",
    quem: "admin",
    cinza: true,
    abrir: async (page) => {
      const slugs = await fichasDoPainelDaVarredura();
      await page.goto(`/admin/acervo/fichas/${slugs.umapagina}`);
      const botao = page.getByRole("button", { name: "Marcar como verificada", exact: true });
      await esperarHidratado(botao);
      await botao.click();
      await expect(page.getByRole("alertdialog")).toBeVisible();
    },
  },
  // Admin: graus propostos (plano 02-21): a lista com os quatro estados e a proposta pendente aberta
  {
    id: "admin-graus-lista",
    quem: "admin",
    cinza: true,
    abrir: async (page) => {
      await propostasDeGrauDaVarredura();
      await page.goto("/admin/acervo/graus?filtro=todas");
      await h1(page, "Graus propostos");
      // Os quatro estados na mesma tela: é o que a leitura em cinza precisa distinguir.
      for (const estado of ["pendente", "aprovada", "aguardando-ficha", "texto-mudou"])
        await expect(
          page.locator(`[data-slot="accordion-item"][data-estado="${estado}"]`).first(),
        ).toBeVisible();
      const gatilho = page
        .locator('[data-slot="accordion-item"][data-estado="pendente"]')
        .first()
        .locator('[data-slot="proposta-gatilho"]');
      await esperarHidratado(gatilho);
      await gatilho.click();
      await expect(gatilho).toHaveAttribute("aria-expanded", "true");
      await expect(page.locator('[data-slot="aprovar-grau"]').first()).toBeVisible();
    },
  },
  // Propostas de fonte (plano 05-31): formulário, minhas, fila do Admin e entrada.
  {
    id: "propostas-formulario",
    quem: "estudante",
    abrir: async (page) => {
      await page.goto("/acervo/propor");
      await h1(page, "Propor uma Fonte");
    },
  },
  {
    id: "propostas-formulario-com-erros",
    quem: "estudante",
    abrir: async (page) => {
      await page.goto("/acervo/propor");
      await h1(page, "Propor uma Fonte");
      await enviarPropostaVazia(page);
      await expect(page.getByText("Escreva o autor.")).toBeVisible();
      await expect(page.getByText("Escreva o título.")).toBeVisible();
      await expect(page.getByText("Escreva a edição.")).toBeVisible();
      await expect(page.getByText("Escreva o motivo.")).toBeVisible();
    },
  },
  {
    id: "propostas-formulario-do-assistente",
    quem: "estudante",
    abrir: async (page) => {
      await page.goto("/acervo/propor?origem=assistente");
      await h1(page, "Propor uma Fonte");
      await expect(
        page.getByRole("status").filter({
          hasText: "O Acervo ainda não tem Fonte sobre o assunto que você perguntou",
        }),
      ).toBeVisible();
    },
  },
  {
    id: "propostas-formulario-limite",
    quem: "estudante",
    abrir: async (page) => {
      const estudanteId = await idDaContaQueEntrou(page);
      const marca = randomBytes(4).toString("hex");
      await semearERegistrar({
        estudanteId,
        prefixo: `Limite ${marca}`,
        pendentes: 5,
        aprovadas: 0,
        recusadas: 0,
      });
      await page.goto("/acervo/propor");
      await h1(page, "Propor uma Fonte");
      const botao = page.getByRole("button", { name: "Enviar proposta", exact: true });
      await esperarHidratado(botao);
      await page.getByLabel("Autor", { exact: true }).fill(`Autor ${marca}`);
      await page.getByLabel("Título", { exact: true }).fill(`Título ${marca}`);
      await page.getByLabel("Edição", { exact: true }).fill(`Edição ${marca}`);
      await page.getByLabel("Motivo").fill(`Motivo de teste ${marca} para a sexta proposta.`);
      await botao.click();
      await expect(
        page.getByRole("status").filter({ hasText: "Você já tem 5 Propostas pendentes" }),
      ).toBeVisible();
    },
  },
  {
    id: "propostas-minhas-vazia",
    quem: "estudante",
    abrir: async (page) => {
      await page.goto("/acervo/propostas");
      await h1(page, "Minhas propostas");
      await expect(page.getByText("Você ainda não propôs nenhuma Fonte")).toBeVisible();
    },
  },
  {
    id: "propostas-minhas-cheia",
    quem: "estudante",
    cinza: true,
    abrir: async (page) => {
      const estudanteId = await idDaContaQueEntrou(page);
      const marca = randomBytes(4).toString("hex");
      await semearERegistrar({
        estudanteId,
        prefixo: `Cheia ${marca}`,
        pendentes: 1,
        aprovadas: 1,
        recusadas: 1,
      });
      await page.goto("/acervo/propostas");
      await h1(page, "Minhas propostas");
      for (const situacao of ["pendente", "aprovada", "recusada"]) {
        await expect(page.getByText(`Cheia ${marca} obra ${situacao} 1`)).toBeVisible();
      }
    },
  },
  {
    id: "propostas-admin-pendentes",
    quem: "admin",
    cinza: true,
    abrir: async (page) => {
      const { prefixo } = await propostasDeFonteDaFase();
      await page.goto("/admin/acervo/propostas");
      await h1(page, "Propostas de fonte");
      await acharNaFila(page, `${prefixo} obra pendente 1`);
    },
  },
  {
    id: "propostas-admin-aprovadas",
    quem: "admin",
    cinza: true,
    abrir: async (page) => {
      const { prefixo } = await propostasDeFonteDaFase();
      await page.goto("/admin/acervo/propostas?filtro=aprovadas");
      await h1(page, "Propostas de fonte");
      await acharNaFila(page, `${prefixo} obra aprovada 1`);
      await expect(page.getByText("Tarefa de ficha em rascunho").first()).toBeVisible();
    },
  },
  {
    id: "propostas-admin-recusadas",
    quem: "admin",
    cinza: true,
    abrir: async (page) => {
      const { prefixo } = await propostasDeFonteDaFase();
      await page.goto("/admin/acervo/propostas?filtro=recusadas");
      await h1(page, "Propostas de fonte");
      await acharNaFila(page, `${prefixo} obra recusada 1`);
      await expect(
        page.locator('[data-slot="selo-de-situacao"]').filter({ hasText: "Recusada" }).first(),
      ).toBeVisible();
    },
  },
  {
    id: "propostas-admin-dialogo",
    quem: "admin",
    abrir: async (page) => {
      const { prefixo } = await propostasDeFonteDaFase();
      await page.goto("/admin/acervo/propostas");
      await h1(page, "Propostas de fonte");
      await acharNaFila(page, `${prefixo} obra pendente 1`);
      const recusar = page
        .locator('[data-slot="proposta-da-fila"]')
        .filter({ hasText: `${prefixo} obra pendente 1` })
        .getByRole("button", { name: "Recusar", exact: true });
      await esperarHidratado(recusar);
      await recusar.click();
      const dialogo = page.getByRole("alertdialog");
      await expect(dialogo).toBeVisible();
      await dialogo.getByLabel("Motivo da decisão").fill("ab");
      await expect(
        dialogo.getByText("Escreva o motivo, com pelo menos 3 caracteres."),
      ).toBeVisible();
    },
  },
  {
    id: "propostas-admin-entrada",
    quem: "admin",
    abrir: async (page) => {
      await propostasDeFonteDaFase();
      await page.goto("/admin");
      await h1(page, "Administração");
      await expect(
        page
          .locator('[data-slot="areas-de-administracao"] li')
          .filter({ hasText: "Propostas de fonte" }),
      ).toBeVisible();
    },
  },
  // Retornos e cadastro aberto (plano 06-42): estados da fase, depois das `propostas-`.
  {
    id: "retornos-formulario",
    quem: "estudante",
    abrir: async (page) => {
      await page.goto("/retornos/enviar");
      await h1(page, "Enviar um retorno");
    },
  },
  {
    id: "retornos-formulario-com-erros",
    quem: "estudante",
    abrir: async (page) => {
      await page.goto("/retornos/enviar");
      await h1(page, "Enviar um retorno");
      await enviarRetornoVazio(page);
      await expect(page.getByText("Escreva o seu retorno.")).toBeVisible();
    },
  },
  {
    id: "retornos-meus-vazio",
    quem: "estudante",
    abrir: async (page) => {
      await page.goto("/retornos");
      await h1(page, "Meus retornos");
      await expect(page.getByText("Você ainda não enviou nenhum retorno")).toBeVisible();
    },
  },
  {
    id: "retornos-meus-cheio",
    quem: "estudante",
    cinza: true,
    abrir: async (page) => {
      const estudanteId = await idDaContaQueEntrou(page);
      const marca = randomBytes(4).toString("hex");
      await semearERegistrarRetornos(`Meus ${marca}`, estudanteId, {
        pendentes: 1,
        acatados: 1,
        recusados: 1,
      });
      await page.goto("/retornos");
      await h1(page, "Meus retornos");
      for (const situacao of ["Pendente", "Acatado", "Recusado"]) {
        await expect(
          page.locator('[data-slot="selo-de-situacao"]').filter({ hasText: situacao }),
        ).toBeVisible();
      }
    },
  },
  {
    id: "retornos-admin-pendentes",
    quem: "admin",
    abrir: async (page) => {
      const { prefixo } = await retornosDaFase();
      await page.goto("/admin/retornos");
      await h1(page, "Retornos");
      await acharRetornoNaFila(page, `${prefixo} retorno pendente 1`);
    },
  },
  {
    id: "retornos-admin-acatados",
    quem: "admin",
    abrir: async (page) => {
      const { prefixo } = await retornosDaFase();
      await page.goto("/admin/retornos?filtro=acatados");
      await h1(page, "Retornos");
      await acharRetornoNaFila(page, `${prefixo} retorno acatado 1`);
    },
  },
  {
    id: "retornos-admin-recusados",
    quem: "admin",
    cinza: true,
    abrir: async (page) => {
      const { prefixo } = await retornosDaFase();
      await page.goto("/admin/retornos?filtro=recusados");
      await h1(page, "Retornos");
      await acharRetornoNaFila(page, `${prefixo} retorno recusado 1`);
      await expect(
        page.locator('[data-slot="selo-de-situacao"]').filter({ hasText: "Recusado" }).first(),
      ).toBeVisible();
    },
  },
  {
    id: "retornos-admin-dialogo",
    quem: "admin",
    abrir: async (page) => {
      const { prefixo } = await retornosDaFase();
      await page.goto("/admin/retornos");
      await h1(page, "Retornos");
      await acharRetornoNaFila(page, `${prefixo} retorno pendente 1`);
      const recusar = page
        .locator('[data-slot="retorno-da-fila"]')
        .filter({ hasText: `${prefixo} retorno pendente 1` })
        .getByRole("button", { name: "Recusar", exact: true });
      await esperarHidratado(recusar);
      await recusar.click();
      const dialogo = page.getByRole("alertdialog");
      await expect(dialogo).toBeVisible();
      await dialogo.getByLabel("Motivo da decisão").fill("ab");
      await expect(
        dialogo.getByText("Escreva o motivo, com pelo menos 3 caracteres."),
      ).toBeVisible();
    },
  },
  {
    id: "cadastro-publico",
    quem: "anonimo",
    abrir: async (page) => {
      await comCadastroAberto(async () => {
        await page.goto("/cadastro");
        await h1(page, "Criar uma conta");
      });
    },
  },
  {
    id: "cadastro-em-analise",
    quem: "estudante-em-analise",
    abrir: async (page) => {
      await h1(page, "Sua conta está em análise");
      await expect(page.getByText("Um Admin precisa aprová-lo")).toBeVisible();
    },
  },
  {
    id: "cadastro-admin-chave",
    quem: "admin",
    abrir: async (page) => {
      await page.goto("/admin/cadastro-aberto");
      await h1(page, "Cadastro aberto");
      // Sinal de tela carregada, não de estado: a chave é global e testes do cadastro aberto a ligam em paralelo (medido: rodada
      // completa de 14/12, "Cadastro aberto: não" ausente). As varreduras medem a tela nos dois estados.
      await expect(page.getByText(/^Cadastro aberto: (sim|não)$/)).toBeVisible();
    },
  },
  {
    id: "cadastro-admin-fila",
    quem: "admin",
    abrir: async (page) => {
      const { conta } = await cadastrosDaFase();
      await page.goto("/admin/cadastros");
      await h1(page, "Cadastros");
      await expect(
        page.locator(
          `[data-slot="cadastro-da-fila"][data-cadastro="${conta.convite.slice(0, 8)}"]`,
        ),
      ).toBeVisible();
    },
  },
  {
    id: "cadastro-admin-dialogo",
    quem: "admin",
    abrir: async (page) => {
      const { conta } = await cadastrosDaFase();
      await page.goto("/admin/cadastros");
      await h1(page, "Cadastros");
      const recusar = page
        .locator(`[data-slot="cadastro-da-fila"][data-cadastro="${conta.convite.slice(0, 8)}"]`)
        .getByRole("button", { name: "Recusar", exact: true });
      await esperarHidratado(recusar);
      await recusar.click();
      const dialogo = page.getByRole("alertdialog");
      await expect(dialogo).toBeVisible();
      await dialogo.getByLabel("Motivo da decisão").fill("ab");
      await expect(
        dialogo.getByText("Escreva o motivo, com pelo menos 3 caracteres."),
      ).toBeVisible();
    },
  },
  {
    id: "admin-segundo-fator",
    quem: "admin-sem-segundo-fator",
    abrir: async (page) => {
      await h1(page, "Ative o segundo fator");
    },
  },
  // Públicas e globais
  {
    id: "creditos",
    quem: "anonimo",
    abrir: async (page) => {
      await page.goto("/creditos");
      await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    },
  },
  {
    id: "menu-aberto",
    quem: "estudante",
    abrir: async (page) => {
      await page.goto("/trilhas");
      await h1(page, "Trilhas");
      const botao = page.getByRole("button", { name: "Abrir menu" });
      await esperarHidratado(botao);
      await botao.click();
      await expect(page.getByRole("dialog")).toBeVisible();
    },
  },
  {
    id: "menu-aberto-admin",
    quem: "admin",
    abrir: async (page) => {
      await page.goto("/trilhas");
      await h1(page, "Trilhas");
      const botao = page.getByRole("button", { name: "Abrir menu" });
      await esperarHidratado(botao);
      await botao.click();
      await expect(page.getByRole("dialog")).toBeVisible();
      await expect(page.getByRole("heading", { name: "Administração" })).toBeVisible();
    },
  },
  {
    id: "404",
    quem: "anonimo",
    abrir: async (page) => {
      await page.goto("/rota-que-nao-existe");
      await h1(page, "Página não encontrada");
    },
  },
  {
    id: "offline",
    quem: "estudante",
    abrir: async (page) => {
      await page.goto("/trilhas");
      await h1(page, "Trilhas");
      await esperarHidratado(page.getByRole("button", { name: "Abrir menu" }));
      await page.context().setOffline(true);
      await expect(page.getByRole("status").filter({ hasText: "Sem conexão." })).toBeVisible();
    },
  },
];
