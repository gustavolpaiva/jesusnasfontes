import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, inject, it, vi } from "vitest";
import { obterPool } from "@/db/cliente";
import { interpretarDerivado } from "@/modules/acervo/schemas";
import { carregarRevisadasIa } from "../../../scripts/acervo/carregar-revisadas-ia";
import { montarLock, textoDoLock } from "../../../scripts/acervo/preparar-publicacao-ia";
import { type LockIa, lerLockIa } from "../../../scripts/acervo/publicacao-ia";
import { urlDoPapel } from "../../../src/db/url";
import {
  type BancoDeExecucao,
  criarBancoPreparado,
  removerBancoDeExecucao,
} from "../../support/banco-local";
import { verificarFichaParaTeste } from "../../support/verificar-ficha-teste";

// O passo do build que carrega as fichas e as propostas VERSIONADAS e as publica como "revisadas por IA" (plano 02-28, D-26):
// idempotente, nunca apaga, nunca leva a revisão para trás, nunca sobrescreve a ficha que um Admin verificou, recusa o que passa
// do teto, solta só a Citação de item que sai, e nunca cria verificação nem aprovação. Banco descartável SÓ deste arquivo, fora
// do Neon. Tudo fictício: a ficha é a "Obra de Teste" e as Afirmações são as de `pc91-*`.

vi.mock("server-only", () => ({}));

const RAIZ = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const FIXTURES = path.join(RAIZ, "tests", "fixtures", "acervo");
const emNeon = () => inject("alvoBanco") === "neon";
const sha = (t: string) => createHash("sha256").update(t, "utf8").digest("hex");

const FRASES: Record<string, string> = {
  "pc91-a1": "Frase sintética um, sobre o testemunho de um historiador antigo.",
  "pc91-a2": "Frase sintética dois, apoiada numa ficha fictícia.",
  "pc91-a3": "Frase sintética três, apoiada num texto bíblico.",
  "pc91-a4": "Frase sintética quatro, sem nenhuma Fonte do Acervo.",
};
const MARCADOR_PRIVADO = "MARCADOR-JUSTIFICATIVA-PRIVADA";

let banco: BancoDeExecucao | undefined;
let ambiente: Record<string, string>;
let dono: pg.Client;
let carga: pg.Client;
const temporarios: string[] = [];

const FICHA = readFileSync(
  path.join(FIXTURES, "rascunhos", "fichas", "obra-de-teste.yaml"),
  "utf8",
);
const GRAUS = readFileSync(
  path.join(FIXTURES, "rascunhos", "propostas", "graus-propostos.yaml"),
  "utf8",
);

type Pacote = { pasta: string; lock: string };
/** Uma pasta `data/acervo-ia` de teste e o lock dela, com as revisões que o teste pedir (a anterior vale como base). */
function pacote(
  opcoes: {
    fichas?: Record<string, string>;
    graus?: string | null;
    anterior?: string;
    ajustes?: Partial<Pick<LockIa, "teto_fichas" | "teto_graus" | "retiradas">>;
  } = {},
): Pacote {
  const pasta = mkdtempSync(path.join(tmpdir(), "jnf-ia-"));
  temporarios.push(pasta);
  mkdirSync(path.join(pasta, "fichas"));
  const saidas = new Map<string, string>();
  for (const [slug, texto] of Object.entries(opcoes.fichas ?? { "obra-de-teste": FICHA }))
    saidas.set(`fichas/${slug}.yaml`, texto);
  if (opcoes.graus !== null) saidas.set("graus.yaml", opcoes.graus ?? GRAUS);
  for (const [nome, texto] of saidas) writeFileSync(path.join(pasta, nome), texto);
  const lockCaminho = path.join(pasta, "..", `${path.basename(pasta)}.lock.json`);
  temporarios.push(lockCaminho);
  const anterior = opcoes.anterior ? lerLockIa(opcoes.anterior) : null;
  const lock = { ...montarLock(saidas, anterior), ...opcoes.ajustes };
  writeFileSync(lockCaminho, textoDoLock(lock));
  return { pasta, lock: lockCaminho };
}

