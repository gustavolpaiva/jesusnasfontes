import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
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
  codigoDeSaida,
  executarCargaMapa,
  type OpcoesDaCargaMapa,
} from "../../../scripts/mapa/carregar";
import { travar } from "../../../scripts/mapa/lock";
import { PASSO_CONJUNTOS, type PassoDeCarga } from "../../../scripts/mapa/passos";
import { urlDoPapel } from "../../../src/db/url";
import {
  type BancoDeExecucao,
  criarBancoPreparado,
  removerBancoDeExecucao,
} from "../../support/banco-local";
import {
  type CargaDeFixture,
  gravarRegistro,
  montarCarga,
  mudarArquivo,
} from "../../support/mapa-carga";

// A carga do Mapa (plano 03-16) sob trava e com geração monótona, contra um banco descartável: duas cargas simultâneas
// serializam pela trava `jnf-carga-mapa`; a geração menor pula com aviso; a mesma geração com o mesmo sha256 não grava
// nada; a mesma geração com OUTRO sha256 recusa; o ambiente trocado recusa sem escrever; um passo que falha desfaz tudo
// (inclusive a geração). Banco descartável SÓ deste arquivo; não roda no Neon.

const emNeon = () => inject("alvoBanco") === "neon";

let banco: BancoDeExecucao | undefined;
let env: Record<string, string> = {};
let dono: pg.Client;
const cargas: CargaDeFixture[] = [];

const nova = (...args: Parameters<typeof montarCarga>): CargaDeFixture => {
  const c = montarCarga(...args);
  cargas.push(c);
  return c;
};
/** Os três conjuntos da fixture padrão, com o mesmo commit e a mesma revisão de crédito. */
const ids = (extra: { commit: string; revisao?: number }) =>
  ["origem-a", "origem-b", "origem-ia"].map((id) => ({ id, ...extra }));
const shaDoArquivo = (caminho: string) =>
  createHash("sha256").update(readFileSync(caminho)).digest("hex");

/** Cada execução da carga abre o SEU cliente como `jnf_carga` (a carga o fecha ao terminar). */
async function cliente(): Promise<pg.Client> {
  const c = new pg.Client({ connectionString: urlDoPapel("carga", { agrupada: false }, env) });
  await c.connect();
  return c;
}
const opcoes = (c: CargaDeFixture): OpcoesDaCargaMapa => ({
  pastaDerivados: c.pastaDerivados,
  pastaIa: c.pastaIa,
  lockDerivados: c.lockDerivados,
  lockIa: c.lockIa,
  datasetsYaml: c.datasetsYaml,
  cliente,
});
// Este arquivo prova a trava e a geração com o passo `conjuntos`; os passos de referência (plano 03-17) têm o teste deles.
const SO_CONJUNTOS: readonly PassoDeCarga[] = [PASSO_CONJUNTOS];
const carregar = (c: CargaDeFixture, passos?: readonly PassoDeCarga[]) =>
  executarCargaMapa(opcoes(c), { escrever: () => {}, passos: passos ?? SO_CONJUNTOS });

type Registro = { conjunto: string; geracao: number; sha256_lock: string; carregado_em: Date };
const registro = async (): Promise<Record<string, Registro>> =>
  Object.fromEntries(
    (
      await dono.query<Registro>(
        "select conjunto, geracao, sha256_lock, carregado_em from acervo.mapa_carga_registro order by conjunto",
      )
    ).rows.map((r) => [r.conjunto, r]),
  );
type Conjunto = {
  id: string;
  nome: string;
  versao: string;
  commit: string;
  licenca: string;
  url_licenca: string;
  sha256_lock: string;
  edicao_exibida: string | null;
  carregado_em: Date;
};
const conjuntos = async (): Promise<Record<string, Conjunto>> =>
  Object.fromEntries(
    (await dono.query<Conjunto>("select * from acervo.conjunto_dados order by id")).rows.map(
      (r) => [r.id, r],
    ),
  );

beforeAll(async () => {
  if (emNeon()) return;
  const preparado = await criarBancoPreparado();
  banco = preparado.banco;
  env = preparado.env;
  dono = new pg.Client({ connectionString: banco.url });
  await dono.connect();
}, 180_000);

afterAll(async () => {
  if (emNeon()) return;
  await dono?.end().catch(() => {});
  if (banco) await removerBancoDeExecucao(banco.nome);
});

beforeEach(async () => {
  if (emNeon()) return;
  await dono.query("delete from acervo.mapa_carga_registro");
  await dono.query("delete from acervo.conjunto_dados");
});
afterEach(() => {
  vi.unstubAllEnvs();
  for (const c of cargas.splice(0)) c.limpar();
});

