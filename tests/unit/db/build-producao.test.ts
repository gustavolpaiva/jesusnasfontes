import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import { CODIGO_DE_CONFLITO } from "../../../scripts/acervo/carregar";
import {
  AVISO_DO_PROVEDOR_FORA,
  CODIGO_DE_CONFLITO_COM_O_PAINEL,
  CODIGO_DO_PROVEDOR_FORA,
  decidirPasso,
  decidirSobreOCodigo,
  executarPassos,
  linhasDeConflito,
  PASSO_DA_APROVACAO,
  PASSO_DA_PUBLICACAO_IA,
  PASSO_DAS_VETORES,
  PASSO_DO_ACERVO,
  PASSO_DO_MAPA,
  PASSO_DOS_TEMAS,
  PASSOS,
  type Passo,
  type ResultadoDoPasso,
  type SaidaDoBuild,
} from "../../../scripts/db/build-producao";
import { gerarBootstrapSql, MARCADORES } from "../../../scripts/db/gerar-bootstrap-sql";
import { decidirAmbiente } from "../../../src/db/decidir-ambiente";

const BAIXADOR_OU_DERIVADOR = /acervo-(baixar|derivar)\.ts/;
const CONFLITO =
  "conflito: fonte-a foi editada no painel (limites_pt); a carga não a tocou e nada foi sobrescrito.";
const OUTRO_CONFLITO =
  "conflito: fonte-b foi editada no painel (secao-1:resumo_pt); a carga não a tocou.";

