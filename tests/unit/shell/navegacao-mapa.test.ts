import { readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AppShell } from "@/components/shell/app-shell";
import {
  ITENS_DA_FAIXA,
  ITENS_DO_MENU,
  ITENS_SO_NO_MENU,
  itensDoMenu,
} from "@/components/shell/itens-da-faixa";
import { Navegacao } from "@/components/shell/navegacao";
import LayoutEstudante from "../../../src/app/(estudante)/layout";

// O Mapa entra na navegação (plano 03-40, UI-SPEC "Navegação"): a faixa tem quatro itens (Conta sai e vive só
// no Menu), o Menu tem cinco, e o item "Mapa" fica ativo em /mapa, em /passagem e em tudo abaixo deles.

const caminho = vi.hoisted(() => ({ atual: "/" }));
vi.mock("next/navigation", () => ({ usePathname: () => caminho.atual }));

// O layout do Estudante (plano 04-24a): a sessão e o interruptor são simulados; o que se prova é a lista que ele entrega à casca.
const casca = vi.hoisted(() => ({
  exigirSessao: vi.fn(),
  assistenteLigado: vi.fn(),
  sair: async () => undefined,
}));
vi.mock("@/modules/identidade/sessao", () => ({
  exigirSessao: casca.exigirSessao,
  sair: casca.sair,
}));
vi.mock("@/modules/assistente/ligado", () => ({ assistenteLigado: casca.assistenteLigado }));

function ativos(onde: string, posicao: "rodape" | "cabecalho" = "rodape"): string[] {
  caminho.atual = onde;
  const html = renderToStaticMarkup(createElement(Navegacao, { itens: ITENS_DA_FAIXA, posicao }));
  return [...html.matchAll(/<a [^>]*aria-current="page"[^>]*>([^<]*)<\/a>/g)].map(
    (m) => m[1] ?? "",
  );
}

describe("listas de itens", () => {
  it("a faixa tem Trilhas, Acervo, Mapa e Caderno, nessa ordem", () => {
    expect(ITENS_DA_FAIXA.map((i) => i.rotulo)).toEqual(["Trilhas", "Acervo", "Mapa", "Caderno"]);
    expect(ITENS_DA_FAIXA.map((i) => i.href)).toEqual(["/trilhas", "/acervo", "/mapa", "/caderno"]);
  });

  it("a Conta não está na faixa", () => {
    expect(ITENS_DA_FAIXA.some((i) => i.href === "/conta")).toBe(false);
  });

  it("o Menu tem os mesmos quatro mais Conta, nessa ordem", () => {
    expect(ITENS_DO_MENU.map((i) => i.rotulo)).toEqual([
      "Trilhas",
      "Acervo",
      "Mapa",
      "Caderno",
      "Conta",
    ]);
    expect(ITENS_DO_MENU.find((i) => i.href === "/conta")).toBeDefined();
  });

  it("o Mapa traz /passagem como prefixo extra e os outros itens não trazem", () => {
    const mapa = ITENS_DA_FAIXA.find((i) => i.href === "/mapa");
    expect(mapa?.prefixosExtras).toEqual(["/passagem"]);
    for (const item of ITENS_DA_FAIXA.filter((i) => i.href !== "/mapa")) {
      expect(item.prefixosExtras ?? []).toEqual([]);
    }
  });
});

describe("item ativo", () => {
  beforeEach(() => {
    caminho.atual = "/";
  });

  it.each([["/mapa"], ["/mapa/no/pessoa/x"], ["/passagem"], ["/passagem/mt-14.13-21"]])(
    "%s deixa só o Mapa ativo",
    (onde) => {
      expect(ativos(onde)).toEqual(["Mapa"]);
    },
  );

  it("vale na faixa e no cabeçalho", () => {
    expect(ativos("/passagem/mt-14", "cabecalho")).toEqual(["Mapa"]);
  });

  it("/acervo deixa só o Acervo ativo, não o Mapa", () => {
    expect(ativos("/acervo")).toEqual(["Acervo"]);
    expect(ativos("/acervo/josefo-antiguidades")).toEqual(["Acervo"]);
  });

  it("o prefixo é de segmento inteiro: /mapas e /passagens não ativam o Mapa", () => {
    expect(ativos("/mapas")).toEqual([]);
    expect(ativos("/passagens")).toEqual([]);
  });

  it("a Conta fica ativa no cabeçalho quando os itens do Menu são usados", () => {
    caminho.atual = "/conta";
    const html = renderToStaticMarkup(
      createElement(Navegacao, { itens: ITENS_DO_MENU, posicao: "cabecalho" }),
    );
    expect(html).toMatch(/<a [^>]*aria-current="page"[^>]*>Conta<\/a>/);
  });
});

