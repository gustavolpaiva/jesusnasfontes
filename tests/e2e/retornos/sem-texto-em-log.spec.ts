import { randomBytes } from "node:crypto";
import { expect as esperar, type Page, test } from "@playwright/test";
import { LIMITES } from "../../../src/modules/retornos/campos";
import { MENSAGENS_DO_ENVIO } from "../../../src/modules/retornos/textos";
import { lerLogServidor, procurarNoLogEmQualquerForma, vazaEm } from "../../support/captura-logs";
import { esperarHidratado } from "../../support/hidratacao";
import {
  contar,
  convidarParaTeste,
  emailDeTeste,
  entrarPorLink,
  escrever,
  idDoUsuario,
} from "../../support/login-e2e";
import { conferirBancoDescartavel } from "../../support/propostas-de-fonte-e2e";

// Plano 06-20 (RET-08, PRIV-04; T-06-35; AD6-35): o texto e a referência do Retorno não aparecem no registro do servidor, na URL, no título,
// no corpo de resposta de erro nem em atributo de ligação (`href`), no envio válido e nas três recusas (texto longo demais, repetido, sexto
// pendente). A busca usa `procurarNoLogEmQualquerForma` (caixa, Unicode, codificada, esqueleto), com controle positivo nos dois lados: o
// detector acusa o marcador em cada forma, e um marcador posto de propósito numa URL aparece de fato no registro do servidor. Os erros
// reais do banco (23514, 23505, P0001, 42501) ficam em `tests/integration/retornos/sem-texto-em-erro-do-banco.test.ts`, em banco exclusivo.
// Só `--project=computador`: WebKit e aparelho real ficam NÃO EXERCIDOS. Marcadores únicos por execução; a limpeza apaga só o desta execução.
test.describe.configure({ mode: "serial", timeout: 180_000 });
const expect = esperar.configure({ timeout: 30000 });

const PAGINA = "/retornos/enviar";
const semPalavra = (t: string) => t.replace(/^\S+\.\s+/, "");
const prefixo = `SemTexto ${randomBytes(4).toString("hex")}`;
const marcador = (rotulo: string) => `${rotulo}${randomBytes(8).toString("hex")}`;
const donos: string[] = [];

test.afterAll(async () => {
  conferirBancoDescartavel(process.env.DATABASE_URL_OWNER);
  for (const d of donos) {
    await escrever("delete from privado.retorno where estudante_id = $1 and texto like $2", [
      d,
      `${prefixo}%`,
    ]);
  }
});

const botao = (page: Page) => page.getByRole("button", { name: "Enviar retorno", exact: true });
const campoTexto = (page: Page) => page.getByLabel("O que você quer dizer", { exact: true });
const campoReferencia = (page: Page) => page.getByLabel("Referência (opcional)", { exact: true });

async function abrir(page: Page) {
  await page.goto(PAGINA);
  await esperarHidratado(botao(page));
}

async function enviar(page: Page, texto: string, referencia: string, alvo = "O site") {
  await abrir(page);
  await page.getByRole("radio", { name: "Ajuste", exact: true }).check();
  await page.getByRole("radio", { name: alvo, exact: true }).check();
  await campoTexto(page).fill(texto);
  await campoReferencia(page).fill(referencia);
  await botao(page).click();
}

type Vigia = {
  urls: string[];
  titulos: string[];
  hrefs: string[];
  corpos: string[];
  leituras: Promise<void>[];
};
function vigiar(page: Page): Vigia {
  const v: Vigia = { urls: [], titulos: [], hrefs: [], corpos: [], leituras: [] };
  page.on("request", (r) => v.urls.push(r.url()));
  page.on("framenavigated", (f) => v.urls.push(f.url()));
  // Corpo de toda resposta de POST (a Server Action) e de status de erro: o que o servidor devolve ao navegador numa recusa.
  page.on("response", (r) => {
    if (r.request().method() !== "POST" && r.status() < 400) return;
    v.leituras.push(
      r.text().then(
        (t) => {
          v.corpos.push(t);
        },
        () => {
          v.corpos.push("<<corpo ilegível>>");
        },
      ),
    );
  });
  return v;
}

