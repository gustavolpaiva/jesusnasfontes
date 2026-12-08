import { randomBytes, randomUUID } from "node:crypto";
import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import { afterAll, afterEach, beforeAll, describe, expect, inject, it, vi } from "vitest";
import { fabricarComEstudante } from "@/db/com-estudante";
import { enviarProposta } from "@/modules/propostas-de-fonte/enviar";
import { urlDoPapel } from "../../../src/db/url";
import {
  type BancoDeExecucao,
  criarBancoPreparado,
  removerBancoDeExecucao,
} from "../../support/banco-local";

// Plano 05-25 (PRIV-04; PROP-01; T-05-69, T-05-70): falha REAL do servidor, o banco recusa o `insert` (42501), e o texto da Proposta não vai a
// log, a erro lançado nem ao resultado. Vive aqui, e não no e2e, porque revogar privilégio é mudar o banco: o banco descartável deste arquivo
// é EXCLUSIVO dele (criado no início, descartado no fim; nunca o banco que a suíte e2e compartilha entre workers, nem o Neon). O REVOKE só
// acontece aqui, volta num `finally` e o teste falha se não voltar. Texto de teste: marcadores únicos por execução, só letras.

const emNeon = () => inject("alvoBanco") === "neon";
const TABELA = "privado.proposta_de_fonte";

/** Só letras (a normalização não parte o marcador), único por execução. */
const marcador = (rotulo: string) =>
  `${rotulo}${randomBytes(10)
    .toString("hex")
    .replace(/[0-9]/g, (d) => "ghijklmnop"[Number(d)] as string)}`;

type Campos = Record<string, string>;

const normalizar = (t: string) =>
  t
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");

function decodificar(t: string): string {
  try {
    return decodeURIComponent(t);
  } catch {
    return t;
  }
}

/** Achados "superfície:campo:forma" de cada campo em cada superfície. Vazio = nenhum vazamento. */
function achados(superficies: Campos, campos: Campos): string[] {
  const saida: string[] = [];
  for (const [s, bruta] of Object.entries(superficies)) {
    const texto = `${bruta}\n${decodificar(bruta)}`;
    for (const [c, v] of Object.entries(campos)) {
      if (v.length < 8) throw new Error(`campo curto demais para detectar: ${c}`);
      const cod = encodeURIComponent(v);
      if (texto.includes(v)) saida.push(`${s}:${c}:literal`);
      if (texto.toLowerCase().includes(v.toLowerCase())) saida.push(`${s}:${c}:sem-caixa`);
      if (texto.includes(cod) || texto.toLowerCase().includes(cod.toLowerCase())) {
        saida.push(`${s}:${c}:codificada`);
      }
      if (normalizar(texto).includes(normalizar(v))) saida.push(`${s}:${c}:normalizada`);
    }
  }
  return saida;
}

const novosCampos = (): Campos => ({
  autor: marcador("autorf"),
  titulo: marcador("titulof"),
  edicao: marcador("edicaof"),
  motivo: marcador("motivof"),
  endereco: `https://exemplo.invalid/${marcador("endf")}`,
});

