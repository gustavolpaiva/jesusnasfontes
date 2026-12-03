import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { registrarErro } from "@/lib/registro";
import { perguntarAoAssistente } from "@/modules/assistente/acao-perguntar";
import { esquemaDaResposta } from "@/modules/assistente/contrato";
import { detectarCrise, LIMITE_DE_CARACTERES_LIDOS } from "@/modules/assistente/crise";
import { expandirConsulta } from "@/modules/assistente/expansao";
import { fabricarGlossarioDoApp, glossarioDoApp } from "@/modules/assistente/glossario-do-app";
import { gerarFronteira } from "@/modules/assistente/instrucoes";
import { montarPortasDoApp } from "@/modules/assistente/motores-do-app";
import { estimarUnidades } from "@/modules/assistente/neurons";
import {
  montarPerguntarDoApp,
  VERSAO_DE_INSTRUCOES_PROVISORIA,
} from "@/modules/assistente/perguntar-do-app";
import type { TrechoRecuperado } from "@/modules/assistente/recuperacao";
import { recuperar } from "@/modules/assistente/recuperacao";
import type { PedidoDoRoteador, Resposta } from "@/modules/assistente/roteador";
import { responder } from "@/modules/assistente/roteador";
import { criarVerificadorPorModelo } from "@/modules/assistente/verificador-semantico-modelo";
import { exigirSessao } from "@/modules/identidade/sessao";

// A Server Action do Assistente e a pergunta fora de qualquer registro (plano 04-12b; ASST-01, ASST-02, PRIV-04; T-04-24, T-04-25).
//
// A pergunta do Estudante é dado pessoal: não vai a log, a erro, a URL, a retorno de falha nem a diagnóstico. A prova é de canário: uma
// pergunta com marca própria passa pelo pipeline REAL (orquestrador, validador, analisador, glossário) com as dependências de borda
// (sessão, recuperação no banco, roteador no banco, portas dos motores) trocadas por dublês, e cada dependência é derrubada, uma a uma,
// por um erro cuja mensagem, `code` e causa carregam o canário. Em toda queda, nada do canário pode aparecer em `console`, em
// `process.stdout`, em `process.stderr`, no que chega ao registro (o contexto e a linha que ele escreve) nem no retorno.
// O que está fora do alcance deste teste: a URL é decidida pelo formulário da página (plano 04-13b); aqui se prova que a ação não toca
// em cabeçalho, redirecionamento nem endereço, e que a pergunta só entra por `FormData` (POST).

const CANARIO = "CANARIO-PERGUNTA-04";
const PERGUNTA = `Quem governou a Judeia? ${CANARIO}`;
const ESTUDANTE_DA_SESSAO = "00000000-0000-4000-8000-0000000000aa";
const ESTUDANTE_FORJADO = "00000000-0000-4000-8000-0000000000ff";
const MOTOR_FALSO = "motor-falso";
const MODELO = "@cf/zai-org/glm-4.7-flash";

vi.mock("@/modules/identidade/sessao", () => ({ exigirSessao: vi.fn() }));
vi.mock("@/lib/registro", async (original) => {
  const real = await original<typeof import("@/lib/registro")>();
  return { ...real, registrarErro: vi.fn(real.registrarErro) };
});
vi.mock("@/modules/assistente/crise", async (original) => {
  const real = await original<typeof import("@/modules/assistente/crise")>();
  return { ...real, detectarCrise: vi.fn(real.detectarCrise) };
});
vi.mock("@/modules/assistente/expansao", async (original) => {
  const real = await original<typeof import("@/modules/assistente/expansao")>();
  return { ...real, expandirConsulta: vi.fn(real.expandirConsulta) };
});
vi.mock("@/modules/assistente/glossario-do-app", async (original) => {
  const real = await original<typeof import("@/modules/assistente/glossario-do-app")>();
  return { ...real, glossarioDoApp: vi.fn(real.glossarioDoApp) };
});
vi.mock("@/modules/assistente/instrucoes", async (original) => {
  const real = await original<typeof import("@/modules/assistente/instrucoes")>();
  return { ...real, gerarFronteira: vi.fn(real.gerarFronteira) };
});
vi.mock("@/modules/assistente/motores-do-app", async (original) => {
  const real = await original<typeof import("@/modules/assistente/motores-do-app")>();
  return { ...real, montarPortasDoApp: vi.fn(real.montarPortasDoApp) };
});
vi.mock("@/modules/assistente/neurons", async (original) => {
  const real = await original<typeof import("@/modules/assistente/neurons")>();
  return { ...real, estimarUnidades: vi.fn(real.estimarUnidades) };
});
vi.mock("@/modules/assistente/recuperacao", async (original) => {
  const real = await original<typeof import("@/modules/assistente/recuperacao")>();
  return { ...real, recuperar: vi.fn() };
});
vi.mock("@/modules/assistente/roteador", () => ({ responder: vi.fn() }));
vi.mock("@/modules/assistente/verificador-semantico-modelo", async (original) => {
  const real = await original<typeof import("@/modules/assistente/verificador-semantico-modelo")>();
  return { ...real, criarVerificadorPorModelo: vi.fn(real.criarVerificadorPorModelo) };
});

