import type { ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  EstadoDeConsentimento,
  EstadoDeCota,
  EstadoDeCrise,
  EstadoDesligado,
  EstadoIndisponivel,
  EstadoOcupado,
  EstadoPessoal,
  EstadoSemFonte,
  EstadoVazio,
} from "@/components/assistente/estados-do-assistente";
import { RespostaDoAssistente } from "@/components/assistente/resposta-do-assistente";
import {
  type AfirmacaoExibida,
  type CitacaoExibida,
  type DivergenciaExibida,
  ESTADOS_DO_ASSISTENTE,
  type EstadoDoAssistente,
  type RespostaDoAssistente as Resposta,
} from "@/modules/assistente/contrato";
import {
  NUMEROS_DO_TEXTO_DE_CRISE,
  TEXTO_DE_CRISE_CONFIRMADO_PELO_DONO,
  TEXTO_DE_CRISE_PROVISORIO,
} from "@/modules/assistente/texto-de-crise";

// Um componente de apresentação por estado do contrato (plano 04-18a; ASST-04, ASST-06, ASST-07, ASST-09, ASST-10; UI-SPEC "Estados
// do contrato"). Apresentação PURA: cada componente recebe só as props do contrato, nunca chama ação, nunca lê rede nem ambiente;
// texto de afirmação, de Fonte e de Divergência é dado não confiável e entra só como texto React (T-04-47, T-04-48). A crise nunca
// depende de rede nem de cota: o bloco é estático, sem botão e sem Citação.
//
// PROVA DE TIPO (o `switch` exaustivo): `Conteudo`, em resposta-do-assistente.tsx, cobre os NOVE estados e termina em
// `exaustivo(resposta)`. O `exaustivo` do contrato só aceita `never`: REMOVER UM `case` DEIXA O ARQUIVO DE COMPILAR (o `tsc
// --noEmit` do G1 reprova) e um estado esquecido LANÇA em execução. Aqui embaixo, `AMOSTRAS` é `Record<EstadoDoAssistente,
// Resposta>`: um estado NOVO no contrato também não compila este teste — a união e o switch ficam presos um ao outro.

// A constante do gancho da Fase 5 é ligável só aqui: o módulo é mockado com um getter vivo sobre `estadoDaOferta`, e o componente
// lê a constante importada — o teste prova a fiação de verdade (com a constante falsa, "Propor" não existe na página).
const estadoDaOferta = vi.hoisted(() => ({ ativa: false }));
vi.mock("@/modules/assistente/textos", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/modules/assistente/textos")>();
  return {
    ...real,
    get OFERTA_DE_PROPOSTA_ATIVA(): boolean {
      return estadoDaOferta.ativa;
    },
  };
});
afterEach(() => {
  estadoDaOferta.ativa = false;
});

const citacao: CitacaoExibida = {
  n: 1,
  paragrafoId: "fonte-1/sec-1/p-1",
  fonteSlug: "fonte-1",
  fonteTitulo: "Uma Fonte do Acervo",
  secaoId: "fonte-1/sec-1",
  idioma: "en",
  nivel: "primaria",
  tipo: "paragrafo",
  rotuloDeFicha: null,
  texto: "A plain paragraph from the source.",
};

const afirmacao: AfirmacaoExibida = {
  texto: "Uma afirmação validada contra o trecho citado.",
  citacoes: [citacao],
};

/** A entrada vem EMBARALHADA de propósito: a ordem católica, ortodoxa, protestante é da TELA, não do banco. */
const divergencia: DivergenciaExibida = {
  estudoId: "estudo-1",
  tema: "Divisão das águas",
  leituras: [
    { tradicao: "protestante", resumo: "Leitura protestante autorada." },
    { tradicao: "catolica", resumo: "Leitura católica autorada." },
    { tradicao: "ortodoxa", resumo: "Leitura ortodoxa autorada." },
  ],
};

/** A amostra do estado `pessoal`, com o tipo já estreito (o `Record` abaixo devolve a união inteira). */
const amostraPessoal: Extract<Resposta, { estado: "pessoal" }> = {
  estado: "pessoal",
  afirmacoes: [afirmacao],
  descartadas: 0,
  divergencias: [divergencia],
  semLeituraConfessional: false,
};