const lerIa = (p: Pacote) => lerLockIa(p.lock);
const rodar = async (p: Pacote) => {
  const linhas: string[] = [];
  const r = await carregarRevisadasIa({
    pasta: p.pasta,
    lock: p.lock,
    abrir: async () => {
      const c = new pg.Client({ connectionString: urlDoPapel("carga", { agrupada: false }) });
      await c.connect();
      return c;
    },
    escrever: (l) => linhas.push(l),
  });
  return { r, saida: linhas.join("\n") };
};

/**
 * Como `rodar`, mas com um GANCHO que roda DEPOIS de cada consulta do passo, no intervalo entre duas consultas dele: é assim que o
 * teste faz acontecer, no ponto exato, o que uma corrida real faria (um Admin verifica a ficha, outro build chega, outra carga mexe).
 */
const rodarComGancho = async (p: Pacote, gancho: (sql: string) => Promise<void>) => {
  const linhas: string[] = [];
  const r = await carregarRevisadasIa({
    pasta: p.pasta,
    lock: p.lock,
    abrir: async () => {
      const c = new pg.Client({ connectionString: urlDoPapel("carga", { agrupada: false }) });
      await c.connect();
      const original = c.query.bind(c) as (...a: unknown[]) => Promise<unknown>;
      (c as unknown as { query: unknown }).query = async (...a: unknown[]) => {
        const res = await original(...a);
        const sql = typeof a[0] === "string" ? a[0] : ((a[0] as { text?: string })?.text ?? "");
        await gancho(sql);
        return res;
      };
      return c;
    },
    escrever: (l) => linhas.push(l),
  });
  return { r, saida: linhas.join("\n") };
};
/** A consulta do passo que lê o estado das fichas ANTES da transação de carga (a decisão antiga era tomada com ela). */
const ehLeituraPrevia = (sql: string) =>
  sql.includes("ficha_verificada_por_humano") && !sql.includes("for update");

const contar = async (sql: string, params: unknown[] = []) =>
  Number(((await dono.query(sql, params)).rows[0] as { n: number }).n);

const evidencias = async () => ({
  verificacao: await contar("select count(*)::int as n from acervo.verificacao_ficha"),
  conferencia: await contar("select count(*)::int as n from acervo.conferencia_item"),
  aprovacao: await contar("select count(*)::int as n from acervo.aprovacao_afirmacao"),
  registro: await contar("select count(*)::int as n from admin.registro_verificacao"),
});

/** Zera tudo o que o passo grava, para cada teste partir do mesmo estado (o semeado fica). */
async function limpar() {
  await dono.query("delete from acervo.publicacao_ia_afirmacao");
  await dono.query("delete from acervo.aprovacao_afirmacao");
  await dono.query("delete from acervo.citacao");
  await dono.query("delete from acervo.proposta_grau");
  await dono.query("delete from admin.registro_verificacao");
  await dono.query("delete from acervo.ficha");
  await dono.query("delete from acervo.fonte where tipo_texto = 'ficha'");
}

beforeAll(async () => {
  if (emNeon()) return;
  const preparado = await criarBancoPreparado();
  banco = preparado.banco;
  ambiente = preparado.env;
  Object.assign(process.env, preparado.env);
  dono = new pg.Client({ connectionString: preparado.banco.url });
  await dono.connect();
  carga = new pg.Client({ connectionString: urlDoPapel("carga", { agrupada: false }) });
  await carga.connect();

  await dono.query(
    "insert into acervo.livro (numero, nome, abreviacao, capitulos) values (42, 'Lucas', 'Lc', 24) on conflict do nothing",
  );
  for (const v of [42002007, 42002008])
    await dono.query(
      "insert into acervo.versiculo (id, livro, capitulo, numero) values ($1, 42, 2, $2) on conflict do nothing",
      [v, v - 42002000],
    );
  const derivado = interpretarDerivado(
    JSON.parse(readFileSync(path.join(FIXTURES, "derivados", "josefo-antiguidades.json"), "utf8")),
    "josefo-antiguidades.json",
  );
  const f = await dono.query<{ id: string }>(
    `insert into acervo.fonte (nivel, titulo, slug, tipo_texto, idioma, licenca, origem_url, publicada)
     values ('primaria', 'Antiguidades (teste)', 'josefo-antiguidades', 'integral', 'en', 'dominio-publico',
             'https://exemplo.invalid/o', true) returning id`,
  );
  const fonteId = (f.rows[0] as { id: string }).id;
  await dono.query(
    "insert into acervo.fonte_secao (id, fonte_id, ordem, titulo, slug) values ('josefo-antiguidades/18', $1, 18, 'Livro 18', '18')",
    [fonteId],
  );
  const paragrafo = derivado.secoes[0]?.paragrafos[0];
  if (!paragrafo) throw new Error("fixture sem parágrafo");
  await dono.query(
    `insert into acervo.fonte_paragrafo (id, secao_id, ordem, texto, ref, idioma)
     values ('josefo-antiguidades/18.63', 'josefo-antiguidades/18', 1, $1, '18.63', 'en')`,
    [paragrafo.texto],
  );
  for (const [id, texto] of Object.entries(FRASES))
    await dono.query(
      "insert into acervo.afirmacao (id, texto, texto_hash, ordem) values ($1, $2, $3, 1)",
      [id, texto, sha(texto)],
    );
}, 180_000);

