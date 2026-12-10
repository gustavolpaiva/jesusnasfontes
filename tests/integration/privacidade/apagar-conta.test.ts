import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { obterDb, obterPool } from "@/db/cliente";
import { ErroDeBanco } from "@/db/erro-banco";
import { usuario } from "@/db/schema/fundacao";
import { apagarLivroVencido, apagarPerguntasVencidas } from "@/modules/assistente/purga";
import { removerConta } from "@/modules/privacidade/remover-conta";
import { registrarConclusao } from "@/modules/trilhas/consultas";
import { removerBancoDeExecucao } from "../../support/banco-local";
import {
  type Conta,
  colunasLigadasAConta,
  comoDono,
  contagemDaConta,
  criarTerreno,
  semearConta,
  type Terreno,
  tabelasDoCatalogo,
} from "../../support/conta-completa";
import { criarSessaoDeTeste } from "../../support/sessao-admin-banco";

// Apagar a conta (PRIV-03, ANOT-05): só a conta indicada por ID, nenhuma linha dela em nenhuma tabela
// que o CATÁLOGO liga à conta, as da conta vizinha intactas. Cria e APAGA contas num banco descartável
// só deste arquivo (nunca contra o Neon).

const emNeon = () => inject("alvoBanco") === "neon";

let t: Terreno;

// Plano 04-16: o terreno compartilhado (`conta-completa.ts`) é de outro território e não conhece as duas tabelas do Assistente. Cada conta
// recebe aqui uma pergunta e um aceite (o dono do banco ignora a RLS), com o marcador da conta no texto para provar quem é de quem.
async function semearAssistente(env: Record<string, string>, conta: Conta): Promise<void> {
  await comoDono(env, async (c) => {
    await c.query(
      `insert into privado.assistente_pergunta (estudante_id, modo, pergunta, resposta, versao_instrucoes, motor)
       values ($1, 'resposta', $2, $3::jsonb, 'instrucoes-teste', 'motor-de-teste')`,
      [
        conta.id,
        `pergunta ${conta.marcador}`,
        JSON.stringify({ estado: "ok", nota: conta.marcador }),
      ],
    );
    await c.query(
      `insert into privado.assistente_consentimento (estudante_id, versao, texto_hash) values ($1, 'v1', $2)`,
      [conta.id, `hash-${conta.marcador}`],
    );
  });
}

// Plano 05-07 (PRIV-03, PROP-01, PROP-05; AD5-14): cada conta recebe três Propostas (aprovada, recusada e pendente) com o marcador da conta; a
// decisão passa pela função real do banco com a sessão de um Admin de teste com segundo fator. Texto genérico, nunca de Proposta real.
type Propostas = { aprovada: string; recusada: string; pendente: string };
const propostasDe: Record<string, Propostas> = {};

async function semearProposta(
  c: import("pg").Client,
  conta: { id: string; marcador: string },
  rotulo: string,
  decisao?: { sessao: string; valor: "aprovada" | "recusada" },
): Promise<string> {
  const r = await c.query<{ id: string }>(
    `insert into privado.proposta_de_fonte (estudante_id, autor, titulo, edicao, motivo)
     values ($1, $2, $3, 'edicao-de-teste', $4) returning id`,
    [
      conta.id,
      `autor-${rotulo}-${conta.marcador}`,
      `titulo-${rotulo}-${conta.marcador}`,
      `motivo-${rotulo}-${conta.marcador}`,
    ],
  );
  const id = (r.rows[0] as { id: string }).id;
  if (decisao) {
    await c.query("select admin.decidir_proposta_de_fonte($1, $2, $3, $4)", [
      decisao.sessao,
      id,
      decisao.valor,
      `motivo-da-decisao-${rotulo}-${conta.marcador}`,
    ]);
  }
  return id;
}

async function semearPropostas(
  env: Record<string, string>,
  conta: { id: string; marcador: string },
  sessao: string,
): Promise<Propostas> {
  return comoDono(env, async (c) => {
    const aprovada = await semearProposta(c, conta, "aprovada", { sessao, valor: "aprovada" });
    // 0065: o crédito pedido é dado da pessoa (o nome que ela escolheu), com o marcador da conta no nome.
    await c.query(
      "insert into privado.credito_de_proposta (proposta_id, estudante_id, nome) values ($1, $2, $3)",
      [aprovada, conta.id, conta.marcador],
    );
    return {
      aprovada,
      recusada: await semearProposta(c, conta, "recusada", { sessao, valor: "recusada" }),
      pendente: await semearProposta(c, conta, "pendente"),
    };
  });
}

const contagemDePropostas = (ids: string[]) =>
  comoDono(t.env, async (c) => {
    const r = await c.query<Record<string, number>>(
      `select (select count(*) from privado.proposta_de_fonte where id = any ($1))::int as propostas,
              (select count(*) from admin.decisao_de_proposta_de_fonte where proposta_id = any ($1))::int as decisoes,
              (select count(*) from admin.tarefa_de_ficha where proposta_id = any ($1))::int as tarefas_ligadas`,
      [ids],
    );
    return r.rows[0] as Record<string, number>;
  });

// Plano 06-07 (RET-07, PRIV-03; AD6-01): cada conta recebe três retornos (acatado, recusado e pendente), decididos pela função real do banco.
type Retornos = { acatado: string; recusado: string; pendente: string };
const retornosDe: Record<string, Retornos> = {};

