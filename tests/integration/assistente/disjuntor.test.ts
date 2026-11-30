import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import { afterAll, afterEach, beforeAll, describe, expect, inject, it } from "vitest";
import { fabricarComAssistente } from "@/db/com-assistente";
import { fabricarDisjuntor } from "@/modules/assistente/disjuntor";
import type { ClasseDeErro } from "@/modules/assistente/porta";
import { urlDoPapel } from "../../../src/db/url";
import {
  type BancoDeExecucao,
  criarBancoPreparado,
  removerBancoDeExecucao,
} from "../../support/banco-local";

// Plano 03-58 (T3.3, D-26, D-37, T-03-86): o disjuntor por provedor, provado no papel `jnf_assistente`, com estado e relógio NO
// BANCO. Contrato (cada número abaixo é o do plano):
//   - abre depois de 3 falhas seguidas de `indisponivel`, `timeout` e `limite_de_taxa`; abre na hora em `autenticacao` e em
//     `limite_de_taxa` com `Retry-After` (que fixa `aberto_ate`); fica aberto 30 s, dobrando a cada reabertura até 10 min;
//   - fecha com um sucesso da sonda;
//   - depois de `aberto_ate` existe UMA sonda: 20 tentativas simultâneas, uma ganha `meio_aberto`, as outras 19 não chamam.
// O tempo é do banco: o banco descartável deste arquivo tem um esquema `relogio_teste` com um `now()` próprio (a mesma montagem do
// teste do livro de cota); sem linha na tabela vale o `now()` verdadeiro, e a corrida de 20 usa o relógio verdadeiro alterando
// `aberto_ate` por SQL. O relógio do Node nunca entra. Todo valor sintético.

const emNeon = () => inject("alvoBanco") === "neon";
const FONTE_DO_MODULO = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
  "..",
  "src",
  "modules",
  "assistente",
  "disjuntor.ts",
);
const T0 = "2026-06-10T12:00:00Z";
const CORRIDA = 20;
const RODADAS = 5;

type Estado = "fechado" | "aberto" | "meio_aberto";

