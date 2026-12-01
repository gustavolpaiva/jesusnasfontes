import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { stringify } from "yaml";
import { ErroContrato } from "@/modules/acervo/schemas";
import {
  conferirCompletude,
  type DerivadoNomes,
  esquemaNomes,
  interpretarNomesYaml,
} from "../../../scripts/mapa/nomes-esquema";

// Contrato dos nomes em português do Theographic (plano 03-26, D-36, MAPA-05, MAPA-11): a FORMA e a
// completude contra o derivado. Cada regra reprovada tem o seu caso; o arquivo real é conferido ao
// final contra o derivado real do plano 03-09.

const RAIZ = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const ARQUIVO = path.join(RAIZ, "data", "mapa-ia", "nomes-pt.yaml");
const DIR_DERIVADO = path.join(RAIZ, "data", "mapa-derivados", "theographic");

// Derivado sintético pequeno (nomes inventados só para o teste).
const derivado: DerivadoNomes = {
  pessoas: [
    { id: "maria_1", nome_en: "Mary" },
    { id: "zorbo_2", nome_en: "Zorbo" },
  ],
  lugares: [
    { id: "nazareth_3", nome_en: "Nazareth" },
    { id: "quelo_4", nome_en: "Quelo" },
  ],
  eventos: [
    { id: "10", titulo_en: "Birth of Seth" },
    { id: "11", titulo_en: "Feeding of the multitude" },
  ],
};

const valido = () => ({
  pessoas: [
    { id: "maria_1", nome_pt: "Maria", sem_forma_consagrada: false },
    { id: "zorbo_2", nome_pt: "Zorbo", sem_forma_consagrada: true },
  ],
  lugares: [
    { id: "nazareth_3", nome_pt: "Nazaré", sem_forma_consagrada: false },
    { id: "quelo_4", nome_pt: "Quelo", sem_forma_consagrada: true },
  ],
  eventos: [
    { id: "10", titulo_pt: "Nascimento de Sete" },
    { id: "11", titulo_pt: "Alimentação da multidão" },
  ],
});

const mensagemDe = (fn: () => unknown): string => {
  try {
    fn();
  } catch (erro) {
    expect(erro).toBeInstanceOf(ErroContrato);
    return (erro as Error).message;
  }
  return "";
};
const interpretar = (dado: unknown) => interpretarNomesYaml(stringify(dado));
const conferir = (dado: unknown) => conferirCompletude(esquemaNomes.parse(dado), derivado);

describe("nomes em português: forma", () => {
  it("aceita um conjunto válido e completo", () => {
    const nomes = interpretar(valido());
    expect(nomes.pessoas).toHaveLength(2);
    expect(conferirCompletude(nomes, derivado)).toEqual({ pessoas: 2, lugares: 2, eventos: 2 });
  });

  it("reprova campo desconhecido (strictObject) e chave desconhecida na raiz", () => {
    const comCampo = valido();
    (comCampo.pessoas[0] as Record<string, unknown>).extra = "x";
    expect(mensagemDe(() => interpretar(comCampo))).toContain("pessoas.0");
    expect(mensagemDe(() => interpretar({ ...valido(), intrusa: [] }))).toContain("intrusa");
  });

  it("reprova nome_pt vazio, só com espaço ou acima de 80 caracteres", () => {
    for (const nome of ["", "   ", "x".repeat(81)]) {
      const dado = valido();
      dado.pessoas[0] = { id: "maria_1", nome_pt: nome, sem_forma_consagrada: false };
      expect(
        mensagemDe(() => interpretar(dado)),
        JSON.stringify(nome),
      ).toContain("pessoas.0.nome_pt");
    }
  });

  it("reprova título de evento vazio", () => {
    const dado = valido();
    dado.eventos[0] = { id: "10", titulo_pt: "" };
    expect(mensagemDe(() => interpretar(dado))).toContain("eventos.0.titulo_pt");
  });

  it("exige o marcador booleano em Pessoa e Lugar", () => {
    const dado = valido();
    dado.lugares[0] = { id: "nazareth_3", nome_pt: "Nazaré" } as never;
    expect(mensagemDe(() => interpretar(dado))).toContain("lugares.0.sem_forma_consagrada");
  });
});