async function semearRetorno(
  c: import("pg").Client,
  conta: { id: string; marcador: string },
  rotulo: string,
  decisao?: { sessao: string; valor: "acatado" | "recusado" },
): Promise<string> {
  const r = await c.query<{ id: string }>(
    `insert into privado.retorno (estudante_id, tipo, alvo, texto) values ($1, 'melhoria', 'mapa', $2) returning id`,
    [conta.id, `texto-do-retorno-${rotulo}-${conta.marcador}`],
  );
  const id = (r.rows[0] as { id: string }).id;
  if (decisao) {
    await c.query("select admin.decidir_retorno($1, $2, $3, $4)", [
      decisao.sessao,
      id,
      decisao.valor,
      `motivo-da-decisao-${rotulo}-${conta.marcador}`,
    ]);
  }
  return id;
}

async function semearRetornos(
  env: Record<string, string>,
  conta: { id: string; marcador: string },
  sessao: string,
): Promise<Retornos> {
  return comoDono(env, async (c) => ({
    acatado: await semearRetorno(c, conta, "acatado", { sessao, valor: "acatado" }),
    recusado: await semearRetorno(c, conta, "recusado", { sessao, valor: "recusado" }),
    pendente: await semearRetorno(c, conta, "pendente"),
  }));
}

const contagemDeRetornos = (ids: string[]) =>
  comoDono(t.env, async (c) => {
    const r = await c.query<Record<string, number>>(
      `select (select count(*) from privado.retorno where id = any ($1))::int as retornos,
              (select count(*) from admin.decisao_de_retorno where retorno_id = any ($1))::int as decisoes`,
      [ids],
    );
    return r.rows[0] as Record<string, number>;
  });

beforeAll(async () => {
  if (emNeon()) return;
  t = await criarTerreno();
  await semearAssistente(t.env, t.a);
  await semearAssistente(t.env, t.b);
  const admin = await comoDono(t.env, (c) => criarSessaoDeTeste(c, "admin-com-segundo-fator"));
  propostasDe[t.a.id] = await semearPropostas(t.env, t.a, admin.sessaoId);
  propostasDe[t.b.id] = await semearPropostas(t.env, t.b, admin.sessaoId);
  retornosDe[t.a.id] = await semearRetornos(t.env, t.a, admin.sessaoId);
  retornosDe[t.b.id] = await semearRetornos(t.env, t.b, admin.sessaoId);
  Object.assign(process.env, t.env);
});

afterAll(async () => {
  if (emNeon()) return;
  await obterPool().end();
  await removerBancoDeExecucao(t.banco.nome);
});

const dormir = (ms: number) => new Promise((resolver) => setTimeout(resolver, ms));

const existe = (id: string) =>
  comoDono(t.env, async (c) => {
    const r = await c.query('select count(*)::int as n from auth."user" where id = $1', [id]);
    return r.rows[0]?.n === 1;
  });

// Espera até alguma consulta do banco deste teste estar bloqueada esperando uma trava.
async function esperarBloqueio(): Promise<void> {
  for (let i = 0; i < 100; i++) {
    const espera = await comoDono(t.env, async (c) => {
      const r = await c.query(
        `select count(*)::int as n from pg_stat_activity
         where datname = current_database() and wait_event_type = 'Lock' and pid <> pg_backend_pid()`,
      );
      return r.rows[0]?.n as number;
    });
    if (espera > 0) return;
    await dormir(50);
  }
  throw new Error("Nenhuma consulta ficou esperando trava: o teste não provou a espera.");
}

