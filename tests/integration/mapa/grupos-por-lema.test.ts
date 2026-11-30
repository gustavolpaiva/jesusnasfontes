import pg from "pg";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { obterPool } from "@/db/cliente";
import { comAcervo } from "@/db/com-acervo";
import { buscarNoMapa } from "@/modules/mapa/busca";
import {
  agruparPorLema,
  ausentesDoGrego,
  expandirPelaFamilia,
  lemasDosVersiculos,
} from "@/modules/mapa/grupos-por-lema";
import { urlDoPapel } from "../../../src/db/url";
import {
  type BancoDeExecucao,
  criarBancoPreparado,
  removerBancoDeExecucao,
} from "../../support/banco-local";
import { semearTexto } from "../../support/preparar-banco";

// Expansão pela família do dicionário e agrupamento por lema (plano 03-32; MAPA-03, D-11, D-12):
// "amor" está no dicionário (família com os lexemas "amor" e "amas") com dois lemas candidatos;
// Jo 21:15-17 traz a palavra "amas" (só achada PELA EXPANSÃO) e contém os DOIS lemas, então cai nos
// dois grupos; um versículo com "amor" não contém candidato ("Outros versículos"); um ausente do
// grego crítico vai a "outros" com a nota. Palavra fora do dicionário: sem expansão (null). A saída
// nunca traz grego (varredura Unicode no fim). Banco descartável local; os lemas entram por
// codepoint NFC e a inserção é pela porta de carga (jnf_carga).

const emNeon = () => inject("alvoBanco") === "neon";

// Lemas em NFC, por codepoint (como grego-tabelas.test.ts).
const AGAPAO = "ἀγαπάω";
const PHILEO = "φιλέω";

// Versículos da fixture (João = 43, chave BBCCCVVV).
const J1 = 43021015; // "amas", lemas agapao + phileo
const J2 = 43021016; // "amas", lemas agapao + phileo
const J3 = 43021017; // "amas", lemas agapao + phileo
const V4 = 43003016; // "amor", só agapao
const V5 = 43003017; // "amor", nenhum lema candidato
const V6 = 43004001; // "amor", ausente do grego crítico

const GREGO = /[\u0370-\u03FF\u1F00-\u1FFF]/u;