// ---------------------------------------------------------------------------------------------------------------------------------
// O item do Assistente (plano 04-24a, AD-15)

const ROTULOS_DO_MENU_SEM = ["Trilhas", "Acervo", "Mapa", "Caderno", "Conta"];
const ROTULOS_DO_MENU_COM = ["Trilhas", "Acervo", "Mapa", "Caderno", "Assistente", "Conta"];

describe("itensDoMenu({ assistente })", () => {
  it("sem o Assistente é exatamente a constante antiga (cinco itens, sem Assistente)", () => {
    expect(itensDoMenu({ assistente: false })).toEqual(ITENS_DO_MENU);
    expect(itensDoMenu({ assistente: false }).map((i) => i.rotulo)).toEqual(ROTULOS_DO_MENU_SEM);
  });

  it("com o Assistente ele entra entre o Caderno e a Conta, em /assistente", () => {
    const itens = itensDoMenu({ assistente: true });
    expect(itens.map((i) => i.rotulo)).toEqual(ROTULOS_DO_MENU_COM);
    expect(itens.find((i) => i.rotulo === "Assistente")?.href).toBe("/assistente");
  });

  it("a faixa continua com quatro itens e nunca tem o Assistente, com ou sem o interruptor", () => {
    expect(ITENS_DA_FAIXA).toHaveLength(4);
    for (const assistente of [false, true]) {
      const itens = itensDoMenu({ assistente });
      expect(itens.slice(0, 4)).toEqual(ITENS_DA_FAIXA);
    }
    expect(ITENS_DA_FAIXA.some((i) => i.href === "/assistente")).toBe(false);
    expect(ITENS_DO_MENU.some((i) => i.href === "/assistente")).toBe(false);
  });

  it("Contribuir vive só na folha do Menu: fora da faixa, do cabeçalho e dos itens do Menu", () => {
    expect(ITENS_SO_NO_MENU.map((i) => [i.rotulo, i.href])).toEqual([
      ["Temas", "/temas/sermao-do-monte"],
      ["Contribuir", "/contribuir"],
    ]);
    for (const lista of [ITENS_DA_FAIXA, ITENS_DO_MENU, itensDoMenu({ assistente: true })]) {
      expect(lista.some((i) => i.href === "/contribuir")).toBe(false);
      expect(lista.some((i) => i.href === "/temas/sermao-do-monte")).toBe(false);
    }
  });

  it("a folha do Menu mostra Contribuir depois dos itens e o cabeçalho de 1024 px não", () => {
    const shell = (props: Record<string, unknown>) =>
      renderToStaticMarkup(createElement(AppShell, props as never, createElement("p", null, "x")));
    const html = shell({
      navegacao: ITENS_DA_FAIXA,
      itensDoMenu: ITENS_DO_MENU,
      itensSoNoMenu: ITENS_SO_NO_MENU,
    });
    // A folha fechada não monta o conteúdo; o que se prova é a lista entregue ao cabeçalho e à faixa.
    const navs = [...html.matchAll(/<nav[^>]*>[\s\S]*?<\/nav>/g)].map((m) => m[0]);
    expect(navs.length).toBeGreaterThan(0);
    for (const nav of navs) expect(nav).not.toContain("/contribuir");
    // E o rodapé global traz a frase do projeto e o link, visível sem sessão.
    expect(html).toContain("Projeto filantrópico, gratuito e de código aberto.");
    expect(html).toMatch(/<a [^>]*href="\/contribuir"[^>]*>Como contribuir<\/a>/);
  });

  it("não muda a constante exportada nem a lista da faixa entre chamadas", () => {
    const antes = ITENS_DO_MENU.map((i) => i.rotulo);
    itensDoMenu({ assistente: true });
    expect(ITENS_DO_MENU.map((i) => i.rotulo)).toEqual(antes);
  });
});

