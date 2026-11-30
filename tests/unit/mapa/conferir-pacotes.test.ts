import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  type Consulta,
  conferirInstalado,
  conferirPacote,
  executar,
  PACOTES_ESPERADOS,
  TRANSITIVOS_REVISADOS,
} from "../../../scripts/mapa/conferir-pacotes";

// Portão de legitimidade dos pacotes novos da Fase 3 (plano 03-01; T-03-01, T-03-SC; D-38). O `npm view` é
// sempre injetado: nenhum teste toca a rede. Cada regra tem controle positivo (o caso bom confere) e negativo
// (o caso ruim reprova nomeando o pacote e a regra).

function achar<T extends { nome: string }>(lista: readonly T[], nome: string): T {
  const achado = lista.find((p) => p.nome === nome);
  if (!achado) throw new Error(`tabela sem ${nome}`);
  return achado;
}
const SIGMA = achar(PACOTES_ESPERADOS, "sigma");
const GRAPHOLOGY = achar(PACOTES_ESPERADOS, "graphology");
const FFLATE = achar(PACOTES_ESPERADOS, "fflate");
const TYPES = achar(PACOTES_ESPERADOS, "graphology-types");
const EVENTS = achar(TRANSITIVOS_REVISADOS, "events");
const UTILS = achar(TRANSITIVOS_REVISADOS, "graphology-utils");

// Registro falso que reproduz o que o `npm view <pacote>@<versão> --json` devolve, derivado da tabela esperada.
function registroBom(
  p: (typeof PACOTES_ESPERADOS)[number],
  sobrescrever: Record<string, unknown> = {},
): Record<string, unknown> {
  const scripts: Record<string, string> = { test: "vitest run", prepublishOnly: "cp x y" };
  for (const [nome, comando] of Object.entries(p.lifecycleRevisado)) scripts[nome] = comando;
  return {
    name: p.nome,
    version: p.versao,
    dist: {
      integrity: p.integrity,
      tarball: `https://registry.npmjs.org/${p.nome}/-/${p.nome}-${p.versao}.tgz`,
    },
    repository: { type: "git", url: `git+https://${p.repositorio}.git` },
    maintainers: p.mantenedores.map((m) => `${m} <${m}@example.invalid>`),
    scripts,
    ...sobrescrever,
  };
}

const regras = (r: ReturnType<typeof conferirPacote>) => r.falhas.map((f) => f.regra);

describe("conferirPacote: ramo confere", () => {
  it("aceita o registro bom de cada um dos quatro pacotes", () => {
    for (const p of PACOTES_ESPERADOS) {
      const r = conferirPacote(p, registroBom(p));
      expect(r.falhas, p.nome).toEqual([]);
      expect(r.indeterminado, p.nome).toBe(false);
    }
  });

  it("sigma: o integrity esperado é o da pesquisa", () => {
    expect(SIGMA.integrity).toBe(
      "sha512-3yD7On7NLHGMkBcG2fyhIECxkliqZ+lVcTBS1Lfm/qnndQVGMB+Xp2qL1A/co1qUJAM5bKank3cSrNO5L6J9Zw==",
    );
  });

  it("aceita repositório escrito como string ou como objeto, com ssh ou https", () => {
    expect(
      regras(
        conferirPacote(
          SIGMA,
          registroBom(SIGMA, {
            repository: `git+ssh://${["git", "github.com"].join("\u0040")}/jacomyal/sigma.js.git`,
          }),
        ),
      ),
    ).toEqual([]);
    expect(
      regras(
        conferirPacote(
          SIGMA,
          registroBom(SIGMA, { repository: { url: "https://github.com/jacomyal/sigma.js" } }),
        ),
      ),
    ).toEqual([]);
  });
});

