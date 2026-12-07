import { readFileSync } from "node:fs";
import { join } from "node:path";
import { PgDialect } from "drizzle-orm/pg-core";
import ts from "typescript";
import { beforeEach, describe, expect, it, vi } from "vitest";

// Plano 04-31b (ASST-10, ASST-13; AD-02, AD-07; T-04-89, T-04-90, T-04-131): as duas Server Actions do painel do Admin. O que se prova aqui é
// o que a ação decide ANTES e DEPOIS de chamar o banco: sem Admin com segundo fator o banco nunca é chamado; ligar recalcula as pendências NO
// SERVIDOR (fechado por padrão) e leva o triplete do servidor, nunca do navegador; desligar não lê estado nem configuração e passa só a sessão;
// a recusa do banco nunca vira sucesso; nenhum erro de banco nem valor de configuração chega ao retorno. A trava real é a função do banco
// (04-23a, provada lá); aqui o banco é um dublê que registra a consulta.

const SESSAO_ID = "7d4f2c1e-3a5b-4c8d-9e0f-1a2b3c4d5e6f";
const MOTOR = "cloudflare-workers-ai";
const MODELO = "@cf/zai-org/glm-4.7-flash";
const VERSAO = "ab".repeat(32);
const CANARIO = "CANARIO-DE-ERRO-DO-BANCO";

const exigirAdmin = vi.hoisted(() => vi.fn());
const estadoDoPainel = vi.hoisted(() => vi.fn());
const lerComposicaoDoApp = vi.hoisted(() => vi.fn());
const comAdmin = vi.hoisted(() => vi.fn());
const revalidatePath = vi.hoisted(() => vi.fn());
const saidaDeErro = vi.hoisted(() => vi.fn());
const consultas = vi.hoisted(() => [] as { texto: string; parametros: unknown[] }[]);

vi.mock("@/modules/identidade/sessao", () => ({
  exigirAdmin,
  ROTA_SEGUNDO_FATOR: "/admin/segundo-fator",
}));
vi.mock("@/modules/assistente/admin-estado", () => ({ estadoDoPainel, lerComposicaoDoApp }));
vi.mock("@/db/com-admin", () => ({ comAdmin }));
vi.mock("next/cache", () => ({ revalidatePath }));

const acoes = await import("@/modules/assistente/acoes-admin");
const dialeto = new PgDialect();

const redirecionamento = (destino: string) =>
  Object.assign(new Error("NEXT_REDIRECT"), { digest: `NEXT_REDIRECT;replace;${destino};307;` });
const erroDoBanco = (code: string) =>
  Object.assign(new Error(`falha ${CANARIO}`), { code, detail: CANARIO });

const ESTADO_PRONTO = {
  ligado: false,
  neuronsDoDia: 0,
  neuronsDoMes: 0,
  cotaPorEstudante: 20,
  pendencias: [],
  podeLigar: true,
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, "error").mockImplementation(saidaDeErro);
  consultas.length = 0;
  exigirAdmin.mockResolvedValue({ sessao: { id: SESSAO_ID } });
  estadoDoPainel.mockResolvedValue(ESTADO_PRONTO);
  lerComposicaoDoApp.mockReturnValue({
    motores: [MOTOR],
    motor: MOTOR,
    modelo: MODELO,
    versao: VERSAO,
    variaveis: ["CLOUDFLARE_ACCOUNT_ID"],
  });
  comAdmin.mockImplementation(async (sessao: string, fn: (tx: unknown) => Promise<unknown>) => {
    expect(sessao).toBe(SESSAO_ID);
    return fn({
      execute: async (consulta: Parameters<typeof dialeto.sqlToQuery>[0]) => {
        const { sql, params } = dialeto.sqlToQuery(consulta);
        consultas.push({ texto: sql, parametros: params });
        return { rows: [] };
      },
    });
  });
});

const ligar = (...args: unknown[]) =>
  (acoes.ligarAssistente as (...a: unknown[]) => Promise<Record<string, unknown>>)(...args);
