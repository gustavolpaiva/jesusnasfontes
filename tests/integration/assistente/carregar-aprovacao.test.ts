import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  inject,
  it,
  vi,
} from "vitest";
import {
  CAMINHO_PADRAO,
  carregarAprovacoes,
  executar,
  MAXIMO_DE_BYTES_DO_ARQUIVO,
  MSG_ARQUIVO_GRANDE,
  MSG_ARQUIVO_ILEGIVEL,
  MSG_NENHUMA,
  MSG_USO,
} from "../../../scripts/assistente/carregar-aprovacao";
import { urlDoPapel } from "../../../src/db/url";
import type { EntradaDeAprovacao } from "../../../src/modules/assistente/aprovacao";
import {
  type BancoDeExecucao,
  criarBancoPreparado,
  removerBancoDeExecucao,
} from "../../support/banco-local";

// Passo de carga do atestado público (plano 04-25, ASST-13, T-04-71): lê `data/assistente-aprovacao.json`, valida com o esquema estrito
// do plano 04-23b ANTES de abrir conexão e registra cada entrada pela função do banco (0050), como `jnf_carga`, numa transação só.
// Banco descartável local (porta 54331), nunca o Neon; nenhum arquivo versionado é lido nem escrito (os atestados vivem numa pasta
// temporária). Nenhum teste aqui mexe em papel ou em pertencimento a papel (os papéis vêm prontos do preparo do banco).

const emNeon = () => inject("alvoBanco") === "neon";
const RAIZ = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const CANARIO = "CANARIO-p0425-texto-de-pergunta-nao-sair";
const H = (c: string, n = 64) => c.repeat(n);

const VALIDA: EntradaDeAprovacao = {
  motor: "cloudflare-workers-ai",
  modelo: "@cf/zai-org/glm-4.7-flash",
  versao_instrucoes: H("a"),
  execucao_sha256: H("b"),
  criterios_commit: H("c", 40),
  criterios_sha256: H("d"),
  acervo_identidade: H("e"),
  aprovado: true,
  metricas: { itens: 120, corretas: 108, recusas: 4 },
};
const OUTRA: EntradaDeAprovacao = {
  ...VALIDA,
  modelo: "@cf/meta/outro-modelo-de-teste",
  versao_instrucoes: H("1"),
  execucao_sha256: H("2"),
};

let banco: BancoDeExecucao | undefined;
let admin: pg.Client;
let pasta: string;
let saidas: string[];
const abertos: pg.Client[] = [];

const aprovacoes = async () =>
  (
    await admin.query(
      "select id, motor, modelo, versao_instrucoes, execucao_sha256, criterios_commit, criterios_sha256, acervo_identidade, metricas, aprovada_em, xmin::text as xmin from acervo.assistente_aprovacao order by motor, modelo, versao_instrucoes",
    )
  ).rows;

function escrever(conteudo: unknown, nome = "assistente-aprovacao.json"): string {
  const caminho = path.join(pasta, nome);
  writeFileSync(
    caminho,
    typeof conteudo === "string" ? conteudo : JSON.stringify(conteudo),
    "utf8",
  );
  return caminho;
}

/** `abrirBanco` que conta as aberturas (quem valida antes de conectar tem de ficar em zero). */
function contador(): { abrir: () => Promise<pg.Client>; aberturas: () => number } {
  let n = 0;
  return {
    abrir: async () => {
      n += 1;
      const c = new pg.Client({ connectionString: urlDoPapel("carga", { agrupada: false }) });
      await c.connect();
      abertos.push(c);
      return c;
    },
    aberturas: () => n,
  };
}

/** Cliente que falha (sem executar) na `n`-ésima chamada cujo texto contém `trecho`; o resto passa. */
function comFalha(trecho: string, n: number): () => Promise<pg.Client> {
  return async () => {
    const c = new pg.Client({ connectionString: urlDoPapel("carga", { agrupada: false }) });
    await c.connect();
    abertos.push(c);
    let vistas = 0;
    const original = c.query.bind(c) as (...a: unknown[]) => Promise<unknown>;
    (c as unknown as { query: unknown }).query = (...args: unknown[]) => {
      const texto = typeof args[0] === "string" ? args[0] : "";
      if (texto.includes(trecho)) {
        vistas += 1;
        if (vistas === n) return Promise.reject(new Error(`falha simulada ${CANARIO}`));
      }
      return original(...args);
    };
    return c;
  };
}

