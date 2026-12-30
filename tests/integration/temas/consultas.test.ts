import pg from "pg";
import { afterAll, beforeAll, describe, expect, inject, it, vi } from "vitest";
import { obterPool } from "@/db/cliente";
import * as porta from "@/db/com-acervo";
import { urlDoPapel } from "@/db/url";
import { lerNotasDosIntervalos, lerTema } from "@/modules/temas/consultas";
import {
  type BancoDeExecucao,
  criarBancoPreparado,
  removerBancoDeExecucao,
} from "../../support/banco-local";

vi.mock("server-only", () => ({}));

const emNeon = () => inject("alvoBanco") === "neon";
const TEMA = "sermao-do-monte";
const HASH = "a".repeat(64);
let banco: BancoDeExecucao | undefined;
let carga: pg.Client;
let dono: pg.Client;
let fichaId: string;
let ausente: Awaited<ReturnType<typeof lerTema>>;
let leiturasDoAusente = 0;
const envAnterior = { ...process.env };

async function publicarFicha() {
  await carga.query(
    `select acervo.publicar_ficha_revisada_por_ia(fonte_id, conteudo_hash, $2)
       from acervo.ficha where fonte_id = $1`,
    [fichaId, 1],
  );
}

async function inserirNota(
  id: string,
  inicio: number,
  fim: number,
  ordem: number,
  tema = TEMA,
  variante = false,
) {
  await carga.query(
    `insert into conteudo.nota (id, tema_id, tipo, versiculo_inicio, versiculo_fim, ordem,
       titulo, resumo, texto, termo, transliteracao, testemunhos, grau,
       proposta_fornecedor, proposta_modelo, conferida_fornecedor, conferida_modelo, conferida_em, conteudo_hash)
     values ($1, $2, $3, $4, $5, $6, 'Nota de teste', 'Resumo de teste.', 'Texto de teste.', $7, $8, $9::jsonb,
       'disputada', 'fornecedor-a', 'familia-a, v1', 'fornecedor-b', 'familia-b, v1', '2026-12-30', $10)`,
    [
      id,
      tema,
      variante ? "variante" : "palavra",
      inicio,
      fim,
      ordem,
      variante ? null : "μακάριος",
      variante ? null : "makarios",
      JSON.stringify(
        variante
          ? [
              {
                sigla: "X",
                nome: "Testemunho de teste",
                leitura: "outra",
                detalhe: null,
                datacao: null,
              },
            ]
          : [],
      ),
      HASH,
    ],
  );
}

async function citarPassagem(
  id: string,
  inicio: number,
  fim = inicio,
  ordem = 1,
  texto: string | null = "blivre-n4",
) {
  await carga.query(
    `insert into conteudo.nota_citacao (nota_id, ordem, versiculo_inicio, versiculo_fim, texto_id)
       values ($1, $2, $3, $4, $5)`,
    [id, ordem, inicio, fim, texto],
  );
}