const desligar = (...args: unknown[]) =>
  (acoes.desligarAssistente as (...a: unknown[]) => Promise<Record<string, unknown>>)(...args);

describe("a forma do arquivo de ações", () => {
  const fonte = readFileSync(join(process.cwd(), "src/modules/assistente/acoes-admin.ts"), "utf8");
  const arquivo = ts.createSourceFile("a.ts", fonte, ts.ScriptTarget.Latest, true);
  const exportadas = arquivo.statements.filter(
    (n) =>
      (ts.isFunctionDeclaration(n) || ts.isVariableStatement(n)) &&
      n.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword),
  );

  it("começa com 'use server' e exporta SÓ as duas ações, sem parâmetro algum (nada do navegador entra)", () => {
    expect(fonte.trimStart().startsWith('"use server"')).toBe(true);
    const nomes = exportadas.map((n) => (ts.isFunctionDeclaration(n) ? n.name?.text : "variavel"));
    expect(nomes.sort()).toEqual(["desligarAssistente", "ligarAssistente"]);
    for (const n of exportadas) {
      expect(ts.isFunctionDeclaration(n) && n.parameters.length).toBe(0);
      expect(
        ts.isFunctionDeclaration(n) &&
          n.modifiers?.some((m) => m.kind === ts.SyntaxKind.AsyncKeyword),
      ).toBe(true);
    }
  });
});

