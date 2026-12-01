import pg from "pg";
import { afterAll, afterEach, beforeAll, describe, expect, inject, it, vi } from "vitest";
import { obterPool } from "@/db/cliente";
import * as comAdminReal from "@/db/com-admin";
import { ErroDeBanco } from "@/db/erro-banco";
import {
  codigoDoErroDeRevisao,
  revisarLigacao,
  revisarLigacaoUmaVez,
} from "@/modules/mapa/revisao";
import { urlDoPapel } from "../../../src/db/url";
import {
  type BancoDeExecucao,
  criarBancoPreparado,
  removerBancoDeExecucao,
} from "../../support/banco-local";
import { type CasoDeSessao, criarSessaoDeTeste } from "../../support/sessao-admin-banco";

// Fase 03, plano 37 (D-06, D-04; MAPA-09; T-03-53 e T-03-54): o módulo que traduz `acervo.mapa_revisar_ligacao` (migração 0043) em códigos
// de aplicação. O banco decide (quem pode, com que versão, o que grava); este módulo só chama pela porta `comAdmin` e traduz. A prova passa
// pelo módulo REAL, com o pool real do aplicativo sobre um banco descartável local (a Ligação não existe no Neon dev até o orquestrador
// aplicar a 0042 e a 0043). Dado sintético: nenhum nome de pessoa, nenhum texto de Passagem.

vi.mock("server-only", () => ({}));
// Conta as chamadas à porta do Admin sem trocá-la: "sem tocar o banco" se prova pelo contador, não por confiança.
vi.mock("@/db/com-admin", async (importar) => {
  const real = await importar<typeof comAdminReal>();
  return { ...real, comAdmin: vi.fn(real.comAdmin) };
});

const emNeon = () => inject("alvoBanco") === "neon";
const MATEUS_14_13 = 40014013;
const MATEUS_14_21 = 40014021;
const MARCOS_6_32 = 41006032;
const MARCOS_6_44 = 41006044;
const LUCAS_9_10 = 42009010;
const LUCAS_9_17 = 42009017;
const ID_INEXISTENTE = "00000000-0000-4000-8000-0000000000bb";

type Linha = {
  tipo: string;
  b_tipo: string;
  b_id: string | null;
  b_inicio: number | null;
  b_fim: number | null;
  origem: string;
  exibir: boolean;
  chave_natural: string;
};

let proxima = 0;
/** Uma Ligação inferida de tema, nascida da carga: `nao_revisada`, oculta (o limiar a escondeu). */
function tema(sobre: Partial<Linha> = {}): Linha {
  proxima += 1;
  return {
    tipo: "tema",
    b_tipo: "tema",
    b_id: "tema-a",
    b_inicio: null,
    b_fim: null,
    origem: "inferida",
    exibir: false,
    chave_natural: `modulo-revisao-${proxima}`,
    ...sobre,
  };
}
/** Uma Ligação inferida de paralela (a ponta B é uma Passagem). */
function paralela(sobre: Partial<Linha> = {}): Linha {
  return tema({
    tipo: "paralela",
    b_tipo: "passagem",
    b_id: null,
    b_inicio: MARCOS_6_32,
    b_fim: MARCOS_6_44,
    exibir: true,
    ...sobre,
  });
}

const SQL_INSERIR = `insert into acervo.mapa_ligacao
  (tipo, a_inicio, a_fim, b_tipo, b_id, b_inicio, b_fim, origem, conjunto_ou_metodo, versao_do_dado, estado_revisao, exibir, chave_natural)
  values ($1, ${MATEUS_14_13}, ${MATEUS_14_21}, $2, $3, $4, $5, $6, 'metodo-de-teste', 'v0', 'nao_revisada', $7, $8)
  returning id, conteudo_hash`;