describe.skipIf(emNeon())("removerConta", () => {
  it("antes: A e B têm linha em TODA tabela que o catálogo liga à conta (controle positivo da cobertura)", async () => {
    const ligadas = await colunasLigadasAConta(t.env);
    // Tabela nova ligada à conta sem linha de teste em conta-completa.ts faz isto falhar.
    for (const conta of [t.a, t.b]) {
      const contagem = await contagemDaConta(t.env, conta);
      for (const l of ligadas) {
        const nome = `${l.tabela}.${l.coluna}`;
        if (nome === "admin.convite.criado_por") continue; // vale para quem CRIOU o convite (abaixo)
        if (nome === "admin.registro_verificacao.por") continue; // set null: o histórico fica (abaixo)
        if (nome === "admin.decisao_de_proposta_de_fonte.por") continue; // vale para o Admin que DECIDIU (describe do plano 05-07)
        if (nome === "admin.decisao_de_retorno.por") continue; // idem, para o retorno (describe do plano 06-07)
        // Cadastro aberto (06-25, 06-26): quem alterou a chave ou moderou um convite é Admin; set null, o histórico fica.
        if (nome === "admin.cadastro_aberto_config.por") continue;
        if (nome === "admin.cadastro_aberto_historico.por") continue;
        if (nome === "admin.convite.moderado_por") continue;
        expect(
          contagem[nome],
          `${nome}: falta linha de teste de ${conta.marcador}`,
        ).toBeGreaterThan(0);
      }
      expect(contagem["sem-vinculo: convite e verificações"]).toBeGreaterThanOrEqual(4);
      expect(contagem["sem-vinculo: admin.tentativa"]).toBeGreaterThanOrEqual(5);
    }
    // Toda tabela de privado entra nas colunas ligadas (a FK estudante_id → auth.user).
    const privadas = await tabelasDoCatalogo(t.env, "privado");
    const comFk = new Set(ligadas.map((l) => l.tabela.replace("privado.", "")));
    for (const p of privadas) expect(comFk.has(p), `privado.${p}: FK para a conta`).toBe(true);
  });

  it("apagar A leva TODAS as linhas dela do catálogo e deixa a conta vizinha B intacta", async () => {
    // Uma verificação de ficha feita por A: apagar a conta não apaga o histórico.
    await comoDono(t.env, (c) =>
      c.query(
        `insert into admin.registro_verificacao (acao, alvo, hash, por)
         values ('verificar-ficha', 'obra-de-teste', $1, $2)`,
        ["c".repeat(64), t.a.id],
      ),
    );
    const antesB = await contagemDaConta(t.env, t.b);
    const antesA = await contagemDaConta(t.env, t.a);
    expect(Object.values(antesA).every((n) => n >= 0)).toBe(true);

    // Plano 05-07, controle positivo: A e B têm Proposta, decisão e tarefa de ficha antes de apagar.
    const idsA = Object.values(propostasDe[t.a.id] as Propostas);
    const idsB = Object.values(propostasDe[t.b.id] as Propostas);
    expect(await contagemDePropostas(idsA)).toEqual({
      propostas: 3,
      decisoes: 2,
      tarefas_ligadas: 1,
    });
    const tarefaDeA = await comoDono(t.env, async (c) => {
      const r = await c.query(
        "select id, autor, titulo, edicao, estado from admin.tarefa_de_ficha where proposta_id = $1",
        [(propostasDe[t.a.id] as Propostas).aprovada],
      );
      return r.rows[0] as {
        id: string;
        autor: string;
        titulo: string;
        edicao: string;
        estado: string;
      };
    });
    expect(tarefaDeA.autor).toBe(`autor-aprovada-${t.a.marcador}`);

    // Plano 06-07, controle positivo: A e B têm 3 retornos e 2 decisões antes de apagar.
    const retA = Object.values(retornosDe[t.a.id] as Retornos);
    const retB = Object.values(retornosDe[t.b.id] as Retornos);
    expect(await contagemDeRetornos(retA)).toEqual({ retornos: 3, decisoes: 2 });
    expect(await contagemDeRetornos(retB)).toEqual({ retornos: 3, decisoes: 2 });

    expect(await removerConta(t.a.id)).toEqual({ ok: true });

    // Plano 06-07: nenhum retorno nem decisão de A (a cascata leva os dois); os de B intactos.
    expect(await contagemDeRetornos(retA)).toEqual({ retornos: 0, decisoes: 0 });
    expect(await contagemDeRetornos(retB)).toEqual({ retornos: 3, decisoes: 2 });

    // Nenhuma Proposta nem decisão de A (a pendente e a decidida juntas não travaram por restrição); as de B intactas.
    expect(await contagemDePropostas(idsA)).toEqual({
      propostas: 0,
      decisoes: 0,
      tarefas_ligadas: 0,
    });
    expect(await contagemDePropostas(idsB)).toEqual({
      propostas: 3,
      decisoes: 2,
      tarefas_ligadas: 1,
    });
    // A tarefa de ficha de A sobrevive: autor, título e edição da obra, estado rascunho, vínculo nulo.
    const tarefaDepois = await comoDono(t.env, async (c) => {
      const r = await c.query(
        "select autor, titulo, edicao, estado, proposta_id from admin.tarefa_de_ficha where id = $1",
        [tarefaDeA.id],
      );
      return r.rows;
    });
    expect(tarefaDepois).toEqual([
      {
        autor: tarefaDeA.autor,
        titulo: tarefaDeA.titulo,
        edicao: tarefaDeA.edicao,
        estado: "rascunho",
        proposta_id: null,
      },
    ]);

    const depoisA = await contagemDaConta(t.env, t.a);
    for (const [onde, n] of Object.entries(depoisA)) expect(n, `A em ${onde}`).toBe(0);
    expect(await existe(t.a.id)).toBe(false);
    // Sessões, convite e verificações de A: zero (conferido direto, além do catálogo).
    expect(
      await comoDono(t.env, async (c) => {
        const r = await c.query(
          `select (select count(*) from auth.session where user_id = $1)::int as sessoes,
                  (select count(*) from admin.convite where email_norm = $2)::int as convites,
                  (select count(*) from auth.verification where identifier like '%' || $2 || '%')::int as codigos`,
          [t.a.id, t.a.email],
        );
        return r.rows[0];
      }),
    ).toEqual({ sessoes: 0, convites: 0, codigos: 0 });

    // Controle negativo: B ficou exatamente como estava, linha por linha contada.
    expect(await contagemDaConta(t.env, t.b)).toEqual(antesB);
    expect(await existe(t.b.id)).toBe(true);
    // O convite que A criou para uma terceira pessoa continua, só sem o autor (set null).
    const convidado = await comoDono(t.env, async (c) => {
      const r = await c.query("select criado_por from admin.convite where email_norm = $1", [
        t.convidadoPorA,
      ]);
      return r.rows;
    });
    expect(convidado).toEqual([{ criado_por: null }]);
    // O registro de verificação de A continua, sem o nome (D-05: o histórico não some com a conta).
    const registro = await comoDono(t.env, async (c) => {
      const r = await c.query(
        "select por from admin.registro_verificacao where alvo = 'obra-de-teste'",
      );
      return r.rows;
    });
    expect(registro).toEqual([{ por: null }]);
  });

  it("apagar de novo, ou um ID que não existe, não apaga mais nada", async () => {
    const antesB = await contagemDaConta(t.env, t.b);
    expect(await removerConta(t.a.id)).toEqual({ ok: false, erro: "inexistente" });
    expect(await removerConta(randomUUID())).toEqual({ ok: false, erro: "inexistente" });
    expect(await contagemDaConta(t.env, t.b)).toEqual(antesB);
    const usuarios = await obterDb().select({ id: usuario.id }).from(usuario);
    expect(usuarios.map((u) => u.id)).toContain(t.b.id);
  });
});

