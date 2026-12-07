import { randomUUID } from "node:crypto";
import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { obterPool } from "@/db/cliente";
import { fabricarComAssistente } from "@/db/com-assistente";
import { buscarNoAcervo } from "@/modules/acervo/busca";
import { listarFontesPorNivel } from "@/modules/acervo/consultas-lista";
import { fabricarRecuperar } from "@/modules/assistente/recuperacao";
import { urlDoPapel } from "../../../src/db/url";
import { MARCA_EN, MARCA_PT, semearAcervoDoAssistente } from "../../support/acervo-do-assistente";
import {
  type BancoDeExecucao,
  criarBancoPreparado,
  removerBancoDeExecucao,
} from "../../support/banco-local";
import { type CasoDeSessao, criarSessaoDeTeste } from "../../support/sessao-admin-banco";

// Plano 05-23 (PROP-04; AD5-03, AD5-13; T-05-64, T-05-65): aprovar uma Proposta de fonte NÃO publica nada. Comparações antes e depois, em todo
// lugar por onde um Estudante ou o Assistente leria: toda tabela de `acervo` (lida do catálogo), a lista, a busca e a recuperação.
// Banco descartável EXCLUSIVO deste arquivo (declarado): só por isso a contagem por tabela pode ser exata; nada fora dele é tocado e não roda
// no Neon. Palavras inventadas e fixas; o texto da Proposta nunca vai a log, a erro nem a URL.

const emNeon = () => inject("alvoBanco") === "neon";

const PROPOSTA = "privado.proposta_de_fonte";
const DECISAO = "admin.decisao_de_proposta_de_fonte";
const TAREFA = "admin.tarefa_de_ficha";
const FUNCAO = "select admin.decidir_proposta_de_fonte($1, $2, $3, $4) as tarefa";
const MOTIVO = "Motivo de teste genérico.";

// Palavras inventadas: não existem em nenhum texto semeado, então qualquer acerto vem da Proposta.
const AUTOR = "Quimerastro Valdivonte";
const TITULO = "Trilocuente Marsupilar";
const EDICAO = "Pentaquerubim";
const MOTIVO_DO_ESTUDANTE = "Gelastrica Ombrifuge.";
const TERMOS = [
  "Quimerastro",
  "Valdivonte",
  AUTOR,
  "Trilocuente",
  "Marsupilar",
  TITULO,
  EDICAO,
  "Gelastrica",
  "Ombrifuge",
];

type Papel = "app" | "assistente";
type Contagens = Record<string, number>;
const codigoDe = (e: unknown) => (e as { code?: string }).code;

