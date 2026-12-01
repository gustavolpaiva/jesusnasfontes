import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, inject, it } from "vitest";
import { codigoDeSaida, executarCargaMapa } from "../../../scripts/mapa/carregar";
import { PASSOS_DE_IA } from "../../../scripts/mapa/carregar-ia";
import { criarPassosDeReferencia } from "../../../scripts/mapa/carregar-referencia";
import { PASSO_CONJUNTOS, type PassoDeCarga } from "../../../scripts/mapa/passos";
import { urlDoPapel } from "../../../src/db/url";
import { CHAVES_DE_ORIGEM, rotuloDaChave } from "../../../src/modules/mapa/chaves-de-origem";
import {
  type BancoDeExecucao,
  criarBancoPreparado,
  removerBancoDeExecucao,
} from "../../support/banco-local";
import {
  type CargaDeFixture,
  type EntradaDeFixture,
  montarCarga,
  mudarArquivo,
  type RegistroDeFixture,
} from "../../support/mapa-carga";
import { criarSessaoDeTeste } from "../../support/sessao-admin-banco";

// A carga dos dados de IA do Mapa (plano 03-29) contra um banco descartável: o que cada passo grava, a idempotência, a porta de
// publicação do Tema (`exibir` só com `concordam` E a medição aprovada, D-05 e D-15), nenhuma marca de revisão humana (D-04), a regra
// que protege o que o Admin removeu, corrigiu ou confirmou (D-06) e a classe "build antigo reescreve dado novo". O Admin age pela
// função do plano 03-06 (com sessão e hash, como o aplicativo); a carga, pelo carregador. Só banco descartável local; não roda no Neon.

const RAIZ = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const FIXTURE = path.join(RAIZ, "tests", "fixtures", "mapa", "derivados-minimos");
const emNeon = () => inject("alvoBanco") === "neon";

const TEXTO = [40001001, 40001002, 40017021, 41005018, 41005019, 43001001, 43005004];
const MESCLADO = 41005019;
const HOSPEDEIRO = 41005018;

const ORIGENS_DERIVADOS = {
  "macula/lemas.tsv": "macula-sblgnt",
  "macula/versiculo-lema.tsv": "macula-sblgnt",
  "macula/versiculos-com-grego.txt": "macula-sblgnt",
  "theographic/pessoas.json": "theographic",
  "theographic/lugares.json": "theographic",
  "theographic/eventos.json": "theographic",
  "theographic/versiculo-pessoa.tsv": "theographic",
  "theographic/versiculo-lugar.tsv": "theographic",
  "theographic/paralelas-eventos.json": "theographic",
  "openbible-referencias.tsv": "openbible-referencias",
  "web-falas.tsv": "web-fala-de-jesus",
} as const;

const ORIGEM_IA = "textos-ia-mapa";
const ARQUIVOS_IA = [
  "transliteracao-referencia.tsv",
  "robertson-secoes.yaml",
  "temas-vocabulario.yaml",
  "temas.json",
  "precisao-temas.json",
  "nomes-pt.yaml",
  "dicionario-pt-lema.yaml",
] as const;
type ArquivoIa = (typeof ARQUIVOS_IA)[number];

const IDS_DOS_CONJUNTOS = [...new Set([...Object.values(ORIGENS_DERIVADOS), ORIGEM_IA])];

let banco: BancoDeExecucao | undefined;
let env: Record<string, string> = {};
let dono: pg.Client;
let app: pg.Client;
let sessao: string;
const cargas: CargaDeFixture[] = [];

const lerFixture = (relativo: string): string => readFileSync(path.join(FIXTURE, relativo), "utf8");
const sha = (texto: string): string => createHash("sha256").update(texto).digest("hex");

function entradasDerivados(): EntradaDeFixture[] {
  return Object.entries(ORIGENS_DERIVADOS).map(([caminho, origemId]) => ({
    caminho,
    conteudo: lerFixture(`derivados/${caminho}`),
    origemId,
  }));
}

/** A medição de precisão do fixture, refeita sobre o `temas.json` dado (a medição só vale para o arquivo que mediu). */
function precisao(
  temas: string,
  extra: Record<string, unknown> = {},
  secoes: string = lerFixture("ia/robertson-secoes.yaml"),
): string {
  const base = JSON.parse(lerFixture("ia/precisao-temas.json")) as Record<string, unknown>;
  return `${JSON.stringify({ ...base, temas_sha256: sha(temas), secoes_sha256: sha(secoes), ...extra }, null, 2)}\n`;
}

/** Os arquivos de IA do fixture; `trocar` substitui o conteúdo de um (a medição acompanha o `temas.json` salvo se vier trocada). */
function entradasIa(
  trocar: Partial<Record<ArquivoIa, string>> = {},
  omitir: readonly ArquivoIa[] = [],
): EntradaDeFixture[] {
  const temas = trocar["temas.json"] ?? lerFixture("ia/temas.json");
  return ARQUIVOS_IA.filter((a) => !omitir.includes(a)).map((caminho) => ({
    caminho,
    conteudo:
      trocar[caminho] ??
      (caminho === "precisao-temas.json"
        ? precisao(
            temas,
            {},
            trocar["robertson-secoes.yaml"] ?? lerFixture("ia/robertson-secoes.yaml"),
          )
        : lerFixture(`ia/${caminho}`)),
    origemId: ORIGEM_IA,
  }));
}

const registros = (revisao?: number, commit?: string): RegistroDeFixture[] =>
  IDS_DOS_CONJUNTOS.map((id) => ({ id, revisao, commit }));