const AQUI = dirname(fileURLToPath(import.meta.url));
const RAIZ = join(AQUI, "..", "..", "..");
const MODULO = join(RAIZ, "src", "modules", "assistente");
const lerFonte = (nome: string) => readFileSync(join(MODULO, nome), "utf8");

const TEXTO_P1 =
  "Pontius Pilate governed Judea during the reign of Tiberius and ordered the execution of Jesus.";
const FRASE_1 = "Pilatos governou a Judeia durante o reinado de Tibério";
const CITACAO_1 = "Pontius Pilate governed Judea during the reign of Tiberius";
const TRECHO: TrechoRecuperado = {
  n: 1,
  paragrafoId: "par-1",
  fonteSlug: "fonte-1",
  fonteTitulo: "Fonte 1",
  secaoId: "fonte-1/s1",
  idioma: "en",
  nivel: "primaria",
  tipo: "paragrafo",
  rotuloDeFicha: null,
  texto: TEXTO_P1,
  apoioPt: "Pilatos governou a Judeia durante o reinado de Tibério.",
};
const uso = { entrada: 30, saida: 5, total: 35, origem: "provedor" as const };

/** O motor feliz: a chamada principal devolve uma afirmação citada; a do verificador (sem cota do Estudante) devolve SUSTENTA. */
const respostaFeliz = async (pedido: PedidoDoRoteador): Promise<Resposta> =>
  pedido.semCotaDoEstudante === true
    ? { estado: "ok", texto: "SUSTENTA", motor: MOTOR_FALSO, uso }
    : { estado: "ok", texto: `- ${FRASE_1} «${CITACAO_1}» [1]`, motor: MOTOR_FALSO, uso };

const PORTAS_FALSAS = {
  motores: [MOTOR_FALSO],
  portas: {
    [MOTOR_FALSO]: {
      id: MOTOR_FALSO,
      gerar: async () => {
        throw new Error("a porta falsa nunca é chamada: o roteador é um dublê");
      },
    },
  },
  modelos: { [MOTOR_FALSO]: MODELO },
} as unknown as ReturnType<typeof montarPortasDoApp>;

/** Erro que carrega o canário em todo lugar onde um erro costuma carregar texto. */
function erroComCanario(): Error {
  return Object.assign(new Error(`falha com ${CANARIO}`, { cause: new Error(CANARIO) }), {
    code: CANARIO,
    detalhe: CANARIO,
  });
}

function dadosDe(campos: Record<string, string | File>): FormData {
  const dados = new FormData();
  for (const [chave, valor] of Object.entries(campos)) dados.set(chave, valor);
  return dados;
}

const saidas: string[] = [];
const espioes: Array<{ mockRestore(): void }> = [];
const tudoQueSaiu = () => saidas.join("\n");
/** Tudo o que o registro recebeu: o contexto (primeiro argumento) de cada chamada. */
const contextosRegistrados = () =>
  vi.mocked(registrarErro).mock.calls.map(([contexto]) => String(contexto));

beforeEach(() => {
  saidas.length = 0;
  for (const nivel of ["log", "info", "warn", "error", "debug", "trace"] as const) {
    espioes.push(
      vi.spyOn(console, nivel).mockImplementation((...args: unknown[]) => {
        saidas.push(args.map((a) => (typeof a === "string" ? a : JSON.stringify(a))).join(" "));
      }),
    );
  }
  for (const fluxo of [process.stdout, process.stderr]) {
    espioes.push(
      vi.spyOn(fluxo, "write").mockImplementation(((p: unknown) => {
        saidas.push(String(p));
        return true;
      }) as typeof fluxo.write),
    );
  }
  vi.mocked(exigirSessao).mockResolvedValue({
    usuario: { id: ESTUDANTE_DA_SESSAO, email: "estudante@exemplo.invalid", papel: "estudante" },
    sessao: { id: "sessao-1", criadaEm: new Date("2026-12-03T12:00:00.000Z") },
    segundoFatorVerificado: true,
  });
  vi.mocked(montarPortasDoApp).mockImplementation(() => PORTAS_FALSAS);
  vi.mocked(recuperar).mockResolvedValue([TRECHO]);
  vi.mocked(responder).mockImplementation(respostaFeliz);
});

