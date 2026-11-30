// Teste do derivador do Theographic (plano 03-09, D-07, D-08, MAPA-11, T-03-16): a defesa é a LISTA DE
// PERMISSÕES — só entram Pessoas, Lugares (coordenada guardada, sem exibição), eventos com a ordem do
// texto e as relações versículo-Pessoa/Lugar dos quatro evangelhos. A fixture cobre os 14 campos de
// data (+ `modified`/`createdTime`/`dictText`/`dictionaryText`) com VALORES-CANÁRIO: nenhum pode
// aparecer em nenhum arquivo derivado. Valores esperados calculados à mão a partir da fixture.

import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  CAMPOS_PROIBIDOS,
  conferirEsperado,
  derivarDoConjunto,
  derivarTipos,
  EsperadoTheographic,
  EsquemaEvento,
  EsquemaLugar,
  EsquemaParalela,
  EsquemaPessoa,
  serializarBiome,
  type TabelasTheographic,
} from "../../../scripts/mapa/derivar-theographic";
import { ErroOrigem, lerOrigem } from "../../../scripts/mapa/origens";

const PASTA = path.join(__dirname, "..", "..", "fixtures", "mapa", "theographic-amostra");
const lerFixture = (nome: string) => JSON.parse(readFileSync(path.join(PASTA, nome), "utf8"));

const TABELAS: TabelasTheographic = {
  people: lerFixture("people.json"),
  places: lerFixture("places.json"),
  events: lerFixture("events.json"),
  verses: lerFixture("verses.json"),
  books: lerFixture("books.json"),
};

/** Contagens da fixture, calculadas à mão: 1 Pessoa, 1 Lugar, 3+3 ligações, 2 eventos, 1 multi-evangelho. */
const CONTAGENS_FIXTURE = {
  pessoas: 1,
  lugares: 1,
  ligacoes_versiculo_pessoa: 3,
  ligacoes_versiculo_lugar: 3,
  eventos: 2,
  eventos_multi_evangelho: 1,
};

const resultado = derivarTipos(TABELAS);
const porCaminho = new Map(resultado.arquivos.map((a) => [a.caminho, a.conteudo]));
const conteudo = (caminho: string): string => {
  const c = porCaminho.get(caminho);
  if (c === undefined) throw new Error(`arquivo derivado ausente: ${caminho}`);
  return c;
};
const item = <T>(arr: T[], i: number): T => {
  const x = arr[i];
  if (x === undefined) throw new Error(`fixture sem item ${i}`);
  return x;
};
const ARQUIVOS = [
  "theographic/pessoas.json",
  "theographic/lugares.json",
  "theographic/eventos.json",
  "theographic/paralelas-eventos.json",
  "theographic/versiculo-pessoa.tsv",
  "theographic/versiculo-lugar.tsv",
];

describe("derivarTipos: lista de permissões por tipo (z.strictObject)", () => {
  it("pessoas.json traz só id e nome_en, da Pessoa ligada a versículo dos evangelhos", () => {
    expect(JSON.parse(conteudo("theographic/pessoas.json"))).toEqual([
      { id: "jesus_904", nome_en: "Jesus" },
    ]);
    // adam_9 só é ligado por Gen.1.1 (livro 01): fica fora.
    expect(conteudo("theographic/pessoas.json")).not.toContain("adam");
    expect(conteudo("theographic/pessoas.json")).not.toContain("Adam");
  });

  it("lugares.json traz id, nome_en e a coordenada como atributo (string, sem exibição)", () => {
    expect(JSON.parse(conteudo("theographic/lugares.json"))).toEqual([
      { id: "bethany_177", nome_en: "Bethany", latitude: "31.7685", longitude: "35.2594" },
    ]);
    // a coordenada do Recogito (recogitoLat) não entra: só a melhor (latitude/longitude)
    expect(conteudo("theographic/lugares.json")).not.toContain("31.7685000000000");
  });

  it("eventos.json traz id, titulo_en, ordem e os versículos SÓ dos evangelhos, em ordem", () => {
    expect(JSON.parse(conteudo("theographic/eventos.json"))).toEqual([
      {
        id: "248",
        titulo_en: "Jesus anointed at Bethany",
        ordem: 1,
        versiculos: [41011001, 41011002, 41011005, 43011001],
      },
      { id: "250", titulo_en: "The Ascension", ordem: 2, versiculos: [42024050] },
    ]);
  });

  it("ordem vem do eventID, NUNCA de data: evento com startDate anterior fica depois", () => {
    // o evento 248 tem startDate "0030-04-04" (posterior) e ordem 1; o 250 tem "-0005" (anterior) e ordem 2.
    // Se alguém ordenasse por data, o 250 viria primeiro — o teste abaixo prende a ordem no eventID.
    const eventos = JSON.parse(conteudo("theographic/eventos.json")) as {
      id: string;
      ordem: number;
    }[];
    expect(eventos.find((e) => e.id === "248")?.ordem).toBe(1);
    expect(eventos.find((e) => e.id === "250")?.ordem).toBe(2);
  });

  it("paralelas-eventos.json: só o evento multi-evangelho, com os intervalos contíguos por evangelho", () => {
    expect(JSON.parse(conteudo("theographic/paralelas-eventos.json"))).toEqual([
      {
        id: "248",
        intervalos: [
          { livro: 41, inicio: 41011001, fim: 41011002 },
          { livro: 41, inicio: 41011005, fim: 41011005 },
          { livro: 43, inicio: 43011001, fim: 43011001 },
        ],
      },
    ]);
  });

  it("versiculo-pessoa.tsv: cabeçalho, só ligações dos evangelhos, ordenadas por versículo e pessoa", () => {
    expect(conteudo("theographic/versiculo-pessoa.tsv")).toBe(
      "versiculo_id\tpessoa_id\n40001001\tjesus_904\n41011002\tjesus_904\n43011001\tjesus_904\n",
    );
  });

  it("versiculo-lugar.tsv: cabeçalho, só ligações dos evangelhos, ordenadas", () => {
    expect(conteudo("theographic/versiculo-lugar.tsv")).toBe(
      "versiculo_id\tlugar_id\n41011001\tbethany_177\n41011005\tbethany_177\n43011001\tbethany_177\n",
    );
  });

  it("as contagens da fixture batem (1, 1, 3, 3, 2, 1)", () => {
    expect(resultado.contagens).toEqual(CONTAGENS_FIXTURE);
  });
});

