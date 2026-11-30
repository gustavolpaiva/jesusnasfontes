import { PgDialect } from "drizzle-orm/pg-core";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { obterPool } from "@/db/cliente";
import { MARCA_FIM, MARCA_INICIO } from "@/modules/caderno/marcas";
import { dividirTrecho } from "@/modules/caderno/trecho";
import {
  buscarNoMapa,
  consultaDaBuscaDoMapa,
  ErroMapaBuscaSemVetor,
  POR_PAGINA_BUSCA_MAPA,
} from "@/modules/mapa/busca";
import { urlDoPapel } from "../../../src/db/url";
import {
  type BancoDeExecucao,
  criarBancoPreparado,
  removerBancoDeExecucao,
} from "../../support/banco-local";
import { semearTexto } from "../../support/preparar-banco";

// Busca por palavra do Mapa (MAPA-01, D-19, D-10, plano 03-31): acha, só nos quatro evangelhos da edição exibida,
// os versículos com a palavra (com ou sem acento e caixa), devolve o versículo INTEIRO com as marcas sentinela,
// agrupa por Passagem (seção de Robertson quando houver, senão o capítulo), filtra por falas de Jesus e pagina de
// 20 em 20 GRUPOS. O termo vai só por parâmetro, nunca concatenado. O banco é um descartável só deste arquivo
// (a fixture é desenhada aqui: três versículos com a palavra, um sem, dois em livro fora dos evangelhos, duas
// seções de Robertson e falas jesus, parcial e nao). Local apenas.

const emNeon = () => inject("alvoBanco") === "neon";

// Versículos da fixture (João = 43, Atos = 44, chave BBCCCVVV).
const A1 = 43001001; // com a palavra, fala jesus, seção A
const A2 = 43001002; // com a palavra, fala parcial, seção B
const A3 = 43002001; // com a palavra, fala nao, sem seção (grupo do capítulo)
const B1 = 43001003; // SEM a palavra, fala jesus (prova que o filtro de fala não dispensa a palavra)
const AT1 = 44001001; // com a palavra, em Atos (fora dos evangelhos: nunca acha)
const AT2 = 44001002; // com palavra SÓ de Atos (controle de fora dos evangelhos)

const achados = (trecho: string) =>
  dividirTrecho(trecho)
    .filter((p) => p.achado)
    .map((p) => p.texto);

const chavesDe = (pagina: { passagens: { versiculos: { chave: number }[] }[] }) =>
  pagina.passagens.flatMap((g) => g.versiculos.map((v) => v.chave));

