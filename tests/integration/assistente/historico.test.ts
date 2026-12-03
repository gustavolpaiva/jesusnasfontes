import { randomUUID } from "node:crypto";
import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import { afterAll, afterEach, beforeAll, describe, expect, inject, it, vi } from "vitest";
import { fabricarComEstudante } from "@/db/com-estudante";
import type { RespostaDoAssistente } from "@/modules/assistente/contrato";
import {
  apagarHistorico,
  DIAS_DE_RETENCAO,
  deveGravar,
  ErroDoHistorico,
  gravarNoHistorico,
  lerHistorico,
  MAX_BYTES_DA_RESPOSTA,
  type RespostaGravavel,
  tamanhoComoJsonb,
} from "@/modules/assistente/historico";
import { urlDoPapel } from "../../../src/db/url";
import {
  type BancoDeExecucao,
  criarBancoPreparado,
  removerBancoDeExecucao,
} from "../../support/banco-local";

// Histórico do Assistente (plano 04-22, Tarefa 1; ASST-14; AD-05, AD-16; T-04-61, T-04-62): só a resposta JÁ VALIDADA (o objeto do
// contrato, nunca o texto cru do modelo) em `privado.assistente_pergunta`, pelo papel do Estudante (`comEstudante`, RLS forçada); a pergunta
// de CRISE não tem caminho de gravação; a leitura devolve só os últimos 90 dias NO SQL (vale mesmo que o cron falhe); o Estudante apaga o
// próprio histórico e só o dele. Cada negativo tem o seu controle positivo. A pergunta é dado pessoal: o canário prova que nenhuma falha a
// carrega. Banco descartável só deste arquivo. Valores sintéticos.

const emNeon = () => inject("alvoBanco") === "neon";
const TABELA = "privado.assistente_pergunta";
const CANARIO = "canario-historico-zq7k";

const citacao = (n: number) => ({
  n,
  paragrafoId: `par-${n}`,
  fonteSlug: "fonte-1",
  fonteTitulo: "Fonte 1",
  secaoId: "fonte-1/s1",
  idioma: "en",
  nivel: "primaria" as const,
  tipo: "paragrafo" as const,
  rotuloDeFicha: null,
  texto: "Pontius Pilate governed Judea during the reign of Tiberius.",
});
const respostaBoa = (
  texto = "Pilatos governou a Judeia.",
): Extract<RespostaGravavel, { estado: "resposta" }> => ({
  estado: "resposta",
  afirmacoes: [{ texto, citacoes: [citacao(1)] }],
  descartadas: 0,
});
const entrada = (sobre: Partial<Parameters<typeof gravarNoHistorico>[1]> = {}) => ({
  pergunta: "Quem governou a Judeia?",
  resposta: respostaBoa(),
  versaoInstrucoes: "instrucoes-teste-1",
  motor: "motor-de-teste" as string | null,
  ...sobre,
});

describe("deveGravar: só resposta, pessoal e sem_fonte (função pura)", () => {
  const todos: RespostaDoAssistente[] = [
    { estado: "consentimento", versao: "v1" },
    { estado: "crise", classe: "vida" },
    { estado: "crise", classe: "abuso" },
    { estado: "desligado" },
    { estado: "cota_do_estudante", usadas: 1, limite: 1, voltaEm: "2026-12-04T03:00:00.000Z" },
    { estado: "ocupado" },
    { estado: "indisponivel", motivo: "motor", voltaEm: null },
    { estado: "sem_fonte", descartadas: 2 },
    {
      estado: "pessoal",
      afirmacoes: [],
      descartadas: 0,
      divergencias: [],
      semLeituraConfessional: true,
    },
    respostaBoa(),
  ];
  const grava = ["sem_fonte", "pessoal", "resposta"];
  for (const r of todos) {
    it(`${r.estado}${"classe" in r ? ` (${r.classe})` : ""}: ${grava.includes(r.estado) ? "grava" : "NÃO grava"}`, () => {
      expect(deveGravar(r)).toBe(grava.includes(r.estado));
    });
  }
  it("controle do instrumento: os estados do contrato estão todos na lista acima", () => {
    expect(new Set(todos.map((r) => r.estado)).size).toBe(9);
  });
});

