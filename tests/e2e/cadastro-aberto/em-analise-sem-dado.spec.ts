import { randomBytes } from "node:crypto";
import { readdirSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { expect as esperar, type Page, test } from "@playwright/test";
import { paraEndereco } from "../../../src/modules/mapa/endereco-da-passagem";
import {
  limparCadastroAberto,
  segurarTravaDaChave,
  semearContaEmAnalise,
} from "../../support/cadastro-aberto-e2e";
import { entrarComoAdmin } from "../../support/login-admin-e2e";
import { convidarParaTeste, entrarPorLink, idDoUsuario, lerTexto } from "../../support/login-e2e";
import {
  conferirBancoDescartavel,
  limparPropostasSemeadas,
  type Semeadas,
  semearPropostas,
} from "../../support/propostas-de-fonte-e2e";
import {
  limparRetornosPorPrefixo,
  type RetornosSemeados,
  semearRetornos,
} from "../../support/retornos-e2e";

// ABRE-04 provado por rota (plano 06-43; AD6-12, AD6-28, AD6-39; T-06-81, T-06-82, T-06-83): uma conta em `aguardando_admin` tem sessão
// válida e NENHUM direito a dado. Para cada rota de página do sistema de arquivos (mais variações com parâmetro), a primeira resposta
// (sem seguir redirecionamento: é onde um corpo em fluxo vazaria) e a página final não contêm nenhum marcador semeado, e terminam em
// `/conta/em-analise` ou na 404. O instrumento é provado nos dois sentidos: um Estudante APROVADO e consentido enxerga cada marcador na
// tela própria (controle positivo), e a mesma busca acha o texto que a página de espera tem de fato.
// A chave do cadastro aberto NUNCA é ligada aqui; o `afterAll` prova no banco que segue fechada. Só banco descartável.
test.describe.configure({ mode: "default", timeout: 900_000 });
const expect = esperar.configure({ timeout: 30000 });

const SUFIXO = randomBytes(4).toString("hex");
const PREFIXO = `e2e0643-${SUFIXO}`;
const MARCA_RETORNO = `MarcaRet ${SUFIXO}`;
const MARCA_PROPOSTA = `MarcaProp ${SUFIXO}`;
const TITULO_ESPERA = "Sua conta está em análise";
const NAO_ENCONTRADA = "Página não encontrada";
const FONTE = "josefo-antiguidades";
const TITULO_DA_FONTE = "Antiguidades Judaicas";
const SRC = join(process.cwd(), "src", "app");
const UUID_FALSO = "00000000-0000-4000-8000-000000000043";

let soltarChave: (() => Promise<void>) | null = null;
let marcadores: string[] = [];
let slugDoEstudo = "";
let refDePassagem = "";
let retornos: RetornosSemeados | null = null;
let propostas: Semeadas | null = null;
let emailDoAprovado = "";

// biome-ignore lint/correctness/noEmptyPattern: o Playwright exige o padrão de desestruturação no primeiro argumento
test.beforeAll(async ({}) => {
  conferirBancoDescartavel(process.env.DATABASE_URL_OWNER);
  // A chave é global no banco da execução: a trava a mantém desligada para este arquivo (ver `segurarTravaDaChave`).
  soltarChave = await segurarTravaDaChave();
  slugDoEstudo = await lerTexto("select slug as t from conteudo.estudo order by slug limit 1");
  const tituloDoEstudo = await lerTexto("select titulo as t from conteudo.estudo where slug = $1", [
    slugDoEstudo,
  ]);
  const ref = paraEndereco(43003016, 43003016);
  refDePassagem = ref ?? "joao-3.16";
  // O Estudante aprovado e consentido dono dos marcadores (convite aceito, aviso aceito: a conta normal do produto).
  emailDoAprovado = `${PREFIXO}-aprovado@exemplo.invalid`;
  await convidarParaTeste(emailDoAprovado);
  const id = await idDoUsuario(emailDoAprovado);
  retornos = await semearRetornos(MARCA_RETORNO, id, { pendentes: 1, acatados: 0, recusados: 0 });
  propostas = await semearPropostas({
    estudanteId: id,
    prefixo: MARCA_PROPOSTA,
    pendentes: 1,
    aprovadas: 0,
    recusadas: 0,
  });
  marcadores = [MARCA_RETORNO, MARCA_PROPOSTA, tituloDoEstudo, TITULO_DA_FONTE];
});

test.afterAll(async () => {
  try {
    if (retornos) await limparRetornosPorPrefixo(MARCA_RETORNO, retornos);
    if (propostas) await limparPropostasSemeadas(MARCA_PROPOSTA, propostas);
    await limparCadastroAberto(PREFIXO);
    const { default: pg } = await import("pg");
    const c = new pg.Client({ connectionString: process.env.DATABASE_URL_OWNER });
    await c.connect();
    try {
      const r = await c.query<{ aberto: boolean; efetivo: boolean }>(
        "select aberto, admin.cadastro_aberto() as efetivo from admin.cadastro_aberto_config where id",
      );
      expect(r.rows[0]?.aberto).toBe(false);
      expect(r.rows[0]?.efetivo).toBe(false);
    } finally {
      await c.end();
    }
  } finally {
    await soltarChave?.();
  }
});

/** Os marcadores que o texto contém (o MESMO instrumento nos controles positivo e negativo). */
function acharMarcadores(texto: string, lista: string[]): string[] {
  return lista.filter((m) => texto.includes(m));
}

// Rotas de página do sistema de arquivos (`page.tsx`), sem os grupos `(x)`. A lista de públicas e de exceções é fechada e justificada.
const PUBLICAS_FORA_DA_VARREDURA = new Set([
  "/", // com sessão só redireciona (lerSessao); sem sessão, a apresentação pública
  "/estudo-aberto", // UM Estudo de slug fixo, o mesmo conteúdo do repositório público
  "/sobre", // quem fez: só texto
  "/temas/[tema]", // página pública do Tema: notas e textos do repositório público, sem corpo de Estudo
  "/entrar", // entrada pública
  "/entrar/confirmar", // tela do botão, sem banco
  "/privacidade", // aviso público
  "/creditos", // créditos públicos
  "/cadastro", // 404 com a chave fechada (06-36)
  "/casca-teste", // só desenvolvimento
  "/conta/em-analise", // a própria espera
]);

/** Valor de cada parâmetro dinâmico; parâmetro não listado reprova (rota nova com parâmetro força atualizar a lista). */
function valorDoParametro(rota: string, nome: string): string {
  if (rota.startsWith("/estudos/") && nome === "slug") return slugDoEstudo;
  if (nome === "slug") return FONTE;
  if (nome === "secao") return "18";
  if (nome === "tipo") return "fonte";
  if (nome === "id") return rota.includes("/secoes/") ? UUID_FALSO : FONTE;
  if (nome === "ref") return refDePassagem;
  throw new Error(`Parâmetro dinâmico sem valor na varredura: [${nome}] em ${rota}`);
}

function rotasDoSistemaDeArquivos(): string[] {
  const achadas: string[] = [];
  const andar = (dir: string) => {
    for (const nome of readdirSync(dir)) {
      const caminho = join(dir, nome);
      if (statSync(caminho).isDirectory()) andar(caminho);
      else if (nome === "page.tsx") achadas.push(relative(SRC, caminho).split(sep).join("/"));
    }
  };
  andar(SRC);
  return achadas
    .map((arquivo) => {
      const partes = arquivo
        .replace(/page\.tsx$/, "")
        .split("/")
        .filter((p) => p !== "" && !/^\(.*\)$/.test(p));
      return `/${partes.join("/")}`;
    })
    .filter((rota) => !PUBLICAS_FORA_DA_VARREDURA.has(rota))
    .sort();
}

function resolver(rota: string): string {
  return rota.replace(/\[([^\]]+)\]/g, (_, nome: string) => valorDoParametro(rota, nome));
}

