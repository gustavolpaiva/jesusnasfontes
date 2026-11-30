import pg from "pg";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { obterPool } from "@/db/cliente";
import {
  entornoDoNo,
  GRUPOS_DO_PAINEL,
  type LinhaBase,
  ligacoesDaPassagem,
  listarNosParaExplorar,
  type PainelDeLigacoes,
} from "@/modules/mapa/consultas";
import { urlDoPapel } from "../../../src/db/url";
import {
  type BancoDeExecucao,
  criarBancoPreparado,
  removerBancoDeExecucao,
} from "../../support/banco-local";
import { CENARIOS, ELEMENTOS, semearMapa } from "../../support/mapa-semente";
import { semearMapaDeTeste, semearTexto } from "../../support/preparar-banco";

// Integridade da semente única do Mapa (plano 03-35, D-23): idempotente, sem data, sem grego em texto de versículo,
// com os oito cenários nomeados do contrato de interface, e sempre fora do alcance do papel do Assistente. Os cenários são
// provados pelas MESMAS consultas que as telas usam (papel do aplicativo), nunca por contagem solta. Banco descartável
// SÓ deste arquivo; local apenas.

const emNeon = () => inject("alvoBanco") === "neon";

const TABELAS_DO_MAPA = [
  "mapa_pessoa",
  "mapa_lugar",
  "mapa_evento",
  "mapa_evento_versiculo",
  "mapa_tema",
  "mapa_pericope",
  "mapa_pericope_trecho",
  "mapa_lema",
  "mapa_versiculo_lema",
  "mapa_fala",
  "mapa_dicionario",
  "mapa_grego_ausente",
  "mapa_ligacao",
] as const;

/** Todas as linhas de todos os grupos do painel, só com o que a origem e o estado dizem. */
const linhasDoPainel = (painel: PainelDeLigacoes): LinhaBase[] =>
  (Object.values(painel.grupos) as ({ linhas: LinhaBase[] } | undefined)[]).flatMap(
    (g) => g?.linhas ?? [],
  );

const TEXTO_GREGO = /[\u0370-\u03FF\u1F00-\u1FFF]/;