describe("item do Assistente ativo", () => {
  function ativosNoMenu(onde: string): string[] {
    caminho.atual = onde;
    const html = renderToStaticMarkup(
      createElement(Navegacao, { itens: itensDoMenu({ assistente: true }), posicao: "cabecalho" }),
    );
    return [...html.matchAll(/<a [^>]*aria-current="page"[^>]*>([^<]*)<\/a>/g)].map(
      (m) => m[1] ?? "",
    );
  }

  it.each([["/assistente"], ["/assistente/historico"], ["/assistente/consentimento"]])(
    "%s deixa só o Assistente ativo",
    (onde) => {
      expect(ativosNoMenu(onde)).toEqual(["Assistente"]);
    },
  );

  it("o prefixo é de segmento inteiro: /assistentes não ativa o Assistente e /admin/assistente não ativa nada do Menu", () => {
    expect(ativosNoMenu("/assistentes")).toEqual([]);
    expect(ativosNoMenu("/admin/assistente")).toEqual([]);
  });

  it("os outros itens seguem como antes com o Assistente na lista", () => {
    expect(ativosNoMenu("/mapa/no/pessoa/x")).toEqual(["Mapa"]);
    expect(ativosNoMenu("/conta")).toEqual(["Conta"]);
  });
});

describe("layout do Estudante", () => {
  beforeEach(() => {
    casca.exigirSessao.mockReset();
    casca.assistenteLigado.mockReset();
    casca.exigirSessao.mockResolvedValue({ usuario: { papel: "estudante" } });
  });

  async function montar(ligado: boolean | "falha", papel = "estudante") {
    casca.exigirSessao.mockResolvedValue({ usuario: { papel } });
    if (ligado === "falha") casca.assistenteLigado.mockResolvedValue(false);
    else casca.assistenteLigado.mockResolvedValue(ligado);
    const elemento = (await LayoutEstudante({
      children: createElement("p", null, "x"),
    })) as ReactElement<{
      navegacao: { rotulo: string }[];
      itensDoMenu: { rotulo: string }[];
      itensSoNoMenu: { rotulo: string }[];
    }>;
    return elemento;
  }
  const rotulos = (itens: { rotulo: string }[]) => itens.map((i) => i.rotulo);

  it("desligado: o Menu sem Assistente e a faixa com quatro itens", async () => {
    const e = await montar(false);
    expect(rotulos(e.props.itensDoMenu)).toEqual(ROTULOS_DO_MENU_SEM);
    expect(rotulos(e.props.navegacao)).toEqual(["Trilhas", "Acervo", "Mapa", "Caderno"]);
    expect(rotulos(e.props.itensSoNoMenu)).toEqual(["Temas", "Contribuir"]);
  });

  it("ligado: o Menu com Assistente e a faixa com os MESMOS quatro itens", async () => {
    const e = await montar(true);
    expect(rotulos(e.props.itensDoMenu)).toEqual(ROTULOS_DO_MENU_COM);
    expect(rotulos(e.props.navegacao)).toEqual(["Trilhas", "Acervo", "Mapa", "Caderno"]);
  });

  it("uma única leitura do interruptor por requisição, e só depois da sessão", async () => {
    await montar(true);
    expect(casca.assistenteLigado).toHaveBeenCalledTimes(1);
    expect(casca.exigirSessao).toHaveBeenCalledTimes(1);
    expect(casca.exigirSessao.mock.invocationCallOrder[0]).toBeLessThan(
      casca.assistenteLigado.mock.invocationCallOrder[0] ?? 0,
    );
  });

  it("sem sessão (o redirecionamento lança) o interruptor nem é lido", async () => {
    casca.exigirSessao.mockRejectedValue(new Error("NEXT_REDIRECT"));
    await expect(LayoutEstudante({ children: null })).rejects.toThrow("NEXT_REDIRECT");
    expect(casca.assistenteLigado).not.toHaveBeenCalled();
  });

  it("Admin também só vê o item com o interruptor ligado, e o bloco de Administração segue", async () => {
    const desligado = await montar(false, "admin");
    expect(rotulos(desligado.props.itensDoMenu)).toEqual(ROTULOS_DO_MENU_SEM);
    const ligado = await montar(true, "admin");
    expect(rotulos(ligado.props.itensDoMenu)).toEqual(ROTULOS_DO_MENU_COM);
    expect(
      (ligado.props as { itensAdministracao?: unknown[] }).itensAdministracao?.length,
    ).toBeGreaterThan(0);
  });

  it("renderizado: o link do Assistente está no cabeçalho de 1024 px só com o interruptor ligado", async () => {
    caminho.atual = "/assistente";
    const comLink = (html: string) => /<a [^>]*href="\/assistente"[^>]*>Assistente<\/a>/.test(html);
    expect(comLink(renderToStaticMarkup(await montar(true)))).toBe(true);
    expect(comLink(renderToStaticMarkup(await montar(false)))).toBe(false);
    // a faixa inferior (quatro colunas) não ganha uma quinta
    const html = renderToStaticMarkup(await montar(true));
    expect(html).toContain("repeat(4, minmax(0, 1fr))");
    expect(html).not.toContain("repeat(5, minmax(0, 1fr))");
  });
});

