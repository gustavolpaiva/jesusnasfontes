import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { urlDoPapel } from "../../../src/db/url";
import { semearFicha } from "../../support/acervo-do-assistente";
import {
  type BancoDeExecucao,
  criarBancoPreparado,
  removerBancoDeExecucao,
} from "../../support/banco-local";
import { semearTexto } from "../../support/preparar-banco";
import { type CasoDeSessao, criarSessaoDeTeste } from "../../support/sessao-admin-banco";
import { comTravaDePapeis } from "../../support/trava-de-papeis";

// Recuperação por GRAFO do Assistente (plano 04-17, ASST-01, ASST-05; AD-10, D-35): a função `acervo.recuperar_por_grafo` sobe da Passagem aos
// Estudos que a cobrem, às Citações das Afirmações com APROVAÇÃO VÁLIDA desses Estudos e aos parágrafos de Fonte `publicada` e `integral` que
// elas citam. Devolve só identificadores e posição, com teto de 20, e só o `jnf_assistente` a executa. A função é `security definer` e ignora a
// política de linha; por isso filtra por dentro e o Assistente continua sem privilégio algum em `conteudo` e em `mapa_*`. Cria dado, então usa
// um banco descartável SÓ deste arquivo e não roda no Neon. Cada teste usa o SEU capítulo de Mateus, para que os dados de um não apareçam no outro.
// Todo valor sintético.

const emNeon = () => inject("alvoBanco") === "neon";
const PASTA_DO_PRODUTO = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const MIGRACAO = path.join(
  PASTA_DO_PRODUTO,
  "db",
  "migrations",
  "0049_acervo_assistente_grafo.sql",
);
const FUNCAO = "acervo.recuperar_por_grafo(integer,integer,integer)";

const sha = (t: string) => createHash("sha256").update(t).digest("hex");
/** Chave de versículo de Mateus (livro 40): BBCCCVVV. */
const K = (capitulo: number, versiculo: number) => 40_000_000 + capitulo * 1000 + versiculo;

type Papel = "carga" | "migra" | "assistente" | "app";
type Linha = { pos: string; paragrafo_id: string; fonte_id: string };

const codigoDe = (erro: unknown) => (erro as { code?: string }).code;
const falha = (fn: () => Promise<unknown>) => fn().then(() => undefined, codigoDe);

let banco: BancoDeExecucao | undefined;
let env: Record<string, string>;
const abertos: pg.Client[] = [];
let admin: pg.Client;
let carga: pg.Client;
let migra: pg.Client;
let assistente: pg.Client;
let app: pg.Client;
let textoDaMigracao = "";
const sessoes = {} as Record<CasoDeSessao, string>;
let nSeq = 0;
const proximo = () => ++nSeq;
let ordemDeEstudo = 0;

async function conectar(papel: Papel): Promise<pg.Client> {
  const c = new pg.Client({ connectionString: urlDoPapel(papel, { agrupada: false }, env) });
  await c.connect();
  abertos.push(c);
  return c;
}

async function chamar(
  cliente: pg.Client,
  inicio: number | null,
  fim: number | null,
  limite: number | null = 20,
): Promise<Linha[]> {
  const r = await cliente.query<Linha>(
    "select pos::text as pos, paragrafo_id, fonte_id from acervo.recuperar_por_grafo($1::integer, $2::integer, $3::integer)",
    [inicio, fim, limite],
  );
  return r.rows;
}
const idsDe = (linhas: Linha[]) => linhas.map((l) => l.paragrafo_id);

/** Um Estudo que cobre as Passagens dadas (intervalos de chave). */
async function novoEstudo(passagens: [number, number][]): Promise<string> {
  const k = proximo();
  const r = await admin.query<{ id: string }>(
    `insert into conteudo.estudo (slug, trilha_id, ordem, titulo, recorte, corpo_md, conteudo_hash)
     values ($1, 'trilha-de-teste-grafo', $2, 'Estudo de teste', 'devocional', 'x', $3) returning id`,
    [`estudo-grafo-${k}`, ++ordemDeEstudo, sha(`estudo-grafo-${k}`)],
  );
  const id = (r.rows[0] as { id: string }).id;
  for (const [i, [ini, fim]] of passagens.entries()) {
    await admin.query(
      `insert into conteudo.estudo_passagem (estudo_id, ordem, versiculo_inicio, versiculo_fim, referencia_texto)
       values ($1, $2, $3, $4, 'Mt de teste')`,
      [id, i + 1, ini, fim],
    );
  }
  return id;
}

type FonteDeTeste = { id: string; slug: string; paragrafos: string[] };