describe("tamanhoComoJsonb: o tamanho que o banco mede (octet_length(resposta::text))", () => {
  it("conta o espaço que o jsonb põe depois de ':' e de ',' e os bytes UTF-8", () => {
    expect(tamanhoComoJsonb({ a: 1 })).toBe('{"a": 1}'.length);
    expect(tamanhoComoJsonb({ a: [1, 2], b: "é" })).toBe(
      Buffer.byteLength('{"a": [1, 2], "b": "é"}'),
    );
    expect(tamanhoComoJsonb([])).toBe(2);
    expect(tamanhoComoJsonb({})).toBe(2);
    expect(tamanhoComoJsonb({ a: null, b: true })).toBe(
      Buffer.byteLength('{"a": null, "b": true}'),
    );
  });
});

describe.skipIf(emNeon())("histórico do Assistente contra o banco descartável (RLS)", () => {
  let banco: BancoDeExecucao | undefined;
  let admin: pg.Client;
  let pool: pg.Pool;
  let porta: ReturnType<typeof fabricarComEstudante>;
  const a = randomUUID();
  const b = randomUUID();
  const espioes = {
    erro: vi.spyOn(console, "error").mockImplementation(() => {}),
    aviso: vi.spyOn(console, "warn").mockImplementation(() => {}),
    info: vi.spyOn(console, "info").mockImplementation(() => {}),
    log: vi.spyOn(console, "log").mockImplementation(() => {}),
    debug: vi.spyOn(console, "debug").mockImplementation(() => {}),
  };

  const contar = async (id: string) =>
    (
      await admin.query<{ n: number }>(
        `select count(*)::int as n from ${TABELA} where estudante_id = $1`,
        [id],
      )
    ).rows[0]?.n;
  const limpar = async () => {
    await admin.query(`delete from ${TABELA}`);
  };
  /** Insere uma linha de `dias` dias atrás (relógio por datas relativas), como dono (ignora a RLS). */
  const inserirAntiga = async (id: string, intervalo: string, pergunta: string) => {
    await admin.query(
      `insert into ${TABELA} (estudante_id, criada_em, modo, pergunta, resposta, versao_instrucoes)
       values ($1, now() - $2::interval, 'resposta', $3, $4::jsonb, 'instrucoes-teste-1')`,
      [id, intervalo, pergunta, JSON.stringify(respostaBoa())],
    );
  };

  beforeAll(async () => {
    const preparado = await criarBancoPreparado();
    banco = preparado.banco;
    admin = new pg.Client({ connectionString: banco.url });
    await admin.connect();
    pool = new pg.Pool({
      connectionString: urlDoPapel("app", { agrupada: false }, preparado.env),
      max: 4,
    });
    pool.on("error", () => {});
    porta = fabricarComEstudante(
      () => drizzle(pool),
      async () => undefined,
    );
    for (const [id, nome] of [
      [a, "a"],
      [b, "b"],
    ] as const) {
      await admin.query(`insert into auth."user" (id, email, role) values ($1, $2, 'estudante')`, [
        id,
        `${nome}-${id.slice(0, 8)}@convite.example`,
      ]);
    }
  }, 120_000);

  afterEach(async () => {
    await limpar();
    for (const e of Object.values(espioes)) e.mockClear();
  });

  afterAll(async () => {
    for (const e of Object.values(espioes)) e.mockRestore();
    await pool?.end().catch(() => {});
    await admin?.end().catch(() => {});
    if (banco) await removerBancoDeExecucao(banco.nome);
  });

  describe("gravar", () => {
    it("grava o objeto do contrato, o modo (derivado do estado), a versão e o motor, pelo papel do Estudante", async () => {
      await gravarNoHistorico(a, entrada(), porta);
      const r = await admin.query<{
        modo: string;
        pergunta: string;
        resposta: unknown;
        versao_instrucoes: string;
        motor: string | null;
      }>(
        `select modo, pergunta, resposta, versao_instrucoes, motor from ${TABELA} where estudante_id = $1`,
        [a],
      );
      expect(r.rows).toHaveLength(1);
      expect(r.rows[0]).toEqual({
        modo: "resposta",
        pergunta: "Quem governou a Judeia?",
        resposta: respostaBoa(),
        versao_instrucoes: "instrucoes-teste-1",
        motor: "motor-de-teste",
      });
    });

    it("os três estados que guardam: `resposta`, `pessoal` e `sem_fonte`, cada um com o seu modo (motor nulo permitido)", async () => {
      await gravarNoHistorico(
        a,
        entrada({ resposta: { estado: "sem_fonte", descartadas: 3 }, motor: null }),
        porta,
      );
      await gravarNoHistorico(
        a,
        entrada({
          resposta: {
            estado: "pessoal",
            afirmacoes: [],
            descartadas: 0,
            divergencias: [],
            semLeituraConfessional: true,
          },
        }),
        porta,
      );
      const r = await admin.query<{ modo: string; motor: string | null }>(
        `select modo, motor from ${TABELA} where estudante_id = $1 order by modo`,
        [a],
      );
      expect(r.rows).toEqual([
        { modo: "pessoal", motor: "motor-de-teste" },
        { modo: "sem_fonte", motor: null },
      ]);
    });

    it("a pergunta é aparada; de 1 a 2.000 caracteres (2.000 passa, 2.001, vazia e só espaço NÃO)", async () => {
      await gravarNoHistorico(a, entrada({ pergunta: "   Quem governou?   " }), porta);
      const guardada = await admin.query<{ pergunta: string }>(
        `select pergunta from ${TABELA} where estudante_id = $1`,
        [a],
      );
      expect(guardada.rows[0]?.pergunta).toBe("Quem governou?");
      await gravarNoHistorico(a, entrada({ pergunta: "a".repeat(2_000) }), porta);
      for (const ruim of ["", "   \n ", "a".repeat(2_001), 42 as unknown as string]) {
        await expect(
          gravarNoHistorico(a, entrada({ pergunta: ruim }), porta),
        ).rejects.toMatchObject({
          name: "ErroDoHistorico",
          motivo: "pergunta",
        });
      }
      expect(await contar(a)).toBe(2);
    });

    it("CRISE não tem caminho: o tipo não deixa e, se chegar de fora, o runtime recusa e nenhuma linha nasce (AD-05)", async () => {
      const tentativa = gravarNoHistorico(
        a,
        entrada({
          // @ts-expect-error `crise` não é um estado gravável: o tipo recusa
          resposta: { estado: "crise", classe: "vida" },
        }),
        porta,
      );
      await expect(tentativa).rejects.toBeInstanceOf(ErroDoHistorico);
      for (const estado of [
        "consentimento",
        "desligado",
        "ocupado",
        "cota_do_estudante",
        "indisponivel",
      ]) {
        await expect(
          gravarNoHistorico(a, entrada({ resposta: { estado } as never }), porta),
        ).rejects.toMatchObject({ motivo: "resposta" });
      }
      expect(await contar(a)).toBe(0);
      // controle positivo: o mesmo pedido com um estado gravável nasce
      await gravarNoHistorico(a, entrada(), porta);
      expect(await contar(a)).toBe(1);
    });

    it("grava o objeto ESTRITO do contrato: campo extra (texto cru do modelo, por exemplo) recusa, nada nasce", async () => {
      const comExtra = { ...respostaBoa(), textoCruDoModelo: "- saída bruta do modelo" };
      await expect(
        gravarNoHistorico(a, entrada({ resposta: comExtra as never }), porta),
      ).rejects.toMatchObject({ motivo: "resposta" });
      const comExtraNaCitacao = respostaBoa();
      (comExtraNaCitacao.afirmacoes[0]?.citacoes[0] as Record<string, unknown>).urlDoModelo = "x";
      await expect(
        gravarNoHistorico(a, entrada({ resposta: comExtraNaCitacao }), porta),
      ).rejects.toMatchObject({ motivo: "resposta" });
      expect(await contar(a)).toBe(0);
    });

    it("versão de instruções e motor: de 1 a 200 caracteres (o banco confere o mesmo)", async () => {
      for (const ruim of [
        { versaoInstrucoes: "" },
        { versaoInstrucoes: "v".repeat(201) },
        { motor: "" },
        { motor: "m".repeat(201) },
      ]) {
        await expect(gravarNoHistorico(a, entrada(ruim), porta)).rejects.toMatchObject({
          motivo: "metadados",
        });
      }
      await gravarNoHistorico(
        a,
        entrada({ versaoInstrucoes: "v".repeat(200), motor: "m".repeat(200) }),
        porta,
      );
      expect(await contar(a)).toBe(1);
    });

    it("teto de 100.000 bytes medido como o banco mede: exatamente no teto grava; um byte a mais recusa antes do banco", async () => {
      // monta uma resposta cujo `octet_length(resposta::text)` do jsonb é EXATAMENTE o teto
      const base = respostaBoa("x");
      const faltam = MAX_BYTES_DA_RESPOSTA - tamanhoComoJsonb(base);
      const noTeto = respostaBoa("x".repeat(1 + faltam));
      expect(tamanhoComoJsonb(noTeto)).toBe(MAX_BYTES_DA_RESPOSTA);
      await gravarNoHistorico(a, entrada({ resposta: noTeto }), porta);
      // o instrumento confere com o banco: a medida do JS é a do Postgres
      const medido = await admin.query<{ n: number }>(
        `select octet_length(resposta::text)::int as n from ${TABELA} where estudante_id = $1`,
        [a],
      );
      expect(medido.rows[0]?.n).toBe(MAX_BYTES_DA_RESPOSTA);
      const acima = respostaBoa("x".repeat(2 + faltam));
      expect(tamanhoComoJsonb(acima)).toBe(MAX_BYTES_DA_RESPOSTA + 1);
      await expect(gravarNoHistorico(a, entrada({ resposta: acima }), porta)).rejects.toMatchObject(
        {
          motivo: "resposta",
        },
      );
      expect(await contar(a)).toBe(1);
    });

    it("o Estudante só grava para si: a linha nasce com o id da chamada, nunca com o de outro", async () => {
      await gravarNoHistorico(a, entrada({ pergunta: "pergunta de a" }), porta);
      await gravarNoHistorico(b, entrada({ pergunta: "pergunta de b" }), porta);
      expect(await contar(a)).toBe(1);
      expect(await contar(b)).toBe(1);
    });

    it("falha de banco vira erro de texto FIXO: a pergunta nunca sai (canário na mensagem, no code e na causa da falha)", async () => {
      const quebrada = (async () => {
        throw Object.assign(new Error(`falha com ${CANARIO}`, { cause: new Error(CANARIO) }), {
          code: CANARIO,
          detalhe: CANARIO,
        });
      }) as unknown as typeof porta;
      let capturado: unknown;
      try {
        await gravarNoHistorico(a, entrada({ pergunta: `Pergunta ${CANARIO}` }), quebrada);
      } catch (erro) {
        capturado = erro;
      }
      expect(capturado).toBeInstanceOf(ErroDoHistorico);
      const e = capturado as ErroDoHistorico;
      expect(e.motivo).toBe("banco");
      expect(e.cause).toBeUndefined();
      expect(
        JSON.stringify({ m: e.message, s: e.stack, n: e.name, c: Object.keys(e) }),
      ).not.toContain(CANARIO);
      expect(JSON.stringify(Object.values(espioes).flatMap((x) => x.mock.calls))).toBe("[]");
    });

    it("pergunta e erro de validação também não carregam a pergunta (texto fixo, sem eco)", async () => {
      try {
        await gravarNoHistorico(a, entrada({ pergunta: `${CANARIO}${"a".repeat(2_100)}` }), porta);
        expect.unreachable("devia lançar");
      } catch (erro) {
        expect((erro as Error).message).not.toContain(CANARIO);
        expect((erro as Error).cause).toBeUndefined();
      }
    });
  });

  describe("ler: só os últimos 90 dias, no SQL; só as linhas do próprio Estudante", () => {
    it("uma linha de 91 dias existente no banco NÃO aparece; a de 89 aparece (controle positivo)", async () => {
      await inserirAntiga(a, "1 day", "ontem");
      await inserirAntiga(a, "89 days", "89 dias");
      await inserirAntiga(a, "91 days", "91 dias");
      await inserirAntiga(a, "400 days", "400 dias");
      expect(await contar(a)).toBe(4); // as quatro existem
      const { itens } = await lerHistorico(a, {}, porta);
      expect(itens.map((i) => i.pergunta)).toEqual(["ontem", "89 dias"]);
      expect(DIAS_DE_RETENCAO).toBe(90);
    });

    it("a borda: 89 dias e 23 horas aparece; 90 dias e 1 hora não", async () => {
      await inserirAntiga(a, "89 days 23 hours", "dentro");
      await inserirAntiga(a, "90 days 1 hour", "fora");
      const { itens } = await lerHistorico(a, {}, porta);
      expect(itens.map((i) => i.pergunta)).toEqual(["dentro"]);
    });

    it("mais novo primeiro, com a resposta no contrato, e só as linhas do próprio Estudante", async () => {
      await inserirAntiga(a, "3 days", "a-3");
      await inserirAntiga(a, "1 day", "a-1");
      await inserirAntiga(a, "2 days", "a-2");
      await inserirAntiga(b, "1 hour", "b-1h");
      const { itens } = await lerHistorico(a, {}, porta);
      expect(itens.map((i) => i.pergunta)).toEqual(["a-1", "a-2", "a-3"]);
      expect(itens[0]?.resposta).toEqual(respostaBoa());
      expect(itens[0]?.modo).toBe("resposta");
      expect(itens[0]?.criadaEm).toBeInstanceOf(Date);
      const deB = await lerHistorico(b, {}, porta);
      expect(deB.itens.map((i) => i.pergunta)).toEqual(["b-1h"]);
    });

    it("paginação por cursor de data: sem repetir nem pular (inclusive com microssegundos), `proximo` nulo no fim", async () => {
      for (let i = 1; i <= 5; i++)
        await inserirAntiga(a, `${i} hours ${i * 111} milliseconds`, `p${i}`);
      const p1 = await lerHistorico(a, { limite: 2 }, porta);
      expect(p1.itens.map((i) => i.pergunta)).toEqual(["p1", "p2"]);
      expect(p1.proximo).toMatch(
        /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z\|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
      );
      const p2 = await lerHistorico(a, { limite: 2, antes: p1.proximo ?? undefined }, porta);
      expect(p2.itens.map((i) => i.pergunta)).toEqual(["p3", "p4"]);
      const p3 = await lerHistorico(a, { limite: 2, antes: p2.proximo ?? undefined }, porta);
      expect(p3.itens.map((i) => i.pergunta)).toEqual(["p5"]);
      expect(p3.proximo).toBeNull();
    });

    it("EMPATE na data (inserções na mesma transação têm o mesmo `criada_em`): a paginação não perde linha, com qualquer limite", async () => {
      // seis linhas com a MESMA data, duas com outra, todas distintas pelo texto; o cursor precisa de chave única (data e id)
      await admin.query(
        `insert into ${TABELA} (estudante_id, criada_em, modo, pergunta, resposta, versao_instrucoes)
         select $1, now() - interval '2 hours', 'resposta', 'empate-' || n, $2::jsonb, 'instrucoes-teste-1'
           from generate_series(1, 6) as n`,
        [a, JSON.stringify(respostaBoa())],
      );
      await inserirAntiga(a, "1 hour", "mais-nova");
      await inserirAntiga(a, "3 hours", "mais-velha");
      const todas = [
        "mais-nova",
        "empate-1",
        "empate-2",
        "empate-3",
        "empate-4",
        "empate-5",
        "empate-6",
        "mais-velha",
      ];
      for (const limite of [1, 2, 3, 4, 7, 8, 9]) {
        const vistas: string[] = [];
        let antes: string | undefined;
        for (let guarda = 0; guarda < 20; guarda++) {
          const pagina = await lerHistorico(a, { limite, antes }, porta);
          vistas.push(...pagina.itens.map((i) => i.pergunta));
          if (pagina.proximo === null) break;
          antes = pagina.proximo;
        }
        // cada linha exatamente UMA vez (nenhuma perdida, nenhuma repetida); o conjunto é o mesmo da leitura sem limite
        expect([...vistas].sort(), `limite ${limite}`).toEqual([...todas].sort());
        // a ordem entre as de mesma data é a do desempate (id decrescente), e a data decrescente vale entre os grupos
        expect(vistas[0], `limite ${limite}`).toBe("mais-nova");
        expect(vistas.at(-1), `limite ${limite}`).toBe("mais-velha");
      }
    });

    it("controle negativo do empate: sem empate a paginação é a mesma de antes (cada página, na ordem da data)", async () => {
      for (let i = 1; i <= 4; i++) await inserirAntiga(a, `${i} days`, `d${i}`);
      const p1 = await lerHistorico(a, { limite: 3 }, porta);
      expect(p1.itens.map((i) => i.pergunta)).toEqual(["d1", "d2", "d3"]);
      const p2 = await lerHistorico(a, { limite: 3, antes: p1.proximo ?? undefined }, porta);
      expect(p2.itens.map((i) => i.pergunta)).toEqual(["d4"]);
      expect(p2.proximo).toBeNull();
    });

    it("cursor inválido recusa com erro fixo, sem tocar o banco; limite fora de 1 a 100 é corrigido", async () => {
      await expect(lerHistorico(a, { antes: "ontem' or 1=1 --" }, porta)).rejects.toMatchObject({
        motivo: "cursor",
      });
      for (const ruim of [
        "2026-12-03T20:57:15.230737Z", // só a data: o cursor tem a chave inteira
        "2026-12-03T20:57:15.230737Z|nao-e-uuid",
        "2026-12-03T20:57:15.230737Z|00000000-0000-4000-8000-000000000001'; --",
        "|00000000-0000-4000-8000-000000000001",
      ]) {
        await expect(lerHistorico(a, { antes: ruim }, porta)).rejects.toMatchObject({
          motivo: "cursor",
        });
      }
      await inserirAntiga(a, "1 day", "x");
      expect((await lerHistorico(a, { limite: 0 }, porta)).itens).toHaveLength(1);
      expect((await lerHistorico(a, { limite: 100_000 }, porta)).itens).toHaveLength(1);
    });

    it("linha que não cumpre mais o contrato (esquema evoluiu) não derruba a leitura: sai da lista", async () => {
      await inserirAntiga(a, "1 day", "boa");
      await admin.query(
        `insert into ${TABELA} (estudante_id, modo, pergunta, resposta, versao_instrucoes) values ($1, 'resposta', 'velha', '{"estado":"inventado"}'::jsonb, 'v0')`,
        [a],
      );
      const { itens } = await lerHistorico(a, {}, porta);
      expect(itens.map((i) => i.pergunta)).toEqual(["boa"]);
    });

    it("id que não é uuid falha antes de qualquer SQL", async () => {
      await expect(lerHistorico("nao-e-uuid", {}, porta)).rejects.toBeInstanceOf(ErroDoHistorico);
    });
  });

  describe("apagar", () => {
    it("apaga todas as linhas do Estudante (inclusive as vencidas) e só as dele; devolve a contagem", async () => {
      await inserirAntiga(a, "1 day", "a1");
      await inserirAntiga(a, "2 days", "a2");
      await inserirAntiga(a, "200 days", "a-vencida");
      await inserirAntiga(b, "1 day", "b1");
      expect(await apagarHistorico(a, porta)).toBe(3);
      expect(await contar(a)).toBe(0);
      // controle positivo: o de B continua
      expect(await contar(b)).toBe(1);
      expect((await lerHistorico(b, {}, porta)).itens).toHaveLength(1);
      expect((await lerHistorico(a, {}, porta)).itens).toHaveLength(0);
    });

    it("sem nada a apagar devolve 0 e repetir não falha", async () => {
      expect(await apagarHistorico(a, porta)).toBe(0);
      expect(await apagarHistorico(a, porta)).toBe(0);
    });

    it("falha de banco vira erro de texto fixo, sem a causa", async () => {
      const quebrada = (async () => {
        throw new Error(`falha com ${CANARIO}`);
      }) as unknown as typeof porta;
      await expect(apagarHistorico(a, quebrada)).rejects.toMatchObject({ motivo: "banco" });
      try {
        await apagarHistorico(a, quebrada);
      } catch (erro) {
        expect((erro as Error).message).not.toContain(CANARIO);
        expect((erro as Error).cause).toBeUndefined();
      }
    });
  });
});