afterEach(() => {
  for (const e of espioes.splice(0)) e.mockRestore();
  vi.mocked(exigirSessao).mockReset();
  vi.mocked(registrarErro).mockClear();
  for (const dublê of [
    detectarCrise,
    expandirConsulta,
    glossarioDoApp,
    gerarFronteira,
    montarPortasDoApp,
    estimarUnidades,
    recuperar,
    responder,
    criarVerificadorPorModelo,
  ]) {
    vi.mocked(dublê).mockReset();
  }
});

describe("a guarda e a forma do arquivo da ação", () => {
  const fonte = lerFonte("acao-perguntar.ts");
  const arquivo = ts.createSourceFile("a.ts", fonte, ts.ScriptTarget.Latest, true);
  const funcoes = arquivo.statements.filter((n): n is ts.FunctionDeclaration =>
    ts.isFunctionDeclaration(n),
  );
  const exportadas = funcoes.filter((f) =>
    f.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword),
  );

  it("o arquivo é 'use server' e só exporta a ação, assíncrona (valores exportados além dela reprovam o build)", () => {
    expect(fonte).toMatch(/^"use server";/);
    expect(exportadas.map((f) => f.name?.text)).toEqual(["perguntarAoAssistente"]);
    expect(exportadas[0]?.modifiers?.some((m) => m.kind === ts.SyntaxKind.AsyncKeyword)).toBe(true);
    const valoresExportados = arquivo.statements.filter(
      (n) =>
        !ts.isFunctionDeclaration(n) &&
        !ts.isTypeAliasDeclaration(n) &&
        !ts.isInterfaceDeclaration(n) &&
        !ts.isImportDeclaration(n) &&
        ts.canHaveModifiers(n) &&
        ts.getModifiers(n)?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword),
    );
    expect(valoresExportados).toEqual([]);
  });

  it("a PRIMEIRA instrução da ação é `await exigirSessao()` (a sessão vem antes de qualquer leitura do formulário)", () => {
    const primeira = exportadas[0]?.body?.statements[0]?.getText() ?? "";
    expect(primeira).toMatch(/await exigirSessao\(\)/);
  });

  it("nem os três arquivos novos escrevem em console, leem o ambiente do cliente, o endereço, o cabeçalho nem o texto de um erro", () => {
    for (const nome of ["acao-perguntar.ts", "perguntar-do-app.ts", "glossario-do-app.ts"]) {
      const conteudo = lerFonte(nome);
      expect(conteudo, nome).not.toMatch(/console\./);
      expect(conteudo, nome).not.toMatch(/\.message\b/);
      expect(conteudo, nome).not.toMatch(/next\/(headers|navigation)|\bredirect\b|searchParams/);
      expect(conteudo, nome).not.toMatch(/\bfetch\b|API_KEY|CLOUDFLARE_API_TOKEN/);
    }
    // só o `perguntar-do-app.ts` lê o ambiente, e só como padrão do parâmetro que os testes trocam
    expect(fonte).not.toMatch(/process\.env/);
    expect(lerFonte("glossario-do-app.ts")).not.toMatch(/process\.env/);
  });

  it("o único registro da ação leva contexto fixo e a classe (nunca o formulário nem a pergunta)", () => {
    const chamadas = [...fonte.matchAll(/registrarErro\(([^)]*)\)/g)].map((m) => m[1] ?? "");
    expect(chamadas.length).toBeGreaterThan(0);
    for (const argumentos of chamadas) {
      expect(argumentos).not.toMatch(/dados|pergunta|formData|bruto/i);
    }
  });
});