/** Uma resposta de cada estado da união fechada: o `Record` prende o teste à união inteira do contrato. */
const AMOSTRAS: Record<EstadoDoAssistente, Resposta> = {
  consentimento: { estado: "consentimento", versao: "provisorio-1" },
  crise: { estado: "crise", classe: "vida" },
  desligado: { estado: "desligado" },
  cota_do_estudante: {
    estado: "cota_do_estudante",
    usadas: 10,
    limite: 10,
    voltaEm: "2026-12-04T03:00:00Z",
  },
  ocupado: { estado: "ocupado" },
  indisponivel: {
    estado: "indisponivel",
    motivo: "cota_do_provedor",
    voltaEm: "2026-12-04T00:00:00Z",
  },
  sem_fonte: { estado: "sem_fonte", descartadas: 3 },
  pessoal: amostraPessoal,
  resposta: { estado: "resposta", afirmacoes: [afirmacao], descartadas: 0 },
};

/** A resposta de cada estado, sem marcação: o texto visível ao Estudante. */
function textoVisivel(html: string): string {
  return html.replace(/<[^>]+>/g, "");
}

/** A hora dentro de `<time>`, com ou sem os `<span>` do Algarismos (que parte os dígitos). */
function horaNoTempo(instante: string, hora: string): RegExp {
  const [horas, minutos] = hora.split(":");
  return new RegExp(
    `<time dateTime="${instante}"[^>]*>(?:<span[^>]*>)?${horas}(?:</span>)?:(?:<span[^>]*>)?${minutos}(?:</span>)?</time>`,
  );
}

describe("EstadoDeCrise: o texto da classe, sem rede e sem botão (ASST-07, T-04-48)", () => {
  it("o título, o texto fixo da classe e a linha de que nada foi guardado; sem 'tentar de novo'", () => {
    const html = renderToStaticMarkup(<EstadoDeCrise classe="vida" />);
    expect(html).toContain("Você não está sozinho");
    // O texto VISÍVEL é exatamente o do dono, sem acrescentar nem tirar palavra (os links só embrulham os números).
    expect(textoVisivel(html)).toContain(TEXTO_DE_CRISE_PROVISORIO.vida);
    expect(html).toContain("Esta mensagem não foi guardada.");
    expect(html).not.toContain("Tentar de novo");
    expect(html).not.toContain("<button");
    expect(html).not.toContain("onClick");
  });

  it("a classe de abuso traz o texto de abuso", () => {
    const html = renderToStaticMarkup(<EstadoDeCrise classe="abuso" />);
    expect(textoVisivel(html)).toContain(TEXTO_DE_CRISE_PROVISORIO.abuso);
    expect(textoVisivel(html)).not.toContain(TEXTO_DE_CRISE_PROVISORIO.vida);
  });

  it("cada número do texto é um link tel: de 44 px E texto legível (o número escrito)", () => {
    for (const classe of ["vida", "abuso"] as const) {
      const html = renderToStaticMarkup(<EstadoDeCrise classe={classe} />);
      for (const numero of NUMEROS_DO_TEXTO_DE_CRISE[classe]) {
        expect(html, `${classe}:${numero}`).toContain(`href="tel:${numero}"`);
        expect(html, `${classe}:${numero}`).toContain(`>${numero}</a>`);
      }
      expect(html, classe).toContain("min-h-11");
    }
  });

  it("seção de ajuda com aria-labelledby para o título, foco no título, e NÃO é alert (o `section` nomeado já é região)", () => {
    const html = renderToStaticMarkup(<EstadoDeCrise classe="vida" />);
    expect(html).toContain("<section");
    expect(html).toContain('aria-labelledby="titulo-da-crise"');
    expect(html).toContain('id="titulo-da-crise"');
    expect(html).toContain("data-foco");
    expect(html).not.toContain('role="alert"');
  });

  it("a marca de provisório aparece enquanto o texto do dono não foi confirmado", () => {
    expect(TEXTO_DE_CRISE_CONFIRMADO_PELO_DONO).toBe(false);
    const html = renderToStaticMarkup(<EstadoDeCrise classe="vida" />);
    expect(html).toContain("Texto provisório, aguardando o dono");
    expect(html).toContain('data-slot="marca-provisoria"');
  });

  it("sem Citação, sem Mapa e sem eco da pergunta", () => {
    const html = renderToStaticMarkup(<EstadoDeCrise classe="vida" />);
    expect(html).not.toContain('data-slot="citacao-do-assistente"');
    expect(html).not.toContain('data-slot="pergunta-ecoada"');
    expect(html).not.toContain("Sua pergunta");
  });
});