const nova = (
  opcoes: { ia?: EntradaDeFixture[]; registros?: RegistroDeFixture[] } = {},
): CargaDeFixture => {
  const c = montarCarga({
    derivados: entradasDerivados(),
    ia: opcoes.ia ?? entradasIa(),
    registros: opcoes.registros ?? registros(),
  });
  cargas.push(c);
  return c;
};

/** Troca um arquivo de IA no fixture JÁ carregado (a geração do lock sobe). */
function mudarIa(c: CargaDeFixture, caminho: ArquivoIa, conteudo: string): void {
  mudarArquivo(c, "ia", caminho, conteudo, ORIGEM_IA);
}

/** Troca o `temas.json` e a medição juntos (a medição aprovada acompanha o arquivo novo). */
function mudarTemas(c: CargaDeFixture, temas: string, medicao?: Record<string, unknown>): void {
  mudarIa(c, "temas.json", temas);
  mudarIa(c, "precisao-temas.json", precisao(temas, medicao));
}

async function cliente(): Promise<pg.Client> {
  const c = new pg.Client({ connectionString: urlDoPapel("carga", { agrupada: false }, env) });
  await c.connect();
  return c;
}

const PASSOS: readonly PassoDeCarga[] = [
  PASSO_CONJUNTOS,
  ...criarPassosDeReferencia({ pastaOrigens: path.join(FIXTURE, "origens") }),
  ...PASSOS_DE_IA,
];

const carregar = (c: CargaDeFixture, passos: readonly PassoDeCarga[] = PASSOS) =>
  executarCargaMapa(
    {
      pastaDerivados: c.pastaDerivados,
      pastaIa: c.pastaIa,
      lockDerivados: c.lockDerivados,
      lockIa: c.lockIa,
      datasetsYaml: c.datasetsYaml,
      cliente,
    },
    { escrever: () => {}, passos },
  );

const doPasso = (r: Awaited<ReturnType<typeof carregar>>, nome: string) =>
  r.passos.find((p) => p.nome === nome);

const TABELAS_DE_IA = [
  "mapa_ligacao",
  "mapa_dicionario",
  "mapa_tema",
  "mapa_pericope_trecho",
  "mapa_pericope",
];
const TABELAS_DE_REFERENCIA = [
  "mapa_evento_versiculo",
  "mapa_evento",
  "mapa_versiculo_lema",
  "mapa_lema",
  "mapa_fala",
  "mapa_grego_ausente",
  "mapa_lugar",
  "mapa_pessoa",
];

async function fotografia(): Promise<Record<string, string[]>> {
  const saida: Record<string, string[]> = {};
  for (const t of [...TABELAS_DE_IA, ...TABELAS_DE_REFERENCIA]) {
    const r = await dono.query<{ l: string }>(`select x::text as l from acervo.${t} x order by 1`);
    saida[t] = r.rows.map((l) => l.l);
  }
  return saida;
}

const contar = async (sql: string, parametros: unknown[] = []): Promise<number> =>
  Number((await dono.query(sql, parametros)).rows[0].n);

const temasVisiveis = (): Promise<number> =>
  contar("select count(*) as n from acervo.mapa_ligacao where tipo = 'tema' and exibir");
const temasEscondidos = (): Promise<number> =>
  contar("select count(*) as n from acervo.mapa_ligacao where tipo = 'tema' and not exibir");

async function acharTema(
  secaoInicio: number,
  tema: string,
): Promise<{ id: string; hash: string; exibir: boolean; estado: string }> {
  const r = await dono.query<{
    id: string;
    conteudo_hash: string;
    exibir: boolean;
    estado_revisao: string;
  }>(
    "select id, conteudo_hash, exibir, estado_revisao from acervo.mapa_ligacao where tipo = 'tema' and a_inicio = $1 and b_id = $2",
    [secaoInicio, tema],
  );
  const l = r.rows[0];
  if (!l) throw new Error(`Ligação de Tema não encontrada: ${secaoInicio} ${tema}`);
  return { id: l.id, hash: l.conteudo_hash, exibir: l.exibir, estado: l.estado_revisao };
}

async function revisar(
  id: string,
  acao: string,
  hash: string,
  alvo: unknown = null,
): Promise<void> {
  await app.query("select acervo.mapa_revisar_ligacao($1::uuid, $2::uuid, $3, $4, $5::jsonb)", [
    sessao,
    id,
    acao,
    hash,
    alvo === null ? null : JSON.stringify(alvo),
  ]);
}

async function lerLigacao(id: string) {
  const r = await dono.query<{
    estado_revisao: string;
    exibir: boolean;
    b_id: string | null;
    valor_anterior: unknown;
    revisado_em: Date | null;
  }>(
    "select estado_revisao, exibir, b_id, valor_anterior, revisado_em from acervo.mapa_ligacao where id = $1",
    [id],
  );
  return r.rows[0];
}

beforeAll(async () => {
  if (emNeon()) return;
  const preparado = await criarBancoPreparado();
  banco = preparado.banco;
  env = preparado.env;
  dono = new pg.Client({ connectionString: banco.url });
  await dono.connect();
  app = new pg.Client({ connectionString: urlDoPapel("app", { agrupada: false }, env) });
  await app.connect();
  sessao = (await criarSessaoDeTeste(dono, "admin-com-segundo-fator")).sessaoId;
  for (const livro of [40, 41, 42, 43])
    await dono.query(
      "insert into acervo.livro (numero, nome, abreviacao, capitulos) values ($1, $2, $3, 50) on conflict do nothing",
      [livro, `Livro ${livro}`, `L${livro}`],
    );
  for (const id of TEXTO)
    await dono.query(
      "insert into acervo.versiculo (id, livro, capitulo, numero) values ($1, $2, $3, $4) on conflict do nothing",
      [id, Math.floor(id / 1_000_000), Math.floor((id % 1_000_000) / 1000), id % 1000],
    );
}, 180_000);

