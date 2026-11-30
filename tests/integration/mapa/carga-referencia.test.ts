import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, inject, it } from "vitest";
import { codigoDeSaida, executarCargaMapa } from "../../../scripts/mapa/carregar";
import { criarPassosDeReferencia } from "../../../scripts/mapa/carregar-referencia";
import { PASSO_CONJUNTOS, type PassoDeCarga } from "../../../scripts/mapa/passos";
import { urlDoPapel } from "../../../src/db/url";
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
} from "../../support/mapa-carga";

// A carga dos dados de referência do Mapa (plano 03-17) contra um banco descartável: idempotência, Mc 5:19 (Pitfall 6),
// os ausentes do grego crítico (Pitfall 5), a coordenada do Lugar que o aplicativo não lê (T-03-28), a guarda do `pular` e
// nada fora de `acervo.mapa_*` e `conjunto_dados` tocado. Banco descartável SÓ deste arquivo; não roda no Neon.

const RAIZ = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const FIXTURE = path.join(RAIZ, "tests", "fixtures", "mapa", "derivados-minimos");
const emNeon = () => inject("alvoBanco") === "neon";

/** Os versículos que o texto de fixture tem (a Bíblia Livre de teste): sete dos evangelhos, dois deles sem grego. */
const TEXTO = [40001001, 40001002, 40017021, 41005018, 41005019, 43001001, 43005004];
const MESCLADO = 41005019;
const HOSPEDEIRO = 41005018;

const ORIGENS = {
  "macula/lemas.tsv": "macula-sblgnt",
  "macula/versiculo-lema.tsv": "macula-sblgnt",
  "macula/versiculos-com-grego.txt": "macula-sblgnt",
  "theographic/pessoas.json": "theographic",
  "theographic/lugares.json": "theographic",
  "theographic/eventos.json": "theographic",
  "web-falas.tsv": "web-fala-de-jesus",
} as const;

let banco: BancoDeExecucao | undefined;
let env: Record<string, string> = {};
let dono: pg.Client;
const cargas: CargaDeFixture[] = [];
const pastasDeOrigem: string[] = [];

const lerFixture = (relativo: string): string => readFileSync(path.join(FIXTURE, relativo), "utf8");

function entradasDerivados(): EntradaDeFixture[] {
  return Object.entries(ORIGENS).map(([caminho, origemId]) => ({
    caminho,
    conteudo: lerFixture(`derivados/${caminho}`),
    origemId,
  }));
}
const entradasIa = (
  referencia = lerFixture("ia/transliteracao-referencia.tsv"),
): EntradaDeFixture[] => [
  {
    caminho: "transliteracao-referencia.tsv",
    conteudo: referencia,
    origemId: "harmonia-robertson",
  },
];

const nova = (opcoes: Parameters<typeof montarCarga>[0] = {}): CargaDeFixture => {
  const c = montarCarga({ derivados: entradasDerivados(), ia: entradasIa(), ...opcoes });
  cargas.push(c);
  return c;
};

/** A fixture do registro da origem do grego (a lista fechada dos ausentes) ou uma cópia com outra lista. */
function pastaDeOrigens(ausentes?: readonly number[]): string {
  if (!ausentes) return path.join(FIXTURE, "origens");
  const pasta = mkdtempSync(path.join(tmpdir(), "jnf-origens-"));
  const yaml = lerFixture("origens/macula-sblgnt.yaml")
    .split("\n")
    .filter((l) => !l.startsWith("  ausente_"))
    .join("\n")
    .replace("esperado:", `esperado:\n${ausentes.map((a) => `  ausente_${a}: 0`).join("\n")}`);
  writeFileSync(path.join(pasta, "macula-sblgnt.yaml"), yaml);
  pastasDeOrigem.push(pasta);
  return pasta;
}

async function cliente(): Promise<pg.Client> {
  const c = new pg.Client({ connectionString: urlDoPapel("carga", { agrupada: false }, env) });
  await c.connect();
  return c;
}

const carregar = (
  c: CargaDeFixture,
  passos: readonly PassoDeCarga[] = [
    PASSO_CONJUNTOS,
    ...criarPassosDeReferencia({ pastaOrigens: pastaDeOrigens() }),
  ],
) =>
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

const TABELAS_DO_MAPA = [
  "mapa_evento_versiculo",
  "mapa_evento",
  "mapa_versiculo_lema",
  "mapa_lema",
  "mapa_fala",
  "mapa_grego_ausente",
  "mapa_lugar",
  "mapa_pessoa",
];