afterAll(async () => {
  for (const d of temporarios) rmSync(d, { recursive: true, force: true });
  if (emNeon()) return;
  for (const c of [carga, dono]) await c?.end().catch(() => {});
  await obterPool().end();
  if (banco) await removerBancoDeExecucao(banco.nome);
});

describe.skipIf(emNeon())("o passo carrega, marca, e é idempotente", () => {
  it("primeira carga marca a ficha e os três Graus; a segunda não muda nada; nenhuma verificação nem aprovação nasce", async () => {
    await limpar();
    const antes = await evidencias();
    const p = pacote();
    const { r, saida } = await rodar(p);
    expect(r.marcasDeFicha.marcadas).toBe(1);
    expect(r.fichas.inseridas).toBeGreaterThan(0);
    // a1, a2 e a3 têm Citação; a4 declara `sem_citacao` e fica sem marca.
    expect(r.graus.marcados).toBe(3);
    expect(r.graus.pulados).toBe(1);
    expect(r.conflitos).toEqual([]);
    expect(r.recusadas).toEqual([]);
    expect(await contar("select count(*)::int as n from acervo.publicacao_ia_ficha")).toBe(1);
    expect(await contar("select count(*)::int as n from acervo.publicacao_ia_afirmacao")).toBe(3);
    expect(saida).toContain("nenhuma ficha é marcada como verificada por este passo");
    expect(await evidencias()).toEqual(antes);
    // A ficha é rascunho no banco (nenhuma publicação cria a palavra "verificada").
    expect(
      await contar(
        "select count(*)::int as n from acervo.ficha where origem_do_rascunho is not null",
      ),
    ).toBe(1);

    // Idempotente: zero inseridos, zero atualizados, zero marcados.
    const segunda = await rodar(p);
    expect(segunda.r.fichas).toMatchObject({ inseridas: 0, atualizadas: 0, removidas: 0 });
    expect(segunda.r.marcasDeFicha).toMatchObject({ marcadas: 0, inalteradas: 1 });
    expect(segunda.r.propostas).toMatchObject({ inseridas: 0, atualizadas: 0, removidas: 0 });
    expect(segunda.r.graus).toMatchObject({ marcados: 0, inalterados: 3 });
    expect(await evidencias()).toEqual(antes);
  }, 120_000);

  it("nunca apaga: o que sai do conjunto fica no banco, ficha, proposta e marca", async () => {
    await limpar();
    await rodar(pacote());
    const semGraus = pacote({ graus: null });
    await rodar(semGraus);
    expect(await contar("select count(*)::int as n from acervo.ficha")).toBe(1);
    expect(await contar("select count(*)::int as n from acervo.proposta_grau")).toBe(4);
    expect(await contar("select count(*)::int as n from acervo.publicacao_ia_afirmacao")).toBe(3);
  }, 120_000);

  it("tira só a MARCA da ficha em `retiradas`, nunca a ficha; o Grau que dependia dela deixa de valer sozinho", async () => {
    await limpar();
    const v1 = pacote();
    await rodar(v1);
    expect(await contar("select count(*)::int as n from acervo.publicacao_ia_ficha")).toBe(1);
    const vale = () => contar("select acervo.publicacao_ia_vale('pc91-a2')::int as n");
    expect(await vale()).toBe(1);
    // A versão seguinte tira a ficha do conjunto e traz outra no lugar (um lock de verdade sempre tem arquivos).
    const p = pacote({
      fichas: { "outra-obra": FICHA.replace("obra-de-teste", "outra-obra") },
      graus: null,
      anterior: v1.lock,
      ajustes: { retiradas: ["obra-de-teste"] },
    });
    const { r } = await rodar(p);
    expect(r.marcasDeFicha.retiradas).toBe(1);
    const marcasDaRetirada = () =>
      contar(
        "select count(*)::int as n from acervo.publicacao_ia_ficha p join acervo.fonte o on o.id = p.ficha_id where o.slug = 'obra-de-teste'",
      );
    expect(await marcasDaRetirada()).toBe(0);
    // A ficha retirada continua no banco (e a que entrou no lugar também está lá).
    expect(await contar("select count(*)::int as n from acervo.ficha")).toBe(2);
    expect(await vale()).toBe(0);
  }, 120_000);
});