afterAll(async () => {
  if (emNeon()) return;
  await app?.end().catch(() => {});
  await dono?.end().catch(() => {});
  if (banco) await removerBancoDeExecucao(banco.nome);
});

beforeEach(async () => {
  if (emNeon()) return;
  await dono.query(
    `truncate ${[...TABELAS_DE_IA, ...TABELAS_DE_REFERENCIA].map((t) => `acervo.${t}`).join(", ")} cascade`,
  );
  await dono.query("delete from acervo.mapa_carga_registro");
  await dono.query("delete from acervo.correspondencia_versificacao");
  await dono.query("delete from acervo.conjunto_dados");
  await dono.query(
    `insert into acervo.conjunto_dados (id, nome, versao, commit, licenca, url_licenca, sha256_lock)
     values ('biblia-livre', 'Bíblia Livre', 'v', 'c', 'CC BY 3.0 BR', 'https://exemplo.org', $1)`,
    ["0".repeat(64)],
  );
  for (const id of TEXTO)
    await dono.query(
      `insert into acervo.correspondencia_versificacao (conjunto_id, ref_externa, versiculo_id, observacao)
       values ('biblia-livre', $1, $2, $3)`,
      [`V${id}`, id, id === MESCLADO ? `texto dentro de V${HOSPEDEIRO}` : null],
    );
});

afterEach(() => {
  for (const c of cargas.splice(0)) c.limpar();
});

const NOMES_DE_IA = PASSOS_DE_IA.map((p) => p.nome);

describe.skipIf(emNeon())("a carga dos dados de IA do Mapa (plano 03-29)", () => {
  it("a primeira carga grava seções, Temas, nomes, dicionário e Ligações; a segunda tem 0 inseridos e 0 atualizados e nada muda", async () => {
    const c = nova();
    const primeira = await carregar(c);
    expect(codigoDeSaida(primeira)).toBe(0);
    expect(primeira.passos.filter((p) => NOMES_DE_IA.includes(p.nome))).toEqual([
      { nome: "pericopes", inseridos: 3 + 5, atualizados: 0 },
      { nome: "temas", inseridos: 4, atualizados: 0 },
      { nome: "nomes", inseridos: 0, atualizados: 3 },
      { nome: "dicionario", inseridos: 2, atualizados: 1 },
      { nome: "ligacoes-temas", inseridos: 8, atualizados: 0 },
      { nome: "ligacoes-paralelas-robertson", inseridos: 4, atualizados: 0 },
    ]);
    expect(await contar("select count(*) as n from acervo.mapa_pericope")).toBe(3);
    expect(await contar("select count(*) as n from acervo.mapa_pericope_trecho")).toBe(5);
    expect(await contar("select count(*) as n from acervo.mapa_tema")).toBe(4);
    expect(await contar("select count(*) as n from acervo.mapa_dicionario")).toBe(2);
    const nomes = await dono.query<{ nome_pt: string; tem_forma_consagrada: boolean }>(
      "select nome_pt, tem_forma_consagrada from acervo.mapa_pessoa where id = 'david_994'",
    );
    expect(nomes.rows).toEqual([{ nome_pt: "Davi", tem_forma_consagrada: true }]);
    expect(
      await contar(
        "select count(*) as n from acervo.mapa_evento where id = '249' and titulo_pt is not null",
      ),
    ).toBe(1);
    const glosa = await dono.query<{ glosa_pt: string | null }>(
      "select glosa_pt from acervo.mapa_lema where transliteracao = 'agape'",
    );
    expect(glosa.rows).toEqual([{ glosa_pt: "amor" }]);

    const antes = await fotografia();
    const segunda = await carregar(c);
    expect(segunda.alvos.ia.acao).toBe("igual");
    expect(segunda.passos.map((p) => [p.nome, p.inseridos, p.atualizados])).toEqual(
      segunda.passos.map((p) => [p.nome, 0, 0]),
    );
    expect(codigoDeSaida(segunda)).toBe(0);
    expect(await fotografia()).toEqual(antes);
  });

  it("nada é marcado revisado: toda Ligação inferida nasce `nao_revisada`, sem data de revisão, e as chaves de método são da lista fechada (D-04, T-03-43)", async () => {
    await carregar(nova());
    expect(await contar("select count(*) as n from acervo.mapa_ligacao")).toBe(8 + 4);
    expect(
      await contar(
        "select count(*) as n from acervo.mapa_ligacao where estado_revisao <> 'nao_revisada' or revisado_em is not null or valor_anterior is not null",
      ),
    ).toBe(0);
    expect(
      await contar("select count(*) as n from acervo.mapa_ligacao where origem <> 'inferida'"),
    ).toBe(0);
    const metodos = await dono.query<{ conjunto_ou_metodo: string; tipo: string }>(
      "select distinct conjunto_ou_metodo, tipo from acervo.mapa_ligacao order by 1",
    );
    expect(metodos.rows).toEqual([
      { conjunto_ou_metodo: "robertson-1922", tipo: "paralela" },
      { conjunto_ou_metodo: "tema-dois-modelos", tipo: "tema" },
    ]);
    for (const m of metodos.rows) {
      expect(Object.keys(CHAVES_DE_ORIGEM)).toContain(m.conjunto_ou_metodo);
      expect(() => rotuloDaChave(m.conjunto_ou_metodo)).not.toThrow();
    }
    const versoes = await dono.query<{ versao_do_dado: string }>(
      "select distinct versao_do_dado from acervo.mapa_ligacao",
    );
    expect(versoes.rows).toEqual([{ versao_do_dado: `commit-${ORIGEM_IA}` }]);
  });

  it("as Paralelas de Robertson ligam trechos de evangelhos distintos, nos dois sentidos, sempre à mostra", async () => {
    await carregar(nova());
    const r = await dono.query<{
      a_inicio: number;
      b_inicio: number;
      b_tipo: string;
      exibir: boolean;
    }>(
      "select a_inicio, b_inicio, b_tipo, exibir from acervo.mapa_ligacao where tipo = 'paralela' order by a_inicio, b_inicio",
    );
    expect(r.rows).toEqual([
      { a_inicio: 40001001, b_inicio: 43001001, b_tipo: "passagem", exibir: true },
      { a_inicio: 40017021, b_inicio: 41005018, b_tipo: "passagem", exibir: true },
      { a_inicio: 41005018, b_inicio: 40017021, b_tipo: "passagem", exibir: true },
      { a_inicio: 43001001, b_inicio: 40001001, b_tipo: "passagem", exibir: true },
    ]);
    // A seção de um evangelho só (rob-003) não gera Paralela.
    expect(
      await contar(
        "select count(*) as n from acervo.mapa_ligacao where tipo = 'paralela' and a_inicio = 43005004",
      ),
    ).toBe(0);
  });
});