describe.skipIf(emNeon())(
  "falha real do servidor: o banco recusa o insert e o texto não vaza",
  () => {
    let banco: BancoDeExecucao | undefined;
    let env: Record<string, string>;
    let dono: pg.Client;
    let pool: pg.Pool;
    let porta: ReturnType<typeof fabricarComEstudante>;
    let papel = "";
    const donos: string[] = [];

    const privilegios = async () =>
      (
        await dono.query<{ p: string | null }>(
          `select string_agg(priv, ',' order by priv) as p from unnest(array['select','insert','update','delete']) priv
          where has_table_privilege($1, '${TABELA}', priv)`,
          [papel],
        )
      ).rows[0]?.p ?? "";

    beforeAll(async () => {
      const preparado = await criarBancoPreparado();
      banco = preparado.banco;
      env = preparado.env;
      dono = new pg.Client({ connectionString: banco.url });
      await dono.connect();
      const app = new pg.Client({ connectionString: urlDoPapel("app", { agrupada: false }, env) });
      await app.connect();
      try {
        papel = (await app.query<{ u: string }>("select current_user as u")).rows[0]?.u ?? "";
      } finally {
        await app.end().catch(() => {});
      }
      expect(papel, "o papel do aplicativo foi lido do banco").not.toBe("");
      pool = new pg.Pool({ connectionString: urlDoPapel("app", { agrupada: false }, env), max: 2 });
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

    it("o detector acusa vazamento sintético de CADA campo (literal, caixa trocada, codificado, normalizado) e não acusa o limpo", () => {
      const campos = novosCampos();
      expect(Object.keys(campos)).toHaveLength(5);
      expect(achados({ log: '{"contexto":"proposta-enviar","codigo":"42501"}' }, campos)).toEqual(
        [],
      );
      let verificados = 0;
      for (const [nome, valor] of Object.entries(campos)) {
        const variantes: [string, string][] = [
          ["literal", `erro ao gravar: ${valor}`],
          ["sem-caixa", `erro ao gravar: ${valor.toUpperCase()}`],
          ["codificada", `GET /x?q=${encodeURIComponent(valor)}`],
          ["normalizada", `erro ao gravar: ${valor.split("").join(" ")}`],
        ];
        for (const [forma, texto] of variantes) {
          const todos = achados({ log: texto }, campos);
          expect(
            todos.filter((a) => a.startsWith(`log:${nome}:`)).length,
            `${nome} em ${forma}`,
          ).toBeGreaterThan(0);
          expect(todos.every((a) => a.startsWith(`log:${nome}:`))).toBe(true);
          verificados++;
        }
      }
      expect(verificados).toBe(20);
    });

    it("insert revogado: 42501 no registro, nenhum campo da Proposta em log, erro nem resultado; o privilégio volta", async () => {
      const estudante = randomUUID();
      await dono.query(`insert into auth."user" (id, email, role) values ($1, $2, 'estudante')`, [
        estudante,
        `e-${estudante.slice(0, 8)}@exemplo.invalid`,
      ]);
      donos.push(estudante);
      const campos = novosCampos();

      const original = await privilegios();
      expect(original, "partida: select e insert, nada além").toBe("insert,select");

      // Todo canal de saída do processo é observado, só neste trecho: `console.*` e a escrita direta em stdout/stderr.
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

      let resultado: Awaited<ReturnType<typeof enviarProposta>> | undefined;
      let lancado: unknown;
      let revogou = false;
      let depois = "";
      try {
        await dono.query(`revoke insert on ${TABELA} from ${dono.escapeIdentifier(papel)}`);
        revogou = true;
        expect(await privilegios(), "o insert foi revogado").toBe("select");
        try {
          resultado = await enviarProposta(estudante, campos, { porta });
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
      // O teste falha se o privilégio não voltou (e o banco é descartado de qualquer jeito).
      expect(depois, "o privilégio voltou ao estado de partida").toBe("insert,select");

      expect(lancado, "enviarProposta nunca lança").toBeUndefined();
      expect(resultado).toEqual({ ok: false, motivo: "falha" });
      // Nada foi gravado (leitura pelo dono do banco, só desta execução).
      const gravadas = await dono.query(
        `select count(*)::int as n from ${TABELA} where estudante_id = $1`,
        [estudante],
      );
      expect(gravadas.rows[0]).toEqual({ n: 0 });

      // A falha foi real e ficou registrada só com contexto, código e classe; o log foi lido e não está vazio.
      const registro = saidas.join("\n");
      expect(
        registro.length,
        "o registro desta execução foi lido e não está vazio",
      ).toBeGreaterThan(20);
      expect(registro).toContain('"contexto":"proposta-enviar"');
      expect(registro).toContain('"codigo":"42501"');

      const erroLancado = lancado === undefined ? "" : String(lancado);
      expect(
        achados({ registro, resultado: JSON.stringify(resultado), lancado: erroLancado }, campos),
        "falha real",
      ).toEqual([]);

      // Controle positivo: o mesmo detector, sobre o registro REAL, acusa cada campo injetado nele (o instrumento enxerga este log).
      let acusados = 0;
      for (const [nome, valor] of Object.entries(campos)) {
        const adulterado = `${registro}\nvazou: ${valor}`;
        expect(
          achados({ registro: adulterado }, campos).filter((a) => a.startsWith(`registro:${nome}:`))
            .length,
          `controle positivo de ${nome}`,
        ).toBeGreaterThan(0);
        acusados++;
      }
      expect(acusados).toBe(5);

      // Limpeza por ID registrado, teto exato de 1 usuário (o da própria execução).
      expect(donos).toEqual([estudante]);
      const removido = await dono.query(`delete from auth."user" where id = $1`, [estudante]);
      expect(removido.rowCount).toBe(1);
    });
  },
);
