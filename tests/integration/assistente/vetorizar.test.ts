import { createHash } from "node:crypto";
import pg from "pg";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  inject,
  it,
  vi,
} from "vitest";
import {
  LIMITE_DE_TOKENS_DO_MODELO,
  type ResultadoDaVetorizacao,
  vetorizarAcervo,
} from "../../../scripts/assistente/vetorizar";
import { urlDoPapel } from "../../../src/db/url";
import {
  criarEmbeddingsSimulado,
  MOTIVO_EXCESSO_DE_TOKENS,
  type PortaDeEmbeddings,
} from "../../../src/modules/assistente/porta-embeddings";
import {
  type BancoDeExecucao,
  criarBancoPreparado,
  removerBancoDeExecucao,
} from "../../support/banco-local";

// Núcleo `vetorizarAcervo` (plano 04-19, ASST-04): só Fonte integral publicada, lotes transacionais, teto de
// neurons, idempotência por sha256+modelo. Banco descartável local (porta 54331). Nenhum texto de parágrafo sai.

const emNeon = () => inject("alvoBanco") === "neon";
const MODELO = "@cf/baai/bge-m3";
const CANARIO = "CANARIO-p0419-texto-de-paragrafo-nao-sair";
const TABELA = "acervo.assistente_vetor";

const sha = (texto: string): string => createHash("sha256").update(texto, "utf8").digest("hex");

const PUB = [
  "vetorizar-pub/s1/p1",
  "vetorizar-pub/s1/p2",
  "vetorizar-pub/s1/p3",
  "vetorizar-pub/s1/p4",
  "vetorizar-pub/s1/p5",
] as const;
const NAO_PUB = ["vetorizar-nao/s1/p1", "vetorizar-nao/s1/p2"] as const;
const FICHA = "vetorizar-ficha/s1/p1";

const textoDe = (id: string): string => `Texto sintetico de teste ${id} ${CANARIO}.`;

let banco: BancoDeExecucao | undefined;
const abertos: pg.Client[] = [];
let admin: pg.Client;
let carga: pg.Client;
let saidas: string[];

async function conectar(papel: "carga"): Promise<pg.Client> {
  const c = new pg.Client({ connectionString: urlDoPapel(papel, { agrupada: false }) });
  await c.connect();
  abertos.push(c);
  return c;
}

async function abrirCarga(): Promise<pg.Client> {
  const c = new pg.Client({ connectionString: urlDoPapel("carga", { agrupada: false }) });
  await c.connect();
  return c;
}

function portaSimulada() {
  return criarEmbeddingsSimulado({ id: "sim-vetorizar", dimensao: 1024, modelo: MODELO });
}

async function vetorizar(
  extra: {
    porta?: PortaDeEmbeddings & { chamadas(): number };
    tetoDeNeurons?: number;
    tamanhoDoLote?: number;
    estimarNeurons?: (modelo: string, tokensDeEntrada: number) => number;
  } = {},
): Promise<{ resultado: ResultadoDaVetorizacao; porta: { chamadas(): number } }> {
  const porta = extra.porta ?? portaSimulada();
  const resultado = await vetorizarAcervo({
    porta,
    modelo: MODELO,
    abrirBanco: abrirCarga,
    tetoDeNeurons: extra.tetoDeNeurons ?? 3_000,
    tamanhoDoLote: extra.tamanhoDoLote ?? 32,
    ...(extra.estimarNeurons ? { estimarNeurons: extra.estimarNeurons } : {}),
  });
  return { resultado, porta };
}

async function linhas(): Promise<
  { paragrafo_id: string; modelo: string; dim: number; texto_sha256: string }[]
> {
  const r = await carga.query<{
    paragrafo_id: string;
    modelo: string;
    dim: number;
    texto_sha256: string;
  }>(`select paragrafo_id, modelo, dim, texto_sha256 from ${TABELA} order by paragrafo_id`);
  return r.rows;
}

