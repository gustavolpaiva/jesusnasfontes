import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, sep } from "node:path";
import pg from "pg";
import ts from "typescript";
import { afterAll, beforeAll, describe, expect, inject, it, vi } from "vitest";
import {
  type BancoDeExecucao,
  criarBancoPreparado,
  removerBancoDeExecucao,
} from "../../support/banco-local";
import {
  comCadastroAberto,
  comTextoJuridicoLiberado,
  lerModeracao,
  limparCadastroAberto,
  semearContaEmAnalise,
  semearFilaDeCadastros,
  TETO_DE_CADASTROS,
} from "../../support/cadastro-aberto-e2e";

// Plano 06-34 (ABRE-04, ABRE-05; regra 17, AD6-44; T-06-64): o apoio que liga a chave do cadastro aberto em teste. Provado no banco
// descartável SÓ deste arquivo (fora do Neon): a chave liga só dentro de `fn`, volta a falso mesmo se `fn` lançar, o apoio recusa banco
// que não seja o descartável antes de conectar, e a limpeza apaga só o prefixo da execução. Endereços fictícios (`.invalid`).

vi.mock("server-only", () => ({}));

const emNeon = () => inject("alvoBanco") === "neon";
const CONFIG = "admin.cadastro_aberto_config";
const HISTORICO = "admin.cadastro_aberto_historico";

describe("recusa de banco que não é o descartável (sem banco)", () => {
  const remoto = "postgres://u:s@db.exemplo.invalid:5432/neondb";
  const alheio = "postgres://postgres@127.0.0.1:54331/teste_1_0a1b2c3d";

  it.each([remoto, alheio, ""])(
    "recusa %j ANTES de rodar `fn` e de qualquer conexão",
    async (url) => {
      const fn = vi.fn(async () => "x");
      await expect(comCadastroAberto(fn, { urlDoDono: url })).rejects.toThrow(/banco descartável/);
      await expect(comTextoJuridicoLiberado(fn, { urlDoDono: url })).rejects.toThrow(
        /banco descartável/,
      );
      expect(fn).not.toHaveBeenCalled();
      const o = { urlDoDono: url };
      await expect(semearContaEmAnalise("a-teste@exemplo.invalid", "aprovada", o)).rejects.toThrow(
        /banco descartável/,
      );
      await expect(semearFilaDeCadastros("prefixo-fila", 2, o)).rejects.toThrow(
        /banco descartável/,
      );
      await expect(lerModeracao("a-teste@exemplo.invalid", o)).rejects.toThrow(/banco descartável/);
      await expect(limparCadastroAberto("prefixo-fila", o)).rejects.toThrow(/banco descartável/);
    },
  );
});