const saidaInteira = (r: { stdout?: string; stderr?: string }) =>
  [r.stdout ?? "", r.stderr ?? "", ...saidas].join("\n");

beforeAll(async () => {
  if (emNeon()) return;
  const preparado = await criarBancoPreparado();
  banco = preparado.banco;
  Object.assign(process.env, preparado.env);
  admin = new pg.Client({ connectionString: banco.url });
  await admin.connect();
  abertos.push(admin);
}, 180_000);

afterAll(async () => {
  if (emNeon()) return;
  for (const c of abertos) await c.end().catch(() => {});
  if (banco) await removerBancoDeExecucao(banco.nome);
});

beforeEach(async () => {
  if (emNeon()) return;
  pasta = mkdtempSync(path.join(tmpdir(), `aprovacao-${CANARIO}-`));
  saidas = [];
  for (const metodo of ["log", "info", "warn", "error", "debug"] as const) {
    vi.spyOn(console, metodo).mockImplementation((...args: unknown[]) => {
      saidas.push(args.map(String).join(" "));
    });
  }
  await admin.query("delete from acervo.assistente_aprovacao");
});

afterEach(() => {
  vi.restoreAllMocks();
  if (pasta) rmSync(pasta, { recursive: true, force: true });
});

describe.skipIf(emNeon())("carregar-aprovacao: arquivo ausente e uso", () => {
  it("arquivo ausente é normal: saída 0, 'nenhuma aprovação a carregar' e nenhuma conexão", async () => {
    const c = contador();
    const r = await executar([path.join(pasta, "nao-existe.json")], { abrirBanco: c.abrir });
    expect(r.codigo).toBe(0);
    expect(r.stdout).toBe(MSG_NENHUMA);
    expect(MSG_NENHUMA).toBe("nenhuma aprovação a carregar");
    expect(c.aberturas()).toBe(0);
    expect(await aprovacoes()).toHaveLength(0);
  });

  it("lista vazia também não conecta nem escreve (nada a carregar)", async () => {
    const c = contador();
    const r = await executar([escrever([])], { abrirBanco: c.abrir });
    expect(r.codigo).toBe(0);
    expect(r.stdout).toBe(MSG_NENHUMA);
    expect(c.aberturas()).toBe(0);
  });

  it("o caminho padrão é data/assistente-aprovacao.json na raiz do produto", () => {
    expect(CAMINHO_PADRAO).toBe(path.join(RAIZ, "data", "assistente-aprovacao.json"));
  });

  it.each([[["a.json", "b.json"]], [["--forcar"]], [["-x"]], [[""]]])(
    "uso errado %j: saída 2, sem conexão",
    async (argv) => {
      const c = contador();
      const r = await executar(argv, { abrirBanco: c.abrir });
      expect(r.codigo).toBe(2);
      expect(r.stderr).toBe(MSG_USO);
      expect(c.aberturas()).toBe(0);
    },
  );
});

