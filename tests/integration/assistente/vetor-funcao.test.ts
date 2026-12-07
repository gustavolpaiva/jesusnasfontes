import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { gerarBootstrapSql } from "../../../scripts/db/gerar-bootstrap-sql";
import { urlDoPapel } from "../../../src/db/url";
import { type IdsSemeados, semearAcervoDoAssistente } from "../../support/acervo-do-assistente";
import {
  type BancoDeExecucao,
  criarBancoDeExecucao,
  criarBancoPreparado,
  removerBancoDeExecucao,
} from "../../support/banco-local";
import { comPapelSabotado } from "../../support/trava-de-papeis";

// Busca vetorial exata do Assistente (plano 04-15, ASST-01, ASST-04; D-35, D-37): a função `acervo.recuperar_vetor` devolve só
// IDENTIFICADORES e distância, só ao `jnf_assistente`, e só de parágrafo de Fonte integral PUBLICADA, que o Estudante (`jnf_app`) também lê. A
// visibilidade é filtrada DENTRO da função (ela é `security definer` e ignora a política de linha). A tabela de vetores não é legível por
// ninguém além da carga. Cria dado, então usa um banco descartável SÓ deste arquivo e não roda no Neon (a extensão só existe lá depois do
// bootstrap do dono, plano 04-41). Todo valor sintético: vetores de 1.024 dimensões com poucos componentes não nulos.

const emNeon = () => inject("alvoBanco") === "neon";
const PASTA_DO_PRODUTO = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const PASTA_DE_MIGRACOES = path.join(PASTA_DO_PRODUTO, "db", "migrations");
const MIGRACAO = path.join(PASTA_DE_MIGRACOES, "0047_acervo_assistente_vetor.sql");
// A 0047 é imutável (migração aplicada nunca se edita); o filtro do vetor obsoleto vive na 0054, que redefine a função.
const MIGRACAO_FILTRO = path.join(PASTA_DE_MIGRACOES, "0054_acervo_assistente_vetor_obsoleto.sql");
const FUNCAO = "acervo.recuperar_vetor(public.halfvec,text,integer)";
const TABELA = "acervo.assistente_vetor";
const MENSAGEM_SEM_EXTENSAO = "extensão vector ausente: rode o bootstrap do dono";
const MENSAGEM_EXTENSAO_FORA = "extensão vector fora do esquema public: rode o bootstrap do dono";

const DIM = 1024;
/** Vetor de 1.024 dimensões: só os componentes dados são não nulos (índice → valor). */
const vet = (componentes: Record<number, number>, dim = DIM): string => {
  const v = Array<number>(dim).fill(0);
  for (const [i, valor] of Object.entries(componentes)) v[Number(i)] = valor;
  return `[${v.join(",")}]`;
};
const E0 = vet({ 0: 1 });
const E1 = vet({ 1: 1 });
const DIAGONAL = vet({ 0: 1, 1: 1 });
const DIST_DIAGONAL = 1 - Math.SQRT1_2;

const M = "modelo-a";
const M_OUTRO = "modelo-b";
const M_LOTE = "modelo-lote";

type Papel = "carga" | "migra" | "assistente" | "app";
type Linha = { pos: string; paragrafo_id: string; fonte_id: string; distancia: number };

const codigoDe = (erro: unknown) => (erro as { code?: string }).code;
const falha = (fn: () => Promise<unknown>) => fn().then(() => undefined, codigoDe);

let banco: BancoDeExecucao | undefined;
const bancosExtras: BancoDeExecucao[] = [];
const abertos: pg.Client[] = [];
let admin: pg.Client;
let carga: pg.Client;
let migra: pg.Client;
let assistente: pg.Client;
let app: pg.Client;
let ids = {} as IdsSemeados;
let textoDaMigracao = "";
let textoDoFiltro = "";
// Parágrafos semeados, pelo cenário.
const A = "integral-publicada-a/s1/p1"; // distância 0 em E0
const B = "integral-publicada-a/s1/p2"; // diagonal
const C = "integral-publicada-b/s1/p1"; // E1
const NAO_PUBLICADA = "integral-nao-publicada/s1/p1";
const A_S2 = "integral-publicada-a/s2/p1";
const D_FICHA = "ficha-com-paragrafo/s1/p1";
const D_REVISADA_IA = "integral-publicada-b/s1/p2";
let fonteDeA = "";
let fonteDeC = "";
let fonteDaFichaComParagrafo = "";

async function conectar(papel: Papel): Promise<pg.Client> {
  const c = new pg.Client({ connectionString: urlDoPapel(papel, { agrupada: false }) });
  await c.connect();
  abertos.push(c);
  return c;
}

async function buscar(
  cliente: pg.Client,
  consulta: string | null,
  modelo: string | null,
  limite: number | null = 20,
): Promise<Linha[]> {
  const r = await cliente.query<Linha>(
    "select pos::text as pos, paragrafo_id, fonte_id, distancia from acervo.recuperar_vetor($1::halfvec, $2, $3)",
    [consulta, modelo, limite],
  );
  return r.rows;
}

const ids_ = (linhas: Linha[]) => linhas.map((l) => l.paragrafo_id);

const shaDoTexto = (texto: string): string =>
  createHash("sha256").update(texto, "utf8").digest("hex");

async function shaDoTextoAtual(cliente: pg.Client, paragrafo: string): Promise<string> {
  const r = await cliente.query<{ texto: string }>(
    "select texto from acervo.fonte_paragrafo where id = $1",
    [paragrafo],
  );
  const texto = r.rows[0]?.texto;
  if (texto === undefined) throw new Error(`parágrafo de teste inexistente: ${paragrafo}`);
  return shaDoTexto(texto);
}

