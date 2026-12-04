import { randomUUID } from "node:crypto";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { obterDb, obterPool } from "@/db/cliente";
import { comAssistente } from "@/db/com-assistente";
import { registrarConsentimento } from "@/modules/assistente/consentimento-assistente";
import { ErroDeContaInexistente, exigirConta } from "@/modules/assistente/conta-existente";
import { gravarNoHistorico } from "@/modules/assistente/historico";
import { adquirirSlot, consumirDoEstudante } from "@/modules/assistente/livro-de-cota";
import { removerConta } from "@/modules/privacidade/remover-conta";
import { travarProgresso } from "@/modules/trilhas/consultas";
import { urlDoPapel } from "../../../src/db/url";
import { removerBancoDeExecucao } from "../../support/banco-local";
import { comoDono, criarTerreno, type Terreno } from "../../support/conta-completa";

// Correção pós-Codex (ALTA) cruzando os planos 04-21a, 04-21b e 04-22 (ASST-14, PRIV-03): uma pergunta autenticada que pausou ANTES de gravar
// não pode, depois de a conta ser removida, recriar uso (cota, recusa, histórico, aceite) nem falhar com o UUID apagado. Toda escrita do
// Assistente por conta serializa com a remoção pela MESMA trava (`jnf-progresso:<id>`, a de `removerConta`) e recusa conta inexistente
// com erro tipado, sem criar linha e sem o id na mensagem. Prova por execução em banco descartável local (nunca Neon), com duas conexões
// intercaladas. Valores sintéticos.

const emNeon = () => inject("alvoBanco") === "neon";
const PROVEDOR = "cloudflare-workers-ai";

let t: Terreno;

beforeAll(async () => {
  if (emNeon()) return;
  t = await criarTerreno();
  Object.assign(process.env, t.env);
  await comoDono(t.env, async (c) => {
    // Há vaga e há cota nesta configuração; o provedor semeado fica com 1 vaga ocupada, para a recusa de concorrência.
    await c.query(
      "update acervo.assistente_configuracao set ligado = true, cota_diaria_estudante = 50",
    );
  });
});

afterAll(async () => {
  if (emNeon()) return;
  await obterPool().end();
  await removerBancoDeExecucao(t.banco.nome);
});

const novaConta = async (): Promise<string> => {
  const id = randomUUID();
  await comoDono(t.env, (c) =>
    c.query(`insert into auth."user" (id, email, role) values ($1, $2, 'estudante')`, [
      id,
      `cr-${id.slice(0, 8)}@convite.example`,
    ]),
  );
  return id;
};

type Contagem = { uso: number; recusa: number; pergunta: number; aceite: number };

const contagem = (id: string): Promise<Contagem> =>
  comoDono(t.env, async (c) => {
    const r = await c.query(
      `select (select count(*) from acervo.assistente_uso_estudante_dia where estudante_id = $1)::int as uso,
              (select count(*) from acervo.assistente_recusa where estudante_id = $1)::int as recusa,
              (select count(*) from privado.assistente_pergunta where estudante_id = $1)::int as pergunta,
              (select count(*) from privado.assistente_consentimento where estudante_id = $1)::int as aceite`,
      [id],
    );
    return r.rows[0] as Contagem;
  });

const ZERO: Contagem = { uso: 0, recusa: 0, pergunta: 0, aceite: 0 };

const entrada = {
  pergunta: "Quem governou a Judeia?",
  resposta: { estado: "sem_fonte" as const, descartadas: 0 },
  versaoInstrucoes: "instrucoes-teste-1",
  motor: null,
};

/** Ocupa as vagas do provedor semeado para que `adquirirSlot` recuse e grave a recusa com o id da conta. */
const lotarSlots = () =>
  comoDono(t.env, (c) =>
    c.query(
      "update acervo.assistente_slot set ocupado_ate = now() + interval '1 hour', por = gen_random_uuid() where provedor = $1",
      [PROVEDOR],
    ),
  );

const liberarSlots = () =>
  comoDono(t.env, (c) =>
    c.query(
      "update acervo.assistente_slot set ocupado_ate = null, por = null where provedor = $1",
      [PROVEDOR],
    ),
  );

