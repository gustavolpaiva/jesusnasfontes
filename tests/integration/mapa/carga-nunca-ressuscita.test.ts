import pg from "pg";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import {
  aplicarLigacao,
  aplicarLote,
  type LinhaDeLigacao,
} from "../../../scripts/mapa/aplicar-ligacao";
import { urlDoPapel } from "../../../src/db/url";
import {
  type BancoDeExecucao,
  criarBancoPreparado,
  removerBancoDeExecucao,
} from "../../support/banco-local";
import { criarSessaoDeTeste } from "../../support/sessao-admin-banco";

// Plano 03-18, D-06 e T-03-29: a carga NUNCA ressuscita uma Ligação que o Admin removeu nem sobrescreve o que ele revisou. O Admin age
// pela função do plano 03-06 (com sessão e hash, como o aplicativo); a carga, pela porta única `aplicarLigacao`. Cada papel usa a
// PRÓPRIA conexão. Banco descartável local; não roda no Neon (a Ligação do Mapa não está lá antes de o orquestrador aplicar as migrações).

const emNeon = () => inject("alvoBanco") === "neon";

type Estado = {
  id: string;
  estado_revisao: string;
  exibir: boolean;
  b_id: string | null;
  votos: number | null;
  versao_do_dado: string;
  valor_anterior: unknown;
  conteudo_hash: string;
  revisado_em: string | null;
};

let proxima = 0;
/** Uma Ligação INFERIDA de tema, como o plano 29 a carregaria (oculta pelo limiar ou à mostra). */
function inferida(sobre: Partial<LinhaDeLigacao> = {}): LinhaDeLigacao {
  proxima += 1;
  return {
    tipo: "tema",
    a_inicio: 40014013 + proxima,
    a_fim: 40014021 + proxima,
    b_tipo: "tema",
    b_id: "tema-a",
    b_inicio: null,
    b_fim: null,
    origem: "inferida",
    conjunto_ou_metodo: "tema-dois-modelos",
    versao_do_dado: "v1",
    votos: 3,
    evento_id: null,
    exibir: true,
    ...sobre,
  };
}

