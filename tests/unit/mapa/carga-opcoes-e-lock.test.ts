import {
  appendFileSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type pg from "pg";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  CODIGO_DE_CONFLITO_COM_O_PAINEL,
  decidirSobreOCodigo,
  linhasDeConflito,
  PASSO_DO_MAPA,
  PASSOS,
} from "../../../scripts/db/build-producao";
import {
  CODIGO_DE_CONFLITO,
  codigoDeSaida,
  decidirAcao,
  executarCargaMapa,
  lerOpcoes,
} from "../../../scripts/mapa/carregar";
import { PASSOS_DE_CARGA } from "../../../scripts/mapa/passos";
import {
  conferirCreditos,
  ErroCredito,
  entradaDoConjunto,
  lerRegistroDeConjuntos,
  seloDoCredito,
} from "../../../scripts/mapa/registro-de-conjuntos";
import { type CargaDeFixture, gravarRegistro, montarCarga } from "../../support/mapa-carga";

// O esqueleto do carregador do Mapa (plano 03-16): a conferência dos dois locks e dos créditos acontece ANTES de qualquer
// conexão (provada por espiã na fábrica do cliente), a transação abre sob a trava própria, e o módulo não alcança rede.

const RAIZ = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const cargas: CargaDeFixture[] = [];
const nova = (...args: Parameters<typeof montarCarga>): CargaDeFixture => {
  const c = montarCarga(...args);
  cargas.push(c);
  return c;
};
afterEach(() => {
  for (const c of cargas.splice(0)) c.limpar();
});

const opcoesDe = (c: CargaDeFixture) => ({
  pastaDerivados: c.pastaDerivados,
  pastaIa: c.pastaIa,
  lockDerivados: c.lockDerivados,
  lockIa: c.lockIa,
  datasetsYaml: c.datasetsYaml,
});

/** Um cliente de mentira: grava o SQL e devolve linhas vazias. */
function clienteFalso(): { cliente: pg.Client; sql: string[]; encerrado: () => boolean } {
  const sql: string[] = [];
  let fim = false;
  const cliente = {
    query: async (texto: string) => {
      sql.push(texto);
      return { rows: [], rowCount: 0 };
    },
    end: async () => {
      fim = true;
    },
  } as unknown as pg.Client;
  return { cliente, sql, encerrado: () => fim };
}

describe("opções do mapa:carregar", () => {
  it("sem opção nenhuma usa os dois alvos e o registro versionados: é o que o build faz", () => {
    const o = lerOpcoes([]);
    expect(o.pastaDerivados).toBe(path.join(RAIZ, "data", "mapa-derivados"));
    expect(o.lockDerivados).toBe(path.join(RAIZ, "data", "mapa-derivados.lock.json"));
    expect(o.pastaIa).toBe(path.join(RAIZ, "data", "mapa-ia"));
    expect(o.lockIa).toBe(path.join(RAIZ, "data", "mapa-ia.lock.json"));
    expect(o.datasetsYaml).toBe(path.join(RAIZ, "data", "datasets.yaml"));
    // O passo do build não passa argumento algum ao carregador.
    expect(PASSO_DO_MAPA.argumentos).toEqual([]);
  });

  it("aceita as cinco opções de caminho e recusa opção desconhecida ou sem valor", () => {
    const o = lerOpcoes([
      "--derivados",
      "a",
      "--ia",
      "b",
      "--lock-derivados",
      "c.json",
      "--lock-ia",
      "d.json",
      "--datasets",
      "e.yaml",
    ]);
    expect(o.pastaDerivados).toBe(path.resolve("a"));
    expect(o.lockIa).toBe(path.resolve("d.json"));
    expect(o.datasetsYaml).toBe(path.resolve("e.yaml"));
    // Nada de `--remover`, `--teto` ou outra opção que mude o que o build apaga ou escreve.
    for (const ruim of [["--remover", "x"], ["--teto", "5"], ["--derivados"], ["solta"]])
      expect(() => lerOpcoes(ruim), ruim.join(" ")).toThrow(/Uso/);
  });
});