/** Fonte integral com `n` parágrafos de uma seção. O texto é sintético e contém o trecho citado. */
async function novaFonte(opcoes: { n?: number; publicada?: boolean } = {}): Promise<FonteDeTeste> {
  const k = proximo();
  const slug = `fonte-grafo-${k}`;
  const f = await admin.query<{ id: string }>(
    `insert into acervo.fonte (nivel, titulo, slug, tipo_texto, idioma, licenca, origem_url, publicada)
     values ('primaria', $1, $2, 'integral', 'en', 'dominio-publico', 'https://exemplo.invalid/o', $3) returning id`,
    [`Obra Fictícia ${k}`, slug, opcoes.publicada ?? true],
  );
  const id = (f.rows[0] as { id: string }).id;
  await admin.query(
    "insert into acervo.fonte_secao (id, fonte_id, ordem, titulo, slug) values ($1, $2, 1, 'Seção de teste', 'secao')",
    [`${slug}/secao`, id],
  );
  const paragrafos: string[] = [];
  for (let i = 1; i <= (opcoes.n ?? 1); i++) {
    const par = `${slug}/1.${i}`;
    await admin.query(
      `insert into acervo.fonte_paragrafo (id, secao_id, ordem, texto, ref, idioma)
       values ($1, $2, $3, 'An invented sentence for a made-up source.', $4, 'en')`,
      [par, `${slug}/secao`, i, `1.${i}`],
    );
    paragrafos.push(par);
  }
  return { id, slug, paragrafos };
}

/** Uma Afirmação do Estudo (ou sem Estudo), com Citações de parágrafo na ordem dada. */
async function novaAfirmacao(estudoId: string | null, paragrafos: string[]): Promise<string> {
  const k = proximo();
  const id = `afirmacao-grafo-${k}`;
  await admin.query(
    "insert into acervo.afirmacao (id, estudo_id, texto, texto_hash, ordem) values ($1, $2, $3, $4, 1)",
    [id, estudoId, `Frase de teste ${k}`, sha(`texto-grafo-${k}`)],
  );
  for (const [i, p] of paragrafos.entries()) {
    await carga.query(
      "insert into acervo.citacao (afirmacao_id, fonte_paragrafo_id, trecho, idioma, ordem) values ($1, $2, 'An invented sentence', 'en', $3)",
      [id, p, i + 1],
    );
  }
  return id;
}

const hashDoTexto = async (a: string) =>
  (
    (await admin.query("select texto_hash from acervo.afirmacao where id = $1", [a])).rows[0] as {
      texto_hash: string;
    }
  ).texto_hash;
const hashDasCitacoes = async (a: string) =>
  ((await admin.query("select acervo.hash_citacoes($1) as h", [a])).rows[0] as { h: string }).h;

/** Aprovação humana: pela função do banco, como o aplicativo, com a sessão de Admin com segundo fator. */
async function aprovar(a: string): Promise<void> {
  await app.query("select acervo.aprovar_afirmacao($1::uuid, $2, $3, 'consenso', $4)", [
    sessoes["admin-com-segundo-fator"],
    a,
    await hashDoTexto(a),
    await hashDasCitacoes(a),
  ]);
}

/** Marca do Grau revisado por IA, pela função do banco chamada pela carga (não é aprovação humana). */
async function marcarPorIa(a: string): Promise<string> {
  const r = await carga.query<{ r: string }>(
    "select acervo.publicar_grau_revisado_por_ia($1, $2, 'consenso', $3, 1) as r",
    [a, await hashDoTexto(a), await hashDasCitacoes(a)],
  );
  return (r.rows[0] as { r: string }).r;
}

/** Os gatilhos do Acervo recusam texto integral em obra protegida: o dono do banco os desliga só nesta transação. */
async function virarFicha(fonteId: string, ficha: boolean): Promise<void> {
  await admin.query("begin");
  try {
    await admin.query("set local session_replication_role = replica");
    await admin.query(
      "update acervo.fonte set tipo_texto = $2, obra_protegida = $3 where id = $1",
      [fonteId, ficha ? "ficha" : "integral", ficha],
    );
    await admin.query("commit");
  } catch (erro) {
    await admin.query("rollback").catch(() => {});
    throw erro;
  }
}

/** O bloco `do $$ … $$;` final da migração (a autoverificação), para rodá-lo sozinho. */
function blocoDeAutoverificacao(texto: string): string {
  const i = texto.lastIndexOf("do $$");
  if (i < 0) throw new Error("a migração 0049 não tem o bloco de autoverificação");
  return texto.slice(i);
}

beforeAll(async () => {
  if (emNeon()) return;
  textoDaMigracao = readFileSync(MIGRACAO, "utf8");
  const preparado = await criarBancoPreparado(); // PREPARO
  banco = preparado.banco;
  env = preparado.env;
  Object.assign(process.env, preparado.env);
  admin = new pg.Client({ connectionString: banco.url });
  await admin.connect();
  abertos.push(admin);
  carga = await conectar("carga");
  migra = await conectar("migra");
  assistente = await conectar("assistente");
  app = await conectar("app");
  await semearTexto({ livros: [40] }, env);
  for (const caso of ["admin-com-segundo-fator", "estudante"] as const) {
    sessoes[caso] = (await criarSessaoDeTeste(admin, caso)).sessaoId;
  }
  await admin.query(
    "insert into conteudo.trilha (id, nome, ordem, descricao) values ('trilha-de-teste-grafo', 'Trilha de teste', 96, 'x')",
  );
}, 240_000);

afterAll(async () => {
  if (emNeon()) return;
  for (const c of abertos) await c.end().catch(() => {});
  if (banco) await removerBancoDeExecucao(banco.nome);
});