describe.skipIf(emNeon())("a porta de publicação do Tema (D-05, D-15, T-03-42)", () => {
  it("aprovado: só os `concordam` ficam à mostra; os `discordam` nascem escondidos e o aplicativo não os lê", async () => {
    await carregar(nova());
    expect(await temasVisiveis()).toBe(5);
    expect(await temasEscondidos()).toBe(3);
    // O que está à mostra é exatamente o item `concordam`: fe e reino-de-deus e oração; nenhum `discordam`.
    const visiveis = await dono.query<{ b_id: string }>(
      "select distinct b_id from acervo.mapa_ligacao where tipo = 'tema' and exibir order by 1",
    );
    expect(visiveis.rows.map((l) => l.b_id)).toEqual(["fe", "oracao", "reino-de-deus"]);
    const escondidos = await dono.query<{ b_id: string; a_inicio: number }>(
      "select b_id, a_inicio from acervo.mapa_ligacao where tipo = 'tema' and not exibir order by a_inicio, b_id",
    );
    expect(escondidos.rows).toEqual([
      { b_id: "perdao", a_inicio: 40001001 },
      { b_id: "perdao", a_inicio: 43001001 },
      { b_id: "fe", a_inicio: 43005004 },
    ]);
    // O aplicativo (o Estudante) lê só o que está à mostra.
    const doApp = await app.query<{ b_id: string }>(
      "select b_id from acervo.mapa_ligacao where tipo = 'tema' order by b_id, a_inicio",
    );
    expect(doApp.rows).toHaveLength(5);
    expect(doApp.rows.map((l) => l.b_id)).not.toContain("perdao");
  });

  it("controle positivo da regra: `aprovado: false` esconde TUDO, até o `concordam` (o teste reprova se `exibir` fosse true)", async () => {
    const temas = lerFixture("ia/temas.json");
    const c = nova({
      ia: entradasIa({
        "temas.json": temas,
        "precisao-temas.json": precisao(temas, { aprovado: false, precisao: 0.8 }),
      }),
    });
    const r = await carregar(c);
    expect(await temasVisiveis()).toBe(0);
    expect(await temasEscondidos()).toBe(8);
    expect(r.avisos.join("\n")).toContain(
      "nenhum Tema vai ao Estudante (a medição de precisão não aprovou)",
    );
    // Só os Temas ficam escondidos: a Paralela de Robertson não depende da precisão.
    expect(
      await contar(
        "select count(*) as n from acervo.mapa_ligacao where tipo = 'paralela' and exibir",
      ),
    ).toBe(4);
    const doApp = await app.query("select 1 from acervo.mapa_ligacao where tipo = 'tema'");
    expect(doApp.rowCount).toBe(0);
  });

  it("`precisao-temas.json` fora do lock: tudo escondido e a carga avisa (não reprova)", async () => {
    const c = nova({ ia: entradasIa({}, ["precisao-temas.json"]) });
    const r = await carregar(c);
    expect(codigoDeSaida(r)).toBe(0);
    expect(await temasVisiveis()).toBe(0);
    expect(await temasEscondidos()).toBe(8);
    expect(r.avisos.join("\n")).toContain("a medição de precisão não existe");
  });

  it.each([
    [
      "sem o campo `aprovado`",
      (m: Record<string, unknown>) => ({ ...m, aprovado: undefined }),
      "fora do formato",
    ],
    [
      "`aprovado` como texto",
      (m: Record<string, unknown>) => ({ ...m, aprovado: "true" }),
      "fora do formato",
    ],
    [
      "limiar abaixo de 85%",
      (m: Record<string, unknown>) => ({ ...m, limiar: 0.5 }),
      "abaixo do fixado",
    ],
    [
      "precisão abaixo do limiar",
      (m: Record<string, unknown>) => ({ ...m, precisao: 0.84 }),
      "abaixo do limiar",
    ],
    [
      "medição de OUTRO temas.json",
      (m: Record<string, unknown>) => ({ ...m, temas_sha256: "c".repeat(64) }),
      "outro temas.json",
    ],
    [
      "medição de OUTRAS seções de Robertson (intervalos alterados com temas.json igual)",
      (m: Record<string, unknown>) => ({ ...m, secoes_sha256: "c".repeat(64) }),
      "outras seções de Robertson",
    ],
    [
      "contrato mínimo: só `aprovado`, precisão, limiar e sha do temas.json",
      (m: Record<string, unknown>) => ({
        aprovado: true,
        precisao: 1,
        limiar: 0.85,
        temas_sha256: m.temas_sha256,
      }),
      "fora do formato",
    ],
  ])("medição %s: nenhum Tema à mostra", async (_nome, adulterar, motivo) => {
    const temas = lerFixture("ia/temas.json");
    const medicao = adulterar(JSON.parse(precisao(temas)));
    const c = nova({
      ia: entradasIa({ "temas.json": temas, "precisao-temas.json": JSON.stringify(medicao) }),
    });
    const r = await carregar(c);
    expect(await temasVisiveis()).toBe(0);
    expect(r.avisos.join("\n")).toContain(motivo);
  });

  it("o Tema que estava à mostra e perde a aprovação (nova geração, medição reprovada) volta a ficar escondido", async () => {
    const c = nova();
    await carregar(c);
    expect(await temasVisiveis()).toBe(5);
    const temas = lerFixture("ia/temas.json");
    mudarIa(c, "precisao-temas.json", precisao(temas, { aprovado: false }));
    const r = await carregar(c);
    expect(r.alvos.ia.acao).toBe("rodar");
    expect(doPasso(r, "ligacoes-temas")).toEqual({
      nome: "ligacoes-temas",
      inseridos: 0,
      atualizados: 5,
    });
    expect(await temasVisiveis()).toBe(0);
  });

  it("o Tema que o dado novo passa de `concordam` a `discordam` sai de à mostra; o inverso (discordam a concordam) entra", async () => {
    const c = nova();
    await carregar(c);
    const temas = JSON.parse(lerFixture("ia/temas.json"));
    // rob-003 oracao: concordam -> discordam; rob-003 fe: discordam -> concordam.
    for (const i of temas.itens) {
      if (i.secao === "rob-003" && i.tema === "oracao") {
        i.estado = "discordam";
        i.proposto_por = ["glm-5.3"];
        delete i.posicoes;
      } else if (i.secao === "rob-003" && i.tema === "fe") {
        i.estado = "concordam";
        i.posicoes = { "glm-5.3": 1, "kimi-k3": 1 };
        delete i.proposto_por;
      }
    }
    mudarTemas(c, `${JSON.stringify(temas, null, 2)}\n`);
    await carregar(c);
    const oracao = await acharTema(43005004, "oracao");
    const fe = await acharTema(43005004, "fe");
    expect([oracao.exibir, fe.exibir]).toEqual([false, true]);
  });
});