describe("valores-canário: nenhum campo de data atravessa a derivação (T-03-16)", () => {
  const CANARIOS = [
    "-4003",
    "0030-04-04",
    "99999",
    "-1094",
    "-0005",
    "0030",
    "7D",
    "40D",
    "130Y",
    "1D",
    "30.41101",
    "FS",
    "SS",
    "Easton",
    "dictionaryText canary",
    "2018-03-19T00:26:39.000Z",
    "2018-03-20T00:26:39.000Z",
    "2017-09-19T23:40:41.000Z",
    "2020-08-27T01:17:11.000Z",
    "2020-11-25T15:12:15.000Z",
    "2020-09-07T01:31:05.000Z",
    "2021-05-06T20:48:10.000Z",
    "2021-01-08T15:07:18.000Z",
    "2026-10-23T04:46:49.000Z",
    "recJesusFixture1",
    "recAdamFixture9",
    "recBetaniaFixt177",
    "recEventoFixture1",
    "recBookFixture40",
    "recVerseFixture02",
    "canary",
  ];

  it.each(ARQUIVOS)("nenhum canário aparece em %s", (caminho) => {
    const texto = conteudo(caminho);
    for (const canario of CANARIOS) expect(texto).not.toContain(canario);
  });

  it("nenhum nome de campo proibido aparece em nenhum derivado (o grep do plano, dentro do teste)", () => {
    const NOMES = [
      "birthYear",
      "deathYear",
      "startDate",
      "sortKey",
      "yearNum",
      "minYear",
      "maxYear",
      "duration",
      "lagType",
      "rangeFlag",
      "verseSort",
      "yearWritten",
      "startYear",
      "endYear",
      "createdTime",
      "modified",
      "dictText",
      "dictionaryText",
      '"lag"',
      "participants",
      "verseText",
      "mdText",
      "kjvName",
      "personLookup",
      "placeLookup",
      "osisRef",
      "verseID",
      "bookOrder",
      "osisName",
      "displayTitle",
    ];
    for (const caminho of ARQUIVOS) {
      for (const nome of NOMES) expect(conteudo(caminho)).not.toContain(nome);
    }
  });

  it("os 14 campos de data + carimbos são contados como DESCARTADOS (para a medição)", () => {
    // da fixture, à mão: birthYear em 2 pessoas; startYear em 1 lugar; yearNum nas 7 linhas de verses;
    // startDate/duration/lag/lagType/sortKey/rangeFlag nos 2 eventos; yearWritten nos 5 livros.
    expect(resultado.descartados["people.birthYear"]).toBe(2);
    expect(resultado.descartados["places.startYear"]).toBe(1);
    expect(resultado.descartados["verses.yearNum"]).toBe(7);
    expect(resultado.descartados["events.startDate"]).toBe(2);
    expect(resultado.descartados["events.rangeFlag"]).toBe(2);
    expect(resultado.descartados["books.yearWritten"]).toBe(5);
    expect(resultado.descartados["people.modified"]).toBe(2);
    expect(resultado.descartados["people.createdTime"]).toBe(2);
    expect(resultado.descartados["people.dictText"]).toBe(2);
    expect(CAMPOS_PROIBIDOS).toHaveLength(14);
    for (const campo of CAMPOS_PROIBIDOS)
      expect(resultado.descartados[campo]).toBeGreaterThanOrEqual(0);
  });
});

describe("z.strictObject por tipo: campo desconhecido reprova (MAPA-11, D-08)", () => {
  it("Pessoa com campo a mais reprova", () => {
    expect(() =>
      EsquemaPessoa.parse({ id: "jesus_904", nome_en: "Jesus", birthYear: "-4003" }),
    ).toThrow();
    expect(() => EsquemaPessoa.parse({ id: "jesus_904", nome_en: "Jesus", sortKey: 1 })).toThrow();
  });

  it("Lugar com campo a mais reprova (nem latitude extra, nem startYear)", () => {
    expect(() =>
      EsquemaLugar.parse({
        id: "b",
        nome_en: "Bethany",
        latitude: "1",
        longitude: "2",
        startYear: -1094,
      }),
    ).toThrow();
  });

  it("Evento com campo a mais reprova (startDate não atravessa nem como desconhecido)", () => {
    expect(() =>
      EsquemaEvento.parse({
        id: "248",
        titulo_en: "x",
        ordem: 1,
        versiculos: [41011001],
        startDate: "0030-04-04",
      }),
    ).toThrow();
  });

  it("Paralela com campo a mais reprova", () => {
    expect(() =>
      EsquemaParalela.parse({
        id: "248",
        intervalos: [{ livro: 41, inicio: 1, fim: 2, duration: "7D" }],
      }),
    ).toThrow();
  });

  it("id fora do padrão ^[a-z0-9_-]+$ reprova; coordenada fora do padrão numérico reprova", () => {
    expect(() => EsquemaPessoa.parse({ id: "Jesus Cristo!", nome_en: "Jesus" })).toThrow();
    expect(() =>
      EsquemaLugar.parse({ id: "b", nome_en: "B", latitude: "não é número", longitude: "2" }),
    ).toThrow();
  });
});