describe("a conferência vem antes da conexão (T-03-26)", () => {
  it("controle positivo: com tudo conferido a fábrica é chamada, e a transação abre sob a trava própria", async () => {
    const c = nova();
    const falso = clienteFalso();
    const abrir = vi.fn(async () => falso.cliente);
    // O banco falso não tem marcador de ambiente: a carga recusa e DESFAZ, mas já abriu a transação e a trava.
    await expect(
      executarCargaMapa({ ...opcoesDe(c), cliente: abrir }, { escrever: () => {} }),
    ).rejects.toThrow(/marcador de ambiente ausente/);
    expect(abrir).toHaveBeenCalledTimes(1);
    expect(falso.sql).toEqual([
      "begin",
      "set local lock_timeout = '120s'",
      "select pg_advisory_xact_lock(hashtext('jnf-carga-mapa'))",
      "set local lock_timeout = 0",
      "select nome from acervo.ambiente",
      "rollback",
    ]);
    expect(falso.encerrado()).toBe(true);
  });

  const casos: {
    nome: string;
    preparar: (c: CargaDeFixture) => void;
    erro: RegExp;
  }[] = [
    {
      nome: "um byte a mais num derivado",
      preparar: (c) => appendFileSync(path.join(c.pastaDerivados, "um.tsv"), "x"),
      erro: /derivados: .*mapa-derivados\/um\.tsv: tamanho diferente do lock/,
    },
    {
      nome: "outro conteúdo com o mesmo tamanho num derivado",
      preparar: (c) => writeFileSync(path.join(c.pastaDerivados, "um.tsv"), "a\tb\n9\t2\n"),
      erro: /derivados: .*mapa-derivados\/um\.tsv: sha256 diferente do lock/,
    },
    {
      nome: "um arquivo de IA fora do lock",
      preparar: (c) => writeFileSync(path.join(c.pastaIa, "solto.yaml"), "x: 1\n"),
      erro: /ia: .*mapa-ia\/solto\.yaml: fora do lock/,
    },
    {
      nome: "um derivado do lock que sumiu",
      preparar: (c) => rmSync(path.join(c.pastaDerivados, "um.tsv")),
      erro: /derivados: .*mapa-derivados\/um\.tsv: está no lock, mas o arquivo não existe/,
    },
    {
      nome: "o lock de IA ausente",
      preparar: (c) => rmSync(c.lockIa),
      erro: /ia: lock do alvo ia ausente ou ilegível/,
    },
    {
      nome: "o lock dos derivados fora do formato",
      preparar: (c) => writeFileSync(c.lockDerivados, "{}"),
      erro: /derivados: lock do alvo derivados fora do formato/,
    },
  ];
  it.each(casos)(
    "$nome: sai com erro de rótulo e NÃO cria o cliente do banco",
    async ({ preparar, erro }) => {
      const c = nova();
      preparar(c);
      const abrir = vi.fn(async () => clienteFalso().cliente);
      await expect(
        executarCargaMapa({ ...opcoesDe(c), cliente: abrir }, { escrever: () => {} }),
      ).rejects.toThrow(erro);
      expect(abrir).not.toHaveBeenCalled();
    },
  );

  it("crédito ausente: o erro é só o rótulo e o id, e o cliente não é criado", async () => {
    const c = nova();
    gravarRegistro(c.datasetsYaml, [{ id: "origem-a" }, { id: "origem-ia" }]);
    const abrir = vi.fn(async () => clienteFalso().cliente);
    const erro = await executarCargaMapa(
      { ...opcoesDe(c), cliente: abrir },
      { escrever: () => {} },
    ).catch((e) => e);
    expect(erro).toBeInstanceOf(ErroCredito);
    expect((erro as Error).message).toBe("credito ausente: origem-b");
    expect(abrir).not.toHaveBeenCalled();
  });

  it("crédito ausente de um conjunto que só o lock de IA cita também reprova", async () => {
    const c = nova();
    gravarRegistro(c.datasetsYaml, [{ id: "origem-a" }, { id: "origem-b" }]);
    const abrir = vi.fn(async () => clienteFalso().cliente);
    await expect(
      executarCargaMapa({ ...opcoesDe(c), cliente: abrir }, { escrever: () => {} }),
    ).rejects.toThrow("credito ausente: origem-ia");
    expect(abrir).not.toHaveBeenCalled();
  });

  it.each([
    ["nome", "nome"],
    ["licenca", "licenca"],
    ["url_licenca", "url_licenca"],
    ["alteracoes", "alteracoes"],
    ["credito_literal", "credito_literal"],
  ])(
    "crédito incompleto (falta %s): reprova com o id e o campo, sem criar o cliente",
    async (campo) => {
      const c = nova();
      gravarRegistro(c.datasetsYaml, [
        { id: "origem-a", omitir: [campo] },
        { id: "origem-b" },
        { id: "origem-ia" },
      ]);
      const abrir = vi.fn(async () => clienteFalso().cliente);
      await expect(
        executarCargaMapa({ ...opcoesDe(c), cliente: abrir }, { escrever: () => {} }),
      ).rejects.toThrow(`credito incompleto: origem-a (${campo})`);
      expect(abrir).not.toHaveBeenCalled();
    },
  );

  it("sem crédito literal é aceito quando a licença não é CC BY (domínio público)", () => {
    const c = nova({
      registros: [
        { id: "origem-a", licenca: "Domínio público", omitir: ["credito_literal"] },
        { id: "origem-b" },
        { id: "origem-ia" },
      ],
    });
    const registro = lerRegistroDeConjuntos(c.datasetsYaml);
    expect(() => conferirCreditos(["origem-a", "origem-b", "origem-ia"], registro)).not.toThrow();
  });

  it.each([0, -1, 1.5, "2"])("a revisão do crédito %j é recusada; ausente vale 1", (revisao) => {
    const c = nova();
    gravarRegistro(c.datasetsYaml, [
      { id: "origem-a", revisao: revisao as number },
      { id: "origem-b" },
      { id: "origem-ia" },
    ]);
    const registro = lerRegistroDeConjuntos(c.datasetsYaml);
    expect(() => conferirCreditos(["origem-a"], registro)).toThrow(
      "credito incompleto: origem-a (revisao)",
    );
    expect(entradaDoConjunto("origem-b", registro).revisao).toBe(1);
  });

  it("o selo do crédito muda com qualquer campo, menos a revisão", () => {
    const c = nova();
    const registro = lerRegistroDeConjuntos(c.datasetsYaml);
    const base = entradaDoConjunto("origem-a", registro);
    expect(seloDoCredito({ ...base, revisao: 9 })).toBe(seloDoCredito(base));
    for (const campo of [
      "nome",
      "licenca",
      "url_licenca",
      "fonte",
      "commit",
      "data_versao",
      "alteracoes",
    ] as const)
      expect(seloDoCredito({ ...base, [campo]: `${base[campo]} x` }), campo).not.toBe(
        seloDoCredito(base),
      );
    expect(seloDoCredito({ ...base, autores: [...base.autores, "Outra"] })).not.toBe(
      seloDoCredito(base),
    );
  });

  it("registro de conjuntos ausente ou ilegível reprova com rótulo, antes da conexão", async () => {
    const c = nova();
    rmSync(c.datasetsYaml);
    const abrir = vi.fn(async () => clienteFalso().cliente);
    await expect(
      executarCargaMapa({ ...opcoesDe(c), cliente: abrir }, { escrever: () => {} }),
    ).rejects.toThrow(/registro de conjuntos ausente ou ilegível: datasets\.yaml/);
    expect(abrir).not.toHaveBeenCalled();
  });

  it("lock que muda entre a conferência e a conexão reprova (a decisão é do que foi conferido)", async () => {
    const c = nova();
    const original = readFileSync(c.lockDerivados, "utf8");
    const abrir = vi.fn(async () => {
      // Simula a troca do arquivo depois de conferido e antes de a transação abrir.
      writeFileSync(c.lockDerivados, original.replace('"geracao": 1', '"geracao": 2'));
      return clienteFalso().cliente;
    });
    // A troca acontece na fábrica: o carregador relê o selo logo depois e recusa, sem abrir a transação.
    await expect(
      executarCargaMapa({ ...opcoesDe(c), cliente: abrir }, { escrever: () => {} }),
    ).rejects.toThrow(/mudou depois de conferido/);
  });
});