beforeAll(async () => {
  if (emNeon()) return;
  const preparado = await criarBancoPreparado();
  banco = preparado.banco;
  Object.assign(process.env, preparado.env);
  admin = new pg.Client({ connectionString: banco.url });
  await admin.connect();
  abertos.push(admin);
  carga = await conectar("carga");

  const pub = await carga.query<{ id: string }>(
    `insert into acervo.fonte (slug, titulo, nivel, tipo_texto, idioma, licenca, origem_url, origem_nome, publicada)
     values ('vetorizar-pub', 'Fonte publicada de teste', 'primaria', 'integral', 'en', 'dominio-publico',
             'https://exemplo.invalid/pub', 'Origem de Teste', true) returning id`,
  );
  const fontePub = (pub.rows[0] as { id: string }).id;
  await carga.query(
    `insert into acervo.fonte_secao (id, fonte_id, slug, ordem, titulo)
     values ('vetorizar-pub/s1', $1, 's1', 1, 'Secao 1')`,
    [fontePub],
  );
  for (const [i, id] of PUB.entries()) {
    await carga.query(
      `insert into acervo.fonte_paragrafo (id, secao_id, ordem, ref, idioma, texto)
       values ($1, 'vetorizar-pub/s1', $2, $3, 'en', $4)`,
      [id, i + 1, `1.${i + 1}`, textoDe(id)],
    );
  }

  const nao = await carga.query<{ id: string }>(
    `insert into acervo.fonte (slug, titulo, nivel, tipo_texto, idioma, licenca, origem_url, origem_nome, publicada)
     values ('vetorizar-nao', 'Fonte nao publicada de teste', 'primaria', 'integral', 'en', 'dominio-publico',
             'https://exemplo.invalid/nao', 'Origem de Teste', false) returning id`,
  );
  const fonteNao = (nao.rows[0] as { id: string }).id;
  await carga.query(
    `insert into acervo.fonte_secao (id, fonte_id, slug, ordem, titulo)
     values ('vetorizar-nao/s1', $1, 's1', 1, 'Secao 1')`,
    [fonteNao],
  );
  for (const [i, id] of NAO_PUB.entries()) {
    await carga.query(
      `insert into acervo.fonte_paragrafo (id, secao_id, ordem, ref, idioma, texto)
       values ($1, 'vetorizar-nao/s1', $2, $3, 'en', $4)`,
      [id, i + 1, `1.${i + 1}`, textoDe(id)],
    );
  }

  const ficha = await carga.query<{ id: string }>(
    `insert into acervo.fonte (slug, titulo, nivel, tipo_texto, idioma, licenca, origem_url, origem_nome, publicada)
     values ('vetorizar-ficha', 'Fonte de ficha de teste', 'primaria', 'integral', 'en', 'dominio-publico',
             'https://exemplo.invalid/ficha', 'Origem de Teste', true) returning id`,
  );
  const fonteFicha = (ficha.rows[0] as { id: string }).id;
  await carga.query(
    `insert into acervo.fonte_secao (id, fonte_id, slug, ordem, titulo)
     values ('vetorizar-ficha/s1', $1, 's1', 1, 'Secao 1')`,
    [fonteFicha],
  );
  await carga.query(
    `insert into acervo.fonte_paragrafo (id, secao_id, ordem, ref, idioma, texto)
     values ($1, 'vetorizar-ficha/s1', 1, '1.1', 'en', $2)`,
    [FICHA, textoDe(FICHA)],
  );
  await admin.query("begin");
  try {
    await admin.query("set local session_replication_role = replica");
    await admin.query(
      `update acervo.fonte set tipo_texto = 'ficha', obra_protegida = true where id = $1`,
      [fonteFicha],
    );
    await admin.query("commit");
  } catch (erro) {
    await admin.query("rollback").catch(() => {});
    throw erro;
  }
}, 180_000);

afterAll(async () => {
  if (emNeon()) return;
  for (const c of abertos) await c.end().catch(() => {});
  if (banco) await removerBancoDeExecucao(banco.nome);
});

beforeEach(() => {
  saidas = [];
  for (const metodo of ["log", "info", "warn", "error", "debug"] as const) {
    vi.spyOn(console, metodo).mockImplementation((...args: unknown[]) => {
      saidas.push(args.map(String).join(" "));
    });
  }
  for (const fluxo of [process.stdout, process.stderr]) {
    vi.spyOn(fluxo, "write").mockImplementation(((pedaco: unknown) => {
      saidas.push(String(pedaco));
      return true;
    }) as typeof process.stdout.write);
  }
});

afterEach(async () => {
  vi.restoreAllMocks();
  if (emNeon()) return;
  // A carga não tem DELETE na tabela (04-15): a limpeza é do dono do banco, só neste teste.
  await admin.query(`delete from ${TABELA}`);
});

function saidaJunta(): string {
  return saidas.join("\n");
}

