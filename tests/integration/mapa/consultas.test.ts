import { createHash } from "node:crypto";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { obterPool } from "@/db/cliente";
import { urlDoPapel } from "../../../src/db/url";
import {
  type BancoDeExecucao,
  criarBancoPreparado,
  removerBancoDeExecucao,
} from "../../support/banco-local";
import { semearTexto } from "../../support/preparar-banco";
import { criarSessaoDeTeste } from "../../support/sessao-admin-banco";

// Consultas de leitura das telas de Passagem e de nó (plano 03-33; MAPA-05, MAPA-10, D-20, D-22).
// O painel agrupa as Ligações por tipo na ordem fixa, com contagem e as cinco primeiras por grupo
// (40 em 40 no grupo expandido); o entorno junta versículos contíguos da mesma origem em
// intervalos, agrupa por evangelho em ordem canônica e pagina de 40 em 40; "Explorar" lista os
// nós em ordem alfabética pt-BR com a contagem de Passagens. A visibilidade é a da política de
// linha: Ligação `exibir = false` ou `removida` não aparece nem na contagem, e Tema sem Ligação
// visível não aparece em lista, em "Explorar" nem como nó (null → a rota responde 404). Linhas
// semeadas pelo papel de carga, uma por tipo e por situação, inclusive as escondidas. Banco
// descartável SÓ deste arquivo; local apenas.

const emNeon = () => inject("alvoBanco") === "neon";

const sha = (t: string) => createHash("sha256").update(t).digest("hex");

// Chaves da fixture (BBCCCVVV): Mateus = 40, Marcos = 41, Lucas = 42, João = 43, Atos = 44.
const MT_14_13 = 40014013;
const MT_14_21 = 40014021;
const MC_6_32 = 41006032;
const MC_6_44 = 41006044;

type LinhaLigacao = {
  tipo: string;
  a_inicio: number;
  a_fim: number;
  b_tipo: string;
  b_id: string | null;
  b_inicio: number | null;
  b_fim: number | null;
  origem: string;
  conjunto_ou_metodo: string;
  versao_do_dado: string;
  votos: number | null;
  evento_id: string | null;
  estado_revisao: string;
  revisado_em: string | null;
  exibir: boolean;
  chave_natural: string;
};

let proxima = 0;
/** Uma Ligação extraída de passagem a passagem, válida; cada chamada tem chave natural nova. */
function ligacao(sobre: Partial<LinhaLigacao> = {}): LinhaLigacao {
  proxima += 1;
  return {
    tipo: "paralela",
    a_inicio: MT_14_13,
    a_fim: MT_14_21,
    b_tipo: "passagem",
    b_id: null,
    b_inicio: MC_6_32,
    b_fim: MC_6_44,
    origem: "extraida",
    conjunto_ou_metodo: "theographic",
    versao_do_dado: "v0",
    votos: null,
    evento_id: null,
    estado_revisao: "nao_revisada",
    revisado_em: null,
    exibir: true,
    chave_natural: `consultas-${proxima}`,
    ...sobre,
  };
}

const COLUNAS = [
  "tipo",
  "a_inicio",
  "a_fim",
  "b_tipo",
  "b_id",
  "b_inicio",
  "b_fim",
  "origem",
  "conjunto_ou_metodo",
  "versao_do_dado",
  "votos",
  "evento_id",
  "estado_revisao",
  "revisado_em",
  "exibir",
  "chave_natural",
] as const;

const SQL_INSERIR = `insert into acervo.mapa_ligacao (${COLUNAS.join(", ")})
  values (${COLUNAS.map((_, i) => `$${i + 1}`).join(", ")})`;
const valores = (l: LinhaLigacao) => COLUNAS.map((c) => l[c]);

/** Varre as chaves de um objeto devolvido (recursivo): nenhum nome de data do Theographic. */
function chavesDe(valor: unknown, em = new Set<string>()): Set<string> {
  if (Array.isArray(valor)) {
    for (const item of valor) chavesDe(item, em);
  } else if (valor !== null && typeof valor === "object" && !(valor instanceof Date)) {
    for (const [chave, conteudo] of Object.entries(valor)) {
      em.add(chave);
      chavesDe(conteudo, em);
    }
  }
  return em;
}

const PROIBIDA = /(date|year|ano|dt|data)/i;