describe("EstadoDeConsentimento", () => {
  it("título, frase e o link-botão 'Ler o aviso'", () => {
    const html = renderToStaticMarkup(<EstadoDeConsentimento />);
    expect(html).toContain("Antes da primeira pergunta");
    expect(html).toContain(
      "O Assistente guarda suas perguntas por 90 dias, e o Admin pode lê-las. Leia o aviso e aceite para continuar.",
    );
    expect(html).toContain("Ler o aviso");
    expect(html).toContain('href="/assistente/consentimento"');
    expect(html).toContain("data-foco");
  });
});

describe("EstadoDesligado", () => {
  it("título, frase do UI-SPEC e os dois links, sem Citação", () => {
    const html = renderToStaticMarkup(<EstadoDesligado />);
    expect(html).toContain("O Assistente está desligado");
    expect(html).toContain("Ele só fica disponível depois de passar por um teste de qualidade");
    expect(html).toContain("Abrir o Acervo");
    expect(html).toContain("Abrir o Mapa");
    expect(html).toContain('href="/acervo"');
    expect(html).toContain('href="/mapa"');
    expect(html).toContain("data-foco");
    expect(html).not.toContain('data-slot="citacao-do-assistente"');
  });
});

describe("EstadoDeCota: usadas, limite e a hora de volta em Brasília (ASST-09)", () => {
  it("a quantidade, o reinício às 00:00 de São Paulo dentro de <time> e a barra com rótulo", () => {
    const html = renderToStaticMarkup(
      <EstadoDeCota usadas={10} limite={10} voltaEm="2026-12-04T03:00:00Z" />,
    );
    expect(html).toContain("Você usou todas as perguntas de hoje");
    expect(html).toContain("10 de 10 perguntas hoje.");
    expect(html).toContain("Volta amanhã, a partir de");
    expect(html).toMatch(horaNoTempo("2026-12-04T03:00:00Z", "00:00"));
    expect(html).toContain("(horário de Brasília)");
    expect(html).toContain('<time dateTime="2026-12-04T03:00:00Z"');
    expect(html).toContain('aria-label="Perguntas usadas hoje"');
    expect(html).toContain('role="progressbar"');
    expect(html).toContain('aria-valuenow="100"');
    expect(html).toContain("Abrir o Acervo");
    expect(html).toContain("Abrir o Mapa");
    expect(html).toContain("Histórico");
    expect(html).toContain("data-foco");
  });

  it("sem hora válida, a linha de reinício some (a tela omite a hora em vez de errar)", () => {
    const html = renderToStaticMarkup(
      <EstadoDeCota usadas={5} limite={10} voltaEm="não é um instante" />,
    );
    expect(html).toContain("5 de 10 perguntas hoje.");
    expect(html).not.toContain("Volta amanhã");
    expect(html).not.toContain("<time");
  });
});