describe.skipIf(emNeon())("vetorizarAcervo: so elegiveis, idempotente, em lotes", () => {
  it("grava 5 vetores (so Fonte publicada e integral), dim 1024, modelo e sha corretos", async () => {
    const { resultado, porta } = await vetorizar();
    expect(resultado).toMatchObject({
      considerados: 5,
      gravados: 5,
      pulados: 0,
      restantes: 0,
      parouPor: "completo",
    });
    expect(porta.chamadas()).toBe(1);
    const gravadas = await linhas();
    expect(gravadas.map((l) => l.paragrafo_id)).toEqual([...PUB]);
    expect(gravadas.every((l) => l.dim === 1024 && l.modelo === MODELO)).toBe(true);
    for (const l of gravadas) {
      expect(l.texto_sha256).toBe(sha(textoDe(l.paragrafo_id)));
    }
    expect(saidaJunta()).not.toContain(CANARIO);
    for (const id of [...NAO_PUB, FICHA]) {
      expect(gravadas.some((l) => l.paragrafo_id === id)).toBe(false);
    }
  });

  it("a segunda execucao faz ZERO chamadas e nao escreve", async () => {
    const porta = portaSimulada();
    await vetorizar({ porta });
    const depoisDaPrimeira = await linhas();
    const segunda = await vetorizar({ porta });
    expect(porta.chamadas()).toBe(1);
    expect(segunda.resultado).toMatchObject({
      considerados: 0,
      gravados: 0,
      restantes: 0,
      parouPor: "completo",
    });
    expect(await linhas()).toEqual(depoisDaPrimeira);
    expect(saidaJunta()).not.toContain(CANARIO);
  });

  it("texto de um paragrafo alterado: so ele e refeito e o sha muda", async () => {
    await vetorizar();
    const alvo = PUB[0];
    const original = textoDe(alvo);
    const novo = `Texto sintetico ALTERADO ${alvo} ${CANARIO}.`;
    await carga.query("update acervo.fonte_paragrafo set texto = $2 where id = $1", [alvo, novo]);
    try {
      const porta = portaSimulada();
      const { resultado } = await vetorizar({ porta });
      expect(porta.chamadas()).toBe(1);
      expect(resultado).toMatchObject({ considerados: 1, gravados: 1, parouPor: "completo" });
      const gravadas = await linhas();
      expect(gravadas).toHaveLength(5);
      const refeito = gravadas.find((l) => l.paragrafo_id === alvo);
      expect(refeito?.texto_sha256).toBe(sha(novo));
      expect(refeito?.texto_sha256).not.toBe(sha(original));
      for (const id of PUB.slice(1)) {
        expect(gravadas.find((l) => l.paragrafo_id === id)?.texto_sha256).toBe(sha(textoDe(id)));
      }
      expect(saidaJunta()).not.toContain(CANARIO);
    } finally {
      await admin.query("update acervo.fonte_paragrafo set texto = $2 where id = $1", [
        alvo,
        original,
      ]);
    }
  });

  it("teto de neurons nao chama o lote que excederia o saldo; a seguinte continua", async () => {
    const estimarNeurons = () => 10;
    const porta = portaSimulada();
    const primeira = await vetorizar({
      porta,
      tamanhoDoLote: 2,
      tetoDeNeurons: 15,
      estimarNeurons,
    });
    expect(primeira.resultado.parouPor).toBe("teto");
    expect(primeira.resultado.gravados).toBe(2);
    expect(primeira.resultado.restantes).toBe(3);
    expect(porta.chamadas()).toBe(1);
    expect((await linhas()).map((l) => l.paragrafo_id)).toEqual([...PUB.slice(0, 2)]);

    const segunda = await vetorizar({
      porta,
      tamanhoDoLote: 2,
      tetoDeNeurons: 15,
      estimarNeurons,
    });
    expect(segunda.resultado.parouPor).toBe("teto");
    expect(segunda.resultado.gravados).toBe(2);
    expect(segunda.resultado.restantes).toBe(1);
    expect(porta.chamadas()).toBe(2);
    expect((await linhas()).map((l) => l.paragrafo_id)).toEqual([...PUB.slice(0, 4)]);

    const terceira = await vetorizar({
      porta,
      tamanhoDoLote: 2,
      tetoDeNeurons: 15,
      estimarNeurons,
    });
    expect(terceira.resultado).toMatchObject({
      considerados: 1,
      gravados: 1,
      restantes: 0,
      parouPor: "completo",
    });
    expect(porta.chamadas()).toBe(3);
    expect((await linhas()).map((l) => l.paragrafo_id)).toEqual([...PUB]);
    expect(saidaJunta()).not.toContain(CANARIO);
  });

  it("erro da porta no segundo lote: o primeiro fica, o segundo nao grava nada", async () => {
    const inner = portaSimulada();
    let n = 0;
    const porta: PortaDeEmbeddings & { chamadas(): number } = {
      id: inner.id,
      modelo: inner.modelo,
      dimensao: inner.dimensao,
      async embutir(textos, sinal) {
        n += 1;
        if (n === 2) return { ok: false, erro: { classe: "limite_de_taxa", http: 429 } };
        return inner.embutir(textos, sinal);
      },
      chamadas: () => n,
    };
    const { resultado } = await vetorizar({ porta, tamanhoDoLote: 2 });
    expect(resultado.parouPor).toBe("provedor");
    expect(resultado.gravados).toBe(2);
    expect(resultado.restantes).toBe(3);
    expect((await linhas()).map((l) => l.paragrafo_id)).toEqual([...PUB.slice(0, 2)]);
    expect(saidaJunta()).not.toContain(CANARIO);
  });

  it("vetor com dimensao diferente de 1024 nao e gravado", async () => {
    const porta = criarEmbeddingsSimulado({ id: "dim-errada", dimensao: 8, modelo: MODELO });
    const { resultado } = await vetorizar({ porta });
    expect(resultado.gravados).toBe(0);
    expect(await linhas()).toEqual([]);
    expect(saidaJunta()).not.toContain(CANARIO);
  });

  it("paragrafo de 36000 caracteres (estimativa acima de 8192) e enviado e gravado, nao pulado", async () => {
    const longoId = "vetorizar-pub/s1/p-longo";
    const longo = `${"x".repeat(36_000)} ${CANARIO}`;
    await carga.query(
      `insert into acervo.fonte_paragrafo (id, secao_id, ordem, ref, idioma, texto)
       values ($1, 'vetorizar-pub/s1', 99, '1.99', 'en', $2)`,
      [longoId, longo],
    );
    try {
      const porta = portaSimulada();
      const { resultado } = await vetorizar({ porta });
      expect(resultado.pulados).toBe(0);
      expect(resultado.gravados).toBe(6);
      expect(resultado.parouPor).toBe("completo");
      expect(porta.chamadas()).toBeGreaterThanOrEqual(1);
      expect((await linhas()).some((l) => l.paragrafo_id === longoId)).toBe(true);
      expect(saidaJunta()).not.toContain(CANARIO);
    } finally {
      await carga.query("delete from acervo.fonte_paragrafo where id = $1", [longoId]);
    }
  });

  it("paragrafo REALMENTE acima de 8192 tokens antes dos validos: pula so ele e grava os seguintes", async () => {
    const giganteId = "vetorizar-pub/s1/p0-gigante";
    const gigante = `${Array.from({ length: LIMITE_DE_TOKENS_DO_MODELO + 8 }, (_, i) => `w${i}`).join(" ")} ${CANARIO}`;
    await carga.query(
      `insert into acervo.fonte_paragrafo (id, secao_id, ordem, ref, idioma, texto)
       values ($1, 'vetorizar-pub/s1', 0, '1.0', 'en', $2)`,
      [giganteId, gigante],
    );
    try {
      const inner = portaSimulada();
      let n = 0;
      const porta: PortaDeEmbeddings & { chamadas(): number } = {
        id: inner.id,
        modelo: inner.modelo,
        dimensao: inner.dimensao,
        async embutir(textos, sinal) {
          n += 1;
          const acima = textos.some(
            (t) =>
              t
                .trim()
                .split(/\s+/)
                .filter((p) => p.length > 0).length > LIMITE_DE_TOKENS_DO_MODELO,
          );
          if (acima) {
            return {
              ok: false,
              erro: { classe: "pedido_invalido", http: 400, motivo: MOTIVO_EXCESSO_DE_TOKENS },
            };
          }
          return inner.embutir(textos, sinal);
        },
        chamadas: () => n,
      };
      const { resultado } = await vetorizar({ porta });
      expect(resultado.parouPor).toBe("completo");
      expect(resultado.pulados).toBe(1);
      expect(resultado.gravados).toBe(5);
      expect(resultado.idsPulados).toEqual([giganteId]);
      expect((await linhas()).some((l) => l.paragrafo_id === giganteId)).toBe(false);
      expect((await linhas()).map((l) => l.paragrafo_id)).toEqual([...PUB]);
      expect(saidaJunta()).not.toContain(CANARIO);
    } finally {
      await carga.query("delete from acervo.fonte_paragrafo where id = $1", [giganteId]);
    }
  });

  it("400 em todos os paragrafos curtos (configuracao): parouPor provedor, zero vetores, nao completo", async () => {
    const inner = portaSimulada();
    let n = 0;
    const porta: PortaDeEmbeddings & { chamadas(): number } = {
      id: inner.id,
      modelo: inner.modelo,
      dimensao: inner.dimensao,
      async embutir() {
        n += 1;
        return { ok: false, erro: { classe: "pedido_invalido", http: 400 } };
      },
      chamadas: () => n,
    };
    const { resultado } = await vetorizar({ porta, tamanhoDoLote: 2 });
    expect(resultado.parouPor).toBe("provedor");
    expect(resultado.parouPor).not.toBe("completo");
    expect(resultado.gravados).toBe(0);
    expect(resultado.pulados).toBe(0);
    expect(await linhas()).toEqual([]);
    expect(porta.chamadas()).toBe(1);
    expect(saidaJunta()).not.toContain(CANARIO);
  });

  it("controle negativo A: falha transitoria (429) no primeiro lote interrompe com parouPor provedor", async () => {
    const inner = portaSimulada();
    let n = 0;
    const porta: PortaDeEmbeddings & { chamadas(): number } = {
      id: inner.id,
      modelo: inner.modelo,
      dimensao: inner.dimensao,
      async embutir() {
        n += 1;
        return { ok: false, erro: { classe: "limite_de_taxa", http: 429 } };
      },
      chamadas: () => n,
    };
    const { resultado } = await vetorizar({ porta, tamanhoDoLote: 2 });
    expect(resultado.parouPor).toBe("provedor");
    expect(resultado.pulados).toBe(0);
    expect(resultado.gravados).toBe(0);
    expect(await linhas()).toEqual([]);
    expect(saidaJunta()).not.toContain(CANARIO);
  });

  it("execucao A intercalada com B nao sobrescreve o vetor do texto atual (achado B)", async () => {
    const alvo = PUB[0];
    const textoAntigo = textoDe(alvo);
    const textoNovo = `Texto sintetico CORRIDA-B ${alvo} ${CANARIO}.`;
    const inner = portaSimulada();
    let n = 0;
    let bRodou = false;
    const portaA: PortaDeEmbeddings & { chamadas(): number } = {
      id: inner.id,
      modelo: inner.modelo,
      dimensao: inner.dimensao,
      async embutir(textos, sinal) {
        n += 1;
        if (!bRodou) {
          bRodou = true;
          await admin.query("update acervo.fonte_paragrafo set texto = $2 where id = $1", [
            alvo,
            textoNovo,
          ]);
          await vetorizar({ porta: portaSimulada() });
        }
        return inner.embutir(textos, sinal);
      },
      chamadas: () => n,
    };
    try {
      const a = await vetorizar({ porta: portaA });
      const refeito = (await linhas()).find((l) => l.paragrafo_id === alvo);
      expect(refeito?.texto_sha256).toBe(sha(textoNovo));
      expect(refeito?.texto_sha256).not.toBe(sha(textoAntigo));
      expect(a.resultado.parouPor).not.toBe("provedor");
      expect(a.resultado.descartados).toBe(1);
      expect(saidaJunta()).not.toContain(CANARIO);
    } finally {
      await admin.query("update acervo.fonte_paragrafo set texto = $2 where id = $1", [
        alvo,
        textoAntigo,
      ]);
    }
  });

  it("controle negativo B: dois executores intercalados sem edicao nao descartam", async () => {
    const inner = portaSimulada();
    let n = 0;
    let bRodou = false;
    const portaA: PortaDeEmbeddings & { chamadas(): number } = {
      id: inner.id,
      modelo: inner.modelo,
      dimensao: inner.dimensao,
      async embutir(textos, sinal) {
        n += 1;
        if (!bRodou) {
          bRodou = true;
          await vetorizar({ porta: portaSimulada() });
        }
        return inner.embutir(textos, sinal);
      },
      chamadas: () => n,
    };
    const a = await vetorizar({ porta: portaA });
    expect(a.resultado.descartados).toBe(0);
    expect(a.resultado.parouPor).toBe("completo");
    for (const l of await linhas()) {
      expect(l.texto_sha256).toBe(sha(textoDe(l.paragrafo_id)));
    }
    expect(saidaJunta()).not.toContain(CANARIO);
  });

  it("5500 palavras + 400 de configuracao (sem motivo) para com provedor e nao varre a fila", async () => {
    const id5500 = "vetorizar-pub/s1/p0-5500";
    const texto5500 = `${Array.from({ length: 5_499 }, (_, i) => `w${i}`).join(" ")} ${CANARIO}`;
    await carga.query(
      `insert into acervo.fonte_paragrafo (id, secao_id, ordem, ref, idioma, texto)
       values ($1, 'vetorizar-pub/s1', 0, '1.0-5500', 'en', $2)`,
      [id5500, texto5500],
    );
    try {
      const inner = portaSimulada();
      let n = 0;
      const porta: PortaDeEmbeddings & { chamadas(): number } = {
        id: inner.id,
        modelo: inner.modelo,
        dimensao: inner.dimensao,
        async embutir(textos, sinal) {
          n += 1;
          const acima = textos.some(
            (t) =>
              t
                .trim()
                .split(/\s+/)
                .filter((p) => p.length > 0).length >= 5_500,
          );
          if (acima) return { ok: false, erro: { classe: "pedido_invalido", http: 400 } };
          return inner.embutir(textos, sinal);
        },
        chamadas: () => n,
      };
      const { resultado } = await vetorizar({ porta });
      expect(resultado.parouPor).toBe("provedor");
      expect(resultado.parouPor).not.toBe("completo");
      expect(resultado.pulados).toBe(0);
      expect(resultado.gravados).toBe(0);
      expect(resultado.restantes).not.toBe(0);
      expect(porta.chamadas()).toBe(1);
      expect(await linhas()).toEqual([]);
      expect(saidaJunta()).not.toContain(CANARIO);
    } finally {
      await carga.query("delete from acervo.fonte_paragrafo where id = $1", [id5500]);
    }
  });

  it("400 com motivo excesso_de_tokens pula so o recusado e grava os seguintes", async () => {
    const idSinal = "vetorizar-pub/s1/p0-sinal";
    await carga.query(
      `insert into acervo.fonte_paragrafo (id, secao_id, ordem, ref, idioma, texto)
       values ($1, 'vetorizar-pub/s1', 0, '1.0-sinal', 'en', $2)`,
      [idSinal, `paragrafo curto recusado ${CANARIO}`],
    );
    try {
      const inner = portaSimulada();
      let n = 0;
      const porta: PortaDeEmbeddings & { chamadas(): number } = {
        id: inner.id,
        modelo: inner.modelo,
        dimensao: inner.dimensao,
        async embutir(textos, sinal) {
          n += 1;
          if (textos.some((t) => t.includes("paragrafo curto recusado"))) {
            return {
              ok: false,
              erro: { classe: "pedido_invalido", http: 400, motivo: MOTIVO_EXCESSO_DE_TOKENS },
            };
          }
          return inner.embutir(textos, sinal);
        },
        chamadas: () => n,
      };
      const { resultado } = await vetorizar({ porta });
      expect(resultado.parouPor).toBe("completo");
      expect(resultado.pulados).toBe(1);
      expect(resultado.gravados).toBe(5);
      expect(resultado.idsPulados).toEqual([idSinal]);
      expect((await linhas()).some((l) => l.paragrafo_id === idSinal)).toBe(false);
      expect((await linhas()).map((l) => l.paragrafo_id)).toEqual([...PUB]);
      expect(saidaJunta()).not.toContain(CANARIO);
    } finally {
      await carga.query("delete from acervo.fonte_paragrafo where id = $1", [idSinal]);
    }
  });

  it("teto 1 com paragrafo de ~7500 tokens: nao chama o provedor e para no teto", async () => {
    const id7500 = "vetorizar-pub/s1/p0-7500";
    const texto7500 = "x".repeat(30_000);
    await carga.query(
      `insert into acervo.fonte_paragrafo (id, secao_id, ordem, ref, idioma, texto)
       values ($1, 'vetorizar-pub/s1', 0, '1.0-7500', 'en', $2)`,
      [id7500, texto7500],
    );
    try {
      const porta = portaSimulada();
      const { resultado } = await vetorizar({ porta, tetoDeNeurons: 1 });
      expect(resultado.parouPor).toBe("teto");
      expect(resultado.parouPor).not.toBe("completo");
      expect(resultado.gravados).toBe(0);
      expect(resultado.pulados).toBe(0);
      expect(porta.chamadas()).toBe(0);
      expect(await linhas()).toEqual([]);
      expect(saidaJunta()).not.toContain(CANARIO);
    } finally {
      await carga.query("delete from acervo.fonte_paragrafo where id = $1", [id7500]);
    }
  });
});