// As quatro escritas por conta do Assistente, cada uma tentando gravar para `id`. A 4.ª só grava recusa se os slots estiverem lotados.
const ESCRITAS: {
  nome: string;
  rodar: (id: string) => Promise<unknown>;
  grava: keyof Contagem;
}[] = [
  {
    nome: "consumo da cota do dia",
    rodar: (id) => consumirDoEstudante({ estudanteId: id, cota: 50 }),
    grava: "uso",
  },
  {
    nome: "recusa de concorrência",
    rodar: (id) =>
      adquirirSlot({ provedor: PROVEDOR, ttlSegundos: 60, por: randomUUID(), estudanteId: id }),
    grava: "recusa",
  },
  { nome: "histórico", rodar: (id) => gravarNoHistorico(id, entrada), grava: "pergunta" },
  { nome: "aceite do Assistente", rodar: (id) => registrarConsentimento(id), grava: "aceite" },
];

async function esperarAdvisoryEmEspera(): Promise<void> {
  for (let i = 0; i < 100; i++) {
    const n = await comoDono(t.env, async (c) => {
      const r = await c.query(
        `select count(*)::int as n from pg_locks where locktype = 'advisory' and not granted`,
      );
      return r.rows[0]?.n as number;
    });
    if (n > 0) return;
    await new Promise((resolver) => setTimeout(resolver, 50));
  }
  throw new Error("Nenhuma escrita ficou esperando a trava da conta: o teste não provou a espera.");
}

const pendente = Symbol("pendente");
async function resolveuAte<T>(p: Promise<T>, ms: number): Promise<T | typeof pendente> {
  return Promise.race([p, new Promise<typeof pendente>((r) => setTimeout(() => r(pendente), ms))]);
}