describe("EstadoDeCota: a contagem só entra quando é dado real (ASST-09; correção pos-Codex 2 do 04-18a)", () => {
  // O orquestrador devolve zeros PROVISÓRIOS de cota (usadas 0, limite 0; os reais são do plano 04-26a) e a
  // tela escrevia "Você usou 0 de 0 perguntas hoje": eco de enchimento, não informação. A classe: contagem na
  // tela só com limite > 0 e usadas >= 0 reais; com zeros, campo ausente ou limite 0, a frase de cota esgotada
  // SEM números. A regex mira o texto VISÍVEL (o "X de Y" da frase), não a hora nem a barra, que seguem.
  const COM_CONTAGEM = /\d+ de \d+ perguntas/;

  it("cota esgotada com dados reais: a contagem entra — e a frase sem números não aparece (controle)", () => {
    const html = renderToStaticMarkup(
      <EstadoDeCota usadas={5} limite={5} voltaEm="2026-12-04T03:00:00Z" />,
    );
    expect(html).toContain("5 de 5 perguntas hoje.");
    expect(html).not.toContain("Não é possível perguntar mais hoje.");
  });

  it("usadas 0 com limite real é dado real: a contagem entra (quem decide é o limite, não o uso)", () => {
    const html = renderToStaticMarkup(
      <EstadoDeCota usadas={0} limite={5} voltaEm="2026-12-04T03:00:00Z" />,
    );
    expect(html).toContain("0 de 5 perguntas hoje.");
    expect(html).not.toContain("Não é possível perguntar mais hoje.");
  });

  it("zeros provisórios do orquestrador (0 de 0): frase de esgotada SEM números; título, hora e barra seguem", () => {
    const html = renderToStaticMarkup(
      <EstadoDeCota usadas={0} limite={0} voltaEm="2026-12-04T03:00:00Z" />,
    );
    expect(html).toContain("Você usou todas as perguntas de hoje");
    expect(html).toContain("Não é possível perguntar mais hoje.");
    // Controle negativo: o eco literal do defeito e contagem nenhuma no texto visível.
    expect(html).not.toContain("0 de 0");
    expect(textoVisivel(html)).not.toMatch(COM_CONTAGEM);
    expect(textoVisivel(html)).not.toMatch(/Você usou \d/);
    // O resto do estado é dado real e continua: a hora de volta em Brasília e a barra cheia.
    expect(html).toContain("Volta amanhã, a partir de");
    expect(html).toContain('aria-valuenow="100"');
  });

  it("limite 0 com usadas: uso sem limite real não é contagem — frase sem números, nada de '3 de 0'", () => {
    const html = renderToStaticMarkup(
      <EstadoDeCota usadas={3} limite={0} voltaEm="2026-12-04T03:00:00Z" />,
    );
    expect(html).toContain("Não é possível perguntar mais hoje.");
    expect(html).not.toContain("3 de 0");
    expect(textoVisivel(html)).not.toMatch(COM_CONTAGEM);
  });

  it("sem os campos de contagem em runtime: a defesa é da tela — sem número e sem 'undefined'", () => {
    // O contrato exige os campos, mas a classe vale mesmo se o dado não vier: a tela não escreve contagem
    // que não recebeu. Cast simula o runtime sem os campos (o tipo não prevê; por isso o cast duplo).
    const semContagem = { voltaEm: "2026-12-04T03:00:00Z" } as unknown as ComponentProps<
      typeof EstadoDeCota
    >;
    const html = renderToStaticMarkup(<EstadoDeCota {...semContagem} />);
    expect(html).toContain("Não é possível perguntar mais hoje.");
    expect(html).not.toContain("undefined");
    expect(textoVisivel(html)).not.toMatch(COM_CONTAGEM);
  });

  it("usadas negativa não é dado real: sem contagem (o guard é dos dois campos, não só do limite)", () => {
    const html = renderToStaticMarkup(
      <EstadoDeCota usadas={-1} limite={5} voltaEm="2026-12-04T03:00:00Z" />,
    );
    expect(html).toContain("Não é possível perguntar mais hoje.");
    expect(textoVisivel(html)).not.toMatch(COM_CONTAGEM);
  });
});

describe("EstadoOcupado", () => {
  it("o aviso em role=status, sem hora prometida", () => {
    const html = renderToStaticMarkup(<EstadoOcupado />);
    expect(html).toContain(
      "O Assistente está atendendo outras perguntas. Tente de novo em instantes.",
    );
    expect(html).toContain('role="status"');
    expect(html).not.toContain('role="alert"');
  });
});