describe.skipIf(emNeon())("a carga nunca ressuscita nem sobrescreve o que o Admin revisou", () => {
  let banco: BancoDeExecucao | undefined;
  let env: Record<string, string>;
  let admin: pg.Client;
  let carga: pg.Client;
  let cargaB: pg.Client;
  let app: pg.Client;
  let sessao: string;

  const conectar = async (papel: "carga" | "app") => {
    const c = new pg.Client({ connectionString: urlDoPapel(papel, { agrupada: false }, env) });
    await c.connect();
    return c;
  };

  /** Uma carga: uma transação, como o carregador faz. */
  async function carregar<T>(c: pg.Client, corpo: (tx: pg.Client) => Promise<T>): Promise<T> {
    await c.query("begin");
    try {
      const r = await corpo(c);
      await c.query("commit");
      return r;
    } catch (e) {
      await c.query("rollback").catch(() => {});
      throw e;
    }
  }

  async function ler(id: string): Promise<Estado> {
    const r = await admin.query<Estado>(
      `select id, estado_revisao, exibir, b_id, votos, versao_do_dado, valor_anterior, conteudo_hash, revisado_em
         from acervo.mapa_ligacao where id = $1`,
      [id],
    );
    return r.rows[0] as Estado;
  }

  const contar = async () =>
    Number((await admin.query("select count(*) as n from acervo.mapa_ligacao")).rows[0].n);

  async function revisar(id: string, acao: string, hash: string, alvo: unknown = null) {
    await app.query("select acervo.mapa_revisar_ligacao($1::uuid, $2::uuid, $3, $4, $5::jsonb)", [
      sessao,
      id,
      acao,
      hash,
      alvo === null ? null : JSON.stringify(alvo),
    ]);
  }

  /** Carrega uma linha pela porta única e devolve id e hash que o Admin veria. */
  async function semear(linha: LinhaDeLigacao): Promise<{ id: string; hash: string }> {
    await carregar(carga, (tx) => aplicarLigacao(tx, linha));
    const r = await admin.query<{ id: string; conteudo_hash: string }>(
      "select id, conteudo_hash from acervo.mapa_ligacao where a_inicio = $1 and a_fim = $2 and b_id = $3",
      [linha.a_inicio, linha.a_fim, linha.b_id],
    );
    const l = r.rows[0] as { id: string; conteudo_hash: string };
    return { id: l.id, hash: l.conteudo_hash };
  }

  /**
   * A versão INGÊNUA da carga, o controle positivo do teste: um `upsert` que escreve tudo e devolve a linha ao estado da origem.
   * É o que a regra do 03-18 existe para impedir; o teste abaixo prova que as afirmações reprovam contra ela.
   */
  async function aplicarIngenuo(tx: pg.Client, l: LinhaDeLigacao, chave: string) {
    await tx.query(
      `insert into acervo.mapa_ligacao
         (tipo, a_inicio, a_fim, b_tipo, b_id, b_inicio, b_fim, origem, conjunto_ou_metodo, versao_do_dado, votos, evento_id, exibir, chave_natural)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
       on conflict (chave_natural) do update
         set b_id = excluded.b_id, exibir = excluded.exibir, votos = excluded.votos, versao_do_dado = excluded.versao_do_dado,
             estado_revisao = 'nao_revisada', revisado_em = null, valor_anterior = null`,
      [
        l.tipo,
        l.a_inicio,
        l.a_fim,
        l.b_tipo,
        l.b_id,
        l.b_inicio,
        l.b_fim,
        l.origem,
        l.conjunto_ou_metodo,
        l.versao_do_dado,
        l.votos,
        l.evento_id,
        l.exibir,
        chave,
      ],
    );
  }

  beforeAll(async () => {
    const preparado = await criarBancoPreparado();
    banco = preparado.banco;
    env = preparado.env;
    admin = new pg.Client({ connectionString: banco.url });
    await admin.connect();
    carga = await conectar("carga");
    cargaB = await conectar("carga");
    app = await conectar("app");
    sessao = (await criarSessaoDeTeste(admin, "admin-com-segundo-fator")).sessaoId;
    for (const id of ["tema-a", "tema-b"])
      await carga.query("insert into acervo.mapa_tema (id, nome_pt, ordem) values ($1, $2, 1)", [
        id,
        `Tema ${id}`,
      ]);
  }, 180_000);

  afterAll(async () => {
    for (const c of [carga, cargaB, app, admin]) await c?.end().catch(() => {});
    if (banco) await removerBancoDeExecucao(banco.nome);
  });

  it("controle positivo: a primeira carga insere, a segunda de linha igual não escreve nada", async () => {
    const linha = inferida();
    const antes = await contar();
    const a = await carregar(carga, (tx) => aplicarLigacao(tx, linha));
    expect(a.acao).toBe("inserir");
    const b = await carregar(carga, (tx) => aplicarLigacao(tx, linha));
    expect(b.acao).toBe("nada");
    expect(await contar()).toBe(antes + 1);
  });

  it("carrega, o Admin REMOVE, carrega de novo: a linha não volta, o conflito é relatado e a vizinha nova entra", async () => {
    const linha = inferida();
    const l = await semear(linha);
    await revisar(l.id, "remover", l.hash);
    const removida = await ler(l.id);
    expect(removida.estado_revisao).toBe("removida");
    expect(removida.exibir).toBe(false);

    const vizinha = inferida({ b_id: "tema-b" });
    const antes = await contar();
    const r = await carregar(carga, (tx) => aplicarLote(tx, [linha, vizinha]));

    expect(r.conflitos).toEqual([l.id]);
    expect(r.inseridos).toBe(1);
    expect(r.atualizados).toBe(0);
    expect(await contar()).toBe(antes + 1);
    const depois = await ler(l.id);
    expect(depois).toEqual(removida); // intacta, inclusive o hash e a data
    // O Estudante (sem sessão) continua sem ver a linha removida.
    expect(
      (await app.query("select 1 from acervo.mapa_ligacao where id = $1", [l.id])).rowCount,
    ).toBe(0);
  });

  it("removida: mesmo com a linha nova TODA diferente (votos, versão, exibir) nada muda", async () => {
    const linha = inferida({ exibir: false });
    const l = await semear(linha);
    await revisar(l.id, "remover", l.hash);
    const removida = await ler(l.id);
    const r = await carregar(carga, (tx) =>
      aplicarLigacao(tx, { ...linha, votos: 99, versao_do_dado: "v2", exibir: true }),
    );
    expect(r).toEqual({ acao: "conflito", id: l.id });
    expect(await ler(l.id)).toEqual(removida);
  });

  it("carrega, o Admin CORRIGE, carrega de novo: a linha corrigida fica e a original NÃO é recriada", async () => {
    const linha = inferida();
    const l = await semear(linha);
    await revisar(l.id, "corrigir", l.hash, { b_id: "tema-b" });
    const corrigida = await ler(l.id);
    expect(corrigida.estado_revisao).toBe("corrigida");
    expect(corrigida.b_id).toBe("tema-b");
    const antes = await contar();

    const r = await carregar(carga, (tx) => aplicarLigacao(tx, linha));

    expect(r).toEqual({ acao: "conflito", id: l.id });
    expect(await contar()).toBe(antes); // a original (b_id tema-a) não voltou a existir
    expect(await ler(l.id)).toEqual(corrigida);
    const original = await admin.query(
      "select 1 from acervo.mapa_ligacao where a_inicio = $1 and b_id = 'tema-a'",
      [linha.a_inicio],
    );
    expect(original.rowCount).toBe(0);
  });

  it("carrega, o Admin CONFIRMA, carrega de novo com votos e `exibir` novos: só o metadado muda", async () => {
    const linha = inferida({ exibir: false });
    const l = await semear(linha);
    await revisar(l.id, "confirmar", l.hash);
    const confirmada = await ler(l.id);
    expect(confirmada.estado_revisao).toBe("confirmada");
    expect(confirmada.exibir).toBe(true); // o Admin a pôs à mostra

    // A carga recalcula `exibir = false` (o limiar subiu) e traz votos e versão novos.
    const r = await carregar(carga, (tx) =>
      aplicarLigacao(tx, { ...linha, exibir: false, votos: 9, versao_do_dado: "v2" }),
    );
    expect(r).toEqual({ acao: "atualizar", id: l.id });
    const depois = await ler(l.id);
    expect(depois.votos).toBe(9);
    expect(depois.versao_do_dado).toBe("v2");
    expect(depois.exibir).toBe(true); // intacto
    expect(depois.estado_revisao).toBe("confirmada"); // intacto
    expect(depois.revisado_em).toEqual(confirmada.revisado_em);
    // O hash cobre estado e `exibir`, não votos nem versão: um ato do Admin ainda pendente com o hash que ele leu segue valendo.
    expect(depois.conteudo_hash).toBe(confirmada.conteudo_hash);
  });

  it("nao_revisada: a carga atualiza o que mudou (e o hash muda, para o Admin que leu a versão velha)", async () => {
    const linha = inferida({ exibir: false });
    const l = await semear(linha);
    const antes = await ler(l.id);
    const r = await carregar(carga, (tx) =>
      aplicarLigacao(tx, { ...linha, exibir: true, votos: 4 }),
    );
    expect(r).toEqual({ acao: "atualizar", id: l.id });
    const depois = await ler(l.id);
    expect(depois.exibir).toBe(true);
    expect(depois.votos).toBe(4);
    expect(depois.estado_revisao).toBe("nao_revisada");
    expect(depois.conteudo_hash).not.toBe(antes.conteudo_hash);
  });

  it("o conflito não desfaz o resto da carga (a transação confirma a vizinha e a atualização)", async () => {
    const removivel = inferida();
    const atualizavel = inferida({ exibir: false });
    const a = await semear(removivel);
    const b = await semear(atualizavel);
    await revisar(a.id, "remover", a.hash);
    const novaVizinha = inferida({ b_id: "tema-b" });
    const r = await carregar(carga, (tx) =>
      aplicarLote(tx, [removivel, { ...atualizavel, exibir: true }, novaVizinha]),
    );
    expect(r).toMatchObject({ inseridos: 1, atualizados: 1, conflitos: [a.id] });
    expect((await ler(b.id)).exibir).toBe(true);
  });

  it("duas cargas ao mesmo tempo, com a mesma linha nova, criam UMA linha só (defesa em profundidade)", async () => {
    const linha = inferida();
    const antes = await contar();
    const [x, y] = await Promise.all([
      carregar(carga, (tx) => aplicarLigacao(tx, linha)),
      carregar(cargaB, (tx) => aplicarLigacao(tx, linha)),
    ]);
    expect([x.acao, y.acao].sort()).toEqual(["inserir", "nada"]);
    expect(await contar()).toBe(antes + 1);
  });

  it("chave repetida no mesmo lote reprova (duas linhas da mesma chave oscilariam a cada carga)", async () => {
    const linha = inferida();
    await expect(
      carregar(carga, (tx) => aplicarLote(tx, [linha, { ...linha, votos: 8 }])),
    ).rejects.toThrow(/chave natural repetida/);
  });

  it("CONTROLE: a versão ingênua (upsert que escreve tudo) ressuscita a removida; as mesmas afirmações reprovam", async () => {
    const linha = inferida();
    const l = await semear(linha);
    await revisar(l.id, "remover", l.hash);
    expect((await ler(l.id)).estado_revisao).toBe("removida");

    const { chaveNatural } = await import("../../../scripts/mapa/aplicar-ligacao");
    await carregar(carga, (tx) => aplicarIngenuo(tx, linha, chaveNatural(linha)));

    const depois = await ler(l.id);
    // As afirmações do teste "REMOVE, carrega de novo" não valeriam: a linha voltou.
    expect(depois.estado_revisao).not.toBe("removida");
    expect(depois.exibir).toBe(true);
    expect(
      (await app.query("select 1 from acervo.mapa_ligacao where id = $1", [l.id])).rowCount,
    ).toBe(1);
  });
});