describe.skipIf(emNeon())("consultas do painel, do entorno e de Explorar (plano 03-33)", () => {
  let banco: BancoDeExecucao | undefined;
  let env: Record<string, string> = {};
  let admin: pg.Client;
  let carga: pg.Client;
  let sessaoAdmin = "";
  let ligacoesDaPassagem: typeof import("@/modules/mapa/consultas").ligacoesDaPassagem;
  let entornoDoNo: typeof import("@/modules/mapa/consultas").entornoDoNo;
  let listarNosParaExplorar: typeof import("@/modules/mapa/consultas").listarNosParaExplorar;

  const inserir = (l: LinhaLigacao) => carga.query(SQL_INSERIR, valores(l));

  /** Uma Fonte integral publicada com uma seção e um parágrafo. */
  async function fonteComParagrafo(slug: string, publicada = true) {
    const f = await admin.query<{ id: string }>(
      `insert into acervo.fonte (nivel, titulo, slug, tipo_texto, idioma, licenca, origem_url, publicada)
       values ('primaria', $1, $2, 'integral', 'en', 'dominio-publico', 'https://exemplo.invalid/o', $3) returning id`,
      [`Obra do Mapa ${slug}`, slug, publicada],
    );
    const fonteId = f.rows[0]?.id as string;
    await admin.query(
      "insert into acervo.fonte_secao (id, fonte_id, ordem, titulo, slug) values ($1, $2, 1, 'Seção da fonte', 'secao')",
      [`${slug}/secao`, fonteId],
    );
    await admin.query(
      `insert into acervo.fonte_paragrafo (id, secao_id, ordem, texto, ref, idioma)
       values ($1, $2, 1, 'An invented sentence for a made-up source.', '1.1', 'en')`,
      [`${slug}/1.1`, `${slug}/secao`],
    );
    return { fonteId, paragrafo: `${slug}/1.1` };
  }

  const afirmacao = (id: string, estudoId: string) =>
    admin.query(
      "insert into acervo.afirmacao (id, estudo_id, texto, texto_hash, ordem) values ($1, $2, $3, $4, 1)",
      [id, estudoId, `Frase de ${id}`, sha(id)],
    );
  const citar = (af: string, paragrafo: string) =>
    carga.query(
      "insert into acervo.citacao (afirmacao_id, fonte_paragrafo_id, trecho, idioma, ordem) values ($1, $2, 'An invented sentence', 'en', 1)",
      [af, paragrafo],
    );
  const hashDoTexto = async (a: string) =>
    (
      (await admin.query("select texto_hash from acervo.afirmacao where id = $1", [a])).rows[0] as {
        texto_hash: string;
      }
    ).texto_hash;
  const hashDasCitacoes = async (a: string) =>
    ((await admin.query("select acervo.hash_citacoes($1) as h", [a])).rows[0] as { h: string }).h;

  /** Aprovação humana pela função do banco, com a sessão de Admin com segundo fator. */
  async function aprovar(a: string) {
    const c = new pg.Client({ connectionString: urlDoPapel("app", { agrupada: false }, env) });
    await c.connect();
    try {
      await c.query("select acervo.aprovar_afirmacao($1::uuid, $2, $3, 'consenso', $4)", [
        sessaoAdmin,
        a,
        await hashDoTexto(a),
        await hashDasCitacoes(a),
      ]);
    } finally {
      await c.end().catch(() => {});
    }
  }

  /** Marca de "revisada por IA" pela função do banco chamada pela carga. */
  async function marcarRevisadaPorIa(a: string) {
    await carga.query("select acervo.publicar_grau_revisado_por_ia($1, $2, 'consenso', $3, 1)", [
      a,
      await hashDoTexto(a),
      await hashDasCitacoes(a),
    ]);
  }

  beforeAll(async () => {
    const preparado = await criarBancoPreparado();
    banco = preparado.banco;
    env = preparado.env;
    Object.assign(process.env, preparado.env);
    admin = new pg.Client({ connectionString: banco.url });
    await admin.connect();
    carga = new pg.Client({ connectionString: urlDoPapel("carga", { agrupada: false }, env) });
    await carga.connect();
    sessaoAdmin = (await criarSessaoDeTeste(admin, "admin-com-segundo-fator")).sessaoId;
    // As Passagens dos Estudos (estudo_passagem tem FK ao versículo): Mateus e Marcos.
    await semearTexto({ livros: [40, 41] }, env);

    // Nós da fixture.
    await carga.query(
      `insert into acervo.mapa_pessoa (id, nome_en, nome_pt, tem_forma_consagrada) values
         ('pessoa-pedro', 'Peter', 'Pedro', true),
         ('pessoa-joao', 'John', null, false),
         ('pessoa-ana', 'Anna', 'Ana', true),
         ('pessoa-maria', 'Mary', 'Maria', true),
         ('pessoa-hub', 'Hub Person', null, false),
         ('pessoa-vazia', 'Empty Person', null, false)`,
    );
    await carga.query(
      `insert into acervo.mapa_lugar (id, nome_en, nome_pt, tem_forma_consagrada) values
         ('lugar-genesare', 'Gennesaret', 'Genesaré', true)`,
    );
    await carga.query(
      `insert into acervo.mapa_tema (id, nome_pt, ordem) values
         ('tema-pao', 'Pão', 1), ('tema-escondido', 'Tema escondido', 2), ('tema-removido', 'Tema removido', 3)`,
    );
    await carga.query(
      `insert into acervo.mapa_evento (id, titulo_en, titulo_pt, ordem) values
         ('evento-teste', 'Feeding of the five thousand', 'A alimentação dos cinco mil', 50)`,
    );
    await carga.query(
      `insert into acervo.mapa_pericope (id, ordem, titulo_en, titulo_pt) values
         ('secao-robertson-teste', 9001, 'Section X', 'Seção X de teste')`,
    );

    // ── Ligações do painel (a = Mt 14:13-21, salvo dito) ──
    const agora = new Date().toISOString();
    await inserir(ligacao({ chave_natural: "paralela-evento", evento_id: "evento-teste" }));
    await inserir(
      ligacao({
        chave_natural: "paralela-robertson",
        origem: "inferida",
        conjunto_ou_metodo: "robertson-1922",
        b_tipo: "pericope",
        b_id: "secao-robertson-teste",
        b_inicio: null,
        b_fim: null,
        estado_revisao: "confirmada",
        revisado_em: agora,
      }),
    );
    // 45 referências cruzadas extraídas, votos 99 a 55 (paginação do grupo expandido).
    for (let i = 1; i <= 45; i += 1) {
      await inserir(
        ligacao({
          chave_natural: `ref-lote-${i}`,
          tipo: "referencia_cruzada",
          conjunto_ou_metodo: "openbible-referencias",
          b_inicio: 42001000 + i,
          b_fim: 42001000 + i,
          votos: 100 - i,
        }),
      );
    }
    await inserir(
      ligacao({
        chave_natural: "ref-empate-a",
        tipo: "referencia_cruzada",
        conjunto_ou_metodo: "openbible-referencias",
        b_inicio: 41001145,
        b_fim: 41001145,
        votos: 42,
      }),
    );
    await inserir(
      ligacao({
        chave_natural: "ref-empate-b",
        tipo: "referencia_cruzada",
        conjunto_ou_metodo: "openbible-referencias",
        b_inicio: 42009010,
        b_fim: 42009010,
        votos: 42,
      }),
    );
    await inserir(
      ligacao({
        chave_natural: "ref-sem-votos",
        tipo: "referencia_cruzada",
        conjunto_ou_metodo: "openbible-referencias",
        b_inicio: 43006001,
        b_fim: 43006001,
      }),
    );
    await inserir(
      ligacao({
        chave_natural: "ref-inferida-forte",
        tipo: "referencia_cruzada",
        origem: "inferida",
        conjunto_ou_metodo: "robertson-1922",
        b_inicio: 43002001,
        b_fim: 43002001,
        votos: 999,
      }),
    );
    // Controle negativo: oculta e removida NUNCA aparecem nem contam.
    await inserir(
      ligacao({
        chave_natural: "ref-oculta",
        tipo: "referencia_cruzada",
        conjunto_ou_metodo: "openbible-referencias",
        b_inicio: 43003003,
        b_fim: 43003003,
        exibir: false,
      }),
    );
    await inserir(
      ligacao({
        chave_natural: "ref-removida",
        tipo: "referencia_cruzada",
        origem: "inferida",
        conjunto_ou_metodo: "robertson-1922",
        b_inicio: 43003004,
        b_fim: 43003004,
        estado_revisao: "removida",
        revisado_em: agora,
      }),
    );
    // Pessoas: Pedro toca dois versículos do intervalo (uma linha só); João, um.
    await inserir(
      ligacao({
        chave_natural: "painel-pedro-1",
        tipo: "pessoa",
        b_tipo: "pessoa",
        b_id: "pessoa-pedro",
        b_inicio: null,
        b_fim: null,
        a_inicio: MT_14_13,
        a_fim: MT_14_13,
      }),
    );
    await inserir(
      ligacao({
        chave_natural: "painel-pedro-2",
        tipo: "pessoa",
        b_tipo: "pessoa",
        b_id: "pessoa-pedro",
        b_inicio: null,
        b_fim: null,
        a_inicio: 40014020,
        a_fim: 40014020,
      }),
    );
    await inserir(
      ligacao({
        chave_natural: "painel-joao",
        tipo: "pessoa",
        b_tipo: "pessoa",
        b_id: "pessoa-joao",
        b_inicio: null,
        b_fim: null,
        a_inicio: 40014015,
        a_fim: 40014015,
      }),
    );
    // João FORA do intervalo do painel (Mt 3:13): não aparece no painel de Mt 14.
    await inserir(
      ligacao({
        chave_natural: "fora-do-intervalo",
        tipo: "pessoa",
        b_tipo: "pessoa",
        b_id: "pessoa-joao",
        b_inicio: null,
        b_fim: null,
        a_inicio: 40003013,
        a_fim: 40003013,
      }),
    );
    // Lugar que toca o intervalo pela ponta (a = 14:21-25): entra (basta sobrepor um versículo).
    await inserir(
      ligacao({
        chave_natural: "painel-genesare",
        tipo: "lugar",
        b_tipo: "lugar",
        b_id: "lugar-genesare",
        b_inicio: null,
        b_fim: null,
        a_inicio: MT_14_21,
        a_fim: 40014025,
      }),
    );
    // Temas: um visível, um oculto (exibir = false), um removido.
    await inserir(
      ligacao({
        chave_natural: "painel-tema-pao",
        tipo: "tema",
        b_tipo: "tema",
        b_id: "tema-pao",
        b_inicio: null,
        b_fim: null,
        origem: "inferida",
        conjunto_ou_metodo: "tema-dois-modelos",
      }),
    );
    await inserir(
      ligacao({
        chave_natural: "tema-oculto",
        tipo: "tema",
        b_tipo: "tema",
        b_id: "tema-escondido",
        b_inicio: null,
        b_fim: null,
        origem: "inferida",
        conjunto_ou_metodo: "tema-dois-modelos",
        exibir: false,
      }),
    );
    await inserir(
      ligacao({
        chave_natural: "tema-removido",
        tipo: "tema",
        b_tipo: "tema",
        b_id: "tema-removido",
        b_inicio: null,
        b_fim: null,
        origem: "inferida",
        conjunto_ou_metodo: "tema-dois-modelos",
        estado_revisao: "removida",
        revisado_em: agora,
      }),
    );

    // ── Ligações do entorno ──
    // Maria: versículos contíguos (3:13-15), capítulo cruzado (3:17 é o último, cola em 4:1),
    // Marcos e um versículo de Atos (fora dos evangelhos: nunca entra).
    for (const [i, a] of [
      40003013, 40003014, 40003015, 40003017, 40004001, 41006032, 41006033, 44001001,
    ].entries()) {
      await inserir(
        ligacao({
          chave_natural: `entorno-maria-${i}`,
          tipo: "pessoa",
          b_tipo: "pessoa",
          b_id: "pessoa-maria",
          b_inicio: null,
          b_fim: null,
          a_inicio: a,
          a_fim: a,
        }),
      );
    }
    // Hub: 41 versículos (Mt 1:1-25 e 2:1-16) alternando o conjunto: cada versículo é um intervalo.
    const versosDoHub = [
      ...Array.from({ length: 25 }, (_, i) => 40001001 + i),
      ...Array.from({ length: 16 }, (_, i) => 40002001 + i),
    ];
    for (const [i, a] of versosDoHub.entries()) {
      await inserir(
        ligacao({
          chave_natural: `entorno-hub-${i}`,
          tipo: "pessoa",
          b_tipo: "pessoa",
          b_id: "pessoa-hub",
          b_inicio: null,
          b_fim: null,
          a_inicio: a,
          a_fim: a,
          conjunto_ou_metodo: i % 2 === 0 ? "theographic" : "conjunto-alternativo",
        }),
      );
    }
    // Tema do entorno: dois estados de revisão colados (não se misturam num intervalo só) e um oculto.
    await inserir(
      ligacao({
        chave_natural: "entorno-tema-1",
        tipo: "tema",
        b_tipo: "tema",
        b_id: "tema-pao",
        b_inicio: null,
        b_fim: null,
        origem: "inferida",
        conjunto_ou_metodo: "tema-dois-modelos",
        a_inicio: 40003013,
        a_fim: 40003013,
      }),
    );
    await inserir(
      ligacao({
        chave_natural: "entorno-tema-2",
        tipo: "tema",
        b_tipo: "tema",
        b_id: "tema-pao",
        b_inicio: null,
        b_fim: null,
        origem: "inferida",
        conjunto_ou_metodo: "tema-dois-modelos",
        estado_revisao: "confirmada",
        revisado_em: agora,
        a_inicio: 40003014,
        a_fim: 40003014,
      }),
    );
    await inserir(
      ligacao({
        chave_natural: "entorno-tema-oculto",
        tipo: "tema",
        b_tipo: "tema",
        b_id: "tema-pao",
        b_inicio: null,
        b_fim: null,
        origem: "inferida",
        conjunto_ou_metodo: "tema-dois-modelos",
        exibir: false,
        a_inicio: 40003015,
        a_fim: 40003015,
      }),
    );

    // ── Fontes (a visão security_invoker sobre as Citações) ──
    await admin.query(
      "insert into conteudo.trilha (id, nome, ordem, descricao) values ('trilha-mapa-33', 'Trilha do mapa', 96, 'x')",
    );
    const estudoA = (
      await admin.query<{ id: string }>(
        `insert into conteudo.estudo (slug, trilha_id, ordem, titulo, recorte, corpo_md, conteudo_hash)
         values ('estudo-mapa-33-a', 'trilha-mapa-33', 1, 'Estudo A do mapa', 'devocional', 'x', $1) returning id`,
        [sha("estudo-mapa-33-a")],
      )
    ).rows[0]?.id as string;
    const estudoB = (
      await admin.query<{ id: string }>(
        `insert into conteudo.estudo (slug, trilha_id, ordem, titulo, recorte, corpo_md, conteudo_hash)
         values ('estudo-mapa-33-b', 'trilha-mapa-33', 2, 'Estudo B do mapa', 'devocional', 'x', $1) returning id`,
        [sha("estudo-mapa-33-b")],
      )
    ).rows[0]?.id as string;
    await admin.query(
      `insert into conteudo.estudo_passagem (estudo_id, ordem, versiculo_inicio, versiculo_fim, referencia_texto)
       values ($1, 1, $2, $3, 'Mt 14:13-21'), ($1, 2, $4, $5, 'Mc 6:32-44'), ($6, 1, $2, $3, 'Mt 14:13-21')`,
      [estudoA, MT_14_13, MT_14_21, MC_6_32, MC_6_44, estudoB],
    );
    const fonteA = await fonteComParagrafo("fonte-mapa-a");
    const fonteB = await fonteComParagrafo("fonte-mapa-b");
    const fonteC = await fonteComParagrafo("fonte-mapa-c", false); // não publicada
    await fonteComParagrafo("fonte-mapa-d"); // publicada, sem nenhuma Citação
    // Duas Afirmações do Estudo A citam o MESMO parágrafo da Fonte A (dedupe da linha).
    await afirmacao("af-mapa-a1", estudoA);
    await afirmacao("af-mapa-a2", estudoA);
    await afirmacao("af-mapa-b1", estudoB);
    await afirmacao("af-mapa-c1", estudoA);
    await citar("af-mapa-a1", fonteA.paragrafo);
    await citar("af-mapa-a2", fonteA.paragrafo);
    await citar("af-mapa-b1", fonteB.paragrafo);
    await citar("af-mapa-c1", fonteC.paragrafo);
    await aprovar("af-mapa-a1");
    await aprovar("af-mapa-a2");
    await marcarRevisadaPorIa("af-mapa-b1");
    // af-mapa-c1 fica só em rascunho: nunca aparece.

    ({ ligacoesDaPassagem, entornoDoNo, listarNosParaExplorar } = await import(
      "@/modules/mapa/consultas"
    ));
  }, 300_000);

  afterAll(async () => {
    for (const c of [carga, admin]) await c?.end().catch(() => {});
    await obterPool().end();
    if (banco) await removerBancoDeExecucao(banco.nome);
  });

  describe("ligacoesDaPassagem: o painel (MAPA-10)", () => {
    it("agrupa por tipo na ordem fixa, com contagem, e só os grupos que têm ligação", async () => {
      const painel = await ligacoesDaPassagem({ inicio: MT_14_13, fim: MT_14_21 });
      expect(Object.keys(painel.grupos)).toEqual([
        "paralelas",
        "referenciasCruzadas",
        "pessoas",
        "lugares",
        "temas",
        "fontes",
      ]);
      // 2 paralelas + 49 referências visíveis + 2 pessoas + 1 lugar + 1 tema + 2 fontes.
      expect(painel.total).toBe(2 + 49 + 2 + 1 + 1 + 2);
      expect(painel.grupos.paralelas?.total).toBe(2);
      expect(painel.grupos.referenciasCruzadas?.total).toBe(49);
      expect(painel.grupos.pessoas?.total).toBe(2);
      expect(painel.grupos.lugares?.total).toBe(1);
      expect(painel.grupos.temas?.total).toBe(1);
      expect(painel.grupos.fontes?.total).toBe(2);
    });

    it("as cinco primeiras por grupo: extraídas primeiro, depois votos, depois a ordem do texto", async () => {
      const painel = await ligacoesDaPassagem({ inicio: MT_14_13, fim: MT_14_21 });
      const refs = painel.grupos.referenciasCruzadas?.linhas ?? [];
      expect(refs).toHaveLength(5);
      expect(refs.map((r) => r.votos)).toEqual([99, 98, 97, 96, 95]);
      // Pessoas: Pedro (dois versículos) é uma linha só; sem votos, manda a ordem do texto.
      const pessoas = painel.grupos.pessoas?.linhas ?? [];
      expect(pessoas.map((p) => p.id)).toEqual(["pessoa-pedro", "pessoa-joao"]);
      expect(pessoas[0]?.nome).toBe("Pedro");
      expect(pessoas[0]?.nomeOriginal).toBe("Peter");
      expect(pessoas[1]?.nome).toBe("John"); // sem forma em português: o nome original
      expect(pessoas[1]?.nomeOriginal).toBeNull();
    });

    it("paralelas trazem o alvo e o título do evento ou da seção; referências trazem votos", async () => {
      const painel = await ligacoesDaPassagem({ inicio: MT_14_13, fim: MT_14_21 });
      const [evento, robertson] = painel.grupos.paralelas?.linhas ?? [];
      expect(evento).toMatchObject({
        origem: "extraida",
        chave: "theographic",
        titulo: "A alimentação dos cinco mil",
        estadoRevisao: "nao_revisada",
        revisadaEm: null,
        alvo: { tipo: "passagem", inicio: MC_6_32, fim: MC_6_44 },
      });
      expect(robertson).toMatchObject({
        origem: "inferida",
        chave: "robertson-1922",
        titulo: "Seção X de teste",
        estadoRevisao: "confirmada",
        alvo: { tipo: "pericope", id: "secao-robertson-teste" },
      });
      expect(robertson?.revisadaEm).toBeInstanceOf(Date);
      const refs = painel.grupos.referenciasCruzadas?.linhas ?? [];
      expect(refs.every((r) => typeof r.votos === "number")).toBe(true);
    });

    it("temas trazem o nome e o estado de revisão; o Tema oculto e o removido não aparecem", async () => {
      const painel = await ligacoesDaPassagem({ inicio: MT_14_13, fim: MT_14_21 });
      expect(painel.grupos.temas?.linhas).toEqual([
        expect.objectContaining({
          id: "tema-pao",
          nome: "Pão",
          origem: "inferida",
          chave: "tema-dois-modelos",
          estadoRevisao: "nao_revisada",
          revisadaEm: null,
        }),
      ]);
    });

    it("fontes vêm da visão sobre as Citações, com título, seção e situação, e sem duplicar a Fonte", async () => {
      const painel = await ligacoesDaPassagem({ inicio: MT_14_13, fim: MT_14_21 });
      const fontes = painel.grupos.fontes?.linhas ?? [];
      // Duas Citações aprovadas do mesmo parágrafo da Fonte A: uma linha só.
      expect(fontes).toHaveLength(2);
      expect(fontes.map((f) => f.fonteSlug)).toEqual(["fonte-mapa-a", "fonte-mapa-b"]);
      expect(fontes[0]).toMatchObject({
        origem: "extraida",
        chave: "citacao-do-estudo",
        titulo: "Obra do Mapa fonte-mapa-a",
        secaoId: "fonte-mapa-a/secao",
        secaoTitulo: "Seção da fonte",
        situacao: "aprovada",
        estadoRevisao: "nao_revisada",
        revisadaEm: null,
      });
      expect(fontes[1]?.situacao).toBe("revisada_por_ia");
      // A Citação só em rascunho (Fonte C, nem publicada) nunca aparece.
      expect(fontes.some((f) => f.fonteSlug === "fonte-mapa-c")).toBe(false);
    });

    it("grupo expandido: de 40 em 40 por `ate`, com o total cheio e a prioridade inteira", async () => {
      const primeira = await ligacoesDaPassagem({
        inicio: MT_14_13,
        fim: MT_14_21,
        grupo: "referenciasCruzadas",
        ate: 0,
      });
      const refs1 = primeira.grupos.referenciasCruzadas;
      expect(refs1?.total).toBe(49);
      expect(refs1?.linhas).toHaveLength(40);
      // Os outros grupos seguem com as cinco primeiras.
      expect(primeira.grupos.pessoas?.linhas).toHaveLength(2);

      const segunda = await ligacoesDaPassagem({
        inicio: MT_14_13,
        fim: MT_14_21,
        grupo: "referenciasCruzadas",
        ate: 40,
      });
      const refs2 = segunda.grupos.referenciasCruzadas?.linhas ?? [];
      expect(refs2).toHaveLength(9);
      // Empate de 42 votos: ordem canônica (Mc 1:45 antes de Lc 9:10); nulos por último entre as
      // extraídas; a inferida de 999 votos é a última de todas (extraídas primeiro).
      expect(refs2[5]).toMatchObject({ votos: 42, alvo: { inicio: 41001145 } });
      expect(refs2[6]).toMatchObject({ votos: 42, alvo: { inicio: 42009010 } });
      expect(refs2[7]?.votos).toBeNull();
      expect(refs2[8]).toMatchObject({ origem: "inferida", votos: 999 });
    });

    it("controle negativo: a Ligação oculta e a removida não entram nem na contagem, mesmo havendo sessão de Admin", async () => {
      // A sessão de Admin existe (foi usada para aprovar as Citações); esta leitura é a do
      // Estudante (comAcervo nunca carrega sessão): o que é do Admin não vaza para ela.
      const painel = await ligacoesDaPassagem({ inicio: MT_14_13, fim: MT_14_21 });
      const refs = painel.grupos.referenciasCruzadas;
      expect(refs?.total).toBe(49); // 51 semeadas - oculta - removida
      const alvos = (refs?.linhas ?? []).map((r) =>
        r.alvo.tipo === "passagem" ? r.alvo.inicio : null,
      );
      expect(alvos).not.toContain(43003003);
      expect(alvos).not.toContain(43003004);
      const crua = await carga.query<{ n: number }>(
        "select count(*)::int as n from acervo.mapa_ligacao where tipo = 'referencia_cruzada'",
      );
      expect(crua.rows[0]?.n).toBe(51);
    });

    it("Passagem sem nenhuma ligação devolve total 0 e nenhum grupo", async () => {
      const painel = await ligacoesDaPassagem({ inicio: 40005001, fim: 40005010 });
      expect(painel.total).toBe(0);
      expect(painel.grupos).toEqual({});
    });
  });

  describe("entornoDoNo: o nó (MAPA-05)", () => {
    it("junta versículos contíguos da mesma origem em intervalos e agrupa por evangelho em ordem canônica", async () => {
      const entorno = await entornoDoNo({ tipo: "pessoa", id: "pessoa-maria" });
      expect(entorno).not.toBeNull();
      expect(entorno?.nome).toBe("Maria");
      expect(entorno?.nomeOriginal).toBe("Mary");
      expect(entorno?.total).toBe(3); // 8 versículos semeados, 3 intervalos, Atos de fora
      expect(entorno?.evangelhos.map((e) => e.livro)).toEqual([40, 41]);
      const [mateus, marcos] = entorno?.evangelhos ?? [];
      expect(mateus?.total).toBe(2);
      expect(mateus?.intervalos.map((i) => [i.inicio, i.fim])).toEqual([
        [40003013, 40003015],
        [40003017, 40004001], // 3:17 é o último do capítulo: cola em 4:1
      ]);
      expect(marcos?.total).toBe(1);
      expect(marcos?.intervalos.map((i) => [i.inicio, i.fim])).toEqual([[41006032, 41006033]]);
      // Cada linha traz origem, chave do conjunto, estado de revisão e carimbo da revisão.
      expect(mateus?.intervalos[0]).toMatchObject({
        origem: "extraida",
        chave: "theographic",
        estadoRevisao: "nao_revisada",
        revisadaEm: null,
      });
    });

    it("pagina de 40 em 40 com total, restante e o próximo `ate`", async () => {
      const primeira = await entornoDoNo({ tipo: "pessoa", id: "pessoa-hub" });
      expect(primeira?.total).toBe(41);
      expect(primeira?.evangelhos).toHaveLength(1);
      const linhas1 = primeira?.evangelhos[0]?.intervalos ?? [];
      expect(linhas1).toHaveLength(40);
      expect(primeira?.proximo).toBe(40);
      expect(primeira?.restante).toBe(1);
      const segunda = await entornoDoNo({ tipo: "pessoa", id: "pessoa-hub", ate: 40 });
      expect(segunda?.evangelhos[0]?.intervalos).toHaveLength(1);
      expect(segunda?.proximo).toBeNull();
      expect(segunda?.restante).toBe(0);
    });

    it("Tema: intervalos não misturam estados de revisão; Tema sem Ligação visível é null (404)", async () => {
      const entorno = await entornoDoNo({ tipo: "tema", id: "tema-pao" });
      // 40003013 não revisada e 40003014 confirmada: colados, mas o chip não se mistura; a oculta
      // (40003015) ficou de fora. O intervalo do painel (Mt 14:13-21) é a terceira linha.
      expect(entorno?.total).toBe(3);
      expect(entorno?.evangelhos[0]?.intervalos.map((i) => i.estadoRevisao)).toEqual([
        "nao_revisada",
        "confirmada",
        "nao_revisada",
      ]);
      expect(entorno?.evangelhos[0]?.intervalos.map((i) => [i.inicio, i.fim])).toEqual([
        [40003013, 40003013],
        [40003014, 40003014],
        [MT_14_13, MT_14_21],
      ]);
      expect(entorno?.evangelhos[0]?.intervalos[1]?.revisadaEm).toBeInstanceOf(Date);
      expect(await entornoDoNo({ tipo: "tema", id: "tema-escondido" })).toBeNull();
      expect(await entornoDoNo({ tipo: "tema", id: "tema-removido" })).toBeNull();
    });

    it("Fonte: Passagens citadas com a situação, agrupadas por evangelho, sem duplicar", async () => {
      const entorno = await entornoDoNo({ tipo: "fonte", id: "fonte-mapa-a" });
      expect(entorno?.nome).toBe("Obra do Mapa fonte-mapa-a");
      expect(entorno?.total).toBe(2); // duas Citações na mesma Passagem contam uma
      expect(entorno?.evangelhos.map((e) => e.livro)).toEqual([40, 41]);
      const [mateus] = entorno?.evangelhos ?? [];
      expect(mateus?.intervalos).toEqual([
        expect.objectContaining({
          inicio: MT_14_13,
          fim: MT_14_21,
          origem: "extraida",
          chave: "citacao-do-estudo",
          situacao: "aprovada",
        }),
      ]);
      const entornoB = await entornoDoNo({ tipo: "fonte", id: "fonte-mapa-b" });
      expect(entornoB?.total).toBe(1);
      expect(entornoB?.evangelhos[0]?.intervalos[0]?.situacao).toBe("revisada_por_ia");
    });

    it("nó inexistente, tipo fora da lista, Fonte não publicada e Fonte sem Citação visível", async () => {
      expect(await entornoDoNo({ tipo: "pessoa", id: "pessoa-inexistente" })).toBeNull();
      expect(await entornoDoNo({ tipo: "evento", id: "evento-teste" })).toBeNull();
      expect(await entornoDoNo({ tipo: "fonte", id: "fonte-mapa-c" })).toBeNull();
      const vazia = await entornoDoNo({ tipo: "pessoa", id: "pessoa-vazia" });
      expect(vazia?.total).toBe(0);
      expect(vazia?.evangelhos).toEqual([]);
      const semCitacao = await entornoDoNo({ tipo: "fonte", id: "fonte-mapa-d" });
      expect(semCitacao?.total).toBe(0);
    });
  });

  describe("listarNosParaExplorar", () => {
    it("ordem alfabética pt-BR, com a contagem de Passagens por nó", async () => {
      const pessoas = await listarNosParaExplorar("pessoa");
      expect(pessoas?.map((p) => p.nome)).toEqual([
        "Ana",
        "Empty Person",
        "Hub Person",
        "John",
        "Maria",
        "Pedro",
      ]);
      const maria = pessoas?.find((p) => p.id === "pessoa-maria");
      expect(maria?.passagens).toBe(8); // inclusive o versículo de Atos, ligado ao nó
      const pedro = pessoas?.find((p) => p.id === "pessoa-pedro");
      expect(pedro?.passagens).toBe(2); // dois versículos distintos
      expect(pedro?.nomeOriginal).toBe("Peter");
    });

    it("Tema só entra com ao menos uma Ligação visível; lugar lista todos", async () => {
      const temas = await listarNosParaExplorar("tema");
      expect(temas?.map((t) => t.id)).toEqual(["tema-pao"]);
      expect(temas?.[0]?.passagens).toBe(3); // as três semeadas visíveis no painel e no entorno
      const lugares = await listarNosParaExplorar("lugar");
      expect(lugares?.map((l) => l.id)).toEqual(["lugar-genesare"]);
      expect(lugares?.[0]?.nome).toBe("Genesaré");
    });

    it("tipo fora da lista devolve null, sem ecoar o parâmetro", async () => {
      expect(await listarNosParaExplorar("fonte")).toBeNull();
      expect(await listarNosParaExplorar("evento")).toBeNull();
    });
  });

  describe("nenhuma data do Theographic nas chaves devolvidas (MAPA-11, D-08)", () => {
    it("a varredura das chaves dos objetos devolvidos não acha nome de data", async () => {
      const painel = await ligacoesDaPassagem({ inicio: MT_14_13, fim: MT_14_21 });
      const entorno = await entornoDoNo({ tipo: "pessoa", id: "pessoa-maria" });
      const explorar = await listarNosParaExplorar("pessoa");
      const chaves = new Set<string>();
      for (const resultado of [painel, entorno, explorar]) chavesDe(resultado, chaves);
      // Controle positivo: a varredura viu chaves de verdade.
      expect(chaves.size).toBeGreaterThan(10);
      expect(chaves.has("revisadaEm")).toBe(true); // carimbo da revisão do Admin, metadado nosso
      const proibidas = [...chaves].filter((c) => PROIBIDA.test(c));
      expect(proibidas).toEqual([]);
    });
  });
});