describe.skipIf(emNeon())("busca do Mapa (plano 03-31)", () => {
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
    await semearTexto({ livros: [43, 44] }, env);

    // A palavra da fixture é "perdão": acento e caixa não podem importar ("perdao", "PERDÃO" acham o mesmo).
    // A1 traz as marcas sentinela DENTRO do conteúdo (têm de sair antes do realce, T-02-23 do Acervo vale aqui).
    const conteudos: [number, string][] = [
      [A1, `O perdão quimérico tem ${MARCA_INICIO}falso${MARCA_FIM} realce aqui.`],
      [A2, "E o perdão estava com Deus no princípio."],
      [A3, "Ao terceiro dia, o perdão foi falado em Caná."],
      [B1, "Tudo foi feito por meio dele, e sem ele nada se fez."],
      [AT1, "No primeiro tratado, falei do perdão em Atos."],
      [AT2, "Quimerafora pentecostal encheu toda a casa."],
    ];
    for (const [chave, conteudo] of conteudos) {
      await carga.query(
        "update acervo.texto_versiculo set conteudo = $1 where texto_id = 'blivre-n4' and versiculo_id = $2",
        [conteudo, chave],
      );
    }

    // Duas seções de Robertson: a A cobre só A1, a B cobre só A2; A3 fica fora de seção (grupo do capítulo).
    await carga.query(
      `insert into acervo.mapa_pericope (id, ordem, titulo_en, titulo_pt) values
         ('secao-teste-a', 9001, 'Section A of test', 'Seção A de teste'),
         ('secao-teste-b', 9002, 'Section B of test', 'Seção B de teste')`,
    );
    await carga.query(
      `insert into acervo.mapa_pericope_trecho (pericope_id, evangelho, inicio, fim) values
         ('secao-teste-a', 43, $1, $1), ('secao-teste-b', 43, $2, $2)`,
      [A1, A2],
    );

    // Falas (D-10): jesus, parcial e nao.
    await carga.query(
      `insert into acervo.mapa_fala (versiculo_id, estado) values
         ($1, 'jesus'), ($2, 'parcial'), ($3, 'nao'), ($4, 'jesus')`,
      [A1, A2, A3, B1],
    );
  }, 180_000);

  afterAll(async () => {
    await carga?.end().catch(() => {});
    await obterPool().end();
    if (banco) await removerBancoDeExecucao(banco.nome);
  });

  it("controle positivo: a fixture está no banco (seis versículos desenhados, duas seções, quatro falas)", async () => {
    const n = await carga.query<{ v: number; p: number; f: number }>(
      `select (select count(*) from acervo.texto_versiculo
                where texto_id = 'blivre-n4' and versiculo_id = any($1))::int as v,
              (select count(*) from acervo.mapa_pericope)::int as p,
              (select count(*) from acervo.mapa_fala)::int as f`,
      [[A1, A2, A3, B1, AT1, AT2]],
    );
    expect(n.rows[0]).toEqual({ v: 6, p: 2, f: 4 });
    // A edição exibida semeada é a n4 (datasets.yaml).
    const ed = await carga.query<{ e: string | null }>(
      "select edicao_exibida as e from acervo.conjunto_dados where id = 'biblia-livre'",
    );
    expect(ed.rows[0]?.e).toBe("n4");
  });

  it("'perdao', 'PERDÃO' e 'Perdão' acham os mesmos três versículos dos evangelhos (acento e caixa)", async () => {
    for (const termo of ["perdao", "PERDÃO", "Perdão"]) {
      const r = await buscarNoMapa({ termo });
      expect(r.totalVersiculos, termo).toBe(3);
      expect(r.totalPassagens, termo).toBe(3);
      expect(chavesDe(r), termo).toEqual([A1, A2, A3]);
      // O versículo de Atos com a mesma palavra NUNCA entra.
      expect(chavesDe(r), termo).not.toContain(AT1);
    }
  });

  it("o versículo vem INTEIRO, com um par de marcas sentinela em volta do achado; as marcas do texto saíram", async () => {
    const r = await buscarNoMapa({ termo: "perdao" });
    const texto = r.passagens[0]?.versiculos[0]?.texto ?? "";
    // Inteiro: do início ao fim da frase, não um recorte.
    expect(texto.startsWith("O ")).toBe(true);
    expect(texto.endsWith("aqui.")).toBe(true);
    expect(texto).toContain("quimérico");
    // O achado marcado é a palavra com acento, como está no texto.
    expect(achados(texto)).toEqual(["perdão"]);
    // As marcas que já vinham no conteúdo saíram: sobrou exatamente UM par, o do realce.
    expect(texto.split(MARCA_INICIO)).toHaveLength(2);
    expect(texto.split(MARCA_FIM)).toHaveLength(2);
    expect(texto).toContain("falso");
  });

  it("palavra só em livro fora dos evangelhos não acha nada; palavra inexistente e stopword devolvem zero", async () => {
    for (const termo of ["quimerafora", "zzqwxvbn", "de", "   "]) {
      const r = await buscarNoMapa({ termo });
      expect(r, termo).toEqual({
        passagens: [],
        totalVersiculos: 0,
        totalPassagens: 0,
        restante: 0,
        proximo: null,
      });
    }
  });

  it("agrupa por Passagem: seção de Robertson quando há, capítulo quando não, em ordem canônica", async () => {
    const r = await buscarNoMapa({ termo: "perdao" });
    expect(r.passagens.map((g) => g.pericopeId)).toEqual([
      "secao-teste-a",
      "secao-teste-b",
      null, // o grupo do capítulo não tem seção
    ]);
    const [ga, gb, gc] = r.passagens;
    expect(ga).toMatchObject({ titulo: "Seção A de teste", tituloPropostoPorIa: true });
    expect(ga?.versiculos.map((v) => v.chave)).toEqual([A1]);
    expect(gb).toMatchObject({ titulo: "Seção B de teste", tituloPropostoPorIa: true });
    expect(gb?.versiculos.map((v) => v.chave)).toEqual([A2]);
    // Grupo de capítulo: sem título de seção; início e fim dão a referência (João 2) para a tela.
    expect(gc).toMatchObject({ titulo: null, tituloPropostoPorIa: false, inicio: A3, fim: A3 });
    expect(gc?.versiculos.map((v) => v.chave)).toEqual([A3]);
  });

  it("'só falas de Jesus' fica com jesus e parcial (D-10); cada versículo traz o estado da fala", async () => {
    const todas = await buscarNoMapa({ termo: "perdao" });
    const falaDe = (chave: number) =>
      todas.passagens.flatMap((g) => g.versiculos).find((v) => v.chave === chave)?.fala;
    expect(falaDe(A1)).toBe("jesus");
    expect(falaDe(A2)).toBe("parcial");
    expect(falaDe(A3)).toBe("nao");

    const soFalas = await buscarNoMapa({ termo: "perdao", somenteFalas: true });
    expect(soFalas.totalVersiculos).toBe(2);
    expect(soFalas.totalPassagens).toBe(2);
    expect(chavesDe(soFalas)).toEqual([A1, A2]);
    // B1 é fala jesus mas NÃO tem a palavra: o filtro de fala nunca dispensa o termo.
    expect(chavesDe(soFalas)).not.toContain(B1);
    expect(chavesDe(soFalas)).not.toContain(A3);
  });

  it("lexemasExtras (vindos do dicionário, nunca do Estudante) ampliam a consulta por parâmetro", async () => {
    // O termo não existe; o lexema extra acha os três versículos (o caminho do plano 32, D-12).
    const r = await buscarNoMapa({ termo: "zzqwxvbn", lexemasExtras: ["perdao"] });
    expect(r.totalVersiculos).toBe(3);
    expect(chavesDe(r)).toEqual([A1, A2, A3]);
    // Dois lexemas ligados por OU: "quimerafora" só existe em Atos e continua fora.
    const dois = await buscarNoMapa({
      termo: "zzqwxvbn",
      lexemasExtras: ["perdao", "quimerafora"],
    });
    expect(dois.totalVersiculos).toBe(3);
    expect(chavesDe(dois)).not.toContain(AT2);
  });

  it("a consulta montada é só parâmetros: o termo nunca aparece no texto do SQL", async () => {
    const termo = 'perdao"; drop table acervo.mapa_fala; --';
    const semExtras = new PgDialect().sqlToQuery(
      consultaDaBuscaDoMapa({ termo, textoId: "blivre-n4", somenteFalas: false, deslocamento: 0 }),
    );
    expect(semExtras.sql).toContain("websearch_to_tsquery");
    expect(semExtras.sql).toContain("tsv_mapa @@");
    expect(semExtras.sql).not.toContain(termo);
    expect(semExtras.sql).not.toContain("|| to_tsquery"); // sem extras, só o websearch
    expect(semExtras.params).toContain(termo);

    const comExtras = new PgDialect().sqlToQuery(
      consultaDaBuscaDoMapa({
        termo,
        textoId: "blivre-n4",
        somenteFalas: true,
        deslocamento: 40,
        lexemasExtras: ["amar", "perdoar"],
      }),
    );
    expect(comExtras.sql).toContain("|| to_tsquery");
    expect(comExtras.sql).toContain("('jesus', 'parcial')");
    expect(comExtras.sql).not.toContain(termo);
    expect(comExtras.params).toContain(termo);
    expect(comExtras.params).toContain("amar | perdoar");
  });

  it("termo com aspas, operadores e SQL é só texto: nada quebra e a tabela continua lá", async () => {
    for (const termo of [
      "'; drop table acervo.mapa_fala; --",
      `"perdao" or ("x`,
      "perdao & | ! ( ) :* <->",
      "\\",
      "%_",
    ]) {
      await expect(buscarNoMapa({ termo }), termo).resolves.toBeDefined();
    }
    const n = await carga.query("select count(*)::int as n from acervo.mapa_fala");
    expect(n.rows[0]?.n).toBe(4);
    // Controle positivo do instrumento: a mesma consulta acha o que existe.
    expect((await buscarNoMapa({ termo: "perdao" })).totalVersiculos).toBe(3);
  });

  it("a edição consultada é a exibida: sem vetor para ela, erro de rótulo (guarda contra troca sem migração)", async () => {
    await carga.query(
      "update acervo.conjunto_dados set edicao_exibida = 'tr' where id = 'biblia-livre'",
    );
    try {
      await expect(buscarNoMapa({ termo: "perdao" })).rejects.toBeInstanceOf(ErroMapaBuscaSemVetor);
      const erro = await buscarNoMapa({ termo: "perdao" }).catch((e: unknown) => e);
      expect(erro).toBeInstanceOf(ErroMapaBuscaSemVetor);
      // O rótulo é fixo: o termo NUNCA entra na mensagem do erro.
      expect(String((erro as Error).message)).not.toContain("perdao");
      expect(String((erro as Error).message)).toMatch(/^MAPA_BUSCA_SEM_VETOR/);
    } finally {
      await carga.query(
        "update acervo.conjunto_dados set edicao_exibida = 'n4' where id = 'biblia-livre'",
      );
    }
    expect((await buscarNoMapa({ termo: "perdao" })).totalVersiculos).toBe(3);
  });

  it("20 GRUPOS por página: o restante diz quantas Passagens faltam e a página seguinte entrega o resto", async () => {
    expect(POR_PAGINA_BUSCA_MAPA).toBe(20);
    // 25 seções de Robertson de um versículo só, cada uma com a palavra do lote.
    for (let i = 1; i <= 25; i++) {
      const chave = 43003000 + i; // João 3:1-25
      await carga.query(
        "update acervo.texto_versiculo set conteudo = $1 where texto_id = 'blivre-n4' and versiculo_id = $2",
        [`Versículo ${i} do lote com abracadabrante agora.`, chave],
      );
      await carga.query(
        "insert into acervo.mapa_pericope (id, ordem, titulo_en) values ($1, $2, $3)",
        [`pag-${String(i).padStart(2, "0")}`, 100 + i, `Batch section ${i}`],
      );
      await carga.query(
        "insert into acervo.mapa_pericope_trecho (pericope_id, evangelho, inicio, fim) values ($1, 43, $2, $2)",
        [`pag-${String(i).padStart(2, "0")}`, chave],
      );
    }
    const primeira = await buscarNoMapa({ termo: "abracadabrante" });
    expect(primeira.totalPassagens).toBe(25);
    expect(primeira.totalVersiculos).toBe(25);
    expect(primeira.passagens).toHaveLength(20);
    expect(primeira.restante).toBe(5);
    expect(primeira.proximo).toBe(20);
    const segunda = await buscarNoMapa({ termo: "abracadabrante", deslocamento: 20 });
    expect(segunda.passagens).toHaveLength(5);
    expect(segunda.restante).toBe(0);
    expect(segunda.proximo).toBeNull();
    // Sem repetir nem pular: as duas páginas juntas têm as 25 Passagens distintas, em ordem canônica.
    const todas = [...primeira.passagens, ...segunda.passagens].map((g) => g.pericopeId);
    expect(new Set(todas).size).toBe(25);
    expect(chavesDe(primeira)[0]).toBe(43003001);
    expect(chavesDe(segunda).at(-1)).toBe(43003025);
  });

  // Achado do Codex no plano 03-38: a mesma seção de Robertson reúne trechos paralelos de vários evangelhos. O grupo é a seção
  // DENTRO de um evangelho, para que cada Passagem do resultado tenha o intervalo de UM livro (e portanto endereço).
  it("uma seção com trechos em dois evangelhos vira um grupo por evangelho, cada um dentro de um só livro", async () => {
    await semearTexto({ livros: [41] }, env);
    const MC = 41001001;
    const JO = 43004001;
    for (const [chave, conteudo] of [
      [MC, "A palavra transversalium aparece em Marcos."],
      [JO, "A palavra transversalium aparece em João."],
    ] as const) {
      await carga.query(
        "update acervo.texto_versiculo set conteudo = $1 where texto_id = 'blivre-n4' and versiculo_id = $2",
        [conteudo, chave],
      );
    }
    await carga.query(
      "insert into acervo.mapa_pericope (id, ordem, titulo_en) values ('secao-teste-cruzada', 9100, 'Cross-book section')",
    );
    await carga.query(
      `insert into acervo.mapa_pericope_trecho (pericope_id, evangelho, inicio, fim) values
         ('secao-teste-cruzada', 41, $1, $1), ('secao-teste-cruzada', 43, $2, $2)`,
      [MC, JO],
    );
    const r = await buscarNoMapa({ termo: "transversalium" });
    expect(r.totalPassagens).toBe(2);
    expect(r.totalVersiculos).toBe(2);
    expect(r.passagens.map((g) => g.pericopeId)).toEqual([
      "secao-teste-cruzada",
      "secao-teste-cruzada",
    ]);
    expect(r.passagens.map((g) => g.versiculos.map((v) => v.chave))).toEqual([[MC], [JO]]);
    for (const g of r.passagens) {
      expect(Math.floor(g.inicio / 1_000_000)).toBe(Math.floor(g.fim / 1_000_000));
    }
  });
});
