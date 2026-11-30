import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { urlDoPapel } from "../../../src/db/url";
import {
  type BancoDeExecucao,
  criarBancoPreparado,
  removerBancoDeExecucao,
} from "../../support/banco-local";

// Plano 03-60 (D-26, T-03-89; ASST-11): o script de operação que DESLIGA o Assistente em emergência, rodado como PROCESSO NOVO (como o
// operador o rodaria: `tsx scripts/assistente/interruptor.ts desligar` com a credencial no ambiente do processo), contra um banco descartável local. Prova que desliga,
// que diz se estava ligado, que é idempotente, que `ligar` (e qualquer outro argumento) sai 2 sem tocar o banco, que recusa o ambiente
// errado sem escrever e que a senha (um valor sentinela aleatório da execução) nunca aparece na saída padrão nem no erro.
// Só banco descartável local: o teste não roda no Neon. Dado sintético.

const emNeon = () => inject("alvoBanco") === "neon";
const RAIZ = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const SCRIPT = "scripts/assistente/interruptor.ts";
const FRASE_LIGAR = "Ligar o Assistente é ato do Admin com segundo fator e não existe nesta fase.";

type Resultado = { codigo: number | null; stdout: string; stderr: string };

describe.skipIf(emNeon())("interruptor de emergência do Assistente (script `desligar`)", () => {
  let banco: BancoDeExecucao | undefined;
  let env: Record<string, string> = {};
  let dono: pg.Client;

  /** O ambiente do filho: só o indispensável do processo de teste e as credenciais do banco descartável desta execução. */
  const ambienteDoFilho = (extra: Record<string, string | undefined> = {}): NodeJS.ProcessEnv => {
    const filho: Record<string, string> = {};
    for (const nome of ["PATH", "HOME", "TMPDIR", "LANG"]) {
      const valor = process.env[nome];
      if (valor !== undefined) filho[nome] = valor;
    }
    Object.assign(filho, env);
    for (const [nome, valor] of Object.entries(extra)) {
      if (valor === undefined) delete filho[nome];
      else filho[nome] = valor;
    }
    return filho as NodeJS.ProcessEnv;
  };

  const rodar = (
    argumentos: string[],
    extra: Record<string, string | undefined> = {},
  ): Resultado => {
    const r = spawnSync(process.execPath, ["--import", "tsx", SCRIPT, ...argumentos], {
      cwd: RAIZ,
      encoding: "utf8",
      timeout: 120_000,
      env: ambienteDoFilho(extra),
    });
    return { codigo: r.status, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
  };

  /** Nenhum segredo nem destino na saída: a senha de cada papel, o host e o nome do banco. */
  const semSegredo = (r: Resultado) => {
    const saida = `${r.stdout}\n${r.stderr}`;
    for (const sentinela of [
      env.JNF_CARGA_PASSWORD,
      env.JNF_APP_PASSWORD,
      env.JNF_MIGRA_PASSWORD,
      env.JNF_ASSISTENTE_PASSWORD,
      env.NEON_HOST,
      env.NEON_DATABASE,
    ]) {
      expect(sentinela, "a sentinela existe").toBeTruthy();
      expect(saida).not.toContain(sentinela as string);
    }
    expect(saida).not.toMatch(/postgres(ql)?:\/\//i);
  };

  const ligadoAgora = async () =>
    (await dono.query<{ ligado: boolean }>("select ligado from acervo.assistente_configuracao"))
      .rows[0]?.ligado;
  const ligarPeloDono = () => dono.query("update acervo.assistente_configuracao set ligado = true");
  const desligarPeloDono = () =>
    dono.query("update acervo.assistente_configuracao set ligado = false");
  /** O estado inteiro da configuração, para provar que nada além de `ligado` mudou. */
  const configuracao = async () =>
    (await dono.query("select * from acervo.assistente_configuracao")).rows[0];

  beforeAll(async () => {
    const preparado = await criarBancoPreparado();
    banco = preparado.banco;
    env = preparado.env;
    dono = new pg.Client({ connectionString: urlDoPapel("migra", { agrupada: false }, env) });
    await dono.connect();
  }, 180_000);

  afterAll(async () => {
    await dono?.end().catch(() => {});
    if (banco) await removerBancoDeExecucao(banco.nome);
  });

  it("desligar: estava ligado, desliga, diz que desligou e sai 0; cota, crédito e provedor intactos", async () => {
    await dono.query(
      "update acervo.assistente_configuracao set ligado = true, cota_diaria_estudante = 7, credito_mensal_unidades = 123",
    );
    const antes = await configuracao();
    expect(antes.ligado).toBe(true);
    const r = rodar(["desligar"]);
    expect(r.codigo, `${r.stdout}\n${r.stderr}`).toBe(0);
    expect(r.stdout.trim()).toBe("Assistente desligado.");
    semSegredo(r);
    expect(await configuracao()).toEqual({ ...antes, ligado: false });
  }, 120_000);

  it("desligar de novo: já estava desligado, diz isso, sai 0 e nada muda (idempotente)", async () => {
    expect(await ligadoAgora()).toBe(false);
    const antes = await configuracao();
    const r = rodar(["desligar"]);
    expect(r.codigo, `${r.stdout}\n${r.stderr}`).toBe(0);
    expect(r.stdout.trim()).toBe("O Assistente já estava desligado.");
    semSegredo(r);
    expect(await configuracao()).toEqual(antes);
  }, 120_000);

  it.each([
    { forma: "ligar", argumentos: ["ligar"] },
    { forma: "sem argumento", argumentos: [] },
    { forma: "argumento desconhecido", argumentos: ["reiniciar"] },
    { forma: "desligar com sobra", argumentos: ["desligar", "ligar"] },
    { forma: "ligar com maiúscula", argumentos: ["LIGAR"] },
  ])(
    "$forma: sai 2 com a frase de recusa, sem tocar o banco (T-03-89)",
    async ({ argumentos }) => {
      for (const ligado of [false, true]) {
        await (ligado ? ligarPeloDono() : desligarPeloDono());
        const antes = await configuracao();
        const r = rodar(argumentos);
        expect(r.codigo, `${r.stdout}\n${r.stderr}`).toBe(2);
        expect(r.stderr).toContain(FRASE_LIGAR);
        expect(r.stdout).toBe("");
        semSegredo(r);
        expect(await configuracao()).toEqual(antes);
      }
      await desligarPeloDono();
    },
    120_000,
  );

  it("ligar não encosta no banco: sai 2 mesmo sem credencial nenhuma no ambiente", () => {
    const r = rodar(["ligar"], {
      NEON_HOST: undefined,
      NEON_DATABASE: undefined,
      JNF_CARGA_PASSWORD: undefined,
    });
    expect(r.codigo, `${r.stdout}\n${r.stderr}`).toBe(2);
    expect(r.stderr).toContain(FRASE_LIGAR);
  }, 120_000);

  it("ambiente diferente do marcado: recusa, sai 1 e NÃO escreve (o Assistente continua ligado)", async () => {
    await ligarPeloDono();
    const antes = await configuracao();
    // O banco descartável é marcado `dev`; a produção da Vercel não pode usá-lo.
    const r = rodar(["desligar"], { VERCEL_ENV: "production" });
    expect(r.codigo, `${r.stdout}\n${r.stderr}`).toBe(1);
    expect(r.stdout).not.toContain("Assistente desligado");
    expect(r.stderr).toMatch(/ambiente recusado/i);
    semSegredo(r);
    expect(await configuracao()).toEqual(antes);
    expect(await ligadoAgora()).toBe(true);
    await desligarPeloDono();
  }, 120_000);

  it("senha errada: a saída nunca ecoa a senha", async () => {
    await ligarPeloDono();
    const errada = "senha-errada-sentinela-0123456789abcdef";
    const r = rodar(["desligar"], { JNF_CARGA_PASSWORD: errada });
    // O contêiner local confia em qualquer conexão (trust): a senha errada conecta. O que importa aqui é que a saída não ecoa a senha.
    expect(`${r.stdout}\n${r.stderr}`).not.toContain(errada);
    semSegredo(r);
    await desligarPeloDono();
  }, 120_000);

  it("credencial ausente: sai 1 citando só o NOME da variável, nunca valor", async () => {
    await ligarPeloDono();
    const r = rodar(["desligar"], { JNF_CARGA_PASSWORD: undefined });
    expect(r.codigo, `${r.stdout}\n${r.stderr}`).toBe(1);
    expect(r.stderr).toContain("JNF_CARGA_PASSWORD");
    expect(r.stdout).toBe("");
    semSegredo(r);
    expect(await ligadoAgora()).toBe(true);
    await desligarPeloDono();
  }, 120_000);

  it("o script nunca referencia a porta de ligar nem escreve direto na configuração", () => {
    const fonte = readFileSync(path.join(RAIZ, SCRIPT), "utf8");
    const semComentario = fonte
      .split("\n")
      .filter((linha) => !linha.trimStart().startsWith("//"))
      .join("\n");
    expect(semComentario).toContain("assistente_desligar");
    expect(semComentario).not.toMatch(/assistente_definir_interruptor/);
    expect(semComentario).not.toMatch(/ligado\s*=\s*true/i);
    expect(semComentario).not.toMatch(/update\s+acervo/i);
  });
});