describe.skipIf(emNeon())(
  "o caminho Passagem, Estudo, Afirmação aprovada, Citação, parágrafo",
  () => {
    it("o instrumento mede algo: o banco tem os versículos de Mateus que os testes usam", async () => {
      const r = await admin.query<{ capitulo: number; n: number }>(
        "select capitulo::int as capitulo, count(*)::int as n from acervo.versiculo where livro = 40 and capitulo in (13, 14) group by 1 order by 1",
      );
      expect(r.rows).toEqual([
        { capitulo: 13, n: 58 },
        { capitulo: 14, n: 36 },
      ]);
    });

    it("Passagem coberta por Estudo cuja Afirmação aprovada cita um parágrafo: devolve o parágrafo, a Fonte e a posição; antes da aprovação, nada (controle)", async () => {
      const fonte = await novaFonte();
      const estudo = await novoEstudo([[K(1, 1), K(1, 10)]]);
      const a = await novaAfirmacao(estudo, fonte.paragrafos);
      // Controle negativo ao lado: com a Citação ainda sem aprovação, a função não devolve nada (e a Citação existe).
      expect(await chamar(assistente, K(1, 3), K(1, 5))).toEqual([]);
      const existe = await migra.query("select 1 from acervo.citacao where afirmacao_id = $1", [a]);
      expect(existe.rowCount).toBe(1);
      await aprovar(a);
      expect(await chamar(assistente, K(1, 3), K(1, 5))).toEqual([
        { pos: "1", paragrafo_id: fonte.paragrafos[0], fonte_id: fonte.id },
      ]);
      // A Passagem pedida cobre a do Estudo, é coberta por ela, ou só toca na ponta: todas acham (sobreposição); uma vizinha, não.
      expect(await chamar(assistente, K(1, 1), K(1, 10))).toHaveLength(1);
      expect(await chamar(assistente, K(1, 10), K(1, 20))).toHaveLength(1);
      expect(await chamar(assistente, K(1, 1), K(1, 1))).toHaveLength(1);
      expect(await chamar(assistente, K(1, 11), K(1, 20))).toEqual([]);
    });

    it("Afirmação só revisada por IA nunca entra (AD-10, D-35); a aprovação humana a faz entrar (controle positivo)", async () => {
      const fonte = await novaFonte();
      const estudo = await novoEstudo([[K(2, 1), K(2, 10)]]);
      const a = await novaAfirmacao(estudo, fonte.paragrafos);
      expect(await marcarPorIa(a)).toBe("marcada");
      // O Estudante lê a Citação publicada como revisada por IA (o controle mede algo); o Assistente não a recebe.
      const doEstudante = await app.query("select 1 from acervo.citacao where afirmacao_id = $1", [
        a,
      ]);
      expect(doEstudante.rowCount).toBe(1);
      expect(await chamar(assistente, K(2, 1), K(2, 10))).toEqual([]);
      await aprovar(a);
      expect(idsDe(await chamar(assistente, K(2, 1), K(2, 10)))).toEqual(fonte.paragrafos);
    });

    it("aprovação velha não vale: conteúdo mudou depois do hash (texto ou conjunto de Citações); ao voltar ao que foi aprovado, volta", async () => {
      const fonte = await novaFonte({ n: 2 });
      const estudo = await novoEstudo([[K(3, 1), K(3, 10)]]);
      const a = await novaAfirmacao(estudo, [fonte.paragrafos[0] as string]);
      await aprovar(a);
      expect(idsDe(await chamar(assistente, K(3, 1), K(3, 10)))).toEqual([fonte.paragrafos[0]]);
      // O texto da Afirmação mudou (o gatilho do banco recalcula o hash a partir do texto): a aprovação deixa de valer sozinha.
      const textoAntes = (
        (await admin.query("select texto from acervo.afirmacao where id = $1", [a])).rows[0] as {
          texto: string;
        }
      ).texto;
      await admin.query("update acervo.afirmacao set texto = $2 where id = $1", [
        a,
        "Outra frase de teste.",
      ]);
      expect(await hashDoTexto(a)).not.toBe(sha(textoAntes));
      expect(await chamar(assistente, K(3, 1), K(3, 10))).toEqual([]);
      await admin.query("update acervo.afirmacao set texto = $2 where id = $1", [a, textoAntes]);
      expect(idsDe(await chamar(assistente, K(3, 1), K(3, 10)))).toEqual([fonte.paragrafos[0]]);
      // O conjunto de Citações mudou: uma segunda Citação invalida a aprovação, inclusive para o parágrafo que já estava lá.
      await carga.query(
        "insert into acervo.citacao (afirmacao_id, fonte_paragrafo_id, trecho, idioma, ordem) values ($1, $2, 'An invented sentence', 'en', 2)",
        [a, fonte.paragrafos[1]],
      );
      expect(await chamar(assistente, K(3, 1), K(3, 10))).toEqual([]);
      // Aprovar de novo o conjunto novo traz os dois.
      await aprovar(a);
      expect(idsDe(await chamar(assistente, K(3, 1), K(3, 10)))).toEqual(fonte.paragrafos);
    });

    it("Fonte não publicada nunca entra; publicada, o mesmo parágrafo entra (controle positivo)", async () => {
      const fonte = await novaFonte();
      const estudo = await novoEstudo([[K(4, 1), K(4, 10)]]);
      const a = await novaAfirmacao(estudo, fonte.paragrafos);
      await aprovar(a);
      expect(await chamar(assistente, K(4, 1), K(4, 10))).toHaveLength(1);
      // Despublica a Fonte (o painel faz isso sem passar pelo YAML).
      await admin.query("update acervo.fonte set publicada = false where id = $1", [fonte.id]);
      expect(await chamar(assistente, K(4, 1), K(4, 10))).toEqual([]);
      // O dado está lá: o dono do banco ainda vê a Citação (o controle mede algo).
      const bruta = await migra.query("select 1 from acervo.citacao where afirmacao_id = $1", [a]);
      expect(bruta.rowCount).toBe(1);
      await admin.query("update acervo.fonte set publicada = true where id = $1", [fonte.id]);
      expect(await chamar(assistente, K(4, 1), K(4, 10))).toHaveLength(1);
    });

    it("Fonte cujo tipo_texto não é integral nunca entra, mesmo publicada; integral, o mesmo parágrafo entra (controle positivo)", async () => {
      const fonte = await novaFonte();
      const estudo = await novoEstudo([[K(5, 1), K(5, 10)]]);
      const a = await novaAfirmacao(estudo, fonte.paragrafos);
      await aprovar(a);
      expect(await chamar(assistente, K(5, 1), K(5, 10))).toHaveLength(1);
      await virarFicha(fonte.id, true);
      try {
        expect(await chamar(assistente, K(5, 1), K(5, 10))).toEqual([]);
      } finally {
        await virarFicha(fonte.id, false);
      }
      expect(await chamar(assistente, K(5, 1), K(5, 10))).toHaveLength(1);
    });

    it("Citação sem parágrafo (item de ficha) nunca volta; a Citação de parágrafo da mesma Afirmação volta (controle positivo)", async () => {
      const fonte = await novaFonte();
      const estudo = await novoEstudo([[K(6, 1), K(6, 10)]]);
      const ficha = await semearFicha({ carga, migra }, `ficha-grafo-${proximo()}`);
      await migra.query(
        "insert into acervo.verificacao_ficha (ficha_id, ficha_hash) values ($1, $2)",
        [ficha.id, ficha.hash],
      );
      // Só item de ficha: a Afirmação é aprovada (a ficha foi verificada por humano) e a função não devolve nada.
      const soFicha = await novaAfirmacao(estudo, []);
      await carga.query(
        "insert into acervo.citacao (afirmacao_id, ficha_item_id, trecho, idioma, ordem) values ($1, $2, null, 'pt', 1)",
        [soFicha, ficha.item],
      );
      await aprovar(soFicha);
      const aprovada = await app.query("select acervo.aprovacao_vale($1) as vale", [soFicha]);
      expect((aprovada.rows[0] as { vale: boolean }).vale).toBe(true);
      expect(await chamar(assistente, K(6, 1), K(6, 10))).toEqual([]);
      // Mista: parágrafo e item de ficha na mesma Afirmação aprovada: só o parágrafo.
      const mista = await novaAfirmacao(estudo, fonte.paragrafos);
      await carga.query(
        "insert into acervo.citacao (afirmacao_id, ficha_item_id, trecho, idioma, ordem) values ($1, $2, null, 'pt', 2)",
        [mista, ficha.item],
      );
      await aprovar(mista);
      expect(await chamar(assistente, K(6, 1), K(6, 10))).toEqual([
        { pos: "1", paragrafo_id: fonte.paragrafos[0], fonte_id: fonte.id },
      ]);
    });

    it("defesa em profundidade: mesmo se a aprovação valesse para tudo, a função ainda recusa Fonte não publicada e Fonte que não é integral", async () => {
      const publica = await novaFonte();
      const naoPublicada = await novaFonte({ publicada: false });
      const deFicha = await novaFonte();
      const estudo = await novoEstudo([[K(15, 1), K(15, 10)]]);
      // Sem aprovação nenhuma: só a troca da regra, DENTRO de uma transação que não é confirmada, deixa o filtro da Fonte falar sozinho.
      await novaAfirmacao(estudo, publica.paragrafos);
      await novaAfirmacao(estudo, naoPublicada.paragrafos);
      await novaAfirmacao(estudo, deFicha.paragrafos);
      expect(await chamar(assistente, K(15, 1), K(15, 10))).toEqual([]);
      await admin.query("begin");
      try {
        await admin.query("set local session_replication_role = replica");
        await admin.query(
          "update acervo.fonte set tipo_texto = 'ficha', obra_protegida = true where id = $1",
          [deFicha.id],
        );
        await admin.query(
          "create or replace function acervo.aprovacao_vale(p_afirmacao text) returns boolean language sql stable security definer set search_path = pg_catalog as 'select true'",
        );
        await admin.query("set local role jnf_assistente");
        const r = await admin.query<{ paragrafo_id: string }>(
          "select paragrafo_id from acervo.recuperar_por_grafo($1::integer, $2::integer, 20) order by pos",
          [K(15, 1), K(15, 10)],
        );
        // Controle positivo: com a regra trocada a Afirmação sem aprovação passa, e a Fonte publicada e integral volta; as outras duas não.
        expect(r.rows.map((l) => l.paragrafo_id)).toEqual(publica.paragrafos);
      } finally {
        await admin.query("rollback");
      }
      // A transação não foi confirmada: a regra real voltou e nada mudou.
      expect(await chamar(assistente, K(15, 1), K(15, 10))).toEqual([]);
      const fonte = await migra.query("select tipo_texto from acervo.fonte where id = $1", [
        deFicha.id,
      ]);
      expect(fonte.rows[0]?.tipo_texto).toBe("integral");
    });

    it("a Afirmação de OUTRO Estudo não vaza, e Afirmação sem Estudo não entra, mesmo aprovadas; no Estudo certo, entra (controle positivo)", async () => {
      const dentro = await novaFonte();
      const fora = await novaFonte();
      const semEstudo = await novaFonte();
      const estudoDaPassagem = await novoEstudo([[K(8, 1), K(8, 10)]]);
      const estudoOutro = await novoEstudo([[K(9, 1), K(9, 10)]]);
      const aDentro = await novaAfirmacao(estudoDaPassagem, dentro.paragrafos);
      const aFora = await novaAfirmacao(estudoOutro, fora.paragrafos);
      const aSolta = await novaAfirmacao(null, semEstudo.paragrafos);
      for (const a of [aDentro, aFora, aSolta]) await aprovar(a);
      expect(idsDe(await chamar(assistente, K(8, 1), K(8, 10)))).toEqual(dentro.paragrafos);
      expect(idsDe(await chamar(assistente, K(9, 1), K(9, 10)))).toEqual(fora.paragrafos);
      // O parágrafo da Afirmação sem Estudo não aparece em Passagem nenhuma.
      for (const [ini, fim] of [
        [K(8, 1), K(9, 10)],
        [K(1, 1), K(28, 20)],
      ] as const) {
        expect(idsDe(await chamar(assistente, ini, fim, 20))).not.toContain(
          semEstudo.paragrafos[0],
        );
      }
    });
  },
);