describe.skipIf(emNeon())("nunca leva o conteúdo para trás", () => {
  it("um build com revisão menor pula a ficha com aviso, sem tocar no banco, e sai 0", async () => {
    await limpar();
    const v1 = pacote();
    const mudada = FICHA.replace(
      "A obra de teste afirma",
      "A obra de teste, em outra revisão, afirma",
    );
    expect(mudada).not.toBe(FICHA);
    const v2 = pacote({ fichas: { "obra-de-teste": mudada }, anterior: v1.lock });
    expect(lerLockIa(v2.lock).arquivos["fichas/obra-de-teste.yaml"]?.revisao).toBe(2);
    await rodar(v2);
    const teseNova = (await dono.query("select tese_pt from acervo.ficha")).rows[0]
      .tese_pt as string;
    expect(teseNova).toContain("em outra revisão");

    // O build da versão anterior (revisão 1) chega depois: pula com aviso e não volta o texto.
    const { r, saida } = await rodar(v1);
    expect(saida).toContain(
      "aviso: ficha obra-de-teste: o banco já tem a revisão 2 e este build traz a 1",
    );
    expect(r.marcasDeFicha.puladasPorRevisao).toBeGreaterThanOrEqual(1);
    expect((await dono.query("select tese_pt from acervo.ficha")).rows[0].tese_pt).toBe(teseNova);
    expect(await contar("select revisao::int as n from acervo.publicacao_ia_ficha")).toBe(2);
  }, 120_000);
});

describe.skipIf(emNeon())("nunca sobrescreve a ficha que um Admin verificou", () => {
  it("conteúdo diferente: recusa com `conflito: ficha <slug>`, sem escrever, sem mudar a verificação; conteúdo igual passa", async () => {
    await limpar();
    const v1 = pacote({ graus: null });
    await rodar(v1);
    await verificarFichaParaTeste(ambiente, "obra-de-teste");
    const verificadas = () =>
      contar(
        "select count(*)::int as n from acervo.verificacao_ficha v join acervo.ficha f on f.fonte_id = v.ficha_id and f.conteudo_hash = v.ficha_hash",
      );
    expect(await verificadas()).toBe(1);

    // Controle positivo: o MESMO conteúdo não é conflito.
    const mesma = await rodar(v1);
    expect(mesma.r.conflitos).toEqual([]);

    const teseAntes = (await dono.query("select tese_pt from acervo.ficha")).rows[0]
      .tese_pt as string;
    const mudada = FICHA.replace("A obra de teste afirma", "A obra de teste, mudada, afirma");
    const v2 = pacote({ fichas: { "obra-de-teste": mudada }, graus: GRAUS, anterior: v1.lock });
    const { r, saida } = await rodar(v2);
    expect(r.conflitos).toEqual(["obra-de-teste"]);
    expect(saida).toContain("conflito: ficha obra-de-teste");
    expect((await dono.query("select tese_pt from acervo.ficha")).rows[0].tese_pt).toBe(teseAntes);
    expect(await verificadas()).toBe(1);
    // As propostas que citam a ficha em conflito ficam de fora (puladas); nenhuma marca de Grau nova nasce para elas.
    expect(r.propostas.puladasPorFicha).toBe(1);
    // A saída nunca traz texto da ficha nem justificativa.
    expect(saida).not.toContain("mudada");
    expect(saida).not.toContain(MARCADOR_PRIVADO);
  }, 120_000);
});