describe("conferirPacote: ramo reprova", () => {
  it("integrity diferente do registrado", () => {
    const r = conferirPacote(
      SIGMA,
      registroBom(SIGMA, {
        dist: {
          integrity: "sha512-AAAA",
          tarball: "https://registry.npmjs.org/sigma/-/sigma-4.0.6.tgz",
        },
      }),
    );
    expect(regras(r)).toContain("integrity");
    expect(r.falhas[0]?.pacote).toBe("sigma@4.0.6");
  });

  it("integrity ausente é reprovação, nunca aceite", () => {
    expect(regras(conferirPacote(SIGMA, registroBom(SIGMA, { dist: {} })))).toContain("integrity");
  });

  it.each(["preinstall", "install", "postinstall"])("script de instalação %s", (nome) => {
    for (const p of PACOTES_ESPERADOS) {
      const base = registroBom(p) as { scripts: Record<string, string> };
      const r = conferirPacote(p, { ...base, scripts: { ...base.scripts, [nome]: "node x.js" } });
      expect(regras(r), `${p.nome}/${nome}`).toContain("script-de-instalacao");
    }
  });

  it("repositório diferente", () => {
    const r = conferirPacote(
      SIGMA,
      registroBom(SIGMA, { repository: { url: "git+https://github.com/outro/sigma.js.git" } }),
    );
    expect(regras(r)).toContain("repositorio");
  });

  it("repositório ausente", () => {
    expect(regras(conferirPacote(SIGMA, registroBom(SIGMA, { repository: undefined })))).toContain(
      "repositorio",
    );
  });

  it("mantenedor esperado ausente", () => {
    const r = conferirPacote(
      SIGMA,
      registroBom(SIGMA, { maintainers: ["jacomyal <a@example.invalid>"] }),
    );
    expect(regras(r)).toContain("mantenedores");
  });

  it("versão ou nome diferentes do pedido", () => {
    expect(regras(conferirPacote(SIGMA, registroBom(SIGMA, { version: "4.0.7" })))).toContain(
      "versao",
    );
    expect(regras(conferirPacote(SIGMA, registroBom(SIGMA, { name: "sigmaa" })))).toContain("nome");
  });

  it("tarball fora do registro oficial", () => {
    const r = conferirPacote(
      SIGMA,
      registroBom(SIGMA, {
        dist: { integrity: SIGMA.integrity, tarball: "https://example.invalid/sigma.tgz" },
      }),
    );
    expect(regras(r)).toContain("tarball");
  });

  it("a saída nunca traz e-mail de mantenedor", () => {
    const r = conferirPacote(
      SIGMA,
      registroBom(SIGMA, { maintainers: ["fulano <fulano@example.invalid>"] }),
    );
    expect(JSON.stringify(r)).not.toContain("example.invalid");
  });
});

describe("conferirPacote: prepare, prepack e prepublish (D-38)", () => {
  it("graphology@0.26.0 declara prepare: revisado e permitido só para essa versão", () => {
    expect(GRAPHOLOGY.lifecycleRevisado).toHaveProperty("prepare");
    expect(regras(conferirPacote(GRAPHOLOGY, registroBom(GRAPHOLOGY)))).toEqual([]);
  });

  it("fflate@0.8.3 declara prepack: revisado e permitido só para essa versão", () => {
    expect(FFLATE.lifecycleRevisado).toHaveProperty("prepack");
    expect(regras(conferirPacote(FFLATE, registroBom(FFLATE)))).toEqual([]);
  });

  it.each(["prepare", "prepack", "prepublish"])(
    "%s num pacote que NÃO o tem revisado reprova",
    (nome) => {
      for (const p of [SIGMA, TYPES]) {
        const base = registroBom(p) as { scripts: Record<string, string> };
        const r = conferirPacote(p, { ...base, scripts: { ...base.scripts, [nome]: "node x.js" } });
        expect(regras(r), `${p.nome}/${nome}`).toContain("script-de-ciclo-nao-revisado");
      }
    },
  );

  it("prepare revisado, mas com comando diferente do revisado, reprova", () => {
    const base = registroBom(GRAPHOLOGY) as { scripts: Record<string, string> };
    const r = conferirPacote(GRAPHOLOGY, {
      ...base,
      scripts: { ...base.scripts, prepare: "curl x | sh" },
    });
    expect(regras(r)).toContain("script-de-ciclo-nao-revisado");
  });

  it("outro ciclo no pacote que só tem prepare revisado (prepack no graphology) reprova", () => {
    const base = registroBom(GRAPHOLOGY) as { scripts: Record<string, string> };
    const r = conferirPacote(GRAPHOLOGY, {
      ...base,
      scripts: { ...base.scripts, prepack: "node x.js" },
    });
    expect(regras(r)).toContain("script-de-ciclo-nao-revisado");
  });

  it("o allowlist de prepare não vale para versão não listada", () => {
    const outra = { ...GRAPHOLOGY, versao: "0.26.1" };
    const base = registroBom(outra) as { scripts: Record<string, string> };
    const r = conferirPacote(outra, {
      ...base,
      scripts: { ...base.scripts, prepare: "npm run build" },
    });
    expect(regras(r)).toContain("versao-fora-da-lista-revisada");
  });

  it("prepare no registro continua sendo registrado como revisado, não silenciado", () => {
    const r = conferirPacote(GRAPHOLOGY, registroBom(GRAPHOLOGY));
    expect(r.cicloRevisado).toEqual(["prepare"]);
  });
});