async function gravarVetor(
  cliente: pg.Client,
  paragrafo: string,
  fonte: string,
  modelo: string,
  v: string,
  shaForcado?: string,
): Promise<void> {
  // O sha gravado é o do texto ATUAL do parágrafo (a mesma definição do vetorizar.ts: sha256 do UTF-8): vetor com outro sha é obsoleto e a função não o devolve.
  const sha = shaForcado ?? (await shaDoTextoAtual(cliente, paragrafo));
  await cliente.query(
    `insert into ${TABELA} (paragrafo_id, fonte_id, modelo, dim, texto_sha256, v)
     values ($1, $2::uuid, $3, 1024, $4, $5::halfvec)
     on conflict (paragrafo_id, modelo) do update set v = excluded.v, texto_sha256 = excluded.texto_sha256,
       fonte_id = excluded.fonte_id, atualizado_em = now()`,
    [paragrafo, fonte, modelo, sha, v],
  );
}

/** Troca a Fonte de teste entre ficha e integral. Os gatilhos do Acervo recusam texto integral em obra protegida: o dono do banco os desliga só nesta transação. */
async function virarFicha(ficha: boolean): Promise<void> {
  await admin.query("begin");
  try {
    await admin.query("set local session_replication_role = replica");
    await admin.query(
      `update acervo.fonte set tipo_texto = $2, obra_protegida = $3 where id = $1`,
      [fonteDaFichaComParagrafo, ficha ? "ficha" : "integral", ficha],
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
  if (i < 0) throw new Error("a migração 0047 não tem o bloco de autoverificação");
  return texto.slice(i);
}

beforeAll(async () => {
  if (emNeon()) return;
  textoDaMigracao = readFileSync(MIGRACAO, "utf8");
  textoDoFiltro = readFileSync(MIGRACAO_FILTRO, "utf8");
  const preparado = await criarBancoPreparado(); // PREPARO
  banco = preparado.banco;
  Object.assign(process.env, preparado.env);
  admin = new pg.Client({ connectionString: banco.url });
  await admin.connect();
  abertos.push(admin);
  carga = await conectar("carga");
  migra = await conectar("migra");
  assistente = await conectar("assistente");
  app = await conectar("app");

  ids = await semearAcervoDoAssistente({ carga, migra });
  fonteDeA = ids.integralPublicada[0] as string;
  fonteDeC = ids.integralPublicada[1] as string;

  // Fonte que nasce integral, com um parágrafo, e vira FICHA depois: o banco não impede o estado (só a inserção do texto), a função tem de ignorá-lo.
  const f = await migra.query<{ id: string }>(
    `insert into acervo.fonte (slug, titulo, nivel, tipo_texto, idioma, licenca, origem_url, origem_nome, publicada)
     values ('ficha-com-paragrafo', 'Obra de ficha', 'primaria', 'integral', 'en', 'dominio-publico', 'https://exemplo.invalid/f', 'Origem de Teste', true) returning id`,
  );
  fonteDaFichaComParagrafo = (f.rows[0] as { id: string }).id;
  await migra.query(
    `insert into acervo.fonte_secao (id, fonte_id, slug, ordem, titulo)
     values ('ficha-com-paragrafo/s1', $1, 's1', 1, 'Seção 1')`,
    [fonteDaFichaComParagrafo],
  );
  await migra.query(
    `insert into acervo.fonte_paragrafo (id, secao_id, ordem, ref, idioma, texto)
     values ($1, 'ficha-com-paragrafo/s1', 1, '1.1', 'en', 'Texto em inglês de teste.')`,
    [D_FICHA],
  );
  await virarFicha(true);

  // Três vizinhos do modelo A e as armadilhas, todos a distância 0 de E0 quando atrás de uma armadilha.
  await gravarVetor(carga, A, fonteDeA, M, E0);
  await gravarVetor(carga, B, fonteDeA, M, DIAGONAL);
  await gravarVetor(carga, C, fonteDeC, M, E1);
  await gravarVetor(carga, NAO_PUBLICADA, ids.integralNaoPublicada, M, E0);
  await gravarVetor(carga, D_FICHA, fonteDaFichaComParagrafo, M, E0);
  // Ficha revisada por IA: o vetor aponta o parágrafo de outra Fonte com o id da ficha; nunca volta (D-35).
  await gravarVetor(carga, D_REVISADA_IA, ids.fichaRevisadaPorIa, M, E0);
  // Outro modelo: o parágrafo A_S2 só tem vetor dele, e A tem um vetor distante.
  await gravarVetor(carga, A_S2, fonteDeA, M_OUTRO, E0);
  await gravarVetor(carga, A, fonteDeA, M_OUTRO, E1);
}, 180_000);

afterAll(async () => {
  if (emNeon()) return;
  for (const c of abertos) await c.end().catch(() => {});
  if (banco) await removerBancoDeExecucao(banco.nome);
  for (const extra of bancosExtras) await removerBancoDeExecucao(extra.nome);
});

describe.skipIf(emNeon())("o vizinho mais próximo, só de Fonte integral publicada", () => {
  it("devolve o parágrafo mais próximo primeiro, com distância crescente e posição 1, 2, 3", async () => {
    const linhas = await buscar(assistente, E0, M, 20);
    expect(ids_(linhas)).toEqual([A, B, C]);
    expect(linhas.map((l) => l.pos)).toEqual(["1", "2", "3"]);
    expect(linhas[0]?.distancia).toBeCloseTo(0, 6);
    expect(linhas[1]?.distancia).toBeCloseTo(DIST_DIAGONAL, 4);
    expect(linhas[2]?.distancia).toBeCloseTo(1, 6);
    expect(linhas.map((l) => l.fonte_id)).toEqual([fonteDeA, fonteDeA, fonteDeC]);
  });

  it("a consulta mais perto de outro vizinho muda a ordem (a ordem é a da distância, não a de inserção)", async () => {
    expect(ids_(await buscar(assistente, E1, M, 20))).toEqual([C, B, A]);
    expect(ids_(await buscar(assistente, DIAGONAL, M, 20))).toEqual([B, A, C]);
  });

  it("Fonte NÃO publicada nunca volta, embora seja o vizinho mais próximo; publicada, o mesmo parágrafo volta (controle positivo)", async () => {
    const antes = await buscar(assistente, E0, M, 20);
    expect(ids_(antes)).not.toContain(NAO_PUBLICADA);
    // O dado está lá: o dono do banco lê a linha (o controle mede algo).
    const linha = await migra.query(`select 1 from ${TABELA} where paragrafo_id = $1`, [
      NAO_PUBLICADA,
    ]);
    expect(linha.rowCount).toBe(1);
    await migra.query("update acervo.fonte set publicada = true where id = $1", [
      ids.integralNaoPublicada,
    ]);
    try {
      const depois = await buscar(assistente, E0, M, 20);
      expect(ids_(depois)).toContain(NAO_PUBLICADA);
      expect(depois).toHaveLength(antes.length + 1);
    } finally {
      await migra.query("update acervo.fonte set publicada = false where id = $1", [
        ids.integralNaoPublicada,
      ]);
    }
    expect(ids_(await buscar(assistente, E0, M, 20))).not.toContain(NAO_PUBLICADA);
  });

  it("parágrafo de Fonte cujo tipo_texto não é integral nunca volta, mesmo publicada; integral, o mesmo parágrafo volta (controle positivo)", async () => {
    expect(ids_(await buscar(assistente, E0, M, 20))).not.toContain(D_FICHA);
    await virarFicha(false);
    try {
      expect(ids_(await buscar(assistente, E0, M, 20))).toContain(D_FICHA);
    } finally {
      await virarFicha(true);
    }
    expect(ids_(await buscar(assistente, E0, M, 20))).not.toContain(D_FICHA);
  });

  it("a ficha revisada por IA não aparece (D-35): o vetor com o id dela não vale, e o Estudante a lê (o controle mede algo)", async () => {
    const linhas = await buscar(assistente, E0, M, 20);
    expect(linhas.some((l) => l.fonte_id === ids.fichaRevisadaPorIa)).toBe(false);
    expect(ids_(linhas)).not.toContain(D_REVISADA_IA);
    // O Estudante lê essa ficha; o Assistente, direto, não.
    const doEstudante = await app.query("select 1 from acervo.ficha where fonte_id = $1", [
      ids.fichaRevisadaPorIa,
    ]);
    expect(doEstudante.rowCount).toBe(1);
    const doAssistente = await assistente.query("select 1 from acervo.ficha where fonte_id = $1", [
      ids.fichaRevisadaPorIa,
    ]);
    expect(doAssistente.rowCount).toBe(0);
    // Controle positivo: o mesmo parágrafo, com a Fonte certa, volta (num modelo à parte).
    await gravarVetor(carga, D_REVISADA_IA, fonteDeC, "modelo-controle", E0);
    expect(ids_(await buscar(assistente, E0, "modelo-controle", 20))).toEqual([D_REVISADA_IA]);
  });
});

describe.skipIf(emNeon())(
  "a visibilidade vem da cadeia real, não do que a linha do vetor declara",
  () => {
    it("vetor de parágrafo de Fonte NÃO publicada, gravado com a fonte_id de uma Fonte publicada, nunca volta", async () => {
      const mentiroso = "integral-nao-publicada/s1/p2";
      await gravarVetor(carga, mentiroso, fonteDeA, "modelo-mentiroso", E0);
      // O dado está lá e a Fonte declarada é publicada: só a cadeia parágrafo → seção → Fonte o denuncia.
      const declarada = await migra.query<{ publicada: boolean }>(
        `select f.publicada from ${TABELA} v join acervo.fonte f on f.id = v.fonte_id where v.paragrafo_id = $1`,
        [mentiroso],
      );
      expect(declarada.rows[0]?.publicada).toBe(true);
      expect(await buscar(assistente, E0, "modelo-mentiroso", 20)).toEqual([]);
      // Controle positivo: o parágrafo de Fonte publicada, com a fonte_id certa, no mesmo modelo, volta.
      await gravarVetor(carga, A, fonteDeA, "modelo-mentiroso", E0);
      expect(ids_(await buscar(assistente, E0, "modelo-mentiroso", 20))).toEqual([A]);
      // Parágrafo publicado com a fonte_id de OUTRA Fonte publicada também não volta (a linha mente sobre a origem).
      await gravarVetor(carga, B, fonteDeC, "modelo-mentiroso", E0);
      expect(ids_(await buscar(assistente, E0, "modelo-mentiroso", 20))).toEqual([A]);
    });
  },
);

describe.skipIf(emNeon())(
  "vetor obsoleto nunca recupera: o texto do parágrafo mudou depois da vetorização",
  () => {
    const OBSOLETO = "integral-publicada-b/s1/p7";
    const M_OBSOLETO = "modelo-obsoleto";
    const TEXTO_NOVO = "Texto editado no painel depois da vetorização, outro conteúdo.";

    it("editar o texto de um parágrafo vetorizado tira o vetor velho da busca; reescrever o vetor com o sha do texto novo o traz de volta", async () => {
      await migra.query(
        `insert into acervo.fonte_paragrafo (id, secao_id, ordem, ref, idioma, texto)
         values ($1, 'integral-publicada-b/s1', 7, '1.7', 'en', 'Texto original do parágrafo vetorizado.')`,
        [OBSOLETO],
      );
      try {
        await gravarVetor(carga, OBSOLETO, fonteDeC, M_OBSOLETO, E0);
        await gravarVetor(carga, A, fonteDeA, M_OBSOLETO, E1);
        // Controle positivo: sha gravado = sha do texto atual, o parágrafo volta como vizinho mais próximo, a distância 0.
        const antes = await buscar(assistente, E0, M_OBSOLETO, 20);
        expect(ids_(antes)).toEqual([OBSOLETO, A]);
        expect(antes[0]?.distancia).toBeCloseTo(0, 6);

        // O painel edita o texto: o vetor gravado é do texto antigo e a linha continua lá (o controle mede algo).
        await migra.query("update acervo.fonte_paragrafo set texto = $2 where id = $1", [
          OBSOLETO,
          TEXTO_NOVO,
        ]);
        const gravada = await migra.query<{ texto_sha256: string }>(
          `select texto_sha256 from ${TABELA} where paragrafo_id = $1 and modelo = $2`,
          [OBSOLETO, M_OBSOLETO],
        );
        expect(gravada.rowCount).toBe(1);
        expect(gravada.rows[0]?.texto_sha256).not.toBe(shaDoTexto(TEXTO_NOVO));
        const depois = await buscar(assistente, E0, M_OBSOLETO, 20);
        expect(ids_(depois)).toEqual([A]);
        expect(ids_(await buscar(assistente, E1, M_OBSOLETO, 20))).not.toContain(OBSOLETO);

        // A carga revetoriza (upsert com o sha do texto novo): o parágrafo volta, com a distância do vetor novo.
        await gravarVetor(carga, OBSOLETO, fonteDeC, M_OBSOLETO, E1);
        const revetorizado = await buscar(assistente, E1, M_OBSOLETO, 20);
        expect(ids_(revetorizado).sort()).toEqual([A, OBSOLETO].sort());
        expect(revetorizado[0]?.distancia).toBeCloseTo(0, 6);
        expect(ids_(await buscar(assistente, E0, M_OBSOLETO, 20))).toContain(OBSOLETO);
      } finally {
        await carga.query("delete from acervo.fonte_paragrafo where id = $1", [OBSOLETO]);
      }
    });

    it("texto inalterado continua devolvendo; sha gravado que não é o do texto atual nunca devolve, qualquer que seja o vetor", async () => {
      // O mesmo parágrafo A, no modelo do controle: sha certo volta, sha qualquer não.
      await gravarVetor(carga, A, fonteDeA, "modelo-sha-certo", E0);
      expect(ids_(await buscar(assistente, E0, "modelo-sha-certo", 20))).toEqual([A]);
      await gravarVetor(carga, A, fonteDeA, "modelo-sha-errado", E0, "d".repeat(64));
      expect(await buscar(assistente, E0, "modelo-sha-errado", 20)).toEqual([]);
    });

    it("texto com acento e emoji: o hash do banco é o mesmo do vetorizar.ts (sha256 do UTF-8), então o vetor corrente volta", async () => {
      const acentuado = "integral-publicada-b/s1/p8";
      await migra.query(
        `insert into acervo.fonte_paragrafo (id, secao_id, ordem, ref, idioma, texto)
         values ($1, 'integral-publicada-b/s1', 8, '1.8', 'pt', 'Ação, coração e aleluia: λόγος 🙂')`,
        [acentuado],
      );
      try {
        await gravarVetor(carga, acentuado, fonteDeC, "modelo-utf8", E0);
        expect(ids_(await buscar(assistente, E0, "modelo-utf8", 20))).toEqual([acentuado]);
      } finally {
        await carga.query("delete from acervo.fonte_paragrafo where id = $1", [acentuado]);
      }
    });
  },
);

describe.skipIf(emNeon())("modelo, teto, dimensão e entradas de borda", () => {
  it("vetor de OUTRO modelo nunca é comparado (Armadilha 6); cada modelo devolve só os seus", async () => {
    expect(ids_(await buscar(assistente, E0, M_OUTRO, 20))).toEqual([A_S2, A]);
    expect(ids_(await buscar(assistente, E0, M, 20))).not.toContain(A_S2);
    expect(await buscar(assistente, E0, "modelo-que-nao-existe", 20)).toEqual([]);
    // Mesmo parágrafo nos dois modelos: a distância vem do vetor do modelo pedido.
    const a1 = (await buscar(assistente, E0, M, 20)).find((l) => l.paragrafo_id === A);
    const a2 = (await buscar(assistente, E0, M_OUTRO, 20)).find((l) => l.paragrafo_id === A);
    expect(a1?.distancia).toBeCloseTo(0, 6);
    expect(a2?.distancia).toBeCloseTo(1, 6);
  });

  it("p_limite: acima de 50 devolve no máximo 50; 7 devolve 7; nulo vale 20; 0 e negativo devolvem vazio", async () => {
    const lote = await migra.query<{ id: string }>(
      `insert into acervo.fonte (slug, titulo, nivel, tipo_texto, idioma, licenca, origem_url, origem_nome, publicada)
       values ('integral-lote', 'Lote', 'primaria', 'integral', 'en', 'dominio-publico', 'https://exemplo.invalid/lote', 'Origem de Teste', true)
       returning id`,
    );
    const fonte = (lote.rows[0] as { id: string }).id;
    await migra.query(
      `insert into acervo.fonte_secao (id, fonte_id, slug, ordem, titulo) values ('integral-lote/s1', $1, 's1', 1, 'Lote')`,
      [fonte],
    );
    for (let i = 1; i <= 60; i++) {
      const par = `integral-lote/s1/p${i}`;
      await migra.query(
        `insert into acervo.fonte_paragrafo (id, secao_id, ordem, ref, idioma, texto)
         values ($1, 'integral-lote/s1', $2, $3, 'en', 'Texto em inglês de teste.')`,
        [par, i, `1.${i}`],
      );
      // Distâncias todas diferentes: o componente 2 + i cresce com i, então p1 é o mais próximo de E0.
      await gravarVetor(carga, par, fonte, M_LOTE, vet({ 0: 1, [1 + i]: 0.01 * i }));
    }
    expect(await buscar(assistente, E0, M_LOTE, 1000)).toHaveLength(50);
    expect(await buscar(assistente, E0, M_LOTE, 50)).toHaveLength(50);
    expect(await buscar(assistente, E0, M_LOTE, 7)).toHaveLength(7);
    expect(await buscar(assistente, E0, M_LOTE, null)).toHaveLength(20);
    expect(await buscar(assistente, E0, M_LOTE, 0)).toEqual([]);
    expect(await buscar(assistente, E0, M_LOTE, -3)).toEqual([]);
    // Os 50 são os 50 mais próximos, na ordem: p1 (o mais perto) até p50.
    const cinquenta = await buscar(assistente, E0, M_LOTE, 1000);
    expect(ids_(cinquenta)).toEqual(
      Array.from({ length: 50 }, (_, i) => `integral-lote/s1/p${i + 1}`),
    );
    for (let i = 1; i < cinquenta.length; i++) {
      expect((cinquenta[i] as Linha).distancia).toBeGreaterThan(
        (cinquenta[i - 1] as Linha).distancia,
      );
    }
  });

  it("vetor de consulta com dimensão diferente de 1.024 falha, sem devolver nada; o de 1.024 funciona (controle positivo)", async () => {
    expect(await falha(() => buscar(assistente, vet({ 0: 1 }, 3), M))).toBe("22023");
    expect(await falha(() => buscar(assistente, vet({ 0: 1 }, 1025), M))).toBe("22023");
    expect(await buscar(assistente, E0, M)).not.toHaveLength(0);
  });

  it("consulta nula, modelo nulo ou vetor zero devolvem vazio, sem erro", async () => {
    expect(await buscar(assistente, null, M)).toEqual([]);
    expect(await buscar(assistente, E0, null)).toEqual([]);
    expect(await buscar(assistente, vet({}), M)).toEqual([]);
  });

  it("a tabela recusa dimensão e vetor fora do contrato: halfvec(1024), dim 1024, sha de 64 hexadecimais, vetor não nulo", async () => {
    const inserir = (v: string, dim: number, sha: string, modelo = "modelo-recusa") =>
      carga.query(
        `insert into ${TABELA} (paragrafo_id, fonte_id, modelo, dim, texto_sha256, v) values ($1, $2::uuid, $3, $4, $5, $6::halfvec)`,
        [A, fonteDeA, modelo, dim, sha, v],
      );
    expect(await falha(() => inserir(vet({ 0: 1 }, 512), 1024, "e".repeat(64)))).toBe("22000");
    expect(await falha(() => inserir(E0, 512, "e".repeat(64)))).toBe("23514");
    expect(await falha(() => inserir(E0, 1024, "xyz"))).toBe("23514");
    expect(await falha(() => inserir(E0, 1024, "E".repeat(64)))).toBe("23514");
    expect(await falha(() => inserir(vet({}), 1024, "e".repeat(64)))).toBe("23514");
    // Parágrafo ou Fonte que não existem: chave estrangeira.
    expect(
      await falha(() =>
        carga.query(
          `insert into ${TABELA} (paragrafo_id, fonte_id, modelo, dim, texto_sha256, v)
           values ('nao-existe/s1/p1', $1::uuid, 'm', 1024, $2, $3::halfvec)`,
          [fonteDeA, "e".repeat(64), E0],
        ),
      ),
    ).toBe("23503");
    expect(
      await falha(() =>
        carga.query(
          `insert into ${TABELA} (paragrafo_id, fonte_id, modelo, dim, texto_sha256, v)
           values ($1, '00000000-0000-4000-8000-0000000000ee', 'm', 1024, $2, $3::halfvec)`,
          [A, "e".repeat(64), E0],
        ),
      ),
    ).toBe("23503");
    // Controle positivo: a mesma linha com tudo certo entra.
    await inserir(E0, 1024, "e".repeat(64));
  });

  it("a remoção de um parágrafo pela carga leva o vetor dele junto (a carga autorizada apaga parágrafo)", async () => {
    await migra.query(
      `insert into acervo.fonte_paragrafo (id, secao_id, ordem, ref, idioma, texto)
       values ('integral-publicada-b/s1/p9', 'integral-publicada-b/s1', 9, '1.9', 'en', 'Texto em inglês de teste.')`,
    );
    await gravarVetor(carga, "integral-publicada-b/s1/p9", fonteDeC, M, E0);
    expect(ids_(await buscar(assistente, E0, M, 20))).toContain("integral-publicada-b/s1/p9");
    await carga.query("delete from acervo.fonte_paragrafo where id = 'integral-publicada-b/s1/p9'");
    expect(ids_(await buscar(assistente, E0, M, 20))).not.toContain("integral-publicada-b/s1/p9");
    const restou = await migra.query(`select 1 from ${TABELA} where paragrafo_id = $1`, [
      "integral-publicada-b/s1/p9",
    ]);
    expect(restou.rowCount).toBe(0);
  });

  it("o vetor atualizado vale na hora (a carga reescreve com upsert) e a chave é (parágrafo, modelo)", async () => {
    await gravarVetor(carga, C, fonteDeC, "modelo-upsert", E0);
    await gravarVetor(carga, C, fonteDeC, "modelo-upsert", E1);
    const linhas = await buscar(assistente, E1, "modelo-upsert", 20);
    expect(ids_(linhas)).toEqual([C]);
    expect(linhas[0]?.distancia).toBeCloseTo(0, 6);
    const n = await migra.query(
      `select count(*)::int as n from ${TABELA} where modelo = 'modelo-upsert'`,
    );
    expect((n.rows[0] as { n: number }).n).toBe(1);
  });
});

describe.skipIf(emNeon())("quem executa e quem lê a tabela (T-04-35, T-04-36)", () => {
  it("jnf_assistente executa; jnf_app e jnf_carga recebem 42501 (controle: as mesmas conexões leem o que podem)", async () => {
    expect(await buscar(assistente, E0, M)).not.toHaveLength(0);
    for (const cliente of [app, carga]) {
      expect(await falha(() => buscar(cliente, E0, M))).toBe("42501");
    }
    // Controle: não é conexão quebrada.
    expect((await app.query("select count(*)::int as n from acervo.fonte")).rows[0]).toBeDefined();
    expect((await carga.query(`select count(*)::int as n from ${TABELA}`)).rows[0]).toBeDefined();
  });

  it("jnf_assistente e jnf_app levam 42501 ao ler a tabela direto, inclusive por coluna; a carga lê (controle positivo)", async () => {
    for (const cliente of [assistente, app]) {
      expect(await falha(() => cliente.query(`select count(*) from ${TABELA}`))).toBe("42501");
      expect(await falha(() => cliente.query(`select paragrafo_id from ${TABELA}`))).toBe("42501");
      expect(await falha(() => cliente.query(`select v from ${TABELA}`))).toBe("42501");
      expect(
        await falha(() =>
          cliente.query(
            `insert into ${TABELA} (paragrafo_id, fonte_id, modelo, dim, texto_sha256, v) values ($1, $2::uuid, 'x', 1024, $3, $4::halfvec)`,
            [A, fonteDeA, "f".repeat(64), E0],
          ),
        ),
      ).toBe("42501");
      expect(await falha(() => cliente.query(`update ${TABELA} set dim = dim`))).toBe("42501");
      expect(await falha(() => cliente.query(`delete from ${TABELA}`))).toBe("42501");
    }
    const lido = await carga.query<{ n: number }>(`select count(*)::int as n from ${TABELA}`);
    expect(lido.rows[0]?.n).toBeGreaterThan(5);
  });

  it("a carga não apaga nem esvazia a tabela (sem delete, sem truncate); o dono do banco a lê", async () => {
    expect(await falha(() => carga.query(`delete from ${TABELA} where modelo = 'x'`))).toBe(
      "42501",
    );
    expect(await falha(() => carga.query(`truncate ${TABELA}`))).toBe("42501");
    const n = await migra.query<{ n: number }>(`select count(*)::int as n from ${TABELA}`);
    expect(n.rows[0]?.n).toBeGreaterThan(5);
  });

  it("o catálogo confere: execute só do dono e do jnf_assistente; security definer com search_path fixo; dono que não é papel da aplicação", async () => {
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
    // O dono da tabela também não é papel da aplicação.
    const donoTabela = await migra.query<{ dono: string }>(
      `select pg_get_userbyid(relowner) as dono from pg_class where oid = $1::regclass`,
      [TABELA],
    );
    expect(["jnf_app", "jnf_carga", "jnf_assistente"]).not.toContain(donoTabela.rows[0]?.dono);
  });

  it("a função devolve só identificadores e distância: nenhuma coluna de texto nem o vetor", async () => {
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
      "distancia:float8",
    ]);
  });

  it("nenhum dos três papéis da aplicação é membro de papel algum (nem pg_read_all_data)", async () => {
    const m = await migra.query<{ de: string; para: string }>(
      `select m.member::regrole::text as de, m.roleid::regrole::text as para
         from pg_auth_members m
        where m.member in ('jnf_app'::regrole, 'jnf_carga'::regrole, 'jnf_assistente'::regrole)`,
    );
    expect(m.rows).toEqual([]);
  });
});