describe.skipIf(emNeon())("expansão pela família e agrupamento por lema (plano 03-32)", () => {
  let banco: BancoDeExecucao | undefined;
  let env: Record<string, string> = {};
  let carga: pg.Client;

  beforeAll(async () => {
    const preparado = await criarBancoPreparado();
    banco = preparado.banco;
    env = preparado.env;
    Object.assign(process.env, preparado.env);
    carga = new pg.Client({ connectionString: urlDoPapel("carga", { agrupada: false }, env) });
    await carga.connect();
    await semearTexto({ livros: [43] }, env);

    // Controle positivo do desenho da fixture: os lemas estão em NFC (a restrição do banco o exige).
    expect(AGAPAO.normalize("NFC")).toBe(AGAPAO);
    expect(PHILEO.normalize("NFC")).toBe(PHILEO);

    // Os textos: Jo 21:15-17 trazem SÓ "amas" (só achados pela expansão); os demais trazem "amor".
    const conteudos: [number, string][] = [
      [J1, "Apascenta os meus cordeiros; tu sabes que me amas."],
      [J2, "Apascenta as minhas ovelhas; tu sabes que me amas."],
      [J3, "Apascenta as minhas ovelhas; tu sabes que me amas sempre."],
      [V4, "Porque Deus tem amor pelo mundo inteiro."],
      [V5, "O amor cobre tudo neste versículo de prova."],
      [V6, "O amor guia este versículo ausente do grego."],
    ];
    for (const [chave, conteudo] of conteudos) {
      await carga.query(
        "update acervo.texto_versiculo set conteudo = $1 where texto_id = 'blivre-n4' and versiculo_id = $2",
        [conteudo, chave],
      );
    }

    // O dicionário (D-12): a família "amor" cobre os lexemas "amor" e "amas", com dois candidatos.
    // (Medido no Postgres 17 local: to_tsvector('public.pt_unaccent', 'amas') = 'amas'.)
    await carga.query(
      "insert into acervo.mapa_lema (id, transliteracao, glosa_pt) values ($1, 'agape', 'amar'), ($2, 'phileo', 'amar como amigo')",
      [AGAPAO, PHILEO],
    );
    for (const lexema of ["amor", "amas"]) {
      for (const [lema, cobertura] of [
        [AGAPAO, "0.9"],
        [PHILEO, "0.75"],
      ] as const) {
        await carga.query(
          "insert into acervo.mapa_dicionario (familia_id, lexema, lema_id, cobertura) values ('amor', $1, $2, $3)",
          [lexema, lema, cobertura],
        );
      }
    }

    // Que lema o grego de cada versículo contém: Jo 21:15-17 têm os DOIS; Jo 3:16 só um.
    for (const chave of [J1, J2, J3]) {
      for (const lema of [AGAPAO, PHILEO]) {
        await carga.query(
          "insert into acervo.mapa_versiculo_lema (versiculo_id, lema_id) values ($1, $2)",
          [chave, lema],
        );
      }
    }
    await carga.query(
      "insert into acervo.mapa_versiculo_lema (versiculo_id, lema_id) values ($1, $2)",
      [V4, AGAPAO],
    );
    // V6 não consta do grego crítico (um dos 11, no desenho real).
    await carga.query("insert into acervo.mapa_grego_ausente (versiculo_id) values ($1)", [V6]);
  }, 180_000);

  afterAll(async () => {
    await carga?.end().catch(() => {});
    await obterPool().end();
    if (banco) await removerBancoDeExecucao(banco.nome);
  });

  it("controle positivo: a fixture está no banco (lemas, dicionário, pares versículo-lema, ausente)", async () => {
    const n = await carga.query<{ l: number; d: number; p: number; a: number }>(
      `select (select count(*) from acervo.mapa_lema)::int as l,
              (select count(*) from acervo.mapa_dicionario)::int as d,
              (select count(*) from acervo.mapa_versiculo_lema)::int as p,
              (select count(*) from acervo.mapa_grego_ausente)::int as a`,
    );
    expect(n.rows[0]).toEqual({ l: 2, d: 4, p: 7, a: 1 });
  });

  it("expandirPelaFamilia: 'amor' (e 'Amôr') expande para a família e os dois candidatos; fora do dicionário, null", async () => {
    for (const termo of ["amor", "Amôr", "AMOR"]) {
      const r = await comAcervo((tx) => expandirPelaFamilia(tx, termo), { instantaneo: true });
      expect(r, termo).toEqual({
        lexemas: ["amas", "amor"],
        candidatos: [
          { lema: AGAPAO, transliteracao: "agape", glosaPt: "amar" },
          { lema: PHILEO, transliteracao: "phileo", glosaPt: "amar como amigo" },
        ],
      });
    }
    const fora = await comAcervo((tx) => expandirPelaFamilia(tx, "quimerapixel"), {
      instantaneo: true,
    });
    expect(fora).toBeNull();
  });

  it("lemasDosVersiculos e ausentesDoGrego: os candidatos de cada versículo e os ausentes", async () => {
    await comAcervo(async (tx) => {
      const candidatos = [
        { lema: AGAPAO, transliteracao: "agape", glosaPt: "amar" },
        { lema: PHILEO, transliteracao: "phileo", glosaPt: "amar como amigo" },
      ];
      const mapa = await lemasDosVersiculos(tx, [J1, V4, V5], candidatos);
      // A ordem dentro da lista é a do `order by lema_id` (determinística no banco).
      expect(mapa.get(J1)).toEqual([AGAPAO, PHILEO]);
      expect(mapa.get(V4)).toEqual([AGAPAO]);
      expect(mapa.has(V5)).toBe(false);
      const ausentes = await ausentesDoGrego(tx, [V6, J1]);
      expect([...ausentes]).toEqual([V6]);
      // Listas vazias não consultam nada e não erram.
      expect((await lemasDosVersiculos(tx, [], candidatos)).size).toBe(0);
      expect((await lemasDosVersiculos(tx, [J1], [])).size).toBe(0);
      expect((await ausentesDoGrego(tx, [])).size).toBe(0);
    });
  });

  it("o fluxo da ação: expansão, busca com os lexemas extras e o agrupamento — Jo 21:15-17 nos dois grupos", async () => {
    const expansao = await comAcervo((tx) => expandirPelaFamilia(tx, "amor"), {
      instantaneo: true,
    });
    expect(expansao).not.toBeNull();
    // Controle: SEM a expansão, Jo 21:15-17 (só com "amas") não aparecem; COM, aparecem.
    const semExpansao = await buscarNoMapa({ termo: "amor" });
    const chavesSem = semExpansao.passagens.flatMap((p) => p.versiculos.map((v) => v.chave));
    expect(chavesSem).not.toContain(J1);
    expect(chavesSem).toContain(V4);
    const pagina = await buscarNoMapa({ termo: "amor", lexemasExtras: expansao?.lexemas });
    // O texto real semeado tem "amor" em outros versículos de João: eles entram no resultado (e, sem
    // lema candidato, caem em "outros"). As asserções exatas são sobre os versículos da fixture.
    const chaves = pagina.passagens.flatMap((p) => p.versiculos.map((v) => v.chave));
    expect(chaves).toEqual(expect.arrayContaining([V4, V5, V6, J1, J2, J3]));
    // Os achados a mais, com a expansão, são os que trazem as outras formas da família ("amas"):
    // os três da fixture e os do texto real (Jo 11:3 e Jo 21:15-17 originais foram sobrescritos).
    const soComExpansao = chaves.filter((c) => !chavesSem.includes(c));
    expect(soComExpansao, JSON.stringify({ chavesSem, chaves })).toEqual(
      expect.arrayContaining([J1, J2, J3]),
    );

    const grego = await comAcervo(async (tx) => {
      const r = agruparPorLema({
        versiculos: chaves,
        lemasPorVersiculo: await lemasDosVersiculos(tx, chaves, expansao?.candidatos ?? []),
        candidatos: expansao?.candidatos ?? [],
        ausentes: await ausentesDoGrego(tx, chaves),
      });
      return { grupos: r.grupos, outros: r.outros, semDistincao: r.semDistincao };
    }, {});
    expect(grego.semDistincao).toBe(false);
    // agape tem 4 (V4 + Jo 21:15-17), phileo tem 3: contagem decrescente. Só a fixture tem lemas.
    expect(grego.grupos.map((g) => g.transliteracao)).toEqual(["agape", "phileo"]);
    const [agape, phileo] = grego.grupos;
    expect(agape).toMatchObject({
      glosaPt: "amar",
      origem: "associacao-de-palavra",
    });
    expect(agape?.versiculos).toEqual([
      { chave: V4, tambemEm: [] },
      { chave: J1, tambemEm: ["phileo"] },
      { chave: J2, tambemEm: ["phileo"] },
      { chave: J3, tambemEm: ["phileo"] },
    ]);
    expect(phileo?.versiculos).toEqual([
      { chave: J1, tambemEm: ["agape"] },
      { chave: J2, tambemEm: ["agape"] },
      { chave: J3, tambemEm: ["agape"] },
    ]);
    // "Outros versículos": o sem-candidato e o ausente com a nota; os versículos reais sem lema
    // candidato também caem aqui, sem nota. Ninguém some: cada chave está num grupo ou em "outros".
    expect(grego.outros).toContainEqual({ chave: V5 });
    expect(grego.outros).toContainEqual({ chave: V6, nota: "sem-grego-critico" });
    const nosGrupos = new Set(grego.grupos.flatMap((g) => g.versiculos.map((v) => v.chave)));
    const emOutros = new Set(grego.outros.map((o) => o.chave));
    for (const chave of chaves) {
      expect(nosGrupos.has(chave) || emOutros.has(chave), String(chave)).toBe(true);
    }
    // Nenhum grego na saída (D-11).
    expect(GREGO.test(AGAPAO)).toBe(true); // controle do instrumento
    expect(GREGO.test(JSON.stringify(grego))).toBe(false);
  });

  it("palavra fora do dicionário: sem expansão, a busca segue sem lexemas extras (lista única)", async () => {
    const expansao = await comAcervo((tx) => expandirPelaFamilia(tx, "quimerapixel"), {
      instantaneo: true,
    });
    expect(expansao).toBeNull();
    const pagina = await buscarNoMapa({ termo: "quimerapixel", lexemasExtras: expansao?.lexemas });
    expect(pagina.totalVersiculos).toBe(0);
    // Controle positivo: a mesma busca, com a palavra coberta, acha os versículos da fixture.
    const controle = await buscarNoMapa({ termo: "amor", lexemasExtras: ["amas", "amor"] });
    const chavesControle = controle.passagens.flatMap((p) => p.versiculos.map((v) => v.chave));
    expect(chavesControle).toEqual(expect.arrayContaining([J1, J2, J3, V4, V5, V6]));
  });
});