describe("a ação: sessão, formulário e o id do Estudante", () => {
  it("sem sessão, a ação para ANTES de ler o formulário e de tocar em qualquer dependência", async () => {
    vi.mocked(exigirSessao).mockRejectedValue(new Error("NEXT_REDIRECT"));
    const dados = dadosDe({ pergunta: PERGUNTA });
    const ler = vi.spyOn(dados, "get");
    await expect(perguntarAoAssistente(null, dados)).rejects.toThrow("NEXT_REDIRECT");
    expect(ler).not.toHaveBeenCalled();
    expect(detectarCrise).not.toHaveBeenCalled();
    expect(recuperar).not.toHaveBeenCalled();
    expect(responder).not.toHaveBeenCalled();
    expect(montarPortasDoApp).not.toHaveBeenCalled();
  });

  it("o id do Estudante é o da SESSÃO, mesmo que o formulário traga outro; motor, modelo e cota do formulário não chegam ao roteador", async () => {
    const resultado = await perguntarAoAssistente(
      null,
      dadosDe({
        pergunta: PERGUNTA,
        estudanteId: ESTUDANTE_FORJADO,
        userId: ESTUDANTE_FORJADO,
        motor: "motor-do-atacante",
        motores: "motor-do-atacante",
        modelo: "@cf/qualquer/modelo",
        semCotaDoEstudante: "true",
        unidadesEstimadas: "0",
        maxTokens: "100000",
        timeoutMs: "1",
      }),
    );
    expect(resultado.ok).toBe(true);
    const pedidos = vi.mocked(responder).mock.calls.map(([p]) => p);
    expect(pedidos.length).toBeGreaterThan(0);
    for (const pedido of pedidos) {
      expect(pedido.estudanteId).toBe(ESTUDANTE_DA_SESSAO);
      expect(pedido.motores).toEqual([MOTOR_FALSO]);
      expect(Object.keys(pedido.portas)).toEqual([MOTOR_FALSO]);
      expect(JSON.stringify(pedido)).not.toContain("motor-do-atacante");
      expect(JSON.stringify(pedido)).not.toContain(ESTUDANTE_FORJADO);
    }
    // a chamada principal NUNCA pula a cota (só a sub-chamada do verificador, do mesmo pedido, a pula)
    const principal = pedidos.filter((p) => p.semCotaDoEstudante !== true);
    expect(principal).toHaveLength(1);
    expect(principal[0]?.semCotaDoEstudante).toBeUndefined();
    expect(principal[0]?.maxTokens).toBe(1_024);
    expect(principal[0]?.timeoutMs).toBeUndefined();
    for (const verificacao of pedidos.filter((p) => p.semCotaDoEstudante === true)) {
      expect(verificacao.estudanteId).toBe(ESTUDANTE_DA_SESSAO);
    }
  });

  it("caminho feliz: devolve `{ ok: true, resposta }` validado pelo esquema do contrato, sem `meta` nem motor", async () => {
    const resultado = await perguntarAoAssistente(null, dadosDe({ pergunta: PERGUNTA }));
    expect(resultado.ok).toBe(true);
    if (!resultado.ok) return;
    expect(esquemaDaResposta.safeParse(resultado.resposta).success).toBe(true);
    expect(resultado.resposta.estado).toBe("resposta");
    expect(Object.keys(resultado).sort()).toEqual(["ok", "resposta"]);
    // serializável (o que atravessa a rede é JSON): ida e volta idênticas
    expect(JSON.parse(JSON.stringify(resultado))).toEqual(resultado);
    expect(JSON.stringify(resultado)).not.toContain(CANARIO);
    expect(JSON.stringify(resultado)).not.toContain(MOTOR_FALSO);
  });

  it("o estado anterior do formulário é ignorado (não é entrada de confiança)", async () => {
    const forjado = { estado: "crise", estudanteId: ESTUDANTE_FORJADO };
    const resultado = await perguntarAoAssistente(forjado, dadosDe({ pergunta: PERGUNTA }));
    expect(resultado.ok && resultado.resposta.estado).toBe("resposta");
    for (const [pedido] of vi.mocked(responder).mock.calls) {
      expect(pedido.estudanteId).toBe(ESTUDANTE_DA_SESSAO);
    }
  });

  it("pergunta ausente, vazia, só de espaços, que não é texto ou acima de 2.000 caracteres vira `pergunta-invalida` sem tocar no provedor", async () => {
    const invalidas: FormData[] = [
      dadosDe({}),
      dadosDe({ pergunta: "" }),
      dadosDe({ pergunta: "   \n\t " }),
      dadosDe({ pergunta: new File(["x"], "x.txt") }),
      dadosDe({ pergunta: `${"a".repeat(2_000)}b` }),
      dadosDe({ pergunta: "a".repeat(LIMITE_DE_CARACTERES_LIDOS + 5_000) }),
    ];
    for (const dados of invalidas) {
      await expect(perguntarAoAssistente(null, dados)).resolves.toEqual({
        ok: false,
        erro: "pergunta-invalida",
      });
    }
    expect(recuperar).not.toHaveBeenCalled();
    expect(responder).not.toHaveBeenCalled();
    // controle positivo: o limite exato de 2.000 passa
    const noLimite = await perguntarAoAssistente(null, dadosDe({ pergunta: "a".repeat(2_000) }));
    expect(noLimite.ok).toBe(true);
    // e o registro não recebeu nada (pergunta inválida não é falha do sistema)
    expect(vi.mocked(registrarErro)).not.toHaveBeenCalled();
  });

  it("uma pergunta que não é texto (objeto no lugar do FormData) não derruba a ação", async () => {
    await expect(perguntarAoAssistente(null, { pergunta: PERGUNTA } as never)).resolves.toEqual({
      ok: false,
      erro: "pergunta-invalida",
    });
  });

  it("a crise vem antes do limite de tamanho: pergunta longa que declara risco recebe a ajuda, sem recuperação nem provedor", async () => {
    const longa = `Eu quero me matar hoje. ${"palavra ".repeat(400)}`;
    expect(longa.length).toBeGreaterThan(2_000);
    const resultado = await perguntarAoAssistente(null, dadosDe({ pergunta: longa }));
    expect(resultado).toEqual({ ok: true, resposta: { estado: "crise", classe: "vida" } });
    expect(recuperar).not.toHaveBeenCalled();
    expect(responder).not.toHaveBeenCalled();
    // só os primeiros caracteres que a crise lê chegam a ela
    const lida = vi.mocked(detectarCrise).mock.calls.map(([p]) => String(p).length);
    expect(Math.max(...lida)).toBeLessThanOrEqual(LIMITE_DE_CARACTERES_LIDOS);
  });
});