describe.skipIf(emNeon())("carregar-aprovacao: carga e idempotência", () => {
  it("uma aprovação válida grava uma linha com cada campo; a segunda execução não escreve nada", async () => {
    const arquivo = escrever([VALIDA]);
    const primeira = await executar([arquivo]);
    expect(primeira.codigo).toBe(0);
    expect(primeira.stdout).toBe("aprovações: carregadas=1 ja_carregadas=0");
    const antes = await aprovacoes();
    expect(antes).toHaveLength(1);
    expect(antes[0]).toMatchObject({
      motor: VALIDA.motor,
      modelo: VALIDA.modelo,
      versao_instrucoes: VALIDA.versao_instrucoes,
      execucao_sha256: VALIDA.execucao_sha256,
      criterios_commit: VALIDA.criterios_commit,
      criterios_sha256: VALIDA.criterios_sha256,
      acervo_identidade: VALIDA.acervo_identidade,
      metricas: VALIDA.metricas,
    });

    const segunda = await executar([arquivo]);
    expect(segunda.codigo).toBe(0);
    expect(segunda.stdout).toBe("aprovações: carregadas=0 ja_carregadas=1");
    const depois = await aprovacoes();
    // Zero escritas: a mesma linha, a mesma versão física (xmin) e a mesma hora.
    expect(depois).toEqual(antes);
  });

  it("duas aprovações para modelos diferentes carregam as duas", async () => {
    const r = await executar([escrever([VALIDA, OUTRA])]);
    expect(r.codigo).toBe(0);
    expect(r.stdout).toBe("aprovações: carregadas=2 ja_carregadas=0");
    expect((await aprovacoes()).map((l) => l.modelo).sort()).toEqual(
      [VALIDA.modelo, OUTRA.modelo].sort(),
    );
  });

  it("arquivo com uma já carregada e uma nova: carrega só a nova e conta as duas coisas", async () => {
    await executar([escrever([VALIDA], "um.json")]);
    const antes = await aprovacoes();
    const r = await executar([escrever([VALIDA, OUTRA], "dois.json")]);
    expect(r.codigo).toBe(0);
    expect(r.stdout).toBe("aprovações: carregadas=1 ja_carregadas=1");
    const depois = await aprovacoes();
    expect(depois).toHaveLength(2);
    const primeira = depois.find((l) => l.modelo === VALIDA.modelo);
    expect(primeira).toEqual(antes[0]);
  });

  it("o mesmo triplete com outra execução NÃO altera a primeira (o banco guarda a primeira)", async () => {
    await executar([escrever([VALIDA], "um.json")]);
    const r = await executar([escrever([{ ...VALIDA, execucao_sha256: H("9") }], "dois.json")]);
    expect(r.codigo).toBe(0);
    expect(r.stdout).toBe("aprovações: carregadas=0 ja_carregadas=1");
    const linhas = await aprovacoes();
    expect(linhas).toHaveLength(1);
    expect(linhas[0]?.execucao_sha256).toBe(VALIDA.execucao_sha256);
  });

  it("métricas vazias ({}) são aceitas, e o banco recebe o objeto", async () => {
    const r = await executar([escrever([{ ...VALIDA, metricas: {} }])]);
    expect(r.codigo).toBe(0);
    expect((await aprovacoes())[0]?.metricas).toEqual({});
  });

  it("a gravação é de verdade pela função: a tabela não aceita escrita direta da carga (controle do desenho)", async () => {
    const c = new pg.Client({ connectionString: urlDoPapel("carga", { agrupada: false }) });
    await c.connect();
    abertos.push(c);
    await expect(c.query("select 1 from acervo.assistente_aprovacao")).rejects.toMatchObject({
      code: "42501",
    });
  });
});