describe("registro de passos e ordem no build", () => {
  it("`conjuntos`, os sete passos de referência do plano 17, os quatro das Ligações extraídas do plano 18 e os seis de dados de IA do plano 29", () => {
    expect(PASSOS_DE_CARGA.map((p) => p.nome)).toEqual([
      "conjuntos",
      "pessoas",
      "lugares",
      "eventos",
      "falas",
      "lemas",
      "pares",
      "ausentes",
      "ligacoes-openbible",
      "ligacoes-pessoa",
      "ligacoes-lugar",
      "ligacoes-paralelas-evento",
      "pericopes",
      "temas",
      "nomes",
      "dicionario",
      "ligacoes-temas",
      "ligacoes-paralelas-robertson",
    ]);
  });

  it("o Mapa vem depois do Acervo e das fichas por IA, e antes dos passos do Assistente e do Admin inicial", () => {
    const nomes = PASSOS.map((p) => p.nome);
    // Fase 7: os Temas entram entre as fichas por IA (alvos das Citações das notas) e o Mapa.
    expect(nomes.indexOf("Temas")).toBe(nomes.indexOf("Fichas e Graus revisados por IA") + 1);
    expect(nomes.indexOf("Mapa")).toBe(nomes.indexOf("Temas") + 1);
    // 04-38: depois do Mapa vêm os dois passos do Assistente (vetores do Acervo, 04-25, e aprovação, 04-23b) e só então o Admin inicial.
    expect(nomes.indexOf("Vetores do Acervo")).toBe(nomes.indexOf("Mapa") + 1);
    expect(nomes.indexOf("Aprovação do Assistente")).toBe(nomes.indexOf("Mapa") + 2);
    expect(nomes.indexOf("Admin inicial")).toBe(nomes.indexOf("Mapa") + 3);
    expect(PASSO_DO_MAPA.script).toBe("scripts/mapa/carregar.ts");
    expect(PASSOS.filter((p) => p === PASSO_DO_MAPA)).toHaveLength(1);
  });
});