beforeAll(async () => {
  if (emNeon()) return;
  const preparado = await criarBancoPreparado();
  banco = preparado.banco;
  Object.assign(process.env, preparado.env);
  carga = new pg.Client({ connectionString: urlDoPapel("carga", { agrupada: false }) });
  dono = new pg.Client({ connectionString: urlDoPapel("migra", { agrupada: false }) });
  await carga.connect();
  await dono.connect();
  const espia = vi.spyOn(porta, "comAcervo");
  try {
    ausente = await lerTema(TEMA);
    leiturasDoAusente = espia.mock.calls.length;
  } finally {
    espia.mockRestore();
  }

  await carga.query(
    `insert into acervo.conjunto_dados
    (id, nome, versao, commit, licenca, url_licenca, sha256_lock, edicao_exibida)
    values ('biblia-livre', 'Dados de teste', '1', 'teste', 'cc-by-3.0-br', 'https://example.org/licenca', $1, 'tr')`,
    [HASH],
  );
  // A edição configurada é TR para provar que a comparação escolhe explicitamente n4 e TR.
  await carga.query(`insert into acervo.texto (id, conjunto_id, edicao, nome) values
    ('blivre-n4', 'biblia-livre', 'n4', 'Bíblia Livre'), ('blivre-tr', 'biblia-livre', 'tr', 'Bíblia Livre TR')`);
  await carga.query(
    "insert into acervo.livro (numero, nome, abreviacao, capitulos) values (40, 'Mateus', 'Mt', 28)",
  );
  const chaves = [40005003, 40005004, 40005005, 40005006, 40006013, 40007012, 40008001];
  for (const chave of chaves) {
    await carga.query(
      "insert into acervo.versiculo (id, livro, capitulo, numero) values ($1, 40, $2, $3)",
      [chave, Math.floor((chave % 1_000_000) / 1000), chave % 1000],
    );
    for (const edicao of ["blivre-n4", "blivre-tr"]) {
      const diferente = [40005004, 40007012, 40008001].includes(chave);
      await carga.query(
        `insert into acervo.texto_versiculo (texto_id, versiculo_id, conteudo, duvidoso, conteudo_hash)
        values ($1, $2, $3, $4, $5)`,
        [
          edicao,
          chave,
          diferente ? `Texto fictício ${edicao}.` : "Texto fictício igual.",
          edicao === "blivre-n4" && chave === 40006013,
          HASH,
        ],
      );
    }
  }
  await carga.query(
    `insert into conteudo.tema (id, nome, resumo, revisao) values
    ($1, 'O Sermão do Monte', 'Resumo.', 1), ('outro-tema', 'Outro Tema', 'Outro resumo.', 1)`,
    [TEMA],
  );
  await carga.query(
    `insert into conteudo.trilha (id, nome, ordem, descricao) values ('trilha-teste', 'Trilha de teste', 98, 'Descrição.')`,
  );
  const estudo = await carga.query<{ id: string }>(
    `insert into conteudo.estudo
    (slug, trilha_id, ordem, titulo, minutos, recorte, corpo_md, conteudo_hash)
    values ('estudo-teste', 'trilha-teste', 1, 'Estudo de teste', 7, 'devocional', $1, $2) returning id`,
    ["CORPO_QUE_NAO_DEVE_SAIR", HASH],
  );
  const estudoId = estudo.rows[0]?.id;
  await carga.query(
    "insert into conteudo.tema_estudo (tema_id, ordem, estudo_id) values ($1, 1, $2)",
    [TEMA, estudoId],
  );
  await carga.query(
    `insert into conteudo.estudo_passagem (estudo_id, ordem, versiculo_inicio, versiculo_fim, referencia_texto)
    values ($1, 1, 40005003, 40005005, 'Mateus 5:3-5')`,
    [estudoId],
  );
  await carga.query(
    `insert into conteudo.tema_termo (tema_id, ordem, termo, definicao) values ($1, 1, 'Manuscrito', 'Definição editorial.')`,
    [TEMA],
  );

  const fonte = await carga.query<{ id: string }>(`insert into acervo.fonte
    (slug, titulo, autor, nivel, tipo_texto, idioma, obra_protegida, publicada, limites_pt)
    values ('lexico-teste', 'Léxico de teste', 'Autoria de teste', 'academica', 'ficha', 'en', true, false, 'Limites.') returning id`);
  fichaId = fonte.rows[0]?.id as string;
  await carga.query(
    `insert into acervo.ficha (fonte_id, edicao_consultada, ano, editora, tese_pt, idioma_trechos, localizador, conteudo_hash)
    values ($1, 'Edição de teste', 2001, 'Editora de teste', 'Tese de teste.', 'en', 'verbete', $2)`,
    [fichaId, HASH],
  );
  await carga.query(
    `insert into acervo.ficha_item (id, ficha_id, tipo, ordem, texto_pt, pagina_texto, confianca, conteudo_hash)
    values ('lexico-teste/argumento-1', $1, 'argumento', 1, 'Argumento de teste.', 'G3107', 'media', $2)`,
    [fichaId, HASH],
  );
  await publicarFicha();
  const integral = await carga.query<{ id: string }>(`insert into acervo.fonte
    (slug, titulo, autor, nivel, tipo_texto, idioma, obra_protegida, publicada, limites_pt, licenca, origem_url, edicao)
    values ('integral-teste', 'Fonte integral de teste', null, 'primaria', 'integral', 'en', false, true, 'Limites.',
      'dominio-publico', 'https://example.org/obra', 'Edição integral de teste') returning id`);
  await carga.query(
    `insert into acervo.fonte_secao (id, fonte_id, ordem, titulo, slug)
    values ('integral-teste/s1', $1, 1, 'Seção', 's1')`,
    [integral.rows[0]?.id],
  );
  await carga.query(`insert into acervo.fonte_paragrafo (id, secao_id, ordem, texto, ref, idioma)
    values ('integral-teste/p1', 'integral-teste/s1', 1, 'Texto inventado.', 'p39', 'en')`);

  await inserirNota("nota-ficha", 40005003, 40005004, 30);
  await inserirNota("nota-variante", 40005004, 40005004, 20, TEMA, true);
  await inserirNota("nota-integral", 40005005, 40005005, 10);
  await inserirNota("nota-sem-citacao", 40005006, 40005006, 40);
  await inserirNota("nota-outro-tema", 40005006, 40005006, 1, "outro-tema");
  await carga.query(`insert into conteudo.nota_citacao (nota_id, ordem, ficha_item_id, trecho, idioma) values
    ('nota-ficha', 1, 'lexico-teste/argumento-1', 'Trecho inventado.', 'en'),
    ('nota-variante', 1, 'lexico-teste/argumento-1', null, null)`);
  await citarPassagem("nota-variante", 40005004, 40005004, 2, "blivre-tr");
  await citarPassagem("nota-outro-tema", 40005006, 40005006, 1, null);
  await carga.query(`insert into conteudo.nota_citacao (nota_id, ordem, fonte_paragrafo_id)
    values ('nota-integral', 1, 'integral-teste/p1')`);
}, 120_000);