describe.skipIf(emNeon())(
  "carregar-aprovacao: arquivo inválido sai 1, sem conectar nem escrever",
  () => {
    const invalidos: [string, unknown][] = [
      ["campo extra", [{ ...VALIDA, [`extra_${CANARIO}`]: 1 }]],
      ["hash fora do formato (maiúsculas)", [{ ...VALIDA, versao_instrucoes: H("A") }]],
      ["hash curto", [{ ...VALIDA, execucao_sha256: H("b", 63) }]],
      ["commit abreviado", [{ ...VALIDA, criterios_commit: H("c", 7) }]],
      ["aprovado false", [{ ...VALIDA, aprovado: false }]],
      ["aprovado ausente", [{ ...VALIDA, aprovado: undefined }]],
      ["aprovado como texto", [{ ...VALIDA, aprovado: "true" }]],
      ["métrica com texto longo", [{ ...VALIDA, metricas: { itens: CANARIO.repeat(50) } }]],
      ["métrica com chave de pergunta", [{ ...VALIDA, metricas: { [`${CANARIO} ?`]: 1 } }]],
      ["métrica negativa", [{ ...VALIDA, metricas: { itens: -1 } }]],
      ["motor com maiúscula", [{ ...VALIDA, motor: "Cloudflare" }]],
      ["modelo com espaço", [{ ...VALIDA, modelo: `um modelo ${CANARIO}` }]],
      ["raiz que não é lista", { ...VALIDA }],
      ["raiz nula", null],
      [
        "lista com 65 entradas",
        Array.from({ length: 65 }, (_, i) => ({ ...VALIDA, motor: `m-${i}` })),
      ],
      ["uma válida e uma inválida", [VALIDA, { ...OUTRA, aprovado: false }]],
    ];

    it.each(invalidos)("%s", async (_nome, conteudo) => {
      const c = contador();
      const r = await executar([escrever(conteudo)], { abrirBanco: c.abrir });
      expect(r.codigo).toBe(1);
      expect(c.aberturas()).toBe(0);
      expect(await aprovacoes()).toHaveLength(0);
      const tudo = saidaInteira(r);
      expect(tudo).not.toContain(CANARIO);
      expect(tudo).not.toContain(H("a"));
      expect(tudo).not.toContain(pasta);
      expect(r.stderr ?? "").not.toBe("");
    });

    it("JSON ilegível: saída 1 sem imprimir o conteúdo nem a mensagem do analisador", async () => {
      const c = contador();
      const r = await executar([escrever(`[{"motor": "${CANARIO}", ]`)], { abrirBanco: c.abrir });
      expect(r.codigo).toBe(1);
      expect(c.aberturas()).toBe(0);
      expect(saidaInteira(r)).not.toContain(CANARIO);
      expect(saidaInteira(r)).not.toMatch(/position|unexpected|token/i);
    });

    it("arquivo vazio e arquivo só com texto: saída 1", async () => {
      for (const texto of ["", CANARIO]) {
        const c = contador();
        const r = await executar([escrever(texto)], { abrirBanco: c.abrir });
        expect(r.codigo).toBe(1);
        expect(c.aberturas()).toBe(0);
        expect(saidaInteira(r)).not.toContain(CANARIO);
      }
    });

    it("o mesmo triplete duas vezes no arquivo é erro do arquivo: saída 1 e NADA é escrito, nem a primeira", async () => {
      const c = contador();
      const r = await executar(
        [escrever([VALIDA, OUTRA, { ...VALIDA, execucao_sha256: H("9") }])],
        {
          abrirBanco: c.abrir,
        },
      );
      expect(r.codigo).toBe(1);
      expect(c.aberturas()).toBe(0);
      expect(await aprovacoes()).toHaveLength(0);
      expect(r.stderr).toContain("[2]: custom");
    });

    it("o motivo impresso é só caminho e código, e nunca o nome do campo recebido", async () => {
      const r = await executar([escrever([{ ...VALIDA, [`extra_${CANARIO}`]: 1 }])]);
      expect(r.codigo).toBe(1);
      expect(r.stderr).toContain("campo desconhecido");
      expect(saidaInteira(r)).not.toContain(CANARIO);
    });

    it("caminho que é uma pasta: saída 1 sem conectar", async () => {
      const c = contador();
      const r = await executar([pasta], { abrirBanco: c.abrir });
      expect(r.codigo).toBe(1);
      expect(c.aberturas()).toBe(0);
      expect(saidaInteira(r)).not.toContain(CANARIO);
    });

    it("arquivo acima do limite de tamanho: saída 1 sem conectar, mesmo sendo um JSON válido", async () => {
      const c = contador();
      const base = JSON.stringify([VALIDA]);
      // JSON válido e com uma aprovação boa, engordado só com espaço em branco: sem o teto, carregaria.
      const acima = escrever(base + " ".repeat(MAXIMO_DE_BYTES_DO_ARQUIVO + 1 - base.length));
      const r = await executar([acima], { abrirBanco: c.abrir });
      expect(r.codigo).toBe(1);
      expect(r.stderr).toBe(MSG_ARQUIVO_GRANDE);
      expect(c.aberturas()).toBe(0);
      expect(await aprovacoes()).toHaveLength(0);
      // Controle positivo: no limite exato o mesmo conteúdo passa e carrega.
      const noLimite = escrever(
        base + " ".repeat(MAXIMO_DE_BYTES_DO_ARQUIVO - base.length),
        "limite.json",
      );
      const r2 = await executar([noLimite]);
      expect(r2.codigo).toBe(0);
      expect(r2.stdout).toBe("aprovações: carregadas=1 ja_carregadas=0");
    });

    it("caminho que atravessa um arquivo comum (ENOTDIR) é erro de leitura, não ausência", async () => {
      const c = contador();
      const arquivo = escrever("[]", "comum.json");
      const r = await executar([path.join(arquivo, "dentro.json")], { abrirBanco: c.abrir });
      expect(r.codigo).toBe(1);
      expect(r.stderr).toBe(MSG_ARQUIVO_ILEGIVEL);
      expect(saidaInteira(r)).not.toContain(pasta);
      expect(c.aberturas()).toBe(0);
    });

    it("arquivo sem permissão de leitura: saída 1 (não é 'ausente')", async () => {
      if (process.getuid?.() === 0) return;
      const c = contador();
      const caminho = escrever([VALIDA]);
      chmodSync(caminho, 0o000);
      try {
        const r = await executar([caminho], { abrirBanco: c.abrir });
        expect(r.codigo).toBe(1);
        expect(r.stdout).not.toBe(MSG_NENHUMA);
        expect(r.stderr).toBe(MSG_ARQUIVO_ILEGIVEL);
        expect(saidaInteira(r)).not.toContain(pasta);
        expect(c.aberturas()).toBe(0);
      } finally {
        chmodSync(caminho, 0o600);
      }
    });

    it("elo simbólico para um alvo inexistente é ausência do alvo: saída 0, sem conectar", async () => {
      const c = contador();
      const elo = path.join(pasta, "elo.json");
      symlinkSync(path.join(pasta, "alvo-que-nao-existe.json"), elo);
      const r = await executar([elo], { abrirBanco: c.abrir });
      expect(r.codigo).toBe(0);
      expect(r.stdout).toBe(MSG_NENHUMA);
      expect(c.aberturas()).toBe(0);
    });
  },
);