describe("reprovações da leitura do bruto (falha alto, nunca ignora)", () => {
  const clone = () => structuredClone(TABELAS);

  it("pessoa sem slug E sem personLookup reprova", () => {
    const t = clone();
    item(t.people, 0).fields.slug = undefined;
    item(t.people, 0).fields.personLookup = undefined;
    expect(() => derivarTipos(t)).toThrow(ErroOrigem);
  });

  it("id de pessoa repetido reprova", () => {
    const t = clone();
    const repetido = structuredClone(item(t.people, 1));
    repetido.id = "recOutroId";
    repetido.fields.slug = "jesus_904";
    t.people.push(repetido);
    expect(() => derivarTipos(t)).toThrow(/repetido/);
  });

  it("versículo que aponta pessoa inexistente reprova (ligação quebrada não é ignorada)", () => {
    const t = clone();
    item(t.verses, 0).fields.people = ["recNaoExiste"];
    expect(() => derivarTipos(t)).toThrow(/recNaoExiste/);
  });

  it("lugar ligado aos evangelhos sem coordenada reprova (o atributo é obrigatório na saída)", () => {
    const t = clone();
    item(t.places, 0).fields.latitude = undefined;
    item(t.places, 0).fields.longitude = undefined;
    expect(() => derivarTipos(t)).toThrow(/latitude/);
  });

  it("lugar SEM coordenada que não é ligado aos evangelhos não reprova (não entra, não valida)", () => {
    const t = clone();
    const fora = structuredClone(item(t.places, 0));
    fora.id = "recLugarFora";
    fora.fields.slug = "eden_434";
    fora.fields.latitude = undefined;
    fora.fields.longitude = undefined;
    t.places.push(fora); // nenhuma ligação aponta para ele
    expect(derivarTipos(t).contagens).toEqual(CONTAGENS_FIXTURE);
  });

  it("evento sem eventID reprova; evento sem título reprova", () => {
    const semId = clone();
    item(semId.events, 0).fields.eventID = undefined;
    expect(() => derivarTipos(semId)).toThrow(/eventID/);
    const semTitulo = clone();
    item(semTitulo.events, 0).fields.title = undefined;
    expect(() => derivarTipos(semTitulo)).toThrow(/title/);
  });

  it("eventID repetido entre eventos dos evangelhos reprova", () => {
    const t = clone();
    item(t.events, 1).fields.eventID = 248;
    expect(() => derivarTipos(t)).toThrow(/repetido/);
  });

  it("versículo sem verseID ou com verseID fora do formato reprova", () => {
    const sem = clone();
    item(sem.verses, 0).fields.verseID = undefined;
    expect(() => derivarTipos(sem)).toThrow(/verseID/);
    const curto = clone();
    item(curto.verses, 0).fields.verseID = "4101";
    expect(() => derivarTipos(curto)).toThrow(/verseID/);
  });

  it("evangelho com bookOrder trocado reprova (o filtro 40-43 é conferido contra books.json)", () => {
    const t = clone();
    item(t.books, 1).fields.bookOrder = 39; // Mark
    expect(() => derivarTipos(t)).toThrow(/Mark/);
  });
});