afterAll(async () => {
  vi.restoreAllMocks();
  for (const c of [carga, dono]) await c?.end().catch(() => {});
  if (banco) {
    await obterPool().end();
    await removerBancoDeExecucao(banco.nome);
  }
  for (const chave of Object.keys(process.env))
    if (!(chave in envAnterior)) delete process.env[chave];
  Object.assign(process.env, envAnterior);
});

describe.skipIf(emNeon())("leitura pública dos Temas como jnf_app", () => {
  it("id inexistente ou fora da lista não consulta, mesmo quando há Tema fora da lista no banco", async () => {
    const espia = vi.spyOn(porta, "comAcervo");
    try {
      for (const id of ["tema-inexistente", "outro-tema", "sermao-do-monte' or true --"]) {
        expect(await lerTema(id)).toBeNull();
      }
      expect(espia).not.toHaveBeenCalled();
    } finally {
      espia.mockRestore();
    }
    expect(ausente).toBeNull();
    expect(leiturasDoAusente).toBe(1);
  });
  it("devolve metadados, Passagens, glossário, Fonte, Nível e conferência serializável, sem corpo de Estudo", async () => {
    const t = await lerTema(TEMA);
    expect(t?.estudos).toEqual([
      {
        slug: "estudo-teste",
        titulo: "Estudo de teste",
        minutos: 7,
        ordem: 1,
        trilha: { id: "trilha-teste", nome: "Trilha de teste" },
        passagens: [{ referenciaTexto: "Mateus 5:3-5", inicio: 40005003, fim: 40005005 }],
      },
    ]);
    expect(JSON.stringify(t)).not.toMatch(/corpo_md|corpoMd|CORPO_QUE_NAO_DEVE_SAIR/);
    expect(t?.notas[0]).toMatchObject({
      palavra: { termo: "μακάριος", transliteracao: "makarios" },
      conferencia: { conferidaEm: "2026-12-30" },
      citacoes: [
        {
          localizador: "verbete G3107",
          nivel: "academica",
          fonte: {
            slug: "lexico-teste",
            titulo: "Léxico de teste",
            autor: "Autoria de teste",
            nivel: "academica",
          },
        },
      ],
    });
    expect(t?.glossario).toContainEqual({
      termo: "Manuscrito",
      definicao: "Definição editorial.",
      transliteracao: null,
      notaId: null,
    });
    expect(t?.glossario).toContainEqual({
      termo: "μακάριος",
      definicao: "Resumo de teste.",
      transliteracao: "makarios",
      notaId: "nota-ficha",
    });
    expect(t?.fontes).toHaveLength(2);
    expect(t?.fontes.find((f) => f.slug === "lexico-teste")?.edicaoConsultada).toBe(
      "Edição de teste",
    );
    expect(t?.fontes.find((f) => f.slug === "integral-teste")?.edicaoConsultada).toBe(
      "Edição integral de teste",
    );
  });
  it("ordena notas por versículo, e não pela ordem editorial, e não devolve nota sem Citação", async () => {
    expect((await lerTema(TEMA))?.notas.map((n) => n.id)).toEqual([
      "nota-ficha",
      "nota-variante",
      "nota-integral",
    ]);
  });
  it("controle negativo e positivo: retirar a marca esconde nota, glossário e Fonte; repor os faz voltar", async () => {
    expect((await lerTema(TEMA))?.notas.some((n) => n.id === "nota-ficha")).toBe(true);
    await dono.query("delete from acervo.publicacao_ia_ficha where ficha_id = $1", [fichaId]);
    try {
      const t = await lerTema(TEMA);
      expect(t?.notas.some((n) => n.id === "nota-ficha")).toBe(false);
      expect(t?.glossario.some((g) => g.notaId === "nota-ficha")).toBe(false);
      expect(t?.fontes.some((f) => f.slug === "lexico-teste")).toBe(false);
      // Uma Citação de Passagem ainda sustenta a nota de variante; a Citação oculta não vaza.
      expect(t?.notas.find((n) => n.id === "nota-variante")?.citacoes).toMatchObject([
        {
          alvo: "passagem",
          fonte: null,
          nivel: "primaria",
          nomeDaFonte: "Bíblia Livre TR",
          localizador: "Mateus 5:4",
        },
      ]);
      expect(await lerNotasDosIntervalos([{ inicio: 40005003, fim: 40005003 }])).toEqual([]);
    } finally {
      await publicarFicha();
    }
    expect((await lerTema(TEMA))?.notas.some((n) => n.id === "nota-ficha")).toBe(true);
  });
  it("Fonte integral não publicada deixa de sustentar nota; publicar de novo restaura", async () => {
    await carga.query("update acervo.fonte set publicada = $1 where slug = $2", [
      false,
      "integral-teste",
    ]);
    try {
      const t = await lerTema(TEMA);
      expect(t?.notas.some((n) => n.id === "nota-integral")).toBe(false);
      expect(t?.fontes.some((f) => f.slug === "integral-teste")).toBe(false);
    } finally {
      await carga.query("update acervo.fonte set publicada = $1 where slug = $2", [
        true,
        "integral-teste",
      ]);
    }
    expect((await lerTema(TEMA))?.notas.some((n) => n.id === "nota-integral")).toBe(true);
  });
  it("compara só diferenças de Mt 5–7, inclusive sem notas ou Estudos, e associa somente nota de variante", async () => {
    const linhas = (await lerTema(TEMA))?.comparacao;
    expect(linhas?.map((l) => l.chave)).toEqual([40005004, 40006013, 40007012]);
    expect(linhas?.map((l) => l.notaId)).toEqual(["nota-variante", null, null]);
    expect(linhas?.[0]).toMatchObject({
      exibida: "Texto fictício blivre-n4.",
      recebida: "Texto fictício blivre-tr.",
    });
    expect(linhas?.[1]?.duvidosoNaExibida).toBe(true);
  });
  it("intervalos casam por sobreposição inclusiva, sem duplicar notas e sem filtrar por Tema", async () => {
    expect(
      (await lerNotasDosIntervalos([{ inicio: 40005004, fim: 40005004 }])).map((n) => n.id),
    ).toEqual(["nota-ficha", "nota-variante"]);
    expect(
      (
        await lerNotasDosIntervalos([
          { inicio: 40005004, fim: 40005004 },
          { inicio: 40005003, fim: 40005006 },
        ])
      ).map((n) => n.id),
    ).toEqual(["nota-ficha", "nota-variante", "nota-integral", "nota-outro-tema"]);
    const notas = await lerNotasDosIntervalos([{ inicio: 40005006, fim: 40005006 }]);
    expect(notas.map((n) => n.id)).toEqual(["nota-outro-tema"]);
    expect(notas[0]?.citacoes[0]).toMatchObject({
      nomeDaFonte: "Bíblia Livre",
      localizador: "Mateus 5:6",
    });
    expect(await lerNotasDosIntervalos([{ inicio: 40008001, fim: 40008001 }])).toEqual([]);
    expect(await lerNotasDosIntervalos([])).toEqual([]);
  });
});
