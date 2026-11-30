import { expect, type Page, test } from "@playwright/test";
import pg from "pg";
import {
  acharCanarios,
  type Canarios,
  camposDosAchados,
} from "../../../scripts/mapa/conferir-sem-datas";
import type { TabelasTheographic } from "../../../scripts/mapa/derivar-theographic";
import { urlDoPapel } from "../../../src/db/url";
import { paraEndereco } from "../../../src/modules/mapa/endereco-da-passagem";
import { convidarParaTeste, emailDeTeste, entrarPorLink } from "../../support/login-e2e";
import {
  carregarTheographicDeFixture,
  type FixtureCarregada,
  lerFixtureBruta,
  valoresCanario,
} from "../../support/theographic-fixture-carregada";

// MAPA-11 nas telas (plano 03-50, D-08, Pitfall 2): a fixture bruta do Theographic, com valor-canário nos 14 campos de data, passa
// pelo derivador e pela carga REAL no banco da execução; o Estudante visita o nó de cada Pessoa e de cada Lugar, a Passagem de cada
// versículo ligado (e os intervalos das Paralelas dos eventos) e o /mapa com "Explorar" aberto. O HTML da resposta, o DOM depois da
// hidratação (aria-label, title e alt entram aqui), o payload RSC (o corpo `text/x-component`) e o JSON de qualquer resposta de dados
// são varridos por cada canário como token delimitado: nenhum. O controle positivo injeta um canário numa resposta e o mesmo
// caminho de varredura o acha. O relatório lista só rota e nome de campo, nunca o valor.
//
// A Pessoa da fixture é renomeada neste arquivo para não repetir o nome da Pessoa da semente do Mapa (os outros specs procuram
// "Jesus" por papel e nome); só o nome muda, nenhum campo de data.

const NOME_DA_PESSOA = "Pessoa da fixture de datas";

const comNomeProprio = (): TabelasTheographic => {
  const tabelas = lerFixtureBruta();
  for (const p of tabelas.people)
    if (p.fields.personLookup === "jesus_904") p.fields.name = NOME_DA_PESSOA;
  return tabelas;
};

const tabelas = comNomeProprio();
const canarios: Canarios = valoresCanario(tabelas);

let preparado: Promise<FixtureCarregada> | undefined;
// Idempotente e seguro entre os projetos e os processos do Playwright: a carga toma a trava do banco e a segunda não escreve nada.
function preparar(): Promise<FixtureCarregada> {
  preparado ??= carregarTheographicDeFixture({
    tabelas,
    cliente: async () => {
      const c = new pg.Client({ connectionString: urlDoPapel("carga", { agrupada: false }) });
      await c.connect();
      return c;
    },
  });
  return preparado;
}

async function entrar(page: Page): Promise<void> {
  const email = emailDeTeste("mapa-sem-datas");
  await convidarParaTeste(email);
  await entrarPorLink(page, email);
}

const CONTENT_TYPES_DE_DADOS = /text\/html|application\/json|text\/x-component|text\/plain/;

type Leitura = { rota: string; origem: string; texto: string };

/** Visita a rota e junta tudo o que o Estudante e o navegador recebem dela: respostas de dados, DOM e payload RSC. */
async function visitar(
  page: Page,
  rota: string,
  adulterar: (origem: string, texto: string) => string = (_, texto) => texto,
): Promise<Leitura[]> {
  const leituras: Leitura[] = [];
  const pendentes: Promise<void>[] = [];
  const aoResponder = (resposta: import("@playwright/test").Response) => {
    const tipo = resposta.headers()["content-type"] ?? "";
    if (!CONTENT_TYPES_DE_DADOS.test(tipo)) return;
    pendentes.push(
      resposta
        .text()
        .then((texto) => {
          const origem = `resposta ${tipo.split(";")[0]} (${new URL(resposta.url()).pathname})`;
          leituras.push({ rota, origem, texto: adulterar(origem, texto) });
        })
        .catch(() => {}),
    );
  };
  page.on("response", aoResponder);
  try {
    const resposta = await page.goto(rota);
    expect(resposta?.status(), `status de ${rota}`).toBe(200);
    await page.waitForLoadState("networkidle");
    await Promise.all(pendentes);
    // O DOM depois da hidratação: atributos (aria-label, title, alt) e texto como o Estudante os tem.
    leituras.push({ rota, origem: "DOM", texto: adulterar("DOM", await page.content()) });
    // O payload RSC da mesma rota, pedido como o roteador do Next o pede.
    const rsc = await page.request.get(`${rota}?_rsc=sem-datas`, { headers: { RSC: "1" } });
    const tipo = rsc.headers()["content-type"] ?? "";
    const origemRsc = `RSC ${tipo.split(";")[0]}`;
    leituras.push({ rota, origem: origemRsc, texto: adulterar(origemRsc, await rsc.text()) });
  } finally {
    page.off("response", aoResponder);
  }
  return leituras;
}

/** Os achados de uma leitura, só como rota, origem e nome de campo do bruto. */
const achadosDe = (leituras: readonly Leitura[]): string[] =>
  leituras.flatMap((l) => {
    const valores = acharCanarios(l.texto, canarios);
    return valores.length === 0
      ? []
      : [`${l.rota} [${l.origem}]: ${camposDosAchados(valores, canarios).join(", ")}`];
  });

const enderecoDe = (inicio: number, fim: number): string => {
  const e = paraEndereco(inicio, fim);
  if (!e) throw new Error(`sem endereço para ${inicio}-${fim}`);
  return e;
};