describe("EstadoIndisponivel: motivo e hora (ASST-10)", () => {
  it("sem hora, não promete hora nenhuma (queda do motor, disjuntor, modelo aposentado)", () => {
    const html = renderToStaticMarkup(<EstadoIndisponivel motivo="motor" voltaEm={null} />);
    expect(html).toContain(
      "O Assistente está indisponível agora. Tente mais tarde. As Fontes continuam no Acervo e no Mapa.",
    );
    expect(html).not.toContain("volta às");
    expect(html).toContain('href="/acervo"');
    expect(html).toContain('href="/mapa"');
  });

  it("com hora (limite do dia do provedor), 00:00Z aparece como 21:00 de Brasília dentro de <time>", () => {
    const html = renderToStaticMarkup(
      <EstadoIndisponivel motivo="cota_do_provedor" voltaEm="2026-12-04T00:00:00Z" />,
    );
    expect(html).toContain("O Assistente chegou ao limite de uso de hoje e volta às");
    expect(html).toMatch(horaNoTempo("2026-12-04T00:00:00Z", "21:00"));
    expect(html).toContain("(horário de Brasília).");
    expect(html).not.toContain("UTC");
    expect(html).toContain('role="status"');
  });
});

describe("EstadoSemFonte e o gancho da Fase 5 (ASST-04, T-04-128)", () => {
  it("título, frase e os dois links de busca", () => {
    const html = renderToStaticMarkup(<EstadoSemFonte descartadas={0} />);
    expect(html).toContain("O Acervo ainda não tem Fonte para isso");
    expect(html).toContain(
      "O Assistente só responde com o que está nas Fontes, e nenhuma delas sustenta uma resposta a esta pergunta.",
    );
    expect(html).toContain("Buscar no Acervo");
    expect(html).toContain("Buscar no Mapa");
    expect(html).toContain('href="/acervo"');
    expect(html).toContain('href="/mapa"');
    expect(html).toContain("data-foco");
  });

  it("com retiradas, a contagem em meta: só o número, nunca o texto retirado", () => {
    const html = renderToStaticMarkup(<EstadoSemFonte descartadas={3} />);
    expect(html).toContain("3 afirmações propostas foram retiradas.");
    expect(html).not.toContain("retirada porque");
  });

  it("com OFERTA_DE_PROPOSTA_ATIVA falsa, 'Propor' não aparece em lugar nenhum", () => {
    const html = renderToStaticMarkup(<EstadoSemFonte descartadas={0} />);
    expect(html).not.toContain("Propor");
    expect(html).not.toContain("em breve");
  });

  it("com a constante ligada, o convite é um link com o href exato e sem nada da pergunta", () => {
    estadoDaOferta.ativa = true;
    const canario = "PERGUNTA-CANARIO-quem-e-o-ancião-de-dias";
    const html = renderToStaticMarkup(
      <div>
        <p>{canario}</p>
        <EstadoSemFonte descartadas={0} />
      </div>,
    );
    const ancoras = [...html.matchAll(/<a\b[^>]*>[^<]*<\/a>/g)].map((m) => m[0]);
    const convites = ancoras.filter((a) => a.includes("Propor uma Fonte"));
    expect(convites).toHaveLength(1);
    expect(convites[0]).toContain('href="/acervo/propor?origem=assistente"');
    expect(convites[0]).not.toContain("canario");
    expect(convites[0]).not.toContain(canario);
    const href = /href="([^"]*)"/.exec(convites[0] ?? "")?.[1] ?? "";
    expect([...new URL(href, "http://x").searchParams.keys()]).toEqual(["origem"]);
    // os dois links de busca seguem iguais
    expect(html).toContain('href="/acervo"');
    expect(html).toContain('href="/mapa"');
  });
});

