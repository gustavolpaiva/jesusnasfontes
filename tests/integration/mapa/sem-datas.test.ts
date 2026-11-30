import pg from "pg";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { obterPool } from "@/db/cliente";
import {
  acharCanarios,
  alvosDasConsultas,
  type ConsultasDoMapa,
  camposDosAchados,
  varrerColunas,
  varrerConsultas,
} from "../../../scripts/mapa/conferir-sem-datas";
import { derivarTipos, type TabelasTheographic } from "../../../scripts/mapa/derivar-theographic";
import { urlDoPapel } from "../../../src/db/url";
import {
  type BancoDeExecucao,
  criarBancoPreparado,
  removerBancoDeExecucao,
} from "../../support/banco-local";
import {
  carregarTheographicDeFixture,
  type Derivador,
  esvaziarMapaDaFixture,
  type FixtureCarregada,
  lerFixtureBruta,
  valoresCanario,
} from "../../support/theographic-fixture-carregada";

// MAPA-11 de ponta a ponta (plano 03-50, D-08, Pitfall 2): a fixture bruta do Theographic, com valor-canário nos 14 campos de
// data, passa pelo derivador, pela carga REAL, pelo banco e pelas consultas das telas; nenhum canário pode aparecer em coluna de
// `acervo.mapa_*` nem no JSON das consultas. O controle positivo carrega o MESMO caminho com um derivador ingênuo que copia a
// data para o nome e para o título: a varredura tem de achar, senão "nenhum achado" não prova nada. O log lista só tabela,
// coluna e nome de campo, nunca o valor. Banco descartável SÓ deste arquivo; não roda no Neon.

const emNeon = () => inject("alvoBanco") === "neon";

/** Os livros e versículos dos evangelhos que a fixture cita (a chave estrangeira das ligações e dos eventos). */
const VERSICULOS = [40001001, 41011001, 41011002, 41011005, 42024050, 43011001];

/** Derivador ingênuo: a derivação real mais a cópia da data de nascimento no nome da Pessoa e da data inicial no título. */
const derivadorIngenuo: Derivador = (tabelas) => {
  const real = derivarTipos(tabelas);
  const nascimentoPorId = new Map(
    tabelas.people.map((p) => [String(p.fields.personLookup), String(p.fields.birthYear)]),
  );
  const inicioPorId = new Map(
    tabelas.events.map((e) => [String(e.fields.eventID), String(e.fields.startDate)]),
  );
  return {
    arquivos: real.arquivos.map((a) => {
      if (a.caminho === "theographic/pessoas.json")
        return {
          ...a,
          conteudo: JSON.stringify(
            (JSON.parse(a.conteudo) as { id: string; nome_en: string }[]).map((p) => ({
              ...p,
              nome_en: `${p.nome_en} ${nascimentoPorId.get(p.id)}`,
            })),
          ),
        };
      if (a.caminho === "theographic/eventos.json")
        return {
          ...a,
          conteudo: JSON.stringify(
            (JSON.parse(a.conteudo) as { id: string; titulo_en: string }[]).map((e) => ({
              ...e,
              titulo_en: `${e.titulo_en} ${inicioPorId.get(e.id)}`,
            })),
          ),
        };
      return a;
    }),
  };
};