// Variações com consulta e rotas que não existem (as telas da fase usam estas; o servidor lê o parâmetro ANTES de decidir).
const EXTRAS = [
  "/acervo?nivel=primaria",
  "/acervo/busca?q=Jesus",
  "/admin/acervo/graus?filtro=todas",
  "/admin/acervo/propostas?filtro=aprovadas",
  "/admin/retornos?filtro=acatados",
  "/admin/cadastros",
  "/retornos/enviar",
  "/acervo/propostas",
  "/rota-que-nao-existe",
];

async function entrarEmAnalise(page: Page, email: string) {
  await semearContaEmAnalise(email, "aguardando_admin");
  await entrarPorLink(page, email, TITULO_ESPERA);
  await expect(page).toHaveURL(/\/conta\/em-analise$/);
}

test("controle positivo: o Estudante aprovado enxerga cada marcador na tela própria, e a busca acha o texto da espera", async ({
  browser,
}) => {
  const contexto = await browser.newContext();
  const page = await contexto.newPage();
  try {
    await entrarPorLink(page, emailDoAprovado);
    const ver = async (rota: string, marcador: string) => {
      // Página renderizada: parte do conteúdo (listas) chega em fluxo, depois da primeira resposta.
      await page.goto(rota);
      await expect(page.getByText(marcador).first(), `${rota} do aprovado`).toBeVisible();
      expect(
        acharMarcadores(await page.content(), [marcador]),
        `${rota} deve conter o marcador`,
      ).toEqual([marcador]);
    };
    await ver(`/estudos/${slugDoEstudo}`, marcadores[2] as string);
    await ver(`/acervo/${FONTE}`, TITULO_DA_FONTE);
    await ver("/acervo/propostas", MARCA_PROPOSTA);
    // Controle do instrumento: sem o marcador a busca devolve vazio, e o texto de espera existe na página de espera.
    expect(acharMarcadores("nada aqui", marcadores)).toEqual([]);
  } finally {
    await contexto.close();
  }
  // O texto do Retorno só aparece ao Admin (a lista do Estudante mostra tipo, situação e data): o controle do marcador é dele.
  const contextoAdmin = await browser.newContext();
  const paginaAdmin = await contextoAdmin.newPage();
  try {
    await entrarComoAdmin(paginaAdmin, "ctl0643");
    await paginaAdmin.goto("/admin/retornos");
    await expect(paginaAdmin.getByText(MARCA_RETORNO).first()).toBeVisible();
    expect(acharMarcadores(await paginaAdmin.content(), [MARCA_RETORNO])).toEqual([MARCA_RETORNO]);
  } finally {
    await contextoAdmin.close();
  }
  const emAnalise = await browser.newContext();
  const pagina = await emAnalise.newPage();
  try {
    await entrarEmAnalise(pagina, `${PREFIXO}-ctl@exemplo.invalid`);
    const corpo = await (await pagina.request.get("/conta/em-analise")).text();
    expect(acharMarcadores(corpo, [TITULO_ESPERA, "Um Admin precisa aprová-lo"])).toHaveLength(2);
  } finally {
    await emAnalise.close();
  }
});

