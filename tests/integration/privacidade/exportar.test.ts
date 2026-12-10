import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { obterPool } from "@/db/cliente";
import { comEstudante } from "@/db/com-estudante";
import { exportarDados } from "@/modules/privacidade/exportar";
import { travarProgresso } from "@/modules/trilhas/consultas";
import { removerBancoDeExecucao } from "../../support/banco-local";
import {
  type Conta,
  comoDono,
  criarTerreno,
  type Terreno,
  tabelasDoCatalogo,
} from "../../support/conta-completa";
import { criarSessaoDeTeste } from "../../support/sessao-admin-banco";

// Exportar (PRIV-03): todos os dados da conta A e nenhum de B. As tabelas vêm do catálogo. Cria contas
// e linhas num banco descartável só deste arquivo, então não roda no Neon.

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

// Plano 05-07 (PRIV-03, PROP-01, PROP-05; AD5-14): Propostas de fonte e decisões. Texto genérico de teste com o marcador da conta; a
// decisão passa pela função real do banco (`admin.decidir_proposta_de_fonte`) com a sessão de um Admin de teste com segundo fator.
let adminDecisor = "";
let adminSessao = "";
const propostasDe: Record<string, { aprovada: string; pendente: string; recusada: string }> = {};

async function semearProposta(
  env: Record<string, string>,
  conta: Conta,
  rotulo: string,
  decisao: { sessao: string; valor: "aprovada" | "recusada"; motivo: string } | null,
  endereco: string | null = null,
): Promise<string> {
  return comoDono(env, async (c) => {
    const r = await c.query<{ id: string }>(
      `insert into privado.proposta_de_fonte (estudante_id, autor, titulo, edicao, motivo, endereco)
       values ($1, $2, $3, $4, $5, $6) returning id`,
      [
        conta.id,
        `autor-${rotulo}-${conta.marcador}`,
        `titulo-${rotulo}-${conta.marcador}`,
        `edicao-${rotulo}`,
        `motivo-da-proposta-${rotulo}-${conta.marcador}`,
        endereco,
      ],
    );
    const id = (r.rows[0] as { id: string }).id;
    if (decisao) {
      await c.query("select admin.decidir_proposta_de_fonte($1, $2, $3, $4)", [
        decisao.sessao,
        id,
        decisao.valor,
        decisao.motivo,
      ]);
    }
    return id;
  });
}

async function semearPropostas(env: Record<string, string>, conta: Conta, sessao: string) {
  const aprovada = await semearProposta(env, conta, "aprovada", {
    sessao,
    valor: "aprovada",
    motivo: `motivo-da-decisao-aprovada-${conta.marcador}`,
  });
  const recusada = await semearProposta(
    env,
    conta,
    "recusada",
    { sessao, valor: "recusada", motivo: `motivo-da-decisao-recusada-${conta.marcador}` },
    "https://exemplo.invalid/obra",
  );
  const pendente = await semearProposta(env, conta, "pendente", null);
  // 0065: o crédito pedido é dado da pessoa (o nome que ela escolheu), com o marcador da conta no nome.
  await comoDono(env, (c) =>
    c.query(
      "insert into privado.credito_de_proposta (proposta_id, estudante_id, nome) values ($1, $2, $3)",
      [aprovada, conta.id, conta.marcador],
    ),
  );
  propostasDe[conta.id] = { aprovada, pendente, recusada };
}

// Plano 06-07 (PRIV-03, RET-07; AD6-01): retornos e decisões. Texto genérico com o marcador da conta; a decisão passa pela função real do
// banco (`admin.decidir_retorno`) com a sessão do mesmo Admin de teste com segundo fator.
const retornosDe: Record<string, { acatado: string; pendente: string; recusado: string }> = {};

