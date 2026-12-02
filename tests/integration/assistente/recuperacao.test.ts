import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import { afterAll, afterEach, beforeAll, describe, expect, inject, it, vi } from "vitest";
import { fabricarComAssistente } from "@/db/com-assistente";
import {
  fabricarRecuperar,
  lerTextoDosCandidatos,
  paraTrechosDoValidador,
  type TrechoRecuperado,
} from "@/modules/assistente/recuperacao";
import { validar } from "@/modules/assistente/validador-citacao";
import { urlDoPapel } from "../../../src/db/url";
import {
  type Conexoes,
  type IdsSemeados,
  MARCA_EN,
  MARCA_PT,
  semearAcervoDoAssistente,
} from "../../support/acervo-do-assistente";
import {
  type BancoDeExecucao,
  criarBancoPreparado,
  removerBancoDeExecucao,
} from "../../support/banco-local";

// `recuperar` (plano 03-62, T3.4, D-27, D-35, D-25, ASST-11): os trechos que o Assistente poderá citar, com a Citação JÁ RESOLVIDA do
// banco (Fonte, seção, idioma, Nível, rótulo de ficha e o `paragrafoId` que o validador exige). O texto sai por JUNÇÃO como
// `jnf_assistente`, sob a política de linha: o Assistente nunca lê além do que o Estudante lê, e nunca a ficha revisada por IA.
// Nenhuma chamada a modelo. Cria dado, então usa um banco descartável SÓ deste arquivo e não roda no Neon. Valor sintético.

const emNeon = () => inject("alvoBanco") === "neon";

const SENTINELA = "termosentinelaqzxw";
const LIMIAR = { cobertura: 0.75, minTokensCitados: 5, minTermos: 3 };