describe.skipIf(emNeon())(
  "corridas entre a leitura e a escrita (a decisão é tomada dentro da transação)",
  () => {
    const mudar = (f: string, de: string, para: string) => {
      const m = f.replace(de, para);
      expect(m).not.toBe(f);
      return m;
    };

    it("um Admin verifica a ficha DEPOIS de o passo ler que ela não estava verificada: a carga recusa (conflito), não escreve e a verificação continua valendo", async () => {
      await limpar();
      const v1 = pacote({ graus: null });
      await rodar(v1);
      const mudada = mudar(
        FICHA,
        "A obra de teste afirma",
        "A obra de teste, mudada na corrida, afirma",
      );
      const v2 = pacote({ fichas: { "obra-de-teste": mudada }, graus: null, anterior: v1.lock });
      const teseAntes = (await dono.query("select tese_pt from acervo.ficha")).rows[0]
        .tese_pt as string;
      let verificou = false;
      const { r, saida } = await rodarComGancho(v2, async (sql) => {
        if (!verificou && ehLeituraPrevia(sql)) {
          verificou = true;
          await verificarFichaParaTeste(ambiente, "obra-de-teste");
        }
      });
      expect(verificou).toBe(true);
      expect(r.conflitos).toEqual(["obra-de-teste"]);
      expect(saida).toContain("conflito: ficha obra-de-teste");
      expect((await dono.query("select tese_pt from acervo.ficha")).rows[0].tese_pt).toBe(
        teseAntes,
      );
      expect(
        await contar(
          "select count(*)::int as n from acervo.verificacao_ficha v join acervo.ficha f on f.fonte_id = v.ficha_id and f.conteudo_hash = v.ficha_hash",
        ),
      ).toBe(1);
      expect(saida).not.toContain("na corrida");
    }, 120_000);

    it("outro build, de revisão MAIOR, chega no meio: o build antigo não sobrescreve o conteúdo novo (pulada, com aviso) e a marca continua a nova", async () => {
      await limpar();
      const v1 = pacote({ graus: null });
      const mudada = mudar(
        FICHA,
        "A obra de teste afirma",
        "A obra de teste, em outra revisão, afirma",
      );
      const v2 = pacote({ fichas: { "obra-de-teste": mudada }, graus: null, anterior: v1.lock });
      let chegou = false;
      const { saida } = await rodarComGancho(v1, async (sql) => {
        if (!chegou && ehLeituraPrevia(sql)) {
          chegou = true;
          await rodar(v2);
        }
      });
      expect(chegou).toBe(true);
      expect((await dono.query("select tese_pt from acervo.ficha")).rows[0].tese_pt).toContain(
        "em outra revisão",
      );
      expect(await contar("select revisao::int as n from acervo.publicacao_ia_ficha")).toBe(2);
      expect(saida).toContain("passou a ter uma revisão maior durante a carga");
    }, 120_000);

    it("a marca da ficha é gravada NA MESMA transação que o conteúdo (nunca depois do commit), com o hash do arquivo", async () => {
      await limpar();
      const v1 = pacote({ graus: null });
      const vistas: string[] = [];
      let aberta = false;
      let marcouDentro: boolean | null = null;
      await rodarComGancho(v1, async (sql) => {
        const t = sql.trim().toLowerCase();
        if (t === "begin") aberta = true;
        if (t === "commit" || t === "rollback") aberta = false;
        if (sql.includes("publicar_ficha_revisada_por_ia")) marcouDentro = aberta;
        vistas.push(t.slice(0, 40));
      });
      expect(marcouDentro).toBe(true);
      expect(await contar("select count(*)::int as n from acervo.publicacao_ia_ficha")).toBe(1);
    }, 120_000);

    it("o Admin verifica a ficha enquanto a guarda ESPERA a trava da linha: o estado é lido DEPOIS da trava, em outro retrato, e a carga recusa", async () => {
      await limpar();
      const v1 = pacote({ graus: null });
      await rodar(v1);
      const mudada = mudar(
        FICHA,
        "A obra de teste afirma",
        "A obra de teste, mudada esperando a trava, afirma",
      );
      const v2 = pacote({ fichas: { "obra-de-teste": mudada }, graus: null, anterior: v1.lock });
      const teseAntes = (await dono.query("select tese_pt from acervo.ficha")).rows[0]
        .tese_pt as string;
      // Quem "verifica" segura a linha da ficha e, ainda com ela travada, grava a verificação do hash vigente (a evidência é inserida
      // direto, como dono, só aqui: o que importa é que ela se torne visível DEPOIS de a guarda ter começado a esperar).
      const verificador = new pg.Client({ connectionString: banco?.url });
      await verificador.connect();
      try {
        await verificador.query("begin");
        const f = (
          await verificador.query<{ fonte_id: string; conteudo_hash: string }>(
            `select f.fonte_id, f.conteudo_hash from acervo.ficha f join acervo.fonte o on o.id = f.fonte_id
              where o.slug = 'obra-de-teste' for update of f`,
          )
        ).rows[0] as { fonte_id: string; conteudo_hash: string };
        const rodando = rodar(v2);
        // Prova de que a guarda está de fato ESPERANDO por trava de linha antes de a verificação existir.
        let esperando = 0;
        for (let i = 0; i < 100 && esperando === 0; i++) {
          esperando = await contar(
            "select count(*)::int as n from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock' and pid <> pg_backend_pid()",
          );
          if (esperando === 0) await new Promise((r) => setTimeout(r, 100));
        }
        expect(esperando).toBeGreaterThan(0);
        await verificador.query(
          "insert into acervo.verificacao_ficha (ficha_id, ficha_hash) values ($1, $2)",
          [f.fonte_id, f.conteudo_hash],
        );
        await verificador.query("commit");
        const { r, saida } = await rodando;
        expect(r.conflitos).toEqual(["obra-de-teste"]);
        expect(saida).toContain("conflito: ficha obra-de-teste");
        expect((await dono.query("select tese_pt from acervo.ficha")).rows[0].tese_pt).toBe(
          teseAntes,
        );
        expect(saida).not.toContain("esperando a trava");
      } finally {
        await verificador.query("rollback").catch(() => {});
        await verificador.end().catch(() => {});
      }
    }, 120_000);

    it("dois builds de revisões diferentes ao mesmo tempo (fichas e Graus): quem chegar primeiro, o banco termina com a revisão MAIOR e o conteúdo dela", async () => {
      await limpar();
      const v1 = pacote();
      const fichaNova = mudar(
        FICHA,
        "A obra de teste afirma",
        "A obra de teste, na revisão maior, afirma",
      );
      const grausNovos = mudar(GRAUS, "justificativa: >-", "justificativa: >-\n    Revisão maior.");
      const v2 = pacote({
        fichas: { "obra-de-teste": fichaNova },
        graus: grausNovos,
        anterior: v1.lock,
      });
      // Os dois esperam na mesma trava consultiva das cargas; ao soltar, um entra primeiro e o outro depois (a ordem não é controlada).
      const trava = new pg.Client({ connectionString: banco?.url });
      await trava.connect();
      try {
        await trava.query("select pg_advisory_lock(hashtext('jnf-carga-acervo'))");
        const a = rodar(v1);
        const b = rodar(v2);
        await new Promise((r) => setTimeout(r, 1500));
        await trava.query("select pg_advisory_unlock(hashtext('jnf-carga-acervo'))");
        await Promise.all([a, b]);
      } finally {
        await trava.end().catch(() => {});
      }
      expect((await dono.query("select tese_pt from acervo.ficha")).rows[0].tese_pt).toContain(
        "na revisão maior",
      );
      expect(await contar("select revisao::int as n from acervo.publicacao_ia_ficha")).toBe(2);
      expect(
        await contar(
          "select count(*)::int as n from acervo.proposta_grau where justificativa like '%Revisão maior.%'",
        ),
      ).toBeGreaterThan(0);
      expect(
        await contar("select max(revisao)::int as n from acervo.publicacao_ia_afirmacao"),
      ).toBe(2);
    }, 120_000);

    it("retiradas: o build legítimo retira mesmo quando o arquivo de MAIOR revisão é justamente o que sai (a geração do lock não desce)", async () => {
      await limpar();
      const v1 = pacote({ graus: null });
      const outra = FICHA.replace("obra-de-teste", "outra-obra");
      const v2 = pacote({
        fichas: { "obra-de-teste": FICHA, "outra-obra": outra },
        graus: null,
        anterior: v1.lock,
      });
      await rodar(v2);
      expect(await contar("select max(revisao)::int as n from acervo.publicacao_ia_ficha")).toBe(2);
      // A versão 3 tira a ficha de MAIOR revisão e fica só com a de revisão menor: o maior número do lock cai, a geração não.
      const v3 = pacote({
        fichas: { "obra-de-teste": FICHA },
        graus: null,
        anterior: v2.lock,
        ajustes: { retiradas: ["outra-obra"] },
      });
      const lock3 = lerIa(v3);
      expect(Math.max(...Object.values(lock3.arquivos).map((a) => a.revisao))).toBeLessThan(
        lock3.geracao,
      );
      const { r } = await rodar(v3);
      expect(r.marcasDeFicha.retiradas).toBe(1);
    }, 120_000);

    it("retiradas: um build MAIS ANTIGO que o banco não retira nada (a ficha republicada por uma versão nova não perde a marca)", async () => {
      await limpar();
      const v1 = pacote({ graus: null });
      // A versão 2 tira a ficha do conjunto (retirada) e a versão 3 a traz de volta: a ficha que volta nasce com a revisão MAIOR que todas.
      const v2 = pacote({
        fichas: { "outra-obra": FICHA.replace("obra-de-teste", "outra-obra") },
        graus: null,
        anterior: v1.lock,
        ajustes: { retiradas: ["obra-de-teste"] },
      });
      const v3 = pacote({ graus: null, anterior: v2.lock, ajustes: { retiradas: [] } });
      expect(lerIa(v3).arquivos["fichas/obra-de-teste.yaml"]?.revisao).toBeGreaterThan(
        lerIa(v2).arquivos["fichas/outra-obra.yaml"]?.revisao ?? 0,
      );
      await rodar(v3);
      expect(await contar("select count(*)::int as n from acervo.publicacao_ia_ficha")).toBe(1);
      // O build da versão 2 (mais antiga que o banco) chega depois: NÃO retira a marca da ficha republicada.
      const { r, saida } = await rodar(v2);
      expect(saida).toContain("a carga não retirou nada");
      expect(r.marcasDeFicha.retiradas).toBe(0);
      expect(
        await contar(
          "select count(*)::int as n from acervo.publicacao_ia_ficha p join acervo.fonte o on o.id = p.ficha_id where o.slug = 'obra-de-teste'",
        ),
      ).toBe(1);
    }, 120_000);
  },
);