/** O conteúdo de cada tabela do Mapa, em texto ordenado: o que a idempotência compara. */
async function fotografia(): Promise<Record<string, string[]>> {
  const saida: Record<string, string[]> = {};
  for (const t of TABELAS_DO_MAPA) {
    const r = await dono.query<{ l: string }>(`select x::text as l from acervo.${t} x order by 1`);
    saida[t] = r.rows.map((l) => l.l);
  }
  return saida;
}

/** md5 de cada tabela FORA de `acervo.mapa_*` e `conjunto_dados` (o que a carga nunca pode tocar). */
async function selosDoRestante(): Promise<Record<string, string>> {
  const tabelas = await dono.query<{ s: string; t: string }>(
    `select schemaname as s, tablename as t from pg_tables
      where schemaname in ('acervo', 'conteudo', 'privado')
        and tablename not like 'mapa\\_%' and tablename <> 'conjunto_dados'
      order by 1, 2`,
  );
  const saida: Record<string, string> = {};
  for (const { s, t } of tabelas.rows) {
    const r = await dono.query<{ h: string }>(
      `select md5(coalesce(string_agg(x::text, '|' order by x::text), '')) as h from ${s}.${t} x`,
    );
    saida[`${s}.${t}`] = r.rows[0]?.h ?? "";
  }
  return saida;
}

beforeAll(async () => {
  if (emNeon()) return;
  const preparado = await criarBancoPreparado();
  banco = preparado.banco;
  env = preparado.env;
  dono = new pg.Client({ connectionString: banco.url });
  await dono.connect();
  // O texto de fixture: os livros dos evangelhos, os versículos, a Bíblia Livre e a correspondência de versificação (Mc 5:19
  // mora dentro de Mc 5:18, como o carregador da Bíblia o registra).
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
  await dono?.end().catch(() => {});
  if (banco) await removerBancoDeExecucao(banco.nome);
});

beforeEach(async () => {
  if (emNeon()) return;
  await dono.query(`truncate ${TABELAS_DO_MAPA.map((t) => `acervo.${t}`).join(", ")} cascade`);
  await dono.query("delete from acervo.mapa_carga_registro");
  await dono.query("delete from acervo.correspondencia_versificacao");
  await dono.query("delete from acervo.conjunto_dados");
  await dono.query(
    `insert into acervo.conjunto_dados (id, nome, versao, commit, licenca, url_licenca, sha256_lock)
     values ('biblia-livre', 'Bíblia Livre', 'v', 'c', 'CC BY 3.0 BR', 'https://exemplo.org', $1)`,
    ["0".repeat(64)],
  );
  for (const id of TEXTO) {
    await dono.query(
      `insert into acervo.correspondencia_versificacao (conjunto_id, ref_externa, versiculo_id, observacao)
       values ('biblia-livre', $1, $2, $3)`,
      [`V${id}`, id, id === MESCLADO ? `texto dentro de V${HOSPEDEIRO}` : null],
    );
  }
});

afterEach(() => {
  for (const c of cargas.splice(0)) c.limpar();
  for (const p of pastasDeOrigem.splice(0)) rmSync(p, { recursive: true, force: true });
});

const estadoDaFala = async (versiculo: number): Promise<string | undefined> =>
  (
    await dono.query<{ estado: string }>(
      "select estado from acervo.mapa_fala where versiculo_id = $1",
      [versiculo],
    )
  ).rows[0]?.estado;