describe("a decisão por geração (T-03-25), função pura", () => {
  const lock = { orcamento_arquivo_bytes: 1, orcamento_total_bytes: 1, geracao: 5, derivados: {} };
  const sha = "a".repeat(64);
  const outro = "b".repeat(64);
  it.each([
    ["sem registro no banco", undefined, "rodar"],
    ["banco com geração menor", { geracao: 4, sha256_lock: outro }, "rodar"],
    ["banco com geração maior (build antigo)", { geracao: 6, sha256_lock: outro }, "pular"],
    ["mesma geração e mesmo sha256", { geracao: 5, sha256_lock: sha }, "igual"],
  ] as const)("%s: %s", (_nome, noBanco, esperado) => {
    expect(decidirAcao("derivados", lock, sha, noBanco)).toBe(esperado);
  });
  it("mesma geração com OUTRO sha256 recusa, e a mensagem é só rótulo", () => {
    expect(() => decidirAcao("ia", lock, sha, { geracao: 5, sha256_lock: outro })).toThrow(
      "ia: a geração 5 do lock tem outro sha256 que a do banco; a geração tem de subir quando o conteúdo muda (mapa:travar)",
    );
  });
});

describe("o aviso de conflito é o que o build lê", () => {
  it("o código é o mesmo que o build tolera e a linha começa por `conflito: `", () => {
    expect(CODIGO_DE_CONFLITO).toBe(CODIGO_DE_CONFLITO_COM_O_PAINEL);
    const fonte = readFileSync(path.join(RAIZ, "scripts", "mapa", "carregar.ts"), "utf8");
    expect(fonte).toContain(`\`conflito: \${conflito}\``);
    const saida = [
      "alvo derivados: geração 5 do lock, ação rodar",
      "conflito: ligacao x: revisada pelo Admin",
    ].join("\n");
    expect(linhasDeConflito(saida)).toEqual(["conflito: ligacao x: revisada pelo Admin"]);
    expect(decidirSobreOCodigo(PASSO_DO_MAPA, 3, saida)).toMatchObject({
      seguir: true,
      avisos: [expect.any(String)],
    });
    expect(decidirSobreOCodigo(PASSO_DO_MAPA, 1, saida).seguir).toBe(false);
  });
});

describe("código de saída", () => {
  const base = { alvos: {}, passos: [], avisos: [] } as const;
  it("0 sem conflito e 3 com conflito (a transação confirmou o resto)", () => {
    expect(codigoDeSaida({ ...base, conflitos: [] } as never)).toBe(0);
    expect(codigoDeSaida({ ...base, conflitos: ["x"] } as never)).toBe(3);
  });
});

// ───────────────────────── nenhuma rede no fecho do carregador ─────────────────────────

const EXTENSOES = [".ts", ".tsx", "/index.ts", "/index.tsx"];