describe.skipIf(emNeon())("Apoio do cadastro aberto (plano 06-34)", () => {
  let banco: BancoDeExecucao | undefined;
  let dono: pg.Client;
  const url = () => banco?.url as string;

  const estado = async () =>
    (
      await dono.query<{ aberto: boolean; liberado: boolean; efetivo: boolean }>(
        `select aberto, texto_juridico_liberado as liberado, admin.cadastro_aberto() as efetivo from ${CONFIG}`,
      )
    ).rows[0];
  const historico = async () =>
    (
      await dono.query<{ aberto: boolean; por: string | null; referencia_da_ordem: string | null }>(
        `select aberto, por, referencia_da_ordem from ${HISTORICO} order by em, aberto`,
      )
    ).rows;
  const n = async (consulta: string, parametros: unknown[] = []) =>
    (await dono.query<{ n: number }>(consulta, parametros)).rows[0]?.n ?? -1;

  beforeAll(async () => {
    const preparado = await criarBancoPreparado();
    banco = preparado.banco;
    dono = new pg.Client({ connectionString: banco.url });
    await dono.connect();
  }, 120_000);

  afterAll(async () => {
    await dono?.end().catch(() => {});
    if (banco) await removerBancoDeExecucao(banco.nome);
  });

  it("partida: chave e liberação desligadas", async () => {
    expect(await estado()).toEqual({ aberto: false, liberado: false, efetivo: false });
  });

  it("comCadastroAberto: dentro de `fn` a chave é verdadeira; depois, tudo falso; o histórico ganha ligar e desligar com o Admin de teste", async () => {
    const antes = (await historico()).length;
    const dentro = await comCadastroAberto(
      async (ctx) => {
        const e = await estado();
        expect(ctx.sessaoAdmin).not.toBeNull();
        return { e, ctx };
      },
      { urlDoDono: url() },
    );
    expect(dentro.e).toEqual({ aberto: true, liberado: true, efetivo: true });
    expect(await estado()).toEqual({ aberto: false, liberado: false, efetivo: false });
    const h = (await historico()).slice(antes);
    expect(h.map((x) => x.aberto)).toEqual([true, false]);
    for (const linha of h) {
      expect(linha.por).toBe(dentro.ctx.adminUsuarioId);
      expect(linha.referencia_da_ordem).toMatch(/^teste-06-34-(ligar|desligar)-[0-9a-f]{8}$/);
    }
  });

  it("`fn` que lança: a exceção sobe E chave e liberação voltam a falso (lido no banco)", async () => {
    await expect(
      comCadastroAberto(
        async () => {
          expect((await estado())?.efetivo).toBe(true);
          throw new Error("falha-do-teste");
        },
        { urlDoDono: url() },
      ),
    ).rejects.toThrow("falha-do-teste");
    expect(await estado()).toEqual({ aberto: false, liberado: false, efetivo: false });
  });

  it("partir de chave já ligada é recusado SEM alterar nada (controle negativo)", async () => {
    await dono.query(`update ${CONFIG} set aberto = true, texto_juridico_liberado = true`);
    try {
      const fn = vi.fn(async () => 1);
      await expect(comCadastroAberto(fn, { urlDoDono: url() })).rejects.toThrow(/já está ligada/);
      expect(fn).not.toHaveBeenCalled();
      expect(await estado()).toEqual({ aberto: true, liberado: true, efetivo: true });
    } finally {
      await dono.query(`update ${CONFIG} set aberto = false, texto_juridico_liberado = false`);
    }
    expect(await estado()).toEqual({ aberto: false, liberado: false, efetivo: false });
  });

  it("URL fora do descartável: recusa e o banco descartável não muda", async () => {
    const antes = { e: await estado(), h: (await historico()).length };
    await expect(
      comCadastroAberto(async () => 1, {
        urlDoDono: "postgres://postgres@127.0.0.1:54331/teste_1_0a1b2c3d",
      }),
    ).rejects.toThrow(/banco descartável/);
    expect({ e: await estado(), h: (await historico()).length }).toEqual(antes);
  });

  it("comTextoJuridicoLiberado: só a liberação vira verdadeira; se `fn` liga pela função e lança, tudo volta a falso", async () => {
    const visto = await comTextoJuridicoLiberado(async () => estado(), { urlDoDono: url() });
    expect(visto).toEqual({ aberto: false, liberado: true, efetivo: false });
    expect(await estado()).toEqual({ aberto: false, liberado: false, efetivo: false });

    await expect(
      comTextoJuridicoLiberado(
        async () => {
          // O Admin liga "pela tela": aqui, pela função real com uma sessão de Admin de teste.
          const s = await dono.query<{ id: string }>(
            `select s.id from auth.session s join auth."user" u on u.id = s.user_id
            where u.role = 'admin' and u.two_factor_enabled limit 1`,
          );
          await dono.query(
            "select admin.alterar_cadastro_aberto($1::uuid, true, 'teste ligar pela tela')",
            [s.rows[0]?.id],
          );
          expect((await estado())?.efetivo).toBe(true);
          throw new Error("tela-quebrou");
        },
        { urlDoDono: url() },
      ),
    ).rejects.toThrow("tela-quebrou");
    expect(await estado()).toEqual({ aberto: false, liberado: false, efetivo: false });
  });

  describe("sementes e limpeza", () => {
    it("semearContaEmAnalise cria convite `aberto` na moderação pedida e Estudante, sem ligar a chave", async () => {
      const email = "analise-um-aaaa@exemplo.invalid";
      const c = await semearContaEmAnalise(email, "aguardando_admin", { urlDoDono: url() });
      expect(c.email).toBe(email);
      expect(await lerModeracao(email, { urlDoDono: url() })).toMatchObject({
        estado: "aceito",
        moderacao: "aguardando_admin",
        origem: "aberto",
        moderadoEm: null,
        moderadoPor: null,
        motivo: null,
        papelDaConta: "estudante",
      });
      expect(await lerModeracao("ninguem-aaaa@exemplo.invalid", { urlDoDono: url() })).toBeNull();
      expect(await estado()).toEqual({ aberto: false, liberado: false, efetivo: false });
      await limparCadastroAberto("analise-um", { urlDoDono: url() });
    });

    it.each(["aguardando_email", "aprovada", "recusada"] as const)("semeia %s", async (m) => {
      const email = `moderacao-${m.replace("_", "-")}@exemplo.invalid`;
      await semearContaEmAnalise(email, m, { urlDoDono: url() });
      expect((await lerModeracao(email, { urlDoDono: url() }))?.moderacao).toBe(m);
      await limparCadastroAberto(`moderacao-${m.replace("_", "-")}`, { urlDoDono: url() });
    });

    it("e-mail fora do padrão de teste é recusado", async () => {
      for (const ruim of ["Maiuscula@exemplo.invalid", "x@gmail.com", "a b@exemplo.invalid", ""]) {
        await expect(semearContaEmAnalise(ruim, "aprovada", { urlDoDono: url() })).rejects.toThrow(
          /e-mail de teste/,
        );
      }
    });

    it("a fila: semeia N em aguardando_admin; passa do teto recusa sem escrever; prefixo curto ou com curinga é recusado", async () => {
      const contas = await semearFilaDeCadastros("fila-alfa", 3, { urlDoDono: url() });
      expect(contas).toHaveLength(3);
      expect(
        await n(
          `select count(*)::int as n from admin.convite where starts_with(email_norm, 'fila-alfa') and moderacao = 'aguardando_admin' and origem = 'aberto'`,
        ),
      ).toBe(3);
      await expect(
        semearFilaDeCadastros("fila-beta", TETO_DE_CADASTROS + 1, { urlDoDono: url() }),
      ).rejects.toThrow(/de 0 a/);
      expect(
        await n(`select count(*)::int as n from auth."user" where starts_with(email, 'fila-beta')`),
      ).toBe(0);
      for (const ruim of ["abc", "fila%", "Fila-Alfa", "fila_alfa"]) {
        await expect(semearFilaDeCadastros(ruim, 1, { urlDoDono: url() })).rejects.toThrow(
          /prefixo/,
        );
        await expect(limparCadastroAberto(ruim, { urlDoDono: url() })).rejects.toThrow(/prefixo/);
      }
      await limparCadastroAberto("fila-alfa", { urlDoDono: url() });
    });

    it("limpeza apaga só o prefixo: outro prefixo, Admin e e-mail fora do domínio ficam; sessões e verificações do prefixo saem", async () => {
      await semearFilaDeCadastros("limpa-um", 2, { urlDoDono: url() });
      const alheiaConta = await semearContaEmAnalise("limpa-dois-1@exemplo.invalid", "aprovada", {
        urlDoDono: url(),
      });
      // Armadilhas com o mesmo prefixo, que a limpeza NÃO pode tocar: Admin e domínio real.
      await dono.query(
        `insert into auth."user" (email, role) values ('limpa-um-admin@exemplo.invalid', 'admin')`,
      );
      await dono.query(
        `insert into auth."user" (email, role) values ('limpa-um-fora@exemplo.com', 'estudante')`,
      );
      // 06-47 (achado MEDIA do Codex): o CONVITE do Admin com o mesmo prefixo também é alheio e sobrevive.
      await dono.query(
        `insert into admin.convite (email_norm, estado) values ('limpa-um-admin@exemplo.invalid', 'aceito')`,
      );
      const um = (
        await dono.query<{ id: string }>(
          `select id from auth."user" where email = 'limpa-um-fila-1@exemplo.invalid'`,
        )
      ).rows[0]?.id;
      await dono.query(
        `insert into auth.session (user_id, token, expires_at) values ($1, $2, now() + interval '1 hour')`,
        [um, randomUUID()],
      );
      await dono.query(
        `insert into auth.verification (identifier, value, expires_at) values
           ('email-verification-otp-limpa-um-fila-1@exemplo.invalid', 'x', now() + interval '1 hour'),
           ('email-verification-otp-limpa-dois-1@exemplo.invalid', 'x', now() + interval '1 hour')`,
      );
      const apagado = await limparCadastroAberto("limpa-um", { urlDoDono: url() });
      expect(apagado).toEqual({ convites: 2, usuarios: 2, verificacoes: 1 });
      expect(await n(`select count(*)::int as n from auth.session where user_id = $1`, [um])).toBe(
        0,
      );
      expect(
        await n(
          `select count(*)::int as n from auth."user" where email = 'limpa-um-admin@exemplo.invalid'`,
        ),
      ).toBe(1);
      expect(
        await n(
          `select count(*)::int as n from admin.convite where email_norm = 'limpa-um-admin@exemplo.invalid'`,
        ),
      ).toBe(1);
      expect(
        await n(
          `select count(*)::int as n from auth."user" where email = 'limpa-um-fora@exemplo.com'`,
        ),
      ).toBe(1);
      expect(
        await n(`select count(*)::int as n from auth."user" where id = $1`, [
          alheiaConta.usuarioId,
        ]),
      ).toBe(1);
      expect(
        await n(`select count(*)::int as n from admin.convite where id = $1`, [
          alheiaConta.convite,
        ]),
      ).toBe(1);
      expect(
        await n(
          `select count(*)::int as n from auth.verification where identifier like '%limpa-dois-1%'`,
        ),
      ).toBe(1);
      // Segunda limpeza do mesmo prefixo não acha nada.
      expect(await limparCadastroAberto("limpa-um", { urlDoDono: url() })).toEqual({
        convites: 0,
        usuarios: 0,
        verificacoes: 0,
      });
      await dono.query(
        `delete from auth."user" where email in ('limpa-um-admin@exemplo.invalid', 'limpa-um-fora@exemplo.com')`,
      );
      await dono.query(
        `delete from admin.convite where email_norm = 'limpa-um-admin@exemplo.invalid'`,
      );
      await dono.query(`delete from auth.verification where identifier like '%limpa-dois-1%'`);
      await limparCadastroAberto("limpa-dois", { urlDoDono: url() });
    });

    it("limpeza acima do teto de alvos aborta SEM apagar", async () => {
      // O teto de 200 vale para criar e para apagar: 201 contas do mesmo prefixo, semeadas à mão, não são apagadas.
      await dono.query(
        `insert into auth."user" (email, role)
         select 'teto-alto-' || g || '@exemplo.invalid', 'estudante' from generate_series(1, $1) g`,
        [TETO_DE_CADASTROS + 1],
      );
      try {
        await expect(limparCadastroAberto("teto-alto", { urlDoDono: url() })).rejects.toThrow(
          /teto/,
        );
        expect(
          await n(
            `select count(*)::int as n from auth."user" where starts_with(email, 'teto-alto-')`,
          ),
        ).toBe(TETO_DE_CADASTROS + 1);
      } finally {
        await dono.query(
          `delete from auth."user" where starts_with(email, 'teto-alto-') and right(email, 16) = '@exemplo.invalid'`,
        );
      }
    });
  });
});