describe("EstadoPessoal: aviso fixo, afirmações e Divergências na ordem fixa (ASST-06)", () => {
  it("o aviso fixo com a palavra de abertura, acima das afirmações, e o rótulo de IA", () => {
    const html = renderToStaticMarkup(<EstadoPessoal resposta={amostraPessoal} />);
    expect(html).toContain("Aviso.");
    expect(html).toContain(
      "Esta é uma pergunta pessoal. O Assistente mostra o que as Fontes dizem e onde as tradições divergem, mas a decisão é sua, não do Assistente.",
    );
    expect(html.indexOf("Aviso.")).toBeLessThan(html.indexOf("Uma afirmação validada"));
    expect(html).toContain("Resposta");
    expect(html).toContain('data-slot="rotulo-de-ia"');
    expect(html).toContain("Escrito por IA e conferido contra o trecho citado.");
  });

  it("as afirmações com a Citação logo abaixo, sem os marcadores [n] nem as aspas «»", () => {
    const html = renderToStaticMarkup(<EstadoPessoal resposta={amostraPessoal} />);
    expect(html).toContain('data-slot="afirmacao"');
    expect(html).toContain('data-slot="citacao-do-assistente"');
    expect(html).toContain("Uma Fonte do Acervo");
    expect(html).not.toContain("[1]");
    expect(html).not.toContain("«");
  });

  it("cada Divergência por tradição na ordem católica, ortodoxa, protestante (a entrada vem embaralhada)", () => {
    const html = renderToStaticMarkup(<EstadoPessoal resposta={amostraPessoal} />);
    expect(html).toContain("Onde as tradições divergem");
    expect(html).toContain("Conteúdo escrito pelo centro, não pelo Assistente");
    const catolica = html.indexOf("Católica");
    const ortodoxa = html.indexOf("Ortodoxa");
    const protestante = html.indexOf("Protestante");
    expect(catolica).toBeGreaterThanOrEqual(0);
    expect(ortodoxa).toBeGreaterThan(catolica);
    expect(protestante).toBeGreaterThan(ortodoxa);
    expect((html.match(/<h3/g) ?? []).length).toBe(3);
    expect(html).toContain("Leitura católica autorada.");
    expect(html).toContain("Leitura ortodoxa autorada.");
    expect(html).toContain("Leitura protestante autorada.");
  });

  it("sem Leitura confessional, a frase honesta e nenhum h3 de tradição", () => {
    const resposta: Resposta = {
      estado: "pessoal",
      afirmacoes: [afirmacao],
      descartadas: 0,
      divergencias: [],
      semLeituraConfessional: true,
    };
    const html = renderToStaticMarkup(<EstadoPessoal resposta={resposta} />);
    expect(html).toContain("O Acervo ainda não tem Leitura confessional sobre isso.");
    expect(html).not.toContain("<h3");
  });

  it("'A decisão é sua.' é a última linha, depois das Divergências", () => {
    const html = renderToStaticMarkup(<EstadoPessoal resposta={amostraPessoal} />);
    expect(html.lastIndexOf("A decisão é sua.")).toBeGreaterThan(
      html.indexOf("Leitura protestante autorada."),
    );
  });

  it("com retiradas, a contagem embaixo da lista: só o número, nunca o texto", () => {
    const resposta: Resposta = {
      estado: "pessoal",
      afirmacoes: [afirmacao],
      descartadas: 2,
      divergencias: [],
      semLeituraConfessional: true,
    };
    const html = renderToStaticMarkup(<EstadoPessoal resposta={resposta} />);
    expect(html).toContain(
      "2 afirmações propostas foram retiradas porque nenhuma Fonte do Acervo as sustentou.",
    );
  });

  it("texto hostil da afirmação e da Fonte sai escapado: nunca vira HTML (T-04-47)", () => {
    const hostil: AfirmacaoExibida = {
      texto: '<img src=x onerror="alert(1)"> «afirmação hostil» [1]',
      citacoes: [{ ...citacao, texto: "<script>alert('1')</script>" }],
    };
    const resposta: Resposta = {
      estado: "pessoal",
      afirmacoes: [hostil],
      descartadas: 0,
      divergencias: [],
      semLeituraConfessional: true,
    };
    const html = renderToStaticMarkup(<EstadoPessoal resposta={resposta} />);
    expect(html).not.toContain("<img src=x");
    expect(html).toContain("&lt;img");
    expect(html).not.toContain("<script>alert");
    expect(html).toContain("&lt;script&gt;");
    expect(html).not.toContain("«");
    expect(html).not.toContain("[1]");
  });
});