describe("ligar", () => {
  it("controle positivo: sem pendência, chama a função do banco UMA vez com a sessão e o triplete do servidor", async () => {
    const r = await ligar();
    expect(r.ok).toBe(true);
    expect(r.ligado).toBe(true);
    expect(consultas).toHaveLength(1);
    expect(consultas[0]?.texto).toContain("assistente_definir_interruptor");
    expect(consultas[0]?.texto).toMatch(/,\s*true\s*,/);
    expect(consultas[0]?.parametros).toEqual([SESSAO_ID, MOTOR, MODELO, VERSAO]);
    expect(revalidatePath).toHaveBeenCalledWith("/admin/assistente");
  });

  it("campos forjados são ignorados: o valor do interruptor e o triplete são os do servidor", async () => {
    await ligar({ ligado: false, motor: "forjado", modelo: "forjado", versao: "forjada" });
    await ligar(new FormData());
    expect(consultas).toHaveLength(2);
    for (const c of consultas) {
      expect(c.parametros).toEqual([SESSAO_ID, MOTOR, MODELO, VERSAO]);
      expect(c.texto).toMatch(/,\s*true\s*,/);
    }
  });

  it("sem segundo fator: devolve o aviso com a rota do desafio e NUNCA lê estado nem chama o banco", async () => {
    exigirAdmin.mockRejectedValue(redirecionamento("/admin/segundo-fator"));
    const r = await ligar();
    expect(r).toMatchObject({
      ok: false,
      motivo: "segundo-fator",
      rotaSegundoFator: "/admin/segundo-fator",
    });
    expect(estadoDoPainel).not.toHaveBeenCalled();
    expect(comAdmin).not.toHaveBeenCalled();
  });

  it.each([
    [
      "Estudante comum (404)",
      Object.assign(new Error("404"), { digest: "NEXT_HTTP_ERROR_FALLBACK;404" }),
    ],
    ["sem sessão (entrada)", redirecionamento("/entrar?motivo=sessao")],
    ["consentimento da plataforma", redirecionamento("/consentimento")],
  ])("%s: o erro da guarda sobe e nada é lido nem chamado", async (_n, erro) => {
    exigirAdmin.mockRejectedValue(erro);
    await expect(ligar()).rejects.toBe(erro);
    expect(estadoDoPainel).not.toHaveBeenCalled();
    expect(comAdmin).not.toHaveBeenCalled();
  });

  it("com pendência (qualquer uma): recusa NO SERVIDOR com os códigos e não chama o banco", async () => {
    estadoDoPainel.mockResolvedValue({
      ...ESTADO_PRONTO,
      pendencias: ["crise-provisoria", "sem-aprovacao"],
      podeLigar: false,
    });
    const r = await ligar();
    expect(r).toMatchObject({
      ok: false,
      motivo: "pendencias",
      pendencias: ["crise-provisoria", "sem-aprovacao"],
    });
    expect(comAdmin).not.toHaveBeenCalled();
  });

  it("`podeLigar` verdadeiro com pendência na lista NÃO liga (as duas têm de concordar)", async () => {
    estadoDoPainel.mockResolvedValue({
      ...ESTADO_PRONTO,
      pendencias: ["sem-token"],
      podeLigar: true,
    });
    const r = await ligar();
    expect(r.ok).toBe(false);
    expect(comAdmin).not.toHaveBeenCalled();
  });

  it("conta ausente no ambiente (token presente): o estado REAL da pendência compartilhada recusa e o banco não é chamado", async () => {
    const real = await vi.importActual<typeof import("@/modules/assistente/admin-estado")>(
      "@/modules/assistente/admin-estado",
    );
    const ambiente: Record<string, string | undefined> = {
      [real.NOME_DA_VARIAVEL_DO_TOKEN]: "valor-opaco",
    };
    estadoDoPainel.mockImplementation(
      real.fabricarEstadoDoPainel({
        lerConfiguracao: async () => ({
          ligado: false,
          cotaDiariaEstudante: 20,
          creditoMensalUnidades: 300_000,
        }),
        lerProvedor: async () => ({
          id: MOTOR,
          ativo: true,
          limiteRpm: 1,
          limiteRpd: 1,
          limiteUnidadesDia: 1,
          limiteConcorrencia: 1,
        }),
        lerUsoDaJanela: async () => 0,
        lerComposicao: () => ({
          motores: [MOTOR],
          motor: MOTOR,
          modelo: MODELO,
          versao: VERSAO,
          variaveis: ["CLOUDFLARE_ACCOUNT_ID"],
        }),
        aprovacaoExiste: async () => true,
        ambiente,
        crise: { confirmadoPeloDono: true },
        consentimento: { confirmadoPeloDono: true },
        registrar: () => {},
      }),
    );
    const r = await ligar();
    expect(r).toMatchObject({ ok: false, motivo: "pendencias", pendencias: ["sem-token"] });
    expect(comAdmin).not.toHaveBeenCalled();
    expect(JSON.stringify(r)).not.toContain("valor-opaco");
  });

  it("estado ilegível (INDETERMINADO) FECHA: nunca liga", async () => {
    estadoDoPainel.mockRejectedValue(new Error(`leitura ${CANARIO}`));
    const r = await ligar();
    expect(r).toMatchObject({ ok: false, motivo: "servidor" });
    expect(comAdmin).not.toHaveBeenCalled();
    expect(JSON.stringify(r)).not.toContain(CANARIO);
  });

  it.each([
    ["composição ausente", () => lerComposicaoDoApp.mockReturnValue(null)],
    [
      "composição que lança",
      () =>
        lerComposicaoDoApp.mockImplementation(() => {
          throw new Error(`composicao ${CANARIO}`);
        }),
    ],
    [
      "versão que não é um hash",
      () =>
        lerComposicaoDoApp.mockReturnValue({
          motores: [MOTOR],
          motor: MOTOR,
          modelo: MODELO,
          versao: "assistente-fechado",
        }),
    ],
  ])("%s: nunca liga", async (_n, preparar) => {
    preparar();
    const r = await ligar();
    expect(r.ok).toBe(false);
    expect(comAdmin).not.toHaveBeenCalled();
    expect(JSON.stringify(r)).not.toContain(CANARIO);
  });

  it("o banco recusa (AP001): é recusa de texto fixo, nunca sucesso, e o erro do banco não chega ao retorno", async () => {
    comAdmin.mockRejectedValue(erroDoBanco("AP001"));
    const r = await ligar();
    expect(r).toMatchObject({ ok: false, motivo: "recusado" });
    expect(JSON.stringify(r)).not.toContain(CANARIO);
    expect(revalidatePath).not.toHaveBeenCalled();
    expect(JSON.stringify(saidaDeErro.mock.calls)).not.toContain(CANARIO);
  });

  it("o erro do banco vem encadeado em `cause` (ErroDeBanco/Drizzle): ainda é lido pelo código", async () => {
    comAdmin.mockRejectedValue(new Error("falha de consulta", { cause: erroDoBanco("AP001") }));
    expect(await ligar()).toMatchObject({ ok: false, motivo: "recusado" });
  });

  it("o banco recusa o segundo fator (42501): vira o aviso do segundo fator", async () => {
    comAdmin.mockRejectedValue(erroDoBanco("42501"));
    expect(await ligar()).toMatchObject({
      ok: false,
      motivo: "segundo-fator",
      rotaSegundoFator: "/admin/segundo-fator",
    });
  });

  it("qualquer outra falha do banco é erro de servidor (sem sucesso, sem texto do banco, sem revalidar)", async () => {
    comAdmin.mockRejectedValue(erroDoBanco("08006"));
    const r = await ligar();
    expect(r).toMatchObject({ ok: false, motivo: "servidor" });
    expect(JSON.stringify(r)).not.toContain(CANARIO);
    expect(revalidatePath).not.toHaveBeenCalled();
    expect(JSON.stringify(saidaDeErro.mock.calls)).not.toContain(CANARIO);
    expect(saidaDeErro).toHaveBeenCalledTimes(1);
    expect(String(saidaDeErro.mock.calls[0]?.[0])).toContain("assistente-admin-interruptor");
  });
});