describe.skipIf(emNeon())(
  "a carga nunca ressuscita nem sobrescreve o que o Admin decidiu (D-06, T-03-29)",
  () => {
    it("Ligação removida pelo Admin entre duas cargas fica removida, nada novo nasce no lugar e a carga termina com código 3", async () => {
      const c = nova();
      await carregar(c);
      const antes = await contar("select count(*) as n from acervo.mapa_ligacao");
      const alvo = await acharTema(40001001, "fe");
      await revisar(alvo.id, "remover", alvo.hash);
      expect((await lerLigacao(alvo.id))?.estado_revisao).toBe("removida");

      // A carga seguinte, com o MESMO dado e com um dado novo (geração nova): a removida continua removida.
      const igual = await carregar(c);
      expect(codigoDeSaida(igual)).toBe(3);
      expect(igual.conflitos).toContain(`ligacao ${alvo.id}`);
      mudarIa(c, "robertson-secoes.yaml", `${lerFixture("ia/robertson-secoes.yaml")}# mudou\n`);
      const nova2 = await carregar(c);
      expect(codigoDeSaida(nova2)).toBe(3);
      const depois = await lerLigacao(alvo.id);
      expect(depois).toMatchObject({ estado_revisao: "removida", exibir: false });
      expect(depois?.revisado_em).not.toBeNull();
      expect(await contar("select count(*) as n from acervo.mapa_ligacao")).toBe(antes);
      // O Estudante nunca a vê.
      const doApp = await app.query("select 1 from acervo.mapa_ligacao where id = $1", [alvo.id]);
      expect(doApp.rowCount).toBe(0);
    });

    it("Ligação corrigida pelo Admin fica como ele a deixou: o alvo, `exibir` e o valor anterior; a original não é recriada ao lado", async () => {
      const c = nova();
      await carregar(c);
      const antes = await contar("select count(*) as n from acervo.mapa_ligacao");
      // Um `discordam` (escondido) corrigido para o Tema que o Admin escolheu: passa a ser visto por decisão dele.
      const alvo = await acharTema(43005004, "fe");
      expect(alvo.exibir).toBe(false);
      await revisar(alvo.id, "corrigir", alvo.hash, { b_id: "oracao" });
      const corrigida = await lerLigacao(alvo.id);
      expect(corrigida).toMatchObject({
        estado_revisao: "corrigida",
        exibir: true,
        b_id: "oracao",
      });

      const r = await carregar(c);
      expect(codigoDeSaida(r)).toBe(3);
      expect(r.conflitos).toContain(`ligacao ${alvo.id}`);
      expect(await lerLigacao(alvo.id)).toEqual(corrigida);
      expect(await contar("select count(*) as n from acervo.mapa_ligacao")).toBe(antes);
      // A original (rob-003 / fe) não voltou como linha nova.
      expect(
        await contar(
          "select count(*) as n from acervo.mapa_ligacao where tipo = 'tema' and a_inicio = 43005004 and b_id = 'fe'",
        ),
      ).toBe(0);
    });

    it("Ligação confirmada pelo Admin mantém `exibir` mesmo quando a medição passa a reprovar; a não revisada ao lado volta a esconder", async () => {
      const c = nova();
      await carregar(c);
      // Um `discordam` (escondido) confirmado: o Admin o liberou.
      const escondido = await acharTema(40001001, "perdao");
      expect(escondido.exibir).toBe(false);
      await revisar(escondido.id, "confirmar", escondido.hash);
      expect((await lerLigacao(escondido.id))?.exibir).toBe(true);

      const temas = lerFixture("ia/temas.json");
      mudarIa(c, "precisao-temas.json", precisao(temas, { aprovado: false }));
      const r = await carregar(c);
      expect(codigoDeSaida(r)).toBe(0);
      expect(await lerLigacao(escondido.id)).toMatchObject({
        estado_revisao: "confirmada",
        exibir: true,
      });
      // O `concordam` que ninguém revisou voltou a ficar escondido; só o confirmado continua à mostra.
      expect(await temasVisiveis()).toBe(1);
    });

    it("o conflito de uma removida não impede o resto: as outras Ligações da mesma carga seguem atualizadas", async () => {
      const c = nova();
      await carregar(c);
      const alvo = await acharTema(40001001, "fe");
      await revisar(alvo.id, "remover", alvo.hash);
      const temas = lerFixture("ia/temas.json");
      mudarIa(c, "precisao-temas.json", precisao(temas, { aprovado: false }));
      const r = await carregar(c);
      expect(codigoDeSaida(r)).toBe(3);
      // 5 à mostra antes; 1 removida (intocada); as 4 restantes voltam a ficar escondidas.
      expect(await temasVisiveis()).toBe(0);
      expect((await lerLigacao(alvo.id))?.estado_revisao).toBe("removida");
    });

    it("Tema que o dado novo deixou de trazer NÃO é apagado: vira conflito (código 3), o resto confirma, e o que ninguém revisou deixa de ficar à mostra", async () => {
      const c = nova();
      await carregar(c);
      const antes = await contar("select count(*) as n from acervo.mapa_ligacao");
      expect((await acharTema(43005004, "oracao")).exibir).toBe(true);
      const temas = JSON.parse(lerFixture("ia/temas.json"));
      temas.itens = temas.itens.filter((i: { tema: string }) => i.tema !== "oracao");
      mudarTemas(c, `${JSON.stringify(temas, null, 2)}\n`);
      const r = await carregar(c);
      expect(codigoDeSaida(r)).toBe(3);
      expect(r.conflitos.join("\n")).toContain(
        "ligacoes-temas: 1 ligação(ões) no banco que o arquivo atual não traz (nada foi apagado)",
      );
      expect(await contar("select count(*) as n from acervo.mapa_ligacao")).toBe(antes);
      // O dado novo não sustenta mais a Ligação: ela segue no banco, mas o Estudante não a lê.
      expect((await acharTema(43005004, "oracao")).exibir).toBe(false);
      const doApp = await app.query("select 1 from acervo.mapa_ligacao where b_id = 'oracao'");
      expect(doApp.rowCount).toBe(0);
    });

    it("rodada 1 do Codex (ALTA): o Tema retirado do arquivo, com a medição do arquivo novo reprovada, NÃO fica à mostra", async () => {
      const c = nova();
      await carregar(c);
      const temas = JSON.parse(lerFixture("ia/temas.json"));
      temas.itens = temas.itens.filter(
        (i: { secao: string; tema: string }) => !(i.secao === "rob-003" && i.tema === "oracao"),
      );
      mudarTemas(c, `${JSON.stringify(temas, null, 2)}\n`, { aprovado: false });
      await carregar(c);
      expect(await temasVisiveis()).toBe(0);
      expect(
        (await app.query("select 1 from acervo.mapa_ligacao where tipo = 'tema'")).rowCount,
      ).toBe(0);
    });

    it("o que o Admin decidiu e o arquivo deixou de trazer fica como ele deixou: confirmada à mostra, removida e corrigida intactas", async () => {
      const c = nova();
      await carregar(c);
      const confirmada = await acharTema(40001001, "perdao");
      await revisar(confirmada.id, "confirmar", confirmada.hash);
      const removida = await acharTema(40017021, "reino-de-deus");
      await revisar(removida.id, "remover", removida.hash);
      const corrigida = await acharTema(43005004, "fe");
      await revisar(corrigida.id, "corrigir", corrigida.hash, { b_id: "oracao" });
      const ids = [confirmada.id, removida.id, corrigida.id];
      const fotos = await Promise.all(ids.map((id) => lerLigacao(id)));

      // Um arquivo SEM nenhum Tema: as três saem do dado, e nenhuma é tocada.
      const temas = JSON.parse(lerFixture("ia/temas.json"));
      temas.itens = [];
      mudarTemas(c, `${JSON.stringify(temas, null, 2)}\n`);
      const r = await carregar(c);
      expect(codigoDeSaida(r)).toBe(3);
      expect(await Promise.all(ids.map((id) => lerLigacao(id)))).toEqual(fotos);
      // À vista ficam só as duas que o Admin liberou (a confirmada e a corrigida); as nao revisadas foram escondidas.
      expect(await temasVisiveis()).toBe(2);
    });
  },
);

