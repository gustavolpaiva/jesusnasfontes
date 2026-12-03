import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { lerMotores } from "@/modules/assistente/motores";
import { montarPortasDoApp } from "@/modules/assistente/motores-do-app";
import { TABELA_DE_NEURONS } from "@/modules/assistente/neurons";
import {
  ambienteDoAssistenteParaE2E,
  CHAVE_DE_TESTE_DO_E2E,
  ID_DO_PROVEDOR_DE_TESTE,
  MODELO_DE_TESTE,
} from "../../support/assistente-ligado";
import {
  type CloudflareFicticia,
  iniciarCloudflareFicticia,
  roteiroEco,
} from "../../support/cloudflare-ficticia";

// Fiação do e2e do Assistente (plano 04-13a, ASST-01, G10, AD-08; T-04-127). Prova, sem provedor real e só em loopback, que o ambiente
// que o executor de e2e entrega ao processo do Next (a) compõe motores válidos, (b) chega ao servidor fictício com `Authorization: Bearer`
// da chave de teste, (c) fica fechado com `VERCEL_ENV`, e que o `scripts/dev/e2e.ts` o monta de forma ADITIVA: só no ambiente do filho, a
// chave nunca em saída, o fictício parado também em falha. Dado sintético: a chave de teste é uma constante fictícia e fixa.

const E2E_TS = readFileSync(join(__dirname, "..", "..", "..", "scripts", "dev", "e2e.ts"), "utf8");

const pedido = () => ({
  mensagens: [{ papel: "user" as const, conteudo: "olá" }],
  maxTokens: 16,
  temperatura: 0,
  sinal: new AbortController().signal,
});

describe("ambienteDoAssistenteParaE2E", () => {
  let ficticia: CloudflareFicticia;
  beforeEach(async () => {
    ficticia = await iniciarCloudflareFicticia({ roteiro: roteiroEco });
  });
  afterEach(async () => {
    await ficticia.parar();
  });

  it("devolve só as quatro variáveis do e2e e a conta é a que o baseUrl do fictício anuncia", () => {
    const env = ambienteDoAssistenteParaE2E(ficticia.baseUrl);
    expect(Object.keys(env).sort()).toEqual([
      "ASSISTENTE_MOTORES",
      "CLOUDFLARE_ACCOUNT_ID",
      "CLOUDFLARE_API_TOKEN",
      "JNF_E2E",
    ]);
    expect(env.JNF_E2E).toBe("1");
    expect(env.CLOUDFLARE_API_TOKEN).toBe(CHAVE_DE_TESTE_DO_E2E);
    const conta = /\/accounts\/([^/]+)\//.exec(ficticia.baseUrl)?.[1];
    expect(conta).toBeTruthy();
    expect(env.CLOUDFLARE_ACCOUNT_ID).toBe(conta);
  });

  it("o motor tem o id do provedor do banco, o modelo com preço na tabela, o marcador no caminho e prazo de 10 s", () => {
    const env = ambienteDoAssistenteParaE2E(ficticia.baseUrl);
    const [motor, ...resto] = lerMotores(env, { aceitarLoopbackHttp: true });
    expect(resto).toEqual([]);
    expect(motor?.id).toBe("cloudflare-workers-ai");
    expect(motor?.id).toBe(ID_DO_PROVEDOR_DE_TESTE);
    expect(motor?.modelo).toBe("@cf/zai-org/glm-4.7-flash");
    expect(motor?.modelo).toBe(MODELO_DE_TESTE);
    expect(Object.keys(TABELA_DE_NEURONS)).toContain(MODELO_DE_TESTE);
    expect(motor?.nomeDaVariavelDaChave).toBe("CLOUDFLARE_API_TOKEN");
    expect(motor?.timeoutMs).toBe(10_000);
    expect(motor?.baseUrl).toContain("/accounts/{CLOUDFLARE_ACCOUNT_ID}/");
    expect(motor?.baseUrl.startsWith("http://127.0.0.1:")).toBe(true);
  });

  it("compõe pela regra real e a porta fala com o fictício com Bearer (zero pedidos sem chave)", async () => {
    const env = ambienteDoAssistenteParaE2E(ficticia.baseUrl);
    const { motores, portas, modelos } = montarPortasDoApp(env);
    expect(motores).toEqual(["cloudflare-workers-ai"]);
    expect(modelos["cloudflare-workers-ai"]).toBe(MODELO_DE_TESTE);
    const r = await portas["cloudflare-workers-ai"]?.gerar(pedido());
    expect(r?.ok).toBe(true);
    expect(ficticia.pedidos()).toBe(1);
    expect(ficticia.pedidosSemChave()).toBe(0);
    expect(JSON.stringify(r)).not.toContain(CHAVE_DE_TESTE_DO_E2E);
  });

  it("controle negativo: com `VERCEL_ENV` definida o loopback é recusado mesmo com o ambiente do e2e", () => {
    const env = { ...ambienteDoAssistenteParaE2E(ficticia.baseUrl), VERCEL_ENV: "production" };
    expect(() => montarPortasDoApp(env)).toThrow("ASSISTENTE_MOTORES inválida");
  });

  it("controle negativo: sem `JNF_E2E=1` o loopback é recusado", () => {
    const { JNF_E2E: _fora, ...env } = ambienteDoAssistenteParaE2E(ficticia.baseUrl);
    expect(() => montarPortasDoApp(env)).toThrow("ASSISTENTE_MOTORES inválida");
  });

  it("a chave de teste é fictícia e fixa: não tem a forma de uma chave da Cloudflare nem de outro segredo", () => {
    expect(CHAVE_DE_TESTE_DO_E2E).toMatch(/^[a-z0-9-]{20,60}$/);
    expect(CHAVE_DE_TESTE_DO_E2E).toContain("teste");
    // fixa: o mesmo valor em toda chamada
    expect(ambienteDoAssistenteParaE2E(ficticia.baseUrl).CLOUDFLARE_API_TOKEN).toBe(
      ambienteDoAssistenteParaE2E(ficticia.baseUrl).CLOUDFLARE_API_TOKEN,
    );
  });

  it("recusa um baseUrl que não seja o loopback do fictício", () => {
    expect(() =>
      ambienteDoAssistenteParaE2E("https://api.cloudflare.com/client/v4/accounts/abc/ai/v1"),
    ).toThrow();
    expect(() => ambienteDoAssistenteParaE2E("http://127.0.0.1:1234/sem-conta")).toThrow();
    expect(() => ambienteDoAssistenteParaE2E("lixo")).toThrow();
  });
});