describe("nomes em português: MAPA-11 (sem ano, sem época, sem data)", () => {
  const sujos: [string, string][] = [
    ["ano de 4 dígitos", "Reino de 1500"],
    ["ano de 3 dígitos", "Edito 722"],
    ["BC", "Exílio 70 BC"],
    ["AD", "Nascimento AD"],
    ["a.C.", "Dilúvio a.C."],
    ["d.C.", "Ascensão d.C."],
    ["A.C. com espaço", "Nascimento a. C."],
    ["mês por extenso", "Ceia em março"],
    // era e ano por extenso (rodada 1 da revisão cruzada do plano 03-50)
    ["antes de Cristo por extenso", "Jesus nascido quatro mil e três anos antes de Cristo"],
    ["depois de Cristo por extenso", "Reino no ano trinta depois de Cristo"],
    ["ano e numeral por extenso", "Visita no ano de quinhentos"],
    ["século com número", "Cura do século primeiro"],
    ["século em romano", "Fuga no século XII"],
    ["nossa era", "Jesus, quatro mil e três antes da nossa era"],
    ["ano de reinado", "Batismo no décimo quinto ano do reinado de Tibério"],
    ["ano e centena por extenso", "Reino no ano seiscentos"],
    ["há N anos", "Nascimento de Jesus há dois mil anos"],
    ["ordinal depois de ano", "Batismo no ano décimo quinto de Tibério"],
    ["N anos após", "Batismo quinze anos após a morte de Herodes"],
    ["ano em romano", "Batismo no ano XV de Tibério"],
    ["era comum", "Nascimento na era comum"],
    ["anos antes de", "Fuga dois anos antes da ceia"],
    // revisão cruzada da Fase 3 (plano 03-69): o ano dito só pelo numeral
    ["ano um", "Nascimento no ano um"],
    ["ano vinte e nove", "Batismo no ano vinte e nove"],
    ["em numeral composto no fim", "Batismo em vinte e nove"],
    ["em numeral composto antes de pontuação", "Batismo em trinta e três, no Jordão"],
  ];

  for (const [rotulo, texto] of sujos) {
    it(`reprova título de evento com ${rotulo}`, () => {
      const dado = valido();
      dado.eventos[0] = { id: "10", titulo_pt: texto };
      expect(mensagemDe(() => interpretar(dado))).toContain("eventos.0.titulo_pt");
    });
  }

  it("reprova nome de Pessoa e de Lugar com ano ou época", () => {
    const pessoa = valido();
    pessoa.pessoas[0] = { id: "maria_1", nome_pt: "Maria 1500", sem_forma_consagrada: false };
    expect(mensagemDe(() => interpretar(pessoa))).toContain("pessoas.0.nome_pt");
    const lugar = valido();
    lugar.lugares[0] = { id: "nazareth_3", nome_pt: "Nazaré d.C.", sem_forma_consagrada: false };
    expect(mensagemDe(() => interpretar(lugar))).toContain("lugares.0.nome_pt");
  });

  it("não confunde sigla dentro de palavra nem número curto com ano", () => {
    const dado = valido();
    dado.eventos[0] = { id: "10", titulo_pt: "Os 12 enviados; Adão e Eva; Bacia de bronze" };
    expect(() => interpretar(dado)).not.toThrow();
  });

  it("aceita a duração e a contagem, que não são data (como no derivador do plano 03-09)", () => {
    for (const titulo of [
      "Cura em vinte e cinco dias",
      "A viagem em quarenta e dois estádios",
      "Um ano de graça",
      "Ano de uma nova oportunidade",
      "Cura de uma mulher com enfermidade de dezoito anos",
      "Alimentação de cinco mil",
      "Alimentação de quatro mil",
      "A moça de doze anos",
      "Os cuidados deste século",
      "O século civil",
      "O ano de uma nova oportunidade para a figueira",
      "O ano da graça",
      "Jesus anuncia um ano de graça",
      "Jesus permanece um ano na Judeia",
      "O ano inteiro de trabalho",
      "Enviados de dois em dois",
    ]) {
      const dado = valido();
      dado.eventos[0] = { id: "10", titulo_pt: titulo };
      expect(() => interpretar(dado), titulo).not.toThrow();
    }
  });
});