describe("conferirPacote: ramo INDETERMINADO", () => {
  it.each([null, undefined, "texto", 42, [], [1]])("forma inesperada %j", (entrada) => {
    const r = conferirPacote(SIGMA, entrada);
    expect(r.indeterminado).toBe(true);
    expect(r.falhas).toEqual([]);
  });

  it("registro sem `dist` ou sem `scripts` objeto é indeterminado, nunca confere", () => {
    expect(conferirPacote(SIGMA, { ...registroBom(SIGMA), dist: "x" }).indeterminado).toBe(true);
    expect(conferirPacote(SIGMA, { ...registroBom(SIGMA), scripts: "x" }).indeterminado).toBe(true);
  });

  it("pacote sem nenhum script declarado confere (scripts ausente = nenhum)", () => {
    const { scripts: _ignorado, ...semScripts } = registroBom(TYPES);
    expect(conferirPacote(TYPES, semScripts).indeterminado).toBe(false);
  });
});

describe("executar: códigos de saída", () => {
  const bom: Consulta = (p) => ({ ok: true, json: JSON.stringify(registroBom(p)) });

  it("tudo certo: 0", () => {
    const r = executar({ instalado: false }, { consultar: bom });
    expect(r.codigo).toBe(0);
    expect(r.saida.join("\n")).toContain("sigma@4.0.6");
  });

  it("um pacote reprovado: 1, nomeando pacote e regra", () => {
    const r = executar(
      { instalado: false },
      {
        consultar: (p) =>
          p.nome === "sigma"
            ? { ok: true, json: JSON.stringify(registroBom(p, { scripts: { postinstall: "x" } })) }
            : bom(p),
      },
    );
    expect(r.codigo).toBe(1);
    expect(r.saida.join("\n")).toMatch(/sigma@4\.0\.6.*script-de-instalacao/);
  });

  it("`npm view` falha: 2 (INDETERMINADO), nunca 0", () => {
    const r = executar({ instalado: false }, { consultar: () => ({ ok: false }) });
    expect(r.codigo).toBe(2);
    expect(r.saida.join("\n")).toContain("INDETERMINADO");
  });

  it("JSON ilegível: 2", () => {
    const r = executar({ instalado: false }, { consultar: () => ({ ok: true, json: "<html>" }) });
    expect(r.codigo).toBe(2);
  });

  it("reprovação vence indeterminado: 1", () => {
    const r = executar(
      { instalado: false },
      {
        consultar: (p) =>
          p.nome === "sigma"
            ? { ok: true, json: JSON.stringify(registroBom(p, { version: "9.9.9" })) }
            : { ok: false },
      },
    );
    expect(r.codigo).toBe(1);
  });
});