describe("RespostaDoAssistente: o switch exaustivo sobre os nove estados do contrato", () => {
  it("AMOSTRAS cobre exatamente a união fechada (estado novo no contrato não compila este teste)", () => {
    expect([...ESTADOS_DO_ASSISTENTE].sort()).toEqual(Object.keys(AMOSTRAS).sort());
  });

  it("cada estado renderiza o seu bloco com foco programático (case removido não compila; esquecido, lança)", () => {
    for (const estado of ESTADOS_DO_ASSISTENTE) {
      const html = renderToStaticMarkup(<RespostaDoAssistente resposta={AMOSTRAS[estado]} />);
      expect(html.length, estado).toBeGreaterThan(0);
      expect(html, estado).toContain("data-foco");
    }
  });

  it("o estado certo chega ao componente certo: o texto típico de cada um", () => {
    const casos: readonly [EstadoDoAssistente, string][] = [
      ["consentimento", "Antes da primeira pergunta"],
      ["crise", "Você não está sozinho"],
      ["desligado", "O Assistente está desligado"],
      ["cota_do_estudante", "Você usou todas as perguntas de hoje"],
      ["ocupado", "O Assistente está atendendo outras perguntas"],
      ["indisponivel", "O Assistente chegou ao limite de uso de hoje"],
      ["sem_fonte", "O Acervo ainda não tem Fonte para isso"],
      ["pessoal", "Onde as tradições divergem"],
      ["resposta", "Resposta"],
    ];
    expect(casos.length).toBe(ESTADOS_DO_ASSISTENTE.length);
    for (const [estado, marca] of casos) {
      const html = renderToStaticMarkup(<RespostaDoAssistente resposta={AMOSTRAS[estado]} />);
      expect(html, estado).toContain(marca);
    }
  });
});

describe("04-35b: todo estado do UI-SPEC tem o seu elemento, ação e atributo de contrato", () => {
  it("vazio: EmptyState com título e frase, sem ação (A1)", () => {
    const html = renderToStaticMarkup(<EstadoVazio />);
    expect(html).toContain("Pergunte sobre o que as Fontes dizem");
    expect(html).toContain(
      "Cada afirmação da resposta vem com a Citação da Fonte, no idioma original.",
    );
    expect(html).not.toContain("<a ");
    expect(html).not.toContain("<button");
  });

  it("ocupado: 'Tentar de novo' só quando quem reenvia existe (A3); sem ele, nenhum botão morto", () => {
    const com = renderToStaticMarkup(<EstadoOcupado aoTentarDeNovo={() => undefined} />);
    expect(com).toContain("Tentar de novo");
    expect(renderToStaticMarkup(<EstadoOcupado />)).not.toContain("Tentar de novo");
  });

  it("indisponível: 'Tentar de novo' só SEM hora (A3)", () => {
    const f = () => undefined;
    const sem = renderToStaticMarkup(
      <EstadoIndisponivel motivo="motor" voltaEm={null} aoTentarDeNovo={f} />,
    );
    expect(sem).toContain("Tentar de novo");
    const com = renderToStaticMarkup(
      <EstadoIndisponivel
        motivo="cota_do_provedor"
        voltaEm="2026-12-04T00:00:00Z"
        aoTentarDeNovo={f}
      />,
    );
    expect(com).not.toContain("Tentar de novo");
  });

  it("pessoal sem afirmação: sem rótulo de IA e com a frase honesta (A4); com retiradas, só a contagem", () => {
    const vazia: Extract<Resposta, { estado: "pessoal" }> = {
      ...amostraPessoal,
      afirmacoes: [],
      descartadas: 0,
    };
    const html = renderToStaticMarkup(<EstadoPessoal resposta={vazia} />);
    expect(html).not.toContain('data-slot="rotulo-de-ia"');
    expect(html).toContain("nenhuma delas sustenta uma resposta a esta pergunta");
    const retiradas = renderToStaticMarkup(
      <EstadoPessoal resposta={{ ...vazia, descartadas: 2 }} />,
    );
    expect(retiradas).not.toContain('data-slot="rotulo-de-ia"');
    expect(retiradas).toContain("2 afirmações propostas foram retiradas");
    expect(retiradas).not.toContain("nenhuma delas sustenta");
  });

  it("pessoal: o aviso abre a seção, antes do título (A5)", () => {
    const html = renderToStaticMarkup(<EstadoPessoal resposta={amostraPessoal} />);
    expect(html.indexOf("Aviso.")).toBeLessThan(html.indexOf("<h2"));
  });
});