// --- Task 2: nenhum outro caminho liga a chave nos testes -----------------------------------------------------------------------------

const RAIZ_DOS_TESTES = join(__dirname, "..", "..");
/** O próprio apoio, e a lista FECHADA dos testes de integração dos planos 06-25, 06-27, 06-28 e 06-33, escritos antes do apoio existir. */
const APOIO = "support/cadastro-aberto-e2e.ts";
/** Este arquivo é o instrumento: prova o apoio no banco descartável DELE e traz os literais da varredura. */
const ESTE = "integration/cadastro-aberto/semente.test.ts";
const ANTERIORES = new Set(
  [
    "chave.test.ts",
    "migracao-0061.test.ts",
    "chave-modulo.test.ts",
    "limite-banco.test.ts",
    "cadastrar.test.ts",
  ].map((f) => `integration/cadastro-aberto/${f}`),
);
// 06-47 (achado MEDIA do Codex): os padrões olhavam o VALOR (`true`, `$`), e `'t'`, `'true'`, `1`, `not aberto` passavam. Agora a ESCRITA na
// tabela da chave basta, qualquer que seja o valor: DML na tabela, atribuição `set <coluna> =` e a função de ligar.
const PADROES_QUE_LIGAM: RegExp[] = [
  /alterar_cadastro_aberto\s*\(/i,
  /\b(update|insert\s+into|delete\s+from|truncate(\s+table)?)\s+(only\s+)?("?admin"?\s*\.\s*)?"?cadastro_aberto_config\b/i,
  /texto_juridico_liberado\s*=\s*(true|\$)/i,
  /\baberto\s*=\s*true\b/i,
];
// `aberto` é nome comum de coluna em outras tabelas: a atribuição só conta no arquivo que cita a chave (`cadastro_aberto`).
const PADROES_QUE_LIGAM_NO_CONTEXTO_DA_CHAVE: RegExp[] = [
  /\bset\s+[^;]*?\b(aberto|texto_juridico_liberado)\s*=/i,
  /\bon\s+conflict\b[^;]*\bdo\s+update\b[^;]*\b(aberto|texto_juridico_liberado)\b/i,
  // 06-47 r2: atribuição em tupla (`set (aberto, texto_juridico_liberado) = (...)`) e alvo interpolado (`update ${CONFIG} set ...`).
  /\bset\s*\([^)]*\b(aberto|texto_juridico_liberado)\b[^)]*\)\s*=/i,
];
/** Alvo interpolado: a constante que guarda o nome da tabela da chave e é usada como alvo de escrita (`update ${CONFIG} set ...`). */
function escreveEmAlvoInterpolado(texto: string): boolean {
  // Constantes pelo AST (06-47 r4): anotação de tipo em várias linhas, `as const`, `satisfies` e qualquer quebra de linha não a escondem.
  const nomes: string[] = [];
  const arquivo = ts.createSourceFile("x.ts", texto, ts.ScriptTarget.Latest, true);
  const ir = (n: ts.Node) => {
    if (
      ts.isVariableDeclaration(n) &&
      ts.isIdentifier(n.name) &&
      n.initializer &&
      /cadastro_aberto_config/i.test(n.initializer.getText())
    ) {
      nomes.push(n.name.text.replace(/\$/g, "\\$"));
    }
    ts.forEachChild(n, ir);
  };
  ir(arquivo);
  return nomes.some((n) =>
    new RegExp(
      `\\b(update|insert\\s+into|delete\\s+from|truncate(\\s+table)?)\\s+(only\\s+)?\\$\\{\\s*${n}\\s*\\}`,
      "i",
    ).test(texto),
  );
}
const liga = (texto: string) =>
  PADROES_QUE_LIGAM.some((p) => p.test(texto)) ||
  escreveEmAlvoInterpolado(texto) ||
  (/cadastro_aberto/i.test(texto) &&
    PADROES_QUE_LIGAM_NO_CONTEXTO_DA_CHAVE.some((p) => p.test(texto)));