describe.skipIf(emNeon())("escrita do Assistente por conta x remoção da conta", () => {
  it("controle positivo: conta que existe grava as quatro escritas", async () => {
    const id = await novaConta();
    await lotarSlots();
    try {
      for (const e of ESCRITAS) await e.rodar(id);
    } finally {
      await liberarSlots();
    }
    const c = await contagem(id);
    expect(c.uso).toBe(1);
    expect(c.recusa).toBe(1);
    expect(c.pergunta).toBe(1);
    expect(c.aceite).toBe(1);
    expect(await removerConta(id)).toEqual({ ok: true });
    expect(await contagem(id)).toEqual(ZERO);
  });

  describe.each(ESCRITAS)("depois da remoção: $nome", (e) => {
    it("recusa com erro tipado, sem criar linha e sem o id na mensagem", async () => {
      const id = await novaConta();
      expect(await removerConta(id)).toEqual({ ok: true });
      await lotarSlots();
      try {
        const erro = await e.rodar(id).then(
          () => null,
          (x: unknown) => x,
        );
        expect(erro).toBeInstanceOf(ErroDeContaInexistente);
        const dito = `${(erro as Error).name} ${(erro as Error).message} ${JSON.stringify(erro)}`;
        expect(dito).not.toContain(id);
      } finally {
        await liberarSlots();
      }
      expect(await contagem(id)).toEqual(ZERO);
    });

    it("espera a remoção em andamento (a MESMA trava) e então recusa, sem linha", async () => {
      const id = await novaConta();
      // A remoção "em voo": outra transação segura a trava de progresso da conta (a primeira que `removerConta` toma).
      const remocao = new pg.Client({
        connectionString: urlDoPapel("app", { agrupada: false }, t.env),
      });
      await remocao.connect();
      await remocao.query("begin");
      await remocao.query("select pg_advisory_xact_lock(hashtextextended($1, 0))", [
        `jnf-progresso:${id}`,
      ]);
      await lotarSlots();
      try {
        const escrita = e.rodar(id).then(
          () => null,
          (x: unknown) => x,
        );
        await esperarAdvisoryEmEspera();
        // Enquanto a trava está presa, a escrita NÃO terminou nem gravou.
        expect(await resolveuAte(escrita, 300)).toBe(pendente);
        expect(await contagem(id)).toEqual(ZERO);
        // A remoção termina (a conta some) e solta a trava.
        await comoDono(t.env, (c) => c.query(`delete from auth."user" where id = $1`, [id]));
        await remocao.query("commit");
        expect(await escrita).toBeInstanceOf(ErroDeContaInexistente);
      } finally {
        await remocao.end().catch(() => {});
        await liberarSlots();
      }
      expect(await contagem(id)).toEqual(ZERO);
    });
  });

  it("corrida: a escrita que chega antes da remoção é levada por ela; a que chega depois é recusada (nunca sobra linha)", async () => {
    for (let rodada = 0; rodada < 8; rodada++) {
      const id = await novaConta();
      await lotarSlots();
      try {
        const escritas = ESCRITAS.map((e) =>
          e.rodar(id).then(
            () => "gravou" as const,
            (x: unknown) =>
              x instanceof ErroDeContaInexistente ? ("recusou" as const) : (x as Error),
          ),
        );
        const remocao = removerConta(id);
        const resultados = await Promise.all([...escritas, remocao]);
        for (const r of resultados.slice(0, ESCRITAS.length)) {
          // Só duas saídas válidas: gravou antes (e a remoção levou) ou foi recusada. Qualquer outro erro é falha.
          expect(["gravou", "recusou"]).toContain(r);
        }
        expect(resultados.at(-1)).toEqual({ ok: true });
      } finally {
        await liberarSlots();
      }
      expect(await contagem(id)).toEqual(ZERO);
    }
  });

  it("inventário pelo catálogo: as únicas tabelas do Assistente com `estudante_id` são as quatro provadas aqui", async () => {
    const colunas = await comoDono(t.env, async (c) => {
      const r = await c.query(
        `select table_schema || '.' || table_name as tabela
           from information_schema.columns
          where column_name = 'estudante_id' and table_schema in ('acervo', 'privado') and table_name like 'assistente\\_%'
          order by 1`,
      );
      return r.rows.map((l: { tabela: string }) => l.tabela);
    });
    // Tabela nova do Assistente com `estudante_id` reprova aqui até entrar em ESCRITAS (e na lista do teste de unidade).
    expect(colunas).toEqual([
      "acervo.assistente_recusa",
      "acervo.assistente_uso_estudante_dia",
      "privado.assistente_consentimento",
      "privado.assistente_pergunta",
    ]);
    expect(ESCRITAS.map((e) => e.grava).sort()).toEqual(["aceite", "pergunta", "recusa", "uso"]);
  });

  it("o gatilho do banco recusa linha órfã mesmo sem passar por `exigirConta` (rede de proteção)", async () => {
    const id = randomUUID();
    const papel = new pg.Client({
      connectionString: urlDoPapel("assistente", { agrupada: false }, t.env),
    });
    await papel.connect();
    try {
      const erro = await papel
        .query(
          "insert into acervo.assistente_uso_estudante_dia (estudante_id, dia, usado) values ($1, current_date, 1)",
          [id],
        )
        .then(
          () => null,
          (x: { code?: string; message?: string }) => x,
        );
      expect(erro?.code).toBe("JN404");
      expect(erro?.message ?? "").not.toContain(id);
      const erro2 = await papel
        .query(
          "insert into acervo.assistente_recusa (provedor, motivo, estudante_id) values ($1, 'ocupado', $2)",
          [PROVEDOR, id],
        )
        .then(
          () => null,
          (x: { code?: string; message?: string }) => x,
        );
      expect(erro2?.code).toBe("JN404");
      // Recusa sem Estudante (id nulo) continua valendo: o excedente de um pedido sem conta (sonda do verificador) fica registrado.
      await papel.query(
        "insert into acervo.assistente_recusa (provedor, motivo, estudante_id) values ($1, 'ocupado', null)",
        [PROVEDOR],
      );
    } finally {
      await papel.end();
    }
    expect(await contagem(id)).toEqual(ZERO);
  });

  it("a trava de `exigirConta` é a de `removerConta` e `travarProgresso`: as três se esperam", async () => {
    const id = await novaConta();
    // `travarProgresso` segurando: `exigirConta` espera.
    const db = obterDb();
    let solta!: () => void;
    const segurando = new Promise<void>((r) => (solta = r));
    let pegou!: () => void;
    const pegouTrava = new Promise<void>((r) => (pegou = r));
    const dono = db.transaction(async (tx) => {
      await travarProgresso(tx, id);
      pegou();
      await segurando;
    });
    await pegouTrava;
    const espera = comAssistente(async (tx) => exigirConta(tx, id)).then(() => "passou");
    expect(await resolveuAte(espera, 400)).toBe(pendente);
    solta();
    await dono;
    expect(await espera).toBe("passou");
    expect(await removerConta(id)).toEqual({ ok: true });
  });
});