describe.skipIf(emNeon())("carregar-aprovacao: todo ou nada e ambiente", () => {
  it("falha na segunda chamada da função: nada fica gravado (a primeira é desfeita)", async () => {
    const r = await executar([escrever([VALIDA, OUTRA])], {
      abrirBanco: comFalha("assistente_registrar_aprovacao", 2),
    });
    expect(r.codigo).toBe(1);
    expect(await aprovacoes()).toHaveLength(0);
    expect(saidaInteira(r)).not.toContain(CANARIO);
  });

  it("falha no commit: nada fica gravado", async () => {
    const r = await executar([escrever([VALIDA, OUTRA])], {
      abrirBanco: comFalha("commit", 1),
    });
    expect(r.codigo).toBe(1);
    expect(await aprovacoes()).toHaveLength(0);
    expect(saidaInteira(r)).not.toContain(CANARIO);
  });

  it("controle positivo das duas falhas simuladas: sem falha, as mesmas entradas gravam", async () => {
    const r = await executar([escrever([VALIDA, OUTRA])], {
      abrirBanco: comFalha("assistente_registrar_aprovacao", 99),
    });
    expect(r.codigo).toBe(0);
    expect(await aprovacoes()).toHaveLength(2);
  });

  it("ambiente de produção contra o banco marcado dev: recusa antes de escrever, saída 1", async () => {
    const r = await executar([escrever([VALIDA])], { vercelEnv: "production" });
    expect(r.codigo).toBe(1);
    expect(r.stderr).toMatch(/Ambiente recusado/);
    expect(await aprovacoes()).toHaveLength(0);
    // Controle positivo: em Preview contra o banco dev a mesma carga passa.
    const ok = await executar([escrever([VALIDA])], { vercelEnv: "preview" });
    expect(ok.codigo).toBe(0);
    expect(await aprovacoes()).toHaveLength(1);
  });

  it("banco que não abre: saída 1 com texto fixo, sem URL nem credencial", async () => {
    const r = await executar([escrever([VALIDA])], {
      abrirBanco: async () => {
        throw new Error(`postgres://usuario:${CANARIO}@127.0.0.1:1/x`);
      },
    });
    expect(r.codigo).toBe(1);
    expect(saidaInteira(r)).not.toContain(CANARIO);
    expect(saidaInteira(r)).not.toContain("postgres://");
  });

  it("sem marcador de ambiente no banco: saída 1 e nada escrito", async () => {
    // Banco que responde vazio à consulta do marcador: simulado por um cliente que devolve zero linhas.
    const r = await executar([escrever([VALIDA])], {
      abrirBanco: async () => {
        const c = new pg.Client({ connectionString: urlDoPapel("carga", { agrupada: false }) });
        await c.connect();
        abertos.push(c);
        const original = c.query.bind(c) as (...a: unknown[]) => Promise<unknown>;
        (c as unknown as { query: unknown }).query = (...args: unknown[]) =>
          typeof args[0] === "string" && args[0].includes("acervo.ambiente")
            ? Promise.resolve({ rows: [] })
            : original(...args);
        return c;
      },
    });
    expect(r.codigo).toBe(1);
    expect(await aprovacoes()).toHaveLength(0);
  });

  it("carregarAprovacoes entrega as entradas à função na ordem do arquivo, com métricas como texto ::jsonb", async () => {
    const consultas: { texto: string; valores: unknown[] }[] = [];
    const c = new pg.Client({ connectionString: urlDoPapel("carga", { agrupada: false }) });
    await c.connect();
    abertos.push(c);
    const original = c.query.bind(c) as (...a: unknown[]) => Promise<unknown>;
    (c as unknown as { query: unknown }).query = (...args: unknown[]) => {
      if (typeof args[0] === "string" && args[0].includes("assistente_registrar_aprovacao")) {
        consultas.push({ texto: args[0], valores: (args[1] as unknown[]) ?? [] });
      }
      return original(...args);
    };
    await c.query("begin");
    const r = await carregarAprovacoes(c, [VALIDA, OUTRA]);
    await c.query("commit");
    expect(r).toEqual({ carregadas: 2, jaCarregadas: 0 });
    expect(consultas).toHaveLength(2);
    expect(consultas[0]?.texto).toContain("$8::jsonb");
    expect(consultas[0]?.valores).toEqual([
      VALIDA.motor,
      VALIDA.modelo,
      VALIDA.versao_instrucoes,
      VALIDA.execucao_sha256,
      VALIDA.criterios_commit,
      VALIDA.criterios_sha256,
      VALIDA.acervo_identidade,
      JSON.stringify(VALIDA.metricas),
    ]);
    expect(consultas[1]?.valores[1]).toBe(OUTRA.modelo);
  });
});