function arquivosDeTeste(raiz: string): string[] {
  const achados: string[] = [];
  const andar = (dir: string) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const caminho = join(dir, e.name);
      if (e.isDirectory()) {
        if (e.name !== "node_modules") andar(caminho);
      } else if (/\.tsx?$/.test(e.name)) {
        achados.push(caminho);
      }
    }
  };
  andar(raiz);
  return achados;
}

/** Devolve, por arquivo, o motivo de reprovar; vazio = nenhum caminho de ligar fora do apoio e da lista fechada. */
function varrerCaminhosQueLigamAChave(raiz: string): string[] {
  const problemas: string[] = [];
  for (const arquivo of arquivosDeTeste(raiz)) {
    const rel = relative(raiz, arquivo).split(sep).join("/");
    if (rel === APOIO || rel === ESTE) continue;
    const texto = readFileSync(arquivo, "utf8");
    if (!liga(texto)) continue;
    if (!ANTERIORES.has(rel)) {
      problemas.push(`${rel}: liga a chave por fora do apoio e fora da lista fechada`);
    } else if (
      !texto.includes("criarBancoPreparado") ||
      !/\b(finally|afterEach|afterAll)\b/.test(texto)
    ) {
      problemas.push(`${rel}: da lista fechada, mas sem banco descartável próprio ou sem desfazer`);
    }
  }
  return problemas;
}