describe("desligar", () => {
  it("controle positivo: passa SÓ a sessão, com o valor falso fixo no SQL, e revalida o painel", async () => {
    const r = await desligar();
    expect(r).toMatchObject({ ok: true, ligado: false });
    expect(consultas).toHaveLength(1);
    expect(consultas[0]?.texto).toContain("assistente_definir_interruptor");
    expect(consultas[0]?.texto).toMatch(/,\s*false\s*\)/);
    expect(consultas[0]?.parametros).toEqual([SESSAO_ID]);
    expect(revalidatePath).toHaveBeenCalledWith("/admin/assistente");
  });

  it("nunca exige estado, configuração nem pendência: funciona com o estado e a composição quebrados", async () => {
    estadoDoPainel.mockRejectedValue(new Error("quebrado"));
    lerComposicaoDoApp.mockImplementation(() => {
      throw new Error("quebrado");
    });
    const r = await desligar();
    expect(r.ok).toBe(true);
    expect(estadoDoPainel).not.toHaveBeenCalled();
    expect(lerComposicaoDoApp).not.toHaveBeenCalled();
  });

  it("campos forjados são ignorados: não existe como pedir que ligue", async () => {
    await desligar({ ligado: true, motor: "x", modelo: "y", versao: "z" });
    expect(consultas[0]?.parametros).toEqual([SESSAO_ID]);
    expect(consultas[0]?.texto).toMatch(/,\s*false\s*\)/);
  });

  it("sem segundo fator: o aviso, sem chamar o banco", async () => {
    exigirAdmin.mockRejectedValue(redirecionamento("/admin/segundo-fator"));
    expect(await desligar()).toMatchObject({ ok: false, motivo: "segundo-fator" });
    expect(comAdmin).not.toHaveBeenCalled();
  });

  it("falha do banco: erro de servidor que NÃO afirma que o desligamento ocorreu nem que nada mudou", async () => {
    comAdmin.mockRejectedValue(erroDoBanco("08006"));
    const r = await desligar();
    expect(r).toMatchObject({ ok: false, motivo: "servidor" });
    expect(JSON.stringify(r)).not.toContain(CANARIO);
    expect(String(r.mensagem)).not.toMatch(/nada foi alterado/i);
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it("o banco recusa o segundo fator (42501): vira o aviso do segundo fator", async () => {
    comAdmin.mockRejectedValue(erroDoBanco("42501"));
    expect(await desligar()).toMatchObject({ ok: false, motivo: "segundo-fator" });
  });
});