describe.skipIf(emNeon())("entradas de borda, ordem e teto", () => {
  it("Passagem sem Estudo, intervalo invertido, fora do domínio ou nulo: lista vazia, sem erro; o intervalo válido acha (controle positivo)", async () => {
    const fonte = await novaFonte();
    const estudo = await novoEstudo([[K(10, 1), K(10, 10)]]);
    await aprovar(await novaAfirmacao(estudo, fonte.paragrafos));
    expect(await chamar(assistente, K(10, 1), K(10, 10))).toHaveLength(1);
    // Sem Estudo que a cubra.
    expect(await chamar(assistente, K(11, 1), K(11, 10))).toEqual([]);
    // Invertido.
    expect(await chamar(assistente, K(10, 10), K(10, 1))).toEqual([]);
    // Fora do domínio: versículo zero na ponta, livro inexistente, chaves absurdas; todas SOBREPÕEM o Estudo ou o contêm.
    expect(await chamar(assistente, K(10, 0), K(10, 10))).toEqual([]);
    expect(await chamar(assistente, K(10, 1), 67_001_001)).toEqual([]);
    expect(await chamar(assistente, 0, K(10, 10))).toEqual([]);
    expect(await chamar(assistente, -5, K(10, 10))).toEqual([]);
    expect(await chamar(assistente, 0, 0)).toEqual([]);
    expect(await chamar(assistente, 2_147_483_647, 2_147_483_647)).toEqual([]);
    // Nulo.
    expect(await chamar(assistente, null, K(10, 10))).toEqual([]);
    expect(await chamar(assistente, K(10, 1), null)).toEqual([]);
    expect(await chamar(assistente, null, null)).toEqual([]);
  });

  it("p_limite: acima de 20 devolve no máximo 20; 7 devolve 7; nulo vale 20; 0 e negativo devolvem vazio", async () => {
    const lote = await novaFonte({ n: 25 });
    const estudo = await novoEstudo([[K(7, 1), K(7, 10)]]);
    await aprovar(await novaAfirmacao(estudo, lote.paragrafos));
    expect(await chamar(assistente, K(7, 1), K(7, 10), 1000)).toHaveLength(20);
    expect(await chamar(assistente, K(7, 1), K(7, 10), 20)).toHaveLength(20);
    expect(await chamar(assistente, K(7, 1), K(7, 10), 7)).toHaveLength(7);
    expect(await chamar(assistente, K(7, 1), K(7, 10), null)).toHaveLength(20);
    expect(await chamar(assistente, K(7, 1), K(7, 10), 0)).toEqual([]);
    expect(await chamar(assistente, K(7, 1), K(7, 10), -3)).toEqual([]);
    // O que sai é o início da ordem total (identificador), com posição de 1 em diante.
    const todos = await chamar(assistente, K(7, 1), K(7, 10), 20);
    expect(todos.map((l) => l.pos)).toEqual(Array.from({ length: 20 }, (_, i) => String(i + 1)));
    const ordenados = [...lote.paragrafos].sort();
    expect(idsDe(todos)).toEqual(ordenados.slice(0, 20));
    expect(idsDe(await chamar(assistente, K(7, 1), K(7, 10), 7))).toEqual(ordenados.slice(0, 7));
  });

  it("ordena pelo tamanho da sobreposição em VERSÍCULOS (maior primeiro), mesmo atravessando capítulo, e depois pelo identificador", async () => {
    // Pedido: Mt 13:55 a 14:10 = 4 versículos do capítulo 13 (o 13 tem 58) e 10 do 14.
    const longe = await novaFonte(); // Estudo de 13:50 a 14:2: sobrepõe 4 + 2 = 6 versículos (a diferença de chaves daria 948)
    const perto = await novaFonte(); // Estudo de 14:1 a 14:10: sobrepõe 10 versículos
    const empateB = await novaFonte(); // Estudo de 14:1 a 14:10 também: empata com `perto`
    const toque = await novaFonte(); // Estudo de 14:10 a 14:30: sobrepõe 1 versículo
    const eLonge = await novoEstudo([[K(13, 50), K(14, 2)]]);
    const ePerto = await novoEstudo([[K(14, 1), K(14, 10)]]);
    const eEmpate = await novoEstudo([[K(14, 1), K(14, 10)]]);
    const eToque = await novoEstudo([[K(14, 10), K(14, 30)]]);
    for (const [e, f] of [
      [eLonge, longe],
      [ePerto, perto],
      [eEmpate, empateB],
      [eToque, toque],
    ] as const) {
      await aprovar(await novaAfirmacao(e, f.paragrafos));
    }
    const saida = await chamar(assistente, K(13, 55), K(14, 10));
    const empatados = [perto.paragrafos[0] as string, empateB.paragrafos[0] as string].sort();
    expect(idsDe(saida)).toEqual([
      ...empatados,
      longe.paragrafos[0] as string,
      toque.paragrafos[0] as string,
    ]);
    expect(saida.map((l) => l.pos)).toEqual(["1", "2", "3", "4"]);
  });

  it("o mesmo parágrafo achado por dois Estudos ou duas Afirmações volta UMA vez, na melhor sobreposição", async () => {
    const compartilhada = await novaFonte();
    const outra = await novaFonte();
    const e1 = await novoEstudo([[K(12, 1), K(12, 3)]]); // sobrepõe 3 do pedido
    const e2 = await novoEstudo([[K(12, 1), K(12, 20)]]); // sobrepõe 6 do pedido
    const a1 = await novaAfirmacao(e1, compartilhada.paragrafos);
    const a2 = await novaAfirmacao(e2, compartilhada.paragrafos);
    const a3 = await novaAfirmacao(e1, outra.paragrafos); // só no Estudo de sobreposição 3
    for (const a of [a1, a2, a3]) await aprovar(a);
    const saida = await chamar(assistente, K(12, 1), K(12, 6));
    expect(idsDe(saida)).toEqual([compartilhada.paragrafos[0], outra.paragrafos[0]]);
    expect(new Set(idsDe(saida)).size).toBe(saida.length);
  });
});