describe.skipIf(emNeon())('a classe "build antigo reescreve dado novo"', () => {
  it("um build com a geração de IA menor que a do banco não escreve nem lê nada de IA (`pular`)", async () => {
    const novo = nova();
    await carregar(novo);
    const temas = lerFixture("ia/temas.json");
    mudarIa(novo, "precisao-temas.json", precisao(temas, { aprovado: false }));
    await carregar(novo); // geração 2 no banco: tudo escondido
    expect(await temasVisiveis()).toBe(0);
    const antes = await fotografia();

    // O build ANTIGO: geração 1, medição aprovada. Se escrevesse, voltaria 5 Temas à mostra.
    const antigo = nova();
    const r = await carregar(antigo);
    expect(r.alvos.ia.acao).toBe("pular");
    for (const nome of NOMES_DE_IA) {
      expect(doPasso(r, nome)).toEqual({ nome, inseridos: 0, atualizados: 0 });
      expect(r.avisos).toEqual(
        expect.arrayContaining([expect.stringContaining(`o passo ${nome} não tocou nada`)]),
      );
    }
    expect(await fotografia()).toEqual(antes);
    expect(await temasVisiveis()).toBe(0);
  });

  it("um build com o `datasets.yaml` atrás da revisão do crédito do banco não reescreve a versão do dado das Ligações nem as devolve à mostra", async () => {
    await carregar(nova({ registros: registros(2, "commit-novo") }));
    expect(
      (await dono.query("select distinct versao_do_dado from acervo.mapa_ligacao")).rows,
    ).toEqual([{ versao_do_dado: "commit-novo" }]);
    // Mesmo lock (a geração e o sha256 não mudaram), registro mais velho.
    const velho = nova({ registros: registros(1, "commit-velho") });
    const r = await carregar(velho);
    expect(r.avisos).toEqual(
      expect.arrayContaining([
        expect.stringContaining("o passo ligacoes-temas só escondeu"),
        expect.stringContaining("o passo ligacoes-paralelas-robertson só escondeu"),
      ]),
    );
    expect(
      (await dono.query("select distinct versao_do_dado from acervo.mapa_ligacao")).rows,
    ).toEqual([{ versao_do_dado: "commit-novo" }]);
    expect(await temasVisiveis()).toBe(5);
  });

  it("rodada 2 do Codex (ALTA): a geração nova de IA com a medição reprovada esconde o Tema mesmo com o crédito do build atrás do banco, sem mexer na versão", async () => {
    const c = nova({ registros: registros(2, "commit-novo") });
    await carregar(c);
    expect(await temasVisiveis()).toBe(5);
    const temas = lerFixture("ia/temas.json");
    // O Tema oracao sai do dado e a medição do arquivo novo reprova; o `datasets.yaml` deste build é da revisão 1 (atrás do banco).
    const novoTemas = JSON.parse(temas);
    novoTemas.itens = novoTemas.itens.filter((i: { tema: string }) => i.tema !== "oracao");
    mudarTemas(c, `${JSON.stringify(novoTemas, null, 2)}\n`, { aprovado: false });
    const atrasado = nova({ registros: registros(1, "commit-velho") });
    mudarTemas(atrasado, `${JSON.stringify(novoTemas, null, 2)}\n`, { aprovado: false });
    mudarIa(atrasado, "nomes-pt.yaml", lerFixture("ia/nomes-pt.yaml"));
    const r = await carregar(atrasado);
    expect(r.alvos.ia.acao).toBe("rodar");
    expect(await temasVisiveis()).toBe(0);
    expect(
      (await dono.query("select distinct versao_do_dado from acervo.mapa_ligacao")).rows,
    ).toEqual([{ versao_do_dado: "commit-novo" }]);
    // Nada novo foi inserido: só `exibir` mudou.
    expect(await contar("select count(*) as n from acervo.mapa_ligacao")).toBe(8 + 4);
    expect(
      (await app.query("select 1 from acervo.mapa_ligacao where tipo = 'tema'")).rowCount,
    ).toBe(0);
  });
});