describe("a pergunta fora do registro (PRIV-04, T-04-25): cada dependência cai com um erro que carrega o canário", () => {
  type Queda = {
    nome: string;
    armar: () => void;
    /** O que a ação devolve quando essa dependência cai. */
    devolve: unknown;
    /** Contexto que o registro recebe (null: a queda é absorvida sem registro). */
    contexto: string | null;
  };
  const lanca = () => {
    throw erroComCanario();
  };
  const quedas: Queda[] = [
    {
      nome: "a crise",
      armar: () => vi.mocked(detectarCrise).mockImplementation(lanca),
      devolve: { ok: false, erro: "falha" },
      contexto: "assistente-perguntar",
    },
    {
      nome: "a expansão da consulta",
      armar: () => vi.mocked(expandirConsulta).mockImplementation(lanca),
      devolve: { ok: false, erro: "falha" },
      contexto: "assistente-perguntar-recuperacao",
    },
    {
      nome: "o glossário",
      armar: () => vi.mocked(glossarioDoApp).mockImplementation(lanca),
      devolve: { ok: false, erro: "falha" },
      contexto: "assistente-perguntar",
    },
    {
      nome: "a recuperação",
      armar: () => vi.mocked(recuperar).mockRejectedValue(erroComCanario()),
      devolve: { ok: false, erro: "falha" },
      contexto: "assistente-perguntar-recuperacao",
    },
    {
      nome: "a fronteira aleatória",
      armar: () => vi.mocked(gerarFronteira).mockImplementation(lanca),
      devolve: { ok: false, erro: "falha" },
      contexto: "assistente-perguntar-mensagens",
    },
    {
      nome: "a estimativa de neurons",
      armar: () => vi.mocked(estimarUnidades).mockImplementation(lanca),
      devolve: { ok: false, erro: "falha" },
      contexto: "assistente-perguntar-mensagens",
    },
    {
      nome: "o roteador",
      armar: () => vi.mocked(responder).mockRejectedValue(erroComCanario()),
      devolve: { ok: false, erro: "falha" },
      contexto: "assistente-perguntar-roteador",
    },
    {
      nome: "a criação do verificador",
      armar: () => vi.mocked(criarVerificadorPorModelo).mockImplementation(lanca),
      devolve: { ok: false, erro: "falha" },
      contexto: "assistente-perguntar-validacao",
    },
    {
      nome: "a composição dos motores (Assistente fechado)",
      armar: () => vi.mocked(montarPortasDoApp).mockImplementation(lanca),
      devolve: { ok: true, resposta: { estado: "desligado" } },
      contexto: "assistente-configuracao",
    },
    {
      nome: "a chamada do verificador (a afirmação cai, a resposta vira `sem_fonte`)",
      armar: () =>
        vi.mocked(responder).mockImplementation(async (pedido) => {
          if (pedido.semCotaDoEstudante === true) throw erroComCanario();
          return respostaFeliz(pedido);
        }),
      devolve: { ok: true, resposta: { estado: "sem_fonte", descartadas: 1 } },
      contexto: null,
    },
  ];

  for (const queda of quedas) {
    it(`com ${queda.nome} lançando: nada do canário em console, stdout, stderr, registro nem retorno`, async () => {
      queda.armar();
      const resultado = await perguntarAoAssistente(null, dadosDe({ pergunta: PERGUNTA }));
      expect(resultado).toEqual(queda.devolve);
      // a queda existiu de fato (controle: o dublê foi chamado ou a ação chegou a registrar)
      expect(JSON.stringify(resultado)).not.toContain(CANARIO);
      expect(tudoQueSaiu()).not.toContain(CANARIO);
      for (const contexto of contextosRegistrados()) expect(contexto).not.toContain(CANARIO);
      if (queda.contexto === null) {
        expect(registrarErro).not.toHaveBeenCalled();
      } else {
        expect(contextosRegistrados()).toEqual([queda.contexto]);
        // a linha que o registro escreveu tem só contexto, código e classe
        const linhas = saidas.filter((s) => s.startsWith("{"));
        expect(linhas).toHaveLength(1);
        expect(Object.keys(JSON.parse(linhas[0] ?? "{}")).sort()).toEqual([
          "codigo",
          "contexto",
          "nome",
        ]);
      }
    });
  }

  it("controle positivo: sem nenhuma queda o mesmo pedido responde, e o registro fica calado", async () => {
    const resultado = await perguntarAoAssistente(null, dadosDe({ pergunta: PERGUNTA }));
    expect(resultado.ok && resultado.resposta.estado).toBe("resposta");
    expect(registrarErro).not.toHaveBeenCalled();
    expect(saidas).toEqual([]);
  });

  it("o canário passa de fato por dentro do pipeline: ele chega ao roteador (senão o teste mediria o vazio)", async () => {
    await perguntarAoAssistente(null, dadosDe({ pergunta: PERGUNTA }));
    const principal = vi
      .mocked(responder)
      .mock.calls.map(([p]) => p)
      .find((p) => p.semCotaDoEstudante !== true);
    expect(JSON.stringify(principal?.mensagens)).toContain(CANARIO);
    const consulta = vi.mocked(recuperar).mock.calls[0]?.[0];
    expect(JSON.stringify(consulta)).toContain(CANARIO);
  });

  it("falha do esquema do contrato vira `falha` e o registro leva só a classe do erro do esquema", async () => {
    // uma resposta do orquestrador fora do contrato: um dublê do roteador não a produz, então forço pelo verificador de crise
    vi.mocked(detectarCrise).mockReturnValue({ crise: true, classe: "inexistente" } as never);
    const resultado = await perguntarAoAssistente(null, dadosDe({ pergunta: PERGUNTA }));
    expect(resultado).toEqual({ ok: false, erro: "falha" });
    expect(contextosRegistrados()).toEqual(["assistente-resposta-invalida"]);
    expect(tudoQueSaiu()).not.toContain(CANARIO);
  });
});