describe.skipIf(emNeon())(
  "quem executa, o que a função devolve e o que o Assistente não alcança",
  () => {
    it("jnf_assistente executa; jnf_app e jnf_carga recebem 42501 (controle: as mesmas conexões leem o que podem)", async () => {
      expect(await chamar(assistente, K(1, 3), K(1, 5))).not.toHaveLength(0);
      for (const cliente of [app, carga]) {
        expect(await falha(() => chamar(cliente, K(1, 3), K(1, 5)))).toBe("42501");
      }
      expect(
        (await app.query("select count(*)::int as n from acervo.fonte")).rows[0],
      ).toBeDefined();
      expect(
        (await carga.query("select count(*)::int as n from acervo.fonte")).rows[0],
      ).toBeDefined();
    });

    it("o Assistente continua sem privilégio algum em `conteudo` e em `mapa_*` (a função é a única porta); o dono lê (controle positivo)", async () => {
      for (const consulta of [
        "select count(*) from conteudo.estudo_passagem",
        "select count(*) from conteudo.estudo",
        "select versiculo_inicio from conteudo.estudo_passagem",
        "select count(*) from acervo.mapa_ligacao",
        "select count(*) from acervo.mapa_ligacao_fonte",
      ]) {
        expect(await falha(() => assistente.query(consulta)), consulta).toBe("42501");
      }
      const uso = await migra.query<{ tem: boolean }>(
        "select has_schema_privilege('jnf_assistente', 'conteudo', 'usage') as tem",
      );
      expect(uso.rows[0]?.tem).toBe(false);
      const dono = await migra.query<{ n: number }>(
        "select count(*)::int as n from conteudo.estudo_passagem",
      );
      expect(dono.rows[0]?.n).toBeGreaterThan(5);
    });

    it("o catálogo confere: execute só do dono e do jnf_assistente; security definer, estável, com search_path fixo; dono que não é papel da aplicação", async () => {
      const grantees = await migra.query<{ quem: string }>(
        `select case when a.grantee = 0 then 'PUBLIC' else a.grantee::regrole::text end as quem
         from pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
        where p.oid = $1::regprocedure and a.privilege_type = 'EXECUTE'
        order by 1`,
        [FUNCAO],
      );
      const dono = (
        await migra.query<{ dono: string }>(
          "select proowner::regrole::text as dono from pg_proc where oid = $1::regprocedure",
          [FUNCAO],
        )
      ).rows[0]?.dono as string;
      expect(["jnf_app", "jnf_carga", "jnf_assistente"]).not.toContain(dono);
      expect(grantees.rows.map((l) => l.quem).sort()).toEqual([dono, "jnf_assistente"].sort());
      const props = await migra.query<{ definer: boolean; volatilidade: string; config: string[] }>(
        "select prosecdef as definer, provolatile as volatilidade, proconfig as config from pg_proc where oid = $1::regprocedure",
        [FUNCAO],
      );
      expect(props.rows[0]).toEqual({
        definer: true,
        volatilidade: "s",
        config: ["search_path=pg_catalog"],
      });
      for (const papel of ["jnf_app", "jnf_carga"]) {
        const r = await migra.query(
          "select has_function_privilege($1, $2::regprocedure, 'execute') as tem",
          [papel, FUNCAO],
        );
        expect(r.rows[0]?.tem, papel).toBe(false);
      }
      const a = await migra.query(
        "select has_function_privilege('jnf_assistente', $1::regprocedure, 'execute') as tem",
        [FUNCAO],
      );
      expect(a.rows[0]?.tem).toBe(true);
    });

    it("a função devolve só posição e identificadores: nenhuma coluna de texto", async () => {
      const r = await migra.query<{ nome: string; tipo: string }>(
        `select a.nome, t.typname as tipo
         from pg_proc p
         cross join lateral unnest(p.proargnames, p.proallargtypes, p.proargmodes) with ordinality
              as a(nome, oid_tipo, modo, ordem)
         join pg_type t on t.oid = a.oid_tipo
        where p.oid = $1::regprocedure and a.modo = 't'
        order by a.ordem`,
        [FUNCAO],
      );
      expect(r.rows.map((l) => `${l.nome}:${l.tipo}`)).toEqual([
        "pos:int8",
        "paragrafo_id:text",
        "fonte_id:uuid",
      ]);
    });

    it("nenhum dos três papéis da aplicação é membro de papel algum (nem pg_read_all_data)", async () => {
      const m = await migra.query(
        `select 1 from pg_auth_members m
        where m.member in ('jnf_app'::regrole, 'jnf_carga'::regrole, 'jnf_assistente'::regrole)`,
      );
      expect(m.rowCount).toBe(0);
    });
  },
);