describe("revisão cruzada (rodada 1, dois achados ALTA corrigidos)", () => {
  const clone = () => structuredClone(TABELAS);

  it("data como TEXTO LIVRE não atravessa: título com data reprova (strictObject restringe chaves, não conteúdo)", () => {
    const t = clone();
    item(t.events, 0).fields.title = "Jesus (0030-04-04)";
    expect(() => derivarTipos(t)).toThrow(/padrão de data/);
  });

  it("nome de pessoa com ano negativo reprova; kjvName com era reprova", () => {
    const t = clone();
    item(t.people, 0).fields.name = "Josiah (-4003)";
    expect(() => derivarTipos(t)).toThrow(/padrão de data/);
    const t2 = clone();
    item(t2.places, 0).fields.kjvName = "Bethany (AD 30)";
    expect(() => derivarTipos(t2)).toThrow(/padrão de data/);
  });

  it("rodada 2: era com pontos e data curta com mês também reprova (30 B.C., April 4, 30)", () => {
    const bc = clone();
    item(bc.events, 0).fields.title = "Jesus (30 B.C.)";
    expect(() => derivarTipos(bc)).toThrow(/padrão de data/);
    const adPontuado = clone();
    item(adPontuado.events, 0).fields.title = "Jesus (A.D. 30)";
    expect(() => derivarTipos(adPontuado)).toThrow(/padrão de data/);
    const comMes = clone();
    item(comMes.events, 0).fields.title = "Jesus (April 4, 30)";
    expect(() => derivarTipos(comMes)).toThrow(/padrão de data/);
    const mesAbreviado = clone();
    item(mesAbreviado.people, 0).fields.name = "Jesus (Sept 3)";
    expect(() => derivarTipos(mesAbreviado)).toThrow(/padrão de data/);
  });

  it("rodada 3: maio e trinca numérica com separador também reprovam (May 4, 04/04/30, 30 Apr)", () => {
    const maio = clone();
    item(maio.events, 0).fields.title = "Jesus (May 4, 30)";
    expect(() => derivarTipos(maio)).toThrow(/padrão de data/);
    const trinca = clone();
    item(trinca.events, 0).fields.title = "Jesus (04/04/30)";
    expect(() => derivarTipos(trinca)).toThrow(/padrão de data/);
    const trincaPontos = clone();
    item(trincaPontos.events, 0).fields.title = "Jesus (4.4.30)";
    expect(() => derivarTipos(trincaPontos)).toThrow(/padrão de data/);
    const anoAntes = clone();
    item(anoAntes.events, 0).fields.title = "Jesus (30 Apr)";
    expect(() => derivarTipos(anoAntes)).toThrow(/padrão de data/);
  });

  it("rodada 4: eras BCE e CE também reprovam, nos três campos textuais", () => {
    const bce = clone();
    item(bce.events, 0).fields.title = "Jesus (4 BCE)";
    expect(() => derivarTipos(bce)).toThrow(/padrão de data/);
    const ce = clone();
    item(ce.events, 0).fields.title = "Jesus (30 CE)";
    expect(() => derivarTipos(ce)).toThrow(/padrão de data/);
    const bceNome = clone();
    item(bceNome.people, 0).fields.name = "Josiah (B.C.E. 4)";
    expect(() => derivarTipos(bceNome)).toThrow(/padrão de data/);
    const ceLugar = clone();
    item(ceLugar.places, 0).fields.kjvName = "Bethany (C.E. 30)";
    expect(() => derivarTipos(ceLugar)).toThrow(/padrão de data/);
  });

  it("rodada 5: data escrita por extenso reprova (April fourth, the fourth of April)", () => {
    const porExtenso = clone();
    item(porExtenso.events, 0).fields.title = "Jesus (April fourth, thirty)";
    expect(() => derivarTipos(porExtenso)).toThrow(/padrão de data/);
    const comDe = clone();
    item(comDe.events, 0).fields.title = "Jesus (the fourth of April)";
    expect(() => derivarTipos(comDe)).toThrow(/padrão de data/);
  });

  it("rodada 5: slug com data na forma reprova (contrato do id calibrado nos slugs reais)", () => {
    const iso = clone();
    item(iso.people, 0).fields.slug = "jesus_0030-04-04";
    expect(() => derivarTipos(iso)).toThrow(/forma dos slugs/);
    const longo = clone();
    item(longo.people, 0).fields.slug = "jesus_99999";
    expect(() => derivarTipos(longo)).toThrow(/forma dos slugs/);
    const negativo = clone();
    item(negativo.people, 0).fields.slug = "jesus_-4003";
    expect(() => derivarTipos(negativo)).toThrow(/forma dos slugs/);
  });

  it("rodada 6: dígito dentro do segmento textual reprova (jesus-0030-04-04_904)", () => {
    const comDigitoNoSegmento = clone();
    item(comDigitoNoSegmento.people, 0).fields.slug = "jesus-0030-04-04_904";
    expect(() => derivarTipos(comDigitoNoSegmento)).toThrow(/forma dos slugs/);
    const lugarComDigito = clone();
    item(lugarComDigito.places, 0).fields.slug = "bethany-2026_177";
    expect(() => derivarTipos(lugarComDigito)).toThrow(/forma dos slugs/);
  });

  it("rodada 7: data por extenso dentro do id reprova (jesus_april_fourth_thirty_904)", () => {
    const porExtenso = clone();
    item(porExtenso.people, 0).fields.slug = "jesus_april_fourth_thirty_904";
    expect(() => derivarTipos(porExtenso)).toThrow(/id com padrão de data/);
    const mesNoId = clone();
    item(mesNoId.places, 0).fields.slug = "bethany_april_4";
    expect(() => derivarTipos(mesNoId)).toThrow(/id com padrão de data/);
  });

  it("rodada 8: ordinal antes do mês e vírgula também reprovam (4th April, fourth April, April, 4)", () => {
    const ordinalDigito = clone();
    item(ordinalDigito.events, 0).fields.title = "Jesus (4th April, 30)";
    expect(() => derivarTipos(ordinalDigito)).toThrow(/padrão de data/);
    const ordinalPalavra = clone();
    item(ordinalPalavra.events, 0).fields.title = "Jesus (fourth April)";
    expect(() => derivarTipos(ordinalPalavra)).toThrow(/padrão de data/);
    const comVirgula = clone();
    item(comVirgula.events, 0).fields.title = "Jesus (April, 4 30)";
    expect(() => derivarTipos(comVirgula)).toThrow(/padrão de data/);
    const ordinalNoId = clone();
    item(ordinalNoId.places, 0).fields.slug = "bethany_fourth_april_4";
    expect(() => derivarTipos(ordinalNoId)).toThrow(/id com padrão de data/);
  });

  it("rodada 9: separador entre mês e número não escapa (hífen, tabulação, ponto)", () => {
    const comHifen = clone();
    item(comHifen.events, 0).fields.title = "Jesus (April-4-30)";
    expect(() => derivarTipos(comHifen)).toThrow(/padrão de data/);
    const comTab = clone();
    item(comTab.events, 0).fields.title = "Jesus (April\t4, 30)";
    expect(() => derivarTipos(comTab)).toThrow(/padrão de data/);
    const comPonto = clone();
    item(comPonto.events, 0).fields.title = "Jesus (April.4)";
    expect(() => derivarTipos(comPonto)).toThrow(/padrão de data/);
    const mesNoIdComDigito = clone();
    item(mesNoIdComDigito.people, 0).fields.name = "Jesus";
    item(mesNoIdComDigito.people, 0).fields.slug = "jesus_april-fourth_904";
    expect(() => derivarTipos(mesNoIdComDigito)).toThrow(/id com padrão de data/);
  });

  it("rodada 10: barra como separador e trinca com espaços também reprovam", () => {
    const comBarra = clone();
    item(comBarra.events, 0).fields.title = "Jesus (April/4/30)";
    expect(() => derivarTipos(comBarra)).toThrow(/padrão de data/);
    const trincaEspacada = clone();
    item(trincaEspacada.events, 0).fields.title = "Jesus (4 / 4 / 30)";
    expect(() => derivarTipos(trincaEspacada)).toThrow(/padrão de data/);
  });

  it("rodada 11: artigo antes do algarismo e mês hebraico também reprovam", () => {
    const comArtigo = clone();
    item(comArtigo.events, 0).fields.title = "Jesus (April the 4th, 30)";
    expect(() => derivarTipos(comArtigo)).toThrow(/padrão de data/);
    const artigoAntes = clone();
    item(artigoAntes.events, 0).fields.title = "Jesus (the 30 April)";
    expect(() => derivarTipos(artigoAntes)).toThrow(/padrão de data/);
    const mesHebraico = clone();
    item(mesHebraico.events, 0).fields.title = "Jesus (Nisan 14)";
    expect(() => derivarTipos(mesHebraico)).toThrow(/padrão de data/);
    const hebraicoAntes = clone();
    item(hebraicoAntes.events, 0).fields.title = "Jesus (14 Nisan)";
    expect(() => derivarTipos(hebraicoAntes)).toThrow(/padrão de data/);
  });

  it("rodada 12: conectivo entre o dia e o mês também reprova (the fourteenth day of Nisan)", () => {
    const comConectivo = clone();
    item(comConectivo.events, 0).fields.title = "Jesus (the fourteenth day of Nisan)";
    expect(() => derivarTipos(comConectivo)).toThrow(/padrão de data/);
    const diaMes = clone();
    item(diaMes.events, 0).fields.title = "Jesus (the 14th day of Nisan)";
    expect(() => derivarTipos(diaMes)).toThrow(/padrão de data/);
    const mesConectivo = clone();
    item(mesConectivo.events, 0).fields.title = "Jesus (the third month of Adar)";
    expect(() => derivarTipos(mesConectivo)).toThrow(/padrão de data/);
  });

  it("rodada 13: conectivo em português também reprova (14 de Nisan), no texto e no id", () => {
    const comDe = clone();
    item(comDe.events, 0).fields.title = "Jesus (14 de Nisan)";
    expect(() => derivarTipos(comDe)).toThrow(/padrão de data/);
    const comDeAntes = clone();
    item(comDeAntes.events, 0).fields.title = "Jesus (Nisan de 14)";
    expect(() => derivarTipos(comDeAntes)).toThrow(/padrão de data/);
    const idComDe = clone();
    idComDe.people.forEach((p, i) => {
      if (i === 0) p.fields.slug = "jesus_de_nisan_14";
    });
    expect(() => derivarTipos(idComDe)).toThrow(/id com padrão de data/);
  });

  it("rodada 14: mês em português e o hebraico Av também reprovam", () => {
    const pt = clone();
    item(pt.events, 0).fields.title = "Jesus (4 de abril de 30)";
    expect(() => derivarTipos(pt)).toThrow(/padrão de data/);
    const av = clone();
    item(av.events, 0).fields.title = "Jesus (14 Av)";
    expect(() => derivarTipos(av)).toThrow(/padrão de data/);
    const avNome = clone();
    item(avNome.people, 0).fields.name = "Jesus (5 Av)";
    expect(() => derivarTipos(avNome)).toThrow(/padrão de data/);
  });

  it("rodada 15: número e ordinal por extenso em português também reprovam, no texto e no id", () => {
    const porExtenso = clone();
    item(porExtenso.events, 0).fields.title = "Jesus (quatro de abril de trinta)";
    expect(() => derivarTipos(porExtenso)).toThrow(/padrão de data/);
    const idPorExtenso = clone();
    idPorExtenso.people.forEach((p, i) => {
      if (i === 0) p.fields.slug = "jesus_quatro_de_abril_de_trinta_904";
    });
    expect(() => derivarTipos(idPorExtenso)).toThrow(/id com padrão de data/);
    const eraPt = clone();
    item(eraPt.events, 0).fields.title = "Jesus (30 d.C.)";
    expect(() => derivarTipos(eraPt)).toThrow(/padrão de data/);
  });

  it("rodada 16: ano explícito por extenso também reprova (in the year thirty, ano trinta)", () => {
    const anoEn = clone();
    item(anoEn.events, 0).fields.title = "Jesus (in the year thirty)";
    expect(() => derivarTipos(anoEn)).toThrow(/padrão de data/);
    const anoPt = clone();
    item(anoPt.events, 0).fields.title = "Jesus (ano trinta)";
    expect(() => derivarTipos(anoPt)).toThrow(/padrão de data/);
    const anoDe = clone();
    item(anoDe.events, 0).fields.title = "Jesus (no ano de 30)";
    expect(() => derivarTipos(anoDe)).toThrow(/padrão de data/);
    // títulos REAIS do commit fixado com números continuam aceitos (duração e contagem, não data)
    const reais = clone();
    item(reais.events, 0).fields.title = "Jesus' 1st Tour of Galilee";
    item(reais.events, 1).fields.title = "70 Sent Out";
    expect(derivarTipos(reais).contagens).toEqual(CONTAGENS_FIXTURE);
  });

  it("rodada 17: número ou ordinal ANTES de year/ano também reprova (in the thirty first year)", () => {
    // achado 1 da rodada 17: o padrão antigo só reconhecia ano antes do numeral
    const sequenciaAntes = clone();
    item(sequenciaAntes.events, 0).fields.title = "Jesus (in the thirty first year)";
    expect(() => derivarTipos(sequenciaAntes)).toThrow(/padrão de data/);
    const ordinalAntes = clone();
    item(ordinalAntes.events, 0).fields.title = "Jesus (the thirtieth year)";
    expect(() => derivarTipos(ordinalAntes)).toThrow(/padrão de data/);
    const algarismoOrdinal = clone();
    item(algarismoOrdinal.events, 0).fields.title = "Jesus (in the 30th year)";
    expect(() => derivarTipos(algarismoOrdinal)).toThrow(/padrão de data/);
    const algarismoAntes = clone();
    item(algarismoAntes.events, 0).fields.title = "Jesus (30 years)";
    expect(() => derivarTipos(algarismoAntes)).toThrow(/padrão de data/);
    const sequenciaPt = clone();
    item(sequenciaPt.events, 0).fields.title = "Jesus (trinta e um anos)";
    expect(() => derivarTipos(sequenciaPt)).toThrow(/padrão de data/);
    // junção colada também reprova (year30, 30year) — a borda só fica na esquerda da palavra de ano
    const coladoAno = clone();
    item(coladoAno.events, 0).fields.title = "Jesus (year30)";
    expect(() => derivarTipos(coladoAno)).toThrow(/padrão de data/);
    const coladoNumero = clone();
    item(coladoNumero.events, 0).fields.title = "Jesus (30year)";
    expect(() => derivarTipos(coladoNumero)).toThrow(/padrão de data/);
  });

  it("rodada 17: as duas grafias portuguesas de 16/17/19 reprovam (dezessete, dezassete, dezasseis, dezanove)", () => {
    // achado 2 da rodada 17: o vocabulário tinha só a grafia lusitana "dezassete"
    const br = clone();
    item(br.events, 0).fields.title = "Jesus (ano dezessete)";
    expect(() => derivarTipos(br)).toThrow(/padrão de data/);
    const pt = clone();
    item(pt.events, 0).fields.title = "Jesus (ano dezassete)";
    expect(() => derivarTipos(pt)).toThrow(/padrão de data/);
    const dezanove = clone();
    item(dezanove.events, 0).fields.title = "Jesus (ano dezanove)";
    expect(() => derivarTipos(dezanove)).toThrow(/padrão de data/);
    const dezasseis = clone();
    item(dezasseis.events, 0).fields.title = "Jesus (ano dezasseis)";
    expect(() => derivarTipos(dezasseis)).toThrow(/padrão de data/);
  });

  it("rodada 17: idade (age/idade) também reprova, e 18-year-old é idade, não duração", () => {
    const idadeEn = clone();
    item(idadeEn.events, 0).fields.title = "Jesus (age 30)";
    expect(() => derivarTipos(idadeEn)).toThrow(/padrão de data/);
    const idadePt = clone();
    item(idadePt.events, 0).fields.title = "Josias (idade de trinta)";
    expect(() => derivarTipos(idadePt)).toThrow(/padrão de data/);
    // composto com marcador de idade na frente não é duração: a junção fica exposta à guarda
    const idadeComposta = clone();
    item(idadeComposta.events, 0).fields.title = "Jesus (18-year-old)";
    expect(() => derivarTipos(idadeComposta)).toThrow(/padrão de data/);
    // parêntese entre a palavra de ano e o número não escapa (parêntese virou separador)
    const comParenteses = clone();
    item(comParenteses.events, 0).fields.title = "Jesus (in the year) 30";
    expect(() => derivarTipos(comParenteses)).toThrow(/padrão de data/);
  });

  it("rodada 17: composto de duração real continua aceito (18-year Infirmity) e slugs reais com age/ano dentro da palavra passam", () => {
    // título REAL do commit fixado, presente no derivado (Lucas 13): duração, não data (rodada 16) —
    // a regra de ano/idade no pode derrubar o bruto real
    const duracaoReal = clone();
    item(duracaoReal.events, 0).fields.title = "Healing Woman With 18-year Infirmity";
    expect(derivarTipos(duracaoReal).contagens).toEqual(CONTAGENS_FIXTURE);
    const outraDuracao = clone();
    item(outraDuracao.events, 0).fields.title = "Jesus (ministry of 7-year length)";
    expect(derivarTipos(outraDuracao).contagens).toEqual(CONTAGENS_FIXTURE);
    // slugs REAIS do commit fixado (agee, lebanon, beth-anoth): a borda da esquerda protege a
    // substring age/ano dentro da palavra
    const slugAgee = clone();
    item(slugAgee.people, 0).fields.slug = "agee_110";
    item(slugAgee.people, 0).fields.personLookup = "agee_110";
    const slugLebanon = clone();
    item(slugLebanon.places, 0).fields.slug = "lebanon_585";
    item(slugLebanon.places, 0).fields.placeLookup = "lebanon_585";
    const slugBethAnoth = clone();
    item(slugBethAnoth.places, 0).fields.slug = "beth-anoth_185";
    item(slugBethAnoth.places, 0).fields.placeLookup = "beth-anoth_185";
    expect(derivarTipos(slugAgee).contagens).toEqual(CONTAGENS_FIXTURE);
    expect(derivarTipos(slugLebanon).contagens).toEqual(CONTAGENS_FIXTURE);
    expect(derivarTipos(slugBethAnoth).contagens).toEqual(CONTAGENS_FIXTURE);
  });

  it("rodada 17: menção de ano/idade dentro do id reprova (regressão de texto E id, como o achado pede)", () => {
    const idPt = clone();
    idPt.people.forEach((p, i) => {
      if (i === 0) p.fields.slug = "jesus_ano_dezessete";
    });
    expect(() => derivarTipos(idPt)).toThrow(/id com padrão de data/);
    const idEn = clone();
    idEn.people.forEach((p, i) => {
      if (i === 0) p.fields.slug = "jesus_thirty_first_year_904";
    });
    expect(() => derivarTipos(idEn)).toThrow(/id com padrão de data/);
  });

  it("rodada 5: slugs da forma REAL continuam aceitos (holy_spirit_7400, country-of-the-gerasenes_1303)", () => {
    const t = clone();
    item(t.people, 0).fields.slug = "holy_spirit_7400";
    item(t.people, 0).fields.personLookup = "holy_spirit_7400";
    const comHyfen = clone();
    item(comHyfen.places, 0).fields.slug = "country-of-the-gerasenes_1303";
    item(comHyfen.places, 0).fields.placeLookup = "country-of-the-gerasenes_1303";
    const r1 = derivarTipos(t);
    const r2 = derivarTipos(comHyfen);
    expect(r1.contagens).toEqual(CONTAGENS_FIXTURE);
    expect(r2.contagens).toEqual(CONTAGENS_FIXTURE);
    expect(r1.arquivos.find((a) => a.caminho === "theographic/pessoas.json")?.conteudo).toContain(
      '"holy_spirit_7400"',
    );
    expect(r2.arquivos.find((a) => a.caminho === "theographic/lugares.json")?.conteudo).toContain(
      '"country-of-the-gerasenes_1303"',
    );
  });

  it("texto limpo não é rejeitado: 'Adam' e 'Mark' não casam era nem mês", () => {
    const t = clone();
    item(t.people, 1).fields.name = "Adam";
    const limpo = derivarTipos(t);
    expect(limpo.contagens).toEqual(CONTAGENS_FIXTURE);
  });

  it("id de registro de versículo repetido reprova: a ligação não muda de versículo em silêncio", () => {
    const t = clone();
    const duplicado = structuredClone(item(t.verses, 0));
    duplicado.fields.verseID = "40001002"; // mesmo id de registro, outro verseID
    t.verses.push(duplicado);
    expect(() => derivarTipos(t)).toThrow(/repetido/);
  });

  it("verseID repetido em registros distintos reprova", () => {
    const t = clone();
    const outro = structuredClone(item(t.verses, 1));
    outro.id = "recOutroVersiculo";
    outro.fields.verseID = "40001001"; // mesmo verseID do primeiro registro
    t.verses.push(outro);
    expect(() => derivarTipos(t)).toThrow(/repetido/);
  });

  it("id de registro de pessoa repetido reprova: o índice não sobrescreve em silêncio", () => {
    const t = clone();
    const duplicado = structuredClone(item(t.people, 1));
    duplicado.fields.slug = "outro_99"; // mesmo id de registro, outro slug
    t.people.push(duplicado);
    expect(() => derivarTipos(t)).toThrow(/repetido/);
  });
});

