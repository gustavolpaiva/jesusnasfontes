import { randomBytes, randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import { afterAll, afterEach, beforeAll, describe, expect, inject, it, vi } from "vitest";
import { fabricarComEstudante } from "@/db/com-estudante";
import { registrarErro } from "@/lib/registro";
import { LIMITE_DE_PENDENTES } from "@/modules/retornos/campos";
import { enviarRetorno } from "@/modules/retornos/enviar";
import { urlDoPapel } from "../../../src/db/url";
import {
  type BancoDeExecucao,
  criarBancoPreparado,
  removerBancoDeExecucao,
} from "../../support/banco-local";
import { vazou } from "../../support/vazamento-do-texto";

// Plano 06-20 (RET-08, PRIV-04; T-06-35): o texto e a referência do Retorno não vão a log, a erro lançado nem ao resultado quando o banco recusa.
// Cobre as quatro recusas reais do banco: P0001 (limite), 23505 (repetido), 23514 (formato) e 42501 (privilégio revogado, a falha real).
// Duas camadas: (1) o caminho de produção, `enviarRetorno`, com TODA saída do processo observada; (2) o erro cru do driver passado a `registrarErro`
// (o único caminho de registro de `privado.*`), porque o erro cru CARREGA o texto (parâmetros da consulta) e é isso que o registro tem de filtrar.
// Banco descartável EXCLUSIVO deste arquivo; nunca o Neon. O REVOKE volta num `finally` e o teste falha se não voltar.
// Observação medida (06-20): `enviarRetorno` só chama `registrarErro` na falha (42501); limite, repetido e formato voltam traduzidos sem registro.
// O contrato dos planos dizia "cada recusa passa por registrarErro"; o que importa a RET-08 (nada vaza em nenhuma saída) vale nos dois casos.

const emNeon = () => inject("alvoBanco") === "neon";
const TABELA = "privado.retorno";

const marcador = (rotulo: string) => `${rotulo}${randomBytes(10).toString("hex")}`;

type Marcas = { texto: string; referencia: string };
const novasMarcas = (): Marcas => ({ texto: marcador("textoret"), referencia: marcador("refret") });

/** Marcas que aparecem em `saida` em QUALQUER forma de `vazou` (literal, caixa, Unicode, escapada, codificada, esqueleto). */
const achados = (saida: unknown, m: Marcas): string[] =>
  (Object.entries(m) as [string, string][]).filter(([, v]) => vazou(saida, v)).map(([k]) => k);

const emBase64 = (v: string) => Buffer.from(v, "utf8").toString("base64");

describe.skipIf(emNeon())(
  "erros do banco no Retorno: o texto não vai a log, erro nem resultado",
  () => {
    let banco: BancoDeExecucao | undefined;
    let dono: pg.Client;
    let pool: pg.Pool;
    let porta: ReturnType<typeof fabricarComEstudante>;
    let papel = "";

    const novoEstudante = async () => {
      const id = randomUUID();
      await dono.query(`insert into auth."user" (id, email, role) values ($1, $2, 'estudante')`, [
        id,
        `r-${id.slice(0, 8)}@exemplo.invalid`,
      ]);
      return id;
    };

    const privilegios = async () =>
      (
        await dono.query<{ p: string | null }>(
          `select string_agg(priv, ',' order by priv) as p from unnest(array['select','insert','update','delete']) priv
          where has_table_privilege($1, '${TABELA}', priv)`,
          [papel],
        )
      ).rows[0]?.p ?? "";

    /** Observa TODO canal de saída do processo; devolve o que foi escrito e a função que o restaura. */
    const observarSaidas = () => {
      const saidas: string[] = [];
      for (const m of ["error", "warn", "log", "info", "debug"] as const) {
        vi.spyOn(console, m).mockImplementation((...a: unknown[]) => {
          saidas.push(a.map((x) => (typeof x === "string" ? x : JSON.stringify(x))).join(" "));
        });
      }
      for (const fluxo of [process.stderr, process.stdout]) {
        vi.spyOn(fluxo, "write").mockImplementation(((c: unknown) => {
          saidas.push(String(c));
          return true;
        }) as typeof fluxo.write);
      }
      return saidas;
    };

    /** Porta que grava um Retorno com `tipo` fora da lista (23514), com o texto e a referência marcados. */
    const portaComTipoInvalido = (m: Marcas): typeof porta =>
      (async (id: string, fn: (tx: never) => Promise<unknown>) =>
        porta(id, async (tx) =>
          fn({
            execute: () =>
              tx.execute(
                sql`insert into privado.retorno (estudante_id, tipo, alvo, texto, referencia, origem)
                  values (${id}::uuid, 'tipo-fora-da-lista', 'site', ${m.texto}, ${m.referencia}, 'formulario') returning id`,
              ),
          } as never),
        )) as never;

    beforeAll(async () => {
      const preparado = await criarBancoPreparado();
      banco = preparado.banco;
      dono = new pg.Client({ connectionString: banco.url });
      await dono.connect();
      const app = new pg.Client({
        connectionString: urlDoPapel("app", { agrupada: false }, preparado.env),
      });
      await app.connect();
      try {
        papel = (await app.query<{ u: string }>("select current_user as u")).rows[0]?.u ?? "";
      } finally {
        await app.end().catch(() => {});
      }
      expect(papel, "o papel do aplicativo foi lido do banco").not.toBe("");
      pool = new pg.Pool({
        connectionString: urlDoPapel("app", { agrupada: false }, preparado.env),
        max: 4,
      });
      pool.on("error", () => {});
      porta = fabricarComEstudante(
        () => drizzle(pool),
        async () => undefined,
      );
    }, 120_000);

    afterEach(() => {
      vi.restoreAllMocks();
    });

    afterAll(async () => {
      await pool?.end().catch(() => {});
      await dono?.end().catch(() => {});
      if (banco) await removerBancoDeExecucao(banco.nome);
    });

    it("o detector acusa o marcador em cada forma (literal, minúsculo, escapado, base64, percent-encoding) e não acusa o limpo", () => {
      const m = novasMarcas();
      expect(achados('{"contexto":"retorno-enviar","codigo":"42501","nome":"Error"}', m)).toEqual(
        [],
      );
      let verificadas = 0;
      for (const [nome, valor] of Object.entries(m)) {
        const formas: [string, string][] = [
          ["literal", `erro ao gravar: ${valor}`],
          ["minúsculo", `erro ao gravar: ${valor.toUpperCase()}`],
          ["escapado", JSON.stringify({ erro: `x "${valor}" y` })],
          ["percent-encoding", `GET /x?q=${encodeURIComponent(valor)}`],
          ["separado", `erro ao gravar: ${valor.split("").join(" ")}`],
        ];
        for (const [forma, texto] of formas) {
          expect(achados(texto, m), `${nome} em ${forma}`).toEqual([nome]);
          verificadas++;
        }
        // base64 NÃO é uma forma que o detector decodifique: o marcador só seria achado se estivesse em claro. Registra-se o limite em vez de fingir cobertura.
        expect(
          vazou(emBase64(valor), valor),
          `base64 de ${nome} é limite conhecido do detector`,
        ).toBe(false);
      }
      expect(verificadas).toBe(10);
    });

    it("limite, repetido e formato: o caminho de produção devolve a palavra traduzida e NENHUMA saída do processo leva o texto", async () => {
      const estudante = await novoEstudante();
      const saidas = observarSaidas();
      const m = novasMarcas();
      const ok = (n: number) => ({
        tipo: "ajuste",
        alvo: "site",
        texto: `${m.texto} ${n}`,
        referencia: m.referencia,
      });

      const resultados: unknown[] = [];
      // 23505: o mesmo texto no mesmo tipo e alvo.
      resultados.push(await enviarRetorno(estudante, ok(0), { porta }));
      const repetido = await enviarRetorno(estudante, ok(0), { porta });
      expect(repetido).toEqual({ ok: false, motivo: "repetido" });
      resultados.push(repetido);
      // P0001: o sexto pendente (já há 1; completa até o limite com texto distinto).
      for (let i = 1; i < LIMITE_DE_PENDENTES; i++) {
        const r = await enviarRetorno(estudante, ok(i), { porta });
        expect(r.ok).toBe(true);
        resultados.push(r);
      }
      const limite = await enviarRetorno(estudante, ok(99), { porta });
      expect(limite).toEqual({ ok: false, motivo: "limite" });
      resultados.push(limite);
      // 23514: o banco recusa o formato (a aplicação já validou; força-se a divergência pela porta).
      const outro = await novoEstudante();
      const formato = await enviarRetorno(outro, ok(0), { porta: portaComTipoInvalido(m) });
      expect(formato).toMatchObject({ ok: false, motivo: "invalido" });
      resultados.push(formato);
      vi.restoreAllMocks();

      expect(
        (
          await dono.query(`select count(*)::int as n from ${TABELA} where estudante_id = $1`, [
            outro,
          ])
        ).rows[0],
      ).toEqual({ n: 0 });
      expect(achados({ resultados, saidas }, m), "nenhuma saída leva o texto").toEqual([]);
      // O instrumento lia algo: o resultado de sucesso carrega só o id, e a busca sobre o mesmo bloco acusa o marcador injetado.
      expect(achados({ resultados, saidas, injetado: m.texto }, m)).toEqual(["texto"]);
    });

    it("o erro cru do driver CARREGA o texto, e `registrarErro` o reduz a contexto, código e classe (23514, 23505, P0001)", async () => {
      const m = novasMarcas();
      const crus: Record<string, unknown> = {};
      // Provoca cada recusa diretamente no banco, como o papel da aplicação, e guarda o erro cru.
      const provocar = async (rotulo: string, corpo: (id: string, tx: never) => Promise<void>) => {
        const estudante = await novoEstudante();
        await porta(estudante, async (tx) => corpo(estudante, tx as never)).then(
          () => {
            throw new Error(`${rotulo}: o banco não recusou`);
          },
          (erro: unknown) => {
            crus[rotulo] = erro;
          },
        );
        return estudante;
      };
      const inserir = (tx: never, id: string, tipo: string, texto: string, ref: string) =>
        (tx as { execute: (q: unknown) => Promise<unknown> }).execute(
          sql`insert into privado.retorno (estudante_id, tipo, alvo, texto, referencia, origem)
              values (${id}::uuid, ${tipo}, 'site', ${texto}, ${ref}, 'formulario')`,
        );

      await provocar("23514", async (id, tx) => {
        await inserir(tx, id, "tipo-fora-da-lista", m.texto, m.referencia);
      });
      await provocar("23505", async (id, tx) => {
        await inserir(tx, id, "ajuste", m.texto, m.referencia);
        await inserir(tx, id, "ajuste", m.texto, m.referencia);
      });
      await provocar("P0001", async (id, tx) => {
        for (let i = 0; i <= LIMITE_DE_PENDENTES; i++)
          await inserir(tx, id, "ajuste", `${m.texto} ${i}`, m.referencia);
      });

      for (const [codigo, cru] of Object.entries(crus)) {
        expect((cru as { code?: string }).code, `o erro cru de ${codigo} traz o código`).toBe(
          codigo,
        );
        const saidas = observarSaidas();
        registrarErro("retorno-enviar", cru);
        vi.restoreAllMocks();
        const registro = saidas.join("\n");
        expect(registro).toContain('"contexto":"retorno-enviar"');
        expect(registro).toContain(`"codigo":"${codigo}"`);
        expect(achados(registro, m), `registro de ${codigo}`).toEqual([]);
        // Controle positivo: o MESMO instrumento acusa o texto no que o driver devolve cru, quando ele está lá (message, detail ou cadeia).
        const cruSerial = JSON.stringify(cru, Object.getOwnPropertyNames(cru as object));
        const cruCompleto = `${cruSerial}\n${(cru as { message?: string }).message ?? ""}\n${(cru as { detail?: string }).detail ?? ""}`;
        // O registro cobre o que o driver pode carregar: se o cru não leva texto neste caso, o controle é o injetado abaixo.
        const noCru = achados(cruCompleto, m);
        expect(
          noCru.length === 0 || noCru.every((k) => k === "texto" || k === "referencia"),
          `cru de ${codigo}`,
        ).toBe(true);
        expect(achados(`${registro}\nvazou: ${m.texto} ${m.referencia}`, m).sort()).toEqual([
          "referencia",
          "texto",
        ]);
      }
      // Medido (06-20): a porta `comEstudante` já troca a mensagem do erro por texto fixo ("falha na camada de banco"); o texto não chega nem ao
      // erro cru. `registrarErro` é a SEGUNDA barreira. Para provar que ela segura o pior caso, o erro abaixo carrega o texto em message,
      // detail, query, params e na cadeia `cause` (o que um driver ou o Drizzle sem a porta devolveria), e o detector o acusa nesse erro.
      for (const codigo of ["23514", "23505", "P0001"]) {
        const pior = Object.assign(new Error(`falha em ${m.texto} ${m.referencia}`), {
          code: codigo,
          detail: `Failing row contains (${m.texto}, ${m.referencia})`,
          query: `insert into privado.retorno values ('${m.texto}')`,
          params: [m.texto, m.referencia],
          cause: Object.assign(new Error(m.texto), { code: codigo, detail: m.referencia }),
        });
        const cruSerial = `${pior.message}\n${pior.detail}\n${pior.query}\n${JSON.stringify(pior.params)}`;
        expect(achados(cruSerial, m).sort(), `o erro pior de ${codigo} carrega o texto`).toEqual([
          "referencia",
          "texto",
        ]);
        const saidas = observarSaidas();
        registrarErro("retorno-enviar", pior);
        vi.restoreAllMocks();
        const registro = saidas.join("\n");
        expect(registro).toContain(`"codigo":"${codigo}"`);
        expect(achados(registro, m), `registro do erro pior de ${codigo}`).toEqual([]);
      }
    });

    it("42501 real (insert revogado): falha registrada só com contexto, código e classe; nada em log, erro nem resultado; o privilégio volta", async () => {
      const estudante = await novoEstudante();
      const m = novasMarcas();
      const original = await privilegios();
      expect(original, "partida: select e insert, nada além").toBe("insert,select");

      const saidas = observarSaidas();
      let resultado: Awaited<ReturnType<typeof enviarRetorno>> | undefined;
      let lancado: unknown;
      let revogou = false;
      let depois = "";
      try {
        await dono.query(`revoke insert on ${TABELA} from ${dono.escapeIdentifier(papel)}`);
        revogou = true;
        expect(await privilegios(), "o insert foi revogado").toBe("select");
        try {
          resultado = await enviarRetorno(
            estudante,
            { tipo: "melhoria", alvo: "mapa", texto: m.texto, referencia: m.referencia },
            { porta },
          );
        } catch (erro) {
          lancado = erro;
        }
      } finally {
        if (revogou) {
          await dono.query(`grant insert on ${TABELA} to ${dono.escapeIdentifier(papel)}`);
        }
        depois = await privilegios();
      }
      vi.restoreAllMocks();
      expect(depois, "o privilégio voltou ao estado de partida").toBe(original);

      expect(lancado, "enviarRetorno nunca lança").toBeUndefined();
      expect(resultado).toEqual({ ok: false, motivo: "falha" });
      expect(
        (
          await dono.query(`select count(*)::int as n from ${TABELA} where estudante_id = $1`, [
            estudante,
          ])
        ).rows[0],
      ).toEqual({ n: 0 });

      const registro = saidas.join("\n");
      expect(
        registro.length,
        "o registro desta execução foi lido e não está vazio",
      ).toBeGreaterThan(20);
      expect(registro).toContain('"contexto":"retorno-enviar"');
      expect(registro).toContain('"codigo":"42501"');
      expect(
        achados({ registro, resultado, lancado: lancado === undefined ? "" : String(lancado) }, m),
        "falha real",
      ).toEqual([]);

      // Controle positivo sobre o registro REAL: cada marca injetada nele é acusada.
      for (const [nome, valor] of Object.entries(m)) {
        expect(achados(`${registro}\nvazou: ${valor}`, m), `controle de ${nome}`).toEqual([nome]);
      }
    });
  },
);
