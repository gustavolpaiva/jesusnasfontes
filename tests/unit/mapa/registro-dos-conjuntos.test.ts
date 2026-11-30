import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { parse } from "yaml";
import { montarCreditos } from "@/modules/creditos/creditos";
import { ErroChecksum, type Lock, sha256 } from "../../../scripts/ingest/fontes";
import {
  conferirConjuntosMapa,
  ErroConjunto,
  lockComConjuntos,
  verificar,
} from "../../../scripts/ingest/verificar";
import { ORIGEM_DOS_TEXTOS_DE_IA } from "../../../scripts/mapa/lock";
import { lerOrigens, type OrigemMapa } from "../../../scripts/mapa/origens";
import {
  conferirCreditos,
  entradaDoConjunto,
  lerRegistroDeConjuntos,
} from "../../../scripts/mapa/registro-de-conjuntos";

// Registro dos cinco conjuntos do Mapa em `data/datasets.yaml` (FUND-03, D-07, ACER-12, plano 15). O que
// cada entrada diz é lido do registro de ORIGEM (`data/mapa-origens/<id>.yaml`), nunca digitado de memória:
// o teste confere a entrada contra a origem e contra o lock. As palavras que a entrada tem de trazer
// (o que fizemos com o dado) são a expectativa independente deste teste.

const RAIZ = path.join(import.meta.dirname, "..", "..", "..");
const lerJson = <T>(relativo: string): T =>
  JSON.parse(readFileSync(path.join(RAIZ, relativo), "utf8")) as T;
const datasets = parse(readFileSync(path.join(RAIZ, "data", "datasets.yaml"), "utf8")) as Record<
  string,
  {
    nome: string;
    autores: string[];
    licenca: string;
    url_licenca: string;
    fonte: string;
    commit: string;
    data_versao: string;
    credito_literal?: string;
    alteracoes: string;
  }
>;
const lockDosConjuntos = lerJson<Lock>("data/datasets.lock.json");
const origens = lerOrigens();

const IDS = [
  "theographic",
  "openbible-referencias",
  "web-fala-de-jesus",
  "macula-sblgnt",
  "harmonia-robertson",
] as const;

// O que a entrada de cada conjunto tem de dizer que FIZEMOS com o dado (AAAA em MAPA-11, D-09, D-10, D-11, D-13b).
const ALTERACOES: Record<(typeof IDS)[number], RegExp[]> = {
  theographic: [/quatro evangelhos/i, /data/i, /dura[cç][aã]o/i, /traduzid\w+ por IA/i],
  "openbible-referencias": [/quatro evangelhos/i, /votos/i, /Referência cruzada/i],
  "web-fala-de-jesus": [/quatro evangelhos/i, /estado por versículo/i, /texto do WEB/i],
  "macula-sblgnt": [/quatro evangelhos/i, /NFC/, /transliterado/i],
  "harmonia-robertson": [/transcrita por IA/i, /não revisada por pessoa/i, /Analytical Outline/],
};

const nucleo = (nome: string) => (nome.split(" (")[0] ?? nome).trim();