describe.skipIf(emNeon())("carregar-aprovacao: higiene da saída e do código", () => {
  it("a saída de uma carga boa traz só rótulos e contagens (nenhum hash, caminho, modelo nem métrica)", async () => {
    const arquivo = escrever([VALIDA, OUTRA]);
    const r = await executar([arquivo]);
    const tudo = saidaInteira(r);
    expect(r.codigo).toBe(0);
    for (const proibido of [
      arquivo,
      pasta,
      H("a"),
      H("b"),
      H("d"),
      H("e"),
      VALIDA.modelo,
      VALIDA.motor,
      "corretas",
    ]) {
      expect(tudo, proibido).not.toContain(proibido);
    }
  });

  it("o script abre o banco como `carga`, não importa nada de src/app e usa descreverRecusa (nunca error.issues cru)", () => {
    const fonte = readFileSync(
      path.join(RAIZ, "scripts", "assistente", "carregar-aprovacao.ts"),
      "utf8",
    );
    expect(fonte).toMatch(/urlDoPapel\("carga"/);
    expect(fonte).not.toMatch(/from\s+["'][^"']*src\/app/);
    expect(fonte).not.toMatch(/["']\.\.\/\.\.\/src\/app/);
    expect(fonte).toContain("descreverRecusa");
    expect(fonte).not.toMatch(/\.issues\b/);
    expect(fonte).not.toMatch(/\bconsole\.(log|error)\([^)]*(error|erro)\b/);
  });

  it("processo novo: arquivo ausente sai 0 SEM nenhuma variável de banco no ambiente (não conecta)", () => {
    const filho: Record<string, string> = {};
    for (const nome of ["PATH", "HOME", "TMPDIR", "LANG"]) {
      const v = process.env[nome];
      if (v !== undefined) filho[nome] = v;
    }
    const r = spawnSync(
      process.execPath,
      [
        "--import",
        "tsx",
        "scripts/assistente/carregar-aprovacao.ts",
        path.join(pasta, "nada.json"),
      ],
      { cwd: RAIZ, encoding: "utf8", env: filho as NodeJS.ProcessEnv, timeout: 120_000 },
    );
    expect(r.status).toBe(0);
    expect(r.stdout.trim()).toBe(MSG_NENHUMA);
  });

  it("processo novo: arquivo inválido sai 1 e o motivo não traz o conteúdo", () => {
    const filho: Record<string, string> = {};
    for (const nome of ["PATH", "HOME", "TMPDIR", "LANG"]) {
      const v = process.env[nome];
      if (v !== undefined) filho[nome] = v;
    }
    const arquivo = escrever([{ ...VALIDA, [`extra_${CANARIO}`]: 1 }]);
    const r = spawnSync(
      process.execPath,
      ["--import", "tsx", "scripts/assistente/carregar-aprovacao.ts", arquivo],
      { cwd: RAIZ, encoding: "utf8", env: filho as NodeJS.ProcessEnv, timeout: 120_000 },
    );
    expect(r.status).toBe(1);
    expect(r.stdout + r.stderr).not.toContain(CANARIO);
  });
});