describe("conferirEsperado: a derivação falha se as contagens divergirem do YAML", () => {
  it("contagens iguais passam", () => {
    expect(() => conferirEsperado(CONTAGENS_FIXTURE, CONTAGENS_FIXTURE)).not.toThrow();
  });

  it("contagem divergente reprova nomeando o campo e os dois números", () => {
    expect(() =>
      conferirEsperado(CONTAGENS_FIXTURE, { ...CONTAGENS_FIXTURE, pessoas: 204 }),
    ).toThrow(/pessoas.*204.*1|pessoas.*1.*204/);
    expect(() =>
      conferirEsperado(CONTAGENS_FIXTURE, { ...CONTAGENS_FIXTURE, eventos_multi_evangelho: 65 }),
    ).toThrow(/eventos_multi_evangelho/);
  });

  it("EsperadoTheographic rejeita bloco esperado com campo desconhecido ou faltando", () => {
    expect(() => EsperadoTheographic.parse({ ...CONTAGENS_FIXTURE, sortKey: 1 })).toThrow();
    expect(() =>
      EsperadoTheographic.parse({
        pessoas: 1,
        lugares: 1,
        ligacoes_versiculo_pessoa: 3,
        ligacoes_versiculo_lugar: 3,
        eventos: 2,
      }),
    ).toThrow();
  });
});