describe.skipIf(emNeon())(
  "apagar a conta leva o histórico e o aceite do Assistente (plano 04-16, ASST-14)",
  () => {
    const linhas = (id: string) =>
      comoDono(t.env, async (c) => {
        const r = await c.query(
          `select (select count(*) from privado.assistente_pergunta where estudante_id = $1)::int as perguntas,
                (select count(*) from privado.assistente_consentimento where estudante_id = $1)::int as aceites`,
          [id],
        );
        return r.rows[0] as { perguntas: number; aceites: number };
      });

    it("remove as linhas de A nas duas tabelas e não toca as da conta vizinha", async () => {
      const id = randomUUID();
      const conta: Conta = {
        id,
        email: `assistente-${id.slice(0, 8)}@convite.example`,
        marcador: `MARCADOR-assistente-${id}`,
        sessaoId: randomUUID(),
      };
      const vizinha: Conta = {
        id: randomUUID(),
        email: "",
        marcador: "",
        sessaoId: randomUUID(),
      };
      vizinha.email = `vizinha-${vizinha.id.slice(0, 8)}@convite.example`;
      vizinha.marcador = `MARCADOR-vizinha-${vizinha.id}`;
      for (const c of [conta, vizinha]) {
        await semearConta(t.env, c, t);
        await semearAssistente(t.env, c);
      }
      // Controle positivo: antes de apagar, as duas contas têm linha nas duas tabelas.
      expect(await linhas(conta.id)).toEqual({ perguntas: 1, aceites: 1 });
      expect(await linhas(vizinha.id)).toEqual({ perguntas: 1, aceites: 1 });

      expect(await removerConta(conta.id)).toEqual({ ok: true });

      expect(await linhas(conta.id)).toEqual({ perguntas: 0, aceites: 0 });
      expect(await existe(conta.id)).toBe(false);
      // Controle negativo: a vizinha ficou exatamente como estava.
      expect(await linhas(vizinha.id)).toEqual({ perguntas: 1, aceites: 1 });
      expect(await existe(vizinha.id)).toBe(true);
    });
  },
);