describe.skipIf(emNeon())(
  "paridade: o que o Assistente recebe, o Estudante também lê (D-35)",
  () => {
    it("todo parágrafo e toda Fonte devolvidos ao Assistente são legíveis pelo Estudante e pelo próprio Assistente, em várias consultas", async () => {
      const consultas = [
        [E0, M],
        [E1, M],
        [DIAGONAL, M],
        [E0, M_OUTRO],
        [E0, M_LOTE],
        [vet({ 5: 1, 9: 1 }), M_LOTE],
      ] as const;
      let total = 0;
      for (const [consulta, modelo] of consultas) {
        for (const l of await buscar(assistente, consulta, modelo, 50)) {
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
        }
      }
      // Paridade vazia não prova nada.
      expect(total).toBeGreaterThan(50);
    });

    it("controle negativo da paridade: o parágrafo de Fonte não publicada NÃO é legível pelo Estudante, e a função não o devolve", async () => {
      const lido = await app.query("select 1 from acervo.fonte_paragrafo where id = $1", [
        NAO_PUBLICADA,
      ]);
      expect(lido.rowCount).toBe(0);
      expect(ids_(await buscar(assistente, E0, M, 50))).not.toContain(NAO_PUBLICADA);
    });
  },
);

describe.skipIf(emNeon())(
  "a migração 0047: extensão do dono, idempotência e autoverificação",
  () => {
    it("a extensão vem do bootstrap (executor e SQL colável do dono), no esquema public; nenhuma migração a cria nem cria esquema", async () => {
      const ext = await admin.query<{ extname: string; esquema: string }>(
        "select extname, extnamespace::regnamespace::text as esquema from pg_extension where extname = 'vector'",
      );
      expect(ext.rows).toEqual([{ extname: "vector", esquema: "public" }]);
      const sqlDoDono = gerarBootstrapSql();
      expect(sqlDoDono.split("\n")).toContain("create extension if not exists vector;");
      expect(sqlDoDono.split("\n")).toContain("create extension if not exists unaccent;");
      const executor = readFileSync(
        path.join(PASTA_DO_PRODUTO, "scripts", "db", "bootstrap-papeis.ts"),
        "utf8",
      );
      expect(executor).toContain('"create extension if not exists vector"');
      for (const arquivo of readdirSync(PASTA_DE_MIGRACOES).filter((n) => n.endsWith(".sql"))) {
        const semComentario = readFileSync(path.join(PASTA_DE_MIGRACOES, arquivo), "utf8")
          .split("\n")
          .map((l) => l.replace(/--.*$/, ""))
          .join("\n");
        expect(semComentario, arquivo).not.toMatch(/create\s+extension/i);
        expect(semComentario, arquivo).not.toMatch(/create\s+schema/i);
      }
      // A própria 0047, comentários inclusos, não traz as duas expressões (a prova do plano vale pelo texto inteiro).
      expect(textoDaMigracao).not.toMatch(/create\s+extension/i);
      expect(textoDaMigracao).not.toMatch(/create\s+schema/i);
      expect(textoDoFiltro).not.toMatch(/create\s+extension/i);
      expect(textoDoFiltro).not.toMatch(/create\s+schema/i);
    });

    it("reaplicar a migração é inofensivo: sem erro, sem perder vetor, com os mesmos privilégios", async () => {
      const antes = await migra.query<{ n: number }>(`select count(*)::int as n from ${TABELA}`);
      // Na ordem do executor: a 0047 recria a função SEM filtro e a 0054 a redefine com ele; duas vezes, sem erro.
      for (let i = 0; i < 2; i++) {
        await migra.query(textoDaMigracao);
        await migra.query(textoDoFiltro);
      }
      const depois = await migra.query<{ n: number }>(`select count(*)::int as n from ${TABELA}`);
      expect(depois.rows[0]?.n).toBe(antes.rows[0]?.n);
      expect(ids_(await buscar(assistente, E0, M, 20))).toEqual([A, B, C]);
      expect(await falha(() => buscar(app, E0, M))).toBe("42501");
      expect(await falha(() => assistente.query(`select count(*) from ${TABELA}`))).toBe("42501");
    });

    it("sem a extensão a migração FALHA ALTO, com código e texto fixos, antes de tocar em qualquer objeto; com a extensão num esquema que não é o public, também", async () => {
      const semExtensao = await criarBancoDeExecucao();
      bancosExtras.push(semExtensao);
      const c1 = new pg.Client({ connectionString: semExtensao.url });
      await c1.connect();
      try {
        const erro = await c1.query(textoDaMigracao).then(
          () => undefined,
          (e: unknown) => e as { code?: string; message?: string },
        );
        expect(erro?.code).toBe("55000");
        expect(erro?.message).toBe(MENSAGEM_SEM_EXTENSAO);
        // A 0054 também: antes de tocar em qualquer objeto, com o mesmo código e o mesmo texto.
        const erroDoFiltro = await c1.query(textoDoFiltro).then(
          () => undefined,
          (e: unknown) => e as { code?: string; message?: string },
        );
        expect(erroDoFiltro?.code).toBe("55000");
        expect(erroDoFiltro?.message).toBe(MENSAGEM_SEM_EXTENSAO);
        // Nada foi criado: nem o esquema, que nem existe nesse banco cru.
        const nada = await c1.query("select to_regclass('acervo.assistente_vetor') as t");
        expect(nada.rows[0]?.t).toBeNull();
      } finally {
        await c1.end();
      }

      const foraDoPublic = await criarBancoDeExecucao();
      bancosExtras.push(foraDoPublic);
      const c2 = new pg.Client({ connectionString: foraDoPublic.url });
      await c2.connect();
      try {
        await c2.query("create schema outro; create extension vector schema outro;");
        const erro = await c2.query(textoDaMigracao).then(
          () => undefined,
          (e: unknown) => e as { code?: string; message?: string },
        );
        expect(erro?.code).toBe("55000");
        expect(erro?.message).toBe(MENSAGEM_EXTENSAO_FORA);
        const erroDoFiltro = await c2.query(textoDoFiltro).then(
          () => undefined,
          (e: unknown) => e as { code?: string; message?: string },
        );
        expect(erroDoFiltro?.code).toBe("55000");
        expect(erroDoFiltro?.message).toBe(MENSAGEM_EXTENSAO_FORA);
      } finally {
        await c2.end();
      }
    });

    it("a autoverificação passa no estado limpo e reprova cada privilégio fora da matriz (e volta a passar ao restaurar)", async () => {
      const bloco = blocoDeAutoverificacao(textoDaMigracao);
      const F = FUNCAO;
      const casos: { nome: string; quebra: string; restaura: string; papel?: boolean }[] = [
        {
          nome: "Assistente com select na tabela",
          quebra: `grant select on ${TABELA} to jnf_assistente`,
          restaura: `revoke select on ${TABELA} from jnf_assistente`,
        },
        {
          nome: "aplicativo com select numa coluna",
          quebra: `grant select (v) on ${TABELA} to jnf_app`,
          restaura: `revoke select (v) on ${TABELA} from jnf_app`,
        },
        {
          nome: "Assistente com insert numa coluna",
          quebra: `grant insert (modelo) on ${TABELA} to jnf_assistente`,
          restaura: `revoke insert (modelo) on ${TABELA} from jnf_assistente`,
        },
        {
          nome: "PUBLIC com select na tabela",
          quebra: `grant select on ${TABELA} to public`,
          restaura: `revoke select on ${TABELA} from public`,
        },
        {
          nome: "carga com delete",
          quebra: `grant delete on ${TABELA} to jnf_carga`,
          restaura: `revoke delete on ${TABELA} from jnf_carga`,
        },
        {
          nome: "carga com truncate",
          quebra: `grant truncate on ${TABELA} to jnf_carga`,
          restaura: `revoke truncate on ${TABELA} from jnf_carga`,
        },
        {
          nome: "carga SEM insert",
          quebra: `revoke insert on ${TABELA} from jnf_carga`,
          restaura: `grant insert on ${TABELA} to jnf_carga`,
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
      await admin.query(bloco);
      for (const caso of casos) {
        if (caso.papel) {
          // Pertinência de papel é global ao cluster: só dentro de transação que volta, sob a trava de papéis.
          const erro = await comPapelSabotado(banco?.url ?? "", caso.quebra, bloco);
          expect(erro?.code, caso.nome).toBe("42501");
          expect(erro?.message, caso.nome).toMatch(/^privilegio fora da matriz/);
          await admin.query(bloco);
          continue;
        }
        await admin.query(caso.quebra);
        try {
          const erro = await admin.query(bloco).then(
            () => undefined,
            (e: unknown) => e as { code?: string; message?: string },
          );
          expect(erro?.code, caso.nome).toBe("42501");
          expect(erro?.message, caso.nome).toMatch(/^privilegio fora da matriz/);
        } finally {
          await admin.query(caso.restaura);
        }
        await admin.query(bloco);
      }
    });

    it("a autoverificação da 0054 passa no estado limpo, reprova a função fora da matriz e reprova a definição ANTIGA da 0047 (sem o filtro de sha)", async () => {
      const bloco = blocoDeAutoverificacao(textoDoFiltro);
      const F = FUNCAO;
      await admin.query(bloco);
      const casos: {
        nome: string;
        quebra: string;
        restaura: string;
        codigo: string;
        papel?: boolean;
      }[] = [
        {
          nome: "aplicativo executa a função",
          quebra: `grant execute on function ${F} to jnf_app`,
          restaura: `revoke execute on function ${F} from jnf_app`,
          codigo: "42501",
        },
        {
          nome: "PUBLIC executa a função",
          quebra: `grant execute on function ${F} to public`,
          restaura: `revoke execute on function ${F} from public`,
          codigo: "42501",
        },
        {
          nome: "Assistente SEM execute",
          quebra: `revoke execute on function ${F} from jnf_assistente`,
          restaura: `grant execute on function ${F} to jnf_assistente`,
          codigo: "42501",
        },
        {
          nome: "função security invoker",
          quebra: `alter function ${F} security invoker`,
          restaura: `alter function ${F} security definer`,
          codigo: "42501",
        },
        {
          nome: "search_path aberto",
          quebra: `alter function ${F} set search_path = public, pg_catalog`,
          restaura: `alter function ${F} set search_path = pg_catalog`,
          codigo: "42501",
        },
        {
          nome: "carga membro de papel de leitura geral",
          quebra: "grant pg_read_all_data to jnf_carga",
          restaura: "revoke pg_read_all_data from jnf_carga",
          codigo: "42501",
          papel: true,
        },
      ];
      for (const caso of casos) {
        if (caso.papel) {
          const erro = await comPapelSabotado(banco?.url ?? "", caso.quebra, bloco);
          expect(erro?.code, caso.nome).toBe(caso.codigo);
          await admin.query(bloco);
          continue;
        }
        await admin.query(caso.quebra);
        try {
          const erro = await admin.query(bloco).then(
            () => undefined,
            (e: unknown) => e as { code?: string; message?: string },
          );
          expect(erro?.code, caso.nome).toBe(caso.codigo);
        } finally {
          await admin.query(caso.restaura);
        }
        await admin.query(bloco);
      }
      // A 0047 recria a função na definição antiga (sem o filtro): a autoverificação da 0054 acusa, com código e texto próprios.
      await admin.query(textoDaMigracao);
      try {
        const erro = await admin.query(bloco).then(
          () => undefined,
          (e: unknown) => e as { code?: string; message?: string },
        );
        expect(erro?.code).toBe("55000");
        expect(erro?.message).toMatch(/sem o filtro de vetor obsoleto/);
      } finally {
        await admin.query(textoDoFiltro);
      }
      await admin.query(bloco);
    });
  },
);