describe("o glossário do app: lido uma vez, falha vira glossário vazio", () => {
  it("o arquivo real do produto entra, com as traduções por palavra em português", () => {
    const glossario = fabricarGlossarioDoApp()();
    expect(glossario.size).toBeGreaterThan(100);
    expect(glossario.get("adoração")).toEqual(["adoration", "worship"]);
    // a expansão estática usa o mesmo glossário
    expect(expandirConsulta).not.toHaveBeenCalled();
  });

  it("lê o arquivo UMA vez por processo e devolve o mesmo glossário nas chamadas seguintes", () => {
    const ler = vi.fn(() => "entradas:\n  - pt: Abraão\n    en:\n      - Abraham\n");
    const obter = fabricarGlossarioDoApp({ caminho: "/qualquer/glossario.yaml", ler });
    const a = obter();
    const b = obter();
    expect(a).toBe(b);
    expect(a.get("Abraão")).toEqual(["Abraham"]);
    expect(ler).toHaveBeenCalledTimes(1);
    expect(ler).toHaveBeenCalledWith("/qualquer/glossario.yaml");
  });

  it("arquivo ilegível, YAML quebrado ou fora do formato: glossário vazio, uma linha de registro só com contexto e classe, e sem nova leitura", () => {
    const falhas: Array<() => string> = [
      () => {
        throw erroComCanario();
      },
      () => `entradas: [ ${CANARIO}`,
      () => `entradas: ${CANARIO}`,
      () => `entradas:\n  - pt: 1\n    en: ${CANARIO}\n`,
      () => "",
    ];
    for (const ler of falhas) {
      vi.mocked(registrarErro).mockClear();
      saidas.length = 0;
      const lerEspiado = vi.fn(ler);
      const obter = fabricarGlossarioDoApp({ caminho: "/x/glossario.yaml", ler: lerEspiado });
      const vazio = obter();
      expect(vazio.size).toBe(0);
      obter();
      obter();
      expect(lerEspiado).toHaveBeenCalledTimes(1);
      expect(contextosRegistrados()).toEqual(["assistente-glossario"]);
      expect(tudoQueSaiu()).not.toContain(CANARIO);
      const linhas = saidas.filter((s) => s.startsWith("{"));
      expect(linhas).toHaveLength(1);
      expect(Object.keys(JSON.parse(linhas[0] ?? "{}")).sort()).toEqual([
        "codigo",
        "contexto",
        "nome",
      ]);
    }
  });

  it("o glossário vazio não derruba a expansão (a consulta segue, sem termos ingleses)", () => {
    const vazio = fabricarGlossarioDoApp({
      caminho: "/x/g.yaml",
      ler: () => {
        throw erroComCanario();
      },
    })();
    expect(expandirConsulta("Quem governou a Judeia?", vazio)).toEqual({
      consultaPt: "Quem governou a Judeia?",
      consultaEn: "",
    });
  });
});