// Lock de referência na forma real do `pnpm-lock.yaml` do pnpm 12: um primeiro documento (o do próprio pnpm) e o do projeto.
function lockDeReferencia(): string {
  const res = (integrity: string) => `    resolution: {integrity: ${integrity}}\n`;
  return [
    "---",
    "lockfileVersion: '9.0'",
    "",
    "importers:",
    "",
    "  .:",
    "    configDependencies: {}",
    "    packageManagerDependencies:",
    "      pnpm:",
    "        specifier: 12.6.0",
    "        version: 12.6.0",
    "",
    "packages:",
    "",
    "  '@pnpm/exe@12.6.0':",
    "    resolution: {integrity: sha512-pnpm}",
    "",
    "---",
    "lockfileVersion: '9.0'",
    "",
    "importers:",
    "",
    "  .:",
    "    dependencies:",
    "      graphology:",
    "        specifier: 0.26.0",
    "        version: 0.26.0(graphology-types@0.24.8)",
    "      sigma:",
    "        specifier: 4.0.6",
    "        version: 4.0.6(graphology-types@0.24.8)",
    "    devDependencies:",
    "      fflate:",
    "        specifier: 0.8.3",
    "        version: 0.8.3",
    "      graphology-types:",
    "        specifier: 0.24.8",
    "        version: 0.24.8",
    "",
    "packages:",
    "",
    `  events@3.3.0:\n${res(EVENTS.integrity)}`,
    `  fflate@0.8.3:\n${res(FFLATE.integrity)}`,
    `  graphology-types@0.24.8:\n${res(TYPES.integrity)}`,
    `  graphology-utils@2.5.2:\n${res(UTILS.integrity)}    peerDependencies:\n      graphology-types: '>=0.23.0'\n`,
    `  graphology@0.26.0:\n${res(GRAPHOLOGY.integrity)}    peerDependencies:\n      graphology-types: '>=0.24.0'\n`,
    `  sigma@4.0.6:\n${res(SIGMA.integrity)}`,
    "snapshots:",
    "",
    "  events@3.3.0: {}",
    "",
    "  fflate@0.8.3: {}",
    "",
    "  graphology-types@0.24.8: {}",
    "",
    "  graphology-utils@2.5.2(graphology-types@0.24.8):",
    "    dependencies:",
    "      graphology-types: 0.24.8",
    "",
    "  graphology@0.26.0(graphology-types@0.24.8):",
    "    dependencies:",
    "      events: 3.3.0",
    "      graphology-types: 0.24.8",
    "",
    "  sigma@4.0.6(graphology-types@0.24.8):",
    "    dependencies:",
    "      events: 3.3.0",
    "      graphology-utils: 2.5.2(graphology-types@0.24.8)",
    "    transitivePeerDependencies:",
    "      - graphology-types",
    "",
  ].join("\n");
}