describe.skipIf(emNeon())("semente do Mapa (plano 03-35)", () => {
  let banco: BancoDeExecucao | undefined;
  let env: Record<string, string> = {};
  let carga: pg.Client;

  const contagens = async () => {
    const saida: Record<string, number> = {};
    for (const tabela of TABELAS_DO_MAPA) {
      const r = await carga.query<{ n: number }>(`select count(*)::int as n from acervo.${tabela}`);
      saida[tabela] = r.rows[0]?.n ?? -1;
    }
    const t = await carga.query<{ n: number }>(
      "select count(*)::int as n from acervo.texto_versiculo where conteudo like $1",
      [`${ELEMENTOS.prefixoDoTexto}%`],
    );
    saida.texto_de_teste = t.rows[0]?.n ?? -1;
    return saida;
  };

  const casaNaBusca = async (versiculo: number, termo: string) =>
    (
      await carga.query(
        `select 1 from acervo.texto_versiculo
          where texto_id = 'blivre-n4' and versiculo_id = $1
            and tsv_mapa @@ plainto_tsquery('public.pt_unaccent', $2)`,
        [versiculo, termo],
      )
    ).rowCount === 1;

  const lemasDe = async (versiculo: number) =>
    (
      await carga.query<{ lema_id: string }>(
        "select lema_id from acervo.mapa_versiculo_lema where versiculo_id = $1 order by lema_id",
        [versiculo],
      )
    ).rows.map((r) => r.lema_id);

  beforeAll(async () => {
    const preparado = await criarBancoPreparado();
    banco = preparado.banco;
    env = preparado.env;
    Object.assign(process.env, preparado.env);
    carga = new pg.Client({ connectionString: urlDoPapel("carga", { agrupada: false }, env) });
    await carga.connect();
    await semearTexto({ livros: [40, 41, 42, 43] }, env);
    await semearMapa(carga);
  }, 180_000);

  afterAll(async () => {
    await carga?.end().catch(() => {});
    await obterPool().end();
    if (banco) await removerBancoDeExecucao(banco.nome);
  });

  it("controle positivo: o catálogo traz os oito cenários nomeados e a semente deixou linhas em toda tabela do Mapa", async () => {
    expect(Object.keys(CENARIOS).sort()).toEqual(
      [
        "amorSeparaDoisLemas",
        "falaParcial",
        "noCom45Ligacoes",
        "palavraForaDoDicionario",
        "passagemSemLigacao",
        "passagemSoComInferidas",
        "temaEscondido",
        "versiculoAusenteDoGregoCritico",
      ].sort(),
    );
    const n = await contagens();
    for (const tabela of TABELAS_DO_MAPA) expect(n[tabela], tabela).toBeGreaterThan(0);
    // Sete versículos reescritos, todos com o prefixo de teste.
    expect(n.texto_de_teste).toBe(7);
  });

  it("é idempotente: a segunda chamada deixa as mesmas contagens", async () => {
    const antes = await contagens();
    await semearMapa(carga);
    await semearMapa(carga);
    // O caminho do banco de e2e (o auxiliar de `preparar-banco`) é o mesmo e também não duplica nada.
    await semearMapaDeTeste(env);
    expect(await contagens()).toEqual(antes);
  });

  it("nenhuma tabela dos nós guarda coluna de data, e nenhum texto de versículo traz grego", async () => {
    const colunas = await carga.query<{ tabela: string; coluna: string; tipo: string }>(
      `select table_name as tabela, column_name as coluna, data_type as tipo
         from information_schema.columns
        where table_schema = 'acervo'
          and table_name in ('mapa_pessoa', 'mapa_lugar', 'mapa_evento', 'mapa_tema', 'mapa_pericope', 'mapa_pericope_trecho')
          and (data_type = 'date' or data_type like 'timestamp%' or data_type = 'interval')`,
    );
    expect(colunas.rows).toEqual([]);

    const textos = await carga.query<{ conteudo: string }>(
      "select conteudo from acervo.texto_versiculo where texto_id = 'blivre-n4'",
    );
    expect(textos.rowCount).toBeGreaterThan(3000);
    expect(textos.rows.filter((r) => TEXTO_GREGO.test(r.conteudo))).toEqual([]);
  });

  it("o tsv_mapa acha 'amor' em cada versículo semeado com a palavra", async () => {
    const { amorSeparaDoisLemas, versiculoAusenteDoGregoCritico } = CENARIOS;
    const com = [
      ...amorSeparaDoisLemas.versiculosNosDoisGrupos,
      amorSeparaDoisLemas.soAgape,
      amorSeparaDoisLemas.soPhileo,
      versiculoAusenteDoGregoCritico.versiculo,
    ];
    for (const v of com) expect(await casaNaBusca(v, "amor"), String(v)).toBe(true);
    // Controle negativo: o versículo da palavra de outro cenário não casa "amor".
    expect(await casaNaBusca(CENARIOS.palavraForaDoDicionario.versiculo, "amor")).toBe(false);
  });

  it("cenário: 'amor' separa dois lemas, e Jo 21:15-17 está nos dois grupos", async () => {
    const { lemas, versiculosNosDoisGrupos, soAgape, soPhileo, termo } =
      CENARIOS.amorSeparaDoisLemas;
    const dic = await carga.query<{ lema_id: string; cobertura: string }>(
      "select lema_id, cobertura::text from acervo.mapa_dicionario where lexema = $1 order by lema_id",
      [termo],
    );
    expect(dic.rows.map((r) => r.lema_id).sort()).toEqual([lemas.agape.id, lemas.phileo.id].sort());
    for (const r of dic.rows) expect(Number(r.cobertura)).toBeGreaterThanOrEqual(0.9);
    for (const v of versiculosNosDoisGrupos) {
      expect((await lemasDe(v)).sort(), String(v)).toEqual(
        [lemas.agape.id, lemas.phileo.id].sort(),
      );
    }
    expect(await lemasDe(soAgape)).toEqual([lemas.agape.id]);
    expect(await lemasDe(soPhileo)).toEqual([lemas.phileo.id]);
    // O lema é NFC e a transliteração é a única forma visível (sem grego fora do id).
    for (const l of Object.values(lemas)) expect(l.id).toBe(l.id.normalize("NFC"));
  });

  it("cenário: palavra fora do dicionário tem versículo e nenhuma linha de dicionário", async () => {
    const { termo, versiculo } = CENARIOS.palavraForaDoDicionario;
    expect(await casaNaBusca(versiculo, termo)).toBe(true);
    const dic = await carga.query("select 1 from acervo.mapa_dicionario where lexema = $1", [
      termo,
    ]);
    expect(dic.rowCount).toBe(0);
    expect(await lemasDe(versiculo)).toEqual([]);
  });

  it("cenário: versículo ausente do grego crítico casa a palavra, não tem lema e está na tabela dos ausentes", async () => {
    const { termo, versiculo } = CENARIOS.versiculoAusenteDoGregoCritico;
    expect(await casaNaBusca(versiculo, termo)).toBe(true);
    expect(await lemasDe(versiculo)).toEqual([]);
    const ausente = await carga.query(
      "select 1 from acervo.mapa_grego_ausente where versiculo_id = $1",
      [versiculo],
    );
    expect(ausente.rowCount).toBe(1);
  });

  it("cenário: fala parcial", async () => {
    const r = await carga.query<{ estado: string }>(
      "select estado from acervo.mapa_fala where versiculo_id = $1",
      [CENARIOS.falaParcial.versiculo],
    );
    expect(r.rows[0]?.estado).toBe("parcial");
    // As outras duas situações existem para o filtro de falas.
    const estados = await carga.query<{ estado: string }>(
      "select distinct estado from acervo.mapa_fala order by estado",
    );
    expect(estados.rows.map((e) => e.estado)).toEqual(["jesus", "nao", "parcial"]);
  });

  it("cenário: Passagem sem nenhuma ligação (nem escondida, nem removida)", async () => {
    const { inicio, fim } = CENARIOS.passagemSemLigacao;
    const todas = await carga.query<{ n: number }>(
      "select count(*)::int as n from acervo.mapa_ligacao where a_inicio <= $2 and a_fim >= $1",
      [inicio, fim],
    );
    expect(todas.rows[0]?.n).toBe(0);
    const painel = await ligacoesDaPassagem({ inicio, fim });
    expect(painel.total).toBe(0);
    expect(painel.grupos).toEqual({});
  });

  it("cenário: Passagem só com inferidas, e a ligação removida fica fora da vista do Estudante", async () => {
    const { inicio, fim } = CENARIOS.passagemSoComInferidas;
    const painel = await ligacoesDaPassagem({ inicio, fim });
    expect(painel.total).toBeGreaterThan(0);
    const linhas = linhasDoPainel(painel);
    expect(linhas.length).toBeGreaterThan(0);
    expect(linhas.every((l) => l.origem === "inferida")).toBe(true);
    // A removida existe no banco (a carga a vê), mas nenhuma linha do painel é "removida".
    const removida = await carga.query(
      "select 1 from acervo.mapa_ligacao where a_inicio = $1 and estado_revisao = 'removida'",
      [inicio],
    );
    expect(removida.rowCount).toBe(1);
    const estados = linhas;
    expect(estados.some((l) => l.estadoRevisao === "removida")).toBe(false);
    expect(new Set(estados.map((l) => l.estadoRevisao))).toEqual(
      new Set(["nao_revisada", "confirmada", "corrigida"]),
    );
  });

  it("cenário: Tema escondido existe, só tem Ligação com exibir falso e some para o Estudante", async () => {
    const { id } = CENARIOS.temaEscondido;
    const nele = await carga.query<{ exibir: boolean }>(
      "select exibir from acervo.mapa_ligacao where b_tipo = 'tema' and b_id = $1",
      [id],
    );
    expect(nele.rowCount).toBeGreaterThan(0);
    expect(nele.rows.every((l) => l.exibir === false)).toBe(true);
    expect(await entornoDoNo({ tipo: "tema", id })).toBeNull();
    const lista = (await listarNosParaExplorar("tema")) ?? [];
    expect(lista.map((n) => n.id)).not.toContain(id);
    // Controle positivo: o Tema visível aparece.
    expect(lista.map((n) => n.id)).toContain(ELEMENTOS.temas.providencia.id);
  });

  it("cenário: nó com 45 Ligações, nenhuma contígua, pagina de 40 em 40", async () => {
    const { tipo, id, total } = CENARIOS.noCom45Ligacoes;
    const entorno = await entornoDoNo({ tipo, id });
    expect(entorno?.total).toBe(total);
    expect(entorno?.restante).toBe(total - 40);
    expect(entorno?.proximo).toBe(40);
    const segunda = await entornoDoNo({ tipo, id, ate: 40 });
    expect(segunda?.restante).toBe(0);
  });

  it("a Passagem completa mostra os grupos na ordem fixa, sem Fontes", async () => {
    const { inicio, fim } = ELEMENTOS.passagemCompleta;
    const painel = await ligacoesDaPassagem({ inicio, fim });
    const presentes = GRUPOS_DO_PAINEL.filter((g) => painel.grupos[g] !== undefined);
    expect(presentes).toEqual(["paralelas", "referenciasCruzadas", "pessoas", "lugares", "temas"]);
    expect(painel.grupos.paralelas?.total).toBe(3);
    expect(painel.grupos.referenciasCruzadas?.total).toBe(2);
    expect(painel.grupos.pessoas?.total).toBe(2);
    expect(painel.grupos.lugares?.total).toBe(1);
    expect(painel.grupos.temas?.total).toBe(1);
  });

  it("o papel do Assistente continua sem ler nada do Mapa", async () => {
    const assistente = new pg.Client({
      connectionString: urlDoPapel("assistente", { agrupada: false }, env),
    });
    await assistente.connect();
    try {
      for (const tabela of TABELAS_DO_MAPA) {
        await expect(
          assistente.query(`select 1 from acervo.${tabela} limit 1`),
          tabela,
        ).rejects.toMatchObject({
          code: "42501",
        });
      }
    } finally {
      await assistente.end().catch(() => {});
    }
  });

  it("recusa o alvo Neon e qualquer destino que não seja o contêiner local (T-03-50)", async () => {
    // Cliente que nunca conecta: a recusa vem antes de qualquer consulta.
    const remoto = new pg.Client({ host: "banco.exemplo.invalid", port: 5432, database: "x" });
    await expect(semearMapa(remoto)).rejects.toThrow(/contêiner local/);
    // Porta diferente da do contêiner de teste, mesmo em host local.
    const outraPorta = new pg.Client({ host: "127.0.0.1", port: 5432, database: "x" });
    await expect(semearMapa(outraPorta)).rejects.toThrow(/contêiner local/);

    const anterior = process.env.ALVO_BANCO;
    process.env.ALVO_BANCO = "neon";
    try {
      await expect(semearMapa(carga)).rejects.toThrow(/neon/i);
    } finally {
      if (anterior === undefined) delete process.env.ALVO_BANCO;
      else process.env.ALVO_BANCO = anterior;
    }
    // Controle positivo: sem o alvo Neon, o mesmo cliente local semeia sem erro.
    await expect(semearMapa(carga)).resolves.toBeUndefined();
  });
});