describe("datasets.yaml: as cinco entradas do Mapa ao lado da Bíblia Livre", () => {
  it("tem sete chaves de primeiro nível: a Bíblia Livre, os cinco conjuntos pelo id da origem e o crédito dos textos de IA", () => {
    expect(Object.keys(datasets)).toEqual(["biblia-livre", ...IDS, ORIGEM_DOS_TEXTOS_DE_IA]);
    // Só os cinco têm registro de origem: os textos de IA não têm bruto (plano 03-28).
    expect(Object.keys(origens).sort()).toEqual([...IDS].sort());
  });

  it("o crédito dos textos de IA tem tudo o que o carregador exige e não entra na página de créditos nem no registro de origens", () => {
    const registro = lerRegistroDeConjuntos(path.join(RAIZ, "data", "datasets.yaml"));
    const e = entradaDoConjunto(ORIGEM_DOS_TEXTOS_DE_IA, registro);
    expect(e.licenca).toBe("CC BY-SA 4.0");
    expect(e.revisao).toBe(1);
    expect(e.alteracoes).toMatch(/nenhum deles foi revisado por pessoa/i);
    expect(() => conferirCreditos([ORIGEM_DOS_TEXTOS_DE_IA, ...IDS], registro)).not.toThrow();
    const nomes = montarCreditos().map((c) => c.nome);
    expect(nomes.filter((n) => n === e.nome)).toHaveLength(1); // só a de creditos-proprios.yaml
    expect(montarCreditos().filter((c) => c.nome === e.nome)[0]?.grupo).toBe("mapa-ia");
  });

  it("a isenção de origem vale só com a marca mapaIa: entrada igual sem a marca reprova por falta de origem", () => {
    const o = lerOrigens();
    const lock = { commit: "c", arquivos: {}, conjuntos: {} } as unknown as Lock;
    const comMarca = { "biblia-livre": {}, ia: { usado_em: ["mapaIa"] } };
    expect(conferirConjuntosMapa({ registro: comMarca, lock, origens: {} })).toEqual([]);
    expect(() =>
      conferirConjuntosMapa({
        registro: { "biblia-livre": {}, ia: { usado_em: ["mapa"] } },
        lock,
        origens: {},
      }),
    ).toThrow(/sem registro de origem/);
    expect(() =>
      conferirConjuntosMapa({ registro: { "biblia-livre": {}, ia: {} }, lock, origens: {} }),
    ).toThrow(/sem registro de origem/);
    expect(Object.keys(o).length).toBeGreaterThan(0);
  });

  for (const id of IDS) {
    describe(id, () => {
      const d = datasets[id];
      const o = origens[id] as OrigemMapa;

      it("traz todos os campos do contrato da página de créditos, sem vazio", () => {
        expect(d).toBeDefined();
        for (const campo of [
          d?.nome,
          d?.licenca,
          d?.url_licenca,
          d?.fonte,
          d?.commit,
          d?.data_versao,
          d?.alteracoes,
        ]) {
          expect(typeof campo).toBe("string");
          expect((campo ?? "").trim().length, id).toBeGreaterThan(0);
        }
        expect(d?.autores.length).toBeGreaterThan(0);
        for (const a of d?.autores ?? []) expect(a.trim().length).toBeGreaterThan(0);
        // A mesma leitura que o build faz: registro fora do contrato derrubaria aqui.
        expect(montarCreditos().some((e) => e.nome === d?.nome)).toBe(true);
      });

      it("a licença e o endereço dela são os lidos na origem", () => {
        expect(d?.licenca).toBe(o.licenca.nome);
        expect(d?.url_licenca).toBe(o.licenca.url);
        expect(d?.fonte).toMatch(/^https:\/\/\S+$/);
      });

      it("a versão fixada é a do registro de origem: commit quando há, senão data ou sha256 curto do bruto", () => {
        expect(d?.data_versao).toMatch(/^\d{4}-\d{2}-\d{2}$/);
        const primeiro = o.arquivos[0]?.sha256 ?? "";
        const versaoDaOrigem = /^[0-9a-f]{7,40}$/.test(o.versao) ? o.versao : null;
        const ok =
          d?.commit === o.versao ||
          (versaoDaOrigem === null &&
            o.arquivos.length === 1 &&
            (d?.commit ?? "").length >= 12 &&
            primeiro.startsWith(d?.commit ?? "#"));
        expect(ok, `${id}: commit ${d?.commit} versus versao ${o.versao}`).toBe(true);
        // Quem tem commit de verdade o usa inteiro (o link da página de créditos depende dele).
        if (versaoDaOrigem) expect(d?.commit).toMatch(/^[0-9a-f]{40}$/);
      });

      it("diz o que fizemos com o dado", () => {
        for (const padrao of ALTERACOES[id]) expect(d?.alteracoes, String(padrao)).toMatch(padrao);
      });

      it("o registro de origem tem sha256 de 64 hex em todo arquivo, trecho lido e data da leitura", () => {
        for (const a of o.arquivos) expect(a.sha256).toMatch(/^[0-9a-f]{64}$/);
        expect(o.licenca.trecho_lido.trim().length).toBeGreaterThan(20);
        expect(o.licenca.lida_em).toMatch(/^\d{4}-\d{2}-\d{2}$/);
        expect(Number.isNaN(Date.parse(o.licenca.lida_em))).toBe(false);
      });

      it("exige atribuição literal quando a licença é CC BY, e a traz inteira", () => {
        if (/^CC BY/.test(o.licenca.nome)) {
          expect((d?.credito_literal ?? "").trim().length, id).toBeGreaterThan(0);
        }
        // A atribuição a montante que a origem lista entra no crédito literal, nome por nome.
        for (const c of o.creditos_a_montante ?? [])
          expect(d?.credito_literal ?? "", c.nome).toContain(nucleo(c.nome));
      });

      it("o lock dos brutos fixa os mesmos arquivos e hashes do registro de origem", () => {
        const noLock = lockDosConjuntos.conjuntos?.[id];
        const esperado = Object.fromEntries(
          o.arquivos.map((a) => [a.nome, a.sha256] as const).sort(([x], [y]) => x.localeCompare(y)),
        );
        expect(noLock).toEqual(esperado);
      });
    });
  }

  it("MACULA: a frase de atribuição que a licença exige está literal", () => {
    expect(datasets["macula-sblgnt"]?.credito_literal).toContain(
      "MACULA Greek Linguistic Datasets, available at https://github.com/Clear-Bible/macula-greek/",
    );
  });

  it("Theographic: o crédito a montante lista STEPBible, OpenBible Geocoding, Pelagios, Pleiades e a KJV", () => {
    const c = datasets.theographic?.credito_literal ?? "";
    for (const nome of [
      "STEPBible TIPNR",
      "OpenBible.info Bible Geocoding",
      "Pelagios/Recogito",
      "Pleiades",
      "King James Version",
    ])
      expect(c).toContain(nome);
  });

  it("WEB: avisa que 'World English Bible' é marca e que o texto não é carregado", () => {
    expect(datasets["web-fala-de-jesus"]?.credito_literal).toMatch(/marca/);
  });
});