describe.skipIf(emNeon())(
  "recuperar: texto integral e ficha verificada, com a Citação do banco",
  () => {
    let banco: BancoDeExecucao | undefined;
    let env: Record<string, string>;
    let carga: pg.Client;
    let migra: pg.Client;
    let poolAssistente: pg.Pool;
    let poolApp: pg.Pool;
    let ids: IdsSemeados;
    let recuperar: ReturnType<typeof fabricarRecuperar>;
    const logs = {
      erro: vi.spyOn(console, "error").mockImplementation(() => {}),
      aviso: vi.spyOn(console, "warn").mockImplementation(() => {}),
      info: vi.spyOn(console, "info").mockImplementation(() => {}),
      log: vi.spyOn(console, "log").mockImplementation(() => {}),
      debug: vi.spyOn(console, "debug").mockImplementation(() => {}),
    };
    const tudoQueFoiLogado = () =>
      JSON.stringify(Object.values(logs).flatMap((espiao) => espiao.mock.calls));

    const conectar = async (papel: "carga" | "migra"): Promise<pg.Client> => {
      const c = new pg.Client({ connectionString: urlDoPapel(papel, { agrupada: false }, env) });
      await c.connect();
      return c;
    };
    const porta = (pool: pg.Pool) =>
      fabricarComAssistente(
        () => drizzle(pool),
        async () => undefined,
      );
    const idsDe = (ts: TrechoRecuperado[]) => ts.map((t) => t.paragrafoId);

    beforeAll(async () => {
      const preparado = await criarBancoPreparado();
      banco = preparado.banco;
      env = preparado.env;
      carga = await conectar("carga");
      migra = await conectar("migra");
      const conexoes: Conexoes = { carga, migra };
      ids = await semearAcervoDoAssistente(conexoes);
      // Um parágrafo com marcação de HTML e outro com acento, numa Fonte publicada à parte (controle do "só texto").
      const f = await carga.query<{ id: string }>(
        `insert into acervo.fonte (slug, titulo, nivel, tipo_texto, idioma, licenca, origem_url, origem_nome, publicada)
       values ('integral-com-marcacao', 'Obra com marcação', 'confessional', 'integral', 'en', 'dominio-publico', 'https://exemplo.invalid/m', 'Origem de Teste', true)
       returning id`,
      );
      await carga.query(
        `insert into acervo.fonte_secao (id, fonte_id, slug, ordem, titulo, resumo_pt, palavras_chave_pt)
       values ('integral-com-marcacao/s1', $1, 's1', 1, 'Seção marcada', 'Resumo da seção marcada.', array['alfaiate', 'carpinteiro'])`,
        [(f.rows[0] as { id: string }).id],
      );
      await carga.query(
        `insert into acervo.fonte_paragrafo (id, secao_id, ordem, ref, idioma, texto)
       values ('integral-com-marcacao/s1/p1', 'integral-com-marcacao/s1', 1, '1.1', 'en',
               'Before <script>alert(1)</script> the <mark>carpenter</mark> spoke & left <b>quietly</b>. marcadortagenspec')`,
      );
      poolAssistente = new pg.Pool({
        connectionString: urlDoPapel("assistente", { agrupada: false }, env),
        max: 4,
      });
      // O banco descartável é apagado no fim com `force` e `pool.end()` não espera o socket fechar: uma conexão ociosa pode receber o
      // corte (57P01) depois de tudo verde, e o pool a repassa como evento `error` que, sem ouvinte, derruba o processo de teste.
      poolAssistente.on("error", () => {});
      poolApp = new pg.Pool({
        connectionString: urlDoPapel("app", { agrupada: false }, env),
        max: 2,
      });
      // O banco descartável é apagado no fim com `force` e `pool.end()` não espera o socket fechar: uma conexão ociosa pode receber o
      // corte (57P01) depois de tudo verde, e o pool a repassa como evento `error` que, sem ouvinte, derruba o processo de teste.
      poolApp.on("error", () => {});
      recuperar = fabricarRecuperar(porta(poolAssistente));
    }, 120_000);

    afterEach(() => {
      for (const espiao of Object.values(logs)) espiao.mockClear();
    });

    afterAll(async () => {
      for (const espiao of Object.values(logs)) espiao.mockRestore();
      await poolAssistente?.end().catch(() => {});
      await poolApp?.end().catch(() => {});
      await carga?.end().catch(() => {});
      await migra?.end().catch(() => {});
      if (banco) await removerBancoDeExecucao(banco.nome);
    });

    it("controle positivo: a Fonte publicada volta com a Citação resolvida do banco", async () => {
      const ts = await recuperar({ consultaPt: "", consultaEn: MARCA_EN, limite: 50 });
      expect(ts.length).toBe(5);
      const primeiro = ts.find((t) => t.paragrafoId === "integral-publicada-a/s1/p1");
      expect(primeiro).toEqual({
        n: expect.any(Number),
        paragrafoId: "integral-publicada-a/s1/p1",
        fonteSlug: "integral-publicada-a",
        fonteTitulo: "Texto integral-publicada-a",
        secaoId: "integral-publicada-a/s1",
        idioma: "en",
        nivel: "primaria",
        tipo: "paragrafo",
        rotuloDeFicha: null,
        texto: expect.stringContaining(MARCA_EN),
        apoioPt: expect.stringContaining(MARCA_PT),
      });
      // n de 1 em diante, na ordem de relevância, sem lacuna nem repetição.
      expect(ts.map((t) => t.n)).toEqual(ts.map((_, i) => i + 1));
      expect(new Set(idsDe(ts)).size).toBe(ts.length);
    });

    it("o texto é o PARÁGRAFO, nunca o resumo: o resumo só vai em apoioPt", async () => {
      const ts = await recuperar({ consultaPt: MARCA_PT, consultaEn: "", limite: 50 });
      const paragrafos = ts.filter((t) => t.tipo === "paragrafo");
      // A seção achada pelo resumo em português entrega o seu primeiro parágrafo (em inglês), e o resumo vai à parte.
      expect(paragrafos.map((t) => t.paragrafoId).sort()).toEqual([
        "integral-publicada-a/s1/p1",
        "integral-publicada-a/s2/p1",
        "integral-publicada-b/s1/p1",
      ]);
      for (const t of paragrafos) {
        expect(t.texto.startsWith("Texto em inglês:")).toBe(true);
        expect(t.idioma).toBe("en");
        expect(t.apoioPt).toContain(MARCA_PT);
        expect(t.texto).not.toContain(MARCA_PT);
      }
    });

    it("achar a seção e achar o parágrafo da mesma seção não repete o trecho", async () => {
      const ts = await recuperar({ consultaPt: MARCA_PT, consultaEn: MARCA_EN, limite: 50 });
      expect(new Set(idsDe(ts)).size).toBe(ts.length);
      // 5 parágrafos (achados pelo texto em inglês, 3 deles também pelo resumo) + 2 teses + 2 itens de ficha.
      expect(ts.filter((t) => t.tipo === "paragrafo")).toHaveLength(5);
      expect(ts.filter((t) => t.tipo === "ficha")).toHaveLength(2);
      expect(ts.filter((t) => t.tipo === "ficha-item")).toHaveLength(2);
    });

    it("a ficha verificada volta com o rótulo 'verificada', em português e no Nível da obra", async () => {
      const ts = await recuperar({ consultaPt: MARCA_PT, consultaEn: "", limite: 50 });
      const fichas = ts.filter((t) => t.tipo !== "paragrafo");
      expect(fichas).toHaveLength(4);
      for (const t of fichas) {
        expect(t.rotuloDeFicha).toBe("verificada");
        expect(t.nivel).toBe("academica");
        expect(t.idioma).toBe("pt");
        expect(t.secaoId).toBeNull();
        expect(t.texto).toContain(MARCA_PT);
        expect(t.fonteSlug).toMatch(/^ficha-verificada-[ab]$/);
        expect(t.fonteTitulo).toMatch(/^Obra ficha-verificada-[ab]$/);
      }
      expect(
        fichas
          .filter((t) => t.tipo === "ficha-item")
          .every((t) => /argumento-1$/.test(t.paragrafoId)),
      ).toBe(true);
      // A tese é identificada pela Fonte da ficha.
      const teses = fichas.filter((t) => t.tipo === "ficha").map((t) => t.paragrafoId);
      expect(teses.sort()).toEqual([...ids.fichaVerificada].sort());
    });

    it("NUNCA volta ficha revisada por IA, ficha em rascunho ou com verificação velha, Fonte não publicada, nem o que só uma Citação não aprovada aponta", async () => {
      const ts = await recuperar({
        consultaPt: `${MARCA_PT} or zangarilho or mirabolante or pindaiba or xexelento or bajulador or quebranto`,
        consultaEn: `${MARCA_EN} or quixotic or zephyr or lugubrious or sesquipedalian or nefarious or pernicious`,
        limite: 50,
      });
      expect(ts.length).toBeGreaterThan(0);
      const proibidos = [
        ids.integralNaoPublicada,
        ids.fichaRascunho,
        ids.fichaRevisadaPorIa,
        ids.fichaVerificacaoVelha,
        ...ids.paragrafosCitadosSemAprovacao,
        ...ids.itensCitadosSemAprovacao,
      ];
      for (const t of ts) {
        for (const p of proibidos) expect(t.paragrafoId).not.toBe(p);
        expect(t.fonteSlug).not.toMatch(/nao-publicada|rascunho|revisada-por-ia|verificacao-velha/);
      }
    });

    it("o texto passa por junção sob a política de linha: o que ela esconde some, mesmo que o identificador chegue", async () => {
      const idRevisadaPorIa = ids.fichaRevisadaPorIa;
      const lidos = await porta(poolAssistente)((tx) =>
        lerTextoDosCandidatos(tx, [
          // Fonte NÃO publicada: seção e parágrafo.
          {
            tipo: "secao",
            fonteId: ids.integralNaoPublicada,
            secaoId: "integral-nao-publicada/s1",
            paragrafoId: null,
            itemId: null,
          },
          {
            tipo: "paragrafo",
            fonteId: ids.integralNaoPublicada,
            secaoId: "integral-nao-publicada/s1",
            paragrafoId: "integral-nao-publicada/s1/p1",
            itemId: null,
          },
          // Ficha em rascunho, revisada por IA e com verificação velha.
          {
            tipo: "ficha",
            fonteId: ids.fichaRascunho,
            secaoId: null,
            paragrafoId: null,
            itemId: null,
          },
          {
            tipo: "ficha-item",
            fonteId: ids.fichaRascunho,
            secaoId: null,
            paragrafoId: null,
            itemId: "ficha-rascunho/argumento-1",
          },
          {
            tipo: "ficha",
            fonteId: idRevisadaPorIa,
            secaoId: null,
            paragrafoId: null,
            itemId: null,
          },
          {
            tipo: "ficha-item",
            fonteId: idRevisadaPorIa,
            secaoId: null,
            paragrafoId: null,
            itemId: "ficha-revisada-por-ia/argumento-1",
          },
          {
            tipo: "ficha",
            fonteId: ids.fichaVerificacaoVelha,
            secaoId: null,
            paragrafoId: null,
            itemId: null,
          },
          {
            tipo: "ficha-item",
            fonteId: ids.fichaVerificacaoVelha,
            secaoId: null,
            paragrafoId: null,
            itemId: "ficha-verificacao-velha/argumento-1",
          },
        ]),
      );
      expect(lidos).toEqual([]);
      // Controle positivo do mesmo caminho: o que é visível volta.
      const visiveis = await porta(poolAssistente)((tx) =>
        lerTextoDosCandidatos(tx, [
          {
            tipo: "paragrafo",
            fonteId: ids.integralPublicada[0] as string,
            secaoId: "integral-publicada-a/s1",
            paragrafoId: "integral-publicada-a/s1/p2",
            itemId: null,
          },
        ]),
      );
      expect(visiveis.map((t) => t.paragrafoId)).toEqual(["integral-publicada-a/s1/p2"]);
    });

    it("texto com marcação volta como TEXTO, byte a byte: nenhum realce, nenhum escape, nenhum HTML", async () => {
      const ts = await recuperar({ consultaPt: "", consultaEn: "carpenter", limite: 10 });
      const t = ts.find((x) => x.paragrafoId === "integral-com-marcacao/s1/p1");
      expect(t).toBeDefined();
      expect(t?.texto).toBe(
        "Before <script>alert(1)</script> the <mark>carpenter</mark> spoke & left <b>quietly</b>. marcadortagenspec",
      );
      expect(t?.nivel).toBe("confessional");
      expect(t?.apoioPt).toBe("Resumo da seção marcada.\nPalavras-chave: alfaiate, carpinteiro");
      expect(typeof t?.texto).toBe("string");
    });

    it("consulta vazia, só de espaço ou sem acerto devolve lista vazia, sem erro", async () => {
      expect(await recuperar({ consultaPt: "", consultaEn: "" })).toEqual([]);
      expect(await recuperar({ consultaPt: "   ", consultaEn: "\n" })).toEqual([]);
      expect(await recuperar({ consultaPt: SENTINELA, consultaEn: SENTINELA })).toEqual([]);
      expect(await recuperar({ consultaPt: "\u0000", consultaEn: "\u0000" })).toEqual([]);
    });

    it("o limite é respeitado e cortado em 50", async () => {
      const dois = await recuperar({ consultaPt: MARCA_PT, consultaEn: MARCA_EN, limite: 2 });
      expect(dois).toHaveLength(2);
      expect(dois.map((t) => t.n)).toEqual([1, 2]);
      expect(await recuperar({ consultaPt: MARCA_PT, consultaEn: MARCA_EN, limite: 0 })).toEqual(
        [],
      );
      const muitos = await recuperar({ consultaPt: MARCA_PT, consultaEn: MARCA_EN, limite: 1000 });
      expect(muitos.length).toBeLessThanOrEqual(50);
      const padrao = await recuperar({ consultaPt: MARCA_PT, consultaEn: MARCA_EN });
      expect(padrao.length).toBeGreaterThan(0);
    });

    it("a saída casa com o validador do plano 55: o mapa tem só o que ele exige, e o trecho sustenta a afirmação", async () => {
      const ts = await recuperar({ consultaPt: "", consultaEn: MARCA_EN, limite: 50 });
      const mapa = paraTrechosDoValidador(ts);
      expect(mapa.size).toBe(ts.length);
      for (const t of ts) {
        expect(mapa.get(t.n)).toEqual({
          n: t.n,
          paragrafoId: t.paragrafoId,
          idioma: t.idioma,
          texto: t.texto,
          apoioPt: t.apoioPt,
        });
        // Sem título, sem URL e sem Nível no tipo do validador.
        expect(Object.keys(mapa.get(t.n) as object).sort()).toEqual(
          ["apoioPt", "idioma", "n", "paragrafoId", "texto"].sort(),
        );
      }
      // Ponta a ponta com o validador (função pura). O texto de Fonte em inglês só se sustenta por citação literal longa, que o
      // semeado não tem; o item de ficha é em português e se sustenta pela própria sentença.
      const comFicha = await recuperar({ consultaPt: MARCA_PT, consultaEn: "", limite: 50 });
      const item = comFicha.find((t) => t.tipo === "ficha-item") as TrechoRecuperado;
      const mapaFicha = paraTrechosDoValidador(comFicha);
      expect(
        validar(
          { texto: `${item.texto} [${item.n}]`, marcadores: [item.n], citado: [] },
          mapaFicha,
          LIMIAR,
        ),
      ).toEqual({ aceita: true, trechosUsados: [item.n] });
      // Controles negativos: marcador que a recuperação não deu, e afirmação que o trecho não diz.
      expect(
        validar(
          {
            texto: `${item.texto} [${comFicha.length + 1}]`,
            marcadores: [comFicha.length + 1],
            citado: [],
          },
          mapaFicha,
          LIMIAR,
        ),
      ).toEqual({ aceita: false, motivo: "marcador_inexistente" });
      expect(
        validar(
          {
            texto: `Pilatos lavou as mãos diante da multidão reunida [${item.n}]`,
            marcadores: [item.n],
            citado: [],
          },
          mapaFicha,
          LIMIAR,
        ),
      ).toEqual({ aceita: false, motivo: "nao_sustenta" });
    });

    it("a consulta não é registrada: nem no sucesso, nem na falha do banco", async () => {
      await recuperar({ consultaPt: SENTINELA, consultaEn: `${SENTINELA} sentinelaen` });
      expect(tudoQueFoiLogado()).not.toContain(SENTINELA);

      // Falha de banco REAL: o papel do aplicativo não executa a função (42501), e o erro do driver carrega os parâmetros.
      const falha = fabricarRecuperar(porta(poolApp));
      let erro: unknown;
      try {
        await falha({ consultaPt: SENTINELA, consultaEn: `${SENTINELA} sentinelaen` });
      } catch (e) {
        erro = e;
      }
      expect(erro).toBeInstanceOf(Error);
      const e = erro as Error & { cause?: unknown };
      const visivel = JSON.stringify({
        nome: e.name,
        mensagem: e.message,
        pilha: e.stack,
        causa: e.cause === undefined ? null : String(e.cause),
        campos: Object.entries(e),
      });
      expect(visivel).not.toContain(SENTINELA);
      expect(e.cause).toBeUndefined();
      // O registro, quando existe, é só o contexto, o código e a classe do erro.
      expect(tudoQueFoiLogado()).not.toContain(SENTINELA);
      expect(tudoQueFoiLogado()).not.toContain("sentinelaen");
      // Controle positivo: o espião enxerga o registro do erro (se não visse, o teste acima não provaria nada).
      expect(logs.erro).toHaveBeenCalledTimes(1);
      expect(JSON.parse(String(logs.erro.mock.calls[0]?.[0]))).toMatchObject({
        contexto: "assistente-recuperar",
        codigo: "42501",
      });
    });

    it("a consulta não vai a tabela: nenhuma linha do banco guarda o termo", async () => {
      await recuperar({ consultaPt: SENTINELA, consultaEn: SENTINELA });
      const tabelas = await migra.query<{ s: string; t: string }>(
        `select n.nspname as s, c.relname as t from pg_class c join pg_namespace n on n.oid = c.relnamespace
        where c.relkind = 'r' and n.nspname in ('acervo', 'privado', 'admin', 'public')`,
      );
      for (const { s, t } of tabelas.rows) {
        const r = await migra.query<{ achou: boolean }>(
          `select exists (select 1 from ${s}.${t} x where x::text like $1) as achou`,
          [`%${SENTINELA}%`],
        );
        expect(r.rows[0]?.achou, `${s}.${t} guarda o termo`).toBe(false);
      }
    });
  },
);
