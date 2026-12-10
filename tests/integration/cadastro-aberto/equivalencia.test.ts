import { randomBytes } from "node:crypto";
import { mkdtempSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, inject, it, vi } from "vitest";
import { obterPool } from "@/db/cliente";
import {
  type BancoDeExecucao,
  criarBancoPreparado,
  removerBancoDeExecucao,
} from "../../support/banco-local";
import { comCadastroAberto } from "../../support/cadastro-aberto-e2e";
import { comHumano } from "../../support/humano-de-teste";

// Plano 06-38 (ABRE-06; AD6-13, AD6-24; T-06-71, T-06-72): o pedido de cadastro responde igual e FAZ O MESMO TRABALHO DE BANCO em todo
// caso (e-mail novo, convite do Admin, usuário sem convite, convite recusado, teto do e-mail, teto diário, fila cheia), pela ação real
// `pedirCadastro`, com a chave ligada pelo apoio do 06-34 em banco descartável SÓ deste arquivo (nunca Neon, nunca cofre).
//
// O QUE ESTE TESTE PROVA: a propriedade ESTRUTURAL, determinística: (1) o estado devolvido é `{ etapa: "enviado" }` em todos os casos;
// (2) a sequência de operações de banco (verbo e tabela, na ordem, contando as feitas depois da resposta) é a do e-mail novo, mais a
// única limpeza de depois (`delete from auth.verification`) que a recusa acrescenta no lugar do e-mail real; (3) só o e-mail novo e o
// convite do Admin enviam e-mail.
// O QUE NÃO PROVA: tempo de resposta (T-06-72). O gatilho faz trabalho diferente dentro da mesma instrução SQL e o envio real não é
// medido; igualdade de tempo seria afirmação sem medida, como na entrada (`tests/integration/identidade/equivalencia.test.ts`).
//
// INSTRUMENTO VALIDADO: dois mutantes, cada um num `it` que ESPERA a violação: (a) `trabalhoEquivalente` vazio (a recusa fica com menos
// operações); (b) a recusa chamando `darAcesso` (o teto do e-mail envia e-mail; as recusas de e-mail sem convite ganham operação a mais).
// Endereços só `.invalid`; nenhum e-mail real (transporte em arquivo).

vi.mock("server-only", () => ({}));

const ip = vi.hoisted(() => ({ atual: "10.38.0.1" }));
vi.mock("next/headers", () => ({
  headers: async () => new Headers({ "x-real-ip": ip.atual }),
}));

const mutante = vi.hoisted(() => ({ modo: "nenhum" as "nenhum" | "vazio" | "darAcesso" }));
vi.mock("@/modules/identidade/acesso", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/modules/identidade/acesso")>();
  return {
    ...real,
    trabalhoEquivalente: async (email: string) => {
      if (mutante.modo === "vazio") return;
      if (mutante.modo === "darAcesso") {
        return real.darAcesso(email, new Headers({ "x-real-ip": "10.38.250.1" }));
      }
      return real.trabalhoEquivalente(email);
    },
  };
});

const emNeon = () => inject("alvoBanco") === "neon";
const DOMINIO = "equiv.invalid";
const LIMPEZA = "delete from auth.verification";

type Caso =
  | "novo"
  | "convite-do-admin"
  | "usuario-sem-convite"
  | "recusado"
  | "teto-do-email"
  | "teto-diario"
  | "fila-cheia";

type Medida = {
  caso: Caso;
  estado: unknown;
  operacoes: string[];
  emails: number;
  /** Convites e contas com o e-mail DEPOIS do pedido (prova de que o caso exerceu o que diz). */
  convites: number;
  contas: number;
};

// Reduz cada SQL a "verbo tabela" (sem parâmetros), como na equivalência da entrada.
function rotulo(texto0: string): string {
  const texto = texto0.replace(/\s+/g, " ").trim();
  const verbo = /^(select|insert into|delete from|update|begin|commit|rollback|with)/i.exec(
    texto,
  )?.[1];
  const tabela = /"(\w+)"\."(\w+)"/.exec(texto);
  return `${(verbo ?? texto.slice(0, 12)).toLowerCase()} ${tabela ? `${tabela[1]}.${tabela[2]}` : ""}`.trim();
}

/** Casos em que a recusa troca o e-mail real pelo trabalho equivalente (e por isso acrescenta a limpeza de depois). */
const SEM_EMAIL: ReadonlySet<Caso> = new Set([
  "usuario-sem-convite",
  "recusado",
  "teto-do-email",
  "teto-diario",
  "fila-cheia",
]);

