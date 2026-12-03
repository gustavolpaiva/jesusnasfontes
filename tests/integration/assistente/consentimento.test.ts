import { createHash, randomUUID } from "node:crypto";
import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { fabricarComEstudante } from "@/db/com-estudante";
import {
  consentimentoVigente,
  registrarConsentimento,
  textoEHashDoConsentimento,
} from "@/modules/assistente/consentimento-assistente";
import {
  HASH_DO_CONSENTIMENTO,
  TEXTO_DE_CONSENTIMENTO_PROVISORIO,
  VERSAO_DO_CONSENTIMENTO,
} from "@/modules/assistente/texto-de-consentimento";
import { urlDoPapel } from "../../../src/db/url";
import {
  type BancoDeExecucao,
  criarBancoPreparado,
  removerBancoDeExecucao,
} from "../../support/banco-local";

// Consentimento do Assistente (plano 04-22, Tarefa 1; ASST-15; AD-09; T-04-59): o aceite é por VERSÃO e HASH do texto exato mostrado, em
// `privado.assistente_consentimento`, pelo papel do Estudante (`comEstudante`, RLS forçada). Sem aceite da versão atual, nenhuma pergunta
// sai (a trava está no orquestrador; aqui se prova o módulo que responde "vigente?"). Cada negativo tem o seu controle positivo. Banco
// descartável só deste arquivo. Valores sintéticos.

const emNeon = () => inject("alvoBanco") === "neon";
const TABELA = "privado.assistente_consentimento";

describe("o texto e o hash do consentimento", () => {
  it("devolve a versão, o texto e o sha256 do texto exato mostrado (uma só fonte: texto-de-consentimento)", () => {
    const atual = textoEHashDoConsentimento();
    expect(atual.versao).toBe(VERSAO_DO_CONSENTIMENTO);
    expect(atual.texto).toBe(TEXTO_DE_CONSENTIMENTO_PROVISORIO);
    expect(atual.hash).toBe(HASH_DO_CONSENTIMENTO);
    expect(atual.hash).toBe(createHash("sha256").update(atual.texto, "utf8").digest("hex"));
  });

  it("mudar UM caractere do texto muda o hash (a versão atual deixa de valer sem a versão subir)", () => {
    const { texto, hash } = textoEHashDoConsentimento();
    const alterado = texto.replace("90 dias", "91 dias");
    expect(alterado).not.toBe(texto);
    expect(createHash("sha256").update(alterado, "utf8").digest("hex")).not.toBe(hash);
  });
});