// ---------------------------------------------------------------------------------------------------------------------------------
// Regra de bundle: nada que o navegador carregue importa o módulo só de servidor

describe("a leitura do interruptor fica no servidor", () => {
  const SRC = join(__dirname, "..", "..", "..", "src");

  function arquivos(pasta: string): string[] {
    return readdirSync(pasta, { withFileTypes: true }).flatMap((e) => {
      const cheio = join(pasta, e.name);
      if (e.isDirectory()) return arquivos(cheio);
      return /\.(ts|tsx)$/.test(e.name) ? [cheio] : [];
    });
  }
  const ehCliente = (conteudo: string) =>
    /^\s*(["'])use client\1/m.test(conteudo.split("\n").slice(0, 12).join("\n"));

  it("só o layout do Estudante importa `ligado` fora do módulo, e ele não é componente de cliente", () => {
    const importadores = arquivos(SRC)
      .filter((a) => !a.includes(`${sep}modules${sep}assistente${sep}`))
      .filter((a) => /from\s*["'][^"']*assistente\/ligado["']/.test(readFileSync(a, "utf8")));
    expect(importadores.map((a) => relative(SRC, a).split(sep).join("/"))).toEqual([
      "app/(estudante)/layout.tsx",
    ]);
    for (const a of importadores) expect(ehCliente(readFileSync(a, "utf8")), a).toBe(false);
  });

  it("`itens-da-faixa.ts` só importa tipos e os textos puros do Tema: nenhum módulo de servidor nem node:*", () => {
    const fonte = readFileSync(join(SRC, "components", "shell", "itens-da-faixa.ts"), "utf8");
    const importacoes = [...fonte.matchAll(/^\s*import\s+([^;]*?)\s+from\s+["']([^"']+)["']/gm)];
    expect(importacoes.length).toBeGreaterThan(0);
    for (const [, que, caminho] of importacoes) {
      if (caminho === "@/modules/temas/textos") {
        const textos = readFileSync(join(SRC, "modules", "temas", "textos.ts"), "utf8");
        expect(textos).not.toMatch(
          /^\s*import\s+(?!type\b)|server-only|node:|\b(?:require|import)\s*\(/m,
        );
      } else {
        expect(que, "fora dos textos puros do Tema, só import type").toMatch(/^type\b/);
      }
    }
    expect(fonte).not.toMatch(/node:|modules\/assistente|livro-de-cota/);
  });

  it("controle do instrumento: um arquivo de cliente que importasse `ligado` seria visto", () => {
    expect(ehCliente('"use client";\nimport { x } from "@/modules/assistente/ligado";')).toBe(true);
    expect(ehCliente('// nota\nimport { x } from "@/modules/assistente/ligado";')).toBe(false);
  });
});