async function semearRetorno(
  env: Record<string, string>,
  conta: { id: string; marcador: string },
  rotulo: string,
  decisao: { sessao: string; valor: "acatado" | "recusado"; motivo: string } | null,
): Promise<string> {
  return comoDono(env, async (c) => {
    const r = await c.query<{ id: string }>(
      `insert into privado.retorno (estudante_id, tipo, alvo, texto, referencia)
       values ($1, 'ajuste', 'site', $2, $3) returning id`,
      [conta.id, `texto-do-retorno-${rotulo}-${conta.marcador}`, `ref-${rotulo}`],
    );
    const id = (r.rows[0] as { id: string }).id;
    if (decisao) {
      await c.query("select admin.decidir_retorno($1, $2, $3, $4)", [
        decisao.sessao,
        id,
        decisao.valor,
        decisao.motivo,
      ]);
    }
    return id;
  });
}

async function semearRetornos(env: Record<string, string>, conta: Conta, sessao: string) {
  const acatado = await semearRetorno(env, conta, "acatado", {
    sessao,
    valor: "acatado",
    motivo: `motivo-do-retorno-acatado-${conta.marcador}`,
  });
  const recusado = await semearRetorno(env, conta, "recusado", {
    sessao,
    valor: "recusado",
    motivo: `motivo-do-retorno-recusado-${conta.marcador}`,
  });
  const pendente = await semearRetorno(env, conta, "pendente", null);
  retornosDe[conta.id] = { acatado, pendente, recusado };
}

beforeAll(async () => {
  if (emNeon()) return;
  t = await criarTerreno();
  await semearAssistente(t.env, t.a);
  await semearAssistente(t.env, t.b);
  const admin = await comoDono(t.env, (c) => criarSessaoDeTeste(c, "admin-com-segundo-fator"));
  adminDecisor = admin.usuarioId;
  adminSessao = admin.sessaoId;
  await semearPropostas(t.env, t.a, admin.sessaoId);
  await semearPropostas(t.env, t.b, admin.sessaoId);
  await semearRetornos(t.env, t.a, admin.sessaoId);
  await semearRetornos(t.env, t.b, admin.sessaoId);
  // O pool do aplicativo nasce depois disto e aponta para o banco deste arquivo.
  Object.assign(process.env, t.env);
});

afterAll(async () => {
  if (emNeon()) return;
  await obterPool().end();
  await removerBancoDeExecucao(t.banco.nome);
});