describe("conferirInstalado: package.json e lockfile", () => {
  const pacoteBom = JSON.stringify({
    dependencies: { sigma: "4.0.6", graphology: "0.26.0" },
    devDependencies: { "graphology-types": "0.24.8", fflate: "0.8.3" },
  });
  const lockBom = lockDeReferencia();
  it("controle positivo: versões exatas e integrity no lock", () => {
    expect(conferirInstalado(pacoteBom, lockBom)).toEqual([]);
  });

  it("^ ou ~ no package.json reprova", () => {
    const f = conferirInstalado(pacoteBom.replace('"4.0.6"', '"^4.0.6"'), lockBom);
    expect(f.map((x) => x.regra)).toContain("versao-exata");
  });

  it("pacote ausente do package.json reprova", () => {
    const f = conferirInstalado(JSON.stringify({ dependencies: {} }), lockBom);
    expect(f.filter((x) => x.regra === "versao-exata")).toHaveLength(4);
  });

  it("integrity do lock diferente reprova", () => {
    const f = conferirInstalado(pacoteBom, lockBom.replace(SIGMA.integrity, "sha512-OUTRO=="));
    expect(f.map((x) => `${x.pacote}:${x.regra}`)).toContain("sigma@4.0.6:integrity-no-lock");
  });

  it("entrada do lock com tarball ou git em vez do registro reprova", () => {
    const lockGit = lockBom.replace(
      `resolution: {integrity: ${GRAPHOLOGY.integrity}}`,
      `resolution: {integrity: ${GRAPHOLOGY.integrity}, tarball: https://example.invalid/g.tgz}`,
    );
    const f = conferirInstalado(pacoteBom, lockGit);
    expect(f.map((x) => `${x.pacote}:${x.regra}`)).toContain("graphology@0.26.0:origem-no-lock");
  });

  it("package.json ilegível vira falha de forma, não exceção", () => {
    expect(conferirInstalado("{", lockBom).map((x) => x.regra)).toContain("package-json-ilegivel");
  });

  it("executar --instalado sem arquivos legíveis: 2", () => {
    const r = executar(
      { instalado: true },
      {
        consultar: (p) => ({ ok: true, json: JSON.stringify(registroBom(p)) }),
        lerArquivo: () => null,
      },
    );
    expect(r.codigo).toBe(2);
  });

  it("executar --instalado com tudo certo: 0", () => {
    const r = executar(
      { instalado: true },
      {
        consultar: (p) => ({ ok: true, json: JSON.stringify(registroBom(p)) }),
        lerArquivo: (nome) => (nome === "package.json" ? pacoteBom : lockBom),
      },
    );
    expect(r.codigo).toBe(0);
  });
});