describe("derivarDoConjunto (contrato do despachante: o esperado vem do YAML da origem)", () => {
  // os brutos de teste carregam os sha256 REGISTRADOS no YAML da origem (o derivador reconfere
  // nome → sha256 contra o registro; a conferência dos BYTES é do despachante, plano 03-07)
  const shasRegistrados = new Map(lerOrigem("theographic").arquivos.map((a) => [a.nome, a.sha256]));
  const shaDe = (nome: string): string => {
    const sha = shasRegistrados.get(nome);
    if (!sha) throw new Error(`sem sha registrado para ${nome}`);
    return sha;
  };
  const brutos = (tabelas: TabelasTheographic) =>
    (
      [
        ["verses.json", tabelas.verses],
        ["people.json", tabelas.people],
        ["places.json", tabelas.places],
        ["events.json", tabelas.events],
        ["books.json", tabelas.books],
      ] as const
    ).map(([nome, valor]) => ({
      nome,
      sha256: shaDe(nome),
      conteudo: new TextEncoder().encode(JSON.stringify(valor)),
    }));

  it("deriva os seis arquivos, confere o esperado e grava a proveniência por arquivo", () => {
    const r = derivarDoConjunto(brutos(TABELAS), { esperado: CONTAGENS_FIXTURE });
    expect(r.alvo).toBe("derivados");
    expect(r.arquivos).toHaveLength(6);
    const por = new Map(r.arquivos.map((a) => [a.caminho, a.bruto_sha256]));
    expect(por.get("theographic/pessoas.json")).toBe(shaDe("people.json"));
    expect(por.get("theographic/lugares.json")).toBe(shaDe("places.json"));
    expect(por.get("theographic/eventos.json")).toBe(shaDe("events.json"));
    expect(por.get("theographic/paralelas-eventos.json")).toBe(shaDe("events.json"));
    expect(por.get("theographic/versiculo-pessoa.tsv")).toBe(shaDe("verses.json"));
    expect(por.get("theographic/versiculo-lugar.tsv")).toBe(shaDe("verses.json"));
  });

  it("SEM esperado injetado, lê o YAML real (204 pessoas) e reprova a fixture (1 pessoa)", () => {
    // a fixture tem 1 pessoa; o YAML da origem real espera 204: a conferência é ligada por padrão
    expect(() => derivarDoConjunto(brutos(TABELAS))).toThrow(/pessoas/);
  });

  it("rodada 5: bruto com sha256 fora do registro reprova (mutação de bruto não deriva)", () => {
    const falsificado = brutos(TABELAS).map((b) =>
      b.nome === "people.json" ? { ...b, sha256: "f".repeat(64) } : b,
    );
    expect(() => derivarDoConjunto(falsificado, { esperado: CONTAGENS_FIXTURE })).toThrow(
      /versão registrada/,
    );
  });

  it("bruto que não decodifica como utf-8 reprova; tabela faltando reprova", () => {
    const invalido = brutos(TABELAS).map((b) =>
      b.nome === "verses.json" ? { ...b, conteudo: new Uint8Array([0xff, 0xfe, 0x00]) } : b,
    );
    expect(() => derivarDoConjunto(invalido, { esperado: CONTAGENS_FIXTURE })).toThrow(/utf-8/);
    const quatro = brutos(TABELAS).slice(0, 4); // sem books.json
    expect(() => derivarDoConjunto(quatro, { esperado: CONTAGENS_FIXTURE })).toThrow(/books/);
  });
});