describe.skipIf(emNeon())("disjuntor por provedor (T3.3, D-26, D-37)", () => {
  let banco: BancoDeExecucao | undefined;
  let env: Record<string, string>;
  let admin: pg.Client;
  let pool: pg.Pool;
  let disjuntor: ReturnType<typeof fabricarDisjuntor>;
  let seq = 0;

  const novoProvedor = async () => {
    const id = `disj-${++seq}`;
    await admin.query(
      "insert into acervo.assistente_provedor (id, ativo, limite_concorrencia) values ($1, false, 1)",
      [id],
    );
    return id;
  };
  const definirRelogio = async (iso: string) => {
    await admin.query("delete from relogio_teste.relogio");
    await admin.query("insert into relogio_teste.relogio (t) values ($1::timestamptz)", [iso]);
  };
  type Linha = {
    estado: Estado;
    falhas_seguidas: number;
    reaberturas: number;
    motivo: string | null;
    aberto_ate: string | null;
  };
  const linha = async (p: string): Promise<Linha | undefined> =>
    (
      await admin.query<Linha>(
        `select estado, falhas_seguidas, reaberturas, motivo,
                to_char(aberto_ate at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as aberto_ate
           from acervo.assistente_provedor_estado where provedor = $1`,
        [p],
      )
    ).rows[0];
  /** Quantos segundos o `aberto_ate` gravado está depois do instante `desde`. */
  const segundosApos = async (p: string, desde: string) =>
    (
      await admin.query<{ s: number }>(
        "select extract(epoch from aberto_ate - $2::timestamptz)::float8 as s from acervo.assistente_provedor_estado where provedor = $1",
        [p, desde],
      )
    ).rows[0]?.s;
  const falhar = async (p: string, vezes: number, classe: ClasseDeErro = "indisponivel") => {
    for (let i = 0; i < vezes; i++) await disjuntor.registrarFalha(p, classe);
  };
  const abrir = (p: string) => falhar(p, 3);
  /** O veredito de `podeChamar` sem a ficha: o que o plano chama de `sim`, `nao` e `sonda`. */
  const pode = async (p: string) => (await disjuntor.podeChamar(p)).passagem;
  /** Ganha a sonda (e prova que ganhou) e devolve a ficha que o relato da sonda tem de apresentar. */
  const tomarSonda = async (p: string) => {
    const r = await disjuntor.podeChamar(p);
    expect(r.passagem).toBe("sonda");
    return r.sonda as string;
  };
  const podeTodos = (p: string) =>
    Promise.all(Array.from({ length: CORRIDA }, () => disjuntor.podeChamar(p)));
  /** A ficha da única sonda de uma corrida. */
  const fichaDe = (r: { passagem: string; sonda: string | null }[]) =>
    r.find((x) => x.passagem === "sonda")?.sonda as string;
  const contarPor = <T>(lista: T[], valor: T) => lista.filter((v) => v === valor).length;

  beforeAll(async () => {
    const preparado = await criarBancoPreparado();
    banco = preparado.banco;
    env = preparado.env;
    admin = new pg.Client({ connectionString: banco.url });
    await admin.connect();
    await admin.query("create schema relogio_teste");
    await admin.query("create table relogio_teste.relogio (t timestamptz)");
    await admin.query(
      "create function relogio_teste.now() returns timestamptz language sql stable as $$ select coalesce((select t from relogio_teste.relogio limit 1), pg_catalog.now()) $$",
    );
    await admin.query("grant usage on schema relogio_teste to jnf_assistente");
    await admin.query("grant select on relogio_teste.relogio to jnf_assistente");
    await admin.query("grant execute on function relogio_teste.now() to jnf_assistente");
    await admin.query(
      `alter role jnf_assistente in database "${banco.nome}" set search_path = relogio_teste, pg_catalog`,
    );
    pool = new pg.Pool({
      connectionString: urlDoPapel("assistente", { agrupada: false }, env),
      max: CORRIDA,
    });
    // O banco descartável é apagado no fim com `force` e `pool.end()` não espera o socket fechar: uma conexão ociosa pode receber o
    // corte (57P01) depois de tudo verde, e o pool a repassa como evento `error` que, sem ouvinte, derruba o processo de teste.
    pool.on("error", () => {});
    disjuntor = fabricarDisjuntor(
      fabricarComAssistente(
        () => drizzle(pool),
        async () => undefined,
      ),
    );
  }, 120_000);

  afterEach(async () => {
    await admin.query("delete from relogio_teste.relogio");
  });

  afterAll(async () => {
    await pool?.end().catch(() => {});
    await admin?.end().catch(() => {});
    if (banco) await removerBancoDeExecucao(banco.nome);
  });

  describe("a abertura: três falhas seguidas e os gatilhos imediatos", () => {
    it("provedor sem linha de estado está fechado: chama, e ler o estado não cria linha", async () => {
      const p = await novoProvedor();
      expect(await pode(p)).toBe("sim");
      expect(await disjuntor.estadoDoDisjuntor(p)).toEqual({
        provedor: p,
        estado: "fechado",
        falhasSeguidas: 0,
        reaberturas: 0,
        abertoAte: null,
        motivo: null,
      });
      expect(await linha(p)).toBeUndefined();
      // Provedor que nem existe: nada para barrar aqui (quem decide se o provedor está ativo é o roteador).
      expect(await pode("nao-existe")).toBe("sim");
    });

    it("duas falhas `indisponivel` mantêm fechado; a terceira abre por 30 s no relógio do banco", async () => {
      const p = await novoProvedor();
      await definirRelogio(T0);
      await falhar(p, 2);
      expect(await linha(p)).toMatchObject({ estado: "fechado", falhas_seguidas: 2 });
      expect(await pode(p)).toBe("sim");
      const aberto = await disjuntor.registrarFalha(p, "indisponivel");
      expect(aberto).toMatchObject({
        estado: "aberto",
        falhasSeguidas: 3,
        reaberturas: 0,
        abertoAte: "2026-06-10T12:00:30.000Z",
        motivo: "indisponivel",
      });
      expect(await segundosApos(p, T0)).toBe(30);
      expect(await pode(p)).toBe("nao");
    });

    it("as três classes que contam (`indisponivel`, `timeout`, `limite_de_taxa` sem Retry-After) somam entre si", async () => {
      const p = await novoProvedor();
      await definirRelogio(T0);
      await disjuntor.registrarFalha(p, "indisponivel");
      await disjuntor.registrarFalha(p, "timeout");
      expect((await linha(p))?.estado).toBe("fechado");
      await disjuntor.registrarFalha(p, "limite_de_taxa");
      expect(await linha(p)).toMatchObject({ estado: "aberto", falhas_seguidas: 3 });
      for (const classe of ["indisponivel", "timeout", "limite_de_taxa"] as const) {
        const q = await novoProvedor();
        await falhar(q, 3, classe);
        expect((await linha(q))?.estado, classe).toBe("aberto");
      }
    });

    it("um sucesso zera as falhas seguidas: duas, sucesso, duas continuam fechado", async () => {
      const p = await novoProvedor();
      await falhar(p, 2);
      await disjuntor.registrarSucesso(p);
      expect(await linha(p)).toMatchObject({ estado: "fechado", falhas_seguidas: 0, motivo: null });
      await falhar(p, 2);
      expect(await linha(p)).toMatchObject({ estado: "fechado", falhas_seguidas: 2 });
      expect(await pode(p)).toBe("sim");
    });

    it("`autenticacao` abre na hora, com os mesmos 30 s", async () => {
      const p = await novoProvedor();
      await definirRelogio(T0);
      const e = await disjuntor.registrarFalha(p, "autenticacao");
      expect(e).toMatchObject({
        estado: "aberto",
        falhasSeguidas: 1,
        reaberturas: 0,
        motivo: "autenticacao",
      });
      expect(await segundosApos(p, T0)).toBe(30);
      expect(await pode(p)).toBe("nao");
    });

    it("`limite_de_taxa` com Retry-After abre na hora e FIXA `aberto_ate` (nem o dobro, nem o teto de 10 min)", async () => {
      const p = await novoProvedor();
      await definirRelogio(T0);
      await disjuntor.registrarFalha(p, "limite_de_taxa", 90_000);
      expect(await linha(p)).toMatchObject({
        estado: "aberto",
        falhas_seguidas: 1,
        reaberturas: 0,
      });
      expect(await segundosApos(p, T0)).toBe(90);
      // Retry-After de uma hora vale inteiro: é o provedor quem manda esperar, o teto de 10 min é do tempo crescente.
      const longo = await novoProvedor();
      await disjuntor.registrarFalha(longo, "limite_de_taxa", 3_600_000);
      expect(await segundosApos(longo, T0)).toBe(3600);
      // Retry-After de 1,5 s também vale (fração de segundo sobe para o milissegundo seguinte).
      const curto = await novoProvedor();
      await disjuntor.registrarFalha(curto, "limite_de_taxa", 1500);
      expect(await segundosApos(curto, T0)).toBe(1.5);
      expect(await pode(curto)).toBe("nao");
      await definirRelogio("2026-06-10T12:00:01.500Z");
      expect(await pode(curto)).toBe("sonda");
    });

    it("Retry-After absurdo é limitado a 24 h, e Retry-After inválido (0, negativo, NaN, infinito) conta como falha comum", async () => {
      const p = await novoProvedor();
      await definirRelogio(T0);
      await disjuntor.registrarFalha(p, "limite_de_taxa", 10 * 24 * 3_600_000);
      expect(await segundosApos(p, T0)).toBe(86_400);
      for (const retry of [0, -5, Number.NaN, Number.POSITIVE_INFINITY]) {
        const q = await novoProvedor();
        await disjuntor.registrarFalha(q, "limite_de_taxa", retry);
        expect(await linha(q), String(retry)).toMatchObject({
          estado: "fechado",
          falhas_seguidas: 1,
        });
      }
    });

    it("Retry-After só vale para `limite_de_taxa`: em `indisponivel` ele é ignorado", async () => {
      const p = await novoProvedor();
      await definirRelogio(T0);
      await disjuntor.registrarFalha(p, "indisponivel", 90_000);
      expect(await linha(p)).toMatchObject({ estado: "fechado", falhas_seguidas: 1 });
    });

    it("erro nosso ou do pedido (`cota_esgotada`, `modelo_aposentado`, `pedido_invalido`, `resposta_invalida`) não toca o disjuntor", async () => {
      const p = await novoProvedor();
      for (const classe of [
        "cota_esgotada",
        "modelo_aposentado",
        "pedido_invalido",
        "resposta_invalida",
      ] as const) {
        const e = await disjuntor.registrarFalha(p, classe);
        expect(e.estado, classe).toBe("fechado");
        await falhar(p, 5, classe);
      }
      expect(await linha(p)).toBeUndefined();
      // Controle positivo: a classe que conta, sobre o mesmo provedor, cria a linha.
      await disjuntor.registrarFalha(p, "timeout");
      expect(await linha(p)).toMatchObject({ estado: "fechado", falhas_seguidas: 1 });
    });

    it("cada provedor tem o seu disjuntor", async () => {
      const a = await novoProvedor();
      const b = await novoProvedor();
      await abrir(a);
      expect(await pode(a)).toBe("nao");
      expect(await pode(b)).toBe("sim");
      await falhar(b, 2);
      expect(await pode(b)).toBe("sim");
    });

    it("30 falhas simultâneas sobre um provedor fechado abrem uma vez só: 3 contam, as outras 27 não mexem", async () => {
      const p = await novoProvedor();
      await definirRelogio(T0);
      await Promise.all(
        Array.from({ length: 30 }, () => disjuntor.registrarFalha(p, "indisponivel")),
      );
      expect(await linha(p)).toMatchObject({
        estado: "aberto",
        falhas_seguidas: 3,
        reaberturas: 0,
        aberto_ate: "2026-06-10T12:00:30.000Z",
      });
    });
  });

  describe("o tempo crescente e a sonda", () => {
    it("depois de `aberto_ate` a primeira tentativa é a sonda; antes, ninguém chama", async () => {
      const p = await novoProvedor();
      await definirRelogio(T0);
      await abrir(p);
      await definirRelogio("2026-06-10T12:00:29.999Z");
      expect(await pode(p)).toBe("nao");
      expect((await linha(p))?.estado).toBe("aberto");
      await definirRelogio("2026-06-10T12:00:30Z");
      expect(await pode(p)).toBe("sonda");
      expect((await linha(p))?.estado).toBe("meio_aberto");
      // Quem chega depois da sonda não chama.
      expect(await pode(p)).toBe("nao");
      expect(await pode(p)).toBe("nao");
    });

    it("sonda com sucesso fecha, zera falhas e reaberturas e libera a todos", async () => {
      const p = await novoProvedor();
      await definirRelogio(T0);
      await abrir(p);
      // Uma reabertura antes, para provar que o sucesso zera `reaberturas`.
      await definirRelogio("2026-06-10T12:00:30Z");
      await disjuntor.registrarFalha(p, "timeout", undefined, await tomarSonda(p));
      expect(await linha(p)).toMatchObject({ estado: "aberto", reaberturas: 1 });
      await definirRelogio("2026-06-10T12:01:30Z");
      await disjuntor.registrarSucesso(p, await tomarSonda(p));
      expect(await linha(p)).toEqual({
        estado: "fechado",
        falhas_seguidas: 0,
        reaberturas: 0,
        motivo: null,
        aberto_ate: null,
      });
      const r = await Promise.all(Array.from({ length: 10 }, () => pode(p)));
      expect(r).toEqual(Array.from({ length: 10 }, () => "sim"));
      // Fechado de novo: abrir exige outras três falhas, com o tempo de volta aos 30 s.
      await falhar(p, 2);
      expect((await linha(p))?.estado).toBe("fechado");
      await definirRelogio("2026-06-10T12:02:00Z");
      await disjuntor.registrarFalha(p, "timeout");
      expect(await segundosApos(p, "2026-06-10T12:02:00Z")).toBe(30);
    });

    it("sonda com falha reabre com o dobro: 30, 60, 120, 240, 480 s e daí 600 s (10 min) sem passar", async () => {
      const p = await novoProvedor();
      let agora = T0;
      await definirRelogio(agora);
      await abrir(p);
      const esperado = [30, 60, 120, 240, 480, 600, 600, 600];
      for (const [i, segundos] of esperado.entries()) {
        expect(await segundosApos(p, agora), `abertura ${i}`).toBe(segundos);
        expect((await linha(p))?.reaberturas).toBe(i);
        // Um segundo antes de vencer: ninguém chama. No instante: uma sonda, que falha e reabre.
        const vence = new Date(Date.parse(agora) + segundos * 1000);
        await definirRelogio(new Date(vence.getTime() - 1000).toISOString());
        expect(await pode(p)).toBe("nao");
        agora = vence.toISOString();
        await definirRelogio(agora);
        const ficha = await tomarSonda(p);
        const reaberto = await disjuntor.registrarFalha(p, "indisponivel", undefined, ficha);
        expect(reaberto.estado).toBe("aberto");
        expect(reaberto.reaberturas).toBe(i + 1);
      }
    });

    it("sonda com falha de `limite_de_taxa` com Retry-After reabre no prazo do provedor, e ainda conta a reabertura", async () => {
      const p = await novoProvedor();
      await definirRelogio(T0);
      await abrir(p);
      await definirRelogio("2026-06-10T12:00:30Z");
      await disjuntor.registrarFalha(p, "limite_de_taxa", 200_000, await tomarSonda(p));
      expect(await linha(p)).toMatchObject({ estado: "aberto", reaberturas: 1 });
      expect(await segundosApos(p, "2026-06-10T12:00:30Z")).toBe(200);
    });

    it("falha de `autenticacao` na sonda reabre do mesmo modo (com o dobro)", async () => {
      const p = await novoProvedor();
      await definirRelogio(T0);
      await disjuntor.registrarFalha(p, "autenticacao");
      await definirRelogio("2026-06-10T12:00:30Z");
      await disjuntor.registrarFalha(p, "autenticacao", undefined, await tomarSonda(p));
      expect(await segundosApos(p, "2026-06-10T12:00:30Z")).toBe(60);
    });

    it("falha atrasada com o disjuntor aberto não mexe no prazo, salvo Retry-After maior (que o estende, nunca encurta)", async () => {
      const p = await novoProvedor();
      await definirRelogio(T0);
      await abrir(p);
      await definirRelogio("2026-06-10T12:00:10Z");
      await disjuntor.registrarFalha(p, "indisponivel");
      await disjuntor.registrarFalha(p, "autenticacao");
      await disjuntor.registrarFalha(p, "limite_de_taxa", 1000);
      expect(await linha(p)).toMatchObject({
        estado: "aberto",
        falhas_seguidas: 3,
        reaberturas: 0,
        aberto_ate: "2026-06-10T12:00:30.000Z",
      });
      await disjuntor.registrarFalha(p, "limite_de_taxa", 120_000);
      expect(await linha(p)).toMatchObject({
        estado: "aberto",
        reaberturas: 0,
        aberto_ate: "2026-06-10T12:02:10.000Z",
      });
    });

    it("sucesso atrasado com o disjuntor aberto não o fecha (respeita o Retry-After); só a sonda fecha", async () => {
      const p = await novoProvedor();
      await definirRelogio(T0);
      await abrir(p);
      await disjuntor.registrarSucesso(p);
      expect(await linha(p)).toMatchObject({ estado: "aberto", falhas_seguidas: 3 });
      expect(await pode(p)).toBe("nao");
    });

    it("relato antigo (sem a ficha da sonda) com o disjuntor meio aberto não libera outra sonda viva (rodada 1 do Codex)", async () => {
      const p = await novoProvedor();
      await definirRelogio(T0);
      expect(await pode(p)).toBe("sim"); // a chamada A sai com o disjuntor fechado e fica pendente
      await disjuntor.registrarFalha(p, "limite_de_taxa", 1); // outra chamada relata 429 com Retry-After de 1 ms: abre
      await definirRelogio("2026-06-10T12:00:00.001Z");
      const s1 = await tomarSonda(p); // a sonda S1 sai e fica pendente
      await definirRelogio("2026-06-10T12:00:00.002Z");
      const antes = await linha(p);
      // O relato da chamada A chega agora: o mesmo 429 de 1 ms, falha comum, sucesso, autenticação... nenhum vale sem a ficha.
      await disjuntor.registrarFalha(p, "limite_de_taxa", 1);
      await disjuntor.registrarFalha(p, "indisponivel");
      await disjuntor.registrarFalha(p, "autenticacao");
      await disjuntor.registrarSucesso(p);
      expect(await linha(p)).toEqual(antes);
      await definirRelogio("2026-06-10T12:00:00.003Z");
      expect(await pode(p)).toBe("nao"); // não há segunda sonda viva
      // Controle positivo: a sonda S1, com a ficha dela, reabre normalmente (30 -> 60 s).
      await disjuntor.registrarFalha(p, "indisponivel", undefined, s1);
      expect(await linha(p)).toMatchObject({ estado: "aberto", reaberturas: 1 });
    });

    it("com a sonda viva, 20 tentativas e 30 relatos antigos ao mesmo tempo: nenhuma segunda sonda, e o estado não muda", async () => {
      const p = await novoProvedor();
      await abrir(p);
      await admin.query(
        "update acervo.assistente_provedor_estado set aberto_ate = now() - interval '1 second' where provedor = $1",
        [p],
      );
      const ficha = await tomarSonda(p);
      const antes = await linha(p);
      expect(antes).toMatchObject({ estado: "meio_aberto", reaberturas: 0 });
      const [todos] = await Promise.all([
        podeTodos(p),
        ...Array.from({ length: 30 }, (_, i) =>
          i % 2 === 0
            ? disjuntor.registrarFalha(p, "limite_de_taxa", 1)
            : disjuntor.registrarSucesso(p),
        ),
      ]);
      expect(
        contarPor(
          todos.map((r) => r.passagem),
          "nao",
        ),
      ).toBe(CORRIDA);
      expect(await linha(p)).toEqual(antes);
      // A sonda de verdade ainda manda no estado.
      await disjuntor.registrarSucesso(p, ficha);
      expect((await linha(p))?.estado).toBe("fechado");
    });

    it("ficha de formato errado é recusada antes do SQL; ficha válida de outro instante é ignorada", async () => {
      const p = await novoProvedor();
      await definirRelogio(T0);
      await abrir(p);
      await definirRelogio("2026-06-10T12:00:30Z");
      const ficha = await tomarSonda(p);
      expect(ficha).toBe("2026-06-10T12:01:30.000000Z");
      for (const errada of [
        "",
        "2026-06-10",
        "2026-06-10T12:01:30Z",
        "x",
        `${ficha}; drop table x`,
      ]) {
        await expect(disjuntor.registrarSucesso(p, errada)).rejects.toThrow();
        await expect(disjuntor.registrarFalha(p, "timeout", undefined, errada)).rejects.toThrow();
      }
      const outra = "2026-06-10T12:01:30.000001Z";
      await disjuntor.registrarSucesso(p, outra);
      await disjuntor.registrarFalha(p, "timeout", undefined, outra);
      expect((await linha(p))?.estado).toBe("meio_aberto");
      await disjuntor.registrarSucesso(p, ficha);
      expect((await linha(p))?.estado).toBe("fechado");
    });

    it("a sonda que relata depois do prazo, mas antes de outra assumir, ainda vale (a ficha é a mesma)", async () => {
      const p = await novoProvedor();
      await definirRelogio(T0);
      await abrir(p);
      await definirRelogio("2026-06-10T12:00:30Z");
      const ficha = await tomarSonda(p);
      await definirRelogio("2026-06-10T12:05:00Z");
      await disjuntor.registrarSucesso(p, ficha);
      expect((await linha(p))?.estado).toBe("fechado");
    });

    it("sonda que morreu sem relatar: depois do prazo da sonda outra assume, e antes dele ninguém chama", async () => {
      const p = await novoProvedor();
      await definirRelogio(T0);
      await abrir(p);
      await definirRelogio("2026-06-10T12:00:30Z");
      const velha = await tomarSonda(p);
      // A função da sonda morreu: nunca chamou `registrarFalha` nem `registrarSucesso`.
      await definirRelogio("2026-06-10T12:01:29Z");
      expect(await pode(p)).toBe("nao");
      await definirRelogio("2026-06-10T12:01:30Z");
      const nova = await tomarSonda(p);
      expect(nova).not.toBe(velha);
      expect(await pode(p)).toBe("nao");
      // A sonda que perdeu o prazo acorda e relata: a ficha dela já não vale (nem para fechar, nem para reabrir).
      await disjuntor.registrarSucesso(p, velha);
      await disjuntor.registrarFalha(p, "indisponivel", undefined, velha);
      expect((await linha(p))?.estado).toBe("meio_aberto");
      await disjuntor.registrarSucesso(p, nova);
      expect((await linha(p))?.estado).toBe("fechado");
    });

    it("`aberto` sem `aberto_ate` (linha mexida por fora) conta como vencido: nunca fica preso", async () => {
      const p = await novoProvedor();
      await abrir(p);
      await admin.query(
        "update acervo.assistente_provedor_estado set aberto_ate = null where provedor = $1",
        [p],
      );
      expect(await pode(p)).toBe("sonda");
    });
  });

  describe("a sonda é única sob corrida (T-03-86)", () => {
    it(`${CORRIDA} tentativas simultâneas depois de vencido o prazo: exatamente uma sonda, ${CORRIDA - 1} não chamam, ${RODADAS} vezes seguidas`, async () => {
      for (let rodada = 0; rodada < RODADAS; rodada++) {
        const p = await novoProvedor();
        await abrir(p);
        // Antes do vencimento ninguém passa.
        const antes = await Promise.all(Array.from({ length: CORRIDA }, () => pode(p)));
        expect(contarPor(antes, "nao")).toBe(CORRIDA);
        // O tempo é avançado no banco: o prazo vence por SQL.
        await admin.query(
          "update acervo.assistente_provedor_estado set aberto_ate = now() - interval '1 second' where provedor = $1",
          [p],
        );
        const r = await Promise.all(Array.from({ length: CORRIDA }, () => pode(p)));
        expect(contarPor(r, "sonda")).toBe(1);
        expect(contarPor(r, "nao")).toBe(CORRIDA - 1);
        expect(contarPor(r, "sim")).toBe(0);
        expect((await linha(p))?.estado).toBe("meio_aberto");
      }
    });

    it("a sonda que morreu e vence o prazo da sonda também é única sob corrida", async () => {
      const p = await novoProvedor();
      await abrir(p);
      await admin.query(
        "update acervo.assistente_provedor_estado set aberto_ate = now() - interval '1 second' where provedor = $1",
        [p],
      );
      expect(await pode(p)).toBe("sonda");
      await admin.query(
        "update acervo.assistente_provedor_estado set aberto_ate = now() - interval '1 second' where provedor = $1",
        [p],
      );
      const r = await Promise.all(Array.from({ length: CORRIDA }, () => pode(p)));
      expect(contarPor(r, "sonda")).toBe(1);
      expect(contarPor(r, "nao")).toBe(CORRIDA - 1);
    });

    it("sonda com sucesso, e a corrida seguinte vê todos liberados; sonda com falha e a corrida seguinte vê todos barrados", async () => {
      const p = await novoProvedor();
      await abrir(p);
      await admin.query(
        "update acervo.assistente_provedor_estado set aberto_ate = now() - interval '1 second' where provedor = $1",
        [p],
      );
      const um = await podeTodos(p);
      expect(
        contarPor(
          um.map((r) => r.passagem),
          "sonda",
        ),
      ).toBe(1);
      await disjuntor.registrarFalha(p, "indisponivel", undefined, fichaDe(um));
      const barrados = await Promise.all(Array.from({ length: CORRIDA }, () => pode(p)));
      expect(contarPor(barrados, "nao")).toBe(CORRIDA);
      await admin.query(
        "update acervo.assistente_provedor_estado set aberto_ate = now() - interval '1 second' where provedor = $1",
        [p],
      );
      const dois = await podeTodos(p);
      expect(
        contarPor(
          dois.map((r) => r.passagem),
          "sonda",
        ),
      ).toBe(1);
      await disjuntor.registrarSucesso(p, fichaDe(dois));
      const livres = await Promise.all(Array.from({ length: CORRIDA }, () => pode(p)));
      expect(contarPor(livres, "sim")).toBe(CORRIDA);
    });
  });

  describe("entrada inválida e estado só no banco", () => {
    it("provedor fora do padrão, classe desconhecida e Retry-After de tipo errado são recusados antes do SQL", async () => {
      await expect(pode("Provedor Com Espaço")).rejects.toThrow();
      await expect(pode("")).rejects.toThrow();
      await expect(
        disjuntor.registrarSucesso("x'; drop table acervo.assistente_slot;--"),
      ).rejects.toThrow();
      await expect(disjuntor.estadoDoDisjuntor("A".repeat(81))).rejects.toThrow();
      const p = await novoProvedor();
      await expect(disjuntor.registrarFalha(p, "inventada" as ClasseDeErro)).rejects.toThrow();
      await expect(disjuntor.registrarFalha(p, "toString" as ClasseDeErro)).rejects.toThrow();
      // Rodada 1 do Codex: a classe vai ao banco como texto, então só o NOME de uma classe conhecida passa. Objeto com `toString`,
      // número, lista, nulo e símbolo nunca chegam ao SQL (antes o objeto era serializado em `motivo`).
      const intrusos = [
        { toString: () => "timeout", pergunta: "TEXTO_SINTETICO" },
        ["timeout"],
        42,
        null,
        undefined,
        Symbol("timeout"),
        new String("timeout"),
      ];
      for (const intruso of intrusos) {
        await expect(
          disjuntor.registrarFalha(p, intruso as unknown as ClasseDeErro),
        ).rejects.toThrow();
      }
      // O mesmo para o provedor e para a ficha.
      await expect(
        disjuntor.registrarFalha({ toString: () => p } as unknown as string, "timeout"),
      ).rejects.toThrow();
      await expect(
        disjuntor.podeChamar({ toString: () => p } as unknown as string),
      ).rejects.toThrow();
      await expect(
        disjuntor.registrarSucesso(p, {
          toString: () => "2026-06-10T12:01:30.000000Z",
        } as unknown as string),
      ).rejects.toThrow();
      await expect(
        disjuntor.registrarFalha(p, "limite_de_taxa", "90" as unknown as number),
      ).rejects.toThrow();
      expect(await linha(p)).toBeUndefined();
    });

    it("registrar falha de provedor que não existe falha alto (chave estrangeira), nunca abre em silêncio", async () => {
      await expect(disjuntor.registrarFalha("nao-existe", "autenticacao")).rejects.toThrow();
    });

    it("o motivo gravado é só o nome da classe: nenhum texto do provedor entra na tabela", async () => {
      const p = await novoProvedor();
      await disjuntor.registrarFalha(p, "timeout");
      expect((await linha(p))?.motivo).toBe("timeout");
      const colunas = await admin.query<{ coluna: string }>(
        `select column_name as coluna from information_schema.columns
          where table_schema = 'acervo' and table_name = 'assistente_provedor_estado' and data_type in ('text', 'json', 'jsonb')
          order by 1`,
      );
      expect(colunas.rows.map((c) => c.coluna)).toEqual(["estado", "motivo", "provedor"]);
    });

    it("o código não tem relógio da Vercel nem memória: nenhum setTimeout, new Map, Date.now, new Date( nem performance.now no arquivo inteiro", () => {
      const fonte = readFileSync(FONTE_DO_MODULO, "utf8");
      expect(fonte).not.toMatch(
        /setTimeout|setInterval|new Map|Date\.now|new Date\(|performance\.now/,
      );
    });
  });
});
