import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import type { z } from "zod";
import {
  type AfirmacaoExibida,
  type CitacaoExibida,
  type DivergenciaExibida,
  ESTADOS_DO_ASSISTENTE,
  type EstadoDoAssistente,
  esquemaDaAfirmacao,
  esquemaDaCitacao,
  esquemaDaDivergencia,
  esquemaDaMetaDoPedido,
  esquemaDaResposta,
  exaustivo,
  type RespostaDoAssistente,
} from "@/modules/assistente/contrato";
import type { TrechoRecuperado } from "@/modules/assistente/recuperacao";

// Contrato da resposta do Assistente (plano 04-05a, ASST-01, pesquisa Seção C): a união fechada de estados que a
// tela e o histórico consomem. Este teste foi escrito ANTES do contrato e viu-o reprovar (módulo inexistente).
// Provas: os nove estados na ordem da pesquisa; o esquema zod estrito de cada um (estado desconhecido, campo
// faltando e campo extra reprova); a Citação só com os dez campos do banco, NENHUM do texto do modelo (D-25,
// T-04-126); `exaustivo` lança em tempo de execução e só compila com `never`; e o arquivo do contrato não importa
// nada de rede, banco nem ambiente (o import de `./recuperacao` é só de tipo, apagado na compilação).
// Fixtures: frases genéricas escritas para o teste; nenhum texto de pergunta real do Estudante.