describe("registro da origem real (data/mapa-origens/theographic.yaml)", () => {
  it("esperado do YAML é o medido no commit fixado, com as seis chaves", () => {
    const origem = lerOrigem("theographic");
    expect(origem.esperado).toEqual({
      pessoas: 204,
      lugares: 62,
      ligacoes_versiculo_pessoa: 2397,
      ligacoes_versiculo_lugar: 353,
      eventos: 123,
      eventos_multi_evangelho: 65,
    });
  });

  it("créditos a montante: cinco origens, nenhuma delas Easton (T-03-17)", () => {
    const origem = lerOrigem("theographic");
    expect(origem.creditos_a_montante).toHaveLength(5);
    for (const credito of origem.creditos_a_montante ?? [])
      expect(credito.nome.toLowerCase()).not.toContain("easton");
    expect(origem.creditos_a_montante?.map((c) => c.licenca)).toContain("CC BY 4.0");
  });

  it("licença lida na origem com o trecho literal do readme no commit fixado", () => {
    const origem = lerOrigem("theographic");
    expect(origem.licenca.nome).toBe("CC BY-SA 4.0");
    expect(origem.licenca.trecho_lido).toBe(
      "This work is free to use and copy under a Creative Commons Attribution-ShareAlike 4.0 International License.",
    );
  });
});