describe.skipIf(emNeon())("Proposta de fonte aprovada: nada no Acervo (PROP-04)", () => {
  let banco: BancoDeExecucao | undefined;
  let env: Record<string, string>;
  let dono: pg.Client;
  let carga: pg.Client;
  let migra: pg.Client;
  let app: pg.Client;
  let assistente: pg.Client;
  let poolAssistente: pg.Pool;
  let recuperar: ReturnType<typeof fabricarRecuperar>;
  let sessoes: Record<CasoDeSessao, { sessaoId: string; usuarioId: string }>;
  let admin = "";

  const conectar = async (papel: Papel | "carga" | "migra") => {
    const c = new pg.Client({ connectionString: urlDoPapel(papel, { agrupada: false }, env) });
    await c.connect();
    return c;
  };

  /** Transação do aplicativo, como `comEstudante` e `comAdmin`; o contexto vale só dentro dela. */
  async function como<T>(
    ctx: { estudante?: string; admin?: string },
    fn: (c: pg.Client) => Promise<T>,
  ): Promise<T> {
    await app.query("begin");
    try {
      if (ctx.estudante) {
        await app.query("select set_config('app.estudante_id', $1, true)", [ctx.estudante]);
      }
      if (ctx.admin) {
        await app.query("select set_config('app.sessao_admin', $1, true)", [ctx.admin]);
      }
      const r = await fn(app);
      await app.query("commit");
      return r;
    } catch (erro) {
      await app.query("rollback");
      throw erro;
    }
  }

  const decidir = (proposta: string, decisao: string) =>
    como({}, (c) => c.query<{ tarefa: string | null }>(FUNCAO, [admin, proposta, decisao, MOTIVO]));

  const novoEstudante = async () => {
    const id = randomUUID();
    await dono.query(`insert into auth."user" (id, email, role) values ($1, $2, 'estudante')`, [
      id,
      `e-${id.slice(0, 8)}@exemplo.invalid`,
    ]);
    return id;
  };

  const semear = async (estudante: string) => {
    const r = await dono.query<{ id: string }>(
      `insert into ${PROPOSTA} (estudante_id, autor, titulo, edicao, motivo)
       values ($1, $2, $3, $4, $5) returning id`,
      [estudante, AUTOR, TITULO, EDICAO, MOTIVO_DO_ESTUDANTE],
    );
    return (r.rows[0] as { id: string }).id;
  };

  /** Nomes das tabelas de um esquema, lidos do catálogo (nunca uma lista escrita à mão). */
  async function tabelasDe(esquema: string): Promise<string[]> {
    const r = await dono.query<{ nome: string }>(
      `select c.relname as nome from pg_class c
        where c.relnamespace = $1::regnamespace and c.relkind in ('r', 'p') order by 1`,
      [esquema],
    );
    return r.rows.map((l) => l.nome);
  }

  /** Contagem de linhas de CADA tabela do esquema, no momento da chamada. */
  async function contagens(esquema: string): Promise<Contagens> {
    const saida: Contagens = {};
    for (const nome of await tabelasDe(esquema)) {
      const r = await dono.query<{ n: number }>(
        `select count(*)::int as n from ${dono.escapeIdentifier(esquema)}.${dono.escapeIdentifier(nome)}`,
      );
      saida[nome] = r.rows[0]?.n ?? -1;
    }
    return saida;
  }

  /** Tabelas cuja contagem difere entre dois momentos, com a variação. */
  const diferencas = (antes: Contagens, depois: Contagens): Record<string, number> => {
    const d: Record<string, number> = {};
    for (const nome of new Set([...Object.keys(antes), ...Object.keys(depois)])) {
      const v = (depois[nome] ?? 0) - (antes[nome] ?? 0);
      if (v !== 0) d[nome] = v;
    }
    return d;
  };

  /** O que o Estudante e o Assistente leriam sobre os termos da Proposta, num só retrato. */
  async function retrato() {
    const lista = await listarFontesPorNivel(null);
    const buscas: number[] = [];
    for (const termo of TERMOS) buscas.push((await buscarNoAcervo({ termo })).total);
    const banco_: number[] = [];
    const modulo: number[] = [];
    for (const termo of TERMOS) {
      const r = await assistente.query("select 1 from acervo.recuperar_trechos($1, $2, 50)", [
        termo,
        termo,
      ]);
      banco_.push(r.rows.length);
      modulo.push((await recuperar({ consultaPt: termo, consultaEn: termo, limite: 50 })).length);
    }
    const marcado = await recuperar({ consultaPt: MARCA_PT, consultaEn: MARCA_EN, limite: 50 });
    const marcadoBusca = await buscarNoAcervo({ termo: MARCA_PT });
    return { lista, buscas, banco_, modulo, marcado, marcadoBusca };
  }

  /** Remove só a linha de controle que ESTE teste criou: leitura prévia confere o id e o texto, busca estrita de 1 linha, teto exato de 1. */
  async function desfazerControle(id: string, texto: string) {
    const lida = await dono.query<{ texto: string }>(
      "select texto from acervo.afirmacao where id = $1",
      [id],
    );
    if (lida.rows.length !== 1 || lida.rows[0]?.texto !== texto) {
      throw new Error("controle positivo: a linha registrada não confere; nada foi apagado");
    }
    await dono.query("begin");
    const r = await dono.query("delete from acervo.afirmacao where id = $1 and texto = $2", [
      id,
      texto,
    ]);
    if (r.rowCount !== 1) {
      await dono.query("rollback");
      throw new Error("controle positivo: o teto de 1 linha foi violado; nada foi apagado");
    }
    await dono.query("commit");
  }

  beforeAll(async () => {
    const preparado = await criarBancoPreparado();
    banco = preparado.banco;
    env = preparado.env;
    Object.assign(process.env, env);
    dono = new pg.Client({ connectionString: banco.url });
    await dono.connect();
    app = await conectar("app");
    assistente = await conectar("assistente");
    carga = await conectar("carga");
    migra = await conectar("migra");
    poolAssistente = new pg.Pool({
      connectionString: urlDoPapel("assistente", { agrupada: false }, env),
      max: 2,
    });
    poolAssistente.on("error", () => {});
    recuperar = fabricarRecuperar(
      fabricarComAssistente(
        () => drizzle(poolAssistente),
        async () => undefined,
      ),
    );
    await semearAcervoDoAssistente({ carga, migra });
    const casos: CasoDeSessao[] = ["admin-com-segundo-fator"];
    const lidas = await Promise.all(casos.map((c) => criarSessaoDeTeste(dono, c)));
    sessoes = Object.fromEntries(casos.map((c, i) => [c, lidas[i]])) as typeof sessoes;
    admin = sessoes["admin-com-segundo-fator"].sessaoId;
  }, 120_000);

  afterAll(async () => {
    for (const c of [dono, app, assistente, carga, migra]) await c?.end().catch(() => {});
    await poolAssistente?.end().catch(() => {});
    await obterPool()
      .end()
      .catch(() => {});
    if (banco) await removerBancoDeExecucao(banco.nome);
  });

  describe("nenhuma tabela de `acervo` muda", () => {
    it("o catálogo lista as tabelas de `acervo` (instrumento não vazio)", async () => {
      const nomes = await tabelasDe("acervo");
      expect(nomes.length).toBeGreaterThanOrEqual(8);
      for (const esperado of ["fonte", "ficha", "fonte_paragrafo", "ficha_item", "citacao"]) {
        expect(nomes).toContain(esperado);
      }
      const c = await contagens("acervo");
      expect(c.fonte).toBeGreaterThan(0);
    });

    it("aprovar: contagem de toda tabela de `acervo` igual; em `admin` só a decisão e a tarefa ganham UMA linha cada", async () => {
      const proposta = await semear(await novoEstudante());
      const [acervoAntes, adminAntes] = [await contagens("acervo"), await contagens("admin")];
      const r = await decidir(proposta, "aprovada");
      const [acervoDepois, adminDepois] = [await contagens("acervo"), await contagens("admin")];

      expect(diferencas(acervoAntes, acervoDepois)).toEqual({});
      expect(diferencas(adminAntes, adminDepois)).toEqual({
        decisao_de_proposta_de_fonte: 1,
        tarefa_de_ficha: 1,
      });
      // As linhas da própria execução: UMA decisão aprovada e UMA tarefa em rascunho com o mesmo autor, título e edição.
      const decisoes = await dono.query(`select decisao from ${DECISAO} where proposta_id = $1`, [
        proposta,
      ]);
      expect(decisoes.rows).toEqual([{ decisao: "aprovada" }]);
      const tarefas = await dono.query(
        `select id, estado, autor, titulo, edicao from ${TAREFA} where proposta_id = $1`,
        [proposta],
      );
      expect(tarefas.rows).toEqual([
        { id: r.rows[0]?.tarefa, estado: "rascunho", autor: AUTOR, titulo: TITULO, edicao: EDICAO },
      ]);
    });

    it("recusar: nenhuma tabela de `acervo` muda e nenhuma tarefa nasce", async () => {
      const proposta = await semear(await novoEstudante());
      const [acervoAntes, adminAntes] = [await contagens("acervo"), await contagens("admin")];
      const r = await decidir(proposta, "recusada");
      const [acervoDepois, adminDepois] = [await contagens("acervo"), await contagens("admin")];

      expect(r.rows[0]?.tarefa).toBeNull();
      expect(diferencas(acervoAntes, acervoDepois)).toEqual({});
      expect(diferencas(adminAntes, adminDepois)).toEqual({ decisao_de_proposta_de_fonte: 1 });
      const tarefas = await dono.query(`select 1 from ${TAREFA} where proposta_id = $1`, [
        proposta,
      ]);
      expect(tarefas.rows).toHaveLength(0);
    });

    it("controle positivo: a mesma varredura vê uma inserção em `acervo` (e a desfaz só pelo id registrado)", async () => {
      const id = `controle-${randomUUID()}`;
      const texto = `Afirmação de controle ${randomUUID()}.`;
      const antes = await contagens("acervo");
      await dono.query("insert into acervo.afirmacao (id, texto, texto_hash) values ($1, $2, $3)", [
        id,
        texto,
        "d".repeat(64),
      ]);
      try {
        expect(diferencas(antes, await contagens("acervo"))).toEqual({ afirmacao: 1 });
      } finally {
        await desfazerControle(id, texto);
      }
      expect(diferencas(antes, await contagens("acervo"))).toEqual({});
    });
  });

  describe("lista, busca e recuperação não veem a Proposta", () => {
    it("antes e depois da aprovação: lista igual, busca e recuperação sem acerto; o controle positivo acha", async () => {
      const estudante = await novoEstudante();
      const proposta = await semear(estudante);

      const antes = await retrato();
      await decidir(proposta, "aprovada");
      const depois = await retrato();

      // Controles positivos primeiro: sem eles, "zero" pode ser conexão ou consulta quebrada.
      expect(antes.lista.total).toBeGreaterThanOrEqual(1);
      expect(antes.marcado.length).toBeGreaterThan(0);
      expect(antes.marcadoBusca.total).toBeGreaterThan(0);
      expect(TERMOS.length).toBeGreaterThanOrEqual(9);

      // Nada da Proposta, nos dois momentos.
      for (const r of [antes, depois]) {
        expect(r.buscas).toEqual(TERMOS.map(() => 0));
        expect(r.banco_).toEqual(TERMOS.map(() => 0));
        expect(r.modulo).toEqual(TERMOS.map(() => 0));
        const linhas = r.lista.grupos.flatMap((g) => g.fontes);
        expect(linhas.length).toBe(r.lista.total);
        const vaza = linhas.some((l) =>
          [l.titulo, l.autor ?? "", l.slug].some((t) =>
            ["Quimerastro", "Trilocuente", "Pentaquerubim"].some((p) => t.includes(p)),
          ),
        );
        expect(vaza).toBe(false);
      }

      // O mesmo que antes.
      expect(depois.lista).toEqual(antes.lista);
      expect(depois.marcado).toEqual(antes.marcado);
      expect(depois.marcadoBusca).toEqual(antes.marcadoBusca);
    });
  });

  describe("a tarefa e a Proposta ficam fechadas ao Estudante de outra conta e ao Assistente", () => {
    it("Estudante A não lê decisão nem tarefa da Proposta de B; B lê a própria decisão; Admin lê a tarefa", async () => {
      const [ea, eb] = [await novoEstudante(), await novoEstudante()];
      const deB = await semear(eb);
      await decidir(deB, "aprovada");

      const lidaPorA = await como({ estudante: ea }, (c) =>
        c.query(`select 1 from ${DECISAO} where proposta_id = $1`, [deB]),
      );
      expect(lidaPorA.rows).toHaveLength(0);
      const tarefaPorA = await como({ estudante: ea }, (c) =>
        c.query(`select 1 from ${TAREFA}`).then(
          (r) => r.rows.length,
          (e: unknown) => codigoDe(e),
        ),
      ).catch((e: unknown) => codigoDe(e));
      expect([0, "42501"]).toContain(tarefaPorA);

      // Controles positivos: B lê a própria decisão e o Admin lê a tarefa.
      const lidaPorB = await como({ estudante: eb }, (c) =>
        c.query(`select 1 from ${DECISAO} where proposta_id = $1`, [deB]),
      );
      expect(lidaPorB.rows).toHaveLength(1);
      const lidaPeloAdmin = await como({ admin }, (c) =>
        c.query(`select 1 from ${TAREFA} where proposta_id = $1`, [deB]),
      );
      expect(lidaPeloAdmin.rows).toHaveLength(1);
    });

    it("`jnf_assistente` leva 42501 na tarefa, na decisão e na Proposta; lê o que é dele (controle positivo)", async () => {
      const tabelas = [TAREFA, DECISAO, PROPOSTA];
      expect(tabelas).toHaveLength(3);
      for (const tabela of tabelas) {
        const codigo = await assistente.query(`select 1 from ${tabela}`).then(
          () => "leu",
          (e: unknown) => codigoDe(e),
        );
        expect(codigo, `o Assistente não pode ler ${tabela}`).toBe("42501");
      }
      const ok = await assistente.query("select 1 from acervo.recuperar_trechos($1, $2, 5)", [
        MARCA_PT,
        MARCA_EN,
      ]);
      expect(ok.rows.length).toBeGreaterThan(0);
    });
  });
});