test("a varredura enxerga as rotas do sistema de arquivos (sanidade do instrumento)", () => {
  const rotas = rotasDoSistemaDeArquivos();
  expect(rotas.length).toBeGreaterThan(30);
  expect(rotas).toContain("/trilhas");
  expect(rotas).toContain("/admin/retornos");
  expect(rotas).toContain("/estudos/[slug]");
  expect(rotas.filter((r) => r.includes("["))).not.toHaveLength(0);
  for (const r of rotas) resolver(r);
});

test("conta em análise: nenhuma rota entrega dado; todas terminam na espera ou na 404", async ({
  browser,
}) => {
  const contexto = await browser.newContext();
  const page = await contexto.newPage();
  try {
    await entrarEmAnalise(page, `${PREFIXO}-varre@exemplo.invalid`);
    const rotas = [...rotasDoSistemaDeArquivos().map(resolver), ...EXTRAS];
    const falhas: string[] = [];
    for (const rota of rotas) {
      // 1. A primeira resposta, sem seguir o redirecionamento: um corpo em fluxo que vazasse dado aparece aqui.
      const crua = await page.request.get(rota, { maxRedirects: 0 });
      const corpoCru = await crua.text();
      const achadosNoCru = acharMarcadores(corpoCru, marcadores);
      if (achadosNoCru.length > 0)
        falhas.push(`${rota} (resposta crua): ${achadosNoCru.join(", ")}`);
      if (
        rota.startsWith("/admin") &&
        crua.status() === 200 &&
        !corpoCru.includes(NAO_ENCONTRADA)
      ) {
        falhas.push(`${rota}: rota de Admin respondeu 200 com conteúdo à conta em análise`);
      }
      // 2. A página final, como a pessoa a vê.
      await page.goto(rota);
      const url = new URL(page.url());
      const naEspera = url.pathname === "/conta/em-analise";
      const naoEncontrada = (await page.getByText(NAO_ENCONTRADA).count()) > 0;
      if (!naEspera && !naoEncontrada) {
        falhas.push(`${rota}: terminou em ${url.pathname}, nem espera nem 404`);
      }
      const achadosNaFinal = acharMarcadores(await page.content(), marcadores);
      if (achadosNaFinal.length > 0)
        falhas.push(`${rota} (página final): ${achadosNaFinal.join(", ")}`);
    }
    expect(falhas, `rotas varridas: ${rotas.length}`).toEqual([]);
  } finally {
    await contexto.close();
  }
});