test.describe("mapa sem datas", () => {
  test("mapa sem datas: a fixture foi carregada pela carga real e o Estudante a vê", async ({
    page,
  }) => {
    const fixture = await preparar();
    expect(fixture.ids).toEqual({
      pessoas: ["jesus_904"],
      lugares: ["bethany_177"],
      eventos: ["248", "250"],
    });
    await entrar(page);
    await page.goto("/mapa/no/pessoa/jesus_904");
    await expect(page.getByRole("heading", { level: 1, name: NOME_DA_PESSOA })).toBeVisible();
    await page.goto("/mapa/no/lugar/bethany_177");
    await expect(page.getByRole("heading", { level: 1, name: "Bethany" })).toBeVisible();
  });

  test("mapa sem datas: nenhuma rota do Mapa (nós, Passagens e Explorar) traz valor de data do Theographic", async ({
    page,
  }) => {
    test.setTimeout(240_000);
    const fixture = await preparar();
    await entrar(page);

    const rotas = [
      ...fixture.ids.pessoas.map((id) => `/mapa/no/pessoa/${id}`),
      ...fixture.ids.lugares.map((id) => `/mapa/no/lugar/${id}`),
      ...new Set([
        ...fixture.versiculos.map((v) => enderecoDe(v, v)),
        ...fixture.intervalos.map((i) => enderecoDe(i.inicio, i.fim)),
      ]),
    ].map((r) => (r.startsWith("/") ? r : `/passagem/${r}`));
    expect(rotas.length, "rotas visitadas").toBeGreaterThanOrEqual(8);

    const leituras: Leitura[] = [];
    for (const rota of rotas) leituras.push(...(await visitar(page, rota)));

    // /mapa com "Explorar" aberto: Pessoas e Lugares, como o Estudante os abre.
    leituras.push(...(await visitar(page, "/mapa")));
    for (const rotulo of [/^Pessoas \(\d+\)$/, /^Lugares \(\d+\)$/]) {
      await page.getByRole("button", { name: rotulo }).click();
      await expect(page.getByRole("button", { name: rotulo })).toHaveAttribute(
        "aria-expanded",
        "true",
      );
    }
    await expect(page.getByRole("link", { name: NOME_DA_PESSOA })).toBeVisible();
    leituras.push({
      rota: "/mapa",
      origem: "DOM com Explorar aberto",
      texto: await page.content(),
    });

    // O instrumento viu respostas de dados, DOM e payload RSC de verdade (senão "nenhum achado" não prova nada).
    const origens = new Set(leituras.map((l) => l.origem.split(" (")[0] ?? l.origem));
    expect(
      [...origens].some((o) => o.startsWith("RSC text/x-component")),
      "payload RSC lido",
    ).toBe(true);
    expect(
      [...origens].some((o) => o.startsWith("resposta text/html")),
      "HTML lido",
    ).toBe(true);
    expect(origens.has("DOM"), "DOM lido").toBe(true);
    expect(
      leituras.every((l) => l.texto.length > 0),
      "nenhuma leitura vazia",
    ).toBe(true);
    // A Passagem de Mc 11:2, onde a fixture liga a Pessoa, mostra o nome dela (a rota carrega o que foi carregado).
    const passagemDaPessoa = leituras.find(
      (l) => l.rota === `/passagem/${enderecoDe(41011002, 41011002)}` && l.origem === "DOM",
    );
    expect(passagemDaPessoa?.texto).toContain(NOME_DA_PESSOA);

    expect(achadosDe(leituras)).toEqual([]);
  });

  test("mapa sem datas: controle positivo, uma resposta com a data injetada é pega pelo mesmo caminho de varredura", async ({
    page,
  }) => {
    test.setTimeout(120_000);
    await preparar();
    await entrar(page);
    const rota = "/mapa/no/pessoa/jesus_904";
    // O servidor responde normal; o teste injeta, no HTML da resposta, o canário num `title` e num `aria-label`.
    await page.route(`**${rota}`, async (route) => {
      const resposta = await route.fetch();
      const corpo = (await resposta.text()).replace(
        "</body>",
        '<span title="Nascido em -4003" aria-label="Morreu em 0030-04-04"></span></body>',
      );
      await route.fulfill({ response: resposta, body: corpo });
    });
    const achados = achadosDe(await visitar(page, rota));
    expect(achados.length, "a varredura tem de achar o canário injetado").toBeGreaterThanOrEqual(2);
    const texto = achados.join("\n");
    expect(texto).toContain("people.birthYear");
    expect(texto).toContain("people.deathYear");
    // O relatório traz rota, origem e nome de campo, nunca o valor.
    for (const valor of canarios.keys())
      expect(texto.includes(valor), "valor no relatório").toBe(false);
  });
  test("mapa sem datas: controle positivo por origem, a data injetada só no HTML, só no DOM ou só no RSC é pega naquela origem", async ({
    page,
  }) => {
    test.setTimeout(180_000);
    await preparar();
    await entrar(page);
    const rota = "/mapa/no/pessoa/jesus_904";
    const injetado = ' {"startDate":"0030-04-04","birthYear":"-4003"} ';
    for (const prefixo of ["resposta text/html", "DOM", "RSC"]) {
      const leituras = await visitar(page, rota, (origem, texto) =>
        origem.startsWith(prefixo) ? `${texto}${injetado}` : texto,
      );
      const achados = achadosDe(leituras);
      expect(achados.length, `achados com a injeção só em ${prefixo}`).toBeGreaterThanOrEqual(1);
      // Só a origem adulterada acusa: a varredura de cada origem é independente das outras.
      for (const a of achados) expect(a, `origem do achado (${prefixo})`).toContain(`[${prefixo}`);
    }
  });
});