describe.skipIf(emNeon())("consentimento do Assistente contra o banco descartável (RLS)", () => {
  let banco: BancoDeExecucao | undefined;
  let admin: pg.Client;
  let pool: pg.Pool;
  let porta: ReturnType<typeof fabricarComEstudante>;
  const a = randomUUID();
  const b = randomUUID();
  const c = randomUUID();

  const linhasDe = async (id: string) =>
    (
      await admin.query<{ versao: string; texto_hash: string; aceito_em: Date }>(
        `select versao, texto_hash, aceito_em from ${TABELA} where estudante_id = $1 order by versao`,
        [id],
      )
    ).rows;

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
      [c, "c"],
    ] as const) {
      await admin.query(`insert into auth."user" (id, email, role) values ($1, $2, 'estudante')`, [
        id,
        `${nome}-${id.slice(0, 8)}@convite.example`,
      ]);
    }
  }, 120_000);

  afterAll(async () => {
    await pool?.end().catch(() => {});
    await admin?.end().catch(() => {});
    if (banco) await removerBancoDeExecucao(banco.nome);
  });

  it("sem aceite não há consentimento vigente (controle negativo do estado inicial)", async () => {
    expect(await consentimentoVigente(a, undefined, porta)).toBe(false);
  });

  it("registrar grava (Estudante, versão, hash do texto atual) e passa a valer; só para quem aceitou", async () => {
    await registrarConsentimento(a, undefined, porta);
    const linhas = await linhasDe(a);
    expect(linhas).toHaveLength(1);
    expect(linhas[0]?.versao).toBe(VERSAO_DO_CONSENTIMENTO);
    expect(linhas[0]?.texto_hash).toBe(HASH_DO_CONSENTIMENTO);
    expect(await consentimentoVigente(a, undefined, porta)).toBe(true);
    // outro Estudante não herda o aceite
    expect(await consentimentoVigente(b, undefined, porta)).toBe(false);
    expect(await linhasDe(b)).toHaveLength(0);
  });

  it("repetir o mesmo aceite (duas abas, duplo toque) não duplica, não falha e não muda a data", async () => {
    const antes = (await linhasDe(a))[0]?.aceito_em;
    await registrarConsentimento(a, undefined, porta);
    await Promise.all([
      registrarConsentimento(a, undefined, porta),
      registrarConsentimento(a, undefined, porta),
    ]);
    const depois = await linhasDe(a);
    expect(depois).toHaveLength(1);
    expect(depois[0]?.aceito_em.getTime()).toBe(antes?.getTime());
  });

  it("a versão antiga NÃO vale: aceite de outra versão deixa o consentimento atual falso, e o aceite novo convive com o velho", async () => {
    await admin.query(
      `insert into ${TABELA} (estudante_id, versao, texto_hash) values ($1, 'provisorio-0', $2)`,
      [c, "a".repeat(64)],
    );
    expect(await consentimentoVigente(c, undefined, porta)).toBe(false);
    // controle positivo: a MESMA linha vale quando a versão atual é a dela
    expect(
      await consentimentoVigente(c, { versao: "provisorio-0", hash: "a".repeat(64) }, porta),
    ).toBe(true);
    await registrarConsentimento(c, undefined, porta);
    expect(await consentimentoVigente(c, undefined, porta)).toBe(true);
    expect(await linhasDe(c)).toHaveLength(2);
  });

  it("a MESMA versão com hash diferente não vale (o texto mudou sem a versão subir): exige novo aceite", async () => {
    expect(
      await consentimentoVigente(
        a,
        { versao: VERSAO_DO_CONSENTIMENTO, hash: "0".repeat(64) },
        porta,
      ),
    ).toBe(false);
    // controle positivo: com o hash certo vale
    expect(
      await consentimentoVigente(
        a,
        { versao: VERSAO_DO_CONSENTIMENTO, hash: HASH_DO_CONSENTIMENTO },
        porta,
      ),
    ).toBe(true);
  });

  it("o MESMO hash com OUTRA versão não vale (a versão é parte do aceite, não só o hash)", async () => {
    const e = randomUUID();
    await admin.query(`insert into auth."user" (id, email, role) values ($1, $2, 'estudante')`, [
      e,
      `e-${e.slice(0, 8)}@convite.example`,
    ]);
    await admin.query(
      `insert into ${TABELA} (estudante_id, versao, texto_hash) values ($1, 'provisorio-0', $2)`,
      [e, HASH_DO_CONSENTIMENTO],
    );
    expect(await consentimentoVigente(e, undefined, porta)).toBe(false);
    // controle positivo: com a versão que a linha tem, o mesmo hash vale
    expect(
      await consentimentoVigente(e, { versao: "provisorio-0", hash: HASH_DO_CONSENTIMENTO }, porta),
    ).toBe(true);
  });

  it("o aceite grava o que foi passado como versão atual (versão e hash do texto que a pessoa viu)", async () => {
    const d = randomUUID();
    await admin.query(`insert into auth."user" (id, email, role) values ($1, $2, 'estudante')`, [
      d,
      `d-${d.slice(0, 8)}@convite.example`,
    ]);
    await registrarConsentimento(d, { versao: "provisorio-9", hash: "b".repeat(64) }, porta);
    const linhas = await linhasDe(d);
    expect(linhas).toEqual([
      expect.objectContaining({ versao: "provisorio-9", texto_hash: "b".repeat(64) }),
    ]);
  });

  it("registrar para um Estudante pelo contexto de outro é impossível: a RLS recusa a linha forjada", async () => {
    // a porta põe `app.estudante_id` = quem chama; uma linha com OUTRO estudante_id viola o `with check`
    const cliente = await pool.connect();
    try {
      await cliente.query("begin");
      await cliente.query("select set_config('app.estudante_id', $1, true)", [a]);
      await expect(
        cliente.query(
          `insert into ${TABELA} (estudante_id, versao, texto_hash) values ($1, 'forjado', $2)`,
          [b, "c".repeat(64)],
        ),
      ).rejects.toMatchObject({ code: "42501" });
    } finally {
      await cliente.query("rollback").catch(() => {});
      cliente.release();
    }
    expect((await linhasDe(b)).filter((l) => l.versao === "forjado")).toHaveLength(0);
  });

  it("id que não é uuid falha antes de qualquer SQL", async () => {
    await expect(consentimentoVigente("nao-e-uuid", undefined, porta)).rejects.toThrow();
    await expect(registrarConsentimento("nao-e-uuid", undefined, porta)).rejects.toThrow();
  });
});