// Antes de sair da página, espera o vigia terminar de ler os corpos já recebidos: navegar com a leitura em voo descarta a resposta e
// o corpo volta "ilegível" (medido: rodada completa de 14/12, sob carga). A asserção final segue exigindo zero corpos ilegíveis.
async function assentar(v: Vigia) {
  await Promise.all(v.leituras);
}

async function anotar(page: Page, v: Vigia) {
  v.titulos.push(await page.title());
  v.hrefs.push(
    ...(await page
      .locator("a[href]")
      .evaluateAll((as) => as.map((a) => a.getAttribute("href") ?? ""))),
  );
}

test("o detector acusa o marcador em cada forma e não acusa o limpo; o marcador posto numa URL aparece no registro do servidor", async ({
  page,
}) => {
  const m = marcador("controlet");
  expect(vazaEm("GET /retornos 200 in 12ms\n", m)).toBe(false);
  for (const texto of [
    `erro: ${m}`,
    `erro: ${m.toUpperCase()}`,
    `GET /x?q=${encodeURIComponent(m)}`,
    JSON.stringify({ e: `"${m}"` }),
    `erro: ${m.split("").join(" ")}`,
  ]) {
    expect(vazaEm(texto, m), texto).toBe(true);
  }
  // Positivo no instrumento real: o que passa pela URL chega ao registro, e a busca o acha.
  const email = emailDeTeste("sem-texto-controle");
  await convidarParaTeste(email);
  await entrarPorLink(page, email, "Trilhas");
  donos.push(await idDoUsuario(email));
  const antes = lerLogServidor().length;
  await page.goto(`${PAGINA}?controle=${m}`);
  await expect.poll(() => lerLogServidor().slice(antes).includes(m)).toBe(true);
  expect(procurarNoLogEmQualquerForma(m)).toBe(true);
});