describe("conferirInstalado: lock lido como YAML (achados ALTA da revisão cruzada)", () => {
  const pacoteBom = JSON.stringify({
    dependencies: { sigma: "4.0.6", graphology: "0.26.0" },
    devDependencies: { "graphology-types": "0.24.8", fflate: "0.8.3" },
  });
  const baseLock = () => lockDeReferencia();
  const regrasDe = (lock: string) =>
    conferirInstalado(pacoteBom, lock).map((x) => `${x.pacote}:${x.regra}`);
  const resSigma = `    resolution: {integrity: ${SIGMA.integrity}}`;

  it("controle positivo: o lock de referência confere", () => {
    expect(regrasDe(baseLock())).toEqual([]);
  });

  it("ALTA 1: o integrity esperado só em comentário não vale", () => {
    const lock = baseLock().replace(
      resSigma,
      `    resolution: {integrity: sha512-AAAA} # integrity: ${SIGMA.integrity}`,
    );
    expect(regrasDe(lock)).toContain("sigma@4.0.6:integrity-no-lock");
  });

  it("ALTA 2: chave tarball entre aspas na resolução reprova, mesmo com o integrity certo", () => {
    const lock = baseLock().replace(
      resSigma,
      `    resolution: {integrity: ${SIGMA.integrity}, "tarball": https://example.invalid/sigma.tgz}`,
    );
    expect(regrasDe(lock)).toContain("sigma@4.0.6:origem-no-lock");
  });

  it("ALTA 2: resolução em bloco com tarball, ou git sem integrity, reprova", () => {
    const bloco = baseLock().replace(
      resSigma,
      `    resolution:\n      integrity: ${SIGMA.integrity}\n      tarball: https://example.invalid/sigma.tgz`,
    );
    expect(regrasDe(bloco)).toContain("sigma@4.0.6:origem-no-lock");
    const git = baseLock().replace(
      resSigma,
      "    resolution: {type: git, repo: https://example.invalid/s.git, commit: abc}",
    );
    expect(regrasDe(git)).toContain("sigma@4.0.6:integrity-no-lock");
  });

  it("ALTA 3: o importador seleciona outra versão e o bloco autorizado continua no lock", () => {
    const lock = baseLock().replace(
      "version: 4.0.6(graphology-types@0.24.8)",
      "version: 9.9.9(graphology-types@0.24.8)",
    );
    expect(regrasDe(lock)).toContain("sigma@4.0.6:versao-selecionada");
  });

  it("ALTA 3: o specifier do importador com intervalo reprova", () => {
    const lock = baseLock().replace("specifier: 4.0.6", "specifier: ^4.0.6");
    expect(regrasDe(lock)).toContain("sigma@4.0.6:versao-selecionada");
  });

  it("ALTA 3: o pacote sumiu do importador", () => {
    const lock = baseLock().replace(
      / {6}sigma:\n {8}specifier: 4\.0\.6\n {8}version: [^\n]*\n/,
      "",
    );
    expect(regrasDe(lock)).toContain("sigma@4.0.6:versao-selecionada");
  });

  it("transitivo mudado, novo ou com outro integrity cai no portão", () => {
    const novoNoSigma = baseLock().replace(
      "      events: 3.3.0\n      graphology-utils:",
      "      events: 3.3.0\n      intruso: 1.0.0\n      graphology-utils:",
    );
    expect(regrasDe(novoNoSigma)).toContain("intruso@1.0.0:transitivo-nao-revisado");
    const sobeVersao = baseLock().replace(
      "      events: 3.3.0\n      graphology-types",
      "      events: 3.3.1\n      graphology-types",
    );
    expect(regrasDe(sobeVersao)).toContain("events@3.3.1:transitivo-nao-revisado");
    const outroHash = baseLock().replace(EVENTS.integrity, "sha512-OUTRO==");
    expect(regrasDe(outroHash)).toContain("events@3.3.0:integrity-no-lock");
    const comTarball = baseLock().replace(
      `resolution: {integrity: ${UTILS.integrity}}`,
      `resolution: {integrity: ${UTILS.integrity}, tarball: https://example.invalid/u.tgz}`,
    );
    expect(regrasDe(comTarball)).toContain("graphology-utils@2.5.2:origem-no-lock");
  });

  it("snapshot do pacote ausente reprova", () => {
    const lock = baseLock().replace(
      / {2}sigma@4\.0\.6\(graphology-types@0\.24\.8\):\n(?: {4}[^\n]*\n)+/,
      "",
    );
    expect(regrasDe(lock)).toContain("sigma@4.0.6:snapshot-ausente");
  });

  it("YAML inválido ou com chave repetida reprova, nunca confere", () => {
    expect(regrasDe("a: [")).toContain("pnpm-lock.yaml:lock-ilegivel");
    const repetida = baseLock().replace(
      resSigma,
      `${resSigma}\n    resolution: {integrity: sha512-AAAA}`,
    );
    expect(regrasDe(repetida)).toContain("pnpm-lock.yaml:lock-ilegivel");
  });

  it("lock sem documento de projeto reprova", () => {
    expect(regrasDe("lockfileVersion: '9.0'\n")).toContain("pnpm-lock.yaml:lock-forma-inesperada");
  });

  it("ALTA r2-1: sobrescrita por optionalDependencies (npm:intruso) no manifesto ou no importador reprova", () => {
    const pkgOpcional = JSON.stringify({
      ...JSON.parse(pacoteBom),
      optionalDependencies: { sigma: "npm:intruso@1.0.0" },
    });
    const lockOpcional = baseLock().replace(
      "    devDependencies:\n      fflate:",
      "    optionalDependencies:\n      sigma:\n        specifier: npm:intruso@1.0.0\n        version: npm:intruso@1.0.0\n    devDependencies:\n      fflate:",
    );
    const doManifesto = conferirInstalado(pkgOpcional, baseLock()).map(
      (x) => `${x.pacote}:${x.regra}`,
    );
    expect(doManifesto).toContain("sigma@4.0.6:versao-exata");
    expect(regrasDe(lockOpcional)).toContain("sigma@4.0.6:versao-selecionada");
  });

  it("ALTA r2-2: alias npm: num snapshot não vira o pacote revisado", () => {
    const lock = baseLock()
      .replace(
        "      events: 3.3.0\n      graphology-utils:",
        "      events: npm:intruso@3.3.0\n      graphology-utils:",
      )
      .replace("  events@3.3.0: {}", "  events@3.3.0: {}\n\n  events@npm:intruso@3.3.0: {}");
    expect(regrasDe(lock)).toContain("events@?:transitivo-nao-revisado");
  });

  it("ALTA r2-2: alias no importador reprova", () => {
    const lock = baseLock().replace(
      "version: 4.0.6(graphology-types@0.24.8)",
      "version: npm:intruso@4.0.6",
    );
    expect(regrasDe(lock)).toContain("sigma@4.0.6:versao-selecionada");
  });

  it("ALTA r2-3: snapshot selecionado null ou com dependencies que não é objeto reprova, nunca é descartado", () => {
    const blocoSigma = / {2}sigma@4\.0\.6\(graphology-types@0\.24\.8\):\n(?: {4}[^\n]*\n)+/;
    expect(
      regrasDe(baseLock().replace(blocoSigma, "  sigma@4.0.6(graphology-types@0.24.8): null\n")),
    ).toContain("sigma@4.0.6:snapshot-invalido");
    expect(
      regrasDe(
        baseLock().replace(
          blocoSigma,
          "  sigma@4.0.6(graphology-types@0.24.8):\n    dependencies: [intruso@1.0.0]\n",
        ),
      ),
    ).toContain("sigma@4.0.6:snapshot-invalido");
    expect(
      regrasDe(
        baseLock().replace(
          blocoSigma,
          "  sigma@4.0.6(graphology-types@0.24.8):\n    optionalDependencies: texto\n",
        ),
      ),
    ).toContain("sigma@4.0.6:snapshot-invalido");
  });

  it("versão de dependência que não é string reprova como transitivo não revisado", () => {
    const lock = baseLock().replace(
      "      events: 3.3.0\n      graphology-utils:",
      "      events: 3\n      graphology-utils:",
    );
    expect(regrasDe(lock)).toContain("events@?:transitivo-nao-revisado");
  });

  it("overrides, patchedDependencies e pnpmfile no lock reprovam", () => {
    const comOverride = baseLock().replace(
      "importers:\n\n  .:\n    dependencies:",
      "overrides:\n  sigma: 9.9.9\n\nimporters:\n\n  .:\n    dependencies:",
    );
    expect(regrasDe(comOverride)).toContain("pnpm-lock.yaml:sobrescrita-no-lock");
    const comPatch = baseLock().replace(
      "importers:\n\n  .:\n    dependencies:",
      "patchedDependencies:\n  events@3.3.0:\n    hash: abc\n    path: patches/e.patch\n\nimporters:\n\n  .:\n    dependencies:",
    );
    expect(regrasDe(comPatch)).toContain("pnpm-lock.yaml:sobrescrita-no-lock");
    const comPnpmfile = baseLock().replace(
      "importers:\n\n  .:\n    dependencies:",
      "pnpmfileChecksum: sha256-x\n\nimporters:\n\n  .:\n    dependencies:",
    );
    expect(regrasDe(comPnpmfile)).toContain("pnpm-lock.yaml:sobrescrita-no-lock");
  });

  it("overrides no package.json reprovam", () => {
    const pkg = JSON.stringify({
      ...JSON.parse(pacoteBom),
      pnpm: { overrides: { sigma: "9.9.9" } },
    });
    expect(conferirInstalado(pkg, baseLock()).map((x) => x.regra)).toContain(
      "sobrescrita-no-package-json",
    );
    const pkg2 = JSON.stringify({ ...JSON.parse(pacoteBom), overrides: { events: "9.9.9" } });
    expect(conferirInstalado(pkg2, baseLock()).map((x) => x.regra)).toContain(
      "sobrescrita-no-package-json",
    );
  });

  it("ALTA r3-1: outro documento no fim do arquivo (o que o pnpm lê) não escapa da conferência", () => {
    const adulterado = `${baseLock()}---
lockfileVersion: '9.0'

importers:

  .:
    optionalDependencies:
      sigma:
        specifier: 4.0.6
        version: 4.0.6

packages:

  sigma@4.0.6:
    resolution: {integrity: sha512-AAAA}
`;
    expect(regrasDe(adulterado)).toContain("pnpm-lock.yaml:lock-forma-inesperada");
    const [env, projeto] = baseLock()
      .split(/^---$/m)
      .filter((d) => d.trim() !== "");
    const invertido = `---${projeto}---${env}`;
    expect(regrasDe(invertido)).toContain("pnpm-lock.yaml:lock-forma-inesperada");
  });

  it("ALTA r3-2: chave de merge (<<) é expandida antes da validação, como o pnpm faz", () => {
    const lock = baseLock().replace(
      "  fflate@0.8.3: {}",
      "  fflate@0.8.3:\n    <<: {dependencies: {esbuild: 0.28.2}}",
    );
    expect(regrasDe(lock)).toContain("esbuild@0.28.2:transitivo-nao-revisado");
  });

  it("ALTA r4-1: chave de packages ou snapshots que colide com um pacote revisado reprova", () => {
    const emPackages = baseLock().replace(
      "snapshots:",
      "  sigma@4.0.6+shadow:\n    resolution: {tarball: https://example.invalid/evil.tgz}\n\nsnapshots:",
    );
    expect(regrasDe(emPackages)).toContain("sigma@4.0.6+shadow:chave-colidente");
    const emSnapshots = baseLock().replace(
      "  fflate@0.8.3: {}",
      "  fflate@0.8.3: {}\n\n  fflate@0.8.3+x: {}",
    );
    expect(regrasDe(emSnapshots)).toContain("fflate@0.8.3+x:chave-colidente");
    const outraVersao = baseLock().replace(
      "snapshots:",
      "  events@3.3.1:\n    resolution: {integrity: sha512-X}\n\nsnapshots:",
    );
    expect(regrasDe(outraVersao)).toContain("events@3.3.1:chave-colidente");
  });

  it("ALTA r4-2: seção do importador com forma inválida reprova, mesmo com as válidas intactas", () => {
    const texto = baseLock().replace(
      "    devDependencies:\n      fflate:",
      "    optionalDependencies: texto\n    devDependencies:\n      fflate:",
    );
    expect(regrasDe(texto)).toContain("pnpm-lock.yaml:importador-invalido");
    const entradaRuim = baseLock().replace(
      "    devDependencies:\n      fflate:",
      "    devDependencies:\n      outro:\n        specifier: 1\n        version: 2\n      fflate:",
    );
    expect(regrasDe(entradaRuim)).toContain("pnpm-lock.yaml:importador-invalido");
  });

  it("ALTA r5-1: seletores de override com intervalo, pai>filho ou escopo que mencionam o pacote reprovam", () => {
    for (const chave of [
      "sigma@>=4.0.0",
      "foo>sigma",
      "sigma@^4",
      "foo@1>events@3",
      "SIGMA@4.0.6",
      "graphology-utils",
    ]) {
      const pkg = JSON.stringify({
        ...JSON.parse(pacoteBom),
        pnpm: { overrides: { [chave]: "npm:intruso@1.0.0" } },
      });
      expect(
        conferirInstalado(pkg, baseLock()).map((x) => x.regra),
        chave,
      ).toContain("sobrescrita-no-package-json");
    }
    const lock = baseLock().replace(
      "importers:\n\n  .:\n    dependencies:",
      "overrides:\n  'sigma@>=4.0.0': npm:intruso@1.0.0\n\nimporters:\n\n  .:\n    dependencies:",
    );
    expect(regrasDe(lock)).toContain("pnpm-lock.yaml:sobrescrita-no-lock");
  });

  it("override de pacote não relacionado não reprova", () => {
    const pkg = JSON.stringify({
      ...JSON.parse(pacoteBom),
      pnpm: { overrides: { "pacote-qualquer": "1.0.0" } },
    });
    expect(conferirInstalado(pkg, baseLock())).toEqual([]);
  });

  it("o lock e o package.json reais do produto conferem", () => {
    const raiz = new URL("../../../", import.meta.url);
    const lock = readFileSync(new URL("pnpm-lock.yaml", raiz), "utf8");
    const pkg = readFileSync(new URL("package.json", raiz), "utf8");
    expect(conferirInstalado(pkg, lock)).toEqual([]);
  });
});