/** Função pura: o que está fora da equivalência, em frases. Vazia = equivalente. */
function violacoes(medidas: Medida[]): string[] {
  const base = medidas.find((m) => m.caso === "novo");
  if (!base) return ["sem a medida do e-mail novo"];
  const achados: string[] = [];
  for (const m of medidas) {
    if (JSON.stringify(m.estado) !== JSON.stringify({ etapa: "enviado" })) {
      achados.push(`${m.caso}: estado ${JSON.stringify(m.estado)}`);
    }
    const emailsEsperados = SEM_EMAIL.has(m.caso) ? 0 : 1;
    if (m.emails !== emailsEsperados) {
      achados.push(`${m.caso}: ${m.emails} e-mail(s), esperava ${emailsEsperados}`);
    }
    const cabeca = m.operacoes.slice(0, base.operacoes.length);
    if (JSON.stringify(cabeca) !== JSON.stringify(base.operacoes)) {
      achados.push(`${m.caso}: operações diferentes do e-mail novo`);
    }
    const cauda = m.operacoes.slice(base.operacoes.length);
    const caudaEsperada = SEM_EMAIL.has(m.caso) ? [LIMPEZA] : [];
    if (JSON.stringify(cauda) !== JSON.stringify(caudaEsperada)) {
      achados.push(
        `${m.caso}: cauda ${JSON.stringify(cauda)}, esperava ${JSON.stringify(caudaEsperada)}`,
      );
    }
  }
  return achados;
}