describe("nomes em português: completude contra o derivado", () => {
  it("reprova id inexistente no derivado", () => {
    const dado = valido();
    dado.pessoas.push({ id: "fantasma_9", nome_pt: "Fantasma", sem_forma_consagrada: true });
    const msg = mensagemDe(() => conferir(dado));
    expect(msg).toContain("pessoas");
    expect(msg).toContain("fantasma_9");
    expect(msg).toContain("não existe no derivado");
  });

  it("reprova id faltante", () => {
    const dado = valido();
    dado.eventos.pop();
    const msg = mensagemDe(() => conferir(dado));
    expect(msg).toContain("eventos");
    expect(msg).toContain("11");
    expect(msg).toContain("sem entrada");
  });

  it("reprova id repetido", () => {
    const dado = valido();
    dado.lugares.push({ id: "nazareth_3", nome_pt: "Nazaré", sem_forma_consagrada: false });
    const msg = mensagemDe(() => conferir(dado));
    expect(msg).toContain("lugares");
    expect(msg).toContain("nazareth_3");
    expect(msg).toContain("repetido");
  });

  it("sem_forma_consagrada true exige nome_pt igual ao nome original", () => {
    const dado = valido();
    dado.pessoas[1] = { id: "zorbo_2", nome_pt: "Zorbão", sem_forma_consagrada: true };
    const msg = mensagemDe(() => conferir(dado));
    expect(msg).toContain("zorbo_2");
    expect(msg).toContain("nome original");
  });

  it("lista todos os problemas de uma vez, não só o primeiro", () => {
    const dado = valido();
    dado.pessoas.pop();
    dado.eventos.pop();
    const msg = mensagemDe(() => conferir(dado));
    expect(msg).toContain("zorbo_2");
    expect(msg).toContain("11");
  });
});

describe("nomes em português: YAML", () => {
  it("YAML ilegível e arquivo vazio falham com ErroContrato", () => {
    expect(mensagemDe(() => interpretarNomesYaml("a: [", "x.yaml"))).toContain("ilegível");
    expect(mensagemDe(() => interpretarNomesYaml("", "x.yaml"))).toContain("vazio");
  });
});

const lerDerivado = (nome: string) =>
  JSON.parse(readFileSync(path.join(DIR_DERIVADO, `${nome}.json`), "utf8")) as never;

describe("nomes em português: arquivo real", () => {
  const texto = readFileSync(ARQUIVO, "utf8");

  it("declara no cabeçalho tradução de IA, sem auditoria e sem revisão por pessoa", () => {
    const cabecalho = texto.split("\n").slice(0, 6).join("\n");
    expect(cabecalho).toContain("proposta por IA");
    expect(cabecalho).toContain("não revisada por pessoa");
    expect(cabecalho).toContain("auditoria por outro fornecedor");
  });

  it("cobre todo id do derivado real e nenhum sobra", () => {
    const nomes = interpretarNomesYaml(texto, "nomes-pt.yaml");
    const real: DerivadoNomes = {
      pessoas: lerDerivado("pessoas"),
      lugares: lerDerivado("lugares"),
      eventos: lerDerivado("eventos"),
    };
    const contagem = conferirCompletude(nomes, real);
    expect(contagem).toEqual({
      pessoas: real.pessoas.length,
      lugares: real.lugares.length,
      eventos: real.eventos.length,
    });
  });
});