describe.skipIf(emNeon())(
  "paridade: o que o Assistente recebe, o Estudante também lê (D-35)",
  () => {
    it("todo parágrafo e toda Fonte devolvidos são legíveis pelo Estudante e pelo Assistente, e o Estudante lê a Citação aprovada que os liga", async () => {
      let total = 0;
      for (const capitulo of [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 12]) {
        for (const l of await chamar(assistente, K(capitulo, 1), K(capitulo, 10), 20)) {
          total++;
          for (const [nome, cliente] of [
            ["Estudante", app],
            ["Assistente", assistente],
          ] as const) {
            const par = await cliente.query("select 1 from acervo.fonte_paragrafo where id = $1", [
              l.paragrafo_id,
            ]);
            expect(par.rowCount, `${nome} não lê o parágrafo ${l.paragrafo_id}`).toBe(1);
            const fonte = await cliente.query("select 1 from acervo.fonte where id = $1::uuid", [
              l.fonte_id,
            ]);
            expect(fonte.rowCount, `${nome} não lê a Fonte ${l.fonte_id}`).toBe(1);
          }
          const citacao = await app.query(
            "select 1 from acervo.citacao where fonte_paragrafo_id = $1",
            [l.paragrafo_id],
          );
          expect(
            citacao.rowCount,
            `o Estudante não lê a Citação de ${l.paragrafo_id}`,
          ).toBeGreaterThan(0);
        }
      }
      // Paridade vazia não prova nada.
      expect(total).toBeGreaterThan(30);
    });

    it("controle negativo da paridade: o parágrafo de Fonte não publicada NÃO é legível pelo Estudante, e a função não o devolve", async () => {
      const fonte = await novaFonte({ publicada: false });
      const estudo = await novoEstudo([[K(11, 1), K(11, 10)]]);
      const a = await novaAfirmacao(estudo, fonte.paragrafos);
      // Uma Fonte não publicada não deixa nem aprovar (alvo que não sustenta): a função não tem o que devolver.
      const erro = await falha(() => aprovar(a));
      expect(erro).toBe("P0003");
      const lido = await app.query("select 1 from acervo.fonte_paragrafo where id = $1", [
        fonte.paragrafos[0],
      ]);
      expect(lido.rowCount).toBe(0);
      expect(idsDe(await chamar(assistente, K(11, 1), K(11, 10)))).not.toContain(
        fonte.paragrafos[0],
      );
    });
  },
);