describe.skipIf(emNeon())("os arquivos de IA são conferidos ANTES de escrever", () => {
  const umaCarga = async (
    trocar: Partial<Record<ArquivoIa, string>>,
    mensagem: string | RegExp,
  ) => {
    const c = nova({ ia: entradasIa(trocar) });
    await expect(carregar(c)).rejects.toThrow(mensagem);
    return c;
  };
  const semNada = async () => {
    for (const t of TABELAS_DE_IA)
      expect(await contar(`select count(*) as n from acervo.${t}`)).toBe(0);
  };

  it("nome em português sem nó carregado: erro de rótulo e nada fica gravado", async () => {
    await umaCarga(
      {
        "nomes-pt.yaml": lerFixture("ia/nomes-pt.yaml").replace("david_994", "zzz_999"),
      },
      "nomes: pessoas: entrada sem nó carregado: zzz_999",
    );
    await semNada();
  });

  it("`sem_forma_consagrada` com nome diferente do original reprova", async () => {
    await umaCarga(
      {
        "nomes-pt.yaml": lerFixture("ia/nomes-pt.yaml").replace(
          'nome_pt: "Davi"\n    sem_forma_consagrada: false',
          'nome_pt: "Davi"\n    sem_forma_consagrada: true',
        ),
      },
      "nomes: pessoas: marcado sem forma consagrada mas diferente do original: david_994",
    );
    await semNada();
  });

  it("dicionário com cobertura abaixo do piso reprova e nada fica gravado", async () => {
    await umaCarga(
      {
        "dicionario-pt-lema.yaml": lerFixture("ia/dicionario-pt-lema.yaml").replace(
          "cobertura: 0.95",
          "cobertura: 0.5",
        ),
      },
      /dicionario: 1 reprovação\(ões\): cobertura-abaixo-do-piso/,
    );
    await semNada();
  });

  it("dicionário com lema que não existe no banco reprova", async () => {
    await umaCarga(
      {
        "dicionario-pt-lema.yaml": lerFixture("ia/dicionario-pt-lema.yaml").replace("ἀγάπη", "ζωή"),
      },
      /dicionario: 1 reprovação\(ões\): lema-inexistente/,
    );
    await semNada();
  });

  it("dicionário com glosa conflitante reprova SEM imprimir a glosa (rodada 4 do Codex, MÉDIA)", async () => {
    const base = lerFixture("ia/dicionario-pt-lema.yaml");
    const segunda = `  - id: querer
    lexemas:
      - quer
    lemas:
      - lema: ἀγάπη
        glosa: CONTEUDO-DA-GLOSA
    cobertura: 0.95
    n_versiculos: 20
    ausentes_do_grego: 0
`;
    const c = nova({
      ia: entradasIa({
        "dicionario-pt-lema.yaml": base.replace("descartadas: []", `${segunda}descartadas: []`),
      }),
    });
    const erro = await carregar(c).catch((e: Error) => e);
    expect(String((erro as Error).message)).toContain(
      "dicionario: 1 reprovação(ões): glosa-conflitante (1)",
    );
    expect(String((erro as Error).message)).not.toContain("CONTEUDO-DA-GLOSA");
    expect(String((erro as Error).message)).not.toContain("amor");
    await semNada();
  });

  it("dicionário que diz 'verificado' reprova (nada é marcado revisado por pessoa)", async () => {
    await umaCarga(
      {
        "dicionario-pt-lema.yaml": `${lerFixture("ia/dicionario-pt-lema.yaml")}# verificado por pessoa\n`,
      },
      /marcado-como-verificado/,
    );
    await semNada();
  });

  it("vocabulário com dois Temas de mesmo nome (sem acento e sem caixa) reprova (rodada 3 do Codex, MÉDIA)", async () => {
    await umaCarga(
      {
        "temas-vocabulario.yaml": lerFixture("ia/temas-vocabulario.yaml").replace(
          'nome_pt: "Perdão"',
          'nome_pt: "FÉ"',
        ),
      },
      "temas: nome de Tema repetido no vocabulário (sem acento e sem caixa)",
    );
    await semNada();
  });

  it("vocabulário com id repetido reprova", async () => {
    await umaCarga(
      {
        "temas-vocabulario.yaml": lerFixture("ia/temas-vocabulario.yaml").replace(
          "id: perdao",
          "id: fe",
        ),
      },
      "temas: id de Tema repetido no vocabulário",
    );
    await semNada();
  });

  it("Tema de `temas.json` fora do vocabulário carregado reprova", async () => {
    const temas = JSON.parse(lerFixture("ia/temas.json"));
    temas.itens[0].tema = "inexistente";
    await umaCarga(
      { "temas.json": `${JSON.stringify(temas, null, 2)}\n` },
      "ligacoes-temas: Tema fora de mapa_tema: inexistente",
    );
    await semNada();
  });

  it("`temas.json` montado sobre outro vocabulário reprova", async () => {
    const temas = JSON.parse(lerFixture("ia/temas.json"));
    temas.vocabulario_sha256 = "d".repeat(64);
    await umaCarga(
      { "temas.json": `${JSON.stringify(temas, null, 2)}\n` },
      "ligacoes-temas: temas.json foi montado sobre outro vocabulário que o carregado",
    );
    await semNada();
  });

  it("`secao` de `temas.json` com texto livre reprova SEM imprimir o texto (rodada 5 do Codex, MÉDIA)", async () => {
    const temas = JSON.parse(lerFixture("ia/temas.json"));
    temas.itens[0].secao = "CONTEUDO-DO-TITULO-DA-SECAO";
    const c = nova({ ia: entradasIa({ "temas.json": `${JSON.stringify(temas, null, 2)}\n` }) });
    const erro = await carregar(c).catch((e: Error) => e);
    expect(String((erro as Error).message)).toContain(
      "ligacoes-temas: fora do contrato (itens.0.secao)",
    );
    expect(String((erro as Error).message)).not.toContain("CONTEUDO-DO-TITULO-DA-SECAO");
    await semNada();
  });

  it("seção de `temas.json` fora de `robertson-secoes.yaml` reprova", async () => {
    const temas = JSON.parse(lerFixture("ia/temas.json"));
    temas.itens[0].secao = "rob-999";
    await umaCarga(
      { "temas.json": `${JSON.stringify(temas, null, 2)}\n` },
      "ligacoes-temas: seção fora de robertson-secoes: rob-999",
    );
    await semNada();
  });

  it("seção de Robertson com trecho fora do evangelho reprova", async () => {
    await umaCarga(
      {
        "robertson-secoes.yaml": lerFixture("ia/robertson-secoes.yaml").replace(
          "inicio: 43005004\n          fim: 43005004",
          "inicio: 41005004\n          fim: 43005004",
        ),
      },
      /pericopes: seção rob-003: trecho fora do evangelho jo ou invertido/,
    );
    await semNada();
  });

  it("arquivo de IA no lock com OUTRA origem que a do crédito reprova antes de qualquer consulta de Ligação", async () => {
    const ia = entradasIa().map((e) =>
      e.caminho === "temas.json" ? { ...e, origemId: "macula-sblgnt" } : e,
    );
    const c = nova({ ia });
    await expect(carregar(c)).rejects.toThrow(
      "ligacoes-temas: o arquivo de IA está no lock com outra origem que a de textos-ia-mapa: mapa-ia/temas.json",
    );
  });

  it("o texto do erro nunca traz o conteúdo do arquivo", async () => {
    const c = nova({
      ia: entradasIa({
        "nomes-pt.yaml": lerFixture("ia/nomes-pt.yaml")
          .replace("Betânia", "SEGREDO-DO-ARQUIVO")
          .replace("bethany_186", "zzz_1"),
      }),
    });
    const erro = await carregar(c).catch((e: Error) => e);
    expect(String((erro as Error).message)).not.toContain("SEGREDO-DO-ARQUIVO");
  });
});
