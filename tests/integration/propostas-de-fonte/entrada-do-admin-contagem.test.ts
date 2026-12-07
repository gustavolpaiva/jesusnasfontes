import { randomUUID } from "node:crypto";
import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, inject, it, vi } from "vitest";
import { fabricarComAdmin } from "@/db/com-admin";
import { metaDaLinhaDePropostas, textoDaLinhaDePropostas } from "@/modules/acervo/navegacao-admin";
import { contarPropostasDeFontePendentesDoAdmin } from "@/modules/propostas-de-fonte/admin-leitura";
import { ADMIN_ENTRADA } from "@/modules/propostas-de-fonte/textos";
import { urlDoPapel } from "../../../src/db/url";
import {
  type BancoDeExecucao,
  criarBancoPreparado,
  removerBancoDeExecucao,
} from "../../support/banco-local";
import { criarSessaoDeTeste } from "../../support/sessao-admin-banco";

vi.mock("server-only", () => ({}));

// A sessão do Admin e a porta do banco são do banco descartável DESTE arquivo: a guarda e a porta reais do módulo entram em cena
// (`contarPropostasDeFontePendentesDoAdmin` roda inteira), só o endereço do banco e a sessão vêm do teste.
const ambiente = vi.hoisted(() => ({
  sessaoId: "",
  porta: null as null | ((...a: unknown[]) => unknown),
}));
vi.mock("@/modules/identidade/sessao", () => ({
  exigirAdmin: async () => ({ sessao: { id: ambiente.sessaoId } }),
}));
vi.mock("@/db/com-admin", async (original) => ({
  ...(await original<typeof import("@/db/com-admin")>()),
  comAdmin: (...a: unknown[]) => ambiente.porta?.(...a),
}));

// Plano 05-28 (PROP-03; AD5-09, AD5-12): a prova EXATA da contagem de pendentes da entrada da Administração (semear 2, ver +2,
// decidir 1, ver −1; leitura que falha some, nunca vira um número). A contagem é GLOBAL, então só um banco exclusivo da execução
// a afirma por igualdade; o e2e, de banco compartilhado, afirma só cota inferior. Banco descartável SÓ deste arquivo; fora do Neon.

const emNeon = () => inject("alvoBanco") === "neon";
const PROPOSTA = "privado.proposta_de_fonte";
const DECISAO = "admin.decisao_de_proposta_de_fonte";

describe("o texto da linha (função pura)", () => {
  it("0 é 'Nenhuma pendência'; 1 é singular; o resto é plural com o número", () => {
    expect(textoDaLinhaDePropostas(0)).toBe(ADMIN_ENTRADA.nenhuma);
    expect(textoDaLinhaDePropostas(1)).toBe("1 Proposta de fonte pendente");
    expect(textoDaLinhaDePropostas(2)).toBe("2 Propostas de fonte pendentes");
    expect(textoDaLinhaDePropostas(37)).toBe("37 Propostas de fonte pendentes");
  });

  it("a leitura que falha deixa a linha sem contagem (null), nunca 0 nem outro número", async () => {
    expect(await metaDaLinhaDePropostas(async () => 3)).toBe("3 Propostas de fonte pendentes");
    expect(await metaDaLinhaDePropostas(async () => 0)).toBe(ADMIN_ENTRADA.nenhuma);
    const repassados: unknown[] = [];
    const falha = new Error("banco fora");
    expect(
      await metaDaLinhaDePropostas(
        async () => {
          throw falha;
        },
        (e) => repassados.push(e),
      ),
    ).toBeNull();
    // O erro de fluxo do framework é entregue a quem sabe repassá-lo.
    expect(repassados).toEqual([falha]);
  });
});

describe.skipIf(emNeon())("a contagem da entrada sobre o banco real (plano 05-28)", () => {
  let banco: BancoDeExecucao | undefined;
  let dono: pg.Client;
  let pool: pg.Pool;
  const estudantes: string[] = [];

  const novoEstudante = async () => {
    const id = randomUUID();
    await dono.query(`insert into auth."user" (id, email, role) values ($1, $2, 'estudante')`, [
      id,
      `e-${id}@exemplo.invalid`,
    ]);
    estudantes.push(id);
    return id;
  };
  const semear = async (estudanteId: string, n: number) => {
    const r = await dono.query<{ id: string }>(
      `insert into ${PROPOSTA} (estudante_id, autor, titulo, edicao, motivo, endereco, origem)
       values ($1, 'Autor de teste', $2, 'Edição de teste', 'Motivo do Estudante.', 'https://exemplo.invalid/obra', 'assistente')
       returning id`,
      [estudanteId, `Título ${n}`],
    );
    return (r.rows[0] as { id: string }).id;
  };
  const meta = () => metaDaLinhaDePropostas(() => contarPropostasDeFontePendentesDoAdmin());

  beforeAll(async () => {
    const preparado = await criarBancoPreparado();
    banco = preparado.banco;
    dono = new pg.Client({ connectionString: banco.url });
    await dono.connect();
    pool = new pg.Pool({
      connectionString: urlDoPapel("app", { agrupada: false }, preparado.env),
      max: 4,
    });
    pool.on("error", () => {});
    const porta = fabricarComAdmin(
      () => drizzle(pool),
      async () => undefined,
    );
    ambiente.porta = (...a) => (porta as (...x: unknown[]) => unknown)(...a);
    ambiente.sessaoId = (await criarSessaoDeTeste(dono, "admin-com-segundo-fator")).sessaoId;
  }, 120_000);

  afterAll(async () => {
    await pool?.end().catch(() => {});
    await dono?.end().catch(() => {});
    if (banco) await removerBancoDeExecucao(banco.nome);
  });

  it("semear 2 mostra +2, decidir 1 mostra −1, e cada texto é o exato da linha", async () => {
    // Controle de partida: banco exclusivo, sem Proposta alguma.
    expect(await meta()).toBe(ADMIN_ENTRADA.nenhuma);
    const e = await novoEstudante();
    const a = await semear(e, 1);
    await semear(e, 2);
    expect(await contarPropostasDeFontePendentesDoAdmin()).toBe(2);
    expect(await meta()).toBe("2 Propostas de fonte pendentes");
    // A decisão entra pela tabela de decisões (a derivação do banco), como na prova da leitura do Admin.
    await dono.query(
      `insert into ${DECISAO} (proposta_id, decisao, motivo) values ($1, 'recusada', $2)`,
      [a, "Motivo da decisão de teste."],
    );
    expect(await contarPropostasDeFontePendentesDoAdmin()).toBe(1);
    expect(await meta()).toBe("1 Proposta de fonte pendente");
  });

  it("uma sessão sem direito lê 0, e a contagem que falha some (a linha fica sem número)", async () => {
    // Controle positivo: com a sessão de Admin, o que há aparece.
    const antes = await contarPropostasDeFontePendentesDoAdmin();
    expect(antes).toBeGreaterThan(0);
    const sessaoDoAdmin = ambiente.sessaoId;
    const portaReal = ambiente.porta;
    try {
      ambiente.sessaoId = randomUUID();
      expect(await contarPropostasDeFontePendentesDoAdmin()).toBe(0);
      ambiente.sessaoId = sessaoDoAdmin;
      ambiente.porta = () => Promise.reject(new Error("banco fora"));
      expect(await meta()).toBeNull();
    } finally {
      ambiente.sessaoId = sessaoDoAdmin;
      ambiente.porta = portaReal;
    }
    expect(await contarPropostasDeFontePendentesDoAdmin()).toBe(antes);
  });
});