describe.skipIf(emNeon())("módulo de revisão da Ligação do Mapa (plano 37)", () => {
  let banco: BancoDeExecucao | undefined;
  let env: Record<string, string>;
  let admin: pg.Client;
  let carga: pg.Client;
  let app: pg.Client;
  const sessoes = {} as Record<CasoDeSessao, string>;
  let sessaoA: string;
  let sessaoB: string;
  const espiaDaPorta = vi.mocked(comAdminReal.comAdmin);

  const conectar = async (papel: "carga" | "app") => {
    const c = new pg.Client({ connectionString: urlDoPapel(papel, { agrupada: false }, env) });
    await c.connect();
    return c;
  };

  /** Semeia pela carga (a única que escreve a tabela); devolve o id e o hash que o Admin veria. */
  async function semear(l: Linha): Promise<{ id: string; hash: string }> {
    const r = await carga.query<{ id: string; conteudo_hash: string }>(SQL_INSERIR, [
      l.tipo,
      l.b_tipo,
      l.b_id,
      l.b_inicio,
      l.b_fim,
      l.origem,
      l.exibir,
      l.chave_natural,
    ]);
    const linha = r.rows[0] as { id: string; conteudo_hash: string };
    return { id: linha.id, hash: linha.conteudo_hash };
  }

  async function ler(id: string) {
    const r = await admin.query(
      `select estado_revisao, exibir, b_id, b_inicio, b_fim, valor_anterior, conteudo_hash, revisado_em
         from acervo.mapa_ligacao where id = $1`,
      [id],
    );
    return r.rows[0] as Record<string, unknown>;
  }

  /** O Estudante (jnf_app sem sessão de Admin) enxerga esta Ligação? */
  async function estudanteVe(id: string): Promise<boolean> {
    const r = await app.query("select 1 from acervo.mapa_ligacao where id = $1", [id]);
    return r.rowCount === 1;
  }

  beforeAll(async () => {
    const preparado = await criarBancoPreparado();
    banco = preparado.banco;
    env = preparado.env;
    // O módulo usa o pool do aplicativo (`obterPool`): aponta para o banco descartável.
    Object.assign(process.env, preparado.env);
    admin = new pg.Client({ connectionString: banco.url });
    await admin.connect();
    carga = await conectar("carga");
    app = await conectar("app");
    for (const caso of [
      "admin-com-segundo-fator",
      "admin-sem-segundo-fator",
      "estudante",
      "geracao-antiga",
      "sessao-vencida",
    ] as const) {
      sessoes[caso] = (await criarSessaoDeTeste(admin, caso)).sessaoId;
    }
    sessaoA = (await criarSessaoDeTeste(admin, "admin-com-segundo-fator")).sessaoId;
    sessaoB = (await criarSessaoDeTeste(admin, "admin-com-segundo-fator")).sessaoId;
    // A migração 0046 exige que as pontas da Passagem corrigida existam em `acervo.versiculo`: o banco de teste nasce sem texto.
    await admin.query(
      "insert into acervo.livro (numero, nome, abreviacao, capitulos) values (42, 'Lucas', 'Lc', 24) on conflict do nothing",
    );
    for (const id of [LUCAS_9_10, LUCAS_9_17]) {
      await admin.query(
        "insert into acervo.versiculo (id, livro, capitulo, numero) values ($1, 42, 9, $2) on conflict do nothing",
        [id, id % 1_000],
      );
    }
    for (const id of ["tema-a", "tema-b", "tema-c"]) {
      await carga.query("insert into acervo.mapa_tema (id, nome_pt, ordem) values ($1, $2, 1)", [
        id,
        `Tema ${id}`,
      ]);
    }
  }, 180_000);

  afterEach(() => {
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    for (const c of [carga, app, admin]) await c?.end().catch(() => {});
    await obterPool().end();
    if (banco) await removerBancoDeExecucao(banco.nome);
  });

  describe("o que cada ato devolve e muda", () => {
    it("controle positivo: confirmar passa, muda o estado e a visibilidade que o Estudante vê", async () => {
      const l = await semear(tema());
      expect(await estudanteVe(l.id)).toBe(false);
      const r = await revisarLigacao(sessaoA, { id: l.id, acao: "confirmar", hash: l.hash });
      expect(r.ok).toBe(true);
      if (!r.ok) return;
      expect(r.estado).toBe("confirmada");
      expect(r.revisadoEm).toBeInstanceOf(Date);
      expect(Number.isNaN(r.revisadoEm.getTime())).toBe(false);
      expect(r.valorAnterior).toBeNull();
      expect(r.rotuloAnterior).toBeNull();
      const depois = await ler(l.id);
      expect(depois.estado_revisao).toBe("confirmada");
      expect(r.hash).toBe(depois.conteudo_hash);
      expect(r.hash).not.toBe(l.hash);
      expect(await estudanteVe(l.id)).toBe(true);
    });

    it("corrigir um Tema troca o alvo, guarda o anterior e devolve o nome do Tema de antes", async () => {
      const l = await semear(tema());
      const r = await revisarLigacao(sessaoA, {
        id: l.id,
        acao: "corrigir",
        hash: l.hash,
        novoAlvo: { b_id: "tema-b" },
      });
      expect(r.ok).toBe(true);
      if (!r.ok) return;
      expect(r.estado).toBe("corrigida");
      expect(r.valorAnterior).toEqual({ b_id: "tema-a" });
      expect(r.rotuloAnterior).toBe("Tema tema-a");
      const depois = await ler(l.id);
      expect(depois.b_id).toBe("tema-b");
      expect(depois.exibir).toBe(true);
      expect(r.hash).toBe(depois.conteudo_hash);
      expect(await estudanteVe(l.id)).toBe(true);
    });

    it("corrigir uma Passagem devolve a referência de antes por extenso, sem texto de Passagem", async () => {
      const l = await semear(paralela());
      const r = await revisarLigacao(sessaoA, {
        id: l.id,
        acao: "corrigir",
        hash: l.hash,
        novoAlvo: { b_inicio: LUCAS_9_10, b_fim: LUCAS_9_17 },
      });
      expect(r.ok).toBe(true);
      if (!r.ok) return;
      expect(r.valorAnterior).toEqual({ b_inicio: MARCOS_6_32, b_fim: MARCOS_6_44 });
      expect(r.rotuloAnterior).toBe("Marcos 6:32-44");
      const depois = await ler(l.id);
      expect([depois.b_inicio, depois.b_fim]).toEqual([LUCAS_9_10, LUCAS_9_17]);
    });

    it("remover esconde a Ligação do Estudante e é terminal: o ato seguinte dá `mudou`", async () => {
      const l = await semear(paralela());
      expect(await estudanteVe(l.id)).toBe(true);
      const r = await revisarLigacao(sessaoA, { id: l.id, acao: "remover", hash: l.hash });
      expect(r.ok).toBe(true);
      if (!r.ok) return;
      expect(r.estado).toBe("removida");
      expect(await estudanteVe(l.id)).toBe(false);
      const outra = await revisarLigacao(sessaoA, { id: l.id, acao: "confirmar", hash: r.hash });
      expect(outra).toEqual({ ok: false, codigo: "mudou" });
      expect((await ler(l.id)).estado_revisao).toBe("removida");
    });
  });

  describe("os cinco códigos de erro", () => {
    it("segundo_fator: sessão sem segundo fator, de Estudante, de geração antiga ou vencida não escreve", async () => {
      const l = await semear(tema());
      for (const caso of [
        "admin-sem-segundo-fator",
        "estudante",
        "geracao-antiga",
        "sessao-vencida",
      ] as const) {
        for (const acao of ["confirmar", "remover"] as const) {
          expect(await revisarLigacao(sessoes[caso], { id: l.id, acao, hash: l.hash })).toEqual({
            ok: false,
            codigo: "segundo_fator",
          });
        }
        expect(
          await revisarLigacao(sessoes[caso], {
            id: l.id,
            acao: "corrigir",
            hash: l.hash,
            novoAlvo: { b_id: "tema-b" },
          }),
        ).toEqual({ ok: false, codigo: "segundo_fator" });
      }
      const depois = await ler(l.id);
      expect(depois.estado_revisao).toBe("nao_revisada");
      expect(depois.conteudo_hash).toBe(l.hash);
    });

    it("mudou: hash velho nunca vence, e a linha fica como estava", async () => {
      const l = await semear(tema());
      const primeira = await revisarLigacao(sessaoA, {
        id: l.id,
        acao: "corrigir",
        hash: l.hash,
        novoAlvo: { b_id: "tema-b" },
      });
      expect(primeira.ok).toBe(true);
      const antes = await ler(l.id);
      expect(await revisarLigacao(sessaoA, { id: l.id, acao: "remover", hash: l.hash })).toEqual({
        ok: false,
        codigo: "mudou",
      });
      const depois = await ler(l.id);
      expect(depois.estado_revisao).toBe("corrigida");
      expect(depois.conteudo_hash).toBe(antes.conteudo_hash);
    });

    it("invalido: Ligação extraída, inexistente, alvo igual ao atual, Tema que não existe e Passagem fora dos evangelhos", async () => {
      const extraida = await semear(tema({ origem: "extraida" }));
      expect(
        await revisarLigacao(sessaoA, { id: extraida.id, acao: "confirmar", hash: extraida.hash }),
      ).toEqual({ ok: false, codigo: "invalido" });
      expect(
        await revisarLigacao(sessaoA, {
          id: ID_INEXISTENTE,
          acao: "confirmar",
          hash: "a".repeat(64),
        }),
      ).toEqual({ ok: false, codigo: "invalido" });
      const l = await semear(tema());
      for (const novoAlvo of [{ b_id: "tema-a" }, { b_id: "nao-existe" }]) {
        expect(
          await revisarLigacao(sessaoA, { id: l.id, acao: "corrigir", hash: l.hash, novoAlvo }),
        ).toEqual({ ok: false, codigo: "invalido" });
      }
      const p = await semear(paralela());
      expect(
        await revisarLigacao(sessaoA, {
          id: p.id,
          acao: "corrigir",
          hash: p.hash,
          novoAlvo: { b_inicio: 44001001, b_fim: 44001002 },
        }),
      ).toEqual({ ok: false, codigo: "invalido" });
      expect((await ler(l.id)).estado_revisao).toBe("nao_revisada");
      expect((await ler(p.id)).estado_revisao).toBe("nao_revisada");
    });

    it("falha: o que o módulo não reconhece vira `falha`, e o registro não leva id, hash nem sessão", async () => {
      const l = await semear(tema());
      const saida = vi.spyOn(console, "error").mockImplementation(() => {});
      // Id de sessão que nem é uuid: a porta recusa antes de qualquer SQL, um erro que não é de banco.
      const r = await revisarLigacao("não-é-uuid", { id: l.id, acao: "confirmar", hash: l.hash });
      expect(r).toEqual({ ok: false, codigo: "falha" });
      const registro = JSON.stringify(saida.mock.calls);
      expect(saida).toHaveBeenCalled();
      expect(registro).toContain("mapa-revisar-ligacao");
      for (const segredo of [l.id, l.hash, "não-é-uuid", "tema-a"]) {
        expect(registro).not.toContain(segredo);
      }
      expect((await ler(l.id)).estado_revisao).toBe("nao_revisada");
    });

    it("tradução pura de cada SQLSTATE: 42501, 40001, 40P01, 22023 e o resto", () => {
      expect(codigoDoErroDeRevisao(new ErroDeBanco("42501"))).toBe("segundo_fator");
      expect(codigoDoErroDeRevisao(new ErroDeBanco("40001"))).toBe("mudou");
      expect(codigoDoErroDeRevisao(new ErroDeBanco("22023"))).toBe("invalido");
      // A ordem de trava da função evita o deadlock com a carga; se um escapar, outra transação ganhou: revisão mais recente.
      expect(codigoDoErroDeRevisao(new ErroDeBanco("40P01"))).toBe("revisao_mais_recente");
      // 0A000 (isolamento errado), erro de conexão, restrição e qualquer coisa fora do conhecido: falha.
      for (const codigo of ["0A000", "08006", "23505", "XX000", "desconhecido"]) {
        expect(codigoDoErroDeRevisao(new ErroDeBanco(codigo)), codigo).toBe("falha");
      }
      expect(codigoDoErroDeRevisao(new Error("qualquer"))).toBe("falha");
      expect(codigoDoErroDeRevisao(null)).toBe("falha");
    });
  });

  describe("revisarLigacaoUmaVez: dois cliques no mesmo quadro não escrevem duas vezes", () => {
    it("o mesmo (sessão, id, hash) ao mesmo tempo: uma passa, a outra devolve `mudou` SEM tocar o banco", async () => {
      const l = await semear(tema());
      espiaDaPorta.mockClear();
      const [x, y] = await Promise.all([
        revisarLigacaoUmaVez(sessaoA, { id: l.id, acao: "confirmar", hash: l.hash }),
        revisarLigacaoUmaVez(sessaoA, { id: l.id, acao: "confirmar", hash: l.hash }),
      ]);
      expect([x.ok, y.ok].sort()).toEqual([false, true]);
      expect([x, y].find((r) => !r.ok)).toEqual({ ok: false, codigo: "mudou" });
      // Uma ida ao banco só: a segunda foi barrada na guarda local.
      expect(espiaDaPorta).toHaveBeenCalledTimes(1);
      expect((await ler(l.id)).estado_revisao).toBe("confirmada");
    });

    it("a guarda solta a chave ao terminar (com sucesso e com erro): o clique seguinte vai ao banco", async () => {
      const l = await semear(tema());
      const falhou = await revisarLigacaoUmaVez(sessoes.estudante, {
        id: l.id,
        acao: "confirmar",
        hash: l.hash,
      });
      expect(falhou).toEqual({ ok: false, codigo: "segundo_fator" });
      espiaDaPorta.mockClear();
      const passou = await revisarLigacaoUmaVez(sessaoA, {
        id: l.id,
        acao: "confirmar",
        hash: l.hash,
      });
      expect(passou.ok).toBe(true);
      expect(espiaDaPorta).toHaveBeenCalledTimes(1);
      // Mesmo (sessão, id, hash) de novo, agora velho: a guarda não o segura, o banco o recusa.
      espiaDaPorta.mockClear();
      expect(
        await revisarLigacaoUmaVez(sessaoA, { id: l.id, acao: "confirmar", hash: l.hash }),
      ).toEqual({ ok: false, codigo: "mudou" });
      expect(espiaDaPorta).toHaveBeenCalledTimes(1);
    });

    it("a guarda solta a chave até quando a chamada estoura uma exceção", async () => {
      const l = await semear(tema());
      vi.spyOn(console, "error").mockImplementation(() => {});
      expect(
        await revisarLigacaoUmaVez("não-é-uuid", { id: l.id, acao: "confirmar", hash: l.hash }),
      ).toEqual({ ok: false, codigo: "falha" });
      espiaDaPorta.mockClear();
      expect(
        await revisarLigacaoUmaVez("não-é-uuid", { id: l.id, acao: "confirmar", hash: l.hash }),
      ).toEqual({ ok: false, codigo: "falha" });
      // A segunda NÃO foi barrada pela guarda: chegou à porta (que recusou o id), não ficou presa à primeira.
      expect(espiaDaPorta).toHaveBeenCalledTimes(1);
    });

    it("Ligações ou hashes diferentes ao mesmo tempo não se barram", async () => {
      const a = await semear(tema());
      const b = await semear(tema());
      const [x, y] = await Promise.all([
        revisarLigacaoUmaVez(sessaoA, { id: a.id, acao: "confirmar", hash: a.hash }),
        revisarLigacaoUmaVez(sessaoA, { id: b.id, acao: "remover", hash: b.hash }),
      ]);
      expect(x.ok).toBe(true);
      expect(y.ok).toBe(true);
    });

    it("duas sessões de Admin no mesmo quadro (duas abas): o banco serializa e exatamente uma vence", async () => {
      for (let i = 0; i < 5; i++) {
        const l = await semear(tema());
        const [x, y] = await Promise.all([
          revisarLigacaoUmaVez(sessaoA, { id: l.id, acao: "confirmar", hash: l.hash }),
          revisarLigacaoUmaVez(sessaoB, { id: l.id, acao: "remover", hash: l.hash }),
        ]);
        expect([x.ok, y.ok].filter(Boolean)).toHaveLength(1);
        expect([x, y].find((r) => !r.ok)).toEqual({ ok: false, codigo: "mudou" });
      }
    });
  });
});