describe.skipIf(emNeon())(
  "cadastro aberto: a resposta e o trabalho são equivalentes (06-38)",
  () => {
    let banco: BancoDeExecucao | undefined;
    let dono: pg.Client;
    const pasta = mkdtempSync(join(tmpdir(), "jnf-equiv-cadastro-"));
    const original = pg.Client.prototype.query;
    let registro: string[] | null = null;
    let ipN = 0;
    const novoIp = () => `10.38.${Math.floor(++ipN / 250)}.${(ipN % 250) + 1}`;
    const novoEmail = (p: string) => `${p}-${randomBytes(5).toString("hex")}@${DOMINIO}`;
    const emails = () => readdirSync(pasta).filter((n) => !n.endsWith(".parcial")).length;
    const esperar = () => new Promise((r) => setTimeout(r, 450)); // o que roda depois da resposta (waitUntil)

    const limpar = async () => {
      await dono.query("delete from admin.convite where email_norm like $1", [`%@${DOMINIO}`]);
      await dono.query(`delete from auth."user" where email like $1`, [`%@${DOMINIO}`]);
    };

    /** Chama a ação real e devolve estado, operações de banco (inclusive as de depois da resposta) e e-mails enviados. */
    async function pedir(
      email: string,
    ): Promise<{ estado: unknown; operacoes: string[]; emails: number }> {
      const { pedirCadastro } = await import("@/modules/identidade/cadastro-aberto/acoes");
      const dados = new FormData();
      dados.set("email", email);
      comHumano(dados, "cadastro");
      ip.atual = novoIp();
      const antes = emails();
      registro = [];
      const estado = await pedirCadastro({ etapa: "email", emailDigitado: "" }, dados);
      await esperar();
      const operacoes = registro;
      registro = null;
      return { estado, operacoes, emails: emails() - antes };
    }

    const contar = async (email: string) => ({
      convites: (await dono.query("select 1 from admin.convite where email_norm = $1", [email]))
        .rowCount as number,
      contas: (await dono.query(`select 1 from auth."user" where email = $1`, [email]))
        .rowCount as number,
    });

    async function medir(caso: Caso, preparar: (email: string) => Promise<void>): Promise<Medida> {
      const email = novoEmail(caso);
      await preparar(email);
      const r = await pedir(email);
      return { caso, ...r, ...(await contar(email)) };
    }

    /** Mede os sete casos, um por vez, limpando o que cada um criou (a contagem do dia e a fila de um não vazam para o outro). */
    async function medirTodos(): Promise<Medida[]> {
      const { convidar } = await import("@/modules/identidade/convite");
      const medidas: Medida[] = [];
      // Aquecimento fora da medida: a primeira chamada do processo faz uma consulta de partida da conexão (medido: 1 `select` a mais).
      await pedir(novoEmail("aquecimento"));
      const caso = async (c: Caso, preparar: (e: string) => Promise<void> = async () => {}) => {
        await limpar();
        medidas.push(await medir(c, preparar));
        await limpar();
      };
      await caso("novo");
      await caso("convite-do-admin", async (e) => {
        await convidar(e, null, { enviar: false });
      });
      await caso("usuario-sem-convite", async (e) => {
        await dono.query(`insert into auth."user" (email, role) values ($1, 'estudante')`, [e]);
      });
      await caso("recusado", async (e) => {
        await dono.query(
          `insert into admin.convite (email_norm, estado, origem, moderacao, revogado_em)
         values ($1, 'revogado', 'aberto', 'recusada', now())`,
          [e],
        );
        await dono.query(`insert into auth."user" (email, role) values ($1, 'estudante')`, [e]);
      });
      await caso("teto-do-email", async (e) => {
        // Três pedidos do mesmo e-mail em 10 minutos, de redes diferentes (fora da medida): o quarto é o medido.
        for (let i = 0; i < 3; i++) await pedir(e);
      });
      await caso("teto-diario", async (e) => {
        void e;
        await dono.query(
          `insert into admin.convite (email_norm, estado, origem, moderacao)
         select 'sem-' || g || '-' || gen_random_uuid() || '@${DOMINIO}', 'pendente', 'aberto', 'aguardando_email'
           from generate_series(1, 50) g`,
        );
      });
      await caso("fila-cheia", async (e) => {
        void e;
        await dono.query(
          `insert into admin.convite (email_norm, estado, origem, moderacao, criado_em)
         select 'sem-' || g || '-' || gen_random_uuid() || '@${DOMINIO}', 'pendente', 'aberto', 'aguardando_email', now() - interval '3 days'
           from generate_series(1, 200) g`,
        );
        await dono.query(
          `update admin.convite set moderacao = 'aguardando_admin' where email_norm like 'sem-%@${DOMINIO}'`,
        );
      });
      return medidas;
    }

    const medirComAChave = (): Promise<Medida[]> =>
      comCadastroAberto(async () => medirTodos(), { urlDoDono: banco?.url });

    beforeAll(async () => {
      const preparado = await criarBancoPreparado();
      banco = preparado.banco;
      Object.assign(process.env, preparado.env);
      process.env.BETTER_AUTH_SECRET = randomBytes(32).toString("hex");
      process.env.MAIL_TRANSPORT = "arquivo";
      process.env.MAIL_DIR = pasta;
      process.env.APP_URL = "http://localhost:3999";
      dono = new pg.Client({ connectionString: banco.url });
      await dono.connect();
      // biome-ignore lint/suspicious/noExplicitAny: espião sobre a assinatura sobrecarregada do pg
      (pg.Client.prototype as any).query = function (this: unknown, ...args: any[]) {
        const primeiro = args[0];
        const texto = typeof primeiro === "string" ? primeiro : primeiro?.text;
        if (registro && typeof texto === "string") registro.push(rotulo(texto));
        // biome-ignore lint/suspicious/noExplicitAny: repassa tal e qual
        return (original as any).apply(this, args);
      };
    }, 120_000);

    afterAll(async () => {
      pg.Client.prototype.query = original;
      mutante.modo = "nenhum";
      await obterPool()
        .end()
        .catch(() => {});
      await dono?.end().catch(() => {});
      if (banco) await removerBancoDeExecucao(banco.nome);
    });

    it("os sete casos respondem `enviado` e fazem a mesma sequência de operações; só e-mail novo e convite do Admin enviam e-mail", async () => {
      mutante.modo = "nenhum";
      const medidas = await medirComAChave();
      const por = (c: Caso) => medidas.find((m) => m.caso === c) as Medida;

      // Controle positivo: o instrumento enxerga o trabalho (2 limites, a instrução única, o acesso) e cada caso exerceu o que diz.
      const base = por("novo").operacoes;
      expect(base.length).toBeGreaterThanOrEqual(8);
      // a leitura da chave, os dois limites e a instrução única (`with`) vêm antes do acesso
      expect(base.slice(0, 5).map((o) => o.split(" ")[0])).toContain("with");
      expect(por("novo")).toMatchObject({ convites: 1, contas: 1, emails: 1 });
      expect(por("convite-do-admin")).toMatchObject({ convites: 1, emails: 1 });
      expect(por("usuario-sem-convite")).toMatchObject({ convites: 0, contas: 1, emails: 0 });
      expect(por("recusado")).toMatchObject({ convites: 1, emails: 0 });
      expect(por("teto-do-email")).toMatchObject({ convites: 1, emails: 0 }); // o convite é dos três primeiros pedidos
      expect(por("teto-diario")).toMatchObject({ convites: 0, contas: 0, emails: 0 });
      expect(por("fila-cheia")).toMatchObject({ convites: 0, contas: 0, emails: 0 });

      expect(violacoes(medidas)).toEqual([]);
    }, 120_000);

    it("controle negativo 1: com `trabalhoEquivalente` vazio, as recusas ficam com menos operações e o teste reprova", async () => {
      mutante.modo = "vazio";
      try {
        const achados = violacoes(await medirComAChave());
        expect(achados.length).toBeGreaterThan(0);
        // `recusado` e `usuario-sem-convite` não passam pelo ramo recusado do núcleo (a instrução é aceita e `darAcesso` já faz o trabalho)
        for (const c of ["teto-do-email", "teto-diario", "fila-cheia"] as const) {
          expect(
            achados.some((a) => a.startsWith(`${c}: operações diferentes`)),
            `${c} deveria reprovar: ${achados.join(" | ")}`,
          ).toBe(true);
        }
      } finally {
        mutante.modo = "nenhum";
      }
    }, 120_000);

    it("controle negativo 2: com a recusa chamando `darAcesso`, o teto do e-mail envia e-mail e as recusas sem convite mudam de sequência", async () => {
      mutante.modo = "darAcesso";
      try {
        const achados = violacoes(await medirComAChave());
        expect(
          achados.some((a) => a.startsWith("teto-do-email: 1 e-mail(s)")),
          achados.join(" | "),
        ).toBe(true);
        for (const c of ["teto-diario", "fila-cheia"] as const) {
          expect(
            achados.some(
              (a) => a.startsWith(`${c}: operações diferentes`) || a.startsWith(`${c}: cauda`),
            ),
            `${c} deveria reprovar: ${achados.join(" | ")}`,
          ).toBe(true);
        }
      } finally {
        mutante.modo = "nenhum";
      }
    }, 120_000);
  },
);