describe("conferirConjuntosMapa e lockComConjuntos (a verificação confere cada conjunto pelo que ele declara)", () => {
  const sha = (c: string) => sha256(new TextEncoder().encode(c));
  const origem = (id: string, arquivos: { nome: string; sha256: string | null }[]): OrigemMapa =>
    ({
      id,
      nome: id,
      versao: "2026-11-23",
      arquivos: arquivos.map((a) => ({
        ...a,
        url: "https://exemplo.org/x",
        limite_bytes: 1000,
      })),
      licenca: {
        nome: "CC BY 4.0",
        url: "https://exemplo.org/l",
        trecho_lido: "x",
        lida_em: "2026-11-30",
      },
    }) as OrigemMapa;
  const dir: string[] = [];
  afterAll(() => {
    for (const d of dir) rmSync(d, { recursive: true, force: true });
  });
  const bruto = (id: string, nome: string, conteudo?: string) => {
    const p = mkdtempSync(path.join(tmpdir(), "jnf-conjuntos-"));
    dir.push(p);
    if (conteudo !== undefined) {
      mkdirSync(path.join(p, id), { recursive: true });
      writeFileSync(path.join(p, id, nome), conteudo);
    }
    return p;
  };
  const A = sha("a");
  const base = (): {
    registro: Record<string, unknown>;
    lock: Lock;
    origens: Record<string, OrigemMapa>;
  } => ({
    registro: {
      "biblia-livre": {},
      x: { licenca: "CC BY 4.0", url_licenca: "https://exemplo.org/l" },
    },
    lock: { commit: "c", arquivos: {}, conjuntos: { x: { "a.txt": A } } },
    origens: { x: origem("x", [{ nome: "a.txt", sha256: A }]) },
  });

  it("o lock sai das origens e é determinístico (chaves em ordem)", () => {
    const { lock, origens: o } = base();
    const novo = lockComConjuntos(
      { commit: lock.commit, arquivos: lock.arquivos },
      {
        ...o,
        a: origem("a", [
          { nome: "z.txt", sha256: A },
          { nome: "b.txt", sha256: A },
        ]),
      },
    );
    expect(Object.keys(novo.conjuntos ?? {})).toEqual(["a", "x"]);
    expect(Object.keys(novo.conjuntos?.a ?? {})).toEqual(["b.txt", "z.txt"]);
  });

  it("origem sem sha256 fixado reprova a gravação do lock (nunca grava hash vazio)", () => {
    expect(() =>
      lockComConjuntos(
        { commit: "c", arquivos: {} },
        { x: origem("x", [{ nome: "a.txt", sha256: null }]) },
      ),
    ).toThrow(ErroConjunto);
  });

  it("confere: lock bate, bruto ausente é declarado NÃO CONFERIDO (nunca lido como conferido)", () => {
    const { registro, lock, origens: o } = base();
    const r = conferirConjuntosMapa({
      registro,
      lock,
      origens: o,
      pastaBruto: bruto("x", "a.txt"),
    });
    expect(r).toEqual([{ id: "x", arquivos: 1, bruto: "ausente" }]);
  });

  it("confere: bruto presente com o sha256 do lock é conferido", () => {
    const { registro, lock, origens: o } = base();
    const r = conferirConjuntosMapa({
      registro,
      lock,
      origens: o,
      pastaBruto: bruto("x", "a.txt", "a"),
    });
    expect(r).toEqual([{ id: "x", arquivos: 1, bruto: "conferido" }]);
  });

  it("reprova: bruto no disco com outro conteúdo", () => {
    const { registro, lock, origens: o } = base();
    expect(() =>
      conferirConjuntosMapa({ registro, lock, origens: o, pastaBruto: bruto("x", "a.txt", "b") }),
    ).toThrow(/sha256 diferente/);
  });

  it("reprova: sha256 do lock diferente do registro de origem", () => {
    const { registro, lock, origens: o } = base();
    lock.conjuntos = { x: { "a.txt": sha("outro") } };
    expect(() => conferirConjuntosMapa({ registro, lock, origens: o })).toThrow(ErroConjunto);
  });

  it("reprova: conjunto fora do lock, sem entrada em datasets.yaml, com licença diferente da lida ou entrada sem origem", () => {
    const a = base();
    a.lock.conjuntos = {};
    expect(() => conferirConjuntosMapa(a)).toThrow(/fora do lock/);
    const b = base();
    b.registro = { "biblia-livre": {} };
    expect(() => conferirConjuntosMapa(b)).toThrow(/sem entrada em datasets\.yaml/);
    const c = base();
    c.registro = {
      "biblia-livre": {},
      x: { licenca: "MIT", url_licenca: "https://exemplo.org/l" },
    };
    expect(() => conferirConjuntosMapa(c)).toThrow(/licença/);
    const d = base();
    d.registro = { ...d.registro, orfao: {} };
    expect(() => conferirConjuntosMapa(d)).toThrow(/sem registro de origem/);
  });
});

describe("regressão: a Bíblia Livre continua reprovando com sha256 trocado", () => {
  it("lock com o hash de um arquivo trocado reprova com ErroChecksum, sem rede", async () => {
    const lock = lerJson<Lock>("data/datasets.lock.json");
    const primeira = Object.keys(lock.arquivos)[0] as string;
    const trocado: Lock = {
      ...lock,
      arquivos: { ...lock.arquivos, [primeira]: "0".repeat(64) },
    };
    const pasta = mkdtempSync(path.join(tmpdir(), "jnf-lock-trocado-"));
    const caminho = path.join(pasta, "datasets.lock.json");
    writeFileSync(caminho, JSON.stringify(trocado));
    try {
      let chamadas = 0;
      await expect(
        verificar({
          caminhoLock: caminho,
          obter: async () => {
            chamadas++;
            return new Uint8Array([1, 2, 3]);
          },
        }),
      ).rejects.toBeInstanceOf(ErroChecksum);
      // O que veio da "rede" foi conferido contra o lock: a verificação não aceitou o arquivo sem conferir.
      expect(chamadas).toBeGreaterThan(0);
    } finally {
      rmSync(pasta, { recursive: true, force: true });
    }
  });
});