describe("passo de build de produção", () => {
  it("só roda com VERCEL_ENV exatamente production", () => {
    const producao = decidirPasso("production");
    expect(producao.rodar).toBe(true);
    expect(producao.ensaio).toBe(false);
    expect(producao.passos).toEqual(PASSOS);
    expect(producao.mensagem).toBe("passo de produção: rodando");
    for (const v of [undefined, "", "preview", "development", "Production", "production "]) {
      const d = decidirPasso(v);
      expect(d.rodar).toBe(false);
      expect(d.ensaio).toBe(false);
      expect(d.passos).toEqual([]);
      expect(d.mensagem).toBe(
        `passo de produção: pulado (VERCEL_ENV=${v === undefined || v === "" ? "indefinido" : v})`,
      );
    }
  });

  it("as migrações vêm primeiro e pedem o ambiente producao", () => {
    expect(PASSOS[0]?.script).toBe("scripts/db/migrar.ts");
    expect(PASSOS[0]?.argumentos).toEqual(["--ambiente", "producao"]);
  });

  it("o Acervo vem depois do conteúdo e o Mapa depois das fichas por IA e antes do Admin inicial, pelos carregadores, sem argumentos", () => {
    expect(PASSOS.map((p) => p.nome)).toEqual([
      "migrações",
      "Bíblia",
      "conteúdo",
      "Acervo",
      "Fichas e Graus revisados por IA",
      "Temas",
      "Mapa",
      "Vetores do Acervo",
      "Aprovação do Assistente",
      "Admin inicial",
    ]);
    expect(PASSOS[3]).toBe(PASSO_DO_ACERVO);
    // As fichas e os Graus revisados por IA vêm logo depois do Acervo (as Fontes que as Citações apontam já estão no banco).
    expect(PASSOS[4]).toBe(PASSO_DA_PUBLICACAO_IA);
    expect(PASSO_DA_PUBLICACAO_IA.script).toBe("scripts/acervo/carregar-revisadas-ia.ts");
    expect(PASSO_DA_PUBLICACAO_IA.argumentos).toEqual([]);
    expect(PASSO_DO_ACERVO.script).toBe("scripts/acervo/carregar.ts");
    expect(PASSO_DO_ACERVO.argumentos).toEqual([]);
    expect(PASSOS[5]).toBe(PASSO_DOS_TEMAS);
    expect(PASSO_DOS_TEMAS.script).toBe("scripts/temas/carregar.ts");
    expect(PASSO_DOS_TEMAS.argumentos).toEqual([]);
    expect(existsSync(PASSO_DOS_TEMAS.script)).toBe(true);
    expect(PASSOS[6]).toBe(PASSO_DO_MAPA);
    expect(PASSO_DO_MAPA.script).toBe("scripts/mapa/carregar.ts");
    expect(PASSO_DO_MAPA.argumentos).toEqual([]);
  });

  it("nenhum passo executa o baixador nem o derivador, e o script de build da Vercel não os chama", () => {
    for (const passo of PASSOS) {
      expect(passo.script, passo.nome).not.toMatch(BAIXADOR_OU_DERIVADOR);
      expect(passo.argumentos.join(" "), passo.nome).not.toMatch(BAIXADOR_OU_DERIVADOR);
    }
    const pkg = JSON.parse(readFileSync("package.json", "utf8")) as {
      scripts: Record<string, string>;
    };
    expect(pkg.scripts["vercel-build"]).toBe("tsx scripts/db/build-producao.ts && next build");
    for (const nome of ["vercel-build", "build"]) {
      expect(pkg.scripts[nome], nome).not.toMatch(BAIXADOR_OU_DERIVADOR);
    }
  });

  it("o código 3 é tolerado SÓ nos passos do Acervo, das fichas e Graus por IA, dos Temas, do Mapa e dos vetores; qualquer outro código, em qualquer passo, para o build", () => {
    const quemTolera = [
      "Acervo",
      "Fichas e Graus revisados por IA",
      "Temas",
      "Mapa",
      "Vetores do Acervo",
    ];
    for (const codigo of [0, 1, 2, 3, 4, -1, null]) {
      for (const passo of PASSOS) {
        const d = decidirSobreOCodigo(passo, codigo, CONFLITO);
        const tolerado =
          codigo === CODIGO_DE_CONFLITO_COM_O_PAINEL && quemTolera.includes(passo.nome);
        expect(d.seguir, `${passo.nome} com código ${codigo}`).toBe(codigo === 0 || tolerado);
        expect(d.avisos.length > 0, `${passo.nome} com código ${codigo}`).toBe(tolerado);
      }
    }
    // Só estes cinco passos declaram código tolerado, e só o 3.
    expect(PASSOS.filter((p) => (p.codigosTolerados?.length ?? 0) > 0).map((p) => p.nome)).toEqual(
      quemTolera,
    );
    expect(PASSO_DA_PUBLICACAO_IA.codigosTolerados).toEqual([CODIGO_DE_CONFLITO_COM_O_PAINEL]);
    expect(PASSO_DO_ACERVO.codigosTolerados).toEqual([CODIGO_DE_CONFLITO_COM_O_PAINEL]);
    expect(PASSO_DOS_TEMAS.codigosTolerados).toEqual([3]);
    expect(PASSO_DO_MAPA.codigosTolerados).toEqual([CODIGO_DE_CONFLITO_COM_O_PAINEL]);
  });

  it("o aviso do 3 traz uma linha por conflito, do que o carregador imprimiu, e nada além dos conflitos", () => {
    const saida = [
      "puladas (não publicadas e sem derivado): suetonio-doze-cesares",
      `inseridos=0 atualizados=0 inalterados=40 removidos=0`,
      CONFLITO,
      OUTRO_CONFLITO,
      "fontes=37 secoes=300 paragrafos=20000",
      "",
    ].join("\n");
    const d = decidirSobreOCodigo(PASSO_DO_ACERVO, CODIGO_DE_CONFLITO_COM_O_PAINEL, saida);
    expect(d.seguir).toBe(true);
    expect(d.avisos).toEqual([CONFLITO, OUTRO_CONFLITO]);
    expect(linhasDeConflito(saida)).toEqual([CONFLITO, OUTRO_CONFLITO]);
    // Código 0 nunca traz aviso, mesmo com linha parecida na saída.
    expect(decidirSobreOCodigo(PASSO_DO_ACERVO, 0, saida).avisos).toEqual([]);
    // Código 3 sem linha de conflito na saída: o aviso diz isso, em vez de fingir que não houve.
    expect(
      decidirSobreOCodigo(PASSO_DO_ACERVO, CODIGO_DE_CONFLITO_COM_O_PAINEL, "inseridos=0").avisos,
    ).toEqual([expect.stringContaining("sem nenhuma linha de conflito")]);
    // Linha que só parece conflito não vira aviso.
    expect(linhasDeConflito("  conflito: x\nnão é conflito: y\nConflito: z")).toEqual([
      "conflito: x",
    ]);
  });

  it("Temas com alvo ausente gera aviso e fica fora do ensaio em Preview", () => {
    const recusada = "recusada: nota-de-teste: alvo ausente";
    expect(decidirSobreOCodigo(PASSO_DOS_TEMAS, 3, recusada)).toEqual({
      seguir: true,
      avisos: [recusada],
    });
    expect(decidirPasso("preview", "1").passos).not.toContain(PASSO_DOS_TEMAS);
  });

  it("o código tolerado é o mesmo que o carregador devolve para conflito com o painel, e a linha é a que ele imprime", () => {
    expect(CODIGO_DE_CONFLITO_COM_O_PAINEL).toBe(CODIGO_DE_CONFLITO);
    // Acoplamento declarado: o aviso do build é a linha `conflito: …` do carregador. Se ele mudar a forma da
    // linha, este teste reprova e aponta para os dois lados.
    const carregador = readFileSync("scripts/acervo/carregar.ts", "utf8");
    expect(carregador).toMatch(
      /`conflito: \$\{c\.slug\} foi editada no painel \(\$\{c\.campos\.join\(", "\)\}\); a carga não a tocou/,
    );
  });
});

const VETORIZAR_PULADO = "pulado: sem credencial do provedor";
const RESUMO_DOS_VETORES =
  "vetorizar: considerados=900 gravados=120 pulados=0 descartados=0 neurons=2990 restantes=780 parou=provedor";
const CANARIO = "CANARIO-p0425-texto-que-nao-pode-ir-ao-log-do-build";

describe("passos do Assistente no build de produção (plano 04-25)", () => {
  it("os vetores e a aprovação entram NESTA ordem, depois do Mapa e antes do Admin inicial, sem argumentos", () => {
    const nomes = PASSOS.map((p) => p.nome);
    expect(nomes.indexOf("Mapa") + 1).toBe(nomes.indexOf("Vetores do Acervo"));
    expect(nomes.indexOf("Vetores do Acervo") + 1).toBe(nomes.indexOf("Aprovação do Assistente"));
    expect(nomes.indexOf("Aprovação do Assistente") + 1).toBe(nomes.indexOf("Admin inicial"));
    expect(nomes[nomes.length - 1]).toBe("Admin inicial");
    expect(PASSOS.filter((p) => p === PASSO_DAS_VETORES)).toHaveLength(1);
    expect(PASSOS.filter((p) => p === PASSO_DA_APROVACAO)).toHaveLength(1);
    expect(PASSO_DAS_VETORES.script).toBe("scripts/assistente/vetorizar.ts");
    expect(PASSO_DAS_VETORES.argumentos).toEqual([]);
    expect(PASSO_DA_APROVACAO.script).toBe("scripts/assistente/carregar-aprovacao.ts");
    expect(PASSO_DA_APROVACAO.argumentos).toEqual([]);
  });

  it("os scripts dos dois passos existem (renomear um quebra aqui, não no deploy)", () => {
    for (const passo of [PASSO_DAS_VETORES, PASSO_DA_APROVACAO])
      expect(existsSync(passo.script), passo.script).toBe(true);
  });

  it("a vetorização tolera SÓ o 3 (provedor fora); a aprovação não tolera nenhum código", () => {
    expect(CODIGO_DO_PROVEDOR_FORA).toBe(3);
    expect(PASSO_DAS_VETORES.codigosTolerados).toEqual([3]);
    expect(PASSO_DA_APROVACAO.codigosTolerados ?? []).toEqual([]);
    for (const codigo of [0, 1, 2, 3, 4, 42, -1, null]) {
      const v = decidirSobreOCodigo(PASSO_DAS_VETORES, codigo, RESUMO_DOS_VETORES);
      expect(v.seguir, `vetores com ${codigo}`).toBe(codigo === 0 || codigo === 3);
      expect(v.avisos.length > 0, `vetores com ${codigo}`).toBe(codigo === 3);
      const a = decidirSobreOCodigo(PASSO_DA_APROVACAO, codigo, RESUMO_DOS_VETORES);
      expect(a.seguir, `aprovação com ${codigo}`).toBe(codigo === 0);
      expect(a.avisos, `aprovação com ${codigo}`).toEqual([]);
    }
  });

  it("o aviso do 3 dos vetores é a frase fixa e o resumo do vetorizador; nenhuma outra linha entra no log", () => {
    const saida = [
      "texto solto que não é do vetorizador",
      `  ${RESUMO_DOS_VETORES}  `,
      `conflito: fonte-a foi editada ${CANARIO}`,
      "",
    ].join("\n");
    const d = decidirSobreOCodigo(PASSO_DAS_VETORES, 3, saida);
    expect(d.seguir).toBe(true);
    expect(d.avisos).toEqual([AVISO_DO_PROVEDOR_FORA, RESUMO_DOS_VETORES]);
    // Sem resumo, o aviso é só a frase fixa (nunca "conflito", que é do Acervo).
    expect(decidirSobreOCodigo(PASSO_DAS_VETORES, 3, "").avisos).toEqual([AVISO_DO_PROVEDOR_FORA]);
    // Uma linha enorme com o prefixo é cortada: o log do build nunca recebe um texto sem limite.
    const longa = decidirSobreOCodigo(
      PASSO_DAS_VETORES,
      3,
      `vetorizar: ${"x".repeat(5000)}`,
    ).avisos;
    expect(longa[1]?.length).toBeLessThanOrEqual(300);
    // Os passos antigos continuam com o aviso de conflito.
    expect(decidirSobreOCodigo(PASSO_DO_ACERVO, 3, saida).avisos).toEqual([
      `conflito: fonte-a foi editada ${CANARIO}`,
    ]);
  });

  it("a Preview e o ensaio continuam sem os dois passos novos; fora de produção nada roda", () => {
    for (const d of [
      decidirPasso("preview", "1"),
      decidirPasso("preview"),
      decidirPasso(undefined, "1"),
    ]) {
      expect(d.passos).not.toContain(PASSO_DAS_VETORES);
      expect(d.passos).not.toContain(PASSO_DA_APROVACAO);
    }
    expect(decidirPasso("production").passos).toContain(PASSO_DAS_VETORES);
    expect(decidirPasso("production").passos).toContain(PASSO_DA_APROVACAO);
  });
});

describe("o que o build faz com cada código de saída dos passos novos", () => {
  function simular(
    codigos: Record<string, ResultadoDoPasso>,
    decisao = decidirPasso("production"),
  ) {
    const chamados: string[] = [];
    const log: string[] = [];
    const erro: string[] = [];
    const escrito: string[] = [];
    const saida: SaidaDoBuild = {
      log: (l) => log.push(l),
      erro: (l) => erro.push(l),
      escrever: (t) => escrito.push(t),
    };
    const codigo = executarPassos(
      decisao,
      (passo: Passo) => {
        chamados.push(passo.nome);
        return codigos[passo.nome] ?? { status: 0 };
      },
      saida,
    );
    return { codigo, chamados, log, erro, escrito };
  }

  it("todos saem 0: roda todos, na ordem, e o build conclui", () => {
    const r = simular({});
    expect(r.codigo).toBe(0);
    expect(r.chamados).toEqual(PASSOS.map((p) => p.nome));
    expect(r.log.at(-1)).toBe("passo de produção: concluído");
    expect(r.erro).toEqual([]);
  });

  it("vetores com 3 (provedor fora): aviso, e a aprovação e o Admin inicial AINDA rodam", () => {
    const r = simular({
      "Vetores do Acervo": { status: 3, stdout: `${RESUMO_DOS_VETORES}\n` },
    });
    expect(r.codigo).toBe(0);
    expect(r.chamados.slice(-2)).toEqual(["Aprovação do Assistente", "Admin inicial"]);
    expect(r.log).toContain(
      `passo de produção: Vetores do Acervo: aviso: ${AVISO_DO_PROVEDOR_FORA}`,
    );
    expect(r.log).toContain(`passo de produção: Vetores do Acervo: aviso: ${RESUMO_DOS_VETORES}`);
    expect(r.erro).toEqual([]);
    // A saída capturada entra no log inteira.
    expect(r.escrito.join("")).toContain(RESUMO_DOS_VETORES);
  });

  it.each([1, 2, 4, 42, -1, null])(
    "vetores com %s: o build PARA, e a aprovação e o Admin não rodam",
    (status) => {
      const r = simular({ "Vetores do Acervo": { status } });
      expect(r.codigo).toBe(1);
      expect(r.chamados.at(-1)).toBe("Vetores do Acervo");
      expect(r.chamados).not.toContain("Aprovação do Assistente");
      expect(r.chamados).not.toContain("Admin inicial");
      expect(r.erro).toEqual(["passo de produção: Vetores do Acervo falhou; o build para"]);
    },
  );

  it.each([1, 2, 3, 4, 42, -1, null])(
    "aprovação com %s: NENHUM código é tolerado; o build PARA antes do Admin",
    (status) => {
      const r = simular({ "Aprovação do Assistente": { status } });
      expect(r.codigo).toBe(1);
      expect(r.chamados.at(-1)).toBe("Aprovação do Assistente");
      expect(r.chamados).not.toContain("Admin inicial");
      expect(r.erro).toEqual(["passo de produção: Aprovação do Assistente falhou; o build para"]);
      expect(r.log.filter((l) => l.includes("aviso"))).toEqual([]);
    },
  );

  it("passo que nem chegou a rodar (processo não abriu) para o build, também nos dois novos", () => {
    for (const nome of ["Vetores do Acervo", "Aprovação do Assistente"]) {
      const r = simular({ [nome]: { status: null, naoRodou: true } });
      expect(r.codigo, nome).toBe(1);
      expect(r.erro, nome).toEqual([
        `passo de produção: ${nome} não rodou até o fim; o build para`,
      ]);
      expect(r.chamados.at(-1), nome).toBe(nome);
    }
  });

  it("só os passos que toleram código têm a saída capturada; a aprovação segue ao vivo", () => {
    const pedidos: Record<string, boolean> = {};
    executarPassos(
      decidirPasso("production"),
      (passo, capturar) => {
        pedidos[passo.nome] = capturar;
        return { status: 0 };
      },
      { log: () => {}, erro: () => {}, escrever: () => {} },
    );
    expect(pedidos["Vetores do Acervo"]).toBe(true);
    expect(pedidos["Aprovação do Assistente"]).toBe(false);
    expect(pedidos["Admin inicial"]).toBe(false);
  });

  it("o ensaio em Preview roda só os dois passos de sempre e nunca os novos", () => {
    const r = simular({}, decidirPasso("preview", "1"));
    expect(r.codigo).toBe(0);
    expect(r.chamados).toEqual(["Acervo", "Fichas e Graus revisados por IA"]);
    expect(r.log.at(-1)).toBe("passo de ensaio do Acervo: concluído");
  });
});

describe("os dois passos novos NÃO abrem rede sem o token (processo novo, rede bloqueada)", () => {
  const RAIZ = path.join(path.dirname(new URL(import.meta.url).pathname), "..", "..", "..");
  const BLOQUEIO = pathToFileURL(path.join(RAIZ, "tests", "support", "bloquear-rede.ts")).href;

  /** Ambiente mínimo: nenhum token, nenhuma credencial de banco, nenhuma variável do provedor. */
  function rodarSemRede(script: string, argumentos: string[], extra: Record<string, string> = {}) {
    const pasta = mkdtempSync(path.join(tmpdir(), "jnf-rede-build-"));
    try {
      const env: Record<string, string> = { JNF_REDE_RELATORIO_DIR: pasta, ...extra };
      for (const nome of ["PATH", "HOME", "TMPDIR", "LANG"]) {
        const v = process.env[nome];
        if (v !== undefined) env[nome] = v;
      }
      const r = spawnSync(
        process.execPath,
        ["--import", "tsx", "--import", BLOQUEIO, script, ...argumentos],
        { cwd: RAIZ, encoding: "utf8", env: env as NodeJS.ProcessEnv, timeout: 120_000 },
      );
      const relatorios = readdirSync(pasta).map(
        (n) =>
          JSON.parse(readFileSync(path.join(pasta, n), "utf8")) as {
            bloqueados: string[];
            permitidas: number;
          },
      );
      return { status: r.status, stdout: r.stdout.trim(), relatorios };
    } finally {
      rmSync(pasta, { recursive: true, force: true });
    }
  }

  it("a vetorização sem CLOUDFLARE_API_TOKEN sai 0, 'pulado', sem tentativa de rede e sem conexão", () => {
    const r = rodarSemRede(PASSO_DAS_VETORES.script, []);
    expect(r.status).toBe(0);
    expect(r.stdout).toBe(VETORIZAR_PULADO);
    expect(r.relatorios).toHaveLength(1);
    expect(r.relatorios[0]?.bloqueados).toEqual([]);
    expect(r.relatorios[0]?.permitidas).toBe(0);
  });

  it("a vetorização com o token EM BRANCO também pula (espaço não é credencial)", () => {
    const r = rodarSemRede(PASSO_DAS_VETORES.script, [], { CLOUDFLARE_API_TOKEN: "   " });
    expect(r.status).toBe(0);
    expect(r.stdout).toBe(VETORIZAR_PULADO);
    expect(r.relatorios[0]?.permitidas).toBe(0);
  });

  it("controle positivo: COM o token (e sem o endereço do provedor) a vetorização NÃO pula e para o build com 1, ainda sem rede", () => {
    const r = rodarSemRede(PASSO_DAS_VETORES.script, [], {
      CLOUDFLARE_API_TOKEN: "token-ficticio-de-teste",
    });
    expect(r.status).toBe(1);
    expect(r.stdout).not.toBe(VETORIZAR_PULADO);
    expect(r.relatorios[0]?.bloqueados).toEqual([]);
    expect(r.relatorios[0]?.permitidas).toBe(0);
  });

  it("a aprovação sem arquivo sai 0, 'nenhuma aprovação a carregar', sem rede e sem abrir conexão", () => {
    const ausente = path.join(tmpdir(), `nao-existe-${process.pid}`, "assistente-aprovacao.json");
    const r = rodarSemRede(PASSO_DA_APROVACAO.script, [ausente]);
    expect(r.status).toBe(0);
    expect(r.stdout).toBe("nenhuma aprovação a carregar");
    expect(r.relatorios).toHaveLength(1);
    expect(r.relatorios[0]?.bloqueados).toEqual([]);
    expect(r.relatorios[0]?.permitidas).toBe(0);
  });
});

describe("ensaio em Preview", () => {
  it("sem JNF_ENSAIO_ACERVO a Preview pula, com a mensagem da Fase 1, sem nenhum passo", () => {
    for (const valor of [undefined, ""]) {
      const d = decidirPasso("preview", valor);
      expect(d.rodar).toBe(false);
      expect(d.ensaio).toBe(false);
      expect(d.passos).toEqual([]);
      expect(d.mensagem).toBe("passo de produção: pulado (VERCEL_ENV=preview)");
    }
  });

  it("com JNF_ENSAIO_ACERVO exatamente 1 roda SÓ o passo do Acervo e o das fichas e Graus por IA, nessa ordem, e anuncia o ensaio", () => {
    const d = decidirPasso("preview", "1");
    expect(d.rodar).toBe(true);
    expect(d.ensaio).toBe(true);
    expect(d.passos).toEqual([PASSO_DO_ACERVO, PASSO_DA_PUBLICACAO_IA]);
    expect(d.mensagem).toBe("passo de ensaio do Acervo: rodando");
  });

  it.each(["true", "01", " 1", "1 ", "2", "0", "sim", "null"])(
    "qualquer outro valor (%j) pula",
    (valor) => {
      const d = decidirPasso("preview", valor);
      expect(d.rodar).toBe(false);
      expect(d.ensaio).toBe(false);
      expect(d.passos).toEqual([]);
      expect(d.mensagem).toBe("passo de produção: pulado (VERCEL_ENV=preview)");
    },
  );

  it("em outro ambiente nunca roda o ensaio, nem com a variável valendo 1", () => {
    for (const v of [undefined, "", "development", "Production", "production "]) {
      const d = decidirPasso(v, "1");
      expect(d.rodar, String(v)).toBe(false);
      expect(d.ensaio, String(v)).toBe(false);
      expect(d.passos, String(v)).toEqual([]);
    }
    // Em produção a variável não muda nada: rodam todos os passos.
    const producao = decidirPasso("production", "1");
    expect(producao.ensaio).toBe(false);
    expect(producao.passos).toEqual(PASSOS);
  });

  it("o par ambiente × banco que não casa é recusado antes de gravar (a regra que o carregador aplica)", () => {
    // O ensaio roda em Preview: banco marcado `producao` é recusado. O passo de produção: banco `dev` é recusado.
    expect(() => decidirAmbiente("producao", "preview")).toThrow(/Ambiente recusado/);
    expect(() => decidirAmbiente("dev", "production")).toThrow(/Ambiente recusado/);
    expect(() => decidirAmbiente("dev", "preview")).not.toThrow();
    expect(() => decidirAmbiente("dev", undefined)).not.toThrow();
    expect(() => decidirAmbiente("producao", "production")).not.toThrow();
  });
});

describe("SQL dos papéis para o editor do Neon", () => {
  const sql = gerarBootstrapSql();

  it("traz os quatro marcadores de senha, um por linha, e nenhuma senha", () => {
    for (const m of Object.values(MARCADORES)) {
      expect(sql.split("\n").filter((l) => l.includes(`'${m}'`))).toHaveLength(1);
    }
    expect(sql).not.toMatch(/password\s+'(?!<SENHA_JNF_)/);
  });

  it("não cria superusuário nem usa bypassrls e cobre esquemas e privilégios padrão", () => {
    expect(sql).not.toMatch(/\bcreate role[^;]*\b(superuser|bypassrls)\b/i);
    for (const esquema of ["acervo", "conteudo", "privado", "admin", "auth"]) {
      expect(sql).toContain(`create schema if not exists ${esquema} authorization jnf_migra;`);
    }
    expect(sql).toContain(
      "alter default privileges for role jnf_migra in schema acervo grant select on tables to jnf_assistente;",
    );
  });
});