test("envio válido e as três recusas (longo demais, repetido, sexto pendente): o texto não está no registro, na URL, no título, no corpo de erro nem em href", async ({
  page,
}) => {
  const email = emailDeTeste("sem-texto-envio");
  await convidarParaTeste(email);
  await entrarPorLink(page, email, "Trilhas");
  const dono = await idDoUsuario(email);
  donos.push(dono);
  const vigia = vigiar(page);

  const marcas: Record<string, string> = {};
  const nova = (rotulo: string) => {
    const t = `${prefixo} ${marcador(rotulo)}`;
    const r = marcador(`ref${rotulo}`);
    marcas[`texto-${rotulo}`] = t;
    marcas[`ref-${rotulo}`] = r;
    return { t, r };
  };
  const contarDono = () =>
    contar("select count(*) as n from privado.retorno where estudante_id = $1", [dono]);

  // 1. Envio válido.
  const ok = nova("ok");
  await assentar(vigia);
  await enviar(page, ok.t, ok.r);
  await expect(page.getByRole("heading", { level: 2, name: "Retorno enviado" })).toBeVisible();
  await anotar(page, vigia);
  expect(await contarDono()).toBe(1);

  // 2. Repetido: o mesmo texto, tipo e alvo.
  await assentar(vigia);
  await enviar(page, ok.t, ok.r);
  await expect(
    page.getByRole("status").filter({ hasText: semPalavra(MENSAGENS_DO_ENVIO.repetido) }),
  ).toBeVisible();
  await anotar(page, vigia);
  expect(await contarDono()).toBe(1);

  // 3. Longo demais (1.501 caracteres), com marcador no começo.
  const longoMarca = marcador("longo");
  const longo = `${prefixo} ${longoMarca} ${"a".repeat(LIMITES.texto)}`.slice(0, LIMITES.texto + 1);
  marcas["texto-longo"] = longoMarca;
  expect(Array.from(longo).length).toBe(LIMITES.texto + 1);
  const refLonga = marcador("reflongo");
  marcas["ref-longo"] = refLonga;
  await assentar(vigia);
  await enviar(page, longo, refLonga);
  await expect(
    page.getByText(`Use no máximo ${LIMITES.texto} caracteres neste campo.`),
  ).toBeVisible();
  await anotar(page, vigia);
  expect(await contarDono()).toBe(1);

  // 4. Sexto pendente: mais quatro distintos completam o limite; o seguinte é recusado.
  for (let i = 0; i < 4; i++) {
    const n = nova(`n${i}`);
    await assentar(vigia);
    await enviar(page, n.t, n.r, i % 2 ? "O Mapa" : "Uma ficha");
    await expect(page.getByRole("heading", { level: 2, name: "Retorno enviado" })).toBeVisible();
  }
  expect(await contarDono()).toBe(5);
  const sexto = nova("sexto");
  await assentar(vigia);
  await enviar(page, sexto.t, sexto.r);
  await expect(
    page.getByRole("status").filter({ hasText: semPalavra(MENSAGENS_DO_ENVIO.limite) }),
  ).toBeVisible();
  await anotar(page, vigia);
  expect(await contarDono()).toBe(5);

  // Leitura do que o Estudante vê em /retornos: o texto aparece na tela, mas nunca em href, URL nem título.
  await assentar(vigia);
  await page.goto("/retornos");
  await expect(page.getByText(ok.r)).toBeVisible();
  await anotar(page, vigia);

  await Promise.all(vigia.leituras);
  // O instrumento viu tráfego de verdade: respostas de erro lidas, URLs, títulos e ligações.
  expect(vigia.urls.length).toBeGreaterThan(10);
  expect(vigia.titulos.length).toBe(5);
  expect(vigia.hrefs.length).toBeGreaterThan(5);
  expect(vigia.corpos.length).toBeGreaterThanOrEqual(7);
  expect(vigia.corpos).not.toContain("<<corpo ilegível>>");
  const log = lerLogServidor();
  expect(log.length, "o registro do servidor foi lido e não está vazio").toBeGreaterThan(200);

  // A Server Action devolve ao PRÓPRIO autor, na recusa, o que ele digitou (`valores`), para o formulário manter o texto (medido em 06-20; é o
  // desenho do 06-13). Esse eco volta só a quem digitou e só no corpo da resposta (nunca log, URL, título nem href). Ele é retirado do corpo
  // ANTES da busca, e a asserção abaixo prova que o eco existe: sem ela, a retirada seria um filtro que esconde o instrumento.
  const ECO = /"valores":\{[^}]*\}/g;
  expect(
    vigia.corpos.filter((c) => c.match(ECO) !== null).length,
    "o eco das recusas ao autor existe e foi retirado de propósito",
  ).toBeGreaterThanOrEqual(1);
  // Texto longo (acima de ~1 KB) o RSC não põe dentro do JSON: vai numa linha própria de texto (`<id>:T<tamanho>,<texto>`), que também é o eco.
  const LINHA_DE_TEXTO = /^[0-9a-f]+:T[0-9a-f]+,.*$/gm;
  let ecosEmLinhaDeTexto = 0;
  const corposSemEco = vigia.corpos.map((c) =>
    c.replace(ECO, '"valores":{}').replace(LINHA_DE_TEXTO, (linha) => {
      if (!vazaEm(linha, marcas["texto-longo"] as string)) return linha;
      ecosEmLinhaDeTexto++;
      return "";
    }),
  );
  expect(ecosEmLinhaDeTexto, "o eco do texto longo em linha de texto existe e foi retirado").toBe(
    1,
  );
  const superficies = {
    log,
    url: vigia.urls.join("\n"),
    titulo: vigia.titulos.join("\n"),
    href: vigia.hrefs.join("\n"),
    corpoDeErro: corposSemEco.join("\n"),
  };
  const achados = Object.entries(superficies).flatMap(([s, t]) =>
    Object.entries(marcas)
      .filter(([, valor]) => vazaEm(t, valor))
      .map(([nome]) => `${s}:${nome}`),
  );
  expect(achados, "nenhuma superfície leva o texto nem a referência").toEqual([]);
  for (const valor of Object.values(marcas)) {
    expect(procurarNoLogEmQualquerForma(valor), `registro: ${valor}`).toBe(false);
  }

  // Controle positivo sobre as MESMAS superfícies reais: o marcador injetado em cada uma é acusado.
  const injetado = marcas["texto-ok"] as string;
  for (const [s, t] of Object.entries(superficies)) {
    expect(vazaEm(`${t}\n${injetado}`, injetado), `controle em ${s}`).toBe(true);
  }
});