describe("determinismo e forma (duas execuções, bytes iguais)", () => {
  it("derivarTipos duas vezes devolve exatamente os mesmos bytes", () => {
    const segunda = derivarTipos(TABELAS);
    expect(segunda.arquivos).toEqual(resultado.arquivos);
    for (const a of resultado.arquivos) expect(a.conteudo.endsWith("\n")).toBe(true);
  });

  it("JSON de objetos a 2 espaços; array de primitivos colapsa quando cabe (formato que o biome confere)", () => {
    // os três arquivos de objetos puros batem com a serialização expandida do Acervo
    for (const caminho of [
      "theographic/pessoas.json",
      "theographic/lugares.json",
      "theographic/paralelas-eventos.json",
    ]) {
      const texto = conteudo(caminho);
      expect(texto).toBe(`${JSON.stringify(JSON.parse(texto), null, 2)}\n`);
    }
    // evento de um versículo só: o array de primitivos fica numa linha
    expect(conteudo("theographic/eventos.json")).toContain('"versiculos": [42024050]');
  });

  it("nenhuma linha de JSON derivado passa de 100 colunas", () => {
    for (const caminho of ARQUIVOS.filter((c) => c.endsWith(".json"))) {
      for (const linha of conteudo(caminho).split("\n"))
        expect(linha.length).toBeLessThanOrEqual(100);
    }
  });

  it("array de primitivos que não cabe quebra com preenchimento guloso", () => {
    const versiculos = Array.from({ length: 30 }, (_, i) => 41011001 + i);
    const texto = serializarBiome([{ id: "248", titulo_en: "x", ordem: 1, versiculos }], 0);
    for (const linha of texto.split("\n")) expect(linha.length).toBeLessThanOrEqual(100);
    expect(texto).toContain("41011001, 41011002");
    // quebrou de verdade: difere da serialização ingênua um-por-linha
    expect(texto).not.toBe(JSON.stringify([{ id: "248", titulo_en: "x", ordem: 1, versiculos }]));
  });
});