describe("scripts/dev/e2e.ts: fiação aditiva", () => {
  it("inicia o fictício ANTES de montar o ambiente do filho e o para em `finally`", () => {
    const inicio = E2E_TS.indexOf("iniciarCloudflareFicticia(");
    const spawnDoFilho = E2E_TS.indexOf('spawn("pnpm"');
    expect(inicio).toBeGreaterThan(-1);
    expect(spawnDoFilho).toBeGreaterThan(inicio);
    const bloco = E2E_TS.slice(E2E_TS.indexOf("} finally {"));
    expect(bloco).toMatch(/cloudflareFicticia\??\.parar\(\)/);
  });

  it("o ambiente do Assistente entra SÓ no `env` do filho: nenhum `process.env.X =` e nenhum `Object.assign(process.env`", () => {
    expect(E2E_TS).toMatch(/\.\.\.ambienteDoAssistenteParaE2E\(/);
    expect(E2E_TS).not.toMatch(/process\.env\.[A-Z0-9_]+\s*=[^=]/);
    expect(E2E_TS).not.toMatch(/Object\.assign\(\s*process\.env/);
  });

  it("nunca imprime a chave de teste nem o ambiente do Assistente", () => {
    expect(E2E_TS).not.toContain(CHAVE_DE_TESTE_DO_E2E);
    for (const linha of E2E_TS.split("\n").filter((l) => /console\.|stdout|stderr/.test(l))) {
      expect(linha).not.toMatch(
        /CLOUDFLARE_API_TOKEN|ASSISTENTE_MOTORES|ambienteDoAssistente|CHAVE_DE_TESTE/,
      );
    }
  });

  it("o banco da execução já entrega a senha do papel do Assistente ao filho", () => {
    // `criarBancoPreparado` devolve `env` com `JNF_ASSISTENTE_PASSWORD` e o executor o espalha no filho.
    const preparar = readFileSync(
      join(__dirname, "..", "..", "support", "preparar-banco.ts"),
      "utf8",
    );
    expect(preparar).toContain("JNF_ASSISTENTE_PASSWORD: senha()");
    expect(E2E_TS).toMatch(/\.\.\.envBanco/);
  });
});

describe("next.config.ts: o glossário do Assistente entra no rastreamento do build", () => {
  it("a rota `/assistente` leva o YAML do glossário, e é o MESMO arquivo que `glossario-do-app.ts` lê do disco", async () => {
    const { default: config } = await import("../../../next.config");
    const inclusoes = config.outputFileTracingIncludes ?? {};
    expect(inclusoes["/assistente"]).toEqual(["./data/mapa-ia/glossario-pt-en.yaml"]);
    const raiz = join(__dirname, "..", "..", "..");
    expect(existsSync(join(raiz, "data", "mapa-ia", "glossario-pt-en.yaml"))).toBe(true);
    const leitor = readFileSync(
      join(raiz, "src", "modules", "assistente", "glossario-do-app.ts"),
      "utf8",
    );
    expect(leitor).toMatch(/join\(process\.cwd\(\), "data", "mapa-ia", "glossario-pt-en\.yaml"\)/);
  });

  it("as entradas que já existiam seguem intactas (mudança aditiva)", async () => {
    const { default: config } = await import("../../../next.config");
    const inclusoes = config.outputFileTracingIncludes ?? {};
    expect(inclusoes["/admin/mapa/revisao"]).toEqual([
      "./data/mapa-ia/temas-vocabulario.yaml",
      "./data/mapa-ia/precisao-temas.json",
    ]);
    expect(inclusoes["/acervo"]).toEqual(["./content/acervo/carta-de-neutralidade.md"]);
  });
});