describe.skipIf(emNeon())("a carga de referência do Mapa (plano 03-17)", () => {
  it("a primeira carga insere tudo; a segunda tem 0 inseridos e 0 atualizados e nada muda", async () => {
    const c = nova();
    const primeira = await carregar(c);
    expect(codigoDeSaida(primeira)).toBe(0);
    expect(primeira.passos).toEqual([
      { nome: "conjuntos", inseridos: 4, atualizados: 0 },
      { nome: "pessoas", inseridos: 2, atualizados: 0 },
      { nome: "lugares", inseridos: 2, atualizados: 0 },
      // 2 eventos e 4 ligações evento-versículo
      { nome: "eventos", inseridos: 6, atualizados: 0 },
      { nome: "falas", inseridos: 7, atualizados: 0 },
      { nome: "lemas", inseridos: 3, atualizados: 0 },
      { nome: "pares", inseridos: 7, atualizados: 0 },
      { nome: "ausentes", inseridos: 2, atualizados: 0 },
    ]);
    const antes = await fotografia();
    expect(antes.mapa_pessoa).toHaveLength(2);
    expect(antes.mapa_lema).toHaveLength(3);
    expect(antes.mapa_grego_ausente).toEqual(["(40017021)", "(43005004)"]);

    const segunda = await carregar(c);
    expect(segunda.alvos.derivados.acao).toBe("igual");
    expect(segunda.passos.map((p) => [p.nome, p.inseridos, p.atualizados])).toEqual(
      segunda.passos.map((p) => [p.nome, 0, 0]),
    );
    expect(await fotografia()).toEqual(antes);
  });

  it("um derivado que mudou (geração nova) atualiza só o que mudou, sem tocar `nome_pt` nem `glosa_pt`", async () => {
    const c = nova();
    await carregar(c);
    // O que outros planos e o Admin escrevem nas mesmas linhas.
    await dono.query(
      "update acervo.mapa_pessoa set nome_pt = 'Davi', genero = 'm' where id = 'david_994'",
    );
    await dono.query(
      "update acervo.mapa_lema set glosa_pt = 'amor' where transliteracao = 'agape'",
    );
    mudarArquivo(
      c,
      "derivados",
      "theographic/pessoas.json",
      JSON.stringify([
        { id: "david_994", nome_en: "King David" },
        { id: "jesus_905", nome_en: "Jesus" },
      ]),
      "theographic",
    );
    const r = await carregar(c);
    expect(r.passos.find((p) => p.nome === "pessoas")).toEqual({
      nome: "pessoas",
      inseridos: 0,
      atualizados: 1,
    });
    const linha = (
      await dono.query<{ nome_en: string; nome_pt: string; genero: string }>(
        "select nome_en, nome_pt, genero from acervo.mapa_pessoa where id = 'david_994'",
      )
    ).rows[0];
    expect(linha).toEqual({ nome_en: "King David", nome_pt: "Davi", genero: "m" });
    expect(
      (await dono.query("select glosa_pt from acervo.mapa_lema where glosa_pt = 'amor'")).rowCount,
    ).toBe(1);
  });

  describe("Mc 5:19 dentro de Mc 5:18 (Pitfall 6)", () => {
    const comFalas = (falas: string) => {
      const c = nova();
      mudarArquivo(c, "derivados", "web-falas.tsv", falas, "web-fala-de-jesus");
      return c;
    };
    const tabela = (a: string, b: string) =>
      lerFixture("derivados/web-falas.tsv")
        .replace("41005018\tnao", `41005018\t${a}`)
        .replace("41005019\tparcial", `41005019\t${b}`);

    it("nao em 5:18 e parcial em 5:19: o versículo exibido (5:18) fica parcial; o 5:19 guarda o próprio", async () => {
      await carregar(nova());
      expect(await estadoDaFala(HOSPEDEIRO)).toBe("parcial");
      expect(await estadoDaFala(MESCLADO)).toBe("parcial");
    });

    it.each([
      ["jesus", "jesus", "jesus"],
      ["nao", "nao", "nao"],
      ["jesus", "nao", "parcial"],
      ["nao", "jesus", "parcial"],
    ])("5:18 %s e 5:19 %s dão %s no versículo exibido", async (a, b, esperado) => {
      await carregar(comFalas(tabela(a, b)));
      expect(await estadoDaFala(HOSPEDEIRO)).toBe(esperado);
      expect(await estadoDaFala(MESCLADO)).toBe(b);
    });

    it("controle negativo: sem a observação na correspondência o versículo não é tratado como mesclado", async () => {
      await dono.query(
        "update acervo.correspondencia_versificacao set observacao = null where versiculo_id = $1",
        [MESCLADO],
      );
      await carregar(nova());
      // 5:18 fica com o próprio estado (nao): a regra vem da tabela, nunca de uma chave fixa no código.
      expect(await estadoDaFala(HOSPEDEIRO)).toBe("nao");
    });

    it("mesclado cujo hospedeiro a tabela não conhece reprova, e nada fica gravado", async () => {
      await dono.query(
        "update acervo.correspondencia_versificacao set observacao = 'texto dentro de X.9.9' where versiculo_id = $1",
        [MESCLADO],
      );
      await expect(carregar(nova())).rejects.toThrow(
        `falas: versículo mesclado sem hospedeiro no texto: ${MESCLADO}`,
      );
      expect((await fotografia()).mapa_pessoa).toEqual([]);
      expect((await fotografia()).mapa_fala).toEqual([]);
    });
  });

  describe("os ausentes do grego crítico (Pitfall 5)", () => {
    it("versículo dos evangelhos sem grego FORA da lista fechada reprova a carga inteira, com mensagem de rótulo", async () => {
      await dono.query(
        "insert into acervo.versiculo (id, livro, capitulo, numero) values (40001003, 40, 1, 3)",
      );
      try {
        const c = nova();
        mudarArquivo(
          c,
          "derivados",
          "web-falas.tsv",
          `${lerFixture("derivados/web-falas.tsv")}40001003\tnao\n`,
          "web-fala-de-jesus",
        );
        await expect(carregar(c)).rejects.toThrow(
          "ausentes: versículo sem grego fora da lista fechada: 40001003",
        );
        // A transação desfez tudo: nenhuma tabela do Mapa e nenhuma geração.
        for (const linhas of Object.values(await fotografia())) expect(linhas).toEqual([]);
        expect(
          Number(
            (await dono.query("select count(*) as n from acervo.mapa_carga_registro")).rows[0].n,
          ),
        ).toBe(0);
      } finally {
        await dono.query("delete from acervo.versiculo where id = 40001003");
      }
    });

    it("versículo da lista fechada que na verdade TEM grego reprova", async () => {
      const c = nova();
      await expect(
        carregar(c, [
          ...criarPassosDeReferencia({
            pastaOrigens: pastaDeOrigens([40017021, 43005004, 40001001]),
          }),
        ]),
      ).rejects.toThrow("ausentes: versículo da lista fechada que tem grego: 40001001");
    });

    it("lista fechada incompleta reprova: o ausente que a origem não declarou aparece", async () => {
      await expect(
        carregar(nova(), criarPassosDeReferencia({ pastaOrigens: pastaDeOrigens([40017021]) })),
      ).rejects.toThrow("ausentes: versículo sem grego fora da lista fechada: 43005004");
    });
  });

  it("relação que o derivado atual deixou de trazer NÃO é apagada: vira conflito (código 3) e o resto confirma (rodada 1 do Codex, ALTA)", async () => {
    const c = nova();
    await carregar(c);
    const antes = await fotografia();
    // O derivado novo (geração 2): tira um par, tira um versículo de um evento e passa a trazer grego de Mt 17:21 (que a origem
    // ainda lista como ausente na primeira carga, mas aqui a lista nova já o dispensa); o nome de uma pessoa também muda.
    mudarArquivo(
      c,
      "derivados",
      "macula/versiculo-lema.tsv",
      lerFixture("derivados/macula/versiculo-lema.tsv").replace("41005019\tἀγάπη\n", ""),
      "macula-sblgnt",
    );
    mudarArquivo(
      c,
      "derivados",
      "theographic/eventos.json",
      lerFixture("derivados/theographic/eventos.json").replace(
        "[40001001, 40001002]",
        "[40001001]",
      ),
      "theographic",
    );
    mudarArquivo(
      c,
      "derivados",
      "macula/versiculos-com-grego.txt",
      `${lerFixture("derivados/macula/versiculos-com-grego.txt")}40017021\n`,
      "macula-sblgnt",
    );
    mudarArquivo(
      c,
      "derivados",
      "theographic/pessoas.json",
      JSON.stringify([
        { id: "david_994", nome_en: "King David" },
        { id: "jesus_905", nome_en: "Jesus" },
      ]),
      "theographic",
    );
    const r = await carregar(
      c,
      criarPassosDeReferencia({ pastaOrigens: pastaDeOrigens([43005004]) }),
    );
    expect(r.conflitos).toEqual([
      "eventos: 1 relação(ões) no banco que o derivado atual não traz (nada foi apagado)",
      "pares: 1 relação(ões) no banco que o derivado atual não traz (nada foi apagado)",
      "ausentes: 1 relação(ões) no banco que o derivado atual não traz (nada foi apagado)",
    ]);
    expect(codigoDeSaida(r)).toBe(3);
    const depois = await fotografia();
    // Nada foi apagado: as três tabelas de relação ficam como estavam; o resto da carga confirmou (a pessoa mudou).
    expect(depois.mapa_versiculo_lema).toEqual(antes.mapa_versiculo_lema);
    expect(depois.mapa_evento_versiculo).toEqual(antes.mapa_evento_versiculo);
    expect(depois.mapa_grego_ausente).toEqual(antes.mapa_grego_ausente);
    expect(depois.mapa_pessoa).not.toEqual(antes.mapa_pessoa);
  });

  it("a transliteração que diverge da referência reprova, com o número da linha e sem o lema", async () => {
    const errada = lerFixture("ia/transliteracao-referencia.tsv").replace("logos", "lógos");
    const c = nova({ ia: entradasIa(errada) });
    const erro = await carregar(c).then(
      () => null,
      (e: Error) => e,
    );
    expect(erro?.message).toBe("lemas: transliteração diverge da referência nas linhas 2");
    expect((await fotografia()).mapa_lema).toEqual([]);
  });

  it("T-03-28: a coordenada do Lugar é gravada e o aplicativo não a lê", async () => {
    await carregar(nova());
    const gravada = await dono.query<{ latitude: string; longitude: string }>(
      "select latitude::text, longitude::text from acervo.mapa_lugar where id = 'bethany_186'",
    );
    expect(gravada.rows[0]).toEqual({ latitude: "31.773151", longitude: "35.259589" });

    const app = new pg.Client({ connectionString: urlDoPapel("app", { agrupada: false }, env) });
    await app.connect();
    try {
      await expect(app.query("select latitude from acervo.mapa_lugar")).rejects.toMatchObject({
        code: "42501",
      });
      await expect(app.query("select longitude from acervo.mapa_lugar")).rejects.toMatchObject({
        code: "42501",
      });
      await expect(app.query("select * from acervo.mapa_lugar")).rejects.toMatchObject({
        code: "42501",
      });
      const permitido = await app.query("select id, nome_en from acervo.mapa_lugar order by id");
      expect(permitido.rows.map((l) => l.id)).toEqual(["bethany_186", "capernaum_281"]);
    } finally {
      await app.end();
    }
  });

  it("nada fora de `acervo.mapa_*` e `conjunto_dados` é tocado", async () => {
    const antes = await selosDoRestante();
    expect(Object.keys(antes).length).toBeGreaterThan(10);
    await carregar(nova());
    expect(await selosDoRestante()).toEqual(antes);
  });

  describe("a guarda do `pular` (um build antigo não reescreve o dado novo)", () => {
    const nomeDaPessoa = async () =>
      (
        await dono.query<{ nome_en: string }>(
          "select nome_en from acervo.mapa_pessoa where id = 'david_994'",
        )
      ).rows[0]?.nome_en;
    const pessoasComNome = (nome: string) =>
      JSON.stringify([
        { id: "david_994", nome_en: nome },
        { id: "jesus_905", nome_en: "Jesus" },
      ]);

    it("derivados com geração menor que a do banco: nenhum passo escreve, e cada um avisa", async () => {
      const novo = nova();
      mudarArquivo(
        novo,
        "derivados",
        "theographic/pessoas.json",
        pessoasComNome("Novo"),
        "theographic",
      );
      await carregar(novo);
      const antes = await fotografia();
      expect(await nomeDaPessoa()).toBe("Novo");

      const antigo = nova(); // geração 1 dos derivados, com o nome antigo
      const r = await carregar(antigo);
      expect(r.alvos.derivados.acao).toBe("pular");
      expect(r.passos.every((p) => p.inseridos === 0 && p.atualizados === 0)).toBe(true);
      expect(r.avisos.filter((a) => a.includes("não tocou nada"))).toHaveLength(7);
      expect(codigoDeSaida(r)).toBe(0);
      expect(await nomeDaPessoa()).toBe("Novo");
      expect(await fotografia()).toEqual(antes);
    });

    it("ia com geração menor que a do banco, derivados NOVOS: nada é tocado mesmo assim", async () => {
      const base = nova();
      await carregar(base);
      // A referência de IA sobe de geração (um lema a mais, que a conferência ignora).
      mudarArquivo(
        base,
        "ia",
        "transliteracao-referencia.tsv",
        `${lerFixture("ia/transliteracao-referencia.tsv")}ζ\tz\n`,
        "harmonia-robertson",
      );
      await carregar(base);

      // O build antigo traz derivados mais NOVOS (geração 2) mas a IA de geração 1.
      const antigo = nova();
      mudarArquivo(
        antigo,
        "derivados",
        "theographic/pessoas.json",
        pessoasComNome("Misto"),
        "theographic",
      );
      const r = await carregar(antigo);
      expect(r.alvos.derivados.acao).toBe("rodar");
      expect(r.alvos.ia.acao).toBe("pular");
      expect(await nomeDaPessoa()).toBe("David");
      expect(
        r.passos
          .filter((p) => p.nome !== "conjuntos")
          .every((p) => p.inseridos + p.atualizados === 0),
      ).toBe(true);
    });
  });
});