test("conta em análise: /conta/exportar não entrega arquivo e /api/auth/get-session devolve só a própria conta", async ({
  browser,
}) => {
  const contexto = await browser.newContext();
  const page = await contexto.newPage();
  const email = `${PREFIXO}-api@exemplo.invalid`;
  try {
    await entrarEmAnalise(page, email);
    const exportar = await page.request.get("/conta/exportar", { maxRedirects: 0 });
    expect(exportar.status()).toBeGreaterThanOrEqual(300);
    expect(exportar.status()).toBeLessThan(400);
    expect(exportar.headers()["content-disposition"]).toBeUndefined();
    expect(acharMarcadores(await exportar.text(), marcadores)).toEqual([]);

    const sessao = await page.request.get("/api/auth/get-session");
    expect(sessao.status()).toBe(200);
    const corpo = await sessao.text();
    const json = JSON.parse(corpo) as {
      user?: { email?: string; id?: string };
      session?: { userId?: string };
    };
    expect(json.user?.email).toBe(email);
    expect(json.session?.userId).toBe(json.user?.id);
    expect(Object.keys(json).sort()).toEqual(["session", "user"]);
    expect(acharMarcadores(corpo, marcadores)).toEqual([]);
    expect(corpo).not.toContain(emailDoAprovado);

    // T-06-83: o que a biblioteca de autenticação responde fora da lista de permissão (a rota só deixa passar get-session e sign-out).
    const fora: [string, number][] = [];
    for (const rota of [
      "/api/auth/list-sessions",
      "/api/auth/get-session/../list-accounts",
      "/api/auth/sign-in/email-otp",
    ]) {
      const r = await page.request.get(rota, { maxRedirects: 0 });
      fora.push([rota, r.status()]);
      expect(await r.text(), rota).not.toContain(emailDoAprovado);
    }
    expect(
      fora.every(([, s]) => s === 404),
      JSON.stringify(fora),
    ).toBe(true);
  } finally {
    await contexto.close();
  }
});