/** Igualdade exata de tipos: compila como `true` só quando A e B são o mesmo tipo (nem mais, nem menos largo). */
type Iguais<A, B> =
  (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;

// Provas de tipo: o inicializador é o literal `true` (a anotação, apagada na transpilação, é que prova). Se o
// esquema passar a divergir do tipo declarado, a anotação deixa de aceitar `true` e o tsc reprova (G1).
const O_ESQUEMA_E_A_UNIAO: Iguais<z.infer<typeof esquemaDaResposta>, RespostaDoAssistente> = true;
const O_ESQUEMA_E_A_CITACAO: Iguais<z.infer<typeof esquemaDaCitacao>, CitacaoExibida> = true;
const A_UNIAO_E_OS_NOVE_ESTADOS: Iguais<RespostaDoAssistente["estado"], EstadoDoAssistente> = true;
const O_PARAMETRO_DE_EXAUSTIVO_E_NEVER: Iguais<Parameters<typeof exaustivo>[0], never> = true;

const CITACAO: CitacaoExibida = {
  n: 1,
  paragrafoId: "00000000-0000-0000-0000-000000000001",
  fonteSlug: "fonte-generica-de-teste",
  fonteTitulo: "Fonte genérica escrita para o teste",
  secaoId: null,
  idioma: "en",
  nivel: "primaria",
  tipo: "paragrafo",
  rotuloDeFicha: null,
  texto: "Trecho de Fonte genérico escrito para o teste.",
};

/** O `TrechoRecuperado` inteiro, como vem do banco: os dez campos exibidos MAIS o `apoioPt` do validador. */
const TRECHO: TrechoRecuperado = {
  ...CITACAO,
  apoioPt: "Resumo em português genérico escrito para o teste.",
};

const AFIRMACAO: AfirmacaoExibida = {
  texto: "Afirmação genérica escrita para o teste.",
  citacoes: [CITACAO],
};

const DIVERGENCIA: DivergenciaExibida = {
  estudoId: "00000000-0000-0000-0000-000000000002",
  tema: "tema genérico de teste",
  leituras: [
    { tradicao: "catolica", resumo: "Leitura genérica escrita para o teste." },
    { tradicao: "protestante", resumo: "Leitura genérica escrita para o teste." },
  ],
};

const RESPOSTAS_VALIDAS: { rotulo: string; valor: RespostaDoAssistente }[] = [
  { rotulo: "consentimento com versão", valor: { estado: "consentimento", versao: "2026-12-03" } },
  { rotulo: "crise de classe vida", valor: { estado: "crise", classe: "vida" } },
  { rotulo: "crise de classe abuso", valor: { estado: "crise", classe: "abuso" } },
  { rotulo: "desligado sem campo", valor: { estado: "desligado" } },
  {
    rotulo: "cota do Estudante no limite",
    valor: { estado: "cota_do_estudante", usadas: 10, limite: 10, voltaEm: "2026-12-04T03:00:00Z" },
  },
  { rotulo: "ocupado sem campo", valor: { estado: "ocupado" } },
  {
    rotulo: "indisponivel com hora de volta",
    valor: { estado: "indisponivel", motivo: "cota_do_provedor", voltaEm: "2026-12-04T00:00:00Z" },
  },
  {
    rotulo: "indisponivel sem hora de volta",
    valor: { estado: "indisponivel", motivo: "motor", voltaEm: null },
  },
  { rotulo: "sem_fonte com descartadas", valor: { estado: "sem_fonte", descartadas: 2 } },
  {
    rotulo: "pessoal com afirmações e Divergências",
    valor: {
      estado: "pessoal",
      afirmacoes: [AFIRMACAO],
      descartadas: 1,
      divergencias: [DIVERGENCIA],
      semLeituraConfessional: false,
    },
  },
  {
    rotulo: "pessoal sem Leitura confessional",
    valor: {
      estado: "pessoal",
      afirmacoes: [],
      descartadas: 3,
      divergencias: [],
      semLeituraConfessional: true,
    },
  },
  {
    rotulo: "resposta com afirmações",
    valor: { estado: "resposta", afirmacoes: [AFIRMACAO, AFIRMACAO], descartadas: 0 },
  },
];

describe("contrato: os nove estados", () => {
  it("ESTADOS_DO_ASSISTENTE tem exatamente os nove valores, na ordem da pesquisa (Seção C)", () => {
    expect([...ESTADOS_DO_ASSISTENTE]).toEqual([
      "consentimento",
      "crise",
      "desligado",
      "cota_do_estudante",
      "ocupado",
      "indisponivel",
      "sem_fonte",
      "pessoal",
      "resposta",
    ]);
  });

  it("a união declarada discrimina exatamente pelos nove estados (prova de tipo)", () => {
    expect(A_UNIAO_E_OS_NOVE_ESTADOS).toBe(true);
  });

  it("a saída do esquema é exatamente a união declarada; a Citação, exatamente o tipo (prova de tipo)", () => {
    expect(O_ESQUEMA_E_A_UNIAO).toBe(true);
    expect(O_ESQUEMA_E_A_CITACAO).toBe(true);
  });

  it("cada estado válido passa no esquema da união", () => {
    for (const { rotulo, valor } of RESPOSTAS_VALIDAS) {
      const lido = esquemaDaResposta.safeParse(valor);
      expect(lido.success, rotulo).toBe(true);
    }
  });
});

describe("contrato: esquema estrito (estado desconhecido, campo faltando, campo extra)", () => {
  it("estado desconhecido reprova, inclusive o `ok` do roteador, que a tela nunca recebe", () => {
    expect(esquemaDaResposta.safeParse({}).success).toBe(false);
    expect(esquemaDaResposta.safeParse({ estado: "qualquer" }).success).toBe(false);
    expect(esquemaDaResposta.safeParse({ estado: "ok" }).success).toBe(false);
    expect(
      esquemaDaResposta.safeParse({
        estado: "ok",
        texto: "texto do roteador",
        motor: "motor-de-teste",
        uso: { entrada: 1, saida: 1, total: 2, origem: "estimado" },
      }).success,
    ).toBe(false);
  });

  it("campo faltando reprova em cada estado que leva campo", () => {
    const sem: { rotulo: string; valor: unknown }[] = [
      { rotulo: "consentimento sem versao", valor: { estado: "consentimento" } },
      { rotulo: "crise sem classe", valor: { estado: "crise" } },
      {
        rotulo: "cota sem usadas",
        valor: { estado: "cota_do_estudante", limite: 10, voltaEm: "2026-12-04T03:00:00Z" },
      },
      {
        rotulo: "cota sem limite",
        valor: { estado: "cota_do_estudante", usadas: 10, voltaEm: "2026-12-04T03:00:00Z" },
      },
      {
        rotulo: "cota sem voltaEm",
        valor: { estado: "cota_do_estudante", usadas: 10, limite: 10 },
      },
      { rotulo: "indisponivel sem motivo", valor: { estado: "indisponivel", voltaEm: null } },
      { rotulo: "indisponivel sem voltaEm", valor: { estado: "indisponivel", motivo: "motor" } },
      { rotulo: "sem_fonte sem descartadas", valor: { estado: "sem_fonte" } },
      { rotulo: "resposta sem afirmacoes", valor: { estado: "resposta", descartadas: 0 } },
      { rotulo: "resposta sem descartadas", valor: { estado: "resposta", afirmacoes: [] } },
      {
        rotulo: "pessoal sem divergencias",
        valor: { estado: "pessoal", afirmacoes: [], descartadas: 0, semLeituraConfessional: true },
      },
      {
        rotulo: "pessoal sem semLeituraConfessional",
        valor: { estado: "pessoal", afirmacoes: [], descartadas: 0, divergencias: [] },
      },
      {
        rotulo: "afirmacao sem citacoes",
        valor: { estado: "resposta", descartadas: 0, afirmacoes: [{ texto: "x" }] },
      },
    ];
    for (const { rotulo, valor } of sem) {
      expect(esquemaDaResposta.safeParse(valor).success, rotulo).toBe(false);
    }
  });

  it("campo extra reprova em TODOS os nove estados", () => {
    for (const { rotulo, valor } of RESPOSTAS_VALIDAS) {
      const comExtra = { ...valor, extra: 1 };
      expect(esquemaDaResposta.safeParse(comExtra).success, rotulo).toBe(false);
    }
    expect(esquemaDaResposta.safeParse({ estado: "desligado", texto: "sobrou" }).success).toBe(
      false,
    );
    expect(esquemaDaResposta.safeParse({ estado: "ocupado", motivo: "motor" }).success).toBe(false);
  });

  it("valor fora do formato reprova: enum, contagem e instante ISO", () => {
    const invalidos: { rotulo: string; valor: unknown }[] = [
      { rotulo: "classe de crise fora da união", valor: { estado: "crise", classe: "outra" } },
      { rotulo: "classe de crise não string", valor: { estado: "crise", classe: 1 } },
      {
        rotulo: "motivo de indisponivel fora da união",
        valor: { estado: "indisponivel", motivo: "outro", voltaEm: null },
      },
      {
        rotulo: "voltaEm da cota não é instante ISO",
        valor: { estado: "cota_do_estudante", usadas: 1, limite: 10, voltaEm: "amanhã" },
      },
      {
        rotulo: "voltaEm da cota com fuso aceito só na forma Z",
        valor: {
          estado: "cota_do_estudante",
          usadas: 1,
          limite: 10,
          voltaEm: "2026-12-04T00:00:00-03:00",
        },
      },
      {
        rotulo: "voltaEm de indisponivel não é ISO nem nulo",
        valor: { estado: "indisponivel", motivo: "motor", voltaEm: 21 },
      },
      {
        rotulo: "usadas negativa",
        valor: {
          estado: "cota_do_estudante",
          usadas: -1,
          limite: 10,
          voltaEm: "2026-12-04T03:00:00Z",
        },
      },
      {
        rotulo: "limite fracionário",
        valor: {
          estado: "cota_do_estudante",
          usadas: 1,
          limite: 10.5,
          voltaEm: "2026-12-04T03:00:00Z",
        },
      },
      { rotulo: "descartadas negativa", valor: { estado: "sem_fonte", descartadas: -1 } },
      {
        rotulo: "semLeituraConfessional não booleano",
        valor: {
          estado: "pessoal",
          afirmacoes: [],
          descartadas: 0,
          divergencias: [],
          semLeituraConfessional: "sim",
        },
      },
      {
        rotulo: "tradição fora da união",
        valor: {
          estado: "pessoal",
          afirmacoes: [],
          descartadas: 0,
          semLeituraConfessional: false,
          divergencias: [
            { estudoId: "e", tema: "t", leituras: [{ tradicao: "evangelica", resumo: "r" }] },
          ],
        },
      },
      {
        rotulo: "nível fora da união do Acervo",
        valor: {
          estado: "resposta",
          descartadas: 0,
          afirmacoes: [{ texto: "t", citacoes: [{ ...CITACAO, nivel: "secundaria" }] }],
        },
      },
      {
        rotulo: "tipo de trecho fora da união",
        valor: {
          estado: "resposta",
          descartadas: 0,
          afirmacoes: [{ texto: "t", citacoes: [{ ...CITACAO, tipo: "secao" }] }],
        },
      },
      {
        rotulo: "rótulo de ficha fora da união (só verificada é exibível)",
        valor: {
          estado: "resposta",
          descartadas: 0,
          afirmacoes: [
            { texto: "t", citacoes: [{ ...CITACAO, rotuloDeFicha: "revisada-por-ia" }] },
          ],
        },
      },
    ];
    for (const { rotulo, valor } of invalidos) {
      expect(esquemaDaResposta.safeParse(valor).success, rotulo).toBe(false);
    }
  });
});

describe("contrato: a Citação só tem campo do banco", () => {
  it("o esquema da Citação tem exatamente os dez campos que a tela mostra", () => {
    expect(Object.keys(esquemaDaCitacao.shape).sort()).toEqual(
      [
        "n",
        "paragrafoId",
        "fonteSlug",
        "fonteTitulo",
        "secaoId",
        "idioma",
        "nivel",
        "tipo",
        "rotuloDeFicha",
        "texto",
      ].sort(),
    );
  });

  it("qualquer campo da Citação faltando reprova, um por um", () => {
    for (const campo of Object.keys(CITACAO)) {
      const semOCampo: Record<string, unknown> = { ...CITACAO };
      delete semOCampo[campo];
      expect(esquemaDaCitacao.safeParse(semOCampo).success, `sem ${campo}`).toBe(false);
    }
  });

  it("campo extra na Citação reprova — nem título, nem URL, nem página vinda do texto do modelo", () => {
    expect(
      esquemaDaCitacao.safeParse({ ...CITACAO, titulo: "título que o modelo citou" }).success,
    ).toBe(false);
    expect(esquemaDaCitacao.safeParse({ ...CITACAO, url: "https://exemplo.invalid" }).success).toBe(
      false,
    );
    expect(esquemaDaCitacao.safeParse({ ...CITACAO, pagina: 12 }).success).toBe(false);
    expect(
      esquemaDaResposta.safeParse({
        estado: "resposta",
        descartadas: 0,
        afirmacoes: [{ texto: "t", citacoes: [{ ...CITACAO, titulo: "x" }] }],
      }).success,
    ).toBe(false);
  });

  it("o TrechoRecuperado inteiro reprova (apoioPt é do validador); sem apoioPt, passa", () => {
    expect(esquemaDaCitacao.safeParse(TRECHO).success).toBe(false);
    const { apoioPt, ...citaDaTela } = TRECHO;
    expect(apoioPt).toBe("Resumo em português genérico escrito para o teste.");
    expect(esquemaDaCitacao.safeParse(citaDaTela).success).toBe(true);
  });

  it("a Afirmacao e a Divergência também são estritas", () => {
    expect(esquemaDaAfirmacao.safeParse(AFIRMACAO).success).toBe(true);
    expect(esquemaDaAfirmacao.safeParse({ ...AFIRMACAO, extra: 1 }).success).toBe(false);
    expect(esquemaDaDivergencia.safeParse(DIVERGENCIA).success).toBe(true);
    expect(esquemaDaDivergencia.safeParse({ ...DIVERGENCIA, extra: 1 }).success).toBe(false);
    expect(
      esquemaDaDivergencia.safeParse({
        ...DIVERGENCIA,
        leituras: [{ tradicao: "outra", resumo: "Leitura genérica." }],
      }).success,
    ).toBe(false);
  });
});

describe("contrato: MetaDoPedido", () => {
  const RECUPERACAO = { bracosUsados: ["lexical", "vetor"], vetorIndisponivel: false };
  it("motor pode ser nulo ou o nome do motor; campo extra e campo faltando reprova", () => {
    expect(
      esquemaDaMetaDoPedido.safeParse({
        motor: "@cf/zai-org/glm-4.7-flash",
        versaoInstrucoes: "abc123",
        ...RECUPERACAO,
      }).success,
    ).toBe(true);
    expect(
      esquemaDaMetaDoPedido.safeParse({
        motor: null,
        versaoInstrucoes: "abc123",
        ...RECUPERACAO,
      }).success,
    ).toBe(true);
    expect(
      esquemaDaMetaDoPedido.safeParse({
        motor: "m",
        versaoInstrucoes: "abc123",
        ...RECUPERACAO,
        extra: 1,
      }).success,
    ).toBe(false);
    expect(esquemaDaMetaDoPedido.safeParse({ motor: "m" }).success).toBe(false);
    expect(
      esquemaDaMetaDoPedido.safeParse({ motor: 1, versaoInstrucoes: "abc123", ...RECUPERACAO })
        .success,
    ).toBe(false);
  });

  it("os campos da recuperação (plano 04-26a) são obrigatórios e fechados: braço fora da lista, vetor não booleano e ausência reprovam", () => {
    const base = { motor: null, versaoInstrucoes: "abc123" };
    expect(esquemaDaMetaDoPedido.safeParse({ ...base, ...RECUPERACAO }).success).toBe(true);
    expect(
      esquemaDaMetaDoPedido.safeParse({ ...base, bracosUsados: [], vetorIndisponivel: true })
        .success,
    ).toBe(true);
    expect(esquemaDaMetaDoPedido.safeParse(base).success).toBe(false);
    expect(esquemaDaMetaDoPedido.safeParse({ ...base, vetorIndisponivel: false }).success).toBe(
      false,
    );
    expect(esquemaDaMetaDoPedido.safeParse({ ...base, bracosUsados: [] }).success).toBe(false);
    expect(
      esquemaDaMetaDoPedido.safeParse({ ...base, ...RECUPERACAO, bracosUsados: ["texto"] }).success,
    ).toBe(false);
    expect(
      esquemaDaMetaDoPedido.safeParse({ ...base, ...RECUPERACAO, vetorIndisponivel: "sim" })
        .success,
    ).toBe(false);
  });
});

describe("contrato: exaustivo", () => {
  it("lança quando chamada com valor em tempo de execução", () => {
    expect(() => exaustivo("consentimento" as never)).toThrow();
    expect(() => exaustivo({ estado: "ok" } as never)).toThrow();
  });

  it("o parâmetro de exaustivo é exatamente never (só compila com never)", () => {
    expect(O_PARAMETRO_DE_EXAUSTIVO_E_NEVER).toBe(true);
  });

  it("um switch que cobre os nove estados compila e cobre cada um; faltando um, o default não é never", () => {
    for (const estado of ESTADOS_DO_ASSISTENTE) {
      expect(nomeDoEstado(estado)).toBe(estado);
    }
  });
});

describe("contrato: o arquivo não importa rede, banco nem ambiente", () => {
  it("importa só zod, os Níveis do Acervo e (só de tipo) o TrechoRecuperado", () => {
    const fonte = readFileSync(
      join(
        dirname(fileURLToPath(import.meta.url)),
        "..",
        "..",
        "..",
        "src",
        "modules",
        "assistente",
        "contrato.ts",
      ),
      "utf8",
    );
    const especificadores = [...fonte.matchAll(/\bfrom\s*["']([^"']+)["']/g)].map((m) => m[1]);
    expect([...new Set(especificadores)].sort()).toEqual(
      ["./recuperacao", "@/modules/acervo/schemas", "zod"].sort(),
    );
    expect(fonte).toMatch(/import type \{[^}]+\} from "\.\/recuperacao"/);
    expect(fonte).not.toMatch(/\bimport\s*\(/);
    expect(fonte).not.toMatch(/\brequire\s*\(/);
  });
});

/** Switch exaustivo sobre a união: é a prova de que um estado esquecido não compila (o default só recebe never). */
function nomeDoEstado(estado: EstadoDoAssistente): EstadoDoAssistente {
  switch (estado) {
    case "consentimento":
      return "consentimento";
    case "crise":
      return "crise";
    case "desligado":
      return "desligado";
    case "cota_do_estudante":
      return "cota_do_estudante";
    case "ocupado":
      return "ocupado";
    case "indisponivel":
      return "indisponivel";
    case "sem_fonte":
      return "sem_fonte";
    case "pessoal":
      return "pessoal";
    case "resposta":
      return "resposta";
    default:
      return exaustivo(estado);
  }
}