describe("Nenhum outro caminho liga a chave nos testes (Task 2)", () => {
  it("a árvore real de tests/ está limpa", () => {
    expect(varrerCaminhosQueLigamAChave(RAIZ_DOS_TESTES)).toEqual([]);
  });

  it("controle positivo: arquivo novo que liga a chave reprova; arquivo limpo e arquivo só do apoio não", () => {
    const raiz = mkdtempSync(join(tmpdir(), "varredura-0634-"));
    try {
      mkdirSync(join(raiz, "integration", "cadastro-aberto"), { recursive: true });
      mkdirSync(join(raiz, "support"), { recursive: true });
      const chamada = `select admin.${"alterar_"}${"cadastro_aberto"}($1, true, $2)`;
      const liberar = `update admin.x set ${"texto_juridico_"}${"liberado"} = ${"tr"}${"ue"}`;
      writeFileSync(join(raiz, "support", "cadastro-aberto-e2e.ts"), `${chamada}\n${liberar}\n`);
      writeFileSync(
        join(raiz, "integration", "cadastro-aberto", "limpo.test.ts"),
        "expect(1).toBe(1);\n",
      );
      expect(varrerCaminhosQueLigamAChave(raiz)).toEqual([]);

      writeFileSync(join(raiz, "integration", "cadastro-aberto", "novo.test.ts"), `${chamada}\n`);
      expect(varrerCaminhosQueLigamAChave(raiz)).toEqual([
        "integration/cadastro-aberto/novo.test.ts: liga a chave por fora do apoio e fora da lista fechada",
      ]);
      rmSync(join(raiz, "integration", "cadastro-aberto", "novo.test.ts"));

      writeFileSync(join(raiz, "integration", "novo2.test.ts"), `${liberar}\n`);
      expect(varrerCaminhosQueLigamAChave(raiz)).toHaveLength(1);
      rmSync(join(raiz, "integration", "novo2.test.ts"));

      // 06-47: a escrita direta na tabela da chave reprova qualquer que seja o valor (literal `'t'`, `1`, `not aberto`, constante).
      const escritas = [
        `await dono.query("update admin.cadastro_aberto_config set aberto = 't', texto_juridico_liberado = 't'");`,
        `await dono.query("update admin.cadastro_aberto_config set aberto = 1");`,
        `await dono.query('update "admin"."cadastro_aberto_config" set aberto = not aberto');`,
        "const T = 'admin.cadastro_aberto_config'; await dono.query(`update ${T} set aberto = 'yes'`);",
        `await dono.query("insert into admin.cadastro_aberto_config (aberto) values ('t') on conflict (id) do update set aberto = excluded.aberto");`,
        `await dono.query("delete from admin.cadastro_aberto_config");`,
        // 06-47 r2: alvo interpolado com atribuição em tupla, e alvo interpolado sem atribuição reconhecível.
        "const CONFIG = 'admin.cadastro_aberto_config'; await dono.query(`update ${CONFIG} set (aberto, texto_juridico_liberado) = (true, true)`);",
        "const CONFIG = 'admin.cadastro_aberto_config'; await dono.query(`update ${CONFIG} set aberto = (select true)`);",
        // r3: constante com anotação de tipo.
        "const CONFIG: string = 'admin.cadastro_aberto_config'; await dono.query(`delete from ${CONFIG}`);",
        "const CONFIG: Readonly<string> = 'admin.cadastro_aberto_config'; await dono.query(`truncate ${CONFIG}`);",
        // r4: anotação de tipo em várias linhas, `as const`, `satisfies`, inicializador em outra linha.
        "const CONFIG: Readonly<\n  string\n> = 'admin.cadastro_aberto_config'; await dono.query(`truncate ${CONFIG}`);",
        "const CONFIG = 'admin.cadastro_aberto_config' as const; await dono.query(`delete from ${CONFIG}`);",
        "const CONFIG =\n  'admin.cadastro_aberto_config' satisfies string; await dono.query(`update ${CONFIG} set aberto = 't'`);",
      ];
      for (const [i, texto] of escritas.entries()) {
        const nome = join(raiz, "integration", `escrita${i}.test.ts`);
        writeFileSync(nome, `${texto}\n`);
        expect(varrerCaminhosQueLigamAChave(raiz), texto).toHaveLength(1);
        rmSync(nome);
      }
      // Controle negativo: LER a tabela da chave não é ligar.
      writeFileSync(
        join(raiz, "integration", "le.test.ts"),
        `await dono.query("select aberto from admin.cadastro_aberto_config");\n`,
      );
      expect(varrerCaminhosQueLigamAChave(raiz)).toEqual([]);
      rmSync(join(raiz, "integration", "le.test.ts"));

      // Da lista fechada, mas sem banco descartável próprio nem desfazer: também reprova.
      writeFileSync(join(raiz, "integration", "cadastro-aberto", "chave.test.ts"), `${chamada}\n`);
      expect(varrerCaminhosQueLigamAChave(raiz)).toEqual([
        "integration/cadastro-aberto/chave.test.ts: da lista fechada, mas sem banco descartável próprio ou sem desfazer",
      ]);
    } finally {
      rmSync(raiz, { recursive: true, force: true });
    }
  });
});