describe.skipIf(emNeon())("exportarDados", () => {
  it("A exporta as próprias linhas de TODA tabela privada do catálogo, e a lista de tabelas é a do catálogo", async () => {
    const dados = await exportarDados(t.a.id);
    const privadas = await tabelasDoCatalogo(t.env, "privado");
    // Controle positivo: o catálogo traz mais de uma tabela.
    expect(privadas.length).toBeGreaterThanOrEqual(5);
    // Planos 05-07 e 06-07: as decisões da Proposta e do retorno moram em `admin` e entram por acréscimo explícito, ao lado do catálogo.
    expect(Object.keys(dados.tabelas).sort()).toEqual(
      [...privadas, "decisao_de_proposta_de_fonte", "decisao_de_retorno"].sort(),
    );
    for (const nome of privadas) {
      expect(dados.tabelas[nome]?.length, `${nome}: linhas de A`).toBeGreaterThan(0);
    }
    expect(dados.tabelas.anotacao?.[0]?.corpo).toBe(`corpo ${t.a.marcador}`);
    expect(dados.tabelas.conclusao).toHaveLength(2);
    expect(dados.tabelas.volta_leitura?.[0]?.volta_atual).toBe(2);
    expect(dados.tabelas.consentimento?.[0]?.versao_aviso).toBe("2");
    expect(dados.versaoFormato).toBe(1);
    expect(Number.isNaN(Date.parse(dados.geradoEm))).toBe(false);
    expect(dados.perfil.email).toBe(t.a.email);
    expect(dados.convite?.estado).toBe("aceito");
    // A coluna gerada da busca não vai ao arquivo.
    expect(dados.tabelas.anotacao?.[0]).not.toHaveProperty("tsv");
  });

  it("o histórico e o aceite do Assistente entram no arquivo de A, só os de A (plano 04-16, ASST-14)", async () => {
    const dados = await exportarDados(t.a.id);
    expect(Object.keys(dados.tabelas)).toEqual(
      expect.arrayContaining(["assistente_pergunta", "assistente_consentimento"]),
    );
    const perguntas = dados.tabelas.assistente_pergunta ?? [];
    expect(perguntas).toHaveLength(1);
    expect(perguntas[0]).toMatchObject({
      estudante_id: t.a.id,
      modo: "resposta",
      pergunta: `pergunta ${t.a.marcador}`,
      resposta: { estado: "ok", nota: t.a.marcador },
      versao_instrucoes: "instrucoes-teste",
      motor: "motor-de-teste",
    });
    const aceites = dados.tabelas.assistente_consentimento ?? [];
    expect(aceites).toHaveLength(1);
    expect(aceites[0]).toMatchObject({
      estudante_id: t.a.id,
      versao: "v1",
      texto_hash: `hash-${t.a.marcador}`,
    });
    // Nenhuma linha de B, em nenhuma das duas, e o arquivo de B traz só as dele.
    const texto = JSON.stringify([perguntas, aceites]);
    expect(texto).not.toContain(t.b.marcador);
    const deB = await exportarDados(t.b.id);
    expect(deB.tabelas.assistente_pergunta).toHaveLength(1);
    expect(deB.tabelas.assistente_pergunta?.[0]?.pergunta).toBe(`pergunta ${t.b.marcador}`);
    expect(JSON.stringify(deB.tabelas)).not.toContain(t.a.marcador);
  });

  it("o perfil traz papel, e-mail verificado e segundo fator ativo do titular (revisão da fase, plano 01-20)", async () => {
    const dados = await exportarDados(t.a.id);
    expect(dados.perfil).toMatchObject({
      email: t.a.email,
      papel: expect.stringMatching(/^(estudante|admin)$/),
      emailVerificado: expect.any(Boolean),
      doisFatoresAtivo: expect.any(Boolean),
    });
  });

  it("o arquivo traz IP, navegador e datas das sessões do titular, sem token e sem as de outra conta (revisão da fase, plano 01-20)", async () => {
    const uaA = `UA-DE-A-${t.a.marcador}`;
    const uaB = `UA-DE-B-${t.b.marcador}`;
    await comoDono(t.env, async (c) => {
      for (const [id, ua, ip] of [
        [t.a.id, uaA, "203.0.113.7"],
        [t.b.id, uaB, "203.0.113.8"],
      ]) {
        await c.query(
          `insert into auth.session (user_id, token, expires_at, ip_address, user_agent)
           values ($1, $2, now() + interval '1 day', $3, $4)`,
          [id, `token-ip-${ua}`, ip, ua],
        );
      }
    });
    const dados = await exportarDados(t.a.id);
    const texto = JSON.stringify(dados);
    expect(texto).toContain(uaA);
    expect(texto).toContain("203.0.113.7");
    expect(texto).not.toContain(uaB);
    expect(texto).not.toContain("203.0.113.8");
    expect(texto).not.toContain(`token-ip-${uaA}`);
    const sessoes = (dados as unknown as { sessoes: Record<string, unknown>[] }).sessoes;
    const dela = sessoes.find((s) => s.navegador === uaA);
    expect(dela).toMatchObject({ ip: "203.0.113.7" });
    expect(Object.keys(dela ?? {}).sort()).toEqual(
      ["atualizadaEm", "criadaEm", "ip", "navegador", "venceEm"].sort(),
    );
  });

  it("exportar espera quem está na fila de escrita da conta (apagar ou progresso) e sai inteiro", async () => {
    let soltar = () => {};
    const portao = new Promise<void>((r) => {
      soltar = r;
    });
    let travou = () => {};
    const jaTravou = new Promise<void>((r) => {
      travou = r;
    });
    const dono = comEstudante(t.a.id, async (tx) => {
      await travarProgresso(tx, t.a.id);
      travou();
      await portao;
    });
    await jaTravou;
    let terminou = false;
    const exportacao = exportarDados(t.a.id).then((d) => {
      terminou = true;
      return d;
    });
    // A conta vizinha não espera: a fila é por conta (controle positivo de que o banco responde).
    expect((await exportarDados(t.b.id)).perfil.email).toBe(t.b.email);
    await new Promise((r) => setTimeout(r, 400));
    expect(terminou).toBe(false);
    soltar();
    await dono;
    const dados = await exportacao;
    expect(dados.perfil.email).toBe(t.a.email);
    expect(dados.tabelas.conclusao).toHaveLength(2);
  });

  it("nada de B aparece no arquivo de A (e vice-versa), nem de sessões, segredos ou tokens", async () => {
    const deA = JSON.stringify(await exportarDados(t.a.id));
    const deB = JSON.stringify(await exportarDados(t.b.id));
    // Controle positivo: cada arquivo traz o marcador do próprio dono.
    expect(deA).toContain(t.a.marcador);
    expect(deB).toContain(t.b.marcador);
    // Negativo, nos dois sentidos.
    expect(deA).not.toContain(t.b.marcador);
    expect(deA).not.toContain(t.b.email);
    expect(deB).not.toContain(t.a.marcador);
    expect(deB).not.toContain(t.a.email);
    // O arquivo não leva o que é só da plataforma: token de sessão, segredo e códigos do segundo fator.
    for (const segredo of [
      `token-${t.a.marcador}`,
      `segredo-${t.a.marcador}`,
      `codigos-${t.a.marcador}`,
    ]) {
      expect(deA, segredo).not.toContain(segredo);
    }
  });

  it("uma tabela privada criada depois entra no arquivo sozinha, sem mudar o código", async () => {
    await comoDono(t.env, async (c) => {
      await c.query(`create table privado.zz_futura (
        estudante_id uuid not null references auth."user" (id) on delete cascade,
        nota text not null)`);
      await c.query("alter table privado.zz_futura enable row level security");
      await c.query("alter table privado.zz_futura force row level security");
      await c.query(`create policy dono on privado.zz_futura for all
        using (estudante_id = nullif(current_setting('app.estudante_id', true), '')::uuid)
        with check (estudante_id = nullif(current_setting('app.estudante_id', true), '')::uuid)`);
      await c.query("grant select, insert, update, delete on privado.zz_futura to jnf_app");
      await c.query("insert into privado.zz_futura values ($1, 'de A'), ($2, 'de B')", [
        t.a.id,
        t.b.id,
      ]);
    });
    try {
      const dados = await exportarDados(t.a.id);
      expect(dados.tabelas.zz_futura).toEqual([{ estudante_id: t.a.id, nota: "de A" }]);
    } finally {
      await comoDono(t.env, (c) => c.query("drop table privado.zz_futura"));
    }
  });

  it("uma tabela de privado SEM estudante_id faz a exportação falhar em vez de ser omitida", async () => {
    await comoDono(t.env, (c) => c.query("create table privado.zz_sem_dono (x int)"));
    try {
      await expect(exportarDados(t.a.id)).rejects.toThrow(/sem estudante_id: zz_sem_dono/);
    } finally {
      await comoDono(t.env, (c) => c.query("drop table privado.zz_sem_dono"));
    }
  });

  it("as Propostas e as decisões de A entram no arquivo de A, só as de A, sem o Admin que decidiu (plano 05-07, PRIV-03)", async () => {
    const ids = propostasDe[t.a.id] as { aprovada: string; pendente: string; recusada: string };
    // Controle positivo: o banco tem Propostas e decisões de B (se não tivesse, a ausência abaixo não provaria nada).
    const noBanco = await comoDono(t.env, async (c) => {
      const r = await c.query<{ n: number }>(
        `select count(*)::int as n from admin.decisao_de_proposta_de_fonte d
           join privado.proposta_de_fonte p on p.id = d.proposta_id where p.estudante_id = $1`,
        [t.b.id],
      );
      return r.rows[0]?.n;
    });
    expect(noBanco).toBe(2);

    const dados = await exportarDados(t.a.id);
    const propostas = dados.tabelas.proposta_de_fonte ?? [];
    expect(propostas.map((p) => p.id).sort()).toEqual(
      [ids.aprovada, ids.pendente, ids.recusada].sort(),
    );
    const recusada = propostas.find((p) => p.id === ids.recusada);
    expect(recusada).toMatchObject({
      estudante_id: t.a.id,
      motivo: `motivo-da-proposta-recusada-${t.a.marcador}`,
      endereco: "https://exemplo.invalid/obra",
      origem: "formulario",
    });

    const decisoes = dados.tabelas.decisao_de_proposta_de_fonte ?? [];
    // Uma linha por Proposta DECIDIDA; a pendente não gera linha.
    expect(decisoes.map((d) => d.proposta_id).sort()).toEqual([ids.aprovada, ids.recusada].sort());
    for (const d of decisoes) {
      expect(Object.keys(d).sort()).toEqual(["decidida_em", "decisao", "motivo", "proposta_id"]);
    }
    expect(decisoes.find((d) => d.proposta_id === ids.aprovada)).toMatchObject({
      decisao: "aprovada",
      motivo: `motivo-da-decisao-aprovada-${t.a.marcador}`,
    });
    expect(decisoes.find((d) => d.proposta_id === ids.recusada)).toMatchObject({
      decisao: "recusada",
      motivo: `motivo-da-decisao-recusada-${t.a.marcador}`,
    });
    // O driver devolve data como Date ou texto; o que importa é que seja um instante válido.
    expect(decisoes.every((d) => !Number.isNaN(Date.parse(String(d.decidida_em))))).toBe(true);

    // Negativo: nada de B e nada do Admin que decidiu (id) em lugar nenhum do arquivo.
    const texto = JSON.stringify(dados);
    expect(texto).not.toContain(t.b.marcador);
    expect(texto).not.toContain(adminDecisor);
    expect(texto).not.toContain(propostasDe[t.b.id]?.aprovada);
    // E o arquivo de B traz só as dele.
    const deB = await exportarDados(t.b.id);
    expect(deB.tabelas.decisao_de_proposta_de_fonte).toHaveLength(2);
    expect(JSON.stringify(deB)).not.toContain(t.a.marcador);
  });

  it("Proposta enviada e decidida em outra aba DEPOIS da leitura das Propostas não deixa decisão órfã no arquivo (05-33a, planejamento r2)", async () => {
    const conta = await comoDono(t.env, (c) => criarSessaoDeTeste(c, "estudante"));
    const fantasma = { id: conta.usuarioId, marcador: "corrida" } as Conta;
    const antiga = await semearProposta(t.env, fantasma, "antiga", null);
    let nova = "";
    let disparos = 0;
    // A outra aba age entre a leitura das Propostas e a das decisões: o gancho dispara na consulta das decisões, antes de ela rodar.
    const porta: typeof comEstudante = (id, fn, o) =>
      comEstudante(
        id,
        async (tx) => {
          const execute = tx.execute.bind(tx);
          const espia = new Proxy(tx, {
            get(alvo, prop, receptor) {
              if (prop !== "execute") return Reflect.get(alvo, prop, receptor);
              return async (consulta: { queryChunks?: unknown[] }) => {
                if (
                  JSON.stringify(consulta.queryChunks ?? []).includes(
                    "decisao_de_proposta_de_fonte",
                  )
                ) {
                  disparos += 1;
                  nova = await semearProposta(t.env, fantasma, "da-corrida", {
                    sessao: adminSessao,
                    valor: "aprovada",
                    motivo: "motivo da decisão da corrida",
                  });
                }
                return (execute as (c: unknown) => Promise<unknown>)(consulta);
              };
            },
          });
          return fn(espia as typeof tx);
        },
        o,
      );
    const dados = await exportarDados(conta.usuarioId, { porta });
    // Controle positivo do instrumento: o gancho disparou e a outra aba de fato criou e decidiu uma Proposta.
    expect(disparos).toBeGreaterThan(0);
    expect(nova).not.toBe("");
    const propostas = (dados.tabelas.proposta_de_fonte ?? []).map((p) => p.id);
    const decisoes = (dados.tabelas.decisao_de_proposta_de_fonte ?? []).map((d) => d.proposta_id);
    expect(propostas).toContain(antiga);
    // Toda decisão do arquivo tem a Proposta dela no arquivo.
    for (const d of decisoes) expect(propostas).toContain(d);
    expect(decisoes).not.toContain(nova);
  });

  it("Estudante sem Proposta recebe as duas listas vazias, sem erro (plano 05-07)", async () => {
    const vazio = await comoDono(t.env, (c) => criarSessaoDeTeste(c, "estudante"));
    const dados = await exportarDados(vazio.usuarioId);
    expect(dados.tabelas.proposta_de_fonte).toEqual([]);
    expect(dados.tabelas.decisao_de_proposta_de_fonte).toEqual([]);
  });

  it("os retornos e as decisões de A entram no arquivo de A, só os de A, sem o Admin que decidiu (plano 06-07, RET-07, PRIV-03)", async () => {
    const ids = retornosDe[t.a.id] as { acatado: string; pendente: string; recusado: string };
    // Controle positivo: o banco tem retornos e decisões de B (sem isso a ausência abaixo não provaria nada).
    const noBanco = await comoDono(t.env, async (c) => {
      const r = await c.query<{ n: number }>(
        `select count(*)::int as n from admin.decisao_de_retorno d
           join privado.retorno r on r.id = d.retorno_id where r.estudante_id = $1`,
        [t.b.id],
      );
      return r.rows[0]?.n;
    });
    expect(noBanco).toBe(2);

    const dados = await exportarDados(t.a.id);
    const retornos = dados.tabelas.retorno ?? [];
    expect(retornos.map((r) => r.id).sort()).toEqual(
      [ids.acatado, ids.pendente, ids.recusado].sort(),
    );
    expect(retornos.find((r) => r.id === ids.recusado)).toMatchObject({
      estudante_id: t.a.id,
      tipo: "ajuste",
      alvo: "site",
      texto: `texto-do-retorno-recusado-${t.a.marcador}`,
      origem: "formulario",
    });

    const decisoes = dados.tabelas.decisao_de_retorno ?? [];
    // Uma linha por retorno DECIDIDO; o pendente não gera linha.
    expect(decisoes.map((d) => d.retorno_id).sort()).toEqual([ids.acatado, ids.recusado].sort());
    for (const d of decisoes) {
      expect(Object.keys(d).sort()).toEqual(["decidido_em", "decisao", "motivo", "retorno_id"]);
    }
    expect(decisoes.find((d) => d.retorno_id === ids.acatado)).toMatchObject({
      decisao: "acatado",
      motivo: `motivo-do-retorno-acatado-${t.a.marcador}`,
    });
    expect(decisoes.find((d) => d.retorno_id === ids.recusado)).toMatchObject({
      decisao: "recusado",
      motivo: `motivo-do-retorno-recusado-${t.a.marcador}`,
    });
    expect(decisoes.every((d) => !Number.isNaN(Date.parse(String(d.decidido_em))))).toBe(true);

    // Negativo: nada de B e nada do Admin que decidiu em lugar nenhum do arquivo.
    const texto = JSON.stringify(dados);
    expect(texto).not.toContain(t.b.marcador);
    expect(texto).not.toContain(adminDecisor);
    expect(texto).not.toContain(retornosDe[t.b.id]?.acatado);
    // E o arquivo de B traz só os dele.
    const deB = await exportarDados(t.b.id);
    expect(deB.tabelas.decisao_de_retorno).toHaveLength(2);
    expect(JSON.stringify(deB)).not.toContain(t.a.marcador);
  });

  it("Estudante sem retorno recebe as duas listas vazias, sem erro (plano 06-07)", async () => {
    const vazio = await comoDono(t.env, (c) => criarSessaoDeTeste(c, "estudante"));
    const dados = await exportarDados(vazio.usuarioId);
    expect(dados.tabelas.retorno).toEqual([]);
    expect(dados.tabelas.decisao_de_retorno).toEqual([]);
  });

  it("conta inexistente não exporta nada", async () => {
    await expect(exportarDados("00000000-0000-4000-8000-000000000001")).rejects.toThrow(
      "Conta inexistente.",
    );
  });
});