describe.skipIf(emNeon())(
  "apagar a conta leva o livro de uso e de recusa do Assistente, na mesma transação (plano 04-21b, ASST-14, PRIV-03)",
  () => {
    const PROVEDOR = "cloudflare-workers-ai";
    const FUNCAO = "acervo.assistente_apagar_do_estudante(uuid)";

    async function contaDoLivro(prefixo: string): Promise<Conta> {
      const id = randomUUID();
      const conta: Conta = {
        id,
        email: `${prefixo}-${id.slice(0, 8)}@convite.example`,
        marcador: `MARCADOR-${prefixo}-${id}`,
        sessaoId: randomUUID(),
      };
      await semearConta(t.env, conta, t);
      await semearAssistente(t.env, conta);
      return conta;
    }

    // O livro não tem chave estrangeira para a conta (0044): duas linhas de uso (dias distintos) e duas de recusa por conta.
    async function semearLivro(estudanteId: string): Promise<void> {
      await comoDono(t.env, async (c) => {
        for (const dias of [0, 1]) {
          await c.query(
            `insert into acervo.assistente_uso_estudante_dia (estudante_id, dia, usado)
             values ($1, (now() at time zone 'America/Sao_Paulo')::date - $2::int, 4)`,
            [estudanteId, dias],
          );
        }
        for (const motivo of ["cota-1", "cota-2"]) {
          await c.query(
            `insert into acervo.assistente_recusa (provedor, motivo, estudante_id) values ($1, $2, $3)`,
            [PROVEDOR, motivo, estudanteId],
          );
        }
      });
    }

    const livro = (id: string) =>
      comoDono(t.env, async (c) => {
        const r = await c.query(
          `select (select count(*) from acervo.assistente_uso_estudante_dia where estudante_id = $1)::int as uso,
                  (select count(*) from acervo.assistente_recusa where estudante_id = $1)::int as recusa`,
          [id],
        );
        return r.rows[0] as { uso: number; recusa: number };
      });

    const restoDoLivro = () =>
      comoDono(t.env, async (c) => {
        const r = await c.query(
          `select (select count(*) from acervo.assistente_recusa where estudante_id is null)::int as recusa_sem_estudante,
                  (select count(*) from acervo.assistente_uso_janela)::int as janelas,
                  (select count(*) from acervo.assistente_provedor)::int as provedores`,
        );
        return r.rows[0] as Record<string, number>;
      });

    it("apagar A leva as linhas do livro de A e deixa as do vizinho B, as recusas sem Estudante e as janelas como estavam", async () => {
      const a = await contaDoLivro("livro-a");
      const b = await contaDoLivro("livro-b");
      await semearLivro(a.id);
      await semearLivro(b.id);
      await comoDono(t.env, (c) =>
        c.query(
          `insert into acervo.assistente_recusa (provedor, motivo, estudante_id) values ($1, 'sem-estudante', null)`,
          [PROVEDOR],
        ),
      );
      // Controle positivo: antes de apagar, as duas contas têm o livro cheio (o teste prova o que a limpeza leva).
      expect(await livro(a.id)).toEqual({ uso: 2, recusa: 2 });
      expect(await livro(b.id)).toEqual({ uso: 2, recusa: 2 });
      const resto = await restoDoLivro();
      expect(resto.recusa_sem_estudante).toBeGreaterThan(0);

      expect(await removerConta(a.id)).toEqual({ ok: true });

      expect(await existe(a.id)).toBe(false);
      expect(await livro(a.id)).toEqual({ uso: 0, recusa: 0 });
      // Controle negativo: nem o vizinho, nem a recusa sem Estudante, nem as janelas, nem os provedores foram tocados.
      expect(await livro(b.id)).toEqual({ uso: 2, recusa: 2 });
      expect(await restoDoLivro()).toEqual(resto);
      expect(await existe(b.id)).toBe(true);
    });

    it("a limpeza do livro falha: a conta NÃO é apagada pela metade (a transação desfaz tudo), e o erro não carrega o id", async () => {
      const a = await contaDoLivro("livro-falha");
      await semearLivro(a.id);
      const antes = await contagemDaConta(t.env, a);
      // O aplicativo perde o direito de executar a função (só neste banco descartável): é a falha mais simples de provocar de verdade.
      await comoDono(t.env, (c) => c.query(`revoke execute on function ${FUNCAO} from jnf_app`));
      try {
        const erro = await removerConta(a.id).catch((e: unknown) => e);
        expect(erro).toBeInstanceOf(ErroDeBanco);
        expect((erro as ErroDeBanco).code).toBe("42501");
        expect(JSON.stringify(erro)).not.toContain(a.id);
        // Nada ficou pela metade: a conta, o histórico, o aceite, o livro e as linhas do catálogo estão como antes.
        expect(await existe(a.id)).toBe(true);
        expect(await livro(a.id)).toEqual({ uso: 2, recusa: 2 });
        expect(await contagemDaConta(t.env, a)).toEqual(antes);
      } finally {
        await comoDono(t.env, (c) => c.query(`grant execute on function ${FUNCAO} to jnf_app`));
      }
      // Controle positivo: com o direito de volta, a mesma remoção termina e leva o livro.
      expect(await removerConta(a.id)).toEqual({ ok: true });
      expect(await existe(a.id)).toBe(false);
      expect(await livro(a.id)).toEqual({ uso: 0, recusa: 0 });
    });

    it("id que não é conta: 'inexistente' e o livro com esse id NÃO é tocado (a limpeza só acompanha a conta removida)", async () => {
      // Linha órfã de ANTES da correção da 0053 (hoje o banco não deixa criar uma): a conta existia, o livro foi gravado e a conta saiu por
      // fora de `removerConta`, deixando o livro (sem chave estrangeira) para trás.
      const orfao = randomUUID();
      await comoDono(t.env, (c) =>
        c.query(`insert into auth."user" (id, email, role) values ($1, $2, 'estudante')`, [
          orfao,
          `orfao-${orfao.slice(0, 8)}@convite.example`,
        ]),
      );
      await semearLivro(orfao);
      await comoDono(t.env, (c) => c.query(`delete from auth."user" where id = $1`, [orfao]));
      expect(await removerConta(orfao)).toEqual({ ok: false, erro: "inexistente" });
      expect(await livro(orfao)).toEqual({ uso: 2, recusa: 2 });
      // limpeza do terreno compartilhado
      await comoDono(t.env, async (c) => {
        await c.query(`delete from acervo.assistente_uso_estudante_dia where estudante_id = $1`, [
          orfao,
        ]);
        await c.query(`delete from acervo.assistente_recusa where estudante_id = $1`, [orfao]);
      });
    });

    it("Admin que é o único não se apaga e o livro dele fica (a recusa vem antes da limpeza)", async () => {
      const id = randomUUID();
      const admin: Conta = {
        id,
        email: `admin-livro-${id.slice(0, 8)}@convite.example`,
        marcador: `MARCADOR-admin-livro-${id}`,
        sessaoId: randomUUID(),
      };
      await semearConta(t.env, admin, t, { admin: true });
      await semearLivro(admin.id);
      expect(await removerConta(admin.id)).toEqual({ ok: false, erro: "unico-admin" });
      expect(await livro(admin.id)).toEqual({ uso: 2, recusa: 2 });
      // Limpeza do terreno compartilhado: este Admin não pode sobrar como "outro Admin" do teste seguinte.
      await comoDono(t.env, async (c) => {
        await c.query(`delete from admin.convite where email_norm = $1`, [admin.email]);
        await c.query(`delete from auth."user" where id = $1`, [admin.id]);
        await c.query(`delete from acervo.assistente_uso_estudante_dia where estudante_id = $1`, [
          admin.id,
        ]);
        await c.query(`delete from acervo.assistente_recusa where estudante_id = $1`, [admin.id]);
      });
    });
  },
);

describe.skipIf(emNeon())("o único Admin não se apaga", () => {
  const criar = async (prefixo: string, admin: boolean): Promise<Conta> => {
    const id = randomUUID();
    const conta = {
      id,
      email: `${prefixo}-${id.slice(0, 8)}@convite.example`,
      marcador: `MARCADOR-${prefixo}-${id}`,
      sessaoId: randomUUID(),
    };
    await semearConta(t.env, conta, t, { admin });
    return conta;
  };

  it("com outro Admin de convite ativo apaga; sozinho, não; convite revogado não conta", async () => {
    // Os Admins de teste são os únicos deste banco: um só Admin sem sucessor é recusado.
    const x = await criar("admin-x", true);
    expect(await removerConta(x.id)).toEqual({ ok: false, erro: "unico-admin" });
    expect(await existe(x.id)).toBe(true);
    expect(await contagemDaConta(t.env, x)).toMatchObject({
      "sem-vinculo: convite e verificações": 4,
    });

    // Um segundo Admin com convite REVOGADO não é sucessor.
    const y = await criar("admin-y", true);
    await comoDono(t.env, (c) =>
      c.query("update admin.convite set estado = 'revogado' where email_norm = $1", [y.email]),
    );
    expect(await removerConta(x.id)).toEqual({ ok: false, erro: "unico-admin" });

    // Reativado, é sucessor: X apaga, e Y, agora único, não.
    await comoDono(t.env, (c) =>
      c.query("update admin.convite set estado = 'aceito' where email_norm = $1", [y.email]),
    );
    expect(await removerConta(x.id)).toEqual({ ok: true });
    expect(await removerConta(y.id)).toEqual({ ok: false, erro: "unico-admin" });
    expect(await existe(y.id)).toBe(true);
  });

  it("um Estudante comum apaga sem depender de nenhum Admin", async () => {
    const e = await criar("estudante-solto", false);
    expect(await removerConta(e.id)).toEqual({ ok: true });
  });
});