describe.skipIf(emNeon())(
  "MAPA-11 de ponta a ponta: nenhum valor de data do Theographic sai",
  () => {
    let banco: BancoDeExecucao | undefined;
    let env: Record<string, string> = {};
    let dono: pg.Client;
    let consultas: ConsultasDoMapa;
    const tabelas: TabelasTheographic = lerFixtureBruta();
    const canarios = valoresCanario(tabelas);

    const cliente = async (): Promise<pg.Client> => {
      const c = new pg.Client({ connectionString: urlDoPapel("carga", { agrupada: false }, env) });
      await c.connect();
      return c;
    };

    /** Varre colunas e consultas e devolve só o que o log pode mostrar: tabela, coluna, consulta e nome de campo. */
    async function varrer(fixture: FixtureCarregada) {
      const colunas = await varrerColunas(dono, canarios);
      const alvos = await alvosDasConsultas(dono);
      const saidas = await varrerConsultas(consultas, alvos, canarios);
      expect(alvos.pessoas.sort()).toEqual([...fixture.ids.pessoas].sort());
      expect(alvos.lugares.sort()).toEqual([...fixture.ids.lugares].sort());
      return { colunas, saidas, alvos };
    }

    beforeAll(async () => {
      const preparado = await criarBancoPreparado();
      banco = preparado.banco;
      env = preparado.env;
      Object.assign(process.env, preparado.env);
      dono = new pg.Client({ connectionString: banco.url });
      await dono.connect();
      for (const livro of [40, 41, 42, 43])
        await dono.query(
          "insert into acervo.livro (numero, nome, abreviacao, capitulos) values ($1, $2, $3, 50) on conflict do nothing",
          [livro, `Livro ${livro}`, `L${livro}`],
        );
      for (const id of VERSICULOS)
        await dono.query(
          "insert into acervo.versiculo (id, livro, capitulo, numero) values ($1, $2, $3, $4) on conflict do nothing",
          [id, Math.floor(id / 1_000_000), Math.floor((id % 1_000_000) / 1000), id % 1000],
        );
      consultas = (await import("@/modules/mapa/consultas")) as unknown as ConsultasDoMapa;
    }, 180_000);

    afterAll(async () => {
      await dono?.end().catch(() => {});
      await obterPool()
        .end()
        .catch(() => {});
      if (banco) await removerBancoDeExecucao(banco.nome);
    });

    describe("o conjunto de canários e o instrumento", () => {
      it("traz os valores dos 14 campos, de `modified` e de `createdTime` com 4 ou mais caracteres, sem os curtos", () => {
        for (const valor of [
          "-4003",
          "0030-04-04",
          "99999",
          "130Y",
          "30.41101",
          "-4.99999",
          "-1094",
          "0030",
          "1450",
          "2026-10-23T04:46:49.000Z",
          "2018-03-19T00:26:39.000Z",
        ])
          expect(canarios.has(valor), "canário esperado").toBe(true);
        // `7D`, `40D`, `1D`, `FS`, `SS` e o booleano ficam fora (curtos demais, ambíguos com contagem).
        for (const curto of ["7D", "40D", "1D", "FS", "SS", "true", "false", "-5"])
          expect(canarios.has(curto), "valor curto fora do conjunto").toBe(false);
        // Os 14 campos estão representados.
        const campos = new Set([...canarios.values()].flat());
        for (const campo of [
          "events.startDate",
          "events.sortKey",
          "events.lag",
          "people.birthYear",
          "people.deathYear",
          "people.minYear",
          "people.maxYear",
          "places.startYear",
          "places.endYear",
          "verses.yearNum",
          "books.yearWritten",
          "people.modified",
          "events.createdTime",
        ])
          expect(
            [...campos].some((c) => c.startsWith(campo)),
            campo,
          ).toBe(true);
      });

      it("acha o canário como token delimitado e não acha o que só o contém dentro de outro número", () => {
        expect(acharCanarios('aria-label="Nasceu em -4003"', canarios)).toEqual(["-4003"]);
        // a forma sem sinal não é canário: colide com o número do fim dos ids (herod_1217)
        expect(acharCanarios("herod_4003 e 4003", canarios)).toEqual([]);
        // o ano 0030 (yearWritten) é canário por si: a data inteira acusa os dois
        expect(acharCanarios('{"startDate":"0030-04-04"}', canarios).sort()).toEqual([
          "0030",
          "0030-04-04",
        ]);
        expect(acharCanarios("depois de 99999.", canarios)).toEqual(["99999"]);
        // dentro de outro número, de uma palavra ou de uma coordenada: não é o token
        expect(acharCanarios("1099999 e x99999y e 31.4003", canarios)).toEqual([]);
        expect(acharCanarios("Mc 11:1-5; chave 41011001", canarios)).toEqual([]);
        // a coordenada não é ano; o inteiro antes do ponto e a data depois de um ponto são (rodada 1 da revisão cruzada)
        expect(acharCanarios("lat 35.1450 e 31.0030", canarios)).toEqual([]);
        expect(acharCanarios("1450.5", canarios)).toEqual(["1450"]);
        expect(acharCanarios("1.0030-04-04", canarios)).toEqual(["0030-04-04"]);
      });
    });

    describe("derivador real: fixture, carga real, banco e consultas", () => {
      let fixture: FixtureCarregada;

      beforeAll(async () => {
        fixture = await carregarTheographicDeFixture({ cliente });
      }, 120_000);

      afterAll(() => fixture?.limpar());

      it("a carga leva a fixture ao banco pelos passos reais (a varredura vê o que há de ser varrido)", async () => {
        expect(fixture.resultado.passos.map((p) => p.nome)).toEqual([
          "conjuntos",
          "pessoas",
          "lugares",
          "eventos",
          "ligacoes-pessoa",
          "ligacoes-lugar",
          "ligacoes-paralelas-evento",
        ]);
        expect(fixture.ids).toEqual({
          pessoas: ["jesus_904"],
          lugares: ["bethany_177"],
          eventos: ["248", "250"],
        });
        const n = async (consulta: string) =>
          Number((await dono.query<{ n: string }>(consulta)).rows[0]?.n);
        expect(await n("select count(*) as n from acervo.mapa_pessoa")).toBe(1);
        expect(await n("select count(*) as n from acervo.mapa_lugar")).toBe(1);
        expect(await n("select count(*) as n from acervo.mapa_evento")).toBe(2);
        // 3 de Pessoa, 3 de Lugar e as Paralelas do evento multi-evangelho
        expect(await n("select count(*) as n from acervo.mapa_ligacao where tipo = 'pessoa'")).toBe(
          3,
        );
        expect(await n("select count(*) as n from acervo.mapa_ligacao where tipo = 'lugar'")).toBe(
          3,
        );
        expect(
          await n("select count(*) as n from acervo.mapa_ligacao where tipo = 'paralela'"),
        ).toBeGreaterThan(0);
      });

      it("nenhuma coluna de `acervo.mapa_*` carrega valor de data (varredura por catálogo)", async () => {
        const { colunas } = await varrer(fixture);
        // O catálogo foi lido (um catálogo vazio varreria nada e diria "limpo").
        expect(colunas.tabelas).toBeGreaterThanOrEqual(10);
        expect(colunas.colunas).toBeGreaterThanOrEqual(50);
        expect(
          colunas.achados.map((a) => `${a.tabela}.${a.coluna} [${a.campos.join(", ")}]`),
        ).toEqual([]);
      });

      it("nenhuma saída das três consultas, para todas as Pessoas, Lugares e eventos, carrega valor de data", async () => {
        const { saidas, alvos } = await varrer(fixture);
        expect(alvos.passagens.length).toBeGreaterThanOrEqual(5);
        // pessoas + lugares + 3 listas de Explorar + as Passagens (e os grupos expandidos, quando há)
        expect(saidas.chamadas).toBeGreaterThanOrEqual(
          alvos.pessoas.length + alvos.lugares.length + 3 + alvos.passagens.length,
        );
        expect(saidas.achados).toEqual([]);
      });

      it("as consultas devolvem de fato o que a fixture carregou (a saída varrida não é vazia)", async () => {
        const entorno = (await consultas.entornoDoNo({ tipo: "pessoa", id: "jesus_904" })) as {
          nome: string;
          total: number;
        } | null;
        expect(entorno?.nome).toBe("Jesus");
        expect(entorno?.total).toBeGreaterThanOrEqual(3);
        const painel = await consultas.ligacoesDaPassagem({ inicio: 41011001, fim: 41011002 });
        expect(painel.total).toBeGreaterThan(0);
        const lista = (await consultas.listarNosParaExplorar("lugar")) as { id: string }[];
        expect(lista.map((l) => l.id)).toEqual(["bethany_177"]);
      });
    });

    describe("controle positivo: um derivador ingênuo que copia a data é pego pela mesma varredura", () => {
      let fixture: FixtureCarregada;

      beforeAll(async () => {
        await esvaziarMapaDaFixture(dono);
        fixture = await carregarTheographicDeFixture({ cliente, derivador: derivadorIngenuo });
      }, 120_000);

      afterAll(() => fixture?.limpar());

      it("a varredura de colunas ACHA a data de nascimento no nome da Pessoa e a data inicial no título do evento", async () => {
        const { colunas } = await varrer(fixture);
        const achados = colunas.achados.map((a) => `${a.tabela}.${a.coluna}`).sort();
        expect(achados).toEqual(["mapa_evento.titulo_en", "mapa_pessoa.nome_en"]);
        const campos = Object.fromEntries(colunas.achados.map((a) => [a.coluna, a.campos]));
        // o mesmo valor (-4003) vem de mais de um campo do bruto; o relatório os nomeia todos
        expect(campos.nome_en).toContain("people.birthYear");
        expect(campos.titulo_en).toContain("events.startDate");
      });

      it("a varredura das consultas ACHA a data na saída do nó, da Passagem e da lista Explorar", async () => {
        const { saidas } = await varrer(fixture);
        const porConsulta = Object.fromEntries(saidas.achados.map((a) => [a.consulta, a.campos]));
        expect(Object.keys(porConsulta).sort()).toEqual([
          "entornoDoNo",
          "ligacoesDaPassagem",
          "listarNosParaExplorar",
        ]);
        expect(porConsulta.entornoDoNo).toContain("people.birthYear");
        expect(porConsulta.ligacoesDaPassagem).toContain("events.startDate");
        expect(porConsulta.listarNosParaExplorar).toContain("people.birthYear");
      });

      it("o relatório do achado traz só nome de campo, nunca o valor", async () => {
        const { colunas, saidas } = await varrer(fixture);
        const relatorio = JSON.stringify([colunas.achados, saidas.achados]);
        for (const valor of canarios.keys())
          expect(relatorio.includes(valor), "valor no relatório").toBe(false);
        expect(camposDosAchados(["-4003"], canarios)).toContain("people.birthYear");
      });
    });
  },
);