describe.skipIf(emNeon())("a carga do Mapa sob trava e com geração monótona", () => {
  it("a primeira carga grava os três conjuntos e as duas gerações, com o sha256 do arquivo de lock", async () => {
    const c = nova();
    const r = await carregar(c);
    expect(r.alvos.derivados).toMatchObject({
      acao: "rodar",
      geracaoDoLock: 1,
      geracaoDoBanco: null,
    });
    expect(r.alvos.ia.acao).toBe("rodar");
    expect(r.passos).toEqual([{ nome: "conjuntos", inseridos: 3, atualizados: 0 }]);
    expect(codigoDeSaida(r)).toBe(0);

    const regs = await registro();
    // As duas gerações dos alvos e a revisão do crédito de cada conjunto (chave `credito:<id>`).
    expect(Object.keys(regs)).toEqual([
      "credito:origem-a",
      "credito:origem-b",
      "credito:origem-ia",
      "derivados",
      "ia",
    ]);
    expect(regs["credito:origem-a"]?.geracao).toBe(1);
    expect(regs.derivados).toMatchObject({
      geracao: 1,
      sha256_lock: shaDoArquivo(c.lockDerivados),
    });
    expect(regs.ia).toMatchObject({ geracao: 1, sha256_lock: shaDoArquivo(c.lockIa) });

    const cj = await conjuntos();
    expect(Object.keys(cj)).toEqual(["origem-a", "origem-b", "origem-ia"]);
    expect(cj["origem-a"]).toMatchObject({
      nome: "Conjunto origem-a",
      versao: "2026-11-30",
      commit: "commit-origem-a",
      licenca: "CC BY 4.0",
      url_licenca: "https://exemplo.org/licenca",
      edicao_exibida: null,
    });
    for (const linha of Object.values(cj)) expect(linha.sha256_lock).toMatch(/^[0-9a-f]{64}$/);
  });

  it("a mesma geração com o mesmo sha256 não grava nada: inseridos 0, atualizados 0, `carregado_em` intacto", async () => {
    const c = nova();
    await carregar(c);
    const antesReg = await registro();
    const antesCj = await conjuntos();
    const r = await carregar(c);
    expect(r.alvos.derivados.acao).toBe("igual");
    expect(r.alvos.ia.acao).toBe("igual");
    expect(r.passos).toEqual([{ nome: "conjuntos", inseridos: 0, atualizados: 0 }]);
    expect(await registro()).toEqual(antesReg);
    expect(await conjuntos()).toEqual(antesCj);
  });

  it("geração maior no lock: o registro sobe, e só o conjunto cujo arquivo mudou troca de selo", async () => {
    const c = nova();
    await carregar(c);
    const antes = await conjuntos();
    mudarArquivo(c, "derivados", "um.tsv", "a\tb\n7\t8\n", "origem-a");
    const r = await carregar(c);
    expect(r.alvos.derivados).toMatchObject({ acao: "rodar", geracaoDoLock: 2, geracaoDoBanco: 1 });
    expect(r.alvos.ia.acao).toBe("igual");
    expect(r.passos).toEqual([{ nome: "conjuntos", inseridos: 0, atualizados: 1 }]);
    const regs = await registro();
    expect(regs.derivados).toMatchObject({
      geracao: 2,
      sha256_lock: shaDoArquivo(c.lockDerivados),
    });
    expect(regs.ia?.geracao).toBe(1);
    const depois = await conjuntos();
    expect(depois["origem-a"]?.sha256_lock).not.toBe(antes["origem-a"]?.sha256_lock);
    expect(depois["origem-b"]).toEqual(antes["origem-b"]);
    expect(depois["origem-ia"]).toEqual(antes["origem-ia"]);
  });

  it("T-03-25: um build ANTIGO (geração menor) pula o alvo com aviso, sai 0 e não sobrescreve o mais novo", async () => {
    const novo = nova();
    mudarArquivo(novo, "derivados", "um.tsv", "a\tb\n7\t8\n", "origem-a"); // geração 2
    await carregar(novo);
    const antesReg = await registro();
    const antesCj = await conjuntos();
    expect(antesReg.derivados?.geracao).toBe(2);

    // O build anterior: geração 1 e outro conteúdo para o mesmo conjunto, e o crédito dele mudou.
    const antigo = nova();
    const avisos: string[] = [];
    const r = await executarCargaMapa(opcoes(antigo), {
      escrever: (l) => avisos.push(l),
      passos: SO_CONJUNTOS,
    });
    expect(r.alvos.derivados).toMatchObject({ acao: "pular", geracaoDoLock: 1, geracaoDoBanco: 2 });
    expect(r.alvos.ia.acao).toBe("igual");
    // O aviso do alvo e o do passo `conjuntos` (que, com um alvo pulado, não toca conjunto algum).
    expect(r.avisos).toHaveLength(2);
    expect(r.avisos.filter((a) => a.startsWith("aviso: nenhum conjunto foi tocado"))).toHaveLength(
      1,
    );
    expect(
      avisos.some((l) => l.startsWith("aviso: o banco já tem a geração 2 do alvo derivados")),
    ).toBe(true);
    expect(codigoDeSaida(r)).toBe(0);
    expect(await registro()).toEqual(antesReg);
    expect(await conjuntos()).toEqual(antesCj);
  });

  it("a mesma geração com OUTRO sha256 recusa, sem escrever nada", async () => {
    const um = nova();
    await carregar(um);
    const antesReg = await registro();
    const antesCj = await conjuntos();
    // Outro conteúdo na mesma geração 1 (lock refeito à mão, sem a geração subir): não há como saber qual é o mais novo.
    const outro = nova({
      derivados: [{ caminho: "um.tsv", conteudo: "x\ty\n", origemId: "origem-a" }],
    });
    await expect(carregar(outro)).rejects.toThrow(
      /derivados: a geração 1 do lock tem outro sha256/,
    );
    expect(await registro()).toEqual(antesReg);
    expect(await conjuntos()).toEqual(antesCj);
  });

  it("o ambiente trocado recusa sem escrever nada (produção contra o banco `dev`)", async () => {
    vi.stubEnv("VERCEL_ENV", "production");
    const c = nova();
    await expect(carregar(c)).rejects.toMatchObject({ name: "AmbienteRecusado" });
    expect(await registro()).toEqual({});
    expect(await conjuntos()).toEqual({});
  });

  it("um passo que falha desfaz tudo, inclusive os conjuntos e a geração", async () => {
    const c = nova();
    const falha: PassoDeCarga = {
      nome: "falha",
      rodar: async () => {
        throw new Error("passo de teste falhou");
      },
    };
    await expect(carregar(c, [PASSO_CONJUNTOS, falha])).rejects.toThrow("passo de teste falhou");
    expect(await registro()).toEqual({});
    expect(await conjuntos()).toEqual({});
  });

  it("nunca apaga: um conjunto que o lock não cita fica como estava", async () => {
    await dono.query(
      `insert into acervo.conjunto_dados (id, nome, versao, commit, licenca, url_licenca, sha256_lock)
       values ('biblia-livre', 'Bíblia', 'v', 'c', 'CC BY 3.0 BR', 'https://exemplo.org', $1)`,
      ["0".repeat(64)],
    );
    await carregar(nova());
    const cj = await conjuntos();
    expect(Object.keys(cj)).toEqual(["biblia-livre", "origem-a", "origem-b", "origem-ia"]);
    expect(cj["biblia-livre"]?.edicao_exibida).toBeNull();
  });

  it("o conflito de um passo vira código 3 e a transação confirma o resto", async () => {
    const c = nova();
    const conflita: PassoDeCarga = {
      nome: "conflita",
      rodar: async () => ({
        inseridos: 0,
        atualizados: 0,
        conflitos: ["ligacao x: revisada pelo Admin"],
      }),
    };
    const linhas: string[] = [];
    const r = await executarCargaMapa(opcoes(c), {
      escrever: (l) => linhas.push(l),
      passos: [PASSO_CONJUNTOS, conflita],
    });
    expect(codigoDeSaida(r)).toBe(3);
    expect(linhas).toContain("conflito: ligacao x: revisada pelo Admin");
    expect(Object.keys(await registro())).toEqual([
      "credito:origem-a",
      "credito:origem-b",
      "credito:origem-ia",
      "derivados",
      "ia",
    ]);
    expect(Object.keys(await conjuntos())).toHaveLength(3);
  });

  it("o build antigo com o MESMO lock e o crédito antigo não restaura o crédito (rodada 1, ALTA)", async () => {
    const c = nova({ registros: ids({ commit: "antigo", revisao: 1 }) });
    await carregar(c);
    // O registro de crédito muda (commit novo) e a revisão sobe; os dois locks seguem iguais.
    gravarRegistro(c.datasetsYaml, ids({ commit: "novo", revisao: 2 }));
    const novo = await carregar(c);
    expect(novo.passos).toEqual([{ nome: "conjuntos", inseridos: 0, atualizados: 3 }]);
    const depois = await conjuntos();
    expect(depois["origem-a"]?.commit).toBe("novo");
    expect((await registro())["credito:origem-a"]?.geracao).toBe(2);

    // O build ANTIGO (o mesmo lock, o registro de antes) roda de novo: pula os três, avisa e não restaura nada.
    gravarRegistro(c.datasetsYaml, ids({ commit: "antigo", revisao: 1 }));
    const avisos: string[] = [];
    const antigo = await executarCargaMapa(opcoes(c), {
      escrever: (l) => avisos.push(l),
      passos: SO_CONJUNTOS,
    });
    expect(antigo.passos).toEqual([{ nome: "conjuntos", inseridos: 0, atualizados: 0 }]);
    expect(antigo.avisos).toHaveLength(3);
    expect(avisos.filter((l) => l.includes("revisão do crédito mais nova"))).toHaveLength(3);
    expect(codigoDeSaida(antigo)).toBe(0);
    expect(await conjuntos()).toEqual(depois);
    expect((await registro())["credito:origem-a"]?.geracao).toBe(2);
  });

  it("a MESMA revisão do crédito com outro conteúdo recusa, sem escrever nada (a revisão tem de subir)", async () => {
    const c = nova({ registros: ids({ commit: "um", revisao: 1 }) });
    await carregar(c);
    const antesReg = await registro();
    const antesCj = await conjuntos();
    gravarRegistro(c.datasetsYaml, ids({ commit: "outro", revisao: 1 }));
    await expect(carregar(c)).rejects.toThrow("credito mudou sem a revisao subir: origem-a");
    expect(await registro()).toEqual(antesReg);
    expect(await conjuntos()).toEqual(antesCj);
  });

  it("conjunto com arquivos nos DOIS alvos: o build antigo, com um alvo pulado, não reescreve a linha compartilhada (rodada 1, ALTA)", async () => {
    const compartilhado = {
      derivados: [{ caminho: "um.tsv", conteudo: "antigo\n", origemId: "origem-a" }],
      ia: [{ caminho: "nomes.yaml", conteudo: "nomes: [um]\n", origemId: "origem-a" }],
    };
    // O build novo: derivados na geração 2, crédito novo (revisão 2). Estado esperado: selo com os DOIS alvos.
    const novo = nova({
      ...compartilhado,
      registros: [{ id: "origem-a", commit: "novo", revisao: 2 }],
    });
    mudarArquivo(novo, "derivados", "um.tsv", "novo\n", "origem-a");
    await carregar(novo);
    const antesReg = await registro();
    const antesCj = await conjuntos();
    expect(antesReg.derivados?.geracao).toBe(2);
    expect(antesCj["origem-a"]?.commit).toBe("novo");

    // O build antigo: derivados na geração 1, ia na mesma, e o MESMO crédito (só o alvo é velho: o selo é o que mudaria).
    // `derivados` é pulado.
    const antigo = nova({
      ...compartilhado,
      registros: [{ id: "origem-a", commit: "novo", revisao: 2 }],
    });
    const r = await carregar(antigo);
    expect(r.alvos.derivados.acao).toBe("pular");
    expect(r.alvos.ia.acao).toBe("igual");
    expect(r.passos).toEqual([{ nome: "conjuntos", inseridos: 0, atualizados: 0 }]);
    expect(r.avisos.some((a) => a.startsWith("aviso: nenhum conjunto foi tocado"))).toBe(true);
    expect(await conjuntos()).toEqual(antesCj);
    expect(await registro()).toEqual(antesReg);
  });

  it("o conjunto que um alvo NOVO passa a citar não é restaurado por um build antigo que não o conhece (rodada 2, ALTA)", async () => {
    // D1 só tem origem-b; I1 tem origem-a; D2 acrescenta origem-a. O build antigo (D1/I1) acha que origem-a é só da IA.
    const ia = [{ caminho: "nomes.yaml", conteudo: "nomes: [um]\n", origemId: "origem-a" }];
    const d1 = [{ caminho: "um.tsv", conteudo: "b\n", origemId: "origem-b" }];
    const registros = [{ id: "origem-a" }, { id: "origem-b" }];
    const completo = nova({ derivados: d1, ia, registros });
    // D2: acrescenta a participação de origem-a nos derivados.
    writeFileSync(path.join(completo.pastaDerivados, "novo.tsv"), "a\n");
    travar("derivados", {
      pasta: completo.pastaDerivados,
      caminhoLock: completo.lockDerivados,
      metadados: {
        "mapa-derivados/novo.tsv": { origem_id: "origem-a", bruto_sha256: "b".repeat(64) },
      },
    });
    await carregar(completo);
    const antesCj = await conjuntos();
    const antesReg = await registro();
    expect(antesReg.derivados?.geracao).toBe(2);

    // Sequência do revisor: o último build é D1/I1, e o selo de origem-a (dois alvos) NÃO pode voltar a ser só o da IA.
    const antigo = nova({ derivados: d1, ia, registros });
    const r = await carregar(antigo);
    expect(r.alvos.derivados.acao).toBe("pular");
    expect(r.alvos.ia.acao).toBe("igual");
    expect(r.passos).toEqual([{ nome: "conjuntos", inseridos: 0, atualizados: 0 }]);
    expect(await conjuntos()).toEqual(antesCj);
    expect(await registro()).toEqual(antesReg);
  });

  it("com um alvo pulado nenhum conjunto é tocado, nem o que só o outro alvo cita", async () => {
    const novo = nova();
    mudarArquivo(novo, "derivados", "um.tsv", "a\tb\n7\t8\n", "origem-a");
    await carregar(novo);
    // Só `ia` muda no build seguinte (geração 2) e o lock de `derivados` é o antigo (geração 1).
    const antigo = nova();
    mudarArquivo(antigo, "ia", "nomes.yaml", "nomes:\n  - dois\n", "origem-ia");
    const antesCj = await conjuntos();
    const r = await carregar(antigo);
    expect(r.alvos.derivados.acao).toBe("pular");
    expect(r.alvos.ia.acao).toBe("rodar");
    expect(r.passos).toEqual([{ nome: "conjuntos", inseridos: 0, atualizados: 0 }]);
    // `origem-ia` só é citada pela IA e o alvo da IA avançou, mas a linha do conjunto espera um build que não esteja atrás.
    expect(await conjuntos()).toEqual(antesCj);
    expect((await registro()).ia?.geracao).toBe(2);
  });

  it("duas cargas simultâneas serializam pela trava `jnf-carga-mapa`; só uma roda de verdade", async () => {
    const c = nova();
    const eventos: string[] = [];
    let travas = 0;
    const lento = (nome: string): PassoDeCarga => ({
      nome: "lento",
      rodar: async () => {
        eventos.push(`inicio ${nome}`);
        // Com a trava em mãos a outra carga espera: o banco mostra UMA trava concedida e a outra aguardando.
        const t = await dono.query<{ concedida: boolean }>(
          `select granted as concedida from pg_locks
            where locktype = 'advisory'
              and database = (select oid from pg_database where datname = current_database())
              and objid::bigint = (hashtext('jnf-carga-mapa')::bigint & 4294967295)`,
        );
        travas = Math.max(travas, t.rows.filter((l) => l.concedida).length);
        await new Promise((resolve) => setTimeout(resolve, 600));
        eventos.push(`fim ${nome}`);
        return { inseridos: 0, atualizados: 0, conflitos: [] };
      },
    });
    const [a, b] = await Promise.all([
      carregar(c, [PASSO_CONJUNTOS, lento("A")]),
      carregar(c, [PASSO_CONJUNTOS, lento("B")]),
    ]);
    // Nunca dois `inicio` seguidos: a segunda só começa depois do `fim` da primeira.
    expect(eventos).toHaveLength(4);
    expect(eventos[0]).toMatch(/^inicio /);
    expect(eventos[1]).toMatch(/^fim /);
    expect(eventos[2]).toMatch(/^inicio /);
    expect(eventos[1]?.slice("fim ".length)).toBe(eventos[0]?.slice("inicio ".length));
    // A trava existia no banco enquanto a primeira rodava (a chave é a do Mapa, nunca a do Acervo).
    expect(travas).toBe(1);
    // Uma rodou de verdade (inseriu os conjuntos e subiu a geração); a outra viu `igual`.
    const acoes = [a.alvos.derivados.acao, b.alvos.derivados.acao].sort();
    expect(acoes).toEqual(["igual", "rodar"]);
    expect(Object.keys(await conjuntos())).toHaveLength(3);
    expect((await registro()).derivados?.geracao).toBe(1);
  }, 30_000);

  it("a trava do Mapa não é a do Acervo: segurar a do Acervo não atrasa a carga do Mapa", async () => {
    const segurando = new pg.Client({ connectionString: banco?.url });
    await segurando.connect();
    try {
      await segurando.query("begin");
      await segurando.query("select pg_advisory_xact_lock(hashtext('jnf-carga-acervo'))");
      const r = await carregar(nova());
      expect(r.alvos.derivados.acao).toBe("rodar");
    } finally {
      await segurando.query("rollback").catch(() => {});
      await segurando.end().catch(() => {});
    }
  });
});