describe.skipIf(emNeon())("apagar ao mesmo tempo que outra aba grava", () => {
  async function contaNova(prefixo: string): Promise<Conta> {
    const id = randomUUID();
    const conta = {
      id,
      email: `${prefixo}-${id.slice(0, 8)}@convite.example`,
      marcador: `MARCADOR-${prefixo}-${id}`,
      sessaoId: randomUUID(),
    };
    await semearConta(t.env, conta, t);
    return conta;
  }

  const linhasDeConclusao = (id: string) =>
    comoDono(t.env, async (c) => {
      const r = await c.query(
        "select count(*)::int as n from privado.conclusao where estudante_id = $1",
        [id],
      );
      return r.rows[0]?.n as number;
    });

  // Duas travas, as duas ordens possíveis: a escrita que já passou pela trava de progresso e está no meio,
  // e a escrita que só segura a chave estrangeira (como a posição de leitura). Em ambas a remoção ESPERA
  // a escrita terminar e a cascata a leva: nada de linha órfã.
  it("escrita de progresso em curso: a remoção espera a trava, termina depois e não deixa linha de A", async () => {
    const a = await contaNova("corrida-progresso");
    const antes = await linhasDeConclusao(a.id);
    const { default: pg } = await import("pg");
    const cliente = new pg.Client({ connectionString: t.env.DATABASE_URL_OWNER });
    await cliente.connect();
    try {
      await cliente.query("begin");
      await cliente.query("select pg_advisory_xact_lock(hashtextextended($1, 0))", [
        `jnf-progresso:${a.id}`,
      ]);
      await cliente.query(
        "insert into privado.conclusao (estudante_id, estudo_id, volta) values ($1, $2, 7)",
        [a.id, t.estudos[0]],
      );
      const remocao = removerConta(a.id);
      let terminou = false;
      void remocao.then(() => {
        terminou = true;
      });
      await esperarBloqueio();
      // Controle positivo de que a espera é real: com a escrita aberta, a remoção NÃO terminou.
      await dormir(150);
      expect(terminou).toBe(false);
      expect(await existe(a.id)).toBe(true);
      await cliente.query("commit");
      expect(await remocao).toEqual({ ok: true });
    } finally {
      await cliente.end();
    }
    expect(antes).toBeGreaterThan(0);
    expect(await linhasDeConclusao(a.id)).toBe(0);
    expect(await existe(a.id)).toBe(false);
  });

  it("escrita que só segura a chave estrangeira (sem a trava de progresso): a remoção espera e leva a linha", async () => {
    const a = await contaNova("corrida-fk");
    const { default: pg } = await import("pg");
    const cliente = new pg.Client({ connectionString: t.env.DATABASE_URL_OWNER });
    await cliente.connect();
    try {
      await cliente.query("begin");
      await cliente.query(
        "insert into privado.conclusao (estudante_id, estudo_id, volta) values ($1, $2, 8)",
        [a.id, t.estudos[1]],
      );
      const remocao = removerConta(a.id);
      let terminou = false;
      void remocao.then(() => {
        terminou = true;
      });
      await esperarBloqueio();
      await dormir(150);
      expect(terminou).toBe(false);
      await cliente.query("commit");
      expect(await remocao).toEqual({ ok: true });
    } finally {
      await cliente.end();
    }
    expect(await linhasDeConclusao(a.id)).toBe(0);
  });

  it("escrita DEPOIS de apagar: a chave estrangeira recusa (23503, constraint de estudante_id), sem linha órfã e sem erro cru", async () => {
    const a = await contaNova("corrida-depois");
    expect(await removerConta(a.id)).toEqual({ ok: true });
    const erro = await registrarConclusao(a.id, t.estudos[0]).catch((e: unknown) => e);
    // É o erro SANEADO da camada de banco (sem consulta nem parâmetros), que as ações de progresso
    // traduzem em "sessão encerrada".
    expect(erro).toBeInstanceOf(ErroDeBanco);
    expect((erro as ErroDeBanco).code).toBe("23503");
    expect((erro as ErroDeBanco).constraint).toContain("estudante_id");
    expect(JSON.stringify(erro)).not.toContain(a.id);
    expect(await linhasDeConclusao(a.id)).toBe(0);
  });
});