describe.skipIf(emNeon())("a migração 0049: idempotência e autoverificação", () => {
  it("reaplicar a migração é inofensivo: sem erro, com a mesma resposta e os mesmos privilégios", async () => {
    const antes = await chamar(assistente, K(7, 1), K(7, 10), 20);
    expect(antes).toHaveLength(20);
    await migra.query(textoDaMigracao);
    await migra.query(textoDaMigracao);
    expect(await chamar(assistente, K(7, 1), K(7, 10), 20)).toEqual(antes);
    expect(await falha(() => chamar(app, K(7, 1), K(7, 10)))).toBe("42501");
    expect(await falha(() => chamar(carga, K(7, 1), K(7, 10)))).toBe("42501");
  });

  it("não cria tabela, esquema nem extensão (nem em comentário)", async () => {
    expect(textoDaMigracao).not.toMatch(/create\s+extension/i);
    expect(textoDaMigracao).not.toMatch(/create\s+schema/i);
    expect(textoDaMigracao).not.toMatch(/create\s+table/i);
    expect(textoDaMigracao).not.toMatch(/create\s+(or\s+replace\s+)?view/i);
  });

  it("a autoverificação passa no estado limpo e reprova cada privilégio fora da matriz (e volta a passar ao restaurar)", async () => {
    const bloco = blocoDeAutoverificacao(textoDaMigracao);
    const F = FUNCAO;
    // `papel: true`: a concessão mexe em PAPEL, que é global ao cluster (uma concessão confirmada num banco é vista por TODOS os outros, e a
    // autoverificação de outro arquivo em paralelo reprovaria). Esses casos rodam sob a trava de papéis, numa transação que nunca é confirmada.
    const casos: { nome: string; quebra: string; restaura: string; papel?: boolean }[] = [
      {
        nome: "Assistente com select em conteudo.estudo_passagem",
        quebra: "grant select on conteudo.estudo_passagem to jnf_assistente",
        restaura: "revoke select on conteudo.estudo_passagem from jnf_assistente",
      },
      {
        nome: "Assistente com select numa coluna de conteudo.estudo",
        quebra: "grant select (slug) on conteudo.estudo to jnf_assistente",
        restaura: "revoke select (slug) on conteudo.estudo from jnf_assistente",
      },
      {
        nome: "Assistente com uso do esquema conteudo",
        quebra: "grant usage on schema conteudo to jnf_assistente",
        restaura: "revoke usage on schema conteudo from jnf_assistente",
      },
      {
        nome: "Assistente com select em acervo.mapa_ligacao",
        quebra: "grant select on acervo.mapa_ligacao to jnf_assistente",
        restaura: "revoke select on acervo.mapa_ligacao from jnf_assistente",
      },
      {
        nome: "Assistente com select na visão acervo.mapa_ligacao_fonte",
        quebra: "grant select on acervo.mapa_ligacao_fonte to jnf_assistente",
        restaura: "revoke select on acervo.mapa_ligacao_fonte from jnf_assistente",
      },
      {
        nome: "aplicativo executa a função",
        quebra: `grant execute on function ${F} to jnf_app`,
        restaura: `revoke execute on function ${F} from jnf_app`,
      },
      {
        nome: "carga executa a função",
        quebra: `grant execute on function ${F} to jnf_carga`,
        restaura: `revoke execute on function ${F} from jnf_carga`,
      },
      {
        nome: "PUBLIC executa a função",
        quebra: `grant execute on function ${F} to public`,
        restaura: `revoke execute on function ${F} from public`,
      },
      {
        nome: "Assistente SEM execute",
        quebra: `revoke execute on function ${F} from jnf_assistente`,
        restaura: `grant execute on function ${F} to jnf_assistente`,
      },
      {
        nome: "função security invoker",
        quebra: `alter function ${F} security invoker`,
        restaura: `alter function ${F} security definer`,
      },
      {
        nome: "search_path aberto",
        quebra: `alter function ${F} set search_path = public, pg_catalog`,
        restaura: `alter function ${F} set search_path = pg_catalog`,
      },
      {
        nome: "Assistente membro de papel de leitura geral",
        quebra: "grant pg_read_all_data to jnf_assistente",
        restaura: "revoke pg_read_all_data from jnf_assistente",
        papel: true,
      },
    ];
    const falhaDoBloco = (cliente: pg.Client) =>
      cliente.query(bloco).then(
        () => undefined,
        (e: unknown) => e as { code?: string; message?: string },
      );
    await admin.query(bloco);
    for (const caso of casos) {
      if (caso.papel) {
        const erro = await comTravaDePapeis(banco?.url ?? "", async () => {
          const c = new pg.Client({ connectionString: banco?.url });
          await c.connect();
          try {
            await c.query("begin");
            await c.query(caso.quebra);
            return await falhaDoBloco(c);
          } finally {
            await c.query("rollback").catch(() => {});
            await c.end();
          }
        });
        expect(erro?.code, caso.nome).toBe("42501");
        expect(erro?.message, caso.nome).toMatch(/^privilegio fora da matriz/);
        // Nada ficou confirmado: nenhum papel da aplicação é membro de papel algum, e o bloco volta a passar.
        const membros = await admin.query(
          "select 1 from pg_auth_members where member in ('jnf_app'::regrole, 'jnf_carga'::regrole, 'jnf_assistente'::regrole)",
        );
        expect(membros.rowCount, caso.nome).toBe(0);
        await admin.query(bloco);
        continue;
      }
      await admin.query(caso.quebra);
      try {
        const erro = await falhaDoBloco(admin);
        expect(erro?.code, caso.nome).toBe("42501");
        expect(erro?.message, caso.nome).toMatch(/^privilegio fora da matriz/);
      } finally {
        await admin.query(caso.restaura);
      }
      await admin.query(bloco);
    }
  });
});