function resolver(de: string, alvo: string): string | null {
  let base: string;
  if (alvo.startsWith("@/")) base = path.join(RAIZ, "src", alvo.slice(2));
  else if (alvo.startsWith(".")) base = path.resolve(path.dirname(de), alvo);
  else return null; // pacote ou módulo do Node
  for (const ext of ["", ...EXTENSOES]) {
    const candidato = `${base}${ext}`;
    if (/\.(ts|tsx)$/.test(candidato) && existsSync(candidato)) return candidato;
  }
  return null;
}

/** Todos os arquivos próprios alcançáveis por `import`, `export from` e `import()` a partir da entrada. */
function alcancaveis(entrada: string): string[] {
  const vistos = new Set<string>();
  const fila = [entrada];
  const re =
    /(?:import|export)\s[^"']*?from\s*["']([^"']+)["']|import\s*["']([^"']+)["']|import\(\s*["']([^"']+)["']\s*\)/g;
  while (fila.length > 0) {
    const atual = fila.pop() as string;
    if (vistos.has(atual)) continue;
    vistos.add(atual);
    for (const m of readFileSync(atual, "utf8").matchAll(re)) {
      const alvo = m[1] ?? m[2] ?? m[3];
      const arquivo = alvo ? resolver(atual, alvo) : null;
      if (arquivo) fila.push(arquivo);
    }
  }
  return [...vistos];
}

const IMPORTA_REDE = /(?:from\s*|import\s*\(?\s*|require\(\s*)["'](?:node:)?https?["']/;
const CHAMA_FETCH = /(?<![\w.$])fetch\s*\(/;

/** Os arquivos do fecho que importam http/https ou chamam fetch (comentários não contam). */
function comRede(arquivos: readonly string[]): string[] {
  return arquivos.filter((a) => {
    const semComentarios = readFileSync(a, "utf8")
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/(^|[^:])\/\/.*$/gm, "$1");
    return IMPORTA_REDE.test(semComentarios) || CHAMA_FETCH.test(semComentarios);
  });
}

describe("nenhuma rede no fecho do carregador (FUND-03, D-18)", () => {
  const entrada = path.join(RAIZ, "scripts", "mapa", "carregar.ts");

  it("o fecho anda de fato pelos módulos e nenhum importa node:http, node:https nem chama fetch", () => {
    const fecho = alcancaveis(entrada);
    expect(fecho.length).toBeGreaterThan(5);
    expect(fecho.map((f) => path.relative(RAIZ, f))).toEqual(
      expect.arrayContaining([
        "scripts/mapa/lock.ts",
        "scripts/mapa/passos.ts",
        "scripts/mapa/registro-de-conjuntos.ts",
        "src/db/url.ts",
      ]),
    );
    expect(comRede(fecho).map((f) => path.relative(RAIZ, f))).toEqual([]);
  });

  it("não alcança o baixador nem os derivadores (nada se baixa nem se deriva no build)", () => {
    const fecho = alcancaveis(entrada).map((f) => path.relative(RAIZ, f));
    const proibidos = fecho.filter((f) =>
      /(^|\/)(baixar|derivar[^/]*|cli-lock)\.ts$|acervo-(baixar|derivar)/.test(f),
    );
    expect(proibidos).toEqual([]);
  });

  it.each([
    ["node:https", 'import https from "node:https";\nexport const y = typeof https;\n'],
    ["node:http", 'import { request } from "node:http";\nexport const y = typeof request;\n'],
    ["fetch", 'export const y = () => fetch("https://exemplo.invalid/");\n'],
  ])(
    "o controle negativo: a análise enxerga %s escondido atrás de duas importações",
    (_nome, corpo) => {
      const raiz = mkdtempSync(path.join(tmpdir(), "jnf-importacoes-mapa-"));
      try {
        writeFileSync(path.join(raiz, "rede.ts"), corpo);
        writeFileSync(
          path.join(raiz, "meio.ts"),
          'import { y } from "./rede";\nexport const z = y;\n',
        );
        writeFileSync(
          path.join(raiz, "entrada.ts"),
          'import { z } from "./meio";\nexport const w = z;\n',
        );
        const fecho = alcancaveis(path.join(raiz, "entrada.ts"));
        expect(fecho).toHaveLength(3);
        expect(comRede(fecho).map((f) => path.basename(f))).toEqual(["rede.ts"]);
      } finally {
        rmSync(raiz, { recursive: true, force: true });
      }
    },
  );
});