// A purga de retenção pelo papel da APLICAÇÃO (`jnf_app`, o do cron), sobre as funções da 0051 (plano 04-21b): o que a rota dispara.
// Cada leitura aqui é de linhas com RÓTULO escrito no teste, nunca texto de Estudante.
describe.skipIf(emNeon())(
  "a purga de retenção pelo papel da aplicação (plano 04-21b, ASST-14)",
  () => {
    const PROVEDOR = "cloudflare-workers-ai";

    it("apaga o vencido (histórico, uso, recusa e janelas), conta só o que apagou, deixa o recente e zera na segunda chamada", async () => {
      const id = randomUUID();
      const conta: Conta = {
        id,
        email: `purga-${id.slice(0, 8)}@convite.example`,
        marcador: `MARCADOR-purga-${id}`,
        sessaoId: randomUUID(),
      };
      await semearConta(t.env, conta, t);
      await comoDono(t.env, async (c) => {
        for (const [horas, rotulo] of [
          [2184, "vencida"], // 91 dias
          [24, "recente"],
        ] as const) {
          await c.query(
            `insert into privado.assistente_pergunta (estudante_id, criada_em, modo, pergunta, resposta, versao_instrucoes)
           values ($1, now() - make_interval(hours => $2::int), 'resposta', $3, '{"estado":"ok"}'::jsonb, 'instrucoes-teste')`,
            [id, horas, `rotulo-${rotulo}`],
          );
        }
        for (const dias of [91, 1]) {
          await c.query(
            `insert into acervo.assistente_uso_estudante_dia (estudante_id, dia, usado)
           values ($1, (now() at time zone 'America/Sao_Paulo')::date - $2::int, 1)`,
            [id, dias],
          );
        }
        for (const [horas, motivo] of [
          [2184, "vencida"],
          [24, "recente"],
        ] as const) {
          await c.query(
            `insert into acervo.assistente_recusa (provedor, motivo, em, estudante_id)
           values ($1, $2, now() - make_interval(hours => $3::int), $4)`,
            [PROVEDOR, motivo, horas, id],
          );
        }
        // janela de minuto com 3 dias (vence com 2) e de dia recente
        await c.query(
          `insert into acervo.assistente_uso_janela (provedor, dimensao, janela, inicio, usado)
         values ($1, 'pedidos', 'minuto', now() - interval '72 hours', 1), ($1, 'pedidos', 'dia', now() - interval '1 hour', 1)`,
          [PROVEDOR],
        );
      });
      const restante = () =>
        comoDono(t.env, async (c) => {
          const r = await c.query(
            `select (select count(*) from privado.assistente_pergunta where estudante_id = $1 and pergunta = 'rotulo-vencida')::int as p_venc,
                  (select count(*) from privado.assistente_pergunta where estudante_id = $1 and pergunta = 'rotulo-recente')::int as p_rec,
                  (select count(*) from acervo.assistente_uso_estudante_dia where estudante_id = $1)::int as uso,
                  (select count(*) from acervo.assistente_recusa where estudante_id = $1 and motivo = 'vencida')::int as r_venc,
                  (select count(*) from acervo.assistente_recusa where estudante_id = $1 and motivo = 'recente')::int as r_rec,
                  (select count(*) from acervo.assistente_uso_janela where janela = 'minuto')::int as j_min,
                  (select count(*) from acervo.assistente_uso_janela where janela = 'dia')::int as j_dia`,
            [id],
          );
          return r.rows[0] as Record<string, number>;
        });
      expect(await restante()).toEqual({
        p_venc: 1,
        p_rec: 1,
        uso: 2,
        r_venc: 1,
        r_rec: 1,
        j_min: 1,
        j_dia: 1,
      });

      const historico = await apagarPerguntasVencidas();
      const livro = await apagarLivroVencido();

      // as contagens são números (o driver devolve bigint como texto) e contam ao menos o que o teste semeou
      expect(historico).toBeGreaterThanOrEqual(1);
      expect(livro.usoEstudanteDia).toBeGreaterThanOrEqual(1);
      expect(livro.recusa).toBeGreaterThanOrEqual(1);
      expect(livro.janelaMinuto).toBeGreaterThanOrEqual(1);
      for (const n of [historico, ...Object.values(livro)])
        expect(Number.isSafeInteger(n)).toBe(true);
      // o vencido saiu; o recente e a janela do dia ficaram
      expect(await restante()).toEqual({
        p_venc: 0,
        p_rec: 1,
        uso: 1,
        r_venc: 0,
        r_rec: 1,
        j_min: 0,
        j_dia: 1,
      });

      // segunda chamada: nada a apagar, tudo zero
      expect(await apagarPerguntasVencidas()).toBe(0);
      expect(await apagarLivroVencido()).toEqual({
        usoEstudanteDia: 0,
        recusa: 0,
        janelaMinuto: 0,
        janelaDia: 0,
        janelaMes: 0,
      });
    });
  },
);