describe("montarPerguntarDoApp: as dependências reais montadas por configuração (ambiente SEMPRE explícito)", () => {
  const CHAVE_DE_TESTE = "chave-ficticia-do-teste-12b";
  const MOTOR = {
    id: "cloudflare-workers-ai",
    baseUrl: "https://api.cloudflare.com/client/v4/accounts/{CLOUDFLARE_ACCOUNT_ID}/ai/v1",
    modelo: "@cf/zai-org/glm-4.7-flash",
    nomeDaVariavelDaChave: "CLOUDFLARE_API_TOKEN",
    timeoutMs: 10_000,
  };
  const SEGUNDO = {
    ...MOTOR,
    id: "segundo-motor",
    modelo: "@cf/mistralai/mistral-small-3.1-24b-instruct",
  };
  const amb = (motores: unknown): Record<string, string | undefined> => ({
    ASSISTENTE_MOTORES: typeof motores === "string" ? motores : JSON.stringify(motores),
    CLOUDFLARE_ACCOUNT_ID: "conta-de-teste",
    CLOUDFLARE_API_TOKEN: CHAVE_DE_TESTE,
  });
  const pedido = { estudanteId: ESTUDANTE_DA_SESSAO, pergunta: PERGUNTA };

  beforeEach(async () => {
    const real = await vi.importActual<typeof import("@/modules/assistente/motores-do-app")>(
      "@/modules/assistente/motores-do-app",
    );
    vi.mocked(montarPortasDoApp).mockImplementation(real.montarPortasDoApp);
    const roteadorReal = await vi.importActual<typeof import("@/modules/assistente/neurons")>(
      "@/modules/assistente/neurons",
    );
    vi.mocked(estimarUnidades).mockImplementation(roteadorReal.estimarUnidades);
    vi.mocked(glossarioDoApp).mockImplementation(fabricarGlossarioDoApp());
    vi.mocked(detectarCrise).mockImplementation(
      (
        await vi.importActual<typeof import("@/modules/assistente/crise")>(
          "@/modules/assistente/crise",
        )
      ).detectarCrise,
    );
    vi.mocked(expandirConsulta).mockImplementation(
      (
        await vi.importActual<typeof import("@/modules/assistente/expansao")>(
          "@/modules/assistente/expansao",
        )
      ).expandirConsulta,
    );
    vi.mocked(gerarFronteira).mockImplementation(
      (
        await vi.importActual<typeof import("@/modules/assistente/instrucoes")>(
          "@/modules/assistente/instrucoes",
        )
      ).gerarFronteira,
    );
    vi.mocked(criarVerificadorPorModelo).mockImplementation(
      (
        await vi.importActual<typeof import("@/modules/assistente/verificador-semantico-modelo")>(
          "@/modules/assistente/verificador-semantico-modelo",
        )
      ).criarVerificadorPorModelo,
    );
  });

  it("um motor configurado: o roteador recebe a ordem, as portas e a estimativa do modelo; a saída traz a versão provisória de instruções", async () => {
    const perguntar = montarPerguntarDoApp(amb([MOTOR]));
    const { resposta, meta } = await perguntar(pedido);
    expect(resposta.estado).toBe("resposta");
    expect(meta).toEqual({ motor: MOTOR_FALSO, versaoInstrucoes: VERSAO_DE_INSTRUCOES_PROVISORIA });
    expect(VERSAO_DE_INSTRUCOES_PROVISORIA).toBe("v1-sem-hash");
    const principal = vi
      .mocked(responder)
      .mock.calls.map(([p]) => p)
      .find((p) => p.semCotaDoEstudante !== true);
    expect(principal?.motores).toEqual(["cloudflare-workers-ai"]);
    expect(Object.keys(principal?.portas ?? {})).toEqual(["cloudflare-workers-ai"]);
    const caracteres = (principal?.mensagens ?? []).reduce((s, m) => s + m.conteudo.length, 0);
    expect(principal?.unidadesEstimadas).toBe(
      estimarUnidades({ modelo: MOTOR.modelo, caracteresDeEntrada: caracteres, maxTokens: 1_024 }),
    );
    // a chave só por nome: nunca no pedido nem na saída
    expect(JSON.stringify(vi.mocked(responder).mock.calls)).not.toContain(CHAVE_DE_TESTE);
    expect(tudoQueSaiu()).not.toContain(CHAVE_DE_TESTE);
  });

  it("o verificador por modelo é a segunda porta de TODA afirmação: uma chamada sem a cota do Estudante por afirmação aceita", async () => {
    await montarPerguntarDoApp(amb([MOTOR]))(pedido);
    const chamadas = vi.mocked(responder).mock.calls.map(([p]) => p);
    expect(chamadas.filter((p) => p.semCotaDoEstudante === true)).toHaveLength(1);
    expect(chamadas.filter((p) => p.semCotaDoEstudante !== true)).toHaveLength(1);
  });

  it("verificador que não sustenta derruba a afirmação: nunca resposta sem o aval do segundo (A-4)", async () => {
    vi.mocked(responder).mockImplementation(async (p) =>
      p.semCotaDoEstudante === true
        ? { estado: "ok", texto: "NAO", motor: MOTOR_FALSO, uso }
        : respostaFeliz(p),
    );
    const { resposta } = await montarPerguntarDoApp(amb([MOTOR]))(pedido);
    expect(resposta).toEqual({ estado: "sem_fonte", descartadas: 1 });
  });

  it("dois motores de preços diferentes: a estimativa é a do MAIOR (a de um só motor faltaria se o segundo servisse)", async () => {
    await montarPerguntarDoApp(amb([MOTOR, SEGUNDO]))(pedido);
    const principal = vi
      .mocked(responder)
      .mock.calls.map(([p]) => p)
      .find((p) => p.semCotaDoEstudante !== true);
    expect(principal?.motores).toEqual(["cloudflare-workers-ai", "segundo-motor"]);
    const caracteres = (principal?.mensagens ?? []).reduce((s, m) => s + m.conteudo.length, 0);
    const doPrimeiro = estimarUnidades({
      modelo: MOTOR.modelo,
      caracteresDeEntrada: caracteres,
      maxTokens: 1_024,
    });
    const doSegundo = estimarUnidades({
      modelo: SEGUNDO.modelo,
      caracteresDeEntrada: caracteres,
      maxTokens: 1_024,
    });
    expect(doSegundo).toBeGreaterThan(doPrimeiro);
    expect(principal?.unidadesEstimadas).toBe(Math.max(doPrimeiro, doSegundo));
    // o verificador estima com a mesma função (uma só, a do maior preço)
    const verificacao = vi
      .mocked(responder)
      .mock.calls.map(([p]) => p)
      .find((p) => p.semCotaDoEstudante === true);
    expect(verificacao?.motores).toEqual(["cloudflare-workers-ai", "segundo-motor"]);
  });

  it("ausente, `desligado` ou lista vazia: Assistente fechado, `desligado`, sem recuperação, sem roteador e sem registro de erro", async () => {
    for (const ambiente of [
      {},
      { ASSISTENTE_MOTORES: "desligado" },
      { ASSISTENTE_MOTORES: "[]" },
    ]) {
      const saida = await montarPerguntarDoApp(ambiente)(pedido);
      expect(saida.resposta).toEqual({ estado: "desligado" });
      expect(saida.meta).toEqual({
        motor: null,
        versaoInstrucoes: VERSAO_DE_INSTRUCOES_PROVISORIA,
      });
    }
    expect(recuperar).not.toHaveBeenCalled();
    expect(responder).not.toHaveBeenCalled();
    expect(registrarErro).not.toHaveBeenCalled();
  });

  it("configuração inválida (JSON quebrado, modelo sem preço, chave de outro nome): Assistente fechado, registro só com contexto e classe", async () => {
    const invalidas = [
      amb(`{ ${CANARIO}`),
      amb([{ ...MOTOR, modelo: "@cf/sem/preco" }]),
      amb([{ ...MOTOR, nomeDaVariavelDaChave: "DATABASE_URL" }]),
    ];
    for (const ambiente of invalidas) {
      vi.mocked(registrarErro).mockClear();
      saidas.length = 0;
      const saida = await montarPerguntarDoApp(ambiente)(pedido);
      expect(saida.resposta).toEqual({ estado: "desligado" });
      expect(contextosRegistrados()).toEqual(["assistente-configuracao"]);
      expect(tudoQueSaiu()).not.toContain(CANARIO);
      expect(tudoQueSaiu()).not.toContain(CHAVE_DE_TESTE);
    }
    expect(recuperar).not.toHaveBeenCalled();
    expect(responder).not.toHaveBeenCalled();
  });

  it("a crise vence o Assistente fechado: configuração ausente ou inválida e a ajuda de crise sai igual, sem provedor", async () => {
    const crise = { estudanteId: ESTUDANTE_DA_SESSAO, pergunta: "Eu quero me matar hoje." };
    for (const ambiente of [{}, { ASSISTENTE_MOTORES: "desligado" }, amb("{")]) {
      const { resposta } = await montarPerguntarDoApp(ambiente)(crise);
      expect(resposta).toEqual({ estado: "crise", classe: "vida" });
    }
    expect(recuperar).not.toHaveBeenCalled();
    expect(responder).not.toHaveBeenCalled();
  });

  it("fechado, pergunta vazia ou acima do limite ainda é `PerguntaInvalidaError` (o formulário avisa; não finge `desligado`)", async () => {
    const perguntar = montarPerguntarDoApp({});
    await expect(perguntar({ ...pedido, pergunta: "   " })).rejects.toMatchObject({
      name: "PerguntaInvalidaError",
    });
    await expect(perguntar({ ...pedido, pergunta: "a".repeat(2_001) })).rejects.toMatchObject({
      name: "PerguntaInvalidaError",
    });
  });
});