describe.skipIf(emNeon())("tetos, item que sai e erros", () => {
  it("teto de fichas: o lock com mais arquivos que o teto reprova sem conexão; o banco que já tem as marcas do teto recusa a ficha nova, sem escrever", async () => {
    await limpar();
    const outra = FICHA.replace("slug: obra-de-teste", "slug: obra-de-teste-dois");
    // Mais arquivos que o teto: reprova antes de qualquer conexão.
    const acima = pacote({
      fichas: { "obra-de-teste": FICHA, "obra-de-teste-dois": outra },
      graus: null,
      ajustes: { teto_fichas: 1 },
    });
    await expect(rodar(acima)).rejects.toThrow(/acima de teto_fichas \(limite 1, medido 2\)/);
    expect(await contar("select count(*)::int as n from acervo.ficha")).toBe(0);

    // O banco já tem 1 marca (o teto): a ficha nova de um build seguinte é recusada, com código 3 e sem escrever.
    await rodar(pacote({ graus: null, ajustes: { teto_fichas: 1 } }));
    const { r, saida } = await rodar(
      pacote({ fichas: { "obra-de-teste-dois": outra }, graus: null, ajustes: { teto_fichas: 1 } }),
    );
    expect(r.recusadas).toEqual(["obra-de-teste-dois"]);
    expect(saida).toContain("recusada: ficha obra-de-teste-dois");
    expect(await contar("select count(*)::int as n from acervo.ficha")).toBe(1);
    expect(await contar("select count(*)::int as n from acervo.publicacao_ia_ficha")).toBe(1);
  }, 120_000);

  it("ficha cujo item sai numa revisão nova: a Citação que o apontava é solta e a proposta nova grava o conjunto; proposta que ainda o cita falha ANTES de abrir conexão", async () => {
    await limpar();
    await rodar(pacote());
    expect(
      await contar(
        "select count(*)::int as n from acervo.citacao where ficha_item_id like 'obra-de-teste/trecho-%'",
      ),
    ).toBe(1);

    // Revisão nova SEM o trecho: o arquivo de Graus ainda cita `trecho-1` -> erro sem conexão e sem tocar no banco.
    const semTrecho = FICHA.replace(/\n {2}- tipo: trecho[\s\S]*$/, "\n");
    expect(semTrecho).not.toContain("tipo: trecho");
    const citaAinda = pacote({ fichas: { "obra-de-teste": semTrecho } });
    let conexoes = 0;
    await expect(
      carregarRevisadasIa({
        pasta: citaAinda.pasta,
        lock: citaAinda.lock,
        abrir: async () => {
          conexoes++;
          throw new Error("não deveria abrir");
        },
        escrever: () => {},
      }),
    ).rejects.toThrow(/o item obra-de-teste\/trecho-1 não existe no arquivo da ficha/);
    expect(conexoes).toBe(0);

    // Graus sem a Citação ao trecho: a carga solta a Citação velha, tira o item e grava o conjunto novo.
    const grausSemTrecho = GRAUS.replace(
      /\n {4}- alvo: ficha\n {6}ficha: obra-de-teste\n {6}item: trecho-1\n {6}pagina: xi-xii\n {6}trecho: invented test sentence/,
      "",
    );
    expect(grausSemTrecho).not.toBe(GRAUS);
    const v2 = pacote({ fichas: { "obra-de-teste": semTrecho }, graus: grausSemTrecho });
    const { r } = await rodar(v2);
    expect(r.fichas.removidas).toBe(1);
    expect(r.fichas.citacoesSoltas).toBe(1);
    expect(
      await contar(
        "select count(*)::int as n from acervo.ficha_item where id like 'obra-de-teste/trecho-%'",
      ),
    ).toBe(0);
    expect(
      await contar(
        "select count(*)::int as n from acervo.citacao where ficha_item_id like 'obra-de-teste/trecho-%'",
      ),
    ).toBe(0);
    // O Grau da Afirmação cujo conjunto mudou foi marcado de novo, para o conjunto novo.
    expect(await contar("select acervo.publicacao_ia_vale('pc91-a2')::int as n")).toBe(1);
  }, 180_000);

  it("lock com arquivo fora dele, bytes trocados ou fichas acima do teto reprova ANTES de qualquer conexão, e o erro não traz texto de ficha", async () => {
    const p = pacote();
    writeFileSync(path.join(p.pasta, "fichas", "obra-de-teste.yaml"), `${FICHA}\n# alterado\n`);
    let conexoes = 0;
    const erro = await carregarRevisadasIa({
      pasta: p.pasta,
      lock: p.lock,
      abrir: async () => {
        conexoes++;
        throw new Error("não deveria abrir");
      },
      escrever: () => {},
    }).catch((e: unknown) => e as Error);
    expect(erro).toBeInstanceOf(Error);
    expect((erro as Error).message).toMatch(/tamanho diferente do lock|sha256 diferente do lock/);
    expect((erro as Error).message).not.toContain("A obra de teste");
    expect(conexoes).toBe(0);
  });
});