describe.skipIf(emNeon())(
  "apagar a conta e a Proposta de fonte (plano 05-07, PRIV-03, AD5-14)",
  () => {
    it("controle negativo da prova: com a cascata trocada por 'sem ação', apagar a conta falha (a prova discrimina)", async () => {
      await comoDono(t.env, async (c) => {
        const aluno = await criarSessaoDeTeste(c, "estudante");
        await semearProposta(c, { id: aluno.usuarioId, marcador: "controle" }, "controle");
        await c.query("begin");
        try {
          await c.query(
            `alter table privado.proposta_de_fonte
             drop constraint proposta_de_fonte_estudante_fk,
             add constraint proposta_de_fonte_estudante_fk foreign key (estudante_id) references auth."user" (id)`,
          );
          let codigo = "";
          try {
            await c.query('delete from auth."user" where id = $1', [aluno.usuarioId]);
          } catch (erro) {
            codigo = (erro as { code?: string }).code ?? "";
          }
          expect(codigo).toBe("23503");
        } finally {
          await c.query("rollback");
        }
        // O desfazer valeu: a cascata original voltou e a conta de controle ainda existe.
        const r = await c.query(
          `select confdeltype from pg_constraint where conname = 'proposta_de_fonte_estudante_fk'`,
        );
        expect(r.rows).toEqual([{ confdeltype: "c" }]);
      });
    });

    it("apagar a conta do Admin que decidiu mantém a decisão e deixa `por` nulo; a Proposta do Estudante segue", async () => {
      const { adminA, adminB, aluno } = await comoDono(t.env, async (c) => ({
        adminA: await criarSessaoDeTeste(c, "admin-com-segundo-fator"),
        adminB: await criarSessaoDeTeste(c, "admin-com-segundo-fator"),
        aluno: await criarSessaoDeTeste(c, "estudante"),
      }));
      // Precondição própria: o outro Admin precisa de convite aceito para contar como "outro Admin" (senão `unico-admin`, e o teste
      // dependeria de um Admin deixado por outro teste).
      await comoDono(t.env, (c) =>
        c.query(
          `insert into admin.convite (email_norm, estado, aceito_em)
         select email, 'aceito', now() from auth."user" where id = $1`,
          [adminB.usuarioId],
        ),
      );
      const conta = { id: aluno.usuarioId, marcador: `MARCADOR-admin-${aluno.usuarioId}` };
      const decidida = await comoDono(t.env, (c) =>
        semearProposta(c, conta, "decidida", { sessao: adminA.sessaoId, valor: "aprovada" }),
      );
      const porDe = () =>
        comoDono(t.env, async (c) => {
          const r = await c.query(
            "select por, decisao from admin.decisao_de_proposta_de_fonte where proposta_id = $1",
            [decidida],
          );
          return r.rows;
        });
      // Controle positivo: antes de apagar, a decisão traz o Admin.
      expect(await porDe()).toEqual([{ por: adminA.usuarioId, decisao: "aprovada" }]);
      expect(await removerConta(adminA.usuarioId)).toEqual({ ok: true });
      expect(await existe(adminA.usuarioId)).toBe(false);
      expect(await porDe()).toEqual([{ por: null, decisao: "aprovada" }]);
      expect(await contagemDePropostas([decidida])).toEqual({
        propostas: 1,
        decisoes: 1,
        tarefas_ligadas: 1,
      });
      // O outro Admin e a conta do Estudante seguem existindo.
      expect(await existe(adminB.usuarioId)).toBe(true);
      expect(await existe(aluno.usuarioId)).toBe(true);
    });
  },
);

describe.skipIf(emNeon())(
  "apagar a conta e o retorno (plano 06-07, RET-07, PRIV-03, AD6-01)",
  () => {
    it("apagar a conta do Admin que decidiu mantém a decisão do retorno com `por` nulo e o motivo intacto; o retorno do Estudante segue", async () => {
      const { adminA, adminB, aluno } = await comoDono(t.env, async (c) => ({
        adminA: await criarSessaoDeTeste(c, "admin-com-segundo-fator"),
        adminB: await criarSessaoDeTeste(c, "admin-com-segundo-fator"),
        aluno: await criarSessaoDeTeste(c, "estudante"),
      }));
      // Precondição própria: o outro Admin precisa de convite aceito, senão `unico-admin`.
      await comoDono(t.env, (c) =>
        c.query(
          `insert into admin.convite (email_norm, estado, aceito_em)
         select email, 'aceito', now() from auth."user" where id = $1`,
          [adminB.usuarioId],
        ),
      );
      const conta = { id: aluno.usuarioId, marcador: `MARCADOR-ret-admin-${aluno.usuarioId}` };
      const decidido = await comoDono(t.env, (c) =>
        semearRetorno(c, conta, "decidido", { sessao: adminA.sessaoId, valor: "acatado" }),
      );
      const linha = () =>
        comoDono(t.env, async (c) => {
          const r = await c.query(
            "select por, decisao, motivo from admin.decisao_de_retorno where retorno_id = $1",
            [decidido],
          );
          return r.rows;
        });
      const motivo = `motivo-da-decisao-decidido-${conta.marcador}`;
      // Controle positivo: antes de apagar, a decisão traz o Admin.
      expect(await linha()).toEqual([{ por: adminA.usuarioId, decisao: "acatado", motivo }]);
      expect(await removerConta(adminA.usuarioId)).toEqual({ ok: true });
      expect(await existe(adminA.usuarioId)).toBe(false);
      expect(await linha()).toEqual([{ por: null, decisao: "acatado", motivo }]);
      expect(await contagemDeRetornos([decidido])).toEqual({ retornos: 1, decisoes: 1 });
      expect(await existe(adminB.usuarioId)).toBe(true);
      expect(await existe(aluno.usuarioId)).toBe(true);
    });

    it("controle negativo da prova: com a cascata trocada por 'sem ação', apagar a conta falha (a prova discrimina)", async () => {
      await comoDono(t.env, async (c) => {
        const aluno = await criarSessaoDeTeste(c, "estudante");
        await semearRetorno(c, { id: aluno.usuarioId, marcador: "controle" }, "controle");
        await c.query("begin");
        try {
          await c.query(
            `alter table privado.retorno
           drop constraint retorno_estudante_fk,
           add constraint retorno_estudante_fk foreign key (estudante_id) references auth."user" (id)`,
          );
          let codigo = "";
          try {
            await c.query('delete from auth."user" where id = $1', [aluno.usuarioId]);
          } catch (erro) {
            codigo = (erro as { code?: string }).code ?? "";
          }
          expect(codigo).toBe("23503");
        } finally {
          await c.query("rollback");
        }
        const r = await c.query(
          `select confdeltype from pg_constraint where conname = 'retorno_estudante_fk'`,
        );
        expect(r.rows).toEqual([{ confdeltype: "c" }]);
      });
    });
  },
);
